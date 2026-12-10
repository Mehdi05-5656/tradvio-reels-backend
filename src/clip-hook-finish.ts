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
//
// ROOM hooks (scene "room"; Dec 7 2026, a port of bakeoff/rooms/steady_room.py, HOOKS_IN_RUN.md sections 15 to 19).
// A room event happens BEHIND the people, close to them, so three things are added, and only for that scene:
//   - the people stay the footage as filmed: their outline per frame (deps.people) is pulled in a little, feathered,
//     steadied over 5 frames, and cut out of the patch, so the event passes behind them;
//   - nothing may START on or beside a person (their edges differ by a hair between take and clip), but once the
//     event is known the strip between it and a person belongs to it (else the wall shows as a pale halo);
//   - the engine also zooms a take a little (up to 2 %, drifting over the 3 s), which shows as a second outline on
//     people where the patch meets them: the take is lined up by a shift AND a scale, fitted as ONE straight line
//     over the take, never per frame.
// A room has no zone: its event may cross the whole picture. NOT guarded here: a fixed overlay the engine smudged (a
// watermark, a channel banner). A guard was tried the same day (drop a track that is there at full size from the
// first frame to the last) and taken out: on the test takes it dropped a real event that sat inside a region the
// engine had redrawn for the whole take, and it did not catch the one case it was written for. A room event is far
// bigger than a smudge, so the strongest-track rule holds; the case seen was a small far figure on a SKY clip sent
// the room way, which the product never does. To spot it: a room hook whose patch sits on the overlay, not the event.
import { spawn } from "node:child_process";
import { mkdtemp, writeFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Whether room hooks are OFFERED is not decided here by a constant any more (ROOM_FINISHING, false until Dec 7 2026,
// when the room finishing below and the people's outline, clip-hook-people.ts, were checked on the 15 room takes of
// the test rounds): the server proves it to itself, once, with roomProbe at the end of this file.
export type Zone = { x0: number; y0: number; x1: number; y1: number }; // fractions of the picture; where the event may be
export type FinishStats = {
  frames: number; take_fps: number; time_offset_s: number; shift_px: [number, number]; gains: [number, number, number];
  patch_mean_pct: number; patch_peak_pct: number; patch_biggest_step_pct: number;
  /** how long the event itself can be seen (the frames the one thing that lasts is found in, before the patch's hold and
   *  fade are added), in frames and in seconds, and the first frame it is found in (-1 = never) */
  event_frames: number; event_seconds: number; event_first_frame: number;
  /** sky: how far the take's place moves over the take (real px, across and down; 0 0 = one place for every frame), and
   *  the frames left as filmed because the camera swings through them too fast for a take to be lined up */
  shift_range_px?: [number, number]; fast_frames?: number;
  /** sky: of all the take changed in the event's zone (calm frames), the part the patch does NOT let in, by weight; and
   *  the most of the picture that left-out change covers on one frame */
  left_out_pct?: number; left_out_peak_pct?: number;
  /** sky: the share of the picture OUTSIDE the event's zone that the take changed, on the middle one of the frames looked at (null = no zone) */
  outside_pct?: number | null;
  /** sky: the most of the picture, on one frame, taken by what does not move with the far background (a stream's chat, a
   *  logo, a person close by), which the patch is kept off; 0 = none found, or the camera did not travel far enough to
   *  tell; and how far the camera travelled over the opening (real px, across and down) */
  screen_pct?: number; travel_px?: [number, number];
  /** rooms: the take's size against the clip's at the first and last frame (1 = the same), and on how many frames it was measured; null = a shift only */
  scale?: [number, number] | null; scale_frames?: number;
  /** rooms: the lines themselves, [per frame, at frame 0], in small pixels: take(k x + u, k y + v) ~ clip(x, y) */ scale_line?: { k: [number, number]; u: [number, number]; v: [number, number] } | null;
  /** rooms: the share of the picture the people take */
  people_pct?: number;
};
export type FinishResult = { ok: true; stats: FinishStats } | { ok: false; reason: "redrawn" | "no_event" | "too_short" | "faint"; stats: Partial<FinishStats> };
export const FINISH = { analysis_short_side: 180, seed_threshold: 22, min_area: 0.0004, track_keep: 0.4, hold: 4, grow: 0.045, blur: 0.03, time_sigma: 2.5, gain: 1.6, max_share_pct: 40, max_mean_pct: 25, min_share_pct: 0.15, tail_frames: 20, max_shift_px: 8,
  // rooms (small pixels, as in steady_room.py at a quarter of 720 x 1280)
  person_threshold: 0.3, person_band: 13, person_join: 25, core_erode: 11, core_blur: 1.5, core_gain: 1.15, core_frames: 5,
  sim_block: 20, sim_step: 14, sim_reach: 6, sim_every: 5, sim_min_blocks: 24, sim_min_frames: 8, sim_max_zoom: 0.04, sim_agree_px: 0.6, sim_agree_min: 6, margin_px: 48,
  // a moving camera (sky; Dec 9 2026, small pixels per frame at the analysis size). Measured on the 16 test openings and
  // the first customer clip that failed (docs/clipping-studio/HOOKS_AFTER.md "A camera that moves"): takes lined up on
  // every opening whose camera stayed under 6.3 a frame; the customer's swung at 8 to 17 and no take lined up there.
  track_reach: 8, speed_reach: 10, fast_px: 8, fast_join: 15, fast_pad: 3, fast_refuse_share: 0.75,
  // what does not move with the far background (a stream's chat, a logo, a person close to the camera): small pixels,
  // sums over the three colours, shares (screen_min_travel: of the picture's width); see screenApart. Set on the first customer's two panning clips, his first clip
  // and a rooftop clip (Dec 10 2026, clipping-studio-rnd/case-pan/mask).
  screen_min_travel: 0.4, screen_pair_px: 4, screen_pair_frames: 12, screen_cell: 8, screen_detail: 16, screen_cell_detail: 4, screen_moved: 45, screen_cell_apart: 0.5, screen_pair_ok: 0.6, screen_min_pairs: 8, screen_votes: 0.5, screen_window: 6, screen_always: 0.15, screen_box_max: 0.12, screen_grow: 7, screen_max_pct: 35,
  // two more reasons to refuse a sky take, both measured on the 25 stored test takes and the customer's four (same day):
  //  - outside the event's zone nothing may change. The share of the picture out there that did, on the middle frame:
  //    0 to 5 % on the 22 good takes, 12 to 20 % on the three the engine had re-framed (one of which slipped under the
  //    two limits above as soon as it was lined up better);
  //  - most of what the take changed must reach the clip. Left out by weight: 2 to 56 % on the 21 takes kept, 72 % on
  //    one turned down by eye as "tiny", 86 and 92 % on the customer's two rockets (a puff at the launch, no rocket).
  max_outside_pct: 9, max_left_out_pct: 65,
  // Neither of the two refuses on its own (corrected the same evening, after the first job on live: a good Explosion
  // take on a clip where two people fill and move through the picture under the zone read 14 % "outside" and was
  // refused; the code before it would have made that hook). A re-framed take shows BOTH a lot changed outside the
  // zone and a large patch on average (the re-framed geyser: 20 % and 19 %; that good take: 14 % and 12 %; good takes
  // with a large patch, a smoke ring at 18 %, change under 1 % outside). A faint take shows BOTH most of its change
  // left out and a small patch (the rockets 2 and 3 % at the peak, the "tiny" shower 0.8 %; the smallest patch among
  // takes kept with much left out, 6 %).
  outside_mean_pct: 15, faint_peak_pct: 5 };
/** The people in each frame of the clip's opening (small rgb24 frames, w x h): per frame a plane, 0 to 1, high where
 *  a person is. The one part of the room finishing that is a model; everything else here is plain code. */
export type People = (frames: Uint8Array[], w: number, h: number) => Promise<Float32Array[]>;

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
/** The camera's speed through the clip's opening: how far the picture moves from each frame to the next (small pixels;
 *  frame 0 is 0). A speed at the search's edge means "at least that". */
export function cameraSpeeds(clip: F32[], w: number, h: number): number[] { return cameraSteps(clip, w, h).map((s) => Math.hypot(s[0], s[1])); }
/** The same, as the steps themselves: frame i-1 at (x, y) is frame i at (x + dx, y + dy). */
export function cameraSteps(clip: F32[], w: number, h: number): Array<[number, number]> {
  return clip.map((_, i) => (i ? findShift(clip[i - 1], clip[i], w, h, FINISH.speed_reach) : [0, 0]));
}
/** Where the picture of frame 0 has got to on each frame (the steps added up), and how far the camera travelled in
 *  all: the width and height of the box that holds the whole way (small pixels). */
export function cameraWay(steps: Array<[number, number]>): { at: Array<[number, number]>; travel: [number, number] } {
  const at: Array<[number, number]> = []; let x = 0, y = 0; for (const s of steps) { x += s[0]; y += s[1]; at.push([x, y]); }
  if (!at.length) return { at, travel: [0, 0] };
  const xs = at.map((p) => p[0]), ys = at.map((p) => p[1]);
  return { at, travel: [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)] };
}
/** Per frame, what does not move with the far background while the camera travels (1 = stands apart): a stream's chat,
 *  a logo, a counter, a small inset picture, a person close to the camera. All of it is in front of anything far away,
 *  so a far event can never cover it; and the engine redraws or wipes what sits on the screen when the background
 *  moves under it (Dec 10 2026: on a panning clip the smoke of an explosion rose beside the stream's chat, the take
 *  had no chat there, and the patch carried that into the clip for a second). So the take is neither looked at nor
 *  let in there.
 *
 *  Only for a camera that really pans: null when it travels less than `screen_min_travel` of the picture's width over
 *  the opening. Under that, what stands apart cannot be told well, the engine seldom touches what sits on the screen,
 *  and the finishing stays exactly as it was (on the 25 stored test takes, whose cameras drift by a tenth to a third
 *  of the width, a first version that started at any travel cut into good events: a ring's patch went from 30 % of
 *  the picture to 15 %). A frame is set against a nearby frame
 *  the picture has moved at least `screen_pair_px` against. A pixel with detail is "explained" when it is found again
 *  where the background went (one pixel either way allowed). The picture is cut into cells: a cell whose detail is
 *  mostly not explained stands apart on that frame. A pair in which too little of the whole picture's detail is
 *  explained is a pair the measured way is wrong for (a person walking past a still camera): not counted. A cell
 *  counts on a frame when it stood apart on most of the counted frames around it, so nothing flickers.
 *  `frames` are rgb24, w x h; `at` is cameraWay's. */
export function screenApart(frames: Uint8Array[], at: Array<[number, number]>, w: number, h: number): Uint8Array[] | null {
  const n = Math.min(frames.length, at.length), px = w * h; if (n < 2) return null;
  const xs = at.slice(0, n).map((p) => p[0]), ys = at.slice(0, n).map((p) => p[1]);
  if (Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) < FINISH.screen_min_travel * w) return null;
  const C = FINISH.screen_cell, cw = Math.ceil(w / C), ch = Math.ceil(h / C), cells = cw * ch;
  const d3 = (A: Uint8Array, q: number, B: Uint8Array, r: number) => Math.abs(A[3 * q] - B[3 * r]) + Math.abs(A[3 * q + 1] - B[3 * r + 1]) + Math.abs(A[3 * q + 2] - B[3 * r + 2]);
  const lum = (A: Uint8Array, q: number) => 0.299 * A[3 * q] + 0.587 * A[3 * q + 1] + 0.114 * A[3 * q + 2];
  const apart: Array<Uint8Array | null> = []; let pairs = 0;
  for (let i = 0; i < n; i++) {
    let j = -1; for (let k = 1; k <= FINISH.screen_pair_frames && j < 0; k++) for (const c of [i + k, i - k]) if (c >= 0 && c < n && Math.hypot(at[c][0] - at[i][0], at[c][1] - at[i][1]) >= FINISH.screen_pair_px) { j = c; break; }
    if (j < 0) { apart.push(null); continue; }
    const dx = Math.round(at[j][0] - at[i][0]), dy = Math.round(at[j][1] - at[i][1]), A = frames[i], B = frames[j];
    const det = new Uint16Array(cells), un = new Uint16Array(cells); let allDet = 0, allOk = 0;
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const q = y * w + x; let lo = 255, hi = 0; for (let yy = y - 1; yy <= y + 1; yy++) for (let xx = x - 1; xx <= x + 1; xx++) { const v = lum(A, yy * w + xx); if (v < lo) lo = v; if (v > hi) hi = v; }
      if (hi - lo < FINISH.screen_detail) continue;
      const fx = x + dx, fy = y + dy; if (fx < 1 || fx >= w - 1 || fy < 1 || fy >= h - 1) continue;   // where it went is outside the picture: nothing to say
      let best = Infinity; for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) { const e = d3(A, q, B, (fy + oy) * w + fx + ox); if (e < best) best = e; }
      const c = Math.floor(y / C) * cw + Math.floor(x / C); det[c]++; allDet++; if (best >= FINISH.screen_moved) un[c]++; else allOk++;
    }
    if (!allDet || allOk / allDet < FINISH.screen_pair_ok) { apart.push(null); continue; }
    const a = new Uint8Array(cells); for (let c = 0; c < cells; c++) a[c] = det[c] >= FINISH.screen_cell_detail && un[c] / det[c] >= FINISH.screen_cell_apart ? 1 : 0;
    apart.push(a); pairs++;
  }
  if (pairs < FINISH.screen_min_pairs) return null;
  // what sits on the screen is there the whole time (a chat's words change and show only in parts on any one frame):
  // a cell that stood apart on a fifth of the counted frames counts on every frame
  const total = new Uint16Array(cells); for (const a of apart) if (a) for (let c = 0; c < cells; c++) total[c] += a[c];
  const always = new Uint8Array(cells); for (let c = 0; c < cells; c++) always[c] = total[c] >= FINISH.screen_always * pairs ? 1 : 0;
  // ...and it is a box (a chat's column, a logo, an inset picture): each group of such cells is squared off, unless
  // the square would be a large part of the picture (a person's outline is not a box)
  const boxed = new Uint8Array(cells);
  { const seen = new Uint8Array(cells);
    for (let c0 = 0; c0 < cells; c0++) { if (!always[c0] || seen[c0]) continue; const stack = [c0]; seen[c0] = 1; let x0 = cw, x1 = -1, y0 = ch, y1 = -1;
      while (stack.length) { const c = stack.pop()!, x = c % cw, y = (c - x) / cw; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= cw || yy >= ch) continue; const q = yy * cw + xx; if (always[q] && !seen[q]) { seen[q] = 1; stack.push(q); } } }
      if ((x1 - x0 + 1) * (y1 - y0 + 1) <= FINISH.screen_box_max * cells) for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) boxed[y * cw + x] = 1; } }
  const grown = (cell: Uint8Array) => { const filled = boxMorph(boxMorph(cell, cw, ch, 3, false), cw, ch, 3, true);   // a hole of one cell inside a thing is part of it
    const m = new Uint8Array(px); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) m[y * w + x] = filled[Math.floor(y / C) * cw + Math.floor(x / C)];
    const g = boxMorph(m, w, h, FINISH.screen_grow, false); let on = 0; for (let q = 0; q < px; q++) on += g[q]; return { g, on }; };
  const limit = (FINISH.screen_max_pct / 100) * px, out: Uint8Array[] = []; let most = 0;
  for (let i = 0; i < n; i++) {
    const cell = Uint8Array.from(always); for (let c = 0; c < cells; c++) if (boxed[c]) cell[c] = 1;
    let counted = 0; const sum = new Uint16Array(cells);
    for (let k = Math.max(0, i - FINISH.screen_window); k <= Math.min(n - 1, i + FINISH.screen_window); k++) { const a = apart[k]; if (!a) continue; counted++; for (let c = 0; c < cells; c++) sum[c] += a[c]; }
    if (counted) for (let c = 0; c < cells; c++) if (sum[c] >= FINISH.screen_votes * counted) cell[c] = 1;
    const r = grown(cell); if (r.on > most) most = r.on; out.push(r.g);
  }
  if (most && most <= limit) return out;
  // too much of the picture stands apart for this to be trusted as a whole (a person filling the frame, a crowd): only
  // the boxes are kept, the things that sit on the screen
  const b = grown(boxed); return b.on && b.on <= limit ? Array.from({ length: n }, () => b.g) : null;
}
/** The frames in which the camera moves too fast for a take to be lined up with the clip (1 = too fast). The engine
 *  films a fast swing its own way, so nothing of the take is let in there: the clip stays as filmed and the event
 *  shows once the camera has settled. A short calm stretch inside a move (the turn of a swing) belongs to the move,
 *  and a few frames either side of it are left alone too. */
export function fastFrames(speeds: number[]): Uint8Array {
  const n = speeds.length, f = new Uint8Array(n); for (let i = 0; i < n; i++) f[i] = speeds[i] >= FINISH.fast_px ? 1 : 0;
  let last = -1; for (let i = 0; i < n; i++) { if (!f[i]) continue; if (last >= 0 && i - last - 1 <= FINISH.fast_join) for (let j = last + 1; j < i; j++) f[j] = 1; last = i; }
  const out = new Uint8Array(n); for (let i = 0; i < n; i++) if (f[i]) for (let j = Math.max(0, i - FINISH.fast_pad); j <= Math.min(n - 1, i + FINISH.fast_pad); j++) out[j] = 1;
  return out;
}
/** Where the take sits against the clip, frame by frame (small pixels: clip(x, y) ~ take(x + dx, y + dy)). A hand-held
 *  camera drifts and the engine's take drifts its own way, by more than the one shift for a whole take that this
 *  replaced could hold (Dec 9 2026: a take 11 px off was "not lined up at all" and its whole tree line read as
 *  changed). Frames the camera swings through (`fast`) take their place from the nearest calm frame; the track is
 *  steadied (the middle of three, then the mean of five) so the patch does not shiver. */
export function shiftTrack(clip: F32[], take: F32[], idx: number[], w: number, h: number, fast: Uint8Array | null = null): Array<[number, number]> {
  const n = idx.length, raw: Array<[number, number] | null> = idx.map((j, i) => (fast?.[i] ? null : findShift(clip[i], take[j], w, h, FINISH.track_reach)));
  const calm = raw.map((r, i) => (r ? i : -1)).filter((i) => i >= 0); if (!calm.length) return idx.map(() => [0, 0]);
  const filled = raw.map((r, i) => r ?? raw[calm.reduce((a, b) => (Math.abs(b - i) < Math.abs(a - i) ? b : a))]!);
  const at = (v: number[], i: number) => v[Math.max(0, Math.min(n - 1, i))];
  const steady = (k: 0 | 1) => { const v = filled.map((s) => s[k]), m = v.map((_, i) => [at(v, i - 1), v[i], at(v, i + 1)].sort((x, y) => x - y)[1]); return m.map((_, i) => (at(m, i - 2) + at(m, i - 1) + m[i] + at(m, i + 1) + at(m, i + 2)) / 5); };
  const X = steady(0), Y = steady(1);
  return idx.map((_, i) => [X[i], Y[i]]);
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
export function components(d: F32, w: number, h: number, zone: Zone | null = null, block: Uint8Array | null = null): Array<{ px: Int32Array; mass: number }> {
  let s: Uint8Array = new Uint8Array(w * h); for (let i = 0; i < s.length; i++) s[i] = d[i] > FINISH.seed_threshold ? 1 : 0;
  s = morph(morph(s, w, h, ELLIPSE5, true), w, h, ELLIPSE5, false);
  if (zone) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x < zone.x0 * w || x >= zone.x1 * w || y < zone.y0 * h || y >= zone.y1 * h) s[y * w + x] = 0;
  if (block) for (let i = 0; i < s.length; i++) if (block[i]) s[i] = 0;   // rooms: nothing starts on or beside a person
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
/** How long the event itself can be seen: the frames the kept thing is found in, and the first of them (-1 = none).
 *  Measured and logged with every take since Dec 8 2026, when a hook was called "over in half a second" by eye from
 *  small screenshots and turned out to last a second (HOOKS_AFTER.md, second real job). Nothing is refused on it:
 *  the takes the owner approved run from 0.43 s (sparks) to the whole 3 s (a shadow). */
export function eventSpan(kept: Uint8Array[]): { frames: number; first: number } {
  const seen = kept.map((m) => m.some((v) => v !== 0));
  return { frames: seen.filter(Boolean).length, first: seen.indexOf(true) };
}
/** Why a take is refused, from its numbers (all in % of the picture; null = not measured), or null when it is used. */
export function refusalOf(m: { peak: number; mean: number; outside: number | null; left_out: number | null; max_share_pct?: number; max_mean_pct?: number }): "redrawn" | "no_event" | "faint" | null {
  if (m.peak > (m.max_share_pct ?? FINISH.max_share_pct) || m.mean > (m.max_mean_pct ?? FINISH.max_mean_pct)) return "redrawn";
  if (m.outside != null && m.outside > FINISH.max_outside_pct && m.mean > FINISH.outside_mean_pct) return "redrawn";
  if (m.peak < FINISH.min_share_pct) return "no_event";
  if (m.left_out != null && m.left_out > FINISH.max_left_out_pct && m.peak < FINISH.faint_peak_pct) return "faint";
  return null;
}
/** What the patch leaves out. The patch is built from STRONG change only (a seed threshold), so a pale part of an event
 *  (a rocket's smoke trail on a bright sky) can stay outside it: the finished clip then shows a puff at the launch
 *  and no rocket. Measured here: over the frames looked at, the weight of the change in the zone that is clear but
 *  not let in (above half the seed threshold, specks removed, patch under 0.2) against all the change there. */
export function leftOut(diffs: Array<F32 | null>, patch: F32[], w: number, h: number, zone: Zone | null): { share: number; peak: number } {
  const low = FINISH.seed_threshold / 2; let inside = 0, outside = 0, peak = 0;
  diffs.forEach((d, i) => { if (!d) return; let m: Uint8Array = new Uint8Array(w * h); for (let q = 0; q < m.length; q++) m[q] = d[q] > low ? 1 : 0; m = morph(morph(m, w, h, box(3), true), w, h, box(3), false);
    let out = 0; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { if (zone && (x < zone.x0 * w || x >= zone.x1 * w || y < zone.y0 * h || y >= zone.y1 * h)) continue; const q = y * w + x; if (!m[q]) continue; if (patch[i][q] >= 0.2) inside += d[q]; else { outside += d[q]; out++; } }
    peak = Math.max(peak, out / (w * h)); });
  return { share: inside + outside > 0 ? outside / (inside + outside) : 0, peak };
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
// Rooms: the people kept as filmed, and the take lined up by a shift and a scale (pure; tested)
// ---------------------------------------------------------------------------------------------------
/** Grow (or shrink) a 0/1 plane by a d x d box, in two passes. Outside the picture counts as empty when growing and as
 *  set when shrinking (as OpenCV does). */
export function boxMorph(src: Uint8Array, w: number, h: number, d: number, erode: boolean): Uint8Array {
  const r = (d - 1) >> 1, tmp = new Uint8Array(w * h), out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let v = erode ? 1 : 0; for (let i = -r; i <= r; i++) { const xx = x + i; if (xx < 0 || xx >= w) continue; if (erode ? !src[y * w + xx] : src[y * w + xx]) { v = erode ? 0 : 1; break; } } tmp[y * w + x] = v; }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let v = erode ? 1 : 0; for (let i = -r; i <= r; i++) { const yy = y + i; if (yy < 0 || yy >= h) continue; if (erode ? !tmp[yy * w + x] : tmp[yy * w + x]) { v = erode ? 0 : 1; break; } } out[y * w + x] = v; }
  return out;
}
/** How much of each pixel stays the footage because a person is there (0 to 1), per frame: the outline pulled in,
 *  feathered, and steadied over a few frames so it never flickers. */
export function peopleCore(people: Uint8Array[], w: number, h: number): F32[] {
  const soft = people.map((m) => blur(Float32Array.from(boxMorph(m, w, h, FINISH.core_erode, true)), w, h, FINISH.core_blur)), n = soft.length, r = (FINISH.core_frames - 1) >> 1;
  return soft.map((_, i) => { const m = new Float32Array(w * h); for (let t = -r; t <= r; t++) { const s = soft[Math.max(0, Math.min(n - 1, i + t))]; for (let q = 0; q < m.length; q++) m[q] += s[q] / FINISH.core_frames; }
    for (let q = 0; q < m.length; q++) m[q] = Math.min(1, m[q] * FINISH.core_gain); return m; });
}
/** Where blocks of the clip's picture sit in the take: for each block with something in it, its centre and the
 *  shift that lines the take up with it (small pixels; take(x + dx) ~ clip(x)). */
export function blockShifts(clip: F32, take: F32, w: number, h: number): Array<{ x: number; y: number; dx: number; dy: number }> {
  const B = FINISH.sim_block, R = FINISH.sim_reach, out: Array<{ x: number; y: number; dx: number; dy: number }> = [];
  for (let by = R + 1; by + B + R + 1 <= h; by += FINISH.sim_step) for (let bx = R + 1; bx + B + R + 1 <= w; bx += FINISH.sim_step) {
    let s = 0, s2 = 0, c = 0; for (let y = by; y < by + B; y += 2) for (let x = bx; x < bx + B; x += 2) { const v = clip[y * w + x]; s += v; s2 += v * v; c++; }
    if (Math.sqrt(Math.max(0, s2 / c - (s / c) ** 2)) < 4) continue;   // a plain wall says nothing about where it sits
    const cost = (dx: number, dy: number) => { let a = 0; for (let y = by; y < by + B; y++) for (let x = bx; x < bx + B; x++) a += Math.abs(take[(y + dy) * w + x + dx] - clip[y * w + x]); return a; };
    let mx = 0, my = 0, mc = Infinity; const grid = new Map<number, number>(), key = (dx: number, dy: number) => (dy + R) * (2 * R + 1) + dx + R;
    for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) { const v = cost(dx, dy); grid.set(key(dx, dy), v); if (v < mc) { mc = v; mx = dx; my = dy; } }
    if (Math.abs(mx) === R || Math.abs(my) === R) continue;   // the best fit lies beyond the reach: not to be trusted
    const sub = (a: number, b: number, c2: number) => { const den = a - 2 * b + c2; return den > 1e-9 ? Math.max(-0.5, Math.min(0.5, 0.5 * (a - c2) / den)) : 0; };
    out.push({ x: bx + B / 2 - 0.5, y: by + B / 2 - 0.5, dx: mx + sub(grid.get(key(mx - 1, my))!, mc, grid.get(key(mx + 1, my))!), dy: my + sub(grid.get(key(mx, my - 1))!, mc, grid.get(key(mx, my + 1))!) });
  }
  return out;
}
const medOf = (v: number[]) => v.slice().sort((x, y) => x - y)[v.length >> 1];
/** One zoom about the picture's centre and one shift that explain the blocks' shifts (the blocks on the event, on a
 *  moving person or wrongly matched are left out): take(c + (1 + a) (p - c) + t) ~ clip(p). */
export function similarityOf(blocks: Array<{ x: number; y: number; dx: number; dy: number }>, w: number, h: number): { a: number; tx: number; ty: number; blocks: number } | null {
  if (blocks.length < FINISH.sim_min_blocks) return null;
  const cx = (w - 1) / 2, cy = (h - 1) / 2; let keep = blocks, a = 0, tx = medOf(blocks.map((b) => b.dx)), ty = medOf(blocks.map((b) => b.dy));
  const res = (b: { x: number; y: number; dx: number; dy: number }) => Math.hypot(b.dx - a * (b.x - cx) - tx, b.dy - a * (b.y - cy) - ty);
  for (let it = 0; it < 4; it++) {
    const lim = Math.max(2.5 * medOf(blocks.map(res)), 0.25); keep = blocks.filter((b) => res(b) <= lim);
    if (keep.length < FINISH.sim_min_blocks * 0.66) return null;
    const n = keep.length, mX = keep.reduce((q, b) => q + b.x - cx, 0) / n, mY = keep.reduce((q, b) => q + b.y - cy, 0) / n, mdx = keep.reduce((q, b) => q + b.dx, 0) / n, mdy = keep.reduce((q, b) => q + b.dy, 0) / n;
    let num = 0, den = 0; for (const b of keep) { const X = b.x - cx - mX, Y = b.y - cy - mY; num += X * (b.dx - mdx) + Y * (b.dy - mdy); den += X * X + Y * Y; }
    a = den > 1e-6 ? num / den : 0; tx = mdx - a * mX; ty = mdy - a * mY;
  }
  // An answer only when some of the picture really agrees with it, to about half a small pixel: two pictures that do
  // not match give scattered shifts, and a line through scatter is not a measurement. Counted, Dec 7 2026: unrelated
  // pictures, 0 or 1 block of about 90 agree; the 15 room takes of the test rounds, 7 to 140 of 75 to 215 (people
  // fill half the frame and their blocks never agree that closely, so a share of the picture cannot be asked for).
  const agree = blocks.filter((b) => res(b) <= FINISH.sim_agree_px).length;
  if (agree < FINISH.sim_agree_min) return null;
  return Math.abs(a) < FINISH.sim_max_zoom ? { a, tx, ty, blocks: agree } : null;
}
/** A straight line through values measured on some frames, the odd ones left out once. Returns [slope, value at frame 0]. */
export function lineOver(t: number[], v: number[], floor: number): [number, number] {
  const fit = (ti: number[], vi: number[]): [number, number] => { const n = ti.length, mt = ti.reduce((x, y) => x + y, 0) / n, mv = vi.reduce((x, y) => x + y, 0) / n; let num = 0, den = 0; for (let i = 0; i < n; i++) { num += (ti[i] - mt) * (vi[i] - mv); den += (ti[i] - mt) ** 2; } const k = den > 1e-9 ? num / den : 0; return [k, mv - k * mt]; };
  const l = fit(t, v), r = v.map((x, i) => Math.abs(x - (l[0] * t[i] + l[1]))), lim = Math.max(2.5 * medOf(r), floor), ok = r.map((x) => x <= lim);
  return ok.filter(Boolean).length >= 6 ? fit(t.filter((_, i) => ok[i]), v.filter((_, i) => ok[i])) : l;
}
/** The take against the clip over the whole opening: for every frame, the take's size (k) and where the clip's top
 *  left corner sits in it (u, v), in small pixels: take(k x + u, k y + v) ~ clip(x, y). Null = could not be measured. */
export function similarityOverTake(clip: F32[], take: F32[], idx: number[], w: number, h: number): { k: number[]; u: number[]; v: number[]; frames: number; line: { k: [number, number]; u: [number, number]; v: [number, number] } } | null {
  const n = idx.length, t: number[] = [], A: number[] = [], X: number[] = [], Y: number[] = [], cx = (w - 1) / 2, cy = (h - 1) / 2;
  for (let i = 0; i < n; i += FINISH.sim_every) { const s = similarityOf(blockShifts(clip[i], take[idx[i]], w, h), w, h); if (s) { t.push(i); A.push(s.a); X.push(s.tx); Y.push(s.ty); } }
  if (t.length < FINISH.sim_min_frames) return null;
  const la = lineOver(t, A, 1e-4), lx = lineOver(t, X, 0.08), ly = lineOver(t, Y, 0.08);
  // take = c + (1 + a)(p - c) + t = (1 + a) p + (t - a c): all three are straight lines in the frame number but for the
  // product a(i) * c, which is one too (c is fixed)
  const lk: [number, number] = [la[0], 1 + la[1]], lu: [number, number] = [lx[0] - la[0] * cx, lx[1] - la[1] * cx], lv: [number, number] = [ly[0] - la[0] * cy, ly[1] - la[1] * cy];
  const at = (l: [number, number], i: number) => l[0] * i + l[1];
  return { k: idx.map((_, i) => at(lk, i)), u: idx.map((_, i) => at(lu, i)), v: idx.map((_, i) => at(lv, i)), frames: t.length, line: { k: lk, u: lu, v: lv } };
}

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
export type FinishDeps = { run?: Run; ffmpeg?: string; ffprobe?: string; tmp?: string; /** rooms: who is in each frame (a model) */ people?: People };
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

/** A value per frame as an ffmpeg expression in the frame number n: each run of one value is one term. */
export function stepsOf(v: number[]): string {
  const terms: string[] = []; let a = 0;
  for (let i = 1; i <= v.length; i++) if (i === v.length || v[i] !== v[a]) { if (v[a] !== 0) terms.push(`between(n\\,${a}\\,${i === v.length ? 999999 : i - 1})*${v[a] < 0 ? `(${v[a]})` : v[a]}`); a = i; }
  return terms.length ? `(${terms.join("+")})` : "0";
}
/** The ffmpeg graph that lets the take's event into the clip through the patch (inputs: 0 the clip's opening, 1 the
 *  take, 2 the patch as a small grey video). `line` = a room take's size and place as straight lines in the frame
 *  number (null = the sky way: one shift). One function, so that roomProbe tries the very graph a hook will use. */
export function finishGraph(p: { w: number; h: number; n: number; off: number; gains: Array<[number, number]>; /** small pixels to real ones */ S: number; ix: number; iy: number; line: { k: [number, number]; u: [number, number]; v: [number, number] } | null; /** sky, a camera that drifts: the take's place in whole real pixels for every frame (null = one place, ix and iy) */ track?: Array<[number, number]> | null }): string {
  const far = p.track ? Math.max(0, ...p.track.map((t) => Math.max(Math.abs(t[0]), Math.abs(t[1])))) : 0;
  const P = p.line ? FINISH.margin_px : Math.max(16, far + 8), gains = p.gains, lut = (c: number) => `clip(val*${gains[c][0].toFixed(4)}+${gains[c][1].toFixed(2)}\\,0\\,255)`;
  const takeIn = `[1:v]setpts=PTS-STARTPTS-${p.off.toFixed(4)}/TB,fps=30:round=near:start_time=0,tpad=stop_mode=clone:stop_duration=2,trim=end_frame=${p.n},setpts=PTS-STARTPTS,scale=${p.w}:${p.h}:flags=lanczos,` +
    `pad=${p.w + 2 * P}:${p.h + 2 * P}:${P}:${P},fillborders=${P}:${P}:${P}:${P}:mode=smear`;
  // rooms: the take, with a smeared margin, is sized frame by frame (1 / k) and laid over a canvas of the clip's size
  // so that the clip's pixel (x, y) shows the take's (k x + u, k y + v). k, u and v are straight lines in the frame number.
  const ln = (l: [number, number], mul = 1) => `(${(l[1] * mul).toFixed(6)}+${(l[0] * mul).toFixed(8)}*n)`;
  return p.line ? [
    `[0:v]fps=30,trim=end_frame=${p.n},setpts=PTS-STARTPTS,format=gbrp,split[b][c]`,
    `${takeIn},format=gbrp,lutrgb=r='${lut(0)}':g='${lut(1)}':b='${lut(2)}',scale=w='${p.w + 2 * P}/${ln(p.line.k)}':h='${p.h + 2 * P}/${ln(p.line.k)}':eval=frame:flags=bicubic[ts]`,
    `[c][ts]overlay=x='-(${ln(p.line.u, p.S)}+${P})/${ln(p.line.k)}':y='-(${ln(p.line.v, p.S)}+${P})/${ln(p.line.k)}':eval=frame:format=gbrp[t]`,
    `[2:v]scale=${p.w}:${p.h}:flags=bilinear,format=gbrp[m]`,
    `[b][t][m]maskedmerge,format=yuv420p[v]`,
  ].join(";") : [
    `[0:v]fps=30,trim=end_frame=${p.n},setpts=PTS-STARTPTS,format=gbrp[b]`,
    p.track
      // a place per frame: the frame number picks its own (runs of one value are written once); whole pixels, so the
      // take is turned into full-colour planes first (a crop of a half-colour picture moves two pixels at a time)
      ? `${takeIn},format=gbrp,crop=${p.w}:${p.h}:'${P}+${stepsOf(p.track.map((t) => t[0]))}':'${P}+${stepsOf(p.track.map((t) => t[1]))}',lutrgb=r='${lut(0)}':g='${lut(1)}':b='${lut(2)}'[t]`
      : `${takeIn},crop=${p.w}:${p.h}:${P + p.ix}:${P + p.iy},format=gbrp,lutrgb=r='${lut(0)}':g='${lut(1)}':b='${lut(2)}'[t]`,
    `[2:v]scale=${p.w}:${p.h}:flags=bilinear,format=gbrp[m]`,
    `[b][t][m]maskedmerge,format=yuv420p[v]`,
  ].join(";");
}
const ENCODE = ["-map", "[v]", "-an", "-fps_mode", "cfr", "-r", "30", "-c:v", "libx264", "-preset", "medium", "-crf", "15", "-pix_fmt", "yuv420p", "-threads", "2", "-movflags", "+faststart"];

/** The finished opening: `base` (the clip's first seconds as rendered, 30 frames a second, no captions) with the
 *  take's event let in. Writes `out` (picture only, same size and length as `base`) or says why the take is refused. */
export async function finishHook(base: string, take: string, out: string, o: { seconds: number; zone?: Zone | null; tail?: number; /** "room" = the event is behind the people (needs deps.people); default "sky" */ scene?: "sky" | "room"; /** the most of the picture the patch may take, at its peak and on average (a shadow across a wall is big by nature) */ max_share_pct?: number; max_mean_pct?: number; /** sky: the camera's speed per frame of the opening, if already measured (cameraOf) */ speeds?: number[] | null }, d: FinishDeps = {}): Promise<FinishResult> {
  const room = o.scene === "room";
  if (room && !d.people) throw new Error("clip-hook-finish: a room take cannot be finished without the people's outline (deps.people)");
  const b = await probe(d, base), t = await probe(d, take);
  const S = Math.max(1, Math.round(Math.min(b.w, b.h) / FINISH.analysis_short_side)), w = Math.round(b.w / S), h = Math.round(b.h / S), px = w * h;
  const O = await frames(d, base, w, h, 30, o.seconds), T = await frames(d, take, w, h, null, null);
  const n = Math.min(Math.round(o.seconds * 30), O.length);
  if (n < 30 || T.length < 12) return { ok: false, reason: "too_short", stats: { frames: n, take_fps: t.fps } };
  const Og = O.slice(0, n).map((f) => blur(gray(f, px), w, h, 1.5)), Tg = T.map((f) => blur(gray(f, px), w, h, 1.5));
  const off = bestOffset(Og, Tg, t.fps), idx = Array.from({ length: n }, (_, i) => Math.max(0, Math.min(T.length - 1, Math.round((i / 30 + off) * t.fps))));
  const med = (v: number[]) => v.slice().sort((x, y) => x - y)[v.length >> 1];
  // sky: where the take sits, frame by frame, and the frames the camera swings through (left as filmed). Until Dec 9
  // 2026 this was ONE shift for the whole take, and none at all once it passed 8 px: on the first customer clip (a
  // hand-held camera that swings down and back, then drifts) all four takes were refused as "redrawn" though the
  // engine had kept the scene; the stored test takes show the same on a smaller scale (a take 11 px off that passed
  // with its patch out of place).
  const steps = room ? null : cameraSteps(Og, w, h), way = steps ? cameraWay(steps) : null;
  const speeds = room ? null : (o.speeds && o.speeds.length >= n ? o.speeds.slice(0, n) : steps!.map((s) => Math.hypot(s[0], s[1]))), fast = speeds ? fastFrames(speeds) : null;
  // sky: what does not move with the far background (a stream's chat, a logo, a person close by) is neither looked at nor patched (screenApart)
  const screen = way ? screenApart(O.slice(0, n), way.at, w, h) : null;
  const track = room ? null : shiftTrack(Og, Tg, idx, w, h, fast);
  const real = track ? track.map((t) => [Math.round(t[0] * S), Math.round(t[1] * S)] as [number, number]) : null, same = !real || real.every((t) => t[0] === real[0][0] && t[1] === real[0][1]);
  let dx = track ? med(track.map((t) => t[0])) * S : 0, dy = track ? med(track.map((t) => t[1])) * S : 0;
  // rooms keep their one shift for the take that no size-and-place line could be fitted to, exactly as before
  if (room) { const sh: Array<[number, number]> = []; for (let i = 0; i < n; i += 6) sh.push(findShift(Og[i], Tg[idx[i]], w, h)); dx = med(sh.map((s) => s[0])) * S; dy = med(sh.map((s) => s[1])) * S; if (Math.abs(dx) > FINISH.max_shift_px || Math.abs(dy) > FINISH.max_shift_px) dx = dy = 0; }
  const plane = (f: Uint8Array, c: number) => { const p = new Float32Array(px); for (let i = 0; i < px; i++) p[i] = f[3 * i + c]; return p; };
  // rooms: a shift and a scale, one straight line over the take (the sky way keeps its one shift: it was tested so)
  const sim = room ? similarityOverTake(Og, Tg, idx, w, h) : null;
  const moved = (p: F32, i: number) => {
    if (sim) { const k = sim.k[i], u = sim.u[i], v = sim.v[i], q = new Float32Array(px); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) q[y * w + x] = sample(p, w, h, k * x + u, k * y + v); return q; }
    const tx = real ? real[i][0] / S : dx / S, ty = real ? real[i][1] / S : dy / S; // sky: the very place the merge will use (whole real pixels)
    if (!tx && !ty) return p; const q = new Float32Array(px); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) q[y * w + x] = sample(p, w, h, x + tx, y + ty); return q; };
  const calmAt = (i: number) => !fast?.[i] || !fast.some((v) => !v); // colours are fitted on calm frames (on all, if there is none)
  const gains: Array<[number, number]> = [0, 1, 2].map((c) => { const xs: number[] = [], ys: number[] = []; for (let i = 0; i < n; i += 6) { if (!calmAt(i)) continue; const a = moved(plane(T[idx[i]], c), i), bb = plane(O[i], c); for (let q = 0; q < px; q += 2) { xs.push(a[q]); ys.push(bb[q]); } } return fitGain(Float32Array.from(xs), Float32Array.from(ys)); });
  // rooms: who is in the picture, and the strip around them where nothing may start
  let people: Uint8Array[] | null = null, band: Uint8Array[] | null = null;
  if (room) {
    const raw = await d.people!(O.slice(0, n), w, h); if (raw.length < n) throw new Error(`clip-hook-finish: the people's outline came back for ${raw.length} of ${n} frames`);
    people = raw.slice(0, n).map((m) => { const b = new Uint8Array(px); for (let q = 0; q < px; q++) b[q] = m[q] > FINISH.person_threshold ? 1 : 0; return b; });
    band = people.map((m) => boxMorph(m, w, h, FINISH.person_band, false));
  }
  const comps: Array<Array<{ px: Int32Array; mass: number }>> = [], diffs: Array<F32 | null> = [];
  const zn = room ? null : o.zone ?? null, outside: number[] = [];
  for (let i = 0; i < n; i++) {
    if (fast?.[i]) { comps.push([]); diffs.push(null); continue; } // the camera is mid-swing: nothing of the take is let in on this frame
    const a = lab([0, 1, 2].map((c) => { const p = moved(plane(T[idx[i]], c), i); for (let q = 0; q < px; q++) p[q] = Math.max(0, Math.min(255, p[q] * gains[c][0] + gains[c][1])); return p; }), px).map((p) => blur(p, w, h, 2.0));
    const bL = lab(O[i], px).map((p) => blur(p, w, h, 2.0)), dd = new Float32Array(px);
    for (let q = 0; q < px; q++) dd[q] = Math.sqrt((a[0][q] - bL[0][q]) ** 2 + 1.5 * (a[1][q] - bL[1][q]) ** 2 + 1.5 * (a[2][q] - bL[2][q]) ** 2);
    if (screen) { const sc = screen[i]; for (let q = 0; q < px; q++) if (sc[q]) dd[q] = 0; }
    comps.push(components(dd, w, h, room ? null : o.zone ?? null, band ? band[i] : null)); diffs.push(room ? null : dd);
    if (zn) { let over = 0, cnt = 0; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { if (x >= zn.x0 * w && x < zn.x1 * w && y >= zn.y0 * h && y < zn.y1 * h) continue; cnt++; if (dd[y * w + x] > FINISH.seed_threshold) over++; } if (cnt > px * 0.1) outside.push((over / cnt) * 100); }
  }
  // The one thing that lasts is followed over the frames that were looked at: a frame the camera swings through is
  // stepped over, not counted as "it was gone" (a jolt of the camera in the middle of an explosion cut it in two, and
  // only the half after the jolt was kept: the smoke came from nowhere).
  const seen = comps.map((_, i) => i).filter((i) => !fast?.[i]), tracked = strongestTrack(seen.map((i) => comps[i]), w, h);
  const kept: Uint8Array[] = comps.map(() => new Uint8Array(px)); seen.forEach((i, k) => { kept[i] = tracked[k]; });
  const span = eventSpan(kept), eventFrames = span.frames, eventFirst = span.first;
  // rooms: once the event is known, the strip between it and a person belongs to it
  if (band) for (let i = 0; i < n; i++) { if (!kept[i].some((v) => v)) continue; const near = boxMorph(kept[i], w, h, FINISH.person_join, false), b = band[i]; for (let q = 0; q < px; q++) if (near[q] && b[q]) kept[i][q] = 1; }
  const patch = softPatch(kept, w, h, o.tail ?? FINISH.tail_frames);
  // sky: what sits on the screen stays the footage, so the event passes behind it
  if (screen) for (let i = 0; i < n; i++) { const m = patch[i], soft = blur(Float32Array.from(screen[i]), w, h, 1.0); for (let q = 0; q < px; q++) m[q] *= 1 - Math.min(1, soft[q] * 1.6); }
  // rooms: the people stay the footage, so the event passes behind them
  if (people) { const core = peopleCore(people, w, h); for (let i = 0; i < n; i++) { const m = patch[i], c = core[i]; for (let q = 0; q < px; q++) m[q] *= 1 - c[q]; } }
  const share = patch.map((m) => { let s = 0; for (let q = 0; q < px; q++) s += m[q]; return (s / px) * 100; });
  const peak = Math.max(...share), mean = share.reduce((x, y) => x + y, 0) / n, step = Math.max(0, ...share.slice(1).map((v, i) => Math.abs(v - share[i])));
  const r2 = (v: number) => Math.round(v * 100) / 100;
  const left = room ? null : leftOut(diffs, patch, w, h, o.zone ?? null);
  const stats: FinishStats = { frames: n, take_fps: t.fps, time_offset_s: Math.round(off * 1000) / 1000, shift_px: [r2(dx), r2(dy)], gains: [r2(gains[0][0]), r2(gains[1][0]), r2(gains[2][0])], patch_mean_pct: r2(mean), patch_peak_pct: r2(peak), patch_biggest_step_pct: r2(step), event_frames: eventFrames, event_seconds: r2(eventFrames / 30), event_first_frame: eventFirst,
    ...(real ? { shift_range_px: [Math.max(...real.map((t) => t[0])) - Math.min(...real.map((t) => t[0])), Math.max(...real.map((t) => t[1])) - Math.min(...real.map((t) => t[1]))] as [number, number], fast_frames: fast!.reduce((a, v) => a + v, 0), left_out_pct: r2(left!.share * 100), left_out_peak_pct: r2(left!.peak * 100), outside_pct: outside.length ? r2(med(outside)) : null, screen_pct: screen ? r2(Math.max(...screen.map((m) => m.reduce((a, v) => a + v, 0))) / px * 100) : 0, travel_px: [Math.round(way!.travel[0] * S), Math.round(way!.travel[1] * S)] as [number, number] } : {}),
    ...(room ? { scale: sim ? [Math.round(sim.k[0] * 10000) / 10000, Math.round(sim.k[n - 1] * 10000) / 10000] as [number, number] : null, scale_frames: sim?.frames ?? 0, scale_line: sim?.line ?? null, people_pct: r2(people!.reduce((a, m) => { let c = 0; for (let q = 0; q < px; q++) c += m[q]; return a + c / px; }, 0) / n * 100) } : {}) };
  // A redrawn scene changes much of the picture for the whole take; a tall event (a rocket's smoke column) changes a lot
  // only at its peak. On the 16 far takes of Dec 6 2026: redrawn takes peaked at 45-100 % with a mean of 34-89 %; usable
  // ones peaked at 8-36 % with a mean of 3-20 %. The first limit (34 % peak alone) refused a good rocket at 35 %.
  const no = refusalOf({ peak, mean, outside: outside.length ? med(outside) : null, left_out: left ? left.share * 100 : null, max_share_pct: o.max_share_pct, max_mean_pct: o.max_mean_pct });
  if (no) return { ok: false, reason: no, stats };
  // the patch as a small grey video; ffmpeg lines the take up (same offset, shift, gains) and merges through it
  const mfile = `${d.tmp ?? out}.matte.raw`, mbuf = Buffer.alloc(px * n); patch.forEach((m, i) => { for (let q = 0; q < px; q++) mbuf[i * px + q] = Math.round(m[q] * 255); });
  await writeFile(mfile, mbuf);
  try {
    const graph = finishGraph({ w: b.w, h: b.h, n, off, gains, S, ix: real ? real[0][0] : Math.round(dx), iy: real ? real[0][1] : Math.round(dy), line: sim?.line ?? null, track: same ? null : real });
    await (d.run ?? run)(d.ffmpeg ?? "ffmpeg", ["-v", "error", "-nostdin", "-y", "-i", base, "-i", take, "-f", "rawvideo", "-pix_fmt", "gray", "-s", `${w}x${h}`, "-r", "30", "-i", mfile, "-filter_complex", graph, ...ENCODE, out]);
  } finally { await rm(mfile, { force: true }); }
  return { ok: true, stats };
}


/** The camera in a clip's opening, measured on the file before anything is spent: its speed per frame (small pixels),
 *  how many frames it swings through too fast for a take to be lined up, and whether enough of the opening is calm
 *  for an event to show at all. */
export async function cameraOf(base: string, seconds: number, d: FinishDeps = {}): Promise<{ speeds: number[]; frames: number; fast_frames: number; fastest: number; too_fast: boolean; /** how far the camera travels over the opening, as a share of the picture's width and of its height (0.5 = half of it) */ travel?: [number, number] }> {
  const b = await probe(d, base), S = Math.max(1, Math.round(Math.min(b.w, b.h) / FINISH.analysis_short_side)), w = Math.round(b.w / S), h = Math.round(b.h / S), px = w * h;
  const O = (await frames(d, base, w, h, 30, seconds)).slice(0, Math.round(seconds * 30)), steps = cameraSteps(O.map((f) => blur(gray(f, px), w, h, 1.5)), w, h), speeds = steps.map((s) => Math.hypot(s[0], s[1]));
  const fast = fastFrames(speeds).reduce((a, v) => a + v, 0), t = cameraWay(steps).travel;
  return { speeds, frames: speeds.length, fast_frames: fast, fastest: Math.round(Math.max(0, ...speeds) * 10) / 10, too_fast: speeds.length > 0 && fast / speeds.length >= FINISH.fast_refuse_share, travel: [Math.round((t[0] / w) * 1000) / 1000, Math.round((t[1] / h) * 1000) / 1000] };
}

/** Can THIS server finish a room hook? Asked of the server itself before a room hook is offered or paid for
 *  (studio-clip-hook.ts roomsReady), so that a server that cannot never sells one:
 *    - the people's outline on two small frames: the model is there, loads and answers with planes of 0 to 1;
 *    - the room graph, the very one a hook uses (finishGraph), on a generated picture: this ffmpeg has every filter
 *      and option in it (a size and a place set frame by frame, the smeared margin, the merge through a patch) and
 *      the encoder. The Mac this was written on is not the server: its ffmpeg was never tried by hand. */
export async function roomProbe(d: FinishDeps = {}): Promise<{ ok: boolean; why: string | null }> {
  const short = (e: unknown) => String((e as any)?.message ?? e).replace(/\s+/g, " ").slice(0, 240);
  if (!d.people) return { ok: false, why: "no people's outline" };
  try {
    const w = 36, h = 64, px = w * h, frames = [0, 1].map((f) => { const b = new Uint8Array(px * 3); for (let q = 0; q < px; q++) { b[3 * q] = (q * 7 + f * 40) & 255; b[3 * q + 1] = (q >> 3) & 255; b[3 * q + 2] = 128; } return b; });
    const m = await d.people(frames, w, h);
    if (m.length !== 2 || m.some((pl) => pl.length !== px || pl.some((v) => !(v >= 0 && v <= 1)))) return { ok: false, why: "the outline's answer is not a plane of 0 to 1 per frame" };
  } catch (e) { return { ok: false, why: `outline: ${short(e)}` }; }
  let dir: string | null = null;
  try {
    dir = await mkdtemp(join(tmpdir(), "clip-hook-probe-"));
    const W = 180, H = 320, sw = 45, sh = 80, n = 12, mfile = join(dir, "patch.raw"), out = join(dir, "out.mp4"), mbuf = Buffer.alloc(sw * sh * n);
    for (let i = 0; i < n; i++) for (let y = 20; y < 50; y++) for (let x = 10; x < 30; x++) mbuf[i * sw * sh + y * sw + x] = 255;
    await writeFile(mfile, mbuf);
    const graph = finishGraph({ w: W, h: H, n, off: 0.02, gains: [[1.02, -1], [0.98, 1], [1, 0]], S: 4, ix: 0, iy: 0, line: { k: [0.0002, 0.99], u: [0.01, 0.4], v: [-0.01, 0.6] } });
    await (d.run ?? run)(d.ffmpeg ?? "ffmpeg", ["-v", "error", "-nostdin", "-y", "-f", "lavfi", "-i", `testsrc=s=${W}x${H}:r=30:d=0.5`, "-f", "lavfi", "-i", `testsrc=s=${W + 8}x${H + 16}:r=24:d=0.5`, "-f", "rawvideo", "-pix_fmt", "gray", "-s", `${sw}x${sh}`, "-r", "30", "-i", mfile, "-filter_complex", graph, ...ENCODE, out]);
    if (!d.run && !((await stat(out)).size > 0)) return { ok: false, why: "ffmpeg wrote nothing" };
    return { ok: true, why: null };
  } catch (e) { return { ok: false, why: `ffmpeg: ${short(e)}` }; }
  finally { if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}
