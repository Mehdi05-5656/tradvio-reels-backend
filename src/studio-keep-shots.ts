// Clone8 Studio, Trendjack: the shots of a template that the swapped person is not in go back exactly as filmed.
//
// Why (Dec 16 2026, template "closer", live job ae1230f4): Genjutsu Light, given one 15 s clip of fast cuts, copied a
// later close-up (12.1-13.3 s) over the runner's legs (3.43-4.70 s) and put the swapped character's shoulder into a shot
// he is not in (9.13-9.70 s). The words cannot stop it (the prompt already says only the named person changes); the
// shots without the named person can simply be the template's own frames. Each template lists those shots
// (studio-trendjack.ts `keep`); after the swap their frames are taken from the template.
//
// The swap's cuts wobble against the template's (measured on ae1230f4: -1 to +1 frames, -2 near the end), so each
// boundary is moved to the swap's own cut when there is one within SNAP_FRAMES (5); the template's shot is then held on its
// last frame (or cut) to fill exactly the swap's span, so no frame of a neighbouring shot of the template ever shows.
//
// The same pass puts in shots made again (studio-shot-check.ts: a shot where the swap missed the named person is sent on
// its own and comes back as a clip): the clip fills the swap's span of that shot the same way.
import { command } from "./video-render.js";

/** A shot of the template in seconds: its first frame, and the first frame after it. */
export type KeepRange = [number, number];
/** One stretch of the finished picture, in frames at KEEP_FPS: the swap's own frames, the template's shot, or a shot made
 *  again (clip `clip`, its frames [start, end)). */
export type KeepSegment =
  | { from: "swap"; start: number; end: number | null }
  | { from: "template"; start: number; end: number; frames: number }
  | { from: "clip"; clip: number; start: number; end: number; frames: number };
/** A shot of the swap to replace: by the template's own frames, or by clip `clip` (`clipFrames` long). */
export type Replacement = { at: KeepRange; clip?: number; clipFrames?: number };
/** A shot made again, as a file: it starts on the shot's first frame. */
export type RedoClip = { at: KeepRange; path: string };

export const KEEP_FPS = 30;
/** How far (frames) the swap's own cut may sit from the template's and still be taken as the same cut. 3 until Dec 16
 *  2026; Closer b9561fd3 put its 6.5 s cut 4 frames late (199 for 195) and ae1230f4 one 5 early (14.23 s), so 5. Well
 *  under the shortest shot of a template with listed shots (Closer: 17 frames), so a neighbouring cut is never taken. */
export const SNAP_FRAMES = 5;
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
  return planShots(ranges.map((at) => ({ at })), changes, swapFrames);
}

/** planKeep with shots made again as well: each replacement fills the swap's span of its shot. Overlapping template
 *  shots are merged; a clip that overlaps another replacement is left out (the swap keeps that span). Pure, so it is tested. */
export function planShots(replacements: Replacement[], changes: number[], swapFrames: number): KeepSegment[] {
  type R = { s: number; e: number; clip?: number; clipFrames?: number };
  const shots: R[] = replacements
    .map((r) => ({ s: Math.round(r.at[0] * KEEP_FPS), e: Math.round(r.at[1] * KEEP_FPS), clip: r.clip, clipFrames: r.clipFrames }))
    .filter((r) => r.e > r.s && r.s < swapFrames && (r.clip == null || (r.clipFrames ?? 0) > 0))
    .sort((x, y) => x.s - y.s);
  const merged: R[] = [];
  for (const r of shots) {
    const last = merged[merged.length - 1];
    // touching kept shots merge (as before); a remade shot that only touches its neighbour is its own segment
    if (last && (r.s < last.e || (r.s === last.e && last.clip == null && r.clip == null))) {
      if (last.clip == null && r.clip == null) last.e = Math.max(last.e, r.e);
      else if (last.clip != null && r.clip == null) merged[merged.length - 1] = { ...r }; // the template's own frames win
      continue;
    }
    merged.push({ ...r });
  }
  const out: KeepSegment[] = [];
  let cursor = 0;
  for (const r of merged) {
    const a = Math.max(cursor, r.s <= 0 ? 0 : snapCut(r.s, changes));
    const b = Math.min(swapFrames, r.e >= swapFrames ? swapFrames : snapCut(r.e, changes));
    if (b <= a) continue;
    if (a > cursor) out.push({ from: "swap", start: cursor, end: a });
    out.push(r.clip == null ? { from: "template", start: r.s, end: r.e, frames: b - a } : { from: "clip", clip: r.clip, start: 0, end: r.clipFrames!, frames: b - a });
    cursor = b;
  }
  if (cursor < swapFrames) out.push({ from: "swap", start: cursor, end: null });
  return out;
}

/** The ffmpeg graph for a plan: input 0 the swap, input 1 the template, input 2 + k clip k; the template and the clips
 *  are scaled to the swap's size. */
export function keepGraph(plan: KeepSegment[], width: number, height: number): string {
  const parts: string[] = [];
  const norm = `fps=${KEEP_FPS},setsar=1,format=yuv420p`;
  const fit = `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},${norm}`;
  // one labelled copy of an input per segment that uses it
  const label = (p: KeepSegment) => (p.from === "swap" ? "s" : p.from === "template" ? "t" : `c${p.clip}_`);
  const uses = new Map<string, number>();
  for (const p of plan) uses.set(label(p), (uses.get(label(p)) ?? 0) + 1);
  const input = (l: string) => (l === "s" ? "[0:v]" : l === "t" ? "[1:v]" : `[${2 + Number(l.slice(1, -1))}:v]`);
  for (const [l, n] of uses) parts.push(`${input(l)}${l === "s" ? norm : fit},split=${n}${Array.from({ length: n }, (_, i) => `[${l}${i}]`).join("")}`);
  const taken = new Map<string, number>();
  plan.forEach((p, i) => {
    const l = label(p), k = taken.get(l) ?? 0; taken.set(l, k + 1);
    if (p.from === "swap") parts.push(`[${l}${k}]trim=start_frame=${p.start}${p.end != null ? `:end_frame=${p.end}` : ""},setpts=PTS-STARTPTS[p${i}]`);
    else {
      const extra = Math.max(0, p.frames - (p.end - p.start));
      parts.push(`[${l}${k}]trim=start_frame=${p.start}:end_frame=${p.end},setpts=PTS-STARTPTS${extra ? `,tpad=stop_mode=clone:stop=${extra}` : ""},trim=end_frame=${p.frames},setpts=PTS-STARTPTS[p${i}]`);
    }
  });
  parts.push(`${plan.map((_, i) => `[p${i}]`).join("")}concat=n=${plan.length}:v=1:a=0[v]`);
  return parts.join(";");
}

async function probeVideo(path: string): Promise<{ width: number; height: number; seconds: number }> {
  const probe = JSON.parse((await command("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:format=duration", "-of", "json", path], undefined, 30_000)).toString());
  return { width: Number(probe.streams?.[0]?.width), height: Number(probe.streams?.[0]?.height), seconds: Number(probe.format?.duration) };
}

/** The swap with the kept shots put back from the template and the shots made again put in; the swap's sound is kept as
 *  it is. Returns the plan. */
export async function keepOriginalShots(swap: string, template: string, ranges: KeepRange[], target: string, clips: RedoClip[] = []): Promise<KeepSegment[]> {
  const { width, height, seconds } = await probeVideo(swap);
  if (!(width > 0 && height > 0 && seconds > 0)) throw new Error("keep_shots_unreadable");
  const swapFrames = Math.round(seconds * KEEP_FPS);
  const clipFrames = await Promise.all(clips.map(async (c) => Math.round(((await probeVideo(c.path)).seconds || 0) * KEEP_FPS)));
  const replacements: Replacement[] = [...ranges.map((at) => ({ at })), ...clips.map((c, k) => ({ at: c.at, clip: k, clipFrames: clipFrames[k] }))];
  if (!replacements.length) throw new Error("keep_shots_nothing_to_keep");
  const lastEnd = Math.max(...replacements.map((r) => r.at[1]));
  const changes = await frameChanges(swap, Math.min(seconds, lastEnd + 0.5));
  const plan = planShots(replacements, changes, swapFrames);
  if (!plan.some((p) => p.from !== "swap")) throw new Error("keep_shots_nothing_to_keep");
  await command("ffmpeg", ["-v", "error", "-nostdin", "-y", "-i", swap, "-i", template, ...clips.flatMap((c) => ["-i", c.path]), "-filter_complex", keepGraph(plan, width, height), "-map", "[v]", "-map", "0:a:0?", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-c:a", "copy", "-shortest", "-movflags", "+faststart", target], undefined, 240_000);
  return plan;
}
