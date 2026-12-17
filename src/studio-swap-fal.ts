// The second swap renderer (Dec 16 2026). Higgsfield refuses studio characters (the Grinch, Shrek, Homer, Squidward:
// "Rejected due to copyright restrictions"), so a Swap or Recast of one never came back. A bake-off on the $100-tip clip
// (ugc-lab/ausar/rnd_swap/RESULTS.md) found a renderer that takes them and was equal or better than Genjutsu Full on every
// measure: exact sync (0 ms vs 33 ms early), the source sound untouched, ~3x sharper, the crying face kept, at ~1/3 of the
// cost ($0.24/s at 720p vs $0.681/s). Here a job Higgsfield refused for copyright is sent there once, whole.
//
// Guard rails, all before anything is sent:
// - the switch STUDIO_SWAP_FAL_ENABLED (off by default) and FAL_KEY;
// - only Swap and Recast, one whole request of 5-45 s (the renderer's limits);
// - what it costs us stays under what the job pays at our smallest margin (retryCeilingUsd), else the job refunds as before;
// - the character picture is not a realistic human (likenessCheck): Higgsfield also refuses celebrity photos and this renderer
//   does not, so no real-looking person ever goes this way (never a deepfake route). The check fails closed.
// The host's name never reaches a page (owner rule: model names shown, hosts hidden); notes say "a second renderer".
//
// Cost (owner, Dec 16 2026: "$20 is completely unacceptable, $7 isn't acceptable either unless it's truly the only option"):
// a second bake-off of every engine at <= $3 per 30 s found none that keeps the scene, the props and the face (PixVerse
// drops what the person holds, Wan Animate turns cartoonish, Kling/DreamActor rebuild the scene). What held: this renderer
// at 480p, then ByteDance's upscaler to 1080p ($0.0072/s). Same poses, timing and sound as the 720p render, the crying face
// kept, sharpness 138 (720p render 52, 1080p render 144), for $3.81 per 30 s instead of $7.18 (and Genjutsu's $20.43).
// STUDIO_SWAP_FAL_RES=720p|1080p renders at that size with no upscale (a rollback that needs no deploy).
import { falSubmit, falPoll } from "./studio-fal.js";
import { claudeJson } from "./studio-clips.js";
import { templateById } from "./studio-trendjack.js";

export const RECASTPRO_ENDPOINT = "fal-ai/recast-pro";
/** USD per second of video by resolution (its model page, Dec 16 2026; a failed request costs nothing). */
export const RECASTPRO_RATES: Record<"480p" | "720p" | "1080p", number> = { "480p": 0.12, "720p": 0.24, "1080p": 0.48 };
export const RECASTPRO_MIN_SECONDS = 5, RECASTPRO_MAX_SECONDS = 45;
/** The renderer answers at 24 fps with a 4n+1 frame count (285 frames for 12.000 s = 11.875 s; 717 for 29.9 s: measured
 *  Dec 17 2026, live job 0d4f1f32 and the bake-off), so up to 3 frames went missing at the end. The input is held on its
 *  last frame for this long (one frame of margin), every frame of the clip survives, and the render is cut back to it. */
export const RECASTPRO_FPS = 24;
/** The longest file we send: one 30 fps frame under the 45 s maximum, because resizing a 29.97 fps clip to 30 fps rounds
 *  up a frame (a 45.000 s clip became 45.012 s on ffmpeg 5.1, the server's). The output is still the full picked length. */
export const RECASTPRO_SEND_MAX = 44.96;
export function renderPadSeconds(seconds: number): number {
  const need = Math.ceil(seconds * RECASTPRO_FPS - 1e-6), keep = need + ((1 - (need % 4) + 4) % 4);
  return Math.round(((keep - seconds * RECASTPRO_FPS + 1) / RECASTPRO_FPS) * 1000) / 1000;
}
/** The hold actually sent: never past the renderer's 45 s maximum, and by default only when it adds no billed second.
 *  Whether fal bills a started second whole is not known (its usage API is closed to our key), and at 16 credits a second
 *  one more second would take the route under the 50 % floor on the lowest-priced credit; without the hold the render's
 *  last frame is held instead for the <= 3 missing frames (the person's whole sound still goes under it).
 *  STUDIO_SWAP_FAL_PAD=always holds every time (once fal is shown to bill fractions of a second). */
export function renderPad(seconds: number, env: Env = process.env): number {
  const pad = Math.min(renderPadSeconds(seconds), Math.max(0, Math.round((RECASTPRO_SEND_MAX - seconds) * 1000) / 1000));
  if (!(pad > 0)) return 0;
  if (/^always$/i.test(String(env.STUDIO_SWAP_FAL_PAD ?? "").trim())) return pad;
  return Math.ceil(seconds + pad - 1e-6) === Math.ceil(seconds - 1e-6) ? pad : 0;
}
/** The upscale after a 480p render: to 1080p, USD per second at up to 30 fps (its model page, Dec 16 2026). */
export const UPSCALE_ENDPOINT = "fal-ai/bytedance-upscaler/upscale/video";
export const UPSCALE_USD_PER_SECOND = 0.0072;
type Res = "480p" | "720p" | "1080p";

type Env = Record<string, string | undefined>;
/** The size the second renderer draws at: 480p (then upscaled) unless STUDIO_SWAP_FAL_RES names 720p or 1080p. */
export function swapFalResolution(env: Env = process.env): Res {
  const r = String(env.STUDIO_SWAP_FAL_RES ?? "").trim().toLowerCase();
  return r === "720p" || r === "1080p" ? r : "480p";
}
/** Only a 480p render is upscaled; 720p and 1080p go out as drawn. */
export const needsUpscale = (resolution: Res) => resolution === "480p";
export const swapFalEnabled = (env: Env = process.env) => /^(1|true|on|yes)$/i.test(String(env.STUDIO_SWAP_FAL_ENABLED ?? "").trim()) && !!env.FAL_KEY;
/** Dec 17 2026 (owner: Genjutsu Full is premium only; "route eligible non-human characters through the cheaper renderer"):
 *  a Light Swap or Recast whose character passes (library, approved, or not a realistic human) goes there first, no
 *  Higgsfield. Its own switch on top of the main one: STUDIO_SWAP_FAL_DIRECT. */
export const swapFalDirect = (env: Env = process.env) => swapFalEnabled(env) && /^(1|true|on|yes)$/i.test(String(env.STUDIO_SWAP_FAL_DIRECT ?? "").trim());

/** Higgsfield's copyright refusal, whichever way the status reports it: the status word ("ip_detected" on its own
 *  tools) or the message ("Rejected due to copyright restrictions"). A plain failure, a busy renderer or NSFW is not this. */
export function isCopyrightRefusal(status: string, raw: any): boolean {
  if (/^ip[_-]?detected$/i.test(String(status ?? "").trim())) return true;
  const text = typeof raw === "string" ? raw : JSON.stringify(raw ?? "");
  return /copyright|intellectual property|ip[_ -]?detected|ip[_ ]?infring/i.test(text);
}

/** Can the refused job go to the second renderer, and at what cost to us? null with a reason when it cannot. */
export function recastProPlan(p: { tool: string; seconds: number; resolution?: Res; ceilingUsd: number; env?: Env }):
  { ok: true; usd: number; resolution: Res; render_usd: number; upscale_usd: number } | { ok: false; why: string } {
  if (!swapFalEnabled(p.env)) return { ok: false, why: "switch off" };
  if (p.tool !== "swap" && p.tool !== "recast") return { ok: false, why: `tool ${p.tool}` };
  if (!(p.seconds >= RECASTPRO_MIN_SECONDS && p.seconds <= RECASTPRO_MAX_SECONDS)) return { ok: false, why: `length ${p.seconds}s outside ${RECASTPRO_MIN_SECONDS}-${RECASTPRO_MAX_SECONDS}s` };
  const resolution = p.resolution ?? swapFalResolution(p.env);
  const secs = Math.ceil(p.seconds - 1e-6), r4 = (x: number) => Math.round(x * 10000) / 10000;
  const render_usd = r4(secs * RECASTPRO_RATES[resolution]), upscale_usd = needsUpscale(resolution) ? r4(secs * UPSCALE_USD_PER_SECOND) : 0;
  const usd = r4(render_usd + upscale_usd);
  if (usd > p.ceilingUsd) return { ok: false, why: `costs $${usd} over the job's ceiling $${Math.round(p.ceilingUsd * 100) / 100}` };
  return { ok: true, usd, resolution, render_usd, upscale_usd };
}

/** The request: the whole window as sent to Higgsfield, the person's character pictures, the same words. The outfit
 *  follows the character (a swap is the whole character, not a face). */
/** Always added (owner's quality bar: only the character changes, "including their clothing"). Without it Closer kept the
 *  filmed man's t-shirt and necklace under the Grinch's head; with it the coat was right in every shot (Dec 17 2026). */
export const OUTFIT_LINE = "The character wears their own clothing, shoes and accessories exactly as in the reference image: nothing of the filmed person's outfit, jewellery or hair stays.";
export function recastProBody(videoUrl: string, imageUrls: string[], prompt: string, resolution: Res) {
  return { video_url: videoUrl, reference_image_urls: imageUrls.slice(0, 10), prompt: `${prompt.slice(0, 2000 - OUTFIT_LINE.length - 1)} ${OUTFIT_LINE}`.trim(), resolution, keep_original_outfit: false, enable_safety_checker: true };
}

export const LIKENESS_SCHEMA = {
  type: "object", additionalProperties: false, required: ["realistic_human", "reason"],
  properties: { realistic_human: { type: "boolean" }, reason: { type: "string" } },
};
/** Not "who is this": Claude does not recognise people by their faces, so a "famous or not" question would wave an
 *  unlabelled celebrity photo through. The rule it CAN judge: is the subject a realistic human at all? The second renderer
 *  is only for characters Higgsfield refused (studio cartoons and creatures); ordinary people and Santa never reach it, and a
 *  live-action role wears a real actor's face, so every realistic human is kept off this route. */
export const LIKENESS_PROMPT = `These pictures show the character someone wants to put into a video in place of the person filmed.
Do NOT try to say who anyone is. Answer one question: does any picture show a REALISTIC HUMAN, meaning a real person's photo
or a photorealistic human face that could pass for a real person (including an actor in costume or make-up whose own face shows)?
- false: cartoon or animated characters, puppets, creatures and monsters, animals, mascots, robots, characters fully covered in
  fur, prosthetics or a full mask so no real human face shows (for example a furry green Christmas grump), toys, drawings.
- true: any real-looking human face, young or old, famous or not, in a photo or a photoreal render.
When unsure, answer true. Give a one-line reason.`;

/** The likeness check on the character pictures. Fails closed: no answer counts as a realistic human (not sent). */
export async function likenessCheck(deps: { env?: Env; fetch?: typeof fetch; log?: (l: string) => void }, imageUrls: string[], userId?: string): Promise<{ blocked: boolean; reason: string; failed?: boolean }> {
  const env = deps.env ?? process.env;
  try {
    const out = await claudeJson(deps as any, {
      model: env.STUDIO_SWAP_FAL_CHECK_MODEL || "claude-haiku-5-5", max_tokens: 300,
      output_config: { effort: "low", format: { type: "json_schema", schema: LIKENESS_SCHEMA } },
      messages: [{ role: "user", content: [...imageUrls.slice(0, 10).map((url) => ({ type: "image", source: { type: "url", url } })), { type: "text", text: LIKENESS_PROMPT }] }],
    }, "swap_likeness_check", userId);
    if (typeof out?.realistic_human !== "boolean") return { blocked: true, reason: "the check gave no answer", failed: true };
    return { blocked: out.realistic_human, reason: String(out.reason ?? "").slice(0, 200) };
  } catch (e: any) {
    return { blocked: true, reason: `the check could not run: ${String(e?.message ?? e).slice(0, 120)}`, failed: true };
  }
}

/** The upscale request: to 1080p with the "aigc" preset at high fidelity (texture kept close to the render), at the
 *  render's own 24 fps so no frame is invented or dropped (the renderer returns 24 fps; tested Dec 16 2026). */
export function upscaleBody(videoUrl: string) {
  return { video_url: videoUrl, target_resolution: "1080p", enhancement_preset: "aigc", enhancement_tier: "standard", fidelity: "high", target_fps: 24 };
}

export type FalReq = { request_id: string; status_url: string; response_url: string };
export async function submitRecastPro(deps: { env?: Env; fetch?: typeof fetch }, body: Record<string, any>): Promise<FalReq> {
  return falSubmit(deps.fetch ?? fetch, deps.env ?? process.env, RECASTPRO_ENDPOINT, body);
}
/** Best effort: stop a request we no longer wait for (a timeout), so a late finish is not billed on top of the fallback. */
export async function cancelFal(deps: { env?: Env; fetch?: typeof fetch }, req: FalReq): Promise<void> {
  const env = deps.env ?? process.env; if (!env.FAL_KEY) return;
  await (deps.fetch ?? fetch)(`${req.response_url}/cancel`, { method: "PUT", headers: { authorization: `Key ${env.FAL_KEY}` }, signal: AbortSignal.timeout(15_000) }).catch(() => undefined);
}
/** The direct route takes a clip only when one person changes, or everyone does. Tests Dec 17 2026 (closer, two men):
 *  this renderer changes whoever a shot shows, even told "only they change" (rptj_closer, 12.6 s), so a clip with someone
 *  who must stay as filmed keeps today's path. One picture only (a cast or a Remake's several references would read as
 *  several people). A clip not looked at yet counts as one person (the Swap page looks before it starts). */
export function directWhoClear(o: any, probe: any): boolean {
  if ((Array.isArray(o?.cast) && o.cast.length > 1) || o?.clone?.refs?.length) return false;
  if (probe?.trendjack) { const t = templateById(probe.trendjack); return !!t && (t.people <= 1 || !!t.everyone); }
  return !(Array.isArray(probe?.people) && probe.people.length > 1);
}
export async function submitUpscale(deps: { env?: Env; fetch?: typeof fetch }, videoUrl: string): Promise<FalReq> {
  return falSubmit(deps.fetch ?? fetch, deps.env ?? process.env, UPSCALE_ENDPOINT, upscaleBody(videoUrl));
}
/** One look (the render or the upscale; both reply { video: { url } }): waiting, or the finished video's URL. A refusal or
 *  a failure throws (RecastError from studio-fal). */
export async function pollRecastPro(deps: { env?: Env; fetch?: typeof fetch }, req: FalReq): Promise<{ state: "waiting"; queued?: boolean } | { state: "done"; videoUrl: string; raw: any }> {
  const r = await falPoll(deps.fetch ?? fetch, deps.env ?? process.env, req);
  if (r.state === "waiting") return r;
  const url = r.result?.video?.url;
  if (typeof url !== "string" || !url) return { state: "done", videoUrl: "", raw: r.result };
  return { state: "done", videoUrl: url, raw: r.result };
}
