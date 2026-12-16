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
    # backup = process-hdri.py output (straight from the Poly Haven source): its sky is lavender-grey. Pull the bluish pixels towards
    # a clear summer blue (less red, a little less green, more blue) weighted by how blue they are, so white clouds stay neutral.
    lum = a @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
    s = np.clip((a[..., 2] - a[..., 0]) / 0.16, 0, 1)[..., None] ** 0.8
    a = a * (1 + s * (np.array([0.70, 0.88, 1.12], dtype=np.float32) - 1))
    a = np.clip(a, 0, 1) ** 0.94
    Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8)).save(f, quality=92, subsampling=0, optimize=True)
    print(f, f.stat().st_size // 1000, "KB")
