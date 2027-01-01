// Builds the mobile web bundle (mobile/www) from the single-file website:
// - vendored libraries/fonts instead of CDNs
// - viewport-fit=cover for safe areas
// - the native bridge + Google OAuth client id injected
// The public website (root index.html) is not modified.
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..", "..");
const mobile = path.join(__dirname, "..");
const www = path.join(mobile, "www");
const config = JSON.parse(fs.readFileSync(path.join(mobile, "capacitor.config.json"), "utf8"));
const googleId = (config.plugins && config.plugins.GoogleSignIn && config.plugins.GoogleSignIn.serverClientId) || "";

let html = fs.readFileSync(path.join(root, "index.html"), "utf8");

// Fonts: local CSS (fonts are vendored by tools/fetch-vendor.js)
html = html.replace(/<link href="https:\/\/fonts\.googleapis\.com[^"]*" rel="stylesheet">/, '<link href="vendor/fonts.css" rel="stylesheet">');
html = html.replace(/<link rel="preconnect" href="https:\/\/fonts\.(?:googleapis|gstatic)\.com">/g, "");
html = html.replace(/<link rel="preconnect" href="https:\/\/fonts\.gstatic\.com" crossorigin>/g, "");

// Vendored JS libraries
html = html.replace("https://cdn.socket.io/4.7.5/socket.io.min.js", "vendor/socket.io.min.js");
html = html.replace("https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js", "vendor/firebase-app-compat.js");
html = html.replace("https://www.gstatic.com/firebasejs/10.12.2/firebase-database-compat.js", "vendor/firebase-database-compat.js");
html = html.replace("https://www.gstatic.com/firebasejs/10.12.2/firebase-auth-compat.js", "vendor/firebase-auth-compat.js");
html = html.replace("https://cdn.jsdelivr.net/npm/d3-delaunay@6/dist/d3-delaunay.min.js", "vendor/d3-delaunay.min.js");

// Full-screen + safe areas in the WebView
html = html.replace(
  "width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no",
  "width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover"
);

// Inject the native bridge and the Google Web OAuth client id (from capacitor.config.json)
const inject = "<script>window.__SC_GOOGLE_CLIENT_ID__ = " + JSON.stringify(googleId) + ";</script>\n<script src=\"mobile-bridge.js\"></script>";
html = html.replace("</body>", inject + "\n</body>");

fs.mkdirSync(www, { recursive: true });
fs.writeFileSync(path.join(www, "index.html"), html);
fs.copyFileSync(path.join(mobile, "src", "mobile-bridge.js"), path.join(www, "mobile-bridge.js"));

// Assets the client references (icons/manifest). sw.js intentionally absent:
// the native app does not use the web service worker.
for (const f of ["icon-192.png", "icon-512.png", "icon-512-maskable.png", "logo.png", "manifest.json"]) {
  const p = path.join(root, f);
  if (fs.existsSync(p)) fs.copyFileSync(p, path.join(www, f));
}

// Fail loudly if a vendored dependency is missing.
for (const f of ["socket.io.min.js", "firebase-app-compat.js", "firebase-database-compat.js", "firebase-auth-compat.js", "d3-delaunay.min.js", "fonts.css"]) {
  if (!fs.existsSync(path.join(www, "vendor", f))) {
    console.error("Missing vendor file: mobile/www/vendor/" + f + " — run: node tools/fetch-vendor.js");
    process.exit(1);
  }
}
console.log("Mobile web bundle written to mobile/www (" + Math.round(html.length / 1024) + " KB HTML)");