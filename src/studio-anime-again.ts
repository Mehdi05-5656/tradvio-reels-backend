// A storyboard's settings changed after it was written (owner, Dec 26 2026: "anything here that can be editable after
// the script is ready, allow it to still be an option at this point"). Quality only changes how the film is drawn and
// its price, so it is switched on the row (PATCH `tier`). The length, the shape, how it is told and the voice are what
// the script was written FOR (its timing, its framing, its lines), so the script is written again in the same
// storyboard, free: the same story, as it reads now with the person's own changes, told for the new settings.
import { ShortsError } from "./studio-shorts.js";
import type { AnimeMode } from "./studio-anime.js";

export type FilmSettings = { kind: "episode" | "short"; seconds: number; shape: "wide" | "tall"; mode: AnimeMode; language: "en" | "ja" };
type Row = { mode: AnimeMode; language?: string | null; kind?: string | null; aspect?: string | null; seconds?: number | null; minutes?: number | null; tier: string; outline: any };

export const settingsOf = (ep: Row): FilmSettings => { const kind = ep.kind === "short" ? "short" as const : "episode" as const;
  return { kind, seconds: Number(ep.seconds ?? ep.outline?.seconds ?? Number(ep.minutes) * 60), shape: (ep.aspect ?? (kind === "short" ? "9:16" : "16:9")) === "16:9" ? "wide" : "tall", mode: ep.mode, language: ep.language === "ja" ? "ja" : "en" }; };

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

/** What the writer is told about the storyboard the person has: its story stays, told for the new settings. */
export function againWords(ep: Row, now: FilmSettings): string {
  const was = settingsOf(ep), sp = ep.outline.screenplay, label = (id: string) => sp.cast.find((c: any) => c.id === id)?.label ?? (id === "narrator" ? "the narrator" : id);
  const beats = sp.beats.map((b: any) => `${b.from}-${b.to} s: ${b.what}${b.line ? ` [${label(b.line.who)}: "${b.line.text}"]` : ""}`).join("\n");
  const how = [
    now.seconds > was.seconds ? `It was ${was.seconds} seconds and is now ${now.seconds}: give the extra time to the same action (longer exchanges, reactions, camera moves, held moments), never to a new plot, place or character.` : "",
    now.seconds < was.seconds ? `It was ${was.seconds} seconds and is now ${now.seconds}: keep the opening, the beats that carry the story, the turn and the ending; let the smaller moments between them go.` : "",
    now.shape !== was.shape ? (now.shape === "tall" ? "It was widescreen and is now upright: stage every beat again for a tall frame." : "It was upright and is now widescreen: stage every beat again for a wide frame.") : "",
    now.mode !== was.mode ? (now.mode === "action" ? "Nobody speaks any more: what the lines said is told by what we see and hear." : now.mode === "narrated" ? "A narrator now tells it: write the narration over the same events; the characters do not speak." : "The characters now speak: give them short lines that belong to the same events.") : ""].filter(Boolean).join(" ");
  return `THE STORYBOARD THE PERSON HAS. They have read it, changed what they wanted in it, and like its story. Tell the SAME story: the same characters with the same labels and looks, the same place, the same events in the same order, the same ending. Where it differs from anything else in this request, the storyboard wins. ${how}
Premise: ${sp.premise}
World: ${sp.world}
Characters: ${sp.cast.map((c: any) => `${c.label} (id ${c.id})`).join("; ") || "none"}
Beats:
${beats}`;
}
