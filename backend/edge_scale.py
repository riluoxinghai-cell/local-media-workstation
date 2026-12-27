"""Local contour calibration. Features are measured only near the current outline."""
import cv2
import numpy as np


def band_features(rgb, mask, bg):
    m = mask.astype(np.uint8)
    radius = cv2.distanceTransform(m, cv2.DIST_L2, 5)
    signed = radius - cv2.distanceTransform(1 - m, cv2.DIST_L2, 5)
    band = (signed >= -3) & (signed <= 5)
    r, g, b = rgb.astype(np.float32).transpose(2, 0, 1)
    red, green, blue = np.median(rgb[::6, ::6], axis=(0, 1))
    if bg == 'pink':
        signal = g - r * (green / max(red, 1))
    elif bg == 'blue':
        signal = r - b * (red / max(blue, 1))
    elif bg == 'light_gray':
        signal = r - b * (red / max(blue, 1))
    else:
        raise ValueError(bg)
    signal = signal.astype(np.float32)
    peak = cv2.dilate(signal, np.ones((9, 9), np.uint8))
    strength = signal / np.maximum(peak, 24)
    thin = cv2.dilate(radius, np.ones((13, 13), np.uint8)) <= 9
    dx = cv2.Sobel(signal, cv2.CV_32F, 1, 0) / 300
    dy = cv2.Sobel(signal, cv2.CV_32F, 0, 1) / 300
    planes = [signed / 3, signal / 80, strength, (g-green)/100, (b-blue)/100,
              (r-red)/100, (signal-cv2.blur(signal,(5,5)))/30,
              (signal-cv2.blur(signal,(13,13)))/40, thin, strength*thin,
              thin*signed/3, dx, dy, dx*thin, dy*thin, np.ones_like(signal)]
    return band, np.stack([x[band] for x in planes], axis=1).astype(np.float32)


def refine(mask, band, x, weights):
    score = (x * weights).sum(axis=1)
    vote = score >= 0
    out = mask.copy()
    out[band] = vote
    n, labels, stats, _ = cv2.connectedComponentsWithStats(out.astype(np.uint8))
    anchor = np.bincount(labels[mask], minlength=n)
    keep = (anchor >= 3) & (stats[:, 4] >= 4)
    keep[0] = False
    out = keep[labels]
    # Reject disconnected roots, lost plants or an excessive change in area.
    old_n, old = cv2.connectedComponents(mask.astype(np.uint8))
    overlap = np.bincount(old[out], minlength=old_n)
    if (keep.sum() > old_n - 1 or not overlap[1:].all()
            or not .60 * mask.sum() <= out.sum() <= 1.16 * mask.sum()):
        return mask
    return out


def eligible(mask, bg):
    radius = cv2.distanceTransform(mask.astype(np.uint8), cv2.DIST_L2, 5)
    if bg == 'pink':
        thin = mask & (cv2.dilate(radius, np.ones((19, 19), np.uint8)) <= 10)
        return thin.any() and radius[thin].mean() > 3.2
    if bg == 'light_gray':
        y, x = np.where(mask)
        return radius.max() > 50 and np.ptp(x) > 1.5 * np.ptp(y)
    return bg == 'blue' and radius.max() < 18


def apply_pink(rgb, mask, weights):
    """Test the candidate pink correction only for modest edge adjustments."""
    if mask.shape != (640, 640) or not mask.any() or not eligible(mask, 'pink'):
        return mask
    band, x = band_features(rgb, mask, 'pink')
    result = refine(mask, band, x, weights)
    # Large losses can erase a whole fine root while the seed remains connected.
    if np.count_nonzero(mask & ~result) > .15 * mask.sum():
        return mask
    radius = cv2.distanceTransform(mask.astype(np.uint8), cv2.DIST_L2, 5)
    fine = cv2.dilate(radius, np.ones((13, 13), np.uint8)) <= 8
    return result | (mask & fine)


def apply_pink_v2(rgb, mask, weights):
    """Trim only edges reachable from an interior disk, retaining finer sprouts."""
    if mask.shape != (640, 640) or not mask.any():
        return mask
    if cv2.connectedComponents(mask.astype(np.uint8))[0] != 2:
        return mask
    radius = cv2.distanceTransform(mask.astype(np.uint8), cv2.DIST_L2, 5)
    guard = 8
    protected = np.zeros_like(mask)
    if not eligible(mask, 'pink'):
        core = rgb[radius > 12]
        if not core.size:
            return mask
        red, green, blue = np.median(core, axis=0)
        if green < red + 5 or blue > .8 * green:
            return mask
        # White sprouts near a green husk retain more blue than the seed.
        guard = 10
        protected = rgb[:, :, 2] >= blue
    proposed = refine(mask, *band_features(rgb, mask, 'pink'), weights)
    if np.count_nonzero(mask & ~proposed) > .15 * mask.sum():
        return mask
    distance = cv2.distanceTransform((radius <= guard).astype(np.uint8), cv2.DIST_L2, 5)
    result = proposed | (mask & (protected | (distance > guard)))
    # Restoring the old outline may also restore a few isolated halo pixels.
    # Only retain restorations touching the continuous calibrated foreground.
    count, labels, stats, _ = cv2.connectedComponentsWithStats(result.astype(np.uint8))
    linked = np.bincount(labels[proposed], minlength=count) > 0
    if linked.sum() != 1 or np.any(stats[1:, 4][~linked[1:]] > 10):
        return mask
    trimmed = linked[labels]
    # A dark seed marking inside the silhouette is not exterior backdrop.
    # Keep any old openings at their original size and never carve new ones.
    _, holes = cv2.connectedComponents((~trimmed).astype(np.uint8), connectivity=4)
    border = np.concatenate((holes[0], holes[-1], holes[:, 0], holes[:, -1]))
    enclosed = (holes != 0) & ~np.isin(holes, border)
    return trimmed | (mask & enclosed)


def _line_response(rgb):
    """Suppress short highlights on a blue mesh using directional openings."""
    red, _, blue = rgb.astype(np.float32).transpose(2, 0, 1)
    signal = cv2.GaussianBlur(red - .35 * blue, (9, 9), 1.5)
    signal -= cv2.blur(signal, (31, 31))
    response = np.zeros_like(signal)
    for angle in np.arange(18) * np.pi / 18:
        delta = np.rint(7 * np.array([np.cos(angle), np.sin(angle)])).astype(int)
        kernel = np.zeros((15, 15), np.uint8)
        cv2.line(kernel, tuple(7 - delta), tuple(7 + delta), 1)
        response = np.maximum(response, cv2.morphologyEx(signal, cv2.MORPH_OPEN, kernel))
    return response


def extend_blue(rgb, mask):
    """Follow long ridges from existing thin ends, never from the seed body."""
    if mask.shape != (640, 640) or not mask.any() or mask.all():
        return mask
    response = _line_response(rgb)
    evidence = response >= 9
    distance = cv2.distanceTransform((~mask).astype(np.uint8), cv2.DIST_L2, 5)
    small = np.ones((5, 5), np.uint8)
    nearby = cv2.dilate(evidence.astype(np.uint8), small) > 0
    # Temporarily ignore the foreground halo to separate unrelated extensions.
    n, labels, stats, _ = cv2.connectedComponentsWithStats(
        (nearby & (distance > 4)).astype(np.uint8))
    reach = np.zeros(n)
    np.maximum.at(reach, labels, distance)
    contact = np.bincount(labels[distance <= 6], minlength=n)
    ok = (reach > 22) & (contact >= 2) & (stats[:, 4] < reach * 17)
    ok[0] = False
    if not ok.any():
        return mask
    area = cv2.dilate(ok[labels].astype(np.uint8), np.ones((13, 13), np.uint8)) > 0
    n, labels, stats, _ = cv2.connectedComponentsWithStats(
        (evidence & area & ~mask).astype(np.uint8))
    anchors = np.bincount(labels[distance == 1], minlength=n)
    length = np.zeros(n)
    np.maximum.at(length, labels, distance)
    radius = cv2.distanceTransform(mask.astype(np.uint8), cv2.DIST_L2, 5)
    thick = cv2.dilate(radius, np.ones((51, 51), np.uint8)) > 6
    body = np.bincount(labels[thick & (distance <= 2)], minlength=n)
    keep = (length >= 30) & (anchors >= 2) & (body == 0) & (stats[:, 4] < length * 11)
    keep[0] = False
    if not keep.any():
        return mask
    recovered = keep[labels]
    core = cv2.distanceTransform(recovered.astype(np.uint8), cv2.DIST_L2, 5)
    narrow = (core >= 1.4) | (response > 15) | (cv2.dilate(core, small) < 2.5) | (distance < 5)
    parts, idx = cv2.connectedComponents((recovered & narrow).astype(np.uint8))
    attached = np.bincount(idx[distance == 1], minlength=parts) > 0
    attached[0] = False
    addition = attached[idx]
    if addition.sum() > .12 * mask.sum():
        return mask
    result = mask | addition
    if cv2.connectedComponents(result.astype(np.uint8))[0] != cv2.connectedComponents(mask.astype(np.uint8))[0]:
        return mask
    return result


def trim_blue_shadow(rgb, mask):
    """Limit shadow removal to a seed with a dark exterior and lighter core."""
    if mask.shape != (640, 640) or not mask.any():
        return mask
    red, _, blue = rgb.transpose(2, 0, 1)
    radius = cv2.distanceTransform(mask.astype(np.uint8), cv2.DIST_L2, 5)
    dark = mask & (red < 50)
    if (radius.max() < 15 or dark.sum() < .07 * mask.sum()
            or np.mean(radius[dark] < 6) < 2 / 3):
        return mask
    core = radius > 12
    distance = cv2.distanceTransform((~core).astype(np.uint8), cv2.DIST_L2, 5)
    shadow = (red < .52 * np.median(red[core])) & (blue >= red)
    result = mask & ~(shadow & (distance <= 14) & (radius < 6))
    count, labels, stats, _ = cv2.connectedComponentsWithStats(result.astype(np.uint8))
    old_count, old = cv2.connectedComponents(mask.astype(np.uint8))
    if old_count > 16:
        return mask
    linked = np.bincount(labels[radius >= 6], minlength=count) > 0
    # Never discard an independently detected shoot along with detached shade.
    for j in range(1, old_count):
        strongest = np.bincount(labels[(old == j) & result], minlength=count).argmax()
        if not strongest:
            return mask
        linked[strongest] = True
    debris = (stats[:, 4] <= 100) & ~linked
    debris[0] = False
    result &= ~debris[labels]
    if (result.sum() < .9 * mask.sum()
            or cv2.connectedComponents(result.astype(np.uint8))[0] != old_count):
        return mask
    return result


def calibrate_blue_shadows(rgb, mask, weights):
    """Refine a contrasting shadow near the husk without thinning exposed roots."""
    if mask.shape != (640, 640) or not mask.any() or mask.all():
        return mask
    red = rgb[:, :, 0]
    radius = cv2.distanceTransform(mask.astype(np.uint8), cv2.DIST_L2, 5)
    edge = mask & (radius <= 1.5)
    dark = edge & (red < 50)
    if not dark.any() or dark.sum() < .2 * edge.sum():
        return mask
    core = radius > 10
    if not core.any() or np.median(red[core]) < max(95, 2.5 * np.median(red[dark])):
        return mask
    # Evaluate only where a disk fits inside the seed. A fine root alone
    # cannot support the disk, even when it has a broad colour fringe.
    near = cv2.distanceTransform((~core).astype(np.uint8), cv2.DIST_L2, 5) <= 10
    band, features = band_features(rgb, mask, 'blue')
    proposal = mask.copy()
    proposal[band] = features @ weights >= 0
    proposal = np.where(near, proposal, mask)
    result = _preserve_regions(mask, proposal, core, red < 50)
    # Require a coherent shadow, not scattered specks on the cloth.
    _, _, removed, _ = cv2.connectedComponentsWithStats((mask & ~result).astype(np.uint8))
    if removed[1:, 4].max(initial=0) < .001 * mask.size:
        return mask
    return result


def _preserve_regions(mask, proposal, core, dark):
    """Reject merged or lost plants, new holes and detached edge debris."""
    old_count, old = cv2.connectedComponents(mask.astype(np.uint8))
    if old_count > 16:
        return mask
    n, labels, stats, _ = cv2.connectedComponentsWithStats(proposal.astype(np.uint8))
    keep = np.bincount(labels[core], minlength=n) > 0
    keep[0] = False
    owners = set()
    for idx in range(1, old_count):
        overlap = np.bincount(labels[(old == idx) & proposal], minlength=n)
        strongest = int(overlap.argmax())
        if not strongest or strongest in owners:
            return mask
        owners.add(strongest)
        keep[strongest] = True
    detached = ~keep
    detached[0] = False
    areas = stats[:, 4][detached]
    dark_pixels = np.bincount(labels[dark], minlength=n)[detached]
    if (keep.sum() != old_count - 1 or np.any(areas > .02 * mask.sum())
            or np.any((areas > 100) & (dark_pixels < .9 * areas))):
        return mask
    result = keep[labels]
    _, holes = cv2.connectedComponents((~result).astype(np.uint8), connectivity=4)
    border = np.unique(np.concatenate((holes[0], holes[-1], holes[:, 0], holes[:, -1])))
    result |= mask & ~np.isin(holes, border)
    if (np.count_nonzero(result ^ mask) > .15 * mask.sum()
            or cv2.connectedComponents(result.astype(np.uint8))[0] != old_count):
        return mask
    return result
