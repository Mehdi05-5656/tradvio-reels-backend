// Editing Studios: Generate, a paid AI edit of one piece of the timeline (docs/editing-studios/BAKEOFF.md picks the
// engines; studios-gen.ts prices them). The piece's range is cut from its file at its own frame rate (Kling refuses
// 16 fps), stored privately and signed, and sent as an ordinary instrument job: the instrument runner already holds
// the credits, submits, polls, stores the result, writes the cost row and refunds a failure. The take is recorded on
// the item as a version; its progress is synced into the project on read, without touching the save revision (takes
// are server-owned; composition.ts mergeTakes brings them into whatever the person is editing).
import type { SupabaseClient } from "@supabase/supabase-js";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ffmpeg, probeLocal } from "./studio-clips.js";
import { mainTrack, takeMedia, type CompositionDoc, type GenOp, type GenVersion, type Item, type Track, type VideoItem } from "./composition.js";
import { ENGINES, genBody, genPrompt, quoteGen, sendFps, GenError, type Res, type Speed } from "./studios-gen.js";
import type { PlanLike } from "./studio-pricing.js";

export const MAX_RUNNING_TAKES = 3;
const GEN_OPS = new Set<GenOp>(["brush", "swap", "location", "relight", "remove", "restyle"]);

export type GenRequest = { item: string; op: string; ask: string; speed?: string; res?: string };
export type GenDeps = { env?: Record<string, string | undefined>; log?: (l: string) => void; run?: (args: string[]) => Promise<unknown> };

/** Check a Generate request against the doc: a known op, a real ask, a piece of the main track, not too many running. */
export function checkGen(comp: CompositionDoc, req: GenRequest): { item: VideoItem; op: GenOp; ask: string; speed: Speed; res: Res } {
  const op = String(req.op) as GenOp;
  if (!GEN_OPS.has(op)) throw new GenError("op_unavailable", "This edit is not available yet");
  const ask = String(req.ask ?? "").trim().replace(/\s+/g, " ").slice(0, 500);
  if (ask.length < 3) throw new GenError("ask_missing", "Say what should change");
  const item = (mainTrack(comp)?.items ?? []).find((i) => i.id === req.item);
  if (!item) throw new GenError("item_missing", "Pick a piece of the video first");
  const running = (mainTrack(comp)?.items ?? []).flatMap((i) => i.gen?.versions ?? []).filter((v) => v.state === "queued" || v.state === "running").length;
  if (running >= MAX_RUNNING_TAKES) throw new GenError("too_many_takes", `Wait for one of your ${MAX_RUNNING_TAKES} AI edits to finish first`);
  return { item, op, ask, speed: req.speed === "fast" ? "fast" : "standard", res: req.res === "1080p" ? "1080p" : "720p" };
}

/** Add a version to one item (server-owned: the save revision is not touched). */
export function withVersion(comp: CompositionDoc, itemId: string, v: GenVersion, media?: { id: string; m: CompositionDoc["media"][string] }): CompositionDoc {
  const tracks = comp.tracks.map((tr) => tr.kind !== "video" ? tr : ({ ...tr, items: tr.items.map((it) => it.id !== itemId ? it : { ...it, gen: { versions: (it.gen?.versions ?? []).some((x) => x.id === v.id) ? it.gen!.versions.map((x) => (x.id === v.id ? v : x)) : [...(it.gen?.versions ?? []), v], take: it.gen?.take ?? null } }) } as Track));
  return { ...comp, tracks, media: media ? { ...comp.media, [media.id]: media.m } : comp.media };
}
const nextVersionId = (comp: CompositionDoc) => {
  const used = new Set((mainTrack(comp)?.items ?? []).flatMap((i) => (i.gen?.versions ?? []).map((v) => v.id)));
  let n = 1; while (used.has(`g${n}`)) n++; return `g${n}`;
};

/** Where an item's file is: a clip project's recording is the project's kept source. */
export function fileOf(p: { user_id: string; source_key: string | null; doc: any }, comp: CompositionDoc, mediaId: string): { bucket: string; key: string } {
  const m = comp.media[mediaId];
  if (mediaId === "m1" && p.source_key) return { bucket: p.doc?.source?.bucket === "studio-uploads" ? "studio-uploads" : "studio-outputs", key: p.source_key };
  if (!m?.key) throw new GenError("source_missing", "The file for this piece is gone");
  if (!m.key.startsWith(`${p.user_id}/`)) throw new GenError("source_missing", "The file for this piece is not yours");
  return { bucket: m.bucket === "studio-uploads" ? "studio-uploads" : "studio-outputs", key: m.key };
}

/** Start a paid AI edit: cut the range, start an instrument job holding the credits, record the version. */
export async function startGen(sb: SupabaseClient, p: any, comp: CompositionDoc, raw: GenRequest, plans: PlanLike[], deps: GenDeps = {}): Promise<{ comp: CompositionDoc; version: GenVersion }> {
  const { item, op, ask, speed, res } = checkGen(comp, raw);
  const seconds = item.out - item.in;
  const q = quoteGen(op, seconds, plans, { res, speed });
  const engine = ENGINES[q.engine];
  if (engine.provider !== "higgsfield") throw new GenError("op_unavailable", "This edit is not available yet");
  const run = deps.run ?? ((args: string[]) => ffmpeg(args, { timeoutMs: 3 * 60_000 }));
  const vid = nextVersionId(comp);
  let dir: string | null = null, url: string;
  try {
    const f = fileOf(p, comp, item.media);
    const dl = await sb.storage.from(f.bucket).download(f.key);
    if (dl.error || !dl.data) throw new GenError("source_missing", "The file for this piece could not be read");
    dir = await mkdtemp(join(tmpdir(), "studios-gen-"));
    const src = join(dir, "src.mp4"), cut = join(dir, "range.mp4");
    await writeFile(src, Buffer.from(await dl.data.arrayBuffer()));
    const info = await probeLocal(src);
    // the range at its own rate (24-30 fps), the sound kept, at most 1280 on the long side
    const scale = Math.max(info.w, info.h) > 1280 ? (info.w >= info.h ? ",scale=1280:-2" : ",scale=-2:1280") : "";
    await run(["-v", "error", "-nostdin", "-y", "-ss", item.in.toFixed(3), "-i", src, "-t", seconds.toFixed(3), "-vf", `fps=${sendFps(info.fps)}${scale},format=yuv420p`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", cut]);
    const key = `${p.user_id}/studios/${p.id}/range-${vid}-${Date.now()}.mp4`;
    const up = await sb.storage.from("studio-outputs").upload(key, await readFile(cut), { contentType: "video/mp4", upsert: true });
    if (up.error) throw up.error;
    const signed = await sb.storage.from("studio-outputs").createSignedUrl(key, 8 * 3600);
    if (signed.error || !signed.data?.signedUrl) throw new GenError("source_missing", "The piece could not be prepared");
    url = signed.data.signedUrl;
  } finally { if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined); }

  const prompt = genPrompt(op, ask, true);
  const options = { endpoint: engine.endpoint, params: genBody(q.engine, url, prompt, q), inputs: {}, usd: q.usd, cost_usd: q.usd, priced_by: "table", units: q.seconds, output: "video",
    studios: { project_id: p.id, item: item.id, version: vid, op } };
  const r = await sb.rpc("studio_create_job", { p_user: p.user_id, p_tool: "instrument", p_asset: null, p_options: options, p_credits: q.credits });
  if (r.error) {
    const m = String(r.error.message ?? "");
    if (/insufficient|credits/i.test(m)) throw Object.assign(new GenError("not_enough_credits", "Not enough credits for this edit"), { status: 402 });
    if (/too_many_jobs/.test(m)) throw Object.assign(new GenError("too_many_jobs", "Your plan's runs are all busy; this can start when one finishes"), { status: 429 });
    if (/subscription_required/.test(m)) throw Object.assign(new GenError("subscription_required", "AI edits come with a plan"), { status: 402 });
    throw r.error;
  }
  const jobId = String((r.data as any)?.id ?? "");
  if (!jobId) throw new GenError("job_failed", "The edit could not be started");
  const version: GenVersion = { id: vid, op, params: { ask, speed, res }, range: { in: item.in, out: item.out }, quality: "final", job_id: jobId, key: null, state: "queued", credits: q.credits };
  (deps.log ?? (() => undefined))(`[studios] generate ${JSON.stringify({ project: p.id, item: item.id, version: vid, op, engine: q.engine, seconds: q.seconds, credits: q.credits, job: jobId })}`);
  return { comp: withVersion(comp, item.id, version), version };
}

/** Bring running takes up to date from their jobs. Returns the new doc, or null when nothing changed. A finished take
 *  becomes a media entry (take_<id>) and, when the item has no take picked yet, the picked one. */
export function applyJobs(comp: CompositionDoc, jobs: Array<{ id: string; status: string; outputs: any; error?: string | null }>): CompositionDoc | null {
  const byId = new Map(jobs.map((j) => [j.id, j]));
  let next = comp, changed = false;
  for (const it of mainTrack(comp)?.items ?? []) for (const v of it.gen?.versions ?? []) {
    if (v.state === "done" || v.state === "failed" || !v.job_id) continue;
    const j = byId.get(v.job_id); if (!j) continue;
    if (j.status === "running" && v.state === "queued") { next = withVersion(next, it.id, { ...v, state: "running" }); changed = true; continue; }
    if (j.status === "failed" || j.status === "canceled" || j.status === "cancelled") { next = withVersion(next, it.id, { ...v, state: "failed" }); changed = true; continue; }
    if (j.status !== "done") continue;
    const out = (Array.isArray(j.outputs) ? j.outputs : []).find((o: any) => o?.kind === "video" && o.key);
    if (!out) { next = withVersion(next, it.id, { ...v, state: "failed" }); changed = true; continue; }
    const src = comp.media[it.media];
    next = withVersion(next, it.id, { ...v, state: "done", key: out.key }, { id: takeMedia(v.id), m: { key: out.key, bucket: "studio-outputs", seconds: Number(out.duration) || v.range.out - v.range.in, width: src?.width ?? 0, height: src?.height ?? 0, fps: 24, has_audio: false } });
    // the first finished take on a piece is shown at once; the person can switch back or to another take
    const cur = (mainTrack(next)?.items ?? []).find((x) => x.id === it.id);
    if (cur && !cur.gen?.take) next = { ...next, tracks: next.tracks.map((tr) => tr.kind !== "video" ? tr : ({ ...tr, items: tr.items.map((x) => x.id === it.id ? { ...x, gen: { ...x.gen!, take: v.id } } : x) } as Track)) };
    changed = true;
  }
  return changed ? next : null;
}

/** The job ids of takes still waiting. */
export const waitingJobs = (comp: CompositionDoc) => (mainTrack(comp)?.items ?? []).flatMap((i: Item) => (i.type === "video" ? i.gen?.versions ?? [] : [])).filter((v) => (v.state === "queued" || v.state === "running") && v.job_id).map((v) => v.job_id!);
