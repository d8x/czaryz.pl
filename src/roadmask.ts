import * as THREE from 'three';
import type { Assets } from './assets';
import { buildJunctions, roadWidth, isAsphalt } from './junction';

/**
 * Procedural road-proximity mask, 1 px/m over the whole map: R = narrow gravel shoulder along asphalt roads (edge + 1 m),
 * G = verge band (edge + 6 m) where the terrain shader and the grass layer treat pale / sandy ortho pixels as grass.
 * Follows the same widths and junction patches as the road mesh.
 */
export function buildRoadMask(a: Assets): THREE.CanvasTexture {
  const { cols, rows, cell, x0, z0 } = a.meta.terrain;
  const W = (cols - 1) * cell, H = (rows - 1) * cell;
  const mw = Math.ceil(W), mh = Math.ceil(H);
  const cv = document.createElement('canvas');
  cv.width = mw; cv.height = mh;
  const ctx = cv.getContext('2d')!;
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, mw, mh);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const J = buildJunctions(a.roads);
  const roads = a.roads.filter(isAsphalt);
  const X = (x: number) => (x - x0) / W * mw, Z = (z: number) => (z - z0) / H * mh;
  const draw = (extra: number, color: string, blur: number) => {
    ctx.strokeStyle = ctx.fillStyle = color;
    ctx.filter = blur ? `blur(${blur}px)` : 'none';
    for (const r of roads) {
      ctx.lineWidth = roadWidth(r) + extra * 2;
      ctx.beginPath();
      r.pts.forEach((p, i) => (i ? ctx.lineTo(X(p[0]), Z(p[2])) : ctx.moveTo(X(p[0]), Z(p[2]))));
      ctx.stroke();
    }
    for (const j of J.junctions) {
      ctx.lineWidth = extra * 2;
      ctx.beginPath();
      j.verts.forEach((v, i) => (i ? ctx.lineTo(X(v.x), Z(v.z)) : ctx.moveTo(X(v.x), Z(v.z))));
      ctx.closePath(); ctx.fill(); ctx.stroke();
    }
  };
  draw(6, '#00ff00', 1.5);
  draw(1.1, '#ffff00', 0.7);
  ctx.filter = 'none';
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.NoColorSpace;
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = false;
  t.userData = { x0, z0, W, H };
  return t;
}
