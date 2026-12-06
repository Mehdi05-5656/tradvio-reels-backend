// TikTok Shop Studio: a winner's video used as the reference ("Closer to the original") without its real face.
//
// Live, Dec 4 2026: a customer's remake of a teeth-whitening winner failed twice ("Generation failed", refunded). Tests
// (Dec 5 2026, owner-approved, docs/incidents/2026-12-05-tiktok-shop-face-reference.md):
//   - the original video fails even with the mouth and spit lines taken out of the prompt: the video is refused;
//   - a mosaic over the face is refused for content safety;
//   - the Best engine accepts the original but copies the REAL creator's face (a lookalike of a real person: never);
//   - a solid grey shape over the face, a face picture of the person to show, and a line saying the shape is only a
//     placeholder: accepted, with the new face clear in every shot.
// So: the reference is scanned once for faces and on-screen stickers (Claude, our cost, about a cent), a covered copy is
// kept beside it, the video gets a face picture (the person picked, else a Cast member like the original) and the
// placeholder line; the finished video is checked for a clear face. If the renderer still refuses, or the face is not
// clear, the job makes the video once without the reference (studio-instruments.ts): rare by design, and logged.
import type { SupabaseClient } from "@supabase/supabase-js";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeJson } from "./studio-clips.js";
import { castFor, type CastMember } from "./studio-cast.js";
import { storeImage } from "./studio-products.js";
import { command } from "./video-render.js";

type Env = Record<string, string | undefined>;
export type RefDeps = { env?: Env; log?: (line: string) => void; fetch?: typeof fetch; claude?: (body: any) => Promise<any>; run?: (args: string[]) => Promise<unknown> };

export const FACE_SCAN_VERSION = 1;
/** A box in thousandths of the picture's width and height. */
export type Box = { x: number; y: number; w: number; h: number };
export type FaceScan = {
  v: number; at: string;
  /** a real person's face is seen in at least one sampled frame */
  faces: boolean;
  /** stickers or inset pictures on top of the video (covered too: a covered sticker must not come back as a picture) */
  insets: boolean;
  /** the covered copy in studio-uploads, when there was anything to cover */
  covered_key: string | null;
  frames: number;
};
type FrameBoxes = { t: number; faces: Box[]; insets: Box[] };

const MAX_FRAMES = 30;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** Where the frames are taken: every half second, fewer and further apart on long videos (at most 30). */
export function sampleStep(seconds: number): number {
  return Math.max(0.5, Math.round((seconds / MAX_FRAMES) * 100) / 100);
}

/** One box made bigger (faces move between samples) and kept inside the picture. */
export function padBox(b: Box, pad = 0.18): Box {
  const dx = b.w * pad, dy = b.h * pad;
  const x = clamp(b.x - dx, 0, 1000), y = clamp(b.y - dy, 0, 1000);
  return { x, y, w: clamp(b.w + 2 * dx, 0, 1000 - x), h: clamp(b.h + 2 * dy, 0, 1000 - y) };
}

/** The ffmpeg filter that covers every box with solid grey, each for the half-step around its sample (and a little more,
 *  so nothing shows between two samples; a full step spilled a close-up's box over the next shot's small face).
 *  Solid, not a mosaic: a mosaic was refused as unsafe, and the renderer copies a blur where a flat shape reads as a
 *  placeholder (tests Dec 5 2026). */
export function coverFilter(frames: FrameBoxes[], step: number, seconds = 0): string | null {
  const parts: string[] = [];
  const last = Math.max(...frames.map((f) => f.t), 0);
  for (const f of frames) {
    // the last sample holds to the end of the video (its last frames showed the real face before, Dec 5 2026)
    const from = Math.max(0, f.t - step / 2 - 0.12), to = f.t === last ? Math.max(f.t + step / 2 + 0.12, seconds + 1) : f.t + step / 2 + 0.12;
    for (const raw of [...f.faces, ...f.insets]) {
      const b = padBox(raw);
      if (b.w < 5 || b.h < 5) continue;
      parts.push(`drawbox=x=iw*${(b.x / 1000).toFixed(4)}:y=ih*${(b.y / 1000).toFixed(4)}:w=iw*${(b.w / 1000).toFixed(4)}:h=ih*${(b.h / 1000).toFixed(4)}:color=0x808080:t=fill:enable='between(t,${from.toFixed(2)},${to.toFixed(2)})'`);
    }
  }
  return parts.length ? parts.join(",") : null;
}

const BOX = { type: "object", additionalProperties: false, required: ["x", "y", "w", "h"], properties: { x: { type: "integer" }, y: { type: "integer" }, w: { type: "integer" }, h: { type: "integer" } } };
const SCAN_SCHEMA = {
  type: "object", additionalProperties: false, required: ["frames"],
  properties: {
    frames: {
      type: "array",
      items: { type: "object", additionalProperties: false, required: ["i", "faces", "insets"], properties: { i: { type: "integer" }, faces: { type: "array", items: BOX }, insets: { type: "array", items: BOX } } },
    },
  },
};
const SCAN_SYSTEM = `You mark where things are in frames of a short phone video, so they can be covered before the video is used as a reference.
For every frame, give:
- faces: a box around each real person's face or head that can be seen (from the hairline to the chin and ear to ear, mouth included), even partly or from the side. Not hands, not bodies, not faces printed on products.
- insets: a box around each sticker, photo, emoji or picture-in-picture laid on top of the video (not captions or plain text, not the product).
Boxes are in thousandths of the frame: x and y are the top-left corner, w and h the size (0-1000 each). Empty lists when there is nothing.`;

/** Faces and stickers in each sampled frame (Claude, our cost). */
export async function scanFrames(deps: RefDeps, frames: Array<{ t: number; jpg: Buffer }>, userId: string): Promise<FrameBoxes[]> {
  const env = deps.env ?? process.env;
  const content: any[] = [];
  frames.forEach((f, i) => content.push({ type: "text", text: `Frame ${i} (${f.t.toFixed(1)} s):` }, { type: "image", source: { type: "base64", media_type: "image/jpeg", data: f.jpg.toString("base64") } }));
  content.push({ type: "text", text: `Mark all ${frames.length} frames.` });
  const call = deps.claude ?? ((body: any) => claudeJson({ env, log: deps.log, fetch: deps.fetch } as any, body, "tiktok_shop_face_scan", userId));
  const out = await call({ model: env.STUDIO_TIKTOK_SHOP_FACE_MODEL || "claude-sonnet-5-5", max_tokens: 6000, system: SCAN_SYSTEM, output_config: { effort: "low", format: { type: "json_schema", schema: SCAN_SCHEMA } }, messages: [{ role: "user", content }] });
  return cleanScan(out, frames.map((f) => f.t));
}

const box = (b: any): Box | null => {
  const n = (v: any) => Number.isFinite(Number(v)) ? clamp(Math.round(Number(v)), 0, 1000) : NaN;
  const x = n(b?.x), y = n(b?.y), w = n(b?.w), h = n(b?.h);
  if (![x, y, w, h].every(Number.isFinite) || w < 3 || h < 3) return null;
  return { x, y, w: Math.min(w, 1000 - x), h: Math.min(h, 1000 - y) };
};
/** Only well-formed boxes, each matched to its frame's time. */
export function cleanScan(raw: any, times: number[]): FrameBoxes[] {
  const list = Array.isArray(raw?.frames) ? raw.frames : [];
  const out: FrameBoxes[] = [];
  for (const f of list) {
    const i = Number(f?.i);
    if (!Number.isInteger(i) || i < 0 || i >= times.length) continue;
    out.push({ t: times[i], faces: (Array.isArray(f.faces) ? f.faces : []).map(box).filter(Boolean).slice(0, 6) as Box[], insets: (Array.isArray(f.insets) ? f.insets : []).map(box).filter(Boolean).slice(0, 6) as Box[] });
  }
  return out;
}

/** The scan of a reference video, made once and kept on the video (probe.face_scan); a covered copy beside it when there
 *  was a face or a sticker. Null when it could not be made: the video is then used as it is, and the job's own fallback
 *  covers a refusal. */
/** The scan, waited for at most `waitMs` (the video is quoted while the person waits); after that the scan carries on
 *  and is kept for next time, and this video uses the reference as it is (the job's fallback covers a refusal).
 *  Dec 5 2026: one scan took 40 minutes while Claude was overloaded (8 s on the runs before and after). */
export async function prepareReferenceWithin(sb: SupabaseClient, deps: RefDeps, u: string, assetId: string, waitMs = 45_000): Promise<FaceScan | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((r) => { timer = setTimeout(() => { deps.log?.(`[tiktok-shop] reference scan still running, video goes as it is ${JSON.stringify({ asset: assetId })}`); r(null); }, waitMs); });
  try { return await Promise.race([prepareReference(sb, deps, u, assetId), late]); } finally { clearTimeout(timer); }
}

export async function prepareReference(sb: SupabaseClient, deps: RefDeps, u: string, assetId: string): Promise<FaceScan | null> {
  const log = deps.log ?? (() => undefined);
  const a = await sb.from("studio_assets").select("id,kind,status,object_key,probe").eq("id", assetId).eq("user_id", u).maybeSingle();
  if (a.error || !a.data || a.data.kind !== "video" || a.data.status !== "ready") return null;
  const have = a.data.probe?.face_scan;
  if (have?.v === FACE_SCAN_VERSION) return have as FaceScan;
  const dir = await mkdtemp(join(tmpdir(), "studio-shop-ref-"));
  const run = deps.run ?? ((args: string[]) => command("ffmpeg", args, undefined, 300_000));
  try {
    const dl = await sb.storage.from("studio-uploads").download(a.data.object_key);
    if (dl.error || !dl.data) return null;
    const file = join(dir, "ref.mp4");
    await writeFile(file, Buffer.from(await dl.data.arrayBuffer()));
    const seconds = Number(a.data.probe?.duration) || 15;
    const step = sampleStep(seconds);
    await run(["-v", "error", "-nostdin", "-y", "-i", file, "-vf", `fps=${(1 / step).toFixed(4)},scale=320:-2`, "-frames:v", String(MAX_FRAMES), "-q:v", "6", join(dir, "f%02d.jpg")]);
    const frames: Array<{ t: number; jpg: Buffer }> = [];
    for (let i = 1; i <= MAX_FRAMES; i++) { try { frames.push({ t: (i - 1) * step, jpg: await readFile(join(dir, `f${String(i).padStart(2, "0")}.jpg`)) }); } catch { break; } }
    if (!frames.length) return null;
    const boxes = await scanFrames(deps, frames, u);
    const faces = boxes.some((f) => f.faces.length > 0), insets = boxes.some((f) => f.insets.length > 0);
    let covered_key: string | null = null;
    const vf = faces ? coverFilter(boxes, step, seconds) : null;
    if (vf) {
      const out = join(dir, "covered.mp4");
      await run(["-v", "error", "-nostdin", "-y", "-i", file, "-vf", vf, "-map", "0:v:0", "-map", "0:a?", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-c:a", "copy", "-movflags", "+faststart", out]);
      covered_key = `${u}/assets/${assetId}-covered-v${FACE_SCAN_VERSION}.mp4`;
      const up = await sb.storage.from("studio-uploads").upload(covered_key, await readFile(out), { contentType: "video/mp4", upsert: true });
      if (up.error) throw up.error;
    }
    const scan: FaceScan = { v: FACE_SCAN_VERSION, at: new Date().toISOString(), faces, insets, covered_key, frames: frames.length };
    const saved = await sb.from("studio_assets").update({ probe: { ...(a.data.probe ?? {}), face_scan: scan } }).eq("id", assetId).eq("user_id", u);
    if (saved.error) throw saved.error;
    log(`[tiktok-shop] reference scanned ${JSON.stringify({ asset: assetId, faces, insets, covered: !!covered_key, frames: frames.length })}`);
    return scan;
  } catch (e: any) {
    log(`[tiktok-shop] reference scan failed ${JSON.stringify({ asset: assetId, error: String(e?.message ?? e).slice(0, 200) })}`);
    return null;
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}

/** The line that goes first in the prompt when the reference was covered. */
export function placeholderLine(withPerson: boolean): string {
  return withPerson
    ? "The grey shapes in the reference video only hide the original person's face and stickers: show the person from the first reference image with their real face, clear and in focus, in every shot. Never show grey shapes, inset pictures or picture-in-picture."
    : "The grey shapes in the reference video only hide faces and stickers behind them: never show grey shapes, faces, inset pictures or picture-in-picture.";
}

/** A Cast member like the original person (the plan's description: "Man in his 20s, ..."), the same one for the same
 *  reference every time. Null when nothing fits (the job then keeps the original video). */
export function castLike(person: string, seed: string, list: CastMember[] = castFor()): CastMember | null {
  const p = person.toLowerCase();
  const gender = /\b(woman|women|girl|female|lady|her|she)\b/.test(p) ? "woman" : /\b(man|men|guy|male|boy|his|he)\b/.test(p) ? "man" : null;
  const age = p.match(/\b([1-6]0)s\b/)?.[1];
  const same = list.filter((c) => !!c.image && (!gender || c.gender === gender));
  if (!same.length) return null;
  const aged = age ? same.filter((c) => String(c.age).startsWith(age)) : [];
  const pool = aged.length ? aged : same;
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return pool[h % pool.length];
}

/** A Cast member's picture in the person's library (once; the same as the Cast route). */
export async function castAsset(sb: SupabaseClient, u: string, c: CastMember, f: typeof fetch = fetch): Promise<string> {
  const have = await sb.from("studio_assets").select("id").eq("user_id", u).eq("status", "ready").eq("probe->>cast_id", c.id).limit(1);
  if (have.error) throw have.error;
  if (have.data?.length) return have.data[0].id;
  if (!c.image) throw new Error("cast picture missing");
  const r = await f(c.image, { signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`cast picture ${r.status}`);
  const id = await storeImage(sb, u, Buffer.from(await r.arrayBuffer()), `Character ${c.name}`);
  const up = await sb.from("studio_assets").update({ probe: { cast_id: c.id, character: true } }).eq("id", id).eq("user_id", u);
  if (up.error) throw up.error;
  return id;
}

const CHECK_SCHEMA = { type: "object", additionalProperties: false, required: ["face_clear", "inset", "problem"], properties: { face_clear: { type: "boolean" }, inset: { type: "boolean" }, problem: { type: "string" } } };
/** A finished video made from a covered reference: is every face clear (not grey, boxed, blurred or pixelated), and is
 *  there an inset picture? Null when the check could not run (the video is then kept). */
export async function checkShopFaces(deps: RefDeps, videoUrl: string, userId: string): Promise<{ ok: boolean; inset: boolean; problem: string } | null> {
  const env = deps.env ?? process.env;
  const dir = await mkdtemp(join(tmpdir(), "studio-shop-face-"));
  const run = deps.run ?? ((args: string[]) => command("ffmpeg", args, undefined, 180_000));
  try {
    const r = await (deps.fetch ?? fetch)(videoUrl, { signal: AbortSignal.timeout(300_000) });
    if (!r.ok) return null;
    const file = join(dir, "v.mp4");
    await writeFile(file, Buffer.from(await r.arrayBuffer()));
    await run(["-v", "error", "-nostdin", "-y", "-i", file, "-vf", "fps=0.5,scale=320:-2", "-frames:v", "10", "-q:v", "6", join(dir, "c%02d.jpg")]);
    const content: any[] = [];
    for (let i = 1; i <= 10; i++) { try { content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: (await readFile(join(dir, `c${String(i).padStart(2, "0")}.jpg`))).toString("base64") } }); } catch { break; } }
    if (!content.length) return null;
    content.push({ type: "text", text: "These are frames of one generated ad, two seconds apart. face_clear: false if any person's face is covered by a grey or flat shape, boxed, blurred, pixelated, smeared or missing where a face should be; true when every face is a normal clear face (or no face is meant to be seen). inset: true if a small picture, photo or picture-in-picture sits on top of the video. problem: one short plain sentence, empty when fine." });
    const call = deps.claude ?? ((body: any) => claudeJson({ env, log: deps.log, fetch: deps.fetch } as any, body, "tiktok_shop_face_check", userId));
    const out = await call({ model: env.STUDIO_TIKTOK_SHOP_FACE_MODEL || "claude-sonnet-5-5", max_tokens: 2000, output_config: { effort: "low", format: { type: "json_schema", schema: CHECK_SCHEMA } }, messages: [{ role: "user", content }] });
    return { ok: out?.face_clear !== false, inset: out?.inset === true, problem: String(out?.problem ?? "").slice(0, 200) };
  } catch (e: any) {
    deps.log?.(`[tiktok-shop] face check skipped ${String(e?.message ?? e).slice(0, 160)}`);
    return null;
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}
