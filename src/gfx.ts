// Shared graphics helpers: wind clock, tiny deterministic RNG / noise, procedural textures.
import * as THREE from 'three';

/** Shared wind clock (seconds). Materials reference this object as a uniform (`{ value }`). */
export const wind = { value: 0 };

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function h3(x: number, y: number, z: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(z | 0, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
/** smooth value noise, 0..1 */
export function noise3(x: number, y: number, z: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const fx = x - xi, fy = y - yi, fz = z - zi;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy), w = fz * fz * (3 - 2 * fz);
  const l = (a: number, b: number, t: number) => a + (b - a) * t;
  return l(
    l(l(h3(xi, yi, zi), h3(xi + 1, yi, zi), u), l(h3(xi, yi + 1, zi), h3(xi + 1, yi + 1, zi), u), v),
    l(l(h3(xi, yi, zi + 1), h3(xi + 1, yi, zi + 1), u), l(h3(xi, yi + 1, zi + 1), h3(xi + 1, yi + 1, zi + 1), u), v),
    w);
}

/** Leaf clump texture: alpha = foliage coverage (about 70%), rgb = luminance/hue variation of the leaf blobs. Tileable. */
export function makeLeafTexture(needles = false): THREE.CanvasTexture {
  const S = 256;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const ctx = c.getContext('2d')!;
  const rnd = mulberry32(needles ? 77 : 1234);
  ctx.clearRect(0, 0, S, S);
  const blob = (x: number, y: number, rx: number, ry: number, rot: number, col: string) => {
    for (const ox of [-S, 0, S]) for (const oy of [-S, 0, S]) {
      ctx.save();
      ctx.translate(x + ox, y + oy);
      ctx.rotate(rot);
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  };
  if (needles) {
    ctx.fillStyle = 'rgb(150,150,150)';
    ctx.fillRect(0, 0, S, S);
    for (let i = 0; i < 1400; i++) {
      const v = 70 + rnd() * 150;
      blob(rnd() * S, rnd() * S, 1 + rnd() * 1.2, 5 + rnd() * 9, -0.9 + rnd() * 1.8 + Math.PI / 2, `rgb(${v * 0.92},${v},${v * 0.9})`);
    }
  } else {
    // dark under-layer, then lighter leaf clumps on top
    for (let i = 0; i < 160; i++) blob(rnd() * S, rnd() * S, 16 + rnd() * 14, 12 + rnd() * 12, rnd() * 3.14, 'rgb(95,105,85)');
    for (let i = 0; i < 520; i++) {
      const v = 120 + rnd() * 135;
      const yel = rnd();
      blob(rnd() * S, rnd() * S, 4 + rnd() * 6, 3 + rnd() * 5, rnd() * 3.14, `rgb(${v * (0.9 + 0.25 * yel)},${v},${v * (0.8 - 0.2 * yel)})`);
    }
    // punch a few holes
    ctx.globalCompositeOperation = 'destination-out';
    for (let i = 0; i < 45; i++) blob(rnd() * S, rnd() * S, 3 + rnd() * 4, 3 + rnd() * 4, 0, 'rgba(0,0,0,1)');
    ctx.globalCompositeOperation = 'source-over';
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.NoColorSpace; // used as a multiplier, no sRGB decode
  t.anisotropy = 4;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  return t;
}
