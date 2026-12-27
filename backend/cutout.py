"""Offline whole-seedling proposals, with original-resolution RGB and alpha."""
import hashlib
from pathlib import Path
from threading import Lock

import numpy as np
from PIL import Image, ImageOps

WEIGHTS = Path(__file__).resolve().parents[1] / "models/u2netp.onnx"
CHECKSUM = "309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8"
_lock = Lock()
_net = None


class MissingWeights(Exception):
    pass


def saliency(rgb):
    """Fixed U²-NetP foreground model. No model manager or network client."""
    import cv2
    global _net
    small = cv2.resize(rgb, (320, 320), interpolation=cv2.INTER_AREA).astype(np.float32)
    small /= max(1, float(small.max()))
    small -= (.485, .456, .406)
    small /= (.229, .224, .225)
    with _lock:
        if _net is None:
            try:
                model = WEIGHTS.read_bytes()
            except OSError as exc:
                raise MissingWeights from exc
            if hashlib.sha256(model).hexdigest() != CHECKSUM:
                raise MissingWeights
            _net = cv2.dnn.readNetFromONNX(np.frombuffer(model, np.uint8))
            _net.setPreferableBackend(cv2.dnn.DNN_BACKEND_OPENCV)
        _net.setInput(np.ascontiguousarray(small.transpose(2, 0, 1)[None]))
        score = _net.forward("1959")[0, 0].copy()
    return cv2.resize(score, (rgb.shape[1], rgb.shape[0]))


def connected(candidate, anchors, radius):
    """Bridge narrow gaps for grouping only. Do not paint the gaps into roots."""
    import cv2
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (radius*2+1,)*2)
    grouped = cv2.dilate(candidate.astype(np.uint8), kernel)
    count, labels = cv2.connectedComponents(grouped, connectivity=8)
    support = np.bincount(labels[anchors & candidate], minlength=count)
    keep = support >= max(2, radius*2)
    keep[0] = False
    return candidate & keep[labels]


def segment(rgb):
    import cv2
    h, w = rgb.shape[:2]
    radius = min(6, max(1, round(min(h, w) / 700)))
    border = max(1, min(h, w)//35)
    rim = np.vstack([a.reshape(-1,3)[::3] for a in
                     (rgb[:border], rgb[-border:], rgb[:, :border], rgb[:, -border:])])
    bg = np.median(rim, axis=0).astype(np.int16)
    spread = np.max(np.abs(rim.astype(np.int16)-bg), axis=1)
    noise = float(np.percentile(spread, 85))
    flat = noise <= 22
    hue, sat, val = cv2.split(cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV))
    green = (hue >= 27) & (hue <= 93) & (sat >= 42) & (val >= 32)
    reasons = ["check_whole_plant"]
    if flat:
        distance = np.max(cv2.absdiff(rgb, tuple(map(int,bg))), axis=2)
        # Infer the backing colour, even for blue or green screens.
        green &= distance > max(12, noise*2)
        possible = distance >= max(7, min(35, noise*1.6 + 2))
        anchors = green
        if green.sum() < 4:
            anchors = distance > max(24, noise*3)
        engine = "背景色差 + 连通区域"
    else:
        reasons.append("complex_background")
        score = saliency(rgb)
        # Neutral thin bright ridges (roots), warm seeds, and pale stems.
        width = min(41, max(9, radius*8+1))
        ridge = cv2.morphologyEx(val, cv2.MORPH_TOPHAT,
                    cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (width, width)))
        root = (val >= 145) & (sat < 100) & ((ridge > 19) | (val >= 190))
        seed = (hue >= 8) & (hue <= 34) & (sat >= 40) & (val >= 105)
        # Salient soil between roots is often one solid blob in a coarse model.
        # Retain local colour evidence instead of filling that silhouette.
        strong = (score >= .52) & (val > 140) & (sat < 95)
        possible = green | root | (seed & (val > 140) & ((score > .09) | (val > 155))) | strong
        anchors = green | (strong & (score > .80))
        engine = "U²-NetP · CPU + 颜色与连通区域"
    if green.sum() < 4:
        reasons.append("no_green_anchor")
    mask = connected(possible, anchors, radius)
    return mask, reasons, engine, flat


def process(source, target, sam=None):
    import cv2
    with Image.open(source, formats=["JPEG","PNG","WEBP","BMP","TIFF"]) as raw:
        if raw.width*raw.height > 80_000_000:
            raise ValueError("oversize")
        oriented = ImageOps.exif_transpose(raw)
        rgb = oriented.convert("RGB")
        alpha = oriented.convert("RGBA").getchannel("A") if "A" in oriented.getbands() or "transparency" in oriented.info else None
    w, h = rgb.size
    # Bound peak memory on large camera photos. Export at oriented source size.
    work = rgb.copy()
    work.thumbnail((4096,4096), Image.Resampling.LANCZOS)
    sample = np.asarray(work)[::8,::8].astype(np.int16)
    r,g,b = sample.transpose(2,0,1)
    from backend import crop_learning
    kind=crop_learning.background(np.asarray(work))
    from backend import root_adapter
    profile=root_adapter.route(np.asarray(work))
    chroma=profile is not None or kind in ('blue','pink') or (kind=='gray' and np.median(g)<236)
    if chroma:
        from backend.rice_matte import specimen
        mask, backing = specimen(np.asarray(work), tags=max(work.size)>1200)
        reasons, engine, flat = ["check_whole_plant"], backing+" · 局部色差", True
    else:
        mask, reasons, engine, flat = segment(np.asarray(work))
    if chroma:
        model=crop_learning.load(kind)
        if model is not None:
            mask=crop_learning.refine(np.asarray(work),mask,model)
            engine += " · 作物边缘学习"
    extra = {}
    sam_mask = None
    if sam is not None:
        inference = work.copy()
        inference.thumbnail((1536,1536))
        proposal, extra = sam.predict(inference)
        if proposal.any():
            sam_mask = cv2.resize(proposal.astype(np.uint8), work.size,
                                  interpolation=cv2.INTER_NEAREST).astype(bool)
            # Keep fine connected roots and seed details where the lower-res model agrees.
            if chroma:
                # A model hit on just one root must not suppress the other plants.
                if not (mask & sam_mask).any():
                    reasons.append("sam3_disagreement")
            elif flat:
                supported = connected(mask, cv2.dilate(sam_mask.astype(np.uint8),
                                      np.ones((5,5),np.uint8)).astype(bool), 2)
                if supported.any():
                    mask = supported
                else:
                    reasons.append("sam3_disagreement")
            else:
                details = connected(mask, sam_mask, 2)
                if not details.any():
                    reasons.append("sam3_disagreement")
                    mask = sam_mask
                else:
                    if details.mean() > max(.25, 2*sam_mask.mean()):
                        halo = cv2.dilate(sam_mask.astype(np.uint8), np.ones((7,7),np.uint8))
                        mask = sam_mask | (details & (halo>0))
                    else:
                        mask = details
            engine = "SAM 3 + " + engine
        else:
            reasons.append("sam3_empty")
    if kind=="gray":
        from backend.gray_adapter import apply_with_version as apply_gray
        refined, gray_ver = apply_gray(np.asarray(work), mask, sam_mask)
        if refined is not mask and gray_ver:
            engine += f" + 灰底外置 {gray_ver}"
        mask=refined
    if profile:
        refined,version=root_adapter.apply_with_version(np.asarray(work),mask)
        if refined is not mask:
            engine += " + "+root_adapter.NAMES[profile]+"细根外置 "+version
        mask=refined
    pixels = mask.astype(np.uint8) * 255
    if work.size != rgb.size:
        pixels = cv2.resize(pixels, (w,h), interpolation=cv2.INTER_NEAREST)
    if alpha is not None:
        pixels[np.asarray(alpha)==0] = 0
    fraction = np.count_nonzero(pixels) / (w*h)
    if fraction < .0005 or fraction > .65:
        reasons.append("uncertain_coverage")
    if not fraction:
        raise NoForeground
    matte = Image.fromarray(pixels)
    stem = source.stem[:64]
    files = {"cutout": stem+"-整株.png", "mask": stem+"-掩膜.png", "image_preview":"preview.jpg"}
    matte.save(target/files["mask"])
    output = rgb.copy()
    output.putalpha(matte if alpha is None else Image.composite(alpha,Image.new("L",rgb.size),matte))
    output.save(target/files["cutout"])
    meta = dict(width=w,height=h,background="近单色" if flat else "复杂",
                engine=engine, foreground_pct=round(fraction*100,3),
                analysis_size=f"{mask.shape[1]} × {mask.shape[0]}")
    meta.update(extra)
    if profile:
        meta["background_code"] = "light_gray" if profile == "gray" else profile
    elif kind == "gray":
        from backend.gray_adapter import applicable
        if applicable(np.asarray(work)):
            meta["background_code"] = "dark_gray"
    for reason in reasons:
        if reason in ("sam3_empty", "sam3_disagreement"):
            meta["fallback_code"] = reason
            break
    work.thumbnail((1280,1280))
    work.save(target/"preview.jpg",quality=88)
    return meta,reasons,files


class NoForeground(Exception):
    pass


class SamUnavailable(Exception):
    pass


class SamSession:
    def __init__(self):
        self.proc = None

    def close(self):
        import subprocess
        proc, self.proc = self.proc, None
        if proc is not None:
            try:
                proc.stdin.close()
                proc.wait(timeout=12)
            except (subprocess.TimeoutExpired, OSError):
                proc.kill()
                proc.wait()
            finally:
                proc.stdout.close()

    def predict(self, image):
        import base64
        import io
        import json
        import subprocess
        from threading import Timer
        root = Path(__file__).resolve().parents[1]
        try:
            if self.proc is None:
                cmd = [root/"local/sam3/env/Scripts/python.exe","-I","-B","-u",
                       root/"backend/sam3_worker.py"]
                self.proc = subprocess.Popen(cmd,cwd=root,stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
            buf = io.BytesIO()
            image.save(buf,format="PNG")
            request = json.dumps({"png":base64.b64encode(buf.getvalue()).decode("ascii")})
            timer = Timer(420,self.proc.kill)
            timer.start()
            try:
                self.proc.stdin.write((request+"\n").encode("ascii"))
                self.proc.stdin.flush()
                reply = json.loads(self.proc.stdout.readline())
            finally:
                timer.cancel()
            if "error" in reply:
                raise SamUnavailable(reply["error"])
            with Image.open(io.BytesIO(base64.b64decode(reply["png"]))) as raw:
                if raw.size != image.size:
                    raise ValueError("mask size")
                mask = np.asarray(raw)>0
            return mask, dict(sam3_counts=json.dumps(reply["counts"]), peak_mib=reply["peak_mib"],
                              checkpoint=reply["checkpoint"], sam3_threshold=.35)
        except Exception as exc:
            self.close()
            raise SamUnavailable from exc




