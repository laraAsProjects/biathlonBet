// Bonus question pool: one bonus question per race.
// Every question can be answered from the official result sheets
// (results + range/course analysis) after the race.
//
// type: "number"  -> exact = full points; if nobody is exact, the closer one gets the small bonus
//       "athlete" / "nation" / "choice" -> exact = full points

const WORDS = {
  W: { pl: "Athletinnen", best: "die bestplatzierte Athletin", winner: "die Siegerin", someone: "einer Athletin" },
  M: { pl: "Athleten", best: "der bestplatzierte Athlet", winner: "der Sieger", someone: "eines Athleten" },
};

// Individual races (sprint, pursuit, individual, short individual, mass start)
const INDIVIDUAL = [
  { key: "clean", type: "number", text: (g) => `Wie viele ${g.pl} schiessen fehlerfrei (0 Fehler)?` },
  { key: "fourPlus", type: "number", text: (g) => `Wie viele ${g.pl} haben 4 oder mehr Fehler?` },
  { key: "fastestCourse", type: "athlete", text: () => "Wer hat die schnellste Laufzeit (Course Time)?" },
  { key: "fastestRange", type: "athlete", text: () => "Wer ist am schnellsten im Schiessstand (Range Time)?" },
  { key: "fastestShooting", type: "athlete", text: () => "Wer hat die schnellste reine Schiesszeit (Shooting Time)?" },
  { key: "bestOfNation", type: "athlete", nation: true, text: (g, n) => `Wer ist ${g.best} aus ${n}?` },
  { key: "bestOfNation", type: "athlete", nation: true, text: (g, n) => `Wer ist ${g.best} aus ${n}?` },
  { key: "nationsTop10", type: "number", text: () => "Wie viele verschiedene Nationen sind in den Top 10?" },
  { key: "winnerMisses", type: "choice", options: ["0", "1", "2 oder mehr"], text: (g) => `Wie viele Fehler hat ${g.winner}?` },
  { key: "margin", type: "choice", options: ["unter 10 s", "10 s oder mehr"], text: () => "Vorsprung von Platz 1 auf Platz 2?" },
  { key: "podiumMisses", type: "number", text: () => "Wie viele Fehler hat das Podest zusammen?" },
  { key: "yellowBib", type: "choice", options: ["Ja", "Nein"], text: () => "Wechselt nach dem Rennen das Gelbe Trikot (Führung im Gesamtweltcup)?" },
  { key: "bestWith3", type: "number", text: (g) => `Bester Platz ${g.someone} mit 3 oder mehr Fehlern?` },
  { key: "pursuitGain", type: "athlete", only: ["pursuit"], text: () => "Wer macht am meisten Plätze gut (Startplatz → Zielplatz)?" },
];

// Team races (relay, mixed relay, single mixed relay)
const TEAM = [
  { key: "fourth", type: "nation", text: () => "Welche Nation wird Vierte?" },
  { key: "penaltyLoops", type: "number", text: () => "Wie viele Strafrunden gibt es im ganzen Rennen (alle Teams)?" },
  { key: "winnerSpares", type: "number", text: () => "Wie viele Nachlader braucht die Siegernation?" },
  { key: "cleanTeams", type: "number", text: () => "Wie viele Nationen kommen ohne Strafrunde durch?" },
  { key: "fastestSkiTeam", type: "nation", text: () => "Welche Nation hat die schnellste Laufzeit?" },
  { key: "relayMargin", type: "choice", options: ["unter 10 s", "10–30 s", "mehr als 30 s"], text: () => "Vorsprung der Siegernation auf Platz 2?" },
];

// "Best-placed athlete of nation X": mostly the big nations, now and then a surprise.
const BIG_NATIONS = ["GER", "SUI", "NOR", "SWE", "FRA", "ITA", "AUT"];
const SURPRISE_EVERY = 4; // every 4th nation question picks a surprise nation

// Small seeded random generator, so the same race list always gives the same questions.
function rng(seed) {
  let s = 0;
  for (const ch of String(seed)) s = (s * 31 + ch.charCodeAt(0)) >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shuffled(arr, rand) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function poolFor(race) {
  return (race.team ? TEAM : INDIVIDUAL).filter((q) => !q.only || q.only.includes(race.type));
}

// German needs an article for some countries: "aus der Schweiz", "aus den USA".
const DATIVE = { SUI: "der Schweiz", USA: "den USA", SVK: "der Slowakei", UKR: "der Ukraine", NED: "den Niederlanden", MDA: "der Republik Moldau", TUR: "der Türkei", MGL: "der Mongolei", BRT: "dem Flüchtlingsteam" };

function materialize(q, race, nationCode, nations) {
  const g = WORDS[race.gender] || WORDS.M;
  const nName = nationCode ? (DATIVE[nationCode] || nations[nationCode] || nationCode) : "";
  return {
    key: q.key,
    type: q.type,
    text: q.text(g, nName),
    options: q.options || null,
    nation: nationCode || null, // for bestOfNation: limit the picker to that nation
  };
}

// Assigns a question to every race that has none yet (existing ones are kept).
// Rotates through the pool so the same question doesn't come twice in a row.
function assignQuestions(races, existing, nations, athletes = [], seed = "biathlon-2627") {
  const rand = rng(seed);
  const bags = { team: [], ind: [] };
  let nationCount = 0;
  let bigBag = [];
  // surprise nations: only ones with at least 2 athletes of that gender
  const surprise = (gender) => Object.keys(nations).filter((n) => !BIG_NATIONS.includes(n) && athletes.filter((a) => a.nation === n && a.gender === gender).length >= 2);
  const out = { ...existing };
  let last = { team: null, ind: null };

  for (const race of races) {
    const kind = race.team ? "team" : "ind";
    if (out[race.id]) { last[kind] = out[race.id].key; continue; }
    const pool = poolFor(race);
    let q = null;
    for (let tries = 0; tries < 40 && !q; tries++) {
      if (!bags[kind].length) bags[kind] = shuffled(race.team ? TEAM : INDIVIDUAL, rand);
      const cand = bags[kind].pop();
      if (pool.includes(cand) && cand.key !== last[kind]) q = cand;
    }
    q = q || pool[0];
    let nation = null;
    if (q.nation) {
      nationCount++;
      const others = surprise(race.gender);
      if (nationCount % SURPRISE_EVERY === 0 && others.length) nation = others[Math.floor(rand() * others.length)];
      else {
        if (!bigBag.length) bigBag = shuffled(BIG_NATIONS, rand);
        nation = bigBag.pop();
      }
    }
    out[race.id] = materialize(q, race, nation, nations);
    last[kind] = q.key;
  }
  return out;
}

// A different question for one race (only allowed before anyone answered it).
function rerollQuestion(race, current, nations, athletes = []) {
  const pool = poolFor(race).filter((q) => q.key !== current.key || q.nation);
  const rand = rng(race.id + ":" + Date.now());
  const q = pool[Math.floor(rand() * pool.length)];
  let nation = null;
  if (q.nation) {
    const all = rand() < 1 / SURPRISE_EVERY ? Object.keys(nations).filter((n) => !BIG_NATIONS.includes(n) && athletes.filter((a) => a.nation === n && a.gender === race.gender).length >= 2) : BIG_NATIONS;
    const choices = all.filter((n) => n !== current.nation);
    nation = choices[Math.floor(rand() * choices.length)];
  }
  return materialize(q, race, nation, nations);
}

// ---------- Lara's insider questions (28.11.2026) ----------
// Each comes up at least once, in a race where the person really starts (official
// start list). Put in when the start list arrives, as long as nobody has answered the
// bonus question of that race yet. Order = priority. `manual`: not in the official data,
// you enter the answer after watching.
//   who: surname as on the start list; e: race entries { names, nations }

const has = (e, surname) => (e?.names || []).find((n) => n.toLowerCase().includes(surname));
const INSIDER = [
  { key: "greenlandFinish", type: "choice", options: ["Ja", "Nein"], team: true,
    fits: (r, e) => (e?.nations || []).includes("GRL"),
    text: () => "Kommt Grönland (Slettemark) ins Ziel, ohne überrundet zu werden?" },
  { key: "athletePlace", who: "slettemark", type: "number", team: false,
    fits: (r, e) => has(e, "slettemark"),
    text: (g, n) => `Auf welchem Platz landet ${n}?` },
  { key: "christiansenLastLap", who: "christiansen", type: "choice", options: ["Ja", "Nein"], manual: true,
    fits: (r, e) => (r.type === "relay" || r.type === "mixed-relay") && has(e, "christiansen"),
    text: (g, n) => `Läuft ${n} die schnellste Schlussrunde?` },
  { key: "athleteMisses", who: "tandrevold", type: "number", team: false,
    fits: (r, e) => has(e, "tandrevold"),
    text: (g, n) => `Wie viele Schiessfehler macht ${n}?` },
  { key: "badDay", who: "ponsiluoma", type: "choice", options: ["Ja", "Nein"], team: false,
    fits: (r, e) => has(e, "ponsiluoma"),
    text: (g, n) => `Hat ${n} heute einen seiner Tage (mehr als 3 Schiessfehler)?` },
  { key: "bestSwissW", type: "athlete", nation: "SUI", team: false,
    fits: (r) => r.gender === "W",
    text: () => "Wer ist die beste Schweizerin?" },
  { key: "bestSwissM", type: "athlete", nation: "SUI", team: false,
    fits: (r) => r.gender === "M",
    text: () => "Wer ist der beste Schweizer?" },
  { key: "bestGermanW", type: "athlete", nation: "GER", team: false,
    fits: (r) => r.gender === "W",
    text: () => "Wer ist die beste Deutsche?" },
  { key: "bestGermanM", type: "athlete", nation: "GER", team: false,
    fits: (r) => r.gender === "M",
    text: () => "Wer ist der beste Deutsche?" },
  { key: "frenchShortSleeves", type: "choice", options: ["Ja", "Nein"], team: false, manual: true,
    fits: (r) => r.gender === "W",
    text: () => "Trägt eine Französin ein kurzärmliges Shirt?" },
];

// The insider question for this race, or null. used = { key: raceId } of earlier ones.
function insiderFor(race, entries, used) {
  for (const q of INSIDER) {
    if (used[q.key]) continue;
    if (q.team !== undefined && q.team !== !!race.team) continue;
    if (!q.fits(race, entries)) continue;
    const athlete = q.who ? has(entries, q.who) : null;
    // several with that surname (e.g. Ukaleq and Sondre Slettemark): the one of this race's gender
    return {
      key: /^best(Swiss|German)[WM]$/.test(q.key) ? "bestOfNation" : q.key,
      insider: q.key,
      type: q.type,
      text: q.text(WORDS[race.gender] || WORDS.M, athlete),
      options: q.options || null,
      nation: q.nation || null,
      athlete,
      manual: !!q.manual,
    };
  }
  return null;
}

module.exports = { assignQuestions, rerollQuestion, insiderFor };
