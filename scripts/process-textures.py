"""Pack the downloaded CC0 textures (data/raw/textures/<id>/) into public/textures/{1k,512}/ as per-group vertical strips.
Per group: <group>_a.jpg (albedo, layers stacked vertically) and, for the 1k set only, <group>_nr.jpg
(R = normal x, G = normal y (OpenGL convention, +Y up), B = roughness; normal z is rebuilt in the shader).
Leaf atlases: <name>.webp (RGB = colour, A = opacity). Writes manifest.json (layer order, tile size in metres, mean colour).
Usage: uv run python -I scripts/process-textures.py"""
import glob, json, math
from pathlib import Path
from PIL import Image
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw" / "textures"
OUT = ROOT / "public" / "textures"

# group -> [(layer name, source id, tile size in metres)]
GROUPS = {
    "walls": [("plaster", "Concrete034", 1.6), ("baranek", "Plaster003", 1.6), ("brick", "Bricks059", 1.8), ("silicate", "Bricks060", 2.0),
              ("blocks", "Bricks066", 1.9), ("woodv", "Planks001", 1.8), ("woodh", "Planks012", 2.4), ("concrete", "Concrete042A", 1.6)],
    "roofs": [("blacha", "RoofingTiles013A", 2.9), ("trapez", "box_profile_metal_sheet", 1.6), ("ceramic", "RoofingTiles014A", 2.9),
              ("eternit", "corrugated_iron", 1.12), ("shingle", "RoofingTiles003", 1.6)],
    "ground": [("grass", "Grass004", 2.0), ("dirt", "Gravel032", 2.0), ("gravel", "Gravel035", 1.9), ("asphalt", "Asphalt031", 2.0)],
    "bark": [("deciduous", "Bark001", 1.2), ("conifer", "Bark014", 1.2)],
}
LEAVES = {"leaves": ["LeafSet024", "LeafSet014"], "needles": ["Foliage006"]}  # name -> source atlases


def find(i, *pats):
    for p in pats:
        g = glob.glob(str(RAW / i / p))
        if g:
            return g[0]
    raise FileNotFoundError(f"{i}: {pats}")


def load(path, size):
    return Image.open(path).convert("RGB").resize((size, size), Image.LANCZOS)


def srgb2lin(c):
    c = c / 255.0
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def cutouts(i):
    """Individual leaves / needle bundles cut out of a CC0 atlas (colour + opacity), as RGBA crops."""
    from scipy import ndimage
    col = np.asarray(load(find(i, "*_Color.jpg"), 1024))
    op = np.asarray(load(find(i, "*_Opacity.jpg"), 1024).convert("L"))
    lab, n = ndimage.label(ndimage.binary_dilation(op > 100, iterations=2))
    out = []
    for k, sl in enumerate(ndimage.find_objects(lab)):
        m = (lab[sl] == k + 1) & (op[sl] > 20)
        if m.sum() < 400:
            continue
        rgba = np.dstack([col[sl], np.where(m, op[sl], 0)]).astype(np.uint8)
        out.append(Image.fromarray(rgba, "RGBA"))
    return out


def compose_clump(ids, px, needles):
    """Tileable foliage clump texture assembled from real leaf / needle cut-outs. RGB is partly desaturated towards
    luminance (the game tints it with the per-tree colour), A = coverage."""
    rng = np.random.default_rng(7 if needles else 3)
    pieces = [c for i in ids for c in cutouts(i)]
    S = 1024
    canvas = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    target = 0.075 if not needles else 0.14
    n = 900 if not needles else 2600
    for t in range(n):
        p = pieces[int(rng.integers(len(pieces)))]
        sc = target * S * float(rng.uniform(0.7, 1.4)) / max(p.size)
        q = p.resize((max(2, int(p.width * sc)), max(2, int(p.height * sc))), Image.LANCZOS)
        ang = float(rng.uniform(0, 360)) if not needles else float(rng.normal(0, 55) + 90)
        q = q.rotate(ang, expand=True, resample=Image.BICUBIC)
        arr = np.asarray(q).astype(np.float32)
        lum = arr[..., :3] @ np.array([0.3, 0.59, 0.11], dtype=np.float32)
        shade = float(rng.uniform(0.65, 1.15)) * (0.55 + 0.45 * t / n)
        arr[..., :3] = np.clip((arr[..., :3] * 0.45 + lum[..., None] * 0.55) * shade * 1.15, 0, 255)
        q = Image.fromarray(arr.astype(np.uint8), "RGBA")
        x, y = int(rng.integers(S)), int(rng.integers(S))
        for ox in (-S, 0, S):
            for oy in (-S, 0, S):
                canvas.paste(q, (x + ox, y + oy), q)
    return canvas.resize((px, px), Image.LANCZOS)


manifest = {"groups": {}, "leaves": list(LEAVES)}
for size, tag in ((1024, "1k"), (512, "512")):
    out = OUT / tag
    out.mkdir(parents=True, exist_ok=True)
    for g, layers in GROUPS.items():
        A = Image.new("RGB", (size, size * len(layers)))
        NR = Image.new("RGB", (size, size * len(layers)))
        info = []
        for k, (name, i, tile) in enumerate(layers):
            alb = load(find(i, "*_Color.jpg", "*_diff_1k.jpg"), size)
            nor = load(find(i, "*_NormalGL.jpg", "*_nor_gl_1k.jpg"), size)
            rou = load(find(i, "*_Roughness.jpg", "*_rough_1k.jpg"), size).convert("L")
            A.paste(alb, (0, k * size))
            r, gch, _ = nor.split()
            NR.paste(Image.merge("RGB", (r, gch, rou)), (0, k * size))
            mean = srgb2lin(np.asarray(alb, dtype=np.float32).reshape(-1, 3).mean(0))
            info.append({"name": name, "id": i, "tile": tile, "mean": [round(float(x), 4) for x in mean]})
        A.save(out / f"{g}_a.jpg", quality=78 if size == 1024 else 78, subsampling=0, optimize=True)
        if size == 1024 and g != "bark":
            NR.save(out / f"{g}_nr.jpg", quality=72, subsampling=0, optimize=True)
        manifest["groups"][g] = info
    for name, ids in (LEAVES.items() if size == 1024 else []):
        out_img = compose_clump(ids, size, name == "needles")
        out_img.save(out / f"{name}.webp", quality=85, method=6)
(OUT / "manifest.json").write_text(json.dumps(manifest, indent=1))
for tag in ("1k", "512"):
    tot = sum(p.stat().st_size for p in (OUT / tag).iterdir())
    print(tag, round(tot / 1e6, 2), "MB", {p.name: round(p.stat().st_size / 1e3) for p in sorted((OUT / tag).iterdir())})
