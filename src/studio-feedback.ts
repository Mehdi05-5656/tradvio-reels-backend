// Thumbs up or down on a finished generation (Dec 25 2026; owner: "a thumbs up thumbs down ... if they click the dislike a
// dropdown appears with a text box ... put this with all related anime features that we have and add in the future").
//
// A vote is kept the moment a thumb is pressed. The reason joins the same row when they send one; a thumbs down without
// one stays recorded, with what the generation was (`made`), and the page keeps asking. Everything is keyed by the job, so
// a new anime feature only has to be a job: anything whose options carry an `anime_*` order is ratable already.
import type { Express } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isInternalEmail, isStudioAdmin } from "./studio-admin-auth.js";

type Env = Record<string, string | undefined>;
export const REASON_MAX = 1000, FEEDBACK_IDS_MAX = 60;
export type Vote = "up" | "down";
export type RatedFeature = "sekai" | "utsushi" | "toonshift" | "character" | "anime" | "visual_hook";
export const FEATURE_NAMES: Record<RatedFeature, string> = { sekai: "SEKAI", utsushi: "UTSUSHI", toonshift: "Toonshift", character: "Character", anime: "Anime (other)", visual_hook: "Visual Hooks" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Which rated feature a job belongs to: Visual Hooks by its tool (owner, Jan 1 2027: "make it like how we have for anime"), anime by
 *  its order; null when it is neither. */
export function ratedFeature(options: any, tool?: string | null): RatedFeature | null {
  if (tool === "visual_hook") return "visual_hook";
  const e = options?.anime_episode;
  if (e && typeof e === "object") return e.toon ? "toonshift" : e.copy ? "utsushi" : "sekai";
  if (options?.cartoon_cast?.studio === "anime") return "character";
  return options && typeof options === "object" && Object.keys(options).some((k) => k.startsWith("anime_")) ? "anime" : null;
}

const line = (v: unknown, n: number) => { const s = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : ""; return s ? s.slice(0, n) : undefined; };
/** What was asked for and what came out, short enough to read in a list. The job itself keeps the rest. */
export function madeOf(job: any, episode?: any): Record<string, unknown> {
  const o = job?.options ?? {}, e = o.anime_episode, c = o.cartoon_cast, outs: any[] = Array.isArray(job?.outputs) ? job.outputs : [];
  const hook = job?.tool === "visual_hook"; const main = outs.find((x) => x?.kind === "video") ?? outs[0], outline = episode?.outline ?? {};
  const cast: any[] = Array.isArray(e?.cast) ? e.cast : [];
  const made: Record<string, unknown> = {
    title: line(e?.title ?? episode?.title ?? c?.name ?? (hook ? o.name : undefined), 160), asked: line(outline.asked ?? outline.script ?? c?.asked ?? c?.describe, 800), story: line(episode?.logline ?? outline.logline, 400),
    kind: line(hook ? `${o.hook_title ?? o.hook ?? "Hook"}, ${o.whole === true ? "entire video" : `${Number(o.at) || 0} to ${Math.round(((Number(o.at) || 0) + (Number(o.seconds) || 0)) * 10) / 10} s`}` : typeof e?.toon === "string" ? e.toon : e?.kind, 60), seconds: Number(main?.duration ?? e?.seconds) || undefined, shape: line(e?.shape, 10), mode: line(e?.mode, 20), tier: line(e?.tier, 20), language: line(e?.language, 10),
    style: line(e?.style_name, 80), cast: cast.map((m) => line(m?.name, 60)).filter(Boolean).slice(0, 8), fan: line(c?.fan, 80), credits: Number(job?.credits_charged ?? 0) || undefined,
    // what we already told them was different, so a complaint about it is recognised
    changed: Array.isArray(main?.changed) && main.changed.length ? main.changed.map((x: unknown) => line(String(x), 220)).slice(0, 4) : undefined,
    left_out: Array.isArray(main?.left_out) && main.left_out.length ? main.left_out.map((x: unknown) => line(String(x), 120)).slice(0, 6) : undefined,
    file: line(main?.key, 300), poster: line(main?.poster_key, 300), made_at: job?.finished_at ?? undefined };
  for (const k of Object.keys(made)) if (made[k] === undefined || (Array.isArray(made[k]) && !(made[k] as any[]).length)) delete made[k];
  return made;
}

/** The table is not there yet: the page hides the thumbs instead of showing something that cannot be saved. */
export const noTable = (e: any) => e?.code === "42P01" || e?.code === "PGRST205" || /studio_feedback.*(does not exist|schema cache)/i.test(String(e?.message ?? ""));
class FeedbackError extends Error { constructor(public code: string, public status: number, message: string) { super(message); } }

export async function saveFeedback(sb: SupabaseClient, u: string, raw: any, now = Date.now()) {
  const id = String(raw?.job_id ?? ""), vote = raw?.vote as Vote;
  if (!UUID.test(id)) throw new FeedbackError("job_not_found", 404, "That generation is not there any more.");
  if (vote !== "up" && vote !== "down") throw new FeedbackError("vote_unknown", 400, "Pick thumbs up or thumbs down.");
  const said = raw?.reason == null ? null : String(raw.reason).trim();
  if (said != null && said.length < 3) throw new FeedbackError("reason_short", 400, "Tell us a little more.");
  if (said != null && said.length > REASON_MAX) throw new FeedbackError("reason_long", 400, `Keep it under ${REASON_MAX} characters.`);
  const j = await sb.from("studio_jobs").select("id,tool,user_id,status,options,outputs,credits_charged,finished_at").eq("id", id).eq("user_id", u).maybeSingle();
  if (j.error) throw j.error;
  const job: any = j.data, feature = ratedFeature(job?.options, job?.tool);
  if (!job || !feature) throw new FeedbackError("job_not_found", 404, "That generation is not there any more.");
  if (job.status !== "done") throw new FeedbackError("job_not_done", 409, "You can rate it when it is finished.");
  // the story and the words they typed live on the episode; without them the vote is still kept
  let ep: any = null; const eid = job.options?.anime_episode?.episode_id;
  if (eid) try { ep = (await sb.from("studio_episodes").select("title,logline,outline").eq("id", eid).eq("user_id", u).maybeSingle()).data; } catch { /* kept without the story */ }
  const at = new Date(now).toISOString();
  // (only the columns sent are written, so a second press never wipes a reason already given)
  const w = await sb.from("studio_feedback").upsert({ job_id: id, user_id: u, vote, feature, made: madeOf(job, ep), updated_at: at, ...(said ? { reason: said, reason_at: at } : {}) }, { onConflict: "job_id" }).select("vote,reason").maybeSingle();
  if (w.error) throw w.error;
  return { vote: (w.data as any)?.vote ?? vote, reason: (w.data as any)?.reason ?? null };
}

export async function readFeedback(sb: SupabaseClient, u: string, ids: string[]) {
  const r = await sb.from("studio_feedback").select("job_id,vote,reason").eq("user_id", u).in("job_id", ids);
  if (r.error) { if (noTable(r.error)) return { on: false, votes: {} }; throw r.error; }
  return { on: true, votes: Object.fromEntries(((r.data ?? []) as any[]).map((x) => [x.job_id, { vote: x.vote, reason: x.reason ?? null }])) };
}

/** The admin list: the last `days` days, newest first, with who, what it was, and a link to watch it. */
export async function feedbackReport(sb: SupabaseClient, days: number, env: Env = process.env, now = Date.now()) {
  const r = await sb.from("studio_feedback").select("*").gte("updated_at", new Date(now - days * 86400_000).toISOString()).order("updated_at", { ascending: false }).limit(500);
  if (r.error) { if (noTable(r.error)) return { on: false, days, totals: { up: 0, down: 0, no_reason: 0 }, features: [], rows: [] }; throw r.error; }
  const rows = (r.data ?? []) as any[], emails = new Map<string, string | null>();
  await Promise.all([...new Set(rows.map((x) => String(x.user_id)))].slice(0, 200).map(async (id) => { try { emails.set(id, (await (sb as any).auth.admin.getUserById(id)).data?.user?.email ?? null); } catch { emails.set(id, null); } }));
  const keys = [...new Set(rows.slice(0, 100).flatMap((x) => [x.made?.file, x.made?.poster]).filter((k) => typeof k === "string"))] as string[], links = new Map<string, string>();
  if (keys.length) try { for (const x of (await sb.storage.from("studio-outputs").createSignedUrls(keys, 7200)).data ?? []) if (x.path && x.signedUrl) links.set(x.path, x.signedUrl); } catch { /* the list still shows */ }
  const out = rows.map((x) => { const { file, poster, ...made } = x.made ?? {}, email = emails.get(String(x.user_id)) ?? null;
    return { job_id: x.job_id, user_id: x.user_id, email, internal: isInternalEmail(email, env), vote: x.vote, reason: x.reason ?? null, feature: x.feature, feature_name: FEATURE_NAMES[x.feature as RatedFeature] ?? x.feature, at: x.updated_at, made, url: links.get(file) ?? null, poster: links.get(poster) ?? null }; });
  // our own votes are listed, never counted
  const real = out.filter((x) => !x.internal), count = (l: typeof out) => ({ up: l.filter((x) => x.vote === "up").length, down: l.filter((x) => x.vote === "down").length, no_reason: l.filter((x) => x.vote === "down" && !x.reason).length });
  return { on: true, days, totals: count(real), features: [...new Set(real.map((x) => x.feature))].map((f) => ({ id: f, name: FEATURE_NAMES[f as RatedFeature] ?? f, ...count(real.filter((x) => x.feature === f)) })), rows: out };
}

export function registerFeedback(app: Express, sbFn: () => SupabaseClient, deps: { env?: Env; log?: (s: string) => void } = {}) {
  const env = deps.env ?? process.env, log = deps.log ?? ((s: string) => console.log(s));
  const user = (req: any, res: any): string | null => { const u = req.auth && "user_id" in req.auth ? req.auth.user_id : null; if (!u) res.status(401).json({ error: "unauthorized" }); return u; };
  const fail = (res: any, e: any, where: string) => {
    if (e instanceof FeedbackError) return res.status(e.status).json({ error: e.code, detail: e.message });
    log(`[feedback] ${where} ${String(e?.message ?? e).slice(0, 200)}`); return res.status(500).json({ error: "internal_error", detail: "That was not saved. Try again in a moment." });
  };
  app.get("/api/studio/feedback", async (req: any, res: any) => {
    const u = user(req, res); if (!u) return;
    const ids = [...new Set(String(req.query.jobs ?? "").split(",").filter((x) => UUID.test(x)))].slice(0, FEEDBACK_IDS_MAX) as string[];
    if (!ids.length) return res.json({ on: true, votes: {} });
    try { res.setHeader("Cache-Control", "private, no-store"); res.json(await readFeedback(sbFn(), u, ids)); } catch (e) { fail(res, e, "read"); }
  });
  app.post("/api/studio/feedback", async (req: any, res: any) => {
    const u = user(req, res); if (!u) return;
    try { res.json(await saveFeedback(sbFn(), u, req.body ?? {})); } catch (e) { fail(res, e, "save"); }
  });
  app.get("/api/studio/admin/feedback", async (req: any, res: any) => {
    res.setHeader("Cache-Control", "private, no-store");
    try { const sb = sbFn(); if (!(await isStudioAdmin(req, sb, env))) return res.status(404).json({ error: "not_found" });
      res.json(await feedbackReport(sb, Math.min(365, Math.max(1, Math.round(Number(req.query.days)) || 30)), env)); } catch (e) { fail(res, e, "admin"); }
  });
}
