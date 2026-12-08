"""The converted model against MediaPipe itself, on square 256 x 256 frames (so neither side resizes anything):
   people_masks.py 256 256 < sq.rgb > sq-mp.gray   (MediaPipe, 8-bit)   then   python people_model_check.py people.onnx sq.rgb sq-mp.gray"""
import sys, numpy as np, onnxruntime as ort
s = ort.InferenceSession(sys.argv[1], providers=["CPUExecutionProvider"]); raw = np.fromfile(sys.argv[2], np.uint8).reshape(-1, 256, 256, 3); mp = np.fromfile(sys.argv[3], np.uint8).reshape(-1, 256, 256) / 255.0
worst = 0; flips = 0; tot = 0
for f, m in zip(raw, mp):
    o = s.run(None, {"input_1": (f.astype(np.float32) / 255.0)[None]})[0].reshape(256, 256)
    d = np.abs(o - m); worst = max(worst, d.max()); flips += int(((o > 0.3) != (m > 0.3)).sum()); tot += m.size
print("frames", len(raw), "worst difference", round(float(worst), 5), "(8-bit rounding alone is 0.004)", "| pixels on the other side of 0.3:", flips, "of", tot)
