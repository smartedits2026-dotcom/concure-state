// Downloads the third-party libraries + fonts the game needs into mobile/www/vendor
// so the native app never loads from a CDN. Run once (or when versions change):
//   node tools/fetch-vendor.js
const fs = require("fs");
const path = require("path");
const https = require("https");

const root = path.join(__dirname, "..", "..");
const outDir = path.join(__dirname, "..", "www", "vendor");
const fontDir = path.join(outDir, "fonts");
fs.mkdirSync(fontDir, { recursive: true });

function get(url, tries = 3) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { "User-Agent": "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36" } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        if (tries <= 0) return reject(new Error("too many redirects: " + url));
        return resolve(get(res.headers.location, tries - 1));
      }
      if (res.statusCode !== 200) return reject(new Error("HTTP " + res.statusCode + " " + url));
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve(Buffer.concat(chunks)));
    });
    req.on("error", (e) => reject(e));
    setTimeout(() => req.destroy(new Error("timeout: " + url)), 30000);
  });
}
async function save(url, dest) {
  const buf = await get(url);
  fs.writeFileSync(dest, buf);
  console.log("vendored", path.relative(outDir, dest), buf.length + " bytes");
}

(async () => {
  await save("https://cdn.socket.io/4.7.5/socket.io.min.js", path.join(outDir, "socket.io.min.js"));
  await save("https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js", path.join(outDir, "firebase-app-compat.js"));
  await save("https://www.gstatic.com/firebasejs/10.12.2/firebase-database-compat.js", path.join(outDir, "firebase-database-compat.js"));
  await save("https://www.gstatic.com/firebasejs/10.12.2/firebase-auth-compat.js", path.join(outDir, "firebase-auth-compat.js"));
  await save("https://cdn.jsdelivr.net/npm/d3-delaunay@6/dist/d3-delaunay.min.js", path.join(outDir, "d3-delaunay.min.js"));

  const cssUrl = "https://fonts.googleapis.com/css2?family=Cinzel:wght@500;600;700&family=Inter:wght@400;500;600;700&display=swap";
  const css = (await get(cssUrl)).toString("utf8");
  const urls = [...css.matchAll(/url\((https:\/\/[^)]+\.woff2)\)/g)].map((m) => m[1]);
  const seen = new Set();
  let out = css;
  for (const u of urls) {
    if (seen.has(u)) continue;
    seen.add(u);
    const name = path.join(fontDir, "font-" + seen.size + ".woff2");
    await save(u, name);
    out = out.split(u).join("fonts/" + path.basename(name));
  }
  fs.writeFileSync(path.join(outDir, "fonts.css"), out);
  console.log("vendored fonts.css", urls.length, "faces");
})().catch((e) => { console.error(e.message); process.exit(1); });