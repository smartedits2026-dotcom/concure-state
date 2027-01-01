# State Conquest — Native Android/iOS App: Setup, Build, Signing, Test Report

**Status (1 Jan 2027):** The Capacitor 9 project in `mobile/` is complete, and Android builds
have been produced in this environment: a debug APK and signed release APK/AAB v1-v6 are in
`mobile/dist/` (details in §7). This environment has no physical Android/iOS device and no
Apple toolchain, so **no real-device run and no iOS build** were produced here. The project
builds with Android Studio, the CLI, or the included GitHub Actions workflow. The live server
is deployed and reports **v12** (server-authoritative rewards).

`https://concure-state.onrender.com/version`

The website's reconnect handler now re-sends the Firebase ID token with `resumeGame` (the native
bundle is built from the same file). Server changes are live on Render automatically from GitHub.

## Quick start

1. Install `mobile/dist\StateConquest-release-v6.apk` over any v1-v5/debug install (same package
   and upload key, versionCode 6) — no uninstall, data preserved. v6 removes the in-app alert
   button, sends the Firebase ID token with the resume request, asks for notification permission
   once per install, and keeps notifications on by default. Google sign-in is configured.
   Email login also works.
2. If you change Firebase config or need a new build: place a fresh `google-services.json` at
   `mobile/android/app/google-services.json`, ensure the Web client id in
   `mobile/capacitor.config.json`, bump `versionCode` in `mobile/android/app/build.gradle`, then
   rebuild (`npm run build:web` + `npx cap sync android` + `gradlew.bat assembleRelease`/
   `bundleRelease`) and install over the top. See §2 for console/SHA-1 details.
3. For server-sent live pushes, set `FIREBASE_SERVICE_ACCOUNT` on Render (§2). Local comeback
   reminders and ID-token verification/resume work without it (the server uses Google public
   Firebase keys); only server-written results and FCM pushes need the service account.

Then run the §7 real-device checklist (especially Google sign-in and resume after backgrounding).

---

## 1. What is in the box

- `mobile/` — Capacitor 9 Android + iOS project (app id `com.stateconquest.app`, name
  "State Conquest").
- `mobile/www` — generated web bundle (built from the root `index.html` by
  `mobile/tools/build-mobile.js`). It vendors Socket.IO, Firebase compat, d3-delaunay and the
  fonts locally, so the native app never loads a CDN. Online play still reaches Render.
- `mobile/src/mobile-bridge.js` — native-only bridge, injected into the bundle:
  - Google Sign-In through the native plugin + Firebase credential (the web popup is blocked
    in a WebView); email login is unchanged.
  - Session save/restore, pause/resume reconnect and `resumeGame`.
  - Comeback reminders: local notifications at 1, 3 and 7 days at 10:00 (no night alerts),
    max 3, cancelled on return/return-to-menu.
  - FCM/APNs token registration and tap-to-resume; on/off toggle that also unregisters.
  - Full-screen/safe-area handling, Android back handling, hiding the PWA bell/install UI.
- `mobile/tools/build-mobile.js` — builds `mobile/www` from `index.html` (vendored libs, safe
  areas, bridge + Google client id injected).
- `mobile/tools/fetch-vendor.js` — downloads the vendored libraries/fonts (run when versions change).
- `mobile/tools/make-android-icons.py/.js` and `mobile/tools/make-ios-assets.py/.js` — regenerate
  launcher/splash assets from `mobile/resources/icon.png` and `splash.png` (both are the new logo).
- `mobile/android/`, `mobile/ios/` — native projects (Capacitor 9).
- `server/server.js` — session resume by uid, 2-minute disconnect grace, FCM hooks, 2-minute
  retention of finished results; `server/resume-test.js` is a regression test.
- `.github/workflows/android-build.yml` (active path; see note below) — builds a debug APK and,
  with secrets, a signed release AAB. A reference copy is in `mobile/tools/android-build.yml`.
  This environment's Git token cannot push `.github/workflows/` (no `workflow` scope), so the
  active file was kept as a reference; add it via the GitHub web UI or a token with that scope.
- `MOBILE_SETUP.md` (this file), `SETUP_GUIDE.md` (deployment/history/rules, updated for the
  current client-side history setup).

### Google/FCM configuration state

`mobile/capacitor.config.json` now contains the Web OAuth client ID from the provided
`google-services.json` (client_type 3), and the v6 build in `mobile/dist/` was built with that
JSON for package `com.stateconquest.app`; its certificate hash matches the release upload key
(SHA-1 `95:81:43:DA:84:87:A0:94:01:0E:89:3B:39:A1:6B:AC:0B:05:E6:E3`). The bridge calls
`GoogleSignIn.initialize({ clientId: GOOGLE_ID })` — the plugin's option is `clientId` on all
platforms; v2 passed `serverClientId`, which Android rejected with "clientId must be provided."
v6 re-sends the Firebase ID token before `resumeGame` and includes it in the resume payload
(fixing the "session expired" race), and requests notification permission once per install. The
live server verifies that token with Google's public Firebase keys when
`FIREBASE_SERVICE_ACCOUNT` is unset, so resume works without the service account; server-written
results and live FCM still need it. The repo does not commit `google-services.json` (gitignored);
for a rebuild after changing config, place a fresh JSON there and bump versionCode. Email login
always works.

---

## 2. Accounts, keys and console settings (checklist)

### Google Play Console
- Google Play Developer account (one-time US$25). Create an app with **package name
  `com.stateconquest.app`** (must equal `mobile/capacitor.config.json` → `appId`), default
  language, store listing, content/data-safety declarations.
- Use **Play App Signing**; upload your own keystore as the upload key. Play re-signs for users.
- Upload an **Android App Bundle (.aab)** for Play; use a signed APK only for direct/sideload
  testing. Internal testing track is the fastest way to install on a device.

### Firebase (the existing project `councure-the-state`)
1. **Project settings → Your apps → Add app → Android** with package name
   `com.stateconquest.app`. Download `google-services.json` and place it at
   `mobile/android/app/google-services.json`. Do **not** commit it (it is gitignored).
   This is required for FCM and for Google Sign-In/Google Play services on Android.
   The `google-services.json` supplied for v2 is for this package and its certificate hash
   matches the release upload key, so v2 is already configured; no new app registration is
   needed for v2.
2. **Authentication → Sign-in method**: enable **Email/Password** and **Google**.
   For Google, the Android app's SHA-1/SHA-256 must be registered (see Google Cloud below)
   and the Web OAuth client configured; Firebase Auth will use the Web client for the ID token.
3. **Cloud Messaging**: Firebase Cloud Messaging API (V1) enabled (normally automatic). FCM
   delivery needs the Android app's `google-services.json` and the token registered by the app.
4. **Server-side history/pushes (optional)**: Project settings → Service accounts → Generate
   private key → set `FIREBASE_SERVICE_ACCOUNT` on Render (raw JSON or a JSON string/base64;
   never commit). With it, `/health` shows `firebaseAdmin: true`, the server writes results
   (and the client only reads its own profile), and FCM live alerts can be sent.
   Without it: `/api/profile` returns 503, rewards/purchases do not persist, the leaderboard is unavailable and FCM live alerts are not sent.
   ID-token verification — and therefore resume — does not need this: the server falls back to
   Google's public Firebase keys, so `/health` may show `firebaseAdmin: false` with
   `firebaseIdTokenMethod: "google-public-keys"` while resume still works.

### Google Cloud / OAuth for Google Sign-In
- Get your signing fingerprints:
  - Debug keystore: `keytool -list -v -keystore "%USERPROFILE%\.android\debug.keystore" -alias androiddebugkey -storepass android -keypass android`
  - Upload/release keystore: same command with your keystore and alias.
- Google Cloud Console → **APIs & Services → Credentials → Create credentials → OAuth client ID**:
  - **Android** client: app name, package `com.stateconquest.app`, SHA-1 and SHA-256.
  - **Web** client: for the native plugin's `serverClientId` (the Web OAuth client id ending
    in `.apps.googleusercontent.com`). This is what goes in
    `mobile/capacitor.config.json → plugins.GoogleSignIn.serverClientId`.
- Enable the necessary APIs (Google Sign-In/Identity Toolkit as prompted by Firebase Auth) and
  make sure Firebase Auth's Google provider uses the Web config. A mismatch here produces
  `DEVELOPER_ERROR` on the device.
- After changing `serverClientId`, rebuild the web bundle: `npm run sync` (or
  `npm run build:web` + `npx cap sync android`). The placeholder in the repo must be replaced.

### Render (game server)
- Connected to GitHub `smartedits2026-dotcom/concure-state`, auto-deploy on push to `main`.
- Root `server`, build `npm install`, start `npm start`, health `/health`, version `/version`.
- Optional env: `FIREBASE_SERVICE_ACCOUNT` (see above). Other tunables:
  `DISCONNECT_GRACE_MS` (default 120000), `QUICK_MATCH_WAIT_MS`, round timers.
- Free instances sleep (§6). A keep-alive ping to `/health` every 10–14 minutes (external
  cron/scheduled service) or a paid plan keeps it warm for live play.

### Apple / iOS (only if you have a Mac + Apple Developer account, US$99/yr)
- Apple Developer Program, Xcode (latest), bundle id `com.stateconquest.app`, signing team,
  Push Notifications capability + an APNs key/asset for FCM, App Store/TestFlight setup.
- iOS cannot be built or tested from this Windows environment. The iOS assets have been
  regenerated from the new logo, but building requires macOS/Xcode.

---

## 3. Build and sign (Android)

### Option A — Android Studio (beginner-friendly)
1. Install Android Studio (includes a JDK; accept the SDK/license prompts).
2. Put `google-services.json` in `mobile/android/app/`.
3. Set the Web OAuth client id in `mobile/capacitor.config.json` (§2), then in `mobile/`:
   ```
   npm ci
   npm run build:web
   npx cap sync android
   ```
   (or `npm run sync:android`; on this Windows/OneDrive setup use `npm.cmd` if npm scripts are blocked by execution policy.)
4. Create a release keystore once (if you don't have one) and back it up offline:
   ```
   keytool -genkeypair -v -keystore release.keystore -alias stateconquest -keyalg RSA -keysize 2048 -validity 10000
   ```
   Put it at `mobile/android/app/release.keystore`.
5. Create `mobile/android/keystore.properties` (gitignored):
   ```
   storeFile=app/release.keystore
   storePassword=YOUR_STORE_PASSWORD
   keyAlias=stateconquest
   keyPassword=YOUR_KEY_PASSWORD
   ```
   `android/app/build.gradle` reads this for release signing; debug builds don't need it.
   If it is missing, a release build fails intentionally (no unsigned/debug-signed release).
6. In Android Studio: **File → Open** → `mobile/android`, let Gradle sync.
   - Testing APK: **Build → Build Bundle(s)/APK(s) → Build APK(s)** (release variant if signed,
     or debug for quick testing).
   - Play: **Build → Generate Signed Bundle / APK → Android App Bundle**, choose the release
     keystore, version 1.0 (or higher).
   Or CLI:
   ```
   cd mobile
   npm ci
   npm run build:web
   npx cap sync android
   cd android
   gradlew.bat assembleRelease            # Windows
   gradlew.bat bundleRelease              # AAB for Play (Windows)
   # macOS/Linux: ./gradlew assembleRelease / bundleRelease
   ```
7. Outputs:
   - `android/app/build/outputs/apk/release/app-release.apk` (sideload/testing)
   - `android/app/build/outputs/bundle/release/app-release.aab` (Play)
8. **Bump `versionCode` (and `versionName`) in `android/app/build.gradle` for every update.**
   The stores reject an update with the same versionCode.
9. Install a debug APK for testing: transfer it to the phone, allow "install unknown apps" for
   the browser/file manager, open it; or `adb install -r app-debug.apk`.
   For Play, upload the AAB to Internal testing and install via the link.

### Option B — GitHub Actions (no local Android SDK)
- `.github/workflows/android-build.yml` runs on push (relevant paths) or manual dispatch.
  It runs the server resume tests, builds the web bundle, syncs Android, builds a **debug APK**,
  and builds a **signed release AAB** when the keystore secret is present.
- Repo secrets: `ANDROID_KEYSTORE_BASE64` (base64 of the keystore),
  `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`.
  Optional: `GOOGLE_SERVICES_JSON` (base64 of `google-services.json`) so CI can write it.
- Actions → Android build → Run workflow; download `state-conquest-debug-apk` and/or
  `state-conquest-release-aab`.
- This builds artifacts; publishing to Play still uses Play Console (or a separate supply/fastlane step).

---

## 4. Updates, icons, and "no reinstall"

- A signed release APK/AAB for versionCode 1 is already in `mobile/dist/` (see §7). For the next
  update, bump `versionCode`/`versionName` and rebuild with the same upload key
  (`mobile/android/app/release.keystore` + `keystore.properties`, or CI secrets), then install
  over the top. The debug APK is not an update base for the release build.
- **Server changes** deploy from GitHub → Render automatically and need no app update. The
  website (Firebase Hosting/Netlify) is published separately; the mobile app talks to the same
  Render URL.
- **Bundled web changes** (`index.html`, libs, bridge) require a new app build/version: rebuild
  (`npm run sync`), bump `versionCode`, and ship a new AAB/APK. Play auto-updates installed
  users; for sideload, install the new APK **over the top** (same package + signing key) — no
  uninstall, app data preserved.
- **Icon changes** ship with that over-the-top update; Android does not require reinstall.
  If the launcher keeps showing the old icon, reboot, clear the launcher's cache/settings, or
  re-add the home-screen shortcut. (For the website PWA, re-adding the shortcut is the
  reliable workaround because the OS caches the home-screen icon.)
- iOS: update through TestFlight/App Store or an over-the-air build; same bundle id/signing team.
  No reinstall needed.

---

## 5. Behavior implemented (requirements map)

- **Native app, local assets:** all libs/fonts bundled; no CDN at runtime; online play hits Render.
  (The root website still uses its existing CDN-less/local setup as before.)
- **Google sign-in:** native plugin → Firebase credential; email login retained. Web popup is
  not used in the WebView. Requires the Web OAuth client id + Android OAuth client/SHA-1/256
  and Firebase Auth Google enabled.
- **Full screen/safe areas:** `viewport-fit=cover`, safe-area padding, landscape/portrait handling,
  status bar/splash configuration. Back button: exits off-match; during a match it does not
  close the game (use the HUD Surrender/Leave). This avoids accidental match loss.
- **Minimize/return:** same screen and match. The bridge saves the room id every 10 s and on
  pause; on resume/connect it re-emits `resumeGame`; the server reclaims the original seat by
  uid within 2 minutes. If the app was closed past the grace, resume returns `gameLost` → menu.
  If the match already ended, the server returns the stored `gameOver` result (retained 2 min).
- **Server disconnect behavior:** a disconnected human is held ~2 minutes (env
  `DISCONNECT_GRACE_MS`) instead of being removed; on return they reclaim the seat. If the match
  ends, the result is kept for 2 minutes for late returns.
- **Comeback reminders:** local notifications at 1, 3 and 7 days, scheduled at 10:00 (no night
  alerts), max 3, cancelled when the app returns from background and rescheduled when it is
  backgrounded with a match. The OS permission is requested once per install on first launch
  (Android 13+ POST_NOTIFICATIONS) and never re-prompted. They are device-side, so they still
  fire if the server is asleep.
- **Live FCM/APNs:** match ready, a player pressed Ready, trade offer, peace proposal, pact
  broken. Text is generic (no hidden info). Tap carries `roomId` and resumes that match/result.
  Notifications are on by default with no in-app toggle (removed on request); turn them off/on
  in Android settings, and a previously saved "off" preference is honored. Requires
  `google-services.json`, a token registered via `registerPush`, and (for server-sent pushes)
  `FIREBASE_SERVICE_ACCOUNT` on Render. ID-token verification/resume works without it via
  Google's public Firebase keys.
- **PWA features remain** on the website (notifications bell, install prompt, chat/match alerts,
  auto-update). The native app hides the PWA bell and uses the native channels.
- **Render sleep** affects live availability/pushes, not the rules or local reminders (§6).

---

## 6. What Render sleep affects

- Free Render instances spin down after roughly 15 minutes with no traffic; waking takes
  ~30–60 seconds or more (cold start).
- While asleep: no realtime connections (sockets drop/queue), matchmaking is delayed, and
  **server-sent FCM pushes may be delayed or fail**. The 2-minute disconnect grace and the
  2-minute result retention are server timers and do not advance while the process is asleep;
  a player who disconnects during a sleep may not be timed out until the server wakes.
- Not affected: game rules/design; the static website; **local** notifications/reminders
  scheduled on the device (the phone fires them); a match already in progress on a warm server
  may drop its sockets, and players must reconnect/rejoin.
- Mitigation: ping `https://concure-state.onrender.com/health` every 10–14 minutes from an
  external scheduler (or use a paid always-on plan). Keep-alive reduces cold starts but does
  not guarantee instant push delivery during deploys/sleep. For competitive play, use a paid
  always-on server.

---

## 7. Test report

### Verified in this environment (local, automated)
- `node server/resume-test.js` (with a short test grace) — all passed:
  - a brand-new socket with the same uid reclaims the **same seat** and receives live `gameState`;
  - `registerPush` stores the FCM token under `users/{uid}/pushToken`;
  - after the grace expires, a late resume is rejected with `gameLost`;
  - a 2-player custom match: guest surrender + leave ends the match, the winner receives
    `gameOver`, and a late resume by the winner returns the stored result (not "lost");
  - a planned-order (Mastermind) match: surrender ends it with a result and the result is
    retained for late resume;
  - the single end path emits `gameOver` once, sets phase `over`, clears timers and archives
    the payload; `gameOver` includes `roomId`.
- `node --check server/server.js` passes. Live `https://concure-state.onrender.com/version`
  returns v10 with the new feature list (verified after deploy).
- Mobile bundle: `node tools/build-mobile.js` succeeds; `mobile/www` contains no CDN references
  (fonts/socket.io/Firebase/d3 are local); the bridge is inlined/copied and matches
  `mobile/src/mobile-bridge.js`; `cap sync android` succeeds; the bundle is ~354 KB HTML plus
  local vendor files.
- Android/iOS launcher icons and splash regenerated from the new logo (pixel comparison diff 0
  for the 1024 icon/2732 splash; mipmap diffs < 1 from resizing).
- `server/resume-test.js` is wired as `npm run test:resume` and runs in the Android build workflow.

### Builds produced in this environment
- `mobile/dist\StateConquest-debug-v1.apk` — 13,965,257 bytes, versionCode 1, signed with the
  Android debug key (cert SHA-256 `159bccc7…24`). Quick testing only.
- `mobile/dist\StateConquest-release-v1.apk` — 8,522,611 bytes, versionCode 1, signed with the
  project upload key (cert SHA-256 `05:74:4E:56:…:15:88:50`). Use this for installation and
  in-place updates.
- `mobile/dist\StateConquest-release-v1.aab` — 9,395,462 bytes, same upload key; for Play.
- `mobile/dist\StateConquest-release-v6.apk` — 8,526,247 bytes, versionCode 6, versionName
  1.0.5, signed with the upload key; removes the in-app alert button, sends the Firebase ID
  token with the resume request, and keeps the one-time notification permission. Install over
  v5/v4 (same key) with no uninstall.
- `mobile/dist\StateConquest-release-v6.aab` — 9,396,071 bytes, same key/config; for Play.
- v6 hashes: APK `E3236E7B818DBD9856503483646C482183E558179C51AE45815ECE7D04A90411`,
  AAB `D57D6FAE9707AC427BD1C63AAD30639EF260064071B2707A430BFEE872B76D07`.
- `mobile/dist\StateConquest-release-v4.apk` — 8,526,539 bytes, versionCode 4, versionName
  1.0.3, signed with the upload key; includes the Google/Firebase config, the fixed bridge
  (`clientId`), the resume/auth ordering fix and a one-time notification permission prompt.
  Superseded by v6; kept for reference.
- `mobile/dist\StateConquest-release-v4.aab` — 9,396,353 bytes, same key/config; for Play.
- v4 hashes: APK `3CC6C1089B48DFD86F0CFE88EDC4565EB6DA9859E3907ADD125336A2497B2EB6`,
  AAB `86552A140262DA9AB4355B4EA7B7232A748843A816DA17995E15BCE76457ABEB`.
- `mobile/dist\StateConquest-release-v3.apk` — 8,526,075 bytes, versionCode 3, versionName
  1.0.2, signed with the upload key; built with the provided `google-services.json` and the
  fixed Google bridge (`clientId`). Its resume could still race (resumeGame before the id
  token) and re-prompted notification permissions. Kept for reference only; use v6.
- `mobile/dist\StateConquest-release-v3.aab` — 9,395,896 bytes, same key/config; for Play.
- v3 hashes: APK `34F721A6BFA93ABEA2245AC323D7E8353B94F91CF3CC909A5D72A25DE94D450E`,
  AAB `AEE17625C0288021C552B3973B01CA3B85702C21629FEA1150B3B8D2F51447C5`.
- `mobile/dist\StateConquest-release-v2.apk` — 8,526,079 bytes, versionCode 2, versionName
  1.0.1, signed with the upload key; built with the provided `google-services.json`, but its
  bridge passed `serverClientId`, so Android failed with "clientId must be provided." Kept for
  reference only; use v6.
- `mobile/dist\StateConquest-release-v2.aab` — 9,395,908 bytes, same key/config; for Play.
- v2 hashes: APK `CAF381E258D8CCFEC89A046CCC264F54E24FE629F7ECD1BED8D6D92FACA499A8`,
  AAB `BB1DDFB4216D6C170358638D61F2EB61875D7CBB939BAA89C2F95D59492F14C6`.
- Hashes and install steps: `mobile/dist/README.txt`.
- The release upload key is generated and stored at `mobile/android/app/release.keystore`, with
  credentials in `mobile/android/keystore.properties` (both gitignored). Back them up offline;
  without them you cannot build new updates signed with the same key. The debug APK uses a
  different certificate, so uninstall a debug install before installing the release build.
- Built with Android SDK 37.2 / Build-Tools 37, JDK 21, Gradle 9.8.2, AGP 9.4.1.

### Not verified (cannot be in this environment)
- **No physical Android/iOS device run**: the APK/AAB are built and signature-verified, but
  not installed on hardware. The v6 build includes the Google/Firebase config, the alert-button
  removal, the resume/auth ordering and the one-time permission prompt, but the real Google
  sign-in sheet, FCM delivery, notification permission/reminders, back gesture, safe-area,
  performance or over-the-top update test still need a device.
- **GitHub Actions not executed** from here (no run triggered); the workflow is the first place
  to produce a build. Its steps mirror the manual CLI steps. This token cannot push
  `.github/workflows/`; add the YAML via the web UI or use a token with the `workflow` scope.
- iOS sync/build requires macOS/Xcode. In this environment `cap sync ios` copies the web
  assets but fails on the SPM symlink (`EPERM` creating
  `ios/App/CapApp-SPM/symlinks/capacitor-ios`) even outside OneDrive, so the iOS project cannot
  be fully synced/built here. On a Mac, run `npm run sync:ios` (Xcode + an Apple Developer team
  are required for signing/build).

### Real-device test checklist (after building)
1. Install v6 over the previous release (or the debug APK for a first smoke test); check app
   name/icon/splash. Email sign-in; start a quick solo match; background it and return — same
   screen/seat/match. Force-stop and reopen — resume. Background past the grace and return —
   expected `gameLost`/menu (or a result if the match ended). Confirm there is no in-app alert
   button and that notifications are on by default after the one-time OS prompt.
2. Google sign-in (native sheet); confirm account, matchmaking, and that no web popup appears.
3. Enable notifications; allow the permission. Trigger a live alert (a friend presses Ready,
   sends a trade offer, proposes a pact, or a pact breaks). Confirm the tap opens the right
   match/result. There is no in-app alert toggle (removed on request): turn notifications off/on
   in Android settings (Notifications > State Conquest) and return to the app to confirm the push
   token is unregistered/re-registered. Test reminder timing (temporarily lower the 1/3/7-day
   offsets for a smoke test) and confirm no night alerts and at most 3 pending reminders.
4. Custom match: create/join code, both Ready, one surrenders/leaves; winner sees the result.
   Then install the next build over the top; confirm data/settings preserved, versionCode bump,
   and the new icon (reboot/clear launcher cache if the icon lags).
5. Notched/folded devices: safe areas, full-screen, back gesture (off-match exits, in-match
   blocked), offline/cold-start behavior, Render cold start delay.
Record: device/model, OS/build, app version, pass/fail, screenshots, and any error codes
(Google `DEVELOPER_ERROR`, FCM `messaging/registration-error`, etc.).

---

## 8. Troubleshooting

- **Google `DEVELOPER_ERROR` / sign-in loop:** package name or SHA-1/SHA-256 mismatch, wrong
  Web vs Android OAuth client, Firebase Auth Google not enabled, or `serverClientId` not
  rebuilt. Re-check §2 and rerun `npm run sync`.
- **No FCM notifications:** missing `google-services.json`/wrong package; notifications blocked
  in OS settings or Android 13+ permission denied; no `FIREBASE_SERVICE_ACCOUNT` on Render so
  the server cannot send; token not registered (check `registerPush`/server logs). Test with a
  second device/account and a manual server push if possible.
- **Local reminders don't appear:** permission denied, battery optimization/force-stopped app,
  missing `ic_stat_notify` (added), or the reminders were cancelled because the app returned.
  For a smoke test, temporarily shorten the offsets in `mobile/src/mobile-bridge.js`, rebuild.
- **Release build fails:** missing/incorrect `android/keystore.properties` (path `storeFile`,
  passwords, alias), missing keystore, or an unsigned release task. Check the Gradle log; ensure
  `versionCode` is bumped for updates.
- **App update / icon:** install over the top with the same package and signing key; bump
  versionCode. If the icon lags, reboot/clear launcher cache or re-add the shortcut. Play:
  upload an AAB, use Play App Signing, and meet the target API level requirements.
- **Sync issues on Windows/OneDrive:** keep the project outside OneDrive if `cap sync`/Gradle
  hits EPERM or symlink errors; use `npm.cmd` if npm scripts are blocked by execution policy.
- **Render cold start:** expect the first connection to be slow; keep warm with a ping or paid
  plan; see §6.

---

## 9. Security / secrets

- Never commit `FIREBASE_SERVICE_ACCOUNT`, `google-services.json`, keystores, `keystore.properties`,
  or passwords. `mobile/android/.gitignore` covers keystores, `keystore.properties` and
  `google-services.json`; the service account lives only in Render's environment.
- Use Play App Signing and keep the upload keystore backed up offline; rotate it if leaked.
- Before sharing the repo, verify no secrets are tracked:
  `git grep -n -E "BEGIN (RSA|OPENSSH|EC) PRIVATE KEY|FIREBASE_SERVICE_ACCOUNT|client_secret"`,
  and check `git status` for keystore/JSON files.
- The repo contains no service-account key or keystore in this workspace.

---

## 10. Rebuilding / regenerating assets

```
cd mobile
npm ci
node tools/fetch-vendor.js          # only when vendoring versions change
node tools/build-mobile.js          # rebuild mobile/www from root index.html
node tools/make-android-icons.js    # regenerate Android launcher/notification icons
node tools/make-ios-assets.js       # regenerate iOS icon/splash (needs Python+PIL)
npx cap sync android               # or: npm run sync:android
```

The web build does not modify the root `index.html` or the website. After changing the website,
publish it to Firebase Hosting and Netlify as usual, and rebuild/ship a new app version to carry
the bundled web changes into the native app.

---

## Appendix — GitHub Actions workflow (`android-build.yml`)

The active `.github/workflows/android-build.yml` is not in the remote because this environment's
Git token cannot push workflow files (no `workflow` scope). A reference copy is committed at
`mobile/tools/android-build.yml`, and the full YAML is below. To activate it, add the file
through the GitHub web UI (Add file → Create new file → path
`.github/workflows/android-build.yml`, paste the YAML below), or use a fine-grained/classic PAT
with the `workflow` scope (and repo contents write) and push.

YAML:

```yaml
name: Android build

# Builds the Capacitor Android app. The debug APK is always produced; the signed
# release AAB is produced when the signing secrets are configured.
# Required repo secrets for a signed release:
#   ANDROID_KEYSTORE_BASE64     base64 of the upload keystore (.keystore/.jks)
#   ANDROID_KEYSTORE_PASSWORD   keystore password
#   ANDROID_KEY_ALIAS           key alias
#   ANDROID_KEY_PASSWORD        key password
# Optional (needed for FCM / Google Sign-In at runtime):
#   GOOGLE_SERVICES_JSON        base64 of Firebase google-services.json

on:
  workflow_dispatch:
  push:
    branches: [main]
    paths:
      - 'mobile/**'
      - 'index.html'
      - 'server/**'
      - '.github/workflows/android-build.yml'

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - name: Set up Node
        uses: actions/setup-node@v4
        with:
          node-version: 20

      - name: Set up Java
        uses: actions/setup-java@v4
        with:
          distribution: temurin
          java-version: 17

      - name: Set up Android SDK
        uses: android-actions/setup-android@v3

      - name: Install server dependencies
        working-directory: server
        run: npm install --no-audit --no-fund

      - name: Server resume tests
        working-directory: server
        run: npm run test:resume

      - name: Install app dependencies
        working-directory: mobile
        run: npm ci

      - name: Build web bundle (vendored libs, no CDN)
        working-directory: mobile
        run: npm run build:web

      - name: Write google-services.json (optional)
        working-directory: mobile
        env:
          GOOGLE_SERVICES_JSON: ${{ secrets.GOOGLE_SERVICES_JSON }}
        run: |
          if [ -n "$GOOGLE_SERVICES_JSON" ]; then
            echo "$GOOGLE_SERVICES_JSON" | base64 -d > android/app/google-services.json
          else
            echo "No google-services.json secret; FCM/Google Sign-In will not work in this build."
          fi

      - name: Capacitor sync (Android)
        working-directory: mobile
        run: npx cap sync android

      - name: Prepare release signing (if secrets provided)
        id: signing
        working-directory: mobile
        env:
          ANDROID_KEYSTORE_BASE64: ${{ secrets.ANDROID_KEYSTORE_BASE64 }}
          ANDROID_KEYSTORE_PASSWORD: ${{ secrets.ANDROID_KEYSTORE_PASSWORD }}
          ANDROID_KEY_ALIAS: ${{ secrets.ANDROID_KEY_ALIAS }}
          ANDROID_KEY_PASSWORD: ${{ secrets.ANDROID_KEY_PASSWORD }}
        run: |
          if [ -n "$ANDROID_KEYSTORE_BASE64" ]; then
            echo "$ANDROID_KEYSTORE_BASE64" | base64 -d > android/app/release.keystore
            printf 'storeFile=app/release.keystore\nstorePassword=%s\nkeyAlias=%s\nkeyPassword=%s\n' "$ANDROID_KEYSTORE_PASSWORD" "$ANDROID_KEY_ALIAS" "$ANDROID_KEY_PASSWORD" > android/keystore.properties
            echo "has_keystore=true" >> "$GITHUB_OUTPUT"
          else
            echo "No keystore secret; skipping the signed release AAB."
            echo "has_keystore=false" >> "$GITHUB_OUTPUT"
          fi

      - name: Build debug APK
        working-directory: mobile/android
        run: |
          chmod +x gradlew
          ./gradlew assembleDebug --stacktrace

      - name: Build release AAB (signed, if keystore secret)
        if: steps.signing.outputs.has_keystore == 'true'
        working-directory: mobile/android
        run: ./gradlew bundleRelease --stacktrace

      - name: Upload debug APK
        uses: actions/upload-artifact@v4
        with:
          name: state-conquest-debug-apk
          path: mobile/android/app/build/outputs/apk/debug/*.apk

      - name: Upload release AAB
        if: steps.signing.outputs.has_keystore == 'true'
        uses: actions/upload-artifact@v4
        with:
          name: state-conquest-release-aab
          path: mobile/android/app/build/outputs/bundle/release/*.aab
```