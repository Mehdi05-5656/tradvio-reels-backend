// SEKAI named characters, their own moves and the writer that keeps them (studio-anime-fan.ts, studio-anime-director.ts):
// the article lookup (exact title, else a search hit that is a fictional character: a plain search had picked a video
// game), the card built ONLY from the article (a move the article does not name is dropped: from memory alone Naruto's
// card came back invented), the card as text, the guard on a storyboard that renamed a named character, the director
// order for a named-character show (Gemini, then Astra, never Claude), and the price on the dearest film engine.
import test from "node:test";
import assert from "node:assert/strict";
import { canonCard, canonText, characterArticle, ofWork, fanOutlineFaults, FAN_STORY_RULE } from "../src/studio-anime-fan.js";
import { askDirector, FAN_DIRECTOR_MODEL, ASTRA_MODEL } from "../src/studio-anime-director.js";
import { ANIME_FAN_RATES, animeShortCredits } from "../src/studio-anime.js";
import { filmCredits } from "../src/studio-anime-episode.js";

const ARTICLE = "Naruto Uzumaki is a fictional character ... " + "He uses the Rasengan, a sphere of chakra, and the Multi-Shadow Clone Jutsu. Later he masters Sage Mode. ".repeat(20);
const wiki = (pages: Record<string, { cats: string[]; text: string }>, search: string[] = []) => async (url: string) => {
  const u = new URL(url);
  if (u.searchParams.get("list") === "search") return new Response(JSON.stringify({ query: { search: search.map((title) => ({ title })) } }));
  const t = u.searchParams.get("titles") ?? ""; const p = pages[t];
  return new Response(JSON.stringify({ query: { pages: { 1: p ? { title: t, extract: p.text, categories: p.cats.map((c) => ({ title: `Category:${c}` })) } : { title: t, missing: "" } } } }));
};

test("the article: the exact title when it is a character, else a search hit that is one", async () => {
  const a = await characterArticle("Naruto Uzumaki", wiki({ "Naruto Uzumaki": { cats: ["Fictional ninja", "Anime and manga characters"], text: ARTICLE } }) as any);
  assert.equal(a?.title, "Naruto Uzumaki");
  const b = await characterArticle("Naruto Uzumaki from Naruto", wiki({ "Naruto Uzumaki": { cats: ["Fictional ninja"], text: ARTICLE } }) as any);
  assert.equal(b?.title, "Naruto Uzumaki", "\"from <work>\" is left out of the lookup");
  const c = await characterArticle("Goku", wiki({ Goku: { cats: ["Disambiguation pages"], text: "x" }, "Dragon Ball Z: Bardock": { cats: ["Films"], text: "x" }, "Goku (Dragon Ball)": { cats: ["Dragon Ball characters"], text: ARTICLE } }, ["Dragon Ball Z: Bardock", "Goku (Dragon Ball)"]) as any);
  assert.equal(c?.title, "Goku (Dragon Ball)", "the film is passed over for the character");
  assert.equal(await characterArticle("Nobody Atall", wiki({}) as any), null);
});

test("the card: only moves the article names; nothing at all without an article", async () => {
  const claude = { content: [{ type: "text", text: JSON.stringify({ moves: [{ name: "Rasengan", looks: "a blue sphere in his palm" }, { name: "Spiral Gust Palm", looks: "invented" }],
    forms: [{ name: "Sage Mode", looks: "orange marks around his eyes" }], style: "relentless", personality: "loud, never gives up", catchphrases: ["Believe it!", "a catchphrase far too long to be one at all"] }) }], usage: { input_tokens: 10, output_tokens: 10 }, stop_reason: "end_turn", model: "claude-sonnet-5-5" };
  const w = wiki({ "Naruto Uzumaki": { cats: ["Fictional ninja"], text: ARTICLE } });
  const fetch = (async (url: string, init?: any) => (/anthropic/.test(url) ? new Response(JSON.stringify(claude)) : w(url))) as any;
  const card = await canonCard({ env: { ANTHROPIC_API_KEY: "a" }, fetch, log: () => undefined }, "Naruto Uzumaki");
  assert.deepEqual(card?.moves.map((m) => m.name), ["Rasengan"], "the invented move is dropped");
  assert.deepEqual(card?.forms.map((f) => f.name), ["Sage Mode"]); assert.deepEqual(card?.catchphrases, ["Believe it!"]); assert.equal(card?.source, "Naruto Uzumaki");
  assert.match(canonText(card), /^Their own moves \(use ONLY these, by their real names; never invent one\): Rasengan: a blue sphere in his palm\. Forms: Sage Mode/);
  assert.match(canonText(null), /never invent a move/);
  assert.equal(await canonCard({ env: { ANTHROPIC_API_KEY: "a" }, fetch: wiki({}) as any, log: () => undefined }, "Nobody Atall"), null);
});

test("a first name many characters share: only a page about their own work is theirs, and pages about somebody else make no card", async () => {
  const singer = { cats: ["Fictional singers", "Film characters"], text: "Susie Diamond is a lounge singer in The Fabulous Baker Boys. ".repeat(20) }, monster = { cats: ["Video game characters"], text: "Susie is a purple monster in Deltarune who fights with an axe and uses Rude Buster. ".repeat(20) };
  const both = wiki({ "Susie Diamond": singer, "Susie (Deltarune)": monster }, ["Susie Diamond", "Susie (Deltarune)"]);
  assert.equal((await characterArticle("Susie", both as any))?.title, "Susie Diamond", "the live case, without the work");
  assert.equal((await characterArticle("Susie", both as any, "Deltarune"))?.title, "Susie (Deltarune)");
  assert.equal(await characterArticle("Susie", wiki({ "Susie Diamond": singer }, ["Susie Diamond"]) as any, "Deltarune"), null, "none is better than the wrong one");
  assert.ok(ofWork({ title: "Pikachu", text: "a Pokémon species" }, "Pokemon") && ofWork({ title: "x", text: "in How the Grinch Stole Christmas!" }, "How the Grinch Stole Christmas") && !ofWork({ title: "Susie", text: "a singer" }, "Deltarune"));
  const asked: string[] = [], say = (o: any) => new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify(o) }], usage: { input_tokens: 1, output_tokens: 1 }, stop_reason: "end_turn", model: "m" }));
  const run = (same: boolean) => canonCard({ env: { ANTHROPIC_API_KEY: "a" }, log: () => undefined, fetch: (async (url: string, init?: any) => { if (!/anthropic/.test(url)) return both(url); const b = JSON.parse(init.body); asked.push(b.messages[0].content); return /haiku/.test(b.model) ? say({ work: "Deltarune", wiki: "" }) : say({ same, moves: [{ name: "Rude Buster", looks: "an axe wave" }], forms: [], style: "", personality: "", catchphrases: [] }); }) as any }, "Susie", "A purple reptilian monster with an axe");
  const card = await run(true); assert.equal(card?.source, "Susie (Deltarune)"); assert.deepEqual(card?.moves.map((m) => m.name), ["Rude Buster"]); assert.match(asked[0], /purple reptilian monster/); assert.match(asked[1], /Susie \(from Deltarune\)/);
  assert.equal(await run(false), null);
});

test("the guard: a storyboard that renamed a named character is refused", () => {
  const fans = [{ name: "Naruto Uzumaki" }, { name: "Son Goku" }];
  assert.deepEqual(fanOutlineFaults("Shot 1: Naruto grins. Shot 2: Goku fires the Kamehameha.", fans), []);
  assert.equal(fanOutlineFaults("Shot 1: Mara grins. Shot 2: Brannoch strikes.", fans).length, 2);
  assert.match(FAN_STORY_RULE, /never rename them/);
});

test("a named-character show: Gemini writes it, then Astra, never Claude", async () => {
  const asked: string[] = [];
  const fetch = (async (url: string, init?: any) => { const b = JSON.parse(init.body); asked.push(b.model ?? "claude");
    if (/anthropic/.test(url)) return new Response(JSON.stringify({ content: [{ type: "text", text: "{\"ok\":1}" }], usage: {}, stop_reason: "end_turn" }));
    return b.model === ASTRA_MODEL ? new Response(JSON.stringify({ choices: [{ message: { content: "{\"ok\":2}" } }], usage: { cost: 0.01 } })) : new Response("busy", { status: 503 }); }) as any;
  const out = await askDirector({ env: { FAL_KEY: "f", ANTHROPIC_API_KEY: "a" }, fetch, log: () => undefined }, { system: "s", user: "u", schema: {}, max_tokens: 100, fan: true }, "anime_episode", "u1");
  assert.deepEqual(out, { ok: 2 }); assert.deepEqual(asked, [FAN_DIRECTOR_MODEL, FAN_DIRECTOR_MODEL, ASTRA_MODEL]);
  const none = (async () => new Response("busy", { status: 503 })) as any;
  await assert.rejects(askDirector({ env: { FAL_KEY: "f", ANTHROPIC_API_KEY: "a" }, fetch: none, log: () => undefined }, { system: "s", user: "u", schema: {}, max_tokens: 100, fan: true }, "anime_episode", "u1"), (e: any) => e.code === "anime_director_busy");
  const plain: string[] = [];
  const fetch2 = (async (url: string, init?: any) => { plain.push(JSON.parse(init.body).model); return new Response(JSON.stringify({ choices: [{ message: { content: "{\"ok\":3}" } }] })); }) as any;
  await askDirector({ env: { FAL_KEY: "f" }, fetch: fetch2, log: () => undefined }, { system: "s", user: "u", schema: {}, max_tokens: 100 }, "anime_episode", "u1");
  assert.deepEqual(plain, [ASTRA_MODEL], "a show without named characters is unchanged");
});

test("a script cut off at its limit (the owner's 2:46 film, Dec 24 2026: twice at exactly 32,260 tokens): more room, and the other writer is asked next", async () => {
  const { astraBody } = await import("../src/studio-anime-director.js"), room = (seconds: number) => (astraBody({ system: "s", user: "u", schema: {}, max_tokens: Math.min(48000, 4000 + seconds * 110) }, FAN_DIRECTOR_MODEL) as any).max_tokens;
  assert.ok(room(166) >= 50000); assert.ok(room(60) >= 30000); assert.ok(room(600) <= 65000);
  const asked: string[] = [], logs: string[] = [];
  const fetch = (async (_u: string, init?: any) => { const b = JSON.parse(init.body); asked.push(b.model);
    return new Response(JSON.stringify(b.model === ASTRA_MODEL ? { choices: [{ message: { content: "{\"ok\":2}" } }] } : { choices: [{ finish_reason: "length", message: { content: "{\"beats\":[{\"from\":0" } }], usage: { completion_tokens: b.max_tokens } })); }) as any;
  assert.deepEqual(await askDirector({ env: { FAL_KEY: "f" }, fetch, log: (l: string) => logs.push(l) }, { system: "s", user: "u", schema: {}, max_tokens: 100, fan: true }, "anime_screenplay", "u1"), { ok: 2 });
  assert.deepEqual(asked, [FAN_DIRECTOR_MODEL, ASTRA_MODEL], "not the same writer again"); assert.ok(logs.some((l) => /"cut":true/.test(l)));
});

test("the price of a named-character film: Kling as any film, its key frames on Nano Banana Pro, at the 50 % floor", () => {
  assert.equal(ANIME_FAN_RATES.draft, 0.049); assert.equal(ANIME_FAN_RATES.finalize, 0.197); assert.equal(ANIME_FAN_RATES.picture, 0.15);
  const f = 0.01609;
  assert.equal(filmCredits("short", "acted", "standard", null, 30, f, true), filmCredits("short", "acted", "standard", null, 30, f), "every film's pictures are on Nano now: the same price");
  assert.equal(filmCredits("short", "acted", "standard", null, 30, f, true), animeShortCredits("acted", "standard", 30, f, ANIME_FAN_RATES));
  assert.equal(filmCredits("short", "acted", "standard", null, 30, f), animeShortCredits("acted", "standard", 30, f), "other films unchanged");
});

test("the show's fan wiki: the character's own page first, then its list of techniques; nothing for a wiki that is not there", async () => {
  const { fanWikiPages } = await import("../src/studio-anime-fan.js");
  const asked: string[] = [];
  const fetch = (async (url: string) => { const u = new URL(url); asked.push(u.host);
    if (u.host !== "dragonball.fandom.com") return new Response("no", { status: 404 });
    if (u.searchParams.get("list") === "search") return new Response(JSON.stringify({ query: { search: /techniques/.test(u.searchParams.get("srsearch") ?? "") ? [{ title: "Goku" }, { title: "List of techniques used by Goku" }] : [{ title: "List of techniques used by Goku" }, { title: "Goku" }] } }));
    const page = u.searchParams.get("page"); return new Response(JSON.stringify({ parse: { title: page, wikitext: { "*": page === "Goku" ? "'''Goku''' uses the [[Kamehameha]]. {{Quote|x}}" : "[[Instant Transmission|Instant Transmission]] and [[Super Saiyan Blue]]" } } })); }) as any;
  const p = await fanWikiPages("Goku", "dragonball", fetch);
  assert.equal(p?.title, "Goku + List of techniques used by Goku (dragonball.fandom.com)", "the exact page first, the list second");
  assert.match(p!.text, /Goku uses the Kamehameha\./); assert.match(p!.text, /Instant Transmission and Super Saiyan Blue/);
  assert.equal(await fanWikiPages("Goku", "nowiki", fetch), null);
});

test("live fixes, Dec 19: Gemini gets room past its thinking; a named-character storyboard is quoted at the price the order charges", async () => {
  const { astraBody, FAN_DIRECTOR_MODEL, ASTRA_MODEL } = await import("../src/studio-anime-director.js");
  const g: any = astraBody({ system: "s", user: "u", schema: {}, max_tokens: 8000 }, FAN_DIRECTOR_MODEL), a: any = astraBody({ system: "s", user: "u", schema: {}, max_tokens: 8000 }, ASTRA_MODEL);
  assert.equal(g.max_tokens, 26000); assert.deepEqual(g.reasoning, { max_tokens: 4000 }); assert.equal(a.max_tokens, 8000); assert.equal(a.reasoning, undefined);
  const { animeConfig } = await import("../src/studio-anime-show.js");
  const before = process.env.STUDIO_ANIME_FAN_CHARACTERS;
  const { animeScope } = await import("../src/studio-anime-scope.js");
  try { process.env.STUDIO_ANIME_FAN_CHARACTERS = "on"; const c: any = animeScope.run({ admin: true }, () => animeConfig("studio" as any, 0.01609)); assert.ok(c.fan_character_credits > c.character_credits, `${c.fan_character_credits} vs ${c.character_credits}`);
    assert.equal((animeScope.run({ admin: false }, () => animeConfig("studio" as any, 0.01609)) as any).fan_character_credits, c.fan_character_credits, "on: every customer sees the named-character price (owner, Dec 21 2026: all users)");
    process.env.STUDIO_ANIME_FAN_CHARACTERS = "admin";
    assert.equal((animeScope.run({ admin: false }, () => animeConfig("studio" as any, 0.01609)) as any).fan_character_credits, undefined, "admin: a customer never sees it");
    delete process.env.STUDIO_ANIME_FAN_CHARACTERS; assert.equal((animeConfig("studio" as any, 0.01609) as any).fan_character_credits, undefined); }
  finally { if (before === undefined) delete process.env.STUDIO_ANIME_FAN_CHARACTERS; else process.env.STUDIO_ANIME_FAN_CHARACTERS = before; }
});
