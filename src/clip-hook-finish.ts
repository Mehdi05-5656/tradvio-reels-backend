// Clip hooks: the finishing. An engine's take of a clip's first seconds, with one far event added, is put into the
// clip so that the clip stays the ORIGINAL footage and only the event comes from the engine.
//
// Why it is built this way (docs/clipping-studio/BAKEOFF.md §7-§9, Dec 6 2026): the owner rejected two earlier
// finishings. Showing the engine's whole frame with the people pasted back looked like "a cheap filter"; cutting
// the event out frame by frame was "buggy, fitted weirdly, flickery". What held up:
//   - ONE time offset, ONE position shift and ONE colour gain per channel for the whole take, never per frame;
//   - the event is followed through time as one thing: only the strongest track of change over the whole take is
//     let in, so a watermark the engine smudged or a building edge a pixel off never is;
//   - it is let in through one soft patch, held over neighbouring frames, grown well past the thing and blurred
//     wide in space and time, so its edge lies in open sky and moves smoothly;
//   - a take whose patch would pass 40 % of the picture, or a quarter of it on average, is refused: the engine
//     redrew the scene.
// The analysis runs on small frames in plain code; ffmpeg does the decoding, the lining up and the merge.
// A port of clipping-studio-rnd/steady.py (kept in docs/clipping-studio/bakeoff), minus its person model: on the
// bake-off's open-sky clips the two gave the same patches, and a crowded street is refused instead of patched.
import { spawn } from "node:child_process";
import { writeFile, rm } from "node:fs/promises";

/** Can this finishing put a ROOM hook into a clip? Not yet (Dec 7 2026). A room event passes behind the people, so
 *  the finishing must keep them as filmed (a person outline), undo the engine's small zoom as well as its shift, and
 *  guard fixed overlays, as the R&D finishing does (docs/clipping-studio/bakeoff/rooms/steady_room.py, HOOKS_IN_RUN.md
 *  sections 15 to 19). Until that is ported and tested here, room hooks are not offered at all, whatever the
 *  environment says: a room hook finished the sky way would paste the engine's people over the real ones. */
export const ROOM_FINISHING = false;
export type Zone = { x0: number; y0: number; x1: number; y1: number }; // fractions of the picture; where the event may be
export type FinishStats = {
  frames: number; take_fps: number; time_offset_s: number; shift_px: [number, number]; gains: [number, number, number];
  patch_mean_pct: number; patch_peak_pct: number; patch_biggest_step_pct: number;
};
export type FinishResult = { ok: true; stats: FinishStats } | { ok: false; reason: "redrawn" | "no_event" | "too_short"; stats: Partial<FinishStats> };
export const FINISH = { analysis_short_side: 180, seed_threshold: 22, min_area: 0.0004, track_keep: 0.4, hold: 4, grow: 0.045, blur: 0.03, time_sigma: 2.5, gain: 1.6, max_share_pct: 40, max_mean_pct: 25, min_share_pct: 0.15, tail_frames: 20, max_shift_px: 8 };

// ---------------------------------------------------------------------------------------------------
// Small-picture maths (pure; tested in tests/clip-hook-finish.test.ts)
// ---------------------------------------------------------------------------------------------------
type F32 = Float32Array;
/** Separable Gaussian blur of one plane, edges repeated. */
export function blur(src: F32, w: number, h: number, sigma: number): F32 {
  if (!(sigma > 0)) return src.slice();
  const r = Math.max(1, Math.ceil(sigma * 3)), k = new Float32Array(2 * r + 1); let sum = 0;
  for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-0.5 * (i / sigma) ** 2); sum += k[i + r]; }
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let a = 0; for (let i = -r; i <= r; i++) { const xx = x + i < 0 ? 0 : x + i >= w ? w - 1 : x + i; a += src[y * w + xx] * k[i + r]; } tmp[y * w + x] = a; }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let a = 0; for (let i = -r; i <= r; i++) { const yy = y + i < 0 ? 0 : y + i >= h ? h - 1 : y + i; a += tmp[yy * w + x] * k[i + r]; } out[y * w + x] = a; }
  return out;
}
/** Luma of an rgb24 frame. */
export function gray(rgb: Uint8Array, n: number): F32 { const g = new Float32Array(n); for (let i = 0; i < n; i++) g[i] = 0.299 * rgb[3 * i] + 0.587 * rgb[3 * i + 1] + 0.114 * rgb[3 * i + 2]; return g; }
/** CIE Lab in OpenCV's 8-bit scale (L 0-255, a and b around 128), three planes. */
export function lab(rgb: F32[] | Uint8Array, n: number): [F32, F32, F32] {
  const L = new Float32Array(n), A = new Float32Array(n), B = new Float32Array(n);
  const lin = (v: number) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const planar = Array.isArray(rgb);
  for (let i = 0; i < n; i++) {
    const r = lin(planar ? (rgb as F32[])[0][i] : (rgb as Uint8Array)[3 * i]), g = lin(planar ? (rgb as F32[])[1][i] : (rgb as Uint8Array)[3 * i + 1]), b = lin(planar ? (rgb as F32[])[2][i] : (rgb as Uint8Array)[3 * i + 2]);
    const X = (0.412453 * r + 0.35758 * g + 0.180423 * b) / 0.950456, Y = 0.212671 * r + 0.71516 * g + 0.072169 * b, Z = (0.019334 * r + 0.119193 * g + 0.950227 * b) / 1.088754;
    const fx = f(X), fy = f(Y), fz = f(Z);
    L[i] = (Y > 0.008856 ? 116 * fy - 16 : 903.3 * Y) * 2.55; A[i] = 500 * (fx - fy) + 128; B[i] = 200 * (fy - fz) + 128;
  }
  return [L, A, B];
}
const median = (v: F32) => { const s = Float32Array.from(v).sort(); return s[s.length >> 1]; };
/** The take's time offset against the clip: the one that lines the pictures up best over the whole window. */
export function bestOffset(clip: F32[], take: F32[], takeFps: number, step = 3): number {
  let best = 0, bestCost = Infinity;
  for (let k = -6; k <= 6; k++) {
    const off = k / 60; let tot = 0, cnt = 0;
    for (let i = 0; i < clip.length; i += step) {
      const j = Math.round((i / 30 + off) * takeFps); if (j < 0 || j >= take.length) continue;
      const a = clip[i], b = take[j], d = new Float32Array(Math.ceil(a.length / 4)); for (let p = 0, q = 0; p < a.length; p += 4, q++) d[q] = Math.abs(b[p] - a[p]);
      tot += median(d); cnt++;
    }
    const cost = cnt ? tot / cnt : Infinity;
    if (cost < bestCost - 1e-9 || (Math.abs(cost - bestCost) <= 1e-9 && Math.abs(off) < Math.abs(best))) { bestCost = cost; best = off; }
  }
  return best;
}
/** How far the take's picture sits from the clip's, in small pixels (x, y): take(x + dx) ~ clip(x). Whole-pixel search, refined. */
export function findShift(clip: F32, take: F32, w: number, h: number, reach = 3): [number, number] {
  const m = reach + 1; const cost = (dx: number, dy: number) => { let s = 0, c = 0; for (let y = m; y < h - m; y += 2) for (let x = m; x < w - m; x += 2) { s += Math.abs(take[(y + dy) * w + x + dx] - clip[y * w + x]); c++; } return s / c; };
  let bx = 0, by = 0, bc = Infinity; const grid = new Map<string, number>();
  for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) { const c = cost(dx, dy); grid.set(`${dx},${dy}`, c); if (c < bc) { bc = c; bx = dx; by = dy; } }
  const sub = (a: number | undefined, b: number, c: number | undefined) => { if (a == null || c == null) return 0; const den = a - 2 * b + c; return den > 1e-9 ? Math.max(-0.5, Math.min(0.5, 0.5 * (a - c) / den)) : 0; };
  return [bx + sub(grid.get(`${bx - 1},${by}`), bc, grid.get(`${bx + 1},${by}`)), by + sub(grid.get(`${bx},${by - 1}`), bc, grid.get(`${bx},${by + 1}`))];
}
/** One gain and offset per channel that brings the take's colours to the clip's, fitted where the two agree. */
export function fitGain(take: F32, clip: F32): [number, number] {
  let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = 0; i < take.length; i += 3) { const x = take[i], y = clip[i]; if (Math.abs(x - y) < 12) { n++; sx += x; sy += y; sxx += x * x; sxy += x * y; } }
  if (n < 1000) return [1, 0];
  const vx = sxx / n - (sx / n) ** 2; let g = vx > 1 ? (sxy / n - (sx / n) * (sy / n)) / vx : 1; g = Math.max(0.92, Math.min(1.08, g));
  return [g, sy / n - g * (sx / n)];
}
const ELLIPSE5 = [[0, -2], [-2, -1], [-1, -1], [0, -1], [1, -1], [2, -1], [-2, 0], [-1, 0], [0, 0], [1, 0], [2, 0], [-2, 1], [-1, 1], [0, 1], [1, 1], [2, 1], [0, 2]];
function morph(src: Uint8Array, w: number, h: number, offs: number[][], erode: boolean): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = erode ? 1 : 0;
    for (const [dx, dy] of offs) { const xx = x + dx, yy = y + dy; const s = xx < 0 || yy < 0 || xx >= w || yy >= h ? (erode ? 1 : 0) : src[yy * w + xx]; if (erode ? !s : s) { v = erode ? 0 : 1; break; } }
    out[y * w + x] = v;
  }
  return out;
}
const disc = (d: number) => { const r = (d - 1) / 2, o: number[][] = []; for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) if ((x * x) / (r * r + 1e-9) + (y * y) / (r * r + 1e-9) <= 1.0001) o.push([x, y]); return o; };
const box = (d: number) => { const r = (d - 1) >> 1, o: number[][] = []; for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) o.push([x, y]); return o; };
/** Solid areas of strong change in one frame (specks and thin lines removed), as labelled components with their weight. */
export function components(d: F32, w: number, h: number, zone: Zone | null = null): Array<{ px: Int32Array; mass: number }> {
  let s: Uint8Array = new Uint8Array(w * h); for (let i = 0; i < s.length; i++) s[i] = d[i] > FINISH.seed_threshold ? 1 : 0;
  s = morph(morph(s, w, h, ELLIPSE5, true), w, h, ELLIPSE5, false);
  if (zone) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x < zone.x0 * w || x >= zone.x1 * w || y < zone.y0 * h || y >= zone.y1 * h) s[y * w + x] = 0;
  const seen = new Uint8Array(w * h), out: Array<{ px: Int32Array; mass: number }> = [], minArea = FINISH.min_area * w * h, stack: number[] = [];
  for (let i = 0; i < s.length; i++) {
    if (!s[i] || seen[i]) continue;
    const px: number[] = []; let mass = 0; stack.push(i); seen[i] = 1;
    while (stack.length) { const p = stack.pop()!; px.push(p); mass += d[p]; const x = p % w, y = (p - x) / w;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue; const q = yy * w + xx; if (s[q] && !seen[q]) { seen[q] = 1; stack.push(q); } } }
    if (px.length >= minArea) out.push({ px: Int32Array.from(px), mass });
  }
  return out;
}
/** Per frame, the pixels of the one thing that lasts: components are followed from frame to frame and only the
 *  strongest track over the whole take (and any nearly as strong) is kept. */
export function strongestTrack(frames: Array<Array<{ px: Int32Array; mass: number }>>, w: number, h: number): Uint8Array[] {
  const parent: number[] = [], total: number[] = [], id: number[][] = []; const find = (x: number): number => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  let prev: Array<{ key: number; mask: Uint8Array }> = []; const near = box(9);
  frames.forEach((comps, i) => {
    const cur: Array<{ key: number; mask: Uint8Array }> = []; id.push([]);
    for (const c of comps) {
      const key = parent.length; parent.push(key); id[i].push(key);
      const mask = new Uint8Array(w * h); for (const p of c.px) mask[p] = 1; const wide = morph(mask, w, h, near, false);
      for (const p of prev) { let hit = false; for (let q = 0; q < wide.length; q++) if (wide[q] && p.mask[q]) { hit = true; break; } if (hit) parent[find(key)] = find(p.key); }
      cur.push({ key, mask });
    }
    prev = cur;
  });
  frames.forEach((comps, i) => comps.forEach((c, k) => { const r = find(id[i][k]); total[r] = (total[r] ?? 0) + c.mass; }));
  const best = total.reduce((a, b) => Math.max(a, b ?? 0), 0);
  return frames.map((comps, i) => { const m = new Uint8Array(w * h); comps.forEach((c, k) => { if (best > 0 && (total[find(id[i][k])] ?? 0) >= FINISH.track_keep * best) for (const p of c.px) m[p] = 1; }); return m; });
}
/** The soft patch per frame (0-1): the kept pixels held a few frames either side, grown, blurred in space, smoothed in time. */
export function softPatch(kept: Uint8Array[], w: number, h: number, tail: number = FINISH.tail_frames): F32[] {
  const n = kept.length, sw = Math.min(w, h), growD = Math.max(5, Math.floor(FINISH.grow * sw) | 1), el = disc(growD);
  const soft: F32[] = [];
  for (let i = 0; i < n; i++) {
    const held = new Uint8Array(w * h); for (let j = Math.max(0, i - FINISH.hold); j <= Math.min(n - 1, i + FINISH.hold); j++) { const k = kept[j]; for (let q = 0; q < held.length; q++) if (k[q]) held[q] = 1; }
    soft.push(blur(Float32Array.from(morph(held, w, h, el, false)), w, h, FINISH.blur * sw));
  }
  const kern: number[] = []; let ks = 0; for (let t = -6; t <= 6; t++) { const v = Math.exp(-0.5 * (t / FINISH.time_sigma) ** 2); kern.push(v); ks += v; }
  return soft.map((_, i) => {
    const m = new Float32Array(w * h);
    for (let t = -6; t <= 6; t++) { const s = soft[Math.max(0, Math.min(n - 1, i + t))], kv = kern[t + 6] / ks; for (let q = 0; q < m.length; q++) m[q] += s[q] * kv; }
    let fade = 1; if (i >= n - tail) { const f = (n - i) / (tail + 1); fade = f * f * (3 - 2 * f); }
    for (let q = 0; q < m.length; q++) m[q] = Math.min(1, m[q] * FINISH.gain) * fade;
    return m;
  });
}
const sample = (p: F32, w: number, h: number, x: number, y: number) => { // bilinear, edges repeated
  x = Math.max(0, Math.min(w - 1, x)); y = Math.max(0, Math.min(h - 1, y)); const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1), fx = x - x0, fy = y - y0;
  return (p[y0 * w + x0] * (1 - fx) + p[y0 * w + x1] * fx) * (1 - fy) + (p[y1 * w + x0] * (1 - fx) + p[y1 * w + x1] * fx) * fy;
};

// ---------------------------------------------------------------------------------------------------
// ffmpeg
// ---------------------------------------------------------------------------------------------------
type Run = (bin: string, args: string[], input?: Buffer) => Promise<Buffer>;
const run: Run = (bin, args, input) => new Promise((resolve, reject) => {
  const c = spawn(bin, args, { stdio: [input ? "pipe" : "ignore", "pipe", "pipe"] }); const out: Buffer[] = []; let err = "";
  const timer = setTimeout(() => { c.kill("SIGKILL"); reject(new Error(`${bin} timed out`)); }, 10 * 60_000);
  c.stdout!.on("data", (b) => out.push(b)); c.stderr!.on("data", (b) => { if (err.length < 4000) err += b.toString(); });
  c.on("error", (e) => { clearTimeout(timer); reject(e); });
  c.on("close", (code) => { clearTimeout(timer); code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`${bin} ${code}: ${err.slice(-600)}`)); });
  if (input) { c.stdin!.on("error", () => {}); c.stdin!.end(input); }
});
export type FinishDeps = { run?: Run; ffmpeg?: string; ffprobe?: string; tmp?: string };
async function probe(d: FinishDeps, file: string): Promise<{ w: number; h: number; fps: number }> {
  const o = JSON.parse((await (d.run ?? run)(d.ffprobe ?? "ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,r_frame_rate", "-of", "json", file])).toString()).streams?.[0] ?? {};
  const [a, b] = String(o.r_frame_rate ?? "30/1").split("/").map(Number); return { w: Number(o.width) || 0, h: Number(o.height) || 0, fps: b ? a / b : a || 30 };
}
async function frames(d: FinishDeps, file: string, w: number, h: number, fps: number | null, seconds: number | null): Promise<Uint8Array[]> {
  const raw = await (d.run ?? run)(d.ffmpeg ?? "ffmpeg", ["-v", "error", "-nostdin", "-i", file, ...(seconds ? ["-t", String(seconds)] : []), "-vf", `${fps ? `fps=${fps},` : ""}scale=${w}:${h}:flags=area`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
  const size = w * h * 3, n = Math.floor(raw.length / size), out: Uint8Array[] = [];
  for (let i = 0; i < n; i++) out.push(new Uint8Array(raw.buffer, raw.byteOffset + i * size, size));
  return out;
}

/** The finished opening: `base` (the clip's first seconds as rendered, 30 frames a second, no captions) with the
 *  take's event let in. Writes `out` (picture only, same size and length as `base`) or says why the take is refused. */
export async function finishHook(base: string, take: string, out: string, o: { seconds: number; zone?: Zone | null; tail?: number } , d: FinishDeps = {}): Promise<FinishResult> {
  const b = await probe(d, base), t = await probe(d, take);
  const S = Math.max(1, Math.round(Math.min(b.w, b.h) / FINISH.analysis_short_side)), w = Math.round(b.w / S), h = Math.round(b.h / S), px = w * h;
  const O = await frames(d, base, w, h, 30, o.seconds), T = await frames(d, take, w, h, null, null);
  const n = Math.min(Math.round(o.seconds * 30), O.length);
  if (n < 30 || T.length < 12) return { ok: false, reason: "too_short", stats: { frames: n, take_fps: t.fps } };
  const Og = O.slice(0, n).map((f) => blur(gray(f, px), w, h, 1.5)), Tg = T.map((f) => blur(gray(f, px), w, h, 1.5));
  const off = bestOffset(Og, Tg, t.fps), idx = Array.from({ length: n }, (_, i) => Math.max(0, Math.min(T.length - 1, Math.round((i / 30 + off) * t.fps))));
  const sh: Array<[number, number]> = []; for (let i = 0; i < n; i += 6) sh.push(findShift(Og[i], Tg[idx[i]], w, h));
  const med = (v: number[]) => v.slice().sort((x, y) => x - y)[v.length >> 1];
  let dx = med(sh.map((s) => s[0])) * S, dy = med(sh.map((s) => s[1])) * S; if (Math.abs(dx) > FINISH.max_shift_px || Math.abs(dy) > FINISH.max_shift_px) dx = dy = 0;
  const plane = (f: Uint8Array, c: number) => { const p = new Float32Array(px); for (let i = 0; i < px; i++) p[i] = f[3 * i + c]; return p; };
  const moved = (p: F32) => { if (!dx && !dy) return p; const q = new Float32Array(px); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) q[y * w + x] = sample(p, w, h, x + dx / S, y + dy / S); return q; };
  const gains: Array<[number, number]> = [0, 1, 2].map((c) => { const xs: number[] = [], ys: number[] = []; for (let i = 0; i < n; i += 6) { const a = moved(plane(T[idx[i]], c)), bb = plane(O[i], c); for (let q = 0; q < px; q += 2) { xs.push(a[q]); ys.push(bb[q]); } } return fitGain(Float32Array.from(xs), Float32Array.from(ys)); });
  const comps: Array<Array<{ px: Int32Array; mass: number }>> = [];
  for (let i = 0; i < n; i++) {
    const a = lab([0, 1, 2].map((c) => { const p = moved(plane(T[idx[i]], c)); for (let q = 0; q < px; q++) p[q] = Math.max(0, Math.min(255, p[q] * gains[c][0] + gains[c][1])); return p; }), px).map((p) => blur(p, w, h, 2.0));
    const bL = lab(O[i], px).map((p) => blur(p, w, h, 2.0)), dd = new Float32Array(px);
    for (let q = 0; q < px; q++) dd[q] = Math.sqrt((a[0][q] - bL[0][q]) ** 2 + 1.5 * (a[1][q] - bL[1][q]) ** 2 + 1.5 * (a[2][q] - bL[2][q]) ** 2);
    comps.push(components(dd, w, h, o.zone ?? null));
  }
  const patch = softPatch(strongestTrack(comps, w, h), w, h, o.tail ?? FINISH.tail_frames);
  const share = patch.map((m) => { let s = 0; for (let q = 0; q < px; q++) s += m[q]; return (s / px) * 100; });
  const peak = Math.max(...share), mean = share.reduce((x, y) => x + y, 0) / n, step = Math.max(0, ...share.slice(1).map((v, i) => Math.abs(v - share[i])));
  const r2 = (v: number) => Math.round(v * 100) / 100;
  const stats: FinishStats = { frames: n, take_fps: t.fps, time_offset_s: Math.round(off * 1000) / 1000, shift_px: [r2(dx), r2(dy)], gains: [r2(gains[0][0]), r2(gains[1][0]), r2(gains[2][0])], patch_mean_pct: r2(mean), patch_peak_pct: r2(peak), patch_biggest_step_pct: r2(step) };
  // A redrawn scene changes much of the picture for the whole take; a tall event (a rocket's smoke column) changes a lot
  // only at its peak. On the 16 far takes of Dec 6 2026: redrawn takes peaked at 45-100 % with a mean of 34-89 %; usable
  // ones peaked at 8-36 % with a mean of 3-20 %. The first limit (34 % peak alone) refused a good rocket at 35 %.
  if (peak > FINISH.max_share_pct || mean > FINISH.max_mean_pct) return { ok: false, reason: "redrawn", stats };
  if (peak < FINISH.min_share_pct) return { ok: false, reason: "no_event", stats };
  // the patch as a small grey video; ffmpeg lines the take up (same offset, shift, gains) and merges through it
  const mfile = `${d.tmp ?? out}.matte.raw`, mbuf = Buffer.alloc(px * n); patch.forEach((m, i) => { for (let q = 0; q < px; q++) mbuf[i * px + q] = Math.round(m[q] * 255); });
  await writeFile(mfile, mbuf);
  try {
    const ix = Math.round(dx), iy = Math.round(dy), P = 16, lut = (c: number) => `clip(val*${gains[c][0].toFixed(4)}+${gains[c][1].toFixed(2)}\\,0\\,255)`;
    const graph = [
      `[0:v]fps=30,trim=end_frame=${n},setpts=PTS-STARTPTS,format=gbrp[b]`,
      `[1:v]setpts=PTS-STARTPTS-${off.toFixed(4)}/TB,fps=30:round=near:start_time=0,tpad=stop_mode=clone:stop_duration=2,trim=end_frame=${n},setpts=PTS-STARTPTS,scale=${b.w}:${b.h}:flags=lanczos,` +
        `pad=${b.w + 2 * P}:${b.h + 2 * P}:${P}:${P},fillborders=${P}:${P}:${P}:${P}:mode=smear,crop=${b.w}:${b.h}:${P + ix}:${P + iy},format=gbrp,lutrgb=r='${lut(0)}':g='${lut(1)}':b='${lut(2)}'[t]`,
      `[2:v]scale=${b.w}:${b.h}:flags=bilinear,format=gbrp[m]`,
      `[b][t][m]maskedmerge,format=yuv420p[v]`,
    ].join(";");
    await (d.run ?? run)(d.ffmpeg ?? "ffmpeg", ["-v", "error", "-nostdin", "-y", "-i", base, "-i", take, "-f", "rawvideo", "-pix_fmt", "gray", "-s", `${w}x${h}`, "-r", "30", "-i", mfile, "-filter_complex", graph, "-map", "[v]", "-an", "-fps_mode", "cfr", "-r", "30",
      "-c:v", "libx264", "-preset", "medium", "-crf", "15", "-pix_fmt", "yuv420p", "-threads", "2", "-movflags", "+faststart", out]);
  } finally { await rm(mfile, { force: true }); }
  return { ok: true, stats };
}
