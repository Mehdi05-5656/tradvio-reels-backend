// Anime Studio, phase C (docs/anime/PLAN.md, approved Dec 15 2026): filmed takes on Kling 4.5 Preview.
//
//   draft     a 480p draft from a start frame (a painted keyframe, or a frame of an earlier take), optional end frame,
//             3-45 s. $0.049/s (engine test, Dec 15). The person watches it and keeps it or takes it again.
//   pickup    the fix for one bad moment (reference 3, WHITEOUT): a short draft between a first and a last frame, both
//             from the take being fixed (or a painting), spliced in later, so only those seconds are paid.
//   finalize  the kept draft at 1080p: the SAME take, sharper (frames matched 0.98-0.998 in the engine test). $0.197/s.
//   upscale   the standard tier: the draft upscaled to 1080p size by the ByteDance upscaler (fal), $0.0072/s.
// All four are instrument jobs run here (options.anime_take), priced before they run, refunded when they fail.
// The engine has no shape setting: the take has the start frame's shape, so keyframes are painted at 16:9 or 9:16.
// Off until STUDIO_ANIME_ENABLED; admins only until STUDIO_ANIME_OPEN. NOT yet proven live (Dec 15 2026).
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { recordCost } from "./studio-costs.js";
import { falPoll, falSubmit } from "./studio-fal.js";
import { creditValueFloor, creditsForCost, type PlanLike } from "./studio-pricing.js";
import { RecastError, billedUsdOf } from "./studio-recast.js";
import { readShow } from "./studio-cartoon.js";
import { ANIME_RATES, animeEnabled, animeOpen, screenAnimeText } from "./studio-anime.js";
import { ShortsError, type ShortsDeps } from "./studio-shorts.js";
import { command } from "./video-render.js";

type Env = Record<string, string | undefined>;
export type TakeKind = "draft" | "pickup" | "finalize" | "upscale";
export const KLING_DRAFT = "kling-video/v4.5-preview/image-to-video";
export const KLING_FINALIZE = "kling-video/v4.5-preview/finalize-draft";
export const UPSCALER = "fal-ai/bytedance-upscaler/upscale/video";
export const TAKE_LIMITS = { draft: [3, 45] as [number, number], pickup: [3, 6] as [number, number], prompt_max: 2500 };
/** Our cost per second of each kind (list; the engine's own bill replaces it when it reports one). */
export const TAKE_USD_PER_S: Record<TakeKind, number> = { draft: ANIME_RATES.draft, pickup: ANIME_RATES.draft, finalize: ANIME_RATES.finalize, upscale: ANIME_RATES.upscale };
const words = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** A frame the engine starts or ends on: a painting's picture, or one moment of an earlier take. */
export type FrameRef = { job_id: string; index: number; key: string; kind: "image" | "video"; at: number | null };
async function frameRef(sb: SupabaseClient, u: string, showId: string, raw: any, what: string): Promise<FrameRef> {
  const id = String(raw?.job_id ?? "");
  if (!UUID.test(id)) throw new ShortsError("frame_unknown", `Pick the ${what}.`, 400);
  const j = await sb.from("studio_jobs").select("id,user_id,status,options,outputs").eq("id", id).eq("user_id", u).maybeSingle();
  const job: any = j.data, o = job?.options ?? {};
  const mine = o.anime_paint?.show_id === showId || o.anime_take?.show_id === showId;
  const out = ((job?.outputs ?? []) as any[]).find((x) => Number(x?.index) === Number(raw?.index ?? 1));
  if (!job || job.status !== "done" || !mine || !out?.key) throw new ShortsError("frame_unknown", `The ${what} could not be found. Pick it again.`, 400);
  if (out.kind === "video") {
    const at = Number(raw?.at); const dur = Number(out.duration ?? o.anime_take?.seconds ?? 0);
    if (!Number.isFinite(at) || at < 0 || (dur && at > dur)) throw new ShortsError("frame_time", `Pick the moment of the ${what} inside the take.`, 400);
    return { job_id: id, index: Number(out.index), key: out.key, kind: "video", at };
  }
  return { job_id: id, index: Number(out.index), key: out.key, kind: "image", at: null };
}

/** A take's price and request. `{ show_id, kind, prompt?, seconds?, start?, end?, take? }`:
 *  draft/pickup need `start` (and pickup `end`); finalize/upscale need `take` (a finished draft). */
export async function quoteAnimeTake(sb: SupabaseClient, u: string, raw: any, plans: PlanLike[], o: { admin: boolean; env?: Env }) {
  const env = o.env ?? process.env;
  if (!animeEnabled(env) || (!animeOpen(env) && !o.admin)) throw new ShortsError("anime_unknown", "Anime Studio is not open yet", 404);
  const kind = (["draft", "pickup", "finalize", "upscale"] as TakeKind[]).find((k) => k === raw?.kind);
  if (!kind) throw new ShortsError("take_kind", "Pick what to film: a draft, a pickup, the 1080p take or an upscale.", 400);
  const show = await readShow(sb, u, raw?.show_id, "anime"), floor = creditValueFloor(plans);
  let req: Record<string, any>;
  if (kind === "draft" || kind === "pickup") {
    const prompt = words(raw?.prompt, TAKE_LIMITS.prompt_max);
    if (prompt.length < 12) throw new ShortsError("take_prompt", "Say what happens in this shot.", 400);
    const refused = screenAnimeText(prompt); if (refused) throw new ShortsError("anime_refused", refused, 422);
    const [lo, hi] = TAKE_LIMITS[kind], seconds = Math.round(Number(raw?.seconds));
    if (!Number.isFinite(seconds) || seconds < lo || seconds > hi) throw new ShortsError("take_seconds", `A ${kind} is ${lo} to ${hi} seconds.`, 400);
    const start = await frameRef(sb, u, show.id, raw?.start, "first frame");
    const end = raw?.end ? await frameRef(sb, u, show.id, raw.end, "last frame") : null;
    if (kind === "pickup" && !end) throw new ShortsError("pickup_end", "A pickup goes from a first frame to a last frame: pick the last one too.", 400);
    req = { prompt, seconds, start, end, fixes: kind === "pickup" && raw?.fixes ? { job_id: String(raw.fixes.job_id ?? ""), from: Number(raw.fixes.from), to: Number(raw.fixes.to) } : null };
  } else {
    const id = String(raw?.take?.job_id ?? raw?.take ?? "");
    const j = UUID.test(id) ? await sb.from("studio_jobs").select("id,user_id,status,options,outputs,progress").eq("id", id).eq("user_id", u).maybeSingle() : { data: null };
    const t: any = j.data, at = t?.options?.anime_take, out = ((t?.outputs ?? []) as any[]).find((x) => x?.kind === "video");
    if (!t || t.status !== "done" || at?.show_id !== show.id || !["draft", "pickup"].includes(at?.kind) || !out?.key) throw new ShortsError("take_unknown", "Pick a finished draft first.", 400);
    if (kind === "finalize" && !out.draft_id) throw new ShortsError("take_unknown", "This draft cannot be made 1080p.", 400);
    req = { seconds: Number(at.seconds), from: { job_id: t.id, key: out.key, draft_id: out.draft_id ?? null } };
  }
  const usd = Math.round(TAKE_USD_PER_S[kind] * req.seconds * 10000) / 10000;
  const endpoint = kind === "finalize" ? KLING_FINALIZE : kind === "upscale" ? UPSCALER : KLING_DRAFT;
  const label = kind === "draft" ? `${req.seconds} s draft` : kind === "pickup" ? `${req.seconds} s pickup` : kind === "finalize" ? `${req.seconds} s at 1080p` : `${req.seconds} s upscaled`;
  return { tool: "instrument" as const, credits: creditsForCost(usd, floor),
    options: { endpoint, anime_take: { show_id: show.id, kind, shape: raw?.shape === "9:16" ? "9:16" : "16:9", ...req }, look_title: `${label} · ${show.name}`, usd, cost_usd: usd, priced_by: "table" as const, units: req.seconds, output: "video" as const, params: {}, inputs: {} },
    summary: `${label} · Kling 4.5 Preview${kind === "upscale" ? " + upscale" : ""} · a few minutes · not charged if it cannot be made`, floor };
}

/** A signed URL the engine can read for a frame: a painting as it is, or one moment of a take cut out as a JPEG and
 *  kept beside the job (so a restart reads the same frame). */
async function frameUrl(sb: SupabaseClient, job: any, f: FrameRef, name: string, d: { grab?: (video: Buffer, at: number) => Promise<Buffer> }): Promise<string> {
  let key = f.key;
  if (f.kind === "video") {
    key = `${job.user_id}/${job.id}/frames/${name}.jpg`;
    const have = await sb.storage.from("studio-outputs").createSignedUrl(key, 3600);
    if (!have.data?.signedUrl) {
      const dl = await sb.storage.from("studio-outputs").download(f.key);
      if (dl.error || !dl.data) throw new RecastError("recast_failed", "the take could not be read", true);
      const jpg = await (d.grab ?? grabFrame)(Buffer.from(await dl.data.arrayBuffer()), f.at ?? 0);
      const up = await sb.storage.from("studio-outputs").upload(key, jpg, { contentType: "image/jpeg", upsert: true }); if (up.error) throw up.error;
    }
  }
  const s = await sb.storage.from("studio-outputs").createSignedUrl(key, 3600);
  if (!s.data?.signedUrl) throw new RecastError("recast_failed", "a frame could not be read", true);
  return s.data.signedUrl;
}
/** One frame of a video at `at` seconds, as a full-size JPEG. */
export async function grabFrame(video: Buffer, at: number): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), "anime-frame-"));
  try { const v = join(dir, "v.mp4"), out = join(dir, "f.jpg"); await writeFile(v, video);
    await command("ffmpeg", ["-v", "error", "-y", "-ss", String(Math.max(0, at)), "-i", v, "-frames:v", "1", "-q:v", "2", out], undefined, 60_000);
    return await readFile(out); } finally { await rm(dir, { recursive: true, force: true }); }
}

type Hooks = { renew: (p: Record<string, any>) => Promise<void>; fail: (code: string, retry: boolean, detail?: unknown) => Promise<string>; hf: (path: string, init?: any) => Promise<{ status: number; body: any }> };
const videoUrlOf = (b: any): string | null => b?.video?.url ?? b?.videos?.[0]?.url ?? b?.output?.video?.url ?? JSON.stringify(b ?? {}).match(/https:[^"]+\.mp4[^"]*/)?.[0] ?? null;
const POLL_MS = 5000, MAX_WAIT_MS = 20 * 60_000;
/** The take job: one request, kept in the job's progress so a restart polls it instead of paying again. */
export async function runAnimeTakeJob(sb: SupabaseClient, deps: ShortsDeps & { now?: () => number; grab?: (video: Buffer, at: number) => Promise<Buffer> }, job: any, h: Hooks): Promise<string> {
  const env = deps.env ?? process.env, log = deps.log ?? (() => undefined), sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))), now = deps.now ?? Date.now, fx = deps.fetch ?? fetch;
  try {
    const a = job.options?.anime_take, kind = a?.kind as TakeKind;
    if (!a || !TAKE_USD_PER_S[kind]) throw new ShortsError("take_request_unknown", "This take's request could not be read", 400);
    const p: any = job.progress ?? {};
    let q: any = p.request ?? null;
    if (!q) {
      await h.renew({ stage: "film", note: kind === "finalize" ? "Making it 1080p" : kind === "upscale" ? "Upscaling" : "Filming the draft" });
      if (kind === "draft" || kind === "pickup") {
        const body: Record<string, any> = { prompt: a.prompt, duration: a.seconds, draft: true, image_url: await frameUrl(sb, job, a.start, "start", deps) };
        if (a.end) body.end_image_url = await frameUrl(sb, job, a.end, "end", deps);
        const r = await h.hf(`/${KLING_DRAFT}`, { method: "POST", body: JSON.stringify(body), idempotency: `${job.id}-take` });
        if (![200, 201, 202].includes(r.status) || !r.body?.request_id) throw new RecastError("recast_rejected", `draft ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
        q = { host: "hf", request_id: String(r.body.request_id), started: now() };
      } else if (kind === "finalize") {
        const r = await h.hf(`/${KLING_FINALIZE}`, { method: "POST", body: JSON.stringify({ draft_id: a.from.draft_id }), idempotency: `${job.id}-final` });
        if (![200, 201, 202].includes(r.status) || !r.body?.request_id) throw new RecastError("recast_rejected", `finalize ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
        q = { host: "hf", request_id: String(r.body.request_id), started: now() };
      } else {
        const s = await sb.storage.from("studio-outputs").createSignedUrl(a.from.key, 3600); if (!s.data?.signedUrl) throw new RecastError("recast_failed", "the draft could not be read", true);
        const f = await falSubmit(fx, env, UPSCALER, { video_url: s.data.signedUrl, target_resolution: "1080p", enhancement_tier: "standard", enhancement_preset: "aigc", fidelity: "high", target_fps: 24 });
        q = { host: "fal", ...f, started: now() };
      }
      await h.renew({ request: q });
    }
    let url: string | null = null, billed: number | null = null;
    for (;;) {
      if (now() - (q.started ?? now()) > MAX_WAIT_MS) throw new RecastError("recast_timeout");
      try {
        if (q.host === "hf") {
          const r = await h.hf(`/requests/${encodeURIComponent(q.request_id)}/status`, { method: "GET" });
          const status = String(r.body?.status ?? "").toLowerCase();
          if (["failed", "nsfw", "canceled", "cancelled"].includes(status)) throw new RecastError(status === "nsfw" ? "recast_nsfw" : "recast_failed", `engine said ${status}`);
          if (status === "completed") { billed = billedUsdOf(r.body); url = videoUrlOf(r.body); if (!url) throw new RecastError("recast_failed", "no video in the answer"); break; }
        } else {
          const r = await falPoll(fx, env, q);
          if (r.state === "done") { url = videoUrlOf(r.result); if (!url) throw new RecastError("recast_failed", "no video in the answer"); break; }
        }
      } catch (e: any) { if (e instanceof RecastError && e.retry) { await sleep(POLL_MS); continue; } throw e; }
      await sleep(POLL_MS);
    }
    const v = await fx(url!); if (!v.ok) throw new RecastError("recast_failed", `take download ${v.status}`, true);
    const key = `${job.user_id}/${job.id}/${job.lease_token}/1.mp4`;
    const up = await sb.storage.from("studio-outputs").upload(key, Buffer.from(await v.arrayBuffer()), { contentType: "video/mp4", upsert: true }); if (up.error) throw up.error;
    const usd = billed ?? Math.round(TAKE_USD_PER_S[kind] * a.seconds * 10000) / 10000;
    recordCost({ job_id: job.id, user_id: job.user_id ?? null, tool: "instrument", provider: q.host === "hf" ? "higgsfield" : "fal", product: q.host === "hf" ? (kind === "finalize" ? KLING_FINALIZE : KLING_DRAFT) : UPSCALER, source: `anime_${kind}`, units: { seconds: a.seconds }, usd, basis: billed != null ? "metered" : "list", ref: `${q.host}:${q.request_id}`, note: `Anime Studio ${kind}` });
    const outputs = [{ index: 1, key, kind: "video", tool: "instrument", title: job.options?.look_title ?? "Anime take", duration: a.seconds, show_id: a.show_id, take: kind,
      ...(kind === "draft" || kind === "pickup" ? { draft_id: q.request_id } : { from: a.from?.job_id ?? null }), ...(a.fixes ? { fixes: a.fixes } : {}) }];
    const done = await sb.rpc("studio_complete", { p_job: job.id, p_token: job.lease_token, p_outputs: outputs, p_credits_charged: job.credits_reserved });
    if (done.error) return "completion_unconfirmed";
    log(`[anime] take ${JSON.stringify({ job: job.id, kind, seconds: a.seconds, usd })}`);
    return "done";
  } catch (e: any) {
    const code = e instanceof ShortsError || e instanceof RecastError ? e.code : "anime_take_failed";
    const retry = e instanceof RecastError ? !!e.retry : e instanceof ShortsError ? e.retry : false;
    log(`[anime] take failed ${JSON.stringify({ job: job.id, code, error: String(e?.message ?? e).slice(0, 300) })}`);
    return h.fail(code, retry, e);
  }
}
