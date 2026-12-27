"""Contour probabilities for seedlings photographed on perforated blue cloth."""
import cv2
import numpy as np

FEATURES = 20


def features(rgb, mask):
    """Estimate cloth colours from the same photo, conditioned on brightness."""
    red, green, blue = rgb.astype(np.float32).transpose(2, 0, 1)
    binary = mask.astype(np.uint8)
    inside = cv2.distanceTransform(binary, cv2.DIST_L2, 5)
    outside = cv2.distanceTransform(1 - binary, cv2.DIST_L2, 5)
    band = (inside <= 6) & (outside <= 3)
    # The strands and apertures have different colours. Estimate the
    # expected red channel in each (green, blue) bin outside the plant.
    cloth = outside > 10
    bins = (rgb[:, :, 1].astype(np.int32) // 16) * 16 + rgb[:, :, 2] // 16
    count = np.bincount(bins[cloth], minlength=256)
    red_sum = np.bincount(bins[cloth], red[cloth], minlength=256)
    expected = (red_sum / np.maximum(1, count)).astype(np.float32)
    excess = red - np.where(count[bins] > 40, expected[bins], .22 * blue)
    chroma = red - .35 * blue
    peak = cv2.dilate(chroma, np.ones((9, 9), np.uint8))
    strand = cv2.dilate(inside, np.ones((15, 15), np.uint8)) <= 9
    normalized = chroma / np.maximum(peak, 24)
    planes = [(inside-outside)/3, red/150, green/150, blue/150,
              excess/80, normalized, strand, normalized*strand, strand*excess/80]
    for signal in (chroma, green):
        for k in (3, 7, 15):
            planes.append((signal - cv2.blur(signal, (k, k))) / 40)
        gradient = cv2.magnitude(cv2.Sobel(signal, -1, 1, 0), cv2.Sobel(signal, -1, 0, 1))
        planes.extend([gradient/300, (gradient/300)*strand])
    planes.append(np.ones_like(red))
    return band, np.stack([p[band] for p in planes], axis=1).astype(np.float32)


def apply(rgb, mask, weights):
    """Preserve narrow appendages and only remove fringe adjacent to solid tissue."""
    if mask.shape != (640, 640) or not mask.any() or mask.all():
        return mask
    band, x = features(rgb, mask)
    likelihood = np.zeros(mask.shape, np.float32)
    likelihood[band] = x @ weights
    # Require spatially coherent cloth contamination; scattered specks alone
    # do not justify recalibrating the contour.
    _, ids, areas, _ = cv2.connectedComponentsWithStats(
        (mask & (likelihood < -.5)).astype(np.uint8))
    wide = areas[:, 4] >= 256
    wide[0] = False
    sustained = areas[1:, 4]
    strong = sustained[sustained >= 192].sum()
    red, green, blue = rgb.astype(np.float32).transpose(2, 0, 1)
    prior_width = cv2.distanceTransform(mask.astype(np.uint8), cv2.DIST_L2, 5)
    # A compact grain can have a contaminated perimeter smaller than a
    # single large cloth patch. Use relative area only for compact objects.
    extent = max(np.ptp(axis) for axis in np.where(mask))
    compact = (extent <= 5 * prior_width.max()
               and sustained.sum() >= .07 * mask.sum()
               and sustained.max(initial=0) >= 96)
    if not compact and not wide.any() and strong < .0012 * mask.size:
        # A long pale root can divide its fringe into many small patches.
        slim = cv2.dilate(prior_width, np.ones((19, 19), np.uint8)) <= 10
        pale = mask & slim & (red > 105) & (green > 115) & (blue > 110) & (blue > .75 * red)
        _, _, components, _ = cv2.connectedComponentsWithStats(pale.astype(np.uint8))
        width, height, area = components[1:, 2:5].T
        length = np.maximum(width, height)
        aligned = (length > 150) & (length > 3 * np.minimum(width, height))
        if not np.any(aligned & (area > .15 * width * height) & (area >= 6 * length)):
            return mask
    proposal = mask.copy()
    proposal[band] = likelihood[band] >= 0
    radius = cv2.distanceTransform(proposal.astype(np.uint8), cv2.DIST_L2, 5)
    # Use a disk on the new contour. A blue fringe cannot make a thin
    # appendage appear wide enough to lose its own edges.
    guard = int(np.clip(round(.24 * prior_width.max()), 8, 13))
    near = cv2.distanceTransform((radius <= guard).astype(np.uint8), cv2.DIST_L2, 5) <= guard + 3
    remove = mask & ~proposal & near
    # Keep high-frequency root signals next to the husk.
    white = (red > 85) & (blue > 100) & (green > 125)
    remove &= ~white | (likelihood < -1.5)
    # Extend trimming to long ridges where a nearby new core is present.
    remove |= wide[ids] & (cv2.dilate(radius, np.ones((15, 15), np.uint8)) > 7)
    # Disallow erosion of the tip at the end of a narrow fork.
    tip = cv2.dilate(prior_width, np.ones((15, 15), np.uint8)) <= 7
    remove &= ~tip
    result = (mask & ~remove) | (proposal & (likelihood > .2))
    # Disconnected specks must not cost a whole stem. Keep one connected
    # fragment per substantial original region and reject ambiguous splits.
    n, labels, stats, _ = cv2.connectedComponentsWithStats(result.astype(np.uint8))
    count, old = cv2.connectedComponents(mask.astype(np.uint8))
    if count > 16:
        return mask
    keep = np.zeros(n, bool)
    for j in range(1, count):
        overlap = np.bincount(labels[old == j], minlength=n)
        overlap[0] = 0
        k = overlap.argmax()
        if not k or keep[k]:
            return mask
        keep[k] = True
    detached = ~keep
    detached[0] = False
    if np.any(stats[detached, 4] > 200):
        return mask
    result = keep[labels]
    # Prevent the formation of holes in shaded seed coats.
    _, holes = cv2.connectedComponents((~result).astype(np.uint8), connectivity=4)
    border = np.unique(np.concatenate((holes[0], holes[-1], holes[:, 0], holes[:, -1])))
    result |= mask & ~np.isin(holes, border)
    if (np.count_nonzero(result ^ mask) > .17 * mask.sum()
            or cv2.connectedComponents(result.astype(np.uint8))[0] != count):
        return mask
    return result
