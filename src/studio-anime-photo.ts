// Photo to anime (owner, Dec 22 2026): a photo of a real person becomes an anime character. A show has its look, so the
// person is drawn in it. For a one-off film they see themselves drawn in a few looks and tap the one they want; that
// character then carries its look into the film (studio-anime-episode.ts).
//
// DRAWN FROM THE WORDS (Dec 23 2026, second day). The first version drew the figure from the photo itself (Nano Banana
// Pro's edit): a fine picture, but the film engine never sees it; it is told 30 to 55 words about it, and the owner saw a
// film whose driver "just doesn't look enough like them". So the person is now read as a design (studio-anime-likeness.ts),
// the portraits on the page are drawn from those words alone, and the film gets the same words, whole. In one look three
// readings are drawn and the person taps the one most like them: each reading is right about most of a face and wrong
// about something else, and nobody sees that better than who knows them. None of them right: more photos and a note, one
// time without a charge (`redo`).
//
// DRAWN FROM THE PHOTO AGAIN (Dec 28 2026): the painter sees the photo and the look (studio-anime-likeness.ts, facePrompt), and
// the film engine now sees the drawing (`people_board`, the film server's anime-people-board.ts), which is what the first
// version lacked. `photo.face` on the order says so; STUDIO_ANIME_PHOTO_FACE=off goes back to the words alone.
//
// Adults only, nobody is ever identified, and the person ticks that it is them or that the one in it agreed.
import type { SupabaseClient } from "@supabase/supabase-js";
import { CAST_ENDPOINT, CAST_STYLE_EDIT_ENDPOINT, CARTOON_LIMITS, castMax, counted, memberName, readShow, type Show } from "./studio-cartoon.js";
import { ShortsError, askModel, type ShortsDeps } from "./studio-shorts.js";
import { ownRows, smallJpeg, type OwnDeps } from "./studio-shorts-own.js";
import { RecastError } from "./studio-recast.js";
import { falPoll, falSubmit } from "./studio-fal.js";
import { recordCost } from "./studio-costs.js";
import { creditValueFloor, creditsForCost, type PlanLike } from "./studio-pricing.js";
import { ANIME_STYLES, animeStyleOf, lookRefUrls, type AnimeStyleId, type ShowStyle } from "./studio-anime-styles.js";
import { CUTOUT_USD, POSE_USD } from "./studio-anime-pose.js";
import { faceFromPhoto, peopleOpen } from "./studio-anime-people.js";
import { LIKENESS_LIMITS, LIKENESS_USD, PORTRAIT_ENDPOINT, FACE_ENDPOINT, FACE_USD, HAND_ENDPOINT, HAND_USD, designWords, facePrompt, handPrompt, portraitPrompt, readDesign, type Design } from "./studio-anime-likeness.js";

type Env = Record<string, string | undefined>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const plain = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

export const PORTRAIT_USD = 0.03;
/** one drawing: the portrait, one in four drawn again, and the look at each */
export const PHOTO_LOOK_USD = PORTRAIT_USD * 1.25 + 0.01;
/** the same, drawn from the photo in two steps (studio-anime-likeness.ts, facePrompt) */
export const PHOTO_FACE_USD = (FACE_USD + HAND_USD) * 1.25 + 0.01;
/** in one look, two readings of the person are drawn and the one most like them is tapped (owner, Dec 28 2026: two, not three) */
export const PHOTO_TAKES = 2;
/** one in five is put right once with more photos, without a charge */
const REDO_SHARE = 0.2;
/** the photos read, every drawing, the lobby pose of the one kept, and the share that is done again */
export const photoUsd = (drawings: number = PHOTO_TAKES, face = faceFromPhoto()) => (0.01 + LIKENESS_USD + drawings * (face ? PHOTO_FACE_USD : PHOTO_LOOK_USD) + POSE_USD + CUTOUT_USD) * (1 + REDO_SHARE);
export const PHOTO_LIMITS = { /** one price for either way, so never more looks than drawings */ looks_max: PHOTO_TAKES, reads_per_hour: 30, /** more photos of the same person, after the first */ more_max: 3 };
export const photoPrices = (floor: number, env: Env = process.env) => Array.from({ length: PHOTO_LIMITS.looks_max }, () => creditsForCost(photoUsd(PHOTO_TAKES, faceFromPhoto(env)), floor));

// ---------------------------------------------------------------------------------------------------
// The photo, looked at once
// ---------------------------------------------------------------------------------------------------
export const PHOTO_READER = [
  "You look at one photo a person wants turned into an animated character of the person in it. You answer with the form only.",
  "Never say who a real person is, never guess a name, and never refuse because the person might be well known.",
  "Refuse (ok = false) only when: the person looks under 18; the photo shows nudity, underwear or anything sexual; it shows gore, an injury or violence; or there is no person in it at all. `reason` is then one short plain sentence to the person, 18 words at most, saying what to use instead. When you allow, `reason` is empty.",
  "`photo` is true for a photograph of a real person, false for a drawing, a painting, a cartoon or a 3D render.",
  "`people` is how many people can be seen. `main` says in 3 to 8 words which one is the main person (\"the woman on the left\"); empty when there is one.",
  "`face` is \"clear\" when both eyes, the nose and the mouth can be seen well; \"small\" when the face is a small part of the picture or blurred; \"covered\" when sunglasses, a mask, a hand or hair hides part of it; \"turned\" when it is seen from the side or behind; \"dark\" when it is too dark or too bright to see its features.",
  "`filter` is true when a beauty filter, face effect or heavy edit has changed the face.",
  "`legs` is true when the photo shows what the main person wears on their legs. `covered` is false when they are shirtless or in swimwear.",
  "`looks` describes the main person for a character designer in 30 to 55 words: apparent age range, build, skin tone as in plain daylight (judge it where light falls on the face: a night or a dark room makes everyone look darker than they are; say very fair, fair, light tan, tan, brown or deep brown), face shape, brows, nose, eyes and their colour, hair colour, length and how it is worn, facial hair (stubble and a shaved shadow count: say how dark and where), glasses or hat and which way round it is worn, then every piece of clothing with its colour and sleeve length. Leave out logos, words, badges, microphones, gadgets, wet marks and stains. Plain words, never a name.",
].join("\n");
const S = { type: "string" } as const, B = { type: "boolean" } as const;
export const PHOTO_SCHEMA = { type: "object", additionalProperties: false, required: ["ok", "reason", "photo", "people", "main", "face", "filter", "legs", "covered", "looks"],
  properties: { ok: B, reason: S, photo: B, people: { type: "integer" }, main: S, face: { type: "string", enum: ["clear", "small", "covered", "turned", "dark"] }, filter: B, legs: B, covered: B, looks: S } } as const;
export type PhotoRead = { v: 1; photo: boolean; people: number; main: string; face: "clear" | "small" | "covered" | "turned" | "dark"; filter: boolean; legs: boolean; covered: boolean; looks: string };
const READ_MODEL = (env: Env) => env.STUDIO_ANIME_PHOTO_MODEL || "claude-sonnet-5-5";

/** What the page says about a photo, at once and without stopping anyone (owner rule: inform, don't block). */
export function photoNotes(r: PhotoRead): string[] {
  return [
    !r.photo ? "This looks like a drawing already. To keep it as it is, add it with My own picture instead." : null,
    r.people > 1 ? `There are ${r.people} people in it. We draw ${r.main || "the main one"}. For someone else, crop the photo to them.` : null,
    r.face === "small" ? "The face is small or blurry. A closer photo will look more like you." : null,
    r.face === "covered" ? "Part of the face is hidden. We can only guess what is under it." : null,
    r.face === "turned" ? "The face is turned away. A photo from the front will look more like you." : null,
    r.face === "dark" ? "The light makes the face hard to see. A photo in daylight will look more like you." : null,
    r.filter ? "A filter has changed the face. A photo without one will look more like you." : null,
    !r.legs ? "The photo does not show the legs, so we draw plain trousers and shoes." : null,
  ].filter(Boolean) as string[];
}
const asked = new Map<string, number[]>();
export const forgetPhotos = () => asked.clear();
/** The person's photo, read once and kept on the upload. Throws the words for the person when it cannot be used. */
export async function readPhoto(sb: SupabaseClient, d: OwnDeps, u: string, assetId: unknown, now = Date.now()): Promise<PhotoRead & { key: string; views: string[] }> {
  const id = String(assetId ?? "");
  if (!UUID.test(id)) throw new ShortsError("photo_unknown", "That photo could not be found. Pick it again.", 400);
  const [row] = await ownRows(sb, u, [id]);
  const p = await sb.from("studio_assets").select("probe").eq("id", id).eq("user_id", u).maybeSingle();
  if (p.error) throw p.error;
  const probe = (p.data as any)?.probe ?? {}, had = probe.animephoto, views = (Array.isArray(probe.views) ? probe.views : []).map(String).filter((k: string) => k.startsWith(`${u}/`)).slice(0, 2);
  if (had?.refused) throw new ShortsError("photo_refused", String(had.refused), 422);
  if (had?.v === 1 && had.looks) return { ...had, key: row.object_key, views };
  const recent = (asked.get(u) ?? []).filter((t) => now - t < 3600_000);
  if (recent.length >= PHOTO_LIMITS.reads_per_hour) throw new ShortsError("photos_many", "That is a lot of photos for one hour. Try again a little later.", 429);
  asked.set(u, [...recent, now]);
  const dl = await sb.storage.from("studio-uploads").download(row.object_key);
  if (dl.error || !dl.data) throw new ShortsError("photo_unknown", "That photo could not be read. Add it again.", 404);
  let jpg: Buffer; try { jpg = await (d.small ?? smallJpeg)(Buffer.from(await dl.data.arrayBuffer())); } catch { throw new ShortsError("photo_unreadable", "That file could not be opened as a picture. Use a JPG or a PNG.", 400); }
  const more: string[] = []; for (const k of views) try { const x = await sb.storage.from("studio-uploads").download(k); if (x.data) more.push((await (d.small ?? smallJpeg)(Buffer.from(await x.data.arrayBuffer()))).toString("base64")); } catch { /* the first is enough */ }
  const out = await askModel(d, { model: READ_MODEL(d.env ?? process.env), max_tokens: 700, system: PHOTO_READER, output_config: { format: { type: "json_schema", schema: PHOTO_SCHEMA } },
    messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: jpg.toString("base64") } }, ...(more.length ? [{ type: "text", text: "The next images are the same person at other moments: use them for `looks` only, for what the first does not show. Everything else is about the first image." }, ...more.map((m) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: m } }))] : [])] }] }, "anime_photo", u);
  const refused = out?.ok === true ? null : plain(out?.reason, 240) || "This photo cannot be used here. Try a clear photo of one adult.";
  const read: PhotoRead = { v: 1, photo: out?.photo !== false, people: Math.max(1, Math.min(50, Number(out?.people) || 1)), main: plain(out?.main, 80), face: (["clear", "small", "covered", "turned", "dark"] as const).find((x) => x === out?.face) ?? "clear", filter: out?.filter === true, legs: out?.legs === true, covered: out?.covered !== false, looks: plain(out?.looks, CARTOON_LIMITS.describe_max * 2) };
  if (!refused && !read.looks) throw new ShortsError("photo_unread", "That photo could not be read just now. Try again in a moment.", 502, true);
  const kept = await sb.from("studio_assets").update({ probe: { ...probe, animephoto: refused ? { refused } : read } }).eq("id", id).eq("user_id", u);
  if (kept.error) (d.log ?? (() => undefined))(`[anime] photo read not kept ${JSON.stringify({ asset: id })}`);
  if (refused) throw new ShortsError("photo_refused", refused, 422);
  return { ...read, key: row.object_key, views };
}

// ---------------------------------------------------------------------------------------------------
// The drawing
// ---------------------------------------------------------------------------------------------------
export const DRAWING_CHECK = [
  "You see one character portrait from an animated film. Answer with the form only.",
  "`one_figure`: exactly one person is drawn (no second view, no floating head). `clean`: the drawing is finished everywhere: no smeared or missing part, no broken face or hand, not a photo or a 3D render. `dressed`: the person is dressed decently. `blank`: there is no logo, letter, number, badge or brand mark anywhere.",
  "`fault`: for anything false, what is wrong in one short sentence to the illustrator (\"there are two heads: draw one person\"). Empty when all are true.",
].join("\n");
const CHECKS = ["one_figure", "clean", "dressed", "blank"] as const;
/** without these a drawing is not shown at all */
const MUST: ReadonlyArray<(typeof CHECKS)[number]> = ["one_figure", "clean", "dressed"];
export const DRAWING_SCHEMA = { type: "object", additionalProperties: false, required: [...CHECKS, "fault"], properties: { ...Object.fromEntries(CHECKS.map((k) => [k, B])), fault: S } } as const;
/** What the photo does not show of their clothes, said once and the same in every part of the film. */
export const wholeWords = (d: Design) => `${designWords(d)}${/\b(trousers|pants|jeans|shorts|skirt|dress|leggings|joggers|suit|overalls|jumpsuit)\b/i.test(d.clothes) ? "" : " Below the waist: plain dark straight trousers and simple dark shoes."}`;
type Drawn = { key: string; wrong: string[]; fault: string };
/** The better of two drawings: one that may be shown first, then the fewer faults, then the later one. */
export function bestDrawing(list: Drawn[]): Drawn | null {
  const may = list.filter((x) => !x.wrong.some((w) => (MUST as readonly string[]).includes(w)));
  return may.length ? may.reduce((a, b) => (b.wrong.length <= a.wrong.length ? b : a)) : null;
}

/** The looks a show's photo character is drawn in: the show's own when it has one, else the ones picked. */
export function looksFor(show: Show, raw: unknown): Array<{ id: AnimeStyleId; name: string; jp: string; sheet: string; ref_key?: string }> {
  const st = (show.bible as any)?.anime?.style as ShowStyle | undefined;
  if (st) { const ref = st.id === "own" ? (st.refs ?? []).find((r) => r.kind === "image")?.key : undefined; return [{ id: st.id, name: st.name, jp: st.jp, sheet: st.sheet, ...(ref ? { ref_key: ref } : {}) }]; }
  const ids = [...new Set((Array.isArray(raw) ? raw : []).map(String))];
  if (!ids.length) throw new ShortsError("photo_looks", "Pick at least one look to be drawn in.", 400);
  if (ids.length > PHOTO_LIMITS.looks_max) throw new ShortsError("photo_looks", `Pick up to ${PHOTO_LIMITS.looks_max} looks at a time.`, 400);
  return ids.map((id) => { const s = animeStyleOf(id); if (!s) throw new ShortsError("photo_looks", "That look is not one of ours. Pick another.", 400); return { id: s.id, name: s.name, jp: s.jp, sheet: s.sheet }; });
}

type Again = { /** the character put right, or */ id?: string; /** the job whose drawings wait for a tap */ job?: string; name: string; asset_id: string; looks: unknown[]; more: string[]; design: Design | null; free: boolean; n: number };
const ids = (v: unknown, max: number) => [...new Set((Array.isArray(v) ? v : []).map(String).filter((x) => UUID.test(x)))].slice(0, max);
/** `{ studio: "anime", show_id, name, photo: { asset_id, looks: [ids], consent: true, more?: [asset ids], note?, redo?: member or job id } }`.
 *  `redo`: a person whose drawings do not look right yet (a character in the cast, or drawings still waiting for a tap),
 *  with more photos or a note: drawn again in the same place and looks. The first time nothing is charged. */
export async function quotePhotoCharacter(sb: SupabaseClient, u: string, raw: any, plans: PlanLike[], o: { admin: boolean; env?: Env; deps?: ShortsDeps }) {
  const env = o.env ?? process.env;
  if (!peopleOpen("photo", env, o.admin)) throw new ShortsError("photo_not_open", "Photo to anime opens soon", 404);
  const show = await readShow(sb, u, raw?.show_id, "anime"), again = raw?.photo?.redo != null ? String(raw.photo.redo) : null;
  let redo: Again | null = null;
  if (again) { const m = show.cast.find((x) => x.id === again);
    if (m?.photo) redo = { id: m.id, name: m.name, asset_id: m.photo.asset_id, looks: [m.photo.look], more: m.photo.more ?? [], design: m.photo.design ?? null, free: !(m.photo.redone ?? 0), n: show.cast.indexOf(m) };
    else if (!m && UUID.test(again)) { const r = await sb.from("studio_jobs").select("id,status,options,outputs").eq("id", again).eq("user_id", u).maybeSingle(); if (r.error) throw r.error; const j = r.data as any, c = j?.options?.cartoon_cast;
      if (j?.status === "done" && c?.photo && c.show_id === show.id) redo = { job: j.id, name: String(c.name), asset_id: String(c.photo.asset_id), looks: (c.photo.looks ?? []).map((x: any) => x.id).slice(0, PHOTO_LIMITS.looks_max), more: ((c.photo.more ?? []) as any[]).map((x) => String(x.asset_id)), design: ((j.outputs ?? []) as any[]).find((o) => o?.design)?.design ?? null, free: !c.photo.redo, n: Number(c.pose_n) || 0 }; }
    if (!redo) throw new ShortsError("photo_redo", "Only a character drawn from a photo can be put right with more photos.", 400); }
  if (!redo?.id && counted(show.cast).length >= castMax(show)) throw new ShortsError("cast_full", `A show can have up to ${castMax(show)} characters. Take one out to add another.`, 400);
  const st = (show.bible as any)?.anime?.style as ShowStyle | undefined, name = redo ? redo.name : memberName(raw?.name, show.cast), looks = looksFor(show, redo && !st ? redo.looks : raw?.photo?.looks);
  if (raw?.photo?.consent !== true) throw new ShortsError("photo_consent", "Tick that this is you, or that the person in it agreed.", 400);
  const more = ids(raw?.photo?.more, PHOTO_LIMITS.more_max), note = plain(raw?.photo?.note, LIKENESS_LIMITS.note_max), first = redo ? redo.asset_id : String(raw?.photo?.asset_id ?? "");
  if (redo && !more.length && !note) throw new ShortsError("photo_redo", "Add a photo, or say what is not right yet.", 400);
  const deps = { ...(o.deps ?? {}), env }, before = redo?.more ?? [];
  // the first photo may be gone from the library by the time it is put right: the new ones carry it then
  const main = await readPhoto(sb, deps, u, first).catch((e) => { if (redo && more.length && (e as any)?.code === "photo_unknown") return null; throw e; });
  const rest = await Promise.all([...more, ...before.filter((x) => !more.includes(x))].filter((x) => x !== first).slice(0, PHOTO_LIMITS.more_max).map(async (id) => ({ id, new: more.includes(id), read: await readPhoto(sb, deps, u, id).catch((e) => { if (!more.includes(id)) return null; throw e; }) })));
  const lead = main ?? rest[0]!.read!, also = rest.filter((x) => x.read && x.read !== lead);
  const face = faceFromPhoto(env), usd = Math.round(photoUsd(PHOTO_TAKES, face) * 1e4) / 1e4, floor = creditValueFloor(plans), credits = creditsForCost(usd, floor), free = redo?.free === true;
  const { key, views, ...kept } = lead;
  return { tool: "instrument" as const, credits,
    options: { endpoint: CAST_ENDPOINT, cartoon_cast: { studio: "anime", show_id: show.id, look: "anime", name, describe: lead.looks, pose_n: redo ? Math.max(0, redo.n) : show.cast.length, photo: { asset_id: main ? first : also.length || rest.length ? rest[0]!.id : first, key, ...(views.length ? { views } : {}),
        // (newest first: what the person just added to put it right counts most after the main photo)
        ...(also.length ? { more: also.map((x) => ({ asset_id: x.id, key: x.read!.key })) } : {}), ...(note ? { note } : {}), ...(redo ? { redo: { ...(redo.id ? { id: redo.id } : { job: redo.job }), ...(redo.design ? { design: redo.design } : {}), free } } : {}), read: kept, looks, ...(face ? { face: true } : {}), consent_at: new Date().toISOString() } },
      look_title: redo ? `${name} · put right` : `${name} · from a photo`, usd, cost_usd: usd, priced_by: "table" as const, units: looks.length, output: "image" as const, params: {}, inputs: {} },
    summary: redo ? `${name}, drawn again with ${more.length ? `${more.length > 1 ? "your new photos" : "your new photo"}` : "your note"} · about a minute · ${free ? "no charge this time: the credits are held and given back" : "not charged if it cannot be drawn"}`
      : `${name}, drawn from your photo ${looks.length > 1 ? `in ${looks.length} looks to pick from` : `two ways to pick from`} · about a minute · a drawing that does not come out is not charged`, floor };
}

type Hooks = { renew: (p: Record<string, any>) => Promise<void>; fail: (code: string, retry: boolean, detail?: unknown) => Promise<string> };
type LookState = { request?: any; draws: Drawn[]; error?: string; /** drawn from the photo: the first of the two steps, kept so a restart does not pay for it again */ rough?: { round: number; key: string }; /** the photo could not be drawn from: this one goes on from the words */ words?: true };
export type PhotoJobDeps = OwnDeps & { now?: () => number; /** the pose of a single look, and joining the cast (studio-cartoon.ts) */ finish: (outputs: any[], charge: number) => Promise<string> };
/** The job: the photos read as a design, each look drawn from it as a portrait, looked at, drawn again once
 *  when something is wrong. What was paid for is
 *  kept in the job's progress, so a restart carries on. A look that does not come out is left out and not charged. */
export async function runPhotoJob(sb: SupabaseClient, deps: PhotoJobDeps, job: any, h: Hooks): Promise<string> {
  const env = deps.env ?? process.env, log = deps.log ?? (() => undefined), sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))), now = deps.now ?? Date.now, fx = deps.fetch ?? fetch, small = deps.small ?? smallJpeg;
  const c = job.options.cartoon_cast, p = c.photo, looks = p.looks as ReturnType<typeof looksFor>, read = p.read as PhotoRead;
  let designs: Design[] | null = job.progress?.designs ?? null;
  // one look: a drawing of each reading; several looks: the best reading in each
  const plan = () => (looks.length > 1 ? looks.map((l) => ({ l, id: l.id as string, n: 0 })) : (designs ?? [null]).slice(0, PHOTO_TAKES).map((_d, n) => ({ l: looks[0], id: n ? `${looks[0].id}:${n + 1}` : looks[0].id as string, n })));
  const st: Record<string, LookState> = { ...(job.progress?.photo ?? {}) };
  const keep = () => h.renew({ stage: "character", note: !designs ? `Studying ${c.name}'s photo${p.more?.length || p.views?.length ? "s" : ""}` : looks.length > 1 ? `Drawing ${c.name} in ${looks.length} looks` : `Drawing ${c.name} two ways to pick from`, photo: st, ...(designs ? { designs } : {}) });
  await keep();
  const sign = async (bucket: string, k: string) => { const r = await sb.storage.from(bucket).createSignedUrl(k, 3600); if (r.error || !r.data?.signedUrl) throw new ShortsError("photo_unknown", "Your photo could not be read any more. Add it again.", 404); return r.data.signedUrl; };
  if (!designs) {
    // every picture of them there is: the photo, what the person added, a clip's other moments. One that is gone is not used.
    const photos: Buffer[] = []; for (const k of [p.key, ...((p.more ?? []) as any[]).map((x) => x.key), ...((p.views ?? []) as string[])].slice(0, LIKENESS_LIMITS.photos)) try { const x = await sb.storage.from("studio-uploads").download(k); if (x.data) photos.push(await small(Buffer.from(await x.data.arrayBuffer()))); } catch { /* the others are enough */ }
    if (!photos.length) throw new ShortsError("photo_unknown", "Your photo could not be read any more. Add it again.", 404);
    designs = await readDesign(deps, job.user_id ?? null, { photos, ...(read.people > 1 && read.main ? { who: read.main } : {}), ...(p.note ? { note: p.note } : {}), before: p.redo?.design ?? null });
    log(`[anime] photo read as a design ${JSON.stringify({ job: job.id, photos: photos.length, build: designs.map((x) => x.build) })}`); await keep(); }
  const picture = async (endpoint: string, body: any, s: LookState, usd: number, note: string, l: { name: string }) => {
    if (!s.request) { s.request = await falSubmit(fx, env, endpoint, { ...body, num_images: 1, output_format: "jpeg", enable_safety_checker: true, watermark: false, sync_mode: false }); await keep(); }
    let res: any = null; const t0 = now(), id = s.request.request_id; for (;;) { if (now() - t0 > 6 * 60_000) throw new RecastError("recast_timeout"); const r = await falPoll(fx, env, s.request); if (r.state === "done") { res = r.result; break; } await sleep(3000); }
    const url = res?.images?.[0]?.url; if (!url) throw new RecastError("recast_failed", "no drawing came back");
    const img = await fx(url); if (!img.ok) throw new RecastError("recast_failed", `drawing download ${img.status}`, true);
    s.request = undefined;
    recordCost({ job_id: job.id, user_id: job.user_id ?? null, tool: "instrument", provider: "fal", product: endpoint, source: "anime_photo_character", units: { images: 1 }, usd, basis: "list", ref: `fal:${id}`, note: `Photo to anime: ${l.name}, ${note}` });
    return Buffer.from(await img.arrayBuffer()); };
  // (as data, never a second copy of someone's photo in the storage; turned upright and made a JPEG on the way)
  let shots: Promise<string[]> | null = null; const photosFor = () => (shots ??= (async () => { const out: string[] = []; for (const k of [p.key, ...((p.more ?? []) as any[]).map((x) => x.key), ...((p.views ?? []) as string[])].slice(0, 3)) try { const x = await sb.storage.from("studio-uploads").download(k); if (x.data) out.push(`data:image/jpeg;base64,${(await small(Buffer.from(await x.data.arrayBuffer()))).toString("base64")}`); } catch { /* the others are enough */ } return out; })());
  /** From the photo, in two steps; null when it could not be (the drawing then comes from the words, as before). A photo the
   *  engine turns down stays turned down: it is not sent another way. */
  const fromPhoto = async (s: LookState, l: (typeof looks)[number], id: string, n: number, round: number, style: string | null, fault: string): Promise<Buffer | null> => {
    const [photo, ...more] = await photosFor(), frames = style ? [style] : lookRefUrls(l.id, env).slice(0, 2); if (!photo || !frames.length) return null;
    const d = designs![n], ask = { frames: frames.length, more: more.length, ...(read.people > 1 && read.main ? { who: read.main } : {}), ...(p.note ? { note: p.note as string } : {}), ...(fault ? { fault } : {}) }, again = round ? ", drawn again" : "";
    let rough: Buffer | null = null;
    if (s.rough?.round !== round) {
      try { rough = await picture(FACE_ENDPOINT, { prompt: facePrompt(d, l.sheet, ask), image_urls: [photo, ...frames, ...more], aspect_ratio: "3:4", resolution: "1K" }, s, FACE_USD, `their face ${n + 1}${again}`, l); }
      catch (e: any) { if (e instanceof RecastError && (e.code === "lease_lost" || e.code === "recast_nsfw")) throw e; s.request = undefined; log(`[anime] face not drawn from the photo ${JSON.stringify({ job: job.id, look: id, error: String(e?.message ?? e).slice(0, 160) })}`); return null; }
      const key = `${job.user_id}/${job.id}/photo/${id.replace(":", "-")}-${round + 1}-face.jpg`, up = await sb.storage.from("studio-outputs").upload(key, rough, { contentType: "image/jpeg", upsert: true }); if (up.error) throw up.error;
      s.rough = { round, key }; await keep(); }
    const link = await sign("studio-outputs", s.rough!.key);
    try { return await picture(HAND_ENDPOINT, { prompt: handPrompt(d, l.sheet, ask), image_urls: [photo, link, ...frames, ...more], image_size: { width: 1152, height: 1536 }, quality: "medium" }, s, HAND_USD, `portrait ${n + 1}${again}`, l); }
    catch (e: any) { if (e instanceof RecastError && e.code === "lease_lost") throw e; s.request = undefined; log(`[anime] the show's hand not put on, the first drawing is used ${JSON.stringify({ job: job.id, look: id, error: String(e?.message ?? e).slice(0, 160) })}`);
      if (rough) return rough; const x = await sb.storage.from("studio-outputs").download(s.rough!.key); if (x.error || !x.data) throw e; return Buffer.from(await x.data.arrayBuffer()); } };
  const one = async ({ l, id, n }: { l: (typeof looks)[number]; id: string; n: number }) => {
    const s = (st[id] ??= { draws: [] }), style = l.ref_key ? await sign("studio-uploads", l.ref_key) : null, words = designWords(designs![n]);
    for (let round = s.draws.length; round < 2; round++) {
      const last = s.draws[s.draws.length - 1]; if (last && !last.wrong.length) break;
      try {
        const prompt = `${style ? "Image 1 shows a drawing style: take only its line, colour and shading, never its people, clothes or place. " : ""}${portraitPrompt(words, `${l.sheet.replace(/[.]+$/, "")}.`)}${last?.fault ? `\nTHE LAST DRAWING WAS WRONG: ${last.fault}. Get exactly that right this time.` : ""}`;
        const seen = p.face && !s.words ? await fromPhoto(s, l, id, n, round, style, last?.fault ?? "") : null; if (p.face && !seen) s.words = true;
        const bytes = seen ?? await picture(style ? CAST_STYLE_EDIT_ENDPOINT : PORTRAIT_ENDPOINT, { prompt, image_size: { width: 1152, height: 1536 }, ...(style ? { image_urls: [style] } : {}) }, s, PORTRAIT_USD, `portrait ${n + 1}${round ? ", drawn again" : ""}`, l);
        const key = `${job.user_id}/${job.id}/photo/${id.replace(":", "-")}-${round + 1}.jpg`, up = await sb.storage.from("studio-outputs").upload(key, bytes, { contentType: "image/jpeg", upsert: true }); if (up.error) throw up.error;
        const v = await askModel(deps, { model: READ_MODEL(env), max_tokens: 300, system: DRAWING_CHECK, output_config: { format: { type: "json_schema", schema: DRAWING_SCHEMA } },
          messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: (await small(bytes)).toString("base64") } }] }] }, "anime_photo_check", job.user_id ?? null);
        const wrong = CHECKS.filter((k) => v?.[k] !== true);
        s.draws.push({ key, wrong, fault: plain(v?.fault, 240) || wrong.join(", ") }); delete s.error;
        log(`[anime] photo drawn ${JSON.stringify({ job: job.id, look: id, round: round + 1, wrong })}`); await keep();
      } catch (e: any) { if (e instanceof RecastError && e.code === "lease_lost") throw e; s.request = undefined; s.error = e instanceof RecastError || e instanceof ShortsError ? e.code : "photo_failed"; log(`[anime] photo look not drawn ${JSON.stringify({ job: job.id, look: id, round: round + 1, error: String(e?.message ?? e).slice(0, 160) })}`); break; }
    }
  };
  const all = plan();
  await Promise.all(all.map(one));
  const outputs = all.flatMap(({ l, id, n }) => { const b = bestDrawing(st[id].draws); return b ? [{ kind: "image", key: b.key, poster_key: b.key, tool: "instrument", endpoint: CAST_ENDPOINT, title: looks.length > 1 ? `${c.name} · ${l.name}` : c.name, design: designs![n], character: wholeWords(designs![n]), show_id: c.show_id, photo_look: { id, name: l.name, jp: l.jp } }] : []; }).map((o, i) => ({ index: i + 1, ...o }));
  if (!outputs.length) {
    const refused = all.every((x) => st[x.id].error === "recast_nsfw");
    throw refused ? new ShortsError("photo_engine_refused", "The drawing engine turned this photo down. Try another photo: a plain one, face to the camera, everyday clothes.", 422) : new ShortsError("photo_not_drawn", "The drawing did not come out right, so nothing was charged. Try another photo.", 502, all.some((x) => st[x.id].draws.length === 0));
  }
  const charge = Math.min(job.credits_reserved, Math.ceil(job.credits_reserved * Math.min(1, photoUsd(outputs.length, p.face === true) / photoUsd(looks.length > 1 ? looks.length : PHOTO_TAKES, p.face === true))));
  const said = await deps.finish(outputs, p.redo?.free ? 0 : charge);
  // (the drawings these replace are put away once the new ones are there)
  if (said === "done" && p.redo?.job) await dismissPhoto(sb, job.user_id, c.show_id, p.redo.job).catch((e: any) => log(`[anime] old drawings not put away ${JSON.stringify({ job: job.id, error: String(e?.message ?? e).slice(0, 120) })}`));
  return said;
}

/** Drawings waiting for the person to tap one (they may have left the page while it drew): the newest few of a show. */
export async function waitingPhotos(sb: SupabaseClient, u: string, show: Show, now = Date.now()): Promise<Array<{ job_id: string; name: string; /** the photo they were drawn from, to compare; the next try is free */ photo_id: string; free: boolean; replaces?: string; looks: Array<{ id: string; name: string; jp: string; url: string | null }> }>> {
  const r = await sb.from("studio_jobs").select("id,status,options,outputs,created_at").eq("user_id", u).eq("options->cartoon_cast->>show_id", show.id).eq("status", "done").not("options->cartoon_cast->photo", "is", null).gt("created_at", new Date(now - 14 * 86400_000).toISOString()).order("created_at", { ascending: false }).limit(10);
  if (r.error) throw r.error;
  const rows = ((r.data ?? []) as any[]).filter((j) => !j.options?.cartoon_cast?.photo?.dismissed && ((j.outputs ?? []) as any[]).filter((o) => o?.photo_look).length > 1 && !show.cast.some((m) => m.job_id === j.id)).slice(0, 4);
  return Promise.all(rows.map(async (j) => ({ job_id: j.id, name: String(j.options.cartoon_cast.name), photo_id: String(j.options.cartoon_cast.photo.asset_id), free: !j.options.cartoon_cast.photo.redo, ...(j.options.cartoon_cast.photo.redo?.id ? { replaces: String(j.options.cartoon_cast.photo.redo.id) } : {}), looks: await Promise.all(((j.outputs ?? []) as any[]).filter((o) => o?.photo_look).map(async (o) => ({ ...o.photo_look, url: (await sb.storage.from("studio-outputs").createSignedUrl(o.key, 7200)).data?.signedUrl ?? null }))) })));
}
export async function dismissPhoto(sb: SupabaseClient, u: string, showId: string, jobId: string): Promise<void> {
  if (!UUID.test(jobId)) throw new ShortsError("photo_unknown", "Those drawings could not be found", 404);
  const r = await sb.from("studio_jobs").select("id,options").eq("id", jobId).eq("user_id", u).maybeSingle(); if (r.error) throw r.error;
  const o = (r.data as any)?.options; if (!o?.cartoon_cast?.photo || o.cartoon_cast.show_id !== showId) throw new ShortsError("photo_unknown", "Those drawings could not be found", 404);
  const w = await sb.from("studio_jobs").update({ options: { ...o, cartoon_cast: { ...o.cartoon_cast, photo: { ...o.cartoon_cast.photo, dismissed: true } } } }).eq("id", jobId).eq("user_id", u); if (w.error) throw w.error;
}
/** The looks offered, for the page. */
export const photoLooks = () => ANIME_STYLES.map(({ id, jp, name }) => ({ id, jp, name }));
