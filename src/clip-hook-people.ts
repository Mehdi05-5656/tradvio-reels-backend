// The people in each frame of a clip's opening, for the room finishing (clip-hook-finish.ts, People).
//
// THE MODEL is MediaPipe's selfie segmentation (the general one, 256 x 256, Apache-2.0): the same file the R&D
// finishing used on every take the owner judged (docs/clipping-studio/bakeoff/rooms/steady_room.py). It is in the
// repo as assets/models/people.onnx (450 KB), converted once from MediaPipe 0.10.21's own file; how, and the check
// against MediaPipe itself (the same numbers to 8-bit rounding on 60 frames), is in assets/models/README.md.
//
// HOW IT RUNS: onnxruntime-web (WebAssembly, one thread) in a CHILD process of its own, started for one hook and gone
// after it. Chosen over the native runtime (onnxruntime-node) on Dec 7 2026, both measured on the same 90 frames:
//   - the native one is 300 MB, and on a Linux server its install script fetches GPU libraries from another registry
//     unless told not to; the WebAssembly one has no install script and no native code;
//   - the same .wasm runs on the Mac and on the server, so what was checked here is what runs there;
//   - about 6 ms a frame against 4 ms (0.6 s against 0.4 s for an opening): no difference that matters.
// In a child because the runtime keeps about 200 MB once loaded and would do its work on the server's main thread:
// a child gives the memory back, keeps the API's thread free, and a fault in it is a failed hook, not a restart.
// The child gets the frames on stdin and nothing of the server's environment but PATH.
//
// SIZES, as MediaPipe does them (so the outline is the one the takes were judged with):
//   in:  the frame to 256 x 256 without keeping its shape, bilinear from the picture's corner (dst x reads src
//        x * w / 256), black beyond the edge, 8-bit (ImageToTensorCalculator, OpenCV path, BORDER_ZERO);
//   out: the 256 x 256 plane back to the frame's size, bilinear by pixel centres (cv::resize, INTER_LINEAR).
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { People } from "./clip-hook-finish.js";

type Env = Record<string, string | undefined>;
export const PEOPLE = { side: 256, timeout_ms: 120_000, model: "assets/models/people.onnx", runtime: "onnxruntime-web" };
export const peopleModelPath = (env: Env = process.env) => env.STUDIO_PEOPLE_MODEL || resolve(process.cwd(), PEOPLE.model);

/** A frame (rgb24, w x h) as the model's input (rgb24, 256 x 256), MediaPipe's way. */
export function toModel(rgb: Uint8Array, w: number, h: number, S: number = PEOPLE.side): Uint8Array {
  const out = new Uint8Array(S * S * 3), at = (x: number, y: number, c: number) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : rgb[(y * w + x) * 3 + c]);
  for (let y = 0; y < S; y++) { const sy = (y * h) / S, y0 = Math.floor(sy), fy = sy - y0;
    for (let x = 0; x < S; x++) { const sx = (x * w) / S, x0 = Math.floor(sx), fx = sx - x0, o = (y * S + x) * 3;
      for (let c = 0; c < 3; c++) out[o + c] = Math.round((at(x0, y0, c) * (1 - fx) + at(x0 + 1, y0, c) * fx) * (1 - fy) + (at(x0, y0 + 1, c) * (1 - fx) + at(x0 + 1, y0 + 1, c) * fx) * fy); } }
  return out;
}
/** The model's answer (256 x 256, 0 to 1) at the frame's size, MediaPipe's way. */
export function fromModel(m: Float32Array, w: number, h: number, S: number = PEOPLE.side): Float32Array {
  const out = new Float32Array(w * h), lim = (v: number) => (v < 0 ? 0 : v > S - 1 ? S - 1 : v);
  for (let y = 0; y < h; y++) { const sy = Math.max(0, ((y + 0.5) * S) / h - 0.5), y0 = Math.floor(sy), fy = sy - y0, r0 = lim(y0) * S, r1 = lim(y0 + 1) * S;
    for (let x = 0; x < w; x++) { const sx = Math.max(0, ((x + 0.5) * S) / w - 0.5), x0 = Math.floor(sx), fx = sx - x0, c0 = lim(x0), c1 = lim(x0 + 1);
      out[y * w + x] = (m[r0 + c0] * (1 - fx) + m[r0 + c1] * fx) * (1 - fy) + (m[r1 + c0] * (1 - fx) + m[r1 + c1] * fx) * fy; } }
  return out;
}

/** What the child runs (node -e): the model over n frames of 256 x 256 rgb24 from stdin, n planes of float32 to stdout. */
export const PEOPLE_CHILD = `
const ort = require(${JSON.stringify(PEOPLE.runtime)}), fs = require("fs");
ort.env.wasm.numThreads = 1; ort.env.logLevel = "error";
const model = process.argv[1], S = Number(process.argv[2]), n = Number(process.argv[3]);
(async () => {
  const parts = []; for await (const c of process.stdin) parts.push(c);
  const raw = Buffer.concat(parts); if (raw.length !== n * S * S * 3) throw new Error("frames: " + raw.length + " bytes for " + n);
  const s = await ort.InferenceSession.create(fs.readFileSync(model)), name = s.inputNames[0], answer = s.outputNames[0];
  const out = Buffer.alloc(n * S * S * 4), x = new Float32Array(S * S * 3);
  for (let i = 0; i < n; i++) {
    const o = i * S * S * 3; for (let q = 0; q < x.length; q++) x[q] = raw[o + q] / 255;
    const d = (await s.run({ [name]: new ort.Tensor("float32", x, [1, S, S, 3]) }))[answer].data;
    if (d.length !== S * S) throw new Error("answer: " + d.length + " numbers");
    Buffer.from(d.buffer, d.byteOffset, d.byteLength).copy(out, i * S * S * 4);
  }
  process.stdout.write(out);
})().catch((e) => { process.stderr.write(String((e && e.stack) || e)); process.exitCode = 1; });
`;

export type PeopleOpts = { env?: Env; /** the model file (default assets/models/people.onnx) */ model?: string; /** the node to run (default this one) */ node?: string; /** where node_modules is (default the server's folder) */ cwd?: string; timeoutMs?: number };

/** The model over frames already at its size; one child process for all of them. */
export function runPeopleModel(input: Buffer, n: number, o: PeopleOpts = {}): Promise<Buffer> {
  const S = PEOPLE.side, model = o.model ?? peopleModelPath(o.env);
  return new Promise((done, fail) => {
    if (!existsSync(model)) return fail(new Error(`clip-hook-people: the model file is missing (${model})`));
    const c = spawn(o.node ?? process.execPath, ["-e", PEOPLE_CHILD, model, String(S), String(n)], { cwd: o.cwd ?? process.cwd(), env: { PATH: process.env.PATH ?? "" }, stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [], err: Buffer[] = []; let over = false;
    const timer = setTimeout(() => { over = true; c.kill("SIGKILL"); }, o.timeoutMs ?? PEOPLE.timeout_ms);
    c.stdout.on("data", (b) => out.push(b)); c.stderr.on("data", (b) => err.push(b));
    c.on("error", (e) => { clearTimeout(timer); fail(new Error(`clip-hook-people: could not start (${e.message})`)); });
    c.on("close", (code) => {
      clearTimeout(timer); const all = Buffer.concat(out);
      if (over) return fail(new Error("clip-hook-people: timed out"));
      if (code !== 0 || all.length !== n * S * S * 4) return fail(new Error(`clip-hook-people: ${code !== 0 ? `exit ${code}` : `${all.length} bytes for ${n} frames`} ${Buffer.concat(err).toString().replace(/\s+/g, " ").slice(0, 300)}`.trim()));
      done(all);
    });
    c.stdin.on("error", () => undefined); c.stdin.end(input);
  });
}

/** The server's People: who is in each frame (0 to 1, high where a person is), at the frames' own size. */
export function peopleOutline(o: PeopleOpts = {}): People {
  return async (frames, w, h) => {
    const S = PEOPLE.side, n = frames.length; if (!n) return [];
    const breathe = () => new Promise<void>((r) => setImmediate(r));   // the resizing is plain code on the server's thread: in short stretches
    const input = Buffer.allocUnsafe(n * S * S * 3);
    for (let i = 0; i < n; i++) { input.set(toModel(frames[i], w, h), i * S * S * 3); if (i % 8 === 7) await breathe(); }
    const raw = await runPeopleModel(input, n, o), out: Float32Array[] = [];
    for (let i = 0; i < n; i++) {
      const m = new Float32Array(S * S); new Uint8Array(m.buffer).set(raw.subarray(i * S * S * 4, (i + 1) * S * S * 4));
      out.push(fromModel(m, w, h)); if (i % 8 === 7) await breathe();
    }
    return out;
  };
}
