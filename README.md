# Biathlon-Tipp

Status: Claude-Notizen / Recherche, von Lara ungeprüft (rules inside = Lara's decisions of 28.11.2026)

A private betting game for two people on every IBU Biathlon World Cup race
(season 2026/27). Per race: pick places 1–3 (athletes, or nations in relays)
plus one bonus question. On top, a bet on the overall World Cup (women and
men) at the start of the season and again at mid-season. The page is in German.

- **No lock at race start.** You often watch later, so bets stay open until
  one of you presses **"📺 Los geht's!"**. That locks both bets for that race;
  only then you see the other one's picks.
- **No spoilers.** Results (and points, leaderboard) stay hidden until one of you
  presses **"🏁 Ergebnis zeigen"** after watching.
- **Login:** one shared password, then "Wer bist du?": each person types their
  name the first time, and the browser remembers it (cookie). Switching is on trust.
- **World Cup standings** (overall, after each individual race, PDF C78B) are read too: they answer "Wechselt das Gelbe Trikot?" and fill the Gesamtweltcup tab, always only up to the last race you revealed.
- **Results come automatically.** From 30 min after the start the server checks
  the official IBU result PDFs (public, on `ibu.blob.core.windows.net`): every
  10 min for 6 h, then hourly, for up to 4 days. It fills in the podium and,
  where possible, the bonus answer (`lib/ibu.js` reads the PDFs, `lib/resolve.js`
  turns them into answers). If something can't be read, the race page shows
  "⚠️ … bitte selber eintragen". A result entered by hand is never overwritten.
  Test the reader: `node scripts/ibu-test.js <raceId>`.
- **One dependency:** Node.js (>= 20) plus `pdfjs-dist` to read the PDFs. Password, names and bets are
  never part of this repo; they live only in `data/` (gitignored) on the server.

## Points

Approved by both players on 28.11.2026. Weights are in `points.json` (can be overridden per server in `data/config.json` → `"points"`).
Changing them recalculates everything.

| What | Points |
|---|---|
| Podium: right athlete/nation in the right place | 5 |
| Podium: on the podium, but in another place | 2 |
| All three in the right order | +1 |
| Bonus question exact | 3 |
| Number questions: nobody exact → whoever is closer | 1 |
| Overall World Cup, start-of-season bet | 20 right place / 8 on the podium |
| Overall World Cup, mid-season bet | 10 / 4 |

Overall World Cup points count in the season total only once the final
standings are marked as final; before that they show up in "Wenn jetzt
Saisonende wäre".

## Files

| Path | What |
|---|---|
| `server.js` | the whole server: login, players, bets, lock, results, scores |
| `lib/questions.js` | bonus question pool and how questions are assigned to races |
| `lib/scoring.js` | points calculation |
| `lib/ibu.js` | reads the official IBU result + analysis PDFs |
| `lib/resolve.js` | turns them into podium + bonus answer |
| `points.json` | point weights |
| `seed/races.json` | all World Cup races of the season (Swiss time) |
| `seed/athletes.json`, `seed/nations.json` | the World Cup field, for the pickers |
| `public/` | the page (`app.html`, `app.js`, `style.css`, snow from the advent calendar) |
| `data/config.json` | password + secret (see `config.example.json`), **not committed** |
| `data/state.json` | players, bets, locks, results, assigned questions, **not committed** |

Each race gets its bonus question once (saved in `state.json`), so changing the
pool later doesn't change questions that already exist. Before anyone has
answered it, "🎲 andere Bonusfrage" swaps it.

## Run locally

```sh
cp config.example.json data/config.json   # then edit: secret (long random), password
npm install
npm start                                  # http://localhost:3000
```

## Server

Runs at https://biathlon.laraas.ch since 28.11.2026 (Lara's VPS, Docker, Caddy for HTTPS).
The setup on the server is `~/server/` with `.env` (`DOMAIN=laraas.ch`) plus the two
files from `deploy/` (Caddy + this app). Bets and the password live in the Docker volume
`server_biathlon_data` (`config.json`, `state.json`, `backups/`); updates never touch it.

**Update after a change** (on the server, in `~/server`):

```sh
docker compose build biathlon && docker compose up -d
```

**Set a new password** (on the server, in `~/server`, one line at a time):

```sh
read -r -p "Passwort: " P; echo "Gespeichert wird: [$P]"
printf '{"secret":"%s","password":"%s"}\n' "$(openssl rand -hex 24)" "$P" > config.json
docker compose cp config.json biathlon:/data/config.json
docker compose restart biathlon && rm config.json && clear && echo fertig
```

**Logs** (never show results): `docker compose logs --tail 20 biathlon`

Lessons from the first setup: the provider's own firewall (Infomaniak Manager → VPS → Firewall)
must allow TCP 80 and 443, otherwise Caddy can't get a certificate; long pasted
command blocks break in the terminal, so `deploy/` files are downloaded with `curl` instead.
