#!/usr/bin/env python3
"""Guide share images. Abstract card backs only. No photos, no player names.
Run from the repo root: python3 scripts/render-guide-og.py
"""
import os
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
FONT_DIR = os.path.join(ROOT, "client/public/fonts")
LOGO = os.path.join(ROOT, "client/src/assets/packpts-logo.png")
OUT = os.path.join(ROOT, "client/public/og")

CANVAS = (11, 15, 22)
INK = (240, 242, 245)
MUTED = (143, 150, 163)
GOLD = (245, 197, 24)
PANEL = (18, 24, 33)
PANEL_BORDER = (42, 51, 68)

W, H = 1200, 630
SCALE = 2

PAGES = [
    ("guides-hub.png", "GUIDES", ["Collector", "questions,", "answered."], ["Junk wax, identifying a card, sets to play."], "PACKPTS.COM/GUIDES"),
    ("guides-junk-wax-era.png", "GUIDE", ["What is the", "junk wax era?"], ["The years, why so many cards", "were made, and what to check."], "PACKPTS.COM/GUIDES/JUNK-WAX-ERA"),
    ("guides-identify-a-baseball-card.png", "GUIDE", ["How to identify", "a baseball card"], ["Year, brand, card number,", "and the back of the card."], "PACKPTS.COM/GUIDES/IDENTIFY-A-BASEBALL-CARD"),
]


CACHE = os.environ.get("GUIDE_OG_FONT_CACHE", "/tmp/packpts-guide-og-fonts")


def font(name, size):
    return ImageFont.truetype(os.path.join(CACHE, name), size * SCALE)


def card_back(w, h):
    im = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle((4, 4, w - 5, h - 5), radius=18, fill=PANEL + (255,), outline=GOLD + (255,), width=8)
    d.rounded_rectangle((28, 28, w - 29, h - 29), radius=12, outline=PANEL_BORDER + (255,), width=4)
    bw, bh = int(w * 0.70), int(h * 0.085)
    x, y = (w - bw) // 2, int(h * 0.62)
    d.rectangle((x, y, x + bw, y + bh), fill=GOLD + (255,))
    return im


def paste_rot(base, im, xy, angle):
    rot = im.rotate(angle, expand=True, resample=Image.Resampling.BICUBIC)
    box = (int(xy[0] - rot.size[0] / 2), int(xy[1] - rot.size[1] / 2))
    base.alpha_composite(rot, box)


def render(name, eyebrow, lines, subs, url):
    sw, sh = W * SCALE, H * SCALE
    img = Image.new("RGBA", (sw, sh), CANVAS + (255,))
    glow = Image.new("RGBA", (sw, sh), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    cx, cy = 912 * SCALE, 318 * SCALE
    gd.ellipse((cx - 220 * SCALE, cy - 220 * SCALE, cx + 220 * SCALE, cy + 220 * SCALE), fill=GOLD + (70,))
    img = Image.alpha_composite(img, glow.filter(ImageFilter.GaussianBlur(40 * SCALE)))
    cw, ch = 196 * SCALE, 274 * SCALE
    back = card_back(cw, ch)
    paste_rot(img, back, (cx - 36 * SCALE, cy + 8 * SCALE), -14)
    paste_rot(img, back, (cx + 36 * SCALE, cy + 8 * SCALE), 14)
    paste_rot(img, back, (cx, cy), 0)
    logo = Image.open(LOGO).convert("RGBA")
    lh = 54 * SCALE
    logo = logo.resize((int(logo.width * lh / logo.height), lh), Image.Resampling.LANCZOS)
    img.alpha_composite(logo, (72 * SCALE, 56 * SCALE))
    draw = ImageDraw.Draw(img)
    mono = font("jetbrains-mono-latin.ttf", 24)
    inter = font("inter-latin.ttf", 74 if len(lines) > 2 else 78)
    subf = font("inter-latin.ttf", 26)
    urlf = font("jetbrains-mono-latin.ttf", 22)
    ey = 196 * SCALE
    draw.rectangle((72 * SCALE, ey, 72 * SCALE + 34 * SCALE, ey + 5 * SCALE), fill=GOLD)
    draw.text((122 * SCALE, ey - 10 * SCALE), eyebrow, font=mono, fill=GOLD)
    y = 246 * SCALE
    step = int((74 if len(lines) > 2 else 78) * 1.06) * SCALE
    for i, line in enumerate(lines):
        color = GOLD if i == len(lines) - 1 else INK
        draw.text((72 * SCALE, y), line, font=inter, fill=color)
        y += step
    y += 12 * SCALE
    for line in subs:
        draw.text((72 * SCALE, y), line, font=subf, fill=MUTED)
        y += 34 * SCALE
    draw.text((72 * SCALE, 556 * SCALE), url, font=urlf, fill=MUTED)
    out = img.resize((W, H), Image.Resampling.LANCZOS).convert("RGB")
    dest = os.path.join(OUT, name)
    out.save(dest, "PNG", optimize=True)
    print(name, os.path.getsize(dest))


def ttf_from_woff(woff, ttf):
    if os.path.exists(ttf):
        return
    from fontTools.ttLib import TTFont
    TTFont(woff).save(ttf)


if __name__ == "__main__":
    cache = CACHE
    os.makedirs(cache, exist_ok=True)
    ttf_from_woff(os.path.join(FONT_DIR, "inter-latin.woff2"), os.path.join(cache, "inter-latin.ttf"))
    ttf_from_woff(os.path.join(FONT_DIR, "jetbrains-mono-latin.woff2"), os.path.join(cache, "jetbrains-mono-latin.ttf"))
    for page in PAGES:
        render(*page)
