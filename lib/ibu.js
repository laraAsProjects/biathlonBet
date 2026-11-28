// Reads official IBU result PDFs (public Azure blob storage) for one race.
//
//   const { fetchRaceData } = require("./lib/ibu");
//   const data = await fetchRaceData(race); // race = entry of seed/races.json
//
// Returns null while there is no official result, otherwise
//   { sources, rows }  for individual races, { sources, teams } for relays.
//
// How it finds the files:
//   1. https://www.biathlonworld.com/results/{RaceId} (public page) tells whether the
//      race is final (Competition.StatusId 11 / "Final"). It lists no document URLs.
//      If that page can't be read, we fall back to "result PDF exists = official".
//   2. PDF URLs follow a fixed pattern and are probed with HEAD requests:
//      https://ibu.blob.core.windows.net/docs/{season}/BT/SWRL/CP{nn}/{race}/{report}_v{n}.pdf
//      Report letters per discipline are in REPORTS below; the highest version wins.
// No disk cache, sequential requests, short timeouts, at most MAX_REQUESTS per call.
"use strict";

const path = require("path");

const BLOB = "https://ibu.blob.core.windows.net/docs";
const BW = "https://www.biathlonworld.com/results";
const TIMEOUT_MS = 5000;
const MAX_REQUESTS = 20;
const UA = "biathlon-bet/1.0 (private results reader)";

// seed type -> IBU discipline code
const DISCIPLINE = {
  individual: "IN",
  sprint: "SP",
  pursuit: "PU",
  "mass-start": "MS",
  relay: "RL",
  "mixed-relay": "RL",
  "single-mixed-relay": "SR",
};

// discipline -> [result report codes, analysis report codes] (first = expected one).
// Seen on real files: IN C73A/C77A, SP C73B/C77B, PU C73D/C77D, MS C73E/C77D,
// relays (men, women, mixed, single mixed) C73C/C77C.
const REPORTS = {
  IN: [["C73A"], ["C77A"]],
  SP: [["C73B"], ["C77B"]],
  PU: [["C73D"], ["C77D"]],
  MS: [["C73E"], ["C77D", "C77E"]],
  RL: [["C73C"], ["C77C"]],
  SR: [["C73C"], ["C77C"]],
};
const ALL_RESULT_CODES = ["C73A", "C73B", "C73C", "C73D", "C73E"];

// ---------- race id / URLs ----------

function raceCode(race) {
  const disc = DISCIPLINE[race.type];
  if (!disc) throw new Error(`unknown race type: ${race.type}`);
  if (race.gender === "X" || disc === "SR") return "MX" + disc;
  if (race.gender === "M") return "SM" + disc;
  if (race.gender === "W") return "SW" + disc;
  throw new Error(`unknown gender: ${race.gender}`);
}

function parseEventId(eventId) {
  // BT2627SWRLCP01 -> { season: "2627", level: "SWRL", cp: "CP01" }
  const m = /^BT(\d{4})([A-Z]{4})(CP\d{2}|CH__|OG__)$/.exec(eventId || "");
  if (!m) throw new Error(`unexpected eventId: ${eventId}`);
  return { season: m[1], level: m[2], cp: m[3] };
}

function docUrl(race, report, version) {
  const { season, level, cp } = parseEventId(race.eventId);
  return `${BLOB}/${season}/BT/${level}/${cp}/${raceCode(race)}/${report}_v${version}.pdf`;
}

// ---------- HTTP (budgeted) ----------

class Http {
  constructor(max) {
    this.left = max;
  }
  // Up to two retries on timeout / network error: the blob host sometimes stalls a
  // connection for a few seconds. Every attempt counts against the budget.
  async req(url, method) {
    let lastErr;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (this.left <= 0) throw lastErr || new Error("request budget exhausted");
      this.left--;
      try {
        return await fetch(url, {
          method,
          headers: { "user-agent": UA },
          redirect: "follow",
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr;
  }
  async exists(url) {
    const res = await this.req(url, "HEAD");
    if (res.status === 200) return true;
    if (res.status === 404) return false;
    throw new Error(`HEAD ${url}: HTTP ${res.status}`);
  }
  async bytes(url) {
    const res = await this.req(url, "GET");
    if (!res.ok) throw new Error(`GET ${url}: HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }
  async text(url) {
    const res = await this.req(url, "GET");
    if (!res.ok) throw new Error(`GET ${url}: HTTP ${res.status}`);
    return res.text();
  }
}

// Highest existing version of one report, or null. Usually v1 exists (2 requests).
async function findReport(http, race, report) {
  let found = null;
  if (await http.exists(docUrl(race, report, 1))) found = 1;
  else if (await http.exists(docUrl(race, report, 0))) found = 0;
  else return null;
  for (let v = found + 1; v <= 9; v++) {
    if (!(await http.exists(docUrl(race, report, v)))) break;
    found = v;
  }
  return docUrl(race, report, found);
}

async function findFirst(http, race, codes) {
  for (const code of codes) {
    const url = await findReport(http, race, code);
    if (url) return url;
  }
  return null;
}

// true = final, false = not final yet, null = unknown (page unreadable)
async function isOfficial(http, raceId) {
  try {
    const html = await http.text(`${BW}/${raceId}`);
    const m = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html);
    if (!m) return null;
    const st = JSON.parse(m[1]).props.pageProps.resultsInitialState;
    if (!st || !st.Competition) return null;
    return st.IsResult === true && (st.Competition.StatusId === 11 || st.Competition.StatusText === "Final");
  } catch {
    return null;
  }
}

// ---------- PDF -> rows of positioned tokens ----------

let pdfjsPromise = null;
function pdfjs() {
  if (!pdfjsPromise) pdfjsPromise = import("pdfjs-dist/legacy/build/pdf.mjs");
  return pdfjsPromise;
}

// Returns pages: [[{ y, items: [{x, s}] }]] with rows top to bottom, items left to right.
async function pdfRows(data) {
  const { getDocument } = await pdfjs();
  const doc = await getDocument({ data, verbosity: 0, isEvalSupported: false, disableFontFace: true }).promise;
  const pages = [];
  try {
    for (let p = 1; p <= doc.numPages; p++) {
      const tc = await (await doc.getPage(p)).getTextContent();
      const items = tc.items
        .filter((it) => it.str && it.str.trim())
        .map((it) => ({ x: it.transform[4], y: it.transform[5], s: it.str.trim() }))
        .sort((a, b) => b.y - a.y);
      const rows = [];
      for (const it of items) {
        const row = rows[rows.length - 1];
        if (row && Math.abs(row.y - it.y) <= 2) row.items.push(it);
        else rows.push({ y: it.y, items: [it] });
      }
      for (const r of rows) {
        // one pdf text item can hold several words
        r.items = r.items
          .flatMap((it) => it.s.split(/\s+/).map((s, i) => ({ x: it.x + i * 0.01, s })))
          .sort((a, b) => a.x - b.x);
        r.text = r.items.map((i) => i.s).join(" ");
      }
      pages.push(rows);
    }
  } finally {
    await doc.destroy();
  }
  return pages;
}

// ---------- small helpers ----------

const NAT = /^[A-Z]{3}$/;
const INT = /^=?\d+$/;

function toInt(s) {
  if (s == null) return null;
  const m = /^=?(\d+)$/.exec(s);
  return m ? Number(m[1]) : null;
}

// "+1:20.1" / "1:00:00.0" / "0.0" -> seconds
function toSeconds(s) {
  const m = /^\+?((?:\d+:){0,2}\d+(?:\.\d+)?)$/.exec(s || "");
  if (!m) return null;
  return m[1].split(":").reduce((acc, part) => acc * 60 + Number(part), 0);
}

function isFooter(row) {
  return /\bREPORT CREATED\b/.test(row.text) || /^BT[A-Z0-9-]{20,}/.test(row.text);
}

function sectionOf(text) {
  if (/^DID NOT START\b/.test(text)) return "DNS";
  if (/^DID NOT FINISH\b/.test(text)) return "DNF";
  if (/^DISQUALIFIED\b/.test(text)) return "DSQ";
  if (/^LAPPED\b/.test(text)) return "LAP";
  if (/^(JURY DECISIONS|TIME ADJUSTMENT)\b/.test(text)) return "SKIP";
  if (/^NOT CLASSIFIED\b/.test(text)) return "DNF";
  return null;
}

function headerX(row, label) {
  const it = row.items.find((i) => i.s === label);
  return it ? it.x : null;
}

function natToken(row, natX) {
  let best = null;
  for (const it of row.items) {
    if (NAT.test(it.s) && Math.abs(it.x - natX) < 12 && (!best || Math.abs(it.x - natX) < Math.abs(best.x - natX))) best = it;
  }
  return best;
}

// ---------- names ----------

let athleteIndex = null;
function normWords(s) {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .split(/[^a-z]+/)
    .filter(Boolean);
}
function loadAthletes() {
  if (athleteIndex) return athleteIndex;
  athleteIndex = { full: new Map(), last: new Map() };
  let list = [];
  try {
    list = require(path.join(__dirname, "..", "seed", "athletes.json"));
  } catch {
    /* no seed: fall back to plain casing */
  }
  for (const a of list) {
    const words = normWords(a.name);
    athleteIndex.full.set(`${a.nation}|${words.slice().sort().join(" ")}`, a.name);
    if (!athleteIndex.last.has(a.nation)) athleteIndex.last.set(a.nation, []);
    athleteIndex.last.get(a.nation).push({ name: a.name, words: new Set(words) });
  }
  return athleteIndex;
}

function titleCase(word) {
  return word
    .split(/([-'])/)
    .map((p) => (/^[-']$/.test(p) ? p : p.charAt(0).toUpperCase() + p.slice(1).toLowerCase()))
    .join("");
}

// tokens like ["GROSELJ","SIMIC","Ruj"] -> "Ruj Groselj Simic" (seed spelling if found)
function displayName(nameTokens, nation) {
  const surname = [];
  let i = 0;
  while (i < nameTokens.length && !/[a-z]/.test(nameTokens[i]) && /[A-Z]/.test(nameTokens[i])) surname.push(nameTokens[i++]);
  const given = nameTokens.slice(i);
  const plain = [...given, ...surname.map(titleCase)].join(" ");
  const idx = loadAthletes();
  const key = `${nation}|${normWords(nameTokens.join(" ")).sort().join(" ")}`;
  if (idx.full.has(key)) return idx.full.get(key);
  // e.g. PDF "BOTN Johan-Olav" vs seed "Johan-Olav Smoerdal Botn": unique superset match
  const words = normWords(nameTokens.join(" "));
  const cands = (idx.last.get(nation) || []).filter((a) => words.length >= 2 && words.every((w) => a.words.has(w)));
  return cands.length === 1 ? cands[0].name : plain;
}

// ---------- individual results (C73A/B/D/E) ----------

function parseIndividualResults(pages, discipline) {
  const rows = [];
  for (const page of pages) {
    const hi = page.findIndex((r) => r.items.some((i) => i.s === "Nat") && r.items.some((i) => i.s === "Bib"));
    if (hi < 0) continue;
    const header = page[hi];
    const natX = headerX(header, "Nat");
    const tX = headerX(header, "T");
    // number of shooting stages = P/S labels between Nat and T
    const nShoot = header.items.filter((i) => (i.s === "P" || i.s === "S") && i.x > natX && (tX == null || i.x < tX)).length;
    let mode = "RANKED";
    for (const row of page.slice(hi + 1)) {
      if (isFooter(row) || /^LEGEND\b/.test(row.text)) break;
      const nat = natToken(row, natX);
      if (!nat) {
        const sec = sectionOf(row.text);
        if (sec) mode = sec;
        continue;
      }
      if (mode === "SKIP") continue;
      const left = row.items.filter((i) => i.x < nat.x);
      const right = row.items.filter((i) => i.x > nat.x).map((i) => i.s);
      const nums = [];
      while (left.length && INT.test(left[0].s)) nums.push(left.shift().s);
      let rank = null;
      let bib = null;
      if (nums.length >= 2) [rank, bib] = [toInt(nums[0]), toInt(nums[1])];
      else if (nums.length === 1) bib = toInt(nums[0]);
      if (mode !== "RANKED") rank = null;

      let k = 0;
      if (discipline === "PU" && right[k] && /^\d+:\d\d(\.\d)?$/.test(right[k])) k++; // start behind
      const shootings = [];
      while (shootings.length < nShoot && right[k] != null && /^\d+$/.test(right[k])) shootings.push(Number(right[k++]));
      let misses = null;
      if (shootings.length === nShoot && right[k] != null && /^\d+$/.test(right[k])) misses = Number(right[k++]);
      // fewer stages than expected (DNF): keep the stages, but no total
      const rest = right.slice(k);

      let status = mode === "RANKED" ? null : mode;
      if (rest.includes("LAP")) status = "LAP";
      let behind = null;
      if (rank === 1) behind = 0;
      else if (rank != null) {
        const plus = rest.find((s) => /^\+\d/.test(s));
        behind = plus ? toSeconds(plus) : null;
      }
      rows.push({
        rank,
        name: displayName(left.map((i) => i.s), nat.s),
        nation: nat.s,
        misses,
        shootings: shootings.length ? shootings : null,
        behind,
        bib,
        startPos: discipline === "PU" ? bib : null, // pursuit bib = start position
        courseRank: null,
        rangeRank: null,
        shootingRank: null,
        status,
      });
    }
  }
  return rows;
}

// ---------- analysis (C77*) ----------

const LABELS = { Shooting: "shootingRank", Range: "rangeRank", Course: "courseRank" };
const ALL_LABELS = new Set(["Cumulative", "Loop", "Ski", "Shooting", "Range", "Course", "Penalty"]);

// Returns blocks [{ key: {bib, nation}, shootingRank, rangeRank, courseRank }].
// Overall ranks are the last token of the Shooting/Range/Course rows when it sits in
// the right-most "Rank"/"Rk" column (only present on the athlete's / team's total).
function parseAnalysis(pages, team) {
  const blocks = [];
  let cur = null;
  for (const page of pages) {
    const hi = page.findIndex((r) => r.items.some((i) => i.s === "Nat") && r.items.some((i) => i.s === "Name"));
    if (hi < 0) continue;
    const natX = headerX(page[hi], "Nat");
    const rankRow = page.slice(hi, hi + 3).find((r) => r.items.some((i) => i.s === "Bib"));
    if (!rankRow) continue;
    const rankX = Math.max(...rankRow.items.filter((i) => i.s === "Rank" || i.s === "Rk").map((i) => i.x));
    for (const row of page.slice(hi + 1)) {
      if (isFooter(row) || /^LEGEND\b/.test(row.text)) break;
      const first = row.items[0].s;
      if (ALL_LABELS.has(first)) {
        const field = LABELS[first];
        const last = row.items[row.items.length - 1];
        if (cur && field && last.x >= rankX - 15 && INT.test(last.s)) cur[field] = toInt(last.s);
        continue;
      }
      // athlete header: [rank] bib NAME Nat ...; team header: rank bib COUNTRY NAT T ...
      // (in team reports the nation code is not under the "Nat" label, so look anywhere)
      const nat = team
        ? INT.test(first) && row.items.find((i, n) => n > 0 && NAT.test(i.s))
        : natToken(row, natX);
      if (!nat) {
        if (sectionOf(row.text)) cur = null;
        continue;
      }
      const nums = [];
      for (const it of row.items) {
        if (it.x >= nat.x) break;
        if (INT.test(it.s)) nums.push(toInt(it.s));
        else break;
      }
      cur = { bib: nums.length >= 2 ? nums[1] : nums[0] ?? null, nation: nat.s, shootingRank: null, rangeRank: null, courseRank: null };
      blocks.push(cur);
    }
  }
  return team ? blocks : blocks.filter((b) => b.bib != null);
}

// ---------- relay results (C73C) ----------

function parseRelayResults(pages) {
  const teams = [];
  for (const page of pages) {
    const hi = page.findIndex((r) => r.items.some((i) => i.s === "Bib") && r.items.some((i) => i.s === "Name"));
    if (hi < 0) continue;
    let mode = "RANKED";
    for (const row of page.slice(hi + 1)) {
      if (isFooter(row) || /^LEGEND\b/.test(row.text)) break;
      const it = row.items;
      // team row: [rank] bib NAT - COUNTRY ...   (leg rows: bib - leg color NAME ...)
      const ni = it.findIndex((t, i) => NAT.test(t.s) && it[i + 1] && it[i + 1].s === "-" && i <= 2);
      if (ni < 0) {
        const sec = sectionOf(row.text);
        if (sec) mode = sec;
        continue;
      }
      if (mode === "SKIP") continue;
      const nums = it.slice(0, ni).map((t) => t.s).filter((s) => INT.test(s));
      const rank = mode === "RANKED" && nums.length >= 2 ? toInt(nums[0]) : null;
      const rest = it.slice(ni + 2).map((t) => t.s).filter((s) => !/^[A-Z][A-Z .'-]*$/.test(s) || s === "LAP");
      const ps = rest.find((s) => /^\d+\+\d+$/.test(s));
      const [penaltyLoops, spares] = ps ? ps.split("+").map(Number) : [null, null];
      let status = mode === "RANKED" ? null : mode;
      if (rest.includes("LAP")) status = "LAP";
      let behind = null;
      if (rank === 1) behind = 0;
      else if (rank != null && status == null) {
        const plus = rest.find((s) => /^\+\d/.test(s));
        behind = plus ? toSeconds(plus) : null;
      }
      teams.push({ rank, nation: it[ni].s, penaltyLoops, spares, behind, courseRank: null, status });
    }
  }
  return teams;
}

// ---------- main ----------

async function fetchRaceData(race) {
  const http = new Http(MAX_REQUESTS);
  const code = raceCode(race);
  const disc = code.slice(2);
  const raceId = race.eventId + code;
  const [resultCodes, analysisCodes] = REPORTS[disc];

  const official = await isOfficial(http, raceId);
  if (official === false) return null;

  let resultUrl = await findFirst(http, race, resultCodes);
  if (!resultUrl) {
    // unexpected letter: check v1 of the other result reports once
    for (const c of ALL_RESULT_CODES.filter((c) => !resultCodes.includes(c))) {
      if (await http.exists(docUrl(race, c, 1))) {
        resultUrl = await findReport(http, race, c);
        break;
      }
    }
  }
  if (!resultUrl) return null; // official on the website but no PDF yet (or not run)

  const sources = [resultUrl];
  const resultPages = await pdfRows(await http.bytes(resultUrl));

  let analysisPages = null;
  try {
    const analysisUrl = await findFirst(http, race, analysisCodes);
    if (analysisUrl) {
      analysisPages = await pdfRows(await http.bytes(analysisUrl));
      sources.push(analysisUrl);
    }
  } catch {
    analysisPages = null; // analysis is optional: ranks stay null
  }

  if (race.team || disc === "RL" || disc === "SR") {
    const teams = parseRelayResults(resultPages);
    if (!teams.length) throw new Error(`no teams parsed from ${resultUrl}`);
    if (analysisPages) {
      const byNation = new Map(parseAnalysis(analysisPages, true).map((b) => [b.nation, b]));
      for (const t of teams) {
        const b = byNation.get(t.nation);
        if (b) t.courseRank = b.courseRank;
      }
    }
    return { sources, teams };
  }

  const rows = parseIndividualResults(resultPages, disc);
  if (!rows.length) throw new Error(`no rows parsed from ${resultUrl}`);
  if (analysisPages) {
    const byBib = new Map(parseAnalysis(analysisPages, false).map((b) => [b.bib, b]));
    for (const r of rows) {
      const b = byBib.get(r.bib);
      if (b && b.nation === r.nation) {
        r.courseRank = b.courseRank;
        r.rangeRank = b.rangeRank;
        r.shootingRank = b.shootingRank;
      }
    }
  }
  return { sources, rows };
}

// ---------- World Cup total score after a race (C78B) ----------
// Published with every individual race: the overall World Cup standings after it.
// Returns [{ rank, name, nation, total }] (top `limit`), or null if not there.

function parseStandings(pages, limit) {
  const out = [];
  for (const page of pages) {
    const hi = page.findIndex((r) => /^Rk\.? Name Nat\.? Total/.test(r.text));
    if (hi < 0) continue; // only rows below the table header (above it: list of competitions)
    for (const row of page.slice(hi + 1)) {
      const t = row.items.map((i) => i.s);
      if (!INT.test(t[0] || "")) continue;
      const n = t.findIndex((s, i) => i > 1 && NAT.test(s));
      if (n < 0 || !INT.test(t[n + 1] || "")) continue;
      out.push({ rank: toInt(t[0]), name: displayName(t.slice(1, n), t[n]), nation: t[n], total: toInt(t[n + 1]) });
      if (out.length >= limit) return out;
    }
  }
  return out;
}

async function fetchStandings(race, limit = 10) {
  if (race.team) return null;
  const http = new Http(MAX_REQUESTS);
  const url = await findReport(http, race, "C78B");
  if (!url) return null;
  const list = parseStandings(await pdfRows(await http.bytes(url)), limit);
  return list.length ? { source: url, list } : null;
}

// ---------- who starts (official start list, or the result once there) ----------
// From the public race page on biathlonworld.com (embedded JSON). Individual races only.
// Returns { athletes: [{ ibuId, name, nation }], nations: [...] } or null while no start list
// is published. Relays: athletes = the leg runners (if already named), nations = the teams.

async function fetchEntries(race) {
  const http = new Http(4);
  const html = await http.text(`${BW}/${race.eventId + raceCode(race)}`);
  const m = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  if (!m) return null;
  const st = JSON.parse(m[1]).props?.pageProps?.resultsInitialState;
  if (!st || !(st.IsStartList || st.IsResult) || !Array.isArray(st.Results) || !st.Results.length) return null;
  const athletes = st.Results.filter((r) => !r.IsTeam && r.Nat && r.FamilyName).map((r) => ({
    ibuId: r.IBUId || null,
    name: displayName([...String(r.FamilyName).split(/\s+/), ...String(r.GivenName || "").split(/\s+/)].filter(Boolean), r.Nat),
    nation: r.Nat,
  }));
  // relays: the teams (nations); individual races: the nations of the athletes
  const nations = [...new Set(st.Results.filter((r) => (race.team ? r.IsTeam : !r.IsTeam) && r.Nat).map((r) => r.Nat))];
  return { athletes, nations };
}

module.exports = { fetchRaceData, fetchStandings, fetchEntries, raceCode, docUrl, _internal: { pdfRows, parseIndividualResults, parseRelayResults, parseAnalysis, parseStandings } };
