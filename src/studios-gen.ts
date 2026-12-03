// Editing Studios: paid scene edits (brush, swap, location, relight...), which engine runs each, and what it costs.
// Engines and rates come from the round-1 bake-off (docs/editing-studios/BAKEOFF.md, Nov 29 2026). Prices follow the
// owner's floor: at least 50 % margin at the cheapest credit, so credits = our cost ÷ (floor × 0.5). Pure: the quote and
// the request body are built from the facts alone; the runner (instrument-style submit + poll) calls them.
import { creditValueFloor, creditsForCost, MARGIN_TARGET, type PlanLike } from "./studio-pricing.js";
import type { GenOp } from "./composition.js";
import { cameraPrompt } from "./studios-camera.js";
import { anglePrompt } from "./studios-angle.js";

export type Engine = "kling_o3" | "kling_40" | "kling_flash" | "wan_vace" | "seedance";
export type Speed = "standard" | "fast";
export type Res = "480p" | "720p" | "1080p";

/** What each engine costs us. Higgsfield's estimate route gives these models as rate text, not a number (Nov 29 2026),
 *  so the table is the price, checked against the ledger after each job. */
export const ENGINES: Record<Engine, {
  provider: "higgsfield" | "fal"; endpoint: string; res: Res[]; minSec: number; maxSec: number;
  /** our dollars for `sec` seconds of source at `res` */ usd: (sec: number, res: Res) => number;
  minutes: [number, number];
}> = {
  // $0.0945 / $0.1263 per source second, rounded to the nearest whole second
  // billed on what is sent: the range padded to Kling's frame count (klingO3Send), rounded to the nearest second
  kling_o3: { provider: "higgsfield", endpoint: "kling-video/o3/video-edit", res: ["720p", "1080p"], minSec: 3, maxSec: 15, usd: (s, r) => Math.max(3, Math.round(klingO3Send(s))) * (r === "1080p" ? 0.1263 : 0.0945), minutes: [4, 8] },
  // $0.1544 / $0.2336 per output second (output = the source length, whole seconds)
  kling_40: { provider: "higgsfield", endpoint: "kling-video/v4.0/video-edit", res: ["720p", "1080p"], minSec: 3, maxSec: 30, usd: (s, r) => Math.max(3, Math.ceil(s - 1e-6)) * (r === "1080p" ? 0.2336 : 0.1544), minutes: [1, 3] },
  // $0.063 per billable second = output + max(input, output): twice the source length
  kling_flash: { provider: "higgsfield", endpoint: "kling-video/v4.0-flash/video-edit", res: ["720p"], minSec: 3, maxSec: 20, usd: (s) => 2 * Math.max(3, Math.ceil(s - 1e-6)) * 0.063, minutes: [1, 2] },
  // fal bills frames at 16 fps; 81 frames = 5.06 s; plus a SAM 3 mask ($0.005 a 16 frames)
  // Move camera / Change angle (camera R&D round 2, Nov 30 2026): list $0.1387 / $0.3264 / $0.7858 per second, the
  // length taken from what is sent (the range plus its tail, in whole seconds: seedanceSend); min 4 s.
  seedance: { provider: "higgsfield", endpoint: "bytedance/seedance-2.5/video-edit", res: ["480p", "720p", "1080p"], minSec: 4, maxSec: 15, usd: (s, r) => Math.max(4, Math.ceil(seedanceSend(s) - 1e-6)) * (r === "1080p" ? 0.7858 : r === "720p" ? 0.3264 : 0.1387), minutes: [3, 12] },
  wan_vace: { provider: "fal", endpoint: "fal-ai/wan-vace-14b/inpainting", res: ["720p"], minSec: 1, maxSec: 10, usd: (s) => 0.08 * (Math.ceil(s * 16) / 16) + 0.005 * Math.ceil(s), minutes: [10, 14] },
};

/** Kling O3 gives back a length of 8k+1 frames at 24 fps, the nearest to what it was sent (ties down), at the same speed:
 *  a 3.875 s range came back 3.709 s (89 frames) with its end cut off (Seoul film, Dec 1 2026: the original showed for
 *  the last 0.17 s of the shot). Sent padded to the next 8k+1 frames at or above the range, it covers all of it; the take
 *  is trimmed back to the range after. */
export function klingO3Send(seconds: number): number {
  const n = Math.ceil(seconds * 24 - 1e-6), lower = Math.floor((n - 1) / 8) * 8 + 1, upper = lower === n ? n : lower + 8;
  const back = n - lower <= upper - n ? lower : upper; // what Kling would give back (the nearest, ties down)
  return back >= n ? seconds : upper / 24;
}

/** Which engine does an op. Kling 4.0 since Dec 2 2026 (owner: Swap, Remove, Change place and Change anything looked
 *  blurry and choppy): on the same Swap, Kling O3 std was half as sharp as the source (84 vs 165) with motion in bursts
 *  (unevenness 1.17 vs 0.63); Kling 4.0 was as sharp (200) and as smooth (0.60), real speed, lips in time, and it
 *  removed and placed cleanly (editing-studios-rnd/seoul/engines). Kling O3 stays for reference pictures (Kling 4.0
 *  takes none); Flash stays the one-minute option. Relight was already on Kling 4.0; Move camera and Change angle on
 *  Seedance. */
export function engineFor(op: GenOp, speed: Speed = "standard", refs = false): Engine | null {
  switch (op) {
    case "relight": return "kling_40";
    case "brush": case "swap": case "location": case "restyle": case "remove":
      return refs ? "kling_o3" : speed === "fast" && op !== "remove" ? "kling_flash" : "kling_40";
    case "camera": return "seedance"; // the only engine that moved the camera through the space (CAMERA_ANGLE_RND.md §4-6)
    case "angle": return "seedance"; // the view in words held lips and action in time; Kling copied (CAMERA_ANGLE_RND.md §14)
    default: return null; // extend: not tested yet
  }
}

/** Seedance gives back the START of what it is sent, at real speed (lips 1-2 frames from the source), a little short:
 *  at 30 fps 4.375 -> 4.04 s, 4.73 -> 4.71, 4.825 -> 4.71, 5.24 -> 4.83+ (Seoul demo, Dec 3 2026). Stretching a short take
 *  to the range slowed the person down (Move camera lips r 0.85 -> 0.20). So the range is sent at 30 fps, played on (then
 *  back) SEEDANCE_TAIL further, and the take is cut back to the range at real speed; a take still short holds its last
 *  frame. The 30 fps frames are blended (framerate filter, instant): motion-interpolated ones were as clean but took
 *  108 s to make on the server; 24 fps padded to whole seconds came back with a stuck frame every ~23 frames, and 30 fps
 *  made by repeating frames with several. */
export const SEEDANCE_TAIL = 0.45;
export const seedanceSend = (seconds: number) => seconds + SEEDANCE_TAIL;

export type GenQuote = { engine: Engine; seconds: number; res: Res; usd: number; credits: number; minutes: [number, number]; billed_note: string | null };
export class GenError extends Error { constructor(public code: string, msg: string) { super(msg); } }

/** The price on the Generate button: our cost and the credits at ≥ 50 % margin at the cheapest credit. */
/** Shots shorter than an engine's minimum are generated padded (the shot played forward then back up to the minimum,
 *  trimmed after) and billed at the minimum: a split-per-shot edit can leave short shots (owner, Dec 1 2026). */
export const PAD_FLOOR = 0.3;
export function quoteGen(op: GenOp, seconds: number, plans: PlanLike[], opts: { res?: Res; speed?: Speed; pad?: boolean; /** reference pictures: only Kling O3 takes them */ refs?: boolean } = {}): GenQuote {
  const engine = engineFor(op, opts.speed, !!opts.refs);
  if (!engine) throw new GenError("op_unavailable", "This edit is not available yet");
  const e = ENGINES[engine];
  const want = opts.res ?? (engine === "seedance" ? "480p" : "720p");
  const res: Res = e.res.includes(want) ? want : e.res[0];
  if (seconds < (opts.pad && op !== "camera" && op !== "angle" ? PAD_FLOOR : e.minSec) - 1e-6) throw new GenError("too_short", `Pick at least ${e.minSec} seconds`);
  if (seconds > e.maxSec + 1e-6) throw new GenError("too_long", `Pick at most ${e.maxSec} seconds`);
  const usd = Math.round(e.usd(seconds, res) * 10000) / 10000;
  const credits = Math.max(1, creditsForCost(usd, creditValueFloor(plans), MARGIN_TARGET));
  const billedSec = engine === "kling_o3" ? Math.max(3, Math.round(klingO3Send(seconds))) : engine === "wan_vace" ? null : Math.max(e.minSec, Math.ceil((engine === "seedance" ? seedanceSend(seconds) : seconds) - 1e-6));
  const billed_note = billedSec != null && Math.abs(billedSec - seconds) > 0.05 ? `billed as ${billedSec} s` : null;
  return { engine, seconds: Math.round(seconds * 100) / 100, res, usd, credits, minutes: e.minutes, billed_note };
}

/** The words sent to the engine: the person's ask plus what must not change (the bake-off prompts that held). */
export function genPrompt(op: GenOp, ask: string, hasText: boolean, opts: { firstFrame?: boolean } = {}): string {
  if (op === "camera") return cameraPrompt(ask, hasText, opts);
  if (op === "angle") return anglePrompt(ask, hasText);
  const keep = `Keep everything else exactly the same: the people's faces, hair, hands and motion, the camera framing${hasText ? ", and any text on screen" : ""}.`;
  const lead: Partial<Record<GenOp, string>> = {
    relight: "Relight the shot:", location: "Move the scene to a new place:", swap: "Replace:", brush: "In the marked area:", remove: "Remove:", restyle: "Restyle the whole shot:",
  };
  return `${lead[op] ?? ""} ${ask.trim().replace(/\.?$/, ".")} ${op === "relight" ? "Keep every object, the camera motion and any text exactly the same." : keep}`.trim();
}

/** The request body for an engine. `url` must be a public link to the range at its own frame rate (24-30 fps):
 *  Kling refuses 16 fps sources with a bare "Generation failed" (bake-off, Nov 29 2026). */
export function genBody(engine: Engine, url: string, prompt: string, q: Pick<GenQuote, "seconds" | "res">, extra: { mask_url?: string; aspect?: "9:16" | "16:9" | "1:1"; first_frame_url?: string } = {}): Record<string, unknown> {
  switch (engine) {
    // O3 modes are std / pro / 4k; "pro" as its 1080p tier is read from the rate text, not run yet
    case "kling_o3": return { prompt, video_urls: [url], mode: q.res === "1080p" ? "pro" : "std" };
    case "kling_40": return { prompt, video_url: url, duration: Math.max(3, Math.ceil(q.seconds - 1e-6)), resolution: q.res, aspect_ratio: extra.aspect ?? "adaptive" };
    case "kling_flash": return { prompt, video_url: url, duration: Math.max(3, Math.ceil(q.seconds - 1e-6)), resolution: "720p", aspect_ratio: extra.aspect ?? "9:16" };
    // no new sound: the take is a picture layer (the sound under it plays on)
    case "seedance": return { prompt, video_url: url, resolution: q.res, generate_audio: false, ...(extra.first_frame_url ? { image_urls: [extra.first_frame_url] } : {}) };
    case "wan_vace": return { prompt, video_url: url, mask_video_url: extra.mask_url, resolution: "720p", num_frames: Math.min(161, Math.max(17, Math.round(q.seconds * 16) | 1)), frames_per_second: 16, enable_safety_checker: true, video_quality: "high" };
  }
}

/** Frame rate to send a range at: its own, between 24 and 30 (never 16). */
export const sendFps = (fps: number | null) => Math.min(30, Math.max(24, Math.round(fps ?? 30)));
