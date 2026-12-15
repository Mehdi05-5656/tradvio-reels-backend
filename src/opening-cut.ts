// The camera cuts in a clip's opening, measured on the clip's own file.
//
// Why this exists (Dec 15 2026, job 0c8221c9): a clip's stored `probe.cuts` are where Clips' FRAMING changes (a new
// crop, a jump to another person), not where the CAMERA cuts, and the framing folds any shot under 0.8 s into its
// neighbour. A clip that opened on a 0.4 s sliver of the shot before was stored with its first cut at 3.87 s, so the
// Viral Hook page offered it, the person paid, and the job (which measures the real opening) refused it. This measures
// the real thing once, cheaply, and the result is kept on the asset as `probe.opening_cut`.
import { command } from "./video-render.js";

/** The same scene score the hook job uses (studio-recast.ts sceneCuts, 0.3), measured on the top of the picture only:
 *  a finished clip has its captions burned in low in the frame (Clips' default sits at 0.7 of the height), and a
 *  caption changing word must never read as a cut. A real cut changes the whole picture, the top included (on the
 *  Dec 15 clip: 0.59 on the whole frame, found at the same 0.4 s on the top 60 %). `within`: the hook's 3 seconds plus
 *  the 0.2 s the hook checks allow (clipCant). */
export const OPENING_CUT = { threshold: 0.3, top: 0.6, scale_w: 320, within: 3.2, /** a change on the clip's first frames is not a shot (the hook checks have always skipped cuts under 0.2 s: on a clip that took a hook fine, ffmpeg read one at 0.03 s) */ min: 0.2 };

/** The first cut that counts, or null: past OPENING_CUT.min. */
export const firstOpeningCut = (cuts: number[]): number | null => cuts.find((t) => t > OPENING_CUT.min) ?? null;
/** ffmpeg arguments: the first `within` seconds (read as an input limit: with `select` dropping frames an output limit
 *  is never reached and the whole clip would be read), top of the picture, every frame whose scene score passes. */
export const openingCutArgs = (file: string, within: number): string[] =>
  ["-v", "info", "-nostdin", "-threads", "2", "-t", String(within), "-i", file, "-an", "-filter_threads", "1",
    "-vf", `crop=iw:trunc(ih*${OPENING_CUT.top}/2)*2:0:0,scale=${OPENING_CUT.scale_w}:-2,select='gt(scene,${OPENING_CUT.threshold})',showinfo`, "-f", "null", "-"];

/** The times (seconds) ffmpeg reported, inside (0, within). */
export const parseCutTimes = (text: string, within: number): number[] =>
  [...text.matchAll(/pts_time:([0-9.]+)/g)].map((m) => Number(m[1])).filter((t) => Number.isFinite(t) && t > 0 && t < within).map((t) => Math.round(t * 100) / 100);

/** The camera cuts in the first `within` seconds of a clip file. Throws when ffmpeg cannot read it. */
export async function openingCuts(file: string, within: number): Promise<number[]> {
  const raw = await command("ffmpeg", openingCutArgs(file, within), undefined, 60_000);
  return parseCutTimes(raw.toString(), within);
}
