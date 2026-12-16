// Clone8 Studio, Trendjack: did the swap change the named person in every shot they are in?
//
// Why (Dec 16 2026, template "closer"): Genjutsu Light, sent the same clip and the same words twice, swapped the young man
// in every shot of one run (ae1230f4) but left him as filmed in the 5.6-6.5 s shot of the next (b9561fd3), and only half
// changed him in the 0-1.37 s shot. A shot missed like that is sent again on its own (studio-recast.ts) at our cost.
//
// The measure: each template lists the shots its named person is in and where in the picture they are (`shots`, a box as
// fractions of the width and height). For each such shot, each frame of the swap is matched to the template's frame of
// that shot (within LAG_FRAMES, the swap drifts by a few frames), and the share of the box's pixels that changed by more
// than MISS_CHANGE (of 255, on small grey frames) is averaged over the shot. Measured on Closer's two front shots with
// tight boxes (three swaps and two test redos, Dec 16 2026): the missed shot reads 1.4 %, every swapped one 14.8-54.2 %,
// the good redo 52.9 %; a redo that turned someone else into the character read 2.2 % on the named man's box. Below
// MISS_BELOW the shot counts as missed (and a redo as failed).
import { command } from "./video-render.js";
import { KEEP_FPS, snapCut, frameChanges } from "./studio-keep-shots.js";

/** A shot the named person is in: [start, end) in seconds of the template, and where they are (x0, y0, x1, y1 as fractions). */
export type WhoShot = { at: [number, number]; box: [number, number, number, number] };
/** A checked shot: its frames in the template and in the swap, and the share of the person's box that changed (%). */
export type ShotCheck = { at: [number, number]; frames: [number, number]; span: [number, number]; score: number | null; missed: boolean };
/** Small grey frames at KEEP_FPS, one after another. */
export type GrayFrames = { data: Uint8Array; n: number };

export const CHECK_W = 72, CHECK_H = 128;
/** A pixel counts as changed when it moved by more than this (of 255). */
export const MISS_CHANGE = 40;
/** Below this share of the person's box changed (%), the shot was missed (misses read <= 2.3, swaps >= 14.8). */
export const MISS_BELOW = 8;
/** How far (frames) a frame of the swap is searched for in the template's shot. */
export const LAG_FRAMES = 6;
/** Frames left out at each end of a shot (the swap's cuts wobble by a few frames). */
export const EDGE_FRAMES = 3;
/** At most this many shots are made again in one job (each costs at least 4 s of Light, ours, not the person's). */
export const MAX_REDO_SHOTS = 2;

export async function grayFrames(path: string, seconds?: number): Promise<GrayFrames> {
  const raw: Buffer = await command("ffmpeg", ["-v", "error", "-nostdin", "-i", path, ...(seconds ? ["-t", seconds.toFixed(3)] : []), "-an", "-vf", `fps=${KEEP_FPS},scale=${CHECK_W}:${CHECK_H},format=gray`, "-f", "rawvideo", "-"], undefined, 120_000);
  const size = CHECK_W * CHECK_H;
  return { data: new Uint8Array(raw.buffer, raw.byteOffset, raw.length), n: Math.floor(raw.length / size) };
}

/** The share (%) of the box that changed between frames [aStart, aEnd) of `a` and the template's frames [s, e) of the
 *  same shot, each frame of `a` matched to the template's nearest-looking frame within LAG_FRAMES. Null when the shot is
 *  too short to measure once its edges are left out. Pure, so it is tested. */
export function shotScore(a: GrayFrames, aStart: number, aEnd: number, tpl: GrayFrames, s: number, e: number, box: WhoShot["box"]): number | null {
  const W = CHECK_W, H = CHECK_H, size = W * H;
  const x0 = Math.max(0, Math.floor(box[0] * W)), y0 = Math.max(0, Math.floor(box[1] * H));
  const x1 = Math.min(W, Math.ceil(box[2] * W)), y1 = Math.min(H, Math.ceil(box[3] * H));
  const area = (x1 - x0) * (y1 - y0);
  if (area <= 0) return null;
  let total = 0, count = 0;
  for (let i = aStart + EDGE_FRAMES; i < Math.min(aEnd - EDGE_FRAMES, a.n); i++) {
    const j0 = s + (i - aStart);
    let best = -1, bestDiff = Infinity;
    for (let j = Math.max(s, j0 - LAG_FRAMES); j < Math.min(e, j0 + LAG_FRAMES + 1, tpl.n); j++) {
      let d = 0;
      for (let k = 0; k < size; k++) d += Math.abs(a.data[i * size + k] - tpl.data[j * size + k]);
      if (d < bestDiff) { bestDiff = d; best = j; }
    }
    if (best < 0) continue;
    let changed = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const k = y * W + x;
      if (Math.abs(a.data[i * size + k] - tpl.data[best * size + k]) > MISS_CHANGE) changed++;
    }
    total += changed / area; count++;
  }
  return count ? Math.round((total / count) * 1000) / 10 : null;
}

/** Each listed shot of the swap scored against the template. The swap's span of a shot is found as the keep step finds
 *  it: the template's cut moved to the swap's own cut when there is one within SNAP_FRAMES. Pure, so it is tested. */
export function checkFrames(swap: GrayFrames, tpl: GrayFrames, shots: WhoShot[], changes: number[]): ShotCheck[] {
  return shots.map((shot) => {
    const s = Math.round(shot.at[0] * KEEP_FPS), e = Math.round(shot.at[1] * KEEP_FPS);
    const ss = s <= 0 ? 0 : snapCut(s, changes), se = e >= swap.n ? swap.n : snapCut(e, changes);
    const score = se > ss ? shotScore(swap, ss, se, tpl, s, e, shot.box) : null;
    return { at: shot.at, frames: [s, e], span: [ss, se], score, missed: score != null && score < MISS_BELOW };
  });
}

/** The swap's shots with the named person, checked against the template (files). */
export async function checkShots(swap: string, template: string, shots: WhoShot[]): Promise<ShotCheck[]> {
  const until = Math.max(...shots.map((s) => s.at[1])) + 0.5;
  const [a, t, changes] = await Promise.all([grayFrames(swap, until), grayFrames(template, until), frameChanges(swap, until)]);
  return checkFrames(a, t, shots, changes);
}

/** A shot made again on its own (a clip starting at the shot's first frame), scored against the template's shot. */
export async function checkClip(clip: string, template: string, shot: WhoShot): Promise<number | null> {
  const s = Math.round(shot.at[0] * KEEP_FPS), e = Math.round(shot.at[1] * KEEP_FPS);
  const [a, t] = await Promise.all([grayFrames(clip, shot.at[1] - shot.at[0]), grayFrames(template, shot.at[1] + 0.5)]);
  return shotScore(a, 0, Math.min(a.n, e - s), t, s, e, shot.box);
}
