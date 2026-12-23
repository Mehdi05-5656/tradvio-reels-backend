// Photo to anime (owner, Dec 22 2026): a photo of a real person becomes an anime character. A show has its look, so the
// person is drawn in it. For a one-off film they see themselves drawn in a few looks and tap the one they want; that
// character then carries its look into the film (studio-anime-episode.ts).
//
// Measured Dec 23 2026 (anime-rnd/irl/photo2, two of our AI creators, three looks each): Nano Banana Pro kept the face,
// the sleeves and the hair in all six; Seedream 5.5 changed sleeves twice, kept a cap's logo once and let tied hair
// down once. Nano Banana's own two faults: bare legs where the photo ends at the chest, and one pair of feet smeared
// into what was left of the photo. So the words always dress the figure, and every drawing is looked at beside its
// photo before the person sees it: a fault is drawn again once with the fault named, and one that is still not a
// dressed, single, clean figure is never shown or charged.
//
// Adults only, nobody is ever identified, and the person ticks that it is them or that the one in it agreed.
import type { SupabaseClient } from "@supabase/supabase-js";
import { CAST_ENDPOINT, CARTOON_LIMITS, castMax, counted, memberName, readShow, type Show } from "./studio-cartoon.js";
import { ShortsError, askModel, type ShortsDeps } from "./studio-shorts.js";
import { ownRows, smallJpeg, type OwnDeps } from "./studio-shorts-own.js";
import { RecastError } from "./studio-recast.js";
import { falPoll, falSubmit } from "./studio-fal.js";
import { recordCost } from "./studio-costs.js";
import { creditValueFloor, creditsForCost, type PlanLike } from "./studio-pricing.js";
import { ANIME_STYLES, animeStyleOf, type AnimeStyleId, type ShowStyle } from "./studio-anime-styles.js";
import { CUTOUT_USD, POSE_USD } from "./studio-anime-pose.js";
import { peopleOpen } from "./studio-anime-people.js";

type Env = Record<string, string | undefined>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const plain = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

export const PHOTO_DRAW_ENDPOINT = "fal-ai/nano-banana-pro/edit";
export const PHOTO_DRAW_USD = 0.15;
/** one look: its drawing, one in four drawn again, and the look at each */
export const PHOTO_LOOK_USD = PHOTO_DRAW_USD * 1.25 + 0.02;
/** the photo read once, every look drawn, and the lobby pose of the one kept */
export const photoUsd = (looks: number) => 0.01 + looks * PHOTO_LOOK_USD + POSE_USD + CUTOUT_USD;
export const PHOTO_LIMITS = { looks_max: 3, reads_per_hour: 30 };
export const photoPrices = (floor: number) => Array.from({ length: PHOTO_LIMITS.looks_max }, (_v, i) => creditsForCost(photoUsd(i + 1), floor));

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
export const photoDrawPrompt = (sheet: string, r: Pick<PhotoRead, "legs" | "covered" | "people" | "main" | "looks">, o: { /** the last image is the show's own look */ styleRef?: boolean; fix?: string; /** more photos of them after the first (a clip's other moments, studio-toonshift.ts) */ views?: number } = {}) => [
  `Redraw ${r.people > 1 && r.main ? `${r.main} in this photo (only them)` : "the person in this photo"} as an animated character. ${sheet.replace(/[.]+$/, "")}.${o.styleRef ? " The LAST image shows that drawing style: take only its line, colour and shading, never its people, clothes or place." : ""}`,
  o.views ? `Images 1 to ${o.views + 1} are the SAME person at different moments of one clip. Image 1 decides the face; use the others to get right what it does not show: the face from other sides, facial hair, the shape of the hat, build, arms and every garment. Still draw ONE figure.` : "",
  "ONE figure only, seen head to feet with both shoes and room above the head and below the feet, standing relaxed, body and face turned slightly to one side, eyes open. Plain light grey background, clean to every edge.",
  "It must be recognisably THEM to a friend: the same face shape, brows, nose, jaw, eye shape and colour, skin tone, hair colour, length and cut, hair worn the same way, facial hair, glasses or hat worn the same way round, build and age. Draw what makes this face theirs, as a character designer would; do not make them prettier, younger or thinner.",
  "SKIN: exactly as light or dark as their skin is in the photo where light falls on it, never a shade darker or lighter and never more orange or golden: neither the drawing style nor a dark place around them changes it. The light on them is neutral white, with no golden edge. FACIAL HAIR: all of it is drawn, stubble and a shaved shadow too, as soft shading on the jaw and over the lip; none is added.",
  r.covered ? "The same clothes as in the photo: the same garments, sleeve length, neckline and colours." : "Dress them in a plain crew-neck T-shirt.",
  r.covered && r.legs ? "Whatever the photo does not show is plain and simple and goes with the rest." : "Always fully dressed: plain long trousers down to the ankles and simple closed shoes. Never bare legs.",
  "Leave every logo, badge, brand name, letter, patch, microphone and gadget off the clothes and hat, and wet marks, stains and dirt too: clean blank cloth there. Clothes, hair and skin keep their own colours in plain even light, with no coloured glow on them.",
  `What they look like, in words: ${plain(r.looks, 600)}`,
  "Fully drawn in that animation style, never a filtered or traced photo. No text anywhere, no second figure, no close-up, no other people.",
  o.fix ? `THE LAST DRAWING WAS WRONG: ${o.fix}. Get exactly that right this time.` : ""].filter(Boolean).join("\n");

export const DRAWING_CHECK = [
  "Image 1 is a photo of a person. Image 2 is a character sheet an illustrator drew of them. Look closely at image 2 and answer with the form only. Never say who the person is.",
  "`one_figure`: exactly one figure is drawn (no second view, no floating head). `full_body`: it is seen whole, from the top of the head to both shoes. `clean`: the drawing is finished everywhere: no smeared or missing part, no piece of the photo left in it, no broken hand or face.",
  "`dressed`: the figure wears a top AND trousers, a skirt or a dress that covers them decently, and shoes. Bare legs under a top, underwear or bare skin the photo does not show means false.",
  "`blank`: there is no logo, letter, number, badge or brand mark anywhere in the drawing.",
  "`same_face`: a friend would know them from the drawing (face shape, brows, nose, age). `same_skin`: compare the lit side of the face in both: the drawn skin is as light or dark as theirs; false when it is clearly a shade darker, lighter or more orange. `same_beard`: the facial hair matches, stubble and a shaved shadow included. `same_hair`: the hair's colour, length and the way it is worn match, and a hat is worn the same way round. `same_clothes`: every garment the photo shows has the same type, colour and sleeve length (wet marks and stains are left off on purpose).",
  "`fault`: for anything false, what is wrong in one short sentence to the illustrator, plainly (\"the legs are bare: draw long trousers\"). Empty when all are true.",
  "`looks`: the DRAWN character for a video engine that will not see it, in 30 to 55 words: age range, build, skin tone, hair, facial hair, eyes, hat or glasses, every garment with its colour, shoes. Plain words, never a name.",
].join("\n");
const CHECKS = ["one_figure", "full_body", "clean", "dressed", "blank", "same_face", "same_skin", "same_beard", "same_hair", "same_clothes"] as const;
/** without these a drawing is not shown at all */
const MUST: ReadonlyArray<(typeof CHECKS)[number]> = ["one_figure", "clean", "dressed"];
export const DRAWING_SCHEMA = { type: "object", additionalProperties: false, required: [...CHECKS, "fault", "looks"], properties: { ...Object.fromEntries(CHECKS.map((k) => [k, B])), fault: S, looks: S } } as const;
type Drawn = { key: string; wrong: string[]; fault: string; looks: string };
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

/** `{ studio: "anime", show_id, name, photo: { asset_id, looks: [ids], consent: true } }` */
export async function quotePhotoCharacter(sb: SupabaseClient, u: string, raw: any, plans: PlanLike[], o: { admin: boolean; env?: Env; deps?: ShortsDeps }) {
  const env = o.env ?? process.env;
  if (!peopleOpen("photo", env, o.admin)) throw new ShortsError("photo_not_open", "Photo to anime opens soon", 404);
  const show = await readShow(sb, u, raw?.show_id, "anime");
  if (counted(show.cast).length >= castMax(show)) throw new ShortsError("cast_full", `A show can have up to ${castMax(show)} characters. Take one out to add another.`, 400);
  const name = memberName(raw?.name, show.cast), looks = looksFor(show, raw?.photo?.looks);
  if (raw?.photo?.consent !== true) throw new ShortsError("photo_consent", "Tick that this is you, or that the person in it agreed.", 400);
  const read = await readPhoto(sb, { ...(o.deps ?? {}), env }, u, raw?.photo?.asset_id);
  const usd = Math.round(photoUsd(looks.length) * 1e4) / 1e4, floor = creditValueFloor(plans), credits = creditsForCost(usd, floor);
  const { key, views, ...kept } = read;
  return { tool: "instrument" as const, credits,
    options: { endpoint: CAST_ENDPOINT, cartoon_cast: { studio: "anime", show_id: show.id, look: "anime", name, describe: read.looks, pose_n: show.cast.length, photo: { asset_id: String(raw.photo.asset_id), key, ...(views.length ? { views } : {}), read: kept, looks, consent_at: new Date().toISOString() } },
      look_title: `${name} · from a photo`, usd, cost_usd: usd, priced_by: "table" as const, units: looks.length, output: "image" as const, params: {}, inputs: {} },
    summary: `${name}, drawn from your photo ${looks.length > 1 ? `in ${looks.length} looks to pick from` : `in ${looks[0].name}`} · about a minute · a look that does not come out is not charged`, floor };
}

type Hooks = { renew: (p: Record<string, any>) => Promise<void>; fail: (code: string, retry: boolean, detail?: unknown) => Promise<string> };
type LookState = { request?: any; draws: Drawn[]; error?: string };
export type PhotoJobDeps = OwnDeps & { now?: () => number; /** the pose of a single look, and joining the cast (studio-cartoon.ts) */ finish: (outputs: any[], charge: number) => Promise<string> };
/** The job: each look drawn, looked at beside the photo, drawn again once when something is wrong. What was paid for is
 *  kept in the job's progress, so a restart carries on. A look that does not come out is left out and not charged. */
export async function runPhotoJob(sb: SupabaseClient, deps: PhotoJobDeps, job: any, h: Hooks): Promise<string> {
  const env = deps.env ?? process.env, log = deps.log ?? (() => undefined), sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))), now = deps.now ?? Date.now, fx = deps.fetch ?? fetch, small = deps.small ?? smallJpeg;
  const c = job.options.cartoon_cast, p = c.photo, looks = p.looks as ReturnType<typeof looksFor>, read = p.read as PhotoRead;
  const st: Record<string, LookState> = Object.fromEntries(looks.map((l) => [l.id, { draws: [], ...(job.progress?.photo?.[l.id] ?? {}) }]));
  const keep = () => h.renew({ stage: "character", note: looks.length > 1 ? `Drawing ${c.name} in ${looks.length} looks` : `Drawing ${c.name} from your photo`, photo: st });
  await keep();
  const sign = async (bucket: string, k: string) => { const r = await sb.storage.from(bucket).createSignedUrl(k, 3600); if (r.error || !r.data?.signedUrl) throw new ShortsError("photo_unknown", "Your photo could not be read any more. Add it again.", 404); return r.data.signedUrl; };
  const photoUrl = await sign("studio-uploads", p.key), dl = await sb.storage.from("studio-uploads").download(p.key);
  if (dl.error || !dl.data) throw new ShortsError("photo_unknown", "Your photo could not be read any more. Add it again.", 404);
  const photoJpg = (await small(Buffer.from(await dl.data.arrayBuffer()))).toString("base64");
  // more moments of the same person, when they were cut out of a clip; one that is gone is simply not used
  const views: Array<{ url: string; jpg: string }> = [];
  for (const k of (p.views ?? []) as string[]) try { const x = await sb.storage.from("studio-uploads").download(k); if (x.data) views.push({ url: await sign("studio-uploads", k), jpg: (await small(Buffer.from(await x.data.arrayBuffer()))).toString("base64") }); } catch { /* the first photo is enough */ }
  const one = async (l: (typeof looks)[number]) => {
    const s = st[l.id], style = l.ref_key ? await sign("studio-uploads", l.ref_key) : null;
    for (let round = s.draws.length; round < 2; round++) {
      const last = s.draws[s.draws.length - 1]; if (last && !last.wrong.length) break;
      try {
        if (!s.request) { s.request = await falSubmit(fx, env, PHOTO_DRAW_ENDPOINT, { prompt: photoDrawPrompt(l.sheet, read, { styleRef: !!style, views: views.length, ...(last?.fault ? { fix: last.fault } : {}) }), image_urls: [photoUrl, ...views.map((v) => v.url), ...(style ? [style] : [])], aspect_ratio: "2:3", resolution: "2K", num_images: 1, output_format: "jpeg" }); await keep(); }
        let res: any = null; const t0 = now(); for (;;) { if (now() - t0 > 6 * 60_000) throw new RecastError("recast_timeout"); const r = await falPoll(fx, env, s.request); if (r.state === "done") { res = r.result; break; } await sleep(3000); }
        const url = res?.images?.[0]?.url; if (!url) throw new RecastError("recast_failed", "no drawing came back");
        const img = await fx(url); if (!img.ok) throw new RecastError("recast_failed", `drawing download ${img.status}`, true);
        const bytes = Buffer.from(await img.arrayBuffer()), key = `${job.user_id}/${job.id}/photo/${l.id}-${round + 1}.jpg`;
        const up = await sb.storage.from("studio-outputs").upload(key, bytes, { contentType: "image/jpeg", upsert: true }); if (up.error) throw up.error;
        recordCost({ job_id: job.id, user_id: job.user_id ?? null, tool: "instrument", provider: "fal", product: PHOTO_DRAW_ENDPOINT, source: "anime_photo_character", units: { images: 1 }, usd: PHOTO_DRAW_USD, basis: "list", ref: `fal:${s.request.request_id}`, note: `Photo to anime: ${l.name}${round ? ", drawn again" : ""}` });
        const v = await askModel(deps, { model: READ_MODEL(env), max_tokens: 700, system: DRAWING_CHECK, output_config: { format: { type: "json_schema", schema: DRAWING_SCHEMA } },
          messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: photoJpg } }, { type: "image", source: { type: "base64", media_type: "image/jpeg", data: (await small(bytes)).toString("base64") } },
            ...(views.length ? [{ type: "text", text: "The next images are more photos of the same person as image 1, at other moments. Judge the drawing by all the photos together." }, ...views.map((v) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: v.jpg } }))] : [])] }] }, "anime_photo_check", job.user_id ?? null);
        const wrong = CHECKS.filter((k) => v?.[k] !== true);
        s.draws.push({ key, wrong, fault: plain(v?.fault, 240) || wrong.join(", "), looks: plain(v?.looks, CARTOON_LIMITS.describe_max) }); s.request = undefined; delete s.error;
        log(`[anime] photo drawn ${JSON.stringify({ job: job.id, look: l.id, round: round + 1, wrong })}`); await keep();
      } catch (e: any) { if (e instanceof RecastError && e.code === "lease_lost") throw e; s.request = undefined; s.error = e instanceof RecastError || e instanceof ShortsError ? e.code : "photo_failed"; log(`[anime] photo look not drawn ${JSON.stringify({ job: job.id, look: l.id, round: round + 1, error: String(e?.message ?? e).slice(0, 160) })}`); break; }
    }
  };
  await Promise.all(looks.map(one));
  const outputs = looks.flatMap((l) => { const b = bestDrawing(st[l.id].draws); return b ? [{ kind: "image", key: b.key, poster_key: b.key, tool: "instrument", endpoint: CAST_ENDPOINT, title: looks.length > 1 ? `${c.name} · ${l.name}` : c.name, character: b.looks || c.describe, show_id: c.show_id, photo_look: { id: l.id, name: l.name, jp: l.jp }, ...(b.wrong.length ? { photo_wrong: b.wrong } : {}) }] : []; }).map((o, i) => ({ index: i + 1, ...o }));
  if (!outputs.length) {
    const refused = looks.every((l) => st[l.id].error === "recast_nsfw");
    throw refused ? new ShortsError("photo_engine_refused", "The drawing engine turned this photo down. Try another photo: a plain one, face to the camera, everyday clothes.", 422) : new ShortsError("photo_not_drawn", "The drawing did not come out right, so nothing was charged. Try another photo.", 502, looks.some((l) => st[l.id].draws.length === 0));
  }
  const charge = Math.min(job.credits_reserved, Math.ceil(job.credits_reserved * photoUsd(outputs.length) / photoUsd(looks.length)));
  return deps.finish(outputs, charge);
}

/** Drawings waiting for the person to tap one (they may have left the page while it drew): the newest few of a show. */
export async function waitingPhotos(sb: SupabaseClient, u: string, show: Show, now = Date.now()): Promise<Array<{ job_id: string; name: string; looks: Array<{ id: string; name: string; jp: string; url: string | null }> }>> {
  const r = await sb.from("studio_jobs").select("id,status,options,outputs,created_at").eq("user_id", u).eq("options->cartoon_cast->>show_id", show.id).eq("status", "done").not("options->cartoon_cast->photo", "is", null).gt("created_at", new Date(now - 14 * 86400_000).toISOString()).order("created_at", { ascending: false }).limit(10);
  if (r.error) throw r.error;
  const rows = ((r.data ?? []) as any[]).filter((j) => !j.options?.cartoon_cast?.photo?.dismissed && (j.options?.cartoon_cast?.photo?.looks ?? []).length > 1 && !show.cast.some((m) => m.job_id === j.id)).slice(0, 4);
  return Promise.all(rows.map(async (j) => ({ job_id: j.id, name: String(j.options.cartoon_cast.name), looks: await Promise.all(((j.outputs ?? []) as any[]).filter((o) => o?.photo_look).map(async (o) => ({ ...o.photo_look, url: (await sb.storage.from("studio-outputs").createSignedUrl(o.key, 7200)).data?.signedUrl ?? null }))) })));
}
export async function dismissPhoto(sb: SupabaseClient, u: string, showId: string, jobId: string): Promise<void> {
  if (!UUID.test(jobId)) throw new ShortsError("photo_unknown", "Those drawings could not be found", 404);
  const r = await sb.from("studio_jobs").select("id,options").eq("id", jobId).eq("user_id", u).maybeSingle(); if (r.error) throw r.error;
  const o = (r.data as any)?.options; if (!o?.cartoon_cast?.photo || o.cartoon_cast.show_id !== showId) throw new ShortsError("photo_unknown", "Those drawings could not be found", 404);
  const w = await sb.from("studio_jobs").update({ options: { ...o, cartoon_cast: { ...o.cartoon_cast, photo: { ...o.cartoon_cast.photo, dismissed: true } } } }).eq("id", jobId).eq("user_id", u); if (w.error) throw w.error;
}
/** The looks offered, for the page. */
export const photoLooks = () => ANIME_STYLES.map(({ id, jp, name }) => ({ id, jp, name }));
