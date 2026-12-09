// Clone8 Studio: UGC Skills, the job (docs/ugc-skills/PLAN.md). A creator's own takes + a template by Clone8 -> one
// finished 1080x1920 video: their hook, then their body over the template's screen recording, with a stopwatch, step
// labels and their own sound. No AI model: cutting, stacking and drawn text (src/ugc-compose.ts).
//
// What the owner asked the first build to do (Dec 7 2026): drop in recordings for hooks and for bodies, with room to
// spare on file size; an OPTION to time the body to the screen (film along with the guide; lined up by sound,
// src/ugc-sync.ts), never a requirement; and guidance on the setting that stays broad ("not trying to put them in a
// box"). So the only refusals here are technical: a file that cannot be read, a take too short, a timed body in which
// the guide is not heard (refused BEFORE anything is charged), and a hook line copied from a reference.
//
// How a run makes one video:
//   1. Both takes are read where they are used, straight from the library (a 4 GB upload is never downloaded whole).
//   2. A timed body's start comes from its sound (kept per take once read); a free body starts where the person said.
//   3. The text layer is written (hook line, step labels, stopwatch) and one ffmpeg pass goes through the cutter.
//   4. The result is checked (frame count; none of the guide's sounds in it), then poster, upload, charge.
//
// Off until STUDIO_UGC_ENABLED=true; until STUDIO_UGC_OPEN=true only Clone8's admins can use it.
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Express } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { assFilter, docWords, serverMeasure, wordsFor } from "./studio-caption-video.js";
import { cutGate, roomForAnother } from "./studio-capacity.js";
import { ClipsError, ffmpeg, type ClipsDeps } from "./studio-clips.js";
import { withCostRun } from "./studio-costs.js";
import { recordEvent } from "./studio-events.js";
import { studioFail } from "./studio-fail.js";
import { claimJob } from "./studio-leases.js";
import type { LibraryHelpers } from "./studio-library.js";
import { makePoster } from "./studio-recast.js";
import { composeArgs, HOOK_TEXT, hookLayout, textAss, type Framing } from "./ugc-compose.js";
import { guideLeak, lineUp, lineUpPart, SYNC_RATE, type LineUp, type PartLineUp } from "./ugc-sync.js";
import { usableSpan, type Span } from "./ugc-span.js";
import { bodySeconds, faceFrame, fitBody, fitTemplate, HOOK_IDEAL_S, resolveTalk, resolveTemplate, UGC_BUCKET, type BodyFit, type BodyLine, UGC_TEMPLATES, type SkillTemplateRow, type TalkTemplate, type UgcTemplateFull } from "./studio-ugc-templates.js";
import { brokenOff, findBeats, lookGain, mergeRanges, saidAgain, TALK, TALK_RULES, talkArgs, talkAss, talkLine, talkLookOf, talkPlan, talkSoundOf, tidyWords, type BeatHit, type TalkBeat, type TalkLook, type TalkPlan, type Word } from "./ugc-talk.js";
import { askBeats, askRedos } from "./ugc-talk-ai.js";
import { takeQuiet, type Quiet } from "./ugc-quiet.js";

type Env = Record<string, string | undefined>;
export class UgcError extends ClipsError {}
type NoLineUp = Extract<LineUp, { ok: false }>; // (this project compiles without strict null checks, so `ok` does not narrow by itself)
export const ugcEnabled = (env: Env = process.env) => env.STUDIO_UGC_ENABLED === "true";
export const ugcOpen = (env: Env = process.env) => ugcEnabled(env) && env.STUDIO_UGC_OPEN === "true";

// ---------------------------------------------------------------------------------------------------
// Price: one flat price a finished video. 20 is the plan's recommendation (docs/ugc-skills/PLAN.md section 5: our
// side is estimated at $0.02-0.07 a video, so the 50 % floor would allow 9); the owner has not confirmed it.
// STUDIO_UGC_CREDITS changes it without a deploy.
// ---------------------------------------------------------------------------------------------------
export const UGC_CREDITS_DEFAULT = 20;
export const ugcCredits = (env: Env = process.env) => { const n = Math.round(Number(env.STUDIO_UGC_CREDITS)); return n > 0 ? n : UGC_CREDITS_DEFAULT; };
/** Room to spare (owner, Dec 7 2026): a take may be as big as the library takes (4 GB) and long; only the stretch used is read. */
export const UGC_LIMITS = { take_max_seconds: 3600, timed_take_max_seconds: 600, line_chars: 60, lines: 2, ending_chars: 120 } as const;
const round2 = (n: number) => Math.round(n * 100) / 100;
/** How many takes one reading takes, and the longest take whose words are heard (a hook is seconds; a body under a minute). */
export const TAKES_AT_ONCE = 6, WORDS_MAX_SECONDS = 120;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------------------------------------------------------------------------------------------------
// The hook is the creator's own (ported from ugc-lab/ugc-skills/phase1/tools/hook_check.py, same numbers)
// ---------------------------------------------------------------------------------------------------
const SWAP: Array<[string, string]> = [["$5k-10k", "5k 10k"], ["/", " a "], ["&", " and "]];
export function hookWords(t: string): string[] {
  let s = t.toLowerCase().replace(/\|/g, " ");
  for (const [a, b] of SWAP) s = s.split(a).join(b);
  return s.match(/[a-z0-9']+/g) ?? [];
}
/** 0..1: how much of line a is line b (pairs of neighbouring words shared; the longest shared run as a share of a). */
export function closeness(a: string, b: string): number {
  const wa = hookWords(a), wb = hookWords(b);
  if (wa.length < 2 || wb.length < 2) return wa.join(" ") === wb.join(" ") ? 1 : 0;
  const pairs = (w: string[]) => new Set(w.slice(1).map((x, i) => `${w[i]} ${x}`));
  const pa = pairs(wa), pb = pairs(wb);
  let shared = 0; for (const p of pa) if (pb.has(p)) shared++;
  let run = 0;
  for (let i = 0; i < wa.length; i++) for (let j = 0; j < wb.length; j++) { let k = 0; while (i + k < wa.length && j + k < wb.length && wa[i + k] === wb[j + k]) k++; if (k > run) run = k; }
  return Math.round(Math.max(shared / pa.size, run / wa.length) * 1000) / 1000;
}
export type HookCheck = { ok: boolean; why: string; closest?: { line: string; closeness: number }; note?: string };
/** `used`: the lines of this person's earlier videos with the template, newest first. `allowed`: the lines of the
 *  skill's hook examples, which creators may use as they are (owner, Dec 8 2026: "test many different things out,
 *  both from these examples exactly and using [them] to expand their thinking"): a reference that is one of them is
 *  not refused. Repeating one of their own last three still is. */
export function hookCheck(line: string, references: string[], used: string[] = [], refLimit = 0.6, allowed: string[] = []): HookCheck {
  if (hookWords(line).length < 3) return { ok: false, why: "A hook line needs at least three words" };
  let best = { line: "", closeness: 0 };
  for (const r of references.filter((x) => !allowed.some((a) => closeness(a, x) >= 0.8 && closeness(x, a) >= 0.8))) { const c = closeness(line, r); if (c > best.closeness) best = { line: r, closeness: c }; }
  if (best.closeness >= refLimit) return { ok: false, closest: best, why: `Too close to a reference hook ("${best.line}"). Say it your own way: a different angle, not a different word.` };
  for (const u of used.slice(0, 3)) if (closeness(line, u) >= 0.8 && closeness(u, line) >= 0.8) return { ok: false, closest: best, why: `This was one of your last three hooks ("${u}")` };
  const older = used.slice(3).find((u) => closeness(line, u) >= 0.8);
  return { ok: true, why: "", closest: best, ...(older ? { note: `Close to an older hook of yours ("${older}")` } : {}) };
}

// ---------------------------------------------------------------------------------------------------
// Reading a take
// ---------------------------------------------------------------------------------------------------
export type TakeProbe = { w: number; h: number; fps: number; seconds: number; hasAudio: boolean };
export type UgcDeps = ClipsDeps & {
  probe?: (url: string) => Promise<TakeProbe>;
  /** a take's sound, mono at SYNC_RATE, at most `seconds` of it */
  sound?: (url: string, seconds: number) => Promise<Float64Array>;
  render?: (args: string[]) => Promise<void>;
  poster?: (video: string, target: string) => Promise<void>;
  /** a row of small frames across a take, as a JPEG (what the chat's AI looks at to tell a hook from a body) */
  strip?: (url: string, seconds: number) => Promise<Buffer | null>;
  /** where a body take is usable (ugc-span.ts); swappable in tests */
  span?: (url: string, seconds: number) => Promise<Span>;
  /** what is said in a take, word by word */
  heard?: (u: string, assetId: string) => Promise<Array<{ text: string; start: number; end: number }>>;
  /** the moments of a talking template the word search missed, found by meaning (ugc-talk-ai.ts); swappable in tests */
  moments?: (words: Word[], beats: TalkBeat[], hits: BeatHit[], from: number) => Promise<BeatHit[]>;
  /** the earlier tries a later one replaced, by a model (null: not asked or no answer) */
  redos?: (words: Word[], beats: TalkBeat[], from: number, already: Array<[number, number]>) => Promise<Array<[number, number]> | null>;
  /** a take's quiet stretches, from its sound (ugc-quiet.ts); swappable in tests */
  quiet?: (url: string, seconds: number) => Promise<Quiet[] | null>;
  /** a take's mean brightness, 0-255; swappable in tests */
  luma?: (url: string) => Promise<number | null>;
  /** the checks on the finished file; null skips them (tests with a fake render) */
  verify?: ((file: string) => Promise<{ frames: number; leak: { ok: boolean; countin: number; end: number } }>) | null;
};
const run = (bin: string, args: string[], timeoutMs: number, maxBuffer = 1 << 20) => new Promise<Buffer>((resolve, reject) => {
  execFile(bin, args, { encoding: "buffer", maxBuffer, timeout: timeoutMs }, (err, stdout) => (err ? reject(err) : resolve(stdout as Buffer)));
});
const netIn = (url: string) => (/^https?:/.test(url) ? ["-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5", "-rw_timeout", "30000000"] : []);
/** Size as shown (a phone's sideways recording is turned upright), frame rate, length, whether it has sound. */
export async function probeTake(url: string): Promise<TakeProbe> {
  const raw = await run("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,width,height,avg_frame_rate,r_frame_rate:stream_side_data=rotation:stream_tags=rotate:format=duration", "-of", "json", url], 60_000);
  const p = JSON.parse(raw.toString()), v = (p.streams ?? []).find((s: any) => s.codec_type === "video");
  if (!v) throw new UgcError("ugc_unreadable", "That file has no picture in it");
  const rot = Math.abs(Number((v.side_data_list ?? []).map((s: any) => s.rotation).find((r: any) => r != null) ?? v.tags?.rotate ?? 0)) % 180;
  const [w, h] = rot === 90 ? [v.height, v.width] : [v.width, v.height];
  const rate = (s: string) => { const [n, d] = String(s ?? "").split("/").map(Number); return n > 0 && d > 0 ? n / d : 0; };
  const fps = rate(v.avg_frame_rate) || rate(v.r_frame_rate) || 30;
  return { w: Number(w), h: Number(h), fps: Math.min(240, fps), seconds: Number(p.format?.duration) || 0, hasAudio: (p.streams ?? []).some((s: any) => s.codec_type === "audio") };
}
async function takeSound(url: string, seconds: number): Promise<Float64Array> {
  const raw = await run("ffmpeg", ["-v", "error", "-nostdin", ...netIn(url), "-t", String(Math.ceil(seconds)), "-i", url, "-vn", "-ac", "1", "-ar", String(SYNC_RATE), "-f", "f32le", "-"], 5 * 60_000, 64 << 20);
  return Float64Array.from(new Float32Array(raw.buffer, raw.byteOffset, Math.floor(raw.byteLength / 4)));
}
async function ownVideo(sb: SupabaseClient, u: string, assetId: unknown, what: string) {
  if (!UUID.test(String(assetId ?? ""))) throw new UgcError("video_not_found", `Pick ${what}`, 404);
  const a = await sb.from("studio_assets").select("id,kind,name,object_key,status,probe").eq("id", assetId).eq("user_id", u).maybeSingle();
  if (a.error) throw a.error;
  if (!a.data || a.data.kind !== "video" || a.data.status === "deleted") throw new UgcError("video_not_found", `That ${what.replace(/^an? /, "")} is not in your library`, 404);
  if (a.data.status !== "ready") throw new UgcError("asset_not_ready", "The upload has not finished", 409);
  return a.data as { id: string; name: string; object_key: string; probe: any };
}
async function signed(sb: SupabaseClient, key: string, bucket = "studio-uploads", seconds = 3 * 3600): Promise<string> {
  const s = await sb.storage.from(bucket).createSignedUrl(key, seconds);
  if (s.error || !s.data?.signedUrl) throw new UgcError("source_missing", "The video could not be read", 502, true);
  return s.data.signedUrl;
}
/** Eight small frames spread over a take, side by side, each fitting a 224 px box (a portrait row stays small enough
 *  for a chat). Each is read by seeking, so a long or large file costs the same as a short one. */
export async function takeStrip(url: string, seconds: number, n = 8): Promise<Buffer | null> {
  if (!(seconds > 0)) return null;
  const ins: string[] = [], parts: string[] = [];
  for (let k = 0; k < n; k++) { ins.push(...netIn(url), "-ss", ((seconds * (k + 0.5)) / n).toFixed(2), "-i", url); parts.push(`[${k}:v]scale='if(gt(iw,ih),224,-2)':'if(gt(iw,ih),-2,224)',setsar=1[s${k}]`); }
  try { return await run("ffmpeg", ["-v", "error", "-nostdin", ...ins, "-filter_complex", `${parts.join(";")};${Array.from({ length: n }, (_, k) => `[s${k}]`).join("")}hstack=inputs=${n},format=yuvj420p[v]`, "-map", "[v]", "-frames:v", "1", "-q:v", "7", "-f", "image2pipe", "-c:v", "mjpeg", "-"], 90_000, 4 << 20); }
  catch { return null; }
}
const takeKey = (u: string, assetId: string, tpl: string) => `${u}/ugc/${assetId}.${tpl}.txt`;

/** Where the body starts in a take filmed along with the guide. Read once per take and template, then kept (the
 *  bucket takes text/plain, not JSON). A take too long to be an act-along take is not read at all. */
export async function readTake(sb: SupabaseClient, deps: UgcDeps, u: string, assetId: string, tpl: UgcTemplateFull): Promise<LineUp & { cached: boolean }> {
  const a = await ownVideo(sb, u, assetId, "a body take");
  const kept = await sb.storage.from(UGC_BUCKET).download(takeKey(u, assetId, tpl.id)).catch(() => null);
  if (kept && !kept.error && kept.data) { try { const d = JSON.parse(await kept.data.text()); if (d?.v === 1 && d.read) return { ...d.read, cached: true }; } catch { /* read again */ } }
  const seconds = Number(a.probe?.duration) || 0;
  if (seconds > UGC_LIMITS.timed_take_max_seconds) return { ok: false, code: "ugc_guide_not_heard", why: `A take filmed along with the guide is under ${UGC_LIMITS.timed_take_max_seconds / 60} minutes. Use this one as a free take, or trim it.`, cached: false };
  const url = await signed(sb, a.object_key);
  const x = await (deps.sound ?? takeSound)(url, Math.min(seconds || UGC_LIMITS.timed_take_max_seconds, UGC_LIMITS.timed_take_max_seconds) + 1);
  const read = lineUp(x, tpl.guide, bodySeconds(tpl));
  await sb.storage.from(UGC_BUCKET).upload(takeKey(u, assetId, tpl.id), Buffer.from(JSON.stringify({ v: 1, read, at: new Date().toISOString() })), { contentType: "text/plain", upsert: true }).catch(() => undefined);
  return { ...read, cached: false };
}

/** Who someone is to a skill: its owner, one of the creators it was shared with, or nobody. */
export async function skillRole(sb: SupabaseClient, skillId: string, u: string): Promise<"owner" | "creator" | null> {
  const s = await sb.from("studio_skills").select("user_id,state").eq("id", skillId).maybeSingle();
  if (s.error) throw s.error;
  if (!s.data || s.data.state === "removed") return null;
  if (s.data.user_id === u) return "owner";
  const m = await sb.from("studio_skill_members").select("status").eq("skill_id", skillId).eq("user_id", u).maybeSingle();
  if (m.error) throw m.error;
  return m.data?.status === "active" ? "creator" : null;
}

/** Everything about a body take that decides how it plays (owner, Dec 7 2026: "it should be smart"): whatever part of
 *  the guide is in it (lineUpPart) and where the person is set up (usableSpan). Read once per take and template, kept. */
export async function readBody(sb: SupabaseClient, deps: UgcDeps, u: string, assetId: string, tpl: UgcTemplateFull): Promise<{ seconds: number; line: PartLineUp | null; span: Span; cached: boolean }> {
  const a = await ownVideo(sb, u, assetId, "a body take");
  const seconds = Number(a.probe?.duration) || 0, key = `${u}/ugc/${assetId}.${tpl.id}.body.txt`;
  const kept = await sb.storage.from(UGC_BUCKET).download(key).catch(() => null);
  let before: { faces: Array<number | null>; quiet: Array<Quiet[] | null>; lumas: Array<number | null> } | null = null;
  if (kept && !kept.error && kept.data) { try { const d = JSON.parse(await kept.data.text()); if (d?.v === 2 && d.span) return { seconds, line: d.line ?? null, span: d.span, cached: true }; } catch { /* read again */ } }
  const url = await signed(sb, a.object_key);
  let line: PartLineUp | null = null;
  if (seconds > 0 && seconds <= UGC_LIMITS.timed_take_max_seconds) {
    const x = await (deps.sound ?? takeSound)(url, Math.min(seconds, UGC_LIMITS.timed_take_max_seconds) + 1);
    line = lineUpPart(x, tpl.guide, bodySeconds(tpl));
  }
  const span = await (deps.span ? deps.span(url, seconds) : usableSpan(url, seconds, { env: deps.env, log: deps.log, user: u }));
  await sb.storage.from(UGC_BUCKET).upload(key, Buffer.from(JSON.stringify({ v: 2, line, span, at: new Date().toISOString() })), { contentType: "text/plain", upsert: true }).catch(() => undefined);
  return { seconds, line, span, cached: false };
}
const lineOf = (l: PartLineUp | null): BodyLine => (l && l.ok === true ? (l as BodyLine) : null);

// ---------------------------------------------------------------------------------------------------
// The quote: everything that could fail is checked here, before any credit is reserved
// ---------------------------------------------------------------------------------------------------
const cleanFrame = (f: any): Framing => {
  const n = (v: unknown, d: number, lo: number, hi: number) => { const x = Number(v); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d; };
  return f && typeof f === "object" ? { cx: round2(n(f.cx, 0.5, 0, 1)), cy: round2(n(f.cy, 0.5, 0, 1)), zoom: round2(n(f.zoom, 1, 1, 4)) } : { cx: 0.5, cy: 0.5, zoom: 1 };
};
const isCentre = (f: any) => Math.abs((Number(f?.cx) || 0.5) - 0.5) < 0.001 && Math.abs((Number(f?.cy) || 0.5) - 0.5) < 0.001 && Math.abs((Number(f?.zoom) || 1) - 1) < 0.001;
const cleanLine = (v: unknown, max: number) => String(v ?? "").replace(/[\u0000-\u001f{}\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
export type UgcQuote = { tool: "ugc_video"; credits: number; options: Record<string, any>; summary: string };
/** The lines of this person's earlier videos with the template, newest first. A line belongs to its hook take: the
 *  same take over another body carries the same line, so videos made from `exceptHook` are left out. */
async function usedHooks(sb: SupabaseClient, u: string, tpl: string, exceptHook: string | null = null): Promise<string[]> {
  const r = await sb.from("studio_jobs").select("options,created_at").eq("user_id", u).eq("tool", "ugc_video").in("status", ["queued", "running", "done"]).order("created_at", { ascending: false }).limit(40);
  if (r.error) return [];
  const seen = new Set<string>();
  return (r.data ?? []).filter((j: any) => j.options?.template === tpl && (!exceptHook || j.options?.hook?.asset_id !== exceptHook)).map((j: any) => (Array.isArray(j.options?.hook_text) ? j.options.hook_text.join(" ") : "")).filter((l: string) => l && !seen.has(l) && !!seen.add(l));
}
export async function quoteUgc(sb: SupabaseClient, deps: UgcDeps, u: string, raw: any, who: { owner?: boolean; /** set only by a skill's own make route, after its access check */ skill?: string } = {}): Promise<UgcQuote> {
  const env = deps.env ?? process.env;
  if (!ugcEnabled(env)) throw new UgcError("ugc_off", "UGC Skills is not switched on yet", 503);
  const o = raw && typeof raw === "object" ? raw : {};
  const talk = await resolveTalk(sb, o.template);
  if (talk) { if (who.skill !== talk.row.skill_id) throw new UgcError("ugc_off", "Open this template from its skill", 403); return quoteTalk(sb, deps, u, o, talk.tt, talk.row); }
  const found = await resolveTemplate(sb, o.template);
  if (!found) throw new UgcError("ugc_no_template", "Pick a template", 404);
  const { tpl, row } = found;
  // a skill's template runs only through its skill (who pays and who may use it are the skill's), Clone8's through the switch
  if (row ? who.skill !== row.skill_id : !ugcOpen(env) && !who.owner) throw new UgcError("ugc_off", row ? "Open this template from its skill" : "UGC Skills is not open yet", 403);
  const fps = tpl.fps, bodyS = bodySeconds(tpl);
  const hook = await ownVideo(sb, u, o.hook?.asset_id, "a hook take"), body = await ownVideo(sb, u, o.body?.asset_id, "a body take");
  const hookLen = Number(hook.probe?.duration), bodyLen = Number(body.probe?.duration);
  if (!(hookLen > 0) || !(bodyLen > 0)) throw new UgcError("asset_not_inspected", "The video is still being checked", 409);
  if (Math.max(hookLen, bodyLen) > UGC_LIMITS.take_max_seconds) throw new UgcError("ugc_take_too_long", `A take can be up to ${UGC_LIMITS.take_max_seconds / 60} minutes long`);
  // the hook: the stretch the person chose (the whole take by default, up to the template's longest hook)
  const hIn = Math.max(0, Number(o.hook?.in) || 0);
  const hOut = Number(o.hook?.out) > hIn ? Math.min(Number(o.hook.out), hookLen) : Math.min(hookLen, hIn + tpl.hook.frames.max / fps);
  const frames = Math.round((hOut - hIn) * fps);
  if (frames < tpl.hook.frames.min) throw new UgcError("ugc_hook_too_short", `A hook needs at least ${round2(tpl.hook.frames.min / fps)} seconds`);
  if (frames > tpl.hook.frames.max) throw new UgcError("ugc_hook_too_long", `A hook can be up to ${round2(tpl.hook.frames.max / fps)} seconds; trim it`);
  // the line above the hook: optional; when given, the creator's own
  // the line over the hook: one piece of text (or two the person broke themselves); it is laid out as the render will
  // draw it, two balanced lines inside the safe width when one is too wide (owner, Dec 7 2026)
  let lines = (Array.isArray(o.hook_text) ? o.hook_text : String(o.hook_text ?? "").split(/\||\n/)).map((l: unknown) => cleanLine(l, HOOK_TEXT.max_chars)).filter(Boolean).slice(0, UGC_LIMITS.lines);
  if (lines.join(" ").length > HOOK_TEXT.max_chars) throw new UgcError("ugc_line_too_long", `Keep the line over your hook under ${HOOK_TEXT.max_chars} characters`);
  if (lines.length) {
    const c = hookCheck(lines.join(" "), tpl.reference_hooks, await usedHooks(sb, u, tpl.id, hook.id), undefined, await allowedLines(sb, tpl.id));
    if (!c.ok) throw new UgcError("ugc_hook_not_own", c.why, 409);
    const laid = hookLayout(tpl, lines, serverMeasure(env));
    if (!laid.ok) throw new UgcError("ugc_line_too_long", "This line is too long to read on a phone, even on two lines. Say it in fewer words.");
    lines = laid.lines;
  }
  // the body: Clone8 decides how it plays (the guide's sound if any of it is there, where the person is set up, the
  // screen's part or speed); a start the person set by hand is kept as a free take from there
  let fit: BodyFit, heard: number | null = null, framed: { cx: number; cy: number; zoom: number } | null = null;
  if (o.body?.start != null && o.body?.auto !== true && o.body?.timed !== true) {
    const from = Math.max(0, Number(o.body.start) || 0);
    const f = fitBody(tpl, { seconds: bodyLen }, { from, to: bodyLen }, null);
    if ("error" in f) throw new UgcError(f.error, f.why);
    fit = f;
  } else {
    const r = await readBody(sb, deps, u, body.id, tpl);
    const f = fitBody(tpl, { seconds: bodyLen }, r.span, lineOf(r.line));
    heard = r.line && r.line.ok === true ? (r.line as Extract<PartLineUp, { ok: true }>).match : null;
    framed = faceFrame(r.span.face_y, { w: Number(body.probe?.width) || 0, h: Number(body.probe?.height) || 0 }, tpl.body.creator_box);
    if ("error" in f) throw new UgcError(f.error, f.why);
    fit = f;
  }
  const start = fit.start, rate = fit.rate, timed = fit.how.startsWith("synced"), match = timed ? heard : null;
  const ending = cleanLine(String(o.ending ?? "").replace(/\|/g, " | "), UGC_LIMITS.ending_chars).replace(/ \| /g, "|");
  const seconds = round2((frames + fit.frames) / fps);
  return { tool: "ugc_video", credits: ugcCredits(env),
    options: { template: tpl.id, ...(row ? { skill_id: row.skill_id, skill_template: row.id } : {}),
      hook: { asset_id: hook.id, in: round2(hIn), frames, frame: cleanFrame(o.hook?.frame) },
      // the framing: the person's own when they moved it, else their face where Clone8 saw it
      body: { asset_id: body.id, timed, start: Math.round(start * 1e4) / 1e4, rate, match, frame: o.body?.frame && !isCentre(o.body.frame) ? cleanFrame(o.body.frame) : framed ?? cleanFrame(o.body?.frame) },
      fit: { screen_from: fit.screen_from, screen_speed: fit.screen_speed, frames: fit.frames, how: fit.how, note: fit.note },
      hook_text: lines, ending: ending || null, seconds, name: (lines.join(" ") || String(hook.name ?? "")).slice(0, 120) },
    summary: `${tpl.title} · ${Math.round(seconds)} s` };
}

// ---------------------------------------------------------------------------------------------------
// Hook examples (owner, Dec 8 2026): a skill's own short videos that show ways to open, kept on the skill
// (studio_skills.ugc_hook_examples) and shown by every hook section of its templates ("View hook examples").
// ---------------------------------------------------------------------------------------------------
export type HookExample = { id: string; title: string; line: string; why: string; key: string; poster_key: string | null; seconds: number };
/** A skill's hook examples; none when it has none (or before the column exists). */
export async function hookExamplesOf(sb: SupabaseClient, skillId: string | null | undefined): Promise<HookExample[]> {
  if (!skillId) return [];
  try {
    const r = await sb.from("studio_skills").select("ugc_hook_examples").eq("id", skillId).maybeSingle();
    const list = !r.error && Array.isArray((r.data as any)?.ugc_hook_examples) ? ((r.data as any).ugc_hook_examples as any[]) : [];
    return list.filter((x) => x && x.id && x.key).slice(0, 24).map((x) => ({ id: String(x.id), title: String(x.title ?? ""), line: String(x.line ?? ""), why: String(x.why ?? ""), key: String(x.key), poster_key: x.poster_key ? String(x.poster_key) : null, seconds: Number(x.seconds) || 0 }));
  } catch { return []; }
}
/** The lines a creator may use as they are with this template: its skill's hook examples'. */
async function allowedLines(sb: SupabaseClient, templateId: string): Promise<string[]> {
  const m = /^skill:([0-9a-f-]{36})$/i.exec(String(templateId ?? "")); if (!m) return [];
  try { const t = await sb.from("studio_skill_templates").select("skill_id").eq("id", m[1]).maybeSingle(); return (await hookExamplesOf(sb, (t.data as any)?.skill_id)).map((x) => x.line).filter(Boolean); } catch { return []; }
}

// ---------------------------------------------------------------------------------------------------
// The talking layout (ugc-talk.ts): the video follows what the creator says.
// Two parts (owner, Dec 8 2026): the HOOK, the creator talking with nothing else on screen, and the BODY, the
// creator talking through the steps while each step's clip shows above them. The hook may be its own take or simply
// the start of the body's; the body may be one take or several clips filmed one after another (a phone that cannot
// pause makes one file per step). Everything is joined in order, silences and false starts cut.
// ---------------------------------------------------------------------------------------------------
export type TalkTakeRead = { asset_id: string; name: string; seconds: number; w: number; h: number; face_y: number | null; /** mean brightness, 0-255 (for the look); null when not measured */ luma: number | null; role: "hook" | "body"; object_key: string };
/** A take's mean brightness (0-255) from up to 30 of its key frames: quick, whatever its length. */
export async function takeLuma(url: string): Promise<number | null> {
  try {
    const raw = await run("ffmpeg", ["-v", "error", "-nostdin", "-skip_frame", "nokey", ...netIn(url), "-i", url, "-an", "-vf", "scale=64:36,format=gray", "-fps_mode", "passthrough", "-frames:v", "30", "-f", "rawvideo", "-"], 90_000, 1 << 20);
    if (!raw.byteLength) return null;
    let sum = 0; for (let i = 0; i < raw.byteLength; i++) sum += raw[i];
    return round2(sum / raw.byteLength);
  } catch { return null; }
}
export type TalkRead = { takes: TalkTakeRead[]; words: Word[]; hits: BeatHit[]; /** earlier tries a later one replaced: cut */ redos: Array<[number, number]>; /** the first word of the body */ from: number; /** each take's quiet stretches, from its sound (null: not heard) */ quiet: Array<Quiet[] | null>; cached: boolean };
export const TALK_BODY_CLIPS_MAX = 12;
/** The takes a request names: the hook's (optional) and the body's, in the order filmed. */
export function talkTakeIds(o: any): { hook: string | null; body: string[] } {
  const id = (x: any) => String((x && typeof x === "object" ? x.asset_id : x) ?? "");
  const body = (Array.isArray(o?.body) ? o.body : o?.body ? [o.body] : o?.take ? [o.take] : Array.isArray(o?.asset_ids) ? o.asset_ids : []).map(id).filter((x: string) => UUID.test(x));
  const hook = id(o?.hook);
  return { hook: UUID.test(hook) && !body.includes(hook) ? hook : null, body: [...new Set<string>(body)].slice(0, TALK_BODY_CLIPS_MAX) };
}
/** The takes heard for a talking template: their words in order (tidied, names written the template's way), where
 *  each step starts in the body's words (by its usual words, then by meaning for what is left), and where the face
 *  is in an upright take. Read once per set of takes and template, then kept. */
export async function readTalk(sb: SupabaseClient, deps: UgcDeps, u: string, ids: { hook: string | null; body: string[] }, tt: TalkTemplate): Promise<TalkRead> {
  if (!ids.body.length) throw new UgcError("video_not_found", "Drop your body take", 404);
  const order = [...(ids.hook ? [{ id: ids.hook, role: "hook" as const }] : []), ...ids.body.map((id) => ({ id, role: "body" as const }))];
  const assets = [] as Array<Awaited<ReturnType<typeof ownVideo>>>;
  for (const x of order) assets.push(await ownVideo(sb, u, x.id, x.role === "hook" ? "your hook take" : "your body take"));
  const sig = createHash("sha1").update(`${order.map((x) => `${x.role}:${x.id}`).join("|")}|${tt.id}|${tt.beats.map((b) => b.id).join(",")}`).digest("hex").slice(0, 24), key = `${u}/ugc/talk/${sig}.txt`;
  const meta = (faces: Array<number | null>, lumas: Array<number | null> = []): TalkTakeRead[] => assets.map((a, k) => ({ asset_id: a.id, name: String(a.name ?? ""), seconds: Number(a.probe?.duration) || 0, w: Number(a.probe?.width) || 0, h: Number(a.probe?.height) || 0, face_y: faces[k] ?? null, luma: lumas[k] ?? null, role: order[k].role, object_key: a.object_key }));
  const kept = await sb.storage.from(UGC_BUCKET).download(key).catch(() => null);
  let before: { faces: Array<number | null>; quiet: Array<Quiet[] | null>; lumas: Array<number | null> } | null = null;
  if (kept && !kept.error && kept.data) { try { const d = JSON.parse(await kept.data.text()); if (d?.v === 5 && d.rules === TALK_RULES && Array.isArray(d.words) && Array.isArray(d.hits)) return { takes: meta(d.faces ?? [], d.lumas ?? []), words: d.words, hits: d.hits, redos: Array.isArray(d.redos) ? d.redos : [], from: Number(d.from) || 0, quiet: Array.isArray(d.quiet) ? d.quiet : [], cached: true }; 
    // (made under other rules: the words are cut again, but what was measured on the pictures and the sound does not
    //  depend on the rules and is kept: measuring a 4K take again took about 3 minutes on Dec 9 2026)
    if (d?.v === 5 && [d.faces, d.quiet, d.lumas].every((x) => Array.isArray(x) && x.length === assets.length)) before = { faces: d.faces, quiet: d.quiet, lumas: d.lumas };
  } catch { /* read again */ } }
  const words: Word[] = [], faces: Array<number | null> = [], quiet: Array<Quiet[] | null> = [], lumas: Array<number | null> = [];
  for (let k = 0; k < assets.length; k++) {
    const a = assets[k], seconds = Number(a.probe?.duration) || 0;
    if (!(seconds > 0)) throw new UgcError("asset_not_inspected", "The video is still being checked", 409);
    if (seconds > TALK.limits.take_max_s) throw new UgcError("ugc_take_too_long", `A take for this template can be up to ${TALK.limits.take_max_s / 60} minutes long`);
    const heard = deps.heard ? await deps.heard(u, a.id) : docWords(await wordsFor(sb, deps, u, a.id));
    for (const w of heard) words.push({ w: w.text, t0: round2(w.start), t1: round2(w.end), k });
    if (before) { quiet.push(before.quiet[k] ?? null); lumas.push(before.lumas[k] ?? null); faces.push(before.faces[k] ?? null); continue; }
    // where the take is really quiet: the dead space is cut there (they stop to read the next step, then go on)
    let url = "";
    try { url = await signed(sb, a.object_key); quiet.push(heard.length ? await (deps.quiet ? deps.quiet(url, seconds) : takeQuiet(url, seconds)) : null); } catch { quiet.push(null); }
    // how bright the take is: the look darkens each take to the same level
    lumas.push(url ? await (deps.luma ? deps.luma(url) : takeLuma(url)).catch(() => null) : null);
    // an upright take is cut to the wide box around the face
    let face: number | null = null;
    const w = Number(a.probe?.width) || 0, h = Number(a.probe?.height) || 0;
    if (h > w && w > 0 && url) { try { face = (await (deps.span ? deps.span(url, seconds) : usableSpan(url, seconds, { env: deps.env, log: deps.log, user: u }))).face_y ?? null; } catch { /* centred */ } }
    faces.push(face);
  }
  const tidy = tidyWords(words, tt.vocab), hookK = ids.hook ? 1 : 0, at = tidy.findIndex((w) => (w.k ?? 0) >= hookK), from = at < 0 ? tidy.length : at;
  // earlier tries a later one replaced: the plain rule for sentences broken off, then a model for the rest (a step
  // said again in other words). Kept with the reading, so the preview and the video are cut the same way.
  const broken = mergeRanges([...brokenOff(tidy), ...saidAgain(tidy)]), asked = await (deps.redos ?? ((w, b, f, al) => askRedos(w, b, f, al, { env: deps.env, log: deps.log, user: u })))(tidy, tt.beats, from, broken).catch(() => null);
  const redos = mergeRanges([...broken, ...(asked ?? [])]), skip = new Set<number>(); for (const [a, b] of redos) for (let i = a; i < b; i++) skip.add(i);
  let hits = findBeats(tidy, tt.beats, from, skip);
  if (hits.some((h) => h.word == null) && tidy.length - from > 4) hits = await (deps.moments ?? ((w, b, h, f) => askBeats(w, b, h, { env: deps.env, log: deps.log, user: u, from: f })))(tidy, tt.beats, hits, from);
  await sb.storage.from(UGC_BUCKET).upload(key, Buffer.from(JSON.stringify({ v: 5, rules: TALK_RULES, words: tidy, hits, redos, redo_by: asked ? "ai" : null, from, faces, quiet, lumas, at: new Date().toISOString() })), { contentType: "text/plain", upsert: true }).catch(() => undefined);
  return { takes: meta(faces, lumas), words: tidy, hits, redos, from, quiet, cached: false };
}
/** What the takes make, or why they cannot be used (said before anything is charged). */
export function talkCheck(r: TalkRead, tt: TalkTemplate): { ok: true; plan: TalkPlan } | { ok: false; code: string; why: string } {
  const L = TALK.limits, bodyWords = r.words.length - r.from;
  if (bodyWords < L.words_min) return { ok: false, code: "ugc_no_speech", why: bodyWords > 0 ? "There is hardly any talking in your body take. Talk through the steps, out loud, to the camera." : "No talking was heard in your body take. Check the sound, then film it again." };
  const plan = talkPlan(r.words, tt.beats, r.hits, { takes: r.takes.map((t) => t.seconds), vocab: tt.vocab, quiet: r.quiet, redos: r.redos });
  if (plan.seconds < L.speech_min_s) return { ok: false, code: "ugc_no_speech", why: `Only ${plan.seconds.toFixed(0)} seconds of talking were heard. Talk it through from your hook to the end.` };
  if (plan.seconds > L.video_max_s) return { ok: false, code: "ugc_take_too_long", why: `This comes out at ${Math.round(plan.seconds)} seconds. Keep it under ${L.video_max_s}: say it tighter.` };
  const clips = tt.beats.filter((b) => b.clip).length;
  if (clips && plan.clips.length < Math.ceil(clips / 2)) return { ok: false, code: "ugc_moments_missing", why: `Only ${plan.clips.length} of the ${clips} steps were heard in what you said. Say each step out loud (${plan.missing.slice(0, 4).join(", ")}${plan.missing.length > 4 ? ", ..." : ""}), in order.` };
  return { ok: true, plan };
}
const mins = (n: number) => (n >= 90 ? `${Math.floor(n / 60)} min ${Math.round(n % 60)} s` : `${Math.round(n)} s`);
/** In a sentence or two: what the takes make, and what was left out of them. */
export function talkNote(plan: TalkPlan, r?: TalkRead): string {
  const hook = plan.hook_s >= 1.5 ? `a ${Math.round(plan.hook_s)} s hook, then ` : "", own = r?.takes.some((t) => t.role === "hook"), n = r ? r.takes.filter((t) => t.role === "body").length : 1;
  const filmed = r ? r.takes.reduce((a, t) => a + t.seconds, 0) : plan.seconds + plan.cut_s;
  const also = [plan.retakes ? `${plan.retakes} false start${plan.retakes === 1 ? "" : "s"}` : "", plan.ums ? `${plan.ums} um${plan.ums === 1 ? "" : "s"}` : ""].filter(Boolean).join(" and ");
  const cut = plan.cut_s > 0.6 ? ` Cut from the ${mins(filmed)} you filmed: ${mins(plan.cut_s)} of dead space${also ? `, ${also}` : ""}.` : "";
  return `${Math.round(plan.seconds)} s: ${hook}${plan.found} of ${plan.of} points heard${n > 1 ? `, ${n} clips joined` : ""}${plan.hook_s < 1.5 && !own ? ". No hook before the first step" : ""}.${cut}`;
}
/** What the page shows for a set of takes: the plan it previews, the points ticked off, where the hook is. */
function talkFitView(r: TalkRead, plan: TalkPlan, look: TalkLook | null = null) {
  return { ok: true as const, note: talkNote(plan, r), seconds: plan.seconds, found: plan.found, of: plan.of, missing: plan.missing, points: plan.points, cut_s: plan.cut_s, retakes: plan.retakes, ums: plan.ums, cuts: plan.cuts, filmed_s: round2(r.takes.reduce((a, t) => a + t.seconds, 0)), hook_s: plan.hook_s,
    hook_in: r.takes.some((t) => t.role === "hook") ? "own" : plan.hook_s >= 1.5 ? "body" : "none", segs: plan.segs, open_until: plan.open_until, close_from: plan.close_from,
    clips: plan.clips.map((k) => ({ id: k.id, at: k.at, until: k.until, speed: k.speed })), captions: plan.captions,
    // the look: how much each take is darkened (its own brightness decides), for the page's preview
    takes: r.takes.map((t) => ({ asset_id: t.asset_id, role: t.role, seconds: t.seconds, frame: faceFrame(t.face_y, { w: t.w, h: t.h }, TALK.creator_box), ...(look ? { look_gain: lookGain(look, t.luma) } : {}) })) };
}
async function quoteTalk(sb: SupabaseClient, deps: UgcDeps, u: string, o: any, tt: TalkTemplate, row: SkillTemplateRow): Promise<UgcQuote> {
  const env = deps.env ?? process.env, ids = talkTakeIds(o);
  const r = await readTalk(sb, deps, u, ids, tt), c = talkCheck(r, tt);
  if (c.ok === false) throw new UgcError(c.code, c.why);
  // the line above the hook: optional; when given, the creator's own (or one of the skill's hook examples), and readable
  const open = cleanLine(Array.isArray(o.open_line) ? o.open_line.join(" ") : String(o.open_line ?? (Array.isArray(o.hook_text) ? o.hook_text.join(" ") : o.hook_text ?? "")).replace(/[|\n]/g, " "), HOOK_TEXT.max_chars);
  const first = r.takes[0];
  if (open) {
    const hc = hookCheck(open, tt.reference_hooks, await usedHooks(sb, u, tt.id, first.asset_id), undefined, await allowedLines(sb, tt.id));
    if (!hc.ok) throw new UgcError("ugc_hook_not_own", hc.why);
    if (!talkLine(open, serverMeasure(env)).ok) throw new UgcError("ugc_line_too_long", "This line is too long to read on a phone, even on two lines. Say it in fewer words.");
  }
  // the framing: the person's own when they moved it, else their face where Clone8 saw it
  const frames: Record<string, any> = o.frames && typeof o.frames === "object" ? o.frames : {};
  const takes = r.takes.map((t) => ({ asset_id: t.asset_id, role: t.role, frame: frames[t.asset_id] && !isCentre(frames[t.asset_id]) ? cleanFrame(frames[t.asset_id]) : faceFrame(t.face_y, { w: t.w, h: t.h }, TALK.creator_box) ?? cleanFrame(null) }));
  const body0 = r.takes.find((t) => t.role === "body")!;
  return { tool: "ugc_video", credits: ugcCredits(env),
    options: { template: tt.id, layout: "talk", skill_id: row.skill_id, skill_template: row.id, take: { asset_id: body0.asset_id }, talk: { hook: ids.hook, body: ids.body, takes, look: o.look === "none" ? "none" : talkLookOf(o.look) ?? tt.look ?? "none", sound: o.sound === "none" ? "none" : talkSoundOf(o.sound) ?? tt.sound ?? "none" }, open_line: open, close: o.close !== false,
      hook_text: open ? [open] : [], seconds: c.plan.seconds, frames: c.plan.frames, found: c.plan.found, of: c.plan.of, hook_s: c.plan.hook_s, note: talkNote(c.plan, r), name: (open || String(first.name ?? "")).slice(0, 120) },
    summary: `${tt.title} · ${Math.round(c.plan.seconds)} s` };
}
/** The moments with their clips' links signed for ffmpeg. */
async function talkBeatsSigned(sb: SupabaseClient, tt: TalkTemplate): Promise<TalkBeat[]> {
  const keys = tt.beats.map((b) => b.clip?.src).filter(Boolean) as string[];
  const s = keys.length ? await sb.storage.from(UGC_BUCKET).createSignedUrls(keys, 3 * 3600) : { data: [] as any[] };
  const url = new Map<string, string>(((s as any).data ?? []).filter((x: any) => x?.signedUrl).map((x: any) => [x.path, x.signedUrl]));
  return tt.beats.map((b) => (b.clip ? { ...b, clip: url.get(b.clip.src) ? { ...b.clip, src: url.get(b.clip.src)! } : null } : b));
}
async function runTalkJob(sb: SupabaseClient, deps: UgcDeps, job: Job, renew: (p: Record<string, any>) => Promise<void>, d: string): Promise<{ outputs: any[]; seconds: number; tpl: string }> {
  const env = deps.env ?? process.env, o = job.options ?? {}, u = job.user_id;
  const found = await resolveTalk(sb, o.template), ids = talkTakeIds(o.talk ?? o);
  if (!found || !ids.body.length) throw new UgcError("ugc_no_template", "Nothing to make");
  const tt = found.tt, order = { order: Date.parse(String((job as any).created_at ?? "")) || undefined };
  await renew({ stage: "reading", message: "Listening to your takes", stage_at: new Date().toISOString() });
  const r = await readTalk(sb, deps, u, ids, tt);
  const beats = await talkBeatsSigned(sb, tt);
  if (tt.beats.some((b) => b.clip) && !beats.some((b) => b.clip)) throw new UgcError("ugc_media_missing", "This template's screen clips are not in place yet", 503, true);
  const plan = talkPlan(r.words, beats, r.hits, { takes: r.takes.map((t) => t.seconds), vocab: tt.vocab, quiet: r.quiet, redos: r.redos });
  if (!(plan.frames > 0)) throw new UgcError("ugc_no_speech", "No talking was heard in your takes.");
  const framed: Record<string, any> = Object.fromEntries((Array.isArray(o.talk?.takes) ? o.talk.takes : []).map((t: any) => [String(t.asset_id), t.frame]));
  const takes = [];
  for (const t of r.takes) { const url = await signed(sb, t.object_key), p = await (deps.probe ?? probeTake)(url); takes.push({ file: url, size: { w: p.w, h: p.h }, fps: p.fps, hasAudio: p.hasAudio, frame: framed[t.asset_id] ?? o.take?.frame, luma: t.luma }); }
  // the look on the creator's picture: what was quoted (a job quoted before looks existed has none)
  const look = talkLookOf(o.talk?.look), sound = talkSoundOf(o.talk?.sound);
  const ass = join(d, "text.ass");
  await writeFile(ass, talkAss(plan, { open: String(o.open_line ?? ""), close: o.close === false ? "" : tt.close_line }, serverMeasure(env)));
  await renew({ stage: "making", message: "Putting your video together", stage_at: new Date().toISOString() });
  const out = join(d, "out.mp4");
  const args = talkArgs({ takes, plan, assFilter: assFilter(ass, env), target: out, look, sound });
  await cutGate(env).run(() => (deps.render ? deps.render(args) : ffmpeg(args, { timeoutMs: 15 * 60_000 }).then(() => undefined)), () => renew({ message: "In the queue" }).then(() => undefined), { ...order, quick: true });
  const verify = deps.verify === null ? null : deps.verify ?? (deps.render ? null : defaultVerify);
  if (verify) { const v = await verify(out); if (v.frames !== plan.frames) throw new UgcError("ugc_bad_output", `the video came out with ${v.frames} frames, not ${plan.frames}`, 500, true); }
  return { outputs: [{ index: 1, kind: "video", duration: plan.seconds, tool: "ugc_video", template: tt.id, layout: "talk", moments: plan.found, takes: r.takes.length, look: look ?? "none", sound: sound ?? "none" }], seconds: plan.seconds, tpl: tt.id };
}

// ---------------------------------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------------------------------
type Job = { id: string; user_id: string; lease_token: string; asset_id: string | null; options: any; credits_reserved: number; progress: any; attempts: number };
async function defaultVerify(file: string) {
  const n = await run("ffprobe", ["-v", "error", "-count_packets", "-select_streams", "v:0", "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", file], 60_000);
  return { frames: Number(n.toString().trim()), leak: guideLeak(await takeSound(file, 600)) };
}
export async function runUgcJob(sb: SupabaseClient, deps: UgcDeps, job: Job): Promise<string> {
  const env = deps.env ?? process.env, log = deps.log ?? ((l: string) => console.log(l));
  const o = job.options ?? {}, u = job.user_id;
  const renew = async (p: Record<string, any>) => {
    const r = await sb.rpc("studio_renew", { p_job: job.id, p_token: job.lease_token, p_progress: { ...(job.progress ?? {}), ...p } });
    if (r.error) throw r.error;
    if (r.data !== true) throw new UgcError("lease_lost", "lease lost");
    job.progress = { ...(job.progress ?? {}), ...p };
  };
  let dir: string | null = null;
  const t0 = Date.now();
  try {
    if (o.layout === "talk") {
      // the talking layout: one take, its own plan and render (runTalkJob); delivered and charged the same way
      dir = await mkdtemp(join(tmpdir(), "studio-ugc-"));
      const t = await runTalkJob(sb, deps, job, renew, dir), out = join(dir, "out.mp4"), still = join(dir, "out.jpg");
      let posterOk = true;
      try { await (deps.poster ?? makePoster)(out, still); } catch { posterOk = false; }
      const bytes = (await stat(out)).size, base = `${u}/${job.id}/${job.lease_token}/1`;
      const up = await sb.storage.from("studio-outputs").upload(`${base}.mp4`, await readFile(out), { contentType: "video/mp4", upsert: false });
      if (up.error) throw new UgcError("ugc_store_failed", String(up.error.message ?? up.error), 502, true);
      if (posterOk) { const p = await sb.storage.from("studio-outputs").upload(`${base}.jpg`, await readFile(still), { contentType: "image/jpeg", upsert: false }); if (p.error) posterOk = false; }
      const outputs = t.outputs.map((x) => ({ ...x, key: `${base}.mp4`, poster_key: posterOk ? `${base}.jpg` : undefined, bytes }));
      const charged = job.credits_reserved;
      await renew({ stage: "done", charged }).catch(() => undefined);
      const done = await sb.rpc("studio_complete", { p_job: job.id, p_token: job.lease_token, p_outputs: outputs, p_credits_charged: charged });
      if (done.error) throw done.error;
      recordEvent({ user_id: u, kind: "feature", name: "ugc_done", props: { job: job.id, template: t.tpl, layout: "talk", seconds: t.seconds, moments: t.outputs[0]?.moments, has_line: !!o.open_line, credits: charged } });
      log(`[ugc] made ${JSON.stringify({ job: job.id, template: t.tpl, layout: "talk", seconds: Math.round(t.seconds), run_s: Math.round((Date.now() - t0) / 1000), charged })}`);
      return "done";
    }
    const plain = (await resolveTemplate(sb, o.template))?.tpl ?? null;
    if (!plain || !o.hook?.asset_id || !o.body?.asset_id) throw new UgcError("ugc_no_template", "Nothing to make");
    const tpl = fitTemplate(plain, o.fit ?? null);
    dir = await mkdtemp(join(tmpdir(), "studio-ugc-"));
    const d = dir, order = { order: Date.parse(String((job as any).created_at ?? "")) || undefined };
    await renew({ stage: "reading", message: "Reading your takes", stage_at: new Date().toISOString() });
    const [hookA, bodyA] = [await ownVideo(sb, u, o.hook.asset_id, "a hook take"), await ownVideo(sb, u, o.body.asset_id, "a body take")];
    const [hookUrl, bodyUrl, screen] = [await signed(sb, hookA.object_key), await signed(sb, bodyA.object_key), await signed(sb, tpl.media.screen, UGC_BUCKET).catch(() => { throw new UgcError("ugc_media_missing", "This template's screen recording is not in place yet", 503, true); })];
    const probe = deps.probe ?? probeTake;
    const [hp, bp] = [await probe(hookUrl), await probe(bodyUrl)];
    const ass = join(d, "text.ass");
    await writeFile(ass, textAss(tpl, { hook_lines: Array.isArray(o.hook_text) ? o.hook_text : [], ending: o.ending ?? null, hook_frames: Number(o.hook.frames) }, serverMeasure(env)));
    await renew({ stage: "making", message: "Putting your video together", stage_at: new Date().toISOString() });
    const out = join(d, "out.mp4"), still = join(d, "out.jpg");
    const args = composeArgs({ tpl,
      hook: { file: hookUrl, size: { w: hp.w, h: hp.h }, fps: hp.fps, hasAudio: hp.hasAudio, frame: o.hook.frame, in: Number(o.hook.in) || 0, frames: Number(o.hook.frames) },
      body: { file: bodyUrl, size: { w: bp.w, h: bp.h }, fps: bp.fps, hasAudio: bp.hasAudio, frame: o.body.frame, start: Number(o.body.start) || 0, rate: Number(o.body.rate) > 0 ? Number(o.body.rate) : 1 },
      screen, screenFrom: Number(o.fit?.screen_from) || 0, screenSpeed: Number(o.fit?.screen_speed) || 1, assFilter: assFilter(ass, env), target: out });
    await cutGate(env).run(() => (deps.render ? deps.render(args) : ffmpeg(args, { timeoutMs: 15 * 60_000 }).then(() => undefined)), () => renew({ message: "In the queue" }).then(() => undefined), { ...order, quick: true });
    // the finished file must be what was planned: every frame there, and none of the guide's sounds in it
    const want = Number(o.hook.frames) + tpl.body.frames;
    const verify = deps.verify === null ? null : deps.verify ?? (deps.render ? null : defaultVerify);
    if (verify) {
      const v = await verify(out);
      if (v.frames !== want) throw new UgcError("ugc_bad_output", `the video came out with ${v.frames} frames, not ${want}`, 500, true);
      if (!v.leak.ok) throw new UgcError("ugc_guide_sound", "The guide's sound ended up in the video, so the body was not lined up right. Nothing was charged; try the take as a free one.", 409, false);
    }
    let posterOk = true;
    try { await (deps.poster ?? makePoster)(out, still); } catch { posterOk = false; }
    const bytes = (await stat(out)).size, base = `${u}/${job.id}/${job.lease_token}/1`;
    const up = await sb.storage.from("studio-outputs").upload(`${base}.mp4`, await readFile(out), { contentType: "video/mp4", upsert: false });
    if (up.error) throw new UgcError("ugc_store_failed", String(up.error.message ?? up.error), 502, true);
    if (posterOk) { const p = await sb.storage.from("studio-outputs").upload(`${base}.jpg`, await readFile(still), { contentType: "image/jpeg", upsert: false }); if (p.error) posterOk = false; }
    const seconds = round2(want / tpl.fps);
    const outputs = [{ index: 1, key: `${base}.mp4`, poster_key: posterOk ? `${base}.jpg` : undefined, kind: "video", bytes, duration: seconds, tool: "ugc_video", template: tpl.id, timed: o.body.timed === true }];
    const charged = job.credits_reserved; // the flat price that was quoted and reserved
    await renew({ stage: "done", charged }).catch(() => undefined);
    const done = await sb.rpc("studio_complete", { p_job: job.id, p_token: job.lease_token, p_outputs: outputs, p_credits_charged: charged });
    if (done.error) throw done.error;
    recordEvent({ user_id: u, kind: "feature", name: "ugc_done", props: { job: job.id, template: tpl.id, timed: o.body.timed === true, seconds, hook_s: round2(Number(o.hook.frames) / tpl.fps), has_line: (o.hook_text ?? []).length > 0, credits: charged } });
    log(`[ugc] made ${JSON.stringify({ job: job.id, template: tpl.id, timed: o.body.timed === true, seconds: Math.round(seconds), run_s: Math.round((Date.now() - t0) / 1000), charged })}`);
    return "done";
  } catch (e: any) {
    const code = e instanceof ClipsError ? e.code : "ugc_failed";
    if (code === "lease_lost") return code;
    const retry = e instanceof ClipsError ? e.retry : true;
    log(`[ugc] ${code} ${JSON.stringify({ job: job.id, detail: String(e?.message ?? e).slice(0, 200) })}`);
    const f = await studioFail(sb, { p_job: job.id, p_token: job.lease_token, p_reason: code, p_retry: retry, p_detail: String(e?.message ?? e).slice(0, 4000) });
    if (f.error) log(`[ugc] could not record the failure of ${job.id}: ${f.error.message}`);
    return code;
  } finally { if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}

/** One at a time by default (STUDIO_UGC_PARALLEL, at most 2): the render goes through the cutter shared with Clips,
 *  Captions, Split screen and Stunts. */
export function startUgcLoop(sbFn: () => SupabaseClient, deps: UgcDeps = {}, intervalMs = 8_000): NodeJS.Timeout | null {
  const env = deps.env ?? process.env;
  if (!ugcEnabled(env)) return null;
  const log = deps.log ?? ((l: string) => console.log(l));
  const worker = `ugc-${randomUUID()}`, max = Math.max(1, Math.min(2, Number(env.STUDIO_UGC_PARALLEL) || 1));
  const active = new Set<string>();
  let claiming = false;
  const tick = async () => {
    if (claiming || active.size >= max) return;
    claiming = true;
    try {
      const sb = sbFn();
      const room = await roomForAnother(env);
      if (!room.ok) return;
      const r = await claimJob(sb, "ugc_video", worker);
      if (r.error) throw r.error;
      const job = r.data as Job | null;
      if (!job || !job.id) return;
      active.add(job.id);
      const keep = setInterval(() => { sb.rpc("studio_renew", { p_job: job.id, p_token: job.lease_token, p_progress: job.progress ?? {} }).then(() => undefined, () => undefined); }, 4 * 60_000);
      withCostRun({ job_id: job.id, user_id: (job as any).user_id ?? null, tool: "ugc_video" }, () => runUgcJob(sb, { ...deps, log }, job)).then((s) => log(`[ugc] ${s} ${job.id}`)).catch((e) => log(`[ugc] crashed ${job.id} ${e?.message ?? e}`)).finally(() => { clearInterval(keep); active.delete(job.id); });
    } catch (e: any) { log(`[ugc] claim failed ${String(e?.message ?? e).slice(0, 200)}`); }
    finally { claiming = false; }
  };
  const t = setInterval(tick, intervalMs);
  setTimeout(tick, 33_000);
  return t;
}

// ---------------------------------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------------------------------
export function registerUgc(app: Express, h: Pick<LibraryHelpers, "sbFn" | "env" | "requireUser" | "fail" | "log"> & { isOwner: (req: any, sb: SupabaseClient) => Promise<boolean> }, deps: UgcDeps = {}): void {
  const gate = async (req: any, sb: SupabaseClient) => {
    if (!ugcEnabled(h.env) || (!ugcOpen(h.env) && !(await h.isOwner(req, sb)))) throw new UgcError("ugc_off", "UGC Skills is not open yet", 403);
  };
  /** The template a request names, if this person may use it: Clone8's behind the switch, a skill's for its owner and
   *  the creators it was shared with. */
  const templateFor = async (req: any, sb: SupabaseClient, u: string, id: unknown): Promise<UgcTemplateFull> => {
    if (!ugcEnabled(h.env)) throw new UgcError("ugc_off", "UGC Skills is not switched on yet", 503);
    const found = await resolveTemplate(sb, id);
    if (!found) throw new UgcError("ugc_no_template", "Pick a template", 404);
    if (found.row) { if (!(await skillRole(sb, (found.row as SkillTemplateRow).skill_id, u)) && !(await h.isOwner(req, sb))) throw new UgcError("ugc_no_template", "Pick a template", 404); }
    else await gate(req, sb);
    return found.tpl;
  };
  /** A skill's talking template, if the request names one this person may use; null for any other template. */
  const talkFor = async (req: any, sb: SupabaseClient, u: string, id: unknown): Promise<TalkTemplate | null> => {
    if (!ugcEnabled(h.env)) return null;
    const found = await resolveTalk(sb, id);
    if (!found) return null;
    if (!(await skillRole(sb, found.row.skill_id, u)) && !(await h.isOwner(req, sb))) throw new UgcError("ugc_no_template", "Pick a template", 404);
    return found.tt;
  };
  // The templates (layout, cues, guidance, short-lived links to the example, the guide and the screen recording) and the price.
  app.get("/api/studio/ugc/config", async (req, res) => {
    const u = h.requireUser(req, res); if (!u) return;
    try {
      const sb = h.sbFn(); await gate(req, sb);
      const keys = UGC_TEMPLATES.flatMap((t) => Object.values(t.media));
      const s = await sb.storage.from(UGC_BUCKET).createSignedUrls(keys, 6 * 3600);
      const url = new Map<string, string>(((s as any).data ?? []).filter((x: any) => x?.signedUrl).map((x: any) => [x.path, x.signedUrl]));
      res.json({
        price: { credits: ugcCredits(h.env) }, limits: UGC_LIMITS,
        templates: UGC_TEMPLATES.map((t) => ({
          id: t.id, title: t.title, line: t.line, size: t.size, fps: t.fps, hook: t.hook, body: t.body, guide: t.guide, body_seconds: round2(bodySeconds(t)),
          cues: t.cues, guidance: t.guidance, endings: t.endings, keyword: t.keyword,
          media: { screen: url.get(t.media.screen) ?? null, guide: url.get(t.media.guide) ?? null, example: url.get(t.media.example) ?? null, example_poster: url.get(t.media.example_poster) ?? null },
          ready: !!url.get(t.media.screen),
        })),
      });
    } catch (e) { h.fail(res, e); }
  });
  // A body take filmed along with the guide: where the body starts in it, or why it cannot be timed. Free to ask.
  app.post("/api/studio/ugc/take", async (req, res) => {
    const u = h.requireUser(req, res); if (!u) return;
    try {
      const sb = h.sbFn();
      const tpl = await templateFor(req, sb, u, req.body?.template);
      const t = await readTake(sb, { ...deps, env: h.env, log: h.log }, u, String(req.body?.asset_id ?? ""), tpl);
      const no = t.ok === true ? null : (t as NoLineUp);
      if (!t.cached) recordEvent({ user_id: u, kind: "feature", name: "ugc_take_read", props: { template: tpl.id, timed: t.ok, code: no?.code ?? null } });
      res.json(t.ok === true ? { timed: true, body_start_s: t.body_start_s, rate: t.rate, match: t.match } : { timed: false, why: no!.why, code: no!.code });
    } catch (e) { h.fail(res, e); }
  });
  // What is in a few takes, for whoever plans the video (the chat's AI through the connector): what is said and when,
  // where a hook could start and end, whether a body lines up with the guide, and on request a row of frames of one
  // take. Free to ask; the words are heard once per take and kept (the Captions tool's own store).
  app.post("/api/studio/ugc/takes", async (req, res) => {
    const u = h.requireUser(req, res); if (!u) return;
    try {
      const sb = h.sbFn();
      const talk = await talkFor(req, sb, u, req.body?.template);
      if (talk) {
        // a talking template: the hook's take (if it has its own) and the body's clips, heard together: what they make
        // and each point ticked off, or why they cannot be used
        const ids = talkTakeIds(req.body ?? {});
        if (!ids.body.length) throw new UgcError("video_not_found", "Give the asset ids of the body take");
        const d: UgcDeps = { ...deps, env: h.env, log: h.log };
        let talkFit: any;
        try { const r = await readTalk(sb, d, u, ids, talk), c = talkCheck(r, talk); talkFit = c.ok === false ? { ok: false, why: c.why } : talkFitView(r, c.plan, talk.look); }
        catch (e: any) { if (e instanceof UgcError && e.status < 500) talkFit = { ok: false, why: e.message }; else { talkFit = { ok: false, why: "These takes could not be heard just now. Try again in a moment." }; h.log(`[ugc] talk ${ids.body[0]}: ${String(e?.message ?? e).slice(0, 160)}`); } }
        recordEvent({ user_id: u, kind: "feature", name: "ugc_takes_read", props: { template: talk.id, takes: ids.body.length + (ids.hook ? 1 : 0), layout: "talk" } });
        return res.json({ takes: [{ asset_id: ids.body[0], talk: talkFit }], talk: talkFit, layout: "talk" });
      }
      const tpl = await templateFor(req, sb, u, req.body?.template);
      const ids = [...new Set<string>((Array.isArray(req.body?.asset_ids) ? req.body.asset_ids : []).map((x: unknown) => String(x)))].filter((x) => UUID.test(x)).slice(0, TAKES_AT_ONCE);
      if (!ids.length) throw new UgcError("video_not_found", "Give the asset ids of the takes to read");
      const look = ids.includes(String(req.body?.look ?? "")) ? String(req.body.look) : null;
      // the takes the page or the chat says are bodies (only those are read as one); without it, any take of 8 s or more
      const bodies = Array.isArray(req.body?.bodies) ? new Set<string>(req.body.bodies.map((x: unknown) => String(x))) : null;
      const d: UgcDeps = { ...deps, env: h.env, log: h.log }, fps = tpl.fps, bodyS = bodySeconds(tpl), hookMin = tpl.hook.frames.min / fps, hookMax = tpl.hook.frames.max / fps;
      const takes: any[] = []; let strip: string | null = null;
      for (const id of ids) {
        const a = await ownVideo(sb, u, id, "a take"), seconds = Number(a.probe?.duration) || 0;
        const row: any = { asset_id: a.id, name: a.name, seconds: round2(seconds), width: Number(a.probe?.width) || null, height: Number(a.probe?.height) || null, long_enough_for_body: seconds >= bodyS };
        if (seconds > 0 && seconds <= WORDS_MAX_SECONDS) {
          try {
            const words = d.heard ? await d.heard(u, id) : docWords(await wordsFor(sb, d, u, id));
            row.words = words.slice(0, 120).map((w) => ({ w: w.text, t0: round2(w.start), t1: round2(w.end) }));
            if (words.length) {
              const start = Math.max(0, words[0].start - 0.25), end = Math.min(seconds, words[words.length - 1].end + 0.3);
              row.hook_suggest = { start: round2(start), end: round2(Math.min(Math.max(end, start + hookMin), start + hookMax)), fits: end - start >= hookMin - 0.01 && end - start <= hookMax + 0.01 };
            }
          } catch (e: any) { row.words_note = "The words could not be heard just now."; h.log(`[ugc] words ${id}: ${String(e?.message ?? e).slice(0, 120)}`); }
        }
        // as a body: how Clone8 would play it (the part of the guide in it, where the person is set up, the fit), or why not
        const asBody = bodies ? bodies.has(id) : seconds >= 8;
        if (asBody && seconds > 0 && seconds <= UGC_LIMITS.take_max_seconds) {
          const r = await readBody(sb, d, u, id, tpl);
          const f = fitBody(tpl, { seconds }, r.span, lineOf(r.line));
          row.body_fit = "error" in f ? { ok: false, why: f.why } : { ok: true, how: f.how, note: f.note, start: f.start, rate: f.rate, screen_from: f.screen_from, screen_speed: f.screen_speed, seconds: round2(f.frames / fps),
            frame: faceFrame(r.span.face_y, { w: Number(a.probe?.width) || 0, h: Number(a.probe?.height) || 0 }, tpl.body.creator_box) };
          row.long_enough_for_body = !("error" in f);
          row.usable = { from: r.span.from, to: r.span.to, seen: r.span.how === "seen" };
          const l = r.line && r.line.ok === true ? (r.line as Extract<PartLineUp, { ok: true }>) : null;
          row.timed = l ? { timed: true, body_start_s: l.body_start_s, rate: l.rate, by: l.by } : { timed: false, why: r.line && r.line.ok === false ? (r.line as Extract<PartLineUp, { ok: false }>).why : "Too long to listen for the guide." };
        }
        if (id === look && seconds > 0) { const jpg = await (d.strip ?? takeStrip)(await signed(sb, a.object_key), seconds); strip = jpg ? jpg.toString("base64") : null; }
        takes.push(row);
      }
      recordEvent({ user_id: u, kind: "feature", name: "ugc_takes_read", props: { template: tpl.id, takes: takes.length, looked: !!look } });
      res.json({ takes, body_seconds: round2(bodyS), hook_seconds: { min: round2(hookMin), max: round2(hookMax), ideal: HOOK_IDEAL_S }, look, strip });
    } catch (e) { h.fail(res, e); }
  });
  // Is this hook line the person's own? Free to ask; the quote asks again.
  app.post("/api/studio/ugc/hook-check", async (req, res) => {
    const u = h.requireUser(req, res); if (!u) return;
    try {
      const sb = h.sbFn();
      const talk = await talkFor(req, sb, u, req.body?.template);
      if (talk) {
        const line = cleanLine(String(req.body?.text ?? "").replace(/[|\n]/g, " "), HOOK_TEXT.max_chars);
        if (!line) return res.json({ ok: true, why: "" });
        const laid = talkLine(line, serverMeasure(h.env)), fit = { lines: laid.lines, ok: laid.ok };
        const c = hookCheck(line, talk.reference_hooks, await usedHooks(sb, u, talk.id, UUID.test(String(req.body?.hook_asset_id ?? "")) ? String(req.body.hook_asset_id) : null), undefined, await allowedLines(sb, talk.id));
        return res.json({ ok: c.ok && fit.ok, why: !c.ok ? c.why : fit.ok ? "" : "This line is too long to read on a phone, even on two lines. Say it in fewer words.", note: c.note ?? null, fit });
      }
      const tpl = await templateFor(req, sb, u, req.body?.template);
      const raw = String(req.body?.text ?? "").split(/\||\n/).map((l) => cleanLine(l, HOOK_TEXT.max_chars)).filter(Boolean).slice(0, UGC_LIMITS.lines);
      const line = raw.join(" ");
      if (!line) return res.json({ ok: true, why: "" });
      // how it will be drawn: the lines and whether it reads on a phone (the page shows these exact breaks)
      const laid = hookLayout(tpl, raw, serverMeasure(h.env));
      const fit = { lines: laid.lines, ok: laid.ok && line.length <= HOOK_TEXT.max_chars };
      const c = hookCheck(line, tpl.reference_hooks, await usedHooks(sb, u, tpl.id, UUID.test(String(req.body?.hook_asset_id ?? "")) ? String(req.body.hook_asset_id) : null), undefined, await allowedLines(sb, tpl.id));
      res.json({ ok: c.ok && fit.ok, why: !c.ok ? c.why : fit.ok ? "" : "This line is too long to read on a phone, even on two lines. Say it in fewer words.", note: c.note ?? null, fit });
    } catch (e) { h.fail(res, e); }
  });
}
