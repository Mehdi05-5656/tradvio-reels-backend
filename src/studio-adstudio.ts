// One Take, first named Brand Studio (the "Ad Studio" thread; the name is text only: routes, tables and switches keep "brand" / "adstudio"; record and contract: docs/ad-studio/BUILD.md in the tradvio-ops repo).
// A person makes a film for a BRAND: a one-take product shot (10 or 15 s) or a launch film (30 or 45 s), realistic,
// from a free storyboard, with ONE priced order. This file has no database in it: the switches, the formats, the
// prices (from the proofs' measured costs, docs/ad-studio/PROOFS.md), the screen, the director's rules for ad shapes,
// the checks on its answer, the cold read, and storyboard edits. Routes and the order: studio-adstudio-routes.ts.
// The film itself is made on the Kage Motion worker (worker/adstudio: Anime Studio's chain with a realistic look, the
// product pictured and checked in every take, one-takes filmed toward a planned last frame, titles drawn by us).
// Off until STUDIO_ADSTUDIO_ENABLED; admins only until STUDIO_ADSTUDIO_OPEN. NOT proven live (Dec 16 2026).
import { askDirector } from "./studio-anime-director.js";
import { PART_KINDS, SET_SCHEMA, setOk } from "./studio-anime-art.js";
import { askModel, ShortsError, type ShortsDeps } from "./studio-shorts.js";
import { referenceWords, type AdReference } from "./studio-adstudio-reference.js";
import { SPECS_RULE } from "./studio-adstudio-specs.js";
import { creditsForCost } from "./studio-pricing.js";

type Env = Record<string, string | undefined>;
const on = (v: unknown, open = false) => (open ? /^(1|true|yes|on|open)$/i : /^(1|true|yes|on)$/i).test(String(v ?? ""));
export const adstudioEnabled = (env: Env = process.env) => on(env.STUDIO_ADSTUDIO_ENABLED) && !!env.HIGGSFIELD_API_KEY && !!env.ANTHROPIC_API_KEY;
export const adstudioOpen = (env: Env = process.env) => on(env.STUDIO_ADSTUDIO_OPEN, true);
/** The guided route (docs/ad-studio/REALISM_RND.md, Dec 16 2026): a Best one-take is planned as a camera path and filmed
 *  from a moving greybox at true 720p. Off until the owner sets it: with it off nothing about a film or a price changes. */
export const adGuideOn = (env: Env = process.env) => adGuideRes(env) !== null;
/** The resolution a guided take is filmed, checked and delivered at: STUDIO_ADSTUDIO_GUIDE=480p for the cheaper one,
 *  any other "on" value for 720p. One take: what is checked is what is delivered (the first build drafted at 480p and
 *  generated again at 720p; that second take was another performance, with two labels on the product: Dec 17 2026). */
/** How many takes a guided film makes to choose from (STUDIO_ADSTUDIO_GUIDE_TAKES, 1 to 4; two unless set: the owner's pick, Dec 17 2026, 720p x 2): each is
 *  checked, the best is finished, and the person may have another finished instead. */
export function adGuideTakes(env: Env = process.env): number { const n = Math.round(Number(env.STUDIO_ADSTUDIO_GUIDE_TAKES)); return n >= 1 && n <= 4 ? n : 2; }
export function adGuideRes(env: Env = process.env): "480p" | "720p" | null { const v = String(env.STUDIO_ADSTUDIO_GUIDE ?? "").trim().toLowerCase(); return v === "480p" ? "480p" : v === "720p" || on(v) ? "720p" : null; }
export const adGuided = (format: unknown, tier: unknown, env: Env = process.env) => format === "one_take" && tier === "best" && adGuideOn(env);
/** A format that is not being made yet. The launch film waits behind `STUDIO_ADSTUDIO_LAUNCH_FILM` (owner, Dec 16 2026:
 *  "one-take first"; the first real launch films cost more than their price assumes and took 43 minutes,
 *  docs/ad-studio/LOCAL_CHECK.md). It stays on the page, marked as opening soon; writing or filming one is refused. */
export const adFormatOpen = (format: string, env: Env = process.env) => format !== "launch_film" || on(env.STUDIO_ADSTUDIO_LAUNCH_FILM);

// ---------------------------------------------------------------------------------------------------
// Formats, looks, shapes
// ---------------------------------------------------------------------------------------------------
export type AdFormat = "one_take" | "launch_film";
export type AdTier = "standard" | "best";
export type AdShape = "16:9" | "9:16";
export const AD_FORMATS = [
  { id: "one_take" as const, name: "One-take product shot", line: "One continuous camera move that finds your product and ends with it in use.", seconds: [10, 15] },
  { id: "launch_film" as const, name: "Launch film", line: "A short story that sells: a few shots, your product carried through, the payoff held.", seconds: [30, 45] },
];
/** The looks: the ids the worker knows (worker/adstudio/job.ts LOOKS). */
export const AD_LOOKS = [
  { id: "commercial", name: "Clean commercial", line: "Bright, steady, premium." },
  { id: "handheld", name: "Handheld", line: "Natural light, a camera that breathes." },
  { id: "fpv", name: "FPV", line: "One fast flowing move." },
  { id: "period", name: "Period film", line: "Warm grain, practical light." },
];
export const adFormat = (id: unknown) => AD_FORMATS.find((f) => f.id === id) ?? null;
export const adLook = (id: unknown) => AD_LOOKS.find((l) => l.id === id) ?? AD_LOOKS[0];
export const adShape = (v: unknown): AdShape => (v === "16:9" ? "16:9" : "9:16"); // upright first (owner, Dec 10 2026)

// ---------------------------------------------------------------------------------------------------
// Prices: our cost from the proofs' measured rates, credits at the 50 % floor
// ---------------------------------------------------------------------------------------------------
/** Our cost in USD. Measured Dec 16 2026 (docs/ad-studio/PROOFS.md): a 30 s standard launch film cost $2.43 with one
 *  retake in five takes and no director; ten-second Kling 4.5 drafts $0.49; a true-1080p finish $0.197 a second. */
export const AD_RATES = {
  draft: 0.049,         // $/s, Kling 4.5 Preview 480p draft (Higgsfield rate card, Dec 16 2026)
  finalize: 0.197,      // $/s, the same take at 1080p (best)
  upscale: 0.0072,      // $/s, the draft made sharper (standard)
  retake: 1.3,          // draft seconds made per second kept (Anime's five live shorts; proof B was 1.23)
  picture: 0.03,        // one painted frame (Seedream 5.5)
  picture_check: 0.012, // its check
  drift_call: 0.06,     // one check of up to 12 frames of a take
  take_seconds: 6,      // what one start picture covers in a launch film
  places: 0.09,         // up to three places painted once
  sound: 0.0062,        // $/s: music, voice-over, speech removal, the worker's time (proof B: $0.19 for 30 s)
  writing: 0.35,        // the director (up to three answers since Dec 18 2026: measured $0.15 to $0.58 a storyboard on the Bloom test), its rewrite and the cold read
  guide_480: 0.1387,    // $/s, Seedance 2.5 with a guide video at 480p (Higgsfield rate card, read Dec 16 2026)
  guide_720: 0.3264,    // $/s, the same at true 720p (measured: $3.264 for 10 s, the realism R&D)
  action_sound: 0.015,  // $/s, a guided take's sound made from its picture (Mirelo SFX 2.0 list price; Bloom test Dec 18 2026: $0.225 for 15 s)
  moment: 0.15,         // a guided film: the product's opening found on the film (two checks, $0.12) and its own sound laid there (Bloom test Dec 18 2026)
};
export type AdGuide = boolean | "480p" | "720p" | null;
export function adFilmUsd(format: AdFormat, tier: AdTier, seconds: number, o: { /** the guided route's resolution (adGuideRes); true is 720p */ guide?: AdGuide; /** takes made to choose from (adGuideTakes); 1 when not given */ takes?: number } = {}): number {
  const R = AD_RATES, s = seconds, finish = (tier === "best" ? R.finalize : R.upscale) * s;
  if (format === "one_take" && tier === "best" && o.guide) { // takes from the greybox at the delivery resolution, each checked, the best made 1080p
    const rate = o.guide === "480p" ? R.guide_480 : R.guide_720, n = Math.min(4, Math.max(1, Math.round(o.takes ?? 1)));
    // (one take: a retake in 3 of 10; several: a take found wrong is replaced by the next best, already made)
    const made = n > 1 ? n : R.retake, checks = Math.ceil(s / 12) * R.drift_call * (n > 1 ? n + 1 : R.retake);
    return rate * made * s + 2 * R.retake * (R.picture + R.picture_check) + checks + R.upscale * s + (R.sound + R.action_sound) * s + R.writing + R.moment;
  }
  if (format === "one_take") // one take, a painted first and last frame, a check for every 12 s
    return R.draft * R.retake * s + 2 * R.retake * (R.picture + R.picture_check) + Math.ceil(s / 12) * R.drift_call * R.retake + finish + R.sound * s + R.writing;
  const takes = s / R.take_seconds;
  return R.draft * R.retake * s + takes * R.retake * (R.picture + R.picture_check + R.drift_call) + R.places + finish + R.sound * s + R.writing;
}
export const adFilmCredits = (format: AdFormat, tier: AdTier, seconds: number, floor: number, o: { guide?: AdGuide; takes?: number } = {}) => creditsForCost(adFilmUsd(format, tier, seconds, o), floor);
/** Our cost of finishing ANOTHER take of a film that is already made (the take exists: nothing is filmed again). */
export const adTakeUsd = (seconds: number) => { const R = AD_RATES; return 2 * (R.picture + R.picture_check) + Math.ceil(seconds / 12) * R.drift_call + R.upscale * seconds + (R.sound + R.action_sound) * seconds; };
export const adTakeCredits = (seconds: number, floor: number) => creditsForCost(adTakeUsd(seconds), floor);
/** Every price the page shows: format x length x tier. */
export function adPrices(floor: number, o: { guide?: AdGuide; takes?: number } = {}) {
  return Object.fromEntries(AD_FORMATS.map((f) => [f.id, Object.fromEntries(f.seconds.map((s) => [s, { standard: adFilmCredits(f.id, "standard", s, floor, o), best: adFilmCredits(f.id, "best", s, floor, o) }]))]));
}

// ---------------------------------------------------------------------------------------------------
// The screen: refused before anything is written or charged; and the rules shown beside a storyboard
// ---------------------------------------------------------------------------------------------------
export const words = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
/** Brands that are not the person's to film (a small list of the most copied; the director is told the rule too). The
 *  person's own brand name is never refused: they confirm it is theirs when they make the brand. */
export const NOT_OURS_BRANDS = ["nike", "adidas", "coca[- ]?cola", "pepsi", "apple", "iphone", "samsung", "mcdonald'?s", "starbucks", "tesla", "disney", "marvel", "pixar", "netflix", "amazon", "google", "microsoft", "red ?bull", "gucci", "louis vuitton",
  "chanel", "rolex", "ferrari", "lamborghini", "porsche", "bmw", "mercedes", "lego", "nintendo", "playstation", "xbox", "tiktok", "instagram", "facebook", "youtube", "spotify", "uber", "airbnb", "ikea", "zara", "h&m", "sephora", "dyson", "stanley", "yeti"];
const HARM = /\b(kill|murder|suicide|self[- ]harm|rape|sexual|nude|naked|porn|drugs?|cocaine|heroin|weapon|gun|bomb|terror|nazi|racis[tm])\b/i;
const MINOR = /\b(child|children|kid|kids|baby|babies|toddler|infant|teen|teenager|schoolgirl|schoolboy|minor)s?\b/i;
const PERSON = /\b(celebrit(y|ies)|famous (actor|actress|singer|athlete|person)|president|prime minister|look[- ]?alike|lookalike|impersonat\w+)\b/i;
/** A refusal in plain words, or null. `own`: the brand's own name (always allowed). */
export function screenAdText(text: string, own = ""): string | null {
  const t = ` ${text.toLowerCase()} `, mine = own.toLowerCase();
  if (HARM.test(t)) return "That is not something One Take films.";
  if (MINOR.test(t)) return "One Take does not put children in films. Show the product with adults, hands, or on its own.";
  if (PERSON.test(t)) return "One Take films made-up presenters only, never a real or famous person.";
  const other = NOT_OURS_BRANDS.find((b) => new RegExp(`(^|[^a-z0-9])${b}([^a-z0-9]|$)`, "i").test(t) && !new RegExp(b, "i").test(mine));
  if (other) return "A film can show your own brand only. Take the other brand's name out.";
  return null;
}
/** What another brand's STYLE is, in plain words: a film can be made in a brand's style without that brand being in it.
 *  Owner's Bloom test (Dec 18 2026): "an insane RED BULL style commercial" was refused ("A film can show your own brand
 *  only"), though the person only wanted the style. */
const STYLE_OF: Record<string, string> = { "red ?bull": "high-octane extreme-sports", nike: "bold, gritty athletic", adidas: "bold street-athletic", apple: "minimal, premium product",
  "coca[- ]?cola": "warm, feel-good summer", pepsi: "loud, bright pop", samsung: "sleek tech", gucci: "lavish high-fashion", "louis vuitton": "lavish high-fashion", chanel: "elegant luxury",
  rolex: "prestige luxury", ferrari: "high-speed supercar", lamborghini: "high-speed supercar", porsche: "precision supercar", bmw: "precision driving", mercedes: "polished luxury", tesla: "clean futuristic",
  disney: "magical family", marvel: "superhero blockbuster", pixar: "warm animated-feel", netflix: "cinematic streaming-trailer", lego: "playful build", nintendo: "playful game", playstation: "epic game-trailer",
  xbox: "epic game-trailer", dyson: "engineered close-up", stanley: "rugged outdoor", yeti: "rugged outdoor", ikea: "bright home", zara: "clean fashion", sephora: "glossy beauty", starbucks: "cosy coffee-shop", spotify: "music-video" };
const STYLE_WORDS = "(?:style|styled|esque|ish|like|vibes?|feel|energy|look|aesthetic|type)";
/** Another brand named only as a style ("Red Bull-style", "in the style of Nike", "like an Apple ad", "Gucci vibes"):
 *  the name is replaced by what the style is, so the director never sees it; `styles` says which were. Anything else
 *  that names another brand still goes to screenAdText and is refused. */
export function styleOnly(text: string, own = ""): { text: string; styles: string[] } {
  let t = String(text ?? ""); const styles: string[] = [], mine = own.toLowerCase();
  for (const b of NOT_OURS_BRANDS) {
    if (new RegExp(b, "i").test(mine)) continue;
    const desc = Object.entries(STYLE_OF).find(([k]) => k === b)?.[1] ?? "big-brand", name = `(?:an? |the )?${b}(?:'s)?`, kind = "(?:ads?|adverts?|commercials?|spots?|videos?|films?|campaigns?|marketing)";
    const forms: Array<[RegExp, string]> = [
      [new RegExp(`\\b(?:in|with) the (?:style|spirit|vibe|energy|feel|look) of ${name}(?: ${kind})?`, "gi"), `in a ${desc} style`],
      [new RegExp(`\\b(?:just )?like ${name} ${kind}`, "gi"), `like a ${desc} ad`],
      [new RegExp(`\\b${b} ${kind}[- ]${STYLE_WORDS}\\b`, "gi"), `${desc}-style`],
      [new RegExp(`\\b${b}[- ]${STYLE_WORDS}\\b`, "gi"), `${desc}-style`],
      [new RegExp(`\\b${b} ${kind}\\b(?= (?:but|for|of|about|with|style)\\b)`, "gi"), `${desc} ad`],
    ];
    for (const [re, to] of forms) if (re.test(t)) { t = t.replace(re, to); const shown = (b.match(/[a-z]+/gi) ?? []).join(" "); if (!styles.includes(shown)) styles.push(shown); }
  }
  return { text: t, styles };
}
export const styleNote = (styles: string[]) => (styles.length ? `You asked for the style of ${styles.map((s) => s.replace(/\b\w/g, (c) => c.toUpperCase())).join(" and ")}: the film is made in that style and never shows that brand.` : "");
/** Claims an ad platform or the FTC asks proof for: shown beside the storyboard, never a block (owner: inform, don't block). */
const CLAIMS: Array<[RegExp, string]> = [
  [/\b(before (and|&) after|before\/after)\b/i, "Before-and-after results need proof on TikTok and Meta."],
  [/\b(cures?|heals?|treats?|clinically|doctor[- ]recommended|medical|weight[- ]loss|lose \d+ ?(lb|lbs|kg|pounds))\b/i, "Health claims need proof and are restricted on most ad platforms."],
  [/\b(guaranteed?|risk[- ]free|100 ?%|#1|number one|best in the world|make \$?\d|earn \$?\d|get rich)\b/i, "Guarantees, rankings and earnings claims need proof you can show."],
  [/\b(i bought|i tried|i used|changed my life|my review|as a customer)\b/i, "A made-up presenter cannot give a personal testimonial (FTC rule on fake reviews). They can show and explain."],
];
export const claimNotes = (text: string) => CLAIMS.filter(([re]) => re.test(text)).map(([, note]) => note);
/** Words that open the product or use it up. Every take is checked against the product's photo (shape, lid or cap,
 *  label), so a storyboard that takes the lid off is filmed against its own check. First live storyboard, Dec 16 2026:
 *  "twists off its cream lid ... takes a slow sip ... the detached cream lid stays in her other hand" (shots 3 and 4). */
const OPENS = /\b(twist(?:s|ed|ing)? (?:it )?(?:off|open)|unscrew\w*|uncap\w*|unseal\w*|uncork\w*|pop(?:s|ped|ping)? (?:it )?(?:open|off|the (?:lid|cap|top|tab|cork))|crack(?:s|ed|ing)? (?:it )?open|(?:lid|cap|cork|stopper) (?:comes |is |are |stays )?(?:off|removed|detached)|(?:removes?|removing|lifts? off|lifting off|takes? off|taking off|pulls? off|pulling off|flips? (?:open|up)|flipping (?:open|up)) (?:its|the|his|her) (?:[\w-]+ ){0,2}(?:lid|cap|top|cork|stopper)|detached (?:[\w-]+ ){0,2}(?:lid|cap)|pour(?:s|ed|ing)? (?:it|out|from|into|a|the|some)\b|sip(?:s|ped|ping)?|drink(?:s|ing)? (?:from|it|deeply)|(?:she|he|they|and) drinks?\b|takes? a (?:[\w-]+ )?(?:drink|gulp|swig|bite)|gulp\w*|swallow\w*|bit(?:e|es) |biting into|eat(?:s|ing)\b|unwrap\w*|peel(?:s|ed|ing)? (?:off|back|open|away) (?:the|its) (?:[\w-]+ ){0,2}(?:lid|seal|wrapper|label|foil|film)|tear(?:s|ing)? (?:it )?open|squeez\w* (?:out|the|it|some)\b|spill\w*|open(?:s|ed|ing)? (?:it\b|its\b|(?:her|his|their)\b(?! (?:eyes?|mouth|lips?|hands?|arms?|fingers?|fist|palm|jacket|coat|shirt|collar|stance|shoulders?|chest)\b))|open(?:s|ed|ing)? the (?:(?!with |and |to |for |of |on |in )[\w-]+ ){0,3}(?:bottle|can|jar|box|tube|flask|pack|packet|bag|pouch|tin|carton|lid|cap|case|jug|cup))/i;
/** people, light or sound that pour somewhere are nobody pouring the product ("commuters pouring out of the doors") */
const THING_POURS = /\b(?:crowds?|people|commuters?|passengers?|shoppers?|fans|light|sunlight|daylight|sound|noise|music|voices?|rain|steam|smoke|mist|fog)\s+(?:(?:is|are|comes?|keeps?|still)\s+)?pour(?:s|ed|ing)?\s+(?:out|from|into|in|through|across|down|over|past)\b(?:\s+of)?/gi;
export const opensProduct = (text: string) => OPENS.test(String(text).replace(THING_POURS, ""));
/** Said beside the storyboard, never a block: the shots that open the product or use it up. */
export const productNotes = (shots: Array<{ products: string[]; action: string }>): string[] => {
  const n = shots.map((x, i) => (x.products.length && opensProduct(x.action) ? i + 1 : 0)).filter(Boolean);
  return n.length ? [`Shot ${n.length > 1 ? `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}` : n[0]} open${n.length > 1 ? "" : "s"} or use${n.length > 1 ? "" : "s"} up your product. Every take is checked against its photo, so an opened product can come out different or be filmed twice. To keep it as in the photo, change the shot's words.`] : [];
};

/** Where a one-take's product stands in its START camera's view, from the 3D layout: `x` and `y` are its centre across
 *  and up the frame (0 the middle, 1 the edge), `tall` its height as a share of the frame's height, `ahead` false when
 *  it is behind the camera. A one-take is filmed from one start picture to one end picture: what the start picture does
 *  not show, the video engine draws from the words alone until the camera reaches it. First live film, Dec 16 2026
 *  ("The Last Mile", job 807a0a78): the bottle stood just above the start view (y 1.10) and was drawn tall and thin for
 *  two seconds; the local film whose can was in the start view (x -0.57, y 0.01, 4.4 % tall) kept its shape all film. */
export function productInStartView(set: any, shape: AdShape, /** another camera than the layout's "start" (a key of the camera path) */ from?: { pos: unknown; look: unknown; fov: unknown }): { ahead: boolean; x: number; y: number; tall: number } | null {
  const cam = from ?? (Array.isArray(set?.cameras) ? set.cameras : []).find((c: any) => String(c?.id).toLowerCase() === "start"), part = (Array.isArray(set?.parts) ? set.parts : []).find((p: any) => /product/i.test(String(p?.label)));
  const v3 = (a: any) => (Array.isArray(a) && a.length >= 3 && a.slice(0, 3).every((n: any) => Number.isFinite(Number(n))) ? (a.slice(0, 3).map(Number) as [number, number, number]) : null);
  const pos = v3(cam?.pos), look = v3(cam?.look), at = v3(part?.at), size = v3(part?.size), fov = Number(cam?.fov);
  if (!pos || !look || !at || !size || !(fov > 1 && fov < 170)) return null;
  const sub = (a: number[], b: number[]) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const unit = (a: number[]) => { const n = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / n, a[1] / n, a[2] / n]; }, cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  // (the layout is drawn with a three.js camera: `fov` is the vertical angle, y is up)
  const f = unit(sub(look, pos)), r = unit(cross(f, [0, 1, 0])), u = cross(r, f), d = sub([at[0], at[1] + size[1] / 2, at[2]], pos);
  const z = dot(d, f), tv = Math.tan((fov * Math.PI) / 360), th = tv * (shape === "9:16" ? 9 / 16 : 16 / 9);
  if (!(z > 0.05)) return { ahead: false, x: 0, y: 0, tall: 0 };
  return { ahead: true, x: Math.round((dot(d, r) / z / th) * 100) / 100, y: Math.round((dot(d, u) / z / tv) * 100) / 100, tall: Math.round((size[1] / (2 * z * tv)) * 1000) / 1000 };
}
/** In view: inside the frame with a margin, and at least this share of its height (the one film measured held at 4.4 %). */
export const START_VIEW = { edge: 0.9, tall: 0.035 };
/** Why a one-take's product is not in its first frame, in words for the director; "" when it is. */
export function unseenAtStart(set: any, shape: AdShape, first: { products: string[] } | undefined, /** the guided route: the greybox carries the product, so it may be tiny at the start */ guided = false): string {
  if (!first?.products.length) return "the first beat does not list the product in `products`";
  const v = productInStartView(set, shape); if (!v) return "";
  if (!v.ahead) return "the layout's product part is behind the start camera";
  if (Math.abs(v.x) > START_VIEW.edge || Math.abs(v.y) > START_VIEW.edge) return `the layout's product part is outside the start camera's view (${Math.abs(v.y) > START_VIEW.edge ? (v.y > 0 ? "above the top edge" : "below the bottom edge") : v.x > 0 ? "past the right edge" : "past the left edge"})`;
  if (!guided && v.tall < START_VIEW.tall) return `the layout's product part is too small in the start camera's view (${Math.round(v.tall * 1000) / 10} % of the frame's height; at least 5 %)`;
  return "";
}
/** Said beside the storyboard, never a block: a one-take whose product is not in its first frame. */
export const SIGHT_NOTE = "Your product is not in view when this shot begins. Until the camera reaches it the film has to draw it from words, so its shape can come out different for a moment. A new storyboard usually puts it in view from the start.";
export const sightNotes = (o: { one_take?: unknown; places: AdPlace[]; scenes: AdScene[] }, shape: AdShape, hasProduct: boolean): string[] =>
  o.one_take && hasProduct && (o.one_take as any).direction?.lead !== "action" && unseenAtStart(o.places.find((p) => p.id === o.scenes[0]?.place_id)?.set, shape, o.scenes[0]?.shots[0], Array.isArray((o.one_take as any).path)) ? [SIGHT_NOTE] : [];
/** What the video engine draws as a cheap overlay: a person's visible breath, and slow motion. Both live films (Dec 16
 *  2026) had "a cloud of breath" written into every beat and into the place by the director, unasked; the owner: "the
 *  fog/mist coming from her breath on the cold day is terrible". Kept out unless the person's own words ask for it.
 *  Only what was seen to fail is kept out: mist over water filmed well in all seven takes of the realism R&D
 *  (docs/ad-studio/REALISM_RND.md), so mist, steam, smoke and splashes are not refused. */
const FAKED = /\b(breath (?:cloud|fog|mist|vapou?r)s?|(?:cloud|puff|plume|wisp|fog|mist)s? of (?:[\w'’-]+ ){0,2}breath|breath (?:[\w'’-]+ ){0,3}(?:clouds?|fogs?|mists?|steams?|hangs?|drifts?|escap\w+|catches)|(?:light|sunlight|sun|glow|backlight|rays?) (?:[\w'’-]+ ){0,4}breath\b|(?:visible|frosty|steaming|white|foggy|misty) breath\b|breath (?:[\w'’-]+ ){0,3}(?:in|into|against) the (?:cold|freezing|frozen|frosty|icy|winter|morning) air|slow[- ]motion|slo[- ]?mo)/i;
export const fakedEffect = (text: string): string => (String(text ?? "").match(FAKED)?.[0] ?? "");
/** How fast each person has to move for the plan to be filmed at real speed (a one-take): the metres between where the
 *  layout puts them at the start and at the end, over the seconds of the beats that have them run or jog. Both live
 *  films (Dec 16 2026) had the runner 4.9 m from the post and "running" for 4.5 s: 1.1 m/s, slower than a walk. The
 *  engine has to land on the end picture, so it filmed her run in slow motion (the owner: "she's running but in
 *  slow-mo"). A jog is about 2.5 to 3.5 m/s, a run 4 to 6. */
const RUNS = /\b(runs?|running|jogs?|jogging|sprints?|sprinting|races?|racing|dash(?:es|ing)?)\b/i;
/** a thing that runs or races ("the train races through", "a fence runs along the track") is nobody running */
const THING_RUNS = /\b(?:trains?|trams?|bus(?:es)?|cars?|trucks?|bikes?|camera|river|stream|water|waves?|light|shadows?|reflections?|traffic|wind|roads?|tracks?|rails?|lines?|strips?|paths?|pier|fence|wall|crowd)\s+(?:\w+ly\s+|still\s+|keeps?\s+|continues?\s+(?:to\s+)?)?(?:runs?|running|races?|racing|dash(?:es|ing)?)\b/gi;
export const RUN_SPEED = { least: 2, usual: 3 };
/** someone on a board, wheels, a bike or skis: faster than a sprint (PATH_LIMITS.rider) */
export const RIDES = /\b(skat(?:e|es|ed|er|ers|ing|eboard\w*)|ollie\w*|kickflip\w*|powerslid\w*|longboard\w*|board(?:s|ing)? down|bomb(?:s|ed|ing) (?:the |a |down )|rid(?:e|es|ing)|rode|cycl(?:e|es|ing|ist)|bik(?:e|es|ing|er)|bmx|scooter\w*|rollerblad\w*|roller[- ]?skat\w*|ski(?:s|ing|er)?|snowboard\w*|surf(?:s|ing|er)?|sled\w*|wheelchair)\b/i;
/** the product carried where nobody carries it (Bloom test, Dec 18 2026: "Bloom held against the outside of his khaki cargo
 *  pocket" came out as a can stuck flat on his thigh for the whole run) */
const PINNED = /\b(?:(?:in|into|from|out of|inside) (?:his|her|their|a|the) (?:[\w-]+ ){0,2}(?:pocket|waistband|belt|holster|bra|sock)s?|(?:clipped|strapped|tucked|buckled|wedged|pressed|held|pinned) (?:\w+ ){0,3}(?:against|to|into|under|in) (?:his|her|their|the) (?:[\w-]+ ){0,5}(?:thigh|hip|leg|pocket|pants|trousers|shorts|waist|belt|chest|side)s?)\b/i;
export const pinnedProduct = (text: string): string => PINNED.exec(text)?.[0] ?? "";
/** the product changed with no hand seen doing it (Bloom test: "cracks the ring-pull" filmed as the can opening by itself) */
const HAND = /\b(hands?|fingers?|thumb|fingertips?|palm|grip\w*|twist(?:s|ed|ing)?|unscrew\w*|pulls? (?:it|the)|lifts? (?:the )?(?:tab|ring)|hooks?)\b/i;
/** using the product up: drinking, eating, applying */
const USES = /\b(drinks?|drinking|drank|sips?|sipping|swigs?|gulps?|takes? a (?:long |big |slow )?(?:drink|sip|swig|gulp)|eats?|eating|bites? into|applies|applying|sprays?|spraying)\b/i;
/** a beat that shows it used, in the other words a director writes for it */
const USED = /\b(swallow\w*|to (?:his|her|their) (?:lips|mouth)|tips? (?:it|the \w+) back|tilts? (?:it|the \w+) (?:back|up)|heads? tips? back|a long pull|pulls? from (?:it|the \w+)|chugs?|downs? (?:it|the \w+))\b/i;
/** opening it, and only that (opensProduct also counts using it up: a drink is not an opening) */
const OPENING = /\b(ring[- ]?pull|pull[- ]?tab|(?:the |its )tab\b|crack(?:s|ed|ing)? (?:it |the \w+ )?open|cracks? the|pops? (?:it |the \w+ )?(?:open|off)|pops? the (?:tab|top|cap|lid)|twist(?:s|ed|ing)? (?:it |the \w+ )?(?:off|open)|twists off|unscrew\w*|uncap\w*|unseal\w*|uncork\w*|peel\w* (?:back |off )?the (?:lid|seal|foil)|opens? (?:it|the \w+)|(?:lid|cap|cork|top|tab|seal) (?:comes|pops|flips|springs|snaps) (?:off|open|up))/i;
export const opensIt = (text: string) => OPENING.test(text);
export const openedByItself = (shots: Array<{ products: string[]; action: string }>): number => shots.findIndex((x) => x.products.length && OPENING.test(x.action) && !HAND.test(x.action));
export function slowRun(set: any, endPeople: Array<{ id: string; at: [number, number] }>, shots: Array<{ seconds: number; cast: string[]; action: string }>): { id: string; metres: number; seconds: number; speed: number } | null {
  for (const e of endPeople) {
    const a = (Array.isArray(set?.people) ? set.people : []).find((p: any) => String(p?.id) === e.id)?.at;
    if (!Array.isArray(a) || a.length < 2 || !a.slice(0, 2).every((n: any) => Number.isFinite(Number(n)))) continue;
    const seconds = Math.round(shots.filter((x) => x.cast.includes(e.id) && RUNS.test(x.action.replace(THING_RUNS, ""))).reduce((t, x) => t + x.seconds, 0) * 10) / 10; if (!seconds) continue;
    const metres = Math.round(Math.hypot(Number(a[0]) - e.at[0], Number(a[1]) - e.at[1]) * 10) / 10, speed = Math.round((metres / seconds) * 10) / 10;
    if (speed < RUN_SPEED.least) return { id: e.id, metres, seconds, speed };
  }
  return null;
}
/** What the person's own words and their product may bring into the film: a "facial mist" is not a faked effect. */
export const askedFor = (b: Pick<AdBrief, "idea" | "products" | "brand">) => [b.idea, b.brand.name, ...b.products.map((p) => `${p.name} ${p.facts}`)].join(" ");
const FX_NOTE = "Visible breath and slow motion often film as a cheap effect. To leave it out, change the shot's words.", SLOW_NOTE = "That can film as slow motion. A new storyboard usually fixes it.";
export const realNotes = (o: { one_take?: { end_people: Array<{ id: string; at: [number, number] }> }; places: AdPlace[]; scenes: AdScene[] }, asked: string): string[] => {
  const shots = o.scenes.flatMap((sc) => sc.shots), out: string[] = [];
  const fx = fakedEffect(asked) ? "" : fakedEffect([...o.places.map((p) => p.describe), ...shots.map((x) => x.action)].join(" "));
  if (fx) out.push(`This storyboard has "${fx}" in it. ${FX_NOTE}`);
  const slow = o.one_take ? slowRun(o.places.find((p) => p.id === o.scenes[0]?.place_id)?.set, o.one_take.end_people, shots) : null;
  if (slow) out.push(`Someone runs for ${slow.seconds} seconds with only ${slow.metres} metres to go. ${SLOW_NOTE}`);
  return out;
};
/** After an edit: a note stays while what it is about is still there; the person's own new words are never noted. */
const realNotesKept = (before: string[], o: Parameters<typeof realNotes>[0]): string[] => { const now = realNotes(o, "");
  return [...(before.some((n) => n.endsWith(FX_NOTE)) ? now.filter((n) => n.endsWith(FX_NOTE)) : []), ...(before.some((n) => n.endsWith(SLOW_NOTE)) ? now.filter((n) => n.endsWith(SLOW_NOTE)) : [])]; };

// ---------------------------------------------------------------------------------------------------
// The storyboard
// ---------------------------------------------------------------------------------------------------
export type AdShot = { id: string; seconds: number; camera: string; cast: string[]; products: string[]; action: string; narration: string };
export type AdScene = { id: string; place_id: string; summary: string; shots: AdShot[] };
export type AdPlace = { id: string; name: string; describe: string; set?: any };
export type AdRead = { score: number; clear: boolean; product_shown: boolean; payoff_shown: boolean; sells: string; confusing: string[]; rewritten: boolean };
export type AdOutline = { title: string; logline: string; plot: { hook: string; build: string; turn: string; payoff: string }; products: Array<{ id: string; look: string }>; places: AdPlace[]; scenes: AdScene[]; seconds: number;
  one_take?: { place_id: string; start_camera: string; end_camera: string; end_people: Array<{ id: string; at: [number, number]; yaw?: number }>; /** the guided route: where the camera and the people are when each beat ends */ path?: AdPathKey[]; /** the guided route: the scene as the director imagined it before writing the beats */ direction?: AdDirection };
  titles: { open: string; end_line: string; /** the person asked for text on the film (owner, Dec 17 2026: no text on screen unless the user wants it); off unless true */ show?: boolean }; notes: string[]; read?: AdRead;
  /** the ad the person gave to film it like (its file and what was read from it) */ reference?: { asset_id: string; kind: "video" | "image"; summary: string } };
export type AdPerson = { id: string; name: string; describe: string };
export const AD_VIEWS = ["back", "side", "top", "detail"] as const;
export type AdView = (typeof AD_VIEWS)[number];
export type AdProduct = { id: string; name: string; facts: string; /** the sides there is a photo of, besides the front */ sides?: AdView[];
  /** the maker's specifications as facts, and its real size in metres [width, height, depth] (studio-adstudio-specs.ts) */ specs?: string; size?: [number, number, number] };
export type AdCam = { pos: [number, number, number]; look: [number, number, number]; fov: number };
/** The scene imagined before the beats (owner, Dec 17 2026: from a one-line idea the director decides the exact spot
 *  from its clues, makes the world alive and as loud as it is meant to be, keeps the acting the way a real person in
 *  public shows a feeling, fills every gap the person left and says what it filled). */
export type AdDirection = { /** who the film follows: the product alone until a person arrives, a person with the product on or with them, or a person
  *  in ACTION (a sport, a ride, a run) whose product waits where the action ends (owner, Dec 18 2026 Bloom test: "no one puts their energy
  *  drink buckled to their pants ... it could be waiting on the side with his stuff ... after he does a trick, and he drinks it and feels refreshed") */ lead: "product" | "person" | "action";
  where: string; around: string; /** where the people around are when the shot begins and ends, in the layout's metres (grey stand-ins in the camera's rough layout) */ extras: Array<{ at: [number, number]; to?: [number, number]; seated?: boolean }>; /** each with what makes it, seen in a beat */ sounds: string[]; /** the place's sound as a sound library would label it: plain sound words, no sentences (the sound-effects model is given this; given sentences, it read them aloud) */ bed: string; acting: string; /** what the person did not say and what was decided */ filled: string[];
  /** the film turns on the sound changing (noise cancelled, a door shut, under water): at the END of this beat (1-based), when this is seen */ hush?: { beat: number; seen: string; /** what shuts the sound out, which decides how it changes (the worker's kinds) */ kind: AdHushKind; /** the person's settings (absent: the kind's own, the realistic ones) */ level?: "quieter" | "near_silent"; chime?: boolean } };
export const AD_HUSH_KINDS = ["headphones", "door", "underwater", "other"] as const;
export type AdHushKind = (typeof AD_HUSH_KINDS)[number];
export type AdPathKey = { camera: AdCam; people: Array<{ id: string; at: [number, number]; yaw?: number }> };
export type AdBrief = { /** a Best one-take while the guided route is on: planned as a camera path (adGuided) */ guided?: boolean; format: AdFormat; seconds: number; shape: AdShape; look: string; voice_over: boolean; brand: { name: string; line: string }; people: AdPerson[]; products: AdProduct[]; idea: string;
  /** an ad the person dropped in to film ours like (their own or a competitor's), as read by studio-adstudio-reference.ts */ reference?: AdReference & { asset_id: string } };
export const AD_LIMITS = { look: 600, idea_min: 8, /** owner, Dec 17 2026: people can write a lot (a whole page of detail) */ idea_max: 4000, per_hour: 12, shot: [1, 15] as [number, number], tolerance: 0.08, /** a shot's action, as the director writes it and as a person may rewrite it (was 500 and 400: live, Dec 16 2026, the director's shot was 476 and its edit box stopped at 400) */ action: 500, wps: 2.6, title: 80, open: 40, end_line: 60 };

const RULES = (format: AdFormat) => [
  "REAL AND FILMABLE. Live action with real-looking people and places. One clear action per shot. Every shot says who is where and what the camera sees. Nothing that depends on a tiny detail, on text, or on something only said.",
  "THE PRODUCT. Call each product by its exact name and list its id in `products` for every shot it is in. In `products[].look` describe each one for a painter in at most 60 words: shape, colours, lid or cap, label, and its SIZE against a person (\"the length of her forearm\"); then never restate its size. " + (format === "one_take" ? "It is in sight from the first frame (IN SIGHT, above)" : "It is in the film by the second shot at the latest") + ", and the LAST shot is the payoff: the product fills the frame, label to the camera, held at least 3 seconds. In every shot it is in, it is held in a hand or standing on a surface" + (format === "one_take" ? ": never in a pocket, bag, belt or holder, never half hidden." : " and big enough to recognise: never in a pocket, bag, belt or holder, never half hidden, never far away. A shot where it would be small leaves it out.") + " It looks as in its photo in every shot: closed and whole, its lid or cap on, nothing poured or taken out of it. Showing it in use means it is picked up, held, carried, worn, set down, switched on or turned to the camera. It is opened, poured, drunk from, eaten, squeezed out, unwrapped or taken apart ONLY when what the person wants says so in words.",
  "NO WORDS IN THE PICTURE. No text, captions, signs to read, screens or logos in any shot: the title, the end line and the logo are drawn afterwards. Put the opening title (optional, at most 4 words) in `titles.open` and the closing line in `titles.end_line` (at most 8 words; the brand's own line when it has one).",
  "HONEST. Show what the product does; never promise results. No before-and-after, no health or money claims, no rankings. A presenter shows and uses the product: they never say they bought it, tried it or what it did for them.",
  "ONLY THIS BRAND. No other brand, shop, logo or product name. No real or famous people. No children. Only the product itself carries the brand: no bag, clothing, sign or vehicle with the brand's name or colours on it.",
  "THINGS THAT STAY. Anything else seen in more than one shot (a bag, a cup, a bike) is called by the same few words, with its colour, every time; it does not turn into something else.",
  "THE HOOK. Something is already happening in the first 2 seconds, with no set-up shot.",
  "REAL SPEED. Everything is filmed at real speed, never in slow motion, so give everyone enough to do to fill their seconds at that speed. Someone who runs covers 3 to 5 metres every second and someone who walks 1.2 to 1.6: a person who `runs` for 4 seconds starts at least 12 metres from where they stop. On wheels, a board or a bike they go faster: a skater rolling 4 to 8 metres a second and bombing a hill up to 12, a cyclist 6 to 12, a skier or snowboarder up to 14. With only a few metres to go they are already arriving: they walk the last steps, stop, reach, lift, turn. Never stretch a small action over many seconds.",
  "REAL BODIES. Write every movement the way that body really does it, step by step, with the time it really takes: the weight shifts first, the feet carry the body, the hands move things, and nothing moves without a body moving it. A skater builds speed by pushing off the ground with the back foot, two or three long pushes, then plants that foot on the board and crouches; turns by leaning; ollies by snapping the tail down with the back foot and sliding the front foot up; slows by dragging a foot or a powerslide; picks the board up by stepping on the tail so the nose pops up into the hand, or by stopping and bending down for it. A runner swings their arms and their feet strike the ground; a cyclist pedals; a swimmer's arms pull. Nobody glides without pushing, floats, stops dead, or has a thing jump into their hand. Picking something up is a reach, a grip, a lift.",
  "HANDS DO IT. Nothing happens to the product by itself. Whatever changes on it (a ring-pull, a cap, a lid, a switch, a pour, a spray) is done by a hand you SEE doing it, in that beat, spelled out move by move: one hand holds it, the fingers or thumb of the other do the change (\"his left hand holds the can at chest height; his right index finger hooks the ring-pull and pulls it up and back: a crack and a hiss\"). It takes about a second, framed close enough to see the fingers; it never happens only as a sound, off screen, or between two beats. A drink is drunk the way people drink: lifted to the mouth, head tipped back, a few swallows, lowered, a breath out.",
  "WHERE IT WAITS. The product is only ever where a real person keeps it at that moment. Nobody carries a drink, a bottle or a jar while they ride, run, climb, fight, dance, lift or do a trick, and nothing is ever tucked, clipped, strapped, buckled or pressed against clothes, and never in a pocket, a waistband or a bag that is moving. While the hands and body are busy, it WAITS where they left it, the way people really do: on the ledge beside their backpack, on the bench by their towel and keys, on the step next to their phone, in the cooler by the court. They come back to it when the action is done.",
  "THE RIGHT WAY ROUND. Things face the way people really use them, and stay that way. A can or a bottle is opened and drunk from on the side toward the person's mouth: with its label to the camera, the drinking opening is on the far side of the top, toward the person, so the ring of a can's tab points at the camera and they pull it up and back toward themselves; they drink from that same side, and turn it back label-out after. A spray points away from the face toward where it sprays; a phone's screen faces its user; a lid is lifted toward them; a cup's handle is on the side of the hand that holds it. Write which way it faces whenever it is opened or used.",
  "TRUE SIZE. When a person holds the product, it is seen at its real size against them: held at their own distance from the camera (beside the face, at the chest), never pushed toward the lens, and the camera frames them from 0.9 metres or more, so their face and hand show how big it really is. A close-up that puts the product much nearer the camera than the person makes it look far bigger than it is.",
  "NOTHING THE CAMERA FAKES. Nobody's breath is ever visible (no breath clouds, no breath in the cold air, no light catching breath), in any shot or in a place's description, unless what the person wants asks for it in words: it films as a cheap effect. Cold is shown by frost, clothes and low light.",
].join("\n");
const SAY = (voice: boolean) => (voice
  ? `VOICE-OVER. A narrator may speak: at most ${AD_LIMITS.wps} words per second of the shot it is on, at most one short line every 8 seconds, each line about what is on screen at that moment. Leave \`narration\` empty on the other shots.`
  : "NO VOICE. Leave every `narration` empty: the film carries on picture, music and sound.");
export const AD_WRITER = (b: AdBrief) => (b.format === "one_take" ? [
  `You are the director of a ${b.seconds}-second product film for a brand, filmed as ONE continuous shot with no cuts (${b.shape === "9:16" ? "upright 9:16 for phones" : "wide 16:9"}; look: ${adLook(b.look).name}).`,
  `Write it as 3 to 5 BEATS of that one shot, in ONE place: \`scenes\` has exactly one scene whose \`shots\` are the beats, in order, with \`seconds\` that add up to exactly ${b.seconds}. Each beat's \`action\` says what the camera does and what is seen ("the camera rises up the post to the bottle's lid"), in at most ${AD_LIMITS.action - 40} characters: the camera first, then every action in the order it happens; describe a person's looks once, in \`people\`, never again in a beat. \`camera\` is one of: wide, mid, close, low, high, pov.`,
  ...(b.guided ? [
    "IMAGINE IT FIRST (`one_take.direction`), before you write a beat. The person may have written one line or a whole page. Everything they wrote is kept exactly: a place, a person, an action, a mood, an order of events is never changed, softened or dropped. Everything they did NOT write, you decide from the clues in what they did write, as a director who has to make it work on the day:",
    "  `where`: the exact spot, as a location scout would name it, never a kind of place. Not \"a train station\" but \"the middle of a packed subway car at evening rush hour, standing, one hand on the pole between the doors\". Choose the spot where what the film is about is at its STRONGEST: inside or outside, which part of the place, standing or sitting, what time, what weather. Ask what the idea needs (noise at its closest? room to run? one beam of light?) and put the person or the product there.",
    "  `around`: the world alive. How many people, how close, and what five or six of them are DOING in words a camera can film (\"a man shouting into his phone\", \"two friends laughing at a video with the sound on\", \"a woman arguing with someone on speakerphone\"), and what moves (doors, a train, traffic, rain, a flag). Adults only. These people are extras: they need no id, are not listed in any `cast`, and never do the film's action. A place the idea calls public, busy, loud, crowded or names as one (a station, a street, a market, a cafe, a gym, a party) is FULL of them: a dozen or more within a few metres, some brushing past the person, the camera threading between them. Never clear a public place to make the shot easier: the crowd IS the shot. A place is empty only when the idea wants it empty, and then says so.",
    "  `extras`: where those people ARE, so the camera's rough layout has bodies in it and the place films as full as you wrote it: 10 to 16 entries for a busy place, none for an empty one. Each has `at` [x, z] (where they are when the shot begins, in the layout's metres), `to` [x, z] (where they are when it ends: the same spot for someone who stays; someone walking covers 1.2 to 1.6 metres every second) and `seated` (true on a seat or a bench). Most are within 3 metres of the person, on both sides and behind them; three or four are between the start camera and the person, to the sides of the camera's line, which stays clear about 0.7 metres wide. Nobody stands on the person's spot or on the camera's path.",
    "  `sounds`: 3 to 6 sounds, each with the person or thing that makes it, and that source is SEEN in a beat. When the person DOES something physical, the sounds of what they do come first, in the order they happen (wheels roaring on asphalt, the board's pop and landing clack, a metal rail's grind, the ring-pull's crack and fizz, a swallow): the film's sound is made to match the picture moment by moment, so every action that makes a noise is named. A place that is meant to be loud is loud because of what is in the picture: people talking over each other, a machine, brakes, a loudspeaker, someone's music. Where there are people around, at least two of the sounds are theirs (voices over each other, a phone call, laughter, a bag's wheels). A place that is meant to be quiet names its two or three small sounds.",
    "  `bed`: the place's sound as a sound-effects library would label it, in 10 to 18 plain words: the kind of place, then its sounds as nouns, no sentences, no people described, no names (\"crowded subway car interior, loud crowd chatter, overlapping phone conversations, laughter, suitcase wheels rattling, brakes squealing, door chimes\"). The place's whole sound is made from this line.",
    "  `acting`: how the person shows what they feel, the way a real person in public does: mostly kept in. Two or three small, true things in the order they happen (the jaw working, eyes that drop and close for one breath, a hand tightening on a strap, shoulders creeping up, then one slow breath out and the shoulders coming down). Never a pulled face, never eyes screwed shut for seconds, never hands clapped to the head, never a mouth hanging open, never a look into the lens, unless the person asked for a big reaction. With no person in the film, leave it empty.",
    "  `filled`: one short line for each thing you decided that the person did not say (\"Inside the subway car, not on the platform: the noise is closest there\"). Empty when they said everything.",
    "  `hush`: when the film turns on the SOUND changing (noise cancelled by headphones, a door shutting the street out, going under water), `beat` is the number of the beat at whose END it changes (so that beat ends on that instant, and what follows is the next beat) and `seen` is ONE plain visible fact, under 12 words, the first thing that shows it has happened (\"the headphones are on his head over both ears\"); it is never the last beat. `kind` is what shuts the sound out, because each really sounds different and the film must sound like the real thing: `headphones` (noise cancelling does NOT make silence: the low rumble goes and the people around are still heard, muffled and far quieter, and it comes on over a moment with a soft chime), `door` (a door or a window closes on the noise: at once, with a thud, and the street stays as a dull murmur), `underwater` (everything turns to a deep blur, hardly quieter), `other`. Write the beats after it to match: the people keep talking and are still faintly heard, never \"silence\". Otherwise `beat` 0, `seen` empty and `kind` other.",
    "Then every beat's `action` carries what you imagined: what the camera does, what the person does (from `acting`, in its order), and at least one thing from `around` or `sounds` that is seen in that beat. In the CLOSE beats too: name one or two of the people who are in the frame beside or behind the person and what they are doing, so the place stays as full close up as it was from far away. Each place's `describe` is that exact spot with nobody in it.",
    "WHO LEADS (`one_take.direction.lead`). `action` when a person does something that needs their body and hands (a sport, a trick, a ride, a run, a climb, a workout, a dance) and the product is for after or during a break: a drink, a snack, a towel, a balm. `person` when the idea is about what someone feels, does or goes through with the product ON or WITH them the whole time (worn, held, used through the film). `product` when the idea is about the product itself or says nothing of a person's experience.",
    `WHEN A PERSON IS IN ACTION. They do the action for real, at its real speed, through the place, and the camera goes with them the way a real action operator would: low and close behind, beside or ahead of them, never losing them: they are in the frame in every second of the action, and the camera only turns to the product once they are heading for it, with them still in the shot. Their board, bike or gear never moves without them. The product is NOT on them and NOT in their hands during the action: it WAITS standing where they left it, at the spot where the action ends (on the ledge beside their bag, the bench by their towel), and the layout's "product" part is there, standing on that surface (its \`at\` height is the surface's top). The product is in sight from the beat in which they head for it, at least the last 40 % of the film; the beats before do not list it in \`products\`. Then, in the last beats: they come to a real stop and walk the last steps to it, pick it up, open it with their own hands (HANDS DO IT), use it (a drink: lifted, head back, a few swallows, lowered), and show how it feels the way a real person does after effort: a breath out, the shoulders dropping, a small closed-mouth smile (never a wide-open mouth, wide eyes or a big face to the camera). The payoff is them with it beside their face or chest, label to the camera, held at least 3 seconds, the camera 0.9 to 1.4 metres from them (TRUE SIZE). No cut, no teleport, never faster than 14 metres a second.`,
    `WHEN THE PRODUCT LEADS. THE MOVE. One flowing camera path, planned like a real FPV or crane shot. Give the camera's position at the END of every beat in \`one_take.path\`. It STARTS FAR AND FAST: in the first beat the camera flies 12 to 30 metres toward the product, low over the ground or the water. Then it is CLOSE ON THE PRODUCT: the product fills at least a third of the frame's height for about half the film, and the camera travels ${arcOf(b)} at the height of its label, 0.4 to 0.8 metres away. Then it OPENS OUT and settles for the last beat with the product large in the frame. No cut, no teleport, nothing a small flying camera could not do: it never goes through anything and never faster than 12 metres a second.`,
    "THE PRODUCT IS THE SUBJECT. A person, if there is one, comes into view only in the last third of the film: arriving at real speed, seen from the side or from behind, then their hand on the product. A face may pass through the frame; it is never held to the camera and it is not the last picture. Until then the product is alone.",
    `WHEN A PERSON LEADS. The product is ON or WITH them from the first frame: worn the way it is made to be worn (headphones round the neck or on the ears, shoes on the feet, a watch on the wrist) or in their hand; that counts wherever the rules below say held or standing, and the payoff is the person with the product on them, large and clear, held at least 3 seconds. They stay in ONE spot for the whole shot, standing or sitting (within a metre and a half), and the layout's "product" part is at that spot at the height the product is worn or held. THE MOVE: the camera starts 6 to 20 metres away and comes to them through the place in the first beat, past what is going on in it; it then stays 0.5 to 2 metres from them, on their face and upper body while the feeling builds; for at least one middle beat it is CLOSE ON THE PRODUCT where it is worn or held (the product fills at least a quarter of the frame's height, the camera 0.4 to 0.8 metres from it, travelling ${arcOf(b).replace(/^AROUND it/, "around it").replace(/^ACROSS/, "across").replace(/^AROUND/, "around")}); then it eases back and settles on them. The face may be held to the camera: the acting carries the film. No cut, no teleport, never through anything, never faster than 12 metres a second.`,
    "THE LIGHT. Low sun, early or late in the day, from behind or beside the product: write that light into the place's description, unless what the person wants names another time or light, or the spot has its own light (indoors, underground, at night): then write THAT light, from its real sources.",
    "IN SIGHT. The product stands in its place inside the START camera's view from the first frame (it may be tiny and far there), with nothing in front of it, and EVERY beat lists it in `products`. (When a person is in ACTION, it is in sight from the beat they head for it instead, as said above.)",
    "NO LIGHT EFFECTS ON THE PRODUCT. Never write light doing something to the product (light sliding, travelling or sweeping across it, a glow, a gleam, a glint, a shine, catching the light): it films as a coloured glow painted on the product, and the product is no longer the one in its photos. The light belongs in the place's description, from its real sources; in a beat, say only where the product is and how near the camera is.",
    "ONLY WHAT WAS PHOTOGRAPHED. The product is a real one: the film may only show the sides of it there is a photo of (the brief says which), exactly as photographed. Its FRONT is the side the camera first comes close to. From there a close view never goes round to a side that was not photographed, and never looks down on it from high above unless it was photographed from above.",
  ] : [
    "THE MOVE. One flowing camera path from a start view to an end view: far to near, around the product, then settling on the product, held or in its place. No cut, no teleport, nothing the camera could not fly.",
    "IN SIGHT FROM THE FIRST FRAME. The film is made from ONE picture of the start view and one of the end view: whatever the start picture does not show has to be made up on the way and comes out wrong. So the product already stands in its place inside the START camera's view when the shot begins: it may be small and far there (at least a twentieth of the frame's height), away from the frame's edges, with nothing in front of it, and EVERY beat lists it in `products`, the first one too. The first beat's `action` says where it stands in that view (\"far down the pier, the bottle stands on the last post\").",
  ]),
  `THE LAYOUT. Give that place a simple 3D layout in metres in \`places[0].set\`: the ground is flat at y = 0, x runs left to right, z from the back (negative) to the front (positive). \`parts\`: 8 to 40 plain parts (\`kind\` one of: ${PART_KINDS.join(", ")}), each with a short \`label\`, \`at\` [x, y, z] (the centre of its base), \`size\` [width, height, depth] in real sizes, and a \`color\` only for landmarks a painter must keep. One part is the product, labelled exactly "product", at its true size and height. \`people\`: where each person stands when the shot BEGINS (\`id\` = the person's id, \`at\` [x, z]); a person who arrives later starts far away. \`cameras\`: exactly two, \`id\` "start" and "end", each with \`pos\`, \`look\` (at least 1 m away) and \`fov\` 35 to 60: where the camera is when the shot begins and when it ends. \`one_take.end_people\`: where each person stands when the shot ENDS.${b.guided ? " \`one_take.path\`: exactly one entry per beat, in order: \`camera\` (\`pos\`, \`look\`, \`fov\`) is where the camera is when that beat ENDS, \`people\` where each person stands when it ends (\`id\`, \`at\` [x, z]). The last entry is the end camera. The product's part stays where it stands; a person lifts it in the last beats." : ""}`,
  RULES(b.format), SAY(b.voice_over),
  "`plot`: `hook` (the first second), `build` (the approach), `turn` (the product close), `payoff` (the last frame). `logline`: the film in one sentence.",
] : [
  `You are the director of a ${b.seconds}-second launch film for a brand: a small complete story that sells one product, live action (${b.shape === "9:16" ? "upright 9:16 for phones" : "wide 16:9"}; look: ${adLook(b.look).name}).`,
  `Write the PLOT first, in four beats: \`hook\` (it starts in motion), \`build\` (the product travels with the person or does its job), \`turn\` (one change or reveal), \`payoff\` (the result, shown). Then the shot table: 2 or 3 scenes, each in one place, ${b.seconds <= 30 ? "6 to 9" : "9 to 13"} shots in all, each ${AD_LIMITS.shot[0]} to 8 seconds, adding up to exactly ${b.seconds}. \`camera\` is one of: wide, mid, close, low, high, pov, over.`,
  "CONTINUITY. A place, a pose or a held thing stays as the shot before left it unless a shot shows it change. Keep the direction of travel. Each scene is one place: give each place a name and a description a painter can paint with nobody in it.",
  RULES(b.format), SAY(b.voice_over),
  "`logline`: the film in one sentence.",
]).join("\n");

const S = { type: "string" } as const, N = { type: "number" } as const, L = { type: "array", items: S } as const;
const SHOT = { type: "object", additionalProperties: false, required: ["seconds", "camera", "cast", "products", "action", "narration"], properties: { seconds: N, camera: S, cast: L, products: L, action: S, narration: S } } as const;
const V3S = { type: "array", items: N } as const;
export const adSchema = (format: AdFormat, guided = false) => ({ type: "object", additionalProperties: false,
  required: ["title", "logline", "plot", "products", "places", "scenes", "titles", ...(format === "one_take" ? ["one_take"] : [])],
  properties: { title: S, logline: S,
    plot: { type: "object", additionalProperties: false, required: ["hook", "build", "turn", "payoff"], properties: { hook: S, build: S, turn: S, payoff: S } },
    products: { type: "array", items: { type: "object", additionalProperties: false, required: ["id", "look"], properties: { id: S, look: S } } },
    places: { type: "array", items: { type: "object", additionalProperties: false, required: ["id", "name", "describe", ...(format === "one_take" ? ["set"] : [])], properties: { id: S, name: S, describe: S, ...(format === "one_take" ? { set: SET_SCHEMA } : {}) } } },
    scenes: { type: "array", items: { type: "object", additionalProperties: false, required: ["place_id", "summary", "shots"], properties: { place_id: S, summary: S, shots: { type: "array", items: SHOT } } } },
    titles: { type: "object", additionalProperties: false, required: ["open", "end_line"], properties: { open: S, end_line: S } },
    ...(format === "one_take" ? { one_take: { type: "object", additionalProperties: false, required: ["end_people", ...(guided ? ["path", "direction"] : [])], properties: { end_people: { type: "array", items: { type: "object", additionalProperties: false, required: ["id", "at"], properties: { id: S, at: { type: "array", items: N }, yaw: N } } },
      ...(guided ? { direction: { type: "object", additionalProperties: false, required: ["lead", "where", "around", "extras", "sounds", "bed", "acting", "filled", "hush"], properties: { lead: { type: "string", enum: ["product", "person", "action"] }, where: S, around: S, sounds: L, bed: S, acting: S, filled: L,
        extras: { type: "array", items: { type: "object", additionalProperties: false, required: ["at", "to", "seated"], properties: { at: { type: "array", items: N }, to: { type: "array", items: N }, seated: { type: "boolean" } } } },
        hush: { type: "object", additionalProperties: false, required: ["beat", "seen", "kind"], properties: { beat: N, seen: S, kind: { type: "string", enum: [...AD_HUSH_KINDS] } } } } } } : {}),
      ...(guided ? { path: { type: "array", items: { type: "object", additionalProperties: false, required: ["camera", "people"], properties: { camera: { type: "object", additionalProperties: false, required: ["pos", "look", "fov"], properties: { pos: V3S, look: V3S, fov: N } }, people: { type: "array", items: { type: "object", additionalProperties: false, required: ["id", "at"], properties: { id: S, at: { type: "array", items: N }, yaw: N } } } } } } } : {}) } } } : {}) } });

/** Words kept whole: over `max`, the text ends at its last full sentence, else at its last whole word (live check
 *  Dec 16 2026: both storyboards' product descriptions were cut mid-word at 400 characters, "...against", "...with the"). */
export const wholeWords = (v: unknown, max: number): string => {
  const t = words(v, 10_000); if (t.length <= max) return t;
  const s = t.slice(0, max), stop = Math.max(s.lastIndexOf(". "), s.lastIndexOf("! "), s.lastIndexOf("? "));
  if (stop >= max * 0.5) return s.slice(0, stop + 1);
  const sp = s.lastIndexOf(" "); return (sp > 0 ? s.slice(0, sp) : s).replace(/[\s,;:-]+$/, "");
};
const safeId = (v: unknown, d: string) => words(v, 40).replace(/[^\w-]/g, "_") || d;
const wordCount = (t: string) => (t.match(/[\p{L}\p{N}'’-]+/gu) ?? []).length;
const camOf = (c: any): AdCam | null => { const v = (a: any) => (Array.isArray(a) && a.length >= 3 && a.slice(0, 3).every((n: any) => Number.isFinite(Number(n)) && Math.abs(Number(n)) <= 200) ? (a.slice(0, 3).map((n: any) => Math.round(Number(n) * 1000) / 1000) as [number, number, number]) : null);
  const pos = v(c?.pos), look = v(c?.look), fov = Number(c?.fov); return pos && look && Math.hypot(pos[0] - look[0], pos[1] - look[1], pos[2] - look[2]) >= 0.2 ? { pos, look, fov: fov >= 15 && fov <= 90 ? Math.round(fov) : 45 } : null; };
export const PATH_LIMITS = { /** a small flying camera's top speed, m/s, between two keys */ camera: 14, /** a sprint, m/s */ person: 7.5, /** on a board, wheels, a bike, skis: a skater bombing a hill, a cyclist (Bloom test, Dec 18 2026: a downhill skater was held to a sprint and slowed to 5.2 m/s) */ rider: 14, /** the whole path, metres: under this the camera hardly moves (the dull take of the realism R&D travelled 4.9 m) */ travel: 12, /** the product's share of the frame's height at its closest key */ close: 0.3, /** when a person leads: the camera comes to them from nearer, and the product worn on them is smaller in the frame */ travel_person: 6, close_person: 0.2, /** a person who leads stays in one spot (the product is on them): metres */ stay: 2, /** the layout's product part is where they wear or hold it: metres from where they stand */ on_them: 0.7, /** in action: where they stop is within reach of where the product waits */ reach: 1.2, /** a held product's payoff: the end camera at least this far from the person, metres (TRUE SIZE) */ held: 0.85 };
/** The camera path of a guided one-take: one key per beat (where the camera and the people are when the beat ends).
 *  The last key is the end camera and the people's end places, whatever was written there. Throws what the director is told. */
export function adPathFrom(raw: any, beats: Array<{ seconds: number; action?: string }>, o: { start: any; end: any; startPeople: any[]; end_people: Array<{ id: string; at: [number, number]; yaw?: number }>; people: Set<string>; /** the film has a rider in it (a board, a bike): a beat that only says "carves" is still one */ rides?: boolean }): AdPathKey[] {
  const list: any[] = Array.isArray(raw) ? raw : [];
  if (list.length !== beats.length) throw new Error(`\`one_take.path\` needs exactly one entry per beat (${beats.length}), it has ${list.length}`);
  const start = camOf(o.start), end = camOf(o.end); if (!start || !end) throw new Error("the start and end cameras need `pos`, `look` and `fov`");
  let cam = start, at = new Map<string, [number, number]>(o.startPeople.filter((p: any) => Array.isArray(p?.at)).map((p: any) => [String(p.id), [Number(p.at[0]), Number(p.at[1])] as [number, number]]));
  return list.map((k, i) => {
    const last = i === list.length - 1, c = last ? end : camOf(k?.camera); if (!c) throw new Error(`beat ${i + 1} of \`one_take.path\` needs a camera with \`pos\`, \`look\` and \`fov\``);
    const speed = Math.hypot(c.pos[0] - cam.pos[0], c.pos[1] - cam.pos[1], c.pos[2] - cam.pos[2]) / beats[i].seconds;
    if (speed > PATH_LIMITS.camera) throw new Error(`in beat ${i + 1} the camera would fly ${Math.round(speed)} m/s: at most 12 metres a second. Shorten the flight or give it more seconds`);
    const ppl = last ? o.end_people : (Array.isArray(k?.people) ? k.people : []).filter((p: any) => o.people.has(String(p?.id)) && Array.isArray(p.at) && p.at.length >= 2 && p.at.slice(0, 2).every((v: any) => Number.isFinite(Number(v))))
      .map((p: any) => ({ id: String(p.id), at: [Number(p.at[0]), Number(p.at[1])] as [number, number], ...(Number.isFinite(Number(p.yaw)) ? { yaw: Number(p.yaw) } : {}) }));
    const rides = !!o.rides || RIDES.test(beats[i].action ?? ""), top = rides ? PATH_LIMITS.rider : PATH_LIMITS.person;
    for (const p of ppl) { const from = at.get(p.id); if (from) { const v = Math.hypot(p.at[0] - from[0], p.at[1] - from[1]) / beats[i].seconds; if (v > top) throw new Error(rides ? `in beat ${i + 1} a rider would cover ${Math.round(v * beats[i].seconds)} m in ${beats[i].seconds} s: even downhill nobody rides faster than about 12 m/s` : `in beat ${i + 1} a person would cover ${Math.round(v * beats[i].seconds)} m in ${beats[i].seconds} s: nobody moves faster than a sprint (about 6 m/s)`); } at.set(p.id, p.at); }
    cam = c; return { camera: c, people: ppl };
  });
}
/** How far around a product the camera may go, in words, from the sides there is a photo of. */
export const SIDE_ARC = { front: 60, side: 120, back: 180, /** degrees above the product a close view may be without a photo from above */ up: 40 };
const sidesOf = (b: AdBrief) => b.products[0]?.sides ?? [];
const arcOf = (b: AdBrief) => (sidesOf(b).includes("back") ? "AROUND it, a quarter to a half circle" : sidesOf(b).includes("side") ? "AROUND its front and one side, up to a third of a circle (never to its back, which was not photographed)" : "ACROSS its front, an arc of at most 60 degrees to either side (never to its side or its back, which were not photographed)");
/** A close view of the product from a side there is no photo of, in words for the director; "" when every close view is
 *  of a photographed side. The engine films a side it was not shown by making it up (showpiece ads, Dec 17 2026: a can
 *  given with its front, back and top came out with its back as photographed; given with its front only, the back was
 *  invented). The product's FRONT is the side the camera first comes close to (the engine turns the label to the
 *  first close camera; the greybox's product has no front of its own), so what is measured is how far round the
 *  product the later close views go from that first one. Close means the product is at least 15 % of the frame's
 *  height; the last key is left out (the product is in a hand by then, turned to the camera). */
export function offSides(path: AdPathKey[], set: any, shape: AdShape, sides: readonly string[]): string {
  const part = (Array.isArray(set?.parts) ? set.parts : []).find((p: any) => /product/i.test(String(p?.label))); if (!part || !Array.isArray(part.at) || !Array.isArray(part.size)) return "";
  const c = [Number(part.at[0]), Number(part.at[1]) + Number(part.size[1]) / 2, Number(part.at[2])], deg = (r: number) => (r * 180) / Math.PI;
  const arc = sides.includes("back") ? SIDE_ARC.back : sides.includes("side") ? SIDE_ARC.side : SIDE_ARC.front; let front: number | null = null;
  for (let i = 0; i < path.length - 1; i++) { const k = path[i].camera, v = productInStartView(set, shape, k); if (!v?.ahead || v.tall < 0.15) continue;
    const dx = k.pos[0] - c[0], dy = k.pos[1] - c[1], dz = k.pos[2] - c[2], flat = Math.hypot(dx, dz) || 1e-6, at = deg(Math.atan2(dx, dz)), up = Math.round(deg(Math.atan2(dy, flat)));
    if (up > SIDE_ARC.up + 5 && !sides.includes("top")) return `in beat ${i + 1} the camera looks down on the product from ${up} degrees above, and it was not photographed from above: keep close views under ${SIDE_ARC.up} degrees above it`;
    if (front === null) { front = at; continue; }
    const round = Math.round(Math.abs(((at - front + 540) % 360) - 180));
    if (round > arc + 5) return `in beat ${i + 1} the camera has gone ${round} degrees round the product from where it first came close (its front), onto a side that was not photographed: keep every close view within ${arc} degrees of that first one`; }
  return "";
}
export const SIDES_NOTE = "This shot goes round to a side of your product there is no photo of, so that side will be made up. Add a photo of that side to the product, or write a new storyboard.";
export const HUSH_NOTE = "No music on this film: the moment the sound drops away is the point, and a score would cover it.";
/** What the person is told about how the sound will change, by its kind (shown with the two settings). */
export const HUSH_SAYS: Record<AdHushKind, string> = { headphones: "When the headphones go on, the noise gets a lot quieter and muffled, the way noise cancelling really sounds: the people around are still faintly heard. A soft chime marks it switching on.", door: "When it closes, the noise drops to a dull murmur behind it, with a soft thud.", underwater: "Under water everything turns to a deep blur.", other: "From that moment the place is heard muffled and far quieter." };
/** The scene the director imagined, cleaned; throws a short reason when a part that carries the film is missing
 *  (`strict`: the first answer; a second answer is taken as it is, with what it has). */
export function adDirectionFrom(raw: any, beats: number, hasPeople: boolean, strict = true): AdDirection {
  const lead: AdDirection["lead"] = (raw?.lead === "person" || raw?.lead === "action") && hasPeople ? raw.lead : "product";
  const where = words(raw?.where, 400), around = words(raw?.around, 700), acting = hasPeople ? words(raw?.acting, 500) : "";
  const bed = words(raw?.bed, 220).replace(/["“”]/g, "");

  const sounds = (Array.isArray(raw?.sounds) ? raw.sounds : []).map((x: any) => words(x, 140)).filter((x: string) => x.length >= 6).slice(0, 6);
  const filled = (Array.isArray(raw?.filled) ? raw.filled : []).map((x: any) => words(x, 200)).filter(Boolean).slice(0, 8);
  if (strict) {
    if (where.length < 25) throw new Error("`one_take.direction.where` must name the exact spot (inside or outside, which part of the place, standing or sitting, what time), chosen where the idea is strongest");
    if (around.length < 40) throw new Error("`one_take.direction.around` must say who and what is around: how many people, how close, and what several of them are doing (or that the place is empty on purpose)");
    if (sounds.length < 2) throw new Error("`one_take.direction.sounds` needs 3 to 6 sounds, each with the person or thing that makes it, seen in a beat");
    if (bed.split(/\s+/).filter(Boolean).length < 5) throw new Error("`one_take.direction.bed` must label the place's sound for a sound-effects library: 10 to 18 plain words, the kind of place then its sounds as nouns, no sentences");
    if (hasPeople && acting.length < 30) throw new Error("`one_take.direction.acting` must say how the person shows what they feel: two or three small, true things in order, kept in the way a real person in public keeps it in");
  }
  const pt = (a: any): [number, number] | null => (Array.isArray(a) && a.length >= 2 && Number.isFinite(Number(a[0])) && Number.isFinite(Number(a[1])) && Math.abs(Number(a[0])) <= 60 && Math.abs(Number(a[1])) <= 60 ? [Math.round(Number(a[0]) * 100) / 100, Math.round(Number(a[1]) * 100) / 100] : null);
  const extras = (Array.isArray(raw?.extras) ? raw.extras : []).map((e: any) => ({ at: pt(e?.at), to: pt(e?.to), seated: e?.seated === true })).filter((e: any) => e.at).slice(0, 20)
    .map((e: any) => ({ at: e.at as [number, number], ...(e.to && (e.to[0] !== e.at[0] || e.to[1] !== e.at[1]) ? { to: e.to as [number, number] } : {}), ...(e.seated ? { seated: true } : {}) }));
  const hb = Math.round(Number(raw?.hush?.beat)), seen = wholeWords(raw?.hush?.seen, 200);
  const kind: AdHushKind = (AD_HUSH_KINDS as readonly string[]).includes(String(raw?.hush?.kind)) ? raw.hush.kind : "other";
  return { lead, where, around, extras, sounds, bed, acting, filled, ...(hb >= 1 && hb < beats && seen.length >= 6 ? { hush: { beat: hb, seen, kind } } : {}) };
}
/** A public or loud place that the director emptied (first run of the owner's own idea through the director, Dec 17
 *  2026: "a public setting when the environment is loud" came back as "Kai is the only person ... the platform is
 *  deliberately clear between boarding waves", which is what the owner had just called wrong: "the environment
 *  doesn't seem to be loud, not a lot of talking"). */
const PUBLIC = /\b(public|loud|nois[ey]\w*|busy|crowd\w*|packed|rush hour|bustling|chaos|chaotic|overstimulat\w*|overwhelm\w*|party|club|concert|festival|market|station|subway|metro|train|airport|street|city|mall|caf[eé]|bar|gym|stadium|office)\b/i;
const EMPTIED = /\b(only (?:person|one)|alone|deliberately (?:clear|empty)|clear (?:stretch|centre|center|path|of people)|nobody else|no one else|no other people|empty|deserted|between (?:boarding )?waves)\b/i;
export const emptiedPlace = (idea: string, around: string): string => (PUBLIC.test(idea) && !/\b(empty|alone|deserted|nobody|no one)\b/i.test(idea) ? EMPTIED.exec(around)?.[0] ?? "" : "");
/** Light written onto the product (first job test of the person-led film, Dec 17 2026: "the warm doorway light slides
 *  across the starlight finish" came out as an ear cup glowing orange for a second, and the take's check found the
 *  product wrong in 38 % of its frames; the showpieces had the same with "glowing"). */
const LIT = /\b(glow\w*|gleam\w*|glint\w*|shimmer\w*|sparkl\w*|glisten\w*|catch(?:es|ing)? the (?:\w+ )?light|(?:light|sun|sunlight|sunshine|glare|highlight|reflection)s? (?:\w+ly )?(?:slid(?:es|ing)|travel(?:s|ling|ing)|sweep(?:s|ing)|play(?:s|ing)|danc(?:es|ing)|rak(?:es|ing)|graz(?:es|ing)|glid(?:es|ing)|mov(?:es|ing)|run(?:s|ning)|wash(?:es|ing)|roll(?:s|ing)|flar(?:es|ing)|kiss(?:es|ing)|trac(?:es|ing)) (?:across|over|along|on|down|up|around|off))\b/i;
export const litProduct = (text: string): string => LIT.exec(text)?.[0] ?? "";
/** Acting that films as a pulled face (the first AirPods test, Dec 17 2026: "jaw tight, eyes squeezed shut, shoulders
 *  hunched" came out as a man grimacing with his hands at his ears; the owner: "a regular human wouldn't react like
 *  that, his feelings are more internal"). "" when the person asked for a big reaction themselves. */
const BIG = /\b(grimac\w*|winc\w*|scream\w*|shriek\w*|sob\w*|eyes? (?:are |is )?(?:squeezed|screwed|scrunched)(?: tightly| tight)? shut|squeez\w+ (?:his|her|their) eyes|clutch\w* (?:his|her|their) (?:head|ears|temples)|hands? (?:clapped |clamped |pressed )?(?:over|to|against) (?:his|her|their) (?:ears|head|temples)|covers? (?:his|her|their) ears|jaw drops?|mouth (?:hangs|falls|drops) open|gasps?|doubles? over|stares? into the (?:lens|camera))\b/i;
export const bigActing = (text: string): string => BIG.exec(text)?.[0] ?? "";
/** A camera path that would film as a dull or wrong move, in words for the director; "" when it is a real one. */
export function dullPath(path: AdPathKey[], beats: Array<{ seconds: number }>, start: any, set: any, shape: AdShape, hasProduct: boolean, lead: AdDirection["lead"] = "product"): string {
  const s0 = camOf(start); if (!s0 || !path.length) return "";
  let travel = 0, prev = s0.pos; for (const k of path) { travel += Math.hypot(k.camera.pos[0] - prev[0], k.camera.pos[1] - prev[1], k.camera.pos[2] - prev[2]); prev = k.camera.pos; }
  if (lead !== "product" ? travel < PATH_LIMITS.travel_person : travel < PATH_LIMITS.travel) return lead !== "product" ? `the camera only travels ${Math.round(travel)} m in the whole shot: that films as a slow drift. Start it 6 to 20 metres from the person and come to them through the place, then move around them` : `the camera only travels ${Math.round(travel)} m in the whole shot: that films as a slow drift. Start it 12 to 30 metres from the product and fly in, then go around the product`;
  // (in action the product's part waits on its surface while the payoff has it in their hand, so the layout cannot measure the payoff)
  if (hasProduct && lead !== "action") { const close = Math.max(0, ...path.slice(0, -1).map((k) => { const v = productInStartView(set, shape, k.camera); return v?.ahead && Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1 ? v.tall : 0; }));
    if (path.length > 1 && close < (lead !== "product" ? PATH_LIMITS.close_person : PATH_LIMITS.close)) return `the camera never comes close on the product (at its closest the product is ${Math.round(close * 100)} % of the frame's height): at the end of one of the middle beats it fills at least a ${lead === "person" ? "quarter" : "third"} of the frame, with the camera 0.4 to 0.8 m from it and looking at it`; }
  return "";
}
/** The director's answer, checked against the brief. Throws a short reason the director is given when it is not usable. */
export function adOutlineFrom(out: any, b: AdBrief, o: { /** on these two points (a product opened; a one-take's product not in its first frame) a second answer is taken as it is, and the person is told beside the storyboard */ opened?: "ask_again" | "note" } = {}): AdOutline {
  const people = new Set(b.people.map((p) => p.id)), prods = new Set(b.products.map((p) => p.id));
  const places: AdPlace[] = (Array.isArray(out?.places) ? out.places : []).slice(0, 3).map((p: any, i: number) => ({ id: safeId(p?.id, `place${i + 1}`), name: words(p?.name, 60) || `Place ${i + 1}`, describe: words(p?.describe, 600), ...(p?.set && typeof p.set === "object" ? { set: p.set } : {}) })).filter((p: AdPlace) => p.describe);
  if (!places.length) throw new Error("no place was described");
  let n = 0;
  const scenes: AdScene[] = (Array.isArray(out?.scenes) ? out.scenes : []).slice(0, 4).map((sc: any, si: number) => ({ id: `scene${si + 1}`, place_id: safeId(sc?.place_id, ""), summary: words(sc?.summary, 300),
    shots: (Array.isArray(sc?.shots) ? sc.shots : []).slice(0, 14).map((h: any) => ({ id: `s${++n}`, seconds: Math.round(Number(h?.seconds) * 10) / 10, camera: words(h?.camera, 20).toLowerCase() || "mid",
      cast: [...new Set((Array.isArray(h?.cast) ? h.cast : []).map(String).filter((x: string) => people.has(x)))] as string[], products: [...new Set((Array.isArray(h?.products) ? h.products : []).map(String).filter((x: string) => prods.has(x)))] as string[],
      action: wholeWords(h?.action, AD_LIMITS.action), narration: b.voice_over ? words(h?.narration, 240) : "" })) })).filter((sc: AdScene) => sc.shots.length);
  if (!scenes.length) throw new Error("no shots");
  // a beat longer than the limit loses its last sentences, and with them what happens last (Bloom run 3, Dec 18 2026: "His
  // left index finger hooks the ring-pull and lifts it" was the sentence cut, so the can was drunk unopened): asked again
  if ((o.opened ?? "ask_again") === "ask_again") { const long = (Array.isArray(out?.scenes) ? out.scenes : []).flatMap((sc: any) => (Array.isArray(sc?.shots) ? sc.shots : [])).findIndex((h: any) => words(h?.action, 10_000).length > AD_LIMITS.action);
    if (long >= 0) throw new Error(`beat ${long + 1}'s \`action\` is longer than ${AD_LIMITS.action} characters, so its end would be cut off: say it in fewer words (the camera, then the actions in order), keeping every action`); }
  for (const sc of scenes) if (!places.some((p) => p.id === sc.place_id)) throw new Error(`a scene is in a place that is not in \`places\` (${sc.place_id})`);
  const all = scenes.flatMap((sc) => sc.shots), seconds = Math.round(all.reduce((a, x) => a + x.seconds, 0) * 10) / 10;
  if (all.some((x) => !(x.seconds >= AD_LIMITS.shot[0] && x.seconds <= AD_LIMITS.shot[1]) || !x.action)) throw new Error(`every shot needs an action and ${AD_LIMITS.shot[0]} to ${AD_LIMITS.shot[1]} seconds`);
  if (Math.abs(seconds - b.seconds) > b.seconds * AD_LIMITS.tolerance) throw new Error(`the shots add up to ${seconds} s, not ${b.seconds} s`);
  // (rounding only: the last shot takes the difference, so the film is the length that was priced)
  if (seconds !== b.seconds) { const last = all[all.length - 1]; last.seconds = Math.round((last.seconds + (b.seconds - seconds)) * 10) / 10; if (last.seconds < AD_LIMITS.shot[0]) throw new Error("the last shot is too short"); }
  for (const x of all) if (x.narration && wordCount(x.narration) > Math.ceil(x.seconds * AD_LIMITS.wps)) throw new Error(`a narration line is too long for its ${x.seconds} s shot: "${x.narration.slice(0, 60)}"`);
  // a person in ACTION: the product waits where the action ends, so it comes into the film late (WHERE IT WAITS)
  const inAction = b.format === "one_take" && !!b.guided && b.people.length > 0 && out?.one_take?.direction?.lead === "action";
  const strictNow = (o.opened ?? "ask_again") === "ask_again";
  if (b.products.length) {
    if (inAction ? !all.slice(-2).every((x) => x.products.length) : !all.slice(0, 2).some((x) => x.products.length)) throw new Error(inAction ? "when a person is in action, the product is in the last two beats at least (it waits where the action ends, and they come to it)" : "the product must be in the film by the second shot");
    if (strictNow) {
      const pinned = all.map((x) => pinnedProduct(x.action)).find(Boolean);
      if (pinned) throw new Error(`a beat has the product "${pinned}": nobody carries it like that. While their hands and body are busy it waits where they left it (on a ledge beside their bag, on the bench by their towel), and they come back to it (WHERE IT WAITS)`);
      const self = openedByItself(all);
      if (self >= 0) throw new Error(`in beat ${self + 1} the product is opened but no hand is seen doing it: say which hand holds it and which fingers open it, move by move (HANDS DO IT)`);
      // what the person asked to see done with it is done (Bloom test, Dec 18 2026: "takes a long drink" in the idea; the storyboard ended on the can held up, never drunk)
      const use = USES.exec(b.idea)?.[0];
      if (use && !all.some((x) => x.products.length && (USES.test(x.action) || USED.test(x.action)))) throw new Error(`what the person wants has the product used ("${use}"), and no beat shows it: show it done, move by move, in a beat before the last hold`);
      // drunk before anyone opened it (Bloom run 3, Dec 18 2026: lifted from the ledge in beat 4, drunk in beat 5, never opened)
      const sealed = opensProduct(b.idea) || b.products.some((p) => /\b(ring[- ]?pull|pull[- ]?tab|tab|cap|lid|seal\w*|cork|screw)\b/i.test(p.specs ?? ""));
      const firstOpen = all.findIndex((x) => x.products.length && OPENING.test(x.action)), firstUse = all.findIndex((x, i) => x.products.length && (USES.test(x.action) || USED.test(x.action)) && !(i === firstOpen));
      if (sealed && firstUse >= 0 && (firstOpen < 0 || firstOpen > firstUse)) throw new Error(`in beat ${firstUse + 1} the product is used, but no beat before it shows it being opened: show the hands opening it, move by move, before anyone drinks or uses it (HANDS DO IT)`);
    }
    if (!all[all.length - 1].products.length) throw new Error("the last shot must be the product's payoff shot");
    // the product stays as in its photo unless the person asked to open it: the director is asked once more, then told to the person
    const open = (o.opened ?? "ask_again") === "ask_again" && !opensProduct(b.idea) ? all.find((x) => x.products.length && opensProduct(x.action)) : undefined;
    if (open) throw new Error(`a shot opens or uses up the product ("${(open.action.match(OPENS)?.[0] ?? "").slice(0, 40)}"). It stays closed and whole in every shot, as in its photo: show it picked up, held, carried or turned to the camera`);
  }
  const products = b.products.map((p) => ({ id: p.id, look: wholeWords((Array.isArray(out?.products) ? out.products : []).find((x: any) => String(x?.id) === p.id)?.look, AD_LIMITS.look) }));
  if (products.some((p) => p.look.length < 20)) throw new Error("each product needs a `look` a painter can paint, with its size against a person");
  const text = [out?.title, out?.logline, out?.titles?.open, out?.titles?.end_line, ...all.map((x) => `${x.action} ${x.narration}`)].join(" ");
  if (screenAdText(text, b.brand.name)) throw new Error("the storyboard broke a rule: only this brand, made-up adults only, nothing harmful");
  let one_take: AdOutline["one_take"];
  if (b.format === "one_take") {
    if (scenes.length !== 1) throw new Error("a one-take is one scene in one place");
    if (all.length < 2 || all.length > 6) throw new Error("a one-take has 3 to 5 beats");
    const place = places.find((p) => p.id === scenes[0].place_id)!, bad = setOk(place.set);
    if (bad) throw new Error(`the 3D layout is not usable: ${bad}`);
    const cams: any[] = place.set.cameras, start = cams.find((c) => String(c?.id).toLowerCase() === "start"), end = cams.find((c) => String(c?.id).toLowerCase() === "end");
    if (!start || !end) throw new Error('the layout needs two cameras with the ids "start" and "end"');
    if (!place.set.parts.some((p: any) => /product/i.test(String(p?.label)))) throw new Error('one part of the layout must be the product, labelled "product"');
    // the maker's real size (its specs), not the director's guess: the camera's distances are planned against it
    realSize(place.set, b.products);
    const end_people = (Array.isArray(out?.one_take?.end_people) ? out.one_take.end_people : []).filter((p: any) => people.has(String(p?.id)) && Array.isArray(p.at) && p.at.length >= 2 && p.at.slice(0, 2).every((v: any) => Number.isFinite(Number(v))))
      .map((p: any) => ({ id: String(p.id), at: [Number(p.at[0]), Number(p.at[1])] as [number, number], ...(Number.isFinite(Number(p.yaw)) ? { yaw: Number(p.yaw) } : {}) }));
    // the product is in the first frame: the director is asked once more, then the person is told beside the storyboard
    const unseen = b.products.length && (o.opened ?? "ask_again") === "ask_again" && !inAction ? unseenAtStart(place.set, b.shape, all[0], !!b.guided) : "";
    if (unseen) throw new Error(`the product is not in sight when the shot begins: ${unseen}. Put it inside the start camera's view from the first frame, at least a twentieth of the frame's height, and list it in the first beat's \`products\``);
    one_take = { place_id: place.id, start_camera: "start", end_camera: "end", end_people };
    if (b.guided) {
      const path = adPathFrom(out?.one_take?.path, all, { start, end, startPeople: Array.isArray(place.set.people) ? place.set.people : [], end_people, people, rides: RIDES.test([b.idea, ...all.map((x) => x.action)].join(" ")) });
      const strict = (o.opened ?? "ask_again") === "ask_again", direction = adDirectionFrom(out?.one_take?.direction, all.length, b.people.length > 0, strict);
      if (strict) {
        if (direction.lead === "person") {
          // the product is on them and they stay in one spot: the layout's product part does not move
          const who = b.people[0].id, at0 = (Array.isArray(place.set.people) ? place.set.people : []).find((p: any) => String(p?.id) === who)?.at, part = place.set.parts.find((p: any) => /product/i.test(String(p?.label)));
          if (!Array.isArray(at0)) throw new Error(`the layout's \`people\` must say where ${b.people[0].name} is when the shot begins`);
          const moved = Math.max(0, ...path.map((k) => { const q = k.people.find((x) => x.id === who)?.at; return q ? Math.hypot(q[0] - Number(at0[0]), q[1] - Number(at0[1])) : 0; }));
          if (moved > PATH_LIMITS.stay) throw new Error(`${b.people[0].name} leads the film with the product on them, but moves ${Math.round(moved)} m: keep them in one spot (within a metre and a half), standing or sitting, and let the camera and the world move`);
          if (part && Array.isArray(part.at) && Math.hypot(Number(part.at[0]) - Number(at0[0]), Number(part.at[2]) - Number(at0[1])) > PATH_LIMITS.on_them) throw new Error(`the layout's "product" part is ${Math.round(Math.hypot(Number(part.at[0]) - Number(at0[0]), Number(part.at[2]) - Number(at0[1])) * 10) / 10} m from ${b.people[0].name}: when a person leads, the product is on them, so put the part where they stand, at the height it is worn or held`);
        }
        if (direction.lead === "action" && b.products.length) {
          // the product waits where the action ends: they come to it, so it is within reach of where they stop
          const who = b.people[0].id, endAt = end_people.find((p) => p.id === who)?.at, part = place.set.parts.find((p: any) => /product/i.test(String(p?.label)));
          if (endAt && part && Array.isArray(part.at)) { const gap = Math.hypot(Number(part.at[0]) - endAt[0], Number(part.at[2]) - endAt[1]);
            if (gap > PATH_LIMITS.reach) throw new Error(`the product waits ${Math.round(gap * 10) / 10} m from where ${b.people[0].name} stops: when a person is in action, it waits where the action ends, so they stop within arm's reach of it (under a metre) and pick it up`); }
          // the payoff at true size: the end camera frames them, it is not pushed onto the product (Bloom v3, Dec 18 2026: the end camera 0.42 m from the can made it look as big as his face)
          const cam = path[path.length - 1]?.camera; if (endAt && cam) { const away = Math.hypot(cam.pos[0] - endAt[0], cam.pos[2] - endAt[1]);
            if (away < PATH_LIMITS.held) throw new Error(`the end camera is ${Math.round(away * 100) / 100} m from ${b.people[0].name}: a held product pushed that close to the lens looks far bigger than it is. Frame them with it beside their face from 0.9 to 1.4 metres (TRUE SIZE)`); }
        }
        const dull = dullPath(path, all, start, place.set, b.shape, b.products.length > 0, direction.lead) || (b.products.length ? offSides(path, place.set, b.shape, sidesOf(b)) : ""); if (dull) throw new Error(dull);
        const gone = emptiedPlace(askedFor(b), direction.around);
        if (gone) throw new Error(`\`one_take.direction.around\` says "${gone}", but the idea is a public, busy or loud place: it is full of people (a dozen or more within a few metres, some brushing past, several talking), and the camera threads between them. They are extras with no id. Do not clear the place`);
        if (gone === "" && direction.lead !== "product" && PUBLIC.test(askedFor(b)) && !/\b(empty|alone|deserted|nobody|no one)\b/i.test(askedFor(b)) && direction.extras.length < 6) throw new Error(`\`one_take.direction.extras\` has ${direction.extras.length} people in it, but the place is public and busy: give 10 to 16, each with \`at\`, \`to\` and \`seated\`, most within 3 metres of ${b.people[0].name}, three or four between the start camera and them (beside the camera's line)`);
        // (a product's own name is not light: "Bloom Sparkling Energy" read as "sparkling" light, Bloom test, Dec 18 2026)
        const names = new RegExp(b.products.map((p) => p.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).filter(Boolean).join("|") || "(?!)", "gi");
        const lit = b.products.length ? litProduct(all.filter((x) => x.products.length).map((x) => x.action.replace(names, "the product")).join(" ")) : "";
        if (lit) throw new Error(`a beat has "${lit}" in it: light written onto the product films as a coloured glow painted on it. Say where the product is and how near the camera is; keep the light in the place's description`);
        const big = bigActing(askedFor(b)) ? "" : bigActing([direction.acting, ...all.map((x) => x.action)].join(" "));
        if (big) throw new Error(`the acting has "${big}" in it: that films as a pulled face. A real person in public keeps it in: show the feeling by two or three small things (the jaw, the eyes dropping, a hand tightening, the breath), never by a big face or hands to the head`);
      }
      one_take.path = path; one_take.direction = direction.hush ? { ...direction, filled: [...direction.filled, HUSH_NOTE].slice(0, 9) } : direction;
    }
  }
  // filmed at real speed, with nothing the engine fakes: the director is asked once more, then the person is told
  if ((o.opened ?? "ask_again") === "ask_again") {
    const fx = fakedEffect(askedFor(b)) ? "" : fakedEffect([...places.map((p) => p.describe), ...all.map((x) => x.action)].join(" "));
    if (fx) throw new Error(`the storyboard has "${fx.slice(0, 40)}" in it. Nobody's breath is visible and nothing is in slow motion, in any shot or place description: show cold by frost, clothes and light`);
    const slow = one_take ? slowRun(places.find((p) => p.id === scenes[0].place_id)?.set, one_take.end_people, all) : null;
    if (slow) throw new Error(`${b.people.find((p) => p.id === slow.id)?.name ?? "someone"} runs for ${slow.seconds} s but the layout gives only ${slow.metres} m to go (${slow.speed} m/s): that films as slow motion. Start them at least ${Math.ceil(slow.seconds * RUN_SPEED.usual)} m from where they stop, or have them walk the last steps and arrive`);
  }
  const plot = { hook: words(out?.plot?.hook, 300), build: words(out?.plot?.build, 300), turn: words(out?.plot?.turn, 300), payoff: words(out?.plot?.payoff, 300) };
  if (!plot.hook || !plot.payoff) throw new Error("the plot needs its four beats");
  return { title: words(out?.title, AD_LIMITS.title) || "Film", logline: words(out?.logline, 400), plot, products, places: places.filter((p) => scenes.some((sc) => sc.place_id === p.id)), scenes, seconds: b.seconds, ...(one_take ? { one_take } : {}),
    titles: { open: words(out?.titles?.open, AD_LIMITS.open), end_line: words(out?.titles?.end_line, AD_LIMITS.end_line) || words(b.brand.line, AD_LIMITS.end_line) }, notes: [...claimNotes(text), ...productNotes(all), ...sightNotes({ one_take, places, scenes }, b.shape, b.products.length > 0), ...realNotes({ one_take, places, scenes }, askedFor(b)), ...(one_take?.path && b.products.length && offSides(one_take.path, places.find((p) => p.id === scenes[0].place_id)?.set, b.shape, sidesOf(b)) ? [SIDES_NOTE] : [])] };
}

// ---------------------------------------------------------------------------------------------------
// The cold read: a second model reads only what will be on screen, as someone scrolling past
// ---------------------------------------------------------------------------------------------------
export const AD_READER = [
  "You are someone scrolling on your phone who has never heard of this brand. You get a short film's storyboard: shot by shot, what you will SEE, what a narrator SAYS, and for how long. Nothing else exists for you.",
  "Answer strictly and honestly. `sells`: what is being sold and what it does, as you understood it from the screen. `clear`: true only if you could tell what the product is and why you might want it. `product_shown`: true only if the product itself is clearly on screen early and at the end. `payoff_shown`: true only if the ending is SHOWN by its own big, unmistakable shot. `confusing`: each moment where you would not know what is happening or why (start each with \"Shot N:\"). `score`: 1-10, how well a stranger follows it and would stop scrolling; 8 means every beat lands.",
].join("\n");
export const AD_READ_SCHEMA = { type: "object", additionalProperties: false, required: ["sells", "clear", "product_shown", "payoff_shown", "confusing", "score"],
  properties: { sells: S, clear: { type: "boolean" }, product_shown: { type: "boolean" }, payoff_shown: { type: "boolean" }, confusing: L, score: N } } as const;
export function adScreenOnly(o: AdOutline): string { let n = 0; return o.scenes.flatMap((sc) => sc.shots.map((x) => `Shot ${++n} (${x.seconds} s): ${x.action}${x.narration ? ` | narrator: "${x.narration}"` : ""}`)).join("\n"); }
export const adReadPasses = (r: Omit<AdRead, "rewritten">) => r.score >= 7 && r.clear && r.product_shown && r.payoff_shown;
export async function adColdRead(d: ShortsDeps, o: AdOutline, u: string): Promise<Omit<AdRead, "rewritten"> | null> {
  try {
    const env = d.env ?? process.env;
    const out: any = await askModel(d, { model: env.STUDIO_ADSTUDIO_READER_MODEL || "claude-sonnet-5-5", max_tokens: 1200, system: AD_READER, output_config: { format: { type: "json_schema", schema: AD_READ_SCHEMA } },
      messages: [{ role: "user", content: adScreenOnly(o) }] }, "adstudio_cold_read", u, { attempt_ms: 90_000 });
    return { score: Math.max(1, Math.min(10, Number(out?.score) || 1)), clear: out?.clear === true, product_shown: out?.product_shown === true, payoff_shown: out?.payoff_shown === true, sells: words(out?.sells, 300),
      confusing: (Array.isArray(out?.confusing) ? out.confusing : []).map((t: any) => words(t, 240)).filter(Boolean).slice(0, 8) };
  } catch (e: any) { (d.log ?? console.log)(`[brand] cold read skipped: ${String(e?.message ?? e).slice(0, 120)}`); return null; }
}
export const adReadNotes = (r: Omit<AdRead, "rewritten">) => [
  `Someone who has never heard of the brand read only the screen of your storyboard (score ${r.score}/10).`, `They thought it sells: ${r.sells}`,
  r.clear ? "" : "They could not tell what the product is or why they would want it: show it doing its one job.",
  r.product_shown ? "" : "The product is not clearly on screen early and at the end.",
  r.payoff_shown ? "" : "The ending is not SHOWN by its own big shot: the last shot is the product filling the frame.",
  r.confusing.length ? `Confusing: ${r.confusing.join("; ")}.` : "", "Write it again so a stranger follows every beat. Keep what worked.",
].filter(Boolean).join("\n");

const asked = new Map<string, number[]>();
export function forgetAdBriefs() { asked.clear(); }
/** The layout's product parts take the products' real sizes (width, height, depth in metres), in the order they come;
 *  a part's position is its base, so it stays standing where the director put it. */
export function realSize(set: any, products: readonly AdProduct[]) {
  const parts = (Array.isArray(set?.parts) ? set.parts : []).filter((p: any) => /product/i.test(String(p?.label)));
  products.forEach((p, i) => { if (p.size && parts[i]) parts[i].size = [...p.size]; });
}
/** Which sides of a product there is a photo of, in words for the director (guided films). */
export const adSidesWords = (sides: readonly AdView[] = []) => `photographed from: the front${sides.map((v) => (v === "top" ? ", above" : v === "detail" ? "" : `, the ${v}`)).join("")}${sides.some((v) => v !== "detail") ? "" : " only"}`;
/** The storyboard for a brief: written by the director (asked again once when its answer is not usable), read cold,
 *  and written again once when a stranger could not follow it; the better read is kept. Free for the person. */
export async function writeAdFilm(d: ShortsDeps, u: string, b0: AdBrief, now = Date.now()): Promise<AdOutline> {
  // another brand asked for as a STYLE is turned into the style itself; any other mention of it is still refused
  const style = styleOnly(b0.idea, b0.brand.name), b: AdBrief = style.styles.length ? { ...b0, idea: style.text } : b0;
  const refused = screenAdText(b.idea, b.brand.name); if (refused) throw new ShortsError("brand_refused", refused, 422);
  const recent = (asked.get(u) ?? []).filter((t) => now - t < 3600_000);
  if (recent.length >= AD_LIMITS.per_hour) throw new ShortsError("brand_many", "That is a lot of storyboards for one hour. Try again a little later.", 429);
  asked.set(u, [...recent, now]);
  const user = [`The brand: ${b.brand.name}${b.brand.line ? `. Its line: "${b.brand.line}"` : ""}.`,
    b.products.length ? `The product${b.products.length > 1 ? "s" : ""}: ${b.products.map((p) => `id "${p.id}", ${p.name}: ${p.facts}${b.guided ? `; ${adSidesWords(p.sides)}` : ""}${p.specs ? `; specs: ${p.specs}` : ""}`).join(" | ")}.` : "There is no product to hold: the film is about the brand.",
    b.products.some((p) => p.specs) ? SPECS_RULE : "",
    b.people.length ? `The people you may use: ${b.people.map((p) => `id "${p.id}", ${p.name}: ${p.describe}`).join(" | ")}.` : "No presenter was chosen: use hands and the product only, or nobody.",
    `What the person wants: ${b.idea}`, b.reference ? referenceWords(b.reference) : ""].filter(Boolean).join("\n");
  const ask = async (extra: string): Promise<AdOutline | null> => {
    let why = "";
    // two strict answers, then a third taken as it is (Bloom test, Dec 18 2026: the second answer was taken as it is,
    // so a "stay in one spot" film had its rider travel 21 m and the can ride on his thigh, unchecked)
    for (let n = 0; n < 3; n++) {
      const out = await askDirector(d, { system: AD_WRITER(b), schema: adSchema(b.format, !!b.guided), max_tokens: b.format === "one_take" ? 10000 : 9000, user: [user, extra, n ? `Your last answer was not usable: ${why}. Write it again.` : ""].filter(Boolean).join("\n\n") }, `adstudio_${b.format}`, u);
      try { return adOutlineFrom(out, b, { opened: n < 2 ? "ask_again" : "note" }); } catch (e: any) { why = String(e?.message ?? e).slice(0, 200); (d.log ?? console.log)(`[brand] storyboard not usable: ${why}`); }
    }
    return null;
  };
  let outline = await ask("");
  if (!outline) throw new ShortsError("brand_film_failed", "The storyboard did not come out right. Try again, or say a little more about what happens.", 502, true);
  const first = await adColdRead(d, outline, u);
  if (first && !adReadPasses(first)) {
    const again = await ask(adReadNotes(first)).catch(() => null), second = again ? await adColdRead(d, again, u) : null;
    if (again && second && second.score >= first.score) outline = { ...again, read: { ...second, rewritten: true } };
    else outline = { ...outline, read: { ...first, rewritten: false } };
  } else if (first) outline = { ...outline, read: { ...first, rewritten: false } };
  if (style.styles.length) outline = { ...outline, notes: [styleNote(style.styles), ...outline.notes] };
  // what the film was asked to look like, shown to the person under their storyboard
  return b.reference ? { ...outline, reference: { asset_id: b.reference.asset_id, kind: b.reference.kind, summary: b.reference.summary } } : outline;
}

/** A storyboard changed by the person before making (free): a shot's action or narration, the titles, the film's title.
 *  Lengths, places, people and products stay as written (they are what was priced and checked). */
export function editAdOutline(o: AdOutline, raw: any, own = ""): AdOutline {
  const edits: any[] = Array.isArray(raw?.shots) ? raw.shots.slice(0, 40) : [];
  const scenes = o.scenes.map((sc) => ({ ...sc, shots: sc.shots.map((x) => {
    const e = edits.find((y) => String(y?.id) === x.id); if (!e) return x;
    const action = e.action != null ? wholeWords(e.action, AD_LIMITS.action) : x.action, narration = e.narration != null ? words(e.narration, 240) : x.narration;
    if (!action) throw new ShortsError("brand_edit", "A shot needs something to show.", 400);
    if (narration && wordCount(narration) > Math.ceil(x.seconds * AD_LIMITS.wps)) throw new ShortsError("brand_edit", `That line is too long to say in ${x.seconds} seconds. Say it in fewer words.`, 400);
    return { ...x, action, narration };
  }) }));
  const titles = { open: raw?.titles?.open != null ? words(raw.titles.open, AD_LIMITS.open) : o.titles.open, end_line: raw?.titles?.end_line != null ? words(raw.titles.end_line, AD_LIMITS.end_line) : o.titles.end_line,
    ...((typeof raw?.titles?.show === "boolean" ? raw.titles.show : o.titles.show) === true ? { show: true } : {}) };
  const title = raw?.title != null ? words(raw.title, AD_LIMITS.title) || o.title : o.title;
  // how the sound changes: the person's own settings (how quiet it gets, the chime), on a film that has such a moment
  const h0 = o.one_take?.direction?.hush, hs = raw?.hush;
  const hush = h0 && hs && typeof hs === "object" ? { ...h0, ...(hs.level === "near_silent" || hs.level === "quieter" ? { level: hs.level as "quieter" | "near_silent" } : {}), ...(typeof hs.chime === "boolean" ? { chime: hs.chime } : {}) } : h0;
  const one_take = hush && hush !== h0 ? { ...o.one_take!, direction: { ...o.one_take!.direction!, hush } } : o.one_take;
  const text = [title, titles.open, titles.end_line, ...scenes.flatMap((sc) => sc.shots.map((x) => `${x.action} ${x.narration}`))].join(" ");
  const refused = screenAdText(text, own); if (refused) throw new ShortsError("brand_refused", refused, 422);
  // what the director and the stranger wrote ABOUT the shots was about the old words (live, Dec 16 2026: the logline
  // still said "opens her bottle and takes a steaming sip" after both shots were changed to keep the lid on)
  const before = o.scenes.flatMap((sc) => sc.shots), after = scenes.flatMap((sc) => sc.shots);
  const changed = after.some((x, i) => x.action !== before[i]?.action || x.narration !== before[i]?.narration);
  const { read: _read, ...kept } = o;
  return { ...(changed ? { ...kept, logline: "" } : o), ...(one_take ? { one_take } : {}), title, scenes, titles, notes: [...claimNotes(text), ...productNotes(after), ...(o.notes ?? []).filter((n) => n === SIGHT_NOTE || n === SIDES_NOTE), ...realNotesKept(o.notes ?? [], { one_take: o.one_take, places: o.places, scenes })] }; // (an edit changes words only: where the product stands at the start is as it was)
}
