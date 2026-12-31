// The settings of a show, designed by the person (owner, Dec 29 2026: "users can 'build their next scene setting' and once
// they find the one they like it's properly wired and connected to understand how to make it look in their actual film ...
// it makes settings for the scene for the users to choose if they like, change it, describe what they want it to look like,
// add an example, it could be an animated example or a real setting that is made into an anime version").
// Three settings a go, from words, a drawing or a photo; empty places in the show's own look. The one they pick is what
// the film's takes are drawn from (studio-show-use.ts placeLooks -> the worker's place_looks). Our cost: three pictures.
import type { SupabaseClient } from "@supabase/supabase-js";
import { askModel, ShortsError, type ShortsDeps } from "./studio-shorts.js";
import { smallJpeg } from "./studio-shorts-own.js";
import { screenAnimeText } from "./studio-anime.js";
import { gateOpen } from "./studio-anime-art.js";
import { animeGenre } from "./studio-anime.js";
import { seriesOf } from "./studio-anime-show.js";
import { readShow } from "./studio-cartoon.js";
import { creditsForCost, creditValueFloor, type PlanLike } from "./studio-pricing.js";
import { recordCost } from "./studio-costs.js";
import { RecastError } from "./studio-recast.js";
import { falPoll, falSubmit, SEEDREAM_55_USD } from "./studio-fal.js";
import { forPainter, settledIn, showLooks } from "./studio-show-use.js";
import { wordsMark } from "./studio-show-prepare.js";
import { line, readNote, roomOpen, ROOM_LIMITS, type NotePicture, type NoteRow } from "./studio-show-room.js";

type Env = Record<string, string | undefined>;
export type PlaceHow = "words" | "drawing" | "photo";
export const PLACE = { count: 3, usd_each: SEEDREAM_55_USD["1.5k"], look_usd: 0.004, words: "bytedance/seedream/v5.5/text-to-image", edit: "bytedance/seedream/v5.5/edit", words_max: 1200 };
export const placeUsd = (count = PLACE.count) => Math.round((count * (PLACE.usd_each + PLACE.look_usd)) * 1e4) / 1e4;
export const placesConfig = (floor: number) => ({ credits: creditsForCost(placeUsd(), floor), count: PLACE.count, /** one picture, as "Make all" makes them */ one: creditsForCost(placeUsd(1), floor) });

/** Three ways to see one place. A design from words differs in its layout; a drawing's or a photo's layout is the
 *  person's, so only the light and the framing change. */
const WAYS: Record<PlaceHow, string[]> = {
  words: ["Seen wide from the front at eye level, the whole place readable at a glance.", "A different design of the same place: another layout and other landmarks, seen from a corner so its depth shows.", "A third design of the same place, more dramatic: a low camera, strong shapes close to us and the place opening behind them."],
  drawing: ["Seen exactly as in the drawing.", "The same layout with richer light: a different hour of the day than the first idea the drawing gives.", "The same layout, seen from a few steps back, so more of what is around it shows."],
  photo: ["The light and hour of the photo.", "The same place late in the day, long warm light and deep shadows.", "The same place at night, lit only by the lights it has."],
};
export function placePrompt(o: { how: PlaceHow; way: number; name: string; body: string; words: string; frame: string; style?: string; /** the show's own rules of look */ looks?: string }): string {
  // (their look stands first and once more after the light: said only late, one setting of three came out in full colour in a
  // show of black, white and one warm colour, Dec 29 2026)
  return [
    o.looks ? `The look of this show, kept by the whole picture, its sky, ground and far background too: ${o.looks}` : "",
    o.how === "words" ? `A background painting of one place, drawn as ${o.frame}.`
      : o.how === "drawing" ? `Turn this rough drawing of a place into a finished background painting, drawn as ${o.frame}. Keep the drawing's layout: every building, wall, opening, piece of furniture and landmark stays where it was drawn and keeps its shape. Scribbles become the real things they stand for. Any handwriting on the drawing is a note to you about what a thing is: rub out every word of it and paint the ground, water, wall or sky that is behind it.`
      : `Redraw this real place as a background painting, drawn as ${o.frame}. Keep the camera, the room's or street's layout, and every large object where the photo has it, so someone who knows the place knows it at once; draw everything new in line and paint, nothing photographic.`,
    `The place: ${[o.name, o.body].filter(Boolean).join(". ")}`, o.words ? `What the person wants: ${o.words}` : "", WAYS[o.how][o.way] ?? WAYS[o.how][0],
    o.style ? `The look, in full: ${o.style}` : "", o.looks ? `Whatever the hour and the light, the look of this show comes before every other word about colour, line and light here: ${o.looks}` : "",
    "Nobody in the picture: no people, no figures, no silhouettes. No readable text, no logos, no brand names, no letterbox bars, no frame.",
  ].filter(Boolean).join("\n");
}
/** The place in a picture in words, for the script: what is where, so the writer stages it in the place that is filmed. */
export async function seePlace(d: ShortsDeps & { small?: (b: Buffer) => Promise<Buffer> }, bytes: Buffer, name: string, user: string | null): Promise<string | null> {
  const jpg = await (d.small ?? smallJpeg)(bytes);
  const out: any = await askModel(d, { model: (d.env ?? process.env).STUDIO_SHOW_LOOK_MODEL || "claude-sonnet-5-5", max_tokens: 1500, output_config: { effort: "low", format: { type: "json_schema", schema: { type: "object", additionalProperties: false, required: ["look"], properties: { look: { type: "string", description: "about 60 words, never fewer than 45 or more than 80; the count itself is never written" } } } } },
    system: "Describe this setting of an anime film for the person who stages scenes in it, shortly: what kind of place, what stands left, centre and right, what is near and far, where one can enter and walk, its materials and main colours, and its light and hour. Only what is in the picture. No people, no feelings, no talk of a picture, drawing or camera.",
    messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: jpg.toString("base64") } }, { type: "text", text: `It is called: ${name}` }] }] }, "anime_room_place", user);
  return line(noCount(String(out?.look ?? "")), 600) || null;
}
/** (a real one read "A drab open-plan office, 45 to 80 words. Left: ...", and that went into a film's script: Dec 29 2026) */
export const noCount = (t: string): string => t.replace(/\s*[,;:(-]?\s*\b(?:about |in |around )*\d+(?:\s*(?:to|-|\u2013)\s*\d+)?\s+words\b\)?/gi, "");

/** `options.anime_place`: { show_id, note_id, how, words?, asset_id?, count? } (count 1: one picture, used at once) screened, then priced. */
export async function quoteAnimePlace(sb: SupabaseClient, u: string, raw: any, plans: PlanLike[], o: { admin: boolean; env?: Env; deps?: ShortsDeps }) {
  const env = o.env ?? process.env; gateOpen(env, o.admin); if (!roomOpen(env, o.admin)) throw new ShortsError("tool_not_open", "Building your show's places opens soon.", 503);
  const show = await readShow(sb, u, raw?.show_id, "anime"), n = await readNote(sb, u, show.id, raw?.note_id); if (n.kind !== "place") throw new ShortsError("place_only", "Pictures are made for places.", 400);
  const how = (["words", "drawing", "photo"] as const).find((x) => x === raw?.how); if (!how) throw new ShortsError("place_how", "Start from words, a drawing or a photo.", 400);
  const count = Number(raw?.count) === 1 ? 1 : PLACE.count, ready = n.make?.on && n.make.look && !n.clash && (n.make.said || n.make.from === wordsMark(n)) ? n.make : null, name = ready?.name || n.name;
  const said = line(raw?.words, PLACE.words_max), refused = screenAnimeText(`${n.name}. ${ready?.look ?? ""} ${n.body} ${said}`, { written: true }); if (refused) throw new ShortsError("anime_refused", refused, 422);
  if (n.pictures.length + count > ROOM_LIMITS.pictures_max) throw new ShortsError("pictures_full", `A place keeps up to ${ROOM_LIMITS.pictures_max} pictures. Remove some first.`, 409);
  let key: string | null = null;
  if (how !== "words") {
    const a = /^[0-9a-f-]{36}$/i.test(String(raw?.asset_id ?? "")) ? (await sb.from("studio_assets").select("id,kind,status,object_key").eq("id", String(raw.asset_id)).eq("user_id", u).maybeSingle()).data as any : null;
    if (!a?.object_key || a.kind !== "image" || a.status !== "ready") throw new ShortsError("picture_unknown", how === "photo" ? "Add a photo of the place first." : "Add your drawing first.", 400); key = a.object_key;
  }
  const s = seriesOf(show), frame = s?.style?.frame || `a frame from a hand-drawn ${animeGenre(s?.genre)?.name ?? ""} TV anime: clean line work, cel shading, painted backgrounds, cinematic light`.replace(/\s+/g, " ");
  const usd = placeUsd(count), floor = creditValueFloor(plans);
  // what is told in two ways stays out until they answer; who lives there acts in the films and is no part of the background
  // (prepared from their files: the look and the layout a painter needs, and nothing of the story)
  const told = (ready ? [ready.look, ready.layout ?? ""].filter(Boolean) : settledIn(n)).join("\n").slice(0, 1200), looks = await showLooks(sb, env, u, show.id, undefined, n.scope ?? null);
  // (which of their rules this picture needs is asked inside the job: asked here, twenty places kept the page waiting for a
  // minute before the last one was started, Dec 30 2026. A prepared place holds no people, so only the rules are sorted)
  const from: PlaceFrom = { body: told, frame, ...(s?.style?.bible ? { style: s.style.bible.slice(0, 900) } : {}), looks, clean: !ready };
  return { tool: "instrument" as const, credits: creditsForCost(usd, floor),
    options: { endpoint: how === "words" ? PLACE.words : PLACE.edit, anime_place: { v: 1, show_id: show.id, note_id: n.id, name, how, ...(count === 1 ? { use: true } : {}), ...(said ? { words: said } : {}), ...(key ? { key } : {}),
      count, from },
      look_title: `${name} · ${show.name}`, usd, cost_usd: usd, priced_by: "table" as const, units: count, output: "image" as const, params: {}, inputs: {} },
    summary: count === 1 ? `${name}, painted for ${show.name} · about a minute · not charged if it cannot be painted` : `${n.name}: ${PLACE.count} settings to pick from · about a minute · you pay only for the ones that come out`, floor };
}

type PlaceFrom = { body: string; frame: string; style?: string; looks: string | null; /** as they wrote it: who lives there is taken out first */ clean: boolean };
/** What each picture of a place is asked for: their rules this picture needs, and the place without who lives in it. */
export async function placePrompts(d: ShortsDeps, a: any, user: string): Promise<string[]> {
  if (Array.isArray(a?.prompts)) return a.prompts as string[]; const f = a?.from as PlaceFrom | undefined; if (!f?.frame) return [];
  const { looks, place } = await forPainter(d, { looks: f.looks, ...(f.clean ? { place: f.body } : {}), what: `A place, with nobody in it${a.how === "words" ? "" : `, painted after the person's own ${a.how}`}: ${[a.name, f.body, a.words].filter(Boolean).join(". ")}`, ms: 25_000 }, user), body = line(f.clean ? place : f.body, 1200);
  return Array.from({ length: Number(a.count) === 1 ? 1 : PLACE.count }, (_, way) => placePrompt({ how: a.how, way, name: a.name, body, words: a.words ?? "", frame: f.frame, style: f.style, looks: looks ?? undefined }));
}

/** The connection dropped on the way (Dec 31 2026: 1 of 15 places lost to one "fetch failed" after its picture was
 *  ordered). The order is kept in the run, so another turn asks about the same one and pays for nothing twice. */
export const dropped = (e: any): boolean => !(e instanceof ShortsError) && !(e instanceof RecastError) && /fetch failed|ECONNRESET|ETIMEDOUT|EPIPE|socket hang up|other side closed|terminated|network/i.test(`${e?.message ?? e} ${e?.cause?.code ?? ""}`);
type Hooks = { renew: (p: Record<string, any>) => Promise<void>; fail: (code: string, retry: boolean, detail?: unknown) => Promise<string>; /** one of many in a run (studio-show-make.ts): handed over instead of closing the job */ complete?: (outputs: any[], charge: number) => Promise<void> };
/** The job: three pictures at once, each looked at, put on the place's entry. The requests are kept in the job, so a
 *  restart never pays twice. Charged by the picture; none is not charged. */
export async function runAnimePlaceJob(sb: SupabaseClient, deps: ShortsDeps & { now?: () => number; small?: (b: Buffer) => Promise<Buffer> }, job: any, h: Hooks): Promise<string> {
  const env = deps.env ?? process.env, log = deps.log ?? (() => undefined), sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))), now = deps.now ?? Date.now, fx = deps.fetch ?? fetch;
  try {
    const a = job.options?.anime_place, n = Array.isArray(a?.prompts) ? a.prompts.length : Number(a?.count) === 1 ? 1 : PLACE.count, painting = n === 1 ? "Painting it" : `Painting ${n} settings`;
    if (!a?.note_id || !(a.prompts?.length || a.from?.frame)) throw new ShortsError("place_request_unknown", "This setting's request could not be read", 400);
    await h.renew({ stage: "paint", note: painting, done: 0, total: n });
    const endpoint = a.how === "words" ? PLACE.words : PLACE.edit, had = (job.progress?.requests ?? {}) as Record<string, any>, reqs: Record<string, any> = { ...had };
    let url: string | null = null; if (a.key) { const s = await sb.storage.from("studio-uploads").createSignedUrl(a.key, 3600); url = s.data?.signedUrl ?? null; if (!url) throw new ShortsError("picture_unknown", "Your picture could not be opened. Add it again.", 400); }
    const prompts = Array.from({ length: n }, (_, i) => i).every((i) => reqs[i]) ? new Array<string>(n).fill("") : await placePrompts({ ...deps, env }, a, job.user_id);
    for (let i = 0; i < prompts.length; i++) if (!reqs[i]) { reqs[i] = await falSubmit(fx, env, endpoint, { prompt: prompts[i], ...(url ? { image_urls: [url] } : {}), image_size: { width: 1920, height: 1080 }, num_images: 1, output_format: "jpeg", enable_safety_checker: true, sync_mode: false }); await h.renew({ requests: { ...reqs } }); }
    const t0 = now(); let done = 0; const errors: any[] = [];
    const made = (await Promise.all(prompts.map(async (_p, i) => {
      try {
        for (;;) {
          if (now() - t0 > 8 * 60_000) throw new RecastError("recast_timeout");
          const r = await falPoll(fx, env, reqs[i]); if (r.state !== "done") { await sleep(2500); continue; }
          const at = r.result?.images?.[0]?.url; if (!at) throw new RecastError("recast_failed", "no picture came back");
          const img = await fx(at); if (!img.ok) throw new RecastError("recast_failed", `picture download ${img.status}`, true);
          const bytes = Buffer.from(await img.arrayBuffer()), key = `${job.user_id}/${job.id}/${job.lease_token}/${i + 1}.jpg`, up = await sb.storage.from("studio-outputs").upload(key, bytes, { contentType: "image/jpeg", upsert: true }); if (up.error) throw up.error;
          recordCost({ job_id: job.id, user_id: job.user_id ?? null, tool: "instrument", provider: "fal", product: endpoint, source: "anime_place", units: { images: 1 }, usd: PLACE.usd_each, basis: "list", ref: `fal:${reqs[i].request_id}`, note: "Anime Studio place" });
          const seen = await seePlace({ ...deps, env }, bytes, String(a.name ?? "the place"), job.user_id ?? null).catch(() => null);
          await h.renew({ done: ++done, note: painting }); return { i, key, seen };
        }
      } catch (e) { errors.push(e); log(`[anime] a setting was not painted ${JSON.stringify({ job: job.id, n: i + 1, error: String((e as any)?.message ?? e).slice(0, 200) })}`); return null; }
    }))).filter((x): x is { i: number; key: string; seen: string | null } => !!x);
    if (!made.length) throw errors[0] ?? new RecastError("recast_failed", "no picture came back");
    // on the place's entry before the job is called done, so the page finds them there; another change meanwhile is kept
    const at = new Date(now()).toISOString(), pics: NotePicture[] = made.map((m) => ({ id: `${String(job.id).slice(0, 8)}-${m.i + 1}`, key: m.key, bucket: "studio-outputs", how: a.how, ...(a.words ? { words: a.words } : {}), ...(m.seen ? { seen: m.seen } : {}), at }));
    let kept = false;
    for (let n = 0; n < 5 && !kept; n++) {
      const r = await sb.from("studio_show_notes").select("*").eq("id", a.note_id).eq("user_id", job.user_id).eq("state", "live").maybeSingle(); if (r.error) throw r.error; const row = r.data as NoteRow | null; if (!row) break; // (the place was removed meanwhile: the pictures stay in the library)
      const fresh = pics.filter((p) => !row.pictures.some((x) => x.id === p.id)), w = await sb.from("studio_show_notes").update({ pictures: [...row.pictures, ...fresh], ...(a.use && !row.chosen && fresh[0] ? { chosen: fresh[0].id } : {}), updated_at: new Date().toISOString() }).eq("id", row.id).eq("updated_at", row.updated_at).select("id").maybeSingle();
      if (w.error) throw w.error; kept = !!w.data; if (!kept) await sleep(200 * (n + 1));
    }
    const outputs = made.map((m, k) => ({ index: k + 1, key: m.key, poster_key: m.key, kind: "image", tool: "instrument", endpoint, title: `${a.name} · setting ${m.i + 1}`, show_id: a.show_id, note_id: a.note_id }));
    const charge = Math.min(Number(job.credits_reserved) || 0, Math.ceil(((Number(job.credits_reserved) || 0) * made.length) / prompts.length));
    const end = h.complete ? { error: null, data: await h.complete(outputs, charge) } : await sb.rpc("studio_complete", { p_job: job.id, p_token: job.lease_token, p_outputs: outputs, p_credits_charged: charge }); if (end.error) return "completion_unconfirmed";
    log(`[anime] a place painted ${JSON.stringify({ job: job.id, show: a.show_id, how: a.how, made: made.length, kept })}`); return "done";
  } catch (e: any) {
    const code = e instanceof ShortsError || e instanceof RecastError ? e.code : "anime_place_failed", retry = e instanceof RecastError ? !!e.retry : e instanceof ShortsError ? !!e.retry : dropped(e);
    log(`[anime] place failed ${JSON.stringify({ job: job.id, code, error: String(e?.message ?? e).slice(0, 300) })}`); return h.fail(code, retry, e);
  }
}
