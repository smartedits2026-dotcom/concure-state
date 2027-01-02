// STATE CONQUEST - Online Multiplayer Territory Game Server
// Run: npm install && node server.js
// Deploy free on Render.com / Railway.app / Glitch.com

const express = require("express");
const http = require("http");
const crypto = require("crypto");
const { Server } = require("socket.io");

const app = express();
app.use(express.json({ limit: "256kb" }));
app.use((req, res, next) => {
  res.set("Access-Control-Allow-Origin", "*");
  res.set("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Admin-Token");
  res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

// ---- Firebase Admin (server-verified identity + server-written results) ----
// Optional: when FIREBASE_SERVICE_ACCOUNT is set (the service-account JSON as
// one env var, or base64 of it), the server verifies Firebase ID tokens and is
// the ONLY writer of users/{uid} stats and history. Without it the game still
// runs, but results are not recorded and the hardened database rules reject
// client-side stat writes.
const firebaseState = { admin: null, db: null, initError: null };
(function initFirebaseAdmin() {
  let raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) return;
  try {
    let cred;
    try { cred = JSON.parse(raw); }
    catch (e) { cred = JSON.parse(Buffer.from(String(raw).trim(), "base64").toString("utf8")); }   // base64-encoded JSON support
    if (typeof cred === "string") cred = JSON.parse(cred);
    if (!cred || cred.type !== "service_account") throw new Error("FIREBASE_SERVICE_ACCOUNT is not a service-account JSON");
    if (cred.private_key) cred.private_key = String(cred.private_key).replace(/\\n/g, "\n");
    const admin = require("firebase-admin");
    if (!admin.apps.length) admin.initializeApp({
      credential: admin.credential.cert(cred),
      databaseURL: process.env.FIREBASE_DATABASE_URL || "https://councure-the-state-default-rtdb.firebaseio.com"
    });
    firebaseState.admin = admin;
    firebaseState.db = admin.database();
  } catch (e) {
    firebaseState.initError = e.message;
    console.error("Firebase Admin disabled:", e.message);
  }
})();

// ---- Process safety nets ---------------------------------------------------
// Log with room/mode/socket context instead of silently crashing the whole
// server (and every in-memory match). Common throw points are wrapped at the
// source (game loop, socket handlers); this is the last-resort net.
function logServerError(context, err) {
  const room = context && context.roomId ? " room=" + context.roomId : "";
  const mode = context && context.gameMode ? " mode=" + context.gameMode : "";
  const socketId = context && context.socketId ? " socket=" + context.socketId : "";
  console.error("SERVER ERROR" + room + mode + socketId + ":", err && err.stack ? err.stack : err);
}
process.on("uncaughtException", (err) => {
  logServerError({ socketId: null, roomId: null, gameMode: null }, err);
  // A corrupt process can't be trusted to keep running matches. Stop accepting
  // new work so Render replaces the container. In-memory matches are lost on
  // restart - clients are told via the gameLost path and a "Return to menu" button.
  try { io.close(); } catch (_) {}
  process.exit(1);
});
process.on("unhandledRejection", (reason, promise) => {
  logServerError({ socketId: null, roomId: null, gameMode: null }, new Error(String(reason)));
});

// Run a socket handler body with a safety net: any throw is logged (room, mode,
// socket) and reported to the client as a clear error instead of crashing the
// whole server process.
function safeHandler(socket, handler) {
  return function (payload, ack) {
    try { handler.call(this, payload, ack); } catch (err) {
      const raw = payload && typeof payload === "object" ? payload : {};
      const game = rooms[raw.roomId];
      logServerError({ socketId: socket.id, roomId: raw.roomId, gameMode: game && game.gameMode }, err);
      try { socket.emit("error", { message: "The server hit an internal error handling your request. Try again, or return to the menu to start a new match." }); } catch (_) {}
    }
  };
}

const TICK_MS = 1000;          // game tick every 1 second (Rapid)
const GROWTH_PER_TICK = 1;      // troops gained per tick per territory
const MAX_TROOPS = 999;
const MAX_PLAYERS = 6;          // room capacity
const QUICK_MATCH_WAIT_MS = Number(process.env.QUICK_MATCH_WAIT_MS) > 0 ? Number(process.env.QUICK_MATCH_WAIT_MS) : 30000;   // after this long waiting, offer "keep waiting" or "add bots" (never auto-add bots)
const MASTERMIND_ROUND_MS = Number(process.env.MASTERMIND_ROUND_MS) > 0 ? Number(process.env.MASTERMIND_ROUND_MS) : 30000;   // planned-order round length (Mastermind: 30 s)
const SHADOW_ROUND_MS = Number(process.env.SHADOW_ROUND_MS) > 0 ? Number(process.env.SHADOW_ROUND_MS) : 40000;
const DIPLOMACY_ROUND_MS = Number(process.env.DIPLOMACY_ROUND_MS) > 0 ? Number(process.env.DIPLOMACY_ROUND_MS) : 60000;   // Diplomacy round length (60 s)
const TRADE_TTL_MS = 25000;

// How long a disconnected player's board is left intact before they are
// eliminated. Long enough for a phone to come back from background or a brief
// network blip, short enough to keep the match moving. Rejoining within this
// window cancels the timer and restores the player.
const DISCONNECT_GRACE_MS = Number(process.env.DISCONNECT_GRACE_MS) > 0 ? Number(process.env.DISCONNECT_GRACE_MS) : 120000;   // 2 minutes by default; env override exists for local tests

// Resolve which seat a socket is playing as. Normally this is the socket id,
// but after a cold reconnect (new socket, same player) the server binds the
// new socket to the original seat id so all rules, timers and personal events
// keep addressing the same player.
function pidOf(socket) {
  return (socket.data && socket.data.playerId) || socket.id;
}

// Drop every pending disconnect-elimination timer so a finished game can't
// resurrect/eliminate a player after it ended (and no timers leak).
function clearDisconnectTimers(game) {
  if (!game || !game.disconnectTimers) return;
  for (const id in game.disconnectTimers) clearTimeout(game.disconnectTimers[id]);
  game.disconnectTimers = {};
}

// Keep a finished room (and its result) for 2 minutes so a player who was
// offline can come back and see the outcome instead of "match lost".
const finishedRooms = {};
function archiveRoom(roomId) {
  const g = rooms[roomId];
  if (g) {
    if (g.endPayload) finishedRooms[roomId] = g.endPayload;
    g.phase = "over";
    if (g.interval) { clearInterval(g.interval); g.interval = null; }
    if (g.rulesTimer) { clearTimeout(g.rulesTimer); g.rulesTimer = null; }
    clearDisconnectTimers(g);
  }
  setTimeout(() => { delete rooms[roomId]; delete finishedRooms[roomId]; }, 120000);
}
// Single exit for every end-of-match path: freeze the game, emit the result
// once, and keep the payload for late resumes. Returns false if already over.
function endGameAndArchive(game, payload) {
  if (!game || game.phase === "over") return false;
  game.phase = "over";
  game.endPayload = payload;
  if (game.interval) { clearInterval(game.interval); game.interval = null; }
  if (game.rulesTimer) { clearTimeout(game.rulesTimer); game.rulesTimer = null; }
  clearDisconnectTimers(game);
  io.to(game.roomId).emit("gameOver", payload);
  archiveRoom(game.roomId);
  return true;
}

// ---- Troop travel time ----
// Attacks/reinforcements no longer resolve the instant you click. Troops
// spend real time "in flight" between territories, based on the distance
// between them on the map (x/y are 0-100 percentage coordinates). Lower
// TRAVEL_SPEED_PCT_PER_SEC = slower overall movement across the map.
const TRAVEL_SPEED_PCT_PER_SEC = 4;   // map-percent units covered per second
const MIN_TRAVEL_MS = 1500;           // even neighboring territories take at least this long

const BOT_NAMES = ["Bot Red", "Bot Blue", "Bot Green", "Bot Yellow", "Bot Purple", "Bot Orange"];
const PLAYER_COLORS = ["#e74c3c", "#3498db", "#2ecc71", "#f1c40f", "#9b59b6", "#e67e22"];

const PROTECTION_MS = 90000;   // Rapid opening rule: first 1:30 nobody (human or bot) may attack an owned enemy state; empty states can still be taken

const TEAM_SIZES = [2, 3];
const MAP_KEYS = ["classic", "desert", "arctic", "volcanic", "neon"];
const DIFFICULTIES = ["easy", "normal", "hard"];
const COUNTRY_COUNTS = [18, 24, 30, 36];

// Game modes are separate from the team format (ffa / teams). They unlock here
// one at a time as their rules engine is added, so a client can never start a
// mode the server does not yet implement.
const GAME_MODES = {
  rapid:      { name: "Rapid",      available: true },
  mastermind: { name: "Mastermind", available: true },
  shadow:     { name: "Shadow War", available: true },
  diplomacy:  { name: "Diplomacy",  available: true }
};

const rooms = {};          // roomId -> gameState
const customLobbies = {};  // code -> { code, hostId, settings, sockets: [socket,...] }
const quickQueues = {};    // key -> { key, settings, entries: [socket], timer }

// ---- Real-world map (full 36-country set; smaller sets are subsets) ----
// x/y are percentage positions (0-100) on an equirectangular world map image
// (0,0 = top-left / 180W,90N ... 100,100 = bottom-right / 180E,90S), so the
// client can plot each country in roughly its real location.
const ALL_COUNTRIES = [
  { name: "Canada",       x: 21, y: 19 },
  { name: "USA",          x: 23, y: 28 },
  { name: "Mexico",       x: 22, y: 37 },
  { name: "Colombia",     x: 29, y: 48 },
  { name: "Peru",         x: 29, y: 56 },
  { name: "Brazil",       x: 36, y: 56 },
  { name: "Argentina",    x: 32, y: 69 },
  { name: "UK",           x: 49, y: 20 },
  { name: "France",       x: 51, y: 24 },
  { name: "Germany",      x: 53, y: 22 },
  { name: "Spain",        x: 49, y: 28 },
  { name: "Italy",        x: 53, y: 26 },
  { name: "Poland",       x: 55, y: 21 },
  { name: "Russia",       x: 67, y: 16 },
  { name: "Turkey",       x: 60, y: 28 },
  { name: "Egypt",        x: 58, y: 36 },
  { name: "Libya",        x: 55, y: 35 },
  { name: "Algeria",      x: 51, y: 34 },
  { name: "Nigeria",      x: 52, y: 45 },
  { name: "Sudan",        x: 58, y: 42 },
  { name: "Ethiopia",     x: 61, y: 45 },
  { name: "Kenya",        x: 61, y: 49 },
  { name: "DR Congo",     x: 56, y: 52 },
  { name: "South Africa", x: 57, y: 66 },
  { name: "Saudi Arabia", x: 63, y: 37 },
  { name: "Iran",         x: 65, y: 32 },
  { name: "Pakistan",     x: 69, y: 33 },
  { name: "India",        x: 72, y: 38 },
  { name: "China",        x: 79, y: 31 },
  { name: "Mongolia",     x: 79, y: 24 },
  { name: "Kazakhstan",   x: 69, y: 23 },
  { name: "Japan",        x: 88, y: 30 },
  { name: "Indonesia",    x: 81, y: 51 },
  { name: "Australia",    x: 87, y: 64 },
  { name: "Greenland",    x: 34, y: 11 },
  { name: "New Zealand",  x: 94, y: 72 }
];

// Real land borders (plus a few short sea crossings, marked, to keep the
// whole map connected/playable - same simplification classic Risk-style
// games make for islands and narrow straits).
const ALL_BORDERS = [
  [0, 1], [1, 2], [2, 3], [3, 4], [3, 5], [4, 5], [5, 6],
  [7, 8], [8, 9], [8, 10], [8, 11], [9, 12], [12, 13], [9, 11],
  [10, 17], [11, 16],
  [14, 13], [14, 25],
  [15, 16], [15, 19], [16, 17], [17, 18], [18, 22],
  [19, 20], [19, 22], [20, 21], [21, 22], [22, 23],
  [15, 24], [24, 25], [25, 26], [26, 27], [27, 28],
  [28, 29], [28, 30], [29, 13], [30, 13], [28, 13],
  [31, 28], [31, 13], [27, 32], [32, 33],
  // 36-country additions: Greenland (land/sea link Canada + UK) and New Zealand
  [34, 0], [34, 7], [35, 33]
];

function makeAdjacency(borders, total) {
  const adj = {};
  for (let i = 0; i < total; i++) adj[i] = [];
  borders.forEach(([a, b]) => {
    adj[a].push(b);
    adj[b].push(a);
  });
  return adj;
}

// Country sets: every smaller set is a connected subset of the 36 countries,
// built by dropping the listed countries. Coordinates, borders and therefore
// neighbours stay real; only the set size changes.
const COUNTRY_SET_DROPS = {
  36: [],
  30: ["Peru", "Argentina", "Libya", "South Africa", "Mongolia", "New Zealand"],
  24: ["Peru", "Argentina", "Libya", "South Africa", "Mongolia", "New Zealand",
       "Ethiopia", "Kenya", "Pakistan", "Japan", "Indonesia", "Australia"],
  18: ["Peru", "Argentina", "Libya", "South Africa", "Mongolia", "New Zealand",
       "Ethiopia", "Kenya", "Pakistan", "Japan", "Indonesia", "Australia",
       "Spain", "Italy", "Algeria", "Nigeria", "DR Congo", "Kazakhstan"]
};

function buildCountrySet(count) {
  const dropped = new Set(COUNTRY_SET_DROPS[count]);
  const names = ALL_COUNTRIES.map((c) => c.name).filter((n) => !dropped.has(n));
  const idx = {};
  names.forEach((n, i) => { idx[n] = i; });
  const countries = names.map((n) => ALL_COUNTRIES.find((c) => c.name === n));
  const borders = [];
  ALL_BORDERS.forEach(([a, b]) => {
    const na = ALL_COUNTRIES[a].name, nb = ALL_COUNTRIES[b].name;
    if (Object.prototype.hasOwnProperty.call(idx, na) && Object.prototype.hasOwnProperty.call(idx, nb)) {
      borders.push([idx[na], idx[nb]]);
    }
  });
  return { count, countries, borders, adjacency: makeAdjacency(borders, countries.length) };
}

const COUNTRY_SETS = {};
COUNTRY_COUNTS.forEach((count) => { COUNTRY_SETS[count] = buildCountrySet(count); });

// Kept for any code that still refers to the full map.
const COUNTRIES = COUNTRY_SETS[36].countries;
const BORDERS = COUNTRY_SETS[36].borders;

// ---- Shared map geometry (v9) ------------------------------------------------
// The Voronoi diagram is built ONCE in a fixed 0-100 coordinate space (the same
// space as the country x/y percentages), never in screen pixels, so the server
// and the browser derive identical cells. For round modes two countries are
// neighbours when their cells share any border point - a full edge OR a single
// corner - and the old hand-written borders are kept on top of that (they carry
// the sea links for islands). Rapid keeps using the old adjacency untouched.
const VORONOI_BOUNDS = [0, 0, 100, 100];
let Delaunay = null;
let geometryError = null;
function voronoiCellPolygons(countries) {
  const d = Delaunay.from(countries.map((c) => [c.x, c.y]));
  const v = d.voronoi(VORONOI_BOUNDS);
  return countries.map((_, i) => v.cellPolygon(i));
}
// Two cells touch when their clipped polygons share at least one vertex: a
// shared edge contributes two shared vertices, a shared corner contributes one.
function touchingFromPolygons(polys) {
  const key = (p) => p[0].toFixed(4) + "," + p[1].toFixed(4);
  const sets = polys.map((poly) => new Set((poly || []).map(key)));
  const out = {};
  for (let i = 0; i < polys.length; i++) out[i] = [];
  for (let i = 0; i < polys.length; i++) {
    for (let j = i + 1; j < polys.length; j++) {
      let touch = false;
      for (const k of sets[i]) if (sets[j].has(k)) { touch = true; break; }
      if (touch) { out[i].push(j); out[j].push(i); }
    }
  }
  return out;
}
function mergeAdjacency(base, extra) {
  const out = {};
  for (const k of Object.keys(base)) out[k] = base[k].slice();
  for (const k of Object.keys(extra)) for (const n of extra[k]) if (!out[k].includes(n)) out[k].push(n);
  for (const k of Object.keys(out)) out[k].sort((a, b) => a - b);
  return out;
}
// d3-delaunay@6 is ESM-only while this server is CommonJS, hence import().
const geometryReady = (async () => {
  try {
    const mod = await import("d3-delaunay");
    Delaunay = mod.Delaunay;
  } catch (e) {
    geometryError = e;
    console.error("d3-delaunay could not be loaded; round modes fall back to the hand-written borders:", e && e.message);
    return;
  }
  for (const count of COUNTRY_COUNTS) {
    const set = COUNTRY_SETS[count];
    set.touching = touchingFromPolygons(voronoiCellPolygons(set.countries));
    set.roundAdjacency = mergeAdjacency(set.adjacency, set.touching);
  }
})();

// ---- Settings validation (server-authoritative: never trust the browser) ----
function validTotalsFor(format, teamSize) {
  if (format !== "teams") return [2, 3, 4, 5, 6];
  const maxTeams = Math.max(2, Math.floor(MAX_PLAYERS / teamSize));
  const totals = [];
  for (let t = 2; t <= maxTeams; t++) totals.push(t * teamSize);
  return totals;
}

function nearestValidTotal(format, teamSize, requested, minTotal) {
  const totals = validTotalsFor(format, teamSize).filter((n) => n >= (minTotal || 2));
  const list = totals.length ? totals : [2];
  requested = Math.round(Number(requested) || list[0]);
  return list.reduce((best, n) => (Math.abs(n - requested) < Math.abs(best - requested) ? n : best), list[0]);
}

function clampTeamSize(n) {
  n = Number(n);
  return TEAM_SIZES.includes(n) ? n : 2;
}

function modeAvailable(mode) {
  return Object.prototype.hasOwnProperty.call(GAME_MODES, mode) && GAME_MODES[mode].available;
}

// How many independent sides a setup produces: teams in Team Up, players in FFA.
function sidesCountFor(format, teamSize, players) {
  return format === "teams" ? Math.floor(players / Math.max(1, teamSize)) : players;
}
function validTotalsForMode(gameMode, format, teamSize) {
  const base = validTotalsFor(format, teamSize);
  // Diplomacy needs at least 3 sides: FFA 3-6 players; Team Up only 3 teams of 2.
  return gameMode === "diplomacy" ? base.filter((n) => sidesCountFor(format, teamSize, n) >= 3) : base;
}
function nearestOf(list, requested) {
  if (!list.length) return null;
  requested = Math.round(Number(requested) || list[0]);
  return list.reduce((best, n) => (Math.abs(n - requested) < Math.abs(best - requested) ? n : best), list[0]);
}

// Returns a complete, safe settings object or null when the raw request asks
// for a mode that is not available yet.
function sanitizeSettings(raw, opts) {
  raw = raw && typeof raw === "object" ? raw : {};
  opts = opts || {};
  if (raw.gameMode !== undefined && raw.gameMode !== null && !modeAvailable(raw.gameMode)) return null;
  const gameMode = modeAvailable(raw.gameMode) ? raw.gameMode : "rapid";
  let format = raw.format === "teams" || raw.mode === "teams" ? "teams" : "ffa";
  let teamSize = [2, 3].includes(Number(raw.teamSize)) ? Number(raw.teamSize) : 2;
  if (gameMode === "diplomacy" && format === "teams" && teamSize !== 2) teamSize = 2;   // only 2-per-team can give 3 sides
  const minPlayers = Math.max(2, Math.floor(Number(opts.minPlayers) || 2));
  const requestedPlayers = raw.players !== undefined ? raw.players : raw.maxPlayers;
  let players;
  if (gameMode === "diplomacy") {
    let totals = validTotalsForMode("diplomacy", format, teamSize);
    if (!totals.length) { format = "ffa"; teamSize = 2; totals = validTotalsForMode("diplomacy", format, teamSize); }
    const bigEnough = totals.filter((n) => n >= minPlayers);
    players = nearestOf(bigEnough.length ? bigEnough : totals, requestedPlayers);
  } else {
    players = nearestValidTotal(format, teamSize, requestedPlayers, minPlayers);
  }
  let countries = COUNTRY_COUNTS.includes(Number(raw.countries)) ? Number(raw.countries) : 24;
  if (countries === 18 && players > 4) countries = 24;
  const map = MAP_KEYS.includes(raw.map) ? raw.map : "classic";
  const difficulty = DIFFICULTIES.includes(raw.difficulty) ? raw.difficulty : "normal";
  let bots = Math.floor(Number(raw.bots));
  if (!Number.isFinite(bots)) bots = opts.defaultBots !== undefined ? opts.defaultBots : 1;
  bots = Math.max(0, Math.min(players - 1, bots));
  // Diplomacy: peace pacts are optional ("Optional 3-round peace pacts"); on by default.
  const pacts = !(raw.pacts === false || raw.pacts === 0 || raw.pacts === "0" || raw.pacts === "false" || raw.pacts === "off");
  return { gameMode, format, teamSize, players, countries, map, difficulty, bots, pacts };
}

function cleanName(name) {
  const s = String(name === undefined || name === null ? "" : name)
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 20);
  return s || "Player";
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
  }
  return arr;
}

// ---- Fair, evenly spaced starting positions ----
function graphDistances(adjacency, n) {
  const dist = Array.from({ length: n }, () => new Array(n).fill(99));
  for (let s = 0; s < n; s++) {
    dist[s][s] = 0;
    const q = [s];
    for (let h = 0; h < q.length; h++) {
      const u = q[h];
      for (const v of adjacency[u]) if (dist[s][v] === 99) { dist[s][v] = dist[s][u] + 1; q.push(v); }
    }
  }
  return dist;
}

// Picks one group of states per side (groups = side sizes in players).
// Maximise distance between different sides, then total spread, then similar
// neighbour counts; never place two sides adjacent if avoidable. Teammates
// start near each other. Player-order independent (sides are shuffled).
function pickSpawnGroups(countries, adjacency, groups) {
  const n = countries.length, S = groups.length;
  const dist = graphDistances(adjacency, n);
  const deg = countries.map((_, i) => adjacency[i].length);
  const avgDeg = deg.reduce((a, b) => a + b, 0) / n;
  const trials = n >= 30 ? 900 : 1200;
  let best = null, bestScore = -Infinity;
  for (let t = 0; t < trials; t++) {
    const seeds = [Math.floor(Math.random() * n)];
    while (seeds.length < S) {
      let pick = -1, pickVal = -Infinity;
      for (let c = 0; c < n; c++) {
        if (seeds.includes(c)) continue;
        let md = Infinity;
        for (const s of seeds) md = Math.min(md, dist[c][s]);
        const val = md + Math.random() * 0.9;
        if (val > pickVal) { pickVal = val; pick = c; }
      }
      if (pick < 0) break;
      seeds.push(pick);
    }
    if (seeds.length < S) continue;
    const used = new Set(seeds);
    const sideStates = seeds.map((s) => [s]);
    const maxSize = Math.max(...groups);
    for (let k = 1; k < maxSize; k++) {
      for (let g = 0; g < S; g++) {
        if (groups[g] <= sideStates[g].length) continue;
        let pick = -1, pickVal = Infinity;
        for (let c = 0; c < n; c++) {
          if (used.has(c)) continue;
          let md = Infinity;
          for (const s of sideStates[g]) md = Math.min(md, dist[c][s]);
          let other = Infinity;
          for (let h = 0; h < S; h++) {
            if (h === g) continue;
            for (const s of sideStates[h]) other = Math.min(other, dist[c][s]);
          }
          const val = md * 1.5 - Math.min(other, 4) * 6 + Math.random() * 0.4;
          if (val < pickVal) { pickVal = val; pick = c; }
        }
        if (pick >= 0) { used.add(pick); sideStates[g].push(pick); }
      }
    }
    let minD = 99, sumD = 0, pairs = 0;
    for (let a = 0; a < S; a++) for (let b = a + 1; b < S; b++) {
      for (const x of sideStates[a]) for (const y of sideStates[b]) {
        const d = dist[x][y]; if (d < minD) minD = d; sumD += d; pairs++;
      }
    }
    let degPen = 0;
    for (const side of sideStates) for (const c of side) degPen += Math.abs(deg[c] - avgDeg);
    const score = minD * 1000 + (pairs ? sumD / pairs : 0) * 12 - degPen * 1.5 + Math.random() * 0.001;
    if (score > bestScore) { bestScore = score; best = sideStates; }
  }
  return best || groups.map((_, g) => [g % n]);
}

// Shadow War spawns: one well-separated seed per player (teammates near each
// other, like every other mode), then one neighbouring state for each player.
// Returns [side][player] -> [seed, neighbour].
function pickShadowSpawns(set, sides) {
  const adj = set.adjacency;
  const seeds = pickSpawnGroups(set.countries, adj, sides.map((s) => s.length));
  const used = new Set(seeds.flat());
  const result = sides.map((side, gi) => side.map((_, mi) => [seeds[gi][mi]]));
  const order = [];
  sides.forEach((side, gi) => side.forEach((_, mi) => order.push({ gi, mi, seed: seeds[gi][mi] })));
  const freeCount = (s) => (adj[s] || []).filter((c) => !used.has(c)).length;
  order.sort((p, q) => (freeCount(p.seed) - freeCount(q.seed)) || (p.seed - q.seed));
  const allSeeds = seeds.flat();
  for (const pl of order) {
    const free = (adj[pl.seed] || []).filter((c) => !used.has(c));
    if (!free.length) continue;
    const others = allSeeds.filter((x) => x !== pl.seed);
    let best = free[0], bestScore = -Infinity;
    for (const c of free) {
      const crowd = (adj[c] || []).filter((x) => used.has(x)).length;
      let far = 60;
      for (const x of others) {
        far = Math.min(far, Math.abs(set.countries[c].x - set.countries[x].x) + Math.abs(set.countries[c].y - set.countries[x].y));
      }
      const sc = -crowd * 10 + Math.min(far, 60) * 0.1 - c * 0.001;
      if (sc > bestScore) { bestScore = sc; best = c; }
    }
    used.add(best);
    result[pl.gi][pl.mi].push(best);
  }
  // Rare fallback: a seed whose neighbours were all taken by other seeds gets a
  // fresh unused adjacent pair (only possible on very dense maps / many players).
  order.forEach((pl) => {
    const pair = result[pl.gi][pl.mi];
    if (pair.length > 1) return;
    for (let u = 0; u < set.countries.length; u++) {
      if (used.has(u)) continue;
      const v = (adj[u] || []).find((c) => !used.has(c) && c !== u);
      if (v === undefined) continue;
      used.delete(pl.seed); used.add(u); used.add(v);
      result[pl.gi][pl.mi] = [u, v];
      return;
    }
  });
  return result;
}

function createGame(roomId, humanSockets, settings, botCount) {
  const format = settings.format, teamSize = settings.teamSize;
  const set = COUNTRY_SETS[settings.countries] || COUNTRY_SETS[24];
  const total = set.countries.length;
  const owners = {}, troops = {};
  const rapid = settings.gameMode === "rapid";
  for (let i = 0; i < total; i++) {
    owners[i] = null;
    troops[i] = rapid ? Math.floor(Math.random() * 91) + 30 : 2;
  }

  // humans first (join order), then the requested number of bots (max 5)
  const players = {};
  const humanIds = [];
  humanSockets.forEach((s, i) => {
    humanIds.push(s.id);
    const uid = s.data && typeof s.data.uid === "string" ? s.data.uid : (typeof s.uid === "string" ? s.uid : null);
    players[s.id] = { id: s.id, name: cleanName(s.displayName || `Player ${i + 1}`), isBot: false, alive: true, uid, sid: s.id };
  });
  botCount = Math.max(0, Math.min(MAX_PLAYERS - humanIds.length, Math.floor(Number(botCount) || 0)));
  const botIds = [];
  for (let i = 0; i < botCount; i++) {
    const botId = `bot-${roomId}-${i}`;
    botIds.push(botId);
    players[botId] = { id: botId, name: BOT_NAMES[i % BOT_NAMES.length], isBot: true, alive: true };
  }
  const ids = humanIds.concat(botIds);

  // sides: FFA = every player alone; teams = join-order teams of teamSize
  const sides = [];
  if (format === "teams") {
    for (let i = 0; i < ids.length; i += teamSize) sides.push(ids.slice(i, i + teamSize));
  } else {
    ids.forEach((id) => sides.push([id]));
  }
  // Shuffle side order + teammates so the same seat never systematically gets
  // the "best" spot; teammates always start close to each other.
  shuffle(sides);
  sides.forEach((side) => shuffle(side));
  sides.forEach((side, teamIdx) => {
    side.forEach((pid) => {
      players[pid].team = teamIdx;
      players[pid].color = PLAYER_COLORS[teamIdx % PLAYER_COLORS.length];
    });
  });
  // Shadow War: every player gets a pair of adjacent home states (one becomes
  // their secret capital). Other modes: one state per player.
  const perPlayer = settings.gameMode === "shadow" ? PLANNED_MODES.shadow.startingStates : 1;
  if (perPlayer > 1) {
    // [side][player] -> [seed, adjacent second state]
    const pairs = pickShadowSpawns(set, sides);
    sides.forEach((side, gi) => side.forEach((pid, mi) => {
      pairs[gi][mi].forEach((cid) => { owners[cid] = pid; troops[cid] = 10; });
    }));
  } else {
    const spawns = pickSpawnGroups(set.countries, set.adjacency, sides.map((s) => s.length));
    sides.forEach((side, gi) => side.forEach((pid, mi) => {
      const cid = spawns[gi][mi];
      owners[cid] = pid;
      troops[cid] = 10;
    }));
  }

  const game = {
    roomId,
    gameMode: settings.gameMode,
    settings: Object.assign({}, settings),
    solo: !!settings.solo,           // true only for Solo vs bots (mode label "Solo" in history)
    countries: set.countries,
    // Round modes: Voronoi-touching neighbours + old borders (sea links).
    // Rapid: the original hand-written adjacency, exactly as before.
    adjacency: (settings.gameMode !== "rapid" && set.roundAdjacency) ? set.roundAdjacency : set.adjacency,
    owners,
    troops,
    players,
    mode: format,
    teamSize,
    difficulty: settings.difficulty,
    startedAt: Date.now(),
    botMem: {},
    interval: null,
    pendingMoves: [],  // troops currently in transit: {fromId, toId, sendAmount, attackerOwner, arrivalAt}
    tradeOffers: {},   // offerId -> { offerId, from, to, give, get, ts } (pending state-trade offers)
    chat: [],          // recent chat messages (server relay; filtered per audience)
    chatNextId: 0,
    phase: "rules",
    rulesReady: new Set(),
    rulesTimer: null,
    stats: {},             // per-player captures / conquered / claimed / peak / captured list (server-tracked)
    recorded: {},          // human player ids whose result was already written to Firebase
    disconnectTimers: {}   // socketId -> timeout id that eliminates a player who stayed gone past DISCONNECT_GRACE_MS
  };
  if (isPlannedMode(settings.gameMode)) initPlannedGame(game);
  initGameStats(game);
  rooms[roomId] = game;
  return game;
}

function serializeState(game) {
  const out = {
    countries: game.countries,
    adjacency: game.adjacency,
    owners: game.owners,
    troops: game.troops,
    players: game.players,
    mode: game.mode,
    teamSize: game.teamSize,
    gameMode: game.gameMode,
    countryCount: game.settings ? game.settings.countries : game.countries.length,
    settings: game.settings || null,
    serverNow: Date.now()
  };
  if (game.planned) out.planned = plannedPublicView(game);
  return out;
}

// ---- Server-side per-player match stats (used for server-written history) ----
function countStatesOf(game, pid) {
  let n = 0;
  for (const k in game.owners) if (game.owners[k] === pid) n++;
  return n;
}
function initGameStats(game) {
  game.stats = {};
  for (const pid in game.players) {
    game.stats[pid] = { captures: 0, conquered: 0, claimed: 0, peak: countStatesOf(game, pid), list: [] };
  }
}
// Single place where ownership changes: keeps owners and per-player stats in sync.
function setOwner(game, tId, nextOwner) {
  if (!game || !game.owners) return null;
  const prev = game.owners[tId] || null;
  const next = nextOwner || null;
  if (prev === next) return prev;
  game.owners[tId] = next;
  if (next && game.stats && game.stats[next]) {
    const s = game.stats[next];
    s.captures++;
    if (prev) s.conquered++; else s.claimed++;
    if (s.list.length < 60) {
      const c = game.countries && game.countries[tId];
      const prevPl = prev && game.players && game.players[prev];
      s.list.push({ n: c && c.name ? String(c.name) : String(tId), f: prevPl ? String(prevPl.name || "") : "" });
    }
    s.peak = Math.max(s.peak || 0, countStatesOf(game, next));
  }
  return prev;
}

// Verify a Firebase ID token (called on the socket "auth" event). Returns the
// decoded token or null; never throws.
//
// With FIREBASE_SERVICE_ACCOUNT the Admin SDK does the work. Free hosts often
// cannot set that secret, so when it is absent we verify the same RS256
// signature/issuer/audience/expiry checks with Google's published public keys
// and the Firebase project id from the web config. This keeps resume working
// (and lets the app re-bind its seat) without any server secret; it does not
// give the server database access.
const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || "councure-the-state";
const FIREBASE_PUBLIC_KEYS_URL = "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";
const firebaseTokenKeys = { keys: null, fetchedAt: 0, loading: null };

function base64UrlToBuffer(value) {
  return Buffer.from(String(value).replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

async function getFirebasePublicKeys() {
  const now = Date.now();
  if (firebaseTokenKeys.keys && now - firebaseTokenKeys.fetchedAt < 60 * 60 * 1000) return firebaseTokenKeys.keys;
  if (firebaseTokenKeys.loading) return firebaseTokenKeys.loading;
  firebaseTokenKeys.loading = (async () => {
    const res = await fetch(FIREBASE_PUBLIC_KEYS_URL);
    if (!res.ok) throw new Error("Firebase public keys HTTP " + res.status);
    const keys = await res.json();
    if (!keys || typeof keys !== "object") throw new Error("Firebase public keys response invalid");
    firebaseTokenKeys.keys = keys;
    firebaseTokenKeys.fetchedAt = Date.now();
    return keys;
  })().finally(() => { firebaseTokenKeys.loading = null; });
  return firebaseTokenKeys.loading;
}

async function verifyFirebaseTokenWithPublicKeys(idToken) {
  if (typeof idToken !== "string" || !idToken) return null;
  const parts = idToken.split(".");
  if (parts.length !== 3) return null;
  let header, payload;
  try {
    header = JSON.parse(base64UrlToBuffer(parts[0]).toString("utf8"));
    payload = JSON.parse(base64UrlToBuffer(parts[1]).toString("utf8"));
  } catch (e) { return null; }
  if (!header || header.alg !== "RS256" || !header.kid) return null;
  if (payload.iss !== "https://securetoken.google.com/" + FIREBASE_PROJECT_ID) return null;
  if (payload.aud !== FIREBASE_PROJECT_ID) return null;
  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || payload.exp <= now) return null;
  if (typeof payload.nbf === "number" && payload.nbf > now + 60) return null;
  // Some Firebase ID tokens carry the id in user_id/sub rather than uid.
  const tokenUid = payload.uid || payload.user_id || payload.sub;
  if (typeof tokenUid !== "string" || !tokenUid) return null;
  if (payload.sub && payload.uid && payload.sub !== payload.uid) return null;
  if (!payload.uid) payload.uid = tokenUid;
  let keys;
  try { keys = await getFirebasePublicKeys(); } catch (e) { return null; }
  const cert = keys[header.kid];
  if (typeof cert !== "string" || !cert) return null;
  try {
    const publicKey = new crypto.X509Certificate(cert).publicKey;
    const signed = Buffer.from(parts[0] + "." + parts[1], "utf8");
    const signature = Buffer.from(parts[2], "base64");
    if (!crypto.verify("RSA-SHA256", signed, publicKey, signature)) return null;
    return payload;
  } catch (e) { return null; }
}

async function verifyFirebaseToken(idToken) {
  if (typeof idToken !== "string" || !idToken) return null;
  if (firebaseState.admin) {
    try { return await firebaseState.admin.auth().verifyIdToken(idToken); } catch (e) { return null; }
  }
  return verifyFirebaseTokenWithPublicKeys(idToken);
}

// ---------------------------------------------------------------------------
// Rewards, shop, daily missions and history ledger.
// All writes below happen in Firebase Admin transactions, so a client can never
// grant itself coins/XP/trophies/items or write a match result twice.
// ---------------------------------------------------------------------------
const REWARDS = {
  onlineWin:   { coins: 100, xp: 100, trophies: 25 },
  onlineLoss:  { coins: 25,  xp: 40,  trophies: -10 },
  soloWin:     { coins: 30,  xp: 30,  trophies: 0 },
  soloLoss:    { coins: 8,   xp: 12,  trophies: 0 },
  daily:       50,
  mission:     60
};
const MIN_REWARD_SECONDS = 120;   // first 2 minutes of a match earn nothing
const FLAG_COLORS = ["red", "blue", "green", "yellow", "purple", "white"];
const SHIELD_ITEM = "shield";
const CLOCK_STYLE = "style:classic";

const ITEMS = {
  "flag:red":     { id: "flag:red",     name: "Red flag",     category: "Flag colours", price: 0,   free: true,  desc: "Your current flag style." },
  "flag:blue":    { id: "flag:blue",    name: "Blue flag",    category: "Flag colours", price: 0,   free: true,  desc: "A free flag colour." },
  "flag:green":   { id: "flag:green",   name: "Green flag",   category: "Flag colours", price: 0,   free: true,  desc: "A free flag colour." },
  "flag:yellow":  { id: "flag:yellow",  name: "Yellow flag",  category: "Flag colours", price: 0,   free: true,  desc: "A free flag colour." },
  "flag:purple":  { id: "flag:purple",  name: "Purple flag",  category: "Flag colours", price: 0,   free: true,  desc: "A free flag colour." },
  "flag:white":   { id: "flag:white",   name: "White flag",   category: "Flag colours", price: 0,   free: true,  desc: "A free flag colour." },
  "shield":       { id: "shield",       name: "Shield",       category: "Display items", price: 0, free: true, desc: "Free display shield." },
  "trophy":       { id: "trophy",       name: "Trophy badge", category: "Display items", price: 0,   free: true,  desc: "Unlocks at 25 real-player wins." },
  "crown":        { id: "crown",        name: "Crown",        category: "Display items", price: 1500, free: false, desc: "A 1,500-coin crown." },
  "castle":       { id: "castle",       name: "Castle",       category: "Display items", price: 0,   free: true,  desc: "Unlocks at level 10." },
  "cap:1":        { id: "cap:1",        name: "Capital icon I", category: "Capital icons", price: 500,  free: false, desc: "500-coin capital icon." },
  "cap:2":        { id: "cap:2",        name: "Capital icon II", category: "Capital icons", price: 900, free: false, desc: "900-coin capital icon." },
  "cap:3":        { id: "cap:3",        name: "Capital icon III", category: "Capital icons", price: 1500, free: false, desc: "1,500-coin capital icon." },
  "arrow:1":      { id: "arrow:1",      name: "Attack arrow I", category: "Attack arrows", price: 500,  free: false, desc: "500-coin attack arrow." },
  "arrow:2":      { id: "arrow:2",      name: "Attack arrow II", category: "Attack arrows", price: 900, free: false, desc: "900-coin attack arrow." },
  "arrow:3":      { id: "arrow:3",      name: "Attack arrow III", category: "Attack arrows", price: 1500, free: false, desc: "1,500-coin attack arrow." }
};

function todayKey() {
  return new Date().toISOString().slice(0, 10);
}
function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : (fallback === undefined ? 0 : fallback);
}
function clampInt(v, min, max, fallback) {
  const n = Math.round(num(v, fallback));
  return Math.max(min, Math.min(max, n));
}
function defaultMissions() {
  return [
    { id: "capture10", title: "Capture 10 states", target: 10, progress: 0, reward: REWARDS.mission, claimed: false },
    { id: "play3",     title: "Play 3 matches",    target: 3,  progress: 0, reward: REWARDS.mission, claimed: false },
    { id: "winOnline", title: "Win 1 online match", target: 1, progress: 0, reward: REWARDS.mission, claimed: false }
  ];
}
function defaultProfile(uid) {
  const now = Date.now();
  const d = {
    displayName: "Player",
    coins: 100,
    xp: 0,
    level: 1,
    trophies: 500,
    items: [CLOCK_STYLE, SHIELD_ITEM, "flag:red"],
    purchases: {},
    historyByMatch: {},
    history: [],
    matchLedger: {},
    lastMatchIds: {},
    gamesPlayed: 0,
    wins: 0,
    captures: 0,
    conquered: 0,
    realWins: 0,
    missionsDay: todayKey(),
    missions: defaultMissions(),
    dailyDay: todayKey(),
    dailyClaimed: false,
    selectedFlag: "flag:red",
    selectedShield: true,
    selectedCapital: "cap:1",
    selectedArrow: "arrow:1",
    selectedItem: "flag",
    lastLevelUps: 0,
    lastLevelUpCoins: 0,
    lastLevelUpAt: 0,
    createdAt: now,
    updatedAt: now
  };
  if (uid) d.uid = uid;
  return d;
}
function normalizeProfile(cur, uid) {
  const d = (cur && typeof cur === "object") ? cur : {};
  const out = Object.assign(defaultProfile(), d);
  if (uid) out.uid = uid;
  out.coins = Math.max(0, Math.floor(num(out.coins, 0)));
  out.xp = Math.max(0, Math.floor(num(out.xp, 0)));
  out.level = clampInt(out.level, 1, 10000, 1);
  out.trophies = Math.max(0, Math.floor(num(out.trophies, 500)));
  out.gamesPlayed = Math.max(0, Math.floor(num(out.gamesPlayed, 0)));
  out.wins = Math.max(0, Math.floor(num(out.wins, 0)));
  out.captures = Math.max(0, Math.floor(num(out.captures, 0)));
  out.conquered = Math.max(0, Math.floor(num(out.conquered, 0)));
  out.realWins = Math.max(0, Math.floor(num(out.realWins, 0)));
  if (!Array.isArray(out.items)) out.items = defaultProfile().items;
  const seen = new Set();
  out.items = out.items.filter((id) => { if (typeof id !== "string" || seen.has(id)) return false; seen.add(id); return true; });
  for (const id of [CLOCK_STYLE, SHIELD_ITEM, "flag:red"]) if (!out.items.includes(id)) out.items.push(id);
  for (const c of FLAG_COLORS) if (!out.items.includes("flag:" + c)) out.items.push("flag:" + c);
  if (!out.purchases || typeof out.purchases !== "object" || Array.isArray(out.purchases)) out.purchases = {};
  if (!out.historyByMatch || typeof out.historyByMatch !== "object" || Array.isArray(out.historyByMatch)) out.historyByMatch = {};
  if (!out.matchLedger || typeof out.matchLedger !== "object" || Array.isArray(out.matchLedger)) out.matchLedger = {};
  if (!out.lastMatchIds || typeof out.lastMatchIds !== "object" || Array.isArray(out.lastMatchIds)) out.lastMatchIds = {};
  if (!Array.isArray(out.history)) out.history = [];
  if (!out.selectedFlag || !out.items.includes(out.selectedFlag)) out.selectedFlag = out.items.includes("flag:red") ? "flag:red" : out.items[0];
  if (!out.flagsV2) {
    var keepFlag = (typeof out.selectedFlag === "string" && /^flag:[a-z0-9]+$/.test(out.selectedFlag)) ? out.selectedFlag : "flag:red";
    out.items = out.items.filter((id) => id.indexOf("flag:") !== 0 || id === keepFlag);
    if (!out.items.includes(keepFlag)) out.items.push(keepFlag);
    out.selectedFlag = keepFlag;
    out.flagsV2 = true;
  }
  if (typeof out.selectedShield !== "boolean") out.selectedShield = out.items.includes(SHIELD_ITEM);
  if (!out.selectedCapital || !out.items.includes(out.selectedCapital)) out.selectedCapital = out.items.includes("cap:1") ? "cap:1" : null;
  if (!out.selectedArrow || !out.items.includes(out.selectedArrow)) out.selectedArrow = out.items.includes("arrow:1") ? "arrow:1" : null;
  var selectedItem = String(out.selectedItem || "flag").toLowerCase();
  if (selectedItem === "shield") { if (!itemOwned(out, "shield")) selectedItem = "flag"; }
  else if (selectedItem === "trophy") { if (!itemOwned(out, "trophy") && num(out.realWins, 0) < 25) selectedItem = "flag"; }
  else if (selectedItem === "castle") { if (!itemOwned(out, "castle") && num(out.level, 0) < 10) selectedItem = "flag"; }
  else if (selectedItem === "crown") { if (!itemOwned(out, "crown")) selectedItem = "flag"; }
  else if (selectedItem !== "flag") selectedItem = "flag";
  out.selectedItem = selectedItem;
  out.lastLevelUps = Math.max(0, Math.floor(num(out.lastLevelUps, 0)));
  out.lastLevelUpCoins = Math.max(0, Math.floor(num(out.lastLevelUpCoins, 0)));
  out.lastLevelUpAt = Math.max(0, Math.floor(num(out.lastLevelUpAt, 0)));
  const day = todayKey();
  if (out.missionsDay !== day) { out.missionsDay = day; out.missions = defaultMissions(); }
  if (!Array.isArray(out.missions)) out.missions = defaultMissions();
  if (out.dailyDay !== day) { out.dailyDay = day; out.dailyClaimed = false; }
  out.updatedAt = Date.now();
  return out;
}
function addXpAndLevel(d, gain) {
  let remaining = Math.max(0, Math.floor(num(gain, 0)));
  let levelCoins = 0;
  const startLevel = d.level;
  while (remaining > 0) {
    const need = d.level * 100 - d.xp;
    if (remaining < need) { d.xp += remaining; remaining = 0; break; }
    d.xp = 0;
    d.level += 1;
    const coin = d.level * 10;
    d.coins += coin;
    levelCoins += coin;
    remaining -= need;
  }
  // If the profile was already at/over a threshold, catch it up before adding.
  while (d.level > startLevel && d.xp >= d.level * 100) {
    d.xp -= d.level * 100;
    d.level += 1;
    const coin = d.level * 10;
    d.coins += coin;
    levelCoins += coin;
  }
  return { levelCoins, levelsUp: d.level - startLevel };
}
function trophyTier(trophies) {
  if (trophies >= 2000) return "Diamond";
  if (trophies >= 1400) return "Platinum";
  if (trophies >= 1000) return "Gold";
  if (trophies >= 500) return "Silver";
  return "Bronze";
}
function itemOwned(d, id) { return Array.isArray(d.items) && d.items.includes(id); }
function itemRequirementError(item, d) {
  if (!item) return "Unknown item.";
  if (item.id === "trophy" && num(d.realWins, 0) < 25) return "Trophy badge unlocks at 25 real-player wins.";
  if (item.id === "castle" && d.level < 10) return "Castle unlocks at level 10.";
  return "";
}
function publicProfile(d) {
  const nextThreshold = d.level * 100;
  const tier = trophyTier(d.trophies);
  return {
    uid: d.uid || null,
    displayName: d.displayName || "Player",
    coins: d.coins,
    xp: d.xp,
    level: d.level,
    nextLevelXp: Math.max(0, nextThreshold - d.xp),
    trophies: d.trophies,
    trophyTier: tier,
    trophiesToNextTier: Math.max(0, ({ Bronze: 500, Silver: 1000, Gold: 1400, Platinum: 2000, Diamond: 2000 }[tier] || 500) - d.trophies),
    gamesPlayed: d.gamesPlayed,
    wins: d.wins,
    captures: d.captures,
    conquered: d.conquered,
    realWins: d.realWins,
    items: d.items,
    catalog: ITEMS,
    display: {
      flag: d.selectedFlag || null,
      shield: !!d.selectedShield,
      capital: d.selectedCapital || null,
      arrow: d.selectedArrow || null,
      item: d.selectedItem || "flag"
    },
    selectedItem: d.selectedItem || "flag",
    history: Object.values(d.historyByMatch && typeof d.historyByMatch === "object" ? d.historyByMatch : {})
      .concat(Array.isArray(d.history) ? d.history : [])
      .filter((e) => e && e.matchId)
      .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))
      .slice(0, 100),
    lastLevelUps: d.lastLevelUps,
    lastLevelUpCoins: d.lastLevelUpCoins,
    lastLevelUpAt: d.lastLevelUpAt,
    daily: {
      date: d.dailyDay,
      claimed: !!d.dailyClaimed,
      amount: REWARDS.daily,
      nextResetInMs: Math.max(0, new Date(todayKey() + "T00:00:00.000Z").getTime() + 86400000 - Date.now())
    },
    missions: (d.missions || []).map((m) => ({ ...m, claimable: !m.claimed && m.progress >= m.target })),
    updatedAt: d.updatedAt
  };
}
function rewardFor(game, h, didWin, isDraw, only, seconds) {
  const solo = !!game.solo;
  const humans = Object.values(game.players || {}).filter((p) => !p.isBot && p.uid);
  const realOnline = !solo && humans.length >= 2;
  const eligible = seconds >= MIN_REWARD_SECONDS;
  let coins = 0, xp = 0, trophies = 0;
  if (eligible) {
    if (solo) {
      coins = didWin ? REWARDS.soloWin.coins : REWARDS.soloLoss.coins;
      xp = didWin ? REWARDS.soloWin.xp : REWARDS.soloLoss.xp;
    } else {
      coins = didWin ? REWARDS.onlineWin.coins : REWARDS.onlineLoss.coins;
      xp = didWin ? REWARDS.onlineWin.xp : REWARDS.onlineLoss.xp;
      if (realOnline) trophies = didWin ? REWARDS.onlineWin.trophies : (isDraw ? 0 : REWARDS.onlineLoss.trophies);
    }
  }
  return { coins, xp, trophies, eligible, realOnline, seconds };
}
function updateMissions(d, entry, didWin, isDraw, only, seconds) {
  if (d.missionsDay !== todayKey()) { d.missionsDay = todayKey(); d.missions = defaultMissions(); }
  const missions = Array.isArray(d.missions) ? d.missions : defaultMissions();
  for (const m of missions) {
    if (m.claimed) continue;
    if (m.id === "capture10") m.progress = clampInt((num(m.progress, 0) + (entry.captures || 0)), 0, m.target);
    else if (m.id === "play3") m.progress = clampInt((num(m.progress, 0) + 1), 0, m.target);
    else if (m.id === "winOnline") {
      const humans = Object.entries(entry._gamePlayers || {}).filter(([pid, p]) => !p.isBot && p.uid).length;
      if (!entry._solo && humans >= 2 && didWin && !only && seconds >= MIN_REWARD_SECONDS) {
        m.progress = clampInt((num(m.progress, 0) + 1), 0, m.target);
      }
    }
  }
  d.missions = missions;
}

// Write one finished match for every eligible human player (server-authoritative).
// outcome: { winners: [socketIds], draw: boolean, reason, only: [socketIds]? }
// `only` records just those players (used when a player surrenders mid-match).
async function recordGameResults(game, outcome) {
  const db = firebaseState.db;
  if (!db || !game || !game.players) return 0;
  if (!game.recorded) game.recorded = {};
  const winners = new Set((outcome && outcome.winners) || []);
  const isDraw = !!(outcome && outcome.draw);
  const only = outcome && Array.isArray(outcome.only) ? new Set(outcome.only) : null;
  const humans = Object.values(game.players).filter((p) => !p.isBot && p.uid && (!only || only.has(p.id)) && !game.recorded[p.id]);
  let written = 0;
  for (const h of humans) {
    game.recorded[h.id] = true;   // mark first: a disconnect/tick race can never write twice
    const s = (game.stats && game.stats[h.id]) || { captures: 0, conquered: 0, claimed: 0, peak: 0, list: [] };
    const didWin = !only && !isDraw && winners.has(h.id);
    const result = isDraw ? "draw" : didWin ? "win" : "loss";
    const matchId = String(game.roomId) + ":" + h.uid;
    const seconds = Math.max(0, Math.round((Date.now() - (game.startedAt || Date.now())) / 1000));
    const rewards = rewardFor(game, h, didWin, isDraw, !!only, seconds);
    const entry = {
      matchId, result, timestamp: Date.now(),
      map: (game.settings && game.settings.map) || "classic",
      mode: game.solo ? "Solo" : (game.mode === "teams" ? "Team" : "Online"),
      gameMode: game.gameMode || "rapid",
      countries: game.countries ? game.countries.length : ((game.settings && game.settings.countries) || 0),
      players: Object.keys(game.players).length,
      seconds,
      captures: s.captures || 0, conquered: s.conquered || 0, claimed: s.claimed || 0, peak: s.peak || 0,
      captured: Array.isArray(s.list) ? s.list.slice(0, 60) : [],
      rewards: { coins: rewards.coins, xp: rewards.xp, trophies: rewards.trophies, eligible: rewards.eligible },
      winner: didWin,
      leftEarly: !!only
    };
    try {
      const ref = db.ref("users/" + h.uid);
      let already = false;
      await ref.transaction((cur) => {
        const d = normalizeProfile(cur, h.uid);
        const ledger = d.matchLedger || {};
        if (ledger[matchId]) { already = true; return d; }
        ledger[matchId] = Date.now();
        d.matchLedger = ledger;
        d.historyByMatch = d.historyByMatch || {};
        d.historyByMatch[matchId] = entry;
        d.displayName = d.displayName || h.name;
        d.gamesPlayed = (num(d.gamesPlayed, 0) + 1);
        if (result === "win") d.wins = (num(d.wins, 0) + 1);
        else if (d.wins === undefined) d.wins = 0;
        d.captures = (num(d.captures, 0) + (s.captures || 0));
        d.conquered = (num(d.conquered, 0) + (s.conquered || 0));
        if (rewards.eligible) {
          d.coins = Math.max(0, num(d.coins, 0) + rewards.coins);
          d.trophies = Math.max(500, num(d.trophies, 500) + rewards.trophies);
        }
        const xpResult = addXpAndLevel(d, rewards.xp);
        entry.rewards.levelCoins = xpResult.levelCoins;
        entry.rewards.levelsUp = xpResult.levelsUp;
        if (xpResult.levelsUp > 0) {
          d.lastLevelUps = num(d.lastLevelUps, 0) + xpResult.levelsUp;
          d.lastLevelUpCoins = num(d.lastLevelUpCoins, 0) + xpResult.levelCoins;
          d.lastLevelUpAt = Date.now();
        }
        d.realWins = (num(d.realWins, 0) + (rewards.realOnline && didWin && !only ? 1 : 0));
        entry._solo = !!game.solo;
        entry._gamePlayers = Object.fromEntries(Object.entries(game.players).map(([pid, p]) => [pid, { isBot: !!p.isBot, uid: p.uid }]));
        updateMissions(d, entry, didWin, isDraw, !!only, seconds);
        delete entry._solo;
        delete entry._gamePlayers;
        d.updatedAt = Date.now();
        return d;
      });
      if (already) continue;
      written++;
    } catch (e) {
      console.error("recordGameResults failed for", h.uid, e && e.message);
    }
  }
  return written;
}

// Build the full gameOver payload (winners + per-player stats + match info) so
// the client can write history even when the server has no Firebase service
// account (i.e. FIREBASE_SERVICE_ACCOUNT not set on the host).
function buildGameOverPayload(game, result, end, reasonOverride) {
  let winners;
  if (end && end.sideKey) winners = Object.values(game.players).filter((p) => sideKeyOf(game, p.id) === end.sideKey);
  else if (result && result.winners) winners = result.winners;
  else winners = [];
  const winnerIds = winners.map((p) => p.id);
  const isDraw = !!(end && (end.reason === "draw" || !end.sideKey)) || !winnerIds.length;
  const stats = {};
  for (const pid in (game.stats || {})) {
    const s = game.stats[pid] || {};
    stats[pid] = {
      captures: s.captures || 0, conquered: s.conquered || 0, claimed: s.claimed || 0,
      peak: s.peak || 0, captured: Array.isArray(s.list) ? s.list.slice(0, 60) : []
    };
  }
  return {
    roomId: game.roomId,
    winners: winnerIds,
    names: winners.map((p) => p.name),
    teamMode: game.mode === "teams",
    reason: (end && end.reason) || reasonOverride || "conquest",
    sideKey: (end && end.sideKey) || null,
    round: result ? result.round : undefined,
    seconds: Math.max(0, Math.round((Date.now() - (game.startedAt || Date.now())) / 1000)),
    stats,
    map: (game.settings && game.settings.map) || "classic",
    gameMode: game.gameMode || "rapid",
    countries: game.countries ? game.countries.length : ((game.settings && game.settings.countries) || 0),
    players: Object.keys(game.players).length,
    solo: !!game.solo,
    draw: isDraw,
    // true when the server (Firebase Admin) will write history + counters, so
    // the client can skip its own write and avoid duplicate records.
    serverRecorded: !!firebaseState.db
  };
}

function checkGameOver(game) {
  const ownerSet = new Set(Object.values(game.owners).filter(Boolean));
  // mark players with no territories as dead
  Object.values(game.players).forEach((p) => {
    if (!ownerSet.has(p.id)) p.alive = false;
  });
  const aliveTeams = new Set([...ownerSet].map((pid) => game.players[pid].team));
  if (aliveTeams.size === 1) {
    const winningTeam = [...aliveTeams][0];
    const winners = Object.values(game.players).filter((p) => p.team === winningTeam);
    return { team: winningTeam, winners }; // winners = every player on the winning team
  }
  return null;
}

// ---------------------------------------------------------------------
// PLANNED-ORDERS MODES (Mastermind, and later Shadow War / Diplomacy)
// ---------------------------------------------------------------------
// Every alive player plans up to N orders per round (at most one order per
// owned state). Orders stay secret until the round resolves - either when the
// round timer runs out or when every human has locked in. Resolution is
// deterministic (no randomness):
//   1. All committed troops leave their sources.
//   2. Reinforcements land first.
//   3. Armies crossing the same border in opposite directions clash 1-for-1.
//   4. Attacks are grouped per target and resolved largest force first.
//   5. Eliminations, capital relocation, growth, key-city hold streaks and
//      the win check - or the next round starts.
const PLANNED_MODES = {
  mastermind: {
    name: "Mastermind",
    roundMs: MASTERMIND_ROUND_MS,
    maxOrders: 3,
    maxRounds: 25,
    protectionRounds: 3,            // rounds 1-3: no attacks on other players
    growNormal: 2, growCapital: 4, growCutOff: 0, troopCap: 30,
    keyCities: ["USA", "Brazil", "UK", "Russia", "China"],   // present in every country set
    keyCitiesToWin: 3, keyStreakToWin: 3,
    finalOrder: ["keyCities", "states", "troops"]
  },
  shadow: {
    name: "Shadow War",
    roundMs: SHADOW_ROUND_MS,
    maxOrders: 3,
    maxRounds: 25,
    protectionRounds: 3,            // rounds 1-3: no attacks on other players
    growNormal: 2, growCapital: 2, growCutOff: 2, troopCap: 30,
    startingStates: 2,              // two adjacent home states per player; one is the secret capital
    startingTroops: 10,
    spiesPerPlayer: 3,              // total per player per match, free actions (not orders)
    fog: true,                      // troop counts only on your side's states + their neighbours (+ spied states)
    hiddenCapital: true,            // capital visible only to its owner and teammates; never relocates
    noTrading: true,                // trades are rejected by the server
    finalOrder: ["states", "troops"]
  },
  diplomacy: {
    name: "Diplomacy",
    roundMs: DIPLOMACY_ROUND_MS,
    maxOrders: 3,
    maxRounds: 25,
    protectionRounds: 3,            // rounds 1-3: no attacks on other players
    growNormal: 2, growCapital: 2, growCutOff: 2, troopCap: 30,
    startingStates: 1, startingTroops: 10,
    fog: false, hiddenCapital: false, noTrading: false,
    pacts: true,                    // optional 3-round peace pacts (host can turn them off)
    pactRounds: 3,                  // accepted pact: next round + 2 more (3 rounds in force)
    winShare: 0.5,                  // win by controlling at least 50% of all states
    finalOrder: ["states", "troops"]
  }
};
function plannedRules(mode) { return Object.prototype.hasOwnProperty.call(PLANNED_MODES, mode) ? PLANNED_MODES[mode] : null; }
function isPlannedMode(mode) { return plannedRules(mode) !== null; }

// A "side" is a team in Team Up, or a single player in Free For All.
function sideKeyOf(game, pid) {
  const p = game.players[pid];
  if (!p) return String(pid);   // player already left the match: fall back to the id itself
  return game.mode === "teams" && p ? "t" + p.team : pid;
}
function isFriendlyOwner(game, playerId, ownerId) {
  if (!ownerId) return false;
  if (ownerId === playerId) return true;
  if (game.mode !== "teams") return false;
  const a = game.players[playerId], b = game.players[ownerId];
  return !!(a && b && a.team === b.team);
}

function initPlannedGame(game) {
  const rules = plannedRules(game.gameMode);
  const keyCities = [];
  (rules.keyCities || []).forEach((name) => {
    const idx = game.countries.findIndex((c) => c.name === name);
    if (idx >= 0) keyCities.push(idx);
  });
  game.rules = rules;
  game.capitals = {};   // playerId -> state id. Hidden-capital modes: only set once picked (round 1)
  if (!rules.hiddenCapital) {
    if (game.mode === "teams") {
      // Team Up: every teammate shares ONE capital per team.
      const teams = new Set(Object.values(game.players).map((pl) => pl.team));
      for (const tm of teams) {
        const mates = Object.keys(game.players).filter((pid) => game.players[pid].team === tm);
        const owned = Object.keys(game.owners).map(Number).find((c) => mates.includes(game.owners[c]));
        if (owned !== undefined) for (const pid of mates) game.capitals[pid] = owned;
      }
    } else {
      for (const pid in game.players) {
        const owned = Object.keys(game.owners).map(Number).find((c) => game.owners[c] === pid);
        if (owned !== undefined) game.capitals[pid] = owned;
      }
    }
  }
  const spiesLeft = {};
  if (rules.spiesPerPlayer) for (const pid in game.players) spiesLeft[pid] = rules.spiesPerPlayer;
  game.planned = {
    round: 1,
    roundEndsAt: null,
    orders: {},               // playerId -> [{ type, from, to, amount }] (secret until resolution)
    locked: new Set(),        // players who locked in orders this round
    roundTradeOffers: {},     // playerId -> offers sent this round (one per round)
    keyHold: {},              // sideKey -> { keyCities, states, troops, streak }
    keyCities,
    lastResult: null,
    resolving: false,
    spiesLeft,                // playerId -> spy uses left this match (Shadow War)
    spied: {},                // sideKey -> { stateId: troopCount } revealed for this round only
    preVisBySide: {},         // sideKey -> Set(state ids) visible to that side before the last resolution
    capitalMoves: {},         // playerId -> true once they used their one manual capital move (Mastermind/Diplomacy)
    leader: null              // player with the most states (then most troops) at this round's start; null on a tie
  };
  game.planned.leader = computeLeader(game);
  // Diplomacy: peace pacts (private to the two sides; only breaches are public).
  // The mode supports them; the host's "Optional 3-round peace pacts" toggle
  // (settings.pacts === false) turns them off for the match.
  if (rules.pacts && (!game.settings || game.settings.pacts !== false)) {
    game.planned.peace = {
      pacts: [],              // { id, a, b, startRound, endRound } - in force from startRound through endRound
      proposals: [],          // { id, from, to, by, round } - expire when the round ends
      nextId: 1,
      penalties: {}           // sideKey -> LAST round in which that side gets no growth and no prizes (breach = R+2)
    };
  }
  if (!game.chat) game.chat = [];
}

// ---- Shadow War fog: exact troop counts are visible only on your side's
// states, every state neighbouring one of them, and states spied this round.
// Ownership is always public. Spectators (no states on any side) see all. ----
function shadowSideStates(game, sideKey) {
  const out = [];
  for (const idStr of Object.keys(game.owners)) {
    const o = game.owners[idStr];
    if (!o || !game.players[o]) continue;
    if (sideKeyOf(game, o) === sideKey) out.push(Number(idStr));
  }
  return out;
}
function shadowVisibleForSide(game, sideKey, spied) {
  const vis = new Set();
  for (const id of shadowSideStates(game, sideKey)) {
    vis.add(id);
    for (const nb of game.adjacency[id] || []) vis.add(nb);
  }
  const sp = spied || (game.planned && game.planned.spied && game.planned.spied[sideKey]) || {};
  for (const k of Object.keys(sp)) vis.add(Number(k));
  return vis;
}
// Returns a Set of visible state ids, or null when the viewer sees the whole map.
function shadowVisibleFor(game, viewerId) {
  const me = viewerId ? game.players[viewerId] : null;
  if (!me) return null;
  const sideKey = sideKeyOf(game, viewerId);
  if (!shadowSideStates(game, sideKey).length) return null;   // eliminated side / spectator: full map
  const vis = shadowVisibleForSide(game, sideKey);
  return vis.size ? vis : null;
}
function shadowResultFor(game, result, viewerId) {
  if (!result) return result;
  const vis = shadowVisibleFor(game, viewerId);
  if (vis === null) return result;
  const p = game.planned, sideKey = sideKeyOf(game, viewerId);
  const preVis = (p.preVisBySide && p.preVisBySide[sideKey]) || vis;
  const seen = (id) => id === null || id === undefined || preVis.has(Number(id));
  const events = [];
  for (const e of result.events || []) {
    if (e.t === "capitalLost") {
      if (seen(e.capital)) events.push(e);
      else events.push({ t: "capitalLost", player: e.player, by: e.by === undefined ? null : e.by });
    } else if (e.t === "eliminated") {
      events.push(e);
    } else if (e.t === "capitalChosen") {
      if (game.players[e.player] && sideKeyOf(game, e.player) === sideKey) events.push(e);
    } else if (e.t === "clash") {
      const ids = [].concat(e.from || [], e.to || []);
      if (ids.every(seen)) events.push(e);
    } else if (e.t === "attack") {
      if (seen(e.from) && seen(e.to)) events.push(e);
    } else if (e.t === "reinforce") {
      if (seen(e.from) && seen(e.to)) events.push(e);
    } else {
      events.push(e);
    }
  }
  const capitals = {};
  for (const pid in result.capitals || {}) {
    if (game.players[pid] && sideKeyOf(game, pid) === sideKey) capitals[pid] = result.capitals[pid];
  }
  const scores = {};
  for (const k in result.scores || {}) {
    const s = result.scores[k];
    scores[k] = k === sideKey ? Object.assign({}, s)
      : { side: s.side, players: s.players, states: s.states, keyCities: s.keyCities, troops: null };
  }
  return Object.assign({}, result, { events, capitals, scores });
}

// ---- Diplomacy: peace pacts (side-to-side, private to the two sides).
// A pact accepted in round R takes effect at the start of round R+1 and lasts
// 3 rounds (R+1..R+3). Attacking a partner while a pact is in force is allowed
// but counts as a breach: the pact ends immediately and the breaker's side
// gains no growth at the end of the following round. Only breaches (and the
// penalty that follows) are public; signed/expired/declined stay between the
// two sides. ----
function pactMatches(pact, a, b) {
  return !!pact && ((pact.a === a && pact.b === b) || (pact.a === b && pact.b === a));
}
function sideMembers(game, sideKey, aliveOnly) {
  return Object.values(game.players).filter((pl) => sideKeyOf(game, pl.id) === sideKey && (!aliveOnly || pl.alive));
}
function sideIsActive(game, sideKey) {
  return sideMembers(game, sideKey, true).length > 0;
}
function sideIsBotControlled(game, sideKey) {
  const members = sideMembers(game, sideKey, true);
  return members.length > 0 && members.every((pl) => pl.isBot);
}
function sideStateCount(game, sideKey) {
  let n = 0;
  for (const id in game.owners) if (game.owners[id] && sideKeyOf(game, game.owners[id]) === sideKey) n++;
  return n;
}
function activePactBetween(peace, a, b, round) {
  if (!peace || !a || !b || a === b) return null;
  return peace.pacts.find((pt) => pactMatches(pt, a, b) && pt.startRound <= round && pt.endRound >= round) || null;
}
function pactCoveringRound(peace, a, b, round) {
  if (!peace || a === b) return null;
  return peace.pacts.find((pt) => pactMatches(pt, a, b) && pt.endRound >= round) || null;
}
function pendingProposalBetween(peace, a, b, round) {
  if (!peace) return null;
  return peace.proposals.find((pr) => pr.round === round && ((pr.from === a && pr.to === b) || (pr.from === b && pr.to === a))) || null;
}
function emitToSide(game, sideKey, event, payload) {
  for (const pl of Object.values(game.players)) {
    if (!pl.isBot) io.to(pl.id).emit(event, payload);
  }
}
function emitToSides(game, sides, event, payload) {
  [...new Set(sides)].forEach((k) => {
    for (const pl of Object.values(game.players)) {
      if (!pl.isBot && sideKeyOf(game, pl.id) === k) io.to(pl.id).emit(event, payload);
    }
  });
}
// What one viewer may know about pacts: only the pacts and proposals that
// involve their own side (spectators / legacy viewers get none).
function peaceViewFor(game, viewerId) {
  const p = game.planned, peace = p && p.peace;
  if (!peace) return null;
  const me = viewerId ? game.players[viewerId] : null;
  const sk = me ? sideKeyOf(game, viewerId) : null;
  const round = p.round;
  const pacts = sk ? peace.pacts.filter((pt) => pt.a === sk || pt.b === sk).map((pt) => ({
    id: pt.id, partner: pt.a === sk ? pt.b : pt.a, startRound: pt.startRound, endRound: pt.endRound,
    inForce: pt.startRound <= round && pt.endRound >= round
  })) : [];
  const proposals = sk ? peace.proposals.filter((pr) => (pr.from === sk || pr.to === sk)).map((pr) => ({
    id: pr.id, from: pr.from, to: pr.to, by: pr.by, round: pr.round, incoming: pr.to === sk
  })) : [];
  const until = sk ? (peace.penalties[sk] || null) : null;
  return {
    enabled: true, round, mySide: sk, pactRounds: game.rules.pactRounds,
    pacts, proposals,
    penaltyRound: (until && until >= round) ? round : null,   // my side is penalised right now
    penaltyUntil: (until && until >= round) ? until : null     // last penalised round (inclusive)
  };
}
// Round result as one viewer may see it: fog modes mask troop counts, and in
// Diplomacy the pact events stay private to the sides involved (breaches and
// penalties are public).
function plannedResultFor(game, result, viewerId) {
  if (!result) return result;
  if (game.rules && game.rules.fog) return shadowResultFor(game, result, viewerId);
  if (game.planned && game.planned.peace) {
    const me = viewerId ? game.players[viewerId] : null;
    const sk = me ? sideKeyOf(game, viewerId) : null;
    const pactEvents = (result.pactEvents || []).filter((e) =>
      e.t === "broken" || e.t === "penalty" || (sk && (e.a === sk || e.b === sk)));
    return Object.assign({}, result, { pactEvents });
  }
  return result;
}
// Does each viewer need their own copy of the game state / round result?
function needsPersonalisedView(game) {
  return !!(game.planned && game.rules && (game.rules.fog || game.planned.peace));
}

// What a client may know about the planned round. Orders of other players are
// never included; only who has locked in.
function plannedPublicView(game, viewerId) {
  const p = game.planned, rules = game.rules;
  if (!rules.fog) {
    const out = {
      round: p.round,
      maxRounds: rules.maxRounds,
      maxOrders: rules.maxOrders,
      roundMs: rules.roundMs,
      roundEndsAt: p.roundEndsAt,
      serverNow: Date.now(),
      keyCities: p.keyCities.slice(),
      capitals: Object.assign({}, game.capitals || {}),
      locked: [...p.locked].filter((pid) => game.players[pid] && game.players[pid].alive),
      keyHold: JSON.parse(JSON.stringify(p.keyHold || {})),
      protectionRounds: rules.protectionRounds,
      troopCap: rules.troopCap,
      capitalMoves: Object.keys(p.capitalMoves || {}).filter((pid) => game.players[pid] && sideKeyOf(game, pid) === sideKeyOf(game, viewerId)),
      leader: p.leader || null,
      lastResult: plannedResultFor(game, p.lastResult, viewerId)
    };
    if (rules.winShare) out.winStates = Math.ceil(Object.keys(game.owners).length * rules.winShare - 1e-9);
    if (p.peace) {
      out.peace = peaceViewFor(game, viewerId);
      out.penalties = Object.assign({}, p.peace.penalties);   // public: sideKey -> last penalised round
    }
    return out;
  }
  // ---- Shadow War (fog) view, tailored to one viewer ----
  const me = viewerId ? game.players[viewerId] : null;
  const sideKey = me ? sideKeyOf(game, viewerId) : null;
  const vis = shadowVisibleFor(game, viewerId);
  const capitals = {};
  if (sideKey) for (const pid in game.capitals || {}) {
    if (game.players[pid] && sideKeyOf(game, pid) === sideKey) capitals[pid] = game.capitals[pid];
  }
  const spied = (sideKey && p.spied && p.spied[sideKey]) ? Object.assign({}, p.spied[sideKey]) : {};
  return {
    round: p.round,
    maxRounds: rules.maxRounds,
    maxOrders: rules.maxOrders,
    roundMs: rules.roundMs,
    roundEndsAt: p.roundEndsAt,
    serverNow: Date.now(),
    keyCities: [],
    capitals,
    locked: [...p.locked].filter((pid) => game.players[pid] && game.players[pid].alive),
    keyHold: {},
    protectionRounds: rules.protectionRounds,
    troopCap: rules.troopCap,
    // who has spent their one manual capital move — your side only
    capitalMoves: me ? Object.keys(p.capitalMoves || {}).filter((pid) => sideKeyOf(game, pid) === sideKey) : [],
    leader: p.leader || null,   // public: most states (then troops) at round start - never reveals the capital
    lastResult: shadowResultFor(game, p.lastResult, viewerId),
    shadow: true,
    fog: true,
    spiesPerPlayer: rules.spiesPerPlayer || 0,
    mySpiesLeft: me ? (p.spiesLeft[viewerId] || 0) : 0,
    spied,                               // stateId -> count revealed to your side this round
    visible: vis ? [...vis] : null,      // null = whole map (spectator)
    capitalRound: 1,
    myCapitalChosen: !!(me && game.capitals[viewerId] !== undefined),
    myCapital: me ? (game.capitals[viewerId] === undefined ? null : game.capitals[viewerId]) : null
  };
}

// State as one particular viewer may see it. Fog modes mask troop counts the
// viewer is not allowed to know before the payload ever leaves the server.
function serializeStateFor(game, viewerId) {
  const out = serializeState(game);
  if (!game.planned) return out;
  if (game.rules && game.rules.fog) {
    const vis = shadowVisibleFor(game, viewerId);
    const masked = {};
    for (const id in game.troops) masked[id] = (vis === null || vis.has(Number(id))) ? game.troops[id] : null;
    out.troops = masked;
    out.planned = plannedPublicView(game, viewerId);
  } else if (game.planned.peace) {
    out.planned = plannedPublicView(game, viewerId);   // Diplomacy: pacts/proposals are per-side
  }
  return out;
}

// Send one event to every socket in the room with a payload built per viewer
// (fog of war troop masks, private pact events). Falls back to the sockets
// remembered by launchGame when the Socket.IO adapter cannot list them.
function emitPersonalised(game, event, makePayload) {
  const roomId = game.roomId;
  const fallback = () => (game.humanSockets || []).forEach((s) => { if (s && s.emit) s.emit(event, makePayload(s.id)); });
  let ch;
  try { ch = io.in && io.in(roomId); } catch (e) { ch = null; }
  if (ch && typeof ch.fetchSockets === "function") {
    ch.fetchSockets().then((list) => {
      list.forEach((s) => s.emit(event, makePayload(s.id)));
    }).catch(fallback);
  } else fallback();
}

// Emit gameState to everyone in the room, personalised per viewer for fog
// modes and for Diplomacy (where pacts are private to the two sides).
function emitGameState(game) {
  if (!needsPersonalisedView(game)) { io.to(game.roomId).emit("gameState", serializeState(game)); return; }
  emitPersonalised(game, "gameState", (viewerId) => serializeStateFor(game, viewerId));
}
// Round result, filtered per viewer: hidden troop counts in fog modes, private
// pact events in Diplomacy (public breaches/penalties stay for everyone).
function emitRoundResolved(game, round, result) {
  if (!needsPersonalisedView(game)) { io.to(game.roomId).emit("roundResolved", { round, result }); return; }
  emitPersonalised(game, "roundResolved", (viewerId) => ({ round, result: plannedResultFor(game, result, viewerId) }));
}

// Deterministic combat. Attackers win only if A > 1.2 * D (5A > 6D).
// Every attacker removes one defender; every defender removes one attacker.
function resolveBattle(attackers, defenders) {
  const A = Math.max(0, Math.floor(Number(attackers) || 0));
  const D = Math.max(0, Math.floor(Number(defenders) || 0));
  if (A <= 0) return { captured: false, attackersLeft: 0, defendersLeft: D };
  if (A * 5 > D * 6) return { captured: true, attackersLeft: A - D, defendersLeft: 0 };
  return { captured: false, attackersLeft: 0, defendersLeft: Math.max(0, D - A) };
}

// Friendly states reachable from `fromId` through connected friendly land.
function friendlyReachable(game, playerId, fromId, toId) {
  if (fromId === toId) return false;
  if (!isFriendlyOwner(game, playerId, game.owners[toId])) return false;
  const seen = new Set([fromId]);
  const queue = [fromId];
  while (queue.length) {
    const u = queue.shift();
    for (const v of game.adjacency[u] || []) {
      if (seen.has(v)) continue;
      if (!isFriendlyOwner(game, playerId, game.owners[v])) continue;
      if (v === toId) return true;
      seen.add(v);
      queue.push(v);
    }
  }
  return toId === fromId;
}

// Is `stateId` connected to the owner's capital through friendly land?
function connectedToCapital(game, ownerId, stateId) {
  const cap = game.capitals ? game.capitals[ownerId] : undefined;
  if (cap === undefined) return false;
  if (stateId === cap) return true;
  const seen = new Set([cap]);
  const queue = [cap];
  while (queue.length) {
    const u = queue.shift();
    for (const v of game.adjacency[u] || []) {
      if (seen.has(v)) continue;
      if (!isFriendlyOwner(game, ownerId, game.owners[v])) continue;
      if (v === stateId) return true;
      seen.add(v);
      queue.push(v);
    }
  }
  return false;
}

// Validates a full order set for one player against the current state.
function validatePlannedOrders(game, playerId, rawOrders) {
  const rules = game.rules, round = game.planned.round;
  const me = game.players[playerId];
  if (!me || !me.alive) return { ok: false, message: "You are eliminated and cannot give orders." };
  if (!Array.isArray(rawOrders)) return { ok: false, message: "Orders must be a list." };
  if (rawOrders.length > rules.maxOrders) return { ok: false, message: `You can give at most ${rules.maxOrders} orders per round.` };
  const out = [], usedSources = new Set();
  for (const raw of rawOrders) {
    if (!raw || typeof raw !== "object") return { ok: false, message: "Invalid order." };
    const type = raw.type === "reinforce" ? "reinforce" : raw.type === "attack" ? "attack" : null;
    if (!type) return { ok: false, message: "Unknown order type." };
    const from = Number(raw.from), to = Number(raw.to), amount = Math.floor(Number(raw.amount));
    if (!Number.isInteger(from) || !Number.isInteger(to) || from === to) return { ok: false, message: "Invalid order: pick two different states." };
    if (!Object.prototype.hasOwnProperty.call(game.owners, from) || !Object.prototype.hasOwnProperty.call(game.owners, to)) return { ok: false, message: "Invalid order: unknown state." };
    if (game.owners[from] !== playerId) return { ok: false, message: "You can only give orders to your own states." };
    if (usedSources.has(from)) return { ok: false, message: `${game.countries[from].name} already has an order this round — one order per state.` };
    const avail = Math.max(0, (game.troops[from] || 0) - 1);
    if (!Number.isInteger(amount) || amount < 1 || amount > avail) return { ok: false, message: `${game.countries[from].name} can send between 1 and ${avail} troops.` };
    const tOwner = game.owners[to];
    const friendly = isFriendlyOwner(game, playerId, tOwner);
    if (type === "reinforce") {
      if (!friendly) return { ok: false, message: "You can only reinforce your own states (or your team's)." };
      if (!friendlyReachable(game, playerId, from, to)) return { ok: false, message: "Reinforcements can only travel to friendly states connected through friendly land." };
    } else {
      if (friendly) return { ok: false, message: "That state is friendly — use a reinforce order instead." };
      if (!(game.adjacency[from] || []).includes(to)) return { ok: false, message: "Attacks can only target a neighbouring state." };
      if (tOwner && round <= rules.protectionRounds) return { ok: false, message: `No attacks on other players in rounds 1–${rules.protectionRounds} — expand into neutral states first.` };
    }
    usedSources.add(from);
    out.push({ type, from, to, amount });
  }
  return { ok: true, orders: out };
}

// Moves a player's capital to their strongest remaining state when it is lost.
function ensureCapitals(game, events) {
  if (!game.capitals) return;
  if (game.rules && game.rules.hiddenCapital) return;   // Shadow War: capitals never relocate (their loss eliminates you)
  if (game.mode === "teams") {
    // Team Up: each team shares ONE capital; relocate together.
    const teams = new Set(Object.values(game.players).map((pl) => pl.team));
    for (const tm of teams) {
      const mates = Object.keys(game.players).filter((pid) => game.players[pid].team === tm);
      const cur = mates.map((pid) => game.capitals[pid]).find((c) => c !== undefined);
      const owned = Object.keys(game.owners).filter((c) => mates.includes(game.owners[c])).map(Number);
      if (!owned.length) { for (const pid of mates) delete game.capitals[pid]; continue; }
      if (cur === undefined || !owned.includes(cur)) {
        let best = owned[0];
        for (const c of owned) if ((game.troops[c] || 0) > (game.troops[best] || 0)) best = c;
        for (const pid of mates) game.capitals[pid] = best;
        if (events && cur !== undefined) for (const pid of mates) events.push({ t: "capital", player: pid, from: cur, to: best });
      } else {
        // keep shared
        for (const pid of mates) game.capitals[pid] = cur;
      }
    }
    return;
  }
  for (const pid in game.players) {
    const owned = Object.keys(game.owners).filter((c) => game.owners[c] === pid).map(Number);
    if (!owned.length) { delete game.capitals[pid]; continue; }
    const cur = game.capitals[pid];
    if (cur === undefined || game.owners[cur] !== pid) {
      let best = owned[0];
      for (const c of owned) if ((game.troops[c] || 0) > (game.troops[best] || 0)) best = c;
      game.capitals[pid] = best;
      if (events && cur !== undefined) events.push({ t: "capital", player: pid, from: cur, to: best });
    }
  }
}

// Shadow War: picks the safest own state as capital (most neutral neighbours,
// fewest enemy neighbours, most troops, lower id).
function autoPickShadowCapital(game, pid) {
  const owned = Object.keys(game.owners).filter((s) => game.owners[s] === pid).map(Number);
  if (!owned.length) return undefined;
  let best = owned[0], bestScore = -Infinity;
  for (const s of owned) {
    const nbs = game.adjacency[s] || [];
    const neutral = nbs.filter((n) => !game.owners[n]).length;
    const enemy = nbs.filter((n) => game.owners[n] && !isFriendlyOwner(game, pid, game.owners[n])).length;
    const sc = neutral * 10 - enemy * 20 + (game.troops[s] || 0) - s * 0.001;
    if (sc > bestScore) { bestScore = sc; best = s; }
  }
  return best;
}
// Round 1 (or any missing capital): everyone must have a capital before combat.
function ensureShadowCapitals(game, events) {
  if (!game.rules || !game.rules.hiddenCapital) return;
  if (game.mode === "teams") {
    const teams = new Set(Object.values(game.players).map((pl) => pl.team));
    for (const tm of teams) {
      const mates = Object.keys(game.players).filter((pid) => game.players[pid].team === tm && game.players[pid].alive);
      if (!mates.length) continue;
      const cur = mates.map((pid) => game.capitals[pid]).find((c) => c !== undefined);
      if (cur !== undefined && mates.some((pid) => game.capitals[pid] === cur && game.owners[cur] === pid)) {
        for (const pid of mates) game.capitals[pid] = cur;
        continue;
      }
      // pick once for the team
      const owned = Object.keys(game.owners).filter((s) => mates.includes(game.owners[s])).map(Number);
      if (!owned.length) { for (const pid of mates) delete game.capitals[pid]; continue; }
      let best = owned[0], bestScore = -Infinity;
      for (const s of owned) {
        const nbs = game.adjacency[s] || [];
        const neutral = nbs.filter((n) => !game.owners[n]).length;
        const enemy = nbs.filter((n) => game.owners[n] && !isFriendlyOwner(game, mates[0], game.owners[n])).length;
        const sc = neutral * 10 - enemy * 20 + (game.troops[s] || 0) - s * 0.001;
        if (sc > bestScore) { bestScore = sc; best = s; }
      }
      for (const pid of mates) game.capitals[pid] = best;
    }
    return;
  }
  for (const pid in game.players) {
    const pl = game.players[pid];
    if (!pl.alive) continue;
    const cur = game.capitals[pid];
    if (cur !== undefined) {
      if (game.owners[cur] === pid) continue;
      delete game.capitals[pid];   // invalid pick (should not happen): repick below
    }
    const pick = autoPickShadowCapital(game, pid);
    if (pick !== undefined) game.capitals[pid] = pick;
  }
}

// Shadow War spy: reveals the exact troop count of one state to the spy's
// whole side for the current round only (free action, not one of the orders).
function shadowSpy(game, pid, stateId) {
  const p = game.planned, rules = game.rules;
  if (!p || !rules || !rules.fog) return { ok: false, message: "Spies are only available in Shadow War." };
  if (p.resolving || game.phase !== "play") return { ok: false, message: "The round is resolving — try again next round." };
  const me = game.players[pid];
  if (!me || !me.alive) return { ok: false, message: "You are eliminated and cannot use spies." };
  if ((p.spiesLeft[pid] || 0) <= 0) return { ok: false, message: "You have no spy uses left this match." };
  const id = Number(stateId);
  if (!Number.isInteger(id) || !Object.prototype.hasOwnProperty.call(game.owners, id)) return { ok: false, message: "Pick a state to spy on." };
  const sideKey = sideKeyOf(game, pid);
  const mine = p.spied[sideKey] || (p.spied[sideKey] = {});
  if (Object.prototype.hasOwnProperty.call(mine, id)) return { ok: false, message: "Your side already knows that state's troops this round." };
  p.spiesLeft[pid]--;
  mine[id] = game.troops[id] || 0;
  return { ok: true, state: id, count: mine[id], spiesLeft: p.spiesLeft[pid], sideKey };
}

// Shadow War: secretly choose which of your own states is your capital
// (round 1 only, before you lock in).
function shadowChooseCapital(game, pid, stateId) {
  const p = game.planned, rules = game.rules;
  if (!p || !rules || !rules.hiddenCapital) return { ok: false, message: "Capitals are chosen automatically in this mode." };
  if (game.phase !== "play" || p.resolving) return { ok: false, message: "The round is resolving - try again next round." };
  if (p.round !== 1) return { ok: false, message: "Your capital can only be chosen during round 1." };
  const me = game.players[pid];
  if (!me || !me.alive) return { ok: false, message: "You are eliminated." };
  if (p.locked.has(pid)) return { ok: false, message: "You already locked in — your capital is set." };
  const id = Number(stateId);
  if (!Number.isInteger(id) || game.owners[id] !== pid) return { ok: false, message: "Your capital must be one of your own states." };
  // Team Up: the whole team shares this capital.
  if (game.mode === "teams") {
    const mates = Object.keys(game.players).filter((p) => game.players[p].team === me.team);
    for (const m of mates) game.capitals[m] = id;
  } else {
    game.capitals[pid] = id;
  }
  return { ok: true, state: id };
}

// v9 prize leader: the player with the most states; ties are broken by total
// troops; a tie on both means nobody is the leader this round. Only alive
// players count, and only states they actually hold right now.
function computeLeader(game) {
  const states = {}, troops = {};
  for (const idStr of Object.keys(game.owners)) {
    const o = game.owners[idStr];
    if (!o || !game.players[o] || !game.players[o].alive) continue;
    states[o] = (states[o] || 0) + 1;
    troops[o] = (troops[o] || 0) + (game.troops[idStr] || 0);
  }
  const pids = Object.keys(states);
  if (!pids.length) return null;
  pids.sort((a, b) => (states[b] - states[a]) || (troops[b] - troops[a]));
  if (pids.length > 1 && states[pids[0]] === states[pids[1]] && troops[pids[0]] === troops[pids[1]]) return null;
  return pids[0];
}

// Mastermind / Diplomacy: move your capital to any state you own, once per
// match, during planning. It costs no order and takes effect immediately (so
// it applies before combat). Losing the chosen state later, or an automatic
// relocation, never refunds or consumes this move: only this function does.
function moveCapital(game, pid, stateId) {
  const p = game.planned, rules = game.rules;
  // Capital relocation is a one-time free action in Mastermind, Shadow War and Diplomacy.
  const movable = rules && (rules.name === "Mastermind" || rules.name === "Diplomacy" || rules.name === "Shadow War");
  if (!p || !rules || !movable) {
    return { ok: false, message: "The capital can only be moved in Mastermind, Shadow War and Diplomacy." };
  }
  if (game.phase !== "play" || p.resolving) return { ok: false, message: "The round is resolving — try again next round." };
  const me = game.players[pid];
  if (!me || !me.alive) return { ok: false, message: "You are eliminated." };
  if (p.locked.has(pid)) return { ok: false, message: "You already locked in — your capital is fixed for this round." };
  // Hard once-per-match cap: the same flag blocks a second move in every mode.
  const _mates = game.mode === "teams" ? Object.keys(game.players).filter((pp) => game.players[pp].team === me.team) : [pid];
  if (_mates.some((m) => p.capitalMoves && p.capitalMoves[m])) return { ok: false, message: "You can only move your capital once per match." };
  // Shadow War: the secret capital is auto-assigned in round 1 (by itself);
  // the player may move it ONCE in any round (including round 1). It stays hidden.
  // The hard once-per-match cap is enforced by p.capitalMoves above.
  const id = Number(stateId);
  if (!Number.isInteger(id) || !Object.prototype.hasOwnProperty.call(game.countries, id) || !_mates.includes(game.owners[id])) {
    return { ok: false, message: "Your new capital must be one of your own states." };
  }
  if (_mates.every((m) => game.capitals[m] === id)) return { ok: false, message: `${game.countries[id].name} is already your capital.` };
  const from = game.capitals[pid];
  for (const m of _mates) game.capitals[m] = id;
  if (!p.capitalMoves) p.capitalMoves = {};
  p.capitalMoves[pid] = true;
  return { ok: true, state: id, from: from === undefined ? null : from };
}

// ---- Diplomacy: peace pact actions ----
function peaceOf(game) { return game.planned && game.planned.peace ? game.planned.peace : null; }
function hashStr(s) {
  let h = 0;
  s = String(s);
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return (h >>> 0) || 1;
}
function pactPublicView(pt) { return { id: pt.id, a: pt.a, b: pt.b, startRound: pt.startRound, endRound: pt.endRound }; }
function makePact(peace, x, y, round, rules) {
  const pact = {
    id: peace.nextId++, a: x < y ? x : y, b: x < y ? y : x,
    startRound: round + 1, endRound: round + rules.pactRounds, signedRound: round
  };
  peace.pacts.push(pact);
  return pact;
}
// Why a pact between two sides cannot be made (or signed) for next round, or null when it can.
function pactBlockReason(game, sideA, sideB, round) {
  const peace = peaceOf(game);
  if (!peace) return "Peace pacts are turned off in this match.";
  if (!sideB || sideA === sideB) return "Pick another side to make peace with.";
  if (!sideIsActive(game, sideA) || !sideIsActive(game, sideB)) return "That side is no longer in the game.";
  if (pactCoveringRound(peace, sideA, sideB, round + 1)) return "You already have a peace pact with that side.";
  return null;
}

// Propose a pact to another side (any alive member of a side may propose for it).
function proposePact(game, pid, targetSide) {
  const p = game.planned, peace = peaceOf(game);
  if (!peace) return { ok: false, message: "Peace pacts are turned off in this match." };
  if (game.phase !== "play" || p.resolving) return { ok: false, message: "The round is resolving — try again next round." };
  const me = game.players[pid];
  if (!me || !me.alive) return { ok: false, message: "You are eliminated and cannot propose pacts." };
  const mySide = sideKeyOf(game, pid);
  const target = typeof targetSide === "string" ? targetSide : "";
  const known = new Set(Object.values(game.players).map((pl) => sideKeyOf(game, pl.id)));
  if (!known.has(target)) return { ok: false, message: "Pick another side to make peace with." };
  const block = pactBlockReason(game, mySide, target, p.round);
  if (block) return { ok: false, message: block };
  if (pendingProposalBetween(peace, mySide, target, p.round)) return { ok: false, message: "A peace proposal between these sides is already pending this round." };
  const prop = { id: peace.nextId++, from: mySide, to: target, by: pid, round: p.round };
  peace.proposals.push(prop);
  return { ok: true, proposal: Object.assign({ incoming: false }, prop) };
}

// Accept or decline a pending proposal addressed to the responder's side.
function respondPact(game, pid, id, accept) {
  const p = game.planned, rules = game.rules, peace = peaceOf(game);
  if (!peace) return { ok: false, message: "Peace pacts are turned off in this match." };
  if (game.phase !== "play" || p.resolving) return { ok: false, message: "The round is resolving — try again next round." };
  const me = game.players[pid];
  if (!me || !me.alive) return { ok: false, message: "You are eliminated." };
  const mySide = sideKeyOf(game, pid);
  const prop = peace.proposals.find((pr) => pr.id === Number(id) && pr.round === p.round);
  if (!prop) return { ok: false, message: "That proposal is no longer available." };
  if (prop.to !== mySide) return { ok: false, message: "Only the side that received the proposal can answer it." };
  peace.proposals = peace.proposals.filter((pr) => pr !== prop);
  const info = { id: prop.id, from: prop.from, to: prop.to, a: prop.from, b: prop.to, by: prop.by };
  if (!accept) return { ok: true, accepted: false, declined: true, proposal: info };
  const block = pactBlockReason(game, prop.from, prop.to, p.round);
  if (block) return { ok: false, message: block };
  const pact = makePact(peace, prop.from, prop.to, p.round, rules);
  return { ok: true, accepted: true, proposal: info, pact: pactPublicView(pact), startRound: pact.startRound, endRound: pact.endRound };
}

// Diplomacy: attacks ordered against a state owned by a pact partner at the
// start of the round. `attackOrders` holds every validated attack order this
// round (even ones stopped in a border clash). One breach per pact and breaker.
function findPactBreaches(game, round, ownersAtStart, attackOrders) {
  const peace = peaceOf(game);
  const out = [];
  if (!peace) return out;
  for (const a of attackOrders) {
    const targetOwner = ownersAtStart[a.to];
    if (!targetOwner) continue;
    const breaker = sideKeyOf(game, a.owner), victim = sideKeyOf(game, targetOwner);
    if (breaker === victim) continue;
    const pact = activePactBetween(peace, breaker, victim, round);
    if (!pact) continue;
    if (!out.some((b) => b.pactId === pact.id && b.breaker === breaker)) {
      out.push({ pactId: pact.id, breaker, victim, by: a.owner, state: a.to });
    }
  }
  return out;
}

// Mastermind / Diplomacy: a trade moved states - cancel every queued order that
// starts from or targets one of the traded states. A human whose plans changed
// is unlocked (and told through "ordersUpdated") so they can redo them before
// the round resolves. Returns the number of orders cancelled.
function cancelOrdersForTradedStates(game, tradedIds) {
  const p = game.planned;
  let cancelled = 0;
  if (!p) return cancelled;
  const traded = new Set(tradedIds);
  for (const pid of Object.keys(p.orders)) {
    const before = p.orders[pid] || [];
    const after = before.filter((o) => !traded.has(o.from) && !traded.has(o.to));
    if (after.length === before.length) continue;
    cancelled += before.length - after.length;
    p.orders[pid] = after;
    const pl = game.players[pid];
    if (pl && !pl.isBot) {
      if (p.locked.has(pid)) p.locked.delete(pid);
      io.to(pid).emit("ordersUpdated", { orders: after, locked: false, round: p.round, reason: "trade", cancelled: before.length - after.length });
    }
  }
  return cancelled;
}

// Bot diplomacy (deterministic, difficulty only changes how choosy they are).
// `botSide` is the side answering `prop`; `prop.from` is the proposer's side.
function botAcceptsPact(game, botSide, prop) {
  const p = game.planned;
  const L = BOT_PLAN_LEVELS[game.difficulty] || BOT_PLAN_LEVELS.normal;
  if (pactBlockReason(game, botSide, prop.from, p.round)) return false;
  const mine = sideStateCount(game, botSide), theirs = sideStateCount(game, prop.from);
  if (mine <= 0 || theirs <= 0) return false;
  let border = 0;
  const myStates = [], theirStates = new Set();
  for (const idStr of Object.keys(game.owners)) {
    const o = game.owners[idStr];
    if (!o) continue;
    const sk = sideKeyOf(game, o);
    if (sk === botSide) myStates.push(Number(idStr));
    else if (sk === prop.from) theirStates.add(Number(idStr));
  }
  for (const s of myStates) if ((game.adjacency[s] || []).some((nb) => theirStates.has(nb))) border++;
  const early = p.round <= 6;
  const threatened = border >= 2 || (border >= 1 && (early || theirs >= mine));
  if (!threatened) return false;
  const roll = botHash(p.round * 7 + prop.id, hashStr(botSide), hashStr(prop.from));
  const chance = 0.45 + 0.25 * L.aggression + (early ? 0.1 : 0);
  return roll < chance;
}

// Answer every pending proposal addressed to a bot-controlled side (called
// right after a human proposes and at the start of bot planning).
function botPactDecisions(game) {
  const p = game.planned, rules = game.rules, peace = peaceOf(game);
  if (!peace) return false;
  let changed = false;
  for (const prop of peace.proposals.slice()) {
    if (prop.round !== p.round) continue;
    if (!sideIsBotControlled(game, prop.to)) continue;
    const accepted = botAcceptsPact(game, prop.to, prop);
    peace.proposals = peace.proposals.filter((pr) => pr !== prop);
    let ev;
    if (accepted) {
      const pact = makePact(peace, prop.from, prop.to, p.round, rules);
      ev = { t: "signed", id: pact.id, a: pact.a, b: pact.b, startRound: pact.startRound, endRound: pact.endRound, accepted: true };
    } else {
      ev = { t: "declined", id: prop.id, a: prop.from, b: prop.to, accepted: false };
    }
    emitToSides(game, [prop.from, prop.to], "pactUpdate", ev);
    changed = true;
  }
  return changed;
}

// Bot-controlled sides may offer a pact once per round to the most threatening
// neighbour that is not already a partner.
function botPactRound(game) {
  const p = game.planned, rules = game.rules, peace = peaceOf(game);
  if (!peace || p.round < 2) return;
  const L = BOT_PLAN_LEVELS[game.difficulty] || BOT_PLAN_LEVELS.normal;
  const round = p.round;
  const sides = [...new Set(Object.values(game.players).filter((pl) => pl.alive).map((pl) => sideKeyOf(game, pl.id)))];
  for (const sk of sides) {
    if (!sideIsBotControlled(game, sk)) continue;
    if (peace.proposals.some((pr) => pr.round === round && pr.from === sk)) continue;
    const myStates = [], bySide = {};
    for (const idStr of Object.keys(game.owners)) {
      const o = game.owners[idStr];
      if (!o) continue;
      const os = sideKeyOf(game, o);
      if (os === sk) myStates.push(Number(idStr));
      else (bySide[os] = bySide[os] || new Set()).add(Number(idStr));
    }
    let best = null, bestScore = 0;
    for (const os of Object.keys(bySide)) {
      if (pactBlockReason(game, sk, os, round)) continue;
      if (pendingProposalBetween(peace, sk, os, round)) continue;
      let border = 0;
      for (const s of myStates) for (const nb of game.adjacency[s] || []) if (bySide[os].has(nb)) border++;
      if (!border) continue;
      const score = border * 2 + sideStateCount(game, os) * 0.5;
      if (score > bestScore) { bestScore = score; best = os; }
    }
    if (!best) continue;
    const roll = botHash(round * 13 + 5, hashStr(sk), hashStr(best));
    const chance = 0.25 + 0.3 * L.aggression;
    if (roll > chance) continue;
    const by = sideMembers(game, sk, true).filter((pl) => pl.isBot).sort((a, b) => String(a.id).localeCompare(String(b.id)))[0];
    if (!by) continue;
    const r = proposePact(game, by.id, best);
    if (r.ok) {
      const prop = r.proposal;
      emitToSides(game, [prop.from, prop.to], "pactUpdate", { t: "proposed", id: prop.id, from: prop.from, to: prop.to, by: prop.by, round: prop.round, bot: true });
    }
  }
  botPactDecisions(game);
}

// Growth at the end of a round: capital +4, connected states +2, states cut
// off from the owner's capital +0. Only owned states grow, up to the mode cap
// (existing armies above the cap are never reduced). `skipSides` (Diplomacy):
// sides that broke a peace pact last round gain nothing this round.
function applyPlannedGrowth(game, skipSides) {
  const rules = game.rules, cap = rules.troopCap;
  for (const idStr of Object.keys(game.owners)) {
    const owner = game.owners[idStr];
    if (!owner) continue;
    if (skipSides && skipSides.has(sideKeyOf(game, owner))) continue;
    const id = Number(idStr);
    let gain;
    if (game.capitals[owner] === id) gain = rules.growCapital;
    else if (connectedToCapital(game, owner, id)) gain = rules.growNormal;
    else gain = rules.growCutOff;
    const cur = game.troops[id] || 0;
    if (gain > 0 && cur < cap) game.troops[id] = Math.min(cap, cur + gain);
  }
}

function plannedScores(game) {
  const out = {};
  const keySet = new Set(game.planned ? game.planned.keyCities : []);
  for (const idStr of Object.keys(game.owners)) {
    const owner = game.owners[idStr];
    if (!owner || !game.players[owner]) continue;
    const key = sideKeyOf(game, owner);
    const s = out[key] || (out[key] = { side: key, players: [], keyCities: 0, states: 0, troops: 0 });
    s.states++;
    s.troops += game.troops[idStr] || 0;
    if (keySet.has(Number(idStr))) s.keyCities++;
  }
  for (const key in out) out[key].players = Object.values(game.players).filter((p) => sideKeyOf(game, p.id) === key).map((p) => p.id);
  return out;
}

function plannedRankCompare(rules, a, b) {
  for (const k of rules.finalOrder) {
    if ((a[k] || 0) !== (b[k] || 0)) return (a[k] || 0) - (b[k] || 0);
  }
  return 0;
}

function plannedEndCheck(game, resolvedRound, scores, keyHold) {
  const rules = game.rules;
  const sides = Object.keys(scores);
  // 1) last side standing (or nobody left)
  if (sides.length <= 1) {
    if (sides.length === 1) return { reason: "elimination", sideKey: sides[0] };
    return { reason: "draw", sideKey: null };
  }
  // 2) Diplomacy: a side that controls at least half of all states wins at once
  //    (checked after eliminations, before the round-25 fallback).
  if (rules.winShare) {
    const totalStates = Object.keys(game.owners).length;
    const need = Math.ceil(totalStates * rules.winShare - 1e-9);
    const majority = sides.filter((k) => (scores[k].states || 0) >= need);
    if (majority.length) {
      majority.sort((a, b) => plannedRankCompare(rules, scores[b], scores[a]) || String(a).localeCompare(String(b)));
      return { reason: "share", sideKey: majority[0] };
    }
  }
  // 3) key-city streak
  const streaking = sides.filter((k) => keyHold[k] && keyHold[k].streak >= rules.keyStreakToWin);
  if (streaking.length) {
    streaking.sort((a, b) => plannedRankCompare(rules, scores[b], scores[a]) || String(a).localeCompare(String(b)));
    return { reason: "key_cities", sideKey: streaking[0] };
  }
  // 4) round limit: key cities -> states -> troops -> draw
  if (resolvedRound >= rules.maxRounds) {
    const ranked = sides.slice().sort((a, b) => plannedRankCompare(rules, scores[b], scores[a]) || String(a).localeCompare(String(b)));
    if (ranked.length > 1 && plannedRankCompare(rules, scores[ranked[0]], scores[ranked[1]]) === 0) return { reason: "draw", sideKey: null };
    return { reason: "round_limit", sideKey: ranked[0] };
  }
  return null;
}

function finishPlannedGame(game, end, result) {
  if (game.interval) { clearInterval(game.interval); game.interval = null; }
  if (game.rulesTimer) { clearTimeout(game.rulesTimer); game.rulesTimer = null; }
  clearDisconnectTimers(game);
  if (game.planned) { game.planned.roundEndsAt = null; game.planned.locked = new Set(); }
  const winners = end.sideKey ? Object.values(game.players).filter((p) => sideKeyOf(game, p.id) === end.sideKey) : [];
  const winnerIds = winners.map((p) => p.id);
  const isDraw = end.reason === "draw" || !end.sideKey;
  emitRoundResolved(game, result.round, result);
  emitGameState(game);
  if (endGameAndArchive(game, buildGameOverPayload(game, result, end))) {
    recordGameResults(game, { winners: winnerIds, draw: isDraw, reason: end.reason }).catch(() => {});
  }
}

function resolvePlannedRound(game) {
  const p = game.planned, rules = game.rules;
  if (!game || !p || p.resolving || game.phase !== "play") return null;
  p.resolving = true;
  const resolvedRound = p.round;
  const events = [];
  // Diplomacy: who owned every state when the round began (used to decide
  // whether an attack was ordered against a peace-pact partner's state).
  const ownersAtStart = p.peace ? Object.assign({}, game.owners) : null;
  const pactEvents = [];

  // v9 prizes: the leader is fixed at round start (most states, then most
  // troops; a tie means no leader). Sides serving a pact-breach penalty get no
  // growth and no prizes this round. Capture rewards are paid at growth.
  const leader = computeLeader(game);
  p.leader = leader;
  const penalizedSides = new Set();
  if (p.peace) {
    for (const k of Object.keys(p.peace.penalties || {})) {
      if (p.peace.penalties[k] >= resolvedRound) penalizedSides.add(k);
    }
  }
  const captureReward = {};   // playerId -> +2 troops per enemy state captured this round (added to their capital)

  // Shadow War: snapshot what each side could see before anything changes (used
  // to filter the round report per viewer), then make sure capitals exist.
  if (rules.fog) {
    p.preVisBySide = {};
    const sideKeys = new Set(Object.values(game.players).filter((pl) => pl.alive).map((pl) => sideKeyOf(game, pl.id)));
    for (const k of sideKeys) p.preVisBySide[k] = shadowVisibleForSide(game, k);
    if (rules.hiddenCapital) {
      ensureShadowCapitals(game, null);
      for (const pid in game.players) {
        const pl = game.players[pid];
        if (resolvedRound === 1 && pl.alive && game.capitals[pid] !== undefined) {
          // tell each side where its own capitals are (filtered for enemies later)
          events.push({ t: "capitalChosen", player: pid, state: game.capitals[pid] });
        }
      }
    }
  }

  // collect orders, revalidating each player's set against the current state
  const all = [];
  for (const pid of Object.keys(p.orders)) {
    const pl = game.players[pid];
    if (!pl || !pl.alive) continue;
    const v = validatePlannedOrders(game, pid, p.orders[pid]);
    if (v.ok) v.orders.forEach((o) => all.push({ owner: pid, type: o.type, from: o.from, to: o.to, amount: o.amount }));
  }

  // 1) every committed army leaves its source
  for (const o of all) game.troops[o.from] = Math.max(0, (game.troops[o.from] || 0) - o.amount);

  // 2) reinforcements land first
  const attacks = [];
  for (const o of all) {
    if (o.type === "reinforce") {
      game.troops[o.to] = Math.min(MAX_TROOPS, (game.troops[o.to] || 0) + o.amount);
      events.push({ t: "reinforce", owner: o.owner, from: o.from, to: o.to, amount: o.amount });
    } else {
      attacks.push({ owner: o.owner, from: o.from, to: o.to, amount: o.amount });
    }
  }

  // 3) armies crossing the same border in opposite directions clash 1-for-1
  const byEdge = new Map();
  for (const a of attacks) byEdge.set(a.from + ">" + a.to, a);
  const clashed = new Set();
  for (const a of attacks) {
    if (clashed.has(a)) continue;
    const b = byEdge.get(a.to + ">" + a.from);
    if (!b || b === a || clashed.has(b)) continue;
    if (isFriendlyOwner(game, a.owner, b.owner) || isFriendlyOwner(game, b.owner, a.owner)) continue;
    clashed.add(a); clashed.add(b);
    const committed = [a.amount, b.amount];
    if (a.amount > b.amount) { a.amount -= b.amount; b.amount = 0; }
    else if (b.amount > a.amount) { b.amount -= a.amount; a.amount = 0; }
    else { a.amount = 0; b.amount = 0; }
    events.push({
      t: "clash", from: [a.from, b.from], to: [a.to, b.to], owners: [a.owner, b.owner],
      committed, survivors: [a.amount, b.amount],
      winner: a.amount > 0 ? a.owner : (b.amount > 0 ? b.owner : null)
    });
  }

  // 4) attacks grouped per target, largest force first (ties: lower source id)
  const live = attacks.filter((a) => a.amount > 0);
  const byTarget = new Map();
  for (const a of live) {
    if (!byTarget.has(a.to)) byTarget.set(a.to, []);
    byTarget.get(a.to).push(a);
  }
  const targets = [...byTarget.keys()].sort((x, y) => x - y);
  for (const to of targets) {
    const list = byTarget.get(to).sort((x, y) => (y.amount - x.amount) || (x.from - y.from) || String(x.owner).localeCompare(String(y.owner)));
    for (const a of list) {
      const curOwner = game.owners[to];
      if (curOwner && isFriendlyOwner(game, a.owner, curOwner)) {
        // a teammate (or the same player) already took it this round: the troops join the garrison
        game.troops[to] = Math.min(MAX_TROOPS, (game.troops[to] || 0) + a.amount);
        events.push({ t: "attack", owner: a.owner, from: a.from, to, amount: a.amount, defenders: game.troops[to], outcome: "joined", troopsAfter: game.troops[to], prevOwner: curOwner });
        continue;
      }
      const D = game.troops[to] || 0;
      const b = resolveBattle(a.amount, D);
      if (b.captured) {
        setOwner(game, to, a.owner);
        const mySide = sideKeyOf(game, a.owner);
        // Leader bounty: +5 troops on the captured state immediately (stacks
        // with the capture reward; a penalised side wins no prizes at all).
        const bounty = (curOwner && curOwner === leader && !penalizedSides.has(mySide)) ? 5 : 0;
        const remaining = bounty ? Math.min(MAX_TROOPS, b.attackersLeft + bounty) : b.attackersLeft;
        // Capture reward: +2 troops next round (to the capital) for every
        // state taken from another player or bot - neutral states do not count.
        if (curOwner && !isFriendlyOwner(game, a.owner, curOwner) && !penalizedSides.has(mySide)) {
          captureReward[a.owner] = (captureReward[a.owner] || 0) + 2;
        }
        game.troops[to] = remaining;
        events.push({ t: "attack", owner: a.owner, from: a.from, to, amount: a.amount, defenders: D, outcome: "captured", troopsAfter: remaining, prevOwner: curOwner, bounty });
      } else if (b.defendersLeft > 0) {
        game.troops[to] = b.defendersLeft;
        events.push({ t: "attack", owner: a.owner, from: a.from, to, amount: a.amount, defenders: D, outcome: "repelled", troopsAfter: b.defendersLeft, prevOwner: curOwner });
      } else {
        // mutual annihilation: the state is left unowned and empty
        if (curOwner) setOwner(game, to, null);
        game.troops[to] = 0;
        events.push({ t: "attack", owner: a.owner, from: a.from, to, amount: a.amount, defenders: D, outcome: "destroyed", troopsAfter: 0, prevOwner: curOwner });
      }
    }
  }

  // 4.5) Diplomacy: attacking a peace-pact partner is allowed, but it is a
  // breach. The pact ends immediately and the breaker's side gets NO new
  // troops for 2 rounds: rounds R+1 and R+2 after a breach in round R (no
  // growth, no prizes). Breaking another pact restarts the 2 rounds.
  if (p.peace) {
    for (const br of findPactBreaches(game, resolvedRound, ownersAtStart, attacks)) {
      p.peace.pacts = p.peace.pacts.filter((pt) => pt.id !== br.pactId);
      p.peace.penalties[br.breaker] = resolvedRound + 2;   // last penalised round, inclusive
      pactEvents.push({ t: "broken", breaker: br.breaker, victim: br.victim, by: br.by, state: br.state, round: resolvedRound, penaltyRound: resolvedRound + 1, penaltyUntil: resolvedRound + 2, penaltyRounds: 2 });
      pushToSides(game, [br.breaker, br.victim], "Peace pact broken", "A peace pact was broken - open State Conquest.", { type: "pactBroken", roomId: game.roomId });
    }
  }

  // 5) eliminations + capital relocation
  // Shadow War: losing your capital eliminates you; every state you still own
  // becomes neutral with the troops standing on it. Your orders this round
  // already resolved above.
  if (rules.hiddenCapital) {
    for (const pid in game.players) {
      const pl = game.players[pid];
      if (!pl.alive) continue;
      const cap = game.capitals[pid];
      if (cap === undefined || game.owners[cap] === pid) continue;
      const captor = game.owners[cap] || null;
      const lost = Object.keys(game.owners).filter((s) => game.owners[s] === pid).map(Number);
      for (const s of lost) setOwner(game, s, null);
      pl.alive = false;
      delete game.capitals[pid];
      events.push({ t: "capitalLost", player: pid, capital: cap, by: captor });
      events.push({ t: "eliminated", player: pid, cause: "capital" });
    }
  }
  const ownerSet = new Set(Object.values(game.owners).filter(Boolean));
  for (const pid in game.players) {
    const pl = game.players[pid];
    if (pl.alive && !ownerSet.has(pid)) { pl.alive = false; events.push({ t: "eliminated", player: pid }); }
  }
  ensureCapitals(game, events);

  // 5.5) Diplomacy: pacts end when a side is eliminated or after their last
  // round; every still-pending proposal expires at the end of the round.
  if (p.peace) {
    for (const pt of p.peace.pacts.slice()) {
      const dead = !sideIsActive(game, pt.a) || !sideIsActive(game, pt.b);
      if (dead) {
        p.peace.pacts = p.peace.pacts.filter((x) => x !== pt);
        pactEvents.push({ t: "ended", id: pt.id, a: pt.a, b: pt.b, reason: "eliminated" });
      } else if (pt.endRound <= resolvedRound) {
        p.peace.pacts = p.peace.pacts.filter((x) => x !== pt);
        pactEvents.push({ t: "expired", id: pt.id, a: pt.a, b: pt.b });
      }
    }
    for (const pr of p.peace.proposals) pactEvents.push({ t: "proposalExpired", id: pr.id, a: pr.from, b: pr.to });
    p.peace.proposals = [];
  }

  // 6) growth (Diplomacy: a side serving a pact-breach penalty gets nothing -
  // no growth and no prizes - for 2 rounds after the break)
  const skipGrowth = new Set();
  if (p.peace) {
    for (const k of Object.keys(p.peace.penalties)) {
      const until = p.peace.penalties[k];
      // A breach in round R penalises rounds R+1 and R+2 (last penalised
      // round = until). The breach round R itself still grows normally.
      const penalisedThisRound = resolvedRound >= until - 1 && resolvedRound <= until;
      if (penalisedThisRound) {
        skipGrowth.add(k);
        pactEvents.push({ t: "penalty", side: k, round: resolvedRound, roundsLeft: until - resolvedRound + 1 });
        if (until === resolvedRound) delete p.peace.penalties[k];
      }
    }
  }
  applyPlannedGrowth(game, skipGrowth);

  // 6b) capture reward: +2 troops per enemy state captured this round, added
  // to the capturer's capital at the start of next round (30 cap applies; a
  // capital already above the cap is never reduced). Penalised sides (and
  // players eliminated this round) get nothing. Fog modes do not name the
  // capital state in the public event.
  for (const pid of Object.keys(captureReward)) {
    const pl = game.players[pid];
    if (!pl || !pl.alive) continue;
    if (skipGrowth.has(sideKeyOf(game, pid))) continue;
    const bonus = captureReward[pid];
    const capId = game.capitals[pid];
    if (bonus > 0 && capId !== undefined && game.owners[capId] === pid) {
      const cur = game.troops[capId] || 0;
      if (cur < rules.troopCap) game.troops[capId] = Math.min(rules.troopCap, cur + bonus);
    }
    const ev = { t: "captureReward", owner: pid, bonus };
    if (game.rules.fog) ev.hiddenCapital = true; else ev.state = capId === undefined ? null : capId;
    events.push(ev);
  }
  // Leader for the NEXT round (after growth, so troops break state ties).
  p.leader = computeLeader(game);

  // 7) key-city hold streaks per side
  const scores = plannedScores(game);
  const keyHold = {};
  for (const sideKey in scores) {
    const s = scores[sideKey];
    const prev = p.keyHold[sideKey] || { streak: 0 };
    const streak = s.keyCities >= rules.keyCitiesToWin ? (prev.streak || 0) + 1 : 0;
    keyHold[sideKey] = { keyCities: s.keyCities, states: s.states, troops: s.troops, streak };
  }
  p.keyHold = keyHold;

  // 8) winner?
  const end = plannedEndCheck(game, resolvedRound, scores, keyHold);
  const result = {
    round: resolvedRound, events, pactEvents, keyHold, capitals: Object.assign({}, game.capitals), scores,
    leader: p.leader || null, leaderAtStart: leader, penalized: [...penalizedSides],
    winner: end ? { reason: end.reason, side: end.sideKey || null } : null
  };
  p.lastResult = result;

  // 9) finish, or start the next round
  if (end) {
    p.resolving = false;
    finishPlannedGame(game, end, result);
    return result;
  }
  p.round = resolvedRound + 1;
  p.roundEndsAt = Date.now() + rules.roundMs;
  p.orders = {};
  p.locked = new Set();
  p.roundTradeOffers = {};
  p.spied = {};                 // spy reveals only last for the round they were used in
  p.resolving = false;
  botPlanRound(game);
  emitRoundResolved(game, resolvedRound, result);
  emitGameState(game);
  return result;
}

// Resolve early once every alive human has locked in (bots are always locked).
function maybeAutoResolve(game) {
  const p = game.planned;
  if (!p || p.resolving || game.phase !== "play") return;
  const humans = Object.values(game.players).filter((pl) => !pl.isBot && pl.alive);
  if (humans.length && humans.every((pl) => p.locked.has(pl.id))) resolvePlannedRound(game);
}

function startPlannedGame(game) {
  const p = game.planned, rules = game.rules;
  p.round = 1;
  // Shadow War: the secret capital is auto-assigned in round 1 by itself
  // (no manual pick required); the player can then move it once in any round.
  if (rules.hiddenCapital) ensureShadowCapitals(game, null);
  p.orders = {};
  p.locked = new Set();
  p.roundTradeOffers = {};
  p.keyHold = {};
  p.lastResult = null;
  p.resolving = false;
  p.spied = {};
  p.preVisBySide = {};
  p.roundEndsAt = Date.now() + rules.roundMs;
  botPlanRound(game);
  emitGameState(game);
  if (game.interval) clearInterval(game.interval);
  game.interval = setInterval(() => {
    const g = rooms[game.roomId];
    if (!g || g !== game || g.phase !== "play" || !g.planned || g.planned.resolving) return;
    if (Date.now() >= g.planned.roundEndsAt) resolvePlannedRound(g);
  }, 100);
}

// After a planned-mode player surrenders or disconnects: relocate capitals and
// end the game if only one side is left. Returns true when the game ended.
function plannedAfterDeparture(game) {
  if (!game.planned || game.phase !== "play") return false;
  ensureCapitals(game, null);
  const peace = peaceOf(game);
  if (peace) {
    // Diplomacy: a pact ends when either side leaves the game (no living players left)
    for (const pt of peace.pacts.slice()) {
      if (sideIsActive(game, pt.a) && sideIsActive(game, pt.b)) continue;
      peace.pacts = peace.pacts.filter((x) => x !== pt);
      emitToSides(game, [pt.a, pt.b], "pactUpdate", { t: "ended", id: pt.id, a: pt.a, b: pt.b, reason: "eliminated" });
    }
    peace.proposals = peace.proposals.filter((pr) => sideIsActive(game, pr.from) && sideIsActive(game, pr.to));
  }
  const scores = plannedScores(game);
  const sides = Object.keys(scores);
  if (sides.length > 1) return false;
  const end = sides.length === 1 ? { reason: "elimination", sideKey: sides[0] } : { reason: "draw", sideKey: null };
  game.planned.leader = computeLeader(game);
  const result = {
    round: game.planned.round, events: [], pactEvents: [], keyHold: game.planned.keyHold,
    capitals: Object.assign({}, game.capitals), scores, leader: game.planned.leader,
    winner: { reason: end.reason, side: end.sideKey || null }
  };
  game.planned.lastResult = result;
  finishPlannedGame(game, end, result);
  return true;
}

// ---- Bot planning for planned-orders modes (follows exactly the same rules
// and goes through the same validator as human orders) ----
const BOT_PLAN_LEVELS = {
  easy:   { orders: 2, aggression: 0.45, keyFocus: 0.35, reinforce: 0.35 },
  normal: { orders: 3, aggression: 0.75, keyFocus: 0.70, reinforce: 0.50 },
  hard:   { orders: 3, aggression: 1.00, keyFocus: 1.00, reinforce: 0.60 }
};
function botHash(a, b, c) {
  // deterministic 0..1 pseudo-random from three integers
  let h = (a * 73856093) ^ (b * 19349663) ^ (c * 83492791);
  h = (h ^ (h >>> 13)) >>> 0;
  h = (h * 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function hasEnemyNeighbour(game, ownerId, stateId) {
  return (game.adjacency[stateId] || []).some((n) => game.owners[n] && !isFriendlyOwner(game, ownerId, game.owners[n]));
}
function planBotOrders(game, botId) {
  const rules = game.rules, p = game.planned, round = p.round;
  const L = BOT_PLAN_LEVELS[game.difficulty] || BOT_PLAN_LEVELS.normal;
  const me = game.players[botId];
  if (!me || !me.alive) return [];
  const ids = Object.keys(game.owners).map(Number);
  const keySet = new Set(p.keyCities);
  const capitals = new Set(Object.values(game.capitals || {}));
  const mine = ids.filter((i) => game.owners[i] === botId);
  if (!mine.length) return [];
  const T = (i) => game.troops[i] || 0;
  const ownerCount = {};
  ids.forEach((i) => { const o = game.owners[i]; if (o) ownerCount[o] = (ownerCount[o] || 0) + 1; });
  const cands = [];
  for (const src of mine) {
    const avail = T(src) - 1;
    if (avail < 1) continue;
    for (const nb of game.adjacency[src] || []) {
      const o = game.owners[nb];
      const lucky = botHash(round, src, nb);
      if (o === botId || (o && isFriendlyOwner(game, botId, o))) {
        // reinforce: only from a clearly stronger state into a weaker one that
        // is a capital, is threatened by an enemy neighbour, or is a front state
        if (avail < 5 || T(nb) >= T(src)) continue;
        const cap = (o === botId ? game.capitals[botId] === nb : game.capitals[o] === nb);
        const threat = round > rules.protectionRounds && hasEnemyNeighbour(game, botId, nb);
        if (!(cap || threat || T(nb) <= 3)) continue;
        if (lucky > L.reinforce + 0.35) continue;
        const amount = Math.max(1, Math.min(avail, Math.floor(avail * (0.35 + L.reinforce * 0.5))));
        cands.push({ type: "reinforce", from: src, to: nb, amount, score: 3 + (cap ? 7 : 0) + (threat ? 5 : 0) - (T(src) - T(nb)) * 0.05 });
      } else if (!o) {
        // neutral state: capture if we can beat the garrison (A > 1.2 D)
        const D = T(nb);
        const need = Math.max(D + 1, Math.floor((D * 6) / 5) + 1);
        if (need > avail) continue;
        const amount = Math.min(avail, Math.max(need, Math.floor(avail * (0.55 + 0.3 * L.aggression))));
        if (amount * 5 <= D * 6) continue;
        const key = keySet.has(nb);
        let score = 20 + (key ? 24 + 10 * L.keyFocus : 0) + (capitals.has(nb) ? 6 : 0) - amount * 0.2 - (round > 8 ? 6 : 0);
        cands.push({ type: "attack", from: src, to: nb, amount, score });
      } else {
        // enemy state: not allowed in the opening rounds
        if (round <= rules.protectionRounds) continue;
        // Diplomacy: bots honour peace pacts - no attacks on a partner while the pact is in force
        if (p.peace && activePactBetween(p.peace, sideKeyOf(game, botId), sideKeyOf(game, o), round)) continue;
        const D = T(nb);
        const need = Math.max(D + 1, Math.floor((D * 6) / 5) + 1);
        if (need > avail) continue;
        const amount = Math.min(avail, Math.max(need, Math.floor(avail * (0.6 + 0.3 * L.aggression))));
        if (amount * 5 <= D * 6) continue;
        if (lucky > L.aggression + 0.15) continue;              // weaker bots skip some attacks
        const key = keySet.has(nb), cap = capitals.has(nb), weak = ownerCount[o] <= 2;
        const score = 9 + 6 * L.aggression + (key ? 14 + 13 * L.keyFocus : 0) + (cap ? 6 + 7 * L.keyFocus : 0)
          + (weak ? 5 : 0) + Math.min(D, 12) * 0.25 - amount * 0.15;
        cands.push({ type: "attack", from: src, to: nb, amount, score });
      }
    }
  }
  cands.sort((a, b) => b.score - a.score || a.from - b.from || a.to - b.to);
  const maxOrders = Math.min(rules.maxOrders, L.orders);
  const picked = [], used = new Set();
  for (const c of cands) {
    if (picked.length >= maxOrders) break;
    if (used.has(c.from)) continue;
    used.add(c.from);
    picked.push({ type: c.type, from: c.from, to: c.to, amount: c.amount });
  }
  return picked;
}
function botPlanRound(game) {
  const p = game.planned;
  if (!p) return;
  const rules = game.rules;
  // Diplomacy: bot sides may open a pact offer (and answer other bots' offers)
  // before they plan their orders, so a pact already in force is respected.
  if (p.peace) botPactRound(game);
  for (const pl of Object.values(game.players)) {
    if (!pl.isBot || !pl.alive) continue;
    const v = validatePlannedOrders(game, pl.id, planBotOrders(game, pl.id));
    if (v.ok) { p.orders[pl.id] = v.orders; p.locked.add(pl.id); }
    // Shadow War bots: pick a capital in round 1 and spend spies on hidden enemy states
    if (rules.hiddenCapital && p.round === 1 && game.capitals[pl.id] === undefined) {
      const pick = autoPickShadowCapital(game, pl.id);
      if (pick !== undefined) game.capitals[pl.id] = pick;
    }
    if (rules.fog && (p.spiesLeft[pl.id] || 0) > 0) {
      const sideKey = sideKeyOf(game, pl.id);
      const vis = shadowVisibleForSide(game, sideKey);
      const spiedNow = p.spied[sideKey] || {};
      const mine = shadowSideStates(game, sideKey);
      const L = BOT_PLAN_LEVELS[game.difficulty] || BOT_PLAN_LEVELS.normal;
      const cands = [];
      for (const idStr of Object.keys(game.owners)) {
        const id = Number(idStr), o = game.owners[id];
        if (!o || isFriendlyOwner(game, pl.id, o) || vis.has(id)) continue;
        if (Object.prototype.hasOwnProperty.call(spiedNow, id)) continue;
        // only states just beyond the visible ring (two steps from our land) are interesting
        const near = (game.adjacency[id] || []).some((nb) => vis.has(nb));
        if (!near) continue;
        cands.push(id);
      }
      for (const id of cands) {
        if (botHash(p.round + 17, mine[0] || 0, id) > 0.2 + 0.35 * L.aggression) continue;
        const r = shadowSpy(game, pl.id, id);
        if (r.ok) break;
      }
    }
  }
}

// ---------------------------------------------------------------------
// Opening rule + corner spawns + human-like bot AI
// ---------------------------------------------------------------------
function canAttackNow(game, attackerId, toId) {
  const targetOwner = game.owners[toId];
  if (!targetOwner || targetOwner === attackerId) return true;            // unoccupied or own state
  const a = game.players[attackerId], t = game.players[targetOwner];
  if (a && t && a.team === t.team) return true;                           // teammate = reinforce
  return Date.now() - game.startedAt >= PROTECTION_MS;                    // enemy: only after 1:30
}

const BOT_LEVELS = {
  easy:   { think: [2500, 4500], send: 0.5,  aggression: 0.35, mistakes: 0.30, neutralBias: 1.0, margin: 1.25 },
  normal: { think: [1200, 2500], send: 0.7,  aggression: 0.65, mistakes: 0.10, neutralBias: 0.6, margin: 1.15 },
  hard:   { think: [500, 1200],  send: 0.75, aggression: 0.95, mistakes: 0.02, neutralBias: 0.3, margin: 1.08 }
};
const rnd = (a, b) => a + Math.random() * (b - a);
const dist2 = (game, a, b) => Math.hypot(game.countries[a].x - game.countries[b].x, game.countries[a].y - game.countries[b].y);

// Human-like bot: reacts with a delay, expands into empty states early, picks targets it can actually
// beat (weak + close + valuable), defends threatened states, finishes off weak players, and makes the
// occasional mistake on lower difficulties. Called through resolveAttack, so the 1:30 rule applies to it too.
function botTakeTurn(game, botId) {
  const L = BOT_LEVELS[game.difficulty] || BOT_LEVELS.normal, now = Date.now();
  const mem = (game.botMem[botId] = game.botMem[botId] || { nextAt: 0, last: {} });
  if (now < mem.nextAt) return;
  mem.nextAt = now + rnd(L.think[0], L.think[1]);

  const me = game.players[botId];
  const ids = Object.keys(game.owners).map(Number);
  const isFriend = (o) => o && game.players[o] && game.players[o].team === me.team;
  const mine = ids.filter((i) => game.owners[i] === botId);
  if (!mine.length) return;
  const T = (i) => game.troops[i] || 0;
  const enemies = ids.filter((i) => game.owners[i] && !isFriend(game.owners[i]));
  const neutrals = ids.filter((i) => !game.owners[i]);
  const sources = mine.filter((i) => T(i) >= 8 && now - (mem.last[i] || 0) > 3500).sort((a, b) => T(b) - T(a)).slice(0, 5);
  if (!sources.length) return;
  const protectedPhase = now - game.startedAt < PROTECTION_MS;

  // 1) defend: a state of mine that a nearby enemy could take gets reinforced by a safer one
  if (!protectedPhase && Math.random() > L.mistakes) {
    const weak = mine.find((i) => enemies.some((e) => T(e) * 0.7 > T(i) && dist2(game, e, i) < 25));
    const helper = weak !== undefined && sources.find((s) => s !== weak && !enemies.some((e) => T(e) * 0.7 > T(s) * 0.6 && dist2(game, e, s) < 25));
    if (helper !== undefined && helper !== false) { mem.last[helper] = now; return resolveAttack(game, helper, weak, Math.floor(T(helper) * 0.5)); }
  }

  // 2) attack: best (source, target) pair by score. Empty states are the main target early on;
  //    owned enemy states only become options once protection ends (resolveAttack also enforces it).
  const preferEnemy = !protectedPhase && Math.random() < L.aggression;
  const pool = protectedPhase ? neutrals : (preferEnemy ? enemies.concat(neutrals) : neutrals.concat(enemies));
  let best = null, bestScore = -Infinity;
  for (const src of sources) {
    for (const t of pool) {
      if (isFriend(game.owners[t])) continue;
      const need = Math.ceil(T(t) * L.margin) + 2;
      if (T(src) - 1 < need) continue;                          // can't win it yet - never suicide
      const d = dist2(game, src, t);
      let score = -need * 0.15 - d / 6;                         // cheap and close is good
      if (game.owners[t]) {
        score += 5 * (0.5 + L.aggression);                      // players are worth more than empty land
        const left = ids.filter((i) => game.owners[i] === game.owners[t]).length;
        if (left <= 2) score += 8;                              // finish off a nearly-dead player
      } else score += 3 * (1 - L.neutralBias) + 2;
      score += Math.random() * L.mistakes * 25;                 // human-like imperfection
      if (score > bestScore) { bestScore = score; best = { src, t, need }; }
    }
  }
  if (!best) return;                                            // nothing winnable yet: wait and grow
  mem.last[best.src] = now;
  const amount = Math.min(T(best.src) - 1, Math.max(Math.floor(T(best.src) * L.send), best.need));
  resolveAttack(game, best.src, best.t, amount);
}

// Straight-line distance between two territories using their 0-100 map
// percentage coordinates, converted into a travel duration in ms.
function travelTimeMs(game, fromId, toId) {
  const a = game.countries[fromId];
  const b = game.countries[toId];
  const dist = Math.hypot(a.x - b.x, a.y - b.y);
  return Math.max(MIN_TRAVEL_MS, (dist / TRAVEL_SPEED_PCT_PER_SEC) * 1000);
}

function resolveAttack(game, fromId, toId, sendAmount) {
  if (!game || game.phase !== "play") return;
  fromId = Number(fromId);
  toId = Number(toId);
  sendAmount = Math.floor(Number(sendAmount));
  if (!Number.isInteger(fromId) || !Number.isInteger(toId) || !(sendAmount > 0)) return;
  const attackerOwner = game.owners[fromId];
  if (!attackerOwner) return;
  if (!canAttackNow(game, attackerOwner, toId)) return;   // opening rule applies to everyone
  // Border restriction removed: any territory can now attack/reinforce
  // any other territory anywhere on the map, not just adjacent ones.

  sendAmount = Math.min(sendAmount, game.troops[fromId] - 1);
  if (sendAmount <= 0) return;

  // Troops leave the source territory immediately (so they can't be spent
  // twice), but no longer land instantly - they travel for a duration based
  // on real distance, and the attack/reinforce effect only applies on arrival.
  game.troops[fromId] -= sendAmount;

  const duration = travelTimeMs(game, fromId, toId);
  const arrivalAt = Date.now() + duration;

  game.pendingMoves.push({ fromId, toId, sendAmount, attackerOwner, arrivalAt });

  // Let every client in the room animate this move (marching dots), even
  // players who didn't trigger it themselves (other humans, bot moves).
  // Sending the real duration lets the client animate the full flight time
  // instead of a fixed-length animation.
  io.to(game.roomId).emit("troopMove", {
    from: fromId,
    to: toId,
    amount: sendAmount,
    owner: attackerOwner,
    duration
  });
}

// Called when an in-flight move's travel time has elapsed. Whether it's a
// reinforcement or an attack is decided at arrival (not at launch), since
// the target's owner may have changed while the troops were en route.
function applyArrival(game, move) {
  const { fromId, toId, sendAmount, attackerOwner } = move;
  const targetOwner = game.owners[toId];
  const attackerTeam = game.players[attackerOwner]?.team;
  const targetTeam = targetOwner ? game.players[targetOwner]?.team : null;
  const wasReinforce = !!targetOwner && targetTeam === attackerTeam;

  // Opening rule: if the target was captured by an enemy while the troops were in flight and protection
  // is still on, the troops turn back instead of attacking a player.
  if (targetOwner && !wasReinforce && Date.now() - game.startedAt < PROTECTION_MS) {
    if (game.owners[fromId] === attackerOwner) game.troops[fromId] = Math.min(MAX_TROOPS, game.troops[fromId] + sendAmount);
    return;
  }

  if (wasReinforce) {
    game.troops[toId] = Math.min(MAX_TROOPS, (game.troops[toId] || 0) + sendAmount);
  } else {
    const D = game.troops[toId] || 0;
     if (sendAmount > D) {
      setOwner(game, toId, attackerOwner);
      game.troops[toId] = sendAmount - D;
    } else {
      game.troops[toId] = Math.max(0, D - sendAmount);
    }
  }

  io.to(game.roomId).emit("troopArrived", {
    from: fromId,
    to: toId,
    amount: sendAmount,
    owner: attackerOwner,
    reinforce: wasReinforce
  });
}

// Resolves any in-flight moves whose travel time has elapsed.
function processArrivals(game) {
  if (!game.pendingMoves.length) return;
  const now = Date.now();
  const arrived = game.pendingMoves.filter((m) => m.arrivalAt <= now);
  if (!arrived.length) return;
  game.pendingMoves = game.pendingMoves.filter((m) => m.arrivalAt > now);
  arrived.forEach((m) => applyArrival(game, m));
}

function startGameLoop(game) {
  game.interval = setInterval(() => {
    try {
      // growth phase
      for (const tId in game.troops) {
        if (game.owners[tId]) {
          game.troops[tId] = Math.min(MAX_TROOPS, (game.troops[tId] || 0) + GROWTH_PER_TICK);
        }
      }

      // bot AI phase
      Object.values(game.players).forEach((p) => {
        if (p.isBot && p.alive) {
          botTakeTurn(game, p.id);
        }
      });

      // resolve any troops that have finished traveling this tick
      processArrivals(game);

      const result = checkGameOver(game);
      io.to(game.roomId).emit("gameState", serializeState(game));

      if (result) {
        const winnerIds = result.winners.map((p) => p.id);
        if (endGameAndArchive(game, buildGameOverPayload(game, result, null, "conquest"))) {
          recordGameResults(game, { winners: winnerIds, draw: false, reason: "conquest" }).catch(() => {});
        }
      }
    } catch (err) {
      logServerError({ roomId: game && game.roomId, gameMode: game && game.gameMode }, err);
      // One match's tick threw: stop that match and tell its clients so they
      // aren't left on a frozen screen. The rest of the server keeps running.
      try { if (game && game.interval) { clearInterval(game.interval); game.interval = null; } } catch (_) {}
      if (game) {
        game.phase = "over";
        try { io.to(game.roomId).emit("gameError", { message: "This match hit an internal error and was aborted. Return to the menu to start a new one." }); } catch (_) {}
        try { archiveRoom(game.roomId); } catch (_) {}
      }
    }
  }, TICK_MS);
}

// ---- Rules screen phase: v9 has NO auto-start timer. A match with the rules
// handshake starts only when every connected human pressed Ready; bots count
// as always ready. A human who disconnects or leaves before starting drops out
// of the count, so the rest can start without them. Round timers are unaffected.
function connectedHumans(game) {
  return (game.humanSockets || []).filter((s) => s && s.connected && game.players[s.id] && !game.players[s.id].isBot);
}
function rulesProgressPayload(game) {
  const connected = connectedHumans(game);
  const ready = connected.filter((s) => game.rulesReady.has(s.id)).map((s) => s.id);
  return { roomId: game.roomId, phase: game.phase, ready, total: connected.length, connected: connected.map((s) => s.id) };
}
function emitRulesProgress(game) {
  if (!game || game.phase !== "rules") return;
  io.to(game.roomId).emit("rulesProgress", rulesProgressPayload(game));
}
function beginGame(game) {
  if (!game || game.phase !== "rules") return;
  game.phase = "play";
  if (game.rulesTimer) { clearTimeout(game.rulesTimer); game.rulesTimer = null; }
  game.startedAt = Date.now();   // Rapid's 1:30 opening protection starts when play starts
  io.to(game.roomId).emit("rulesBegin", { startedAt: game.startedAt });
  Object.values(game.players).forEach((p) => {
    if (!p.isBot && p.uid) sendPushToUid(p.uid, "Match ready", "Your match is ready - good luck!", { type: "start", roomId: game.roomId });
  });
  if (game.gameMode === "rapid") startGameLoop(game);
  else if (game.planned) startPlannedGame(game);
}

function checkRulesReady(game) {
  if (!game || game.phase !== "rules") return;
  const humans = connectedHumans(game);
  if (humans.length && humans.every((s) => game.rulesReady.has(s.id))) beginGame(game);
}

// A human left (disconnect / leaveGame) before the match began: drop them from
// the ready count and tell everyone still waiting.
function dropHumanFromRules(game, socket) {
  if (!game || game.phase !== "rules") return false;
  const pid = pidOf(socket);
  game.rulesReady.delete(pid);
  if (Array.isArray(game.humanSockets)) game.humanSockets = game.humanSockets.filter((s) => s !== socket && s.id !== pid);
  emitRulesProgress(game);
  checkRulesReady(game);
  return true;
}

function launchGame(roomId, humanSockets, settings, botCount) {
  humanSockets.forEach((s) => { s.data.playerId = s.id; s.join(roomId); });
  const game = createGame(roomId, humanSockets, settings, botCount);
  const flow = humanSockets.length > 0 && humanSockets.every((s) => s.supportsRules);
  game.humanSockets = humanSockets.slice();   // fallback for per-viewer fog state when fetchSockets is unavailable
  humanSockets.forEach((s) => {
    s.emit("matchFound", { roomId, playerId: s.id, state: serializeStateFor(game, s.id), settings: game.settings, rulesFlow: flow, ready: [] });
  });
  if (flow) {
    // v9: no timer. Wait for every connected human to press Ready (bots are always ready).
    emitRulesProgress(game);
  } else {
    // legacy clients without a rules screen: start right away
    game.rulesTimer = setTimeout(() => beginGame(game), 100);
  }
  return game;
}

// ---------------------------------------------------------------------
// Quick matchmaking queue - only players with IDENTICAL choices are matched.
// Bots are never added without permission: after 30 s each waiting player is
// offered "Keep waiting" or "Add bots & start".
// ---------------------------------------------------------------------
function quickKey(s) {
  return [s.gameMode, s.players, s.countries, s.map, s.difficulty].join("|");
}

function broadcastQueues() {
  for (const key in quickQueues) {
    const b = quickQueues[key];
    b.entries.forEach((s, i) => s.emit("queueUpdate", {
      key, settings: b.settings, count: b.entries.length, position: i + 1,
      needed: b.settings.players, waitMs: QUICK_MATCH_WAIT_MS
    }));
  }
}

function armQueueOffer(b) {
  if (b.timer) clearTimeout(b.timer);
  b.timer = setTimeout(() => {
    b.timer = null;
    if (!b.entries.length) { delete quickQueues[b.key]; return; }
    b.entries.forEach((s) => s.emit("queueOffer", {
      key: b.key, settings: b.settings, count: b.entries.length,
      needed: b.settings.players, seconds: Math.round(QUICK_MATCH_WAIT_MS / 1000)
    }));
    armQueueOffer(b);
  }, QUICK_MATCH_WAIT_MS);
}

function removeFromQueue(socket, quiet) {
  let changed = false;
  for (const key in quickQueues) {
    const b = quickQueues[key];
    const i = b.entries.indexOf(socket);
    if (i < 0) continue;
    b.entries.splice(i, 1);
    changed = true;
    if (!b.entries.length) { if (b.timer) clearTimeout(b.timer); delete quickQueues[key]; }
  }
  if (changed && !quiet) broadcastQueues();
}

function newRoomId(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function launchFromQueue(b, settings) {
  const take = b.entries.slice(0, settings.players);
  b.entries = b.entries.slice(take.length);
  if (!b.entries.length) { if (b.timer) clearTimeout(b.timer); delete quickQueues[b.key]; }
  else armQueueOffer(b);
  const botCount = Math.max(0, settings.players - take.length);
  launchGame(newRoomId("room"), take, Object.assign({}, settings), botCount);
  broadcastQueues();
}

// ---------------------------------------------------------------------
// Custom match lobbies - host controls every setting; the server validates
// every change and rejects changes from anyone else.
// ---------------------------------------------------------------------
function generateLobbyCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no ambiguous chars
  let code;
  do {
    code = Array.from({ length: 5 }, () => chars[Math.floor(Math.random() * chars.length)]).join("");
  } while (customLobbies[code]);
  return code;
}

function lobbySummary(lobby) {
  const s = lobby.settings;
  return {
    code: lobby.code,
    hostId: lobby.hostId,
    settings: Object.assign({}, s),
    // legacy fields kept so older clients still render the lobby
    maxPlayers: s.players,
    mode: s.format,
    teamSize: s.teamSize,
    players: lobby.sockets.map((sock) => ({ id: sock.id, name: sock.displayName || "Player" }))
  };
}

function broadcastLobby(lobby) {
  io.to(`lobby-${lobby.code}`).emit("customLobbyUpdate", lobbySummary(lobby));
}

function removeSocketFromLobby(socket) {
  const code = socket.customLobbyCode;
  if (!code) return;
  const lobby = customLobbies[code];
  if (!lobby) { socket.customLobbyCode = null; return; }

  lobby.sockets = lobby.sockets.filter((s) => s.id !== socket.id);
  socket.leave(`lobby-${code}`);
  socket.customLobbyCode = null;

  if (lobby.sockets.length === 0) {
    delete customLobbies[code];
    return;
  }
  if (lobby.hostId === socket.id) {
    lobby.hostId = lobby.sockets[0].id; // hand off host to next player
  }
  broadcastLobby(lobby);
}

// ---- Trade helpers (shared by the relay handlers; ownership is only ever
// changed on the server) ----
function tradeSpareOf(game, pid, tradedIds) {
  return Object.keys(game.owners).map(Number)
    .filter((t) => game.owners[t] === pid && !tradedIds.includes(t))
    .reduce((a, t) => a + Math.max(0, (game.troops[t] || 0) - 1), 0);
}
function tradeValidationError(game, offer) {
  if (!offer) return "The offer is no longer available.";
  if (Date.now() - offer.ts > TRADE_TTL_MS) return "The offer expired.";
  const from = game.players[offer.from], to = game.players[offer.to];
  if (!from || !from.alive || !to || !to.alive) return "A player is no longer in the match.";
  if (offer.give.some((t) => game.owners[t] !== offer.from) || offer.get.some((t) => game.owners[t] !== offer.to)) {
    return "The states changed hands - offer no longer valid.";
  }
  if (!offer.give.length && !offer.get.length && !offer.giveTroops && !offer.getTroops) return "Empty offer.";
  const count = (pid) => Object.values(game.owners).filter((o) => o === pid).length;
  if (count(offer.from) - offer.give.length + offer.get.length < 1 ||
      count(offer.to) - offer.get.length + offer.give.length < 1) {
    return "A player must keep at least one state.";
  }
  if (offer.giveTroops > tradeSpareOf(game, offer.from, offer.give)) return "The offerer doesn't have that many spare troops.";
  if (offer.getTroops > tradeSpareOf(game, offer.to, offer.get)) return "The other player doesn't have that many spare troops.";
  return null;
}
function tradeBotValue(game, ids, extraTroops) {
  return ids.reduce((s, i) => s + 10 + (game.troops[i] || 0), 0) + (extraTroops || 0);
}
// Bots answer for themselves on the server now (no client-side bot proxy).
function botTradeDecision(game, offer) {
  if (tradeValidationError(game, offer)) return false;
  const need = { easy: 0.7, normal: 0.9, hard: 1.15 }[game.difficulty] || 0.9;
  const offered = tradeBotValue(game, offer.give, offer.giveTroops);
  const asked = tradeBotValue(game, offer.get, offer.getTroops);
  const asksForSomething = !!(offer.get.length || offer.getTroops);
  const givesSomething = !!(offer.give.length || offer.giveTroops);
  if (asksForSomething && offered < asked * need) return false;
  if (!givesSomething && asksForSomething) return false;
  return true;
}
// Release a player's states to neutral and mark them out (surrender / leave /
// disconnect all share this). Stats are kept: what they took still counts.
function releasePlayerFromBoard(game, pid) {
  for (const tId in game.owners) {
    if (game.owners[tId] === pid) setOwner(game, tId, null);
  }
  const pl = game.players[pid];
  if (pl) pl.alive = false;
  if (game.planned) {
    delete game.planned.orders[pid];
    game.planned.locked.delete(pid);
    if (game.capitals) delete game.capitals[pid];
  }
}
function recordDepartureLoss(game, pid) {
  if (!game || game.phase !== "play") return;
  recordGameResults(game, { only: [pid], winners: [], draw: false, reason: "left" }).catch(() => {});
}

// ---- Push notifications (FCM on Android, APNs on iOS) ----
// The client registers its device token once it is signed in; the server stores
// it under users/{uid}/pushToken and sends generic, non-secret alerts. Without
// FIREBASE_SERVICE_ACCOUNT on the host this is a silent no-op (the game runs).
async function sendPushToUid(uid, title, body, data) {
  const admin = firebaseState.admin, db = firebaseState.db;
  if (!admin || !db || !uid) return false;
  try {
    const snap = await db.ref("users/" + uid + "/pushToken").get();
    const token = snap && snap.val();
    if (!token) return false;
    await admin.messaging().send({ token, notification: { title, body }, data: data || {} });
    return true;
  } catch (e) {
    console.error("push failed for", uid, e && e.message);
    return false;
  }
}
function pushToPlayer(game, pid, title, body, data) {
  const p = game && game.players && game.players[pid];
  if (!p || p.isBot || !p.uid) return Promise.resolve(false);
  return sendPushToUid(p.uid, title, body, data);
}
function pushToSides(game, sides, title, body, data) {
  const want = [...new Set(sides)];
  const pids = Object.values(game.players).filter((p) => !p.isBot && p.uid && want.includes(sideKeyOf(game, p.id))).map((p) => p.id);
  return Promise.all(pids.map((pid) => sendPushToUid(game.players[pid].uid, title, body, data)));
}

io.on("connection", (socket) => {
  // ---- Firebase identity: the client sends its ID token on login / reconnect.
  // Only a verified token gives the socket a uid, and only that uid can have
  // results written for it. An empty/invalid token clears the identity.
  socket.on("auth", async (payload) => {
    // Game creation waits for any in-flight verification (auth is always sent
    // before findMatch/startCustomMatch), so a fast click cannot start a match
    // before the verified uid is attached.
    let release;
    const pending = new Promise((r) => { release = r; });
    socket.__authPending = pending;
    try {
      const idToken = payload && typeof payload.idToken === "string" ? payload.idToken : null;
      socket.__authSeq = (socket.__authSeq || 0) + 1;
      const seq = socket.__authSeq;
      if (!idToken) {
        socket.data.uid = null; socket.uid = null;
        socket.emit("authResult", { ok: false });
        return;
      }
      const decoded = await verifyFirebaseToken(idToken);
      if (seq !== socket.__authSeq) return;   // superseded by a newer auth event
      if (decoded && decoded.uid) {
        socket.data.uid = decoded.uid; socket.uid = decoded.uid;
        socket.emit("authResult", { ok: true, uid: decoded.uid });
      } else {
        socket.data.uid = null; socket.uid = null;
        socket.emit("authResult", { ok: false });
      }
    } finally {
      release();
      if (socket.__authPending === pending) socket.__authPending = null;
    }
  });
  async function waitForSocketAuth(s) {
    const pending = s.__authPending;
    if (pending) { try { await pending; } catch (e) {} }
  }
  // Auth may still be in flight when resumeGame arrives (the client can emit it
  // before the id token is verified). Wait briefly for the verified uid instead
  // of rejecting with "session expired".
  async function waitForUid(s, timeoutMs) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (s.uid) return s.uid;
      await new Promise((r) => setTimeout(r, 100));
    }
    return s.uid;
  }

  // ---- Device push tokens (FCM/APNs) ----
  // The native app calls these after it obtains a token; the server stores the
  // token against the signed-in uid and uses it for live match alerts.
  socket.on("registerPush", safeHandler(socket, async (payload) => {
    await waitForSocketAuth(socket);
    const token = payload && typeof payload.token === "string" ? payload.token : null;
    if (!socket.uid || !token || token.length > 500) return;
    if (firebaseState.db) {
      try { await firebaseState.db.ref("users/" + socket.uid + "/pushToken").set(token); }
      catch (e) { console.error("registerPush failed:", e && e.message); }
    }
  }));

  socket.on("unregisterPush", safeHandler(socket, async () => {
    await waitForSocketAuth(socket);
    if (socket.uid && firebaseState.db) {
      try { await firebaseState.db.ref("users/" + socket.uid + "/pushToken").set(null); }
      catch (e) { console.error("unregisterPush failed:", e && e.message); }
    }
  }));

  // ---- Solo vs bots and Quick Match ----
  socket.on("findMatch", async (payload) => {
    await waitForSocketAuth(socket);
    const raw = payload && typeof payload === "object" ? payload : {};
    socket.displayName = cleanName(raw.displayName);
    socket.supportsRules = !!raw.rulesFlow;
    removeSocketFromLobby(socket);
    removeFromQueue(socket, true);

    if (raw.soloMode) {
      const requestedSolo = raw.gameMode !== undefined && raw.gameMode !== null ? raw.gameMode : "rapid";
      if (!modeAvailable(requestedSolo)) { socket.emit("setupError", { message: "That game mode is not available yet." }); return; }
      let bots = Math.floor(Number(raw.bots));
      if (!Number.isFinite(bots)) bots = 3;
      bots = Math.max(1, Math.min(5, bots));
      if (requestedSolo === "diplomacy") bots = Math.max(2, bots);   // Diplomacy needs at least 3 sides
      const settings = sanitizeSettings({
        gameMode: requestedSolo, format: "ffa", teamSize: 2, players: bots + 1,
        countries: raw.countries, map: raw.map, difficulty: raw.difficulty, bots, pacts: raw.pacts
      }, { minPlayers: 2 });
      if (!settings) { socket.emit("setupError", { message: "That game mode is not available yet." }); return; }
      settings.bots = bots;
      settings.solo = true;
      launchGame(newRoomId("room"), [socket], settings, bots);
      return;
    }

    const requested = raw.gameMode !== undefined && raw.gameMode !== null ? raw.gameMode : "rapid";
    if (!modeAvailable(requested)) { socket.emit("queueError", { message: "That game mode is not available yet." }); return; }
    // Quick Match is always Free For All; Diplomacy therefore needs 3-6 players
    // (a request for 2 players is moved up to the nearest valid total, 3).
    const settings = sanitizeSettings({
      gameMode: requested,
      format: "ffa", teamSize: 2,
      players: raw.players !== undefined ? raw.players : raw.maxPlayers,
      countries: raw.countries, map: raw.map, difficulty: raw.difficulty, pacts: raw.pacts
    }, { minPlayers: 2 });
    if (!settings) { socket.emit("queueError", { message: "That game mode is not available yet." }); return; }

    const key = quickKey(settings);
    const b = quickQueues[key] || (quickQueues[key] = { key, settings: Object.assign({}, settings), entries: [], timer: null });
    if (b.entries.includes(socket)) { broadcastQueues(); return; }
    b.entries.push(socket);
    if (b.entries.length >= b.settings.players) {
      launchFromQueue(b, b.settings);
    } else {
      broadcastQueues();
      if (!b.timer) armQueueOffer(b);
    }
  });

  // Wait or accept bots after the 30 s offer. Bots are never added without this.
  socket.on("queueChoice", (payload) => {
    const choice = payload && payload.choice;
    for (const key in quickQueues) {
      const b = quickQueues[key];
      const i = b.entries.indexOf(socket);
      if (i < 0) continue;
      if (choice === "bots") {
        b.entries.splice(i, 1);
        if (!b.entries.length) { if (b.timer) clearTimeout(b.timer); delete quickQueues[key]; }
        else armQueueOffer(b);
        const settings = Object.assign({}, b.settings);
        const botCount = Math.max(0, settings.players - 1);
        launchGame(newRoomId("room"), [socket], settings, botCount);
        broadcastQueues();
      } else {
        socket.emit("queueWaiting", { key, count: b.entries.length, needed: b.settings.players });
      }
      return;
    }
  });

  socket.on("cancelQueue", () => {
    removeFromQueue(socket);
    socket.emit("queueLeft", {});
  });

  // ---- Rules screen acknowledged ----
  socket.on("rulesReady", (payload) => {
    const roomId = payload && payload.roomId;
    const game = rooms[roomId];
    if (!game || game.phase !== "rules" || !game.players[pidOf(socket)] || game.players[pidOf(socket)].isBot) return;
    game.rulesReady.add(pidOf(socket));
    emitRulesProgress(game);     // everyone sees "x/y ready"
    checkRulesReady(game);       // starts only when every connected human is ready
    // Live nudge to the other players while the match is still waiting.
    if (game.phase === "rules" && connectedHumans(game).some((s) => !game.rulesReady.has(pidOf(socket)))) {
      const sides = [...new Set(Object.values(game.players).filter((p) => !p.isBot && p.uid && p.id !== pidOf(socket)).map((p) => sideKeyOf(game, p.id)))];
      pushToSides(game, sides, "A player is ready", "Someone pressed Ready - open State Conquest.", { type: "ready", roomId: game.roomId });
    }
  });

  // ---- Custom match: create a private lobby with a shareable code ----
  socket.on("createCustomMatch", (payload) => {
    const raw = payload && typeof payload === "object" ? payload : {};
    socket.displayName = cleanName(raw.displayName);
    socket.supportsRules = !!raw.rulesFlow;
    removeSocketFromLobby(socket);
    removeFromQueue(socket);

    const settings = sanitizeSettings(raw.settings || raw, { minPlayers: 2, defaultBots: 1 });
    if (!settings) { socket.emit("customMatchError", { message: "That game mode is not available yet." }); return; }
    const code = generateLobbyCode();
    const lobby = { code, hostId: socket.id, settings, sockets: [socket] };
    customLobbies[code] = lobby;
    socket.customLobbyCode = code;
    socket.join(`lobby-${code}`);
    socket.emit("customMatchCreated", lobbySummary(lobby));
  });

  // ---- Custom match: join an existing lobby by code ----
  socket.on("joinCustomMatch", (payload) => {
    const raw = payload && typeof payload === "object" ? payload : {};
    socket.displayName = cleanName(raw.displayName);
    socket.supportsRules = !!raw.rulesFlow;
    let code = (raw.code || "").toString().trim().toUpperCase();
    const lobby = customLobbies[code];

    if (!lobby) {
      socket.emit("customMatchError", { message: "No match found with that code." });
      return;
    }
    if (lobby.sockets.find((s) => s.id === socket.id)) return; // already in it
    if (lobby.sockets.length >= lobby.settings.players) {
      socket.emit("customMatchError", { message: "That match is already full." });
      return;
    }
    // 18 countries is only offered for up to 4 players: joining as the 5th
    // automatically moves the lobby to the 24-country set.
    if (lobby.settings.countries === 18 && lobby.sockets.length >= 4) {
      lobby.settings = sanitizeSettings(Object.assign({}, lobby.settings, { countries: 24 }), { minPlayers: 2 });
    }

    removeSocketFromLobby(socket); // leave any previous lobby first
    removeFromQueue(socket);
    lobby.sockets.push(socket);
    socket.customLobbyCode = code;
    socket.join(`lobby-${code}`);
    broadcastLobby(lobby);
  });

  // ---- Custom match: host-only settings change (mode, format, teams, players, countries, map, bots) ----
  socket.on("updateCustomMatch", (payload) => {
    const raw = payload && typeof payload === "object" ? payload : {};
    const code = (raw.code || "").toString().trim().toUpperCase();
    const lobby = customLobbies[code];
    if (!lobby) { socket.emit("customMatchError", { message: "That lobby no longer exists." }); return; }
    if (lobby.hostId !== socket.id) {
      socket.emit("customMatchError", { message: "Only the host can change match settings." });
      return;
    }
    const humans = lobby.sockets.length;
    const merged = Object.assign({}, lobby.settings, raw.settings && typeof raw.settings === "object" ? raw.settings : {});
    const next = sanitizeSettings(merged, { minPlayers: Math.max(2, humans), defaultBots: lobby.settings.bots });
    if (!next) { socket.emit("customMatchError", { message: "That game mode is not available yet." }); return; }
    lobby.settings = next;
    broadcastLobby(lobby);
  });

  // ---- Custom match: host starts; exactly the requested number of bots is added ----
  socket.on("startCustomMatch", async (payload) => {
    await waitForSocketAuth(socket);
    const raw = payload && typeof payload === "object" ? payload : {};
    const code = (raw.code || "").toString().trim().toUpperCase();
    const lobby = customLobbies[code];
    if (!lobby) return;
    if (lobby.hostId !== socket.id) {
      socket.emit("customMatchError", { message: "Only the host can start the match." });
      return;
    }
    const s = lobby.settings;
    const humans = lobby.sockets.slice();
    const bots = Math.max(0, Math.min(s.bots, s.players - humans.length));
    const total = humans.length + bots;
    // Diplomacy needs at least 3 sides: FFA 3-6 players, Team Up only 3 teams of 2 (6 players).
    // Checked first so the player gets the Diplomacy-specific message instead of the generic one.
    if (s.gameMode === "diplomacy") {
      const sides = sidesCountFor(s.format, s.teamSize, total);
      if (total < 3 || sides < 3) {
        socket.emit("customMatchError", { message: s.format === "teams" ? "Diplomacy Team Up needs 3 teams of 2 (6 players). Adjust the bots or wait for more players." : "Diplomacy needs at least 3 sides — wait for someone to join or add bots." });
        return;
      }
    }
    if (total < 2) {
      socket.emit("customMatchError", { message: "Need at least 2 players — wait for someone to join or add a bot." });
      return;
    }
    if (s.format === "teams" && (total % s.teamSize !== 0 || total < s.teamSize * 2)) {
      socket.emit("customMatchError", { message: `Team Up needs a total player count that is a multiple of ${s.teamSize} (at least 2 teams). Adjust the bots to start.` });
      return;
    }

    humans.forEach((sock) => { sock.customLobbyCode = null; sock.leave(`lobby-${code}`); });
    delete customLobbies[code];
    const gameSettings = Object.assign({}, s, { players: total });
    launchGame(newRoomId(`room-${code}`), humans, gameSettings, bots);
  });

  socket.on("leaveCustomMatch", () => {
    removeSocketFromLobby(socket);
  });

  // Relocate/resolve after a surrender: same board treatment as leaving, but
  // the socket stays in the room so the player can keep spectating.
  function afterPlayerSurrender(game, roomId, socketId) {
    const me = game.players[socketId];
    if (!me || !me.alive) return;
    releasePlayerFromBoard(game, socketId);
    recordDepartureLoss(game, socketId);
    if (game.planned) {
      const ended = plannedAfterDeparture(game);
      if (!ended) emitGameState(game);
      return;
    }
    const result = checkGameOver(game);
    io.to(roomId).emit("gameState", serializeState(game));
    if (result) {
      const winnerIds = result.winners.map((p) => p.id);
      if (endGameAndArchive(game, buildGameOverPayload(game, result, null, "conquest"))) {
        recordGameResults(game, { winners: winnerIds, draw: false, reason: "conquest" }).catch(() => {});
      }
    }
  }

  // ---- Surrender (the player is recorded as a loss right away) ----
  socket.on("surrender", safeHandler(socket, (payload) => {
    const roomId = payload && payload.roomId;
    const game = rooms[roomId];
    if (!game || game.phase !== "play" || !game.players[pidOf(socket)]) return;
    afterPlayerSurrender(game, roomId, pidOf(socket));
  }));

  // ---- Player voluntarily leaves an in-progress game (stays connected) ----
  socket.on("leaveGame", safeHandler(socket, (payload) => {
    const roomId = payload && payload.roomId;
    const game = rooms[roomId];
    if (!game) return;
    if (game.phase !== "play") { socket.leave(roomId); return; }   // already finished: just drop the seat
    if (!game.players[pidOf(socket)]) return;

    // release their territories to neutral, same treatment as a disconnect,
    // but the game keeps running for everyone else
    releasePlayerFromBoard(game, pidOf(socket));
    socket.leave(roomId);

    if (game.phase === "rules") {
      dropHumanFromRules(game, socket);   // no longer counted; the rest may now start
      return;
    }
    recordDepartureLoss(game, pidOf(socket));

    if (game.planned) {
      const ended = plannedAfterDeparture(game);
      if (!ended) emitGameState(game);
      return;
    }

    const result = checkGameOver(game);
    io.to(roomId).emit("gameState", serializeState(game));
    if (result) {
      const winnerIds = result.winners.map((p) => p.id);
      if (endGameAndArchive(game, buildGameOverPayload(game, result, null, "conquest"))) {
        recordGameResults(game, { winners: winnerIds, draw: false, reason: "conquest" }).catch(() => {});
      }
    }
  }));

  // ---- In-game attack/reinforce ----
  socket.on("attack", safeHandler(socket, (payload) => {
    const { roomId, from, to, amount } = payload && typeof payload === "object" ? payload : {};
    const game = rooms[roomId];
    if (!game || game.phase !== "play") return;
    const me = game.players[pidOf(socket)];
    if (!me || !me.alive) return;
    if (game.owners[from] !== pidOf(socket)) return;
    if (isPlannedMode(game.gameMode)) return;   // planned modes only move troops through round orders
    resolveAttack(game, from, to, amount);
  }));

  // ---- Planned-order modes: submit / lock a round's orders ----
  // Orders are validated against the live board, kept secret until the round
  // resolves, and re-validated when the round resolves (so trades or earlier
  // events can't slip an illegal order through).
  socket.on("submitOrders", safeHandler(socket, (payload) => {
    const { roomId, orders, lock } = payload && typeof payload === "object" ? payload : {};
    const game = rooms[roomId];
    const p = game && game.planned;
    if (!game || !p || game.phase !== "play" || p.resolving) return;
    const me = game.players[pidOf(socket)];
    if (!me || !me.alive) { socket.emit("ordersRejected", { message: "You are eliminated and cannot give orders." }); return; }
    const v = validatePlannedOrders(game, pidOf(socket), orders || []);
    if (!v.ok) { socket.emit("ordersRejected", { message: v.message }); return; }
    p.orders[pidOf(socket)] = v.orders;
    if (lock) p.locked.add(pidOf(socket));
    socket.emit("ordersAccepted", { orders: v.orders, locked: p.locked.has(pidOf(socket)), round: p.round });
    io.to(roomId).emit("ordersStatus", {
      round: p.round,
      locked: [...p.locked].filter((pid) => game.players[pid] && game.players[pid].alive),
      submitted: Object.keys(p.orders).filter((pid) => game.players[pid] && game.players[pid].alive)
    });
    maybeAutoResolve(game);
  }));

  // Lock in whatever was submitted (possibly nothing -> pass the round).
  socket.on("lockOrders", safeHandler(socket, (payload) => {
    const { roomId } = payload && typeof payload === "object" ? payload : {};
    const game = rooms[roomId];
    const p = game && game.planned;
    if (!game || !p || game.phase !== "play" || p.resolving) return;
    const me = game.players[pidOf(socket)];
    if (!me || !me.alive) return;
    const v = validatePlannedOrders(game, pidOf(socket), p.orders[pidOf(socket)] || []);
    p.orders[pidOf(socket)] = v.ok ? v.orders : [];
    p.locked.add(pidOf(socket));
    socket.emit("ordersAccepted", { orders: p.orders[pidOf(socket)], locked: true, round: p.round });
    io.to(roomId).emit("ordersStatus", {
      round: p.round,
      locked: [...p.locked].filter((pid) => game.players[pid] && game.players[pid].alive),
      submitted: Object.keys(p.orders).filter((pid) => game.players[pid] && game.players[pid].alive)
    });
    maybeAutoResolve(game);
  }));

  // ---- Shadow War: spies (free actions, 3 per player per match) ----
  socket.on("spyState", safeHandler(socket, (payload) => {
    const { roomId, state: stateId } = payload && typeof payload === "object" ? payload : {};
    const game = rooms[roomId];
    if (!game || !game.planned || game.phase !== "play") { socket.emit("spyResult", { ok: false, message: "Spies are only available in Shadow War." }); return; }
    const r = shadowSpy(game, pidOf(socket), stateId);
    if (!r.ok) { socket.emit("spyResult", { ok: false, message: r.message }); return; }
    socket.emit("spyResult", { ok: true, state: r.state, count: r.count, spiesLeft: r.spiesLeft });
    // the spy's side (and nobody else) learns the count through its gameState
    emitGameState(game);
  }));

  // ---- Shadow War: secret capital choice during round 1 ----
  socket.on("chooseCapital", safeHandler(socket, (payload) => {
    const { roomId, state: stateId } = payload && typeof payload === "object" ? payload : {};
    const game = rooms[roomId];
    if (!game || !game.planned || game.phase !== "play") { socket.emit("capitalResult", { ok: false, action: "choose", message: "Capitals are only chosen in Shadow War." }); return; }
    const r = shadowChooseCapital(game, pidOf(socket), stateId);
    if (!r.ok) { socket.emit("capitalResult", { ok: false, action: "choose", message: r.message }); return; }
    socket.emit("capitalResult", { ok: true, action: "choose", state: r.state });
    // own side sees the choice; enemies get no capital information
    emitGameState(game);
  }));

  // ---- Mastermind / Diplomacy: move your capital once per match (free action) ----
  socket.on("moveCapital", safeHandler(socket, (payload) => {
    const { roomId, state: stateId } = payload && typeof payload === "object" ? payload : {};
    const game = rooms[roomId];
    if (!game || !game.planned || game.phase !== "play") { socket.emit("capitalResult", { ok: false, action: "move", message: "You can only move your capital during a planned round." }); return; }
    const r = moveCapital(game, pidOf(socket), stateId);
    if (!r.ok) { socket.emit("capitalResult", { ok: false, action: "move", message: r.message }); return; }
    socket.emit("capitalResult", { ok: true, action: "move", state: r.state, from: r.from });
    emitGameState(game);
  }));

  // ---- Diplomacy: peace pacts (propose / accept / decline) ----
  // Proposals are answered by any member of the receiving side; a proposal
  // addressed to a bot-controlled side is answered at once, deterministically.
  // Only the two sides involved learn about proposals, signings and expiries -
  // breaches are announced to everyone through the round result.
  socket.on("proposePact", safeHandler(socket, (payload) => {
    const { roomId, side } = payload && typeof payload === "object" ? payload : {};
    const game = rooms[roomId];
    if (!game || !game.planned || game.phase !== "play") { socket.emit("pactResult", { ok: false, action: "propose", message: "Peace pacts are only available in Diplomacy." }); return; }
    const r = proposePact(game, pidOf(socket), side);
    if (!r.ok) { socket.emit("pactResult", { ok: false, action: "propose", message: r.message }); return; }
    const prop = r.proposal;
    socket.emit("pactResult", { ok: true, action: "propose", id: prop.id, to: prop.to, round: prop.round });
    emitToSides(game, [prop.from, prop.to], "pactUpdate", { t: "proposed", id: prop.id, from: prop.from, to: prop.to, by: prop.by, round: prop.round, bot: !!game.players[pidOf(socket)].isBot });
    pushToSides(game, [prop.to], "Peace proposal", "You received a peace proposal - open State Conquest.", { type: "pact", roomId });
    botPactDecisions(game);        // bots answer immediately (no-op when no bot side is addressed)
    emitGameState(game);
  }));

  socket.on("respondPact", safeHandler(socket, (payload) => {
    const { roomId, id, accept } = payload && typeof payload === "object" ? payload : {};
    const game = rooms[roomId];
    if (!game || !game.planned || game.phase !== "play") { socket.emit("pactResult", { ok: false, action: "respond", message: "Peace pacts are only available in Diplomacy." }); return; }
    const r = respondPact(game, pidOf(socket), id, !!accept);
    if (!r.ok) { socket.emit("pactResult", { ok: false, action: "respond", message: r.message }); return; }
    const pr = r.proposal;
    const ev = r.accepted
      ? { t: "signed", id: r.pact.id, a: pr.a, b: pr.b, startRound: r.startRound, endRound: r.endRound, accepted: true }
      : { t: "declined", id: pr.id, a: pr.a, b: pr.b, accepted: false };
    socket.emit("pactResult", Object.assign({ ok: true, action: "respond" }, ev));
    emitToSides(game, [pr.a, pr.b], "pactUpdate", ev);
    emitGameState(game);
  }));

  // ---- State trading (fully server-authoritative relay) ----
  // The server validates and stores every offer, delivers it to the receiver,
  // answers on behalf of bots, handles cancel / decline / expiry, and performs
  // the ownership swap. The browser no longer reads or writes Firebase "trades/".
  const toIdList = (a, game) => [...new Set((Array.isArray(a) ? a : a ? Object.values(a) : [])
    .map(Number).filter((n) => Number.isInteger(n) && n >= 0 && game.owners[n] !== undefined))];
  const clearTradeTimer = (offer) => {
    if (offer && offer.timer) { clearTimeout(offer.timer); offer.timer = null; }
    if (offer && offer.botTimer) { clearTimeout(offer.botTimer); offer.botTimer = null; }
  };
  const dropTradeOffer = (game, offer) => {
    clearTradeTimer(offer);
    if (game.tradeOffers[offer.offerId] === offer) delete game.tradeOffers[offer.offerId];
  };
  const emitTradeUpdate = (offer, status, reason) => {
    io.to(offer.from).to(offer.to).emit("tradeUpdate", {
      offerId: offer.offerId, status, from: offer.from, to: offer.to, reason: reason || null
    });
  };

  // Validate and perform an accepted swap. Returns { ok:true } or { ok:false, reason }.
  // The troops that are standing on each state go with it to the new owner, who
  // can now command that state (attack from it, reinforce it) - and enemies
  // attacking it now fight those troops. Extra troops come from each player's
  // OTHER states, always leaving at least 1 troop on every state they keep.
  function acceptTrade(game, offer) {
    const err = tradeValidationError(game, offer);
    if (err) return { ok: false, reason: err };
    const keptOf = (pid, tradedIds) => Object.keys(game.owners).map(Number).filter((t) => game.owners[t] === pid && !tradedIds.includes(t));
    const takeTroops = (pid, tradedIds, n) => {          // draw n troops from the strongest kept states first
      keptOf(pid, tradedIds).sort((a, b) => game.troops[b] - game.troops[a]).forEach((t) => {
        const take = Math.min(n, Math.max(0, game.troops[t] - 1)); game.troops[t] -= take; n -= take;
      });
    };
    takeTroops(offer.from, offer.give, offer.giveTroops);
    takeTroops(offer.to, offer.get, offer.getTroops);

    // Troops travel with their owner's army: the troops that were on the states
    // `from` gave away move to the states `from` receives, and vice-versa.
    // With several states on a side the incoming army is split evenly (min 1 each).
    // A gift (one side empty) has nothing to swap, so troops simply stay on the state.
    const sum = (ids) => ids.reduce((a, t) => a + (game.troops[t] || 0), 0);
    const fromArmy = sum(offer.give), toArmy = sum(offer.get);
    const spread = (ids, total) => {
      const base = Math.max(1, Math.floor(total / ids.length));
      ids.forEach((t, i) => { game.troops[t] = Math.min(MAX_TROOPS, i === 0 ? Math.max(1, total - base * (ids.length - 1)) : base); });
    };
    const swapTroops = offer.give.length > 0 && offer.get.length > 0;
    offer.give.forEach((t) => { setOwner(game, t, offer.to); });
    offer.get.forEach((t) => { setOwner(game, t, offer.from); });
    if (swapTroops) {
      spread(offer.get, fromArmy);    // states now owned by the offerer receive the offerer's old troops
      spread(offer.give, toArmy);     // states now owned by the receiver receive the receiver's old troops
    }
    // Deliver the extra troops: to the states the receiving player just got, or - if they got none - to their weakest state.
    const deliver = (pid, ids, n) => {
      if (!n) return;
      let dest = ids.length ? ids : [Object.keys(game.owners).map(Number).filter((t) => game.owners[t] === pid).sort((a, b) => game.troops[a] - game.troops[b])[0]];
      dest = dest.filter((t) => t !== undefined);
      if (!dest.length) return;
      const base = Math.floor(n / dest.length);
      dest.forEach((t, i) => { game.troops[t] = Math.min(MAX_TROOPS, game.troops[t] + base + (i === 0 ? n - base * dest.length : 0)); });
    };
    deliver(offer.to, offer.give, offer.giveTroops);       // offerer's troops -> receiver
    deliver(offer.from, offer.get, offer.getTroops);       // receiver's troops -> offerer
    if (game.planned) {
      ensureCapitals(game, null);                           // a traded-away capital moves to the strongest kept state
      cancelOrdersForTradedStates(game, offer.give.concat(offer.get));
    }
    return { ok: true };
  }

  function finishAcceptedTrade(game, offer) {
    const res = acceptTrade(game, offer);
    if (!res.ok) {
      io.to(offer.from).to(offer.to).emit("tradeResult", { offerId: offer.offerId, accepted: false, reason: res.reason });
      return;
    }
    emitGameState(game);
    io.to(game.roomId).emit("tradeResult", {
      offerId: offer.offerId, accepted: true,
      from: offer.from, to: offer.to, give: offer.give, get: offer.get, giveTroops: offer.giveTroops, getTroops: offer.getTroops
    });
  }

  socket.on("tradeOffer", (payload) => {
    const raw = payload && typeof payload === "object" ? payload : {};
    const { roomId, offerId, from, to, give, get, giveTroops, getTroops } = raw;
    const game = rooms[roomId];
    if (!game || game.phase !== "play" || !offerId || from !== pidOf(socket)) return;
    if (typeof offerId !== "string" || offerId.length > 100) return;
    if (!game.players[from] || !game.players[from].alive || !game.players[to] || !game.players[to].alive || from === to) return;
    if (game.rules && game.rules.noTrading) {
      socket.emit("tradeResult", { offerId, accepted: false, reason: "Trading is not allowed in Shadow War." });
      return;
    }
    if (game.tradeOffers[offerId]) return;   // duplicate id: ignore
    const toCount = (n) => Math.min(MAX_TROOPS, Math.max(0, Math.floor(Number(n) || 0)));
    // Planned modes: one trade offer per player per round.
    if (game.planned) {
      if (game.planned.roundTradeOffers[from]) {
        socket.emit("tradeResult", { offerId, accepted: false, reason: "One trade offer per round — you already sent yours this round." });
        return;
      }
      game.planned.roundTradeOffers[from] = offerId;
    }
    const offer = {
      offerId, from, to, give: toIdList(give, game), get: toIdList(get, game),
      giveTroops: toCount(giveTroops), getTroops: toCount(getTroops), ts: Date.now(), timer: null, botTimer: null
    };
    game.tradeOffers[offerId] = offer;
    // drop stale offers so the table can't grow forever
    for (const id in game.tradeOffers) {
      if (game.tradeOffers[id] !== offer && Date.now() - game.tradeOffers[id].ts > TRADE_TTL_MS * 2) {
        dropTradeOffer(game, game.tradeOffers[id]);
      }
    }
    // Invalid at creation: never forward it to the receiver.
    const earlyErr = tradeValidationError(game, offer);
    if (earlyErr) {
      dropTradeOffer(game, offer);
      emitTradeUpdate(offer, "invalid", earlyErr);
      return;
    }
    // Server-side expiry: both cards close even if neither client is watching.
    offer.timer = setTimeout(() => {
      if (game.tradeOffers[offerId] !== offer || rooms[game.roomId] !== game) return;
      dropTradeOffer(game, offer);
      emitTradeUpdate(offer, "expired", "No reply before the offer expired.");
    }, TRADE_TTL_MS);

    const receiver = game.players[to];
    if (!receiver.isBot) {
      pushToPlayer(game, to, "Trade offer", "You received a trade offer - open State Conquest.", { type: "trade", roomId });
    }
    if (receiver.isBot) {
      // Bots decide on the server after a short "thinking" pause; the offering
      // client no longer simulates the bot or answers on its behalf.
      offer.botTimer = setTimeout(() => {
        if (game.tradeOffers[offerId] !== offer || rooms[game.roomId] !== game || game.phase !== "play") return;
        dropTradeOffer(game, offer);
        if (botTradeDecision(game, offer)) finishAcceptedTrade(game, offer);
        else emitTradeUpdate(offer, "declined", receiver.name + " declined the offer.");
      }, 1500 + Math.random() * 1800);
      return;
    }
    io.to(offer.to).emit("tradeOffer", {
      offerId, from, to, give: offer.give, get: offer.get,
      giveTroops: offer.giveTroops, getTroops: offer.getTroops, ts: offer.ts
    });
  });

  socket.on("tradeCancel", safeHandler(socket, (payload) => {
    const { roomId, offerId } = payload && typeof payload === "object" ? payload : {};
    const game = rooms[roomId];
    if (!game || !offerId) return;
    const offer = game.tradeOffers[offerId];
    if (!offer || offer.from !== pidOf(socket)) return;   // only the offerer may withdraw it
    dropTradeOffer(game, offer);
    emitTradeUpdate(offer, "cancelled", null);
  }));

  socket.on("tradeResponse", safeHandler(socket, (payload) => {
    const { roomId, offerId, accept } = payload && typeof payload === "object" ? payload : {};
    const game = rooms[roomId];
    if (!game || game.phase !== "play") return;
    if (game.rules && game.rules.noTrading) {
      if (accept) socket.emit("tradeResult", { offerId, accepted: false, reason: "Trading is not allowed in Shadow War." });
      return;
    }
    const offer = game.tradeOffers[offerId];
    if (!offer) {
      if (accept) socket.emit("tradeResult", { offerId, accepted: false, reason: "The offer is no longer available." });
      return;
    }
    // Only the receiving human may answer. Bots are answered by the server's
    // own timer/decision (botTradeDecision), never by another client.
    if (pidOf(socket) !== offer.to || !game.players[offer.to] || game.players[offer.to].isBot) return;
    dropTradeOffer(game, offer);
    if (!accept) {
      emitTradeUpdate(offer, "declined", null);
      return;
    }
    finishAcceptedTrade(game, offer);
  }));

  // ---- Chat relay (server-side, filtered per audience; Firebase "chats/" is no longer used) ----
  // Audiences: "all" = Everyone (Rapid only), "side" = your team in Team Up
  // (any mode) and your side in Diplomacy, "pm" = one-to-one. The server
  // decides who may send what and filters every message per recipient.
  const CHAT_MAX_LEN = 240, CHAT_KEEP = 80, CHAT_HISTORY = 40;
  const chatAudienceAllowed = (game, audience) => {
    if (audience === "all") return !game.gameMode || game.gameMode === "rapid";
    if (audience === "side") return game.mode === "teams" || game.gameMode === "diplomacy";
    if (audience === "pm") return true;
    return false;
  };
  const cleanChatText = (text) => String(text === undefined || text === null ? "" : text)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, CHAT_MAX_LEN);
  const chatVisibleTo = (game, msg, viewerId) => {
    if (viewerId === msg.from) return true;
    if (msg.audience === "all") return true;
    if (!game.players[viewerId]) return false;
    if (msg.audience === "side") return sideKeyOf(game, viewerId) === msg.sideKey;
    if (msg.audience === "pm") return msg.to === viewerId;
    return false;
  };
  const chatWire = (msg) => ({ id: msg.id, from: msg.from, name: msg.name, text: msg.text, audience: msg.audience, to: msg.to || null, ts: msg.ts, round: msg.round || null });

  socket.on("chatHistory", safeHandler(socket, (payload) => {
    const roomId = payload && payload.roomId;
    const game = rooms[roomId];
    if (!game || !game.players[pidOf(socket)]) return;
    const messages = (game.chat || []).filter((m) => chatVisibleTo(game, m, pidOf(socket))).slice(-CHAT_HISTORY).map(chatWire);
    socket.emit("chatHistory", { roomId, messages });
  }));

  socket.on("chatSend", safeHandler(socket, (payload) => {
    const raw = payload && typeof payload === "object" ? payload : {};
    const roomId = raw.roomId;
    const game = rooms[roomId];
    const me = game && game.players[pidOf(socket)];
    if (!game || !me) return;
    let inRoom = true;
    try { if (socket.rooms && typeof socket.rooms.has === "function") inRoom = socket.rooms.has(roomId); } catch (e) { inRoom = true; }
    if (!inRoom) return;
    const audience = raw.audience === "side" || raw.audience === "pm" ? raw.audience : "all";
    if (!chatAudienceAllowed(game, audience)) {
      const message = audience === "all"
        ? (game.gameMode === "diplomacy" ? "There is no public chat in Diplomacy — use side chat or private messages." : "Public chat is only available in Rapid — use private messages or your team channel.")
        : "That chat channel is not available in this mode.";
      socket.emit("chatError", { message });
      return;
    }
    const text = cleanChatText(raw.text);
    if (!text) return;
    const now = Date.now();
    socket.__chatTimes = (socket.__chatTimes || []).filter((t) => now - t < 4000);
    if (socket.__chatTimes.length >= 6) { socket.emit("chatError", { message: "Slow down a little — too many messages at once." }); return; }
    const msg = {
      id: ++game.chatNextId, from: pidOf(socket), name: me.name, text, audience, to: null,
      ts: now, round: game.planned ? game.planned.round : null
    };
    if (audience === "side") msg.sideKey = sideKeyOf(game, pidOf(socket));
    if (audience === "pm") {
      const to = typeof raw.to === "string" ? raw.to : "";
      const other = game.players[to];
      if (!other || to === pidOf(socket) || other.isBot) { socket.emit("chatError", { message: "Pick a player to send a private message to." }); return; }
      msg.to = to;
    }
    socket.__chatTimes.push(now);
    game.chat.push(msg);
    if (game.chat.length > CHAT_KEEP) game.chat.splice(0, game.chat.length - CHAT_KEEP);
    const wire = chatWire(msg);
    if (audience === "all") {
      io.to(roomId).emit("chatMessage", { roomId, message: wire });
    } else if (audience === "side") {
      for (const pl of Object.values(game.players)) {
        if (!pl.isBot && sideKeyOf(game, pl.id) === msg.sideKey) io.to(pl.id).emit("chatMessage", { roomId, message: wire });
      }
    } else {
      io.to(msg.from).emit("chatMessage", { roomId, message: wire });
      io.to(msg.to).emit("chatMessage", { roomId, message: wire });
    }
  }));

  // ---- Reconnect / resume: a client whose socket dropped (phone backgrounded,
  // brief network loss) can ask to rejoin its last room. If the server was
  // restarted the room is gone (matches live in memory only) - tell the client
  // clearly so it can show "Return to menu" instead of a frozen screen.
  // On disconnect a human player is kept on the board for DISCONNECT_GRACE_MS;
  // rejoining within that window cancels the timer and restores them seamlessly.
  // Players who do NOT come back are eliminated when their timer expires.
  const cancelDisconnectTimer = (game, seatId) => {
    if (game.disconnectTimers && game.disconnectTimers[seatId]) {
      clearTimeout(game.disconnectTimers[seatId]);
      delete game.disconnectTimers[seatId];
    }
  };
  const eliminateAfterGrace = (game, seatId) => {
    if (game.disconnectTimers) delete game.disconnectTimers[seatId];
    const me = game.players[seatId];
    if (!me || !me.alive) return;
    releasePlayerFromBoard(game, seatId);
    recordDepartureLoss(game, seatId);
    if (game.planned) {
      const ended = plannedAfterDeparture(game);
      if (!ended) emitGameState(game);
    } else {
      const result = checkGameOver(game);
      io.to(game.roomId).emit("gameState", serializeState(game));
      if (result) {
        const winnerIds = result.winners.map((p) => p.id);
        game.endPayload = buildGameOverPayload(game, result, null, "conquest"); io.to(game.roomId).emit("gameOver", game.endPayload);
        recordGameResults(game, { winners: winnerIds, draw: false, reason: "conquest" }).catch(() => {});
        if (game.interval) clearInterval(game.interval);
        archiveRoom(game.roomId);
      }
    }
  };
  socket.on("resumeGame", safeHandler(socket, async (payload) => {
    await waitForSocketAuth(socket);
    // Fallback: if the auth event never attached to this socket, verify a token
    // sent with the resume request (requires FIREBASE_SERVICE_ACCOUNT on Render).
    if (!socket.uid && payload && typeof payload.idToken === "string" && payload.idToken) {
      const decoded = await verifyFirebaseToken(payload.idToken);
      if (decoded && decoded.uid) { socket.data.uid = decoded.uid; socket.uid = decoded.uid; }
    }
    const uid = await waitForUid(socket, 8000);
    const roomId = payload && typeof payload === "object" ? payload.roomId : null;
    const game = roomId ? rooms[roomId] : null;
    const fail = (msg) => socket.emit("gameLost", { message: msg });
    if (!game) {
      const past = finishedRooms[roomId];
      if (past) socket.emit("gameOver", past);
      else fail("The game server was restarted and your match was lost. Return to the menu to start a new one.");
      return;
    }
    if (!uid) { fail("Your session expired. Sign in again to return to your match."); return; }
    if (game.phase === "over") {
      if (game.endPayload) socket.emit("gameOver", game.endPayload);
      else fail("This match has already ended.");
      return;
    }

    // Fast path: this socket is still the seat (brief network blip, same id).
    const same = game.players[socket.id];
    if (same && !same.isBot && same.uid === uid && same.alive) {
      socket.data.playerId = socket.id;
      cancelDisconnectTimer(game, socket.id);
      socket.join(game.roomId);
      socket.join(socket.id);
      socket.emit("matchFound", {
        roomId, playerId: socket.id, state: serializeStateFor(game, socket.id),
        settings: game.settings, rulesFlow: game.phase === "rules",
        ready: game.phase === "rules" ? [...game.rulesReady] : []
      });
      socket.emit("gameState", serializeStateFor(game, socket.id));
      return;
    }

    // Cold start: find the seat by uid and rebind the new socket to it, so
    // orders, timers, rooms and per-seat events all keep using the same player.
    const candidates = Object.values(game.players).filter((p) => !p.isBot && p.uid === uid && p.alive);
    if (!candidates.length) { fail("Your match ended while you were away. Return to the menu to start a new one."); return; }
    let me = candidates.find((p) => {
      if (p.id === socket.id) return true;
      const old = io.sockets.sockets.get(p.sid || p.id);
      return !old;
    });
    if (!me) me = candidates[0];
    if (game.phase === "over") { fail("This match has already ended."); return; }
    const oldSid = me.sid;
    if (oldSid && oldSid !== socket.id && io.sockets.sockets.get(oldSid)) {
      fail("You are already connected to this match on another device.");
      return;
    }

    socket.data.playerId = me.id;
    me.sid = socket.id;
    socket.join(game.roomId);
    socket.join(me.id);   // personal events addressed to the seat reach this socket
    if (Array.isArray(game.humanSockets)) {
      game.humanSockets = game.humanSockets.filter((s) => s && s.id !== oldSid && s.id !== me.id);
      game.humanSockets.push(socket);
    }
    cancelDisconnectTimer(game, me.id);
    socket.emit("matchFound", {
      roomId: game.roomId, playerId: me.id,
      state: serializeStateFor(game, me.id),
      settings: game.settings,
      rulesFlow: game.phase === "rules",
      ready: game.phase === "rules" ? [...game.rulesReady] : []
    });
    socket.emit("gameState", serializeStateFor(game, me.id));
  }));

  socket.on("disconnect", safeHandler(socket, () => {
    removeFromQueue(socket);
    removeSocketFromLobby(socket);
    const pid = pidOf(socket);

    for (const roomId in rooms) {
      const game = rooms[roomId];
      if (!game.players[pid]) continue;
      if (game.phase === "rules") {
        // Not started yet: drop the player from the ready count immediately.
        releasePlayerFromBoard(game, pid);
        dropHumanFromRules(game, socket);
        continue;
      }
      // In play: keep the board intact and wait for a possible reconnection.
      // If the player does not come back, eliminate them when the grace ends.
      if (game.disconnectTimers && game.disconnectTimers[pid]) {
        clearTimeout(game.disconnectTimers[pid]);
      }
      game.disconnectTimers[pid] = setTimeout(() => {
        eliminateAfterGrace(game, pid);
      }, DISCONNECT_GRACE_MS);
      // Tell the room that a player has gone so others know (state is unchanged)
      io.to(roomId).emit("playerAway", { roomId, playerId: pid });
    }
  }));
});

// Open https://YOUR-SERVER-URL/version in a browser to confirm which server.js Render is running
// ---------------------------------------------------------------------------
// Authenticated API for the lobby. The browser never writes rewards, purchases
// or history; every mutation is a Firebase Admin transaction bound to the uid
// from the verified Firebase ID token.
// ---------------------------------------------------------------------------
function adminTokenOk(req) {
  const expected = process.env.ADMIN_TOKEN || "";
  return !!expected && String(req.get("x-admin-token") || "") === expected;
}
async function uidFromRequest(req) {
  const token = (req.get("authorization") || "").replace(/^Bearer\s+/i, "") || req.get("x-firebase-token");
  if (!token) return null;
  const decoded = await verifyFirebaseToken(token);
  return decoded && decoded.uid ? decoded.uid : null;
}
function profileRefFor(uid) { return firebaseState.db.ref("users/" + uid); }
async function getOrCreateProfile(uid) {
  const ref = profileRefFor(uid);
  const snap = await ref.get();
  if (snap.exists()) return snap.val() || {};
  const d = defaultProfile(uid);
  await ref.set(d);
  return d;
}
app.get("/api/profile", async (req, res) => {
  if (!firebaseState.db) return res.status(503).json({ ok: false, error: "Firebase Admin is not configured on the server (FIREBASE_SERVICE_ACCOUNT)." });
  const uid = await uidFromRequest(req);
  if (!uid) return res.status(401).json({ ok: false, error: "Sign in required." });
  try {
    const d = normalizeProfile(await getOrCreateProfile(uid), uid);
    res.json({ ok: true, profile: publicProfile(d) });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.post("/api/display-name", async (req, res) => {
  if (!firebaseState.db) return res.status(503).json({ ok: false, error: "Firebase Admin is not configured on the server." });
  const uid = await uidFromRequest(req);
  if (!uid) return res.status(401).json({ ok: false, error: "Sign in required." });
  const name = req.body && typeof req.body.name === "string" ? req.body.name.trim() : "";
  if (name.length < 3 || name.length > 20) return res.status(400).json({ ok: false, error: "Name must be 3-20 characters." });
  try {
    const ref = profileRefFor(uid);
    let result = null;
    await ref.transaction((cur) => {
      const d = normalizeProfile(cur, uid);
      d.displayName = name;
      d.updatedAt = Date.now();
      result = { ok: true, profile: publicProfile(d) };
      return d;
    });
    res.json(result);
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.post("/api/purchase", async (req, res) => {
  if (!firebaseState.db) return res.status(503).json({ ok: false, error: "Firebase Admin is not configured on the server." });
  const uid = await uidFromRequest(req);
  if (!uid) return res.status(401).json({ ok: false, error: "Sign in required." });
  const itemId = req.body && req.body.itemId;
  const item = ITEMS[itemId];
  if (!item) return res.status(400).json({ ok: false, error: "Unknown item." });
  try {
    const ref = profileRefFor(uid);
    let result = null;
    await ref.transaction((cur) => {
      const d = normalizeProfile(cur, uid);
      if (itemOwned(d, itemId)) { result = { ok: true, owned: true, profile: publicProfile(d) }; return d; }
      const need = itemRequirementError(item, d);
      if (need) { result = { ok: false, error: need }; return d; }
      if (item.price > 0 && d.coins < item.price) { result = { ok: false, error: "Not enough coins." }; return d; }
      d.coins = Math.max(0, num(d.coins, 0) - item.price);
      if (!d.items.includes(itemId)) d.items.push(itemId);
      d.purchases = d.purchases || {};
      d.purchases[itemId] = Date.now();
      d.updatedAt = Date.now();
      result = { ok: true, owned: false, profile: publicProfile(d) };
      return d;
    });
    if (result && result.ok) res.json(result); else res.status(400).json(result || { ok: false, error: "Purchase failed." });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.post("/api/display", async (req, res) => {
  if (!firebaseState.db) return res.status(503).json({ ok: false, error: "Firebase Admin is not configured on the server." });
  const uid = await uidFromRequest(req);
  if (!uid) return res.status(401).json({ ok: false, error: "Sign in required." });
  const patch = req.body || {};
  const allowed = new Set(["selectedFlag", "selectedShield", "selectedCapital", "selectedArrow", "selectedItem"]);
  const clean = {};
  for (const k of allowed) if (patch[k] !== undefined) clean[k] = patch[k];
  try {
    const ref = profileRefFor(uid);
    let result = null;
    await ref.transaction((cur) => {
      const d = normalizeProfile(cur, uid);
      if (clean.selectedFlag !== undefined) {
        if (!clean.selectedFlag || !d.items.includes(clean.selectedFlag)) { result = { ok: false, error: "Flag not owned." }; return d; }
        d.selectedFlag = clean.selectedFlag;
      }
      if (clean.selectedShield !== undefined) {
        if (!clean.selectedShield && !d.items.includes(SHIELD_ITEM)) { result = { ok: false, error: "Shield not owned." }; return d; }
        d.selectedShield = !!clean.selectedShield;
      }
      if (clean.selectedCapital !== undefined) {
        if (clean.selectedCapital && !d.items.includes(clean.selectedCapital)) { result = { ok: false, error: "Capital icon not owned." }; return d; }
        d.selectedCapital = clean.selectedCapital || null;
      }
      if (clean.selectedArrow !== undefined) {
        if (clean.selectedArrow && !d.items.includes(clean.selectedArrow)) { result = { ok: false, error: "Arrow not owned." }; return d; }
        d.selectedArrow = clean.selectedArrow || null;
      }
      if (clean.selectedItem !== undefined) {
        var itemChoice = String(clean.selectedItem || "flag").toLowerCase();
        if (itemChoice === "shield") {
          if (!itemOwned(d, "shield")) { result = { ok: false, error: "Shield not owned." }; return d; }
        } else if (itemChoice === "trophy") {
          if (!itemOwned(d, "trophy") && num(d.realWins, 0) < 25) { result = { ok: false, error: "Trophy badge unlocks at 25 real-player wins." }; return d; }
        } else if (itemChoice === "castle") {
          if (!itemOwned(d, "castle") && num(d.level, 0) < 10) { result = { ok: false, error: "Castle unlocks at level 10." }; return d; }
        } else if (itemChoice === "crown") {
          if (!itemOwned(d, "crown")) { result = { ok: false, error: "Crown not owned." }; return d; }
        } else if (itemChoice !== "flag") {
          result = { ok: false, error: "Unknown display item." }; return d;
        }
        d.selectedItem = itemChoice;
      }
      d.updatedAt = Date.now();
      result = { ok: true, profile: publicProfile(d) };
      return d;
    });
    res.status(result && result.ok ? 200 : 400).json(result || { ok: false, error: "Update failed." });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.post("/api/daily/claim", async (req, res) => {
  if (!firebaseState.db) return res.status(503).json({ ok: false, error: "Firebase Admin is not configured on the server." });
  const uid = await uidFromRequest(req);
  if (!uid) return res.status(401).json({ ok: false, error: "Sign in required." });
  try {
    const ref = profileRefFor(uid);
    let result = null;
    await ref.transaction((cur) => {
      const d = normalizeProfile(cur, uid);
      if (d.dailyDay === todayKey() && d.dailyClaimed) { result = { ok: false, error: "Daily reward already claimed today." }; return d; }
      d.dailyDay = todayKey();
      d.dailyClaimed = true;
      d.coins += REWARDS.daily;
      d.updatedAt = Date.now();
      result = { ok: true, profile: publicProfile(d) };
      return d;
    });
    res.status(result && result.ok ? 200 : 400).json(result || { ok: false, error: "Claim failed." });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.post("/api/missions/claim", async (req, res) => {
  if (!firebaseState.db) return res.status(503).json({ ok: false, error: "Firebase Admin is not configured on the server." });
  const uid = await uidFromRequest(req);
  if (!uid) return res.status(401).json({ ok: false, error: "Sign in required." });
  const missionId = req.body && req.body.missionId;
  try {
    const ref = profileRefFor(uid);
    let result = null;
    await ref.transaction((cur) => {
      const d = normalizeProfile(cur, uid);
      const m = (d.missions || []).find((x) => x.id === missionId);
      if (!m) { result = { ok: false, error: "Unknown mission." }; return d; }
      if (m.claimed) { result = { ok: false, error: "Mission already claimed." }; return d; }
      if (num(m.progress, 0) < num(m.target, 1)) { result = { ok: false, error: "Mission not complete yet." }; return d; }
      m.claimed = true;
      d.coins += REWARDS.mission;
      d.updatedAt = Date.now();
      result = { ok: true, mission: m, profile: publicProfile(d) };
      return d;
    });
    res.status(result && result.ok ? 200 : 400).json(result || { ok: false, error: "Claim failed." });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.get("/api/leaderboard", async (req, res) => {
  if (!firebaseState.db) return res.status(503).json({ ok: false, error: "Firebase Admin is not configured on the server." });
  try {
    const snap = await firebaseState.db.ref("users").orderByChild("trophies").limitToLast(100).get();
    const list = [];
    snap.forEach((child) => {
      const d = child.val() || {};
      list.push({ uid: child.key, displayName: d.displayName || "Player", trophies: num(d.trophies, 500), level: num(d.level, 1), wins: num(d.wins, 0), item: d.selectedItem || "flag" });
    });
    list.sort((a, b) => b.trophies - a.trophies);
    res.json({ ok: true, entries: list.slice(0, 100) });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.get("/api/admin/backup", async (req, res) => {
  if (!firebaseState.db) return res.status(503).json({ ok: false, error: "Firebase Admin is not configured on the server." });
  if (!adminTokenOk(req)) return res.status(401).json({ ok: false, error: "Admin token required." });
  try {
    const snap = await firebaseState.db.ref("users").get();
    res.json({ ok: true, exportedAt: new Date().toISOString(), users: snap.val() || {} });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
// NOTE: there is intentionally no HTTP history-reset endpoint. Resets are run
// once with tools/history-reset.js, which writes a verified backup, prints the
// exact deletions, requires explicit confirmations, and leaves a one-time
// marker so a second reset cannot run accidentally.

// Safe status endpoint (no secrets): lets deploys confirm whether the Firebase
// Admin credentials were accepted, so server-written results are actually live.
app.get("/health", (req, res) => res.json({
  ok: true,
  version: 12,
  firebaseAdmin: !!firebaseState.admin,
  firebaseIdTokenMethod: firebaseState.admin ? "service-account" : "google-public-keys",
  firebaseAdminError: firebaseState.admin ? null : (firebaseState.initError || "FIREBASE_SERVICE_ACCOUNT is not set"),
  rewards: "server-side coins/xp/trophies/history/missions/daily/purchases",
  reset: process.env.ALLOW_HISTORY_RESET === "true" ? "enabled" : "disabled"
}));

app.get("/version", (req, res) => res.send("State Conquest server - v12: server-authoritative coins/XP/trophies/unlocks/history, one-time purchase/claim/match ledger, daily 50 and 3x60 missions, leaderboard, admin backup, display/name APIs; one-time history reset only via tools/history-reset.js (verified backup + one-time marker); v11 verifies Firebase ID tokens with Google public keys when no service account is set, so resume works on free hosts; v10 adds uid-based resume with a 2-minute grace, 2-minute retention of finished results, and FCM push hooks for ready/start/trade/pact/pact-broken. v9: Voronoi-touching neighbours in round modes (Rapid unchanged), 3 orders per Diplomacy round, one manual Move Capital in Mastermind, Shadow War and Diplomacy (Diplomacy/Shadow War show a capital), Ready-only match start (no auto-start timer, x/y ready), Leader Bounty (+5) and Capture Reward (+2 next round), Diplomacy pact breaks block growth and prizes for 2 rounds with a public announcement and breaker highlight, on top of v8 diplomacy (60 s rounds, 3+ sides, 3-round peace pacts, win by controlling half the world, server-relayed chat), v7 shadow, v6 mastermind"));

const PORT = process.env.PORT || 3000;
if (require.main === module || !module.parent) {
  // Geometry (Voronoi neighbours) is ready before the first match can be created.
  geometryReady.then(() => server.listen(PORT, () => console.log(`State Conquest server running on port ${PORT}`)));
}

// Exported for the local test harnesses (the HTTP server only listens when this
// file is run directly, so tests can inject a fake Firebase Admin / database).
module.exports = {
  server, io, rooms, firebaseState, verifyFirebaseToken, recordGameResults,
  initGameStats, setOwner, countStatesOf, tradeValidationError, botTradeDecision,
  releasePlayerFromBoard, createGame, serializeState,
  // v9 helpers for tests
  geometryReady, COUNTRY_SETS, PLANNED_MODES, plannedRules, moveCapital, computeLeader,
  initPlannedGame, startPlannedGame, resolvePlannedRound, validatePlannedOrders,
  plannedPublicView, plannedResultFor, beginGame, checkRulesReady, rulesProgressPayload,
  launchGame, plannedAfterDeparture, finishPlannedGame, serializeStateFor, getGeometryError: () => geometryError
};
