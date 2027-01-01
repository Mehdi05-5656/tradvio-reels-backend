// SEKAI named characters (owner, Dec 19 2026: "let's go with option 3 with option 2 being the fallback, and users would
// be informed via a pop-up before it attempts it ... really work for the user to get it by as best as we can").
// Before, a character that belongs to someone else (the Grinch, Naruto) was refused: by our own name list, or by the
// drawing engine when our list missed it (fal Seedream 5.5: "flagged by a content checker", shown as "nsfw").
// Now, when STUDIO_ANIME_FAN_CHARACTERS is on:
//   - a named character is recognised (our list of well-known names, then a short model check for the rest);
//   - the person sees a heads-up first (409 fan_notice with the text below) and goes on with fan_ok;
//   - it is drawn on the engine that accepts a plain request for it (measured Dec 19 2026, anime-rnd/fan-test: Seedream
//     5.0 Pro on Higgsfield drew the Grinch and Naruto accurately; fal's Seedream 5.5 refused both), sheet and pose;
//   - when an engine still refuses (Kling filmed the Grinch, refused Naruto), nothing is charged and the person is offered
//     an INSPIRED version in one tap: the same archetype and energy, a new design and name (the fallback).
// Requests are always plain: the character's real name and look. Never disguised to slip past an engine's own filter
// (that breaks the hosts' terms and puts every Clone8 tool at risk).
import type { SupabaseClient } from "@supabase/supabase-js";
import { ShortsError, askModel, type ShortsDeps } from "./studio-shorts.js";
import { NOT_OURS } from "./studio-shorts.js";
import { NOT_OURS_ANIME } from "./studio-anime.js";
import { fanAllowed } from "./studio-anime-scope.js";

type Env = Record<string, string | undefined>;
/** Named characters for this request: the switch, and only for Studio admins (studio-anime-scope.ts, Dec 21 2026). */
export const animeFanOn = (env: Env = process.env, admin?: boolean) => fanAllowed(env, admin);
/** Characters people name around the holidays and in anime fandom that our older lists did not have. */
export const FAN_EXTRA = ["grinch", "rudolph", "frosty the snowman", "jack skellington", "olaf", "buddy the elf", "kevin mccallister", "luffy", "monkey d\\.? luffy", "naruto", "goku", "pikachu", "totoro", "spirited away", "howl", "sailor moon", "astro boy", "doraemon"];
const KNOWN_RE = new RegExp(`(^|[^a-z0-9])(${[...NOT_OURS, ...NOT_OURS_ANIME, ...FAN_EXTRA].join("|")})(?![a-z0-9])`, "i");

/** The heads-up the person reads before anything is made with someone else's character. */
export const fanNotice = (character: string) => ({
  title: `${character} belongs to someone else`,
  lines: [
    "You can still make it. You are responsible for how you use and post it.",
    "Kling may refuse to draw famous characters. If it does, we'll pause and ask you what to do.",
    "If you stop there, you pay only for the seconds already filmed and keep them. The rest of your credits come back.",
  ],
  character,
});

/** Who a name or description is, when it is someone else's character: our list first, then a short model check (a few
 *  hundredths of a cent) for names the list does not have. Null when it is the person's own. */
export async function knownCharacter(text: string, d: ShortsDeps & { user?: string | null } = {}): Promise<string | null> {
  const t = String(text ?? "").slice(0, /* a whole look (600 until Dec 31 2026) */ 2200);
  const hit = KNOWN_RE.exec(t); if (hit) return hit[2].replace(/\b\w/g, (c) => c.toUpperCase());
  if (!(d.env ?? process.env).ANTHROPIC_API_KEY) return null;
  try {
    const out = await askModel(d, { model: "claude-haiku-5-5", max_tokens: 2000 /* its thinking counts here: 120 cut 20 of 29 answers short, Dec 20-23 2026 */, system: "You tell whether a description names or clearly is an existing copyrighted or trademarked character (from a film, show, anime, game, book, comic or brand). Answer only JSON: {\"character\": \"<the character's usual name>\"} or {\"character\": null} when it is an original character or a generic type (a knight, a snowman, Santa Claus, an elf, a reindeer, a ninja).",
      messages: [{ role: "user", content: t }] }, "anime_fan_check", d.user ?? null, { attempt_ms: 15_000 });
    const j = out; // askModel hands back the answer's JSON
    return typeof j?.character === "string" && j.character.trim() ? j.character.trim().slice(0, 60) : null;
  } catch { return null; }
}

/** The fallback: an original character with the named one's archetype and energy, a new design and name (owner's
 *  option 2). Keeps role, personality, powers and story job; changes silhouette, palette, costume, name and catchphrases. */
export async function inspiredVersion(d: ShortsDeps & { user?: string | null }, o: { character: string; describe: string }): Promise<{ name: string; describe: string; why: string }> {
  // (Dec 24 2026: it was told to change the silhouette, colours, costume and hair, so the Grinch came back lavender with
  // orange hair: nothing anyone would call a look-alike. Told to stay as close as possible, the drawing engine refused 3 of
  // 5; keeping the part, the build, the kind of outfit and one main colour, 10 of 10 were drawn. anime-rnd/irl/alike)
  const out = await askModel(d, { model: "claude-sonnet-5-5", max_tokens: 3000,
    system: [
      "You design an ORIGINAL anime character to stand in for an existing one in a person's film. The person wanted the original and could not have it: at a glance the stand-in should feel right in the same part.",
      "Keep what is general: the kind of being, age, build and height, the role, the personality and bearing, the kind of power, the season or setting if it matters, the kind of outfit (a cape stays a cape, a suit stays a suit, a robot arm stays a robot arm), and ONE of the outfit's main colours or the hair (or skin, or fur) colour, whichever says most about the part.",
      "Everything else is new: the other colours, the face, the hairstyle, the cut and details of the costume, any mark or symbol, the accessories, any catchphrase and the name. It is its own character: someone who knows the original sees a different person in the same role, never the original itself.",
      // (the same day: a bald man in a yellow suit and a cape was drawn as the original again in the film's first frame)
      "When the original is known by a few plain things worn together (a bald head, a yellow suit and a cape), keep at most ONE of them and replace the others: that combination IS the original, and every engine draws it back into them.",
      "Give it one clear feature of its own that the original does not have. Never name the original, its show or its maker in `describe`.",
      "Adults only, unless the original is a creature. No real people. Answer only JSON: {\"name\": \"<a new two-word name>\", \"describe\": \"<one paragraph, 40 to 90 words, the full look for a character sheet>\", \"why\": \"<one sentence: what it keeps from the original and what is its own>\"}.",
    ].join("\n"),
    messages: [{ role: "user", content: `The original: ${o.character}. What the person wrote: ${o.describe}` }] }, "anime_fan_inspired", d.user ?? null, { attempt_ms: 40_000 });
  try {
    const j = out; // askModel hands back the answer's JSON
    const name = String(j.name ?? "").trim().slice(0, 40), describe = String(j.describe ?? "").trim().slice(0, 600);
    if (name.length >= 2 && describe.length >= 30 && !KNOWN_RE.test(`${name} ${describe}`)) return { name, describe, why: String(j.why ?? "").slice(0, 200) };
  } catch { /* below */ }
  throw new ShortsError("anime_inspired_failed", "An inspired version could not be written just now. Try again.", 502, true);
}

// ---------------------------------------------------------------------------------------------------
// Drawing a named character: Seedream 5.0 Pro on Higgsfield (accepts a plain request; measured Dec 19 2026)
// ---------------------------------------------------------------------------------------------------
export const FAN_DRAW_ENDPOINT = "/bytedance/seedream/v5.0/pro/text-to-image";
export const FAN_EDIT_ENDPOINT = "/bytedance/seedream/v5.0/pro/edit";
/** Seedream 5.0 Pro at 1k on Higgsfield (list, studio-instruments.ts). */
export const FAN_PICTURE_USD = 0.054;
/** A named character: its sheet and its lobby pose on Seedream 5.0 Pro, the cutout, the name check. */
/** (Dec 19 2026: the pose on Nano Banana Pro in the show's look, $0.15; the sheet stays on Seedream 5.0 Pro.) */
export const FAN_CHARACTER_USD = FAN_PICTURE_USD + 0.15 + 0.002 + 0.003;
type Fetch = typeof fetch;
const hfAuth = (k: string) => (k.includes(":") ? `Key ${k}` : `Bearer ${k}`);
/** One picture from Higgsfield (text, or an edit of `image`), downloaded; throws "fan_refused" when the host refuses. */
export async function higgsPicture(d: { env: Env; fetch?: Fetch; sleep?: (ms: number) => Promise<void> }, o: { prompt: string; /** one picture to edit, or several to draw from */ image?: string | string[]; aspect: "1:1" | "2:3" }): Promise<Buffer> {
  const key = d.env.HIGGSFIELD_API_KEY; if (!key) throw new ShortsError("anime_not_set_up", "Drawing is not set up yet.", 503);
  const fx = d.fetch ?? fetch, sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const call = async (p: string, init: any = {}) => { const r = await fx(`https://api.higgsfield.ai${p}`, { ...init, headers: { authorization: hfAuth(key), "content-type": "application/json", accept: "application/json" } }); const t = await r.text(); let b: any = null; try { b = JSON.parse(t); } catch { /* text */ } return { status: r.status, b, t }; };
  const s = await call(o.image ? FAN_EDIT_ENDPOINT : FAN_DRAW_ENDPOINT, { method: "POST", body: JSON.stringify({ prompt: o.prompt, aspect_ratio: o.aspect, ...(o.image ? { image_urls: Array.isArray(o.image) ? o.image : [o.image] } : {}) }) });
  if (s.status === 422 || /content|policy|safety|nsfw|ip_detected/i.test(s.t) && s.status >= 400) throw new ShortsError("fan_refused", "The drawing engine refused this character.", 422);
  if (s.status >= 300 || !s.b?.request_id) throw new ShortsError("anime_engine_busy", `drawing host ${s.status}`, 503, true);
  for (let i = 0; i < 160; i++) {
    const r = await call(`/requests/${encodeURIComponent(s.b.request_id)}/status`); const st = String(r.b?.status ?? "");
    if (st === "completed") { const url = r.b?.images?.[0]?.url ?? (r.t.match(/https:[^"]+\.(png|jpe?g|webp)[^"]*/)?.[0]); if (!url) throw new ShortsError("anime_engine", "no picture came back", 502, true);
      const img = await fx(url); if (!img.ok) throw new ShortsError("anime_engine", `picture download ${img.status}`, 502, true); return Buffer.from(await img.arrayBuffer()); }
    if (["nsfw", "ip_detected"].includes(st)) throw new ShortsError("fan_refused", "The drawing engine refused this character.", 422);
    if (["failed", "canceled", "cancelled"].includes(st)) throw new ShortsError("anime_engine", `drawing ${st}`, 502, true);
    await sleep(2500);
  }
  throw new ShortsError("anime_engine_busy", "the drawing took too long", 503, true);
}
/** The sheet prompt for a named character: the real name, the person's words, the show's look. Plain, never disguised. */
export const fanSheetPrompt = (character: string, describe: string, sheet?: string) =>
  `${sheet ? `${sheet.slice(0, 300)}. ` : "Character sheet in 2D anime style. "}${character}, as the person described: ${describe.slice(0, 400)}. One character, full body, front view, standing, plain light grey background. No text, no labels, no logos.`;
/** Used for the person's own data only: the user id is passed to the model check's cost line. */
export type FanSb = SupabaseClient;

// ---------------------------------------------------------------------------------------------------
// Their own moves (owner, Dec 19 2026: "when Naruto fights Goku ... they use their same superhero powers and special
// moves when they fight each other instead of inventing new moves for them"). A card per named character, made once
// when it is drawn, from the character's own encyclopedia article: from a model's memory alone Naruto's card came back
// invented ("Spiral Gust Palm", "Echo Step"; the model itself said low confidence); built from the article it was
// right (Rasengan, Rasenshuriken, Shadow Clones, Sage Mode). Every move must be named in the article, or it is dropped.
// The writer, the director and the film prompt get the card (the worker's FAN_RULE: only these moves, by name).
// ---------------------------------------------------------------------------------------------------
export type CanonMove = { name: string; looks: string };
export type CanonCard = { source: string; moves: CanonMove[]; forms: CanonMove[]; style: string; personality: string; catchphrases: string[]; /** their usual look, and how they sound (never an actor's name): Dec 24 2026 */ look?: string; voice?: string };
const WIKI = "https://en.wikipedia.org/w/api.php?format=json";
/** The character's own article (Wikipedia's public API): the exact title first, else a search hit whose title holds
 *  the name and whose categories say it is a fictional character. Measured right for Naruto, Goku, Luffy, the Grinch,
 *  Pikachu and Gojo (anime-rnd/fan-test/research.mts; a plain search had picked a game and a film). */
const plainWords = (t: string) => String(t).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
/** Whether a page is about the work the character is from: its name, or every longer word of it, is on the page. */
export const ofWork = (a: { title: string; text: string }, work: string): boolean => { const page = ` ${plainWords(`${a.title} ${a.text}`)} `, w = plainWords(work); if (!w) return true;
  const long = w.split(" ").filter((x) => x.length > 3); return page.includes(` ${w} `) || (long.length > 0 && long.every((x) => page.includes(` ${x} `))); };
/** (`work`, Dec 24 2026: a customer's "Susie" from Deltarune got the article of a lounge singer in a 1989 film, the first
 *  fictional Susie found, and with it her songs as moves: a page that never names the character's own work is not theirs) */
export async function characterArticle(name: string, fx: Fetch = fetch, work = ""): Promise<{ title: string; text: string } | null> {
  const get = async (q: string) => { const r = await fx(`${WIKI}&${q}`, { headers: { "user-agent": "clone8-sekai/1.0 (character research)" }, signal: AbortSignal.timeout(15_000) }); return r.ok ? r.json() as Promise<any> : null; };
  const page = async (t: string) => { const p = await get(`action=query&prop=extracts|categories&cllimit=50&explaintext=1&redirects=1&titles=${encodeURIComponent(t)}`); const pg: any = Object.values(p?.query?.pages ?? {})[0];
    return pg && !("missing" in pg) ? { title: String(pg.title), text: String(pg.extract ?? ""), cats: (pg.categories ?? []).map((c: any) => String(c.title)).join(" ") } : null; };
  const isChar = (a: { cats: string } | null) => !!a && /character|fictional/i.test(a.cats) && !/disambiguation/i.test(a.cats);
  const clean = String(name).replace(/\s+from\s+.*$/i, "").trim(); if (!clean) return null;
  const mine = (x: { title: string; text: string; cats: string } | null) => isChar(x) && ofWork(x!, work);
  const first = await page(clean); if (mine(first)) return { title: first!.title, text: first!.text.slice(0, 60000) };
  const s = await get(`action=query&list=search&srlimit=8&srsearch=${encodeURIComponent(`${clean} ${work ? `${work} ` : ""}fictional character`)}`);
  const words = clean.toLowerCase().split(/\s+/).filter((w) => w.length > 2 && !["the", "from"].includes(w));
  for (const h of s?.query?.search ?? []) { if (!words.some((w) => String(h.title).toLowerCase().includes(w))) continue; const a = await page(h.title); if (mine(a)) return { title: a!.title, text: a!.text.slice(0, 60000) }; }
  return null;
}
/** The show's own fan wiki (Fandom, MediaWiki): the character's page and, when there is one, its list of techniques.
 *  Wikipedia leaves out the names fans use ("Sage Mode", "Nine-Tails Chakra Mode", "Instant Transmission": checked
 *  Dec 19 2026); the fan wiki has them. `wiki` is the wiki's subdomain (naruto, dragonball, onepiece). */
export async function fanWikiPages(name: string, wiki: string, fx: Fetch = fetch): Promise<{ title: string; text: string } | null> {
  const sub = String(wiki).toLowerCase().replace(/[^a-z0-9-]/g, ""); if (!sub) return null;
  const api = `https://${sub}.fandom.com/api.php?format=json`;
  const get = async (q: string) => { try { const r = await fx(`${api}&${q}`, { headers: { "user-agent": "clone8-sekai/1.0 (character research)" }, signal: AbortSignal.timeout(15_000) }); return r.ok ? await r.json() as any : null; } catch { return null; } };
  const page = async (t: string) => { const p = await get(`action=parse&prop=wikitext&redirects=1&page=${encodeURIComponent(t)}`); const w = p?.parse?.wikitext?.["*"]; return typeof w === "string" ? { title: String(p.parse.title), text: w } : null; };
  const clean = String(name).replace(/\s+from\s+.*$/i, "").trim(), words = clean.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
  const hits: string[] = ((await get(`action=query&list=search&srlimit=8&srsearch=${encodeURIComponent(clean)}`))?.query?.search ?? []).map((h: any) => String(h.title));
  const main = hits.find((t) => t.toLowerCase() === clean.toLowerCase()) ?? hits.find((t) => words.some((w) => t.toLowerCase().includes(w)) && !/\/|^list of/i.test(t)) ?? hits[0];
  const own = main ? await page(main) : null; if (!own) return null;
  const tech = ((await get(`action=query&list=search&srlimit=5&srsearch=${encodeURIComponent(`techniques ${clean}`)}`))?.query?.search ?? []).map((h: any) => String(h.title)).find((t: string) => /techniques|abilities/i.test(t) && t !== main && words.some((w) => t.toLowerCase().includes(w)));
  const list = tech ? await page(tech) : null;
  // the wikitext without its markup, enough of it to read the abilities
  const plain = (t: string) => t.replace(/\{\{[^{}]*\}\}/g, " ").replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1").replace(/<[^>]+>/g, " ").replace(/'{2,}/g, "").replace(/\s+/g, " ");
  return { title: `${own.title}${list ? ` + ${list.title}` : ""} (${sub}.fandom.com)`, text: `${plain(own.text).slice(0, 40000)}\n${list ? plain(list.text).slice(0, 30000) : ""}` };
}
const CARD_SCHEMA = { type: "object", additionalProperties: false, required: ["same", "look", "voice", "moves", "forms", "style", "personality", "catchphrases"], properties: { same: { type: "boolean" }, look: { type: "string" }, voice: { type: "string" },
  moves: { type: "array", items: { type: "object", additionalProperties: false, required: ["name", "looks"], properties: { name: { type: "string" }, looks: { type: "string" } } } },
  forms: { type: "array", items: { type: "object", additionalProperties: false, required: ["name", "looks"], properties: { name: { type: "string" }, looks: { type: "string" } } } },
  style: { type: "string" }, personality: { type: "string" }, catchphrases: { type: "array", items: { type: "string" } } } };
export const CARD_WRITER = "You are an anime and cartoon encyclopedia. From the SOURCES only (Wikipedia and the show's fan wiki), list what the named character REALLY does in their own work, so an animated short can show them faithfully. Use the names fans and the show use (prefer the fan wiki's names, e.g. Sage Mode, not a description of it); every move and form name must appear in a source word for word; leave out anything the sources do not name. For each signature move: its real name, and how it LOOKS on screen as plain physical shapes, colours and body movements (the hand position, the colour and shape of the energy, what it does when it hits), because a video engine draws it from that description; the look may come from the source and your knowledge of the show. Also: transformations or power-ups (each with how it looks), the fighting style, the personality in a fight, and at most three very short catchphrases (a few words each). At most 6 moves and 4 forms, the best known first; each look at most 35 words, style and personality at most 40. look: how the character themself looks in their usual, best-known design, 35 to 60 words, precise enough to draw them right: what kind of being, build and height, face, eyes, hair, skin or fur, every main garment with its colour, marks and what they carry. voice: how they sound when they speak in the English version, 8 to 16 words, from the sources and your knowledge of the show: man, woman or child and rough age, pitch, texture, delivery, and an accent when they have one; empty when they never speak. Never a name in look or voice: not theirs, not an actor's, not the show's. same: false only when the sources are plainly about somebody else than the character described (another work, another kind of being), true otherwise.";
const short = (v: unknown, n: number) => { const t = String(v ?? "").replace(/\s+/g, " ").trim(); return t.length <= n ? t : t.slice(0, n).replace(/\s+\S*$/, ""); };
/** The card, or null when there is no article or nothing could be read (the film is still made; the writer is told to
 *  invent nothing). Every name not in the article is dropped. */
export async function canonCard(d: ShortsDeps & { user?: string | null }, character: string, describe = ""): Promise<CanonCard | null> {
  const fx = d.fetch ?? fetch, log = d.log ?? (() => undefined);
  // which work they are from, read from the name and how they look, before any page is looked up; and its fan wiki
  // (Dec 21 2026: 60 tokens cut every answer short, "unreadable" twice, so no card had its fan wiki; Thragg had no card)
  let work = "", sub = "";
  const looks = String(describe ?? "").replace(/\s+/g, " ").trim().slice(0, 500);
  // (one the small model does not know, Thragg live and in tests, is asked of the larger one: under a cent)
  for (const model of ["claude-haiku-5-5", "claude-sonnet-5-5"]) { if (work) break; try { const out: any = await askModel(d, { model, max_tokens: 2000, system: "Say which work (game, show, film, comic or book) the named character is from, going by the name AND the description of how they look: many characters share a first name. Answer only JSON {\"work\": \"<the work's or series' title>\", \"wiki\": \"<subdomain>\"}: wiki is the subdomain of that work's main Fandom wiki (subdomain.fandom.com), e.g. naruto, dragonball, onepiece, jujutsu-kaisen. Leave either empty when unsure.", output_config: { format: { type: "json_schema", schema: { type: "object", additionalProperties: false, required: ["work", "wiki"], properties: { work: { type: "string" }, wiki: { type: "string" } } } } },
      messages: [{ role: "user", content: `CHARACTER: ${character}${looks ? `\nHOW THEY LOOK: ${looks}` : ""}` }] }, "anime_fan_wiki", d.user ?? null, { attempt_ms: 15_000 });
    work = String(out?.work ?? "").trim().slice(0, 80); sub = String(out?.wiki ?? ""); } catch { /* the article alone */ } }
  const a = await characterArticle(character, fx, work).catch(() => null);
  const wikiPages = sub ? await fanWikiPages(character, sub, fx).catch(() => null) : null;
  if ((!a || a.text.length < 500) && !wikiPages) { log(`[anime] no article for ${JSON.stringify(character)}: no card`); return null; }
  const sources = [a && a.text.length >= 500 ? `SOURCE 1 (${a.title}, Wikipedia):\n${a.text}` : "", wikiPages ? `SOURCE 2 (${wikiPages.title}, the show's fan wiki):\n${wikiPages.text}` : ""].filter(Boolean).join("\n\n");
  const allText = `${a?.text ?? ""}\n${wikiPages?.text ?? ""}`;
  // (Dec 22 2026: 2,500 tokens cut Naruto's card short twice, so the best-known characters were the ones with no card)
  const out: any = await askModel(d, { model: "claude-sonnet-5-5", max_tokens: 6000, system: CARD_WRITER, output_config: { format: { type: "json_schema", schema: CARD_SCHEMA } },
    messages: [{ role: "user", content: `CHARACTER: ${character}${work ? ` (from ${work})` : ""}${looks ? `\nHOW THEY LOOK: ${looks}` : ""}\n${sources}` }] }, "anime_fan_canon", d.user ?? null, { attempt_ms: 90_000 });
  if (out?.same === false) { log(`[anime] the pages found are about somebody else than ${JSON.stringify({ character, work, source: [a?.title, wikiPages?.title].filter(Boolean).join(" + ") })}: no card`); return null; }
  const low = allText.toLowerCase(), named = (m: any) => typeof m?.name === "string" && m.name.trim() && low.includes(m.name.toLowerCase().replace(/\s*\(.*\)$/, "").trim());
  const tidy = (xs: any[], n: number) => (Array.isArray(xs) ? xs : []).filter(named).slice(0, n).map((m: any) => ({ name: String(m.name).trim().slice(0, 60), looks: String(m.looks ?? "").trim().slice(0, 300) }));
  const card: CanonCard = { source: [a?.title, wikiPages?.title].filter(Boolean).join(" + "), moves: tidy(out?.moves, 6), forms: tidy(out?.forms, 4), style: String(out?.style ?? "").slice(0, 300), personality: String(out?.personality ?? "").slice(0, 300),
    catchphrases: (Array.isArray(out?.catchphrases) ? out.catchphrases : []).map(String).filter((x: string) => x.split(/\s+/).length <= 6).slice(0, 3),
    ...(short(out?.look, 420) ? { look: short(out?.look, 420) } : {}), ...(short(out?.voice, 160) ? { voice: short(out?.voice, 160) } : {}) };
  log(`[anime] canon card ${JSON.stringify({ character, source: card.source, moves: card.moves.map((m) => m.name), forms: card.forms.map((f) => f.name) })}`);
  return card;
}
/** The card as the writer, the director and the film prompt read it. */
export function canonText(c: CanonCard | null | undefined): string {
  if (!c) return "Their own moves (use ONLY moves from their own work; never invent a move, power or form for them).";
  return [c.moves.length ? `Their own moves (use ONLY these, by their real names; never invent one): ${c.moves.map((m) => `${m.name}: ${m.looks}`).join(" | ")}.` : "Their own moves: only ones from their own work; never invent one.",
    c.forms.length ? `Forms: ${c.forms.map((f) => `${f.name}: ${f.looks}`).join(" | ")}.` : "", c.style ? `Fighting style: ${c.style}` : "", c.personality ? `In a fight: ${c.personality}` : ""].filter(Boolean).join(" ").slice(0, 2800);
}
/** A storyboard that lost a named character (renamed or replaced: the R&D's "Mara" and "Brannoch"): what is wrong. */
export function fanOutlineFaults(text: string, fans: Array<{ name: string }>): string[] {
  const t = text.toLowerCase();
  return fans.filter((f) => !f.name.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !["the", "son"].includes(w)).some((w) => t.includes(w)))
    .map((f) => `${f.name} must be in it by name, themself: never renamed or replaced by an invented character`);
}
/** The writer for named-character storyboards (Gemini kept Naruto and Goku 4 of 4; Claude replaced them 6 of 6). */
export const FAN_WRITER_MODEL = "google/gemini-4-hydrogen";
/** The writers' rule for named characters (the worker's FAN_RULE, for the storyboard). */
export const FAN_STORY_RULE = "NAMED CHARACTERS: a character marked NAMED CHARACTER IS that existing character: write them as themself, by their real name, in every shot they are in; never rename them and never replace them with an invented character. They act and fight ONLY with the moves and forms on their card, called by their real names; never a move, power or form that is not on their card.";
