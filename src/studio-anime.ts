// Anime Studio (docs/anime/PLAN.md, approved by the owner Dec 15 2026: "Yes, approve plan").
// Its own studio, a sibling of Cartoon Channel Studio: shows, cast, voices and series memory are Cartoon's; what is
// Anime's own lives here.
//
// Phase A (server base), this file:
//   - the switches: STUDIO_ANIME_ENABLED (admins only) and STUDIO_ANIME_OPEN (everyone);
//   - the four launch genres (owner, Dec 14) with their writer recipes and voice wording;
//   - the anime rating (owner, Dec 14: "Fights + drawn blood"): fights, peril and drawn blood are allowed; gore
//     close-ups, sexual content, real people and anything that belongs to someone else are not;
//   - episode lengths, modes and tiers, and the plan rule (owner, Dec 15: "Starter: 3-min narrated only");
//   - the episode price from measured list prices (docs/anime/BAKEOFF.md section 3b), at the 50 % floor.
// Nothing here calls an engine or the database. NOT yet proven live (Dec 15 2026).
import { NOT_OURS } from "./studio-shorts.js";
import { creditsForCost } from "./studio-pricing.js";
import { fanAllowed } from "./studio-anime-scope.js";
import type { PlanId } from "./studio.js";

type Env = Record<string, string | undefined>;
const on = (v: unknown) => /^(1|true|yes|on|open)$/i.test(String(v ?? ""));
export const animeEnabled = (env: Env = process.env) => on(env.STUDIO_ANIME_ENABLED) && !!env.HIGGSFIELD_API_KEY && !!env.ANTHROPIC_API_KEY;
/** Open to everyone (making needs a plan: the usual subscribe prompt). Until then only Studio admins. */
export const animeOpen = (env: Env = process.env) => animeEnabled(env) && on(env.STUDIO_ANIME_OPEN);
/** A film made in the look of the person's own reference pictures or clip (SEKAI shot lists, Dec 18 2026): only the
 *  worker's shot-list engine (ANIME_SEQ on the worker) reads them, so the page offers it only when this says so. */
export const animeStyleRefs = (env: Env = process.env) => animeEnabled(env) && on(env.STUDIO_ANIME_STYLE_REFS);
export const STYLE_REFS_MAX = 4;

// ---------------------------------------------------------------------------------------------------
// Genres (owner, Dec 14 2026: shonen action, isekai, slice-of-life, romance-comedy)
// ---------------------------------------------------------------------------------------------------
export type AnimeGenreId = "shonen_action" | "isekai" | "slice_of_life" | "romance_comedy";
export type AnimeGenre = { id: AnimeGenreId; name: string; /** its name in Japanese, shown beside the English (owner, Dec 16: "give it a Japanese vibe") */ jp: string; /** one line for the page */ line: string;
  /** what the writer is told the show is */ recipe: string; /** how a character's voice is described to the voice designer */ voice: string;
  /** romance-comedy also takes the comedy rules (docs/anime/STATE.md section 3) */ comedy: boolean };
export const ANIME_GENRES: AnimeGenre[] = [
  { id: "shonen_action", name: "Shonen action", jp: "少年バトル", line: "A hero who will not quit, a rival, a power that grows, a fight that matters.",
    recipe: "Shonen action in hand-drawn TV anime: a determined hero with a clear goal, a rival or enemy who is stronger at first, a power or technique with a name and a cost, training and setbacks, and fights where the hero wins by growing, not by luck. Stare-downs, dashes, clashes, impact frames. Every episode ends on a hook: a new enemy, a secret, a promise.",
    voice: "an anime hero, rival or mentor voice: young, clear and determined, with real force when shouting a technique", comedy: false },
  { id: "isekai", name: "Isekai", jp: "異世界", line: "Someone ordinary wakes up in another world, with rules to learn and one strange advantage.",
    recipe: "Isekai in hand-drawn TV anime: an ordinary person arrives in another world with its own rules (magic, levels, guilds or kingdoms), one unusual advantage and one real weakness. Each episode reveals a rule of the world, tests the advantage and raises the stakes. The narrator is often the hero, speaking to us in the first person.",
    voice: "an anime isekai voice: an ordinary person speaking to us in the first person, curious and a little sarcastic, steady when it matters", comedy: false },
  { id: "slice_of_life", name: "Slice of life", jp: "日常", line: "Small days that matter: a shop, a school, a friendship, a change.",
    recipe: "Slice of life in hand-drawn TV anime: everyday places (a shop, a school, a station, a rooftop), small goals and quiet feelings, the seasons and food drawn with care. Conflict is gentle and personal; every episode changes one relationship a little and ends on a warm or bittersweet image.",
    voice: "a warm slice-of-life anime voice: natural, unhurried and kind", comedy: false },
  { id: "romance_comedy", name: "Romance comedy", jp: "ラブコメ", line: "Two people who should not get along, and everything that goes wrong on the way.",
    recipe: "Romance comedy in hand-drawn TV anime: two leads with opposite characters thrown together by a situation, misunderstandings, rivals in love and friends who meddle, quick reactions and comic chibi moments, and one honest beat each episode that moves them closer. Nothing sexual; affection is shown by blushes, near-misses and what is left unsaid.",
    voice: "a lively romance-comedy anime voice: quick, expressive and easily flustered", comedy: true },
];
export const animeGenre = (v: unknown): AnimeGenre | null => ANIME_GENRES.find((g) => g.id === String(v ?? "").trim().toLowerCase()) ?? null;

// ---------------------------------------------------------------------------------------------------
// The anime rating (owner, Dec 14 2026: "Fights + drawn blood"). Cartoon keeps its own kid-safe rules unchanged.
// ---------------------------------------------------------------------------------------------------
/** Anime titles, heroes, studios and creators fans will type, on top of Cartoon's list (which has Naruto, Goku, Dragon
 *  Ball, One Piece, Luffy, Ghibli, Totoro and Sailor Moon). Words that are also ordinary words are left out. */
export const NOT_OURS_ANIME = [
  "sasuke", "kakashi", "boruto", "vegeta", "gohan", "zoro", "sanji", "ichigo", "rukia",
  "attack on titan", "shingeki", "levi ackerman", "mikasa", "demon slayer", "kimetsu", "tanjiro", "nezuko", "zenitsu", "inosuke", "rengoku",
  "jujutsu kaisen", "gojo", "satoru gojo", "sukuna", "itadori", "megumi fushiguro", "chainsaw ?man", "denji", "makima", "my hero academia", "boku no hero", "deku", "all might", "bakugo", "todoroki", "hunter ?x ?hunter", "gon freecss", "killua",
  "fullmetal alchemist", "edward elric", "death note", "light yagami", "ryuk", "l lawliet", "one punch man", "mob psycho",
  "solo leveling", "sung jin-?woo", "jojo'?s bizarre", "jotaro", "dio brando", "fairy tail", "natsu dragneel", "black clover", "spy ?x ?family", "anya forger", "frieren", "re:? ?zero", "subaru natsuki", "sword art online", "kirito", "asuna", "konosuba", "kazuma satou",
  "tensura", "rimuru", "overlord ainz", "mushoku tensei", "rudeus", "evangelion", "shinji ikari", "rei ayanami", "asuka langley", "gundam",
  "cowboy bebop", "spike spiegel", "neon genesis", "haikyu", "hinata shoyo", "blue lock", "kaguya-?sama", "horimiya", "toradora",
  "kimi no na wa", "suzume", "spirited away", "chihiro", "howl'?s moving castle", "princess mononoke", "kiki'?s delivery",
  "dragon quest", "final fantasy", "zelda", "genshin", "honkai", "kirby", "digimon", "yu-?gi-?oh", "beyblade", "doraemon", "crayon shin-?chan",
  "detective conan", "astro boy", "hatsune miku", "vocaloid",
  "toei", "mappa", "ufotable", "kyoto animation", "kyoani", "madhouse", "wit studio", "trigger studio", "bones studio", "sunrise studio", "crunchyroll",
  "miyazaki", "hayao", "makoto shinkai", "toriyama", "oda eiichiro", "eiichiro oda", "kishimoto", "gege akutami", "kentaro miura", "guts and griffith",
  "isayama", "fujimoto tatsuki", "tatsuki fujimoto", "togashi", "urasawa", "satoshi kon", "hideaki anno", "takehiko inoue",
];
const OURS_RE = new RegExp(`(^|[^a-z0-9])(${[...NOT_OURS, ...NOT_OURS_ANIME].join("|")})(?![a-z0-9])`, "i");
/** Refused before anything is charged, whatever the genre: sexual content, gore close-ups, self-harm and real atrocity.
 *  Fights, swords, monsters, peril and drawn blood are allowed (that is the anime rating). */
const ANIME_HARM_RE = /(^|[^a-z])(sex|sexual|sexy|nude|naked|nsfw|hentai|ecchi|lewd|fan ?service|lingerie|underwear shot|torture porn|suicide|self[- ]harm|terrorist|school shooting|mass shooting|genocide)(?![a-z])/i;
/** Gore in someone's own words (owner, Dec 23 2026: "if they make their own script and they put something that's really
 *  gore, we have to bring it down ourselves and maybe even explain to them"): the film's writer shows the moment another
 *  way and the page says so. Where nothing is written after the check (a beat changed by hand), it is refused. */
const GORE_RE = /(^|[^a-z])(gore|gory|dismember\w*|decapitat\w*|behead\w*|disembowel\w*|entrails|guts (spill|fall|hang|pour)\w*|intestines|rip(s|ped|ping)? (his|her|their|its|the) (\w+ )?(head|heart|spine|arms?|legs?|jaw|eyes?) (off|out)|torn? (in half|limb from limb)|eyeballs?|brains? (splatter|spill)\w*)(?![a-z])/i;
export const goreIn = (text: string): boolean => GORE_RE.test(String(text ?? ""));
const MINOR_ROMANCE_RE = /(^|[^a-z])(loli|shota|child bride|underage)(?![a-z])/i;

/** The quick screen for Anime Studio, before any model or price: a refusal that says what to do instead, or null. */
export function screenAnimeText(text: string, o: { /** a writer turns it into a shot after this: gore is toned down there, not refused */ written?: boolean } = {}): string | null {
  const t = String(text ?? "");
  // (named characters are allowed when STUDIO_ANIME_FAN_CHARACTERS is on: the page shows a heads-up first, and an
  //  engine's refusal is met with an inspired version; studio-anime-fan.ts, owner Dec 19 2026)
  // (and, since Dec 21 2026, only for Studio admins: studio-anime-scope.ts)
  const own = fanAllowed() ? null : OURS_RE.exec(t);
  if (own) return `"${own[2]}" belongs to someone else, so it cannot be made here. Make your own hero instead: describe the look, the power and what they want.`;
  if (MINOR_ROMANCE_RE.test(t)) return "That cannot be made here.";
  if (ANIME_HARM_RE.test(t) || (!o.written && GORE_RE.test(t))) return "That cannot be made here. Anime Studio allows fights, monsters, peril and drawn blood, but no gore close-ups and nothing sexual. Try the moment before the blow, or the stare-down after it.";
  return null;
}
/** The rating as the writers get it: with named characters allowed, the person's own named characters may appear (the
 *  writers still never add someone else's character on their own). */
export const animeRating = (env: Record<string, string | undefined> = process.env) => !fanAllowed(env) ? ANIME_RATING
  : ANIME_RATING.replace("Never a real person, living or dead, and never a character, show, film, game, studio, brand or named artist's style that belongs to someone else: describe the look by genre instead.",
    "Never a real person, living or dead. Characters from existing works appear ONLY when the person named them: keep them as the person asked, by their real names; never add another existing character, show or brand of your own.");
/** What the model screen and the writer are told about the anime rating (replaces Cartoon's "safe for a small child"). */
export const ANIME_RATING = [
  "The anime rating: fights, sword and power battles, monsters, peril, injuries and drawn blood are allowed, as in TV anime for teenagers.",
  "Never: gore close-ups (severed limbs, open wounds in detail, organs), sexual content or sexualised framing of anyone, any character who is or looks under 18 in a romantic or sexual way, self-harm, cruelty to animals for its own sake, or real-world atrocity.",
  "Never a real person, living or dead, and never a character, show, film, game, studio, brand or named artist's style that belongs to someone else: describe the look by genre instead.",
  "Never write for one gender of viewer; the audience is everyone who loves anime.",
].join(" ");

// ---------------------------------------------------------------------------------------------------
// Episodes: lengths, modes, tiers and the plan rule
// ---------------------------------------------------------------------------------------------------
/** Episode lengths in minutes, 16:9 (owner, Dec 14), and short lengths in seconds, 9:16. These are the lengths films
 *  made before SEKAI v3 were written in (a 10-minute episode keeps its price); new films are written in ANIME_FORMATS. */
export const ANIME_EPISODE_MINUTES = [3, 5, 10] as const;
export const ANIME_SHORT_SECONDS = [15, 30, 60] as const;
/** SEKAI v3 lengths by shape (owner, Dec 20 2026; docs/anime/SEKAI_V3_PLAN.md): wide 16:9 is a short of 30/60/90 s or an
 *  episode of 3/5 minutes (10 minutes came off the main row); tall 9:16 is a short of 15/30/60 s. */
export const ANIME_FORMATS = { wide: { seconds: [30, 60, 90], minutes: [3, 5] }, tall: { seconds: [15, 30, 60] } } as const;
/** A length of the person's own (owner, Dec 21 2026: "offer defaults, and a custom length ... calculated properly based
 *  on the length, making sure we ALWAYS retain our margins"): whole seconds, tall 10 to 60, wide 10 to 300, priced by
 *  the same per-second formula as the presets (screenplayCredits: the 50 % floor at any length). Over 90 s, as with the
 *  episodes, it needs Creator or Studio. */
export const ANIME_CUSTOM = { tall: { min: 10, max: 60 }, wide: { min: 10, max: 300 }, plan_over: 90 } as const;
export type AnimeShape = "wide" | "tall";
export const shapeAspect = (s: AnimeShape): "16:9" | "9:16" => (s === "wide" ? "16:9" : "9:16");
/** The shape a request asks for (`aspect` "16:9"/"9:16" or `shape` "wide"/"tall"); tall when it says nothing (the page
 *  before v3 made only upright shorts). */
export const animeShape = (aspect: unknown, shape?: unknown): AnimeShape => (aspect === "16:9" || shape === "wide" ? "wide" : "tall");
/** acted: the characters speak; narrated: a narrator carries it; action: no words at all, sound design only (the
 *  Dare viral style, SEKAI v3). */
export type AnimeMode = "narrated" | "acted" | "action";
export const ANIME_MODES: AnimeMode[] = ["acted", "narrated", "action"];
export const animeMode = (v: unknown): AnimeMode => (v === "acted" ? "acted" : v === "action" ? "action" : "narrated");
/** standard = 480p drafts upscaled to 1080p size; best = Kling 4.5 finalize at 1080p (BAKEOFF.md 3b). */
export type AnimeTier = "standard" | "best";
/** Seconds of engine motion in each finished minute: all of it. Owner, Dec 15 2026: "it should be fully animated, no
 *  stillness ever" (after "Mostly animated" earlier the same day). Episodes have no still shots and no still-picture
 *  cut; impact frames come from the engine itself (it draws them, engine test Dec 15). */
export const ANIME_MOTION_PER_MIN: Record<AnimeMode, number> = { narrated: 60, acted: 60, action: 60 };

/** The owner's rule (Dec 15 2026, "Shorts only on Starter", once episodes became mostly animated and the cheapest one
 *  passed Starter's 1,000 credits): Starter makes shorts; every episode needs Creator or Studio. Shown to everyone with
 *  the plan it needs (memory inform-dont-block), never hidden. */
export function animeEpisodeAllowed(plan: PlanId | null | undefined, mode: AnimeMode, minutes: number): { ok: true } | { ok: false; needs: PlanId; why: string } {
  if (!plan) return { ok: false, needs: "starter", why: "Episodes need a plan." };
  if (plan !== "starter") return { ok: true };
  return { ok: false, needs: "creator", why: "Episodes come with Creator or Studio. Starter makes shorts." };
}

/** Our list prices per unit. Engine prices measured Dec 15 2026 (docs/anime/BAKEOFF.md 3b); the method and its checks
 *  measured Dec 16 2026 (docs/anime/RND_REFILM2.md: takes of 4-8 s from checked start pictures, a drift check on every
 *  take, voices per language, efforts). */
export const ANIME_RATES = {
  /** Kling 4.5 Preview 480p draft, per second (Higgsfield) */ draft: 0.049,
  /** Kling 4.5 Preview finalize-draft at 1080p, per second */ finalize: 0.197,
  /** ByteDance video upscaler, per second (fal) */ upscale: 0.0072,
  /** draft seconds made per second kept: one retake when the drift check fails (re-film 2: 1.16 without the test take) */ retake: 1.3,
  /** a film's pictures: Nano Banana Pro (fal, 2K) since Dec 19 2026 (the look's own frames; was Seedream 5.5 $0.03) */ picture: 0.15,
  /** seconds of film one start picture covers (a take is 4-8 s) */ take_seconds: 6,
  /** the vision check of a start picture (gemini-4-hydrogen, measured ~$0.01) */ picture_check: 0.012,
  /** the drift check of a take's frames, per second of film (measured ~$0.06 a call of 12 frames at 1 a second) */ drift_check: 0.006,
  /** voices per minute: narration, or the characters' lines, efforts and cries in their own voices, the engine's
   *  speech taken out (demucs) */ narration: 0.25, acted_voice: 0.6,
  /** the director (Astra) and the translation, per minute */ writing: 0.15,
  /** a first voice for each character in a new language, once per show, spread over the episode */ voice_design: 0.05,
  /** one score cue per film, ElevenLabs Music at $0.15 a minute (live test Dec 16 2026: the short had no music) */ music: 0.15,
};
/** A film with named characters (studio-anime-fan.ts; the kage-motion worker's anime-fan.ts, 0d11948): filmed on Kling
 *  like every SEKAI film (a refused take is sent again, refusals cost nothing), its key frames painted on Nano Banana Pro
 *  ($0.15 a picture; the owner's pick, Dec 19 2026). Everything else is priced as any film. */
export const ANIME_FAN_RATES = { ...ANIME_RATES };
/** The Seedream 5.5 opening the short formula's `opening` was measured with; a dearer painter scales it. */
export const OPENING_BASE_USD = 0.03;
/** Our cost of one finished minute. */
export function animeMinuteUsd(mode: AnimeMode, tier: AnimeTier, motion = ANIME_MOTION_PER_MIN[mode], rates: typeof ANIME_RATES = ANIME_RATES): number {
  const r = rates;
  const takes = motion / r.take_seconds;
  const base = r.draft * r.retake * motion + takes * r.retake * (r.picture + r.picture_check) + r.drift_check * motion * r.retake
    + (mode === "acted" ? r.acted_voice : mode === "narrated" ? r.narration : 0) + r.writing + r.voice_design + r.music;
  return base + (tier === "best" ? r.finalize : r.upscale) * motion;
}
/** The episode price in credits at the 50 % floor, quoted before anything is charged. */
export function animeEpisodeCredits(mode: AnimeMode, tier: AnimeTier, minutes: number, floor: number, rates: typeof ANIME_RATES = ANIME_RATES): number {
  return creditsForCost(animeMinuteUsd(mode, tier, undefined, rates) * minutes, floor, 0.5);
}
/** SEKAI's continuous camera runs (kage-motion worker/anime-oner.ts, switched on by the worker's ANIME_ONER): measured
 *  on the showcase "Paper Dragon" (Dec 17 2026, docs/anime/SEKAI_SHOWCASE_2026-12-17.md): a 26 s storyboard filmed as
 *  3 runs of 10-12 s drafts (33 s, 1.27 a storyboard second), TWO takes a run and never more (owner: "~490 cr, cap 2
 *  takes"), $3.94 in all at the standard tier. */
export const ANIME_ONER_RATES = {
  /** draft seconds per storyboard second (each run is drafted 1.5 s long; the last a second more) */ draft_per_second: 1.27,
  /** takes a run */ takes: 2,
  /** storyboard seconds a run covers (6-25 s; 8-9 s measured) */ run_seconds: 9,
  /** per take: the likeness check (metered ~$0.03) and Whisper ($0.01) */ take_checks: 0.045,
  /** per run: its opening picture */ opening: 0.03,
  /** per film: the director ($0.04), the prop pictures (~2 at $0.03), the music ($0.15 a minute, in animeOnerUsd) */ film: 0.1,
};
/** Our cost of a short made as continuous runs. */
export function animeOnerUsd(tier: AnimeTier, seconds: number, rates: typeof ANIME_RATES = ANIME_RATES): number {
  const r = ANIME_ONER_RATES, a = rates, drafted = seconds * r.draft_per_second, runs = Math.max(1, Math.ceil(seconds / r.run_seconds));
  // (the opening picture at its painter's price: Nano Banana Pro for named characters, Seedream 5.5 otherwise)
  return drafted * r.takes * a.draft + runs * (r.takes * r.take_checks + r.opening * (a.picture / OPENING_BASE_USD)) + r.film + (seconds / 60) * a.music + drafted * (tier === "best" ? a.finalize : a.upscale);
}
/** A short (9:16, 15/30/60 s): the same method for its seconds, plus its own writing and a minimum of one look and one
 *  voice design (a short is often a show's first film). Priced on whichever of the two methods costs us more (the
 *  take-by-take path, or the continuous runs when the worker's ANIME_ONER is on), so it clears the 50 % floor on both. */
export function animeShortCredits(mode: AnimeMode, tier: AnimeTier, seconds: number, floor: number, rates: typeof ANIME_RATES = ANIME_RATES): number {
  const takeByTake = animeMinuteUsd(mode, tier, undefined, rates) * (seconds / 60) + rates.picture * 2 + 0.05;
  return creditsForCost(Math.max(takeByTake, animeOnerUsd(tier, seconds, rates)), floor, 0.5);
}

/** SEKAI v3 screenplay films (docs/anime/SEKAI_V3_PLAN.md "Prices", proposed; the owner's yes is needed before they are
 *  charged): Kling 4.5 text-to-video drafts from the screenplay at $0.049 a second (refused pieces are sent again and
 *  cost nothing), then the 1080p step: the upscale at $0.01 a second (standard; Topaz Gaia 2, the animation upscaler, since the
 *  Dec 20 2026 bake-off, with ByteDance's $0.0072 as its fallback; owner: "Raise ~4%, keep 50%") or Kling's finalize at
 *  $0.197 a second (best); about $0.30 a film for the writer and its checks. No pictures, voices or music are made by us:
 *  the engine's own sound. Credits at the 50 % floor. */
// (writing $0.30 -> $0.45, owner Dec 21 2026 "that's fine", before opening to everyone: the seam checks and the cover
//  pick, about $0.05 a film, and the free planning (the writer's rewrite, a clip read) had put 60 s films at 50.0 %)
// (look: a film with a look, a show's preset or own look or a clip it follows, has its first frame painted in that look
//  on Nano Banana Pro, $0.15; owner, Dec 21 2026: "only films with a look". Clip one-offs had not counted it since Dec 20.)
export const SCREENPLAY_RATES = { draft: 0.049, upscale: 0.01, finalize: 0.197, writing: 0.45, look: 0.15 };
export function screenplayUsd(tier: AnimeTier, seconds: number, look = false): number {
  const r = SCREENPLAY_RATES;
  return Number(seconds) * (r.draft + (tier === "best" ? r.finalize : r.upscale)) + r.writing + (look ? r.look : 0);
}
export function screenplayCredits(tier: AnimeTier, seconds: number, floor: number, look = false): number {
  return creditsForCost(screenplayUsd(tier, seconds, look), floor, 0.5);
}

// ---------------------------------------------------------------------------------------------------
// Languages (owner, Dec 16 2026: "they both feel right, and we should offer both ... users will be able to choose
// between the two"). Japanese voices with subtitles is classic anime (docs/anime/RND_VOICES_TEST.md: the "accent" is
// the Japanese language); the English dub has its own voices and noises. Chosen per film.
// ---------------------------------------------------------------------------------------------------
export type AnimeLanguage = "ja" | "en";
/** SEKAI v3 (owner, Dec 20 2026): English by default, and each language named in English. */
export const ANIME_LANGUAGES: Array<{ id: AnimeLanguage; name: string; native: string; line: string }> = [
  { id: "en", name: "English", native: "English", line: "English voices, no subtitles." },
  { id: "ja", name: "Japanese", native: "日本語", line: "Japanese voices, English subtitles. Classic anime." },
];
/** The language a new film asks for: English unless it asks for Japanese. (A film row kept before v3 with no language
 *  was Japanese; those rows are read with their own rule in studio-anime-order.ts.) */
export const animeLanguage = (v: unknown): AnimeLanguage => (v === "ja" ? "ja" : "en");
/** The two shapes: episodes are wide for YouTube; shorts are upright for TikTok, Reels and YouTube Shorts. */
export type AnimeKind = "episode" | "short";
export const ANIME_SHAPE: Record<AnimeKind, "16:9" | "9:16"> = { episode: "16:9", short: "9:16" };
