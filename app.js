(() => {
  "use strict";
  const cfg = window.SG_CONFIG || {};
  const AREAS = window.SG_AREAS;
  const DEMO = new URLSearchParams(location.search).has("demo");
  const $ = (id) => document.getElementById(id);
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch {} }
  };

  let ROUNDS = cfg.rounds || 5;
  // The Maps key lives only in config.js. Older versions saved a copy on the device; remove it so it can't override the real one.
  try { localStorage.removeItem("sg_key"); } catch {}
  const apiKey = cfg.googleMapsKey || "";
  let seconds = Number(store.get("sg_secs", cfg.secondsPerRound ?? 120));

  // ---------- helpers ----------
  const fmt = (n) => Math.round(n).toLocaleString("en-US");
  const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  function distanceKm(a, b) {
    const R = 6371, r = Math.PI / 180;
    const dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  function scoreFor(km) {
    if (km == null) return 0;
    if (km < 0.05) return 5000;
    return Math.round(5000 * Math.exp(-km / 2000));
  }
  function distText(km) {
    if (km == null) return "No guess";
    const mi = km * 0.621371;
    if (km < 1) return `${Math.round(km * 1000)} m`;
    return `${fmt(km)} km · ${fmt(mi)} mi`;
  }
  function show(id) {
    document.querySelectorAll(".screen").forEach((s) => s.classList.toggle("active", s.id === id));
  }
  function pickArea() {
    const total = AREAS.reduce((s, a) => s + a[5], 0);
    let r = Math.random() * total;
    for (const a of AREAS) { r -= a[5]; if (r <= 0) return a; }
    return AREAS[0];
  }
  const randIn = (a) => ({ lat: a[1] + Math.random() * (a[2] - a[1]), lng: a[3] + Math.random() * (a[4] - a[3]) });
  const COLORS = { you: "#16a34a", real: "#f59e0b", bot: "#ef4444" };
  const colorOf = (kind) => COLORS[kind] || kind; // a kind can also be a plain colour (lobby players)

  // ---------- versus bot ----------
  // Difficulty 1-10 sets how close the bot guesses and how fast it locks in.
  // Places that are easy to recognise make it quicker and closer; hard ones slow it down and throw it off.
  const VS_SECONDS = 15;
  const AREA_HARDNESS = {
    "Japan": .15, "UK & Ireland": .2, "Italy": .2, "France": .25, "Spain & Portugal": .25, "Israel": .2,
    "Taiwan": .2, "South Korea": .2, "Greece": .25, "New Zealand": .3, "Sri Lanka": .3, "Thailand": .35,
    "USA West": .4, "USA Central": .5, "USA East": .4, "Canada": .45, "Germany & Benelux": .35, "Nordics": .45,
    "Australia East": .4, "Australia West": .5, "South Africa": .4, "Philippines": .4, "Malaysia": .4,
    "Mexico": .55, "Chile": .5, "Uruguay": .55, "Turkey": .5, "Poland & Czechia": .55, "Baltics": .6,
    "Guatemala": .6, "Ecuador": .6, "Colombia": .6, "Peru": .65, "Indonesia": .65, "India": .6,
    "Balkans": .7, "Romania & Bulgaria": .7, "Argentina": .7, "Brazil": .7, "Senegal": .7, "Alaska": .55,
    "Kenya & Uganda": .75, "Ghana & Nigeria": .75, "Russia West": .8, "Mongolia": .85
  };
  const levelName = (l) => (l <= 3 ? "Easy" : l <= 6 ? "Medium" : l <= 8 ? "Hard" : "Expert");
  function hardnessFor(area) {
    const h = AREA_HARDNESS[area] ?? 0.5;
    return Math.min(1, Math.max(0, h + (Math.random() - 0.5) * 0.3)); // every round varies a bit
  }
  function botDelaySeconds(level, hard) {
    const base = 70 * Math.pow(0.82, level - 1);            // level 1 ≈ 70 s, level 10 ≈ 12 s
    return base * (0.7 + hard * 0.6) * (0.8 + Math.random() * 0.4);
  }
  // Rushed guesses are worse: if the bot locks in before it was ready (you guessed fast and it only got
  // 15 seconds, or the round clock ran out), its error grows. Fully rushed ≈ 3.5x farther off.
  function rushFactor(usedSec, wantedSec) {
    const ready = Math.min(1, Math.max(0, usedSec / Math.max(1, wantedSec)));
    return 1 + 2.5 * Math.pow(1 - ready, 1.5);
  }
  // Land map (land.js): the bot never guesses in the ocean.
  let landGrid = null;
  function isLand(lat, lng) {
    const L = window.SG_LAND;
    if (!L) return true; // map didn't load: don't block the bot
    if (!landGrid) {
      landGrid = new Uint8Array(L.w * L.h);
      const bytes = Uint8Array.from(atob(L.d), (c) => c.charCodeAt(0));
      let p = 0, cell = 0;
      for (let row = 0; row < L.h; row++) {
        let col = 0, land = 0;
        while (col < L.w) {
          let n = 0, shift = 0, b;
          do { b = bytes[p++]; n |= (b & 127) << shift; shift += 7; } while (b & 128);
          if (land) landGrid.fill(1, cell + col, cell + col + n);
          col += n; land ^= 1;
        }
        cell += L.w;
      }
    }
    const row = Math.min(L.h - 1, Math.max(0, Math.floor((90 - lat) / L.res)));
    const col = Math.min(L.w - 1, Math.max(0, Math.floor((lng + 180) / L.res)));
    return landGrid[row * L.w + col] === 1;
  }
  function pointFrom(actual, km, br) {
    const R = 6371, d = km / R, toR = Math.PI / 180;
    const la1 = actual.lat * toR, lo1 = actual.lng * toR;
    const la2 = Math.asin(Math.sin(la1) * Math.cos(d) + Math.cos(la1) * Math.sin(d) * Math.cos(br));
    const lo2 = lo1 + Math.atan2(Math.sin(br) * Math.sin(d) * Math.cos(la1), Math.cos(d) - Math.sin(la1) * Math.sin(la2));
    let lng = lo2 / toR; lng = ((lng + 540) % 360) - 180;
    return { lat: Math.max(-85, Math.min(85, la2 / toR)), lng };
  }
  function botGuessFor(actual, level, hard, rush = 1) {
    const base = 4000 * Math.pow(0.68, level - 1);          // level 1 ≈ 4,000 km off, level 10 ≈ 125 km
    const luck = Math.exp((Math.random() * 2 - 1) * 0.9);   // some good rounds, some bad
    let km = Math.min(15000, base * (0.5 + hard * 1.2) * luck * rush);
    // Same distance, different directions until one lands on land; if none do, edge a bit closer and retry.
    for (let tries = 0; tries < 40; tries++) {
      const start = Math.random() * 2 * Math.PI;
      for (let k = 0; k < 24; k++) {
        const p = pointFrom(actual, km, start + (k * 2 * Math.PI) / 24 + (Math.random() - 0.5) * 0.2);
        if (isLand(p.lat, p.lng)) return p;
      }
      km *= 0.85;
    }
    return pointFrom(actual, Math.min(km, 5), Math.random() * 2 * Math.PI); // practically on top of the spot
  }

  // ---------- maps ----------
  // Real game: Google Maps (the same map GeoGuessr uses), styled clean like theirs.
  // Each map is created once per session and reused (Google bills per map created).
  // Demo mode (?demo=1): a Leaflet/OpenStreetMap stand-in so the game can be tested without a key.
  const CLEAN_STYLE = [
    { featureType: "poi", stylers: [{ visibility: "off" }] },
    { featureType: "transit", stylers: [{ visibility: "off" }] },
    { featureType: "road", elementType: "labels.icon", stylers: [{ visibility: "off" }] },
    { featureType: "administrative.land_parcel", stylers: [{ visibility: "off" }] }
  ];

  const GoogleMaps = {
    make(el, interactive) {
      const g = google.maps;
      const map = new g.Map(el, {
        center: { lat: 20, lng: 0 }, zoom: 1, minZoom: 1,
        disableDefaultUI: true, zoomControl: false, clickableIcons: false,
        zoomControlOptions: { position: g.ControlPosition.RIGHT_CENTER },
        gestureHandling: "greedy", keyboardShortcuts: false,
        draggableCursor: interactive ? "crosshair" : null,
        styles: CLEAN_STYLE, backgroundColor: "#aadaff"
      });
      const items = [];
      const dot = (color) => ({ path: g.SymbolPath.CIRCLE, scale: 9, fillColor: color, fillOpacity: 1, strokeColor: "#fff", strokeWeight: 3 });
      return {
        onClick(fn) { map.addListener("click", (e) => fn({ lat: e.latLng.lat(), lng: e.latLng.lng() })); },
        pin(pos, kind, label) {
          const m = new g.Marker({ map, position: pos, icon: dot(colorOf(kind)), title: label || "", zIndex: kind === "you" ? 2 : 1 });
          items.push(m);
          return { move: (p) => m.setPosition(p), remove: () => { m.setMap(null); } };
        },
        line(a, b) {
          items.push(new g.Polyline({
            map, path: [a, b], geodesic: true, strokeOpacity: 0,
            icons: [{ icon: { path: "M 0,-1 0,1", strokeOpacity: 1, strokeColor: "#1f2937", scale: 3 }, offset: "0", repeat: "12px" }]
          }));
        },
        clear() { items.splice(0).forEach((x) => x.setMap(null)); },
        reset() { map.setCenter({ lat: 20, lng: 0 }); map.setZoom(1); },
        zoomButtons(on) { map.setOptions({ zoomControl: !!on }); },
        fit(points, pad, maxZoom) {
          if (points.length === 1) { map.setCenter(points[0]); map.setZoom(4); return; }
          const b = new g.LatLngBounds();
          points.forEach((p) => b.extend(p));
          map.fitBounds(b, pad);
          g.event.addListenerOnce(map, "idle", () => { if (map.getZoom() > maxZoom) map.setZoom(maxZoom); });
        },
        resize() { /* Google Maps resizes itself */ }
      };
    }
  };

  const DemoMaps = {
    make(el, interactive) {
      const map = L.map(el, { worldCopyJump: true, minZoom: 1, zoomControl: false, attributionControl: false }).setView([20, 0], 1);
      L.control.attribution({ position: "topleft", prefix: false }).addTo(map);
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 18, attribution: "&copy; OpenStreetMap" }).addTo(map);
      const layer = L.layerGroup().addTo(map);
      const icon = (kind) => L.divIcon({ className: "", html: `<div class="pin" style="background:${colorOf(kind)}"></div>`, iconSize: [22, 22], iconAnchor: [11, 11] });
      return {
        onClick(fn) { map.on("click", (e) => { const w = e.latlng.wrap(); fn({ lat: w.lat, lng: w.lng }); }); },
        pin(pos, kind) { const m = L.marker(pos, { icon: icon(kind), keyboard: false }).addTo(layer); return { move: (p) => m.setLatLng(p), remove: () => m.remove() }; },
        line(a, b) { L.polyline([a, b], { color: "#1f2937", weight: 2, dashArray: "6 6" }).addTo(layer); },
        clear() { layer.clearLayers(); },
        reset() { map.setView([20, 0], 1); },
        zoomButtons(on) {
          if (on && !this._zc) this._zc = L.control.zoom({ position: "topleft" }).addTo(map);
          if (!on && this._zc) { this._zc.remove(); this._zc = null; }
        },
        fit(points, pad, maxZoom) {
          const bounds = L.latLngBounds(points.length === 1 ? [points[0], points[0]] : points);
          map.fitBounds(bounds, { paddingTopLeft: [pad.left, pad.top], paddingBottomRight: [pad.right, pad.bottom], maxZoom: points.length === 1 ? 4 : maxZoom });
        },
        resize() { map.invalidateSize(); }
      };
    }
  };
  const Maps = () => (DEMO ? DemoMaps : GoogleMaps);

  let guessMap, resultMap, finalMap, guessPin = null, guessPos = null;

  // ---------- loading Google / demo libraries ----------
  let libsReady = null, pano = null, svService = null;
  function loadScript(src) {
    return new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.async = true; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
  }
  function loadLibs() {
    if (libsReady) return libsReady;
    if (DEMO) {
      const css = document.createElement("link"); css.rel = "stylesheet"; css.href = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css"; document.head.appendChild(css);
      libsReady = loadScript("https://unpkg.com/leaflet@1.9.4/dist/leaflet.js").catch((e) => { libsReady = null; throw e; });
      return libsReady;
    }
    libsReady = new Promise((resolve, reject) => {
      window.__sgGoogleLoaded = resolve;
      window.gm_authFailure = () => loadProblem("Google Maps isn't working right now. Try again later.", null);
      loadScript(`https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&v=weekly&loading=async&callback=__sgGoogleLoaded`)
        .catch(() => { libsReady = null; reject(new Error("load")); });
    });
    return libsReady;
  }
  // ---------- loading errors: keep the game, offer Try again / Main menu ----------
  let retryFn = null;
  function loadProblem(msg, retry) {
    clearInterval(timerId);
    retryFn = retry;
    show("game");
    $("loading").classList.remove("show");
    $("loadErrorText").textContent = msg;
    $("loadRetry").hidden = !retry;
    $("loadError").classList.add("show");
    (retry ? $("loadRetry") : $("loadMenu")).focus();
  }
  function hideLoadProblem() { $("loadError").classList.remove("show"); retryFn = null; }

  function findPanorama(avoid) {
    if (DEMO) { const a = pickArea(); return Promise.resolve({ id: "demo", pos: randIn(a), area: a[0] }); }
    svService = svService || new google.maps.StreetViewService();
    const src = google.maps.StreetViewSource;
    return new Promise((resolve, reject) => {
      let tries = 0;
      const attempt = () => {
        if (++tries > 60) return reject(new Error("none"));
        const area = pickArea();
        const req = { location: randIn(area), radius: 50000, preference: google.maps.StreetViewPreference.NEAREST };
        if (src && src.GOOGLE) req.sources = [src.GOOGLE]; else if (src) req.source = src.OUTDOOR;
        svService.getPanorama(req, (data, status) => {
          if (status === "OK" && data && data.location && data.links && data.links.length &&
              /google/i.test(data.copyright || "")) {
            const pos = { lat: data.location.latLng.lat(), lng: data.location.latLng.lng() };
            if (!avoid.some((p) => distanceKm(p, pos) < 200)) return resolve({ id: data.location.pano, pos, area: area[0] });
          }
          attempt();
        });
      };
      attempt();
    });
  }

  function showPanorama(id) {
    const pov = { heading: Math.random() * 360, pitch: 0 };
    if (DEMO) {
      $("pano").innerHTML = '<div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#6f8f7a;background:linear-gradient(#9cc8e4 0 45%,#59605b 45%)">Demo mode: Street View appears here</div>';
      return;
    }
    if (!pano) {
      // One panorama object for the whole session: Google bills per panorama object created.
      pano = new google.maps.StreetViewPanorama($("pano"), {
        pano: id, pov, zoom: 0,
        addressControl: false, showRoadLabels: false, fullscreenControl: false,
        motionTracking: false, motionTrackingControl: false, zoomControl: false,
        panControl: false, enableCloseButton: false, imageDateControl: false,
        linksControl: true, clickToGo: true
      });
    } else {
      pano.setPano(id);
      pano.setPov(pov);
      pano.setZoom(0);
    }
  }

  // ---------- game state ----------
  let round = 0, total = 0, history = [], current = null, timerId = null, endsAt = Infinity, busy = false;
  let mode = "solo", levelChoice = 5, botLevel = 5, botTotal = 0;
  let roundDone = false, playerLocked = false, playerGuess = null;
  let bot = { guessed: false, guess: null, dueAt: 0, hard: 0.5 }, botTimer = null;
  let session = 0, paused = null; // session changes when you leave a game, so late async steps stop

  function setMapOpen(open) {
    $("mapWrap").classList.toggle("open", open);
    if (guessMap) guessMap.zoomButtons(open);
    const fix = () => guessMap && guessMap.resize();
    setTimeout(fix, 60); setTimeout(fix, 260);
  }

  function ensureGuessMap() {
    if (guessMap) return;
    guessMap = Maps().make($("guessMap"), true);
    guessMap.onClick((p) => {
      if (!$("mapWrap").classList.contains("open") || playerLocked) return;
      guessPos = p;
      if (guessPin) guessPin.move(p); else guessPin = guessMap.pin(p, "you", "Your guess");
      $("mapWrap").classList.add("pinned");
      $("guessBtn").disabled = false;
      $("guessBtn").textContent = "Guess";
    });
  }

  function resetGuess() {
    if (guessPin) { guessPin.remove(); guessPin = null; }
    guessPos = null;
    $("mapWrap").classList.remove("pinned", "locked");
    $("guessBtn").disabled = true;
    $("guessBtn").textContent = "Place your pin";
    setMapOpen(false);
    guessMap.reset();
  }

  // The round clock. endsAt = Infinity means "no timer" (until a versus countdown starts).
  function tick() {
    const t = $("timer");
    if (endsAt === Infinity) { t.classList.add("hidden"); return; }
    const left = Math.max(0, (endsAt - Date.now()) / 1000);
    t.classList.remove("hidden");
    t.textContent = clock(Math.ceil(left));
    t.classList.toggle("low", left <= 15);
    if (left <= 15 && left > 0 && Date.now() >= alertHold) raiseAlert("");
    if (left <= 0) { clearInterval(timerId); timeUp(); }
  }
  function startTimer() {
    clearInterval(timerId);
    $("timer").classList.remove("low");
    endsAt = seconds ? Date.now() + seconds * 1000 : Infinity;
    tick();
    timerId = setInterval(tick, 250);
  }
  // Red alert: once a round, when 15 seconds are left or someone else guesses first. Never blocks taps.
  let alerted = false, alertTimer = null, alertHold = 0;
  function raiseAlert(who, endMs = endsAt) {
    if (alerted || !current || roundDone || playerLocked) return;
    const left = Math.max(1, Math.min(VS_SECONDS, Math.ceil((endMs - Date.now()) / 1000)));
    alerted = true;
    $("alertBanner").textContent = `${who ? `${who} guessed! ` : ""}${left} second${left === 1 ? "" : "s"} left`;
    $("alertEdge").classList.add("on");
    $("alertBanner").classList.add("show");
    document.body.classList.add("alerting");
    clearTimeout(alertTimer);
    alertTimer = setTimeout(hideAlertBanner, 2400);
  }
  function hideAlertBanner() {
    $("alertBanner").classList.remove("show");
    document.body.classList.remove("alerting");
  }
  function clearAlert() { clearTimeout(alertTimer); hideAlertBanner(); $("alertEdge").classList.remove("on"); }
  function countdown(sec) { endsAt = Math.min(endsAt, Date.now() + sec * 1000); tick(); }

  function setBotStatus(text, done) {
    $("botStatus").textContent = text;
    $("botStatus").classList.toggle("done", !!done);
  }
  function startBot() {
    clearTimeout(botTimer);
    bot = { guessed: false, guess: null, hard: hardnessFor(current.area), dueAt: 0, startAt: Date.now(), wanted: 0 };
    let delay = botDelaySeconds(botLevel, bot.hard);
    bot.wanted = delay; // how long it would like to look around
    if (seconds) delay = Math.min(delay, seconds - 3); // the bot always guesses before time runs out
    bot.dueAt = Date.now() + delay * 1000;
    botTimer = setTimeout(botLocks, delay * 1000);
    setBotStatus(`Bot (level ${botLevel}) is looking around…`);
  }
  function botGuess() {
    return botGuessFor(current.pos, botLevel, bot.hard, rushFactor((Date.now() - bot.startAt) / 1000, bot.wanted));
  }
  function botLocks() {
    if (bot.guessed || roundDone) return;
    bot.guessed = true;
    bot.guess = botGuess();
    if (playerLocked) { finishRound(); return; }
    setBotStatus(`Bot guessed! You have ${VS_SECONDS} seconds`, true);
    raiseAlert("Bot", Math.min(endsAt, Date.now() + VS_SECONDS * 1000));
    countdown(VS_SECONDS);
  }

  async function nextRound() {
    if (busy) return;
    busy = true;
    round++;
    show("game");
    $("roundLabel").textContent = `${round} / ${ROUNDS}`;
    $("scoreLabel").textContent = fmt(total);
    $("botScoreLabel").textContent = fmt(botTotal);
    $("timer").textContent = seconds ? clock(seconds) : "";
    clearTimeout(botTimer);
    setBotStatus("");
    $("loading").classList.add("show");
    hideLoadProblem();
    const mySession = session;
    try {
      await loadLibs();
      ensureGuessMap();
      resetGuess();
      const found = await findPanorama(history.map((h) => h.actual));
      if (mySession !== session) { busy = false; return; } // left the game while loading
      current = found;
      showPanorama(current.id);
      await wait(DEMO ? 100 : 600);
      if (mySession !== session) { busy = false; return; }
      $("loading").classList.remove("show");
      roundDone = false; playerLocked = false; playerGuess = null;
      alerted = false; clearAlert();
      $("waitBot").classList.remove("show");
      startTimer();
      if (mode === "versus") startBot();
      busy = false;
    } catch (e) {
      busy = false;
      round--; // the round and score stay as they were, so Try again carries on
      if (mySession !== session) return;
      loadProblem(e && e.message === "none"
        ? "Couldn't find a Street View spot. Check your connection and try again."
        : "Couldn't load Google Maps. Check your internet connection and try again.", () => nextRound());
    }
  }

  // Player presses Guess.
  function submitGuess() {
    if (!current || busy || roundDone || playerLocked) return;
    playerLocked = true;
    playerGuess = guessPos;
    if (mode === "lobby") { lockAndWait("Guess locked in. Waiting for the others…"); window.SGO.submitGuess(round, guessPos); return; }
    if (mode !== "versus" || bot.guessed) { finishRound(); return; }
    // You guessed first: the bot now has 15 seconds.
    lockAndWait("Guess locked in. Waiting for the bot…");
    const deadline = Date.now() + VS_SECONDS * 1000;
    countdown(VS_SECONDS);
    clearTimeout(botTimer);
    bot.dueAt = Math.min(bot.dueAt, deadline);
    botTimer = setTimeout(botLocks, Math.max(0, bot.dueAt - Date.now()));
  }
  function lockAndWait(text) {
    clearAlert();
    setMapOpen(false);
    $("mapWrap").classList.add("locked");
    $("waitBot").textContent = text;
    $("waitBot").classList.add("show");
  }
  // Round clock ran out.
  function timeUp() {
    if (!current || roundDone) return;
    if (mode === "lobby") {
      if (!playerLocked) { playerLocked = true; playerGuess = guessPos; lockAndWait("Time's up! Waiting for results…"); window.SGO.submitGuess(round, guessPos); }
      window.SGO.timeUp(round);
      return;
    }
    if (!playerLocked) { playerLocked = true; playerGuess = guessPos; } // a placed pin still counts
    if (mode === "versus" && !bot.guessed) { bot.guessed = true; bot.guess = botGuess(); }
    finishRound();
  }
  function finishRound() {
    if (roundDone) return;
    roundDone = true;
    clearAlert();
    clearInterval(timerId);
    clearTimeout(botTimer);
    $("waitBot").classList.remove("show");
    const g = playerGuess;
    const km = g ? distanceKm(g, current.pos) : null;
    const pts = scoreFor(km);
    total += pts;
    const entry = { guess: g, actual: current.pos, km, pts };
    if (mode === "versus") {
      const bkm = distanceKm(bot.guess, current.pos);
      entry.bot = { guess: bot.guess, km: bkm, pts: scoreFor(bkm) };
      botTotal += entry.bot.pts;
    }
    history.push(entry);
    current = null;
    showResult(entry);
  }

  function drawPair(map, h, n) {
    map.pin(h.actual, "real", n ? `Round ${n}` : "Actual spot");
    if (h.guess) { map.pin(h.guess, "you", "Your guess"); map.line(h.guess, h.actual); }
    if (h.bot) { map.pin(h.bot.guess, "bot", "Bot's guess"); map.line(h.bot.guess, h.actual); }
    if (h.others) h.others.forEach((o) => { if (o.guess) { map.pin(o.guess, o.color, o.name); map.line(o.guess, o.actual || h.actual); } });
  }
  function fitTo(map, list, card) {
    const pts = list.flatMap((x) => [x.actual, ...(x.guess ? [x.guess] : []), ...(x.bot ? [x.bot.guess] : []),
      ...(x.others ? x.others.filter((o) => o.guess).map((o) => o.guess) : [])]);
    const pad = { top: 70, left: 50, right: 50, bottom: 50 };
    if (card) { // keep pins clear of the result card
      const r = card.getBoundingClientRect();
      if (r.width < innerWidth * 0.6) pad.right = innerWidth - r.left + 30; else pad.bottom = innerHeight - r.top + 30;
    }
    map.fit(pts, pad, 12);
  }

  function showResult(h) {
    show("result");
    if (!resultMap) resultMap = Maps().make($("resultMap"), false);
    resultMap.resize();
    resultMap.clear();
    drawPair(resultMap, h);
    fitTo(resultMap, [h], document.querySelector(".result-card"));
    $("resPoints").textContent = fmt(h.pts);
    $("resDist").textContent = distText(h.km);
    $("resBar").style.width = "0";
    requestAnimationFrame(() => requestAnimationFrame(() => { $("resBar").style.width = `${(h.pts / 5000) * 100}%`; }));
    if (h.bot) {
      $("vsYouPts").textContent = fmt(h.pts);
      $("vsYouDist").textContent = distText(h.km);
      $("vsBotPts").textContent = fmt(h.bot.pts);
      $("vsBotDist").textContent = distText(h.bot.km);
      $("vsBotName").textContent = `Bot ${botLevel}`;
      document.querySelector(".vs-row.you").classList.toggle("win", h.pts > h.bot.pts);
      document.querySelector(".vs-row.bot").classList.toggle("win", h.bot.pts > h.pts);
      $("vsTotal").textContent = `Total: You ${fmt(total)} · Bot ${fmt(botTotal)}`;
    }
    $("nextBtn").disabled = false;
    $("nextBtn").textContent = round >= ROUNDS ? "See final score" : "Next round";
    $("nextBtn").focus({ preventScroll: true });
  }

  // Best solo score for the current timer: the signed-in player's (from their profile), else this device's.
  const bestKey = () => `sg_best_${seconds}`;
  function currentBest() {
    const p = window.SGO && window.SGO.bestFor(seconds);
    return p !== null && p !== undefined ? p : Number(store.get(bestKey(), 0));
  }
  function showFinal() {
    show("final");
    const best = currentBest();
    const isBest = mode === "solo" && total > best;
    if (isBest) store.set(bestKey(), total);
    $("finalScore").textContent = fmt(total);
    $("finalBest").textContent = isBest ? "New best score!" : `Best: ${fmt(best)}`;
    if (mode === "versus") {
      $("finalWinner").textContent = total > botTotal ? "You win!" : total < botTotal ? "Bot wins" : "It's a tie";
      if (total > botTotal) celebrate();
      $("finalLabel").textContent = "Your score";
      $("finalBot").textContent = `Bot (level ${botLevel}): ${fmt(botTotal)}`;
      $("finalList").innerHTML = history.map((h, i) =>
        `<li><b>Round ${i + 1}</b><span>You ${fmt(h.pts)} · Bot ${fmt(h.bot.pts)}</span><b>${h.pts > h.bot.pts ? "Won" : h.pts < h.bot.pts ? "Lost" : "Tie"}</b></li>`).join("");
    } else {
      $("finalLabel").textContent = "Final score";
      $("finalList").innerHTML = history.map((h, i) =>
        `<li><b>Round ${i + 1}</b><span>${distText(h.km)}</span><b>${fmt(h.pts)}</b></li>`).join("");
    }
    drawFinalMap(history);
    if (window.SGO) window.SGO.recordGame(mode, history, { total, botTotal, botLevel, seconds });
  }
  function drawFinalMap(list, extra) {
    if (!finalMap) finalMap = Maps().make($("finalMap"), false);
    setTimeout(() => {
      finalMap.resize();
      finalMap.clear();
      list.forEach((h, i) => drawPair(finalMap, h, i + 1));
      if (extra) extra(finalMap);
      fitTo(finalMap, list);
    }, 50);
  }

  function setModeClass(m) {
    document.body.classList.toggle("versus", m === "versus");
    document.body.classList.toggle("lobby", m === "lobby");
  }
  function newGame(m = mode) {
    if (!apiKey && !DEMO) { loadProblem("Google Maps isn't set up for this game yet.", null); return; }
    mode = m;
    ROUNDS = cfg.rounds || 5;
    botLevel = levelChoice === "random" ? 1 + Math.floor(Math.random() * 10) : levelChoice;
    setModeClass(mode);
    $("scoreName").textContent = mode === "versus" ? "You" : "Score";
    $("botName").textContent = `Bot ${botLevel}`;
    round = 0; total = 0; botTotal = 0; history = []; current = null; busy = false;
    $("againBtn").textContent = "Play again";
    nextRound();
  }

  // ---------- in-game menu (gear button) ----------
  function openGameMenu() {
    const lobby = mode === "lobby";
    const inRound = current && !roundDone;
    $("gmTitle").textContent = lobby || !inRound ? "Game menu" : "Paused";
    $("gmText").textContent = lobby ? "The game keeps going for everyone while this is open." : inRound ? "Your timer is paused." : "Want to stop here?";
    $("gmQuit").textContent = lobby ? (window.SGO && window.SGO.isHost() ? "End game for everyone" : "Leave game") : "Back to main menu";
    const host = lobby && window.SGO && window.SGO.isHost();
    const counts = lobby ? !host && window.SGO && window.SGO.quitCountsAsLoss() : mode === "versus" && history.length > 0;
    $("gmNote").textContent = host ? "Everyone goes back to the main menu. Nobody takes a loss."
      : counts ? (lobby ? "You'll leave this lobby. Quitting now counts as a loss." : "Quitting now counts as a loss.")
      : lobby ? "You'll leave this lobby." : "This game won't count toward your stats.";
    // Solo and bot games pause: freeze the clock and the bot.
    if (!lobby && current && !roundDone && !paused) {
      paused = { at: Date.now(), left: endsAt === Infinity ? Infinity : Math.max(0, endsAt - Date.now()), bot: mode === "versus" && !bot.guessed ? Math.max(0, bot.dueAt - Date.now()) : null };
      clearInterval(timerId); clearTimeout(botTimer);
    }
    $("gameMenu").classList.add("show");
    $("gmResume").focus();
  }
  function closeGameMenu() {
    $("gameMenu").classList.remove("show");
    if (paused) {
      const p = paused; paused = null;
      if (current && !roundDone) {
        endsAt = p.left === Infinity ? Infinity : Date.now() + p.left;
        tick(); timerId = setInterval(tick, 250);
        if (p.bot !== null && !bot.guessed) { bot.startAt += Date.now() - p.at; bot.dueAt = Date.now() + p.bot; botTimer = setTimeout(botLocks, p.bot); }
      }
    }
  }
  // ---------- win celebration: Alex pops up for 3 seconds ----------
  let winTimer = null;
  function celebrate() {
    const pop = $("winPop");
    clearTimeout(winTimer);
    pop.classList.remove("show"); void pop.offsetWidth; // restart the pop-in animation
    pop.classList.add("show");
    winTimer = setTimeout(() => pop.classList.remove("show"), 3000);
  }

  function quitGame() {
    $("gameMenu").classList.remove("show");
    paused = null;
    // Bot game quit after round 1 was scored: record the rounds played as a loss.
    if (mode === "versus" && history.length > 0 && window.SGO) window.SGO.recordGame("versus-quit", history, { total, botTotal, botLevel, seconds });
    if (mode === "lobby" && window.SGO) window.SGO.leave(); // also drops you from the lobby
    current = null; roundDone = true;
    refreshStart();
  }

  function showBestLine() {
    const best = currentBest();
    const allTime = window.SGO && window.SGO.allTimeBest();
    const parts = [];
    if (best) parts.push(`Best (${seconds ? clock(seconds) : "no timer"}): ${fmt(best)}`);
    if (allTime && allTime > best) parts.push(`All-time best: ${fmt(allTime)}`);
    $("bestLine").textContent = parts.join(" · ");
  }
  function refreshStart() {
    session++;
    clearAlert();
    $("gameMenu").classList.remove("show");
    $("loading").classList.remove("show");
    hideLoadProblem();
    $("timeLabel").textContent = seconds ? clock(seconds) : "no timer";
    showBestLine();
    setModeClass("solo");
    clearTimeout(botTimer); clearInterval(timerId);
    if (window.SGO) window.SGO.refreshChip();
    show("start");
  }

  // ---------- wiring ----------
  $("playBtn").addEventListener("click", () => newGame("solo"));
  $("againBtn").addEventListener("click", () => (mode === "lobby" ? window.SGO.playAgain() : newGame()));
  $("versusBtn").addEventListener("click", () => show("versus"));
  $("versusBack").addEventListener("click", refreshStart);
  document.querySelectorAll(".lvl").forEach((b) => b.addEventListener("click", () => {
    levelChoice = Number(b.dataset.lvl); newGame("versus");
  }));
  $("levelRandom").addEventListener("click", () => { levelChoice = "random"; newGame("versus"); });
  $("menuBtn").addEventListener("click", () => { if (mode === "lobby") window.SGO.leave(); refreshStart(); });
  $("settingsBtn").addEventListener("click", () => { $("timeInput").value = String(seconds); show("setup"); });
  $("setupBack").addEventListener("click", refreshStart);
  $("settingsForm").addEventListener("submit", (e) => {
    e.preventDefault();
    seconds = Number($("timeInput").value); store.set("sg_secs", String(seconds));
    refreshStart();
  });
  $("gameMenuBtn").addEventListener("click", openGameMenu);
  $("resultMenuBtn").addEventListener("click", openGameMenu);
  $("gmResume").addEventListener("click", closeGameMenu);
  $("winPop").addEventListener("click", () => { clearTimeout(winTimer); $("winPop").classList.remove("show"); });
  $("gmQuit").addEventListener("click", quitGame);
  $("loadingQuit").addEventListener("click", quitGame);
  $("loadMenu").addEventListener("click", () => { hideLoadProblem(); quitGame(); });
  $("loadRetry").addEventListener("click", () => { const f = retryFn; hideLoadProblem(); if (f) f(); });
  $("gameMenu").addEventListener("click", (e) => { if (e.target === $("gameMenu")) closeGameMenu(); });
  addEventListener("keydown", (e) => { if (e.key === "Escape" && $("gameMenu").classList.contains("show")) closeGameMenu(); });
  $("mapCover").addEventListener("click", () => setMapOpen(true));
  $("mapClose").addEventListener("click", () => setMapOpen(false));
  $("guessBtn").addEventListener("click", () => {
    if (!$("mapWrap").classList.contains("open")) { setMapOpen(true); return; }
    submitGuess();
  });
  $("homeBtn").addEventListener("click", () => {
    if (pano && current) { pano.setPano(current.id); }
  });
  $("nextBtn").addEventListener("click", () => {
    if (mode === "lobby") { window.SGO.hostNext(); return; }
    round >= ROUNDS ? showFinal() : nextRound();
  });
  addEventListener("resize", () => { [guessMap, resultMap, finalMap].forEach((m) => m && m.resize()); });

  // iPhone Home Screen icon: iOS needs a PNG, so draw the SVG icon to one.
  (() => {
    const img = new Image();
    img.onload = () => {
      try {
        const c = document.createElement("canvas"); c.width = c.height = 180;
        c.getContext("2d").drawImage(img, 0, 0, 180, 180);
        $("touchIcon").href = c.toDataURL("image/png");
      } catch {}
    };
    img.src = "icon.svg";
  })();

  // ---------- lobby (multiplayer) hooks, driven by online.js ----------
  const lobbyApi = {
    async startRound(r, total_, loc, endMs, roundsTotal) {
      mode = "lobby"; setModeClass("lobby");
      ROUNDS = roundsTotal; round = r; total = total_;
      clearInterval(timerId); clearTimeout(botTimer);
      show("game");
      $("roundLabel").textContent = `${round} / ${ROUNDS}`;
      $("scoreName").textContent = "You";
      $("scoreLabel").textContent = fmt(total);
      $("waitBot").classList.remove("show");
      $("loading").classList.add("show");
      hideLoadProblem();
      try { await loadLibs(); } catch (e) {
        loadProblem("Couldn't load Google Maps. Check your internet connection and try again.", () => lobbyApi.startRound(r, total_, loc, endMs, roundsTotal));
        return;
      }
      ensureGuessMap();
      resetGuess();
      current = { id: loc.pano, pos: { lat: loc.lat, lng: loc.lng } };
      showPanorama(current.id);
      roundDone = false; playerLocked = false; playerGuess = null;
      alerted = false; clearAlert();
      $("loading").classList.remove("show");
      endsAt = endMs || Infinity;
      tick();
      timerId = setInterval(tick, 250);
    },
    setEnd(endMs) { endsAt = endMs || Infinity; tick(); },
    setStatus(text, done) { setBotStatus(text, done); },
    alreadyGuessed() { return playerLocked; },
    // name is "" when the guess itself hasn't arrived yet: wait a moment for it before the plain alert.
    firstGuess(name, endMs) { if (name) raiseAlert(name, endMs || Infinity); else if (alertHold < Date.now() - 20000) alertHold = Date.now() + 1000; },
    // Top bar: your total and place, plus the player whose total is closest to yours.
    setScores(mine, place, rival) {
      total = mine;
      $("scoreLabel").textContent = fmt(mine);
      $("scoreName").textContent = place ? `You · ${place}` : "You";
      $("rivalStat").hidden = !rival;
      if (rival) { $("rivalName").textContent = rival.name; $("rivalScore").textContent = fmt(rival.total); }
    },
    // rows: [{name,color,guess,km,pts,total,me}], sorted by total
    showResults(r, roundsTotal, actual, rows, isHost) {
      roundDone = true; clearInterval(timerId); clearAlert();
      $("waitBot").classList.remove("show");
      current = null;
      const h = { actual, others: rows.map((x) => ({ guess: x.guess, color: x.color, name: x.name })) };
      show("result");
      if (!resultMap) resultMap = Maps().make($("resultMap"), false);
      resultMap.resize(); resultMap.clear();
      drawPair(resultMap, h);
      fitTo(resultMap, [h], document.querySelector(".result-card"));
      const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
      $("lobbyRows").innerHTML = rows.map((x, i) => `<li class="${x.me ? "me" : ""}"><i style="background:${x.color}"></i><span class="n">${i + 1}. ${esc(x.name)}</span><em>${x.guess ? distText(x.km) : "No guess"}</em><b>+${fmt(x.pts)}</b><strong>${fmt(x.total)}</strong></li>`).join("");
      const last = r >= roundsTotal;
      $("nextBtn").disabled = !isHost;
      $("nextBtn").textContent = isHost ? (last ? "See final standings" : "Next round") : "Waiting for host…";
    },
    // Host hasn't moved on for 20 s: anyone can continue.
    allowContinue(last) {
      $("nextBtn").disabled = false;
      $("nextBtn").textContent = last ? "Continue to final standings" : "Continue";
    },
    // standings: [{name,color,total,me,uid}], rounds: [{actual, others:[{guess,color,name}]}]
    showFinal(standings, roundsList, isHost) {
      show("final");
      const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
      const top = standings[0];
      const me = standings.find((x) => x.me);
      const winners = standings.filter((x) => x.total === top.total);
      $("finalWinner").textContent = winners.length > 1 ? "It's a tie!" : top.me ? "You win!" : `${top.name} wins!`;
      $("finalLabel").textContent = "Your score";
      $("finalScore").textContent = fmt(me ? me.total : 0);
      $("finalBot").textContent = "";
      $("finalList").innerHTML = standings.map((x, i) => `<li class="${x.me ? "me" : ""}"><b><i class="dot" style="background:${x.color}"></i>${i + 1}. ${esc(x.name)}</b><span></span><b>${fmt(x.total)}</b></li>`).join("");
      $("againBtn").textContent = isHost ? "Play again" : "Back to lobby";
      drawFinalMap(roundsList);
    },
    exit() { clearInterval(timerId); current = null; $("againBtn").textContent = "Play again"; refreshStart(); }
  };

  // expose for tests
  window.SG = { showBestLine, celebrate, show, fmt, distText, distanceKm, scoreFor, loadLibs, findPanorama, lobby: lobbyApi, refreshStart, isDemo: DEMO };
  window.__sg = { distanceKm, scoreFor, botGuessFor, rushFactor, isLand, botDelaySeconds, state: () => ({ mode, botLevel, total, botTotal, round, bot, playerLocked, roundDone, endsAt }) };
  refreshStart();
})();
