// Anime Studio, phase B1 (docs/anime/PLAN.md, approved Dec 15 2026): the show, the series the director writes, the
// cast and their voices. Built on Cartoon Channel Studio's shows (studio_shows, studio = 'anime'), cast jobs and voices.
//
//   POST /api/studio/anime/shows            { genre, idea, name? }  a new show; the director writes the series
//   GET  /api/studio/anime                  the person's Anime shows, genres, lengths and episode prices for their plan
//   POST /api/studio/anime/shows/:id/series { note? }  the director writes the series again (the cast already drawn is kept)
//   PATCH/DELETE /api/studio/anime/shows/:id
//   POST /api/studio/anime/shows/:id/cast   { job_id } a finished drawing, or { asset_id, name, describe? } the person's own
//   DELETE /api/studio/anime/shows/:id/cast/:member
//   POST /api/studio/anime/shows/:id/cast/:member/voice { sounds? }, .../voice/pick { n }
//   POST /api/studio/anime/oneoff/cast      { show_id, member_id }  a character copied into the one-off films (SEKAI v3)
// A drawn cast member is priced and run as Cartoon's (POST /api/studio/jobs with options.cartoon_cast { studio: "anime" }).
//
// The director: one Claude call writes the series as the planner in the owner's references does (world, rules, places,
// the season arc and the proposed cast with their parts). Nothing it writes costs the person credits; drawing a
// character, a voice and everything filmed are priced and charged on their own.
// Off until STUDIO_ANIME_ENABLED; admins only until STUDIO_ANIME_OPEN. NOT yet proven live (Dec 15 2026).
import { noteAnime, stoppedSomeone } from "./anime-watch.js";
import { randomUUID } from "node:crypto";
import type { Express } from "express";
import { raw as rawBody } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { CAST_ENDPOINT, CARTOON_LIMITS, addDrawnMember, castMax, counted, addOwnMember, episodesOf, makeVoice, memberDescribe, memberName, pickVoice, readShow, showJobs, showName, studioOf, viewShow, writeCast, type Show } from "./studio-cartoon.js";
import { ANIME_CUSTOM, SCREENPLAY_RATES, ANIME_FORMATS, ANIME_GENRES, ANIME_LANGUAGES, ANIME_MODES, ANIME_RATING, animeRating, animeEnabled, animeEpisodeAllowed, animeGenre, animeOpen, animeStyleRefs, screenplayCredits, shapeAspect, STYLE_REFS_MAX, screenAnimeText, type AnimeGenre, type AnimeMode, type AnimeShape, type AnimeTier } from "./studio-anime.js";
import { copyIntoOneoff, ensureOneoff, isOneoff } from "./studio-anime-oneoff.js";
import { SCREENPLAY_LIMITS } from "./studio-anime-screenplay.js";
import { EPISODE_LIMITS, FILM_CAST_MAX } from "./studio-anime-episode.js";
import { CHARACTER_USD, ShortsError, askModel, type BibleCharacter, type ShortsDeps, type ShowBible } from "./studio-shorts.js";
import { creditValueFloor, creditsForCost, type PlanLike } from "./studio-pricing.js";
import type { PlanId } from "./studio.js";
import { animeStyleOf, learnOwnStyle, presetStyle, stylesForPage, type ShowStyle, lookRefUrls } from "./studio-anime-styles.js";
import { recordCost } from "./studio-costs.js";
import { CUTOUT_USD, POSE_USD } from "./studio-anime-pose.js";
import { FAN_CHARACTER_USD, FAN_STORY_RULE, animeFanOn, canonCard, inspiredVersion, knownCharacter } from "./studio-anime-fan.js";
import { animeScope } from "./studio-anime-scope.js";
import { peopleOpen, WATERMARK_OFF } from "./studio-anime-people.js";
import { dismissPhoto, photoLooks, photoNotes, photoPrices, PHOTO_LIMITS, readPhoto, waitingPhotos } from "./studio-anime-photo.js";
import { registerRoom, roomFor } from "./studio-show-routes.js";
import { addOwnVoice, dropOwnVoice, forgetClip, OWN_VOICE_ASKS, OWN_VOICE_LIMITS, ownVoiceOf } from "./studio-anime-own-voice.js";
/** A SEKAI character: its sheet and its lobby pose (owner, Dec 19 2026: "8 credits, pose included"). */
export const ANIME_CHARACTER_USD = CHARACTER_USD + POSE_USD + CUTOUT_USD;

type Env = Record<string, string | undefined>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const words = (v: unknown, max: number) => String(v ?? "").replace(/\u0000/g, "").replace(/\s+/g, " ").trim().slice(0, max);
const phrase = (v: unknown, max: number) => words(v, max).replace(/[.\s]+$/, "");
const list = (v: unknown, n: number, max = 160) => (Array.isArray(v) ? v : []).map((x) => phrase(x, max)).filter(Boolean).slice(0, n);

export const ANIME_LIMITS = { idea_min: 12, idea_max: 2000, note_max: 300, series_per_hour: 8, places_max: 6, arc_max: 8, cast_proposed_max: 6 };

/** A place of the show. In phase B2 each gets its 3D set (a greybox the director lays out) and painted views. */
export type AnimePlace = { id: string; name: string; /** how it looks, for the painter */ describe: string; /** the layout, for the set builder: what stands where */ layout: string };
/** A character the director proposes: drawn only when the person asks (it costs credits). */
export type AnimeProposed = { name: string; /** the look, in words a picture model can draw */ describe: string; personality: string; role: string; part: Omit<BibleCharacter, "id">;
  /** whose voice it is, so a designed voice is right (live re-test Dec 16 2026: Iro was given a man's voice) */ voice_of?: "woman" | "man" | "neither" };
/** What Anime keeps in the show bible beside Cartoon's fields. */
export type AnimeSeries = { genre: AnimeGenre["id"]; idea: string; arc: string[]; places: AnimePlace[]; proposed: AnimeProposed[]; written_at?: string;
  /** the look the show is made in (studio-anime-styles.ts; Dec 19 2026): kept through every rewrite of the series */ style?: ShowStyle;
  /** made from its maker's own files (Dec 30 2026; studio-show-prepare.ts) */ from?: "files"; /** its episodes as the files have them */ plan?: import("./studio-show-prepare.js").PlanEpisode[]; /** the person named it themself */ named?: boolean; framed?: string };
export type AnimeBible = ShowBible & { anime?: AnimeSeries };
export const seriesOf = (show: Pick<Show, "bible">): AnimeSeries | null => ((show.bible as AnimeBible | null | undefined)?.anime ?? null);

// ---------------------------------------------------------------------------------------------------
// The director writes the series
// ---------------------------------------------------------------------------------------------------
export const SERIES_WRITER = (g: AnimeGenre) => [
  "You are the director and head writer of an original anime series. From the person's idea you write the series: the page every episode keeps to, the places it happens in, the season's arc and the main cast. Plain, vivid words; nothing the person did not ask for that changes their idea.",
  `The genre: ${g.name}. ${g.recipe}`,
  "For the show: `title` (2 to 40 characters, original); `logline` (one sentence: who it is about and what keeps happening); `world` (one or two sentences); `rules` (three to five short rules of how this world works, so stories stay believable); `tone` (one sentence); `relationships` (one or two sentences); `banned` (two to four things this show never does).",
  "`arc`: the season in four to eight beats, one short sentence each, from the first episode's hook to the finale. Each beat changes something for the hero.",
  "`places`: three to five places the series keeps returning to. For each: `name`; `describe` (how it looks and feels in anime: light, colours, two or three details a painter needs, at most 40 words); `layout` (what stands where, for building it as a simple 3D set: the ground, the main buildings or objects with rough sizes in metres and where they are, where people stand; at most 60 words).",
  "`cast`: three to five characters who clearly contrast. For each: `name` (original); `voice_of` (woman, man, or neither for a creature: whose voice they speak with); `describe` (the look only, for a character sheet: build, hair, eyes, clothes, colours, one signature item; at most 45 words; never an age under 18 for anyone in a romance); `personality` (one trait shown by what they do); `role` (hero, rival, mentor, friend, enemy, love interest...); `want`; `flaw` (as behaviour); `fear`; `filter` (how they see the world, in a few words); `voice` (three short rules for how they talk); `samples` (two lines they might say); `poses` (two or three poses or faces they are known for); `never` (two things they never do).",
  animeRating(),
].join("\n");
const S = { type: "string" } as const, L = { type: "array", items: { type: "string" } } as const;
export const SERIES_SCHEMA = { type: "object", additionalProperties: false, required: ["title", "logline", "world", "rules", "tone", "relationships", "banned", "arc", "places", "cast"],
  properties: { title: S, logline: S, world: S, rules: L, tone: S, relationships: S, banned: L, arc: L,
    places: { type: "array", items: { type: "object", additionalProperties: false, required: ["name", "describe", "layout"], properties: { name: S, describe: S, layout: S } } },
    cast: { type: "array", items: { type: "object", additionalProperties: false, required: ["name", "voice_of", "describe", "personality", "role", "want", "flaw", "fear", "filter", "voice", "samples", "poses", "never"],
      properties: { name: S, voice_of: { type: "string", enum: ["woman", "man", "neither"] }, describe: S, personality: S, role: S, want: S, flaw: S, fear: S, filter: S, voice: L, samples: L, poses: L, never: L } } } } } as const;

/** The director's answer, cleaned into the bible. Null when a part the episodes need is missing. */
export function seriesFrom(out: any, genre: AnimeGenre, idea: string, keep: ShowBible | null = null, now = Date.now()): { title: string; bible: AnimeBible } | null {
  const places: AnimePlace[] = (Array.isArray(out?.places) ? out.places : []).map((p: any) => ({ id: randomUUID(), name: phrase(p?.name, 40), describe: words(p?.describe, 320), layout: words(p?.layout, 480) }))
    .filter((p: AnimePlace) => p.name && p.describe && p.layout).slice(0, ANIME_LIMITS.places_max);
  const proposed: AnimeProposed[] = (Array.isArray(out?.cast) ? out.cast : []).map((c: any) => ({ name: phrase(c?.name, CARTOON_LIMITS.member_name_max), describe: words(c?.describe, CARTOON_LIMITS.describe_max), personality: words(c?.personality, 200), role: phrase(c?.role, 40), ...(["woman", "man", "neither"].includes(c?.voice_of) ? { voice_of: c.voice_of } : {}),
    part: { want: words(c?.want, 400), flaw: words(c?.flaw, 400), fear: words(c?.fear, 400), filter: words(c?.filter, 400), voice: list(c?.voice, 4), samples: list(c?.samples, 3), poses: list(c?.poses, 4), never: list(c?.never, 4) } }))
    .filter((c: AnimeProposed) => c.name.length >= CARTOON_LIMITS.name_min && c.describe.length >= CARTOON_LIMITS.describe_min && c.part.want && c.part.flaw && c.part.voice.length)
    // a proposal that names someone else's character, or breaks the rating, is dropped (the screen runs on every word)
    .filter((c: AnimeProposed) => !screenAnimeText(`${c.name} ${c.describe} ${c.personality}`)).slice(0, ANIME_LIMITS.cast_proposed_max);
  const title = phrase(out?.title, CARTOON_LIMITS.name_max);
  const top = { logline: words(out?.logline, 400), world: words(out?.world, 400), rules: list(out?.rules, 6), tone: words(out?.tone, 400), relationships: words(out?.relationships, 400),
    places: places.map((p) => `${p.name}: ${p.describe}`), running_gags: [] as ShowBible["running_gags"], banned: list(out?.banned, 6) };
  if (!top.logline || !top.world || places.length < 2 || proposed.length < 2 || screenAnimeText(`${title} ${top.logline} ${top.world}`)) return null;
  return { title, bible: { ...top, characters: keep?.characters ?? [], written_at: new Date(now).toISOString(),
    anime: { genre: genre.id, idea, arc: list(out?.arc, ANIME_LIMITS.arc_max, 240), places, proposed, written_at: new Date(now).toISOString(), ...((keep as AnimeBible | null)?.anime?.style ? { style: (keep as AnimeBible).anime!.style } : {}) } } };
}

const seriesAsked = new Map<string, number[]>();
export function forgetSeries() { seriesAsked.clear(); }
/** The director writes (or rewrites) the series of a show. The cast already drawn keeps its parts. */
export async function writeSeries(sb: SupabaseClient, d: ShortsDeps, u: string, show: Show, raw: { genre?: unknown; idea?: unknown; note?: unknown; style?: ShowStyle; /** the idea names someone else's character (the person went on past the heads-up) */ fan?: boolean; /** the finished film it grows from, in words (studio-anime-from-film.ts) */ film?: string } = {}, now = Date.now()): Promise<Show> {
  const had = seriesOf(show), genre = animeGenre(raw.genre ?? had?.genre);
  if (!genre) throw new ShortsError("anime_genre", `Pick a genre: ${ANIME_GENRES.map((g) => g.name).join(", ")}.`, 400);
  const idea = words(raw.idea ?? had?.idea, ANIME_LIMITS.idea_max), note = words(raw.note, ANIME_LIMITS.note_max);
  if (idea.length < ANIME_LIMITS.idea_min) throw new ShortsError("anime_idea_short", "Tell us your idea in a sentence or two: who it is about and what happens to them.", 400);
  const refused = screenAnimeText(`${idea} ${note}`, { written: true }); if (refused) throw new ShortsError("anime_refused", refused, 422);
  const asked = (seriesAsked.get(u) ?? []).filter((t) => now - t < 3600_000);
  if (asked.length >= ANIME_LIMITS.series_per_hour) throw new ShortsError("anime_series_many", "That is a lot of rewrites for one hour. Try again a little later.", 429);
  seriesAsked.set(u, [...asked, now]);
  // (a show may hold 50, Dec 26 2026: the series is written around the first twelve; the rest are named)
  const drawn = show.cast.slice(0, 12).map((c) => `${c.name}: ${c.describe}`), others = show.cast.slice(12).map((c) => c.name);
  // a show with named characters is written by the director that keeps them (studio-anime-director.ts fan)
  const fanShow = raw.fan === true || show.cast.some((c) => (c as any).fan);
  // the director: GPT-6.3 Astra (owner, Dec 15 2026), Claude when Astra does not answer (studio-anime-director.ts)
  const out = await (await import("./studio-anime-director.js")).askDirector(d, { system: SERIES_WRITER(genre) + (fanShow ? `\n${FAN_STORY_RULE}` : ""), fan: fanShow, schema: SERIES_SCHEMA as any, max_tokens: 8000, attempt_ms: 150_000,
    user: [`The person's idea: ${idea}`, raw.style ? `The series is drawn in this look, so write a world, places and characters that suit it: ${raw.style.name}. ${raw.style.bible.slice(0, 600)}` : (show.bible as AnimeBible | null)?.anime?.style ? `The series is drawn in this look: ${(show.bible as AnimeBible).anime!.style!.name}.` : null, show.name && !/^New show/i.test(show.name) ? `The show is called "${show.name}" (keep the name).` : null,
      drawn.length ? `These characters are already drawn and must stay in the cast exactly as they are: ${drawn.join("; ")}.${others.length ? ` Also drawn, to be used in episodes: ${others.join(", ")}.` : ""}` : null,
      raw.film || null,
      note ? `What the person wants changed this time: ${note}` : null].filter(Boolean).join("\n\n") }, "anime_series", u);
  // (a new show's look rides in on its first series; a rewrite keeps the look already kept)
  const keep = raw.style ? ({ ...(show.bible ?? {}), anime: { ...((show.bible as AnimeBible | null)?.anime ?? {}), style: raw.style } } as any) : show.bible ?? null;
  const made = seriesFrom(out, genre, idea, keep, now);
  if (!made) throw new ShortsError("anime_series_failed", "The series did not come out right. Try again, or say a little more about your idea.", 502, true);
  const name = show.name && !/^New show/i.test(show.name) ? show.name : showName(made.title);
  const r = await sb.from("studio_shows").update({ name, bible: made.bible, updated_at: new Date(now).toISOString() }).eq("id", show.id).eq("user_id", u);
  if (r.error) throw r.error;
  return fillParts({ ...show, name, bible: made.bible });
}

/** Writes what fillParts added (the drawn character's part and personality), once. */
export async function saveParts(sb: SupabaseClient, show: Show): Promise<Show> {
  const f = fillParts(show); if (f === show) return show;
  // (the cast goes the way every cast is written, so a character that joined meanwhile is not wiped: Dec 24 2026)
  const saved = await writeCast(sb, show, f.cast);
  const r = await sb.from("studio_shows").update({ bible: f.bible, updated_at: new Date().toISOString() }).eq("id", show.id).eq("user_id", show.user_id).select("updated_at").maybeSingle();
  if (r.error) throw r.error;
  return { ...saved, bible: f.bible, ...((r.data as any)?.updated_at ? { updated_at: (r.data as any).updated_at } : {}) };
}
/** A drawn character takes the part the director wrote for it (matched by name), so the writer knows how it acts. */
export function fillParts(show: Show): Show {
  const s = seriesOf(show); if (!s || !show.bible) return show;
  const have = new Set((show.bible.characters ?? []).map((b) => b.id));
  const add: BibleCharacter[] = show.cast.filter((c) => !have.has(c.id)).flatMap((c) => { const p = s.proposed.find((x) => x.name.toLowerCase() === c.name.toLowerCase()); return p ? [{ id: c.id, ...p.part }] : []; });
  const cast = show.cast.map((c) => { const p = s.proposed.find((x) => x.name.toLowerCase() === c.name.toLowerCase()); return p && !c.personality ? { ...c, personality: p.personality } : c; });
  return add.length || cast.some((c, i) => c !== show.cast[i]) ? { ...show, cast, bible: { ...show.bible, characters: [...(show.bible.characters ?? []), ...add] } } : show;
}

// ---------------------------------------------------------------------------------------------------
// Cast and voices
// ---------------------------------------------------------------------------------------------------
/** The price and request of a drawn Anime character: `{ studio: "anime", show_id, name, describe }`. Rated by Anime's
 *  rules (fights and drawn blood allowed), not Cartoon's. Runs as Cartoon's cast job (studio-instruments.ts). */
export async function quoteAnimeCast(sb: SupabaseClient, u: string, raw: any, plans: PlanLike[], o: { admin: boolean; env?: Env; deps?: ShortsDeps; /** a character drawn for one film (UTSUSHI New characters) */ filmOnly?: boolean; /** who it is, when the person's own words were already read (designCopyCharacters) */ known?: string | null }) {
  const env = o.env ?? process.env;
  if (!animeEnabled(env) || (!animeOpen(env) && !o.admin)) throw new ShortsError("anime_unknown", "Anime Studio is not open yet", 404);
  const show = await readShow(sb, u, raw?.show_id, "anime");
  if (!o.filmOnly && counted(show.cast).length >= castMax(show)) throw new ShortsError("cast_full", `A show can have up to ${castMax(show)} characters. Take one out to add another.`, 400);
  const name = memberName(raw?.name, o.filmOnly ? [] : show.cast), said = memberDescribe(raw?.describe, o.filmOnly ? undefined : CARTOON_LIMITS.anime_describe_max); // (a film-only one is numbered when it joins)
  const refused = screenAnimeText(`${name} ${said}`); if (refused) throw new ShortsError("anime_refused", refused, 422);
  // someone else's character (owner, Dec 19 2026): with named characters allowed, a heads-up first (409 fan_notice, the
  // page shows it and asks again with fan_ok), then drawn on the engine that accepts a plain request for it
  const fan = animeFanOn(env, o.admin) ? o.known || await knownCharacter(`${name}: ${said}`, { ...(o.deps ?? {}), env, user: u }) : null;
  // (someone else's character keeps the short look it always had: nothing longer was tried against the engines' refusals)
  const describe = fan ? memberDescribe(said) : said;
  if (fan && raw?.fan_ok !== true) throw new ShortsError("fan_notice", fan, 409);
  // (a film-only one costs the same famous or not: no lobby pose, a better picture instead; studio-anime-copy.ts)
  const usd = fan && !o.filmOnly ? FAN_CHARACTER_USD : ANIME_CHARACTER_USD, floor = creditValueFloor(plans), credits = creditsForCost(usd, floor);
  const st = (show.bible as AnimeBible | null)?.anime?.style, looks = o.filmOnly || fan ? null : await (await import("./studio-show-use.js")).showLooks(sb, env, u, show.id);
  return { tool: "instrument" as const, credits,
    options: { endpoint: CAST_ENDPOINT, cartoon_cast: { studio: "anime", show_id: show.id, look: "anime", name, describe, ...styleForCast(show), pose_n: show.cast.length, ...(st ? { style_frame: st.frame } : {}), ...(looks ? { own_look: looks, /** (which of these rules this drawing needs is asked in the job) */ own_look_sort: true } : {}), ...(fan ? { fan } : {}) }, look_title: `${name} · ${show.name}`, usd, cost_usd: usd, priced_by: "table" as const, units: 1, output: "image" as const, params: {}, inputs: {} },
    summary: `${name}, drawn for ${show.name} · about a minute · not charged if it cannot be drawn`, floor };
}

/** How a show's characters are drawn: its look's sheet wording, and for the person's own look the first of their
 *  pictures as the style reference (Dec 19 2026). Shows made before looks existed are drawn as before. */
export function styleForCast(show: Show): { style_sheet?: string; style_ref_key?: string; style_ref_urls?: string[] } {
  const st = (show.bible as AnimeBible | null)?.anime?.style; if (!st) return {};
  const ref = st.id === "own" ? (st.refs ?? []).find((r) => r.kind === "image")?.key : undefined;
  const urls = st.id !== "own" ? lookRefUrls(st.id) : [];
  return { style_sheet: st.sheet, ...(ref ? { style_ref_key: ref } : {}), ...(urls.length ? { style_ref_urls: urls } : {}) };
}

/** The voice writer for an Anime show: its genre's wording, never "an animated comedy". */
export const animeVoiceWriter = (g: AnimeGenre) => [
  "You write the description ElevenLabs voice design gets, for one character of an original anime series. Answer with one short sentence only.",
  `Describe only how the voice sounds: pitch, energy, texture, pace and accent, in at most 30 words. Start with "A" and call it ${g.voice}, naming the character's role (a hero, a rival, a mentor, a shopkeeper).`,
  "Never mention children, kids, a young age, school, or any real person, voice actor or existing character: the service refuses those.",
  "Say whether it is a woman's or a man's voice, as the character is written (their look and the pronouns used for them); a voice of the wrong sex is the worst mistake you can make.",
  "Each character must be told apart by ear: when you are given the voices the show already has, make this one clearly different from every one of them in at least two of pitch (high, middle, low), pace (quick, steady, slow) and texture (raspy, smooth, breathy, booming).",
  "When the person says how it should sound, follow that.",
].join("\n");

// ---------------------------------------------------------------------------------------------------
// What the page is given
// ---------------------------------------------------------------------------------------------------
const TIERS: AnimeTier[] = ["standard", "best"];
/** Every film the page offers, priced (SEKAI v3 screenplay prices, studio-anime.ts screenplayCredits), with what the
 *  person's plan allows (memory inform-dont-block: shown to everyone, never hidden). One row per shape, length, mode and
 *  tier. A wide film of 3 or 5 minutes is an episode (Creator or Studio); every other length is a short. */
export function animePrices(plan: PlanId | null, floor: number) {
  // (look_credits: the same film with a look, its first frame painted in it: a show's look or a clip it follows)
  const out: Array<{ shape: AnimeShape; aspect: "16:9" | "9:16"; kind: "short" | "episode"; seconds: number; minutes: number | null; mode: AnimeMode; tier: AnimeTier; credits: number; look_credits: number; ok: boolean; needs?: PlanId; why?: string }> = [];
  const lengths: Array<{ shape: AnimeShape; kind: "short" | "episode"; seconds: number; minutes: number | null }> = [
    ...ANIME_FORMATS.tall.seconds.map((x) => ({ shape: "tall" as const, kind: "short" as const, seconds: x, minutes: null })),
    ...ANIME_FORMATS.wide.seconds.map((x) => ({ shape: "wide" as const, kind: "short" as const, seconds: x, minutes: null })),
    ...ANIME_FORMATS.wide.minutes.map((x) => ({ shape: "wide" as const, kind: "episode" as const, seconds: x * 60, minutes: x }))];
  for (const l of lengths) for (const mode of ANIME_MODES) for (const tier of TIERS) {
    const a = l.kind === "episode" ? animeEpisodeAllowed(plan, mode, Number(l.minutes)) : plan ? { ok: true as const } : { ok: false as const, needs: "starter" as PlanId, why: "Making films needs a plan." };
    out.push({ ...l, aspect: shapeAspect(l.shape), mode, tier, credits: screenplayCredits(tier, l.seconds, floor), look_credits: screenplayCredits(tier, l.seconds, floor, true), ok: a.ok, ...("needs" in a ? { needs: a.needs, why: a.why } : {}) });
  }
  return out;
}
/** Episode prices as the page before v3 read them (wide 3 and 5 minutes; 10 minutes came off the main row). */
export function animeEpisodeOptions(plan: PlanId | null, floor: number) {
  return animePrices(plan, floor).filter((p) => p.kind === "episode").map(({ mode, minutes, tier, credits, ok, needs, why }) => ({ mode, minutes: Number(minutes), tier, credits, ok, ...(needs ? { needs, why } : {}) }));
}
/** Short prices as the page before v3 read them (tall shorts). */
export function animeShortOptions(floor: number) {
  return animePrices("studio", floor).filter((p) => p.kind === "short" && p.shape === "tall").map(({ mode, seconds, tier, credits }) => ({ mode, seconds, tier, credits }));
}
export function animeConfig(plan: PlanId | null, floor: number) {
  return { genres: ANIME_GENRES.map(({ id, name, jp, line }) => ({ id, name, jp, line })), /** a storyboard's settings can change (Dec 26 2026) */ film_settings: true, episode_minutes: ANIME_FORMATS.wide.minutes, short_seconds: ANIME_FORMATS.tall.seconds,
    formats: ANIME_FORMATS, modes: ANIME_MODES, prices: animePrices(plan, floor),
    // a length of one's own (Dec 21 2026): the range, and the per-second formula the page prices it with (the same as
    // screenplayCredits: credits = ceil(usd / ((1 - margin) x floor)), usd = seconds x (draft + upscale or finalize) + writing)
    custom: { ...ANIME_CUSTOM, rates: SCREENPLAY_RATES, floor, margin: 0.5 },
    episodes: animeEpisodeOptions(plan, floor), shorts: animeShortOptions(floor), languages: ANIME_LANGUAGES, default_language: "en" as const, plan, copy_character_credits: creditsForCost(ANIME_CHARACTER_USD - CHARACTER_USD + 0.15, floor), character_credits: creditsForCost(ANIME_CHARACTER_USD, floor), ...(animeFanOn() ? { fan_character_credits: creditsForCost(FAN_CHARACTER_USD, floor) } : {}),
    limits: { idea_min: ANIME_LIMITS.idea_min, idea_max: ANIME_LIMITS.idea_max, cast_max: CARTOON_LIMITS.anime_cast_max, film_cast_max: FILM_CAST_MAX, oneoff_cast_max: CARTOON_LIMITS.oneoff_cast_max, shows_max: CARTOON_LIMITS.shows_max, note_max: EPISODE_LIMITS.note_max, script_max: SCREENPLAY_LIMITS.script_max, /** how a character looks */ look_max: CARTOON_LIMITS.anime_describe_max, /** a storyboard says how everyone will look, and it can be changed there */ film_looks: true, refs_max: SCREENPLAY_LIMITS.refs_max }, styles: stylesForPage() };
}
/** The person's own things, for whoever is asking: null when a thing is not open to them. */
export function peopleConfig(floor: number, env: Env = process.env) {
  return { photo: peopleOpen("photo", env) ? { looks: photoLooks(), looks_max: PHOTO_LIMITS.looks_max, credits: photoPrices(floor, env) } : null,
    own_voice: peopleOpen("own_voice", env) ? { asks: OWN_VOICE_ASKS, send_s: OWN_VOICE_LIMITS.send_s, good_min_s: OWN_VOICE_LIMITS.good_min_s, good_max_s: OWN_VOICE_LIMITS.good_max_s } : null,
    watermark: peopleOpen("watermark", env) ? { off: WATERMARK_OFF, every_s: 10 } : null };
}
async function viewAnime(sb: SupabaseClient, show: Show) {
  const [v, films, photo_picks] = await Promise.all([viewShow(sb, show, await showJobs(sb, show.user_id, [show.id])), (await import("./studio-anime-order.js")).filmsOf(sb, show.user_id, show).catch((e: any) => { console.log(`[anime] films not read ${JSON.stringify({ show: show.id, error: String(e?.message ?? e).slice(0, 200) })}`); return []; }),
    waitingPhotos(sb, show.user_id, show).catch((e: any) => { console.log(`[anime] drawings not read ${JSON.stringify({ show: show.id, error: String(e?.message ?? e).slice(0, 200) })}`); return []; })]);
  const s = seriesOf(show);
  return { ...v, photo_picks, bible: show.bible ? { logline: show.bible.logline, world: show.bible.world, rules: show.bible.rules, tone: show.bible.tone } : null,
    style: s?.style ? { id: s.style.id, jp: s.style.jp, name: s.style.name, ...(s.style.id === "own" ? { learned: s.style.frame.replace(/^a frame in exactly this look: /, ""), refs: (s.style.refs ?? []).length } : {}) } : null,
    series: s ? { ...(s.from ? { from: s.from } : {}), ...(s.plan?.length ? { plan: s.plan } : {}), genre: s.genre, idea: s.idea, arc: s.arc, places: s.places.map(({ set, ...p }: any) => ({ ...p, built: !!set })), proposed: s.proposed.map(({ part: _p, ...p }) => ({ ...p, drawn: show.cast.some((c) => c.name.toLowerCase() === p.name.toLowerCase()) })) } : null,
    films };
}

// ---------------------------------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------------------------------
export function registerAnime(app: Express, sbFn: () => SupabaseClient, deps: ShortsDeps & { planOf?: (sb: SupabaseClient, u: string) => Promise<PlanId | null> } = {}) {
  const env = deps.env ?? process.env, log = deps.log ?? ((s: string) => console.log(s));
  const floor = async () => creditValueFloor((await import("./studio.js")).PLANS);
  const planOf = deps.planOf ?? (async (sb: SupabaseClient, u: string) => { const r = await sb.from("studio_customers").select("plan_id,status").eq("user_id", u).maybeSingle(); const c = r.data as any; return (c && ["active", "trialing"].includes(String(c.status)) ? c.plan_id ?? null : null) as PlanId | null; });
  // who may use named characters, recorded once per request for everything the request runs (studio-anime-scope.ts)
  app.use("/api/studio/anime", (req: any, _res: any, next: any) => {
    (async () => (req.auth && "user_id" in req.auth ? (await import("./studio-admin-auth.js")).isStudioAdmin(req, sbFn(), env) : false))().catch(() => false)
      .then((admin) => animeScope.run({ admin: !!admin, copy: /^\/copy(\/|$)/.test(String(req.path ?? "")) || (req.method === "POST" && req.body?.copy != null && typeof req.body.copy === "object") }, next));
  });
  const gate = async (req: any, res: any): Promise<string | null> => {
    const u = req.auth && "user_id" in req.auth ? req.auth.user_id : null;
    if (!u) { res.status(401).json({ error: "unauthorized" }); return null; }
    if (!animeEnabled(env)) { res.status(503).json({ error: "tool_not_open", detail: "Anime Studio is not switched on yet" }); return null; }
    if (!animeOpen(env) && !(await (await import("./studio-admin-auth.js")).isStudioAdmin(req, sbFn(), env))) { res.status(503).json({ error: "tool_not_open", detail: "Anime Studio opens soon" }); return null; }
    return u;
  };
  const fail = (res: any, e: any, where: string) => {
    // (every answer that stopped someone is kept for the owner's alert, a planned one too: Dec 20 to 24 2026, about 20
    //  "could not be checked just now" answers and two lost scripts reached nobody; anime-watch.ts)
    if (e instanceof ShortsError) { if (stoppedSomeone(e)) noteAnime(sbFn, { code: e.code, stage: where, user_id: res?.req?.auth?.user_id ?? null, detail: `${where}: ${(e as any).why || e.message}` }, log); return res.status(e.status).json({ error: e.code, detail: e.message }); }
    log(`[anime] ${where} ${String(e?.message ?? e).slice(0, 200)}`);
    // (Dec 21 2026: every Action only film failed to save on a database check, and the person saw only "That did not
    // work just now"): said plainly as ours, and kept in studio_failures so the owner is emailed (failure-watch.ts)
    void Promise.resolve(sbFn().from("studio_failures").insert({ kind: "failed", code: "anime_route_error", tool: "anime", stage: where, user_id: res?.req?.auth?.user_id ?? null, detail: `${where}: ${String(e?.message ?? e).slice(0, 600)}` })).catch(() => undefined);
    res.status(500).json({ error: "internal_error", detail: "It stopped on our side, and we have been told. Nothing was charged. Try again in a few minutes." });
  };
  const d = (): ShortsDeps => ({ ...deps, env, log });
  // (true of every anime film: Kling or the dub gives a character without a made voice one when it speaks)
  const voiceDeps = (show: Show) => ({ ...d(), whenFull: "Your film doesn't need it: characters still get a voice when they speak.", voiceWriter: animeVoiceWriter(animeGenre(seriesOf(show)?.genre) ?? ANIME_GENRES[0]) });
  // (the person's shows; their hidden one-off show is left out and does not count toward the limit)
  const live = async (sb: SupabaseClient, u: string) => {
    const r = await sb.from("studio_shows").select("id,user_id,name,look,cast,created_at,updated_at,bible,studio").eq("user_id", u).eq("state", "live").eq("studio", "anime").order("updated_at", { ascending: false }).limit(CARTOON_LIMITS.shows_max + 2);
    if (r.error) throw r.error;
    return ((r.data ?? []) as any[]).filter((s) => studioOf(s) === "anime" && !isOneoff(s)).slice(0, CARTOON_LIMITS.shows_max).map((s) => ({ ...s, cast: Array.isArray(s.cast) ? s.cast : [] })) as Show[];
  };
  /** A show's routes that do not apply to the one-off show (it has no series, name or removal of its own). */
  const notOneoff = (show: Show) => { if (isOneoff(show)) throw new ShortsError("oneoff_show", "That is your one-off films, not a show.", 400); return show; };

  // Copy an animation (Dec 21 2026; studio-anime-copy.ts): the clip read for copying, its characters with their frames
  // UTSUSHI's New characters (owner, Dec 21 2026: "draw each one"): original characters for the clip's roles, designed
  // for the person's place and story, to be drawn before the film is written
  app.post("/api/studio/anime/copy/design", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const C = await import("./studio-anime-copy.js");
      if (!C.animeCopyOpen(env) && !(await (await import("./studio-admin-auth.js")).isStudioAdmin(req, sbFn(), env))) return res.status(503).json({ error: "tool_not_open", detail: "Copy an animation opens soon" });
      res.json(await C.designCopyCharacters(sbFn(), { ...d(), user: u } as any, u, req.body ?? {}));
    } catch (e) { fail(res, e, "copy design"); }
  });
  app.post("/api/studio/anime/copy/read", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const C = await import("./studio-anime-copy.js");
      if (!C.animeCopyOpen(env) && !(await (await import("./studio-admin-auth.js")).isStudioAdmin(req, sbFn(), env))) return res.status(503).json({ error: "tool_not_open", detail: "Copy an animation opens soon" });
      const sb = sbFn(); // (heard beside the read, kept after it: each read writes the upload's whole probe)
      const L = await import("./studio-anime-listen.js"), id = String(req.body?.asset_id ?? ""), hearing = L.hearClip(sb, d(), u, id);
      const read = await C.readAnimeCopy(sb, d(), u, id), talk = await hearing; await L.keepTalk(sb, u, id, talk).catch(() => undefined);
      res.json({ ...await C.copyForPage(sb, read), talk: talk ? { kind: talk.kind, language: talk.language } : null });
    } catch (e) { fail(res, e, "copy read"); }
  });
  // Toonshift (owner, Dec 23 2026; studio-toonshift.ts): a clip of real people, read: who is in it, their voices, the price
  const toonOpen = async (req: any) => (await import("./studio-toonshift.js")).toonshiftOpen(env, await (await import("./studio-admin-auth.js")).isStudioAdmin(req, sbFn(), env).catch(() => false));
  app.post("/api/studio/anime/toonshift/read", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const T = await import("./studio-toonshift.js");
      if (!(await toonOpen(req))) return res.status(503).json({ error: "tool_not_open", detail: "Toonshift opens soon" });
      const sb = sbFn(), read = await T.readToonClip(sb, d(), u, req.body ?? {}); res.json({ ...(await T.toonForPage(sb, read)), prices: T.toonPrices(read, await floor()) });
    } catch (e) { fail(res, e, "toonshift read"); }
  });
  // advanced mode: the show's production room, its files, chat, places and the film editor (studio-show-routes.ts; Dec 29 2026)
  registerRoom(app, sbFn, { env, log, gate, fail, d, floor });
  app.get("/api/studio/anime", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn(), shows = await live(sb, u);
      // the one-off films (SEKAI v3): made the first time the page is opened; a failure here never hides the shows
      const oneoff = await ensureOneoff(sb, u).then((s) => viewAnime(sb, s), (e: any) => { log(`[anime] one-off not read ${JSON.stringify({ error: String(e?.message ?? e).slice(0, 200) })}`); return null; });
      const fl = await floor();
      res.json({ ...animeConfig(await planOf(sb, u), fl), people: peopleConfig(fl, env), toonshift: await toonOpen(req), room: await roomFor(req, sb, env), open: animeOpen(env), style_refs: animeStyleRefs(env) ? { max: STYLE_REFS_MAX } : null, shows: await Promise.all(shows.map((s) => viewAnime(sb, fillParts(s)))), oneoff });
    } catch (e) { fail(res, e, "list"); }
  });

  // a character from another of the person's shows, copied into their one-off films (the same picture and voice)
  app.post("/api/studio/anime/oneoff/cast", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try { const sb = sbFn(); res.json({ oneoff: await viewAnime(sb, await copyIntoOneoff(sb, u, req.body ?? {})) }); }
    catch (e) { fail(res, e, "oneoff cast"); }
  });

  // a finished film grown into a show (Dec 26 2026; studio-anime-from-film.ts): who comes along, before anything is made
  app.get("/api/studio/anime/shows/:id/episodes/:episode/people", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try { const sb = sbFn(), F = await import("./studio-anime-from-film.js"); res.json(await F.filmForPage(sb, await F.readFilm(sb, u, { show_id: req.params.id, episode_id: req.params.episode }))); }
    catch (e) { fail(res, e, "film people"); }
  });
  // four ways on from the film, to tap instead of a blank box (studio-anime-next.ts)
  app.post("/api/studio/anime/shows/:id/episodes/:episode/next", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try { const sb = sbFn(), F = await import("./studio-anime-from-film.js"), N = await import("./studio-anime-next.js"); res.json(await N.nextIdeas(d(), u, await F.readFilm(sb, u, { show_id: req.params.id, episode_id: req.params.episode }), req.body)); }
    catch (e) { fail(res, e, "next ideas"); }
  });
  // more than a show holds: the owner is emailed
  app.post("/api/studio/anime/shows/:id/more-characters", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try { const sb = sbFn(); res.json(await (await import("./studio-anime-from-film.js")).askForMore(sb, { env, log, ...(deps.fetch ? { fetch: deps.fetch } : {}), plan: await planOf(sb, u).catch(() => null) }, u, { ...(req.body ?? {}), show_id: req.params.id })); }
    catch (e) { fail(res, e, "more characters"); }
  });

  app.post("/api/studio/anime/shows", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try {
      // (from their own files, Dec 30 2026: the show is there at once, and its files say what it is)
      if (req.body?.start === "files") { const sb = sbFn(); if (!(await roomFor(req, sb, env))) return res.status(503).json({ error: "tool_not_open", detail: "Advanced mode opens soon" }); return res.status(201).json({ show: await viewAnime(sb, await (await import("./studio-show-new.js")).showFromFiles(sb, u, req.body)) }); }
      const sb = sbFn(), idea = words(req.body?.idea, ANIME_LIMITS.idea_max);
      // the look first (Dec 19 2026): a preset, or the person's own pictures learned now; the genre is the look's
      // unless the person chose one
      const F = req.body?.from != null ? await import("./studio-anime-from-film.js") : null, film = F ? await F.readFilm(sb, u, req.body.from) : null;
      const preset = animeStyleOf(req.body?.style), own = req.body?.style === "own", filmsOwn = !!film && (req.body?.style == null || req.body.style === "film");
      if (req.body?.style != null && !preset && !own && !filmsOwn) throw new ShortsError("anime_style", "Pick a look for your series.", 400);
      const genre = animeGenre(req.body?.genre) ?? animeGenre(preset?.genre) ?? (film ? animeGenre(F!.filmGenre(film.ep)) : req.body?.style != null ? ANIME_GENRES[0] : null);
      if (!genre) throw new ShortsError("anime_genre", `Pick a genre: ${ANIME_GENRES.map((g) => g.name).join(", ")}.`, 400);
      if (idea.length < ANIME_LIMITS.idea_min) throw new ShortsError("anime_idea_short", "Tell us your idea in a sentence or two: who it is about and what happens to them.", 400);
      // (a finished film grown into a show, Dec 26 2026: its people come along, and it starts in the film's look)
      const typed = words(req.body?.name, CARTOON_LIMITS.name_max), refused = screenAnimeText(`${typed} ${idea}`, { written: true }); if (refused) throw new ShortsError("anime_refused", refused, 422);
      if ((await live(sb, u)).length >= CARTOON_LIMITS.shows_max) throw new ShortsError("shows_full", `You can keep up to ${CARTOON_LIMITS.shows_max} shows. Delete one to start another.`, 400);
      if (animeFanOn(env) && req.body?.fan_ok !== true) { const fan = await knownCharacter(`${typed} ${idea}`, { ...d(), user: u }); if (fan) throw new ShortsError("fan_notice", fan, 409); }
      let style: ShowStyle | undefined = preset ? presetStyle(preset) : undefined;
      if (own) { const l = await learnOwnStyle(sb, u, req.body?.style_refs, { env, fetch: deps.fetch, log }); const { short: _s, usd, ...kept } = l; style = kept;
        recordCost({ job_id: null, user_id: u, tool: "instrument", provider: "fal", product: "openrouter google/gemini-4-hydrogen", source: "anime_own_look", units: { calls: 1, images: (l.refs ?? []).length }, usd, basis: usd === 0.03 ? "list" : "metered", note: "SEKAI: the person's own look learned" } as any); }
      if (filmsOwn) style = await F!.filmLook(sb, d(), u, film!.ep);
      const come = film ? await F!.castFromFilm(sb, d(), u, film, F!.chosen(film.people, req.body.from.cast)) : null;
      if (come?.cast.length) { const no = screenAnimeText(come.cast.map((c) => c.name).join(" ")); if (no) throw new ShortsError("anime_refused", no, 422); }
      const name = typed.length >= CARTOON_LIMITS.name_min ? showName(typed) : `New show ${new Date().toISOString().slice(0, 10)}`;
      const ins = await sb.from("studio_shows").insert({ user_id: u, name, look: "anime", studio: "anime", cast: come?.cast ?? [], bible: null }).select("id,user_id,name,look,cast,created_at,updated_at,bible,studio").maybeSingle();
      if (ins.error || !ins.data) throw ins.error ?? new Error("show not made");
      let show: Show;
      try { show = await writeSeries(sb, d(), u, { ...(ins.data as any), cast: come?.cast ?? [], ...(come?.parts.length ? { bible: { characters: come.parts } } : {}) }, { genre: genre.id, idea, ...(style ? { style } : {}), ...(film ? { film: F!.filmWords(film.ep, come!.undrawn) } : {}), ...(animeFanOn(env) && req.body?.fan_ok === true ? { fan: true } : {}) }); }
      // (the film's window stays open to try again: a show with nobody's series in it is not left behind)
      catch (e) { if (film) await sb.from("studio_shows").update({ state: "removed", updated_at: new Date().toISOString() }).eq("id", (ins.data as any).id).eq("user_id", u); throw e; }
      // (the parts the series wrote for the people who came along are kept with it, as a drawn one's are)
      if (film) show = await saveParts(sb, await readShow(sb, u, show.id, "anime"));
      res.status(201).json({ show: await viewAnime(sb, show) });
    } catch (e) { fail(res, e, "make"); }
  });

  app.post("/api/studio/anime/shows/:id/series", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try { const sb = sbFn(), show = await writeSeries(sb, d(), u, notOneoff(await readShow(sb, u, req.params.id, "anime")), req.body ?? {}); res.json({ show: await viewAnime(sb, show) }); }
    catch (e) { fail(res, e, "series"); }
  });

  app.patch("/api/studio/anime/shows/:id", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn(), show = notOneoff(await readShow(sb, u, req.params.id, "anime")), name = showName(req.body?.name);
      const refused = screenAnimeText(name); if (refused) throw new ShortsError("anime_refused", refused, 422);
      // (a show from files is named by its files until the person names it)
      if (seriesOf(show)?.from) return res.json({ show: await viewAnime(sb, await (await import("./studio-show-prepare.js")).changeShow(sb, u, show.id, (s) => ({ name, bible: { ...s.bible, anime: { ...(s.bible as any).anime, named: true } } }))) });
      const up = await sb.from("studio_shows").update({ name, updated_at: new Date().toISOString() }).eq("id", show.id).eq("user_id", u); if (up.error) throw up.error;
      res.json({ show: await viewAnime(sb, { ...show, name }) });
    } catch (e) { fail(res, e, "rename"); }
  });

  app.delete("/api/studio/anime/shows/:id", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn(), show = notOneoff(await readShow(sb, u, req.params.id, "anime"));
      const up = await sb.from("studio_shows").update({ state: "removed", updated_at: new Date().toISOString() }).eq("id", show.id).eq("user_id", u); if (up.error) throw up.error;
      res.json({ ok: true });
    } catch (e) { fail(res, e, "remove"); }
  });

  app.post("/api/studio/anime/shows/:id/cast", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn(), show = await readShow(sb, u, req.params.id, "anime");
      if (req.body?.job_id != null) {
        const j = UUID.test(String(req.body.job_id)) ? await sb.from("studio_jobs").select("id,user_id,tool,status,options,progress,outputs").eq("id", String(req.body.job_id)).eq("user_id", u).maybeSingle() : { data: null, error: null };
        if (j.error) throw j.error;
        return res.json({ show: await viewAnime(sb, await saveParts(sb, await addDrawnMember(sb, u, show, j.data, { env, log, ...(typeof req.body?.look === "string" && req.body.look ? { look: req.body.look } : {}) }))) });
      }
      const refused = screenAnimeText(`${words(req.body?.name, 60)} ${words(req.body?.describe, CARTOON_LIMITS.anime_describe_max)}`); if (refused) throw new ShortsError("anime_refused", refused, 422);
      const fanOn = animeFanOn(env);
      let next = await addOwnMember(sb, { ...d() } as any, u, show, req.body, { fan: fanOn, both: true });
      // a named character from a picture gets its own moves from its article, as a drawn one does
      const added = next.cast.find((c) => !show.cast.some((x) => x.id === c.id));
      if (added?.fan && !added.canon) {
        try { const card = await canonCard({ ...d(), env, user: u } as any, added.fan, String(added.describe ?? "")); if (card) next = await writeCast(sb, next, next.cast.map((c) => (c.id === added.id ? { ...c, canon: card } : c))); }
        catch (e: any) { log(`[anime] canon card not made ${JSON.stringify({ show: show.id, error: String(e?.message ?? e).slice(0, 160) })}`); } }
      res.json({ show: await viewAnime(sb, await saveParts(sb, next)) });
    } catch (e) { fail(res, e, "cast"); }
  });

  app.delete("/api/studio/anime/shows/:id/cast/:member", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn(), show = await readShow(sb, u, req.params.id, "anime");
      if (!show.cast.some((c) => c.id === req.params.member)) throw new ShortsError("cast_unknown", "That character is not in this show", 404);
      const voice = ownVoiceOf(show.cast.find((c) => c.id === req.params.member)), saved = await writeCast(sb, show, show.cast.filter((c) => c.id !== req.params.member));
      if (voice) await forgetClip(sb, u, voice);
      res.json({ show: await viewAnime(sb, saved) });
    } catch (e) { fail(res, e, "cast out"); }
  });

  // a photo of a real person, looked at before anything is priced (studio-anime-photo.ts): what will and will not work
  app.post("/api/studio/anime/photo", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try {
      if (!peopleOpen("photo", env)) throw new ShortsError("photo_not_open", "Photo to anime opens soon", 404);
      const { key: _k, ...read } = await readPhoto(sbFn(), d() as any, u, req.body?.asset_id);
      res.json({ photo: read.photo, notes: photoNotes(read) });
    } catch (e) { fail(res, e, "photo"); }
  });
  app.delete("/api/studio/anime/shows/:id/photo/:job", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try { const sb = sbFn(), show = await readShow(sb, u, req.params.id, "anime"); await dismissPhoto(sb, u, show.id, String(req.params.job)); res.json({ show: await viewAnime(sb, fillParts(show)) }); }
    catch (e) { fail(res, e, "photo out"); }
  });
  // a character's own voice (studio-anime-own-voice.ts): the sound as the body, `?permission=1` for the tick
  app.post("/api/studio/anime/shows/:id/cast/:member/own-voice", rawBody({ type: () => true, limit: OWN_VOICE_LIMITS.bytes_max }), async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try {
      if (!peopleOpen("own_voice", env)) throw new ShortsError("own_voice_not_open", "Your own voice for a character opens soon", 404);
      const sb = sbFn(); res.json({ show: await viewAnime(sb, fillParts(await addOwnVoice(sb, d() as any, u, await readShow(sb, u, req.params.id, "anime"), String(req.params.member), { audio: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), permission: String(req.query?.permission ?? "") === "1" }))) });
    } catch (e) { fail(res, e, "own voice"); }
  });
  app.delete("/api/studio/anime/shows/:id/cast/:member/own-voice", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try { const sb = sbFn(); res.json({ show: await viewAnime(sb, fillParts(await dropOwnVoice(sb, u, await readShow(sb, u, req.params.id, "anime"), String(req.params.member)))) }); }
    catch (e) { fail(res, e, "own voice out"); }
  });

  app.post("/api/studio/anime/shows/:id/cast/:member/voice", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try { const sb = sbFn(), had = fillParts(await readShow(sb, u, req.params.id, "anime")); res.json({ show: await viewAnime(sb, await makeVoice(sb, voiceDeps(had), u, had, String(req.params.member), req.body ?? {})) }); }
    catch (e) { fail(res, e, "voice"); }
  });

  // B2: the director lays out a place as a 3D set (free; the render is a priced job, options.anime_set)
  app.post("/api/studio/anime/shows/:id/places/:place/set", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try { const sb = sbFn(), art = await import("./studio-anime-art.js"); res.json({ show: await viewAnime(sb, await art.writeSet(sb, d(), u, await readShow(sb, u, req.params.id, "anime"), req.params.place, req.body ?? {})) }); }
    catch (e) { fail(res, e, "set"); }
  });
  // the show's set renders and paintings (B2, B3), by place
  app.get("/api/studio/anime/shows/:id/art", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try { const sb = sbFn(), show = await readShow(sb, u, req.params.id, "anime"); res.json(await (await import("./studio-anime-art.js")).artOf(sb, u, show.id)); }
    catch (e) { fail(res, e, "art"); }
  });

  // D1: episodes. The director writes the next episode's timed shot table (free); its price is shown with it.
  app.get("/api/studio/anime/shows/:id/episodes", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try { const sb = sbFn(), show = await readShow(sb, u, req.params.id, "anime"); const r = await sb.from("studio_episodes").select("*").eq("show_id", show.id).eq("user_id", u).neq("state", "removed").order("number", { ascending: true }); if (r.error) throw r.error; res.json({ episodes: r.data ?? [] }); }
    catch (e) { fail(res, e, "episodes"); }
  });
  app.post("/api/studio/anime/shows/:id/episodes", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try { const sb = sbFn(), show = fillParts(await readShow(sb, u, req.params.id, "anime")); if (req.body?.toon != null && !(await toonOpen(req))) return res.status(503).json({ error: "tool_not_open", detail: "Toonshift opens soon" }); const ep = await (await import("./studio-anime-episode.js")).writeEpisode(sb, d(), u, show, await planOf(sb, u), req.body ?? {}, await floor()); res.status(201).json({ episode: ep, show: await viewAnime(sb, show) }); }
    catch (e) { fail(res, e, "episode"); }
  });
  app.delete("/api/studio/anime/shows/:id/episodes/:episode", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn(), show = await readShow(sb, u, req.params.id, "anime");
      // a storyboard not made yet, or a film that failed (refunded), can be thrown away; a made film stays
      const up = await sb.from("studio_episodes").update({ state: "removed", updated_at: new Date().toISOString() }).eq("id", String(req.params.episode)).eq("show_id", show.id).eq("user_id", u).in("state", ["outline", "failed"]);
      if (up.error) throw up.error; res.json({ ok: true });
    } catch (e) { fail(res, e, "episode out"); }
  });
  // the storyboard written again for another length or telling (with a new shape, voice or quality, when they are asked for too; free; studio-anime-again.ts)
  app.post("/api/studio/anime/shows/:id/episodes/:episode/again", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn(), show = fillParts(await readShow(sb, u, req.params.id, "anime")), order = await import("./studio-anime-order.js"), ep = await order.readEpisode(sb, u, show, req.params.episode);
      if (!["outline", "failed"].includes(ep.state)) throw new ShortsError("episode_made", "This film is made or being made; its storyboard can no longer change.", 409);
      const { againAsk, sameBoard } = await import("./studio-anime-again.js"), { isOneoff } = await import("./studio-anime-oneoff.js");
      sameBoard(ep, req.body?.seen);
      const raw = againAsk(ep, req.body, { oneoff: isOneoff(show), live: show.cast.filter((c) => !(c as any).gone).map((c) => c.id) });
      const episode = await (await import("./studio-anime-episode.js")).writeEpisode(sb, d(), u, show, await planOf(sb, u), raw, await floor(), Date.now(), ep);
      // (saved: the show as it is now, not as it was a minute ago; a read that fails once does not say it was not written)
      const view = async () => viewAnime(sb, fillParts(await readShow(sb, u, req.params.id, "anime")));
      res.json({ episode, show: await view().catch(async () => { await new Promise((r) => setTimeout(r, 600)); return view(); }) });
    } catch (e) { fail(res, e, "storyboard again"); }
  });
  // the storyboard changed before making (free): a shot's action, narration or line, or shots taken out; the quality, the
  // shape and the voice (studio-anime-again.ts: what the script does not depend on)
  app.patch("/api/studio/anime/shows/:id/episodes/:episode", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn(), show = await readShow(sb, u, req.params.id, "anime"), order = await import("./studio-anime-order.js"), A = await import("./studio-anime-again.js"), { castOf, editOutline } = await import("./studio-anime-episode.js");
      const made = () => new ShortsError("episode_made", "This film is made or being made; its storyboard can no longer change.", 409);
      // Read, changed and kept only when nothing else changed it meanwhile (a translation takes seconds, and a line may be
      // edited during it): else once more on what is there now, so neither change is lost.
      for (let n = 0; ; n++) {
        const ep = await order.readEpisode(sb, u, show, req.params.episode); if (!["outline", "failed"].includes(ep.state)) throw made();
        // (a moment is changed by its number: only in the script they were reading)
        if (["beats", "remove_beats", "shots", "remove", "look"].some((k) => req.body?.[k] != null)) A.sameBoard(ep, req.body.seen, "script");
        const set = A.switched(ep, req.body), tier = set.tier ?? ep.tier, language = set.language ?? ep.language;
        const title = req.body?.title != null ? words(req.body.title, 120) : ep.title;
        const refused = screenAnimeText(title); if (refused) throw new ShortsError("anime_refused", refused, 422);
        let outline = editOutline(ep.outline, req.body ?? {}, { mode: ep.mode, show });
        // how one of them looks, put right before it is paid for (studio-anime-looks.ts)
        if (req.body?.look != null) outline = await (await import("./studio-anime-looks.js")).changeLook(d(), outline, show, req.body.look, castOf(show), u);
        if (outline.screenplay && set.language) outline = { ...outline, screenplay: A.spokenIn(outline.screenplay, ep.mode, set.language) };
        // a Japanese film's lines in Japanese: when its voice is switched, and for a line the person changed (its Japanese went with it)
        if (outline.screenplay && language === "ja" && outline.screenplay.beats.some((b) => b.line && !b.line.text_ja)) {
          const asked = !!set.language || (Array.isArray(req.body?.beats) && req.body.beats.some((b: any) => b?.line));
          try { outline = { ...outline, screenplay: await A.inJapanese(d(), outline.screenplay, u) }; }
          catch (e) { if (asked) throw e; log(`[anime] ${ep.id}: a line has no Japanese yet; the change beside it is kept`); }
        }
        // (the row says "making" only once the show has been read again: the film itself is asked)
        if ((await order.filmJobs(sb, u, show.id)).some((j) => j.options?.anime_episode?.episode_id === ep.id && ["queued", "running", "done"].includes(j.status))) throw made();
        const up = await sb.from("studio_episodes").update({ outline: { ...outline, title }, title, ...set, ...(set.tier && outline.screenplay ? { credits_quoted: screenplayCredits(tier as "best" | "standard", Number(ep.seconds ?? outline.seconds), await floor(), !!(outline.ref_ids?.length || seriesOf(show)?.style || outline.look_id)) } : {}), updated_at: new Date().toISOString() })
          .eq("id", ep.id).eq("user_id", u).eq("updated_at", (ep as any).updated_at).in("state", ["outline", "failed"]).select("id");
        if (up.error) throw up.error; if (up.data?.length) break;
        if (n >= 2) throw new ShortsError("storyboard_busy", "Something else changed this storyboard at the same moment. Try again.", 409);
      }
      res.json({ show: await viewAnime(sb, show) });
    } catch (e) { fail(res, e, "storyboard"); }
  });

  // an inspired version of someone else's character (the fallback when an engine refuses it; free)
  app.post("/api/studio/anime/shows/:id/inspired", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try {
      await readShow(sbFn(), u, req.params.id, "anime");
      const character = words(req.body?.character, 60), describe = words(req.body?.describe, 400);
      if (character.length < 2) throw new ShortsError("anime_inspired_what", "Which character should it be inspired by?", 400);
      res.json(await inspiredVersion({ ...d(), user: u }, { character, describe: describe || character }));
    } catch (e) { fail(res, e, "inspired"); }
  });

  // a lobby pose for a character drawn before poses existed (Dec 19 2026): made once, at our cost, when the page asks
  const posing = new Set<string>();
  app.post("/api/studio/anime/shows/:id/cast/:member/pose", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn(), show = await readShow(sb, u, req.params.id, "anime"), m = show.cast.find((c) => c.id === req.params.member);
      if (!m) throw new ShortsError("member_unknown", "That character is no longer in the show", 404);
      if (m.pose_key || posing.has(m.id)) return res.json({ show: await viewAnime(sb, fillParts(show)) });
      const a = await sb.from("studio_assets").select("object_key,status").eq("id", m.asset_id).eq("user_id", u).maybeSingle();
      if (a.error) throw a.error;
      if (!(a.data as any)?.object_key || (a.data as any).status !== "ready") throw new ShortsError("cast_picture_gone", `${m.name}'s picture is missing.`, 400);
      const url = (await sb.storage.from("studio-uploads").createSignedUrl((a.data as any).object_key, 3600)).data?.signedUrl;
      if (!url) throw new ShortsError("cast_picture_gone", `${m.name}'s picture could not be read.`, 400);
      posing.add(m.id);
      try {
        const { makePose, bookPose } = await import("./studio-anime-pose.js"), st = seriesOf(show)?.style;
        // (owner, Dec 20 2026: Hulk stuck "posing" 20+ min: Nano Banana refused his pose as content, 3 times, and this
        //  route had no other engine; a named character's pose is drawn by the engine that accepts it, as a new
        //  character's is (studio-cartoon.ts))
        const fan = typeof (m as any).fan === "string" && (m as any).fan ? String((m as any).fan) : null;
        const fanDraw = fan ? await import("./studio-anime-fan.js") : null;
        // (Dec 26 2026) a character who came along from a film is a whole figure already: it is only cut out of its
        // background. So is a person's own picture past the sixth: with 50 to a show, a free pose each would be ours to pay
        const at = show.cast.findIndex((c) => c.id === m.id), cutOnly = (m as any).whole === true || (at >= CARTOON_LIMITS.cast_max && !(m as any).job_id);
        const made = await makePose(sb, { env, fetch: deps.fetch, sleep: deps.sleep, ...(fanDraw ? { draw: (prompt: string, sheetUrl: string) => fanDraw.higgsPicture({ env, fetch: deps.fetch, sleep: deps.sleep }, { prompt: `${fan}. ${prompt}`, image: sheetUrl, aspect: "2:3" }) } : {}) },
          { sheetUrl: url, n: at, ...(cutOnly ? { cutOnly } : {}), frame: st?.frame, key: `${u}/poses/${show.id}/${m.id}`, ...(fan ? { who: fan } : {}) });
        const { key, cutout } = made;
        bookPose({ user_id: u, ref: `pose:${m.id}`, note: `SEKAI lobby pose: ${m.name}`, cutout, ...(cutOnly ? { cutOnly } : {}), ...(made.drawn === "other" && fanDraw ? { usd: fanDraw.FAN_PICTURE_USD, product: fanDraw.FAN_EDIT_ENDPOINT, provider: "higgsfield" } : {}) });
        const fresh = await readShow(sb, u, show.id, "anime");
        const saved = await writeCast(sb, fresh, fresh.cast.map((c) => (c.id === m.id ? { ...c, pose_key: key } : c)));
        res.json({ show: await viewAnime(sb, fillParts(saved)) });
      } finally { posing.delete(m.id); }
    } catch (e) { fail(res, e, "pose"); }
  });

  app.post("/api/studio/anime/shows/:id/cast/:member/voice/pick", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try { const sb = sbFn(); res.json({ show: await viewAnime(sb, await pickVoice(sb, u, await readShow(sb, u, req.params.id, "anime"), String(req.params.member), req.body?.n)) }); }
    catch (e) { fail(res, e, "voice pick"); }
  });
}
// kept for the episode phases (C, D): the scenes of a show, by episode
export { episodesOf };
