// A character's look put right in the storyboard, before the film is paid for (the ratings study, Dec 31 2026: in 16 of the
// 36 films people marked down, a character did not look as asked; nothing showed them the look until it was filmed).
// The film engine draws a character from words, and the same look is written in more than one place: in the cast, in the
// shots where it changes for good (a torn coat), and in a shot's own words ("her red hair whips round"). So a changed look
// is read once against the script, and ONLY the words that say otherwise are written again. The story, the shots, their
// times and every spoken line stay. When that read fails nothing is changed and the person is told.
import { ShortsError, askModel, type ShortsDeps } from "./studio-shorts.js";
import { screenAnimeText } from "./studio-anime.js";
import { SCREENPLAY_LIMITS, screenplayNameFaults, screenplayNames, type Screenplay, type ScreenplayCastIn } from "./studio-anime-screenplay.js";

const line = (t: unknown) => String(t ?? "").replace(/\u0000/g, "").replace(/\s+/g, " ").trim();
const LOOK_MIN = 12, LABEL_MAX = 60, WAIT_MS = 60_000;

/** Why this character's look is not changed here (null: it can be). The engine is shown a drawing of some: words that
 *  disagree with it would only half work. Someone else's character keeps the look it is known by. */
export function lookFixed(outline: any, show: { cast: any[]; bible?: any }, id: string): string | null {
  const m = show.cast.find((c) => c.id === id);
  if (m?.fan || m?.photo || m?.copied) return "This look comes from the character itself. To change it, draw your own version in the cast.";
  if (outline?.copy || outline?.toon || outline?.ref_ids?.length || outline?.look_id || show.bible?.anime?.style) return "This film is drawn from their picture. To change how they look, change them in the cast and write the film again.";
  return null;
}

/** A WOMAN'S FACE, SAID IN WORDS THAT CAN BE DRAWN (Dec 31 2026). Our test woman ("a strong build", half her head shaved, a scar)
 *  was drawn as a man in six of six films told her whole look. Saying so did not help: "Unmistakably a woman in every shot" failed in
 *  three of three, "a feminine face, never a man" in two of two; the face itself, described, was a woman's in two of two. Grown women
 *  only. Never where the person's own words speak of that face, or of one these words would contradict: theirs win.
 *  ONLY a woman said to have a strong build or a shaved head (RUGGED): an ordinary one was right without these words in three of
 *  three, and came out made up with them (pink lips, heavy lashes) in three of three. */
const RUGGED = /\b(strong|powerful|muscular|muscled)(?![- ]?(?:willed|minded))(?:ly)?[\s,-]+(?:[\p{L}-]+\s+){0,2}?(build|built|frame|body|physique|shoulders|woman)\b|\b(muscular|brawny|burly|broad-shouldered|wide-shouldered)\b|\b(broad|wide) shoulders\b|\b(shaved|shaven|undercut|buzz-?cut|buzz cut|bald)\b/iu;
const HER = /^[^.]{0,80}?\b[\p{L}-]*?woman\b/iu, HIM = /\b(man|boy|male|guy|gentleman|girl)\b/i;
const OWN_FACE = /\b(jaw\w*|lips?|lash\w*|eyelash\w*|mask\w*|helmet\w*|visor\w*|veil\w*|hooded|elder\w*|aged|aging|middle-aged|weathered|wrinkl\w*|gaunt|skull\w*|robot\w*|android|cyborg|fur|furred|scales|scaled|muzzle|snout|beak|androgynous|masculine|manly|boyish|tomboy\w*|butch)\b|(?<!years?[- ])\bold\b/i;
export const HER_FACE = "Her face is a woman's: soft jaw, full lips, long lashes.";
/** Her build beside it: with the face alone the close-ups were right (3 of 3) and the wide shots were still a man's (0 of 3).
 *  Left out when her own words give her another build. */
const OWN_BUILD = /\b(stout|stocky|burly|bulky|brawny|muscular|muscled|heavy-?set|heavily built|thickset|broad|broad-shouldered|wide-shouldered|fat|overweight|plump|chubby|curvy|pregnant|giantess)\b|\b(heavy|large|big|thick|wide|huge|massive) (build|frame|body|shoulders)\b/i;
export const herBuild = (look: string) => (OWN_BUILD.test(look) ? "" : ` Her build is a ${/\b(strong|athletic|powerful)\b/i.test(look.split(".")[0]) ? "strong " : ""}woman's: slim neck, narrow shoulders, a clear waist.`);
/** `said`: the look she is known by in this film. A later look (a torn coat) goes by it too, so her face stays one face. */
export function sureLook(look: string, said = look): string {
  const her = HER.exec(look.split(/\b(?:with|wearing|holding|carrying)\b/i)[0]);
  if (!RUGGED.test(said) || !her || HIM.test(her[0]) || OWN_FACE.test(look)) return look;
  const end = /[.!?](?=\s)/.exec(look), says = `${HER_FACE}${herBuild(look)}`;
  if (look.length + says.length + 2 > SCREENPLAY_LIMITS.look_max) return look; // (they would push her shoes out)
  return end ? `${look.slice(0, end.index + 1)} ${says}${look.slice(end.index + 1)}` : `${look.replace(/[\s.,;]+$/, "")}. ${says}`;
}
/** The script as it is ordered: `sureLook` for the characters whose words are kept whole since step one (longer than the 300
 *  letters kept before, or typed beside a picture). Anyone else, and any film without one, goes out letter for letter as it was. */
export function surePeople(sp: Screenplay, cast: any[]): Screenplay {
  const ids = new Set(cast.filter((c) => !c.fan && !c.photo && !c.copied && (c.both || String(c.describe ?? "").length > 300)).map((c) => c.id));
  if (!sp.cast.some((c) => ids.has(c.id) && sureLook(c.look) !== c.look)) return sp;
  const who = (x: string) => sp.cast.find((c) => (c.id === x || c.label === x) && ids.has(c.id));
  return { ...sp, cast: sp.cast.map((c) => (ids.has(c.id) ? { ...c, look: sureLook(c.look) } : c)), beats: sp.beats.map((b) => (b.looks?.some((l) => who(l.who)) ? { ...b, looks: b.looks.map((l) => (who(l.who) ? { ...l, look: sureLook(l.look, who(l.who)!.look) } : l)) } : b)) };
}

const S = { type: "string" } as const, I = { type: "integer" } as const, obj = (p: Record<string, unknown>) => ({ type: "object", additionalProperties: false, required: Object.keys(p), properties: p });
export const LOOK_SCHEMA = obj({ label: S, later: { type: "array", items: obj({ shot: I, look: S }) }, given: { type: "array", items: obj({ shot: I, who: S, look: S }) }, shots: { type: "array", items: obj({ shot: I, what: S, after: S }) } });
export const LOOK_KEEPER = [
  "You keep a character on model in the script of an animated film. The person who ordered the film changed how ONE character looks. You get the look as it was, the look as it is now, and the script. Make the script agree with the new look, and change nothing else.",
  "`label`: what the script calls them. Keep it, word for word, unless it says something the new look no longer has (\"the red-haired girl\" who now has black hair): then the same kind of short label, true to the new look. Never a name.",
  "`later`: each LATER LOOK given to you, written again from the new look with the same lasting change as before (the torn sleeve, the cracked mask, the coat that is gone). Every one of them, with its shot number. Empty when none was given.",
  "`given`: a LATER LOOK OF SOMEONE ELSE that has something of this character's in it (their sash tied round the seal's neck) whose colour or kind is no longer true: that look whole, with only those words changed, its shot number, and `who` as it is called there. Most films have none: an empty list.",
  "`shots`: ONLY the shots whose words say something about this character's looks that is no longer true (a colour, a garment, hair, something they carry as part of their look). Give `what` and `after` whole, with only those words changed; `after` stays empty when it was empty. Most films have none: an empty list is a good answer. Never change what happens, who does it, the camera, another character, or how anything is filmed.",
  "In `what` and `after` go on calling the character by the OLD label: it is replaced for you.",
].join("\n");
export const lookAsk = (sp: Screenplay, id: string, look: string) => { const c = sp.cast.find((x) => x.id === id)!, later = sp.beats.flatMap((b, i) => (b.looks ?? []).filter((l) => l.who === id).map((l) => `${i + 1}. ${l.look}`)),
  theirs = sp.beats.flatMap((b, i) => (b.looks ?? []).flatMap((l) => { const o = l.who === id ? null : sp.cast.find((x) => x.id === l.who); return o ? [`${i + 1}. ${o.label}: ${l.look}`] : []; }));
  return [`THE CHARACTER: ${c.label}`, `THE LOOK AS IT WAS\n${c.look}`, `THE LOOK AS IT IS NOW\n${look}`, `LATER LOOKS\n${later.join("\n") || "(none)"}`, `LATER LOOKS OF SOMEONE ELSE\n${theirs.join("\n") || "(none)"}`, `THE OTHER CHARACTERS\n${sp.cast.filter((x) => x.id !== id).map((x) => x.label).join("\n") || "(none)"}`,
    `SHOTS\n${sp.beats.map((b, i) => `${i + 1}. ${b.what}${b.after ? ` | AFTER: ${b.after}` : ""}`).join("\n")}`].join("\n\n"); };

const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), bare = (t: string) => t.replace(/^the /i, "");
/** One label for another wherever the script says it, as it stood ("The ..." at the start of a sentence). */
const relabel = (t: string, from: string, to: string) => t.replace(new RegExp(`\\b(the )?${esc(bare(from))}(?![\\p{L}\\p{N}])`, "giu"), (_m, the?: string) => `${the ?? ""}${bare(to)}`);
/** The script with the look put in; null when the answer cannot be used. Nothing of `sp` is touched. */
export function withLook(sp: Screenplay, id: string, look: string, raw: any): Screenplay | null {
  const next: Screenplay = structuredClone(sp), c = next.cast.find((x) => x.id === id); if (!c || !raw) return null;
  const had = c.label, label = line(raw.label), later = new Map<number, string>((Array.isArray(raw.later) ? raw.later : []).map((x: any) => [Number(x?.shot), line(x?.look)]));
  const ok = !!label && label.length <= LABEL_MAX && !next.cast.some((x) => x.id !== id && bare(x.label).toLowerCase() === bare(label).toLowerCase());
  for (const x of (Array.isArray(raw.shots) ? raw.shots : []) as any[]) {
    const b = next.beats[Number(x?.shot) - 1], what = line(x?.what), after = line(x?.after); if (!b) continue;
    // (the same people in it, and about as long: anything else is another shot, and the one there stays)
    const says = (t: string, l: string) => t.toLowerCase().includes(bare(l).toLowerCase());
    if (what.length < 4 || what.length > Math.max(b.what.length * 1.4, b.what.length + 80) || what.length > SCREENPLAY_LIMITS.what_max || sp.cast.some((k) => says(b.what, k.label) !== says(what, k.label))) continue;
    if (what !== b.what) { b.what = what; delete b.soft; }
    if (b.after && after && after.length <= Math.max(b.after.length * 1.4, b.after.length + 60)) b.after = after;
  }
  for (const [i, b] of next.beats.entries()) for (const l of b.looks ?? []) if (l.who === id) {
    const now = later.get(i + 1); if (!now || now.length < LOOK_MIN) return null; l.look = now.slice(0, SCREENPLAY_LIMITS.look_max); }
  // (a thing of theirs on someone else: that one's look from there on; about as long, or the one there stays)
  for (const x of (Array.isArray(raw.given) ? raw.given : []) as any[]) { const o = sp.cast.find((k) => k.id !== id && bare(k.label).toLowerCase() === bare(line(x?.who)).toLowerCase()), l = o && next.beats[Number(x?.shot) - 1]?.looks?.find((k) => k.who === o.id), now = line(x?.look);
    if (l && now.length >= l.look.length * 0.7 && now.length <= Math.max(l.look.length * 1.3, l.look.length + 60)) l.look = now.slice(0, SCREENPLAY_LIMITS.look_max); }
  c.look = look;
  if (ok && label !== had) {
    const to = (t: string) => relabel(t, had, label); c.label = label; next.premise = to(next.premise); next.world = to(next.world);
    for (const b of next.beats) { b.what = to(b.what); b.camera = to(b.camera); b.sound = to(b.sound); if (b.soft) b.soft = to(b.soft); if (b.after) b.after = to(b.after); }
  }
  return next;
}

/** One character of a storyboard, looking as the person says now. */
export async function changeLook(d: ShortsDeps, outline: any, show: { cast: any[]; bible?: any }, raw: any, cast: ScreenplayCastIn[], user: string): Promise<any> {
  const sp = outline?.screenplay as Screenplay | undefined, id = String(raw?.id ?? ""), c = sp?.cast.find((x) => x.id === id), look = line(raw?.look), max = SCREENPLAY_LIMITS.look_max;
  if (!sp || !c) throw new ShortsError("look_unknown", "That character is not in this storyboard any more.", 400);
  const fixed = lookFixed(outline, show, id); if (fixed) throw new ShortsError("look_fixed", fixed, 400);
  if (look.length < LOOK_MIN) throw new ShortsError("look_short", "Say how they look: hair, face, clothes and colours.", 400);
  if (look.length > max) throw new ShortsError("look_long", `A look is up to ${max.toLocaleString("en-US")} characters here. Shorten it a little.`, 400);
  const refused = screenAnimeText(look); if (refused) throw new ShortsError("anime_refused", refused, 422);
  if (screenplayNameFaults({ premise: "", world: "", cast: [{ ...c, look }], beats: [] }, screenplayNames(cast)).length) throw new ShortsError("look_named", "Describe them by how they look, without a name: the film engine only knows them by their looks.", 422);
  if (look === c.look) return outline;
  const env = d.env ?? process.env;
  const out = await askModel(d, { model: env.STUDIO_ANIME_LOOKS_MODEL || "claude-opus-5-5", max_tokens: 12_000, system: LOOK_KEEPER, output_config: { effort: "low", format: { type: "json_schema", schema: LOOK_SCHEMA } }, messages: [{ role: "user", content: lookAsk(sp, id, look) }] }, "anime_look", user, { attempt_ms: WAIT_MS })
    .catch((e: any) => { (d.log ?? console.log)(`[anime] a changed look was not read: ${String(e?.message ?? e).slice(0, 120)}`); return null; });
  const next = withLook(sp, id, look, out);
  if (!next || screenplayNameFaults(next, screenplayNames(cast)).length > screenplayNameFaults(sp, screenplayNames(cast)).length || screenAnimeText(next.beats.map((b) => b.what).join(" "), { written: true })) throw new ShortsError("look_not_saved", "That look could not be saved just now. Nothing was changed. Try again.", 503, true);
  (d.log ?? console.log)(`[anime] a look changed in the storyboard ${JSON.stringify({ shots: next.beats.filter((b, i) => b.what !== sp.beats[i].what).length, later: next.beats.filter((b) => b.looks?.some((l) => l.who === id)).length, label: next.cast.find((x) => x.id === id)!.label !== c.label })}`);
  return { ...outline, screenplay: next, looks_changed: [...new Set([...(outline.looks_changed ?? []), id])] };
}
