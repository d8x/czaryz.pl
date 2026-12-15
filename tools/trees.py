"""Tree detection (nDSM = NMPT - NMT) and deciduous / conifer classification.

detect_trees(): local maxima of the lightly smoothed nDSM, greedy non-maximum suppression with a minimum separation that grows with the
tree height (variable window), a gap-filling pass so that continuous canopy is covered, a crown radius that never leaves gaps, and
kind = 0 (deciduous) / 1 (conifer) from the orto colour/texture, the crown shape in the nDSM and an OSM landuse=forest prior.
"""
import math
import numpy as np
from scipy import ndimage as ndi
from scipy.spatial import cKDTree

LUMW = np.array([0.299, 0.587, 0.114])


def sep_radius(h):
    """minimum distance (m) between a tree of height h and a lower tree next to it"""
    return np.clip(0.5 + 0.10 * np.asarray(h, float), 1.5, 3.0)


def _greedy(E, N, h, cell=4.0, R=None):
    """suppress candidates (already sorted by descending height): keep one if it is farther than R[j] from every kept taller tree j"""
    grid = {}; keep = []
    for i in range(len(h)):
        gi, gj = int(E[i] // cell), int(N[i] // cell); ok = True
        for di in (-1, 0, 1):
            for dj in (-1, 0, 1):
                for j in grid.get((gi + di, gj + dj), ()):
                    if (E[i] - E[j]) ** 2 + (N[i] - N[j]) ** 2 < R[j] ** 2: ok = False; break
                if not ok: break
            if not ok: break
        if ok: grid.setdefault((gi, gj), []).append(i); keep.append(i)
    return np.array(keep, int)


def detect_trees(ndsm, T, allowed, orto=None, orto_origin=None, forest=None, osm_trees=(), sigma=0.7, hmin=3.0, hmax=40.0, log=print):
    """ndsm: nDSM on the NMPT grid (transform T, 1 m); allowed: bool mask of cells where trees may stand (not on buildings/roads, inside the extent);
    orto: uint8 (H, W, 3) at 0.25 m with the NW corner at orto_origin = (E, N); forest: bool mask on the NMPT grid (landuse=forest) or None.
    Returns dict(E, N, h, r, kind, diag)."""
    sm = ndi.gaussian_filter(ndsm, sigma)
    mx = (sm == ndi.maximum_filter(sm, size=3)) & (sm >= hmin) & (sm < hmax) & allowed
    rr, cc = np.where(mx)
    h = ndi.maximum_filter(ndsm, size=3)[rr, cc]
    o = np.argsort(-h); rr, cc, h = rr[o], cc[o], h[o]
    E = T.c + (cc + 0.5) * T.a; N = T.f + (rr + 0.5) * T.e
    # OSM trees go first (they always stay)
    nosm = len(osm_trees)
    if nosm:
        oe = np.array([t[0] for t in osm_trees]); on = np.array([t[1] for t in osm_trees]); oh = np.array([t[2] for t in osm_trees])
        E = np.r_[oe, E]; N = np.r_[on, N]; h = np.r_[oh, h]
    raw = len(h)
    keep = _greedy(E, N, h, R=sep_radius(h))
    E, N, h = E[keep], N[keep], h[keep]
    n_main = len(h)
    # ---- gap filling: canopy pixels farther than GAP from every tree get one more tree at the local top of the uncovered patch
    GAP = 3.2
    for _ in range(4):
        pts = np.c_[(T.f - N) / -T.e - 0.5, (E - T.c) / T.a - 0.5]
        cov = np.ones(ndsm.shape, bool); cov[np.clip(np.round(pts[:, 0]).astype(int), 0, ndsm.shape[0] - 1), np.clip(np.round(pts[:, 1]).astype(int), 0, ndsm.shape[1] - 1)] = False
        dist = ndi.distance_transform_edt(cov)
        unc = (dist > GAP) & (sm >= 5.0) & (sm < hmax) & allowed
        unc = ndi.binary_opening(unc, iterations=1)
        lab, n = ndi.label(unc)
        if n == 0: break
        idx = np.arange(1, n + 1)
        pk = ndi.maximum_position(sm, lab, idx)
        pr = np.array([p[0] for p in pk]); pc = np.array([p[1] for p in pk])
        E = np.r_[E, T.c + (pc + 0.5) * T.a]; N = np.r_[N, T.f + (pr + 0.5) * T.e]
        h = np.r_[h, ndi.maximum_filter(ndsm, size=3)[pr, pc]]
    n_fill = len(h) - n_main
    # ---- crown radius: rays to 50 % of the peak height, then limited by the neighbours so crowns touch but do not swallow each other
    rr_ = (T.f - N) / -T.e - 0.5; cc_ = (E - T.c) / T.a - 0.5
    hit = np.full((len(h), 8), 8.0)
    for k in range(1, 9):
        for j in range(8):
            a = j * math.pi / 4
            v = ndi.map_coordinates(sm, [rr_ - k * math.sin(a), cc_ + k * math.cos(a)], order=1, mode='nearest')
            below = (v < 0.5 * h) | (v < 2.0)
            hit[:, j] = np.where(below & (hit[:, j] == 8.0), k - 0.5, hit[:, j])
    ray_r = hit.mean(1) + 0.3
    nn = cKDTree(np.c_[E, N]).query(np.c_[E, N], 2)[0][:, 1] if len(h) > 1 else np.full(len(h), 99.0)
    crown = np.clip(np.minimum(ray_r, 0.85 * nn), 1.2, 7.0)
    # ---- kind
    kind, diag = classify(sm, T, E, N, h, ray_r, crown, orto, orto_origin, forest, rr_, cc_)
    for i in range(nosm): kind[i] = 0
    diag.update(raw_maxima=raw, after_nms=n_main, gap_filled=n_fill)
    return dict(E=E, N=N, h=h, r=crown, kind=kind, ray_r=ray_r, nn=nn, diag=diag)


def features(sm, T, E, N, h, ray_r, crown, orto, orig, rr_, cc_):
    """per tree: [lum, R chroma, B chroma, texture, peakedness, h/ray_r]"""
    n = len(h); F = np.zeros((n, 6))
    # nDSM shape: peak minus the mean of a ring of radius 2 m (conifers fall off steeply, broadleaf crowns are flat-topped)
    ring = np.mean([ndi.map_coordinates(sm, [rr_ - 2.0 * math.sin(a), cc_ + 2.0 * math.cos(a)], order=1, mode='nearest') for a in np.arange(8) * math.pi / 4], 0)
    peak = ndi.map_coordinates(sm, [rr_, cc_], order=1, mode='nearest') - ring
    F[:, 4] = peak / np.maximum(h, 3.0); F[:, 5] = h / np.maximum(ray_r, 1.0)
    px = 0.25; Hh, Ww = orto.shape[:2]
    lumimg = (orto.astype('f4') @ LUMW.astype('f4'))
    for i in range(n):
        rho = min(max(0.55 * crown[i], 1.0), 2.5)
        c = (E[i] - orig[0]) / px; r = (orig[1] - N[i]) / px; R = int(rho / px)
        r0, r1, c0, c1 = int(r) - R, int(r) + R + 1, int(c) - R, int(c) + R + 1
        if r0 < 0 or c0 < 0 or r1 > Hh or c1 > Ww: F[i, :4] = np.nan; continue
        yy, xx = np.mgrid[r0:r1, c0:c1]; m = (yy - r) ** 2 + (xx - c) ** 2 <= R * R
        pix = orto[r0:r1, c0:c1][m].astype('f4'); l = lumimg[r0:r1, c0:c1][m]
        lit = l >= np.percentile(l, 50); pix, l = pix[lit], l[lit]          # sunlit half of the crown only (cast shadow would bias colour)
        s = pix.sum(1, keepdims=True) + 1e-6; ch = (pix / s).mean(0)
        F[i, 0] = l.mean(); F[i, 1] = ch[0]; F[i, 2] = ch[2]
        # crisp star shape = strong local contrast at the 0.5 m scale inside the crown
        F[i, 3] = l.std() / (l.mean() + 1e-6)
    return F


def classify(sm, T, E, N, h, ray_r, crown, orto, orig, forest, rr_, cc_):
    """Heuristic score (no ground truth exists here, so fixed weights instead of a trained model):
    conifer <- peaked nDSM crown (peak minus ring, relative to height), high height / crown radius, crisp texture at 0.25 m,
    bluer + darker (relative to the trees within 25 m) sunlit crown colour; plus a prior for landuse=forest (state pine forests, there is no
    leaf_type tag in the data). The score is averaged with the neighbours within 20 m (stands are homogeneous). Returns kind, diagnostics."""
    n = len(h)
    if orto is None: return np.zeros(n, int), {}
    F = features(sm, T, E, N, h, ray_r, crown, orto, orig, rr_, cc_)
    X = F.copy(); X[np.isnan(F).any(1)] = np.nanmedian(F, 0)
    P2 = np.c_[E, N]; tree = cKDTree(P2)
    nb = tree.query_ball_point(P2, 25.0)
    rel = np.array([X[i, 0] / (np.median(X[nb[i], 0]) + 1e-6) for i in range(n)])
    z = lambda v: (v - np.median(v)) / (1.4826 * np.median(np.abs(v - np.median(v))) + 1e-9)
    zc = lambda v: np.clip(z(v), -3, 3)
    score = 1.0 * zc(X[:, 4]) + 0.8 * zc(X[:, 5]) + 0.5 * zc(X[:, 3]) + 0.6 * zc(X[:, 2] - X[:, 1]) - 0.4 * zc(rel)
    score /= 3.3
    prior = np.zeros(n)
    if forest is not None:
        fr = np.clip(np.round(rr_).astype(int), 0, forest.shape[0] - 1); fc = np.clip(np.round(cc_).astype(int), 0, forest.shape[1] - 1)
        prior = np.where(forest[fr, fc], 1.0, 0.0)
    sm_score = np.array([np.average(score[nb2], weights=1.0 / (1.0 + np.hypot(*(P2[nb2] - P2[i]).T) / 5.0)) for i, nb2 in enumerate(tree.query_ball_point(P2, 20.0))])
    final = 0.5 * score + 0.5 * sm_score + 0.45 * prior - 0.15
    kind = (final > 0).astype(int)
    return kind, dict(F=F, in_forest=int(prior.sum()), conifer_in_forest=int(((kind == 1) & (prior > 0)).sum()), conifer_outside=int(((kind == 1) & (prior == 0)).sum()),
                      outside=int((prior == 0).sum()))
