// One entry point for the extra graphics systems, so main.ts needs only a few lines:
//   const gfx = createGfx(scene, renderer, camera, assets, quality);
//   per frame:  gfx.update(dt, camera.position); gfx.render();
import * as THREE from 'three';
import type { Assets } from './assets';
import type { Quality } from './quality';
import { wind } from './gfx';
import { buildGrass } from './grass';
import { createPostFx } from './postfx';
import { treeStride } from './trees';

export interface Gfx { update(dt: number, camPos: THREE.Vector3): void; render(): void }

export function createGfx(scene: THREE.Scene, renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, a: Assets, q: Quality): Gfx {
  const grass = buildGrass(a, q, treeStride(a.meta));
  if (grass) scene.add(grass);
  const post = createPostFx(renderer, scene, camera, q);
  // anything in the scene exposing userData.gfxUpdate(camPos) gets called each frame (trees: distance culling / LOD, grass: recentring)
  const updaters: ((c: THREE.Vector3, cam: THREE.PerspectiveCamera) => void)[] = [];
  scene.traverse((o) => { if (typeof o.userData.gfxUpdate === 'function') updaters.push(o.userData.gfxUpdate); });
  return {
    update(dt, c) {
      wind.value += dt;
      for (const u of updaters) u(c, camera);
    },
    render: () => post.render(),
  };
}
