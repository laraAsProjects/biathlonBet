// Turns parsed official results (lib/ibu.js) into the answers of our bets:
// the podium and the bonus answer. Anything that can't be derived stays empty
// and the page asks for it ("⚠️ bitte eintragen").

const norm = (s) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

function finishers(rows) {
  return (rows || []).filter((r) => Number.isFinite(r.rank) && !r.status).sort((a, b) => a.rank - b.rank);
}
const byRank = (rows, key) => (rows || []).find((r) => r[key] === 1);

function resolveIndividual(q, data) {
  const fin = finishers(data.rows);
  const podium = fin.slice(0, 3).map((r) => r.name);
  if (!q) return { podium, bonus: "" };
  const known = fin.filter((r) => Number.isFinite(r.misses));
  const opt = q.options || [];
  let bonus = null;
  switch (q.key) {
    case "clean": if (known.length) bonus = known.filter((r) => r.misses === 0).length; break;
    case "fourPlus": if (known.length) bonus = known.filter((r) => r.misses >= 4).length; break;
    case "fastestCourse": bonus = byRank(data.rows, "courseRank")?.name; break;
    case "fastestRange": bonus = byRank(data.rows, "rangeRank")?.name; break;
    case "fastestShooting": bonus = byRank(data.rows, "shootingRank")?.name; break;
    case "bestOfNation": bonus = fin.find((r) => r.nation === q.nation)?.name; break;
    case "nationsTop10": if (fin.length >= 10) bonus = new Set(fin.filter((r) => r.rank <= 10).map((r) => r.nation)).size; break;
    case "winnerMisses": {
      const m = fin[0]?.misses;
      if (Number.isFinite(m)) bonus = m === 0 ? opt[0] : m === 1 ? opt[1] : opt[2];
      break;
    }
    case "margin": {
      const b = fin[1]?.behind;
      if (Number.isFinite(b)) bonus = b < 10 ? opt[0] : opt[1];
      break;
    }
    case "podiumMisses": {
      const top = fin.slice(0, 3);
      if (top.length === 3 && top.every((r) => Number.isFinite(r.misses))) bonus = top.reduce((s, r) => s + r.misses, 0);
      break;
    }
    case "bestWith3": {
      const hit = known.find((r) => r.misses >= 3);
      if (hit) bonus = hit.rank;
      break;
    }
    case "pursuitGain": {
      const withStart = fin.filter((r) => Number.isFinite(r.startPos));
      if (withStart.length) {
        const best = Math.max(...withStart.map((r) => r.startPos - r.rank));
        const who = withStart.filter((r) => r.startPos - r.rank === best);
        if (who.length === 1) bonus = who[0].name; // a tie: let the two of you decide
      }
      break;
    }
    case "athletePlace": {
      const r = fin.find((x) => norm(x.name) === norm(q.athlete));
      if (r) bonus = r.rank;
      break;
    }
    case "athleteMisses": {
      const r = (data.rows || []).find((x) => norm(x.name) === norm(q.athlete));
      if (r && Number.isFinite(r.misses)) bonus = r.misses;
      break;
    }
    case "badDay": {
      const r = (data.rows || []).find((x) => norm(x.name) === norm(q.athlete));
      if (r && Number.isFinite(r.misses)) bonus = r.misses > 3 ? opt[0] : opt[1];
      break;
    }
    // yellowBib (World Cup leader changes): not in the race PDFs -> entered by hand
  }
  return { podium, bonus: bonus == null ? "" : String(bonus) };
}

function resolveTeam(q, data) {
  const fin = (data.teams || []).filter((t) => Number.isFinite(t.rank)).sort((a, b) => a.rank - b.rank);
  const podium = fin.slice(0, 3).map((t) => t.nation);
  if (!q) return { podium, bonus: "" };
  const opt = q.options || [];
  let bonus = null;
  const loopsKnown = fin.length && fin.every((t) => Number.isFinite(t.penaltyLoops));
  switch (q.key) {
    case "fourth": bonus = fin[3]?.nation; break;
    case "greenlandFinish": {
      const t = (data.teams || []).find((x) => x.nation === "GRL");
      if (t) bonus = Number.isFinite(t.rank) && !t.status ? opt[0] : opt[1];
      break;
    }
    case "penaltyLoops": if (loopsKnown) bonus = fin.reduce((s, t) => s + t.penaltyLoops, 0); break;
    case "winnerSpares": if (Number.isFinite(fin[0]?.spares)) bonus = fin[0].spares; break;
    case "cleanTeams": if (loopsKnown) bonus = fin.filter((t) => t.penaltyLoops === 0).length; break;
    case "fastestSkiTeam": bonus = (data.teams || []).find((t) => t.courseRank === 1)?.nation; break;
    case "relayMargin": {
      const b = fin[1]?.behind;
      if (Number.isFinite(b)) bonus = b < 10 ? opt[0] : b <= 30 ? opt[1] : opt[2];
      break;
    }
  }
  return { podium, bonus: bonus == null ? "" : String(bonus) };
}

function resolve(race, question, data) {
  const out = race.team ? resolveTeam(question, data) : resolveIndividual(question, data);
  if (out.podium.length < 3) return null; // not usable
  return out;
}

module.exports = { resolve };
