"""A single local CUDA model serving one workspace queue over private pipes."""
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
ADAPTER = ROOT/"local/sam3/sam3-native-adapter"
WEIGHT = ROOT/"sam3.pt"
EXPECTED = "9999e2341ceef5e136daa386eecb55cb414446a00ac2b55eb2dfd2f7c3cf8c9e"
PROMPTS = ("rice seedling", "plant", "roots")


def load():
    os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1")
    with WEIGHT.open("rb") as stream:
        if hashlib.file_digest(stream,"sha256").hexdigest() != EXPECTED:
            raise ValueError("wrong checkpoint")
    sys.path.insert(0,str(ADAPTER))
    from streaming_backend import StreamingSam3Backend
    model = StreamingSam3Backend(device="cuda:0",checkpoint=WEIGHT,batch_size=1)
    model.processor.confidence_threshold = .35
    return model


def predict(model, request):
    from PIL import Image
    from core import decode
    import numpy as np
    image = Image.open(io.BytesIO(base64.b64decode(request["png"]))).convert("RGB")
    model.torch.cuda.reset_peak_memory_stats()
    combined = np.zeros((image.height,image.width),dtype=bool)
    counts = {}
    for prompt in PROMPTS:
        proposals = model.text(image,prompt)
        count = 0
        for item in proposals:
            mask = decode(item["rle"])
            if .0 < mask.mean() <= .85:
                combined |= mask
                count += 1
        counts[prompt] = count
    result = io.BytesIO()
    Image.fromarray(combined.astype(np.uint8)*255).save(result,format="PNG")
    return dict(png=base64.b64encode(result.getvalue()).decode("ascii"), counts=counts,
                peak_mib=round(model.torch.cuda.max_memory_allocated()/2**20),
                checkpoint=model.identity["checkpoint_sha256"])


def main():
    replies = sys.stdout
    sys.stdout = sys.stderr
    model = None
    for line in sys.stdin:
        try:
            if model is None:
                model = load()
            result = predict(model,json.loads(line))
        except Exception as exc:
            import traceback
            traceback.print_exc()
            result = {"error":type(exc).__name__}
        print(json.dumps(result),file=replies,flush=True)
        if "error" in result:
            return


if __name__=="__main__":
    main()
