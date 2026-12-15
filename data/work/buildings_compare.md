# Buildings comparison, bbox {'minx': 562008, 'miny': 317153, 'maxx': 563374, 'maxy': 318350}

LoD2 footprints (centroid in bbox): 163; OSM building ways: 214; overlap pairs (IoU>=0.3 or intersection>=30% of smaller): 167.
nDSM = NMPT - NMT (lidar 2023-05-11), footprint eroded 0.5 m. "has building" = median >= 2.0 m or p90 >= 2.5 m.

| class | LoD2 | OSM |
|---|---|---|
| (a) both | 162 | 167 |
| (b) OSM only, confirmed by nDSM | - | 39 (of which <20 m2: 3) |
| (b) OSM only, doubtful (no height) | - | 8 (of which <20 m2: 0) |
| (c) LoD2 only, exists (not in OSM) | 1 | - |
| (c) LoD2 only, probably demolished (p90<1.5 m) | 0 | - |
| (c) LoD2 only, doubtful (p90 1.5-2.5 m) | 0 | - |
| small (<20 m2) overall | 0 | 3 |

(d) nDSM candidates in neither dataset (>= 2.5 m, >= 25 m2, smooth, not green, compact; outside footprints+2 m): **36**
(standalone >4 m from any footprint: 17; adjacent annex-like: 19).
High-confidence candidates (roughness<=0.2, nDSM std<=0.8, green<=0.15): 17 (standalone: 7). Visual check of the 17 standalone ones: ~3 real structures (one clear 108 m2 house, one white shed, one gazebo), the rest tree/shrub-like - treat candidates as leads, not facts.
Raw >=2.5 m regions: 352, rejected as tree-like: 316.

LoD2 aktZrodla (source year) in bbox: {'2012': 163}
LoD2 zrodloDach: {'ALS_I': 163}
Crops (orto 2024 left, nDSM right; yellow=LoD2, cyan=OSM, magenta=candidate): data/preview/crops/ (rejected-tree candidates only sampled).
