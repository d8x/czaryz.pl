import * as THREE from 'three';
import { loadAssets } from './assets';
import { Heightmap, buildTerrain } from './terrain';
import { buildBuildings } from './buildings';
import { buildRoads } from './roads';
import { buildTrees } from './trees';
import { buildFences } from './fences';
import { buildProps } from './props';
import { Collision } from './collision';
import { buildEnv } from './env';
import { Player } from './player';
import { Minimap } from './minimap';
import { detectQuality } from './quality';
import { TouchControls } from './touch';
import { FpsWatch, applyBodyClasses, setupContextLoss, setupQualityControl, setupRotateHint, tryFullscreen } from './ui';
import { createGfx } from './graphics';
import { loadMaterials } from './materials';

const q = new URLSearchParams(location.search);
const assetsDir = /^[\w.-]+$/.test(q.get('assets') ?? '') ? q.get('assets')! : 'assets';
const quality = detectQuality(q);
const autostart = q.get('autostart') === '1';
const num = (k: string) => (q.has(k) && Number.isFinite(Number(q.get(k))) ? Number(q.get(k)) : undefined);

const $ = (id: string) => document.getElementById(id)!;
const canvas = $('view') as HTMLCanvasElement;
applyBodyClasses(quality);
setupQualityControl(quality.level);
const startEl = $('start'), pauseEl = $('pause'), btn = $('startbtn') as HTMLButtonElement;

function setProgress(f: number, label: string) {
  $('barfill').style.width = Math.round(f * 100) + '%';
  $('loadtxt').textContent = `Wczytywanie: ${label} (${Math.round(f * 100)}%)`;
}

async function main() {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: quality.antialias, powerPreference: 'high-performance' });
  setupContextLoss(canvas);
  renderer.setPixelRatio(Math.min(devicePixelRatio, quality.pixelRatio));
  renderer.setSize(innerWidth, innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.55;
  renderer.shadowMap.enabled = quality.shadows && q.get('shadows') !== '0';
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.info.autoReset = false; // postfx renders several passes per frame; reset once per frame so the F3 stats are the real totals

  let pAssets = 0, pTex = 0;
  const mix = (label: string) => setProgress(pAssets * 0.8 + pTex * 0.2, label);
  const [assets] = await Promise.all([
    loadAssets(assetsDir, (f, l) => { pAssets = f; mix(l); }, { terrainTexture: quality.terrainTexture }),
    loadMaterials(quality, (f, l) => { pTex = f; mix(l); }, renderer), // photo PBR textures (never rejects)
  ]);
  const { meta } = assets;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, 0.1, 3000);
  scene.add(camera);

  const hm = new Heightmap(assets);
  let minY = Infinity;
  for (let i = 0; i < assets.heights.length; i++) if (assets.heights[i] < minY) minY = assets.heights[i];
  const env = buildEnv(scene, minY, quality, renderer);
  const terrain = buildTerrain(assets, renderer, quality);
  scene.add(terrain);
  scene.add(buildRoads(assets.roads, hm, quality));
  const b = await buildBuildings(assets.glb, assets.buildings, quality, hm, assets.roads);
  scene.add(b.group);
  const fencesGroup = buildFences(assets.fences, hm, quality);
  if (fencesGroup) scene.add(fencesGroup);
  if (assets.props) scene.add(buildProps(assets.props, hm, quality));
  scene.add(buildTrees(assets.trees, meta, quality));
  await terrain.userData.ready;
  await env.ready;

  const g = { scene, camera, renderer, quality } as Record<string, unknown>;
  (window as unknown as Record<string, unknown>).__g = g;
  const collision = new Collision(assets.buildings);
  const player = new Player(camera, hm, collision, meta.bounds);
  player.place(num('x') ?? meta.spawn.x, num('z') ?? meta.spawn.z, num('yaw') ?? meta.spawn.yaw, num('pitch') ?? 0);
  if (q.get('fast') === '1') player.fast = true;
  g.player = player;
  const minimap = new Minimap(assets);
  const touch = quality.mobile ? new TouchControls(player) : null;
  const showRotateHint = setupRotateHint();
  const fpsWatch = new FpsWatch(quality);
  let touchActive = false; // mobile: walking (no pointer lock involved)
  const gfx = createGfx(scene, renderer, camera, assets, quality);

  const stats = $('stats');
  let statsOn = q.get('stats') === '1';
  stats.style.display = statsOn ? 'block' : 'none';

  addEventListener('resize', () => {
    renderer.setSize(innerWidth, innerHeight, false);
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
  });

  let running = false;
  const enter = () => {
    running = true;
    startEl.classList.add('hidden'); pauseEl.classList.add('hidden');
    $('cross').style.display = quality.mobile ? 'none' : 'block';
    minimap.show(true);
    document.body.dataset.walking = '1';
    if (quality.mobile) { touchActive = true; touch!.setEnabled(true); showRotateHint(); }
  };
  const requestLock = () => { canvas.requestPointerLock()?.catch?.(() => {}); };
  if (quality.mobile) {
    // touch: no pointer lock; start/resume directly
    btn.onclick = () => { tryFullscreen(); enter(); };
    $('resumebtn').onclick = enter;
    $('tpause').onclick = () => {
      touchActive = false; touch!.setEnabled(false);
      minimap.toggleBig(false); pauseEl.classList.remove('hidden');
    };
    $('tmap').onclick = () => minimap.toggleBig();
    $('trun').onclick = () => { player.touchRun = !player.touchRun; $('trun').classList.toggle('on', player.touchRun); };
  } else {
    btn.onclick = requestLock;
    pauseEl.onclick = requestLock;
  }
  document.addEventListener('pointerlockchange', () => {
    if (document.pointerLockElement === canvas) enter();
    else if (running) { pauseEl.classList.remove('hidden'); $('cross').style.display = 'none'; }
  });
  document.addEventListener('mousemove', (e) => { if (document.pointerLockElement === canvas) player.look(e.movementX, e.movementY); });
  addEventListener('keydown', (e) => {
    if (e.code === 'KeyM' && running) minimap.toggleBig();
    if (e.code === 'F3') { e.preventDefault(); statsOn = !statsOn; stats.style.display = statsOn ? 'block' : 'none'; }
  });

  setProgress(1, 'Gotowe');
  $('loadtxt').textContent = 'Gotowe';
  if (quality.mobile) btn.textContent = 'Dotknij, aby rozpocząć';
  btn.style.display = 'inline-block';

  let frames = 0, tAcc = 0, fps = 0, last = performance.now();
  const loop = () => {
    const now = performance.now();
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    renderer.info.reset();
    const locked = document.pointerLockElement === canvas;
    player.update(dt, quality.mobile ? touchActive : locked || autostart);
    if (running && (quality.mobile ? touchActive : locked || autostart)) fpsWatch.tick();
    env.update(camera.position);
    gfx.update(dt, camera.position);
    gfx.render();
    minimap.update(dt, player.pos.x, player.pos.z, player.yaw);
    frames++; tAcc += dt;
    if (tAcc >= 0.5) {
      fps = frames / tAcc; frames = 0; tAcc = 0; g.fps = fps;
      if (statsOn) {
        const i = renderer.info.render;
        stats.textContent = `${fps.toFixed(0)} FPS ${quality.level}\ncalls ${i.calls}  tris ${(i.triangles / 1000).toFixed(0)}k\n` +
          `x ${player.pos.x.toFixed(0)} z ${player.pos.z.toFixed(0)}  ${player.speed.toFixed(1)} m/s${player.fast ? ' FAST' : ''}`;
      }
    }
    requestAnimationFrame(loop);
  };
  loop();

  if (autostart) {
    enter();
    if (q.get('big') === '1') minimap.toggleBig(true);
  }
  document.body.dataset.ready = '1';
}

main().catch((e) => {
  console.error(e);
  $('loadtxt').textContent = 'Błąd wczytywania: ' + (e instanceof Error ? e.message : String(e));
  document.body.dataset.error = String(e);
});
