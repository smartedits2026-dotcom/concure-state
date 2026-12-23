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

- Only **Rapid** is enabled in this build; Mastermind, Shadow War and Diplomacy show **Coming soon**.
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
Every match (Solo, Quick, Custom) shows the rules for the chosen mode first. **Let's Play** sends
`rulesReady`; the match starts when everyone is ready (the server starts it after 20 s at most).
Game timers/protection begin only when the rules screen closes.

## Notes / limitations

- Rapid (current rules): continuous +1 troop/sec growth, real-time marching, 90 s opening protection
  where you can only expand into neutral states, then attacks on players (attackers must outnumber
  defenders), last side holding states wins. Team Up teammates share a colour and can reinforce each other.
- Mastermind, Shadow War and Diplomacy are next in the build order; their buttons unlock as each
  server engine lands.
- Player names are rendered as plain text everywhere in lobbies and history (HTML is never parsed).
- Accounts are Firebase Auth; stats, games played, history and leaderboard live in the Realtime Database.
