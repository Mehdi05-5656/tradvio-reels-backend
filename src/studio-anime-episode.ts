// Anime Studio, phase D1 (docs/anime/PLAN.md, approved Dec 15 2026): the episode outline.
// The director writes an episode as a timed shot table before anything is filmed (reference 3: "edit your story in a
// table ($0) before touching 3D or video credits"): title, logline, "previously on", the cliffhanger, and scenes of
// shots, each with its place and camera, who is in it, what happens, its seconds, and its narration or line. Episodes are
// fully animated (owner, Dec 15: "no stillness ever"): every shot is filmed.
// Kept in studio_episodes (migration 20261223000000_studio_anime.sql, not applied yet). Writing it is free; the episode
// is priced before it is made (studio-anime.ts animeEpisodeCredits) and Starter makes shorts only.
// Dec 16 2026 (docs/anime/BUILD.md): the director is GPT-6.3 Astra (studio-anime-director.ts); the writer keeps the R&D's
// rules (say-see contract RND_SAYSEE.md, energy RND_ENERGY.md, efforts RND_EFFORTS.md); a film is an episode (16:9,
// 3/5/10 min) or a short (9:16, 15/30/60 s, one scene, a hook in its first 2 s); Japanese films carry each line and
// narration in Japanese too (the English stays for the subtitles). The storyboard can be changed free before making.
// Off until STUDIO_ANIME_ENABLED; admins only until STUDIO_ANIME_OPEN. NOT yet proven live (Dec 16 2026).
import { animeStyleOf } from "./studio-anime-styles.js";
import { randomUUID } from "node:crypto";
import { recordEvent } from "./studio-events.js";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Show } from "./studio-cartoon.js";
import { ANIME_EPISODE_MINUTES, ANIME_FAN_RATES, ANIME_RATES, ANIME_MOTION_PER_MIN, ANIME_RATING, animeRating, ANIME_SHAPE, ANIME_SHORT_SECONDS, animeEpisodeAllowed, animeEpisodeCredits, animeGenre, animeLanguage, animeShortCredits, screenAnimeText, goreIn, type AnimeKind, type AnimeLanguage, type AnimeMode, type AnimeTier } from "./studio-anime.js";
import { seriesOf } from "./studio-anime-show.js";
import { ASTRA_MODEL, askDirector } from "./studio-anime-director.js";
import { castSwapped, screenplayRoom } from "./studio-anime-swapped.js";
import { sayOutside } from "./studio-anime-outside.js";
import { ShortsError, askModel, type ShortsDeps } from "./studio-shorts.js";
import { FAN_STORY_RULE, canonText, fanOutlineFaults } from "./studio-anime-fan.js";
import { ANIME_CUSTOM, ANIME_FORMATS, animeMode, animeShape, screenplayCredits, shapeAspect, type AnimeShape } from "./studio-anime.js";
import { SCREENPLAY_LIMITS, SCREENPLAY_WRITER, editScreenplay, screenplayArt, screenplayAsk, screenplayFrom, screenplaySchema, type Screenplay, type ScreenplayCastIn } from "./studio-anime-screenplay.js";
import { engineLessons, GORE_TONED } from "./studio-anime-lessons.js";
import { storyRefused } from "./studio-anime-story-check.js";
import { isOneoff } from "./studio-anime-oneoff.js";
import type { PlanId } from "./studio.js";

const words = (v: unknown, max: number) => String(v ?? "").replace(/\u0000/g, "").replace(/\s+/g, " ").trim().slice(0, max);
/** What a shot shows, up to the worker's 600 characters; a longer one is cut at its last whole sentence (re-test 8, Dec 16 2026:
 *  the payoff shot reached the engine cut mid-word at 400, "... lies flattened between the Left mai"). */
export const ACTION_MAX = 600;
export const actionWords = (v: unknown, max = ACTION_MAX) => { const t = words(v, 100000); if (t.length <= max) return t;
  const cut = t.slice(0, max), end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "), /[.!?]$/.test(cut) ? cut.length - 1 : -1);
  return end >= max * 0.4 ? cut.slice(0, end + 1) : cut.slice(0, Math.max(cut.lastIndexOf(" "), 1)).replace(/[,;:]$/, "") + "."; };
export const SHOT_KINDS = ["motion", "still"] as const;
export const SHOT_CAMERAS = ["wide", "mid", "reverse"] as const;
export const EFFORT_KINDS = ["cry", "effort", "breath", "reaction"] as const;
export type AnimeEffort = { who: string; kind: (typeof EFFORT_KINDS)[number]; text: string };
export type AnimeLine = { who: string; text: string; text_ja?: string; /** how it is said: an acting note the voice performs */ how?: string };
export type AnimeShot = { id: string; seconds: number; kind: "motion" | "still"; camera: (typeof SHOT_CAMERAS)[number]; cast: string[]; action: string; narration: string; narration_ja?: string;
  line: AnimeLine | null; impact: boolean; effort?: AnimeEffort | null;
  /** STORY FACTS: what the story needs true and visible for this whole shot; the worker tells the engine and checks the
   *  frames against them (live re-test 7, Dec 17 2026: the film pushed Tavi out of the circle the story kept him in) */
  holds?: string[] };
export type AnimeScene = { id: string; place_id: string; summary: string; shots: AnimeShot[] };
/** An object the story keeps coming back to, with the look that must not change from shot to shot (live test Dec 16
 *  2026: the parcel's bell changed shape between takes). */
export type AnimeProp = { name: string; look: string };
/** The plot in four beats, written before any shot (起承転結: setup, development, turn, payoff; owner, Dec 16 2026: "there
 *  needs to be a PLOT that can start and end within it, following the classic anime formula"). */
export type AnimePlot = { setup: string; development: string; turn: string; payoff: string };
/** What a first-time viewer understood from the shots alone (the cold read), kept with the storyboard. */
export type AnimeRead = { score: number; complete: boolean; /** something put on a face or body (the engine paints it there) */ on_face?: boolean; /** positions, states, direction that jump between shots */ continuity?: string[]; /** shots whose action breaks a story fact or moves someone out of a space they must stay in */ fact_breaks?: string[]; /** the ending is its own big shot, not a detail */ payoff_shown?: boolean; who_and_want: string; how_it_ends: string; unexplained: string[]; confusing: string[]; unfilmable: string[]; rewritten: boolean };
export type AnimeOutline = { /** what its own rules and files are kept under (studio_show_notes.scope); without one, its own id */ scope?: string; title: string; logline: string; previously: string; cliffhanger: string; hook?: string; plot?: AnimePlot; props?: AnimeProp[]; scenes: AnimeScene[]; seconds: number; motion_seconds: number; read?: AnimeRead; /** the person's words asked for more than the engine draws: what we did about it, for the page */ toned?: string;
  /** SEKAI v3 (studio-anime-screenplay.ts): the film as one timed screenplay; `scenes` is empty. Films written before v3
   *  have scenes and no screenplay, and are made as before. */ screenplay?: Screenplay;
  /** when its script was written again for other settings (studio-anime-again.ts) */ again_at?: string;
  /** Toonshift: the clip its people come from (studio-toonshift.ts) */ toon?: import("./studio-toonshift.js").ToonFilm;
  /** the person's own words the screenplay was written from (kept as given, Dec 24 2026: a film could not be held against
   *  what was asked for) */ asked?: string; /** the person's own script, the same way */ script?: string;
  /** studio_assets ids of reference pictures or clips for the film's look (sent to the worker as style_ref_keys) */ ref_ids?: string[];
  /** whose look the person changed in the storyboard (studio-anime-looks.ts) */ looks_changed?: string[];
  /** a one-off film's look: the one its photo character was drawn in (studio-anime-photo.ts) */ look_id?: string;
  /** what the film was written with from the show's production room (studio-show-use.ts) */ room?: import("./studio-show-use.js").RoomRecord;
  /** how the reference was used: "follow" (its look, action and timing) or "look" (its look only; Dec 20 2026) */ ref_use?: "follow" | "look" | "inspire" };
export type EpisodeRow = { id: string; user_id: string; show_id: string; number: number; title: string; logline: string; mode: AnimeMode; minutes: number | null; tier: AnimeTier; outline: AnimeOutline; state: string; credits_quoted: number | null; credits_charged: number; project_id: string | null; created_at: string; updated_at: string;
  /** episode (16:9) or short (9:16) */ kind?: AnimeKind; /** its length in seconds */ seconds?: number | null; aspect?: "16:9" | "9:16"; language?: AnimeLanguage };
export const EPISODE_LIMITS = { per_hour: 10, /** (400 until Dec 31 2026: about one story in eight was cut there without a word) */ note_max: 2000, shot_min: 1, shot_motion_max: 15, shot_still_max: 8, scenes_max: 24, tolerance: 0.06, short_tolerance: 0.12, edit_max: 400 };

/** The film's length in seconds. */
const lengthOf = (kind: AnimeKind, minutes: number | null, seconds: number | null) => (kind === "short" ? Number(seconds) : Number(minutes) * 60);

export const EPISODE_WRITER = (genre: string, mode: AnimeMode, minutes: number, o: { kind?: AnimeKind; seconds?: number; language?: AnimeLanguage } = {}) => {
  const kind = o.kind ?? "episode", total = kind === "short" ? Number(o.seconds) : minutes * 60;
  return [
    kind === "short"
      ? `You are the director of an original anime series and you write one SHORT for TikTok, Reels and YouTube Shorts: ${total} seconds, upright 9:16, ONE scene in ONE place, as a timed shot table, before anything is drawn or filmed. Frame for a phone: characters large and centred, close-ups on faces.`
      : "You are the director of an original anime series and you write the next episode as a timed shot table, before anything is drawn or filmed. Every row is cheap to change now and expensive to fix later.",
    `The genre: ${genre}. It runs ${kind === "short" ? `${total} seconds` : `${minutes} minutes (${total} seconds)`}. Add up the shots exactly to that, within a few seconds.`,
    kind === "short" ? SHORT_PLOT(genre, total) : EPISODE_PLOT(total),
    PLAIN_STORY,
    `It is FULLY ANIMATED: every shot is \`motion\` (filmed: something always moves: people, hair, cloth, rain, light, the camera). Never a still or a held drawing. A shot is 1 to ${EPISODE_LIMITS.shot_motion_max} seconds. Fights cut fast (1 to 3 seconds a shot) with the camera always moving, close on faces, fists and feet; a hit is a hold then a snap (a beat of stillness in the pose, then explosive motion); mark \`impact\` on the frame of a hit: the engine draws its own black-and-white impact frame there. Calm scenes hold longer, but even a quiet moment moves.`,
    mode === "narrated"
      ? "It is NARRATED: a first-person narrator (the hero) carries the story in `narration` on most shots, about 2.6 words a second of the shot's length at most; characters speak a `line` only at the big moments."
      : "It is ACTED: the characters speak to each other in `line` (who says it, and the words: about 2.2 words a second of the shot's length at most); `narration` stays empty except for a line or two at the start.",
    "THE SAY-SEE CONTRACT (what is said must match what is seen; viewers notice every break): 1. every shot's `action` says who is in the picture and where they are; 2. one main action per shot; 3. a line or narration talks only about what is on screen or was already shown; 4. a warning or a scream only when the danger is on screen in that shot or the one before, and a later shot shows what happened; 5. each cut connects: the next shot continues the action or answers it (the blow lands, the face reacts); 6. a shot with a `line` is a medium shot or close-up of the SPEAKER'S FACE, mouth visible; never a line over a close-up of hands, feet, an object or someone else; a thought is narration, never a line; 7. objects stay where they were last seen and with whoever holds them; doors, signs and buildings stay where they are in a place; 8. nothing that matters happens off screen.",
    "`props`: zero to six objects the story keeps coming back to (a parcel, a lantern, a sword), each with a `look` precise enough that it is drawn the same in every shot: shape, colour, material, how many parts, and its SIZE MEASURED AGAINST A PERSON (e.g. \"a brown paper parcel the size of a shoebox, held in one arm, tied with red string, one brass bell on the string\"; \"a red canvas mailbag as tall as a person's waist\"). In the shots call a prop only by its name: never give it another size or call it huge, tiny, enormous or bulging; it is the same size in every shot. A prop meant to be huge is huge in its look from the start. Describe a prop as it is at rest, never lit, dark, open or broken in its look: a shot says its state when it matters.",
    // (live re-test 9, Dec 16 2026: "a rigid panel as tall as Tavi and as thick as his wrist" was painted as a box in 13 of 15
    // pictures, also with a prop sheet and when told what was wrong: the story's idea, broad face against narrow edge, was lost)
    "PROPS THE PICTURE ENGINE CAN HOLD: every prop is an everyday object in its everyday shape (a box-shaped parcel, a sack, a lantern, a rope, a ladder, a bucket). The story's idea must NEVER depend on a prop's unusual shape, thickness or exact size (a parcel that is a thin flat panel, a board turned edge-on), on telling two look-alike props apart (bags that differ only by their stripes), or on a prop that looks like something the place already has many of (one painted circle among painted circles): the engine draws the common shape and the idea is lost. Build the idea on what people DO, where they are and what they hold, which the engine draws well.",
    "VOICES ON THE ACTION: real anime characters are never silent in a fight. On hits, throws, falls, dodges, surprises and strain, give the shot an `effort`: { who (in the shot), kind (cry: a battle cry or a cry of pain; effort: a grunt; breath: a gasp or panting; reaction: a short scared, surprised or happy sound from someone watching), text (a short acting note and the sound, e.g. \"[one single battle cry, full power] Haaah!\") }, or null. In a fight about one voice event every one or two seconds.",
    `Each scene happens in ONE of the show's places (by its exact name) and has ${kind === "short" ? "3 to 12" : "3 to 20"} shots. Each shot: \`seconds\`, \`kind\`, \`camera\` (wide, mid or reverse: the place's three set cameras), \`cast\` (the exact names of EVERYONE VISIBLE in the frame, at most 3: also someone who only stands by, watches or is seen from behind; a wide shot of a place shows everyone who is there; leave out only who is truly out of frame), \`action\` (what we see, one or two sentences, concrete and drawable), \`narration\`, \`line\` ({ who, text${o.language === "ja" ? ", text_ja" : ""} } or null), \`impact\`, \`effort\`${o.language === "ja" ? ", `narration_ja`" : ""}.`,
    o.language === "ja" ? "The film is voiced in JAPANESE with English subtitles: write every line and narration in English (for the subtitles) AND in natural spoken anime Japanese in `text_ja` / `narration_ja`, the same meaning and about the same length, so it fits the same seconds. Empty narration stays empty in both." : "",
    kind === "short"
      ? "Also: `title`; `logline` (one sentence a stranger understands); `previously` (empty); `cliffhanger` (the PAYOFF the short ends on, shown on screen: never an open question); `hook` (what the first 2 seconds show). Use only the show's places and characters. A short STANDS ALONE: someone who has never seen the show understands all of it; it may use the season's world and people, never needs an earlier film, and never repeats one."
      : `Also: \`title\`; \`logline\` (one sentence); \`previously\` (one or two sentences recalling the last episode, empty for episode 1); \`cliffhanger\` (the last beat, after this episode's own story is resolved, that makes the next one a must-watch); \`hook\` (what the first 2 seconds show). Use only the show's places and characters. Continue the story so far and the season arc; never repeat an earlier episode.`,
    animeRating(),
  ].filter(Boolean).join("\n");
};
/** A short is a whole story in seconds, in the four beats of Japanese four-panel manga (yonkoma: 起承転結), with the
 *  genre's own way of playing them. */
const SHORT_PLOT = (genre: string, total: number) => {
  const g = genre.toLowerCase(), at = (f: number) => Math.round(total * f);
  const flavour = /isekai/.test(g) ? "isekai: the strange rule of this world, shown -> the hero uses it their own clever way -> it does something nobody expected -> a smug or comic payoff"
    : /slice/.test(g) ? "slice of life: a small wish -> a gentle attempt -> a small surprise -> a warm payoff (a smile, a shared moment)"
    : /romance|comedy/.test(g) ? "romantic comedy: a setup -> a misunderstanding that grows -> the reveal -> the flustered punchline and the other's straight-faced answer (the boke and tsukkomi)"
    : "battle: a clear threat or challenge -> the hero is pushed back -> the hero changes something (a new move, a trick, a resolve, a friend's help) -> the finishing move lands and we see the aftermath";
  return [
    `THE PLOT FIRST: before any shot, write \`plot\` as four beats, the classic Japanese four-part story of yonkoma manga (ki-sho-ten-ketsu): \`setup\` (ki, 0-${at(0.2)} s: who, where and what they want, in the first image; the first 2 seconds are the HOOK, the most striking image or line), \`development\` (sho, to about ${at(0.55)} s: they go for it and it builds), \`turn\` (ten, to about ${at(0.82)} s: one surprise that changes what it all means: a reveal, a reversal, a twist), \`payoff\` (ketsu, the last seconds: the outcome SHOWN on screen, then one reaction or punchline beat to end on). Each beat in one plain sentence. Then write the shots so they play exactly these four beats, in order.`,
    `In this genre the four beats usually go: ${flavour}.`,
    "A short is a COMPLETE story: a beginning, a turn and an ending you can feel. Never end on a question, a threat that is not settled or \"to be continued\".",
  ].join(" ");
};
/** An episode keeps a TV anime episode's shape: the cold open, the A part, the turn at the middle (where the eyecatch
 *  goes), the B part to the climax, its own story resolved, then the sting toward the next one. */
const EPISODE_PLOT = (total: number) => `THE PLOT FIRST: before any shot, write \`plot\` as four beats in one plain sentence each, shaped like a TV anime episode: \`setup\` (the avant-title cold open, a striking moment in the first ${Math.round(Math.min(30, total * 0.1))} seconds, then the A part: this episode's goal), \`development\` (the A part builds: the plan, the first try, the cost), \`turn\` (the middle of the episode, where an eyecatch would sit: the surprise that changes the plan), \`payoff\` (the B part: the climax, and THIS episode's own problem settled on screen). The \`cliffhanger\` comes after the payoff, as a last sting. Then write the shots so they play these beats in order.`;
/** The payoff is a picture, not a detail (live re-test 3, Dec 16 2026: "Half a Step" ended on Tavi standing on Iro's
 *  foot; the engine put his boot beside hers and the joke was lost, though the line was said). */
const PAYOFF_SHOT = "THE PAYOFF SHOT: the turn and the payoff each get their own shot that SHOWS them as one big image filling the frame, held 2 to 3 seconds, with no line over it: the thing that happened is the subject of the shot, framed so nobody can miss it (the whole body, both faces, or a close-up where the key object fills the frame). Then a separate face shot for the reaction or the punchline line. Never a payoff that depends on two small things touching (a boot on a boot, a finger on a button) or on where something sits by a few centimetres: choose a payoff that is big on screen (a pratfall, a splash, a face, a crowd, an object as large as a person).";
/** The story's facts, written down so the engine is told them and every frame is checked against them; and the room a
 *  space leaves (live re-test 7, Dec 17 2026, "One Instructor Over the Line": the story keeps Tavi inside the circle
 *  until his sidestep, but its shots moved him "a full stride", then "boots skid farther", then "another long step":
 *  about 2.3 m inside a circle 1.7 m from centre to line. The engine did what the words said and pushed him out.) */
const STORY_FACTS = [
  "STORY FACTS: every shot lists in `holds` up to 3 facts the story needs TRUE AND VISIBLE for that WHOLE shot, each one plain sentence a picture can be checked against: where someone is against a fixed thing (\"Tavi's boots are inside the white circle\"), who has what (\"Tavi is carrying both mailbags\"), what is lit, broken or open, who is down. A fact is the story's state, never a pose, a grip, which hand or arm, or where a limb is: those move inside a shot (re-test 8: \"grips the bag under his left arm\" failed every frame of a shot whose action lifts the bags to his shoulders). Repeat a fact in every shot where it still matters, close-ups included. The shot in which a fact changes leaves it out and shows the change in its action; the shots after it hold the new fact. A fact names fixed things by what they are, never by where the camera sees them (no far, near, left, right, behind, in front: \"Iro is beside the iron arch at the bridge's east end\", not \"the far arch\"; from her side it is the near one). A shot's action never contradicts its own holds, read word for word. An empty list when nothing is at stake.",
  "SPACE BUDGET: when the story keeps someone inside a space (a ring, a circle, a ledge, a roof, a narrow bridge) until a set moment, add up every step, stride, skid, slide and shove over all the shots before that moment: the total must fit inside the space with room to spare. Push without travel (leaning, bracing, knees bending, boots sliding a hand's width, the back foot reaching the line) until the shot where they are meant to leave it.",
].join(" ");
/** Continuity from shot to shot (live re-test 5, Dec 16 2026, "The Seventh Dodge": the lantern was "reflected in the
 *  rainwater on his cheeks" and the engine painted two red dots on his face; the lamp went dark in shot 9 and was
 *  drawn lit again after; the chase flipped direction across a reverse cut). */
const CONTINUITY = [
  "CONTINUITY: once something changes (a lamp goes dark, someone falls, lies down, gets wet, picks something up, a door opens, a coat tears), every later shot that shows it says so again in plain words (\"the dark handlamp\", \"still lying flat on the boards\"): the engine forgets anything a shot does not say.",
  "Start each shot where the last one left everyone: their position and pose follow from the shot before unless this shot shows them moving.",
  "SCREEN DIRECTION: keep the 180-degree line within a scene; say travel as screen-left or screen-right, and a character moving one way keeps moving that way across cuts unless a shot shows them turn. Use the `reverse` camera for the other side of a face-to-face moment or a reaction, never in the middle of a chase.",
  "Every `line` has `how`: a short acting note in English for how it is said, matching the face in the shot (\"panicked shout\", \"dry, deadpan\", \"breathless, laughing\"); a scream is played as a scream.",
  "Characters keep their whole outfit for the whole film (no coat taken off, no hat lost, no change of clothes): the engine redraws them from their sheet. A garment used as an object is a prop of its own instead.",
  "EARTH PHYSICS, always: anything unheld falls or rolls DOWN (downhill on slopes and stairs), never floats or rises by itself; water flows down, never up and never out of a wall; people land after a jump; a thrown or falling thing keeps its direction across a cut. The camera never travels at the speed of a falling or thrown object (it would hang in the air): it holds, or the object crosses the frame.",
  "STAGING: write each shot's FIRST instant first (\"Tavi, still sliding headfirst on the bag, ...\"), then what happens; the first frame is painted from it. After a close-up of hands, feet or an object, the next shot shows the people whole and where they are (uphill or downhill, in front or behind); a person entering is shown with the others so we see where they stand. Never start a shot with what happens at its end.",
  "Never put anything ON a face or body that is not part of the character: no reflections, glowing marks, symbols, writing or patterns on skin; light on a face is only the colour of the light.",
  STORY_FACTS,
].join(" ");
/** What every storyboard must be, so a stranger follows it on screen (live re-test Dec 16 2026: "Five Marks Left"
 *  hung on "marks", "Wickstep" and "the harbor route", never shown, and on lamp windows too small to film). */
const PLAIN_STORY = [
  "PLAIN STORY: someone who has never seen this show must understand every beat from the screen alone.",
  "No word the viewer has not been shown: a power, rule, object or place the plot depends on is SHOWN working the first time it matters (we see what it does), and called by a plain name; at most one invented term in a short, three in an episode, never two in one line.",
  "Every line is something a person would say out loud to the other person at that moment; together the lines tell the story even with the picture off.",
  "FILMABLE: the plot is carried by big, readable actions and faces, readable with the sound off. Never let the story hinge on a small detail (counting small lights, writing, tiny objects), on an object changing shape or transforming, or on something happening inside or behind something. One big action per shot, done by one or two people.",
  PAYOFF_SHOT,
  CONTINUITY,
].join(" ");
const S = { type: "string" } as const;
const plotSchema = { type: "object", additionalProperties: false, required: ["setup", "development", "turn", "payoff"], properties: { setup: S, development: S, turn: S, payoff: S } } as const;
const propsSchema = { type: "array", items: { type: "object", additionalProperties: false, required: ["name", "look"], properties: { name: S, look: S } } } as const;
const lineSchema = (ja: boolean) => ({ anyOf: [{ type: "null" }, { type: "object", additionalProperties: false, required: ja ? ["who", "text", "text_ja", "how"] : ["who", "text", "how"], properties: { who: S, text: S, how: S, ...(ja ? { text_ja: S } : {}) } }] });
const effortSchema = { anyOf: [{ type: "null" }, { type: "object", additionalProperties: false, required: ["who", "kind", "text"], properties: { who: S, kind: { type: "string", enum: [...EFFORT_KINDS] }, text: S } }] };
export const episodeSchema = (ja = false) => ({ type: "object", additionalProperties: false, required: ["title", "logline", "previously", "cliffhanger", "hook", "plot", "props", "scenes"], properties: {
  title: S, logline: S, previously: S, cliffhanger: S, hook: S, plot: plotSchema, props: propsSchema,
  scenes: { type: "array", items: { type: "object", additionalProperties: false, required: ["place", "summary", "shots"], properties: { place: S, summary: S,
    shots: { type: "array", items: { type: "object", additionalProperties: false, required: ["seconds", "kind", "camera", "cast", "action", "narration", "line", "impact", "effort", "holds", ...(ja ? ["narration_ja"] : [])], properties: {
      seconds: { type: "number" }, kind: { type: "string", enum: [...SHOT_KINDS] }, camera: { type: "string", enum: [...SHOT_CAMERAS] }, cast: { type: "array", items: S }, action: S, narration: S,
      ...(ja ? { narration_ja: S } : {}), line: lineSchema(ja), impact: { type: "boolean" }, effort: effortSchema, holds: { type: "array", items: S } } } } } } } } } as const);
export const EPISODE_SCHEMA = episodeSchema(false);

/** The director's answer, checked and cleaned against the show: places and people by their real ids, every shot within
 *  its limits, the total within a few seconds of the length asked. Throws with what went wrong. */
export function outlineFrom(out: any, show: Show, minutes: number, o: { kind?: AnimeKind; seconds?: number; language?: AnimeLanguage } = {}): AnimeOutline {
  const s = seriesOf(show); if (!s) throw new Error("the show has no series yet");
  const kind = o.kind ?? "episode", total = lengthOf(kind, minutes, o.seconds ?? null), ja = o.language === "ja";
  const placeId = (n: string) => s.places.find((p) => p.name.toLowerCase() === n.trim().toLowerCase())?.id ?? null;
  const memberId = (n: string) => show.cast.find((c) => c.name.toLowerCase() === n.trim().toLowerCase())?.id ?? null;
  const scenes: AnimeScene[] = [];
  for (const sc of (Array.isArray(out?.scenes) ? out.scenes : []).slice(0, kind === "short" ? 1 : EPISODE_LIMITS.scenes_max)) {
    const place_id = placeId(String(sc?.place ?? "")); if (!place_id) throw new Error(`unknown place "${String(sc?.place).slice(0, 40)}"`);
    const shots: AnimeShot[] = (Array.isArray(sc?.shots) ? sc.shots : []).map((x: any) => {
      // fully animated (owner, Dec 15): a shot the writer marks still is filmed anyway
      const kindOf = "motion" as const, max = EPISODE_LIMITS.shot_motion_max;
      const who = x?.line?.who ? memberId(String(x.line.who)) : null;
      const cast = (Array.isArray(x?.cast) ? x.cast : []).map((n: any) => memberId(String(n))).filter(Boolean).slice(0, 3) as string[];
      const eWho = x?.effort?.who ? memberId(String(x.effort.who)) : null;
      const effort = eWho && (EFFORT_KINDS as readonly string[]).includes(x?.effort?.kind) && words(x?.effort?.text, 160) ? { who: eWho, kind: x.effort.kind, text: words(x.effort.text, 160) } : null;
      return { id: randomUUID(), seconds: Math.round(Math.min(max, Math.max(EPISODE_LIMITS.shot_min, Number(x?.seconds) || 0)) * 10) / 10, kind: kindOf,
        camera: (SHOT_CAMERAS as readonly string[]).includes(x?.camera) ? x.camera : "mid", cast: who && !cast.includes(who) ? [...cast, who].slice(-3) : cast,
        action: actionWords(x?.action), narration: words(x?.narration, 300), ...(ja && words(x?.narration_ja, 300) ? { narration_ja: words(x.narration_ja, 300) } : {}),
        line: who && words(x?.line?.text, 200) ? { who, text: words(x.line.text, 200), ...(ja && words(x?.line?.text_ja, 200) ? { text_ja: words(x.line.text_ja, 200) } : {}), ...(words(x?.line?.how, 60) ? { how: words(x.line.how, 60).replace(/[[\]]/g, "") } : {}) } : null,
        impact: x?.impact === true, effort,
        holds: (Array.isArray(x?.holds) ? x.holds : []).map((h: any) => words(h, 160)).filter(Boolean).slice(0, 3) };
    }).filter((x: AnimeShot) => x.action);
    if (shots.length) scenes.push({ id: randomUUID(), place_id, summary: words(sc?.summary, 300), shots });
  }
  const all = scenes.flatMap((x) => x.shots), seconds = Math.round(all.reduce((a, x) => a + x.seconds, 0) * 10) / 10;
  if (!scenes.length) throw new Error("no scenes");
  const tol = kind === "short" ? EPISODE_LIMITS.short_tolerance : EPISODE_LIMITS.tolerance;
  if (Math.abs(seconds - total) > total * tol) throw new Error(`the shots add up to ${seconds} s, not ${total} s`);
  const text = [out?.title, out?.logline, ...all.map((x) => `${x.action} ${x.narration} ${x.line?.text ?? ""} ${x.effort?.text ?? ""}`)].join(" ");
  const refused = screenAnimeText(text); if (refused) throw new Error("the outline broke the rating");
  const props: AnimeProp[] = (Array.isArray(out?.props) ? out.props : []).map((x: any) => ({ name: words(x?.name, 60), look: words(x?.look, 300) })).filter((x: AnimeProp) => x.name && x.look && !screenAnimeText(`${x.name} ${x.look}`)).slice(0, 6);
  const plot: AnimePlot | undefined = out?.plot && typeof out.plot === "object" ? { setup: words(out.plot.setup, 300), development: words(out.plot.development, 300), turn: words(out.plot.turn, 300), payoff: words(out.plot.payoff, 300) } : undefined;
  return { title: words(out?.title, 120), logline: words(out?.logline, 600), previously: kind === "short" ? "" : words(out?.previously, 600), cliffhanger: words(out?.cliffhanger, 400), hook: words(out?.hook, 300), ...(plot && plot.setup && plot.payoff ? { plot } : {}), props, scenes, seconds,
    motion_seconds: Math.round(all.filter((x) => x.kind === "motion").reduce((a, x) => a + x.seconds, 0) * 10) / 10 };
}

const asked = new Map<string, number[]>();
export function forgetEpisodes() { asked.clear(); }
/** The price of a film. */
/** `fan`: the film has named characters (priced on their engines, ANIME_FAN_RATES). */
export function filmCredits(kind: AnimeKind, mode: AnimeMode, tier: AnimeTier, minutes: number | null, seconds: number | null, floor: number, fan = false) {
  const r = fan ? ANIME_FAN_RATES : ANIME_RATES;
  return kind === "short" ? animeShortCredits(mode, tier, Number(seconds), floor, r) : animeEpisodeCredits(mode, tier, Number(minutes), floor, r);
}
/** The cold read: a second model, not the director, reads ONLY what will be on screen (each shot's picture, who
 *  speaks and what, how long), as someone who has never seen the show, and says what they understood. A storyboard a
 *  stranger cannot follow is written again once with those notes (owner, Dec 16 2026: "make sure the stories make more
 *  sense ... or maybe what's happening visually isn't what is supposed to be"). Same idea as the hook check in the UGC
 *  lab: a cold read before anything is voiced or filmed. */
export const COLD_READER = (kind: AnimeKind) => [
  `You are a first-time viewer of a ${kind === "short" ? "short anime clip on your phone" : "TV anime episode"}. You have never seen this show and know nothing about its world. You get its storyboard: shot by shot, what you will SEE and what is SAID (as subtitles), and for how long. Nothing else exists for you.`,
  "Answer as that viewer, strictly and honestly. `who_and_want`: who it is about and what they want, as you understood it. `how_it_ends`: what happened in the end. `unexplained`: each word, power, rule or object THE PLOT DEPENDS ON that the screen never shows or explains (not background detail: wet hair, why a place looks as it does, who someone is beyond what they do). `confusing`: every moment where you would not know what is happening or why (start each with \"Shot N:\"). `unfilmable`: beats that hinge on a tiny detail, an object changing shape, or something hidden, that an animator could not make readable. " + (kind === "short" ? "`complete`: true only if it has a clear beginning, a turn and an ending you can feel, and does not end on an open question." : "`complete`: true only if this episode's own problem is settled on screen (a last sting toward the next episode is fine)."),
  "`continuity`: only real CONTRADICTIONS a viewer would notice: a shot that shows someone's position or pose, a prop's state (lit or dark, held or dropped, whole or broken) or the direction of travel differently from what an earlier shot established, with no shot showing the change; and anything put ON a face or body that is not part of the person (a reflection, a glow, a mark). Not a movement the cut leaves out, not a camera move, and never a thing you checked and found consistent. Start each with \"Shot N:\"; an empty list when there are none.",
  "`fact_breaks`: each shot (start with \"Shot N:\") whose action, as written, breaks a fact its own `stays true` list or an earlier shot's list still holds; and each place where the steps, strides, skids and shoves written over several shots add up to more room than the space someone must stay inside (a circle, a ring, a ledge): name the shots and the distance. Only real breaks an animator following the words would film: a fact left out of a later shot's list is NOT a break, and never list a thing you checked and found fine. An empty list when there are none.",
  "`on_face`: true if any shot puts something ON a face or body that is not part of the person (a reflection, a glow, a mark, writing, a pattern on skin).",
  "`payoff_shown`: true only if the ending (the payoff or punchline) is SHOWN by its own big, unmistakable shot that an animator could not get wrong; false if it depends on a small detail (two small things touching, a precise position) or is only said.",
  "`score`: 1-10, how well a stranger follows and enjoys it. 8 means a stranger follows every beat.",
].join("\n");
const S2 = { type: "string" } as const, L2 = { type: "array", items: { type: "string" } } as const;
export const COLD_READ_SCHEMA = { type: "object", additionalProperties: false, required: ["who_and_want", "how_it_ends", "unexplained", "confusing", "unfilmable", "continuity", "fact_breaks", "on_face", "complete", "payoff_shown", "score"],
  properties: { who_and_want: S2, how_it_ends: S2, unexplained: L2, confusing: L2, unfilmable: L2, continuity: L2, fact_breaks: L2, on_face: { type: "boolean" }, complete: { type: "boolean" }, payoff_shown: { type: "boolean" }, score: { type: "number" } } } as const;
/** The storyboard as the viewer gets it: the screen and the subtitles, nothing the director meant. */
export function screenOnly(o: AnimeOutline, show: Show): string {
  const who = (id: string) => show.cast.find((c) => c.id === id)?.name ?? "someone";
  let n = 0;
  return o.scenes.flatMap((sc) => sc.shots.map((x) => { n++; const said = x.line ? ` | ${who(x.line.who)} says: "${x.line.text}"` : x.narration ? ` | narrator: "${x.narration}"` : "";
    return `Shot ${n} (${x.seconds} s): ${x.action}${x.holds?.length ? ` [stays true: ${x.holds.join("; ")}]` : ""}${said}${x.effort ? ` | sound: ${x.effort.text}` : ""}`; })).join("\n");
}
/** (The continuity notes are not counted: the reader lists things it checked and found fine as often as real breaks,
 *  live calibration Dec 16 2026. They go to the director with any rewrite. Something put on a face fails the read:
 *  the engine paints it, as the red dots on Tavi's cheeks in "The Seventh Dodge".) */
/** Passes when a stranger follows it and it is a whole story: a score of 7 or more, complete. Calibrated on the live
 *  re-test (Dec 16 2026): the short that did not make sense read 4, not complete, 10 things unexplained; two shorts
 *  written with the plot first read 7 and 7.5, complete, though the reader still listed small things it wondered about. */
export const readPasses = (r: Omit<AnimeRead, "rewritten">) => r.score >= 7 && r.complete && r.payoff_shown !== false && !r.on_face && !r.fact_breaks?.length;
/** Which of two reads to keep: one that passes, then one with no broken story facts, then the higher score. Story facts
 *  were measured on re-test 7's own script (anime-rnd/facts, Dec 17 2026): the reader named the real break (2.3 m of
 *  pushing inside a 1.7 m circle) on 2 of 2 runs, and on a corrected copy listed nothing on 2 of 3 runs (one vague
 *  note), so a false alarm costs one rewrite at most. */
export const readRank = (r: Omit<AnimeRead, "rewritten">) => (readPasses(r) ? 1000 : 0) + (r.fact_breaks?.length ? 0 : 100) + r.score;
export async function coldRead(d: ShortsDeps, o: AnimeOutline, show: Show, kind: AnimeKind, u: string): Promise<Omit<AnimeRead, "rewritten"> | null> {
  try {
    const env = d.env ?? process.env;
    const out: any = await askModel(d, { model: env.STUDIO_ANIME_READER_MODEL || "claude-sonnet-5-5", max_tokens: 2500, system: COLD_READER(kind), output_config: { format: { type: "json_schema", schema: COLD_READ_SCHEMA } },
      messages: [{ role: "user", content: screenOnly(o, show) }] }, "anime_cold_read", u, { attempt_ms: 90_000 });
    const list = (x: any) => (Array.isArray(x) ? x : []).map((t: any) => words(t, 240)).filter(Boolean).slice(0, 8);
    return { score: Math.max(1, Math.min(10, Number(out?.score) || 1)), complete: !!out?.complete, on_face: out?.on_face === true, payoff_shown: out?.payoff_shown !== false, who_and_want: words(out?.who_and_want, 300), how_it_ends: words(out?.how_it_ends, 300),
      unexplained: list(out?.unexplained), confusing: list(out?.confusing), unfilmable: list(out?.unfilmable), continuity: list(out?.continuity).filter((x: string) => !NOT_A_BREAK.test(x)), fact_breaks: list(out?.fact_breaks).filter((x: string) => !NOT_A_BREAK.test(x)) };
  } catch (e: any) { (d.log ?? console.log)(`[anime] cold read skipped: ${String(e?.message ?? e).slice(0, 120)}`); return null; }
}
/** A reader's continuity note that says there is no break after all (it sometimes lists what it checked; Dec 16 2026). */
const NOT_A_BREAK = /\bno contradiction\b|\bno break\b|\bnot a break\b|\bare consistent\b|\bthe facts match\b|\bis consistent\b|\bthis is consistent\b|\bwhich matches\b|\bmatches shot \d+\s*$/i;
/** The notes the director gets when a stranger could not follow the first storyboard. */
export const readNotes = (r: Omit<AnimeRead, "rewritten">) => [
  `A first-time viewer read only the screen and the subtitles of your storyboard (score ${r.score}/10${r.complete ? "" : ", NOT a complete story"}${r.payoff_shown === false ? ", the ending NOT shown" : ""}).`,
  `They understood: ${r.who_and_want} It ended with: ${r.how_it_ends}`,
  r.unexplained.length ? `Never shown or explained: ${r.unexplained.join("; ")}.` : "",
  r.confusing.length ? `Confusing: ${r.confusing.join("; ")}.` : "",
  r.unfilmable.length ? `Cannot be filmed readably: ${r.unfilmable.join("; ")}.` : "",
  r.on_face ? "A shot puts something ON a face (a reflection, a glow, a mark): the engine paints it on the skin. Take it off; light on a face is only its colour." : "",
  r.continuity?.length ? `Continuity breaks: ${r.continuity.join("; ")}. Carry every changed state and position into the shots after it, keep the screen direction, and put nothing on faces.` : "",
  r.fact_breaks?.length ? `Story facts broken by the shots as written: ${r.fact_breaks.join("; ")}. Rewrite those actions so every fact holds until the shot meant to change it (push without travel; keep strides inside the space).` : "",
  r.payoff_shown === false ? "The ending is not SHOWN by its own big shot: give the payoff a shot of its own where it fills the frame (or choose a payoff that is big on screen), then the reaction line." : "",
  "Write it again so a stranger follows every beat: keep what worked, show what the plot depends on, cut what they could not follow, and keep the four plot beats.",
].filter(Boolean).join("\n");

/** The next film (an episode or a short), written by the director as one timed screenplay (SEKAI v3) and kept (state
 *  'outline'). Free; refused before any model call when the plan does not make it (Starter: shorts only), the length is
 *  not one of its shape's, or the show is not ready (no series or cast; a one-off film needs at least an idea or a
 *  script). `raw`: kind, aspect ("16:9"/"9:16", or shape "wide"/"tall") for a short, seconds or minutes, mode
 *  (acted, narrated, action), tier, language (en default, ja), note, script (the person's own, up to 4000 characters),
 *  cast_ids (which of the show's characters are in it), ref_ids (reference pictures or clips for its look), genre (a
 *  one-off film; a show's films take the show's). */
export async function writeEpisode(sb: SupabaseClient, d: ShortsDeps, u: string, show: Show, plan: PlanId | null, raw: EpisodeAsk, floor: number, now = Date.now(), /** the storyboard written again in its place (studio-anime-again.ts) */ over?: EpisodeRow): Promise<EpisodeRow> {
  // Dec 23 2026 (a customer's first film): writing takes a minute or two, the page forgot it was writing when they looked
  // at another tab, and the second press was written twice over, then refused by the database. The same request sent again
  // while it is being written gets the one being written; a different one is written beside it.
  const key = `${u} ${show.id} ${over?.id ?? ""}${JSON.stringify(raw)}`, going = beingWritten.get(key);
  if (going) { (d.log ?? console.log)(`[anime] the same film asked for again while it is written: joined ${JSON.stringify({ show: show.id })}`); return going; }
  // (when it began and ended, kept in the database: a script the server lost in a restart leaves a beginning without an
  //  end, which anime-watch.ts tells the owner about; nothing else would, as no job exists yet)
  const id = randomUUID(), mark = (phase: "start" | "end") => recordEvent({ kind: "vendor", name: SCRIPT_EVENT, user_id: u, props: { id, phase } });
  mark("start");
  const p = writeOne(sb, d, u, show, plan, raw, floor, now, over); beingWritten.set(key, p);
  try { return await p; } finally { beingWritten.delete(key); mark("end"); }
}
/** How long one try at a script may take. A five-minute film's took the second writer 400 and 413 s (Dec 28 2026). */
export const scriptWaitMs = (seconds: number) => (seconds > 180 ? 600_000 : seconds > 90 ? 420_000 : 240_000);
export const SCRIPT_EVENT = "anime_script", SCRIPT_LAST_START_MS = 10 * 60_000;
type EpisodeAsk = { kind?: unknown; mode?: unknown; minutes?: unknown; seconds?: unknown; tier?: unknown; language?: unknown; note?: unknown; aspect?: unknown; shape?: unknown; script?: unknown; cast_ids?: unknown; ref_ids?: unknown; ref_use?: unknown; genre?: unknown; /** Copy an animation (Dec 21 2026): the person's choices, and who plays each of the clip's characters (by the read's index) */ copy?: unknown; copy_roles?: unknown };
const beingWritten = new Map<string, Promise<EpisodeRow>>();
/** Kept under the show's next number, taken when it is saved: a film written meanwhile, or one thrown away (its row stays,
 *  with its number), has used the one that was free when the writing began. */
export async function keepEpisode(sb: SupabaseClient, row: Record<string, unknown> & { show_id: string; number: number }): Promise<EpisodeRow> {
  for (let n = 0; ; n++) {
    const last = await sb.from("studio_episodes").select("number").eq("show_id", row.show_id).order("number", { ascending: true });
    if (last.error) throw last.error;
    const number = Math.max(0, ...((last.data ?? []) as any[]).map((r) => Number(r.number) || 0)) + 1;
    const ins = await sb.from("studio_episodes").insert({ ...row, number }).select("*").maybeSingle();
    if (!ins.error && ins.data) return ins.data as EpisodeRow;
    // (two saved in the same instant: the next number)
    if ((ins.error as any)?.code !== "23505" || n >= 4) throw ins.error ?? new Error("episode not kept");
  }
}
/** The most characters one film of a show is written with (what a whole show was, until Dec 26 2026). */
export const FILM_CAST_MAX = 6;
/** A show of up to six: everyone, as before. A bigger one, with nobody named or tagged: the six its films have used
 *  most, then the first to join, so a film is never written around fifty people. */
export function mainCast<M extends { id: string }>(live: M[], past: any[]): M[] {
  if (live.length <= FILM_CAST_MAX) return live;
  const used = new Map<string, number>(); for (const e of past) for (const c of e?.outline?.screenplay?.cast ?? []) used.set(String(c?.id), (used.get(String(c?.id)) ?? 0) + 1);
  const top = new Set(live.map((m, i) => ({ id: m.id, n: used.get(m.id) ?? 0, i })).sort((a, b) => b.n - a.n || a.i - b.i).slice(0, FILM_CAST_MAX).map((x) => x.id));
  return live.filter((m) => top.has(m.id));
}
async function writeOne(sb: SupabaseClient, d: ShortsDeps, u: string, show: Show, plan: PlanId | null, raw: EpisodeAsk, floor: number, now: number, over?: EpisodeRow): Promise<EpisodeRow> {
  const kind: AnimeKind = raw.kind === "short" ? "short" : "episode";
  let mode = animeMode(raw.mode), language = animeLanguage(raw.language); const tier: AnimeTier = raw.tier === "best" ? "best" : "standard";
  const shape: AnimeShape = kind === "episode" ? "wide" : animeShape(raw.aspect, raw.shape);
  const minutes = kind === "episode" ? Number(raw.minutes) : null, seconds = kind === "short" ? Number(raw.seconds) : null;
  const wide = ANIME_FORMATS.wide, tall = ANIME_FORMATS.tall;
  if (kind === "episode" && !(wide.minutes as readonly number[]).includes(Number(minutes))) throw new ShortsError("episode_minutes", `An episode is ${wide.minutes.join(" or ")} minutes.`, 400);
  if (kind === "short") { const ok = (shape === "wide" ? wide.seconds : tall.seconds) as readonly number[], c = ANIME_CUSTOM[shape];
    // a preset, or a whole number of seconds of the person's own within the shape's range
    if (!ok.includes(Number(seconds)) && !(Number.isInteger(Number(seconds)) && Number(seconds) >= c.min && Number(seconds) <= c.max))
      throw new ShortsError("short_seconds", `A ${shape === "wide" ? "wide" : "tall"} film is ${c.min} to ${c.max} seconds.`, 400); }
  let total = kind === "short" ? Number(seconds) : Number(minutes) * 60;
  if (!plan) throw new ShortsError("episode_plan", "Making films needs a plan.", 403);
  if (kind === "episode") { const ok = animeEpisodeAllowed(plan, mode, Number(minutes)); if ("needs" in ok) throw new ShortsError("episode_plan", ok.why, 403); }
  // a length of one's own past 90 s is treated as an episode for the plan (Creator or Studio)
  if (kind === "short" && Number(seconds) > ANIME_CUSTOM.plan_over) { const ok = animeEpisodeAllowed(plan, mode, Math.ceil(Number(seconds) / 60)); if ("needs" in ok) throw new ShortsError("episode_plan", ok.why.replace("Starter makes shorts.", `Starter makes films up to ${ANIME_CUSTOM.plan_over} seconds.`), 403); }
  const oneoff = isOneoff(show), s = seriesOf(show);
  if (!oneoff && (!s || (s.places.length < 1 && s.from !== "files"))) throw new ShortsError("episode_series", "Write the series first.", 400);
  const live = show.cast.filter((c) => !(c as any).gone);
  const pick = Array.isArray(raw.cast_ids) ? new Set(raw.cast_ids.map(String)) : null;
  if (pick && [...pick].some((id) => !live.some((c) => c.id === id))) throw new ShortsError("cast_unknown", "A character you picked is not in this show any more.", 400);
  // (a show may hold 50, Dec 26 2026; one film is written with six at most, as ever)
  if (!oneoff && pick && pick.size > FILM_CAST_MAX) throw new ShortsError("film_cast_many", `Up to ${FILM_CAST_MAX} characters in one film. Take some out of this one; they stay in your show.`, 400);
  const made = !oneoff && !pick && live.length > FILM_CAST_MAX ? ((await sb.from("studio_episodes").select("outline").eq("show_id", show.id).eq("user_id", u).neq("state", "removed")).data ?? []) as any[] : [];
  const members = pick ? live.filter((c) => pick.has(c.id)) : oneoff ? live : mainCast(live, made);
  if (!oneoff && !members.length) throw new ShortsError("episode_cast", "Draw at least one character first.", 400);
  // Copy an animation: a new setting goes to the writer with the person's words (changes to the reference win over it)
  const copy = (await import("./studio-anime-copy.js")).copyChoiceOf(raw.copy);
  const setting = copy?.setting === "new" && copy.setting_text ? `THE SETTING (the person's own, instead of the clip's place and world): ${copy.setting_text}.` : "";
  // (never cut without a word: what does not fit is said, and nothing is written from half a story)
  if (words(raw.note, 100_000).length > EPISODE_LIMITS.note_max) throw new ShortsError("note_long", `An idea is up to ${EPISODE_LIMITS.note_max.toLocaleString("en-US")} characters. Put it in "My script" instead: there is room for ${SCREENPLAY_LIMITS.script_max.toLocaleString("en-US")}.`, 400);
  const note = [setting, words(raw.note, EPISODE_LIMITS.note_max)].filter(Boolean).join(" "), script = String(raw.script ?? "").replace(/\u0000/g, "").replace(/\r\n?/g, "\n").replace(/[ \t]+/g, " ").trim();
  if (script.length > SCREENPLAY_LIMITS.script_max) throw new ShortsError("script_long", `A script is up to ${SCREENPLAY_LIMITS.script_max.toLocaleString("en-US")} characters. Shorten it, or film it in two parts.`, 400);
  const refused = note || script ? screenAnimeText(`${note}\n${script}`, { written: true }) : null, gore = goreIn(`${note}\n${script}`); if (refused) throw new ShortsError("anime_refused", refused, 422);
  // a reference the film follows needs no words (owner, Dec 20 2026); "look" uses only its look, so it does
  // "inspire" (UTSUSHI, Dec 21 2026): the clip's idea and world, told its own way; it needs no words either
  const hasRef = Array.isArray(raw.ref_ids) && raw.ref_ids.length > 0, use = raw.ref_use === "look" ? "look" as const : raw.ref_use === "inspire" ? "inspire" as const : "follow" as const;
  const follow = hasRef && use !== "look";
  // Toonshift (Dec 23 2026): the clip's people as the cast; "after" starts where the real clip ended
  const toon = (raw as any).toon != null ? await (async () => { if (!oneoff) throw new ShortsError("toon_kind", "This is made as a one-off film.", 400); if (!pick || !members.length) throw new ShortsError("episode_cast", "Draw at least one person from the clip first.", 400);
    return (await import("./studio-toonshift.js")).toonFilmOf(sb, u, (raw as any).toon, `${note}\n${script}`, members); })() : null;
  // (the clip staged again: its own length, its own words in its own language)
  if (toon?.same) { total = toon.same.seconds; mode = toon.same.talks ? "acted" : "action"; language = "en"; }
  if (oneoff && !note && !script && !follow && !toon?.same) throw new ShortsError("oneoff_what", Array.isArray(raw.ref_ids) && raw.ref_ids.length ? "Say what happens, or let the film follow your clip." : "Say what you want to see, or paste your script.", 400);
  const recent = (asked.get(u) ?? []).filter((t) => now - t < 3600_000);
  if (recent.length >= EPISODE_LIMITS.per_hour) throw new ShortsError("episodes_many", "That is a lot of outlines for one hour. Try again a little later.", 429);
  // (the story itself, not only its words: Jan 1 2027, studio-anime-story-check.ts. Before the writer, so what cannot be
  //  made is said at once; a film that only follows a clip has no words yet and is read as a storyboard, before filming)
  const no = note || script ? await storyRefused(d, { words: [note, script].filter(Boolean).join("\n"), cast: members.map((c) => ({ name: c.name, look: c.describe })) }, u) : null; if (no) throw new ShortsError("anime_refused", no, 422);
  // (references are checked before anything is asked: each the person's own, ready, a picture or a clip)
  const refs = Array.isArray(raw.ref_ids) && raw.ref_ids.length ? await (await import("./studio-anime-order.js")).styleRefs(sb, u, raw.ref_ids) : { ids: [], keys: [] };
  asked.set(u, [...recent, now]);
  // the reference, watched once (kept on the upload): its look always; its action and timing when the film follows it
  const read = refs.ids.length ? await (await import("./studio-anime-reference.js")).readAnimeReference(sb, d, u, refs.ids[0]) : null;
  const past = ((await sb.from("studio_episodes").select("number,title,logline,outline,kind").eq("show_id", show.id).eq("user_id", u).neq("state", "removed").order("number", { ascending: true })).data ?? [] as any[]).filter((e: any) => e.id !== over?.id) as any[];
  const number = (past.at(-1)?.number ?? 0) + 1;
  // a film inspired by a clip takes the clip's kind of film, not the show's default genre (the one-off show is
  // "shonen_action": a gentle clip became a duel, Dec 21 2026)
  const clipLed = hasRef && use === "inspire" && !raw.genre;
  const g = clipLed ? null : (oneoff ? animeGenre(raw.genre) : null) ?? animeGenre(s?.genre) ?? (oneoff ? animeGenre("shonen_action") : null);
  // a one-off film with someone drawn from a photo is made in the look they were drawn in (Dec 23 2026); a reference the
  // person added says the look instead
  const photoLook = oneoff && pick && !read && !s?.style ? animeStyleOf(members.find((c) => c.photo?.look)?.photo?.look) ?? (toon ? animeStyleOf(toon.keep.look) : null) : null, showLook = s?.style ?? photoLook;
  const cast: ScreenplayCastIn[] = members.map((c) => ({ id: c.id, name: c.name, describe: c.describe, personality: c.personality ?? null, fan: (c as any).fan ?? null, canon: (c as any).canon ?? null, ...((c as any).copied && !(c as any).copied.fresh ? { copied: true } : {}), ...(((c as any).copied?.fresh || (c as any).as_drawn) && (c as any).fan ? { drawn_as: c.describe } : {}), ...((c as any).drawn === false && c.asset_id ? { own: true } : {}), ...(c.photo ? { person: true } : {}), ...(c.both && !(c as any).fan ? { both: true } : {}), ...(toon?.roles[c.id] ? { role: toon.roles[c.id] } : {}) }));
  // (written again: a look the person put right in the storyboard is that character's look, not the cast's older one)
  const changed = (over?.outline.looks_changed ?? []).filter((id) => cast.some((c) => c.id === id) && over!.outline.screenplay?.cast.some((c) => c.id === id));
  for (const c of cast) if (changed.includes(c.id)) { c.describe = over!.outline.screenplay!.cast.find((x) => x.id === c.id)!.look; delete c.both; }
  const seriesWords = (own: boolean) => oneoff ? null : [show.bible?.logline, show.bible?.world, !own && show.bible?.rules?.length ? `Rules: ${show.bible.rules.join("; ")}.` : ""].filter(Boolean).join(" ");
  const R = read ? await import("./studio-anime-reference.js") : null;
  // who plays whom in a copy (same or mixed characters): each of the clip's characters, by the copy read's order, played
  // by the person's pick (a copied character, one of theirs) or a new original
  let casting: string | undefined;
  // (New characters drawn first, Dec 21 2026: they play their roles the same way)
  if (copy && read && follow && (copy.characters === "same" || copy.characters === "mix" || (copy.characters === "new" && Array.isArray(raw.copy_roles) && (raw.copy_roles as any[]).some((r) => r?.member_id)))) { // follow or inspire
    const C = await import("./studio-anime-copy.js");
    const kept: any[] = ((await sb.from("studio_assets").select("probe").eq("id", refs.ids[0]).eq("user_id", u).maybeSingle()).data as any)?.probe?.animecopy?.characters ?? [];
    const map = Array.isArray(raw.copy_roles) ? raw.copy_roles as any[] : [];
    if (kept.length) casting = C.copyCasting(kept.map((k, i) => { const id = map.find((m) => Number(m?.index) === i)?.member_id, m = id ? members.find((x) => x.id === String(id)) : undefined;
      const mine = !!m && (m as any).copied?.asset_id === refs.ids[0] && Number((m as any).copied?.index) === i;
      return { role: String(k.role), name: m ? m.name : null, copied: mine && !(m as any).copied?.fresh, fresh: mine && !!(m as any).copied?.fresh, famous: mine && !!(m as any).copied?.fresh && !!(m as any).fan }; }));
  }
  // what past takes taught about the engine (the worker notes what each try drew and whether it was made)
  const lessons = await engineLessons(sb);
  const system = SCREENPLAY_WRITER({ lessons, gore, famous: cast.some((c) => c.fan), seconds: total, shape, mode, language, genre: clipLed ? "the reference clip's own kind of film (see THE REFERENCE CLIP)" : g?.name ?? "anime", recipe: g?.recipe, script: !!script, follow: !!read && follow && use === "follow" });
  // a copy talks as much as its clip (heard when the clip was read; owner, Dec 24 2026: "to MATCH it")
  const T = copy && read && follow && !script && mode !== "action" ? await import("./studio-anime-listen.js") : null;
  const talk = T && read ? T.talkWords(await T.hearClip(sb, d, u, refs.ids[0]), { mode, seconds: total, clip: read.seconds, story: copy?.story }) : "";
  // (written again: someone who left the show's cast since stays in the story, as an extra with the look they have in it)
  const A = over ? await import("./studio-anime-again.js") : null, left = A && over ? A.leftCast(over.outline.screenplay, cast.map((c) => c.id)) : null, had = over?.outline.screenplay?.cast.length ?? 0;
  const before = A && over ? A.againWords(over, { kind, seconds: total, shape, mode, language }, cast.map((c) => c.id)) : null;
  // the show's production room (advanced mode, Dec 29 2026; studio-show-use.ts): its rules, places and pages for this film.
  // Nothing in it (every show that never opened it): null, and the writer is asked exactly as before
  // (a film's own rules and files, kept under an id from before it was written: owner, Dec 30 2026)
  const scope: string | null = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(String((raw as any).scope ?? "")) ? String((raw as any).scope).toLowerCase() : over ? over.outline?.scope ?? over.id : null;
  const U = toon ? null : await import("./studio-show-use.js"), room = U ? await U.roomOrNot(sb, d, u, show, { ask: `${note}\n${script}`, seconds: total, cast: cast.map((c) => ({ id: c.id, name: c.name })), script: !!script, scope }) : null;
  const user = screenplayAsk({ cast, series: seriesWords(!!room?.own), ...(room?.block ? { room: room.block } : {}), ...(toon ? { start: toon.words } : {}), note, script, seconds: total, only: !!pick && members.length > 0, ...(read && R ? { reference: [R.animeReferenceWords(read, follow ? use : "look", cast.length, total, casting, copy ?? undefined), talk].filter(Boolean).join("\n") } : s?.style?.id === "own" && s.style.bible ? { look: s.style.bible } : {}), past: oneoff ? [] : past.map((e) => `${e.number}. ${e.title}: ${e.logline}`), ...(before ? { before } : {}) });
  const houseArt = read && R ? screenplayArt(R.animeReferenceStyle(read), "action", true) : screenplayArt(showLook?.bible);
  // (the show's own rules of look are in the film's look too, asked while the script is written; a clip they added for this film leads)
  const theirArt = !read && room?.looks ? U!.inTheirLook(d, houseArt, room.looks, u) : null;
  let got: ReturnType<typeof screenplayFrom> | null = null, why = "";
  // the writer of named-character storyboards (Gemini, then Astra; never Claude, which renamed famous characters):
  // written again once when it names someone or its beats do not cover the length, or when its craft slips (too
  // many places, someone who cannot fly in the sky, a famous character's colours lost: Dec 21 2026); a second one with only craft slips is used
  // (three drafts, Dec 24 2026: a second one that fell short used to end the person's film; from the second on, timing, a
  //  cast name or a missing title is put right here instead. No new draft is begun after SCRIPT_LAST_START_MS.)
  const began = Date.now();
  for (let n = 0; n < 3 && !got && (n < 2 || Date.now() - began < SCRIPT_LAST_START_MS); n++) {
    let writer = "";
    const out = await askDirector(d, { system, fan: true, by: (m) => { writer = m; }, schema: screenplaySchema(language === "ja"), max_tokens: Math.min(48000, 4000 + total * 110), gemini_room: screenplayRoom(total), attempt_ms: scriptWaitMs(total),
      user: n ? `${user}\n\nYour last screenplay was not usable: ${why}. Write it again, fixing exactly that.` : user }, "anime_screenplay", u);
    const art = (await theirArt) ?? houseArt, r = screenplayFrom(A && left ? A.asExtras(out, left) : out, { seconds: total, mode, language, cast, art, last: n > 0 });
    if (had && !r.screenplay.cast.length) r.faults.push("`cast` is empty: the people in the storyboard are missing from it");
    if (toon?.same) r.faults.push(...toon.same.check(r.screenplay.beats));
    // (the second writer, asked when the first one is lost, puts people of its own in a famous character's place)
    if (writer === ASTRA_MODEL) { const other = castSwapped(out, cast); if (other.length) { r.faults.unshift(...other); (d.log ?? console.log)(`[anime] screenplay with other people in it, not used ${JSON.stringify({ attempt: n + 1, who: other.length })}`); } }
    const slips = n === 0 ? [...r.faults, ...r.craft] : r.faults;
    if (slips.length) { why = slips.slice(0, 8).join("; ").slice(0, 900); (d.log ?? console.log)(`[anime] screenplay rewritten ${JSON.stringify({ attempt: n + 1, why: why.slice(0, 300) })}`); }
    else { got = r; if (r.craft.length) (d.log ?? console.log)(`[anime] screenplay kept with craft slips ${JSON.stringify(r.craft.slice(0, 6))}`); }
  }
  if (!got) throw Object.assign(new ShortsError("episode_failed", `The film did not come out right. Try again, or say a little more about what happens.`, 502, true), { why });
  // a copied character's look is the copy's, whatever the writer wrote (the costume words go into every part)
  // (and a famous one in the person's own picture: its look is the picture's, Dec 21 2026)
  for (const c of got.screenplay.cast) { const m = cast.find((x) => x.id === c.id && (x.copied || (x.own && x.fan))); if (m) c.look = m.describe; }
  // and its label: one naming colours the copy does not have is renamed to the copy's own role, in every beat
  { const C = await import("./studio-anime-copy.js");
    for (const c of got.screenplay.cast) { const m = members.find((x) => x.id === c.id && (x as any).copied?.role); if (!m) continue;
      const to = C.copyLabel(c.label, m.describe, String((m as any).copied.role)); if (to === c.label) continue;
      const swap = (t?: string) => (t ? t.split(c.label).join(to).split(c.label.replace(/^the /i, "The ")).join(to.replace(/^the /i, "The ")) : t);
      for (const b of got.screenplay.beats) { b.what = swap(b.what)!; b.camera = swap(b.camera)!; if (b.soft) b.soft = swap(b.soft); if (b.after) b.after = swap(b.after); }
      got.screenplay.premise = swap(got.screenplay.premise)!; c.label = to; } }
  const sp = got.screenplay;
  // the shots nobody could stage, written again before anyone sees them (Dec 27 2026); a person's own script and a redraw of
  // a clip (Toonshift) are left as they are
  if (!script && !toon) await (await import("./studio-anime-staging.js")).mendStaging(d, sp, u);
  // (a shot outside a building, among shots inside it, says so in its own words: Dec 28 2026)
  if (!script && !toon) { const said = sayOutside(sp); if (said.length) (d.log ?? console.log)(`[anime] shots said to be outside ${JSON.stringify(said)}`); }
  // its places are the show's own, and the shots are read once against its rules (a person's own script is only told about)
  if (U && room?.block) { U.settlePlaces(sp, room); const k = await U.keepRules(d, sp, room, { ask: `${note}\n${script}`, mend: !script, user: u }); if (k.mended) room.record.mended = k.mended; if (k.missed.length) room.record.missed = k.missed; if (k.asked) room.record.asked = k.asked; }
  // (an episode their own files tell of keeps the name it has there)
  const theirs = scope ? words(((show.bible as any)?.anime?.plan ?? []).find((p: any) => p?.id === scope)?.title, 120) : "";
  const outline: AnimeOutline = { title: theirs || got.title, logline: got.logline, previously: "", cliffhanger: "", hook: sp.beats[0]?.what ?? "", ...(got.plot ? { plot: got.plot } : {}), props: [], scenes: [], seconds: total, motion_seconds: total,
    screenplay: sp, ...(gore ? { toned: GORE_TONED } : {}), ...(words(raw.note, EPISODE_LIMITS.note_max) ? { asked: words(raw.note, EPISODE_LIMITS.note_max) } : {}), ...(script ? { script } : {}), ...(refs.ids.length ? { ref_ids: refs.ids, ref_use: follow ? use : "look" as const } : {}), ...(photoLook ? { look_id: photoLook.id } : {}), ...(copy ? { copy } : {}), ...(toon ? { toon: toon.keep } : {}), ...(room ? { room: room.record } : {}), ...(scope && scope !== over?.id ? { scope } : {}), ...(over ? { again_at: new Date().toISOString() } : {}), ...(changed.length ? { looks_changed: changed } : {}) };
  (d.log ?? console.log)(`[anime] screenplay ${JSON.stringify({ kind, shape, seconds: total, mode, language, beats: sp.beats.length, cast: sp.cast.length, script: !!script, oneoff, ...(read ? { reference: follow ? "follow" : "look", ref_shots: read.shots.length } : {}) })}`);
  const row = { user_id: u, show_id: show.id, number, title: outline.title, logline: outline.logline, mode, minutes, tier, outline, state: "outline", kind, seconds: total, aspect: shapeAspect(shape), language,
    credits_quoted: screenplayCredits(tier, total, floor, refs.ids.length > 0 || !!showLook) };
  if (U && room) void U.countUsed(sb, room).catch(() => undefined);
  if (!over) return keepEpisode(sb, row);
  // written again in its place: the same film, number and title; not when it was started or thrown away meanwhile
  const { filmJobs, readEpisode } = await import("./studio-anime-order.js"), { boardRev } = await import("./studio-anime-again.js"), { user_id: _u, show_id: _s, number: _n, state: _st, ...next } = row;
  const gone = () => new ShortsError("episode_made", "This film was started or thrown away while its script was being written, so it was left as it is.", 409);
  const rest = () => (d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(600);
  for (let n = 0; n < 3; n++) {
    let cur: EpisodeRow | null, busy: boolean;
    try {
      cur = await readEpisode(sb, u, show, over.id).catch((e) => { if (e instanceof ShortsError) return null; throw e; });
      busy = (await filmJobs(sb, u, show.id)).some((j) => j.options?.anime_episode?.episode_id === over.id && ["queued", "running", "done"].includes(j.status));
    } catch (e) { if (n >= 2) throw e; await rest(); continue; } // (a read that failed is no reason to lose the script)
    if (!cur || busy || !["outline", "failed"].includes(cur.state)) throw gone();
    // (a change saved meanwhile, in another tab, is not in the new script: it is never written over)
    if (n && boardRev(cur) === boardRev({ ...cur, ...next } as EpisodeRow)) return cur; // (saved the time before; only the answer was lost)
    if (boardRev(cur) !== boardRev(over)) throw new ShortsError("storyboard_changed", "This storyboard was changed while its new script was being written, so it was left as it is. Try again.", 409);
    const up = await sb.from("studio_episodes").update({ ...next, title: cur.title, outline: { ...outline, title: cur.title }, updated_at: new Date().toISOString() }).eq("id", over.id).eq("user_id", u).eq("updated_at", (cur as any).updated_at).in("state", ["outline", "failed"]).select("*").maybeSingle();
    if (up.error) { if (n >= 2) throw up.error; await rest(); continue; } if (up.data) return up.data as EpisodeRow;
  }
  throw new ShortsError("storyboard_changed", "This storyboard was changed while its new script was being written, so it was left as it is. Try again.", 409);
}

/** The show's cast, as a storyboard is checked against it. */
export const castOf = (show?: Pick<Show, "cast">): ScreenplayCastIn[] => (show?.cast ?? []).map((c) => ({ id: c.id, name: c.name, describe: c.describe, fan: (c as any).fan ?? null, canon: (c as any).canon ?? null,
  // (as the writer had them: someone called by their looks may be written by those looks)
  ...((c as any).copied && !(c as any).copied.fresh ? { copied: true } : {}), ...(c.photo ? { person: true } : {}) }));

/** The storyboard changed by the person, free, before the film is made: a shot's action, narration or line, or a shot
 *  taken out. `{ shots: [{ id, action?, narration?, line?: { text } | null }], remove?: [shot ids] }`. Every change is
 *  screened; what is said must stay short enough for its shot. */
export function editOutline(outline: AnimeOutline, raw: any, o: { mode?: AnimeMode; show?: Show } = {}): AnimeOutline {
  // a SEKAI v3 film: its beats (`beats: [{ i, what?, line? }]`, `remove_beats: [i]`; studio-anime-screenplay.ts)
  if (outline.screenplay) {
    if (raw?.shots != null || raw?.remove != null) throw new ShortsError("storyboard_beats", "This film is written in beats: change its beats.", 400);
    return { ...outline, screenplay: editScreenplay(outline.screenplay, raw, { mode: o.mode ?? "acted", cast: castOf(o.show) }) };
  }
  if (raw?.beats != null || raw?.remove_beats != null) throw new ShortsError("storyboard_shots", "This film is written in shots: change its shots.", 400);
  const edits = new Map<string, any>((Array.isArray(raw?.shots) ? raw.shots : []).slice(0, EPISODE_LIMITS.edit_max).map((x: any) => [String(x?.id ?? ""), x]));
  const out = new Set((Array.isArray(raw?.remove) ? raw.remove : []).map(String));
  const fits = (text: string, seconds: number) => text.split(/\s+/).filter(Boolean).length <= Math.max(3, Math.ceil(seconds * 2.8));
  const scenes = outline.scenes.map((sc) => ({ ...sc, shots: sc.shots.filter((x) => !out.has(x.id)).map((x) => {
    const e = edits.get(x.id); if (!e) return x;
    const next: AnimeShot = { ...x };
    if (e.action != null) { const a = actionWords(e.action); if (a.length < 4) throw new ShortsError("shot_empty", "Say what we see in the shot.", 400);
      // the person's words win: the director's facts for this shot may no longer be true, so they are not checked
      if (a !== next.action) next.holds = [];
      next.action = a; }
    if (e.narration != null) { next.narration = words(e.narration, 300); delete next.narration_ja; if (!fits(next.narration, x.seconds)) throw new ShortsError("shot_long", `That narration is too long for a ${x.seconds} s shot. Shorten it.`, 400); }
    if (e.line !== undefined) {
      if (e.line === null || !words(e.line?.text, 200)) next.line = null;
      else { if (!x.line) throw new ShortsError("shot_no_speaker", "Nobody speaks in this shot.", 400); next.line = { who: x.line.who, text: words(e.line.text, 200), ...(x.line.how ? { how: x.line.how } : {}) }; if (!fits(next.line.text, x.seconds)) throw new ShortsError("shot_long", `That line is too long for a ${x.seconds} s shot. Shorten it.`, 400); }
    }
    const refused = screenAnimeText(`${next.action} ${next.narration} ${next.line?.text ?? ""}`); if (refused) throw new ShortsError("anime_refused", refused, 422);
    return next;
  }) })).filter((sc) => sc.shots.length);
  if (!scenes.length) throw new ShortsError("storyboard_empty", "Keep at least one shot.", 400);
  const all = scenes.flatMap((x) => x.shots);
  return { ...outline, scenes, seconds: Math.round(all.reduce((a, x) => a + x.seconds, 0) * 10) / 10, motion_seconds: Math.round(all.reduce((a, x) => a + x.seconds, 0) * 10) / 10 };
}
