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
import { command } from "./video-render.js";
import { CHARACTER_ENDPOINT, CHARACTER_USD, ENGINES, ShortsError, TECHNIQUES, TECHNIQUE_LINES, askModel, characterBody, characterPrompt, memoryText, screenIdea, shortsCredits, type BibleCharacter, type SceneMemory, type ShortsAspect, type ShortsDeps, type ShortsInput, type ShowBible } from "./studio-shorts.js";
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
/** A cast member drawn in the look of the person's own picture (SEKAI own look): Seedream 5.5 edit, the same list price. */
export const CAST_STYLE_EDIT_ENDPOINT = "bytedance/seedream/v5.5/edit";
/** A scene's lengths and shapes (owner, Dec 10 2026: "default to 15 seconds, and in addition, offer 30"; "two options,
 *  the 9:16 ... or horizontal ... to make a full episode ... for long form content. Default will be 9:16"). The first of
 *  each is the default. The engine films up to 30 s in one take, in either shape. */
export const CARTOON_LENGTHS = [15, 30];
export const CARTOON_ASPECTS: ShortsAspect[] = ["9:16", "16:9"];
/** Six in a cast; three in one scene until more is tested (two held in the engine test, docs/shorts-studio/BAKEOFF.md). */
// (owner, Dec 21 2026: "lets figure this out without users needing to delete any characters") a show keeps its six;
// the one-off films' characters (every copy and picture lands there, four at most in a film) hold far more
// (owner, Dec 26 2026: "increase the limit of characters per show ... a hard rule 50") an anime show holds 50; a Cartoon
// show keeps its six
export const CARTOON_LIMITS = { name_min: 2, name_max: 40, shows_max: 20, cast_max: 6, anime_cast_max: 50, oneoff_cast_max: 100, scene_cast_max: 3, member_name_max: 24, describe_min: 12, describe_max: 300, /** SEKAI's own characters (300 until Dec 31 2026: one look in four was cut there without a word); a famous one keeps describe_max */ anime_describe_max: 2000 };

export type CastMember = { id: string; name: string; /** the character alone, in words a video model can draw from */ describe: string; /** SEKAI: `describe` is the person's own words, then what their picture shows */ both?: true; /** their own sheet: the same one from several sides in one picture, the front at the left (Dec 30 2026) */ views?: true; /** its picture in the person's library */ asset_id: string;
  /** drawn by us from the description (false: the person's own picture) */ drawn: boolean; /** the job that drew it */ job_id?: string | null; /** its number in a run that drew several (studio-show-make.ts) */ job_item?: number; added_at: string;
  /** how it sounds: a voice designed from its description, kept so it is the same in every scene (owner, Dec 11 2026:
   *  "consistent voice with each character"); absent until it is made */ voice?: CastVoice | null;
  /** the other voices made with it, to pick from instead */ voice_options?: CastVoice[];
  /** SEKAI's lobby: the character full body in its own pose on a dark stage (studio-outputs; studio-anime-pose.ts) */ pose_key?: string | null;
  /** someone else's character the person named (SEKAI, studio-anime-fan.ts): its usual name */ fan?: string | null;
  /** that character's own moves and forms, from its article (studio-anime-fan.ts canonCard) */ canon?: import("./studio-anime-fan.js").CanonCard | null;
  /** SEKAI: drawn from a photo of a real person, in this look (studio-anime-photo.ts) */ photo?: { asset_id: string; look: string | null; /** the person as a design (studio-anime-likeness.ts), and more photos of them */ design?: import("./studio-anime-likeness.js").Design; /** which of its drawings was tapped */ take?: string; more?: string[]; /** how often it was put right */ redone?: number } | null;
  /** SEKAI: the voice of a clip the person added (studio-anime-own-voice.ts) */ own_voice?: import("./studio-anime-own-voice.js").OwnVoice | null;
  /** how it acts: one trait shown by what it does, its running gag, maybe a catchphrase. Written for the whole cast at
   *  once so the characters are opposites (owner, Dec 11 2026, the story design), or the person's own words; absent
   *  until written */ personality?: string | null };
/** A character's voice: the full sample to listen to, and the first few seconds that go to the engine as reference audio. */
export type CastVoice = { key: string; ref_key: string; seconds: number; /** what it was made from */ describe: string; made_at: string };
export type Show = { id: string; user_id: string; name: string; look: CartoonLook; cast: CastMember[]; created_at: string; updated_at: string; /** the show bible (absent until written, and on a database without the column) */ bible?: ShowBible | null };
/** What a scene's job carries about its cast: enough to write it, film it and check it without reading the show again. */
export type SceneCast = Pick<CastMember, "id" | "name" | "describe" | "asset_id"> & { /** its voice's reference audio (storage key), when it has one */ voice?: string; /** how it acts */ personality?: string };
export type SceneShow = { id: string; name: string; /** the episode this scene belongs to */ episode: string; /** its number in the episode when it was asked for */ scene: number;
  /** where it stands in its episode: scenes are read in this order, so one can be put before or between others (absent on the first scenes ever made: their number) */ at?: number };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const words = (v: unknown, max: number) => String(v ?? "").replace(/\u0000/g, "").replace(/\s+/g, " ").trim().slice(0, max);
const BASE_COLS = "id,user_id,name,look,cast,created_at,updated_at";
// the bible column came with the full story pipeline (Dec 11 2026); until it exists a show is read without it, so this
// code may go live before or after its migration
let bibleColumn = true;
// the studio column came with Anime Studio (docs/anime/PLAN.md, Dec 15 2026): which studio a show belongs to, so Anime
// shows never appear in Cartoon. Until it exists every show is a Cartoon show.
let studioColumn = true;
const COLS = () => `${BASE_COLS}${bibleColumn ? ",bible" : ""}${studioColumn ? ",studio" : ""}`;
export type ShowStudio = "cartoon" | "anime";
/** The studio a show row belongs to (no column yet, or no value: Cartoon). */
export const studioOf = (row: any): ShowStudio => (row?.studio === "anime" ? "anime" : "cartoon");
/** One read of studio_shows, without the bible when the column is not there yet (Postgres 42703). */
async function showsRead<T>(run: (cols: string) => PromiseLike<{ data: T; error: any }>): Promise<{ data: T; error: any }> {
  const r = await run(COLS());
  const msg = String(r.error?.message ?? "");
  if (r.error && studioColumn && (r.error.code === "42703" || /does not exist|schema cache/.test(msg)) && /studio_shows\.studio\b|['"]studio['"]/.test(msg)) { studioColumn = false; return showsRead(run); }
  if (r.error && bibleColumn && (r.error.code === "42703" || /bible/.test(msg))) { bibleColumn = false; return showsRead(run); }
  return r;
}
export function forgetBibleColumn() { bibleColumn = true; studioColumn = true; }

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
export function memberDescribe(raw: unknown, /** more room, and what does not fit is said instead of cut (SEKAI) */ room?: number): string {
  if (room && words(raw, 100_000).length > room) throw new ShortsError("cast_describe_long", `How a character looks is up to ${room.toLocaleString("en-US")} characters. Shorten it a little.`, 400);
  const d = words(raw, room ?? CARTOON_LIMITS.describe_max);
  if (d.length < CARTOON_LIMITS.describe_min) throw new ShortsError("cast_describe_short", "Describe your character: what they are, their colours, what they wear", 400);
  return d;
}
/** A character drawn for one film only (UTSUSHI's New characters, Dec 21 2026): not one of the person's own, so it
 *  does not count toward the cast limit, and only the newest few are kept. */
export const filmOnly = (m: unknown) => !!(m as any)?.copied?.fresh;
/** The characters that count toward a cast's limit (the person's own, not film-only ones). */
export const counted = (cast: CastMember[]) => cast.filter((m) => !filmOnly(m));
export const FILM_ONLY_KEEP = 6;
/** How many characters a show holds: a Cartoon show six, an anime show 50 (Dec 26 2026), the one-off films' cast more
 *  still (Dec 21 2026). A new anime show has no series yet: its row says which studio it is. */
export const castMax = (show: (Pick<Show, "bible"> & { studio?: unknown }) | null | undefined) => ((show?.bible as any)?.oneoff === true ? CARTOON_LIMITS.oneoff_cast_max : show?.studio === "anime" || (show?.bible as any)?.anime ? CARTOON_LIMITS.anime_cast_max : CARTOON_LIMITS.cast_max);
const room = (show: Show) => { const max = castMax(show); if (counted(show.cast).length >= max) throw new ShortsError("cast_full", (show.bible as any)?.oneoff === true ? `You have ${max} characters in your one-off films. Take one out to add another.` : `A show has up to ${max} characters. Take one out to add another.`, 400); };

// ---------------------------------------------------------------------------------------------------
// Shows
// ---------------------------------------------------------------------------------------------------
export async function readShow(sb: SupabaseClient, u: string, id: unknown, studio: ShowStudio = "cartoon"): Promise<Show> {
  if (!UUID.test(String(id ?? ""))) throw new ShortsError("show_unknown", "That show could not be found", 404);
  const r = await showsRead((cols) => sb.from("studio_shows").select(cols).eq("id", String(id)).eq("user_id", u).eq("state", "live").maybeSingle());
  if (r.error) throw r.error;
  if (!r.data || studioOf(r.data) !== studio) throw new ShortsError("show_unknown", "That show could not be found", 404);
  return { ...(r.data as any), cast: Array.isArray((r.data as any).cast) ? (r.data as any).cast : [] } as Show;
}
const sameMember = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** What one change did to a cast (`before` as it was read, `after` as it should be), done to the cast as it is `now`:
 *  its new members join, the ones it took out go, and of a changed member only the fields it changed. */
export function mergeCast(before: CastMember[], after: CastMember[], now: CastMember[]): CastMember[] {
  const was = new Map(before.map((m) => [m.id, m])), is = new Map(after.map((m) => [m.id, m]));
  const kept = now.filter((m) => !was.has(m.id) || is.has(m.id)).map((m) => {
    const a: any = was.get(m.id), b: any = is.get(m.id);
    if (!a || !b || sameMember(a, b)) return m;
    const out: any = { ...m };
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) { if (sameMember(a[k], b[k])) continue; if (b[k] === undefined) delete out[k]; else out[k] = b[k]; }
    return out as CastMember;
  });
  for (const m of after) {
    // (the same drawing or picture joined meanwhile: once is enough; one drawing may give several looks, each its own picture)
    if (was.has(m.id) || kept.some((x) => x.id === m.id || (!!m.asset_id && x.asset_id === m.asset_id))) continue;
    let name = m.name; for (let n = 2; kept.some((x) => x.name.toLowerCase() === name.toLowerCase()); n++) name = `${m.name.replace(/ \d+$/, "")} ${n}`.slice(0, CARTOON_LIMITS.member_name_max);
    kept.push(name === m.name ? m : { ...m, name });
  }
  return kept;
}
/** Writes a show's cast. The cast is one list in one row, so it is written only on the version it was read from; when
 *  something else was saved in between, this change is done again on the newest one (Dec 24 2026, the owner's copy: six
 *  characters drawn at once, two pairs finished about a second apart, and each later one wrote the list it had read
 *  before the other joined: Lelouch and Saitama were drawn, charged and in no cast, and the page waited 12 minutes). */
export async function writeCast(sb: SupabaseClient, show: Show, cast: CastMember[]): Promise<Show> {
  let base = show, next = cast;
  for (let t = 0; t < 8; t++) {
    const r = await showsRead((cols) => { const q = sb.from("studio_shows").update({ cast: next, updated_at: new Date().toISOString() }).eq("id", show.id).eq("user_id", show.user_id); return (base.updated_at ? q.eq("updated_at", base.updated_at) : q).select(cols).maybeSingle(); });
    if (r.error) throw r.error;
    if (r.data || !base.updated_at) return { ...show, ...((r.data as any) ?? {}), cast: next };
    const n = await showsRead((cols) => sb.from("studio_shows").select(cols).eq("id", show.id).eq("user_id", show.user_id).maybeSingle());
    if (n.error) throw n.error;
    if (!n.data) throw new ShortsError("show_unknown", "That show could not be found", 404);
    base = { ...(n.data as any), cast: Array.isArray((n.data as any).cast) ? (n.data as any).cast : [] } as Show;
    next = mergeCast(show.cast, cast, base.cast);
  }
  throw new ShortsError("show_busy", "Your characters are being saved by something else. Try again in a moment.", 409, true);
}

// ---------------------------------------------------------------------------------------------------
// Episodes, read from the show's jobs
// ---------------------------------------------------------------------------------------------------
export type Scene = { job_id: string; status: string; scene: number; /** its place in the episode */ at: number; title: string | null; caption: string | null; /** what happens in it, shot by shot (the writer's own words) */ shots: string[];
  key: string | null; poster_key: string | null; seconds: number | null; asset_id: string | null; cast: string[]; note: string | null; created_at: string;
  /** the question it ended on, when it was written to end on one (a cliffhanger inside its episode) */ left_open?: string | null;
  /** its joke and how it ended, for the series memory (absent on scenes written before the full pipeline) */ technique?: string | null; gag?: string | null; ending?: string | null; said?: string | null };
export type Episode = { id: string; number: number; title: string; summary: string | null; /** the shape of its first scene, which every later scene keeps */ aspect: ShortsAspect; scenes: Scene[]; seconds: number; made: number; making: number; started_at: string };
const GONE = new Set(["failed", "canceled", "cancelled", "refunded", "deleted"]);
const showOf = (j: any): SceneShow | null => (j?.options?.shorts?.show?.id ? j.options.shorts.show : null);

/** A show's episodes from its jobs: grouped by the episode id each job carries, scenes in the order of their place
 *  (`at`; a scene made before places existed stands at its number), episodes numbered by when their first scene was
 *  made. A scene that failed is left out (it was refunded). */
export function episodesOf(jobs: any[]): Episode[] {
  const by = new Map<string, any[]>();
  for (const j of [...jobs].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))) {
    const s = showOf(j); if (!s?.episode || GONE.has(String(j.status))) continue;
    by.set(s.episode, [...(by.get(s.episode) ?? []), j]);
  }
  return [...by.entries()].map(([id, js], i) => {
    const placed = js.map((j, k) => { const s = showOf(j)!, at = Number(s.at); return { j, at: Number.isFinite(at) && at > 0 ? at : Number(s.scene) > 0 ? Number(s.scene) : k + 1 }; })
      .sort((a, b) => a.at - b.at || String(a.j.created_at).localeCompare(String(b.j.created_at)));
    const scenes: Scene[] = placed.map(({ j, at }, k) => {
      const out = j.status === "done" ? ((j.outputs ?? []) as any[]).find((o) => o?.kind === "video") ?? null : null, plan = j.progress?.plan ?? null;
      return { job_id: j.id, status: String(j.status), scene: k + 1, at, title: out?.title ?? plan?.title ?? null, caption: out?.caption ?? plan?.caption ?? null, shots: Array.isArray(plan?.shots) ? plan.shots.map(String) : [], key: out?.key ?? null, poster_key: out?.poster_key ?? null,
        seconds: out ? Number(out.duration) || null : Number(j.options?.shorts?.seconds) || null, asset_id: out?.asset_id ?? null, cast: ((j.options?.shorts?.cast ?? []) as SceneCast[]).map((c) => c.id), note: j.status === "done" ? null : j.progress?.note ?? null, created_at: String(j.created_at),
        left_open: plan?.spine?.ending === "cliffhanger" && plan.spine.last_beat ? String(plan.spine.last_beat) : null,
        technique: plan?.joke?.technique ? String(plan.joke.technique) : null, gag: plan?.joke?.gag ? String(plan.joke.gag) : null, ending: plan?.spine?.last_beat ? String(plan.spine.last_beat) : null, said: Array.isArray(plan?.lines) && plan.lines.length ? String(plan.lines[plan.lines.length - 1]?.text ?? "") || null : null };
    });
    const made = scenes.filter((s) => s.status === "done");
    return { id, number: i + 1, title: made[0]?.title ?? `Episode ${i + 1}`, summary: made[0]?.caption ?? null, aspect: js[0].options?.shorts?.aspect === "16:9" ? "16:9" : "9:16", scenes,
      seconds: Math.round(made.reduce((n, s) => n + (s.seconds ?? 0), 0) * 10) / 10, made: made.length, making: scenes.length - made.length, started_at: String(js[0].created_at) };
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

/** What the writer is told about the show so far: one line per earlier episode; the finished scenes of this episode
 *  that stand before this one (the last of them with how it ends, so this scene can pick up from there); and, for a
 *  scene put before or between others, what comes right after it. `not` is the job being written (a restart must not
 *  read itself). */
/** The series memory: the show's most recent finished scenes, oldest first, with the joke and the ending each used. */
export function memoryOf(eps: Episode[]): SceneMemory[] {
  return eps.flatMap((e) => e.scenes.filter((s) => s.status === "done")).sort((a, b) => a.created_at.localeCompare(b.created_at)).slice(-6)
    .map((s) => ({ title: s.title ?? "a scene", technique: s.technique ?? null, gag: s.gag ?? null, ending: s.ending ?? null, said: s.said ?? null }));
}
export async function storyOf(sb: SupabaseClient, u: string, show: SceneShow, not: string | null = null): Promise<{ before: string[]; scene: string[]; after: string[]; memory: SceneMemory[] }> {
  const eps = episodesOf((await showJobs(sb, u, [show.id])).filter((j) => j.id !== not));
  // the scene just before keeps how it ends, the scene just after how it opens: the new scene is written to meet both (owner,
  // Dec 10 2026: "when a scene is added it has to blend seamlessly to the scene after it - to look clean and smooth")
  const line = (s: Scene, end = false, open = false) => [s.title, s.caption].filter(Boolean).join(": ") + (end && s.shots.length ? ` (It ends: ${s.shots[s.shots.length - 1]})` : "") + (end && s.left_open ? ` (It left this open, for this scene to answer: ${s.left_open})` : "") + (open && s.shots.length ? ` (It opens: ${s.shots[0]})` : "");
  const before = eps.filter((e) => e.id !== show.episode && e.made).map((e) => `Episode ${e.number}, ${e.scenes.filter((s) => s.status === "done").map((s) => line(s)).join(" Then: ")}`);
  const mine = (eps.find((e) => e.id === show.episode)?.scenes ?? []).filter((s) => s.status === "done");
  const at = Number.isFinite(Number(show.at)) ? Number(show.at) : Infinity;
  const prior = mine.filter((s) => s.at < at), later = mine.filter((s) => s.at > at);
  return { before: before.slice(-12), scene: prior.map((s, i) => line(s, i === prior.length - 1)).slice(-6), after: later.slice(0, 2).map((s, i) => line(s, false, i === 0)), memory: memoryOf(eps) };
}

// ---------------------------------------------------------------------------------------------------
// A character's voice (owner, Dec 11 2026: characters that talk, "consistent voice with each character"; asked, they
// chose "made from its description" and the voice way only for scenes with lines). The voice test (CARTOON_CHANNEL_PLAN
// 14.5): a short sample of each voice given to Wan 3.0 as reference audio was "the best all around".
// ---------------------------------------------------------------------------------------------------
export const VOICE_LIMITS = { /** seconds of each sample the engine is given: five voices may share its 30 s */ ref_seconds: 6, per_hour: 20, sounds_max: 160 };
/** ElevenLabs voice design takes about 240 credits a call (measured Dec 11 2026); credits at the plan's rate (cost-overheads.ts). */
export const VOICE_USD = Math.round(240 * (99 / 500_000) * 10000) / 10000;
const VOICE_WRITER = [
  "You write the description ElevenLabs voice design gets, for one character of an original animated comedy. Answer with one short sentence only.",
  "Describe only how the voice sounds: pitch, energy, texture, pace and accent, in at most 30 words. Start with \"A\" and call it \"a cartoon voice for a ... character in an animated comedy\", naming what the character is (a fox, a penguin, a robot, a dragon, a woman).",
  "Never mention children, kids, babies, toddlers, a young age, school, or any real person, actor or existing character: the service refuses those. Say a character's size or cuteness with sound words, never with age words.",
  "Each character in a show must be told apart by ear: when you are given the voices the show already has, make this one clearly different from every one of them in at least two of pitch (high, middle, low), pace (quick, steady, slow) and texture (raspy, smooth, nasal, breathy, booming). Do not reach for high, bright and bubbly unless no other voice already sounds like that.",
  "When the person says how it should sound, follow that.",
].join("\n");
export const VOICE_SCHEMA = { type: "object", additionalProperties: false, required: ["voice"], properties: { voice: { type: "string" } } } as const;
const voicesAsked = new Map<string, number[]>();
export function forgetVoices() { voicesAsked.clear(); }
const HOUR = 3600_000;
/** The times still counted in the hour before `now`, oldest first. */
export const inTheHour = (times: number[] | undefined, now: number) => (times ?? []).filter((t) => now - t < HOUR);
/** When an hour's limit is full: what the limit is and when there is room again, true to the minute (Dec 30 2026:
 *  told only "try again later", a person who had used all 20 pressed 16 more times in five minutes). "Tries", because one
 *  press makes up to three voices. Short: the page shows it for 6.5 seconds. */
export function hourFull(times: number[], limit: number, now: number, more: string): string {
  const min = Math.max(1, Math.ceil((times[times.length - limit] + HOUR - now) / 60_000));
  return `You've used all ${limit} tries for this hour. You can ${more} in ${min} minute${min === 1 ? "" : "s"}.`;
}
export type VoiceDeps = ShortsDeps & { /** the voice writer's instructions (Anime Studio gives its genre's); default Cartoon's */ voiceWriter?: string; /** said after the hour's limit (Anime Studio: a film does not need a made voice; a Cartoon scene does) */ whenFull?: string; /** the voice service; tests give their own */ design?: (description: string) => Promise<Array<{ audio: Buffer; seconds: number }>>; trim?: (mp3: Buffer, seconds: number) => Promise<Buffer> };

/** Distinct voices for when no description can be written or the written one is refused (live Dec 11 2026: the writer's
 *  answer was cut off and a plain template naming "fox cub" and "penguin chick" was refused, so both characters were
 *  designed from one generic line). Picked by the character's place in the cast, so two characters never share one. */
export const VOICE_PRESETS = [
  "A bright, cheerful, slightly raspy cartoon voice for an animal character in an animated comedy, energetic and warm.",
  "A high-pitched, bubbly, playful cartoon voice for an animal character in an animated comedy, quick and giggly.",
  "A deep, slow, gentle cartoon voice for a big friendly creature in an animated comedy, warm and calm.",
  "A squeaky, excitable cartoon voice for a tiny creature in an animated comedy, fast and funny.",
  "A smooth, clear, confident cartoon voice for a hero character in an animated comedy, bright and friendly.",
  "A soft, dreamy, sing-song cartoon voice for a gentle character in an animated comedy, slow and kind.",
];
/** Three voices designed from a description (ElevenLabs text-to-voice); none when the service refuses the description. */
async function designVoices(d: VoiceDeps, description: string): Promise<Array<{ audio: Buffer; seconds: number }>> {
  const env = d.env ?? process.env, key = String(env.ELEVENLABS_API_KEY ?? "").trim();
  if (!key) throw new ShortsError("voice_off", "Voices are not switched on", 503);
  const r = await (d.fetch ?? fetch)("https://api.elevenlabs.io/v1/text-to-voice/design?output_format=mp3_44100_128", { method: "POST", headers: { "xi-api-key": key, "content-type": "application/json" },
    body: JSON.stringify({ voice_description: description, model_id: "eleven_multilingual_ttv_v2", auto_generate_text: true }), signal: AbortSignal.timeout(120_000) } as any);
  const b: any = await r.json().catch(() => null);
  const previews = Array.isArray(b?.previews) ? b.previews : [];
  if (!previews.length) (d.log ?? (() => undefined))(`[cartoon] voice design refused ${JSON.stringify({ status: r.status, why: String(b?.detail?.status ?? b?.detail?.message ?? "").slice(0, 80) })}`);
  return previews.slice(0, 3).map((p: any) => ({ audio: Buffer.from(String(p.audio_base_64 ?? ""), "base64"), seconds: Number(p.duration_secs) || 0 })).filter((p: any) => p.audio.length > 1000);
}
export async function trimMp3(mp3: Buffer, seconds: number): Promise<Buffer> {
  const { mkdtemp, writeFile, readFile, rm } = await import("node:fs/promises"), { tmpdir } = await import("node:os"), { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "cartoon-voice-"));
  try { await writeFile(join(dir, "a.mp3"), mp3); await command("ffmpeg", ["-v", "error", "-y", "-i", join(dir, "a.mp3"), "-t", String(seconds), "-c:a", "libmp3lame", "-b:a", "128k", join(dir, "b.mp3")], undefined, 60_000); return await readFile(join(dir, "b.mp3")); }
  finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}
/** Make a cast member's voice: a description written from the character (and how the person says it should sound),
 *  three voices designed from it, the first kept, the others offered. Free to the person; our cost is in the ledger. */
export async function makeVoice(sb: SupabaseClient, d: VoiceDeps, u: string, show: Show, memberId: string, raw: { sounds?: unknown } = {}, now = Date.now()): Promise<Show> {
  const m = show.cast.find((c) => c.id === memberId);
  if (!m) throw new ShortsError("member_unknown", "That character is no longer in your show", 404);
  const asked = inTheHour(voicesAsked.get(u), now);
  if (asked.length >= VOICE_LIMITS.per_hour) throw new ShortsError("voices_many", [hourFull(asked, VOICE_LIMITS.per_hour, now, "make another"), d.whenFull].filter(Boolean).join(" "), 429);
  voicesAsked.set(u, [...asked, now]);
  const sounds = String(raw?.sounds ?? "").replace(/\s+/g, " ").trim().slice(0, VOICE_LIMITS.sounds_max);
  const env = d.env ?? process.env;
  const preset = VOICE_PRESETS[Math.max(0, show.cast.findIndex((c) => c.id === m.id)) % VOICE_PRESETS.length];
  let written: string | null = null;
  // the voices the rest of the cast already has: this one is written to be told apart from them (owner, Dec 11 2026:
  // Finn's and Pip's first written voices were both "high, bright, bubbly, squeaky")
  const others = show.cast.filter((c) => c.id !== m.id && c.voice?.describe).map((c) => `${c.name}: ${c.voice!.describe}`);
  try {
    const out = await askModel(d, { model: env.STUDIO_CARTOON_IDEAS_MODEL || "claude-haiku-5-5", max_tokens: 3000 /* its thinking counts here: 600 cut 30 of 59 answers short, Dec 20-23 2026 */, system: d.voiceWriter ?? VOICE_WRITER, output_config: { format: { type: "json_schema", schema: VOICE_SCHEMA } },
      messages: [{ role: "user", content: `The character: ${m.describe}${m.personality ? `\nHow it acts: ${m.personality}` : ""}${sounds ? `\nHow the person says it should sound: ${sounds}` : ""}${others.length ? `\nThe voices the show already has, which this one must not sound like: ${others.join(" | ")}` : ""}` }] }, "cartoon_voice", u, { attempt_ms: 30_000 });
    const v = String(out?.voice ?? "").replace(/\s+/g, " ").trim(); if (v.length >= 12) written = v.slice(0, 300);
  } catch (e: any) { (d.log ?? (() => undefined))(`[cartoon] voice description not written ${JSON.stringify({ member: m.id, error: String(e?.message ?? e).slice(0, 120) })}`); }
  let made: Array<{ audio: Buffer; seconds: number }> = [], description = "";
  for (const t of [written, preset].filter(Boolean) as string[]) { made = await (d.design ?? ((x: string) => designVoices(d, x)))(t); if (made.length) { description = t; break; } }
  if (!made.length) throw new ShortsError("voice_failed", "No voice came back just now. Try again, or say how it should sound in other words.", 502, true);
  const stamp = new Date(now).toISOString().replace(/[^0-9]/g, "").slice(0, 14), at = new Date(now).toISOString();
  const options: CastVoice[] = [];
  for (const [i, v] of made.entries()) {
    const key = `${u}/cartoon/${show.id}/${m.id}/voice-${stamp}-${i}.mp3`, ref_key = key.replace(/\.mp3$/, "-ref.mp3");
    const ref = await (d.trim ?? trimMp3)(v.audio, VOICE_LIMITS.ref_seconds);
    for (const [k, b] of [[key, v.audio], [ref_key, ref]] as const) { const up = await sb.storage.from("studio-outputs").upload(k, b, { contentType: "audio/mpeg", upsert: true }); if (up.error) throw up.error; }
    options.push({ key, ref_key, seconds: Math.round(v.seconds * 10) / 10, describe: description, made_at: at });
  }
  recordCost({ job_id: null, user_id: u, tool: "instrument", provider: "elevenlabs", product: "text-to-voice design", source: "cartoon_voice", units: { voices: made.length }, usd: VOICE_USD, basis: "list", note: `Cartoon Channel Studio voice for ${m.name}` });
  return writeCast(sb, show, show.cast.map((c) => (c.id === m.id ? { ...c, voice: options[0], voice_options: options } : c)));
}
/** Keep another of the voices made with it. */
export async function pickVoice(sb: SupabaseClient, u: string, show: Show, memberId: string, n: unknown): Promise<Show> {
  const m = show.cast.find((c) => c.id === memberId), k = Number(n);
  if (!m) throw new ShortsError("member_unknown", "That character is no longer in your show", 404);
  const v = m.voice_options?.[k]; if (!Number.isInteger(k) || !v) throw new ShortsError("voice_unknown", "That voice could not be found. Make a new one.", 400);
  return writeCast(sb, show, show.cast.map((c) => (c.id === m.id ? { ...c, voice: v } : c)));
}

// ---------------------------------------------------------------------------------------------------
// How a scene meets the scenes either side of it (owner, Dec 10 2026: "blend seamlessly ... clean and smooth")
// ---------------------------------------------------------------------------------------------------
/** frames: the engine starts on the scene before's last frame (and ends on the scene after's first, when there is one):
 *  the cut does not show (join test, CARTOON_CHANNEL_PLAN 13.10: 0.99 similarity at both cuts). The engine takes either
 *  frames or reference pictures, so this is only for a scene whose cast were all in the scene before: they come from
 *  that frame. reference: the neighbours' frames go to the engine as more reference pictures beside the cast's (a scene
 *  put before the first, or one with a character the scene before did not have): close, not invisible (0.89 to 0.92).
 *  cast: no neighbour, as before. */
export type JoinWay = "frames" | "reference" | "cast";
export type SceneJoin = { way: JoinWay; before: { job_id: string; key: string } | null; after: { job_id: string; key: string } | null };
export function joinWay(before: Pick<Scene, "job_id" | "key" | "cast"> | null, after: Pick<Scene, "job_id" | "key"> | null, cast: string[], o: { /** a scene with lines: its voices go as reference audio, which the frames way cannot take */ talk?: boolean } = {}): SceneJoin {
  const b = before?.key ? { job_id: before.job_id, key: before.key } : null, a = after?.key ? { job_id: after.job_id, key: after.key } : null;
  if (!o.talk && b && cast.length && cast.every((id) => (before!.cast ?? []).includes(id))) return { way: "frames", before: b, after: a };
  if (b || a) return { way: "reference", before: b, after: a };
  return { way: "cast", before: null, after: null };
}
/** The finished scenes right before and right after a scene's place in its episode. */
export async function joinOf(sb: SupabaseClient, u: string, show: SceneShow, cast: string[], not: string | null = null, o: { talk?: boolean } = {}): Promise<SceneJoin> {
  const eps = episodesOf((await showJobs(sb, u, [show.id])).filter((j) => j.id !== not));
  const mine = (eps.find((e) => e.id === show.episode)?.scenes ?? []).filter((s) => s.status === "done" && s.key);
  const at = Number.isFinite(Number(show.at)) ? Number(show.at) : Infinity;
  return joinWay(mine.filter((s) => s.at < at).pop() ?? null, mine.find((s) => s.at > at) ?? null, cast, o);
}

// ---------------------------------------------------------------------------------------------------
// A scene: what studio-shorts-run.ts's quote turns the page's request into
// ---------------------------------------------------------------------------------------------------
/** The show, the cast members picked, the episode and the place in it, for one scene's request:
 *  `{ show: { id, episode?, after? }, cast: [ids], aspect? }`. `after` is the scene this one follows (its job id), or
 *  "start" for before the first; without it the scene goes at the end. A new episode takes the shape asked for; a
 *  scene of an episode takes its episode's (owner: "locked to the original dimensions of the first scene to promote
 *  consistency"). Every picture is read from the library again (one may have been deleted since it joined the cast). */
export async function sceneOf(sb: SupabaseClient, u: string, raw: any, o: { admin: boolean; env?: Env; /** given: characters without a personality get one first (free; one small ask for the cast), then the bible's missing parts */ d?: ShortsDeps }): Promise<{ format: CartoonLook; cast: SceneCast[]; show: SceneShow; aspect: ShortsAspect; lengths: number[]; bible: ShowBible | null }> {
  const env = o.env ?? process.env;
  if (!cartoonEnabled(env) || (!cartoonOpen(env) && !o.admin)) throw new ShortsError("cartoon_unknown", "Cartoon Channel Studio is not open yet", 404);
  let show = await readShow(sb, u, raw?.show?.id);
  if (o.d) show = await writePersonalities(sb, { ...o.d, env }, u, show);
  if (o.d && formatOf(show.look)?.shots === "story") show = await writeBible(sb, { ...o.d, env }, u, show);
  const ids: string[] = [...new Set((Array.isArray(raw?.cast) ? raw.cast : []).map((x: any) => String(typeof x === "string" ? x : x?.id ?? "")).filter(Boolean) as string[])];
  if (!ids.length) throw new ShortsError("scene_cast_empty", show.cast.length ? "Pick who is in this scene" : "Add a character to your show first", 400);
  if (ids.length > CARTOON_LIMITS.scene_cast_max) throw new ShortsError("scene_cast_many", `Up to ${CARTOON_LIMITS.scene_cast_max} characters in one scene for now. Give the others their own scene.`, 400);
  const cast = ids.map((id) => { const c = show.cast.find((m) => m.id === id); if (!c) throw new ShortsError("scene_cast_unknown", "One of these characters is no longer in your show. Pick again.", 400); return c; });
  try { await ownRows(sb, u, cast.map((c) => c.asset_id)); }
  catch (e: any) { if (e instanceof ShortsError && e.code === "shorts_reference_unknown") throw new ShortsError("cast_picture_gone", "A character's picture is no longer in your library. Take that character out of the show and add it again.", 404); throw e; }
  // the episode: one of this show's own (a scene more for it, at the place asked for), or a new one
  let episode = String(raw?.show?.episode ?? ""), scene = 1, at = 1, aspect: ShortsAspect = raw?.aspect === "16:9" ? "16:9" : "9:16";
  if (episode) {
    const ep = UUID.test(episode) ? episodesOf(await showJobs(sb, u, [show.id])).find((e) => e.id === episode) : null;
    if (!ep) throw new ShortsError("episode_unknown", "That episode could not be found", 404);
    if (ep.scenes.length >= 20) throw new ShortsError("episode_full", "An episode has up to 20 scenes. Start the next episode.", 400);
    aspect = ep.aspect;
    const after = raw?.show?.after == null || raw.show.after === "" ? null : String(raw.show.after), last = ep.scenes[ep.scenes.length - 1];
    if (after === "start") { at = ep.scenes[0].at / 2; scene = 1; }
    else if (after) {
      const k = ep.scenes.findIndex((s) => s.job_id === after);
      if (k < 0) throw new ShortsError("scene_place_unknown", "The scene to put this one after could not be found. Add it at the end instead.", 404);
      const next = ep.scenes[k + 1];
      at = next ? (ep.scenes[k].at + next.at) / 2 : ep.scenes[k].at + 1; scene = k + 2;
    } else { at = last.at + 1; scene = ep.scenes.length + 1; }
  } else episode = randomUUID();
  return { format: show.look, cast: cast.map(({ id, name, describe, asset_id, voice, personality }) => ({ id, name, describe, asset_id, ...(voice?.ref_key ? { voice: voice.ref_key } : {}), ...(personality ? { personality } : {}) })), show: { id: show.id, name: show.name, episode, scene, at }, aspect, lengths: CARTOON_LENGTHS, bible: sceneBible(show, ids) };
}

// ---------------------------------------------------------------------------------------------------
// "Magic next": what could happen next, from what already happened
// ---------------------------------------------------------------------------------------------------
export const IDEAS_SYSTEM = [
  "You are the pitch room of someone's own cartoon show. You are given the show's characters (how each looks and how each acts, and the show bible when there is one), what happened in its earlier episodes, what jokes recent scenes used, and, when a scene is being added, what has happened in that episode so far. You pitch five ideas for what happens next; the person is shown the best three.",
  "Each idea is ONE line of at most 150 characters, in plain words, said the way a person would type it, with the characters' names, shaped as a want and what goes wrong: who wants what, BUT what stands in the way (for example \"Finn wants the tallest snow tower ever, but it keeps leaning toward Pip\"). No numbering, no quotes, no camera words.",
  "The trouble comes from who the characters are: the show-off overdoes it, the worrier panics, the calm one is right at the worst moment. The want and the BUT are plain, real-world things a five-year-old understands (no magic unless the show is about magic). Small enough to tell in 15 to 30 seconds: one want, one problem.",
  `Each idea is built on a different comedy technique (or, for an action look, a different kind of big moment), named in \`technique\`: ${TECHNIQUES.map((t) => `${t} (${TECHNIQUE_LINES[t]})`).join("; ")}. \`from\` is whose flaw or want the trouble comes from, by name. Never the technique, the gag or the ending a recent scene used.`,
  "The five ideas go in five different directions, so the person has a real choice.",
  "For the next SCENE: a NEW problem caused by how the last scene ended (THEREFORE or BUT), not the same problem again and nothing already shown. When the last scene left a question open, the ideas answer it in different ways. If something comes after it, it must lead into that.",
  "For the next EPISODE: a new little story that the earlier episodes have not told, with the same characters; bring back something that worked before (a running gag, a catchphrase) where it fits.",
  "Fit the show's look: a comedy look gets gentle comedy where characters get embarrassed or messy, never hurt; an action look gets drama and action. Always fit for a children's cartoon: nothing frightening, cruel or violent. Only the show's own characters: never a character, name or place from a film, show, book, game or brand.",
].join("\n");
export const IDEAS_SCHEMA = { type: "object", additionalProperties: false, required: ["ideas"], properties: { ideas: { type: "array", items: { type: "object", additionalProperties: false, required: ["idea", "technique", "from"],
  properties: { idea: { type: "string" }, technique: { type: "string", enum: [...TECHNIQUES] }, from: { type: "string" } } } } } } as const;
const STOP = new Set("the a an and but to of in on at it its is with for his her their they he she wants want gets get up out into from that this so".split(" "));
const content = (t: string) => new Set(t.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)));
/** How alike two lines are, by the words that carry meaning (0 to 1). */
export function overlap(a: string, b: string): number { const x = content(a), y = content(b); if (!x.size || !y.size) return 0; let k = 0; for (const w of x) if (y.has(w)) k++; return k / Math.min(x.size, y.size); }
/** The pitch room's cut (STORY_PIPELINE_PLAN step 1): drop an idea that repeats an earlier scene's premise or another
 *  idea, or uses the technique the last scene used, then keep three, different techniques first. */
export function pickIdeas(pitched: Array<{ idea: string; technique: string | null }>, earlier: string[], memory: SceneMemory[], n = 3): Array<{ idea: string; technique: string | null }> {
  const last = memory[memory.length - 1]?.technique ?? null, kept: Array<{ idea: string; technique: string | null }> = [];
  const fresh = pitched.filter((p) => !earlier.some((e) => overlap(p.idea, e) >= 0.6));
  const pool = fresh.length >= n ? fresh : pitched;
  const rank = [...pool].sort((a, b) => Number(!!last && a.technique === last) - Number(!!last && b.technique === last));
  for (const p of rank) if (kept.length < n && !kept.some((k) => overlap(k.idea, p.idea) >= 0.6) && !kept.some((k) => k.technique && k.technique === p.technique)) kept.push(p);
  for (const p of rank) if (kept.length < n && !kept.includes(p)) kept.push(p);
  return kept;
}
const ideasKept = new Map<string, { at: number; ideas: string[]; techniques?: Array<string | null> }>(), ideasAsked = new Map<string, number[]>();
export function forgetIdeas() { ideasKept.clear(); ideasAsked.clear(); }
/** Three ideas for the next scene of an episode (at the place asked for) or for the next episode. Free for the person;
 *  one small ask of the text model each (kept ten minutes for the same question; `more` asks again). A person may
 *  ask 40 times an hour. */
export async function nextIdeas(sb: SupabaseClient, d: ShortsDeps, u: string, show: Show, raw: { episode?: unknown; after?: unknown; more?: unknown }, now = Date.now()): Promise<{ ideas: string[]; for: "scene" | "episode"; techniques?: Array<string | null> }> {
  const eps = episodesOf(await showJobs(sb, u, [show.id]));
  const ep = raw?.episode ? eps.find((e) => e.id === String(raw.episode)) ?? null : null;
  if (raw?.episode && !ep) throw new ShortsError("episode_unknown", "That episode could not be found", 404);
  const made = (ep?.scenes ?? []).filter((s) => s.status === "done");
  const after = raw?.after == null || raw.after === "" ? null : String(raw.after);
  const k = after === "start" ? -1 : after ? made.findIndex((s) => s.job_id === after) : made.length - 1;
  const prior = made.slice(0, k + 1), later = made.slice(k + 1);
  const key = `${u}|${show.id}|${ep?.id ?? "new"}|${after ?? ""}|${made.length}|${eps.length}|${show.cast.map((c) => c.id).join(",")}`;
  const kept = ideasKept.get(key);
  if (kept && !raw?.more && now - kept.at < 10 * 60_000) return { ideas: kept.ideas, for: ep ? "scene" : "episode", ...(kept.techniques ? { techniques: kept.techniques } : {}) };
  const asked = (ideasAsked.get(u) ?? []).filter((t) => now - t < 3600_000);
  if (asked.length >= 40) throw new ShortsError("ideas_many", "That is a lot of ideas for one hour. Type your own, or ask again later.", 429);
  ideasAsked.set(u, [...asked, now]);
  const line = (s: Scene) => [s.title, s.caption].filter(Boolean).join(": ");
  const f = formatOf(show.look)!;
  const message = [
    `The show: "${show.name}", in the look "${f.name}" (${f.line})`,
    `Its characters: ${show.cast.map((c) => `${c.name}, ${c.describe}${c.personality ? ` (how ${c.name} acts: ${c.personality})` : ""}`).join("; ") || "none yet"}.`,
    eps.filter((e) => e.id !== ep?.id && e.made).length ? `Earlier episodes: ${eps.filter((e) => e.id !== ep?.id && e.made).slice(-10).map((e) => `Episode ${e.number}, ${e.scenes.filter((s) => s.status === "done").map(line).join(" Then: ")}`).join(" | ")}` : "No earlier episodes.",
    ep ? (prior.length ? `This episode so far: ${prior.map(line).join(" Then: ")}.${prior[prior.length - 1].shots.length ? ` The last scene's shots: ${prior[prior.length - 1].shots.join(" / ")}` : ""}${prior[prior.length - 1].left_open ? ` It left this open: ${prior[prior.length - 1].left_open}` : ""}` : "This scene will be the first of its episode.") : null,
    ep && later.length ? `What comes right after the new scene: ${later.slice(0, 2).map(line).join(" Then: ")}.` : null,
    show.bible?.logline ? `The show bible: ${show.bible.logline} Tone: ${show.bible.tone} ${show.bible.characters.map((b) => { const c = show.cast.find((m) => m.id === b.id); return c ? `${c.name} wants ${b.want}; flaw: ${b.flaw}; sees the world as ${b.filter}.` : ""; }).join(" ")}${show.bible.banned.length ? ` Never in this show: ${show.bible.banned.join("; ")}.` : ""}` : null,
    memoryText(memoryOf(eps)),
    ep ? "Pitch five ideas for the next SCENE of this episode." : "Pitch five ideas for the next EPISODE.",
  ].filter(Boolean).join("\n\n");
  const env = d.env ?? process.env;
  const out = await askModel(d, { model: env.STUDIO_CARTOON_IDEAS_MODEL || "claude-haiku-5-5", max_tokens: 1500, system: IDEAS_SYSTEM, output_config: { format: { type: "json_schema", schema: IDEAS_SCHEMA } }, messages: [{ role: "user", content: message }] }, "cartoon_ideas", u, { attempt_ms: 45_000 });
  const clean = (x: unknown) => words(String(x ?? "").replace(/^[\s\d.)\-"“”]+|["“”]+$/g, ""), 200);
  const pitched = (Array.isArray(out?.ideas) ? out.ideas : []).map((x: any) => (typeof x === "string" ? { idea: clean(x), technique: null } : { idea: clean(x?.idea), technique: (TECHNIQUES as readonly string[]).includes(String(x?.technique)) ? String(x.technique) : null })).filter((x: any) => x.idea.length >= 8);
  const earlier = eps.flatMap((e) => e.scenes.filter((s) => s.status === "done").map(line)).filter(Boolean);
  const picked = pickIdeas(pitched, earlier, memoryOf(eps));
  const ideas = picked.map((p) => p.idea), techniques = picked.map((p) => p.technique);
  if (!ideas.length) throw new ShortsError("ideas_none", "No ideas came back just now. Type your own, or ask again.", 503, true);
  ideasKept.set(key, { at: now, ideas, techniques });
  return { ideas, for: ep ? "scene" : "episode", techniques };
}

// ---------------------------------------------------------------------------------------------------
// How each character acts (owner, Dec 11 2026, the story design: one trait each, the two opposites, a running gag).
// Written for the whole cast in one small ask, the ones already written kept as they are; free for the person.
// ---------------------------------------------------------------------------------------------------
export const PERSONALITY_LIMITS = { min: 8, max: 200, per_hour: 30 };
export const PERSONALITY_WRITER = [
  "You give the characters of an original animated show their personalities. For each character you are asked about, write ONE sentence of at most 25 words: its one main trait, said as how it acts and reacts (rushes in, plans everything, worries, shows off), and, only if it fits, a catchphrase of at most four words in quotes.",
  "Never write something that happens to the character every time (\"always falls\", \"always gets stuck\", \"always ends up in the snow\"): a trait shapes every story, a fixed outcome makes every story the same.",
  "The characters must be clear opposites of each other, so every scene has friction: the show-off and the deadpan, the worrier and the daredevil, the planner and the one who just jumps in. When some personalities are already given, keep them and make the new ones contrast with them.",
  "Fit the show's look: a comedy look gets comic traits; an action look (anime) gets dramatic ones. Kind at heart: never mean, cruel or frightening. Never a real person or any existing character, show or brand. Use the character's name.",
].join("\n");
export const PERSONALITY_SCHEMA = { type: "object", additionalProperties: false, required: ["characters"], properties: { characters: { type: "array", items: { type: "object", additionalProperties: false, required: ["name", "personality"], properties: { name: { type: "string" }, personality: { type: "string" } } } } } } as const;
const personalitiesAsked = new Map<string, number[]>();
export function forgetPersonalities() { personalitiesAsked.clear(); }
/** Every character without a personality gets one; a failed ask leaves them without (the scene is written as before). */
export async function writePersonalities(sb: SupabaseClient, d: ShortsDeps, u: string, show: Show, now = Date.now()): Promise<Show> {
  const missing = show.cast.filter((c) => !c.personality);
  if (!missing.length) return show;
  const asked = (personalitiesAsked.get(u) ?? []).filter((t) => now - t < 3600_000);
  if (asked.length >= PERSONALITY_LIMITS.per_hour) return show;
  personalitiesAsked.set(u, [...asked, now]);
  const env = d.env ?? process.env, f = formatOf(show.look)!;
  try {
    const out = await askModel(d, { model: env.STUDIO_CARTOON_IDEAS_MODEL || "claude-haiku-5-5", max_tokens: 2000, system: PERSONALITY_WRITER, output_config: { format: { type: "json_schema", schema: PERSONALITY_SCHEMA } },
      messages: [{ role: "user", content: [`The show: "${show.name}", in the look "${f.name}" (${f.line})`,
        `The characters: ${show.cast.map((c) => `${c.name}: ${c.describe}${c.personality ? ` (personality, keep it: ${c.personality})` : ""}`).join("; ")}.`,
        `Write the personality of: ${missing.map((c) => c.name).join(", ")}.`].join("\n\n") }] }, "cartoon_personality", u, { attempt_ms: 30_000 });
    const got = new Map<string, string>();
    for (const x of Array.isArray(out?.characters) ? out.characters : []) { const t = String(x?.personality ?? "").replace(/\s+/g, " ").trim(); if (t.length >= PERSONALITY_LIMITS.min) got.set(String(x?.name ?? "").trim().toLowerCase(), t.slice(0, PERSONALITY_LIMITS.max)); }
    if (!missing.some((c) => got.has(c.name.toLowerCase()))) throw new Error("no personality came back");
    return await writeCast(sb, show, show.cast.map((c) => (!c.personality && got.has(c.name.toLowerCase()) ? { ...c, personality: got.get(c.name.toLowerCase())! } : c)));
  } catch (e: any) { (d.log ?? (() => undefined))(`[cartoon] personality not written ${JSON.stringify({ show: show.id, error: String(e?.message ?? e).slice(0, 120) })}`); return show; }
}
/** The person's own words for how a character acts; empty clears it (it is written again before the next scene). */
export async function setPersonality(sb: SupabaseClient, show: Show, memberId: string, raw: unknown): Promise<Show> {
  const m = show.cast.find((c) => c.id === memberId);
  if (!m) throw new ShortsError("member_unknown", "That character is no longer in your show", 404);
  const t = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (t && t.length < PERSONALITY_LIMITS.min) throw new ShortsError("personality_short", "Say a little more about how this character acts.", 400);
  if (t.length > PERSONALITY_LIMITS.max) throw new ShortsError("personality_long", `Keep it under ${PERSONALITY_LIMITS.max} characters.`, 400);
  return writeCast(sb, show, show.cast.map((c) => (c.id === m.id ? { ...c, personality: t || null } : c)));
}

// ---------------------------------------------------------------------------------------------------
// The show bible (STORY_PIPELINE_PLAN step 0): written once for the person from what they already gave (the show's name,
// look, cast and personalities), kept on the show, changed by them under "About this show". Characters added later get
// their part when the next scene is asked for; what the person changed is never written over.
// ---------------------------------------------------------------------------------------------------
export const BIBLE_LIMITS = { per_hour: 10, text_max: 400, item_max: 160, list_max: 6 };
export const BIBLE_WRITER = [
  "You are the head writer of an original animated show and you write its show bible: the page every episode keeps to. You are given the show's name, its look and its characters (how each looks and, when given, how each acts). Write only what the show needs; plain words a parent would understand.",
  "For the show: `logline` (one sentence: who the show is about and what keeps happening to them); `world` (where it happens, one or two sentences); `rules` (three to five short rules of how this world works, so stories stay believable, for example \"animals talk, but nothing magic happens\"); `tone` (one sentence: how funny, how gentle, how fast); `relationships` (one or two sentences: how the characters get on, where the friction comes from); `places` (three to five places stories happen); `running_gags` (two or three gags that can come back, each with how often, for example \"at most once an episode\"); `banned` (three to six things that never happen in this show).",
  "For each character you are asked about (by name): `want` (what it wants most, simply), `flaw` (the flaw that makes trouble, said as behaviour), `fear` (one small thing it is afraid of), `filter` (how it sees the world, its comic point of view, in a few words), `voice` (three short rules for how it talks, for example \"short sentences\", \"asks a lot of questions\"), `samples` (two lines it might say, each seven words or fewer, with no names), `poses` (three poses or faces it is known for, that an animator can draw), `never` (two or three things it never does).",
  "Never write something that happens the same way every time (\"always lands in a drift\", \"it somehow helps\"), in the logline, a running gag or a character: a running gag is something a character does or says, and it may go differently each time; a fixed outcome makes every story the same. A personality you are given that says what \"always\" happens is a trait to grow from, not an outcome to keep.",
  "The characters are opposites: their filters, flaws and ways of talking must clearly contrast, so every scene has friction. Keep each given personality: the bible grows from it, never against it.",
  "Fit the look: a comedy look gets gentle comedy where characters get embarrassed or messy, never hurt; an action look gets drama and action. Always fit for a children's cartoon: kind at heart, nothing frightening, cruel or violent. Never a real person or any existing character, show, place or brand.",
].join("\n");
const S = { type: "string" } as const, L = { type: "array", items: { type: "string" } } as const;
export const BIBLE_CHARACTER_SCHEMA = { type: "object", additionalProperties: false, required: ["name", "want", "flaw", "fear", "filter", "voice", "samples", "poses", "never"],
  properties: { name: S, want: S, flaw: S, fear: S, filter: S, voice: L, samples: L, poses: L, never: L } } as const;
export const BIBLE_SCHEMA = { type: "object", additionalProperties: false, required: ["logline", "world", "rules", "tone", "relationships", "places", "running_gags", "banned", "characters"],
  properties: { logline: S, world: S, rules: L, tone: S, relationships: S, places: L, running_gags: { type: "array", items: { type: "object", additionalProperties: false, required: ["gag", "every"], properties: { gag: S, every: S } } }, banned: L,
    characters: { type: "array", items: BIBLE_CHARACTER_SCHEMA } } } as const;
const bw = (v: unknown, max = BIBLE_LIMITS.text_max) => words(v, max);
// a list item is a phrase: its closing full stop is taken off, so lists read "a; b." and not "a.; b.." (seen on live,
// Dec 12 2026: the rules read "Animals talk.. Every story...")
const bl = (v: unknown, n = BIBLE_LIMITS.list_max) => (Array.isArray(v) ? v : []).map((x) => bw(x, BIBLE_LIMITS.item_max).replace(/[.\s]+$/, "")).filter(Boolean).slice(0, n);
/** One character's part, cleaned; null when a field the writer needs is missing (code check, STORY_PIPELINE_PLAN step 0). */
export function bibleCharacter(id: string, x: any): BibleCharacter | null {
  const c: BibleCharacter = { id, want: bw(x?.want), flaw: bw(x?.flaw), fear: bw(x?.fear), filter: bw(x?.filter), voice: bl(x?.voice, 4), samples: bl(x?.samples, 3), poses: bl(x?.poses, 4), never: bl(x?.never, 4) };
  return c.want && c.flaw && c.filter && c.voice.length ? c : null;
}
/** The show's part of a bible, cleaned; `had` fills what is missing. */
export function bibleShow(x: any, had: ShowBible | null = null): Omit<ShowBible, "characters"> {
  return { logline: bw(x?.logline) || had?.logline || "", world: bw(x?.world) || had?.world || "", rules: bl(x?.rules).length ? bl(x?.rules) : had?.rules ?? [], tone: bw(x?.tone) || had?.tone || "", relationships: bw(x?.relationships) || had?.relationships || "",
    places: bl(x?.places).length ? bl(x?.places) : had?.places ?? [], running_gags: (Array.isArray(x?.running_gags) ? x.running_gags : []).map((g: any) => ({ gag: bw(g?.gag, BIBLE_LIMITS.item_max), every: bw(g?.every, 60) || "now and then" })).filter((g: any) => g.gag).slice(0, 4),
    banned: bl(x?.banned).length ? bl(x?.banned) : had?.banned ?? [] };
}
const biblesAsked = new Map<string, number[]>();
export function forgetBibles() { biblesAsked.clear(); }
/** The cast members a show's bible has no part for yet. */
export const bibleMissing = (show: Show) => show.cast.filter((c) => !show.bible?.characters?.some((b) => b.id === c.id));
/** Writes what the bible is missing: the whole of it the first time, then the part of each character added since. Free
 *  for the person; a failed ask leaves the show as it was (scenes are written without a bible, as before). */
export async function writeBible(sb: SupabaseClient, d: ShortsDeps, u: string, show: Show, now = Date.now()): Promise<Show> {
  const missing = bibleMissing(show), had = show.bible ?? null;
  if (!show.cast.length || (had?.logline && !missing.length) || !bibleColumn) return show;
  const asked = (biblesAsked.get(u) ?? []).filter((t) => now - t < 3600_000);
  if (asked.length >= BIBLE_LIMITS.per_hour) return show;
  biblesAsked.set(u, [...asked, now]);
  const env = d.env ?? process.env, f = formatOf(show.look)!;
  try {
    const out = await askModel(d, { model: env.STUDIO_CARTOON_BIBLE_MODEL || "claude-sonnet-5-5", max_tokens: 8000, system: BIBLE_WRITER, output_config: { format: { type: "json_schema", schema: BIBLE_SCHEMA } },
      messages: [{ role: "user", content: [`The show: "${show.name}", in the look "${f.name}" (${f.line})`,
        `The characters: ${show.cast.map((c) => `${c.name}: ${c.describe}${c.personality ? ` (how ${c.name} acts: ${c.personality})` : ""}`).join("; ")}.`,
        had?.logline ? `The show's part is written already (keep to it): ${had.logline} ${had.world} Tone: ${had.tone}` : null,
        had?.characters?.length ? `Characters already in the bible, which the new ones must contrast with: ${had.characters.map((b) => `${show.cast.find((c) => c.id === b.id)?.name ?? "a character"} sees the world as ${b.filter}, flaw: ${b.flaw}`).join("; ")}.` : null,
        `Write the parts of: ${missing.map((c) => c.name).join(", ")}.`].filter(Boolean).join("\n\n") }] }, "cartoon_bible", u, { attempt_ms: 120_000 });
    const chars: BibleCharacter[] = [];
    for (const m of missing) { const x = (Array.isArray(out?.characters) ? out.characters : []).find((y: any) => String(y?.name ?? "").trim().toLowerCase() === m.name.toLowerCase()); const c = x ? bibleCharacter(m.id, x) : null; if (c) chars.push(c); }
    // the show's part, once written, is kept (the person may have changed it); only the new characters' parts are added
    const top = had?.logline ? bibleShow(had, had) : bibleShow(out, null);
    if (!top.logline || !top.world || (missing.length && !chars.length)) throw new Error("the bible came back incomplete");
    // the person's own words win: the show's part is only filled where it was empty
    const bible: ShowBible = { ...top, characters: [...(had?.characters ?? []).filter((b) => show.cast.some((c) => c.id === b.id)), ...chars], written_at: new Date(now).toISOString(), ...(had?.edited_at ? { edited_at: had.edited_at } : {}) };
    return await writeBibleRow(sb, show, bible);
  } catch (e: any) { (d.log ?? (() => undefined))(`[cartoon] bible not written ${JSON.stringify({ show: show.id, error: String(e?.message ?? e).slice(0, 120) })}`); return show; }
}
async function writeBibleRow(sb: SupabaseClient, show: Show, bible: ShowBible): Promise<Show> {
  const r = await sb.from("studio_shows").update({ bible, updated_at: new Date().toISOString() }).eq("id", show.id).eq("user_id", show.user_id);
  if (r.error) throw r.error;
  return { ...show, bible };
}
/** The person's changes to the bible: `{ show?: {...}, characters?: [{ id, ...fields }] }`. A field left out is kept; a
 *  character's part must keep its want, flaw, filter and voice. */
export async function setBible(sb: SupabaseClient, show: Show, raw: any): Promise<Show> {
  if (!bibleColumn) throw new ShortsError("bible_off", "About this show cannot be changed just yet. Try again in a moment.", 503, true);
  const had = show.bible ?? null;
  if (!had) throw new ShortsError("bible_none", "This show's rulebook is not written yet. Open the show again in a moment.", 409, true);
  const top = raw?.show && typeof raw.show === "object" ? bibleShow({ ...had, ...raw.show }, had) : bibleShow(had, had);
  const characters = had.characters.filter((b) => show.cast.some((c) => c.id === b.id)).map((b) => {
    const x = (Array.isArray(raw?.characters) ? raw.characters : []).find((y: any) => y?.id === b.id);
    if (!x) return b;
    const c = bibleCharacter(b.id, { ...b, ...x });
    if (!c) throw new ShortsError("bible_character_short", `${show.cast.find((m) => m.id === b.id)?.name ?? "This character"} needs a want, a flaw, how they see the world and how they talk.`, 400);
    return c;
  });
  return writeBibleRow(sb, show, { ...top, characters, written_at: had.written_at, edited_at: new Date().toISOString() });
}
/** The bible for one scene: only the characters in it. */
export const sceneBible = (show: Show, ids: string[]): ShowBible | null => (show.bible?.logline ? { ...show.bible, characters: (show.bible.characters ?? []).filter((b) => ids.includes(b.id)) } : null);

// ---------------------------------------------------------------------------------------------------
// The cast
// ---------------------------------------------------------------------------------------------------
/** The person's own picture joins the cast: looked at once by the same check own pictures get in AI Shorts (a real
 *  child, someone else's character and the like are refused with words), which also says what the picture shows. */
export async function addOwnMember(sb: SupabaseClient, d: OwnDeps, u: string, show: Show, raw: any, o: { fan?: boolean; /** SEKAI: the picture is always read, and the person's words are added to it */ both?: boolean } = {}): Promise<Show> {
  room(show);
  const name = memberName(raw?.name, show.cast), asset_id = String(raw?.asset_id ?? "");
  if (!UUID.test(asset_id)) throw new ShortsError("shorts_reference_unknown", "That picture could not be found. Pick it again.", 400);
  if (show.cast.some((c) => c.asset_id === asset_id)) throw new ShortsError("cast_picture_taken", "That picture is already a character in this show.", 400);
  const [ref] = await ownReferences(sb, d, u, [asset_id], Date.now(), { fan: o.fan, ...(o.fan ? { name } : {}) });
  // (SEKAI with named characters on: a picture of someone else's character gets the same heads-up a typed name gets)
  if (ref.character && raw?.fan_ok !== true) throw new ShortsError("fan_notice", ref.character, 409);
  const M = CARTOON_LIMITS.describe_max, own = o.both && !ref.character, looks = (ref as any).looks || ref.shows;
  if (own && words(raw?.describe, 100_000).length > CARTOON_LIMITS.anime_describe_max) memberDescribe(raw?.describe, CARTOON_LIMITS.anime_describe_max);
  const typed = words(raw?.describe, own ? CARTOON_LIMITS.anime_describe_max : M);
  // (a picture's own look, in full, when the person typed none: Dec 21 2026, "a muscular cartoon hero in white teal costume" was all the writer had)
  // (their words used to replace it: "the main hero, brave" was then all the writer knew of a whole drawn costume. In SEKAI
  //  they are added to it, and win where the two differ; someone else's character is as it was: Dec 31 2026)
  const both = !!own && !!typed && !!looks, describe = both ? `${typed}${/[.!?\u2026\u3002]$/.test(typed) ? "" : "."} In the picture: ${words(looks, 900)}` : typed.length >= CARTOON_LIMITS.describe_min ? typed : own ? words(looks, 900) : words(words(looks, M), M);
  if (!describe) throw new ShortsError("cast_describe_short", "Describe your character: what they are, their colours, what they wear", 400);
  return writeCast(sb, show, [...show.cast, { id: randomUUID(), name, describe, asset_id, drawn: false, job_id: null, added_at: new Date().toISOString(), ...(both ? { both: true as const } : {}), ...(ref.character ? { fan: ref.character } : {}), ...(raw?.views === true ? { views: true as const } : {}) }]);
}

/** The price and the request of a drawn cast member: `{ show_id, name, describe }`. Screened before the price. */
export async function quoteCast(sb: SupabaseClient, u: string, raw: any, plans: PlanLike[], o: { admin: boolean; env?: Env; deps?: ShortsDeps }) {
  const env = o.env ?? process.env, deps: ShortsDeps = { env, ...(o.deps ?? {}) };
  // a character copied from a clip (Copy an animation, Dec 21 2026): into the person's one-off cast
  if (raw?.studio === "anime" && raw?.copy) { const C = await import("./studio-anime-copy.js"); if (!C.animeCopyOpen(env) && !o.admin) throw new ShortsError("anime_unknown", "Copy an animation is not open yet", 404); return C.quoteCopyCharacter(sb, u, raw, plans, { env }); }
  // a photo of a real person, drawn as an anime character (Dec 23 2026)
  if (raw?.studio === "anime" && raw?.photo) { const { animeEnabled, animeOpen } = await import("./studio-anime.js"); if (!animeEnabled(env) || (!animeOpen(env) && !o.admin)) throw new ShortsError("anime_unknown", "Anime Studio is not open yet", 404); return (await import("./studio-anime-photo.js")).quotePhotoCharacter(sb, u, raw, plans, { admin: o.admin, env, deps }); }
  if (raw?.studio === "anime") return (await import("./studio-anime-show.js")).quoteAnimeCast(sb, u, raw, plans, o);
  if (!cartoonEnabled(env) || (!cartoonOpen(env) && !o.admin)) throw new ShortsError("cartoon_unknown", "Cartoon Channel Studio is not open yet", 404);
  const show = await readShow(sb, u, raw?.show_id);
  room(show);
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
export async function addDrawnMember(sb: SupabaseClient, u: string, show: Show, job: any, d: { env?: Env; log?: (l: string) => void; /** a photo drawn in several looks: the one tapped */ look?: string } = {}): Promise<Show> {
  const c = job?.options?.cartoon_cast, photo = c?.photo ?? null, out = ((job?.outputs ?? []) as any[]).find((o) => o?.kind === "image" && (!photo || !d.look || o?.photo_look?.id === d.look)) ?? null;
  if (!c || c.show_id !== show.id || job.status !== "done" || !out?.key) throw new ShortsError("cast_drawing_unknown", "That drawing could not be found", 404);
  // (a photo drawn in several looks waits for the person's tap; a second look of it may join too)
  if (photo && !d.look && ((job.outputs ?? []) as any[]).filter((o) => o?.photo_look).length > 1) throw new ShortsError("photo_pick", "Tap the drawing you want first.", 400);
  if (show.cast.some((m) => m.job_id === job.id && (m.job_item ?? null) === (job.item ?? null) && (!photo || !d.look || (m.photo?.take ?? m.photo?.look) === d.look))) return show;
  const fresh = !!c.copy?.fresh;
  // (a photo character put right with more photos takes its own place back: same id, so its films and tags keep it)
  const redo = photo?.redo?.id ? show.cast.find((m) => m.id === photo.redo.id) ?? null : null;
  if (!fresh && !redo) room(show);
  let asset_id: string | null = out.asset_id && UUID.test(String(out.asset_id)) ? String(out.asset_id) : null;
  if (!asset_id) {
    const { promoteOutput } = await import("./studio-assistant.js");
    asset_id = await promoteOutput(sb, { env: d.env ?? process.env, log: d.log ?? (() => undefined) } as any, u, { ...job, outputs: [out] }, `${c.name} (${show.name})`);
    const outs = ((job.outputs ?? []) as any[]).map((o) => (o?.key === out.key ? { ...o, asset_id } : o));
    // (one of many: the run is still going and keeps its outputs itself)
    if (job.item != null) out.asset_id = asset_id; else await sb.from("studio_jobs").update({ outputs: outs }).eq("id", job.id).eq("user_id", u);
  }
  // the name may have been taken while it was being drawn: the drawing still joins, numbered
  let name = redo ? redo.name : String(c.name); for (let n = 2; show.cast.some((m) => m !== redo && m.name.toLowerCase() === name.toLowerCase()); n++) name = `${c.name} ${n}`.slice(0, CARTOON_LIMITS.member_name_max);
  const pose = ((job?.outputs ?? []) as any[]).find((o) => o?.pose === true && o?.key)?.key ?? null;
  const canon = ((job?.outputs ?? []) as any[]).find((o) => o?.canon && typeof o.canon === "object")?.canon ?? null;
  // film-only characters beyond the newest few are let go (their films keep what they made)
  const older = fresh ? show.cast.filter(filmOnly).sort((a, b) => String(b.added_at ?? "").localeCompare(String(a.added_at ?? ""))).slice(FILM_ONLY_KEEP - 1).map((m) => m.id) : [];
  const kept = older.length ? show.cast.filter((m) => !older.includes(m.id)) : show.cast;
  const member: CastMember = { ...(redo ? { ...redo, pose_key: undefined } : {}), id: redo?.id ?? randomUUID(), name, describe: String(((photo || fresh) && out.character) || c.describe), asset_id, drawn: true, job_id: job.id, ...(job.item != null ? { job_item: Number(job.item) } : {}), ...(photo ? { photo: { asset_id: String(photo.asset_id), look: out.photo_look?.id ? String(out.photo_look.id).split(":")[0] : null, ...(out.photo_look?.id ? { take: String(out.photo_look.id) } : {}), ...(out.design ? { design: out.design } : {}), ...(photo.more?.length ? { more: photo.more.map((x: any) => String(x.asset_id)) } : {}), ...(redo ? { redone: (redo.photo?.redone ?? 0) + 1 } : {}) } } : {}), added_at: new Date().toISOString(), ...(pose ? { pose_key: String(pose) } : {}), ...(c.copy?.asset_id ? { copied: { asset_id: String(c.copy.asset_id), index: Number(c.copy.index) || 0, role: String(c.copy.role ?? ""), ...(c.copy.alike ? { alike: true } : {}), ...(fresh ? { fresh: true } : {}) } } : {}), ...(c.fan ? { fan: String(c.fan) } : {}), ...(canon ? { canon } : {}) };
  return writeCast(sb, show, redo ? show.cast.map((m) => (m === redo ? member : m)) : [...kept, member]);
}

type Hooks = { renew: (p: Record<string, any>) => Promise<void>; fail: (code: string, retry: boolean, detail?: unknown) => Promise<string>; /** one of many in a run (studio-show-make.ts): handed over instead of closing the job */ complete?: (outputs: any[], charge: number) => Promise<void> };
type CastDeps = ShortsDeps & { now?: () => number; join?: typeof addDrawnMember };
/** The job that draws one cast member: one picture in the show's look, on a plain background, kept as the job's output
 *  and put into the show's cast. The request is kept in the job's progress, so a restart does not pay twice. */
export async function runCastJob(sb: SupabaseClient, deps: CastDeps, job: any, h: Hooks): Promise<string> {
  const env = deps.env ?? process.env, log = deps.log ?? (() => undefined), sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))), now = deps.now ?? Date.now, fx = deps.fetch ?? fetch;
  try {
    const c = job.options?.cartoon_cast, f = formatOf(c?.look);
    if (!c?.describe || !f) throw new ShortsError("cast_request_unknown", "This character's request could not be read", 400);
    const p: any = job.progress ?? {};
    // a photo drawn as an anime character (studio-anime-photo.ts): one look joins the cast with its pose; several wait
    // for the person to tap one (POST .../cast { job_id, look })
    if (c.photo) return await (await import("./studio-anime-photo.js")).runPhotoJob(sb, { ...deps, finish: async (outputs, charge) => {
      const single = outputs.length === 1;
      if (single) { try { const { makePose, bookPose } = await import("./studio-anime-pose.js"), s = await sb.storage.from("studio-outputs").createSignedUrl(outputs[0].key, 3600);
        if (s.data?.signedUrl) { const made = await makePose(sb, { env, fetch: fx, sleep, now, ...((deps as any).trim ? { trim: (deps as any).trim } : {}) }, { sheetUrl: s.data.signedUrl, n: Number(c.pose_n) || 0, key: `${job.user_id}/${job.id}/${job.lease_token}/2`, request: p.pose_request ?? null, onRequest: async (pq) => { await h.renew({ pose_request: pq }); } });
          bookPose({ job_id: job.id, user_id: job.user_id, ref: `fal:${(job.progress?.pose_request ?? p.pose_request)?.request_id ?? ""}`, note: `SEKAI lobby pose: ${c.name}`, cutout: made.cutout });
          outputs.push({ index: 2, key: made.key, poster_key: made.key, kind: "image", pose: true, tool: "instrument", endpoint: CAST_ENDPOINT, title: `${c.name} (pose)`, show_id: c.show_id }); } }
        catch (e: any) { log(`[cartoon] pose not made ${JSON.stringify({ job: job.id, error: String(e?.message ?? e).slice(0, 160) })}`); } }
      const done = await sb.rpc("studio_complete", { p_job: job.id, p_token: job.lease_token, p_outputs: outputs, p_credits_charged: charge });
      if (done.error) return "completion_unconfirmed";
      if (single) { try { await (deps.join ?? addDrawnMember)(sb, job.user_id, await readShow(sb, job.user_id, c.show_id, "anime"), { ...job, status: "done", outputs }, { env, log }); }
        catch (e: any) { log(`[cartoon] drawing not joined ${JSON.stringify({ job: job.id, show: c.show_id, error: String(e?.message ?? e).slice(0, 160) })}`); } }
      return "done"; } }, job, h);
    await h.renew({ stage: "character", note: `Drawing ${c.name}` });
    let q: { request_id: string; status_url: string; response_url: string } | null = p.request ?? null;
    // (an Anime show drawn in a look, Dec 19 2026: its look's sheet wording; the person's own look is drawn from their
    //  picture with Seedream's edit, which takes the style from it)
    // someone else's character the person named (studio-anime-fan.ts): drawn on the engine that accepts a plain request
    // for it, sheet and pose; a refusal there fails the drawing as "fan_refused" (refunded; the page offers an inspired
    // version)
    // a character copied from a clip (Copy an animation, Dec 21 2026): an exact copy from its frame on Nano Banana Pro's
    // edit, the crop and its whole frame; a known one too, by a plain request (its name never goes to the engine)
    const copy = c.copy && typeof c.copy.crop_key === "string" ? c.copy : null;
    if (copy && !q) {
      const sign = async (k: string) => { const r = await sb.storage.from("studio-outputs").createSignedUrl(k, 3600); if (r.error || !r.data?.signedUrl) throw new ShortsError("cast_request_unknown", "The frame this character was copied from is gone. Read the clip again.", 400); return r.data.signedUrl; };
      const C = await import("./studio-anime-copy.js");
      q = await falSubmit(fx, env, C.COPY_DRAW_ENDPOINT, { prompt: C.copyDrawPrompt(String(c.describe)), image_urls: [await sign(copy.crop_key), await sign(copy.frame_key)], aspect_ratio: "3:4", num_images: 1 });
      await h.renew({ request: q }); }
    const fanDraw = !copy && typeof c.fan === "string" && c.fan ? await import("./studio-anime-fan.js") : null;
    let fanSheet: Buffer | null = null;
    // a new character for a copied clip (UTSUSHI New, and the look-alike of one refused): drawn beside the clip's own frames,
    // in their drawing (Dec 24 2026: the look's words alone gave every clip the same house style). A frame that is gone:
    // drawn from the words, as before.
    const forFilm = !!c.copy?.fresh, frames: string[] = [];
    if (!copy && Array.isArray(c.style_frames)) for (const k of c.style_frames.slice(0, 2)) { const s = await sb.storage.from("studio-outputs").createSignedUrl(String(k), 3600); if (s.data?.signedUrl) frames.push(s.data.signedUrl); }
    const styled = frames.length ? await import("./studio-anime-copy.js") : null;
    // a famous one for a film: who they really are is looked up first, and the picture follows it (their look, then what
    // the person asked to change); the same card gives the writer their moves and their voice
    let card: any = null, cardAsked = false;
    if (fanDraw && forFilm && !q) { cardAsked = true; await h.renew({ stage: "character", note: `Looking up ${c.name}` });
      try { card = await fanDraw.canonCard({ env, fetch: fx, log, user: job.user_id ?? null } as any, String(c.fan), String(c.describe ?? "")); }
      catch (e: any) { log(`[cartoon] canon card not made ${JSON.stringify({ job: job.id, error: String(e?.message ?? e).slice(0, 160) })}`); }
      await h.renew({ stage: "character", note: `Drawing ${c.name}` }); }
    const wish = typeof c.asked === "string" ? c.asked.trim() : "", usual = String(card?.look || c.describe);
    // (asked for with a change: one look is written out of the two before anything is drawn)
    const changes = !!fanDraw && forFilm && !!wish && !!styled && styled.asksChange(wish, `${String(c.fan)} ${String(c.name)}`); let changed: string | null = null;
    if (changes && !q) try { changed = await styled!.changedLook({ env, fetch: fx, log, user: job.user_id ?? null } as any, usual, wish); }
      catch (e: any) { log(`[cartoon] changed look not written ${JSON.stringify({ job: job.id, error: String(e?.message ?? e).slice(0, 160) })}`); }
    const who = changed ? `${String(c.fan)}, the famous character themself, exactly like this: ${changed} (The person asked for: ${wish}.)` : fanDraw ? `${String(c.fan)}, the famous character themself, in their usual look: ${usual}${wish ? ` What the person asked for, which wins where it differs: ${wish}` : ""}` : String(c.describe);
    if (fanDraw && !q && styled) fanSheet = await fanDraw.higgsPicture({ env, fetch: fx, sleep }, { prompt: styled.styledDrawPrompt(frames.length, who), image: frames, aspect: "2:3" });
    else if (fanDraw && !q) fanSheet = await fanDraw.higgsPicture({ env, fetch: fx, sleep }, { prompt: fanDraw.fanSheetPrompt(String(c.fan), String(c.describe), typeof c.style_sheet === "string" ? c.style_sheet : undefined), aspect: "1:1" });
    const filmDraw = !!styled && forFilm && !fanDraw;
    if (!q && !fanSheet && styled) {
      const prompt = styled.styledDrawPrompt(frames.length, who);
      q = filmDraw ? await falSubmit(fx, env, styled.COPY_DRAW_ENDPOINT, { prompt, image_urls: frames, aspect_ratio: "3:4", num_images: 1 }) : await falSubmit(fx, env, CAST_STYLE_EDIT_ENDPOINT, { ...characterBody(prompt), image_urls: frames });
      await h.renew({ request: q }); }
    if (!q && !fanSheet) {
      // (a show whose maker wrote down how it is drawn: their rules, in the anime production room's bible)
      const rules = typeof c.own_look !== "string" || !c.own_look ? null : c.own_look_sort !== true ? c.own_look
        : (await (await import("./studio-show-use.js")).forPainter({ env, fetch: fx, log, sleep }, { looks: c.own_look, what: `One character, full body, standing on a plain grey background: ${String(c.name)}: ${String(c.describe)}`, ms: 25_000 }, job.user_id)).looks;
      const theirs = rules ? ` The show's own rules for how it is drawn come first wherever they fit one character on a plain background: ${rules.slice(0, 700)} They say how a thing is drawn when it is there: nothing they name (weather, light, a thing) is added because of them.` : "";
      const sheet = typeof c.style_sheet === "string" && c.style_sheet ? `${c.style_sheet.slice(0, 400)}, plain light grey background. One character, full body, front view, standing: ${String(c.describe)}. An original character. No text, no labels, no logos.` : null;
      let refUrl: string | null = null;
      if (sheet && typeof c.style_ref_key === "string" && c.style_ref_key) { const s = await sb.storage.from("studio-uploads").createSignedUrl(c.style_ref_key, 3600); refUrl = s.data?.signedUrl ?? null; }
      q = refUrl ? await falSubmit(fx, env, CAST_STYLE_EDIT_ENDPOINT, { ...characterBody(`Draw a new original character in exactly the drawing style of this image: only its style (line, colour, shading), never its people, place or story. ${sheet}${theirs}`), image_urls: [refUrl] })
        : await falSubmit(fx, env, CHARACTER_ENDPOINT, characterBody((sheet ?? characterPrompt(f, c.describe)) + theirs));
      await h.renew({ request: q }); }
    let picture: Buffer; let copyAgain = false;
    if (fanSheet) picture = fanSheet;
    else {
      try {
        let res: any = null; const t0 = now();
        for (;;) { if (now() - t0 > 10 * 60_000) throw new RecastError("recast_timeout"); const r = await falPoll(fx, env, q!); if (r.state === "done") { res = r.result; break; } await sleep(3000); }
        const url = res?.images?.[0]?.url; if (!url) throw new RecastError("recast_failed", "no character picture came back");
        const img = await fx(url); if (!img.ok) throw new RecastError("recast_failed", `character download ${img.status}`, true);
        picture = Buffer.from(await img.arrayBuffer());
      } catch (e) {
        // a copied character the first engine refuses (the owner's test, Dec 21 2026: Nano Banana Pro said nsfw to the
        // Grinch): the same exact copy on Seedream 5.0 Pro's edit on Higgsfield, the engine SEKAI's named characters use
        // (it drew that Grinch from the same crop). A refusal there too fails as "fan_refused": refunded, and the page
        // says so and offers a look-alike.
        if (!((copy || filmDraw) && e instanceof RecastError && e.code === "recast_nsfw")) throw e;
        const F = await import("./studio-anime-fan.js");
        if (filmDraw) { await h.renew({ stage: "character", note: `Drawing ${c.name} (second engine)` }); picture = await F.higgsPicture({ env, fetch: fx, sleep }, { prompt: styled!.styledDrawPrompt(frames.length, who), image: frames, aspect: "2:3" }); copyAgain = true; }
        else {
        const s = await sb.storage.from("studio-outputs").createSignedUrl(copy!.crop_key, 3600);
        if (s.error || !s.data?.signedUrl) throw e;
        log(`[cartoon] copy refused, drawn again ${JSON.stringify({ job: job.id, name: c.name })}`);
        await h.renew({ stage: "character", note: `Drawing ${c.name} (second engine)` });
        const C = await import("./studio-anime-copy.js");
        picture = await F.higgsPicture({ env, fetch: fx, sleep }, { prompt: C.copyDrawPrompt(String(c.describe)), image: s.data.signedUrl, aspect: "2:3" });
        copyAgain = true; }
      }
    }
    const key = `${job.user_id}/${job.id}/${job.lease_token}/1.jpg`;
    const up = await sb.storage.from("studio-outputs").upload(key, picture, { contentType: "image/jpeg", upsert: true });
    if (up.error) throw up.error;
    if (fanSheet && fanDraw) recordCost({ job_id: job.id, user_id: job.user_id ?? null, tool: "instrument", provider: "higgsfield", product: styled ? fanDraw.FAN_EDIT_ENDPOINT : fanDraw.FAN_DRAW_ENDPOINT, source: "anime_fan_character", units: { images: 1 }, usd: fanDraw.FAN_PICTURE_USD, basis: "list", ref: `fan:${job.id}`, note: `SEKAI named character: ${String(c.fan)}` } as any);
    else if (copyAgain) { const F = await import("./studio-anime-fan.js"); recordCost({ job_id: job.id, user_id: job.user_id ?? null, tool: "instrument", provider: "higgsfield", product: F.FAN_EDIT_ENDPOINT, source: "anime_copy_character", units: { images: 1 }, usd: F.FAN_PICTURE_USD, basis: "list", ref: `copyagain:${job.id}`, note: `Copy an animation (second engine): ${String(c.name)}` } as any); }
    else if (copy) recordCost({ job_id: job.id, user_id: job.user_id ?? null, tool: "instrument", provider: "fal", product: "fal-ai/nano-banana-pro/edit", source: "anime_copy_character", units: { images: 1 }, usd: 0.15, basis: "list", ref: `fal:${q!.request_id}`, note: `Copy an animation: ${String(c.name)}` });
    else if (filmDraw) recordCost({ job_id: job.id, user_id: job.user_id ?? null, tool: "instrument", provider: "fal", product: "fal-ai/nano-banana-pro/edit", source: "anime_film_character", units: { images: 1 }, usd: 0.15, basis: "list", ref: `fal:${q!.request_id}`, note: `Copy an animation, a new character: ${String(c.name)}` });
    else recordCost({ job_id: job.id, user_id: job.user_id ?? null, tool: "instrument", provider: "fal", product: CHARACTER_ENDPOINT, source: "cartoon_cast", units: { images: 1 }, usd: CHARACTER_USD, basis: "list", ref: `fal:${q.request_id}`, note: "Cartoon Channel Studio cast member" });
    // (a famous one asked for with a change: the film's writer is given the look that was drawn, not the usual one)
    let drawn: string | null = null; if (changes) try { drawn = await styled!.drawnLook({ env, fetch: fx, log, user: job.user_id ?? null, ...((deps as any).small ? { small: (deps as any).small } : {}) } as any, picture); }
      catch (e: any) { log(`[cartoon] drawing not read ${JSON.stringify({ job: job.id, error: String(e?.message ?? e).slice(0, 160) })}`); }
    const outputs: any[] = [{ index: 1, key, poster_key: key, kind: "image", tool: "instrument", endpoint: CAST_ENDPOINT, title: c.name, character: drawn ? drawn : changed ? changed : forFilm && fanDraw ? `${usual}${wish ? ` As asked for: ${wish}` : ""}`.slice(0, 700) : c.describe, show_id: c.show_id }];
    // an Anime character also stands in the lobby in its own pose (studio-anime-pose.ts): one more picture from the sheet;
    // a pose that does not come back never fails the character (the page asks for one later)
    // (a copy the first engine refused poses on the second one too, if the first refuses its pose)
    const poseOther = fanDraw ?? (copyAgain ? await import("./studio-anime-fan.js") : null);
    // (one drawn for a single film never stands in the lobby: no pose)
    if (c.studio === "anime" && !forFilm) {
      try { const { makePose, bookPose } = await import("./studio-anime-pose.js"), s = await sb.storage.from("studio-outputs").createSignedUrl(key, 3600);
        if (s.data?.signedUrl) {
          const made = await makePose(sb, { env, fetch: fx, sleep, now, ...((deps as any).trim ? { trim: (deps as any).trim } : {}), ...(poseOther ? { draw: (prompt: string, sheetUrl: string) => poseOther.higgsPicture({ env, fetch: fx, sleep }, { prompt: fanDraw ? `${String(c.fan)}. ${prompt}` : prompt, image: sheetUrl, aspect: "2:3" }) } : {}) }, { sheetUrl: s.data.signedUrl, n: Number(c.pose_n) || 0, frame: typeof c.style_frame === "string" ? c.style_frame : undefined, key: `${job.user_id}/${job.id}/${job.lease_token}/2`, request: p.pose_request ?? null, onRequest: async (pq) => { await h.renew({ pose_request: pq }); },
            styleUrls: await poseStyleUrls(sb, c), ...(fanDraw ? { who: String(c.fan) } : {}) });
          const poseKey = made.key;
          bookPose({ job_id: job.id, user_id: job.user_id, ref: `fal:${(job.progress?.pose_request ?? p.pose_request)?.request_id ?? ""}`, note: `SEKAI lobby pose: ${c.name}`, cutout: made.cutout, ...(made.drawn === "other" && poseOther ? { usd: poseOther.FAN_PICTURE_USD, product: poseOther.FAN_EDIT_ENDPOINT, provider: "higgsfield" } : {}) });
          outputs.push({ index: 2, key: poseKey, poster_key: poseKey, kind: "image", pose: true, tool: "instrument", endpoint: CAST_ENDPOINT, title: `${c.name} (pose)`, show_id: c.show_id }); } }
      catch (e: any) { log(`[cartoon] pose not made ${JSON.stringify({ job: job.id, error: String(e?.message ?? e).slice(0, 160) })}`); } }
    // a named character's own moves, from its article (studio-anime-fan.ts canonCard): kept on the drawing's output and
    // then on the member; a card that cannot be made never fails the character (the writers are told to invent nothing)
    // a copied famous character gets the same card (owner, Dec 21 2026: "fighting style only the same if it's a known
    // character"): its real moves, from its own sources, for the writer
    const canonOf = fanDraw ?? (copy && typeof c.fan === "string" && c.fan ? await import("./studio-anime-fan.js") : null);
    if (cardAsked) { if (card) outputs[0] = { ...outputs[0], canon: card }; }
    else if (canonOf && outputs[0]) {
      try { const card = await canonOf.canonCard({ env, fetch: fx, log, user: job.user_id ?? null } as any, String(c.fan), String(c.describe ?? "")); if (card) outputs[0] = { ...outputs[0], canon: card }; }
      catch (e: any) { log(`[cartoon] canon card not made ${JSON.stringify({ job: job.id, error: String(e?.message ?? e).slice(0, 160) })}`); } }
    const done = h.complete ? { error: null, data: await h.complete(outputs, job.credits_reserved) } : await sb.rpc("studio_complete", { p_job: job.id, p_token: job.lease_token, p_outputs: outputs, p_credits_charged: job.credits_reserved });
    if (done.error) return "completion_unconfirmed";
    // into the cast. A miss here loses nothing: the page adds a finished drawing itself (POST .../cast { job_id })
    try { await (deps.join ?? addDrawnMember)(sb, job.user_id, await readShow(sb, job.user_id, c.show_id, c.studio === "anime" ? "anime" : "cartoon"), { ...job, status: "done", outputs }, { env, log }); }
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

/** The look's own frames for a SEKAI lobby pose (Dec 19 2026): a preset look's public stills, or the person's own
 *  reference picture signed for an hour. None when the show has no look. */
async function poseStyleUrls(sb: SupabaseClient, c: any): Promise<string[]> {
  if (Array.isArray(c?.style_ref_urls)) return c.style_ref_urls.filter((u: unknown) => typeof u === "string" && /^https:\/\//.test(u)).slice(0, 2);
  if (typeof c?.style_ref_key === "string" && c.style_ref_key) { const g = await sb.storage.from("studio-uploads").createSignedUrl(c.style_ref_key, 3600); return g.data?.signedUrl ? [g.data.signedUrl] : []; }
  return [];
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

/** A composition with one of its main-track items moved to another place (0 = first), everything after it shifted so
 *  the track has no gap. The editor's own rules (composition.ts) have no such step and are another thread's file, kept
 *  line for line with the app's copy; this is the same closing-up they do, done here. Returns the same composition when
 *  there is nothing to move. */
export function placed<T extends { tracks: any[] }>(comp: T, itemId: string, index: number, length: (it: any) => number): T {
  const ti = comp.tracks.findIndex((t) => t.kind === "video"); if (ti < 0) return comp;
  const items: any[] = comp.tracks[ti].items.slice(), from = items.findIndex((x) => x.id === itemId);
  if (from < 0 || !Number.isInteger(index)) return comp;
  const to = Math.min(items.length - 1, Math.max(0, index)); if (to === from) return comp;
  const [it] = items.splice(from, 1); items.splice(to, 0, it);
  let at = 0; const rippled = items.map((x) => { const out = { ...x, at: Math.round(at * 1000) / 1000 }; at += length(x); return out; });
  return { ...comp, tracks: comp.tracks.map((t, k) => (k === ti ? { ...t, items: rippled } : t)) };
}

/** A scene's film in the library (brought over once: its id is written on the job's output). */
async function bring(sb: SupabaseClient, u: string, showName: string, job: any, d: RoomDeps, title?: string): Promise<string | null> {
  const out = ((job?.outputs ?? []) as any[]).find((o) => o?.kind === "video" && o?.key);
  if (!out) return null;
  if (out.asset_id && UUID.test(String(out.asset_id))) return String(out.asset_id);
  const { promoteOutput } = await import("./studio-assistant.js");
  const id = await promoteOutput(sb, { env: d.env ?? process.env, log: d.log ?? (() => undefined) } as any, u, { ...job, outputs: [out] }, `${showName} - ${title ?? out.title ?? "scene"}`);
  const outs = ((job.outputs ?? []) as any[]).map((o) => (o?.key === out.key ? { ...o, asset_id: id } : o));
  await sb.from("studio_jobs").update({ outputs: outs }).eq("id", job.id).eq("user_id", u);
  job.outputs = outs;
  return id;
}
export { bring as bringFilm };
/** A show's scene that just finished: into the library, with its size written on the file, so the episode's editing
 *  room has nothing to fetch when it is opened. Called by the scene's own job, which knows the film's size. */
export async function warmScene(sb: SupabaseClient, u: string, show: Pick<SceneShow, "name">, job: any, measured: { width?: number; height?: number; fps?: number | null }, d: RoomDeps = {}): Promise<string | null> {
  const id = await bring(sb, u, show.name, job, d);
  if (id && Number(measured.width) > 0 && Number(measured.height) > 0) {
    const r = await sb.from("studio_assets").select("probe").eq("id", id).eq("user_id", u).maybeSingle();
    if (!r.error && r.data) await sb.from("studio_assets").update({ probe: { ...((r.data as any).probe ?? {}), width: measured.width, height: measured.height, ...(measured.fps ? { fps: measured.fps } : {}) } }).eq("id", id).eq("user_id", u);
  }
  return id;
}

/** The Editing Studios project of an episode: its scenes on the main track in the episode's order. The project is the
 *  one of the episode's first-made scene (so it stays the same project when a scene is later put before it); every other
 *  finished scene that is not yet in it is put in at its place: after the nearest earlier scene that is on the track.
 *  A scene already in the project is not added twice, and what the person cut or moved there is left as it is. Each
 *  scene's film is brought into the library and measured on the way, if its own job has not done that already. */
export async function openEpisode(sb: SupabaseClient, u: string, showId: string, episodeId: string, d: RoomDeps = {}): Promise<{ project_id: string; scenes: number; added: number }> {
  const show = await readShow(sb, u, showId);
  const jobs = await showJobs(sb, u, [show.id]);
  const ep = episodesOf(jobs).find((e) => e.id === episodeId);
  const made = (ep?.scenes ?? []).filter((s) => s.status === "done" && s.key);
  if (!made.length) throw new ShortsError("episode_unmade", "This episode has no finished scene yet", 409);
  const assets: string[] = [];
  for (const s of made) {
    const id = s.asset_id ?? (await bring(sb, u, show.name, jobs.find((j) => j.id === s.job_id), d));
    if (!id) throw new ShortsError("episode_scene_gone", "One of this episode's scenes could not be read", 404);
    await sized(sb, u, id, d);
    assets.push(id);
  }
  const { openForAsset, addLibraryMedia } = await import("./studios-open.js");
  const { apply, length, libMedia, mainTrack, serverOwned } = await import("./composition.js");
  // the first scene ever made keeps the project
  const first = made.reduce((a, s) => (String(s.created_at).localeCompare(String(a.created_at)) < 0 ? s : a), made[0]);
  const base = assets[made.indexOf(first)];
  const project_id = await openForAsset(sb, u, base);
  if (assets.length === 1) return { project_id, scenes: 1, added: 0 };
  const { compositionOf } = await import("./studio-studios.js");
  const row = await sb.from("studio_projects").select("id,composition,doc,composition_rev").eq("id", project_id).eq("user_id", u).maybeSingle();
  if (row.error || !row.data) throw row.error ?? new ShortsError("episode_project_gone", "The editing room could not be opened. Try again.", 500, true);
  let comp = compositionOf(row.data as any), added = 0;
  // the project's own film is the media it was opened from; every other scene is a library film added to it
  const baseKey = Object.keys(comp.media).find((k) => !serverOwned(k)) ?? null;
  const keyOf = (asset: string) => (asset === base ? baseKey : libMedia(asset));
  for (const [i, a] of assets.entries()) {
    if (a === base || comp.media[libMedia(a)]) continue;
    // its place: right after the nearest earlier scene that is on the track (the start, if none is)
    let index = 0;
    for (let k = i - 1; k >= 0; k--) { const key = keyOf(assets[k]); const at = key ? mainTrack(comp).items.map((x: any) => x.media).lastIndexOf(key) : -1; if (at >= 0) { index = at + 1; break; } }
    const r = await addLibraryMedia(sb, u, comp, a);
    // joined at the end by the editor's own step, then moved to its place
    const joined = apply(r.comp, { op: "add_video", media: r.media_id } as any), mine = mainTrack(joined).items[mainTrack(joined).items.length - 1];
    const next = mainTrack(joined).items.length > mainTrack(comp).items.length ? placed(joined, mine.id, index, length as any) : joined;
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
/** How long a scene takes, said to the person before they pay. A 30 s take is far slower than a 15 s one: 13 min 43 s
 *  from the click to the film on live (job 22e43359, Dec 10 2026: one take, 13 min 16 s in the engine). */
export const minutesFor = (seconds: number): [number, number] => (seconds >= 30 ? [12, 16] : ENGINES.standard.minutes);
export function cartoonConfig(floor: number) {
  return { name: "Cartoon Channel Studio", limits: CARTOON_LIMITS,
    looks: CARTOON_LOOKS.map((id) => { const f = formatOf(id)!; return { id, name: f.name, line: f.line }; }),
    // a scene's lengths and shapes, the first of each chosen when the page opens; the price of each length is an AI Shorts
    // scene's (the cost at the margin floor)
    // (a story look's scenes are written, read cold and often written again: priced at the floor with that work, Dec 11
    // 2026; `prices` is the story looks' price, `prices_by_look` each look's own)
    lengths: CARTOON_LENGTHS, aspects: CARTOON_ASPECTS, prices: CARTOON_LENGTHS.map((seconds) => ({ seconds, credits: shortsCredits(seconds, floor, { story: true }), talk_credits: shortsCredits(seconds, floor, { story: true, revoice: true }), minutes: minutesFor(seconds) })),
    // `talk_credits`: a story scene where two or more characters talk is re-voiced (studio-revoice.ts) and costs that
    // (owner, Dec 12 2026: only talking scenes pay it); absent where a look is not re-voiced
    prices_by_look: Object.fromEntries(CARTOON_LOOKS.map((id) => { const story = formatOf(id)!.shots === "story"; return [id, CARTOON_LENGTHS.map((seconds) => ({ seconds, credits: shortsCredits(seconds, floor, { story }), ...(story ? { talk_credits: shortsCredits(seconds, floor, { story, revoice: true }) } : {}), minutes: minutesFor(seconds) }))]; })),
    character_credits: creditsForCost(CHARACTER_USD, floor), engine: { name: ENGINES.standard.name, minutes: ENGINES.standard.minutes },
    cast_note: "A pet, a toy or a character you drew can join the cast from your own picture. A photo of a person must be of an adult who agreed to appear." };
}

/** Signed addresses for many keys of one bucket in one call (createSignedUrls), or one by one where it is missing. */
async function signAll(sb: SupabaseClient, bucket: string, keys: string[]): Promise<Map<string, string | null>> {
  const st: any = sb.storage.from(bucket), out = new Map<string, string | null>(); if (!keys.length) return out;
  if (keys.length > 1 && typeof st.createSignedUrls === "function") {
    const r = await st.createSignedUrls(keys, 7200).catch(() => null);
    if (r && !r.error && Array.isArray(r.data)) { for (const x of r.data) if (x?.path) out.set(String(x.path), x.signedUrl ?? null); if (keys.every((k) => out.has(k))) return out; }
  }
  await Promise.all(keys.filter((k) => !out.has(k)).map(async (k) => { out.set(k, (await st.createSignedUrl(k, 7200)).data?.signedUrl ?? null); }));
  return out;
}
/** A show as the page gets it: its cast with a picture address each, and its episodes. */
export async function viewShow(sb: SupabaseClient, show: Show, jobs: any[]) {
  const ids = show.cast.map((c) => c.asset_id);
  const rows = ids.length ? ((await sb.from("studio_assets").select("id,object_key,status").eq("user_id", show.user_id).in("id", ids)).data ?? []) as any[] : [];
  // (Dec 21 2026: a one-off cast can hold many characters) every picture and pose signed in one call per bucket
  const okOf = (c: CastMember) => { const a = rows.find((r) => r.id === c.asset_id); return a && a.status === "ready" && a.object_key ? String(a.object_key) : null; };
  const pics = await signAll(sb, "studio-uploads", show.cast.map(okOf).filter(Boolean) as string[]);
  const poses = await signAll(sb, "studio-outputs", show.cast.map((c) => c.pose_key).filter(Boolean) as string[]);
  const cast = await Promise.all(show.cast.map(async (c) => {
    const key = okOf(c), ok = !!key;
    const s = key ? { data: { signedUrl: pics.get(key) ?? null } } : null;
    const sign = async (k?: string) => (k ? poses.get(k) ?? (await sb.storage.from("studio-outputs").createSignedUrl(k, 7200)).data?.signedUrl ?? null : null);
    const voice = c.voice ? { url: await sign(c.voice.key), seconds: c.voice.seconds, describe: c.voice.describe, n: Math.max(0, (c.voice_options ?? []).findIndex((o) => o.key === c.voice!.key)) } : null;
    const voice_options = await Promise.all((c.voice_options ?? []).map(async (o) => ({ url: await sign(o.key), seconds: o.seconds })));
    const { voice: _v, voice_options: _o, pose_key: _p, own_voice: own, ...rest } = c;
    const own_voice = own?.key ? { url: await sign(own.key), sample: own.sample_key ? await sign(own.sample_key) : null, seconds: own.seconds, notes: own.notes ?? [] } : null;
    return { ...rest, own_voice, picture: s?.data?.signedUrl ?? null, pose: await sign(c.pose_key ?? undefined), gone: !ok, voice, voice_options };
  }));
  return { id: show.id, name: show.name, look: show.look, cast, bible: show.bible ?? null, episodes: episodesOf(jobs.filter((j) => showOf(j)?.id === show.id)), created_at: show.created_at, updated_at: show.updated_at };
}

export function registerCartoon(app: Express, sbFn: () => SupabaseClient, deps: OwnDeps = {}) {
  const env = deps.env ?? process.env, log = deps.log ?? ((s: string) => console.log(s));
  const floor = async () => creditValueFloor((await import("./studio.js")).PLANS);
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
      const r = await showsRead((cols) => sb.from("studio_shows").select(cols).eq("user_id", u).eq("state", "live").order("updated_at", { ascending: false }).limit(CARTOON_LIMITS.shows_max));
      if (r.error) throw r.error;
      const shows = ((r.data ?? []) as any[]).filter((s) => studioOf(s) === "cartoon").map((s) => ({ ...s, cast: Array.isArray(s.cast) ? s.cast : [] })) as Show[];
      const jobs = await showJobs(sb, u, shows.map((s) => s.id));
      res.json({ ...cartoonConfig(await floor()), open: cartoonOpen(env), shows: await Promise.all(shows.map((s) => viewShow(sb, s, jobs))) });
    } catch (e) { fail(res, e, "list"); }
  });

  app.post("/api/studio/cartoon/shows", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn(), name = showName(req.body?.name), look = showLook(req.body?.look);
      const n = await sb.from("studio_shows").select("id").eq("user_id", u).eq("state", "live").limit(CARTOON_LIMITS.shows_max + 1);
      if ((n.data ?? []).length >= CARTOON_LIMITS.shows_max) throw new ShortsError("shows_full", `You can keep up to ${CARTOON_LIMITS.shows_max} shows. Delete one to start another.`, 400);
      const ins = await showsRead((cols) => sb.from("studio_shows").insert({ user_id: u, name, look, cast: [] }).select(cols).maybeSingle());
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

  // "magic next": three ideas for the next scene of an episode ({ episode, after? }) or for the next episode ({})
  app.post("/api/studio/cartoon/shows/:id/ideas", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try { const sb = sbFn(); res.json(await nextIdeas(sb, { ...deps, env, log }, u, await readShow(sb, u, req.params.id), req.body ?? {})); } catch (e) { fail(res, e, "ideas"); }
  });

  // a character's voice: made from its description (and how the person says it should sound), or another one picked
  app.post("/api/studio/cartoon/shows/:id/cast/:member/voice", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try { const sb = sbFn(), show = await makeVoice(sb, { ...deps, env, log }, u, await readShow(sb, u, req.params.id), String(req.params.member), req.body ?? {}); res.json({ show: await viewShow(sb, show, await showJobs(sb, u, [show.id])) }); }
    catch (e) { fail(res, e, "voice"); }
  });
  // the show bible: what is missing written (free), or the person's own changes
  app.post("/api/studio/cartoon/shows/:id/bible", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try { const sb = sbFn(), d = { ...deps, env, log }; let show = await readShow(sb, u, req.params.id); show = await writePersonalities(sb, d, u, show); show = await writeBible(sb, d, u, show); res.json({ show: await viewShow(sb, show, await showJobs(sb, u, [show.id])) }); }
    catch (e) { fail(res, e, "bible"); }
  });
  app.patch("/api/studio/cartoon/shows/:id/bible", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try { const sb = sbFn(), show = await setBible(sb, await readShow(sb, u, req.params.id), req.body ?? {}); res.json({ show: await viewShow(sb, show, await showJobs(sb, u, [show.id])) }); }
    catch (e) { fail(res, e, "bible"); }
  });
  // how each character acts: written for those without one (free), or the person's own words
  app.post("/api/studio/cartoon/shows/:id/personalities", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try { const sb = sbFn(), show = await writePersonalities(sb, { ...deps, env, log }, u, await readShow(sb, u, req.params.id)); res.json({ show: await viewShow(sb, show, await showJobs(sb, u, [show.id])) }); }
    catch (e) { fail(res, e, "personality"); }
  });
  app.post("/api/studio/cartoon/shows/:id/cast/:member/personality", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try { const sb = sbFn(), show = await setPersonality(sb, await readShow(sb, u, req.params.id), String(req.params.member), req.body?.text); res.json({ show: await viewShow(sb, show, await showJobs(sb, u, [show.id])) }); }
    catch (e) { fail(res, e, "personality"); }
  });
  app.post("/api/studio/cartoon/shows/:id/cast/:member/voice/pick", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try { const sb = sbFn(), show = await pickVoice(sb, u, await readShow(sb, u, req.params.id), String(req.params.member), req.body?.n); res.json({ show: await viewShow(sb, show, await showJobs(sb, u, [show.id])) }); }
    catch (e) { fail(res, e, "voice"); }
  });

  app.post("/api/studio/cartoon/shows/:id/episodes/:episode/edit", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try { res.json(await openEpisode(sbFn(), u, req.params.id, String(req.params.episode), { env, log })); }
    catch (e: any) { if (e?.code && e?.status && !(e instanceof ShortsError)) return res.status(e.status).json({ error: e.code, detail: e.message }); fail(res, e, "edit"); }
  });
}
