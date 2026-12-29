// Editing Studios: the project routes (docs/editing-studios/PLAN.md, Nov 29 2026).
//
// A project's composition (the multi-track doc) is read and changed here; the live single-clip editor keeps its own
// routes on `doc`. Saves carry ops, not whole docs: the server applies them to the stored composition with the same
// engine the browser runs (composition.ts), refuses a stale revision, and logs each op to studio_edit_events so the
// learning loop sees Editing Studios edits too. Paid edits are quoted here (studios-gen.ts) before anything runs.
// Gate: STUDIO_EDITING_STUDIOS_ENABLED (off by default) for the owner's account; STUDIO_EDITING_STUDIOS_OPEN for
// paying customers. Needs migration 20261210000000 (composition, composition_rev).
import type { Express, Request, Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isStudioAdmin } from "./studio-admin-auth.js";
import { applyAll, duration, fromClipDoc, mergeTakes, problems, serverOwned, type CompositionDoc, type GenOp, type Op } from "./composition.js";
import { applyJobs, startGen, waitingJobs } from "./studios-gen-run.js";
import { addLibraryMedia, editorLimits, openForAsset, OpenError } from "./studios-open.js";
import { quoteGen, GenError, type Res, type Speed } from "./studios-gen.js";
import { PLANS } from "./studio.js";
import { clipWordsInRecording, exportProject, resumeExports, EXPORTS_PER_DAY } from "./studios-export.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const on = (env: Record<string, string | undefined>, k: string) => /^(1|true|yes|on)$/i.test(String(env[k] ?? ""));
export const studiosOn = (env: Record<string, string | undefined> = process.env) => on(env, "STUDIO_EDITING_STUDIOS_ENABLED");
export const studiosOpen = (env: Record<string, string | undefined> = process.env) => studiosOn(env) && on(env, "STUDIO_EDITING_STUDIOS_OPEN");

/** Ops a person may send, and the most in one save. Anything else is refused whole (nothing half-applied). */
// Every op the composition knows (composition.ts Op). The layer ops were missing from Nov 30 2026 14:01 PT (AI edits
// became layers) to Dec 1 2026: every AI edit on a real project was refused at save (incident
// 2026-12-01-editing-studios-layer-save-refused). tests/studio-studios.test.ts checks this list against Op.
export const OP_NAMES = new Set<Op["op"]>(["split", "ripple_delete", "cut_range", "trim", "move", "speed", "volume", "remove", "add_text", "set_text", "add_audio", "add_video", "captions", "camera", "look", "pick_take", "add_layer", "set_layer", "pick_layer", "remove_layer"]);
export const MAX_OPS = 200;
/** The studio_jobs columns a take sync reads (studio_jobs has no "error" column: asking for one failed the whole read
 *  on live, Nov 30 2026, so finished takes never reached the timeline). */
export const TAKE_JOB_COLS = "id,status,outputs";

export class StudiosError extends Error { constructor(public code: string, msg: string, public status = 400) { super(msg); } }

/** Validate a save's ops: known names, plain JSON, no more than MAX_OPS. Throws on the first bad one. */
export function checkOps(raw: unknown): Op[] {
  if (!Array.isArray(raw)) throw new StudiosError("bad_ops", "ops must be a list");
  if (raw.length > MAX_OPS) throw new StudiosError("too_many_ops", `At most ${MAX_OPS} changes in one save`);
  for (const o of raw) if (!o || typeof o !== "object" || !OP_NAMES.has((o as any).op)) throw new StudiosError("bad_op", `Unknown change: ${String((o as any)?.op).slice(0, 40)}`);
  return raw as Op[];
}

/** The composition a project opens with: the saved one, or its clip as a one-item composition. */
export function compositionOf(p: { composition: CompositionDoc | null; doc: any }): CompositionDoc {
  if (p.composition && p.composition.v === 2) return p.composition;
  return fromClipDoc(p.doc);
}

/** A whole doc sent after an undo past the last save: it must be a composition over exactly the stored media (a person
 *  can rearrange, never point at a file the project did not already have), and it must still render. */
export function checkWhole(current: CompositionDoc, raw: unknown, limits = editorLimits()): CompositionDoc {
  const d = raw as CompositionDoc;
  if (!d || typeof d !== "object" || d.v !== 2 || d.kind !== "composition" || !Array.isArray(d.tracks)) throw new StudiosError("bad_doc", "That is not a video project");
  const own = (m: CompositionDoc["media"]) => JSON.stringify(Object.fromEntries(Object.entries(m ?? {}).filter(([k]) => !serverOwned(k))));
  if (own(d.media) !== own(current.media)) throw new StudiosError("bad_media", "A save can't change which files the project uses", 422);
  if (JSON.stringify(d.canvas) !== JSON.stringify(current.canvas)) throw new StudiosError("bad_doc", "A save can't change the frame", 422);
  if (JSON.stringify(d).length > 400_000) throw new StudiosError("too_big", "That project is too big to save", 413);
  // AI takes are the server's: their files and progress always come from what is stored
  const merged = mergeTakes({ ...d, media: Object.fromEntries(Object.entries(d.media).filter(([k]) => !serverOwned(k))) }, current);
  return applySave(merged, [], limits);
}

/** Apply a save's ops to the stored composition; the result must still render (composition.ts problems). */
export function applySave(current: CompositionDoc, ops: Op[], limits = editorLimits()): CompositionDoc {
  const next = applyAll(current, ops);
  const bad = problems(next);
  if (bad.length) throw new StudiosError("bad_result", `That change would break the video: ${bad[0]}`, 422);
  if (duration(next) > limits.seconds) throw new StudiosError("too_long", `A video can be at most ${limits.seconds / 60} minutes`, 422);
  return next;
}

/** The most shots priced in one request: a guard on the size of the answer, far above a real range. */
export const MAX_QUOTE_PARTS = 2000;
/** The price of one range: `b` says which edit, `r` which seconds. The person sees credits and time, never the engine
 *  or our cost. */
export function quotePart(b: any, r: any) {
  const from = Number(r?.from), to = Number(r?.to);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) throw new StudiosError("bad_range", "Pick a part of the video first");
  const q = quoteGen(String(b.op) as GenOp, to - from, PLANS, { res: (b.res === "1080p" || b.res === "720p" || b.res === "480p" ? b.res : undefined) as Res | undefined, speed: (b.speed === "fast" ? "fast" : "standard") as Speed, pad: b.pad === true, refs: b.refs === true });
  return { credits: q.credits, seconds: q.seconds, res: q.res, minutes: q.minutes, billed_note: q.billed_note };
}
/** The price of each shot, in order; one that can't run refuses the whole, as it would refuse at Generate. */
export function quoteParts(b: any) {
  if (!Array.isArray(b.parts) || !b.parts.length) throw new StudiosError("bad_range", "Pick a part of the video first");
  if (b.parts.length > MAX_QUOTE_PARTS) throw new StudiosError("too_many_parts", "That range has too many shots to price at once. Pick a shorter one.");
  return b.parts.map((r: any) => quotePart(b, r));
}

export const COLS = "id,user_id,asset_id,job_id,tool,auto_edit,source_key,preview_state,doc,ai_doc,composition,composition_rev,preview_key,updated_at,export_state,export_error,exported_at,exported_rev,export_asset_id,export_day,export_count";

/** A project as the editor's page gets it. */
export async function projectView(sb: SupabaseClient, p: any, o: { env: Record<string, string | undefined>; log: (l: string) => void }) {
  let preview_url: string | null = null;
  // a library video opened here for the first time: its light copy for the browser, made once (the editor's)
  if (p.source_key && !p.preview_key && (p.preview_state ?? "none") === "none") void import("./studio-editor.js").then((ed) => ed.makePreview(sb, p.id, o)).catch(() => undefined);
  if (p.preview_key) { const s = await sb.storage.from("studio-outputs").createSignedUrl(p.preview_key, 3600); preview_url = s.data?.signedUrl ?? null; }
  // every file the project uses, as a link the browser can play (the main recording through its light preview copy)
  const comp = compositionOf(p), media_urls: Record<string, string> = {};
  for (const [mid, m] of Object.entries(comp.media)) {
    if (mid === "m1" && preview_url) { media_urls[mid] = preview_url; continue; }
    if (!m.key) continue;
    const s = await sb.storage.from(m.bucket === "studio-uploads" ? "studio-uploads" : "studio-outputs").createSignedUrl(m.key, 3600);
    if (s.data?.signedUrl) media_urls[mid] = s.data.signedUrl;
  }
  const exp = { state: p.export_state ?? "idle", error: p.export_error ?? null, at: p.exported_at ?? null, rev: p.exported_rev ?? null, asset_id: p.export_asset_id ?? null };
  return { id: p.id, asset_id: p.asset_id, tool: p.tool, title: String(p.doc?.meta?.title ?? "").slice(0, 200) || null, rev: p.composition_rev, composition: comp, preview_url, preview_state: p.preview_state ?? null, media_urls, export: exp, updated_at: p.updated_at };
}

export function registerStudios(app: Express, sbFn: () => SupabaseClient, deps: { env?: Record<string, string | undefined>; log?: (l: string) => void } = {}) {
  const env = deps.env ?? process.env;
  const log = deps.log ?? ((l: string) => console.log(l));
  const userOf = (req: Request): string | null => (req.auth && "user_id" in req.auth ? (req.auth as any).user_id : null);
  const gate = async (req: Request, res: Response): Promise<string | null> => {
    const u = userOf(req); if (!u) { res.status(401).json({ error: "unauthorized" }); return null; }
    if (!studiosOn(env)) { res.status(503).json({ error: "tool_not_open", detail: "Editing Studios is not switched on yet" }); return null; }
    const sb = sbFn();
    const admin = await isStudioAdmin(req, sb, env);
    if (!studiosOpen(env) && !admin) { res.status(503).json({ error: "tool_not_open", detail: "Editing Studios opens soon" }); return null; }
    const c = await sb.from("studio_customers").select("status,owner_pass").eq("user_id", u).maybeSingle();
    const paying = !!c.data && (["active", "trialing"].includes(c.data.status) || !!c.data.owner_pass);
    if (!paying && !admin) { res.status(402).json({ error: "subscription_required", detail: "Editing Studios comes with a plan" }); return null; }
    return u;
  };
  const fail = (res: Response, err: any) => {
    if (err instanceof StudiosError || err instanceof GenError || err instanceof OpenError) return res.status((err as any).status ?? 400).json({ error: err.code, detail: err.message });
    // the raw error stays in the log: a person saw ffmpeg's own words once (Dec 1 2026)
    console.error("[studios]", err); return res.status(500).json({ error: "studios_failed", detail: "Something went wrong on our side, so this did not run. Try again in a moment." });
  };
  const load = async (sb: SupabaseClient, u: string, id: string) => {
    if (!UUID.test(id)) throw new StudiosError("project_not_found", "No such project", 404);
    const r = await sb.from("studio_projects").select(COLS).eq("id", id).eq("user_id", u).maybeSingle();
    if (r.error) throw r.error;
    if (!r.data) throw new StudiosError("project_not_found", "No such project", 404);
    return r.data as any;
  };
  /** Takes still waiting: their jobs read, the project updated (no revision bump), the new doc returned. */
  const syncTakes = async (sb: SupabaseClient, p: any): Promise<any> => {
    const comp = compositionOf(p), wait = waitingJobs(comp);
    if (!wait.length) return p;
    const j = await sb.from("studio_jobs").select(TAKE_JOB_COLS).eq("user_id", p.user_id ?? "").in("id", wait);
    if (j.error || !j.data) return p;
    const next = applyJobs(comp, j.data as any[]);
    if (!next) return p;
    const up = await sb.from("studio_projects").update({ composition: next }).eq("id", p.id).eq("composition_rev", p.composition_rev).select(COLS).maybeSingle();
    return up.data ?? p;
  };
  const view = (sb: SupabaseClient, p: any) => projectView(sb, p, { env, log });

  // a library video's project (made the first time it is opened here): the page opens #studio/editing?asset=<id>
  app.post("/api/studio/studios/open", async (req, res) => {
    const u = await gate(req, res); if (!u) return;
    try { const sb = sbFn(); const id = await openForAsset(sb, u, String(req.body?.asset_id ?? "")); res.json(await view(sb, await syncTakes(sb, await load(sb, u, id)))); } catch (e) { fail(res, e); }
  });

  // a library file added to a project (server-owned media); the page then places it with add_video / add_audio
  app.post("/api/studio/studios/:id/media", async (req, res) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn();
      const p = await load(sb, u, req.params.id);
      const { comp, media_id } = await addLibraryMedia(sb, u, compositionOf(p), String(req.body?.asset_id ?? ""), editorLimits((p as any).auto_edit));
      let up = await sb.from("studio_projects").update({ composition: comp }).eq("id", p.id).eq("composition_rev", p.composition_rev).select(COLS).maybeSingle();
      if (!up.data) { const fresh = await load(sb, u, p.id); up = await sb.from("studio_projects").update({ composition: mergeTakes(compositionOf(fresh), comp) }).eq("id", p.id).select(COLS).maybeSingle(); }
      if (up.error) throw up.error;
      res.json({ media_id, project: await view(sb, up.data) });
    } catch (e) { fail(res, e); }
  });

  app.get("/api/studio/studios/:id", async (req, res) => {
    const u = await gate(req, res); if (!u) return;
    try { const sb = sbFn(); res.json(await view(sb, await syncTakes(sb, await load(sb, u, req.params.id)))); } catch (e) { fail(res, e); }
  });

  app.put("/api/studio/studios/:id", async (req, res) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn(), body = req.body ?? {};
      const p = await load(sb, u, req.params.id);
      if (Number(body.rev) !== p.composition_rev) return res.status(409).json({ error: "stale_revision", detail: "This video was changed somewhere else", project: await view(sb, p) });
      const ops = checkOps(body.ops ?? []);
      const limits = editorLimits((p as any).auto_edit), next = body.composition != null ? checkWhole(compositionOf(p), body.composition, limits) : applySave(compositionOf(p), ops, limits);
      const rev = p.composition_rev + 1;
      const up = await sb.from("studio_projects").update({ composition: next, composition_rev: rev, updated_at: new Date().toISOString() })
        .eq("id", p.id).eq("user_id", u).eq("composition_rev", p.composition_rev).select(COLS).maybeSingle();
      if (up.error) throw up.error;
      if (!up.data) return res.status(409).json({ error: "stale_revision", detail: "This video was changed somewhere else", project: await view(sb, await load(sb, u, p.id)) });
      const device = ["web", "web_phone", "ios", "mac"].includes(body.device) ? body.device : null;
      const surface = ["studios", "assistant", "connector", "batch"].includes(body.surface) ? body.surface : "studios";
      const rows = ops.slice(0, 50).map((o) => ({ user_id: u, project_id: p.id, session: typeof body.session === "string" ? body.session.slice(0, 64) : null, device, surface,
        op: `studios.${o.op}`, from_value: null, to_value: o as any, at_s: null, rev, ctx: { tool: p.tool, kind: "composition" } }));
      if (body.composition != null) rows.push({ user_id: u, project_id: p.id, session: typeof body.session === "string" ? body.session.slice(0, 64) : null, device, surface, op: "studios.undo_save", from_value: null, to_value: null, at_s: null, rev, ctx: { tool: p.tool, kind: "composition" } });
      if (rows.length) { const e = await sb.from("studio_edit_events").insert(rows); if (e.error) log(`[studios] edit events not kept for ${p.id}: ${String(e.error.message).slice(0, 120)}`); }
      res.json(await view(sb, up.data));
    } catch (e) { fail(res, e); }
  });

  // the words heard in the project's main file, in that file's own seconds (the page moves them through the edits):
  // a Clone8 clip's words as its cut heard them; a library video's words once the Captions tool has heard it
  app.get("/api/studio/studios/:id/words", async (req, res) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn();
      const p = await load(sb, u, req.params.id);
      const comp = compositionOf(p);
      const clip = (comp.tracks.find((t) => t.kind === "video")?.items ?? []).find((i: any) => i.clip) as any;
      let words: Array<{ text: string; start: number; end: number; speaker: string | null; key: boolean }> = [], language: string | null = null;
      if (clip?.clip && p.asset_id) {
        const { projectWords } = await import("./studio-editor.js");
        const wd = await projectWords(sb, u, p.id, p.asset_id).catch(() => null);
        if (wd) { words = clipWordsInRecording(wd.words, (p.ai_doc ?? clip.clip).trim.in, wd.keys, (clip.clip.captions?.fixes ?? []) as any).map((w) => ({ ...w, speaker: w.speaker ?? null, key: !!w.key })); language = wd.language; }
      } else if (p.asset_id) {
        const wd: any = await (await import("./studio-caption-video.js")).readWords(sb, u, p.asset_id).catch(() => null);
        if (wd) { words = clipWordsInRecording(wd.words, 0, wd.keys ?? []).map((w) => ({ ...w, speaker: w.speaker ?? null, key: !!w.key })); language = wd.language ?? null; }
      }
      // a library video not heard yet can be (free, the Captions tool's listening; the page asks it by the asset)
      res.json({ media: { m1: words }, language, can_hear: !words.length && !!p.asset_id && !clip?.clip ? p.asset_id : null });
    } catch (e) { fail(res, e); }
  });

  // the shots in each video on the main track (cut times in that file's own seconds), found once and cached; free.
  // The editor keeps a camera move inside one shot with them (studios-shots.ts); the Generate guard checks again.
  app.get("/api/studio/studios/:id/shots", async (req, res) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn();
      const p = await load(sb, u, req.params.id);
      const { projectShots } = await import("./studios-shots.js");
      res.json({ media: await projectShots(sb, p, compositionOf(p), { log }) });
    } catch (e) { fail(res, e); }
  });

  // Export: a new library video from the saved composition (free, capped a day per project)
  app.post("/api/studio/studios/:id/export", async (req, res) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn();
      const p = await load(sb, u, req.params.id);
      if (p.export_state === "queued" || p.export_state === "rendering") return res.status(202).json(await view(sb, p));
      const today = new Date().toISOString().slice(0, 10);
      const count = p.export_day === today ? Number(p.export_count) || 0 : 0;
      const cap = Number(env.STUDIO_STUDIOS_EXPORTS_PER_DAY) || EXPORTS_PER_DAY;
      if (count >= cap) throw new StudiosError("export_cap", `This video was exported ${cap} times today; exporting opens again tomorrow`, 429);
      const up = await sb.from("studio_projects").update({ export_state: "queued", export_error: null, export_requested_at: new Date().toISOString(), export_day: today, export_count: count + 1 })
        .eq("id", p.id).eq("user_id", u).select(COLS).maybeSingle();
      if (up.error) throw up.error;
      void exportProject(sb, p.id, { env, log, mode: req.body?.mode === "split" ? "split" : "final" });
      res.status(202).json(await view(sb, up.data));
    } catch (e) { fail(res, e); }
  });

  // Generate: a paid AI edit of one piece (studios-gen-run.ts); credits held by the job, refunded if it fails
  app.post("/api/studio/studios/:id/generate", async (req, res) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn();
      const p = await load(sb, u, req.params.id);
      const { comp } = await startGen(sb, p, compositionOf(p), req.body ?? {}, PLANS, { env, log });
      // server-owned: the revision is not bumped; a save that lands in between is merged next time (mergeTakes)
      let up = await sb.from("studio_projects").update({ composition: comp }).eq("id", p.id).eq("composition_rev", p.composition_rev).select(COLS).maybeSingle();
      if (!up.data) { const fresh = await load(sb, u, p.id); const merged = mergeTakes(compositionOf(fresh), comp); up = await sb.from("studio_projects").update({ composition: merged }).eq("id", p.id).select(COLS).maybeSingle(); }
      if (up.error) throw up.error;
      res.status(202).json(await view(sb, up.data));
    } catch (e) { fail(res, e); }
  });

  // the price on a paid edit's button, before anything runs. An edit that runs one per shot sends all its shots in one
  // request (`parts`) and gets a price for each: a request per shot, again at every step of a drag, was ~1,800 prices
  // in two minutes from one tab (Dec 28 2026)
  app.post("/api/studio/studios/:id/quote", async (req, res) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn(), b = req.body ?? {};
      await load(sb, u, req.params.id);
      res.json(b.parts === undefined ? quotePart(b, b) : { parts: quoteParts(b) });
    } catch (e) { fail(res, e); }
  });

  // exports left queued by a restart are picked up again (once a minute)
  if (studiosOn(env)) { const sweep = setInterval(() => { void resumeExports(sbFn(), { env, log }).catch(() => undefined); }, 60_000); (sweep as any).unref?.(); }
}
