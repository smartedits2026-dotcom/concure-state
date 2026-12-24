# State Conquest — Setup Guide

## What's in this repo

- `index.html` — the whole game client (single file, any modern browser)
- `server/server.js` — Node.js + Socket.IO multiplayer server (authoritative game rules)
- `firebase.json`, `.firebaserc` — Firebase Hosting config for project `councure-the-state`

The client talks to the server set by `SERVER_URL` at the top of the main script in `index.html`
(override with `?server=https://your-url` in the address bar for testing).

## Step 0 — Firebase (accounts, saved stats, history)

In the [Firebase console](https://console.firebase.google.com) for project `councure-the-state`:

1. **Authentication → Sign-in method**: enable **Email/Password** (and **Google** if you offer it).
2. **Realtime Database → Rules**: publish rules that let signed-in users read the leaderboard and only
   write their own profile/history:

```json
{
  "rules": {
    "users": {
      ".read": "auth != null",
      "$uid": {
        ".write": "auth != null && auth.uid === $uid"
      }
    }
  }
}
```

> Client-side `recordGameResult` still writes `users/{uid}/history`. Server-written results (so a
> modified client cannot forge wins) need a Firebase service account on the server — planned as a
> separate hardening step (`FIREBASE_SERVICE_ACCOUNT` env var on Render).

## Step 1 — Deploy the server (Render)

The server is a normal Node service:

- **Root directory**: `server`
- **Build command**: `npm install`
- **Start command**: `npm start` (runs `node server.js`)
- **Health check**: `GET /version` returns a short version string

Optional environment variables (defaults in parentheses):

| Variable | Meaning |
| --- | --- |
| `PORT` | Port to listen on (Render sets this automatically) |
| `QUICK_MATCH_WAIT_MS` (30000) | How long a Quick Match waits before offering "keep waiting / add bots" |
| `RULES_WAIT_MS` (20000) | Max time on the rules screen before the match starts anyway |
| `MASTERMIND_ROUND_MS` (30000) | Mastermind round length (can be shortened for testing, e.g. 5000) |

`GET /version` on this build returns `State Conquest server - v6 mastermind: planned-orders engine …`.
The Mastermind client needs v6: do not publish `index.html` until Render shows v6.

Quick Match **never** adds bots on its own: after the wait timer the player is offered
"Add Bots & Start" or "Keep Waiting", and bots are only added if they choose.

**Deploy order matters:** push to GitHub/Render first, confirm `https://concure-state.onrender.com/version`
shows the new version, then publish the client. The new client relies on the new server's
rules handshake and setup protocol.

## Step 2 — Publish the client

- **Firebase Hosting**: `firebase deploy --only hosting --project councure-the-state`
- **Netlify**: site `statecounquestcom` serves the same `index.html`

Both hosts must serve the same `index.html` as the repo root.

## Step 3 — What to test

### Solo
Menu → **Play Solo** → pick Game Mode, Bots (1–5), Countries (18 / 24 / 30 / 36), Map, Bot difficulty →
**Start Solo Game** → rules screen → **Let's Play**.

- **Rapid** and **Mastermind** are enabled in this build; Shadow War and Diplomacy show **Coming soon**.
- 18 countries is disabled for 5–6 players (pick 24/30/36); the server enforces the same rule.
- Your last choices are remembered on the device (`sc_setup` in localStorage) and restored on reload.
- You should get 1 human + N bots with equal starting armies, one state each, spaced across the map.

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
- Team Up only allows totals that are a multiple of the team size (e.g. 2/team → 4 or 6 players).
- Bots to add are capped by the slots left after humans join; the host presses **Start Match**.
- Joining with a bad/expired code shows an error and keeps you on the setup screen.

### Rules screen
Every match (Solo, Quick, Custom) shows the rules first. **Let's Play** sends
`rulesReady`; the match starts when everyone is ready (the server starts it after 20 s at most).
Game timers/protection begin only when the rules screen closes.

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
- **Map markers**: 👑 capital = star with your colour ring; **key cities** (USA, Brazil, UK, Russia,
  China) = gold diamond; queued orders = red attack / blue reinforce arrows with troop count.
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

Quick server-side smoke tests (no browser) run from the repo root:

```powershell
node server/server.js            # then GET http://localhost:3000/version -> v6 mastermind
MASTERMIND_ROUND_MS=5000 PORT=3000 node server/server.js   # short rounds for manual testing
```

## Notes / limitations

- Rapid (current rules): continuous +1 troop/sec growth, real-time marching, 90 s opening protection
  where you can only expand into neutral states, then attacks on players (attackers must outnumber
  defenders), last side holding states wins. Team Up teammates share a colour and can reinforce each other.
- Mastermind is live (see above). Shadow War and Diplomacy are next in the build order; their
  buttons unlock as each server engine lands.
- Results/history keep the chosen mode (`gameMode`) and mode name; summary, rules and round results
  explain why a Mastermind match ended.
- Player names are rendered as plain text everywhere in lobbies and history (HTML is never parsed).
- Accounts are Firebase Auth; stats, games played, history and leaderboard live in the Realtime Database.
