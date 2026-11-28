// Biathlon bet: a private betting game for two people on every IBU World Cup race.
// No dependencies, just Node (>= 18).
//
//   seed/races.json, seed/athletes.json, seed/nations.json   public data (committed)
//   points.json                                              point weights (committed)
//   data/config.json    password + secret (+ optional point overrides) - never committed
//   data/state.json     players, bets, locks, results - never committed
//
// Bets are open until someone presses "📺 Los geht's!" for that race (even after the
// race really started: we often watch later). The lock closes both bets; only then
// the other person's picks become visible.

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { assignQuestions, rerollQuestion, insiderFor } = require("./lib/questions");
const { scoreRace, podiumPoints } = require("./lib/scoring");
const { resolve } = require("./lib/resolve");

const ROOT = __dirname;
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, "data");
const PUBLIC_DIR = path.join(ROOT, "public");
const SEED_DIR = path.join(ROOT, "seed");
const PORT = Number(process.env.PORT || 3000);
const COOKIE_DAYS = 400;
const MAX_PLAYERS = 2;

// ---------- config and seed data ----------

const config = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "config.json"), "utf8"));
if (!config.secret || config.secret.length < 16) throw new Error("config.json: 'secret' missing or too short");
if (!config.password) throw new Error("config.json: 'password' missing");

const basePoints = JSON.parse(fs.readFileSync(path.join(ROOT, "points.json"), "utf8"));
const POINTS = Object.fromEntries(Object.entries(basePoints).map(([k, v]) => [k, { ...v, ...(config.points?.[k] || {}) }]));

const readSeed = (f) => JSON.parse(fs.readFileSync(path.join(SEED_DIR, f), "utf8"));
const NATIONS = readSeed("nations.json"); // { "GER": "Deutschland", ... }
const ATHLETES = readSeed("athletes.json"); // [{ name, nation, gender }]
const FIRST_DAY = config.firstDay || "2026-11-28"; // earlier races were before we started betting
const RACES = readSeed("races.json")
  .filter((r) => r.worldCup !== false && r.date >= FIRST_DAY)
  .sort((a, b) => a.startSwiss.localeCompare(b.startSwiss));
const RACE_BY_ID = Object.fromEntries(RACES.map((r) => [r.id, r]));

// Halfway race (by count over the whole season): the mid-season World Cup bet is locked around then.
const ALL_WC = readSeed("races.json").filter((r) => r.worldCup !== false).sort((a, b) => a.startSwiss.localeCompare(b.startSwiss));
const HALFWAY = ALL_WC[Math.ceil(ALL_WC.length / 2) - 1] || null;

// Overall World Cup bets work like races: same lock button, result = the final standings.
const OVERALL = [];
for (const kind of ["start", "mid"]) {
  for (const gender of ["W", "M"]) {
    OVERALL.push({ id: `overall-${kind}-${gender}`, kind, gender, overall: true });
  }
}
const OVERALL_BY_ID = Object.fromEntries(OVERALL.map((o) => [o.id, o]));

// ---------- state ----------

const STATE_FILE = path.join(DATA_DIR, "state.json");
let state = { players: [], bets: {}, locks: {}, reveals: {}, results: {}, questions: {}, standings: {}, wcStandings: {}, entries: {}, extraAthletes: [], insiderUsed: {} };
if (fs.existsSync(STATE_FILE)) state = { ...state, ...JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) };
state.questions = assignQuestions(RACES, state.questions, NATIONS, ATHLETES);
save();

// ---------- backups: one copy per day in data/backups/, the last 60 kept ----------
// The code can be replaced at any time (new Docker image); data/ is never touched by an update.

const BACKUP_DIR = path.join(DATA_DIR, "backups");
function backup() {
  if (!fs.existsSync(STATE_FILE)) return;
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const day = new Date().toISOString().slice(0, 10);
  const file = path.join(BACKUP_DIR, `state-${day}.json`);
  if (!fs.existsSync(file)) fs.copyFileSync(STATE_FILE, file);
  const all = fs.readdirSync(BACKUP_DIR).filter((f) => /^state-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
  for (const old of all.slice(0, -60)) fs.unlinkSync(path.join(BACKUP_DIR, old));
}
backup();
setInterval(backup, 3600e3);

function save() {
  const tmp = STATE_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(state, null, 1));
  fs.renameSync(tmp, STATE_FILE);
}

// ---------- cookies ----------

function sign(text) {
  return crypto.createHmac("sha256", config.secret).update(text).digest("base64url");
}
function safeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}
const pwTag = () => sign("pw:" + config.password).slice(0, 12); // new password = everyone logged out
function cookies(req) {
  return Object.fromEntries((req.headers.cookie || "").split(";").map((c) => c.trim().split("=")).filter((p) => p.length === 2));
}
function cookie(req, name, value) {
  const secure = req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
  return `${name}=${value}; Path=/; Max-Age=${COOKIE_DAYS * 86400}; HttpOnly; SameSite=Lax${secure}`;
}
function isLoggedIn(req) {
  const v = cookies(req).bb_auth;
  return !!v && safeEqual(v, sign("auth." + pwTag()));
}
function currentPlayer(req) {
  const v = cookies(req).bb_player;
  if (!v) return null;
  const [id, mac] = v.split(".");
  if (!id || !mac || !safeEqual(mac, sign("player." + id))) return null;
  return state.players.find((p) => p.id === id) || null;
}

// ---------- brute-force protection: 10 wrong passwords per 15 min per IP ----------

const attempts = new Map();
function clientIp(req) {
  const fwd = req.headers["x-forwarded-for"];
  return (fwd ? fwd.split(",")[0] : req.socket.remoteAddress || "").trim();
}
function tooManyAttempts(ip) {
  const a = attempts.get(ip);
  return a && a.reset > Date.now() && a.count >= 10;
}
function noteFailure(ip) {
  const a = attempts.get(ip);
  if (!a || a.reset < Date.now()) attempts.set(ip, { count: 1, reset: Date.now() + 15 * 60e3 });
  else a.count++;
}

// ---------- scores ----------

// Overall World Cup standings as you may see them: after the last individual race
// whose result you've already revealed (no spoilers). Races before we started betting
// count as known. Falls back to standings entered by hand.
const INDIVIDUAL_WC = ALL_WC.filter((r) => !r.team);
const isKnown = (race) => race.date < FIRST_DAY || !!state.reveals[race.id];
function currentStandings(gender) {
  const races = INDIVIDUAL_WC.filter((r) => r.gender === gender);
  for (let i = races.length - 1; i >= 0; i--) {
    const st = state.wcStandings[races[i].id];
    if (st && isKnown(races[i])) {
      return { podium: st.list.slice(0, 3).map((a) => a.name), top: st.list.slice(0, 5), after: races[i].id, final: i === races.length - 1, auto: true, source: st.source };
    }
  }
  const m = state.standings[gender];
  return m && m.podium && m.podium.some(Boolean) ? m : null;
}
function overallResult(o) {
  return currentStandings(o.gender);
}

function computeScores() {
  const ids = state.players.map((p) => p.id);
  const zero = () => Object.fromEntries(ids.map((id) => [id, 0]));
  const perRace = {};
  const total = zero();
  const ifEndedNow = zero(); // includes the overall bets with the current standings
  const perEvent = {};

  for (const race of RACES) {
    const result = state.results[race.id];
    if (!result || !state.reveals[race.id]) continue; // results stay secret until "🏁 Ergebnis zeigen"
    const s = scoreRace(race, state.questions[race.id], state.bets[race.id] || {}, result, POINTS);
    perRace[race.id] = s;
    const ev = eventKey(race);
    perEvent[ev] = perEvent[ev] || zero();
    for (const [id, v] of Object.entries(s)) {
      if (!(id in total)) continue;
      total[id] += v.total; ifEndedNow[id] += v.total; perEvent[ev][id] += v.total;
    }
  }
  for (const o of OVERALL) {
    const res = overallResult(o);
    if (!res) continue;
    const w = o.kind === "start" ? POINTS.overallStart : POINTS.overallMid;
    perRace[o.id] = {};
    for (const [id, bet] of Object.entries(state.bets[o.id] || {})) {
      if (!(id in total)) continue;
      const pp = podiumPoints(bet.podium, res.podium, w);
      perRace[o.id][id] = { podium: pp.points, bonus: 0, total: pp.points, lines: pp.lines, allThree: pp.allThree };
      ifEndedNow[id] += pp.points;
      if (res.final) total[id] += pp.points;
    }
  }
  return { perRace, total, ifEndedNow, perEvent };
}

// Races of one venue in a row form one event ("weekend").
function eventKey(race) {
  return race.event || `${race.venue}-${race.date.slice(0, 7)}`;
}

// ---------- what the page gets ----------

function publicState(me) {
  const visibleBets = {};
  for (const [raceId, byPlayer] of Object.entries(state.bets)) {
    const locked = !!state.locks[raceId];
    visibleBets[raceId] = {};
    for (const [pid, bet] of Object.entries(byPlayer)) {
      // Before the lock you only see that the other one has bet, not what.
      if (locked || (me && pid === me.id)) visibleBets[raceId][pid] = bet;
      else visibleBets[raceId][pid] = { hidden: true, done: (bet.podium || []).filter(Boolean).length === 3 };
    }
  }
  return {
    me: me ? me.id : null,
    players: state.players,
    maxPlayers: MAX_PLAYERS,
    races: RACES,
    overall: OVERALL,
    halfway: HALFWAY ? HALFWAY.id : null,
    questions: state.questions,
    bets: visibleBets,
    locks: state.locks,
    reveals: state.reveals,
    results: Object.fromEntries(Object.entries(state.results).filter(([id]) => state.reveals[id])),
    standings: { W: currentStandings("W"), M: currentStandings("M") },
    points: POINTS,
    scores: computeScores(),
    nations: NATIONS,
    athletes: allAthletes(),
    entries: Object.fromEntries(Object.entries(state.entries).filter(([id]) => !RACE_BY_ID[id]?.team).map(([id, e]) => [id, e.names])),
    now: new Date().toISOString(),
  };
}

// Seed list (this season's official lists) + athletes found later on start lists.
function allAthletes() {
  return ATHLETES.concat(state.extraAthletes || []);
}

// ---------- validation ----------

function cleanText(v, max = 80) {
  return String(v ?? "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, max);
}
function cleanPodium(arr) {
  const out = [0, 1, 2].map((i) => cleanText(Array.isArray(arr) ? arr[i] : ""));
  return out;
}
function findItem(id) {
  return RACE_BY_ID[id] || OVERALL_BY_ID[id] || null;
}

// ---------- responses ----------

const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json" };

function send(res, status, body, headers = {}) {
  res.writeHead(status, { "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY", ...headers });
  res.end(body);
}
const json = (res, obj, status = 200, headers = {}) => send(res, status, JSON.stringify(obj), { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers });
function sendFile(res, file, headers = {}) {
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, "Not found");
    send(res, 200, buf, { "Content-Type": TYPES[path.extname(file).toLowerCase()] || "application/octet-stream", ...headers });
  });
}
// Pages link their files with ?v=<last change>, so phones never keep an old version.
function sendPage(res, name) {
  const files = fs.readdirSync(PUBLIC_DIR);
  const v = Math.max(...files.map((f) => fs.statSync(path.join(PUBLIC_DIR, f)).mtimeMs)).toString(36).slice(0, 8);
  const html = fs.readFileSync(path.join(PUBLIC_DIR, name), "utf8").replace(/(\/assets\/[\w.-]+)"/g, `$1?v=${v}"`);
  send(res, 200, html, { "Content-Type": TYPES[".html"], "Cache-Control": "no-store" });
}

function readBody(req, limit = 4000) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (c) => {
      data += c;
      if (data.length > limit) { reject(new Error("too big")); req.destroy(); }
    });
    req.on("end", () => {
      try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error("bad json")); }
    });
  });
}

// ---------- routes ----------
//   GET  /                     login page or app
//   POST /login                {password}
//   GET  /assets/<file>        page code
//   GET  /api/state            everything the page needs
//   POST /api/players          {name}       new player (max 2) and "that's me"
//   POST /api/me               {id}         "that's me" (switch, on trust)
//   POST /api/rename           {name}
//   POST /api/bet              {id, podium, bonus}
//   POST /api/lock             {id}         "📺 Los geht's!" (lock)
//   POST /api/unlock           {id}         only before the result is shown
//   POST /api/reveal           {id}         "🏁 Ergebnis zeigen": show the result (no spoilers before)
//   POST /api/result           {id, podium, bonus}   (after the lock)
//   POST /api/reroll           {id}         other bonus question (before anyone answered it)
//   POST /api/standings        {gender, podium, final}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://x");
    const p = url.pathname;

    if (p.startsWith("/assets/") && /^\/assets\/[\w.-]+$/.test(p)) {
      return sendFile(res, path.join(PUBLIC_DIR, p.slice(8)), { "Cache-Control": "no-cache" });
    }

    if (p === "/login" && req.method === "POST") {
      const ip = clientIp(req);
      if (tooManyAttempts(ip)) return send(res, 429, "Too many attempts");
      const body = await readBody(req).catch(() => null);
      if (!body || !safeEqual(String(body.password || "").trim(), String(config.password).trim())) { noteFailure(ip); return send(res, 401, "Wrong password"); }
      return send(res, 204, "", { "Set-Cookie": cookie(req, "bb_auth", sign("auth." + pwTag())) });
    }

    const loggedIn = isLoggedIn(req);
    if (p === "/" && req.method === "GET") {
      return sendPage(res, loggedIn ? "app.html" : "login.html");
    }
    if (!p.startsWith("/api/")) return send(res, 404, "Not found");
    if (!loggedIn) return send(res, 401, "Login needed");

    const me = currentPlayer(req);
    if (p === "/api/state" && req.method === "GET") return json(res, publicState(me));
    if (req.method !== "POST") return send(res, 404, "Not found");

    const body = await readBody(req).catch(() => null);
    if (!body) return send(res, 400, "Bad request");
    const ok = (extra = {}) => { save(); return json(res, publicState(currentPlayerAfter(req, extra.player) || me), 200, extra.headers || {}); };

    if (p === "/api/players") {
      const name = cleanText(body.name, 30);
      if (!name) return send(res, 400, "Name fehlt");
      if (state.players.length >= MAX_PLAYERS) return send(res, 409, "Schon zwei Spieler");
      const player = { id: crypto.randomBytes(6).toString("hex"), name };
      state.players.push(player);
      return ok({ player, headers: { "Set-Cookie": cookie(req, "bb_player", `${player.id}.${sign("player." + player.id)}`) } });
    }
    if (p === "/api/me") {
      const player = state.players.find((x) => x.id === body.id);
      if (!player) return send(res, 404, "Unbekannt");
      return ok({ player, headers: { "Set-Cookie": cookie(req, "bb_player", `${player.id}.${sign("player." + player.id)}`) } });
    }

    if (!me) return send(res, 403, "Wer bist du?");

    if (p === "/api/rename") {
      const name = cleanText(body.name, 30);
      if (!name) return send(res, 400, "Name fehlt");
      me.name = name;
      return ok();
    }

    const item = findItem(body.id);
    if (!item && p !== "/api/standings") return send(res, 404, "Unbekanntes Rennen");

    if (p === "/api/bet") {
      if (state.locks[item.id]) return send(res, 409, "Schon gesperrt");
      state.bets[item.id] = state.bets[item.id] || {};
      state.bets[item.id][me.id] = { podium: cleanPodium(body.podium), bonus: item.overall ? "" : cleanText(body.bonus), at: new Date().toISOString() };
      return ok();
    }
    if (p === "/api/lock") {
      if (!state.locks[item.id]) state.locks[item.id] = { at: new Date().toISOString(), by: me.id };
      return ok();
    }
    if (p === "/api/unlock") {
      if (state.reveals[item.id]) return send(res, 409, "Ergebnis schon angezeigt");
      delete state.locks[item.id];
      return ok();
    }
    if (p === "/api/reveal") {
      if (!state.locks[item.id]) return send(res, 409, "Erst sperren (📺 Los geht's!)");
      if (!state.reveals[item.id]) state.reveals[item.id] = { at: new Date().toISOString(), by: me.id };
      return ok();
    }
    if (p === "/api/result") {
      if (item.overall) return send(res, 400, "Gesamtweltcup über /api/standings");
      if (!state.locks[item.id]) return send(res, 409, "Erst sperren (📺 Los geht's!)");
      if (!state.reveals[item.id]) state.reveals[item.id] = { at: new Date().toISOString(), by: me.id };
      const podium = cleanPodium(body.podium);
      if (!podium.some(Boolean) && !cleanText(body.bonus)) delete state.results[item.id];
      else state.results[item.id] = { podium, bonus: cleanText(body.bonus), at: new Date().toISOString(), by: me.id, auto: false };
      return ok();
    }
    if (p === "/api/reroll") {
      if (item.overall || state.locks[item.id]) return send(res, 409, "Nicht mehr möglich");
      const answered = Object.values(state.bets[item.id] || {}).some((b) => b.bonus);
      if (answered) return send(res, 409, "Schon beantwortet");
      const old = state.questions[item.id];
      if (old?.insider && state.insiderUsed?.[old.insider] === item.id) delete state.insiderUsed[old.insider]; // comes again later
      state.questions[item.id] = rerollQuestion(item, old, NATIONS, allAthletes());
      return ok();
    }
    if (p === "/api/standings") {
      const gender = body.gender === "W" ? "W" : body.gender === "M" ? "M" : null;
      if (!gender) return send(res, 400, "Bad request");
      state.standings[gender] = { podium: cleanPodium(body.podium), final: !!body.final, at: new Date().toISOString() };
      return ok();
    }
    return send(res, 404, "Not found");
  } catch (err) {
    console.error(err);
    send(res, 500, "Error");
  }
});

// After creating/switching the player the cookie isn't in this request yet.
function currentPlayerAfter(req, player) {
  return player || null;
}

// ---------- official results, fetched automatically ----------
// From 30 min after the start: every 10 min for 6 h, then hourly, for up to 4 days.
// Works without anyone watching; a race without a result after that shows a warning
// on the page and can be entered by hand. A result entered by hand is never overwritten.

let ibu = null;
try { ibu = require("./lib/ibu"); } catch (e) { console.log("lib/ibu.js not available, results only by hand:", e.message); }
const nextTry = new Map();
let polling = false;

async function pollResults() {
  if (!ibu || polling) return;
  polling = true;
  try {
    const now = Date.now();
    for (const race of RACES) {
      const start = Date.parse(race.startSwiss);
      const age = now - start;
      if (age < 30 * 60e3 || age > 4 * 864e5) continue;
      const have = state.results[race.id];
      const q = state.questions[race.id];
      if (have && (have.auto === false || have.bonus || !q || q.key === "yellowBib")) continue; // done
      if ((nextTry.get(race.id) || 0) > now) continue;
      nextTry.set(race.id, now + (age < 6 * 3600e3 ? 10 : 60) * 60e3);
      try {
        const data = await ibu.fetchRaceData(race);
        if (!data) continue;
        const r = resolve(race, state.questions[race.id], data);
        if (!r) continue;
        const fresh = state.results[race.id];
        if (fresh && fresh.auto === false) continue; // entered by hand meanwhile
        state.results[race.id] = { podium: r.podium, bonus: r.bonus, auto: true, sources: data.sources, at: new Date().toISOString() };
        fillYellowBib(race);
        save();
        // never print the result itself: the logs must not spoil anything
        console.log(`result ${race.id}: fetched${r.bonus ? "" : " (bonus answer missing)"}`);
      } catch (e) {
        console.log(`result ${race.id}: ${e.message}`);
      }
    }
    // Official start lists (who really starts): from 4 days before until the start,
    // checked every 30 min; new athletes join the picker lists automatically.
    for (const race of RACES) {
      const until = Date.parse(race.startSwiss) - now;
      const have = state.entries[race.id];
      if (until > 4 * 864e5 || until < -6 * 3600e3 || (have && (until < 0 || now - Date.parse(have.at) < 30 * 60e3))) continue;
      const key = "entries:" + race.id;
      if ((nextTry.get(key) || 0) > now) continue;
      nextTry.set(key, now + 30 * 60e3);
      try {
        const e = await ibu.fetchEntries(race);
        if (!e) continue;
        if (!race.team) addAthletes(e.athletes, race.gender);
        state.entries[race.id] = { names: e.athletes.map((a) => a.name), nations: e.nations, at: new Date().toISOString() };
        applyInsider(race);
        save();
      } catch (e) {
        console.log(`start list ${race.id}: ${e.message}`);
      }
    }

    // World Cup standings after every individual race (also the ones before we started)
    for (const race of INDIVIDUAL_WC) {
      const age = now - Date.parse(race.startSwiss);
      if (state.wcStandings[race.id] || age < 30 * 60e3 || age > 4 * 864e5) continue;
      const key = "wc:" + race.id;
      if ((nextTry.get(key) || 0) > now) continue;
      nextTry.set(key, now + (age < 6 * 3600e3 ? 10 : 60) * 60e3);
      try {
        const st = await ibu.fetchStandings(race);
        if (!st) continue;
        state.wcStandings[race.id] = { ...st, at: new Date().toISOString() };
        for (const r of RACES) fillYellowBib(r);
        save();
      } catch (e) {
        console.log(`standings ${race.id}: ${e.message}`);
      }
    }
  } finally {
    polling = false;
  }
}

// Lara's insider questions: put in when the start list shows the right people,
// as long as the race isn't locked and nobody has answered its bonus question yet.
function applyInsider(race) {
  state.insiderUsed = state.insiderUsed || {};
  const cur = state.questions[race.id];
  if (state.locks[race.id] || cur?.insider) return;
  if (Object.values(state.bets[race.id] || {}).some((b) => b.bonus)) return;
  const q = insiderFor(race, state.entries[race.id], state.insiderUsed);
  if (!q) return;
  state.questions[race.id] = q;
  state.insiderUsed[q.insider] = race.id;
}

function addAthletes(list, gender) {
  const known = new Set(allAthletes().map((a) => a.ibuId || `${a.nation}|${a.name}`));
  for (const a of list) {
    const key = a.ibuId || `${a.nation}|${a.name}`;
    if (known.has(key) || allAthletes().some((x) => x.name === a.name && x.nation === a.nation)) continue;
    state.extraAthletes.push({ name: a.name, nation: a.nation, gender, ibuId: a.ibuId, added: new Date().toISOString().slice(0, 10) });
    known.add(key);
    if (!NATIONS[a.nation]) NATIONS[a.nation] = a.nation;
  }
}

// "Wechselt das Gelbe Trikot?": leader after this race vs. after the previous race of that gender
function fillYellowBib(race) {
  const q = state.questions[race.id], res = state.results[race.id];
  if (!q || q.key !== "yellowBib" || !res || res.auto === false || res.bonus) return;
  const same = INDIVIDUAL_WC.filter((r) => r.gender === race.gender);
  const i = same.findIndex((r) => r.id === race.id);
  const before = i > 0 ? state.wcStandings[same[i - 1].id] : null;
  const after = state.wcStandings[race.id];
  if (!before || !after) return;
  res.bonus = before.list[0].name !== after.list[0].name ? q.options[0] : q.options[1];
}
setInterval(pollResults, 5 * 60e3);
setTimeout(pollResults, 5e3);

server.listen(PORT, () => {
  console.log(`Biathlon bet on http://localhost:${PORT}  (${RACES.length} races, ${ATHLETES.length} athletes)`);
});
