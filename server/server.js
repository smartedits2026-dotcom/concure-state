// STATE CONQUEST - Online Multiplayer Territory Game Server
// Run: npm install && node server.js
// Deploy free on Render.com / Railway.app / Glitch.com

const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

const TICK_MS = 1000;          // game tick every 1 second (Rapid)
const GROWTH_PER_TICK = 1;      // troops gained per tick per territory
const MAX_TROOPS = 999;
const MAX_PLAYERS = 6;          // room capacity
const QUICK_MATCH_WAIT_MS = Number(process.env.QUICK_MATCH_WAIT_MS) > 0 ? Number(process.env.QUICK_MATCH_WAIT_MS) : 30000;   // after this long waiting, offer "keep waiting" or "add bots" (never auto-add bots)
const RULES_WAIT_MS = Number(process.env.RULES_WAIT_MS) > 0 ? Number(process.env.RULES_WAIT_MS) : 20000;         // max time players may read the rules screen before round 1 starts
const MASTERMIND_ROUND_MS = Number(process.env.MASTERMIND_ROUND_MS) > 0 ? Number(process.env.MASTERMIND_ROUND_MS) : 30000;   // planned-order round length (Mastermind: 30 s)
const SHADOW_ROUND_MS = Number(process.env.SHADOW_ROUND_MS) > 0 ? Number(process.env.SHADOW_ROUND_MS) : 40000;   // Shadow War round length (40 s)
const TRADE_TTL_MS = 25000;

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
  diplomacy:  { name: "Diplomacy",  available: false }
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

// Returns a complete, safe settings object or null when the raw request asks
// for a mode that is not available yet.
function sanitizeSettings(raw, opts) {
  raw = raw && typeof raw === "object" ? raw : {};
  opts = opts || {};
  if (raw.gameMode !== undefined && raw.gameMode !== null && !modeAvailable(raw.gameMode)) return null;
  const gameMode = modeAvailable(raw.gameMode) ? raw.gameMode : "rapid";
  const format = raw.format === "teams" || raw.mode === "teams" ? "teams" : "ffa";
  const teamSize = [2, 3].includes(Number(raw.teamSize)) ? Number(raw.teamSize) : 2;
  const minPlayers = Math.max(2, Math.floor(Number(opts.minPlayers) || 2));
  const requestedPlayers = raw.players !== undefined ? raw.players : raw.maxPlayers;
  const players = nearestValidTotal(format, teamSize, requestedPlayers, minPlayers);
  let countries = COUNTRY_COUNTS.includes(Number(raw.countries)) ? Number(raw.countries) : 24;
  if (countries === 18 && players > 4) countries = 24;
  const map = MAP_KEYS.includes(raw.map) ? raw.map : "classic";
  const difficulty = DIFFICULTIES.includes(raw.difficulty) ? raw.difficulty : "normal";
  let bots = Math.floor(Number(raw.bots));
  if (!Number.isFinite(bots)) bots = opts.defaultBots !== undefined ? opts.defaultBots : 1;
  bots = Math.max(0, Math.min(players - 1, bots));
  return { gameMode, format, teamSize, players, countries, map, difficulty, bots };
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
    players[s.id] = { id: s.id, name: cleanName(s.displayName || `Player ${i + 1}`), isBot: false, alive: true };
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
    countries: set.countries,
    adjacency: set.adjacency,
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
    phase: "rules",
    rulesReady: new Set(),
    rulesTimer: null
  };
  if (isPlannedMode(settings.gameMode)) initPlannedGame(game);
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
  }
};
function plannedRules(mode) { return Object.prototype.hasOwnProperty.call(PLANNED_MODES, mode) ? PLANNED_MODES[mode] : null; }
function isPlannedMode(mode) { return plannedRules(mode) !== null; }

// A "side" is a team in Team Up, or a single player in Free For All.
function sideKeyOf(game, pid) {
  const p = game.players[pid];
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
    for (const pid in game.players) {
      const owned = Object.keys(game.owners).map(Number).find((c) => game.owners[c] === pid);
      if (owned !== undefined) game.capitals[pid] = owned;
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
    preVisBySide: {}          // sideKey -> Set(state ids) visible to that side before the last resolution
  };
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
// What a client may know about the planned round. Orders of other players are
// never included; only who has locked in.
function plannedPublicView(game, viewerId) {
  const p = game.planned, rules = game.rules;
  if (!rules.fog) {
    return {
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
      lastResult: p.lastResult
    };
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
  if (game.rules && game.rules.fog && game.planned) {
    const vis = shadowVisibleFor(game, viewerId);
    const masked = {};
    for (const id in game.troops) masked[id] = (vis === null || vis.has(Number(id))) ? game.troops[id] : null;
    out.troops = masked;
    out.planned = plannedPublicView(game, viewerId);
  }
  return out;
}

// Emit gameState to everyone in the room, personalised per viewer in fog modes.
function emitGameState(game) {
  const roomId = game.roomId;
  if (!(game.rules && game.rules.fog)) { io.to(roomId).emit("gameState", serializeState(game)); return; }
  const fallback = () => (game.humanSockets || []).forEach((s) => { if (s && s.emit) s.emit("gameState", serializeStateFor(game, s.id)); });
  let ch;
  try { ch = io.in && io.in(roomId); } catch (e) { ch = null; }
  if (ch && typeof ch.fetchSockets === "function") {
    ch.fetchSockets().then((list) => {
      list.forEach((s) => s.emit("gameState", serializeStateFor(game, s.id)));
    }).catch(fallback);
  } else fallback();
}
// Round result, filtered per viewer in fog modes (hidden troop counts leak otherwise).
function emitRoundResolved(game, round, result) {
  if (!(game.rules && game.rules.fog)) { io.to(game.roomId).emit("roundResolved", { round, result }); return; }
  const fallback = () => (game.humanSockets || []).forEach((s) => { if (s && s.emit) s.emit("roundResolved", { round, result: shadowResultFor(game, result, s.id) }); });
  let ch;
  try { ch = io.in && io.in(game.roomId); } catch (e) { ch = null; }
  if (ch && typeof ch.fetchSockets === "function") {
    ch.fetchSockets().then((list) => {
      list.forEach((s) => s.emit("roundResolved", { round, result: shadowResultFor(game, result, s.id) }));
    }).catch(fallback);
  } else fallback();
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
  if (game.phase !== "play" || p.resolving) return { ok: false, message: "The round is resolving — try again next round." };
  if (p.round !== 1) return { ok: false, message: "Your capital can only be chosen during round 1." };
  const me = game.players[pid];
  if (!me || !me.alive) return { ok: false, message: "You are eliminated." };
  if (p.locked.has(pid)) return { ok: false, message: "You already locked in — your capital is set." };
  const id = Number(stateId);
  if (!Number.isInteger(id) || game.owners[id] !== pid) return { ok: false, message: "Your capital must be one of your own states." };
  game.capitals[pid] = id;
  return { ok: true, state: id };
}

// Growth at the end of a round: capital +4, connected states +2, states cut
// off from the owner's capital +0. Only owned states grow, up to the mode cap
// (existing armies above the cap are never reduced).
function applyPlannedGrowth(game) {
  const rules = game.rules, cap = rules.troopCap;
  for (const idStr of Object.keys(game.owners)) {
    const owner = game.owners[idStr];
    if (!owner) continue;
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
  // 2) key-city streak
  const streaking = sides.filter((k) => keyHold[k] && keyHold[k].streak >= rules.keyStreakToWin);
  if (streaking.length) {
    streaking.sort((a, b) => plannedRankCompare(rules, scores[b], scores[a]) || String(a).localeCompare(String(b)));
    return { reason: "key_cities", sideKey: streaking[0] };
  }
  // 3) round limit: key cities -> states -> troops -> draw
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
  game.phase = "over";
  if (game.planned) { game.planned.roundEndsAt = null; game.planned.locked = new Set(); }
  const winners = end.sideKey ? Object.values(game.players).filter((p) => sideKeyOf(game, p.id) === end.sideKey) : [];
  emitRoundResolved(game, result.round, result);
  emitGameState(game);
  io.to(game.roomId).emit("gameOver", {
    winners: winners.map((p) => p.id),
    names: winners.map((p) => p.name),
    teamMode: game.mode === "teams",
    reason: end.reason,
    sideKey: end.sideKey || null,
    round: result.round
  });
  delete rooms[game.roomId];
}

function resolvePlannedRound(game) {
  const p = game.planned, rules = game.rules;
  if (!game || !p || p.resolving || game.phase !== "play") return null;
  p.resolving = true;
  const resolvedRound = p.round;
  const events = [];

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
        game.owners[to] = a.owner;
        game.troops[to] = b.attackersLeft;
        events.push({ t: "attack", owner: a.owner, from: a.from, to, amount: a.amount, defenders: D, outcome: "captured", troopsAfter: b.attackersLeft, prevOwner: curOwner });
      } else if (b.defendersLeft > 0) {
        game.troops[to] = b.defendersLeft;
        events.push({ t: "attack", owner: a.owner, from: a.from, to, amount: a.amount, defenders: D, outcome: "repelled", troopsAfter: b.defendersLeft, prevOwner: curOwner });
      } else {
        // mutual annihilation: the state is left unowned and empty
        if (curOwner) game.owners[to] = null;
        game.troops[to] = 0;
        events.push({ t: "attack", owner: a.owner, from: a.from, to, amount: a.amount, defenders: D, outcome: "destroyed", troopsAfter: 0, prevOwner: curOwner });
      }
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
      for (const s of lost) game.owners[s] = null;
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

  // 6) growth
  applyPlannedGrowth(game);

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
    round: resolvedRound, events, keyHold, capitals: Object.assign({}, game.capitals), scores,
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
  const scores = plannedScores(game);
  const sides = Object.keys(scores);
  if (sides.length > 1) return false;
  const end = sides.length === 1 ? { reason: "elimination", sideKey: sides[0] } : { reason: "draw", sideKey: null };
  const result = {
    round: game.planned.round, events: [], keyHold: game.planned.keyHold,
    capitals: Object.assign({}, game.capitals), scores,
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
    game.troops[toId] = Math.min(MAX_TROOPS, game.troops[toId] + sendAmount);
  } else {
    if (sendAmount > game.troops[toId]) {
      game.owners[toId] = attackerOwner;
      game.troops[toId] = sendAmount - game.troops[toId];
    } else {
      game.troops[toId] -= sendAmount;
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
    // growth phase
    for (const tId in game.troops) {
      if (game.owners[tId]) {
        game.troops[tId] = Math.min(MAX_TROOPS, game.troops[tId] + GROWTH_PER_TICK);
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
      io.to(game.roomId).emit("gameOver", {
        winners: result.winners.map((p) => p.id),
        names: result.winners.map((p) => p.name),
        teamMode: game.mode === "teams"
      });
      clearInterval(game.interval);
      delete rooms[game.roomId];
    }
  }, TICK_MS);
}

// ---- Rules screen phase: play starts only after every human pressed "Let's
// play" or 20 s passed, so nobody is caught reading rules while the clock runs.
function beginGame(game) {
  if (!game || game.phase !== "rules") return;
  game.phase = "play";
  if (game.rulesTimer) { clearTimeout(game.rulesTimer); game.rulesTimer = null; }
  game.startedAt = Date.now();   // Rapid's 1:30 opening protection starts when play starts
  io.to(game.roomId).emit("rulesBegin", { startedAt: game.startedAt });
  if (game.gameMode === "rapid") startGameLoop(game);
  else if (game.planned) startPlannedGame(game);
}

function checkRulesReady(game) {
  if (!game || game.phase !== "rules") return;
  const humans = Object.values(game.players).filter((p) => !p.isBot);
  if (humans.every((p) => game.rulesReady.has(p.id))) beginGame(game);
}

function launchGame(roomId, humanSockets, settings, botCount) {
  humanSockets.forEach((s) => s.join(roomId));
  const game = createGame(roomId, humanSockets, settings, botCount);
  const flow = humanSockets.length > 0 && humanSockets.every((s) => s.supportsRules);
  game.humanSockets = humanSockets.slice();   // fallback for per-viewer fog state when fetchSockets is unavailable
  humanSockets.forEach((s) => {
    s.emit("matchFound", { roomId, playerId: s.id, state: serializeStateFor(game, s.id), settings: game.settings, rulesFlow: flow });
  });
  if (flow) {
    game.rulesTimer = setTimeout(() => beginGame(game), RULES_WAIT_MS);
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

io.on("connection", (socket) => {
  // ---- Solo vs bots and Quick Match ----
  socket.on("findMatch", (payload) => {
    const raw = payload && typeof payload === "object" ? payload : {};
    socket.displayName = cleanName(raw.displayName);
    socket.supportsRules = !!raw.rulesFlow;
    removeSocketFromLobby(socket);
    removeFromQueue(socket, true);

    if (raw.soloMode) {
      let bots = Math.floor(Number(raw.bots));
      if (!Number.isFinite(bots)) bots = 3;
      bots = Math.max(1, Math.min(5, bots));
      const settings = sanitizeSettings({
        gameMode: raw.gameMode, format: "ffa", teamSize: 2, players: bots + 1,
        countries: raw.countries, map: raw.map, difficulty: raw.difficulty, bots
      }, { minPlayers: 2 });
      if (!settings) { socket.emit("setupError", { message: "That game mode is not available yet." }); return; }
      settings.bots = bots;
      launchGame(newRoomId("room"), [socket], settings, bots);
      return;
    }

    const requested = raw.gameMode !== undefined ? raw.gameMode : "rapid";
    if (!modeAvailable(requested)) { socket.emit("queueError", { message: "That game mode is not available yet." }); return; }
    const settings = sanitizeSettings({
      gameMode: "rapid",
      format: "ffa", teamSize: 2,
      players: raw.players !== undefined ? raw.players : raw.maxPlayers,
      countries: raw.countries, map: raw.map, difficulty: raw.difficulty
    }, { minPlayers: 2 });
    settings.gameMode = requested;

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
    if (!game || game.phase !== "rules" || !game.players[socket.id] || game.players[socket.id].isBot) return;
    game.rulesReady.add(socket.id);
    checkRulesReady(game);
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
  socket.on("startCustomMatch", (payload) => {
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

  // ---- Player voluntarily leaves an in-progress game (stays connected) ----
  socket.on("leaveGame", ({ roomId }) => {
    const game = rooms[roomId];
    if (!game || !game.players[socket.id]) return;

    // release their territories to neutral, same treatment as a disconnect,
    // but the game keeps running for everyone else
    for (const tId in game.owners) {
      if (game.owners[tId] === socket.id) game.owners[tId] = null;
    }
    game.players[socket.id].alive = false;
    socket.leave(roomId);

    if (game.phase === "rules") {
      game.rulesReady.add(socket.id);
      checkRulesReady(game);
      return;
    }

    if (game.planned) {
      delete game.planned.orders[socket.id];
      game.planned.locked.delete(socket.id);
      if (game.capitals) delete game.capitals[socket.id];
      const ended = plannedAfterDeparture(game);
      if (!ended) emitGameState(game);
      return;
    }

    const result = checkGameOver(game);
    io.to(roomId).emit("gameState", serializeState(game));
    if (result) {
      io.to(roomId).emit("gameOver", {
        winners: result.winners.map((p) => p.id),
        names: result.winners.map((p) => p.name),
        teamMode: game.mode === "teams"
      });
      clearInterval(game.interval);
      if (game.rulesTimer) clearTimeout(game.rulesTimer);
      delete rooms[roomId];
    }
  });

  // ---- In-game attack/reinforce ----
  socket.on("attack", (payload) => {
    const { roomId, from, to, amount } = payload && typeof payload === "object" ? payload : {};
    const game = rooms[roomId];
    if (!game || game.phase !== "play") return;
    const me = game.players[socket.id];
    if (!me || !me.alive) return;
    if (game.owners[from] !== socket.id) return;
    if (isPlannedMode(game.gameMode)) return;   // planned modes only move troops through round orders
    resolveAttack(game, from, to, amount);
  });

  // ---- Planned-order modes: submit / lock a round's orders ----
  // Orders are validated against the live board, kept secret until the round
  // resolves, and re-validated when the round resolves (so trades or earlier
  // events can't slip an illegal order through).
  socket.on("submitOrders", (payload) => {
    const { roomId, orders, lock } = payload && typeof payload === "object" ? payload : {};
    const game = rooms[roomId];
    const p = game && game.planned;
    if (!game || !p || game.phase !== "play" || p.resolving) return;
    const me = game.players[socket.id];
    if (!me || !me.alive) { socket.emit("ordersRejected", { message: "You are eliminated and cannot give orders." }); return; }
    const v = validatePlannedOrders(game, socket.id, orders || []);
    if (!v.ok) { socket.emit("ordersRejected", { message: v.message }); return; }
    p.orders[socket.id] = v.orders;
    if (lock) p.locked.add(socket.id);
    socket.emit("ordersAccepted", { orders: v.orders, locked: p.locked.has(socket.id), round: p.round });
    io.to(roomId).emit("ordersStatus", {
      round: p.round,
      locked: [...p.locked].filter((pid) => game.players[pid] && game.players[pid].alive),
      submitted: Object.keys(p.orders).filter((pid) => game.players[pid] && game.players[pid].alive)
    });
    maybeAutoResolve(game);
  });

  // Lock in whatever was submitted (possibly nothing -> pass the round).
  socket.on("lockOrders", (payload) => {
    const { roomId } = payload && typeof payload === "object" ? payload : {};
    const game = rooms[roomId];
    const p = game && game.planned;
    if (!game || !p || game.phase !== "play" || p.resolving) return;
    const me = game.players[socket.id];
    if (!me || !me.alive) return;
    const v = validatePlannedOrders(game, socket.id, p.orders[socket.id] || []);
    p.orders[socket.id] = v.ok ? v.orders : [];
    p.locked.add(socket.id);
    socket.emit("ordersAccepted", { orders: p.orders[socket.id], locked: true, round: p.round });
    io.to(roomId).emit("ordersStatus", {
      round: p.round,
      locked: [...p.locked].filter((pid) => game.players[pid] && game.players[pid].alive),
      submitted: Object.keys(p.orders).filter((pid) => game.players[pid] && game.players[pid].alive)
    });
    maybeAutoResolve(game);
  });

  // ---- Shadow War: spies (free actions, 3 per player per match) ----
  socket.on("spyState", (payload) => {
    const { roomId, state: stateId } = payload && typeof payload === "object" ? payload : {};
    const game = rooms[roomId];
    if (!game || !game.planned || game.phase !== "play") { socket.emit("spyResult", { ok: false, message: "Spies are only available in Shadow War." }); return; }
    const r = shadowSpy(game, socket.id, stateId);
    if (!r.ok) { socket.emit("spyResult", { ok: false, message: r.message }); return; }
    socket.emit("spyResult", { ok: true, state: r.state, count: r.count, spiesLeft: r.spiesLeft });
    // the spy's side (and nobody else) learns the count through its gameState
    emitGameState(game);
  });

  // ---- Shadow War: secret capital choice during round 1 ----
  socket.on("chooseCapital", (payload) => {
    const { roomId, state: stateId } = payload && typeof payload === "object" ? payload : {};
    const game = rooms[roomId];
    if (!game || !game.planned || game.phase !== "play") { socket.emit("capitalResult", { ok: false, message: "Capitals are only chosen in Shadow War." }); return; }
    const r = shadowChooseCapital(game, socket.id, stateId);
    if (!r.ok) { socket.emit("capitalResult", { ok: false, message: r.message }); return; }
    socket.emit("capitalResult", { ok: true, state: r.state });
    // own side sees the choice; enemies get no capital information
    emitGameState(game);
  });

  // ---- State trading ----
  // A trade really swaps ownership on the server: the traded states change
  // owner immediately (colour, attack authority, reinforce/attack rules and
  // rocket colour all follow the new owner) and the troops stay on each state.
  const toIdList = (a) => (Array.isArray(a) ? a : a ? Object.values(a) : []).map(Number).filter((n) => Number.isInteger(n));

  socket.on("tradeOffer", (payload) => {
    const { roomId, offerId, from, to, give, get, giveTroops, getTroops } = payload && typeof payload === "object" ? payload : {};
    const game = rooms[roomId];
    if (!game || game.phase !== "play" || !offerId || from !== socket.id) return;
    if (typeof offerId !== "string") return;
    if (!game.players[from] || !game.players[from].alive || !game.players[to] || !game.players[to].alive || from === to) return;
    if (game.rules && game.rules.noTrading) {
      socket.emit("tradeResult", { offerId, accepted: false, reason: "Trading is not allowed in Shadow War." });
      return;
    }
    const toCount = (n) => Math.min(MAX_TROOPS, Math.max(0, Math.floor(Number(n) || 0)));
    // Planned modes: one trade offer per player per round.
    if (game.planned) {
      if (game.planned.roundTradeOffers[from]) {
        socket.emit("tradeResult", { offerId, accepted: false, reason: "One trade offer per round — you already sent yours this round." });
        return;
      }
      game.planned.roundTradeOffers[from] = offerId;
    }
    game.tradeOffers[offerId] = { offerId, from, to, give: toIdList(give), get: toIdList(get), giveTroops: toCount(giveTroops), getTroops: toCount(getTroops), ts: Date.now() };
    // drop stale offers so the table can't grow forever
    for (const id in game.tradeOffers) {
      if (Date.now() - game.tradeOffers[id].ts > TRADE_TTL_MS * 2) delete game.tradeOffers[id];
    }
  });

  socket.on("tradeResponse", (payload) => {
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
    // only the receiver may accept - or the offerer, on behalf of a bot receiver
    const receiver = game.players[offer.to];
    const allowed = socket.id === offer.to || (receiver && receiver.isBot && socket.id === offer.from);
    if (!allowed) return;
    delete game.tradeOffers[offerId];
    if (!accept) return;

    const fail = (reason) => {
      socket.emit("tradeResult", { offerId, accepted: false, reason });
      const other = socket.id === offer.from ? offer.to : offer.from;
      io.to(other).emit("tradeResult", { offerId, accepted: false, reason });
    };
    if (Date.now() - offer.ts > TRADE_TTL_MS) return fail("The offer expired.");
    if (offer.give.some((t) => game.owners[t] !== offer.from) || offer.get.some((t) => game.owners[t] !== offer.to)) {
      return fail("The states changed hands - offer no longer valid.");
    }
    if (!offer.give.length && !offer.get.length && !offer.giveTroops && !offer.getTroops) return fail("Empty offer.");
    const count = (pid) => Object.values(game.owners).filter((o) => o === pid).length;
    if (count(offer.from) - offer.give.length + offer.get.length < 1 ||
        count(offer.to) - offer.get.length + offer.give.length < 1) {
      return fail("A player must keep at least one state.");
    }

    // Swap ownership for real. The troops that are standing on each state go
    // with it to the new owner, who can now command that state (attack from it,
    // reinforce it) - and enemies attacking it now fight those troops.
    // Extra troops come from each player's OTHER states (states in the trade carry their own army), always
    // leaving at least 1 troop on every state they keep.
    const keptOf = (pid, tradedIds) => Object.keys(game.owners).map(Number).filter((t) => game.owners[t] === pid && !tradedIds.includes(t));
    const spareOf = (pid, tradedIds) => keptOf(pid, tradedIds).reduce((a, t) => a + Math.max(0, game.troops[t] - 1), 0);
    if (offer.giveTroops > spareOf(offer.from, offer.give)) return fail("The offerer doesn't have that many spare troops.");
    if (offer.getTroops > spareOf(offer.to, offer.get)) return fail("The other player doesn't have that many spare troops.");
    const takeTroops = (pid, tradedIds, n) => {          // draw n troops from the strongest kept states first
      keptOf(pid, tradedIds).sort((a, b) => game.troops[b] - game.troops[a]).forEach((t) => {
        const take = Math.min(n, Math.max(0, game.troops[t] - 1)); game.troops[t] -= take; n -= take;
      });
    };
    takeTroops(offer.from, offer.give, offer.giveTroops);
    takeTroops(offer.to, offer.get, offer.getTroops);

    // Troops travel with their owner's army: the troops that were on the states `from` gave away move to the
    // states `from` receives, and vice-versa (Blue gives Pakistan 30 / Yellow gives India 50 -> Yellow's
    // Pakistan gets 50 and Blue's India gets 30). With several states on a side the incoming army is split
    // evenly (min 1 each). A gift (one side empty) has nothing to swap, so troops simply stay on the state.
    const sum = (ids) => ids.reduce((a, t) => a + (game.troops[t] || 0), 0);
    const fromArmy = sum(offer.give), toArmy = sum(offer.get);
    const spread = (ids, total) => {
      const base = Math.max(1, Math.floor(total / ids.length));
      ids.forEach((t, i) => { game.troops[t] = Math.min(MAX_TROOPS, i === 0 ? Math.max(1, total - base * (ids.length - 1)) : base); });
    };
    const swapTroops = offer.give.length > 0 && offer.get.length > 0;
    offer.give.forEach((t) => { game.owners[t] = offer.to; });
    offer.get.forEach((t) => { game.owners[t] = offer.from; });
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
    if (game.planned) ensureCapitals(game, null);           // a traded-away capital moves to the strongest kept state
    emitGameState(game);
    io.to(roomId).emit("tradeResult", {
      offerId, accepted: true,
      from: offer.from, to: offer.to, give: offer.give, get: offer.get, giveTroops: offer.giveTroops, getTroops: offer.getTroops
    });
  });

  socket.on("disconnect", () => {
    removeFromQueue(socket);
    removeSocketFromLobby(socket);

    for (const roomId in rooms) {
      const game = rooms[roomId];
      if (game.players[socket.id]) {
        // release their territories to neutral instead of ending the game
        for (const tId in game.owners) {
          if (game.owners[tId] === socket.id) game.owners[tId] = null;
        }
        if (game.players[socket.id]) game.players[socket.id].alive = false;
        if (game.phase === "rules") {
          game.rulesReady.add(socket.id);
          checkRulesReady(game);
        } else if (game.planned) {
          delete game.planned.orders[socket.id];
          game.planned.locked.delete(socket.id);
          if (game.capitals) delete game.capitals[socket.id];
          const ended = plannedAfterDeparture(game);
          if (!ended) emitGameState(game);
        }
      }
    }
  });
});

// Open https://YOUR-SERVER-URL/version in a browser to confirm which server.js Render is running
app.get("/version", (req, res) => res.send("State Conquest server - v7 shadow: adds Shadow War (40 s rounds, 3 orders, fog of war on troop counts, 3 spies per player, secret capital in round 1, losing the capital eliminates you, no trading) on top of v6 mastermind (planned orders, capitals + key cities), v5 setup (countries 18/24/30/36, Solo/Quick/Custom, rules screen, wait-or-bots offer)"));

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`State Conquest server running on port ${PORT}`));
