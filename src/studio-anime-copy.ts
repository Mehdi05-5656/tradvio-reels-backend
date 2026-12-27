// Copy an animation (owner, Dec 21 2026; docs/anime/COPY_ANIMATION_PLAN.md): a FEATURE, not a studio. A person drops in
// their favourite animation and copies it, keeping or changing its characters, its setting and its story. Same
// characters are drawn from the best frame of each, exactly, and kept in their cast (the one-off cast, which Shows can
// import from). A well-known character gets the same pop-up as SEKAI's named characters (proceed or change), then an
// exact copy: plain requests only, nothing disguised past an engine's filter (Dec 19); a refusal is told, not charged.
//
// This file: the clip's characters, read once by Gemini (who, how they look, the second of their clearest frame and
// where they stand in it), then a pick pass on stills from across the clip (each character's clearest frame and its box,
// drawn on the still: the video read's second and box missed, Dec 21 2026), each frame chosen by sharpness among the
// seconds around the pick and kept as a crop; the
// quote of a copied character (the cast job draws it, studio-cartoon.ts runCastJob `copy`); the casting words the writer
// gets for the person's choices.
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { command } from "./video-render.js";
import { probeSeconds } from "./studio-recast.js";
import { recordCost } from "./studio-costs.js";
import { creditValueFloor, creditsForCost, type PlanLike } from "./studio-pricing.js";
import { ShortsError, askModel, type ShortsDeps } from "./studio-shorts.js";
import { ANIME_REF_LIMITS, ANIME_REF_MODEL, lightCopy, readAnimeReference, wholeLightCopy, type AnimeRefDeps } from "./studio-anime-reference.js";
import { ensureOneoff } from "./studio-anime-oneoff.js";
import { contentBox } from "./studios-frame.js";
import { CARTOON_LIMITS, CAST_ENDPOINT, castMax, counted } from "./studio-cartoon.js";
import { POSE_USD, CUTOUT_USD } from "./studio-anime-pose.js";

type Env = Record<string, string | undefined>;
const OPENROUTER = "https://fal.run/openrouter/router/openai/v1/chat/completions";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const clip = (v: unknown, n: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const on = (v: unknown) => /^(1|true|yes|on|open)$/i.test(String(v ?? ""));

/** Copy an animation is offered: STUDIO_ANIME_COPY=open for everyone, =admin (or unset) for Studio admins only. */
export const animeCopyOpen = (env: Env = process.env) => on(env.STUDIO_ANIME_COPY);
export const COPY_LIMITS = { characters: 6, candidates: [-0.6, -0.3, 0, 0.3, 0.6], margin: 0.06 } as const;
/** A copied character: Nano Banana Pro's edit from the frame ($0.15), its lobby pose and cut-out as any SEKAI character. */
export const COPY_PICTURE_USD = 0.15;
export const COPY_CHARACTER_USD = COPY_PICTURE_USD + POSE_USD + CUTOUT_USD;
export const COPY_DRAW_ENDPOINT = "fal-ai/nano-banana-pro/edit";

export type CopyCharacter = { role: string; name: string; looks: string; known: string | null; at: number; box: [number, number, number, number]; crop_key: string; frame_key: string };
/** The picture inside a clip's black or blurred bars: where it is (fractions of the frame) and its width over its height. */
export type CopyPicture = { x: number; y: number; w: number; h: number; ratio: number };
export type AnimeCopyRead = { v: 1; asset_id: string; kind: "video" | "image"; seconds: number | null; /** the picture's own (see copyShape) */ shape: "16:9" | "9:16"; /** set only when the clip has bars */ picture: CopyPicture | null; story: string; world: string; style: string; characters: CopyCharacter[] };

/** The shape a film of this clip starts from: the PICTURE's, not the file's (Dec 25 2026: a wide film saved into a tall file
 *  with black bars was read as tall, so its copy was filmed tall; 3 of the 8 clips read as tall till then were wide ones).
 *  A picture about as wide as it is tall says nothing: the file decides. The person can still pick the other on the page. */
export const copyShape = (picture: CopyPicture | null, file: "16:9" | "9:16"): "16:9" | "9:16" => (!picture || (picture.ratio > 0.9 && picture.ratio < 1.1) ? file : picture.ratio > 1 ? "16:9" : "9:16");
/** Find the picture inside a clip's bars; null when it fills the frame. At most about 60 frames are looked at. A still is
 *  taken as it is: a character drawn on plain black looks the same as bars. So does one on black all through a clip, so what
 *  is left must be as wide or as tall as films are. */
export async function pictureOf(file: string, seconds: number | null, kind: "video" | "image"): Promise<CopyPicture | null> {
  if (kind === "image") return null;
  const b = await contentBox(file, { most: 0.8, stopMs: 30_000, fps: Math.min(2, Math.max(0.1, 60 / Math.max(1, Number(seconds) || 30))) }); if (!b || b.w / b.h < 0.5 || b.w / b.h > 2.8) return null;
  const r = (v: number) => Math.round(v * 1e4) / 1e4; return { x: r(b.x / b.W), y: r(b.y / b.H), w: r(b.w / b.W), h: r(b.h / b.H), ratio: r(b.w / b.h) };
}

const S = { type: "string" } as const, N = { type: "number" } as const;
export const COPY_SCHEMA = { type: "object", additionalProperties: false, required: ["characters"], properties: { characters: { type: "array", items: { type: "object", additionalProperties: false,
  required: ["role", "looks", "at", "box", "known"], properties: { role: S, looks: S, at: N, box: { type: "array", items: N }, known: S } } } } } as const;
export const COPY_READER = (kind: "video" | "image") => `${kind === "video" ? "Watch this animation clip." : "Look at this animation picture."} List EVERY distinct character who matters in it (at most ${COPY_LIMITS.characters}; not crowds). For each:
- role: who they are by role ("the white-haired swordsman").
- looks: an exact description an artist could redraw them from: face, eyes, hair (colour, length, style), body build, every piece of clothing with its colours, accessories, weapons, markings.
- at: ${kind === "video" ? "the second (one decimal) of the frame where this character is seen MOST CLEARLY: large, face visible and turned toward the camera, not blurred by motion, not hidden behind effects or other people" : "0"}.
- box: where they stand in that frame, as [x, y, width, height] fractions of the frame (0-1), the whole character with a little room around.
- known: if this is a well-known character from an existing anime, manga, game or film, their name and the work ("Naruto Uzumaki, Naruto"); or a well-known figure from folklore, myth or a holiday, by their name and where they come from ("Krampus, Alpine Christmas folklore"; "Santa Claus, Christmas folklore"); else "".`;

/** The character's name in the cast: a known one's own name; else its role, without "the". */
export const copyName = (role: string, known: string | null) => clip(known ? known.split(",")[0] : role.replace(/^(the|a|an)\s+/i, "").replace(/^./, (c) => c.toUpperCase()), 40) || "Character";
/** A box read back: four fractions inside the frame, else the whole frame. */
export function copyBox(v: unknown): [number, number, number, number] {
  const b = Array.isArray(v) ? v.slice(0, 4).map((x) => Math.min(1, Math.max(0, Number(x) || 0))) : [];
  if (b.length !== 4 || b[2] < 0.03 || b[3] < 0.03) return [0, 0, 1, 1];
  return [b[0], b[1], Math.min(b[2], 1 - b[0]), Math.min(b[3], 1 - b[1])];
}
/** The crop around a box, with room: [x, y, w, h] in pixels, even sizes. */
export function cropOf(box: [number, number, number, number], W: number, H: number, m: number = COPY_LIMITS.margin) {
  const x = Math.max(0, box[0] - m), y = Math.max(0, box[1] - m), w = Math.min(1 - x, box[2] + 2 * m), h = Math.min(1 - y, box[3] + 2 * m);
  const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);
  return [Math.floor(x * W), Math.floor(y * H), even(w * W), even(h * H)] as const;
}
/** The pick pass (owner's test, Dec 21 2026: the horned beast's card was a frame of flames, 10.9 s, where its face is
 *  covered; the video read's boxes were thirds of the frame). Still frames from across the clip, numbered, in one image
 *  call: each character's clearest frame and its box in that still. Images are boxed far better than a video's seconds. */
export const COPY_PICK_FRAMES = 16;
export const pickTimes = (seconds: number, ats: number[]) => { const r = (t: number) => Math.round(t * 10) / 10, end = Math.max(0.1, seconds - 0.1);
  return [...new Set([...Array.from({ length: COPY_PICK_FRAMES }, (_, i) => r(((i + 0.5) * seconds) / COPY_PICK_FRAMES)), ...ats.map((t) => r(Math.min(end, Math.max(0, t))))])].sort((a, b) => a - b); };
export const COPY_PICKER = (n: number, who: string) => `These are ${n} still frames from one animation clip, numbered 1 to ${n} in order. The characters in it:\n${who}\n\nFor EACH character, pick the frame where they are seen MOST CLEARLY: their face visible and not covered by fire, light, effects, motion lines or other people, as large as possible. Then give their box in THAT frame: [x, y, width, height] as fractions of the frame (0-1), around that character alone (head to as much of the body as shows), with a little room, never including another character's face. If a character is never seen clearly, pick their least-covered frame. Answer as JSON.`;
export const PICK_SCHEMA = { type: "object", additionalProperties: false, required: ["picks"], properties: { picks: { type: "array", items: { type: "object", additionalProperties: false,
  required: ["character", "frame", "box", "clear"], properties: { character: N, frame: N, box: { type: "array", items: N }, clear: { type: "boolean" } } } } } } as const;
/** The picks read back: for each character (by its place in the list), the still's second and its box; null where unread. */
export function picksFrom(raw: any, times: number[], count: number): Array<{ at: number; box: [number, number, number, number] } | null> {
  const out: Array<{ at: number; box: [number, number, number, number] } | null> = Array.from({ length: count }, () => null);
  for (const p of Array.isArray(raw?.picks) ? raw.picks : []) {
    const c = Math.round(Number(p?.character)) - 1, f = Math.round(Number(p?.frame)) - 1;
    if (c < 0 || c >= count || f < 0 || f >= times.length || out[c]) continue;
    const box = copyBox(p?.box); if (box[2] === 1 && box[3] === 1 && !(Array.isArray(p?.box) && Number(p.box[2]) >= 0.97)) continue;
    out[c] = { at: times[f], box };
  }
  return out;
}
/** The seconds tried for a character's frame: five around the reader's, inside the clip. */
export const candidateSeconds = (at: number, seconds: number | null) => [...new Set(COPY_LIMITS.candidates.map((d) => Math.round(Math.min(Math.max(0, (seconds ?? at + 1) - 0.08), Math.max(0, at + d)) * 100) / 100))];

type CopyDeps = AnimeRefDeps & { ffmpeg?: string; sharpness?: (file: string) => Promise<number>; dims?: (file: string) => Promise<[number, number]>; picture?: typeof pictureOf };
const FFMPEG = () => process.env.FFMPEG_PATH || "ffmpeg";
/** How sharp a picture is: the mean of its edges at 320 px wide (motion blur and haze read low). */
async function sharpnessOf(file: string): Promise<number> {
  const out = await command(FFMPEG(), ["-v", "info", "-nostdin", "-i", file, "-vf", "scale=320:-2,format=gray,edgedetect=low=0.1:high=0.3,signalstats,metadata=print:key=lavfi.signalstats.YAVG", "-f", "null", "-"]).catch(() => Buffer.from(""));
  const m = String(out).match(/YAVG=([\d.]+)/); return m ? Number(m[1]) : 0;
}
async function dimsOf(file: string): Promise<[number, number]> {
  const out = String(await command("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", file]).catch(() => Buffer.from(""))).trim();
  const [w, h] = out.split(",").map(Number); return [w || 1920, h || 1080];
}

/** The clip as copied: its reference read (story, world, look, shots; studio-anime-reference.ts, kept on the upload) and
 *  its characters with their frames (kept on the upload as probe.animecopy). Free to the person: planning is free. */
export async function readAnimeCopy(sb: SupabaseClient, d: CopyDeps, u: string, assetId: unknown): Promise<AnimeCopyRead> {
  const id = String(assetId ?? "");
  if (!UUID_RE.test(id)) throw new ShortsError("anime_reference", "That clip is not in your library.", 400);
  const ref = await readAnimeReference(sb, d, u, id);
  const a = await sb.from("studio_assets").select("id,kind,object_key,status,probe").eq("id", id).eq("user_id", u).maybeSingle();
  if (a.error) throw a.error;
  const row: any = a.data; if (!row) throw new ShortsError("anime_reference", "That clip is not in your library.", 400);
  const kind: "video" | "image" = row.kind === "video" ? "video" : "image";
  const kept = row.probe?.animecopy;
  const measure = d.picture ?? pictureOf;
  if (kept?.v === 1 && Array.isArray(kept.characters) && (kept.picked || kind === "image")) {
    // a read from before bars were looked for (its shape is the file's): measured now, once
    if (kept.picture === undefined) { try {
      const link = await sb.storage.from("studio-uploads").createSignedUrl(row.object_key, 900); if (link.error || !link.data?.signedUrl) throw link.error ?? new Error("no link");
      kept.picture = await measure(link.data.signedUrl, ref.seconds, kind); kept.shape = copyShape(kept.picture, kept.shape === "9:16" ? "9:16" : "16:9");
      await sb.from("studio_assets").update({ probe: { ...row.probe, animecopy: kept }, updated_at: new Date().toISOString() }).eq("id", id).eq("user_id", u);
    } catch (e) { delete kept.picture; (d.log ?? console.log)(`[anime] copy bars not looked for ${JSON.stringify({ asset: id, error: String((e as Error)?.message ?? e).slice(0, 120) })}`); } }
    return { v: 1, asset_id: id, kind, seconds: ref.seconds, shape: kept.shape === "9:16" ? "9:16" : "16:9", picture: kept.picture ?? null, story: ref.story, world: ref.world, style: ref.style, characters: kept.characters };
  }
  const env = d.env ?? process.env, key = String(env.FAL_KEY ?? "").trim(), log = d.log ?? ((l: string) => console.log(l));
  if (!key) throw new ShortsError("anime_not_set_up", "Reading a clip is not set up yet.", 503);
  const dir = await mkdtemp(join(tmpdir(), "c8-animecopy-"));
  try {
    // the file, once: a picture as it is; a clip's small copy for the reader (frames are cut from the original by link)
    let src = "", part: any;
    if (kind === "image") { const dl = await sb.storage.from("studio-uploads").download(row.object_key); if (dl.error || !dl.data) throw new ShortsError("anime_reference", "That picture could not be read. Try another file.", 422);
      src = join(dir, "picture.jpg"); const bytes = Buffer.from(await dl.data.arrayBuffer()); await (await import("node:fs/promises")).writeFile(src, bytes);
      part = { type: "image_url", image_url: { url: `data:image/jpeg;base64,${bytes.toString("base64")}` } }; }
    let small = "";
    if (kind === "video") { const link = await sb.storage.from("studio-uploads").createSignedUrl(row.object_key, 1800); src = link.data?.signedUrl ?? ""; if (link.error || !src) throw new ShortsError("anime_reference", "That clip could not be read. Try another file.", 422);
      small = join(dir, "small.mp4"); await wholeLightCopy(d.light ?? lightCopy, src, small, Number(ref.seconds) || (await (d.probe ?? probeSeconds)(src).catch(() => 0)) || 60, log, id);
      const size = await stat(small).then((x) => x.size).catch(() => 0);
      if (!size || size > ANIME_REF_LIMITS.inline_bytes) throw new ShortsError("anime_reference", "That clip could not be read. Try a shorter part of it.", 422);
      part = { type: "video_url", video_url: { url: `data:video/mp4;base64,${(await readFile(small)).toString("base64")}` } }; }
    // the characters (thinking first: room for it, Dec 21 2026 learner fault)
    const body = { model: ANIME_REF_MODEL, max_tokens: 12000, temperature: 0, messages: [{ role: "user", content: [{ type: "text", text: COPY_READER(kind) }, part] }], response_format: { type: "json_schema", json_schema: { name: "characters", strict: true, schema: COPY_SCHEMA } } };
    let raw: any = null;
    for (let attempt = 1; attempt <= 2 && !raw; attempt++) {
      try { const r = await (d.fetch ?? fetch)(OPENROUTER, { method: "POST", redirect: "error", signal: AbortSignal.timeout(180_000), headers: { authorization: `Key ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) });
        const j: any = await r.json().catch(() => null);
        if (j?.usage) recordCost({ user_id: u, tool: "anime", provider: "fal", product: `openrouter/${ANIME_REF_MODEL}`, source: "anime_copy_characters", units: { input_tokens: Number(j.usage.prompt_tokens) || 0, output_tokens: Number(j.usage.completion_tokens) || 0, calls: 1 }, usd: Number(j.usage.cost) || 0.02, basis: j.usage.cost ? "metered" : "list" });
        try { raw = JSON.parse(String(j?.choices?.[0]?.message?.content ?? "")); } catch { raw = null; }
        if (!Array.isArray(raw?.characters)) { raw = null; log(`[anime] copy characters not read ${JSON.stringify({ asset: id, attempt, status: r.status, finish: j?.choices?.[0]?.finish_reason })}`); } }
      catch (e) { log(`[anime] copy characters not read ${JSON.stringify({ asset: id, attempt, error: String((e as Error)?.message ?? e).slice(0, 120) })}`); }
    }
    if (!raw) throw new ShortsError("anime_reference", "Its characters could not be read right now. Try again in a minute; nothing was charged.", 502, true);
    const ff = d.ffmpeg ?? FFMPEG(), sharp = d.sharpness ?? sharpnessOf, dims = d.dims ?? dimsOf;
    // the pick pass: each character's clearest still and its box (a clip only; a failed pass keeps the video read's)
    const listed = (raw.characters as any[]).slice(0, COPY_LIMITS.characters);
    let picks: ReturnType<typeof picksFrom> = listed.map(() => null);
    if (kind === "video" && small && listed.length) {
      try {
        const secs = Number(ref.seconds) || (await (d.probe ?? probeSeconds)(small).catch(() => 0)) || 0;
        const times = secs > 0 ? pickTimes(secs, listed.map((c) => Number(c?.at) || 0)) : [];
        const stills: Array<{ t: number; f: string }> = [];
        for (const [k, t] of times.entries()) { const f = join(dir, `pick-${k}.jpg`); await command(ff, ["-v", "error", "-nostdin", "-y", "-ss", String(t), "-i", small, "-frames:v", "1", "-q:v", "4", f]).catch(() => undefined); if (await stat(f).then((x) => x.size > 0).catch(() => false)) stills.push({ t, f }); }
        if (stills.length >= 2) {
          const who = listed.map((c, i) => `${i + 1}. ${clip(c?.role, 80)}: ${clip(c?.looks, 300)}`).join("\n");
          const content: any[] = [{ type: "text", text: COPY_PICKER(stills.length, who) }];
          for (const [k, s1] of stills.entries()) content.push({ type: "text", text: `Frame ${k + 1}` }, { type: "image_url", image_url: { url: `data:image/jpeg;base64,${(await readFile(s1.f)).toString("base64")}` } });
          const r = await (d.fetch ?? fetch)(OPENROUTER, { method: "POST", redirect: "error", signal: AbortSignal.timeout(120_000), headers: { authorization: `Key ${key}`, "content-type": "application/json" },
            body: JSON.stringify({ model: ANIME_REF_MODEL, max_tokens: 8000, temperature: 0, messages: [{ role: "user", content }], response_format: { type: "json_schema", json_schema: { name: "picks", strict: true, schema: PICK_SCHEMA } } }) });
          const j: any = await r.json().catch(() => null);
          if (j?.usage) recordCost({ user_id: u, tool: "anime", provider: "fal", product: `openrouter/${ANIME_REF_MODEL}`, source: "anime_copy_pick", units: { input_tokens: Number(j.usage.prompt_tokens) || 0, output_tokens: Number(j.usage.completion_tokens) || 0, calls: 1 }, usd: Number(j.usage.cost) || 0.05, basis: j.usage.cost ? "metered" : "list" });
          let parsed: any = null; try { parsed = JSON.parse(String(j?.choices?.[0]?.message?.content ?? "")); } catch { parsed = null; }
          picks = picksFrom(parsed, stills.map((x) => x.t), listed.length);
        }
      } catch (e) { log(`[anime] copy pick not made ${JSON.stringify({ asset: id, error: String((e as Error)?.message ?? e).slice(0, 120) })}`); }
    }
    // each character's frame: the sharpest crop around the picked second (else five around the reader's); kept in studio-outputs
    const characters: CopyCharacter[] = []; let file: "16:9" | "9:16" = "16:9";
    // the picture inside black or blurred bars. Not found out: as if there were none, and looked for again when the clip is
    // next opened
    let picture: CopyPicture | null | undefined;
    try { picture = await measure(kind === "video" ? small : src, ref.seconds, kind); } catch (e) { log(`[anime] copy bars not looked for ${JSON.stringify({ asset: id, error: String((e as Error)?.message ?? e).slice(0, 120) })}`); }
    for (const [i, c] of listed.entries()) {
      const role = clip(c?.role, 80), looks = clip(c?.looks, 900); if (!role || !looks) continue;
      const pick = picks[i], known = clip(c?.known, 120) || null, box = pick?.box ?? copyBox(c?.box), at = pick?.at ?? Math.max(0, Number(c?.at) || 0);
      let best: { frame: string; crop: string; score: number; at: number } | null = null;
      // a picked still: its own second and the two frames beside it (further away the shot may have cut)
      const tries = kind !== "video" ? [0] : pick ? [...new Set([at - 0.08, at, at + 0.08].map((t) => Math.round(Math.max(0, t) * 100) / 100))] : candidateSeconds(at, ref.seconds);
      for (const [k, t] of tries.entries()) {
        const frame = join(dir, `c${i}-${k}-frame.jpg`), crop = join(dir, `c${i}-${k}.jpg`);
        if (kind === "video") await command(ff, ["-v", "error", "-nostdin", "-y", "-ss", String(t), "-i", src, "-frames:v", "1", "-q:v", "2", frame]).catch(() => undefined);
        else await command(ff, ["-v", "error", "-nostdin", "-y", "-i", src, "-frames:v", "1", "-q:v", "2", frame]).catch(() => undefined);
        if (!(await stat(frame).then((x) => x.size > 0).catch(() => false))) continue;
        const [W, H] = await dims(frame); file = W >= H ? "16:9" : "9:16";
        const [x, y, w, h] = cropOf(box, W, H);
        await command(ff, ["-v", "error", "-nostdin", "-y", "-i", frame, "-vf", `crop=${w}:${h}:${x}:${y}`, "-q:v", "2", crop]).catch(() => undefined);
        if (!(await stat(crop).then((x) => x.size > 0).catch(() => false))) continue;
        const score = await sharp(crop); if (!best || score > best.score) best = { frame, crop, score, at: t };
      }
      if (!best) continue;
      const base = `${u}/copy/${id}/c${i + 1}`, put = async (k: string, f: string) => { const up = await sb.storage.from("studio-outputs").upload(k, await readFile(f), { contentType: "image/jpeg", upsert: true }); if (up.error) throw up.error; return k; };
      characters.push({ role, name: copyName(role, known), looks, known, at: best.at, box, crop_key: await put(`${base}.jpg`, best.crop), frame_key: await put(`${base}-frame.jpg`, best.frame) });
    }
    if (!characters.length) throw new ShortsError("anime_copy_none", "No characters could be found in it. Try a clip where they are seen clearly.", 422);
    const shape = copyShape(picture ?? null, file);
    await sb.from("studio_assets").update({ probe: { ...(row.probe ?? {}), animecopy: { v: 1, picked: kind === "video", shape, ...(picture !== undefined ? { picture } : {}), characters, at: new Date().toISOString() } }, updated_at: new Date().toISOString() }).eq("id", id).eq("user_id", u);
    log(`[anime] copy read ${JSON.stringify({ asset: id, kind, seconds: ref.seconds, shape, ...(picture ? { bars: picture } : {}), characters: characters.map((c) => `${c.role}${c.known ? ` (${c.known})` : ""} @${c.at}s`), picked: picks.filter(Boolean).length })}`);
    return { v: 1, asset_id: id, kind, seconds: ref.seconds, shape, picture: picture ?? null, story: ref.story, world: ref.world, style: ref.style, characters };
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}

/** The read, for the page: each character's crop as a signed link (an hour). */
export async function copyForPage(sb: SupabaseClient, r: AnimeCopyRead) {
  const characters = await Promise.all(r.characters.map(async (c, i) => { const s = await sb.storage.from("studio-outputs").createSignedUrl(c.crop_key, 3600); return { index: i, role: c.role, name: c.name, looks: c.looks, known: c.known, crop_url: s.data?.signedUrl ?? null }; }));
  return { asset_id: r.asset_id, kind: r.kind, seconds: r.seconds, shape: r.shape, picture: r.picture, story: r.story, world: r.world, style: r.style, characters };
}

/** How the clip is drawn, for a character sheet: its line, colour and shading without its places and camera, which came
 *  out as scenery behind the character (Dec 24 2026: faceted walls behind 9 of 15 sheets asked for on plain grey). */
export function drawnStyle(style: unknown): string {
  return String(style ?? "").replace(/\b(composited|blended|layered|set|combined)\s+(over|with|on|onto|against)\b[^,.;]*\b(backgrounds?|environments?|camera moves?)\b[^,.;]*,?\s*/gi, "").split(/(?<=[.!?])\s+/)
    .filter((x) => x && !/\b(backgrounds?|environments?|scenery|arena|camera|lens(es)?|crowds?|foreground)\b/i.test(x)).join(" ").replace(/\s+([,.;])/g, "$1").trim();
}

/** The clip's own frames a new character is drawn beside: its role's first, then another one's (Dec 24 2026, anime-rnd/
 *  mix1225: from the look's words alone, four clips gave the same house style; shown two frames, each came out in its
 *  clip's own line, faces and shading). */
export const styleFrames = (chars: Array<{ frame_key?: string }>, index: number) => [...new Set([chars[index], ...chars.filter((_, i) => i !== index)].map((x) => x?.frame_key).filter((x): x is string => typeof x === "string" && !!x))].slice(0, 2);
/** The request for a new character in the clip's own drawing. `who`: what they are, in full. */
export const styledDrawPrompt = (n: number, who: string) => { const one = n === 1; return [
  `The ${one ? "image is a frame" : `${n} images are frames`} of one animated film. Draw ONE NEW CHARACTER who joins that film: put beside its people, nobody could tell a different artist drew them.`,
  `MATCH THE DRAWING IN THE ${one ? "FRAME" : "FRAMES"} EXACTLY: the same line (thickness, taper, line colour, how few or how many inner lines), the same number of flat shadow tones and how hard their edges are, the same strength of colour, and above all the same way of building a person: how simply or how fully the face, eyes, nose, mouth, hair, muscles and hands are drawn, and the head-to-body proportions. If its faces are plain, this face is just as plain. Never more detailed, more polished or more shaded than the ${one ? "frame" : "frames"}.`,
  `Take only the drawing from ${one ? "it" : "them"}: not the people, their faces, hair, clothes or the colours they wear, not the place, not its writing.`,
  `THE CHARACTER: ${who}`,
  "A model sheet: this one character alone, full body from head to feet, front view, standing in a natural pose that fits them, clean and undamaged, in even neutral daylight (no coloured light, no rim light, no glow, no sparks, no dirt), on a plain flat light grey background with no shadow. No other people, no scenery, no text or lettering anywhere (none on their clothes either), no logos.",
].join("\n"); };

/** The quote of one copied character (`{ copy: { asset_id, index }, fan_ok }`): drawn into the person's one-off cast
 *  (so it is theirs in One-off, and Shows can import it). A well-known one asks first (409 fan_notice, the page's
 *  pop-up), then is drawn as an exact copy with its name kept for the writer (never sent to an engine). */
export async function quoteCopyCharacter(sb: SupabaseClient, u: string, raw: any, plans: PlanLike[], o: { env?: Env }) {
  const id = String(raw?.copy?.asset_id ?? ""), index = Number(raw?.copy?.index);
  if (!UUID_RE.test(id) || !Number.isInteger(index) || index < 0) throw new ShortsError("anime_copy_unknown", "That character could not be found. Read the clip again.", 400);
  const a = await sb.from("studio_assets").select("id,probe").eq("id", id).eq("user_id", u).maybeSingle();
  if (a.error) throw a.error;
  const c: CopyCharacter | undefined = (a.data as any)?.probe?.animecopy?.characters?.[index];
  if (!c) throw new ShortsError("anime_copy_unknown", "That character could not be found. Read the clip again.", 400);
  const show = await ensureOneoff(sb, u), frames = styleFrames((a.data as any).probe.animecopy.characters, index);
  // a new character for this film (UTSUSHI New characters, Dec 21 2026: "draw each one"): an original design for the
  // clip's role, drawn in the clip's look, kept for this film only (copied.fresh: never counted as the clip's own copy,
  // never toward the cast limit)
  const fresh = raw?.copy?.fresh;
  if (fresh && typeof fresh === "object") {
    // (their own words go to the artist too, so they are read here as well, not only when the design was asked for)
    const bad = clip(fresh.asked, ASK_MAX) ? (await import("./studio-anime.js")).screenAnimeText(clip(fresh.asked, ASK_MAX)) : null; if (bad) throw new ShortsError("anime_refused", bad, 422);
    const q: any = await (await import("./studio-anime-show.js")).quoteAnimeCast(sb, u, { studio: "anime", show_id: show.id, name: fresh.name, describe: fresh.describe, fan_ok: raw?.fan_ok }, plans, { admin: false, env: o.env, filmOnly: true, known: clip(fresh.known, 60) || null });
    const style = clip(drawnStyle((a.data as any)?.probe?.animeref?.style), 300);
    q.options.cartoon_cast = { ...q.options.cartoon_cast, copy: { asset_id: id, index, role: c.role, fresh: true }, ...(clip(fresh.asked, ASK_MAX) ? { asked: clip(fresh.asked, ASK_MAX) } : {}), ...(frames.length ? { style_frames: frames } : {}), ...(!q.options.cartoon_cast.style_sheet && style ? { style_sheet: `Character sheet drawn exactly in this look: ${style}` } : {}) };
    q.summary = `${q.options.cartoon_cast.name}, a new character for your copy · about a minute · not charged if it cannot be drawn`;
    return q;
  }
  if (counted(show.cast).length >= castMax(show)) throw new ShortsError("cast_full", `You have ${castMax(show)} characters in your one-off films. Take one out to add another.`, 400);
  // a look-alike (owner, Dec 21 2026: "a fallback option of a similarly inspired character if it fails, close to the
  // user's reference, that will work"): when both engines refuse the copy, the page writes an original character with
  // its energy (the inspired version SEKAI offers) and it is drawn as an ordinary character, in the clip's drawing style,
  // standing in for the clip's one (copied.alike: the film casts it in that role)
  const alike = raw?.copy?.alike;
  if (alike && typeof alike === "object") {
    const q: any = await (await import("./studio-anime-show.js")).quoteAnimeCast(sb, u, { studio: "anime", show_id: show.id, name: alike.name, describe: alike.describe }, plans, { admin: false, env: o.env });
    const style = clip(drawnStyle((a.data as any)?.probe?.animeref?.style), 300);
    q.options.cartoon_cast = { ...q.options.cartoon_cast, copy: { asset_id: id, index, role: c.role, alike: true }, ...(frames.length ? { style_frames: frames } : {}), ...(!q.options.cartoon_cast.style_sheet && style ? { style_sheet: `Character sheet drawn exactly in this look: ${style}` } : {}) };
    q.summary = `${q.options.cartoon_cast.name}, a look-alike for ${c.name} · about a minute · not charged if it cannot be drawn`;
    return q;
  }
  if (c.known && raw?.fan_ok !== true) throw new ShortsError("fan_notice", c.known, 409);
  const usd = COPY_CHARACTER_USD, floor = creditValueFloor(plans), credits = creditsForCost(usd, floor);
  const name = show.cast.some((m) => m.name.toLowerCase() === c.name.toLowerCase()) ? `${c.name} ${show.cast.filter((m) => m.name.toLowerCase().startsWith(c.name.toLowerCase())).length + 1}`.slice(0, 40) : c.name;
  return { tool: "instrument" as const, credits,
    options: { endpoint: CAST_ENDPOINT, cartoon_cast: { studio: "anime", show_id: show.id, look: "anime", name, describe: c.looks, copy: { asset_id: id, index, crop_key: c.crop_key, frame_key: c.frame_key, role: c.role }, pose_n: show.cast.length, ...(c.known ? { fan: c.known } : {}), ref: randomUUID() },
      look_title: `${name} · copied`, usd, cost_usd: usd, priced_by: "table" as const, units: 1, output: "image" as const, params: {}, inputs: {} },
    summary: `${name}, copied from your clip · about a minute · not charged if it cannot be drawn`, floor };
}

/** The exact-copy request for a copied character (the cast job sends it with the crop and its whole frame). */
export const copyDrawPrompt = (looks: string) => [
  "Draw THIS EXACT CHARACTER (the person in the first image; the second image is the whole frame they come from) as a clean character sheet: one full-body figure, front view, standing in a natural pose, on a plain light grey background.",
  "Keep everything about them exactly as drawn: the same face, eyes, hair colour and style, body build, every piece of clothing and its colours, accessories and markings, and the same drawing style (line, colouring, shading).",
  `What they look like: ${clip(looks, 900)}`,
  "Nothing else in the picture: no other people, no background scene, no text, no labels, no logos.",
].join("\n");

/** What the writer is told about who plays whom, from the person's choices. `roles`: the clip's roles in order, each
 *  with who plays it: a member of the cast (their name), or null for a new original. */
export type CopyChoice = { characters: "same" | "mix" | "mine" | "new"; setting: "same" | "new"; setting_text?: string; story: "same" | "new" };
export function copyCasting(roles: Array<{ role: string; name: string | null; copied: boolean; fresh?: boolean; /** a famous one, drawn for this film */ famous?: boolean }>): string {
  return roles.map((r) => r.name ? `${r.role} is played by ${r.name}${r.copied ? " (the clip's own character, copied: keep their look exactly as in the cast)" : r.famous ? " (a FAMOUS character who takes this part AS THEMSELF: their own look, manner and moves, in the clip's story)" : r.fresh ? " (an ORIGINAL character drawn for this film: keep their look exactly as in the cast)" : ""}` : `${r.role} is played by a NEW ORIGINAL character of your own design`).join("; ") + ".";
}

/** Text kept under `max` characters, cut at the last sentence or clause end, never inside a word. */
export const whole = (t: string, max: number) => { if (t.length <= max) return t; const c = t.slice(0, max), at = Math.max(c.lastIndexOf(". "), c.lastIndexOf("; "), c.lastIndexOf(", ")); return (at > max * 0.5 ? c.slice(0, at + 1) : c.slice(0, c.lastIndexOf(" "))).replace(/[,;]$/, ".").trim(); };
/** What a person may say about each new character. */
export const ASK_MAX = 300;
/** (owner, Dec 24 2026: "for NEW user should be able to describe the character that they want": a famous one by name, or
 *  a brand-new one, one for each of the clip's characters) */
const ASKED_RULES = [
  "You read who a person wants in a new short anime film made after their clip, and write each one down for the artist who draws them. The clip has ROLES; for each one, the person's own words come after THEY WANT. Their words decide everything: who it is, what kind of being, age, build and clothes, even when that is nothing like the role.",
  "For each, say in `kind` what they asked for: \"famous\": they name, or plainly mean, an existing character from a show, film, game, comic, book or brand, as itself or changed (\"X but as a chef\"). \"real\": a real person, living or dead (an actor, singer, athlete, streamer, politician). \"own\": anything else (a character of their own, a type such as a knight or Santa Claus, somebody they know).",
  "\"famous\": it stays THAT character; never design another one in its place. `known` is its usual full name with its work in brackets (\"Naruto Uzumaki (Naruto)\"), `name` its short usual name (\"Naruto\"), `describe` how it really looks in its own work, with the change the person asked for, if any (older, another outfit).",
  "\"own\": `known` is empty. `describe` keeps EVERY detail the person gave, word for word in substance, and fills in only what they left open, so it suits the role, the film's place and story when given, and the others. When their words say almost nothing, design freely around them, clearly different from the clip's own character. `name`: the name they gave, or a new one- or two-word one.",
  "\"real\": `known` is the person's name; leave `describe` empty.",
  "`describe` is 30 to 45 words, under 280 characters: what they are, build, face, hair or fur, colours, clothes, one signature item; only who they are, how they look and what they wear and carry on any day: never the place, the weather, what happens in the film or something the clip's own character was holding, and never \"my\" or \"I\".",
  "Answer only JSON, one entry per role asked for, with its number in `index`.",
].join("\n");
const ASKED_SCHEMA = { type: "object", additionalProperties: false, required: ["characters"], properties: { characters: { type: "array", items: { type: "object", additionalProperties: false, required: ["index", "kind", "known", "name", "describe"], properties: { index: { type: "integer" }, kind: { type: "string", enum: ["famous", "own", "real"] }, known: { type: "string" }, name: { type: "string" }, describe: { type: "string" } } } } } };
/** How a famous New character was really DRAWN, when the person asked for a change ("Gojo but as a sushi chef"): their
 *  usual look and the ask, put side by side, gave the film's writer the blue jacket and the drawing the chef's whites
 *  (Dec 24 2026). The finished drawing is read instead. Null when it cannot be read: the words then stand as before. */
export async function drawnLook(d: ShortsDeps & { user?: string | null; small?: (b: Buffer) => Promise<Buffer> }, picture: Buffer): Promise<string | null> {
  const jpg = await (d.small ?? (await import("./studio-shorts-own.js")).smallJpeg)(picture);
  const out = await askModel(d, { model: "claude-sonnet-5-5", max_tokens: 1500, output_config: { format: { type: "json_schema", schema: { type: "object", additionalProperties: false, required: ["looks"], properties: { looks: { type: "string" } } } } },
    system: "You describe the drawn anime character in the picture for another artist who must draw them the same. `looks`: 30 to 50 words, under 320 characters, in plain words: what kind of being, build, hair or fur with its colour, eyes, every piece of clothing with its colour, and what they wear on the head or carry. Only what the picture shows: no name, no show, no background, no pose, no mood.",
    messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: jpg.toString("base64") } }] }] }, "anime_copy_drawn", d.user ?? null);
  const t = whole(String(out?.looks ?? "").replace(/\s+/g, " ").trim(), 400); return t.length >= 30 ? t : null;
}
/** One look out of two: a famous character's usual look with the outfit the person asked for in place of the usual one.
 *  Given both, the artist picked one ("Gojo but as a sushi chef" on live, Dec 24 2026: a chef's coat, an apron, then his
 *  plain jacket). Who they are is never rewritten (a first try wrote SpongeBob orange and Naruto freckled): only the
 *  sentences about clothes are left out, word for word, and the new outfit is added. Null when the clothes stay as they
 *  are ("Naruto as an old man") or it cannot be written: the usual look and the person's words are given, as before. */
export async function changedLook(d: ShortsDeps & { user?: string | null }, usual: string, wish: string): Promise<string | null> {
  const parts = usual.split(/(?<=[.!?])\s+/).map((x) => x.trim()).filter(Boolean); if (parts.length < 2) return null;
  const out = await askModel(d, { model: "claude-sonnet-5-5", max_tokens: 1500, output_config: { format: { type: "json_schema", schema: { type: "object", additionalProperties: false, required: ["new_outfit", "clothes", "outfit"], properties: { new_outfit: { type: "boolean" }, clothes: { type: "array", items: { type: "integer" } }, outfit: { type: "string" } } } } },
    system: "A person wants a character drawn with a change. You only deal with CLOTHES. `new_outfit`: true when what they asked for means other clothes than the usual ones (a job, a costume, armour, a named garment that replaces the usual ones); false when the clothes can stay (another age, colour, mood, something held, or an addition worn with the usual clothes). `clothes`: the numbers of the sentences that are ONLY about clothes and shoes; never one that also tells the body, face, hair or something worn on the face or head. `outfit`: when true, the whole new outfit from top to shoes in named garments and colours, 12 to 30 words, plain at a glance (a sushi chef: white chef's coat, dark apron, white trousers, black clogs); keep any garment or colour the person named. Only garments and what is carried: nothing about the wearer. When false: \"\".",
    messages: [{ role: "user", content: `THE USUAL LOOK, BY SENTENCE:\n${parts.map((x, i) => `${i + 1}. ${x}`).join("\n")}\nWHAT THE PERSON ASKED FOR: ${clip(wish, ASK_MAX)}` }] }, "anime_copy_changed", d.user ?? null);
  const drop = new Set((Array.isArray(out?.clothes) ? out.clothes : []).map(Number)), kept = parts.filter((_, i) => !drop.has(i + 1)), outfit = whole(String(out?.outfit ?? "").replace(/\s+/g, " ").trim(), 260);
  if (out?.new_outfit !== true || outfit.length < 12 || !kept.length || kept.length === parts.length) return null;
  return `${kept.join(" ")} Wears: ${outfit.replace(/[.\s]+$/, "")}.`;
}
/** Whether the person asked for more than the famous character as they are ("Shrek" does not, "Shrek in a suit" does). */
export const asksChange = (asked: string, known: string) => { const own = new Set(known.toLowerCase().split(/[^\p{L}\p{N}]+/u)); return asked.toLowerCase().split(/[^\p{L}\p{N}]+/u).some((w) => w.length > 1 && !own.has(w) && !/^(from|the|of|in|and|anime|movie|film|show|game|please)$/.test(w)); };
const plainName = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
export type DesignedCharacter = { index: number; name: string; describe: string; /** whose character it is, when the person asked for a famous one */ known?: string };
/** UTSUSHI's New characters, designed (owner, Dec 21 2026: "draw each one"): an ORIGINAL character for each of the
 *  clip's roles asked for, the same kind of being with the same bond as the clip's (an old woman's role stays an
 *  elder; a giant tiger's a giant creature), a clearly different design, fit for the person's place and story. One
 *  call for all of them, so they belong together. `asks`: the person's own words for each (required for every one of the
 *  roles in `indexes` that has any); who cannot be made comes back in `refused`, with why, for its own box on the page.
 *  Without asks they are ideas (the page's "Surprise me"). Then each is drawn as a film-only character (quoteCopyCharacter fresh). */
export async function designCopyCharacters(sb: SupabaseClient, d: ShortsDeps & { user?: string | null }, u: string, raw: any): Promise<{ characters: DesignedCharacter[]; refused?: Array<{ index: number; why: string }> }> {
  const id = String(raw?.asset_id ?? "");
  if (!UUID_RE.test(id)) throw new ShortsError("anime_copy_unknown", "That clip could not be found. Read it again.", 400);
  const a = await sb.from("studio_assets").select("id,probe").eq("id", id).eq("user_id", u).maybeSingle();
  if (a.error) throw a.error;
  const kept: CopyCharacter[] = (a.data as any)?.probe?.animecopy?.characters ?? [], ref: any = (a.data as any)?.probe?.animeref ?? null;
  const want = (Array.isArray(raw?.indexes) ? raw.indexes : []).map(Number).filter((i: number) => Number.isInteger(i) && i >= 0 && i < kept.length);
  const idx = [...new Set<number>(want)].slice(0, 6);
  if (!idx.length) throw new ShortsError("anime_copy_unknown", "Pick which characters should be new.", 400);
  const asks = new Map<number, string>(); for (const x of Array.isArray(raw?.asks) ? raw.asks : []) { const t = clip(x?.text, ASK_MAX); if (idx.includes(Number(x?.index)) && t) asks.set(Number(x.index), t); }
  const asked = asks.size > 0;
  if (asked) { const missing = idx.filter((i) => (asks.get(i) ?? "").length < 3); if (missing.length) throw new ShortsError("anime_copy_describe", `Describe who plays ${missing.map((i) => kept[i].name).join(", ")} first.`, 400); }
  const { screenAnimeText } = await import("./studio-anime.js"), refused: Array<{ index: number; why: string }> = [];
  for (const [i, t] of asks) { const why = screenAnimeText(t); if (why) refused.push({ index: i, why }); }
  if (refused.length) return { characters: [], refused };
  const roleOf = (i: number) => { const k = kept[i], r = ref?.roles?.find((x: any) => String(x.role).toLowerCase() === String(k.role).toLowerCase());
    return `${i}. ${k.role}${r?.does ? `: ${r.does}` : ""}. The clip's own look, ${asked ? "for you only" : "NOT to copy"}: ${clip(k.looks, 300)}${r?.avoid ? ` (${r.avoid})` : ""}${asks.has(i) ? `\n   THEY WANT: ${asks.get(i)}` : ""}`; };
  const place = clip(raw?.setting_text, 300), story = clip(raw?.note, 400);
  const { knownCharacter } = await import("./studio-anime-fan.js");
  const [out, ...named] = await Promise.all([askModel(d, { model: "claude-sonnet-5-5", max_tokens: asked ? 5000 : 4000, ...(asked ? { output_config: { format: { type: "json_schema", schema: ASKED_SCHEMA } } } : {}),
    system: asked ? ASKED_RULES : [
      "You design ORIGINAL anime characters for a new short film inspired by a person's clip.",
      "Each new character plays one of the clip's ROLES: keep the same kind of being, the same age group and build of presence, and the same bond with the others (an elderly host stays an elder, a giant animal stays a giant creature, a child stays a child, a rival stays a rival). Change everything else: a clearly DIFFERENT design from the clip's own (other colours, hair, clothes, markings), so nobody mistakes them for the clip's. An animal or creature becomes ANOTHER species, or an invented creature, of the same size and nature (a giant tiger might become a giant wolf, bear or moss-covered forest spirit, never another tiger).",
      "They belong together in ONE film and fit its place and story when given. Never a famous or existing character, never a real person.",
      `Answer only JSON: {\"characters\": [{\"index\": <the role's number>, \"name\": \"<a new one- or two-word name>\", \"describe\": \"<30 to 45 words, under 280 characters: the full look for a character sheet: what they are, build, face, hair or fur, colours, clothes, one signature item>\"}]} with one entry per role asked for.`,
    ].join("\n"),
    messages: [{ role: "user", content: [`The clip's story: ${clip(ref?.story, 400) || "see the roles"}`, `Its world: ${clip(ref?.world, 300)}`, place ? `THE NEW FILM'S PLACE: ${place}` : "", story ? `THE NEW FILM'S STORY: ${story}` : "", `The roles to design:\n${idx.map(roleOf).join("\n")}`].filter(Boolean).join("\n") }] }, "anime_copy_design", d.user ?? u, { attempt_ms: 45_000 }),
    // (each one's words, read a second time by the check SEKAI's characters get: a famous one missed here is still asked about)
    ...(asked ? idx.map((i) => knownCharacter(asks.get(i)!, d)) : [])]);
  const got = Array.isArray(out?.characters) ? out.characters : [];
  const characters = idx.map((i) => { const g = got.find((x: any) => Number(x?.index) === i) ?? got[idx.indexOf(i)];
    const name = String(g?.name ?? "").replace(/\s+/g, " ").trim().slice(0, 24), wrote = whole(String(g?.describe ?? "").replace(/\s+/g, " ").trim(), 300);
    const kind = asked ? String(g?.kind ?? "own") : "own", known = clip(g?.known, 60);
    if (kind === "real") { refused.push({ index: i, why: `${known || "That"} is a real person. Name a character from a show, film or game, or describe someone made up.` }); return { index: i, name, describe: wrote }; }
    const who = !asked ? "" : kind === "famous" && known ? known : named[idx.indexOf(i)] ?? "";
    // (a famous one written up as an invention, "Gojo but as a sushi chef" with copper hair, Dec 24 2026: that look is
    //  nobody's, so the person's own words stand, and who they are is looked up before the drawing)
    const describe = who && kind !== "famous" ? whole(`${who}, as asked for: ${asks.get(i)}`, 300) : wrote;
    // (a famous one goes by its own name, whatever else was written)
    const called = who && !plainName(who).includes(plainName(name)) ? whole(who.replace(/\s*[(,].*$/, ""), 24) : name;
    return called.length >= 2 && describe.length >= (who ? 12 : 30) ? { index: i, name: called, describe, ...(who ? { known: who } : {}) } : null; });
  if (characters.some((x) => !x)) throw new ShortsError("anime_copy_design_failed", "The new characters could not be designed just now. Try again.", 502, true);
  return { characters: (characters as DesignedCharacter[]).filter((x) => !refused.some((r) => r.index === x.index)), ...(refused.length ? { refused } : {}) };
}
/** The person's choices, read back from the request (anything unknown is "same"). */
export function copyChoiceOf(v: any): CopyChoice | null {
  if (!v || typeof v !== "object") return null;
  const pick = <T extends string>(x: unknown, ok: readonly T[], d: T): T => (ok as readonly string[]).includes(String(x)) ? (x as T) : d;
  const setting = pick(v.setting, ["same", "new"] as const, "same");
  return { characters: pick(v.characters, ["same", "mix", "mine", "new"] as const, "same"), setting, ...(setting === "new" ? { setting_text: clip(v.setting_text, 300) } : {}), story: pick(v.story, ["same", "new"] as const, "same") };
}

/** A copied character's label, kept to its copied look: a label that names a colour the copy's look does not have
 *  ("the yellow-and-blue goggled flyer" for a white-and-teal copy) becomes the copy's own role. */
const COLOURS = ["red", "blue", "yellow", "green", "white", "black", "teal", "orange", "purple", "pink", "grey", "gray", "gold", "golden", "silver", "brown", "navy", "cyan", "violet", "crimson", "scarlet"];
export function copyLabel(label: string, looks: string, role: string): string {
  const l = label.toLowerCase(), k = looks.toLowerCase();
  const wrong = COLOURS.some((c) => new RegExp(`\\b${c}\\b`).test(l) && !new RegExp(`\\b${c}\\b`).test(k));
  return wrong && role ? (/^(the|a|an) /i.test(role) ? role : `the ${role}`).toLowerCase() : label;
}
