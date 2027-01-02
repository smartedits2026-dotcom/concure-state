State Conquest — Android build outputs
=====================================

Recommended (latest): StateConquest-release-v8.apk / .aab
  versionCode 6, versionName 1.0.5
  Built with google-services.json, the fixed Google bridge call (clientId), resume sends the
  Firebase ID token with the resume request, and the alert toggle/button is removed:
  notifications are ON by default after the one-time OS permission prompt, with an explicit
  "off" preference still honored.
  Signed with the project upload key (cert SHA-256 05:74:4E:56:05:0D:C6:5F:19:53:4C:F1:39:F4:73:D9:A1:CC:66:DE:55:7F:8A:DC:D8:EB:A4:31:E3:15:88:50).
  APK SHA-256 E3236E7B818DBD9856503483646C482183E558179C51AE45815ECE7D04A90411
  AAB  SHA-256 D57D6FAE9707AC427BD1C63AAD30639EF260064071B2707A430BFEE872B76D07

Previous: StateConquest-release-v5.apk / .aab
  versionCode 5 — added the idToken fallback on resumeGame (server verifies it when the auth
  event didn't attach). Kept for reference; use v6.

Previous: StateConquest-release-v4.apk / .aab
  versionCode 4, versionName 1.0.3 — fixed resume/auth ordering and one-time notification
  permission. Kept for reference.

Previous: StateConquest-release-v3.apk / .aab
  versionCode 3, versionName 1.0.2 — fixed the Google clientId option. Its resume could still
  race (resumeGame before the id token arrived) and re-asked notification permissions on each
  toggle. Kept for reference only; use v6.

Old: StateConquest-release-v2.apk / .aab
  versionCode 2, versionName 1.0.1 — Firebase/Google config included, but its bridge passed
  serverClientId; Android expects clientId, so Google showed "clientId must be provided."
  Kept for reference.

Old: StateConquest-release-v1.apk / .aab
  versionCode 1, versionName 1.0 — no Google/Firebase Android config (email login only).
  Kept for reference.

Testing: StateConquest-debug-v1.apk
  versionCode 1, signed with the standard Android debug key. Quick tests only; it is not an
  update base for the release builds (different signing certificate).

Install
-------
- Install v6 over v5/v4/v3/v2/v1 (same package and upload key, higher versionCode) — no
  uninstall, data preserved. If you installed the debug build, uninstall it first (different
  certificate; data loss) before installing a release build.
- Or install v6 fresh. For Play, upload the v6 .aab to Internal testing first (Play App Signing).

Google sign-in
--------------
- v6 includes the Firebase Android config (package com.stateconquest.app) and the Web OAuth
  client ID from the provided google-services.json. The JSON's certificate hash matches this
  upload key (SHA-1 95:81:43:DA:84:87:A0:94:01:0E:89:3B:39:A1:6B:AC:0B:05:E6:E3).
- The bridge calls GoogleSignIn.initialize({ clientId: GOOGLE_ID }); the plugin's Android
  option is clientId on all platforms. If Google sign-in still fails: check Firebase
  Authentication → Sign-in method → Google is enabled, and that the app package/SHA-1 match.
  Send the exact error code.
- On returning to a match after backgrounding/leaving, the app re-sends the Firebase ID token
  and includes it with the resume request. The live server verifies that token with Google's
  public Firebase keys when no service account is configured, so it can bind you to your seat
  and resume without `FIREBASE_SERVICE_ACCOUNT`. Check `/health`: `"firebaseIdTokenMethod":
  "google-public-keys"` is the normal free-host setup; `"service-account"` means a service
  account is configured. Resume still fails only if the token is expired/invalid or you signed
  in as a different account.

Notifications
-------------
- There is no alert button in the menu (removed on request). Notifications are ON by default:
  the OS permission is requested once per install on first launch, then 1/3/7-day reminders are
  scheduled and cancelled when the app resumes. If Android blocks notifications, enable them in
  phone settings (Notifications > State Conquest). A previously saved "off" preference is still
  honored, but there is no in-app toggle to change it.
- Server-sent live FCM pushes additionally need FIREBASE_SERVICE_ACCOUNT on Render; local
  1/3/7-day reminders work without it.

Server identity for resume
-------------------------
Firebase ID tokens are verified with Google's published public keys (project
`councure-the-state`) when `FIREBASE_SERVICE_ACCOUNT` is not set, so resume does not require
that secret. The server only needs the service account for server-written result/history
statistics and live FCM pushes. Check `/health`: it should show
`"firebaseIdTokenMethod": "google-public-keys"` (or `"service-account"`). If it shows neither,
or resume still says "Your session expired.", confirm you are signed in, the token has not
expired, and the server version is v11 or later.

Upload key — back this up now
----------------------------
mobile/android/app/release.keystore
mobile/android/keystore.properties   (store/key passwords; gitignored, not in git)

The keystore and passwords are not in the repository. Keep an offline backup. Without them you
cannot build new updates signed with the same key; an installed app would then require
uninstall/reinstall (or a Play upload-key reset for Play deliveries).

google-services.json
-------------------
Keep it at mobile/android/app/google-services.json for rebuilds. It is gitignored and should
not be committed. If you regenerate it, bump versionCode and rebuild.
Latest build - v7 (replaces v6 as the recommended download)
-------------------------------------------------------------
Files: StateConquest-release-v7.apk (8,676,579 bytes) and StateConquest-release-v7.aab (9,546,406 bytes)
versionCode 7, versionName 1.0.6
Includes: Step 5 display items (Trophy/Crown/Castle with server-side validation) and Step 6 alignment (circular SVG close button, button flex-centering).
Signed with the project upload key (cert SHA-256 05:74:4E:56:05:0D:C6:5F:19:53:4C:F1:39:F4:73:D9:A1:CC:66:DE:55:7F:8A:DC:D8:EB:A4:31:E3:15:88:50).
APK SHA-256 D5115A08A6B501F3FF880FE14F826146135FAC38C30E3660FA84BB37B7885B82
AAB SHA-256 6A7E214EBD009D1C64A9BEF1D8C6A60E2FF539E5C332CC1EA48A69675139AEE6
Install over v6 (same package + signing key, higher versionCode) - data preserved. Uninstall any debug build first (different certificate).
For Play, upload the .aab (Play App Signing re-signs); the APK is for direct/sideload install.

Latest build - v8 (fixes: shop flag colour names + real icon art, one-flag ownership, mobile picker button fit, removed return-to-menu message)
---------------------------------------------------------------------------------------------
Files: StateConquest-release-v8.apk (8,677,139 bytes) and StateConquest-release-v8.aab (9,546,972 bytes)
versionCode 8, versionName 1.0.7
Server: default/normalized profiles now start with one flag; existing profiles keep their chosen flag only (one-time migration).
Shop: flags show their colour name under a coloured flag; capital icons and attack arrows show tier icons.
Mobile: ENTER BATTLE stays visible on short screens (compact picker + scrollable).
Error text no longer mentions returning to the menu.
Signed with the project upload key (cert SHA-256 05:74:4E:56:05:0D:C6:5F:19:53:4C:F1:39:F4:73:D9:A1:CC:66:DE:55:7F:8A:DC:D8:EB:A4:31:E3:15:88:50).
APK SHA-256 ED52F88C5470B2B0ABF0E0D31206FD2B2E7836BC04D410149A2A3C7CA9C264C6
AAB SHA-256 86428103529B2EA6AE61618B3271ED5C133DB71C5EF79A04D4737D0A3B790367
Install over v7 (same package + signing key, higher versionCode) - data preserved.
