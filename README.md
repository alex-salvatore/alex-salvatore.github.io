# Sals Guesser

A personal GeoGuessr-style game: you're dropped somewhere on Google Street View, you can look around and move, then you pin your guess on the map. The closer you are, the more points you get (up to 5,000 a round, 5 rounds).

Play: https://alex-salvatore.github.io/

## Google API key (one-time setup)

1. Go to https://console.cloud.google.com/ and create a project (e.g. "Sals Guesser").
2. Set up billing for the project (a card is required, but personal use stays inside the free monthly allowance).
3. Turn on **Maps JavaScript API** (APIs & Services → Library).
4. Create an API key (APIs & Services → Credentials → Create credentials → API key), then edit it:
   - **Application restrictions:** Websites → add `https://alex-salvatore.github.io/*`
   - **API restrictions:** Restrict key → Maps JavaScript API
5. Safety cap: Google Maps Platform → Quotas → Maps JavaScript API → lower the per-day limits (e.g. 150 a day) so usage can't pass the free allowance. Also add a budget alert under Billing → Budgets & alerts.
6. Open the game, tap **Settings**, paste the key, tap **Save**. (Or put it in `config.js`.)

## Cost notes

- Street View is billed per panorama *object* created. The game creates one per session and reuses it, and moving around inside it is free.
- Finding random Street View spots (StreetViewService) is free.
- The guess and result maps are Google Maps (Dynamic Maps: 10,000 free loads a month). Each map is created once per session and reused.
- `?demo=1` swaps in a free OpenStreetMap map so the game can be tested without a key.

## Files

`index.html`, `style.css`, `app.js` (game), `locations.js` (areas with coverage), `config.js` (optional key and settings), `manifest.webmanifest` + `icon.svg` (Home Screen app).

Test without Google: add `?demo=1` to the address.
