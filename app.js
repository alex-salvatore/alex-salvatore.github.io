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

  const ROUNDS = cfg.rounds || 5;
  let apiKey = store.get("sg_key", "") || cfg.googleMapsKey || "";
  let seconds = Number(store.get("sg_secs", cfg.secondsPerRound ?? 120));

  // ---------- helpers ----------
  const fmt = (n) => Math.round(n).toLocaleString("en-US");
  const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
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

  // ---------- Leaflet maps ----------
  // Free OpenStreetMap tiles; style.css darkens them to match the game.
  const TILE = cfg.tileUrl || "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
  const ATTR = cfg.tileAttribution || '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
  const icon = (cls) => L.divIcon({ className: "", html: `<div class="pin ${cls}"></div>`, iconSize: [22, 22], iconAnchor: [11, 11] });
  function makeMap(el, opts = {}) {
    const m = L.map(el, { worldCopyJump: true, minZoom: 1, zoomControl: false, attributionControl: false, ...opts }).setView([20, 0], 1);
    L.control.attribution({ position: "topleft", prefix: false }).addTo(m);
    L.tileLayer(TILE, { maxZoom: 18, attribution: ATTR, className: "map-tiles" }).addTo(m);
    return m;
  }
  let guessMap, resultMap, finalMap, resultLayer, finalLayer, guessMarker = null;

  // ---------- Google ----------
  let googleReady = null, pano = null, svService = null;
  function loadGoogle() {
    if (DEMO) return Promise.resolve();
    if (googleReady) return googleReady;
    googleReady = new Promise((resolve, reject) => {
      window.__sgGoogleLoaded = resolve;
      window.gm_authFailure = () => keyProblem("Google rejected this key. Check that the Maps JavaScript API is turned on, billing is set up, and the key allows this website.");
      const s = document.createElement("script");
      s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&v=weekly&loading=async&callback=__sgGoogleLoaded`;
      s.async = true;
      s.onerror = () => { googleReady = null; reject(new Error("load")); };
      document.head.appendChild(s);
    });
    return googleReady;
  }
  function keyProblem(msg) {
    clearInterval(timerId);
    $("keyError").textContent = msg;
    $("keyInput").value = apiKey;
    show("setup");
  }

  function findPanorama(avoid) {
    if (DEMO) {
      const p = randIn(pickArea());
      return Promise.resolve({ id: "demo", pos: p });
    }
    svService = svService || new google.maps.StreetViewService();
    const src = google.maps.StreetViewSource;
    return new Promise((resolve, reject) => {
      let tries = 0;
      const attempt = () => {
        if (++tries > 60) return reject(new Error("none"));
        const req = { location: randIn(pickArea()), radius: 50000, preference: google.maps.StreetViewPreference.NEAREST };
        if (src && src.GOOGLE) req.sources = [src.GOOGLE]; else if (src) req.source = src.OUTDOOR;
        svService.getPanorama(req, (data, status) => {
          if (status === "OK" && data && data.location && data.links && data.links.length &&
              /google/i.test(data.copyright || "")) {
            const pos = { lat: data.location.latLng.lat(), lng: data.location.latLng.lng() };
            if (!avoid.some((p) => distanceKm(p, pos) < 200)) return resolve({ id: data.location.pano, pos });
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
  let round = 0, total = 0, history = [], current = null, timerId = null, endsAt = 0, busy = false;

  function setMapOpen(open) {
    $("mapWrap").classList.toggle("open", open);
    const fix = () => guessMap && guessMap.invalidateSize();
    setTimeout(fix, 60); setTimeout(fix, 260);
  }

  function resetGuess() {
    if (guessMarker) { guessMarker.remove(); guessMarker = null; }
    $("mapWrap").classList.remove("pinned");
    $("guessBtn").disabled = true;
    $("guessBtn").textContent = "Place your pin";
    setMapOpen(false);
    guessMap.setView([20, 0], 1);
  }

  function startTimer() {
    clearInterval(timerId);
    const t = $("timer");
    if (!seconds) { t.classList.add("hidden"); return; }
    t.classList.remove("hidden", "low");
    endsAt = Date.now() + seconds * 1000;
    const tick = () => {
      const left = Math.max(0, (endsAt - Date.now()) / 1000);
      t.textContent = clock(Math.ceil(left));
      t.classList.toggle("low", left <= 15);
      if (left <= 0) { clearInterval(timerId); submitGuess(); }
    };
    tick();
    timerId = setInterval(tick, 250);
  }

  async function nextRound() {
    if (busy) return;
    busy = true;
    round++;
    show("game");
    if (!guessMap) {
      guessMap = makeMap($("guessMap"));
      guessMap.on("click", (e) => {
        if (!$("mapWrap").classList.contains("open")) return;
        const ll = e.latlng.wrap();
        if (guessMarker) guessMarker.setLatLng(ll);
        else guessMarker = L.marker(ll, { icon: icon("you"), keyboard: false }).addTo(guessMap);
        $("mapWrap").classList.add("pinned");
        $("guessBtn").disabled = false;
        $("guessBtn").textContent = "Guess";
      });
    }
    resetGuess();
    $("roundLabel").textContent = `${round} / ${ROUNDS}`;
    $("scoreLabel").textContent = fmt(total);
    $("timer").textContent = seconds ? clock(seconds) : "";
    $("loading").classList.add("show");
    try {
      await loadGoogle();
      current = await findPanorama(history.map((h) => h.actual));
      showPanorama(current.id);
      setTimeout(() => { $("loading").classList.remove("show"); startTimer(); busy = false; }, DEMO ? 100 : 600);
    } catch (e) {
      busy = false;
      round--;
      $("loading").classList.remove("show");
      keyProblem(e && e.message === "none"
        ? "Couldn't find a Street View spot. Check your connection and try again."
        : "Couldn't load Google Maps. Check your internet connection and API key.");
    }
  }

  function submitGuess() {
    if (!current || busy) return;
    clearInterval(timerId);
    const guess = guessMarker ? guessMarker.getLatLng() : null;
    const g = guess ? { lat: guess.lat, lng: guess.lng } : null;
    const km = g ? distanceKm(g, current.pos) : null;
    const pts = scoreFor(km);
    total += pts;
    history.push({ guess: g, actual: current.pos, km, pts });
    current = null;
    showResult(history[history.length - 1]);
  }

  function drawPair(layer, h, n) {
    L.marker(h.actual, { icon: icon("real"), keyboard: false }).addTo(layer)
      .bindTooltip(n ? `Round ${n}` : "Actual spot", { direction: "top", offset: [0, -10] });
    if (h.guess) {
      L.marker(h.guess, { icon: icon("you"), keyboard: false }).addTo(layer);
      L.polyline([h.guess, h.actual], { color: "#fff", weight: 2, dashArray: "6 6", opacity: 0.85 }).addTo(layer);
    }
  }
  function fit(map, h, card) {
    const pts = h.flatMap((x) => (x.guess ? [x.guess, x.actual] : [x.actual]));
    let br = [50, 50];
    if (card) { // keep pins clear of the result card
      const r = card.getBoundingClientRect();
      if (r.width < innerWidth * 0.6) br = [innerWidth - r.left + 30, 50]; else br = [50, innerHeight - r.top + 30];
    }
    const bounds = L.latLngBounds(pts.length === 1 ? [pts[0], pts[0]] : pts);
    map.fitBounds(bounds, { paddingTopLeft: [50, 70], paddingBottomRight: br, maxZoom: pts.length === 1 ? 4 : 12 });
  }

  function showResult(h) {
    show("result");
    if (!resultMap) { resultMap = makeMap($("resultMap"), { zoomControl: false }); resultLayer = L.layerGroup().addTo(resultMap); }
    resultMap.invalidateSize();
    resultLayer.clearLayers();
    drawPair(resultLayer, h);
    fit(resultMap, [h], document.querySelector(".result-card"));
    $("resPoints").textContent = fmt(h.pts);
    $("resDist").textContent = distText(h.km);
    $("resBar").style.width = "0";
    requestAnimationFrame(() => requestAnimationFrame(() => { $("resBar").style.width = `${(h.pts / 5000) * 100}%`; }));
    $("nextBtn").textContent = round >= ROUNDS ? "See final score" : "Next round";
    $("nextBtn").focus({ preventScroll: true });
  }

  function showFinal() {
    show("final");
    const best = Number(store.get("sg_best", 0));
    const isBest = total > best;
    if (isBest) store.set("sg_best", total);
    $("finalScore").textContent = fmt(total);
    $("finalBest").textContent = isBest ? "New best score!" : `Best: ${fmt(best)}`;
    $("finalList").innerHTML = history.map((h, i) =>
      `<li><b>Round ${i + 1}</b><span>${distText(h.km)}</span><b>${fmt(h.pts)}</b></li>`).join("");
    if (!finalMap) { finalMap = makeMap($("finalMap")); finalLayer = L.layerGroup().addTo(finalMap); }
    setTimeout(() => {
      finalMap.invalidateSize();
      finalLayer.clearLayers();
      history.forEach((h, i) => drawPair(finalLayer, h, i + 1));
      fit(finalMap, history);
    }, 50);
  }

  function newGame() {
    if (!apiKey && !DEMO) { $("keyError").textContent = ""; show("setup"); return; }
    round = 0; total = 0; history = []; current = null; busy = false;
    nextRound();
  }

  function refreshStart() {
    $("timeLabel").textContent = seconds ? clock(seconds) : "no timer";
    const best = Number(store.get("sg_best", 0));
    $("bestLine").textContent = best ? `Best: ${fmt(best)}` : "";
    show("start");
  }

  // ---------- wiring ----------
  $("playBtn").addEventListener("click", newGame);
  $("againBtn").addEventListener("click", newGame);
  $("menuBtn").addEventListener("click", refreshStart);
  $("settingsBtn").addEventListener("click", () => {
    $("keyInput").value = apiKey; $("timeInput").value = String(seconds); $("keyError").textContent = ""; show("setup");
  });
  $("setupBack").addEventListener("click", refreshStart);
  $("keyForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const k = $("keyInput").value.trim();
    if (!k && !DEMO) { $("keyError").textContent = "Paste your API key first."; return; }
    const changed = k !== apiKey;
    apiKey = k; store.set("sg_key", k);
    seconds = Number($("timeInput").value); store.set("sg_secs", String(seconds));
    if (changed && googleReady) { location.reload(); return; } // a new key needs a fresh Google load
    refreshStart();
  });
  $("mapCover").addEventListener("click", () => setMapOpen(true));
  $("mapClose").addEventListener("click", () => setMapOpen(false));
  $("guessBtn").addEventListener("click", () => {
    if (!$("mapWrap").classList.contains("open")) { setMapOpen(true); return; }
    submitGuess();
  });
  $("homeBtn").addEventListener("click", () => {
    if (pano && current) { pano.setPano(current.id); }
  });
  $("nextBtn").addEventListener("click", () => (round >= ROUNDS ? showFinal() : nextRound()));
  addEventListener("resize", () => { [guessMap, resultMap, finalMap].forEach((m) => m && m.invalidateSize()); });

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

  // expose for tests
  window.__sg = { distanceKm, scoreFor };
  refreshStart();
})();
