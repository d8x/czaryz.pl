"""Download the CC0 Poly Haven HDRI into data/raw/hdri/<id>/ (gitignored). Reuses the URL checks of fetch-textures.py
(https only, host allowlist, validated redirects) by executing its helper prefix. Usage: python3 -I scripts/fetch-hdri.py"""
import json
from pathlib import Path
_src = (Path(__file__).resolve().parent / "fetch-textures.py").read_text()
exec(compile(_src.split("\nmeta = {}")[0], "fetch-textures.py(helpers)", "exec"))

ID = "kloofendal_48d_partly_cloudy_puresky"
d = RAW.parent / "hdri" / ID
if not d.exists():
    f = json.loads(curl(f"https://api.polyhaven.com/files/{ID}"))["hdri"]["4k"]["hdr"]
    d.mkdir(parents=True)
    curl(f["url"], d / f"{ID}_4k.hdr")
    (d / "_meta.json").write_text(json.dumps({"id": ID, "source": "Poly Haven", "url": f"https://polyhaven.com/a/{ID}", "license": "CC0 1.0",
                                              "authors": "Greg Zaal (original), Jarod Guest (sky edit)", "download": f["url"]}))
print("ok", ID, sorted(p.name for p in d.iterdir()))
