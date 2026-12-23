// Sals Guesser online: profiles, stats, leaderboard and friend lobbies (Firebase, free Spark plan).
(() => {
  "use strict";
  const cfg = window.SG_CONFIG || {};
  const SG = window.SG;
  const $ = (id) => document.getElementById(id);
  const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const PALETTE = ["#22c55e", "#3b82f6", "#ef4444", "#eab308", "#a855f7", "#ec4899", "#14b8a6", "#f97316", "#e5e7eb", "#84cc16"];
  const MAX_PLAYERS = 10;
  const VS_SECONDS = 15;
  const CONTINUE_AFTER = 20; // seconds on the results screen before anyone can move the game on
  const EMAIL_DOMAIN = "players.sals-guesser.app";

  let fb = null, auth = null, db = null, FV = null;
  try {
    fb = firebase.initializeApp(cfg.firebase);
    auth = firebase.auth();
    db = firebase.firestore();
    FV = firebase.firestore.FieldValue;
  } catch (e) { console.warn("Online features unavailable", e); }

  let user = null, profile = null, unsubProfile = null, clockOffset = 0;
  const now = () => Date.now() + clockOffset;
  const toLocal = (ms) => (ms ? ms - clockOffset : ms); // shared deadline -> this device's clock

  // ---------- helpers ----------
  const emptyMode = () => ({ games: 0, wins: 0, rounds: 0, guessed: 0, points: 0, km: 0 });
  const emptyStats = () => ({ lobby: emptyMode(), bot: emptyMode(), solo: { ...emptyMode(), best: 0 } });
  const toast = (msg) => {
    let t = $("sgToast");
    if (!t) { t = document.createElement("div"); t.id = "sgToast"; t.className = "toast glass"; t.setAttribute("role", "status"); document.body.appendChild(t); }
    t.textContent = msg; t.classList.add("show");
    clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove("show"), 3500);
  };
  const offline = () => { if (!db) { toast("Online features couldn't load. Check your connection and reopen the app."); return true; } return false; };

  // ---------- auth ----------
  let accMode = "signin", afterAuth = null;
  function showAccount(mode, message, then) {
    accMode = mode; afterAuth = then || null;
    $("accountTitle").textContent = mode === "signup" ? "Create your profile" : "Sign in";
    $("accountSub").textContent = message || "Your profile keeps your wins and accuracy.";
    $("accSubmit").textContent = mode === "signup" ? "Create profile" : "Sign in";
    $("accSwitch").textContent = mode === "signup" ? "Already have a profile? Sign in" : "New here? Create a profile";
    $("accPass").autocomplete = mode === "signup" ? "new-password" : "current-password";
    $("accError").textContent = "";
    SG.show("account");
  }
  function requireAuth(message, then) {
    if (offline()) return;
    if (user) then(); else showAccount("signin", message, then);
  }
  const authError = (e) => ({
    "auth/email-already-in-use": "That username is taken. Try another.",
    "auth/invalid-credential": "Wrong username or password.",
    "auth/wrong-password": "Wrong username or password.",
    "auth/user-not-found": "No profile with that username. Create one below.",
    "auth/weak-password": "Password needs at least 6 characters.",
    "auth/too-many-requests": "Too many tries. Wait a minute and try again.",
    "auth/network-request-failed": "No connection. Check your internet."
  }[e && e.code] || "Something went wrong. Try again.");

  async function submitAccount(e) {
    e.preventDefault();
    const name = $("accUser").value.trim();
    const pass = $("accPass").value;
    if (!/^[A-Za-z0-9_]{3,16}$/.test(name)) { $("accError").textContent = "Username: 3–16 letters, numbers or _"; return; }
    if (pass.length < 6) { $("accError").textContent = "Password needs at least 6 characters."; return; }
    const email = `${name.toLowerCase()}@${EMAIL_DOMAIN}`;
    $("accSubmit").disabled = true; $("accError").textContent = "";
    try {
      if (accMode === "signup") {
        const cred = await auth.createUserWithEmailAndPassword(email, pass);
        await db.collection("users").doc(cred.user.uid).set({
          name, nameLower: name.toLowerCase(), createdAt: FV.serverTimestamp(), stats: emptyStats()
        });
      } else {
        await auth.signInWithEmailAndPassword(email, pass);
      }
      $("accPass").value = "";
      await waitForProfile();
      const next = afterAuth; afterAuth = null;
      if (next) next(); else SG.refreshStart();
    } catch (err) {
      $("accError").textContent = authError(err);
    } finally { $("accSubmit").disabled = false; }
  }
  function waitForProfile() {
    return new Promise((res) => {
      const t0 = Date.now();
      const check = () => (profile || Date.now() - t0 > 5000 ? res() : setTimeout(check, 100));
      check();
    });
  }

  async function syncClock() {
    try {
      const ref = db.collection("users").doc(user.uid);
      const before = Date.now();
      await ref.set({ lastSeen: FV.serverTimestamp() }, { merge: true });
      const snap = await ref.get({ source: "server" });
      const after = Date.now();
      const server = snap.get("lastSeen");
      if (server) clockOffset = server.toMillis() - (before + after) / 2;
    } catch (e) { /* keep local clock */ }
  }

  if (auth) auth.onAuthStateChanged((u) => {
    user = u; profile = null;
    if (unsubProfile) { unsubProfile(); unsubProfile = null; }
    if (u) {
      unsubProfile = db.collection("users").doc(u.uid).onSnapshot((s) => {
        profile = s.exists ? s.data() : null;
        if (profile && !profile.stats) profile.stats = emptyStats();
        refreshChip();
        if ($("start").classList.contains("active")) SG.showBestLine();
        if ($("profile").classList.contains("active")) renderProfile();
      });
      syncClock();
      if (pendingJoin) { const c = pendingJoin; pendingJoin = null; joinLobby(c); }
    }
    refreshChip();
    if (!u && $("start").classList.contains("active")) SG.showBestLine();
  });

  function refreshChip() {
    const name = profile && profile.name;
    $("profileChipName").textContent = name || "Sign in";
    $("profileChip").classList.toggle("in", !!name);
  }

  // ---------- profile & stats ----------
  const pct = (a, b) => (b ? Math.round((a / b) * 100) + "%" : "—");
  const avg = (a, b) => (b ? SG.fmt(a / b) : "—");
  const avgKm = (m) => (m.guessed ? `${SG.fmt(m.km / m.guessed)} km` : "—");
  function renderProfile() {
    if (!profile) return;
    const s = profile.stats || emptyStats();
    $("profName").textContent = profile.name;
    const card = (title, m, extra) => `
      <div class="stat-card glass">
        <h3>${title}</h3>
        <dl>
          <div><dt>Games</dt><dd>${SG.fmt(m.games || 0)}</dd></div>
          ${extra}
          <div><dt>Avg points / round</dt><dd>${avg(m.points || 0, m.rounds || 0)}</dd></div>
          <div><dt>Avg distance off</dt><dd>${avgKm(m)}</dd></div>
        </dl>
      </div>`;
    $("profStats").innerHTML =
      card("With friends", s.lobby, `<div><dt>Wins</dt><dd>${SG.fmt(s.lobby.wins || 0)}</dd></div><div><dt>Win rate</dt><dd>${pct(s.lobby.wins, s.lobby.games)}</dd></div>`) +
      card("Versus bot", s.bot, `<div><dt>Wins</dt><dd>${SG.fmt(s.bot.wins || 0)}</dd></div><div><dt>Win rate</dt><dd>${pct(s.bot.wins, s.bot.games)}</dd></div>`) +
      card("Solo", s.solo, soloBests(s.solo));
  }
  const timerName = (k) => (k === "0" ? "No timer" : `${Math.floor(k / 60)}:${String(k % 60).padStart(2, "0")}`);
  function soloBests(m) {
    const by = m.bestBy || {};
    const rows = Object.keys(by).sort((a, b) => (Number(a) || 1e9) - (Number(b) || 1e9))
      .map((k) => `<div><dt>Best (${timerName(k)})</dt><dd>${SG.fmt(by[k])}</dd></div>`).join("");
    return rows + `<div><dt>All-time best</dt><dd>${SG.fmt(m.best || 0)}</dd></div>`;
  }
  // Best solo score for a timer setting, or null when signed out (the game then uses this device's best).
  function bestFor(secs) {
    if (!user || !profile) return null;
    const by = (profile.stats.solo && profile.stats.solo.bestBy) || {};
    return by[String(secs)] || 0;
  }
  const allTimeBest = () => (user && profile && profile.stats.solo && profile.stats.solo.best) || 0;
  async function renderLeaderboard() {
    SG.show("leaderboard");
    $("leadRows").innerHTML = `<tr><td colspan="7">Loading…</td></tr>`;
    try {
      const snap = await db.collection("users").orderBy("stats.lobby.wins", "desc").limit(100).get();
      const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
        .filter((u) => u.name)
        .sort((a, b) => (b.stats.lobby.wins - a.stats.lobby.wins) || ((b.stats.lobby.wins / (b.stats.lobby.games || 1)) - (a.stats.lobby.wins / (a.stats.lobby.games || 1))) || (b.stats.lobby.games - a.stats.lobby.games));
      $("leadRows").innerHTML = rows.length ? rows.map((u, i) => {
        const m = u.stats.lobby;
        return `<tr class="row ${user && u.id === user.uid ? "me" : ""}" tabindex="0" aria-expanded="false"><td>${i + 1}</td><td class="pl">${esc(u.name)}</td><td>${SG.fmt(m.wins)}</td><td class="x">${SG.fmt(m.games)}</td><td>${pct(m.wins, m.games)}</td><td class="x">${avg(m.points, m.rounds)}</td><td class="x">${avgKm(m)}</td></tr>` +
          `<tr class="more" hidden><td colspan="7">Games ${SG.fmt(m.games)} · Avg points ${avg(m.points, m.rounds)} · Avg distance ${avgKm(m)}</td></tr>`;
      }).join("") : `<tr><td colspan="7">No players yet.</td></tr>`;
    } catch (e) {
      $("leadRows").innerHTML = `<tr><td colspan="7">Couldn't load the leaderboard.</td></tr>`;
    }
  }
  // Phones show rank, player, wins and win rate; tapping a row shows the rest.
  function toggleLeadRow(e) {
    const tr = e.target.closest("tr.row");
    if (!tr || (e.type === "keydown" && e.key !== "Enter" && e.key !== " ")) return;
    if (e.type === "keydown") e.preventDefault();
    const more = tr.nextElementSibling;
    if (!more || !more.classList.contains("more")) return;
    more.hidden = !more.hidden;
    tr.setAttribute("aria-expanded", String(!more.hidden));
  }
  function statUpdate(key, list, win, total, secs) {
    const inc = FV.increment;
    const guessed = list.filter((h) => h.guess);
    const up = {
      [`stats.${key}.games`]: inc(1),
      [`stats.${key}.rounds`]: inc(list.length),
      [`stats.${key}.guessed`]: inc(guessed.length),
      [`stats.${key}.points`]: inc(list.reduce((s, h) => s + h.pts, 0)),
      [`stats.${key}.km`]: inc(Math.round(guessed.reduce((s, h) => s + h.km, 0)))
    };
    if (win) up[`stats.${key}.wins`] = inc(1);
    if (key === "solo" && profile) {
      const solo = profile.stats.solo || {};
      if (total > (solo.best || 0)) up["stats.solo.best"] = total; // all-time best, any timer
      const k = String(secs ?? "");
      if (k && total > ((solo.bestBy && solo.bestBy[k]) || 0)) up[`stats.solo.bestBy.${k}`] = total;
    }
    return db.collection("users").doc(user.uid).update(up).catch((e) => console.warn("stats", e));
  }
  // Solo and bot games, called by the game engine at the end of a game.
  function recordGame(mode, history, extra) {
    if (!user || !db || mode === "lobby") return;
    if (mode === "versus") statUpdate("bot", history, extra.total > extra.botTotal, extra.total);
    else if (mode === "versus-quit") statUpdate("bot", history, false, extra.total); // quit early: a loss
    else statUpdate("solo", history, false, extra.total, extra.seconds);
  }

  // ---------- lobbies ----------
  let pendingJoin = null, code = null, lobby = null, unsubLobby = null, unsubGuesses = null;
  let guesses = {}, shown = { round: "", results: "", final: "" }, endCheck = null;
  const lobbyRef = () => db.collection("lobbies").doc(code);
  const isHost = () => lobby && user && lobby.host === user.uid;
  const players = () => Object.entries((lobby && lobby.players) || {})
    .map(([uid, p]) => ({ uid, ...p })).sort((a, b) => (a.joined || 0) - (b.joined || 0));
  const roundGuesses = (game, r) => Object.values(guesses).filter((g) => g.game === game && g.r === r);
  const makeCode = () => Array.from({ length: 4 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[Math.floor(Math.random() * 32)]).join("");
  const linkFor = (c) => `${location.origin}${location.pathname}#lobby-${c}`;

  async function createLobby() {
    if (offline()) return;
    $("createLobbyBtn").disabled = true; $("friendsError").textContent = "";
    try {
      let c = makeCode();
      for (let i = 0; i < 5 && (await db.collection("lobbies").doc(c).get()).exists; i++) c = makeCode();
      await db.collection("lobbies").doc(c).set({
        code: c, host: user.uid, hostName: profile.name, status: "waiting", createdAt: now(),
        rounds: 5, seconds: 120, round: 0, locs: [], roundEnd: null, firstGuessAt: null, game: 0,
        players: { [user.uid]: { name: profile.name, color: PALETTE[0], joined: now() } }
      });
      enterLobby(c);
    } catch (e) {
      $("friendsError").textContent = "Couldn't create a lobby. Check your connection.";
    } finally { $("createLobbyBtn").disabled = false; }
  }

  async function joinLobby(c) {
    if (offline()) return;
    c = String(c || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (c.length !== 4) { $("friendsError").textContent = "Lobby codes have 4 letters or numbers."; SG.show("friends"); return; }
    if (!user) { pendingJoin = null; showAccount("signin", `Sign in to join lobby ${c}.`, () => joinLobby(c)); return; }
    if (!profile) await waitForProfile();
    const ref = db.collection("lobbies").doc(c);
    try {
      await db.runTransaction(async (tx) => {
        const s = await tx.get(ref);
        if (!s.exists) throw new Error("missing");
        const d = s.data();
        if (d.players && d.players[user.uid]) return; // already in
        if (d.status !== "waiting") throw new Error("started");
        const taken = Object.values(d.players || {}).map((p) => p.color);
        if (taken.length >= MAX_PLAYERS) throw new Error("full");
        const color = PALETTE.find((x) => !taken.includes(x)) || PALETTE[taken.length % PALETTE.length];
        tx.update(ref, { [`players.${user.uid}`]: { name: profile.name, color, joined: now() } });
      });
      enterLobby(c);
    } catch (e) {
      const msg = { missing: `There's no lobby ${c}. Check the code.`, started: "That game has already started.", full: "That lobby is full (10 players)." }[e.message] || "Couldn't join. Check your connection.";
      $("friendsError").textContent = msg;
      history.replaceState(null, "", location.pathname + location.search);
      SG.show("friends");
    }
  }

  function enterLobby(c) {
    stopListening();
    code = c; guesses = {}; shown = { round: "", results: "", final: "" };
    history.replaceState(null, "", `${location.pathname}${location.search}#lobby-${c}`);
    $("lobbyCode").textContent = c;
    $("lobbyLink").textContent = linkFor(c);
    SG.show("lobby");
    unsubLobby = lobbyRef().onSnapshot((s) => onLobby(s.exists ? s.data() : null), () => toast("Lost connection to the lobby."));
    unsubGuesses = lobbyRef().collection("guesses").onSnapshot((snap) => {
      snap.docChanges().forEach((ch) => { if (ch.type === "removed") delete guesses[ch.doc.id]; else guesses[ch.doc.id] = ch.doc.data(); });
      onGuesses();
    });
    listenChat();
    clearInterval(endCheck);
    endCheck = setInterval(checkRoundEnd, 1000);
  }
  function stopListening() {
    if (unsubLobby) unsubLobby(); if (unsubGuesses) unsubGuesses();
    resetChat();
    unsubLobby = unsubGuesses = null; clearInterval(endCheck);
  }
  function exitLobby(message) {
    stopListening(); code = null; lobby = null;
    document.body.classList.remove("is-host");
    history.replaceState(null, "", location.pathname + location.search);
    SG.lobby.exit();
    if (message) toast(message);
  }

  function onLobby(d) {
    if (!d) { exitLobby(isHost() ? null : "The host closed the lobby."); return; }
    if (!user || !d.players || !d.players[user.uid]) { exitLobby("You're no longer in this lobby."); return; }
    const firstLook = !lobby;
    lobby = d;
    document.body.classList.toggle("is-host", isHost());
    if (firstLook) renderChat();
    if (d.status === "waiting") { renderLobby(); if (!$("lobby").classList.contains("active") && !$("final").classList.contains("active")) SG.show("lobby"); return; }
    if (d.status === "playing") {
      const key = `${d.game}:${d.round}`;
      if (shown.round !== key) {
        shown.round = key;
        SG.lobby.startRound(d.round, myTotal(d.game, d.round - 1), d.locs[d.round - 1], toLocal(d.roundEnd), d.rounds);
      } else {
        alertFirstGuess();
        SG.lobby.setEnd(toLocal(d.roundEnd));
      }
      updateRoundStatus();
      return;
    }
    if (d.status === "results") { showResults(); armContinue(); return; }
    if (d.status === "done") showFinal();
  }

  function renderLobby() {
    const list = players();
    $("lobbyCount").textContent = `${list.length}/${MAX_PLAYERS}`;
    $("lobbyPlayers").innerHTML = list.map((p) => `<li><i style="background:${p.color}"></i><span>${esc(p.name)}</span>${p.uid === lobby.host ? `<em>Host</em>` : ""}${p.uid === user.uid ? `<em>You</em>` : ""}</li>`).join("");
    $("lobbyRounds").value = String(lobby.rounds);
    $("lobbySecs").value = String(lobby.seconds);
    const secs = lobby.seconds ? `${Math.floor(lobby.seconds / 60)}:${String(lobby.seconds % 60).padStart(2, "0")} each` : "no timer";
    $("lobbyWaitText").textContent = `Waiting for the host to start · ${lobby.rounds} rounds · ${secs}`;
    $("startLobbyBtn").disabled = false;
    $("startLobbyBtn").textContent = list.length < 2 ? "Start game (just you)" : `Start game with ${list.length} players`;
  }

  async function startGame() {
    if (!isHost()) return;
    const btn = $("startLobbyBtn");
    btn.disabled = true; btn.textContent = "Picking places…"; $("lobbyError").textContent = "";
    try {
      await SG.loadLibs();
      const locs = [];
      for (let i = 0; i < lobby.rounds; i++) {
        const p = await SG.findPanorama(locs.map((l) => ({ lat: l.lat, lng: l.lng })));
        locs.push({ pano: p.id, lat: p.pos.lat, lng: p.pos.lng });
      }
      await lobbyRef().update({
        status: "playing", game: (lobby.game || 0) + 1, round: 1, locs,
        roundEnd: lobby.seconds ? now() + 2500 + lobby.seconds * 1000 : null, firstGuessAt: null, startedAt: now()
      });
    } catch (e) {
      $("lobbyError").textContent = "Couldn't start the game. Try again.";
      btn.disabled = false; renderLobby();
    }
  }

  // Player locked in a guess (or time ran out).
  async function submitGuess(r, pos) {
    if (!lobby || lobby.status !== "playing" || lobby.round !== r) return;
    const loc = lobby.locs[r - 1];
    const actual = { lat: loc.lat, lng: loc.lng };
    const km = pos ? SG.distanceKm(pos, actual) : null;
    const pts = SG.scoreFor(km);
    const game = lobby.game;
    const id = `${game}_${r}_${user.uid}`;
    try {
      await lobbyRef().collection("guesses").doc(id).set({ uid: user.uid, name: profile.name, game, r, g: pos || null, km, pts, at: now() });
    } catch (e) { /* already submitted */ }
    if (!lobby.firstGuessAt && pos) {
      // First guess of the round: everyone else now has 15 seconds.
      try {
        await db.runTransaction(async (tx) => {
          const s = await tx.get(lobbyRef());
          const d = s.data();
          if (!d || d.status !== "playing" || d.round !== r || d.game !== game || d.firstGuessAt) return;
          const t = now();
          tx.update(lobbyRef(), { firstGuessAt: t, roundEnd: Math.min(d.roundEnd || Infinity, t + VS_SECONDS * 1000) });
        });
      } catch (e) { /* someone else got there first */ }
    }
    checkRoundEnd();
  }
  function timeUp() { setTimeout(checkRoundEnd, 600); }

  function onGuesses() {
    if (!lobby) return;
    if (lobby.status === "playing") { alertFirstGuess(); updateRoundStatus(); checkRoundEnd(); }
    else if (lobby.status === "results") showResults(true);
    else if (lobby.status === "done") showFinal(true);
  }
  function firstGuesser() {
    const g = roundGuesses(lobby.game, lobby.round).filter((x) => x.g && x.uid !== user.uid).sort((a, b) => a.at - b.at)[0];
    return g ? g.name : "";
  }
  function alertFirstGuess() { if (lobby.firstGuessAt) SG.lobby.firstGuess(firstGuesser(), toLocal(lobby.roundEnd)); }
  // Scores in the top bar. Only finished rounds count, so nobody can tell how good a guess was mid-round.
  function updateScores() {
    const totals = totalsFor(lobby.game, lobby.round - 1);
    const mine = totals[user.uid] || 0;
    const others = players().filter((p) => p.uid !== user.uid).map((p) => ({ name: p.name, total: totals[p.uid] || 0 }));
    const rival = [...others].sort((a, b) => Math.abs(a.total - mine) - Math.abs(b.total - mine) || b.total - a.total)[0] || null;
    const place = others.filter((o) => o.total > mine).length + 1;
    const ord = `${place}${place === 1 ? "st" : place === 2 ? "nd" : place === 3 ? "rd" : "th"}`;
    SG.lobby.setScores(mine, others.length > 1 && lobby.round > 1 ? ord : "", rival);
  }
  function updateRoundStatus() {
    if (!lobby || lobby.status !== "playing") return;
    updateScores();
    const list = players();
    const done = roundGuesses(lobby.game, lobby.round).filter((g) => lobby.players[g.uid]).length;
    const hurry = lobby.firstGuessAt && !SG.lobby.alreadyGuessed();
    SG.lobby.setStatus(`${done} of ${list.length} guessed${hurry ? ` · ${VS_SECONDS}s to guess!` : ""}`, !!hurry);
  }
  // Ends the round when everyone has guessed or time is up. Any player can do it, so a host losing signal doesn't stall the game.
  async function checkRoundEnd() {
    if (!lobby || lobby.status !== "playing") return;
    const list = players();
    const done = roundGuesses(lobby.game, lobby.round).filter((g) => lobby.players[g.uid]).length;
    const timeOver = lobby.roundEnd && now() >= lobby.roundEnd + 1500;
    if (done < list.length && !timeOver) return;
    const { game, round } = lobby;
    try {
      await db.runTransaction(async (tx) => {
        const s = await tx.get(lobbyRef());
        const d = s.data();
        if (d && d.status === "playing" && d.round === round && d.game === game) tx.update(lobbyRef(), { status: "results", resultsAt: FV.serverTimestamp() });
      });
    } catch (e) { /* fine */ }
  }

  function myTotal(game, upTo) {
    return Object.values(guesses).filter((g) => g.game === game && g.uid === user.uid && g.r <= upTo).reduce((s, g) => s + g.pts, 0);
  }
  function totalsFor(game, upTo) {
    const t = {};
    Object.values(guesses).forEach((g) => { if (g.game === game && g.r <= upTo) t[g.uid] = (t[g.uid] || 0) + g.pts; });
    return t;
  }
  function showResults(refresh) {
    const key = `${lobby.game}:${lobby.round}`;
    if (refresh ? shown.results !== key : shown.results === key) return; // refresh only re-draws the round already on screen
    shown.results = key;
    const r = lobby.round, loc = lobby.locs[r - 1];
    const actual = { lat: loc.lat, lng: loc.lng };
    const byUid = {};
    roundGuesses(lobby.game, r).forEach((g) => { byUid[g.uid] = g; });
    const totals = totalsFor(lobby.game, r);
    const rows = players().map((p) => {
      const g = byUid[p.uid];
      return { name: p.name, color: p.color, me: p.uid === user.uid, guess: g && g.g, km: g ? g.km : null, pts: g ? g.pts : 0, total: totals[p.uid] || 0 };
    }).sort((a, b) => b.total - a.total || b.pts - a.pts);
    SG.lobby.showResults(r, lobby.rounds, actual, rows, isHost());
    armContinue();
  }
  // If the host doesn't move on within 20 s (closed the app, lost signal), everyone gets a Continue button.
  let continueTimer = null;
  function armContinue() {
    clearTimeout(continueTimer);
    if (!lobby || lobby.status !== "results" || isHost()) return;
    const at = lobby.resultsAt && lobby.resultsAt.toMillis ? lobby.resultsAt.toMillis() : null;
    if (!at) return; // server time not in yet; the next snapshot re-arms this
    const key = `${lobby.game}:${lobby.round}`;
    continueTimer = setTimeout(() => {
      if (lobby && lobby.status === "results" && `${lobby.game}:${lobby.round}` === key) SG.lobby.allowContinue(lobby.round >= lobby.rounds);
    }, Math.max(0, at + (CONTINUE_AFTER + 1) * 1000 - now()));
  }

  // Next round (or final standings). The host can do it any time; anyone else once results have been up 20 s.
  // A transaction makes two taps at once move the game on only one step.
  async function hostNext() {
    if (!lobby || lobby.status !== "results") return;
    const { game, round } = lobby, host = isHost();
    $("nextBtn").disabled = true;
    try {
      await db.runTransaction(async (tx) => {
        const s = await tx.get(lobbyRef());
        const d = s.data();
        if (!d || d.status !== "results" || d.game !== game || d.round !== round) return; // someone else already did
        if (d.round >= d.rounds) { tx.update(lobbyRef(), { status: "done" }); return; }
        tx.update(lobbyRef(), {
          status: "playing", round: d.round + 1, firstGuessAt: null, resultsAt: null,
          roundEnd: d.seconds ? now() + 2500 + d.seconds * 1000 : null
        });
      });
    } catch (e) {
      $("nextBtn").disabled = false;
      toast(host ? "Couldn't start the next round. Try again." : "Couldn't continue yet. Try again in a moment.");
    }
  }

  function showFinal(refresh) {
    const key = String(lobby.game);
    if (refresh && shown.final !== key) return;
    const first = shown.final !== key;
    shown.final = key;
    const totals = totalsFor(lobby.game, lobby.rounds);
    const standings = players().map((p) => ({ uid: p.uid, name: p.name, color: p.color, me: p.uid === user.uid, total: totals[p.uid] || 0 }))
      .sort((a, b) => b.total - a.total);
    const roundsList = lobby.locs.map((loc, i) => {
      const actual = { lat: loc.lat, lng: loc.lng };
      const gs = roundGuesses(lobby.game, i + 1);
      return { actual, others: gs.map((g) => ({ guess: g.g, color: (lobby.players[g.uid] || {}).color || "#999", name: g.name })) };
    });
    SG.lobby.showFinal(standings, roundsList, isHost());
    if (first) {
      recordLobbyStats(standings);
      const me = standings.find((s) => s.me);
      if (me && standings.length > 1 && me.total === standings[0].total) SG.celebrate(); // you won (or tied for first)
    }
  }
  const recFlag = () => `sg_rec_${code}_${lobby.game}_${lobby.startedAt || ""}`;
  function recordLobbyStats(standings) {
    if (standings.length < 2) return; // a one-player lobby isn't a real game: don't touch stats
    const flag = recFlag();
    try { if (localStorage.getItem(flag)) return; localStorage.setItem(flag, "1"); } catch (e) { /* ignore */ }
    const mine = Object.values(guesses).filter((g) => g.game === lobby.game && g.uid === user.uid)
      .map((g) => ({ guess: g.g, km: g.km, pts: g.pts }));
    while (mine.length < lobby.rounds) mine.push({ guess: null, km: null, pts: 0 });
    const top = standings[0] ? standings[0].total : 0;
    const me = standings.find((s) => s.me);
    const win = !!me && me.total === top && standings.length > 1;
    statUpdate("lobby", mine, win, me ? me.total : 0);
  }

  async function playAgain() {
    if (isHost()) {
      await lobbyRef().update({ status: "waiting", round: 0, locs: [], roundEnd: null, firstGuessAt: null });
    }
    renderLobby(); SG.show("lobby");
  }
  // A guest quitting after round 1 is scored takes a loss (the host ending the game for everyone doesn't).
  function quitCountsAsLoss() {
    if (!lobby || isHost() || players().length < 2) return false;
    return lobby.status === "results" || (lobby.status === "playing" && lobby.round > 1);
  }
  function recordQuitLoss() {
    try { if (localStorage.getItem(recFlag())) return; localStorage.setItem(recFlag(), "1"); } catch (e) { /* ignore */ }
    const upTo = lobby.status === "results" ? lobby.round : lobby.round - 1;
    const mine = [];
    for (let r = 1; r <= upTo; r++) {
      const g = guesses[`${lobby.game}_${r}_${user.uid}`];
      mine.push(g ? { guess: g.g, km: g.km, pts: g.pts } : { guess: null, km: null, pts: 0 });
    }
    statUpdate("lobby", mine, false, mine.reduce((s, g) => s + g.pts, 0));
  }
  async function leave() {
    if (!code) return;
    const wasHost = isHost(), ref = lobbyRef(), uid = user && user.uid;
    if (!wasHost && quitCountsAsLoss()) recordQuitLoss();
    exitLobby();
    if (!uid) return;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        if (wasHost) await ref.delete();
        else await ref.update({ [`players.${uid}`]: FV.delete() });
        return;
      } catch (e) {
        if (e && e.code === "not-found") return; // lobby already gone
        if (attempt === 0) await new Promise((r) => setTimeout(r, 1500));
      }
    }
    toast(wasHost ? "Couldn't close the lobby. Check your connection." : "Couldn't leave the lobby. You may still show as a player there. Check your connection.");
  }

  // ---------- lobby chat ----------
  const CHAT_KEEP = 100, BUBBLE_MS = 4000;
  let messages = [], unsubChat = null, chatReady = false, chatSeen = new Set(), lastSent = 0;
  const chatOpen = () => $("chatPanel").classList.contains("show");
  // A code can be reused once its lobby is gone, so each message carries the lobby's creation time.
  const myMessages = () => (lobby ? messages.filter((m) => m.lobby === lobby.createdAt) : []);
  function setUnread(on) {
    document.body.classList.toggle("chat-unread", on);
    document.querySelectorAll(".chat-btn").forEach((b) => b.setAttribute("aria-label", on ? "Open chat, new messages" : "Open chat"));
  }
  function resetChat() {
    if (unsubChat) unsubChat();
    unsubChat = null; messages = []; chatReady = false; chatSeen = new Set();
    $("chatPanel").classList.remove("show"); $("chatBubbles").textContent = ""; $("chatInput").value = "";
    setUnread(false);
  }
  function listenChat() {
    unsubChat = lobbyRef().collection("messages").orderBy("at").limitToLast(CHAT_KEEP).onSnapshot((snap) => {
      messages = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const fresh = messages.filter((m) => !chatSeen.has(m.id));
      fresh.forEach((m) => chatSeen.add(m.id));
      if (chatReady && lobby) fresh.filter((m) => m.lobby === lobby.createdAt && m.uid !== user.uid).forEach((m) => { if (!chatOpen()) { setUnread(true); bubble(m); } });
      chatReady = true; // what was there when you joined is history, not news
      renderChat();
    }, () => { /* lobby closed or connection lost: onLobby handles it */ });
  }
  // One message as an element: colour dot, name, text. textContent only, so nothing typed can run as code.
  function messageEl(tag, m) {
    const el = document.createElement(tag), who = document.createElement("b"), dot = document.createElement("i"), text = document.createElement("span");
    const p = (lobby && lobby.players[m.uid]) || {};
    dot.style.background = p.color || "#999";
    who.append(dot, m.uid === user.uid ? "You" : m.name);
    text.textContent = m.text;
    el.append(who, text);
    return el;
  }
  function bubble(m) {
    const box = $("chatBubbles");
    while (box.children.length > 1) box.firstChild.remove(); // two at most
    const el = messageEl("button", m);
    el.className = "chat-bubble";
    el.addEventListener("click", openChat);
    box.append(el);
    setTimeout(() => el.remove(), BUBBLE_MS);
  }
  function renderChat() {
    const log = $("chatLog"), atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
    const list = myMessages();
    log.textContent = "";
    if (!list.length) { const li = document.createElement("li"); li.className = "empty"; li.textContent = "No messages yet. Say hi!"; log.append(li); return; }
    list.forEach((m) => { const li = messageEl("li", m); if (m.uid === user.uid) li.className = "me"; log.append(li); });
    if (atEnd || list[list.length - 1].uid === user.uid) log.scrollTop = log.scrollHeight;
  }
  function openChat() {
    if (!lobby) return;
    $("chatPanel").classList.add("show"); $("chatBubbles").textContent = "";
    setUnread(false); fitChat();
    $("chatLog").scrollTop = $("chatLog").scrollHeight;
    // Phones: don't pop the keyboard up over the game until you tap the box.
    (matchMedia("(hover:hover)").matches ? $("chatInput") : $("chatClose")).focus();
  }
  function closeChat() { $("chatInput").blur(); $("chatPanel").classList.remove("show"); }
  // Keep the panel above the on-screen keyboard.
  function fitChat() {
    const v = window.visualViewport;
    if (!v) return;
    $("chatPanel").style.setProperty("--vt", `${v.offsetTop}px`);
    $("chatPanel").style.setProperty("--vh", `${v.height}px`);
  }
  async function sendChat(e) {
    e.preventDefault();
    const input = $("chatInput"), text = input.value.trim();
    if (!text || !lobby || Date.now() - lastSent < 1000) return; // one message a second
    lastSent = Date.now();
    input.value = "";
    $("chatSend").disabled = true; setTimeout(() => { $("chatSend").disabled = false; }, 1000);
    try {
      await lobbyRef().collection("messages").add({ uid: user.uid, name: lobby.players[user.uid].name, text, lobby: lobby.createdAt, at: FV.serverTimestamp() });
    } catch (err) {
      if (!input.value) input.value = text;
      toast("Message didn't send. Try again.");
    }
  }

  // ---------- wiring ----------
  document.querySelectorAll(".chat-btn").forEach((b) => b.addEventListener("click", () => (chatOpen() ? closeChat() : openChat())));
  $("chatClose").addEventListener("click", closeChat);
  $("chatForm").addEventListener("submit", sendChat);
  addEventListener("keydown", (e) => { if (e.key === "Escape" && chatOpen()) closeChat(); });
  if (window.visualViewport) ["resize", "scroll"].forEach((n) => window.visualViewport.addEventListener(n, () => { if (chatOpen()) fitChat(); }));
  $("profileChip").addEventListener("click", () => requireAuth(null, () => { renderProfile(); SG.show("profile"); }));
  $("friendsBtn").addEventListener("click", () => requireAuth("Sign in to play with friends.", () => { $("friendsError").textContent = ""; SG.show("friends"); }));
  $("accountForm").addEventListener("submit", submitAccount);
  $("accSwitch").addEventListener("click", () => showAccount(accMode === "signup" ? "signin" : "signup", $("accountSub").textContent, afterAuth));
  $("accBack").addEventListener("click", () => { afterAuth = null; SG.refreshStart(); });
  $("profBack").addEventListener("click", SG.refreshStart);
  $("signOutBtn").addEventListener("click", async () => { await auth.signOut(); SG.refreshStart(); });
  $("leaderBtn").addEventListener("click", renderLeaderboard);
  $("leadRows").addEventListener("click", toggleLeadRow);
  $("leadRows").addEventListener("keydown", toggleLeadRow);
  $("leadBack").addEventListener("click", () => { renderProfile(); SG.show("profile"); });
  $("friendsBack").addEventListener("click", SG.refreshStart);
  $("createLobbyBtn").addEventListener("click", createLobby);
  $("joinForm").addEventListener("submit", (e) => { e.preventDefault(); joinLobby($("joinCode").value); });
  $("lobbyLeave").addEventListener("click", leave);
  $("startLobbyBtn").addEventListener("click", startGame);
  $("lobbyRounds").addEventListener("change", () => { if (isHost()) lobbyRef().update({ rounds: Number($("lobbyRounds").value) }); });
  $("lobbySecs").addEventListener("change", () => { if (isHost()) lobbyRef().update({ seconds: Number($("lobbySecs").value) }); });
  $("copyLink").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(linkFor(code)); toast("Link copied"); }
    catch (e) { toast("Copy didn't work. Press and hold the link to copy it."); }
  });
  $("shareLink").addEventListener("click", async () => {
    if (navigator.share) { try { await navigator.share({ title: "Sals Guesser", text: `Join my Sals Guesser lobby (${code})`, url: linkFor(code) }); } catch (e) { /* cancelled */ } }
    else { try { await navigator.clipboard.writeText(linkFor(code)); toast("Link copied"); } catch (e) { toast("Press and hold the link to copy it."); } }
  });

  // Opened from an invite link?
  const m = location.hash.match(/^#lobby-([A-Za-z0-9]{4})$/);
  if (m && db) {
    const c = m[1].toUpperCase();
    if (auth.currentUser) joinLobby(c);
    else {
      pendingJoin = c;
      // If no saved sign-in turns up shortly, ask to sign in.
      setTimeout(() => { if (!user && pendingJoin) { const cc = pendingJoin; pendingJoin = null; showAccount("signin", `Sign in to join lobby ${cc}.`, () => joinLobby(cc)); } }, 1500);
    }
  }

  window.SGO = { recordGame, submitGuess, timeUp, hostNext, playAgain, leave, refreshChip, bestFor, allTimeBest, quitCountsAsLoss, isHost: () => !!isHost() };
})();
