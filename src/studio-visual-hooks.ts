// Visual hooks: one short moment of a person's own clip gets an impossible effect while they keep talking as if nothing
// happened (their hands are feet; gravity is off in the room behind them), and the video carries on around it.
//
// The recipe (R&D Jan 1 2027, ugc-lab/footify; the owner turned down Seedance with the person's pixels pasted back over it):
//   who gets it: the joke decides (visual-hooks-cast.ts), and the person can change it
//   -> the moment, normal colours, exactly 97 frames at 24 a second (a shorter one plays forward, then back)
//   -> feet only: up to four stills covering every main hand position, each re-drawn with the feet in place (Seedream 5.5 edit)
//   -> Happy Wan video edit, guided by those stills: the whole picture in one piece, nothing glued on
//   -> a look at it, frame beside frame -> once more if it is not right; still not right means a failure with nothing charged
//   -> back into the full video, whose own sound is never touched.
// (studio-hooks.ts is something else: written and generated opening hooks.)
import { between, snapSteps } from "./visual-hooks-snap.js";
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
import { creditsForCost, creditValueFloor, MARGIN_TARGET, type PlanLike } from "./studio-pricing.js";
import { billedUsdOf, makePoster, RecastError } from "./studio-recast.js";
import { wordsFor } from "./studio-caption-video.js";
import { castStills, place, readCast, type Cast, type CastStill, type Person, type Word } from "./visual-hooks-cast.js";

export class VisualHookError extends ClipsError {}
type Env = Record<string, string | undefined>;
const TOOL = "visual_hook";

// ---------------------------------------------------------------------------------------------------
// Switches, limits, the list of hooks, price
// ---------------------------------------------------------------------------------------------------
/** STUDIO_VISUAL_HOOKS_ENABLED switches it on for the owner; STUDIO_VISUAL_HOOKS_OPEN opens it to everyone. Both off by default. */
export const visualHooksEnabled = (env: Env = process.env) => env.STUDIO_VISUAL_HOOKS_ENABLED === "true" && !!env.HIGGSFIELD_API_KEY && !!env.ANTHROPIC_API_KEY && !!env.FAL_KEY;
export const visualHooksOpen = (env: Env = process.env) => visualHooksEnabled(env) && env.STUDIO_VISUAL_HOOKS_OPEN === "true";

export const HOOK_LIMITS = { min_seconds: 2, max_seconds: 4, video_max: 60, tries: 2, checks_per_day: 60, fps: 24, frames: 97, pairs: 10, stills: 8, poses: 4 } as const;
export const EDIT_ENDPOINT = "alibaba/happy-wan/video-edit", STILL_ENDPOINT = "bytedance/seedream/v5.5/edit";

export type VisualHook = { id: string; title: string; line: string; ready: boolean; /** needs a hand in the picture, and stills drawn from it */ hands: boolean;
  /** what the look at the result asks for */ effect: string; video: (r: Scene, stills: number) => string };
/** Who is in the moment: the people who get it, as one points at them in the picture, and whether anyone else is there. */
export type Scene = { hands: number; targets: string[]; others: boolean; /** what is seen on people's real feet, such as "white socks"; empty when none are in the picture */ worn?: string };
const keepWorn = (s: Scene) => (s.worn ? `the ${s.worn} on the floor exactly as worn in every frame, ` : "");
const several = (s: Scene) => s.targets.length > 1 || s.others;
const named = (t: string[]) => t.map((x) => `the person ${x}`).join(t.length > 2 ? "; " : " and ");
const KEEP_OTHERS = "Nobody else changes: every other person keeps their own ordinary human hands, exactly as in the source.";

// socks and shoes are named only when they are seen: with "socks and shoes on the floor" among the things to keep, a shoe
// appeared in the room; with nothing said, a white sock became a bare foot (Jan 1 2027)
// a hand in front of a plain hoodie hides cloth; the picture engine filled the gap with words that were never there (Jan 1 2027)
const BEHIND = "Where a hand covered clothes, the same cloth simply goes on: no letters, words, logos or prints that cannot be seen in the original.";
const feetVideo = (s: Scene, stills: number): string => {
  const two = s.hands > 1 || s.targets.length > 1, refs = stills > 1 ? "reference images" : "reference image";
  const whose = several(s) ? `${two ? "every hand" : "the hand"} of ${named(s.targets)}` : `${two ? "both hands" : "the hand"} of the person in the video`;
  return `Replace ${whose} with the real adult bare ${two ? "feet" : "foot"} shown in the ${refs}, in every frame from first to last, also hands that hang down, hold something or come into view later. `
    + (s.others ? `${KEEP_OTHERS} No palm, finger or thumb remains on the replaced hands. ` : "No palm, finger or thumb remains anywhere. ")
    + "Out of each sleeve or bare forearm comes a slim bare ankle, then heel, arch and five short toes pointing where the fingertips pointed, one unbroken limb. "
    + "Each foot moves exactly as the hand it replaces moves in that frame: same place, tilt, path, speed and motion blur, and is as long as that hand. "
    + "The feet turn as the hands turn: open palm to the camera = sole to the camera, edge of the hand = side of the foot, back of the hand = top of the foot, palms together = soles together. Anything held is held between the toes. "
    + `Natural skin, the person's own skin tone, same light. Keep everything else exactly as in the video: every face, lips, eyes, hair, clothes and lettering, sleeves, microphones, legs, ${keepWorn(s)}every object, the empty floor, room, camera, colours and timing. ${BEHIND} Nothing new appears in the room.`;
};
// the words that worked on the test clip, with its own plant, lamp and curly hair said in general (the general wording has not been run yet)
const gravityVideo = () => "Invisible, photoreal visual effect on this phone video. While the person talks completely normally, as if nothing is happening, gravity is switched off in the room behind them: the plants, lamps and small everyday objects that are really there slowly lift off and float and turn in the air behind the person, and the person's hair gently floats upward as if underwater. Everything that floats is real and solid, lit by the same light as the room, slightly out of focus with the background, with soft natural movement. Nothing passes in front of the face or the hands. Keep everything else exactly as in the source: the same face, lips, eyes, hands, gestures, clothes and lettering, microphone, walls, ceiling, camera, colours and timing.";
const clawVideo = (_s: Scene) => "Replace both hands of the person in the video with the real red lobster claws shown in the reference images, in every frame from first to last where a hand is visible. Keep everything else exactly as in the video.";

/** Add a hook here; `ready: false` keeps it out of the page and refuses it. */
export const VISUAL_HOOKS: VisualHook[] = [
  { id: "feet", title: "Hands become feet", line: "You keep talking. Your hands are feet.", ready: true, hands: true, effect: "every hand of the person is replaced by a real bare foot", video: feetVideo },
  // proven on Seedance only; not run on Happy Wan yet
  { id: "gravity", title: "Zero gravity", line: "You keep talking. The room behind you floats away.", ready: false, hands: false, effect: "objects behind the person float in the air (and their hair may float upward); the hands stay normal hands", video: gravityVideo },
  // claws came out too big without stills and grew on the sleeves with them (R&D, Jan 1 2027)
  { id: "lobster", title: "Lobster claws", line: "You keep talking. Your hands are claws.", ready: false, hands: true, effect: "every hand of the person is replaced by a red lobster claw", video: clawVideo },
];
export const visualHook = (id: unknown) => VISUAL_HOOKS.find((h) => h.id === id) ?? null;

// read when asked, not at load: studio-fal and the routes import each other in a ring
/** What grows with the length of a run. Up to four seconds everything is as it was proven; the engine takes 45 seconds in
 *  one piece (docs.higgsfield.ai, Jan 2 2027), and counts frames in eights plus one. */
export const sendFrames = (frames: number) => Math.max(HOOK_LIMITS.frames, Math.ceil((frames - 1) / 8) * 8 + 1);
/** Longer than one four-second hook: looked at in jumps, checked closely, mended in parts, cuts inside are fine, priced by its started seconds. */
export const isLong = (frames: number) => frames > 96;
export const stillsFor = (frames: number) => (frames <= 96 ? HOOK_LIMITS.stills : Math.min(24, Math.max(HOOK_LIMITS.stills, Math.round(frames / 24 * 1.25))));
export const posesFor = (frames: number) => (frames <= 96 ? HOOK_LIMITS.poses : Math.min(10, Math.max(HOOK_LIMITS.poses, Math.ceil(frames / 48))));
const stillUsd = () => SEEDREAM_55_USD["1k"];
/** Happy Wan at 720p: $0.10 a second of what goes in plus what comes out (docs.higgsfield.ai, Jan 1 2027); whole seconds to be safe. */
export const HAPPY_WAN_RATES = { "720p": 0.1, "1080p": 0.2 } as const;
/** A hook starts and ends in a plain cut (owner, Jan 2 2027). STUDIO_VISUAL_HOOKS_SNAP=on brings the snap of visual-hooks-snap.ts back, to work on it. */
export const hookSnap = (env: Env = process.env) => env.STUDIO_VISUAL_HOOKS_SNAP === "on";
/** STUDIO_VISUAL_HOOKS_RESOLUTION=1080p makes them sharper at twice the cost; the price follows it. */
export const hookResolution = (env: Env = process.env): keyof typeof HAPPY_WAN_RATES => (env.STUDIO_VISUAL_HOOKS_RESOLUTION === "1080p" ? "1080p" : "720p");
export const videoUsd = (env: Env = process.env, frames: number = HOOK_LIMITS.frames) => 2 * Math.ceil(frames / HOOK_LIMITS.fps - 1e-6) * HAPPY_WAN_RATES[hookResolution(env)];
/** Our cost of one hook: a try, half of another (the share that is made twice, and the ones that fail uncharged), and the readings. */
export const hookCostUsd = (h: VisualHook, frames: number = HOOK_LIMITS.frames, env: Env = process.env) => { const made = Math.max(HOOK_LIMITS.frames, frames); return Math.round(((videoUsd(env, made) + (h.hands ? posesFor(frames <= HOOK_LIMITS.frames ? 96 : frames) * stillUsd() : 0)) * 1.5 + 0.2 + (made - HOOK_LIMITS.frames) / 24 * 0.015) * 10000) / 10000; };
export const hookCredits = (h: VisualHook, plans: PlanLike[], frames: number = HOOK_LIMITS.frames) => creditsForCost(hookCostUsd(h, frames), creditValueFloor(plans), MARGIN_TARGET);

/** A whole video is priced by its started seconds, so the page can show the price before anything is looked at. */
const billed = (frames: number) => Math.ceil(frames / 24) * 24;
/** What a run is priced by: one price up to four seconds, then every started second. */
const pricedBy = (frames: number, whole = false) => (whole || isLong(frames) ? billed(frames) : undefined);

const text = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** The most the engine takes in one piece: 45 seconds, and a frame count of eights plus one. */
export const PIECE_MAX = 1072;
/** The whole video as one moment: every frame of it, the last part-frame too, so no hand flashes back at the end. */
export function wholeMoment(seconds: number): { at: number; frames: number } {
  if (!(seconds >= HOOK_LIMITS.min_seconds - 0.05)) throw new VisualHookError("hook_too_short", `The video needs to be at least ${HOOK_LIMITS.min_seconds} seconds`);
  return { at: 0, frames: Math.max(48, Math.min(HOOK_LIMITS.video_max * 24, Math.ceil(seconds * 24 - 0.01))) };
}
/** One piece, or two when it is longer than the engine takes: split where the camera cuts, or where the least moves. */
export function piecesOf(frames: number, split?: number | null): Array<[number, number]> {
  if (frames <= PIECE_MAX) return [[0, frames]];
  const low = frames - PIECE_MAX, at = Math.round(Number(split) || frames / 2), s = Math.min(PIECE_MAX, Math.max(low, at));
  return [[0, s], [s, frames - s]];
}
/** Where to split, of the frame-to-frame differences: a cut nearest the middle, else the stillest eight frames. */
export function splitAt(frames: number, diffs: number[], cuts: number[]): number | null {
  if (frames <= PIECE_MAX) return null;
  const low = Math.max(frames - PIECE_MAX, 96), high = Math.min(PIECE_MAX, frames - 96), mid = frames / 2;
  const cut = cuts.map((c) => Math.round(c * 24)).filter((f) => f >= low && f <= high).sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid))[0]; if (cut) return cut;
  let best = Math.round(mid), least = Infinity;
  for (let f = low; f <= high; f++) { let m = 0; for (let k = f - 4; k < f + 4; k++) m += diffs[k] ?? 50; if (m < least) { least = m; best = f; } }
  return best;
}
/** What was asked for: a moment, or the whole video. */
export const momentOf = (o: any, seconds: number) => (o?.whole === true ? wholeMoment(seconds) : cleanMoment(o, seconds));
/** The moment in whole frames: starts on a thirtieth, lasts a multiple of four frames at 24 (so it is whole at 30 too), from two
 *  seconds to all of the video (owner, Jan 1 2027: "drag it to exactly where they want to start and end"). One that ends within
 *  a fifth of a second of the video's end runs to the end, or the hands would flash back for its last few frames. */
export function cleanMoment(o: any, seconds: number): { at: number; frames: number } {
  const at = Math.round(Number(o?.at) * 30) / 30, want = Number(o?.seconds), short = want <= HOOK_LIMITS.max_seconds + 0.05;
  if (!Number.isFinite(at) || at < 0) throw new VisualHookError("hook_bad_moment", "Pick where the hook starts");
  if (!(want >= HOOK_LIMITS.min_seconds - 0.05)) throw new VisualHookError("hook_too_short", `The moment needs to be at least ${HOOK_LIMITS.min_seconds} seconds`);
  if (at + want > seconds + 0.1) throw new VisualHookError("hook_bad_moment", "The moment runs past the end of the video");
  let frames = Math.max(48, Math.round((want * 24) / 4) * 4); if (short) frames = Math.min(96, frames);
  if (at + frames / 24 > seconds - 0.2) {
    if (!short) return { at: round3(at), frames: Math.max(97, Math.min(HOOK_LIMITS.video_max * 24, Math.ceil((seconds - at) * 24 - 0.01))) };
    const from = Math.floor((seconds - frames / 24) * 30 + 1e-6) / 30;
    if (from < 0) { if (from < -0.05) throw new VisualHookError("hook_too_short", `The video needs to be at least ${HOOK_LIMITS.min_seconds} seconds`); return { at: 0, frames }; }
    return { at: round3(from), frames };
  }
  return { at: round3(at), frames };
}

// ---------------------------------------------------------------------------------------------------
// Looking at the moment before anything is charged: a cut inside it, its colours, the hands in it
// ---------------------------------------------------------------------------------------------------
export type Hand = { who: string; side: "left" | "right" | "middle"; view: "palm" | "back" | "edge" | "closed" };
export type Pose = { frame: number; hands: Hand[]; cuff: string };
export type Inspect = { cuts: number[]; /** a jump that may be a cut */ maybe?: number[]; hdr: "hlg" | "pq" | null; fps: number; /** the frames there really are, when the picture ends before the sound */ real?: number };
export type Reading = Scene & { poses: Pose[]; over_mouth: boolean };
/** one reading for each choice of people */
type Kept = Inspect & { v: 2; readings: Record<string, Reading> };
export type Chosen = { get: Person[]; rest: Person[] };
const whoKey = (c: Chosen) => c.get.map((p) => p.id).sort().join("+");

/** Camera cuts in a run of small pictures (average difference from the one before). Real cuts to another picture measured
 *  25 to 106 against a normal 1 to 8. A lone lower jump may be a jump cut (10 to 18 in the reference clip) or just fast
 *  hands (20 on the owner's hoodie clip, wrongly refused on Jan 1 2027): that one is only mentioned. A cut is one jump;
 *  hands swinging past the camera are several in a row (22, 25, 28, 23, 21 on the same clip),
 *  which at the very edge of the moment cannot be told from a cut. Seconds from the start. */
export function cutsIn(diffs: number[], fps: number = HOOK_LIMITS.fps): { cuts: number[]; maybe: number[] } {
  const mid = [...diffs].sort((a, b) => a - b)[diffs.length >> 1] ?? 0, cuts: number[] = [], maybe: number[] = [];
  diffs.forEach((d, i) => { const beside = Math.max(diffs[i - 1] ?? 0, diffs[i + 1] ?? 0); if (d > 45 || (d > 24 && d > 2 * beside && i > 0 && i < diffs.length - 1)) cuts.push(round3((i + 1) / fps)); else if (d > 10 && d > 3 * mid && d > 2.5 * beside) maybe.push(round3((i + 1) / fps)); });
  return { cuts, maybe };
}
const NET = (u: string) => (/^https?:/.test(u) ? ["-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5", "-rw_timeout", "30000000"] : []);
async function colours(url: string): Promise<{ hdr: Inspect["hdr"]; fps: number; w: number; h: number; space: string; seconds: number }> {
  const r = await promisify(execFile)("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,avg_frame_rate,color_transfer,color_space,duration", "-of", "json", url], { timeout: 30_000 });
  const v = JSON.parse(r.stdout).streams?.[0] ?? {}, [a, b] = String(v.avg_frame_rate ?? "30/1").split("/").map(Number);
  return { hdr: v.color_transfer === "arib-std-b67" ? "hlg" : v.color_transfer === "smpte2084" ? "pq" : null, fps: b ? a / b : 30, w: Number(v.width) || 0, h: Number(v.height) || 0, space: String(v.color_space ?? ""), seconds: Number(v.duration) || 0 };
}
/** A whole video, or a long part of it, is looked at by jumping to its stills: reading every frame of a minute of 4K would keep somebody waiting. */
async function inspectLong(url: string, at: number, frames: number, dir: string): Promise<{ found: Inspect; stills: Array<{ frame: number; jpeg: Buffer }> }> {
  const c = await colours(url), id = randomUUID().slice(0, 8), left = c.seconds - at, real = c.seconds > 2 && left * 24 < frames - 2 ? Math.max(48, Math.ceil(left * 24 - 0.01)) : frames, count = stillsFor(real), step = Math.floor((real - 3) / (count - 1)), got: Array<{ frame: number; jpeg: Buffer }> = [];
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < count) {
      const i = next++, f = join(dir, `${id}-${i}.jpg`);
      try { await ffmpeg(["-v", "error", "-nostdin", "-y", "-threads", "1", ...NET(url), "-ss", (at + (i * step) / 24 + 0.01).toFixed(3), "-i", url, "-an", "-frames:v", "1", "-vf", "scale=384:-2,format=yuvj420p", "-q:v", "5", f], { timeoutMs: 45_000 }); got.push({ frame: i * step, jpeg: await readFile(f) }); } catch { /* one still less */ }
    }
  }));
  if (got.length < Math.max(4, count / 2)) throw new VisualHookError("source_missing", "The video could not be read", 502, true);
  return { found: { cuts: [], ...(real < frames ? { real } : {}), hdr: c.hdr, fps: Math.round(c.fps * 100) / 100 }, stills: got.sort((a, b) => a.frame - b.frame) };
}
/** How much each frame differs from the one before it, on a small picture. */
async function diffsOf(file: string, dir: string): Promise<number[]> {
  const raw = join(dir, `${randomUUID().slice(0, 8)}.raw`), size = 72 * 64 * 3, out: number[] = [];
  await ffmpeg(["-v", "error", "-nostdin", "-y", "-threads", "2", "-i", file, "-an", "-vf", "scale=72:64:flags=area,format=rgb24", "-fps_mode", "passthrough", "-f", "rawvideo", raw], { timeoutMs: 5 * 60_000 });
  const b = await readFile(raw); await rm(raw, { force: true });
  for (let f = 1; f < Math.floor(b.length / size); f++) { let s = 0; for (let i = 0, p = f * size; i < size; i++, p++) s += Math.abs(b[p] - b[p - size]); out.push(s / size); if (f % 200 === 0) await new Promise((done) => setImmediate(done)); }
  return out;
}
/** Reads only the moment from the file: its colours, its cuts, and a few stills of it. */
export async function inspectMoment(url: string, at: number, frames: number, dir: string): Promise<{ found: Inspect; stills: Array<{ frame: number; jpeg: Buffer }> }> {
  if (isLong(frames)) return inspectLong(url, at, frames, dir);
  const c = await colours(url), id = randomUUID().slice(0, 8), raw = join(dir, `${id}.raw`), count = stillsFor(frames), step = Math.floor((frames - 1) / (count - 1)), W = 72, H = 64, size = W * H * 3;
  await ffmpeg(["-v", "error", "-nostdin", "-y", "-threads", "2", ...NET(url), "-ss", at.toFixed(3), "-i", url, "-an", "-filter_complex",
    `[0:v]fps=24,trim=end_frame=${frames},split[a][b];[a]scale=${W}:${H}:flags=area,format=rgb24[c];[b]select='not(mod(n\\,${step}))',scale=384:-2,format=yuvj420p[j]`,
    "-map", "[c]", "-f", "rawvideo", raw, "-map", "[j]", "-fps_mode", "passthrough", "-q:v", "5", join(dir, `${id}-%02d.jpg`)], { timeoutMs: 90_000 });
  const b = await readFile(raw), n = Math.floor(b.length / size), diffs: number[] = [];
  if (n < frames - 2) throw new VisualHookError("source_missing", "That part of the video could not be read", 502, true);
  for (let f = 1; f < n; f++) { let s = 0; for (let i = 0, p = f * size; i < size; i++, p++) s += Math.abs(b[p] - b[p - size]); diffs.push(s / size); }
  const stills: Array<{ frame: number; jpeg: Buffer }> = [];
  for (let i = 0; i < count; i++) { try { stills.push({ frame: i * step, jpeg: await readFile(join(dir, `${id}-${String(i + 1).padStart(2, "0")}.jpg`)) }); } catch { break; } }
  return { found: { ...cutsIn(diffs), hdr: c.hdr, fps: Math.round(c.fps * 100) / 100 }, stills };
}

const img = (b: Buffer) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: b.toString("base64") } });
const MODEL = (env: Env) => env.STUDIO_VISUAL_HOOKS_MODEL || "claude-sonnet-5-6";
const READ_SYSTEM = (poses: number) => `You look at numbered stills, in order, from a few seconds of a phone video. The hands of the people named as CHOSEN will be replaced by a visual effect; everyone else keeps their hands. You report the hands of the chosen people only.

- targets: each chosen person who is in these stills: id, and place = how to point at them in these stills without doubt, as words that follow "the person", such as "on the right in the grey T-shirt". Leave out a chosen person who is not in these stills.
- worn: what the people in these stills wear on their feet, in two to five words with its colour, such as "white socks" or "black trainers", when it can be seen in any still, also for a moment at the edge; "bare feet" when they are bare; empty when no feet are in the picture.
- others: true when anyone who is not chosen is visible in these stills, hands or not.
- hands: the most hands of the chosen people clearly visible in any one still, 0 when there are none.
- over_mouth: true when a hand covers the mouth in two stills or more.
- poses: up to ${poses === 4 ? "four" : poses} stills, in order, that together cover every main position the hands take in this moment: pressed or touching together, open to the camera, seen from the edge, held high, held low, wide apart. The effect copies these poses, and a position with no still makes it fail, so never leave one out; but do not give two stills with nearly the same pose. Prefer stills where the hands are sharp, whole inside the picture, and where as many hands as possible are visible. One pose only if the hands never change; none if no hand is visible.
  For each pose: still (its number), hands (each visible hand of a chosen person: who = their id; side = which of that person's two hands it is as seen in the PICTURE, left, right, or middle when only one shows or they touch; view = what the camera sees of it: palm, back, edge, or closed for a fist or pointing and counting fingers), and cuff = what the forearm comes out of, in two to five words with its colour, such as "grey hoodie cuff" or "bare forearm".`;
const READ_SCHEMA = { type: "object", additionalProperties: false, required: ["targets", "worn", "others", "hands", "over_mouth", "poses"], properties: { targets: { type: "array", items: { type: "object", additionalProperties: false, required: ["id", "place"], properties: { id: { type: "string" }, place: { type: "string" } } } }, worn: { type: "string" }, others: { type: "boolean" }, hands: { type: "integer" }, over_mouth: { type: "boolean" }, poses: { type: "array", items: { type: "object", additionalProperties: false, required: ["still", "hands", "cuff"],
  properties: { still: { type: "integer" }, cuff: { type: "string" }, hands: { type: "array", items: { type: "object", additionalProperties: false, required: ["who", "side", "view"], properties: { who: { type: "string" }, side: { type: "string", enum: ["left", "right", "middle"] }, view: { type: "string", enum: ["palm", "back", "edge", "closed"] } } } } } } } } };
/** Claude's reading made safe: known words only, stills that exist, four different ones at most, in the order of the video. */
export function cleanReading(raw: any, frames: number[], c: Chosen, most: number = HOOK_LIMITS.poses): Reading {
  const poses: Pose[] = [], ids = c.get.map((p) => p.id), max = Math.min(8, ids.length * 2);
  for (const p of Array.isArray(raw?.poses) ? raw.poses : []) {
    const frame = frames[Number(p?.still) - 1], hands: Hand[] = [];
    for (const h of Array.isArray(p?.hands) ? p.hands : []) {
      const who = ids.length === 1 ? ids[0] : String(h?.who);
      if (ids.includes(who) && ["left", "right", "middle"].includes(h?.side) && ["palm", "back", "edge", "closed"].includes(h?.view) && hands.filter((x) => x.who === who).length < 2) hands.push({ who, side: h.side, view: h.view });
    }
    if (frame == null || !hands.length || poses.some((q) => q.frame === frame)) continue;
    poses.push({ frame, hands, cuff: text(String(p?.cuff ?? "").replace(/[^\p{L}\p{N} ,'-]/gu, ""), 40) || "sleeve" });
  }
  poses.splice(most); poses.sort((a, b) => a.frame - b.frame);
  const seen = Math.max(0, ...poses.map((p) => p.hands.length)), there = c.get.filter((p) => poses.some((q) => q.hands.some((h) => h.who === p.id)));
  const where = (p: Person) => place((Array.isArray(raw?.targets) ? raw.targets : []).find((t: any) => t?.id === p.id)?.place).replace(/^the person /i, "") || p.where;
  return { hands: poses.length ? Math.max(seen, Math.min(max, Math.max(1, Math.round(Number(raw?.hands)) || 1))) : 0, poses, over_mouth: raw?.over_mouth === true,
    targets: there.map(where), others: raw?.others === true || there.length < ids.length, worn: text(String(raw?.worn ?? "").replace(/[^\p{L}\p{N} ,'-]/gu, ""), 40).toLowerCase() };
}
async function readHands(deps: HookDeps, stills: Array<{ frame: number; jpeg: Buffer }>, user: string, c: Chosen, max: number = HOOK_LIMITS.poses): Promise<Reading> {
  const line = (p: Person) => `${p.id}: ${p.where}`, content: any[] = [{ type: "text", text: `CHOSEN:\n${c.get.map(line).join("\n")}\n${c.rest.length ? `NOT CHOSEN:\n${c.rest.map(line).join("\n")}` : "Nobody else is in the video."}` }, ...stills.flatMap((s, i) => [{ type: "text", text: `Still ${i + 1}` }, img(s.jpeg)] as any[])];
  const out = await claudeJson(deps, { model: MODEL(deps.env ?? process.env), max_tokens: 6000, system: READ_SYSTEM(max), output_config: { format: { type: "json_schema", schema: READ_SCHEMA } }, messages: [{ role: "user", content }] }, "visual_hooks_read", user);
  return cleanReading(out, stills.map((s) => s.frame), c, max);
}

const VIEW: Record<Hand["view"], string> = {
  palm: "shows its palm, so that foot shows its sole to the camera: heel at the bottom near the cuff, arch, ball of the foot, five short round toes on top, sole slightly pinker",
  edge: "shows its edge, so that foot is seen from the side with its arch and ankle bone",
  back: "shows its back, so that foot is seen from the top, toenails visible",
  closed: "is closed or pointing, so that foot is seen from the side and slightly from the top, tilted the same way, toenails visible, and no finger remains",
};
/** The words for one still: the R&D's winning prompt with this pose's hands filled in; with more people in the picture, whose they are. */
export function stillPrompt(p: Pose, s: Scene, place: (id: string) => string): string {
  const n = p.hands.length, two = n > 1, feet = two ? "feet" : "foot", cuff = p.cuff.toLowerCase(), many = several(s);
  const ids = [...new Set(p.hands.map((h) => h.who))], whose = named(ids.map(place));
  const each = p.hands.map((h) => `The ${many ? `${h.side === "middle" ? "" : `${h.side} `}hand of the person ${place(h.who)}` : `hand ${h.side === "middle" ? "in the middle" : `on the ${h.side}`} of the picture`} ${VIEW[h.view]}.`).join(" ");
  const what = many ? `${two ? "every visible hand" : "the visible hand"} of ${whose} with ${two ? "real adult bare feet" : "one real adult bare foot"}` : two ? "both hands with real adult bare feet" : "the visible hand with one real adult bare foot";
  return `Edit this photo. Replace ${what}, as if ${ids.length > 1 ? "these people were" : "this person was"} born that way, and change nothing else. ${s.others ? `${KEEP_OTHERS} ` : ""}Remove ${two ? "the replaced hands" : "that hand"} and every finger of ${two ? "them" : "it"} completely. `
    + `Out of ${two ? "each" : "the"} ${cuff} the forearm continues as a slim ankle with an ankle bone, then heel, arch and five short toes pointing where the fingertips pointed. ${each} `
    + `${two ? "Each foot is the same size as the hand it replaces, in the same place, and covers" : "The foot is the same size as the hand it replaces, in the same place, and covers"} no more of the face than the hand did: the toes end no higher than the fingertips did. ${many ? `Exactly ${n} ${n > 1 ? "hands become feet" : "hand becomes a foot"}; anything it holds stays, held between the toes` : `Exactly ${two ? "two feet and no hands" : "one foot in the picture and no hand or fingers"}`}. `
    + `Same skin tone as the face, same light as the room, slight motion blur, real phone video look. Keep every face, hair, clothes and lettering, sleeves, legs, ${keepWorn(s)}every object, the floor, background, framing and colours identical; only the ${feet} in place of the ${two ? "hands" : "hand"} ${two ? "are" : "is"} new, and nothing else is added to the picture. ${BEHIND}`;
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
const keep = async (sb: SupabaseClient, deps: HookDeps, key: string, v: unknown) => {
  // plain text: the bucket refuses JSON (see Stunts)
  const put = await sb.storage.from("studio-outputs").upload(key, Buffer.from(JSON.stringify(v)), { contentType: "text/plain", upsert: true }).then((r: any) => r?.error, (e: any) => e);
  if (put) deps.log?.(`[visual-hooks] not kept ${key}: ${text(put?.message ?? put, 120)}`);
};
const kept = async (sb: SupabaseClient, key: string): Promise<any> => { const k = await sb.storage.from("studio-outputs").download(key).catch(() => null as any); if (!k?.data || k.error) return null; try { return JSON.parse(await k.data.text()); } catch { return null; } };
const castKey = (u: string, assetId: string) => `${u}/visual-hooks/${assetId}-cast.json`;
export const keptCast = async (sb: SupabaseClient, u: string, assetId: string): Promise<Cast | null> => { const c = await kept(sb, castKey(u, assetId)); return c?.v === 1 && Array.isArray(c.people) && Array.isArray(c.who) ? c : null; };
/** Who is in the video and who the joke gives the hook to: kept, or read now. Without the words (they could not be heard) it is never sure, and not kept. */
export async function castFor(sb: SupabaseClient, deps: HookDeps, u: string, assetId: string, o: { /** the page shows their pictures: a reading from before those were kept is made again */ faces?: boolean } = {}): Promise<Cast> {
  const had = await keptCast(sb, u, assetId); if (had && !(o.faces && had.people.length > 1 && !had.people.some((p) => p.face || p.name))) return had;
  const dir = await mkdtemp(join(tmpdir(), "studio-visual-cast-"));
  try {
    const { url, asset } = await signed(sb, u, assetId), seconds = Number(asset.probe?.duration) || 0;
    let heard = true;
    const [stills, words] = await Promise.all([(deps.castStills ?? castStills)(url, seconds, dir, NET(url)),
      (deps.words ?? (async () => (await wordsFor(sb, deps, u, assetId)).words.map(([t, start]) => ({ text: t, start }))))(u, assetId).catch((e: any) => { heard = false; deps.log?.(`[visual-hooks] no words for ${assetId}: ${text(e?.message ?? e, 120)}`); return [] as Word[]; })]);
    const c = await (deps.cast ?? ((s: CastStill[], w: Word[]) => readCast(deps, s, w, u)))(stills, words);
    if (!heard && c.people.length > 1) c.sure = false;
    if (heard) await keep(sb, deps, castKey(u, assetId), c);
    return c;
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}
/** The people a hook is made for: the person's own choice, or the joke's. */
export function choose(c: Cast, who?: unknown): Chosen {
  const asked = Array.isArray(who) ? [...new Set(who.map(String))] : [], ids = asked.length ? asked : c.who;
  if (asked.some((id) => !c.people.some((p) => p.id === id))) throw new VisualHookError("hook_person", "Pick who gets it from the people in the video", 422);
  const get = c.people.filter((p) => ids.includes(p.id)).slice(0, 6);
  if (!get.length) throw new VisualHookError("hook_no_hands", "No person is clearly visible in this video", 422);
  return { get, rest: c.people.filter((p) => !get.includes(p)) };
}
/** What is known about a moment: kept from before, or looked at now. `read` also has Claude look at the hands (about a cent). */
export async function lookAt(sb: SupabaseClient, deps: HookDeps, u: string, assetId: string, m: { at: number; frames: number }, o: { read?: Chosen; whole?: boolean; /** before a look that is paid for; may refuse it */ fresh?: () => void } = {}): Promise<Kept> {
  const key = keptKey(u, assetId, m), long = o.whole || isLong(m.frames), d = await kept(sb, key);
  let k: Kept | null = d?.v === 2 && Array.isArray(d.cuts) && d.readings ? d : null;
  if (k && (!o.read || k.readings[whoKey(o.read)] || (k.cuts.length && !long))) return k;
  o.fresh?.();
  const dir = await mkdtemp(join(tmpdir(), "studio-visual-look-"));
  try {
    const { url } = await signed(sb, u, assetId);
    const got = await (deps.inspect ?? inspectMoment)(url, m.at, m.frames, dir);
    k = { v: 2, ...got.found, readings: k?.readings ?? {} };
    if (o.read && (!k.cuts.length || long)) k.readings[whoKey(o.read)] = await (deps.read ? deps.read(got.stills, u, o.read) : readHands(deps, got.stills, u, o.read, posesFor(m.frames)));
    await keep(sb, deps, key, k);
    return k;
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}
function refuse(h: VisualHook, k: Kept, at: number, r?: Reading | null, c?: Chosen, whole = false, long = whole) {
  if (k.cuts.length && !long) throw new VisualHookError("hook_cut_inside", `The camera cuts at ${(at + k.cuts[0]).toFixed(1)} s, inside this moment. Pick a stretch with no cut in it`, 422);
  if (h.hands && r && !r.poses.length) throw new VisualHookError("hook_no_hands", c?.rest.length ? `No hand of the person who gets it (${c.get.map((p) => p.where).join("; ")}) is clearly visible in this ${whole ? "video. Pick another person" : "moment. Pick another moment or another person"}` : whole ? "No hand is clearly visible in this video. Use one where your hands are in the picture" : "No hand is clearly visible in this moment. Pick one where your hands are in the picture", 422);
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
  const whole = o.whole === true, asked = momentOf(o, seconds), k = await lookAt(sb, deps, u, asset.id, asked, { whole }), m = { at: asked.at, frames: k.real ?? asked.frames }, cast = h.hands ? await keptCast(sb, u, asset.id) : null;
  // the pick is shown by the check; a quote without one leaves it to the run
  const c = cast ? choose(cast, o.who) : null, reading = c ? k.readings[whoKey(c)] ?? null : null;
  refuse(h, k, m.at, reading, c ?? undefined, whole, whole || isLong(m.frames));
  return { tool: TOOL, credits: hookCredits(h, plans, pricedBy(m.frames, whole)), options: { hook: h.id, hook_title: h.title, at: m.at, frames: m.frames, seconds: round3(m.frames / 24), video_seconds: round3(seconds), rights: true, name: text(asset.name, 120), hdr: k.hdr, ...(c ? { who: c.get.map((p) => p.id) } : {}), ...(reading ? { reading } : {}), ...(whole ? { whole: true } : {}), cost_usd: hookCostUsd(h, pricedBy(m.frames, whole)) },
    summary: `${h.title} · ${whole ? "entire video, " : ""}${round3(m.frames / 24).toFixed(1)} s` };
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
export type Prepared = { full: string; piece: string; /** what the engine gets, one file for each piece */ send: string; sends?: string[]; pieces?: Array<[number, number]>; w: number; h: number; fps: number };
/** One reading of the person's file: the whole video in normal colours (1080 on the short side at most), the moment at 24
 *  frames a second, and what the engine is sent: 97 frames, 1080 on the short side, forward then back when it is shorter. */
export async function prepareHook(url: string, at: number, frames: number, dir: string, had?: Array<[number, number]> | null): Promise<Prepared> {
  const c = await colours(url), full = join(dir, "full.mp4"), piece = join(dir, "piece.mp4"), send = join(dir, "send.mp4"), fps = outFps(c.fps);
  const size = (n: number) => `scale='if(lt(iw,ih),min(${n},iw),-2)':'if(lt(iw,ih),-2,min(${n},ih))':force_divisible_by=2`;
  let look = `${size(1080)}:out_range=tv${/smpte170m|bt470bg/.test(c.space) ? ":out_color_matrix=bt709" : ""}`;
  if (c.hdr) { const cube = join(dir, "hdr.cube"); await writeFile(cube, hdrCube(c.hdr)); look = `${size(1080)}:in_color_matrix=bt2020:in_range=tv,format=gbrp16le,lut3d=file='${cube}',scale=out_color_matrix=bt709:out_range=tv,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709`; } // said on the frames too: a newer ffmpeg (9) keeps the file's own HDR label over -color_trc
  await ffmpeg(["-v", "error", "-nostdin", "-y", "-threads", "2", ...NET(url), "-i", url, "-filter_complex",
    `[0:v]${frames > 96 && c.fps > 31 ? `fps=${fps},` : ""}${look},setsar=1,format=yuv420p,split[a][b];[a]fps=${fps}[full];[b]trim=start=${Math.max(0, at - 0.002).toFixed(3)}:end=${(at + frames / 24 + 0.2).toFixed(3)},setpts=PTS-STARTPTS,fps=24,tpad=stop_mode=clone:stop=${frames > 96 ? 48 : 4},trim=end_frame=${frames}[piece]`,
    "-map", "[full]", "-map", "0:a:0?", ...X264(17), "-g", "15", "-c:a", "aac", "-b:a", "160k", "-ar", "44100", "-movflags", "+faststart", full, "-map", "[piece]", ...X264(frames > 96 ? 14 : 10), piece], { timeoutMs: 15 * 60_000 });
  let pieces = had ?? piecesOf(frames);
  if (!had && pieces.length > 1) { const d = await diffsOf(piece, dir); pieces = piecesOf(frames, splitAt(frames, d, cutsIn(d).cuts)); }
  const sends: string[] = [];
  for (let i = 0; i < pieces.length; i++) { const f = i ? join(dir, `send-${i}.mp4`) : send; await sendOf(piece, pieces[i][0], pieces[i][1], f); sends.push(f); }
  const d = await colours(piece);
  return { full, piece, send, sends, pieces, w: d.w, h: d.h, fps };
}
/** What the engine is sent: some of the moment's frames, 1080 on the short side; forward, then back from the frame before
 *  the last, as far as the engine's count needs. */
export async function sendOf(piece: string, from: number, frames: number, target: string): Promise<void> {
  const size = "scale='if(lt(iw,ih),1080,-2)':'if(lt(iw,ih),-2,1080)':force_divisible_by=2:flags=lanczos", all = sendFrames(frames), back = all - frames, turn = Math.min(back, frames - 2), rest = back - turn;
  const parts = [...(turn > 0 ? [`trim=start_frame=${frames - 1 - turn}:end_frame=${frames - 1},setpts=PTS-STARTPTS,reverse,setpts=PTS-STARTPTS`] : []), ...(rest > 0 ? [`trim=end_frame=${rest},setpts=PTS-STARTPTS`] : [])], n = parts.length + 1;
  const cut = `${from > 0 ? `trim=start_frame=${from},setpts=PTS-STARTPTS,` : ""}trim=end_frame=${frames},`;
  const graph = n === 1 ? `[0:v]${cut}${size},setsar=1,fps=24[o]` : `[0:v]${cut}${size},setsar=1,split=${n}${Array.from({ length: n }, (_, i) => `[p${i}]`).join("")};${parts.map((x, i) => `[p${i + 1}]${x}[x${i + 1}];`).join("")}[p0]${parts.map((_, i) => `[x${i + 1}]`).join("")}concat=n=${n}:v=1:a=0,fps=24[o]`;
  await ffmpeg(["-v", "error", "-nostdin", "-y", "-threads", "2", "-i", piece, "-filter_complex", graph, "-map", "[o]", "-frames:v", String(all), ...X264(frames > 96 ? 17 : 12), "-movflags", "+faststart", target], { timeoutMs: (frames > 96 ? 10 : 3) * 60_000 });
}
/** The made pieces as one run of frames. */
export async function joinPieces(files: string[], target: string): Promise<void> {
  await ffmpeg(["-v", "error", "-nostdin", "-y", ...files.flatMap((f) => ["-i", f]), "-filter_complex", `${files.map((_, i) => `[${i}:v]setpts=PTS-STARTPTS[v${i}]`).join(";")};${files.map((_, i) => `[v${i}]`).join("")}concat=n=${files.length}:v=1:a=0,fps=24[o]`, "-map", "[o]", ...X264(12), target], { timeoutMs: 10 * 60_000 });
}
/** A stretch made again, laid over the made run. At either side it changes over where the two pictures are closest, within
 *  half a second of the stretch's edge, so the change is not seen. */
export async function layOver(c: { made: string; mend: string; from: number; frames: number; total: number; dir: string; target: string }): Promise<{ from: number; to: number }> {
  const W = 72, H = 64, size = W * H * 3, small = async (f: string, from: number, name: string) => { const raw = join(c.dir, name); await ffmpeg(["-v", "error", "-nostdin", "-y", "-i", f, "-vf", `trim=start_frame=${from}:end_frame=${from + c.frames},setpts=PTS-STARTPTS,scale=${W}:${H}:flags=area,format=rgb24`, "-fps_mode", "passthrough", "-f", "rawvideo", raw], { timeoutMs: 3 * 60_000 }); const b = await readFile(raw); await rm(raw, { force: true }); return b; };
  const id = randomUUID().slice(0, 6), a = await small(c.made, c.from, `a${id}.raw`), b = await small(c.mend, 0, `b${id}.raw`), n = Math.min(c.frames, Math.floor(a.length / size), Math.floor(b.length / size));
  const gap = (f: number) => { let s = 0; for (let i = f * size; i < (f + 1) * size; i++) s += Math.abs(a[i] - b[i]); return s / size; };
  const close = (lo: number, hi: number) => { let best = lo, least = Infinity; for (let f = lo; f <= hi; f++) { const g = gap(f); if (g < least) { least = g; best = f; } } return best; };
  const first = c.from === 0 ? 0 : close(0, Math.min(12, n - 1)), last = c.from + c.frames >= c.total ? n - 1 : close(Math.max(first, n - 13), n - 1), from = c.from + first, to = c.from + last + 1;
  const parts: string[] = [], order: string[] = []; if (from > 0 && to < c.total) parts.push("[0:v]split[s0][s1]");
  if (from > 0) { parts.push(`${to < c.total ? "[s0]" : "[0:v]"}trim=end_frame=${from},setpts=PTS-STARTPTS[x]`); order.push("[x]"); }
  parts.push(`[1:v]trim=start_frame=${first}:end_frame=${last + 1},setpts=PTS-STARTPTS[y]`); order.push("[y]");
  if (to < c.total) { parts.push(`${from > 0 ? "[s1]" : "[0:v]"}trim=start_frame=${to},setpts=PTS-STARTPTS[z]`); order.push("[z]"); }
  await ffmpeg(["-v", "error", "-nostdin", "-y", "-i", c.made, "-i", c.mend, "-filter_complex", `${parts.join(";")};${order.join("")}concat=n=${order.length}:v=1:a=0,fps=24[o]`, "-map", "[o]", ...X264(12), c.target], { timeoutMs: 10 * 60_000 });
  return { from, to };
}
/** One frame of what the engine is sent, as the picture a still is drawn from. */
async function frameOf(video: string, n: number, target: string) {
  await ffmpeg(["-v", "error", "-nostdin", "-y", "-i", video, "-vf", `select='eq(n\\,${n})'`, "-frames:v", "1", "-q:v", "2", target], { timeoutMs: 60_000 });
}
/** The made moment put back in its place; the pictures before and after it are the person's, and so is all of the sound. */
export function joinHookGraph(o: { at: number; frames: number; fps: number; total: number; /** the snap's own frames, when they were made: how many, and whether there are some at the start and at the end */ snap?: { n: number; start: boolean; end: boolean } }): { graph: string; inFrames: [number, number] } {
  const head = Math.round(o.at * o.fps), mid = Math.round((o.frames / 24) * o.fps), tail = o.total > head + mid + 1;
  const same = `setpts=PTS-STARTPTS,setsar=1,format=yuv420p`, n = (head > 0 ? 1 : 0) + 1 + (tail ? 1 : 0), parts: string[] = [], order: string[] = [];
  if (head > 0 && tail) parts.push("[0:v]split[s0][s1]");
  if (head > 0) { parts.push(`${tail ? "[s0]" : "[0:v]"}trim=end_frame=${head},${same}[a]`); order.push("[a]"); }
  parts.push(`[1:v]trim=end_frame=${o.frames},setpts=PTS-STARTPTS,fps=${o.fps},tpad=stop_mode=clone:stop=4,trim=end_frame=${mid},${same}[m0]`);
  if (o.snap && (o.snap.start || o.snap.end)) {
    // the first and last frames of the moment give way to the snap's (visual-hooks-snap.ts); input 2 holds them, start first
    const { n: k, start, end } = o.snap, both = start && end, seg: string[] = [];
    parts.push(`[m0]trim=start_frame=${start ? k : 0}:end_frame=${mid - (end ? k : 0)},${same}[mm]`); if (both) parts.push("[2:v]split[p0][p1]");
    if (start) { parts.push(`${both ? "[p0]" : "[2:v]"}trim=end_frame=${k},${same}[ps]`); seg.push("[ps]"); }
    seg.push("[mm]");
    if (end) { parts.push(`${both ? "[p1]" : "[2:v]"}trim=start_frame=${start ? k : 0},${same}[pe]`); seg.push("[pe]"); }
    parts.push(`${seg.join("")}concat=n=${seg.length}:v=1:a=0[m]`);
  } else parts[parts.length - 1] = parts[parts.length - 1].replace(/\[m0\]$/, "[m]");
  order.push("[m]");
  if (tail) { parts.push(`${head > 0 ? "[s1]" : "[0:v]"}trim=start_frame=${head + mid},${same}[b]`); order.push("[b]"); }
  parts.push(`${order.join("")}concat=n=${n}:v=1:a=0,fps=${o.fps},trim=end_frame=${o.total}[v]`);
  return { graph: parts.join(";"), inFrames: [head, mid] };
}
/** The frames in which the filmed hand and the made foot change places; null when they could not be made: the hook then ends in a plain cut. */
async function snapFrames(c: { full: string; made: string; at: number; frames: number; fps: number; target: string }, total: number): Promise<{ file: string; w: number; h: number; n: number; start: boolean; end: boolean } | null> {
  const head = Math.round(c.at * c.fps), mid = Math.round((c.frames / 24) * c.fps), steps = snapSteps(c.fps), n = steps.length, start = head > 0, end = total > head + mid + 1;
  if ((!start && !end) || mid < n * 4) return null;
  const file = `${c.target}.snap.yuv`;
  try {
    const p = (await promisify(execFile)("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", c.full], { timeout: 30_000 })).stdout.trim().split(",").map(Number), [w, h] = p, size = w * h * 3;
    if (!(w > 0 && h > 0)) return null;
    const grab = async (input: string, filter: string) => { const r = await promisify(execFile)("ffmpeg", ["-v", "error", "-nostdin", "-i", input, "-vf", `${filter},format=yuv444p`, "-frames:v", String(n), "-f", "rawvideo", "-"], { encoding: "buffer", maxBuffer: size * (n + 1), timeout: 5 * 60_000 }); if (r.stdout.length !== size * n) throw new Error(`asked for ${n} frames, got ${r.stdout.length / size}`); return r.stdout; };
    const filmed = (from: number) => grab(c.full, `trim=start_frame=${head + from}:end_frame=${head + from + n},setpts=PTS-STARTPTS`);
    const made = (from: number) => grab(c.made, `trim=end_frame=${c.frames},setpts=PTS-STARTPTS,fps=${c.fps},tpad=stop_mode=clone:stop=4,trim=start_frame=${from}:end_frame=${from + n},setpts=PTS-STARTPTS`);
    const out: Buffer[] = [], one = (b: Buffer, i: number) => b.subarray(i * size, (i + 1) * size);
    if (start) { const f = await filmed(0), m = await made(0); for (let i = 0; i < n; i++) out.push(await between(one(f, i), one(m, i), w, h, steps[i])); }
    if (end) { const f = await filmed(mid - n), m = await made(mid - n); for (let i = 0; i < n; i++) out.push(await between(one(m, i), one(f, i), w, h, steps[i])); }
    await writeFile(file, Buffer.concat(out));
    return { file, w, h, n, start, end };
  } catch (e: any) { console.warn(`[visual-hooks] no snap, a plain cut instead: ${String(e?.message ?? e).slice(0, 200)}`); await rm(file, { force: true }).catch(() => {}); return null; }
}
export async function joinHook(c: { full: string; made: string; at: number; frames: number; fps: number; target: string; snap?: boolean }): Promise<number> {
  const r = await promisify(execFile)("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=nb_frames", "-of", "csv=p=0", c.full], { timeout: 30_000 });
  const total = parseInt(r.stdout, 10);
  if (!(total > 0)) throw new VisualHookError("hook_failed", "the working copy has no frames", 502, true);
  const snap = c.snap ?? hookSnap() ? await snapFrames(c, total) : null, { graph } = joinHookGraph({ at: c.at, frames: c.frames, fps: c.fps, total, ...(snap ? { snap } : {}) });
  await ffmpeg(["-v", "error", "-nostdin", "-y", "-i", c.full, "-i", c.made, ...(snap ? ["-f", "rawvideo", "-pix_fmt", "yuv444p", "-s", `${snap.w}x${snap.h}`, "-r", String(c.fps), "-i", snap.file] : []), "-filter_complex", graph, "-map", "[v]", "-map", "0:a:0?", ...X264(18), "-c:a", "copy", "-movflags", "+faststart", c.target], { timeoutMs: 15 * 60_000 });
  if (snap) await rm(snap.file, { force: true }).catch(() => {});
  return total / c.fps;
}

// ---------------------------------------------------------------------------------------------------
// The engines
// ---------------------------------------------------------------------------------------------------
type Sent = { /** requests and addresses kept in the job's progress: a restart waits for what was sent, never pays twice */ get: (k: string) => any; keep: (k: string, v: any) => Promise<void> };
type Call = { job: string; user: string; key: string; sent: Sent; dir: string };
export type HookDeps = ClipsDeps & {
  inspect?: typeof inspectMoment; read?: (stills: Array<{ frame: number; jpeg: Buffer }>, user: string, c: Chosen) => Promise<Reading>; castStills?: typeof castStills; words?: (u: string, assetId: string) => Promise<Word[]>; cast?: (stills: CastStill[], words: Word[]) => Promise<Cast>; prepare?: typeof prepareHook;
  still?: (c: Call & { video: string; pose: Pose; prompt: string }) => Promise<string>;
  stillCheck?: (c: { frames: Buffer[]; stills: string[]; scene: Scene; user: string }) => Promise<StillLook[]>;
  generate?: (c: Call & { video: string; images: string[]; prompt: string; frames: number; /** what the sent clip is remembered as */ clip?: string }) => Promise<string>;
  fit?: typeof fitResult; check?: (c: Checked) => Promise<Look[]>; join?: typeof joinHook; pieces?: typeof joinPieces; send?: typeof sendOf; over?: typeof layOver;
  sleep?: (ms: number) => Promise<void>;
};
type Checked = { before: string; after: string; frames: number; /** these frames, instead of some spread over it */ at?: number[]; hook: VisualHook; user: string; scene: Scene };
const POLL_MS = 6000, MAX_WAIT_MS = 15 * 60_000;
const OURS = ["recast_auth", "recast_balance", "recast_not_configured"];
/** Worth asking again: the service said so, or the line dropped ("fetch failed", a timeout). One dropped question used to end the run. */
const passing = (e: any) => (e instanceof RecastError ? e.retry : e instanceof TypeError || e?.name === "TimeoutError" || e?.name === "AbortError");
const waiter = (deps: HookDeps) => deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
async function download(deps: HookDeps, url: string): Promise<Buffer> {
  for (let t = 1; ; t++) {
    try {
      const r = await (deps.fetch ?? fetch)(url, { signal: AbortSignal.timeout(300_000) });
      if (!r.ok) throw new RecastError("recast_bad_output", `download ${r.status}`, true);
      return Buffer.from(await r.arrayBuffer());
    } catch (e) { if (t >= 3 || !passing(e)) throw e; await waiter(deps)(2000 * t); }
  }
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
    try { r = await falPoll(f, env, q); } catch (e: any) { if (passing(e)) { await waiter(deps)(3000); continue; } throw e; }
    if (r.state === "waiting") { await waiter(deps)(2500); continue; }
    recordCost({ job_id: c.job, user_id: c.user, tool: TOOL, provider: "fal", product: STILL_ENDPOINT, source: "visual_hooks_still", units: { images: 1 }, usd: stillUsd(), basis: "list", ref: `fal:${q.request_id}` });
    const url = outputUrls(r.result).images[0]; if (!url) throw new RecastError("recast_bad_output", "completed without a picture");
    return publicUrl(deps, c, `${c.key}:url`, () => download(deps, url), "image/jpeg");
  }
}
/** The request for the video edit, field by field as Higgsfield's page has it (docs/models/happy-wan/video-edit): the clip in
 *  `video_url`, the stills in `image_urls`, no duration (it follows the source), no new sound. */
export const editBody = (prompt: string, video: string, images: string[], resolution: keyof typeof HAPPY_WAN_RATES = "720p") => ({ prompt, video_url: video, ...(images.length ? { image_urls: images } : {}), resolution, generate_audio: false });
async function defaultGenerate(deps: HookDeps, c: Call & { video: string; images: string[]; prompt: string; frames: number; /** what the sent clip is remembered as */ clip?: string }): Promise<string> {
  let id = c.sent.get(c.key) as string | null;
  if (!id) {
    const video = await publicUrl(deps, c, c.clip ?? "clip", () => readFile(c.video), "video/mp4");
    const r = await hf(deps, `/${EDIT_ENDPOINT}`, { method: "POST", body: JSON.stringify(editBody(c.prompt, video, c.images, hookResolution(deps.env))), idempotency: c.key });
    if (![200, 201, 202].includes(r.status) || !r.body?.request_id) throw new RecastError("recast_rejected", `Higgsfield ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
    id = String(r.body.request_id); await c.sent.keep(c.key, id);
  }
  for (const t0 = Date.now(); ;) {
    if (Date.now() - t0 > MAX_WAIT_MS + Math.max(0, c.frames / 24 - 4) * 60_000) throw new RecastError("recast_timeout");
    let st: { status: number; body: any };
    try { st = await hf(deps, `/requests/${encodeURIComponent(id)}/status`, { method: "GET" }); } catch (e: any) { if (passing(e)) { await waiter(deps)(POLL_MS); continue; } throw e; }
    const s = String(st.body?.status ?? "").toLowerCase();
    if (s === "completed") {
      const billed = billedUsdOf(st.body);
      recordCost({ job_id: c.job, user_id: c.user, tool: TOOL, provider: "higgsfield", product: EDIT_ENDPOINT, source: "visual_hooks_video", units: { seconds: 2 * Math.ceil(c.frames / 24) }, usd: billed ?? videoUsd(deps.env, c.frames), basis: billed != null ? "metered" : "list", ref: `higgsfield:${id}` });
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
/** The engine's picture at the size of the moment, its first frames only (the rest is the way back). A short one is refused. */
export async function fitResult(c: { result: string; out: string; frames: number; w: number; h: number }): Promise<void> {
  await ffmpeg(["-v", "error", "-nostdin", "-y", "-threads", "2", "-i", c.result, "-an", "-vf", `fps=24,scale=${c.w}:${c.h}:flags=lanczos:out_range=tv,setsar=1,trim=end_frame=${c.frames}`, ...X264(12), c.out], { timeoutMs: 3 * 60_000 });
  const r = await promisify(execFile)("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=nb_frames", "-of", "csv=p=0", c.out], { timeout: 30_000 });
  if (parseInt(r.stdout, 10) < c.frames) throw new RecastError("recast_bad_output", `short video: ${parseInt(r.stdout, 10)} of ${c.frames} frames`);
}
export type Look = { others: "same" | "changed"; hand: "none" | "hint" | "clear"; effect: "yes" | "no" | "not_needed"; face: "same" | "changed"; cover: "same" | "more" };
const CHECK_SYSTEM = (h: VisualHook, s: Scene) => `You check a visual effect on a phone video before the person gets it. You see numbered pairs in time order: on the left the original frame, on the right the same frame with the effect. The effect asked for: ${several(s) && h.hands ? `${h.effect}, but ONLY for ${named(s.targets)}. Below, "the person" means them${s.others ? "; everyone else must keep ordinary human hands" : ""}` : h.effect}. Everything else should look the same. Soft motion blur is normal.

For every pair, look at the right picture closely and answer:
- others: "changed" when someone who should not get the effect got it, when socks or shoes someone wears turned into something else, or when an object that is not in the left picture appeared; otherwise "same".
- hand: ${h.hands ? `is a human hand, palm, thumb or finger of the person still there? "clear" when one can plainly be seen, "hint" when something may be one, "none" otherwise. Toes on a foot are not fingers.` : `did a hand turn into something else, lose or gain fingers, or double? "clear", "hint" or "none".`}
- effect: "yes" when the effect is there; "no" when it should be and is not; "not_needed" when ${h.hands ? "no hand is visible in the original frame" : "the background in this frame has nothing that could float"}.
- face: "changed" only when anyone in the right picture is clearly someone else or the face is deformed; otherwise "same".
- cover: "more" when clearly more of the eyes or mouth is hidden on the right than on the left; otherwise "same".
Answer for every pair, in order.`;
const CHECK_SCHEMA = { type: "object", additionalProperties: false, required: ["pairs"], properties: { pairs: { type: "array", items: { type: "object", additionalProperties: false, required: ["others", "hand", "effect", "face", "cover"], properties: { others: { type: "string", enum: ["same", "changed"] },
  hand: { type: "string", enum: ["none", "hint", "clear"] }, effect: { type: "string", enum: ["yes", "no", "not_needed"] }, face: { type: "string", enum: ["same", "changed"] }, cover: { type: "string", enum: ["same", "more"] } } } } } };
/** The frames looked at: spread over the moment, the last ones always (a finger came back only at the end in the R&D). */
export const pairFrames = (frames: number, n: number = HOOK_LIMITS.pairs): number[] => [...new Set([...Array.from({ length: n - 1 }, (_, i) => Math.round((i * (frames - 1)) / (n - 2))), frames - 4])].sort((a, b) => a - b);
/** How many frames of a run are looked at: ten of a short moment, one every two thirds of a second of a longer one. */
export const pairsFor = (frames: number) => (frames <= 96 ? HOOK_LIMITS.pairs : Math.max(HOOK_LIMITS.pairs, Math.round(frames / 16)));
export async function defaultCheck(deps: HookDeps, c: Checked, dir: string): Promise<Look[]> {
  const at = c.at ?? pairFrames(c.frames, pairsFor(c.frames)), id = randomUUID().slice(0, 8), side = `scale=${several(c.scene) ? 640 : 400}:-2,setsar=1,format=yuvj420p`;
  await ffmpeg(["-v", "error", "-nostdin", "-y", "-i", c.before, "-i", c.after, "-filter_complex", `[0:v]${side}[a];[1:v]${side}[b];[a][b]hstack,select='${at.map((n) => `eq(n\\,${n})`).join("+")}'[o]`, "-map", "[o]", "-fps_mode", "passthrough", "-q:v", "4", join(dir, `pair${id}-%02d.jpg`)], { timeoutMs: c.frames > 96 ? 5 * 60_000 : 90_000 });
  // ten or so to a question, as it was proven; the answers in the order of the video
  const groups = Math.max(1, Math.round(at.length / 10)), size = Math.ceil(at.length / groups), ask = async (from: number): Promise<Look[]> => {
    const some = at.slice(from, from + size), content: any[] = [];
    for (let i = 0; i < some.length; i++) content.push({ type: "text", text: `Pair ${i + 1}` }, img(await readFile(join(dir, `pair${id}-${String(from + i + 1).padStart(2, "0")}.jpg`))));
    const out = await claudeJson(deps, { model: MODEL(deps.env ?? process.env), max_tokens: 6000, system: CHECK_SYSTEM(c.hook, c.scene), output_config: { format: { type: "json_schema", schema: CHECK_SCHEMA } }, messages: [{ role: "user", content }] }, "visual_hooks_check", c.user);
    if (!Array.isArray(out?.pairs) || out.pairs.length < some.length) throw new VisualHookError("hook_check_failed", "the look at the result came back short", 502, true);
    return out.pairs.slice(0, some.length);
  };
  return (await Promise.all(Array.from({ length: Math.ceil(at.length / size) }, (_, g) => ask(g * size)))).flat();
}
const flawed = (l: Look) => l.others === "changed" || l.hand !== "none" || l.effect === "no" || l.face === "changed" || l.cover === "more";
/** A long run holds fast hands, and one smeared frame can read as a hand. Anything flagged is looked at again in the four
 *  frames around it; a flaw is real when half of them show it too. Gives the looks with the false ones cleared. */
export async function secondLook(looks: Look[], at: number[], frames: number, ask: (frames: number[]) => Promise<Look[]>): Promise<Look[]> {
  const odd = looks.map((l, i) => (flawed(l) ? i : -1)).filter((i) => i >= 0); if (!odd.length) return looks;
  const near = odd.map((i) => [-5, -2, 2, 5].map((d) => Math.min(frames - 1, Math.max(0, at[i] + d)))), all = [...new Set(near.flat())].sort((a, b) => a - b), seen = await ask(all), by = new Map(all.map((f, i) => [f, seen[i]]));
  const out = looks.map((l) => ({ ...l }));
  odd.forEach((i, k) => {
    const four = near[k].map((f) => by.get(f)!), half = (t: (l: Look) => boolean) => four.filter(t).length >= 2, l = out[i];
    if (l.others === "changed" && !half((x) => x.others === "changed")) l.others = "same";
    if (l.hand !== "none") l.hand = half((x) => x.hand === "clear") ? "clear" : half((x) => x.hand !== "none") ? "hint" : "none";
    if (l.effect === "no" && !half((x) => x.effect === "no")) l.effect = four.some((x) => x.effect === "yes") ? "yes" : "not_needed";
    if (l.face === "changed" && !half((x) => x.face === "changed")) l.face = "same";
    if (l.cover === "more" && !half((x) => x.cover === "more")) l.cover = "same";
  });
  return out;
}
/** How many stretches may be made again by themselves; with more wrong than that the whole is made again. */
export const mendsFor = (frames: number) => Math.min(4, 1 + Math.floor(frames / 24 / 8));
/** What in a long run has to be made again, as stretches of 97 frames (four seconds). Hints alone do not count. A mouth
 *  a little more hidden counts when two looks in a row show it, as it takes two in a short moment: where the hands already
 *  lay on the face a foot is wider than a hand, and making it again changes nothing (Jan 2 2027: one such look at the
 *  first frame had a good hook made again three times). Once made again it counts only where a third of the looks show it. */
export function badStretches(looks: Look[], at: number[], frames: number, again = false): number[] {
  const more = (i: number) => looks[i]?.cover === "more", many = looks.filter((l) => l.cover === "more").length * 3 >= looks.length, hidden = (i: number) => more(i) && (more(i - 1) || more(i + 1)) && (!again || many);
  const bad = at.filter((_, i) => looks[i].others === "changed" || looks[i].hand === "clear" || looks[i].effect === "no" || looks[i].face === "changed" || hidden(i)), out: number[] = [];
  for (let i = 0; i < bad.length;) { let j = i; while (j + 1 < bad.length && bad[j + 1] - bad[i] <= 60) j++; out.push(Math.max(0, Math.min(frames - HOOK_LIMITS.frames, Math.round((bad[i] + bad[j]) / 2) - 48))); i = j + 1; }
  return out;
}
/** One still beside the frame it was made from. A still that is wrong comes back in every frame of the video, and costs a
 *  thirtieth of it to make again. */
export type StillLook = { hand: boolean; added: boolean; face: boolean };
export const stillWrong = (l: StillLook | undefined) => !!l && (l.hand || l.added || l.face);
const STILL_SYSTEM = (s: Scene) => `You check edited photos before they are used. You see numbered pairs: on the left the original photo, on the right the same photo after ${several(s) ? `every hand of ${named(s.targets)}` : "every hand of the person"} was replaced by a real bare foot. That replacement is wanted, also when it looks strange. For every pair, look at the right picture closely and answer:
- hand: true when a human hand, palm, thumb or finger of ${several(s) ? "them" : "the person"} can still be seen. Toes are not fingers.
- added: true when something is there that the original does not have: letters, words, a logo or a print on clothes (also where the hand used to be), an object, a shoe, a third foot.
- face: true when a foot hides clearly more of the eyes, nose or mouth than the hand did, or the face is someone else's.
Answer for every pair, in order.`;
const STILL_SCHEMA = { type: "object", additionalProperties: false, required: ["pairs"], properties: { pairs: { type: "array", items: { type: "object", additionalProperties: false, required: ["hand", "added", "face"], properties: { hand: { type: "boolean" }, added: { type: "boolean" }, face: { type: "boolean" } } } } } };
async function defaultStillCheck(deps: HookDeps, c: { frames: Buffer[]; stills: string[]; scene: Scene; user: string }, dir: string): Promise<StillLook[]> {
  const id = randomUUID().slice(0, 8), content: any[] = [];
  for (let i = 0; i < c.stills.length; i++) {
    const a = join(dir, `sa${id}-${i}.jpg`), b = join(dir, `sb${id}-${i}.jpg`), o = join(dir, `sp${id}-${i}.jpg`);
    await writeFile(a, c.frames[i]); await writeFile(b, await download(deps, c.stills[i]));
    await ffmpeg(["-v", "error", "-nostdin", "-y", "-i", a, "-i", b, "-filter_complex", "[0:v]scale=-2:720,setsar=1,format=yuvj420p[a];[1:v]scale=-2:720,setsar=1,format=yuvj420p[b];[a][b]hstack[o]", "-map", "[o]", "-frames:v", "1", "-q:v", "4", o], { timeoutMs: 30_000 });
    content.push({ type: "text", text: `Pair ${i + 1}` }, img(await readFile(o)));
  }
  const out = await claudeJson(deps, { model: MODEL(deps.env ?? process.env), max_tokens: 3000, system: STILL_SYSTEM(c.scene), output_config: { format: { type: "json_schema", schema: STILL_SCHEMA } }, messages: [{ role: "user", content }] }, "visual_hooks_stills", c.user);
  return Array.isArray(out?.pairs) ? out.pairs : [];
}
/** What is wrong with a result, or null. Strict on purpose: a person should never pay for a hook with a finger in it. */
export function wrongWith(looks: Look[]): string | null {
  const n = (f: (l: Look) => boolean) => looks.filter(f).length;
  if (n((l) => l.others === "changed") >= 1) return "wrong_person";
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
  const env = deps.env ?? process.env, log = deps.log ?? ((l: string) => console.log(l)), o = job.options ?? {}, u = job.user_id, whole = o.whole === true, long = whole || isLong(Number(o.frames));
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
    if (!h || !job.asset_id || !(frames >= 48 && frames <= HOOK_LIMITS.video_max * 24) || !(at >= 0)) throw new VisualHookError("hook_unknown", "nothing to make");
    const d = (dir = await mkdtemp(join(tmpdir(), "studio-visual-")));
    await say("reading", "Reading your video");
    // the hands are read before anything is made: no hand in the moment ends here, with nothing charged
    let reading: Reading | null = o.reading ?? null;
    const chosen = h.hands ? choose(await castFor(sb, deps, u, job.asset_id), o.who) : null;
    if (chosen && !reading) { const k = await lookAt(sb, deps, u, job.asset_id, { at, frames }, { read: chosen, whole }); reading = k.readings[whoKey(chosen)] ?? null; refuse(h, k, at, reading, chosen, whole, long); }
    const scene: Scene = reading ?? { hands: 0, targets: [], others: false }, seen = chosen ? chosen.get.filter((p) => reading?.poses.some((q) => q.hands.some((x) => x.who === p.id))) : [];
    const at_ = (id: string) => scene.targets[seen.findIndex((p) => p.id === id)] ?? chosen?.get.find((p) => p.id === id)?.where ?? "in the picture";
    const poses = h.hands ? reading?.poses ?? [] : [];
    if (h.hands && !poses.length) throw new VisualHookError("hook_no_hands", "No hand is clearly visible in this moment", 422);
    const { url } = await signed(sb, u, job.asset_id);
    const pre = await gate(() => (deps.prepare ?? prepareHook)(url, at, frames, d, sent.get("pieces"))), pieces = pre.pieces ?? piecesOf(frames), sends = pre.sends ?? [pre.send], from = sends.length > 1 ? pre.piece : pre.send; // where the stills are drawn from
    if (pieces.length > 1 && !sent.get("pieces")) await sent.keep("pieces", pieces); // a restart splits at the same frame

    let made: string | null = null, why = "", tries = 0, refused = false;
    for (let t = 1; t <= HOOK_LIMITS.tries && !made && !refused; t++) {
      tries = t;
      const call = (key: string): Call => ({ job: job.id, user: u, key: `${job.id}:${key}`, sent, dir: d });
      try {
        await say("making", t === 1 ? "Making the hook" : "Making it once more, the first one was not right");
        // new stills on the second try: a finger left in a still comes back in the video
        const draw = (pose: Pose, i: number, again = "") => { const c = { ...call(`still:${i}:${t}${again}`), video: from, pose, prompt: stillPrompt(pose, scene, at_) }; return deps.still ? deps.still(c) : defaultStill(deps, c); };
        let images = await Promise.all(poses.map((pose, i) => draw(pose, i)));
        // a wrong still is drawn once more, and left out when it is wrong again; a look that could not run never stops the hook
        const look = async (which: number[]): Promise<number[]> => {
          if (!which.length || (deps.still && !deps.stillCheck)) return [];
          try {
            const c = { frames: await Promise.all(which.map(async (i) => { const p = join(d, `look-${i}.jpg`); await frameOf(from, poses[i].frame, p); return readFile(p); })), stills: which.map((i) => images[i]), scene, user: u };
            const l = await (deps.stillCheck ? deps.stillCheck(c) : defaultStillCheck(deps, c, d)); return which.filter((_, k) => stillWrong(l[k]));
          } catch (e: any) { log(`[visual-hooks] stills of ${job.id} not looked at: ${text(e?.message ?? e, 120)}`); return []; }
        };
        const wrong = await look(poses.map((_, i) => i));
        if (wrong.length) {
          const again = await Promise.all(wrong.map((i) => draw(poses[i], i, ":b"))); images = images.map((x, i) => (wrong.includes(i) ? again[wrong.indexOf(i)] : x));
          const still = await look(wrong), keep = images.filter((_, i) => !still.includes(i));
          log(`[visual-hooks] stills of ${job.id}: ${wrong.length} of ${images.length} drawn again, ${still.length} still wrong`);
          if (keep.length) images = keep;
        }
        const make = (key: string, video: string, n: number, pics: string[], clip?: string) => { const g = { ...call(key), video, images: pics, prompt: h.video(scene, pics.length), frames: sendFrames(n), ...(clip ? { clip } : {}) }; return deps.generate ? deps.generate(g) : defaultGenerate(deps, g); };
        const fit = (result: string, file: string, n: number) => gate(() => (deps.fit ?? fitResult)({ result, out: file, frames: n, w: pre.w, h: pre.h }));
        const raws = await Promise.all(sends.map((f, i) => make(i ? `video:${t}:${i}` : `video:${t}`, f, pieces[i][1], images, i ? `clip:${i}` : undefined)));
        await say("checking", "Checking every part of it");
        let out = join(d, `fit-${t}.mp4`);
        if (raws.length === 1) await fit(raws[0], out, frames);
        else { const files = raws.map((_, i) => join(d, `fit-${t}-${i}.mp4`)); for (let i = 0; i < raws.length; i++) await fit(raws[i], files[i], pieces[i][1]); await gate(() => (deps.pieces ?? joinPieces)(files, out)); }
        const check = (c: Checked) => (deps.check ? deps.check(c) : defaultCheck(deps, c, d));
        let bad: string | null;
        if (!long) bad = wrongWith(await check({ before: pre.piece, after: out, frames, hook: h, user: u, scene }));
        else {
          const look = async (file: string, round: number): Promise<{ bad: number[]; missing: boolean; why: string | null }> => { const key = `look:${t}:${round}`, had = sent.get(key); if (had) return had; /* a restart must not find other faults and pay for other parts */ const ask = (some?: number[]) => check({ before: pre.piece, after: file, frames, hook: h, user: u, scene, ...(some ? { at: some } : {}) }), spread = pairFrames(frames, pairsFor(frames)), looks = await secondLook(await ask(), spread, frames, ask), v = { bad: frames >= HOOK_LIMITS.frames ? badStretches(looks, spread, frames, round > 0) : [], missing: !looks.some((l) => l.effect === "yes"), why: wrongWith(looks) }; await sent.keep(key, v); return v; };
          let l = await look(out, 0);
          // a stretch that is wrong is made again by itself, guided by the stills and by the good pictures on either side of it
          for (let round = 1; round <= 2 && l.bad.length && !l.missing && l.bad.length <= mendsFor(frames); round++) {
            await say("making", l.bad.length > 1 ? `Making ${l.bad.length} short parts again` : "Making one short part again");
            log(`[visual-hooks] ${job.id} round ${round}: again at ${l.bad.map((f) => (f / 24).toFixed(1)).join(", ")} s`);
            const good = out, mends = await Promise.all(l.bad.map(async (at, i) => {
              const key = `mend:${t}:${round}:${at}`, piece = join(d, `mend-${t}-${round}-${i}.mp4`), file = join(d, `mended-${t}-${round}-${i}.mp4`);
              const near = poses.map((q, k) => ({ k, gap: Math.max(0, at - q.frame, q.frame - at - HOOK_LIMITS.frames) })).sort((x, y) => x.gap - y.gap).slice(0, HOOK_LIMITS.poses).sort((x, y) => x.k - y.k).map((x) => images[x.k]).filter(Boolean);
              await gate(() => (deps.send ?? sendOf)(pre.piece, at, HOOK_LIMITS.frames, piece));
              await fit(await make(key, piece, HOOK_LIMITS.frames, near.length ? near : images.slice(0, HOOK_LIMITS.poses), `clip:${key}`), file, HOOK_LIMITS.frames);
              return { at, file };
            }));
            for (let i = 0; i < mends.length; i++) { const next = join(d, `whole-${t}-${round}-${i}.mp4`), was = out; await gate(() => (deps.over ?? layOver)({ made: was, mend: mends[i].file, from: mends[i].at, frames: HOOK_LIMITS.frames, total: frames, dir: d, target: next })); out = next; if (was !== good) await rm(was, { force: true }); }
            await say("checking", "Checking every part of it");
            l = await look(out, round);
          }
          bad = l.missing ? "effect_missing" : frames >= HOOK_LIMITS.frames ? (l.bad.length ? `wrong_at_${l.bad.map((f) => (f / 24).toFixed(0)).join("_")}` : null) : l.why;
        }
        log(`[visual-hooks] ${h.id} try ${t} of ${job.id}: ${bad ?? "good"} ${JSON.stringify({ for: scene.targets.length, others: scene.others, ...(long ? { long: frames } : {}) })}`);
        if (bad) why = bad; else made = out;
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
    const outputs = [{ index: 1, key: `${base}.mp4`, poster_key: pic ? `${base}.jpg` : undefined, kind: "video", bytes: (await stat(out)).size, duration: round3(seconds), tool: TOOL, hook: h.id, at, seconds: round3(frames / 24), tries, ...(whole ? { whole: true } : {}) }];
    await renew({ stage: "done", outcome: "done", charged: job.credits_reserved }).catch(() => undefined);
    const done = await sb.rpc("studio_complete", { p_job: job.id, p_token: job.lease_token, p_outputs: outputs, p_credits_charged: job.credits_reserved });
    if (done.error) throw done.error;
    recordEvent({ user_id: u, kind: "feature", name: "visual_hook_done", props: { job: job.id, hook: h.id, tries, people: scene.targets.length, others: scene.others, credits: job.credits_reserved } });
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

/** Three runs at a time (STUDIO_VISUAL_HOOKS_PARALLEL, 1 to 4): nearly all of a run is waiting on the engine, the picture work goes through
 *  the shared gate, and a whole video (up to half an hour) must not hold up somebody's four seconds. */
export function startVisualHooksLoop(sbFn: () => SupabaseClient, deps: HookDeps = {}, intervalMs = 10_000): NodeJS.Timeout | null {
  const env = deps.env ?? process.env;
  if (!visualHooksEnabled(env)) return null;
  const log = deps.log ?? ((l: string) => console.log(l)), worker = `visual-hooks-${randomUUID()}`, max = Math.max(1, Math.min(4, Number(env.STUDIO_VISUAL_HOOKS_PARALLEL) || 3)), active = new Set<string>();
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
      res.json({ hooks: VISUAL_HOOKS.filter((x) => x.ready).map((x) => ({ id: x.id, title: x.title, line: x.line, needs_hands: x.hands, credits: hookCredits(x, h.plans), /** the whole video, or any length over four seconds, by its started seconds */ whole_credits: Array.from({ length: HOOK_LIMITS.video_max + 1 }, (_, s) => hookCredits(x, h.plans, s * 24)) })), limits: { min_seconds: HOOK_LIMITS.min_seconds, max_seconds: HOOK_LIMITS.max_seconds, video_max: HOOK_LIMITS.video_max, /** any length from min_seconds up, not only 2, 3 and 4 */ free: true } });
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
      const n = await sb.from("studio_events").select("id", { count: "exact", head: true }).eq("user_id", u).eq("name", "visual_hook_check").eq("props->>fresh", "true").gte("created_at", new Date(Date.now() - 86400_000).toISOString());
      // only a new look costs anything: a moment already looked at always answers, and admins are not counted
      let isNew = false; const fresh = () => { if (!owner && (n.count ?? 0) >= HOOK_LIMITS.checks_per_day) throw new VisualHookError("hooks_rate_limited", "That is a lot of new moments for one day. The ones you already looked at still work, and new ones open again tomorrow", 429); isNew = true; };
      const { asset } = await signed(sb, u, assetId), seconds = Number(asset.probe?.duration) || 0;
      if (!(seconds > 0)) throw new VisualHookError("asset_not_inspected", "The video is still being checked", 409);
      if (seconds > HOOK_LIMITS.video_max) throw new VisualHookError("hook_video_too_long", `Hooks take videos up to ${HOOK_LIMITS.video_max} seconds; trim this one or make a clip from it first`);
      const whole = req.body?.whole === true, asked = momentOf(req.body, seconds), d = { ...deps, env: h.env, log: h.log };
      const cast = hook.hands ? await castFor(sb, d, u, assetId, { faces: true }) : null, chosen = cast ? choose(cast, req.body?.who) : null;
      const k = await lookAt(sb, d, u, assetId, asked, chosen ? { read: chosen, whole, fresh } : { whole, fresh }), m = { at: asked.at, frames: k.real ?? asked.frames }, reading = chosen ? k.readings[whoKey(chosen)] ?? null : null;
      recordEvent({ user_id: u, kind: "feature", name: "visual_hook_check", props: { asset: assetId, hook: hook.id, fresh: isNew, ...(whole ? { whole: m.frames } : isLong(m.frames) ? { long: m.frames } : {}), cuts: k.cuts.length, hands: reading?.hands ?? null, people: cast?.people.length ?? null, sure: cast?.sure ?? null, changed: Array.isArray(req.body?.who) && !!cast && [...req.body.who].map(String).sort().join() !== [...cast.who].sort().join() } });
      let problem: { code: string; message: string } | null = null;
      try { refuse(hook, k, m.at, reading, chosen ?? undefined, whole, whole || isLong(m.frames)); } catch (e: any) { problem = { code: e.code, message: e.message }; }
      res.json({ ok: !problem, problem, at: m.at, seconds: round3(m.frames / 24), hands: reading?.hands ?? null,
        // who gets it and why; the page shows it beside the choice, and asks when it is not sure
        people: cast && cast.people.length > 1 ? cast.people.map((p) => ({ id: p.id, where: p.where, role: p.role, ...(p.name ? { name: p.name } : {}), ...(p.face ? { face: p.face } : {}) })) : null, who: chosen?.get.map((p) => p.id) ?? null, why: cast?.reason || null, sure: cast?.sure ?? null,
        note: problem ? null : reading?.over_mouth ? "A hand covers the mouth here, so the lips may look a little off. A moment with a clear mouth works best." : !whole && k.maybe?.length ? `There may be a quick cut at ${(m.at + k.maybe[0]).toFixed(1)} s. A stretch with no cut works best.` : null, credits: hookCredits(hook, h.plans, pricedBy(m.frames, whole)) });
    } catch (e) { h.fail(res, e); }
  });
}
