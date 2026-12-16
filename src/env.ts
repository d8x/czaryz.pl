import * as THREE from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import type { Quality } from './quality';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';
import { wind } from './gfx';

// HDRI sky (Poly Haven kloofendal_48d_partly_cloudy_puresky, CC0), pre-rotated so its sun sits at azimuth 113 deg; see scripts/process-hdri.py.
const HDRI_BASE = `${import.meta.env.BASE_URL}hdri/`;
const BG_INTENSITY = 1.8, ENV_INTENSITY = 0.45, HEMI_WITH_ENV = 0.75;
const HDRI_HAZE = new THREE.Color(0.43, 0.46, 0.54);   // linear: horizon band of the decoded sky image, slightly lightened (distance haze)

export interface Env { sun: THREE.DirectionalLight; update(center: THREE.Vector3): void; ready: Promise<void> }

export function buildEnv(scene: THREE.Scene, minY: number, q: Quality, renderer?: THREE.WebGLRenderer): Env {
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
  const hemi = new THREE.HemisphereLight(0xd6e0ea, 0x8c8a5c, 1.9);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xffe0b0, 3.4);
  sun.castShadow = q.shadows;
  const R = q.shadowRange, SZ = q.shadowMapSize;
  sun.shadow.mapSize.set(SZ, SZ);
  const sc = sun.shadow.camera;
  sc.left = sc.bottom = -R; sc.right = sc.top = R; sc.near = 1; sc.far = 450;
  const texel = (2 * R) / SZ;                 // metres per shadow texel
  sun.shadow.bias = -0.0002;
  sun.shadow.normalBias = Math.max(0.03, texel * 1.1); // scales with the texel: no acne, little peter-panning
  sun.shadow.radius = Math.max(2, 0.25 / texel);     // ~25 cm soft penumbra at every quality (radius is in shadow texels)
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

  // HDRI: visible sky as scene.background (4k LDR on medium/high, 1k on low) + a tiny sun-less HDR through PMREM as scene.environment (PBR only).
  // Any failure keeps the procedural Sky above.
  const ready = (async () => {
    try {
      const hi = q.level !== 'low';
      const bg = await new THREE.TextureLoader().loadAsync(`${HDRI_BASE}${hi ? 'sky_4k' : 'sky_1k'}.jpg`);
      bg.mapping = THREE.EquirectangularReflectionMapping; bg.colorSpace = THREE.SRGBColorSpace;
      bg.minFilter = THREE.LinearMipmapLinearFilter; bg.generateMipmaps = true; bg.anisotropy = 4;
      let envTex: THREE.Texture | null = null;
      if (hi && renderer) {
        const hdr = await new HDRLoader().loadAsync(`${HDRI_BASE}env.hdr`);
        hdr.mapping = THREE.EquirectangularReflectionMapping;
        const pm = new THREE.PMREMGenerator(renderer);
        envTex = pm.fromEquirectangular(hdr).texture;
        hdr.dispose(); pm.dispose();
      }
      scene.background = bg; scene.backgroundIntensity = BG_INTENSITY;
      sky.visible = false;
      fogColor.copy(HDRI_HAZE).multiplyScalar(BG_INTENSITY);
      if (envTex) { scene.environment = envTex; scene.environmentIntensity = ENV_INTENSITY; hemi.intensity = HEMI_WITH_ENV; }
    } catch (e) {
      console.warn('HDRI sky unavailable, using the procedural sky', e);
    }
  })();

  const step = texel;
  return {
    sun, ready,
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
