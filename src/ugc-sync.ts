// Clone8 Studio: UGC Skills, the line-up by sound (docs/ugc-skills/PLAN.md, PHASE1.md).
//
// A creator can film a body take while a guide video plays on their laptop. The guide's sound is: one rising sweep,
// three beeps on three notes (at 1, 2 and 3 s), then silence for the whole body, then one falling sweep after it.
// This file makes those sounds (the guide video carries the very same signal) and finds them in a take's sound: at
// which second the body starts, how the two devices' clocks differ, and how sure it is. It refuses when unsure, so a
// video is never lined up on a guess.
//
// Ported from ugc-lab/ugc-skills/phase1/tools/{common,sync}.py, where it was measured on stand-in takes (Dec 7 2026):
// body start within 4 ms; on 12 real videos that never had these sounds the count-in "matched" at most 0.09 and the
// end sound at most 0.19, hence the limits below. Not yet measured in a real room with a real laptop and phone.

export const SYNC_RATE = 16000;
export const SYNC_LIMITS = { countin: 0.25, countin_over_next: 2.0, end: 0.35, rate: 0.01 } as const;
export type GuideTiming = { lead_s: number; countin_s: number; tail_s: number; end_marker_after_s: number };
export type LineUp =
  | { ok: true; body_start_s: number; rate: number; match: number; next_best: number; end_match: number; drift_ms: number }
  | { ok: false; why: string; code: "ugc_no_sound" | "ugc_guide_not_heard" | "ugc_end_missing" | "ugc_speed_differs"; match?: number; next_best?: number };

const envelope = (n: number, sr: number, a: number, b: number) => {
  const e = new Float64Array(n).fill(1), na = Math.floor(a * sr), nb = Math.floor(b * sr);
  for (let i = 0; i < na; i++) e[i] = na > 1 ? i / (na - 1) : 1;
  for (let i = 0; i < nb; i++) e[n - nb + i] = nb > 1 ? 1 - i / (nb - 1) : 0;
  return e;
};
/** The marker: a sweep between 1.5 and 4 kHz. Rising before the body, falling after, so neither is taken for the other. */
export function chirp(sr: number, up = true, f0 = 1500, f1 = 4000, dur = 0.3): Float64Array {
  if (!up) [f0, f1] = [f1, f0];
  const n = Math.floor(dur * sr), e = envelope(n, sr, 0.02, 0.02), x = new Float64Array(n);
  for (let i = 0; i < n; i++) { const t = i / sr; x[i] = Math.sin(2 * Math.PI * (f0 * t + ((f1 - f0) * t * t) / (2 * dur))) * e[i]; }
  return x;
}
export function beep(sr: number, f: number, dur = 0.12): Float64Array {
  const n = Math.floor(dur * sr), e = envelope(n, sr, 0.01, 0.01), x = new Float64Array(n);
  for (let i = 0; i < n; i++) x[i] = Math.sin((2 * Math.PI * f * i) / sr) * e[i];
  return x;
}
export const BEEP_NOTES = [1568, 1760, 1976] as const;
/** Marker at 0, beeps at 1, 2, 3 s; the body starts at countin_s with no sound of ours in it. */
export function countin(sr: number, countinS = 4): Float64Array {
  const x = new Float64Array(Math.floor(countinS * sr));
  const add = (at: number, s: Float64Array) => { for (let i = 0; i < s.length && at + i < x.length; i++) x[at + i] += s[i]; };
  add(0, chirp(sr));
  BEEP_NOTES.forEach((f, k) => add(Math.floor((k + 1) * sr), beep(sr, f)));
  return x;
}

// ---------------------------------------------------------------------------------------------------
// A small FFT (radix 2, in place) for the matched filter; no dependency.
// ---------------------------------------------------------------------------------------------------
function fft(re: Float64Array, im: Float64Array, inverse = false): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { const tr = re[i]; re[i] = re[j]; re[j] = tr; const ti = im[i]; im[i] = im[j]; im[j] = ti; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inverse ? 2 : -2) * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}
const pow2 = (n: number) => { let p = 1; while (p < n) p <<= 1; return p; };

/** Keep only 1 to 5 kHz: where the guide's sounds are, and little of a voice's power is. */
export function band(x: Float64Array, sr = SYNC_RATE, lo = 1000, hi = 5000): Float64Array {
  const N = pow2(x.length), re = new Float64Array(N), im = new Float64Array(N);
  re.set(x); fft(re, im);
  for (let k = 0; k < N; k++) { const f = (Math.min(k, N - k) * sr) / N; if (f < lo || f > hi) { re[k] = 0; im[k] = 0; } }
  fft(re, im, true);
  return re.subarray(0, x.length).slice();
}
/** Matched filter, normalised: 1.0 would be a perfect copy of `ref` starting at that sample. */
export function xcorr(x: Float64Array, ref: Float64Array): Float64Array {
  const N = pow2(x.length + ref.length - 1);
  const ar = new Float64Array(N), ai = new Float64Array(N), br = new Float64Array(N), bi = new Float64Array(N);
  ar.set(x); br.set(ref); fft(ar, ai); fft(br, bi);
  for (let k = 0; k < N; k++) { const r = ar[k] * br[k] + ai[k] * bi[k], i = ai[k] * br[k] - ar[k] * bi[k]; ar[k] = r; ai[k] = i; }
  fft(ar, ai, true);
  const e = new Float64Array(x.length + 1);
  for (let i = 0; i < x.length; i++) e[i + 1] = e[i] + x[i] * x[i];
  let refE = 0; for (let i = 0; i < ref.length; i++) refE += ref[i] * ref[i];
  const out = new Float64Array(x.length), rn = Math.sqrt(refE);
  for (let i = 0; i < x.length; i++) { const end = Math.min(i + ref.length, x.length); out[i] = ar[i] / (Math.sqrt(Math.max(e[end] - e[i], 1e-12)) * rn); }
  return out;
}
function peak(c: Float64Array, lo: number, hi: number, guard: number, sr: number): { t: number; v: number; second: number } | null {
  lo = Math.max(0, lo); hi = Math.min(hi, c.length);
  if (hi <= lo) return null;
  let i = lo; for (let k = lo; k < hi; k++) if (c[k] > c[i]) i = k;
  let second = 0; for (let k = lo; k < hi; k++) if ((k < i - guard || k >= i + guard) && c[k] > second) second = c[k];
  let frac = 0;
  if (i > 0 && i < c.length - 1) { const a = c[i - 1], b = c[i], d = c[i + 1], den = a - 2 * b + d; if (Math.abs(den) > 1e-12) frac = (0.5 * (a - d)) / den; }
  return { t: (i + frac) / sr, v: c[i], second };
}

const r4 = (n: number) => Math.round(n * 1e4) / 1e4, r3 = (n: number) => Math.round(n * 1e3) / 1e3;
/** Where the body starts in a take's sound (mono, SYNC_RATE), for a guide with this timing and a body this long. */
export function lineUp(samples: Float64Array, guide: GuideTiming, bodySeconds: number, sr = SYNC_RATE): LineUp {
  if (samples.length < sr) return { ok: false, code: "ugc_no_sound", why: "This take has no sound to line up by" };
  const x = band(samples, sr);
  const ci = band(countin(sr, guide.countin_s), sr).subarray(0, Math.floor(3.2 * sr));
  const p = peak(xcorr(x, ci), 0, x.length, sr, sr);
  if (!p) return { ok: false, code: "ugc_no_sound", why: "This take has no sound to line up by" };
  if (p.v < SYNC_LIMITS.countin || p.v < SYNC_LIMITS.countin_over_next * p.second)
    return { ok: false, code: "ugc_guide_not_heard", match: r3(p.v), next_best: r3(p.second), why: "The guide's count-in is not heard in this take. Film with the guide playing at a normal volume and the phone already recording, or use this take as a free one." };
  const nominal = guide.countin_s + bodySeconds + guide.end_marker_after_s;
  const q = peak(xcorr(x, band(chirp(sr, false), sr)), Math.floor((p.t + nominal - 0.6) * sr), Math.floor((p.t + nominal + 0.6) * sr), Math.floor(sr / 10), sr);
  if (!q || q.v < SYNC_LIMITS.end)
    return { ok: false, code: "ugc_end_missing", match: r3(p.v), next_best: r3(p.second), why: "The guide's last sound is missing: the recording stopped before the guide said DONE." };
  const rate = (q.t - p.t) / nominal;
  if (Math.abs(rate - 1) > SYNC_LIMITS.rate)
    return { ok: false, code: "ugc_speed_differs", match: r3(p.v), next_best: r3(p.second), why: "The guide was paused or skipped while this take was filmed." };
  return { ok: true, body_start_s: r4(p.t + guide.countin_s * rate), rate: Math.round(rate * 1e6) / 1e6, match: r3(p.v), next_best: r3(p.second), end_match: r3(q.v), drift_ms: Math.round((rate - 1) * bodySeconds * 10000) / 10 };
}
/** A finished video must carry none of the guide's sounds (the same limits as the measurement in the header, with room). */
export function guideLeak(samples: Float64Array, sr = SYNC_RATE): { ok: boolean; countin: number; end: number } {
  const x = band(samples, sr);
  const max = (c: Float64Array) => { let m = 0; for (let i = 0; i < c.length; i++) if (c[i] > m) m = c[i]; return m; };
  const a = max(xcorr(x, band(countin(sr), sr).subarray(0, Math.floor(3.2 * sr)))), b = max(xcorr(x, band(chirp(sr, false), sr)));
  return { ok: a < 0.2 && b < 0.3, countin: r3(a), end: r3(b) };
}

/** A take that holds only part of the guide (owner, Dec 7 2026: "it should account for if they start recording late
 *  and fall into the video"): the whole guide when it is there (lineUp), else the count-in alone (the phone stopped
 *  early), else the closing sweep alone (the phone started late). `covers` is the stretch of the body, in body
 *  seconds, that the take has; `body_start_s` may be negative (the body began before the phone started). */
export type PartLineUp =
  | { ok: true; body_start_s: number; rate: number; covers: { from: number; to: number }; by: "both" | "countin" | "end"; match: number }
  | { ok: false; code: "ugc_no_sound" | "ugc_guide_not_heard" | "ugc_speed_differs"; why: string; match?: number };
export function lineUpPart(samples: Float64Array, guide: GuideTiming, bodySeconds: number, sr = SYNC_RATE): PartLineUp {
  const takeS = samples.length / sr;
  const cover = (start: number, rate: number) => ({ from: r3(Math.max(0, -start / rate)), to: r3(Math.min(bodySeconds, (takeS - start) / rate)) });
  const full = lineUp(samples, guide, bodySeconds, sr);
  if (full.ok === true) { const f = full as Extract<LineUp, { ok: true }>; return { ok: true, body_start_s: f.body_start_s, rate: f.rate, covers: cover(f.body_start_s, f.rate), by: "both", match: f.match }; }
  const no = full as Extract<LineUp, { ok: false }>;
  if (no.code === "ugc_no_sound" || no.code === "ugc_speed_differs") return { ok: false, code: no.code, why: no.why, match: no.match };
  if (no.code === "ugc_end_missing") {
    // the count-in is there and clear: the body starts right after it; the phone stopped before the end
    const x = band(samples, sr), ci = band(countin(sr, guide.countin_s), sr).subarray(0, Math.floor(3.2 * sr));
    const p = peak(xcorr(x, ci), 0, x.length, sr, sr)!;
    const start = r4(p.t + guide.countin_s);
    return { ok: true, body_start_s: start, rate: 1, covers: cover(start, 1), by: "countin", match: r3(p.v) };
  }
  // no count-in: the closing sweep alone, if it stands out in the whole take
  const x = band(samples, sr);
  const q = peak(xcorr(x, band(chirp(sr, false), sr)), 0, x.length, Math.floor(sr / 2), sr);
  if (q && q.v >= SYNC_LIMITS.end && q.v >= SYNC_LIMITS.countin_over_next * q.second) {
    const start = r4(q.t - guide.end_marker_after_s - bodySeconds);
    return { ok: true, body_start_s: start, rate: 1, covers: cover(start, 1), by: "end", match: r3(q.v) };
  }
  return { ok: false, code: "ugc_guide_not_heard", match: no.match, why: "None of the guide's sounds are in this take (its count-in at the start or its sweep at the end)." };
}
