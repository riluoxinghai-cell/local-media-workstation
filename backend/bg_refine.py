"""Unified optional Random-Forest refinement for pink, blue, light-gray, and dark-gray backgrounds."""
import hashlib
import json
from io import BytesIO
from pathlib import Path
from zipfile import BadZipFile
from zlib import error as ZlibError

from contextlib import contextmanager
from contextvars import ContextVar

import cv2
import numpy as np

FOLDER = Path(__file__).resolve().parents[1] / 'models/crop/SAM3_外置精修权重'
MANIFEST = FOLDER / 'manifest.json'
BG_NAMES = {
    'pink': '粉底',
    'blue': '蓝底',
    'light_gray': '浅灰底',
    'dark_gray': '暗灰底',
}
FEATURE_COUNT = 28

_cache = {}


def _bg_planes(rgb):
    a = rgb.astype(np.float32)
    r, g, b = a.transpose(2, 0, 1)
    med = np.median(a[::5, ::5], axis=(0, 1))
    R, G, B = float(med[0]), float(med[1]), float(med[2])
    s = np.maximum(1.0, r + g + b)
    ref_s = max(1.0, R + G + B)
    chr_dist = (
        np.abs(r / s - R / ref_s)
        + np.abs(g / s - G / ref_s)
        + np.abs(b / s - B / ref_s)
    ) * 255.0
    return r, g, b, R, G, B, chr_dist


def _primary_plane(r, g, b, R, G, B, chr_dist, bg):
    if bg == 'pink':
        return g - r * (G / max(R, 1.0)), b - r * (B / max(R, 1.0))
    if bg == 'blue':
        return r - b * (R / max(B, 1.0)), g - b * (G / max(B, 1.0))
    if bg == 'light_gray':
        return np.abs(g - G) + 1.4 * chr_dist, r - b
    # dark_gray: both bright white roots and dark brown seeds pop above neutral gray
    return np.abs(g - G) + 1.8 * np.maximum(0.0, np.maximum(r - b, g - b)), r - b


def _thin_line_response(plane, distance, dark=False):
    pad = np.pad(plane, distance, mode='reflect')
    h, w = plane.shape
    responses = []
    for dx, dy in ((distance, 0), (0, distance), (distance, distance), (distance, -distance)):
        x, y = distance + dx, distance + dy
        pa = pad[y:y + h, x:x + w]
        x, y = distance - dx, distance - dy
        pb = pad[y:y + h, x:x + w]
        responses.append(np.minimum(pa - plane, pb - plane) if dark else np.minimum(plane - pa, plane - pb))
    return np.maximum.reduce(responses)


def features(rgb, domain, bg, level=3):
    r, g, b, R, G, B, chr_dist = _bg_planes(rgb)
    d, ratio2 = _primary_plane(r, g, b, R, G, B, chr_dist, bg)
    planes = [r, g, b, g - r, b - r, g - b, d, ratio2, chr_dist, g - G]
    if level >= 2:
        for c in (d, g):
            for n in (3, 9, 25):
                planes.append(c - cv2.blur(c, (n, n)))
        for n in (3, 7):
            k = np.ones((n, n), np.uint8)
            planes.extend([cv2.dilate(d, k), cv2.erode(d, k)])
        k3 = np.ones((3, 3), np.uint8)
        planes.extend([cv2.dilate(g, k3), cv2.erode(g, k3)])
    if level >= 3:
        for n in (5, 11):
            k = np.eye(n, dtype=np.uint8)
            lines = [k, k[::-1].copy(), np.ones((1, n), np.uint8), np.ones((n, 1), np.uint8)]
            planes.append(np.maximum.reduce([cv2.morphologyEx(d, cv2.MORPH_OPEN, t) for t in lines]))
            planes.append(np.maximum.reduce([cv2.filter2D(d, -1, t.astype(np.float32) / n) for t in lines]))
        gs = cv2.GaussianBlur(g, (3, 3), 0.8)
        planes.append(_thin_line_response(gs, 5, dark=True))
        planes.append(_thin_line_response(gs, 5, dark=False))
    return np.column_stack([x[domain] for x in planes]).astype(np.float32)


class Forest:
    """Packed OpenCV RTrees evaluator in pure NumPy."""

    def __init__(self, source, expected_bg=None):
        with np.load(source, allow_pickle=False) as f:
            nodes = f['nodes']
            roots = f['roots']
            self.level = int(f['level'].item())
            self.dark_matte = bool(f['dark_matte'].item()) if 'dark_matte' in f.files else False
            self.seed_threshold = float(f['seed_threshold'].item()) if 'seed_threshold' in f.files else None
            if self.seed_threshold is not None and not .42 <= self.seed_threshold <= .9:
                raise ValueError('invalid seed threshold')
            self.bg = str(f['bg'].item()) if 'bg' in f.files else None
            self.pink_edge = None
            self.blue_shadow = None
            self.blue_mesh = None
            if 'blue_mesh_v1' in f.files:
                from backend.blue_mesh import FEATURES
                mesh = f['blue_mesh_v1']
                if (self.bg != 'blue' or mesh.shape != (FEATURES,) or mesh.dtype.kind != 'f'
                        or not np.isfinite(mesh).all() or 'blue_shadow_v1' in f.files):
                    raise ValueError('invalid blue mesh calibration')
                self.blue_mesh = mesh
            if 'blue_shadow_v1' in f.files:
                shadow = f['blue_shadow_v1']
                if (self.bg != 'blue' or shadow.shape != (16,) or shadow.dtype.kind != 'f'
                        or not np.isfinite(shadow).all()):
                    raise ValueError('invalid blue shadow calibration')
                self.blue_shadow = shadow
            keys = [k for k in ('pink_edge_v1', 'pink_edge_v2') if k in f.files]
            if len(keys) > 1:
                raise ValueError('conflicting edge calibrations')
            self.edge_v2 = 'pink_edge_v2' in keys
            if keys:
                edge = f[keys[0]]
                if (self.bg != 'pink' or edge.shape != (16,) or edge.dtype.kind != 'f'
                        or not np.isfinite(edge).all()):
                    raise ValueError('invalid pink edge calibration')
                self.pink_edge = edge
            self.feature_count = int(f['feature_count'].item()) if 'feature_count' in f.files else FEATURE_COUNT
        if expected_bg is not None and self.bg is not None and self.bg != expected_bg:
            raise ValueError('background mismatch')
        if (
            self.level not in (1, 2, 3)
            or self.feature_count != FEATURE_COUNT
            or roots.ndim != 1
            or roots.size == 0
            or nodes.ndim != 2
            or nodes.shape[1] != 5
            or not np.isfinite(nodes).all()
        ):
            raise ValueError('invalid packed forest')
        self.var, _, self.left, self.right, self.cls = nodes.astype(np.int32).T
        self.threshold = nodes[:, 1].astype(np.float32)
        self.roots = roots.astype(np.int32)
        n_nodes = len(nodes)
        if (
            np.any(self.var < 0)
            or np.any(self.var >= self.feature_count)
            or any(np.any((ix < 0) | (ix >= n_nodes)) for ix in (self.left, self.right, self.roots))
        ):
            raise ValueError('bad tree index')

    def getVotes(self, x, flags=0):
        out = np.zeros((len(x) + 1, 2), np.int32)
        n_trees = len(self.roots)
        for start in range(0, len(x), 4096):
            batch = x[start:start + 4096]
            ix = np.broadcast_to(self.roots, (len(batch), n_trees))
            row = np.arange(len(batch))[:, None]
            for _ in range(14):
                le = batch[row, self.var[ix]] <= self.threshold[ix]
                ix = np.where(le, self.left[ix], self.right[ix])
            cls = self.cls[ix]
            if not np.isin(cls, [0, 1]).all():
                raise ValueError('invalid leaf class')
            out[start + 1:start + 1 + len(batch), 1] = cls.sum(axis=1)
        out[:, 0] = n_trees - out[:, 1]
        return out


def predict(rgb, prior, forest, bg, prob_thresh=0.5, weak_thresh=0.3):
    if not prior.any():
        return prior.copy()
    if bg == 'dark_gray':
        prob_thresh = 0.42
        weak_thresh = 0.24
    elif bg == 'light_gray':
        prob_thresh = 0.40
        weak_thresh = 0.20
    pad = 141 if bg == 'dark_gray' else 91
    domain = cv2.dilate(prior.astype('uint8'), np.ones((pad, pad), np.uint8)) > 0
    if not domain.any():
        return prior.copy()
    level = getattr(forest, 'level', 3)
    x = features(rgb, domain, bg, level)
    votes = forest.getVotes(x, 0)[1:].astype(np.float32)
    prob = np.zeros(prior.shape, np.float32)
    prob[domain] = votes[:, 1] / np.maximum(votes.sum(axis=1), 1.0)
    pred = prob >= prob_thresh
    if level >= 3:
        near = cv2.dilate(pred.astype('uint8'), np.ones((5, 5), np.uint8)) > 0
        pred |= (prob >= weak_thresh) & near & prior
        if bg == 'dark_gray':
            # Protect 1-2px pale-green anti-aliased stem edges from erosion without admitting neutral gray shadow.
            a = rgb.astype(np.int16)
            green_edge = (a[:, :, 1] > a[:, :, 2] + 4) & (a[:, :, 1] >= a[:, :, 0] - 8)
            near3 = cv2.dilate(pred.astype('uint8'), np.ones((5, 5), np.uint8)) > 0
            pred |= near3 & prior & green_edge
        elif bg == 'light_gray':
            # Preserve faint bright/warm translucent root tips (e.g. brighter than paper) along prior strands.
            r, g, b, R, G, B, _ = _bg_planes(rgb)
            bright_tip = (r > R + 10.0) | (g > G + 8.0)
            for _ in range(3):
                near7 = cv2.dilate(pred.astype('uint8'), np.ones((7, 7), np.uint8)) > 0
                grow = near7 & prior & bright_tip & (prob >= 0.14)
                if not (grow & ~pred).any():
                    break
                pred |= grow
    # Calibrate broad seed tissue separately. Keep the thin-root decision above.
    seed_threshold = getattr(forest, 'seed_threshold', None)
    if bg == 'dark_gray' and seed_threshold is not None:
        radius = cv2.distanceTransform(prior.astype(np.uint8), cv2.DIST_L2, 5)
        body = cv2.dilate(radius, np.ones((13, 13), np.uint8)) > 5
        confidence = cv2.GaussianBlur(prob, (5, 5), .95)
        pred[body] = confidence[body] > seed_threshold
    n, labels, stats, _ = cv2.connectedComponentsWithStats(
        cv2.dilate(pred.astype('uint8'), np.ones((5, 5), np.uint8))
    )
    anchor = np.bincount(labels[prior], minlength=n)
    if bg == 'dark_gray':
        # Never admit unanchored penumbra/shadow halo arcs on dark gray paper.
        keep = (anchor >= 20) & (stats[:, 4] >= 45)
    else:
        strong = np.bincount(labels[prob >= 0.72], minlength=n)
        keep = ((anchor >= 10) & (stats[:, 4] >= 45)) | (strong >= 65)
    keep[0] = False
    pred &= keep[labels]
    return pred


def _midpoint_evidence(rgb, bg, x_pos, y_pos):
    r, g, b, R, G, B, chr_dist = _bg_planes(rgb)
    d, _ = _primary_plane(r, g, b, R, G, B, chr_dist, bg)
    val = float(d[y_pos, x_pos])
    if bg == 'pink':
        return val > 5.0
    if bg == 'blue':
        return val > 8.0 or (b[y_pos, x_pos] < 135 and r[y_pos, x_pos] > 32)
    if bg == 'light_gray':
        return val > 10.0
    return val > 12.0


def mend(pred, rgb, bg):
    # Short endpoint-only collinear gap mending. Never bridges parallel strands.
    n, lab, st, _ = cv2.connectedComponentsWithStats(pred.astype('uint8'))
    good = pred & (st[:, 4][lab] >= 12)
    if good.sum() == 0 or np.unique(lab[good]).size < 2:
        return pred.copy()
    seeds = np.where(good, lab, 0).astype('float32')
    k = np.ones((11, 11), np.uint8)
    lo = cv2.erode(np.where(good, seeds, 1e6).astype('float32'), k)
    hi = cv2.dilate(seeds, k)
    y, x = np.where(good & (hi > lo))
    if len(y) == 0:
        return pred.copy()
    result = pred.astype('uint8')
    pairs = {}
    for cy, cx in zip(y, x):
        ds = (y - cy) ** 2 + (x - cx) ** 2
        ds[lab[y, x] == lab[cy, cx]] = 999
        j = int(ds.argmin())
        if ds[j] > 36:
            continue
        pair = tuple(sorted((int(lab[cy, cx]), int(lab[y[j], x[j]]))))
        if pair not in pairs or pairs[pair][0] > ds[j]:
            pairs[pair] = (int(ds[j]), np.array([cx, cy]), np.array([x[j], y[j]]))

    h, w = pred.shape
    def aligned(a, b):
        ax, ay = a
        yy, xx = np.where(lab[max(0, ay - 9):min(h, ay + 10), max(0, ax - 9):min(w, ax + 10)] == lab[ay, ax])
        d = np.column_stack((xx + max(0, ax - 9), yy + max(0, ay - 9))) - a
        d = d[(d * d).sum(1) >= 16]
        if len(d) < 4:
            return False
        diff_vec = a - b
        norm_mean = np.linalg.norm(d.mean(0))
        norm_diff = np.linalg.norm(diff_vec)
        if norm_mean <= 1e-6 or norm_diff <= 1e-6:
            return False
        return bool(np.mean((d @ diff_vec) > 0) > 0.9 and (d.mean(0) @ diff_vec) > 0.70 * norm_mean * norm_diff)

    for _, a, b in pairs.values():
        if aligned(a, b) and aligned(b, a):
            mx, my = int((a[0] + b[0]) // 2), int((a[1] + b[1]) // 2)
            if _midpoint_evidence(rgb, bg, mx, my):
                cv2.line(result, tuple(a), tuple(b), 1, 1)
    return result > 0


def connected(pred, prior, rgb, bg):
    pred = mend(pred, rgb, bg)
    n, lab, st, _ = cv2.connectedComponentsWithStats(pred.astype('uint8'))
    if n <= 1:
        return prior.copy()
    _, original, ost, _ = cv2.connectedComponentsWithStats(prior.astype('uint8'))
    radius = cv2.distanceTransform(prior.astype('uint8'), cv2.DIST_L2, 5)
    near = cv2.dilate(pred.astype('uint8'), np.ones((9, 9), np.uint8)) > 0
    supported = prior & near & (radius <= 2.2)

    valid = np.where((st[:, 4][lab] >= 10) & pred, lab, 0).astype(np.float32)
    kernel = np.ones((13, 13), np.uint8)
    lo = cv2.erode(np.where(valid > 0, valid, 1e6).astype('float32'), kernel)
    hi = cv2.dilate(valid, kernel)
    left = cv2.erode(np.where(original > 0, original, 1e6).astype('float32'), kernel)
    right = cv2.dilate(original.astype(np.float32), kernel)
    result = pred | (supported & (hi > lo) & (left == right))

    # Preserve genuine detached seedlings supported by plant/seed color evidence.
    r, g, b = rgb.astype(np.int16).transpose(2, 0, 1)
    plant = ((r - b > 28) & (g - b > 16) & (g > 55)) | ((g - r > 12) & (g - b > 15))
    hits = np.bincount(original[plant], minlength=len(ost))
    overlap = np.bincount(original[result], minlength=len(ost))
    keep_det = (ost[:, 4] >= 45) & (hits >= np.maximum(14, 0.22 * ost[:, 4])) & (overlap < 0.5 * ost[:, 4])
    keep_det[0] = False
    result |= keep_det[original]

    # Drop tiny isolated specks (< 15 px) and low-chroma distant dust specks (< 45 px).
    nc, clab, cst, _ = cv2.connectedComponentsWithStats(result.astype('uint8'))
    if nc > 2:
        largest = int(np.argmax(cst[1:, 4])) + 1
        main_mask = cst[:, 4] >= max(250, int(0.08 * cst[largest, 4]))
        main_mask[0] = False
        main_mask[largest] = True
        dist = cv2.distanceTransform((~main_mask[clab]).astype('uint8'), cv2.DIST_L2, 5)
        keep_c = main_mask.copy()
        for j in range(1, nc):
            if keep_c[j]:
                continue
            area = int(cst[j, 4])
            if area < 15:
                continue
            if area >= 45:
                keep_c[j] = True
                continue
            x0, y0, w0, h0, _ = cst[j]
            patch = clab[y0:y0 + h0, x0:x0 + w0] == j
            min_d = float(dist[y0:y0 + h0, x0:x0 + w0][patch].min())
            if min_d <= 12.0:
                keep_c[j] = True
        result = keep_c[clab]

    if bg == 'dark_gray':
        # Reject neutral shadow arcs without dropping a second, supported plant.
        nc, clab, cst, _ = cv2.connectedComponentsWithStats(result.astype('uint8'))
        if nc > 2:
            largest = int(np.argmax(cst[1:, 4])) + 1
            evidence = np.bincount(clab[prior & plant], minlength=nc)
            keep_d = (cst[:, 4] >= 45) & (evidence >= np.maximum(14, .22 * cst[:, 4]))
            keep_d[0] = False
            keep_d[largest] = True
            result = keep_d[clab]
    if not result.any() or not (0.40 * prior.sum() <= result.sum() <= 1.85 * prior.sum()):
        return prior.copy()
    return result


_preview = ContextVar('preview_weight_folder', default=None)


@contextmanager
def preview_weights(folder):
    token = _preview.set(folder)
    try:
        yield
    finally:
        _preview.reset(token)


def load_manifest(folder=None):
    manifest_path = (folder or FOLDER) / 'manifest.json'
    if not manifest_path.is_file():
        return {}
    try:
        data = json.loads(manifest_path.read_text(encoding='utf-8'))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError, TypeError):
        return {}


def _load_forest_entry(bg, folder=None):
    base_dir = folder or _preview.get() or FOLDER
    manifest = load_manifest(base_dir)
    weights = manifest.get('weights')
    if not isinstance(weights, dict):
        return None, None
    entry = weights.get(bg)
    if not isinstance(entry, dict):
        return None, None
    rel = entry.get('file')
    expected_sha = entry.get('sha256')
    version = str(entry.get('version') or 'rf')
    if not isinstance(rel, str) or Path(rel).name != rel or not isinstance(expected_sha, str):
        return None, None
    path = base_dir / rel
    if not path.is_file() or path.resolve().parent != base_dir.resolve():
        return None, None
    stat = path.stat()
    cache_key = (str(path.resolve()), stat.st_mtime_ns, stat.st_size, expected_sha, version)
    cached = _cache.get(bg)
    if cached and cached[0] == cache_key:
        return cached[1], cached[2]
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != expected_sha:
        return None, None
    forest = Forest(BytesIO(data), expected_bg=bg)
    _cache[bg] = (cache_key, forest, version)
    return forest, version


def infer(rgb, prior, forest, bg):
    result = connected(predict(rgb, prior, forest, bg), prior, rgb, bg)
    if bg == 'dark_gray' and getattr(forest, 'dark_matte', False):
        from backend.dark_refine import compact_matte, recover_fine_edges, recover_terminals
        result = compact_matte(rgb, prior, result)
        result = recover_fine_edges(rgb, prior, result)
        result = recover_terminals(rgb, result)
    if bg == 'pink' and getattr(forest, 'pink_edge', None) is not None:
        from backend.edge_scale import apply_pink, apply_pink_v2
        calibrate = apply_pink_v2 if getattr(forest, 'edge_v2', False) else apply_pink
        result = calibrate(rgb, result, forest.pink_edge)
    if bg == 'blue' and getattr(forest, 'blue_shadow', None) is not None:
        from backend.edge_scale import calibrate_blue_shadows
        result = calibrate_blue_shadows(rgb, result, forest.blue_shadow)
    if bg == 'blue' and getattr(forest, 'blue_mesh', None) is not None:
        from backend.blue_mesh import apply as refine_mesh
        result = refine_mesh(rgb, result, forest.blue_mesh)
    return result


def apply(rgb, base, bg, folder=None):
    if bg not in BG_NAMES or not base.any():
        return base, None
    try:
        forest, version = _load_forest_entry(bg, folder=folder)
        if forest is None:
            return base, None
        refined = infer(rgb, base, forest, bg)
        return refined, version
    except (OSError, EOFError, ValueError, TypeError, KeyError, BadZipFile, ZlibError, cv2.error):
        return base, None
