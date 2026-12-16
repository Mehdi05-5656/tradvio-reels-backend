// Clone8 Studio, Trendjack: the shots of a template that the swapped person is not in go back exactly as filmed.
//
// Why (Dec 16 2026, template "closer", live job ae1230f4): Genjutsu Light, given one 15 s clip of fast cuts, copied a
// later close-up (12.1-13.3 s) over the runner's legs (3.43-4.70 s) and put the swapped character's shoulder into a shot
// he is not in (9.13-9.70 s). The words cannot stop it (the prompt already says only the named person changes); the
// shots without the named person can simply be the template's own frames. Each template lists those shots
// (studio-trendjack.ts `keep`); after the swap their frames are taken from the template.
//
// The swap's cuts wobble against the template's (measured on ae1230f4: -1 to +1 frames, -2 near the end), so each
// boundary is moved to the swap's own cut when there is one within SNAP_FRAMES; the template's shot is then held on its
// last frame (or cut) to fill exactly the swap's span, so no frame of a neighbouring shot of the template ever shows.
import { command } from "./video-render.js";

/** A shot of the template in seconds: its first frame, and the first frame after it. */
export type KeepRange = [number, number];
/** One stretch of the finished picture, in frames at KEEP_FPS: the swap's own frames, or the template's shot. */
export type KeepSegment =
  | { from: "swap"; start: number; end: number | null }
  | { from: "template"; start: number; end: number; frames: number };

export const KEEP_FPS = 30;
/** How far (frames) the swap's own cut may sit from the template's and still be taken as the same cut. */
export const SNAP_FRAMES = 3;
/** Tiny grey frames for the cut search: the mean change between two of them is the cut measure (lag_tj.py's). */
const W = 36, H = 64;

/** The mean change between each frame and the one before it (index i = change INTO frame i; index 0 = 0). */
export async function frameChanges(path: string, seconds: number): Promise<number[]> {
  const raw = await command("ffmpeg", ["-v", "error", "-nostdin", "-i", path, "-t", seconds.toFixed(3), "-an", "-vf", `fps=${KEEP_FPS},scale=${W}:${H},format=gray`, "-f", "rawvideo", "-"], undefined, 120_000);
  const size = W * H, n = Math.floor(raw.length / size), out = [0];
  for (let i = 1; i < n; i++) {
    let sum = 0;
    for (let k = 0; k < size; k++) sum += Math.abs(raw[i * size + k] - raw[(i - 1) * size + k]);
    out.push(sum / size);
  }
  return out;
}

/** Where the swap's own cut is, near the template's cut at frame `at`: the strongest change within SNAP_FRAMES when it
 *  stands out as a cut (at least 30 and 2.5x the clip's typical change; the swap's own motion and its 5-frame flicker
 *  stay under ~25 on ae1230f4, its cuts 41-63). No such change: the template's frame. Pure, so it is tested. */
export function snapCut(at: number, changes: number[]): number {
  if (!changes.length) return at;
  const sorted = [...changes].sort((a, b) => a - b), median = sorted[Math.floor(sorted.length / 2)];
  const floor = Math.max(30, 2.5 * median);
  let best = at, bestChange = -1;
  for (let f = Math.max(1, at - SNAP_FRAMES); f <= Math.min(changes.length - 1, at + SNAP_FRAMES); f++) {
    if (changes[f] > bestChange) { bestChange = changes[f]; best = f; }
  }
  return bestChange >= floor ? best : at;
}

/** The finished picture as segments: the swap everywhere, except each kept shot, which is the template's frames filling
 *  the swap's span of that shot (held on the shot's last frame, or cut, when the swap's span is longer or shorter).
 *  `swapFrames` is the swap's length in frames; shots past it are dropped, overlapping ones merged. Pure, so it is tested. */
export function planKeep(ranges: KeepRange[], changes: number[], swapFrames: number): KeepSegment[] {
  const shots = ranges
    .map(([a, b]) => [Math.round(a * KEEP_FPS), Math.round(b * KEEP_FPS)] as [number, number])
    .filter(([a, b]) => b > a && a < swapFrames)
    .sort((x, y) => x[0] - y[0]);
  const merged: Array<[number, number]> = [];
  for (const s of shots) {
    const last = merged[merged.length - 1];
    if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]); else merged.push([...s]);
  }
  const out: KeepSegment[] = [];
  let cursor = 0;
  for (const [s, e] of merged) {
    const a = Math.max(cursor, snapCut(s, changes));
    const b = Math.min(swapFrames, e >= swapFrames ? swapFrames : snapCut(e, changes));
    if (b <= a) continue;
    if (a > cursor) out.push({ from: "swap", start: cursor, end: a });
    out.push({ from: "template", start: s, end: e, frames: b - a });
    cursor = b;
  }
  if (cursor < swapFrames) out.push({ from: "swap", start: cursor, end: null });
  return out;
}

/** The ffmpeg graph for a plan: input 0 the swap, input 1 the template, the template scaled to the swap's size. */
export function keepGraph(plan: KeepSegment[], width: number, height: number): string {
  const swaps = plan.filter((p) => p.from === "swap").length, temps = plan.length - swaps;
  const parts: string[] = [];
  const norm = `fps=${KEEP_FPS},setsar=1,format=yuv420p`;
  parts.push(`[0:v]${norm},split=${swaps}${Array.from({ length: swaps }, (_, i) => `[s${i}]`).join("")}`);
  if (temps) parts.push(`[1:v]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},${norm},split=${temps}${Array.from({ length: temps }, (_, i) => `[t${i}]`).join("")}`);
  let si = 0, ti = 0;
  plan.forEach((p, i) => {
    if (p.from === "swap") parts.push(`[s${si++}]trim=start_frame=${p.start}${p.end != null ? `:end_frame=${p.end}` : ""},setpts=PTS-STARTPTS[p${i}]`);
    else {
      const extra = Math.max(0, p.frames - (p.end - p.start));
      parts.push(`[t${ti++}]trim=start_frame=${p.start}:end_frame=${p.end},setpts=PTS-STARTPTS${extra ? `,tpad=stop_mode=clone:stop=${extra}` : ""},trim=end_frame=${p.frames},setpts=PTS-STARTPTS[p${i}]`);
    }
  });
  parts.push(`${plan.map((_, i) => `[p${i}]`).join("")}concat=n=${plan.length}:v=1:a=0[v]`);
  return parts.join(";");
}

/** The swap with the kept shots put back from the template; the swap's sound is kept as it is. Returns the plan. */
export async function keepOriginalShots(swap: string, template: string, ranges: KeepRange[], target: string): Promise<KeepSegment[]> {
  const probe = JSON.parse((await command("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:format=duration", "-of", "json", swap], undefined, 30_000)).toString());
  const width = Number(probe.streams?.[0]?.width), height = Number(probe.streams?.[0]?.height), seconds = Number(probe.format?.duration);
  if (!(width > 0 && height > 0 && seconds > 0)) throw new Error("keep_shots_unreadable");
  const swapFrames = Math.round(seconds * KEEP_FPS);
  const lastEnd = Math.max(...ranges.map((r) => r[1]));
  const changes = await frameChanges(swap, Math.min(seconds, lastEnd + 0.5));
  const plan = planKeep(ranges, changes, swapFrames);
  if (!plan.some((p) => p.from === "template")) throw new Error("keep_shots_nothing_to_keep");
  await command("ffmpeg", ["-v", "error", "-nostdin", "-y", "-i", swap, "-i", template, "-filter_complex", keepGraph(plan, width, height), "-map", "[v]", "-map", "0:a:0?", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-c:a", "copy", "-shortest", "-movflags", "+faststart", target], undefined, 240_000);
  return plan;
}
