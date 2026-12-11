// Clone8 Studio: "Caught on camera" product story ads (docs/product-ads/PLAN.md, FORMULA.md, TESTS.md; Dec 8 2026).
//
// What it is: one more format in TikTok Shop Studio. A 10-15 s silent micro-story told like the owner's reference ads:
// something goes wrong on a home camera, baby monitor or phone (the hook, by 1.5 s), the product appears and does its
// one job at human scale, a payoff, then `Comment "WORD"` or a loop. One caption per shot, music, no talking.
//
// How it is made (each step proven in the Dec 8 2026 tests, TESTS.md):
//   1. Plan: Claude writes the story as shots (time, what happens, the device that "films" it, the shot's role and its
//      caption), the comment keyword, the music mood and one honesty line ("This ad shows your product: ...") that
//      the person reads before paying (inform, don't block).
//   2. Render: ONE Seedance reference-to-video take (the TikTok Shop runner, product-only photos as references).
//   3. Measure: the model does not cut where the plan says (up to 0.7 s off, shots merged or added), so the real cuts are
//      found in the file and Claude labels each real shot against the plan (which shot it is, is the product right).
//   4. Finish (ours, never generated): device overlays with a clock that ticks one second per second, the caption of
//      each real shot exactly on its cuts, the keyword line at the end, a music bed under the clip's own sound,
//      -14 LUFS. A real shot under 0.6 s that shows the wrong product is cut out.
// Emoji: libass draws no colour emoji, so each caption line is laid out here (Montserrat measured with opentype, the
// way libass sizes it), the emoji's room is kept with an invisible drawing, and the emoji is overlaid as a Twemoji PNG
// (assets/emoji, CC-BY 4.0; owner's yes Dec 8 2026). Only the emoji in STORY_EMOJI are kept.
//
// Switches: STUDIO_PRODUCT_ADS_ENABLED (admins see the format) and STUDIO_PRODUCT_ADS_OPEN (everyone). Both off.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeJson } from "./studio-clips.js";
import { recordCost } from "./studio-costs.js";
import { command } from "./video-render.js";
import { assFilter, fontsDir } from "./studio-caption-video.js";
import opentype from "opentype.js";
import { resolve as resolvePath } from "node:path";
import { MAX_PROMPT } from "./studio-instruments.js";
import { CATEGORY_LABEL, type ProductFacts } from "./studio-product-looks.js";
import { creditsForCost, creditValueFloor, type PlanLike } from "./studio-pricing.js";
import type { ShopFormat, ShopVariant, Beat } from "./studio-tiktok-shop.js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadImage } from "./studio-products.js";

type Env = Record<string, string | undefined>;
type Deps = { env?: Env; log?: (line: string) => void; fetch?: typeof fetch };

export const productAdsEnabled = (env: Env = process.env) => env.STUDIO_PRODUCT_ADS_ENABLED === "true" || env.STUDIO_PRODUCT_ADS_OPEN === "true";
/** Who sees the story format: everyone once open, admins while only enabled. */
export const storiesOffered = (env: Env, admin: boolean) => env.STUDIO_PRODUCT_ADS_OPEN === "true" || (admin && env.STUDIO_PRODUCT_ADS_ENABLED === "true");

const MODEL = (env: Env) => env.STUDIO_PRODUCT_ADS_MODEL || env.STUDIO_TIKTOK_SHOP_MODEL || "claude-sonnet-5-5";
const clean = (v: unknown, max: number) => String(v ?? "").replace(/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
/** Emoji and pictographs out: libass cannot draw them in colour (see the header). */
/** The emoji a caption may use (one Twemoji PNG each in assets/emoji, named by code points without FE0F). */
export const STORY_EMOJI = "😭 😰 😥 😢 🥹 🥰 😍 🤩 😂 😅 😱 😳 🙄 😤 😴 😌 🤯 👀 ❤️ 💔 💗 💖 ✨ 💡 🛡️ 🔗 🔥 ✅ ❌ ⚠️ 🎁 🎄 🐈 🐕 🐶 🐱 🐾 👵 👴 🏠 🌙 ⏰ 🚨 📦 💪 🙏 👏 🙌 💯 ⭐ 🌟 💤 🧼 🧽 🍳 🚗 🎉 🫶 👇 📱".split(" ");
export const emojiCode = (e: string) => [...e].filter((c) => c !== "\uFE0F").map((c) => c.codePointAt(0)!.toString(16)).join("-");
const EMOJI_CODES = new Set(STORY_EMOJI.map(emojiCode));
const SEG = new Intl.Segmenter("en", { granularity: "grapheme" });
/** Emoji outside STORY_EMOJI out (they could not be drawn); at most 2 kept; spacing tidied. */
export function keepEmoji(t: string): string {
  let n = 0;
  const out = [...SEG.segment(t)].map(({ segment: g }) => {
    if (!/\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}]/u.test(g)) return g;
    return EMOJI_CODES.has(emojiCode(g)) && n++ < 2 ? g : "";
  }).join("");
  return out.replace(/\s+/g, " ").trim();
}
export const noEmoji = (t: string) => t.replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}️‍⃣]/gu, "").replace(/\s+/g, " ").trim();

// ---------------------------------------------------------------------------------------------------
// The format (one entry in TikTok Shop Studio's list)
// ---------------------------------------------------------------------------------------------------
export const STORY_FORMAT: ShopFormat = {
  id: "story", title: "Caught on camera", promise: "The story they can't scroll past.",
  detail: "Something goes wrong on a home camera, a baby monitor or a phone, and your product fixes it. A caption on every cut, music, nobody talking.",
  needs_source: false, uses_cast: false, default_seconds: 15,
  recipe: "A silent micro-story filmed on ordinary devices: a visible problem by 1.5 s, the product's reveal, the product doing its one job at human scale, a payoff.",
};

export type Device = "nightcam" | "homecam" | "doorbell" | "dashcam" | "phone" | "pov";
export const DEVICES: Device[] = ["nightcam", "homecam", "doorbell", "dashcam", "phone", "pov"];
/** How each device looks, for the model (the overlay itself is ours, drawn after). */
/** How each device looks. No "no camera interface" here: the prompt's closing line forbids any text for every device
 *  (live job 5105b84e showed made-up camera words), and repeating it per device cost the shots room (job be2dcc56). */
const DEVICE_LOOK: Record<Device, string> = {
  nightcam: "black-and-white infrared night vision from a fixed camera high in a corner, wide-angle, sensor noise",
  homecam: "fixed security camera high in a room corner or under the eave, wide-angle, daylight; the camera itself never visible",
  doorbell: "doorbell camera at the front door, fisheye, looking out; the camera itself never visible",
  dashcam: "a small camera on the dashboard or windscreen, looking out at the road or back at the front seats as the shot says",
  phone: "handheld phone video at eye level, slightly shaky",
  pov: "first-person phone video, the person's own hands or legs in the frame",
};
export type Role = "problem" | "fix" | "payoff";
export type StoryShot = { from: number; to: number; shot: string; device: Device; role: Role; caption: string };
/** `sound`: "music" = our music bed only, Seedance makes no sound (the default, like the owner's references; no stray
 *  words to replace, so cheaper); "real" = our music over the scene's own sounds (footsteps, a thud), as made by Seedance. */
export type StorySound = "music" | "real";
export type StoryPlan = { voice: "chapters" | "first_person"; place: string; shots: StoryShot[]; cta: string | null; shows: string; music: string; animal: string | null; sound: StorySound };
export type StoryVariant = ShopVariant & { story: StoryPlan };

// ---------------------------------------------------------------------------------------------------
// The plan (Claude): FORMULA.md made into rules
// ---------------------------------------------------------------------------------------------------
const SHOT_SCHEMA = {
  type: "object", additionalProperties: false, required: ["from", "to", "shot", "device", "role", "caption"],
  properties: {
    from: { type: "number" }, to: { type: "number" },
    shot: { type: "string", description: "what the camera sees and what happens, concrete and physical, at most 22 words, the event in the first sentence (six shots must fit the video model's 2,000 characters with the rest)" },
    device: { type: "string", enum: DEVICES },
    role: { type: "string", enum: ["problem", "fix", "payoff"] },
    caption: { type: "string", description: `the on-screen caption while this shot plays, 1-8 words, no hashtags; it may end with 1-2 emoji from this list only: ${STORY_EMOJI.join(" ")}` },
  },
};
const STORY_SCHEMA = {
  type: "object", additionalProperties: false,
  required: ["title", "person", "setting", "place", "animal", "shots", "cta", "shows", "music", "caption", "sound"],
  properties: {
    title: { type: "string", description: "2-4 words naming this story, e.g. 'Night hallway fall'" },
    person: { type: "string", description: "who is in it: age range, look, hair, clothes, at most 25 words; one person (or two) kept the same in every shot; 'hands only' if nobody's face is seen" },
    setting: { type: "string", description: "the real home or place, at most 18 words" },
    place: { type: "string", description: "the camera's place name shown on a security-camera overlay, 1-2 words in capitals, e.g. HALLWAY, BACKYARD, NURSERY, FRONT DOOR; empty if no fixed camera is used" },
    animal: { type: "string", description: "the pet in the story, described the same way every time (species, colour, markings); empty if none" },
    shots: { type: "array", description: "4-7 shots covering the whole length in order", items: SHOT_SCHEMA },
    cta: { type: "string", description: "ONE comment keyword in capitals (e.g. SAFE, LIGHT, HELP) when the story ends on a comment call; empty for a loop" },
    shows: { type: "string", description: "what this ad shows the product doing, in one plain sentence the seller will confirm, e.g. 'The lights switch on by themselves when she walks past at night.'" },
    music: { type: "string", description: "the music bed's mood and style, at most 15 words, instrumental" },
    caption: { type: "string", description: "the post caption: one short line, then 3-5 hashtags" },
    sound: { type: "string", description: "the real sounds heard in the scenes (room tone, footsteps, the product's sounds); never music or speech" },
  },
};
const PLAN_SCHEMA = { type: "object", additionalProperties: false, required: ["variants"], properties: { variants: { type: "array", description: "exactly the number of stories asked for", items: STORY_SCHEMA } } };

export const STORY_SYSTEM = `You write short "caught on camera" product story ads: 10-15 seconds, vertical, silent (music only), one AI video generation that looks like real footage from ordinary devices. Each story is a different concept for the same product. You write the plan, not the prompt.
The shape: a visible, physical problem happens on screen by 1.5 seconds (a fall, an escape, a spill, a mess, something breaking or failing); optionally the usual fix failing; the product's reveal 25-55 % of the way in; the product doing its ONE real job at human scale (hands, a wrist, a pet); a payoff (relief, calm, safe, fun, a hug); the last 1.5-2 s can carry a comment keyword. 4-7 shots, 1.2-4 s each, faster in the middle.
Devices: nightcam (infrared night vision, for night, sleep, babies' rooms, elder care), homecam (pets, elder falls, home, garden), doorbell (front door, deliveries, pets outside), dashcam (car), phone (handheld), pov (first person, hands or legs in frame: set-up, unboxing, kitchen, couch). Problem shots on a fixed camera read as evidence; fix shots are usually phone or pov in warm daylight colour. Night problems: cut the cold infrared look against warm colour for the fix.
Captions: one per shot, 1-8 words, never the comment call (we add the keyword line ourselves), the platform's plain caption voice, no hashtags; most end with 1-2 fitting emoji (😰 for a scare, 💡 for the fix, 🥹 for relief), only from the list given. Chapters voice by default ("The problem", "Problem 1", "VS", "The solution", "One solution for both", or a short stakes line like "3 AM. Dark hallway."). First-person story voice ("My dad fell...", "So I got him this") ONLY when asked for it.
Rules that always hold:
- The product is exactly as in the photos (shape, colour, label, count). It is absent, off or unused before its reveal (never already glowing or in place in a problem shot). The video model sees the product photo for the whole take and puts the product in early shots unless the frame leaves no room for it: frame every problem shot on a part of the place where the product will not stand (the other end of the room, the doorway, the window, the floor where the mess is), or show its future spot plainly empty, and never mention the product in a problem shot.
- Show only what the product really does (from its facts). No exaggerated results: no brand-new-in-seconds, no impossible effects, no claims of health effects, no prices.
- The problem event is big and physical enough to read on a phone (drops to one knee, jumps the fence and is gone), never vague ("stumbles").
- The result shows the same surface, object or place that was worked on.
- One cast kept the same in every shot; a pet described once and kept identical.
- No children or babies on screen (show parents, hands, an empty crib or bed instead). No doctors, nurses or uniforms of authority. No real or famous people, no brands other than the seller's.
- Phone screens are never read: show them out of focus or from the side. Fixed cameras never show their own housing.
- Every word of the shots becomes the video model's instructions, which have a hard limit: be concrete and brief.`;

const ROLES: Role[] = ["problem", "fix", "payoff"];
export function cleanShots(raw: any, seconds: number): StoryShot[] {
  const list = (Array.isArray(raw) ? raw : []).map((s: any) => ({
    from: Math.max(0, Number(s?.from) || 0), to: Number(s?.to) || 0, shot: clean(s?.shot, 240),
    device: (DEVICES as string[]).includes(s?.device) ? s.device as Device : "phone",
    role: (ROLES as string[]).includes(s?.role) ? s.role as Role : "fix",
    caption: keepEmoji(clean(s?.caption, 60)).replace(/[#@]/g, ""),
  })).filter((s) => s.shot).sort((a, b) => a.from - b.from).slice(0, 8);
  if (!list.length) return [{ from: 0, to: seconds, shot: "The product in use, shown clearly.", device: "phone", role: "fix", caption: "" }];
  const out: StoryShot[] = [];
  for (let i = 0; i < list.length; i++) {
    const from = i === 0 ? 0 : out[i - 1].to;
    let to = i === list.length - 1 ? seconds : Math.min(seconds, Math.max(from + 0.8, list[i].to));
    if (to >= seconds && i < list.length - 1) to = Math.min(seconds, from + 0.8);
    out.push({ ...list[i], from: Math.round(from * 10) / 10, to: Math.round(to * 10) / 10 });
    if (to >= seconds) break;
  }
  out[out.length - 1].to = seconds;
  return out.filter((s) => s.to > s.from);
}
const KEYWORD = /^[A-Z][A-Z0-9]{1,11}$/;
const UNIFORM = /\b(doctor|dr\.|physician|nurse|surgeon|dentist|pharmacist|dermatologist|lab ?coat|scrubs|stethoscope|medical professional|white coat)\b/gi;
export function cleanStory(raw: any, seconds: number, voice: StoryPlan["voice"] = "chapters"): StoryVariant {
  const shots = cleanShots(raw?.shots ?? raw?.story?.shots, seconds);
  const src = raw?.story ?? raw;
  // one word only ("SAFE", "LIGHT"): quotes and punctuation around it go, a phrase is not a keyword
  const cta = clean(src?.cta, 40).toUpperCase().replace(/^[^A-Z0-9]+|[^A-Z0-9]+$/g, "");
  const story: StoryPlan = {
    voice: src?.voice === "first_person" ? "first_person" : voice,
    place: clean(src?.place, 16).toUpperCase().replace(/[^A-Z0-9 ]/g, "").trim(),
    shots, cta: KEYWORD.test(cta) ? cta : null,
    shows: clean(src?.shows, 220), music: clean(src?.music, 120) || "warm modern instrumental bed, light beat",
    animal: clean(src?.animal, 120) || null,
    sound: src?.sound === "real" ? "real" : "music",
  };
  const beats: Beat[] = shots.map((s) => ({ from: s.from, to: s.to, shot: s.shot }));
  const person = clean(raw?.person, 300).replace(UNIFORM, "").replace(/\s+/g, " ").trim() || "a person in everyday clothes";
  return {
    title: clean(raw?.title, 40) || STORY_FORMAT.title, hook: shots[0]?.caption ?? "", line: null,
    person, setting: clean(raw?.setting, 240) || "a real, lived-in home",
    beats, caption: clean(raw?.caption, 300), sound: clean(raw?.sound, 160) || "natural room sound",
    story,
  };
}

// ---------------------------------------------------------------------------------------------------
// Templates (Product Ads' own page, studio-product-ads-page.ts): one story shape each
// ---------------------------------------------------------------------------------------------------
// Owner, Dec 10 2026: "make that into its own feature page, with a bunch of different templates ... for all sorts of
// dropshippable / Amazon products". A template is a direction for the planner (which camera catches what, how the
// product comes in, the caption voice), never another engine: every one is the same two takes, labels and captions.
// `film` = its own real example exists (a template is offered only with its film: an example must play the day it
// ships, CLONE8_LOOK 1j). `shape: "showcase"` = no problem shots (one take).
export type StoryTemplate = { id: string; name: string; line: string; best_for: string[]; direction: string; voice?: StoryPlan["voice"]; film: boolean };
export const STORY_TEMPLATES: StoryTemplate[] = [
  { id: "home_cam", name: "Caught on camera", line: "The home camera catches the mess. Your product ends it.", best_for: ["Pets", "Home", "Kids' mess"], film: true,
    direction: "Template: Caught on camera. The problem is caught by a fixed home camera (homecam) in daylight: a pet, a spill, something knocked over, a daily annoyance. Optionally the usual fix fails on a phone. The product comes in by hand (pov), works at pet or hand height (phone), and the last shot is the same home camera, calm." },
  { id: "night_cam", name: "3 AM", line: "Night vision shows what goes wrong in the dark.", best_for: ["Safety", "Sleep", "Elder care"], film: true,
    direction: "Template: 3 AM. The problem happens at night on an infrared camera (nightcam): a stumble in a dark hallway, a pet wrecking the room, a noise, something left on. The first caption is a time and a place (\"3 AM. Dark hallway.\"). The fix is shown in warm daylight by hand (pov), then the same place the next night, now safe or calm (homecam or nightcam)." },
  { id: "yard_cam", name: "Backyard cam", line: "It happened outside. The camera saw it.", best_for: ["Outdoor", "Garden", "Pets", "Deliveries"], film: true,
    direction: "Template: Backyard cam. The problem is caught outside by a fixed outdoor camera (homecam under the eave, or doorbell): a pet escaping, a parcel left in the rain, a gate, a garden or patio mess. The product is put on or set up by hand (phone or pov), then the same outdoor camera shows the problem solved, and a close, warm last shot." },
  { id: "gift", name: "The gift", line: "No problem. Just the moment they open it.", best_for: ["Gifts", "Decor", "Gadgets"], film: true, voice: "first_person",
    direction: "Template: The gift. This template replaces the problem shape: there is NO problem shot, so every shot has the role fix or payoff. Open on the product already working at its most beautiful (phone), then the person it was given to reacting (phone, from behind or the side), the product close, and a wide last shot of the room changed by it. ONE caption for the whole video, the same words on every shot, naming who it is the best gift for (\"The BEST gift for your girlfriend\"). No comment keyword unless asked." },
  { id: "versus", name: "Old way vs this", line: "The usual fix fails. Yours works, side by side.", best_for: ["Cleaning", "Kitchen", "Tools", "Beauty tools"], film: true,
    direction: "Template: Old way vs this. Shot 1 shows the problem close (phone or pov): the stain, the mess, the stuck thing. Shot 2 is the usual fix failing on it, captioned with its plain name (\"Dish soap\"). Then \"VS\" and the product doing the same job on the same surface, clearly better but realistic. The last shot shows the same object, done. Hands only." },
  { id: "dash_cam", name: "Dash cam", line: "The dash cam caught it. Never again.", best_for: ["Car", "Travel", "Commute"], film: true,
    direction: "Template: Dash cam. The problem is caught inside or from the car (dashcam for the road, phone for the cabin): a drink tipping, a phone sliding off, things rolling under the seat, a dark boot. The product is fitted by hand (pov) and the same drive is shown again, calm. Nobody's face; hands, the cabin and the road. Never a crash, speeding or anyone hurt. The car is unbranded and the setting says so: a plain steering wheel hub with no badge, no logo or writing on the dashboard, seats or screen (the first film, job c61800c6, showed a carmaker's badge)." },
  { id: "my_story", name: "My story", line: "Told like a friend would: what happened, what I got.", best_for: ["Family", "Safety", "Health aids"], film: true, voice: "first_person",
    direction: "Template: My story. A first-person story in the captions (\"My dad fell at night...\", \"So I got him this\", \"Now I sleep better\"). The problem is caught on a fixed camera (homecam or nightcam) and is about someone the buyer cares for (a parent, a partner, a pet); the product is given and put on by hand (phone), and the last shots show it in their day. Warm, never frightening: nobody is hurt on screen." },
  { id: "two_problems", name: "Two problems, one fix", line: "Problem 1. Problem 2. One product for both.", best_for: ["Home", "Baby gear", "Organisers"], film: true,
    direction: "Template: Two problems, one fix. Two short problem shots, each its own everyday problem the product solves, captioned \"Problem 1\" and \"Problem 2\" with a few words each (fixed camera or phone). Then \"One solution for both\": the product set up by hand (pov), and one shot for each problem now solved, in the same places." },
];
/** How many of their own pictures (pet, place, person) a seller may add to a story. */
export const STORY_PICTURES = 3;
export const templateById = (id: unknown): StoryTemplate | null => STORY_TEMPLATES.find((t) => t.id === id) ?? null;
/** The templates a viewer is offered: those with a film (an admin also sees the ones still waiting for theirs, held). */
export const templatesOffered = (admin: boolean) => STORY_TEMPLATES.filter((t) => t.film || admin).map(({ direction: _d, ...t }) => ({ ...t, held: !t.film }));

export type StoryPlanInput = { facts: ProductFacts; seconds: number; count: number; notes: string | null; research?: string | null;
  firstPerson?: boolean; keyword?: string | null; people?: Array<{ key: string; name: string; line: string }>; template?: StoryTemplate | null;
  /** an ad the seller wants copied (its frames and words; never sent to the video engine) */ reference?: { frames: Buffer[]; words: string; seconds: number } | null;
  /** the seller's own pictures (pet, place, person), filmed in the ad */ pictures?: Array<{ bytes: Buffer; mediaType: string }>;
  photo: { bytes: Buffer; mediaType: string } | null };
export async function planStories(deps: Deps & { claude?: (body: any) => Promise<any> }, p: StoryPlanInput, userId: string): Promise<{ read: null; variants: StoryVariant[] }> {
  const env = deps.env ?? process.env;
  const n = Math.max(1, Math.min(6, Math.floor(p.count) || 3));
  const f = p.facts, content: any[] = [];
  if (p.photo) content.push({ type: "text", text: "The product photo:" }, { type: "image", source: { type: "base64", media_type: p.photo.mediaType, data: p.photo.bytes.toString("base64") } });
  for (const [i, pic] of (p.pictures ?? []).entries()) content.push({ type: "text", text: `The seller's own picture ${i + 1}:` }, { type: "image", source: { type: "base64", media_type: pic.mediaType, data: pic.bytes.toString("base64") } });
  if (p.reference?.frames.length) {
    content.push({ type: "text", text: `An ad the seller wants copied (${Math.round(p.reference.seconds)} s; ${p.reference.frames.length} frames in order). Copy its story shape: how the problem is caught, the cameras, the order and pacing of the shots, where the product comes in, the caption style and voice. Never copy its product, brand, people or exact words; your story is about the seller's product, filmed fresh.` });
    for (const b of p.reference.frames) content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: b.toString("base64") } });
    if (p.reference.words) content.push({ type: "text", text: `What is said in it: "${p.reference.words.slice(0, 800)}". Our ads have nobody talking: carry its message in the captions, in new words.` });
  }
  const kw = p.keyword ? clean(p.keyword, 12).toUpperCase().replace(/[^A-Z0-9]/g, "") : "";
  content.push({ type: "text", text: [
    `Product: ${f.name} (${CATEGORY_LABEL[f.category] ?? f.category}). ${f.line ?? ""}`.trim(),
    f.colour ? `Main colour: ${f.colour}.` : null, f.label_text ? `Label words: ${f.label_text}.` : null,
    f.use ? `What it really does, where and how it is used: ${f.use}` : null,
    p.research ? `What we know about this product (its real use, its buyers):\n${p.research}` : null,
    p.people?.length ? `The person in the stories: ${p.people.map((x) => `${x.name} (${x.line})`).join("; ")}. Describe their clothes, not their face.` : null,
    p.template ? `${p.template.direction}\nEvery story follows this template; they differ in the problem, the place and the first shot.` : null,
    p.pictures?.length ? `The seller's own pictures are attached after the product photo (${p.pictures.length}): their pet, home or people. Use what they show: describe the animal exactly as pictured in "animal", the place as pictured in "setting", a person as pictured in "person" (clothes and look, never a name). Whatever they show appears in the story.` : null,
    p.firstPerson ? "Write the captions as a first-person story (the buyer telling it)." : "Write the captions in the chapters voice.",
    kw ? `End every story on the comment keyword ${kw}.` : "Choose per story: a comment keyword ending or a loop.",
    `Length: exactly ${p.seconds} seconds. Write ${n} different stories (different problem, device, place and first shot).`,
    p.notes ? `The seller's notes (follow them unless they break a rule): ${p.notes}` : null,
  ].filter(Boolean).join("\n") });
  const out = await (deps.claude ?? ((body: any) => claudeJson({ env, log: deps.log, fetch: deps.fetch } as any, body, "product_ads_plan", userId)))({
    model: MODEL(env), max_tokens: 5000, system: STORY_SYSTEM,
    output_config: { format: { type: "json_schema", schema: PLAN_SCHEMA } }, messages: [{ role: "user", content }],
  });
  const people = p.people ?? [];
  const variants = (Array.isArray(out?.variants) ? out.variants : []).slice(0, n)
    .map((v: any) => cleanStory(v, p.seconds, p.firstPerson ? "first_person" : "chapters"))
    .map((v: StoryVariant) => (kw ? { ...v, story: { ...v.story, cta: kw } } : v))
    .map((v: StoryVariant, i: number) => (people.length ? { ...v, who: people[i % people.length].key } : v));
  if (!variants.length) throw Object.assign(new Error("The plan came back empty. Try again."), { code: "shop_plan_failed", status: 502 });
  return { read: null, variants };
}

// ---------------------------------------------------------------------------------------------------
// The prompt (ours, from the plan; within MAX_PROMPT)
// ---------------------------------------------------------------------------------------------------
const cut = (t: string, n: number) => { if (t.length <= n) return t; const s = t.slice(0, n); const i = s.lastIndexOf(" "); return (i > n * 0.6 ? s.slice(0, i) : s).replace(/[,;:\s]+$/, ""); };
/** A plan line without its own closing stop (the prompt adds punctuation). */
const dot = (t: string) => t.replace(/[.\s]+$/, "");
/** A shot line shortened to whole sentences (its event kept whole; live job be2dcc56 lost "shoves the pot off" to a
 *  word cut); a first sentence longer than the room is cut at a word. */
export function cutSentences(t: string, n: number): string {
  if (t.length <= n) return t;
  let out = "";
  for (const m of t.match(/[^.!?]+[.!?]+(\s+|$)|[^.!?]+$/g) ?? [t]) { if ((out + m).trimEnd().length > n) break; out += m; }
  return out.trim() || cut(t, n);
}
/** `part`: a two-take story (splitStory) makes its problem shots as their own take WITHOUT the product photo and
 *  without a word about the product ("problem"), and the rest from the reveal on with it ("main"). */
export function compileStoryPrompt(v: StoryVariant, facts: ProductFacts, seconds: number, o: { cast: boolean; refs: number; part?: "problem" | "main"; pictures?: number }, max = MAX_PROMPT): string {
  const s = v.story;
  const product = [facts.name, facts.colour ? `(${facts.colour})` : null, facts.label_text ? `with the label "${cut(facts.label_text, 100)}"` : null].filter(Boolean).join(" ");
  const firstFix = s.shots.find((x) => x.role !== "problem");
  const reveal = firstFix && firstFix.from > 0 ? firstFix.from : null, problemTake = o.part === "problem";
  const devices = [...new Set(s.shots.map((x) => x.device))].map((d) => `${d}: ${DEVICE_LOOK[d]}`).join("; ");
  const build = (shotCap: number, personCap: number, caps: number[] = []) => [
    `${seconds}-second 9:16 photorealistic video, ${s.shots.length} shots, hard cuts at the times below. Real footage from ordinary devices, never cinematic, no slow motion. Devices: ${devices}.`,
    o.cast ? `The person is the one in the first reference image (same face and hair in every shot). They wear: ${cut(v.person, personCap)}.` : v.person === "hands only" ? "Only hands and forearms are seen." : /^hands only/i.test(v.person) ? `${dot(cut(v.person, personCap))}. The same hands and sleeves in every shot.` : `People: ${dot(cut(v.person, personCap))}. Same faces and clothes in every shot.`,
    s.animal ? `The animal: ${dot(cut(s.animal, 100))}, identical in every shot.` : null,
    `Setting: ${dot(cut(v.setting, 120))}.`,
    problemTake ? null : `Keep the EXACT product from the ${o.cast ? "other " : ""}reference images: ${product}. Same shape, colour, label and count in every shot; never invent text or logos.${o.part === "main" ? "" : reveal != null ? ` It first appears at ${reveal.toFixed(1)} s; before that it is not in the picture at all.` : " It is not seen or not in use before its reveal."}`,
    problemTake || !facts.use ? null : `It only does this: ${cut(facts.use, 140)}.`,
    // the seller's own pictures (Product Ads): after the product photos in the main take, the first ones in the problem take
    o.pictures ? `${o.pictures === 1 ? "One reference image" : `${o.pictures} reference images`}${problemTake ? "" : " after the product photos"} ${o.pictures === 1 ? "is" : "are"} the seller's own pet, home or people: they appear exactly as pictured.` : null,
    s.shots.map((x, i) => `${x.from.toFixed(1)}-${x.to.toFixed(1)}s (${x.device}${x.role === "problem" && !problemTake ? ", no product" : ""}): ${cutSentences(x.shot, caps[i] ?? shotCap)}`).join("\n"),
    // a music-only story is made without sound (generate_audio false): its sound line would only cost room
    s.sound === "music" ? null : `Sound: ${cut(v.sound, 100)}. Nobody speaks, no music.`,
    "No text of any kind in the picture: no camera interface, timestamps, logos, watermarks or letters. Real contact and gravity.",
  ].filter(Boolean).join("\n\n");
  // the fixed text is kept short; the shots shrink in small steps, so they keep as much of their event as fits (live job
  // be2dcc56: 240 -> 180 -> 130 -> ... jumped down to 50 and cut the first shot to "... and a potted")
  for (let shotCap = 240; shotCap >= 40; shotCap -= 5) {
    const person = Math.min(220, shotCap);
    if (build(shotCap, person).length > max) continue;
    // the room a whole-sentence cut left unused goes to the shots in turn, each up to its whole text: the ending (the
    // product working), the hook shot, then the middle
    const caps = s.shots.map(() => shotCap), last = caps.length - 1;
    for (const i of [last, 0, ...caps.map((_, k) => k).filter((k) => k > 0 && k < last)]) {
      for (const n of [s.shots[i].shot.length, ...Array.from({ length: 20 }, (_, k) => s.shots[i].shot.length - (k + 1) * 10)]) {
        if (n <= caps[i]) break;
        const next = caps.map((c, j) => (j === i ? n : c));
        if (build(shotCap, person, next).length <= max) { caps[i] = n; break; }
      }
    }
    return build(shotCap, person, caps);
  }
  return cut(build(40, 40), max);
}

// ---------------------------------------------------------------------------------------------------
// Two takes (Dec 9 2026): the problem shots without the product photo
// ---------------------------------------------------------------------------------------------------
// Within one take the product photo wins over any wording: 3 of the first 4 live stories showed the product in the
// problem shots, and be2dcc56 opened on it already set up. The problem shots are now their own take, made from the
// words alone (Seedance text-to-video, or reference-to-video with only the cast picture), so the product cannot be in
// them; the rest is the main take with the product photo. Both are billed per second, so 4 s + 11 s costs what 15 s
// does. STUDIO_PRODUCT_ADS_SPLIT=false keeps one take.
export const splitOn = (env: Env = process.env) => env.STUDIO_PRODUCT_ADS_SPLIT !== "false";
/** A take is 4-15 whole seconds (Seedance). */
export const MIN_TAKE = 4;
/** Where the problem take ends: the reveal (the first shot after the problem shots), on a whole second, leaving both
 *  takes at least 4 s; null when the story has no problem shot or is too short to split. */
export function splitAt(story: StoryPlan, seconds: number): number | null {
  const first = story.shots.findIndex((x) => x.role !== "problem");
  if (first <= 0 || seconds < MIN_TAKE * 2) return null;
  return Math.min(seconds - MIN_TAKE, Math.max(MIN_TAKE, Math.round(story.shots[first].from)));
}
/** The plan with its reveal moved to `at`: problem shots scaled into [0, at], the rest into [at, seconds]. */
export function snapStory(v: StoryVariant, seconds: number, at: number): StoryVariant {
  const shots = v.story.shots, first = shots.findIndex((x) => x.role !== "problem"), r = shots[first].from;
  const map = (t: number) => Math.round((t <= r ? (t / r) * at : at + ((t - r) / (seconds - r)) * (seconds - at)) * 100) / 100;
  const moved = shots.map((x) => ({ ...x, from: map(x.from), to: map(x.to) }));
  return { ...v, beats: moved.map((x) => ({ from: x.from, to: x.to, shot: x.shot })), story: { ...v.story, shots: moved } };
}
/** One take's part of the plan, its times starting at 0. */
export function storyPart(v: StoryVariant, from: number, to: number): StoryVariant {
  const shots = v.story.shots.filter((x) => x.from >= from - 1e-6 && x.to <= to + 1e-6).map((x) => ({ ...x, from: Math.round((x.from - from) * 100) / 100, to: Math.round((x.to - from) * 100) / 100 }));
  return { ...v, beats: shots.map((x) => ({ from: x.from, to: x.to, shot: x.shot })), story: { ...v.story, shots } };
}
/** The text-only twin of a reference endpoint (the problem take when no cast picture goes with it). */
export const textEndpoint = (endpoint: string) => endpoint.replace(/\/reference-to-video$/, "/text-to-video");
export type ProblemTake = { endpoint: string; params: Record<string, any>; inputs: Record<string, string[]>; seconds: number; usd?: number; cost_usd?: number | null };
/** The room picture's request and the line both takes get when it was made (`endpoint` = the reference model the
 *  problem take moves to, since it then has a picture to follow). */
export type StoryRoom = { prompt: string; line: string; endpoint: string };
export type StorySplit = { at: number; variant: StoryVariant; main: { prompt: string; seconds: number }; problem: ProblemTake; room: StoryRoom };
/** Live story 5 (job b61f239d, Dec 10 2026): the two takes were two different rooms (honey wood floor and a white
 *  lamp, then pale laminate and another sofa). One picture of the place, with the pet in it, is made first and given
 *  to both takes as their last reference image. No product and no person in it. */
export function storyRoom(v: StoryVariant, endpoint: string, o: { pet?: boolean } = {}): StoryRoom {
  const pet = v.story.animal && o.pet !== false ? dot(cut(v.story.animal, 110)) : null;
  return {
    endpoint,
    prompt: `Ordinary phone photo of ${dot(cut(v.setting, 160))}. Wide view from a corner of the place at eye level, the whole floor and the walls in view, natural daylight, lived-in, slightly imperfect, photorealistic.${pet ? ` ${pet} sits on the floor a few steps away, whole body in view.` : ""} No people. No products or toys on the floor. No text, logos or watermarks.`,
    line: `The LAST reference image is the place${pet ? " and the animal" : ""}: every shot is filmed in this exact place (same floor, walls, furniture and windows)${pet ? ", with this exact animal" : ""}; the light and the camera follow each shot.`,
  };
}
/** The two takes of a story, or null for one take. */
export function splitStory(v: StoryVariant, facts: ProductFacts, seconds: number, o: { cast: string | null; refs: number; pictures?: string[]; endpoint: string; resolution: string; env?: Env }): StorySplit | null {
  if (!splitOn(o.env)) return null;
  const at = splitAt(v.story, seconds);
  if (at == null) return null;
  const variant = snapStory(v, seconds, at);
  const sound = v.story.sound === "real";
  // both prompts leave room for the room line, which joins them only when the picture was made (withRoom)
  const pics = o.pictures ?? [];
  // with the seller's own pictures the room picture draws no animal (theirs is pictured)
  const room = storyRoom(variant, o.endpoint, { pet: !pics.length }), max = MAX_PROMPT - room.line.length - 2;
  const problemPrompt = compileStoryPrompt(storyPart(variant, 0, at), facts, at, { cast: !!o.cast, refs: 0, part: "problem", pictures: pics.length }, max);
  return {
    at, variant, room,
    main: { prompt: compileStoryPrompt(storyPart(variant, at, seconds), facts, seconds - at, { cast: !!o.cast, refs: o.refs, part: "main", pictures: pics.length }, max), seconds: seconds - at },
    problem: {
      endpoint: o.cast || pics.length ? o.endpoint : textEndpoint(o.endpoint), seconds: at, inputs: o.cast || pics.length ? { image_urls: [...(o.cast ? [o.cast] : []), ...pics] } : {},
      params: { prompt: problemPrompt, duration: at, resolution: o.resolution, aspect_ratio: "9:16", generate_audio: sound },
    },
  };
}
/** ffmpeg arguments joining the problem take before the main take (hard cut, the main take's size, 24 fps); their
 *  own sound only when both have it (a music-only story has none: our music goes on after). */
export function joinTakesArgs(problem: string, main: string, out: string, size: { w: number; h: number }, audio: boolean): string[] {
  const v = (i: number) => `[${i}:v:0]scale=${size.w}:${size.h}:force_original_aspect_ratio=increase,crop=${size.w}:${size.h},fps=24,setsar=1,format=yuv420p[v${i}]`;
  const chain = audio ? `${v(0)};${v(1)};[0:a:0]aresample=48000[a0];[1:a:0]aresample=48000[a1];[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]` : `${v(0)};${v(1)};[v0][v1]concat=n=2:v=1:a=0[v]`;
  return ["-v", "error", "-nostdin", "-y", "-i", problem, "-i", main, "-filter_complex", chain, "-map", "[v]", ...(audio ? ["-map", "[a]", "-c:a", "aac", "-b:a", "160k"] : []),
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-movflags", "+faststart", out];
}

/** A take's request with the room picture as its last reference image and the room line under its prompt. */
export function withRoom(body: Record<string, any>, url: string, line: string): Record<string, any> {
  body.image_urls = [...(Array.isArray(body.image_urls) ? body.image_urls : []).slice(0, 8), url];
  body.prompt = `${String(body.prompt ?? "")}\n\n${line}`;
  return body;
}
const ROOM_ENDPOINT = "bytedance/seedream/v5.5/text-to-image";
/** The room picture's link for this job: made once (its key is kept in the job's progress, so a restart does not pay
 *  twice), then signed again each time. Null when it could not be made: the story is then made as before, the problem
 *  take from words alone, never failed for a picture. */
export async function makeStoryRoom(sb: SupabaseClient, deps: Deps & { sleep?: (ms: number) => Promise<void>; now?: () => number }, job: any, renew: (p: Record<string, any>) => Promise<void>): Promise<string | null> {
  const env = deps.env ?? process.env, log = deps.log ?? (() => undefined), f = deps.fetch ?? fetch, room: StoryRoom | undefined = job?.options?.shop?.room;
  if (!room || job.progress?.room === "none") return null;
  const sign = async (key: string) => { const s = await sb.storage.from("studio-outputs").createSignedUrl(key, 7200); return s.error || !s.data ? null : s.data.signedUrl; };
  if (job.progress?.room_key) return sign(String(job.progress.room_key));
  try {
    if (!env.FAL_KEY) throw new Error("no picture key");
    const { falSubmit, falPoll } = await import("./studio-fal.js");
    const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms))), now = deps.now ?? Date.now;
    await renew({ note: "Setting the scene" });
    const q = await falSubmit(f, env, ROOM_ENDPOINT, { prompt: room.prompt, image_size: { width: 1072, height: 1424 }, num_images: 1, output_format: "jpeg", enable_safety_checker: true, watermark: false, sync_mode: false });
    let res: any = null; const t0 = now();
    for (;;) { if (now() - t0 > 4 * 60_000) throw new Error("the room picture took too long"); const r = await falPoll(f, env, q); if (r.state === "done") { res = r.result; break; } await sleep(3000); }
    const url = res?.images?.[0]?.url; if (!url) throw new Error("no room picture came back");
    // billed once it is made, whatever happens to it after
    recordCost({ job_id: job.id, user_id: job.user_id ?? null, tool: "instrument", provider: "fal", product: ROOM_ENDPOINT, source: "product_ads_room", units: { images: 1 }, usd: STORY_ROOM_USD, basis: "list", ref: `fal:${q.request_id}`, note: "a story's room picture, given to both takes" });
    const img = await f(url); if (!img.ok) throw new Error(`room download ${img.status}`);
    const key = `${job.user_id}/${job.id}/${job.lease_token}/room.jpg`;
    const up = await sb.storage.from("studio-outputs").upload(key, Buffer.from(await img.arrayBuffer()), { contentType: "image/jpeg", upsert: true });
    if (up.error) throw up.error;
    await renew({ room_key: key });
    log(`[product-ads] room picture ${JSON.stringify({ job: job.id, request: q.request_id })}`);
    return sign(key);
  } catch (e: any) {
    if (e?.code === "lease_lost" || /lease_lost/.test(String(e?.message ?? e))) throw e;
    log(`[product-ads] room picture left out ${JSON.stringify({ job: job?.id, error: String(e?.message ?? e).slice(0, 160) })}`);
    await renew({ room: "none" });
    return null;
  }
}

/** The problem take joined in front of the main take, in place (studio-instruments.ts). */
export async function joinTakes(problem: string, main: string, deps: { run?: Run; probe?: (file: string) => Promise<string>; probeAudio?: (file: string) => Promise<string> } = {}): Promise<void> {
  const run = deps.run ?? ffmpeg;
  const size = (await videoSize(main, deps.probe).catch(() => null)) ?? { w: 720, h: 1280 };
  const audio = (await hasAudio(problem, deps.probeAudio).catch(() => false)) && (await hasAudio(main, deps.probeAudio).catch(() => false));
  const out = `${main}.joined.mp4`;
  await run(joinTakesArgs(problem, main, out, size, audio));
  await writeFile(main, await readFile(out));
  await rm(out, { force: true }).catch(() => undefined);
}

// ---------------------------------------------------------------------------------------------------
// After the render: real cuts, real shots labelled, the overlay, music
// ---------------------------------------------------------------------------------------------------
type Run = (args: string[]) => Promise<Buffer>;
const ffmpeg: Run = (args) => command("ffmpeg", args, undefined, 300_000);
/** The real cuts in a clip (scene changes), in seconds. */
export async function findCuts(file: string, run: Run = ffmpeg, threshold = 0.25): Promise<number[]> {
  const out = (await run(["-hide_banner", "-nostdin", "-i", file, "-vf", `select='gt(scene,${threshold})',showinfo`, "-an", "-f", "null", "-"])).toString();
  return [...out.matchAll(/pts_time:([0-9.]+)/g)].map((m) => Number(m[1])).filter((t) => t > 0.2);
}
export type RealShot = { from: number; to: number; plan: number; product: "right" | "wrong" | "absent" };
/** Real shots from cuts: [0, c1], [c1, c2], ... [cn, end]; a shot shorter than 0.25 s is merged into the one before. */
export function realSpans(cuts: number[], seconds: number): Array<{ from: number; to: number }> {
  const marks = [0, ...cuts.filter((c) => c > 0 && c < seconds - 0.2).sort((a, b) => a - b), seconds];
  const out: Array<{ from: number; to: number }> = [];
  for (let i = 0; i < marks.length - 1; i++) {
    const a = marks[i], b = marks[i + 1];
    if (out.length && b - a < 0.25) out[out.length - 1].to = b; else out.push({ from: a, to: b });
  }
  return out;
}
const LABEL_SCHEMA = {
  type: "object", additionalProperties: false, required: ["shots"],
  properties: { shots: { type: "array", items: { type: "object", additionalProperties: false, required: ["plan", "product"], properties: {
    plan: { type: "integer", description: "the number of the planned shot this real shot shows (1-based); 0 if none" },
    product: { type: "string", enum: ["right", "wrong", "absent"], description: "right = the product is in view and matches the photo; wrong = a product is in view but its shape, colour, label or count differs; absent = not in view" },
  } } } },
};
/** Claude reads the middle frame of every real shot against the plan and the product photo. Falls back to time overlap. */
export async function labelShots(deps: Deps & { claude?: (body: any) => Promise<any>; run?: Run }, job: any, file: string, spans: Array<{ from: number; to: number }>, story: StoryPlan, photo: { bytes: Buffer; mediaType: string } | null): Promise<RealShot[]> {
  const env = deps.env ?? process.env, log = deps.log ?? (() => undefined);
  const byTime = (s: { from: number; to: number }) => { let best = 0, over = -1; story.shots.forEach((p, i) => { const o = Math.min(s.to, p.to) - Math.max(s.from, p.from); if (o > over) { over = o; best = i + 1; } }); return best; };
  const fallback = () => spans.map((s) => ({ ...s, plan: byTime(s), product: "right" as const }));
  if (!env.ANTHROPIC_API_KEY && !deps.claude) return fallback();
  const dir = await mkdtemp(join(tmpdir(), "studio-story-label-"));
  try {
    const run = deps.run ?? ffmpeg, content: any[] = [];
    if (photo) content.push({ type: "text", text: "The product photo:" }, { type: "image", source: { type: "base64", media_type: photo.mediaType, data: photo.bytes.toString("base64") } });
    content.push({ type: "text", text: `The planned shots:\n${story.shots.map((p, i) => `${i + 1}. (${p.device}, ${p.role}) ${p.shot}`).join("\n")}\n\nBelow, one frame from the middle of each real shot of the finished video, in order. For each, say which planned shot it shows and whether the product is right, wrong or absent.` });
    for (let i = 0; i < spans.length; i++) {
      const f = join(dir, `${i}.jpg`);
      await run(["-v", "error", "-nostdin", "-y", "-ss", ((spans[i].from + spans[i].to) / 2).toFixed(3), "-i", file, "-frames:v", "1", "-vf", "scale=360:-2", f]);
      content.push({ type: "text", text: `Real shot ${i + 1} (${spans[i].from.toFixed(2)}-${spans[i].to.toFixed(2)} s):` }, { type: "image", source: { type: "base64", media_type: "image/jpeg", data: (await readFile(f)).toString("base64") } });
    }
    const v = await (deps.claude ?? ((body: any) => claudeJson({ env, log, fetch: deps.fetch } as any, body, "product_ads_labels", job.user_id)))({
      model: MODEL(env), max_tokens: 800, system: "You label the shots of an AI-made product ad. Be strict about the product's shape, colour, label and count; ignore lighting and camera.",
      output_config: { format: { type: "json_schema", schema: LABEL_SCHEMA } }, messages: [{ role: "user", content }],
    });
    const got = Array.isArray(v?.shots) ? v.shots : [];
    return spans.map((s, i) => {
      const g = got[i] ?? {}, plan = Number(g.plan);
      return { ...s, plan: plan >= 1 && plan <= story.shots.length ? plan : byTime(s), product: ["right", "wrong", "absent"].includes(g.product) ? g.product : "right" };
    });
  } catch (e: any) { log(`[product-ads] labels by time ${JSON.stringify({ job: job?.id, error: String(e?.message ?? e).slice(0, 160) })}`); return fallback(); }
  finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}
/** Short shots (< 0.6 s) that show the wrong product: cut out (T2 had a 0.46 s shot of a plug-in light). */
export function shotsToDrop(shots: RealShot[]): RealShot[] { return shots.filter((s) => s.product === "wrong" && s.to - s.from < 0.6 && s.from > 0); }

/** Times in hundredths, always rounded DOWN, for the ASS file and the emoji alike: live job 5105b84e (Dec 8 2026) showed
 *  one frame (11.208 s at 24 fps) with the old words and the new emoji, because the caption said 11.21 and the emoji
 *  the exact 11.2083; rounded down, both change on the cut's own frame. */
export const cs = (s: number) => Math.floor(s * 100 + 1e-6) / 100;
const t = (s: number) => { const v = cs(s), h = Math.floor(v / 3600), m = Math.floor((v % 3600) / 60), r = v - h * 3600 - m * 60; return `${h}:${String(m).padStart(2, "0")}:${r.toFixed(2).padStart(5, "0")}`; };
const esc = (s: string) => s.replace(/[{}\\]/g, "").replace(/\n/g, " ");
const pad = (n: number) => String(n).padStart(2, "0");
/** The clock on a device overlay: one event per second so it ticks; `start` is the wall time at `from`. */
function clockEvents(from: number, to: number, start: Date, kind: "monitor" | "cam", style: string): string[] {
  const ev: string[] = [];
  for (let k = 0; from + k < to - 0.01 && k < 600; k++) {
    const a = from + k, b = Math.min(to, from + k + 1);
    const d = new Date(start.getTime() + k * 1000), H = d.getHours(), h12 = H % 12 || 12;
    const text = kind === "monitor" ? `${pad(d.getMonth() + 1)}/${pad(d.getDate())}/${d.getFullYear()}  ${pad(h12)}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${H < 12 ? "AM" : "PM"}`
      : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}  ${pad(H)}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    ev.push(`Dialogue: 1,${t(a)},${t(b)},${style},,0,0,0,,${text}`);
  }
  return ev;
}
const BRACKETS = "m 0 0 l 70 0 l 70 6 l 6 6 l 6 70 l 0 70";
/** The whole overlay for a finished story, on a 1080x1920 canvas: captions per real shot, device HUDs, the keyword
 *  line, the optional AI note. `shots` are the real shots after any cut-out, on the final timeline. */
// ---- caption layout: our own lines, so the emoji can be placed exactly ----------------------------------------------
export const CAP = { size: 66, top: 300, maxWidth: 900, centre: 540, lineGap: 1.0 };
let capFont: any = null;
const font = (env: Env) => (capFont ??= opentype.loadSync(join(fontsDir(env), "Montserrat-ExtraBold.ttf")));
/** libass sizes a font so its win ascent + descent fill the font size (calibrated Dec 8 2026 on ffmpeg 5: 1 px off). */
const em = (f: any, size: number) => (size * f.unitsPerEm) / (f.tables.os2.usWinAscent + f.tables.os2.usWinDescent);
export type CapLine = { x: number; y: number; width: number; parts: Array<{ text: string } | { emoji: string; x: number }> };
/** A caption laid out on the 1080x1920 canvas: lines centred and wrapped at CAP.maxWidth, each emoji given a square
 *  the size of the text's em (its x is the square's left edge). */
export function layoutCaption(text: string, env: Env = process.env, top = CAP.top): { lines: CapLine[]; emojiSize: number; ascent: number } {
  const f = font(env), e = em(f, CAP.size), unit = e / f.unitsPerEm, E = Math.round(e * 1.08);
  const w = (s: string) => f.getAdvanceWidth(s, f.unitsPerEm) * unit;
  type Tok = { text: string } | { emoji: string };
  const words: Tok[][] = [];   // a word = its pieces (text and emoji), split on spaces
  for (const word of text.split(" ").filter(Boolean)) {
    const pieces: Tok[] = [];
    for (const { segment: g } of SEG.segment(word)) {
      if (EMOJI_CODES.has(emojiCode(g))) pieces.push({ emoji: emojiCode(g) });
      else { const last = pieces[pieces.length - 1]; if (last && "text" in last) last.text += g; else pieces.push({ text: g }); }
    }
    words.push(pieces);
  }
  const width = (ws: Tok[][]) => ws.reduce((sum, ps, i) => sum + (i ? w(" ") : 0) + ps.reduce((a, p) => a + ("text" in p ? w(p.text) : E), 0), 0);
  const rows: Tok[][][] = [];
  for (const word of words) {
    const row = rows[rows.length - 1];
    if (row && width([...row, word]) <= CAP.maxWidth) row.push(word); else rows.push([word]);
  }
  const lineH = Math.round(CAP.size * CAP.lineGap);
  const lines = rows.map((row, i) => {
    const lw = width(row), x0 = Math.round(CAP.centre - lw / 2);
    let x = x0; const parts: CapLine["parts"] = [];
    row.forEach((ps, k) => {
      if (k) { const sp = w(" "); const last = parts[parts.length - 1]; if (last && "text" in last) last.text += " "; else parts.push({ text: " " }); x += sp; }
      for (const p of ps) {
        if ("text" in p) { const last = parts[parts.length - 1]; if (last && "text" in last) last.text += p.text; else parts.push({ text: p.text }); x += w(p.text); }
        else { parts.push({ emoji: p.emoji, x: Math.round(x) }); x += E; }
      }
    });
    return { x: x0, y: top + i * lineH, width: Math.round(lw), parts };
  });
  return { lines, emojiSize: E, ascent: (f.tables.os2.usWinAscent * e) / f.unitsPerEm };
}
/** One caption's events: a line per event at its own position; an emoji's room is an invisible drawing of its size. */
function captionEvents(text: string, from: number, to: number, env: Env, emoji: EmojiPlacement[]): string[] {
  const { lines, emojiSize: E, ascent } = layoutCaption(text, env);
  return lines.map((ln) => {
    const body = ln.parts.map((p) => ("text" in p ? esc(p.text) : `{\\alpha&HFF&\\p1}m 0 0 l ${E} 0 l ${E} 1 l 0 1{\\p0\\alpha&H00&}`)).join("");
    for (const p of ln.parts) if ("emoji" in p) emoji.push({ file: p.emoji, x: p.x, y: Math.round(ln.y + ascent - E * 0.86), size: E, from: cs(from), to: cs(to) });
    return `Dialogue: 2,${t(from)},${t(to)},Cap,,0,0,0,,{\\an7\\pos(${ln.x},${ln.y})}${body}`;
  });
}
/** An emoji to overlay, on the 1080x1920 canvas. */
export type EmojiPlacement = { file: string; x: number; y: number; size: number; from: number; to: number };

export function storyOverlayAss(story: StoryPlan, shots: RealShot[], seconds: number, o: { label: boolean; now: Date; env?: Env }): string { return storyOverlay(story, shots, seconds, o).ass; }
/** The whole overlay: the ASS file and the emoji to lay over it. */
export function storyOverlay(story: StoryPlan, shots: RealShot[], seconds: number, o: { label: boolean; now: Date; env?: Env }): { ass: string; emoji: EmojiPlacement[] } {
  const env = o.env ?? process.env, emoji: EmojiPlacement[] = [];
  const ev: string[] = [];
  // captions: the caption of each real shot's planned shot; neighbours with the same words become one event.
  // The hook caption always opens the video (live job 08b7dc3d, Dec 8 2026: the first real shot was labelled as planned
  // shot 2, so the video opened on the second line); a caption that repeats the comment call is left to the keyword
  // line (the planner wrote "Comment PLAY" into the last shot too, so it flashed for 0.2 s before ours).
  const callsComment = (x: string) => !!story.cta && (/\bcomment\b/i.test(x) || new RegExp(`\\b${story.cta}\\b`).test(x));
  const caps: Array<{ from: number; to: number; text: string }> = [];
  // Captions never go back: live job d0178137 (Dec 10 2026) cut back to the hands for 1.2 s at 9.88 s, that shot was
  // labelled as planned shot 3 again, and "Hands-free play" went back to "The solution". A shot labelled as an earlier
  // planned shot keeps the caption already reached (the camera overlays below still follow each shot's own label).
  let ctaAt = seconds, reached = 1;
  shots.forEach((s, i) => {
    const plan = i === 0 ? 1 : Math.max(reached, s.plan);
    reached = plan;
    const text = keepEmoji(story.shots[plan - 1]?.caption ?? "").replace(/[{}\\]/g, "");
    if (!text) return;
    if (callsComment(text)) { if (s.from >= seconds - 3.5) ctaAt = Math.min(ctaAt, s.from); return; }
    const last = caps[caps.length - 1];
    if (last && last.text === text && Math.abs(last.to - s.from) < 0.05) last.to = s.to; else caps.push({ from: s.from, to: s.to, text });
  });
  const ctaFrom = story.cta ? Math.max(0, Math.min(seconds - 1.8, ctaAt)) : seconds;
  for (const c of caps) { const to = Math.min(c.to, ctaFrom); if (to - c.from > 0.15) ev.push(...captionEvents(c.text, c.from, to, env, emoji)); }
  if (story.cta) ev.push(...captionEvents(`Comment "${story.cta}" for the link 🔗`, ctaFrom, seconds, env, emoji));
  // device overlays on the real shots that were "filmed" on a fixed camera; each camera shot gets its own wall time
  let night = new Date(o.now); night.setHours(2, 13, 52, 0);
  let day = new Date(o.now); day.setHours(14, 14, 18, 0);
  const place = esc(story.place || "CAM 01");
  // a story with a night camera happens at night: every camera clock follows that night (T2 showed 14:14 on a night shot)
  const atNight = story.shots.some((x) => x.device === "nightcam");
  for (const s of shots) {
    const dev = story.shots[s.plan - 1]?.device;
    if (dev === "nightcam") {
      ev.push(`Dialogue: 1,${t(s.from)},${t(s.to)},Hud,,0,0,0,,{\\an7\\pos(40,40)\\p1}${BRACKETS}{\\p0}`,
        `Dialogue: 1,${t(s.from)},${t(s.to)},Hud,,0,0,0,,{\\an7\\pos(1040,40)\\frz-90\\p1}${BRACKETS}{\\p0}`,
        `Dialogue: 1,${t(s.from)},${t(s.to)},Hud,,0,0,0,,{\\an7\\pos(40,1880)\\frz90\\p1}${BRACKETS}{\\p0}`,
        `Dialogue: 1,${t(s.from)},${t(s.to)},Hud,,0,0,0,,{\\an7\\pos(1040,1880)\\frz180\\p1}${BRACKETS}{\\p0}`,
        `Dialogue: 1,${t(s.from)},${t(s.to)},Rec,,0,0,0,,{\\an7\\pos(78,74)}{\\c&H2828EB&}●{\\c&HFFFFFF&} REC`,
        `Dialogue: 1,${t(s.from)},${t(s.to)},Small,,0,0,0,,{\\an7\\pos(80,124)}CAM 01  ${place}`,
        `Dialogue: 1,${t(s.from)},${t(s.to)},Small,,0,0,0,,{\\an9\\pos(1000,78)}IR   71°F  48%`,
        `Dialogue: 1,${t(s.from)},${t(s.to)},Small,,0,0,0,,{\\an3\\pos(1000,1838)}1.0x`,
        ...clockEvents(s.from, s.to, night, "monitor", "Clock"));
      night = new Date(night.getTime() + (s.to - s.from) * 1000 + 47 * 60_000);   // later the same night
    } else if (dev === "homecam" || dev === "doorbell") {
      ev.push(`Dialogue: 1,${t(s.from)},${t(s.to)},Small,,0,0,0,,{\\an7\\pos(40,96)}{\\c&H2828EB&}●{\\c&HFFFFFF&} ${dev === "doorbell" ? "FRONT DOOR" : place}`,
        ...clockEvents(s.from, s.to, atNight ? night : day, "cam", "CamClock"));
      if (atNight) night = new Date(night.getTime() + (s.to - s.from) * 1000 + 21 * 60_000);
      else day = new Date(day.getTime() + (s.to - s.from) * 1000 + 26 * 60_000);
    }
  }
  if (o.label) ev.push(`Dialogue: 3,${t(0)},${t(seconds)},Note,,0,0,0,,AI-generated`);
  const ass = ["[Script Info]", "ScriptType: v4.00+", "PlayResX: 1080", "PlayResY: 1920", "WrapStyle: 2", "ScaledBorderAndShadow: yes", "",
    "[V4+ Styles]", "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    // the platform's plain caption: white, black edge, centred, upper third under the top bar, never in the bottom 35 %
    "Style: Cap,Montserrat ExtraBold,66,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,6,0,8,90,90,300,1",
    "Style: Hud,Space Mono,40,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1",
    "Style: Rec,Space Mono,40,&H00FFFFFF,&H00FFFFFF,&H80000000,&H00000000,-1,0,0,0,100,100,0,0,1,2,0,7,0,0,0,1",
    "Style: Small,Space Mono,32,&H00FFFFFF,&H00FFFFFF,&H80000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,7,0,0,0,1",
    "Style: Clock,Space Mono,38,&H00FFFFFF,&H00FFFFFF,&H80000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,1,80,0,76,1",
    "Style: CamClock,Space Mono,36,&H00FFFFFF,&H00FFFFFF,&H80000000,&H00000000,-1,0,0,0,100,100,0,0,1,3,0,7,40,0,40,1",
    "Style: Note,Poppins SemiBold,44,&H00FFFFFF,&H00FFFFFF,&H70000000,&H70000000,0,0,0,0,100,100,1,0,3,10,0,2,60,60,96,1", "",
    "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text", ...ev, ""].join("\n");
  return { ass, emoji };
}

/** Music for a story at the 50 % floor (ElevenLabs Music list $0.15 a minute). Added to the story's price. */
export const MUSIC_USD_PER_MINUTE = 0.15;
export const storyMusicUsd = (seconds: number) => Math.round((seconds / 60) * MUSIC_USD_PER_MINUTE * 10000) / 10000;
/** What a story costs beyond its Seedance take, priced in so the 50 % floor holds (owner's yes Dec 8 2026, "Yes, deploy
 *  both", after the first live story, job 08b7dc3d, booked $2.79 against 329 credits = 47.4 %):
 *  - the music bed (ElevenLabs Music list $0.15 a minute);
 *  - a sound bed when Seedance speaks in a silent story (ElevenLabs sound effects, 40 credits a second at the Pro rate;
 *    it ran on that first story: "Thank you." was heard), counted on every story;
 *  - Claude: the plan, the product check and the shot labels (booked $0.0459 on that story; $0.05 counted). */
export const STORY_CLAUDE_USD = 0.05;
export const storyBedUsd = (seconds: number) => Math.round(seconds * 40 * 0.000165 * 10000) / 10000;
/** The sound bed is only possible with the scene's own sound ("real"); music-only stories have no sound to replace. */
/** The picture of the room both takes are filmed in (Seedream 5.5 at 1.5k, list price; makeStoryRoom). */
export const STORY_ROOM_USD = 0.03;
export const storyExtraUsd = (seconds: number, real = true) => Math.round((storyMusicUsd(seconds) + (real ? storyBedUsd(seconds) : 0) + STORY_CLAUDE_USD + STORY_ROOM_USD) * 10000) / 10000;
export const storyExtraCredits = (plans: PlanLike[], seconds: number, real = true) => creditsForCost(storyExtraUsd(seconds, real), creditValueFloor(plans));

/** Whether the clip has a sound track (a music-only story is rendered without one). */
export async function hasAudio(file: string, probe?: (file: string) => Promise<string>): Promise<boolean> {
  const txt = probe ? await probe(file) : (await command("ffprobe", ["-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0", file], undefined, 30_000)).toString();
  return txt.trim().length > 0;
}
/** The clip's picture size (ffprobe). */
export async function videoSize(file: string, probe?: (file: string) => Promise<string>): Promise<{ w: number; h: number }> {
  const txt = probe ? await probe(file) : (await command("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", file], undefined, 30_000)).toString();
  const [w, h] = txt.trim().split(/[,x\s]+/).map(Number);
  if (!(w > 0 && h > 0)) throw new Error("no video size");
  return { w, h };
}
export type StoryFinish = { shots: RealShot[]; dropped: number; music: boolean; overlay: boolean; seconds: number };
/** Finishes a story clip in place. Never throws: a clip without its finish is still the person's clip. */
export async function finishStoryVideo(deps: Deps & { run?: Run; probe?: (file: string) => Promise<string>; probeAudio?: (file: string) => Promise<string>; claude?: (body: any) => Promise<any>; music?: (prompt: string, seconds: number) => Promise<Buffer>; photo?: { bytes: Buffer; mediaType: string } | null; now?: Date }, job: any, file: string, seconds: number): Promise<StoryFinish | null> {
  const env = deps.env ?? process.env, log = deps.log ?? (() => undefined), s = job?.options?.shop ?? {};
  const story: StoryPlan | undefined = s.variant?.story;
  if (!story || !(seconds > 0)) return null;
  const run = deps.run ?? ffmpeg;
  const dir = await mkdtemp(join(tmpdir(), "studio-story-"));
  try {
    // 1. real shots, labelled
    const cuts = await findCuts(file, run).catch(() => [] as number[]);
    let shots = await labelShots({ ...deps, run }, job, file, realSpans(cuts, seconds), story, deps.photo ?? null);
    // 2. a short wrong-product shot is cut out; later shots move up
    const drop = shotsToDrop(shots);
    let length = seconds;
    if (drop.length) {
      const keep = shots.filter((x) => !drop.includes(x));
      const withAudio = await hasAudio(file, deps.probeAudio).catch(() => true);
      const parts = keep.map((x, i) => `[0:v]trim=${x.from.toFixed(3)}:${x.to.toFixed(3)},setpts=PTS-STARTPTS[v${i}]` + (withAudio ? `;[0:a]atrim=${x.from.toFixed(3)}:${x.to.toFixed(3)},asetpts=PTS-STARTPTS[a${i}]` : "")).join(";");
      const cat = keep.map((_, i) => (withAudio ? `[v${i}][a${i}]` : `[v${i}]`)).join("") + `concat=n=${keep.length}:v=1:a=${withAudio ? 1 : 0}[v]${withAudio ? "[a]" : ""}`;
      const cutFile = join(dir, "cut.mp4");
      await run(["-v", "error", "-nostdin", "-y", "-i", file, "-filter_complex", `${parts};${cat}`, "-map", "[v]", ...(withAudio ? ["-map", "[a]", "-c:a", "aac"] : []), "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", cutFile]);
      await writeFile(file, await readFile(cutFile));
      let at = 0; shots = keep.map((x) => { const d = x.to - x.from, y = { ...x, from: at, to: at + d }; at += d; return y; });
      length = at;
    }
    // 3. music (ours to choose, priced into the story)
    let music: string | null = null;
    if (env.ELEVENLABS_API_KEY || deps.music) {
      try {
        const prompt = `${story.music}, instrumental, no vocals, made for a short product ad`;
        const mp3 = await (deps.music ?? (async (p: string, secs: number) => { const { composeMusic } = await import("./studio-eleven.js"); return composeMusic({ env, log, fetch: deps.fetch } as any, { prompt: p, length_seconds: Math.ceil(secs) }); }))(prompt, length);
        music = join(dir, "music.mp3"); await writeFile(music, mp3);
        recordCost({ job_id: job.id, user_id: job.user_id ?? null, tool: "instrument", provider: "elevenlabs", product: "music", source: "product_ads_music", units: { seconds: Math.ceil(length) }, usd: storyMusicUsd(length), basis: "estimated", note: "ElevenLabs Music list $0.15/min" });
      } catch (e: any) { log(`[product-ads] music left out ${JSON.stringify({ job: job.id, error: String(e?.message ?? e).slice(0, 160) })}`); music = null; }
    }
    // 4. one pass: the overlay, its emoji (Twemoji PNGs, scaled from the 1080x1920 canvas to the clip), the music under
    //    the clip's own sound, -14 LUFS
    const a = join(dir, "o.ass"), out = join(dir, "out.mp4");
    const ov = storyOverlay(story, shots, length, { label: s.label === true, now: deps.now ?? new Date(), env });
    await writeFile(a, ov.ass);
    const size = await videoSize(file, deps.probe).catch(() => null);
    const emojiDir = env.STUDIO_EMOJI_DIR || resolvePath(process.cwd(), "assets/emoji");
    const placed = size ? ov.emoji : [];
    const sx = size ? size.w / 1080 : 1, sy = size ? size.h / 1920 : 1;
    const inputs = ["-i", file, ...(music ? ["-i", music] : []), ...placed.flatMap((e) => ["-i", join(emojiDir, `${e.file}.png`)])];
    const first = music ? 2 : 1;
    const video = [`[0:v]${assFilter(a, env)}[c0]`, ...placed.map((e, i) => {
      const w = Math.max(2, Math.round(e.size * sx)), h = Math.max(2, Math.round(e.size * sy));
      return `[${first + i}:v]scale=${w}:${h}[e${i}];[c${i}][e${i}]overlay=${Math.round(e.x * sx)}:${Math.round(e.y * sy)}:enable='between(t,${e.from.toFixed(3)},${(e.to - 0.001).toFixed(3)})'[c${i + 1}]`;
    })].join(";");
    // a music-only story has no sound track of its own: the music alone (or silence if the music failed)
    const own = await hasAudio(file, deps.probeAudio).catch(() => true);
    const fade = `afade=t=out:st=${Math.max(0, length - 0.8).toFixed(3)}:d=0.8`;
    const audio = music && own ? `[0:a]volume=0.35[na];[1:a]atrim=0:${length.toFixed(3)},${fade},volume=0.9[mu];[na][mu]amix=inputs=2:normalize=0[mx];[mx]loudnorm=I=-14:TP=-1:LRA=11[a]`
      : music ? `[1:a]atrim=0:${length.toFixed(3)},${fade},loudnorm=I=-14:TP=-1:LRA=11[a]`
      : own ? "[0:a]loudnorm=I=-14:TP=-1:LRA=11[a]"
      : `anullsrc=r=44100:cl=stereo,atrim=0:${length.toFixed(3)}[a]`;
    await run(["-v", "error", "-nostdin", "-y", ...inputs, "-filter_complex", `${video};${audio}`,
      "-map", `[c${placed.length}]`, "-map", "[a]", "-c:v", "libx264", "-preset", "veryfast", "-crf", "19", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-ar", "44100", "-t", length.toFixed(3), "-movflags", "+faststart", out]);
    await writeFile(file, await readFile(out));
    log(`[product-ads] finished ${JSON.stringify({ job: job.id, cuts: cuts.length, shots: shots.map((x) => `${x.from.toFixed(2)}:${x.plan}:${x.product[0]}`), dropped: drop.length, music: !!music })}`);
    return { shots, dropped: drop.length, music: !!music, overlay: true, seconds: length };
  } catch (e: any) { log(`[product-ads] finish skipped ${JSON.stringify({ job: job?.id, error: String(e?.message ?? e).slice(0, 160) })}`); return null; }
  finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}

export type StoryCheck = { ok: boolean | null; problem?: string | null; early?: number };
/** The product check of a story, from its real-shot labels (not the end frame: a story may end on the pet with the
 *  product out of shot, live job ff398c2b, Dec 9 2026). Wrong = a kept shot shows a different product; not seen = no fix
 *  or payoff shot shows it; `early` counts problem shots where it already shows (FORMULA.md: absent before the reveal;
 *  2 of the first 3 live stories had it). A note for us: a story is never refunded on this check (creditsCharged). */
export function storyCheck(f: { shots?: Array<{ plan: number; product: string }> } | null | undefined, story: StoryPlan): StoryCheck {
  const shots = f?.shots;
  if (!shots?.length) return { ok: null };
  const role = (x: { plan: number }) => story.shots[x.plan - 1]?.role;
  const wrong = shots.filter((x) => x.product === "wrong").length;
  const seen = shots.some((x) => x.product === "right" && role(x) !== "problem");
  const early = shots.filter((x) => x.product !== "absent" && role(x) === "problem").length;
  const problem = wrong ? `The product looks different in ${wrong} shot${wrong > 1 ? "s" : ""}` : !seen ? "The product is not seen after the problem" : null;
  return { ok: !problem, problem, ...(early ? { early } : {}) };
}

/** The runner's entry (studio-instruments.ts): the product photo for the shot labels, then the finish. */
export async function finishStoryForJob(sb: SupabaseClient, deps: Deps, job: any, file: string, seconds: number): Promise<StoryFinish | null> {
  let photo: { bytes: Buffer; mediaType: string } | null = null;
  try { const img = await loadImage(sb, job.user_id, String(job.options?.product ?? job.options?.shop?.product)); photo = { bytes: img.bytes, mediaType: img.mediaType }; } catch { photo = null; }
  return finishStoryVideo({ ...deps, photo }, job, file, seconds);
}
