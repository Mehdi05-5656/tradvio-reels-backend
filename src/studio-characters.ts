// Clone8 Studio: the Character runner. A queued character job asks Higgsfield Soul for one portrait from the person's
// description (human or animal), stores it as an image asset in their library, and charges one character unit. The asset
// is then a reference for Recast, Swap and Trend like an uploaded photo. Runs as a timer loop in the web service.
// Soul standard accepts resolution 720p or 1080p (the first live run was refused with "2K", Oct 29, 2026).
import { recordCost, withCostRun } from "./studio-costs.js";
import { studioFail } from "./studio-fail.js";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { command } from "./video-render.js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { PLANS } from "./studio.js";
import { CHARACTER_IMAGE_COST_USD, studioCosts } from "./studio-pricing.js";
import { billedUsdOf, failureCode, higgsfieldAuth, isGenericFailure, isTransientFailure, RecastError, HF_BASE } from "./studio-recast.js";
import { PHOTO_ENDPOINT } from "./studio-influencer.js";
import { fileSig, keepVerdict, PROMPT_SCREEN_VERSION, screenCharacterPrompt } from "./studio-likeness.js";
import { claimJob } from "./studio-leases.js";

export const SOUL_ENDPOINT = "higgsfield-ai/soul/standard";
const POLL_MS = 5_000, MAX_WAIT_MS = 10 * 60_000, IMAGE_LIMIT = 33_554_432;

export type CharacterDeps = { fetch?: typeof fetch; env?: Record<string, string | undefined>; log?: (line: string) => void; sleep?: (ms: number) => Promise<void>; now?: () => number; toJpeg?: (png: Buffer) => Promise<Buffer> };

/** PNG (or WebP) bytes to JPEG bytes with ffmpeg. */
export async function toJpeg(input: Buffer): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), "studio-character-"));
  try {
    const src = join(dir, "in.img"), out = join(dir, "out.jpg");
    await writeFile(src, input);
    await command("ffmpeg", ["-v", "error", "-nostdin", "-y", "-i", src, "-frames:v", "1", "-q:v", "2", "-pix_fmt", "yuvj420p", out], undefined, 60_000);
    return await readFile(out);
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}
type Job = { id: string; user_id: string; lease_token: string; options: any; credits_reserved: number; progress: any; attempts: number };

/** The portrait prompt: the person's words, framed so the result works as a Genjutsu reference (one subject, facing the camera). */
export function characterPrompt(options: any): string {
  // an AI influencer arrives with its prompt already composed from its traits (studio-influencer.ts), framed and all
  if (options?.kind === "influencer" && typeof options.prompt === "string" && options.prompt.trim()) return options.prompt.trim().slice(0, 900);
  const desc = String(options?.prompt ?? "").trim().slice(0, 600);
  return options?.mode === "animal"
    ? `Photorealistic portrait of ${desc}, sitting upright facing the camera like a person, full upper body visible, soft studio light, plain neutral background, sharp detail, no text`
    : `Photorealistic portrait of ${desc}, facing the camera, head and shoulders to waist visible, soft studio light, plain neutral background, natural skin, sharp detail, no text`;
}

async function hf(deps: CharacterDeps, path: string, init: RequestInit & { idempotency?: string } = {}): Promise<any> {
  const key = deps.env?.HIGGSFIELD_API_KEY ?? process.env.HIGGSFIELD_API_KEY;
  if (!key) throw new RecastError("recast_not_configured");
  const headers: Record<string, string> = { authorization: higgsfieldAuth(key), "content-type": "application/json", accept: "application/json" };
  if (init.idempotency) headers["idempotency-key"] = init.idempotency;
  const r = await (deps.fetch ?? fetch)(path.startsWith("http") ? path : `${HF_BASE}${path}`, { ...init, headers, signal: AbortSignal.timeout(60_000) });
  const text = await r.text();
  let body: any = null; try { body = text ? JSON.parse(text) : null; } catch { body = { raw: text.slice(0, 300) }; }
  if (r.status === 401 || r.status === 403) throw new RecastError("recast_auth", `Higgsfield refused the key (${r.status})`);
  if (r.status === 402) throw new RecastError("recast_balance", "Higgsfield balance exhausted");
  if (r.status === 429 || r.status >= 500) throw new RecastError("recast_unavailable", `Higgsfield ${r.status}`, true);
  if (!r.ok) throw new RecastError("recast_rejected", `Higgsfield ${r.status}: ${JSON.stringify(body).slice(0, 200)}`);
  return body;
}

export async function submitCharacter(deps: CharacterDeps, p: { prompt: string; idempotencyKey: string; count?: number }) {
  const r = await hf(deps, `/${SOUL_ENDPOINT}`, { method: "POST", body: JSON.stringify({ prompt: p.prompt, num_images: p.count === 4 ? 4 : 1, resolution: "1080p", aspect_ratio: "3:4" }), idempotency: p.idempotencyKey });
  if (!r?.request_id) throw new RecastError("recast_rejected", "no request id in the reply");
  return { request_id: String(r.request_id) };
}
/** An influencer drawn from the person's photo: the image-edit model takes the photo as its reference and the composed
 *  prompt as the styling, one portrait at a time. */
export async function submitFromPhoto(deps: CharacterDeps, p: { prompt: string; photoUrl: string; idempotencyKey: string }) {
  const r = await hf(deps, `/${PHOTO_ENDPOINT}`, { method: "POST", body: JSON.stringify({ prompt: p.prompt, image_urls: [p.photoUrl], quality: "high", resolution: "2k", aspect_ratio: "3:4", enhance_prompt: false }), idempotency: p.idempotencyKey });
  if (!r?.request_id) throw new RecastError("recast_rejected", "no request id in the reply");
  return { request_id: String(r.request_id) };
}
export async function pollCharacter(deps: CharacterDeps, requestId: string): Promise<{ status: string; imageUrl: string | null; imageUrls: string[]; raw: any }> {
  const r = await hf(deps, `/requests/${encodeURIComponent(requestId)}/status`, { method: "GET" });
  const status = String(r?.status ?? "unknown").toLowerCase();
  const list: any[] = Array.isArray(r?.images) ? r.images : Array.isArray(r?.output?.images) ? r.output.images : r?.image ? [r.image] : [];
  const imageUrls = list.map((x) => x?.url).filter((u): u is string => typeof u === "string");
  return { status, imageUrl: imageUrls[0] ?? null, imageUrls, raw: r };
}

async function renew(sb: SupabaseClient, job: Job, progress: Record<string, any>) {
  const r = await sb.rpc("studio_renew", { p_job: job.id, p_token: job.lease_token, p_progress: { ...(job.progress ?? {}), ...progress } });
  if (r.error) throw r.error;
  if (r.data !== true) throw new RecastError("lease_lost");
  job.progress = { ...(job.progress ?? {}), ...progress };
}

/** A new request per attempt: Higgsfield answers a repeated idempotency key with the request it already has (a failed
 *  one would fail again). The first attempt keeps the job's own id, as before. */
export const attemptKey = (job: { id: string; attempts?: number | null }) => ((job.attempts ?? 1) > 1 ? `${job.id}:${job.attempts}` : job.id);
export async function runCharacterJob(sb: SupabaseClient, deps: CharacterDeps, job: Job): Promise<string> {
  const log = deps.log ?? (() => undefined), sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms))), now = deps.now ?? Date.now;
  const fail = async (code: string, retry: boolean, detail?: unknown) => {
    try { const r = await studioFail(sb, { p_job: job.id, p_token: job.lease_token, p_reason: code, p_retry: retry, p_detail: detail == null ? null : String((detail as any)?.message ?? detail).slice(0, 4000) }); if (r.error) throw r.error; }
    catch { return "failure_unconfirmed"; }
    return retry && job.attempts < 3 ? "requeued" : "failed";
  };
  try {
    let requestId: string | null = job.progress?.request_id ?? null;
    if (!requestId) {
      await renew(sb, job, { done: 0, total: 1, note: "Describing your character to the renderer" });
      const photoId = typeof job.options?.photo_asset_id === "string" ? job.options.photo_asset_id : null;
      let sub: { request_id: string };
      if (photoId) {
        const a = await sb.from("studio_assets").select("object_key,kind,status").eq("id", photoId).eq("user_id", job.user_id).maybeSingle();
        if (a.error) throw a.error;
        if (!a.data || a.data.status !== "ready" || a.data.kind !== "image") throw new RecastError("source_missing");
        const s = await sb.storage.from("studio-uploads").createSignedUrl(a.data.object_key, 7200);
        if (s.error || !s.data) throw s.error ?? new RecastError("source_missing");
        sub = await submitFromPhoto(deps, { prompt: characterPrompt(job.options), photoUrl: s.data.signedUrl, idempotencyKey: attemptKey(job) });
      } else sub = await submitCharacter(deps, { prompt: characterPrompt(job.options), idempotencyKey: attemptKey(job), count: Number(job.options?.count) === 4 ? 4 : 1 });
      requestId = sub.request_id;
      await renew(sb, job, { request_id: requestId, submitted_at: new Date(now()).toISOString(), note: "Drawing your character" });
      log(`[character] submitted ${JSON.stringify({ job: job.id, request: requestId })}`);
    }
    const started = Date.parse(job.progress?.submitted_at ?? "") || now();
    let result: { imageUrl: string | null; imageUrls: string[] } | null = null;
    for (;;) {
      if (now() - started > MAX_WAIT_MS) throw new RecastError("recast_timeout");
      let st: { status: string; imageUrl: string | null; imageUrls: string[]; raw: any };
      try { st = await pollCharacter(deps, requestId); }
      catch (e: any) { if (e instanceof RecastError && e.retry) { await renew(sb, job, { note: "Waiting for the renderer" }); await sleep(POLL_MS); continue; } throw e; }
      if (st.status === "completed") {
        result = st;
        // the cost ledger (audit Nov 24 2026: characters wrote no row): Higgsfield's billed figure when the status has
        // one, else the list price per image ($0.094, studio-pricing.ts); failed and moderated renders are not billed
        const billed = billedUsdOf(st.raw), images = Math.max(1, Math.min(st.imageUrls.length || 1, Number(job.options?.count) === 4 ? 4 : 1));
        recordCost({ job_id: job.id, user_id: job.user_id ?? null, tool: "character", provider: "higgsfield", product: job.options?.photo_asset_id ? PHOTO_ENDPOINT : SOUL_ENDPOINT, source: "character_render", units: { images },
          usd: billed ?? images * CHARACTER_IMAGE_COST_USD, basis: billed != null ? "metered" : "list", ref: `higgsfield:${requestId}` });
        break;
      }
      if (st.status === "failed" || st.status === "nsfw" || st.status === "canceled" || st.status === "cancelled") {
        // the renderer's own words, so a failure can be explained afterwards (Nov 25 2026: a character failed in 6 s
        // and the log said only "recast_failed"; the same prompt with another photo worked a minute later)
        log(`[character] ${st.status} ${JSON.stringify({ job: job.id, request: requestId, attempt: job.attempts ?? 1, detail: JSON.stringify(st.raw ?? null).slice(0, 300) })}`);
        const code = st.status === "nsfw" ? "recast_nsfw" : st.status === "failed" ? failureCode(st.raw) : "recast_canceled";
        // failed with no reason, or busy / timed out: sent again as a new request (failed renders are not billed), as
        // Swap and Recast do; the queue allows three attempts in all
        if (code === "recast_failed" && (job.attempts ?? 1) < 3 && (isTransientFailure(st.raw) || isGenericFailure(st.raw))) {
          await renew(sb, job, { request_id: null, submitted_at: null, note: "The renderer gave up once; trying again" });
          throw new RecastError(code, "renderer failed without a reason, sending it again", true);
        }
        throw new RecastError(code);
      }
      await renew(sb, job, { note: "Drawing your character" });
      await sleep(POLL_MS);
    }
    const want = Number(job.options?.count) === 4 ? 4 : 1;
    const urls = (result?.imageUrls ?? []).slice(0, want);
    if (!urls.length) throw new RecastError("recast_bad_output", "completed without an image url");
    const costs = studioCosts(deps.env ?? process.env, PLANS);
    const outputs: any[] = [];
    let screened: { verdict: "pass" | "fail"; reason: string } | null | undefined;
    const base = `Character: ${String(job.options?.prompt ?? "").trim().slice(0, 60) || "untitled"}`;
    for (const [i, url] of urls.entries()) {
      const dl = await (deps.fetch ?? fetch)(url, { signal: AbortSignal.timeout(120_000) });
      if (!dl.ok) throw new RecastError("recast_bad_output", `download ${dl.status}`, true);
      let bytes: Buffer = Buffer.from(await dl.arrayBuffer());
      if (!bytes.length || bytes.length > IMAGE_LIMIT) throw new RecastError("output_too_large");
      // Soul returns PNG; the storage buckets accept JPEG, so the portrait is re-encoded (quality 92) before it is stored.
      const ct = String(dl.headers.get("content-type") ?? "");
      if (/png|webp/.test(ct) || bytes[0] === 0x89) bytes = await (deps.toJpeg ?? toJpeg)(bytes);
      const ext = "jpg";
      // Each character joins the library as a ready image asset, so every tool can pick it like an uploaded photo.
      const assetId = randomUUID(), key = `${job.user_id}/${assetId}.${ext}`;
      const name = urls.length > 1 ? `${base} (${i + 1})` : base;
      const up = await sb.storage.from("studio-uploads").upload(key, bytes, { contentType: "image/jpeg", upsert: false });
      if (up.error) throw up.error;
      const ins = await sb.from("studio_assets").insert({ id: assetId, user_id: job.user_id, kind: "image", name, object_key: key, bytes: bytes.length, status: "ready", probe: { character: true, mode: job.options?.mode ?? "human", prompt: String(job.options?.prompt ?? "").slice(0, 200) } });
      if (ins.error) throw ins.error;
      // Routing V2 (E3, studio-likeness.ts): a character drawn from words only, its prompt screened for a real, identifiable
      // person, may use the cheaper swap renderer; one drawn from a person's photo never gets this record. Best effort: no
      // record means the picture is simply looked at when it is first used. Never fails the character.
      if (typeof job.options?.photo_asset_id !== "string") {
        screened ??= await screenCharacterPrompt(deps as any, String(job.options?.prompt ?? ""), job.user_id).catch(() => null);
        if (screened) await keepVerdict(sb, { asset_id: assetId, user_id: job.user_id, sig: fileSig({ object_key: key, sha256: null, bytes: bytes.length }), check_version: PROMPT_SCREEN_VERSION, kind: screened.verdict === "pass" ? "text_made_pass" : "text_made_fail", reason: screened.reason });
      }
      // A copy in studio-outputs is what the job panel shows and signs, like every other tool's output.
      const outKey = `${job.user_id}/${job.id}/${job.lease_token}/${i + 1}.${ext}`;
      const out = await sb.storage.from("studio-outputs").upload(outKey, bytes, { contentType: "image/jpeg", upsert: false });
      if (out.error) log(`[character] output copy failed ${JSON.stringify({ job: job.id, error: out.error.message })}`);
      outputs.push({ index: i + 1, key: out.error ? key : outKey, poster_key: out.error ? undefined : outKey, kind: "image", asset_id: assetId, bytes: bytes.length, request_id: requestId, tool: "character" });
    }
    const assetId = outputs[0].asset_id;
    const charged = Math.min(job.credits_reserved, outputs.length * costs.character_image);
    try {
      const done = await sb.rpc("studio_complete", { p_job: job.id, p_token: job.lease_token, p_outputs: outputs, p_credits_charged: charged });
      if (done.error) throw done.error;
    } catch { return "completion_unconfirmed"; }
    log(`[character] done ${JSON.stringify({ job: job.id, asset: assetId, charged })}`);
    return "done";
  } catch (e: any) {
    if (e instanceof RecastError && e.code === "lease_lost") return "lease_lost";
    const code = e instanceof RecastError ? e.code : "worker_error";
    const retry = e instanceof RecastError ? e.retry : true;
    log(`[character] ${code} ${JSON.stringify({ job: job.id, detail: String(e?.message ?? e).slice(0, 200) })}`);
    return fail(code, retry, e);
  }
}

export function startCharacterLoop(sbFn: () => SupabaseClient, deps: CharacterDeps = {}, intervalMs = 15_000, maxParallel = 2): NodeJS.Timeout | null {
  const env = deps.env ?? process.env;
  if (!env.HIGGSFIELD_API_KEY || env.STUDIO_CHARACTER_ENABLED === "false") return null;
  const log = deps.log ?? ((l: string) => console.log(l));
  const worker = `character-${randomUUID()}`;
  let running = 0;
  const tick = async () => {
    if (running >= maxParallel) return;
    try {
      const sb = sbFn();
      const r = await claimJob(sb, "character", worker);
      if (r.error) throw r.error;
      const job = r.data as Job | null;
      if (!job || !job.id) return;
      running++;
      withCostRun({ job_id: job.id, user_id: (job as any).user_id ?? null, tool: String((job as any).tool ?? "character") }, () => runCharacterJob(sb, { ...deps, log }, job)).then((s) => log(`[character] ${s} ${job.id}`)).catch((e) => log(`[character] crashed ${job.id} ${e?.message ?? e}`)).finally(() => { running--; });
    } catch (e: any) { log(`[character] claim failed ${String(e?.message ?? e).slice(0, 200)}`); }
  };
  const t = setInterval(tick, intervalMs);
  setTimeout(tick, 11_000);
  return t;
}
