# Sals Guesser

A personal GeoGuessr-style game on Google Street View: Solo, Versus a bot (levels 1–10), and Play with friends (lobbies of up to 10 players), with profiles, stats and a leaderboard.

Play: https://alex-salvatore.github.io/

## How it's built

- Static site on GitHub Pages: `index.html`, `style.css`, `app.js` (game engine), `online.js` (profiles, stats, lobbies), `locations.js`, `config.js`.
- Google Maps JavaScript API for Street View and the maps. The key in `config.js` is locked to `https://alex-salvatore.github.io/*` and to the Maps JavaScript API only.
- Firebase project `sals-guesser-online` on the free Spark plan (no billing account): username/password sign-in and a Firestore database. Usernames are stored as `<name>@players.sals-guesser.app` sign-in emails.

## Data

- `users/{uid}`: name and stats (`stats.lobby`, `stats.bot`, `stats.solo`: games, wins, rounds, guessed, points, km; solo also has `best` (all-time) and `bestBy.{seconds}` (best per timer setting)).
- `lobbies/{CODE}`: host, players (max 10), settings, status (`waiting` → `playing` → `results` → … → `done`), locations, round timing, `resultsAt` (server time the round's results appeared).
- `lobbies/{CODE}/guesses/{game}_{round}_{uid}`: each player's guess and points.
- `lobbies/{CODE}/messages/{id}`: chat messages (sender, name, text up to 200 characters, the lobby's `createdAt`, server time). The app loads the latest 100. Only the lobby's players can read or send them, and nobody can once the lobby is closed.
- Security rules live in `firestore.rules`. Signed-in only; you can only edit your own profile and submit your own guesses; players can join (add only themselves) while a lobby is waiting and leave (remove only themselves) at any time; if the host doesn't move on within 20 seconds of results, any player can.
- The rules aren't deployed from this repo: after changing `firestore.rules`, run the tests, then paste the file into Firebase console → Firestore → Rules and publish it together with the matching code.

## Tests

- Rules: `cd tests && npm install && npm test` runs `tests/rules.test.mjs` against the Firebase emulator (needs Java). Google Cloud Shell has everything installed.

## Lobby rules

The host creates a lobby and shares the link (`#lobby-CODE`). Everyone sees the same places. When the first player guesses, everyone else has 15 seconds. Most points after all rounds wins, and wins and accuracy are saved to each profile. One-player lobbies don't count toward stats. Quitting a bot or friends game after round 1 has been scored counts as a loss, unless the host ends the game for everyone.

## Cost

- Firebase Spark plan: free, no card. Free daily limits (20K writes, 50K reads) cover dozens of 10-player games a day.
- Google Maps: each player session uses 1 Street View panorama and up to 3 map loads from the free monthly allowance.

Test without Google: add `?demo=1` to the address.
