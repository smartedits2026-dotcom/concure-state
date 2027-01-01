// Runs the Python iOS asset generator (python / py launcher).
const { execFileSync } = require("child_process");
const path = require("path");

const script = path.join(__dirname, "make-ios-assets.py");
const py = process.platform === "win32" ? "py" : "python3";
try {
  execFileSync(py, [script], { stdio: "inherit" });
} catch (e) {
  execFileSync("python", [script], { stdio: "inherit" });
}