// A storyboard's settings changed after it was written (owner, Dec 26 2026: "only be able to change things that don't
// impact rewriting the script ... if they change something that requires the script to be rewritten, they are informed").
// What the script does NOT depend on is switched on the row (PATCH), and not a word of the script changes:
//   quality   how it is drawn, and its price;
//   shape     the worker frames each piece for the film's shape when it films (worker/anime-screenplay.ts, "Fill the tall
//             vertical / widescreen frame"). Tall and wide scripts are staged alike: 165 live films, Dec 12-26 2026: LEFT/RIGHT
//             in 56 % of the beats of both, "wide" in 26 % and 28 %;
//   voice     the lines are kept in English for the subtitles; a Japanese film also needs each line in Japanese, so only
//             the lines that have none are translated.
// The length and how it is told are what the script was written FOR (its timing; its lines or their absence), so for those
// it is written again in the same storyboard, free: the same story, with the person's own changes.
import { createHash } from "node:crypto";
import { ShortsError, askModel, type ShortsDeps } from "./studio-shorts.js";
import { ANIME_CUSTOM, type AnimeMode } from "./studio-anime.js";
import { SCREENPLAY_LIMITS, screenplaySound, type Screenplay } from "./studio-anime-screenplay.js";

export type FilmSettings = { kind: "episode" | "short"; seconds: number; shape: "wide" | "tall"; mode: AnimeMode; language: "en" | "ja" };
type Row = { mode: AnimeMode; language?: string | null; kind?: string | null; aspect?: string | null; seconds?: number | null; minutes?: number | null; tier: string; outline: any };

export const settingsOf = (ep: Row): FilmSettings => { const kind = ep.kind === "short" ? "short" as const : "episode" as const;
  return { kind, seconds: Number(ep.seconds ?? ep.outline?.seconds ?? Number(ep.minutes) * 60), shape: (ep.aspect ?? (kind === "short" ? "9:16" : "16:9")) === "16:9" ? "wide" : "tall", mode: ep.mode, language: ep.language === "ja" ? "ja" : "en" }; };

/** What a storyboard is, in a few letters: its script, then its settings (the page reads it with the film and sends it back
 *  as `seen`). A film is made, and a moment changed by its number, only on the storyboard the person was looking at: it can
 *  have been changed in another tab, or by an answer that never reached the page. Clients that send nothing are as before. */
export function boardRev(ep: Row): string {
  const hash = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex").slice(0, 12), out = ep.outline ?? {}, s = settingsOf(ep);
  // (the Japanese of a line is not in it: it comes with the voice, which is)
  const script = out.screenplay ? (out.screenplay.beats ?? []).map((b: any) => [b.from, b.to, b.what, b.line ? [b.line.who, b.line.text] : null])
    : (out.scenes ?? []).map((c: any) => (c.shots ?? []).map((x: any) => [x.id, x.action ?? null, x.narration ?? null, x.line?.text ?? null]));
  // (only when the person changed a look: every other storyboard keeps the letters it has)
  return `${hash(out.looks_changed?.length ? [script, out.screenplay?.cast.map((c: any) => [c.id, c.look])] : script)}.${hash([s.kind, s.seconds, s.shape, s.mode, s.language, ep.tier])}`;
}
export function sameBoard(ep: Row, seen: unknown, part: "all" | "script" = "all"): void {
  if (typeof seen !== "string" || !seen) return;
  const now = boardRev(ep); if (part === "script" ? now.split(".")[0] === seen.split(".")[0] : now === seen) return;
  throw new ShortsError("storyboard_changed", "This storyboard was changed after you opened it. You are looking at the newest version now. Nothing was changed or charged: check it and go on.", 409);
}

/** Whether this storyboard can be written again for other settings, and why not. A film made from the person's clip
 *  (UTSUSHI, Toonshift) takes its length, shape and telling from the clip. */
export function againRefused(ep: Pick<Row, "outline">): string | null {
  if (!ep.outline?.screenplay) return "This storyboard is from an older version. Plan the film again to change its settings.";
  if (ep.outline.copy || ep.outline.toon) return "This film follows your clip, so its length and shape stay the clip's. You can still change its quality.";
  return null;
}

/** The request the writer gets: what the person first asked for, their script and references, the characters who are in
 *  the film as it stands, and the settings asked for now (what is not named stays as it is). */
export function againAsk(ep: Row & { logline?: string | null }, raw: any, o: { oneoff: boolean; live: string[] }) {
  const was = settingsOf(ep), out = ep.outline, no = againRefused(ep); if (no) throw new ShortsError("again_not_this", no, 400);
  const kind = raw?.kind === "short" || raw?.kind === "episode" ? raw.kind : was.kind, inIt = (out.screenplay.cast ?? []).map((c: any) => String(c.id)).filter((id: string) => o.live.includes(id));
  const follows = !!out.ref_ids?.length && out.ref_use !== "look";
  return { kind, ...(kind === "short" ? { seconds: raw?.seconds ?? was.seconds } : { minutes: raw?.minutes ?? (was.kind === "episode" ? ep.minutes : undefined) }),
    aspect: raw?.aspect ?? (was.shape === "wide" ? "16:9" : "9:16"), mode: raw?.mode ?? was.mode, language: raw?.language ?? was.language, tier: raw?.tier ?? ep.tier,
    ...(out.asked ? { note: out.asked } : o.oneoff && !out.script && !follows ? { note: String(ep.logline ?? "").slice(0, 400) } : {}), ...(out.script ? { script: out.script } : {}),
    ...(out.ref_ids?.length ? { ref_ids: out.ref_ids, ref_use: out.ref_use ?? "look" } : {}), ...(inIt.length || o.oneoff ? { cast_ids: inIt } : {}) };
}

/** The people of the storyboard who are not in the show's cast any more, each with an id of an extra: the script keeps
 *  them (their look is in it), while only a live character's own id is known to the writer's checks and the worker. */
export function leftCast(sp: any, live: string[]): Map<string, string> {
  const ids: string[] = (sp?.cast ?? []).map((c: any) => String(c.id)), used = new Set(ids), out = new Map<string, string>(); let n = 0;
  for (const id of ids) if (!live.includes(id) && !/^x\d{1,2}$/.test(id)) { do n++; while (used.has(`x${n}`)); out.set(id, `x${n}`); }
  return out;
}
/** What the writer sent, with those people under their extra's id wherever it still used the old one. */
export const asExtras = (out: any, left: Map<string, string>): any => (left.size ? JSON.parse(JSON.stringify(out), (_k, v) => (typeof v === "string" && left.has(v) ? left.get(v) : v)) : out);

/** What the writer is told about the storyboard the person has: its story stays, told for the new settings. */
export function againWords(ep: Row, now: FilmSettings, live?: string[]): string {
  const was = settingsOf(ep), sp = ep.outline.screenplay, left = live ? leftCast(sp, live) : new Map<string, string>(), label = (id: string) => sp.cast.find((c: any) => c.id === id)?.label ?? (id === "narrator" ? "the narrator" : id);
  const beats = sp.beats.map((b: any) => `${b.from}-${b.to} s: ${b.what}${b.line ? ` [${label(b.line.who)}: "${b.line.text}"]` : ""}`).join("\n");
  const how = [
    now.seconds > was.seconds ? `It was ${was.seconds} seconds and is now ${now.seconds}: give the extra time to the same action (longer exchanges, reactions, camera moves, held moments), never to a new plot, place or character.` : "",
    now.seconds < was.seconds ? `It was ${was.seconds} seconds and is now ${now.seconds}: keep the opening, the beats that carry the story, the turn and the ending; let the smaller moments between them go.` : "",
    now.shape !== was.shape ? (now.shape === "tall" ? "It was widescreen and is now upright: stage every beat again for a tall frame." : "It was upright and is now widescreen: stage every beat again for a wide frame.") : "",
    now.mode !== was.mode ? (now.mode === "action" ? "Nobody speaks any more: what the lines said is told by what we see and hear." : now.mode === "narrated" ? "A narrator now tells it: write the narration over the same events; the characters do not speak." : "The characters now speak: give them short lines that belong to the same events.") : ""].filter(Boolean).join(" ");
  return `THE STORYBOARD THE PERSON HAS. They have read it, changed what they wanted in it, and like its story. Tell the SAME story: the same characters with the same labels and looks, the same place, the same events in the same order, the same ending. Where it differs from anything else in this request, the storyboard wins. ${how}
Premise: ${sp.premise}
World: ${sp.world}
Characters: ${sp.cast.map((c: any) => `${c.label} (id ${left.get(c.id) ?? c.id}${left.has(c.id) ? `, look: ${c.look}` : ""})`).join("; ") || "none"}
Beats:
${beats}`;
}

/** The settings switched without touching the script: what of `raw` differs from the row. Refused when the script would
 *  have to change with it (a tall film is at most a minute) or when the film follows the person's clip. */
export function switched(ep: Row, raw: any): { tier?: "standard" | "best"; aspect?: "16:9" | "9:16"; language?: "en" | "ja" } {
  const was = settingsOf(ep), aspect = raw?.aspect === "16:9" || raw?.aspect === "9:16" ? raw.aspect as "16:9" | "9:16" : null, language = raw?.language === "en" || raw?.language === "ja" ? raw.language as "en" | "ja" : null;
  const out = { ...((raw?.tier === "best" || raw?.tier === "standard") && raw.tier !== ep.tier ? { tier: raw.tier } : {}), ...(aspect && aspect !== (was.shape === "wide" ? "16:9" : "9:16") ? { aspect } : {}), ...(language && language !== was.language ? { language } : {}) };
  if (out.aspect || out.language) { const no = againRefused(ep); if (no) throw new ShortsError("again_not_this", no, 400); }
  if (out.aspect === "9:16" && (was.kind === "episode" || was.seconds > ANIME_CUSTOM.tall.max)) throw new ShortsError("shape_length", `A tall film is up to ${ANIME_CUSTOM.tall.max} seconds. Pick a shorter length with it.`, 400);
  return out;
}

const TRANSLATOR = "You translate the lines of an English anime script into natural, spoken Japanese as a Japanese TV anime would say it: casual where the character is casual, short and punchy in action, the right pronouns and sentence endings for the character (`voice` says how they sound; \"the narrator\" tells the story). `how` is how the line is said and `scene` is what happens while it is said: never translate those. The same meaning and about the same length, so it fits the same seconds. Names in katakana. Only the words said: no brackets, notes or romaji. Answer with JSON only: {\"lines\": {\"<id>\": \"<Japanese>\"}} with every id.";
const JAPANESE = /[\u3040-\u30ff\u3400-\u9fff]/;
/** "3... 2... 1...", "...", "?!": nothing in it to translate. One word ("OK!") may be the same in both languages. */
const wordsIn = (t: string) => (t.match(/\p{L}+(?:['’]\p{L}+)*/gu) ?? []).length;
/** Translations a person can ask for in an hour, across their films: each is a paid call. */
export const LINES_PER_HOUR = 60;
const askedLines = new Map<string, number[]>();
export const forgetLines = () => askedLines.clear();
/** The screenplay with every line in Japanese too; the lines that have it, and everything else, as they were. The worker
 *  would otherwise read the English words out in a Japanese film. */
export async function inJapanese(d: ShortsDeps, sp: Screenplay, user: string | null): Promise<Screenplay> {
  const said = new Map<number, string>(sp.beats.flatMap((b, i): [number, string][] => (b.line && !b.line.text_ja && !wordsIn(b.line.text) ? [[i, b.line.text]] : []))), left = () => sp.beats.flatMap((b, i) => (b.line && !b.line.text_ja && !said.has(i) ? [i] : []));
  const lost = () => new ShortsError("lines_not_translated", "The Japanese lines did not come through, so nothing was changed. Try again.", 502);
  if (user && left().length) { const now = Date.now(), recent = (askedLines.get(user) ?? []).filter((t) => now - t < 3600_000);
    if (recent.length >= LINES_PER_HOUR) throw new ShortsError("lines_many", "That is a lot of Japanese lines for one hour. Nothing was changed: try again a little later.", 429);
    askedLines.set(user, [...recent, now]); }
  for (let n = 0; n < 2 && left().length; n++) {
    const items = left().map((i) => { const b = sp.beats[i], l = b.line!, c = sp.cast.find((x) => x.id === l.who); return { id: String(i), who: c?.label ?? "the narrator", ...(c?.voice ? { voice: c.voice } : {}), ...(l.how ? { how: l.how } : {}), scene: b.what.slice(0, 200), text: l.text }; });
    let got: any; try { got = await askModel(d, { model: "claude-haiku-5-5", max_tokens: 8000, system: TRANSLATOR, messages: [{ role: "user", content: JSON.stringify(items) }] }, "anime_lines_ja", user, { attempt_ms: 45_000 }); } catch { throw lost(); }
    for (const x of items) { const t = String(got?.lines?.[x.id] ?? "").replace(/[「」\[\]]/g, "").replace(/\s+/g, " ").trim(); if (t && (JAPANESE.test(t) || (n > 0 && wordsIn(x.text) === 1)) && t.length <= SCREENPLAY_LIMITS.line_max) said.set(Number(x.id), t); }
  }
  if (left().length) throw lost();
  return said.size ? { ...sp, beats: sp.beats.map((b, i) => (said.has(i) ? { ...b, line: { ...b.line!, text_ja: said.get(i)! } } : b)) } : sp;
}
/** The film's sound line names the language its people speak. */
export const spokenIn = (sp: Screenplay, mode: AnimeMode, language: "en" | "ja"): Screenplay => ({ ...sp, sound: screenplaySound(mode, language, sp.tone ?? "action") });
