// What a file must be before it goes to a model, and why a model turned one down, in words (Dec 27 2026: seven customer
// runs in five days came back "recast_failed" within seconds: a still picture named .mp4, a 26 s video sent to a model
// that takes 15.5, logos three times wider than tall, and three 6 s voice samples to a model that takes less than that).
// Looked at when the price is shown, before anything is taken, and again just before the file is sent. Anything that
// cannot be read is sent as before: a check that fails must never stop a good run.
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Source video lengths a model refuses outside of (its published notes). Models that shorten a long one themselves have no max. */
const VIDEO: Array<[RegExp, { min?: number; max?: number; keep?: number }]> = [
  [/^kling-video\/o3\/video-edit$/, { min: 3, max: 15.5, keep: 15 }],
  [/^kling-video\/omni\/video-edit$/, { min: 3, max: 10, keep: 10 }],
  [/^kling-video\/(v3\/)?motion-control\//, { min: 3, max: 30, keep: 30 }],
];
export const videoRule = (path: string) => VIDEO.find(([re]) => re.test(path))?.[1] ?? null;
/** The widest (or tallest) picture a model takes, as long side over short side. Kling publishes 2.5 and refused 3.44;
 *  Ideogram offers shapes up to 3:1 and failed on a 3.00 one. */
export const shapeRule = (path: string): number | null => (/^kling-(video|image)\//.test(path) ? 2.5 : /^ideogram\//.test(path) ? 2.8 : null);

const STILL = new Set(["png", "webp", "mjpeg", "bmp", "tiff", "gif", "jpegls", "av1_still"]);
export type Looked = { width: number; height: number; seconds: number; still: boolean };
const run = (cmd: string, args: string[], ms = 60_000): Promise<Buffer> => new Promise((ok, no) => {
  const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] }); const out: Buffer[] = []; let err = "";
  const t = setTimeout(() => p.kill("SIGKILL"), ms);
  p.stdout.on("data", (d) => out.push(d)); p.stderr.on("data", (d) => { err = (err + d).slice(-400); });
  p.on("error", (e) => { clearTimeout(t); no(e); });
  p.on("close", (c) => { clearTimeout(t); c === 0 ? ok(Buffer.concat(out)) : no(new Error(`${cmd} ${c}: ${err.slice(0, 200)}`)); });
});
/** What a file really is, whatever its name says; null when it cannot be read. */
export async function lookAt(src: string): Promise<Looked | null> {
  try {
    const j = JSON.parse((await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name,width,height,nb_frames:format=duration,format_name", "-of", "json", src], 12_000)).toString());
    const s = j.streams?.[0]; if (!s) return null;
    const seconds = Number(j.format?.duration) || 0;
    // (a one-frame read of a picture has a length of 0.04 s; a real motion-JPEG video has many frames)
    const still = STILL.has(String(s.codec_name)) && seconds < 0.2 && !(Number(s.nb_frames) > 1) || /^(image2|\w+_pipe)$/.test(String(j.format?.format_name)) && seconds < 0.2;
    return { width: Number(s.width) || 0, height: Number(s.height) || 0, seconds, still };
  } catch { return null; }
}

const secs = (n: number) => `${Math.round(n * 10) / 10}`;
export type LengthProblem = { code: "input_too_long" | "input_too_short"; message: string; keep?: number };
/** A source video the model would refuse for its length; `keep` is what a trim leaves. Pure. */
export function lengthProblem(path: string, title: string, seconds: number | null): LengthProblem | null {
  const r = videoRule(path); if (!r || !(Number(seconds) > 0)) return null;
  const s = Number(seconds), takes = `${title} takes videos of ${r.min} to ${r.max} seconds; yours is ${secs(s)}.`;
  if (r.max && s > r.max + 0.05) return { code: "input_too_long", message: `${takes} Use its first ${r.keep} seconds, or pick a shorter video.`, keep: r.keep };
  if (r.min && s < r.min - 0.05) return { code: "input_too_short", message: `${takes} Pick a longer one.` };
  return null;
}
export const STILL_AS_VIDEO = "That file is a picture, although it was saved as a video. Pick a real video, or use the picture with a tool that animates pictures.";

/** How far a picture must grow to be a shape the model takes; null when it is fine. Pure. */
export function padTo(path: string, w: number, h: number): { width: number; height: number } | null {
  const max = shapeRule(path); if (!max || !(w > 0) || !(h > 0)) return null;
  const even = (n: number) => Math.ceil(n / 2) * 2;
  if (w / h > max) return { width: even(w), height: even(w / (max * 0.96)) };
  if (h / w > max) return { width: even(h / (max * 0.96)), height: even(h) };
  return null;
}
/** The picture whole, in the middle, with more of its own corner colour around it (see-through stays see-through). */
export async function padPicture(src: string, target: string, size: { width: number; height: number }): Promise<void> {
  const px = await run("ffmpeg", ["-v", "error", "-nostdin", "-i", src, "-frames:v", "1", "-vf", "format=rgba,crop=1:1:0:0", "-f", "rawvideo", "-pix_fmt", "rgba", "-"]);
  const hex = [...px.subarray(0, 3)].map((x) => x.toString(16).padStart(2, "0")).join(""), a = (px[3] ?? 255) / 255;
  await run("ffmpeg", ["-v", "error", "-nostdin", "-y", "-i", src, "-frames:v", "1", "-vf", `format=rgba,pad=${size.width}:${size.height}:(ow-iw)/2:(oh-ih)/2:color=0x${hex}@${a.toFixed(3)}`, "-c:v", "png", "-update", "1", target]);
}
/** The first seconds of a video, with its sound. */
export async function firstSeconds(src: string, target: string, seconds: number): Promise<void> {
  await run("ffmpeg", ["-v", "error", "-nostdin", "-y", "-i", src, "-t", seconds.toFixed(2), "-map", "0:v:0", "-map", "0:a:0?", "-c:v", "libx264", "-preset", "veryfast", "-crf", "17", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", target], 240_000);
}

export class InputProblem extends Error { constructor(public code: string, message: string) { super(message); } }
type FitDeps = { look?: typeof lookAt; put: (bytes: Buffer, type: string) => Promise<string>; log?: (l: string) => void };
/** The files about to be sent, each fitted to the model: urls are replaced in place. Throws only InputProblem, for a file
 *  the model is certain to refuse. */
export async function fitInputs(d: FitDeps, o: { path: string; title: string; job: string; fields: Record<string, string>; inputs: Record<string, any>; urls: Map<string, string>; trim?: number | null }): Promise<string[]> {
  const did: string[] = [], look = d.look ?? lookAt, log = d.log ?? (() => undefined);
  for (const [field, kind] of Object.entries(o.fields)) for (const id of [...new Set(([] as string[]).concat(o.inputs[field] ?? []))]) {
    const url = o.urls.get(id); if (!url || (kind === "image" ? !shapeRule(o.path) : kind !== "video")) continue;
    const m = await look(url); if (!m) continue;
    if (kind === "video" && m.still) throw new InputProblem("input_kind", STILL_AS_VIDEO);
    const long = kind === "video" ? lengthProblem(o.path, o.title, m.seconds) : null, pad = kind === "image" ? padTo(o.path, m.width, m.height) : null;
    if (long && !(long.keep && o.trim)) throw new InputProblem(long.code, long.message);
    if (!long && !pad) continue;
    let dir: string | null = null;
    try {
      dir = await mkdtemp(join(tmpdir(), "studio-fit-"));
      const f = join(dir, long ? "fit.mp4" : "fit.png");
      if (long) await firstSeconds(url, f, Math.min(long.keep!, Number(o.trim))); else await padPicture(url, f, pad!);
      o.urls.set(id, await d.put(await readFile(f), long ? "video/mp4" : "image/png"));
      did.push(long ? `${field}: first ${long.keep} s` : `${field}: ${m.width}x${m.height} to ${pad!.width}x${pad!.height}`);
    } catch (e: any) { log(`[instrument] could not fit a file ${JSON.stringify({ job: o.job, field, error: String(e?.message ?? e).slice(0, 160) })}`); }
    finally { if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
  }
  if (did.length) log(`[instrument] fitted ${JSON.stringify({ job: o.job, did })}`);
  return did;
}

/** The engine's own words for a stop, for us (its answer without the wrapping). */
export function engineReason(body: any): string {
  const v = body?.error ?? body?.detail ?? body?.message ?? "";
  return (typeof v === "string" ? v : v?.message ?? JSON.stringify(v)).replace(/\s+/g, " ").trim().slice(0, 300);
}
/** The same for the person: what happened and what to do, naming the model and never who hosts it. Pure. */
export function customerReason(title: string, status: string, reason: string): string {
  const r = reason.toLowerCase();
  if (status === "nsfw") return `${title} turned this down under its content rules. Photos of real people, famous characters and brands are the usual reasons. Change the words or the picture, or try another model.`;
  if (/audio/.test(r) && /duration|long|limit/.test(r)) return `The sound sent to ${title} was longer than it takes. Use a shorter one, or fewer.`;
  if (/dimension|aspect ratio|resolution/.test(r)) return `${title} does not take a picture or video of that shape or size. Crop it closer to a square, 9:16 or 16:9 and try again.`;
  if (/duration|too long|too short/.test(r)) return `The video was not a length ${title} takes. Trim it and try again.`;
  if (/format|unsupported|decode|corrupt|invalid (image|video|file)/.test(r)) return `${title} could not read one of the files. Export it again as MP4, JPG or PNG and try again.`;
  if (status === "canceled" || status === "cancelled") return `${title} stopped before it finished. Try again.`;
  return `${title} could not make this one and gave no reason. Famous characters, real people and brands can cause it. Change the words, or try another model.`;
}

/** Voice samples sent together must fit what the model takes of sound in all: the length each may have. Wan 3.0's notes say
 *  30 s, but it refused 18 s every time (four Shorts, Dec 27 2026) and has taken 12 s every time, so 12 it is. Pure. */
export const VOICES_TOTAL_S = 12;
export const voiceSeconds = (count: number): number => { const n = Math.max(1, count);
  // two 6 s samples (12.07 s as files) are the most it is known to take. A cut MP3 comes out up to 0.05 s longer than asked:
  // the four failed Shorts' own voices at 4 s each made 12.15 s, so a cut leaves room for that
  return n <= 2 ? VOICES_TOTAL_S / n : Math.floor((VOICES_TOTAL_S / n - 0.06) * 10) / 10; };

/** Which part of the site a job came from, by name, from its options. Pure. */
export function featureOf(tool: string | null | undefined, o: any): string {
  if (tool !== "instrument") return String(tool ?? "?").replace(/_/g, " ");
  if (!o) return "a single picture or video";
  const names: Array<[string, string]> = [["studios", "Editing Studios"], ["shorts", "AI Shorts"], ["drama", "Cliffhanger"], ["drama_scene", "Cliffhanger"], ["drama_join", "Cliffhanger"], ["clip_hook", "AI hook"], ["clip_hook_pack", "AI hooks"],
    ["cartoon_cast", "Cartoon Channel character"], ["anime_episode", "Anime film"], ["anime_take", "Anime take"], ["anime_paint", "Anime picture"], ["anime_place", "Anime place"], ["anime_make", "Anime characters and places"], ["anime_refilm", "Anime new take"], ["anime_set", "Anime place"], ["brand_film", "Brand Studio film"], ["ad", "Full ad"],
    ["shop", "TikTok Shop / Product Ads"], ["character", "Shop character"], ["look", "Product look"], ["hook", "Hook"], ["hook_still", "Hook"], ["preset", "Trending preset"]];
  return names.find(([k]) => o[k] != null)?.[1] ?? "Single picture or video (chat or a model's page)";
}
