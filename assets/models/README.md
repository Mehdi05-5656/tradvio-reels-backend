# Models in the repo

## people.onnx: who is in the picture (room hooks)

Used by `src/clip-hook-people.ts` for the room finishing of clip hooks (`src/clip-hook-finish.ts`): per frame, a
plane that is high where a person is, so the event passes behind the people and they stay the footage as filmed.

- **What it is:** MediaPipe Selfie Segmentation, the general model (256 x 256 in, 256 x 256 out), by Google.
  Licence: Apache License 2.0 (https://www.apache.org/licenses/LICENSE-2.0). Unchanged weights, another file format.
- **Where it came from:** `mediapipe/modules/selfie_segmentation/selfie_segmentation.tflite` inside the `mediapipe`
  0.10.21 package from PyPI (sha256 `9ee168ec7c8f2a16c56fe8e1cfbc514974cbbb7e434051b455635f1bd1462f5c`, 249,505 bytes).
- **This file:** sha256 `f9c02d20bfc62a1c2e658c10b151f8fd01e2709d3d21f77138e3c0f8803b365d`, 449,926 bytes, ONNX opset 14.
  Input `input_1` (1, 256, 256, 3), RGB, 0 to 1. Output `activation_10` (1, 1, 256, 256), 0 to 1.

### How it was made (Dec 7 2026; scripts in `scripts/people-model/`)

```
pip install "numpy<2" tensorflow tf2onnx onnx onnxruntime        # tensorflow 2.22.0, tf2onnx 1.17.0, onnx 1.23.2
python -m tf2onnx.convert --tflite selfie_segmentation.tflite --output raw14.onnx --opset 14
python scripts/people-model/people_model_convert.py raw14.onnx assets/models/people.onnx
```

tf2onnx converts everything but MediaPipe's own last layer (`TFL_Convolution2DTransposeBias`: 16 channels at
128 x 128 to 1 channel at 256 x 256). `people_model_convert.py` writes that layer as ONNX's `ConvTranspose` (2 x 2,
stride 2, with its bias). With opset 13 the eleven `HardSwish` layers are left unconverted too: use 14.

### How it was checked

1. **Against MediaPipe itself, nothing resized** (60 frames of four room clips at 256 x 256;
   `people_masks.py 256 256` for MediaPipe, then `people_model_check.py`): the worst difference on any pixel is
   0.00395, which is the 8-bit rounding of MediaPipe's side (1/255 = 0.0039).
2. **As the server runs it** (`src/clip-hook-people.ts`: onnxruntime-web in a child process, MediaPipe's two
   resizes done in code) against MediaPipe on the frames the finishing feeds it (180 x 320, 90 frames of each of
   four room clips): 0.01 to 0.07 % of the person pixels fall on the other side of the finishing's threshold (0.3);
   mean difference 0.0002 to 0.0007. About 1.1 s for a clip's opening.
3. **Through the finishing**, all 15 room takes of the test rounds, MediaPipe's outline against the server's: the
   same verdict on every take, the patch within 0.02 points, the finished openings 47.8 to 54.5 dB apart.

Records: `docs/clipping-studio/HOOKS_IN_RUN.md` section 26 (the tradvio-ops repo).
