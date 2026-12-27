"""Small crop-specific, optional postprocessors for disconnected roots."""
from pathlib import Path
from zipfile import BadZipFile
from zlib import error as ZlibError
import numpy as np
import cv2
from backend.crop_learning import features, background

FOLDER = Path(__file__).resolve().parents[1] / 'models/crop/SAM3_细根外置权重'
NAMES = {'pink': '粉底', 'blue': '蓝底', 'gray': '浅灰底'}
FEATURE_COUNT = 35
PINK_SHA256 = 'afbd8ac1d428916cccc5c945f49e169fceab3b195977ea4b0f2e6f22d8a4537c'


def route(rgb):
    if rgb.shape[:2] != (640, 640):
        return None
    kind = background(rgb)
    r, g, b = np.median(rgb[::8, ::8], axis=(0, 1))
    if kind == 'gray' and g >= 190 and max(r, g, b) - min(r, g, b) < 46:
        return 'gray'
    if kind == 'blue' and b - r > 80 and np.std(rgb[::4, ::4, 2]) > 20:
        return 'blue'
    if kind == 'pink' and r - g > 45:
        return 'pink'
    return None


def _thin_line_response(plane, distance, dark=False):
    pad = np.pad(plane, distance, mode='reflect')
    h, w = plane.shape
    responses = []
    for dx, dy in ((distance, 0), (0, distance), (distance, distance), (distance, -distance)):
        x, y = distance + dx, distance + dy
        a = pad[y:y + h, x:x + w]
        x, y = distance - dx, distance - dy
        b = pad[y:y + h, x:x + w]
        if dark:
            responses.append(np.minimum(a - plane, b - plane))
        else:
            responses.append(np.minimum(plane - a, plane - b))
    return np.maximum.reduce(responses)


def _is_elongated(mask_patch, min_span=12, min_ratio=4.0):
    h, w = mask_patch.shape
    if max(w, h) < min_span:
        return False
    pts = np.column_stack(np.nonzero(mask_patch))
    if len(pts) < 3:
        return False
    cov = np.cov(pts.T)
    lo, hi = np.linalg.eigvalsh(cov)
    if lo <= 1e-6:
        return hi >= (min_span / 4.0) ** 2
    return hi >= min_ratio * lo


def _bridge_collinear(initial, weak, steps, max_radius=3.5):
    # Only bridge gaps between two distinct foreground islands along 8 orientations.
    span = max(steps) * 2 + 1
    _, islands = cv2.connectedComponents(initial)
    se = np.ones((span, span), np.uint8)
    other0 = cv2.dilate(islands.astype('float32'), se)
    other1 = cv2.erode(np.where(islands > 0, islands, 1e7).astype('float32'), se)
    gate = weak & (other0 > other1)
    added = np.zeros(initial.shape, bool)
    # Veto a side-to-side bridge when two strands both continue
    # beyond the gap in the same direction.
    pad=np.pad(cv2.dilate(initial,np.ones((3,3),np.uint8)),6)
    h,w=initial.shape
    for ux,uy in ((1,0),(0,1),(1,1),(1,-1)):
        def ahead(sign):
            y,x=6+sign*uy*5,6+sign*ux*5
            return pad[y:y+h,x:x+w]>0
        through=initial & ahead(1) & ahead(-1)
        cross=np.zeros((span,span),np.uint8)
        mid=span//2
        cv2.line(cross,(mid-uy*mid,mid+ux*mid),(mid+uy*mid,mid-ux*mid),1)
        a=cv2.dilate((islands*through).astype('float32'),cross)
        b=cv2.erode(np.where(through,islands,1e7).astype('float32'),cross)
        gate &= a<=b
    for step in steps:
        m = step - 1
        c = step // 2
        q1 = step // 4
        q3 = m - q1
        lines = (
            ((0, 0), (m, m)),
            ((0, m), (m, 0)),
            ((0, c), (m, c)),
            ((c, 0), (c, m)),
            ((0, q1), (m, q3)),
            ((0, q3), (m, q1)),
            ((q1, 0), (q3, m)),
            ((q3, 0), (q1, m)),
        )
        for p0, p1 in lines:
            k = np.zeros((step, step), np.uint8)
            cv2.line(k, p0, p1, 1, 1)
            closed=cv2.morphologyEx(initial,cv2.MORPH_CLOSE,k)
            added |= (closed > 0) & gate
    # Reject broad bands between parallel strands. The bridge must stay thin.
    added &= initial==0
    n,labels,stats,_=cv2.connectedComponentsWithStats(added.astype('uint8'))
    widths=cv2.distanceTransform(added.astype('uint8'),cv2.DIST_L2,5)
    keep=np.ones(n,bool)
    keep[0]=False
    keep[labels[widths>max_radius]]=False
    return keep[labels]


def _prune_isolated_specks(mask, base, rgb=None):
    if not mask.any():
        return mask
    n, labels, stats, _ = cv2.connectedComponentsWithStats(mask.astype('uint8'))
    if n <= 2:
        return mask
    areas = stats[1:, 4]
    largest_idx = int(np.argmax(areas)) + 1
    largest_area = int(stats[largest_idx, 4])
    main_thresh = max(250, int(0.08 * largest_area))
    main_keep = stats[:, 4] >= main_thresh
    main_keep[0] = False
    main_keep[largest_idx] = True
    main_mask = main_keep[labels]

    dist = cv2.distanceTransform((~main_mask).astype('uint8'), cv2.DIST_L2, 5)
    keep = main_keep.copy()
    for j in range(1, n):
        if keep[j]:
            continue
        x, y, w, h, area = stats[j]
        if area < 12:
            continue
        patch = labels[y:y + h, x:x + w] == j
        if rgb is not None and area >= 45:
            # A detached second seed or shoot can be much smaller than the first.
            support=base[y:y+h,x:x+w] & patch
            if support.sum() >= .35*area:
                r,g,b=rgb[y:y+h,x:x+w][support].astype(np.int16).T
                plant=((r-b>28)&(g-b>16)&(g>55)) | ((g-r>12)&(g-b>15))
                if plant.sum()>=max(14,.22*area):
                    keep[j]=True
                    continue
        min_d = float(dist[y:y + h, x:x + w][patch].min())
        if min_d <= 28.0 and _is_elongated(patch, min_span=12, min_ratio=4.0):
            keep[j] = True
    return keep[labels]


def descriptors(rgb, sel):
    a = rgb.astype(np.int16)
    r, g, b = a.transpose(2, 0, 1)
    ref = np.median(a[::5, ::5], axis=(0, 1)).astype('int16')
    d = a - ref
    extra = [
        np.ptp(d, axis=2) * 3,
        (r - b) * 3 + 96,
        (g - b) * 3 + 96,
        (g - r) * 3 + 154,
        d[:, :, 1] * 3 + 128,
    ]
    for ch in (r - b, g - b, g - r, g):
        c = ch.astype('float32')
        for n in (7, 25):
            extra.append((c - cv2.blur(c, (n, n))) * 5 + 128)
    # Original bright ridges (distances 4, 9) -> positions 27, 28
    gray = cv2.GaussianBlur(g.astype('float32'), (5, 5), 1.1)
    for distance in (4, 9):
        extra.append(_thin_line_response(gray, distance, dark=False) * 8 + 64)

    # New targeted v2 descriptors -> positions 29..34
    # 29: fine bright ridge (distance 2) for 1-2px bright root tips
    extra.append(_thin_line_response(gray, 2, dark=False) * 10 + 64)
    # 30, 31: dark-valley thin-line responses (distances 3, 7) for dark-on-light roots
    extra.append(_thin_line_response(gray, 3, dark=True) * 8 + 64)
    extra.append(_thin_line_response(gray, 7, dark=True) * 8 + 64)
    # 32: luminance-invariant chromaticity distance from median background
    rf, gf, bf = r.astype('float32'), g.astype('float32'), b.astype('float32')
    s = np.maximum(1.0, rf + gf + bf)
    ref_s = max(1.0, float(ref.sum()))
    chr_dist = (
        np.abs(rf / s - float(ref[0]) / ref_s)
        + np.abs(gf / s - float(ref[1]) / ref_s)
        + np.abs(bf / s - float(ref[2]) / ref_s)
    ) * 500.0
    extra.append(chr_dist)
    # 33: directional red-excess ridge (distance 4) for faint roots across dark blue holes
    red_excess = cv2.GaussianBlur(rf - 0.38 * bf, (3, 3), 0.8)
    extra.append(_thin_line_response(red_excess, 4, dark=False) * 10 + 64)
    # 34: local chroma residual separating faint pigmented tips from neutral shadows
    chroma = np.ptp(a, axis=2).astype('float32')
    extra.append((chroma - cv2.blur(chroma, (15, 15))) * 5 + 128)

    return np.column_stack(
        [features(rgb, sel)] + [np.clip(x[sel], 0, 255).astype('uint8') // 4 for x in extra]
    )


def infer(rgb, base, model, scale=1.0):
    if not base.any() or scale == 0:
        return base
    domain = cv2.dilate(base.astype('uint8'), np.ones((311, 311), np.uint8)) > 0
    x = descriptors(rgb, domain)
    z = np.full(base.shape, -50, np.float32)
    z[domain] = model[np.arange(x.shape[1]), x].sum(1) * scale
    score = cv2.GaussianBlur(z, (5, 5), 0.85)
    kind = route(rgb)

    if kind == 'gray':
        gray_f = cv2.GaussianBlur(rgb[:, :, 1].astype('float32'), (5, 5), 1.1)
        bright = np.maximum(
            _thin_line_response(gray_f, 2, dark=False),
            _thin_line_response(gray_f, 4, dark=False),
        )
        dark = np.maximum(
            _thin_line_response(gray_f, 3, dark=True),
            _thin_line_response(gray_f, 7, dark=True),
        )
        ridge_ok = (bright > 1.2) | (dark > 1.2)
        region = (score > -0.15) | ((score > -0.75) & ridge_ok) | (base & (z > -0.20))
        steps = (5, 11, 17)
        weak = ((score > -2.4) | ((score > -3.4) & ridge_ok)) & domain
    elif kind == 'pink':
        region = (score > -0.45) | (base & (z > -2.2))
        steps = (5, 11, 17)
        weak = (score > -2.5) & domain
    elif kind == 'blue':
        region = (score > -0.75) | base
        steps = (5, 11, 17, 19)
        r_ch = rgb[:, :, 0].astype('float32')
        b_ch = rgb[:, :, 2].astype('float32')
        dark_hole_bridge = (b_ch < 135) & (r_ch > 30) & (r_ch > 0.36 * b_ch)
        weak = ((score > -2.5) | dark_hole_bridge) & domain
    else:
        region = (score > -0.75) | (base & (z > -3.5))
        steps = (5, 11)
        weak = (score > -2.5) & domain

    initial = region.astype('uint8')
    region |= _bridge_collinear(initial, weak, steps, max_radius=4 if kind == "gray" else 3.5)

    joined = cv2.morphologyEx(region.astype('uint8'), cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
    # Final micro-closing must not bypass the bridge check across islands.
    _, rid = cv2.connectedComponents(region.astype('uint8'))
    kernel = np.ones((3,3),np.uint8)
    hi = cv2.dilate(rid.astype('float32'),kernel)
    lo = cv2.erode(np.where(rid,rid,1e7).astype('float32'),kernel)
    joined[(hi>lo)&~region]=0
    n, labels, stats, _ = cv2.connectedComponentsWithStats(joined)
    overlap = np.bincount(labels[base], minlength=n)
    keep = (overlap >= 6) & (stats[:, 4] >= 25)
    keep[0] = False
    if kind == 'blue':
        keep &= stats[:, 4] >= 90
    result = keep[labels]

    if kind == 'blue':
        # Mesh holes are dark in all channels. Pale strands retain excess red
        # relative to neighbouring blue fabric, even when chroma is diluted.
        r = rgb[:, :, 0].astype('float32')
        blue = rgb[:, :, 2].astype('float32')
        ridge = (r > 47) & (r > 0.395 * blue) & (r - cv2.blur(r, (19, 19)) > 9.0)
        far = cv2.dilate(cv2.erode(base.astype('uint8'), np.ones((13, 13), np.uint8)), np.ones((31, 31), np.uint8)) == 0
        ridge &= far & domain
        joined = cv2.morphologyEx((ridge | result).astype('uint8'), cv2.MORPH_CLOSE, np.ones((7, 7), np.uint8))
        n, lab, st, _ = cv2.connectedComponentsWithStats(joined)
        anchor = np.bincount(lab[result], minlength=n)
        keep_r = (anchor >= 10) & (st[:, 4] >= 55)
        keep_r[0] = False
        # Only extend into a real gap, never broaden an intact edge.
        away = cv2.distanceTransform((~result).astype('uint8'), cv2.DIST_L2, 5)
        growth = keep_r[lab] & ridge & (away > 1)
        n, ids, st, _ = cv2.connectedComponentsWithStats(cv2.dilate(growth.astype('uint8'), np.ones((3, 3), np.uint8)))
        long = np.bincount(ids[growth & (away > 4)], minlength=n) >= 5
        long[0] = False
        for j in np.flatnonzero(long):
            x0, y0, w0, h0, _ = st[j]
            patch = ids[y0:y0 + h0, x0:x0 + w0] == j
            if not _is_elongated(patch, min_span=14, min_ratio=5.0):
                long[j] = False
        result |= (long[ids] & ridge)

    if kind == 'gray':
        core = cv2.erode(base.astype('uint8'), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (13, 13)))
        far = cv2.dilate(core, np.ones((31, 31), np.uint8)) == 0
        result |= base & far & (z > -1.8)

    if kind=='pink':
        # Preserve pale threads where the original crop foreground supports them.
        r,g,b=rgb.astype(np.int16).transpose(2,0,1)
        result |= base & (g>99) & (r-g<46)
    result = _prune_isolated_specks(result, base, rgb)
    if not 0.35 * base.sum() <= result.sum() <= 2.2 * base.sum():
        return base
    return result


def _legacy(rgb, base):
    k = route(rgb)
    if k is None:
        return base
    path = FOLDER / (k + '_root_v1.npz')
    if not path.is_file():
        return base
    try:
        with path.open('rb') as stream, np.load(stream, allow_pickle=False) as f:
            weights = f['scores']
            scale = float(f['scale'].item())
            if (
                str(f['kind']) != k
                or weights.shape != (FEATURE_COUNT, 64)
                or weights.dtype.kind not in 'fiu'
                or not np.isfinite(weights).all()
                or not 0 < scale <= 2
            ):
                return base
    except (OSError, EOFError, ValueError, TypeError, KeyError, BadZipFile, ZlibError):
        # The optional local adapter may be incomplete during a copy.
        return base
    return infer(rgb, base, weights, scale)


def apply_with_version(rgb, base):
    prior = _legacy(rgb, base)
    k = route(rgb)
    if prior is base or k is None:
        return prior, 'v2.1'
    bg_map = {'pink': 'pink', 'blue': 'blue', 'gray': 'light_gray'}
    if k in bg_map:
        from backend import bg_refine
        refined, version = bg_refine.apply(rgb, prior, bg_map[k])
        if version is not None and refined is not prior:
            return refined, version
    if k != 'pink':
        return prior, 'v2.1'
    from backend.pink_refine import Forest, predict, connected
    import hashlib
    from io import BytesIO
    path = FOLDER / 'pink3.npz'
    try:
        data = path.read_bytes()
        if hashlib.sha256(data).hexdigest() != PINK_SHA256:
            return prior, 'v2.1'
        forest = Forest(BytesIO(data))
        mask = connected(predict(rgb, prior, forest, 3), prior, rgb)
        if mask is not prior:
            return mask, 'v3'
    except (OSError, EOFError, ValueError, TypeError, KeyError, BadZipFile, ZlibError, cv2.error):
        pass
    return prior, 'v2.1'


def apply(rgb, base):
    return apply_with_version(rgb, base)[0]
