// Visual hooks: one short moment of a person's own clip gets an impossible effect while they keep talking as if nothing
// happened (their hands are feet; gravity is off in the room behind them), and the video carries on around it.
//
// The recipe is the one the R&D settled on Jan 1 2027 (ugc-lab/footify, 4 of 4 clean on 3 clips):
//   the moment, normal colours, exactly 97 frames at 24 a second (a shorter one plays forward, then back)
//   -> feet only: up to four stills covering every main hand position, each re-drawn with the feet in place (Seedream 5.5 edit)
//   -> Seedance 2.5 video edit at 480p, guided by those stills
//   -> the person's own pixels back wherever nothing changed (visual-hooks-keep.ts) -> a look at it, frame beside frame
//   -> once more if it is not right; still not right means a failure with nothing charged
//   -> back into the full video, whose own sound is never touched.
// (studio-hooks.ts is something else: written and generated opening hooks.)
import type { Express } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { studioFail } from "./studio-fail.js";
import { claudeJson, ClipsError, ffmpeg, type ClipsDeps } from "./studio-clips.js";
import { cutGate, niceFor, roomForAnother } from "./studio-capacity.js";
import { recordCost, withCostRun } from "./studio-costs.js";
import { recordEvent } from "./studio-events.js";
import { falBody, falPoll, falSubmit, SEEDREAM_55_USD } from "./studio-fal.js";
import { hf, outputUrls } from "./studio-instruments.js";
import { claimJob } from "./studio-leases.js";
import type { LibraryHelpers } from "./studio-library.js";
import { creditsForCost, creditValueFloor, MARGIN_TARGET, SEEDANCE_EDIT_RATES, type PlanLike } from "./studio-pricing.js";
import { billedUsdOf, makePoster, RecastError } from "./studio-recast.js";
import { keepOriginal, type KeepResult } from "./visual-hooks-keep.js";

export class VisualHookError extends ClipsError {}
type Env = Record<string, string | undefined>;
const TOOL = "visual_hook";

// ---------------------------------------------------------------------------------------------------
// Switches, limits, the list of hooks, price
// ---------------------------------------------------------------------------------------------------
/** STUDIO_VISUAL_HOOKS_ENABLED switches it on for the owner; STUDIO_VISUAL_HOOKS_OPEN opens it to everyone. Both off by default. */
export const visualHooksEnabled = (env: Env = process.env) => env.STUDIO_VISUAL_HOOKS_ENABLED === "true" && !!env.HIGGSFIELD_API_KEY && !!env.ANTHROPIC_API_KEY && !!env.FAL_KEY;
export const visualHooksOpen = (env: Env = process.env) => visualHooksEnabled(env) && env.STUDIO_VISUAL_HOOKS_OPEN === "true";

export const HOOK_LIMITS = { min_seconds: 2, max_seconds: 4, video_max: 60, tries: 2, checks_per_day: 40, fps: 24, frames: 97, pairs: 10, stills: 8, poses: 4 } as const;
export const EDIT_ENDPOINT = "bytedance/seedance-2.5/video-edit", STILL_ENDPOINT = "bytedance/seedream/v5.5/edit";

export type VisualHook = { id: string; title: string; line: string; ready: boolean; /** needs a hand in the picture, and stills drawn from it */ hands: boolean;
  /** what the look at the result asks for */ effect: string; video: (hands: number, stills: number) => string };

const feetVideo = (hands: number, stills: number): string => {
  const two = hands > 1, refs = stills > 1 ? "reference images" : "reference image";
  return `Replace ${two ? "both hands" : "the hand"} of the person in the video with the real adult bare ${two ? "feet" : "foot"} shown in the ${refs}, in every frame from first to last where a hand is visible. The hands are fully gone: no palm, no finger, no thumb anywhere. This is a large, obvious change to the hands and nothing else changes. `
    + "ANATOMY: out of the sleeve cuff the forearm narrows into a slim ankle with an ankle bone, then heel, arch and five short toes pointing where the fingertips point. One unbroken limb, no seam. "
    + "TURNING: each foot turns in true 3D exactly as that hand turns: edge of the hand = the foot in profile with arch and ankle bone; back of the hand = the top of the foot with toenails; open palm = the sole with heel, arch and ball; palms pressed together = soles pressed together. When fingers point, count or close, the foot only tilts the same way and curls its short toes: toes never become fingers. "
    + "MOVEMENT: each foot has the same place, tilt, path and speed as the hand it replaces, and is cut off by the picture edge where the hand is; natural motion blur. "
    + `SIZE: as long as the hand, as in the ${refs}. SKIN: the person's own skin tone, soles only slightly pinker, same light as the room. `
    + `The ${refs} ${stills > 1 ? "are" : "is"} this same person with the ${two ? "feet" : "foot"} already in place: copy the look of the ${two ? "feet" : "foot"}, and take all movement from the video. `
    + "Keep face, lips, eyes, hair, clothes, sleeves, microphone, background, camera, colours and timing exactly as in the video.";
};
// the words that worked on the test clip, with its own plant, lamp and curly hair said in general (the general wording has not been run yet)
const gravityVideo = () => "Invisible, photoreal visual effect on this phone video. While the person talks completely normally, as if nothing is happening, gravity is switched off in the room behind them: the plants, lamps and small everyday objects that are really there slowly lift off and float and turn in the air behind the person, and the person's hair gently floats upward as if underwater. Everything that floats is real and solid, lit by the same light as the room, slightly out of focus with the background, with soft natural movement. Nothing passes in front of the face or the hands. Keep everything else exactly as in the source: the same face, lips, eyes, hands, gestures, clothes and lettering, microphone, walls, ceiling, camera, colours and timing.";
const clawVideo = () => "Replace both hands of the person in the video with the real red lobster claws shown in the reference images, in every frame from first to last where a hand is visible. Keep everything else exactly as in the video.";

/** Add a hook here; `ready: false` keeps it out of the page and refuses it. */
export const VISUAL_HOOKS: VisualHook[] = [
  { id: "feet", title: "Hands become feet", line: "You keep talking. Your hands are feet.", ready: true, hands: true, effect: "every hand of the person is replaced by a real bare foot", video: feetVideo },
  { id: "gravity", title: "Zero gravity", line: "You keep talking. The room behind you floats away.", ready: true, hands: false, effect: "objects behind the person float in the air (and their hair may float upward); the hands stay normal hands", video: gravityVideo },
  // claws came out too big without stills and grew on the sleeves with them (R&D, Jan 1 2027)
  { id: "lobster", title: "Lobster claws", line: "You keep talking. Your hands are claws.", ready: false, hands: true, effect: "every hand of the person is replaced by a red lobster claw", video: clawVideo },
];
export const visualHook = (id: unknown) => VISUAL_HOOKS.find((h) => h.id === id) ?? null;

// read when asked, not at load: studio-fal and the routes import each other in a ring
const stillUsd = () => SEEDREAM_55_USD["1k"];
/** The video edit bills the source's seconds rounded up to whole ones (studio-pricing.ts): 97 frames are 4.04 s, so 5. */
export const videoUsd = () => Math.max(4, Math.ceil(HOOK_LIMITS.frames / HOOK_LIMITS.fps - 1e-6)) * SEEDANCE_EDIT_RATES["480p"];
/** Our cost of one hook: a try, half of another (the share that is made twice, and the ones that fail uncharged), and the readings. */
export const hookCostUsd = (h: VisualHook) => Math.round(((videoUsd() + (h.hands ? HOOK_LIMITS.poses * stillUsd() : 0)) * 1.5 + 0.03) * 10000) / 10000;
export const hookCredits = (h: VisualHook, plans: PlanLike[]) => creditsForCost(hookCostUsd(h), creditValueFloor(plans), MARGIN_TARGET);

const text = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** The moment in whole frames: starts on a thirtieth, lasts a multiple of four frames at 24 (so it is whole at 30 too). */
export function cleanMoment(o: any, seconds: number): { at: number; frames: number } {
  const at = Math.round(Number(o?.at) * 30) / 30, want = Number(o?.seconds);
  if (!Number.isFinite(at) || at < 0) throw new VisualHookError("hook_bad_moment", "Pick where the hook starts");
  if (!(want >= HOOK_LIMITS.min_seconds - 0.05)) throw new VisualHookError("hook_too_short", `The moment needs to be at least ${HOOK_LIMITS.min_seconds} seconds`);
  if (want > HOOK_LIMITS.max_seconds + 0.05) throw new VisualHookError("hook_too_long", `The moment can be up to ${HOOK_LIMITS.max_seconds} seconds`);
  const frames = Math.max(48, Math.min(96, Math.round((want * 24) / 4) * 4));
  if (at + frames / 24 > seconds + 0.02) throw new VisualHookError("hook_bad_moment", "The moment runs past the end of the video");
  return { at: round3(at), frames };
}

// ---------------------------------------------------------------------------------------------------
// Looking at the moment before anything is charged: a cut inside it, its colours, the hands in it
// ---------------------------------------------------------------------------------------------------
export type Hand = { side: "left" | "right" | "middle"; view: "palm" | "back" | "edge" | "closed" };
export type Pose = { frame: number; hands: Hand[]; cuff: string };
export type Inspect = { cuts: number[]; hdr: "hlg" | "pq" | null; fps: number };
export type Reading = { hands: number; poses: Pose[]; over_mouth: boolean };
type Kept = Inspect & { v: 1; reading?: Reading };

/** Camera cuts in a run of small pictures (average difference from the one before). Real cuts measured 25 to 33 against
 *  a normal 4 to 5; fast hands with no cut reached 15.8. A lower jump counts only when it stands alone. Seconds from the start. */
export function cutsIn(diffs: number[], fps: number = HOOK_LIMITS.fps): number[] {
  const mid = [...diffs].sort((a, b) => a - b)[diffs.length >> 1] ?? 0, out: number[] = [];
  diffs.forEach((d, i) => { const beside = Math.max(diffs[i - 1] ?? 0, diffs[i + 1] ?? 0); if (d > 20 || (d > 10 && d > 3 * mid && d > 2.5 * beside)) out.push(round3((i + 1) / fps)); });
  return out;
}
const NET = (u: string) => (/^https?:/.test(u) ? ["-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5", "-rw_timeout", "30000000"] : []);
async function colours(url: string): Promise<{ hdr: Inspect["hdr"]; fps: number; w: number; h: number; space: string }> {
  const r = await promisify(execFile)("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,avg_frame_rate,color_transfer,color_space", "-of", "json", url], { timeout: 30_000 });
  const v = JSON.parse(r.stdout).streams?.[0] ?? {}, [a, b] = String(v.avg_frame_rate ?? "30/1").split("/").map(Number);
  return { hdr: v.color_transfer === "arib-std-b67" ? "hlg" : v.color_transfer === "smpte2084" ? "pq" : null, fps: b ? a / b : 30, w: Number(v.width) || 0, h: Number(v.height) || 0, space: String(v.color_space ?? "") };
}
/** Reads only the moment from the file: its colours, its cuts, and a few stills of it. */
export async function inspectMoment(url: string, at: number, frames: number, dir: string): Promise<{ found: Inspect; stills: Array<{ frame: number; jpeg: Buffer }> }> {
  const c = await colours(url), id = randomUUID().slice(0, 8), raw = join(dir, `${id}.raw`), step = Math.floor((frames - 1) / (HOOK_LIMITS.stills - 1)), W = 72, H = 64, size = W * H * 3;
  await ffmpeg(["-v", "error", "-nostdin", "-y", "-threads", "2", ...NET(url), "-ss", at.toFixed(3), "-i", url, "-an", "-filter_complex",
    `[0:v]fps=24,trim=end_frame=${frames},split[a][b];[a]scale=${W}:${H}:flags=area,format=rgb24[c];[b]select='not(mod(n\\,${step}))',scale=384:-2,format=yuvj420p[j]`,
    "-map", "[c]", "-f", "rawvideo", raw, "-map", "[j]", "-fps_mode", "passthrough", "-q:v", "5", join(dir, `${id}-%02d.jpg`)], { timeoutMs: 90_000 });
  const b = await readFile(raw), n = Math.floor(b.length / size), diffs: number[] = [];
  if (n < frames - 2) throw new VisualHookError("source_missing", "That part of the video could not be read", 502, true);
  for (let f = 1; f < n; f++) { let s = 0; for (let i = 0, p = f * size; i < size; i++, p++) s += Math.abs(b[p] - b[p - size]); diffs.push(s / size); }
  const stills: Array<{ frame: number; jpeg: Buffer }> = [];
  for (let i = 0; i < HOOK_LIMITS.stills; i++) { try { stills.push({ frame: i * step, jpeg: await readFile(join(dir, `${id}-${String(i + 1).padStart(2, "0")}.jpg`)) }); } catch { break; } }
  return { found: { cuts: cutsIn(diffs), hdr: c.hdr, fps: Math.round(c.fps * 100) / 100 }, stills };
}

const img = (b: Buffer) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: b.toString("base64") } });
const MODEL = (env: Env) => env.STUDIO_VISUAL_HOOKS_MODEL || "claude-haiku-5-5";
const READ_SYSTEM = `You look at numbered stills, in order, from a few seconds of a phone video of a person talking. Their hands will be replaced by a visual effect, so you report the hands.

- hands: the most hands of the person clearly visible in any one still (0, 1 or 2).
- over_mouth: true when a hand covers the mouth in two stills or more.
- poses: up to four stills, in order, that together cover every main position the hands take in this moment: pressed or touching together, open to the camera, seen from the edge, held high, held low, wide apart. The effect copies these poses, and a position with no still makes it fail, so never leave one out; but do not give two stills with nearly the same pose. Prefer stills where the hands are sharp, whole inside the picture, and where as many hands as possible are visible. One pose only if the hands never change; none if no hand is visible.
  For each pose: still (its number), hands (each visible hand: side = where it is in the PICTURE, left, right or middle; view = what the camera sees of it: palm, back, edge, or closed for a fist or pointing and counting fingers), and cuff = what the forearm comes out of, in two to five words with its colour, such as "grey hoodie cuff" or "bare forearm".`;
const READ_SCHEMA = { type: "object", additionalProperties: false, required: ["hands", "over_mouth", "poses"], properties: { hands: { type: "integer" }, over_mouth: { type: "boolean" }, poses: { type: "array", items: { type: "object", additionalProperties: false, required: ["still", "hands", "cuff"],
  properties: { still: { type: "integer" }, cuff: { type: "string" }, hands: { type: "array", items: { type: "object", additionalProperties: false, required: ["side", "view"], properties: { side: { type: "string", enum: ["left", "right", "middle"] }, view: { type: "string", enum: ["palm", "back", "edge", "closed"] } } } } } } } } };
/** Claude's reading made safe: known words only, stills that exist, four different ones at most, in the order of the video. */
export function cleanReading(raw: any, frames: number[]): Reading {
  const poses: Pose[] = [];
  for (const p of Array.isArray(raw?.poses) ? raw.poses : []) {
    const frame = frames[Number(p?.still) - 1];
    const hands: Hand[] = (Array.isArray(p?.hands) ? p.hands : []).filter((h: any) => ["left", "right", "middle"].includes(h?.side) && ["palm", "back", "edge", "closed"].includes(h?.view)).slice(0, 2).map((h: any) => ({ side: h.side, view: h.view }));
    if (frame == null || !hands.length || poses.some((q) => q.frame === frame)) continue;
    poses.push({ frame, hands, cuff: text(String(p?.cuff ?? "").replace(/[^\p{L}\p{N} ,'-]/gu, ""), 40) || "sleeve" });
  }
  const seen = Math.max(0, ...poses.map((p) => p.hands.length));
  return { hands: poses.length ? Math.max(seen, Math.min(2, Math.max(1, Math.round(Number(raw?.hands)) || 1))) : 0, poses: poses.slice(0, HOOK_LIMITS.poses).sort((a, b) => a.frame - b.frame), over_mouth: raw?.over_mouth === true };
}
async function readHands(deps: HookDeps, stills: Array<{ frame: number; jpeg: Buffer }>, user: string): Promise<Reading> {
  const content = stills.flatMap((s, i) => [{ type: "text", text: `Still ${i + 1}` }, img(s.jpeg)] as any[]);
  const out = await claudeJson(deps, { model: MODEL(deps.env ?? process.env), max_tokens: 1500, system: READ_SYSTEM, output_config: { format: { type: "json_schema", schema: READ_SCHEMA } }, messages: [{ role: "user", content }] }, "visual_hooks_read", user);
  return cleanReading(out, stills.map((s) => s.frame));
}

const VIEW: Record<Hand["view"], string> = {
  palm: "shows its palm, so that foot shows its sole to the camera: heel at the bottom near the cuff, arch, ball of the foot, five short round toes on top, sole slightly pinker",
  edge: "shows its edge, so that foot is seen from the side with its arch and ankle bone",
  back: "shows its back, so that foot is seen from the top, toenails visible",
  closed: "is closed or pointing, so that foot is seen from the side and slightly from the top, tilted the same way, toenails visible, and no finger remains",
};
/** The words for one still: the R&D's winning prompt with this pose's hands filled in. */
export function stillPrompt(p: Pose): string {
  const two = p.hands.length > 1, feet = two ? "feet" : "foot", cuff = p.cuff.toLowerCase();
  const each = p.hands.map((h) => `The hand ${h.side === "middle" ? "in the middle" : `on the ${h.side}`} of the picture ${VIEW[h.view]}.`).join(" ");
  return `Edit this photo. Replace ${two ? "both hands with real adult bare feet" : "the visible hand with one real adult bare foot"}, as if this person was born that way, and change nothing else. Remove ${two ? "both hands" : "the hand"} and every finger completely. `
    + `Out of ${two ? "each" : "the"} ${cuff} the forearm continues as a slim ankle with an ankle bone, then heel, arch and five short toes pointing where the fingertips pointed. ${each} `
    + `${two ? "Each foot is the same size as the hand it replaces, in the same place, and covers" : "The foot is the same size as the hand it replaces, in the same place, and covers"} no more of the face than the hand did. Exactly ${two ? "two feet and no hands" : "one foot in the picture and no hand or fingers"}. `
    + `Same skin tone as the face, same light as the room, slight motion blur, real phone video look. Keep face, hair, clothes and lettering, sleeves, every object, background, framing and colours identical; only the ${feet} ${two ? "are" : "is"} new.`;
}

// ---------------------------------------------------------------------------------------------------
// The quote
// ---------------------------------------------------------------------------------------------------
const keptKey = (u: string, assetId: string, m: { at: number; frames: number }) => `${u}/visual-hooks/${assetId}-${Math.round(m.at * 1000)}-${m.frames}.json`;
async function signed(sb: SupabaseClient, u: string, assetId: string) {
  const a = await sb.from("studio_assets").select("id,kind,name,object_key,status,probe").eq("id", assetId).eq("user_id", u).maybeSingle();
  if (a.error) throw a.error;
  if (!a.data || a.data.status !== "ready" || a.data.kind !== "video") throw new VisualHookError("video_not_found", "That video is not in your library", 404);
  const s = await sb.storage.from("studio-uploads").createSignedUrl(a.data.object_key, 3 * 3600);
  if (s.error || !s.data?.signedUrl) throw new VisualHookError("source_missing", "The video could not be read", 502, true);
  return { url: s.data.signedUrl as string, asset: a.data as { id: string; name: string; kind: string; probe: any } };
}
/** What is known about a moment: kept from before, or looked at now. `read` also has Claude look at the hands (about a cent). */
export async function lookAt(sb: SupabaseClient, deps: HookDeps, u: string, assetId: string, m: { at: number; frames: number }, o: { read?: boolean } = {}): Promise<Kept> {
  const key = keptKey(u, assetId, m), store = sb.storage.from("studio-outputs");
  let kept: Kept | null = null;
  const k = await store.download(key).catch(() => null as any);
  if (k?.data && !k.error) { try { const d = JSON.parse(await k.data.text()); if (d?.v === 1 && Array.isArray(d.cuts)) kept = d; } catch { /* looked at again */ } }
  if (kept && (!o.read || kept.reading || kept.cuts.length)) return kept;
  const dir = await mkdtemp(join(tmpdir(), "studio-visual-look-"));
  try {
    const { url } = await signed(sb, u, assetId);
    const got = await (deps.inspect ?? inspectMoment)(url, m.at, m.frames, dir);
    kept = { v: 1, ...got.found };
    if (o.read && !kept.cuts.length) kept.reading = await (deps.read ? deps.read(got.stills, u) : readHands(deps, got.stills, u));
    // plain text: the bucket refuses JSON (see Stunts)
    const put = await store.upload(key, Buffer.from(JSON.stringify(kept)), { contentType: "text/plain", upsert: true }).then((r: any) => r?.error, (e: any) => e);
    if (put) deps.log?.(`[visual-hooks] look not kept for ${assetId}: ${text(put?.message ?? put, 120)}`);
    return kept;
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}
function refuse(h: VisualHook, k: Kept, at: number) {
  if (k.cuts.length) throw new VisualHookError("hook_cut_inside", `The camera cuts at ${(at + k.cuts[0]).toFixed(1)} s, inside this moment. Pick a stretch with no cut in it`, 422);
  if (h.hands && k.reading && !k.reading.poses.length) throw new VisualHookError("hook_no_hands", "No hand is clearly visible in this moment. Pick one where your hands are in the picture", 422);
}
export type HookQuote = { tool: "visual_hook"; credits: number; options: Record<string, any>; summary: string };
export async function quoteVisualHook(sb: SupabaseClient, deps: HookDeps, u: string, plans: PlanLike[], asset: { id: string; kind: string; probe: any; name: string } | null, raw: any, who: { owner?: boolean } = {}): Promise<HookQuote> {
  const env = deps.env ?? process.env, o = raw && typeof raw === "object" ? raw : {};
  if (!visualHooksEnabled(env)) throw new VisualHookError("hooks_off", "Hooks are not switched on yet", 503);
  if (!visualHooksOpen(env) && !who.owner) throw new VisualHookError("hooks_off", "Hooks are not open yet", 403);
  const h = visualHook(o.hook);
  if (!h || !h.ready) throw new VisualHookError("hook_unknown", "Pick a hook from the list", 404);
  if (!asset || asset.kind !== "video") throw new VisualHookError("video_not_found", "Pick a video of yours", 404);
  const seconds = Number(asset.probe?.duration);
  if (!(seconds > 0)) throw new VisualHookError("asset_not_inspected", "The video is still being checked", 409);
  if (seconds > HOOK_LIMITS.video_max) throw new VisualHookError("hook_video_too_long", `Hooks take videos up to ${HOOK_LIMITS.video_max} seconds; trim this one or make a clip from it first`);
  if (o.rights !== true) throw new VisualHookError("hook_rights", "Confirm that this is you, or people who agreed to be in it");
  const m = cleanMoment(o, seconds), k = await lookAt(sb, deps, u, asset.id, m);
  refuse(h, k, m.at);
  return { tool: TOOL, credits: hookCredits(h, plans), options: { hook: h.id, hook_title: h.title, at: m.at, frames: m.frames, seconds: round3(m.frames / 24), video_seconds: round3(seconds), rights: true, name: text(asset.name, 120), hdr: k.hdr, ...(h.hands && k.reading ? { reading: k.reading } : {}), cost_usd: hookCostUsd(h) },
    summary: `${h.title} · ${round3(m.frames / 24).toFixed(1)} s` };
}

// ---------------------------------------------------------------------------------------------------
// The picture steps
// ---------------------------------------------------------------------------------------------------
/** iPhone HDR (HLG) and PQ to normal colours as a 3D table: the server's ffmpeg needs nothing but its own lut3d filter,
 *  so this does not hang on zscale being compiled in. Measured on a real iPhone clip against Apple's own conversion:
 *  average difference 2.9 of 255, against 4.3 for zscale + tonemap (Jan 1 2027). */
export function hdrCube(kind: "hlg" | "pq", n = 33): string {
  const white = 260, peak = 5, hable = (x: number) => (x * (x * 0.15 + 0.05) + 0.004) / (x * (x * 0.15 + 0.5) + 0.06) - 0.02 / 0.3, top = hable(peak);
  const hlg = (e: number) => (e <= 0.5 ? (e * e) / 3 : (Math.exp((e - 0.55991073) / 0.17883277) + 0.28466892) / 12);
  const pq = (e: number) => { const p = e ** (1 / 78.84375); return 10000 * (Math.max(p - 0.8359375, 0) / (18.8515625 - 18.6875 * p)) ** (1 / 0.1593017578125); };
  const out = [`LUT_3D_SIZE ${n}`];
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) {
    let c = [r, g, b].map((x) => x / (n - 1));
    if (kind === "hlg") { c = c.map(hlg); const y = Math.max(1e-6, 0.2627 * c[0] + 0.678 * c[1] + 0.0593 * c[2]), k = (1000 * y ** 0.1) / white; c = c.map((x) => x * k); } else c = c.map((x) => pq(x) / white);
    const l = [1.6605 * c[0] - 0.5876 * c[1] - 0.0728 * c[2], -0.1246 * c[0] + 1.1329 * c[1] - 0.0083 * c[2], -0.0182 * c[0] - 0.1006 * c[1] + 1.1187 * c[2]].map((x) => Math.max(0, x));
    const m = Math.max(...l, 1e-6), t = hable(Math.min(m, peak)) / top / m;
    out.push(l.map((x) => (Math.min(1, x * t) ** (1 / 2.2)).toFixed(5)).join(" "));
  }
  return `${out.join("\n")}\n`;
}
const TAGS = ["-colorspace", "bt709", "-color_trc", "bt709", "-color_primaries", "bt709", "-color_range", "tv"];
const X264 = (crf: number) => ["-c:v", "libx264", "-preset", "veryfast", "-crf", String(crf), "-pix_fmt", "yuv420p", "-threads", "2", ...TAGS];
/** The finished video's frame rate: film and PAL stay as they are, everything else is 30. */
export const outFps = (fps: number) => (fps > 0 && fps <= 24.5 ? 24 : fps > 24.5 && fps <= 25.5 ? 25 : 30);
export type Prepared = { full: string; piece: string; send: string; w: number; h: number; fps: number };
/** One reading of the person's file: the whole video in normal colours (1080 on the short side at most), the moment at 24
 *  frames a second, and what the engine is sent: 97 frames, 720 on the short side, forward then back when it is shorter. */
export async function prepareHook(url: string, at: number, frames: number, dir: string): Promise<Prepared> {
  const c = await colours(url), full = join(dir, "full.mp4"), piece = join(dir, "piece.mp4"), send = join(dir, "send.mp4"), fps = outFps(c.fps);
  const size = (n: number, up = false) => `scale='if(lt(iw,ih),${up ? n : `min(${n},iw)`},-2)':'if(lt(iw,ih),-2,${up ? n : `min(${n},ih)`})':force_divisible_by=2`;
  let look = `${size(1080)}:out_range=tv${/smpte170m|bt470bg/.test(c.space) ? ":out_color_matrix=bt709" : ""}`;
  if (c.hdr) { const cube = join(dir, "hdr.cube"); await writeFile(cube, hdrCube(c.hdr)); look = `${size(1080)}:in_color_matrix=bt2020:in_range=tv,format=gbrp16le,lut3d=file='${cube}',scale=out_color_matrix=bt709:out_range=tv`; }
  await ffmpeg(["-v", "error", "-nostdin", "-y", "-threads", "2", ...NET(url), "-i", url, "-filter_complex",
    `[0:v]${look},setsar=1,format=yuv420p,split[a][b];[a]fps=${fps}[full];[b]trim=start=${Math.max(0, at - 0.002).toFixed(3)}:end=${(at + frames / 24 + 0.2).toFixed(3)},setpts=PTS-STARTPTS,fps=24,tpad=stop_mode=clone:stop=4,trim=end_frame=${frames}[piece]`,
    "-map", "[full]", "-map", "0:a:0?", ...X264(17), "-g", "15", "-c:a", "aac", "-b:a", "160k", "-ar", "44100", "-movflags", "+faststart", full, "-map", "[piece]", ...X264(10), piece], { timeoutMs: 10 * 60_000 });
  // forward, then back from the frame before the last, as far as 97 needs
  const back = HOOK_LIMITS.frames - frames, turn = Math.min(back, frames - 2), rest = back - turn;
  const parts = [`[p1]trim=start_frame=${frames - 1 - turn}:end_frame=${frames - 1},setpts=PTS-STARTPTS,reverse,setpts=PTS-STARTPTS[x1]`, ...(rest > 0 ? [`[p2]trim=end_frame=${rest},setpts=PTS-STARTPTS[x2]`] : [])], n = parts.length + 1;
  await ffmpeg(["-v", "error", "-nostdin", "-y", "-threads", "2", "-i", piece, "-filter_complex",
    `[0:v]${size(720, true)}:flags=lanczos,setsar=1,split=${n}${Array.from({ length: n }, (_, i) => `[p${i}]`).join("")};${parts.join(";")};[p0]${parts.map((_, i) => `[x${i + 1}]`).join("")}concat=n=${n}:v=1:a=0,fps=24[o]`,
    "-map", "[o]", "-frames:v", String(HOOK_LIMITS.frames), ...X264(12), "-movflags", "+faststart", send], { timeoutMs: 3 * 60_000 });
  const d = await colours(piece);
  return { full, piece, send, w: d.w, h: d.h, fps };
}
/** One frame of what the engine is sent, as the picture a still is drawn from. */
async function frameOf(video: string, n: number, target: string) {
  await ffmpeg(["-v", "error", "-nostdin", "-y", "-i", video, "-vf", `select='eq(n\\,${n})'`, "-frames:v", "1", "-q:v", "2", target], { timeoutMs: 60_000 });
}
/** The made moment put back in its place; the pictures before and after it are the person's, and so is all of the sound. */
export function joinHookGraph(o: { at: number; frames: number; fps: number; total: number }): { graph: string; inFrames: [number, number] } {
  const head = Math.round(o.at * o.fps), mid = Math.round((o.frames / 24) * o.fps), tail = o.total > head + mid + 1;
  const same = `setpts=PTS-STARTPTS,setsar=1,format=yuv420p`, n = (head > 0 ? 1 : 0) + 1 + (tail ? 1 : 0), parts: string[] = [], order: string[] = [];
  if (head > 0 && tail) parts.push("[0:v]split[s0][s1]");
  if (head > 0) { parts.push(`${tail ? "[s0]" : "[0:v]"}trim=end_frame=${head},${same}[a]`); order.push("[a]"); }
  parts.push(`[1:v]trim=end_frame=${o.frames},setpts=PTS-STARTPTS,fps=${o.fps},tpad=stop_mode=clone:stop=4,trim=end_frame=${mid},${same}[m]`); order.push("[m]");
  if (tail) { parts.push(`${head > 0 ? "[s1]" : "[0:v]"}trim=start_frame=${head + mid},${same}[b]`); order.push("[b]"); }
  parts.push(`${order.join("")}concat=n=${n}:v=1:a=0,fps=${o.fps},trim=end_frame=${o.total}[v]`);
  return { graph: parts.join(";"), inFrames: [head, mid] };
}
export async function joinHook(c: { full: string; made: string; at: number; frames: number; fps: number; target: string }): Promise<number> {
  const r = await promisify(execFile)("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=nb_frames", "-of", "csv=p=0", c.full], { timeout: 30_000 });
  const total = parseInt(r.stdout, 10);
  if (!(total > 0)) throw new VisualHookError("hook_failed", "the working copy has no frames", 502, true);
  const { graph } = joinHookGraph({ ...c, total });
  await ffmpeg(["-v", "error", "-nostdin", "-y", "-i", c.full, "-i", c.made, "-filter_complex", graph, "-map", "[v]", "-map", "0:a:0?", ...X264(18), "-c:a", "copy", "-movflags", "+faststart", c.target], { timeoutMs: 15 * 60_000 });
  return total / c.fps;
}

// ---------------------------------------------------------------------------------------------------
// The engines
// ---------------------------------------------------------------------------------------------------
type Sent = { /** requests and addresses kept in the job's progress: a restart waits for what was sent, never pays twice */ get: (k: string) => any; keep: (k: string, v: any) => Promise<void> };
type Call = { job: string; user: string; key: string; sent: Sent; dir: string };
export type HookDeps = ClipsDeps & {
  inspect?: typeof inspectMoment; read?: (stills: Array<{ frame: number; jpeg: Buffer }>, user: string) => Promise<Reading>; prepare?: typeof prepareHook;
  still?: (c: Call & { video: string; pose: Pose; prompt: string }) => Promise<string>;
  generate?: (c: Call & { video: string; images: string[]; prompt: string }) => Promise<string>;
  keep?: typeof keepOriginal; check?: (c: { before: string; after: string; frames: number; hook: VisualHook; user: string }) => Promise<Look[]>; join?: typeof joinHook;
  sleep?: (ms: number) => Promise<void>;
};
const POLL_MS = 6000, MAX_WAIT_MS = 15 * 60_000;
const OURS = ["recast_auth", "recast_balance", "recast_not_configured"];
const waiter = (deps: HookDeps) => deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
async function download(deps: HookDeps, url: string): Promise<Buffer> {
  const r = await (deps.fetch ?? fetch)(url, { signal: AbortSignal.timeout(300_000) });
  if (!r.ok) throw new RecastError("recast_bad_output", `download ${r.status}`, true);
  return Buffer.from(await r.arrayBuffer());
}
/** A file on the platform's own store (the engines want a public address); the address is remembered before anything is sent. */
async function publicUrl(deps: HookDeps, c: Call, name: string, bytes: () => Promise<Buffer>, type: string): Promise<string> {
  const had = c.sent.get(name); if (had) return had;
  const up = await hf(deps, "/files/generate-upload-url", { method: "POST", body: JSON.stringify({ content_type: type }) });
  if (up.status !== 200 || !up.body?.upload_url || !up.body?.public_url) throw new RecastError("recast_rejected", `no upload address (${up.status})`, true);
  const put = await (deps.fetch ?? fetch)(String(up.body.upload_url), { method: "PUT", headers: { "Content-Type": type, ...(up.body.upload_headers ?? {}) }, body: (await bytes()) as any, signal: AbortSignal.timeout(120_000) });
  if (!put.ok) throw new RecastError("recast_rejected", `upload ${put.status}`, true);
  await c.sent.keep(name, String(up.body.public_url));
  return String(up.body.public_url);
}
async function defaultStill(deps: HookDeps, c: Call & { video: string; pose: Pose; prompt: string }): Promise<string> {
  const env = deps.env ?? process.env, f = deps.fetch ?? fetch, ready = c.sent.get(`${c.key}:url`); if (ready) return ready;
  let q = c.sent.get(c.key);
  if (!q) {
    const from = await publicUrl(deps, c, `frame:${c.pose.frame}`, async () => { const p = join(c.dir, `frame-${c.pose.frame}.jpg`); await frameOf(c.video, c.pose.frame, p); return readFile(p); }, "image/jpeg");
    q = await falSubmit(f, env, STILL_ENDPOINT, falBody({ prompt: c.prompt, resolution: "1k", aspect_ratio: "auto" }, [from]));
    await c.sent.keep(c.key, q);
  }
  for (const t0 = Date.now(); ;) {
    if (Date.now() - t0 > 5 * 60_000) throw new RecastError("recast_timeout");
    let r: Awaited<ReturnType<typeof falPoll>>;
    try { r = await falPoll(f, env, q); } catch (e: any) { if (e instanceof RecastError && e.retry) { await waiter(deps)(3000); continue; } throw e; }
    if (r.state === "waiting") { await waiter(deps)(2500); continue; }
    recordCost({ job_id: c.job, user_id: c.user, tool: TOOL, provider: "fal", product: STILL_ENDPOINT, source: "visual_hooks_still", units: { images: 1 }, usd: stillUsd(), basis: "list", ref: `fal:${q.request_id}` });
    const url = outputUrls(r.result).images[0]; if (!url) throw new RecastError("recast_bad_output", "completed without a picture");
    return publicUrl(deps, c, `${c.key}:url`, () => download(deps, url), "image/jpeg");
  }
}
/** The request for the video edit, field by field as the catalog has it (data/higgsfield-catalog.json): the clip in
 *  `video_url`, the stills in `image_urls`, no duration (it follows the source), no new sound. */
export const editBody = (prompt: string, video: string, images: string[]) => ({ prompt, video_url: video, ...(images.length ? { image_urls: images } : {}), resolution: "480p", generate_audio: false });
async function defaultGenerate(deps: HookDeps, c: Call & { video: string; images: string[]; prompt: string }): Promise<string> {
  let id = c.sent.get(c.key) as string | null;
  if (!id) {
    const video = await publicUrl(deps, c, "clip", () => readFile(c.video), "video/mp4");
    const r = await hf(deps, `/${EDIT_ENDPOINT}`, { method: "POST", body: JSON.stringify(editBody(c.prompt, video, c.images)), idempotency: c.key });
    if (![200, 201, 202].includes(r.status) || !r.body?.request_id) throw new RecastError("recast_rejected", `Higgsfield ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
    id = String(r.body.request_id); await c.sent.keep(c.key, id);
  }
  for (const t0 = Date.now(); ;) {
    if (Date.now() - t0 > MAX_WAIT_MS) throw new RecastError("recast_timeout");
    let st: { status: number; body: any };
    try { st = await hf(deps, `/requests/${encodeURIComponent(id)}/status`, { method: "GET" }); } catch (e: any) { if (e instanceof RecastError && e.retry) { await waiter(deps)(POLL_MS); continue; } throw e; }
    const s = String(st.body?.status ?? "").toLowerCase();
    if (s === "completed") {
      const billed = billedUsdOf(st.body);
      recordCost({ job_id: c.job, user_id: c.user, tool: TOOL, provider: "higgsfield", product: EDIT_ENDPOINT, source: "visual_hooks_video", units: { seconds: Math.ceil(HOOK_LIMITS.frames / 24) }, usd: billed ?? videoUsd(), basis: billed != null ? "metered" : "list", ref: `higgsfield:${id}` });
      const url = outputUrls(st.body).videos[0]; if (!url) throw new RecastError("recast_bad_output", "completed without a video");
      const file = join(c.dir, `made-${randomUUID().slice(0, 8)}.mp4`); await writeFile(file, await download(deps, url)); return file;
    }
    if (["failed", "nsfw", "canceled", "cancelled"].includes(s)) throw new RecastError(s === "nsfw" ? "recast_nsfw" : "recast_failed", JSON.stringify(st.body).slice(0, 200));
    await waiter(deps)(POLL_MS);
  }
}

// ---------------------------------------------------------------------------------------------------
// The look at the result
// ---------------------------------------------------------------------------------------------------
/** One moment of the result beside the original. hand: a hand or finger that should be gone; effect: is it there. */
export type Look = { hand: "none" | "hint" | "clear"; effect: "yes" | "no" | "not_needed"; face: "same" | "changed"; cover: "same" | "more" };
const CHECK_SYSTEM = (h: VisualHook) => `You check a visual effect on a phone video before the person gets it. You see numbered pairs in time order: on the left the original frame, on the right the same frame with the effect. The effect asked for: ${h.effect}. Everything else should look the same. Soft motion blur is normal.

For every pair, look at the right picture closely and answer:
- hand: ${h.hands ? `is a human hand, palm, thumb or finger of the person still there? "clear" when one can plainly be seen, "hint" when something may be one, "none" otherwise. Toes on a foot are not fingers.` : `did a hand turn into something else, lose or gain fingers, or double? "clear", "hint" or "none".`}
- effect: "yes" when the effect is there; "no" when it should be and is not; "not_needed" when ${h.hands ? "no hand is visible in the original frame" : "the background in this frame has nothing that could float"}.
- face: "changed" only when the person on the right is clearly someone else or the face is deformed; otherwise "same".
- cover: "more" when clearly more of the eyes or mouth is hidden on the right than on the left; otherwise "same".
Answer for every pair, in order.`;
const CHECK_SCHEMA = { type: "object", additionalProperties: false, required: ["pairs"], properties: { pairs: { type: "array", items: { type: "object", additionalProperties: false, required: ["hand", "effect", "face", "cover"], properties: {
  hand: { type: "string", enum: ["none", "hint", "clear"] }, effect: { type: "string", enum: ["yes", "no", "not_needed"] }, face: { type: "string", enum: ["same", "changed"] }, cover: { type: "string", enum: ["same", "more"] } } } } } };
/** The frames looked at: spread over the moment, the last ones always (a finger came back only at the end in the R&D). */
export const pairFrames = (frames: number, n: number = HOOK_LIMITS.pairs): number[] => [...new Set([...Array.from({ length: n - 1 }, (_, i) => Math.round((i * (frames - 1)) / (n - 2))), frames - 4])].sort((a, b) => a - b);
async function defaultCheck(deps: HookDeps, c: { before: string; after: string; frames: number; hook: VisualHook; user: string }, dir: string): Promise<Look[]> {
  const at = pairFrames(c.frames), id = randomUUID().slice(0, 8), side = "scale=400:-2,setsar=1,format=yuvj420p";
  await ffmpeg(["-v", "error", "-nostdin", "-y", "-i", c.before, "-i", c.after, "-filter_complex", `[0:v]${side}[a];[1:v]${side}[b];[a][b]hstack,select='${at.map((n) => `eq(n\\,${n})`).join("+")}'[o]`, "-map", "[o]", "-fps_mode", "passthrough", "-q:v", "4", join(dir, `pair${id}-%02d.jpg`)], { timeoutMs: 90_000 });
  const content: any[] = [];
  for (let i = 0; i < at.length; i++) content.push({ type: "text", text: `Pair ${i + 1}` }, img(await readFile(join(dir, `pair${id}-${String(i + 1).padStart(2, "0")}.jpg`))));
  const out = await claudeJson(deps, { model: MODEL(deps.env ?? process.env), max_tokens: 2000, system: CHECK_SYSTEM(c.hook), output_config: { format: { type: "json_schema", schema: CHECK_SCHEMA } }, messages: [{ role: "user", content }] }, "visual_hooks_check", c.user);
  if (!Array.isArray(out?.pairs) || out.pairs.length < at.length) throw new VisualHookError("hook_check_failed", "the look at the result came back short", 502, true);
  return out.pairs;
}
/** What is wrong with a result, or null. Strict on purpose: a person should never pay for a hook with a finger in it. */
export function wrongWith(looks: Look[], k: Pick<KeepResult, "average">): string | null {
  const n = (f: (l: Look) => boolean) => looks.filter(f).length;
  if (k.average < 0.01) return "nothing_changed";
  if (k.average > 0.85) return "all_changed";
  if (n((l) => l.hand === "clear") >= 1 || n((l) => l.hand === "hint") >= 3) return "hand_left";
  if (n((l) => l.effect === "no") >= 2 || !n((l) => l.effect === "yes")) return "effect_missing";
  if (n((l) => l.face === "changed") >= 1) return "face_changed";
  if (n((l) => l.cover === "more") >= 2) return "face_covered";
  return null;
}

// ---------------------------------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------------------------------
type Job = { id: string; user_id: string; lease_token: string; asset_id: string | null; options: any; credits_reserved: number; progress: any; attempts: number; created_at?: string };
export async function runVisualHookJob(sb: SupabaseClient, deps: HookDeps, job: Job): Promise<string> {
  const env = deps.env ?? process.env, log = deps.log ?? ((l: string) => console.log(l)), o = job.options ?? {}, u = job.user_id;
  const renew = async (p: Record<string, any>) => {
    const r = await sb.rpc("studio_renew", { p_job: job.id, p_token: job.lease_token, p_progress: { ...(job.progress ?? {}), ...p } });
    if (r.error) throw r.error;
    if (r.data !== true) throw new VisualHookError("lease_lost", "lease lost");
    job.progress = { ...(job.progress ?? {}), ...p };
  };
  const say = (stage: string, message: string) => renew({ stage, message, stage_at: new Date().toISOString() });
  const gate = <T>(fn: () => Promise<T>) => cutGate(env).run(fn, () => renew({ message: "In the queue" }).then(() => undefined), { order: Date.parse(String(job.created_at ?? "")) || undefined });
  const store: Record<string, any> = { ...(job.progress?.sent ?? {}) };
  const sent: Sent = { get: (k) => store[k] ?? null, keep: async (k, v) => { store[k] = v; await renew({ sent: { ...store } }); } };
  let dir: string | null = null;
  try {
    const h = visualHook(o.hook), at = Number(o.at), frames = Number(o.frames);
    if (!h || !job.asset_id || !(frames >= 48 && frames <= 96) || !(at >= 0)) throw new VisualHookError("hook_unknown", "nothing to make");
    const d = (dir = await mkdtemp(join(tmpdir(), "studio-visual-")));
    await say("reading", "Reading your video");
    // the hands are read before anything is made: no hand in the moment ends here, with nothing charged
    let reading: Reading | null = o.reading ?? null;
    if (h.hands && !reading) { const k = await lookAt(sb, deps, u, job.asset_id, { at, frames }, { read: true }); refuse(h, k, at); reading = k.reading ?? null; }
    const poses = h.hands ? reading?.poses ?? [] : [];
    if (h.hands && !poses.length) throw new VisualHookError("hook_no_hands", "No hand is clearly visible in this moment", 422);
    const { url } = await signed(sb, u, job.asset_id);
    const pre = await gate(() => (deps.prepare ?? prepareHook)(url, at, frames, d));

    let made: string | null = null, why = "", tries = 0, refused = false, share = 0;
    for (let t = 1; t <= HOOK_LIMITS.tries && !made && !refused; t++) {
      tries = t;
      const call = (key: string): Call => ({ job: job.id, user: u, key: `${job.id}:${key}`, sent, dir: d });
      try {
        await say("making", t === 1 ? "Making the hook" : "Making it once more, the first one was not right");
        // new stills on the second try: a finger left in a still comes back in the video
        const images = await Promise.all(poses.map((pose, i) => { const c = { ...call(`still:${i}:${t}`), video: pre.send, pose, prompt: stillPrompt(pose) }; return deps.still ? deps.still(c) : defaultStill(deps, c); }));
        const g = { ...call(`video:${t}`), video: pre.send, images, prompt: h.video(Math.max(1, ...poses.map((p) => p.hands.length)), images.length) };
        const raw = await (deps.generate ? deps.generate(g) : defaultGenerate(deps, g));
        await say("checking", "Checking every part of it");
        const out = join(d, `kept-${t}.mp4`);
        const k = await gate(() => (deps.keep ?? keepOriginal)({ source: pre.piece, result: raw, out, frames, w: pre.w, h: pre.h, nice: process.platform === "linux" ? niceFor() : null })).catch((e: any) => { throw /short video/.test(String(e?.message)) ? new RecastError("recast_bad_output", String(e.message)) : e; });
        // a result with no change, or nothing but change, needs no second opinion
        let bad = k.average < 0.01 || k.average > 0.85 ? wrongWith([], k) : null;
        if (!bad) { const c = { before: pre.piece, after: out, frames, hook: h, user: u }; bad = wrongWith(await (deps.check ? deps.check(c) : defaultCheck(deps, c, d)), k); }
        log(`[visual-hooks] ${h.id} try ${t} of ${job.id}: ${bad ?? "good"} ${JSON.stringify({ share: round3(k.average), max: round3(k.max) })}`);
        if (bad) why = bad; else { made = out; share = k.average; }
      } catch (e: any) {
        if (!(e instanceof RecastError) || OURS.includes(e.code)) throw e; // ours to fix, or a check that could not run: the run is taken up again from what was sent
        why = e.code; refused = e.code === "recast_nsfw";
        log(`[visual-hooks] ${h.id} try ${t} of ${job.id}: ${text(e.message ?? e, 160)}`);
      }
    }
    if (!made) throw new VisualHookError(refused ? "hook_refused" : "hook_failed", `not right after ${tries} ${tries === 1 ? "try" : "tries"}: ${why}`, 502, false);

    await say("joining", "Putting it back into your video");
    const out = join(d, "out.mp4"), still = join(d, "out.jpg"), good = made;
    const seconds = await gate(() => (deps.join ?? joinHook)({ full: pre.full, made: good, at, frames, fps: pre.fps, target: out }));
    const poster = await makePoster(out, still).then(() => true, () => false), base = `${u}/${job.id}/${job.lease_token}/1`, files = sb.storage.from("studio-outputs");
    const up = await files.upload(`${base}.mp4`, await readFile(out), { contentType: "video/mp4", upsert: false });
    if (up.error) throw new VisualHookError("hook_store_failed", String(up.error.message ?? up.error), 502, true);
    const pic = poster && !(await files.upload(`${base}.jpg`, await readFile(still), { contentType: "image/jpeg", upsert: false })).error;
    const outputs = [{ index: 1, key: `${base}.mp4`, poster_key: pic ? `${base}.jpg` : undefined, kind: "video", bytes: (await stat(out)).size, duration: round3(seconds), tool: TOOL, hook: h.id, at, seconds: round3(frames / 24), tries }];
    await renew({ stage: "done", outcome: "done", charged: job.credits_reserved }).catch(() => undefined);
    const done = await sb.rpc("studio_complete", { p_job: job.id, p_token: job.lease_token, p_outputs: outputs, p_credits_charged: job.credits_reserved });
    if (done.error) throw done.error;
    recordEvent({ user_id: u, kind: "feature", name: "visual_hook_done", props: { job: job.id, hook: h.id, tries, share: round3(share), credits: job.credits_reserved } });
    return "done";
  } catch (e: any) {
    const known = e instanceof ClipsError || e instanceof RecastError, code = known ? e.code : "hook_failed";
    if (code === "lease_lost") return code;
    const detail = String(e?.message ?? e);
    log(`[visual-hooks] ${code} ${JSON.stringify({ job: job.id, detail: detail.slice(0, 200) })}`);
    const f = await studioFail(sb, { p_job: job.id, p_token: job.lease_token, p_reason: code, p_retry: known ? e.retry : true, p_detail: detail.slice(0, 4000) });
    if (f.error) log(`[visual-hooks] could not record the failure of ${job.id}: ${f.error.message}`);
    return code;
  } finally { if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}

/** One run at a time by default (STUDIO_VISUAL_HOOKS_PARALLEL, 1 to 4): most of a run is waiting on the engine. */
export function startVisualHooksLoop(sbFn: () => SupabaseClient, deps: HookDeps = {}, intervalMs = 10_000): NodeJS.Timeout | null {
  const env = deps.env ?? process.env;
  if (!visualHooksEnabled(env)) return null;
  const log = deps.log ?? ((l: string) => console.log(l)), worker = `visual-hooks-${randomUUID()}`, max = Math.max(1, Math.min(4, Number(env.STUDIO_VISUAL_HOOKS_PARALLEL) || 1)), active = new Set<string>();
  let claiming = false;
  const tick = async () => {
    if (claiming || active.size >= max) return;
    claiming = true;
    try {
      const sb = sbFn();
      if (!(await (deps.room ?? roomForAnother)(env)).ok) return;
      const r = await claimJob(sb, TOOL, worker);
      if (r.error) throw r.error;
      const job = r.data as Job | null;
      if (!job?.id) return;
      active.add(job.id);
      const keep = setInterval(() => { sb.rpc("studio_renew", { p_job: job.id, p_token: job.lease_token, p_progress: job.progress ?? {} }).then(() => undefined, () => undefined); }, 4 * 60_000);
      withCostRun({ job_id: job.id, user_id: job.user_id ?? null, tool: TOOL }, () => runVisualHookJob(sb, { ...deps, log }, job)).then((s) => log(`[visual-hooks] ${s} ${job.id}`)).catch((e) => log(`[visual-hooks] crashed ${job.id} ${e?.message ?? e}`)).finally(() => { clearInterval(keep); active.delete(job.id); });
    } catch (e: any) { log(`[visual-hooks] claim failed ${String(e?.message ?? e).slice(0, 200)}`); }
    finally { claiming = false; }
  };
  const t = setInterval(tick, intervalMs);
  setTimeout(tick, 31_000);
  return t;
}

// ---------------------------------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------------------------------
export function registerVisualHooks(app: Express, h: Pick<LibraryHelpers, "sbFn" | "env" | "requireUser" | "fail" | "log" | "plans"> & { isOwner: (req: any, sb: SupabaseClient) => Promise<boolean> }, deps: HookDeps = {}): void {
  const allowed = async (req: any, sb: SupabaseClient) => { const owner = await h.isOwner(req, sb); if (!visualHooksEnabled(h.env) || (!visualHooksOpen(h.env) && !owner)) throw new VisualHookError("hooks_off", "Hooks are not open yet", 403); return owner; };
  // The hooks, the limits and the price of each.
  app.get("/api/studio/visual-hooks/config", async (req, res) => {
    const u = h.requireUser(req, res); if (!u) return;
    try {
      await allowed(req, h.sbFn());
      res.json({ hooks: VISUAL_HOOKS.filter((x) => x.ready).map((x) => ({ id: x.id, title: x.title, line: x.line, needs_hands: x.hands, credits: hookCredits(x, h.plans) })), limits: { min_seconds: HOOK_LIMITS.min_seconds, max_seconds: HOOK_LIMITS.max_seconds, video_max: HOOK_LIMITS.video_max } });
    } catch (e) { h.fail(res, e); }
  });
  // Is this moment good for this hook? Said before anything is charged; kept, so the price and the run do not look again.
  app.post("/api/studio/visual-hooks/check", async (req, res) => {
    const u = h.requireUser(req, res); if (!u) return;
    try {
      const sb = h.sbFn(), owner = await allowed(req, sb), assetId = String(req.body?.asset_id ?? ""), hook = visualHook(req.body?.hook);
      if (!hook?.ready) throw new VisualHookError("hook_unknown", "Pick a hook from the list", 404);
      if (!/^[0-9a-f-]{36}$/i.test(assetId)) throw new VisualHookError("video_not_found", "Pick a video", 404);
      const c = await sb.from("studio_customers").select("status,owner_pass").eq("user_id", u).maybeSingle();
      if (!(owner || (c.data && (["active", "trialing"].includes(c.data.status) || c.data.owner_pass)))) throw new VisualHookError("subscription_required", "Hooks come with a plan", 409);
      const n = await sb.from("studio_events").select("id", { count: "exact", head: true }).eq("user_id", u).eq("name", "visual_hook_check").gte("created_at", new Date(Date.now() - 86400_000).toISOString());
      if ((n.count ?? 0) >= HOOK_LIMITS.checks_per_day) throw new VisualHookError("hooks_rate_limited", "That is a lot of moments for one day; try again tomorrow", 429);
      const { asset } = await signed(sb, u, assetId), seconds = Number(asset.probe?.duration) || 0;
      if (!(seconds > 0)) throw new VisualHookError("asset_not_inspected", "The video is still being checked", 409);
      if (seconds > HOOK_LIMITS.video_max) throw new VisualHookError("hook_video_too_long", `Hooks take videos up to ${HOOK_LIMITS.video_max} seconds; trim this one or make a clip from it first`);
      const m = cleanMoment(req.body, seconds), k = await lookAt(sb, { ...deps, env: h.env, log: h.log }, u, assetId, m, { read: hook.hands });
      recordEvent({ user_id: u, kind: "feature", name: "visual_hook_check", props: { asset: assetId, hook: hook.id, cuts: k.cuts.length, hands: k.reading?.hands ?? null } });
      let problem: { code: string; message: string } | null = null;
      try { refuse(hook, k, m.at); } catch (e: any) { problem = { code: e.code, message: e.message }; }
      res.json({ ok: !problem, problem, at: m.at, seconds: round3(m.frames / 24), hands: hook.hands ? k.reading?.hands ?? null : null,
        note: !problem && hook.hands && k.reading?.over_mouth ? "A hand covers your mouth here, so the lips may look a little off. A moment with a clear mouth works best." : null, credits: hookCredits(hook, h.plans) });
    } catch (e) { h.fail(res, e); }
  });
}
