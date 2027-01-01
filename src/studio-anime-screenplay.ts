// SEKAI v3 (docs/anime/SEKAI_V3_PLAN.md, owner's decisions Dec 20 2026; research docs/anime/DARE_RESEARCH_2026-12-19.md):
// a film is written as ONE timed screenplay that Kling 4.5 makes from words alone (text-to-video, then image-to-video
// pieces of about 10 s, each from the last frame of the one before; kage-motion worker). Dare's viral anime is made this
// way, and their recipes on our Kling gave the same film: the engine was never the gap, the writing was.
//
// The writer keeps the rules proven in the R&D writer (anime-rnd/dare/ours/write.mts):
//   - no names of characters, shows, studios or moves anywhere the engine reads (plain labels and looks instead);
//   - every power written as what it looks like;
//   - no blood, gore, wounds, throats or thighs: the intensity comes from craft (suspended beats, impact frames,
//     shockwaves, debris, camera shake, sound);
//   - a famous character's cast note is ONE short line (a detailed canon design is refused, measured Dec 20 2026);
//     original characters keep full design notes;
//   - a hook in the first 2 s, a turn every 10-15 s, a silent beat before the peak, a payoff at the end.
// A screenplay that names someone, or whose beats do not cover the film's length, is written again once.
// The person's own script is kept as written (events, order, lines) and filled out with detail to the length.
import type { Show } from "./studio-cartoon.js";
import { dressedAs } from "./studio-anime-likeness.js";
import { NOT_OURS, ShortsError } from "./studio-shorts.js";
import { ORDINARY_WORDS } from "./data/ordinary-words.js";
import { NOT_OURS_ANIME, screenAnimeText, type AnimeLanguage, type AnimeMode, type AnimeShape } from "./studio-anime.js";
import { FAN_EXTRA, canonText } from "./studio-anime-fan.js";

const words = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
/** Cut at the last whole sentence within `max` (never mid-word). */
const sentences = (v: unknown, max: number) => { const t = words(v, 100000); if (t.length <= max) return t;
  const cut = t.slice(0, max), end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  return end >= max * 0.4 ? cut.slice(0, end + 1) : cut.slice(0, Math.max(cut.lastIndexOf(" "), 1)).replace(/(?:[\s,;:]+(?:and|or|with|a|an|the|of|in|on))*[\s,;:]*$/i, "") + "."; };
const r1 = (n: number) => Math.round(n * 10) / 10;

/** The shared data contract with the worker (SEKAI_V3_PLAN.md): kept in `outline.screenplay`. */
export type ScreenplayLine = { who: string; text: string; text_ja?: string; how?: string };
/** after: what is now true for good because of this beat (a mask in two halves, a wall gone, a man down); every later beat
 *  keeps it (owner, Dec 20 2026: a man cut in two then just fell down; a cut head was whole again a second later).
 *  soft: the same beat at a lower intensity, used when the engine refuses the full one (the planned fallback). */
export type ScreenplayBeat = { from: number; to: number; camera: string; what: string; sound: string; hit: boolean; line?: ScreenplayLine; after?: string; soft?: string;
  /** a character whose look changed for good in this beat: their whole look from now on (the std60 film, Dec 20 2026:
   *  a mask cut off at 30 s came back at 45 s while the cast notes still described it) */ looks?: Array<{ who: string; look: string }>;
  /** the place it happens in (an id of `places`) and who is off the ground in it (owner, Dec 20 2026, Hulk vs Conquest:
   *  every piece was told "a frozen lake" while the fight crossed 8 places, and the brute hovered in the sky) */ place?: string; air?: string[]; /** everyone in the picture (Dec 24 2026: the engine is told only the people a part has) */ seen?: string[] };
/** tone (owner, Dec 20 2026: "a sad / sob story this time, the main emotion is sadness ... not the same format"): action
 *  (a fight or a chase: the proven Dare craft) or drama (a feeling: held shots, faces, silence, no impact frames). Absent
 *  on screenplays written before: action. */
export type ScreenplayTone = "action" | "drama";
/** places: each place the film is in, drawable on its own (beats name one by id); cast flies: can fly or hover by their
 *  own power (false: they leap, fall and land). Both absent on screenplays written before Dec 21 2026. */
export type ScreenplayPlace = { id: string; look: string; /** the nameless people who fill its background (owner, Dec 24 2026); none: the place is empty but for the cast */ crowd?: string };
export type Screenplay = { v: 1; premise: string; cast: Array<{ id: string; label: string; look: string; flies?: boolean; /** a real person: these words are their likeness, given whole */ person?: true; /** how they sound, the same in every part (a film with words; Dec 21 2026) */ voice?: string }>; world: string; art: string; sound: string; beats: ScreenplayBeat[]; tone?: ScreenplayTone; places?: ScreenplayPlace[] };
/** How many places a film of `seconds` may use: about one per 25 s, at least 2 (owner, Dec 20 2026). */
export const maxPlaces = (seconds: number) => Math.max(2, Math.ceil(seconds / 25));
/** How often a film may cut to people who are somewhere else, and back (each way counts one). */
export const maxCuts = (seconds: number) => Math.max(2, Math.ceil(seconds / 12));
/** A camera that makes a trip by itself. */
const CAMERA_TRIP = /\b(plung|div(e|es|ing)|fl(y|ies|ying)|soar|swoop|rush|rac(e|es|ing)|whip|hurtl|rocket|zoom|descend|climb|ascend|shoot|travel|sweep|pull(s|ing)? (back|up|out|away)|drop|ris(e|es|ing))/i;
/** Whether beat i starts at people who are somewhere else (nobody from the beat before is in it): a cut, not a journey. */
export const cutTo = (beats: Pick<ScreenplayBeat, "place" | "seen">[], i: number) => { const a = beats[i - 1], b = beats[i];
  return !!(a?.place && b?.place && a.place !== b.place && a.seen?.length && b.seen?.length && !b.seen.some((x) => a.seen!.includes(x))); };
/** A cut to people somewhere else is written as a cut: a camera that flies there by itself is what dropped a spectator
 *  into the ring (Dec 24 2026). Only the camera's words change. Mutates the beats. */
export function cutsAsCuts(beats: ScreenplayBeat[]): number {
  let n = 0;
  for (let i = 1; i < beats.length; i++) { if (!cutTo(beats, i)) continue;
    if (!/\bcuts?\b/i.test(beats[i].camera)) { beats[i].camera = CAMERA_TRIP.test(beats[i].camera) ? `hard cut to the ${beats[i].place}` : words(`hard cut to the ${beats[i].place}, ${beats[i].camera}`, SCREENPLAY_LIMITS.camera_max); n++; }
    const last = beats[i - 1], kept = last.what.split(/(?<=[.!?])\s+/).filter((x) => !(/^the (camera|shot|view)\b/i.test(x) && CAMERA_TRIP.test(x)));
    if (kept.length && kept.join(" ") !== last.what) { last.what = kept.join(" "); n++; } }
  return n;
}

export const SCREENPLAY_LIMITS = { script_max: 12000, beat_min: 0.5, beat_max: 6, snap: 0.3, premise_max: 400, /** as much of a look as a film of one take tells the engine (the film worker's LOOK_MAX): at 1500 the last of it, the shoes, was shown in the storyboard and never filmed */ look_max: 1200, fan_look_max: 200, label_max: 60, what_max: 600, camera_max: 100, sound_max: 160, line_max: 200, refs_max: 4 };

/** ART AND MOTION: the craft words of the recipes that went viral, under the show's own look when it has one. */
// (Dec 27 2026, a customer's 5-minute fight and the owner on it: "the anime look was really lacking ... it looks like AI slop".
//  The words asked for lit outlines ("warm edge light") and never said how light, faces or effects are DRAWN, so the engine
//  filled in neon and glow. These say what is drawn and what is not; the same four takes came out as drawn anime.
//  What follows MOTION: is for the writer's own films only; a take is told the part before it: worker directorPrompt.)
export const SCREENPLAY_CRAFT = "Hand-drawn Japanese TV anime at top-studio quality, fully animated in rich colour, drawn by hand in 2D. Confident brush outlines thick at the silhouette, fine tapered inner strokes, two-tone cel shading with hard edges, big solid blacks. Strong saturated colour, backgrounds painted clearly and simpler than the figures. Energy, fire, water, smoke and rubble are flat hard-edged drawn shapes with an ink edge. Extreme foreshortening, snap acceleration, stretched smear drawings on every strike. No glow, bloom, haze, particles or CG. MOTION: Fluid changing perspective. Quiet acting on twos, fast sweeps on ones. Several different drawings at the point of impact: high-contrast black-and-white brush frames, inverted ink silhouettes and rough white-paper drawings, then colour snaps back. Cloth and hair follow by a beat. No text, panels, subtitles, logos or HUD.";
/** The same hand-drawn quality for a drama: no fight craft (smears, impact frames), the acting and the light instead. */
export const DRAMA_CRAFT = "Hand-drawn Japanese TV anime at top-studio quality, fully animated in rich colour, drawn by hand in 2D, the tender, painterly-lit drawing of a feature film. Confident brush outlines, fine tapered inner strokes, two-tone cel shading, soft warm or cold edge light that tells the feeling. Subtle acting: eyes that fill, lips that tremble, a breath, a hand that stops; hair and cloth moving gently. Slow, held shots. No CG. No text, panels, subtitles, logos or HUD.";
/** A film that follows a reference clip (owner, Dec 20 2026: "a really solid job of matching the anime's style, visuals,
 *  what the animations look like, the texture"): the house look (two-tone cel, thick brush outlines, no CG) would fight
 *  the clip's own (its glow, grain, shading, CG): so the clip's look leads and only the clip-neutral craft stays. */
export const REFERENCE_CRAFT = "Every frame drawn EXACTLY in the look described above, the reference clip's own: its line weight and colour, its number of shading tones, its palette and colour grade, its textures (grain, paper, glow, bloom) and its effects style come before any default anime look. Motion, timing and effects animated the way the clip animates them (its smears, impact frames, camera shake, or its calm). Fluid perspective. No text, panels, subtitles, logos or HUD.";
/** A show's look, a preset or the person's own (owner, Dec 21 2026: "make sure we are doing a 100% solid job of copying
 *  the style, whether it be from our template options or user uploads"): the look's own words lead, and the house line
 *  and shading (thick brush outlines, two-tone cel, warm edge light) never sit after them to override them (anime-rnd/
 *  style: the house words turned Retro 90s grain, Moonlit bloom and Ronin's thin lines into the house look). Only the
 *  look-neutral motion craft stays. */
export const LOOK_CRAFT = "Every frame drawn EXACTLY in the look described above, from the first frame to the last: its line weight and line colour, its number of shading tones, its palette and colour grade, its light, its textures (grain, paper, glow, bloom) and its effects style come before any default anime look. Fluid changing perspective and extreme foreshortening. Quiet acting on twos, fast sweeps on ones, snap acceleration, stretched smear drawings. Several different drawings at the point of impact, in the look's own line and palette, then colour snaps back. Cloth and hair follow by a beat. Dust, debris and effects are hand-drawn effects animation in the look's own style. No text, panels, subtitles, logos or HUD.";
/** The same for a drama in a show's look: the acting and the light, in the look's own drawing. */
export const LOOK_DRAMA_CRAFT = "Every frame drawn EXACTLY in the look described above, from the first frame to the last: its line weight and line colour, its number of shading tones, its palette and colour grade, its light and its textures (grain, paper, glow, bloom) come before any default anime look. Subtle acting: eyes that fill, lips that tremble, a breath, a hand that stops; hair and cloth moving gently. Slow, held shots, light that tells the feeling. No text, panels, subtitles, logos or HUD.";
export const screenplayArt = (styleBible?: string | null, tone: ScreenplayTone = "action", reference = false) => [styleBible ? words(styleBible, 2000) : "", reference ? REFERENCE_CRAFT : styleBible ? (tone === "drama" ? LOOK_DRAMA_CRAFT : LOOK_CRAFT) : tone === "drama" ? DRAMA_CRAFT : SCREENPLAY_CRAFT].filter(Boolean).join(" ");
/** The film's sound line, from its mode and language (Kling's own sound; never music). */
export const screenplaySound = (mode: AnimeMode, language: AnimeLanguage, tone: ScreenplayTone = "action") => tone === "drama" ? (mode === "action"
    ? "Small real sounds only (a clock, wind in a curtain, rain on glass, footsteps) and long silences; under them a soft, sparse piano, low and slow. No words."
    : `Few short ${language === "ja" ? "Japanese" : "English"} lines, spoken softly, lip-synced on screen; small real sounds (a clock, wind in a curtain, footsteps) and long silences; under it a soft, sparse piano, low and slow.`)
  : mode === "action" ? "Sound design only: impacts, wind, ground, cloth and crackle. No words. Never music."
  : mode === "narrated" ? `A narrator speaks short ${language === "ja" ? "Japanese" : "English"} lines over the picture; sound design under every line: impacts, wind and ground. Never music.`
  : `Short ${language === "ja" ? "Japanese" : "English"} lines, lip-synced on screen, with impacts and wind under every line. Otherwise sound design only. Never music.`;

/** A short example of the density and craft wanted (original characters; the recipes the R&D measured follow the same
 *  form: timed beats inside continuous camera moves, impact frames written beat by beat, sound written in). */
const EXAMPLE = [
  "AN EXAMPLE OF THE DENSITY WANTED (other characters, other story; match its craft, never its content):",
  "premise: a bored swordswoman in a red coat and a grinning giant in a fur cloak meet on a frozen river at dawn, and the swordswoman wins.",
  "0-1.2 s | camera: extreme close-up, slow push | the grinning giant's boot slams down on the ice, a white crack races toward the lens | sound: deep crack, ice groaning | hit",
  "1.2-3 s | camera: races low along the crack | the crack reaches the red-coated swordswoman's boots on screen RIGHT; she does not look down, coat tails lifting in the wind | sound: wind, ice ticking",
  "3-4.5 s | camera: whip-pan to a low wide two-shot | the giant on screen LEFT draws a huge iron club off his back, frost falling from it in sheets | sound: chain rattle, heavy breath",
  "4.5-6 s | camera: holds, then hard cut on contact | suspended beat: snow hangs in the air; the club smears down in one stretched drawing; four inverted ink frames as it meets her raised scabbard | sound: silence, then a giant delayed BOOM | hit",
  "6-8.5 s | camera: orbits once around them | a white shockwave ring tears across the river; slabs of ice flip past the lens; she has not moved an inch | sound: rolling thunder, ice shattering",
].join("\n");

/** The same example for a film filmed in takes of cut shots (Dec 27 2026): every beat its own framing, power as a drawn shape. */
const EXAMPLE_SHOTS = [
  "AN EXAMPLE OF THE DENSITY WANTED (other characters, other story; match its craft, never its content):",
  "premise: a swordswoman in a red coat must cross a frozen river; a giant in a pale fur cloak holds the far bank, and she wins by breaking the ice under him.",
  "0-1 s | camera: extreme close-up from the ice, looking up | the giant's boot slams down; a black crack jumps toward the lens | sound: deep crack, ice groaning | hit",
  "1-2.6 s | camera: from behind her shoulder, low | the red-coated swordswoman is already sprinting, coat snapping; the iron club swings at her head and she drops into a slide under it | sound: boots, chain rattle, a heavy whoosh",
  "2.6-3.5 s | camera: straight down from above | the club buries itself in the ice where she was; three big slabs tip up around it | sound: a giant BOOM | hit",
  "3.5-4.4 s | camera: close on her hand | her palm feels the slab rock under her; her fingers close on the hilt | sound: ice ticking, one breath",
  "4.4-6.8 s | camera: wide from far down the river, both small | he tears the club loose and charges; she runs AWAY, straight along the crack, and it opens behind her feet | sound: pounding steps, ice splitting",
].join("\n");

export type ScreenplayCastIn = { id: string; name: string; describe: string; personality?: string | null; fan?: string | null; canon?: any; /** copied from the person's clip (Copy an animation): drawn exactly as `describe`, never their usual look */ copied?: boolean; /** the person's own picture (not one we drew): a famous one keeps the picture's look */ own?: boolean; /** `describe` is the person's own words, then what their picture shows (Dec 31 2026: their words used to replace it) */ both?: boolean; /** a famous one drawn for this film (UTSUSHI New): the look it was drawn in, with what the person asked for */ drawn_as?: string; /** drawn from a photo of a real person: their face carries the film */ person?: boolean; /** what they are called in the clip they come from ("the one in the blue beanie") */ role?: string };
/** The writer's instructions. */
export const SCREENPLAY_WRITER = (o: { seconds: number; shape: AnimeShape; mode: AnimeMode; language: AnimeLanguage; genre: string; recipe?: string; script?: boolean; /** what past takes taught about the engine (studio-anime-lessons.ts) */ lessons?: string; /** the person's own words ask for gore */ gore?: boolean; /** someone else's character is in it */ famous?: boolean; /** a reference clip it follows (one-off, Dec 20 2026) */ follow?: boolean }) => {
  const S = o.seconds, long = S > 90;
  // (Dec 27 2026, a customer's film "all over the place ... all bark no bite": docs/anime/HIGGSFIELD_COMMUNITY_STUDY_2026-12-27.md)
  // A film of its own is told how it is really filmed now: takes of cut shots. It was still told to write one continuous
  // camera in 10-second pieces, and every beat of that became a hard cut to nearly the same picture. A film that follows a
  // clip keeps the words it was tuned with: the clip says the shots, the pace and the look.
  const own = !o.follow;
  return [
    `You write ONE screenplay for a hand-drawn Japanese TV-anime film as good as a top studio's sakuga. A text-to-video engine makes the film from your words alone, ${own ? "in takes of up to 45 seconds: every beat you write is ONE SHOT, and the film hard cuts from beat to beat" : "in pieces of about 10 seconds, each piece continuing from the last frame of the one before"}. The film runs EXACTLY ${S} seconds, ${o.shape === "tall" ? "upright 9:16 for phones: characters large and centred, close-ups on faces and fists, one place" : "widescreen 16:9: fill the wide frame, keep LEFT/RIGHT screen geography"}.`,
    `The genre: ${o.genre}.${o.recipe ? ` ${o.recipe}` : ""}`,
    "THE FIELDS:",
    "- `title` (original, 2 to 40 characters); `logline` (one sentence a stranger understands); `plot`: four plain sentences, `setup` (who, where, what they want, shown in the first image), `development` (they go for it and it builds), `turn` (one surprise that changes everything), `payoff` (the outcome SHOWN on screen, then one held beat).",
    "- `premise`: one line saying who fights or meets whom, where, and how it ends. Plain labels only, never a name.",
    "- `cast`: one entry per character in the film, with the id you are given (an extra the story needs: x1, x2...). `label`: a short plain label from their look, used EVERY time they appear in the beats (\"the straw-hat boy\", \"the blindfolded sorcerer\"). `look`: for an ORIGINAL character, on-model design notes precise enough to draw them from memory (build and proportions; hair as shapes, each lock or spike; eyes; face; every garment with its colour; what each hand holds; signature marks; \"Keep on model in extreme foreshortening.\"). For a FAMOUS character: ONE short line of plain look only (skin, hair and outfit with their colours exactly as the person describes them, so they are recognisable at a glance), never a detailed canon design (the engine refuses those); their power-up looks go in the beats.",
    own ? "- `world`: one or two sentences: the wider region, the season and the time of day the film starts at. The places themselves go in `places`, each with its own light and colours." : "- `world`: one or two sentences: the wider region, the CLEAR light and the time of day that every place shares, held unchanged (see WHAT DRAWS CLEAN). The places themselves go in `places`.",
    `- \`places\`: the film's places, ${maxPlaces(S)} at most (see PLACES): each \`id\` a short plain word or two ("lake", "ridge", "pine valley") and \`look\` one or two sentences that draw it on its own (the ground underfoot, the landmarks, what is behind, the light there${own ? " and its two or three main colours: see COLOUR" : ""}); \`crowd\`: its BACKGROUND PEOPLE (see there), or \"\" when it is truly empty.`,
    // (owner, Dec 24 2026: "when there is background characters, there should be background characters": his clip's stands are
    //  packed, our copy's were empty: no word of the script said anybody sat there)

    `- \`tone\`: "action" when the film's heart is a fight, a chase or a battle; "drama" when its heart is a FEELING the person asked for (sadness, grief, a goodbye, longing, love, regret): then there is no fight, and WHEN THE TONE IS DRAMA below replaces ${own ? "THE CRAFT, THE FIGHT IS AN IDEA, THE RHYTHM, DRAWN NOT LIT" : "THE CRAFT, THE RHYTHM"} and INTENSITY. Follow what the person asked for over the genre.`,
    `- \`beats\`: timed beats covering every second from 0 to ${S}, contiguous (each \`from\` is the last \`to\`; the first \`from\` is 0, the last \`to\` is ${S}), each ${own ? "0.8 to 4 seconds (about 16 to 22 beats for every 45 seconds of action)" : "1 to 4 seconds"}, times in steps of 0.1 s. Each beat: \`camera\` (${own ? 'the shot\'s size and angle, and one move at most: "close on her hand", "low from the floor, tracking back", "over his shoulder", "straight down from above"' : 'a short camera move: "races alongside", "orbits around him", "hard cut to a low wide"'}), \`what\` (what happens, by labels: camera + action + consequence, one to three sentences, concrete and drawable), \`sound\` (what we hear: "deep delayed boom", "wind"; a crowd, sea or storm close by is in EVERY beat near it, roaring, hushed or muffled through a wall, and never switches off at a cut), \`hit\` (true on an impact: the ink frames at contact), \`line\` (or null), \`place\` (the id of the place it happens in), \`seen\` (the ids of EVERY character in the picture in this beat, near or far, and nobody else: someone only spoken of, heard or pointed at is not in it; [] when nobody is), \`air\` (the ids of the characters off the ground in it: leaping, falling, flung or flying; [] when everyone is on the ground).`,
    "- each `cast` entry also has `flies`: true ONLY when the character can fly or hover by their own power (a famous character: as in their own story; a hulking brute who leaps but cannot fly: false; an original character: as their look and powers say).",
    own ? [
      "THE CRAFT: each beat is its own picture, so each names its own SIZE and ANGLE, and two beats in a row never share both. Use the whole range: close on a hand, a foot or an eye; from the floor; over a shoulder; through someone's own eyes; straight down; past something big in the foreground; two tiny figures in a huge place. The two of them side-on and full length, facing each other, at most once every 20 seconds. The boldest angle goes to the blow that matters most. A beat holds ONE idea and two or three quick actions that finish inside it. A blow has a short wind-up, the contact, and what it did (a flung body, a crater, rubble past the lens), with its sound. `hit` marks the blows that change something, about one beat in four. THE LAST IMAGE IS A LAST MOVE, never a held pose or a still view: something large crosses the picture until the cut (someone turns and walks off through the wreckage, a wave breaks over the rocks, the ship drives past close), the place still heard.",
      "THE FIGHT IS AN IDEA, not an exchange of blows (a chase too): within the first 10 seconds we SEE what each side can do and what it cannot. Then: a try, how it fails or is turned against them, a new plan. What wins was seen earlier in the film. Each exchange starts exactly where the last one left them (on the ground, through the wall, one arm down) and leaves less room than before. NEVER send them back to opposite ends to start again. The film may open on a stand-off; after that there is no other. The hushed beat aside, NO beat is about people facing each other, bracing, panting, glaring, watching, hovering or getting ready: the picture freezes there. `what` says what MOVES across the picture from its first moment to its last; how someone looks at it, or is hurt by it, is seen while they already do the next thing.",
    ].join("\n") : "THE CRAFT: prefer CONTINUOUS camera moves that race, orbit, dive and swing with the action; times inside a continuous shot mark actions, never edits; let movement reveal the next framing; hard cuts on a hit, on a reversal, and to people who are somewhere else (see PLACES). Every hit: a brief suspended beat before it, the contact with high-contrast brush or ink impact frames (black and white, inverted, white-paper drawings), the consequence (a flung body, a crater, a shockwave, debris past the lens) and an audible sound. Both sides act and answer; it turns. Keep LEFT/RIGHT geography. End on a vista or pose that still breathes, the place still heard.",
    // (same film: every piece was told "a frozen lake" while the fight crossed 8 places; Kling went back to the lake)
    // (Dec 24 2026, the owner's copy "Void Ring Reckoning": told never to change place without a beat that shows the move,
    //  the writer flew the camera from the ring to the judges and the stands 7 times; the parts ended mid-flight, and the
    //  people who only watched came along: they fell into the ring, sat in the sky and lay in the crater)
    `PLACES: ${own ? "each take is told only where it is" : "the film is filmed in pieces of about 10 seconds and each piece is told only where it is"}, so the film uses ${maxPlaces(S)} places at most. There are two ways to change place, and no other. (1) SOMEONE TRAVELS there on screen (a leap that carries them over, a fall, a chase, a crash through a wall): that move is its OWN beat, the next beat starts in the new place, and the film stays there at least 8 seconds. (2) NOBODY TRAVELS, the film looks at OTHER people who are somewhere else (the judges in their booth, the crowd in the stands, a friend watching at home): a HARD CUT to them (\`camera\` begins "hard cut to"), 5 to 12 seconds with them (gather their reactions into one visit instead of many quick glances), and a hard cut back. NEVER fly, plunge, race or whip the camera from one place to another when nobody makes the trip.`,
    "BACKGROUND PEOPLE: a place where people would really be HAS them (spectators in the stands, shoppers in a market, students in a corridor, guards along a wall). Its `crowd` says in 15 to 40 words how many, where exactly, four or five different looks that fit this world, and what they do. They are nameless and new: never from the cast, never a known character. When the film looks at the people who watch, the main character there stands IN the crowd, on the same side of any rail, three to five nameless people as large as they are right around them, named by their look in `what` with what they do together; the camera is close, at eye level. Behind a fight they are small rows in far stands. They never speak a line, enter the action or go into `seen`. A place that is lonely or private (a mountain top, a ruin, an empty street, a closed room) has `crowd` \"\"; when unsure, leave it empty.",
    own ? "WHOSE WEAPON: the engine puts a weapon into the hand of whoever the beat shows (\"Seeing the broken blade, the vampire charges\" drew the swordsman's blade in the vampire's hand). A beat that shows ONE of them never names the other one's weapon, whole or broken; it says what THIS one's hands do (\"both clawed hands spread, empty\"). When both are seen, a weapon is named with its owner, in the owner's hand. Someone who fights without a weapon has \"empty hands\" in their look." : "",
    "WHO IS WHERE: everyone is in ONE place at a time, and \`seen\` says who is in each picture. People who only watch (judges, a friend, a crowd) stay where they watch from: no main character who watches is ever in the fight's own pictures, not behind a fighter, not in the sky, not at the edge, and they never fall into it, unless a beat has them walk or be thrown in and the story needs it. Never put everyone in one last group picture unless a beat brings them together. SIDES: say once who is on screen LEFT and who on screen RIGHT, and keep it in every beat after; when they swap, a beat shows the crossing. A blow comes from the side the hitter is on, and whoever is thrown lands on the side they flew toward and is there in the next beat. ONE FRAMING PER BEAT: only what one lens can hold (never the boots and the face in the same close-up).",
    // (same film: "sustained in the sky by collision momentum": the brute hovered and traded punches in mid-air)
    "WHO CAN FLY: a character whose `flies` is false is never in the air for more than one leap or fall: at most 3 seconds off the ground in a row, then a beat where they land, crash or are caught. They never hover, float, rocket upward, stay in the sky or fight in mid-air for long; their power is shown on the ground (leaps, slams, throws).",
    own ? `THE RHYTHM: a HOOK in the first 2 seconds (the most striking image of the film)${S > 60 ? ", and real action (blows, a chase) under way within the first 10" : ""}. BURSTS, THEN ONE BIG MOVE: three to five quick beats of 0.8 to 1.6 seconds, then ONE of 1.8 to 3 seconds and straight back to quick ones: at least three beats in four are under 1.7 seconds, and two long ones never follow each other. The long one is longer because its MOVE is bigger, never because the fight stops: a body thrown the whole width of the place, a run with the ground breaking behind it, a climb, a wall coming down on them, someone dragged out into the light. A TURN every 10 to 15 seconds (a reversal, a reveal, a new form, a new threat) that changes the situation for good; ONE HUSHED BEAT of 1 to 2 seconds right before the biggest moment (wind, a hum, cloth stirring; never total silence, never a frozen picture); a PAYOFF at the end, shown on screen, then a last image that still lives: the deciding blow comes late, with about 6 seconds or less after it.${long ? " This is a longer film: build it in acts of about 45 seconds. Each act is ONE event that changes who is winning or what they are fighting for, and each opens on something new to look at (a new place, the same place broken or burning, another colour of light). Never an act that repeats the exchange of the one before; action in every act, the first included." : ""}` : `THE RHYTHM: a HOOK in the first 2 seconds (the most striking image of the film); a TURN every 10 to 15 seconds (a reversal, a reveal, a new form, a new threat); ONE HUSHED BEAT right before the biggest moment (the place holds its breath: wind, a hum, cloth stirring; never total silence, never a frozen picture); a PAYOFF at the end, shown on screen, then a last image that still lives.${long ? " This is a longer film: build it in acts of about a minute, each with its own rise and turn, all in one continuous world (move to a nearby place only when a beat shows the move)." : ""}`,
    own ? "COLOUR TELLS WHO AND WHERE. Every main character is known at a glance, by silhouette and by light or dark clothes, and each has ONE accent colour that nothing else in the film has: two you invent never look alike (never two men in dark coats). Never change the look of a character you are given; keep the places out of their colours instead. A place has two or three main colours of its own, STRONG AND CLEAR (a cobalt sea, red roofs, a green hill; by night deep blue with one warm fire), simpler than the characters and never close to their colours; the next place has others. Never pale, faded, chalky, dusty, muted or washed out, in sunlight above all. When the story turns, the light turns with it (white noon, then a red sky; blue snow, then lamp gold)." : "",
    own ? "DRAWN, NOT LIT (an action film): write every power, blade, fire or spark as a DRAWN SHAPE with its colour (\"a jagged crimson flame with a black ink edge wraps his fist\", \"three flat white crescents fly off the blade\"). Never write glow, glowing, neon, aura, luminous, radiant, shimmering, light trails, particles or haze: the engine turns each of them into a computer effect over the drawing. Only when the person's own words ask for a glow, write that one, once." : "",
    "WHAT THE ENGINE REFUSES (measured): NEVER write the NAME of any character, show, studio, franchise or named technique anywhere you write (premise, labels, looks, world, beats, sounds), even the names you are given: those are for you only. Describe every power only as what it looks like (\"his arm stretches like rubber across the field\", \"a small sphere of blue light that drags everything into it\"). ",
    // (Dec 23 2026, anime-rnd/irl/line: a refused ending with two famous designs was refused with and without its injuries
    //  and bare skin, 4 of 4, and made with original characters, injuries and all, 3 of 3)
    o.famous ? "A FAMOUS LOOK is what the engine refuses most, whatever happens in the scene: never write a form, transformation, hair change, emblem, signature hand pose or signature attack of theirs in more detail than a plain colour and shape." : "",
    o.lessons ? `WHAT PAST FILMS SHOWED about this engine (counted from real takes; be as bold as it allows, and no bolder):\n${o.lessons}` : "",
    o.gore ? "THE PERSON ASKED FOR GORE the engine will not draw. Keep every one of those events and its outcome, and make each hit just as hard, but show the worst instant through craft: a black silhouette, inverted ink frames, a spray of ink, the weapon passing and a held silence, then the result from a distance. Never the wound, organs or a cut-off part itself." : "",
    // (owner, Dec 20 2026: "as much intensity as goes through"; anime-rnd/action: 16 of 16 fight variants up to drawn blood
    //  and a killing blow were made on original characters. SEKAI's rating: no gore close-ups, nothing sexual)
    // (owner, Dec 23 2026, the first Toonshift duel: "the story does not make sense ... they look like a team ... he punches
    //  the dragon and then both suddenly go through a glass window ... they stand side by side like they just won together")
    "THE STORY IS CLEAR WITH THE SOUND OFF. In the first shot a stranger sees WHO is against WHO and WHAT is at stake (one thing both want, or one harm to stop). Two who fight each other are never framed or posed like a team: they face each other, on their own sides, and every blow lands on the OTHER ONE, never on something nobody introduced. Every beat happens BECAUSE of the one before: read them with \"so\" or \"but\" between, never \"and then\". Nothing appears, breaks or changes place that an earlier beat did not set up (a window they crash through is seen behind them first). One main idea, built bigger each time, not five different ones. What a line asks for, boasts of or sums up is SEEN: if someone says \"she used both hands\", an earlier beat of about 2 seconds shows just that, large and clear. The end shows the RESULT: who won and what became of the thing at stake, the winner and the loser told apart at a glance (one standing, one down); no pose side by side unless the story is that they made peace, shown.",
    "INTENSITY: as hard as a top studio's action anime. Drawn blood is allowed (a cut line, a red spray in the rain, a split lip), decisive cuts and real defeats too (a blade cutting clean through, a body falling, an enemy finished). Show the worst moment through craft: a black silhouette, ink or negative impact frames, a smear, the aftermath; NEVER a lingering close-up of a wound, organs or a cut-off part, nothing sexual, no child hurt. The power comes from suspended beats, impact frames, shockwaves, craters, debris past the lens, flung bodies, camera shake and big sound.",
    "CONSEQUENCES STAY: when a beat changes something for good (a mask split in two, a body cut down, an arm gone, a wall smashed, someone out cold), write it in that beat's `after` (one short line of what is now true) and every later beat shows it exactly so: a split mask stays in two halves, a fallen body stays down, a cut body stays in two parts. Never undo it unless a beat shows how. `after` is \"\" when nothing lasting changes.",
    "LOOKS THAT CHANGE: when a character's look changes for good (a mask cut off, a coat torn away, a weapon broken, hair cut, a wound that stays), give that beat's `looks` an entry: who (their id) and their WHOLE look from now on, written without the thing that is gone (\"a hulking man with a bare, scarred face and short black hair, iron gauntlets, a tattered indigo coat\", never \"without his mask\"). `looks` is [] when nobody's look changes.",
    // (owner, Dec 20 2026: "Neon Fox Run" still looked smudged. anime-rnd/neonfox: its 480p drafts were already melted
    //  where the writer asked for a rain veil, neon haze and showers of debris, and Kling's own 1080p of the same drafts
    //  was still mush there; the clear-daylight Tea Gets Cold, a few big rock chunks per hit, came out clean)
    // (owner, Dec 20 2026: "a sad / sob story ... the main emotion is sadness ... strong feeling-bad-for emotion")
    "WHEN THE TONE IS DRAMA: the film exists to make the viewer FEEL, here mostly sadness: we must love someone, then lose them or watch them lose. Slow, held shots; a camera that drifts, pushes in slowly or stays still; hard cuts only on the moment that breaks the heart. Faces and hands in close-up; small, true gestures (a hand that stops halfway, eyes that fill and do not spill, a breath held, a smile that fails). Specific, ordinary details carry the feeling (a chipped cup, a coat on its hook, a drawing on the fridge, a bowl still set out). The RHYTHM: in the first 3 seconds an image that makes us care (who loves whom, what they share); the loss or the truth lands around the middle, shown, never explained; ONE long silent beat before the last image; end on a held image that hurts (an empty chair, a hand letting go, a promise kept too late) and let it sit. Few lines, said softly, never explaining the feeling. `hit` is false on every beat (no impact frames, no smears, no shockwaves); `soft` is \"\". Light tells the feeling (late gold fading, a cold blue dawn, one lamp in a dark room), still clear and clean (see WHAT DRAWS CLEAN). HEARTBREAK (owner, Dec 20 2026: the first drama was \"better but not sad enough\"): give the love its full moment first (a real shared joy, a ritual, a laugh, at least a third of the film) so the loss costs everything; the loss cannot be undone (someone is gone for good, a life is over, a bond is lost for good), shown through what is left behind, never told; the last beats give the viewer nothing to make it better: no rescue, no reunion, no hopeful line, only the held image of what is missing. Adults' sadness, earned and honest: grief, age, goodbyes; never cruelty, never shock for its own sake.",
    "WHAT DRAWS CLEAN (measured): the engine smears what it cannot resolve, so every frame must be easy to draw sharply. The light is CLEAR: daylight, golden hour, dusk, or a night lit by a few strong clean light sources with crisp dark shapes. Never a veil over the characters: no curtains of rain, no fog, mist, haze, steam or smoke across the frame (rain, if any, is a few thin crisp streaks behind them; dust and smoke rise BEHIND the action, never across a face). Debris and effects are a FEW LARGE clean shapes (big rock chunks, one shockwave ring, a handful of sparks, one clean beam), never showers or clouds of small splinters, droplets or shards. The characters stay LARGE in the frame and clearly drawn: faces, hands and weapons readable at every key moment. A racing camera moves over a simple background (open sky, a bare wall, open ground), never through clutter. One clear subject per beat. This changes how a moment is SHOWN, never how hard it hits.",
    "THE FALLBACK: for every beat with blood, a cut or a defeat, write `soft`: the same beat with the same outcome, at a lower intensity (no blood shown, the cut and the fall in silhouette or off-frame, the result seen after). `soft` is \"\" for a beat that needs no softening.",
    o.mode === "action" ? `WORDS: NONE. No lines, no narration, no shouted names or attack calls: every \`line\` is null. Sound design only (impacts, wind, ground, crackle). Never music.${own ? " In an action film nobody is shown talking, listening or answering with a look: a moment that would need words is DONE instead (a thing shown, broken, taken or handed over), or left out." : ""}`
      : o.mode === "narrated" ? `WORDS: a NARRATOR TELLS THE STORY, from the first shot to the last: ${Math.max(4, Math.ceil(S / 6))} to ${Math.max(5, Math.round(S / 4))} beats have a \`line\` with who "narrator" (a drama too: this replaces "few lines"), at most about 2.5 words a second of its beat, each a whole short sentence. Read one after another they are one small story a listener could follow with their eyes shut: who this is, what they want, what changed, how it ends. They say what the picture cannot (why, how long, what someone feels or remembers), never describe what is already seen, and the last one lands the meaning. Leave the biggest moment silent, or give it the one line a character says (who = their id). Never music.`
      // (owner, Dec 21 2026, the talking-style references: Sukuna vs Piccolo had 6 lines in 45 s, a misunderstanding and a
      //  deadpan payoff; ours had 3 generic lines) the talk of the viral anime clips: banter that lands, every character heard
      : `WORDS, THE TALKING STYLE of the viral anime clips: ${Math.max(3, Math.round(S / 7))} to ${Math.max(4, Math.round(S / 5))} short lines across the film (about one every 5 to 7 seconds), and EVERY character speaks at least once. Each line is short (2 to 9 words, said in 1 to 3 seconds, at most about 2.5 words a second of its beat) and sounds like ONLY that character: their attitude and their way of talking (a famous one talks the way they do in their own show). Build the talk like the best clips: a cocky or curious opener, a reply that undercuts it, a jab, a misunderstanding or a boast as the stakes rise, and a deadpan or funny PAYOFF line right after the biggest moment. Banter between the hits, never a speech. \`who\` is the speaker's id, \`how\` a short acting note ("bored, flat", "smug grin", "breathless shout"); the speaker's face is on screen, lip-synced. Impacts and wind under the lines. Never music.`,
    own && o.mode === "acted" ? "TALK HAS ITS OWN TIME: a beat with a line lasts as long as the line takes to say plus half a second: 1.8 seconds for three or four words, 2.5 for six, 3 for nine (this replaces the lengths in THE RHYTHM for these beats, and a reply may follow straight after). Its line starts as the beat starts, the speaker's face large and their mouth already opening, and is finished before the cut. They talk while they DO something (parrying, landing, walking in, wiping blood away), never standing, resting or lying still to talk: the lines after the last blow too (getting up, limping off, throwing something back). The quick beats go between the lines, three or more in a row." : "",
    o.mode !== "action" ? "VOICES: every cast entry's `voice` says how they sound, in 8 to 16 words: pitch (low, mid or high), texture (gravelly, smooth, raspy, bright, breathy, nasal), delivery (calm, smug, booming, playful, cold) and age. A FAMOUS character: their usual English dub voice, DESCRIBED (never an actor's name, never their own name). Anyone else: from their age, role and personality (a villain, a veteran or a giant usually low; a young hero usually mid to high and energetic; a calm strong woman mid-low and cool; a bright, bubbly girl high and light; a child high). No two characters sound alike. Write each voice once; it is used for every line they say." : "",
    o.mode !== "action" ? (o.language === "ja" ? "LANGUAGE: the film is voiced in JAPANESE: write every line's `text` in English (for the subtitles) AND in natural spoken anime Japanese in `text_ja`, the same meaning and about the same length." : "LANGUAGE: every line in natural spoken English.") : "",
    o.script ? `THE PERSON'S OWN SCRIPT comes with the request. It is the film: keep EVERY event it has, in its order, and every line it gives, word for word${o.language === "ja" ? " (in `text`; and in Japanese in `text_ja`)" : ""}. Never add an event, cut one, or change what happens, who does it or how it ends. Where it names characters, use their labels instead. When it is shorter than ${S} seconds, fill exactly ${S} seconds by adding DETAIL only: camera moves, motion, reactions, impact frames, held moments, the silent beat, sound.` : "",
    // (owner, Dec 20 2026: a TikTok anime clip as the reference, "it'll automatically follow the style and everything")
    o.follow ? "THE REFERENCE CLIP comes with the request, watched and written down shot by shot: it IS the plan. Its events, choreography, camera moves and timing come first; THE RHYTHM and THE CRAFT above only fill what it leaves open (keep their quality: suspended beats, impact frames, consequences). PLACES and WHO CAN FLY still hold: a character who cannot fly does in the air only what a leap can. Its world replaces any you would invent. WHAT DRAWS CLEAN still holds: where the clip has a veil of dust, smoke or haze across the people, keep it BEHIND them. Its characters are never copied: the cast below plays its roles." : "",
    own ? EXAMPLE_SHOTS : EXAMPLE,
  ].filter(Boolean).join("\n");
};

/** What the writer is told about the film: who is in it (ids, looks; names for the writer only), the world, the ask. */
/** `only`: the person tagged who is in the film (owner, Dec 20 2026: "will it know to ONLY use the ones I connected"):
 *  the characters not tagged never reach the writer, and it adds no one else unless what they ask for needs it. */
/** What the writer is told of the show's look (Dec 21 2026, anime-rnd/style: an uploaded risograph look with round
 *  dot-eyed people came out with anime proportions, terracotta roofs and sunset gradients, because the writer never saw
 *  the look and its words went into every generation; told the look, 4.0 -> 6.0, palette 4.5 -> 8). For the person's own
 *  look only: a preset's words told to the writer were repeated in every beat and pushed Retro 90s' lines heavier than its
 *  own frames (7.0 -> 4.5); its four frames carry it better. */
export const screenplayLook = (bible: string) => `THE LOOK every frame of this film is drawn in (the show's own): ${words(bible, 1400)}\nWrite every character's \`look\`, the \`world\`, the places and the beats in THIS look's own drawing terms: its body proportions, faces and eyes, line and palette (a round, simple face where the look draws round, simple faces). Use only colours the look uses, and say how a sky, sea, fire or light looks in its palette. Never call anything realistic, photographic, 3D or in another drawing style.`;
export function screenplayAsk(o: { cast: ScreenplayCastIn[]; series?: string | null; note?: string; script?: string; past?: string[]; seconds: number; only?: boolean; /** what the writer is told about a reference clip */ reference?: string; /** the show's look (its style bible) */ look?: string | null; /** Toonshift: the real clip its people come from, and where the film starts */ start?: string; /** the show's production room (studio-show-use.ts); absent = asked exactly as before */ room?: string; /** the storyboard they have, written again for other settings (studio-anime-again.ts) */ before?: string }): string {
  // (a copied character, Dec 21 2026: the copy of the owner's clip had the cast copied white-and-teal and red, and the
  //  writer, told only "a famous character", wrote their usual yellow-and-blue and red-and-white costumes into every
  //  part; Kling drew those. A copy's look is the copy's.)
  // (how a famous one sounds, from the research on them: the writer's own memory was the only source before Dec 24 2026)
  const sounds = (c: ScreenplayCastIn) => c.fan && c.canon?.voice ? ` HOW THEY SOUND (write their voice from this, in your 8 to 16 words): ${words(c.canon.voice, 160)}.` : "";
  const who = o.cast.map((c) => (c.copied
    ? `- id ${c.id}: a character COPIED EXACTLY from the person's clip${c.fan ? ` (a famous one; for you only, never written anywhere: ${c.fan}; their moves and powers may follow it: ${canonText(c.canon)})` : ` (their name, for you only, never written: ${c.name})`}. THEIR LOOK, EXACTLY AS IN THE CLIP (write it as their \`look\`, word for word in substance, and name their \`label\` by it; NEVER their usual costume or colours from any other work): ${c.describe}`
    // (a customer, Dec 21 2026: their own picture of Emperor Mark, taken for a famous character, was written in that
    //  character's usual costume; the person's picture is the look)
    : c.fan && c.own
    ? `- id ${c.id}: a FAMOUS character (for you only, never written anywhere: ${c.fan}) in the person's OWN picture. THEIR LOOK IS THE PICTURE'S, not their usual costume (write it as their \`look\` and name their \`label\` by it): ${c.describe}. What they can do, by how it looks (write only the looks, never these names): ${canonText(c.canon)}`
    : c.fan
    ? `- id ${c.id}: a FAMOUS character (for you only, never written anywhere: ${c.fan}). Give them a one-line plain look${c.drawn_as ? `, true to how they are drawn here: ${words(c.drawn_as, 500)}` : ""}. What they can do, by how it looks (write only the looks, never these names): ${canonText(c.canon)}`
    : `- id ${c.id}: an ORIGINAL character (their name, for you only, never written: ${c.name}). Their look: ${c.describe}.${c.both ? " (The person's own words come first, then what their picture shows: keep all of it, and where the two differ the person's words win.)" : ""}${c.personality ? ` How they act: ${c.personality}.` : ""}${c.person ? ` This is a REAL PERSON, and whoever ordered the film wants to know them on sight. Their \`look\` is filled in from these words by us: answer it with "AS DESCRIBED", or, ONLY when the person asked for other clothes or the story they asked for needs them, with "WEARS: " and every garment from neck to shoes with its colour (the same in a beat's \`looks\`). Never describe their face, hair, skin or build anywhere else, and never against these words. Within the first three beats their face is seen large, clear and lit${o.cast.filter((x) => x.person).length > 1 ? " (each of the real people)" : ""}, and come back to their face in close-up at every turn of the story.` : ""}`) + sounds(c));
  return [o.series ? `The world of the show: ${o.series}` : null,
    o.look && !o.reference ? screenplayLook(o.look) : null,
    who.length ? `The characters (use exactly these ids):\n${who.join("\n")}${o.only ? `\nThe person chose ${who.length === 1 ? "this character" : `these ${who.length} characters`} for the film: they are its ONLY characters${who.length > 1 ? ", and every one of them appears" : ""}. Add no other character (no extras) unless what the person wants asks for one (a stranger, a villain they describe). The nameless background people of a place are not characters: they go in its \`crowd\` only.` : ""}` : "No characters are given: invent the ones the film needs as extras (x1, x2...), each with full design notes.",
    o.past?.length ? `Films already made (never repeat one): ${o.past.join(" ")}` : null,
    o.reference ?? null, o.start ?? null, ...(o.room ? [o.room] : []),
    o.note ? `What the person wants${o.reference ? " (changes to the reference win over it)" : ""}: ${o.note}` : null,
    o.script ? `THE PERSON'S OWN SCRIPT (keep its events, order and lines; fill it out to ${o.seconds} seconds with detail only):\n${o.script}` : null,
    o.before ?? null,
    `Write the ${o.seconds}-second screenplay.`].filter(Boolean).join("\n\n");
}

const Str = { type: "string" } as const;
const lineSchema = (ja: boolean) => ({ anyOf: [{ type: "null" }, { type: "object", additionalProperties: false, required: ja ? ["who", "text", "text_ja", "how"] : ["who", "text", "how"], properties: { who: Str, text: Str, how: Str, ...(ja ? { text_ja: Str } : {}) } }] });
const WATCHED = /\b(spectators?|audience|grandstands?|bleachers|spectator stands|the stands|packed (?:stands|seats)|crowd)\b/i, EMPTY = /\b(empty|deserted|abandoned|ruined|nobody|no one)\b/i;
export const screenplaySchema = (ja = false) => ({ type: "object", additionalProperties: false, required: ["title", "logline", "plot", "premise", "cast", "world", "places", "tone", "beats"], properties: {
  tone: { type: "string", enum: ["action", "drama"] },
  title: Str, logline: Str, plot: { type: "object", additionalProperties: false, required: ["setup", "development", "turn", "payoff"], properties: { setup: Str, development: Str, turn: Str, payoff: Str } },
  premise: Str, world: Str,
  places: { type: "array", items: { type: "object", additionalProperties: false, required: ["id", "look", "crowd"], properties: { id: Str, look: Str, crowd: Str } } },
  cast: { type: "array", items: { type: "object", additionalProperties: false, required: ["id", "label", "look", "flies", "voice"], properties: { id: Str, label: Str, look: Str, flies: { type: "boolean" }, voice: Str } } },
  beats: { type: "array", items: { type: "object", additionalProperties: false, required: ["from", "to", "camera", "what", "sound", "hit", "line", "after", "soft", "looks", "place", "seen", "air"], properties: {
    from: { type: "number" }, to: { type: "number" }, camera: Str, what: Str, sound: Str, hit: { type: "boolean" }, line: lineSchema(ja), after: Str, soft: Str, place: Str, seen: { type: "array", items: Str }, air: { type: "array", items: Str },
    looks: { type: "array", items: { type: "object", additionalProperties: false, required: ["who", "look"], properties: { who: Str, look: Str } } } } } } } });

// ---------------------------------------------------------------------------------------------------
// Names the engine must never read
// ---------------------------------------------------------------------------------------------------
const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Words of a name that are too common to stand for it on their own (they stay checked as part of the whole name). */
const COMMON = new Set(["the", "from", "son", "and", "of", "mr", "mrs", "miss", "lord", "lady", "king", "queen", "doctor", "captain", "big", "little", "red", "blue", "black", "white", "dark", "monkey"]);
/** Ordinary words in the well-known names list (a howl of wind is not the castle film). */
const KNOWN_ORDINARY = new Set(["howl", "olaf"]);
const KNOWN_RE = new RegExp(`(^|[^a-z0-9])(${[...NOT_OURS, ...NOT_OURS_ANIME, ...FAN_EXTRA.filter((x) => !KNOWN_ORDINARY.has(x))].join("|")})(?![a-z0-9])`, "i");
/** The names to look for: every cast member's whole name and given name; a famous character's name, the work it is
 *  from (its articles' titles) and its moves and forms. `spoken` are the names a line may not say: only the famous ones
 *  (an original character may be called by name in a line; the engine does not know them). */
export function screenplayNames(cast: ScreenplayCastIn[]): { written: string[]; spoken: string[] } {
  const parts = (n: string) => { const ws = n.split(/[^\p{L}\p{N}'-]+/u).filter(Boolean); return [n, ...ws.filter((w, i) => w.length >= (i === 0 ? 3 : 4) && !COMMON.has(w.toLowerCase()))]; };
  const written = new Set<string>(), spoken = new Set<string>();
  for (const c of cast) {
    // (Dec 23 2026: someone from a clip is named after what they wear, "Blue beanie", and a label may say just that: every
    //  film with one was sent back twice and failed. A word that only describes a real person is no name)
    //  (Dec 27 2026: so is someone copied from a clip whose name nobody knows. They are called by their part, "Elderly
    //  man", and their look says "elderly man": three drafts paid for one. Several ordinary words together are no name)
    const plainly = (c.person || c.copied) && !c.fan ? new Set(`${c.describe} ${c.role ?? ""}`.toLowerCase().split(/[^\p{L}\p{N}']+/u)) : null;
    const onlyDescribes = (p: string) => { const ws = p.toLowerCase().split(/[^\p{L}\p{N}']+/u).filter(Boolean); return !!plainly && ws.every((w) => plainly.has(w) || (!!c.copied && ws.length > 1 && isWord(w))); };
    for (const p of parts(words(c.name, 60))) if (!onlyDescribes(p)) written.add(p);
    if (c.fan) {
      const fanNames = [...parts(words(c.fan, 60)), ...String(c.canon?.source ?? "").split(/\s*\+\s*/).map((t) => t.replace(/\(.*?\)/g, "").replace(/\/.*$/, "").replace(/^list of\s+|\s+(characters|wiki)\s*$/gi, "").trim()).filter((t) => t.length >= 3).flatMap(parts),
        // a move's or a form's own name (capitalised: "Rasengan", "Krampuslauf"), never a plain word a card lists as one
        // (Krampus's "chains" and "birch rods" stopped every beat with a chain in it: Dec 21 2026)
        ...[...(c.canon?.moves ?? []), ...(c.canon?.forms ?? [])].map((m: any) => words(m?.name, 60).replace(/\s*\(.*\)$/, "")).filter((t: string) => t.length >= 3 && /\p{Lu}/u.test(t))];
      for (const p of fanNames) { written.add(p); spoken.add(p); }
    }
  }
  const clean = (s: Set<string>) => [...s].map((x) => x.trim()).filter((x) => x.length >= 3);
  return { written: clean(written), spoken: clean(spoken) };
}
/** Whether a text names someone (Dec 24 2026, the owner's 2:46 copy: "arena light" stopped it for Light Yagami, and
 *  "power" for a wiki page called "Android 18/Power and Abilities"; "flight", "punch" and "beast" had sent back others'
 *  films). A name that is itself an ordinary word counts only when it is written as a name: with its capital, inside a
 *  sentence. Anything else (Genos, Kamehameha, "Light Yagami") counts however it is written. */
const isWord = (n: string) => ORDINARY_WORDS.has(n.toLowerCase());
const STARTS = /(^|[.!?:;|\u2026\n]["'\u201c\u2018)\]]*|["\u201c(\[])\s*$/;
function namedAt(text: string, n: string): number[] {
  const plain = isWord(n), out: number[] = [];
  for (const m of text.matchAll(new RegExp(`(^|[^\\p{L}\\p{N}])(${esc(n)})(?![\\p{L}\\p{N}])`, "giu"))) {
    const at = m.index! + m[1].length, as = m[2];
    if (plain && !(/^\p{Lu}/u.test(as) && as !== as.toUpperCase() && !STARTS.test(text.slice(0, at)))) continue;
    out.push(at);
  }
  return out;
}
const hits = (text: string, names: string[]) => names.filter((n) => namedAt(text, n).length > 0);
/** A cast member's own name left in what we see or hear becomes their label (the last way out before a finished script is
 *  thrown away over a word; lines keep what is said). Mutates the screenplay. */
export function namesToLabels(sp: Pick<Screenplay, "premise" | "world" | "cast" | "beats">, cast: ScreenplayCastIn[]): void {
  const who = sp.cast.flatMap((c) => { const m = cast.find((x) => x.id === c.id); if (!m) return [];
    const whole = [...new Set([m.fan ? words(m.fan, 60).split(",")[0].trim() : "", words(m.name, 60)])].filter((x) => x.length >= 3);
    return [...whole, ...whole.map((x) => x.split(/\s+/)[0]).filter((x) => x.length >= 3 && !COMMON.has(x.toLowerCase()))].map((n) => ({ n, label: c.label })); }).sort((a, b) => b.n.length - a.n.length);
  const fix = (t: string) => { for (const { n, label } of who) for (const at of namedAt(t, n).reverse()) {
      const start = STARTS.test(t.slice(0, at)), as = start ? label.replace(/^./, (c) => c.toUpperCase()) : label.replace(/^The /, "the ");
      t = `${t.slice(0, at).replace(/\b(the)\s+$/i, "")}${as}${t.slice(at + n.length)}`; }
    return t; };
  sp.premise = fix(sp.premise); sp.world = fix(sp.world);
  for (const b of sp.beats) { b.what = fix(b.what); b.camera = fix(b.camera); b.sound = fix(b.sound); if (b.soft) b.soft = fix(b.soft); if (b.after) b.after = fix(b.after); }
}
/** What names the engine would read: each fault says where. */
export function screenplayNameFaults(sp: Pick<Screenplay, "premise" | "world" | "cast" | "beats">, names: { written: string[]; spoken: string[] }): string[] {
  const out: string[] = [];
  const look = (where: string, text: string, list: string[], known = true) => { const h = hits(text, list); const k = known ? KNOWN_RE.exec(text)?.[2] : null; if (k && !h.some((x) => x.toLowerCase() === k.toLowerCase())) h.push(k); if (h.length) out.push(`${where} names ${[...new Set(h)].map((x) => `"${x}"`).join(", ")}`); };
  look("the premise", sp.premise, names.written); look("the world", sp.world, names.written);
  sp.cast.forEach((c) => look(`the cast label "${c.label}"`, [c.label, c.look, (c as any).voice].filter(Boolean).join(" | "), names.written));
  sp.beats.forEach((b, i) => { look(`beat ${i + 1}`, [b.camera, b.what, b.sound].filter(Boolean).join(" | "), names.written); if (b.line) look(`beat ${i + 1}'s line`, [b.line.text, b.line.text_ja].filter(Boolean).join(" | "), names.spoken); });
  return out;
}

// ---------------------------------------------------------------------------------------------------
// The writer's answer, checked
// ---------------------------------------------------------------------------------------------------
/** The beats' timing: contiguous from 0 to the length, each within its limits. Small slips (up to 0.3 s) are closed;
 *  anything else is a fault for the writer. Mutates the beats' times to the snapped values. */
export function beatTimingFaults(beats: ScreenplayBeat[], seconds: number): string[] {
  const L = SCREENPLAY_LIMITS, out: string[] = [];
  if (!beats.length) return ["there are no beats"];
  if (Math.abs(beats[0].from) <= L.snap) beats[0].from = 0; else out.push(`the first beat starts at ${beats[0].from} s, not 0 s`);
  for (let i = 1; i < beats.length; i++) {
    const gap = beats[i].from - beats[i - 1].to;
    if (Math.abs(gap) <= L.snap) beats[i].from = beats[i - 1].to; else out.push(`beat ${i + 1} starts at ${beats[i].from} s but beat ${i} ends at ${beats[i - 1].to} s`);
  }
  const last = beats[beats.length - 1];
  if (Math.abs(last.to - seconds) <= Math.max(L.snap, seconds * 0.01)) last.to = seconds; else out.push(`the beats end at ${last.to} s, not ${seconds} s`);
  beats.forEach((b, i) => { const d = r1(b.to - b.from); if (d < L.beat_min || d > L.beat_max) out.push(`beat ${i + 1} lasts ${d} s (each beat is 1 to 4 s)`); });
  return out;
}

/** Beats whose timing alone is off, put right without the writer (Dec 24 2026: a finished screenplay was thrown away
 *  because one beat of 60 lasted 0.2 s): every beat keeps its order and its share of the time, none shorter or longer than
 *  allowed, and together they run exactly the film's length. Only when the writer's own time is near the film's
 *  (0.7 to 1.4 of it); further off the story itself is the wrong length, and that is for the writer. Mutates the beats. */
export function mendTiming(beats: ScreenplayBeat[], seconds: number): boolean {
  const L = SCREENPLAY_LIMITS, n = beats.length, lo = Math.round(L.beat_min * 10), hi = Math.round(L.beat_max * 10), total = Math.round(seconds * 10);
  if (!n || n * lo > total || n * hi < total) return false;
  const d = beats.map((b) => Math.min(hi, Math.max(lo, Math.round((b.to - b.from) * 10) || lo))), sum = d.reduce((a, b) => a + b, 0);
  if (sum < total * 0.7 || sum > total * 1.4) return false;
  for (let i = 0; i < n; i++) d[i] = Math.min(hi, Math.max(lo, Math.round((d[i] * total) / sum)));
  // the tenths left over go where there is most room, one at a time
  for (let left = total - d.reduce((a, b) => a + b, 0); left; left += left > 0 ? -1 : 1) {
    let at = -1; for (let i = 0; i < n; i++) if (left > 0 ? d[i] < hi && (at < 0 || d[i] < d[at]) : d[i] > lo && (at < 0 || d[i] > d[at])) at = i;
    if (at < 0) return false; d[at] += left > 0 ? 1 : -1;
  }
  let t = 0; beats.forEach((b, i) => { b.from = r1(t / 10); t += d[i]; b.to = r1(t / 10); });
  return true;
}

/** The writer's answer cleaned into the contract, with what is wrong with it (empty when it is usable). */
export function screenplayFrom(out: any, o: { seconds: number; mode: AnimeMode; language: AnimeLanguage; cast: ScreenplayCastIn[]; art: string; /** the last try: a cast name left in it becomes a label */ last?: boolean }): { screenplay: Screenplay; title: string; logline: string; plot: { setup: string; development: string; turn: string; payoff: string } | null; faults: string[]; /** craft slips (screenplayCraftFaults): one rewrite asked, then used anyway */ craft: string[] } {
  const L = SCREENPLAY_LIMITS, faults: string[] = [], ja = o.language === "ja";
  const given = new Map(o.cast.map((c) => [c.id, c]));
  const cast: Screenplay["cast"] = [];
  for (const c of Array.isArray(out?.cast) ? out.cast : []) {
    const id = words(c?.id, 40), member = given.get(id);
    if (!member && !/^x\d{1,2}$/.test(id)) continue;
    if (cast.some((x) => x.id === id)) continue;
    const label = words(c?.label, L.label_max).replace(/[.]+$/, "");
    // a famous character's note is one short line (a detailed canon design is refused; Dec 20 2026)
    // (the person's own picture of one is its look, in full: Dec 21 2026)
    // (a real person: the words they are drawn from, whole; only their clothes may change with the story)
    const look = member?.person ? dressedAs(member.describe, /^\s*wears\s*:/i.test(String(c?.look)) ? String(c.look) : "") : member?.fan && !member.own && !member.copied ? sentences(String(c?.look ?? "").split(/\n/)[0], L.fan_look_max) : sentences(c?.look, L.look_max);
    if (!label || !look) { faults.push(`the cast entry ${id} has no label or look`); continue; }
    const voice = o.mode !== "action" ? words(c?.voice, 160).replace(/[.]+$/, "") : "";
    cast.push({ id, label, look, ...(member?.person ? { person: true as const } : {}), ...(typeof c?.flies === "boolean" ? { flies: c.flies } : {}), ...(voice ? { voice } : {}) });
  }
  if (new Set(cast.map((c) => c.label.toLowerCase())).size < cast.length) faults.push("two characters share a label");
  const ids = new Set(cast.map((c) => c.id));
  const beats: ScreenplayBeat[] = (Array.isArray(out?.beats) ? out.beats : []).map((b: any) => {
    const line = b?.line && o.mode !== "action" ? (() => {
      const who = words(b.line.who, 40), text = words(b.line.text, L.line_max);
      if (!text || !(ids.has(who) || (o.mode === "narrated" && who === "narrator"))) return undefined;
      return { who, text, ...(ja && words(b.line.text_ja, L.line_max) ? { text_ja: words(b.line.text_ja, L.line_max) } : {}), ...(words(b.line.how, 60) ? { how: words(b.line.how, 60).replace(/[[\]]/g, "") } : {}) };
    })() : undefined;
    return { from: r1(Number(b?.from) || 0), to: r1(Number(b?.to) || 0), camera: words(b?.camera, L.camera_max), what: sentences(b?.what, L.what_max), sound: words(b?.sound, L.sound_max), hit: b?.hit === true, ...(line ? { line } : {}), ...(words(b?.after, 300) ? { after: words(b?.after, 300) } : {}), ...(sentences(b?.soft, L.what_max) ? { soft: sentences(b?.soft, L.what_max) } : {}),
      ...((() => { const ls = (Array.isArray(b?.looks) ? b.looks : []).map((x: any) => ({ who: words(x?.who, 40), look: given.get(x?.who)?.person ? dressedAs(given.get(x.who)!.describe, /^\s*wears\s*:/i.test(String(x?.look)) ? String(x.look) : "") : sentences(x?.look, L.look_max) })).filter((x: any) => x.who && x.look && (given.has(x.who) || cast.some((c) => c.id === x.who))); return ls.length ? { looks: ls } : {}; })()),
      ...(words(b?.place, 40) ? { place: words(b.place, 40) } : {}), ...(Array.isArray(b?.seen) ? { seen: [...new Set<string>([...b.seen.map((x: any) => words(x, 40)).filter((x: string) => ids.has(x)), ...(line && line.who !== "narrator" && !b.seen.length ? [line.who] : [])])] } : {}), ...(Array.isArray(b?.air) ? { air: [...new Set<string>(b.air.map((x: any) => words(x, 40)).filter((x: string) => ids.has(x)))] } : {}) };
  }).filter((b: ScreenplayBeat) => b.what).sort((a: ScreenplayBeat, b: ScreenplayBeat) => a.from - b.from);
  { const was = beats.map((b) => [b.from, b.to] as const), off = beatTimingFaults(beats, o.seconds);
    // (snapping may have moved some already: mended from what the writer wrote)
    if (off.length && o.last) { beats.forEach((b, i) => { [b.from, b.to] = was[i]; }); if (!mendTiming(beats, o.seconds)) faults.push(...off); }
    else faults.push(...off); }
  cutsAsCuts(beats);
  const tone: ScreenplayTone = out?.tone === "drama" ? "drama" : "action";
  // (a drama's art loses the fight craft; the look's own words, when the show has a look, stay)
  const art = tone === "drama" ? o.art.replace(SCREENPLAY_CRAFT, DRAMA_CRAFT).replace(LOOK_CRAFT, LOOK_DRAMA_CRAFT) : o.art;
  const places: ScreenplayPlace[] = []; for (const x of Array.isArray(out?.places) ? out.places : []) { const id = words(x?.id, 40), look = sentences(x?.look, 600), crowd = sentences(x?.crowd, 400); if (id && look && !places.some((q) => q.id === id)) places.push({ id, look, ...(crowd.length > 8 ? { crowd } : {}) }); }
  const screenplay: Screenplay = { v: 1, premise: words(out?.premise, L.premise_max), cast, world: words(out?.world, 600), art, sound: screenplaySound(o.mode, o.language, tone), beats: tone === "drama" ? beats.map((b: ScreenplayBeat) => ({ ...b, hit: false })) : beats, ...(tone === "drama" ? { tone } : {}), ...(places.length ? { places } : {}) };
  // (a small blank is filled from the rest on a later try, never a reason to lose the script)
  if (o.last && beats.length) { if (!screenplay.premise) screenplay.premise = words(out?.logline, L.premise_max) || words(beats[0].what, L.premise_max); if (!screenplay.world) screenplay.world = words(places[0]?.look, 600); }
  if (!screenplay.premise) faults.push("there is no premise");
  if (!screenplay.world) faults.push("there is no world");
  if (o.last) namesToLabels(screenplay, o.cast);
  faults.push(...screenplayNameFaults(screenplay, screenplayNames(o.cast)));
  const logline = words(out?.logline, 600), title = words(out?.title, 120) || (o.last ? words(logline || screenplay.premise, 60).replace(/[.,;:]+$/, "") : "");
  const all = [title, logline, screenplay.premise, screenplay.world, ...places.map((p) => p.crowd ?? ""), ...cast.map((c) => `${c.label} ${c.look}`), ...beats.map((b) => `${b.what} ${b.sound} ${b.line?.text ?? ""}`)].join(" ");
  if (screenAnimeText(all)) faults.push("it breaks the rating (no gore, nothing sexual, nobody else's work by name)");
  const p = out?.plot && typeof out.plot === "object" ? { setup: words(out.plot.setup, 300), development: words(out.plot.development, 300), turn: words(out.plot.turn, 300), payoff: words(out.plot.payoff, 300) } : null;
  if (!title) faults.push("there is no title");
  return { screenplay, title, logline, plot: p && p.setup && p.payoff ? p : null, faults, craft: screenplayCraftFaults(screenplay, o.seconds, o.cast) };
}

// ---------------------------------------------------------------------------------------------------
// The story's craft, checked (owner, Dec 20 2026, Hulk vs Conquest: a fight that jumped between 8 places, a brute who
// cannot fly hovering in the sky). The opening is left to the writer and the clip: the owner, Dec 21 2026, "the
// beginning starting the way it does as is is fine ... all viral content for anime style videos all start like that". Craft faults ask for one rewrite; a second screenplay that still
// has some is used anyway (a film, never an error, for a craft slip).
// ---------------------------------------------------------------------------------------------------
const COLOURS = ["green", "purple", "red", "blue", "black", "white", "silver", "gold", "golden", "orange", "yellow", "grey", "gray", "pink", "brown", "crimson", "violet", "teal", "navy", "blond", "blonde"];
/** The description without the colours it says are NOT there ("black hair with no grey": a customer's look, Dec 23 2026,
 *  written twice over for leaving out grey). */
const coloursNamed = (t: string) => { const c = `(?:${COLOURS.join("|")})(?:ish)?`; return t.replace(new RegExp(`\\b(?:no|not|without|never|free of)\\s+(?:(?:any|visible|a|the|hint|trace|touch|bit|of|hints|traces)\\s+)*${c}(?:\\s*(?:/|\\bor\\b|\\bnor\\b)\\s*${c})*\\b`, "gi"), ""); };
/** What is wrong with the story's craft, each with where (empty when it is fine). `given`: the person's characters
 *  (a famous one must keep the colours the person described: Dec 21 2026, a rewrite turned the green giant in purple
 *  shorts into "an original stone-skinned giant"). */
export function screenplayCraftFaults(sp: Screenplay, seconds: number, given: ScreenplayCastIn[] = []): string[] {
  const out: string[] = [], late: string[] = [];
  // (not a copied one, nor one in the person's own picture: their look is put in for them afterwards, so a script is never
  // sent back for it; the owner's 2:46 film lost a whole draft to this, Dec 24 2026)
  for (const g of given.filter((x) => x.fan && !x.copied && !x.own)) {
    const c = sp.cast.find((x) => x.id === g.id); if (!c) continue;
    const said = coloursNamed(g.describe), want = COLOURS.filter((k) => new RegExp(`\\b${k}`, "i").test(said)), text = `${c.label} ${c.look}`;
    const missing = want.filter((k) => !new RegExp(`\\b${k === "gray" ? "gr[ae]y" : k === "grey" ? "gr[ae]y" : k}`, "i").test(text));
    if (missing.length) late.push(`${c.label}'s look leaves out ${missing.join(" and ")}: the person describes them as "${words(g.describe, 120)}"; keep those colours so they are recognisable`);
  }
  // REAL PEOPLE: a viewer must know every one of them early (each named in the first three beats)
  const real = sp.cast.filter((c) => given.some((g) => g.person && g.id === c.id));
  if (real.length && real.length <= 4) {
    const seen = sp.beats.slice(0, 3).map((b) => `${b.what} ${b.camera}`).join(" ").toLowerCase(), gone = real.filter((c) => !seen.includes(c.label.toLowerCase()));
    if (gone.length) late.push(`the first three beats leave out ${gone.map((c) => c.label).join(" and ")}: show each real person there, named by label, their face large and clear`);
  }
  // PLACES: known ids, how many, how often it changes
  if (sp.places?.length) {
    const known = new Set(sp.places.map((p) => p.id)), used = new Set<string>();
    sp.beats.forEach((b, i) => { if (b.place && !known.has(b.place)) out.push(`beat ${i + 1}'s place "${b.place}" is not in places`); else if (b.place) used.add(b.place); });
    // (a place where people watch, with nobody in it)
    for (const p of sp.places) if (used.has(p.id) && !p.crowd && WATCHED.test(`${p.id} ${p.look}`) && !EMPTY.test(p.look)) out.push(`the place "${p.id}" is where people watch, but its crowd is empty: say who fills it`);
    if (used.size > maxPlaces(seconds)) out.push(`the film uses ${used.size} places (${maxPlaces(seconds)} at most for ${seconds} s)`);
    // (a cut to people who are somewhere else is no journey: counted apart)
    const moved = sp.beats.flatMap((b, i) => (i && b.place && sp.beats[i - 1].place && b.place !== sp.beats[i - 1].place ? [i] : [])), cuts = moved.filter((i) => cutTo(sp.beats, i)), switches = moved.length - cuts.length;
    if (switches > maxPlaces(seconds)) out.push(`the film changes place ${switches} times (stay in each place at least 8 s)`);
    if (cuts.length > maxCuts(seconds)) out.push(`the film cuts away to other people and back ${cuts.length} times (${maxCuts(seconds)} at most: gather their reactions into fewer, longer visits)`);
    sp.beats.forEach((b, i) => { if (b.seen && !b.seen.length && CAMERA_TRIP.test(`${b.camera} ${b.what}`) && (moved.includes(i) || moved.includes(i + 1))) out.push(`beat ${i + 1} only flies the camera to another place: take it out and hard cut there`); });
  } else if (sp.beats.some((b) => b.place)) out.push("the beats name places but there are no places");
  // WHO CAN FLY: a non-flyer off the ground more than 3 s in a row, or written hovering
  for (const c of sp.cast.filter((x) => x.flies === false)) {
    let run = 0, from = -1;
    sp.beats.forEach((b, i) => {
      if (b.air?.includes(c.id)) { if (run === 0) from = i; run += b.to - b.from; if (run > 3.05 && (i + 1 === sp.beats.length || !sp.beats[i + 1].air?.includes(c.id))) out.push(`${c.label} cannot fly but is off the ground for ${r1(run)} s (beats ${from + 1} to ${i + 1}): one leap or fall, then they land`); }
      else run = 0;
      if (new RegExp(`${esc(c.label)}(?:\\s+(?!at\\b|toward|to\\b|as\\b|while\\b|and\\s+the\\b)[\\w'-]+){0,4}?\\s+(?:in place |still )?\\b(hover|hovers|hovering|floats?|floating|levitat|sustained in (the )?(air|sky)|stays? (in|up in) the (air|sky))`, "i").test(b.what)) out.push(`beat ${i + 1}: ${c.label} cannot fly but hovers`);
    });
  }
  return [...out, ...late];
}

// ---------------------------------------------------------------------------------------------------
// Changes by the person, free, before the film is made
// ---------------------------------------------------------------------------------------------------
/** Beats stretched or shrunk in proportion so they stay contiguous from 0 and end exactly at `total`. */
export function retime(beats: ScreenplayBeat[], total: number): ScreenplayBeat[] {
  const sum = beats.reduce((a, b) => a + (b.to - b.from), 0);
  if (!beats.length || sum <= 0) return beats;
  let at = 0;
  return beats.map((b, i) => { const from = at, to = i === beats.length - 1 ? total : r1(at + (b.to - b.from) * (total / sum)); at = to; return { ...b, from, to }; });
}
/** `{ beats: [{ i, what?, line? }], remove_beats: [i] }`: `i` is the beat's place (from 0) in the screenplay as it is;
 *  a beat taken out gives its time to the others in proportion (the total stays the same). Every change is screened;
 *  a line must fit its beat; a film without words takes none; nobody is named where the engine reads. */
export function editScreenplay(sp: Screenplay, raw: any, o: { mode: AnimeMode; cast: ScreenplayCastIn[] }): Screenplay {
  const L = SCREENPLAY_LIMITS, total = sp.beats.at(-1)?.to ?? 0;
  const edits = (Array.isArray(raw?.beats) ? raw.beats : []).slice(0, 600);
  const out = new Set((Array.isArray(raw?.remove_beats) ? raw.remove_beats : []).map((x: any) => Number(x)).filter((x: number) => Number.isInteger(x)));
  const fits = (text: string, seconds: number) => text.split(/\s+/).filter(Boolean).length <= Math.max(3, Math.ceil(seconds * 2.8));
  const names = screenplayNames(o.cast);
  let beats = sp.beats.map((b) => ({ ...b, ...(b.line ? { line: { ...b.line } } : {}) })) as ScreenplayBeat[];
  for (const e of edits) {
    const i = Number(e?.i); if (!Number.isInteger(i) || i < 0 || i >= beats.length) throw new ShortsError("beat_unknown", "That beat is not in the storyboard any more.", 400);
    const b = beats[i], secs = r1(b.to - b.from);
    if (e.what != null) { const w = sentences(e.what, L.what_max); if (w.length < 4) throw new ShortsError("beat_empty", "Say what happens in the beat.", 400); if (w !== b.what) { delete b.soft; delete b.seen; } b.what = w; }
    if (e.line !== undefined) {
      if (e.line === null || !words(e.line?.text, L.line_max)) delete b.line;
      else {
        if (o.mode === "action") throw new ShortsError("beat_no_words", "This film has no words: it is told by sound alone.", 400);
        const who = b.line?.who ?? words(e.line?.who, 40);
        if (!who || !(sp.cast.some((c) => c.id === who) || (o.mode === "narrated" && who === "narrator"))) throw new ShortsError("beat_no_speaker", "Nobody speaks in this beat. Say who says it.", 400);
        // (the line as it was keeps its Japanese: only what happens around it was changed)
        const text = words(e.line.text, L.line_max), ja = b.line?.text === text ? b.line.text_ja : undefined;
        b.line = { who, text, ...(b.line?.how ? { how: b.line.how } : {}), ...(ja ? { text_ja: ja } : {}) };
        if (!fits(b.line.text, secs)) throw new ShortsError("beat_long", `That line is too long for a ${secs} s beat. Shorten it.`, 400);
      }
    }
    const refused = screenAnimeText(`${b.what} ${b.line?.text ?? ""}`); if (refused) throw new ShortsError("anime_refused", refused, 422);
    const named = screenplayNameFaults({ premise: "", world: "", cast: [], beats: [b] }, names);
    if (named.length) { const lab = sp.cast.map((c) => `"${c.label}"`).slice(0, 3).join(", ");
      throw new ShortsError("beat_named", `Call the characters by how they look${lab ? ` (${lab})` : ""}, not by name: the film engine only knows them by their looks, and refuses famous names.`, 422); }
  }
  if (out.size) {
    beats = beats.filter((_b, i) => !out.has(i));
    if (!beats.length) throw new ShortsError("storyboard_empty", "Keep at least one beat.", 400);
    beats = retime(beats, total);
  }
  return { ...sp, beats };
}
