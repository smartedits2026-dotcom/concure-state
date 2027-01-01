#!/usr/bin/env node
/*
 * State Conquest: report how many Firebase Auth accounts are email-only
 * (password sign-in, no Google link) and how they keep their progress.
 *
 * SAFETY: this script only reads Firebase Auth. It never deletes, emails or
 * modifies an account. The client keeps "Continue with Google" and "Play as
 * guest"; email/password is removed only after the operator reviews this count
 * and explicitly approves it.
 *
 * Why email-only users keep progress: the server profile is keyed by the
 * Firebase Auth UID. Linking Google to the existing account (or signing in
 * with the same Google account) keeps that UID, so coins, XP, trophies,
 * unlocks, missions and history stay attached. No data merge or overwrite is
 * needed, and no account is deleted by a history reset.
 *
 * Environment:
 *   FIREBASE_SERVICE_ACCOUNT   service-account JSON (or base64) OR path to it
 *   FIREBASE_DATABASE_URL      optional override (not required for Auth listing)
 *
 * Example:
 *   node tools/email-only-count.js
 *   node tools/email-only-count.js --service-account C:\path\serviceAccount.json
 */
const fs = require("fs");
const admin = require("firebase-admin");

function arg(name, fallback) {
  const i = process.argv.indexOf("--" + name);
  return i >= 0 ? (process.argv[i + 1] || true) : fallback;
}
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

function providerIds(user) {
  return (user.providerData || []).map((p) => p && p.providerId).filter(Boolean);
}

async function main() {
  initAdmin();
  const auth = admin.auth();
  let pageToken = null;
  let total = 0;
  const emailOnly = [];
  const google = [];
  const anonymous = [];
  const other = [];

  do {
    const page = await auth.listUsers(1000, pageToken || undefined);
    const users = page.users || [];
    for (const u of users) {
      total++;
      const ids = providerIds(u);
      const hasGoogle = ids.indexOf("google.com") !== -1;
      const hasEmail = ids.indexOf("password") !== -1;
      if (u.isAnonymous) anonymous.push(u.uid);
      else if (hasGoogle) google.push(u.uid);
      else if (hasEmail) emailOnly.push({ uid: u.uid, email: u.email || "(no email on file)" });
      else other.push({ uid: u.uid, providers: ids.join(",") || "none" });
    }
    pageToken = page.nextPageToken || null;
  } while (pageToken);

  console.log("State Conquest auth account report");
  console.log("Total users: " + total);
  console.log("  Google (or Google-linked): " + google.length);
  console.log("  Email-only (password, no Google): " + emailOnly.length);
  console.log("  Anonymous guests: " + anonymous.length);
  console.log("  Other providers: " + other.length);
  console.log("");
  console.log("Email-only accounts keep every coin, XP, trophy, unlock and history entry because the profile is stored under the same Firebase Auth UID.");
  console.log("They keep progress by choosing \"Save with Google\" and keeping the Google profile (or signing in with that Google account),");
  console.log("which links the existing account instead of overwriting it. They do not need to start over, and no account is deleted");
  console.log("by the history reset.");
  if (emailOnly.length) {
    console.log("");
    console.log("Email-only accounts (uid | email):");
    emailOnly.slice(0, 100).forEach((u) => console.log("  " + u.uid + " | " + u.email));
    if (emailOnly.length > 100) console.log("  ... and " + (emailOnly.length - 100) + " more (see the full list in the app logs/backup if needed).");
  }
  if (other.length) {
    console.log("");
    console.log("Other non-Google accounts (not counted as email-only):");
    other.slice(0, 100).forEach((u) => console.log("  " + u.uid + " | " + u.providers));
  }
  console.log("");
  console.log("RESULT " + JSON.stringify({
    total,
    google: google.length,
    emailOnly: emailOnly.length,
    anonymous: anonymous.length,
    other: other.length
  }));
}

main().catch((e) => {
  console.error("ERROR:", e.message);
  process.exitCode = 1;
});