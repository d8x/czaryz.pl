import * as THREE from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import type { Quality } from './quality';
import { wind } from './gfx';

export interface Env { sun: THREE.DirectionalLight; update(center: THREE.Vector3): void }

export function buildEnv(scene: THREE.Scene, minY: number, q: Quality): Env {
  const fogColor = new THREE.Color(0xc2d3e2); // = the haze colour at the horizon of the sky below
  scene.fog = new THREE.FogExp2(fogColor, q.fogDensity);

  const sky = new Sky();
  sky.scale.setScalar(4000);
  const u = sky.material.uniforms;
  u.turbidity.value = 2.2;
  u.rayleigh.value = 2.4;       // deeper blue zenith / horizon
  u.mieCoefficient.value = 0.0012; // less forward-scatter glare: looking towards the sun no longer washes the sky out to white
  u.mieDirectionalG.value = 0.7;
  const sunDir = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - 47), THREE.MathUtils.degToRad(67)); // sun from ESE: azimuth 113 deg, elevation 47 deg (fitted from the ortho's cast shadows, ~9:30 solar time)
  u.sunPosition.value.copy(sunDir);
  u.time = wind;                 // the r187 Sky has procedural clouds; animate them with the shared clock
  u.cloudCoverage.value = 0.38;
  u.cloudDensity.value = 0.35;
  // cap the sky's HDR range so the bright horizon / sun disc don't flood the bloom pass, and pull it towards blue (it was washed out to white when looking towards the sun)
  sky.material.onBeforeCompile = (sh) => { sh.fragmentShader = sh.fragmentShader.replace('gl_FragColor = vec4( texColor, 1.0 );', 'texColor = mix( texColor, texColor * vec3( 0.45, 0.62, 1.2 ), 0.92 ); gl_FragColor = vec4( min( texColor, vec3( 1.9 ) ), 1.0 );'); };
  scene.add(sky);

  // sky light matches the sky (cool blue), ground bounce is warm grass/soil
  scene.add(new THREE.HemisphereLight(0xcadcf0, 0x80804f, 1.9));

  const sun = new THREE.DirectionalLight(0xffeed6, 3.2);
  sun.castShadow = q.shadows;
  const R = q.shadowRange, SZ = q.shadowMapSize;
  sun.shadow.mapSize.set(SZ, SZ);
  const sc = sun.shadow.camera;
  sc.left = sc.bottom = -R; sc.right = sc.top = R; sc.near = 1; sc.far = 450;
  const texel = (2 * R) / SZ;                 // metres per shadow texel
  sun.shadow.bias = -0.0002;
  sun.shadow.normalBias = Math.max(0.03, texel * 1.1); // scales with the texel: no acne, little peter-panning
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

  sky.userData.noAO = true; far.userData.noAO = true;

  const step = texel;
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
