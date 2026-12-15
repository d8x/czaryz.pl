import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import type { Quality } from './quality';

export interface PostFx { render(): void }

// Colour grade in linear HDR, before tone mapping: warm highlights, cool shadows, a touch of saturation, small vignette.
const GradeShader = {
  uniforms: { tDiffuse: { value: null as THREE.Texture | null }, uAspect: { value: 1.7 } },
  vertexShader: /* glsl */`varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse; uniform float uAspect; varying vec2 vUv;
    void main(){
      vec4 t = texture2D(tDiffuse, vUv);
      vec3 c = t.rgb;
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      vec3 cool = vec3(0.93, 0.99, 1.09), warm = vec3(1.07, 1.01, 0.91);
      c *= mix(cool, warm, smoothstep(0.04, 0.9, l));
      c = mix(vec3(l), c, 1.07);
      c = mix(c, c * c * 0.9 + c * 0.1, 0.12);                       // gentle contrast
      vec2 d = (vUv - 0.5) * vec2(uAspect * 0.62, 1.0);
      float v = 1.0 - smoothstep(0.38, 0.95, length(d));
      c *= mix(0.80, 1.0, v);
      gl_FragColor = vec4(c, t.a);
    }`,
};

export function createPostFx(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, q: Quality): PostFx {
  if (!q.postfx) return { render: () => renderer.render(scene, camera) };

  const pr = renderer.getPixelRatio();
  const size = renderer.getSize(new THREE.Vector2());
  const rt = new THREE.WebGLRenderTarget(size.x * pr, size.y * pr, {
    type: THREE.HalfFloatType, samples: q.antialias ? 4 : 0,
  });
  const composer = new EffectComposer(renderer, rt);
  composer.addPass(new RenderPass(scene, camera));

  const dbg = new URLSearchParams(location.search).get('fx') ?? '';   // dev: fx=noao,nobloom,nograde
  let gtao: GTAOPass | null = null;
  if (q.ao && !dbg.includes('noao')) {
    gtao = new GTAOPass(scene, camera, size.x * pr, size.y * pr);
    gtao.updateGtaoMaterial({ radius: 1.1, distanceExponent: 1.4, thickness: 1.2, scale: 1.0, samples: 12, distanceFallOff: 1.0 });
    gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 5, rings: 2, samples: 12 });
    gtao.blendIntensity = 0.9;
    // sky dome, clouds, far ground and grass don't contribute to the AO G-buffer
    const origRender = gtao.render.bind(gtao);
    gtao.render = (...args: Parameters<GTAOPass['render']>) => {
      const hidden: THREE.Object3D[] = [];
      scene.traverse((o) => { if (o.userData.noAO && o.visible) { o.visible = false; hidden.push(o); } });
      origRender(...args);
      for (const o of hidden) o.visible = true;
    };
    composer.addPass(gtao);
  }

  if (!dbg.includes('nobloom')) composer.addPass(new UnrealBloomPass(new THREE.Vector2(size.x * pr * 0.5, size.y * pr * 0.5), 0.2, 0.5, 2.6));
  const grade = new ShaderPass(GradeShader);
  if (!dbg.includes('nograde')) composer.addPass(grade);
  composer.addPass(new OutputPass());
  if (!q.antialias) composer.addPass(new SMAAPass());

  let w = size.x, h = size.y;
  const v2 = new THREE.Vector2();
  return {
    render() {
      renderer.getSize(v2);
      if (v2.x !== w || v2.y !== h) {
        w = v2.x; h = v2.y;
        composer.setPixelRatio(renderer.getPixelRatio());
        composer.setSize(w, h);
      }
      grade.uniforms.uAspect.value = w / h;
      composer.render();
    },
  };
}
