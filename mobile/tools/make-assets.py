from PIL import Image, ImageDraw

SRC = "C:/Users/hp/OneDrive/Documents/Default Project/concure-state/icon-192.png"
ASSETS = "C:/Users/hp/OneDrive/Documents/Default Project/concure-state/mobile/assets"
import os
os.makedirs(ASSETS, exist_ok=True)

logo = Image.open(SRC).convert("RGBA")
logo.save(os.path.join(ASSETS, "icon.png"))

# 2732x2732 splash (iOS requirement): dark field, logo centered, generous safe margin.
W = 2732
splash = Image.new("RGBA", (W, W), (10, 12, 18, 255))
d = ImageDraw.Draw(splash)
# subtle gold ring behind the logo
cx = cy = W // 2
r = 1080
d.ellipse([cx - r, cy - r, cx + r, cy + r], outline=(212, 169, 74, 90), width=6)
logo_r = logo.resize((1180, 1180), Image.LANCZOS)
splash.paste(logo_r, (cx - 590, cy - 590), logo_r)
splash.convert("RGB").save(os.path.join(ASSETS, "splash.png"), "PNG", optimize=True)
print("icon.png", logo.size)
print("splash.png", (W, W))