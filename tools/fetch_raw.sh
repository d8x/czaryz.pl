#!/usr/bin/env bash
# Downloads all raw inputs (public GUGiK + OSM data) into data/raw. Idempotent.
set -uo pipefail
cd "$(dirname "$0")/.."; mkdir -p data/raw; cd data/raw
G=https://opendata.geoportal.gov.pl
get(){ [ -s "$2" ] || { curl -fsS --retry 3 -m 500 "$1" -o "$2.part" && mv "$2.part" "$2"; } || echo "FAILED $2"; }
get $G/InneDane/Budynki3D/LOD2/2613_gml.zip lod2_2613.zip
get $G/ortofotomapa/81433/81433_1402476_M-34-40-D-d-1-3.tif orto_2024_rgb.tif
get $G/NumDaneWys/NMT/77652/77652_1374194_M-34-40-D-d-1-3.asc nmt_2023.asc
get $G/NumDaneWys/NMPT/77651/77651_1373853_M-34-40-D-d-1-3.asc nmpt_2023.asc
# BDOT10k, powiat 2613 (wloszczowski), GML schemat 2021. Own directory, never executed; tools/bdot.py reads the zip directly.
mkdir -p bdot10k_2613
[ -s bdot10k_2613/2613_GML.zip ] || { curl -fsS --retry 3 -m 500 $G/bdot10k/schemat2021/26/2613_GML.zip -o bdot10k_2613/2613_GML.zip.part && mv bdot10k_2613/2613_GML.zip.part bdot10k_2613/2613_GML.zip; } || echo "FAILED bdot10k_2613"
if [ ! -s osm.json ]; then
  Q='[out:json][timeout:180];(nwr(50.705,19.868,50.735,19.912)[highway];nwr(50.705,19.868,50.735,19.912)[building];nwr(50.705,19.868,50.735,19.912)[landuse];nwr(50.705,19.868,50.735,19.912)[natural];nwr(50.705,19.868,50.735,19.912)[waterway];nwr(50.705,19.868,50.735,19.912)[place];nwr(50.705,19.868,50.735,19.912)[amenity];nwr(50.705,19.868,50.735,19.912)[barrier];nwr(50.705,19.868,50.735,19.912)["addr:housenumber"];);out body geom;'
  for round in 1 2 3 4 5; do
    for h in overpass.kumi.systems overpass.private.coffee overpass-api.de maps.mail.ru/osm/tools/overpass; do
      curl -sS -m 200 -A osm-village-viewer/0.1 --data-urlencode "data=$Q" https://$h/api/interpreter -o osm.part
      grep -q '"elements"' osm.part && { mv osm.part osm.json; break 2; }
    done
    echo "OSM round $round failed, sleeping"; sleep 45
  done
fi
ls -l
