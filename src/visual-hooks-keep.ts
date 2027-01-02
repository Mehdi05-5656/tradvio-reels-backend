// Visual hooks: keep the person's own picture wherever the effect changed nothing. The engine hands back the whole
// picture re-made at 480p; only the part that really changed (the feet, the floating plant) is taken from it, softly
// blended into the original pixels, so the face, the lips and the room stay the real ones.
//
// Ported from the R&D script (ugc-lab/footify/keep.py, Jan 1 2027) without OpenCV: ffmpeg decodes, scales and encodes,
// plain TypeScript works out the mask at a small size and blends the full frames. It all runs in a worker thread (pixel
// work on the main thread froze the server in Dec 2026), one frame at a time, so memory stays small.
import { Worker } from "node:worker_threads";

export type KeepJob = { source: string; result: string; out: string; frames: number; w: number; h: number; fps?: number; ffmpeg?: string; nice?: number | null };
/** `share`: how much of each frame came from the engine, 0 to 1. */
export type KeepResult = { frames: number; share: number[]; average: number; max: number };

/** The pass itself. SELF-CONTAINED ON PURPOSE: its text is what the worker thread runs (`keepPass.toString()`), so it may
 *  use nothing from this file or its imports; `spawnFn` is handed in. */
export async function keepPass(c: KeepJob, spawnFn: any): Promise<KeepResult> {
  const { w, h, frames: N } = c, fps = c.fps ?? 24, bin = c.ffmpeg ?? "ffmpeg";
  // every ffmpeg started, so that none is left waiting when the pass stops half way
  const children: any[] = [], stopAll = () => { for (const x of children) if (x.exitCode == null) x.kill("SIGKILL"); };
  const run = (args: string[], stdio: any[]) => { const x = c.nice != null ? spawnFn("nice", ["-n", String(c.nice), bin, ...args], { stdio }) : spawnFn(bin, args, { stdio }); children.push(x); return x; };
  const ended = (child: any, what: string) => { let err = ""; child.stderr.on("data", (b: any) => { err = (err + b).slice(-2000); });
    const p = new Promise<void>((ok, bad) => { child.on("error", bad); child.on("close", (code: number) => (code === 0 ? ok() : bad(new Error(`${what} ffmpeg ${code}: ${err.slice(-300)}`)))); }); p.catch(() => undefined); return p; };
  // every frame of a file as raw bytes, one at a time; a file a frame or two short holds its last one
  const read = async function* (file: string, vf: string, pix: string, size: number): AsyncGenerator<Uint8Array> {
    const child = run(["-v", "error", "-nostdin", "-threads", "2", "-i", file, "-an", "-vf", vf, "-frames:v", String(N), "-f", "rawvideo", "-pix_fmt", pix, "-"], ["ignore", "pipe", "pipe"]);
    const done = ended(child, "read");
    let buf = new Uint8Array(size), at = 0, n = 0, last: Uint8Array | null = null;
    try {
      for await (const chunk of child.stdout) {
        for (let o = 0; o < chunk.length;) { const t = Math.min(size - at, chunk.length - o); buf.set(chunk.subarray(o, o + t), at); at += t; o += t; if (at === size) { last = buf; n++; yield buf; buf = new Uint8Array(size); at = 0; } }
      }
      await done;
    } finally { child.kill("SIGKILL"); }
    if (!last || N - n > 3) throw new Error(`short video: ${n} of ${N} frames`);
    for (; n < N; n++) yield last;
  };

  try {
  // --- the mask, worked out at 360 on the short side (k: that size against the 720 the numbers were found at)
  const k = 0.5, s = 360 / Math.min(w, h), mw = Math.max(2, Math.round(w * s)), mh = Math.max(2, Math.round(h * s)), P = mw * mh;
  const lin = new Float32Array(256); for (let i = 0; i < 256; i++) { const v = i / 255; lin[i] = v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }
  const root = new Float32Array(4097); for (let i = 0; i <= 4096; i++) { const t = i / 4096; root[i] = t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116; }
  const lab = (rgb: Uint8Array) => { const o = new Float32Array(P * 3);
    for (let i = 0, j = 0; i < P; i++, j += 3) { const r = lin[rgb[j]], g = lin[rgb[j + 1]], b = lin[rgb[j + 2]];
      const x = root[Math.min(4096, ((0.412453 * r + 0.35758 * g + 0.180423 * b) / 0.950456) * 4096) | 0], y = root[((0.212671 * r + 0.71516 * g + 0.072169 * b) * 4096) | 0], z = root[Math.min(4096, ((0.019334 * r + 0.119193 * g + 0.950227 * b) / 1.088754) * 4096) | 0];
      o[j] = (116 * y - 16) * 2.55; o[j + 1] = 500 * (x - y); o[j + 2] = 200 * (y - z); }
    return o; };
  const apart = (a: Float32Array, b: Float32Array) => { const d = new Float32Array(P); for (let i = 0, j = 0; i < P; i++, j += 3) d[i] = Math.sqrt((0.6 * (a[j] - b[j])) ** 2 + (1.4 * (a[j + 1] - b[j + 1])) ** 2 + (1.4 * (a[j + 2] - b[j + 2])) ** 2); return d; };
  // grow a shape by a disc of radius r (running sums along each row); shrinking is growing what is outside it
  const grow = (m: Uint8Array, r: number) => { const sum = new Int32Array((mw + 1) * mh), o = new Uint8Array(P);
    for (let y = 0; y < mh; y++) for (let x = 0, q = y * (mw + 1); x < mw; x++, q++) sum[q + 1] = sum[q] + m[y * mw + x];
    for (let dy = -Math.floor(r); dy <= r; dy++) { const half = Math.floor(Math.sqrt(r * r - dy * dy));
      for (let y = Math.max(0, -dy); y < Math.min(mh, mh - dy); y++) { const q = (y + dy) * (mw + 1), p = y * mw; for (let x = 0; x < mw; x++) if (!o[p + x] && sum[q + Math.min(mw, x + half + 1)] > sum[q + Math.max(0, x - half)]) o[p + x] = 1; } }
    return o; };
  const not = (m: Uint8Array) => { const o = new Uint8Array(P); for (let i = 0; i < P; i++) o[i] = m[i] ? 0 : 1; return o; };
  const shrink = (m: Uint8Array, r: number) => not(grow(not(m), r));
  const sig = 5 * k, rad = Math.ceil(sig * 3), ker = Array.from({ length: 2 * rad + 1 }, (_, i) => Math.exp(-((i - rad) ** 2) / (2 * sig * sig))), ks = ker.reduce((a, b) => a + b, 0);
  const soften = (m: Uint8Array) => { const t = new Float32Array(P), o = new Uint8Array(P);
    for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) { let v = 0; for (let i = -rad; i <= rad; i++) v += ker[i + rad] * m[y * mw + Math.max(0, Math.min(mw - 1, x + i))]; t[y * mw + x] = v / ks; }
    for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) { let v = 0; for (let i = -rad; i <= rad; i++) v += ker[i + rad] * t[Math.max(0, Math.min(mh - 1, y + i)) * mw + x]; o[y * mw + x] = Math.round((v / ks) * 255); }
    return o; };
  const maskOf = (ds: Float32Array[]) => { const d = new Float32Array(P); for (const q of ds) for (let i = 0; i < P; i++) if (q[i] > d[i]) d[i] = q[i];
    let strong = new Uint8Array(P); for (let i = 0; i < P; i++) strong[i] = d[i] > 26 ? 1 : 0;
    strong = grow(shrink(strong, 5 * k), 5 * k) as any;
    // the faint change joined to a strong one counts too; specks do not
    const seen = new Uint8Array(P), m = new Uint8Array(P), stack = new Int32Array(P);
    for (let i = 0; i < P; i++) { if (!strong[i] || seen[i] || !(d[i] > 11)) continue;
      let top = 0, n = 0; const part: number[] = []; stack[top++] = i; seen[i] = 1;
      while (top) { const p = stack[--top]; part.push(p); n++; const x = p % mw, y = (p / mw) | 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= mw || Y >= mh) continue; const q = Y * mw + X; if (!seen[q] && d[q] > 11) { seen[q] = 1; stack[top++] = q; } } }
      if (n > 2500 * k * k) for (const p of part) m[p] = 1; }
    return soften(grow(shrink(grow(m, 16 * k), 16 * k), 9 * k)); };
  const small = `fps=${fps},scale=${mw}:${mh}:flags=area:in_color_matrix=bt709:in_range=tv,format=rgb24,gblur=sigma=${(3.2 * k).toFixed(2)}`;
  const a1 = read(c.source, small, "rgb24", P * 3), b1 = read(c.result, small, "rgb24", P * 3);
  const masks: Uint8Array[] = []; let before: Float32Array | null = null, now: Float32Array | null = null;
  for (let i = 0; i < N; i++) { const [x, y] = await Promise.all([a1.next(), b1.next()]); const next = apart(lab(x.value), lab(y.value));
    // a pixel counts if it changed in this frame or its neighbours, so the edge never flickers
    if (now) masks.push(maskOf(before ? [before, now, next] : [now, next])); before = now; now = next; }
  masks.push(maskOf(before ? [before, now!] : [now!]));
  await Promise.all([a1.next(), b1.next()]);

  // --- the blend, at full size, on the brightness and the two colour planes as they are stored (no conversion)
  const cw = w >> 1, ch = h >> 1, Y = w * h, C = cw * ch, size = Y + 2 * C;
  const full = (f: string) => `fps=${fps},${f}setsar=1,format=yuv420p`;
  const a2 = read(c.source, full(""), "yuv420p", size), b2 = read(c.result, full(`scale=${w}:${h}:flags=lanczos,`), "yuv420p", size);
  const enc = run(["-v", "error", "-nostdin", "-y", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", `${w}x${h}`, "-r", String(fps), "-i", "-", "-c:v", "libx264", "-preset", "veryfast", "-threads", "2", "-crf", "12", "-colorspace", "bt709", "-color_trc", "bt709", "-color_primaries", "bt709", "-color_range", "tv", "-movflags", "+faststart", c.out], ["pipe", "ignore", "pipe"]);
  const wrote = ended(enc, "write"); enc.stdin.on("error", () => undefined);
  const axis = (n: number, m: number) => { const i0 = new Int32Array(n), f = new Float32Array(n); for (let i = 0; i < n; i++) { const p = Math.max(0, Math.min(m - 1, ((i + 0.5) * m) / n - 0.5)); i0[i] = Math.min(m - 2, p | 0); f[i] = p - i0[i]; } return { i0, f }; };
  const planes = [{ at: 0, w, h, x: axis(w, mw), y: axis(h, mh) }, { at: Y, w: cw, h: ch, x: axis(cw, mw), y: axis(ch, mh) }, { at: Y + C, w: cw, h: ch, x: axis(cw, mw), y: axis(ch, mh) }];
  const share: number[] = [], soft = new Float32Array(Y);
  {
    for (let i = 0; i < N; i++) {
      const [x, y] = await Promise.all([a2.next(), b2.next()]), src = x.value as Uint8Array, gen = y.value as Uint8Array, m = masks[i], out = new Uint8Array(size);
      let all = 0; for (let j = 0; j < P; j++) all += m[j]; share.push(all / 255 / P);
      for (const p of planes) {
        const n = p.w * p.h; let ring = 0, off = 0;
        for (let yy = 0, q = 0; yy < p.h; yy++) { const r0 = p.y.i0[yy] * mw, fy = p.y.f[yy];
          for (let xx = 0; xx < p.w; xx++, q++) { const c0 = r0 + p.x.i0[xx], fx = p.x.f[xx], t = m[c0] + (m[c0 + 1] - m[c0]) * fx, b = m[c0 + mw] + (m[c0 + mw + 1] - m[c0 + mw]) * fx, v = (t + (b - t) * fy) / 255;
            soft[q] = v; if (v > 0.02 && v < 0.5) { ring++; off += src[p.at + q] - gen[p.at + q]; } } }
        // the same colour where the two meet
        const fix = ring > n * 0.0005 ? Math.max(-8, Math.min(8, off / ring)) : 0;
        for (let q = 0, o = p.at; q < n; q++, o++) { const v = soft[q]; if (v <= 0) out[o] = src[o]; else { const z = src[o] * (1 - v) + (gen[o] + fix) * v; out[o] = z < 0 ? 0 : z > 255 ? 255 : Math.round(z); } }
      }
      if (!enc.stdin.write(out)) await Promise.race([new Promise((r) => enc.stdin.once("drain", r)), wrote]);
    }
    enc.stdin.end(); await wrote; await Promise.all([a2.next(), b2.next()]);
  }
  return { frames: N, share, average: share.reduce((a, b) => a + b, 0) / N, max: Math.max(...share) };
  } finally { stopAll(); }
}

/** The pass in a worker thread of its own; never on the server's main thread. */
export function keepOriginal(job: KeepJob, o: { timeoutMs?: number } = {}): Promise<KeepResult> {
  const code = `const { parentPort, workerData } = require("node:worker_threads"); const { spawn } = require("node:child_process");
const children = []; const start = (...a) => { const x = spawn(...a); children.push(x); return x; };
parentPort.once("message", () => { for (const x of children) x.kill("SIGKILL"); });
(${keepPass.toString()})(workerData, start).then((value) => parentPort.postMessage({ ok: true, value }), (e) => parentPort.postMessage({ ok: false, error: String(e && e.message || e) }));`;
  return new Promise((done, fail) => {
    const w = new Worker(code, { eval: true, workerData: job, resourceLimits: { maxOldGenerationSizeMb: 512 } });
    const timer = setTimeout(() => { fail(new Error("the pixel step took too long")); w.postMessage("stop"); setTimeout(() => void w.terminate(), 2000).unref(); }, o.timeoutMs ?? 5 * 60_000);
    w.once("message", (m: any) => { clearTimeout(timer); void w.terminate(); if (m.ok) done(m.value); else fail(new Error(m.error)); });
    w.once("error", (e) => { clearTimeout(timer); fail(e); });
    w.once("exit", (code) => { clearTimeout(timer); fail(new Error(`the pixel step stopped (exit ${code})`)); });
  });
}
