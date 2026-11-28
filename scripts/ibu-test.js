#!/usr/bin/env node
// Prints a compact summary of the official IBU result PDFs for one race.
//   node scripts/ibu-test.js <raceId>
// raceId = an id from seed/races.json (e.g. 2026-11-26-kontiolahti-individual-m)
//          or an IBU RaceId for any season (e.g. BT2526SWRLCP01SMSP) for testing.
"use strict";

const path = require("path");
const { fetchRaceData } = require("../lib/ibu");

const TYPES = { IN: "individual", SP: "sprint", PU: "pursuit", MS: "mass-start", RL: "relay", SR: "single-mixed-relay" };

function raceFromArg(arg) {
  const races = require(path.join(__dirname, "..", "seed", "races.json"));
  const seeded = races.find((r) => r.id === arg);
  if (seeded) return seeded;
  const m = /^(BT\d{4}[A-Z]{4}CP\d{2})(SM|SW|MX)(IN|SP|PU|MS|RL|SR)$/.exec(arg || "");
  if (!m) return null;
  const gender = { SM: "M", SW: "W", MX: "X" }[m[2]];
  const type = m[2] === "MX" && m[3] === "RL" ? "mixed-relay" : TYPES[m[3]];
  return { id: arg, eventId: m[1], type, gender, team: m[3] === "RL" || m[3] === "SR" };
}

function fmtBehind(s) {
  if (s == null) return "-";
  if (s === 0) return "0.0";
  const m = Math.floor(s / 60);
  const sec = (s - m * 60).toFixed(1);
  return "+" + (m ? `${m}:${sec.padStart(4, "0")}` : sec);
}

function best(rows, key) {
  const r = rows.filter((x) => x[key] != null).sort((a, b) => a[key] - b[key])[0];
  return r ? `${r.name} (${r.nation}, rank ${r[key]})` : "n/a";
}

async function main() {
  const arg = process.argv[2];
  const race = raceFromArg(arg);
  if (!race) {
    console.error("usage: node scripts/ibu-test.js <seed race id | IBU RaceId like BT2526SWRLCP01SMSP>");
    process.exit(2);
  }
  const t0 = Date.now();
  const data = await fetchRaceData(race);
  if (!data) {
    console.log(`${race.id}: no official result yet`);
    return;
  }
  console.log(`${race.id} (${race.type}, ${race.gender})  ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  for (const s of data.sources) console.log("  source:", s);

  if (data.teams) {
    const ranked = data.teams.filter((t) => t.rank != null).sort((a, b) => a.rank - b.rank);
    console.log(`  teams: ${data.teams.length} (${ranked.length} ranked)`);
    for (const t of ranked.slice(0, 5))
      console.log(`  ${String(t.rank).padStart(2)}. ${t.nation}  penalty loops ${t.penaltyLoops}  spares ${t.spares}  behind ${fmtBehind(t.behind)}  courseRank ${t.courseRank ?? "-"}`);
    const total = data.teams.reduce((a, t) => a + (t.penaltyLoops || 0), 0);
    console.log(`  total penalty loops (all teams): ${total}`);
    console.log(`  winner spares: ${ranked[0] ? ranked[0].spares : "n/a"}`);
    console.log(`  4th nation: ${ranked[3] ? ranked[3].nation : "n/a"}`);
    const fastest = data.teams.filter((t) => t.courseRank === 1).map((t) => t.nation);
    console.log(`  fastest course time: ${fastest.join(", ") || "n/a"}`);
    return;
  }

  const rows = data.rows;
  const ranked = rows.filter((r) => r.rank != null).sort((a, b) => a.rank - b.rank);
  const finished = rows.filter((r) => r.status == null || r.status === "LAP");
  const byStatus = {};
  for (const r of rows) if (r.status) byStatus[r.status] = (byStatus[r.status] || 0) + 1;
  console.log(`  rows: ${rows.length} (${ranked.length} ranked; ${JSON.stringify(byStatus)})`);
  for (const r of ranked.slice(0, 5))
    console.log(
      `  ${String(r.rank).padStart(2)}. ${r.name} (${r.nation}) bib ${r.bib}${r.startPos != null ? ` start ${r.startPos}` : ""}  ` +
        `misses ${r.misses} [${(r.shootings || []).join(",")}]  ${fmtBehind(r.behind)}  course/range/shoot rank ${r.courseRank ?? "-"}/${r.rangeRank ?? "-"}/${r.shootingRank ?? "-"}`
    );
  console.log(`  clean (0 misses, finished): ${finished.filter((r) => r.misses === 0).length}`);
  console.log(`  4+ misses (finished): ${finished.filter((r) => r.misses >= 4).length}`);
  console.log(`  fastest course: ${best(rows, "courseRank")}`);
  console.log(`  fastest range:  ${best(rows, "rangeRank")}`);
  console.log(`  fastest shooting: ${best(rows, "shootingRank")}`);
}

main().catch((e) => {
  console.error("error:", e.message);
  process.exit(1);
});
