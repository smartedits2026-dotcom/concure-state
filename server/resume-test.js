// Local test: cold-reconnect resume by uid + 2-minute (testable) grace,
// push token registration, and result retention after a match ends.
// Run from the server/ folder: node resume-test.js
process.env.DISCONNECT_GRACE_MS = '4000';

const assert = require('assert');
const m = require('./server.js');
const { io } = require('socket.io-client');

const store = {};
const pushes = [];
const node = (path) => ({
  get: async () => ({ val: () => (store[path] !== undefined ? store[path] : null) }),
  set: async (v) => { store[path] = v; pushes.push({ path, v }); },
  push: async (v) => { store[path + '/__push'] = v; pushes.push({ path: path + '/__push', v }); return { key: 'test' }; },
  transaction: async (fn) => { const cur = store[path] !== undefined ? store[path] : null; const next = fn(cur); if (next !== undefined) store[path] = next; return { ok: true }; },
  child: (p) => node(path + '/' + p)
});

m.firebaseState.admin = {
  auth: () => ({ verifyIdToken: async (t) => ({ uid: String(t).replace('token-', '') }) }),
  messaging: { send: async (msg) => { pushes.push({ fcm: msg }); return { messageId: 'test' }; } }
};
m.firebaseState.db = { ref: (p) => node(p) };

const server = m.server;
server.listen(0);
const port = server.address().port;
const url = 'http://127.0.0.1:' + port;

function connect() {
  return new Promise((resolve, reject) => {
    const s = io(url, { transports: ['websocket'], forceNew: true, reconnection: false });
    s.on('connect', () => resolve(s));
    s.on('connect_error', reject);
    setTimeout(() => reject(new Error('connect timeout')), 4000);
  });
}
function auth(s, uid) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('auth timeout')), 4000);
    s.once('authResult', (d) => { clearTimeout(t); d.ok ? resolve(d) : reject(new Error('auth failed ' + JSON.stringify(d))); });
    s.emit('auth', { idToken: 'token-' + uid });
  });
}
function once(s, ev, timeout = 5000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout waiting ' + ev)), timeout);
    s.once(ev, (d) => { clearTimeout(t); resolve(d); });
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startSolo(uid) {
  const s = await connect();
  await auth(s, uid);
  s.emit('findMatch', { soloMode: true, gameMode: 'rapid', bots: 2, countries: 24, map: 'classic', difficulty: 'normal' });
  const found = await once(s, 'matchFound');
  assert.ok(found.roomId && found.playerId, 'solo match should start');
  return { socket: s, roomId: found.roomId, seat: found.playerId };
}

(async () => {
  try {
    // ---- 1. Cold reconnect reclaims the same seat ----
    const A = await startSolo('u1');
    const roomId = A.roomId, seatA = A.seat;
    console.log('PASS match started', { roomId, seatA });

    await sleep(800);
    A.socket.disconnect();

    const B = await connect();
    await auth(B, 'u1');
    B.emit('resumeGame', { roomId });
    const foundB = await once(B, 'matchFound');
    assert.strictEqual(foundB.playerId, seatA, 'resume must reclaim the SAME seat, not a new player');
    assert.ok(foundB.state && foundB.state.players[seatA], 'resume must include authoritative state');
    console.log('PASS cold reconnect reclaimed seat', seatA);

    const state1 = await once(B, 'gameState', 4000);
    assert.ok(state1 && state1.players, 'rebound socket should receive gameState');
    console.log('PASS rebound socket receives game updates');

    B.emit('registerPush', { token: 'fcm-token-test' });
    await sleep(300);
    assert.ok(pushes.some((p) => p.path === 'users/u1/pushToken' && p.v === 'fcm-token-test'), 'push token should be stored');
    console.log('PASS push token registered');

    // ---- 2. Grace expiry after not returning ----
    B.disconnect();
    await sleep(4600);
    const D = await connect();
    await auth(D, 'u1');
    D.emit('resumeGame', { roomId });
    const lost = await once(D, 'gameLost', 4000);
    assert.ok(lost && /ended while you were away|already ended/i.test(lost.message), 'expected gameLost after grace, got: ' + (lost && lost.message));
    console.log('PASS grace expiry rejects late resume:', lost.message);
    D.disconnect();

    // ---- 3. A finished match keeps its result for 2 minutes (2-player custom) ----
    async function createLobby(uid, settings) {
      const s = await connect();
      await auth(s, uid);
      s.emit('createCustomMatch', { displayName: 'Tester', rulesFlow: true, settings });
      const created = await once(s, 'customMatchCreated');
      assert.ok(created.code, 'custom lobby should return a code');
      return { socket: s, code: created.code };
    }

    const host = await createLobby('u3', {
      gameMode: 'rapid', format: 'ffa', teamSize: 1, players: 2, countries: 24,
      map: 'classic', difficulty: 'normal', bots: 0, pacts: false
    });
    const guest = await connect();
    await auth(guest, 'u4');
    guest.emit('joinCustomMatch', { code: host.code, displayName: 'Guest', rulesFlow: true });
    await sleep(400);
    host.socket.emit('startCustomMatch', { code: host.code });
    const foundHost = await once(host.socket, 'matchFound');
    const foundGuest = await once(guest, 'matchFound');
    assert.strictEqual(foundHost.roomId, foundGuest.roomId, 'both players should get the same room');
    const room2 = foundHost.roomId;
    await sleep(300);
    host.socket.emit('rulesReady', { roomId: room2 });
    guest.emit('rulesReady', { roomId: room2 });
    await once(host.socket, 'gameState', 5000);   // match is now live
    console.log('PASS two-player custom match started');

    guest.emit('surrender', { roomId: room2, mode: 'leave', releaseStates: true });
    guest.emit('leaveGame', { roomId: room2 });
    const over = await once(host.socket, 'gameOver', 6000);
    assert.ok(over && over.winners && over.winners.length, 'surrender should end the match and emit gameOver');
    assert.ok(over.winners.some((id) => id === foundHost.playerId), 'the remaining player should win');
    console.log('PASS guest surrender ends the match and the winner gets the result');

    // Late resume by the winner (new socket, same uid, original seat gone).
    host.socket.disconnect();
    await sleep(400);
    const winnerLate = await connect();
    await auth(winnerLate, 'u3');
    winnerLate.emit('resumeGame', { roomId: room2 });
    const over2 = await once(winnerLate, 'gameOver');
    assert.ok(over2 && over2.winners && over2.winners.length, 'late resume should return the stored result, not gameLost');
    assert.strictEqual(over2.roomId, room2);
    console.log('PASS finished result retained and returned on late resume');
    [host.socket, guest, winnerLate].forEach((s) => s.disconnect());

    // ---- 4. Planned-order modes also end and retain their result ----
    const host2 = await createLobby('u5', {
      gameMode: 'mastermind', format: 'ffa', teamSize: 1, players: 2, countries: 24,
      map: 'classic', difficulty: 'normal', bots: 0, pacts: false
    });
    const guest2 = await connect();
    await auth(guest2, 'u6');
    guest2.emit('joinCustomMatch', { code: host2.code, displayName: 'Guest2', rulesFlow: true });
    await sleep(400);
    host2.socket.emit('startCustomMatch', { code: host2.code });
    const g1 = await once(host2.socket, 'matchFound');
    const g2 = await once(guest2, 'matchFound');
    assert.strictEqual(g1.roomId, g2.roomId, 'both planned-mode players should get the same room');
    await sleep(300);
    host2.socket.emit('rulesReady', { roomId: g1.roomId });
    guest2.emit('rulesReady', { roomId: g1.roomId });
    await once(host2.socket, 'gameState', 5000);
    console.log('PASS planned-order match started');

    guest2.emit('surrender', { roomId: g1.roomId, mode: 'leave', releaseStates: true });
    guest2.emit('leaveGame', { roomId: g1.roomId });
    const overP = await once(host2.socket, 'gameOver', 6000);
    assert.ok(overP && overP.winners && overP.winners.length, 'planned surrender should end the match with a result');
    console.log('PASS planned-order match ended with a result');

    host2.socket.disconnect();
    await sleep(400);
    const lateP = await connect();
    await auth(lateP, 'u5');
    lateP.emit('resumeGame', { roomId: g1.roomId });
    const overP2 = await once(lateP, 'gameOver', 6000);
    assert.ok(overP2 && overP2.winners && overP2.winners.length, 'planned-order result should be retained for a late resume');
    console.log('PASS planned-order result retained for late resume');
    [guest2, lateP].forEach((s) => s.disconnect());

    console.log('\nALL RESUME / RESULT TESTS PASSED');
    process.exit(0);
  } catch (e) {
    console.error('TEST FAILED:', e.message);
    process.exit(1);
  }
})();