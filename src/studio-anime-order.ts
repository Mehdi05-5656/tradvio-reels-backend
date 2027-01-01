// Anime Studio: the order that makes a film (docs/anime/BUILD.md section 3, Dec 16 2026).
// "Make the episode" (or the short) is ONE priced order: POST /api/studio/jobs with options.anime_episode
// { show_id, episode_id }. The price is the film's (studio-anime.ts) at today's floor, shown before anything is charged;
// the job is tool kage_motion, so the Kage Motion worker makes the whole film (worker/anime-episode.ts): start pictures,
// Kling 4.5 takes with a drift check each, voices in the film's language, efforts, the mix, subtitles. A film that
// cannot be made is refunded by the usual job path. The person can leave the page: the film's state is read back from
// its job (queued/running = making, with the job's progress note; done = ready; failed = failed and refunded).
// Off until STUDIO_ANIME_ENABLED; admins only until STUDIO_ANIME_OPEN. NOT yet proven live (Dec 16 2026).
import type { SupabaseClient } from "@supabase/supabase-js";
import { readShow, type Show } from "./studio-cartoon.js";
import { ANIME_FAN_RATES, ANIME_GENRES, ANIME_RATES, animeEnabled, animeEpisodeAllowed, animeGenre, animeMinuteUsd, animeOpen, animeStyleRefs, screenplayCredits, screenplayUsd, STYLE_REFS_MAX, type AnimeKind } from "./studio-anime.js";
import { isOneoff } from "./studio-anime-oneoff.js";
import { fillParts, seriesOf } from "./studio-anime-show.js";
import { filmCredits, type AnimeOutline, type EpisodeRow } from "./studio-anime-episode.js";
import { canonText } from "./studio-anime-fan.js";
import { ShortsError, type ShortsDeps } from "./studio-shorts.js";
import { animeStyleOf, lookRefUrls } from "./studio-anime-styles.js";
import { faceFromPhoto, peopleOpen, watermarkedCredits } from "./studio-anime-people.js";
import { ownVoiceOf } from "./studio-anime-own-voice.js";
import { creditsForCost, creditValueFloor, type PlanLike } from "./studio-pricing.js";
import type { PlanId } from "./studio.js";
import { holdOf, holdView } from "./studio-anime-hold.js";
import { boardRev, sameBoard } from "./studio-anime-again.js";
import { surePeople } from "./studio-anime-looks.js";
import { storyRefused } from "./studio-anime-story-check.js";

type Env = Record<string, string | undefined>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LIVE = ["queued", "running"];

/** The person's plan, for the plan rule (Starter makes shorts only). */
async function planOf(sb: SupabaseClient, u: string): Promise<PlanId | null> {
  const r = await sb.from("studio_customers").select("plan_id,status").eq("user_id", u).maybeSingle();
  const c = r.data as any; return (c && ["active", "trialing"].includes(String(c.status)) ? c.plan_id ?? null : null) as PlanId | null;
}
export async function readEpisode(sb: SupabaseClient, u: string, show: Show, id: unknown): Promise<EpisodeRow> {
  if (!UUID.test(String(id ?? ""))) throw new ShortsError("episode_unknown", "That film could not be found", 404);
  const r = await sb.from("studio_episodes").select("*").eq("id", String(id)).eq("show_id", show.id).eq("user_id", u).neq("state", "removed").maybeSingle();
  if (r.error) throw r.error;
  if (!r.data) throw new ShortsError("episode_unknown", "That film could not be found", 404);
  return r.data as EpisodeRow;
}
/** The jobs that made (or are making) a show's films, newest first. */
export async function filmJobs(sb: SupabaseClient, u: string, showId: string): Promise<any[]> {
  const r = await sb.from("studio_jobs").select("id,user_id,status,progress,outputs,credits_reserved,credits_charged,created_at,updated_at,error_code,options").eq("user_id", u).eq("options->anime_episode->>show_id", showId).order("created_at", { ascending: false }).limit(120);
  if (r.error) throw r.error;
  return (r.data ?? []) as any[];
}
const kindOf = (e: Pick<EpisodeRow, "kind">): AnimeKind => (e.kind === "short" ? "short" : "episode");

/** The worker's input for one film (BUILD.md section 3): who is in it with their sheets and voices, the places with
 *  their sets and looks, the storyboard. Only the characters and places the film uses are sent. */
/** Whether a character reads as a woman or a man, from how the director wrote them (pronouns and nouns in the look,
 *  the personality and the series' entry), so a voice designed for them is the right one. Live test Dec 16 2026: Iro
 *  ("Her fitted dark teal raincoat") was given a deep adult man's voice: the description sent to the voice designer
 *  was the genre's wording and her speech rules, with nothing on who she is. Null when it cannot be told. */
export function voiceSex(texts: Array<string | null | undefined>): "female" | "male" | null {
  const t = texts.filter(Boolean).join(" ").toLowerCase();
  const n = (re: RegExp) => (t.match(re) ?? []).length;
  const f = n(/\b(she|her|hers|herself|woman|girl|lady|queen|princess|mother|sister|daughter)\b/g), m = n(/\b(he|him|his|himself|man|boy|guy|king|prince|father|brother|son)\b/g);
  return f > m ? "female" : m > f ? "male" : null;
}
export const SEX_VOICE = { female: "A woman's voice", male: "A man's voice" } as const;
export async function filmInput(sb: SupabaseClient, u: string, show: Show, ep: EpisodeRow, jobs: any[] = []) {
  const s = seriesOf(show); if (!s) throw new ShortsError("episode_series", "Write the series first.", 400);
  const genre = animeGenre(s.genre) ?? ANIME_GENRES[0];
  const outline: AnimeOutline = ep.outline;
  if (outline.screenplay) return screenplayInput(sb, u, show, ep, genre);
  const shots = outline.scenes.flatMap((x) => x.shots);
  const used = new Set(shots.flatMap((x) => [...x.cast, x.line?.who, x.effort?.who].filter(Boolean) as string[]));
  // the narrator is the hero: the first proposed hero who is drawn, else the first of the cast
  const hero = s.proposed.find((p) => /hero|lead|protagonist/i.test(p.role) && show.cast.some((c) => c.name.toLowerCase() === p.name.toLowerCase()));
  const narrator = ep.mode === "narrated" ? (show.cast.find((c) => c.name.toLowerCase() === hero?.name.toLowerCase()) ?? show.cast[0])?.id ?? null : null;
  if (narrator) used.add(narrator);
  const members = show.cast.filter((c) => used.has(c.id) && !(c as any).gone);
  if (!members.length) throw new ShortsError("episode_cast", "The storyboard has nobody from the cast in it. Write it again.", 400);
  const assets = ((await sb.from("studio_assets").select("id,object_key,status").eq("user_id", u).in("id", members.map((c) => c.asset_id))).data ?? []) as any[];
  const cast = members.map((c) => {
    const a = assets.find((x) => x.id === c.asset_id);
    if (!a?.object_key) throw new ShortsError("cast_picture_gone", `${c.name}'s picture is missing. Draw ${c.name} again or take them out of the show.`, 400);
    const part = show.bible?.characters?.find((b) => b.id === c.id);
    const own = (c as any).anime_voices ?? {};
    const p = s.proposed.find((x) => x.name.toLowerCase() === c.name.toLowerCase());
    // the look and personality first (they are about this character only); the series' notes may name others
    const sex = p?.voice_of === "woman" ? "female" : p?.voice_of === "man" ? "male" : p?.voice_of === "neither" ? null
      : voiceSex([c.describe, c.personality, p?.describe, p?.personality]) ?? voiceSex([part?.want, part?.flaw, ...(part?.never ?? [])]);
    // a named character (studio-anime-fan.ts): who it is and its own moves go to the worker (worker/anime-fan.ts)
    const fan = (c as any).fan ? { fan: String((c as any).fan), canon: canonText((c as any).canon) } : {};
    return { id: c.id, name: c.name, describe: c.describe, personality: c.personality ?? "", sheet_key: a.object_key, ...fan,
      voice: { describe: c.voice?.describe ?? `${sex ? `${SEX_VOICE[sex]}: ` : ""}${genre.voice}${part?.voice?.length ? `; ${part.voice.join("; ")}` : ""}`, ...(c.voice?.key ? { sample_key: c.voice.key } : {}), ...(own.en ? { en: own.en } : {}), ...(own.ja ? { ja: own.ja } : {}) } };
  });
  const placeIds = new Set(outline.scenes.map((x) => x.place_id));
  // a place's look: the newest painted view of it, else the newest look a film painted of it
  const views = ((await sb.from("studio_jobs").select("id,status,options,outputs,created_at").eq("user_id", u).eq("options->anime_paint->>show_id", show.id).eq("status", "done").order("created_at", { ascending: false }).limit(60)).data ?? []) as any[];
  // (`set`: the look was painted from the place's 3D set, by a film or from one of its views: one real view from one
  // standpoint by construction. The worker stages a place that has a set on it, and uses a look that did not come
  // from the set only when the place has none: live re-test 10, Dec 16 2026, kept a cut-away as the Courier House's look)
  const lookOf = (pid: string): { key: string; set: boolean } | null => {
    const v = views.find((j) => j.options?.anime_paint?.kind === "view" && j.options?.anime_paint?.place_id === pid)?.outputs?.[0]?.key;
    if (v) return { key: v, set: true };
    for (const j of jobs) if (j.status === "done") { const o = (j.outputs ?? []).find((x: any) => x?.look && x?.place_id === pid && x?.key); if (o) return { key: o.key, set: o.set === true }; }
    return null;
  };
  const places = s.places.filter((p) => placeIds.has(p.id)).map((p) => { const look = lookOf(p.id); return { id: p.id, name: p.name, describe: p.describe, layout: p.layout, ...((p as any).set ? { set: (p as any).set } : {}), ...(look ? { look_key: look.key, ...(look.set ? { look_set: true } : {}) } : {}) }; });
  const kind = kindOf(ep);
  // the show's look (Dec 19 2026): its description for every generation, and the person's own files when it is theirs
  const st = s.style, look = st ? { style_id: st.id, style_name: st.name, style_bible: st.bible, ...(st.id === "own" && st.refs?.length ? { style_ref_keys: st.refs.map((r) => r.key) } : {}), ...(st.id !== "own" && lookRefUrls(st.id).length ? { style_ref_urls: lookRefUrls(st.id) } : {}) } : {};
  return { ...look, show_id: show.id, episode_id: ep.id, number: ep.number, title: ep.title, genre: genre.name, genre_id: genre.id, mode: ep.mode, tier: ep.tier,
    shape: (ep.aspect ?? (kind === "short" ? "9:16" : "16:9")) as "16:9" | "9:16", language: ep.language === "en" ? "en" : "ja", kind, seconds: Number(ep.seconds ?? outline.seconds),
    cast, places, scenes: outline.scenes, narrator, props: outline.props ?? [] };
}

/** The worker's input for a SEKAI v3 film (docs/anime/SEKAI_V3_PLAN.md): the screenplay is the film; the cast it names
 *  (by id) go with their sheets and voices, for the worker that uses them; no places (the screenplay holds its world).
 *  The film's reference pictures or clips (kept with the storyboard when it was written) go as style_ref_keys. */
async function screenplayInput(sb: SupabaseClient, u: string, show: Show, ep: EpisodeRow, genre: (typeof ANIME_GENRES)[number]) {
  const outline = ep.outline, sp = outline.screenplay!, s = seriesOf(show);
  const ids = new Set(sp.cast.map((c) => c.id));
  const members = show.cast.filter((c) => ids.has(c.id) && !(c as any).gone);
  // characters who speak in the voice of the person's clip: the engine is told how it sounds, the worker copies it on
  const voices = new Map((ep.mode === "action" ? [] : members).map((c) => [c.id, ownVoiceOf(c)] as const).filter((x): x is [string, NonNullable<(typeof x)[1]>] => !!x[1]));
  const assets = members.length ? ((await sb.from("studio_assets").select("id,object_key,status").eq("user_id", u).in("id", members.map((c) => c.asset_id))).data ?? []) as any[] : [];
  const cast = members.map((c) => {
    const a = assets.find((x) => x.id === c.asset_id);
    if (!a?.object_key) throw new ShortsError("cast_picture_gone", `${c.name}'s picture is missing. Draw ${c.name} again or take them out.`, 400);
    const own = (c as any).anime_voices ?? {};
    return { id: c.id, name: c.name, label: sp.cast.find((x) => x.id === c.id)?.label ?? "", describe: c.describe, sheet_key: a.object_key, ...(c.photo ? { person: true } : {}), ...(voices.has(c.id) ? { own_voice_key: voices.get(c.id)!.key } : {}), ...((c as any).fan ? { fan: String((c as any).fan) } : {}),
      voice: { ...(c.voice?.describe ? { describe: c.voice.describe } : {}), ...(c.voice?.key ? { sample_key: c.voice.key } : {}), ...(own.en ? { en: own.en } : {}), ...(own.ja ? { ja: own.ja } : {}) } };
  });
  // (a one-off film with someone drawn from a photo is made in the look they were drawn in: outline.look_id)
  const st: any = s?.style ?? animeStyleOf(outline.look_id), look = st ? { style_id: st.id, style_name: st.name, style_bible: st.bible, ...(st.id === "own" && st.refs?.length ? { style_ref_keys: st.refs.map((r: any) => r.key) } : {}), ...(st.id !== "own" && lookRefUrls(st.id).length ? { style_ref_urls: lookRefUrls(st.id) } : {}) } : {};
  const refs = outline.ref_ids?.length ? await styleRefs(sb, u, outline.ref_ids) : { ids: [], keys: [] };
  const kind = kindOf(ep), shape = (ep.aspect ?? (kind === "short" ? "9:16" : "16:9")) as "16:9" | "9:16";
  // the pictures the person approved for its places (advanced mode, Dec 29 2026); a film with none is ordered exactly as before
  const looks = outline.room?.places?.length ? await (await import("./studio-show-use.js")).placeLooks(sb, u, show.id, outline) : null;
  return { ...look, ...(refs.keys.length ? { style_ref_keys: refs.keys, style_ref_ids: refs.ids } : {}), ...(looks ? { place_looks: looks } : {}),
    // a copy of the clip's own characters (Copy an animation, Dec 21 2026): the worker keeps them in the first frame
    ...((outline as any).copy && ["same", "mix"].includes(String((outline as any).copy.characters)) ? { copy: true } : {}),
    // what a copy keeps of its clip (Dec 24 2026): the worker shows the engine frames of the clip's own place, from the same moment
    ...((outline as any).copy && refs.keys.length ? { keeps: { place: (outline as any).copy.setting !== "new", story: (outline as any).copy.story !== "new" } } : {}),
    // the same for a SEKAI film that follows its clip (Dec 27 2026: the writer was told to keep the clip's world and timing, the
    // engine "take their look, not their place", from frames of any moment): its place unless the person's own words may move it
    ...(!(outline as any).copy && !(outline as any).toon && outline.ref_use === "follow" && refs.keys.length ? { keeps: { place: !outline.asked && !outline.script, story: !outline.script } } : {}),
    v: 3 as const, show_id: show.id, episode_id: ep.id, number: ep.number, title: ep.title, genre: genre.name, genre_id: genre.id, oneoff: isOneoff(show),
    mode: ep.mode, tier: ep.tier, shape, language: ep.language === "ja" ? "ja" : "en", kind, seconds: Number(ep.seconds ?? outline.seconds),
    screenplay: surePeople(voices.size ? { ...sp, cast: sp.cast.map((c) => (voices.has(c.id) ? { ...c, voice: voices.get(c.id)!.describe } : c)) } : sp, members), cast, places: [] as any[], scenes: [] as any[], narrator: null, props: [] as any[] };
}

/** The person's own style reference for a film (`style_refs`: up to four of their uploads, pictures or clips, in
 *  order): the worker studies them and makes the film in their look (kage-motion worker/anime-seq.ts). Each must be the
 *  person's own, finished uploading, and a picture or a video. */
export async function styleRefs(sb: SupabaseClient, u: string, raw: unknown): Promise<{ ids: string[]; keys: string[] }> {
  const ids = Array.isArray(raw) ? [...new Set(raw.map((x) => String(x ?? "")).filter(Boolean))] : [];
  if (!ids.length) return { ids: [], keys: [] };
  if (ids.length > STYLE_REFS_MAX) throw new ShortsError("style_refs_too_many", `At most ${STYLE_REFS_MAX} reference pictures or clips.`, 400);
  const gone = () => new ShortsError("style_ref_unknown", "A reference picture or clip is missing or still uploading. Add it again.", 400);
  if (!ids.every((id) => UUID.test(id))) throw gone();
  const r = await sb.from("studio_assets").select("id,object_key,status,kind").eq("user_id", u).in("id", ids);
  if (r.error) throw r.error;
  const rows = (r.data ?? []) as any[];
  const keys = ids.map((id) => { const a = rows.find((x) => x.id === id); if (!a?.object_key || a.status !== "ready" || !["image", "video"].includes(String(a.kind))) throw gone(); return String(a.object_key); });
  return { ids, keys };
}

/** A storyboard as the check reads it: its shots and how its people look. */
const storyOf = (o: AnimeOutline) => ({ shots: o?.screenplay ? o.screenplay.beats.map((b) => [b.what, b.line?.text].filter(Boolean).join(" | ")) : (o?.scenes ?? []).flatMap((s) => s.shots.map((x) => [x.action, x.narration, x.line?.text].filter(Boolean).join(" | "))),
  cast: (o?.screenplay?.cast ?? []).map((c) => ({ name: c.label, look: c.look })) });

/** The price and request of making a film: `{ show_id, episode_id }`. Refused before any charge when the plan does not
 *  make it, the film is already being made or made, or its pictures are missing. */
export async function quoteAnimeEpisode(sb: SupabaseClient, u: string, raw: any, plans: PlanLike[], o: { admin: boolean; env?: Env; plan?: PlanId | null; deps?: ShortsDeps }) {
  const env = o.env ?? process.env;
  if (!animeEnabled(env) || (!animeOpen(env) && !o.admin)) throw new ShortsError("anime_unknown", "Anime Studio is not open yet", 404);
  const show = fillParts(await readShow(sb, u, raw?.show_id, "anime")), ep = await readEpisode(sb, u, show, raw?.episode_id);
  if (!["outline", "failed"].includes(ep.state)) throw new ShortsError("episode_made", "This film is already made. Open it to watch it.", 409);
  sameBoard(ep, raw?.seen);
  const jobs = await filmJobs(sb, u, show.id);
  if (jobs.some((j) => LIVE.includes(j.status) && j.options?.anime_episode?.episode_id === ep.id)) throw new ShortsError("episode_making", "This film is being made already. You can leave the page; it carries on.", 409);
  const kind = kindOf(ep), plan = o.plan !== undefined ? o.plan : await planOf(sb, u);
  if (kind === "episode" && plan) { const ok = animeEpisodeAllowed(plan, ep.mode, Number(ep.minutes)); if ("needs" in ok) throw new ShortsError("episode_plan", ok.why, 403); }
  // (the person's own look: refused before any charge when it is not offered, or a reference is not theirs or not ready)
  const refs = Array.isArray(raw?.style_refs) && raw.style_refs.length ? (animeStyleRefs(env) ? await styleRefs(sb, u, raw.style_refs) : (() => { throw new ShortsError("style_refs_off", "Making a film in your own reference's look is not open yet.", 400); })()) : { ids: [], keys: [] };
  const input = { ...(await filmInput(sb, u, show, ep, jobs)), ...(refs.keys.length ? { style_ref_keys: refs.keys, style_ref_ids: refs.ids } : {}) };
  const fans = input.cast.map((c: any) => show.cast.find((m) => m.id === c.id)?.fan).filter(Boolean) as string[];
  if (fans.length && raw?.fan_ok !== true) throw new ShortsError("fan_notice", fans.join(", "), 409);
  // the storyboard as it stands, read once for the rating before anything is charged: shots changed by hand, films that
  // follow a clip and storyboards from before the check come this way too (Jan 1 2027, studio-anime-story-check.ts)
  const no = await storyRefused({ ...o.deps, env }, storyOf(ep.outline), u); if (no) throw new ShortsError("anime_refused", no, 422);
  // a film with named characters is made on their engines (worker/anime-fan.ts) and priced on the dearest of them
  // (a SEKAI v3 screenplay film is priced on its own method: Kling drafts from words, then the 1080p step)
  // (a film with a look: its frames go with it, and its first frame is painted in them: priced in)
  const sp = !!ep.outline?.screenplay, floor = creditValueFloor(plans), look = !!((input as any).style_ref_keys?.length || (input as any).style_ref_urls?.length);
  // the Clone8 watermark, for 20 % less (owner, Dec 22 2026; studio-anime-people.ts)
  const marked = sp && raw?.watermark === true && peopleOpen("watermark", env, o.admin);
  // Toonshift, "Real, then anime" (Dec 23 2026): the real part, its last frame drawn and the change between, over the film
  const T = ep.outline?.toon ? await import("./studio-toonshift.js") : null, drawn: any[] = ep.outline?.screenplay?.cast ?? [], toon = T ? await T.toonOrder(sb, u, ep.outline.toon, show.cast.filter((c) => drawn.some((x) => x.id === c.id)) as any[], drawn) : null, lead = (toon?.extra as any)?.lead ?? null;
  if (T && !T.toonshiftOpen(env, o.admin)) throw new ShortsError("toon_not_open", "Toonshift opens soon", 404);
  // someone drawn from a photo is shown to the engine on their drawing (Dec 28 2026; the film server's anime-people-board.ts). Told in
  // words alone they came out as the look's stock face. Not where the film has to start on a drawing of its own (a real clip
  // that turns into it), and nothing is said about a film with nobody from a photo.
  const board = sp && faceFromPhoto(env) && !lead && ((input as any).cast as any[]).some((c) => c.person === true);
  const full = (toon ? creditsForCost(toon.usd, floor) : 0) + (sp ? screenplayCredits(ep.tier, input.seconds, floor, look) : filmCredits(kind, ep.mode, ep.tier, ep.minutes, ep.seconds ?? null, floor, fans.length > 0)), credits = marked ? watermarkedCredits(full) : full;
  const usd = Math.round(((toon?.usd ?? 0) + (sp ? screenplayUsd(ep.tier, input.seconds, look) : animeMinuteUsd(ep.mode, ep.tier, undefined, fans.length ? ANIME_FAN_RATES : ANIME_RATES) * (input.seconds / 60))) * 100) / 100;
  // an episode's number counts episodes only (a show's shorts are numbered apart; studio_episodes.number spans both)
  const rows = ((await sb.from("studio_episodes").select("number,kind").eq("show_id", show.id).eq("user_id", u).neq("state", "removed")).data ?? []) as any[];
  const nth = rows.filter((r) => (r.kind ?? "episode") === kind && Number(r.number) <= ep.number).length || 1;
  const what = isOneoff(show) ? `a ${input.seconds} s ${input.shape === "16:9" ? "wide" : "tall"} film` : kind === "short" ? `a ${input.seconds} s ${input.shape === "16:9" ? "wide " : ""}short` : `episode ${nth}, ${ep.minutes} min`;
  return { tool: "kage_motion" as const, credits,
    options: { anime_episode: { ...input, ...(sp ? { ask_first: true } : {}), ...(board ? { people_board: true } : {}), ...(marked ? { watermark: true } : {}), ...(toon?.extra ?? {}) }, look_title: `${ep.title} · ${show.name}`, usd, cost_usd: usd, priced_by: "table" as const },
    summary: `${lead ? `${Math.round(lead.seconds)} s of your real clip, then ` : ""}${isOneoff(show) ? "One-off" : show.name}: ${what} · ${ep.outline?.toon?.said?.length ? "your clip's own sound" : ep.mode === "action" ? "no words, sound only" : input.language === "ja" ? "Japanese, English subtitles" : sp ? "English" : "English dub"} · ${ep.tier === "best" ? "1080p best" : "standard"}${refs.keys.length ? ` · in the look of your ${refs.keys.length === 1 ? "reference" : `${refs.keys.length} references`}` : ""}${marked ? " · with the Clone8 watermark, 20% less" : ""} · not charged if it cannot be made` };
}

/** Why a film stopped, as the person reads it (owner, Dec 20 2026: "a pop-up or red toaster message that alerts the user
 *  as to why their run was stopped ... explaining clearly how it's not our fault, how Kling refused it and how their
 *  credits were refunded"). `detail` is the worker's own reason (studio_failures), e.g. "the engine refused piece 2
 *  (10-20 s of the film) 4 times". Honest about whose fault: Kling's checks, Kling being busy, or our side. */
export type FilmWhy = { kind: "refused_character" | "refused_scene" | "busy" | "ours"; title: string; text: string; credits: number; from?: number; to?: number };
export function filmWhy(o: { code: string | null; detail?: string | null; credits: number; refunded: boolean; named: string[] }): FilmWhy {
  const back = o.refunded && o.credits > 0 ? `Your ${o.credits.toLocaleString("en-US")} credits are back in your balance.` : "Nothing was charged.";
  const names = o.named.length > 1 ? `${o.named.slice(0, -1).join(", ")} and ${o.named[o.named.length - 1]}` : o.named[0] ?? "";
  const part = /piece \d+ \(([\d.]+)-([\d.]+) s/.exec(o.detail ?? ""), at = part ? { from: Number(part[1]), to: Number(part[2]) } : {};
  const when = part ? ` the part at ${Math.round(Number(part[1]))}-${Math.round(Number(part[2]))} s` : " it";
  if (o.code === "anime_engine_refused" && o.named.length) return { kind: "refused_character", credits: o.credits, ...at,
    title: `Kling refused to animate ${names}`,
    text: `Kling, the video engine, refused${when} every time we tried. It blocks characters owned by other studios when its check spots them (and sometimes a scene its content check flags). That is Kling's rule, not a fault in your film. ${back} It is the character's design it will not draw, not your action: make it again with your own version of ${o.named.length > 1 ? "them" : names} and the fight can stay exactly as it is.` };
  if (o.code === "anime_engine_refused") return { kind: "refused_scene", credits: o.credits, ...at,
    title: "Kling refused part of this film",
    text: `Kling, the video engine, refused${when} every time we tried. We rewrote the part after each refusal, further from the line each time, and it still said no. That is Kling's check, not a fault in your film. ${back} Usually it is a look too close to a famous character, someone being hurt who cannot fight back, or a child in danger: change that in the storyboard, then make it again.` };
  if (o.code === "anime_engine_busy" || o.code === "anime_engine_timeout") return { kind: "busy", credits: o.credits,
    title: "Kling was too busy to finish it", text: `Kling, the video engine, was overloaded and did not finish in time. ${back} Make it again in a few minutes; it usually goes through.` };
  return { kind: "ours", credits: o.credits, title: "It stopped on our side", text: `Something went wrong on our side while making it, and we have been told. ${back} Make it again; if it stops twice, write to us.` };
}

const STOPPED_AT_START: FilmWhy = { kind: "refused_character", title: "You stopped this film", text: "Kling would not draw the character, and nothing had been filmed yet. All your credits are back in your balance.", credits: 0 };

/** A film as the page gets it: the row, and its state read from its newest job. A state that changed is written back
 *  once (best effort), so the row stays right for lists and ordering. */
/** A film's or poster's link, the same one for an hour (owner, Dec 21 2026: the finished film "would play back to the
 *  beginning without finishing ... consistently": every read of the films signed a new link, the page reads them every
 *  few seconds while anything runs, and a new link restarts the player). Links last 2 hours; one is reused while it has
 *  over an hour left. Per instance, in memory; a link is only ever the person's own (the key holds their id). */
const SIGNED = new Map<string, { url: string; until: number }>();
export async function signedOnce(sb: SupabaseClient, k?: string | null, now: number = Date.now()): Promise<string | null> {
  if (!k) return null;
  const held = SIGNED.get(k); if (held && held.until - now > 3600_000) return held.url;
  const r = await sb.storage.from("studio-outputs").createSignedUrl(k, 7200); const url = r.data?.signedUrl ?? null;
  if (url) { SIGNED.set(k, { url, until: now + 7200_000 }); if (SIGNED.size > 5000) for (const [x, v] of SIGNED) if (v.until - now < 3600_000) SIGNED.delete(x); }
  return url;
}
/** What is finished of a film that is being made (kage-motion worker/anime-shown.ts; owner, Dec 26 2026), for its page:
 *  each filmed part with a picture of its shots, and the characters' pictures. Links only to the person's own files. */
export async function shownView(job: { progress?: any }, user: string, sign: (k?: string | null) => Promise<string | null>): Promise<Record<string, unknown>> {
  const p = job.progress ?? {}, x = p.shown, again = Math.max(0, Math.floor(Number(p.again) || 0)), out: Record<string, unknown> = again ? { again } : {};
  if (!x || typeof x !== "object") return out;
  const num = (v: unknown) => (Number.isFinite(Number(v)) ? Math.round(Number(v) * 100) / 100 : 0), list = (v: unknown, most: number): any[] => (Array.isArray(v) ? v.slice(0, most) : []);
  const mine = async (k: unknown) => { try { return typeof k === "string" && k.startsWith(`${user}/`) && !k.includes("..") ? await sign(k) : null; } catch { return null; } };
  const [parts, cast] = await Promise.all([
    Promise.all(list(x.parts, 60).map(async (y) => { const [clip, strip] = await Promise.all([mine(y?.clip), mine(y?.strip)]); return { n: num(y?.n), from: num(y?.from), to: num(y?.to), seconds: num(y?.seconds), clip, strip, shots: list(y?.shots, 80).map((z) => ({ at: num(z?.at), t: num(z?.t) })) }; })),
    Promise.all(list(x.cast, 20).map(async (y) => ({ id: String(y?.id ?? "").slice(0, 80), how: ["drawn", "own", "filmed"].includes(y?.how) ? y.how : "drawn", url: await mine(y?.pic) })))]);
  return { ...out, shown: { plan: list(x.plan, 60).map((y) => [num(y?.[0]), num(y?.[1])]), parts: parts.filter((y) => y.clip && y.strip && y.shots.length), cast: cast.filter((y) => y.url) } };
}
export async function filmsOf(sb: SupabaseClient, u: string, show: Show) {
  const [rows, jobs] = await Promise.all([
    sb.from("studio_episodes").select("*").eq("show_id", show.id).eq("user_id", u).neq("state", "removed").order("number", { ascending: true }),
    filmJobs(sb, u, show.id)]);
  if (rows.error) throw rows.error;
  const sign = (k?: string | null) => signedOnce(sb, k);
  // a stopped film's own reason (studio_fail keeps it in studio_failures), for the page's explanation
  const failed = jobs.filter((j) => j.status === "failed").map((j) => j.id), reasons = new Map<string, string>();
  if (failed.length) try { const f: any = await sb.from("studio_failures").select("job_id,detail,kind").in("job_id", failed);
    for (const x of (f?.data ?? []) as any[]) if (x?.job_id && x.kind !== "degraded" && x.kind !== "retry" && x.detail) reasons.set(String(x.job_id), String(x.detail)); } catch { /* the plain reason still shows */ }
  return Promise.all(((rows.data ?? []) as EpisodeRow[]).map(async (e) => {
    const last = jobs.find((j) => j.options?.anime_episode?.episode_id === e.id) ?? null;
    // (a try that stopped before the script was written again was about another script: its reason went with it)
    const old = !!last && ["failed", "canceled"].includes(last.status) && Date.parse(e.outline?.again_at ?? "") > Date.parse(last.updated_at ?? last.created_at), job = old ? null : last;
    const state = !job ? (e.state === "making" || old ? "outline" : e.state) : LIVE.includes(job.status) ? "making" : job.status === "done" ? "ready" : e.state === "ready" ? "ready" : "failed";
    if (state !== e.state && ["outline", "making", "ready", "failed"].includes(state)) void sb.from("studio_episodes").update({ state, ...(state === "ready" && job ? { credits_charged: Number(job.credits_charged ?? 0) } : {}), updated_at: new Date().toISOString() }).eq("id", e.id).eq("user_id", u).then(() => undefined, () => undefined);
    const outs = (job?.status === "done" ? job.outputs ?? [] : []) as any[];
    const film = outs.find((x) => x?.kind === "video"), subs = outs.find((x) => x?.kind === "file");
    return { id: e.id, number: e.number, kind: kindOf(e), title: e.title, logline: e.logline, mode: e.mode, minutes: e.minutes, seconds: e.seconds ?? e.outline?.seconds ?? null,
      aspect: e.aspect ?? (kindOf(e) === "short" ? "9:16" : "16:9"), language: e.language === "en" ? "en" : "ja", tier: e.tier, state, credits_quoted: e.credits_quoted,
      outline: e.outline, created_at: e.created_at, rev: boardRev(e),
      job: job ? { id: job.id, status: job.status, note: job.progress?.note ?? null, ...(holdOf(job) ? { hold: await holdView(job, sign) } : {}),
        // where it is (owner, Dec 20 2026: "step 2 of 4 ... and an estimate that updates"): the worker's own count
        ...(LIVE.includes(job.status) && Number(job.progress?.steps) > 0 ? { step: Number(job.progress.step) || 1, steps: Number(job.progress.steps), label: String(job.progress.label ?? job.progress.note ?? ""), ...(job.progress.eta_at ? { eta_at: String(job.progress.eta_at) } : {}), ...(job.progress.part ? { part: Number(job.progress.part), parts: Number(job.progress.parts) || null } : {}) } : {}),
        ...(LIVE.includes(job.status) ? await shownView(job, u, sign) : {}),
        ...(job.status === "canceled" && job.progress?.hold_answer ? { why: STOPPED_AT_START } : {}),
        ...(job.status === "failed" ? { why: filmWhy({ code: job.error_code ?? null, detail: reasons.get(job.id) ?? null, credits: Number(job.credits_reserved ?? 0), refunded: !Number(job.credits_charged ?? 0), named: (e.outline?.screenplay?.cast ?? []).map((c: any) => show.cast.find((m) => m.id === c.id)).filter((m: any) => m?.fan).map((m: any) => String(m.name)) }) } : {}),
        // (a film engine that refused someone else's character: the page offers inspired versions of the named ones)
        error: job.status === "failed" ? (job.error_code === "anime_engine_refused" ? "The film engine refused a character that belongs to someone else. Nothing was charged." : "It could not be made. Nothing was charged.") : null,
        ...(job.status === "failed" && job.error_code === "anime_engine_refused" ? { refused: show.cast.filter((m) => m.fan).map((m) => ({ id: m.id, name: m.name, fan: m.fan })) } : {}) } : null,
      film: film ? { url: await sign(film.key), poster: await sign(film.poster_key), seconds: film.duration ?? null, width: film.width ?? null, height: film.height ?? null,
        // what it was made without or made a lesser way (the worker's left_out; owner, Dec 21 2026: "never silently done")
        // what it has instead of what was ordered: a shot toned down, our own version of a famous design (Dec 23 2026)
        changed: Array.isArray(film.changed) ? film.changed.map((x: unknown) => String(x).slice(0, 220)).slice(0, 4) : [],
        // stopped by them at a refused famous character: what they kept and paid for (studio-anime-hold.ts)
        ...(film.anime?.stopped ? { stopped: { made_seconds: Number(film.anime.stopped.made_s) || 0, seconds: Number(film.anime.stopped.of_s) || 0, credits: Number(job?.credits_charged ?? 0), back: Math.max(0, Number(job?.credits_reserved ?? 0) - Number(job?.credits_charged ?? 0)) } } : {}),
        left_out: Array.isArray(film.left_out) ? film.left_out.map((x: unknown) => String(x).slice(0, 120)).slice(0, 6) : [] } : null,
      subtitles: subs ? await sign(subs.key) : null };
  }));
}
