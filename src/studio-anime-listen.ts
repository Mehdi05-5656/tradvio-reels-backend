// UTSUSHI hears the clip (owner, Dec 24 2026: "it has to listen and see if there is talking; if there is, it should be on,
// to MATCH it"). The page always opened on "Action only", so a clip full of talk was copied as a silent film unless the
// person found the setting. The sound is listened to once by a model that hears it (a song's singer is not talk, a
// narrator is not a character), and the answer is kept on the upload (probe.animetalk): the page opens on it, and the
// writer is told how much the clip talks, when, and what about, never its lines (every word of ours is our own).
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { command } from "./video-render.js";
import { recordCost } from "./studio-costs.js";
import type { AnimeMode } from "./studio-anime.js";
import type { ShortsDeps } from "./studio-shorts.js";

export const TALK_LIMITS = { seconds: 180, /** less talk than this is a grunt or a shout */ least_s: 0.8 } as const;
export const TALK_MODEL = "google/gemini-3-flash-preview";
const OPENROUTER = "https://fal.run/openrouter/router/openai/v1/chat/completions";
const FFMPEG = () => process.env.FFMPEG_PATH || "ffmpeg";

export type ClipTalk = { v: 1; /** characters talk, a narrator tells it, or nobody speaks */ kind: "none" | "acted" | "narrated"; /** its main language, a two-letter code */ language: string | null; lines: number; /** seconds of talk */ talk_s: number; /** when and what about, in our words */ about: string };
export type ListenDeps = ShortsDeps & { sound?: (src: string) => Promise<Buffer | null> };

export const TALK_LISTENER = [
  "This is the sound of a short video clip. Say how much of it is TALK: words spoken by a person or a character. Answer with the form only.",
  "- Singing, rap and the vocals of a song are NOT talk, however clear the words are. Grunts, screams, gasps, laughs, crowd noise and sound effects are NOT talk. A few shouted words are talk.",
  "- `characters_s`: seconds in which people IN the story speak (to each other, to a crowd, to the viewer). `narrator_s`: seconds of a voice OVER the story that tells it from outside. Judge from how it is said: someone presenting inside the scene (a judge, an announcer, a host) is a character. 0 when there is none.",
  "- `lines`: how many separate spoken lines there are, by anyone. `language`: the main language spoken, as a two-letter code (en, ja, es...), empty when nobody talks.",
  "- `about`: one or two plain sentences: WHEN they talk (\"a long talk for the first 40 seconds, then short shouts between the hits\") and the KIND of talk (explaining rules, bragging, banter, an argument, a sad goodbye). Never quote a line, never write a name. Empty when nobody talks.",
].join("\n");
const S = { type: "string" } as const, N = { type: "number" } as const;
export const TALK_SCHEMA = { type: "object", additionalProperties: false, required: ["characters_s", "narrator_s", "lines", "language", "about"], properties: { characters_s: N, narrator_s: N, lines: { type: "integer" }, language: S, about: S } } as const;

/** The listener's answer, made safe; null when it is not one. Pure. */
export function talkFrom(raw: any): ClipTalk | null {
  if (!raw || typeof raw !== "object" || !Number.isFinite(Number(raw.characters_s)) || !Number.isFinite(Number(raw.narrator_s))) return null;
  const c = Math.max(0, Number(raw.characters_s)), n = Math.max(0, Number(raw.narrator_s)), all = Math.round((c + n) * 10) / 10, lines = Math.max(0, Math.min(200, Math.round(Number(raw.lines) || 0)));
  if (all < TALK_LIMITS.least_s || !lines) return NO_TALK;
  const lang = String(raw.language ?? "").trim().toLowerCase().slice(0, 2);
  return { v: 1, kind: n > c ? "narrated" : "acted", language: /^[a-z]{2}$/.test(lang) ? lang : null, lines, talk_s: Math.min(TALK_LIMITS.seconds, all), about: String(raw.about ?? "").replace(/["“”]/g, "").replace(/\s+/g, " ").trim().slice(0, 400) };
}
export const NO_TALK: ClipTalk = { v: 1, kind: "none", language: null, lines: 0, talk_s: 0, about: "" };
export const keptTalk = (probe: any): ClipTalk | null => { const t = probe?.animetalk; return t?.v === 1 && ["none", "acted", "narrated"].includes(t.kind) ? { v: 1, kind: t.kind, language: t.language ?? null, lines: Number(t.lines) || 0, talk_s: Number(t.talk_s) || 0, about: String(t.about ?? "") } : null; };

/** The clip's sound, small; null when it has none (no track, or silence). */
export async function clipSound(src: string): Promise<Buffer | null> {
  const dir = await mkdtemp(join(tmpdir(), "c8-animetalk-"));
  try {
    const f = join(dir, "sound.mp3"), tracks = String(await command("ffprobe", ["-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0", src], undefined, 60_000)).trim();
    if (!tracks) return null;
    await command(FFMPEG(), ["-v", "error", "-nostdin", "-y", "-i", src, "-t", String(TALK_LIMITS.seconds), "-vn", "-ac", "1", "-ar", "24000", "-b:a", "48k", f], undefined, 120_000);
    return (await stat(f)).size > 1000 ? await readFile(f) : null;
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}

/** Whether anyone talks in the person's clip (kept on the upload). Null when it could not be heard: nothing is assumed,
 *  nothing is kept, and the next look listens again. Never stops the page. */
export async function hearClip(sb: SupabaseClient, d: ListenDeps, u: string, id: string): Promise<ClipTalk | null> {
  const log = d.log ?? ((l: string) => console.log(l));
  try {
    const row: any = (await sb.from("studio_assets").select("kind,object_key,probe").eq("id", id).eq("user_id", u).maybeSingle()).data;
    if (!row || row.kind !== "video") return row ? NO_TALK : null;
    const kept = keptTalk(row.probe); if (kept) return kept;
    const key = String((d.env ?? process.env).FAL_KEY ?? "").trim(); if (!key) return null;
    const src = (await sb.storage.from("studio-uploads").createSignedUrl(row.object_key, 900)).data?.signedUrl; if (!src) return null;
    const sound = await (d.sound ?? clipSound)(src);
    let talk: ClipTalk | null = sound ? null : NO_TALK;
    for (let attempt = 1; attempt <= 2 && !talk && sound; attempt++) {
      const r = await (d.fetch ?? fetch)(OPENROUTER, { method: "POST", redirect: "error", signal: AbortSignal.timeout(60_000), headers: { authorization: `Key ${key}`, "content-type": "application/json" },
        body: JSON.stringify({ model: TALK_MODEL, temperature: 0, max_tokens: 4000, response_format: { type: "json_schema", json_schema: { name: "talk", strict: true, schema: TALK_SCHEMA } }, messages: [{ role: "user", content: [{ type: "text", text: TALK_LISTENER }, { type: "input_audio", input_audio: { data: sound.toString("base64"), format: "mp3" } }] }] }) });
      const j: any = await r.json().catch(() => null), usd = Number(j?.usage?.cost);
      if (j?.usage) recordCost({ user_id: u, tool: "anime", provider: "fal", product: `openrouter/${TALK_MODEL}`, source: "anime_copy_talk", units: { input_tokens: Number(j.usage.prompt_tokens) || 0, output_tokens: Number(j.usage.completion_tokens) || 0, calls: 1 }, usd: Number.isFinite(usd) ? usd : 0.005, basis: Number.isFinite(usd) ? "metered" : "list", ref: id });
      try { talk = talkFrom(JSON.parse(String(j?.choices?.[0]?.message?.content ?? "").replace(/^```(?:json)?\s*|\s*```$/g, ""))); } catch { talk = null; }
      if (!talk) log(`[anime] clip not heard ${JSON.stringify({ asset: id, attempt, status: r.status })}`);
    }
    if (talk) log(`[anime] clip heard ${JSON.stringify({ asset: id, kind: talk.kind, language: talk.language, lines: talk.lines, talk_s: talk.talk_s })}`);
    return talk;
  } catch (e) { log(`[anime] clip not heard ${JSON.stringify({ asset: id, error: String((e as Error)?.message ?? e).slice(0, 120) })}`); return null; }
}
/** Kept on the upload, after the other reads have written theirs (each writes the whole probe). */
export async function keepTalk(sb: SupabaseClient, u: string, id: string, talk: ClipTalk | null): Promise<void> {
  if (!talk) return;
  const row: any = (await sb.from("studio_assets").select("probe").eq("id", id).eq("user_id", u).maybeSingle()).data;
  if (!row || keptTalk(row.probe)) return;
  await sb.from("studio_assets").update({ probe: { ...(row.probe ?? {}), animetalk: { ...talk, at: new Date().toISOString() } }, updated_at: new Date().toISOString() }).eq("id", id).eq("user_id", u);
}

/** What the writer is told, when the film talks like its clip does: when and what kind, and how much only when the clip
 *  says little (measured Dec 24 2026: a dense clip is undercounted, 18 lines heard of about 30, and there the writer's
 *  usual line every 5 to 7 seconds is the match). Never the lines themselves. "" when there is nothing to match. */
export function talkWords(t: ClipTalk | null, o: { mode: AnimeMode; seconds: number; clip: number | null; /** the person changed what happens */ story?: "same" | "new" }): string {
  if (!t || t.kind === "none" || o.mode === "action" || o.mode !== t.kind) return "";
  const n = Math.max(1, Math.round(t.lines * (o.clip && o.clip > 0 ? Math.min(1, o.seconds / o.clip) : 1))), few = n < (o.seconds / 7) / 2;
  return ["THE CLIP TALKS, and this film talks the way it does.",
    few ? `It says very little, so this film does too: about ${n} spoken line${n === 1 ? "" : "s"} in all (this replaces the number above; not everyone needs to speak).` : "",
    t.about && o.story !== "new" ? `How it talks: ${t.about} Talk in the same parts of the film, with the same kind of talk.` : "",
    "Every word is your own: never repeat a line of the clip."].filter(Boolean).join(" ");
}
