State Conquest — Android build outputs
=====================================

Recommended: StateConquest-release-v3.apk / .aab
  versionCode 3, versionName 1.0.2
  Built with google-services.json for com.stateconquest.app, the Web OAuth client ID,
  and a fixed Google Sign-In bridge call (clientId instead of serverClientId).
  Signed with the project upload key (cert SHA-256 05:74:4E:56:05:0D:C6:5F:19:53:4C:F1:39:F4:73:D9:A1:CC:66:DE:55:7F:8A:DC:D8:EB:A4:31:E3:15:88:50).
  APK SHA-256 34F721A6BFA93ABEA2245AC323D7E8353B94F91CF3CC909A5D72A25DE94D450E
  AAB  SHA-256 AEE17625C0288021C552B3973B01CA3B85702C21629FEA1150B3B8D2F51447C5

Previous: StateConquest-release-v2.apk / .aab
  versionCode 2, versionName 1.0.1 — Firebase/Google config included, but its bridge passed
  serverClientId; Android expects clientId, so Google showed "clientId must be provided."
  Kept for reference only — use v3.

Old: StateConquest-release-v1.apk / .aab
  versionCode 1, versionName 1.0 — no Google/Firebase Android config (email login only).
  Kept for reference.

Testing: StateConquest-debug-v1.apk
  versionCode 1, signed with the standard Android debug key. Quick tests only; it is not an
  update base for the release builds (different signing certificate).

Install
-------
- Install v3 over v2 or v1 (same package and upload key, higher versionCode) — no uninstall,
  data preserved. If you installed the debug build, uninstall it first (different certificate;
  data loss) before installing a release build.
- Or install v3 fresh. For Play, upload the v2 .aab to Internal testing first (Play App Signing).

Google sign-in
--------------
- v3 includes the Firebase Android config (package com.stateconquest.app) and the Web OAuth
  client ID from the provided google-services.json. The JSON's certificate hash matches this
  upload key (SHA-1 95:81:43:DA:84:87:A0:94:01:0E:89:3B:39:A1:6B:AC:0B:05:E6:E3).
- The bridge now calls GoogleSignIn.initialize({ clientId: GOOGLE_ID }); the plugin's Android
  option is clientId on all platforms. If Google still fails: check Firebase Authentication →
  Sign-in method → Google is enabled, and that the app package/SHA-1 match. Send the exact
  error code.
- Server-sent FCM pushes additionally need FIREBASE_SERVICE_ACCOUNT on Render; local 1/3/7-day
  reminders work without it.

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
not be committed. If you regenerate it, bump versionCode and rebuild v4+.