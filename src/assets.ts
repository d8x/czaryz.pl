export interface Meta {
  origin: { E0: number; N0: number; H0: number; crs: string };
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  terrain: { heights: string; cols: number; rows: number; cell: number; x0: number; z0: number; texture: string };
  spawn: { x: number; z: number; yaw: number };
  files: { buildings: string; buildingsInfo: string; roads: string; trees: string; places: string };
  attribution: string;
}
export interface BuildingInfo {
  i: number; id: string; source: string; footprint: [number, number][];
  ground: number; eave: number; ridge: number; area: number; roofRGB: [number, number, number]; label: string | null;
}
export interface Road { type: string; width: number; name: string | null; pts: [number, number, number][] }
export interface Places { addresses: { label: string; x: number; z: number }[]; places: { name: string; x: number; z: number }[] }

export interface Assets {
  base: string;
  meta: Meta;
  heights: Float32Array;
  ortho: HTMLImageElement;
  glb: ArrayBuffer;
  buildings: BuildingInfo[];
  roads: Road[];
  trees: Float32Array;
  places: Places;
}

async function fetchBytes(url: string, onProgress: (f: number) => void): Promise<ArrayBuffer> {
  const res = await fetch(url);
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

export async function loadAssets(baseName: string, onProgress: (f: number, label: string) => void): Promise<Assets> {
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

  const orthoP = fetchBytes(base + meta.terrain.texture, report('ortho', 'Ortofotomapa')).then(
    (buf) => new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Nie można zdekodować ' + meta.terrain.texture));
      img.src = URL.createObjectURL(new Blob([buf]));
    }));
  const [ortho, hbuf, glb, tbuf, buildings, roads, places] = await Promise.all([
    orthoP,
    fetchBytes(base + meta.terrain.heights, report('heights', 'Teren')),
    fetchBytes(base + meta.files.buildings, report('glb', 'Budynki')),
    fetchBytes(base + meta.files.trees, report('trees', 'Drzewa')),
    jsonOf<BuildingInfo[]>(meta.files.buildingsInfo, 'small'),
    jsonOf<Road[]>(meta.files.roads, 'small'),
    jsonOf<Places>(meta.files.places, 'small'),
  ]);
  onProgress(1, 'Gotowe');
  const heights = new Float32Array(hbuf);
  if (heights.length !== meta.terrain.cols * meta.terrain.rows) throw new Error('terrain_h.f32: nieprawidłowy rozmiar');
  return { base, meta, heights, ortho, glb, buildings, roads, trees: new Float32Array(tbuf), places };
}
