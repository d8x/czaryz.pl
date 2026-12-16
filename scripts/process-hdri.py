"""Pack the Poly Haven HDRI into public/hdri/: sky_4k.jpg + sky_1k.jpg (LDR, sun disc clamped, rotated so the sun sits at azimuth
113 deg / matching three's equirect convention) and env.hdr (128x64 RGBE, sun removed: sky fill only, the DirectionalLight is the sun).
Usage: python3 -I scripts/process-hdri.py"""
import json, math
from pathlib import Path
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
ID = "kloofendal_48d_partly_cloudy_puresky"
SRC = ROOT / "data/raw/hdri" / ID / f"{ID}_4k.hdr"
OUT = ROOT / "public/hdri"; OUT.mkdir(exist_ok=True)
SUN_AZ = 67.0  # three spherical theta of the game's sun (x = sin(phi) sin(theta), z = sin(phi) cos(theta)); azimuth 113 deg

def read_rgbe(p):
    b = p.read_bytes(); i = b.index(b"\n\n") + 2; j = b.index(b"\n", i)
    h, w = int(b[i:j].split()[1]), int(b[i:j].split()[3]); pos = j + 1
    img = np.zeros((h, w, 4), np.uint8)
    for y in range(h):
        assert b[pos] == 2 and b[pos + 1] == 2; pos += 4
        for c in range(4):
            x = 0
            while x < w:
                n = b[pos]; pos += 1
                if n > 128: n -= 128; img[y, x:x + n, c] = b[pos]; pos += 1
                else: img[y, x:x + n, c] = np.frombuffer(b, np.uint8, n, pos); pos += n
                x += n
    e = img[..., 3].astype(np.float32)
    return img[..., :3].astype(np.float32) * (2.0 ** (e - 136))[..., None] * (e > 0)[..., None]

def write_rgbe(p, f):
    m = f.max(-1); e = np.where(m > 1e-32, np.ceil(np.log2(np.maximum(m, 1e-32))), 0)
    mant = f / (2.0 ** e)[..., None] * 256
    out = np.concatenate([np.clip(mant, 0, 255).astype(np.uint8), np.where(m > 1e-32, e + 128, 0).astype(np.uint8)[..., None]], -1)
    h, w = f.shape[:2]; p.write_bytes(f"#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y {h} +X {w}\n".encode() + out.tobytes())

def dirs(h, w):
    u = (np.arange(w) + .5) / w; v = (np.arange(h) + .5) / h
    az = (u - .5) * 2 * np.pi; el = (.5 - v) * np.pi   # three: u = atan2(z, x)/2pi + .5, v up
    U, V = np.meshgrid(az, el)
    return np.stack([np.cos(V) * np.cos(U), np.sin(V), np.cos(V) * np.sin(U)], -1)

def area_down(f, k): h, w, c = f.shape; return f.reshape(h // k, k, w // k, k, c).mean((1, 3))

hdr = read_rgbe(SRC); h, w = hdr.shape[:2]
lum = hdr @ np.array([.2126, .7152, .0722], np.float32)
sy, sx = np.unravel_index(np.argmax(area_down(lum[..., None], 8)[..., 0]), (h // 8, w // 8)); sy, sx = sy * 8 + 4, sx * 8 + 4
sun_el = (.5 - (sy + .5) / h) * 180
# game sun direction in three space -> equirect u
gx, gz = math.sin(math.radians(SUN_AZ)), math.cos(math.radians(SUN_AZ))
u_game = math.atan2(gz, gx) / (2 * math.pi) + .5
shift = int(round(u_game * w - (sx + .5)))
hdr = np.roll(hdr, shift, axis=1); lum = np.roll(lum, shift, axis=1)
D = dirs(h, w); sd = D[sy, int(round(u_game * w - .5)) % w]
ang = np.degrees(np.arccos(np.clip(D @ sd, -1, 1)))
print("src sun px", sx, sy, "elev", round(sun_el, 1), "peak", float(lum.max()), "roll", shift)
# sun disc + inner glow -> replaced by the ring average around it
ring = (ang > 9) & (ang < 12); core = ang <= 9
cl = hdr.copy(); cl[core] = hdr[ring].mean(0)
# horizon colour (el 0..6 deg above) for fog matching
band = (D[..., 1] > 0.0) & (D[..., 1] < 0.1); hz = cl[band].mean(0); print("horizon linear", hz.round(3), "mean lum", float(hz @ [.2126, .7152, .0722]))
# below the horizon: mirror/flatten to the horizon colour so the join with the terrain is clean
below = D[..., 1] < 0
base = cl.copy(); fade = np.clip(D[..., 1] / -0.08, 0, 1)[..., None]
base = np.where(below[..., None], cl * (1 - fade) + hz * fade, base)
# background: LDR, exposure so the sky sits around 0.55-1 in linear; sun disc region clamped to a soft white
EXPO = 1.0
bg = base.copy(); bg[core] = np.minimum(hdr[core], 12.0)
bg = np.minimum(bg * EXPO, 4.0)
srgb = lambda x: np.where(x <= .0031308, 12.92 * x, 1.055 * np.power(np.maximum(x, 1e-9), 1 / 2.4) - .055)
def tm(x): x = x / (1 + x / 3.0); return np.clip(srgb(x), 0, 1)   # soft shoulder so the sun / bright cloud edges stay in range
img = (tm(bg) * 255 + .5).astype(np.uint8)
Image.fromarray(img).save(OUT / "sky_4k.jpg", quality=86, optimize=True, progressive=True)
Image.fromarray(img).resize((1024, 512), Image.LANCZOS).save(OUT / "sky_1k.jpg", quality=86, optimize=True, progressive=True)
write_rgbe(OUT / "env.hdr", area_down(base, 32))
print({p.name: p.stat().st_size for p in OUT.iterdir()})
(OUT / "meta.json").write_text(json.dumps({"id": ID, "horizon_linear": [round(float(x), 4) for x in hz], "bg_tonemap": "x/(1+x/3), srgb"}))
