// Points. The weights live in points.json (can be overridden in data/config.json).

function norm(v) {
  return String(v ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
}
function filled(v) {
  return norm(v) !== "";
}

// pick, actual: [first, second, third]. w = { exact, onPodium, allThree }
function podiumPoints(pick, actual, w) {
  const act = (actual || []).map(norm);
  let points = 0, exact = 0;
  const lines = [0, 0, 0];
  (pick || []).slice(0, 3).forEach((p, i) => {
    if (!filled(p)) return;
    if (norm(p) === act[i]) { lines[i] = w.exact; exact++; }
    else if (act.includes(norm(p))) lines[i] = w.onPodium;
  });
  points = lines.reduce((a, b) => a + b, 0);
  const allThree = exact === 3 ? w.allThree || 0 : 0;
  return { points: points + allThree, lines, allThree };
}

// One race: returns { [playerId]: { podium, bonus, total, lines, allThree } }
function scoreRace(race, question, bets, result, P) {
  const out = {};
  const ids = Object.keys(bets || {});
  for (const id of ids) out[id] = { podium: 0, bonus: 0, total: 0, lines: [0, 0, 0], allThree: 0 };
  if (!result) return out;

  for (const id of ids) {
    const pp = podiumPoints(bets[id].podium, result.podium, P.race);
    Object.assign(out[id], { podium: pp.points, lines: pp.lines, allThree: pp.allThree });
  }

  if (question && filled(result.bonus)) {
    const answered = ids.filter((id) => filled(bets[id].bonus));
    if (question.type === "number") {
      const truth = Number(result.bonus);
      const diff = (id) => Math.abs(Number(bets[id].bonus) - truth);
      const exact = answered.filter((id) => diff(id) === 0);
      exact.forEach((id) => (out[id].bonus = P.bonus.exact));
      if (!exact.length && answered.length >= 2) {
        const best = Math.min(...answered.map(diff));
        answered.filter((id) => diff(id) === best).forEach((id) => (out[id].bonus = P.bonus.closest));
      }
    } else {
      answered.filter((id) => norm(bets[id].bonus) === norm(result.bonus)).forEach((id) => (out[id].bonus = P.bonus.exact));
    }
  }
  for (const id of ids) out[id].total = out[id].podium + out[id].bonus;
  return out;
}

module.exports = { scoreRace, podiumPoints, norm };
