# Texture credits

All textures are CC0 1.0 (public domain dedication), downloaded from ambientCG (https://ambientcg.com) and Poly Haven
(https://polyhaven.com). No attribution is required; it is given here anyway. Source files are not committed
(`data/raw/textures/` is gitignored); `scripts/fetch-textures.py` re-downloads them and `scripts/process-textures.py` packs
them into `public/textures/{1k,512}/` (vertical strips per group, normals converted/kept in OpenGL convention,
normal XY + roughness packed in one JPG, 1k set for medium/high, 512 albedo-only set for low).

| Layer (group) | Asset id | Source URL | Licence |
|---|---|---|---|
| walls: plaster (smooth tynk) | Concrete034 | https://ambientcg.com/a/Concrete034 | CC0 1.0 |
| walls: baranek plaster | Plaster003 | https://ambientcg.com/a/Plaster003 | CC0 1.0 |
| walls: red brick | Bricks059 | https://ambientcg.com/a/Bricks059 | CC0 1.0 |
| walls: silicate brick | Bricks060 | https://ambientcg.com/a/Bricks060 | CC0 1.0 |
| walls: grey blocks | Bricks066 | https://ambientcg.com/a/Bricks066 | CC0 1.0 |
| walls: weathered vertical boards | Planks001 | https://ambientcg.com/a/Planks001 | CC0 1.0 |
| walls: weathered horizontal planks | Planks012 | https://ambientcg.com/a/Planks012 | CC0 1.0 |
| walls: concrete plinth | Concrete042A | https://ambientcg.com/a/Concrete042A | CC0 1.0 |
| roofs: blachodachowka (pressed metal tile) | RoofingTiles013A | https://ambientcg.com/a/RoofingTiles013A | CC0 1.0 |
| roofs: trapez (box profile metal sheet) | box_profile_metal_sheet | https://polyhaven.com/a/box_profile_metal_sheet | CC0 1.0 |
| roofs: ceramic tiles | RoofingTiles014A | https://ambientcg.com/a/RoofingTiles014A | CC0 1.0 |
| roofs: eternit (corrugated cement sheet) | corrugated_iron | https://polyhaven.com/a/corrugated_iron | CC0 1.0 |
| roofs: bitumen / slate shingles | RoofingTiles003 | https://ambientcg.com/a/RoofingTiles003 | CC0 1.0 |
| ground: meadow grass | Grass004 | https://ambientcg.com/a/Grass004 | CC0 1.0 |
| ground: dirt | Gravel032 | https://ambientcg.com/a/Gravel032 | CC0 1.0 |
| ground: gravel | Gravel035 | https://ambientcg.com/a/Gravel035 | CC0 1.0 |
| ground: worn asphalt | Asphalt031 | https://ambientcg.com/a/Asphalt031 | CC0 1.0 |
| bark: deciduous | Bark001 | https://ambientcg.com/a/Bark001 | CC0 1.0 |
| bark: conifer | Bark014 | https://ambientcg.com/a/Bark014 | CC0 1.0 |
| foliage.webp: broadleaf / small-leaf twig cards | LeafSet024, LeafSet014 | https://ambientcg.com/a/LeafSet024, https://ambientcg.com/a/LeafSet014 | CC0 1.0 |
| foliage.webp: grass clump card | Foliage006 | https://ambientcg.com/a/Foliage006 | CC0 1.0 |
| foliage.webp: spruce, pine, thuja, wildflower cards | drawn procedurally by scripts/process-foliage.py | | CC0 1.0 |

Direct download links used: `https://ambientcg.com/get?file=<AssetId>_1K-JPG.zip` for ambientCG;
`https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/<id>/<id>_{diff,nor_gl,rough}_1k.jpg` for Poly Haven.

`leaves.webp` / `needles.webp` are derived works: leaves / needle bundles cut out of the atlases' colour + opacity maps and
composited into a tileable clump (`scripts/process-textures.py`).

The street-view reference photo used for the fire station look is Google imagery used only as a visual reference; it is not part of the repository.

## Sky (HDRI)

| Use | Asset id | Source URL | Licence |
|---|---|---|---|
| sky background + sun-less environment map (`public/hdri/`) | kloofendal_48d_partly_cloudy_puresky (Greg Zaal, sky edit Jarod Guest) | https://polyhaven.com/a/kloofendal_48d_partly_cloudy_puresky | CC0 1.0 |

`scripts/fetch-hdri.py` downloads the 4k HDR (same URL checks as fetch-textures.py); `scripts/process-hdri.py` rotates it so the sun sits at azimuth 113 deg and packs
`sky_4k.jpg` (medium/high), `sky_1k.jpg` (low), `env.hdr` (128x64, medium/high only).
