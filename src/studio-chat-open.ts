// The chat hands a request to the tool page that makes it (owner, Dec 7 2026: "they enter the @ and say how many clips
// they want, and it forwards them to the generate page with all their settings ready, and whatever they missed they
// can still fill out; follow that structure for all things they can generate"). The model calls open_tool with the
// settings the person's words give; this file checks every value against what the page offers, drops what it cannot
// use (saying so), names what is still to choose, and the app opens the page with the rest filled in. Nothing is made
// or charged here: the page shows the exact price and the person presses Generate there.
import { randomUUID } from "node:crypto";

export type OpenPage = "clips" | "live" | "town" | "stories" | "motivation" | "image" | "cliffhanger" | "shop" | "remake" | "splitscreen" | "editing" | "captions" | "connect";
export type OpenCard = {
  id: string; page: OpenPage; label: string;
  /** the values the page takes, in the page's own words (the app maps them into its form) */
  fields: Record<string, string | number | boolean>;
  /** what is filled in, as the card lists it */
  lines: string[];
  /** what the person still chooses on the page */
  missing: string[];
  /** first reply of a chat started from the home box: the app opens the page by itself */
  auto?: boolean;
};

type Tools = Record<string, boolean | undefined>;
const LABEL: Record<OpenPage, string> = {
  clips: "Clips", live: "Live Clips", town: "Block Town story", stories: "Faceless story", motivation: "Motivation video", image: "Create image",
  cliffhanger: "Cliffhanger", shop: "TikTok Shop", remake: "Remake", splitscreen: "Split screen", editing: "Editing Studios", captions: "Captions",
  connect: "Link your accounts",
};
/** Whether this person can use the page now (the same switches the app reads). */
const OPEN: Record<OpenPage, (t: Tools) => boolean> = {
  clips: (t) => !!t.clips, live: (t) => !!t.live_clips, town: (t) => !!t.story_styles, stories: (t) => !!t.story_explainer, motivation: (t) => !!t.motivation,
  image: (t) => !!t.image, cliffhanger: (t) => !!t.drama, shop: (t) => !!t.tiktok_shop, remake: (t) => !!t.clone, splitscreen: (t) => !!t.splitscreen,
  editing: (t) => !!t.editing_studios, captions: (t) => !!t.captions,
  // posting to their own socials is on (the chat passes social.enabled in as `social`)
  connect: (t) => !!t.social,
};
export const OPEN_PAGES = Object.keys(LABEL) as OpenPage[];
export const openPagesFor = (tools: Tools) => OPEN_PAGES.filter((p) => OPEN[p](tools));

export class OpenError extends Error { constructor(public code: string, message: string) { super(message); } }

const LENGTHS = ["short", "standard", "long", "minute"] as const;
const LENGTH_WORDS: Record<string, string> = { short: "about 15-30 s", standard: "about 30 s", long: "45-90 s", minute: "just over a minute (61-70 s)" };
const CAPTION_STYLES = ["bold_pop", "pill", "one_word", "karaoke", "neon", "comic", "bubble", "boxed", "minimal", "subtitle", "typewriter", "luxe", "marker", "headline"];
const IMAGE_SHAPES = ["auto", "9:16", "2:3", "3:4", "1:1", "4:3", "3:2", "16:9", "21:9"];
const SHAPE_WORDS: Record<string, string> = { vertical: "9:16", portrait: "9:16", tiktok: "9:16", reel: "9:16", story: "9:16", shorts: "9:16", landscape: "16:9", horizontal: "16:9", wide: "16:9", youtube: "16:9", square: "1:1" };
const VIBES = ["romance", "thriller", "comedy", "horror", "custom"];

const words = (s: string) => s.split(/\s+/).filter(Boolean).length;
const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\r/g, "").trim().slice(0, max) : "");
const oneLine = (v: unknown, max: number) => text(v, max).replace(/\s+/g, " ");
const nearest = (v: unknown, allowed: number[]): number | null => { const n = Number(v); return Number.isFinite(n) && n > 0 ? allowed.reduce((a, b) => (Math.abs(b - n) < Math.abs(a - n) ? b : a), allowed[0]) : null; };
const count = (v: unknown, max: number): number | null => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= 1 ? Math.min(n, max) : null; };
function lengthOf(v: unknown): (typeof LENGTHS)[number] | null {
  const s = String(v ?? "").toLowerCase();
  if ((LENGTHS as readonly string[]).includes(s)) return s as (typeof LENGTHS)[number];
  const n = Number(s.replace(/[^\d.]/g, ""));
  if (/min/.test(s) || n >= 60) return "minute";
  if (n >= 40) return "long"; if (n >= 25) return "standard"; if (n > 0) return "short";
  return null;
}
function captionsOf(v: unknown): string | null | undefined {
  if (v === false || v === "none" || v === "off") return null;
  if (v === true || v === "on" || v === "yes") return "bold_pop";
  const s = String(v ?? "").toLowerCase().replace(/[\s-]+/g, "_");
  return CAPTION_STYLES.includes(s) ? s : undefined;
}
const YOUTUBE = /^https?:\/\/(www\.|m\.)?(youtube\.com\/(watch\?|shorts\/|live\/)|youtu\.be\/)\S+$/i;
const VOD = /^https:\/\/(www\.)?(twitch\.tv\/videos\/\d{6,12}|kick\.com\/[a-z0-9_-]{2,40}\/videos\/[0-9a-f-]{36})$/i;
/** "@kaicenat", "kaicenat", "twitch.tv/kaicenat", "kick.com/xqc" → platform and login */
export function channelOf(raw: unknown, platform?: unknown): { platform: "twitch" | "kick"; login: string } | null {
  const s = String(raw ?? "").trim();
  const url = /^(?:https?:\/\/)?(?:www\.)?(twitch\.tv|kick\.com)\/([a-z0-9_-]{2,40})\/?$/i.exec(s);
  if (url) return { platform: url[1].toLowerCase().startsWith("kick") ? "kick" : "twitch", login: url[2].toLowerCase() };
  const at = /^@?([a-z0-9_-]{2,40})$/i.exec(s);
  if (!at) return null;
  return { platform: String(platform ?? "").toLowerCase() === "kick" ? "kick" : "twitch", login: at[1].toLowerCase() };
}

/** Check what the model asked for and build the card. Throws OpenError with a reason the model can act on. */
export function openCard(tools: Tools, raw: any, opts: { auto?: boolean } = {}): OpenCard {
  const page = String(raw?.page ?? "") as OpenPage;
  if (!OPEN_PAGES.includes(page)) throw new OpenError("open_unknown", `No page called "${raw?.page ?? ""}". Pages: ${openPagesFor(tools).join(", ")}`);
  if (!OPEN[page](tools)) throw new OpenError("open_closed", `${LABEL[page]} is not open for this person right now; do not offer it`);
  const f = raw?.fields && typeof raw.fields === "object" ? raw.fields : {};
  const fields: OpenCard["fields"] = {}, lines: string[] = [], missing: string[] = [];
  const clipSettings = (max: number) => {
    const n = count(f.count, max); if (n) { fields.count = n; lines.push(`${n} clip${n === 1 ? "" : "s"}`); }
    const l = lengthOf(f.length); if (l) { fields.length = l; lines.push(`Length: ${LENGTH_WORDS[l]}`); }
    const c = captionsOf(f.captions); if (c) { fields.captions = c; lines.push(`Captions: ${c.replace(/_/g, " ")}`); } else if (c === null) { fields.captions = "none"; lines.push("No captions"); }
  };
  switch (page) {
    case "clips": {
      const url = String(f.url ?? "").trim();
      if (url && !YOUTUBE.test(url)) throw new OpenError("open_field", "Clips takes a YouTube video link here (a stream on Twitch or Kick is page live)");
      if (url) { fields.url = url; lines.push(`Video: ${url}`); } else missing.push("the YouTube link (or a file to upload)");
      clipSettings(50);
      if (f.format === "original" || /whole|full|original|landscape/i.test(String(f.format ?? ""))) { fields.format = "original"; lines.push("Whole frame, not cropped"); }
      else if (f.format) { fields.format = "vertical"; lines.push("Vertical 9:16"); }
      break;
    }
    case "live": {
      const url = String(f.url ?? "").trim();
      if (url && VOD.test(url)) { fields.url = url; lines.push(`Broadcast: ${url}`); }
      else {
        const ch = channelOf(f.channel ?? url, f.platform);
        if (!ch) throw new OpenError("open_field", "Live Clips needs a Twitch or Kick channel name (\"@name\") or a past broadcast's link");
        fields.platform = ch.platform; fields.channel = ch.login;
        lines.push(`${ch.platform === "kick" ? "Kick" : "Twitch"}: @${ch.login}`);
        missing.push("which broadcast to clip (the page lists them, the newest first)");
      }
      clipSettings(50);
      break;
    }
    case "town": {
      const script = text(f.script, 4000);
      if (script) {
        const n = words(script);
        if (n < 12 || n > 400) throw new OpenError("open_field", `A Block Town script is 12 to 400 words; this one is ${n}. Ask them to shorten it, or offer to tighten it and show the new words first`);
        fields.script = script; lines.push(`Your script, word for word (${n} words, about ${Math.round(n / 3)} s)`);
      }
      const topic = oneLine(f.topic, 600);
      if (topic.length >= 6) { fields.topic = topic; lines.push(`About: ${topic}`); } else if (!script) missing.push("what the story is about");
      const s = nearest(f.seconds, [30, 45, 60, 90, 120]); if (s && !script) { fields.seconds = s; lines.push(`${s} s`); }
      break;
    }
    case "stories": {
      const topic = oneLine(f.topic, 600);
      if (topic.length >= 6) { fields.topic = topic; lines.push(`About: ${topic}`); } else missing.push("what it shows");
      const s = nearest(f.seconds, [30, 50]); if (s) { fields.seconds = s; lines.push(`${s} s`); }
      break;
    }
    case "motivation": {
      const script = text(f.script, 3000);
      if (script) {
        const n = words(script);
        if (n < 50 || n > 290) throw new OpenError("open_field", `A motivation script is 50 to 290 words; this one is ${n}. Use it as the topic instead, or ask them to adjust it`);
        fields.script = script; lines.push(`Your script (${n} words)`);
      } else {
        const topic = oneLine(f.topic, 600);
        if (topic.length >= 6) { fields.topic = topic; lines.push(`About: ${topic}`); } else missing.push("the topic or a script");
        const s = nearest(f.seconds, [30, 45, 60, 90]); if (s) { fields.seconds = s; lines.push(`${s} s`); }
      }
      const shape = SHAPE_WORDS[String(f.shape ?? "").toLowerCase()] ?? String(f.shape ?? "");
      if (shape === "9:16" || shape === "16:9") { fields.shape = shape; lines.push(shape === "9:16" ? "Vertical 9:16" : "Wide 16:9"); }
      break;
    }
    case "image": {
      const prompt = text(f.prompt, 2000);
      if (prompt) { fields.prompt = prompt; lines.push(`Prompt: ${prompt.length > 90 ? `${prompt.slice(0, 88)}…` : prompt}`); } else missing.push("what to picture");
      const shape = SHAPE_WORDS[String(f.shape ?? f.aspect_ratio ?? "").toLowerCase()] ?? String(f.shape ?? f.aspect_ratio ?? "");
      if (IMAGE_SHAPES.includes(shape) && shape !== "auto") { fields.shape = shape; lines.push(`Shape: ${shape}`); }
      const n = count(f.count, 6); if (n) { fields.count = n; lines.push(`${n} image${n === 1 ? "" : "s"}`); }
      break;
    }
    case "cliffhanger": {
      const story = text(f.story, 5000);
      if (story.length >= 12) { fields.story = story; lines.push(`Story: ${story.length > 90 ? `${story.slice(0, 88)}…` : story}`); } else missing.push("the story idea");
      const vibe = String(f.vibe ?? "").toLowerCase();
      if (VIBES.includes(vibe)) { fields.vibe = vibe; lines.push(`Vibe: ${vibe}`); } else missing.push("the vibe (romance, thriller, comedy, horror)");
      const l = nearest(f.length, [30, 60, 90, 120]); if (l) { fields.length = l; lines.push(`${l} s`); }
      missing.push("who plays each part (the page has the cast)");
      break;
    }
    case "connect":
      // the Publish page opens on its accounts list: they link each network once, on the network's own secure page
      missing.push("each network to link, on its own secure page");
      break;
    default:
      // pages opened as they are: the person brings the product, the clip or the file there
      missing.push(page === "shop" ? "the product link" : page === "captions" ? "the video" : "the video or picture to start from");
  }
  return { id: randomUUID(), page, label: LABEL[page], fields, lines, missing, ...(opts.auto ? { auto: true } : {}) };
}

/** What the model is told (part of the shared system prompt). */
export function openToolRules(tools: Tools): string[] {
  const pages = openPagesFor(tools);
  if (!pages.length) return [];
  const has = (p: OpenPage) => pages.includes(p);
  const out = [
    `- Opening a tool for them (open_tool): when the person wants one thing made by a tool page, call open_tool with every setting their words give and leave out what they did not say. The page opens with those settings filled in, shows the exact price, and they press Generate there; anything missing they choose on the page. Do this instead of asking questions first: never ask for a setting the page lets them pick. After it, say in one or two short sentences what is filled in and what they still choose. Pages open now: ${pages.map((p) => `${p} (${LABEL[p]})`).join(", ")}.`,
    "- open_tool or propose_plan: open_tool for a single new thing made on a page (clips from a link or a stream, a story, a motivation video, an image, a cliffhanger episode). propose_plan when steps are chained, when the work is on files already in their library or attached here (Blueprint copies, swaps, recasts, restyles, captions on clips they have), or when they ask you to do it right here in the chat.",
  ];
  if (has("live")) out.push("- Streams: a streamer named with @ or a channel name (\"clip @kaicenat\", \"xQc's last stream\") is page live, Twitch unless they say Kick: fields {channel, platform?, count?, length?, captions?}. A link to one past broadcast goes in url. The page lists the channel's broadcasts, newest first, and they pick one.");
  if (has("clips")) out.push("- YouTube: a YouTube link (or \"this video\" with a YouTube link) is page clips: fields {url, count?, length? short|standard|long|minute (minute = 61-70 s, for TikTok's Creator Rewards; \"over a minute\" means minute), format? vertical|original (original = whole frame, not cropped), captions? true or a style id}.");
  if (has("town")) out.push("- Stories: a pasted script or a story idea told by a narrator is page town (Block Town: toy-brick people act it out; fields {script? (their exact words, 12-400 words, without headings, genre lines or \"Narrator:\" labels), topic, seconds? 30|45|60|90|120}).");
  if (has("stories")) out.push("- A faceless explainer where the thing itself is the star (\"what a bunker under your backyard looks like\", \"how a skyscraper is built\") is page stories: fields {topic, seconds? 30|50}.");
  if (has("motivation")) out.push("- A motivational speech video is page motivation: fields {topic or script (50-290 words), seconds? 30|45|60|90, shape? 9:16|16:9}.");
  if (has("image")) out.push("- A picture is page image: fields {prompt (write a full, vivid prompt from their words), shape? 9:16|2:3|3:4|1:1|4:3|3:2|16:9|21:9, count? 1-6}.");
  if (has("cliffhanger")) out.push("- A short drama episode that ends on a cliffhanger is page cliffhanger: fields {story, vibe? romance|thriller|comedy|horror, length? 30|60|90|120}.");
  if (has("connect")) out.push("- Linking accounts with no video in mind yet (\"connect my TikTok and Instagram\", \"link my accounts so you can post for me\") is page connect (no fields): Publish opens on its accounts list. Say in one sentence that once linked, you post and schedule for them from the chat. With a video to post, use offer_post instead (its card links accounts first when none are linked).");
  const plain = (["shop", "remake", "splitscreen", "editing", "captions"] as OpenPage[]).filter(has);
  if (plain.length) out.push(`- Pages opened without settings (they bring the product or the file there): ${plain.map((p) => `${p} (${LABEL[p]})`).join(", ")}. Use them when there is no file or link in the chat yet.`);
  return out;
}
