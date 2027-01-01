State Conquest — Android build outputs (versionCode 1, versionName 1.0)
====================================================================

Files
-----
StateConquest-debug-v1.apk   13,965,257 bytes
  SHA-256 718771C9B37E0EE144B4816F7225A22CBF06E43AFEC4E24E1933D321E42B2954
  Signed with the standard Android debug key (CN=Android Debug).
  Use only for quick testing. It is signed with a different certificate than the
  release build, so it cannot be updated in place by the release APK (and vice versa).

StateConquest-release-v1.apk 8,522,611 bytes
  SHA-256 9D52E45185B68EADE1831D93CE8FDE017FA79277BC146118120B15E8D122D692
  Signed with the project upload key (CN=State Conquest, OU=Mobile, O=State Conquest, C=US;
  cert SHA-256 05:74:4E:56:05:0D:C6:5F:19:53:4C:F1:39:F4:73:D9:A1:CC:66:DE:55:7F:8A:DC:D8:EB:A4:31:E3:15:88:50).
  Use this for direct installation/sideloading and for in-place updates.

StateConquest-release-v1.aab 9,395,462 bytes
  SHA-256 93132388F538D71EB1EA76FDBA218BD6C592A213DAC77869F7B745D9D2505D36
  Signed with the same upload key. Upload this to Google Play (with Play App Signing).

Upload key — back this up now
----------------------------
mobile/android/app/release.keystore
mobile/android/keystore.properties   (store/key passwords; gitignored, not in git)

Certificate SHA-256: 05:74:4E:56:05:0D:C6:5F:19:53:4C:F1:39:F4:73:D9:A1:CC:66:DE:55:7F:8A:DC:D8:EB:A4:31:E3:15:88:50

The keystore and passwords are not in the repository. Keep an offline backup. Without
them you cannot build new updates signed with the same key; an installed app would then
require uninstall/reinstall (or a Play upload-key reset for Play deliveries).

Install
-------
- Copy the APK to the phone, allow "install unknown apps" for the browser/file manager,
  then open it. Or use: adb install -r StateConquest-release-v1.apk
- For Play, upload the .aab to the Internal testing track first.
- If you already installed the debug APK, uninstall it before installing the release APK
  (different signing certificate); this removes app data, so use the release build from
  the start for anything you care about.

Before Google sign-in / FCM work
-------------------------------
The app needs Firebase google-services.json at mobile/android/app/google-services.json and
the OAuth client/SHA-1/SHA-256 configuration described in MOBILE_SETUP.md. Email login
works without them; live FCM also needs FIREBASE_SERVICE_ACCOUNT on Render.