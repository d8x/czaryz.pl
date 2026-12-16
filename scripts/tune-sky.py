"""One-off grade of public/hdri/sky_{1k,4k}.jpg: less violet / brighter away from the sun (idempotent via a .orig backup next to each file in data/raw)."""
import shutil
from pathlib import Path
import numpy as np
from PIL import Image
ROOT = Path(__file__).resolve().parent.parent
BK = ROOT / "data" / "raw" / "sky_orig"; BK.mkdir(parents=True, exist_ok=True)
for n in ("sky_1k", "sky_4k"):
    f = ROOT / "public" / "hdri" / f"{n}.jpg"; b = BK / f"{n}.jpg"
    if not b.exists(): shutil.copy(f, b)
    a = np.asarray(Image.open(b).convert("RGB")).astype(np.float32) / 255
    a = a ** 0.86                                             # lift the dark blue
    lum = a @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
    a = lum[..., None] + (a - lum[..., None]) * 0.88          # slightly less saturated
    a = a * np.array([0.97, 1.07, 0.97], dtype=np.float32)    # violet -> sky blue / cyan
    Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8)).save(f, quality=92, subsampling=0, optimize=True)
    print(f, f.stat().st_size // 1000, "KB")
