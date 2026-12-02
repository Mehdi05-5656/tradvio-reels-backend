// Speech to text for Live Clips, by provider. ElevenLabs Scribe ($0.20 an hour) hears speakers and sounds (laughter,
// music), which the framing and the cut's end use; Groq's hosted Whisper large-v3-turbo ($0.04 an hour, Nov 19 2026)
// hears words with times and nothing else. The cost study (docs/live-clips/research/costs/) put transcription at 40 %
// of a Live Clips run. The hours read whole only feed the picker and the context, so they can go to the cheap door
// (whenever GROQ_API_KEY is set; STUDIO_LIVE_STT=scribe keeps them on Scribe); the candidate windows are judged and cut on their exact words, and on the
// first cheap-door run (Nov 19 2026) the verifier called Whisper turbo's windows "garbled" and dropped a kept moment
// (it hears about a fifth fewer words where people talk over each other), so the windows stay on Scribe. Measured on
// the paid tier the same night: a run at $0.75 against $0.90 with Scribe hours.
import { transcribeWords, type TimedWord, type AudioEvent } from "./studio-eleven.js";
import { recordEvent } from "./studio-events.js";
import { RecastError } from "./studio-recast.js";
import { command } from "./video-render.js";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type SttProvider = "scribe" | "groq";
export type Heard = { words: TimedWord[]; events: AudioEvent[]; language: string | null };
export type SttDeps = { env?: Record<string, string | undefined>; fetch?: typeof fetch };
/** Dollars an hour of sound, each door (Nov 19 2026 list prices; Scribe is what the cost events have always used). */
// (Scribe was $0.20 here and $0.22 in the Clips price and the admin panel: one rate now, the one prices are built on;
// check it against the ElevenLabs bill, audit Nov 24 2026)
export const STT_RATES: Record<SttProvider, number> = { scribe: 0.22, groq: 0.04 };
/** Record Scribe heard outside hearAudio (YouTube Clips, Captions, the caption writer): by the seconds of sound sent. */
export function recordScribe(p: { userId: string | null; seconds: number; use: string; job?: string | null; /** the tool, when heard outside a run */ tool?: string | null }) {
  const seconds = Number(p.seconds);
  if (!(seconds > 0)) return;
  recordEvent({ user_id: p.userId ?? null, kind: "vendor", name: "elevenlabs_scribe", usd: (seconds / 3600) * STT_RATES.scribe, props: { use: p.use, seconds, ...(p.job ? { job: p.job } : {}), ...(p.tool ? { tool: p.tool } : {}) } });
}
export const GROQ_MODEL = "whisper-large-v3-turbo";

/** The door for the hours read whole: Groq whenever its key is there (the owner's choice, Nov 19 2026: the hybrid on,
 *  its hours on the cheap door), Scribe without it or when STUDIO_LIVE_STT=scribe says so. The windows are always Scribe's. */
export function sttProvider(env: Record<string, string | undefined> = process.env): SttProvider {
  if (env.STUDIO_LIVE_STT === "scribe") return "scribe";
  return env.GROQ_API_KEY ? "groq" : "scribe";
}

/** Groq's OpenAI-shaped transcription: the words with their times; no speakers, no sounds. */
export async function transcribeGroq(deps: SttDeps, p: { audio: Buffer; filename?: string; type?: string; language?: string | null }): Promise<Heard> {
  const env = deps.env ?? process.env;
  const key = env.GROQ_API_KEY;
  if (!key) throw new Error("GROQ_API_KEY is not set");
  const form = new FormData();
  form.set("file", new Blob([new Uint8Array(p.audio)], { type: p.type ?? "audio/mpeg" }), p.filename ?? "source.mp3");
  form.set("model", env.GROQ_STT_MODEL || GROQ_MODEL);
  form.set("response_format", "verbose_json");
  form.append("timestamp_granularities[]", "word");
  form.append("timestamp_granularities[]", "segment");
  form.set("temperature", "0");
  if (p.language) form.set("language", p.language);
  let last = "";
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await (deps.fetch ?? fetch)("https://api.groq.com/openai/v1/audio/transcriptions", { method: "POST", headers: { authorization: `Bearer ${key}` }, body: form, signal: AbortSignal.timeout(10 * 60_000) }).catch((e: any) => { last = String(e?.message ?? e); return null; });
    if (r && r.ok) {
      const body: any = await r.json();
      const words: TimedWord[] = (Array.isArray(body?.words) ? body.words : [])
        .filter((w: any) => w && Number.isFinite(Number(w.start)) && Number.isFinite(Number(w.end)) && String(w.word ?? w.text ?? "").trim())
        .map((w: any) => ({ text: String(w.word ?? w.text).trim(), start: Number(w.start), end: Math.max(Number(w.start), Number(w.end)), speaker: null }));
      return { words, events: [], language: body?.language ? String(body.language) : null };
    }
    const status = r?.status ?? 0;
    last = r ? `${status}: ${(await r.text().catch(() => "")).slice(0, 200)}` : last;
    // (a rate limit on the free tier is counted per minute: the first cheap-door run lost an hour and 17 windows to 429s with 3-9 s waits)
    if (status === 429 || status >= 500 || status === 0) { await new Promise((res) => setTimeout(res, status === 429 ? 20_000 * (attempt + 1) : 3000 * (attempt + 1))); continue; }
    break;
  }
  throw new Error(`Groq transcription failed: ${last || "no answer"}`);
}

/** Scribe cannot answer for a reason a retry will not fix: out of credits, the key refused, or no key. Anything heard
 *  through Scribe can then go through Groq instead (Dec 1 2026: the ElevenLabs credits ran out and a customer's first
 *  Clips run failed three times; with the backup door it would have finished, without speakers or laughs). */
export const scribeDown = (e: any): boolean => e instanceof RecastError && ["audio_balance", "audio_auth", "audio_not_configured"].includes(e.code);

/** Groq takes files up to 25 MB on the free tier; longer sound is sent in pieces of an hour (mono 32 kb/s, about
 *  14 MB) and the times of each piece moved by its start. */
export const GROQ_PIECE_SECONDS = 3600;
const GROQ_MAX_BYTES = 24_000_000;
export async function transcribeGroqLong(deps: SttDeps & { split?: (audio: Buffer, pieceSeconds: number) => Promise<Buffer[]> }, p: { audio: Buffer; language?: string | null }): Promise<Heard> {
  if (p.audio.length <= GROQ_MAX_BYTES) return transcribeGroq(deps, p);
  const pieces = await (deps.split ?? splitSound)(p.audio, GROQ_PIECE_SECONDS);
  const words: TimedWord[] = []; let language: string | null = null;
  for (let i = 0; i < pieces.length; i++) {
    const h = await transcribeGroq(deps, { audio: pieces[i], language: p.language ?? language });
    const at = i * GROQ_PIECE_SECONDS;
    for (const w of h.words) words.push({ ...w, start: w.start + at, end: w.end + at });
    language = language ?? h.language;
  }
  return { words, events: [], language };
}
async function splitSound(audio: Buffer, pieceSeconds: number): Promise<Buffer[]> {
  const dir = await mkdtemp(join(tmpdir(), "c8-stt-"));
  try {
    const src = join(dir, "all.mp3"); await writeFile(src, audio);
    const out: Buffer[] = [];
    for (let i = 0; i < 48; i++) {
      const f = join(dir, `p${i}.mp3`);
      await command("ffmpeg", ["-v", "error", "-nostdin", "-y", "-ss", String(i * pieceSeconds), "-t", String(pieceSeconds), "-i", src, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "libmp3lame", "-b:a", "32k", f], undefined, 10 * 60_000);
      const b = await readFile(f).catch(() => Buffer.alloc(0));
      if (b.length < 2000) break; // past the end
      out.push(b);
    }
    return out;
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}

/** Every word with its time (and with Scribe, who said it and the laughs), through Scribe; through Groq when Scribe is
 *  down and GROQ_API_KEY is set. Cost recorded under the door that answered. */
export async function hearWords(deps: SttDeps & { log?: (l: string) => void }, p: { audio: Buffer; seconds: number; use: string; userId: string | null; job?: string | null; tool?: string | null; events?: boolean; language?: string | null }): Promise<Heard & { door: SttProvider }> {
  const env = deps.env ?? process.env;
  try {
    const r = await transcribeWords({ env, fetch: deps.fetch } as any, { audio: p.audio, events: p.events, language: p.language ?? undefined });
    recordScribe({ userId: p.userId, seconds: p.seconds, use: p.use, job: p.job, tool: p.tool });
    return { ...r, door: "scribe" };
  } catch (e: any) {
    if (!scribeDown(e) || !env.GROQ_API_KEY) throw e;
    (deps.log ?? ((l: string) => console.log(l)))(`[stt] Scribe down (${e.code}: ${String(e.message).slice(0, 120)}); hearing ${p.use}${p.job ? ` ${p.job}` : ""} through Groq`);
    const r = await transcribeGroqLong(deps, { audio: p.audio, language: p.language });
    recordEvent({ user_id: p.userId, kind: "vendor", name: "groq_whisper", usd: (p.seconds / 3600) * STT_RATES.groq, props: { use: p.use, seconds: p.seconds, model: env.GROQ_STT_MODEL || GROQ_MODEL, fallback: true, ...(p.job ? { job: p.job } : {}), ...(p.tool ? { tool: p.tool } : {}) } });
    return { ...r, door: "groq" };
  }
}

/** Sound heard through the chosen door, its cost recorded (by the seconds heard) under the door's own name. */
export async function hearAudio(deps: SttDeps, p: { audio: Buffer; seconds: number; use: string; userId: string; provider?: SttProvider; events?: boolean; language?: string | null }): Promise<Heard> {
  const env = deps.env ?? process.env;
  const provider = p.provider ?? sttProvider(env);
  if (provider === "groq") {
    const r = await transcribeGroq(deps, { audio: p.audio, language: p.language ?? undefined });
    recordEvent({ user_id: p.userId, kind: "vendor", name: "groq_whisper", usd: (p.seconds / 3600) * STT_RATES.groq, props: { use: p.use, seconds: p.seconds, model: env.GROQ_STT_MODEL || GROQ_MODEL } });
    return r;
  }
  const r = await hearWords(deps, { audio: p.audio, seconds: p.seconds, use: p.use, userId: p.userId, events: p.events ?? true, language: p.language });
  return { words: r.words, events: r.events, language: r.language };
}
