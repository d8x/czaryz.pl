"""Lighten the shadows baked into the 2024 orthophoto (they double up with the game's real-time shadows).

Pipeline (all heavy lifting on the 1 m grid, the result is applied to the 0.25 m image as a smooth per-channel gain):
  1. sun direction fitted from the data (fit_sun): cast-shadow mask from the NMPT (ray march) vs. dark orto pixels;
  2. cast-shadow mask for the fitted sun, softened;
  3. per pixel gain = (lit colour statistics) / (shadowed colour statistics) of the same ground type
     (soft k-means classes on chromaticity) inside a gaussian window of ~15 m; only where the orto really is darker
     than the lit reference (so a slightly misplaced mask does not create halos); never on roofs / canopies.
CLI:  uv run python tools/deshadow.py fit      -> data/work/sun.json
"""
import json, math, sys
from pathlib import Path
import numpy as np
from scipy import ndimage as ndi

sys.path.insert(0, str(Path(__file__).parent))
from common import WORK, RAW

LUMW = np.array([0.299, 0.587, 0.114], 'f4')


def shadow_mask(S, az, el, maxd=50, tol=0.3):
    """S: surface height (m) on a regular grid, row 0 = north, 1 m cells. az: sun azimuth (deg clockwise from north), el: elevation.
    True where the surface is in cast shadow."""
    H, W = S.shape
    dE, dN = math.sin(math.radians(az)), math.cos(math.radians(az)); t = math.tan(math.radians(el))
    r, c = np.mgrid[0:H, 0:W].astype('f4')
    sh = np.zeros((H, W), bool)
    for d in np.arange(1, maxd, 1.0):
        v = ndi.map_coordinates(S, [r - d * dN, c + d * dE], order=1, mode='nearest')
        sh |= (v - d * t > S + tol)
    return sh


def fit_sun(S, lum, ndsm, azs=range(92, 140, 4), els=range(32, 66, 4)):
    """grid search (then local refinement) of the sun azimuth/elevation: maximise  P(dark | cast shadow) - P(dark | lit)
    over bare-ground pixels (ndsm < 0.5). `dark` = luminance < 70 % of the local (41 m) mean."""
    loc = ndi.uniform_filter(lum, 41); dark = lum < loc * 0.7; gr = ndsm < 0.5
    def score(az, el):
        sh = shadow_mask(S, az, el); m = gr
        return float(dark[m & sh].mean() - dark[m & ~sh].mean()), float(sh[m].mean())
    res = {(az, el): score(az, el) for az in azs for el in els}
    (az, el), (sc, fr) = max(res.items(), key=lambda kv: kv[1][0])
    for da, de in ((2, 2), (1, 1)):                       # refinement
        cand = {(az + i * da, el + j * de): None for i in (-1, 0, 1) for j in (-1, 0, 1)}
        for k in cand: cand[k] = score(*k)
        (az, el), (sc, fr) = max(cand.items(), key=lambda kv: kv[1][0])
    return dict(az=az, el=el, score=sc, shadow_fraction_ground=fr, grid={f'{a}/{e}': round(v[0], 3) for (a, e), v in res.items()})


def _nconv(val, w, sigma):
    """normalised gaussian convolution: sum(w*val)/sum(w), plus the weight mass"""
    num = ndi.gaussian_filter(val * w, sigma, mode='nearest'); den = ndi.gaussian_filter(w, sigma, mode='nearest')
    return num / np.maximum(den, 1e-6), den


def deshadow(orto, S1, G1, az, el, nofix_mask=None, strength=0.85, sigma=6.0, k=4, debug=None):
    """orto: (H*4, W*4, 3) uint8 at 0.25 m; S1/G1: surface / terrain height on the matching 1 m grid (H, W).
    nofix_mask: optional bool (H*4, W*4) = pixels that must stay untouched (roofs). Returns uint8 image of the same shape."""
    H, W = S1.shape; assert orto.shape[0] == H * 4 and orto.shape[1] == W * 4
    ndsm = S1 - G1
    img1 = orto.reshape(H, 4, W, 4, 3).astype('f4').mean((1, 3))                     # 1 m mean colour
    lum = img1 @ LUMW
    sh = shadow_mask(S1, az, el)
    ground = ndsm < 0.8
    # --- soft masks
    core = ndi.binary_erosion(sh, iterations=1) & ground                              # interior of cast shadow
    near = ndi.binary_dilation(sh, iterations=3)
    lit = ~near & ground
    pen = np.clip(ndi.gaussian_filter(ndi.binary_dilation(sh, iterations=1).astype('f4'), 0.8), 0, 1)   # soft, slightly widened mask (only used to classify)
    gate = np.clip((1.6 - ndsm) / 0.8, 0, 1)                                          # ground only (no roofs / canopies)
    # --- ground types: k-means on the chromaticity of lit pixels
    # shadows are bluer, so classify shadowed pixels only after a global per-channel lift (lit mean / shadow mean of bare ground)
    logimg = np.log(np.maximum(img1, 4.0))
    g0 = np.array([(logimg[..., c] * lit).sum() / lit.sum() - (logimg[..., c] * core).sum() / max(core.sum(), 1) for c in range(3)]).clip(0, 1.2)
    cimg = np.exp(logimg + g0 * (pen * gate)[..., None])
    rgb = np.maximum(cimg, 8.0); s = rgb.sum(2, keepdims=True); chrom = (rgb / s)[..., :2].reshape(-1, 2)
    rng = np.random.default_rng(1); sel = np.flatnonzero((lit & (lum > 40)).ravel()); sel = rng.choice(sel, min(len(sel), 60000), replace=False)
    cen = chrom[sel[rng.choice(len(sel), k, replace=False)]].copy()
    for _ in range(25):
        d = ((chrom[sel][:, None] - cen[None]) ** 2).sum(2); lab = d.argmin(1)
        for j in range(k):
            if (lab == j).any(): cen[j] = chrom[sel][lab == j].mean(0)
    d2 = ((chrom[:, None] - cen[None]) ** 2).sum(2)                                   # (HW, k) squared distance
    tau = 2.0 * np.median(np.sort(d2[sel], 1)[:, 0]) + 1e-9
    P = np.exp(-(d2 - d2.min(1, keepdims=True)) / tau); P /= P.sum(1, keepdims=True); P = P.reshape(H, W, k)
    # soften class posteriors spatially (kills pixel noise)
    P = np.stack([ndi.gaussian_filter(P[..., j], 1.0) for j in range(k)], -1); P /= P.sum(-1, keepdims=True)
    # --- per class lit / shadow log means in the window, with global fallback
    logg = np.zeros((H, W, k, 3), 'f4'); lit_ref = np.zeros((H, W), 'f4')
    for j in range(k):
        wl = (lit * P[..., j]).astype('f4'); ws = (core * P[..., j]).astype('f4')
        for c in range(3):
            gl = (logimg[..., c] * wl).sum() / max(wl.sum(), 1e-6); gs = (logimg[..., c] * ws).sum() / max(ws.sum(), 1e-6)
            lm, dl = _nconv(logimg[..., c], wl, sigma); sm, ds = _nconv(logimg[..., c], ws, sigma)
            ok = (dl > 0.5) & (ds > 0.15)
            lm = np.where(dl > 0.5, lm, gl)
            logg[..., j, c] = np.clip(np.where(ok, lm - sm, gl - gs), 0.0, math.log(2.2))
            lit_ref += P[..., j] * LUMW[c] * lm                                      # lit luminance reference (log domain)
    G = np.einsum('hwk,hwkc->hwc', P, logg)                                           # blended log-gain per channel (core of a shadow)
    D = np.maximum(G @ LUMW, 0.05)                                                    # expected log-luminance drop in the core
    loglum = np.log(np.maximum(ndi.gaussian_filter(lum, 0.7), 4.0))
    depth = np.clip((lit_ref - loglum) / D, 0, 1)                                    # observed shadow depth 0 (lit) .. 1 (core)
    allow = np.clip(ndi.gaussian_filter(ndi.binary_dilation(sh, iterations=3).astype('f4'), 1.0), 0, 1)   # geometric permission (soft, widened)
    w = allow * gate * depth * strength
    logG = G * w[..., None]
    if debug is not None: debug.update(shadow=sh, w=w, logG=logG, P=P, depth=depth)
    up = np.stack([ndi.zoom(logG[..., c], 4, order=1, mode='nearest', grid_mode=True) for c in range(3)], -1)
    if nofix_mask is not None: up *= ~ndi.binary_dilation(nofix_mask, iterations=2)[..., None]
    out = np.clip(orto.astype('f4') * np.exp(up), 0, 255)
    return out.astype('u1')


def load_1m():
    """NMPT / NMT / orto on the common 1 m grid of the terrain extent (row 0 = north), plus the full 0.25 m orto window.
    Returns S1, G1, orto (H*4, W*4, 3 uint8), (E0, N1)."""
    import rasterio
    from rasterio.windows import Window
    bbox = json.load(open(WORK / 'bbox.json'))['bbox_2180']
    cols = int(round((bbox['maxx'] - bbox['minx']) / 2.0)) + 1; rows = int(math.ceil((bbox['maxy'] - bbox['miny']) / 2.0)) + 1
    E0, N1 = bbox['minx'], bbox['maxy']; W = (cols - 1) * 2; H = (rows - 1) * 2
    def rd(f):
        with rasterio.open(RAW / f) as r: return r.read(1).astype('f4'), r.transform, r.nodata
    nmpt, T, nd = rd('nmpt_2023.asc'); nmt, _, _ = rd('nmt_2023.asc')
    nmpt = np.where(nmpt == nd, np.nan, nmpt); nmpt = np.where(np.isnan(nmpt), np.nanmedian(nmpt), nmpt)
    bad = nmt == nd; nmt = nmt[tuple(ndi.distance_transform_edt(bad, return_distances=False, return_indices=True))]
    r, c = np.mgrid[0:H, 0:W]; E = E0 + c + 0.5; N = N1 - r - 0.5
    samp = lambda a: ndi.map_coordinates(a, [(N - T.f) / T.e - 0.5, (E - T.c) / T.a - 0.5], order=1, mode='nearest').astype('f4')
    with rasterio.open(RAW / 'orto_2024_rgb.tif') as o:
        ot = o.transform; assert abs(ot.a - 0.25) < 1e-9
        orto = np.moveaxis(o.read(window=Window(int(round((E0 - ot.c) / ot.a)), int(round((ot.f - N1) / -ot.e)), W * 4, H * 4))[:3], 0, -1)
    return samp(nmpt), samp(nmt), np.ascontiguousarray(orto), (E0, N1)


if __name__ == '__main__':
    if sys.argv[1:] == ['fit']:
        S, G, O, _ = load_1m(); lum = O.reshape(S.shape[0], 4, S.shape[1], 4, 3).astype('f4').mean((1, 3)) @ LUMW
        res = fit_sun(S, lum, S - G)
        print({k: v for k, v in res.items() if k != 'grid'})
        json.dump(res, open(WORK / 'sun.json', 'w'), indent=1)
