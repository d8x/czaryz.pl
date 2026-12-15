// Photo-based CC0 PBR textures (ambientCG / Poly Haven, see public/textures/CREDITS.md).
// Each group (walls, roofs, ground, bark) is one vertical strip image per kind, uploaded as a texture array:
//   <group>_a.jpg   albedo (sRGB)             (all qualities; the low set is 512 px)
//   <group>_nr.jpg  R = normal x, G = normal y (OpenGL), B = roughness   (medium/high only, 1024 px)
// plus foliage clump textures (RGBA webp) for tree crowns (medium/high). Everything loads asynchronously with progress.
// Consumers read `getMaterials()`; when it is null (not loaded / failed) they keep their procedural look.
import * as THREE from 'three';
import type { Quality } from './quality';

export interface TexLayer { name: string; id: string; tile: number; mean: [number, number, number] }
export interface TexGroup { a: THREE.DataArrayTexture; nr: THREE.DataArrayTexture | null; layers: TexLayer[] }
export interface Materials {
  walls: TexGroup; roofs: TexGroup; ground: TexGroup; bark: TexGroup;
  leaves: THREE.Texture | null; needles: THREE.Texture | null;
  normals: boolean;
  size: number;
}

let current: Materials | null = null;
export const getMaterials = (): Materials | null => current;

/** GLSL helpers shared by all consumers: layer lookup of per-layer mean luminance etc. */
export function layerMeans(g: TexGroup): THREE.Vector3[] {
  return g.layers.map((l) => new THREE.Vector3(l.mean[0], l.mean[1], l.mean[2]));
}
export const layerTiles = (g: TexGroup): number[] => g.layers.map((l) => l.tile);

async function fetchBlob(url: string, onProgress: (f: number) => void): Promise<Blob> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length')) || 0;
  if (!res.body || !total) { const b = await res.blob(); onProgress(1); return b; }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); got += value.length; onProgress(Math.min(1, got / total));
  }
  onProgress(1);
  return new Blob(chunks as BlobPart[]);
}

/** Decode a vertical strip image into a texture array (layer i = rows [i*size, (i+1)*size)), flipped so v=1 is the image top. */
async function stripToArray(blob: Blob, size: number, layers: number, srgb: boolean, aniso: number): Promise<THREE.DataArrayTexture> {
  const bmp = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d', { willReadFrequently: true })!;
  const data = new Uint8Array(size * size * 4 * layers);
  for (let k = 0; k < layers; k++) {
    ctx.setTransform(1, 0, 0, -1, 0, size);
    ctx.clearRect(0, 0, size, size);
    ctx.drawImage(bmp, 0, k * size, size, size, 0, 0, size, size);
    data.set(ctx.getImageData(0, 0, size, size).data, k * size * size * 4);
  }
  bmp.close?.();
  const t = new THREE.DataArrayTexture(data, size, size, layers);
  t.format = THREE.RGBAFormat;
  t.type = THREE.UnsignedByteType;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = aniso;
  t.needsUpdate = true;
  return t;
}

async function loadFoliage(blob: Blob, aniso: number): Promise<THREE.Texture> {
  const bmp = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none', imageOrientation: 'flipY' });
  const t = new THREE.Texture(bmp as unknown as TexImageSource);
  t.colorSpace = THREE.NoColorSpace;   // used as a multiplier
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = aniso;
  t.premultiplyAlpha = false;
  t.flipY = false;
  t.needsUpdate = true;
  return t;
}

/**
 * Load the texture set for this quality. low: 512 px albedo only. medium/high: 1024 px albedo + normal/roughness + foliage.
 * Never throws: on failure it logs a warning and the game keeps its procedural materials.
 */
export async function loadMaterials(q: Quality, onProgress: (f: number, label: string) => void, renderer?: THREE.WebGLRenderer): Promise<Materials | null> {
  try {
    if (new URLSearchParams(location.search).get('tex') === '0') return null;   // dev: procedural materials (A/B comparison)
    const low = q.level === 'low';
    const size = low ? 512 : 1024;
    const dir = `textures/${low ? '512' : '1k'}/`;
    const aniso = Math.min(renderer?.capabilities.getMaxAnisotropy() ?? 4, low ? 4 : 8);
    const manifest = await (await fetch('textures/manifest.json')).json() as { groups: Record<string, TexLayer[]> };
    const names = ['walls', 'roofs', 'ground', 'bark'] as const;
    const files: { key: string; url: string }[] = [];
    for (const g of names) {
      files.push({ key: g + 'a', url: dir + g + '_a.jpg' });
      if (!low && g !== 'bark') files.push({ key: g + 'nr', url: dir + g + '_nr.jpg' });   // bark: albedo only (triplanar on thin trunks)
    }
    if (!low) files.push({ key: 'leaves', url: dir + 'leaves.webp' }, { key: 'needles', url: dir + 'needles.webp' });
    const prog: Record<string, number> = {};
    const rep = (k: string) => (f: number) => {
      prog[k] = f;
      let s = 0;
      for (const x of files) s += prog[x.key] ?? 0;
      onProgress(s / files.length, 'Tekstury');
    };
    const blobs: Record<string, Blob> = {};
    await Promise.all(files.map(async (f) => { blobs[f.key] = await fetchBlob(f.url, rep(f.key)); }));
    const groups: Record<string, TexGroup> = {};
    for (const g of names) {
      const layers = manifest.groups[g];
      const a = await stripToArray(blobs[g + 'a'], size, layers.length, true, aniso);
      const nr = low || g === 'bark' ? null : await stripToArray(blobs[g + 'nr'], size, layers.length, false, aniso);
      groups[g] = { a, nr, layers };
    }
    const m: Materials = {
      walls: groups.walls, roofs: groups.roofs, ground: groups.ground, bark: groups.bark,
      leaves: low ? null : await loadFoliage(blobs.leaves, aniso),
      needles: low ? null : await loadFoliage(blobs.needles, aniso),
      normals: !low, size,
    };
    current = m;
    onProgress(1, 'Tekstury');
    return m;
  } catch (e) {
    console.warn('textures unavailable, using procedural materials:', e);
    current = null;
    return null;
  }
}
