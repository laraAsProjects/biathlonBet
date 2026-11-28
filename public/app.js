// Biathlon-Tipp: the whole page. Plain JS, no build step.
(() => {
  const main = document.getElementById("main");
  let S = null; // state from the server

  // ---------- helpers ----------

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  // "Öberg" also finds the official spelling "Oeberg"
  const norm = (s) => String(s ?? "").toLowerCase().replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
  const h = (html) => { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstElementChild; };

  const ISO2 = { GER: "DE", SUI: "CH", NOR: "NO", SWE: "SE", FRA: "FR", ITA: "IT", AUT: "AT", FIN: "FI", CZE: "CZ", SLO: "SI", UKR: "UA", USA: "US", CAN: "CA", EST: "EE", POL: "PL", BUL: "BG", SVK: "SK", LAT: "LV", LTU: "LT", KAZ: "KZ", BEL: "BE", JPN: "JP", CHN: "CN", KOR: "KR", ROU: "RO", MDA: "MD", CRO: "HR", GBR: "GB", AUS: "AU", DEN: "DK", NED: "NL", ESP: "ES", HUN: "HU", SRB: "RS", GRE: "GR", MGL: "MN", ISL: "IS", IRL: "IE", ARG: "AR", BRA: "BR", TUR: "TR", AND: "AD", BIH: "BA", MKD: "MK", MNE: "ME", GEO: "GE", ARM: "AM", KGZ: "KG", IND: "IN", CHI: "CL", NZL: "NZ", RSA: "ZA", LIE: "LI", MON: "MC", LUX: "LU", POR: "PT", ISR: "IL", BLR: "BY", RUS: "RU", GRL: "GL" };
  const flag = (code) => {
    const c = ISO2[code];
    return c ? String.fromCodePoint(...[...c].map((ch) => 0x1f1e6 + ch.charCodeAt(0) - 65)) : "🏳️";
  };
  const nationName = (code) => (S.nations[code] || code || "");
  const athleteNation = (name) => (S.athletes.find((a) => norm(a.name) === norm(name)) || {}).nation;

  const TYPE = { sprint: "Sprint", pursuit: "Verfolgung", individual: "Einzel", "short-individual": "Kurzeinzel", "mass-start": "Massenstart", relay: "Staffel", "mixed-relay": "Mixed-Staffel", "single-mixed-relay": "Single-Mixed-Staffel" };
  const GENDER = { W: "Frauen", M: "Männer", X: "Mixed" };
  const raceTitle = (r) => `${TYPE[r.type] || r.type}${r.gender === "X" ? "" : " " + GENDER[r.gender]}`;
  const fmt = (iso, opts) => new Intl.DateTimeFormat("de-CH", { timeZone: "Europe/Zurich", ...opts }).format(new Date(iso));
  const when = (r) => `${fmt(r.startSwiss, { weekday: "short" })} ${fmt(r.startSwiss, { day: "numeric", month: "numeric" })} · ${fmt(r.startSwiss, { hour: "2-digit", minute: "2-digit" })}`;
  const eventKey = (r) => r.event || `${r.venue}-${r.date.slice(0, 7)}`;

  const player = (id) => S.players.find((p) => p.id === id);
  const others = () => S.players.filter((p) => p.id !== S.me);
  const myBet = (id) => (S.bets[id] || {})[S.me] || { podium: ["", "", ""], bonus: "" };

  function toast(msg) {
    const t = document.getElementById("toast");
    t.textContent = msg; t.hidden = false;
    clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 2200);
  }

  async function api(path, body) {
    const r = await fetch(path, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (r.status === 401) { location.reload(); throw new Error("login"); }
    if (!r.ok) { const msg = await r.text(); toast(msg || "Fehler"); throw new Error(msg); }
    return r.json();
  }
  async function load() { S = await api("/api/state"); }
  async function post(path, body, rerender = true) {
    S = await api(path, body);
    if (rerender) render();
  }

  // ---------- picker: type to search athletes or nations ----------

  // kind: "athlete" | "nation"; gender: "W" | "M" | null; onlyNation: limit athletes to one nation
  function picker({ kind, gender, onlyNation, onlyNames, value, placeholder, onChange }) {
    const el = h(`<div class="pick"><span class="pflag"></span><input type="text" autocomplete="off" autocapitalize="words" spellcheck="false"><ul hidden></ul></div>`);
    const input = el.querySelector("input"), list = el.querySelector("ul"), pflag = el.querySelector(".pflag");
    input.placeholder = placeholder || (kind === "nation" ? "Nation…" : "Name…");
    let current = value || "";

    const label = (v) => (kind === "nation" ? (v ? nationName(v) : "") : v);
    const flagOf = (v) => (!v ? "" : kind === "nation" ? flag(v) : athleteNation(v) ? flag(athleteNation(v)) : "✏️");
    const show = () => { input.value = label(current); pflag.textContent = flagOf(current); };
    show();

    const items = () => {
      if (kind === "nation") return Object.keys(S.nations).map((c) => ({ value: c, text: nationName(c), sub: c, nation: c }));
      const start = onlyNames ? new Set(onlyNames) : null;
      return S.athletes.filter((a) => (!gender || a.gender === gender) && (!onlyNation || a.nation === onlyNation) && (!start || start.has(a.name))).map((a) => ({ value: a.name, text: a.name, sub: a.nation, nation: a.nation }));
    };
    // Nothing typed: the whole list, athletes grouped by nation (big nations first), to scroll through.
    // Typing filters it.
    const BIG = ["NOR", "FRA", "GER", "SWE", "ITA", "SUI", "AUT"];
    const nationRank = (c) => (BIG.includes(c) ? BIG.indexOf(c) : 100);
    const byNation = (a, b) => nationRank(a.nation) - nationRank(b.nation) || nationName(a.nation).localeCompare(nationName(b.nation), "de") || a.text.localeCompare(b.text, "de");
    function suggest() {
      const q = norm(input.value === label(current) ? "" : input.value);
      const words = q.split(/\s+/).filter(Boolean);
      const all = items().sort(byNation);
      const hits = q ? all.filter((it) => words.every((w) => norm(it.text + " " + it.sub + " " + nationName(it.nation)).includes(w))) : all;
      let html = "", lastNation = null;
      hits.forEach((it, i) => {
        if (kind === "athlete" && !q && it.nation !== lastNation) html += `<li class="grp">${flag(it.nation)} ${esc(nationName(it.nation))}</li>`;
        lastNation = it.nation;
        html += `<li data-i="${i}">${flag(it.nation)} ${esc(it.text)}${kind === "nation" || !q ? "" : ` <small>${esc(it.sub)}</small>`}</li>`;
      });
      list.innerHTML = html || `<li class="none">${kind === "nation" ? "Keine Nation gefunden" : "Nicht in der Liste – wird so übernommen"}</li>`;
      list.hidden = false;
      list.scrollTop = 0;
      list.querySelectorAll("li[data-i]").forEach((li) => li.addEventListener("click", () => {
        set(hits[li.dataset.i].value);
        input.blur();
      }));
    }
    // keep the focus in the field while tapping/scrolling the list (otherwise it closes)
    list.addEventListener("mousedown", (e) => e.preventDefault());
    function set(v) {
      const changed = v !== current;
      current = v; show(); list.hidden = true;
      if (changed) onChange(current);
    }
    input.addEventListener("focus", () => { input.select(); suggest(); });
    input.addEventListener("input", suggest);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); const first = list.querySelector("li[data-i]"); if (first && input.value) first.click(); else input.blur(); }
      if (e.key === "Escape") input.blur();
    });
    input.addEventListener("blur", () => {
      list.hidden = true;
      const typed = input.value.trim();
      if (!typed) return set("");
      if (typed === label(current)) return show();
      if (kind === "nation") {
        const hit = Object.keys(S.nations).find((c) => norm(c) === norm(typed) || norm(nationName(c)) === norm(typed));
        if (hit) return set(hit);
        toast("Bitte eine Nation aus der Liste wählen"); return show();
      }
      const hit = S.athletes.find((a) => norm(a.name) === norm(typed));
      set(hit ? hit.name : typed); // not in the list: keep as typed
    });
    el.getValue = () => current;
    return el;
  }

  // Bonus answer input for one question
  function bonusInput(q, race, value, onChange) {
    if (q.type === "number") {
      const el = h(`<input class="num" type="number" inputmode="numeric" min="0" step="1" placeholder="Zahl">`);
      el.value = value ?? "";
      el.addEventListener("change", () => onChange(el.value));
      el.getValue = () => el.value;
      return el;
    }
    if (q.type === "choice") {
      const el = h(`<div class="choices">${q.options.map((o) => `<button type="button" class="${o === value ? "on" : ""}">${esc(o)}</button>`).join("")}</div>`);
      let cur = value || "";
      el.querySelectorAll("button").forEach((b, i) => b.addEventListener("click", () => {
        cur = cur === q.options[i] ? "" : q.options[i];
        el.querySelectorAll("button").forEach((x, j) => x.classList.toggle("on", q.options[j] === cur));
        onChange(cur);
      }));
      el.getValue = () => cur;
      return el;
    }
    return picker({ kind: q.type, gender: race.gender === "X" ? null : race.gender, onlyNation: q.nation, onlyNames: S.entries?.[race.id], value, onChange });
  }

  const showAnswer = (q, v) => {
    if (!v && v !== 0) return `<span class="muted">–</span>`;
    if (q && q.type === "nation") return `${flag(v)} ${esc(nationName(v))}`;
    if (q && q.type === "athlete") return `${athleteNation(v) ? flag(athleteNation(v)) + " " : ""}${esc(v)}`;
    return esc(v);
  };
  const showPick = (race, v) => (race.team ? showAnswer({ type: "nation" }, v) : showAnswer({ type: "athlete" }, v));

  // ---------- "who are you?" ----------

  function renderWho() {
    const btn = document.getElementById("who");
    const me = player(S.me);
    btn.textContent = me ? `${me.name} · wechseln` : "";
    btn.hidden = !me;
    btn.onclick = () => { location.hash = "#/wer"; };
  }

  function viewWho() {
    const el = h(`<section class="card who"><h1>Wer bist du?</h1><div class="list"></div></section>`);
    const list = el.querySelector(".list");
    for (const p of S.players) {
      const b = h(`<button type="button" class="big ${p.id === S.me ? "on" : ""}">${esc(p.name)}</button>`);
      b.onclick = async () => { await post("/api/me", { id: p.id }, false); location.hash = "#/"; render(); };
      list.append(b);
    }
    if (S.players.length < S.maxPlayers) {
      const f = h(`<form class="row newname"><input type="text" maxlength="30" placeholder="${S.players.length ? "Neu? Dein Name" : "Dein Name"}" required><button type="submit">➜</button></form>`);
      f.onsubmit = async (e) => { e.preventDefault(); await post("/api/players", { name: f.querySelector("input").value }, false); location.hash = "#/"; render(); };
      list.append(f);
    }
    if (player(S.me)) {
      const r = h(`<form class="row rename"><input type="text" maxlength="30" value="${esc(player(S.me).name)}"><button type="submit">Name ändern</button></form>`);
      r.onsubmit = async (e) => { e.preventDefault(); await post("/api/rename", { name: r.querySelector("input").value }); toast("Name geändert"); };
      el.append(h(`<p class="muted small">Dein Name in der App:</p>`), r);
    }
    return el;
  }

  // ---------- races list ----------

  // hours since the start of a race
  const hoursSince = (race) => (Date.parse(S.now) - Date.parse(race.startSwiss)) / 3600e3;
  const missingBonus = (race) => S.results[race.id] && S.questions[race.id] && !S.results[race.id].bonus;
  const revealed = (race) => !!S.reveals[race.id];
  const resultLate = (race) => revealed(race) && !S.results[race.id] && hoursSince(race) > 3;

  function status(race) {
    const res = S.results[race.id], lock = S.locks[race.id];
    if (res) {
      const mine = S.scores.perRace[race.id]?.[S.me]?.total ?? 0;
      return `${missingBonus(race) ? `<span class="chip warn" title="Bonusantwort fehlt">⚠️</span>` : ""}<span class="chip done">✅ +${mine}</span>`;
    }
    if (lock && !revealed(race)) return `<span class="chip live">📺 läuft</span>`;
    if (lock) return resultLate(race) ? `<span class="chip warn">⚠️ Ergebnis fehlt</span>` : `<span class="chip live">⏳</span>`;
    const b = myBet(race.id);
    const mineDone = (b.podium || []).filter(Boolean).length === 3;
    const otherDone = others().some((o) => (S.bets[race.id] || {})[o.id]?.done || (S.bets[race.id] || {})[o.id]?.podium?.filter(Boolean).length === 3);
    return `${otherDone ? `<span class="chip other" title="${esc(others()[0]?.name || "")} hat getippt">👀</span>` : ""}<span class="chip ${mineDone ? "ok" : "todo"}" title="${mineDone ? "getippt" : "noch tippen"}">${mineDone ? "✔️" : "✏️"}</span>`;
  }

  function viewRaces() {
    const el = h(`<div></div>`);
    const groups = [];
    for (const r of S.races) {
      const k = eventKey(r);
      let g = groups.find((x) => x.key === k);
      if (!g) groups.push((g = { key: k, venue: r.venue, races: [] }));
      g.races.push(r);
    }
    const isDone = (r) => !!S.results[r.id];
    const open = groups.filter((g) => g.races.some((r) => !isDone(r)));
    const past = groups.filter((g) => g.races.every(isDone));

    const card = (g) => {
      const c = h(`<section class="card event"><h2>${esc(g.venue)} <small>${fmt(g.races[0].startSwiss, { day: "numeric", month: "numeric" })}–${fmt(g.races.at(-1).startSwiss, { day: "numeric", month: "numeric" })}</small></h2></section>`);
      for (const r of g.races) {
        c.append(h(`<a class="race ${isDone(r) ? "past" : ""}" href="#/r/${encodeURIComponent(r.id)}">
          <span class="when">${when(r)}</span><span class="what">${esc(raceTitle(r))}</span><span class="st">${status(r)}</span></a>`));
      }
      return c;
    };
    open.slice(0, 3).forEach((g) => el.append(card(g)));
    if (open.length > 3) {
      const d = h(`<details class="more"><summary>Zukünftige Rennen (${open.slice(3).reduce((n, g) => n + g.races.length, 0)})</summary></details>`);
      open.slice(3).forEach((g) => d.append(card(g)));
      el.append(d);
    }
    if (past.length) {
      const d = h(`<details class="more"><summary>Vergangene Rennen (${past.reduce((n, g) => n + g.races.length, 0)})</summary></details>`);
      past.reverse().forEach((g) => d.append(card(g)));
      el.append(d);
    }
    return el;
  }

  // ---------- one race ----------

  function betForm(item, q, label, initial, onSave) {
    // item: race or overall; returns a form element that autosaves via onSave({podium, bonus})
    const team = !!item.team;
    const gender = item.gender === "X" ? null : item.gender;
    const f = h(`<div class="betform"><h3>${esc(label)}</h3><ol class="podium"></ol></div>`);
    const ol = f.querySelector("ol");
    let podium = [...(initial.podium || ["", "", ""])];
    let bonus = initial.bonus || "";
    const changed = () => {
      const dup = podium.filter(Boolean).map(norm).some((v, i, a) => a.indexOf(v) !== i);
      f.querySelector(".dup").hidden = !dup;
      onSave({ podium, bonus });
    };
    ["🥇", "🥈", "🥉"].forEach((medal, i) => {
      const li = h(`<li><span class="medal">${medal}</span></li>`);
      li.append(picker({ kind: team ? "nation" : "athlete", gender, onlyNames: item.id ? S.entries?.[item.id] : null, value: podium[i], onChange: (v) => { podium[i] = v; changed(); } }));
      ol.append(li);
    });
    f.append(h(`<p class="warn dup" hidden>Zweimal dieselbe Wahl.</p>`));
    if (q) {
      const b = h(`<div class="bonus"><p class="q"><span class="tag">${q.insider ? "Insider ⭐" : "Bonus"}</span> ${esc(q.text)}</p></div>`);
      b.append(bonusInput(q, item, bonus, (v) => { bonus = v; changed(); }));
      f.append(b);
    }
    return f;
  }

  function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

  function compareTable(item, q, result, scores, w) {
    const ps = S.players;
    const bets = S.bets[item.id] || {};
    const rows = [0, 1, 2].map((i) => `<tr><th>${["🥇", "🥈", "🥉"][i]}</th>
      ${result ? `<td class="res">${showPick(item, result.podium[i])}</td>` : ""}
      ${ps.map((p) => {
        const v = bets[p.id]?.podium?.[i];
        const pts = scores?.[p.id]?.lines?.[i];
        return `<td class="${pts === w.exact ? "hit" : pts ? "near" : ""}">${showPick(item, v)}${result ? ` <small class="pts">${pts ? "+" + pts : ""}</small>` : ""}</td>`;
      }).join("")}</tr>`).join("");
    const bonusRow = q ? `<tr class="brow"><th>Bonus</th>${result ? `<td class="res">${showAnswer(q, result.bonus)}</td>` : ""}${ps.map((p) => {
      const pts = scores?.[p.id]?.bonus;
      return `<td class="${pts === S.points.bonus.exact ? "hit" : pts ? "near" : ""}">${showAnswer(q, bets[p.id]?.bonus)}${result ? ` <small class="pts">${pts ? "+" + pts : ""}</small>` : ""}</td>`;
    }).join("")}</tr>` : "";
    const totalRow = result ? `<tr class="sum"><th></th><td></td>${ps.map((p) => {
      const s = scores?.[p.id];
      return `<td><b>${s ? s.total : 0} P.</b>${s?.allThree ? ` <small>(inkl. +${s.allThree} alle drei)</small>` : ""}</td>`;
    }).join("")}</tr>` : "";
    return `<div class="tablewrap"><table class="compare"><thead><tr><th></th>${result ? `<th>Ergebnis</th>` : ""}${ps.map((p) => `<th>${esc(p.name)}</th>`).join("")}</tr></thead>
      <tbody>${rows}${bonusRow}${totalRow}</tbody></table></div>`;
  }

  function viewRace(id) {
    const race = S.races.find((r) => r.id === id);
    if (!race) return h(`<p class="center">Rennen nicht gefunden. <a href="#/">Zurück</a></p>`);
    const q = S.questions[race.id];
    const lock = S.locks[race.id], result = S.results[race.id];
    const el = h(`<div><a class="back" href="#/">‹ Rennen</a>
      <section class="card head"><h1>${esc(raceTitle(race))}</h1><p class="muted">${esc(race.venue)} · ${when(race)}${race.distance ? " · " + esc(race.distance) : ""}${race.timeUnverified ? " · Zeit ungeprüft" : ""}</p>${S.entries?.[race.id] ? `<p class="muted small">✓ offizielle Startliste (${S.entries[race.id].length} am Start)</p>` : race.team ? "" : `<p class="muted small">Startliste noch nicht veröffentlicht – Auswahl aus allen Weltcup-Teilnehmenden</p>`}</section></div>`);

    if (!lock) {
      const card = h(`<section class="card"></section>`);
      const saveBet = debounce(async (bet) => {
        S = await api("/api/bet", { id: race.id, ...bet });
        card.querySelector(".saved").textContent = "gespeichert ✓";
      }, 350);
      card.append(betForm(race, q, "Dein Tipp", myBet(race.id), (bet) => { card.querySelector(".saved").textContent = "…"; saveBet(bet); }));
      card.append(h(`<p class="saved muted small">${(S.bets[race.id] || {})[S.me] ? "gespeichert ✓" : "wird automatisch gespeichert"}</p>`));
      const answered = Object.values(S.bets[race.id] || {}).some((b) => b.bonus || b.hidden);
      if (q && !answered) {
        const rr = h(`<button type="button" class="link" title="Geht, bis jemand die Bonusfrage beantwortet hat">🎲 andere Bonusfrage (doofe Frage?)</button>`);
        rr.onclick = () => post("/api/reroll", { id: race.id });
        card.append(rr);
      }
      for (const o of others()) {
        const ob = (S.bets[race.id] || {})[o.id];
        card.append(h(`<p class="partner">${esc(o.name)}: ${ob?.done ? "hat getippt ✓" : ob ? "tippt gerade…" : "noch kein Tipp"}</p>`));
      }
      el.append(card);
      const lk = h(`<button type="button" class="lockbtn">📺 Los geht's!</button>`);
      lk.onclick = async () => {
        if (!confirm("Tipps für beide sperren? Danach seht ihr die Tipps des anderen.")) return;
        await post("/api/lock", { id: race.id });
      };
      el.append(lk, h(`<p class="muted small center">Drückt es, wenn ihr anfangt zu schauen: sperrt die Tipps von euch beiden.</p>`));
      return el;
    }

    const scores = S.scores.perRace[race.id];
    if (!revealed(race)) {
      // watching: both bets visible, no result anywhere
      el.append(h(`<section class="card"><p class="muted">📺 Gesperrt ${fmt(lock.at, { hour: "2-digit", minute: "2-digit" })}${player(lock.by) ? " von " + esc(player(lock.by).name) : ""}. Viel Spass beim Schauen!</p>${compareTable(race, q, null, null, S.points.race)}</section>`));
      const rv = h(`<button type="button" class="lockbtn">🏁 Ergebnis zeigen</button>`);
      rv.onclick = async () => { if (confirm("Ergebnis jetzt anzeigen?")) await post("/api/reveal", { id: race.id }); };
      const un = h(`<button type="button" class="link center-link">🔓 doch noch nicht – entsperren</button>`);
      un.onclick = () => post("/api/unlock", { id: race.id });
      el.append(rv, un);
      return el;
    }
    el.append(h(`<section class="card">${compareTable(race, q, result, scores, S.points.race)}</section>`));

    const resCard = h(`<section class="card"></section>`);
    let draft = { podium: [...(result?.podium || ["", "", ""])], bonus: result?.bonus || "" };
    const form = betForm(race, q, result ? "Ergebnis korrigieren" : "Ergebnis eintragen", draft, (v) => (draft = v));
    const save = h(`<button type="button" class="primary">Ergebnis speichern</button>`);
    save.onclick = async () => { await post("/api/result", { id: race.id, ...draft }); toast("Punkte berechnet"); };

    if (result) {
      if (result.auto) {
        const src = (result.sources || [])[0];
        resCard.append(h(`<p class="muted small">Ergebnis automatisch aus der offiziellen IBU-Rangliste${src ? ` (<a href="${esc(src)}" target="_blank" rel="noopener">PDF</a>)` : ""}.</p>`));
      }
      if (missingBonus(race)) {
        resCard.append(h(`<p class="warnbox">${q?.manual ? "✍️ Diese Bonusfrage steht in keiner offiziellen Liste – bitte selber eintragen." : "⚠️ Die Bonusantwort konnte nicht automatisch gelesen werden – bitte selber eintragen."}</p>`), form, save);
      } else {
        const d = h(`<details class="fix"><summary>✏️ Ergebnis korrigieren</summary></details>`);
        d.append(form, save);
        resCard.append(d);
      }
    } else if (resultLate(race)) {
      resCard.append(h(`<p class="warnbox">⚠️ Das Ergebnis konnte (noch) nicht automatisch geholt werden – bitte selber eintragen.</p>`), form, save);
    } else {
      resCard.append(h(`<p class="muted">⏳ Das Ergebnis kommt automatisch, ca. 30 Minuten nach dem Rennen. Einfach später nochmals reinschauen.</p>`));
      const d = h(`<details class="fix"><summary>✏️ selber eintragen</summary></details>`);
      d.append(form, save);
      resCard.append(d);
    }
    el.append(resCard);
    return el;
  }

  // ---------- overall World Cup ----------

  function viewOverall() {
    const el = h(`<div></div>`);
    const half = S.races.find((r) => r.id === S.halfway);
    for (const gender of ["W", "M"]) {
      const sec = h(`<section class="card"><h1>Gesamtweltcup ${GENDER[gender]}</h1></section>`);
      const st = S.standings[gender];
      for (const kind of ["start", "mid"]) {
        const o = S.overall.find((x) => x.kind === kind && x.gender === gender);
        const w = kind === "start" ? S.points.overallStart : S.points.overallMid;
        const title = kind === "start" ? "Tipp vom Saisonstart" : "Tipp zur Saisonhälfte";
        const sub = kind === "start" ? `${w.exact} P. richtiger Platz · ${w.onPodium} P. auf dem Podest` : `${w.exact} P. / ${w.onPodium} P.${half ? ` · sperren bei Saisonhälfte (${esc(raceTitle(half))}, ${fmt(half.startSwiss, { day: "numeric", month: "numeric" })})` : ""}`;
        const box = h(`<div class="ov"><h2>${title}</h2><p class="muted small">${sub}</p></div>`);
        if (!S.locks[o.id]) {
          const saved = h(`<p class="saved muted small"></p>`);
          const saveBet = debounce(async (bet) => { S = await api("/api/bet", { id: o.id, podium: bet.podium }); saved.textContent = "gespeichert ✓"; }, 350);
          box.append(betForm(o, null, "Dein Tipp", myBet(o.id), (bet) => { saved.textContent = "…"; saveBet(bet); }), saved);
          const lk = h(`<button type="button" class="lockbtn small">🔒 Tipp festmachen (für beide)</button>`);
          lk.onclick = async () => { if (confirm("Tipps von euch beiden festmachen?")) await post("/api/lock", { id: o.id }); };
          box.append(lk);
        } else {
          const res = st && st.podium && st.podium.some(Boolean) ? st : null;
          box.append(h(`<div>${compareTable(o, null, res, S.scores.perRace[o.id], w)}${res && !res.final ? `<p class="muted small">Punkte gelten erst beim Endstand – jetzt nur „wenn jetzt Saisonende wäre“.</p>` : ""}</div>`));
        }
        sec.append(box);
      }
      // current standings: automatic (after the last race you've seen), else by hand
      if (st?.auto) {
        const after = S.races.find((r) => r.id === st.after);
        sec.append(h(`<div class="ov"><h2>${st.final ? "Endstand" : "Aktueller Stand"}</h2><p class="muted small">${after ? `nach ${esc(raceTitle(after))}, ${esc(after.venue)}` : "nach den ersten Rennen"} · automatisch (IBU)</p>
          <ol class="standings">${st.top.map((a) => `<li>${showPick({}, a.name)} <small>${a.total} P.</small></li>`).join("")}</ol></div>`));
        el.append(sec);
        continue;
      }
      const box = h(`<details class="ov"><summary>Aktueller Stand eintragen${st?.final ? " (Endstand ✓)" : ""}</summary></details>`);
      let draft = { podium: [...(st?.podium || ["", "", ""])] };
      box.append(betForm({ gender }, null, "Gesamtweltcup jetzt: Platz 1–3", draft, (v) => (draft = v)));
      const fin = h(`<label class="check"><input type="checkbox" ${st?.final ? "checked" : ""}> Saison ist fertig (Endstand)</label>`);
      const sv = h(`<button type="button" class="primary">Stand speichern</button>`);
      sv.onclick = async () => { await post("/api/standings", { gender, podium: draft.podium, final: fin.querySelector("input").checked }); toast("Gespeichert"); };
      box.append(fin, sv);
      sec.append(box);
      el.append(sec);
    }
    return el;
  }

  // ---------- leaderboard ----------

  function viewBoard() {
    const ps = S.players;
    const sc = S.scores;
    const el = h(`<div></div>`);
    const big = (title, values, note) => {
      const max = Math.max(...ps.map((p) => values[p.id] || 0));
      return `<section class="card board"><h2>${title}</h2><div class="duel">${ps.map((p) => `<div class="${values[p.id] === max && max > 0 && ps.length > 1 && ps.some((x) => values[x.id] !== max) ? "lead" : ""}"><span class="n">${esc(p.name)}</span><span class="v">${values[p.id] || 0}</span></div>`).join("")}</div>${note ? `<p class="muted small">${note}</p>` : ""}</section>`;
    };
    // "this weekend": event of the next unfinished race, or the last one
    const evKeys = [...new Set(S.races.map(eventKey))];
    const nextOpen = S.races.find((r) => !S.results[r.id]);
    let cur = nextOpen ? eventKey(nextOpen) : evKeys.at(-1), lastWeek = false;
    // if the current event has no result yet but the previous one just ended, show the previous one
    if (cur && !sc.perEvent[cur]) {
      const i = evKeys.indexOf(cur);
      if (i > 0 && sc.perEvent[evKeys[i - 1]]) { cur = evKeys[i - 1]; lastWeek = true; }
    }
    const curRace = S.races.find((r) => eventKey(r) === cur);
    el.append(h(big("Saison", sc.total, "Rennen + Gesamtweltcup-Tipps (die zählen erst beim Endstand).")));
    if (curRace) el.append(h(big(`${lastWeek ? "Letzte Woche" : "Diese Woche"} <small>(${esc(curRace.venue)})</small>`, sc.perEvent[cur] || {}, "")));
    el.append(h(big("Wenn jetzt Saisonende wäre", sc.ifEndedNow, "Mit dem aktuellen Gesamtweltcup-Stand (Tab 🌍).")));

    // Details: every weekend, every race, how the points came about
    const doneEvents = evKeys.filter((k) => sc.perEvent[k]).reverse();
    if (doneEvents.length) {
      const sec = h(`<section class="card"><h2>Details pro Rennen</h2></section>`);
      for (const k of doneEvents) {
        const races = S.races.filter((r) => eventKey(r) === k && S.results[r.id]);
        const parts = (s) => {
          if (!s) return "0";
          const pod = s.lines.filter(Boolean).join("+") || "0";
          return `${s.total}<small>Podest ${pod}${s.allThree ? "+" + s.allThree : ""} · Bonus ${s.bonus}</small>`;
        };
        const rows = races.map((r) => `<tr><td><a href="#/r/${encodeURIComponent(r.id)}">${fmt(r.startSwiss, { weekday: "short", day: "numeric", month: "numeric" })} ${esc(raceTitle(r))}</a></td>${ps.map((p) => `<td>${parts(sc.perRace[r.id]?.[p.id])}</td>`).join("")}</tr>`).join("");
        const d = h(`<details class="evd"><summary><span>${esc(races[0].venue)}</span><span class="sumpts">${ps.map((p) => `${esc(p.name)} ${sc.perEvent[k][p.id] || 0}`).join(" · ")}</span></summary>
          <div class="tablewrap"><table class="list"><thead><tr><th></th>${ps.map((p) => `<th>${esc(p.name)}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div></details>`);
        sec.append(d);
      }
      sec.append(h(`<p class="muted small">Tippe auf ein Rennen für alle Tipps und das Ergebnis.</p>`));
      el.append(sec);
    }
    const P = S.points;
    el.append(h(`<section class="card rules"><h2>Punkte</h2><ul>
      <li>Podest: <b>${P.race.exact}</b> richtiger Platz · <b>${P.race.onPodium}</b> auf dem Podest, falscher Platz · <b>+${P.race.allThree}</b> alle drei genau richtig</li>
      <li>Bonusfrage: <b>${P.bonus.exact}</b> genau richtig · bei Zahlen ohne Treffer: <b>${P.bonus.closest}</b> für wer näher dran ist</li>
      <li>Gesamtweltcup Saisonstart: <b>${P.overallStart.exact}</b> / <b>${P.overallStart.onPodium}</b> · Saisonhälfte: <b>${P.overallMid.exact}</b> / <b>${P.overallMid.onPodium}</b></li>
      <li>Kein Tipp = 0 Punkte. Tippen geht bis „📺 Los geht's!“. Das Ergebnis erscheint erst nach „🏁 Ergebnis zeigen“.</li></ul></section>`));
    return el;
  }

  // ---------- router ----------

  function render() {
    renderWho();
    const hash = location.hash || "#/";
    let view, tab = "races";
    if (!S.me || hash === "#/wer") view = viewWho();
    else if (hash.startsWith("#/r/")) view = viewRace(decodeURIComponent(hash.slice(4)));
    else if (hash === "#/rangliste") { view = viewBoard(); tab = "board"; }
    else if (hash === "#/weltcup") { view = viewOverall(); tab = "overall"; }
    else view = viewRaces();
    document.querySelectorAll("#tabs a").forEach((a) => a.classList.toggle("on", a.dataset.tab === tab));
    document.getElementById("tabs").hidden = !S.me;
    main.replaceChildren(view);
  }

  addEventListener("hashchange", () => { render(); scrollTo(0, 0); });
  // refresh when coming back to the tab (the other one may have bet or locked)
  document.addEventListener("visibilitychange", async () => {
    if (document.visibilityState !== "visible" || document.activeElement?.tagName === "INPUT") return;
    await load(); render();
  });
  load().then(render);
})();
