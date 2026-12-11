"""Zeichnet das App-Symbol von Meshpresso: grüner Verlauf, weiße Sprechblase, darin drei verbundene Funkknoten.
   uvx --with pillow python tools/symbol.py   →  app/assets/icon.png (+ Android-Varianten, favicon)"""
import math, os
from PIL import Image, ImageDraw
W = 1024
WURZEL = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
def verlauf(w, h, a, b):
    im = Image.new('RGB', (w, h)); px = im.load()
    for y in range(h):
        for x in range(w):
            t = (x + y) / (w + h)
            px[x, y] = tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))
    return im
def blase(d, s, f, farbe):
    # Sprechblase: abgerundetes Rechteck mit Zipfel unten links, Größe s, Versatz f
    x0, y0, x1, y1 = f + 0.16 * s, f + 0.20 * s, f + 0.84 * s, f + 0.72 * s
    d.rounded_rectangle((x0, y0, x1, y1), radius=0.14 * s, fill=farbe)
    d.polygon([(x0 + 0.10 * s, y1 - 0.02 * s), (x0 + 0.06 * s, y1 + 0.13 * s), (x0 + 0.26 * s, y1 - 0.02 * s)], fill=farbe)
    return x0, y0, x1, y1
def knoten(d, box, s, farbe):
    x0, y0, x1, y1 = box; cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    p = [(cx - 0.17 * s, cy + 0.08 * s), (cx, cy - 0.10 * s), (cx + 0.17 * s, cy + 0.08 * s)]
    for a, b in [(0, 1), (1, 2), (0, 2)]: d.line([p[a], p[b]], fill=farbe, width=int(0.028 * s))
    r = 0.055 * s
    for x, y in p: d.ellipse((x - r, y - r, x + r, y + r), fill=farbe)
grund = verlauf(W, W, (18, 140, 126), (37, 211, 102))
d = ImageDraw.Draw(grund)
box = blase(d, W, 0, (255, 255, 255)); knoten(d, box, W, (18, 140, 126))
assets = os.path.join(WURZEL, 'app', 'assets')
grund.save(os.path.join(assets, 'icon.png'))
grund.resize((48, 48), Image.LANCZOS).save(os.path.join(assets, 'favicon.png'))
grund.resize((180, 180), Image.LANCZOS).save(os.path.join(WURZEL, 'webchat', 'static', 'symbol.png'))
# Android: Vordergrund transparent, Hintergrund grün, monochrom
vg = Image.new('RGBA', (W, W), (0, 0, 0, 0)); dv = ImageDraw.Draw(vg)
box = blase(dv, 0.62 * W, 0.19 * W, (255, 255, 255)); knoten(dv, box, 0.62 * W, (18, 140, 126)); vg.save(os.path.join(assets, 'android-icon-foreground.png'))
Image.new('RGB', (W, W), (18, 140, 126)).save(os.path.join(assets, 'android-icon-background.png'))
mo = Image.new('RGBA', (W, W), (0, 0, 0, 0)); dm = ImageDraw.Draw(mo); blase(dm, 0.62 * W, 0.19 * W, (255, 255, 255)); mo.save(os.path.join(assets, 'android-icon-monochrome.png'))
print('Symbole geschrieben')
