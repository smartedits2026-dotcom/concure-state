/* State Conquest native bridge (Capacitor only; inert in the browser). */
(function () {
  "use strict";

  const Cap = window.Capacitor;
  const Plugins = (Cap && Cap.Plugins) || {};
  const native = !!(Cap && Cap.isNativePlatform && Cap.isNativePlatform());
  if (!native) return;

  const App = Plugins.App;
  const Preferences = Plugins.Preferences;
  const LocalNotifications = Plugins.LocalNotifications;
  const PushNotifications = Plugins.PushNotifications;
  const GoogleSignIn = Plugins.GoogleSignIn;

  const SESSION_KEY = "sc_session";
  const NOTIF_KEY = "sc_notifications_enabled";
  const PROMPT_KEY = "sc_notif_prompted";
  const GOOGLE_ID = window.__SC_GOOGLE_CLIENT_ID__ || "";
  const $ = (id) => document.getElementById(id);

  // ---------------------------------------------------------------- toast
  let toastEl = null;
  function toast(msg) {
    if (!toastEl) {
      toastEl = document.createElement("div");
      toastEl.id = "scToast";
      toastEl.style.cssText = "position:fixed;left:50%;transform:translateX(-50%);bottom:calc(24px + env(safe-area-inset-bottom));z-index:9999;max-width:86vw;padding:12px 16px;border-radius:10px;background:linear-gradient(180deg,#2a3345,#171c27);color:#fff;font:600 14px/1.4 Inter,Arial,sans-serif;text-align:center;box-shadow:0 10px 30px rgba(0,0,0,.5);opacity:0;transition:opacity .2s";
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = msg;
    toastEl.style.opacity = "1";
    clearTimeout(toastEl._t);
    toastEl._t = setTimeout(() => { toastEl.style.opacity = "0"; }, 4200);
  }

  // ---------------------------------------------------------------- Google (native)
  // The web page uses signInWithPopup; inside a WebView that is blocked, so we
  // drive the native Google Sign-In plugin and exchange its ID token with Firebase.
  const googleBtn = $("googleBtn");
  let googleInitPromise = null;
  function ensureGoogleInit() {
    if (!googleInitPromise) googleInitPromise = GoogleSignIn.initialize({ clientId: GOOGLE_ID });
    return googleInitPromise;
  }
  if (googleBtn && GoogleSignIn) {
    googleBtn.onclick = async () => {
      const err = $("authError");
      try {
        if (!GOOGLE_ID || GOOGLE_ID.indexOf("REPLACE_WITH") === 0) {
          throw new Error("Google sign-in is not configured yet. Set the Web OAuth client ID in mobile/capacitor.config.json and rebuild.");
        }
        await ensureGoogleInit();
        const result = await GoogleSignIn.signIn();
        const credential = firebase.auth.GoogleAuthProvider.credential(result.idToken);
        await firebase.auth().signInWithCredential(credential);
      } catch (e) {
        if (e && (e.code === "SIGN_IN_CANCELED" || /cancel/i.test(e.message || ""))) return;
        if (err) { err.style.color = "#ff9a9a"; err.textContent = "Google sign-in failed: " + (e && e.message ? e.message : e); }
      }
    };
  }

  // ---------------------------------------------------------------- session
  function readSession() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null"); } catch (e) { return null; }
  }
  function writeSession(roomIdValue) {
    try {
      if (!roomIdValue) { localStorage.removeItem(SESSION_KEY); return; }
      localStorage.setItem(SESSION_KEY, JSON.stringify({ roomId: roomIdValue, ts: Date.now() }));
    } catch (e) {}
  }
  function currentRoomId() {
    return (typeof roomId !== "undefined" && roomId) ? roomId : null;
  }
  function resumeRoom(id) {
    if (!id || typeof socket === "undefined" || !socket) return;
    if (socket.connected) socket.emit("resumeGame", { roomId: id });
    else socket.connect();
  }
  setInterval(() => { writeSession(currentRoomId()); }, 10000);

  // ---------------------------------------------------------------- reminders
  async function notifEnabled() {
    try { return (await Preferences.get({ key: NOTIF_KEY })).value === "1"; } catch (e) { return false; }
  }
  async function setNotifEnabledValue(v) {
    try { await Preferences.set({ key: NOTIF_KEY, value: v ? "1" : "0" }); } catch (e) {}
  }
  const REMINDERS = [
    { id: 1001, days: 1, title: "⚔️ Your next move is waiting", body: "Open State Conquest and take your turn." },
    { id: 1002, days: 3, title: "🏆 The map is still calling", body: "Your match is waiting. Come back and fight." },
    { id: 1003, days: 7, title: "👑 A throne is open", body: "Your match is still there when you return." }
  ];
  async function scheduleReminders() {
    try {
      await LocalNotifications.cancelAll(); // never more than these three
      const now = new Date();
      const items = REMINDERS.map((r) => {
        const at = new Date(now);
        at.setDate(at.getDate() + r.days);
        at.setHours(10, 0, 0, 0); // no night reminders
        return { id: r.id, title: r.title, body: r.body, schedule: { at }, sound: true };
      });
      await LocalNotifications.schedule({ notifications: items });
    } catch (e) { console.warn("[sc] schedule reminders failed:", e); }
  }
  async function cancelReminders() {
    try { await LocalNotifications.cancelAll(); } catch (e) {}
  }
  async function permissionsGranted() {
    try {
      const l = await LocalNotifications.checkPermissions();
      const p = await PushNotifications.checkPermissions();
      return !!(l && l.display === "granted") && !!(p && p.receive === "granted");
    } catch (e) { return false; }
  }
  async function requestPermissions() {
    try {
      const l = await LocalNotifications.requestPermissions();
      const p = await PushNotifications.requestPermissions();
      return !!(l && l.display === "granted") && !!(p && p.receive === "granted");
    } catch (e) { return false; }
  }
  async function registerPushToken() {
    try {
      if (typeof PushNotifications.register === "function") await PushNotifications.register();
      const res = await PushNotifications.getToken();
      if (res && res.token && typeof socket !== "undefined" && socket && socket.connected) {
        socket.emit("registerPush", { token: res.token });
      }
    } catch (e) {}
  }
  async function setEnabled(v) {
    if (v) {
      // Permission is requested once at first launch (see init); the toggle only
      // reads the OS state so it never re-prompts on every switch.
      if (!(await permissionsGranted())) {
        toast("Notifications are blocked. Allow them in your phone settings (Notifications > State Conquest), then turn alerts on here.");
        return false;
      }
      await setNotifEnabledValue(true);
      await registerPushToken();
      updateSettingsUi();
    } else {
      await setNotifEnabledValue(false);
      await cancelReminders();
      if (typeof socket !== "undefined" && socket && socket.connected) socket.emit("unregisterPush");
      updateSettingsUi();
    }
    return true;
  }

  // ---------------------------------------------------------------- settings UI
  let settingsBtn = null;
  function updateSettingsUi() {
    if (!settingsBtn) return;
    settingsBtn.textContent = "🔔 Alerts: …";
    notifEnabled().then((v) => {
      settingsBtn.textContent = "🔔 Alerts: " + (v ? "On" : "Off");
      const note = document.getElementById("scSettingsText");
      if (note) note.textContent = v ? "Background reminders: ON (1, 3 and 7 days; no night alerts)" : "Background reminders: off";
    });
  }
  function buildSettingsUi() {
    if (settingsBtn || !$("menu")) return;
    settingsBtn = document.createElement("button");
    settingsBtn.id = "scNotifSettings";
    settingsBtn.className = "secondary";
    settingsBtn.style.width = "260px";
    settingsBtn.addEventListener("click", async () => {
      const on = await notifEnabled();
      await setEnabled(!on);
    });
    const note = document.createElement("div");
    note.id = "scSettingsText";
    note.style.cssText = "color:#93a0b8;font:400 12px/1.4 Inter,Arial,sans-serif;max-width:320px;text-align:center";
    note.textContent = "Background reminders: off";
    $("menu").appendChild(settingsBtn);
    $("menu").appendChild(note);
    updateSettingsUi();
    const bell = $("notifBell");
    if (bell && bell.parentNode) bell.parentNode.removeChild(bell);
  }

  // ---------------------------------------------------------------- lifecycle
  if (App) {
    App.addListener("pause", async () => {
      writeSession(currentRoomId());
      if (await notifEnabled()) await scheduleReminders();
    });
    App.addListener("resume", async () => {
      await cancelReminders();
      const rid = currentRoomId();
      if (typeof sendSocketAuth === "function") { try { await sendSocketAuth(); } catch (e) {} }
      if (rid) {
        if (typeof socket === "undefined" || !socket) return;
        if (!socket.connected) socket.connect();
        setTimeout(() => { if (socket.connected) socket.emit("resumeGame", { roomId: rid }); }, 900);
      } else {
        const s = readSession();
        if (s && s.roomId) setTimeout(() => resumeRoom(s.roomId), 900);
      }
    });
    App.addListener("backButton", ({ canGoBack }) => {
      if (canGoBack) return;
      if (currentRoomId()) { toast("Finish the match before leaving."); return; }
      try { Cap.exitApp(); } catch (e) {}
    });
  }

  // ---------------------------------------------------------------- socket wiring
  if (typeof socket !== "undefined" && socket) {
    socket.on("connect", () => {
      setTimeout(async () => {
        if (typeof sendSocketAuth === "function") { try { await sendSocketAuth(); } catch (e) {} }
        if (currentRoomId()) return;
        const s = readSession();
        if (s && s.roomId) resumeRoom(s.roomId);
      }, 1500);
    });
    socket.on("gameLost", () => { writeSession(null); });
    PushNotifications.addListener("registration", (t) => {
      if (t && t.token && typeof socket !== "undefined" && socket && socket.connected) socket.emit("registerPush", { token: t.token });
    });
    PushNotifications.addListener("pushNotificationActionPerformed", (n) => {
      const data = (n && n.data) || {};
      if (data.roomId) resumeRoom(data.roomId);
      else toast("State Conquest");
    });
    LocalNotifications.addListener("localNotificationActionPerformed", () => {
      toast("State Conquest");
    });
  }

  // ---------------------------------------------------------------- init
  function init() {
    buildSettingsUi();
    // Ask for notification permission exactly once per install, on first launch.
    (async () => {
      try {
        const prompted = await Preferences.get({ key: PROMPT_KEY });
        if (prompted.value !== "1") {
          await requestPermissions();
          await Preferences.set({ key: PROMPT_KEY, value: "1" });
        }
      } catch (e) {}
    })();
    if (typeof PushNotifications !== "undefined" && PushNotifications) {
      PushNotifications.addListener("registrationError", (e) => { console.warn("[sc] push registration:", e); });
    }
    notifEnabled().then(async (on) => {
      updateSettingsUi();
      if (!on) return;
      if (await permissionsGranted()) {
        await registerPushToken();
        try {
          const pending = await LocalNotifications.getPending();
          if (!pending || !pending.notifications || !pending.notifications.length) await scheduleReminders();
        } catch (e) {}
      }
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();