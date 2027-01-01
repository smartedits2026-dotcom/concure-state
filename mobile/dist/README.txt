State Conquest — Android build outputs
=====================================

Recommended: StateConquest-release-v4.apk / .aab
  versionCode 4, versionName 1.0.3
  Built with google-services.json for com.stateconquest.app, the Web OAuth client ID,
  the fixed Google bridge call (clientId), the resume/auth ordering fix (re-send the Firebase
  ID token before resumeGame) and a one-time notification permission prompt.
  Signed with the project upload key (cert SHA-256 05:74:4E:56:05:0D:C6:5F:19:53:4C:F1:39:F4:73:D9:A1:CC:66:DE:55:7F:8A:DC:D8:EB:A4:31:E3:15:88:50).
  APK SHA-256 3CC6C1089B48DFD86F0CFE88EDC4565EB6DA9859E3907ADD125336A2497B2EB6
  AAB  SHA-256 86552A140262DA9AB4355B4EA7B7232A748843A816DA17995E15BCE76457ABEB

Previous: StateConquest-release-v3.apk / .aab
  versionCode 3, versionName 1.0.2 — fixed the Google clientId option. Its resume could still
  race (resumeGame before the id token arrived) and re-asked notification permissions on each
  toggle. Kept for reference only; use v4.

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
- Install v4 over v3/v2/v1 (same package and upload key, higher versionCode) — no uninstall,
  data preserved. If you installed the debug build, uninstall it first (different certificate;
  data loss) before installing a release build.
- Or install v4 fresh. For Play, upload the v4 .aab to Internal testing first (Play App Signing).

Google sign-in
--------------
- v4 includes the Firebase Android config (package com.stateconquest.app) and the Web OAuth
  client ID from the provided google-services.json. The JSON's certificate hash matches this
  upload key (SHA-1 95:81:43:DA:84:87:A0:94:01:0E:89:3B:39:A1:6B:AC:0B:05:E6:E3).
- The bridge calls GoogleSignIn.initialize({ clientId: GOOGLE_ID }); the plugin's Android
  option is clientId on all platforms. If Google sign-in still fails: check Firebase
  Authentication → Sign-in method → Google is enabled, and that the app package/SHA-1 match.
  Send the exact error code.
- On returning to a match after backgrounding/leaving, the app re-sends the Firebase ID token
  before resuming, so you should no longer see "Your session expired." If it still happens,
  confirm you stayed signed in and send the exact message.

Notifications
-------------
- The OS notification permission is requested once per install, on first launch. The alert
  toggle never re-prompts; if alerts are off and permission is denied, it tells you to enable
  notifications in phone settings.
- Server-sent live FCM pushes additionally need FIREBASE_SERVICE_ACCOUNT on Render; local
  1/3/7-day reminders work without it.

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
not be committed. If you regenerate it, bump versionCode and rebuild v5+.