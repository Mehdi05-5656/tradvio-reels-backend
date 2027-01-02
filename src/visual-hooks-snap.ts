// The snap between what was filmed and what was made (owner, Jan 1 2027: "make it like whoop back to normal ... I don't want a
// weird animation or an iMovie transition"). A hook used to end in a hard cut. Now, over a sixth of a second, the foot is pulled
// towards the shape of the hand, and the hand that takes its place comes out of the shape of the foot. Every frame is one
// picture or the other, never half of each (that is a see-through foot over a hand), so there is no fade and no flash,
// nothing else in the picture moves, and it lands on the frame that was asked for.
// Tried and dropped (Jan 2 2027): shrinking and springing the hands' patch as well. A face beside the hands bends with it.
//
// Why not the engine: asked to turn the feet back at a given second it did so in one run of four, and its own change was a
// five-frame ghosted fade (ugc-lab/footify/api/back-*, Jan 1 2027).
//
// Plain arithmetic in small steps: the server's other work goes on between the rows.
export type Plane = { w: number; h: number; d: Float32Array };
/** How far along the change is in each of its frames: a sixth of a second of them. */
export const snapSteps = (fps: number) => { const n = Math.max(4, Math.round(fps / 6)); return Array.from({ length: n }, (_, i) => Math.round(((i + 1) / (n + 1)) * 1000) / 1000); };
const breathe = () => new Promise<void>((r) => setImmediate(r));

/** A plane made smaller by averaging, to `w` wide. */
export function shrink(src: Uint8Array, sw: number, sh: number, w: number): Plane {
  const h = Math.max(8, Math.round((sh * w) / sw)), d = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor((y * sh) / h), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * sh) / h));
    for (let x = 0; x < w; x++) { const x0 = Math.floor((x * sw) / w), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * sw) / w)); let s = 0; for (let j = y0; j < y1; j++) for (let i = x0, p = j * sw + x0; i < x1; i++, p++) s += src[p]; d[y * w + x] = s / ((y1 - y0) * (x1 - x0)); }
  }
  return { w, h, d };
}
/** A soft average over (2r+1) points each way, twice. */
function soften(p: Plane, r: number): Plane {
  const { w, h } = p, n = 2 * r + 1; let a = p.d;
  for (let k = 0; k < 2; k++) {
    const b = new Float32Array(w * h), c = new Float32Array(w * h);
    for (let y = 0; y < h; y++) { let s = 0; for (let i = -r; i <= r; i++) s += a[y * w + Math.min(w - 1, Math.max(0, i))]; for (let x = 0; x < w; x++) { b[y * w + x] = s / n; s += a[y * w + Math.min(w - 1, x + r + 1)] - a[y * w + Math.max(0, x - r)]; } }
    for (let x = 0; x < w; x++) { let s = 0; for (let i = -r; i <= r; i++) s += b[Math.min(h - 1, Math.max(0, i)) * w + x]; for (let y = 0; y < h; y++) { c[y * w + x] = s / n; s += b[Math.min(h - 1, y + r + 1) * w + x] - b[Math.max(0, y - r) * w + x]; } }
    a = c;
  }
  return { w, h, d: a };
}
const at = (p: Plane, x: number, y: number) => { const X = Math.min(p.w - 1.001, Math.max(0, x)), Y = Math.min(p.h - 1.001, Math.max(0, y)), i = X | 0, j = Y | 0, a = X - i, b = Y - j, q = j * p.w + i; return (p.d[q] * (1 - a) + p.d[q + 1] * a) * (1 - b) + (p.d[q + p.w] * (1 - a) + p.d[q + p.w + 1] * a) * b; };
const resize = (p: Plane, w: number, h: number, k: number): Plane => { const d = new Float32Array(w * h), fx = p.w / w, fy = p.h / h; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d[y * w + x] = at(p, (x + 0.5) * fx - 0.5, (y + 0.5) * fy - 0.5) * k; return { w, h, d }; };

/** Where every point of `a` is found in `b`: from coarse to fine, smooth everywhere (Horn and Schunck, with warping). */
export async function movement(a: Plane, b: Plane, smooth = 14): Promise<[Plane, Plane]> {
  const A = [soften(a, 2)], B = [soften(b, 2)];
  while (A[0].w > 20 && A[0].h > 20 && A.length < 6) { const w = A[0].w >> 1, h = A[0].h >> 1; A.unshift(resize(soften(A[0], 1), w, h, 1)); B.unshift(resize(soften(B[0], 1), w, h, 1)); }
  let u: Plane = { w: A[0].w, h: A[0].h, d: new Float32Array(A[0].w * A[0].h) }, v: Plane = { ...u, d: new Float32Array(u.d.length) };
  for (let l = 0; l < A.length; l++) {
    const p = A[l], q = B[l], { w, h } = p, n = w * h;
    if (l) { u = resize(u, w, h, w / u.w); v = resize(v, w, h, h / v.h); }
    for (let round = 0; round < 3; round++) {
      const ix = new Float32Array(n), iy = new Float32Array(n), c = new Float32Array(n);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = y * w + x, X = x + u.d[i], Y = y + v.d[i], gx = ((at(q, X + 1, Y) - at(q, X - 1, Y)) / 2 + (p.d[y * w + Math.min(w - 1, x + 1)] - p.d[y * w + Math.max(0, x - 1)]) / 2) / 2, gy = ((at(q, X, Y + 1) - at(q, X, Y - 1)) / 2 + (p.d[Math.min(h - 1, y + 1) * w + x] - p.d[Math.max(0, y - 1) * w + x]) / 2) / 2;
        ix[i] = gx; iy[i] = gy; c[i] = at(q, X, Y) - p.d[i] - gx * u.d[i] - gy * v.d[i];
      }
      for (let k = 0; k < 60; k++) {
        // over the array itself, so each pass already uses what the one before it found
        for (let y = 0; y < h; y++) { const up = y ? -w : 0, dn = y < h - 1 ? w : 0; for (let x = 0; x < w; x++) { const i = y * w + x, lf = x ? -1 : 0, rt = x < w - 1 ? 1 : 0, mu = (u.d[i + lf] + u.d[i + rt] + u.d[i + up] + u.d[i + dn]) / 4, mv = (v.d[i + lf] + v.d[i + rt] + v.d[i + up] + v.d[i + dn]) / 4, t = (ix[i] * mu + iy[i] * mv + c[i]) / (smooth * smooth + ix[i] * ix[i] + iy[i] * iy[i]); u.d[i] = mu - ix[i] * t; v.d[i] = mv - iy[i] * t; } }
        if (n > 8000 && k % 10 === 9) await breathe();
      }
    }
  }
  return [u, v];
}
/** One frame of the change from `a` to `b`, the same instant as full-size planes one after another (yuv444p), `t` of the way along. */
export async function between(a: Uint8Array, b: Uint8Array, w: number, h: number, t: number, small = 216): Promise<Buffer> {
  // before the middle it is `a` on its way to the shape of `b`; after it, `b` on its way out of the shape of `a`
  const [src, other, far] = t < 0.5 ? [a, b, t] : [b, a, 1 - t], so = shrink(other, w, h, small), ss = shrink(src, w, h, small), [u, v] = await movement(so, ss);
  const size = w * h, out = Buffer.allocUnsafe(size * 3), kx = so.w / w, ky = so.h / h;
  for (let y = 0; y < h; y++) {
    const Y = (y + 0.5) * ky - 0.5;
    for (let x = 0; x < w; x++) {
      const X = (x + 0.5) * kx - 0.5, i = y * w + x, px = Math.min(w - 1.001, Math.max(0, x + (at(u, X, Y) / kx) * far)), py = Math.min(h - 1.001, Math.max(0, y + (at(v, X, Y) / ky) * far));
      const c0 = px | 0, r0 = py | 0, p = px - c0, q = py - r0;
      for (let c = 0, o = r0 * w + c0; c < 3; c++, o += size) out[i + c * size] = Math.round((src[o] * (1 - p) + src[o + 1] * p) * (1 - q) + (src[o + w] * (1 - p) + src[o + w + 1] * p) * q);
    }
    if (y % 24 === 23) await breathe();
  }
  return out;
}
