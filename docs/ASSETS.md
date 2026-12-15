# Asset contract: pipeline (`tools/`, Python) → game (`src/`, Vite + Three.js)

All files live in `public/assets/`. The game loads them by relative URL `assets/<file>` (Vite `base: './'`).

## Coordinates

- Source CRS: EPSG:2180 (E, N), heights PL-EVRF2007-NH.
- Local frame (Three.js, metres): `x = E - E0`, `y = H - H0`, `z = -(N - N0)`. So +x = east, +y = up, -z = north.
- `E0 = 562839`, `N0 = 317541` (village centre from OSM, 50.72145 N 19.89049 E). `H0` = floor(min NMT in the bbox), written to `meta.json`.
- The game area is the village bbox from `data/work/bbox.json` (EPSG:2180 562008/317153 – 563374/318350).

## Files

### `meta.json`
```json
{
  "origin": {"E0": 562839, "N0": 317541, "H0": 230, "crs": "EPSG:2180"},
  "bounds": {"minX": -831, "maxX": 535, "minZ": -809, "maxZ": 388},
  "terrain": {"heights": "terrain_h.f32", "cols": 684, "rows": 600, "cell": 2.0,
               "x0": -831, "z0": -809, "texture": "terrain_ortho.jpg"},
  "spawn": {"x": 0, "z": 0, "yaw": 0},
  "files": {"buildings": "buildings.glb", "buildingsInfo": "buildings.json",
             "roads": "roads.json", "trees": "trees.bin", "places": "places.json"},
  "attribution": "Dane: GUGiK (geoportal.gov.pl), © OpenStreetMap contributors",
  "generated": "ISO timestamp"
}
```
(The numbers above are examples. The real values come from the pipeline.)

### Terrain
- `terrain_h.f32`: raw little-endian Float32, `rows × cols`, row-major. Row 0 = northernmost (smallest z), col 0 = westernmost (smallest x). Sample (r, c) is at `x = x0 + c*cell`, `z = z0 + r*cell`, value = height in local y (metres above H0). Bare-earth NMT, resampled from 1 m.
- `terrain_ortho.jpg`: orthophoto 2024 covering exactly the terrain extent (`x0 … x0+(cols-1)*cell`, `z0 … z0+(rows-1)*cell`), north at the top of the image, longest side ≤ 4096 px, not shifted (verified on roof crops: footprints sit on the orto roofs; an earlier 4 m "shift" was a shadow artefact, see `data/work/alignment.json`). UV: u = (x - x0)/W, v = 1 - (z - z0)/H (three.js flipY default).

### Buildings
- `buildings.glb`: one scene, two meshes named `walls` and `roofs` (plus optional `ground` is NOT needed), each a single merged geometry, in local coordinates, already sitting on the terrain. Attributes:
  - `POSITION`, `NORMAL`.
  - `TEXCOORD_0`: walls: u = distance along the wall in metres, v = height above the building's ground level in metres. Roofs: u, v = local x, z in metres (for tiling a roof texture), with u running along the roof slope direction when known.
  - `COLOR_0` on roofs: roof colour sampled from the orthophoto (linear RGB).
  - `_BUILDING` (custom float attribute, scalar): index into `buildings.json` → three.js GLTFLoader exposes it as `geometry.attributes._building`.
  - `_FACADE` (walls only, scalar 0/1): 1 if the wall faces a road (normal points towards a road centreline within 30 m). The game draws windows and a door only there; elsewhere fewer windows.
  - Construction site (house without roof seen on orto 2024): walls only, no roof, `source: "construction"`.
- `buildings.json`: array, index = `_BUILDING` value:
  ```json
  {"i": 0, "id": "PL.PZGiK.…", "source": "lod2|osm_lidar|lidar|construction",
   "footprint": [[x, z], …], "ground": 12.3, "eave": 3.1, "ridge": 7.9,
   "area": 112.5, "roofRGB": [r, g, b], "label": "Czaryż 23"}
  ```
  `footprint` is the 2D outline in local x/z (counter-clockwise, not closed) used for collisions and the minimap. `label` is the nearest house number within 40 m, or null.

### Roads
- `roads.json`: `[{"type": "tertiary|residential|track|…", "width": 5.5, "name": null, "pts": [[x, y, z], …]}]`. Centrelines draped on the terrain (y = terrain height), densified to ≤ 4 m spacing. The game builds the ribbons from these.

### Trees
- `trees.bin`: little-endian Float32, records of 5 floats: `x, y(ground), z, height, crownRadius`. From OSM `natural=tree`, plus tree tops detected in nDSM = NMPT − NMT (lidar 2023), including forests inside the bounds. No trees inside or touching building footprints, nor on road ribbons.

### Places / addresses
- `places.json`: `{"addresses": [{"label": "Czaryż 23", "x": 0, "z": 0}], "places": [{"name": "Pod Lasem", "x": 0, "z": 0}]}`. The minimap shows the nearest address label (there are no street names in this village).

## Clarifications from the pipeline (tools/build_assets.py, binding for the game)

- `meta.json.bounds` = the terrain extent (`maxX = x0+(cols-1)*cell`, `maxZ = z0+(rows-1)*cell`); rows = 600 means the grid reaches 1 m beyond the data bbox in the south.
- `spawn.yaw` (radians): rotation about +y, counter-clockwise seen from above, `yaw = 0` looks towards -z (north); forward = `(-sin yaw, 0, -cos yaw)`. `spawn.x/z` is a point on a road centreline (y = terrain).
- `buildings.json`: `ground` = absolute local y of the wall base; `eave` and `ridge` are heights ABOVE `ground` (metres), not absolute. `footprint` winding is counter-clockwise on a north-up map (x east, z south), i.e. shoelace over (x, z) is negative. `roofRGB` is sRGB 0-255 (construction site: grey placeholder [170,170,170], it has no roof). `source` values in use: `lod2`, `osm_lidar`, `lidar`, `construction`.
- Every building has walls; every building except `construction` has roofs. Wall UV: u = metres along the wall, v = metres above the building's `ground` (skirt quads below the base have v < 0). Roof UV: u = true metres along the slope direction, v = metres along the contour direction (flat roofs: x, y).
- `_FACADE` = 1 when the outward horizontal normal (or +-20 deg of it) hits a road centreline (not path/footway) within 30 m; walls are not occluded-tested against other buildings.
- Materials in the GLB: `wall` (0) and `roof` (1), both doubleSided; roofs are white and meant to be multiplied by `COLOR_0` (linear RGB, float VEC3).
- Custom attributes are written verbatim as `_BUILDING` and `_FACADE` (float SCALAR); three.js GLTFLoader lower-cases them (`_building`, `_facade`).
- Roads: only OSM ways inside the terrain extent; segments cut at the extent boundary become separate entries; `name` is always null; types in the data: tertiary, residential, track.
- Trees: record = x, y (terrain), z, height (m, top above ground), crown radius (m). There are no OSM tree nodes inside the bounds, so all trees come from the nDSM.

## v2 additions (2026-12-15; additive, the old fields stay)

- `meta.terrain.textures` (optional, use it when present):
  ```json
  "textures": {
    "low":  "terrain_ortho_2048.jpg",
    "high": {"cols": 2, "rows": 2, "files": ["terrain_ortho_r0c0.jpg", "terrain_ortho_r0c1.jpg", "terrain_ortho_r1c0.jpg", "terrain_ortho_r1c1.jpg"]}
  }
  ```
  `low` is one image for the whole extent, at most 2048 px (mobile). `high` is a row-major grid of tiles at the native ~0.25 m/px (row 0 = north, col 0 = west). Each tile covers exactly 1/cols × 1/rows of the terrain extent. Each tile is at most 4096 px a side. `texture` (the single 4096 image) stays for compatibility. All variants have baked shadows lightened (see the pipeline).
- `meta.trees` (optional): `{"stride": 6}`. `trees.bin` records are then `x, y, z, height, crownRadius, kind`, where kind 0 = deciduous and 1 = conifer. Without `meta.trees` the stride is 5 and there is no kind.

## v3 additions (2026-12-15; additive, BDOT10k)

Source: BDOT10k powiat 2613, GML schemat 2021, `https://opendata.geoportal.gov.pl/bdot10k/schemat2021/26/2613_GML.zip` (fetched by `tools/fetch_raw.sh` into `data/raw/bdot10k_2613/`). `tools/bdot.py` clips it to the bbox (+100 m) into `data/work/bdot_clip.json`; `tools/bdot_enrich.py` is called at the end of `tools/build_assets.py`. `tools/bdot_overlay.py` draws `data/preview/bdot_overlay.png`.

- `buildings.json` new fields (every entry): `func` (code: `house`, `farm`, `fire_station`, `holiday_house`, `shop`, `greenhouse`, or null if no BDOT building overlaps >= 40 %), `floors` (int|null, BDOT liczbaKondygnacji), `name` (string|null; only the remiza has one: "Remiza OSP / Świetlica Czaryż"). Extra, only when matched: `funcPl` (BDOT funkcjaSzczegolowaBudynku), `bdot` (lokalnyId), `bdotOverlap` (matched area / our area). Match = largest intersection area of footprints.
- `roads.json` new fields: `surface` ("asphalt" | "dirt" | null; BDOT "masa bitumiczna" / "grunt naturalny"; null = no BDOT road within 8 m), `category` (BDOT kategoriaZarzadzania: gminna/powiatowa/wewnętrzna), `class` (klasaDrogi). `type` is unchanged. `width` = BDOT szerokoscNawierzchni (min 3.0) where BDOT has one, otherwise the old per-type default. An OSM way is split into several entries where the BDOT surface/width changes (neighbours share one end point).
- `meta.json`: `spawn` now stands on the road ~10 m west of the X junction looking east towards Bałków (remiza front-right, owner-confirmed with a street-level photo, BDOT agrees); `landmarks: [{"name","x","z"}]` (remiza centroid); `files.objects` = `objects.json`.
- `objects.json` (new): `shrines`, `busStops`, `transformers` (points {x,z}); `powerLines` (BDOT SULN, medium voltage, `pts` [[x,z],..]; poles are not in BDOT); `water` (PTWP polygons `ring`), `park`, `streams`. BDOT10k has no fences, poles, signs or telephone lines.

## v4 additions (2026-12-15; additive, street-level survey)

Source: a private street-level survey (`data/survey/streetview.json`, gitignored, never shipped). `tools/survey.py` (called at the end of `tools/build_assets.py`, also runnable alone: `uv run python tools/survey.py`, idempotent) turns it into derived attributes only: no free text, no dates in `public/assets`. `meta.files` gains `fences` and `props`.

- `buildings.json`: optional `look` per building (206 of 207; not on the construction site). Surveyed buildings (64; high/medium confidence = all fields, low = wall and roof only) and sampled defaults (`"d": 1`, wall + roof + chimneys only, drawn deterministically per `id` from the empirical distribution of the surveyed houses / farm buildings, split by BDOT `func`):
  ```json
  "look": {"wall": {"mat": "plaster|baranek|brick_red|silicate|block|concrete|wood|siding", "rgb": [r,g,b], "accent": [r,g,b], "plinthRgb": [r,g,b]},
           "roof": {"mat": "blachodachowka|trapez|ceramic|concrete_tile|eternit|papa|shingle", "rgb": [r,g,b], "chimneys": 1, "solar": false},
           "frames": [r,g,b], "door": "left|center|right|side|none", "windows": [2, 2], "gableToRoad": false, "storeys": 2,
           "extras": {"porch": 1, "balcony": 1, "roofWindows": 1, "ivy": 1},
           "fence": {"type": "concrete_openwork|metal_panel|metal_pickets|mesh|wood|brick|none", "rgb": [r,g,b], "h": 1.4, "along": "front|front_side|side", "len": 35, "gate": false}}
  ```
  All colours sRGB 0-255. `accent` = window surround colour. `windows` = windows per storey on the longest road-facing wall (the game spreads them evenly; `door` says where the door is: left/center/right = a door cell on that wall, side = on a gable, none). Missing keys = unknown (the game keeps its procedural default).
- `fences.json`: `{"fences": [{"i": building, "type", "h", "rgb", "src": "s|d", "pts": [[x, z], ...]}]}`. Polylines in local x/z (the game drapes them on the terrain), parallel to the nearest road at half-width + 1.9 m, spanning the frontage (or `len`), gate gap 3.6 m opposite the door/middle, trimmed against footprints, road bodies and neighbours. `src`: `s` surveyed, `d` default (un-surveyed `house` within 35 m of a road, type drawn from the surveyed distribution incl. "no fence"). The remiza (i=11) is excluded: its fence is hand-built in `src/buildings.ts`.
- `props.json`: `poles` (concrete LV poles, `x,z`, `lamp` 0/1, `dx,dz` = unit direction towards the road = cross-arm axis / lamp arm), `wires` (pairs of pole indices: the game draws 4 sagging conductors per pair), `signs` (`kind` speed|direction|village, `text`, `arrow`, `x,z,yaw`; yaw = rotation about +y of a +z-facing board), `pv` (ground PV arrays `x,z,yaw,cols,rows`), `shrines` and `busStops` (from BDOT `objects.json`, turned to the nearest road).
  Poles: asphalt roads only, 1.4 m outside the asphalt edge, ~35-40 m apart; survey poles are anchors (side from the survey), the rest is filled in on the same side; wires never cross buildings.
- Game: `src/buildings.ts` (lookup texture is now 8 texels per building), `src/fences.ts`, `src/props.ts`. low quality: no wires, fences hidden beyond ~120 m, Lambert materials.

### v4 round 2 (survey: 198 buildings, fence segments, pole inventory, vegetation, street items)

- `buildings.json`: 207 of 208 buildings have a `look` (the construction site has none). Satellite-only entries (111, low confidence) give roof colour; the roof material is guessed from the colour and the wall is sampled (`"d": 2` = roof surveyed, wall sampled; `"d": 1` = everything sampled). New building `survey_1001` (`source: "survey"`, index 207, appended last): single-storey house with a hipped anthracite roof that is in neither BDOT nor LoD2; outline digitised on the raw 2024 orto (pyramidal roof, 13.4 x 12.8 m), eave +2.9 m, ridge +5.9 m, generated roof via `build_generated`.
- `fences.json`: surveyed runs (`src: "r2"`, from `fence_segments` on R0/R1/R16, `i` = `belongs_to_i` or -1) are used as they are: straight run, gate gaps cut out (gate width + 0.4 m), trimmed against footprints and road bodies, never overlapping another building's fence. A run that lands inside or within 1.9 m of the road (survey coordinates are good to a few metres) is pushed away from the centre line. Generated fences are dropped for buildings that have a round-2 run and within 2.5 m of any round-2 run; they stay everywhere else.
- `props.json`: `veg` = `[{kind: hedge|thuja|shrub, h, rgb, pts}]` (hedges from `żywopłot` fence segments, thuja rows and shrub rows from `vegetation`; single trees and tree rows are already in `trees.bin`), `boards` (notice board at the remiza), pole `stork: 1` (stork nest on the pole nearest the surveyed nest). The 16 surveyed poles are added as anchors (those within 6 m of a round-1 anchor are merged) and the generated poles fill the gaps (35-40 m).
- Remiza: red garage door (wozownia) on the east gable, built in `src/buildings.ts` `remizaDetails`.
- Not used: `road_notes` (surface/width/markings are not modelled), `street_items` altana/well/playground/barriers (no geometry yet).
