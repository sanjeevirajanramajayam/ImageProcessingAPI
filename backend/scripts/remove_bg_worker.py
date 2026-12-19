import json
import sys
from PIL import Image
from rembg import new_session, remove

# Load the ONNX segmentation model once at worker startup.
session = new_session("u2net")

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    try:
        job = json.loads(line)
        input_image = Image.open(job["input"])
        output_image = remove(input_image, session=session)
        output_image.save(job["output"], format="PNG")
        sys.stdout.write(json.dumps({"ok": True}) + "\n")
        sys.stdout.flush()
    except Exception as exc:
        sys.stdout.write(json.dumps({"ok": False, "error": str(exc)}) + "\n")
        sys.stdout.flush()
