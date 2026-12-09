// Where a take is quiet (owner, Dec 8 2026: "they can plan and pause and then resume talking on their own, all in
// one take, and we will cut the dead space out for them").
//
// The words' times say roughly where the talking is; the sound itself says exactly where it stops and starts. A
// transcriber often stretches a word's end over the silence after it, so a real two-second stop can look like half a
// second between words. This file reads the take's loudness (20 ms at a time) and returns its quiet stretches; the
// plan (ugc-talk.ts keepSegs) cuts inside them. A click or a key press in a pause (the walkthrough's "next") does not
// end the pause. Pure ffmpeg and arithmetic; when it cannot tell (no contrast, no sound), the word times are used alone.
import { execFile } from "node:child_process";

export type Quiet = { from: number; to: number };
export const QUIET = { rate: 8000, hop: 0.02, min_s: 0.25, bridge_frames: 3, contrast_db: 12 } as const;
const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** How loud each 20 ms is, in dB (16-bit mono sound). */
export function levels(pcm: Int16Array, rate: number = QUIET.rate, hop: number = QUIET.hop): Float32Array {
  const n = Math.max(1, Math.round(rate * hop)), out = new Float32Array(Math.floor(pcm.length / n));
  for (let f = 0; f < out.length; f++) { let s = 0; const a = f * n; for (let i = 0; i < n; i++) { const x = pcm[a + i] / 32768; s += x * x; } out[f] = 10 * Math.log10(s / n + 1e-10); }
  return out;
}
/** The quiet stretches of at least QUIET.min_s. The line between quiet and talking is set from this take's own
 *  room tone and voice (its quietest and loudest tenths); a loud blip of up to 60 ms inside a quiet stretch (a click,
 *  a key) is part of it. Nothing when the take has no clear difference between the two. */
export function quietSpans(lv: Float32Array, hop: number = QUIET.hop): Quiet[] {
  if (lv.length < 10) return [];
  const sorted = Float32Array.from(lv).sort(), floor = sorted[Math.floor(sorted.length * 0.1)], voice = sorted[Math.floor(sorted.length * 0.9)];
  if (voice - floor < QUIET.contrast_db) return [];
  const th = Math.min(voice - 14, Math.max(floor + 8, (floor + voice) / 2));
  const quiet = Array.from(lv, (x) => x < th);
  // bridge short loud blips that have quiet on both sides
  for (let i = 0; i < quiet.length; i++) {
    if (quiet[i]) continue;
    let j = i; while (j < quiet.length && !quiet[j]) j++;
    if (i > 0 && j < quiet.length && j - i <= QUIET.bridge_frames) { let before = 0; for (let k = i - 1; k >= 0 && quiet[k]; k--) before++; let after = 0; for (let k = j; k < quiet.length && quiet[k]; k++) after++; if (before >= 5 && after >= 5) for (let k = i; k < j; k++) quiet[k] = true; }
    i = j;
  }
  const out: Quiet[] = [];
  for (let i = 0; i < quiet.length; i++) {
    if (!quiet[i]) continue;
    let j = i; while (j < quiet.length && quiet[j]) j++;
    if ((j - i) * hop >= QUIET.min_s) out.push({ from: r3(i * hop), to: r3(j * hop) });
    i = j;
  }
  return out;
}
const netIn = (url: string) => (/^https?:/.test(url) ? ["-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5", "-rw_timeout", "30000000"] : []);
/** A take's quiet stretches, from its sound alone (never its picture); null when it could not be read. */
export async function takeQuiet(url: string, seconds: number): Promise<Quiet[] | null> {
  try {
    const raw = await new Promise<Buffer>((resolve, reject) => execFile("ffmpeg", ["-v", "error", "-nostdin", ...netIn(url), "-t", String(Math.ceil(seconds) + 1), "-i", url, "-vn", "-ac", "1", "-ar", String(QUIET.rate), "-f", "s16le", "-"], { encoding: "buffer", maxBuffer: 48 << 20, timeout: 4 * 60_000 }, (err, out) => (err ? reject(err) : resolve(out as Buffer))));
    if (raw.byteLength < QUIET.rate) return null;
    return quietSpans(levels(new Int16Array(raw.buffer, raw.byteOffset, Math.floor(raw.byteLength / 2))));
  } catch { return null; }
}
