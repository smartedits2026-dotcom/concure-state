// Runs the Python icon generator (works around Windows python vs py launcher).
const { execFileSync } = require("child_process");
const path = require("path");

const script = path.join(__dirname, "make-android-icons.py");
const py = process.platform === "win32" ? "py" : "python3";
try {
  execFileSync(py, [script], { stdio: "inherit" });
} catch (e) {
  execFileSync("python", [script], { stdio: "inherit" });
}