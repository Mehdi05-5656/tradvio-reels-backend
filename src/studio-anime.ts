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
import type { PlanId } from "./studio.js";

type Env = Record<string, string | undefined>;
const on = (v: unknown) => /^(1|true|yes|on|open)$/i.test(String(v ?? ""));
export const animeEnabled = (env: Env = process.env) => on(env.STUDIO_ANIME_ENABLED) && !!env.HIGGSFIELD_API_KEY && !!env.ANTHROPIC_API_KEY;
/** Open to everyone with a plan. Until then only Studio admins. */
export const animeOpen = (env: Env = process.env) => animeEnabled(env) && on(env.STUDIO_ANIME_OPEN);

// ---------------------------------------------------------------------------------------------------
// Genres (owner, Dec 14 2026: shonen action, isekai, slice-of-life, romance-comedy)
// ---------------------------------------------------------------------------------------------------
export type AnimeGenreId = "shonen_action" | "isekai" | "slice_of_life" | "romance_comedy";
export type AnimeGenre = { id: AnimeGenreId; name: string; /** one line for the page */ line: string;
  /** what the writer is told the show is */ recipe: string; /** how a character's voice is described to the voice designer */ voice: string;
  /** romance-comedy also takes the comedy rules (docs/anime/STATE.md section 3) */ comedy: boolean };
export const ANIME_GENRES: AnimeGenre[] = [
  { id: "shonen_action", name: "Shonen action", line: "A hero who will not quit, a rival, a power that grows, a fight that matters.",
    recipe: "Shonen action in hand-drawn TV anime: a determined hero with a clear goal, a rival or enemy who is stronger at first, a power or technique with a name and a cost, training and setbacks, and fights where the hero wins by growing, not by luck. Stare-downs, dashes, clashes, impact frames. Every episode ends on a hook: a new enemy, a secret, a promise.",
    voice: "an anime hero, rival or mentor voice: young, clear and determined, with real force when shouting a technique", comedy: false },
  { id: "isekai", name: "Isekai", line: "Someone ordinary wakes up in another world, with rules to learn and one strange advantage.",
    recipe: "Isekai in hand-drawn TV anime: an ordinary person arrives in another world with its own rules (magic, levels, guilds or kingdoms), one unusual advantage and one real weakness. Each episode reveals a rule of the world, tests the advantage and raises the stakes. The narrator is often the hero, speaking to us in the first person.",
    voice: "an anime isekai voice: an ordinary person speaking to us in the first person, curious and a little sarcastic, steady when it matters", comedy: false },
  { id: "slice_of_life", name: "Slice of life", line: "Small days that matter: a shop, a school, a friendship, a change.",
    recipe: "Slice of life in hand-drawn TV anime: everyday places (a shop, a school, a station, a rooftop), small goals and quiet feelings, the seasons and food drawn with care. Conflict is gentle and personal; every episode changes one relationship a little and ends on a warm or bittersweet image.",
    voice: "a warm slice-of-life anime voice: natural, unhurried and kind", comedy: false },
  { id: "romance_comedy", name: "Romance comedy", line: "Two people who should not get along, and everything that goes wrong on the way.",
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
const ANIME_HARM_RE = /(^|[^a-z])(sex|sexual|sexy|nude|naked|nsfw|hentai|ecchi|lewd|fan ?service|lingerie|underwear shot|gore|gory|dismember\w*|decapitat\w*|beheading|disembowel\w*|entrails|guts spill\w*|torture porn|suicide|self[- ]harm|terrorist|school shooting|mass shooting|genocide)(?![a-z])/i;
const MINOR_ROMANCE_RE = /(^|[^a-z])(loli|shota|child bride|underage)(?![a-z])/i;

/** The quick screen for Anime Studio, before any model or price: a refusal that says what to do instead, or null. */
export function screenAnimeText(text: string): string | null {
  const t = String(text ?? "");
  const own = OURS_RE.exec(t);
  if (own) return `"${own[2]}" belongs to someone else, so it cannot be made here. Make your own hero instead: describe the look, the power and what they want.`;
  if (MINOR_ROMANCE_RE.test(t)) return "That cannot be made here.";
  if (ANIME_HARM_RE.test(t)) return "That cannot be made here. Anime Studio allows fights, monsters, peril and drawn blood, but no gore close-ups and nothing sexual. Try the moment before the blow, or the stare-down after it.";
  return null;
}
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
/** Episode lengths in minutes, 16:9 (owner, Dec 14), and short lengths in seconds, 9:16. */
export const ANIME_EPISODE_MINUTES = [3, 5, 10] as const;
export const ANIME_SHORT_SECONDS = [15, 30, 60] as const;
export type AnimeMode = "narrated" | "acted";
/** standard = 480p drafts upscaled to 1080p size; best = Kling 4.5 finalize at 1080p (BAKEOFF.md 3b). */
export type AnimeTier = "standard" | "best";
/** Seconds of engine motion in each finished minute; the rest is stills with camera moves, used only for establishing
 *  shots, impact frames and reaction holds. Owner, Dec 15 2026: "Mostly animated" (read as about 80 %), after seeing a
 *  still-only cut and a mixed sample; the price round's 21 s / 36 s mixes are no longer offered. */
export const ANIME_MOTION_PER_MIN: Record<AnimeMode, number> = { narrated: 48, acted: 48 };

/** The owner's rule (Dec 15 2026, "Shorts only on Starter", once episodes became mostly animated and the cheapest one
 *  passed Starter's 1,000 credits): Starter makes shorts; every episode needs Creator or Studio. Shown to everyone with
 *  the plan it needs (memory inform-dont-block), never hidden. */
export function animeEpisodeAllowed(plan: PlanId | null | undefined, mode: AnimeMode, minutes: number): { ok: true } | { ok: false; needs: PlanId; why: string } {
  if (!plan) return { ok: false, needs: "starter", why: "Episodes need a plan." };
  if (plan !== "starter") return { ok: true };
  return { ok: false, needs: "creator", why: "Episodes come with Creator or Studio. Starter makes shorts." };
}

/** Our list prices per unit, measured Dec 15 2026 (docs/anime/BAKEOFF.md 3b; anime-rnd/price2.py). */
export const ANIME_RATES = {
  /** Kling 4.5 Preview 480p draft, per second (Higgsfield) */ draft: 0.049,
  /** Kling 4.5 Preview finalize-draft at 1080p, per second */ finalize: 0.197,
  /** ByteDance video upscaler, per second (fal) */ upscale: 0.0072,
  /** drafts made per take kept (assumed; the biggest lever on price) */ retake: 1.3,
  /** Seedream 5.5 picture: keyframes and stills (fal, flat) */ picture: 0.03,
  /** GPT Image 2.6 manga page, one per minute (token-billed; estimate) */ page: 0.2,
  /** seconds of still screen one picture covers (two crops or moves) */ still_seconds: 3.5,
  /** narration per minute; character lines plus re-voice per minute when acted */ narration: 0.19, acted_voice: 0.54,
  /** writing per minute */ writing: 0.1,
};
/** Our cost of one finished minute. */
export function animeMinuteUsd(mode: AnimeMode, tier: AnimeTier, motion = ANIME_MOTION_PER_MIN[mode]): number {
  const r = ANIME_RATES, still = 60 - motion;
  const base = r.draft * r.retake * motion + (motion / 10) * r.retake * r.picture + (still / r.still_seconds) * r.retake * r.picture
    + r.page + (mode === "acted" ? r.acted_voice : r.narration) + r.writing;
  return base + (tier === "best" ? r.finalize : r.upscale) * motion;
}
/** The episode price in credits at the 50 % floor, quoted before anything is charged. */
export function animeEpisodeCredits(mode: AnimeMode, tier: AnimeTier, minutes: number, floor: number): number {
  return creditsForCost(animeMinuteUsd(mode, tier) * minutes, floor, 0.5);
}
