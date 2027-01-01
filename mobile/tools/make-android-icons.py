from PIL import Image
import os, shutil

base = r"C:\Users\hp\OneDrive\Documents\Default Project\concure-state\mobile"
logo = Image.open(os.path.join(base, "resources/icon.png")).convert("RGBA")
res = os.path.join(base, "android/app/src/main/res")

densities = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
for d, s in densities.items():
    folder = os.path.join(res, "mipmap-" + d)
    im = logo.resize((s, s), Image.LANCZOS)
    im.save(os.path.join(folder, "ic_launcher.png"))
    im.save(os.path.join(folder, "ic_launcher_round.png"))
    # Adaptive-icon foreground canvas is 108dp; the system masks it to a shape.
    f = s * 3
    fg = logo.resize((f, f), Image.LANCZOS)
    fg.save(os.path.join(folder, "ic_launcher_foreground.png"))

# The logo's own background color, so the adaptive background and foreground blend.
bg_path = os.path.join(res, "values/ic_launcher_background.xml")
os.makedirs(os.path.dirname(bg_path), exist_ok=True)
with open(bg_path, "w", newline="\r\n") as fh:
    fh.write('<?xml version="1.0" encoding="utf-8"?>\n')
    fh.write('<resources>\n')
    fh.write('    <color name="ic_launcher_background">#737E94</color>\n')
    fh.write('</resources>\r\n')

# Notification small icon: white alpha-only mark on transparent (Android requirement).
drawable_dir = os.path.join(res, "drawable")
os.makedirs(drawable_dir, exist_ok=True)
with open(os.path.join(drawable_dir, "ic_stat_notify.xml"), "w", newline="\r\n") as fh:
    fh.write('<?xml version="1.0" encoding="utf-8"?>\n')
    fh.write('<vector xmlns:android="http://schemas.android.com/apk/res/android"\n')
    fh.write('    android:width="24dp" android:height="24dp"\n')
    fh.write('    android:viewportWidth="24" android:viewportHeight="24">\n')
    fh.write('    <path android:fillColor="#FFFFFFFF"\n')
    fh.write('        android:pathData="M12,2L15,9L22,10L17,15L18,22L12,19L6,22L7,15L2,10L9,9Z"/>\n')
    fh.write('</vector>\r\n')

print("Android icons regenerated: launcher mdpi-xxxhdpi + adaptive foreground + ic_stat_notify")