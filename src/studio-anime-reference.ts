// SEKAI one-off: a reference clip the film follows (owner, Dec 20 2026: "put in a reference of any random anime video
// I watched on TikTok and say use the reference, and it'll automatically follow the style and everything with the
// characters fighting, and make the script for it according to the reference").
// The clip is watched ONCE by Gemini (the writer's own model, through our fal account's OpenRouter route): a small copy
// (480p, made here with ffmpeg from a signed link; 14 MB and 5.6 MB copies were read, Dec 20 2026; a whole phone clip of
// 100 MB+ cannot go inline in a request) goes inline, and the read comes back as timed shots (what happens, the camera, the effects, the sound), the world, the
// drawing style and the ROLES (what each person does, never what they look like). The read is kept on the upload
// (probe.animeref), so the next storyboard from the same clip costs nothing.
// What is copied: the look, the moves, the camera, the timing, the place. What is NOT: the clip's characters (names or
// designs). The person's characters play the roles; with none, the writer invents new ones.
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { command } from "./video-render.js";
import { probeSeconds } from "./studio-recast.js";
import { recordCost } from "./studio-costs.js";
import { ShortsError, type ShortsDeps } from "./studio-shorts.js";

// (the clip is read by ffmpeg from a signed link, never held whole in the web service's memory; a picture is downloaded)
export const ANIME_REF_LIMITS = { max_seconds: 180, inline_bytes: 16_000_000, video_bytes: 500_000_000, image_bytes: 20_000_000, shots: 220, scenes: 24, field: 500, style: 1500 } as const;
export const ANIME_REF_MODEL = "google/gemini-4-hydrogen";
const OPENROUTER = "https://fal.run/openrouter/router/openai/v1/chat/completions";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const clip = (v: unknown, n: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const r1 = (x: unknown) => Math.round((Number(x) || 0) * 10) / 10;

export type AnimeRefShot = { from: number; to: number; camera: string; what: string; effects: string; sound: string };
export type AnimeReference = { v: 1; kind: "video" | "image"; seconds: number | null;
  /** one line: what happens in it, by roles */ story: string; world: string;
  /** the drawing style, as a video engine needs it */ style: string;
  /** who is in it, by what they do; `avoid`: their most visible traits, only so OUR designs differ (never drawn) */ roles: Array<{ role: string; does: string; avoid: string }>;
  shots: AnimeRefShot[];
  /** its plot, scene by scene (Dec 24 2026; a read from before has none) */ scenes?: AnimeRefScene[] };
export type AnimeRefScene = { from: number; to: number; place: string; who: string; what: string; /** who fills its background (Dec 24 2026; "" when nobody) */ crowd?: string };

const S = { type: "string" } as const, N = { type: "number" } as const;
export const ANIME_REF_SCHEMA = { type: "object", additionalProperties: false, required: ["story", "world", "style", "roles", "scenes", "shots"], properties: {
  story: S, world: S, style: S,
  roles: { type: "array", items: { type: "object", additionalProperties: false, required: ["role", "does", "avoid"], properties: { role: S, does: S, avoid: S } } },
  scenes: { type: "array", items: { type: "object", additionalProperties: false, required: ["from", "to", "place", "who", "crowd", "what"], properties: { from: N, to: N, place: S, who: S, crowd: S, what: S } } },
  shots: { type: "array", items: { type: "object", additionalProperties: false, required: ["from", "to", "camera", "what", "effects", "sound"], properties: { from: N, to: N, camera: S, what: S, effects: S, sound: S } } } } } as const;

export const ANIME_REF_READER = (kind: "video" | "image", seconds: number | null) => [
  kind === "video" ? `Watch this ${seconds ?? ""} s anime clip closely, start to end.` : "Study this anime picture closely.",
  "A film studio will make a NEW film that copies its look, its action, its camera and its timing exactly, with DIFFERENT characters. Write down everything they need, in plain observable words:",
  "- `shots`: every shot in order, timed in seconds from the start (`from`, `to`, contiguous, steps of 0.1 s). `camera`: the move and framing (\"fast whip-pan left to a low wide\", \"slow push-in on the face\"). `what`: exactly what happens, by role (\"the challenger punches the calm one in the cheek; the calm one does not move\"), with positions (screen LEFT/RIGHT), poses, expressions and consequences; never a person's hair, face, clothes or anything worn (an object they USE in the action, like a cup or a sword, is fine). `effects`: the drawn effects (fire aura, purple lightning, speed lines, impact frames, debris, dust, smears, inverted frames). `sound`: what is heard (impacts, wind, silence; a spoken line by role and its meaning, never a name).",
  "- `roles`: each person in it by ROLE (\"the challenger\", \"the calm old master\") and what they DO and can do (their powers by how they look in motion), never what they look like in `role` or `does`. In `avoid`, list ONLY their most recognisable visible traits in a few words (hair colour and style, outfit and its colours, any signature accessory or mark): the studio uses this list to make its new characters look clearly DIFFERENT. Those designs belong to someone else and will not be copied.",
  // (Dec 24 2026, the owner's 2:46 clip: a cream ring under neutral light was written "golden", and the whole film came out yellow)
  "- `scenes`: its PLOT from the first second to the last, as 4 to 20 scenes in order (`from`, `to` in seconds; the last one ends when the clip ends). `place`: where, and what that spot LOOKS like in 15 to 35 words: indoors or open, what is right behind them, the walls, furniture and floor with their true colours, how bright or dark it is (\"a small kitchen at night: green tiled walls, a steel sink under one bare bulb, a scratched wooden table, rain on a black window\"); the same words again when the clip comes back to it. `who`: the roles IN that scene and nobody else. `crowd`: the background people seen behind or around them, 10 to 30 words: how many and how close together, where they are, what KINDS of people, how much their looks differ, how finished they are drawn, what they do (\"dozens of schoolchildren filling a playground, every face and uniform drawn, waving\"); no names and nobody's exact design; \"\" when nobody else is seen. `what`: what happens and what it changes, one to three sentences: who does what to whom, what is said and means (the rules, a threat, a joke, a call), how those who watch react, every turn, every running joke, who is winning. The last scene says exactly how it ends: who wins and how, who loses, what the others do. A title card, a logo or an advert at its start or end is not a scene: leave it out.",
  "- `world`: the place, the ground and its exact pattern and colours, the walls or edges, what is behind, the sky and its colour, the time of day and the light with its true colour (\"a round ring of cream tiles with thin gold circles, open to a deep navy starry sky, clean neutral white light\"). Say neutral or white when it is: never call light golden or warm unless every shot is clearly tinted.",
  "- `style`: the LOOK as a video engine needs it to draw a new film that could be mistaken for this clip: line art (weight, colour, taper, how much inner detail); shading (how many tones, hard or soft edges, gradients, hatching); colour (palette with the true colours of the largest areas, saturation, the colour grade or none, rim and bounce light); TEXTURE and finish (film grain, paper or canvas texture, glow and bloom, chromatic fringes, lens flares, haze, sharp or soft); backgrounds (painted, photo-like, flat, 3D); hand-drawn 2D, 3D cel-shaded or a mix; the effects' style (fire, energy, debris, speed lines); the motion (smears, impact frames, camera shake, held drawings or smooth, frame-rate feel); the lens (wide-angle distortion, depth of field). End with what most sets it apart from ordinary TV anime. 120 to 220 words.",
  "- `story`: one line of what happens, by roles.",
  "Never write the name of any character, show, studio, franchise, technique or real person, even if you recognise them.",
].join("\n");

/** The read of the model's answer, trimmed and timed; null when nothing usable came back. */
export function animeReferenceFrom(raw: any, kind: "video" | "image", seconds: number | null): AnimeReference | null {
  const L = ANIME_REF_LIMITS;
  const shots = (Array.isArray(raw?.shots) ? raw.shots : []).slice(0, L.shots).map((s: any) => ({ from: r1(s?.from), to: r1(s?.to), camera: clip(s?.camera, 200), what: clip(s?.what, L.field), effects: clip(s?.effects, 300), sound: clip(s?.sound, 200) }))
    .filter((s: AnimeRefShot) => s.what && s.to > s.from).sort((a: AnimeRefShot, b: AnimeRefShot) => a.from - b.from);
  const scenes = (Array.isArray(raw?.scenes) ? raw.scenes : []).slice(0, L.scenes).map((s: any) => ({ from: r1(s?.from), to: r1(s?.to), place: clip(s?.place, 260), who: clip(s?.who, 200), crowd: clip(s?.crowd, 260), what: clip(s?.what, 700) })).filter((s: AnimeRefScene) => s.what && s.to > s.from).sort((a: AnimeRefScene, b: AnimeRefScene) => a.from - b.from);
  const r: AnimeReference = { v: 1, kind, seconds, ...(kind === "video" ? { scenes } : {}), story: clip(raw?.story, 400), world: clip(raw?.world, 400), style: clip(raw?.style, L.style),
    roles: (Array.isArray(raw?.roles) ? raw.roles : []).slice(0, 6).map((x: any) => ({ role: clip(x?.role, 60), does: clip(x?.does, 300), avoid: clip(x?.avoid, 200) })).filter((x: any) => x.role), shots };
  if (!r.style || r.style.length < 40) return null;
  if (kind === "video" && shots.length < 2) return null;
  return r;
}

/** Whether a read stops well before its clip ends (Dec 24 2026: 60 shots were kept at most, and the owner's 166 s clip
 *  was known to 104 s only: its last minute, with the ending, never reached the writer). */
export const refCutShort = (r: Pick<AnimeReference, "kind" | "seconds" | "shots" | "scenes">) => r.kind === "video" && !!r.seconds && Math.max(0, r.shots.at(-1)?.to ?? 0) < r.seconds - Math.max(4, r.seconds * 0.08);
/** A clip often ends on a black screen. That is where it stops, not a shot: copied as one, the film ends on a second of nothing
 *  (Dec 27 2026). Only an ending whose words say nothing else ("The screen cuts to solid black."); a picture that fades out stays. */
const BLANK_END = /^(?:(?:the|a)\s+)?(?:(?:whole|entire|final|last)\s+)?(?:(?:screen|picture|frame|image|scene|clip|video|shot|view)\s+)?(?:(?:quickly|slowly|abruptly|suddenly|then|finally)\s+)?(?:is|goes|turns|stays|remains|cuts|fades|smash[- ]cuts|cut|fade|holds|becomes)?\s*(?:out\s+)?(?:to|on|into|in)?\s*(?:an?\s+)?(?:(?:solid|pure|plain|full|total|complete|completely|entirely|fully|empty|silent|blank)\s+)*(?:black(?:\s+(?:screen|frame|picture|background))?|blackness)[.!]?$/i;
export function offBlankEnd(r: AnimeReference): AnimeReference {
  if (r.kind !== "video") return r;
  const shots = [...r.shots]; while (shots.length > 2 && BLANK_END.test(shots.at(-1)!.what.trim())) shots.pop();
  if (shots.length === r.shots.length) return r;
  const end = shots.at(-1)!.to, scenes = (r.scenes ?? []).filter((s) => !(s.from >= end - 0.05 && BLANK_END.test(s.what.trim())));
  return { ...r, shots, ...(r.scenes ? { scenes } : {}), ...(r.seconds ? { seconds: Math.min(r.seconds, end) } : {}) };
}
/** The writer's own craft asks for ink impact frames on every hit; in a film copied from a clip that has none they are a white hole
 *  in it (Dec 27 2026: "two stark ink impact frames" written into a painted storybook clip's grazed cheek). A clip that has them
 *  keeps them; a still picture cannot say. */
const INK_FLASH = /impact[- ]frame|(?:ink|white|black|negative|inverted|colou?r)[- ](?:flash|frame|splatter)|inverted|flash[- ]frame/i;
export const refFlashes = (r: AnimeReference) => r.kind !== "video" || INK_FLASH.test([r.style, ...r.shots.flatMap((s) => [s.what, s.effects])].join(" "));
const NO_FLASHES = "THE CLIP HAS NO IMPACT FRAMES, whatever the craft rules say: never write an ink, white, black, negative or inverted frame, or a flash that fills the picture. A hit is shown the way the clip shows one: the contact itself, dust, debris, what it does to them.";
/** The clip's plot in order, without its shots or its camera. */
export function refPlot(r: AnimeReference): string[] {
  return (r.scenes ?? []).map((s, i) => `${i + 1}. (${s.from}-${s.to} s${s.place ? `, ${s.place}` : ""}${s.who ? `; there: ${s.who}` : ""}${s.crowd ? `; in the background: ${s.crowd}` : ""}) ${s.what}`);
}

/** What the writer is told about the reference. `follow`: copy its action, camera and timing (the person's words, when
 *  given, change what they say); else only its look and world. `cast`: how many of the person's characters there are. */
/** `casting` (Copy an animation, Dec 21 2026): who plays each role, as the person chose it (their copies of the clip's
 *  own characters, characters of theirs, or new ones); it replaces the default casting and the rule against the clip's
 *  people, because a copy IS the clip's people. */
/** How a film uses its reference clip: "follow" its events shot by shot, "look" only its look, or (UTSUSHI, owner Dec 21
 *  2026: "we are way too strict on the whole idea of copying it exactly; it should be similar rather than a 1 to 1 copy
 *  ... unique and the same if you will") "inspire": its kind of story, its arc and energy and its overall world, told
 *  its own way, each character fighting in their own manner. */
export type RefUse = "follow" | "look" | "inspire";
/** What the person changed in a copy (UTSUSHI): a "new" part is theirs, the rest stays the clip's. */
export type RefChoice = { setting?: "same" | "new"; story?: "same" | "new"; characters?: string };
export function animeReferenceWords(clip: AnimeReference, use: boolean | RefUse, cast: number, seconds: number, casting?: string, choice?: RefChoice): string {
  const r = offBlankEnd(clip), blank = r !== clip ? "The clip then stops on a black screen: that is not a shot. This film's last shot is its last picture, held to its last second, with no black screen after it." : "", flash = refFlashes(r) ? "" : NO_FLASHES;
  const how: RefUse = use === true ? "follow" : use === false ? "look" : use;
  // (owner, Dec 21 2026, a quiet old-woman-and-tiger clip with New place, New characters and New story came out as a
  //  rooftop sword duel: "its goal should have been something similar in a different context and setting". Whatever
  //  the person changes, the clip stays the spine: its kind of film, its roles and their bond, its feeling and arc.)
  if (how === "inspire") {
    const place = choice?.setting === "new", story = choice?.story === "new", fresh = !casting && !cast, plot = story ? [] : refPlot(r);
    const av = fresh ? r.roles.filter((x) => x.avoid).map((x) => `${x.role}: ${x.avoid}`) : [];
    return [
      // (owner, Dec 24 2026, of his copy: "not supposed to be the EXACT same ... but there are still things it should keep as a
      //  general rule ... the same story plot but executed different": with the plot in one line, the crowd, the rules, the
      //  grab and who won were all lost)
      plot.length ? "THE REFERENCE CLIP: this film tells THE SAME STORY, executed its OWN way. KEEP its plot below: the same scenes in the same order, about the same share of the time each, who is in each one and where (" + (place ? "in the person's own place" : "describe each place in `places` as its scenes do, its walls, furniture, floor and darkness: never move an indoor scene outdoors, never add a view, a balcony or lights they do not have; where its scenes have background people, the place's `crowd` has them too: as many, as close, as varied and as finished, but new people") + "), what every scene changes, the lines' meaning, how those who watch react, its running jokes, who wins and how it ends. MAKE YOUR OWN: the shots, framings, camera moves, choreography of each exchange, effects and the exact words said: never copy its shots one by one."
        : "THE REFERENCE CLIP is the person's INSPIRATION, not a plan to copy. Make a film that clearly feels like ITS COUSIN but is its OWN: the same kind of story and the same arc in spirit (who meets or faces whom, the turn, how it ends), the same genre, feeling, energy and pace. Write YOUR OWN shots, camera moves, action, effects and timing: never copy its shots one by one or in the same order, never reproduce a framing, a gag or an effect from it beat for beat.",
      "THE CLIP'S KIND OF FILM WINS over any genre above: a fight or a chase stays a fight; a quiet, tender, funny, eerie or sad clip with no fight stays that, with NO fight, no weapons and no battle (choose tone \"drama\" for a feeling), whatever else the person changed.",
      `The idea in one line: ${r.story}`,
      ...(plot.length ? [`ITS PLOT, SCENE BY SCENE${r.seconds ? ` (it runs ${r.seconds} s, this film ${seconds} s${r.seconds > seconds + 2 ? ": keep the order, the turns and the ending, and merge or drop the smallest scenes" : r.seconds < seconds - 2 ? ": give each scene more room, add no new story" : ""})` : ""}:`, ...plot, blank] : []),
      flash,
      place ? `THE PLACE IS THE PERSON'S (given with their words below): move this same kind of story into it. Keep the clip's mood, weather and light where they fit the new place (the clip's own world, for reference only: ${r.world}).`
        : `Its overall world (the same kind of place, season, light and mood, seen from your own angles, not the same shots; keep its ground, its colours and the true colour of its light): ${r.world}`,
      story ? "THE STORY IS THE PERSON'S (their idea below says WHAT HAPPENS): tell it THE CLIP'S WAY: the same kind of film and feeling, the same roles and the same bond or rivalry between them, the same emotional shape. Where their words say something the clip does not, their words win; never drop the clip's spirit for a generic plot."
        : "",
      `Its people, by role: ${r.roles.map((x) => `${x.role} (${x.does})`).join("; ") || "see its story"}.`,
      casting ? `CASTING (the person's choice; follow it exactly): ${casting}`
        : cast ? "CASTING: the person's characters play these roles: give each role to the character who fits it best, and keep the roles' bond."
        : "CASTING: invent ORIGINAL characters for these SAME roles: the same kind of being in each role and the same bond between them (an elder stays an elder or someone as frail, a giant animal stays a giant creature, a child stays a child, a rival stays a rival), each a NEW design clearly different from the clip's own.",
      av.length ? `THE CLIP'S OWN PEOPLE LOOK LIKE THIS (for you only, so nobody in this film resembles them; never write these traits): ${av.join("; ")}.` : "",
      "WHEN IT IS A FIGHT, HOW EACH ONE FIGHTS: every character fights in their OWN way, and no two the same. A FAMOUS character (marked so in the cast) uses their real signature moves, powers, props and personality from their own story. An ORIGINAL character gets moves you invent that come from who they are, what they look like and what they carry (claws, horns, a weapon, a cloak, an element), in line with their nature. Show each one's style clearly at least once. When it is not a fight, each one ACTS in their own way, true to their nature, the same way.",
    ].filter(Boolean).join("\n");
  }
  if (how === "look") return [
    "THE REFERENCE (its LOOK only): the person gave a clip whose look this film copies. The style is already in the art line; use its world and light if the person's idea does not say otherwise. Follow the person's idea or script for what happens, never the clip's events.",
    `Its world: ${r.world}`,
    ...(flash ? [flash] : []),
  ].join("\n");
  const len = r.seconds ? (r.seconds > seconds + 2 ? ` It runs ${r.seconds} s and this film is ${seconds} s: keep its shape and its biggest moments in the same order, tightened (merge or drop the smallest shots, never the key hits or the ending).` : r.seconds < seconds - 2 ? ` It runs ${r.seconds} s and this film is ${seconds} s: follow it beat for beat, then fill the extra time with DETAIL in its style (held moments, reactions, a bigger build to its peak), never a new story.` : " It is about the same length as this film: follow it beat for beat, at its timing.") : "";
  return [
    "THE REFERENCE CLIP: the person gave a clip and wants THIS FILM TO FOLLOW IT. Copy its events in order, its choreography (who does what to whom, where on screen), its camera moves, its timing and rhythm, its effects and its world. It is the plan for the film; where the person's own words below say something different, their words win.",
    `What happens in it: ${r.story}`,
    `Its world (keep it): ${r.world}`,
    `Its people, by role: ${r.roles.map((x) => `${x.role} (${x.does})`).join("; ") || "see the shots"}.`,
    // (a customer, Dec 21 2026, cast their own Mark and Thragg in a clip of Mark and Thragg: told to look like nobody
    //  in the clip, the writer pulled them away from themselves) only when no character of the person's plays a role
    ...(casting || cast ? [] : (() => { const av = r.roles.filter((x) => x.avoid).map((x) => `${x.role}: ${x.avoid}`); return av.length ? [`THE CLIP'S OWN PEOPLE LOOK LIKE THIS (for you only, so nobody in this film resembles them; never write these traits): ${av.join("; ")}.`] : []; })()),
    // (owner, Dec 20 2026: "use the characters uploaded and their relevant powers, unless otherwise specified (or known,
    //  e.g. Hulk vs Conquest), and it remakes the fight according to the blueprint / structure of the reference")
    casting ? `CASTING (the person's choice; follow it exactly): ${casting}` : cast ? `CASTING: the person's characters play these roles: give each role to the character who fits it best (who they are, how they act, what they can do), unless the person's words say who plays whom; a role left over is an extra x1, x2 with an ORIGINAL design. They keep THEIR OWN looks AND THEIR OWN POWERS: wherever the clip's person uses a power, the character playing that role uses THEIR OWN closest move instead (a famous character's known moves as listed above; an original's from their description), on the same beat, with the same camera, timing and impact. The clip's own powers (its fire, lightning, auras) are used only by a character who has no powers of their own, or when the person's words ask for them.`
      : "CASTING: the person gave no characters: invent ORIGINAL characters for these roles (x1, x2...), each a NEW design of your own that is clearly DIFFERENT from the clip's people above: another hair colour AND hairstyle, another outfit in other colours, none of their accessories or marks, a different age or build where it fits the role. Full design notes.",
    casting ? "" : "Never copy the clip's characters' looks or names.",
    `Its shots, timed:${len}`,
    ...r.shots.map((s) => `${s.from}-${s.to} s | camera: ${s.camera} | ${s.what}${s.effects ? ` | effects: ${s.effects}` : ""}${s.sound ? ` | sound: ${s.sound}` : ""}`),
    ...(blank ? [blank] : []), ...(flash ? [flash] : []),
  ].join("\n");
}

/** The art line's style from the reference (before the craft lines). */
export const animeReferenceStyle = (r: AnimeReference) => `STYLE (copied from the person's reference clip): ${r.style}`;

export type AnimeRefDeps = ShortsDeps & { light?: (file: string, out: string, seconds: number) => Promise<void>; probe?: (file: string) => Promise<number> };
/** A small copy the model can take inline: 480p (360p for a long clip), low bitrate, quiet sound kept.
 *  The clip is a link, opened twice: once for the picture, once for the sound. Some phone editors save all the picture
 *  first and all the sound after it; read as one, every moment jumped between the two ends of the file, a new request each
 *  time (Dec 26 2026, a 129 s clip of 20 MB: not done in the 240 s it gets; opened twice, 10 s, the same copy). */
export async function lightCopy(file: string, out: string, seconds: number) {
  const h = seconds > 90 ? 360 : 480, crf = seconds > 90 ? 32 : 30;
  await command("ffmpeg", ["-v", "error", "-nostdin", "-y", "-i", file, "-i", file, "-map", "0:V:0", "-map", "1:a:0?", "-t", String(ANIME_REF_LIMITS.max_seconds), "-vf", `scale=-2:${h}`, "-c:v", "libx264", "-preset", "veryfast", "-crf", String(crf), "-c:a", "aac", "-b:a", "48k", "-ac", "1", "-movflags", "+faststart", out], undefined, 240_000);
}
/** The small copy, whole or not at all. One that was stopped part way is a file no one can open, and the reader answers it
 *  with "403 Blocked by Google": a customer was told five times to try another clip, for a clip that was fine (Dec 26 2026). */
export async function wholeLightCopy(light: NonNullable<AnimeRefDeps["light"]>, file: string, out: string, seconds: number, log: (l: string) => void, id: string): Promise<void> {
  const t = Date.now();
  try { await light(file, out, seconds); }
  catch (e) { await rm(out, { force: true }).catch(() => undefined);
    const why = String((e as Error)?.message ?? e).replace(/https?:\S+/g, "(link)").slice(0, 200), ms = Date.now() - t; log(`[anime] small copy not made ${JSON.stringify({ asset: id, seconds, ms, error: why })}`);
    // (a file that is no video fails at once and is theirs to change; one that ran out of time is ours)
    if (why === "process_aborted" || ms > 60_000) throw new ShortsError("anime_reference_slow", "Your clip is fine, but preparing it took too long on our side. Try again in a minute; nothing was charged.", 502, true); }
}

/** The person's reference, watched (or the read kept on the upload; a read from before `avoid` is read again). Refused with a plain reason when it cannot be used. */
export async function readAnimeReference(sb: SupabaseClient, d: AnimeRefDeps, u: string, assetId: unknown): Promise<AnimeReference & { asset_id: string }> {
  const id = String(assetId ?? "");
  if (!UUID_RE.test(id)) throw new ShortsError("anime_reference", "That reference is not in your library.", 400);
  const a = await sb.from("studio_assets").select("id,kind,object_key,status,probe,bytes").eq("id", id).eq("user_id", u).maybeSingle();
  if (a.error) throw a.error;
  const row: any = a.data;
  if (!row || row.status !== "ready" || !["video", "image"].includes(row.kind)) throw new ShortsError("anime_reference", "That reference is not ready yet. Wait for it to finish uploading.", 409);
  // (a clip read before its scenes were written down is watched once more; when that fails, the old read serves)
  const kept = row.probe?.animeref, whole = kept?.v === 1 && kept.style && Array.isArray(kept.roles) && kept.roles.every((x: any) => typeof x?.avoid === "string");
  if (whole && (row.kind !== "video" || (Array.isArray(kept.scenes) && kept.scenes.every((s: any) => typeof s?.crowd === "string")))) return { ...kept, asset_id: id };
  try { return await watchReference(sb, d, u, id, row); } catch (e) { if (whole) return { ...kept, asset_id: id }; throw e; }
}
async function watchReference(sb: SupabaseClient, d: AnimeRefDeps, u: string, id: string, row: any): Promise<AnimeReference & { asset_id: string }> {
  const env = d.env ?? process.env, key = String(env.FAL_KEY ?? "").trim();
  if (!key) throw new ShortsError("anime_not_set_up", "Reading a reference is not set up yet.", 503);
  const kind: "video" | "image" = row.kind === "video" ? "video" : "image";
  const size = Number(row.bytes) || 0;
  if (kind === "video" && size > ANIME_REF_LIMITS.video_bytes) throw new ShortsError("anime_reference", "That clip is too big to read (over 500 MB). Use a shorter part of it, or a phone-size copy.", 422);
  if (kind === "image" && size > ANIME_REF_LIMITS.image_bytes) throw new ShortsError("anime_reference", "That picture is too big to read (over 20 MB). Try a smaller copy.", 422);
  let part: any, seconds: number | null = null;
  if (kind === "image") { const dl = await sb.storage.from("studio-uploads").download(row.object_key);
    if (dl.error || !dl.data) throw new ShortsError("anime_reference", "That reference could not be read. Try another file.", 422);
    const bytes = Buffer.from(await dl.data.arrayBuffer()); part = { type: "image_url", image_url: { url: `data:${/\.png$/i.test(row.object_key) ? "image/png" : /\.webp$/i.test(row.object_key) ? "image/webp" : "image/jpeg"};base64,${bytes.toString("base64")}` } }; }
  else {
    const dir = await mkdtemp(join(tmpdir(), "c8-animeref-"));
    try {
      const link = await sb.storage.from("studio-uploads").createSignedUrl(row.object_key, 900);
      const f = link.data?.signedUrl; if (link.error || !f) throw new ShortsError("anime_reference", "That reference could not be read. Try another file.", 422);
      const small = join(dir, "small.mp4");
      seconds = r1((await (d.probe ?? probeSeconds)(f).catch(() => 0)) || 0);
      if (!(seconds > 0.5)) throw new ShortsError("anime_reference", "That video could not be read. Try an MP4 or MOV.", 422);
      if (seconds > ANIME_REF_LIMITS.max_seconds) throw new ShortsError("anime_reference", `That clip is ${Math.round(seconds)} seconds. Use one of up to ${ANIME_REF_LIMITS.max_seconds / 60} minutes, or the part you want.`, 422);
      await wholeLightCopy(d.light ?? lightCopy, f, small, seconds, d.log ?? ((l: string) => console.log(l)), id);
      const size = await stat(small).then((s) => s.size).catch(() => 0);
      if (!size) throw new ShortsError("anime_reference", "That video could not be read. Try an MP4 or MOV.", 422);
      if (size > ANIME_REF_LIMITS.inline_bytes) throw new ShortsError("anime_reference", "That clip is too heavy to read. Try a shorter part of it.", 422);
      part = { type: "video_url", video_url: { url: `data:video/mp4;base64,${(await readFile(small)).toString("base64")}` } };
    } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
  }
  const body = { model: ANIME_REF_MODEL, max_tokens: 40000, reasoning: { max_tokens: 3000 }, temperature: 0.2,
    messages: [{ role: "user", content: [{ type: "text", text: ANIME_REF_READER(kind, seconds) }, part] }],
    response_format: { type: "json_schema", json_schema: { name: "reference", strict: true, schema: ANIME_REF_SCHEMA } } };
  const log = d.log ?? ((l: string) => console.log(l));
  let short: AnimeReference | null = null;
  const keepRead = async (read: AnimeReference) => {
    await sb.from("studio_assets").update({ probe: { ...(row.probe ?? {}), animeref: { ...read, at: new Date().toISOString() } }, updated_at: new Date().toISOString() }).eq("id", id).eq("user_id", u);
    log(`[anime] reference read ${JSON.stringify({ asset: id, kind, seconds, shots: read.shots.length, scenes: read.scenes?.length ?? 0, to: read.shots.at(-1)?.to ?? null, roles: read.roles.length })}`);
    return { ...read, asset_id: id };
  };
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const r = await (d.fetch ?? fetch)(OPENROUTER, { method: "POST", redirect: "error", signal: AbortSignal.timeout(300_000), headers: { authorization: `Key ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) });
      const j: any = await r.json().catch(() => null);
      const usd = Number(j?.usage?.cost);
      if (j?.usage) recordCost({ user_id: u, tool: "anime", provider: "fal", product: `openrouter/${ANIME_REF_MODEL}`, source: "anime_reference", units: { input_tokens: Number(j.usage.prompt_tokens) || 0, output_tokens: Number(j.usage.completion_tokens) || 0, calls: 1 }, usd: Number.isFinite(usd) ? usd : 0, basis: Number.isFinite(usd) ? "metered" : "estimated", ref: id });
      if (r.status === 403) log(`[anime] reference turned down ${JSON.stringify({ asset: id, kind, seconds, said: String(j?.error?.message ?? "").slice(0, 160) })}`);
      if (r.status === 403) throw new ShortsError("anime_reference", "That clip could not be read (the reader turned it down). Try another clip.", 422);
      let raw: any = null; try { raw = JSON.parse(String(j?.choices?.[0]?.message?.content ?? "").replace(/^```(?:json)?\s*|\s*```$/g, "")); } catch { /* asked again */ }
      const read = raw ? animeReferenceFrom(raw, kind, seconds) : null;
      if (read && attempt === 1 && (refCutShort(read) || (kind === "video" && !read.scenes?.length))) { log(`[anime] reference read cut short ${JSON.stringify({ asset: id, seconds, to: read.shots.at(-1)?.to, shots: read.shots.length })}`); short = read; continue; }
      if (read) return keepRead(read);
      log(`[anime] reference not read ${JSON.stringify({ asset: id, attempt, status: r.status })}`);
    } catch (e) { if (e instanceof ShortsError) throw e; log(`[anime] reference not read ${JSON.stringify({ asset: id, attempt, error: String((e as Error)?.message ?? e).slice(0, 120) })}`); }
  }
  if (short) return keepRead(short);
  throw new ShortsError("anime_reference", "That clip could not be read right now. Try again in a minute; nothing was charged.", 502, true);
}
