// Quality presets shared by all render modules.
// Shared contract between the mobile/perf work (which owns detection and the UI)
// and the graphics work (which reads these fields). Add fields only; don't rename.

export type QualityLevel = 'low' | 'medium' | 'high';

export interface Quality {
  level: QualityLevel;
  mobile: boolean;            // touch device / small screen: touch controls, lighter UI
  pixelRatio: number;         // cap applied to devicePixelRatio
  antialias: boolean;         // MSAA on the default framebuffer (off when postfx does AA)
  shadows: boolean;
  shadowMapSize: number;      // 1024 | 2048 | 4096
  shadowRange: number;        // half-size in metres of the sun shadow camera around the player
  postfx: boolean;            // post-processing chain (AO, bloom, grading)
  ao: boolean;                // ambient occlusion pass (requires postfx)
  grass: boolean;             // instanced grass near the player
  grassRadius: number;        // metres
  treeDetail: 'low' | 'high'; // tree geometry / shading detail
  treeDrawDistance: number;   // metres; trees beyond are culled (fog hides them)
  fogDensity: number;         // FogExp2 density
  terrainTexture: 'low' | 'high'; // which orthophoto variant to load (meta.terrain.textures)
}

const PRESETS: Record<QualityLevel, Omit<Quality, 'level' | 'mobile'>> = {
  low: {
    pixelRatio: 1, antialias: true, shadows: true, shadowMapSize: 1024, shadowRange: 50,
    postfx: false, ao: false, grass: false, grassRadius: 0,
    treeDetail: 'low', treeDrawDistance: 350, fogDensity: 0.0032, terrainTexture: 'low',
  },
  medium: {
    pixelRatio: 1.25, antialias: true, shadows: true, shadowMapSize: 2048, shadowRange: 75,
    postfx: true, ao: false, grass: true, grassRadius: 25,
    treeDetail: 'high', treeDrawDistance: 700, fogDensity: 0.0022, terrainTexture: 'high',
  },
  high: {
    pixelRatio: 1.5, antialias: false, shadows: true, shadowMapSize: 4096, shadowRange: 100,
    postfx: true, ao: true, grass: true, grassRadius: 45,
    treeDetail: 'high', treeDrawDistance: 1200, fogDensity: 0.0016, terrainTexture: 'high',
  },
};

export function isMobileDevice(): boolean {
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  const touch = typeof navigator !== 'undefined' && (navigator.maxTouchPoints ?? 0) > 0;
  return coarse && touch;
}

export const STORAGE_KEY = 'spacer.q';
function storedLevel(): string | null {
  try { return localStorage.getItem(STORAGE_KEY); } catch { return null; }
}

/** URL param `q=low|medium|high` overrides, then the localStorage choice; otherwise mobile → low, desktop → medium. */
export function detectQuality(params: URLSearchParams): Quality {
  const mobile = params.get('mobile') === '1' || (params.get('mobile') !== '0' && isMobileDevice());
  const forced = params.get('q') ?? storedLevel();
  const level: QualityLevel =
    forced === 'low' || forced === 'medium' || forced === 'high' ? forced : mobile ? 'low' : 'medium';
  return { level, mobile, ...PRESETS[level] };
}

export function presetFor(level: QualityLevel, mobile: boolean): Quality {
  return { level, mobile, ...PRESETS[level] };
}
