// Brand Studio: the brand, its films, the order and the routes (rules, prices and the director: studio-adstudio.ts;
// record: docs/ad-studio/BUILD.md in the tradvio-ops repo).
// A BRAND is the thing a person works in (as a show is in Anime Studio): its name and line, colours, logo, up to
// 4 products (library pictures the Products tool has read) and up to 2 presenters (Clone8's made-up Cast: no real
// faces in version 1). A FILM is a storyboard the director wrote for it (free), then ONE priced order:
// POST /api/studio/jobs with options.brand_film { brand_id, film_id }, tool kage_motion, made whole by the Kage Motion
// worker (worker/adstudio). A film that cannot be made is refunded by the usual job path; its state is read back from
// its job, so the person can leave the page.
// Tables studio_brands and studio_brand_films (migration 20261224000000_studio_adstudio.sql, NOT applied yet).
import type { Express } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adFilmCredits, adFilmUsd, adGuided, adGuideOn, adGuideRes, adGuideTakes, adTakeCredits, adTakeUsd, AD_VIEWS, HUSH_SAYS, type AdView, adFormat, adFormatOpen, adLook, adPrices, adShape, adstudioEnabled, adstudioOpen, AD_FORMATS, AD_LIMITS, AD_LOOKS, editAdOutline, screenAdText, words, writeAdFilm,
  realSize, type AdBrief, type AdFormat, type AdOutline, type AdShape, type AdTier } from "./studio-adstudio.js";
import { readAdReference } from "./studio-adstudio-reference.js";
import { checkSpecs, cleanSpecs, hasSpecs, needsCheck, readSpecSheet, sizeMetres, specsWords, SPEC_LIMITS, withSense, type ProductSpecs } from "./studio-adstudio-specs.js";
import { castById, ONE_TAKE_CAST, publicCast } from "./studio-cast.js";
import { productOf } from "./studio-products.js";
import { castAsset } from "./studio-shop-reference.js";
import { ShortsError, type ShortsDeps } from "./studio-shorts.js";
import { creditValueFloor, type PlanLike } from "./studio-pricing.js";
import type { PlanId } from "./studio.js";

type Env = Record<string, string | undefined>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HEX = /^#[0-9a-f]{6}$/i;
const LIVE = ["queued", "running"];
export const BRAND_LIMITS = { brands: 12, products: 4, presenters: 2, name: 60, line: 80, films: 200, /** photos of a product besides its front */ views: 3 };
export type BrandProduct = { asset_id: string; name: string; /** the product's other photographed sides (the picture above is its front): the film may only show what there is a photo of */ views?: Array<{ asset_id: string; view: AdView }> };
export type BrandPresenter = { id: string; asset_id: string; name: string; cast_id: string };
export type BrandRow = { id: string; user_id: string; name: string; line: string | null; colors: string[]; logo_asset_id: string | null; products: BrandProduct[]; presenters: BrandPresenter[]; voice_id: string | null; state: string; created_at: string; updated_at: string };
export type BrandFilmRow = { id: string; brand_id: string; user_id: string; format: AdFormat; title: string; brief: string | null; seconds: number; aspect: AdShape; tier: AdTier; look: string; voice_over: boolean; music: boolean; ai_label: boolean;
  outline: AdOutline; state: string; credits_quoted: number | null; credits_charged: number | null; created_at: string; updated_at: string };

/** Starter makes Standard; Best (true 1080p) needs Creator or Studio. Shown to everyone with the plan it needs. */
export function adTierAllowed(plan: PlanId | null, tier: AdTier): { ok: true } | { needs: PlanId; why: string } {
  if (tier === "best" && plan === ("starter" as PlanId)) return { needs: "creator" as PlanId, why: "Best (true 1080p) needs the Creator or Studio plan. Standard is made on every plan." };
  return { ok: true };
}
async function planOf(sb: SupabaseClient, u: string): Promise<PlanId | null> {
  const r = await sb.from("studio_customers").select("plan_id,status").eq("user_id", u).maybeSingle(); const c = r.data as any;
  return (c && ["active", "trialing"].includes(String(c.status)) ? c.plan_id ?? null : null) as PlanId | null;
}
const clean = (b: any): BrandRow => ({ ...b, colors: (Array.isArray(b.colors) ? b.colors : []).filter((c: any) => HEX.test(String(c))).slice(0, 2), products: Array.isArray(b.products) ? b.products : [], presenters: Array.isArray(b.presenters) ? b.presenters : [] });
export async function readBrand(sb: SupabaseClient, u: string, id: unknown): Promise<BrandRow> {
  if (!UUID.test(String(id ?? ""))) throw new ShortsError("brand_unknown", "That brand could not be found", 404);
  const r = await sb.from("studio_brands").select("*").eq("id", String(id)).eq("user_id", u).eq("state", "live").maybeSingle();
  if (r.error) throw r.error;
  if (!r.data) throw new ShortsError("brand_unknown", "That brand could not be found", 404);
  return clean(r.data);
}
export async function readBrandFilm(sb: SupabaseClient, u: string, brand: BrandRow, id: unknown): Promise<BrandFilmRow> {
  if (!UUID.test(String(id ?? ""))) throw new ShortsError("film_unknown", "That film could not be found", 404);
  const r = await sb.from("studio_brand_films").select("*").eq("id", String(id)).eq("brand_id", brand.id).eq("user_id", u).neq("state", "removed").maybeSingle();
  if (r.error) throw r.error;
  if (!r.data) throw new ShortsError("film_unknown", "That film could not be found", 404);
  return r.data as BrandFilmRow;
}
/** A library picture of the person's own, ready to use. */
async function ownImage(sb: SupabaseClient, u: string, id: unknown): Promise<any> {
  if (!UUID.test(String(id ?? ""))) throw new ShortsError("picture_unknown", "That picture could not be found", 404);
  const r = await sb.from("studio_assets").select("id,name,kind,object_key,status,probe,created_at").eq("id", String(id)).eq("user_id", u).maybeSingle();
  if (r.error) throw r.error;
  if (!r.data || r.data.kind !== "image" || r.data.status !== "ready" || !r.data.object_key) throw new ShortsError("picture_unknown", "That picture could not be found", 404);
  return r.data;
}
/** A product's facts as one line for the director (what the Products tool read from its photo or its shop page). */
export function factsLine(row: any): string {
  const f = productOf(row).facts as any;
  return [f.category, f.colour ? `colour: ${f.colour}` : "", f.label_text ? `label reads: ${f.label_text}` : "", f.line, f.use ? `use: ${f.use}` : ""].map((x) => words(x, 160)).filter(Boolean).join("; ") || "no facts read yet";
}
/** A product's specs for the director's brief: as facts, and its real size in metres for the layout. */
export function specsOfRow(row: any): { specs?: string; size?: [number, number, number] } {
  const sp = row?.probe?.specs; if (!sp || !hasSpecs(sp)) return {};
  const words = specsWords(sp), size = sizeMetres(sp);
  return { ...(words ? { specs: words } : {}), ...(size ? { size } : {}) };
}
/** The narrator's voice: the first presenter's own (each Cast member has one fixed voice), else the brand's, else the house voice. */
export const narratorOf = (brand: BrandRow, env: Env): string | null =>
  castById(brand.presenters[0]?.cast_id)?.voice.id ?? brand.voice_id ?? (words(env.STUDIO_ADSTUDIO_VOICE_ID, 80) || null);

export async function filmJobs(sb: SupabaseClient, u: string, brandId: string): Promise<any[]> {
  const r = await sb.from("studio_jobs").select("id,status,progress,outputs,credits_reserved,credits_charged,created_at,updated_at,error_code,options").eq("user_id", u).eq("options->brand_film->>brand_id", brandId).order("created_at", { ascending: false }).limit(120);
  if (r.error) throw r.error;
  return (r.data ?? []) as any[];
}

/** A film made on the guided route: a Best one-take whose storyboard was written with a camera path, while the route is on. */
export const filmGuided = (film: Pick<BrandFilmRow, "format" | "tier" | "outline">, env: Env) => adGuided(film.format, film.tier, env) && Array.isArray(film.outline?.one_take?.path) && film.outline.one_take!.path!.length > 0;
/** The worker's input for one film (BUILD.md section 4): only the people, products and places the storyboard uses. */
export async function brandFilmInput(sb: SupabaseClient, u: string, brand: BrandRow, film: BrandFilmRow, env: Env, /** another take of this film to finish in place of the delivered one: the engine's id of it and our copy of it */ take?: { id: string; key: string }) {
  const o = film.outline, shots = o.scenes.flatMap((x) => x.shots);
  const usedPeople = new Set(shots.flatMap((x) => x.cast)), usedProducts = new Set(shots.flatMap((x) => x.products));
  const key = async (assetId: string, what: string) => { const a = await sb.from("studio_assets").select("object_key,status").eq("id", assetId).eq("user_id", u).maybeSingle();
    if (a.error) throw a.error; if (!a.data?.object_key || a.data.status !== "ready") throw new ShortsError("brand_picture_gone", `${what} is missing from your library. Add it to the brand again.`, 400); return a.data.object_key as string; };
  const cast = await Promise.all(brand.presenters.filter((p) => usedPeople.has(p.id)).map(async (p) => ({ id: p.id, name: p.name, describe: castById(p.cast_id)?.look ?? p.name, photo_key: await key(p.asset_id, `${p.name}'s picture`) })));
  const specRows = usedProducts.size ? ((((await sb.from("studio_assets").select("id,probe").eq("user_id", u).in("id", [...usedProducts])).data) ?? []) as any[]) : [];
  // the worker keeps 1,200 characters of a product's description: the specs fill what the director's words leave, most important first
  const lookOf = (id: string, look: string) => { const head = `${look} The maker's specifications, to keep exactly: `, w = specsWords(specRows.find((r) => r.id === id)?.probe?.specs, SPEC_LIMITS.worker_describe - head.length - 2); return w ? `${head}${w}.` : look; };
  const products = await Promise.all(brand.products.filter((p) => usedProducts.has(p.asset_id)).map(async (p) => ({ id: p.asset_id, name: p.name, look: lookOf(p.asset_id, o.products.find((x) => x.id === p.asset_id)?.look ?? p.name), photo_key: await key(p.asset_id, `The photo of ${p.name}`),
    // (a side whose photo is gone is left out: the film is made from what there is)
    ...(p.views?.length ? { views: (await Promise.all(p.views.map(async (v) => ({ view: v.view, photo_key: await key(v.asset_id, "").catch(() => null) })))).filter((v) => v.photo_key) } : {}) })));
  if ([...usedProducts].some((id) => !products.some((p) => p.id === id))) throw new ShortsError("brand_picture_gone", "A product in this storyboard is no longer in the brand. Write the storyboard again.", 400);
  if ([...usedPeople].some((id) => !cast.some((p) => p.id === id))) throw new ShortsError("brand_picture_gone", "A presenter in this storyboard is no longer in the brand. Write the storyboard again.", 400);
  const logo_key = brand.logo_asset_id ? await key(brand.logo_asset_id, "The logo").catch(() => null) : null;
  let one_take: any;
  if (film.format === "one_take" && o.one_take) {
    const set0 = o.places.find((p) => p.id === o.one_take!.place_id)?.set;
    // the real size as the specs say NOW (specs saved after the storyboard was written count too), on a copy
    const set = set0 ? JSON.parse(JSON.stringify(set0)) : set0;
    if (set) realSize(set, o.products.map((x) => { const m = sizeMetres(specRows.find((r) => r.id === x.id)?.probe?.specs); return { id: x.id, name: "", facts: "", ...(m ? { size: m } : {}) }; }));
    // the layout as things stand at the end: the same parts and cameras, the people where the director put them last
    const end_people = (Array.isArray(set?.people) ? set.people : []).map((p: any) => { const e = o.one_take!.end_people.find((x) => x.id === String(p?.id)); return e ? { ...p, at: e.at, ...(e.yaw != null ? { yaw: e.yaw } : {}) } : p; });
    one_take = { place_id: o.one_take.place_id, start_camera: o.one_take.start_camera, end_camera: o.one_take.end_camera, end_set: { ...set, people: end_people },
      // the guided route: the camera path the director planned, filmed from a moving greybox (only for a storyboard written with a path)
      ...(filmGuided(film, env) ? { route: "guide", res: adGuideRes(env), takes: take ? 1 : adGuideTakes(env), path: o.one_take.path, ...(take ? { take } : {}),
        // the scene as it was imagined (the engine is told the world, the acting and the sounds), and the second the sound changes
        ...(o.one_take.direction ? { direction: { lead: o.one_take.direction.lead, where: o.one_take.direction.where, around: o.one_take.direction.around, sounds: o.one_take.direction.sounds, ...(o.one_take.direction.bed ? { bed: o.one_take.direction.bed } : {}), acting: o.one_take.direction.acting, ...(o.one_take.direction.extras?.length ? { extras: o.one_take.direction.extras } : {}) } } : {}),
        ...(hushAt(o) != null ? { hush: { at: hushAt(o)!, seen: o.one_take.direction!.hush!.seen, kind: o.one_take.direction!.hush!.kind ?? "other", ...(o.one_take.direction!.hush!.level ? { level: o.one_take.direction!.hush!.level } : {}), ...(typeof o.one_take.direction!.hush!.chime === "boolean" ? { chime: o.one_take.direction!.hush!.chime } : {}) } } : {}) } : {}) };
  }
  return { brand_id: brand.id, film_id: film.id, title: film.title, format: film.format, tier: film.tier, shape: film.aspect, seconds: film.seconds, look: adLook(film.look).id,
    brand: { name: brand.name, ...(brand.line ? { line: brand.line } : {}), ...(brand.colors.length ? { colors: brand.colors } : {}), ...(logo_key ? { logo_key } : {}) },
    cast, products, places: o.places, scenes: o.scenes.map((sc) => ({ id: sc.id, place_id: sc.place_id, summary: sc.summary, shots: sc.shots })), ...(one_take ? { one_take } : {}),
    voice: { narrator: film.voice_over ? narratorOf(brand, env) : null }, /* (a film that turns on the sound dropping has no score: it would cover the quiet) */ music: film.music !== false && !(filmGuided(film, env) && hushAt(o) != null),
    // no text on the film unless the person asked for it (owner, Dec 17 2026): no title, closing line, logo or AI label by default
    titles: { ...(o.titles.show === true && o.titles.open ? { open: o.titles.open } : {}), ...(o.titles.show === true && o.titles.end_line ? { end_line: o.titles.end_line } : {}), logo: o.titles.show === true && !!logo_key, ai_label: film.ai_label === true } };
}

/** The second at which a film's sound changes (the end of its `hush` beat); null when it has none. */
export function hushAt(o: AdOutline): number | null {
  const h = o.one_take?.direction?.hush, shots = o.scenes[0]?.shots ?? []; if (!h || h.beat < 1 || h.beat >= shots.length) return null;
  return Math.round(shots.slice(0, h.beat).reduce((a, x) => a + x.seconds, 0) * 100) / 100;
}
/** The takes a film's jobs kept beside it (guided films), newest making first: which take, the engine's id of it, how
 *  much of it the check found wrong, and whether it is the one the film now shows. A take finished later in place of
 *  the first is the delivered one from then on. */
export function filmTakes(jobs: any[], filmId: string): Array<{ n: number; engine_id: string; wrong: number; delivered: boolean; key: string }> {
  const mine = jobs.filter((j) => j.status === "done" && j.options?.brand_film?.film_id === filmId), made = mine.find((j) => (j.outputs ?? []).some((x: any) => x?.take != null));
  if (!made) return [];
  const swapped = String(mine[0]?.options?.brand_film?.one_take?.take?.id ?? "");
  return (made.outputs as any[]).filter((x) => x?.kind === "video" && x.take != null && x.key).map((x) => ({ n: Number(x.take), engine_id: String(x.engine_id ?? ""), wrong: Number(x.wrong) || 0, key: String(x.key), delivered: swapped ? String(x.engine_id) === swapped : x.delivered === true }))
    .sort((a, b) => a.n - b.n);
}
/** The price and request of making a film: `{ brand_id, film_id }`. Refused before any charge when the studio is not
 *  open to this person, the plan does not make this tier, the film is already made or being made, or a picture is gone. */
export async function quoteBrandFilm(sb: SupabaseClient, u: string, raw: any, plans: PlanLike[], o: { admin: boolean; env?: Env; plan?: PlanId | null }) {
  const env = o.env ?? process.env;
  if (!adstudioEnabled(env) || (!adstudioOpen(env) && !o.admin)) throw new ShortsError("brand_unknown", "One Take is not open yet", 404);
  const brand = await readBrand(sb, u, raw?.brand_id), film = await readBrandFilm(sb, u, brand, raw?.film_id);
  if (!adFormatOpen(film.format, env)) throw new ShortsError("film_format_soon", `${adFormat(film.format)?.name ?? "This format"} opens soon. The one-take product shot is open now.`, 409);
  const jobs = await filmJobs(sb, u, brand.id);
  if (jobs.some((j) => LIVE.includes(j.status) && j.options?.brand_film?.film_id === film.id)) throw new ShortsError("film_making", "This film is being made already. You can leave the page; it carries on.", 409);
  const plan = o.plan !== undefined ? o.plan : await planOf(sb, u);
  if (plan) { const ok = adTierAllowed(plan, film.tier); if ("needs" in ok) throw new ShortsError("film_plan", ok.why, 403); }
  const floor = creditValueFloor(plans);
  // another take of a film that is made: that take is finished in place of the one that was (nothing is filmed again)
  if (raw?.take != null) {
    const n = Math.round(Number(raw.take)), t = filmTakes(jobs, film.id).find((x) => x.n === n);
    if (!jobs.some((j) => j.status === "done" && j.options?.brand_film?.film_id === film.id) || !filmGuided(film, env)) throw new ShortsError("film_take", "This film has no other takes to choose from.", 409);
    if (!t) throw new ShortsError("film_take", "That take is not there any more.", 404);
    if (t.delivered) throw new ShortsError("film_take", "This is the take your film was made from.", 409);
    const usd = Math.round(adTakeUsd(film.seconds) * 100) / 100;
    return { tool: "kage_motion" as const, credits: adTakeCredits(film.seconds, floor),
      options: { brand_film: await brandFilmInput(sb, u, brand, film, env, { id: t.engine_id, key: t.key }), look_title: `${film.title} · ${brand.name}`, usd, cost_usd: usd, priced_by: "table" as const },
      summary: `${brand.name}: ${film.title}, take ${n} finished · not charged if it cannot be made` };
  }
  if (!["outline", "failed"].includes(film.state)) throw new ShortsError("film_made", "This film is already made. Open it to watch it.", 409);
  const input = await brandFilmInput(sb, u, brand, film, env);
  const guide = filmGuided(film, env) ? adGuideRes(env) : null, takes = guide ? adGuideTakes(env) : 1, credits = adFilmCredits(film.format, film.tier, film.seconds, floor, { guide, takes }), usd = Math.round(adFilmUsd(film.format, film.tier, film.seconds, { guide, takes }) * 100) / 100;
  return { tool: "kage_motion" as const, credits,
    options: { brand_film: input, look_title: `${film.title} · ${brand.name}`, usd, cost_usd: usd, priced_by: "table" as const },
    summary: `${brand.name}: ${adFormat(film.format)?.name ?? "film"}, ${film.seconds} s · ${guide ? "best, filmed from a camera plan" : film.tier === "best" ? "1080p best" : "standard"} · not charged if it cannot be made` };
}

/** A brand's films as the page gets them: the row, and its state read from its newest job (written back once). */
export async function brandFilmsOf(sb: SupabaseClient, u: string, brand: BrandRow) {
  const [rows, jobs] = await Promise.all([
    sb.from("studio_brand_films").select("*").eq("brand_id", brand.id).eq("user_id", u).neq("state", "removed").order("created_at", { ascending: false }).limit(BRAND_LIMITS.films),
    filmJobs(sb, u, brand.id)]);
  if (rows.error) throw rows.error;
  const sign = async (k?: string | null) => (k ? (await sb.storage.from("studio-outputs").createSignedUrl(k, 7200)).data?.signedUrl ?? null : null);
  return Promise.all(((rows.data ?? []) as BrandFilmRow[]).map(async (f) => {
    // (newest first: the job that speaks for the film's state; the newest DONE one holds its video, so a take that
    // could not be finished leaves the film as it was)
    const mine = jobs.filter((j) => j.options?.brand_film?.film_id === f.id), job = mine[0] ?? null, made = mine.find((j) => j.status === "done") ?? null;
    const state = !job ? (f.state === "making" ? "outline" : f.state) : LIVE.includes(job.status) ? "making" : made ? "ready" : f.state === "ready" ? "ready" : "failed";
    if (state !== f.state && ["outline", "making", "ready", "failed"].includes(state)) void sb.from("studio_brand_films").update({ state, ...(state === "ready" && made ? { credits_charged: mine.filter((j) => j.status === "done").reduce((a, j) => a + Number(j.credits_charged ?? 0), 0) } : {}), updated_at: new Date().toISOString() }).eq("id", f.id).eq("user_id", u).then(() => undefined, () => undefined);
    const outs = (state === "ready" && made ? made.outputs ?? [] : []) as any[], video = outs.find((x) => x?.kind === "video" && x.take == null), subs = outs.find((x) => x?.kind === "file");
    const takes = state === "ready" ? await Promise.all(filmTakes(jobs, f.id).map(async (t) => ({ n: t.n, delivered: t.delivered, url: await sign(t.key) }))) : [];
    // (the 3D layout stays on the server: the page shows the storyboard, not its numbers)
    // (the camera path stays on the server too; the page is told only that the film has one)
    const planned = f.format === "one_take" && f.tier === "best" && Array.isArray(f.outline.one_take?.path) && f.outline.one_take!.path!.length > 0;
    const { path: _path, ...take } = (f.outline.one_take ?? {}) as any;
    const outline = { ...f.outline, ...(f.outline.one_take ? { one_take: take } : {}), places: f.outline.places.map(({ set, ...p }: any) => ({ ...p, layout: !!set })) };
    return { id: f.id, format: f.format, title: f.title, brief: f.brief, seconds: f.seconds, aspect: f.aspect, tier: f.tier, look: f.look, voice_over: f.voice_over, music: f.music, ai_label: f.ai_label, state, credits_quoted: f.credits_quoted, outline, ...(planned ? { planned: true } : {}), ...(takes.length > 1 ? { takes } : {}), created_at: f.created_at,
      job: job ? { id: job.id, status: job.status, note: job.progress?.note ?? null, error: job.status === "failed" ? (made ? "That take could not be finished. Nothing was charged, and your film is as it was." : "It could not be made. Nothing was charged.") : null } : null,
      film: video ? { url: await sign(video.key), poster: await sign(video.poster_key), seconds: video.duration ?? null, width: video.width ?? null, height: video.height ?? null } : null,
      subtitles: subs ? await sign(subs.key) : null };
  }));
}
/** A brand as the page gets it: its pictures signed for two hours, its films. */
export async function viewBrand(sb: SupabaseClient, u: string, brand: BrandRow) {
  const ids = [brand.logo_asset_id, ...brand.products.flatMap((p) => [p.asset_id, ...(p.views ?? []).map((v) => v.asset_id)]), ...brand.presenters.map((p) => p.asset_id)].filter(Boolean) as string[];
  const assets = ids.length ? (((await sb.from("studio_assets").select("id,object_key,status,probe").eq("user_id", u).in("id", ids)).data ?? []) as any[]) : [];
  const specsOf = (id: string): ProductSpecs | null => { const v = assets.find((x) => x.id === id)?.probe?.specs; return v && hasSpecs(v) ? v : null; };
  const pic = async (id?: string | null) => { const a = assets.find((x) => x.id === id); return a?.object_key && a.status === "ready" ? (await sb.storage.from("studio-uploads").createSignedUrl(a.object_key, 7200)).data?.signedUrl ?? null : null; };
  return { id: brand.id, name: brand.name, line: brand.line ?? "", colors: brand.colors, logo: brand.logo_asset_id ? { asset_id: brand.logo_asset_id, url: await pic(brand.logo_asset_id) } : null,
    products: await Promise.all(brand.products.map(async (p) => ({ ...p, url: await pic(p.asset_id), specs: specsOf(p.asset_id), views: await Promise.all((p.views ?? []).map(async (v) => ({ ...v, url: await pic(v.asset_id) }))) }))), presenters: await Promise.all(brand.presenters.map(async (p) => ({ id: p.id, name: p.name, cast_id: p.cast_id, url: await pic(p.asset_id) }))),
    created_at: brand.created_at, films: await brandFilmsOf(sb, u, brand) };
}
export function adstudioConfig(floor: number, o: { admin: boolean; env: Env }) {
  return { formats: AD_FORMATS.map((f) => ({ ...f, soon: !adFormatOpen(f.id, o.env) })), looks: AD_LOOKS, shapes: ["9:16", "16:9"], prices: adPrices(floor, { guide: adGuideRes(o.env), takes: adGuideTakes(o.env) }), guide: adGuideOn(o.env), ...(adGuideOn(o.env) ? { takes: adGuideTakes(o.env), take_credits: { 10: adTakeCredits(10, floor), 15: adTakeCredits(15, floor) } } : {}), views: [...AD_VIEWS], /** how a film's sound change is said to the person, by its kind */ hush_says: HUSH_SAYS, limits: { ...BRAND_LIMITS, idea_min: AD_LIMITS.idea_min, idea_max: AD_LIMITS.idea_max, action: AD_LIMITS.action, open: AD_LIMITS.open, end_line: AD_LIMITS.end_line },
    // One Take's own models (studio-cast.ts ONE_TAKE_CAST); a brand's earlier presenter from the shared cast still works
    cast: ONE_TAKE_CAST.filter((c) => o.admin || !!c.image).map(publicCast), voice: !!words(o.env.STUDIO_ADSTUDIO_VOICE_ID, 80),
    more: [{ id: "productads", name: "Caught on camera", line: "A problem, your product, the fix: 15-second story ads." }, { id: "kage", name: "Motion promo", line: "Type and graphics, written as code." }] };
}

// ---------------------------------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------------------------------
export function registerAdStudio(app: Express, sbFn: () => SupabaseClient, deps: ShortsDeps & { planOf?: (sb: SupabaseClient, u: string) => Promise<PlanId | null>; castAsset?: typeof castAsset } = {}) {
  const env = deps.env ?? process.env, log = deps.log ?? ((s: string) => console.log(s));
  const floor = async () => creditValueFloor((await import("./studio.js")).PLANS);
  const plan = deps.planOf ?? planOf;
  const admin = async (req: any) => (await import("./studio-admin-auth.js")).isStudioAdmin(req, sbFn(), env);
  const gate = async (req: any, res: any): Promise<string | null> => {
    const u = req.auth && "user_id" in req.auth ? req.auth.user_id : null;
    if (!u) { res.status(401).json({ error: "unauthorized" }); return null; }
    if (!adstudioEnabled(env)) { res.status(503).json({ error: "tool_not_open", detail: "One Take is not switched on yet" }); return null; }
    if (!adstudioOpen(env) && !(await admin(req))) { res.status(503).json({ error: "tool_not_open", detail: "One Take opens soon" }); return null; }
    return u;
  };
  const fail = (res: any, e: any, where: string) => {
    if (e instanceof ShortsError) return res.status(e.status).json({ error: e.code, detail: e.message });
    log(`[brand] ${where} ${String(e?.message ?? e).slice(0, 200)}`); res.status(500).json({ error: "internal_error", detail: "That did not work just now. Try again in a moment." });
  };
  const d = (): ShortsDeps => ({ ...deps, env, log });
  const save = async (sb: SupabaseClient, u: string, id: string, patch: Record<string, unknown>) => { const up = await sb.from("studio_brands").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id).eq("user_id", u); if (up.error) throw up.error; return readBrand(sb, u, id); };
  const colorsOf = (v: unknown) => (Array.isArray(v) ? v : []).map(String).filter((c) => HEX.test(c)).slice(0, 2);

  app.get("/api/studio/adstudio", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn(), rows = await sb.from("studio_brands").select("*").eq("user_id", u).eq("state", "live").order("updated_at", { ascending: false }).limit(BRAND_LIMITS.brands);
      if (rows.error) throw rows.error;
      res.json({ config: adstudioConfig(await floor(), { admin: await admin(req), env }), plan: await plan(sb, u), open: adstudioOpen(env), brands: await Promise.all((rows.data ?? []).map((b) => viewBrand(sb, u, clean(b)))) });
    } catch (e) { fail(res, e, "list"); }
  });
  // a new brand: its name, and the person's word that it is theirs to advertise
  app.post("/api/studio/adstudio/brands", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn(), name = words(req.body?.name, BRAND_LIMITS.name), line = words(req.body?.line, BRAND_LIMITS.line);
      if (name.length < 2) throw new ShortsError("brand_name", "Give the brand a name.", 400);
      if (req.body?.mine !== true) throw new ShortsError("brand_mine", "Tick that this is your brand, or that you have the right to advertise it.", 400);
      const refused = screenAdText(`${name} ${line}`, name); if (refused) throw new ShortsError("brand_refused", refused, 422);
      const n = await sb.from("studio_brands").select("id", { count: "exact", head: true }).eq("user_id", u).eq("state", "live"); if (n.error) throw n.error;
      if ((n.count ?? 0) >= BRAND_LIMITS.brands) throw new ShortsError("brand_many", `You can keep ${BRAND_LIMITS.brands} brands. Remove one first.`, 400);
      const ins = await sb.from("studio_brands").insert({ user_id: u, name, line: line || null, colors: colorsOf(req.body?.colors), mine_at: new Date().toISOString() }).select("*").single(); if (ins.error) throw ins.error;
      res.status(201).json({ brand: await viewBrand(sb, u, clean(ins.data)) });
    } catch (e) { fail(res, e, "brand"); }
  });
  app.patch("/api/studio/adstudio/brands/:id", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn(), brand = await readBrand(sb, u, req.params.id), b = req.body ?? {}, patch: Record<string, unknown> = {};
      if (b.name != null) { const name = words(b.name, BRAND_LIMITS.name); if (name.length < 2) throw new ShortsError("brand_name", "Give the brand a name.", 400); patch.name = name; }
      if (b.line != null) patch.line = words(b.line, BRAND_LIMITS.line) || null;
      if (b.colors != null) patch.colors = colorsOf(b.colors);
      if (b.logo_asset_id !== undefined) patch.logo_asset_id = b.logo_asset_id ? (await ownImage(sb, u, b.logo_asset_id)).id : null;
      const refused = screenAdText(`${patch.name ?? brand.name} ${patch.line ?? brand.line ?? ""}`, String(patch.name ?? brand.name)); if (refused) throw new ShortsError("brand_refused", refused, 422);
      res.json({ brand: await viewBrand(sb, u, await save(sb, u, brand.id, patch)) });
    } catch (e) { fail(res, e, "brand change"); }
  });
  app.delete("/api/studio/adstudio/brands/:id", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try { const sb = sbFn(), brand = await readBrand(sb, u, req.params.id); const up = await sb.from("studio_brands").update({ state: "removed", updated_at: new Date().toISOString() }).eq("id", brand.id).eq("user_id", u); if (up.error) throw up.error; res.json({ ok: true }); }
    catch (e) { fail(res, e, "brand out"); }
  });
  // a product: a library picture the Products tool has read (its facts go to the director, its photo to every take)
  app.post("/api/studio/adstudio/brands/:id/products", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn(), brand = await readBrand(sb, u, req.params.id), row = await ownImage(sb, u, req.body?.asset_id);
      if (!row.probe?.product) throw new ShortsError("product_unread", "Add this picture as a product first (Products reads what it is), then pick it here.", 400);
      if (brand.products.some((p) => p.asset_id === row.id)) return res.json({ brand: await viewBrand(sb, u, brand) });
      if (brand.products.length >= BRAND_LIMITS.products) throw new ShortsError("product_many", `A brand keeps ${BRAND_LIMITS.products} products. Take one out first.`, 400);
      res.status(201).json({ brand: await viewBrand(sb, u, await save(sb, u, brand.id, { products: [...brand.products, { asset_id: row.id, name: words(productOf(row).name, 80) || "the product" }] })) });
    } catch (e) { fail(res, e, "product"); }
  });
  // a product's specifications (owner, Dec 17 2026): kept on the product itself, so every brand and film of it uses them
  app.put("/api/studio/adstudio/products/:asset/specs", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn(), id = String(req.params.asset ?? "");
      const a = await sb.from("studio_assets").select("id,kind,name,object_key,status,probe").eq("id", id).eq("user_id", u).maybeSingle(); if (a.error) throw a.error;
      if (!a.data?.probe?.product) throw new ShortsError("product_unknown", "That product is not in your products.", 404);
      const before: ProductSpecs | null = a.data.probe.specs ?? null, specs = cleanSpecs(req.body?.specs ?? {}), probe = { ...(a.data.probe ?? {}) };
      if (!hasSpecs(specs)) delete probe.specs;
      else {
        let check = before?.check ?? null;
        // "it really is 1 cm": the person confirms what the check doubted (no new model call)
        if (req.body?.keep === true && check && !needsCheck(specs, before)) check = { ...check, kept: true };
        // a check against the product's photo, only when something checkable changed (a model call; never blocks the save)
        else if (needsCheck(specs, before)) {
          const dl = a.data.object_key ? await sb.storage.from("studio-uploads").download(a.data.object_key) : null;
          const mediaType = /\.png$/i.test(a.data.object_key) ? "image/png" : /\.webp$/i.test(a.data.object_key) ? "image/webp" : "image/jpeg";
          check = dl?.data ? await checkSpecs(d(), u, { bytes: Buffer.from(await dl.data.arrayBuffer()), mediaType }, { name: productOf(a.data).name, category: productOf(a.data).facts.category }, specs)
            : { at: new Date().toISOString(), issues: [], failed: true };
          // a size no product of its kind can be is doubted in code too, whatever the model said or if it could not run
          check = withSense(check, specs, productOf(a.data).facts.category);
        }
        probe.specs = { ...specs, at: new Date().toISOString(), check };
      }
      const up = await sb.from("studio_assets").update({ probe, updated_at: new Date().toISOString() }).eq("id", id).eq("user_id", u); if (up.error) throw up.error;
      res.json({ specs: probe.specs ?? null });
    } catch (e) { fail(res, e, "specs"); }
  });
  // a spec sheet, label or product page (a PDF or a picture) read into specs for the person to check before saving
  app.post("/api/studio/adstudio/products/specs/read", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try { res.json({ specs: await readSpecSheet(d(), u, { type: req.body?.type, data: req.body?.data }) }); }
    catch (e) { fail(res, e, "spec sheet"); }
  });
  // another photographed side of a product (its back, its side, from above, a close-up): any library picture of yours
  app.post("/api/studio/adstudio/brands/:id/products/:asset/views", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn(), brand = await readBrand(sb, u, req.params.id), p = brand.products.find((x) => x.asset_id === String(req.params.asset));
      if (!p) throw new ShortsError("product_unknown", "That product is not in this brand.", 404);
      const view = String(req.body?.view ?? "") as AdView; if (!(AD_VIEWS as readonly string[]).includes(view)) throw new ShortsError("view_unknown", "Say which side this photo shows: back, side, top or detail.", 400);
      const row = await ownImage(sb, u, req.body?.asset_id); if (row.id === p.asset_id) throw new ShortsError("view_same", "That picture is already the product's front.", 400);
      const views = [...(p.views ?? []).filter((v) => v.view !== view && v.asset_id !== row.id), { asset_id: row.id, view }];
      if (views.length > BRAND_LIMITS.views) throw new ShortsError("view_many", `A product keeps ${BRAND_LIMITS.views} more photos. Take one out first.`, 400);
      res.status(201).json({ brand: await viewBrand(sb, u, await save(sb, u, brand.id, { products: brand.products.map((x) => (x === p ? { ...p, views } : x)) })) });
    } catch (e) { fail(res, e, "product view"); }
  });
  app.delete("/api/studio/adstudio/brands/:id/products/:asset/views/:view", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try { const sb = sbFn(), brand = await readBrand(sb, u, req.params.id);
      res.json({ brand: await viewBrand(sb, u, await save(sb, u, brand.id, { products: brand.products.map((x) => (x.asset_id === String(req.params.asset) ? { ...x, views: (x.views ?? []).filter((v) => v.view !== String(req.params.view)) } : x)) })) });
    } catch (e) { fail(res, e, "product view"); }
  });
  app.delete("/api/studio/adstudio/brands/:id/products/:asset", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try { const sb = sbFn(), brand = await readBrand(sb, u, req.params.id); res.json({ brand: await viewBrand(sb, u, await save(sb, u, brand.id, { products: brand.products.filter((p) => p.asset_id !== String(req.params.asset)) })) }); }
    catch (e) { fail(res, e, "product out"); }
  });
  // a presenter: one of Clone8's made-up Cast (their picture is copied into the person's library once)
  app.post("/api/studio/adstudio/brands/:id/presenters", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn(), brand = await readBrand(sb, u, req.params.id), c = castById(req.body?.cast_id);
      if (!c || (!c.image && !(await admin(req)))) throw new ShortsError("presenter_unknown", "That presenter could not be found", 404);
      if (brand.presenters.some((p) => p.cast_id === c.id)) return res.json({ brand: await viewBrand(sb, u, brand) });
      if (brand.presenters.length >= BRAND_LIMITS.presenters) throw new ShortsError("presenter_many", `A brand keeps ${BRAND_LIMITS.presenters} presenters. Take one out first.`, 400);
      const asset_id = await (deps.castAsset ?? castAsset)(sb, u, c, deps.fetch ?? fetch);
      res.status(201).json({ brand: await viewBrand(sb, u, await save(sb, u, brand.id, { presenters: [...brand.presenters, { id: c.id, asset_id, name: c.name, cast_id: c.id }] })) });
    } catch (e) { fail(res, e, "presenter"); }
  });
  app.delete("/api/studio/adstudio/brands/:id/presenters/:pid", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try { const sb = sbFn(), brand = await readBrand(sb, u, req.params.id); res.json({ brand: await viewBrand(sb, u, await save(sb, u, brand.id, { presenters: brand.presenters.filter((p) => p.id !== String(req.params.pid)) })) }); }
    catch (e) { fail(res, e, "presenter out"); }
  });
  // a film's storyboard, written by the director (free; needs a plan, as every film does)
  app.post("/api/studio/adstudio/brands/:id/films", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn(), brand = await readBrand(sb, u, req.params.id), b = req.body ?? {}, f = adFormat(b.format);
      if (!f) throw new ShortsError("film_format", "Pick a format.", 400);
      if (!adFormatOpen(f.id, env)) throw new ShortsError("film_format_soon", `${f.name} opens soon. The one-take product shot is open now.`, 409);
      const seconds = Number(b.seconds); if (!f.seconds.includes(seconds)) throw new ShortsError("film_seconds", `${f.name} is ${f.seconds.join(" or ")} seconds.`, 400);
      const tier: AdTier = b.tier === "best" ? "best" : "standard", p = await plan(sb, u);
      if (!p) throw new ShortsError("film_plan", "Making films needs a plan.", 403);
      const allowed = adTierAllowed(p, tier); if ("needs" in allowed) throw new ShortsError("film_plan", allowed.why, 403);
      const idea = words(b.idea, AD_LIMITS.idea_max); if (idea.length < AD_LIMITS.idea_min) throw new ShortsError("film_idea", "Say in a sentence what the film is about.", 400);
      const picked: string[] = Array.isArray(b.product_ids) ? b.product_ids.map(String) : [], products = (picked.length ? brand.products.filter((x) => picked.includes(x.asset_id)) : brand.products).slice(0, 2);
      if (f.id === "one_take" && !products.length) throw new ShortsError("film_product", "A one-take product shot needs a product. Add one to the brand first.", 400);
      const rows = products.length ? (((await sb.from("studio_assets").select("id,name,probe,created_at").eq("user_id", u).in("id", products.map((x) => x.asset_id))).data ?? []) as any[]) : [];
      const voice_over = b.voice_over === true && !!narratorOf(brand, env);
      const brief: AdBrief = { ...(adGuided(f.id, tier, env) ? { guided: true } : {}), format: f.id, seconds, shape: adShape(b.shape), look: adLook(b.look).id, voice_over, brand: { name: brand.name, line: brand.line ?? "" }, idea,
        people: brand.presenters.map((x) => ({ id: x.id, name: x.name, describe: castById(x.cast_id)?.look ?? x.name })),
        products: products.map((x) => ({ id: x.asset_id, name: x.name, facts: factsLine(rows.find((r) => r.id === x.asset_id) ?? { id: x.asset_id, name: x.name }), ...specsOfRow(rows.find((r) => r.id === x.asset_id)), ...(x.views?.length ? { sides: x.views.map((v) => v.view) } : {}) })) };
      // an ad to film it like (owner, Dec 17 2026): read once, before the director (a refusal here costs the person nothing)
      if (b.reference_asset_id) brief.reference = await readAdReference(sb, d(), u, b.reference_asset_id);
      const outline = await writeAdFilm(d(), u, brief);
      const ins = await sb.from("studio_brand_films").insert({ brand_id: brand.id, user_id: u, format: f.id, title: outline.title, brief: idea, seconds, aspect: brief.shape, tier, look: brief.look, voice_over, music: b.music !== false, ai_label: b.ai_label === true,
        outline, state: "outline", credits_quoted: adFilmCredits(f.id, tier, seconds, await floor(), { guide: brief.guided ? adGuideRes(env) : null, takes: brief.guided ? adGuideTakes(env) : 1 }) }).select("id").single(); if (ins.error) throw ins.error;
      res.status(201).json({ film_id: ins.data.id, voice_over, brand: await viewBrand(sb, u, brand) });
    } catch (e) { fail(res, e, "film"); }
  });
  // the storyboard changed before making (free): a shot's action or narration, the titles, the title, the AI label
  app.patch("/api/studio/adstudio/brands/:id/films/:film", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn(), brand = await readBrand(sb, u, req.params.id), film = await readBrandFilm(sb, u, brand, req.params.film);
      if (!["outline", "failed"].includes(film.state)) throw new ShortsError("film_made", "This film is made or being made; its storyboard can no longer change.", 409);
      const outline = editAdOutline(film.outline, req.body ?? {}, brand.name);
      const up = await sb.from("studio_brand_films").update({ outline, title: outline.title, ...(typeof req.body?.ai_label === "boolean" ? { ai_label: req.body.ai_label } : {}), updated_at: new Date().toISOString() }).eq("id", film.id).eq("user_id", u); if (up.error) throw up.error;
      res.json({ brand: await viewBrand(sb, u, brand) });
    } catch (e) { fail(res, e, "storyboard"); }
  });
  // a storyboard not made yet, or a film that failed (refunded), can be thrown away; a made film stays
  app.delete("/api/studio/adstudio/brands/:id/films/:film", async (req: any, res: any) => {
    const u = await gate(req, res); if (!u) return;
    try { const sb = sbFn(), brand = await readBrand(sb, u, req.params.id);
      const up = await sb.from("studio_brand_films").update({ state: "removed", updated_at: new Date().toISOString() }).eq("id", String(req.params.film)).eq("brand_id", brand.id).eq("user_id", u).in("state", ["outline", "failed"]); if (up.error) throw up.error; res.json({ ok: true }); }
    catch (e) { fail(res, e, "film out"); }
  });
}
