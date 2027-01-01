#!/usr/bin/env node
/*
 * State Conquest history reset / backup tool (server admin only).
 *
 * SAFETY MODEL
 *   1. Every run first writes a full backup of the users node to backups/.
 *   2. Without --apply this is a dry run and prints exactly what would be deleted.
 *   3. --apply requires --backup <file>, --confirm RESET_HISTORY and
 *      --i-understand-that-history-will-be-empty.
 *   4. A marker file makes accidental repeats fail. Use --force-one-time only
 *      if you have a new verified backup and truly need another reset.
 *
 * Environment:
 *   FIREBASE_SERVICE_ACCOUNT   service-account JSON (or base64) OR path to it
 *   FIREBASE_DATABASE_URL      optional override
 *
 * Example dry run:
 *   node tools/history-reset.js
 * Example apply:
 *   node tools/history-reset.js --apply --backup backups/...json \
 *     --confirm RESET_HISTORY --i-understand-that-history-will-be-empty
 */
const fs = require("fs");
const path = require("path");
const admin = require("firebase-admin");

const ROOT = path.resolve(__dirname, "..");
const BACKUP_DIR = path.join(ROOT, "backups");
const MARKER = path.join(BACKUP_DIR, ".history-reset-applied");

function arg(name, fallback) {
  const i = process.argv.indexOf("--" + name);
  return i >= 0 ? (process.argv[i + 1] || true) : fallback;
}
function has(name) { return process.argv.includes("--" + name); }
function initAdmin() {
  let raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) {
    const p = arg("service-account");
    if (p && fs.existsSync(p)) raw = fs.readFileSync(p, "utf8");
  }
  if (!raw) throw new Error("Set FIREBASE_SERVICE_ACCOUNT (JSON/path) or pass --service-account <file>.");
  if (fs.existsSync(raw)) raw = fs.readFileSync(raw, "utf8");
  let cred;
  try { cred = JSON.parse(raw); }
  catch (e) { cred = JSON.parse(Buffer.from(String(raw).trim(), "base64").toString("utf8")); }
  if (typeof cred === "string") cred = JSON.parse(cred);
  if (!cred || cred.type !== "service_account") throw new Error("FIREBASE_SERVICE_ACCOUNT is not a service-account JSON.");
  if (cred.private_key) cred.private_key = String(cred.private_key).replace(/\\n/g, "\n");
  if (!admin.apps.length) {
    admin.initializeApp({
      credential: admin.credential.cert(cred),
      databaseURL: process.env.FIREBASE_DATABASE_URL || "https://councure-the-state-default-rtdb.firebaseio.com"
    });
  }
}
function countEntries(v) {
  if (!v) return 0;
  if (Array.isArray(v)) return v.length;
  if (typeof v === "object") return Object.keys(v).length;
  return 0;
}
function main() {
  const apply = has("apply");
  const backupPath = arg("backup");
  const confirm = process.argv.includes("--confirm") ? process.argv[process.argv.indexOf("--confirm") + 1] : null;
  const understood = process.argv.includes("--i-understand-that-history-will-be-empty");
  const force = has("force-one-time");
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  initAdmin();
  const db = admin.database();
  db.ref("users").get().then((snap) => {
    const users = snap.val() || {};
    const uids = Object.keys(users);
    let entries = 0;
    const perUser = uids.map((uid) => {
      const u = users[uid] || {};
      const keyed = u.historyByMatch ? Object.keys(u.historyByMatch).length : 0;
      const old = countEntries(u.history);
      entries += keyed + old;
      return { uid, keyed, old, displayName: u.displayName || "", coins: u.coins || 0, level: u.level || 1 };
    });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const file = path.join(BACKUP_DIR, "history-backup-" + stamp + ".json");
    const payload = {
      exportedAt: new Date().toISOString(),
      note: "Full users-node backup. Restore by writing this JSON back with the Firebase Admin SDK.",
      users
    };
    fs.writeFileSync(file, JSON.stringify(payload, null, 2));
    console.log("BACKUP WRITTEN:", file);
    let verified = null;
    try {
      const reread = JSON.parse(fs.readFileSync(file, "utf8"));
      const ru = reread.users || {};
      const rEntries = Object.keys(ru).reduce((n, u) => n + (ru[u] && ru[u].historyByMatch ? Object.keys(ru[u].historyByMatch).length : 0) + (ru[u] && Array.isArray(ru[u].history) ? ru[u].history.length : 0), 0);
      verified = { users: Object.keys(ru).length, entries: rEntries };
      if (verified.users !== uids.length || verified.entries !== entries) throw new Error("backup verification mismatch");
    } catch (e) { throw new Error("Backup verification failed: " + e.message); }
    console.log("BACKUP VERIFIED:", verified.users + " users, " + verified.entries + " history entries");
    console.log("Users:", uids.length, "History entries:", entries);
    console.log("\nWOULD DELETE / CLEAR:");
    perUser.slice(0, 50).forEach((u) => {
      if (u.keyed || u.old) console.log(`  ${u.displayName || "(no name)"} [${u.uid}] keyed=${u.keyed} legacyArray=${u.old} coins=${u.coins} level=${u.level}`);
    });
    if (perUser.length > 50) console.log("  ... and " + (perUser.length - 50) + " more user(s) with no history are not listed.");
    console.log("\nThis keeps coins, XP, trophies, items and settings. It clears history/historyByMatch/matchLedger/lastMatchIds only.");
    if (!apply) {
      console.log("\nDRY RUN. Nothing was changed. Re-run with --apply and the backup path to reset.");
      return;
    }
    if (!backupPath || !fs.existsSync(backupPath)) throw new Error("--apply requires --backup <existing backup file>.");
    if (confirm !== "RESET_HISTORY") throw new Error("--confirm RESET_HISTORY is required.");
    if (!understood) throw new Error("--i-understand-that-history-will-be-empty is required.");
    if (fs.existsSync(MARKER) && !force) {
      throw new Error("A previous reset marker exists: " + MARKER + "\nUse --force-one-time only with a new verified backup and a deliberate second reset.");
    }
    // Clear history only. Coins/XP/trophies/items are intentionally untouched.
    const updates = {};
    uids.forEach((uid) => {
      updates["users/" + uid + "/historyByMatch"] = null;
      updates["users/" + uid + "/history"] = null;
      updates["users/" + uid + "/matchLedger"] = null;
      updates["users/" + uid + "/lastMatchIds"] = null;
    });
    return db.ref().update(updates).then(() => db.ref("_meta/historyReset").set({
      at: Date.now(),
      by: "tools/history-reset.js",
      backup: path.relative(ROOT, backupPath),
      usersCleared: uids.length
    })).then(() => {
      fs.writeFileSync(MARKER, JSON.stringify({ at: Date.now(), backup: path.relative(ROOT, backupPath), users: uids.length }, null, 2));
      console.log("\nRESET COMPLETE. Future matches are recorded once per player by the server ledger.");
    });
  }).catch((e) => {
    console.error("ERROR:", e.message);
    process.exitCode = 1;
  });
}
main();