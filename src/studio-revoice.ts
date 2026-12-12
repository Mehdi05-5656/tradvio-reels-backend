// Cartoon Channel Studio: each character's own voice on every line (docs/shorts-studio/REVOICE_PLAN.md; owner, Dec 12
// 2026: "Yes, build it"). The engine is given each character's designed voice as reference audio but does not hold it:
// a second character's later lines come out in the first one's voice (The Basket Sled 335896f2, the tower test
// 65d3bd37; the owner heard both sound the same). Two prompt fixes failed (incidents/2026-12-11-cartoon-voice-swap.md).
// So after a take passes its checks, a scene where two or more characters speak is re-voiced: the voices are isolated,
// each line is found by its words, turned into its speaker's own voice by speech-to-speech (which keeps the line's length
// within 0.05 s, so the lips stay in sync) and laid back at the same moment over the take's sound, lowered to 5 % under
// each new line, each line matched in loudness to the one it replaces and the whole to the take. Tested on three live
// films (REVOICE_PLAN section 8): every word kept, two speakers heard with every line on the right one.
// A step that fails leaves the engine's film as it was: a scene never fails for its re-voice.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { recordCost } from "./studio-costs.js";
import { command } from "./video-render.js";
import type { ShortsCast } from "./studio-shorts.js";

/** ElevenLabs at the ledger's basis ($99 per 500,000 credits); isolation and speech-to-speech take 1,000 credits a minute. */
export const XI_USD_PER_CREDIT = 99 / 500_000;
const PER_SECOND_USD = (1000 / 60) * XI_USD_PER_CREDIT;
/** Under each new line the take's own sound is kept at 5 %: the old voice drops about 23 dB (measured, three films). */
export const BED_UNDER_LINE = 0.05;
/** A line's stretch: a little before its first word and after its last, never into the next line. */
const PAD = { before: 0.08, after: 0.15 };

export type RevoiceLine = { who: number; text: string };
export type RevoiceDeps = { env?: Record<string, string | undefined>; log?: (l: string) => void; fetch?: typeof fetch;
  /** ffmpeg with these arguments */ run?: (args: string[]) => Promise<unknown>;
  /** the mean loudness in dB of a stretch of a sound file (all of it without a and b) */ loud?: (file: string, a?: number, b?: number) => Promise<number> };

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9']/g, "");
/** Each heard word placed on its script line, in order; a word that is not the next few of the script is left out. The
 *  stretches come back in line order, one per line heard; a line not heard is not re-voiced. */
export function lineSpans(heard: Array<{ text: string; start: number; end: number }>, lines: RevoiceLine[]): Array<{ li: number; start: number; end: number }> {
  const flat = lines.flatMap((l, li) => l.text.split(/\s+/).map((w) => ({ w: norm(w), li }))).filter((x) => x.w);
  let p = 0; const out: Array<{ li: number; start: number; end: number }> = [];
  for (const h of heard) {
    const n = norm(h.text); if (!n) continue;
    for (let k = p; k < Math.min(flat.length, p + 5); k++) if (flat[k].w === n) {
      p = k + 1; const last = out[out.length - 1];
      if (last && last.li === flat[k].li) last.end = h.end; else out.push({ li: flat[k].li, start: h.start, end: h.end });
      break;
    }
  }
  return out;
}
/** The stretches cut for speech-to-speech: padded, but never past the middle of the gap to the next line. */
export function cutsOf(spans: Array<{ li: number; start: number; end: number }>, length: number): Array<{ li: number; at: number; end: number }> {
  return spans.map((s, i) => {
    const prev = spans[i - 1], next = spans[i + 1];
    const lo = prev ? (prev.end + s.start) / 2 : 0, hi = next ? (s.end + next.start) / 2 : length;
    return { li: s.li, at: Math.max(lo, s.start - PAD.before, 0), end: Math.min(hi, s.end + PAD.after, length) };
  }).filter((c) => c.end - c.at >= 0.2);
}
/** Who speaks in a scene, by picture number; re-voicing is for two or more. */
export const speakersOf = (lines: RevoiceLine[]) => [...new Set(lines.map((l) => l.who))];

/** The ffmpeg graph that lays the new lines over the take's sound: the bed lowered under each line, each line delayed to
 *  its moment with its gain, all mixed without normalising, then the whole lifted to the take's loudness. Kept to what
 *  ffmpeg 5.1 (the server's) takes. */
export function mixGraph(cuts: Array<{ at: number; end: number; gain: number }>, lift: number): string {
  const duck = cuts.map((c) => `volume=enable='between(t,${c.at.toFixed(3)},${c.end.toFixed(3)})':volume=${BED_UNDER_LINE}`).join(",");
  const lays = cuts.map((c, i) => `[${i + 1}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${c.gain.toFixed(2)}dB,adelay=${Math.round(c.at * 1000)}|${Math.round(c.at * 1000)}[v${i}]`).join(";");
  return `[0:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo${duck ? `,${duck}` : ""}[bed];${lays};[bed]${cuts.map((_, i) => `[v${i}]`).join("")}amix=inputs=${cuts.length + 1}:normalize=0:duration=first,volume=${lift.toFixed(2)}dB,alimiter=limit=0.95[out]`;
}

/** Mean loudness in dB, from the decoded samples (ffmpeg's own meter writes to its log, which `command` does not keep). */
export async function loudOf(file: string, a?: number, b?: number): Promise<number> {
  const pcm = await command("ffmpeg", ["-v", "error", "-nostdin", ...(a != null ? ["-ss", a.toFixed(3)] : []), "-i", file, ...(b != null && a != null ? ["-t", (b - a).toFixed(3)] : []), "-ac", "1", "-ar", "8000", "-f", "s16le", "-"], undefined, 60_000);
  let sum = 0; const n = Math.floor(pcm.length / 2); for (let i = 0; i < n; i++) { const v = pcm.readInt16LE(i * 2) / 32768; sum += v * v; }
  return n ? 10 * Math.log10(sum / n + 1e-12) : -120;
}

/** A take re-voiced: the path of the new film, or null when it is left as it was (one speaker, no voices, or a failure). */
export async function revoiceTake(sb: SupabaseClient, d: RevoiceDeps, job: { id: string; user_id?: string | null }, o: { file: string; dir: string; seconds: number; lines: RevoiceLine[]; cast: ShortsCast[] }): Promise<string | null> {
  const env = d.env ?? process.env, log = d.log ?? (() => undefined), run = d.run ?? ((args: string[]) => command("ffmpeg", args, undefined, 300_000)), loud = d.loud ?? loudOf;
  const who = speakersOf(o.lines).filter((n) => o.cast[n - 1]?.voice);
  if (who.length < 2 || !env.ELEVENLABS_API_KEY) return null;
  const xi = await import("./studio-eleven.js");
  const cost = (product: string, seconds: number, note: string) => recordCost({ job_id: job.id, user_id: job.user_id ?? null, tool: "instrument", provider: "elevenlabs", product, source: "shorts_revoice", units: { seconds: Math.round(seconds * 100) / 100 }, usd: Math.round(seconds * PER_SECOND_USD * 10000) / 10000, basis: "estimated", note: `${note} (plan credits, 1,000 a minute)` });
  const made: string[] = [];
  try {
    // 1. a voice id for each speaker: an instant clone of its designed voice (the full sample, kept beside the engine's
    //    6-second reference), made for this take and deleted after, so it is always the voice the person has now
    const ids = new Map<number, string>();
    for (const n of who) {
      const ref = o.cast[n - 1].voice!, full = ref.replace(/-ref\.mp3$/, ".mp3");
      let dl = await sb.storage.from("studio-outputs").download(full);
      if (dl.error || !dl.data) dl = await sb.storage.from("studio-outputs").download(ref);
      if (dl.error || !dl.data) throw new Error(`no voice sample for picture ${n}`);
      const id = await xi.cloneVoice(d as any, { name: `scene-${job.id.slice(0, 8)}-${n}`, audio: Buffer.from(await dl.data.arrayBuffer()) });
      made.push(id); ids.set(n, id);
    }
    // 2. the voices alone, and where each line is in them
    const mix = join(o.dir, "rv-mix.wav"), voice = join(o.dir, "rv-voice.wav");
    await run(["-v", "error", "-nostdin", "-y", "-i", o.file, "-vn", "-ac", "2", "-ar", "44100", mix]);
    await writeFile(join(o.dir, "rv-voice.mp3"), await xi.isolateVoice(d as any, await readFile(mix)));
    cost("audio-isolation", o.seconds, "Cartoon Channel Studio re-voice: the voices alone");
    await run(["-v", "error", "-nostdin", "-y", "-i", join(o.dir, "rv-voice.mp3"), "-ac", "2", "-ar", "44100", voice]);
    const heard = await xi.transcribeWords(d as any, { audio: await readFile(voice), filename: "voice.wav", type: "audio/wav", language: "en" });
    recordCost({ job_id: job.id, user_id: job.user_id ?? null, tool: "instrument", provider: "elevenlabs", product: "scribe_v1", source: "shorts_revoice", units: { seconds: o.seconds }, usd: Math.round((o.seconds / 3600) * 0.22 * 1e6) / 1e6, basis: "list", note: "Cartoon Channel Studio re-voice: where each line is" });
    const cuts = cutsOf(lineSpans(heard.words, o.lines), o.seconds).filter((c) => ids.has(o.lines[c.li].who));
    if (!cuts.length) { log(`[shorts] re-voice left out ${JSON.stringify({ job: job.id, why: "no line heard" })}`); return null; }
    // 3. each line in its speaker's own voice, as loud as the line it replaces
    const laid: Array<{ at: number; end: number; gain: number; file: string }> = [];
    for (const [i, c] of cuts.entries()) {
      const cut = join(o.dir, `rv-line${i}.wav`), out = join(o.dir, `rv-line${i}-new.mp3`);
      await run(["-v", "error", "-nostdin", "-y", "-ss", c.at.toFixed(3), "-t", (c.end - c.at).toFixed(3), "-i", voice, "-ac", "1", "-ar", "44100", cut]);
      await writeFile(out, await xi.voiceChange(d as any, { voice_id: ids.get(o.lines[c.li].who)!, audio: await readFile(cut) }));
      cost("eleven_multilingual_sts_v2", c.end - c.at, `Cartoon Channel Studio re-voice: line ${c.li + 1}`);
      const gain = (await loud(cut)) - (await loud(out));
      laid.push({ at: c.at, end: c.end, gain: Number.isFinite(gain) ? Math.max(-12, Math.min(12, gain)) : 0, file: out });
    }
    // 4. laid back over the take's sound, then the whole as loud as the take
    const first = join(o.dir, "rv-first.wav"), sound = join(o.dir, "rv-sound.wav"), film = join(o.dir, "rv-film.mp4");
    const inputs = ["-i", mix, ...laid.flatMap((l) => ["-i", l.file])];
    await run(["-v", "error", "-nostdin", "-y", ...inputs, "-filter_complex", mixGraph(laid, 0), "-map", "[out]", first]);
    const lift = Math.max(-6, Math.min(9, (await loud(mix)) - (await loud(first))));
    await run(["-v", "error", "-nostdin", "-y", ...inputs, "-filter_complex", mixGraph(laid, lift), "-map", "[out]", sound]);
    await run(["-v", "error", "-nostdin", "-y", "-i", o.file, "-i", sound, "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-shortest", "-movflags", "+faststart", film]);
    await readFile(film);
    log(`[shorts] re-voiced ${JSON.stringify({ job: job.id, lines: laid.length, of: o.lines.length, lift: Math.round(lift * 10) / 10 })}`);
    return film;
  } catch (e: any) {
    log(`[shorts] re-voice left out ${JSON.stringify({ job: job.id, error: String(e?.message ?? e).slice(0, 200) })}`);
    return null;
  } finally {
    for (const id of made) await xi.deleteVoice(d as any, id).catch((e: any) => log(`[shorts] re-voice clone not deleted ${JSON.stringify({ job: job.id, id, error: String(e?.message ?? e).slice(0, 120) })}`));
  }
}
