State Conquest — Android build outputs
=====================================

Recommended: StateConquest-release-v2.apk / .aab
  versionCode 2, versionName 1.0.1
  Built with google-services.json for com.stateconquest.app and the Web OAuth client ID,
  so Google sign-in is configured in this build.
  Signed with the project upload key (cert SHA-256 05:74:4E:56:05:0D:C6:5F:19:53:4C:F1:39:F4:73:D9:A1:CC:66:DE:55:7F:8A:DC:D8:EB:A4:31:E3:15:88:50).
  APK SHA-256 CAF381E258D8CCFEC89A046CCC264F54E24FE629F7ECD1BED8D6D92FACA499A8
  AAB  SHA-256 BB1DDFB4216D6C170358638D61F2EB61875D7CBB939BAA89C2F95D59492F14C6

Previous: StateConquest-release-v1.apk / .aab
  versionCode 1, versionName 1.0 — no Google/Firebase Android config (email login only).
  Kept for reference; use v2.

Testing: StateConquest-debug-v1.apk
  versionCode 1, signed with the standard Android debug key. Quick tests only; it is not an
  update base for the release builds (different signing certificate).

Install
-------
- Install v2 over v1 or the debug build only if the signing certificate matches. The release
  v1/v2 share the upload key, so v2 installs over v1 with no uninstall and data preserved.
  The debug build uses a different certificate: uninstall it first (data loss) before installing
  a release build.
- Or install v2 fresh. For Play, upload the v2 .aab to Internal testing first (Play App Signing).

Google sign-in
--------------
- v2 includes the Firebase Android config (package com.stateconquest.app) and the Web OAuth
  client ID from the provided google-services.json. The JSON's certificate hash matches this
  upload key (SHA-1 95:81:43:DA:84:87:A0:94:01:0E:89:3B:39:A1:6B:AC:0B:05:E6:E3).
- If Google sign-in still fails: check Firebase Authentication → Sign-in method → Google is
  enabled, and that the app package/SHA-1 match. Send the exact error code.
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
not be committed. If you regenerate it, bump versionCode and rebuild v3+.