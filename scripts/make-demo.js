// Demo data: two players with random bets and results up to a pretend date,
// to see what the app looks like mid-season. Writes into its own data folder.
//   node scripts/make-demo.js /path/to/demo-data 2027-01-12
//   DATA_DIR=/path/to/demo-data PORT=3201 node server.js     (password: demo)
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { assignQuestions } = require("../lib/questions");

const [dir, until = "2027-01-12"] = process.argv.slice(2);
if (!dir) throw new Error("usage: make-demo.js <dataDir> [YYYY-MM-DD]");
const seed = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, "..", "seed", f), "utf8"));
const nations = seed("nations.json"), athletes = seed("athletes.json");
const races = seed("races.json").filter((r) => r.worldCup !== false && r.date >= "2026-11-28").sort((a, b) => a.startSwiss.localeCompare(b.startSwiss));

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const top = (g) => athletes.filter((a) => a.gender === g && ["NOR", "FRA", "GER", "SWE", "ITA", "SUI"].includes(a.nation)).slice(0, 25).map((a) => a.name);
const topNations = ["NOR", "FRA", "GER", "SWE", "ITA", "SUI", "AUT", "CZE"];
const three = (pool) => { const s = new Set(); while (s.size < 3) s.add(pick(pool)); return [...s]; };
const answer = (q, r) => q.type === "number" ? String(Math.floor(Math.random() * 12)) : q.type === "choice" ? pick(q.options) : q.type === "nation" ? pick(topNations) : pick(q.nation ? athletes.filter((a) => a.nation === q.nation && a.gender === r.gender).map((a) => a.name) : top(r.gender));

const players = [{ id: "demo1", name: "Lara" }, { id: "demo2", name: "Partner" }];
const state = { players, bets: {}, locks: {}, reveals: {}, results: {}, questions: assignQuestions(races, {}, nations, athletes), standings: {} };
for (const r of races) {
  if (r.date > until) break;
  const pool = r.team ? topNations : top(r.gender);
  const res = three(pool);
  const q = state.questions[r.id];
  state.bets[r.id] = {};
  for (const p of players) {
    // sometimes copy parts of the real result, so points happen
    const bet = three(pool).map((v, i) => (Math.random() < 0.3 ? res[i] : v));
    state.bets[r.id][p.id] = { podium: [...new Set(bet)].concat(["", "", ""]).slice(0, 3), bonus: answer(q, r) };
  }
  state.locks[r.id] = { at: r.startSwiss, by: pick(players).id };
  state.reveals[r.id] = { at: r.startSwiss, by: pick(players).id };
  state.results[r.id] = { podium: res, bonus: Math.random() < 0.3 ? state.bets[r.id].demo1.bonus : answer(q, r) };
}
for (const g of ["W", "M"]) {
  state.bets[`overall-start-${g}`] = Object.fromEntries(players.map((p) => [p.id, { podium: three(top(g)), bonus: "" }]));
  state.locks[`overall-start-${g}`] = { at: "2026-11-28T12:00:00Z", by: "demo1" };
  state.standings[g] = { podium: [state.bets[`overall-start-${g}`].demo1.podium[1], ...three(top(g)).slice(0, 2)], final: false };
}
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify(state, null, 1));
fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ secret: crypto.randomBytes(24).toString("base64url"), password: "demo" }, null, 1));
console.log(`demo data in ${dir} (results up to ${until}), password: demo`);
