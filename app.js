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
  const COLORS = { you: "#16a34a", real: "#f59e0b" };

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
        disableDefaultUI: true, zoomControl: interactive, clickableIcons: false,
        gestureHandling: "greedy", keyboardShortcuts: false,
        draggableCursor: interactive ? "crosshair" : null,
        styles: CLEAN_STYLE, backgroundColor: "#aadaff"
      });
      const items = [];
      const dot = (color) => ({ path: g.SymbolPath.CIRCLE, scale: 9, fillColor: color, fillOpacity: 1, strokeColor: "#fff", strokeWeight: 3 });
      return {
        onClick(fn) { map.addListener("click", (e) => fn({ lat: e.latLng.lat(), lng: e.latLng.lng() })); },
        pin(pos, kind, label) {
          const m = new g.Marker({ map, position: pos, icon: dot(COLORS[kind]), title: label || "", zIndex: kind === "you" ? 2 : 1 });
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
      const icon = (kind) => L.divIcon({ className: "", html: `<div class="pin" style="background:${COLORS[kind]}"></div>`, iconSize: [22, 22], iconAnchor: [11, 11] });
      return {
        onClick(fn) { map.on("click", (e) => { const w = e.latlng.wrap(); fn({ lat: w.lat, lng: w.lng }); }); },
        pin(pos, kind) { const m = L.marker(pos, { icon: icon(kind), keyboard: false }).addTo(layer); return { move: (p) => m.setLatLng(p), remove: () => m.remove() }; },
        line(a, b) { L.polyline([a, b], { color: "#1f2937", weight: 2, dashArray: "6 6" }).addTo(layer); },
        clear() { layer.clearLayers(); },
        reset() { map.setView([20, 0], 1); },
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
      window.gm_authFailure = () => keyProblem("Google rejected this key. Check that the Maps JavaScript API is turned on, billing is set up, and the key allows this website.");
      loadScript(`https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&v=weekly&loading=async&callback=__sgGoogleLoaded`)
        .catch(() => { libsReady = null; reject(new Error("load")); });
    });
    return libsReady;
  }
  function keyProblem(msg) {
    clearInterval(timerId);
    $("keyError").textContent = msg;
    $("keyInput").value = apiKey;
    show("setup");
  }

  function findPanorama(avoid) {
    if (DEMO) return Promise.resolve({ id: "demo", pos: randIn(pickArea()) });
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
    const fix = () => guessMap && guessMap.resize();
    setTimeout(fix, 60); setTimeout(fix, 260);
  }

  function resetGuess() {
    if (guessPin) { guessPin.remove(); guessPin = null; }
    guessPos = null;
    $("mapWrap").classList.remove("pinned");
    $("guessBtn").disabled = true;
    $("guessBtn").textContent = "Place your pin";
    setMapOpen(false);
    guessMap.reset();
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
    $("roundLabel").textContent = `${round} / ${ROUNDS}`;
    $("scoreLabel").textContent = fmt(total);
    $("timer").textContent = seconds ? clock(seconds) : "";
    $("loading").classList.add("show");
    try {
      await loadLibs();
      if (!guessMap) {
        guessMap = Maps().make($("guessMap"), true);
        guessMap.onClick((p) => {
          if (!$("mapWrap").classList.contains("open")) return;
          guessPos = p;
          if (guessPin) guessPin.move(p); else guessPin = guessMap.pin(p, "you", "Your guess");
          $("mapWrap").classList.add("pinned");
          $("guessBtn").disabled = false;
          $("guessBtn").textContent = "Guess";
        });
      }
      resetGuess();
      current = await findPanorama(history.map((h) => h.actual));
      showPanorama(current.id);
      await wait(DEMO ? 100 : 600);
      $("loading").classList.remove("show");
      startTimer();
      busy = false;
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
    const g = guessPos;
    const km = g ? distanceKm(g, current.pos) : null;
    const pts = scoreFor(km);
    total += pts;
    history.push({ guess: g, actual: current.pos, km, pts });
    current = null;
    showResult(history[history.length - 1]);
  }

  function drawPair(map, h, n) {
    map.pin(h.actual, "real", n ? `Round ${n}` : "Actual spot");
    if (h.guess) { map.pin(h.guess, "you", "Your guess"); map.line(h.guess, h.actual); }
  }
  function fitTo(map, list, card) {
    const pts = list.flatMap((x) => (x.guess ? [x.guess, x.actual] : [x.actual]));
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
    if (!finalMap) finalMap = Maps().make($("finalMap"), false);
    setTimeout(() => {
      finalMap.resize();
      finalMap.clear();
      history.forEach((h, i) => drawPair(finalMap, h, i + 1));
      fitTo(finalMap, history);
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
    if (changed && libsReady && !DEMO) { location.reload(); return; } // a new key needs a fresh Google load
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

  // expose for tests
  window.__sg = { distanceKm, scoreFor };
  refreshStart();
})();
