// Anime Studio, phase C (docs/anime/PLAN.md): the limited-animation cut. Most of an episode is not filmed: real anime
// holds a drawing and moves the camera over it, cuts to a black-and-white impact frame on a hit, and flashes white.
// This renders those shots from still pictures with ffmpeg alone (no engine, no cost but the CPU), one segment per shot
// joined in order. The engine test's limited26 cut (15 shots, 26 s) proved the look; this is its server version.
// Every filter here (scale, crop, zoompan, edgedetect, negate, format, concat demuxer) is in ffmpeg 5.1, the Render
// web service's version (memory render-with-server-ffmpeg-before-deploy).
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { command } from "./video-render.js";

export const CUT_MOVES = ["hold", "push_in", "pull_out", "pan_left", "pan_right", "tilt_up", "tilt_down", "shake"] as const;
export type CutMove = (typeof CUT_MOVES)[number];
/** One shot of the cut: a picture held for `seconds` with a camera move; `impact` frames of ink impact before it (a hit);
 *  `flash` frames of white before it. `crop` is the part of the picture the shot frames (0..1 of each side), for close-ups
 *  cut from a big still. */
export type CutShot = { image: string; seconds: number; move: CutMove; impact?: number; flash?: number; crop?: { x: number; y: number; w: number; h: number } };
export const CUT_LIMITS = { shot_min: 0.25, shot_max: 12, shots_max: 400, impact_max: 6, flash_max: 4 };

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
/** The zoompan expressions of a move over `frames` frames: zoom, x and y (in zoompan's own terms). */
export function moveExpr(move: CutMove, frames: number): { z: string; x: string; y: string } {
  const t = `(on/${Math.max(1, frames - 1)})`, mid = { x: "iw/2-(iw/zoom/2)", y: "ih/2-(ih/zoom/2)" };
  switch (move) {
    case "push_in": return { z: `1.0+0.12*${t}`, ...mid };
    case "pull_out": return { z: `1.12-0.12*${t}`, ...mid };
    case "pan_left": return { z: "1.15", x: `(iw-iw/zoom)*(1-${t})`, y: mid.y };
    case "pan_right": return { z: "1.15", x: `(iw-iw/zoom)*${t}`, y: mid.y };
    case "tilt_up": return { z: "1.15", x: mid.x, y: `(ih-ih/zoom)*(1-${t})` };
    case "tilt_down": return { z: "1.15", x: mid.x, y: `(ih-ih/zoom)*${t}` };
    case "shake": return { z: "1.08", x: `iw/2-(iw/zoom/2)+iw*0.012*sin(on*2.7)`, y: `ih/2-(ih/zoom/2)+ih*0.012*cos(on*3.1)` };
    default: return { z: "1.04", ...mid };
  }
}
/** The ffmpeg arguments for one shot's segment. The picture is scaled up first (so the moves stay smooth), cropped to
 *  the shot's frame, then moved; an impact frame is the same picture as ink: edges, inverted and pushed to pure black on white (bold, not the thin grey
 *  lines the engine test's first try had). */
export function segmentArgs(shot: CutShot, out: string, o: { width: number; height: number; fps: number; kind?: "shot" | "impact" | "flash"; frames?: number }): string[] {
  const W = even(o.width), H = even(o.height), kind = o.kind ?? "shot";
  const frames = o.frames ?? Math.max(1, Math.round(shot.seconds * o.fps));
  const enc = ["-r", String(o.fps), "-frames:v", String(frames), "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-an", out];
  if (kind === "flash") return ["-v", "error", "-y", "-f", "lavfi", "-i", `color=c=white:s=${W}x${H}:r=${o.fps}`, ...enc];
  const c = shot.crop, crop = c ? `crop=iw*${c.w}:ih*${c.h}:iw*${c.x}:ih*${c.y},` : "";
  const fill = `scale=${W * 2}:${H * 2}:force_original_aspect_ratio=increase,crop=${W * 2}:${H * 2}`;
  if (kind === "impact") return ["-v", "error", "-y", "-loop", "1", "-i", shot.image, "-vf", `${crop}${fill},scale=${W}:${H},format=gray,edgedetect=low=0.06:high=0.18,negate,erosion,lutyuv=y='if(lt(val\,225)\,0\,255)',format=yuv420p`, ...enc];
  const m = moveExpr(shot.move, frames);
  return ["-v", "error", "-y", "-loop", "1", "-i", shot.image, "-vf", `${crop}${fill},zoompan=z='${m.z}':x='${m.x}':y='${m.y}':d=${frames}:s=${W}x${H}:fps=${o.fps},format=yuv420p`, ...enc];
}
/** Shots cleaned: unknown moves become a hold, lengths and counts kept in range. */
export function cleanShots(shots: any[]): CutShot[] {
  return (Array.isArray(shots) ? shots : []).slice(0, CUT_LIMITS.shots_max).filter((s) => typeof s?.image === "string" && s.image)
    .map((s) => ({ image: String(s.image), seconds: Math.min(CUT_LIMITS.shot_max, Math.max(CUT_LIMITS.shot_min, Number(s.seconds) || 2)), move: (CUT_MOVES as readonly string[]).includes(s.move) ? s.move : "hold",
      impact: Math.min(CUT_LIMITS.impact_max, Math.max(0, Math.round(Number(s.impact) || 0))), flash: Math.min(CUT_LIMITS.flash_max, Math.max(0, Math.round(Number(s.flash) || 0))),
      ...(s.crop && [s.crop.x, s.crop.y, s.crop.w, s.crop.h].every((n: any) => Number.isFinite(Number(n))) ? { crop: { x: clamp01(s.crop.x), y: clamp01(s.crop.y), w: Math.max(0.1, clamp01(s.crop.w)), h: Math.max(0.1, clamp01(s.crop.h)) } } : {}) }));
}
const clamp01 = (n: any) => Math.min(1, Math.max(0, Number(n)));
/** The length of a cut in seconds (impact and flash frames included). */
export const cutSeconds = (shots: CutShot[], fps = 24) => shots.reduce((a, s) => a + Math.max(1, Math.round(s.seconds * fps)) / fps + ((s.impact ?? 0) + (s.flash ?? 0)) / fps, 0);

/** Renders the cut to `out` (an MP4 without sound; the episode's sound is laid on when it is joined). Pictures are local
 *  files. `run` is ffmpeg (tests give their own). */
export async function renderCut(shots: CutShot[], out: string, o: { width?: number; height?: number; fps?: number; run?: (bin: string, args: string[]) => Promise<unknown> } = {}): Promise<{ seconds: number; segments: number }> {
  const width = o.width ?? 1920, height = o.height ?? 1080, fps = o.fps ?? 24, run = o.run ?? ((bin, args) => command(bin, args, undefined, 300_000));
  const list = cleanShots(shots); if (!list.length) throw new Error("no shots to cut");
  const dir = await mkdtemp(join(tmpdir(), "anime-cut-")), segs: string[] = [];
  try {
    for (const [i, s] of list.entries()) {
      if (s.flash) { const f = join(dir, `${i}-flash.mp4`); await run("ffmpeg", segmentArgs(s, f, { width, height, fps, kind: "flash", frames: s.flash })); segs.push(f); }
      if (s.impact) { const f = join(dir, `${i}-impact.mp4`); await run("ffmpeg", segmentArgs(s, f, { width, height, fps, kind: "impact", frames: s.impact })); segs.push(f); }
      const f = join(dir, `${i}.mp4`); await run("ffmpeg", segmentArgs(s, f, { width, height, fps })); segs.push(f);
    }
    const listFile = join(dir, "list.txt");
    await writeFile(listFile, segs.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join("\n"));
    await run("ffmpeg", ["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", listFile, "-c", "copy", "-movflags", "+faststart", out]);
    return { seconds: cutSeconds(list, fps), segments: segs.length };
  } finally { await rm(dir, { recursive: true, force: true }); }
}
