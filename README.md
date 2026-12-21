# Sals Guesser

A personal GeoGuessr-style game on Google Street View: Solo, Versus a bot (levels 1–10), and Play with friends (lobbies of up to 10 players), with profiles, stats and a leaderboard.

Play: https://alex-salvatore.github.io/

## How it's built

- Static site on GitHub Pages: `index.html`, `style.css`, `app.js` (game engine), `online.js` (profiles, stats, lobbies), `locations.js`, `config.js`.
- Google Maps JavaScript API for Street View and the maps. The key in `config.js` is locked to `https://alex-salvatore.github.io/*` and to the Maps JavaScript API only.
- Firebase project `sals-guesser-online` on the free Spark plan (no billing account): username/password sign-in and a Firestore database. Usernames are stored as `<name>@players.sals-guesser.app` sign-in emails.

## Data

- `users/{uid}`: name and stats (`stats.lobby`, `stats.bot`, `stats.solo`: games, wins, rounds, guessed, points, km, best).
- `lobbies/{CODE}`: host, players (max 10), settings, status (`waiting` → `playing` → `results` → … → `done`), locations, round timing.
- `lobbies/{CODE}/guesses/{game}_{round}_{uid}`: each player's guess and points.
- Security rules: signed-in only; you can only edit your own profile and submit your own guesses; players can only add or remove themselves while a lobby is waiting.

## Lobby rules

The host creates a lobby and shares the link (`#lobby-CODE`). Everyone sees the same places. When the first player guesses, everyone else has 15 seconds. Most points after all rounds wins, and wins and accuracy are saved to each profile.

## Cost

- Firebase Spark plan: free, no card. Free daily limits (20K writes, 50K reads) cover dozens of 10-player games a day.
- Google Maps: each player session uses 1 Street View panorama and up to 3 map loads from the free monthly allowance.

Test without Google: add `?demo=1` to the address.
