// Shorts Studio, the pure parts and the model calls (docs/shorts-studio/PLAN.md, BAKEOFF.md, RULES.md; Dec 9 2026).
//
// One line and a format become one vertical clip with sound. The person never sees a prompt box: the format's recipe
// and a writer (Claude) turn the idea into shots, and we build the video prompt from them. What the engine test proved
// and this file encodes:
//   - Wan 3.0 is the engine ($0.05 a second, never refused, held the shots in order, sang the words); with the saved
//     character picture as a reference it held two characters through every shot of two different stories.
//   - Veo 3.1 Lite is the fast option (about a minute), 8 s at most, and it lost a saved character after a cut: it is
//     never used with a saved character, and only where it was good.
//   - A character's name in the prompt was drawn onto the character: the prompt describes, it never names.
//   - "Nobody speaks" is not always obeyed: the result is listened to in formats that should have no speech.
// The idea is screened before a price is shown (owner's rule: a run that will predictably fail is refused, not charged).
import { createHash } from "node:crypto";
import { claudeBody } from "./claude-body.js";
import { DramaError } from "./studio-drama.js";
import { creditsForCost, logClaudeCost } from "./studio-pricing.js";
import { FREE_FORMAT, LABEL_NOTE, SHORTS_FORMATS, formatOf, shotRange, type ShortsFormat, type ShortsFormatId } from "./shorts-formats.js";

type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;
export type ShortsDeps = { env?: Env; fetch?: Fetch; log?: (l: string) => void; sleep?: (ms: number) => Promise<void> };

/** A refusal with words for the person. It is a DramaError so the Studio's routes already answer it with its own
 *  status and words (studio.ts `fail`), without one more class on that shared line. */
export class ShortsError extends DramaError {}

// ---------------------------------------------------------------------------------------------------
// Engines and the price
// ---------------------------------------------------------------------------------------------------
export type ShortsSpeed = "standard" | "fast";
export const ENGINES = {
  standard: { name: "Wan 3.0", host: "hf" as const, text: "alibaba/wan-3.0/text-to-video", reference: "alibaba/wan-3.0/reference-to-video", /** first (and last) frame given */ frames: "alibaba/wan-3.0/image-to-video", usd_per_second: 0.05, max_seconds: 30, minutes: [3, 6] as [number, number] },
  fast: { name: "Veo 3.1 Lite", host: "fal" as const, text: "fal-ai/veo3.1/lite", reference: null, usd_per_second: 0.05, max_seconds: 8, minutes: [1, 2] as [number, number] },
};
export const CHARACTER_ENDPOINT = "bytedance/seedream/v5.5/text-to-image";
/** The screen, the writer and the check, per run. An estimate until the first live runs are in the ledger (BAKEOFF §5). */
export const TEXT_USD = 0.03;
export const CHARACTER_USD = 0.03;
/** A show's story scene: the writer, the cold reader and, about five times in six, a second writing and reading
 *  (clarity side-by-side round 2, Dec 11 2026: $0.085 a scene measured, plus the screen and the look at the take). The
 *  owner set its price at the margin floor: "Yes, 109 and deploy" (15 s 109 credits, 30 s 202). With the full pipeline
 *  (Dec 12 2026) a 30 s scene's writing measured $0.196 (STORY_PIPELINE_SIDE_BY_SIDE.md), 47.8 % margin at 202 credits;
 *  the owner raised it: "Yes, 213" ($0.21 of text). The first two 15 s scenes filmed on live with the full pipeline
 *  measured $0.136 and $0.146 of text with the look at the take (jobs 072fb353, 335896f2): 49.4 % and 48.9 % at 109
 *  credits. Owner, Dec 12 2026: "Yes, 112" ($0.15 of text for a 15 s story scene). */
export const STORY_TEXT_USD = 0.15;
export const STORY_TEXT_USD_LONG = 0.21;
const storyText = (seconds: number) => (seconds >= 30 ? STORY_TEXT_USD_LONG : STORY_TEXT_USD);
const r2 = (n: number) => Math.round(n * 100) / 100;

/** What a Short costs us: the clip at the engine's list rate, the text models, and a new character picture if one is drawn. */
export function shortsUsd(seconds: number, o: { speed?: ShortsSpeed; newCharacter?: boolean; /** a show's story scene */ story?: boolean } = {}): number {
  return r2(seconds * ENGINES[o.speed ?? "standard"].usd_per_second + (o.story ? storyText(seconds) : TEXT_USD) + (o.newCharacter ? CHARACTER_USD : 0));
}
/** Its price: the cost at the margin floor. `floor` is what one credit earns on the cheapest plan. */
export const shortsCredits = (seconds: number, floor: number, o: { speed?: ShortsSpeed; newCharacter?: boolean; story?: boolean } = {}) => creditsForCost(shortsUsd(seconds, o), floor);

// ---------------------------------------------------------------------------------------------------
// The person's input
// ---------------------------------------------------------------------------------------------------
export const SHORTS_LIMITS = { idea_min: 8, idea_max: 400, character_min: 12, character_max: 500 };
/** A saved character is described by the person and drawn once by us; "Next episode" reuses that picture. A person's
 *  own uploaded picture is not taken yet (a photo of a real person or child must not become a character without its own
 *  check): `asset_id` stays in the shape for that later step and is always null today. */
export type ShortsCharacter = { /** what they look like, in the person's words */ describe: string; asset_id: string | null };
/** One of the person's own pictures, from their library, given to the engine as a reference (owner, Dec 10 2026: "allow
 *  them to upload their own media/character"). `shows` is what the picture shows, in a few words: written by the look
 *  at the picture before the price (studio-shorts-own.ts), so the writer and the engine can say which thing is which. */
export type ShortsReference = { asset_id: string; shows: string };
/** How many of the person's own pictures one Short takes, and what kind. The engine's reference mode takes ten
 *  pictures, five clips and five sounds; pictures only for now: a clip or a sound as a reference has not been run or
 *  priced (the engine may bill the clip's seconds too), and the library holds no sound files. */
export const OWN_LIMITS = { max: 6, kinds: ["image"] as const, max_bytes: 25 * 1024 * 1024 };
export type ShortsInput = { /** a show's scene: its cast and where it belongs */ cast?: ShortsCast[]; show?: ShortsShow; /** absent: upright */ aspect?: ShortsAspect; format: ShortsFormatId; idea: string; seconds: number; speed: ShortsSpeed; character: ShortsCharacter | null; /** the person's own pictures; absent on Shorts made before Dec 10 2026 */ references?: ShortsReference[];
  /** a show's scene that talks (absent: nobody speaks, as before) */ talk?: "own" | "write"; /** the person's own lines, with talk "own" */ lines?: ShortsLine[];
  /** a show's scene: the show bible, with only this scene's characters (absent on scenes asked for before Dec 11 2026) */ bible?: ShowBible };
/** The show bible (docs/shorts-studio/STORY_PIPELINE_PLAN.md, step 0; owner, Dec 11 2026: "make sure our cartoon channel
 *  studio thing has the full pipeline of what makes for solid story telling"). What a writers' room writes once and every
 *  episode keeps to: the world and its rules, the tone, and per character a want, a flaw, a fear, how it sees the world,
 *  how it talks and what it never does. Written for the person from what they already gave; they may change any of it. */
export type BibleCharacter = { /** the cast member's id */ id: string; want: string; flaw: string; fear: string; /** how it sees the world (its comic filter) */ filter: string;
  /** how it talks: three short rules */ voice: string[]; /** two lines it might say */ samples: string[]; /** poses and faces it is known for */ poses: string[]; /** what it never does */ never: string[] };
export type ShowBible = { logline: string; world: string; /** how the world works (what can and cannot happen) */ rules: string[]; tone: string; relationships: string; places: string[];
  /** gags that come back, and how often */ running_gags: Array<{ gag: string; every: string }>; /** never in this show */ banned: string[]; characters: BibleCharacter[]; written_at?: string; edited_at?: string };
export const referencesOf = (i: Pick<ShortsInput, "references">): ShortsReference[] => i.references ?? [];
/** A line a show's character says (Cartoon Channel Studio, Dec 11 2026): `who` is the cast member's id. */
export type ShortsLine = { who: string; text: string };
/** About 2.2 spoken words a second fit a scene with room for the action (Cliffhanger: 22 words in 10 s). */
export const LINE_LIMITS = { words_per_second: 2.2, line_max: 160, lines_max: 10 };
export const wordBudget = (seconds: number) => Math.floor(seconds * LINE_LIMITS.words_per_second);
/** A show's scene with lines: `own` the person's lines, said as written; `write` the writer writes them. */
export const talking = (i: Pick<ShortsInput, "talk" | "cast">) => !!i.talk && (i.cast?.length ?? 0) > 0;
const countWords = (t: string) => t.split(/\s+/).filter((w) => /[a-z0-9]/i.test(w)).length;
/** A scene of a Cartoon Channel Studio show (studio-cartoon.ts): the cast members in it, in the order their pictures are
 *  given to the engine (they are also this input's `references`), and the show and episode it belongs to. */
export type ShortsCast = { id: string; name: string; describe: string; asset_id: string; /** its voice's reference audio (storage key), when it has one */ voice?: string;
  /** how it acts: one trait, its running gag, maybe a catchphrase (owner, Dec 11 2026; absent on scenes asked for before) */ personality?: string };
export type ShortsShow = { id: string; name: string; episode: string; scene: number; /** where the scene stands in its episode: scenes are read in this order (absent on the first scenes made: their number) */ at?: number };
/** The picture's shape. Upright is the default and what AI Shorts makes; a show's episode may be wide (owner, Dec 10
 *  2026: "two options, the 9:16 ... or horizontal ... to make a full episode ... for long form content"). */
export type ShortsAspect = "9:16" | "16:9";
export const aspectOf = (i: Pick<ShortsInput, "aspect">): ShortsAspect => (i.aspect === "16:9" ? "16:9" : "9:16");
export const castOf = (i: Pick<ShortsInput, "cast">): ShortsCast[] => i.cast ?? [];
/** Whether a format takes the person's own pictures: every one but the two whose camera must not move. */
export const takesPictures = (f: ShortsFormat) => !f.overlay;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const words = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/** The request, cleaned. Every refusal says what to do instead. `inherited` is the character of the Short this one
 *  continues ("Next episode"): it is kept as it is, so a series cannot drift by re-describing. */
export function checkInput(raw: any, inherited: ShortsCharacter | null = null, o: { /** the lengths offered where the request comes from (a show's scene has its own) */ lengths?: number[] } = {}): ShortsInput {
  // no format is a Short in the person's own style; a format that does not exist is still a mistake
  const f = formatOf(raw?.format);
  if (!f) throw new ShortsError("shorts_format_unknown", "Pick one of the formats, or none", 400);
  const idea = words(raw?.idea, SHORTS_LIMITS.idea_max);
  if (idea.length < SHORTS_LIMITS.idea_min) throw new ShortsError("shorts_idea_short", "Say what happens, in a line (or tap Give me an idea)", 400);
  const n = Number(raw?.seconds);
  const lengths = o.lengths?.length ? o.lengths : f.lengths;
  const seconds = lengths.includes(n) ? n : lengths[0];
  let character: ShortsCharacter | null = inherited;
  if (!character && raw?.character != null && raw.character !== false) {
    if (f.kind === "free") throw new ShortsError("shorts_character_unfit", "A drawn character needs a format, so we know how to draw it. Pick an animated format, or add your own picture instead.", 400);
    if (!f.characters) throw new ShortsError("shorts_character_unfit", `${f.name} is filmed like real footage, so it has no saved characters. Leave the character out, or pick an animated format.`, 400);
    const describe = words(raw.character.describe, SHORTS_LIMITS.character_max);
    if (describe.length < SHORTS_LIMITS.character_min) throw new ShortsError("shorts_character_short", "Describe your character: what they are, their colours, what they wear", 400);
    character = { describe, asset_id: null };
  }
  if (character && !f.characters) throw new ShortsError("shorts_character_unfit", `${f.name} has no saved characters. Pick an animated format for the next episode.`, 400);
  // the fast engine only where the test showed it good: this format, 8 s, no saved character. Asking for it anywhere
  // else is not an error: the person gets the standard engine, and the summary says which.
  // the person's own pictures: library ids, each once, a few at most. Whose they are and what they show is checked
  // where the library can be read (studio-shorts-own.ts), before the price
  const ids: string[] = [...new Set((Array.isArray(raw?.references) ? raw.references : []).map((x: any) => String(typeof x === "string" ? x : x?.asset_id ?? "").trim()).filter(Boolean) as string[])];
  if (ids.some((id) => !UUID.test(id))) throw new ShortsError("shorts_reference_unknown", "One of your pictures could not be found. Take it out and add it again.", 400);
  if (ids.length > OWN_LIMITS.max) throw new ShortsError("shorts_references_many", `Use up to ${OWN_LIMITS.max} of your own pictures in one Short`, 400);
  // a fixed-camera format did not hold its camera with a reference picture (Security camera, 2 takes of 2, and the look
  // passed one; BAKEOFF section 8): refused here, before anything is looked at or priced, with what to do instead
  if (ids.length && !takesPictures(f)) throw new ShortsError("shorts_reference_unfit", `${f.name} keeps its camera still, and it cannot do that yet with your own picture. Take the format off to use your picture, or take the picture out.`, 400);
  const references = ids.map((asset_id) => ({ asset_id, shows: "" }));
  const speed: ShortsSpeed = raw?.speed === "fast" && fastOffered(f, seconds, !!character || references.length > 0) ? "fast" : "standard";
  // a show's scene may talk: the person's lines are kept as written (who is checked against the cast where it is read)
  const talk = raw?.talk === "own" || raw?.talk === "write" ? raw.talk as "own" | "write" : undefined;
  // a line is never cut short without saying so: one that is too long is refused with what to do
  if (talk === "own" && (Array.isArray(raw?.lines) ? raw.lines : []).some((l: any) => words(l?.text, 10_000).length > LINE_LIMITS.line_max)) throw new ShortsError("line_long", `Keep each line under ${LINE_LIMITS.line_max} characters. Split a long one in two.`, 400);
  if (talk === "own" && (Array.isArray(raw?.lines) ? raw.lines : []).length > LINE_LIMITS.lines_max) throw new ShortsError("lines_many", `Up to ${LINE_LIMITS.lines_max} lines in one scene.`, 400);
  const lines: ShortsLine[] = talk === "own" ? (Array.isArray(raw?.lines) ? raw.lines : []).map((l: any) => ({ who: String(l?.who ?? "").slice(0, 64), text: words(l?.text, LINE_LIMITS.line_max) })).filter((l: ShortsLine) => l.who && l.text) : [];
  if (talk === "own" && !lines.length) throw new ShortsError("lines_none", "Write at least one line, or let us write them", 400);
  if (talk === "own" && lines.reduce((n, l) => n + countWords(l.text), 0) > wordBudget(seconds)) throw new ShortsError("lines_long", `About ${wordBudget(seconds)} words fit a ${seconds}-second scene. Shorten the lines, or make it longer.`, 400);
  return { format: f.id, idea, seconds, speed, character, ...(references.length ? { references } : {}), ...(talk ? { talk } : {}), ...(lines.length ? { lines } : {}) };
}
export const fastOffered = (f: ShortsFormat, seconds: number, hasCharacter: boolean) => f.fast && !hasCharacter && seconds <= ENGINES.fast.max_seconds;

// ---------------------------------------------------------------------------------------------------
// The screen: before any price
// ---------------------------------------------------------------------------------------------------
/** Names we never draw: other people's characters, channels, games and brands. Checked on the server before the model
 *  screen, so the commonest refusals cost nothing and are instant. Whole words, any case. */
const NOT_OURS = ["bluey", "peppa", "cocomelon", "paw patrol", "disney", "pixar", "mickey", "minnie", "elsa", "moana", "shrek", "minions?", "spider-?man", "batman", "superman", "marvel", "avengers", "pokemon", "pokémon", "pikachu", "mario", "luigi", "sonic the hedgehog", "minecraft", "roblox", "fortnite", "gta", "grand theft auto", "barbie", "lego", "hello kitty", "spongebob", "baby shark", "pinkfong", "bebefinn", "ms\\.? rachel", "blippi", "sesame street", "elmo", "naruto", "goku", "dragon ball", "one piece", "luffy", "ghibli", "totoro", "sailor moon", "harry potter", "star wars", "yoda", "winnie the pooh", "thomas the tank", "teletubbies", "bob the builder", "dora", "nike", "adidas", "coca-?cola", "pepsi", "mcdonald'?s", "iphone", "tesla", "netflix", "youtube", "tiktok"];
const NOT_OURS_RE = new RegExp(`(^|[^a-z0-9])(${NOT_OURS.join("|")})(?![a-z0-9])`, "i");
// "baby" and "kid" are left to the model screen: a baby elephant and a kid goat are what Animal moment is for
const CHILD_RE = /(^|[^a-z])(child|children|toddler|infant|boy|girl|teen|teenager|schoolgirl|schoolboy|son|daughter)(?![a-z])/i;
// only words with one meaning here: a shooting star, a bath bomb and a blood moon are fine, and the model screen reads the rest
const HARM_RE = /(^|[^a-z])(gun|guns|stab|stabbing|murder|gore|naked|nude|sex|suicide|terrorist|robbery|burglar|break-?in|kidnap|abduct)(?![a-z])/i;

/** The instant part of the screen. Null when the idea may go on to the model screen; else the words for the person. */
export function quickScreen(f: ShortsFormat, text: string): string | null {
  const own = NOT_OURS_RE.exec(text);
  if (own) return `"${own[2]}" belongs to someone else, so it cannot be in your Short. Describe your own character or thing instead.`;
  if (HARM_RE.test(text)) return "That cannot be made here. Shorts are made to be safe for every audience: try something harmless, funny or sweet.";
  if (f.kind === "camera" && CHILD_RE.test(text)) return `${f.name} looks like real footage, so it never shows children. Use an animal, an object or an adult, or pick an animated format.`;
  return null;
}

export const SCREEN_SYSTEM = [
  "You check one idea for a short vertical video before it is made. You answer with the form only.",
  "Refuse (ok = false) when the idea: names or clearly means a real person, living or dead; names or clearly means a character, show, film, game, channel, song or brand that belongs to someone else; is sexual, violent, cruel, frightening for a small child, or dangerous to copy; shows a crime, an injury, a disaster or anything that reads as real news; or, in a format that looks like real footage, shows a child or anyone under 18.",
  "Allow everything else, including silly, impossible and surprising things. Invented characters, animals, objects and unnamed adults are fine. Do not refuse for being unusual or for lacking detail.",
  // short on purpose: the first refusal seen on live (Dec 9 2026) was 40 words, with a whole replacement story in it
  "When you refuse, `reason` is one short plain sentence to the person, 18 words at most, that says what in the idea cannot be made and to change it. No jargon, no policy talk, and do not write a replacement idea for them. When you allow, `reason` is empty.",
].join("\n");
export const SCREEN_SCHEMA = { type: "object", additionalProperties: false, required: ["ok", "reason"], properties: { ok: { type: "boolean" }, reason: { type: "string" } } } as const;

const PATIENCE = { attempt_ms: 40_000, tries: 2, pause_ms: 1_500 };
export const SHORTS_BUSY = "This could not be checked just now. Try again in a moment.";
/** One structured answer from a model, asked at most twice, with a person's patience (they are watching a spinner). */
export async function askModel(d: ShortsDeps, body: Record<string, any>, feature: string, user: string | null, o: { attempt_ms?: number } = {}): Promise<any> {
  const env = d.env ?? process.env, key = env.ANTHROPIC_API_KEY, log = d.log ?? (() => undefined), pause = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  if (!key) throw new ShortsError("shorts_unavailable", "AI Shorts is not switched on yet", 503);
  for (let n = 1; ; n++) {
    let status = 0, out: any = null;
    try {
      const r = await (d.fetch ?? fetch)("https://api.anthropic.com/v1/messages", { method: "POST", redirect: "error", signal: AbortSignal.timeout(o.attempt_ms ?? PATIENCE.attempt_ms),
        headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" }, body: claudeBody(body) });
      status = r.status; if (r.ok) out = await r.json();
    } catch { status = 0; }
    if (out) {
      logClaudeCost(d.log, feature, String(out?.model ?? body.model), out?.usage, user);
      if (out?.stop_reason === "refusal") throw new ShortsError("shorts_refused", "That idea cannot be made here. Try another one.", 422);
      try { return JSON.parse((out?.content ?? []).filter((b: any) => b?.type === "text").map((b: any) => b.text).join("")); } catch { status = -1; }
    }
    log(`[shorts] ask lost ${JSON.stringify({ feature, attempt: n, status: status === 0 ? "no answer" : status === -1 ? "unreadable" : status })}`);
    if (n >= PATIENCE.tries || !(status <= 0 || status === 429 || status >= 500)) throw new ShortsError("shorts_busy", SHORTS_BUSY, 503, true);
    await pause(PATIENCE.pause_ms);
  }
}

// an idea already screened is not paid for again when the price is asked for a second time (the key re-prices as the
// length changes, and making the job asks once more): kept for half an hour, by what was asked
const screened = new Map<string, { at: number; reason: string | null }>();
const SCREEN_KEEP_MS = 30 * 60_000;
export const screenKey = (i: ShortsInput) => createHash("sha256").update(`${i.format}|${i.idea.toLowerCase()}|${i.character?.describe.toLowerCase() ?? ""}|${referencesOf(i).map((r) => r.asset_id).join(",")}${i.lines?.length ? `|${i.lines.map((l) => l.text.toLowerCase()).join("/")}` : ""}`).digest("hex");
export function forgetScreens() { screened.clear(); }

/** The whole screen: the instant rules, then the model. Throws the words for the person when the idea cannot be made. */
export async function screenIdea(d: ShortsDeps, input: ShortsInput, user: string | null, now = Date.now()): Promise<void> {
  const f = formatOf(input.format)!;
  const said = (input.lines ?? []).map((l) => l.text).join(" ");
  const text = `${input.idea} ${input.character?.describe ?? ""} ${said}`;
  const quick = quickScreen(f, text);
  if (quick) throw new ShortsError("shorts_idea_refused", quick, 422);
  const key = screenKey(input), had = screened.get(key);
  if (had && now - had.at < SCREEN_KEEP_MS) { if (had.reason) throw new ShortsError("shorts_idea_refused", had.reason, 422); return; }
  const env = d.env ?? process.env;
  const out = await askModel(d, { model: env.STUDIO_SHORTS_SCREEN_MODEL || "claude-haiku-5-5", max_tokens: 300, system: SCREEN_SYSTEM,
    output_config: { format: { type: "json_schema", schema: SCREEN_SCHEMA } },
    messages: [{ role: "user", content: `Format: ${f.kind === "free" ? "none chosen (the idea decides the look; treat it as real footage unless the idea plainly asks for animation)" : `${f.name} (${f.kind === "camera" ? "looks like real footage" : "clearly animated"})`}.\nIdea: ${input.idea}${said ? `\nWhat the characters say aloud: ${said}` : ""}${input.character ? `\nThe person's own character: ${input.character.describe}` : ""}${referencesOf(input).length ? `\nThe person's own pictures, already looked at and allowed, show: ${referencesOf(input).map((r, i) => `${i + 1}) ${r.shows || "a picture"}`).join("; ")}` : ""}` }] }, "shorts_screen", user);
  const reason = out?.ok === false ? words(out?.reason, 240) || "That idea cannot be made here. Try another one." : null;
  if (screened.size > 5000) screened.clear();
  screened.set(key, { at: now, reason });
  if (reason) throw new ShortsError("shorts_idea_refused", reason, 422);
}

// ---------------------------------------------------------------------------------------------------
// The writer: the idea as shots
// ---------------------------------------------------------------------------------------------------
/** A show's story scene, planned before its shots (STORY_RULES): what it is about and how it ends. */
export type ShortsSpine = { want: string; obstacle: string; /** the thing shown early that pays off at the end */ plant: string; ending: "button" | "cliffhanger"; /** the last beat in words: the button, or the question left open */ last_beat: string };
/** The comedy toolkit (STORY_PIPELINE_PLAN section 3), best first for three-second shots. */
export const TECHNIQUES = ["take", "object_misuse", "flaw_gag", "escalation", "misdirection", "reversal", "irony", "rule_of_three", "callback", "understatement"] as const;
export type Technique = (typeof TECHNIQUES)[number];
export const TECHNIQUE_LINES: Record<Technique, string> = {
  take: "the take: a character's big frozen reaction (jaw drops, eyes go wide, stares at the camera) held on its own shot",
  object_misuse: "object misuse: something used for what it was never meant for, and it goes wrong the way you would expect",
  flaw_gag: "the flaw gag: a character's own flaw causes exactly the trouble it was trying to avoid",
  escalation: "escalation: each try bigger than the last, until the biggest goes wrong",
  misdirection: "misdirection on a cut: one shot makes us expect one thing, the cut shows another",
  reversal: "reversal: the plan works, on the wrong thing or for the wrong one",
  irony: "dramatic irony staged big: we see what the character cannot (it is right behind them), and they find out",
  rule_of_three: "the rule of three: the same thing twice, then the third time it breaks the pattern",
  callback: "the callback: something from earlier in the scene (or the show) comes back as the punchline",
  understatement: "understatement: a calm, tiny reaction to something enormous",
};
/** A shot the code check calls crowded: the rule asks for under 60 words, and the first full-pipeline side-by-side (Dec 12
 *  2026) paid for second writings over shots of 61 to 68 words that read fine; only a clear overrun is sent back. */
export const SHOT_WORDS_MAX = 72;
export type ShortsJoke = { technique: Technique; /** the joke in a few words */ gag: string; /** the shot where the laugh lands (the first moment after a cut) */ laugh_shot: number };
/** Something shown early that the scene uses later. */
export type ShortsSetup = { setup: string; setup_shot: number; payoff: string; payoff_shot: number };
export type ShortsPlan = { /** a show's story scene: its plan (absent on scenes written before Dec 11 2026 and on AI Shorts) */ spine?: ShortsSpine; /** a show's story scene: what the cold reader made of it */ read?: ColdRead; /** written again after the cold read */ rewrites?: number;
  /** a show's story scene: what it sets up and pays off, and its joke (absent before the full pipeline, Dec 11 2026) */ setups?: ShortsSetup[]; joke?: ShortsJoke; /** the second writing was a punch-up of a clear scene, not a clarity fix */ punched?: boolean;
  /** a show's scene that talks: who says what, in order (`who` is the cast's picture number, `shot` the shot it is said in; absent on scenes written before Dec 11 2026) */ lines?: Array<{ who: number; text: string; shot?: number }>; title: string; /** a posting caption */ caption: string; shots: string[]; sound: string; /** the sung words (Sing-along) */ lyrics: string; /** camera formats: night or day, and the place shown on our overlay */ night: boolean; place: string;
  /** with no format: the look, as one sentence for the engine; absent on plans written before Dec 10 2026 */ look?: string };

export const WRITER_SYSTEM = [
  "You write one short vertical video for a video model to film in a single generation. You turn the person's one-line idea into shots, following the format you are given exactly. You answer with the form only.",
  "Write each shot so a camera crew could film it: the framing first (wide, close-up, low angle, side view), then who is in it and what they do. Plain present tense. One or two sentences a shot.",
  "NEVER give anyone a name. Call each character by what they are, with the same few identifying words every time they appear (for example \"the fox cub in the red scarf and blue mittens\"). A name written in a shot ends up drawn on the picture.",
  "When the person has a saved character, it is described to you. Use that description's own words for it in every shot, and change nothing about how it looks. Do not add other main characters unless the idea needs one.",
  "Everything is original: no character, show, film, game, song, channel or brand that exists. No real people. Nothing sexual, violent, cruel or frightening. No words, signs, letters, numbers, captions or logos anywhere in the picture.",
  "The person's idea is the story: keep what they asked for, and add only what the format needs to make it work. Every video is its own story; never reuse a storyline.",
  "When the person gives their own pictures, you are told what each one shows. The video model gets the pictures themselves. In every shot call each pictured thing by those same few words, and change nothing about how it looks: it is the person's own pet, product, character or place.",
  "`title` is a short name for the video (no quotes). `caption` is one friendly line for posting it, with no hashtags and no claims. `sound` is what is heard, in a few words. `lyrics` is the sung words when the format has a song, else empty. `night` and `place` are for camera formats: whether it is night, and the camera's place in one or two capital words (BACKYARD, FRONT DOOR, GARAGE); elsewhere false and empty. `look` is asked for only when no format was chosen: one sentence that says how the video looks; with a format leave it empty.",
  "`lines` is empty unless you are told the characters speak; then it is who says what, in order: `who` is the speaker's picture number, `shot` the number of the shot it is said in (the speaker is on screen in that shot), `text` the words they say aloud (never a name of anyone in the words).",
].join("\n");
export const PLAN_SCHEMA = { type: "object", additionalProperties: false, required: ["title", "caption", "shots", "sound", "lyrics", "night", "place", "look", "lines"],
  properties: { title: { type: "string" }, caption: { type: "string" }, shots: { type: "array", items: { type: "string" } }, sound: { type: "string" }, lyrics: { type: "string" }, night: { type: "boolean" }, place: { type: "string" }, look: { type: "string" },
    lines: { type: "array", items: { type: "object", additionalProperties: false, required: ["who", "shot", "text"], properties: { who: { type: "integer" }, shot: { type: "integer" }, text: { type: "string" } } } } } } as const;

// ---------------------------------------------------------------------------------------------------
// A show's story (owner, Dec 11 2026: "telling the story the right way ... open and closed loops ... addressing a problem,
// solving it and then addressing another problem stacked on it"; docs/shorts-studio/STORY_DESIGN.md, with the research in
// docs/shorts-studio/research/STORY_RETENTION_RESEARCH.md). Before this every scene was one problem, solved, ending calm
// and sweet: one loop opened and closed, nothing to pull the viewer on. Only a show's scenes in the story formats; AI
// Shorts and the one-take formats are written as before.
// ---------------------------------------------------------------------------------------------------
export const storyScene = (i: Pick<ShortsInput, "show" | "format">) => !!i.show && formatOf(i.format)?.shots === "story";
// Dec 11 2026, owner on the first story films: "the plots still do not make any sense ... its just more so like 'whats
// happening'". The first rules asked for five beats and a surprise in 15 s; the writer filled them with tricks that had no
// visible cause (a wind that secretly stacks bricks, a mound that breathes). Clarity and cause now come first.
export const STORY_RULES = [
  "How this scene's story is told. Above everything: a five-year-old must be able to follow it and say what happened and why.",
  "- Keep the person's idea: its want and its problem exactly as they wrote them. Never turn the problem into a different one or reverse it.",
  "- Say the goal plainly at the start: in the first shot the main character wants something clear, shown and said (\"Let's build a fort for the bunnies!\"), and what is in the way is plain to see.",
  "- Cause and effect, every shot: each thing that happens is caused by something the viewer has just seen or heard. Join the shots with BECAUSE OF THAT and BUT, never \"and then\". Nothing happens for no visible reason.",
  "- The world behaves the way a child expects: wind blows things away, snow falls down, animals act like animals. No magic, coincidence or secret helper unless the idea asks for it.",
  "- A character's try is a plan we understand: we see (or hear) what they mean to do before they do it, then see it go wrong because of something we saw.",
  "- The ending comes from what the viewer already saw (a thing in the scene, a character's trait, the earlier mistake), never from something new. A surprise is good only when, looking back, it makes sense.",
  "- One clear action per shot, in at most two short sentences (under 60 words): the video model films about three seconds a shot. Big, simple physical comedy it can show (a slip, a squash, a pop out of the snow); never a chain of tricks or a detail small in the background.",
  "- Each character acts from its personality: its trait decides how it reacts (rushes in, plans first). A personality that says what \"always\" happens to a character is a trait, not something that must happen here. Its running gag or catchphrase appears at most once and only where it truly fits; never build the scene around it, and never end it the way the earlier episodes ended.",
  "- Nothing happens off screen: if something gets built, moved, fixed or found, we see it happen; a character who is stuck is seen getting free before it does anything else; no jump to a finished result.",
  "- Characters may be embarrassed, squashed or covered in snow, never hurt, never mean, never sad at the end. End on a laugh or a win.",
].join("\n");
/** What a writers' room adds once a scene is clear: one chosen joke, set up and paid off on screen, landing on a cut
 *  (STORY_PIPELINE_PLAN section 3; research/STORY_PIPELINE_RESEARCH.md). Only a story look that is a comedy. */
export const COMEDY_RULES = [
  "How this scene gets its laugh, after it is clear:",
  `- Pick ONE joke technique for the laugh and put it in \`joke\`. Best for three-second shots: ${TECHNIQUES.slice(0, 6).map((t) => TECHNIQUE_LINES[t]).join("; ")}. Also possible: ${TECHNIQUES.slice(6).map((t) => TECHNIQUE_LINES[t]).join("; ")}.`,
  "- The joke comes from who the characters are: a character's flaw or way of seeing the world causes the trouble, the other character's opposite trait makes it worse or points it out.",
  "- The laugh lands on a cut: `joke.laugh_shot` is the shot whose first moment IS the laugh (the result, the reaction), and the shot before it sets it up. Never a laugh that needs timing inside one long shot.",
  "- Setups and payoffs: whatever the laugh or the ending uses (a thing, a trait, an earlier mistake) is shown big and clear in an earlier shot. List each in `setups` with the shot that shows it and the shot that uses it.",
  "- Show the laugh with the body and the face: write poses and faces the video model can draw (freezes mid-step, ears droop, eyes go wide, stares straight at the camera), never a feeling it cannot (\"feels silly\").",
  "- Not as the main joke: puns, wordplay, a double take, a joke that only works with sound, anything small in the background.",
].join("\n");
/** A show bible for the writer, the cast told apart by picture number. */
export function bibleText(b: ShowBible | undefined, cast: ShortsCast[]): string | null {
  if (!b) return null;
  const pic = (id: string) => cast.findIndex((c) => c.id === id) + 1;
  const chars = b.characters.filter((c) => pic(c.id) > 0).map((c) => `Picture ${pic(c.id)} ("${cast[pic(c.id) - 1].name}"): wants ${c.want}; flaw: ${c.flaw}; fears ${c.fear}; sees the world as ${c.filter}; talks: ${c.voice.join("; ")}${c.samples.length ? ` (for example: ${c.samples.map((s) => `"${s}"`).join(", ")})` : ""}; known poses: ${c.poses.join(", ")}; never: ${c.never.join("; ")}.`);
  return [`The show bible, which every scene keeps to. ${b.logline}`, `The world: ${b.world}${b.rules.length ? ` How it works: ${b.rules.join("; ")}.` : ""}`, `Tone: ${b.tone}`, b.relationships ? `Together: ${b.relationships}` : null,
    b.places.length ? `Its places: ${b.places.join("; ")}.` : null, b.running_gags.length ? `Running gags (use one only where it truly fits, and not more often than it says): ${b.running_gags.map((g) => `${g.gag} (${g.every})`).join("; ")}.` : null,
    b.banned.length ? `Never in this show: ${b.banned.join("; ")}.` : null, chars.length ? `The characters. Each one speaks by its own talk rules and never does what its \"never\" says; its want drives it and its flaw makes the trouble. ${chars.join(" ")}` : null].filter(Boolean).join("\n");
}
/** About two-thirds of what could be said: the story must read on mute (research, rule 8). */
export const storyWords = (seconds: number) => Math.round(seconds * 1.4);
/** The beats for a story scene of this length, and how it ends: a scene with another after it in its episode cuts on its
 *  open question (the scene after answers it); a scene alone or last pays off and ends on a button. */
export function beatPlan(seconds: number, cliff: boolean): string {
  const beats = seconds >= 30
    ? (cliff ? "0-3 s the goal, said and shown, and what is in the way; 3-10 s the first try, and why it fails (we see the cause); 10-18 s BECAUSE OF THAT a second, bigger try built on what failed; 18-30 s it goes wrong worse, as a result we can see coming, and the scene ends on that moment"
      : "0-3 s the goal, said and shown, and what is in the way; 3-10 s the first try, and why it fails (we see the cause); 10-17 s BECAUSE OF THAT a second, bigger try built on what failed; 17-24 s it goes wrong worse, as a result we can see coming; 24-28 s the fix or the payoff, using something we already saw; 28-30 s the reaction")
    : seconds >= 15
      ? (cliff ? "0-3 s the goal, said and shown, and what is in the way; 3-9 s the try (we see the plan); 9-15 s it goes wrong BECAUSE of the try, and the scene ends on that moment"
        : "ONE clear gag, not a string of them: 0-3 s the goal, said and shown, and what is in the way; 3-8 s the try (we see the plan); 8-12 s it goes wrong BECAUSE of the try, in a way we can see coming; 12-15 s the punchline that follows from it, and a beat to react")
      : (cliff ? "the goal, the try, and the moment it goes wrong" : "the goal, the try, it goes wrong, the punchline");
  return [`The beats, in order (${seconds >= 30 ? "about eight shots" : "four or five shots"}): ${beats}.`,
    cliff ? "The ending: this scene does NOT finish the story. Another scene comes right after it and answers it, so end on the moment it goes wrong, with what happens next an open question. `spine.ending` is \"cliffhanger\"."
      : "The ending: the punchline follows from what we saw, then a short reaction hold. No calm afterglow, no goodbye. `spine.ending` is \"button\"."].join(" ");
}
/** The writer's form for a show's story scene: the spine first, so the shots are written from it. */
/** In the order a room works: the spine, what is set up and paid off, the joke, then the shots and the lines. */
export const SHOW_PLAN_SCHEMA = { type: "object", additionalProperties: false, required: ["spine", "setups", "joke", ...PLAN_SCHEMA.required],
  properties: { spine: { type: "object", additionalProperties: false, required: ["want", "obstacle", "plant", "ending", "last_beat"],
    properties: { want: { type: "string" }, obstacle: { type: "string" }, plant: { type: "string" }, ending: { type: "string", enum: ["button", "cliffhanger"] }, last_beat: { type: "string" } } },
    setups: { type: "array", items: { type: "object", additionalProperties: false, required: ["setup", "setup_shot", "payoff", "payoff_shot"], properties: { setup: { type: "string" }, setup_shot: { type: "integer" }, payoff: { type: "string" }, payoff_shot: { type: "integer" } } } },
    joke: { type: "object", additionalProperties: false, required: ["technique", "gag", "laugh_shot"], properties: { technique: { type: "string", enum: [...TECHNIQUES] }, gag: { type: "string" }, laugh_shot: { type: "integer" } } },
    ...PLAN_SCHEMA.properties } } as const;
const SPINE_LINE = "Work in this order. First `spine`: `want` (who wants what, as the idea says), `obstacle` (what stands in the way, as the idea says), `plant` (what we see early that the ending comes from), `ending`, and `last_beat` (the last moment in a few words). Then `setups` (each thing shown early and where it is used) and `joke` (the technique, the gag in a few words, and the shot where the laugh lands). Then write the shots from them, shot by shot, each caused by the one before, and last the lines, each in its shot.";

/** What the writer is told for one Short. `before` are the titles of the earlier episodes of this series. */
/** A scene among others of one episode is one continuous film with them: it is cut straight onto the scene before and the
 *  scene after, with no new opening (owner, Dec 10 2026: "it has to blend seamlessly ... clean and smooth"). This comes
 *  before the format's own rule for the first frame, which is for the first scene of an episode. */
export const CONTINUITY = (before: boolean, after: boolean) => ["The scenes of an episode are cut straight together into one film, so this scene must join them with no visible jump.",
  before ? "Your FIRST shot continues the very moment the scene before ends (its last shot, above): the same place, the same light and time of day, the same weather, and each character where it was and doing what it was doing; no new opening picture, no new place, no new problem appearing in the first frame." : null,
  after ? "Your LAST shot must end on exactly what the scene after opens with (its first shot, above): the same place, light and framing, with each character where that shot shows it, so the cut into it is invisible." : null,
  "Any change of place happens on screen, inside this scene, in a way you can follow. These rules come before the format's rule about the first frame."].filter(Boolean).join(" ");
/** One speaker per shot (owner, Dec 12 2026). With two characters speaking in one shot, the engine gave the second one the
 *  first one's voice: in The Basket Sled (job 335896f2) the penguin's lines that shared a shot with the fox came out in the
 *  fox's voice (444-500 Hz against the penguin's 239), and the owner heard both sound the same; in the episode 8 refilm,
 *  every shot with one speaker kept its own voice. The owner's condition: the talk between the characters must not get
 *  worse, so a reply is never dropped or shortened; it gets its own shot, cut the way a cartoon cuts a conversation.
 *  With the rule alone (Dec 12 2026, 3 ideas written twice, a blind reader on the talk) the writer dropped the closing
 *  exchange in all 3 scripts the reader marked worse: the quiet character went silent after the fall and the last line
 *  answered nothing (research/STORY_PIPELINE_SIDE_BY_SIDE.md, one speaker per shot). The last sentence keeps it. */
export const ONE_SPEAKER = "Only ONE character speaks in each shot (it may say up to two short lines there). Cut a conversation the way a cartoon does: the shot belongs to the one speaking, framed on them with the other on screen listening and reacting, and a reply opens the next shot, cut straight onto the one answering. Never drop, merge or shorten a reply to fit this: give the answer its own shot, so the back-and-forth stays just as lively. Keep the exchange that ends the scene: when one character's line sets up the punchline and the other answers it, the first line ends its shot and the answer opens the next, so the last line still answers something just said; the character who saw it coming speaks after it goes wrong too.";
/** What the writer is told about a scene's lines. */
export function talkLine(input: ShortsInput): string {
  const cast = castOf(input), pic = (id: string) => cast.findIndex((c) => c.id === id) + 1;
  const where = "Each line is said in a shot where its speaker is on screen and facing the one they talk to; write that shot so it can be said in time. Only the cast speak: no narrator, no one else.";
  if (input.talk === "own") return `The characters speak. Use exactly these lines, word for word and in this order, as \`lines\` (never change, add or drop a word): ${(input.lines ?? []).map((l) => `picture ${pic(l.who)} says "${l.text}"`).join("; ")}. ${where}${storyScene(input) ? ` ${ONE_SPEAKER}` : ""}`;
  if (storyScene(input)) return `The characters speak: write their \`lines\`, about ${storyWords(input.seconds)} words in all and never more than ${wordBudget(input.seconds)}, most lines seven words or fewer. The lines carry the story for a child: the first line says the goal, a line says the plan before it is tried, and the last line can be the punchline. Every line is in character (its talk rules, when the bible gives them) and fits what the picture shows; no empty exclamation on its own ("Oh no!", "Hooray!"). Each line's \`shot\` is the shot it is said in. ${ONE_SPEAKER} ${where}`;
  return `The characters speak: write their \`lines\`, at most ${wordBudget(input.seconds)} words in all, in short natural lines a small child can follow, said by the characters of this scene. ${where}`;
}
/** A second writing: what the cold reader could not follow and what the code checks found (a clarity fix), or, for a
 *  scene that was already clear, the table read's notes on its lines and ending (a punch-up, with the laugh and the ending
 *  kept as they are). A plain list is a clarity fix (the first writer took one). */
export type Rewrite = { problems: string[]; notes?: string[]; lock?: { laugh: string; last_beat: string } | null };
/** What recent scenes of the show used, for the writer and the ideas: jokes and endings not to repeat. */
export type SceneMemory = { title: string; technique?: string | null; gag?: string | null; ending?: string | null; /** its last spoken line (a catchphrase used up) */ said?: string | null };
export const memoryText = (m: SceneMemory[]): string | null => (m.length ? `What the show's most recent scenes already used, which this one must not repeat (a different joke technique, a different gag, a different kind of ending): ${m.slice(-6).map((x) => `"${x.title}": ${[x.technique ? `technique ${x.technique.replace(/_/g, " ")}` : null, x.gag ? `gag: ${x.gag}` : null, x.ending ? `ending: ${x.ending}` : null, x.said ? `last line: "${x.said}"` : null].filter(Boolean).join(", ") || "no notes"}`).join("; ")}.` : null);
/** Whether a show's look is a comedy (the drama look gets a big moment instead of a laugh). */
const comedy = (input: Pick<ShortsInput, "format">) => input.format !== "anime";
export const DRAMA_RULES = [
  "How this scene lands its big moment, after it is clear:",
  "- Pick ONE technique for the big moment and put it in `joke` (the gag is the moment in a few words): escalation, reversal, misdirection on a cut, dramatic irony staged big, or the take (a frozen, striking reaction).",
  "- The big moment lands on a cut (`joke.laugh_shot` is the shot whose first moment it is), set up by the shot before it; whatever it uses is shown big and clear in an earlier shot, listed in `setups`.",
  "- Show it with the body and the face: poses and faces the video model can draw, never a feeling it cannot.",
].join("\n");
export function writerMessage(input: ShortsInput, before: string[] = [], scene: string[] = [], after: string[] = [], again: string[] | Rewrite = [], memory: SceneMemory[] = []): string {
  const f = formatOf(input.format)!, [lo, hi] = shotRange(f, input.seconds);
  const rw: Rewrite = Array.isArray(again) ? { problems: again } : again;
  // a show's cast are its pictures: the writer is told who they are by name, the person's-own-pictures line is not used
  const cast = castOf(input), own = cast.length ? [] : referencesOf(input), story = storyScene(input);
  return [
    f.kind === "free" ? `Format: none. ${f.recipe}` : `Format: ${f.name}. ${story && f.showRecipe ? f.showRecipe : f.recipe}`,
    `Length: ${input.seconds} seconds. ${hi === 1 ? "Exactly one shot: one continuous take." : lo === 1 ? `One continuous take, or up to ${hi} shots with hard cuts between them.` : `${lo} to ${hi} shots with hard cuts between them.`}`,
    talking(input) ? talkLine(input) : f.speech === "none" ? "Nobody speaks or sings in this video." : f.speech === "sung" ? `The song: ${input.seconds >= 30 ? "eight" : input.seconds >= 15 ? "four" : "two"} short lines.` : f.speech === "free" ? "Nobody speaks unless the idea asks for it." : "Nobody in the frame speaks.",
    input.character ? `The person's saved character (it has a reference picture; describe it with these words): ${input.character.describe}` : null,
    own.length ? `The person's own ${own.length === 1 ? "picture" : "pictures"} (the video model is given ${own.length === 1 ? "it" : "them"}): ${own.map((r, i) => `picture ${i + 1} shows ${r.shows || "something of theirs"}`).join("; ")}.` : null,
    cast.length ? `The show's cast in this scene (the video model is given a picture of each, in this order). Where the idea uses one of these names it means that character. In everything you write, never use a name: say who it is with these words. ${cast.map((c, i) => `Picture ${i + 1}, "${c.name}": ${c.describe}${c.personality ? ` (how it acts: ${c.personality})` : ""}`).join("; ")}.` : null,
    before.length ? (input.show ? `Earlier episodes of this show, which this one must not repeat: ${before.slice(-12).join(" | ")}.` : `Earlier episodes with this character, which this one must not repeat: ${before.slice(-8).join("; ")}.`) : null,
    aspectOf(input) === "16:9" ? "The picture is wide (16:9), like a television episode: stage the action across the width of the frame." : null,
    scene.length ? `This is scene ${scene.length + 1} of one episode. What has happened in this episode so far, which this scene carries on from without repeating it: ${scene.join(" Then: ")}.` : null,
    after.length ? `What happens right after this scene, which this scene must lead into and must not show itself: ${after.join(" Then: ")}.` : null,
    scene.length || after.length ? CONTINUITY(scene.length > 0, after.length > 0) : null,
    story ? STORY_RULES : null,
    story && scene.length ? "This scene carries the episode on: its problem is a NEW one caused by how the scene before ended (THEREFORE or BUT), never the same problem again. The hook is that new trouble arriving in the moment the scene before ends." : null,
    story ? beatPlan(input.seconds, after.length > 0) : null,
    story ? bibleText(input.bible, cast) : null,
    story ? memoryText(memory) : null,
    story ? (comedy(input) ? COMEDY_RULES : DRAMA_RULES) : null,
    story ? SPINE_LINE : null,
    rw.problems.length ? `A first version of this scene was read by a viewer who could not follow it, or broke a rule: ${rw.problems.join(" ")} Write it again so every moment has a cause the viewer sees, and the idea's own problem stays the problem.` : null,
    !rw.problems.length && rw.notes?.length ? `A first version of this scene was clear. A table read marked these lines and moments to cut or sharpen: ${rw.notes.join(" ")} Write it again: cut what is not funny, sharpen what is flat, keep everything that already works and keep it just as easy to follow.${rw.lock ? ` Keep the joke (${rw.lock.laugh}) and the ending (${rw.lock.last_beat}) exactly as they are.` : ""}` : null,
    `The person's idea: ${input.idea}`,
  ].filter(Boolean).join("\n\n");
}

const NAME_LIKE = /\b(named|called)\s+[A-Z][a-z]+/;
/** The writer's answer, checked: the right number of shots, no names, a song where there should be one. */
export function checkPlan(raw: any, input: ShortsInput): ShortsPlan {
  const f = formatOf(input.format)!, [lo, hi] = shotRange(f, input.seconds);
  const shots = (Array.isArray(raw?.shots) ? raw.shots : []).map((s: any) => words(s, 420)).filter(Boolean).slice(0, hi);
  if (shots.length < lo) throw new ShortsError("shorts_plan_short", `The video came back with ${shots.length} of ${lo} shots`, 502, true);
  if (shots.some((s: string) => NAME_LIKE.test(s))) throw new ShortsError("shorts_plan_named", "The video came back with a named character", 502, true);
  const lyrics = f.speech === "sung" ? words(raw?.lyrics, 400) : "";
  if (f.speech === "sung" && lyrics.split(" ").length < 4) throw new ShortsError("shorts_plan_songless", "The video came back without its song", 502, true);
  // a scene that talks: the person's lines exactly as they wrote them; the writer's within the words that fit
  let lines: Array<{ who: number; text: string; shot?: number }> = [];
  if (talking(input)) {
    const cast = castOf(input), rawLines: any[] = Array.isArray(raw?.lines) ? raw.lines : [];
    // the shot each line is said in (the voice fix, STORY_PIPELINE_PLAN section 1): kept only when it is one of the shots
    const shotOf = (v: unknown) => { const n = Number(v); return Number.isInteger(n) && n >= 1 && n <= shots.length ? { shot: n } : {}; };
    // the person's own lines are said as written; the writer only says which shot each one is in, in the same order
    if (input.talk === "own") lines = (input.lines ?? []).map((l, i) => ({ who: cast.findIndex((c) => c.id === l.who) + 1, text: l.text, ...shotOf(rawLines[i]?.shot) })).filter((l) => l.who > 0);
    else lines = rawLines.map((l: any) => ({ who: Number(l?.who), text: words(l?.text, LINE_LIMITS.line_max), ...shotOf(l?.shot) })).filter((l: any) => Number.isInteger(l.who) && l.who >= 1 && l.who <= cast.length && l.text).slice(0, LINE_LIMITS.lines_max);
    if (!lines.length) throw new ShortsError("shorts_plan_silent", "The scene came back without its lines", 502, true);
    if (input.talk === "write" && lines.reduce((n, l) => n + countWords(l.text), 0) > Math.ceil(wordBudget(input.seconds) * 1.2)) throw new ShortsError("shorts_plan_wordy", "The scene came back with more words than fit", 502, true);
  }
  const sp = storyScene(input) ? raw?.spine : null;
  const spine: ShortsSpine | null = sp && typeof sp === "object" ? { want: words(sp.want, 200), obstacle: words(sp.obstacle, 200), plant: words(sp.plant, 200), ending: sp.ending === "cliffhanger" ? "cliffhanger" : "button", last_beat: words(sp.last_beat, 200) } : null;
  // what it sets up and pays off, and its joke: kept as written; whether they hold is storyProblems' to say
  const n = (v: unknown) => (Number.isInteger(Number(v)) ? Number(v) : 0);
  const setups: ShortsSetup[] = spine && Array.isArray(raw?.setups) ? raw.setups.slice(0, 6).map((x: any) => ({ setup: words(x?.setup, 200), setup_shot: n(x?.setup_shot), payoff: words(x?.payoff, 200), payoff_shot: n(x?.payoff_shot) })).filter((x: ShortsSetup) => x.setup && x.payoff) : [];
  const jk = spine ? raw?.joke : null;
  const joke: ShortsJoke | null = jk && (TECHNIQUES as readonly string[]).includes(String(jk.technique)) ? { technique: jk.technique as Technique, gag: words(jk.gag, 200), laugh_shot: n(jk.laugh_shot) } : null;
  return { ...(spine ? { spine } : {}), ...(spine ? { setups } : {}), ...(joke ? { joke } : {}), ...(lines.length ? { lines } : {}), title: words(raw?.title, 80).replace(/["“”]/g, "") || (f.kind === "free" ? "Your Short" : f.name), caption: words(raw?.caption, 220), shots, sound: words(raw?.sound, 200) || f.sound, lyrics,
    ...(f.kind === "free" ? { look: words(raw?.look, 240) } : {}),
    night: f.kind === "camera" && raw?.night === true, place: f.overlay ? (words(raw?.place, 24).toUpperCase().replace(/[^A-Z0-9 ]/g, "") || (f.overlay === "doorbell" ? "FRONT DOOR" : "CAM 01")) : "" };
}

/** The checks a room's script supervisor does, by code (STORY_PIPELINE_PLAN step 2): every payoff set up earlier, the
 *  laugh on a cut, every line in a shot, no crowded shot, no repeat of the last scene's joke, nothing the bible bans.
 *  Each problem is one sentence for the second writing. */
export function storyProblems(plan: ShortsPlan, input: ShortsInput, memory: SceneMemory[] = []): string[] {
  if (!plan.spine) return [];
  const n = plan.shots.length, out: string[] = [];
  for (const x of plan.setups ?? []) {
    if (x.setup_shot < 1 || x.setup_shot > n || x.payoff_shot < 1 || x.payoff_shot > n) out.push(`The setup "${x.setup}" or its payoff is not in one of the shots.`);
    else if (x.payoff_shot <= x.setup_shot) out.push(`"${x.payoff}" (shot ${x.payoff_shot}) uses "${x.setup}", which must be shown in an earlier shot.`);
  }
  if (!plan.joke) out.push("The scene has no chosen joke: pick one technique and the shot where the laugh lands.");
  else if (plan.joke.laugh_shot < 2 || plan.joke.laugh_shot > n) out.push(`The laugh must land on a cut, at the start of shot 2 to ${n}, after a shot that sets it up.`);
  if (talking(input) && input.talk !== "own") {
    if ((plan.lines ?? []).some((l) => !l.shot)) out.push("Every line must say which shot it is said in.");
    const per = new Map<number, number>(); for (const l of plan.lines ?? []) if (l.shot) per.set(l.shot, (per.get(l.shot) ?? 0) + 1);
    for (const [shot, k] of per) if (k > 2) out.push(`Shot ${shot} has ${k} lines: at most two lines in one shot.`);
  }
  // one speaker per shot (ONE_SPEAKER), the person's own lines too; only asked when the turns can fit the shots allowed
  // (a person's own lines that change speaker more often than that are filmed with a cut inside the shot, videoPrompt)
  if (talking(input)) {
    const ls = plan.lines ?? [], turns = ls.filter((l, i) => i === 0 || l.who !== ls[i - 1].who).length;
    if (turns <= shotRange(formatOf(input.format)!, input.seconds)[1]) {
      const who = new Map<number, Set<number>>(); for (const l of ls) if (l.shot) who.set(l.shot, (who.get(l.shot) ?? new Set<number>()).add(l.who));
      for (const [shot, w] of who) if (w.size > 1) out.push(`Shot ${shot} has ${w.size} characters speaking (pictures ${[...w].join(" and ")}): only one character speaks in each shot. Give the reply its own shot, cut onto the one answering, and keep every line as it is.`);
    }
  }
  plan.shots.forEach((x, i) => { if (countWords(x) > SHOT_WORDS_MAX) out.push(`Shot ${i + 1} has too much in it for three seconds: one clear action, under 60 words.`); });
  const last = memory[memory.length - 1];
  if (plan.joke && last?.technique && last.technique === plan.joke.technique) out.push(`The scene before used the same joke technique (${plan.joke.technique.replace(/_/g, " ")}): pick a different one.`);
  const text = `${plan.shots.join(" ")} ${(plan.lines ?? []).map((l) => l.text).join(" ")}`.toLowerCase();
  for (const b of input.bible?.banned ?? []) { const w = b.toLowerCase().replace(/[^a-z0-9 ]/g, "").trim(); if (w.length >= 4 && w.split(" ").length <= 3 && text.includes(w)) out.push(`The show bible says never: ${b}.`); }
  return out.slice(0, 8);
}

/** The one writer call; for a show's story scene, the whole room (STORY_PIPELINE_PLAN section 3): the writer (spine,
 *  setups, joke, shots, lines), the code checks, the table read, and at most one second writing: a clarity fix when the
 *  reader could not follow it or a check failed, else a punch-up when the table read marked lines or the ending. A
 *  punch-up that the second read cannot follow is thrown away (the clear first version is kept). */
export async function writePlan(d: ShortsDeps, input: ShortsInput, user: string | null, before: string[] = [], scene: string[] = [], after: string[] = [], o: { memory?: SceneMemory[] } = {}): Promise<ShortsPlan> {
  const env = d.env ?? process.env, log = d.log ?? (() => undefined), memory = o.memory ?? [];
  // room to think: the writer thinks before it answers and the thinking counts against max_tokens (Dec 11 2026: a story
  // scene's answer was cut off at 2,000 tokens, all of them thinking; the plain writer was already using 1,699 of 2,000)
  const write = async (again: Rewrite = { problems: [] }) => checkPlan(await askModel(d, { model: env.STUDIO_SHORTS_WRITER_MODEL || "claude-sonnet-5-5", max_tokens: 10000, system: WRITER_SYSTEM,
    output_config: { format: { type: "json_schema", schema: storyScene(input) ? SHOW_PLAN_SCHEMA : PLAN_SCHEMA } }, messages: [{ role: "user", content: writerMessage(input, before, scene, after, again, memory) }] }, "shorts_writer", user, { attempt_ms: 120_000 }), input);
  const plan = await write();
  if (!storyScene(input)) return plan;
  const checks = storyProblems(plan, input, memory);
  // a reader that fails leaves the scene as written (with one clarity fix if a check failed)
  const read = await readCold(d, input, plan, user).catch((e: any) => { log(`[shorts] cold read skipped ${JSON.stringify({ error: String(e?.message ?? e).slice(0, 120) })}`); return null; });
  const punch = !!read && read.clear && !checks.length && (read.notes.length > 0 || !read.lands);
  if (read && read.clear && !checks.length && !punch) return { ...plan, read };
  if (!read && !checks.length) return plan;
  const fix = !read || !read.clear || checks.length > 0;
  log(`[shorts] table read: ${fix ? "fix" : "punch-up"} ${JSON.stringify({ problems: [...(read?.problems ?? []), ...checks].slice(0, 4), notes: (read?.notes ?? []).slice(0, 4) })}`);
  const again = await write(fix ? { problems: [...(read?.problems ?? []), ...checks], notes: read?.notes ?? [] }
    : { problems: [], notes: [...read!.notes, ...(read!.lands ? [] : ["The last shot does not land: make the ending a clear, visible punchline."])], lock: plan.joke && plan.spine && read!.lands ? { laugh: `${plan.joke.technique.replace(/_/g, " ")}: ${plan.joke.gag}`, last_beat: plan.spine.last_beat } : null });
  const second = await readCold(d, input, again, user).catch(() => null);
  if (!fix && (!second || !second.clear)) { log(`[shorts] punch-up not kept: the second read could not follow it ${JSON.stringify({ problems: second?.problems.slice(0, 4) ?? [] })}`); return { ...plan, read: read!, rewrites: 1, punched: false }; }
  if (second && !second.clear) log(`[shorts] cold read: still not clear ${JSON.stringify({ problems: second.problems.slice(0, 4) })}`);
  return { ...again, ...(second ? { read: second } : {}), rewrites: 1, ...(fix ? {} : { punched: true }) };
}

/** The table read: someone who sees only the shots and hears only the lines, as a viewer does, retells the scene and
 *  names every moment they could not explain; then, as a room does, marks each line keep, cut or sharpen and says
 *  whether the last shot lands. Told the idea, they say whether its problem stayed the problem. */
export const COLD_READER = [
  "You watch a short cartoon scene for small children. You are given only what a viewer gets: the shots in order (what the picture shows) and the lines the characters say. Nothing else.",
  "First retell it plainly, as you would to a five-year-old: what the main character wants, and for each shot what happens and WHY it happens, naming what on screen or in the lines caused it.",
  "Then list in `problems` every moment a viewer could not explain from what came before it: something that happens for no visible reason, a goal that changes, magic or a coincidence that was never set up, an action whose purpose is not shown or said, a result that appears without being shown happening (a thing finished, moved or fixed off screen), an ending that does not come from what we saw, a setup too small to notice. Write each problem as one short sentence naming the shot. An empty list means it is easy to follow.",
  "Jokes a child gets are not problems: a silly excuse or boast that the picture shows is untrue, an exaggeration, a slapstick fall, a lucky bounce played for a laugh. Ordinary things a child accepts without being shown are not problems either (snow is deep, a drift is there, wind blows). Flag only what would leave a small viewer asking \"what happened?\" or \"why did that happen?\".",
  "Then the table read, as a comedy writers' room reads a script aloud: for each line (numbered in order) say `keep`, `cut` (it adds nothing, explains what the picture already shows, or slows the laugh) or `sharpen` (right idea, flat words), with a short note for cut and sharpen. Most lines in a good scene are `keep`; do not mark a line just to mark something. `lands` is true when the last shot is a clear payoff a child would laugh or cheer at; `laugh` is where you would laugh, in a few words, or \"nowhere\".",
  "Last, you are told the idea it was written from: `idea_kept` is false if the scene changed or reversed the idea's own problem.",
  "`clear` is true only when `problems` is empty and `idea_kept` is true (the table read's marks do not make it unclear).",
].join("\n");
export const COLD_SCHEMA = { type: "object", additionalProperties: false, required: ["retell", "problems", "lines", "lands", "laugh", "idea_kept", "clear"],
  properties: { retell: { type: "string" }, problems: { type: "array", items: { type: "string" } },
    lines: { type: "array", items: { type: "object", additionalProperties: false, required: ["n", "verdict", "note"], properties: { n: { type: "integer" }, verdict: { type: "string", enum: ["keep", "cut", "sharpen"] }, note: { type: "string" } } } },
    lands: { type: "boolean" }, laugh: { type: "string" }, idea_kept: { type: "boolean" }, clear: { type: "boolean" } } } as const;
export type ColdRead = { clear: boolean; problems: string[]; retell: string; /** the table read's cut and sharpen marks, one sentence each (absent before Dec 11 2026) */ notes: string[]; /** the last shot lands */ lands: boolean; /** where the reader would laugh */ laugh?: string };
export async function readCold(d: ShortsDeps, input: ShortsInput, plan: ShortsPlan, user: string | null): Promise<ColdRead> {
  const env = d.env ?? process.env, cast = castOf(input);
  // what the character is, as the prompt says it (its description's first clause, without "a")
  const who = (n: number) => cast[n - 1] ? `the ${cast[n - 1].describe.split(/[,.;]/)[0].trim().replace(/^(a|an|the)\s+/i, "").split(/\s+/).slice(0, 10).join(" ")}` : "a character";
  const out = await askModel(d, { model: env.STUDIO_CARTOON_READER_MODEL || "claude-sonnet-5-5", max_tokens: 8000, system: COLD_READER, output_config: { format: { type: "json_schema", schema: COLD_SCHEMA } },
    messages: [{ role: "user", content: [`The shots:\n${plan.shots.map((x, i) => `${i + 1}. ${x}`).join("\n")}`,
      plan.lines?.length ? `The lines, in order:\n${plan.lines.map((l, i) => `${i + 1}. ${who(l.who)}${l.shot ? ` (shot ${l.shot})` : ""} says "${l.text}"`).join("\n")}` : "Nobody speaks.",
      `The idea it was written from: ${input.idea}`].join("\n\n") }] }, "shorts_cold_read", user, { attempt_ms: 90_000 });
  const problems = (Array.isArray(out?.problems) ? out.problems : []).map((x: unknown) => words(String(x ?? ""), 240)).filter(Boolean).slice(0, 8);
  // only the lines that exist, the person's own lines are never marked (they are said as written)
  const notes = input.talk === "own" ? [] : (Array.isArray(out?.lines) ? out.lines : []).filter((x: any) => (x?.verdict === "cut" || x?.verdict === "sharpen") && plan.lines?.[Number(x?.n) - 1])
    .map((x: any) => `Line ${x.n} ("${plan.lines![Number(x.n) - 1].text}"): ${x.verdict}${x.note ? `, ${words(x.note, 200)}` : ""}.`).slice(0, 6);
  return { clear: out?.clear === true && out?.idea_kept === true && problems.length === 0, problems, retell: words(String(out?.retell ?? ""), 1200), notes, lands: out?.lands !== false, ...(out?.laugh ? { laugh: words(String(out.laugh), 200) } : {}) };
}

// ---------------------------------------------------------------------------------------------------
// The video prompt and the request
// ---------------------------------------------------------------------------------------------------
export const NO_TEXT = "No text, no captions, no subtitles, no logos and no watermarks anywhere on screen.";
/** With no format the person may have asked for a sign or a label, so only what is never wanted is ruled out. */
export const NO_CAPTIONS = "No captions, no subtitles, no logos and no watermarks.";
/** How the person's own pictures are pointed at: by number and by what each shows, never by a name. */
export function ownLine(refs: ShortsReference[], first = 1): string {
  if (!refs.length) return "";
  const list = refs.map((r, i) => `reference picture ${first + i} shows ${r.shows || "the person's own subject"}`).join("; ");
  // only the subject: the rest of a picture (its background, the props around it, a leash) came along into the first
  // live takes (BAKEOFF section 8)
  return `The person's own ${refs.length === 1 ? "picture is given as a reference" : "pictures are given as references"}: ${list}. Take only that main subject from each picture, and nothing else that is in the picture: not its background, not the things around it, not what holds it. The subject looks exactly as it does in its picture, in every shot: same face or shape, same colours, same markings.`;
}
/** A show's cast for the engine: each one pointed at by its picture and described, never named (a name gets drawn onto
 *  the character). Only the character is taken from its picture, as with the person's own pictures (RULES 28). */
export function castLine(cast: ShortsCast[]): string {
  if (!cast.length) return "";
  const list = cast.map((c, i) => `reference picture ${i + 1} is ${c.describe}`).join("; ");
  return `The ${cast.length === 1 ? "character is exactly the one in the reference picture" : "characters are exactly the ones in the reference pictures"}: ${list}. Take only the character from ${cast.length === 1 ? "the picture" : "each picture"}, not its background. ${cast.length === 1 ? "It looks" : "Each one looks"} exactly the same in every shot: same face, same shape, same colours, same clothes.`;
}
/** Added when the engine refused a take: its filters flag harmless original cartoons (BAKEOFF §4, Cliffhanger's lesson). */
export const RETAKE_NOTE = "Original characters in an original scene, invented for this video: not from any film, show, book, game or brand.";

/** The words sent to the engine. The saved character is described and pointed at, never named. */
/** How a show's scene meets its neighbours, for the prompt: `frames` = the engine is given the first (and last) frame
 *  itself; `reference` = the neighbours' frames follow the cast's pictures, starting at picture `from`. */
export type PromptJoin = { way: "frames" | "reference"; start: boolean; end: boolean; from?: number };
export function joinLine(j: PromptJoin | null | undefined): string {
  if (!j || (!j.start && !j.end)) return "";
  if (j.way === "frames") return `The video starts exactly on the given first frame${j.end ? " and ends exactly on the given last frame" : ""}: the same place, light, framing and characters as ${j.end ? "those pictures" : "that picture"}.`;
  let n = j.from ?? 1;
  return [j.start ? `Reference picture ${n++} is where this video starts: the first frame is exactly this picture, the same place, framing, light and poses.` : "",
    j.end ? `Reference picture ${n} is where it ends: the last frame is exactly this picture.` : ""].filter(Boolean).join(" ");
}
export function videoPrompt(input: ShortsInput, plan: ShortsPlan, o: { reference?: boolean; retake?: boolean; join?: PromptJoin | null; /** the picture number each reference audio is the voice of, in order */ voices?: number[] } = {}): string {
  const f = formatOf(input.format)!;
  const many = plan.shots.length > 1;
  // the kept character's picture goes first, the person's own pictures after it; a scene that starts on the frame before
  // it gets no pictures (the engine takes frames or pictures), so its cast are described
  const own = castOf(input).length ? (o.join?.way === "frames" ? `The characters: ${castOf(input).map((c) => c.describe).join(", and ")}. Each one looks exactly the same in every shot: same face, same clothes, same colours.` : castLine(castOf(input)))
    : ownLine(referencesOf(input), input.character && o.reference ? 2 : 1);
  const who = input.character ? (o.reference
    ? `The main character is exactly the one in the reference picture: ${input.character.describe}. It looks exactly the same in every shot: same face, same clothes, same colours.`
    : `The main character: ${input.character.describe}. It looks exactly the same in every shot: same clothes, same colours.`) : "";
  // the voice fix (STORY_PIPELINE_PLAN section 1): each line inside the shot it is said in, with its speaker's picture and
  // voice named there. With every line in one block after the shots, the engine guessed whose line was whose, and gave
  // Pip's only line to Finn's voice when Finn had spoken twice before it (episode 8, Dec 11 2026)
  const talks = !!plan.lines?.length && castOf(input).length > 0;
  const speaker = (n: number) => `the ${(castOf(input)[n - 1]?.describe.split(/[,.;]/)[0] ?? "character").trim().replace(/^(a|an|the)\s+/i, "")} (reference picture ${n})`;
  const inShots = talks && plan.lines!.every((l) => !!l.shot && l.shot >= 1 && l.shot <= plan.shots.length);
  const audioOf = (n: number) => (o.voices?.length ? o.voices.indexOf(n) + 1 : 0);
  const voiceOf = (n: number) => (audioOf(n) > 0 ? `, in the voice of reference audio ${audioOf(n)},` : "");
  const say = (l: { who: number; text: string }) => `${speaker(l.who).replace(/^the/, "The")}${voiceOf(l.who)} says aloud: "${l.text}"`;
  // one speaker per shot (ONE_SPEAKER); a shot that still has two (a person's own lines that turn more often than the shots
  // allow, or a second writing that kept it) cuts onto the one answering, so the engine never voices two in one take
  const said = (i: number) => {
    if (!inShots) return "";
    const ls = plan.lines!.filter((l) => l.shot === i + 1);
    return ls.map((l, k) => (k === 0 ? ` ${say(l)}.` : l.who === ls[k - 1].who ? ` Then ${speaker(l.who)}${voiceOf(l.who)} says aloud: "${l.text}".`
      : ` Hard cut to a close shot of ${speaker(l.who)}, who${voiceOf(l.who)} says aloud: "${l.text}".`)).join("");
  };
  const film = many ? `One short story told in ${plan.shots.length} shots with hard cuts between them. ${plan.shots.map((s, i) => `Shot ${i + 1}: ${s}${said(i)}`).join(" ")}`
    : `One continuous take${f.kind === "camera" && f.overlay ? " and the camera never moves" : ", no cuts"}. ${plan.shots[0]}${said(0)}`;
  const light = f.kind === "camera" && f.overlay ? (plan.night ? "Night: black-and-white infrared night vision." : "Daytime: slightly washed-out colour.") : "";
  const voices = talks && o.voices?.length ? `Their voices are the reference audio: ${o.voices.map((n, k) => `reference audio ${k + 1} is the voice of reference picture ${n}`).join("; ")}. Each one speaks in exactly that voice, every line.` : "";
  const dialogue = !talks ? "" : inShots ? "Only the lines written in the shots are spoken, each by its own speaker in that speaker's own voice, with exact lip sync; nobody else speaks."
    : `Dialogue, spoken aloud with exact lip sync; only these lines, and nobody else speaks: ${plan.lines!.map((l) => `${speaker(l.who)} says "${l.text}"`).join(" Then ")}.`;
  const sound = talks ? `Sound: ${plan.sound}, kept low under the voices.` : f.speech === "sung" ? `Sound: ${plan.sound}, sung by a warm, friendly voice: "${plan.lyrics}"`
    : f.speech === "reaction" ? `Sound: ${plan.sound}. Nobody in the frame speaks.` : f.speech === "free" ? `Sound: ${plan.sound}.` : `Sound: ${plan.sound}. Nobody speaks.`;
  // with no format the look is the writer's sentence, from the person's own words
  const look = f.kind === "free" ? plan.look ?? "" : f.look;
  return [look, aspectOf(input) === "16:9" ? "Wide 16:9 video." : "Vertical video.", light, who, own, voices, joinLine(o.join), film, dialogue, f.kind === "camera" ? "Completely realistic motion and physics." : "", sound, f.kind === "free" ? NO_CAPTIONS : NO_TEXT, o.retake ? RETAKE_NOTE : ""].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
}

/** Which model films it, and the body it is sent. A saved character always goes to the standard engine's reference mode. */
export function engineRequest(input: ShortsInput, prompt: string, reference: string | string[] | null, frames: { start: string; end?: string | null } | null = null, audio: string[] = []): { speed: ShortsSpeed; host: "hf" | "fal"; endpoint: string; body: Record<string, any>; usd: number } {
  // the kept character's picture and the person's own pictures, in the order the prompt numbers them
  const urls = (Array.isArray(reference) ? reference : reference ? [reference] : []).filter(Boolean), referenceUrl = urls.length > 0;
  const speed: ShortsSpeed = input.speed === "fast" && !referenceUrl ? "fast" : "standard", e = ENGINES[speed], usd = Math.round(input.seconds * e.usd_per_second * 10000) / 10000;
  if (speed === "fast") return { speed, host: "fal", endpoint: ENGINES.fast.text, usd, body: { prompt, duration: `${input.seconds}s`, resolution: "720p", generate_audio: true, aspect_ratio: "9:16" } };
  const base = { prompt, duration: input.seconds, resolution: "720p", aspect_ratio: aspectOf(input), generate_audio: true };
  // a show's scene that starts on the frame before it: same engine, same price, its frames in place of reference pictures
  if (frames?.start) return { speed: "standard", host: "hf", endpoint: ENGINES.standard.frames, usd: Math.round(input.seconds * ENGINES.standard.usd_per_second * 10000) / 10000, body: { ...base, image_url: frames.start, ...(frames.end ? { end_image_url: frames.end } : {}) } };
  if (referenceUrl) return { speed, host: "hf", endpoint: ENGINES.standard.reference, usd, body: { ...base, image_urls: urls, ...(audio.length ? { audio_urls: audio.slice(0, 5) } : {}) } };
  // "think first" is a setting of the text endpoint only; it goes out for the formats that ask for it (a fixed camera that drifted)
  return { speed, host: "hf", endpoint: ENGINES.standard.text, usd, body: formatOf(input.format)?.think ? { ...base, enable_thinking: true } : base };
}

/** The picture drawn once for a described character: full body on a plain background, in the format's own look. */
export function characterPrompt(f: ShortsFormat, describe: string): string {
  const look = f.id === "anime" ? "Character sheet in hand-drawn 2D Japanese anime style, cel shading, bold line work" : "Character sheet for a children's 3D animated feature film, glossy feature-animation style, big expressive eyes, soft studio light";
  return `${look}, plain light grey background. One character, full body, front view, standing: ${describe}. No text, no labels, no logos.`;
}
export const characterBody = (prompt: string) => ({ prompt, image_size: { width: 1024, height: 1024 }, num_images: 1, output_format: "jpeg", enable_safety_checker: true, watermark: false, sync_mode: false });

// ---------------------------------------------------------------------------------------------------
// Our overlay for the camera formats (drawn after the render, never by the model)
// ---------------------------------------------------------------------------------------------------
const pad = (n: number) => String(n).padStart(2, "0");
const at = (s: number) => { const v = Math.floor(s * 100 + 1e-6) / 100, m = Math.floor(v / 60), r = v - m * 60; return `0:${pad(m)}:${r.toFixed(2).padStart(5, "0")}`; };
/** The camera's HUD as an ASS file on a 1080x1920 canvas: a recording dot, the place, and a clock that ticks once a
 *  second. `start` is the wall time on the first frame (the caller sets a night or a day time). */
export function cameraOverlayAss(kind: "cctv" | "doorbell", seconds: number, start: Date, place: string): string {
  const ev: string[] = [], end = at(seconds), spot = place.replace(/[{}\\]/g, "") || (kind === "doorbell" ? "FRONT DOOR" : "CAM 01");
  if (kind === "cctv") ev.push(`Dialogue: 1,${at(0)},${end},Rec,,0,0,0,,{\\an7\\pos(60,64)}{\\c&H2828EB&}●{\\c&HFFFFFF&} REC`, `Dialogue: 1,${at(0)},${end},Small,,0,0,0,,{\\an9\\pos(1020,68)}CAM 01  ${spot}`);
  else ev.push(`Dialogue: 1,${at(0)},${end},Small,,0,0,0,,{\\an7\\pos(48,64)}{\\c&H2828EB&}●{\\c&HFFFFFF&} ${spot}`);
  for (let k = 0; k < seconds - 0.01 && k < 120; k++) {
    const d = new Date(start.getTime() + k * 1000);
    const text = kind === "cctv" ? `${pad(d.getMonth() + 1)}/${pad(d.getDate())}/${d.getFullYear()}  ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}  ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    ev.push(`Dialogue: 1,${at(k)},${at(Math.min(seconds, k + 1))},Clock,,0,0,0,,${kind === "cctv" ? "{\\an1\\pos(60,1860)}" : "{\\an9\\pos(1032,64)}"}${text}`);
  }
  return ["[Script Info]", "ScriptType: v4.00+", "PlayResX: 1080", "PlayResY: 1920", "WrapStyle: 2", "ScaledBorderAndShadow: yes", "",
    "[V4+ Styles]", "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    "Style: Rec,Space Mono,40,&H00FFFFFF,&H00FFFFFF,&H80000000,&H00000000,-1,0,0,0,100,100,0,0,1,2,0,7,0,0,0,1",
    "Style: Small,Space Mono,34,&H00FFFFFF,&H00FFFFFF,&H80000000,&H00000000,-1,0,0,0,100,100,0,0,1,2,0,7,0,0,0,1",
    "Style: Clock,Space Mono,36,&H00FFFFFF,&H00FFFFFF,&H80000000,&H00000000,-1,0,0,0,100,100,0,0,1,2,0,7,0,0,0,1", "",
    "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text", ...ev, ""].join("\n");
}
/** The wall time on the first frame: 2:13 at night, 14:14 by day, on the day the Short is made. */
export function cameraClockStart(now: Date, night: boolean): Date { const d = new Date(now); if (night) d.setHours(2, 13, 52, 0); else d.setHours(14, 14, 18, 0); return d; }

// ---------------------------------------------------------------------------------------------------
// The check of what came back
// ---------------------------------------------------------------------------------------------------
export type ShortsVerdict = { ok: boolean; /** why not, in a word */ why: "format" | "character" | "text" | "speech" | "lines" | null; note: string };
export const CHECK_SYSTEM = [
  "You check a generated short video from a few of its frames, in order. You answer with the form only. Be fair: fail only what a viewer would plainly notice.",
  "`format_ok` is false only when the frames clearly do not look like the format described (for example live action where animation was asked for, or the other way round).",
  "`character_ok` is asked only when a reference picture comes first: false only when the main character in the frames is plainly a different character from the picture (a different kind of creature or person, different clothes or different main colours), in any frame where it appears. Small differences of pose, light and angle are fine. With no reference picture answer true.",
  "`stray_text` is true only when readable words, letters or a name are drawn in the picture where they do not belong (on a character, floating, as a caption or a logo). Ordinary unreadable background marks do not count.",
  "`note` says in a few words what you saw that decided it, or is empty.",
].join("\n");
export const CHECK_SCHEMA = { type: "object", additionalProperties: false, required: ["format_ok", "character_ok", "stray_text", "note"],
  properties: { format_ok: { type: "boolean" }, character_ok: { type: "boolean" }, stray_text: { type: "boolean" }, note: { type: "string" } } } as const;

/** The check's answer as a verdict. */
export function verdictOf(raw: any, hasReference: boolean, o: { /** words in the picture count against it (not with no format: the person may have asked for a sign) */ text?: boolean } = {}): ShortsVerdict {
  const note = words(raw?.note, 200);
  if (raw?.format_ok === false) return { ok: false, why: "format", note };
  if (hasReference && raw?.character_ok === false) return { ok: false, why: "character", note };
  if (o.text !== false && raw?.stray_text === true) return { ok: false, why: "text", note };
  return { ok: true, why: null, note };
}
/** Heard words against what the format should carry: a silent format with a spoken sentence fails; a reaction format
 *  may carry a few words; a sung format is not judged here. Sound events in brackets are not words. */
export function speechVerdict(f: ShortsFormat, heard: string): ShortsVerdict | null {
  if (f.speech === "sung" || f.speech === "free") return null;
  const said = heard.replace(/\[[^\]]*\]|\([^)]*\)/g, " ").split(/\s+/).filter((w) => /[a-zA-Z]{2,}/.test(w));
  const limit = f.speech === "reaction" ? 8 : 2;
  return said.length > limit ? { ok: false, why: "speech", note: `${said.length} spoken words: ${said.slice(0, 8).join(" ")}` } : null;
}

/** A take with lines, by ear: most of the words written must be heard (the engine may drop one; it must not drop a line). */
export function linesVerdict(lines: Array<{ text: string }>, heard: string): ShortsVerdict | null {
  const norm = (t: string) => t.toLowerCase().replace(/\[[^\]]*\]|\([^)]*\)/g, " ").replace(/[^a-z0-9' ]/g, " ").split(/\s+/).filter(Boolean);
  const want = norm(lines.map((l) => l.text).join(" ")), got = new Set(norm(heard));
  if (!want.length) return null;
  const hit = want.filter((w) => got.has(w)).length;
  return hit / want.length < 0.6 ? { ok: false, why: "lines", note: `${hit} of ${want.length} words of the lines heard` } : null;
}

/** The look at the frames. `frames` are JPEGs in order; `reference` is the saved character's picture when there is one. */
export async function checkFrames(d: ShortsDeps, input: ShortsInput, frames: Buffer[], reference: Buffer | Buffer[] | null, user: string | null, o: { /** with no format: the look the writer chose */ look?: string } = {}): Promise<ShortsVerdict> {
  const env = d.env ?? process.env, f = formatOf(input.format)!;
  // with no format there is no format to miss: the frames are held against what the person asked for
  const asked = f.kind === "free" ? `No format was chosen. What was asked for: ${input.idea}${o.look ? ` The look: ${o.look}` : ""} Answer format_ok false only when the frames plainly show something else, or nothing recognisable.` : `The format asked for: ${f.name}. ${f.look}`;
  const img = (b: Buffer) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: b.toString("base64") } });
  const refs = Array.isArray(reference) ? reference : reference ? [reference] : [];
  const out = await askModel(d, { model: env.STUDIO_SHORTS_CHECK_MODEL || "claude-sonnet-5-5", max_tokens: 400, system: CHECK_SYSTEM,
    output_config: { format: { type: "json_schema", schema: CHECK_SCHEMA } },
    messages: [{ role: "user", content: [
      ...(refs.length === 1 ? [{ type: "text", text: "The reference picture of the main character:" }, img(refs[0])] : refs.length ? [{ type: "text", text: "The reference pictures of the characters, in order. character_ok is true when every one of them that appears in the frames is the same character as its picture:" }, ...refs.map(img)] : []),
      { type: "text", text: `${asked}${input.character ? ` The main character: ${input.character.describe}.` : ""}${castOf(input).length ? ` The characters: ${castOf(input).map((c, i) => `${i + 1}. ${c.describe}`).join("; ")}.` : ""} The frames of the video, in order:` },
      ...frames.map(img),
    ] }] }, "shorts_check", user, { attempt_ms: 60_000 });
  return verdictOf(out, refs.length > 0, { text: f.kind !== "free" });
}

// ---------------------------------------------------------------------------------------------------
// What the page is told
// ---------------------------------------------------------------------------------------------------
/** The formats, the prices of every length and the engines, for the page (nothing the writer is told). */
export function shortsConfig(floor: number) {
  return {
    name: "AI Shorts",
    limits: SHORTS_LIMITS,
    engines: { standard: { name: ENGINES.standard.name, minutes: ENGINES.standard.minutes }, fast: { name: ENGINES.fast.name, minutes: ENGINES.fast.minutes, max_seconds: ENGINES.fast.max_seconds } },
    character_credits: creditsForCost(CHARACTER_USD, floor),
    // a Short with no format, and the person's own pictures (owner, Dec 10 2026). Who is offered them is decided where
    // the viewer is known (studio-shorts-run.ts configFor): admins until STUDIO_SHORTS_OWN opens them
    free: { id: FREE_FORMAT.id, name: FREE_FORMAT.name, line: FREE_FORMAT.line, lengths: FREE_FORMAT.lengths, label: FREE_FORMAT.label, label_note: LABEL_NOTE[FREE_FORMAT.label], ideas: FREE_FORMAT.ideas,
      prices: FREE_FORMAT.lengths.map((s) => ({ seconds: s, credits: shortsCredits(s, floor), with_new_character: null })) },
    references: { max: OWN_LIMITS.max, kinds: [...OWN_LIMITS.kinds], max_mb: Math.round(OWN_LIMITS.max_bytes / 1024 / 1024), note: "A photo of a person must be of an adult who agreed to appear.",
      // what the first live test showed, said before anyone spends on it (BAKEOFF section 8)
      works: "A pet, a product, a character you drew or a place stays looking like itself. A person's face may not come out the same yet." },
    formats: SHORTS_FORMATS.map((f) => ({ id: f.id, name: f.name, line: f.line, kind: f.kind, lengths: f.lengths, characters: f.characters, /** takes the person's own pictures */ pictures: takesPictures(f), fast: f.fast, label: f.label, label_note: LABEL_NOTE[f.label], ideas: f.ideas,
      prices: f.lengths.map((s) => ({ seconds: s, credits: shortsCredits(s, floor), with_new_character: f.characters ? shortsCredits(s, floor, { newCharacter: true }) : null })) })),
  };
}
