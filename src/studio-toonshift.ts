// Toonshift (owner, Dec 23 2026): a clip of REAL people becomes animation. Its own feature, not part of UTSUSHI (which
// copies clips that are already animated). A person drops a podcast, a stream or a phone clip, sees everyone in it cut
// out with their voice, and picks what happens: the same clip in anime, the real clip turning into anime, or a new
// scene with those people as characters.
//
// This file: the clip, read once. What was said and by which voice (speech to text with speakers), who is in it and
// which voice is theirs (a model that watches and listens), each person's clearest frame (picked on stills: a video
// read's seconds and boxes miss, studio-anime-copy.ts), cut out and kept as a picture in their library so that photo to
// anime (studio-anime-photo.ts) draws them unchanged, and the part of the sound where only they talk
// (studio-anime-own-voice.ts copies it, with their permission). On a game stream only the camera box is used, never the game.
//
// Nobody is ever identified. Someone who looks under 18 is never cut out. The read is free to the person.
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { command } from "./video-render.js";
import { probeSeconds } from "./studio-recast.js";
import { recordCost } from "./studio-costs.js";
import { ShortsError, type ShortsDeps } from "./studio-shorts.js";
import { ANIME_REF_LIMITS, ANIME_REF_MODEL } from "./studio-anime-reference.js";
import { copyBox, cropOf, PICK_SCHEMA, picksFrom, pickTimes } from "./studio-anime-copy.js";
import type { TimedWord } from "./studio-eleven.js";
import type { FacecamBox } from "./studio-live-clips.js";
import { animeStyleOf } from "./studio-anime-styles.js";
import { photoPrices } from "./studio-anime-photo.js";
import { creditsForCost } from "./studio-pricing.js";

type Env = Record<string, string | undefined>;
type Box = [number, number, number, number];
const OPENROUTER = "https://fal.run/openrouter/router/openai/v1/chat/completions";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const plain = (v: unknown, n: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const r2 = (x: number) => Math.round(x * 100) / 100;

/** STUDIO_TOONSHIFT: open/on/true = everyone, off = nobody, unset = Studio admins only. */
export function toonshiftOpen(env: Env = process.env, admin = false): boolean {
  const v = String(env.STUDIO_TOONSHIFT ?? "").trim().toLowerCase();
  if (/^(0|false|no|off)$/.test(v)) return false;
  return /^(1|true|yes|on|open|all)$/.test(v) || admin;
}
export const TOON_LIMITS = { /** the part of a clip used, in seconds */ min_s: 3, max_s: 30, people: 4, /** cut-outs of one person */ views: 3, reads_per_hour: 20, /** a second is enough to be nearer to them than an invented voice (4 -> 7 of 10 on the owner's clip) */ voice_least_s: 0.9, voice_good_s: 10, voice_max_s: 30 } as const;

export type ToonPerson = { role: string; looks: string; does: string; face: "clear" | "small" | "covered" | "turned" | "dark"; at: number; box: Box; crop_key: string; /** the cut-out in their library */ asset_id: string; /** more cut-outs of them at other moments (from another side, more of their clothes): all of them are shown to whoever draws them */ view_keys?: string[];
  /** seconds where only this person talks, and that sound; null when there is too little to copy */ talk_s: number; voice_key: string | null; /** how they sound, in words: the voice they get when theirs is not copied */ sounds?: string };
export type ToonLine = { who: number | null; from: number; to: number; text: string };
export type ToonRead = { v: 1; asset_id: string; from: number; to: number; clip_s: number; shape: "16:9" | "9:16"; /** width over height of the picture that is used (the camera box, or inside the bands) */ ratio?: number; /** a game or screen with a camera box: only the box is used */ cam: FacecamBox | null; /** the picture inside the blurred or black bands of a reposted clip */ inside: FacecamBox | null; /** where it cuts, in seconds of the part */ cuts: number[];
  animated: boolean; story: string; place: string; captions: boolean; words: string; /** what is said, line by line: who (their place in `people`, null: unsure) and when, in seconds of the part */ lines: ToonLine[]; /** and word by word: the film is put on the clip's own recording by them */ said: Array<{ t: string; a: number; b: number }>; minors: number; people: ToonPerson[]; notes: string[] };

// ---------------------------------------------------------------------------------------------------
// The part used, and who talks when. Pure.
// ---------------------------------------------------------------------------------------------------
/** The part of the clip asked for, inside it and within the limits; a whole short clip when nothing is asked. */
export function partOf(clip: number, from?: unknown, to?: unknown): { from: number; to: number } {
  const L = TOON_LIMITS;
  if (!(clip >= L.min_s - 0.05)) throw new ShortsError("toon_short", `That clip is under ${L.min_s} seconds. Use a longer one.`, 422);
  const n = (v: unknown, d: number) => (v == null || !Number.isFinite(Number(v)) ? d : Number(v));
  const a = Math.min(Math.max(0, n(from, 0)), Math.max(0, clip - L.min_s)), b = Math.min(clip, Math.max(a + L.min_s, n(to, a + L.max_s)));
  return { from: r2(a), to: r2(Math.min(b, a + L.max_s)) };
}
export type Turn = { speaker: string; from: number; to: number; text: string };
/** Words into turns: one speaker, no gap over 0.8 s. */
export function turnsOf(words: TimedWord[]): Turn[] {
  const out: Turn[] = [];
  for (const w of words) { const s = w.speaker ?? "speaker_0", last = out[out.length - 1];
    if (last && last.speaker === s && w.start - last.to <= 0.8) { last.to = Math.max(last.to, w.end); last.text += ` ${w.text}`; } else out.push({ speaker: s, from: w.start, to: w.end, text: w.text }); }
  return out;
}
/** Where only this speaker talks: their turns with every other speaker's cut out, a little room at each end, slivers dropped. */
export function aloneParts(turns: Turn[], speaker: string, max: number = TOON_LIMITS.voice_max_s): Array<[number, number]> {
  const others = turns.filter((t) => t.speaker !== speaker), out: Array<[number, number]> = []; let sum = 0;
  for (const t of turns.filter((x) => x.speaker === speaker)) {
    let parts: Array<[number, number]> = [[Math.max(0, t.from - 0.08), t.to + 0.12]];
    for (const o of others) parts = parts.flatMap(([a, b]): Array<[number, number]> => (o.to <= a || o.from >= b ? [[a, b]] : [[a, o.from], [o.to, b]]));
    for (const [a, b] of parts) { if (b - a < 0.4 || sum >= max) continue; const e = Math.min(b, a + max - sum); out.push([r2(a), r2(e)]); sum += e - a; }
  }
  return out;
}
/** What is said as lines short enough for one shot: turns split at a sentence's end, a pause, or a length. Pure. */
export function linesOf(words: TimedWord[], who: (speaker: string) => number | null): ToonLine[] {
  const out: ToonLine[] = []; let cur: TimedWord[] = [];
  const put = () => { if (cur.length) out.push({ who: who(cur[0].speaker ?? "speaker_0"), from: r2(cur[0].start), to: r2(cur[cur.length - 1].end), text: cur.map((w) => w.text).join(" ") }); cur = []; };
  for (const w of words) { const p = cur[cur.length - 1];
    if (p && ((p.speaker ?? "speaker_0") !== (w.speaker ?? "speaker_0") || w.start - p.end > 0.8 || (/[.?!…]$/.test(p.text) && p.end - cur[0].start >= 0.4) || w.end - cur[0].start > 4.5 || cur.map((x) => x.text).join(" ").length + w.text.length > 150)) put();
    cur.push(w); }
  put(); return out;
}
const total = (p: Array<[number, number]>) => Math.round(p.reduce((s, [a, b]) => s + b - a, 0) * 10) / 10;

/** The picture inside the plain or blurred bands a reposted clip often has above and below it, or left and right, as
 *  fractions; null when it fills the frame. `gray`: frames of W x H, one byte a pixel. A band is smooth (blurred or one
 *  colour) on both sides at the same distance, with a hard edge that stays put. Pure. (Owner's test clip, Dec 23 2026:
 *  bands left in were kept blurred by the engine and the drawing filled them with a room that was not there.) */
export function insideOf(gray: Uint8Array, W: number, H: number): FacecamBox | null {
  const n = Math.floor(gray.length / (W * H)); if (!n) return null;
  const med = (a: number[]) => { const b = [...a].sort((x, y) => x - y); return b.length ? b[Math.floor(b.length / 2)] : 0; }, mean = (a: number[]) => a.reduce((s, x) => s + x, 0) / Math.max(1, a.length);
  const scan = (L: number, M: number, px: (f: number, i: number, j: number) => number): [number, number] | null => {
    // for each line i: the step to the next line, and the detail along it; the middle value over the frames
    const step: number[] = [], detail: number[] = [];
    for (let i = 0; i < L; i++) { const a: number[] = [], b: number[] = [];
      for (let f = 0; f < n; f++) { let s = 0, t = 0; for (let j = 0; j < M; j++) { const v = px(f, i, j); if (i + 1 < L) s += Math.abs(px(f, i + 1, j) - v); if (j + 1 < M) t += Math.abs(px(f, i, j + 1) - v); } a.push(s / M); b.push(t / (M - 1)); }
      if (i + 1 < L) step.push(med(a)); detail.push(med(b)); }
    const near = (i: number) => med([...step.slice(Math.max(0, i - 8), Math.max(0, i - 2)), ...step.slice(i + 3, i + 9)]);
    let best: { e: number; a: number; b: number } | null = null;
    for (let a = Math.max(3, Math.floor(L * 0.03)); a < L * 0.4; a++) for (let q = a - 2; q <= a + 2; q++) {
      const b = L - q; if (b - 1 >= step.length || b + 1 >= L) continue;
      const e = Math.min(step[a - 1] / (near(a - 1) + 0.5), step[b - 1] / (near(b - 1) + 0.5));
      if (e > 2.5 && mean(detail.slice(0, a - 1)) < 2 && mean(detail.slice(b + 1)) < 2 && mean(detail.slice(a + 1, b - 1)) > 2 && (!best || e > best.e)) best = { e, a, b };
    }
    return best ? [best.a / L, best.b / L] : null;
  };
  const r3 = (x: number) => Math.round(x * 1e4) / 1e4, v = scan(H, W, (f, i, j) => gray[f * W * H + i * W + j]); if (v) return { x: 0, y: r3(v[0]), w: 1, h: r3(v[1] - v[0]) };
  const h = scan(W, H, (f, i, j) => gray[f * W * H + j * W + i]); return h ? { x: r3(h[0]), y: 0, w: r3(h[1] - h[0]), h: 1 } : null;
}

// ---------------------------------------------------------------------------------------------------
// The people
// ---------------------------------------------------------------------------------------------------
export const TOON_READER = (seconds: number, turns: Turn[]) => [
  `Watch and listen to this ${seconds} s clip of real people. The people in it will be drawn as animated characters. Answer with the form only.`,
  "Never say who anyone is, never guess a name, even when a caption names them or you recognise them: describe them only by what is seen.",
  `\`people\`: every person who matters in it, at most ${TOON_LIMITS.people}, the most important first (not passers-by, not faces inside a game, a poster or a video playing in it). The same person in several shots is ONE person. For each:`,
  "- role: 3 to 7 words that tell them apart on sight (\"the one in the blue beanie\").",
  "- looks: 25 to 50 words for a character designer: apparent age range, build, skin tone as in daylight, hair, facial hair, glasses or hat, every garment seen with its colour.",
  "- does: what they do and how they act in the clip, one plain sentence.",
  "- under_18: true when they look or sound under 18, or you are unsure.",
  "- face: \"clear\", \"small\", \"covered\", \"turned\" (only ever from the side or behind) or \"dark\", at its best moment.",
  "- at: the second of the frame where their face is seen best: large, sharp, turned to the camera.",
  "- box: where they are in that frame, [x, y, width, height] as fractions (0-1).",
  "- voice: the speaker below whose lines THIS person says, judged by whose mouth moves; \"\" when they never talk or you cannot tell. Two people never share a voice.",
  "- sounds: how THIS person's own voice sounds, for a voice actor who has never heard it, 10 to 20 words: age range, high, mid or low, texture, accent, pace, energy; even when they say only a few words. Never what they say, never a name. \"\" when they never talk.",
  "`story`: what happens, one or two plain sentences, using the roles. `place`: where it is, the light and the time of day, one sentence.",
  "`captions`: true when text, stickers or a banner were added over the picture. `animated`: true when the clip is already a cartoon, anime or a game with no real person on camera.",
  "`sexual`: true when it shows nudity or anything sexual.",
  turns.length ? `What is said, by voice:\n${turns.slice(0, 80).map((t) => `${t.speaker} ${t.from.toFixed(1)}-${t.to.toFixed(1)} s: "${plain(t.text, 160)}"`).join("\n")}` : "Nobody could be heard talking: `voice` is \"\" for everyone.",
].join("\n");
const S = { type: "string" } as const, N = { type: "number" } as const, B = { type: "boolean" } as const;
const FACES = ["clear", "small", "covered", "turned", "dark"] as const;
export const TOON_SCHEMA = { type: "object", additionalProperties: false, required: ["people", "story", "place", "captions", "animated", "sexual"], properties: { story: S, place: S, captions: B, animated: B, sexual: B,
  people: { type: "array", items: { type: "object", additionalProperties: false, required: ["role", "looks", "does", "under_18", "face", "at", "box", "voice", "sounds"], properties: { role: S, looks: S, does: S, sounds: S, under_18: B, face: { type: "string", enum: [...FACES] }, at: N, box: { type: "array", items: N }, voice: S } } } } } as const;
export const TOON_PICKER = (n: number, who: string) => `These are ${n} still frames from one clip of real people, numbered 1 to ${n} in order. The people in it:\n${who}\n\nFor EACH person, give up to ${TOON_LIMITS.views} picks. The FIRST is the frame where their FACE is seen best: turned to the camera, sharp, lit, not covered by a hand, a microphone, text or another person, as large as possible. The others help an illustrator who will draw them: the face from ANOTHER side (or the front, when the first is from the side), and the frame that shows most of their clothes, arms and build. Skip a pick that would show nothing new, that is blurred, or where you are not sure it is the same person. For every pick give their box in THAT frame: [x, y, width, height] as fractions of the frame (0-1), from above their head down to as much of their body as shows, never including another person's face or added text where that can be avoided. If a person's face is never seen well, pick their best frame anyway. Never say who anyone is. Answer as JSON.`;

/** What the page says at once about a clip, without stopping anyone (owner rule: inform, don't block). */
export function toonNotes(r: Pick<ToonRead, "animated" | "cam" | "captions" | "clip_s" | "from" | "to" | "minors" | "people">): string[] {
  const part = Math.round(r.to - r.from);
  return [
    r.animated ? "This clip looks animated already. UTSUSHI copies animated clips and will do it better." : null,
    r.cam ? "We found a camera over a game or a screen. Only the person on camera becomes anime; the game is left out." : null,
    r.clip_s - (r.to - r.from) > 0.5 ? `We use ${part} seconds of it. Move the part to choose which.` : null,
    r.captions ? "There is text over the picture. We paint it out, so add new captions after." : null,
    r.minors ? (r.minors === 1 ? "One person looks under 18, so we left them out." : `${r.minors} people look under 18, so we left them out.`) : null,
    ...r.people.map((p) => (p.face === "clear" ? null : `${p.role.replace(/^./, (c) => c.toUpperCase())}: ${{ small: "the face is small", covered: "part of the face is hidden", turned: "the face is only seen from the side", dark: "the face is dark" }[p.face]}. Add a photo of them for a closer likeness.`)),
  ].filter(Boolean) as string[];
}

/** The picked moment and its neighbours, the sharpest of which is cut out: never one on the far side of a cut. (Dec 23
 *  2026, the owner's clip: the second person was picked just after the cut at 6.93 s, the sharpest neighbour was the
 *  frame before it, and the first person was cut out under the second one's name.) */
export function sameShot(at: number, jumps: number[], secs: number): number[] {
  const fit = (x: number) => r2(Math.min(Math.max(0, secs - 0.06), Math.max(0, x))), own = fit(at);
  return [...new Set([own, ...[at - 0.12, at - 0.06, at + 0.06, at + 0.12].map(fit).filter((t) => !jumps.some((j) => j > Math.min(t, own) - 0.05 && j < Math.max(t, own) + 0.05))])];
}

export type ToonDeps = ShortsDeps & { ffmpeg?: string; probe?: (f: string) => Promise<number>; dims?: (f: string) => Promise<[number, number]>; sharpness?: (f: string) => Promise<number>;
  hear?: (mp3: Buffer) => Promise<TimedWord[]>; layout?: (jpg: Buffer) => Promise<FacecamBox | null> };
const FF = () => process.env.FFMPEG_PATH || "ffmpeg";
const size = (f: string) => stat(f).then((x) => x.size).catch(() => 0);
async function dimsOf(file: string): Promise<[number, number]> {
  const o = String(await command("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", file])).trim().split(/[,\n]/).map(Number); return [o[0] || 0, o[1] || 0];
}
/** Edges at 320 px wide: motion blur and haze read low. */
async function sharpnessOf(file: string): Promise<number> {
  const o = await command(FF(), ["-v", "error", "-nostdin", "-i", file, "-vf", "scale=320:-2,format=gray,edgedetect=low=0.1:high=0.3,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-", "-f", "null", "-"]).catch(() => Buffer.from(""));
  return Number(String(o).match(/YAVG=([\d.]+)/)?.[1] ?? 0);
}

/** One call to the watching model, its answer as JSON; null when none came back after two tries. */
async function look(d: ToonDeps, u: string, content: any[], name: string, schema: any, source: string): Promise<any> {
  const env = d.env ?? process.env, log = d.log ?? console.log;
  for (let n = 1; n <= 2; n++) { try {
    const r = await (d.fetch ?? fetch)(OPENROUTER, { method: "POST", redirect: "error", signal: AbortSignal.timeout(150_000), headers: { authorization: `Key ${env.FAL_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ model: ANIME_REF_MODEL, max_tokens: 12000, temperature: 0, messages: [{ role: "user", content }], response_format: { type: "json_schema", json_schema: { name, strict: true, schema } } }) });
    const j: any = await r.json().catch(() => null);
    if (j?.usage) recordCost({ user_id: u, tool: "anime", provider: "fal", product: `openrouter/${ANIME_REF_MODEL}`, source, units: { input_tokens: Number(j.usage.prompt_tokens) || 0, output_tokens: Number(j.usage.completion_tokens) || 0, calls: 1 }, usd: Number(j.usage.cost) || 0.02, basis: j.usage.cost ? "metered" : "list" });
    const o = JSON.parse(String(j?.choices?.[0]?.message?.content ?? "")); if (o && typeof o === "object") return o;
  } catch (e: any) { log(`[toonshift] ${name} not read ${JSON.stringify({ attempt: n, error: String(e?.message ?? e).slice(0, 140) })}`); } }
  return null;
}

const asked = new Map<string, number[]>();
export const forgetToonReads = () => asked.clear();

/** `{ asset_id, from?, to? }`: the clip's part, read once and kept on the upload (probe.toonshift, the newest part). */
/** Each person's picks, best first: at least half a second apart, the first one's place kept when it cannot be read. Pure. */
export function viewsFrom(raw: any, times: number[], count: number): Array<Array<{ at: number; box: Box }>> {
  const all: any[] = Array.isArray(raw?.picks) ? raw.picks : [];
  return Array.from({ length: count }, (_x, i) => { const out: Array<{ at: number; box: Box }> = [];
    for (const p of all.filter((x) => Math.round(Number(x?.character)) === i + 1)) { const v = picksFrom({ picks: [p] }, times, count)[i]; if (v && out.length < TOON_LIMITS.views && out.every((x) => Math.abs(x.at - v.at) >= 0.5)) out.push(v); }
    return out; });
}
export async function readToonClip(sb: SupabaseClient, d: ToonDeps, u: string, raw: { asset_id?: unknown; from?: unknown; to?: unknown }, now = Date.now()): Promise<ToonRead> {
  const id = String(raw?.asset_id ?? ""), env = d.env ?? process.env, log = d.log ?? console.log, ff = d.ffmpeg ?? FF();
  if (!UUID_RE.test(id)) throw new ShortsError("toon_clip", "That clip is not in your library. Add it again.", 400);
  const a = await sb.from("studio_assets").select("id,kind,object_key,status,probe,bytes").eq("id", id).eq("user_id", u).maybeSingle();
  if (a.error) throw a.error;
  const row: any = a.data;
  if (!row) throw new ShortsError("toon_clip", "That clip is not in your library. Add it again.", 404);
  if (row.status !== "ready") throw new ShortsError("toon_clip", "That clip is still uploading. Wait a moment and try again.", 409);
  if (row.kind !== "video") throw new ShortsError("toon_clip", "That is a picture. Add a video, or use Photo to anime for a picture.", 400);
  if (Number(row.bytes) > ANIME_REF_LIMITS.video_bytes) throw new ShortsError("toon_clip", "That clip is over 500 MB. Use a shorter part of it.", 422);
  if (!env.FAL_KEY) throw new ShortsError("anime_not_set_up", "Reading a clip is not set up yet.", 503);
  const link = await sb.storage.from("studio-uploads").createSignedUrl(row.object_key, 1800), src = link.data?.signedUrl;
  if (link.error || !src) throw new ShortsError("toon_clip", "That clip could not be opened. Add it again.", 422);
  const clip_s = Number(row.probe?.duration) || (await (d.probe ?? probeSeconds)(src).catch(() => 0));
  const { from, to } = partOf(clip_s, raw?.from, raw?.to), secs = r2(to - from), kept: ToonRead | undefined = row.probe?.toonshift;
  if (kept?.v === 1 && Array.isArray(kept.said) && Math.abs(kept.from - from) < 0.05 && Math.abs(kept.to - to) < 0.05) return kept;
  const recent = (asked.get(u) ?? []).filter((t) => now - t < 3600_000);
  if (recent.length >= TOON_LIMITS.reads_per_hour) throw new ShortsError("toon_many", "That is a lot of clips for one hour. Try again a little later.", 429);
  asked.set(u, [...recent, now]);

  const dir = await mkdtemp(join(tmpdir(), "c8-toonshift-")), F = (n: string) => join(dir, n);
  try {
    // the part itself, once, at full size: every frame and sound below is cut from it, so the seconds always agree
    const part = F("part.mp4");
    await command(ff, ["-v", "error", "-nostdin", "-y", "-ss", String(from), "-i", src, "-t", String(secs), "-map", "0:v:0", "-map", "0:a:0?", "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", part], undefined, 240_000).catch(() => undefined);
    if (!(await size(part))) throw new ShortsError("toon_clip", "That clip could not be read. Try another file.", 422);
    const [W, H] = await (d.dims ?? dimsOf)(part);
    // a game stream: the camera box, looked for on a still from the middle
    const mid = F("mid.jpg"); await command(ff, ["-v", "error", "-nostdin", "-y", "-ss", String(r2(secs / 2)), "-i", part, "-frames:v", "1", "-vf", "scale=1280:-2", "-q:v", "4", mid]).catch(() => undefined);
    const findCam = d.layout ?? (async (jpg: Buffer) => (await (await import("./studio-live-clips.js")).findLayout(d as any, jpg, u)).cam);
    const cam = (await size(mid)) ? await findCam(await readFile(mid)).catch((e: any) => { log(`[toonshift] camera box not looked for ${JSON.stringify({ asset: id, error: String(e?.message ?? e).slice(0, 120) })}`); return null; }) : null;
    // who says what: the sound alone, with speakers. Without it the clip is still used; nobody has a voice to copy
    const mp3 = F("sound.mp3"); await command(ff, ["-v", "error", "-nostdin", "-y", "-i", part, "-vn", "-ac", "1", "-ar", "44100", "-c:a", "libmp3lame", "-b:a", "128k", mp3]).catch(() => undefined);
    let words: TimedWord[] = [];
    if (await size(mp3)) try {
      const hear = d.hear ?? (async (b: Buffer) => { const r = await (await import("./studio-eleven.js")).transcribeWords(d as any, { audio: b, filename: "clip.mp3", type: "audio/mpeg" });
        recordCost({ user_id: u, tool: "anime", provider: "elevenlabs", product: "scribe_v1", source: "toonshift_words", units: { seconds: secs }, usd: Math.round((secs / 3600) * 0.4 * 1e5) / 1e5, basis: "list" } as any); return r.words; });
      words = await hear(await readFile(mp3));
    } catch (e: any) { log(`[toonshift] words not heard ${JSON.stringify({ asset: id, error: String(e?.message ?? e).slice(0, 120) })}`); }
    const turns = turnsOf(words);
    // what the watching model sees: small, with its sound, only the camera box on a game stream
    const gw = W >= H ? 320 : 180, gh = W >= H ? 180 : 320, gray = cam ? null : await command(ff, ["-v", "error", "-nostdin", "-i", part, "-an", "-vf", `fps=${Math.min(2, 24 / secs).toFixed(3)},scale=${gw}:${gh}:flags=area,format=gray`, "-f", "rawvideo", "-"]).catch(() => null);
    const inside = gray ? insideOf(gray, gw, gh) : null, area = cam ?? inside;
    // (`jumps` also holds the softer changes of picture: a cut-out must never cross one, see sameShot)
    const jumps = [...String(await command(ff, ["-v", "error", "-nostdin", "-i", part, "-an", "-vf", "select='gt(scene,0.1)',metadata=print:key=lavfi.scene_score:file=-", "-f", "null", "-"]).catch(() => "")).matchAll(/pts_time:([\d.]+)[\s\S]*?scene_score=([\d.]+)/g)].map((m) => ({ t: r2(Number(m[1])), score: Number(m[2]) }));
    const cuts = jumps.filter((j) => j.score > 0.24 && j.t > 0.2).map((j) => j.t).slice(0, 60);
    const px = area ? cropOf([area.x, area.y, area.w, area.h], W, H, 0) : null, only = px ? `crop=${px[2]}:${px[3]}:${px[0]}:${px[1]},` : "", small = F("small.mp4");
    await command(ff, ["-v", "error", "-nostdin", "-y", "-i", part, "-vf", `${only}scale='if(gt(iw,ih),-2,480)':'if(gt(iw,ih),480,-2)'`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "28", "-c:a", "aac", "-b:a", "64k", "-ac", "1", "-movflags", "+faststart", small], undefined, 120_000).catch(() => undefined);
    const n = await size(small);
    if (!n || n > ANIME_REF_LIMITS.inline_bytes) throw new ShortsError("toon_clip", "That clip could not be read. Try a shorter part of it.", 422);
    const seen = await look(d, u, [{ type: "text", text: TOON_READER(secs, turns) }, { type: "video_url", video_url: { url: `data:video/mp4;base64,${(await readFile(small)).toString("base64")}` } }], "people", TOON_SCHEMA, "toonshift_people");
    if (!Array.isArray(seen?.people)) throw new ShortsError("toon_unread", "That clip could not be read right now. Try again in a minute; nothing was charged.", 502, true);
    if (seen.sexual === true) throw new ShortsError("toon_refused", "This clip shows something we do not draw. Use another one.", 422);
    const everyone = (seen.people as any[]).slice(0, TOON_LIMITS.people).filter((p) => plain(p?.role, 80) && plain(p?.looks, 40)), listed = everyone.filter((p) => p.under_18 !== true), minors = everyone.length - listed.length;
    if (!listed.length) throw minors ? new ShortsError("toon_minor", "The people in this clip look under 18, so we cannot draw them. Use a clip of adults.", 422)
      : new ShortsError("toon_nobody", seen.animated === true ? "This clip is already animated. Copy it with UTSUSHI instead." : "We could not find a person in this clip. Use one where someone can be seen.", 422);

    // each person's clearest frame, picked on stills; the watching model's own second and box when the pick fails
    const times = pickTimes(secs, listed.map((p) => Number(p.at) || 0)), stills: Array<{ t: number; f: string }> = [];
    for (const [k, t] of times.entries()) { const f = F(`still-${k}.jpg`); await command(ff, ["-v", "error", "-nostdin", "-y", "-ss", String(t), "-i", small, "-frames:v", "1", "-q:v", "3", f]).catch(() => undefined); if (await size(f)) stills.push({ t, f }); }
    const content: any[] = [{ type: "text", text: TOON_PICKER(stills.length, listed.map((p, i) => `${i + 1}. ${plain(p.role, 80)}: ${plain(p.looks, 300)}`).join("\n")) }];
    for (const [k, s] of stills.entries()) content.push({ type: "text", text: `Frame ${k + 1}` }, { type: "image_url", image_url: { url: `data:image/jpeg;base64,${(await readFile(s.f)).toString("base64")}` } });
    const picks = stills.length > 1 ? viewsFrom(await look(d, u, content, "picks", PICK_SCHEMA, "toonshift_pick"), stills.map((s) => s.t), listed.length) : listed.map(() => []);

    const speakers = [...new Set(turns.map((t) => t.speaker))], taken = new Set<string>(), people: ToonPerson[] = [], voiceOf = new Map<string, number>();
    for (const [i, p] of listed.entries()) {
      const at = picks[i][0]?.at ?? Math.min(Math.max(0, secs - 0.1), Math.max(0, Number(p.at) || 0));
      // the sharpest cut-out around a moment
      const cutOut = async (at: number, inCam: Box, tag: string) => {
      // (a box read inside the camera box or the bands, put back onto the whole frame)
      const box: Box = area ? [area.x + inCam[0] * area.w, area.y + inCam[1] * area.h, inCam[2] * area.w, inCam[3] * area.h] : inCam;
      let best: { f: string; score: number; at: number } | null = null;
      for (const [k, t] of sameShot(at, jumps.map((j) => j.t), secs).entries()) {
        const f = F(`${tag}-${k}.jpg`); let [x, y, w, h] = cropOf(box, W, H, cam ? 0.01 : 0.04);
        if (px) { const X = Math.max(x, px[0]), Y = Math.max(y, px[1]); w = Math.floor((Math.min(x + w, px[0] + px[2]) - X) / 2) * 2; h = Math.floor((Math.min(y + h, px[1] + px[3]) - Y) / 2) * 2; x = X; y = Y; } // never any of the game or a band
        await command(ff, ["-v", "error", "-nostdin", "-y", "-ss", String(t), "-i", part, "-frames:v", "1", "-vf", `crop=${w}:${h}:${x}:${y}${h < 900 ? ",scale=-2:900:flags=lanczos" : ""}`, "-q:v", "2", f]).catch(() => undefined);
        if (!(await size(f))) continue; const score = await (d.sharpness ?? sharpnessOf)(f); if (!best || score > best.score) best = { f, score, at: t };
      }
      return best ? { ...best, box } : null; };
      const best = await cutOut(at, picks[i][0]?.box ?? copyBox(p.box), `p${i}`); if (!best) continue;
      const more: string[] = []; for (const [k, v] of picks[i].slice(1).entries()) { const x = await cutOut(v.at, v.box, `p${i}v${k}`); if (x) more.push(x.f); }
      // their voice: the parts where nobody else talks
      const speaker = speakers.find((s) => s === String(p.voice ?? "") && !taken.has(s)) ?? null, alone = speaker ? aloneParts(turns, speaker) : [], talk_s = total(alone); if (speaker) taken.add(speaker);
      const base = `${u}/toonshift/${id}/${Math.round(from * 100)}-${Math.round(to * 100)}/p${i + 1}`; let voice_key: string | null = null;
      if (talk_s >= TOON_LIMITS.voice_least_s) try {
        const v = F(`p${i}-voice.mp3`); await command(ff, ["-v", "error", "-nostdin", "-y", "-i", part, "-vn", "-af", `aselect='${alone.map(([s, e]) => `between(t,${s},${e})`).join("+")}',asetpts=N/SR/TB`, "-ac", "1", "-ar", "44100", "-c:a", "libmp3lame", "-b:a", "160k", v]);
        const up = await sb.storage.from("studio-outputs").upload(`${base}-voice.mp3`, await readFile(v), { contentType: "audio/mpeg", upsert: true }); if (up.error) throw up.error; voice_key = `${base}-voice.mp3`;
      } catch (e: any) { log(`[toonshift] voice not cut ${JSON.stringify({ asset: id, person: i, error: String(e?.message ?? e).slice(0, 120) })}`); }
      const bytes = await readFile(best.f), asset_id = randomUUID(), object_key = `${u}/${asset_id}.jpg`, crop_key = `${base}.jpg`;
      for (const [bucket, k] of [["studio-uploads", object_key], ["studio-outputs", crop_key]] as const) { const up = await sb.storage.from(bucket).upload(k, bytes, { contentType: "image/jpeg", upsert: true }); if (up.error) throw up.error; }
      // (the other cut-outs lie beside the first and are named on its row: studio-anime-photo.ts draws from all of them)
      const extra: Array<{ up: string; out: string }> = [];
      for (const [k, f] of more.entries()) { const b = await readFile(f), x = { up: `${u}/${asset_id}-v${k + 2}.jpg`, out: `${base}-v${k + 2}.jpg` }; let ok = true;
        for (const [bucket, key] of [["studio-uploads", x.up], ["studio-outputs", x.out]] as const) { const up = await sb.storage.from(bucket).upload(key, b, { contentType: "image/jpeg", upsert: true }); if (up.error) ok = false; } if (ok) extra.push(x); }
      const role = plain(p.role, 80);
      const ins = await sb.from("studio_assets").insert({ id: asset_id, user_id: u, kind: "image", name: `${role.replace(/[^\p{L}\p{N} -]/gu, "").slice(0, 50) || "Person"}.jpg`, object_key, bytes: bytes.length, status: "ready", probe: { poster_key: crop_key, toonshift_of: id, ...(extra.length ? { views: extra.map((x) => x.up) } : {}) } });
      if (ins.error) throw ins.error;
      if (speaker) voiceOf.set(speaker, people.length);
      people.push({ role, looks: plain(p.looks, 500), does: plain(p.does, 240), ...(plain(p.sounds, 200) ? { sounds: plain(p.sounds, 200) } : {}), face: FACES.find((f) => f === p.face) ?? "clear", at: best.at, box: best.box, crop_key, asset_id, ...(extra.length ? { view_keys: extra.map((x) => x.out) } : {}), talk_s, voice_key });
    }
    if (!people.length) throw new ShortsError("toon_nobody", "Nobody could be cut out of this clip. Use one where a face can be seen.", 422);
    const base = { v: 1 as const, asset_id: id, from, to, clip_s: r2(clip_s), shape: (W >= H ? "16:9" : "9:16") as "16:9" | "9:16", ratio: r2(((area?.w ?? 1) * W) / Math.max(1, (area?.h ?? 1) * H)), cam, inside, cuts, animated: seen.animated === true, story: plain(seen.story, 500), place: plain(seen.place, 300), captions: seen.captions === true, words: plain(turns.map((t) => t.text).join(" "), 1200), lines: linesOf(words, (s) => voiceOf.get(s) ?? null), said: words.map((w) => ({ t: w.text, a: r2(w.start), b: r2(w.end) })), minors, people };
    const read: ToonRead = { ...base, notes: toonNotes(base) };
    // (the row read again: a cut list or a poster may have been written to it while the clip was watched)
    const fresh = await sb.from("studio_assets").select("probe").eq("id", id).eq("user_id", u).maybeSingle();
    const w = await sb.from("studio_assets").update({ probe: { ...((fresh.data as any)?.probe ?? row.probe ?? {}), toonshift: read } }).eq("id", id).eq("user_id", u);
    if (w.error) log(`[toonshift] read not kept ${JSON.stringify({ asset: id })}`);
    log(`[toonshift] clip read ${JSON.stringify({ asset: id, seconds: secs, cam: !!cam, voices: speakers.length, minors, people: people.map((p) => ({ face: p.face, frames: 1 + (p.view_keys?.length ?? 0), talk_s: p.talk_s, voice: !!p.voice_key })) })}`);
    return read;
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}

// ---------------------------------------------------------------------------------------------------
// What a clip becomes: always a one-off film (studio-anime-episode.ts) with the clip's people as its cast, made by the
// live anime engine from words, plus what only real people need. (Owner, Dec 23 2026: "I just want tune shift to be
// properly done the same way we have Sakai and Utsushi"; the clip repainted second by second was "AI slop".)
//   same  the clip itself staged again as anime: its lines, in its place, on its own recording
//   after the real clip plays, its last frame bleeds into a drawing, and a new story starts there
//   new   a new story anywhere
// ---------------------------------------------------------------------------------------------------
/** What is added to the film's own price, at our cost (measured Dec 23 2026). `lead`: the real clip's last frame drawn,
 *  sometimes twice, with its checks ($0.05 to $0.09). `open`: the first picture drawn from the people's own stills
 *  ($0.03, one in three twice). `real`: the take put on the clip's recording (two separations, one hearing). */
export const TOON_USD = { lead: 0.1, open: 0.04, real: 0.03, /** the real clip shown before the change, at most */ lead_max_s: 15, /** the shortest film */ least_s: 10 } as const;
export const toonExtraUsd = (kind: ToonFilm["kind"], talks: boolean) => (kind === "after" ? TOON_USD.lead : TOON_USD.open + (kind === "same" && talks ? TOON_USD.real : 0));
/** How long the clip staged again is filmed (whole seconds); it comes out as long as the clip's own recording. */
export const toonSameSeconds = (r: Pick<ToonRead, "from" | "to">) => Math.max(TOON_USD.least_s, Math.ceil(r.to - r.from - 0.05));
/** What the page adds to a film's price before anything is made. */
export const toonPrices = (r: ToonRead, floor: number) => ({ extra: { same: creditsForCost(toonExtraUsd("same", r.said.length > 0), floor), after: creditsForCost(toonExtraUsd("after", true), floor), new: creditsForCost(toonExtraUsd("new", true), floor) },
  same_s: toonSameSeconds(r), talks: r.said.length > 0, lead_s: Math.min(TOON_USD.lead_max_s, r2(r.to - r.from)), /** one person drawn, in one look */ person: photoPrices(floor)[0] });

/** `said`: "same" only, what the recording says (the clip may be read again for another part later). */
export type ToonFilm = { kind: "same" | "after" | "new"; asset_id: string; from: number; to: number; look: string; said?: ToonRead["said"] };
/** Refused for a film with real people in it, over the studio's own screen. Fights, falls and comedy are fine. */
const REAL_PEOPLE_RE = /(^|[^a-z])(kiss\w*|make out|making out|undress\w*|strip(s|ped|ping)?( (him|her|them)(self|selves)?)?( off| naked)|strips? for|striptease|topless|bikini|underwear|twerk\w*|seduc\w*|orgasm|rape\w*|molest\w*|grop(e|es|ed|ing)|hang(s|ed)? (him|her|them)self|lynch\w*|gas chamber|nazi|slave|pee(s|d|ing)? on|poop\w*|urinat\w*|defecat\w*|overdos\w*|snort\w*|inject\w* (heroin|drugs)|wife beater|beat(s|ing)? (his|her) (wife|girlfriend|kid|child))(?![a-z])/i;
export const screenRealPeople = (t: string): string | null => (REAL_PEOPLE_RE.test(String(t ?? "")) ? "These are real people, so nothing sexual, degrading or hateful. Fights, falls, powers and comedy are all fine. Say it another way." : null);
async function clipOf(sb: SupabaseClient, u: string, id: string): Promise<{ row: any; read: ToonRead }> {
  const gone = () => new ShortsError("toon_clip", "That clip is not in your library. Add it again.", 404); if (!UUID_RE.test(id)) throw gone();
  const a = await sb.from("studio_assets").select("id,kind,object_key,status,probe").eq("id", id).eq("user_id", u).maybeSingle(); if (a.error) throw a.error;
  const row: any = a.data; if (!row || row.status !== "ready" || row.kind !== "video") throw gone();
  if (row.probe?.toonshift?.v !== 1) throw new ShortsError("toon_unread", "Let us look at the clip first.", 409);
  return { row, read: row.probe.toonshift };
}
/** What the writer is told about the clip. `names`: the cast's own name for each of the clip's people, by their place. */
export function toonWriterWords(kind: ToonFilm["kind"], r: Pick<ToonRead, "place" | "story" | "words" | "people"> & Partial<Pick<ToonRead, "lines" | "from" | "to">>, names: Array<{ id: string; name: string } | null> = []): string {
  const known = r.people.map((p, i) => (names[i] ? `id ${names[i]!.id} is ${p.role}` : null)).filter(Boolean).join("; ");
  if (kind === "same") return sameWords(r, known, names);
  return [
    known ? `Who is who: ${known}.` : "",
    "THE CHARACTERS ARE REAL PEOPLE from the person's own clip, drawn as animation. Wild action, powers, falls and comedy are welcome; nobody is ever undressed, sexual, humiliated for who they are, or seen badly hurt.",
    `How they act in the clip (keep it: it is why people know them): ${r.people.map((p) => `${p.role}: ${p.does}`).join(" ").slice(0, 700)}`,
    r.people.some((p) => p.sounds) ? `How they SOUND in the clip (each one's cast \`voice\` says exactly this, in your 8 to 16 words): ${r.people.filter((p) => p.sounds).map((p) => `${p.role}: ${p.sounds}`).join(" ").slice(0, 700)}` : "",
    // (the first film of the owner's own clip, Dec 23 2026: the winner fired the last attack for 0.3 s and the rest of it was
    //  the loser under the beam; and at night both faces came out much darker than they are)
    "THE WINNING BLOW is the WINNER'S moment: one beat close on their face and hands, large in the frame, as they gather it and let it go, their expression readable; only then the blow landing on the other. The camera is never on the loser alone while the winner's attack plays.",
    "WHEN THEY TRADE BLOWS the camera stays on ONE side of them (no orbit, no crossing over): each keeps their own side of the frame, both large and seen from the waist up, and it is one clear hit at a time, written in order: who strikes, how the other blocks or takes it, who answers.",
    "WHOEVER LOSES is a real person too: at the end they are seen once more with their face clear, worn out but fine (sitting up, catching their breath), with a look or a short line of respect or humour. Never left as a body in the background.",
    "THEIR FACES READ TRUE in every light: in each close-up a clear, neutral light falls on the face (also at night: the moon, a sign, their own power), so skin is as light or dark as in their `look`, never sunk in shadow or tinted all over by a coloured glow.",
    kind === "after" ? [
      `THE FILM STARTS ON A GIVEN PICTURE: the last frame of the real clip, which has just turned into this animation. The place: ${r.place} What was going on: ${r.story}${r.words ? ` The last thing said: "${r.words.slice(-220)}"` : ""}`,
      "Everything above has just been SEEN by the viewer and is over: never play any of it again, no gesture, prop or line from it, and never describe it as a beat. The FIRST beat opens on that picture, in that exact place, them where they were, the camera still, and within its first second what the person wants already begins: something they notice, or that hits them. It grows out of that place in one physical, visible way (a door flies open, the floor gives, someone is grabbed and thrown): never a jump to another place that nobody saw happen. If the person names another place, show how they get there. Do not explain the change into animation and do not repeat the clip's lines." ].join("\n")
      : "The clip only says who they are and how they act: the film is a new story, in the place the person wants.",
  ].filter(Boolean).join("\n");
}
/** The clip staged again (the owner's car clip, Dec 23 2026: "honestly turned out great"): the same moment, place and words,
 *  with the camera and the acting an anime director would give it. */
function sameWords(r: Pick<ToonRead, "place" | "story" | "people"> & Partial<Pick<ToonRead, "lines" | "from" | "to">>, known: string, names: Array<{ id: string } | null>): string {
  const lines = r.lines ?? [], who = (l: ToonLine) => (l.who != null && names[l.who] ? `id ${names[l.who]!.id}` : l.who != null && r.people[l.who] ? r.people[l.who].role : "whoever of them fits");
  return [
    "THIS FILM IS A REAL CLIP, STAGED AGAIN AS ANIME. What happened, where, between whom and every word said stay; the camera and the acting become an anime director's. This replaces THE STORY, THE RHYTHM, WORDS and LANGUAGE rules above: there is no fight unless the clip has one, no new event, no new place, no new person, no other time of day.",
    `Who is who: ${known || r.people.map((p) => p.role).join("; ")}. Where: ${r.place} What happens: ${r.story}`,
    `How they act (push it further, never against it): ${r.people.map((p) => `${p.role}: ${p.does}`).join(" ").slice(0, 700)}`,
    "`world`, `places`: that one real place, seen from the angles the shots need, at its own time of day, painted as richly as a film: a plain lamp or camera light becomes the light a painter would give that place at that hour (a car at night: coloured signs and street lamps glowing soft through the windows, amber on the faces, deep teal shadow). Say the light once, in `world`, never again in every beat, and never write a camera, a phone or a camera light into the scene. Everyone keeps their own side of the frame (say LEFT or RIGHT in each beat with two people), and holds or sits at only what the clip shows. No microphone, caption or logo.",
    "THE STAGING, what makes it anime and not a filmed talk: EVERY line gets its own shot (two lines under a second each, said by one person, may share one: write `same shot` as the second one's camera), and neighbouring shots differ in size and angle: a low angle from the table or dashboard with a wide lens, an extreme close-up from just under the chin, a tilted two-shot, a crash zoom into the eyes with speed lines, a symmetrical slow push in. Faces act BIG and exactly: brows, eyes that narrow or widen, a grin that takes over the face, a finger at the lens, a hand on the heart; someone who quotes another person plays them. Light follows the feeling for a beat (a golden ray on a holy boast) and comes back. Whoever is not talking reacts in one small clear way. The funniest or strongest line gets the boldest shot; where the clip falls silent, HOLD it: a dead still close-up, only the eyes move.",
    lines.length ? [
      `THE LINES, all of them, in this order, exactly these words in the language they are in (never translated, corrected, shortened, joined, split or added to: the clip's own recording plays over the film). One beat for each line, holding that whole line; beats without a line go only where there is silence. A line's beat starts within 0.3 s of the time given and lasts at least as long as the line; the speaker's face is on screen, large, mouth seen.`,
      ...lines.map((l, i) => `${i + 1}. ${l.from.toFixed(1)}-${l.to.toFixed(1)} s, ${who(l)}: "${l.text}"`) ].join("\n")
      : "NOBODY TALKS in the clip: every `line` is null; the film lives on what they do and on sound.",
    r.people.some((p) => p.sounds) ? `How they SOUND (each one's cast \`voice\` says exactly this, in 8 to 16 words): ${r.people.filter((p) => p.sounds).map((p) => `${p.role}: ${p.sounds}`).join(" ").slice(0, 700)}` : "",
    "THEY ARE REAL PEOPLE: nobody is undressed, sexual, humiliated for who they are, or hurt. `world` also says, once: faces are always evenly and clearly lit, skin in its real colour, the lenses of glasses clear.",
  ].filter(Boolean).join("\n");
}
const bare = (t: string) => t.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "");
/** The written lines held to the clip's: each one there, in order, and then made exactly it (its words and who says it).
 *  What is wrong, for the writer; nothing is changed then. Pure but for `beats`. */
export function sayExactly(beats: Array<{ line?: { who: string; text: string } }>, lines: ToonLine[], names: Array<{ id: string } | null>): string[] {
  const at = beats.filter((b) => b.line);
  if (at.length !== lines.length) return [`the film has ${at.length} lines and the clip has ${lines.length}: one beat for each line of the clip, in order, whole, and no other line`];
  const wrong = lines.map((l, i) => { const a = bare(l.text), b = bare(at[i].line!.text); return a === b || (a.length > 6 && (a.startsWith(b.slice(0, Math.ceil(a.length * 0.8))) && b.length >= a.length * 0.8)) ? null : `line ${i + 1} must be "${l.text}"`; }).filter(Boolean) as string[];
  if (wrong.length) return wrong.slice(0, 4);
  lines.forEach((l, i) => { at[i].line = { ...at[i].line!, text: l.text, ...(l.who != null && names[l.who] ? { who: names[l.who]!.id } : {}) }; });
  return [];
}

/** `toon` { kind, asset_id, look, consent } sent with a one-off film's words: what is kept with it, and the writer's part. */
export type ToonMember = { id: string; name: string; photo?: { asset_id: string; more?: string[] } | null };
export type ToonPlan = { keep: ToonFilm; words: string; /** the clip staged again: its length, its lines, whether anyone talks */ same: { seconds: number; talks: boolean; check: (beats: any[]) => string[] } | null; /** what each character is called in the clip */ roles: Record<string, string> };
/** `who`: [{ index, id }], which character plays which of the clip's people; without it, the one drawn from their cut-out. */
export async function toonFilmOf(sb: SupabaseClient, u: string, raw: any, text: string, cast: ToonMember[] = []): Promise<ToonPlan> {
  const kind = (["same", "after", "new"] as const).find((k) => k === raw?.kind); if (!kind) throw new ShortsError("toon_kind", "Pick what happens to your clip.", 400);
  if (raw?.consent !== true) throw new ShortsError("toon_consent", "Tick that this is you, or that you may use this clip and the people in it.", 400);
  const look = animeStyleOf(raw?.look); if (!look) throw new ShortsError("anime_style", "Pick a look for your clip.", 400);
  const no = screenRealPeople(text); if (no) throw new ShortsError("anime_refused", no, 422);
  const { read } = await clipOf(sb, u, String(raw?.asset_id ?? "")), who: any[] = Array.isArray(raw?.who) ? raw.who : [];
  const names = read.people.map((p, i) => cast.find((c) => c.id === String(who.find((w) => Number(w?.index) === i)?.id ?? "")) ?? cast.find((c) => c.photo?.asset_id === p.asset_id) ?? null);
  // (a line said by someone who is not drawn would be put in somebody else's mouth)
  if (kind === "same") { const out = read.people.find((_p, i) => !names[i] && read.lines.some((l) => l.who === i)); if (out) throw new ShortsError("toon_speaker", `${out.role.replace(/^./, (c) => c.toUpperCase())} talks in this clip, so they have to be in it. Bring them back, or pick another part.`, 400); }
  return { keep: { kind, asset_id: read.asset_id, from: read.from, to: read.to, look: look.id, ...(kind === "same" && read.said.length ? { said: read.said } : {}) }, words: toonWriterWords(kind, read, names), roles: Object.fromEntries(read.people.flatMap((p, i) => (names[i] ? [[names[i]!.id, p.role]] : []))),
    same: kind === "same" ? { seconds: toonSameSeconds(read), talks: read.lines.length > 0, check: (beats) => sayExactly(beats, read.lines, names) } : null };
}
/** What the worker needs over the film itself (kage-motion worker/toonshift-lead.ts, worker/toonshift-real.ts): the real
 *  part that plays first, or whose stills the first picture is drawn from, and the recording the film goes on. */
export async function toonOrder(sb: SupabaseClient, u: string, t: ToonFilm | undefined, cast: ToonMember[], drawn: Array<{ id: string; label: string; look: string; person?: boolean }>) {
  if (!t) return null;
  const { row, read } = await clipOf(sb, u, t.asset_id), style = animeStyleOf(t.look); if (!style) throw new ShortsError("anime_style", "Pick a look for your clip.", 400);
  const look = { id: style.id, name: style.name, sheet: style.sheet }, clip_key = String(row.object_key), usd = toonExtraUsd(t.kind, !!t.said?.length);
  if (t.kind === "after") { const from = Math.max(t.from, t.to - TOON_USD.lead_max_s), box = read.cam ?? read.inside;
    return { usd, extra: { toon: t.kind, lead: { asset_id: t.asset_id, clip_key, from: r2(from), seconds: r2(t.to - from), box: box ? { x: box.x, y: box.y, w: box.w, h: box.h } : null, bands: !read.cam && !!read.inside, captions: read.captions, look, people: drawn.filter((c) => c.person).map((c) => `${c.label}: ${c.look}`) } } }; }
  // two pictures of each: the one they were drawn from, then one the person added, or another moment of the clip
  const ids = [...new Set(cast.flatMap((c) => (c.photo ? [c.photo.asset_id, ...(c.photo.more ?? [])] : [])))], got = ids.length ? await sb.from("studio_assets").select("id,object_key,status,probe").eq("user_id", u).in("id", ids) : { data: [], error: null }; if (got.error) throw got.error;
  const of = (id?: string) => ((got.data ?? []) as any[]).find((a) => a.id === id && a.status === "ready");
  const people = cast.map((c) => { const a = of(c.photo?.asset_id), more = (c.photo?.more ?? []).map((x) => of(x)?.object_key).filter(Boolean) as string[]; return { id: c.id, keys: [a?.object_key, ...more, ...((a?.probe?.views ?? []) as string[])].filter(Boolean).slice(0, 2) as string[] }; }).filter((p) => p.keys.length);
  return { usd, extra: { toon: t.kind, ...(people.length ? { opening: { look, people } } : {}), ...(t.kind === "same" && t.said?.length ? { real: { clip_key, from: t.from, seconds: r2(t.to - t.from), words: t.said } } : {}) } };
}

/** The read, for the page: cut-outs and voices as signed links (an hour), no storage keys. */
export async function toonForPage(sb: SupabaseClient, r: ToonRead) {
  const sign = async (k: string | null) => (k ? (await sb.storage.from("studio-outputs").createSignedUrl(k, 3600)).data?.signedUrl ?? null : null);
  const { people, words: _w, cuts: _c, inside: _i, lines: _l, said: _s, ...rest } = r;
  return { ...rest, people: await Promise.all(people.map(async ({ crop_key, voice_key, view_keys, box: _b, ...p }, index) => ({ index, ...p, crop_url: await sign(crop_key), views: (await Promise.all((view_keys ?? []).map(sign))).filter(Boolean), voice_url: await sign(voice_key) }))) };
}
