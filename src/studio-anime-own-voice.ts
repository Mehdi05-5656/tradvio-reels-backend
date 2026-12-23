// "Their own voice for their character" (owner, Dec 22 2026): the person adds a clip of someone talking, and the
// character they made speaks in that voice in every film. For characters the person added; a named character from a show
// keeps the engine's voice.
//
// How a film gets it (kage-motion worker/anime-own-voice.ts): Kling cannot hear a clip, so it acts the line in a voice
// told in words, then the clip's voice is copied onto the acting. The words are written here by a model that listens;
// the person is never asked to describe a voice. Measured Dec 22 2026: 0.79-0.82 on a voiceprint whose real match is
// 0.86-0.88 and whose strangers are 0.41 at most.
//
// What is asked of the clip is shown beside the button and never blocks (memory inform-dont-block): a clip that is
// short, noisy or has music is taken, with what is wrong said at once. Only a clip with nobody talking, or a child, is
// refused. The page sends the sound itself (decoded and cut to 45 s in the browser), never the video around it.
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readShow, writeCast, type CastMember, type Show } from "./studio-cartoon.js";
import { ShortsError, type ShortsDeps } from "./studio-shorts.js";
import { falPoll, falSubmit } from "./studio-fal.js";
import { recordCost } from "./studio-costs.js";
import { command } from "./video-render.js";

type Env = Record<string, string | undefined>;
export const OWN_VOICE_LIMITS = { /** the page sends at most this */ send_s: 45, good_min_s: 10, good_max_s: 30, /** talking a copy needs at the least (Dec 23 2026: one second, said over a few times, came out 7 of 10 like the person; the engine's own voice 4) */ least_s: 0.4, /** a shorter one is repeated to about this */ fill_s: 6, bytes_max: 9 * 1024 * 1024, per_hour: 12, describe_max: 190 };
/** What the page shows beside the button. */
export const OWN_VOICE_ASKS = ["10 to 30 seconds of talking", "One person, nobody else", "No music behind it", "A quiet room, close to the mic"];
export type OwnVoice = { key: string; /** a line said by it, to hear before a film */ sample_key: string | null; seconds: number; describe: string; sex: "female" | "male" | null; notes: string[]; permission_at: string; made_at: string };
export const ownVoiceOf = (m: unknown): OwnVoice | null => ((m as any)?.own_voice?.key ? (m as any).own_voice as OwnVoice : null);
/** Characters the person added themselves: not a named one from a show, a film or a game. */
export const mayOwnVoice = (m: Pick<CastMember, "fan">) => !m.fan;

const HZ = 24000, FRAME = 480; // 20 ms
export type Heard = { seconds: number; /** of talking */ talk: number; peak: number; clipped: number; /** talking over the quiet between words, in dB */ clear_db: number; /** the talking with long gaps closed up, at most 30 s */ kept: Float32Array };
/** What a clip holds, measured: how much talking, how loud over its background, whether it is distorted. Pure. */
export function measureVoice(d: Float32Array): Heard {
  const n = Math.floor(d.length / FRAME), e = new Float32Array(n); let peak = 0, over = 0;
  for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > peak) peak = a; if (a > 0.985) over++; }
  for (let i = 0; i < n; i++) { let s = 0; for (let j = i * FRAME; j < (i + 1) * FRAME; j++) s += d[j] * d[j]; e[i] = Math.sqrt(s / FRAME); }
  const sorted = Float32Array.from(e).sort(), at = (q: number) => sorted[Math.min(n - 1, Math.floor(n * q))] ?? 0, loud = at(0.9), quiet = Math.max(at(0.08), 1e-5);
  const line = Math.max(loud * 0.1, Math.min(quiet * 2.5, loud * 0.5), 0.002), on = Array.from(e, (x) => x > line);
  // a word's soft edges belong to it: 120 ms each side; a gap over 0.4 s is closed to 0.4 s
  const wide = on.map((_x, i) => on.slice(Math.max(0, i - 6), i + 7).some(Boolean)), parts: Float32Array[] = []; let gap = 0, len = 0;
  for (let i = 0; i < n && len < 30 * HZ; i++) { gap = wide[i] ? 0 : gap + 1; if (gap <= 20 && (len || wide[i])) { parts.push(d.subarray(i * FRAME, (i + 1) * FRAME)); len += FRAME; } }
  const kept = new Float32Array(len); let k = 0; for (const p of parts) { kept.set(p, k); k += p.length; }
  return { seconds: d.length / HZ, talk: on.filter(Boolean).length * FRAME / HZ, peak, clipped: d.length ? over / d.length : 0, clear_db: 20 * Math.log10(Math.max(loud, 1e-6) / quiet), kept };
}

/** A very short clip said over again, with a breath between, until the copy engine has enough to hold on to. Pure. */
export function filled(d: Float32Array): Float32Array {
  if (!d.length || d.length >= 3 * HZ) return d;
  const step = d.length + Math.round(0.15 * HZ), n = Math.ceil(OWN_VOICE_LIMITS.fill_s * HZ / step), out = new Float32Array(n * step); for (let i = 0; i < n; i++) out.set(d, i * step); return out;
}

export const VOICE_LISTENER = [
  "Listen to this recording. It will be used as the voice of an animated character. Answer with the form only, and never say who the person might be.",
  "`talking`: someone speaks clearly enough for their voice to be known again. `child`: the main voice is a child's or sounds under 16. `speakers`: how many different people speak. `music`: music or singing can be heard. `noise`: \"none\", \"some\" (it can be heard) or \"loud\" (it competes with the voice). `echo`: the room echoes or it sounds far from the microphone.",
  "`sex`: \"female\", \"male\" or \"unclear\", as the voice sounds. `accent`: the accent in one or two words (\"Australian\", \"Southern American\", \"French\"), empty for a general American one or when unsure.",
  "`voice`: how the main voice SOUNDS, for a video engine that cannot hear it, 14 to 24 words: gender and age range, pitch, accent, texture, pace, energy. Never what is said, never a name.",
].join("\n");
const S = { type: "string" }, B = { type: "boolean" };
export const LISTENER_SCHEMA = { type: "object", additionalProperties: false, required: ["talking", "child", "speakers", "music", "noise", "echo", "sex", "accent", "voice"], properties: { talking: B, child: B, speakers: { type: "integer" }, music: B, noise: { type: "string", enum: ["none", "some", "loud"] }, echo: B, sex: { type: "string", enum: ["female", "male", "unclear"] }, accent: S, voice: S } };
export type Listened = { talking: boolean; child: boolean; speakers: number; music: boolean; noise: "none" | "some" | "loud"; echo: boolean; sex: "female" | "male" | "unclear"; accent: string; voice: string };
const LISTEN_MODEL = "google/gemini-3-flash-preview", OPENROUTER = "https://fal.run/openrouter/router/openai/v1/chat/completions";

/** What is said about a clip the moment it is added. Nothing here stops the person. */
export function voiceNotes(h: Pick<Heard, "talk" | "clipped" | "clear_db" | "peak">, l: Listened | null): string[] {
  return [
    h.talk < OWN_VOICE_LIMITS.good_min_s ? h.talk < 2.5 ? "Only a second or two of talking, so the copy is rough. 10 seconds or more will sound much closer." : `Only ${Math.round(h.talk)} seconds of talking. 10 or more will sound closer.` : null,
    l && l.speakers > 1 ? "More than one person talks in it, so the voices may mix. Use a part with one person." : null,
    l?.music ? "There is music behind the voice, and some of it can end up in the copy." : null,
    l?.noise === "loud" || (l?.noise !== "none" && h.clear_db < 14) ? "There is a lot of noise behind the voice. A quiet room will sound closer." : null,
    l?.echo ? "It sounds far from the mic or echoes. Hold the phone closer." : null,
    h.clipped > 0.002 ? "The recording is distorted because it was too loud. Record it a little quieter." : null,
    h.peak < 0.05 ? "The recording is very quiet. Record it closer to the mic." : null,
  ].filter(Boolean) as string[];
}
const whole = (t: string, max: number) => { const x = t.replace(/\s+/g, " ").trim(); return x.length <= max ? x : x.slice(0, max).replace(/[\s,;]+\S*$/, ""); };

export type VoiceCopyDeps = ShortsDeps & { /** any sound file to 24 kHz mono samples; samples to an MP3 (tests give their own) */ decode?: (b: Buffer) => Promise<Float32Array>; encode?: (d: Float32Array) => Promise<Buffer>; toMp3?: (b: Buffer) => Promise<Buffer>; listen?: (mp3: Buffer) => Promise<Listened | null>; speak?: (text: string, l: Listened | null) => Promise<Buffer> };
async function inDir<T>(f: (dir: string) => Promise<T>): Promise<T> { const dir = await mkdtemp(join(tmpdir(), "anime-voice-")); try { return await f(dir); } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); } }
const FF = () => process.env.FFMPEG_PATH || "ffmpeg";
const decode = (b: Buffer) => inDir(async (dir) => { const f = join(dir, "in"); await writeFile(f, b); const o = await command(FF(), ["-v", "error", "-nostdin", "-t", String(OWN_VOICE_LIMITS.send_s), "-i", f, "-vn", "-ac", "1", "-ar", String(HZ), "-f", "f32le", "pipe:1"], undefined, 60_000); return new Float32Array(o.buffer.slice(o.byteOffset, o.byteOffset + o.byteLength - (o.byteLength % 4))); });
// rumble out, evened to a normal speaking level: what the copy is made from
const encode = (d: Float32Array) => inDir(async (dir) => { const f = join(dir, "v.f32"), out = join(dir, "v.mp3"); await writeFile(f, Buffer.from(d.buffer, d.byteOffset, d.byteLength)); await command(FF(), ["-v", "error", "-nostdin", "-y", "-f", "f32le", "-ar", String(HZ), "-ac", "1", "-i", f, "-af", "highpass=f=70,loudnorm=I=-18:TP=-2:LRA=9", "-ar", "44100", "-c:a", "libmp3lame", "-b:a", "160k", out], undefined, 60_000); return readFile(out); });
const toMp3 = (b: Buffer) => inDir(async (dir) => { const f = join(dir, "in"), out = join(dir, "o.mp3"); await writeFile(f, b); await command(FF(), ["-v", "error", "-nostdin", "-y", "-i", f, "-ac", "1", "-c:a", "libmp3lame", "-b:a", "160k", out], undefined, 60_000); return readFile(out); });

async function listen(d: ShortsDeps, u: string, mp3: Buffer): Promise<Listened | null> {
  const env = d.env ?? process.env, log = d.log ?? (() => undefined); if (!env.FAL_KEY) return null;
  for (let n = 1; n <= 2; n++) { try {
    const r = await (d.fetch ?? fetch)(OPENROUTER, { method: "POST", redirect: "error", signal: AbortSignal.timeout(45_000), headers: { authorization: `Key ${env.FAL_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ model: LISTEN_MODEL, temperature: 0, max_tokens: 3000, response_format: { type: "json_schema", json_schema: { name: "voice", strict: true, schema: LISTENER_SCHEMA } }, messages: [{ role: "user", content: [{ type: "text", text: VOICE_LISTENER }, { type: "input_audio", input_audio: { data: mp3.toString("base64"), format: "mp3" } }] }] }) });
    const j: any = await r.json().catch(() => null);
    if (j?.usage) recordCost({ user_id: u, tool: "anime", provider: "fal", product: `openrouter/${LISTEN_MODEL}`, source: "anime_own_voice", units: { input_tokens: Number(j.usage.prompt_tokens) || 0, output_tokens: Number(j.usage.completion_tokens) || 0, calls: 1 }, usd: Number(j.usage.cost) || 0.005, basis: j.usage.cost ? "metered" : "list" });
    const o = JSON.parse(String(j?.choices?.[0]?.message?.content ?? "")); if (typeof o?.talking === "boolean" && typeof o?.voice === "string") return o as Listened;
  } catch (e: any) { log(`[anime] voice not listened to ${JSON.stringify({ attempt: n, error: String(e?.message ?? e).slice(0, 120) })}`); } }
  return null;
}

/** The line a new voice says, in a stock voice of the same sex and accent before the copy (the copy keeps an accent from
 *  the speech it is put on, not from the clip: anime-rnd/irl, the Australian test). */
export const SAMPLE_LINE = "So this is me now? I look good. Give me one minute, and I will show you what I can really do.";
const STOCK = { male: "cjVigY5qzO86Huf0OWal", female: "EXAVITQu4vr4xnSDxMaL" };
async function speak(d: ShortsDeps, u: string, text: string, l: Listened | null): Promise<Buffer> {
  const { textToSpeech } = await import("./studio-eleven.js"), accent = String(l?.accent ?? "").replace(/[^\p{L} -]/gu, "").trim().slice(0, 30);
  const b = await textToSpeech(d as any, { voice_id: STOCK[l?.sex === "female" ? "female" : "male"], text: `${accent ? `[strong ${accent} accent] ` : ""}${text}`, model: "expressive" });
  recordCost({ user_id: u, tool: "anime", provider: "elevenlabs", product: "text-to-speech", source: "anime_own_voice", units: { characters: text.length }, usd: Math.round(text.length * 0.0001 * 1e4) / 1e4, basis: "list", note: "own voice sample" } as any);
  return b;
}
export const REVOICE_ENDPOINT = "fal-ai/chatterbox/speech-to-speech";

const asked = new Map<string, number[]>();
export const forgetOwnVoices = () => asked.clear();
/** The person's clip becomes a character's voice: checked, cleaned, listened to, and one line made with it to hear. */
export async function addOwnVoice(sb: SupabaseClient, d: VoiceCopyDeps, u: string, show: Show, memberId: string, raw: { audio: Buffer; permission: boolean }, now = Date.now()): Promise<Show> {
  const env = d.env ?? process.env, log = d.log ?? (() => undefined), fx = d.fetch ?? fetch, m = show.cast.find((c) => c.id === memberId);
  if (!m) throw new ShortsError("member_unknown", "That character is no longer in the show", 404);
  if (!mayOwnVoice(m)) throw new ShortsError("own_voice_named", `${m.name} is from a show, so ${m.name} keeps the voice the video engine gives. Your own characters can have any voice you have permission for.`, 400);
  if (!raw.permission) throw new ShortsError("own_voice_permission", "Tick that this is your voice, or that you have permission to use it.", 400);
  if (!raw.audio?.length) throw new ShortsError("own_voice_empty", "No sound arrived. Pick the clip again.", 400);
  if (raw.audio.length > OWN_VOICE_LIMITS.bytes_max) throw new ShortsError("own_voice_big", "That clip is too big. Use one under a minute.", 400);
  const recent = (asked.get(u) ?? []).filter((t) => now - t < 3600_000);
  if (recent.length >= OWN_VOICE_LIMITS.per_hour) throw new ShortsError("voices_many", "That is a lot of voices for one hour. Keep this one, or try again later.", 429);
  asked.set(u, [...recent, now]);
  let pcm: Float32Array; try { pcm = await (d.decode ?? decode)(raw.audio); } catch { throw new ShortsError("own_voice_unreadable", "That file has no sound we can read. Use an MP3, M4A, WAV or a video with talking.", 422); }
  const h = measureVoice(pcm);
  if (h.talk < OWN_VOICE_LIMITS.least_s) throw new ShortsError("own_voice_short", "We hear almost no talking in it. Use a clip where they talk for 10 seconds or more.", 422);
  const mp3 = await (d.encode ?? encode)(filled(h.kept)), l = await (d.listen ?? ((b: Buffer) => listen(d, u, b)))(mp3);
  if (l && !l.talking) throw new ShortsError("own_voice_none", "We could not hear anyone talking clearly in it. Try another clip.", 422);
  if (l?.child) throw new ShortsError("own_voice_child", "This sounds like a child. Use an adult's voice.", 422);
  const base = `${u}/anime-voice/${show.id}/${m.id}/${randomUUID()}`, key = `${base}.mp3`;
  const put = async (k: string, b: Buffer) => { const up = await sb.storage.from("studio-outputs").upload(k, b, { contentType: "audio/mpeg", upsert: true }); if (up.error) throw up.error; };
  const link = async (k: string) => { const s = await sb.storage.from("studio-outputs").createSignedUrl(k, 1800); if (s.error || !s.data?.signedUrl) throw s.error ?? new Error("no link"); return s.data.signedUrl; };
  await put(key, mp3);
  // the line to hear; a sample that does not come back never loses the voice
  let sample_key: string | null = null;
  try {
    const src = `${base}-line.mp3`; await put(src, await (d.speak ?? ((t: string, x: Listened | null) => speak(d, u, t, x)))(SAMPLE_LINE, l));
    const q = await falSubmit(fx, env, REVOICE_ENDPOINT, { source_audio_url: await link(src), target_voice_audio_url: await link(key) }), sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))), t0 = Date.now(); let res: any = null;
    for (;;) { if (Date.now() - t0 > 60_000) throw new Error("the copy took over a minute"); const r = await falPoll(fx, env, q); if (r.state === "done") { res = r.result; break; } await sleep(1500); }
    const url = res?.audio?.url ?? res?.url; if (!url) throw new Error("no copy came back"); const a = await fx(url); if (!a.ok) throw new Error(`copy download ${a.status}`);
    await put(`${base}-sample.mp3`, await (d.toMp3 ?? toMp3)(Buffer.from(await a.arrayBuffer()))); sample_key = `${base}-sample.mp3`;
    recordCost({ user_id: u, tool: "anime", provider: "fal", product: REVOICE_ENDPOINT, source: "anime_own_voice", units: { calls: 1 }, usd: 0.002, basis: "list", note: "own voice sample" } as any);
    void sb.storage.from("studio-outputs").remove([src]);
  } catch (e: any) { log(`[anime] own voice sample not made ${JSON.stringify({ member: m.id, error: String(e?.message ?? e).slice(0, 160) })}`); }
  const at = new Date(now).toISOString(), sex = l?.sex === "female" || l?.sex === "male" ? l.sex : null;
  const voice: OwnVoice = { key, sample_key, seconds: Math.round(h.talk), describe: whole(l?.voice ?? "", OWN_VOICE_LIMITS.describe_max) || "a natural adult voice, conversational, medium pace", sex, notes: voiceNotes(h, l), permission_at: at, made_at: at };
  const fresh = await readShow(sb, u, show.id, "anime"), had = ownVoiceOf(fresh.cast.find((c) => c.id === m.id));
  if (!fresh.cast.some((c) => c.id === m.id)) throw new ShortsError("member_unknown", "That character is no longer in the show", 404);
  const saved = await writeCast(sb, fresh, fresh.cast.map((c) => (c.id === m.id ? { ...c, own_voice: voice } : c)));
  if (had) await forgetClip(sb, u, had);
  log(`[anime] own voice added ${JSON.stringify({ show: show.id, member: m.id, talk: voice.seconds, sex, notes: voice.notes.length, sample: !!sample_key })}`);
  return saved;
}
/** Back to the engine's voice; the clip is deleted. */
export async function dropOwnVoice(sb: SupabaseClient, u: string, show: Show, memberId: string): Promise<Show> {
  const m = show.cast.find((c) => c.id === memberId), v = ownVoiceOf(m);
  if (!m) throw new ShortsError("member_unknown", "That character is no longer in the show", 404);
  if (!v) return show;
  const saved = await writeCast(sb, show, show.cast.map((c) => { if (c.id !== memberId) return c; const { own_voice: _o, ...rest } = c as any; return rest; }));
  await forgetClip(sb, u, v); return saved;
}
/** A clip nobody's character uses any more is deleted (a character copied into the one-off films shares its clip). */
export async function forgetClip(sb: SupabaseClient, u: string, v: OwnVoice): Promise<void> {
  try {
    const r = await sb.from("studio_shows").select("id,cast").eq("user_id", u).eq("state", "live").eq("studio", "anime"); if (r.error) throw r.error;
    if (((r.data ?? []) as any[]).some((s) => (Array.isArray(s.cast) ? s.cast : []).some((c: any) => c?.own_voice?.key === v.key))) return;
    await sb.storage.from("studio-outputs").remove([v.key, v.sample_key].filter(Boolean) as string[]);
  } catch (e: any) { console.log(`[anime] voice clip not deleted ${JSON.stringify({ error: String(e?.message ?? e).slice(0, 120) })}`); }
}
