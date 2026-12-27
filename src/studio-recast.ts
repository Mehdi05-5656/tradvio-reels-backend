// Clone8 Studio: the Recast runner. Takes a queued recast job, sends the person's video and a character
// reference to Higgsfield's platform API (Genjutsu motion transfer), polls until it is done, puts the
// original sound back (the full model returns silent video), stores the result in studio-outputs and
// charges the exact seconds. Runs inside the web service as a timer loop, like the intake loop: Higgsfield
// does the heavy work, we only wait. Nothing here is reachable from HTTP.
import { piecePresence, presenceOn, selection, shotsOf, verifyShots, type PresenceDeps } from "./studio-presence.js";
import { scrubText } from "./scrub-text.js";
import { recordCost, withCostRun } from "./studio-costs.js";
import { studioFail } from "./studio-fail.js";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { command } from "./video-render.js";
import { targetsPrompt } from "./studio-people.js";
import { PLANS, WINDOW, billableSeconds, quote, windowSeconds } from "./studio.js";
import { PREMIUM_MARGIN, RECAST_RESOLUTION, creditsForCost, higgsfieldCostPerSecond, higgsfieldListPerSecond, seedanceEditCostPerSecond, seedanceListPerSecond, studioCosts } from "./studio-pricing.js";
import { trendById, trendClipUrl } from "./studio-trends.js";
import { trendjackKeep, trendjackShots, trendjackSwapOptions } from "./studio-trendjack.js";
import { keepOriginalShots, type KeepRange, type KeepSegment, type RedoClip } from "./studio-keep-shots.js";
import { checkShots, checkClip, MISS_BELOW, MAX_REDO_SHOTS, type ShotCheck, type WhoShot } from "./studio-shot-check.js";
import { labAnchorFor } from "./studio-lab.js";
import { MAX_SECONDS, PIECE_SECONDS, MIN_SECONDS, JOIN_OVERLAP, MAX_SHOT_PIECES, ANCHOR_SECONDS, planPieces, refineJoins, shotPieces, planLongPath, planAnchor, anchorMode, lightPieceMax } from "./studio-longpath.js";
import { claimJob } from "./studio-leases.js";
import { cancelFal, directWhoClear, renderPad, RECASTPRO_SEND_MAX, isCopyrightRefusal, pollRecastPro, needsUpscale, recastProBody, recastProPlan, submitRecastPro, submitUpscale, swapFalDirect, type FalReq } from "./studio-swap-fal.js";
import { pictureEligibility } from "./studio-likeness.js";
export { MAX_SECONDS, PIECE_SECONDS, MIN_SECONDS, JOIN_OVERLAP, MAX_SHOT_PIECES, ANCHOR_SECONDS, planPieces, refineJoins, shotPieces, planLongPath, planAnchor, anchorMode, lightPieceMax };

export const HF_BASE = "https://api.higgsfield.ai";
export const MODELS = { full: "higgsfield/genjutsu/motion-transfer/v1.0", light: "higgsfield/genjutsu-light/motion-transfer/v1.0" } as const;
/** The Genjutsu suite shares one runner. Recast and Trend are motion transfer (the reference image performs the video);
 *  Swap is object swap (the reference replaces the person or thing in the person's own video, scene kept); Restyle redraws
 *  the video in a Higgsfield preset style. Light variants use the first 15 s and keep the source audio. */
export type SuiteTool = "recast" | "swap" | "restyle" | "trend";
export const SUITE_TOOLS: SuiteTool[] = ["recast", "swap", "restyle", "trend"];
export const ENDPOINTS: Record<SuiteTool, { full: string; light: string | null }> = {
  recast: { full: "higgsfield/genjutsu/motion-transfer/v1.0", light: "higgsfield/genjutsu-light/motion-transfer/v1.0" },
  trend: { full: "higgsfield/genjutsu/motion-transfer/v1.0", light: "higgsfield/genjutsu-light/motion-transfer/v1.0" },
  swap: { full: "higgsfield/genjutsu/object-swap/v1.0", light: "higgsfield/genjutsu-light/object-swap/v1.0" },
  restyle: { full: "higgsfield/genjutsu/restyle/v1.0", light: null },
};
export function endpointFor(tool: SuiteTool, model: "full" | "light"): string {
  const e = ENDPOINTS[tool] ?? ENDPOINTS.recast;
  return (model === "light" && e.light) || e.full;
}
/** What the swap model is told when the person wrote nothing. */
export const SWAP_DEFAULT_PROMPT = "Replace the person in the video with the character in the reference image. Keep the background, camera, framing, lighting, motion and audio exactly as in the source video.";
export const LONG_ENDPOINT = "bytedance/seedance-2.5/video-edit";
/** Added when a still of the character from an already rendered piece is sent as the last reference. */
export const ANCHOR_PROMPT = "The last reference image is a still of this same character from another part of this video: keep the face, hair, skin, outfit and proportions identical to it, and ignore its background.";
export const LONG_PROMPT = "Replace the person in the video with the character from the reference image, keeping their exact pose, gestures, clothing colours, lip movements and timing. Keep the room, furniture, camera framing, camera cuts, lighting, on-screen text and everything else exactly as they are.";
const POLL_MS = 10_000, MAX_WAIT_MS = 40 * 60_000, OUTPUT_LIMIT = 268_435_456;
/** How long one job may wait on the renderer (STUDIO_RECAST_MAX_WAIT_MIN, at least 5; 40 minutes unless set). */
function maxWaitMs(env?: Record<string, string | undefined>): number {
  const m = Number(env?.STUDIO_RECAST_MAX_WAIT_MIN ?? process.env.STUDIO_RECAST_MAX_WAIT_MIN);
  return Number.isFinite(m) && m >= 5 ? m * 60_000 : MAX_WAIT_MS;
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The early preview (STUDIO_EARLY_PREVIEW): "on" for everyone, off when unset or "off", or a comma list of account ids
 *  (the owner first, Dec 17 2026). */
export function earlyPreviewOn(env: Record<string, string | undefined>, userId?: string | null): boolean {
  const v = String(env.STUDIO_EARLY_PREVIEW ?? "").trim().toLowerCase();
  if (v === "on") return true;
  if (!v || v === "off") return false;
  return !!userId && v.split(",").map((x) => x.trim()).includes(String(userId).toLowerCase());
}
/** A long-path part kept as filmed has no render to fetch (studio-presence.ts). */
const KEPT = "kept";
export type RecastDeps = {
  /** Shot changes inside the first seconds of a file (ffmpeg in production; tests inject one). */
  sceneCuts?: (path: string, within: number) => Promise<number[]>;
  fetch?: typeof fetch; env?: Record<string, string | undefined>; log?: (line: string) => void; sleep?: (ms: number) => Promise<void>;
  /** What Higgsfield says this exact request costs our account, in USD (its estimate endpoint); null when it has no answer. */
  estimateUsd?: (path: string, body: Record<string, any>) => Promise<number | null>;
  now?: () => number; mux?: (output: string, source: string, target: string, seconds?: number) => Promise<void>; probeSeconds?: (path: string) => Promise<number>; poster?: (video: string, target: string) => Promise<void>;
  prescale?: (source: string, target: string, maxSeconds?: number, startSeconds?: number) => Promise<void>;
  /** Joins rendered pieces into one picture track (ffmpeg in production; tests inject one). */
  concat?: (pieces: string[], target: string) => Promise<void>;
  /** Holds a too-short shot's last frame until it is `seconds` long, and cuts a rendered piece back to its shot. */
  pad?: (source: string, target: string, seconds: number) => Promise<void>;
  trim?: (source: string, target: string, seconds: number) => Promise<void>;
  /** Which long-path parts show a picked person (studio-presence.ts; a vision call in production, tests inject one). */
  presence?: (sb: SupabaseClient, deps: PresenceDeps, job: { id: string; user_id: string }, video: string, pieces: Array<{ start: number; end: number }>, sel: ReturnType<typeof selection> & {}, cuts?: number[]) => Promise<any>;
  /** After the render: doubtful shots checked against the source (studio-presence.ts verifyShots; tests inject one). */
  verify?: (sb: SupabaseClient, deps: PresenceDeps, job: { id: string; user_id: string }, result: string, source: string, shots: Array<[number, number]>, sel: ReturnType<typeof selection> & {}) => Promise<{ restore: Array<[number, number]>; answers: any[] }>;
  /** How much the picture changes frame to frame, as [seconds, score] (ffmpeg's scene score; tests inject one). */
  motion?: (path: string, within: number) => Promise<Array<[number, number]>>;
  /** One still from a video at `at` seconds (the character reference taken from the first finished piece). */
  frame?: (video: string, target: string, at: number) => Promise<void>;
  /** Joins pieces into one picture track, blending over `blends[i]` seconds into piece i (0 = a hard cut). */
  join?: (pieces: string[], blends: number[], target: string) => Promise<void>;
  /** Brings a render to exactly `seconds` (cut back when long, picture stretched when a little short); see fitClip. */
  fit?: (source: string, target: string, seconds: number, keepAudio?: boolean) => Promise<void>;
  /** Puts a Trendjack template's kept shots back from the template after the swap, and the shots made again in
   *  (studio-keep-shots.ts). */
  keepShots?: (swap: string, template: string, ranges: KeepRange[], target: string, clips?: RedoClip[]) => Promise<KeepSegment[]>;
  /** Scores each shot a Trendjack template's named person is in (studio-shot-check.ts); a shot made again, the same way. */
  shotCheck?: (swap: string, template: string, shots: WhoShot[]) => Promise<ShotCheck[]>;
  clipCheck?: (clip: string, template: string, shot: WhoShot) => Promise<number | null>;
  probeTracks?: (path: string) => Promise<{ v_start: number | null; v_seconds: number | null; v_frames: number | null; a_seconds: number | null } | null>;
};

/** The platform console issues "id:secret" keys (sent as `Key id:secret`); the newer SDK keys are bearer tokens. */
export function higgsfieldAuth(key: string): string {
  const k = key.trim();
  return k.includes(":") ? `Key ${k}` : `Bearer ${k}`;
}

export class RecastError extends Error { constructor(public code: string, message = code, public retry = false) { super(message); } }

/** Higgsfield refusing OUR account rather than the request: 401 is the key, 403 (and 402) the balance (its docs, Errors:
 *  "403 Insufficient balance"; seen Dec 24 2026 as {"detail":"not_enough_credits"}). Until Dec 25 2026 a 403 was read as a
 *  refused key, so an empty account sent the owner to check the key. */
export function accountRefusal(status: number, body?: unknown): RecastError | null {
  if (status === 401) return new RecastError("recast_auth", "Higgsfield refused the key (401)");
  if (status === 402 || status === 403) return new RecastError("recast_balance", `Higgsfield balance exhausted (${status}${body ? `: ${JSON.stringify(body).slice(0, 120)}` : ""})`);
  return null;
}

async function hf(deps: RecastDeps, path: string, init: RequestInit & { idempotency?: string } = {}): Promise<any> {
  const key = deps.env?.HIGGSFIELD_API_KEY ?? process.env.HIGGSFIELD_API_KEY;
  if (!key) throw new RecastError("recast_not_configured");
  const headers: Record<string, string> = { authorization: higgsfieldAuth(key), "content-type": "application/json", accept: "application/json" };
  if (init.idempotency) headers["idempotency-key"] = init.idempotency;
  const r = await (deps.fetch ?? fetch)(path.startsWith("http") ? path : `${HF_BASE}${path}`, { ...init, headers, signal: AbortSignal.timeout(60_000) });
  const text = await r.text();
  let body: any = null; try { body = text ? JSON.parse(text) : null; } catch { body = { raw: text.slice(0, 300) }; }
  const ours = accountRefusal(r.status, body); if (ours) throw ours;
  if (r.status === 429 || r.status >= 500) throw new RecastError("recast_unavailable", `Higgsfield ${r.status}`, true);
  if (!r.ok) throw new RecastError("recast_rejected", `Higgsfield ${r.status}: ${JSON.stringify(body).slice(0, 200)}`);
  return body;
}

/** Higgsfield's own price for one request, before it is sent: POST /estimate/<the same path> with the same body. It answers
 *  in USD for our account (discounts included). Never throws: no answer means the rate table is used instead. */
export async function estimateRequestUsd(deps: RecastDeps, path: string, body: Record<string, any>): Promise<number | null> {
  if (deps.estimateUsd) return deps.estimateUsd(path, body).catch(() => null);
  if ((deps.env?.STUDIO_HF_ESTIMATE ?? process.env.STUDIO_HF_ESTIMATE) === "off") return null;
  try {
    const r = await hf(deps, `/estimate/${path.replace(/^\//, "")}`, { method: "POST", body: JSON.stringify(body) });
    const usd = Number(r?.usd ?? r?.cost?.usd ?? r?.price?.usd);
    return Number.isFinite(usd) && usd >= 0 ? usd : null;
  } catch { return null; }
}
/** The charge a finished request reports about itself, when the status response carries one (field names vary by API
 *  version, so the likely ones are read); null when it does not, and the estimate stands. */
export function billedUsdOf(raw: any): number | null {
  for (const v of [raw?.cost?.usd, raw?.usd, raw?.price?.usd, raw?.billing?.usd, raw?.cost_usd, raw?.charged_usd]) {
    const n = Number(v); if (v != null && Number.isFinite(n) && n >= 0) return n;
  }
  return null;
}

export async function submitRecast(deps: RecastDeps, p: { tool?: SuiteTool; model: "full" | "light"; videoUrl: string; imageUrls: string[]; prompt?: string; presetId?: string; resolution?: "480p" | "720p" | "1080p"; idempotencyKey: string }) {
  const tool = p.tool ?? "recast";
  const body: any = { video_url: p.videoUrl };
  // Restyle takes the style id and optional character references; the others take 1–8 ordered references.
  if (tool === "restyle") { body.preset_id = p.presetId; if (p.imageUrls.length) body.image_urls = p.imageUrls.slice(0, 5); }
  else body.image_urls = p.imageUrls.slice(0, 8);
  if (p.prompt) body.prompt = p.prompt;
  if (p.resolution) body.resolution = p.resolution;
  const estimate = await estimateRequestUsd(deps, endpointFor(tool, p.model), body);
  const r = await hf(deps, `/${endpointFor(tool, p.model)}`, { method: "POST", body: JSON.stringify(body), idempotency: p.idempotencyKey });
  if (!r?.request_id) throw new RecastError("recast_rejected", "no request id in the reply");
  return { request_id: String(r.request_id), status: String(r.status ?? "queued"), status_url: r.status_url ? String(r.status_url) : `${HF_BASE}/requests/${r.request_id}/status`, estimate_usd: estimate };
}

/** A "failed" status whose message is about OUR account (platform balance, key) is an ops failure, not the customer's video. */
export function failureCode(raw: any): "recast_failed" | "recast_balance" | "recast_auth" {
  const text = typeof raw?.error === "string" ? raw.error : typeof raw?.message === "string" ? raw.message : JSON.stringify(raw ?? "");
  if (/credit balance|insufficient (credits|balance|funds)|top up/i.test(text)) return "recast_balance";
  if (/api key|unauthori[sz]ed|forbidden/i.test(text)) return "recast_auth";
  return "recast_failed";
}

/** A failure that says nothing about the clip (the renderer's queue timed out, it is busy or rate-limited): the same
 *  request on the same engine is the right retry. Only a plain refusal is worth a different, dearer route. */
export function isTransientFailure(raw: any): boolean {
  const text = typeof raw?.error === "string" ? raw.error : typeof raw?.message === "string" ? raw.message : JSON.stringify(raw ?? "");
  return /took too long|try again|timed? ?out|timeout|overload|busy|capacity|temporar|rate.?limit|too many requests|unavailable|\b50[234]\b/i.test(text);
}
/** "Generation failed" and nothing else: the renderer gave no reason. On a long-path piece (already cut at camera
 *  changes, so not the shot-change refusal) this has come back for byte-identical inputs that rendered minutes later
 *  (Oct 31: two jobs failed this way, the same files went through at the third try). Failed requests are not billed, so
 *  the piece is sent again before the job gives up. */
export function isGenericFailure(raw: any): boolean {
  const text = typeof raw?.error === "string" ? raw.error : typeof raw?.message === "string" ? raw.message : "";
  return /^\s*(generation failed|failed)?\.?\s*$/i.test(text);
}
/** The most a retry on another route may cost us: what the job's credits bring in at the lowest net price a credit sells
 *  for, less our smallest margin (the 20% of the expensive models). Above it, the retry would lose money on the job. */
export function retryCeilingUsd(creditsReserved: number, creditFloor: number | null | undefined): number {
  return creditFloor ? creditsReserved * creditFloor * (1 - PREMIUM_MARGIN) : Infinity;
}

/** Asks the renderer to stop a request (used when a sibling piece failed and the job is lost anyway). */
export async function cancelRecast(deps: RecastDeps, requestId: string): Promise<void> {
  await hf(deps, `/requests/${encodeURIComponent(requestId)}/cancel`, { method: "POST" });
}
export async function pollRecast(deps: RecastDeps, requestId: string): Promise<{ status: string; videoUrl: string | null; raw: any }> {
  const r = await hf(deps, `/requests/${encodeURIComponent(requestId)}/status`, { method: "GET" });
  const status = String(r?.status ?? "unknown").toLowerCase();
  const videoUrl = r?.video?.url ?? r?.videos?.[0]?.url ?? r?.output?.video?.url ?? null;
  return { status, videoUrl: typeof videoUrl === "string" ? videoUrl : null, raw: r };
}

/** Higgsfield bills by the input's resolution (a 1080×1920 source bills at the 1080p rate whatever output we ask for),
 *  and the output comes back at 720p anyway. So the source is scaled to fit 720×1280 before it leaves, sound untouched. */
export const INPUT_MAX_SHORT = 720, INPUT_MAX_LONG = 1280;
/** The renderer wants at least this many pixels a frame (its documented floor); smaller sources are scaled up to it. */
export const INPUT_MIN_PIXELS = 409_600;
/** The source's video stream as the renderer will see it: size, frame rate, whether the rate is variable. */
export async function probeStream(path: string): Promise<{ width: number; height: number; fps: number | null; vfr: boolean; hasAudio: boolean }> {
  const raw = await command("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,width,height,avg_frame_rate,r_frame_rate", "-of", "json", path], undefined, 30_000);
  const p = JSON.parse(raw.toString());
  const v = (p.streams ?? []).find((x: any) => x.codec_type === "video") ?? {};
  const rate = (f: string | undefined) => { const [n, d] = String(f ?? "0/1").split("/").map(Number); return d ? n / d : 0; };
  const avg = rate(v.avg_frame_rate), r = rate(v.r_frame_rate);
  return { width: Number(v.width) || 0, height: Number(v.height) || 0, fps: avg > 0 ? Math.round(avg * 100) / 100 : null, vfr: avg > 0 && r > 0 && Math.abs(avg - r) > 0.5, hasAudio: (p.streams ?? []).some((x: any) => x.codec_type === "audio") };
}
/** Where the picture hard-cuts to another shot inside the first `within` seconds, in order; a cut is a frame that differs
 *  from the one before it by more than `threshold` (ffmpeg's scene score, 0.3 catches camera switches, not head turns). */
export async function sceneCuts(path: string, within: number, threshold = 0.3): Promise<number[]> {
  const raw = await command("ffmpeg", ["-v", "info", "-nostdin", "-i", path, "-t", String(within), "-vf", `select='gt(scene,${threshold})',showinfo`, "-f", "null", "-"], undefined, 120_000).catch((e) => { throw e; });
  const text = raw.toString();
  const out: number[] = [];
  for (const m of text.matchAll(/pts_time:([0-9.]+)/g)) { const t = Number(m[1]); if (Number.isFinite(t) && t > 0 && t < within) out.push(Math.round(t * 100) / 100); }
  return out;
}
/** A video's camera changes (within the longest Light window), stored on the asset so a long swap can be priced from
 *  its real plan before it runs. Runs in the background after an upload or an import; a failure only means the quote
 *  falls back to the per-second price (the runner still settles on the real plan, up to what was reserved). */
export async function detectCuts(sb: SupabaseClient, userId: string, assetId: string, deps: { sceneCuts?: RecastDeps["sceneCuts"]; log?: (l: string) => void } = {}): Promise<number[] | null> {
  const a = await sb.from("studio_assets").select("id,object_key,kind,probe,status,bytes").eq("id", assetId).eq("user_id", userId).maybeSingle();
  if (a.error || !a.data || a.data.kind !== "video" || a.data.status !== "ready") return null;
  if (Array.isArray(a.data.probe?.cuts)) return a.data.probe.cuts;
  // a long source (over 512 MB or 10 minutes) is only for Clips, which reads it in stretches; never load it whole here
  if (Number(a.data.bytes) > 536_870_912 || Number(a.data.probe?.duration) > 600 || a.data.probe?.long_source) return null;
  const dir = await mkdtemp(join(tmpdir(), "studio-cuts-"));
  try {
    const src = await sb.storage.from("studio-uploads").download(a.data.object_key);
    if (src.error || !src.data) return null;
    const file = join(dir, "v.mp4");
    await writeFile(file, Buffer.from(await src.data.arrayBuffer()));
    const within = Math.min(LIGHT_WINDOW_MAX, Number(a.data.probe?.duration) || LIGHT_WINDOW_MAX);
    const cuts = await (deps.sceneCuts ?? sceneCuts)(file, within);
    const fresh = await sb.from("studio_assets").select("probe").eq("id", assetId).eq("user_id", userId).maybeSingle();
    await sb.from("studio_assets").update({ probe: { ...(fresh.data?.probe ?? a.data.probe ?? {}), cuts, cuts_at: new Date().toISOString() } }).eq("id", assetId).eq("user_id", userId);
    return cuts;
  } catch (e: any) { deps.log?.(`[recast] cut detection ${assetId}: ${String(e?.message ?? e).slice(0, 160)}`); return null; }
  finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}
const LIGHT_WINDOW_MAX = 120;
/** The opening shot: the stretch before the first cut, when that is long enough to render (4 s); else null. */
export const openingShot = (cuts: number[], minSeconds = MIN_SECONDS) => { const first = cuts.find((t) => t >= minSeconds); return first == null ? null : Math.floor(first * 10) / 10; };
/** The ffmpeg video filter for a source of this size: down to 720x1280 when larger, up to the renderer's pixel floor
 *  when smaller (a 480x852 phone rendition is 409k pixels, right at the line), even sides always. */
export function inputScaleFilter(width: number, height: number): string {
  if (width > 0 && height > 0 && width * height < INPUT_MIN_PIXELS) {
    const portrait = height >= width;
    const short = Math.ceil(Math.sqrt(INPUT_MIN_PIXELS * (portrait ? width / height : height / width)) / 2) * 2;
    const target = Math.min(INPUT_MAX_SHORT, Math.max(short, 640));
    return portrait ? `scale=${target}:-2` : `scale=-2:${target}`;
  }
  return `scale='if(gt(iw,ih),min(${INPUT_MAX_LONG},iw),min(${INPUT_MAX_SHORT},iw))':'if(gt(iw,ih),min(${INPUT_MAX_SHORT},ih),min(${INPUT_MAX_LONG},ih))':force_original_aspect_ratio=decrease:force_divisible_by=2`;
}
/** The copy that leaves for the renderer: sized as above, a constant frame rate of at most 30, standard H.264 and AAC,
 *  cut to the model's window. Phone and TikTok downloads often carry variable frame rates or odd rates; the renderer
 *  is told nothing about them, so the copy is made plain here. */
export async function prescaleSource(source: string, target: string, maxSeconds?: number, startSeconds = 0) {
  const st = await probeStream(source).catch(() => ({ width: 0, height: 0, fps: null as number | null, vfr: false, hasAudio: true }));
  const vf = inputScaleFilter(st.width, st.height) + (st.fps && st.fps > 30.5 ? ",fps=30" : st.vfr ? `,fps=${Math.min(30, Math.max(24, Math.round(st.fps ?? 30)))}` : "");
  // the start is placed after -i so the cut lands on the exact frame, not the previous keyframe
  const cut = [...(startSeconds > 0 ? ["-ss", startSeconds.toFixed(3)] : []), ...(maxSeconds ? ["-t", String(maxSeconds)] : [])];
  const audio = st.hasAudio ? ["-c:a", "aac", "-b:a", "128k", "-ar", "44100", "-ac", "2"] : ["-an"];
  await command("ffmpeg", ["-v", "error", "-nostdin", "-y", "-i", source, ...cut, "-vf", vf, "-fps_mode", "cfr", "-c:v", "libx264", "-profile:v", "high", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-g", "60", ...audio, "-movflags", "+faststart", target], undefined, 240_000);
}
/** The words that tell the renderer who plays whom. With the people's descriptions (found in the clip), each reference
 *  image is tied to a described person, and anyone not listed stays as filmed: someone can change two people of four.
 *  Without descriptions (a catalog trend), reference image N is the Nth person from the left. */
export function castPrompt(cast: Array<{ label?: string | null }> | null | undefined): string {
  if (!Array.isArray(cast) || cast.length < 2) return "";
  if (cast.every((m) => m?.label)) {
    const lines = cast.map((m, i) => `reference image ${i + 1} plays: ${m.label}`);
    return `Change ${cast.length} people, each into their own character: ${lines.join("; ")}. Keep each person's own motion and position; do not mix the characters up. Anyone not listed stays exactly as filmed.`;
  }
  const lines = cast.map((m, i) => `reference image ${i + 1} is the ${ordinal(i + 1)} person from the left${m?.label ? ` (${m.label})` : ""}`);
  return `There are ${cast.length} people to recast, each with their own character: ${lines.join("; ")}. Keep each person's own motion and position; do not mix the characters up.`;
}
const ordinal = (n: number) => ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth"][n - 1] ?? `${n}th`;
/** Which renderer a Light swap, recast or brought trend goes to: Genjutsu for one short continuous shot, the long path otherwise. */
export function chooseEngine(tool: SuiteTool, model: "full" | "light", window: number, cuts: number[]): "genjutsu" | "seedance" {
  if (model !== "light" || (tool !== "swap" && tool !== "recast" && tool !== "trend")) return "genjutsu";
  if (window > MAX_SECONDS.light + 0.05) return "seedance";
  return cuts.some((c) => c >= 0.5 && c < window - 0.5) ? "seedance" : "genjutsu";
}
/** Frame-to-frame picture change across the first `within` seconds, as [seconds, scene score] pairs. */
export async function motionScores(path: string, within: number): Promise<Array<[number, number]>> {
  const raw = await command("ffmpeg", ["-v", "info", "-nostdin", "-i", path, "-t", String(within), "-an", "-vf", "select='gte(scene,0)',metadata=print:key=lavfi.scene_score", "-f", "null", "-"], undefined, 180_000);
  const out: Array<[number, number]> = [];
  let t: number | null = null;
  for (const line of raw.toString().split("\n")) {
    const m = line.match(/pts_time:([0-9.]+)/); if (m) { t = Number(m[1]); continue; }
    const s = line.match(/lavfi\.scene_score=([0-9.]+)/); if (s && t != null) { out.push([Math.round(t * 100) / 100, Number(s[1])]); t = null; }
  }
  return out;
}
/** One still from a video, as a JPEG. */
export async function extractFrame(video: string, target: string, at: number) {
  await command("ffmpeg", ["-v", "error", "-nostdin", "-y", "-ss", Math.max(0, at).toFixed(3), "-i", video, "-frames:v", "1", "-q:v", "2", target], undefined, 60_000);
}
/** Rendered pieces joined into one picture track: a hard cut where a piece starts on a camera change, a fade over the
 *  overlap where it continues the same shot. Every piece is brought to the first one's size, 30 fps and one clock. */
export async function joinPieces(pieces: string[], blends: number[], target: string) {
  const lens = await Promise.all(pieces.map((f) => probeSeconds(f)));
  const size = await probeDimensions(pieces[0]);
  const w = Math.max(2, Math.round(size.width / 2) * 2), h = Math.max(2, Math.round(size.height / 2) * 2);
  const norm = pieces.map((_, i) => `[${i}:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,fps=30,setsar=1,format=yuv420p,settb=AVTB,setpts=PTS-STARTPTS[v${i}]`);
  const steps: string[] = [];
  let acc = "v0", len = lens[0];
  for (let i = 1; i < pieces.length; i++) {
    const b = Math.min(blends[i] ?? 0, len - 0.1, lens[i] - 0.1), o = `j${i}`;
    if (b > 0.05) { steps.push(`[${acc}][v${i}]xfade=transition=fade:duration=${b.toFixed(3)}:offset=${(len - b).toFixed(3)}[${o}]`); len += lens[i] - b; }
    else { steps.push(`[${acc}][v${i}]concat=n=2:v=1:a=0[${o}]`); len += lens[i]; }
    acc = o;
  }
  await command("ffmpeg", ["-v", "error", "-nostdin", "-y", ...pieces.flatMap((f) => ["-i", f]), "-filter_complex", [...norm, ...steps].join(";"), "-map", `[${acc}]`, "-fps_mode", "cfr", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-an", "-movflags", "+faststart", target], undefined, 600_000);
}
/** A shot shorter than the renderer's floor, held on its last frame (sound padded with silence) to `seconds`. */
export async function padClip(source: string, target: string, seconds: number) {
  await command("ffmpeg", ["-v", "error", "-nostdin", "-y", "-i", source, "-vf", `tpad=stop_mode=clone:stop_duration=${seconds}`, "-af", "apad", "-t", seconds.toFixed(3), "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart", target], undefined, 120_000);
}
/** A rendered piece cut back to the length of the shot it stands for. */
export async function trimClip(source: string, target: string, seconds: number) {
  await command("ffmpeg", ["-v", "error", "-nostdin", "-y", "-i", source, "-t", seconds.toFixed(3), "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-movflags", "+faststart", target], undefined, 120_000);
}
/** How far a render's length may differ from what was sent before it is brought back to it (seconds). */
export const FIT_TOLERANCE = 0.05;
/** Whether a render must be brought back to `planned` seconds. Decided on the PICTURE track (Dec 15 2026): Genjutsu Light
 *  pads the picture up to a whole second, and the server's ffprobe (5.1) reports such a file at its sound's length, so a
 *  piece read 8.11 s whose picture held 9.00 s (job 1e38712f), and a joined end to end it played the extra second. */
export const needsFit = (planned: number, container: number, picture: number | null | undefined) =>
  Math.abs((picture ?? container) - planned) > FIT_TOLERANCE || Math.abs(container - planned) > FIT_TOLERANCE;
/** Brings a render to exactly `seconds`, so the sound laid under it (or the next piece) starts where it should.
 *  Measured Dec 15 2026 (docs/trendjack/REMAKE_DRIFT.md): Genjutsu Light rounds every render UP to a whole second (an
 *  8.01 s input came back 9.00 s, a 4.03 s piece 5.00 s: extra moving frames over silence), and Genjutsu full / object
 *  swap returns the clip 0.6-3.5 % SHORT, playing faster. So: longer -> cut back to `seconds`; a little shorter (>= 90 %)
 *  -> the picture stretched back to `seconds` (never the sound); much shorter -> the last frame held. With keepAudio (a
 *  render that carries its own sound) it is only ever cut back, never stretched. */
export async function fitClip(source: string, target: string, seconds: number, keepAudio = false) {
  const got = (await probeTracks(source))?.v_seconds ?? await probeSeconds(source);
  const t = seconds.toFixed(3);
  const video = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p"];
  if (got > seconds || keepAudio) {
    const audio = keepAudio ? ["-c:a", "aac", "-b:a", "128k"] : ["-an"];
    await command("ffmpeg", ["-v", "error", "-nostdin", "-y", "-i", source, "-t", t, ...video, ...audio, "-movflags", "+faststart", target], undefined, 120_000);
  } else if (got >= seconds * 0.9) {
    await command("ffmpeg", ["-v", "error", "-nostdin", "-y", "-i", source, "-vf", `setpts=PTS*${(seconds / got).toFixed(6)}`, "-an", "-t", t, ...video, "-movflags", "+faststart", target], undefined, 120_000);
  } else {
    await command("ffmpeg", ["-v", "error", "-nostdin", "-y", "-i", source, "-vf", `tpad=stop_mode=clone:stop_duration=${seconds}`, "-an", "-t", t, ...video, "-movflags", "+faststart", target], undefined, 120_000);
  }
}
/** The words sent with a Genjutsu request: the swap prompt (or the cast / targets), the restyle note, or the cast. */
/** Clone's words for the renderer: what each reference picture is, what to keep and what is new (Everygen's modes:
 *  motion transfer keeps only the motion; object swap changes only what is named). Pure, so it is tested. */
export function clonePrompt(tool: SuiteTool, clone: { refs: Array<{ role: string; note?: string | null }>; scene?: string }): string {
  const what: Record<string, string> = { person: "a person", outfit: "an outfit", product: "a product", place: "a place", other: "a reference" };
  const lines = clone.refs.map((r, i) => `reference image ${i + 1} is ${what[r.role] ?? "a reference"}${r.note ? ` (${r.note})` : ""}`).join("; ");
  const roles = new Set(clone.refs.map((r) => r.role));
  const use = [roles.has("person") ? "the people come from the person references" : "", roles.has("outfit") ? "they wear the outfits shown" : "", roles.has("product") ? "the products shown appear exactly as they look, with the same labels and colours" : "", roles.has("place") ? "the setting is the place shown" : ""].filter(Boolean).join(", ");
  const scene = String(clone.scene ?? "").trim();
  if (tool === "swap") return `Change only what the references show: ${lines}.${use ? ` ${use[0].toUpperCase()}${use.slice(1)}.` : ""}${scene ? ` ${scene}` : ""} Everything else stays exactly as filmed: the same motion, camera, framing, timing and sound.`;
  return `Recreate this video's exact motion, camera movement, framing and timing with new content: ${lines}.${use ? ` ${use[0].toUpperCase()}${use.slice(1)}.` : ""}${scene ? ` New scene: ${scene}` : roles.has("place") ? "" : " Keep a setting that fits the motion."} Keep every move, gesture and beat of the original.`;
}

function genjutsuPrompt(tool: SuiteTool, job: { options: any }): string | undefined {
  if (job.options?.clone?.refs?.length) return clonePrompt(tool, job.options.clone);
  const cast = Array.isArray(job.options?.cast) && job.options.cast.length > 1 ? job.options.cast : null;
  if (tool === "swap") return cast ? `${String(job.options?.prompt ?? "").trim() || SWAP_DEFAULT_PROMPT} ${castPrompt(cast)}` : targetsPrompt(String(job.options?.prompt ?? "").trim() || SWAP_DEFAULT_PROMPT, Array.isArray(job.options?.targets) ? job.options.targets : null);
  if (tool === "restyle") return String(job.options?.prompt ?? "").trim() || undefined;
  // a recast or trend on a clip with several people: only the one(s) they picked change
  const targets = Array.isArray(job.options?.targets) ? job.options.targets : null;
  return cast ? castPrompt(cast) : targets?.length ? targetsPrompt("", targets).trim() : undefined;
}
/** Rendered pieces joined into one picture track. Each piece is brought to the same size, rate and clock first (the
 *  concat filter, not the demuxer: pieces come back with differing frame rates and timebases, and the demuxer leaves
 *  gaps between them), so the result runs exactly as long as the pieces together. */
export async function concatVideos(pieces: string[], target: string) {
  const inputs = pieces.flatMap((f) => ["-i", f]);
  const chains = pieces.map((_, i) => `[${i}:v]scale=720:-2:force_divisible_by=2,fps=30,setsar=1,settb=AVTB,setpts=PTS-STARTPTS[v${i}]`).join(";");
  const graph = `${chains};${pieces.map((_, i) => `[v${i}]`).join("")}concat=n=${pieces.length}:v=1:a=0[v]`;
  await command("ffmpeg", ["-v", "error", "-nostdin", "-y", ...inputs, "-filter_complex", graph, "-map", "[v]", "-fps_mode", "cfr", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-an", "-movflags", "+faststart", target], undefined, 600_000);
}
export async function probeDimensions(path: string): Promise<{ width: number; height: number }> {
  const raw = await command("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", path], undefined, 30_000);
  const [w, h] = raw.toString().trim().split(",").map(Number);
  return { width: w, height: h };
}

/** The full model returns picture only: put the person's own sound back, cut to the output's length. */
/** The person's sound under a rendered picture. With `seconds` (the second renderer, Dec 17 2026) the file is cut at exactly
 *  that length instead of at the shorter stream: ffmpeg 9's -shortest ended 2-3 frames early on a picture already cut to
 *  length (ffmpeg 5.1 did not); the older callers keep -shortest unchanged. */
export async function muxAudio(output: string, source: string, target: string, seconds?: number) {
  const end = seconds && seconds > 0 ? ["-t", seconds.toFixed(3)] : ["-shortest"];
  await command("ffmpeg", ["-v", "error", "-nostdin", "-y", "-i", output, "-i", source, "-map", "0:v:0", "-map", "1:a:0?", "-c:v", "copy", "-c:a", "aac", "-b:a", "128k", ...end, "-movflags", "+faststart", target], undefined, 240_000);
}
export async function probeSeconds(path: string): Promise<number> {
  const raw = await command("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path], undefined, 30_000);
  const s = Number(raw.toString().trim());
  if (!(s > 0)) throw new RecastError("recast_bad_output", "unreadable output");
  return s;
}
/** What a render's tracks really hold, beside the container's own length (probeSeconds): the picture's start, length and
 *  frame count, the sound's length. For the per-piece log line (Dec 15 2026: a live long-path job joined a piece as ~5 s
 *  that the fit, reading the container, had left alone). Never throws: null when ffprobe cannot read it. */
export async function probeTracks(path: string): Promise<{ v_start: number | null; v_seconds: number | null; v_frames: number | null; a_seconds: number | null } | null> {
  try {
    const raw = await command("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,start_time,duration,nb_frames", "-of", "json", path], undefined, 30_000);
    const streams: any[] = JSON.parse(raw.toString()).streams ?? [];
    const v = streams.find((x) => x.codec_type === "video"), a = streams.find((x) => x.codec_type === "audio");
    const n = (x: any) => (x == null || x === "N/A" || !Number.isFinite(Number(x)) ? null : Number(x));
    return { v_start: n(v?.start_time), v_seconds: n(v?.duration), v_frames: n(v?.nb_frames), a_seconds: n(a?.duration) };
  } catch { return null; }
}
export async function makePoster(video: string, target: string) {
  await command("ffmpeg", ["-v", "error", "-nostdin", "-y", "-ss", "0.5", "-i", video, "-frames:v", "1", "-vf", "scale=540:-2", "-q:v", "4", target], undefined, 60_000);
}

type Job = { id: string; user_id: string; tool?: string; lease_token: string; asset_id: string | null; options: any; credits_reserved: number; progress: any; attempts: number };

async function renew(sb: SupabaseClient, job: Job, progress: Record<string, any>) {
  const r = await sb.rpc("studio_renew", { p_job: job.id, p_token: job.lease_token, p_progress: { ...(job.progress ?? {}), ...progress } });
  if (r.error) throw r.error;
  if (r.data !== true) throw new RecastError("lease_lost");
  job.progress = { ...(job.progress ?? {}), ...progress };
}

/** Where the character comes from: the person's own photo (signed) or a preset served by the dashboard. */
async function characterUrls(sb: SupabaseClient, deps: RecastDeps, job: Job, optional = false): Promise<string[]> {
  const o = job.options ?? {};
  // Clone: the person's own pictures, in their order (person, outfit, product or place), any image in their library
  if (Array.isArray(o.clone?.refs) && o.clone.refs.length) {
    const ids = o.clone.refs.slice(0, 8).map((r: any) => String(r?.asset_id ?? ""));
    if (!ids.every((id: string) => UUID_RE.test(id))) throw new RecastError("character_invalid");
    const a = await sb.from("studio_assets").select("id,object_key,kind,status").eq("user_id", job.user_id).in("id", ids);
    if (a.error) throw a.error;
    const urls: string[] = [];
    for (const id of ids) {
      const row = (a.data ?? []).find((x: any) => x.id === id);
      if (!row || row.kind !== "image" || row.status !== "ready") throw new RecastError("character_missing");
      const sgn = await sb.storage.from("studio-uploads").createSignedUrl(row.object_key, 7200);
      if (sgn.error || !sgn.data) throw sgn.error ?? new RecastError("character_missing");
      urls.push(sgn.data.signedUrl);
    }
    return urls;
  }
  if (Array.isArray(o.cast) && o.cast.length > 1) {
    const urls: string[] = [];
    for (const m of o.cast.slice(0, 8)) urls.push(...(await characterUrls(sb, deps, { ...job, options: { character: m?.character ?? null, character_asset_id: m?.character_asset_id ?? null } }, false)));
    return urls;
  }
  if (optional && !o.character_asset_id && !o.character) return [];
  if (o.character_asset_id) {
    if (!UUID_RE.test(String(o.character_asset_id))) throw new RecastError("character_invalid");
    const a = await sb.from("studio_assets").select("object_key,kind,status").eq("id", o.character_asset_id).eq("user_id", job.user_id).maybeSingle();
    if (a.error) throw a.error;
    if (!a.data || a.data.kind !== "image" || a.data.status !== "ready") throw new RecastError("character_missing");
    const s = await sb.storage.from("studio-uploads").createSignedUrl(a.data.object_key, 7200);
    if (s.error || !s.data) throw s.error ?? new RecastError("character_missing");
    return [s.data.signedUrl];
  }
  const id = String(o.character ?? "");
  if (!/^[a-z0-9_-]{2,40}$/.test(id)) throw new RecastError("character_invalid");
  const base = (deps.env?.STUDIO_PRESET_BASE ?? deps.env?.DASHBOARD_URL ?? process.env.STUDIO_PRESET_BASE ?? process.env.DASHBOARD_URL ?? "https://app.clone8.io").replace(/\/+$/, "");
  const url = `${base}/presets/${id}.jpg`;
  const head = await (deps.fetch ?? fetch)(url, { method: "HEAD", signal: AbortSignal.timeout(15_000) }).catch(() => null);
  if (!head || !head.ok) throw new RecastError("character_unavailable", `preset ${id} is not published`);
  return [url];
}

/** A provider's refusal or failure, as the routing report counts it: a category and the provider's own short message
 *  (never a person's data). */
export function rejectionOf(provider: "higgsfield" | "fal", status: string, raw: any) {
  const text = typeof raw === "string" ? raw : String(raw?.error ?? raw?.detail ?? raw?.message ?? "");
  const category = isCopyrightRefusal(status, raw) ? "copyright" : /nsfw|safety/i.test(`${status} ${text}`) ? "content_safety"
    : /cancel/i.test(status) ? "canceled" : /timeout|busy|took too long|rate/i.test(`${status} ${text}`) ? "busy_or_timeout" : "failed";
  return { provider, category, message: scrubText(text), at: new Date().toISOString() };
}
/** One claimed job, start to finish. Returns a status word; a lost lease or an uncertain completion never becomes a refund. */
export async function runRecastJob(sb: SupabaseClient, deps: RecastDeps, job: Job): Promise<string> {
  const log = deps.log ?? (() => undefined), sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms))), now = deps.now ?? Date.now;
  const fail = async (code: string, retry: boolean, detail?: unknown) => {
    try { const r = await studioFail(sb, { p_job: job.id, p_token: job.lease_token, p_reason: code, p_retry: retry, p_detail: detail == null ? null : String((detail as any)?.message ?? detail).slice(0, 4000) }); if (r.error) throw r.error; }
    catch { return "failure_unconfirmed"; }
    return retry && job.attempts < 3 ? "requeued" : "failed";
  };
  let dir: string | null = null;
  // Stage times (Dec 17 2026, owner: "stage-by-stage processing time analytics"): the first moment each stage is reached,
  // kept on the job (progress.stages) for the routing report: prepared, render_submitted, render_running (the host started
  // drawing; before that it was in the host's queue), render_done, preview, upscale_submitted, upscale_running, upscale_done,
  // assembled, finished. Created and started times are the job's own columns.
  const stamp = async (name: string, extra: Record<string, any> = {}) => {
    if (job.progress?.stages?.[name]) { if (Object.keys(extra).length) await renew(sb, job, extra); return; }
    await renew(sb, job, { ...extra, stages: { ...(job.progress?.stages ?? {}), [name]: new Date(now()).toISOString() } });
  };
  try {
    const tool: SuiteTool = (SUITE_TOOLS as string[]).includes(String(job.tool)) ? (job.tool as SuiteTool) : "recast";
    const model: "full" | "light" = tool !== "restyle" && job.options?.model === "light" ? "light" : "full";
    // The source: the person's own video, or for a Trend one of our driving clips served by the dashboard host.
    // a trend the person brought (a link or an upload) is a video asset like a recast source; a catalog trend is hosted
    const trend = tool === "trend" && !job.asset_id ? trendById(job.options?.trend_id) : null;
    if (tool === "trend" && !job.asset_id && !trend) throw new RecastError("trend_unavailable");
    let sourceKey: string | null = null, sourceSeconds = 0, drivingUrl: string | null = null;
    let assetRow: { kind: string; probe?: any } | null = null;
    // What we pay the renderer, estimated at our rates, summed over every request a job sends (retries included). It stays
    // on the job, so the operator console can show what refunded jobs and retries cost us.
    // Higgsfield bills a request only when it succeeds (failed and moderated ones are free), so a request's price is held
    // as pending when it is sent (Higgsfield's estimate, else our rate table) and booked to spend_usd when it completes,
    // at the charge the status reports when it reports one. A piece we cancel while it renders is booked too (it may be
    // billed). spend_usd is therefore what we were charged, as closely as the API lets us know it.
    const maxWait = maxWaitMs(deps.env);
    const holdSpend = (requestId: string, usd: number, priced: "estimate" | "table") => ({ pending_spend: { ...(job.progress?.pending_spend ?? {}), [requestId]: { usd: Math.round(usd * 10000) / 10000, priced } } });
    const bookSpend = (requestId: string | null | undefined, raw?: any) => {
      const pending = { ...(job.progress?.pending_spend ?? {}) } as Record<string, { usd: number; priced: string }>;
      const held = requestId ? pending[requestId] : undefined;
      if (!requestId || !held) return {};
      delete pending[requestId];
      const billed = raw !== undefined ? billedUsdOf(raw) : null;
      const usd = billed ?? held.usd;
      // the cost ledger too (audit Nov 24 2026: Recast's spend lived only on the job): what Higgsfield billed when the
      // status says, else its own estimate at send, else our rate table
      if (usd > 0) recordCost({ job_id: job.id, user_id: (job as any).user_id ?? null, tool: String((job as any).tool ?? "recast"), provider: "higgsfield", product: `${String(job.options?.tool ?? (job as any).tool ?? "recast")} ${String(job.options?.model ?? "")}`.trim(), source: "recast_render",
        usd, basis: billed != null ? "metered" : held.priced === "estimate" ? "list" : "estimated", ref: `higgsfield:${requestId}`, note: billed != null ? null : held.priced === "estimate" ? "Higgsfield's own estimate at send" : "our rate table" });
      return { pending_spend: pending, spend_usd: Math.round(((Number(job.progress?.spend_usd) || 0) + usd) * 10000) / 10000, spend_priced: billed != null ? "billed" : held.priced };
    };
    // The high-capacity route, offered with its price when the standard renderer is busy or refuses the clip. Never taken
    // without the person's yes: they start it from the failed job's card, as a new job priced on the button.
    const offerHighCapacity = async (): Promise<{ engine: "seedance"; credits: number } | null> => {
      if (model !== "light" || (tool !== "swap" && tool !== "recast") || !assetRow) return null;
      try { const q = quote(tool, { ...(job.options ?? {}), engine: "seedance" }, assetRow, studioCosts(deps.env ?? process.env, PLANS)); return { engine: "seedance", credits: q.credits }; }
      catch { return null; }
    };
    if (trend) {
      const base = (deps.env?.STUDIO_PRESET_BASE ?? deps.env?.DASHBOARD_URL ?? process.env.STUDIO_PRESET_BASE ?? process.env.DASHBOARD_URL ?? "https://app.clone8.io");
      drivingUrl = trendClipUrl(base, trend.id, deps.env ?? process.env); sourceSeconds = trend.seconds;
      const head = await (deps.fetch ?? fetch)(drivingUrl, { method: "HEAD", signal: AbortSignal.timeout(15_000) }).catch(() => null);
      if (!head || !head.ok) throw new RecastError("trend_unavailable", `trend ${trend.id} is not published`);
    } else {
      if (!job.asset_id) throw new RecastError("source_missing");
      const asset = await sb.from("studio_assets").select("id,object_key,kind,status,probe,name").eq("id", job.asset_id).eq("user_id", job.user_id).maybeSingle();
      if (asset.error) throw asset.error;
      assetRow = asset.data ?? null;
      if (!asset.data || asset.data.kind !== "video" || asset.data.status !== "ready") throw new RecastError("source_not_ready");
      sourceKey = asset.data.object_key; sourceSeconds = Number(asset.data.probe?.duration ?? 0);
      if (sourceSeconds && sourceSeconds < MIN_SECONDS) throw new RecastError("source_too_short_recast");
      // a Trendjack template names who changes (studio-trendjack.ts); the generic Swap prompt would pick "the person"
      if (tool === "swap" && asset.data.probe?.trendjack) {
        const filled = trendjackSwapOptions(job.options, asset.data.probe);
        if (filled !== job.options) { job.options = filled; log(`[trendjack] prompt ${JSON.stringify({ job: job.id, template: asset.data.probe.trendjack })}`); }
      }
    }

    // 1. The source as a file, and the renderer for it. Trends drive from a published clip and always go to Genjutsu.
    let requestId: string | null = job.progress?.request_id ?? null;
    let engine: "genjutsu" | "seedance" = job.progress?.engine === "seedance" || job.options?.engine === "seedance" ? "seedance" : "genjutsu";
    let original: string | null = null;
    // the stretch a Light job covers: the cap, the person's max_seconds, or the whole clip when it is shorter
    const lightWindow = Math.min(windowSeconds(job.options, WINDOW.light), sourceSeconds > 0 ? Math.round(sourceSeconds * 100) / 100 : Infinity);
    // 1b. Straight to the second renderer (swapFalDirect, Dec 17 2026): a Light Swap or Recast of 5-45 s whose character passes
    // (library, approved, or not a realistic human) goes there whole, before Light's 15 s cap and the long path apply, so a 30 s
    // Trendjack is one request (cuts included: tested on couchdog and closer). Decided once (direct_window); a realistic human,
    // a clip outside 5-45 s or over the job's ceiling goes on exactly as before.
    let directWindow: number | null = Number(job.progress?.direct_window) || null;
    // Why the job went where it went (routing V2 report, studio-routing-report.ts): kept once, on the job, no personal data.
    const env0 = deps.env ?? process.env;
    const fits = !requestId && !Array.isArray(job.progress?.pieces) && !job.progress?.fal?.request_id;
    const notDirect = !swapFalDirect(env0) ? "switch_off" : (tool !== "swap" && tool !== "recast") ? `tool_${tool}` : drivingUrl ? "trend_clip"
      : model !== "light" ? "full_premium" : job.options?.engine === "seedance" ? "chosen_long_path" : !directWhoClear(job.options, assetRow?.probe) ? "people" : null;
    if (!directWindow && fits && !job.progress?.second_renderer && !notDirect) {
      const plan = recastProPlan({ tool, seconds: lightWindow + renderPad(lightWindow, env0), ceilingUsd: retryCeilingUsd(job.credits_reserved, studioCosts(env0, PLANS).credit_floor), env: env0 });
      if ("why" in plan) {
        log(`[recast] direct route not used ${JSON.stringify({ job: job.id, why: plan.why })}`);
        await renew(sb, job, { route_reason: /^length/.test(plan.why) ? "length" : /^costs/.test(plan.why) ? "over_ceiling" : "plan" });
      } else {
        // eligibility (studio-likeness.ts): library, approved, screened text-made or not a realistic human; decided server-side
        const el = await pictureEligibility(sb, deps, job);
        log(`[recast] eligibility ${JSON.stringify({ job: job.id, eligible: el.eligible, reason: el.reason, refs: el.refs.map((r) => r.verdict) })}`);
        if (!el.eligible) await renew(sb, job, { second_renderer: { refused: el.reason }, route_reason: el.reason });
        // the stretch sent is the stretch billed: a 12.03 s file (billed 12) goes as 12.00 s, so the renderer never bills a second
        // the person does not pay for (the 0.03 s left is container noise, under a frame)
        else { directWindow = Math.min(lightWindow, billableSeconds(lightWindow, lightWindow)); await renew(sb, job, { direct_window: directWindow, route_reason: el.reason }); }
      }
    } else if (!directWindow && fits && !job.progress?.route_reason && notDirect) await renew(sb, job, { route_reason: notDirect });
    if (!drivingUrl && !requestId && !Array.isArray(job.progress?.pieces)) {
      await renew(sb, job, { done: 0, total: 1, note: "Preparing your video" });
      dir = await mkdtemp(join(tmpdir(), "studio-recast-"));
      original = join(dir, "original.mp4");
      const src = await sb.storage.from("studio-uploads").download(sourceKey!);
      if (src.error || !src.data) throw src.error ?? new RecastError("source_missing");
      await writeFile(original, Buffer.from(await src.data.arrayBuffer()));
      if (engine === "genjutsu" && model === "light" && (tool === "swap" || tool === "recast" || tool === "trend") && !directWindow) {
        const cuts = lightWindow > MAX_SECONDS.light ? [] : await (deps.sceneCuts ?? sceneCuts)(original, lightWindow).catch(() => [] as number[]);
        engine = chooseEngine(tool, model, lightWindow, cuts);
        if (engine === "seedance") { await renew(sb, job, { engine: "seedance" }); log(`[recast] long path ${JSON.stringify({ job: job.id, window: lightWindow, cuts: cuts.length })}`); }
      }
    }

    let final: string;
    const chosenRoute = job.options?.engine === "seedance";
    if (engine === "seedance") {
      // 2a. The long path: the clip in pieces of up to PIECE_SECONDS, cut at camera changes, rendered together.
      dir = dir ?? await mkdtemp(join(tmpdir(), "studio-recast-"));
      if (!original) { original = join(dir, "original.mp4"); const src = await sb.storage.from("studio-uploads").download(sourceKey!); if (src.error || !src.data) throw src.error ?? new RecastError("source_missing"); await writeFile(original, Buffer.from(await src.data.arrayBuffer())); }
      type Piece = { start: number; end: number; blend?: number; request_id: string | null; input_key: string | null; engine?: "light" | "seedance"; keep?: boolean };
      let pieces: Piece[] = Array.isArray(job.progress?.pieces) ? job.progress.pieces : [];
      let planCuts: number[] | null = null; // the camera cuts the plan used (the presence check looks at every shot)
      if (!pieces.length) {
        // the plan is stored before anything is sent, so a restart sends only what is still missing
        const cuts = await (deps.sceneCuts ?? sceneCuts)(original, lightWindow).catch(() => [] as number[]);
        planCuts = cuts;
        // remembered on the clip, so a run again is quoted from its real plan (best effort: never stops the render)
        if (job.asset_id) try { const ap = await sb.from("studio_assets").select("probe").eq("id", job.asset_id).eq("user_id", job.user_id).maybeSingle(); if (ap.data && !Array.isArray(ap.data.probe?.cuts)) await sb.from("studio_assets").update({ probe: { ...(ap.data.probe ?? {}), cuts, cuts_at: new Date().toISOString() } }).eq("id", job.asset_id).eq("user_id", job.user_id); } catch { /* the quote falls back to the per-second price */ }
        const motion = await (deps.motion ?? motionScores)(original, lightWindow).catch(() => [] as Array<[number, number]>);
        const chosen = job.options?.engine === "seedance"; // the person picked (and paid for) the high-capacity route
        let plan = planLongPath(lightWindow, cuts, deps.env, chosen || job.progress?.seedance_only === true, motion);
        // A retry forced onto Seedance (after Light refused the clip) must still pay for itself: the job was priced for
        // Light. Over the ceiling, take the cheaper plan when it fits; when nothing fits, refund rather than lose money.
        if (!chosen && job.progress?.seedance_only === true) {
          const ceiling = retryCeilingUsd(job.credits_reserved, studioCosts(deps.env ?? process.env, PLANS).credit_floor);
          if (plan.usd > ceiling) {
            const cheaper = planLongPath(lightWindow, cuts, deps.env, false, motion);
            log(`[recast] retry over budget ${JSON.stringify({ job: job.id, seedance_usd: plan.usd, ceiling: Math.round(ceiling * 1000) / 1000, cheaper: cheaper.engine, cheaper_usd: cheaper.usd })}`);
            if (cheaper.usd <= ceiling) plan = cheaper;
            else throw new RecastError("recast_failed", "a retry on another renderer would cost more than the job pays; refunded");
          }
        }
        pieces = plan.pieces.map((p) => ({ start: p.start, end: p.end, blend: p.blend, request_id: null, input_key: null, engine: plan.engine }));
        await renew(sb, job, { pieces, piece_engine: plan.engine, done: 0, total: pieces.length, note: "Preparing your video" });
        log(`[recast] long path plan ${JSON.stringify({ job: job.id, engine: plan.engine, pieces: pieces.length, usd: plan.usd, instead_of: plan.other_usd })}`);
      }
      // Only the picked people change (studio-presence.ts, Dec 17 2026): before anything is sent, every shot is checked for
      // a picked person. A part whose shots are all confirmed empty of them is kept as filmed (never sent); "no" shots
      // inside rendered parts are put back from the source after the render; doubtful shots are checked after it. No
      // picked person confirmed anywhere: nothing is rendered and every credit goes back. A check that cannot run is tried
      // again later (the job is requeued); it never means "render everything". Decided once, kept on the job.
      const sel = presenceOn(deps.env ?? process.env, job.user_id) ? selection(job.options, assetRow?.probe) : null;
      let presence: any = job.progress?.presence ?? null;
      if (sel && presence == null && pieces.every((p) => !p.request_id)) {
        const cutsNow = planCuts ?? await (deps.sceneCuts ?? sceneCuts)(original!, lightWindow).catch(() => [] as number[]);
        if (shotsOf(lightWindow, cutsNow).length > 1) {
          try { presence = await (deps.presence ?? piecePresence)(sb, deps, job, original!, pieces, sel, cutsNow); }
          catch (e: any) {
            log(`[recast] presence unavailable ${JSON.stringify({ job: job.id, detail: scrubText(e?.message ?? e, 160) })}`);
            throw new RecastError("target_check_unavailable", "who is in each shot could not be checked; trying again later", true);
          }
          log(`[recast] presence ${JSON.stringify({ job: job.id, source: sel.source, shots: (presence?.shots ?? []).map((x: any) => `${x.present}${x.pass === 2 ? "*" : ""}`), established: presence?.established, kept_parts: (presence?.keep ?? []).map((i: number) => i + 1), restore: presence?.restore, verify: presence?.verify })}`);
          if (!presence?.established) {
            await renew(sb, job, { presence });
            throw new RecastError("target_not_found", "the picked person was not found in any shot, even on a second look: nothing was rendered");
          }
          const keep: number[] = Array.isArray(presence.keep) ? presence.keep : [];
          pieces = pieces.map((p, i) => (keep.includes(i) ? { ...p, keep: true } : p));
          await renew(sb, job, { pieces, presence, total: pieces.filter((p) => !p.keep).length });
        }
      }
      const renderIdx = pieces.map((_, i) => i).filter((i) => !pieces[i].keep);
      // A piece the renderer timed out on: forget its request and requeue the job. The next attempt sends only the pieces
      // without a request (this one), on the same engine, and picks the others' results up where they are.
      const resendPiece = async (i: number, why: "busy" | "no_reason" = "busy"): Promise<never> => {
        pieces[i] = { ...pieces[i], request_id: null };
        await renew(sb, job, { pieces, note: why === "busy" ? "The renderer was busy; sending it again" : "One part did not render; sending it again", resent: (Number(job.progress?.resent) || 0) + 1 });
        throw new RecastError("recast_failed", why === "busy" ? `piece ${i + 1} timed out or the renderer was busy; sending it again` : `piece ${i + 1} failed without a reason; sending it again`, true);
      };
      if (pieces.some((p) => !p.request_id && !p.keep)) {
        const images = await characterUrls(sb, deps, job, false);
        const cast = Array.isArray(job.options?.cast) && job.options.cast.length > 1 ? job.options.cast : null;
        const longPrompt = cast ? `${String(job.options?.prompt ?? "").trim() || LONG_PROMPT.replace("the person in the video with the character from the reference image", "the people in the video with the characters from the reference images")} ${castPrompt(cast)}` : targetsPrompt(String(job.options?.prompt ?? "").trim() || LONG_PROMPT, Array.isArray(job.options?.targets) ? job.options.targets : null);
        const submitPiece = async (i: number, extra: string[]) => {
          const p = pieces[i];
          const len = Math.round((p.end - p.start) * 100) / 100;
          const file = join(dir!, `piece-${i + 1}.mp4`);
          await (deps.prescale ?? prescaleSource)(original!, file, len, p.start);
          // Light refuses a source under 4 s: hold the shot's last frame, and cut the result back after
          if (p.engine === "light" && len < MIN_SECONDS) { const padded = join(dir!, `piece-${i + 1}-padded.mp4`); await (deps.pad ?? padClip)(file, padded, MIN_SECONDS); await writeFile(file, await readFile(padded)); }
          const inputKey = `${job.user_id}/${job.id}/${job.lease_token}/input-${i + 1}.mp4`;
          const put = await sb.storage.from("studio-outputs").upload(inputKey, await readFile(file), { contentType: "video/mp4", upsert: true });
          if (put.error) throw put.error;
          const signed = await sb.storage.from("studio-outputs").createSignedUrl(inputKey, 7200);
          if (signed.error || !signed.data) throw signed.error ?? new RecastError("source_missing");
          await stamp("prepared", { note: "Sending your video to the renderer" });
          const refs = [...images.slice(0, 8 - extra.length), ...extra];
          let requestId: string;
          let estimate: number | null = null;
          if (p.engine === "light") {
            const base = genjutsuPrompt(tool, job);
            const sub = await submitRecast(deps, { tool, model: "light", videoUrl: signed.data.signedUrl, imageUrls: refs, prompt: extra.length ? `${base ? `${base} ` : ""}${ANCHOR_PROMPT}` : base, idempotencyKey: `${job.id}:${job.attempts}:${i + 1}`, resolution: RECAST_RESOLUTION });
            requestId = sub.request_id; estimate = sub.estimate_usd;
          } else {
            const longBody = { video_url: signed.data.signedUrl, image_urls: refs, prompt: extra.length ? `${longPrompt} ${ANCHOR_PROMPT}` : longPrompt, resolution: RECAST_RESOLUTION, generate_audio: false };
            estimate = await estimateRequestUsd(deps, LONG_ENDPOINT, longBody);
            const r = await hf(deps, `/${LONG_ENDPOINT}`, { method: "POST", body: JSON.stringify(longBody), idempotency: `${job.id}:${job.attempts}:${i + 1}` });
            if (!r?.request_id) throw new RecastError("recast_rejected", "no request id in the reply");
            requestId = String(r.request_id);
          }
          pieces[i] = { ...p, request_id: requestId, input_key: inputKey };
          const tableUsd = p.engine === "light" ? Math.ceil(Math.max(MIN_SECONDS, len) - 1e-6) * higgsfieldCostPerSecond("light", deps.env) : Math.ceil(len - 1e-6) * seedanceEditCostPerSecond(deps.env);
          await renew(sb, job, { pieces, submitted_at: job.progress?.submitted_at ?? new Date(now()).toISOString(), ...holdSpend(requestId, estimate ?? tableUsd, estimate != null ? "estimate" : "table") });
          log(`[recast] submitted ${JSON.stringify({ job: job.id, tool, model, engine: p.engine ?? "seedance", piece: i + 1, of: pieces.length, request: requestId, anchored: extra.length > 0 })}`);
        };
        // One character for the whole video: a still of the character from one render goes to every piece as an extra
        // reference, so the look holds from piece to piece. `longest` takes it from the longest piece, which the others
        // wait for; `short` (the default since Nov 2 2026) takes it from a piece near the 4 s floor, or from a dedicated
        // 4 s render of the longest piece's middle, so every piece is sent at once and the job takes about as long as its
        // longest piece. Off with STUDIO_RECAST_ANCHOR=off, and never with several people (each reference is one person).
        // the anchor comes from a part that is rendered (a kept part has no render to take a still from)
        const anchor0 = renderIdx.length > 1 && !cast ? planAnchor(renderIdx.map((i) => pieces[i]), (await labAnchorFor(sb, job, deps.env ?? process.env)) ?? anchorMode(deps.env)) : null;
        const anchor = anchor0 && anchor0.piece != null ? { piece: renderIdx[anchor0.piece] } : anchor0;
        let anchorKey: string | null = job.progress?.anchor_key ?? null;
        if (anchor && !anchorKey) {
          let anchorRequest: string, mid: number;
          const window = "start" in anchor ? anchor : null; // a dedicated render's window of the source
          if (!window) {
            const ai = anchor.piece;
            if (!pieces[ai].request_id) await submitPiece(ai, []);
            anchorRequest = pieces[ai].request_id!; mid = (pieces[ai].end - pieces[ai].start) / 2;
          } else {
            // remembered on the job, so a restart polls the same render instead of paying for another
            anchorRequest = String(job.progress?.anchor_request ?? "");
            if (!anchorRequest) {
              const file = join(dir!, "anchor-input.mp4");
              await (deps.prescale ?? prescaleSource)(original!, file, ANCHOR_SECONDS, window.start);
              const inputKey = `${job.user_id}/${job.id}/${job.lease_token}/input-anchor.mp4`;
              const put = await sb.storage.from("studio-outputs").upload(inputKey, await readFile(file), { contentType: "video/mp4", upsert: true });
              if (put.error) throw put.error;
              const signed = await sb.storage.from("studio-outputs").createSignedUrl(inputKey, 7200);
              if (signed.error || !signed.data) throw signed.error ?? new RecastError("source_missing");
              await renew(sb, job, { note: "Sending your video to the renderer" });
              // on the pieces' own renderer, so the still looks the way the pieces will
              const anchorEngine: "light" | "seedance" = pieces[0]?.engine === "light" ? "light" : "seedance";
              let estimate: number | null;
              if (anchorEngine === "light") {
                const sub = await submitRecast(deps, { tool, model: "light", videoUrl: signed.data.signedUrl, imageUrls: images.slice(0, 8), prompt: genjutsuPrompt(tool, job), idempotencyKey: `${job.id}:${job.attempts}:anchor`, resolution: RECAST_RESOLUTION });
                anchorRequest = sub.request_id; estimate = sub.estimate_usd;
              } else {
                const body = { video_url: signed.data.signedUrl, image_urls: images.slice(0, 8), prompt: longPrompt, resolution: RECAST_RESOLUTION, generate_audio: false };
                estimate = await estimateRequestUsd(deps, LONG_ENDPOINT, body);
                const r = await hf(deps, `/${LONG_ENDPOINT}`, { method: "POST", body: JSON.stringify(body), idempotency: `${job.id}:${job.attempts}:anchor` });
                if (!r?.request_id) throw new RecastError("recast_rejected", "no request id in the reply");
                anchorRequest = String(r.request_id);
              }
              const tableUsd = ANCHOR_SECONDS * (anchorEngine === "light" ? higgsfieldCostPerSecond("light", deps.env) : seedanceEditCostPerSecond(deps.env));
              await renew(sb, job, { anchor_request: anchorRequest, anchor_seconds: ANCHOR_SECONDS, anchor_engine: anchorEngine, submitted_at: job.progress?.submitted_at ?? new Date(now()).toISOString(), ...holdSpend(anchorRequest, estimate ?? tableUsd, estimate != null ? "estimate" : "table") });
              log(`[recast] submitted ${JSON.stringify({ job: job.id, tool, model, engine: anchorEngine, piece: "anchor", start: window.start, seconds: ANCHOR_SECONDS, request: anchorRequest })}`);
            }
            mid = ANCHOR_SECONDS / 2;
          }
          // a dedicated anchor that the renderer dropped is sent again on the next attempt, like a piece
          const resendAnchor = async (why: "busy" | "no_reason"): Promise<never> => {
            if (anchor.piece != null) await resendPiece(anchor.piece, why);
            await renew(sb, job, { anchor_request: null, note: why === "busy" ? "The renderer was busy; sending it again" : "One part did not render; sending it again", resent: (Number(job.progress?.resent) || 0) + 1 });
            throw new RecastError("recast_failed", why === "busy" ? "the character still timed out or the renderer was busy; sending it again" : "the character still failed without a reason; sending it again", true);
          };
          const t0 = now();
          let videoUrl: string | null = null;
          while (!videoUrl) {
            if (now() - t0 > maxWait) throw new RecastError("recast_timeout");
            let st: { status: string; videoUrl: string | null; raw: any };
            try { st = await pollRecast(deps, anchorRequest); }
            catch (e: any) { if (e instanceof RecastError && e.retry) { await sleep(POLL_MS); continue; } throw e; }
            if (st.status === "completed") { if (!st.videoUrl) throw new RecastError("recast_bad_output", "completed without a video url"); videoUrl = st.videoUrl; if (job.progress?.pending_spend?.[anchorRequest]) await renew(sb, job, bookSpend(anchorRequest, st.raw)); break; }
            if (st.status === "failed" || st.status === "nsfw" || st.status === "canceled" || st.status === "cancelled") {
              log(`[recast] ${st.status} ${JSON.stringify({ job: job.id, piece: anchor.piece != null ? anchor.piece + 1 : "anchor", request: anchorRequest, detail: JSON.stringify(st.raw).slice(0, 300) })}`);
              if (st.status === "failed" && job.attempts < 3 && isTransientFailure(st.raw)) await resendAnchor("busy");
              if (st.status === "failed" && job.attempts < 3 && isGenericFailure(st.raw)) await resendAnchor("no_reason");
              throw new RecastError(st.status === "nsfw" ? "recast_nsfw" : st.status === "failed" ? failureCode(st.raw) : "recast_canceled");
            }
            await renew(sb, job, { note: anchor.piece != null ? "Rendering your video: the first part sets the character for the rest" : "Rendering your video: a short first part sets the character for the rest" });
            await sleep(POLL_MS);
          }
          const dl = await (deps.fetch ?? fetch)(videoUrl, { signal: AbortSignal.timeout(300_000) });
          if (!dl.ok) throw new RecastError("recast_bad_output", `download ${dl.status}`, true);
          const av = join(dir!, "anchor.mp4"), still = join(dir!, "anchor.jpg");
          await writeFile(av, Buffer.from(await dl.arrayBuffer()));
          await (deps.frame ?? extractFrame)(av, still, mid);
          const key = `${job.user_id}/${job.id}/${job.lease_token}/anchor.jpg`;
          const up = await sb.storage.from("studio-outputs").upload(key, await readFile(still), { contentType: "image/jpeg", upsert: true });
          if (up.error) throw up.error;
          anchorKey = key;
          await renew(sb, job, { anchor_key: key });
        }
        let extra: string[] = [];
        if (anchorKey) { const sa = await sb.storage.from("studio-outputs").createSignedUrl(anchorKey, 7200); if (!sa.error && sa.data?.signedUrl) extra = [sa.data.signedUrl]; }
        for (const [i, p] of pieces.entries()) if (!p.request_id && !p.keep) await submitPiece(i, extra);
        await stamp("render_submitted");
      }
      // wait for every piece; one refusal fails the job (the long path has no shorter fallback)
      const started = Date.parse(job.progress?.submitted_at ?? "") || now();
      const urls: Array<string | null> = pieces.map((p) => (p.keep ? KEPT : null));
      for (;;) {
        if (now() - started > maxWait) throw new RecastError("recast_timeout");
        let pending = 0;
        for (const [i, p] of pieces.entries()) {
          if (urls[i]) continue;
          let st: { status: string; videoUrl: string | null; raw: any };
          try { st = await pollRecast(deps, p.request_id!); }
          catch (e: any) { if (e instanceof RecastError && e.retry) { pending++; continue; } throw e; }
          if (st.status === "completed") { if (!st.videoUrl) throw new RecastError("recast_bad_output", "completed without a video url"); urls[i] = st.videoUrl; if (job.progress?.pending_spend?.[p.request_id!]) await renew(sb, job, bookSpend(p.request_id, st.raw)); continue; }
          if (st.status === "failed" || st.status === "nsfw" || st.status === "canceled" || st.status === "cancelled") {
            log(`[recast] ${st.status} ${JSON.stringify({ job: job.id, piece: i + 1, request: p.request_id, detail: JSON.stringify(st.raw).slice(0, 300) })}`);
            // the renderer timed out or was busy on this piece: send just this one again, keep the others rendering
            if (st.status === "failed" && job.attempts < 3 && isTransientFailure(st.raw)) await resendPiece(i);
            // no reason given: the same piece again (free when it fails); the job only stops on the last attempt
            if (st.status === "failed" && job.attempts < 3 && isGenericFailure(st.raw)) await resendPiece(i, "no_reason");
            // the job is lost: stop paying for the pieces still rendering
            for (const [k, other] of pieces.entries()) if (k !== i && !urls[k] && other.request_id) { await cancelRecast(deps, other.request_id).catch(() => undefined); if (job.progress?.pending_spend?.[other.request_id]) await renew(sb, job, bookSpend(other.request_id)).catch(() => undefined); }
            if (st.status === "failed" && p.engine === "light" && failureCode(st.raw) === "recast_failed" && !chosenRoute) {
              await renew(sb, job, { offer: await offerHighCapacity() });
              throw new RecastError(isTransientFailure(st.raw) ? "renderer_busy" : "light_refused");
            }
            throw new RecastError(st.status === "nsfw" ? "recast_nsfw" : st.status === "failed" ? failureCode(st.raw) : "recast_canceled");
          }
          pending++;
        }
        const done = renderIdx.filter((i) => urls[i]).length;
        const noteBase = ({ recast: "Rendering your recast", swap: "Rendering your swap", trend: "Rendering your trend" } as Record<string, string>)[tool] ?? "Rendering your video";
        await renew(sb, job, { done, total: renderIdx.length, note: renderIdx.length > 1 ? `${noteBase}: ${done} of ${renderIdx.length} parts done` : noteBase }); // one video to the person, however many pieces
        if (!pending) break;
        await sleep(POLL_MS);
      }
      // 3a. Fetch the pieces, join them, put the person's own sound back.
      await stamp("render_done", { note: "Finishing your video" });
      const files: string[] = [];
      for (const [i, u] of urls.entries()) {
        // a part kept as filmed: its own footage, cut to exactly the stretch it stands for (no render, nothing to fit)
        if (pieces[i].keep) { const k = join(dir, `kept-${i + 1}.mp4`); await (deps.prescale ?? prescaleSource)(original!, k, Math.round((pieces[i].end - pieces[i].start) * 100) / 100, pieces[i].start); files.push(k); continue; }
        const dl = await (deps.fetch ?? fetch)(u!, { signal: AbortSignal.timeout(300_000) });
        if (!dl.ok) throw new RecastError("recast_bad_output", `download ${dl.status}`, true);
        const bytes = Buffer.from(await dl.arrayBuffer());
        if (!bytes.length || bytes.length > OUTPUT_LIMIT) throw new RecastError("output_too_large");
        const f = join(dir, `out-${i + 1}.mp4`); await writeFile(f, bytes);
        const p = pieces[i], len = Math.round((p.end - p.start) * 100) / 100;
        // Every piece is brought to the length of the stretch it stands for, or each later piece starts late against the
        // person's sound (Light pads every render up to a whole second; a short shot was also held to 4 s before it left).
        // Until Dec 15 2026 only pieces under 4 s were cut back: later pieces played up to ~1 s late (REMAKE_DRIFT.md).
        const got = await (deps.probeSeconds ?? probeSeconds)(f);
        // what came back, kept beside what was sent (input-N.mp4) and logged, so a piece that plays longer or shorter than
        // planned can be measured afterwards (REMAKE_DRIFT.md; the Dec 15 live check). Best effort: never fails the job.
        const tracks = await (deps.probeTracks ?? probeTracks)(f).catch(() => null);
        const fitIt = needsFit(len, got, tracks?.v_seconds);
        log(`[recast] piece ${JSON.stringify({ job: job.id, piece: i + 1, of: urls.length, planned: len, container: got, ...(tracks ?? {}), fit: fitIt })}`);
        await sb.storage.from("studio-outputs").upload(`${job.user_id}/${job.id}/${job.lease_token}/returned-${i + 1}.mp4`, bytes, { contentType: "video/mp4", upsert: true }).catch(() => undefined);
        if (fitIt) { const fitted = join(dir, `out-${i + 1}-fit.mp4`); await (deps.fit ?? fitClip)(f, fitted, len); files.push(fitted); }
        else files.push(f);
      }
      const joined = join(dir, "joined.mp4"), out = join(dir, "out.mp4");
      const blends = pieces.map((p) => p.blend ?? 0);
      if (files.length > 1 && blends.some((x) => x > 0)) await (deps.join ?? joinPieces)(files, blends, joined);
      else if (files.length > 1) await (deps.concat ?? concatVideos)(files, joined); else await writeFile(joined, await readFile(files[0]));
      await renew(sb, job, { note: "Putting your sound back" });
      await (deps.mux ?? muxAudio)(joined, original, out);
      final = out;
      // Shots without a picked person inside rendered parts go back exactly as filmed (studio-keep-shots.ts, Trendjack's
      // own restore: each boundary snapped to the render's cut, no frame of a neighbouring shot shows); doubtful shots
      // are checked against the source first and go back unless the check confirms only picked people changed.
      if (sel && presence?.established && ((presence.restore ?? []).length || (presence.verify ?? []).length)) {
        let verified = job.progress?.presence_verified ?? null;
        if ((presence.verify ?? []).length && !verified) { verified = await (deps.verify ?? verifyShots)(sb, deps, job, final, original, presence.verify, sel); await renew(sb, job, { presence_verified: verified }); }
        const ranges: Array<[number, number]> = [...(presence.restore ?? []), ...(verified?.restore ?? [])].sort((a, b) => a[0] - b[0]);
        if (ranges.length) {
          const restored = join(dir, "restored.mp4");
          try { const plan = await (deps.keepShots ?? keepOriginalShots)(final, original, ranges, restored); final = restored; log(`[recast] shots kept as filmed ${JSON.stringify({ job: job.id, ranges, plan: plan.length, verified: verified?.answers ?? null })}`); }
          catch (e: any) { log(`[recast] keep shots failed ${JSON.stringify({ job: job.id, detail: scrubText(e?.message ?? e, 160) })}`); throw new RecastError("restore_failed", "the shots to keep as filmed could not be put back; trying again", true); }
        }
      }
      requestId = pieces.map((p) => p.request_id).filter(Boolean).join(",");
      await stamp("assembled");
    } else {
      // 2c. The second renderer (studio-swap-fal.ts, Dec 16 2026): a Swap or Recast that Higgsfield refused for copyright
      // (a studio character) is sent once, whole, to the renderer that takes them; behind STUDIO_SWAP_FAL_ENABLED, under the
      // job's cost ceiling, and only when the character picture is not a realistic human. It draws at 480p and is upscaled
      // to 1080p (round 3 of the bake-off: the 720p look at about half the cost). null = not possible here: the job then
      // ends as it always did (refused, every credit back).
      // The second renderer's picture, cut to exactly the stretch that was picked (the input was padded so nothing is
      // missing), with the person's own sound under it, not the renderer's copy (cut to its own 4n+1 frames). A render still
      // short holds its last frame for the missing frames (never stretched: no drift). Shared by the early preview (480p)
      // and the final (1080p), so the two always run the same length on the same sound.
      const fitSecondRender = async (raw: string, tag: string): Promise<string> => {
        const fdir = dir ?? (dir = await mkdtemp(join(tmpdir(), "studio-recast-")));
        const cutAtSent = Number(job.progress?.cut_at) || null;
        const capSent = directWindow ?? (cutAtSent ? Math.min(cutAtSent, windowSeconds(job.options, MAX_SECONDS[model])) : windowSeconds(job.options, MAX_SECONDS[model]));
        const want = Math.min(capSent, sourceSeconds > 0 ? sourceSeconds : Infinity);
        const tracks = await (deps.probeTracks ?? probeTracks)(raw).catch(() => null);
        const got = tracks?.v_seconds ?? await (deps.probeSeconds ?? probeSeconds)(raw);
        const sent = Number.isFinite(want) && want > 0 ? want : got;
        log(`[recast] render ${JSON.stringify({ job: job.id, engine: "second", tag, sent, ...(tracks ?? {}), short: got < sent - 0.5 / 24 })}`);
        const picture = join(fdir, `${tag}-fit.mp4`);
        if (got < sent - 0.5 / 24) await (deps.pad ?? padClip)(raw, picture, sent); else await (deps.fit ?? fitClip)(raw, picture, sent);
        if (!original) {
          original = join(fdir, "original.mp4");
          const src = await sb.storage.from("studio-uploads").download(sourceKey!);
          if (src.error || !src.data) throw src.error ?? new RecastError("source_missing");
          await writeFile(original, Buffer.from(await src.data.arrayBuffer()));
        }
        const out = join(fdir, `${tag}.mp4`);
        await (deps.mux ?? muxAudio)(picture, original, out, sent);
        return out;
      };
      // a step after the render that can still change the picture: a Trendjack template's kept or re-checked shots
      const laterPictureSteps = () => tool === "swap" && !!assetRow?.probe?.trendjack && (trendjackKeep(assetRow.probe).length > 0 || trendjackShots(assetRow.probe).length > 0);
      const secondRenderer = async (): Promise<{ status: string; videoUrl: string | null; raw: any } | null> => {
        type FalState = FalReq & { submitted_at?: string; usd?: number; render_usd?: number; upscale_usd?: number; resolution?: string; video_url?: string };
        let fr = job.progress?.fal as FalState | undefined;
        if (!fr?.request_id) {
          if (drivingUrl || !job.progress?.input_key || job.progress?.second_renderer?.refused) return null;
          const cutAt = Number(job.progress?.cut_at) || null;
          const window = directWindow ?? (cutAt ? Math.min(cutAt, windowSeconds(job.options, MAX_SECONDS[model])) : windowSeconds(job.options, MAX_SECONDS[model]));
          const seconds = Math.min(window, sourceSeconds > 0 ? sourceSeconds : Infinity) + (Number(job.progress?.render_pad) || 0);
          const ceiling = retryCeilingUsd(job.credits_reserved, studioCosts(deps.env ?? process.env, PLANS).credit_floor);
          // 480p then upscaled to 1080p unless STUDIO_SWAP_FAL_RES says otherwise; the ceiling covers both steps (and the pad)
          const plan = recastProPlan({ tool, seconds, ceilingUsd: ceiling, env: deps.env ?? process.env });
          if ("why" in plan) { log(`[recast] second renderer not used ${JSON.stringify({ job: job.id, why: plan.why })}`); return null; }
          const images = await characterUrls(sb, deps, job);
          // Decided again right before anything is sent, also on the direct route (routing V2): an approval revoked or
          // expired, or a picture replaced, since the job started (a restart in between included) is never sent.
          const el = await pictureEligibility(sb, deps, job);
          log(`[recast] eligibility ${JSON.stringify({ job: job.id, eligible: el.eligible, reason: el.reason, fallback: !directWindow })}`);
          if (!el.eligible) { await renew(sb, job, { second_renderer: { refused: el.reason }, ...(directWindow ? { route_reason: el.reason, not_eligible_at_send: true } : {}) }); return null; }
          if (!directWindow) await renew(sb, job, { route_reason: `refusal_fallback:${el.reason}` });
          const video = await sb.storage.from("studio-outputs").createSignedUrl(job.progress.input_key, 7200);
          if (video.error || !video.data) throw video.error ?? new RecastError("source_missing");
          const sub = await submitRecastPro(deps, recastProBody(video.data.signedUrl, images, genjutsuPrompt(tool, job), plan.resolution));
          fr = { ...sub, submitted_at: new Date(now()).toISOString(), usd: plan.usd, render_usd: plan.render_usd, upscale_usd: plan.upscale_usd, resolution: plan.resolution };
          await stamp("render_submitted", { fal: fr, note: "In the renderer's queue" });
          log(`[recast] second renderer submitted ${JSON.stringify({ job: job.id, tool, seconds, resolution: plan.resolution, usd: plan.usd, request: sub.request_id })}`);
        }
        const book = async (usd: number, product: string, ref: string, extra: Record<string, any>) => {
          if (usd > 0) recordCost({ job_id: job.id, user_id: (job as any).user_id ?? null, tool: String((job as any).tool ?? tool), provider: "fal", product, source: "recast_render",
            usd, basis: "list", ref, note: directWindow ? "direct (the character passed)" : "after a refusal on Higgsfield" });
          await renew(sb, job, { spend_usd: Math.round(((Number(job.progress?.spend_usd) || 0) + usd) * 10000) / 10000, ...extra });
        };
        /** Poll one request (render or upscale) until its video is ready; a busy host is waited out, a refusal throws. */
        const until = async (req: FalReq & { submitted_at?: string }, note: string, label: "render" | "upscale"): Promise<{ videoUrl: string; raw: any }> => {
          const since = Date.parse(req.submitted_at ?? "") || now();
          for (;;) {
            if (now() - since > maxWait) { await cancelFal(deps, req); throw new RecastError("recast_timeout"); }
            let r: Awaited<ReturnType<typeof pollRecastPro>>;
            try { r = await pollRecastPro(deps, req); }
            catch (e: any) { if (e instanceof RecastError && e.retry) { await renew(sb, job, { note: "Waiting for the renderer" }); await sleep(POLL_MS); continue; } throw e; }
            if (r.state === "done") { await stamp(`${label}_done`); return { videoUrl: r.videoUrl, raw: r.raw }; }
            if (r.queued === false) await stamp(`${label}_running`, { note }); else await renew(sb, job, { note });
            await sleep(POLL_MS);
          }
        };
        // 1. the render (skipped on a restart after it finished: its URL is kept)
        let rendered: { videoUrl: string; raw: any };
        if (fr.video_url) rendered = { videoUrl: fr.video_url, raw: null };
        else {
          rendered = await until(fr, ({ recast: "Rendering your recast", swap: "Rendering your swap" } as Record<string, string>)[tool] ?? "Rendering", "render");
          fr = { ...fr, video_url: rendered.videoUrl || undefined };
          await book(Number(fr.render_usd ?? fr.usd) || 0, `${tool} second renderer`, `fal:${fr.request_id}`, { fal: fr, renderer: "second" });
        }
        const delivered = (videoUrl: string, raw: any) => ({ status: "completed", videoUrl: videoUrl || null, raw });
        if (!rendered.videoUrl || !needsUpscale((fr.resolution as any) ?? "720p")) return delivered(rendered.videoUrl, rendered.raw);
        // 1b. Early preview (Dec 17 2026, behind STUDIO_EARLY_PREVIEW): the 480p render, fitted and under the person's own
        // sound exactly as the final will be, stored as preview.mp4 so the person can watch while the 1080p upscale runs.
        // Never when a step that could still change the picture follows (a Trendjack template's kept or checked shots),
        // never as the delivered file (the job stays running; the download is the final file). Best effort.
        if (earlyPreviewOn(deps.env ?? process.env, job.user_id) && !job.progress?.preview_key && !laterPictureSteps()) {
          try {
            const pdir = dir ?? (dir = await mkdtemp(join(tmpdir(), "studio-recast-")));
            const raw480 = join(pdir, "preview-raw.mp4");
            const pdl = await (deps.fetch ?? fetch)(rendered.videoUrl, { signal: AbortSignal.timeout(300_000) });
            if (!pdl.ok) throw new Error(`download ${pdl.status}`);
            await writeFile(raw480, Buffer.from(await pdl.arrayBuffer()));
            const pv = await fitSecondRender(raw480, "preview");
            const pkey = `${job.user_id}/${job.id}/${job.lease_token}/preview.mp4`;
            const put = await sb.storage.from("studio-outputs").upload(pkey, await readFile(pv), { contentType: "video/mp4", upsert: true });
            if (put.error) throw put.error;
            await stamp("preview", { preview_key: pkey, note: "Your video is ready to watch; enhancing to 1080p" });
          } catch (e: any) { if (e instanceof RecastError && e.code === "lease_lost") throw e; log(`[recast] preview skipped ${JSON.stringify({ job: job.id, detail: scrubText(e?.message ?? e, 160) })}`); }
        }
        // 2. the upscale to 1080p. Best effort: the render is paid for and already the right picture, so if the upscale
        // cannot be done the 480p render is delivered (never a refund for a video we have) and the log says so.
        try {
          let up = job.progress?.fal_up as (FalReq & { submitted_at?: string }) | undefined;
          if (!up?.request_id) {
            const sub = await submitUpscale(deps, rendered.videoUrl);
            up = { ...sub, submitted_at: new Date(now()).toISOString() };
            await stamp("upscale_submitted", { fal_up: up, note: job.progress?.preview_key ? "Your video is ready to watch; enhancing to 1080p" : "Sharpening your video" });
          }
          const sharp = await until(up, job.progress?.preview_key ? "Your video is ready to watch; enhancing to 1080p" : "Sharpening your video", "upscale");
          await book(Number(fr.upscale_usd) || 0, `${tool} upscale`, `fal:${up.request_id}`, { upscaled: true });
          if (sharp.videoUrl) return delivered(sharp.videoUrl, sharp.raw);
          throw new RecastError("recast_bad_output", "upscale completed without a video url");
        } catch (e: any) {
          if (!(e instanceof RecastError) || e.code === "lease_lost") throw e;
          log(`[recast] upscale failed, delivering the render ${JSON.stringify({ job: job.id, code: e.code, detail: String(e.message).slice(0, 200) })}`);
          await renew(sb, job, { upscaled: false });
          return delivered(rendered.videoUrl, rendered.raw);
        }
      };

      // The direct route (1b) on the second renderer. Failing there (down, refused, timed out) is not the person's problem: the
      // job is tried again on the usual path (Higgsfield Light, or the long path over 15 s or with cuts); second_renderer
      // keeps it from coming back here, so there is no loop.
      const viaDirect = async () => {
        let why = "returned nothing", got: { status: string; videoUrl: string | null; raw: any } | null = null;
        try { got = await secondRenderer(); }
        catch (e: any) { if (!(e instanceof RecastError) || e.code === "lease_lost") throw e; why = `${e.code}: ${String(e.message).slice(0, 160)}`; await renew(sb, job, { rejection: rejectionOf("fal", e.code, e.message) }); }
        if (got) return got;
        // no longer eligible at send time: the usual path, under the picture's own reason (not a renderer failure)
        const lapsed = job.progress?.not_eligible_at_send === true ? String(job.progress?.second_renderer?.refused ?? "not_eligible") : null;
        log(`[recast] ${lapsed ? "picture no longer eligible" : "second renderer failed"}, trying the usual path ${JSON.stringify({ job: job.id, why: lapsed ?? why })}`);
        await renew(sb, job, { fal: null, fal_up: null, direct_window: null, input_key: null, note: "Trying again", second_renderer: { refused: lapsed ?? `failed: ${scrubText(why, 80) ?? "unknown"}` } });
        throw new RecastError("renderer_busy", "second renderer failed; trying again on the usual path", true);
      };
      // 2b. Genjutsu: one request (or the one we already made before a restart). Not when the job is already with the second
      // renderer (a restart after 2b' below): that request is picked up in the wait.
      let direct: { status: string; videoUrl: string | null; raw: any } | null = null;
      if (!requestId && !job.progress?.fal?.request_id) {
        let videoUrl = drivingUrl;
        if (!videoUrl) {
          // Scale the source to 720p first: Higgsfield bills by the input's resolution, and renders 720p regardless.
          const scaled = join(dir!, "scaled.mp4");
          const cutAt = Number(job.progress?.cut_at) || null;
          const window = directWindow ?? (cutAt ? Math.min(cutAt, windowSeconds(job.options, MAX_SECONDS[model])) : windowSeconds(job.options, MAX_SECONDS[model]));
          await (deps.prescale ?? prescaleSource)(original!, scaled, directWindow ? Math.min(window, RECASTPRO_SEND_MAX) : window);
          // the direct route: the last frame held a moment longer (renderPad: capped at 45 s, by default only when it adds no
          // billed second), so the renderer's 4n+1 frames cover the clip; without it the render's own last frame is held in 3b
          let sendFile = scaled, hold = 0;
          if (directWindow) { hold = renderPad(window, deps.env ?? process.env); if (hold > 0) { sendFile = join(dir!, "scaled-padded.mp4"); await (deps.pad ?? padClip)(scaled, sendFile, window + hold); } }
          const inputKey = `${job.user_id}/${job.id}/${job.lease_token}/input-720p.mp4`;
          const put = await sb.storage.from("studio-outputs").upload(inputKey, await readFile(sendFile), { contentType: "video/mp4", upsert: true });
          if (put.error) throw put.error;
          const video = await sb.storage.from("studio-outputs").createSignedUrl(inputKey, 7200);
          if (video.error || !video.data) throw video.error ?? new RecastError("source_missing");
          videoUrl = video.data.signedUrl;
          await stamp("prepared", { note: "Sending your video to the renderer", input_key: inputKey, ...(hold ? { render_pad: hold } : {}) });
        } else await renew(sb, job, { done: 0, total: 1, note: "Sending the clip to the renderer" });
        // 2b'. The direct route decided in 1b. The second renderer failing (down, refused, timed out) is not the person's
        // problem: the job is tried again on the usual path (Higgsfield Light, or the long path over 15 s or with cuts), and
        // second_renderer keeps it from coming back here, so there is no loop.
        if (directWindow) direct = await viaDirect();
        if (!direct) {
          const images = await characterUrls(sb, deps, job, tool === "restyle");
          const prompt = genjutsuPrompt(tool, job);
          const sub = await submitRecast(deps, { tool, model, videoUrl, imageUrls: images, prompt, presetId: tool === "restyle" ? String(job.options?.style_id ?? "") : undefined, idempotencyKey: job.attempts ? `${job.id}:${job.attempts}` : job.id, resolution: RECAST_RESOLUTION });
          requestId = sub.request_id;
          const sentSeconds = Math.ceil(Math.min(drivingUrl ? sourceSeconds || 15 : windowSeconds(job.options, MAX_SECONDS[model]), sourceSeconds || Infinity) - 1e-6);
          await renew(sb, job, { request_id: requestId, submitted_at: new Date(now()).toISOString(), note: "In the renderer's queue", ...holdSpend(requestId, sub.estimate_usd ?? sentSeconds * higgsfieldCostPerSecond(model, deps.env), sub.estimate_usd != null ? "estimate" : "table") });
          log(`[recast] submitted ${JSON.stringify({ job: job.id, tool, model, request: requestId })}`);
          await stamp("render_submitted");
        }
      }

      // Wait. Every poll renews the lease; the job stays ours as long as we are alive.
      const started = Date.parse(job.progress?.submitted_at ?? "") || now();
      let result: { status: string; videoUrl: string | null; raw: any } | null = direct;
      // a restart while the second renderer was working: pick it up there, not at Higgsfield
      if (!result && job.progress?.fal?.request_id) result = directWindow ? await viaDirect() : await secondRenderer();
      for (;;) {
        if (result) break;
        if (now() - started > maxWait) throw new RecastError("recast_timeout");
        let st: { status: string; videoUrl: string | null; raw: any };
        try { st = await pollRecast(deps, requestId); }
        catch (e: any) { if (e instanceof RecastError && e.retry) { await renew(sb, job, { note: "Waiting for the renderer" }); await sleep(POLL_MS); continue; } throw e; }
        if (st.status === "completed") { result = st; if (job.progress?.pending_spend?.[requestId]) { log(`[recast] status fields ${JSON.stringify({ job: job.id, keys: Object.keys(st.raw ?? {}).slice(0, 30) })}`); await renew(sb, job, bookSpend(requestId, st.raw)); } break; }
        // "ip_detected" (a copyright refusal reported as its own status) is final too: before Dec 16 2026 it was polled until the timeout
        if (st.status === "failed" || st.status === "nsfw" || st.status === "canceled" || st.status === "cancelled" || /^ip[_-]?detected$/i.test(st.status)) {
          log(`[recast] ${st.status} ${JSON.stringify({ job: job.id, request: requestId, detail: JSON.stringify(st.raw).slice(0, 300) })}`);
          await renew(sb, job, { rejection: rejectionOf("higgsfield", st.status, st.raw) });
          // a refusal for copyright, or "content safety" (how Higgsfield's API reports a studio character on Full: live job
          // 3c79eaa8, Dec 16 2026), goes once to the second renderer; a real NSFW render is refused there too (its own check)
          if (st.status !== "canceled" && st.status !== "cancelled" && (isCopyrightRefusal(st.status, st.raw) || st.status === "nsfw")) {
            // a refused request is not billed: drop what was held for it before trying the second renderer
            const held = { ...(job.progress?.pending_spend ?? {}) }; delete held[requestId];
            await renew(sb, job, { pending_spend: held, copyright_refused: requestId });
            const alt = await secondRenderer();
            if (alt) { result = alt; break; }
            // the same character is refused again on any retry, and the high-capacity route is Higgsfield too: stop, refund
            throw new RecastError(st.status === "nsfw" ? "recast_nsfw" : failureCode(st.raw), "refused (copyright or content safety)");
          }
          const code = st.status === "nsfw" ? "recast_nsfw" : st.status === "failed" || /^ip[_-]?detected$/i.test(st.status) ? failureCode(st.raw) : "recast_canceled";
          // "Generation failed" with no reason: Genjutsu refuses clips whose shot changes inside the window it uses. A Light
          // swap or recast is retried on the long path, which takes cuts; a Full one is retried on the opening shot only, up
          // to the first cut. Attempts count claims, this one included, so 1 is the first run and 2 the retry.
          // The renderer timed out or was busy: same engine, same price, again (the queue allows three attempts).
          if (code === "recast_failed" && job.attempts < 3 && isTransientFailure(st.raw)) {
            await renew(sb, job, { request_id: null, submitted_at: null, note: "The renderer was busy; trying again" });
            throw new RecastError(code, "renderer busy or timed out, retrying on the same engine", true);
          }
          // Still failing after the retries, or refused outright: a Light swap or recast is NOT moved to the dearer renderer
          // on its own. It stops, every credit comes back, and the card offers to try again or to use the high-capacity
          // renderer at its price (the person confirms that price).
          if (code === "recast_failed" && model === "light" && (tool === "swap" || tool === "recast") && !drivingUrl) {
            await renew(sb, job, { offer: await offerHighCapacity() });
            throw new RecastError(isTransientFailure(st.raw) ? "renderer_busy" : "light_refused");
          }
          if (code === "recast_failed" && job.attempts < 2) {
            if (model === "light" && tool === "trend" && !drivingUrl) {
              await renew(sb, job, { request_id: null, submitted_at: null, engine: "seedance", seedance_only: true, note: "The renderer gave up once; trying again on the long path" });
              throw new RecastError(code, "generation failed once, retrying on the long path", true);
            }
            let cutAt: number | null = null;
            if (!drivingUrl && original) {
              const window = windowSeconds(job.options, MAX_SECONDS[model]);
              const cuts = await (deps.sceneCuts ?? sceneCuts)(original, window).catch(() => [] as number[]);
              cutAt = openingShot(cuts);
              if (cutAt != null && cutAt >= window) cutAt = null;
            }
            await renew(sb, job, { request_id: null, submitted_at: null, cut_at: cutAt, note: cutAt ? `The renderer gave up once; trying again with the opening shot only (${cutAt} s)` : "The renderer gave up once; trying again" });
            throw new RecastError(code, cutAt ? `generation failed once, retrying on the first ${cutAt} s` : "generation failed once, retrying", true);
          }
          throw new RecastError(code);
        }
        await renew(sb, job, { note: st.status === "in_progress" || st.status === "processing" ? ({ recast: "Rendering your recast", swap: "Rendering your swap", restyle: "Redrawing your video", trend: "Performing the trend" } as Record<string, string>)[tool] : "In the renderer's queue" });
        await sleep(POLL_MS);
      }
      if (!result?.videoUrl) throw new RecastError("recast_bad_output", "completed without a video url");

      // 3b. Fetch the result, put the sound back (Full renders picture only), make a poster, store everything.
      await renew(sb, job, { note: "Fetching the result" });
      dir = dir ?? await mkdtemp(join(tmpdir(), "studio-recast-"));
      const raw = join(dir, "raw.mp4"), source = join(dir, "source.mp4"), out = join(dir, "out.mp4");
      const dl = await (deps.fetch ?? fetch)(result.videoUrl, { signal: AbortSignal.timeout(300_000) });
      if (!dl.ok) throw new RecastError("recast_bad_output", `download ${dl.status}`, true);
      const bytes = Buffer.from(await dl.arrayBuffer());
      if (!bytes.length || bytes.length > OUTPUT_LIMIT) throw new RecastError("output_too_large");
      await writeFile(raw, bytes);
      final = raw;
      // What was sent: the source cut to the model's window (or to the first shot change), never longer than the source.
      const cutAtSent = Number(job.progress?.cut_at) || null;
      const capSent = directWindow ?? (cutAtSent ? Math.min(cutAtSent, windowSeconds(job.options, MAX_SECONDS[model])) : windowSeconds(job.options, MAX_SECONDS[model]));
      if (model === "light" && job.progress?.renderer === "second") {
        // The second renderer (Dec 17 2026): its picture is cut to exactly the stretch that was picked (the input was padded
        // so nothing is missing), and the person's own sound goes under it, not the renderer's copy, which it cuts to its
        // own 4n+1 frames. A render still short holds its last frame for the missing frames (never stretched: no drift).
        final = await fitSecondRender(raw, "final");
      } else if (model === "light") {
        // Light carries the person's own sound but pads the render up to a whole second with silent, moving frames:
        // cut it back to what was sent (REMAKE_DRIFT.md, Dec 15 2026). Unknown source length: leave it as it came.
        const sent = Math.min(capSent, sourceSeconds > 0 ? sourceSeconds : Infinity);
        if (Number.isFinite(sent) && sent > 0) {
          const got = await (deps.probeSeconds ?? probeSeconds)(raw);
          const tracks = await (deps.probeTracks ?? probeTracks)(raw).catch(() => null);
          const longer = Math.max(got, tracks?.v_seconds ?? 0) > sent + FIT_TOLERANCE;
          log(`[recast] render ${JSON.stringify({ job: job.id, engine: "light", sent, container: got, ...(tracks ?? {}), fit: longer })}`);
          if (longer) { const fitted = join(dir, "raw-fit.mp4"); await (deps.fit ?? fitClip)(raw, fitted, sent, true); final = fitted; }
        }
      }
      if (model === "full") {
        await renew(sb, job, { note: drivingUrl ? "Putting the sound back" : "Putting your sound back" });
        if (drivingUrl) {
          const dv = await (deps.fetch ?? fetch)(drivingUrl, { signal: AbortSignal.timeout(120_000) });
          if (!dv.ok) throw new RecastError("trend_unavailable", `clip ${dv.status}`, true);
          await writeFile(source, Buffer.from(await dv.arrayBuffer()));
        } else if (original) await writeFile(source, await readFile(original));
        else {
          const src = await sb.storage.from("studio-uploads").download(sourceKey!);
          if (src.error || !src.data) throw src.error ?? new RecastError("source_missing");
          await writeFile(source, Buffer.from(await src.data.arrayBuffer()));
        }
        // The full model returns the clip a little short (it plays faster): bring the picture back to the length that was
        // sent before the person's sound goes under it, or the sound drifts behind (up to ~0.25 s by the end).
        let picture = raw;
        const sent = Math.min(capSent, await (deps.probeSeconds ?? probeSeconds)(source));
        const got = await (deps.probeSeconds ?? probeSeconds)(raw);
        const tracks = await (deps.probeTracks ?? probeTracks)(raw).catch(() => null);
        const fitFull = sent > 0 && needsFit(sent, got, tracks?.v_seconds);
        log(`[recast] render ${JSON.stringify({ job: job.id, engine: "full", sent, container: got, ...(tracks ?? {}), fit: fitFull })}`);
        // the second renderer (a refused Full job) comes back a few frames short, not faster: hold its last frame, never stretch
        if (fitFull) { picture = join(dir, "raw-fit.mp4"); if (job.progress?.renderer === "second" && (tracks?.v_seconds ?? got) < sent) await (deps.pad ?? padClip)(raw, picture, sent); else await (deps.fit ?? fitClip)(raw, picture, sent); }
        await (deps.mux ?? muxAudio)(picture, source, out);
        final = out;
      }
    }
    // Trendjack, after the swap and in one pass: (1) a shot where the engine left the named person as filmed is made again
    // on its own, at our cost (the template's `shots`; owner, Dec 16 2026: "redo the missed shot at our cost"; Closer
    // b9561fd3 left him as filmed at 5.6-6.5 s), and (2) the shots the person is not in go back exactly as filmed (the
    // template's `keep`; Closer ae1230f4 invented one of them). Best effort: when a part cannot be done, the rest is
    // delivered and the log says so. The person is charged what they agreed to; a remade shot is ours.
    if (tool === "swap" && assetRow?.probe?.trendjack) {
      const template = String(assetRow.probe.trendjack);
      const keep = trendjackKeep(assetRow.probe), who = trendjackShots(assetRow.probe);
      if (keep.length || who.length) {
        let ready = false;
        try {
          dir = dir ?? await mkdtemp(join(tmpdir(), "studio-recast-"));
          if (!original) { original = join(dir, "original.mp4"); const src = await sb.storage.from("studio-uploads").download(sourceKey!); if (src.error || !src.data) throw src.error ?? new Error("source_missing"); await writeFile(original, Buffer.from(await src.data.arrayBuffer())); }
          ready = true;
        } catch (e: any) { log(`[trendjack] keep shots failed ${JSON.stringify({ job: job.id, template, detail: String(e?.message ?? e).slice(0, 200) })}`); }
        // (1) the missed shots, each sent alone (held to Light's 4 s floor), at most MAX_REDO_SHOTS
        let clips: RedoClip[] = [];
        if (ready && who.length) {
          try {
            const checks = await (deps.shotCheck ?? checkShots)(final, original!, who);
            const missed = checks.filter((c) => c.missed).slice(0, MAX_REDO_SHOTS);
            log(`[trendjack] shot check ${JSON.stringify({ job: job.id, template, scores: checks.map((c) => [c.at[0], c.score]), missed: missed.map((c) => c.at) })}`);
            type Redo = { at: [number, number]; request_id: string | null; input_key?: string | null; submitted_at?: string | null };
            // remembered on the job, so a restart waits for the same renders instead of paying for them again
            const redo: Redo[] = Array.isArray(job.progress?.redo) ? job.progress.redo.map((r: any) => ({ ...r })) : [];
            const find = (at: [number, number]) => redo.find((r) => r.at?.[0] === at[0] && r.at?.[1] === at[1]);
            let images: string[] | null = null;
            for (const [k, c] of missed.entries()) {
              if (find(c.at)?.request_id) continue;
              const len = Math.round((c.at[1] - c.at[0]) * 1000) / 1000;
              const file = join(dir!, `redo-${k + 1}.mp4`);
              await (deps.prescale ?? prescaleSource)(original!, file, len, c.at[0]);
              if (len < MIN_SECONDS) { const padded = join(dir!, `redo-${k + 1}-padded.mp4`); await (deps.pad ?? padClip)(file, padded, MIN_SECONDS); await writeFile(file, await readFile(padded)); }
              const inputKey = `${job.user_id}/${job.id}/${job.lease_token}/redo-input-${k + 1}.mp4`;
              const put = await sb.storage.from("studio-outputs").upload(inputKey, await readFile(file), { contentType: "video/mp4", upsert: true });
              if (put.error) throw put.error;
              const signed = await sb.storage.from("studio-outputs").createSignedUrl(inputKey, 7200);
              if (signed.error || !signed.data) throw signed.error ?? new Error("redo input not signed");
              images = images ?? await characterUrls(sb, deps, job, false);
              const sub = await submitRecast(deps, { tool, model: "light", videoUrl: signed.data.signedUrl, imageUrls: images, prompt: genjutsuPrompt(tool, job), idempotencyKey: `${job.id}:${job.attempts}:redo-${k + 1}`, resolution: RECAST_RESOLUTION });
              const entry: Redo = { at: c.at, request_id: sub.request_id, input_key: inputKey, submitted_at: new Date(now()).toISOString() };
              const was = redo.findIndex((r) => r.at?.[0] === c.at[0] && r.at?.[1] === c.at[1]);
              if (was >= 0) redo[was] = entry; else redo.push(entry);
              const tableUsd = Math.ceil(Math.max(MIN_SECONDS, len) - 1e-6) * higgsfieldCostPerSecond("light", deps.env);
              await renew(sb, job, { redo, note: "Redoing a shot the renderer missed", ...holdSpend(sub.request_id, sub.estimate_usd ?? tableUsd, sub.estimate_usd != null ? "estimate" : "table") });
              log(`[trendjack] redo submitted ${JSON.stringify({ job: job.id, template, shot: c.at, score: c.score, request: sub.request_id })}`);
            }
            // wait for them; one that fails or runs out of time is let go (the swap keeps that shot as it came)
            const urls = new Map<string, string>(), gone = new Set<string>();
            const waiting = missed.map((c) => find(c.at)).filter((r): r is Redo => !!r?.request_id);
            for (;;) {
              let pending = 0;
              for (const r of waiting) {
                const id = r.request_id!;
                if (urls.has(id) || gone.has(id)) continue;
                if (now() - (Date.parse(r.submitted_at ?? "") || now()) > maxWait) {
                  gone.add(id); await cancelRecast(deps, id).catch(() => undefined);
                  if (job.progress?.pending_spend?.[id]) await renew(sb, job, bookSpend(id));
                  log(`[trendjack] redo timeout ${JSON.stringify({ job: job.id, template, shot: r.at, request: id })}`);
                  continue;
                }
                let st: { status: string; videoUrl: string | null; raw: any };
                try { st = await pollRecast(deps, id); }
                catch (e: any) { if (e instanceof RecastError && e.retry) { pending++; continue; } throw e; }
                if (st.status === "completed" && st.videoUrl) { urls.set(id, st.videoUrl); if (job.progress?.pending_spend?.[id]) await renew(sb, job, bookSpend(id, st.raw)); continue; }
                if (st.status === "completed" || st.status === "failed" || st.status === "nsfw" || st.status === "canceled" || st.status === "cancelled") {
                  // Higgsfield bills only what succeeds: a refused render is dropped from what is held, not booked
                  gone.add(id);
                  const held = { ...(job.progress?.pending_spend ?? {}) }; delete held[id];
                  await renew(sb, job, { pending_spend: held });
                  log(`[trendjack] redo ${st.status} ${JSON.stringify({ job: job.id, template, shot: r.at, request: id, detail: JSON.stringify(st.raw).slice(0, 200) })}`);
                  continue;
                }
                pending++;
              }
              if (!pending) break;
              await renew(sb, job, { note: "Redoing a shot the renderer missed" });
              await sleep(POLL_MS);
            }
            // each one back, cut to its shot (the rest is the held frame) and checked again before it goes in
            for (const [k, c] of missed.entries()) {
              const r = find(c.at), url = r?.request_id ? urls.get(r.request_id) : undefined;
              if (!url) continue;
              const dl = await (deps.fetch ?? fetch)(url, { signal: AbortSignal.timeout(300_000) });
              if (!dl.ok) { log(`[trendjack] redo download failed ${JSON.stringify({ job: job.id, template, shot: c.at, status: dl.status })}`); continue; }
              const got = join(dir!, `redo-out-${k + 1}.mp4`), clip = join(dir!, `redo-clip-${k + 1}.mp4`);
              await writeFile(got, Buffer.from(await dl.arrayBuffer()));
              await (deps.trim ?? trimClip)(got, clip, Math.round((c.at[1] - c.at[0]) * 1000) / 1000);
              const shot = who.find((w) => w.at[0] === c.at[0] && w.at[1] === c.at[1])!;
              const after = await (deps.clipCheck ?? checkClip)(clip, original!, shot).catch(() => null);
              if (after != null && after < MISS_BELOW) { log(`[trendjack] redo still missed ${JSON.stringify({ job: job.id, template, shot: c.at, before: c.score, after })}`); continue; }
              clips.push({ at: c.at, path: clip });
              log(`[trendjack] redo done ${JSON.stringify({ job: job.id, template, shot: c.at, before: c.score, after })}`);
            }
          } catch (e: any) {
            if (e instanceof RecastError && e.code === "lease_lost") throw e;
            clips = [];
            log(`[trendjack] redo failed ${JSON.stringify({ job: job.id, template, detail: String(e?.message ?? e).slice(0, 200) })}`);
          }
        }
        // (2) one render: the kept shots from the template, the remade shots from their clips, the swap everywhere else
        if (ready && (keep.length || clips.length)) {
          try {
            const kept = join(dir!, "kept.mp4");
            const plan = await (deps.keepShots ?? keepOriginalShots)(final, original!, keep, kept, clips);
            final = kept;
            log(`[trendjack] kept shots ${JSON.stringify({ job: job.id, template, plan, redone: clips.map((c) => c.at) })}`);
          } catch (e: any) { log(`[trendjack] keep shots failed ${JSON.stringify({ job: job.id, template, detail: String(e?.message ?? e).slice(0, 200) })}`); }
        }
      }
    }
    const still = join(dir!, "out.jpg");
    const seconds = await (deps.probeSeconds ?? probeSeconds)(final);
    await (deps.poster ?? makePoster)(final, still);
    const key = `${job.user_id}/${job.id}/${job.lease_token}/1.mp4`;
    const video = await readFile(final), image = await readFile(still);
    const up1 = await sb.storage.from("studio-outputs").upload(key, video, { contentType: "video/mp4", upsert: false });
    if (up1.error) throw up1.error;
    const up2 = await sb.storage.from("studio-outputs").upload(key.replace(/\.mp4$/, ".jpg"), image, { contentType: "image/jpeg", upsert: false });
    if (up2.error) log(`[recast] poster upload failed ${JSON.stringify({ job: job.id, error: up2.error.message })}`);
    const costs = studioCosts(deps.env ?? process.env, PLANS);
    const per = model === "light" ? costs.recast_light_second : costs.recast_second;
    // The person pays for the stretch they picked, on the same rule as the quote (billableSeconds): never for a render that
    // came back a hair longer, never an extra second (Dec 17 2026). A direct-route job covers its own window (up to 45 s;
    // until Dec 17 it was capped at Light's 15 s here, which would have charged a 30 s job for 15).
    const cutAt = engine === "genjutsu" ? Number(job.progress?.cut_at) || null : null;
    const window = directWindow ?? (engine === "seedance" ? lightWindow : cutAt ? Math.min(cutAt, windowSeconds(job.options, MAX_SECONDS[model])) : windowSeconds(job.options, MAX_SECONDS[model]));
    const billed = billableSeconds(sourceSeconds || seconds, window);
    // the long path is settled on what its pieces cost us (padding, overlaps, the renderer), at the Light tools' margin,
    // never below the per-second price and never above what the person agreed to
    let planCredits = 0;
    if (engine === "seedance" && Array.isArray(job.progress?.pieces) && costs.credit_floor && costs.light_margin != null) {
      const ps = job.progress.pieces as Array<{ start: number; end: number; engine?: string }>;
      const anchorSeconds = Number(job.progress?.anchor_seconds) || 0; // a dedicated anchor render, when one was needed
      const anchorList = job.progress?.anchor_engine === "seedance" ? seedanceListPerSecond() : higgsfieldListPerSecond("light");
      const usd = ps.reduce((n, p) => n + (p.engine === "light" ? Math.ceil(Math.max(MIN_SECONDS, p.end - p.start) - 1e-6) * higgsfieldListPerSecond("light") : Math.ceil(p.end - p.start - 1e-6) * seedanceListPerSecond()), 0) + anchorSeconds * anchorList;
      planCredits = creditsForCost(usd, costs.credit_floor, costs.light_margin);
    }
    const charged = Math.min(job.credits_reserved, Math.max(billed * per, planCredits));
    const pieceCount = Array.isArray(job.progress?.pieces) ? job.progress.pieces.length : 1;
    const castCount = Array.isArray(job.options?.cast) ? job.options.cast.length : 1;
    const outputs = [{ index: 1, key, poster_key: up2.error ? undefined : key.replace(/\.mp4$/, ".jpg"), bytes: video.length, duration: Math.round(seconds * 1000) / 1000, model, tool, engine, request_id: requestId, audio: model === "full" || engine === "seedance" || job.progress?.renderer === "second" ? "muxed_from_source" : "native", input_key: job.progress?.input_key ?? null, ...(job.progress?.renderer === "second" ? { renderer: "second", request_id: job.progress?.fal?.request_id ?? null } : {}), ...(castCount > 1 ? { cast: castCount } : {}), ...(engine === "seedance" ? { piece_engine: job.progress?.piece_engine ?? "seedance" } : {}), ...(engine === "seedance" && pieceCount > 1 ? { pieces: pieceCount, note: `Rendered in ${pieceCount} pieces at the camera changes and joined` } : {}), ...(cutAt ? { cut_at: cutAt, note: `Cut at the first shot change (${cutAt} s): the renderer takes one continuous shot` } : {}) }];
    await stamp("finished");
    try {
      const done = await sb.rpc("studio_complete", { p_job: job.id, p_token: job.lease_token, p_outputs: outputs, p_credits_charged: charged });
      if (done.error) throw done.error;
    } catch { return "completion_unconfirmed"; }
    log(`[recast] done ${JSON.stringify({ job: job.id, seconds: Math.round(seconds * 10) / 10, charged })}`);
    return "done";
  } catch (e: any) {
    if (e instanceof RecastError && e.code === "lease_lost") return "lease_lost";
    const code = e instanceof RecastError ? e.code : "worker_error";
    const retry = e instanceof RecastError ? e.retry : true;
    log(`[recast] ${code} ${JSON.stringify({ job: job.id, detail: String(e?.message ?? e).slice(0, 200) })}`);
    return fail(code, retry, e);
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Claim one recast job if a slot is free. Several can wait on Higgsfield at once; the cap is small on purpose. */
export function startRecastLoop(sbFn: () => SupabaseClient, deps: RecastDeps = {}, intervalMs = 15_000, maxParallel = 3): NodeJS.Timeout | null {
  const env = deps.env ?? process.env;
  if (!env.HIGGSFIELD_API_KEY || env.STUDIO_RECAST_ENABLED === "false") return null;
  const log = deps.log ?? ((l: string) => console.log(l));
  const worker = `recast-${randomUUID()}`;
  let running = 0;
  const tick = async () => {
    if (running >= maxParallel) return;
    try {
      const sb = sbFn();
      // One claim per tick, trying each tool of the suite in turn so a busy Recast queue never starves a Swap.
      let job: Job | null = null;
      for (const tool of SUITE_TOOLS) {
        if (tool !== "recast" && env[`STUDIO_${tool.toUpperCase()}_ENABLED`] === "false") continue;
        const r = await claimJob(sb, tool, worker);
        if (r.error) throw r.error;
        const j = r.data as Job | null;
        if (j && j.id) { job = { ...j, tool: j.tool ?? tool }; break; }
      }
      if (!job) return;
      running++;
      withCostRun({ job_id: job.id, user_id: (job as any).user_id ?? null, tool: String((job as any).tool ?? "recast") }, () => runRecastJob(sb, { ...deps, log }, job)).then((s) => log(`[recast] ${s} ${job.id}`)).catch((e) => log(`[recast] crashed ${job.id} ${e?.message ?? e}`)).finally(() => { running--; });
    } catch (e: any) { log(`[recast] claim failed ${String(e?.message ?? e).slice(0, 200)}`); }
  };
  const t = setInterval(tick, intervalMs);
  setTimeout(tick, 8_000);
  return t;
}
