import { fetchRetry } from './net';
export interface Meta {
  origin: { E0: number; N0: number; H0: number; crs: string };
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  terrain: { heights: string; cols: number; rows: number; cell: number; x0: number; z0: number; texture: string;
    textures?: { low?: string; high?: { cols: number; rows: number; files: string[] } } };
  spawn: { x: number; z: number; yaw: number };
  files: { buildings: string; buildingsInfo: string; roads: string; trees: string; places: string; fences?: string; props?: string };
  attribution: string;
}
type RGB = [number, number, number];
/** v4 street-level survey, derived attributes only (tools/survey.py). `d: 1` = sampled defaults for an un-surveyed building (wall / roof only). */
export interface Look {
  d?: 1;
  wall?: { mat: string; rgb: RGB; accent?: RGB; plinthRgb?: RGB };
  roof?: { mat: string; rgb: RGB; chimneys?: number; solar?: boolean };
  frames?: RGB; door?: 'left' | 'center' | 'right' | 'side' | 'none'; windows?: number[]; gableToRoad?: boolean; storeys?: number;
  extras?: { porch?: 1; balcony?: 1; roofWindows?: 1; ivy?: 1 };
  fence?: { type: string; rgb?: RGB; h?: number; along?: string; len?: number; gate?: boolean };
}
export interface FenceLine { i: number; type: string; h: number; rgb: RGB; src: string; pts: [number, number][] }
export interface Props {
  poles: { x: number; z: number; lamp: number; dx: number; dz: number; stork?: number }[];
  wires: [number, number][];
  signs: { kind: string; text: string; arrow?: string; x: number; z: number; yaw: number }[];
  pv: { x: number; z: number; yaw: number; cols: number; rows: number; big: number }[];
  shrines: { x: number; z: number; yaw: number }[];
  busStops: { x: number; z: number; yaw: number }[];
  boards?: { x: number; z: number; yaw: number }[];
  veg?: { kind: 'hedge' | 'thuja' | 'shrub'; h: number; rgb: RGB | null; pts: [number, number][] }[];
}
export interface BuildingInfo {
  i: number; id: string; source: string; footprint: [number, number][];
  ground: number; eave: number; ridge: number; area: number; roofRGB: [number, number, number]; label: string | null;
  look?: Look;
  func?: string; funcPl?: string; floors?: number | null; name?: string | null; // optional BDOT enrichment
}
export interface Road { type: string; width: number; name: string | null; surface?: 'asphalt' | 'gravel' | 'dirt' | string; pts: [number, number, number][] }
export interface Places { addresses: { label: string; x: number; z: number }[]; places: { name: string; x: number; z: number }[] }

export interface Assets {
  base: string;
  meta: Meta;
  heights: Float32Array;
  ortho: HTMLImageElement;        // single-image orthophoto: textures.low on low quality, else `texture`
  orthoTiles?: { cols: number; rows: number; images: HTMLImageElement[] }; // row-major, row 0 = north; only when high + meta has tiles
  glb: ArrayBuffer;
  buildings: BuildingInfo[];
  roads: Road[];
  trees: Float32Array;
  places: Places;
  fences: FenceLine[];
  props: Props | null;
}

async function fetchBytes(url: string, onProgress: (f: number) => void): Promise<ArrayBuffer> {
  const res = await fetchRetry(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length')) || 0;
  if (!res.body || !total) {
    const b = await res.arrayBuffer();
    onProgress(1);
    return b;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    onProgress(Math.min(1, got / total));
  }
  const out = new Uint8Array(got);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  onProgress(1);
  return out.buffer;
}

export interface LoadOpts { terrainTexture?: 'low' | 'high' }

function decodeImage(buf: ArrayBuffer, name: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(new Blob([buf]));
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Nie można zdekodować ' + name)); };
    img.src = url;
  });
}

export async function loadAssets(baseName: string, onProgress: (f: number, label: string) => void, opts: LoadOpts = {}): Promise<Assets> {
  const base = baseName.replace(/\/+$/, '') + '/';
  const prog: Record<string, number> = {};
  const weights: Record<string, number> = { ortho: 0.35, glb: 0.25, heights: 0.15, trees: 0.1, small: 0.15 };
  const report = (k: string, label: string) => (f: number) => {
    prog[k] = f;
    let s = 0;
    for (const key in weights) s += (prog[key] ?? 0) * weights[key];
    onProgress(s, label);
  };
  const metaBuf = await fetchBytes(base + 'meta.json', () => {});
  const meta = JSON.parse(new TextDecoder().decode(metaBuf)) as Meta;
  const jsonOf = async <T>(name: string, k: string) =>
    JSON.parse(new TextDecoder().decode(await fetchBytes(base + name, report(k, name)))) as T;

  const tex = meta.terrain.textures;
  const wantLow = opts.terrainTexture === 'low' && !!tex?.low;
  const orthoName = wantLow ? tex!.low! : meta.terrain.texture;
  const tiles = !wantLow && opts.terrainTexture === 'high' ? tex?.high : undefined;
  const orthoP = fetchBytes(base + orthoName, report('ortho', 'Ortofotomapa')).then((buf) => decodeImage(buf, orthoName));
  // Tiles are fetched and decoded one at a time (bounded peak memory), after the main image.
  const tilesP = tiles
    ? orthoP.then(async () => {
        const images: HTMLImageElement[] = [];
        for (const f of tiles.files) images.push(await decodeImage(await fetchBytes(base + f, () => {}), f));
        return { cols: tiles.cols, rows: tiles.rows, images };
      }).catch((e) => { console.warn('ortho tiles unavailable, using single texture', e); return undefined; })
    : Promise.resolve(undefined);
  const [ortho, hbuf, glb, tbuf, buildings, roads, places] = await Promise.all([
    orthoP,
    fetchBytes(base + meta.terrain.heights, report('heights', 'Teren')),
    fetchBytes(base + meta.files.buildings, report('glb', 'Budynki')),
    fetchBytes(base + meta.files.trees, report('trees', 'Drzewa')),
    jsonOf<BuildingInfo[]>(meta.files.buildingsInfo, 'small'),
    jsonOf<Road[]>(meta.files.roads, 'small'),
    jsonOf<Places>(meta.files.places, 'small'),
  ]);
  const orthoTiles = await tilesP;
  // v4 layers are optional: a missing / broken file only drops fences, poles and signs
  const optJson = async <T>(name: string | undefined): Promise<T | null> => {
    if (!name) return null;
    try { return JSON.parse(new TextDecoder().decode(await fetchBytes(base + name, () => {}))) as T; } catch (e) { console.warn(name + ' unavailable', e); return null; }
  };
  const fencesFile = await optJson<{ fences: FenceLine[] }>(meta.files.fences);
  const props = await optJson<Props>(meta.files.props);
  onProgress(1, 'Gotowe');
  const heights = new Float32Array(hbuf);
  if (heights.length !== meta.terrain.cols * meta.terrain.rows) throw new Error('terrain_h.f32: nieprawidłowy rozmiar');
  return { base, meta, heights, ortho, orthoTiles, glb, buildings, roads, trees: new Float32Array(tbuf), places, fences: fencesFile?.fences ?? [], props };
}
