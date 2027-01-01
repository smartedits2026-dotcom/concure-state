# State Conquest — Setup Guide

## What's in this repo

- `index.html` — the whole game client (single file, any modern browser)
- `server/server.js` — Node.js + Socket.IO multiplayer server (authoritative game rules)
- `firebase.json`, `.firebaserc`, `database.rules.json` — Firebase Hosting + Realtime Database rules for project `councure-the-state`

The client talks to the server set by `SERVER_URL` at the top of the main script in `index.html`
(override with `?server=https://your-url` in the address bar for testing).

## Step 0 — Firebase (accounts, saved stats, history)

In the [Firebase console](https://console.firebase.google.com) for project `councure-the-state`:

1. **Authentication → Sign-in method**: enable **Email/Password** (and **Google** if you offer it).
2. **Realtime Database → Rules**: publish `database.rules.json` from this repo (see Step 2 below).
   The rules currently allow a signed-in user to write only their own profile data:
   - `displayName` (1–20 characters);
   - `displayName` (1–20 characters) only; read their own `users/{uid}`.
    - Coins, XP, trophies, items, unlocks, missions, daily and history are written only
      by the server (Firebase Admin).
     (server-written; the client only reads its own profile).
   - root-level `chats` and `trades` are denied (the server relays them).

> Current setup: `FIREBASE_SERVICE_ACCOUNT` is set on Render (the service reports
> `firebaseAdmin: true`), but the live build was still **v11** when this was written, so server-written
> rewards/purchases were not active until the v12 commit was redeployed. After redeploying, confirm
> `/health` shows `version:12` and `firebaseAdmin:true`. With the service account the v12 Admin writer
> is live and `/api/profile` no longer returns 503. Resume works either way because ID tokens are
> verified with Google's public keys when no service account is set. The client no longer writes
> stats/history. Never commit the key.

## Step 1 — Deploy the server (Render)

The server is a normal Node service:

- **Root directory**: `server`
- **Build command**: `npm install`
- **Start command**: `npm start` (runs `node server.js`)
- **Health check**: `GET /version` returns a short version string; `GET /health` returns JSON
  including `firebaseAdmin` and `firebaseIdTokenMethod` (`service-account` or
  `google-public-keys`; no secrets)

Environment variables (defaults in parentheses):

| Variable | Meaning |
| --- | --- |
| `PORT` | Port to listen on (Render sets this automatically) |
| `FIREBASE_SERVICE_ACCOUNT` | **Optional.** If set (JSON string or base64), the Firebase Admin SDK writes results/stats/history server-side and the server can send FCM pushes. ID tokens are still verified with Google public keys when it is absent, so resume works either way. Without it the game plays normally, the client writes its own history, and live FCM alerts are not sent. Never commit the key. |
| `ADMIN_TOKEN` | Token required for `GET /api/admin/backup` (server-side backup export). Set this on Render and pass it as `x-admin-token` when calling the endpoint. |
| `FIREBASE_DATABASE_URL` | Realtime Database URL (default `https://councure-the-state-default-rtdb.firebaseio.com`) |
| `QUICK_MATCH_WAIT_MS` (30000) | How long a Quick Match waits before offering "keep waiting / add bots" |
| `MASTERMIND_ROUND_MS` (30000) | Mastermind round length (can be shortened for testing, e.g. 5000) |
| `SHADOW_ROUND_MS` (40000) | Shadow War round length (shorten for testing, e.g. 8000) |
| `DIPLOMACY_ROUND_MS` (60000) | Diplomacy round length (shorten for testing, e.g. 8000) |

`GET /version` on this build returns `State Conquest server - v12 …` (v12: server-authoritative
coins/XP/trophies/unlocks/history, one-time purchase/claim/match ledger, daily 50 and 3x60
missions, leaderboard, admin backup, display/name APIs; one-time history reset only via
`tools/history-reset.js`; v11 verifies Firebase ID tokens with Google public keys when no
service account is set).

Quick Match **never** adds bots on its own: after the wait timer the player is offered
"Add Bots & Start" or "Keep Waiting", and bots are only added if they choose.

**Deploy order matters:** push to GitHub/Render first, confirm `https://concure-state.onrender.com/version`
shows the new version, then publish the client. The new client relies on the new server's
rules handshake and setup protocol.

## Step 2 — Publish the database rules and client

After Render shows the new server version and (when Admin is configured) `/health` reports
`firebaseAdmin: true`:

- **Realtime Database rules**: `firebase deploy --only database --project councure-the-state`
  (publishes `database.rules.json`; required before relying on server-written results)
- **Firebase Hosting**: `firebase deploy --only hosting --project councure-the-state`
- **Netlify**: site `statecounquestcom` serves the same `index.html`

Both hosts must serve the same `index.html` as the repo root.

Quick verification from a signed-in browser console (or any Firebase client):

```js
// Allowed in the current (no server Admin) setup: own profile + own stats/history
await db.ref("users/" + auth.currentUser.uid + "/displayName").set("MyName");
await db.ref("users/" + auth.currentUser.uid + "/wins").set(999);
await db.ref("users/" + auth.currentUser.uid + "/history").push({ result: "win", timestamp: Date.now() });
// Denied: another user's profile, root chats/trades
await db.ref("users/someone-else/displayName").set("x");
await db.ref("trades/test").set({});
await db.ref("chats/test").set({});
// After enabling FIREBASE_SERVICE_ACCOUNT and tightening the rules, the own-wins/history
// writes above would also be denied (the server writes them instead).
```

## History reset (v12, one-time, script only)

The one-time history reset is run with `tools/history-reset.js`, never over HTTP:

1. Set `FIREBASE_SERVICE_ACCOUNT` locally or on Render.
2. Dry run (writes a full backup, prints the exact deletions, changes nothing):
   `node tools/history-reset.js`
3. Review the backup file in `backups/` and the deletion list. The script also keeps
   coins, XP, trophies, items, unlocks, missions, daily and settings.
4. Apply (requires the backup path and both confirmations):
   `node tools/history-reset.js --apply --backup backups/<file> --confirm RESET_HISTORY --i-understand-that-history-will-be-empty`
5. The script writes `backups/.history-reset-applied`; a second run is blocked unless
   `--force-one-time` is passed with a new verified backup. It also sets
   `_meta/historyReset` in the database.

Email-only account count (before removing the email/password login forms):
`node tools/email-only-count.js` prints how many password-only accounts exist and how
they keep progress (link Google via "Save with Google"; the UID stays the same, so no
data is lost). Run it after setting `FIREBASE_SERVICE_ACCOUNT`; report the count and
wait for explicit approval before removing the email/password forms.

## Step 3 — What to test

### Solo
Menu → **Play Solo** → pick Game Mode, Bots (1–5), Countries (18 / 24 / 30 / 36), Map, Bot difficulty →
**Start Solo Game** → rules screen → **Let's Play**.

- **Rapid**, **Mastermind**, **Shadow War** and **Diplomacy** are all enabled in this build.
- **Rapid's neighbour map is unchanged** (v9 Voronoi-based corner-touching adjacency applies to Mastermind, Shadow War and Diplomacy only; Rapid keeps its original hand-written borders exactly).
- **Diplomacy** needs at least 3 sides: Solo offers 2–5 bots; Custom/Quick Free For All offers 3–6 players; Team Up offers only 3 teams of 2 (6 players). A Peace pacts On/Off toggle is available in Solo and Custom (on by default).
- 18 countries is disabled for 5–6 players (pick 24/30/36); the server enforces the same rule.
- Your last choices are remembered on the device (`sc_setup` in localStorage) and restored on reload.
- You should get 1 human + N bots with equal starting armies, one state each (Shadow War: **2 adjacent
  home states** each), spaced across the map.

### Quick Match
Menu → **Play Online** (Quick Match) → pick Game Mode, Players, Countries, Map, Bot difficulty →
**Find Match**.

- You are only matched with players who chose **exactly the same** mode, players, countries, map and difficulty.
- Waiting screen shows the chosen summary and `x/y` players with **Cancel**.
- After 30 s you get the offer: **Add Bots & Start** (fills only the missing slots) or **Keep Waiting**
  (stays queued, asked again later). Nothing is auto-filled.

### Custom Match
Menu → **Custom Match** → choose every setting (Game Mode, Free For All or Team Up, team size,
players, bots to add, countries, map, bot difficulty) → **Create Match** → share the 5-character code.

- The **host** can edit every setting inside the lobby; other players see a read-only summary that
  updates live. Non-host changes and non-host start attempts are rejected by the server.
- Team Up only allows totals that are a multiple of the team size (e.g. 2/team → 4 or 6 players); Diplomacy Team Up is only 3 teams of 2 (6 players).
- Diplomacy lobbies need at least 3 sides and have a host-controlled **Peace pacts** On/Off setting (on by default).
- Bots to add are capped by the slots left after humans join; the host presses **Start Match**.
- Joining with a bad/expired code shows an error and keeps you on the setup screen.

### Rules screen
Every match (Solo, Quick, Custom) shows the rules first. There is **no auto-start timer**.
**Let's Play** sends `rulesReady`; the match starts only when every connected human has pressed
Ready (shown as `x/y ready`). Bots always count as ready. A human who disconnects or leaves the
lobby drops out of the count, so the rest can start without them. Game timers/protection begin
only when the rules screen closes and the server emits `rulesBegin`.

### Mastermind (planned-orders mode)

Rounds are simultaneous and deterministic. Pick **Mastermind** on any setup screen (Solo, Quick or
Custom).

- **Round flow**: 30 s per round (server `MASTERMIND_ROUND_MS`), up to **3 orders per round**, at most
  one order per state. Tap one of your states → a valid target → choose troops in the picker →
  **＋ Add Attack Order / Add Reinforce Order**. The order appears in the **Orders** panel (with an
  arrow on the map) and stays hidden from opponents until the round resolves. **🔒 Lock In** resolves
  the round as soon as every human player has locked in (with no orders it shows **Pass & Lock In**);
  otherwise the round resolves when the timer hits 0:00. The round-result card lists captures, losses,
  repulses, reinforcements, border clashes and your key-city standing.
- **Move Capital** (once per match): during planning you may move your capital to any state you own
  with the **👑 Move Capital** button (confirmation prompt). It costs no order and applies before
  combat. Losing the chosen state later, or an automatic relocation, never uses up your one manual
  move.
- **Valid targets**: attacks only on neighbouring states — neutral states, or enemy states from
  round 4 on (**no attacks on other players in rounds 1–3**). Reinforcements only to your own / your
  team's states connected to the source through friendly land. The picker and the server apply the
  same checks.
- **Combat** (no randomness): an attack captures only if `attackers > 1.2 × defenders`; the winner
  keeps `attackers − defenders` troops. Otherwise the attack is repelled and defenders keep
  `defenders − attackers`. If both sides hit 0, the state becomes neutral.
  Resolution order: committed troops leave their sources → reinforcements land → armies crossing the
  same border in opposite directions clash 1-for-1 (survivors keep marching) → each remaining attack
  resolves largest force first (ties: lower state number).
- **Growth**: each round your capital grows **+4**, states connected to your capital through friendly
  land grow **+2**, cut-off states grow **+0**, all capped at **30** troops (states already above 30
  are never reduced). Losing your capital moves it to your strongest remaining state (lowest state
  number on ties).
- **Map markers**: 👑 capital = star with your colour ring; 👑 **leader** (most states at round start,
  then most troops; a tie means no leader) = crown on their capital; **key cities** (USA, Brazil, UK,
  Russia, China) = gold diamond; queued orders = red attack / blue reinforce arrows with troop count.
- **Prizes**: capturing a state from the leader gives **+5 troops on it immediately** (leader bounty).
  Capturing any state from another player or bot (not neutral) gives **+2 extra troops on your capital
  next round** (capture reward, 30 cap). Both prizes stack.
- **Win**: hold **3 of the 5 key cities for 3 consecutive rounds** → instant win. Otherwise the match
  ends after **round 25**: most key cities, then most states, then most troops; still level = draw.
  Last side standing also wins. The `gameOver` message explains the reason (`key_cities`,
  `round_limit`, `elimination`, `draw`).
- **Trades**: still available from the **🤝 Trade** button, but only **one trade offer per player per
  round**; accepted trades happen immediately and re-check capitals. Orders are re-checked when the
  round resolves, so orders for states you no longer own are dropped.
- **Rapid-only things are off in Mastermind**: the 90 s protection pill, the player-attack unlock and
  the real-time attack/reload path do not apply (`attack` emits are ignored by the server for
  planned modes).
- Solo Mastermind: you + 1–5 bots. Bots use the same validator and rules (easy / normal / hard change
  how many orders and how aggressively they commit, and they never attack players in rounds 1–3).

### Shadow War (fog of war + secret capital)

Pick **Shadow War** on any setup screen (Solo, Quick or Custom). It uses the same simultaneous,
deterministic planned-orders engine as Mastermind, with these differences:

- **Rounds**: 40 s each (server `SHADOW_ROUND_MS`), up to **3 orders per round** (one per state).
  No key cities, no streak win, **no trading** (the Trade button is hidden and the server rejects
  trade offers). Same tap-state → target → picker flow, queued-order arrows and 🔒 Lock In.
- **Home states**: every player starts with **2 adjacent states** holding 10 troops each.
- **Secret capital**: during round 1 each player picks one of their own states as capital from the
  **👑 Pick your secret capital** buttons in the Orders panel (can be changed until lock-in).
  Only you and your teammates see your capital (gold star on the map); enemies never see it. If
  nobody picks (or a bot does not), the safest own state is auto-picked when round 1 resolves
  (most neutral neighbours, fewest enemy neighbours, most troops). The capital never moves.
- **Fog of war**: troop counts are sent only for your states, your team's states and every state
  adjacent to any of them. Everywhere else the server sends `null`: the map shows ownership and a
  dashed **?** badge; the state info bar says `troops hidden`. A state's real count appears when
  you capture it, or for a state you spy on this round. Your own orders/combat only report events
  on states your side could see before the round resolved.
- **Spies**: **3 spy uses per player per match** (shared budget across rounds). Press **🕵️ Spy**
  (free action — not an order; works before or after locking in), then tap any state. The server
  replies with that state's exact troop count for the current round, shown to your whole side with
  a cyan 👁 marker; the spied player is not notified. Spying the same state twice in one round
  is refused (no second spy spent). Reveals last only for the current round.
- **Combat & growth**: identical to Mastermind (no attacks on other players in rounds 1–3;
  capture only if `attackers > 1.2 × defenders`; reinforcements first, then border clashes, then
  largest-first), except **every owned state grows +2 per round up to 30**.
- **Losing your capital**: if another player captures your capital at resolution you are
  eliminated at the end of that round — all states you still own become neutral with their current
  troops (your orders for that round still resolve). Your side fights on with its remaining
  players. **Last side standing wins.** If the last two sides lose their last capitals in the same
  round it is a draw. After round 25: most states → most troops → draw.
- **Spectating / eliminated**: a surrendered player (or a player whose elimination left their side
  with no states) sees the full map; an eliminated player whose side is still alive keeps that
  side's fog.
- **Bots** follow the same rules: they pick a capital in round 1, sometimes spend spies on hidden
  enemy states near their own land, and never attack players in rounds 1–3.

### Diplomacy (peace pacts + shared map majority)

Pick **Diplomacy** on any setup screen. It uses the planned-orders engine with these rules:

- **Rounds**: 60 s each (server `DIPLOMACY_ROUND_MS`), **3 orders per round**, at most one per
  state, full map (no fog, no key cities). Every player starts with 1 state / 10 troops. Rounds 1–3
  are expansion rounds (no attacks on other players); from round 4 you may attack neighbours.
  Deterministic combat: `attackers × 5 > defenders × 6` captures; reinforcements resolve first,
  then opposite-direction border clashes, then multi-attacker largest-first. Every owned state grows
  +2 per round up to 30.
- **Capital & visibility**: your starting state is your visible capital 👑. It has **no effect on
  growth, elimination or winning**, but it is shown on the map and in the Orders panel. You may move
  it to any state you own **once per match** during planning with **👑 Move Capital** (confirmation
  prompt) — it costs no order and applies before combat. If your capital is captured it relocates
  automatically to your strongest remaining state; that never uses up your one manual move.
- **Sides & win**: Free For All 3–6 players each own a side; Team Up is 3 teams of 2 (6 players).
  Win by controlling **at least half of all states** at the end of a round (checked before the
  round-25 fallback). Normal elimination applies; if no side reaches half the map, after round 25
  the most states → most troops → draw decides.
- **Leader & prizes**: at the start of each round the side with the most states (then most troops;
  a tie means no leader) is the **leader**, marked with a 👑 crown on their capital. Capturing a
  state from the leader gives **+5 troops on it immediately** (leader bounty). Capturing any state
  from another player or bot (not neutral) gives **+2 extra troops on your capital next round**
  (capture reward, 30 cap). Both prizes stack.
- **Peace pacts** (host toggle, default on): bilateral between two sides, proposed during planning
  by any member and accepted/declined by any member of the other side. A signed pact starts the
  next round and lasts 3 rounds; a side may hold pacts with several partners. Pacts and proposals
  are private to the two sides. Attacking a partner **breaks the pact publicly**: everyone gets one
  whole-screen red flash + siren for 1 second, an announcement `⚠️ [Name] broke the peace pact!
  No new troops for 2 rounds`, and the breaker's name and states are highlighted. The breaker's
  side gains **no new troops for 2 rounds** (no growth, no prizes — rounds R+1 and R+2 after a
  breach in round R). Breaking another pact restarts the 2 rounds. Pacts end when a side is
  eliminated or surrenders (or the host turns pacts off).
- **Trading**: one outgoing offer per player per round; unanswered offers expire on the server after
  25 seconds; accepted trades execute immediately and cancel any queued orders involving the traded
  states. Offers and answers travel only over Socket.IO (no browser Firebase `trades/` relay). Bots
  are answered by the server (after a short pause) and never send offers.
- **Chat**: server-relayed over Socket.IO with per-audience filtering (no public channel in
  Diplomacy: **side chat + private messages**; only pact breaches are announced publicly). Rapid
  keeps Everyone (+ Team) + PMs; other team modes use side chat + PMs; Mastermind/Shadow FFA are PM
  only. Firebase `chats/` is no longer used.
- **Bots** follow the same rules (they may propose/accept pacts; difficulty changes decision quality
  only, never resolution).

Quick server-side smoke tests (no browser) run from the repo root:

```powershell
node server/server.js            # then GET http://localhost:3000/version -> v8 diplomacy
MASTERMIND_ROUND_MS=5000 SHADOW_ROUND_MS=8000 DIPLOMACY_ROUND_MS=8000 PORT=3000 node server/server.js   # short rounds for manual testing
```

## Notes / limitations

- Rapid (current rules): continuous +1 troop/sec growth, real-time marching, 90 s opening protection
  where you can only expand into neutral states, then attacks on players (attackers must outnumber
  defenders), last side holding states wins. Team Up teammates share a colour and can reinforce each other.
- Mastermind, Shadow War and Diplomacy are all live (see above).
- Results/history are written by the game server as `win`, `loss` or `draw` and keep the chosen mode
  (`gameMode`, so `mastermind`, `shadow` and `diplomacy` are recorded); summary, rules and round
  results explain why a planned-orders match ended. The history screen shows draws separately and
  does not count them as losses. Surrender, leave and disconnect are recorded as a loss for the
  departing player only; the remaining players are recorded when the match ends.
- Player names are rendered as plain text everywhere in lobbies and history (HTML is never parsed).
- Accounts are Firebase Auth. Signed-in clients read only their own profile live (`users/{uid}`),
  and the server verifies Firebase ID tokens (`auth` Socket.IO event) before attaching a uid to a
  player, so only server-verified players can have results written for them.
- Stats, games played and history live in the Realtime Database. Client writes to
  `wins`/`gamesPlayed`/`captures`/`conquered`/`history`, `chats/` and `trades/` are denied by
  `database.rules.json`.
