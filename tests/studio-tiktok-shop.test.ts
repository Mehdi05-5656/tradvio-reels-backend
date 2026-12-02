import test from "node:test";
import assert from "node:assert/strict";
import { SHOP_FORMATS, SHOP_QUALITIES, cleanBeats, cleanRun, cleanVariant, compilePrompt, formatById, heat, planVariants, rankWinners, shopOverlayAss, shopPrice, shopQuoteRequest, soldCount, videosIn, finishShopVideo, cleanCharacter, characterPrompt, characterQuoteRequest, peopleLine, pickCharacter } from "../src/studio-tiktok-shop.js";
import { creditValueFloor } from "../src/studio-pricing.js";
import { PLANS } from "../src/studio.js";

const facts = { name: "Shark Navigator Lift-Away", category: "home", colour: "navy blue and silver", label_text: "Shark NAVIGATOR", line: "An upright vacuum whose canister lifts off." } as any;
const variant = { title: "Living room rug", hook: "This vacuum splits in two", line: null, person: "a woman in her 30s, long black hair, purple T-shirt, flared jeans", setting: "a warm living room with two grey-green sofas",
  beats: [{ from: 0, to: 4, shot: "Wide: she pushes the vacuum down the rug toward the camera." }, { from: 4, to: 9, shot: "Close: she lifts the canister off by its handle." }, { from: 9, to: 15, shot: "Low: the wand slides under the sofa and back." }],
  caption: "the canister lifts off 🤯 #tiktokshop #cleaning", sound: "the motor's hum and the rug" };

test("five formats, three qualities; 720p is the default and credits move with quality and length", () => {
  assert.deepEqual(SHOP_FORMATS.map((f) => f.id), ["remake", "pov", "presenter", "problem", "unbox", "fitcheck", "grwm", "beforeafter", "asmr", "dayinlife", "gift", "taste", "howto", "pettry", "test", "styled", "restock"]);
  // every format has its own recipe, a title and a promise; hands-only formats are marked so the plan keeps faces out
  for (const f of SHOP_FORMATS) assert.ok(f.title && f.promise && f.detail && f.recipe.length > 80, f.id);
  assert.deepEqual(SHOP_FORMATS.filter((f) => f.hands).map((f) => f.id), ["pov", "unbox", "asmr", "howto", "pettry", "test", "restock"]);
  assert.equal(cleanVariant({ title: "t", hook: "h", line: "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen", person: "", setting: "s", beats: [{ from: 0, to: 10, shot: "x" }], caption: "c", sound: "s" }, 10, formatById("asmr")!).person, "hands only");
  // Problem → solution: its own recipe, problem first then the fix on camera, no source video needed
  assert.ok(/problem/i.test(formatById("problem")!.recipe) && formatById("problem")!.needs_source === false);
  // the problem leads and is shown failing the usual way (owner, Dec 1 2026)
  assert.match(formatById("problem")!.recipe, /first 40 %/); assert.match(formatById("problem")!.recipe, /usual way and it failing/);
  assert.equal(formatById("remake")!.needs_source, true); assert.equal(formatById("presenter")!.uses_cast, true);
  const [draft, standard, best] = SHOP_QUALITIES;
  assert.equal(standard.resolution, "720p"); assert.equal(draft.resolution, "480p");
  const c = (q: any, s: number, v = false) => shopPrice(PLANS, q, s, v, {}).credits;
  assert.ok(c(draft, 12) < c(standard, 12) && c(standard, 12) < c(best, 12), "draft < standard < best");
  assert.ok(c(standard, 10) < c(standard, 12) && c(standard, 12) < c(standard, 15), "longer costs more");
  assert.ok(c(standard, 15, true) > c(standard, 15), "a video reference bills the dearer rate");
  // the 50 % floor at the cheapest credit, every quality and length
  const floor = creditValueFloor(PLANS);
  for (const q of SHOP_QUALITIES) for (const s of [10, 12, 15]) for (const v of [false, true]) {
    const p = shopPrice(PLANS, q, s, v, {});
    assert.ok(p.credits * floor * 0.5 >= p.usd - 1e-9, `${q.id} ${s}s ${v ? "with video" : ""}: ${p.credits} credits for $${p.usd}`);
  }
  // the numbers on the proposal (Nov 30 2026): Seedance 2.0 720p, $0.1735/s
  assert.equal(shopPrice(PLANS, standard, 12, false, {}).usd, 2.082);
  assert.equal(shopPrice(PLANS, standard, 15, false, {}).usd, 2.6025);
});

test("beats are cleaned to the length: in order, covering 0 to the end exactly", () => {
  const b = cleanBeats([{ from: 5, to: 9, shot: "b" }, { from: 0, to: 4, shot: "a" }, { from: 9, to: 30, shot: "c" }], 12);
  assert.deepEqual(b.map((x) => [x.from, x.to, x.shot]), [[0, 4, "a"], [4, 9, "b"], [9, 12, "c"]]);
  assert.deepEqual(cleanBeats([], 10), [{ from: 0, to: 10, shot: "The product in use, shown clearly." }]);
  const one = cleanBeats([{ from: 0, to: 2, shot: "x" }], 15);
  assert.equal(one[one.length - 1].to, 15);
});

test("the writer never casts a doctor or a uniform; hands-only formats keep at most a short line", () => {
  const v = cleanVariant({ ...variant, person: "a doctor in a white coat with a stethoscope, grey beard" }, 15, formatById("presenter")!);
  assert.doesNotMatch(v.person, /doctor|white coat|stethoscope/i);
  assert.match(v.person, /grey beard/);
  const pov = cleanVariant({ ...variant, person: "", line: "this is one very long line that goes on and on and on about the product for far too many words to fit" }, 12, formatById("pov")!);
  assert.equal(pov.person, "hands only"); assert.equal(pov.line, null);
  assert.equal(cleanVariant({ ...variant, hook: "#ad @someone wow" }, 12, formatById("pov")!).hook, "ad someone wow");
});

test("the prompt: the method's structure, the exact-product clause, no text in the picture, under 2,500 characters", () => {
  const p = compilePrompt(variant, facts, formatById("remake")!, 15, { remake: true, withVideo: true, cast: false, refs: 3 });
  assert.match(p, /^Create a 15-second, 9:16 photorealistic smartphone UGC video matching the reference video's shot order/);
  assert.match(p, /Preserve the EXACT product from the 3 reference images: Shark Navigator Lift-Away \(navy blue and silver\) with the label "Shark NAVIGATOR"/);
  assert.match(p, /0\.0-4\.0s: Wide/); assert.match(p, /9\.0-15\.0s: Low/);
  assert.match(p, /No captions, no subtitles, no on-screen text/); assert.match(p, /Nobody speaks/);
  assert.ok(p.length <= 2000);
  const cast = compilePrompt({ ...variant, line: "Look at this." }, facts, formatById("presenter")!, 12, { remake: false, withVideo: false, cast: true, refs: 2 });
  assert.match(cast, /the one in the first reference image/); assert.match(cast, /the other 2 reference images/); assert.match(cast, /"Look at this\."/);
  const long = compilePrompt({ ...variant, beats: Array.from({ length: 8 }, (_, i) => ({ from: i, to: i + 1, shot: "x".repeat(400) })) }, facts, formatById("pov")!, 10, { remake: false, withVideo: false, cast: false, refs: 1 });
  assert.ok(long.length <= 2000);
});

test("every format, every option, the longest plan allowed: the prompt fits the model's 2000 and keeps the product and the spoken words (incident Dec 1 2026)", () => {
  const words = (n: number, w: string) => Array.from({ length: n }, (_, i) => `${w}${i}`).join(" ");
  const big = { name: "BLACKMASK Vanilla Coconut Hair Clay Extra Long Product Name For Testing", colour: "matte black and gold", label_text: "Clinicians' Choice BLACKMASK VANILLA COCONUT HAIR CLAY LOW SHINE / HIGH HOLD 100 ML / 100 G", category: "beauty", line: "x", use: "rubbed between the palms and worked through towel-dried hair at a bathroom mirror every morning" } as any;
  for (const f of SHOP_FORMATS) for (const seconds of [10, 12, 15]) for (const cast of [false, true]) for (const withVideo of [false, true]) {
    const raw = { title: words(10, "t"), hook: words(12, "h"), line: "Face washed, hair towel-dried, now this. Look at the texture on this clay, it's matte and scoops out thick. Work it through, and look at that finish.",
      person: words(60, "person"), setting: words(50, "place"), sound: words(40, "sound"), caption: "c",
      beats: Array.from({ length: 8 }, (_, i) => ({ from: i * 1.5, to: (i + 1) * 1.5, shot: words(50, "shot") })) };
    const v = cleanVariant(raw, seconds, f);
    const p = compilePrompt(v, big, f, seconds, { remake: f.id === "remake", withVideo, cast, refs: 4 });
    assert.ok(p.length <= 2000, `${f.id} ${seconds}s cast=${cast} video=${withVideo}: ${p.length}`);
    assert.ok(p.includes("Preserve the EXACT product") && p.includes(big.name) && p.includes(big.label_text.slice(0, 80)), f.id);
    if (v.line) assert.ok(p.includes(`"${v.line}"`), `${f.id}: spoken line kept whole`);
    else assert.match(p, /Nobody speaks/);
    assert.match(p, /0\.0-/); assert.match(p, /No captions/);
    assert.ok(!/\b(person|place|shot|sound)\d*[a-z]$/.test(p.split("\n").pop()!), "never cut mid-word");
  }
});

test("a normal plan is not shortened at all", () => {
  const f = formatById("grwm")!;
  const v = cleanVariant({ title: "Bathroom mirror", line: "Look at that finish.", person: "Man in his mid-20s with short dark hair", setting: "A home bathroom", sound: "tap water", beats: [{ from: 0, to: 6, shot: "Splashes water on his face." }, { from: 6, to: 12, shot: "Works the clay through his hair." }] }, 12, f);
  const p = compilePrompt(v, { name: "Hair Clay", category: "beauty" } as any, f, 12, { remake: false, withVideo: false, cast: false, refs: 1 });
  assert.ok(p.includes(f.recipe) && p.includes("Natural practical movement"), "full recipe and full closing rules");
});

test("a run is cleaned: the format's needs are enforced, quality falls back to Standard, text and the AI note default on", () => {
  const id = "11111111-1111-4111-8111-111111111111", src = "22222222-2222-4222-8222-222222222222";
  assert.throws(() => cleanRun({ format: "remake", product: id }), /winning video/);
  assert.throws(() => cleanRun({ format: "presenter", product: id }), /who presents/);
  assert.throws(() => cleanRun({ format: "nope", product: id }), /format/);
  const r = cleanRun({ format: "remake", product: id, source: src, closer: true, quality: "weird", seconds: 99, variant });
  assert.equal(r.quality, "standard"); assert.equal(r.seconds, 15); assert.equal(r.text, false); assert.equal(r.label, false); assert.equal(r.closer, true);
  assert.equal(cleanRun({ format: "pov", product: id, closer: true, variant }).closer, false, "closer needs a source");
});

test("the quote request: product photos as references (cast first), the source only when closer, our prompt on the server", async () => {
  const id = "11111111-1111-4111-8111-111111111111", r2 = "33333333-3333-4333-8333-333333333333", r3 = "44444444-4444-4444-8444-444444444444", cast = "55555555-5555-4555-8555-555555555555", src = "22222222-2222-4222-8222-222222222222";
  const row = { id, kind: "image", status: "ready", probe: { product: facts, shop_kit: { refs: [r2, r3] } } };
  const sb: any = { from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }) }) }) };
  const a = await shopQuoteRequest(sb, "u", { shop: { format: "presenter", product: id, cast, quality: "best", seconds: 12, variant } });
  assert.equal(a.req.endpoint, "bytedance/seedance-2.5/reference-to-video");
  assert.deepEqual(a.req.inputs, { image_urls: [cast, id, r2, r3] });
  assert.equal(a.req.params.resolution, "720p"); assert.equal(a.req.params.duration, 12); assert.equal(a.req.params.aspect_ratio, "9:16");
  assert.equal(a.keep.product, id); assert.equal(a.keep.shop.params.prompt, a.req.params.prompt);
  const b = await shopQuoteRequest(sb, "u", { shop: { format: "remake", product: id, source: src, closer: true, quality: "draft", variant } });
  assert.deepEqual(b.req.inputs, { image_urls: [id, r2, r3], video_urls: [src] });
  assert.equal(b.req.params.resolution, "480p");
  // Fit check is not refused for a product read as another kind: the page informs, the person decides (owner, Nov 30 2026)
  const c = await shopQuoteRequest(sb, "u", { shop: { format: "fitcheck", product: id, variant } });
  assert.ok(c.req.params.prompt.length > 0);
});

test("winners are read from any listing or search shape, ranked by views a day, long and old ones left out", () => {
  const now = Date.parse("2026-11-30T12:00:00Z");
  const listing = { product_info: { product_base: { sold_count: 7160 } }, related_videos: [
    { item_id: "7400000000000000001", play_count: 100000, upload_time: (now - 2 * 86400000) / 1000, author_name: "a", title: "one", duration: 20 },
    { item_id: "7400000000000000002", play_count: 900000, upload_time: (now - 60 * 86400000) / 1000, author_name: "b", duration: 14 },
  ] };
  const search = { search_item_list: [{ aweme_info: { aweme_id: "7400000000000000003", desc: "three", create_time: (now - 1 * 86400000) / 1000, statistics: { play_count: 80000, digg_count: 900 }, author: { unique_id: "c" }, video: { duration: 45000 } } },
    { aweme_info: { aweme_id: "7400000000000000004", desc: "four", create_time: (now - 1 * 86400000) / 1000, statistics: { play_count: 120000 }, author: { unique_id: "d" }, video: { duration: 12000 } } }] };
  const all = [...videosIn(listing, "listing"), ...videosIn(search, "search")];
  assert.equal(all.length, 4); assert.equal(soldCount(listing), 7160);
  assert.equal(all.find((v) => v.id === "7400000000000000003")!.seconds, 45, "milliseconds read as seconds");
  assert.equal(all.find((v) => v.id === "7400000000000000004")!.url, "https://www.tiktok.com/@d/video/7400000000000000004");
  const ranked = rankWinners(all, { days: 7, now });
  assert.deepEqual(ranked.map((v) => v.id), ["7400000000000000004", "7400000000000000001"], "45 s and 60-day-old ones out; 120k in a day beats 100k in two");
  assert.ok(heat({ views: 100, posted_at: new Date(now - 86400000).toISOString() }, now) === 100);
});

test("the plan: Claude's variants cleaned, the source's frames and words sent, the count capped", async () => {
  let sent: any = null;
  const out = await planVariants({ env: {}, claude: async (body) => { sent = body; return { read: "A woman vacuums a rug.", variants: Array.from({ length: 9 }, () => ({ ...variant, person: "nurse in scrubs, 40s" })) }; } },
    { facts, format: formatById("remake")!, seconds: 15, count: 9, notes: null, source: { frames: [Buffer.from("a"), Buffer.from("b")], words: "let me make this decision easy", seconds: 22 }, photo: null }, "u");
  assert.equal(out.variants.length, 6); assert.equal(out.read, "A woman vacuums a rug.");
  assert.doesNotMatch(out.variants[0].person, /nurse|scrubs/);
  const images = sent.messages[0].content.filter((c: any) => c.type === "image");
  assert.equal(images.length, 2);
  assert.match(JSON.stringify(sent.messages[0].content), /never reuse its sentences/);
  // every plan is told to set scenes where the product is really used
  assert.match(sent.system, /Real use, real place/);
});

test("the plan: the product's real use reaches the planner and the prompt; speech off empties every spoken line", async () => {
  let sent: any = null;
  const shampoo = { name: "Argan shampoo", category: "beauty", colour: "amber", label_text: null, line: "A shampoo for dry hair.", use: "in the shower, worked into wet hair" } as any;
  const out = await planVariants({ env: {}, claude: async (body) => { sent = body; return { variants: [{ ...variant, line: "Look at this lather." }, { ...variant, line: "Here's why." }] }; } },
    { facts: shampoo, format: formatById("grwm")!, seconds: 12, count: 2, notes: null, speech: false, source: null, photo: null }, "u");
  const text = JSON.stringify(sent.messages[0].content);
  assert.match(text, /in the shower, worked into wet hair/);
  assert.match(text, /Nobody speaks in these videos/);
  assert.ok(out.variants.every((v) => v.line === null));
  const prompt = compilePrompt(out.variants[0], shampoo, formatById("grwm")!, 12, { remake: false, withVideo: false, cast: false, refs: 1 });
  assert.match(prompt, /It is used in the shower, worked into wet hair; show it used exactly that way/);
  assert.match(prompt, /Nobody speaks\./);
});

test("the overlay: the hook for its first seconds and the AI note, TikTok's text look; nothing when both are off", async () => {
  const ass = shopOverlayAss("This vacuum splits {in} two", true, 12)!;
  assert.match(ass, /Dialogue: 0,0:00:00\.00,0:00:03\.20,Hook,,0,0,0,,\{\\fad\(80,200\)\}This vacuum splits in two/);
  assert.match(ass, /Dialogue: 0,0:00:00\.00,0:00:12\.00,Note,,0,0,0,,AI-generated/);
  assert.equal(shopOverlayAss(null, false, 12), null);
  // the AI note is readable: 44 px white in a dark box (BorderStyle 3), not 30 px at 75 % white
  assert.match(ass, /Style: Note,Poppins SemiBold,44,&H00FFFFFF,[^\n]*,3,10,0,2,/);
  let args: string[] = [];
  const done = await finishShopVideo({ env: {}, run: async (a) => { args = a; const { writeFile } = await import("node:fs/promises"); await writeFile(a[a.length - 1], "x"); } }, { id: "j", options: { shop: { text: true, label: false, variant } } }, "/dev/null/never", 12);
  assert.equal(done, false, "a missing file never throws, the clip is kept as it is");
  assert.ok(args.includes("-vf"));
  // words on screen are opt-in: with no text flag (and the note off) there is nothing to burn, so nothing runs
  let ran = false;
  // nothing is burned unless asked: no hook, no AI-generated tag by default (owner, Dec 1 2026)
  const none = await finishShopVideo({ env: {}, run: async () => { ran = true; } }, { id: "j2", options: { shop: { variant } } }, "/dev/null/never", 12);
  assert.equal(none, false); assert.equal(ran, false, "no hook unless text: true");
});

test("spoken lines fit their length: whole sentences inside about 2.4 words a second; prompt punctuation is clean", async () => {
  const { fitLine, wordBudget } = await import("../src/studio-tiktok-shop.js");
  assert.equal(wordBudget(12), 28); assert.equal(wordBudget(15), 36);
  const long = "Look at this. It's a fleece hood that pulls up over your head, face and neck. Here's the drawstring, here's the little M patch, and it just cinches down like this. Fleece outside, sherpa lining inside.";
  const fit = fitLine(long, 12);
  assert.ok(fit.split(/\s+/).length <= 28); assert.match(fit, /^Look at this\. It's a fleece hood/); assert.match(fit, /\.$/);
  assert.equal(fitLine("Short and sweet.", 10), "Short and sweet.");
  const v = cleanVariant({ ...variant, person: "Lena, a woman in her 30s, black vest.", setting: "a truck cab.", sound: "wind.", line: long }, 12, formatById("presenter")!);
  const p = compilePrompt(v, facts, formatById("presenter")!, 12, { remake: false, withVideo: false, cast: true, refs: 2 });
  assert.doesNotMatch(p, /\.\./); assert.match(p, /They wear: a woman in her 30s, black vest\./); assert.match(p, /Sound: wind; no music/);
});

test("the words check: the real test results (Nov 30 2026) are judged as a person would", async () => {
  const { speechMatch } = await import("../src/studio-tiktok-shop.js");
  // presenter: said exactly
  assert.equal(speechMatch("Look at this! It's a fleece hood that pulls over your head, face and neck.", "Look at this. It's a fleece hood that pulls over your head, face, and neck.").ok, true);
  // remake: an extra garbled sentence
  assert.equal(speechMatch("Look at this hood. Pull it up and it covers your head, face and neck in one piece. Flip the panel down and see that grey sherpa inside.",
    "Look at this hood. Pull it up, and it covers your head, face, and neck in one piece. Now, this tweed hid that gray sherpa inside. Flip the panel down and see that gray sherpa inside.").ok, false);
  // a silent video that spoke
  assert.equal(speechMatch(null, "Is that yours?").ok, false);
  assert.equal(speechMatch(null, "").ok, true);
});

test("share links: tiktok.com/t/… is followed to the product, the sharer's ids dropped; a video link is refused in plain words", async () => {
  const { isTikTokShopUrl, isTikTokShortLink, resolveTikTokShopLink } = await import("../src/studio-shop.js");
  const share = "https://www.tiktok.com/t/ZP95JqgyCLHK7-8ibeU/";
  assert.equal(isTikTokShopUrl(share), true); assert.equal(isTikTokShortLink(share), true);
  assert.equal(isTikTokShortLink("https://www.tiktok.com/shop/pdp/1729965353009058102"), false);
  // the redirect seen live (Nov 30 2026), query trimmed here; the real one carries unique_id and user_id
  const hop = (location: string) => (async () => new Response(null, { status: 301, headers: { location } })) as any;
  const out = await resolveTikTokShopLink(share, hop("https://www.tiktok.com/view/product/1729965353009058102?_svg=3&unique_id=someone&user_id=7491381347560309806&utm_source=sms"));
  assert.equal(out, "https://www.tiktok.com/shop/pdp/1729965353009058102");
  assert.doesNotMatch(out, /unique_id|user_id|\?/);
  await assert.rejects(resolveTikTokShopLink(share, hop("https://www.tiktok.com/@someone/video/7713039888811101454?is_from_webapp=1")), /opens a video, not a product/);
  await assert.rejects(resolveTikTokShopLink(share, hop("https://evil.example/view/product/1729965353009058102")), /doesn't open a TikTok Shop product/);
  assert.equal(await resolveTikTokShopLink("https://www.tiktok.com/shop/pdp/abc/1729965353009058102", hop("x")), "https://www.tiktok.com/shop/pdp/abc/1729965353009058102", "a full link is used as it is");
});

test("winner search words: the brand and the kind of thing when the full name finds too few", async () => {
  const { shortQuery } = await import("../src/studio-tiktok-shop.js");
  assert.equal(shortQuery("BASED white bottle"), "BASED bottle");
  assert.equal(shortQuery("HydroJug insulated water jug"), "HydroJug jug");
  assert.equal(shortQuery("Stanley cup"), "Stanley cup");
});

test("product descriptions end on a whole sentence; names end on a whole word (owner, Nov 30 2026)", async () => {
  const { wholeLine, wordCut, normalFacts } = await import("../src/studio-products.js");
  // the stored line that was cut at the old 140-character cap: repaired on read to its last whole clause
  const stored = "A white cylindrical bottle with a cap and a large black BASED logo, sold through the BASED TikTok Shop, with contents and intended user not";
  assert.equal(stored.length, 139);
  // the other two real lines cut the same way (mid-word): back to their last whole clause
  assert.equal(wholeLine("A white cylindrical bottle with a plain cap and large black BASED lettering, sold through a TikTok Shop, with no visible detail on what it c", 200),
    "A white cylindrical bottle with a plain cap and large black BASED lettering, sold through a TikTok Shop.");
  assert.equal(wholeLine("A black teardrop logo with a white dumbbell icon for HydroJug, a brand that appears to sell water bottles and jugs for fitness-minded shoppe", 200),
    "A black teardrop logo with a white dumbbell icon for HydroJug.");
  assert.equal(wholeLine(stored, 200), "A white cylindrical bottle with a cap and a large black BASED logo, sold through the BASED TikTok Shop.");
  assert.equal(normalFacts({ name: "BASED white bottle", line: stored }).line, "A white cylindrical bottle with a cap and a large black BASED logo, sold through the BASED TikTok Shop.");
  // a normal line is left exactly as it is
  assert.equal(wholeLine("An upright vacuum whose canister lifts off.", 200), "An upright vacuum whose canister lifts off.");
  assert.equal(wholeLine("A short line without a stop", 200), "A short line without a stop");
  // too long: the last whole sentence
  const two = "A stainless tumbler with a handle and a straw lid. It keeps drinks cold for a full day at work, in the car and at the gym, every single day of the week without fail.";
  assert.equal(wholeLine(two, 80), "A stainless tumbler with a handle and a straw lid.");
  // too long with no clause break: whole words, no dangling joining word, a full stop
  const one = "A fleece balaclava hood with a sherpa lining and a drawstring and a long neck gaiter for skiing and winter walks and cold commutes";
  const cut = wholeLine(one, 70);
  assert.ok(cut.length <= 71 && cut.endsWith(".") && !/\b(and|a|for|with)\.$/.test(cut), cut);
  // names: never cut inside a word
  const name = "Shark Navigator Lift-Away Upright Vacuum with Anti-Allergen Complete Seal Technology";
  const n = wordCut(name, 60);
  assert.ok(n.length <= 60 && name.startsWith(n) && name[n.length] === " ", n);
});

test("people: any format with a person may cast someone; several take turns across the videos (owner, Dec 1 2026)", async () => {
  const run = (format: string, cast: string) => cleanRun({ product: "11111111-1111-4111-8111-111111111111", format, variant, cast, ...(format === "remake" ? { source: "22222222-2222-4222-8222-222222222222" } : {}) });
  const id = "33333333-3333-4333-8333-333333333333";
  assert.equal(run("grwm", id).cast, id); assert.equal(run("taste", id).cast, id); assert.equal(run("remake", id).cast, id);
  assert.equal(run("pov", id).cast, null, "hands-only formats have nobody to cast");
  assert.equal(peopleLine([], 3), null);
  assert.match(peopleLine([{ name: "Ethan", line: "Grooming. 20s." }], 3)!, /always Ethan/);
  const two = peopleLine([{ name: "Ethan", line: "a" }, { name: "Omar", line: "b" }], 3)!;
  assert.match(two, /video 1: Ethan; video 2: Omar; video 3: Ethan/);
  const out = await planVariants({ env: {}, claude: async () => ({ variants: [variant, variant, variant] }) },
    { facts, format: formatById("dayinlife")!, seconds: 12, count: 3, notes: null, people: [{ key: "ethan", name: "Ethan", line: "a" }, { key: "omar", name: "Omar", line: "b" }], source: null, photo: null }, "u");
  assert.deepEqual(out.variants.map((v) => v.who), ["ethan", "omar", "ethan"]);
});

test("own characters: named, an adult, an invented person, one 9:16 picture at 1.5k (7 credits like a product shot)", () => {
  assert.throws(() => cleanCharacter({ look: "short dark hair, athletic, grey tee" }), /name/);
  assert.throws(() => cleanCharacter({ name: "Zed", look: "tall" }), /Describe/);
  const c = cleanCharacter({ name: "Zed <b>", gender: "woman", age: "12s", look: "A doctor in scrubs with long red hair, freckles, a green hoodie" });
  assert.equal(c.name, "Zed b"); assert.equal(c.age, "20s"); assert.doesNotMatch(c.look, /doctor|scrubs/i);
  const p = characterPrompt(c);
  assert.match(p, /adult woman/); assert.match(p, /not a celebrity or any real person/); assert.ok(p.length <= 2000);
  const q = characterQuoteRequest({ character: { name: "Zed", gender: "man", age: "30s", look: "thick black hair, trimmed beard, fit, white tee" } });
  assert.equal(q.req.endpoint, "bytedance/seedream/v5.0/pro/text-to-image");
  assert.deepEqual({ ar: q.req.params.aspect_ratio, res: q.req.params.resolution }, { ar: "9:16", res: "1.5k" });
  assert.equal(q.keep.character.name, "Zed");
  assert.equal(pickCharacter({ bad: 1 }).name, "Character");
});

test("a character picture costs 7 credits (1.5k list price $0.054 at the standard margin)", async () => {
  const { instrumentCredits, listPrice } = await import("../src/studio-instruments.js");
  const p: any = listPrice("bytedance/seedream/v5.0/pro/text-to-image");
  assert.equal(p.by_resolution["1.5k"], 0.054);
  assert.equal(instrumentCredits(0.054, PLANS, {}, { inst: { provider: "higgsfield", id: "bytedance/seedream/v5.0/pro/text-to-image", output: "image" } as any }), 7);
});

test("your own idea: the seller's words lead the plan, one video, a named kind of person matched to the Cast (owner, Dec 1 2026)", async () => {
  let sent: any = null;
  const fmt = formatById("custom")!;
  assert.equal(fmt.title, "Your own idea"); assert.ok(!SHOP_FORMATS.some((f) => f.id === "custom"), "never shown as a card");
  const out = await planVariants({ env: {}, claude: async (body) => { sent = body; return { variants: [{ ...variant, cast_id: "jake" }, { ...variant, cast_id: "nobody" }] }; } },
    { facts, format: fmt, seconds: 12, count: 1, notes: null, source: null, photo: null, brief: "A shirtless guy in the shower applying the shampoo", castChoices: [{ id: "jake", line: "Jake, man, 20s: shirtless" }, { id: "kai", line: "Kai" }] }, "u");
  assert.equal(out.variants.length, 1); assert.equal(out.variants[0].who, "jake");
  const text = JSON.stringify(sent.messages[0].content);
  assert.match(text, /THE SELLER'S OWN IDEA/); assert.match(text, /shirtless guy in the shower/); assert.match(text, /jake: Jake, man/);
  assert.deepEqual(sent.output_config.format.schema.properties.variants.items.properties.cast_id.enum, ["jake", "kai", "none"]);
  // a run of the own idea is an ordinary run, a person allowed
  const r = cleanRun({ product: "11111111-1111-4111-8111-111111111111", format: "custom", variant, cast: "33333333-3333-4333-8333-333333333333" });
  assert.equal(r.format, "custom"); assert.equal(r.cast, "33333333-3333-4333-8333-333333333333");
  // without an idea, no cast_id in the schema and nobody is matched
  const plain = await planVariants({ env: {}, claude: async (body) => { sent = body; return { variants: [{ ...variant, cast_id: "jake" }] }; } }, { facts, format: formatById("grwm")!, seconds: 12, count: 1, notes: null, source: null, photo: null }, "u");
  assert.equal(plain.variants[0].who, undefined); assert.equal(sent.output_config.format.schema.properties.variants.items.properties.cast_id, undefined);
});

test("a TikTok Shop video is charged even when the product check says it changed; a product look still is not (owner, Dec 1 2026)", async () => {
  const { creditsCharged } = await import("../src/studio-instruments.js");
  assert.equal(creditsCharged({ shop: { format: "grwm" } }, [{ ok: false }], 259), 259);
  assert.equal(creditsCharged({ shop: { format: "grwm" } }, [{ ok: true }], 259), 259);
  assert.equal(creditsCharged({ look: "kitchen" }, [{ ok: false }], 40), 0);
  assert.equal(creditsCharged({}, [], 12), 12);
});

test("the person stays the same in every shot and suits the product; a remake keeps the same kind of person (owner, Dec 1 2026)", async () => {
  const p = compilePrompt({ ...variant, person: "Man in his 30s, medium brown hair" }, facts, formatById("remake")!, 15, { remake: true, withVideo: true, cast: false, refs: 2 });
  assert.match(p, /same hair length, colour and amount/); assert.match(p, /never adds hair/); assert.ok(p.length <= 2000);
  assert.doesNotMatch(compilePrompt({ ...variant, person: "hands only" }, facts, formatById("pov")!, 10, { remake: false, withVideo: false, cast: false, refs: 1 }), /same hair length/);
  let sent: any = null;
  await planVariants({ env: {}, claude: async (b) => { sent = b; return { variants: [variant] }; } }, { facts, format: formatById("remake")!, seconds: 15, count: 1, notes: null, source: { frames: [Buffer.from("a")], words: "", seconds: 15 }, photo: null }, "u");
  assert.match(sent.system, /enough hair on top to style/);
  assert.match(JSON.stringify(sent.messages[0].content), /same kind of person as in it \(same gender/);
});
