// Editing Studios: paid scene edits (brush, swap, location, relight...), which engine runs each, and what it costs.
// Engines and rates come from the round-1 bake-off (docs/editing-studios/BAKEOFF.md, Nov 29 2026). Prices follow the
// owner's floor: at least 50 % margin at the cheapest credit, so credits = our cost ÷ (floor × 0.5). Pure: the quote and
// the request body are built from the facts alone; the runner (instrument-style submit + poll) calls them.
import { creditValueFloor, creditsForCost, MARGIN_TARGET, type PlanLike } from "./studio-pricing.js";
import type { GenOp } from "./composition.js";

export type Engine = "kling_o3" | "kling_40" | "kling_flash" | "wan_vace";
export type Speed = "standard" | "fast";
export type Res = "720p" | "1080p";

/** What each engine costs us. Higgsfield's estimate route gives these models as rate text, not a number (Nov 29 2026),
 *  so the table is the price, checked against the ledger after each job. */
export const ENGINES: Record<Engine, {
  provider: "higgsfield" | "fal"; endpoint: string; res: Res[]; minSec: number; maxSec: number;
  /** our dollars for `sec` seconds of source at `res` */ usd: (sec: number, res: Res) => number;
  minutes: [number, number];
}> = {
  // $0.0945 / $0.1263 per source second, rounded to the nearest whole second
  kling_o3: { provider: "higgsfield", endpoint: "kling-video/o3/video-edit", res: ["720p", "1080p"], minSec: 3, maxSec: 15, usd: (s, r) => Math.max(3, Math.round(s)) * (r === "1080p" ? 0.1263 : 0.0945), minutes: [4, 8] },
  // $0.1544 / $0.2336 per output second (output = the source length, whole seconds)
  kling_40: { provider: "higgsfield", endpoint: "kling-video/v4.0/video-edit", res: ["720p", "1080p"], minSec: 3, maxSec: 30, usd: (s, r) => Math.max(3, Math.ceil(s - 1e-6)) * (r === "1080p" ? 0.2336 : 0.1544), minutes: [1, 3] },
  // $0.063 per billable second = output + max(input, output): twice the source length
  kling_flash: { provider: "higgsfield", endpoint: "kling-video/v4.0-flash/video-edit", res: ["720p"], minSec: 3, maxSec: 20, usd: (s) => 2 * Math.max(3, Math.ceil(s - 1e-6)) * 0.063, minutes: [1, 2] },
  // fal bills frames at 16 fps; 81 frames = 5.06 s; plus a SAM 3 mask ($0.005 a 16 frames)
  wan_vace: { provider: "fal", endpoint: "fal-ai/wan-vace-14b/inpainting", res: ["720p"], minSec: 1, maxSec: 10, usd: (s) => 0.08 * (Math.ceil(s * 16) / 16) + 0.005 * Math.ceil(s), minutes: [10, 14] },
};

/** Which engine does an op, by speed. From the bake-off: O3 got every masked-style test right at the lowest price;
 *  only Kling 4.0 relit; Flash is the one-minute option except for relight. */
export function engineFor(op: GenOp, speed: Speed = "standard"): Engine | null {
  switch (op) {
    case "relight": return "kling_40";
    case "brush": case "swap": case "location": case "restyle": return speed === "fast" ? "kling_flash" : "kling_o3";
    case "remove": return "kling_o3"; // round 2 tests VACE against it
    default: return null; // camera, angle, extend: not tested yet (round 2)
  }
}

export type GenQuote = { engine: Engine; seconds: number; res: Res; usd: number; credits: number; minutes: [number, number]; billed_note: string | null };
export class GenError extends Error { constructor(public code: string, msg: string) { super(msg); } }

/** The price on the Generate button: our cost and the credits at ≥ 50 % margin at the cheapest credit. */
export function quoteGen(op: GenOp, seconds: number, plans: PlanLike[], opts: { res?: Res; speed?: Speed } = {}): GenQuote {
  const engine = engineFor(op, opts.speed);
  if (!engine) throw new GenError("op_unavailable", "This edit is not available yet");
  const e = ENGINES[engine];
  const res: Res = e.res.includes(opts.res ?? "720p") ? (opts.res ?? "720p") : e.res[0];
  if (seconds < e.minSec - 1e-6) throw new GenError("too_short", `Pick at least ${e.minSec} seconds`);
  if (seconds > e.maxSec + 1e-6) throw new GenError("too_long", `Pick at most ${e.maxSec} seconds`);
  const usd = Math.round(e.usd(seconds, res) * 10000) / 10000;
  const credits = Math.max(1, creditsForCost(usd, creditValueFloor(plans), MARGIN_TARGET));
  const billedSec = engine === "kling_o3" ? Math.max(3, Math.round(seconds)) : engine === "wan_vace" ? null : Math.max(3, Math.ceil(seconds - 1e-6));
  const billed_note = billedSec != null && Math.abs(billedSec - seconds) > 0.05 ? `billed as ${billedSec} s` : null;
  return { engine, seconds: Math.round(seconds * 100) / 100, res, usd, credits, minutes: e.minutes, billed_note };
}

/** The words sent to the engine: the person's ask plus what must not change (the bake-off prompts that held). */
export function genPrompt(op: GenOp, ask: string, hasText: boolean): string {
  const keep = `Keep everything else exactly the same: the people's faces, hair, hands and motion, the camera framing${hasText ? ", and any text on screen" : ""}.`;
  const lead: Partial<Record<GenOp, string>> = {
    relight: "Relight the shot:", location: "Move the scene to a new place:", swap: "Replace:", brush: "In the marked area:", remove: "Remove:", restyle: "Restyle the whole shot:",
  };
  return `${lead[op] ?? ""} ${ask.trim().replace(/\.?$/, ".")} ${op === "relight" ? "Keep every object, the camera motion and any text exactly the same." : keep}`.trim();
}

/** The request body for an engine. `url` must be a public link to the range at its own frame rate (24-30 fps):
 *  Kling refuses 16 fps sources with a bare "Generation failed" (bake-off, Nov 29 2026). */
export function genBody(engine: Engine, url: string, prompt: string, q: Pick<GenQuote, "seconds" | "res">, extra: { mask_url?: string; aspect?: "9:16" | "16:9" | "1:1" } = {}): Record<string, unknown> {
  switch (engine) {
    // O3 modes are std / pro / 4k; "pro" as its 1080p tier is read from the rate text, not run yet
    case "kling_o3": return { prompt, video_urls: [url], mode: q.res === "1080p" ? "pro" : "std" };
    case "kling_40": return { prompt, video_url: url, duration: Math.max(3, Math.ceil(q.seconds - 1e-6)), resolution: q.res, aspect_ratio: extra.aspect ?? "adaptive" };
    case "kling_flash": return { prompt, video_url: url, duration: Math.max(3, Math.ceil(q.seconds - 1e-6)), resolution: "720p", aspect_ratio: extra.aspect ?? "9:16" };
    case "wan_vace": return { prompt, video_url: url, mask_video_url: extra.mask_url, resolution: "720p", num_frames: Math.min(161, Math.max(17, Math.round(q.seconds * 16) | 1)), frames_per_second: 16, enable_safety_checker: true, video_quality: "high" };
  }
}

/** Frame rate to send a range at: its own, between 24 and 30 (never 16). */
export const sendFps = (fps: number | null) => Math.min(30, Math.max(24, Math.round(fps ?? 30)));
