"""Download the CC0 source textures (ambientCG + Poly Haven) into data/raw/textures/<id>/ (gitignored).
Untrusted downloads: each asset gets its own new directory, only image files are extracted (flat, by basename,
extension whitelist, size cap), and nothing from the archives is ever executed.
Usage: uv run python -I scripts/fetch-textures.py"""
import json, os, subprocess, sys, zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw" / "textures"
ACG = ["Concrete034", "Plaster003", "Bricks059", "Bricks060", "Bricks066", "Planks001", "Planks012", "Concrete042A",
       "RoofingTiles013A", "RoofingTiles014A", "RoofingTiles003",
       "Grass004", "Gravel032", "Gravel035", "Asphalt031", "Bark001", "Bark014", "LeafSet024", "LeafSet014", "Foliage006"]
PH = ["box_profile_metal_sheet", "corrugated_iron"]
IMG = {".jpg", ".jpeg", ".png"}


ALLOWED_HOSTS = {"ambientcg.com", "api.polyhaven.com", "dl.polyhaven.org"}


def curl(url, out=None):
    # URLs come from API responses: only https to the known CC0 hosts, passed via --url so they can't be read as options.
    from urllib.parse import urlsplit
    u = urlsplit(url)
    host = (u.hostname or "").lower()
    if u.scheme != "https" or not any(host == h or host.endswith("." + h) for h in ALLOWED_HOSTS):
        raise ValueError(f"refusing unexpected URL: {url!r}")
    cmd = ["curl", "-q", "-sSfL", "--proto", "=https", "--proto-redir", "=https", "-m", "300"]
    cmd += (["-o", str(out)] if out else []) + ["--url", url]
    r = subprocess.run(cmd, capture_output=True, check=True)
    return r.stdout


def fresh_dir(name):
    d = RAW / name
    d.mkdir(parents=True, exist_ok=False)
    return d


meta = {}
for i in ACG:
    d = RAW / i
    if d.exists():
        continue
    info = json.loads(curl(f"https://ambientcg.com/api/v2/full_json?id={i}&include=downloadData,dimensionData"))["foundAssets"][0]
    dl = next(x for x in info["downloadFolders"]["default"]["downloadFiletypeCategories"]["zip"]["downloads"] if x["attribute"] == "1K-JPG")
    d = fresh_dir(i)
    zp = d / "_dl.zip"
    curl(dl["downloadLink"], zp)
    with zipfile.ZipFile(zp) as z:
        for zi in z.infolist():
            base = os.path.basename(zi.filename)
            if not base or os.path.splitext(base)[1].lower() not in IMG or zi.file_size > 40_000_000:
                continue
            (d / base).write_bytes(z.read(zi))
    zp.unlink()
    (d / "_meta.json").write_text(json.dumps({"id": i, "source": "ambientCG", "url": f"https://ambientcg.com/a/{i}", "license": "CC0 1.0",
                                              "download": dl["downloadLink"], "dimX_cm": info.get("dimensionX"), "dimY_cm": info.get("dimensionY")}))
    print("ok", i, sorted(p.name for p in d.iterdir()))
for i in PH:
    d = RAW / i
    if d.exists():
        continue
    f = json.loads(curl(f"https://api.polyhaven.com/files/{i}"))
    info = json.loads(curl(f"https://api.polyhaven.com/info/{i}"))
    d = fresh_dir(i)
    urls = {}
    for key, nm in (("Diffuse", "diff"), ("nor_gl", "nor_gl"), ("Rough", "rough")):
        u = f[key]["1k"]["jpg"]["url"]
        curl(u, d / f"{i}_{nm}_1k.jpg")
        urls[nm] = u
    (d / "_meta.json").write_text(json.dumps({"id": i, "source": "Poly Haven", "url": f"https://polyhaven.com/a/{i}", "license": "CC0 1.0",
                                              "download": urls, "dimX_cm": info["dimensions"][0] / 10, "dimY_cm": info["dimensions"][1] / 10}))
    print("ok", i, sorted(p.name for p in d.iterdir()))
