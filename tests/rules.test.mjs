// Tests for firestore.rules, run against the Firebase emulator:  cd tests && npm install && npm test
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertSucceeds, assertFails } from "@firebase/rules-unit-testing";
import { doc, getDoc, getDocs, collection, query, orderBy, limitToLast, setDoc, updateDoc, deleteDoc, deleteField, serverTimestamp, Timestamp } from "firebase/firestore";

const env = await initializeTestEnvironment({
  projectId: "demo-sals-guesser",
  firestore: { rules: readFileSync(new URL("../firestore.rules", import.meta.url), "utf8"), host: "127.0.0.1", port: 8085 }
});

const P = (name, color, joined) => ({ name, color, joined });
const base = (extra = {}) => ({
  code: "TEST", host: "host", hostName: "Host", status: "waiting", createdAt: 1, rounds: 3, seconds: 120,
  round: 0, locs: [], roundEnd: null, firstGuessAt: null, game: 0,
  players: { host: P("Host", "#22c55e", 1), ann: P("Ann", "#3b82f6", 2), bob: P("Bob", "#ef4444", 3) }, ...extra
});
const LOCS = [1, 2, 3].map((i) => ({ pano: "p" + i, lat: i, lng: i }));
const ago = (s) => Timestamp.fromMillis(Date.now() - s * 1000);

async function seed(data) {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, "lobbies/TEST"), data);
    await setDoc(doc(db, "users/ann"), { name: "Ann", stats: {} });
  });
}
const as = (uid) => env.authenticatedContext(uid).firestore();
const lobby = (uid) => doc(as(uid), "lobbies/TEST");

let pass = 0, fail = 0;
async function check(name, expectOk, data, fn) {
  await seed(data);
  try { await (expectOk ? assertSucceeds(fn()) : assertFails(fn())); pass++; console.log("PASS", name); }
  catch (e) { fail++; console.log("FAIL", name, "-", e.message.split("\n")[0]); }
}
const allow = (n, d, f) => check(n, true, d, f);
const deny = (n, d, f) => check(n, false, d, f);

const playing = base({ status: "playing", game: 1, round: 1, locs: LOCS, roundEnd: Date.now() + 60000, startedAt: 1 });
const results = (extra) => base({ status: "results", game: 1, round: 1, locs: LOCS, startedAt: 1, ...extra });

// --- joining ---
await allow("outsider joins a waiting lobby (own entry)", base(), () => updateDoc(lobby("cat"), { "players.cat": P("Cat", "#eab308", 4) }));
await deny("outsider adds someone else", base(), () => updateDoc(lobby("cat"), { "players.dan": P("Dan", "#eab308", 4) }));
await deny("outsider joins with a second extra entry", base(), () => updateDoc(lobby("cat"), { "players.cat": P("Cat", "#eab308", 4), "players.dan": P("Dan", "#a855f7", 5) }));
await deny("outsider joins a game in progress", playing, () => updateDoc(lobby("cat"), { "players.cat": P("Cat", "#eab308", 4) }));
await deny("joining an 11th player", base({ players: Object.fromEntries(Array.from({ length: 10 }, (_, i) => ["u" + i, P("U" + i, "#fff", i)])) }),
  () => updateDoc(lobby("cat"), { "players.cat": P("Cat", "#eab308", 11) }));
// --- leaving (brief 1.1) ---
await allow("guest leaves while waiting", base(), () => updateDoc(lobby("ann"), { "players.ann": deleteField() }));
await allow("guest leaves mid-round", playing, () => updateDoc(lobby("ann"), { "players.ann": deleteField() }));
await allow("guest leaves on the results screen", results(), () => updateDoc(lobby("ann"), { "players.ann": deleteField() }));
await allow("guest leaves after the game is done", results({ status: "done" }), () => updateDoc(lobby("ann"), { "players.ann": deleteField() }));
await deny("guest removes another player", playing, () => updateDoc(lobby("ann"), { "players.bob": deleteField() }));
await deny("guest removes the host", base(), () => updateDoc(lobby("ann"), { "players.host": deleteField() }));
await deny("guest edits another player's entry", base(), () => updateDoc(lobby("ann"), { "players.bob.name": "Bobby" }));
await deny("guest leaves and changes the status at the same time", playing, () => updateDoc(lobby("ann"), { "players.ann": deleteField(), status: "results" }));
await deny("outsider removes a player", playing, () => updateDoc(lobby("cat"), { "players.ann": deleteField() }));
// --- during a round ---
await allow("player starts the first-guess countdown", playing, () => updateDoc(lobby("ann"), { firstGuessAt: Date.now(), roundEnd: Date.now() + 15000 }));
await allow("player ends the round with the server's time", playing, () => updateDoc(lobby("ann"), { status: "results", resultsAt: serverTimestamp() }));
await allow("older app ends the round without a time", playing, () => updateDoc(lobby("ann"), { status: "results" }));
await deny("player ends the round with a back-dated time", playing, () => updateDoc(lobby("ann"), { status: "results", resultsAt: ago(60) }));
await deny("player changes the places mid-round", playing, () => updateDoc(lobby("ann"), { locs: [] }));
await deny("player skips straight to done", playing, () => updateDoc(lobby("ann"), { status: "done" }));
await deny("outsider ends the round", playing, () => updateDoc(lobby("cat"), { status: "results", resultsAt: serverTimestamp() }));
// --- host gone: Continue after 20 s (brief 1.2) ---
const next = { status: "playing", round: 2, firstGuessAt: null, resultsAt: null, roundEnd: Date.now() + 122500 };
await deny("guest continues before 20 s", results({ resultsAt: ago(5) }), () => updateDoc(lobby("ann"), next));
await allow("guest continues after 20 s", results({ resultsAt: ago(25) }), () => updateDoc(lobby("ann"), next));
await deny("guest continues and skips a round", results({ resultsAt: ago(25) }), () => updateDoc(lobby("ann"), { ...next, round: 3 }));
await deny("guest continues and changes the places", results({ resultsAt: ago(25) }), () => updateDoc(lobby("ann"), { ...next, locs: [] }));
await deny("guest continues without clearing the results time", results({ resultsAt: ago(25) }), () => updateDoc(lobby("ann"), { ...next, resultsAt: ago(25) }));
await deny("guest continues when results have no time (older app)", results(), () => updateDoc(lobby("ann"), next));
await allow("guest finishes the last round after 20 s", results({ round: 3, resultsAt: ago(25) }), () => updateDoc(lobby("ann"), { status: "done" }));
await deny("guest finishes early (not the last round)", results({ round: 1, resultsAt: ago(25) }), () => updateDoc(lobby("ann"), { status: "done" }));
await deny("outsider continues after 20 s", results({ resultsAt: ago(25) }), () => updateDoc(lobby("cat"), next));
// --- host ---
await allow("host starts a game", base(), () => updateDoc(lobby("host"), { status: "playing", game: 1, round: 1, locs: LOCS, roundEnd: 1 }));
await allow("host moves on right away", results({ resultsAt: ago(1) }), () => updateDoc(lobby("host"), next));
await allow("host deletes the lobby", base(), () => deleteDoc(lobby("host")));
await deny("guest deletes the lobby", base(), () => deleteDoc(lobby("ann")));
await deny("guest changes the settings", base(), () => updateDoc(lobby("ann"), { rounds: 10 }));
await deny("guest makes themself host", base(), () => updateDoc(lobby("ann"), { host: "ann" }));
await deny("signed-out visitor reads a lobby", base(), () => getDoc(doc(env.unauthenticatedContext().firestore(), "lobbies/TEST")));
// --- guesses ---
await allow("player saves their own guess", playing, () => setDoc(doc(as("ann"), "lobbies/TEST/guesses/1_1_ann"), { uid: "ann", game: 1, r: 1, pts: 10 }));
await deny("player saves a guess for someone else", playing, () => setDoc(doc(as("ann"), "lobbies/TEST/guesses/1_1_bob"), { uid: "bob", game: 1, r: 1, pts: 5000 }));
await deny("outsider saves a guess", playing, () => setDoc(doc(as("cat"), "lobbies/TEST/guesses/1_1_cat"), { uid: "cat", game: 1, r: 1, pts: 10 }));
// --- chat ---
const msg = (extra = {}) => ({ uid: "ann", name: "Ann", text: "hi", lobby: 1, at: serverTimestamp(), ...extra });
const post = (uid, data) => () => setDoc(doc(as(uid), "lobbies/TEST/messages/m1"), data);
const readChat = (db) => getDocs(query(collection(db, "lobbies/TEST/messages"), orderBy("at"), limitToLast(100)));
await allow("player sends a message mid-round", playing, post("ann", msg()));
await allow("player sends a message while waiting", base(), post("ann", msg()));
await allow("player sends exactly 200 characters", playing, post("ann", msg({ text: "x".repeat(200) })));
await deny("player sends 201 characters", playing, post("ann", msg({ text: "x".repeat(201) })));
await deny("player sends an empty message", playing, post("ann", msg({ text: "" })));
await deny("player posts as someone else", playing, post("ann", msg({ uid: "bob", name: "Bob" })));
await deny("player uses another player's name", playing, post("ann", msg({ name: "Bob" })));
await deny("player fakes the time", playing, post("ann", msg({ at: ago(60) })));
await deny("player adds extra fields", playing, post("ann", msg({ admin: true })));
await deny("outsider sends a message", playing, post("cat", msg({ uid: "cat", name: "Cat" })));
await allow("player reads the chat", playing, () => readChat(as("ann")));
await deny("outsider reads the chat", playing, () => readChat(as("cat")));
await deny("signed-out visitor reads the chat", playing, () => readChat(env.unauthenticatedContext().firestore()));
await deny("player edits a message", playing, async () => { await post("ann", msg())(); await updateDoc(doc(as("ann"), "lobbies/TEST/messages/m1"), { text: "changed" }); });
await deny("chat can't be read once the lobby is closed", playing, async () => { await deleteDoc(lobby("host")); await readChat(as("ann")); });
// --- profiles ---
await allow("player updates their own profile", base(), () => updateDoc(doc(as("ann"), "users/ann"), { lastSeen: serverTimestamp() }));
await deny("player edits someone else's profile", base(), () => updateDoc(doc(as("bob"), "users/ann"), { name: "x" }));

await env.cleanup();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
