"""Dark cloth segmentation from local colour contrast and seed connectivity."""
import cv2
import numpy as np


def planes(rgb, prior):
    pixels = rgb.astype(np.float32)
    bg = np.median(pixels[::6, ::6], axis=(0, 1))
    # Compensate for neutral shadows before measuring yellow/green contrast.
    r, g, b = (pixels * (bg.mean() / np.maximum(bg, 1))).transpose(2, 0, 1)
    chroma = np.maximum(r, g) - b
    chroma = cv2.GaussianBlur(chroma, (5, 5), 1)
    local = cv2.dilate(chroma, np.ones((17, 17), np.uint8))
    support = cv2.dilate(prior.astype(np.uint8), np.ones((13, 13), np.uint8)) > 0
    thickness = cv2.distanceTransform(prior.astype(np.uint8), cv2.DIST_L2, 5)
    body = cv2.dilate(thickness, np.ones((25, 25), np.uint8)) > 10
    return chroma, local, support, body


def segment(prior, fields, fraction, tip_fraction, scale):
    chroma, local, support, body = fields
    threshold = np.where(body, np.clip(local * fraction, 11, 38),
                         np.clip(local * tip_fraction, 7, 24))
    raw = support & (chroma >= threshold)
    # Retain fine low-contrast strands when confirmed by both inputs.
    raw |= prior & ~body & (chroma > 6) & (local < 18)
    if scale:
        smoothed = cv2.GaussianBlur(raw.astype(np.float32), (0, 0), scale)
        raw = (smoothed >= .5) | (raw & (smoothed >= .20) & (chroma > .75 * local))
    n, labels, stats, _ = cv2.connectedComponentsWithStats(raw.astype(np.uint8))
    anchored = np.bincount(labels[prior], minlength=n)
    keep = (stats[:, 4] >= 12) & (anchored >= 6)
    keep[0] = False
    result = keep[labels]
    if not .42 * prior.sum() <= result.sum() <= 1.45 * prior.sum():
        return prior
    return result


def compact_matte(rgb, prior, pred):
    """Refine the edge of a small, dark seed on a neutral backdrop."""
    if not 0 < prior.mean() < .02:
        return pred
    r,g,b = rgb.astype(np.float32).transpose(2,0,1)
    bg = np.median(rgb[::5,::5],axis=(0,1))
    if np.median(g[prior]) > .55 * bg[1]:
        return pred
    chroma = np.maximum(r - b * bg[0]/max(1,bg[2]), g - b * bg[1]/max(1,bg[2]))
    ref = cv2.dilate(chroma, np.ones((7,7),np.uint8))
    # Differentiate the seed shadow from the pigmented core with chroma
    # measured relative to local peaks. Retain the middle of weak tips.
    shade = np.maximum(0, bg[1]-g)
    rel = chroma / np.maximum(ref, 12)
    strength = .70 * rel + .30 * shade / np.maximum(cv2.dilate(shade,np.ones((7,7),np.uint8)), 12)
    radius = cv2.distanceTransform(pred.astype(np.uint8),cv2.DIST_L2,5)
    body = cv2.dilate(radius,np.ones((11,11),np.uint8)) > 5
    # Stop the secondary classifier from thickening a one-pixel root.
    # A narrow translucent sprout should retain dim shoulders where it is
    # visibly darker than the backing. Preserve faint terminals on the axis.
    support = (strength > .58) | (shade > 32)
    out = pred & np.where(body, ((strength>.45) & (chroma>7)) | (radius>2),
                         support | (radius>1.4))
    # Remove one-pixel boundary spikes on the seed only, and protect the tip.
    regular = cv2.medianBlur(out.astype(np.uint8), 5) > 0
    out = np.where(body, regular & pred, out)
    _, lab, areas, _ = cv2.connectedComponentsWithStats(out.astype(np.uint8))
    keep = areas[:,4] >= 3
    keep[0] = False
    out = keep[lab]
    # Repair pinholes within the seed. Never dilate the entire plant.
    closed = cv2.morphologyEx(out.astype('uint8'),cv2.MORPH_CLOSE,
                              cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(5,5)))>0
    out |= closed & body & pred
    # Reconnect a thin fragment via its previous foreground only.
    count, labels = cv2.connectedComponents(out.astype(np.uint8))
    if count > 2:
        k = np.ones((11, 11),np.uint8)
        hi = cv2.dilate(labels.astype(np.float32),k)
        lo = cv2.erode(np.where(labels,labels,1e6).astype(np.float32),k)
        out |= pred & (hi > lo) & (strength > .08)
    return out if out.sum() >= .7 * pred.sum() else pred


def recover_fine_edges(rgb, prior, pred):
    """Recover narrow supported edge pixels without spanning unrelated shoots."""
    radius = cv2.distanceTransform(prior.astype(np.uint8), cv2.DIST_L2, 5)
    thin = cv2.dilate(radius, np.ones((13, 13), np.uint8)) <= 6
    boundary = cv2.dilate(pred.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
    r,g,b = rgb.astype(np.float32).transpose(2,0,1)
    warm = (np.maximum(r,g)-b) > 12
    # Only close indentations, or restore pixels supported on opposite sides.
    support = cv2.boxFilter(pred.astype(np.float32), -1, (3, 3), normalize=False)
    # Retain strong colour peaks even when the structure is only one pixel wide.
    excess = np.maximum(r,g) - b
    ridge = excess >= .5 * cv2.dilate(excess, np.ones((7,7),np.uint8))
    strong = (support >= 4) | (prior.mean() >= .02) | ridge
    return pred | (prior & thin & boundary & warm & strong)


def _warm_ridge(rgb):
    """Measure local chroma contrast, averaged along twelve directions."""
    r, g, b = rgb.astype(np.float32).transpose(2, 0, 1)
    warm = (r + g) * .5 - b
    contrast = cv2.GaussianBlur(warm - cv2.blur(warm, (31, 31)), (9, 9), 1.65)
    response = np.zeros_like(contrast)
    for angle in np.arange(12) * np.pi / 12:
        delta = np.rint(7 * np.array([np.cos(angle), np.sin(angle)])).astype(int)
        kernel = np.zeros((15, 15), np.float32)
        cv2.line(kernel, tuple(7 - delta), tuple(7 + delta), 1)
        along = cv2.filter2D(contrast, -1, kernel / kernel.sum())
        response = np.maximum(response, along)
    return contrast, response


def recover_terminals(rgb, pred):
    """Extend cut-off roots along sustained ridges on 640px dark cloth."""
    if pred.shape != (640, 640) or pred.mean() < .02:
        return pred
    contrast, response = _warm_ridge(rgb)
    weak = (contrast > 1.05) & (response > 1.9)
    radius = cv2.distanceTransform(pred.astype(np.uint8), cv2.DIST_L2, 5)
    local_radius = cv2.dilate(radius, np.ones((17, 17), np.uint8))
    thin = local_radius <= 6
    # Only tiny enclosed gaps, never expand the outside of a continuous root.
    _, holes, areas, _ = cv2.connectedComponentsWithStats((~pred).astype(np.uint8))
    tiny = areas[:, 4] <= 3
    tiny[0] = False
    pred = pred | (weak & (local_radius <= 3) & tiny[holes])
    distance = cv2.distanceTransform((~pred).astype(np.uint8), cv2.DIST_L2, 5)
    # Separate the missing tips from the continuous halo around the seed.
    n, labels, stats, _ = cv2.connectedComponentsWithStats(
        (weak & (distance > 2)).astype(np.uint8))
    length = np.zeros(n)
    np.maximum.at(length, labels, distance)
    anchors = np.bincount(labels[thin & (distance > 2) & (distance <= 3.2)], minlength=n)
    body = np.bincount(labels[~thin & (distance > 2) & (distance <= 3.2)], minlength=n)
    allow = (body == 0) & (length > 14) & (anchors >= 2) & (stats[:, 4] < length * 14)
    allow[0] = False
    if not allow.any():
        return pred
    addition = allow[labels]
    # Reconnect only through image evidence. Discard disconnected islands.
    near = cv2.dilate(addition.astype(np.uint8), np.ones((7, 7), np.uint8))
    addition |= weak & (near > 0)
    _, connected = cv2.connectedComponents((pred | addition).astype(np.uint8))
    addition &= np.isin(connected, np.unique(connected[pred]))
    if addition.sum() > .32 * pred.sum():
        return pred
    return pred | addition
