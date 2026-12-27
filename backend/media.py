from pathlib import Path
from fractions import Fraction

import numpy as np
from PIL import Image, ImageOps

FORMATS = {".mp4": "mov", ".mov": "mov", ".m4v": "mov", ".mkv": "matroska",
           ".webm": "matroska", ".avi": "avi"}
IMAGES = {".jpg", ".jpeg", ".png", ".bmp", ".webp", ".tif", ".tiff"}


def photo(source: Path, target: Path):
    with Image.open(source, formats=["JPEG", "PNG", "BMP", "WEBP", "TIFF"]) as raw:
        if raw.width * raw.height > 80_000_000:
            raise ValueError("oversize")
        image = ImageOps.exif_transpose(raw).convert("RGB")
    width, height = image.size
    image.thumbnail((1280, 1280))
    image.save(target / "preview.jpg", quality=84)
    image.thumbnail((800, 800))
    gray = np.asarray(image.convert("L"), dtype=np.float32)
    lap = (gray[2:, 1:-1] + gray[:-2, 1:-1] + gray[1:-1, 2:]
           + gray[1:-1, :-2] - 4 * gray[1:-1, 1:-1])
    score = round(float(lap.var()), 2) if lap.size else 0
    return ({"width": width, "height": height, "blur_score": score},
            ["possible_blur"] if score < 60 else [], {"image_preview": "preview.jpg"})


def video(source: Path, target: Path):
    import av

    # Force a local container demuxer. Do not interpret playlists or external URLs.
    with source.open("rb") as f, av.open(f, format=FORMATS[source.suffix.lower()],
                                        options={"protocol_whitelist": "pipe"}) as reader:
        stream = reader.streams.video[0]
        w, h = stream.cctx.width, stream.cctx.height
        scale = min(1, 854 / w, 480 / h)
        width, height = [max(2, int(n * scale) // 2 * 2) for n in (w, h)]
        meta = dict(width=w, height=h, codec=stream.codec_context.name,
                    duration_s=reader.duration / av.time_base if reader.duration else None,
                    fps=float(stream.average_rate) if stream.average_rate else None)
        count = 0
        with av.open(str(target / "preview.mp4"), "w") as writer:
            out = writer.add_stream("libx264", rate=12)
            out.cctx.width, out.cctx.height, out.cctx.pix_fmt = width, height, "yuv420p"
            out.cctx.options = {"crf": "29", "preset": "veryfast"}
            for i, frame in enumerate(reader.decode(stream)):
                t = frame.time if frame.time is not None else i / (meta["fps"] or 30)
                if i == 0:
                    start = t
                    frame.to_image().save(target / "frame.jpg", quality=88)
                until = min(360, max(1, round((t - start) * 12) + 1))
                if until <= count:
                    continue
                small = frame.reformat(width=width, height=height, format="yuv420p")
                small.pts = None
                while count < until:
                    small.pts = count
                    small.time_base = Fraction(1, 12)
                    writer.mux(out.encode(small))
                    count += 1
                if count >= 360:
                    break
            if not count:
                raise ValueError("empty")
            writer.mux(out.encode())
        with av.open(str(target / "preview.mp4")) as check:
            next(check.decode(video=0))
        meta["preview_seconds"] = round(count / 12, 3)
        return meta, [], {"frame": "frame.jpg", "video_preview": "preview.mp4"}

