// Cartoon Channel Studio (docs/shorts-studio/CARTOON_CHANNEL_PLAN.md; owner, Dec 10 2026: "the studio part is the fact
// that it remembers, can make episodes, and can allow users to go into a dedicated editing studio for it ... have the
// same characters / introduce new characters that are saved in memory").
//
// What is kept, and where:
//   - a SHOW (table studio_shows): its name, its look (one of the animated AI Shorts formats) and its CAST. A cast
//     member is a name, a description and a picture in the person's library; that picture is what the engine is given
//     in every scene, so a character cannot drift from episode to episode.
//   - an EPISODE is not stored: it is the show's AI Shorts jobs that carry the same episode id
//     (options.shorts.show = { id, episode }), in the order they were made. Each job is one SCENE.
//   - the STORY SO FAR is read from those jobs (title and caption of each scene) and given to the writer, so a new
//     episode does not repeat an old one and a new scene continues its episode.
//   - the EDITING ROOM is Editing Studios: one project with the episode's scenes joined in order on its main track.
// A scene is an ordinary AI Shorts job (studio-shorts-run.ts): same engine, same price, same checks, same free retake.
// A drawn cast member is its own small job here (CAST_ENDPOINT): one picture, drawn in the show's look.
//
// Off until STUDIO_CARTOON_ENABLED=true (and AI Shorts is on); until STUDIO_CARTOON_OPEN=true only Studio admins.
// NOT yet proven: nothing here has run against the real database or the real engines (Dec 10 2026).
import { randomUUID } from "node:crypto";
import type { Express } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { recordCost } from "./studio-costs.js";
import { falPoll, falSubmit } from "./studio-fal.js";
import { creditValueFloor, creditsForCost, type PlanLike } from "./studio-pricing.js";
import { RecastError } from "./studio-recast.js";
import { formatOf } from "./shorts-formats.js";
import { CHARACTER_ENDPOINT, CHARACTER_USD, ShortsError, characterBody, characterPrompt, screenIdea, type ShortsDeps, type ShortsInput } from "./studio-shorts.js";
import { ownReferences, ownRows, type OwnDeps } from "./studio-shorts-own.js";

type Env = Record<string, string | undefined>;
const on = (v: unknown) => /^(1|true|yes|on|open)$/i.test(String(v ?? ""));
export const cartoonEnabled = (env: Env = process.env) => on(env.STUDIO_CARTOON_ENABLED) && on(env.STUDIO_SHORTS_ENABLED) && !!env.HIGGSFIELD_API_KEY && !!env.ANTHROPIC_API_KEY;
/** Open to everyone with a plan. Until then only Studio admins. */
export const cartoonOpen = (env: Env = process.env) => cartoonEnabled(env) && on(env.STUDIO_CARTOON_OPEN);

/** The looks a show can have: the animated AI Shorts formats (the camera formats have no characters to keep). */
export const CARTOON_LOOKS = ["animated_story", "sing_along", "anime"] as const;
export type CartoonLook = (typeof CARTOON_LOOKS)[number];
export const CAST_ENDPOINT = "clone8/cartoon-cast";
/** Six in a cast; three in one scene until more is tested (two held in the engine test, docs/shorts-studio/BAKEOFF.md). */
export const CARTOON_LIMITS = { name_min: 2, name_max: 40, shows_max: 20, cast_max: 6, scene_cast_max: 3, member_name_max: 24, describe_min: 12, describe_max: 300 };

export type CastMember = { id: string; name: string; /** the character alone, in words a video model can draw from */ describe: string; /** its picture in the person's library */ asset_id: string;
  /** drawn by us from the description (false: the person's own picture) */ drawn: boolean; /** the job that drew it */ job_id?: string | null; added_at: string };
export type Show = { id: string; user_id: string; name: string; look: CartoonLook; cast: CastMember[]; created_at: string; updated_at: string };
/** What a scene's job carries about its cast: enough to write it, film it and check it without reading the show again. */
export type SceneCast = Pick<CastMember, "id" | "name" | "describe" | "asset_id">;
export type SceneShow = { id: string; name: string; /** the episode this scene belongs to */ episode: string; /** 1 for the scene that starts an episode */ scene: number };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const words = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const COLS = "id,user_id,name,look,cast,created_at,updated_at";

// ---------------------------------------------------------------------------------------------------
// What the person types, cleaned. Every refusal says what to do instead.
// ---------------------------------------------------------------------------------------------------
export function showName(raw: unknown): string {
  const name = words(raw, CARTOON_LIMITS.name_max);
  if (name.length < CARTOON_LIMITS.name_min) throw new ShortsError("show_name_short", "Give your show a name", 400);
  return name;
}
export function showLook(raw: unknown): CartoonLook {
  if (!(CARTOON_LOOKS as readonly string[]).includes(String(raw))) throw new ShortsError("show_look_unknown", "Pick a look for your show", 400);
  return raw as CartoonLook;
}
/** A character's name: for the person and the writer only. It is never sent to the video model (a name gets drawn
 *  onto the character, BAKEOFF §4), so quotes and odd marks are taken out rather than refused. */
export function memberName(raw: unknown, cast: CastMember[] = []): string {
  const name = words(String(raw ?? "").replace(/["“”<>{}\[\]]/g, ""), CARTOON_LIMITS.member_name_max);
  if (!name) throw new ShortsError("cast_name_short", "Give your character a name", 400);
  if (cast.some((c) => c.name.toLowerCase() === name.toLowerCase())) throw new ShortsError("cast_name_taken", `Your show already has a ${name}. Pick another name.`, 400);
  return name;
}
export function memberDescribe(raw: unknown): string {
  const d = words(raw, CARTOON_LIMITS.describe_max);
  if (d.length < CARTOON_LIMITS.describe_min) throw new ShortsError("cast_describe_short", "Describe your character: what they are, their colours, what they wear", 400);
  return d;
}
const room = (cast: CastMember[]) => { if (cast.length >= CARTOON_LIMITS.cast_max) throw new ShortsError("cast_full", `A show has up to ${CARTOON_LIMITS.cast_max} characters. Take one out to add another.`, 400); };

// ---------------------------------------------------------------------------------------------------
// Shows
// ---------------------------------------------------------------------------------------------------
export async function readShow(sb: SupabaseClient, u: string, id: unknown): Promise<Show> {
  if (!UUID.test(String(id ?? ""))) throw new ShortsError("show_unknown", "That show could not be found", 404);
  const r = await sb.from("studio_shows").select(COLS).eq("id", String(id)).eq("user_id", u).eq("state", "live").maybeSingle();
  if (r.error) throw r.error;
  if (!r.data) throw new ShortsError("show_unknown", "That show could not be found", 404);
  return { ...(r.data as any), cast: Array.isArray((r.data as any).cast) ? (r.data as any).cast : [] } as Show;
}
async function writeCast(sb: SupabaseClient, show: Show, cast: CastMember[]): Promise<Show> {
  const r = await sb.from("studio_shows").update({ cast, updated_at: new Date().toISOString() }).eq("id", show.id).eq("user_id", show.user_id).select(COLS).maybeSingle();
  if (r.error) throw r.error;
  return { ...show, ...((r.data as any) ?? {}), cast };
}

// ---------------------------------------------------------------------------------------------------
// Episodes, read from the show's jobs
// ---------------------------------------------------------------------------------------------------
export type Scene = { job_id: string; status: string; scene: number; title: string | null; caption: string | null; key: string | null; poster_key: string | null; seconds: number | null; asset_id: string | null; cast: string[]; note: string | null };
export type Episode = { id: string; number: number; title: string; summary: string | null; scenes: Scene[]; seconds: number; made: number; making: number; started_at: string };
const GONE = new Set(["failed", "canceled", "cancelled", "refunded", "deleted"]);
const showOf = (j: any): SceneShow | null => (j?.options?.shorts?.show?.id ? j.options.shorts.show : null);

/** A show's episodes from its jobs: grouped by the episode id each job carries, scenes in the order they were made,
 *  episodes numbered by when their first scene was made. A scene that failed is left out (it was refunded). */
export function episodesOf(jobs: any[]): Episode[] {
  const by = new Map<string, any[]>();
  for (const j of [...jobs].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))) {
    const s = showOf(j); if (!s?.episode || GONE.has(String(j.status))) continue;
    by.set(s.episode, [...(by.get(s.episode) ?? []), j]);
  }
  return [...by.entries()].map(([id, js], i) => {
    const scenes: Scene[] = js.map((j, k) => {
      const out = j.status === "done" ? ((j.outputs ?? []) as any[]).find((o) => o?.kind === "video") ?? null : null;
      return { job_id: j.id, status: String(j.status), scene: k + 1, title: out?.title ?? j.progress?.plan?.title ?? null, caption: out?.caption ?? j.progress?.plan?.caption ?? null, key: out?.key ?? null, poster_key: out?.poster_key ?? null,
        seconds: out ? Number(out.duration) || null : Number(j.options?.shorts?.seconds) || null, asset_id: out?.asset_id ?? null, cast: ((j.options?.shorts?.cast ?? []) as SceneCast[]).map((c) => c.id), note: j.status === "done" ? null : j.progress?.note ?? null };
    });
    const made = scenes.filter((s) => s.status === "done");
    return { id, number: i + 1, title: made[0]?.title ?? `Episode ${i + 1}`, summary: made[0]?.caption ?? null, scenes, seconds: Math.round(made.reduce((n, s) => n + (s.seconds ?? 0), 0) * 10) / 10, made: made.length, making: scenes.length - made.length, started_at: String(js[0].created_at) };
  });
}
const JOB_COLS = "id,user_id,status,options,progress,outputs,created_at";
/** The jobs of these shows (the newest 400 at most: twenty shows of twenty scenes). */
export async function showJobs(sb: SupabaseClient, u: string, showIds: string[]): Promise<any[]> {
  if (!showIds.length) return [];
  const r = await sb.from("studio_jobs").select(JOB_COLS).eq("user_id", u).in("options->shorts->show->>id", showIds).order("created_at", { ascending: false }).limit(400);
  if (r.error) throw r.error;
  return (r.data ?? []) as any[];
}

/** What the writer is told about the show so far: one line per earlier episode, and the scenes of this episode that
 *  are already made. `not` is the job being written (a restart must not read itself). */
export async function storyOf(sb: SupabaseClient, u: string, show: SceneShow, not: string | null = null): Promise<{ before: string[]; scene: string[] }> {
  const eps = episodesOf((await showJobs(sb, u, [show.id])).filter((j) => j.id !== not));
  const line = (s: Scene) => [s.title, s.caption].filter(Boolean).join(": ");
  const before = eps.filter((e) => e.id !== show.episode && e.made).map((e) => `Episode ${e.number}, ${e.scenes.filter((s) => s.status === "done").map(line).join(" Then: ")}`);
  const scene = (eps.find((e) => e.id === show.episode)?.scenes ?? []).filter((s) => s.status === "done").map(line);
  return { before: before.slice(-12), scene: scene.slice(-6) };
}

// ---------------------------------------------------------------------------------------------------
// A scene: what studio-shorts-run.ts's quote turns the page's request into
// ---------------------------------------------------------------------------------------------------
/** The show, the cast members picked and the episode, for one scene's request: `{ show: { id, episode? }, cast: [ids] }`.
 *  Every picture is read from the library again (one may have been deleted since it joined the cast). */
export async function sceneOf(sb: SupabaseClient, u: string, raw: any, o: { admin: boolean; env?: Env }): Promise<{ format: CartoonLook; cast: SceneCast[]; show: SceneShow }> {
  const env = o.env ?? process.env;
  if (!cartoonEnabled(env) || (!cartoonOpen(env) && !o.admin)) throw new ShortsError("cartoon_unknown", "Cartoon Channel Studio is not open yet", 404);
  const show = await readShow(sb, u, raw?.show?.id);
  const ids: string[] = [...new Set((Array.isArray(raw?.cast) ? raw.cast : []).map((x: any) => String(typeof x === "string" ? x : x?.id ?? "")).filter(Boolean) as string[])];
  if (!ids.length) throw new ShortsError("scene_cast_empty", show.cast.length ? "Pick who is in this scene" : "Add a character to your show first", 400);
  if (ids.length > CARTOON_LIMITS.scene_cast_max) throw new ShortsError("scene_cast_many", `Up to ${CARTOON_LIMITS.scene_cast_max} characters in one scene for now. Give the others their own scene.`, 400);
  const cast = ids.map((id) => { const c = show.cast.find((m) => m.id === id); if (!c) throw new ShortsError("scene_cast_unknown", "One of these characters is no longer in your show. Pick again.", 400); return c; });
  try { await ownRows(sb, u, cast.map((c) => c.asset_id)); }
  catch (e: any) { if (e instanceof ShortsError && e.code === "shorts_reference_unknown") throw new ShortsError("cast_picture_gone", "A character's picture is no longer in your library. Take that character out of the show and add it again.", 404); throw e; }
  // the episode: one of this show's own (the next scene of it), or a new one
  let episode = String(raw?.show?.episode ?? ""), scene = 1;
  if (episode) {
    const ep = UUID.test(episode) ? episodesOf(await showJobs(sb, u, [show.id])).find((e) => e.id === episode) : null;
    if (!ep) throw new ShortsError("episode_unknown", "That episode could not be found", 404);
    scene = ep.scenes.length + 1;
    if (scene > 20) throw new ShortsError("episode_full", "An episode has up to 20 scenes. Start the next episode.", 400);
  } else episode = randomUUID();
  return { format: show.look, cast: cast.map(({ id, name, describe, asset_id }) => ({ id, name, describe, asset_id })), show: { id: show.id, name: show.name, episode, scene } };
}

// ---------------------------------------------------------------------------------------------------
// The cast
// ---------------------------------------------------------------------------------------------------
/** The person's own picture joins the cast: looked at once by the same check own pictures get in AI Shorts (a real
 *  child, someone else's character and the like are refused with words), which also says what the picture shows. */
export async function addOwnMember(sb: SupabaseClient, d: OwnDeps, u: string, show: Show, raw: any): Promise<Show> {
  room(show.cast);
  const name = memberName(raw?.name, show.cast), asset_id = String(raw?.asset_id ?? "");
  if (!UUID.test(asset_id)) throw new ShortsError("shorts_reference_unknown", "That picture could not be found. Pick it again.", 400);
  if (show.cast.some((c) => c.asset_id === asset_id)) throw new ShortsError("cast_picture_taken", "That picture is already a character in this show.", 400);
  const [ref] = await ownReferences(sb, d, u, [asset_id]);
  const typed = words(raw?.describe, CARTOON_LIMITS.describe_max);
  const describe = typed.length >= CARTOON_LIMITS.describe_min ? typed : ref.shows;
  if (!describe) throw new ShortsError("cast_describe_short", "Describe your character: what they are, their colours, what they wear", 400);
  return writeCast(sb, show, [...show.cast, { id: randomUUID(), name, describe, asset_id, drawn: false, job_id: null, added_at: new Date().toISOString() }]);
}

/** The price and the request of a drawn cast member: `{ show_id, name, describe }`. Screened before the price. */
export async function quoteCast(sb: SupabaseClient, u: string, raw: any, plans: PlanLike[], o: { admin: boolean; env?: Env; deps?: ShortsDeps }) {
  const env = o.env ?? process.env, deps: ShortsDeps = { env, ...(o.deps ?? {}) };
  if (!cartoonEnabled(env) || (!cartoonOpen(env) && !o.admin)) throw new ShortsError("cartoon_unknown", "Cartoon Channel Studio is not open yet", 404);
  const show = await readShow(sb, u, raw?.show_id);
  room(show.cast);
  const name = memberName(raw?.name, show.cast), describe = memberDescribe(raw?.describe);
  // the same screen an AI Shorts character gets (someone else's character, a real person and the like)
  const asInput: ShortsInput = { format: show.look, idea: `A new character joins the show: ${describe}`.slice(0, 400), seconds: formatOf(show.look)!.lengths[0], speed: "standard", character: { describe, asset_id: null } };
  await screenIdea(deps, asInput, u);
  const usd = CHARACTER_USD, floor = creditValueFloor(plans), credits = creditsForCost(usd, floor);
  return { tool: "instrument" as const, credits,
    options: { endpoint: CAST_ENDPOINT, cartoon_cast: { show_id: show.id, look: show.look, name, describe }, look_title: `${name} · ${show.name}`, usd, cost_usd: usd, priced_by: "table" as const, units: 1, output: "image" as const, params: {}, inputs: {} },
    summary: `${name}, drawn for ${show.name} · about a minute · not charged if it cannot be drawn`, floor };
}

/** A finished drawing joins the cast: its picture goes into the library (once), and the member is written. Asking
 *  again for the same job changes nothing. */
export async function addDrawnMember(sb: SupabaseClient, u: string, show: Show, job: any, d: { env?: Env; log?: (l: string) => void } = {}): Promise<Show> {
  const c = job?.options?.cartoon_cast, out = ((job?.outputs ?? []) as any[]).find((o) => o?.kind === "image") ?? null;
  if (!c || c.show_id !== show.id || job.status !== "done" || !out?.key) throw new ShortsError("cast_drawing_unknown", "That drawing could not be found", 404);
  if (show.cast.some((m) => m.job_id === job.id)) return show;
  room(show.cast);
  let asset_id: string | null = out.asset_id && UUID.test(String(out.asset_id)) ? String(out.asset_id) : null;
  if (!asset_id) {
    const { promoteOutput } = await import("./studio-assistant.js");
    asset_id = await promoteOutput(sb, { env: d.env ?? process.env, log: d.log ?? (() => undefined) } as any, u, { ...job, outputs: [out] }, `${c.name} (${show.name})`);
    const outs = ((job.outputs ?? []) as any[]).map((o) => (o?.key === out.key ? { ...o, asset_id } : o));
    await sb.from("studio_jobs").update({ outputs: outs }).eq("id", job.id).eq("user_id", u);
  }
  // the name may have been taken while it was being drawn: the drawing still joins, numbered
  let name = String(c.name); for (let n = 2; show.cast.some((m) => m.name.toLowerCase() === name.toLowerCase()); n++) name = `${c.name} ${n}`.slice(0, CARTOON_LIMITS.member_name_max);
  return writeCast(sb, show, [...show.cast, { id: randomUUID(), name, describe: String(c.describe), asset_id, drawn: true, job_id: job.id, added_at: new Date().toISOString() }]);
}

type Hooks = { renew: (p: Record<string, any>) => Promise<void>; fail: (code: string, retry: boolean, detail?: unknown) => Promise<string> };
type CastDeps = ShortsDeps & { now?: () => number; join?: typeof addDrawnMember };
/** The job that draws one cast member: one picture in the show's look, on a plain background, kept as the job's output
 *  and put into the show's cast. The request is kept in the job's progress, so a restart does not pay twice. */
export async function runCastJob(sb: SupabaseClient, deps: CastDeps, job: any, h: Hooks): Promise<string> {
  const env = deps.env ?? process.env, log = deps.log ?? (() => undefined), sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))), now = deps.now ?? Date.now, fx = deps.fetch ?? fetch;
  try {
    const c = job.options?.cartoon_cast, f = formatOf(c?.look);
    if (!c?.describe || !f) throw new ShortsError("cast_request_unknown", "This character's request could not be read", 400);
    const p: any = job.progress ?? {};
    await h.renew({ stage: "character", note: `Drawing ${c.name}` });
    let q: { request_id: string; status_url: string; response_url: string } | null = p.request ?? null;
    if (!q) { q = await falSubmit(fx, env, CHARACTER_ENDPOINT, characterBody(characterPrompt(f, c.describe))); await h.renew({ request: q }); }
    let res: any = null; const t0 = now();
    for (;;) { if (now() - t0 > 10 * 60_000) throw new RecastError("recast_timeout"); const r = await falPoll(fx, env, q); if (r.state === "done") { res = r.result; break; } await sleep(3000); }
    const url = res?.images?.[0]?.url; if (!url) throw new RecastError("recast_failed", "no character picture came back");
    const img = await fx(url); if (!img.ok) throw new RecastError("recast_failed", `character download ${img.status}`, true);
    const key = `${job.user_id}/${job.id}/${job.lease_token}/1.jpg`;
    const up = await sb.storage.from("studio-outputs").upload(key, Buffer.from(await img.arrayBuffer()), { contentType: "image/jpeg", upsert: true });
    if (up.error) throw up.error;
    recordCost({ job_id: job.id, user_id: job.user_id ?? null, tool: "instrument", provider: "fal", product: CHARACTER_ENDPOINT, source: "cartoon_cast", units: { images: 1 }, usd: CHARACTER_USD, basis: "list", ref: `fal:${q.request_id}`, note: "Cartoon Channel Studio cast member" });
    const outputs = [{ index: 1, key, poster_key: key, kind: "image", tool: "instrument", endpoint: CAST_ENDPOINT, title: c.name, character: c.describe, show_id: c.show_id }];
    const done = await sb.rpc("studio_complete", { p_job: job.id, p_token: job.lease_token, p_outputs: outputs, p_credits_charged: job.credits_reserved });
    if (done.error) return "completion_unconfirmed";
    // into the cast. A miss here loses nothing: the page adds a finished drawing itself (POST .../cast { job_id })
    try { await (deps.join ?? addDrawnMember)(sb, job.user_id, await readShow(sb, job.user_id, c.show_id), { ...job, status: "done", outputs }, { env, log }); }
    catch (e: any) { log(`[cartoon] drawing not joined ${JSON.stringify({ job: job.id, show: c.show_id, error: String(e?.message ?? e).slice(0, 160) })}`); }
    log(`[cartoon] cast drawn ${JSON.stringify({ job: job.id, show: c.show_id })}`);
    return "done";
  } catch (e: any) {
    const code = e instanceof ShortsError || e instanceof RecastError ? e.code : "cartoon_failed";
    const retry = e instanceof RecastError ? !!e.retry : e instanceof ShortsError ? e.retry : false;
    log(`[cartoon] cast failed ${JSON.stringify({ job: job.id, code, error: String(e?.message ?? e).slice(0, 300) })}`);
    return h.fail(code, retry, e);
  }
}

// ---------------------------------------------------------------------------------------------------
// The editing room: the episode's scenes on one Editing Studios timeline
// ---------------------------------------------------------------------------------------------------
/** The Editing Studios project of an episode: opened from its first scene, with every later finished scene joined at
 *  the end in order. A scene already in the project is not added twice, so this is also how a new scene reaches an
 *  episode that was edited before. Each scene's film is brought into the library on the way (once). */
export type RoomDeps = { env?: Env; log?: (l: string) => void; /** a film's width, height and frames a second */ dims?: (bytes: Buffer) => Promise<{ width: number; height: number; fps: number | null }> };
/** The editor joins a library film only when it knows its size (composition.ts add_video), and a film that came from a
 *  job has none recorded: it is measured once here and written on the library file. */
async function sized(sb: SupabaseClient, u: string, assetId: string, d: RoomDeps): Promise<void> {
  const r = await sb.from("studio_assets").select("id,object_key,probe").eq("id", assetId).eq("user_id", u).maybeSingle();
  const a: any = r.data;
  if (r.error || !a?.object_key) throw r.error ?? new ShortsError("episode_scene_gone", "One of this episode's scenes is no longer in your library", 404);
  if (Number(a.probe?.width) > 0 && Number(a.probe?.height) > 0) return;
  const dl = await sb.storage.from("studio-uploads").download(a.object_key);
  if (dl.error || !dl.data) throw dl.error ?? new ShortsError("episode_scene_gone", "One of this episode's scenes could not be read", 404);
  const m = await (d.dims ?? measure)(Buffer.from(await dl.data.arrayBuffer()));
  if (!(m.width > 0 && m.height > 0)) throw new ShortsError("episode_scene_unread", "One of this episode's scenes could not be read", 422);
  const up = await sb.from("studio_assets").update({ probe: { ...(a.probe ?? {}), width: m.width, height: m.height, ...(m.fps ? { fps: m.fps } : {}) } }).eq("id", assetId).eq("user_id", u);
  if (up.error) throw up.error;
}
async function measure(bytes: Buffer): Promise<{ width: number; height: number; fps: number | null }> {
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises"); const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
  const { command } = await import("./video-render.js");
  const dir = await mkdtemp(join(tmpdir(), "cartoon-room-"));
  try {
    const f = join(dir, "v.mp4"); await writeFile(f, bytes);
    const j = JSON.parse((await command("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,r_frame_rate", "-of", "json", f], undefined, 60_000)).toString());
    const st = j?.streams?.[0] ?? {}, [n, den] = String(st.r_frame_rate ?? "").split("/").map(Number);
    return { width: Number(st.width) || 0, height: Number(st.height) || 0, fps: n > 0 && den > 0 ? Math.round((n / den) * 100) / 100 : null };
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}

export async function openEpisode(sb: SupabaseClient, u: string, showId: string, episodeId: string, d: RoomDeps = {}): Promise<{ project_id: string; scenes: number; added: number }> {
  const show = await readShow(sb, u, showId);
  const jobs = await showJobs(sb, u, [show.id]);
  const ep = episodesOf(jobs).find((e) => e.id === episodeId);
  const made = (ep?.scenes ?? []).filter((s) => s.status === "done" && s.key);
  if (!made.length) throw new ShortsError("episode_unmade", "This episode has no finished scene yet", 409);
  const assets: string[] = [];
  for (const s of made) {
    let id = s.asset_id;
    if (!id) {
      const job = jobs.find((j) => j.id === s.job_id), out = ((job.outputs ?? []) as any[]).find((o) => o?.key === s.key);
      const { promoteOutput } = await import("./studio-assistant.js");
      id = await promoteOutput(sb, { env: d.env ?? process.env, log: d.log ?? (() => undefined) } as any, u, { ...job, outputs: [out] }, `${show.name} - ${s.title ?? `scene ${s.scene}`}`);
      const outs = ((job.outputs ?? []) as any[]).map((o) => (o?.key === s.key ? { ...o, asset_id: id } : o));
      await sb.from("studio_jobs").update({ outputs: outs }).eq("id", job.id).eq("user_id", u);
      job.outputs = outs;
    }
    await sized(sb, u, id!, d);
    assets.push(id!);
  }
  const { openForAsset, addLibraryMedia } = await import("./studios-open.js");
  const { apply, libMedia, mainTrack } = await import("./composition.js");
  const project_id = await openForAsset(sb, u, assets[0]);
  if (assets.length === 1) return { project_id, scenes: 1, added: 0 };
  const { compositionOf } = await import("./studio-studios.js");
  const row = await sb.from("studio_projects").select("id,composition,doc,composition_rev").eq("id", project_id).eq("user_id", u).maybeSingle();
  if (row.error || !row.data) throw row.error ?? new ShortsError("episode_project_gone", "The editing room could not be opened. Try again.", 500, true);
  let comp = compositionOf(row.data as any), added = 0;
  for (const a of assets.slice(1)) {
    if (comp.media[libMedia(a)]) continue;
    const r = await addLibraryMedia(sb, u, comp, a);
    const next = apply(r.comp, { op: "add_video", media: r.media_id } as any);
    if (mainTrack(next).items.length <= mainTrack(comp).items.length) throw new ShortsError("episode_scene_unjoined", "One of this episode's scenes could not be joined in the editing room. Try again.", 500, true);
    comp = next; added += 1;
  }
  if (added) {
    const rev = Number((row.data as any).composition_rev) || 0;
    const up = await sb.from("studio_projects").update({ composition: comp, composition_rev: rev + 1, updated_at: new Date().toISOString() }).eq("id", project_id).eq("user_id", u).eq("composition_rev", rev).select("id").maybeSingle();
    if (up.error) throw up.error;
    if (!up.data) throw new ShortsError("episode_project_busy", "This episode is being edited somewhere else. Close it there and try again.", 409);
  }
  return { project_id, scenes: assets.length, added };
}

// ---------------------------------------------------------------------------------------------------
// What the page is told, and the routes
// ---------------------------------------------------------------------------------------------------
export function cartoonConfig() {
  return { name: "Cartoon Channel Studio", limits: CARTOON_LIMITS,
    looks: CARTOON_LOOKS.map((id) => { const f = formatOf(id)!; return { id, name: f.name, line: f.line, lengths: f.lengths }; }),
    cast_note: "A pet, a toy or a character you drew can join the cast from your own picture. A photo of a person must be of an adult who agreed to appear." };
}

/** A show as the page gets it: its cast with a picture address each, and its episodes. */
async function viewShow(sb: SupabaseClient, show: Show, jobs: any[]) {
  const ids = show.cast.map((c) => c.asset_id);
  const rows = ids.length ? ((await sb.from("studio_assets").select("id,object_key,status").eq("user_id", show.user_id).in("id", ids)).data ?? []) as any[] : [];
  const cast = await Promise.all(show.cast.map(async (c) => {
    const a = rows.find((r) => r.id === c.asset_id), ok = a && a.status === "ready" && a.object_key;
    const s = ok ? await sb.storage.from("studio-uploads").createSignedUrl(a.object_key, 7200) : null;
    return { ...c, picture: s?.data?.signedUrl ?? null, gone: !ok };
  }));
  return { id: show.id, name: show.name, look: show.look, cast, episodes: episodesOf(jobs.filter((j) => showOf(j)?.id === show.id)), created_at: show.created_at, updated_at: show.updated_at };
}

export function registerCartoon(app: Express, sbFn: () => SupabaseClient, deps: OwnDeps = {}) {
  const env = deps.env ?? process.env, log = deps.log ?? ((s: string) => console.log(s));
  const gate = async (req: any, res: any): Promise<string | null> => {
    const u = req.auth && "user_id" in req.auth ? req.auth.user_id : null;
    if (!u) { res.status(401).json({ error: "unauthorized" }); return null; }
    if (!cartoonEnabled(env)) { res.status(503).json({ error: "tool_not_open", detail: "Cartoon Channel Studio is not switched on yet" }); return null; }
    if (!cartoonOpen(env) && !(await (await import("./studio-admin-auth.js")).isStudioAdmin(req, sbFn(), env))) { res.status(503).json({ error: "tool_not_open", detail: "Cartoon Channel Studio opens soon" }); return null; }
    return u;
  };
  const fail = (res: any, e: any, where: string) => {
    if (e instanceof ShortsError) return res.status(e.status).json({ error: e.code, detail: e.message });
    log(`[cartoon] ${where} ${String(e?.message ?? e).slice(0, 200)}`); res.status(500).json({ error: "internal_error", detail: "That did not work just now. Try again in a moment." });
  };
  const one = async (sb: SupabaseClient, u: string, show: Show) => viewShow(sb, show, await showJobs(sb, u, [show.id]));

  app.get("/api/studio/cartoon", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn();
      const r = await sb.from("studio_shows").select(COLS).eq("user_id", u).eq("state", "live").order("updated_at", { ascending: false }).limit(CARTOON_LIMITS.shows_max);
      if (r.error) throw r.error;
      const shows = ((r.data ?? []) as any[]).map((s) => ({ ...s, cast: Array.isArray(s.cast) ? s.cast : [] })) as Show[];
      const jobs = await showJobs(sb, u, shows.map((s) => s.id));
      res.json({ ...cartoonConfig(), open: cartoonOpen(env), shows: await Promise.all(shows.map((s) => viewShow(sb, s, jobs))) });
    } catch (e) { fail(res, e, "list"); }
  });

  app.post("/api/studio/cartoon/shows", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn(), name = showName(req.body?.name), look = showLook(req.body?.look);
      const n = await sb.from("studio_shows").select("id").eq("user_id", u).eq("state", "live").limit(CARTOON_LIMITS.shows_max + 1);
      if ((n.data ?? []).length >= CARTOON_LIMITS.shows_max) throw new ShortsError("shows_full", `You can keep up to ${CARTOON_LIMITS.shows_max} shows. Delete one to start another.`, 400);
      const ins = await sb.from("studio_shows").insert({ user_id: u, name, look, cast: [] }).select(COLS).maybeSingle();
      if (ins.error || !ins.data) throw ins.error ?? new Error("show not made");
      res.status(201).json({ show: await viewShow(sb, { ...(ins.data as any), cast: [] }, []) });
    } catch (e) { fail(res, e, "make"); }
  });

  app.patch("/api/studio/cartoon/shows/:id", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn(), show = await readShow(sb, u, req.params.id), name = showName(req.body?.name);
      const up = await sb.from("studio_shows").update({ name, updated_at: new Date().toISOString() }).eq("id", show.id).eq("user_id", u);
      if (up.error) throw up.error;
      res.json({ show: await one(sb, u, { ...show, name }) });
    } catch (e) { fail(res, e, "rename"); }
  });

  // a deleted show leaves its episodes where they are: every scene is still one of the person's Shorts
  app.delete("/api/studio/cartoon/shows/:id", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn(), show = await readShow(sb, u, req.params.id);
      const up = await sb.from("studio_shows").update({ state: "removed", updated_at: new Date().toISOString() }).eq("id", show.id).eq("user_id", u);
      if (up.error) throw up.error;
      res.json({ ok: true });
    } catch (e) { fail(res, e, "delete"); }
  });

  // the cast: the person's own picture ({ name, asset_id, describe? }), or a finished drawing ({ job_id })
  app.post("/api/studio/cartoon/shows/:id/cast", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn(), show = await readShow(sb, u, req.params.id);
      if (req.body?.job_id != null) {
        const j = UUID.test(String(req.body.job_id)) ? await sb.from("studio_jobs").select("id,user_id,tool,status,options,progress,outputs").eq("id", String(req.body.job_id)).eq("user_id", u).maybeSingle() : { data: null, error: null };
        if (j.error) throw j.error;
        return res.json({ show: await one(sb, u, await addDrawnMember(sb, u, show, j.data, { env, log })) });
      }
      res.json({ show: await one(sb, u, await addOwnMember(sb, { ...deps, env, log }, u, show, req.body)) });
    } catch (e) { fail(res, e, "cast"); }
  });

  // taken out of the cast: earlier episodes keep it (their scenes are films already), new scenes cannot pick it
  app.delete("/api/studio/cartoon/shows/:id/cast/:member", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn(), show = await readShow(sb, u, req.params.id);
      if (!show.cast.some((c) => c.id === req.params.member)) throw new ShortsError("cast_unknown", "That character is not in this show", 404);
      res.json({ show: await one(sb, u, await writeCast(sb, show, show.cast.filter((c) => c.id !== req.params.member))) });
    } catch (e) { fail(res, e, "cast out"); }
  });

  app.post("/api/studio/cartoon/shows/:id/episodes/:episode/edit", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try { res.json(await openEpisode(sbFn(), u, req.params.id, String(req.params.episode), { env, log })); }
    catch (e: any) { if (e?.code && e?.status && !(e instanceof ShortsError)) return res.status(e.status).json({ error: e.code, detail: e.message }); fail(res, e, "edit"); }
  });
}
