import type { Quality } from './quality';
import * as THREE from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';

export interface Env { sun: THREE.DirectionalLight; update(center: THREE.Vector3): void }

export function buildEnv(scene: THREE.Scene, minY: number, _q?: Quality): Env {
  const fogColor = new THREE.Color(0xb9cfe2);
  scene.fog = new THREE.FogExp2(fogColor, 0.0024);

  const sky = new Sky();
  sky.scale.setScalar(4000);
  const u = sky.material.uniforms;
  u.turbidity.value = 4;
  u.rayleigh.value = 1.4;
  u.mieCoefficient.value = 0.004;
  u.mieDirectionalG.value = 0.8;
  const sunDir = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - 50), THREE.MathUtils.degToRad(23)) // sun from SSE (azimuth ~157 deg), 50 deg high: mid-May late morning;
  u.sunPosition.value.copy(sunDir);
  scene.add(sky);

  scene.add(new THREE.HemisphereLight(0xe6edf2, 0x8a8268, 1.9));

  const sun = new THREE.DirectionalLight(0xfff1dc, 3.2);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  sc.left = sc.bottom = -75; sc.right = sc.top = 75; sc.near = 1; sc.far = 400;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.06;
  sun.shadow.radius = 2;
  sun.shadow.blurSamples = 8;
  scene.add(sun, sun.target);

  // ground beyond the map edge, tinted like the fog so the edge dissolves
  const far = new THREE.Mesh(new THREE.CircleGeometry(2500, 32).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0x8fa088 }));
  far.position.y = minY - 8;
  // drawn first without depth: a 5 km triangle fan has too little depth precision near the camera
  far.material.depthTest = false; far.material.depthWrite = false; far.renderOrder = -1; far.frustumCulled = false;
  sky.renderOrder = -2;
  scene.add(far);

  const step = 2 * 75 / 2048;
  return {
    sun,
    update(c) {
      // snap the shadow frustum centre to shadow texels to avoid shimmering
      const x = Math.round(c.x / step) * step, y = Math.round(c.y / step) * step, z = Math.round(c.z / step) * step;
      sun.target.position.set(x, y, z);
      sun.position.copy(sun.target.position).addScaledVector(sunDir, 200);
      sun.target.updateMatrixWorld();
      sky.position.copy(c);
      far.position.x = c.x; far.position.z = c.z;
    },
  };
}
