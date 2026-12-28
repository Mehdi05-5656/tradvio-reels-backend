// Clip hooks, version 1 (docs/clipping-studio/PLAN.md §10; owner's "Yes, build it", Dec 6 2026). One impossible event,
// big and far away, in the sky or the skyline of a finished clip's first 3 seconds; the clip carries on as if nothing
// happened. The result is a NEW library file beside the clip; the clip itself is never changed.
//
// How one is made (every step is something the bake-off needed, docs/clipping-studio/BAKEOFF.md):
//   1. Is the clip a candidate, and what could happen in its sky? (free, before any price: clipIdeas)
//   2. The idea is screened against the rules (clip-hook-rules.ts) before a price is shown (quoteClipHook).
//   3. The clip's first 3 s are rendered as the viewer sees them, without captions, and sent to the routed engine
//      (clip-studio-engines.ts) with the realism instruction.
//   4. The take is finished so that the clip stays the original footage and only the event comes from the engine
//      (clip-hook-finish.ts). A take that redrew the scene, or shows no event, is made once more; a second failure
//      fails the job, which refunds it in full.
//   5. The clip is rendered again with the finished opening under its captions, a quiet sound under its own sound.
// A job of the instrument runner, like Cliffhanger (no migration): options.clip_hook holds the request. Every paid
// step is kept in the job's progress, so a restart resumes without paying for a take twice.
//
// Off until STUDIO_CLIP_HOOKS_ENABLED=true; until STUDIO_CLIP_HOOKS_OPEN=true only Studio admins can use it.
// NOT yet proven: no job has run through this file against the real database or the real engine (Dec 6 2026).
import { keptMarked, markAss } from "./clip-mark.js";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { firstOpeningCut, openingCuts } from "./opening-cut.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Express } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { applyAll, mainTrack, takeMedia, type CompositionDoc, type EditLayer, type VideoItem } from "./composition.js";
import { claudeBody } from "./claude-body.js";
import { ffmpeg, probeLocal } from "./studio-clips.js";
import { cutGate } from "./studio-capacity.js";
import { recordCost } from "./studio-costs.js";
import { isStudioAdmin } from "./studio-admin-auth.js";
import { checkUpload } from "./studio-limits.js";
import { creditValueFloor, logClaudeCost, type PlanLike } from "./studio-pricing.js";
import { RecastError, billedUsdOf, failureCode, isGenericFailure, isTransientFailure } from "./studio-recast.js";
import { compositionArgs, type MediaFacts } from "./studios-render.js";
import { clipWordsInRecording, hasAudio, speechFrom, textAss, wordsOnTimeline, type TWord } from "./studios-export.js";
import { fileOf, sceneCuts, windowDoc } from "./studios-gen-run.js";
import { finishHook, roomProbe, cameraOf, type FinishResult, type People, type Zone } from "./clip-hook-finish.js";
// the checks run in a worker thread of their own: on the server's thread they froze every request (Dec 8-10 2026)
import { finishHookOff, cameraOfOff, roomProbeOff } from "./clip-hook-thread.js";
import { peopleOutline } from "./clip-hook-people.js";
import { HOOK_KINDS, HOOK_SCENES, HOOK_TOUCH, HOOK_WIDE, isTouch, isWide, kindFits, surpriseFor, HOOK_SCREEN_SCHEMA, HOOK_SCREEN_SYSTEM, REFUSALS, cleanKinds, hookPrompt, ideasBrief, quickScreen, sceneOf, type HookCamera, type HookKind, type HookScene } from "./clip-hook-rules.js";
import { costUsd, credits as hookCredits, endpointOf, minutesOf, requestBody, routeFor, takeUsd } from "./clip-studio-engines.js";

type Env = Record<string, string | undefined>;
const on = (v: unknown) => /^(1|true|yes|on)$/i.test(String(v ?? ""));
export const clipHooksEnabled = (env: Env = process.env) => on(env.STUDIO_CLIP_HOOKS_ENABLED) && !!env.HIGGSFIELD_API_KEY && !!env.ANTHROPIC_API_KEY;
/** Open to every paying customer. Until then only Studio admins. */
export const clipHooksOpen = (env: Env = process.env) => clipHooksEnabled(env) && on(env.STUDIO_CLIP_HOOKS_OPEN);
/** The scenes hooks can be made for: sky always; rooms only when they are switched on (STUDIO_CLIP_HOOK_ROOMS) AND this
 *  server has proven it can finish them (`roomsReady` below; say so with the second argument). The app shows only the
 *  hooks of these scenes. */
export const clipHookScenes = (env: Env = process.env, ready: boolean = false): HookScene[] => HOOK_SCENES.filter((s) => s === "sky" || s === "person" || (ready && on(env.STUDIO_CLIP_HOOK_ROOMS)));
/** The hooks that can be chosen right now, in the catalog's order. */
export const clipHookKinds = (env: Env = process.env, ready: boolean = false): HookKind[] => cleanKinds([...HOOK_KINDS], clipHookScenes(env, ready));
export const HOOK_ENDPOINT = "clone8/clip-hook";
/** The name customers see. The owner's, Dec 7 2026: the feature is "Viral Hook" (the home card says "Add a Viral Hook"). Changed here only. */
export const HOOK_NAME = "Viral hook";
export class ClipHookError extends Error { constructor(public code: string, message: string, public status = 400) { super(message); } }
export const HOOK_LIMITS = { min_clip_seconds: 5, event_min: 12, event_max: 500, ideas_per_day: 20, tries: 2, keep_days: 30,
  /** how many times in 24 hours one clip may be tried and come out with no hook before it is set aside until tomorrow */ clip_fails_per_day: 2,
  /** tries before this moment are not counted: until then (Dec 9 2026 20:16 PT, backend 839cb5d) a clip with a moving camera failed through our finishing, not through the clip. The one customer who had tried by then must be able to try his clip again. */ clip_fails_since: Date.parse("2026-12-10T04:17:00Z") };
/** The outcomes of a hook that was TRIED and did not come out (takes were made and paid for by us; the person is not
 *  charged). Every other plain reason is a clip that did not fit, found before anything was spent. */
export const HOOK_TRIED_CODES = ["hook_take_rejected", "hook_engine_refused", "hook_engine_twice"];
const HOOK_OUR_FAULT = "something went wrong on our side";
/** Said for a clip that has been tried and failed `clip_fails_per_day` times in the last 24 hours. Owner, Dec 9 2026:
 *  "add the retry limit per clip". A failed try costs the person nothing and us up to two takes ($0.93), and nothing
 *  stopped the same clip being run again and again: the first customer ran one clip twice in five minutes. */
export const clipTriedWhy = (n: number) => `This clip did not take a hook in ${n} ${n === 1 ? "try" : "tries"} today. Pick another clip, or try this one again tomorrow.`;
/** How many times each clip was tried and came out with no hook in the last 24 hours (this person's own jobs). A try
 *  is one clip in one job, whatever the number of takes. A failure of ours ("something went wrong on our side") is
 *  not the clip's and is not counted. If the jobs cannot be read, nothing is counted: the limit never blocks by mistake. */
export async function clipFails(sb: SupabaseClient, u: string, now: number = Date.now()): Promise<Map<string, number>> {
  const out = new Map<string, number>(), add = (id: unknown) => { if (typeof id === "string" && id) out.set(id, (out.get(id) ?? 0) + 1); };
  try {
    const r: any = await (sb.from("studio_jobs").select("id,status,error_code,options,progress,created_at").eq("user_id", u).eq("tool", "instrument") as any).gte("created_at", new Date(Math.max(now - 24 * 3600_000, HOOK_LIMITS.clip_fails_since)).toISOString()).order("created_at", { ascending: false }).limit(200);
    for (const j of (r?.data ?? []) as any[]) {
      const ep = String(j?.options?.endpoint ?? ""); if (!ep.startsWith("clone8/clip-hook")) continue;
      if (j.options?.clip_hook_pack) { for (const it of (Array.isArray(j.progress?.items) ? j.progress.items : []) as any[]) if (it?.state === "failed" && (it.tried === true || (it.tried == null && it.why !== HOOK_OUR_FAULT))) add(it.asset_id); }
      else if (j.status === "failed" && HOOK_TRIED_CODES.includes(String(j.error_code))) add(j.options?.clip_hook?.asset_id);
    }
  } catch { /* not counted */ }
  return out;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const text = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

export type HookDeps = {
  /** tests only: say whether this server can finish room hooks, instead of asking it (roomsReady below) */ roomsReady?: boolean;
  /** rooms: who is in each frame of the clip's opening (clip-hook-finish.ts People). Default: the server's own model (clip-hook-people.ts). */ people?: People;
  env?: Env; fetch?: typeof fetch; log?: (l: string) => void; sleep?: (ms: number) => Promise<void>;
  run?: (args: string[], timeoutMs?: number) => Promise<unknown>; finish?: typeof finishHook; /** the camera's speed through the opening (clip-hook-finish.ts cameraOf) */ camera?: typeof cameraOf; sound?: (p: { text: string; seconds: number }) => Promise<Buffer | null>;
  ask?: (body: Record<string, any>, feature: string, user: string) => Promise<any>; cuts?: typeof sceneCuts; /** the camera cuts in a clip file's opening (opening-cut.ts) */ opening?: typeof openingCuts; probe?: typeof probeLocal; audio?: typeof hasAudio; gate?: <T>(work: () => Promise<T>, onWait: () => void) => Promise<T>;
};
const peopleOf = (d: HookDeps) => d.people ?? peopleOutline({ env: d.env });
/** Can room hooks be made here, right now? Never without the switch (STUDIO_CLIP_HOOK_ROOMS); with it, the server is
 *  asked to prove it once (clip-hook-finish.ts roomProbe: the people's outline answers, and this ffmpeg runs the room
 *  graph) and the answer is kept. A "no" is asked again after ten minutes, and its reason is in the log
 *  ("[clip-hook] rooms not ready: ..."). So a server that cannot finish a room hook never offers or sells one. */
let roomsProof: { at: number; ok: Promise<boolean> } | null = null;
export const ROOMS_ASK_AGAIN_MS = 10 * 60_000;
export async function roomsReady(deps: HookDeps = {}, env: Env = deps.env ?? process.env): Promise<boolean> {
  if (deps.roomsReady != null) return deps.roomsReady;
  if (!on(env.STUDIO_CLIP_HOOK_ROOMS)) return false;
  if (roomsProof && Date.now() - roomsProof.at > ROOMS_ASK_AGAIN_MS && !(await roomsProof.ok)) roomsProof = null;
  roomsProof ??= { at: Date.now(), ok: (deps.people ? roomProbe({ people: deps.people }) : roomProbeOff()).then((r) => { (deps.log ?? console.log)(`[clip-hook] rooms ${r.ok ? "ready" : `not ready: ${r.why}`}`); return r.ok; }, () => false) };
  return roomsProof.ok;
}
const runFf = (d: HookDeps) => d.run ?? ((args: string[], timeoutMs = 5 * 60_000) => ffmpeg(args, { timeoutMs }));
/** How long the look and the screen wait for the model. Both are asked while a person watches a spinner on the page,
 *  so they have a person's patience, not a job's. Until Dec 8 2026 they used the clip chooser's call
 *  (studio-clips.ts claudeJson: ten minutes an attempt, three attempts, nothing logged in between); that day a "More
 *  hooks" fit answered after 112 s where a look takes 13 s, and no log could say why (HOOKS_AFTER.md, second real
 *  job). Now: an attempt is given up after `attempt_ms`, it is asked `tries` times in all, every attempt that fails
 *  and every slow answer is in the log, and after the last one the person is told in plain words. */
export const LOOK_PATIENCE = { attempt_ms: 40_000, tries: 2, pause_ms: 1_500, slow_ms: 25_000 };
export const LOOK_FAILED = "This clip could not be checked just now. Try again in a moment.";
/** One structured answer from the model, with the patience above. */
export async function askModel(d: HookDeps, body: Record<string, any>, feature: string, user: string): Promise<any> {
  const env = d.env ?? process.env, key = env.ANTHROPIC_API_KEY, log = d.log ?? (() => undefined), pause = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  if (!key) throw new ClipHookError("hook_unknown", "That is not available yet", 404);
  for (let n = 1; ; n++) {
    const t0 = Date.now(); let status = 0, out: any = null;
    try {
      const r = await (d.fetch ?? fetch)("https://api.anthropic.com/v1/messages", { method: "POST", redirect: "error", signal: AbortSignal.timeout(LOOK_PATIENCE.attempt_ms),
        headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" }, body: claudeBody(body) });
      status = r.status; if (r.ok) out = await r.json();
    } catch { status = 0; }   // no answer in time, or the connection dropped
    const ms = Date.now() - t0;
    if (out) {
      logClaudeCost(d.log, feature, String(out?.model ?? body.model), out?.usage, user);
      if (n > 1 || ms > LOOK_PATIENCE.slow_ms) log(`[clip-hook] ask ${JSON.stringify({ feature, attempt: n, ms, slow: ms > LOOK_PATIENCE.slow_ms })}`);
      if (out?.stop_reason === "refusal") throw new ClipHookError("hook_look_refused", "This clip could not be read for a hook.", 422);
      try { return JSON.parse((out?.content ?? []).filter((b: any) => b?.type === "text").map((b: any) => b.text).join("")); } catch { status = -1; }   // an answer that is not the form asked for: asked once more
    }
    log(`[clip-hook] ask lost ${JSON.stringify({ feature, attempt: n, of: LOOK_PATIENCE.tries, status: status === 0 ? "no answer" : status === -1 ? "unreadable" : status, ms, ...(status === -1 ? { stop: out?.stop_reason ?? null, out_tokens: out?.usage?.output_tokens ?? null } : {}) })}`);
    if (n >= LOOK_PATIENCE.tries || !(status <= 0 || status === 429 || status >= 500)) throw new ClipHookError("hook_look_failed", LOOK_FAILED, 503);
    await pause(LOOK_PATIENCE.pause_ms);
  }
}
const ask = (d: HookDeps) => d.ask ?? ((body: Record<string, any>, feature: string, user: string) => askModel(d, body, feature, user));

// ---------------------------------------------------------------------------------------------------
// The clip
// ---------------------------------------------------------------------------------------------------
type Clip = { asset: { id: string; name: string | null; probe: any; collection_id: string | null; object_key: string }; project: { id: string; user_id: string; asset_id: string; source_key: string | null; doc: any; ai_doc: any; composition: any; composition_rev: number | null }; comp: CompositionDoc; seconds: number; title: string };
/** The clip and its editable project, or the plain reason a hook cannot be made on it. Nothing is charged for a no. */
/** Why a hook cannot be added to this clip, from what is stored about it (no look at the picture), or null when it can.
 *  The Viral Hook page asks this for a whole run at once, so a clip that cannot take a hook says why before it is
 *  ticked (studio-clip-hook-run.ts clipsCan); loadClip throws the same reason. */
// ---------------------------------------------------------------------------------------------------
// The face cam part of a split-screen clip (Dec 10 2026; docs/clipping-studio/STATUS.md, "Hooks on gameplay clips")
// ---------------------------------------------------------------------------------------------------
// WHY: a split-screen clip (a streamer's camera over the game) is not one picture, and the look turned every one of
// them down as "gameplay": 15 of the first 20 clips customers tried, every clip of two of the first three customers.
// But the camera part IS a room with a person in it. Cut out and treated as a clip of its own it went through the
// look, the engine and the room finishing unchanged, on three clips of three (clipping-studio-rnd/case-cam, $1.92).
// HOW: one rule says where that part is (facePart). The look judges that rectangle only, as a room. The job renders
// the whole opening, cuts the rectangle out for the engine at 1280x720 (the engine refuses other shapes at once: 1282
// and 1218 wide both came back "Generation failed" in ten seconds), finishes the take on it the room way, and lays
// the finished rectangle back over the whole opening. The game part is never sent anywhere and never changes.
export const FACE_NO_ROOM = "The camera part of this split screen shows no room to put a hook in.";
/** The hooks that happen to a person are not made on a split screen's camera part yet: said before anything is asked
 *  (the job would make them on the whole split picture, which nobody has tried). */
export const FACE_NO_PERSON = "Hooks on a person cannot be made on a split screen's camera yet.";
/** Which writing of the look's brief an answer was given under. 2 (Dec 10 2026): a game's picture is judged like a
 *  filmed one. A kept "no" from an older brief may have been a "no" for being a game: it is asked again, once. */
export const HOOK_BRIEF = 2;
export const HOOK_FACE = { /** a camera part under this share of the picture's height is too small to put anything behind */ min_share: 0.25, /** what the engine is sent */ send: { w: 1280, h: 720 } };
/** A rectangle of a clip's picture, in the pixels of a picture `of` wide and high. */
export type FacePart = { x: number; y: number; w: number; h: number; of: { w: number; h: number }; /** a split screen's camera part (the default), or the band a whole picture is shown in */ kind?: "face" | "band" };
/** Where a hook is made on a split-screen ("stacked") clip: the largest 16:9 rectangle inside its camera part, which
 *  lies across the top and is `divider` of the picture high (edit-render.ts layoutGraph, studio-live-clips.ts
 *  stackedLayout). null for every other clip, and for a camera part too small to work in. */
export function facePart(layout: any, canvas: { w?: number | null; h?: number | null } | null | undefined): FacePart | null {
  if (!layout || layout.type !== "stacked" || !(Array.isArray(layout.panes) ? layout.panes : []).some((x: any) => x?.role === "cam")) return null;
  const d = Number(layout.divider), W = Number(canvas?.w) || 1080, H = Number(canvas?.h) || 1920;
  if (!(d > 0 && d < 1)) return null;
  const down = (n: number) => Math.max(2, Math.floor(n / 2) * 2), camH = even(d * H);
  if (camH < HOOK_FACE.min_share * H) return null;
  const wide = down(W * 9 / 16); // how high 16:9 is across the whole width
  if (camH >= wide) return { x: 0, y: 0, w: down(W), h: wide, of: { w: W, h: H } };
  const w = Math.min(down(W), down(camH * 16 / 9));
  return { x: Math.floor((W - w) / 4) * 2, y: 0, w, h: down(camH), of: { w: W, h: H } };
}
/** The layout a clip is rendered with: its composition's own clip when there is one, else the edit file. */
const layoutOf = (p: any, comp?: CompositionDoc | null): any => (comp ? ((mainTrack(comp)?.items ?? [])[0] as any)?.clip?.layout : null) ?? p?.doc?.layout ?? p?.layout ?? null;
/** The recording a clip is cut from, as its composition knows it. */
const sourceOf = (comp?: CompositionDoc | null): { w: number; h: number } | null => { const it: any = comp ? (mainTrack(comp)?.items ?? [])[0] : null, m: any = it ? (comp!.media as any)?.[it.media] : null; return m && Number(m.width) > 0 && Number(m.height) > 0 ? { w: Number(m.width), h: Number(m.height) } : null; };
/** Where a hook is made on a clip that shows its whole picture as a band over a blurred fill of itself (the cutter's
 *  "fit": a game or a desktop in 16:9 on an upright frame; studio-clips.ts buildClipFilter): the largest 16:9 rectangle
 *  inside that band. The band is the recording scaled to the frame's width and laid in its middle. Only when the
 *  whole opening is shown that way (a clip can change between band and crop from shot to shot), and only a band at
 *  least HOOK_FACE.min_share of the height. Tested Dec 10 2026 on two bands (case-game): the hook is right, and small:
 *  the band is a third of the screen. The blurred fill is the original's and does not show the hook. */
export function bandPart(layout: any, canvas: { w?: number | null; h?: number | null } | null | undefined, src: { w: number; h: number } | null, seconds: number): FacePart | null {
  if (!layout || (layout.type !== "follow" && layout.type !== "fit") || !src || src.h / src.w >= 1.7) return null;
  const W = Number(canvas?.w) || 720, H = Number(canvas?.h) || 1280, segs: any[] = Array.isArray(layout.path) ? layout.path : [];
  const open = segs.filter((g) => Number(g?.start) < seconds + HOOK_OPENING.spare_s + 0.1 && Number(g?.end) > 0);
  if (!(layout.type === "fit" && !segs.length) && (!open.length || !open.every((g) => g?.mode === "fit"))) return null;
  const down = (n: number) => Math.max(2, Math.floor(n / 2) * 2), bh = even(W * src.h / src.w), by = Math.floor((H - bh) / 4) * 2;
  if (bh < HOOK_FACE.min_share * H || bh > H) return null;
  const wide = down(W * 9 / 16);
  if (bh >= wide) return { x: 0, y: by + Math.floor((bh - wide) / 4) * 2, w: down(W), h: wide, of: { w: W, h: H }, kind: "band" };
  const w = Math.min(down(W), down(bh * 16 / 9));
  return { x: Math.floor((W - w) / 4) * 2, y: by, w, h: down(bh), of: { w: W, h: H }, kind: "band" };
}
/** The part of a clip's picture a hook is made in, when the clip is not one picture edge to edge: a split screen's
 *  camera part (room hooks only, and only when rooms can be finished), else the band of a whole picture. */
const partOf = (p: any, comp: CompositionDoc | null | undefined, o: { rooms: boolean; seconds: number }): { face: FacePart | null; part: FacePart | null } => {
  const lay = layoutOf(p, comp), face = facePart(lay, comp?.canvas);
  if (face) return { face, part: o.rooms ? face : null };
  return { face: null, part: bandPart(lay, comp?.canvas, sourceOf(comp), o.seconds) };
};
/** ffmpeg: that rectangle of any rendering of the clip, at the size the engine is sent. */
export const faceCrop = (f: FacePart): string => { const r = (n: number, of: number) => (n / of).toFixed(6);
  return `crop=trunc(iw*${r(f.w, f.of.w)}/2)*2:trunc(ih*${r(f.h, f.of.h)}/2)*2:trunc(iw*${r(f.x, f.of.w)}/2)*2:trunc(ih*${r(f.y, f.of.h)}/2)*2,scale=${HOOK_FACE.send.w}:${HOOK_FACE.send.h}:flags=lanczos,setsar=1`; };
/** ffmpeg: the camera part of the whole opening as the engine's own S seconds, to the frame (no picture is laid over
 *  another here, so the server's ffmpeg loses no frame; the caller still measures what comes out). */
export const faceArgs = (whole: string, out: string, f: FacePart, S: number): string[] =>
  ["-v", "error", "-nostdin", "-y", "-i", whole, "-t", String(S), "-an", "-vf", `${faceCrop(f)},format=yuv420p`, "-c:v", "libx264", "-preset", "medium", "-crf", "14", "-g", "15", "-movflags", "+faststart", out];
/** ffmpeg: the finished camera part laid back over the whole opening, where it was cut from. The server's ffmpeg (5.1)
 *  drops the last frame of a render that lays one picture over another (HOOK_OPENING), so the last frame is held and
 *  the count is set: S seconds to the frame. */
export const layBackArgs = (whole: string, face: string, out: string, f: FacePart, size: { w: number; h: number }, S: number): string[] => {
  const k = size.w / f.of.w, e = (n: number) => Math.max(2, Math.round(n * k / 2) * 2), z = (n: number) => Math.round(n * k / 2) * 2;
  return ["-v", "error", "-nostdin", "-y", "-i", whole, "-i", face, "-filter_complex", `[1:v]scale=${e(f.w)}:${e(f.h)}:flags=lanczos,setsar=1[f];[0:v][f]overlay=${z(f.x)}:${z(f.y)}:eof_action=repeat,tpad=stop_mode=clone:stop_duration=1,fps=30,format=yuv420p[v]`,
    "-map", "[v]", "-frames:v", String(Math.round(S * 30)), "-an", "-c:v", "libx264", "-preset", "medium", "-crf", "14", "-g", "15", "-movflags", "+faststart", out];
};

export function clipCant(a: any, p: any, now: number = Date.now()): { code: string; message: string; status?: number } | null {
  if (!a || a.status !== "ready" || a.kind !== "video" || !a.object_key) return { code: "hook_clip_not_found", message: "That clip is not in your library", status: 404 };
  if (a.probe?.clip_hook) return { code: "hook_already", message: "This clip already has a hook. Add one to the original clip instead." };
  if (!p?.source_key || (p.source_expires_at && Date.parse(p.source_expires_at) < now))
    return { code: "hook_no_recording", message: "This clip's original recording is no longer kept (clips keep it for 30 days), so a hook cannot be added to it." };
  const seconds = Number(a.probe?.duration) || 0, need = routeFor("hook").seconds;
  if (seconds < HOOK_LIMITS.min_clip_seconds) return { code: "hook_too_short", message: `A hook needs a clip of at least ${HOOK_LIMITS.min_clip_seconds} seconds` };
  const firstCut = (Array.isArray(a.probe?.cuts) ? a.probe.cuts : []).map(Number).filter((t: number) => t > 0.2).sort((x: number, y: number) => x - y)[0];
  // a split-screen clip's stored cuts are mostly the game's: the look and the job find the camera part's own instead
  const split = !!facePart(layoutOf(p), { w: a.probe?.width, h: a.probe?.height });
  if (firstCut != null && firstCut < need + 0.2 && !split) return { code: "hook_cut", message: cutWhy(firstCut, need) };
  // the camera cut measured on the clip's own file (checkOpening): stored cuts are the framing's and can miss one
  // (only while it is still the file it was measured on: the editor replaces a clip's file and keeps its probe)
  const open = a.probe?.opening_cut_key === a.object_key ? a.probe?.opening_cut : undefined;
  if (typeof open === "number" && open < need + 0.2 && !split) return { code: "hook_cut", message: cutWhy(open, need) };
  return null;
}
const cutWhy = (t: number, need: number) => `This clip changes shot at ${t.toFixed(1)} s. A hook needs the first ${need} seconds in one shot.`;
/** Is the clip's opening one shot, measured on its own file? Asked before any price and before the free look.
 *  A clip's stored `probe.cuts` are where Clips' framing changes, not where the camera cuts, and they fold a shot under
 *  0.8 s into its neighbour: a clip that opened on a 0.4 s sliver of the shot before passed every check, was paid for,
 *  and only the job's own measurement refused it (Dec 15 2026, job 0c8221c9). Measured once per clip (a download and
 *  ffmpeg over three seconds) and kept on the asset as `probe.opening_cut` (the first cut, or null for none), which
 *  clipCant then reads for the page's tiles. A split-screen clip is skipped (its camera part is measured by the look).
 *  Anything failing here lets the clip through as before: the job still measures the opening before spending. */
export async function checkOpening(sb: SupabaseClient, deps: HookDeps, u: string, clip: Clip): Promise<void> {
  const need = routeFor("hook").seconds, probe: Record<string, any> = clip.asset.probe ?? {};
  if (facePart(layoutOf(clip.project), { w: probe.width, h: probe.height })) return;
  // kept with the file it was measured on: a clip saved again from the editor is a new file and is measured again
  let cut: number | null | undefined = probe.opening_cut_key === clip.asset.object_key && (probe.opening_cut === null || typeof probe.opening_cut === "number") ? probe.opening_cut : undefined;
  if (cut === undefined) {
    const dir = await mkdtemp(join(tmpdir(), "studio-clip-hook-open-"));
    try {
      const dl = await sb.storage.from("studio-uploads").download(clip.asset.object_key);
      if (dl.error || !dl.data) return;
      const file = join(dir, "clip.mp4"); await writeFile(file, Buffer.from(await dl.data.arrayBuffer()));
      const cuts = await (deps.opening ?? openingCuts)(file, need + 0.2);
      cut = firstOpeningCut(cuts);
      const next = { ...probe, opening_cut: cut, opening_cut_key: clip.asset.object_key, opening_cut_at: new Date().toISOString() };
      const up = await sb.from("studio_assets").update({ probe: next }).eq("id", clip.asset.id).eq("user_id", u);
      if ((up as any)?.error) (deps.log ?? console.log)(`[clip-hook] opening cut not kept ${JSON.stringify({ clip: clip.asset.id, detail: String((up as any).error?.message ?? (up as any).error).slice(0, 160) })}`);
      clip.asset.probe = next;
      (deps.log ?? console.log)(`[clip-hook] opening ${JSON.stringify({ clip: clip.asset.id, first_cut: cut, stored_first: Array.isArray(probe.cuts) ? probe.cuts[0] ?? null : null })}`);
    } catch (e: any) {
      (deps.log ?? console.log)(`[clip-hook] opening not measured ${JSON.stringify({ clip: clip.asset.id, detail: String(e?.message ?? e).slice(0, 160) })}`);
      return;
    } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
  }
  if (typeof cut === "number" && cut < need + 0.2) throw new ClipHookError("hook_cut", cutWhy(cut, need));
}
/** Said in the hook's outcome when both takes failed at the engine and it gave no reason either time. It says what
 *  happened and no more: on Dec 8 2026 such a pair was read as "the engine will not work on this clip" and the clip
 *  was going to be locked for a day, when the cause was our own file, one frame short (HOOK_OPENING below). */
/** Said before anything is spent, when the camera swings through nearly all of the opening (clip-hook-finish.ts
 *  fastFrames): nothing of a take can be lined up with a picture that never holds still. */
export const HOOK_MOVING = "The camera moves too fast through the start of this clip for a hook to be fitted in. Pick a clip that opens on a steadier shot. Nothing was charged.";
/** The same, as the free look says it on a clip's tile (nothing was asked for yet, so nothing about a charge). */
export const HOOK_MOVING_LOOK = "The camera moves too fast through the start of this clip for a hook to be fitted in.";
/** The most the writer may put out for one look, its thinking included (this model thinks before it answers, and what
 *  it thinks counts). It was 1,500 until Dec 10 2026: with the measured-camera wording a look on a panning clip used
 *  all 1,500 on thinking twice running and came back as half an answer ("unreadable", stop "max_tokens"), so the look
 *  failed and was paid for twice. An answer is about 300; the rest is room to think inside the look's own patience
 *  (LOOK_PATIENCE.attempt_ms). */
export const HOOK_LOOK_TOKENS = 4000;
/** The seconds of a clip the free look measures the camera over: the opening a hook is made on. */
export const HOOK_LOOK_SECONDS = 3;
export const HOOK_ENGINE_TWICE = "The engine failed on this clip twice and gave no reason. You can try it again";
export async function loadClip(sb: SupabaseClient, u: string, assetId: unknown): Promise<Clip> {
  if (!UUID.test(String(assetId ?? ""))) throw new ClipHookError("hook_clip_not_found", "That clip is not in your library", 404);
  const a = await sb.from("studio_assets").select("id,user_id,kind,status,object_key,name,probe,collection_id").eq("id", assetId).eq("user_id", u).maybeSingle();
  if (a.error) throw a.error;
  if (!a.data || a.data.status !== "ready" || a.data.kind !== "video" || !a.data.object_key) throw new ClipHookError("hook_clip_not_found", "That clip is not in your library", 404);
  if (a.data.probe?.clip_hook) throw new ClipHookError("hook_already", "This clip already has a hook. Add one to the original clip instead.");
  const p = await sb.from("studio_projects").select("id,user_id,asset_id,source_key,source_expires_at,doc,ai_doc,composition,composition_rev").eq("asset_id", assetId).eq("user_id", u).maybeSingle();
  if (p.error) throw p.error;
  const no = clipCant(a.data, p.data); if (no) throw new ClipHookError(no.code, no.message, no.status);
  const { compositionOf } = await import("./studio-studios.js");
  const comp = compositionOf(p.data as any), seconds = Number(a.data.probe?.duration) || 0;
  return { asset: a.data as any, project: p.data as any, comp, seconds, title: clipTitle(a.data) };
}
/** The name a clip goes by in a hook's outcome: its own title, else its file name without the ending. */
export const clipTitle = (a: { name?: string | null; title?: string | null; probe?: any } | null | undefined): string => text(a?.probe?.title ?? a?.title ?? a?.name ?? "Clip", 90).replace(/\.[a-z0-9]{2,4}$/i, "") || "Clip";

// ---------------------------------------------------------------------------------------------------
// Ideas (free): is the clip a candidate, where is its sky, what could happen there
// ---------------------------------------------------------------------------------------------------
export type Idea = { title: string; event: string; sound: string; /** which hook of the catalog this is (absent on ideas kept before Dec 7 2026) */ kind?: HookKind };
/** `scene` = what the writer found in the clip's first seconds; null when no hook fits it (then `candidate` is false). */
export type Ideas = { candidate: boolean; why: string; zone: Zone | null; ideas: Idea[]; scene: HookScene | null };
const clampZone = (z: any): Zone | null => {
  const c = (v: any, lo: number, hi: number) => Math.max(lo, Math.min(hi, Number(v)));
  if (!z || ![z.x0, z.y0, z.x1, z.y1].every((v) => Number.isFinite(Number(v)))) return null;
  // widened a little: the writer marks where the sky is, the event's smoke may drift past its edge
  const x0 = c(z.x0, 0, 1) - 0.05, y0 = c(z.y0, 0, 1) - 0.05, x1 = c(z.x1, 0, 1) + 0.05, y1 = c(z.y1, 0, 1) + 0.08;
  return x1 - x0 < 0.15 || y1 - y0 < 0.1 ? null : { x0: Math.max(0, x0), y0: Math.max(0, y0), x1: Math.min(1, x1), y1: Math.min(1, y1) };
};
/** The writer's answer made safe. THE SCENE RULES: an idea is kept only if its hook belongs to the scene the writer
 *  found, so an outdoor hook can never land on an indoor clip or the other way round, whatever the model wrote.
 *  (Answers kept before the scene existed carry `candidate` only: those were all open-sky clips.) */
export function cleanIdeas(raw: any, scenes: readonly HookScene[] = HOOK_SCENES): Ideas {
  const said = raw?.scene === "sky" || raw?.scene === "room" || raw?.scene === "person" ? (raw.scene as HookScene) : raw?.scene == null && raw?.candidate ? "sky" : null;
  const scene = said && scenes.includes(said) ? said : null;
  const ideas: Idea[] = (Array.isArray(raw?.ideas) ? raw.ideas : []).map((i: any) => ({ title: text(i?.title, 40), event: text(i?.event, HOOK_LIMITS.event_max), sound: text(i?.sound, 120), ...((HOOK_KINDS as readonly string[]).includes(i?.kind) ? { kind: i.kind as HookKind } : {}) }))
    .filter((i: Idea) => i.title && i.event.length >= HOOK_LIMITS.event_min && quickScreen(i.event).ok && (!i.kind || kindFits(i.kind, scene))).slice(0, 3);
  const zone = clampZone(raw?.zone), candidate = !!scene && !!zone && ideas.length > 0;
  return { candidate, why: text(raw?.why, 200), zone: candidate ? zone : null, ideas: candidate ? ideas : [], scene: candidate ? scene : null };
}
/** Where a clip's ideas are kept. An answer depends on what the writer was allowed to choose from, so each set of
 *  hooks keeps its own (v4 = the scene brief of Dec 7 2026; the plain name is the three-sky-hooks answer before it). */
const ideasKey = (u: string, assetId: string, kinds?: readonly HookKind[]) => `${u}/clip-hook/${assetId}/ideas${kinds ? `-v4-${createHash("sha1").update([...kinds].sort().join(",")).digest("hex").slice(0, 10)}` : ""}.txt`;
/** The look already kept for this clip (the one the Viral Hook page showed the person), or null: nothing is asked of
 *  the model and nothing is paid. A job that makes the hook picked on the page uses it, so the event made is the one
 *  that was shown, word for word, and the look is not paid for twice. */
export async function keptIdeas(sb: SupabaseClient, deps: HookDeps, u: string, assetId: string): Promise<Ideas | null> {
  const env = deps.env ?? process.env, scenes = clipHookScenes(env, await roomsReady(deps, env));
  const have = await sb.storage.from("studio-outputs").download(ideasKey(u, assetId, surpriseFor(assetId, scenes)));
  if (!have.data) return null;
  try { return cleanIdeas(JSON.parse(await have.data.text()), scenes); } catch { return null; }
}
/** A pan the free look lets through outdoors: the camera travels at least `min` and at most `max` of the picture's
 *  width (or height) over the opening. Under `min` it is a steady or drifting camera and the writer judges by eye, as
 *  before; over `max` nothing of the first view is left, and the writer's own rule turns it down. Tested Dec 10 2026:
 *  a pan of 0.57 took a hook four times out of four; one of 0.98 has no far thing left to place a hook by. */
export const HOOK_PAN = { min: 0.12, max: 0.8 };
/** The word for it in the log and in the kept answer: "pans", "fast", "steady", "turns away" (past HOOK_PAN.max, left to
 *  the writer's own rule) or "not measured". */
const saidOf = (cam: { travel?: [number, number] } | null | undefined, camera: HookCamera | null): string => camera?.kind ?? (!cam ? "not measured" : Math.max(cam.travel?.[0] ?? 0, cam.travel?.[1] ?? 0) > HOOK_PAN.max ? "turns away" : "steady");
/** What the measured camera means for the look: a pan, a swing too fast for an outdoor hook, or nothing to say. */
export function cameraKind(cam: { too_fast?: boolean; travel?: [number, number] } | null | undefined): HookCamera | null {
  if (!cam) return null;
  const [tx, ty] = cam.travel ?? [0, 0], share = Math.max(tx || 0, ty || 0), axis = (tx || 0) >= (ty || 0) ? "width" as const : "height" as const;
  if (cam.too_fast) return { kind: "fast", share, axis };
  return share >= HOOK_PAN.min && share <= HOOK_PAN.max ? { kind: "pans", share, axis } : null;
}
const asked = new Map<string, { day: string; n: number }>(); // per person per day; in memory, so it restarts with the server
/** Three far events for this clip, or why it is not a candidate. Kept, so a second look costs nothing. */
export async function clipIdeas(sb: SupabaseClient, deps: HookDeps, u: string, assetId: string, o: { fresh?: boolean; /** a run choosing its clips: not counted against the person's ideas for the day */ run?: boolean; /** the hooks the writer may choose from (a person's picks); none = every hook that can be made */ kinds?: readonly HookKind[] } = {}): Promise<Ideas> {
  const env0 = deps.env ?? process.env, scenes = clipHookScenes(env0, await roomsReady(deps, env0));
  const clip = await loadClip(sb, u, assetId);
  await checkOpening(sb, deps, u, clip);   // (a cut in the opening: said on the tile, before the look is paid for)
  // a split-screen clip is judged on its camera part alone (when this server can finish rooms: a hook there is a room
  // hook); a clip that shows its whole picture as a band is judged on the band
  const { face: stacked, part: face } = partOf(clip.project, clip.comp, { rooms: scenes.includes("room"), seconds: HOOK_LOOK_SECONDS }), partName = face ? (stacked ? "face" : "band") : null;
  // a person's picks are asked about as they are; with none, this clip's own list (the owner's four and a handful of
  // the other outdoor hooks that differs from clip to clip: surpriseFor)
  const picked = o.kinds ? cleanKinds([...o.kinds], scenes) : [], briefFor = (camera: HookCamera | null) => (picked.length ? ideasBrief(picked, scenes, { camera }) : ideasBrief(surpriseFor(clip.asset.id, scenes), scenes, { lead: true, camera }));
  if (stacked && face && picked.length && picked.every((k) => isTouch(k))) return { candidate: false, why: FACE_NO_PERSON, zone: null, ideas: [], scene: null };
  const key = ideasKey(u, clip.asset.id, briefFor(null).kinds);
  // A kept "no" from before the camera was measured (Dec 10 2026) may have been a "no" for a pan the finishing can now
  // follow: it is asked again, once (the new answer says the camera was measured). A kept "yes" stays.
  // A split-screen clip's answer from before its camera part was looked at alone (it says no `face`) was a "no" for
  // being a split screen: asked again, once. The same for a band clip's answer that does not say `band`, and for any
  // "no" given under an older writing of the brief (HOOK_BRIEF): it may have been a "no" for being a game.
  if (!o.fresh) { const have = await sb.storage.from("studio-outputs").download(key); if (have.data) { try { const j = JSON.parse(await have.data.text()), kept = cleanIdeas(j, scenes); if (face ? !!(j?.[partName!]) : kept.candidate || (j?.cam && Number(j?.brief) >= HOOK_BRIEF)) return kept; } catch { /* remake */ } } }
  const day = new Date().toISOString().slice(0, 10), c = asked.get(u);
  if (!o.run) {
    if (c && c.day === day && c.n >= HOOK_LIMITS.ideas_per_day) throw new ClipHookError("hook_ideas_limit", "That is enough ideas for today. Write your own, or come back tomorrow.", 429);
    asked.set(u, { day, n: c && c.day === day ? c.n + 1 : 1 });
  }
  const dir = await mkdtemp(join(tmpdir(), "studio-clip-hook-ideas-")); let looked = false;
  try {
    const dl = await sb.storage.from("studio-uploads").download(clip.asset.object_key);
    if (dl.error || !dl.data) throw new ClipHookError("hook_clip_not_found", "That clip could not be read", 404);
    const whole = join(dir, "clip.mp4"); await writeFile(whole, Buffer.from(await dl.data.arrayBuffer()));
    let file = whole;
    if (face) {
      file = join(dir, "face.mp4");
      await runFf(deps)(["-v", "error", "-nostdin", "-y", "-i", whole, "-t", String(HOOK_LOOK_SECONDS + 0.6), "-an", "-vf", `${faceCrop(face)},format=yuv420p`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", file], 2 * 60_000);
      // the camera part's own cuts (the clip's stored ones are mostly the game's): said now, as the job would before paying
      const cuts = stacked ? await (deps.cuts ?? sceneCuts)(file, HOOK_LOOK_SECONDS).catch(() => [] as number[]) : [];
      if (cuts.length) throw new ClipHookError("hook_cut", `This clip's camera changes shot at ${cuts[0].toFixed(1)} s. A hook needs the first ${HOOK_LOOK_SECONDS} seconds in one shot.`);
    }
    // the camera, measured on the clip (free): a slow pan is said to the writer as a fact, a fast swing too
    const cam = await (deps.camera ?? cameraOfOff)(file, HOOK_LOOK_SECONDS).catch(() => null), camera = cameraKind(cam), brief = briefFor(camera);
    (deps.log ?? console.log)(`[clip-hook] look camera ${JSON.stringify({ clip: clip.asset.id, travel: cam?.travel ?? null, fast_frames: cam?.fast_frames ?? null, fastest_px: cam?.fastest ?? null, said: saidOf(cam, camera), ...(face ? { [partName!]: [face.x, face.y, face.w, face.h] } : {}) })}`);
    const content: any[] = camera ? [{ type: "text", text: camera.kind === "pans" ? `Measured: the camera pans by about ${Math.round(camera.share * 100)} % of the picture's ${camera.axis} over these three seconds.` : "Measured: the camera swings fast through most of these three seconds." }] : [];
    for (const [k, at] of [0.2, 1.5, 2.8].entries()) {
      const still = join(dir, `s${k}.jpg`);
      await runFf(deps)(["-v", "error", "-nostdin", "-y", "-ss", at.toFixed(2), "-i", file, "-frames:v", "1", "-vf", "scale=512:-2", "-q:v", "5", still], 60_000);
      content.push({ type: "text", text: `Still at ${at.toFixed(1)} s` }, { type: "image", source: { type: "base64", media_type: "image/jpeg", data: (await readFile(still)).toString("base64") } });
    }
    content.push({ type: "text", text: "What is the scene (sky, room or none), where is its free background, and which hooks from the list for that scene fit this exact picture?" });
    const env = deps.env ?? process.env;
    const raw: any = await ask(deps)({ model: env.STUDIO_CLIP_HOOKS_MODEL || "claude-sonnet-5-5", max_tokens: HOOK_LOOK_TOKENS, system: brief.system, output_config: { format: { type: "json_schema", schema: brief.schema } }, messages: [{ role: "user", content }] }, "clip_hook_ideas", u);
    let out = cleanIdeas(raw, scenes);
    // on a camera part only a room hook can be made (the job cuts the part out for room hooks alone)
    if (stacked && face && out.candidate && out.scene !== "room") out = { candidate: false, why: FACE_NO_ROOM, zone: null, ideas: [], scene: null };
    // an outdoor hook cannot be fitted on a camera that swings through nearly all of the opening: the job would refuse
    // it before spending anything (hook_moving), so the look says so now, whatever the writer answered
    if (camera?.kind === "fast" && out.scene === "sky") out = { candidate: false, why: HOOK_MOVING_LOOK, zone: null, ideas: [], scene: null };
    // An idea of the writer's that our own word screen holds back used to vanish without a trace, and when it was the
    // only one the clip was stored as "no hook fits" under the writer's description of a perfectly good clip (Dec 8
    // 2026: every Geyser idea, on four clips). Now it is said in the log, and a look that lost ALL its ideas that way
    // is a look that failed: not kept, not counted against the person, and asked again next time.
    const held = (Array.isArray(raw?.ideas) ? raw.ideas : []).map((i: any) => ({ kind: typeof i?.kind === "string" ? i.kind : null, q: quickScreen(text(i?.event, HOOK_LIMITS.event_max)) })).filter((x: any) => !x.q.ok);
    if (held.length) {
      (deps.log ?? console.log)(`[clip-hook] ideas held back by the word screen ${JSON.stringify({ clip: clip.asset.id, held: held.map((x: any) => ({ kind: x.kind, class: x.q.cls })), kept: out.ideas.length })}`);
      if (!out.ideas.length && (raw?.scene === "sky" || raw?.scene === "room")) throw new ClipHookError("hook_look_failed", LOOK_FAILED, 503);
    }
    // the bucket takes text/plain, not JSON (studio-stunts.ts learned this on live)
    looked = true;
    await sb.storage.from("studio-outputs").upload(key, Buffer.from(JSON.stringify({ ...out, cam: { said: saidOf(cam, camera), travel: cam?.travel ?? null, fast_frames: cam?.fast_frames ?? null }, brief: HOOK_BRIEF, ...(face ? { [partName!]: [face.x, face.y, face.w, face.h] } : {}) })), { contentType: "text/plain", upsert: true }).catch(() => undefined);
    return out;
  } finally {
    // a look that gave no answer is not one of the person's looks for the day
    if (!looked && !o.run) { const n = asked.get(u); if (n && n.day === day && n.n > 0) asked.set(u, { day, n: n.n - 1 }); }
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------------------------------
// The screen and the quote
// ---------------------------------------------------------------------------------------------------
const screened = new Map<string, { allowed: boolean; cls: string; event: string; sound: string }>();
/** A typed idea against the rules: the quick word list first, then the model. Kept by its text, so the price on the
 *  button and the job that follows ask once. */
export async function screenEvent(deps: HookDeps, raw: string, u: string): Promise<{ event: string; sound: string }> {
  const t = text(raw, HOOK_LIMITS.event_max);
  if (t.length < HOOK_LIMITS.event_min) throw new ClipHookError("hook_event_required", "Say what should happen, in a sentence");
  const q = quickScreen(t); if (!q.ok) throw new ClipHookError("hook_refused", (q as any).reason, 422);
  const k = createHash("sha1").update(t.toLowerCase()).digest("hex");
  let s = screened.get(k);
  if (!s) {
    const env = deps.env ?? process.env;
    const out = await ask(deps)({ model: env.STUDIO_CLIP_HOOKS_SCREEN_MODEL || "claude-haiku-5-5", max_tokens: 500, system: HOOK_SCREEN_SYSTEM, output_config: { format: { type: "json_schema", schema: HOOK_SCREEN_SCHEMA } }, messages: [{ role: "user", content: [{ type: "text", text: `The idea: ${t}` }] }] }, "clip_hook_screen", u);
    s = { allowed: !!out?.allowed && out?.class === "ok", cls: String(out?.class ?? "near_person"), event: text(out?.event, HOOK_LIMITS.event_max), sound: text(out?.sound, 120) };
    if (screened.size > 2000) screened.clear();
    screened.set(k, s);
  }
  if (!s.allowed || s.event.length < HOOK_LIMITS.event_min) throw new ClipHookError("hook_refused", (REFUSALS as any)[s.cls] ?? REFUSALS.near_person, 422);
  const again = quickScreen(s.event); if (!again.ok) throw new ClipHookError("hook_refused", (again as any).reason, 422);
  return { event: s.event, sound: s.sound || "a distant rumble, far away" };
}

export type HookInput = { asset_id: string; project_id: string; event: string; sound: string; zone: Zone | null; title: string; from_ideas: boolean; /** the scene the event belongs to (absent = sky, as before Dec 7 2026) */ scene?: HookScene; /** a hook that is big by nature (clip-hook-rules.ts wide): its patch may take more of the picture */ wide?: boolean; /** a hook that happens to a person in the clip (clip-hook-rules.ts touch): the engine is told it is on them, not behind everyone */ touch?: boolean };
/** The price of one hook, and the job options. Throws a plain reason (and charges nothing) when the clip or the idea
 *  cannot be done. */
export async function quoteClipHook(sb: SupabaseClient, u: string, raw: any, plans: PlanLike[], o: { admin: boolean; env?: Env; deps?: HookDeps }) {
  const env = o.env ?? process.env, deps: HookDeps = { env, ...(o.deps ?? {}) };
  if (!clipHooksEnabled(env) || (!clipHooksOpen(env) && !o.admin)) throw new ClipHookError("hook_unknown", "That is not available yet", 404);
  const clip = await loadClip(sb, u, raw?.asset_id);
  await checkOpening(sb, deps, u, clip);
  if (!o.admin) { const n = (await clipFails(sb, u)).get(clip.asset.id) ?? 0; if (n >= HOOK_LIMITS.clip_fails_per_day) throw new ClipHookError("hook_clip_tried", clipTriedWhy(n), 429); }
  // one of our own ideas for this clip is already inside the rules and is sent as written; anything else is screened
  let kept: Ideas | null = null;
  const scenes = clipHookScenes(env, await roomsReady(deps, env)), all = surpriseFor(clip.asset.id, scenes);   // the set clipIdeas asks about for this clip when nobody picked
  for (const key of [ideasKey(u, clip.asset.id, all), ideasKey(u, clip.asset.id)]) { if (kept) break; try { const have = await sb.storage.from("studio-outputs").download(key); if (have.data) kept = cleanIdeas(JSON.parse(await have.data.text()), scenes); } catch { kept = null; } }
  const typed = text(raw?.event, HOOK_LIMITS.event_max), ours = kept?.ideas.find((i) => i.event === typed) ?? null;
  const ev = ours ? { event: ours.event, sound: ours.sound } : await screenEvent(deps, typed, u);
  // a typed idea is a far event (the screen only passes those): it needs a clip with open sky
  if (!ours && kept && kept.scene === "room") throw new ClipHookError("hook_no_sky", "Your own idea needs open sky, and this clip is indoors. Pick one of the ideas for this clip instead.");
  const scene: HookScene = ours ? kept?.scene ?? "sky" : "sky";
  const input: HookInput = { asset_id: clip.asset.id, project_id: clip.project.id, event: ev.event, sound: ev.sound, zone: kept?.zone ?? null, title: clip.title, from_ideas: !!ours, scene, ...(ours && isWide((ours as any).kind) ? { wide: true } : {}), ...(ours && isTouch((ours as any).kind) ? { touch: true } : {}) };
  const usd = costUsd("hook"), credits = hookCredits("hook", plans), r = routeFor("hook"), [m0, m1] = minutesOf("hook");
  return { tool: "instrument" as const, credits,
    options: { endpoint: HOOK_ENDPOINT, clip_hook: input, look_title: `${HOOK_NAME} · ${clip.title}`.slice(0, 120), usd, cost_usd: usd, priced_by: "table" as const, units: r.seconds, output: "video" as const, params: {}, inputs: {} },
    summary: `${HOOK_NAME} · first ${r.seconds} s · about ${m0 + 1}-${m1 + 2} min · not charged if it cannot be made`, floor: creditValueFloor(plans) };
}

// ---------------------------------------------------------------------------------------------------
// The job
// ---------------------------------------------------------------------------------------------------
type Job = { id: string; user_id: string; tool: string; lease_token: string; options: any; credits_reserved: number; progress: any; attempts: number; created_at?: string };
type Hooks = { renew: (p: Record<string, any>) => Promise<void>; fail: (code: string, retry: boolean, detail?: unknown) => Promise<string>;
  hf: (path: string, init?: RequestInit & { idempotency?: string }) => Promise<{ status: number; body: any }> };
const POLL_MS = 8_000, MAX_WAIT_MS = 25 * 60_000;
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
/** The size the take is made at: 720 on the short side, the clip's own shape. */
export function sendSize(w: number, h: number): { w: number; h: number } { const s = 720 / Math.min(w, h); return { w: even(w * s), h: even(h * s) }; }
/** The clip's composition with the finished opening laid over its first seconds (under the captions) and the hook's
 *  sound under the clip's own. Pure, so it is tested. */
export function withHook(comp: CompositionDoc, o: { seconds: number; key: string; w: number; h: number; sfx?: { key: string; seconds: number } | null }): CompositionDoc {
  const id = "hook1", layer: EditLayer = { id: "hook", tool: "restyle" as any, lane: 1e9, from: 0, to: o.seconds, gen: { take: id, versions: [] } };
  let c: CompositionDoc = { ...comp, media: { ...comp.media, [takeMedia(id)]: { key: o.key, bucket: "studio-outputs", seconds: o.seconds, width: o.w, height: o.h, fps: 30, has_audio: false } as any }, layers: [...(comp.layers ?? []), layer] };
  if (o.sfx) {
    c = { ...c, media: { ...c.media, hook_sfx: { key: o.sfx.key, bucket: "studio-outputs", seconds: o.sfx.seconds, width: 0, height: 0, fps: null, has_audio: true } as any } };
    c = applyAll(c, [{ op: "add_audio", media: "hook_sfx", at: 0.5, in: 0, out: Math.min(o.sfx.seconds, 4), gain: 0.32, duck: true } as any]);
  }
  return c;
}

/** What the making of one hook is given by the job that carries it: where its files go, the key that makes its engine
 *  requests safe to repeat, and its own state (`st`, kept by `renew`, which must merge what it is handed into `st`). */
export type MakeCtx = { user: string; job_id: string; created_at?: string; base: string; idem: string; input: HookInput; st: Record<string, any>;
  renew: (p: Record<string, any>) => Promise<void>; hf: Hooks["hf"] };
export type MadeHook = { asset_id: string; output: Record<string, any> };
/** The opening that is sent to the engine: exactly the route's seconds, to the frame.
 *  Dec 8 2026 (docs/clipping-studio/HOOKS_AFTER.md, "The real cause"): one clip failed 5 takes of 5 with a bare
 *  "Generation failed" inside ten seconds. Its opening was 89 frames (2.967 s), not 90. The engine's floor is 3.0 s
 *  (its own documents; and proven both ways: a clip that worked, cut to 89 frames, was refused in 9 s; the failing
 *  clip, filled to 90, came out). Why it was short: the server's ffmpeg (5.1) drops the last frame of any render that
 *  lays one picture over another, and a clip with a "whole picture over a blurred background" stretch ANYWHERE in it
 *  is rendered that way from its first frame. That is 906 of the 2,479 clips that could take a hook that day (36.5 %).
 *  `spare_s`: how much longer than the opening the window is cut, so the frame that is lost is never one of ours. */
export const HOOK_OPENING = { spare_s: 0.5, slack_s: 0.004 };
/** How long the window is cut: the opening and a little more, never past the clip's own end. */
export const windowSeconds = (S: number, clipSeconds: number): number => (clipSeconds > S ? Math.min(S + HOOK_OPENING.spare_s, clipSeconds) : S + HOOK_OPENING.spare_s);
/** ffmpeg: the first S seconds of the window at 30 frames a second and the engine's size, picture only. A window that
 *  is still short is filled by holding its last frame (tpad), so the file is never under S. */
export const openingArgs = (win: string, out: string, S: number, size: { w: number; h: number }): string[] =>
  ["-v", "error", "-nostdin", "-y", "-i", win, "-t", String(S), "-an", "-vf", `fps=30,tpad=stop_mode=clone:stop_duration=1,scale=${size.w}:${size.h}:flags=lanczos,setsar=1,format=yuv420p`, "-c:v", "libx264", "-preset", "medium", "-crf", "14", "-g", "15", "-movflags", "+faststart", out];
/** One hook on one clip, start to finish: the opening rendered, the take made and checked (once more if refused), the
 *  sound, the whole clip rendered again, a new library file beside the clip. Throws a ClipHookError with the plain
 *  reason when it cannot be made; charges nothing itself. */
export async function makeHook(sb: SupabaseClient, deps: HookDeps, c: MakeCtx): Promise<MadeHook> {
  const env = deps.env ?? process.env, log = deps.log ?? (() => undefined), sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const o: HookInput = c.input, route = routeFor("hook"), S = route.seconds, u = c.user, base = c.base, st = c.st, renew = c.renew, h = { hf: c.hf };
  const dir = await mkdtemp(join(tmpdir(), "studio-clip-hook-")), run = runFf(deps);
  try {
    if (!o?.asset_id || !o.event) throw new ClipHookError("hook_bad_request", "The hook's request is incomplete");
    // a room hook needs a server that can finish one (the switch, the people's outline, its ffmpeg): said here, before anything is spent
    // A hook on a person is never finished the room way, whatever scene its look said (before the "person" scene these
    // two were room hooks): the room way keeps people as filmed and erased a bird that landed inside the person.
    const touch = !!o.touch || isTouch((o as any).kind), room = (o.scene ?? "sky") === "room" && !touch;
    if (room && !(await roomsReady(deps, env))) throw new ClipHookError("hook_take_rejected", "Indoor hooks cannot be finished yet");
    const clip = await loadClip(sb, u, o.asset_id), p = clip.project, comp = clip.comp;
    const fetchTo = async (c: CompositionDoc, mid: string, file: string) => { const f = fileOf(p as any, c, mid); const dl = await sb.storage.from(f.bucket).download(f.key); if (dl.error || !dl.data) throw new RecastError("recast_source_gone", `could not read ${mid}`, true); await writeFile(file, Buffer.from(await dl.data.arrayBuffer())); };
    const factsFor = async (c: CompositionDoc, known: Record<string, MediaFacts> = {}) => {
      const used = new Set<string>([...(mainTrack(c)?.items ?? []).map((i: any) => i.media), ...(c.layers ?? []).filter((l) => l.gen.take).map((l) => takeMedia(l.gen.take!)), ...c.tracks.filter((t: any) => t.kind === "audio").flatMap((t: any) => t.items.map((i: any) => i.media))]);
      const facts: Record<string, MediaFacts> = { ...known };
      for (const mid of used) { if (facts[mid]) continue; const file = join(dir, `${mid.replace(/[^a-z0-9_-]/gi, "_")}.mp4`); await fetchTo(c, mid, file); const i = await (deps.probe ?? probeLocal)(file); facts[mid] = { path: file, w: i.w, h: i.h, fps: i.fps, has_audio: await (deps.audio ?? hasAudio)(file) }; }
      return facts;
    };

    // 1. the clip's first seconds as the viewer sees them, without captions, at the size the engine works at.
    // The opening must be S seconds to the frame: the engine refuses anything shorter at once, with a bare "Generation
    // failed" (HOOK_OPENING above says how it came out a frame short for a third of all clips). So the window is cut a
    // little longer than the opening, the opening is its first S seconds, a short window is filled by holding its last
    // frame, and what comes out is measured before it is sent.
    await renew({ stage: "preparing", message: "Reading the clip" });
    const L: EditLayer = { id: "hook", tool: "restyle" as any, lane: 1e9, from: 0, to: windowSeconds(S, clip.seconds), gen: { take: null, versions: [] } };
    const w = windowDoc(comp, L), facts = await factsFor(w), win = join(dir, "window.mp4"), baseFile = join(dir, "base.mp4");
    await run(compositionArgs({ ...w, media: comp.media }, facts, win, { level: -16 }).args, 3 * 60_000);
    // A room hook on a split-screen clip is made on its camera part, and any hook on a clip that shows its whole picture
    // as a band is made on the band: the whole opening is rendered at the clip's own size, the part is cut out of it
    // for the engine, and the finished part is laid back over it (step 4b).
    const parts = partOf(p, comp, { rooms: true, seconds: S }), face = parts.face ? (room ? parts.face : null) : parts.part, wholeFile = join(dir, "whole.mp4");
    const size = face ? { w: even(comp.canvas.w), h: even(comp.canvas.h) } : sendSize(comp.canvas.w, comp.canvas.h);
    await run(openingArgs(win, face ? wholeFile : baseFile, S, size), 2 * 60_000);
    if (face) await run(faceArgs(wholeFile, baseFile, face, S), 2 * 60_000);
    const sent = await (deps.probe ?? probeLocal)(baseFile), sentSeconds = Number(sent.vSeconds) || Number(sent.seconds) || 0;
    log(`[clip-hook] opening ${JSON.stringify({ job: c.job_id, clip: o.asset_id, seconds: r3(sentSeconds), window: r3(L.to), ...(face ? { [parts.face ? "face" : "band"]: [face.x, face.y, face.w, face.h] } : {}) })}`);
    if (sentSeconds < S - HOOK_OPENING.slack_s) throw new Error(`clip-hook: the opening came out at ${sentSeconds.toFixed(3)} s, under the ${S} s the engine needs; it was not sent`);
    const cuts = await (deps.cuts ?? sceneCuts)(baseFile, S).catch(() => [] as number[]);
    if (cuts.length) throw new ClipHookError("hook_cut", `This clip changes shot at ${cuts[0].toFixed(1)} s. A hook needs the first ${S} seconds in one shot.`);
    // The camera, measured on the opening before anything is spent (Dec 9 2026: the first customer clip that failed
    // swung down and back in its first second; four takes, $1.85, were refused one after the other and nothing said
    // why). Its speeds go to the finishing, which leaves the frames of a swing as filmed. A clip that swings through
    // nearly all of its opening is told so now. Outdoor clips only: a room take is lined up its own way.
    const cam = room ? null : await (deps.camera ?? cameraOfOff)(baseFile, S).catch(() => null);
    if (cam) log(`[clip-hook] camera ${JSON.stringify({ job: c.job_id, clip: o.asset_id, frames: cam.frames, fast_frames: cam.fast_frames, fastest_px: cam.fastest })}`);
    if (cam?.too_fast) throw new ClipHookError("hook_moving", HOOK_MOVING, 422);

    // 2-4. the take, checked and finished; made once more if the check refuses it
    const opening = join(dir, "opening.mp4"); let fin: FinishResult | null = null;
    for (let attempt = Number(st.attempt) || 1; attempt <= HOOK_LIMITS.tries; attempt++) {
      if (!st.request || st.attempt !== attempt) {
        const key = `${base}/base-${attempt}.mp4`;
        const up = await sb.storage.from("studio-outputs").upload(key, await readFile(baseFile), { contentType: "video/mp4", upsert: true }); if (up.error) throw up.error;
        const signed = await sb.storage.from("studio-outputs").createSignedUrl(key, 8 * 3600); if (signed.error || !signed.data?.signedUrl) throw new RecastError("recast_source_gone", "could not sign the clip's opening", true);
        await renew({ stage: "making", message: attempt === 1 ? "Making the hook" : "Making it once more", attempt, request: null });
        const r = await h.hf(`/${endpointOf("hook")}`, { method: "POST", body: JSON.stringify(requestBody("hook", signed.data.signedUrl, hookPrompt(o.event, o.scene ?? "sky", { touch }))), idempotency: `${c.idem}-hook-${attempt}` });
        if (![200, 201, 202].includes(r.status) || !r.body?.request_id) throw new RecastError("recast_rejected", `engine ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
        await renew({ request: String(r.body.request_id), attempt, submitted_at: Date.now() });
      }
      const started = Number(st.submitted_at) || Date.now(); let url: string | null = null, lost: string | null = null;
      for (;;) {
        if (Date.now() - started > MAX_WAIT_MS) throw new RecastError("recast_timeout");
        let q: { status: number; body: any };
        try { q = await h.hf(`/requests/${encodeURIComponent(st.request)}/status`, { method: "GET" }); } catch (e: any) { if (e instanceof RecastError && e.retry) { await sleep(POLL_MS); continue; } throw e; }
        const status = String(q.body?.status ?? "").toLowerCase();
        if (status === "completed") {
          if (!(st.booked ?? []).includes(st.request)) { // booked once, when the engine says it is done (it does not bill refused takes)
            const billed = billedUsdOf(q.body);
            recordCost({ job_id: c.job_id, user_id: u, tool: "instrument", provider: "higgsfield", product: endpointOf("hook"), source: "clip_hook_take", units: { seconds: S }, usd: billed ?? takeUsd("hook"), basis: billed != null ? "metered" : "list", ref: `higgsfield:${st.request}`, note: `attempt ${attempt}` });
            await renew({ booked: [...(st.booked ?? []), st.request] });
          }
          url = q.body?.video?.url ?? q.body?.videos?.[0]?.url ?? q.body?.output?.video?.url ?? null;
          if (!url) throw new RecastError("recast_bad_output", "completed without a video");
          break;
        }
        if (status === "nsfw") throw new ClipHookError("hook_engine_refused", "The engine refused this clip or this idea. Nothing was charged.", 422);
        if (["failed", "canceled", "cancelled", "error"].includes(status)) {
          // The engine failed the take and gave no reason about the clip ("Generation failed" and nothing else, or its
          // queue timed out). It does not bill a failed request, and the same take has gone through minutes later
          // (studio-recast.ts isGenericFailure), so this uses one of the hook's tries instead of ending it. A failure
          // about our account (balance, key) is not sent again. Dec 8 2026: the first real job from the page lost a
          // hook to one such failure on its first take (docs/clipping-studio/HOOKS_AFTER.md).
          const ours = (status === "failed" || status === "error") && failureCode(q.body) === "recast_failed", noReason = ours && isGenericFailure(q.body);
          if (ours && attempt < HOOK_LIMITS.tries && (noReason || isTransientFailure(q.body))) { lost = noReason ? "engine_failed" : "engine_busy"; break; }
          // The second take failed with no reason too, as the first did. The outcome says so plainly, and it is logged
          // with both requests so that a run of these can be looked into (the file we sent first: its frame count).
          if (noReason && (st.rejected ?? []).includes("engine_failed")) {
            log(`[clip-hook] engine failed twice ${JSON.stringify({ job: c.job_id, clip: o.asset_id, request: st.request })}`);
            throw new ClipHookError("hook_engine_twice", HOOK_ENGINE_TWICE, 422);
          }
          throw new RecastError("recast_failed", JSON.stringify(q.body).slice(0, 200));
        }
        await sleep(POLL_MS);
      }
      if (lost) {
        log(`[clip-hook] take lost ${JSON.stringify({ job: c.job_id, clip: o.asset_id, attempt, request: st.request, why: lost })}`);
        await renew({ request: null, attempt: attempt + 1, rejected: [...(st.rejected ?? []), lost] });
        continue;
      }
      const take = join(dir, `take-${attempt}.mp4`), dl = await (deps.fetch ?? fetch)(url, { signal: AbortSignal.timeout(300_000) });
      if (!dl.ok) throw new RecastError("recast_bad_output", `download ${dl.status}`, true);
      await writeFile(take, Buffer.from(await dl.arrayBuffer()));
      await renew({ stage: "finishing", message: "Fitting it into the clip" });
      fin = room
        ? await (deps.finish ? deps.finish(baseFile, take, opening, { seconds: S, scene: "room", ...(o.wide ? HOOK_WIDE : {}) }, { people: peopleOf(deps) })
          : deps.people ? finishHook(baseFile, take, opening, { seconds: S, scene: "room", ...(o.wide ? HOOK_WIDE : {}) }, { people: deps.people })
          : finishHookOff(baseFile, take, opening, { seconds: S, scene: "room", ...(o.wide ? HOOK_WIDE : {}) }))
        : await (deps.finish ?? finishHookOff)(baseFile, take, opening, { seconds: S, zone: touch ? HOOK_TOUCH.zone : o.zone ?? null, speeds: cam?.speeds ?? null });
      // a hook on a person that is there for only a moment is not a hook: refused, and a second take is asked for
      if (touch && fin.ok && !((Number((fin.stats as any)?.event_seconds) || 0) >= HOOK_TOUCH.min_event_s)) fin = { ok: false, reason: "faint", stats: fin.stats };
      log(`[clip-hook] finish ${JSON.stringify({ job: c.job_id, clip: o.asset_id, attempt, ...(touch ? { touch: true } : {}), ...fin })}`);
      if (fin.ok) break;
      if (attempt < HOOK_LIMITS.tries) await renew({ request: null, attempt: attempt + 1, rejected: [...(st.rejected ?? []), (fin as any).reason] });
    }
    if (!fin?.ok) throw new ClipHookError("hook_take_rejected", "The hook did not come out right twice (the scene changed, or nothing appeared), so it was not used. Nothing was charged.", 422);

    // 4b. a camera part's finished opening goes back where it was cut from; what comes out is measured, as the opening was
    let laid = opening;
    if (face) {
      laid = join(dir, "opening-whole.mp4");
      await run(layBackArgs(wholeFile, opening, laid, face, size, S), 2 * 60_000);
      const back = await (deps.probe ?? probeLocal)(laid), backSeconds = Number(back.vSeconds) || Number(back.seconds) || 0;
      if (backSeconds < S - HOOK_OPENING.slack_s) throw new Error(`clip-hook: the opening with its camera part laid back came out at ${backSeconds.toFixed(3)} s, under ${S} s; it was not used`);
    }

    // 5. the sound: never a reason to lose the hook
    let sfx: { file: string; key: string; seconds: number } | null = null;
    try {
      const make = deps.sound ?? (async (q: { text: string; seconds: number }) => { const { soundEffect } = await import("./studio-eleven.js"); return soundEffect({ env, fetch: deps.fetch, log } as any, { text: q.text, duration_seconds: q.seconds }); });
      const buf = env.ELEVENLABS_API_KEY || deps.sound ? await make({ text: o.sound || "a distant rumble, far away", seconds: 4 }) : null;
      if (buf?.length) {
        const file = join(dir, "hook_sfx.mp4"), mp3 = join(dir, "sfx.mp3"); await writeFile(mp3, buf);
        await run(["-v", "error", "-nostdin", "-y", "-i", mp3, "-vn", "-c:a", "aac", "-b:a", "128k", file], 60_000);
        sfx = { file, key: `${base}/sfx.mp3`, seconds: 4 };
        recordCost({ job_id: c.job_id, user_id: u, tool: "instrument", provider: "elevenlabs", product: "sound-generation", source: "clip_hook_sound", units: { seconds: 4 }, usd: 0.0079, basis: "estimated", note: "48 credits measured for 4 s in the bake-off" });
      }
    } catch (e: any) { log(`[clip-hook] no sound: ${String(e?.message ?? e).slice(0, 120)}`); }

    // 6. the whole clip again, the opening under its captions
    await renew({ stage: "rendering", message: "Putting the clip together" });
    const comp2 = withHook(comp, { seconds: S, key: `${base}/opening.mp4`, w: size.w, h: size.h, sfx: sfx ? { key: sfx.key, seconds: sfx.seconds } : null });
    const known: Record<string, MediaFacts> = { ...facts, [takeMedia("hook1")]: { path: laid, w: size.w, h: size.h, fps: 30, has_audio: false } };
    if (sfx) known.hook_sfx = { path: sfx.file, w: 0, h: 0, fps: null, has_audio: true };
    const media = await factsFor(comp2, known);
    let tw: TWord[] = [];
    const clipItem = (mainTrack(comp)?.items ?? []).find((i: any) => i.clip) as VideoItem | undefined;
    if (clipItem?.clip) {
      const { projectWords } = await import("./studio-editor.js");
      const wd = await projectWords(sb, u, p.id, p.asset_id).catch(() => null), ai = p.ai_doc ?? clipItem.clip;
      if (wd) tw = wordsOnTimeline(comp2, clipItem.media, clipWordsInRecording(wd.words as any, ai.trim.in, wd.keys, ((clipItem.clip as any).captions.fixes ?? []) as any));
    }
    const cv = await import("./studio-caption-video.js"), frame = { w: comp2.canvas.w, h: comp2.canvas.h }, filters: string[] = [];
    const cap: any = comp2.tracks.find((t) => t.kind === "captions");
    if (cap?.on && cap.style && tw.length) { const f = join(dir, "captions.ass"); await writeFile(f, cv.captionAss(tw as any, cv.cleanSettings({ style: cap.style, keywords: true, fillers: true, censor: !!cap.censor }), frame, env)); filters.push(cv.assFilter(f, env)); }
    const txt = textAss(comp2, frame, cv.serverMeasure(env)); if (txt) { const f = join(dir, "text.ass"); await writeFile(f, txt); filters.push(cv.assFilter(f, env)); }
    // a clip whose run was cheaper for carrying the Clone8 watermark keeps it (clip-mark.ts)
    if (keptMarked(p.source_key)) { const f = join(dir, "mark.ass"); await writeFile(f, markAss(frame, compositionArgs(comp2, media, "x").seconds)); filters.push(cv.assFilter(f, env)); }
    const out = join(dir, "out.mp4"), plan = compositionArgs(comp2, media, out, { speech: speechFrom(tw), assFilter: filters.length ? filters.join(",") : null });
    const gate = deps.gate ?? (<T>(work: () => Promise<T>, onWait: () => void) => cutGate(env).run(work, onWait, { order: c.created_at ? Date.parse(c.created_at) : undefined } as any));
    await gate(() => run(plan.args, 15 * 60_000), () => { renew({ message: "In the queue" }).catch(() => undefined); });

    // 7. a new library file beside the clip
    const bytes = (await stat(out)).size, limit = await checkUpload(sb, u, bytes);
    if (limit) throw new ClipHookError(limit.code, limit.message, limit.status);
    const info = await (deps.probe ?? probeLocal)(out), assetId = randomUUID(), key = `${u}/${assetId}.mp4`, posterKey = `${u}/assets/${assetId}.jpg`, still = join(dir, "poster.jpg");
    await run(["-v", "error", "-nostdin", "-y", "-ss", String(Math.min(1, info.seconds / 3)), "-i", out, "-frames:v", "1", "-vf", "scale=540:-2", "-q:v", "4", still], 60_000);
    const buf = await readFile(out);
    const up1 = await sb.storage.from("studio-uploads").upload(key, buf, { contentType: "video/mp4", upsert: false }); if (up1.error) throw up1.error;
    const pu = await sb.storage.from("studio-outputs").upload(posterKey, await readFile(still), { contentType: "image/jpeg", upsert: true });
    await sb.storage.from("studio-outputs").upload(`${base}/1.mp4`, buf, { contentType: "video/mp4", upsert: true });
    const ins = await sb.from("studio_assets").insert({ id: assetId, user_id: u, kind: "video", name: `${clip.title} (with hook).mp4`, object_key: key, bytes, status: "ready", collection_id: clip.asset.collection_id ?? null,
      probe: { ...(clip.asset.probe ?? {}), duration: r3(info.seconds), width: info.w, height: info.h, poster_key: pu.error ? undefined : posterKey, edited_from: { project_id: p.id, rev: p.composition_rev ?? 0, asset_id: clip.asset.id },
        clip_hook: { job_id: c.job_id, event: o.event, seconds: S, engine: route.engine, patch_peak_pct: fin.stats.patch_peak_pct, ai_label: true } } });
    if (ins.error) { await sb.storage.from("studio-uploads").remove([key]).catch(() => undefined); throw ins.error; }
    const outputs = [{ index: 1, key: `${base}/1.mp4`, poster_key: pu.error ? null : posterKey, kind: "video", duration: r3(info.seconds), tool: "instrument", endpoint: HOOK_ENDPOINT, title: `${clip.title} (with hook)`, asset_id: assetId, source_asset: clip.asset.id }];
    return { asset_id: assetId, output: outputs[0] };
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}

/** The job for one hook on one finished clip (the panel on a clip): made, then charged in full; any failure refunds. */
export async function runClipHookJob(sb: SupabaseClient, deps: HookDeps, job: Job, h: Hooks): Promise<string> {
  const log = deps.log ?? (() => undefined), u = job.user_id;
  const beat = setInterval(() => { h.renew({}).catch(() => undefined); }, 4 * 60_000);
  const st: Record<string, any> = { ...(job.progress ?? {}) };
  const renew = async (p: Record<string, any>) => { Object.assign(st, p); await h.renew(p); };
  try {
    const made = await makeHook(sb, deps, { user: u, job_id: job.id, created_at: job.created_at, base: `${u}/${job.id}/${job.lease_token}`, idem: job.id, input: job.options?.clip_hook, st, renew, hf: h.hf });
    const done = await sb.rpc("studio_complete", { p_job: job.id, p_token: job.lease_token, p_outputs: [made.output], p_credits_charged: job.credits_reserved });
    if (done.error) return "completion_unconfirmed";
    return "done";
  } catch (e: any) {
    if (e instanceof RecastError && e.code === "lease_lost") throw e;
    const code = e instanceof ClipHookError ? e.code : e instanceof RecastError ? e.code : "worker_error", retry = e instanceof RecastError ? e.retry : !(e instanceof ClipHookError);
    log(`[clip-hook] failed ${JSON.stringify({ job: job.id, code, retry, detail: String(e?.message ?? e).slice(0, 300) })}`);
    return h.fail(code, retry, e instanceof ClipHookError ? e.message : e);
  } finally { clearInterval(beat); }
}

// ---------------------------------------------------------------------------------------------------
// Routes: what the app needs before a job (the job itself is an ordinary instrument job: POST /api/studio/jobs)
// ---------------------------------------------------------------------------------------------------
/** What every hook route starts with: who is asking, and whether hooks are open to them; and how a route says no. */
export function hookRoutes(sbFn: () => SupabaseClient, deps: HookDeps = {}) {
  const env = deps.env ?? process.env;
  const fail = (res: any, e: any) => e instanceof ClipHookError ? res.status(e.status).json({ error: e.code, detail: e.message }) : (deps.log?.(`[clip-hook] route ${String(e?.message ?? e).slice(0, 200)}`), res.status(500).json({ error: "internal_error" }));
  const gate = async (req: any, res: any): Promise<string | null> => {
    const u = req.auth && "user_id" in req.auth ? req.auth.user_id : null; if (!u) { res.status(401).json({ error: "unauthorized" }); return null; }
    if (!clipHooksEnabled(env)) { res.status(503).json({ error: "tool_not_open", detail: "Hooks are not switched on yet" }); return null; }
    if (!clipHooksOpen(env) && !(await isStudioAdmin(req, sbFn(), env))) { res.status(503).json({ error: "tool_not_open", detail: "Hooks open soon" }); return null; }
    return u;
  };
  return { gate, fail, admin: (req: any) => isStudioAdmin(req, sbFn(), env) };
}
export function registerClipHook(app: Express, sbFn: () => SupabaseClient, deps: HookDeps = {}) {
  const { gate, fail } = hookRoutes(sbFn, deps);
  app.get("/api/studio/clip-hook/config", async (req: any, res: any) => {
    try { const u = await gate(req, res); if (!u) return; const { PLANS } = await import("./studio.js"); const r = routeFor("hook"), [m0, m1] = minutesOf("hook");
      const env = deps.env ?? process.env, ready = await roomsReady(deps, env);
      res.json({ name: HOOK_NAME, credits: hookCredits("hook", PLANS), seconds: r.seconds, minutes: [m0 + 1, m1 + 2], limits: { event_min: HOOK_LIMITS.event_min, event_max: HOOK_LIMITS.event_max }, scenes: clipHookScenes(env, ready), kinds: clipHookKinds(env, ready) }); } catch (e) { fail(res, e); }
  });
  app.post("/api/studio/clip-hook/ideas", async (req: any, res: any) => {
    try { const u = await gate(req, res); if (!u) return; const kinds = cleanKinds(Array.isArray(req.body?.kinds) ? req.body.kinds.slice(0, 3) : []);
      res.json(await clipIdeas(sbFn(), deps, u, String(req.body?.asset_id ?? ""), { fresh: req.body?.fresh === true, ...(kinds.length ? { kinds } : {}) })); } catch (e) { fail(res, e); }
  });
}
