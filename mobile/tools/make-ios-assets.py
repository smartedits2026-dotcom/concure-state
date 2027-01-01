from PIL import Image
import os

base = r"C:\Users\hp\OneDrive\Documents\Default Project\concure-state\mobile"
logo = Image.open(os.path.join(base, "resources/icon.png")).convert("RGB")   # 1024x1024
splash = Image.open(os.path.join(base, "resources/splash.png")).convert("RGB")  # 2732x2732

appicon = os.path.join(base, "ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png")
logo.save(appicon, "PNG", optimize=True)

splashdir = os.path.join(base, "ios/App/App/Assets.xcassets/Splash.imageset")
for name in ("splash-2732x2732-1.png", "splash-2732x2732-2.png", "splash-2732x2732.png"):
    splash.save(os.path.join(splashdir, name), "PNG", optimize=True)

print("iOS icon and splash regenerated from resources/")