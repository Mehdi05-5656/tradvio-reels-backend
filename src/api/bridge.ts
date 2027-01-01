// How a live Clone8 API job gets done (docs/api/PLAN.md 8.2): it is handed to the Studio's own workers.
//
//   waiting  ->  prepare (fetch the file into the workspace owner's library, build the tool's own options)
//            ->  hand off (a row in studio_jobs with ZERO credits, hidden from the app's job list and notices)
//            ->  the Studio's Captions / Clips worker runs it exactly as it runs anyone's job
//            ->  collect (what was made) and settle in dollars: charged for what was made, never above the quote
//
// The workers are not changed and the credit ledger is not touched. This loop only starts jobs and reads results.
// Files and results live in the workspace owner's Studio library, in a folder named "API".
//
// Before this opens to customers (STATUS.md lists these): an owner without a Studio plan is held to the library's
// no-plan limits (20 files), and the tools' own per-plan choices apply to the workspace owner.
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { endpointById, quoteUnits } from "./pricing.js";
import { publicJob } from "./jobs.js";

type Env = Record<string, string | undefined>;
const enabled = (env: Env) => env.STUDIO_API_ENABLED === "true";

/** Stops a job for a reason the caller should read. "refused" is for content; "failed" for everything else. Never charged. */
export class BridgeStop extends Error { constructor(public status: "failed" | "refused", public code: string, message: string) { super(message); } }

/** A file of a result: a library file (file_id), or one kept with the job (_bucket and _key, never shown). */
export type FileRef = { file_id?: string; _bucket?: string; _key?: string; _poster_key?: string; kind: "video" | "image"; name?: string | null; seconds?: number | null; title?: string | null; score?: number | null };
export type Prepared = { tool: string; asset_id: string | null; options: Record<string, unknown>; after?: (studioJobId: string) => Promise<void> };
export type Ctx = { sb: SupabaseClient; deps: BridgeDeps; job: any; owner: string };
export type Adapter = {
  /** The Studio job this API job becomes. Throw BridgeStop to end it without charge; anything else is tried again. */
  prepare: (c: Ctx) => Promise<Prepared>;
  /** What the finished Studio job made, and how much of each priced unit that is. */
  collect: (c: Ctx & { studio: any }) => Promise<{ files: FileRef[]; units: Record<string, number>; /** the charge, when it is not the price list's (a product video is priced by the Studio's quote) */ charge_micros?: number }>;
};
export type BridgeDeps = {
  env?: Env; now?: () => number; log?: (line: string) => void; worker?: string; adapters?: Record<string, Adapter>;
  /** Start jobs without waiting for their preparation (the server's loop does; tests wait). */
  background?: boolean;
  /** A direct https link fetched into the owner's library (default: the library's own importer, with its safety checks). */
  importFile?: (sb: SupabaseClient, owner: string, url: string, collectionId: string) => Promise<{ asset_id: string }>;
  /** The Clips tool's own check and options for a library video (default: studio-clips.ts quoteClips). */
  quoteClips?: (owner: string, asset: any, options: Record<string, unknown>) => Promise<{ options: Record<string, any> }>;
  /** A time-limited link to a stored file (default: Supabase storage). */
  signedUrl?: (sb: SupabaseClient, bucket: string, key: string, seconds: number) => Promise<string | null>;
};
const LINK_SECONDS = 24 * 3600, RELEASES_PER_TICK = 5, CAPTIONS_MAX_SECONDS = 900, CLIPS_MIN_SECONDS = 120, CLIPS_MAX_SECONDS = 3 * 3600;

async function rpc<T = any>(sb: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<T> {
  const r = await sb.rpc(fn, args);
  if (r.error) throw new Error(String(r.error.message ?? r.error));
  return r.data as T;
}

// ---------------------------------------------------------------------------------------------------
// The file a job works on
// ---------------------------------------------------------------------------------------------------

/** The owner's "API" folder in the library, made on first use. */
async function apiFolder(sb: SupabaseClient, owner: string): Promise<string> {
  const have = await sb.from("studio_collections").select("id").eq("user_id", owner).eq("kind", "folder").eq("name", "API").order("created_at", { ascending: true }).limit(1);
  if (have.error) throw have.error;
  if (have.data?.length) return (have.data[0] as any).id;
  const made = await sb.from("studio_collections").insert({ user_id: owner, name: "API", kind: "folder", status: "ready", source: { platform: "api" } }).select("id").single();
  if (made.error) throw made.error;
  return made.data.id;
}

// reasons the importer gives that will not get better on a second try
const FINAL_IMPORT = /^(link_unsafe|link_fetch_failed|link_no_media|link_not_video|link_too_large|unsupported_link|storage_full|too_many_files)$/;
/** The library video a job is about: the file it names, or its link fetched in (once: the file's id is kept on the job). */
export async function sourceVideo(c: Ctx): Promise<any> {
  const { sb, deps, job, owner } = c, input = job.request ?? {};
  let id: string | null = typeof input.file_id === "string" ? input.file_id : typeof input._file_id === "string" ? input._file_id : null;
  if (!id) {
    const env = deps.env ?? process.env, log = deps.log ?? ((l: string) => console.log(l));
    const importFile = deps.importFile ?? (async (s: SupabaseClient, o: string, url: string, col: string) => (await import("../studio-library.js")).importFile(s, { env, log }, o, url, col));
    try { id = (await importFile(sb, owner, String(input.source_url), await apiFolder(sb, owner))).asset_id; }
    catch (e: any) {
      const code = String(e?.code ?? "");
      if (FINAL_IMPORT.test(code) || (e?.retry === false && code)) throw new BridgeStop("failed", code === "storage_full" || code === "too_many_files" ? "storage_full" : "source_unreadable", code === "storage_full" || code === "too_many_files" ? "This workspace's file storage is full. Delete some files and try again." : "The file at source_url could not be fetched as a video. It must be a direct https link to an MP4 or MOV file.");
      throw e;
    }
    const kept = await sb.from("api_jobs").update({ request: { ...input, _file_id: id } }).eq("id", job.id);
    if (kept.error) throw kept.error;
    job.request = { ...input, _file_id: id };
  }
  const a = await sb.from("studio_assets").select("id,user_id,kind,name,status,probe,collection_id,bytes").eq("id", id).eq("user_id", owner).maybeSingle();
  if (a.error) throw a.error;
  if (!a.data || a.data.status !== "ready" || a.data.kind !== "video") throw new BridgeStop("failed", "file_not_found", "That file is not a ready video in this workspace.");
  const real = Number(a.data.probe?.duration);
  if (!(real > 0)) throw new BridgeStop("failed", "file_unreadable", "The video's length could not be read.");
  const declared = Number(input.duration_seconds);
  // the hold was sized from the declared length: a clearly longer file would be under-priced, so it is stopped instead
  if (real > declared * 1.05 + 1) throw new BridgeStop("failed", "longer_than_declared", `The video is ${Math.round(real)} seconds long, but duration_seconds said ${Math.round(declared)}. Send it again with its real length.`);
  return a.data;
}
const tenths = (seconds: number) => Math.max(1, Math.ceil(seconds / 6) / 10);   // minutes to a tenth, one minute at least (as the quote counts)

// ---------------------------------------------------------------------------------------------------
// The endpoints that take live jobs
// ---------------------------------------------------------------------------------------------------

const captions: Adapter = {
  async prepare(c) {
    const a = await sourceVideo(c), seconds = Number(a.probe.duration);
    if (seconds > CAPTIONS_MAX_SECONDS) throw new BridgeStop("failed", "too_long", `Captions takes videos up to ${CAPTIONS_MAX_SECONDS / 60} minutes.`);
    const style = c.job.request?.style;
    return { tool: "captions", asset_id: null, options: { items: [{ asset_id: a.id, name: String(a.name ?? ""), seconds: Math.round(seconds * 10) / 10, credits: 0, collection_id: a.collection_id ?? null, words: null }], ...(style ? { style_id: style } : {}), seconds: Math.round(seconds) } };
  },
  async collect({ sb, owner, studio }) {
    const made: Array<{ asset_id: string }> = Array.isArray(studio.progress?.made) ? studio.progress.made : [];
    const ids = made.map((m) => String(m.asset_id)).filter((x) => /^[a-f0-9-]{36}$/.test(x));
    if (!ids.length) return { files: [], units: {} };
    const r = await sb.from("studio_assets").select("id,name,probe,status").eq("user_id", owner).in("id", ids);
    if (r.error) throw r.error;
    const files = ((r.data ?? []) as any[]).filter((x) => x.status === "ready").map((x) => ({ file_id: x.id, kind: "video" as const, name: x.name ?? null, seconds: Number(x.probe?.duration) || null }));
    return { files, units: { minute: tenths(files.reduce((s, f) => s + (f.seconds ?? 0), 0)) } };
  },
};

const clips: Adapter = {
  async prepare(c) {
    const { sb, deps, job, owner } = c, input = job.request ?? {};
    const a = await sourceVideo(c), seconds = Number(a.probe.duration);
    if (seconds < CLIPS_MIN_SECONDS) throw new BridgeStop("failed", "too_short", "Clips takes videos of 2 minutes or more.");
    if (seconds > CLIPS_MAX_SECONDS) throw new BridgeStop("failed", "too_long", "Clips takes videos up to 3 hours.");
    const env = deps.env ?? process.env, log = deps.log ?? ((l: string) => console.log(l));
    const quote = deps.quoteClips ?? (async (o: string, asset: any, options: Record<string, unknown>) => {
      const [m, s] = await Promise.all([import("../studio-clips.js"), import("../studio.js")]);
      return m.quoteClips({ env, log, userId: o }, s.PLANS, asset, options);
    });
    let q: { options: Record<string, any> };
    try { q = await quote(owner, a, { length: input.length, format: input.format, count: input.count, quality: String(input.quality ?? 720), captions: input.captions === true ? {} : null }); }
    catch (e: any) { if (e?.code && e?.retry !== true) throw new BridgeStop("failed", String(e.code).slice(0, 60), "This video cannot be clipped as sent."); throw e; }
    const col = await sb.from("studio_collections").insert({ user_id: owner, name: String(q.options?.source?.title ?? a.name ?? "Clips").replace(/\.[a-z0-9]{2,4}$/i, "").slice(0, 100) || "Clips", kind: "clips", status: "processing", source: { ...(q.options?.source ?? {}), format: q.options?.format, length: q.options?.length, api_job_id: job.id } }).select("id").single();
    if (col.error) throw col.error;
    return {
      tool: "clips", asset_id: a.id, options: { ...q.options, collection_id: col.data.id },
      after: async (studioJobId) => { await sb.from("studio_collections").update({ job_id: studioJobId, updated_at: new Date().toISOString() }).eq("id", col.data.id); },
    };
  },
  async collect({ sb, owner, studio }) {
    const cid = studio.options?.collection_id;
    const minutes = Math.ceil((Number(studio.options?.seconds) || 0) / 60);
    if (typeof cid !== "string") return { files: [], units: { source_minute: minutes, clip: 0 } };
    const r = await sb.from("studio_assets").select("id,name,probe,status,kind").eq("user_id", owner).eq("collection_id", cid).eq("status", "ready").eq("kind", "video").order("created_at", { ascending: true });
    if (r.error) throw r.error;
    const files = ((r.data ?? []) as any[]).map((x) => ({ file_id: x.id, kind: "video" as const, name: x.name ?? null, seconds: Number(x.probe?.duration) || null, title: x.probe?.title ?? null, score: Number.isFinite(Number(x.probe?.score)) ? Number(x.probe.score) : null }));
    return { files, units: { source_minute: minutes, clip: files.length } };
  },
};
export const ADAPTERS: Record<string, Adapter> = { captions, clips };
/** Endpoints defined elsewhere add themselves here when the API is registered (src/api/products.ts). */
export function registerAdapter(endpoint: string, adapter: Adapter): void { ADAPTERS[endpoint] = adapter; }

// ---------------------------------------------------------------------------------------------------
// The loop
// ---------------------------------------------------------------------------------------------------

// what a caller is told when the Studio's worker gives up, by the worker's own reason
const FAILURES: Record<string, string> = {
  captions_no_speech: "Nobody speaks in this video, so there is nothing to caption.",
  captions_failed: "The video could not be captioned.",
  clip_source_too_short: "That video is too short to clip.",
  clips_none: "No moment in this video was strong enough to clip.",
  worker_lost: "The job was interrupted three times and was stopped.",
};
const settle = (sb: SupabaseClient, job: string, status: string, o: { charged?: number; result?: unknown; units?: unknown; code?: string | null; message?: string | null } = {}) =>
  rpc<any>(sb, "api_settle_job", { p_job: job, p_status: status, p_charged_micros: o.charged ?? 0, p_result: o.result ?? null, p_units: o.units ?? null, p_error_code: o.code ?? null, p_error_message: o.message ?? null });

/** Start one job that api_release_next handed us. */
async function startOne(sb: SupabaseClient, deps: BridgeDeps, job: any): Promise<"handed" | "stopped" | "later"> {
  const log = deps.log ?? ((l: string) => console.log(l)), now = deps.now ?? Date.now;
  const adapter = (deps.adapters ?? ADAPTERS)[job.endpoint];
  if (!adapter) { await settle(sb, job.id, "failed", { code: "endpoint_unavailable", message: "This endpoint cannot run jobs right now. Nothing was charged." }); return "stopped"; }
  try {
    const ws = await sb.from("api_workspaces").select("owner_user_id,status").eq("id", job.workspace_id).single();
    if (ws.error) throw ws.error;
    if (ws.data.status !== "active") throw new BridgeStop("failed", "workspace_suspended", "This workspace is suspended.");
    const p = await adapter.prepare({ sb, deps, job, owner: ws.data.owner_user_id });
    const handed = await rpc<any>(sb, "api_hand_off", { p_job: job.id, p_tool: p.tool, p_asset: p.asset_id, p_options: p.options });
    if (p.after) await p.after(handed.studio_job_id).catch((e) => log(`[api] after hand-off ${job.id}: ${String(e?.message ?? e).slice(0, 200)}`));
    log(`[api] handed ${JSON.stringify({ job: job.id, endpoint: job.endpoint, studio_job: handed.studio_job_id })}`);
    return "handed";
  } catch (e: any) {
    if (e instanceof BridgeStop) { await settle(sb, job.id, e.status, { code: e.code, message: `${e.message} Nothing was charged.` }); log(`[api] stopped ${job.id} ${e.code}`); return "stopped"; }
    // anything else is tried again in a minute (three times in all, then api_release_next fails it)
    log(`[api] prepare ${job.id} attempt ${job.attempts}: ${String(e?.message ?? e).slice(0, 300)}`);
    await sb.from("api_jobs").update({ lease_until: new Date(now() + 60_000).toISOString() }).eq("id", job.id).eq("status", "running").then(() => undefined, () => undefined);
    return "later";
  }
}

/** Settle one handed-over job if its Studio job has ended. */
async function finishOne(sb: SupabaseClient, deps: BridgeDeps, job: any, studio: any | null): Promise<boolean> {
  const log = deps.log ?? ((l: string) => console.log(l)), now = deps.now ?? Date.now;
  if (!studio) { await settle(sb, job.id, "failed", { code: "job_lost", message: "The job was lost on our side. Nothing was charged." }); return true; }
  if (studio.status === "failed" || studio.status === "canceled") {
    const code = /^[a-z0-9_]{1,60}$/.test(String(studio.error_code ?? "")) ? String(studio.error_code) : "job_failed";
    const refused = /nsfw|refused/.test(code);
    await settle(sb, job.id, refused ? "refused" : "failed", { code, message: `${refused ? "The content was refused by a safety check." : FAILURES[code] ?? "The job failed on our side."} Nothing was charged.` });
    return true;
  }
  if (studio.status !== "done") return false;
  const endpoint = endpointById(job.endpoint), adapter = (deps.adapters ?? ADAPTERS)[job.endpoint];
  try {
    if (!endpoint || !adapter) throw new Error("no adapter");
    const ws = await sb.from("api_workspaces").select("owner_user_id").eq("id", job.workspace_id).single();
    if (ws.error) throw ws.error;
    const made = await adapter.collect({ sb, deps, job, owner: ws.data.owner_user_id, studio });
    if (!made.files.length) { await settle(sb, job.id, "failed", { code: "nothing_made", message: "The job finished without a result. Nothing was charged." }); return true; }
    const charged = made.charge_micros ?? quoteUnits(endpoint, made.units).amount_micros;   // api_settle_job caps it at the hold
    const done = await settle(sb, job.id, "done", { charged, result: { files: made.files }, units: made.units });
    log(`[api] done ${JSON.stringify({ job: job.id, endpoint: job.endpoint, files: made.files.length, charged_micros: done.charged_micros })}`);
    return true;
  } catch (e: any) {
    log(`[api] collect ${job.id}: ${String(e?.message ?? e).slice(0, 300)}`);
    // a result that still cannot be read an hour after the work ended is given up on, at no charge
    if (studio.finished_at && now() - Date.parse(studio.finished_at) > 3600_000) { await settle(sb, job.id, "failed", { code: "result_unavailable", message: "The result could not be read. Nothing was charged." }); return true; }
    return false;
  }
}

const preparing = new Set<string>(), PREPARING_AT_ONCE = 4;
/** One pass: settle what has ended, then start what may start. */
export async function bridgeTick(sb: SupabaseClient, deps: BridgeDeps = {}): Promise<{ handed: number; stopped: number; settled: number }> {
  const worker = deps.worker ?? "api-bridge", out = { handed: 0, stopped: 0, settled: 0 };
  const running = await sb.from("api_jobs").select("*").eq("mode", "live").eq("status", "running").not("studio_job_id", "is", null).order("created_at", { ascending: true }).limit(200);
  if (running.error) throw running.error;
  const jobs = (running.data ?? []) as any[];
  if (jobs.length) {
    const st = await sb.from("studio_jobs").select("id,status,options,progress,outputs,error_code,finished_at").in("id", jobs.map((j) => j.studio_job_id));
    if (st.error) throw st.error;
    const by = new Map(((st.data ?? []) as any[]).map((x) => [x.id, x]));
    for (const j of jobs) if (await finishOne(sb, deps, j, by.get(j.studio_job_id) ?? null)) out.settled++;
  }
  // starting comes second, so a place freed by a job that just ended is taken in the same pass
  for (let i = 0; i < RELEASES_PER_TICK; i++) {
    if (deps.background && preparing.size >= PREPARING_AT_ONCE) break;
    const job = await rpc<any>(sb, "api_release_next", { p_worker: worker });
    if (!job || !job.id) break;
    if (deps.background) {
      // a preparation can take minutes (a product read, a script written): it must not hold up settling the others
      preparing.add(job.id);
      void startOne(sb, deps, job).catch(() => undefined).finally(() => preparing.delete(job.id));
      out.handed++;
      continue;
    }
    const r = await startOne(sb, deps, job);
    if (r === "handed") out.handed++; else if (r === "stopped") out.stopped++;
  }
  return out;
}

/** The loop. Off unless the API is switched on. */
export function startApiBridgeLoop(sbFn: () => SupabaseClient, deps: BridgeDeps = {}, tickMs = 5000): (() => void) | null {
  const env = deps.env ?? process.env;
  if (!enabled(env)) return null;
  const log = deps.log ?? ((l: string) => console.log(l)), worker = `api-bridge-${randomUUID()}`;
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    bridgeTick(sbFn(), { ...deps, worker, background: true }).catch((e) => log(`[api] bridge: ${String(e?.message ?? e).slice(0, 200)}`)).finally(() => { busy = false; });
  }, tickMs);
  timer.unref?.();
  log("[api] bridge loop on");
  return () => clearInterval(timer);
}

// ---------------------------------------------------------------------------------------------------
// Showing a finished job: its files with fresh links
// ---------------------------------------------------------------------------------------------------

/** A job in the public shape; a finished live job's files carry download links that last 24 hours. */
export async function presentJob(sb: SupabaseClient, job: any, deps: Pick<BridgeDeps, "signedUrl" | "now"> = {}): Promise<Record<string, unknown>> {
  const shown = publicJob(job);
  const files: FileRef[] = job.status === "done" && job.mode === "live" && Array.isArray(job.result?.files) ? job.result.files : [];
  const ids = files.map((f) => f.file_id).filter((x): x is string => typeof x === "string");
  if (!files.length) return shown;
  const sign = deps.signedUrl ?? (async (s: SupabaseClient, bucket: string, key: string, seconds: number) => { const r = await s.storage.from(bucket).createSignedUrl(key, seconds); return r.error ? null : r.data?.signedUrl ?? null; });
  const a = ids.length ? await sb.from("studio_assets").select("id,object_key,status").in("id", ids) : { data: [], error: null };
  if (a.error) throw a.error;
  const keys = new Map(((a.data ?? []) as any[]).filter((x) => x.status === "ready").map((x) => [x.id, x.object_key]));
  const expires = new Date((deps.now ?? Date.now)() + LINK_SECONDS * 1000).toISOString();
  const out = await Promise.all(files.map(async (f) => {
    // a library file is found by its id; a file kept with the job by where it was stored (never shown)
    const { _bucket, _key, _poster_key, ...seen } = f;
    const bucket = _key ? _bucket ?? "studio-outputs" : "studio-uploads", key = _key ?? (f.file_id ? keys.get(f.file_id) : undefined);
    const url = key ? await sign(sb, bucket, key, LINK_SECONDS).catch(() => null) : null;
    const poster = _poster_key ? await sign(sb, bucket, _poster_key, LINK_SECONDS).catch(() => null) : null;
    return { ...seen, url, ...(poster ? { poster_url: poster } : {}), url_expires_at: url ? expires : null, ...(url ? {} : { gone: true }) };
  }));
  return { ...shown, output: { files: out } };
}
