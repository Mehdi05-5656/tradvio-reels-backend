"""The people in each frame, for the backend's room finishing run locally (finish-room-node.ts): small rgb24 frames
in on stdin, one plane per frame out on stdout (0 to 255, high where a person is). The same model and settings as
steady_room.py (MediaPipe selfie segmentation, general model for an upright picture).
  python people_masks.py <w> <h> < frames.rgb > masks.gray"""
import sys, numpy as np, mediapipe as mp
w, h = int(sys.argv[1]), int(sys.argv[2]); raw = sys.stdin.buffer.read(); n = len(raw) // (w * h * 3)
seg = mp.solutions.selfie_segmentation.SelfieSegmentation(model_selection=1 if w > h else 0)
out = bytearray()
for i in range(n):
    f = np.frombuffer(raw, np.uint8, w * h * 3, i * w * h * 3).reshape(h, w, 3)
    out += (np.clip(seg.process(np.ascontiguousarray(f)).segmentation_mask, 0, 1) * 255).astype(np.uint8).tobytes()
sys.stdout.buffer.write(bytes(out))
