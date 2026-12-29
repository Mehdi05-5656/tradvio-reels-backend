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
import { applyAll, belowKey, belowParts, duration, layersBelow, mainTrack, takeMedia, type CompositionDoc, type EditLayer, type GenOp, type GenVersion, type Item, type Track, type VideoItem } from "./composition.js";
import { compositionArgs, type MediaFacts } from "./studios-render.js";
import { hasAudio } from "./studios-export.js";
import { contentBox, cropTo, type ContentBox } from "./studios-frame.js";
import { ENGINES, genBody, klingO3Send, genPrompt, quoteGen, seedanceSend, sendFps, GenError, type Res, type Speed } from "./studios-gen.js";
import type { PlanLike } from "./studio-pricing.js";

export const MAX_RUNNING_TAKES = 3;
const GEN_OPS = new Set<GenOp>(["brush", "swap", "location", "relight", "remove", "restyle", "camera", "angle"]);

/** refs: up to four pictures from the person's library that show what the edit should look like (the engine takes
 *  them as reference images; owner, Nov 30 2026: "I have a screenshot in my library as a reference"). */
export type GenRequest = { item?: string; layer?: string; op: string; ask: string; speed?: string; res?: string; refs?: string[] };
export const MAX_REFS = 4;
export type GenDeps = { env?: Record<string, string | undefined>; log?: (l: string) => void; run?: (args: string[]) => Promise<unknown>; sceneCuts?: (file: string, seconds: number) => Promise<number[]>; contentBox?: (file: string) => Promise<ContentBox | null> };

/** Edits that re-film a range as ONE shot (Move camera, later Change angle). Across a cut the engine carries the first
 *  shot through and loses the rest (demo test Dec 1 2026: a range starting 0.5 s before a cut from the riad to the
 *  Sahara came back all riad). Higgsfield stops these at the first scene cut. Such a range is refused BEFORE any credit
 *  is taken: by the edits below it (oneShotParts) and by the picture itself (sceneCuts on the range we would send). */
export const ONE_SHOT_OPS = new Set<GenOp>(["camera", "angle"]);
const fmt = (t: number) => `${t.toFixed(1)} s`;
/** The changes inside a layer's range: an edit below starting or ending, or a join on the main track. Slivers under
 *  0.3 s (a take below that came back ~0.125 s short) are not a change. */
export function changesIn(comp: CompositionDoc, L: Pick<EditLayer, "lane" | "from" | "to">): number[] {
  const parts = belowParts(comp, L.lane, L.from, L.to).filter((p, i, a) => i === 0 || p.to - p.from >= 0.3 || i === a.length - 1);
  const joins = (mainTrack(comp)?.items ?? []).map((i) => i.at).filter((t) => t > L.from + 0.05 && t < L.to - 0.05);
  return [...new Set([...parts.slice(1).map((p) => p.from), ...joins])].filter((t) => t > L.from + 0.25 && t < L.to - 0.25).sort((a, b) => a - b);
}
export function oneShotProblem(comp: CompositionDoc, L: Pick<EditLayer, "lane" | "from" | "to">, op: GenOp = "camera"): string | null {
  const cuts = changesIn(comp, L);
  if (!cuts.length) return null;
  return ONE_SHOT_OPS.has(op)
    ? `${op === "angle" ? "A new angle films" : "A camera move films"} one continuous shot, and this range has a change at ${cuts.map(fmt).join(", ")}. Move or shorten it to sit inside one shot.`
    // every other AI edit is split per shot by the editor before it is sent (owner, Dec 1 2026: a model given two shots
    // can carry the first one through); a range that still crosses is refused here, before any credit
    : `This edit crosses a change at ${cuts.map(fmt).join(", ")}. AI edits run one per shot: reload the editor and Generate again, and it will split the range for you.`;
}

/** A shot shorter than an engine's minimum, played forward, back, forward... up to `padTo` seconds: one continuous shot
 *  with no cut for the model to carry over; the take is trimmed back to the real length after (runner: studios.trim). */
export async function padShot(run: (args: string[]) => Promise<unknown>, file: string, seconds: number, padTo: number, tmp: string): Promise<void> {
  const reps = Math.ceil(padTo / seconds) + 1;
  const ins = Array.from({ length: reps }, () => ["-i", file]).flat();
  const graph = Array.from({ length: reps }, (_, i) => `[${i}:v]${i % 2 ? "reverse," : ""}setpts=PTS-STARTPTS[v${i}]`).join(";") + `;${Array.from({ length: reps }, (_, i) => `[v${i}]`).join("")}concat=n=${reps}:v=1:a=0[o]`;
  await run(["-v", "error", "-nostdin", "-y", ...ins, "-filter_complex", graph, "-map", "[o]", "-t", padTo.toFixed(3), "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart", tmp]);
  await run(["-v", "error", "-nostdin", "-y", "-i", tmp, "-c", "copy", file]);
}

/** Hard cuts inside a clip (ffmpeg scene score), in seconds from its start; ignores the first and last 2 frames. */
export async function sceneCuts(file: string, seconds: number, threshold = 0.4, opts: { width?: number; timeoutMs?: number } = {}): Promise<number[]> {
  const { spawn } = await import("node:child_process");
  const err = await new Promise<string>((resolve, reject) => {
    const p = spawn(process.env.FFMPEG_PATH || "ffmpeg", ["-v", "info", "-nostdin", "-i", file, "-an", "-vf", `${opts.width ? `scale=${opts.width}:-2,` : ""}select='gt(scene,${threshold})',showinfo`, "-f", "null", "-"], { stdio: ["ignore", "ignore", "pipe"] });
    let e = ""; p.stderr.on("data", (d) => { e += d; });
    const t = setTimeout(() => p.kill("SIGKILL"), opts.timeoutMs ?? 60_000);
    p.on("close", (c) => { clearTimeout(t); c === 0 ? resolve(e) : reject(new Error(`scene ${c}: ${e.slice(-200)}`)); });
  });
  return [...err.matchAll(/pts_time:([\d.]+)/g)].map((m) => Number(m[1])).filter((t) => t > 0.09 && t < seconds - 0.09);
}

/** Every version in the doc: on pieces (older projects) and on layers. */
const allVersions = (comp: CompositionDoc) => [...(mainTrack(comp)?.items ?? []).flatMap((i) => i.gen?.versions ?? []), ...(comp.layers ?? []).flatMap((l) => l.gen.versions)];

/** Check a Generate request against the doc: a known op, a real ask, a layer (or a piece of the main track, for
 *  projects made before layers), not too many running. */
export function checkGen(comp: CompositionDoc, req: GenRequest): { item: VideoItem | null; layer: EditLayer | null; op: GenOp; ask: string; speed: Speed; res: Res | undefined; refs: string[] } {
  const op = String(req.op) as GenOp;
  if (!GEN_OPS.has(op)) throw new GenError("op_unavailable", "This edit is not available yet");
  const ask = String(req.ask ?? "").trim().replace(/\s+/g, " ").slice(0, 500);
  if (ask.length < 3) throw new GenError("ask_missing", "Say what should change");
  const layer = req.layer ? (comp.layers ?? []).find((l) => l.id === req.layer) ?? null : null;
  const item = !layer && req.item ? (mainTrack(comp)?.items ?? []).find((i) => i.id === req.item) ?? null : null;
  if (req.layer && !layer) throw new GenError("item_missing", "That edit is not in the project any more");
  if (!layer && !item) throw new GenError("item_missing", "Put your range on the timeline first");
  const running = allVersions(comp).filter((v) => v.state === "queued" || v.state === "running").length;
  if (running >= MAX_RUNNING_TAKES) throw new GenError("too_many_takes", `Wait for one of your ${MAX_RUNNING_TAKES} AI edits to finish first`);
  const refs = [...new Set((Array.isArray(req.refs) ? req.refs : []).map(String).filter((x) => /^[0-9a-f-]{36}$/i.test(x)))];
  if (refs.length > MAX_REFS) throw new GenError("too_many_refs", `Up to ${MAX_REFS} reference pictures`);
  return { item, layer, op, ask, speed: req.speed === "fast" ? "fast" : "standard", res: req.res === "1080p" || req.res === "720p" || req.res === "480p" ? req.res : undefined, refs };
}

/** Add a version to one item (server-owned: the save revision is not touched). */
export function withVersion(comp: CompositionDoc, itemId: string, v: GenVersion, media?: { id: string; m: CompositionDoc["media"][string] }): CompositionDoc {
  const tracks = comp.tracks.map((tr) => tr.kind !== "video" ? tr : ({ ...tr, items: tr.items.map((it) => it.id !== itemId ? it : { ...it, gen: { versions: (it.gen?.versions ?? []).some((x) => x.id === v.id) ? it.gen!.versions.map((x) => (x.id === v.id ? v : x)) : [...(it.gen?.versions ?? []), v], take: it.gen?.take ?? null } }) } as Track));
  return { ...comp, tracks, media: media ? { ...comp.media, [media.id]: media.m } : comp.media };
}
/** Add a version to one layer (server-owned, like a piece's). */
export function withLayerVersion(comp: CompositionDoc, layerId: string, v: GenVersion, media?: { id: string; m: CompositionDoc["media"][string] }): CompositionDoc {
  const layers = (comp.layers ?? []).map((l) => l.id !== layerId ? l : { ...l, gen: { versions: l.gen.versions.some((x) => x.id === v.id) ? l.gen.versions.map((x) => (x.id === v.id ? v : x)) : [...l.gen.versions, v], take: l.gen.take } });
  return { ...comp, layers, media: media ? { ...comp.media, [media.id]: media.m } : comp.media };
}
/** The picture a layer is made from: the timeline over [from, to) with only the layers below its lane, as its own
 *  short doc (no text, captions or music). Pure, so it is tested. */
export function windowDoc(comp: CompositionDoc, L: EditLayer): CompositionDoc {
  const total = duration(comp);
  const main = comp.tracks.filter((t) => t.kind === "video");
  let d: CompositionDoc = { ...comp, tracks: main, layers: [] };
  const ops: any[] = [];
  if (L.to < total - 1e-3) ops.push({ op: "cut_range", from: L.to, to: total });
  if (L.from > 1e-3) ops.push({ op: "cut_range", from: 0, to: L.from });
  d = applyAll(d, ops);
  // an edit below that reaches less than 0.1 s into the window is left out: a sliver that short is not part of the
  // picture (Dec 1 2026: a camera range started 0.04 s before the edit under it ended)
  const below = layersBelow(comp, L.lane).filter((b) => !b.hidden && Math.min(b.to, L.to) - Math.max(b.from, L.from) >= 0.1).map((b) => {
    const from = Math.max(b.from, L.from), to = Math.min(b.to, L.to);
    // a layer cut at the window's start begins later inside its take: its versions' files start at its own from
    return { ...b, from: from - L.from, to: to - L.from, skip: from - b.from } as EditLayer & { skip: number };
  });
  return { ...d, layers: below };
}
const nextVersionId = (comp: CompositionDoc) => {
  const used = new Set(allVersions(comp).map((v) => v.id));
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
  const { item, layer, op, ask, speed, res, refs } = checkGen(comp, raw);
  const seconds = layer ? layer.to - layer.from : item!.out - item!.in;
  if (layer) { const why = oneShotProblem(comp, layer, op); if (why) throw Object.assign(new GenError("crosses_cut", why), { status: 422 }); }
  const q = quoteGen(op, seconds, plans, { res, speed, pad: !!layer, refs: refs.length > 0 });
  // a shot shorter than the engine's minimum is sent padded to it and trimmed back after
  // Kling O3 cuts the end off a range that is not 8k+1 frames long, so it is sent padded to that (klingO3Send)
  const minPad = ENGINES[q.engine].minSec > seconds + 1e-6 ? ENGINES[q.engine].minSec : 0;
  const k3 = q.engine === "kling_o3" ? klingO3Send(Math.max(seconds, minPad)) : 0;
  const padTo = q.engine === "seedance" ? seedanceSend(Math.max(seconds, minPad)) : k3 > seconds + 1e-3 ? k3 : minPad;
  const engine = ENGINES[q.engine];
  if (engine.provider !== "higgsfield") throw new GenError("op_unavailable", "This edit is not available yet");
  // reference pictures: only the standard engine takes them; each must be a ready picture in this person's library
  if (refs.length) {
    if (q.engine !== "kling_o3") throw new GenError("refs_engine", "Reference pictures work with Standard speed; turn Fast off");
    const a = await sb.from("studio_assets").select("id,kind,status").eq("user_id", p.user_id).in("id", refs);
    if (a.error) throw a.error;
    for (const id of refs) { const row = (a.data ?? []).find((x: any) => x.id === id); if (!row) throw new GenError("ref_missing", "A reference picture is not in your library"); if (row.kind !== "image") throw new GenError("ref_kind", "References must be pictures"); if (row.status !== "ready") throw new GenError("ref_missing", "A reference picture is still uploading"); }
  }
  const run = deps.run ?? ((args: string[]) => ffmpeg(args, { timeoutMs: 3 * 60_000 }));
  const vid = nextVersionId(comp);
  let dir: string | null = null, url: string;
  // one-shot edits: the real picture inside a framed video, its first frame as a reference picture, and where to put
  // the take back (studios-frame.ts; owner, Dec 1 2026)
  let box: ContentBox | null = null, frameKey: string | null = null, firstUrl: string | null = null;
  try {
    dir = await mkdtemp(join(tmpdir(), "studios-gen-"));
    const cut = join(dir, "range.mp4");
    const fetchTo = async (mediaId: string, file: string) => {
      const f = fileOf(p, comp, mediaId);
      const dl = await sb.storage.from(f.bucket).download(f.key);
      if (dl.error || !dl.data) throw new GenError("source_missing", "The file for this piece could not be read");
      await writeFile(file, Buffer.from(await dl.data.arrayBuffer()));
    };
    let src: string, from: number;
    if (layer) {
      // a layer is made from the picture under it: its window of the timeline, with the layers below, rendered
      const w = windowDoc(comp, layer);
      const used = new Set<string>([...(mainTrack(w)?.items ?? []).map((i) => i.media), ...(w.layers ?? []).filter((l) => l.gen.take).map((l) => takeMedia(l.gen.take!))]);
      const facts: Record<string, MediaFacts> = {};
      for (const mid of used) { if (!comp.media[mid] && mid !== "m1") continue; const file = join(dir, `${mid}.mp4`); await fetchTo(mid, file); const i = await probeLocal(file); facts[mid] = { path: file, w: i.w, h: i.h, fps: i.fps, has_audio: await hasAudio(file) }; }
      src = join(dir, "window.mp4");
      const plan = compositionArgs({ ...w, media: comp.media }, facts, src, { level: -16 });
      await run(plan.args);
      from = 0;
    } else {
      src = join(dir, "src.mp4"); await fetchTo(item!.media, src); from = item!.in;
    }
    const info = await probeLocal(src);
    // the range at its own rate (24-30 fps), the sound kept, at most 1280 on the long side
    const scale = Math.max(info.w, info.h) > 1280 ? (info.w >= info.h ? ",scale=1280:-2" : ",scale=-2:1280") : "";
    // Seedance gets 30 fps made by blending neighbour frames (instant; never repeated frames, which come back as hitches)
    const rate = q.engine === "seedance" ? ((info.fps ?? 30) < 29.5 ? "framerate=fps=30" : "fps=30") : `fps=${sendFps(info.fps)}`;
    await run(["-v", "error", "-nostdin", "-y", "-ss", from.toFixed(3), "-i", src, "-t", seconds.toFixed(3), "-vf", `${rate}${scale},format=yuv420p`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", cut]);
    {
      const hard = await (deps.sceneCuts ?? sceneCuts)(cut, seconds);
      if (hard.length) throw Object.assign(new GenError("crosses_cut", ONE_SHOT_OPS.has(op)
        ? `${op === "angle" ? "A new angle films" : "A camera move films"} one continuous shot, and the picture cuts at ${hard.map((t) => fmt((layer ? layer.from : 0) + t)).join(", ")}. Move or shorten it to sit inside one shot.`
        : `Your video cuts at ${hard.map((t) => fmt((layer ? layer.from : 0) + t)).join(", ")} inside this range. AI edits run one per shot: reload the editor and Generate again, and it will split the range for you.`), { status: 422 });
    }
    if (padTo) await padShot(run, cut, seconds, padTo, join(dir, "padded.mp4"));
    let send = cut;
    const stamp = Date.now();
    if (ONE_SHOT_OPS.has(op)) {
      box = await (deps.contentBox ?? contentBox)(cut).catch(() => null);
      if (box) {
        send = join(dir, "inner.mp4"); await cropTo(cut, box, send);
        // the full range is kept so the take can go back over the original bars (a caption in them stays)
        frameKey = `${p.user_id}/studios/${p.id}/frame-${vid}-${stamp}.mp4`;
        const fu = await sb.storage.from("studio-outputs").upload(frameKey, await readFile(cut), { contentType: "video/mp4", upsert: true });
        if (fu.error) throw fu.error;
      }
    }
    // Move camera starts on the original view, so its first frame goes along; a new angle must not (it would pin the old view)
    if (op === "camera") {
      const jpg = join(dir, "first.jpg");
      await run(["-v", "error", "-nostdin", "-y", "-i", send, "-frames:v", "1", "-q:v", "2", jpg]);
      const firstKey = `${p.user_id}/studios/${p.id}/first-${vid}-${stamp}.jpg`;
      const iu = await sb.storage.from("studio-outputs").upload(firstKey, await readFile(jpg), { contentType: "image/jpeg", upsert: true });
      if (iu.error) throw iu.error;
      const fs = await sb.storage.from("studio-outputs").createSignedUrl(firstKey, 8 * 3600);
      if (fs.error || !fs.data?.signedUrl) throw new GenError("source_missing", "The piece could not be prepared");
      firstUrl = fs.data.signedUrl;
    }
    const key = `${p.user_id}/studios/${p.id}/range-${vid}-${stamp}.mp4`;
    const up = await sb.storage.from("studio-outputs").upload(key, await readFile(send), { contentType: "video/mp4", upsert: true });
    if (up.error) throw up.error;
    const signed = await sb.storage.from("studio-outputs").createSignedUrl(key, 8 * 3600);
    if (signed.error || !signed.data?.signedUrl) throw new GenError("source_missing", "The piece could not be prepared");
    url = signed.data.signedUrl;
  } finally { if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined); }

  const prompt = genPrompt(op, ask, true, { firstFrame: !!firstUrl }) + (refs.length ? ` Use the reference picture${refs.length > 1 ? "s" : ""} for how the new ${op === "location" ? "place" : op === "relight" ? "light" : op === "restyle" ? "look" : "thing"} looks.` : "");
  // the runner signs the reference pictures (it checks they are this person's) and adds them as image_urls
  const options = { endpoint: engine.endpoint, params: genBody(q.engine, url, prompt, q, firstUrl ? { first_frame_url: firstUrl } : {}), inputs: refs.length ? { image_urls: refs } : {}, usd: q.usd, cost_usd: q.usd, priced_by: "table", units: q.seconds, output: "video",
    // fit: the take is stretched to exactly the range's length when the engine returns it a little short or long
    studios: { project_id: p.id, ...(layer ? { layer: layer.id } : { item: item!.id }), version: vid, op, ...(q.engine === "seedance" ? { hold: seconds } : {}), ...(padTo ? { trim: seconds } : {}), ...(box ? { box, frame_key: frameKey } : {}) } };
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
  // a layer remembers the picture it was made from, so the editor can say when an edit below it changes later
  const version: GenVersion = { id: vid, op, params: { ask, speed, res: q.res, ...(refs.length ? { refs } : {}), ...(layer ? { below: belowKey(comp, layer) } : {}) }, range: layer ? { in: 0, out: seconds } : { in: item!.in, out: item!.out }, quality: "final", job_id: jobId, key: null, state: "queued", credits: q.credits };
  (deps.log ?? (() => undefined))(`[studios] generate ${JSON.stringify({ project: p.id, ...(layer ? { layer: layer.id, lane: layer.lane } : { item: item!.id }), version: vid, op, engine: q.engine, seconds: q.seconds, credits: q.credits, job: jobId })}`);
  return { comp: layer ? withLayerVersion(comp, layer.id, version) : withVersion(comp, item!.id, version), version };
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
    next = withVersion(next, it.id, { ...v, state: "done", key: out.key }, { id: takeMedia(v.id), m: v.op === "refilm"
      // an anime film's shots filmed again: its new lines and sounds are the take's own, at the size and rate it was made in
      ? { key: out.key, bucket: "studio-outputs", seconds: Number(out.duration) || v.range.out - v.range.in, width: Number(out.width) || (src?.width ?? 0), height: Number(out.height) || (src?.height ?? 0), fps: Number(out.fps) || (src?.fps ?? 24), has_audio: out.has_audio !== false, ...(out.has_audio !== false ? { own_sound: true as const } : {}) }
      : { key: out.key, bucket: "studio-outputs", seconds: Number(out.duration) || v.range.out - v.range.in, width: src?.width ?? 0, height: src?.height ?? 0, fps: 24, has_audio: false } });
    // the first finished take on a piece is shown at once; the person can switch back or to another take
    const cur = (mainTrack(next)?.items ?? []).find((x) => x.id === it.id);
    if (cur && !cur.gen?.take) next = { ...next, tracks: next.tracks.map((tr) => tr.kind !== "video" ? tr : ({ ...tr, items: tr.items.map((x) => x.id === it.id ? { ...x, gen: { ...x.gen!, take: v.id } } : x) } as Track)) };
    changed = true;
  }
  for (const L of comp.layers ?? []) for (const v of L.gen.versions) {
    if (v.state === "done" || v.state === "failed" || !v.job_id) continue;
    const j = byId.get(v.job_id); if (!j) continue;
    if (j.status === "running" && v.state === "queued") { next = withLayerVersion(next, L.id, { ...v, state: "running" }); changed = true; continue; }
    if (j.status === "failed" || j.status === "canceled" || j.status === "cancelled") { next = withLayerVersion(next, L.id, { ...v, state: "failed" }); changed = true; continue; }
    if (j.status !== "done") continue;
    const out = (Array.isArray(j.outputs) ? j.outputs : []).find((o: any) => o?.kind === "video" && o.key);
    if (!out) { next = withLayerVersion(next, L.id, { ...v, state: "failed" }); changed = true; continue; }
    next = withLayerVersion(next, L.id, { ...v, state: "done", key: out.key }, { id: takeMedia(v.id), m: { key: out.key, bucket: "studio-outputs", seconds: Number(out.duration) || v.range.out - v.range.in, width: comp.canvas.w, height: comp.canvas.h, fps: 24, has_audio: false } });
    // the first finished version of a layer is shown at once
    const cur = (next.layers ?? []).find((x) => x.id === L.id);
    if (cur && !cur.gen.take) next = { ...next, layers: (next.layers ?? []).map((x) => (x.id === L.id ? { ...x, gen: { ...x.gen, take: v.id } } : x)) };
    changed = true;
  }
  return changed ? next : null;
}

/** The job ids of takes still waiting. */
export const waitingJobs = (comp: CompositionDoc) => [...(mainTrack(comp)?.items ?? []).flatMap((i: Item) => (i.type === "video" ? i.gen?.versions ?? [] : [])), ...(comp.layers ?? []).flatMap((l) => l.gen.versions)].filter((v) => (v.state === "queued" || v.state === "running") && v.job_id).map((v) => v.job_id!);
