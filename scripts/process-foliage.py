"""Build public/textures/1k/foliage.webp: 4x2 atlas of 512px alpha cards (RGB colour, A coverage), used by trees, hedges, grass.
Cells: 0 broad-leaf twig (LeafSet024), 1 light-leaf twig (LeafSet014), 2 spruce spray, 3 pine needle tufts, 4 thuja frond,
5 grass clump (Foliage006 blades), 6 wildflowers, 7 small-leaf twig (hedge/shrub; LeafSet024 leaves, small).
Leaves / blades are real CC0 cut-outs (ambientCG); spruce, pine, thuja and flower cells are drawn procedurally.
Usage: uv run python -I scripts/process-foliage.py   (needs data/raw/textures from scripts/fetch-textures.py)"""
import math
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw" / "textures"
OUT = ROOT / "public" / "textures" / "1k" / "foliage.webp"
C = 512
rng = np.random.default_rng(11)


def cutouts(i):
    col = np.asarray(Image.open(next(RAW.glob(f"{i}/*_Color.jpg"))).convert("RGB").resize((1024, 1024), Image.LANCZOS))
    op = np.asarray(Image.open(next(RAW.glob(f"{i}/*_Opacity.jpg"))).convert("L").resize((1024, 1024), Image.LANCZOS))
    lab, n = ndimage.label(ndimage.binary_dilation(op > 100, iterations=2))
    out = []
    for k, sl in enumerate(ndimage.find_objects(lab)):
        m = (lab[sl] == k + 1) & (op[sl] > 20)
        if m.sum() < 400:
            continue
        out.append(Image.fromarray(np.dstack([col[sl], np.where(m, op[sl], 0)]).astype(np.uint8), "RGBA"))
    return out


def grade(img, shade, desat=0.25, tint=(1, 1, 1)):
    a = np.asarray(img).astype(np.float32)
    lum = a[..., :3] @ np.array([0.3, 0.59, 0.11], dtype=np.float32)
    a[..., :3] = np.clip((a[..., :3] * (1 - desat) + lum[..., None] * desat) * shade * np.array(tint), 0, 255)
    return Image.fromarray(a.astype(np.uint8), "RGBA")


def place_rotated(canvas, leaf, base_xy, ang_deg, length):
    """Paste leaf (base at bottom centre) with its base at base_xy, rotated ang (0 = up, +ve = clockwise), scaled to `length` px."""
    sc = length / leaf.height
    lf = leaf.resize((max(2, int(leaf.width * sc)), max(2, int(length))), Image.LANCZOS)
    S = int(length * 2 + 4)
    pad = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    pad.paste(lf, (S // 2 - lf.width // 2, S // 2 - lf.height), lf)
    pad = pad.rotate(-ang_deg, resample=Image.BICUBIC)
    canvas.alpha_composite(pad, (int(base_xy[0] - S // 2), int(base_xy[1] - S // 2))) if (
        base_xy[0] - S // 2 >= 0 and base_xy[1] - S // 2 >= 0) else paste_clip(canvas, pad, base_xy[0] - S // 2, base_xy[1] - S // 2)


def paste_clip(canvas, im, x, y):
    x, y = int(x), int(y)
    tmp = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    tmp.paste(im, (x, y))
    canvas.alpha_composite(tmp)


def twig_card(leaves, n_leaves, leaf_len, tint, curve, fill_scale=1.0, seed=0):
    """A leafy branch: main stem plus fanned side twigs, leaves alternating along each; fills most of the card."""
    r = np.random.default_rng(seed)
    cv = Image.new("RGBA", (C, C), (0, 0, 0, 0))
    d = ImageDraw.Draw(cv)
    twigs = [(C * 0.5, C * 0.985, 0.0, C * 0.9, curve * 0.25, 1.0)]
    for k in range(6):
        t = 0.1 + 0.09 * k + r.uniform(0, 0.04)
        sd = 1 if k % 2 == 0 else -1
        a = sd * r.uniform(28, 58) / 57.3
        twigs.append((C * 0.5 + curve * C * 0.05 * t, C * (0.985 - 0.9 * t), a, C * 0.62 * (1 - 0.55 * t), -sd * 0.18, 0.75))
    total = sum(w[3] * w[5] for w in twigs)
    # draw all twigs first, leaves on top (far twigs first)
    paths = []
    for (x0, y0, a, L, bend, wt) in twigs:
        pts = []
        for t in np.linspace(0, 1, 18):
            ang = a + bend * t
            pts.append((x0 + math.sin(ang) * L * t, y0 - math.cos(ang) * L * t))
        d.line(pts, fill=(70, 52, 34, 255), width=4)
        paths.append((pts, a + bend * 0.5, L, wt))
    for pts, a, L, wt in sorted(paths, key=lambda q: q[0][-1][1]):
        n = max(3, int(n_leaves * L * wt / total))
        for k in range(n):
            t = (k + r.uniform(0, 1)) / n
            i = min(int(t * 17), 16)
            bx, by = pts[i]
            side = 1 if k % 2 == 0 else -1
            ang = math.degrees(a) + side * r.uniform(32, 78)
            ln = leaf_len * (1.1 - 0.45 * t) * r.uniform(0.8, 1.2) * fill_scale
            lf = grade(leaves[int(r.integers(len(leaves)))], r.uniform(0.85, 1.3), 0.2, tint)
            place_rotated(cv, lf, (bx, by), ang, ln)
        lf = grade(leaves[int(r.integers(len(leaves)))], 1.1, 0.2, tint)
        place_rotated(cv, lf, pts[-1], math.degrees(a), leaf_len * 0.7)
    return cv


def spruce_card():
    S = 4
    cv = Image.new("RGBA", (C * S, C * S), (0, 0, 0, 0))
    d = ImageDraw.Draw(cv)
    r = np.random.default_rng(5)
    x0, y0, y1 = C * S * 0.5, C * S * 0.99, C * S * 0.04
    d.line([(x0, y0), (x0 + 6, y1)], fill=(60, 42, 28, 255), width=int(3.2 * S))
    n = 17
    for k in range(n):
        t = k / (n - 1)
        for side in (-1, 1):
            by = y0 - t * (y0 - y1) * 0.97 + r.uniform(-4, 4) * S
            ln = C * S * (0.46 * (1 - t * 0.82)) * r.uniform(0.85, 1.05)
            ex, ey = x0 + side * ln, by - ln * r.uniform(0.18, 0.38) + ln * 0.08
            d.line([(x0, by), (ex, ey)], fill=(58, 44, 30, 255), width=int(2.2 * S))
            m = int(ln / (1.8 * S) * 2.1)
            for j in range(m):
                u = (j + 0.5) / m
                px, py = x0 + (ex - x0) * u, by + (ey - by) * u
                for _ in range(3):
                    a = math.atan2(ey - by, ex - x0) + side * r.uniform(-1.25, -0.3) * -1
                    L = (13 + r.uniform(0, 6)) * S * (1 - u * 0.35) * (1 - t * 0.35)
                    sh = r.uniform(0.55, 1.2)
                    d.line([(px, py), (px + math.cos(a) * L, py + math.sin(a) * L)],
                           fill=(int(52 * sh), int(104 * sh + 18 * u), int(62 * sh), 255), width=int(1.9 * S))
    return cv.resize((C, C), Image.LANCZOS)


def pine_card():
    S = 4
    cv = Image.new("RGBA", (C * S, C * S), (0, 0, 0, 0))
    d = ImageDraw.Draw(cv)
    r = np.random.default_rng(6)
    x0, y0 = C * S * 0.5, C * S * 0.99
    d.line([(x0, y0), (x0 + 10, C * S * 0.35)], fill=(88, 56, 38, 255), width=int(5 * S))
    for k in range(13):
        t = k / 12
        by = y0 - t * C * S * 0.6
        bx = x0 + 10 * t
        base = (-1 if k % 2 else 1) * r.uniform(0.2, 1.0) + r.uniform(-0.3, 0.3)
        tip = (bx + math.sin(base) * C * S * 0.14, by - C * S * 0.07)
        d.line([(bx, by), tip], fill=(88, 56, 38, 255), width=int(2.5 * S))
        for _ in range(46):
            a = base + r.uniform(-0.75, 0.75)
            L = C * S * r.uniform(0.2, 0.34) * (1 - 0.2 * t)
            sh = r.uniform(0.65, 1.15)
            ex, ey = tip[0] + math.sin(a) * L, tip[1] - math.cos(a) * L * 0.85 + L * 0.2 * (abs(a - base))
            d.line([tip, (ex, ey)], fill=(int(72 * sh), int(104 * sh), int(54 * sh), 255), width=int(1.7 * S))
    return cv.resize((C, C), Image.LANCZOS)


def thuja_card():
    S = 4
    cv = Image.new("RGBA", (C * S, C * S), (0, 0, 0, 0))
    d = ImageDraw.Draw(cv)
    r = np.random.default_rng(8)
    x0, y0, y1 = C * S * 0.5, C * S * 0.99, C * S * 0.03

    def leaflets(ax, ay, bx, by, w):
        n = max(3, int(math.hypot(bx - ax, by - ay) / (4.5 * S)))
        for j in range(n):
            u = j / n
            px, py = ax + (bx - ax) * u + r.normal(0, 1.2 * S), ay + (by - ay) * u + r.normal(0, 1.2 * S)
            sh = r.uniform(0.7, 1.2)
            rr = w * (1 - 0.4 * u) * S
            d.ellipse([px - rr, py - rr * 1.15, px + rr, py + rr * 1.15], fill=(int(48 * sh), int(108 * sh + 10 * u), int(52 * sh), 255))
    d.line([(x0, y0), (x0, y1)], fill=(70, 48, 30, 255), width=int(3 * S))
    leaflets(x0, y0, x0, y1, 8)
    n = 15
    for k in range(n):
        t = k / (n - 1)
        for side in (-1, 1):
            by = y0 - t * (y0 - y1) * 0.96
            ln = C * S * 0.42 * (1 - t * 0.75) * r.uniform(0.85, 1.05)
            ex, ey = x0 + side * ln, by - ln * 0.55
            leaflets(x0, by, ex, ey, 8)
            for q in range(3):
                u = 0.25 + q * 0.25
                px, py = x0 + (ex - x0) * u, by + (ey - by) * u
                ln2 = ln * 0.32 * (1 - u * 0.4)
                leaflets(px, py, px + side * ln2 * 0.45, py - ln2 * 0.9, 6.5)
    return cv.resize((C, C), Image.LANCZOS)


def grass_card(blades):
    cv = Image.new("RGBA", (C, C), (0, 0, 0, 0))
    r = np.random.default_rng(9)
    for k in range(30):
        bl = grade(blades[int(r.integers(len(blades)))], r.uniform(0.55, 1.15), 0.1)
        if bl.height < bl.width * 2:
            continue
        ang = r.normal(0, 22)
        length = r.uniform(0.45, 0.97) * C * (1 - abs(ang) / 110)
        place_rotated(cv, bl, (C * 0.5 + r.normal(0, 22), C * 0.995), ang, length)
    return cv


def flower_card():
    S = 3
    cv = Image.new("RGBA", (C * S, C * S), (0, 0, 0, 0))
    d = ImageDraw.Draw(cv)
    r = np.random.default_rng(10)
    cols = [((245, 245, 238), (240, 200, 40), "daisy"), ((250, 214, 40), None, "bloom"), ((176, 96, 200), None, "clover"),
            ((240, 240, 235), (235, 190, 50), "daisy"), ((226, 80, 150), None, "clover"), ((250, 214, 40), None, "bloom")]
    for k in range(7):
        bx = C * S * (0.1 + 0.8 * (k + r.uniform(0, 0.5)) / 7)
        by = C * S * 0.995
        hgt = C * S * r.uniform(0.35, 0.8)
        lean = r.normal(0, 0.12)
        ex, ey = bx + hgt * lean, by - hgt
        d.line([(bx, by), (bx + hgt * lean * 0.3, by - hgt * 0.5), (ex, ey)], fill=(54, 100, 36, 255), width=int(3.4 * S), joint="curve")
        for _ in range(2):   # leaves
            u = r.uniform(0.15, 0.5)
            px, py = bx + (ex - bx) * u, by - hgt * u
            sd = r.choice([-1, 1])
            d.polygon([(px, py), (px + sd * 38 * S, py - 20 * S), (px + sd * 8 * S, py - 4 * S)], fill=(60, 112, 40, 255))
        pc, ctr, kind = cols[k % len(cols)]
        R = r.uniform(20, 30) * S
        if kind == "daisy":
            for i in range(13):
                a = i / 13 * math.tau
                d.ellipse([ex + math.cos(a) * R * 0.8 - R * 0.34, ey + math.sin(a) * R * 0.8 - R * 0.34,
                           ex + math.cos(a) * R * 0.8 + R * 0.34, ey + math.sin(a) * R * 0.8 + R * 0.34], fill=pc + (255,))
            d.ellipse([ex - R * 0.4, ey - R * 0.4, ex + R * 0.4, ey + R * 0.4], fill=ctr + (255,))
        elif kind == "bloom":
            for i in range(9):
                a = i / 9 * math.tau
                d.ellipse([ex + math.cos(a) * R * 0.55 - R * 0.42, ey + math.sin(a) * R * 0.55 - R * 0.42,
                           ex + math.cos(a) * R * 0.55 + R * 0.42, ey + math.sin(a) * R * 0.55 + R * 0.42], fill=pc + (255,))
        else:
            for i in range(16):
                a = r.uniform(0, math.tau); q = r.uniform(0, R * 0.8)
                d.ellipse([ex + math.cos(a) * q - R * 0.28, ey + math.sin(a) * q - R * 0.28 * 1.4, ex + math.cos(a) * q + R * 0.28, ey + math.sin(a) * q + R * 0.28 * 1.4], fill=pc + (255,))
    return cv.resize((C, C), Image.LANCZOS)


def dilate_rgb(img):
    a = np.asarray(img).copy()
    m = a[..., 3] > 8
    idx = ndimage.distance_transform_edt(~m, return_distances=False, return_indices=True)
    rgb = a[..., :3][idx[0], idx[1]]
    a[..., :3] = np.where(m[..., None], a[..., :3], rgb)
    return Image.fromarray(a, "RGBA")


L24, L14, FO = cutouts("LeafSet024"), cutouts("LeafSet014"), cutouts("Foliage006")
cells = [
    twig_card(L24, 80, 120, (0.95, 1.0, 0.8), 0.6, seed=1),
    twig_card(L14, 80, 115, (0.97, 1.0, 0.85), -0.5, seed=2),
    spruce_card(), pine_card(), thuja_card(),
    grass_card(FO), flower_card(),
    twig_card(L24, 90, 80, (0.93, 1.0, 0.8), 0.3, seed=3),
]
atlas = Image.new("RGBA", (C * 4, C * 2), (0, 0, 0, 0))
for k, c in enumerate(cells):
    atlas.paste(dilate_rgb(c), ((k % 4) * C, (k // 4) * C))
atlas.save(OUT, quality=80, method=6)
print(OUT, OUT.stat().st_size // 1000, "KB")
