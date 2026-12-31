// Anime Studio, phases B2 and B3 (docs/anime/PLAN.md, approved Dec 15 2026): places as 3D sets, and the pictures
// painted from them.
//
// B2. The director lays out each place as a 3D set (one Claude call from the place's layout; our set language,
//     kage-motion src/anime/set.ts), kept in the show (bible.anime.places[i].set). The Kage Motion worker renders it:
//     stills from its cameras and a silent motion guide (job options.anime_set, tool kage_motion).
// B3. Paintings (job options.anime_paint, tool instrument, run here):
//     - view: one render of the empty place painted as an anime frame, for the place's bank (GPT Image 2.6);
//     - keyframe: a render with stand-ins painted with the cast drawn in from their sheets (Seedream 5.5: $0.03, held
//       the characters in the price round);
//     - page: a black-and-white manga page from a scene's panels and the cast's sheets (GPT Image 2.6; Seedream could
//       not draw screentone in the price round).
//     The set test's rule: every view is painted from ITS OWN render, never with another painting as a reference (the
//     painter copies that painting's camera); the look is said in words.
// Off until STUDIO_ANIME_ENABLED; admins only until STUDIO_ANIME_OPEN. NOT yet proven live (Dec 15 2026).
import type { SupabaseClient } from "@supabase/supabase-js";
import { recordCost } from "./studio-costs.js";
import { falPoll, falSubmit, SEEDREAM_55_USD } from "./studio-fal.js";
import { creditValueFloor, creditsForCost, type PlanLike } from "./studio-pricing.js";
import { RecastError } from "./studio-recast.js";
import { CARTOON_LIMITS, readShow, type Show } from "./studio-cartoon.js";
import { ANIME_RATING, animeEnabled, animeGenre, animeOpen, screenAnimeText } from "./studio-anime.js";
import { seriesOf, type AnimePlace } from "./studio-anime-show.js";
import { ShortsError, askModel, type ShortsDeps } from "./studio-shorts.js";

type Env = Record<string, string | undefined>;
const words = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
export const gateOpen = (env: Env, admin: boolean) => { if (!animeEnabled(env) || (!animeOpen(env) && !admin)) throw new ShortsError("anime_unknown", "Anime Studio is not open yet", 404); };
export const placeOf = (show: Show, id: unknown): AnimePlace => {
  const p = seriesOf(show)?.places.find((x) => x.id === String(id ?? ""));
  if (!p) throw new ShortsError("place_unknown", "That place is not in this show", 404);
  return p;
};

// ---------------------------------------------------------------------------------------------------
// B2: the director lays out a place as a 3D set
// ---------------------------------------------------------------------------------------------------
export const PART_KINDS = ["block", "roof", "cylinder", "pole", "lantern", "sign", "cloth", "car", "machine", "tree", "rock", "water", "arch", "stairs", "fence"] as const;
export const SET_WRITER = [
  "You build an anime series' place as a simple 3D greybox set, in metres, from the place's description and layout. A painter will later paint each camera view as a hand-drawn anime frame, so the set only has to get the layout, the scale and the camera right.",
  "The ground is flat at y = 0; x runs left to right, z runs from the back (negative) to the front (positive). Give `ground.size` [width, depth] and `light` (day, dusk, night or overcast).",
  `\`parts\`: 10 to 60 simple parts. Each has \`kind\` (one of: ${PART_KINDS.join(", ")}), a short \`label\`, \`at\` [x, y, z] (the centre of its base; y is 0 unless it hangs or sits on something), \`size\` [width, height, depth], optional \`yaw\` (radians), optional \`color\` ("#rrggbb") and optional \`glow\` (true for lights). Keep everything grey (leave out color) EXCEPT the landmarks a painter must keep in place: signs, lanterns, curtains, machines, vehicles, water and anything the description names by colour. Real sizes: a door is 2 m high, a car 4.2 m long, a two-storey building 6 m high.`,
  "`people`: stand-ins for where characters usually stand, if any: `id`, `name`, `color` (\"#rrggbb\", a different strong colour each), `at` [x, z], `yaw`.",
  "`cameras`: exactly three, at eye height (about 1.6 m) unless the place asks for a high view: `wide` (an establishing view that shows the whole place), `mid` (the main spot where things happen), `reverse` (the opposite direction, so the place can be cut both ways). Each: `id`, `name` (a few words), `pos` [x, y, z], `look` [x, y, z] (the point it looks at, at least 3 m away), `fov` (degrees, 35 to 60). No camera inside a part.",
  ANIME_RATING,
].join("\n");
const N = { type: "number" } as const, V = { type: "array", items: N } as const, S = { type: "string" } as const;
export const SET_SCHEMA = { type: "object", additionalProperties: false, required: ["ground", "light", "parts", "people", "cameras"], properties: {
  ground: { type: "object", additionalProperties: false, required: ["size"], properties: { size: V, color: S } }, light: { type: "string", enum: ["day", "dusk", "night", "overcast"] },
  parts: { type: "array", items: { type: "object", additionalProperties: false, required: ["kind", "label", "at", "size"], properties: { kind: { type: "string", enum: [...PART_KINDS] }, label: S, at: V, size: V, yaw: N, color: S, glow: { type: "boolean" } } } },
  people: { type: "array", items: { type: "object", additionalProperties: false, required: ["id", "name", "color", "at"], properties: { id: S, name: S, color: S, at: V, yaw: N } } },
  cameras: { type: "array", items: { type: "object", additionalProperties: false, required: ["id", "name", "pos", "look", "fov"], properties: { id: S, name: S, pos: V, look: V, fov: N } } } } } as const;

/** The checks a set must pass before it is kept (the worker cleans every number again before it renders). */
export function setOk(x: any): string | null {
  if (!x || !Array.isArray(x.parts) || x.parts.length < 4) return "too few parts";
  if (!Array.isArray(x.cameras) || x.cameras.length < 2) return "too few cameras";
  const ok3 = (v: any) => Array.isArray(v) && v.length === 3 && v.every((n: any) => Number.isFinite(Number(n)));
  if (!x.parts.every((p: any) => (PART_KINDS as readonly string[]).includes(p?.kind) && ok3(p.at) && ok3(p.size))) return "a part is not readable";
  if (!x.cameras.every((c: any) => ok3(c?.pos) && ok3(c?.look) && Math.hypot(c.pos[0] - c.look[0], c.pos[1] - c.look[1], c.pos[2] - c.look[2]) >= 1)) return "a camera is not readable";
  return null;
}
const setsAsked = new Map<string, number[]>();
export function forgetSets() { setsAsked.clear(); }
export const SET_LIMITS = { per_hour: 12, parts_max: 120 };
/** The director builds (or rebuilds) a place's set. Free to the person; one Claude call. */
export async function writeSet(sb: SupabaseClient, d: ShortsDeps, u: string, show: Show, placeId: unknown, raw: { note?: unknown } = {}, now = Date.now()): Promise<Show> {
  const place = placeOf(show, placeId), note = words(raw.note, 300);
  const refused = note ? screenAnimeText(note) : null; if (refused) throw new ShortsError("anime_refused", refused, 422);
  const asked = (setsAsked.get(u) ?? []).filter((t) => now - t < 3600_000);
  if (asked.length >= SET_LIMITS.per_hour) throw new ShortsError("anime_sets_many", "That is a lot of places for one hour. Try again a little later.", 429);
  setsAsked.set(u, [...asked, now]);
  const env = d.env ?? process.env;
  const out = await askModel(d, { model: env.STUDIO_ANIME_DIRECTOR_MODEL || "claude-sonnet-5-5", max_tokens: 8000, system: SET_WRITER, output_config: { format: { type: "json_schema", schema: SET_SCHEMA } },
    messages: [{ role: "user", content: [`The place: ${place.name}.`, `How it looks: ${place.describe}`, `Its layout: ${place.layout}`, show.cast.length ? `The characters (for the stand-ins): ${show.cast.map((c) => c.name).join(", ")}.` : null, note ? `What the person wants changed: ${note}` : null].filter(Boolean).join("\n") }] }, "anime_set", u, { attempt_ms: 150_000 });
  const why = setOk(out);
  if (why) throw new ShortsError("anime_set_failed", "The place did not come out right. Try again, or say a little more about it.", 502, true);
  const set = { ...out, parts: out.parts.slice(0, SET_LIMITS.parts_max), written_at: new Date(now).toISOString() };
  const s = seriesOf(show)!, places = s.places.map((p) => (p.id === place.id ? { ...p, set } : p));
  const bible = { ...show.bible!, anime: { ...s, places } };
  const r = await sb.from("studio_shows").update({ bible, updated_at: new Date(now).toISOString() }).eq("id", show.id).eq("user_id", u);
  if (r.error) throw r.error;
  return { ...show, bible };
}

/** What a set render costs us: the worker's CPU, a few cents a minute (estimate; it books no cost of its own). */
export const SET_RENDER_USD = { view: 0.01, guide_second: 0.004 };
/** A place rendered: `{ show_id, place_id, views?, people?, shape?, guide? }`. Priced at the floor; tool kage_motion. */
export async function quoteAnimeSet(sb: SupabaseClient, u: string, raw: any, plans: PlanLike[], o: { admin: boolean; env?: Env }) {
  const env = o.env ?? process.env; gateOpen(env, o.admin);
  const show = await readShow(sb, u, raw?.show_id, "anime"), place = placeOf(show, raw?.place_id), set = (place as any).set;
  if (!set) throw new ShortsError("place_unbuilt", "Build this place first.", 400);
  const cams = (set.cameras as any[]).map((c) => String(c.id));
  const views = (Array.isArray(raw?.views) ? raw.views.map(String) : cams).filter((v: string) => cams.includes(v)).slice(0, 8);
  const guide = Array.isArray(raw?.guide) ? raw.guide.slice(0, 8) : [];
  const seconds = Math.min(30, guide.reduce((a: number, g: any) => a + Math.max(0, Math.min(30, Number(g?.seconds) || 0)), 0));
  if (!views.length && !seconds) throw new ShortsError("anime_set_empty", "Pick at least one view.", 400);
  const usd = SET_RENDER_USD.view * views.length + SET_RENDER_USD.guide_second * seconds, floor = creditValueFloor(plans);
  return { tool: "kage_motion" as const, credits: creditsForCost(usd, floor),
    options: { anime_set: { show_id: show.id, place_id: place.id, set, views, people: raw?.people === true, shape: raw?.shape === "9:16" ? "9:16" : "16:9", guide }, usd, cost_usd: usd, priced_by: "table" as const },
    summary: `${place.name} · ${views.length} view${views.length === 1 ? "" : "s"}${seconds ? ` + a ${seconds} s motion guide` : ""} · about a minute`, floor };
}

// ---------------------------------------------------------------------------------------------------
// B3: paintings
// ---------------------------------------------------------------------------------------------------
export type PaintKind = "view" | "keyframe" | "page";
export const PAINT_ENDPOINT: Record<PaintKind, string> = { view: "openai/gpt-image-2.6/sunburst/edit", keyframe: "bytedance/seedream/v5.5/edit", page: "openai/gpt-image-2.6/sunburst/edit" };
/** Our cost per painting. Seedream is the host's list price; GPT Image 2.6 is token-billed and not reported, so its two
 *  are the price round's estimates (docs/anime/BAKEOFF.md 3b). */
export const PAINT_USD: Record<PaintKind, number> = { view: 0.15, keyframe: SEEDREAM_55_USD["1.5k"], page: 0.2 };
export const PANELS_MAX = 6;

/** What the painter is told. `look` is the place's description; `cast` the characters in the picture and the colour of
 *  their stand-in; `panels` a page's panels in order. */
export function paintPrompt(kind: PaintKind, o: { genre: string; look?: string; note?: string; cast?: Array<{ name: string; describe: string; color?: string }>; panels?: string[]; shape: "16:9" | "9:16"; /** the show's look (studio-anime-styles.ts) */ frame?: string }): string {
  const style = o.frame ? o.frame : `a frame from a hand-drawn ${o.genre} TV anime: clean line work, cel shading, painted backgrounds, cinematic light`;
  if (kind === "page") return [
    `A black-and-white manga page with ${o.panels!.length} panels, read right to left, top to bottom, with screentone shading, speed lines and strong blacks. No colour, no speech bubbles, no lettering, no sound-effect text.`,
    ...o.panels!.map((p, i) => `Panel ${i + 1}: ${p}`),
    o.cast?.length ? `The characters are drawn exactly as in their reference sheets: ${o.cast.map((c) => `${c.name} (${c.describe})`).join("; ")}.` : "",
    "Original characters only; never a character, show or artist that belongs to someone else.",
  ].filter(Boolean).join("\n");
  return [
    `Paint this exact 3D layout render as ${style}. Keep the camera, the perspective, the horizon and the position and size of every building, sign, lantern, curtain, machine and vehicle exactly where the render has them; keep the colours of the coloured landmarks.`,
    o.look ? `The place: ${o.look}` : "",
    kind === "view" ? "Nobody in the picture: the place is empty." :
      `The coloured capsule figures are stand-ins: replace each with its character, standing where it stands and facing the way its dark mark faces, at the same size: ${(o.cast ?? []).map((c) => `the ${c.color ?? "coloured"} figure is ${c.name} (${c.describe}), drawn exactly as in their reference sheet`).join("; ")}. No other people.`,
    o.note ? `Also: ${o.note}` : "",
    "No text, no logos, no letterbox bars.",
  ].filter(Boolean).join("\n");
}

/** A painting: `{ show_id, kind, render?: { job_id, index }, place_id?, cast?: member ids, panels?: string[], note?, shape? }`.
 *  view/keyframe need a finished set render of this show; page needs panels. Screened, then priced. */
export async function quoteAnimePaint(sb: SupabaseClient, u: string, raw: any, plans: PlanLike[], o: { admin: boolean; env?: Env }) {
  const env = o.env ?? process.env; gateOpen(env, o.admin);
  const kind = (["view", "keyframe", "page"] as PaintKind[]).find((k) => k === raw?.kind);
  if (!kind) throw new ShortsError("paint_kind", "Pick what to paint: a view, a keyframe or a page.", 400);
  const show = await readShow(sb, u, raw?.show_id, "anime"), s = seriesOf(show), genre = animeGenre(s?.genre)?.name ?? "anime";
  const ids: string[] = Array.isArray(raw?.cast) ? raw.cast.map(String).slice(0, 4) : [];
  const cast = ids.map((id) => show.cast.find((c) => c.id === id)).filter(Boolean) as Show["cast"];
  if (ids.length !== cast.length) throw new ShortsError("member_unknown", "A character in this picture is no longer in your show", 404);
  const note = words(raw?.note, 300), panels = (Array.isArray(raw?.panels) ? raw.panels : []).map((p: any) => words(p, 300)).filter(Boolean).slice(0, PANELS_MAX);
  const refused = screenAnimeText([note, ...panels].join(" ")); if (refused) throw new ShortsError("anime_refused", refused, 422);
  let render: { job_id: string; index: number; key: string; place_id: string | null; colors: Record<string, string> } | null = null;
  if (kind !== "page") {
    const j = await sb.from("studio_jobs").select("id,user_id,status,options,outputs").eq("id", String(raw?.render?.job_id ?? "")).eq("user_id", u).maybeSingle();
    const job: any = j.data, out = (job?.outputs ?? []).find((x: any) => x?.kind === "image" && Number(x?.index) === Number(raw?.render?.index ?? 1));
    if (!job || job.status !== "done" || job.options?.anime_set?.show_id !== show.id || !out?.key) throw new ShortsError("render_unknown", "Render this view of the place first.", 400);
    if (kind === "keyframe" && !cast.length) throw new ShortsError("paint_cast", "Pick who is in this keyframe.", 400);
    const people: any[] = job.options.anime_set.set?.people ?? [];
    render = { job_id: job.id, index: Number(out.index), key: out.key, place_id: job.options.anime_set.place_id ?? null, colors: Object.fromEntries(people.map((p) => [String(p.name).toLowerCase(), String(p.color)])) };
  } else if (panels.length < 1) throw new ShortsError("paint_panels", "A page needs at least one panel.", 400);
  const place = render?.place_id ? s?.places.find((p) => p.id === render!.place_id) ?? null : null;
  const shape = raw?.shape === "9:16" ? "9:16" : "16:9";
  const prompt = paintPrompt(kind, { genre, look: place?.describe, note, shape, panels, ...((show.bible as any)?.anime?.style?.frame ? { frame: String((show.bible as any).anime.style.frame) } : {}), cast: cast.map((c) => ({ name: c.name, describe: c.describe, color: render?.colors[c.name.toLowerCase()] })) });
  const usd = PAINT_USD[kind], floor = creditValueFloor(plans);
  return { tool: "instrument" as const, credits: creditsForCost(usd, floor),
    options: { endpoint: PAINT_ENDPOINT[kind], anime_paint: { show_id: show.id, kind, shape, prompt, render, place_id: place?.id ?? null, cast: cast.map((c) => ({ id: c.id, name: c.name, asset_id: c.asset_id })) },
      look_title: `${kind === "page" ? "Manga page" : kind === "view" ? place?.name ?? "A view" : "Keyframe"} · ${show.name}`, usd, cost_usd: usd, priced_by: "table" as const, units: 1, output: "image" as const, params: {}, inputs: {} },
    summary: `${kind === "page" ? `A manga page, ${panels.length} panel${panels.length === 1 ? "" : "s"}` : kind === "view" ? `${place?.name ?? "This view"}, painted` : "A keyframe, painted"} · about a minute · not charged if it cannot be painted`, floor };
}

type Hooks = { renew: (p: Record<string, any>) => Promise<void>; fail: (code: string, retry: boolean, detail?: unknown) => Promise<string> };
/** The painting job: the render and the cast's sheets as signed pictures, one request to the painter, the picture kept.
 *  The request is kept in the job's progress, so a restart does not pay twice. */
export async function runAnimePaintJob(sb: SupabaseClient, deps: ShortsDeps & { now?: () => number }, job: any, h: Hooks): Promise<string> {
  const env = deps.env ?? process.env, log = deps.log ?? (() => undefined), sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))), now = deps.now ?? Date.now, fx = deps.fetch ?? fetch;
  try {
    const a = job.options?.anime_paint, kind = a?.kind as PaintKind;
    if (!a?.prompt || !PAINT_ENDPOINT[kind]) throw new ShortsError("paint_request_unknown", "This painting's request could not be read", 400);
    const p: any = job.progress ?? {};
    await h.renew({ stage: "paint", note: kind === "page" ? "Drawing the manga page" : "Painting" });
    let q: { request_id: string; status_url: string; response_url: string } | null = p.request ?? null;
    if (!q) {
      const urls: string[] = [];
      if (a.render?.key) { const s = await sb.storage.from("studio-outputs").createSignedUrl(a.render.key, 3600); if (!s.data?.signedUrl) throw new RecastError("recast_failed", "the render could not be read", true); urls.push(s.data.signedUrl); }
      const ids = (a.cast ?? []).map((c: any) => String(c.asset_id)).filter(Boolean);
      if (ids.length) {
        const rows = ((await sb.from("studio_assets").select("id,object_key,status").eq("user_id", job.user_id).in("id", ids)).data ?? []) as any[];
        for (const id of ids) { const r = rows.find((x) => x.id === id); if (!r?.object_key || r.status !== "ready") continue; const s = await sb.storage.from("studio-uploads").createSignedUrl(r.object_key, 3600); if (s.data?.signedUrl) urls.push(s.data.signedUrl); }
      }
      if (!urls.length) throw new ShortsError("paint_inputs", "There is nothing to paint from: the render or the character sheets are gone.", 400);
      const body = kind === "keyframe"
        ? { prompt: a.prompt, image_urls: urls, image_size: a.shape === "9:16" ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 }, num_images: 1, output_format: "jpeg", enable_safety_checker: true, sync_mode: false }
        : { prompt: a.prompt, image_urls: urls, aspect_ratio: kind === "page" ? "3:4" : a.shape, quality: kind === "page" ? "high" : "medium", num_images: 1 };
      q = await falSubmit(fx, env, PAINT_ENDPOINT[kind], body); await h.renew({ request: q });
    }
    let res: any = null; const t0 = now();
    for (;;) { if (now() - t0 > 10 * 60_000) throw new RecastError("recast_timeout"); const r = await falPoll(fx, env, q); if (r.state === "done") { res = r.result; break; } await sleep(3000); }
    const url = res?.images?.[0]?.url; if (!url) throw new RecastError("recast_failed", "no painting came back");
    const img = await fx(url); if (!img.ok) throw new RecastError("recast_failed", `painting download ${img.status}`, true);
    const key = `${job.user_id}/${job.id}/${job.lease_token}/1.jpg`;
    const up = await sb.storage.from("studio-outputs").upload(key, Buffer.from(await img.arrayBuffer()), { contentType: "image/jpeg", upsert: true });
    if (up.error) throw up.error;
    recordCost({ job_id: job.id, user_id: job.user_id ?? null, tool: "instrument", provider: "fal", product: PAINT_ENDPOINT[kind], source: `anime_${kind}`, units: { images: 1 }, usd: PAINT_USD[kind], basis: kind === "keyframe" ? "list" : "estimated", ref: `fal:${q.request_id}`, note: `Anime Studio ${kind}` });
    const outputs = [{ index: 1, key, poster_key: key, kind: "image", tool: "instrument", endpoint: PAINT_ENDPOINT[kind], title: job.options?.look_title ?? "Anime", show_id: a.show_id, place_id: a.place_id ?? null, paint: kind, render: a.render ? { job_id: a.render.job_id, index: a.render.index } : null }];
    const done = await sb.rpc("studio_complete", { p_job: job.id, p_token: job.lease_token, p_outputs: outputs, p_credits_charged: job.credits_reserved });
    if (done.error) return "completion_unconfirmed";
    log(`[anime] painted ${JSON.stringify({ job: job.id, kind, show: a.show_id })}`);
    return "done";
  } catch (e: any) {
    const code = e instanceof ShortsError || e instanceof RecastError ? e.code : "anime_paint_failed";
    const retry = e instanceof RecastError ? !!e.retry : e instanceof ShortsError ? e.retry : false;
    log(`[anime] paint failed ${JSON.stringify({ job: job.id, code, error: String(e?.message ?? e).slice(0, 300) })}`);
    return h.fail(code, retry, e);
  }
}

/** A show's set renders and paintings, by place, for the page (newest first). */
export async function artOf(sb: SupabaseClient, u: string, showId: string): Promise<{ sets: any[]; paintings: any[] }> {
  const cols = "id,status,created_at,options,outputs";
  const [a, b] = await Promise.all([
    sb.from("studio_jobs").select(cols).eq("user_id", u).eq("options->anime_set->>show_id", showId).order("created_at", { ascending: false }).limit(60),
    sb.from("studio_jobs").select(cols).eq("user_id", u).eq("options->anime_paint->>show_id", showId).order("created_at", { ascending: false }).limit(120)]);
  if (a.error) throw a.error; if (b.error) throw b.error;
  const sign = async (k?: string) => (k ? (await sb.storage.from("studio-outputs").createSignedUrl(k, 7200)).data?.signedUrl ?? null : null);
  const outs = async (j: any) => Promise.all(((j.outputs ?? []) as any[]).map(async (x) => ({ index: x.index, kind: x.kind, view: x.view ?? null, guide: !!x.guide, title: x.title ?? null, url: await sign(x.key) })));
  return {
    sets: await Promise.all(((a.data ?? []) as any[]).map(async (j) => ({ job_id: j.id, status: j.status, place_id: j.options?.anime_set?.place_id ?? null, created_at: j.created_at, outputs: j.status === "done" ? await outs(j) : [] }))),
    paintings: await Promise.all(((b.data ?? []) as any[]).map(async (j) => ({ job_id: j.id, status: j.status, kind: j.options?.anime_paint?.kind, place_id: j.options?.anime_paint?.place_id ?? null, render: j.options?.anime_paint?.render ? { job_id: j.options.anime_paint.render.job_id, index: j.options.anime_paint.render.index } : null, created_at: j.created_at, outputs: j.status === "done" ? await outs(j) : [] }))),
  };
}
export { CARTOON_LIMITS };
