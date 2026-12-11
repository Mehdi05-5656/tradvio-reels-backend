import test from "node:test";
import assert from "node:assert/strict";
import { STORY_TEMPLATES, templateById, templatesOffered, storyRoom, withRoom, makeStoryRoom, cutSentences, splitAt, snapStory, storyPart, splitStory, joinTakesArgs, textEndpoint, cleanShots, cleanStory, compileStoryPrompt, noEmoji, keepEmoji, layoutCaption, storyOverlay, emojiCode, STORY_EMOJI, planStories, realSpans, shotsToDrop, storiesOffered, storyExtraCredits, storyMusicUsd, storyOverlayAss, STORY_FORMAT, STORY_SYSTEM, labelShots, storyCheck, type RealShot } from "../src/studio-product-ads.js";
import { cleanRun, formatById, SHOP_FORMATS, shopQuoteRequest } from "../src/studio-tiktok-shop.js";
import { MAX_PROMPT } from "../src/studio-instruments.js";
import { creditValueFloor } from "../src/studio-pricing.js";
import { PLANS } from "../src/studio.js";

const TOTAL_MUSIC = 339, TOTAL_REAL = 351; // a 15 s Standard story (Dec 10 2026: the room picture priced in; 335 / 348 before)
const facts = { name: "AMIR motion night light", category: "home", colour: "white", label_text: null, line: "A small square stick-on LED light that switches on when it senses motion in the dark.", use: "stuck on a hallway or stair wall; turns on only in the dark when someone walks by, off after about 20 s" } as any;
const raw = {
  title: "Night hallway fall", person: "an elderly woman in her late 70s, short grey hair, light blue nightgown, beige slippers", setting: "an upstairs hallway in a family home",
  place: "hallway", animal: "", cta: "light", shows: "The lights switch on by themselves when she walks past at night.", music: "soft emotional piano", caption: "No more dark hallways #home", sound: "night room tone, slippers",
  shots: [
    { from: 0, to: 3, shot: "Infrared: she leaves her bedroom and at 1.2 s drops to one knee, grabbing the wall.", device: "nightcam", role: "problem", caption: "3 AM. Dark hallway. 😰" },
    { from: 3, to: 5, shot: "Infrared, low: her hand on the carpet as she gets up.", device: "nightcam", role: "problem", caption: "3 AM. Dark hallway. 😰" },
    { from: 5, to: 8.5, shot: "Daytime: hands press the light onto the wall; it switches on as a hand passes.", device: "pov", role: "fix", caption: "The fix: stick-on motion lights 💡" },
    { from: 8.5, to: 12, shot: "Night: as she steps out, the lights switch on one after another; she walks steadily.", device: "homecam", role: "payoff", caption: "Every step lit, all night ✨" },
    { from: 12, to: 15, shot: "Low: her slippers pass the glowing lights to the bathroom door.", device: "phone", role: "payoff", caption: "Every step lit, all night ✨" },
  ],
};

test("the story format: its own entry, admins only while enabled, never in the ranked list", () => {
  assert.equal(formatById("story"), STORY_FORMAT);
  assert.equal(STORY_FORMAT.needs_source, false); assert.equal(STORY_FORMAT.default_seconds, 15);
  assert.ok(!SHOP_FORMATS.some((f) => f.id === "story"), "kept out of SHOP_FORMATS so the ranker and the open list never see it");
  assert.equal(storiesOffered({}, true), false);
  assert.equal(storiesOffered({ STUDIO_PRODUCT_ADS_ENABLED: "true" }, false), false);
  assert.equal(storiesOffered({ STUDIO_PRODUCT_ADS_ENABLED: "true" }, true), true);
  assert.equal(storiesOffered({ STUDIO_PRODUCT_ADS_OPEN: "true" }, false), true);
});

test("a planned story is cleaned: no emoji, keyword in capitals, shots cover the length, the run keeps it", () => {
  const v = cleanStory(raw, 15);
  assert.equal(v.story.cta, "LIGHT"); assert.equal(v.story.place, "HALLWAY"); assert.equal(v.story.animal, null);
  assert.equal(v.story.shots[0].caption, "3 AM. Dark hallway. 😰", "emoji from the drawable set are kept");
  assert.equal(v.story.shots.at(-1)!.to, 15); assert.equal(v.line, null);
  assert.deepEqual(v.beats.map((b) => b.from), [0, 3, 5, 8.5, 12]);
  // a bad keyword is dropped; unknown devices fall back to a phone
  assert.equal(cleanStory({ ...raw, cta: "comment below!!" }, 15).story.cta, null);
  assert.equal(cleanShots([{ from: 0, to: 15, shot: "x", device: "drone", role: "?", caption: "a" }], 15)[0].device, "phone");
  const run = cleanRun({ product: "6a6f6a6f-6a6f-4a6f-8a6f-6a6f6a6f6a6f", format: "story", quality: "standard", seconds: 15, variant: v });
  assert.equal((run.variant as any).story.cta, "LIGHT");
  assert.equal(noEmoji("Found her 🥹 right away 🐈‍⬛"), "Found her right away");
});

test("the story prompt: devices described, the product absent before its reveal, within the limit, no text asked for", () => {
  const v = cleanStory(raw, 15);
  const p = compileStoryPrompt(v, facts, 15, { cast: false, refs: 2 });
  assert.ok(p.length <= MAX_PROMPT, `${p.length}`);
  assert.match(p, /infrared night vision/); assert.match(p, /It first appears at 5\.0 s; before that it is not in the picture at all/);
  assert.match(p, /0\.0-3\.0s \(nightcam, no product\)/); assert.match(p, /5\.0-8\.5s \(pov\):/); assert.match(p, /No text of any kind in the picture/);
  // long plans are shortened, never cut past the limit
  const long = cleanStory({ ...raw, person: "x ".repeat(400), shots: raw.shots.map((s) => ({ ...s, shot: `${s.shot} `.repeat(6) })) }, 15);
  assert.ok(compileStoryPrompt(long, facts, 15, { cast: true, refs: 3 }).length <= MAX_PROMPT);
});

test("real shots come from measured cuts; tiny slivers merge; a short wrong-product shot is dropped", () => {
  assert.deepEqual(realSpans([3.0, 4.958, 5.083, 8.917], 15).map((s) => [s.from, s.to]), [[0, 3], [3, 5.083], [5.083, 8.917], [8.917, 15]]);
  assert.deepEqual(realSpans([], 12), [{ from: 0, to: 12 }]);
  const shots: RealShot[] = [{ from: 0, to: 4.96, plan: 1, product: "absent" }, { from: 4.96, to: 5.42, plan: 3, product: "wrong" }, { from: 5.42, to: 15, plan: 3, product: "right" }];
  assert.deepEqual(shotsToDrop(shots).map((s) => s.from), [4.96]);
  assert.deepEqual(shotsToDrop([{ from: 0, to: 0.4, plan: 1, product: "wrong" }]), [], "the opening is never dropped");
});

test("the overlay: captions on the real shots (merged when the same), the keyword at the end, HUDs with a ticking clock", () => {
  const v = cleanStory(raw, 15);
  const shots: RealShot[] = [{ from: 0, to: 2.6, plan: 1, product: "absent" }, { from: 2.6, to: 4.9, plan: 2, product: "absent" }, { from: 4.9, to: 8.2, plan: 3, product: "right" }, { from: 8.2, to: 11.4, plan: 4, product: "right" }, { from: 11.4, to: 15, plan: 5, product: "right" }];
  const ass = storyOverlayAss(v.story, shots, 15, { label: false, now: new Date(2026, 11, 8, 19, 0, 0) });
  const caps = ass.split("\n").filter((l) => l.includes(",Cap,"));
  assert.match(caps[0], /^Dialogue: 2,0:00:00\.00,0:00:04\.90,Cap,,0,0,0,,\{\\an7\\pos\(\d+,300\)\}3 AM\. Dark hallway\. \{\\alpha&HFF&\\p1\}m 0 0 l \d+ 0/, "two night shots with the same words are one caption, cut on the real cut; the emoji's room is kept");
  assert.ok(caps.some((l) => l.startsWith("Dialogue: 2,0:00:08.20,0:00:13.20,Cap") && l.includes("Every step lit, all night")), "the last two shots share a caption until the keyword");
  assert.match(caps.at(-1)!, /^Dialogue: 2,0:00:13\.20,0:00:15\.00,Cap,.*Comment "LIGHT" for the link/);
  const ov = storyOverlay(v.story, shots, 15, { label: false, now: new Date(2026, 11, 8, 19, 0, 0) });
  assert.deepEqual(ov.emoji.map((e) => [e.file, e.from, e.to]), [["1f630", 0, 4.9], ["1f4a1", 4.9, 8.2], ["2728", 8.2, 13.2], ["1f517", 13.2, 15]]);
  const clock = ass.split("\n").filter((l) => l.includes(",Clock,"));
  assert.equal(clock.length, 6, "one clock line per started second of each night-camera shot (0-2.6 s, 2.6-4.9 s)");
  assert.match(clock[0], /12\/08\/2026  02:13:52 AM$/); assert.match(clock[1], /02:13:53 AM$/);
  assert.ok(ass.includes("REC") && ass.includes("HALLWAY"));
  const cam = ass.split("\n").find((l) => l.includes(",CamClock,") && l.startsWith("Dialogue: 1,0:00:08.20"));
  assert.ok(cam, "the home-cam shot gets its own clock"); assert.match(cam!, / 0[2-4]:\d\d:\d\d$/, "at night, because the story has a night camera");
  assert.ok(!ass.includes("AI-generated")); assert.ok(storyOverlayAss(v.story, shots, 15, { label: true, now: new Date() }).includes("AI-generated"));
});

test("a story's extras (music, a sound bed, Claude) are priced in: the first live story's real cost clears the 50 % floor", async () => {
  assert.equal(storyMusicUsd(15), 0.0375);
  const floor = creditValueFloor(PLANS);
  const { shopPrice, qualityById } = await import("../src/studio-tiktok-shop.js");
  const seedance = shopPrice(PLANS, qualityById("standard"), 15, false, {}).credits;
  const total = seedance + storyExtraCredits(PLANS, 15, true);
  assert.equal(total, TOTAL_REAL, "with the scene's own sound, the room picture priced in");
  // music only: no sound bed can be needed; job 5105b84e's cost without its bed ($2.6910) still clears the floor
  const musicOnly = seedance + storyExtraCredits(PLANS, 15, false);
  assert.equal(musicOnly, TOTAL_MUSIC);
  // live story 5 (job b61f239d) booked $2.677 with its plan; with the room picture ($0.03) it clears the floor
  assert.ok(1 - (2.677 + 0.03) / (musicOnly * floor) >= 0.5, "two takes and a room picture");
  assert.ok(1 - 2.691 / (musicOnly * floor) >= 0.5, "music-only margin");
  assert.equal(cleanStory(raw, 15).story.sound, "music", "music only by default"); assert.equal(cleanStory({ ...raw, sound: "real" }, 15).story.sound, "real");
  // job 08b7dc3d booked $2.7857 (Seedance 2.6025, bed 0.0995, music 0.0377, Claude 0.0459)
  const margin = 1 - 2.7857 / (total * floor);
  assert.ok(margin >= 0.5, `margin ${margin}`);
});

test("the planner asks for stories with the formula's rules and returns cleaned variants", async () => {
  let body: any = null;
  const out = await planStories({ env: {}, claude: async (b: any) => { body = b; return { variants: [raw, { ...raw, title: "Second" }] }; } },
    { facts, seconds: 15, count: 2, notes: null, keyword: "glow", photo: null }, "u1");
  assert.equal(out.variants.length, 2); assert.equal(out.variants[0].story.cta, "GLOW", "the seller's keyword wins");
  assert.match(STORY_SYSTEM, /absent, off or unused before its reveal/); assert.match(STORY_SYSTEM, /No children or babies on screen/);
  assert.match(body.messages[0].content.at(-1).text, /chapters voice/);
});

test("shot labels fall back to time overlap when there is no key", async () => {
  const v = cleanStory(raw, 15);
  const got = await labelShots({ env: {} }, { id: "j" }, "/nope.mp4", [{ from: 0, to: 2.8 }, { from: 2.8, to: 6 }, { from: 6, to: 15 }], v.story, null);
  assert.deepEqual(got.map((s) => s.plan), [1, 2, 4]);
});

test("captions: only drawable emoji, at most two; lines wrapped and centred; every emoji has its picture", async () => {
  assert.equal(keepEmoji("Found her 🦄 right away 🥹 😭 😍"), "Found her right away 🥹 😭");
  assert.equal(keepEmoji("Safe ❤️"), "Safe ❤️");
  const one = layoutCaption("The fix: stick-on motion lights 💡");
  assert.equal(one.lines.length, 1); assert.ok(Math.abs(one.lines[0].x + one.lines[0].width / 2 - 540) <= 1, "centred");
  const two = layoutCaption("My dad fell and was left alone in the bathroom for 5 hours 😭");
  assert.equal(two.lines.length, 2); assert.ok(two.lines.every((l) => l.width <= 900)); assert.equal(two.lines[1].y - two.lines[0].y, 66);
  const em = two.lines[1].parts.find((p) => "emoji" in p) as any;
  assert.equal(em.emoji, "1f62d"); assert.ok(em.x > two.lines[1].x && em.x < two.lines[1].x + two.lines[1].width);
  // libass calibration (Dec 8 2026, ffmpeg 5): "Every step lit, all night" inks 502 px wide at size 66
  const cal = layoutCaption("Every step lit, all night");
  assert.ok(Math.abs(cal.lines[0].width - 505) <= 6, `${cal.lines[0].width}`);
  const { existsSync } = await import("node:fs");
  for (const e of STORY_EMOJI) assert.ok(existsSync(`assets/emoji/${emojiCode(e)}.png`), e);
});

test("live job 08b7dc3d: the hook caption opens even when the first shot is labelled as shot 2; a comment caption is left to the keyword line", () => {
  const v = cleanStory({ ...raw, shots: [...raw.shots.slice(0, 4), { from: 12, to: 15, shot: "She plays.", device: "homecam", role: "payoff", caption: "Comment LIGHT 🐾" }] }, 15);
  const shots: RealShot[] = [{ from: 0, to: 4.04, plan: 2, product: "right" }, { from: 4.04, to: 8.75, plan: 3, product: "right" }, { from: 8.75, to: 13.08, plan: 4, product: "right" }, { from: 13.08, to: 15, plan: 5, product: "right" }];
  const caps = storyOverlayAss(v.story, shots, 15, { label: false, now: new Date() }).split("\n").filter((l) => l.includes(",Cap,"));
  assert.ok(caps[0].startsWith("Dialogue: 2,0:00:00.00,0:00:04.04,Cap") && caps[0].includes("3 AM. Dark hallway."));
  assert.equal(caps.filter((l) => /Comment/.test(l)).length, 1, "one comment line only");
  assert.match(caps.at(-1)!, /^Dialogue: 2,0:00:13\.08,0:00:15\.00,Cap,.*Comment "LIGHT" for the link/, "the keyword line takes the comment shot's place");
});

test("live job 5105b84e: captions and their emoji change on the same frame (times rounded down to hundredths)", () => {
  const v = cleanStory(raw, 15);
  const shots: RealShot[] = [{ from: 0, to: 4.9, plan: 1, product: "absent" }, { from: 4.9, to: 11.2083, plan: 3, product: "right" }, { from: 11.2083, to: 15, plan: 4, product: "right" }];
  const ov = storyOverlay(v.story, shots, 15, { label: false, now: new Date() });
  const cap = ov.ass.split("\n").find((l) => l.includes(",Cap,") && l.includes("Every step lit"))!;
  assert.ok(cap.startsWith("Dialogue: 2,0:00:11.20,"), cap.slice(0, 40));
  assert.equal(ov.emoji.find((e) => e.file === "2728")!.from, 11.2);
  const p = compileStoryPrompt(v, facts, 15, { cast: false, refs: 2 });
  assert.match(p, /No text of any kind in the picture/); assert.ok(p.length <= MAX_PROMPT);
});

test("a story's product check: from the shot labels; a story may end without the product; early showings counted", () => {
  const v = cleanStory(raw, 15).story;
  assert.deepEqual(storyCheck(null, v), { ok: null });
  assert.deepEqual(storyCheck({ shots: [{ plan: 1, product: "absent" }, { plan: 3, product: "right" }, { plan: 5, product: "absent" }] }, v), { ok: true, problem: null });
  assert.deepEqual(storyCheck({ shots: [{ plan: 1, product: "right" }, { plan: 2, product: "absent" }, { plan: 4, product: "right" }] }, v), { ok: true, problem: null, early: 1 });
  assert.equal(storyCheck({ shots: [{ plan: 1, product: "absent" }, { plan: 3, product: "absent" }] }, v).problem, "The product is not seen after the problem");
  assert.match(STORY_SYSTEM, /frame every problem shot on a part of the place where the product will not stand/);
});

test("live job be2dcc56: the problem-shot tags and the sound line never cost the shots their events", () => {
  const shot = (from: number, to: number, role: string, device: string, text: string) => ({ from, to, role, device, shot: text, caption: "x" });
  const v = cleanStory({
    title: "Plant knocked off sill", person: "Hands only: adult hands, grey sweatshirt cuffs, short plain nails.", setting: "Bright apartment living room with a smooth pale tile floor, a window with a sill, and a sofa.",
    place: "LIVING ROOM", animal: "One brown tabby cat with black stripes, yellow-green eyes, white chin, medium build.", cta: "PLAY", shows: "A suction-cup base holds the wand upright on the floor while the cat bats the dangling butterfly toy on its own.",
    music: "Playful light ukulele", caption: "x", sound: "Room tone, pot thud, soil scattering, curtain scratch, suction squeak, clip click, bell and ribbon rustle, wand boing, soft paw pats.",
    shots: [
      shot(0, 1.8, "problem", "homecam", "Fixed corner view of the windowsill and a potted green plant. The brown tabby jumps up and shoves the pot off. It crashes to the floor and soil scatters."),
      shot(1.8, 4, "problem", "homecam", "Same view. The tabby sits in the spilled soil with muddy paws, tail flicking, then claws at the curtain edge. The tile floor by the window is empty."),
      shot(4, 6.5, "fix", "pov", "Warm daylight, hands kneel on the pale tile floor and press a black suction-cup base down firmly. The thin black wire wand rises from it."),
      shot(6.5, 9, "fix", "pov", "Close on hands clipping the multicolour butterfly with ribbon tail onto the wand end, then bending the wand so the toy dangles at cat height."),
      shot(9, 12, "payoff", "phone", "Tabby lies on the tile floor and swats at the dangling butterfly. The wand bounces, ribbons swing, and the cat's paw lifts again."),
      shot(12, 15, "payoff", "homecam", "Same corner view as the first shot. The plant is back on the sill. The tabby is on the floor batting the bouncing butterfly, wand stuck upright."),
    ],
  }, 15);
  const wand = { name: "Furva Suction Cup Cat Wand Toy", colour: "black with multicolour", label_text: null, use: "stuck to a smooth floor or surface while an indoor cat bats the dangling toy" } as any;
  const music = compileStoryPrompt({ ...v, story: { ...v.story, sound: "music" } }, wand, 15, { cast: false, refs: 1 });
  assert.ok(music.length <= MAX_PROMPT, `${music.length}`);
  assert.match(music, /shoves the pot off\./, "the problem event survives whole (it was cut to 'and a potted' on live)");
  assert.match(music, /The plant is back on the sill\./); assert.doesNotMatch(music, /5105b84e/, "no notes of ours in the prompt");
  assert.match(music, /The same hands and sleeves in every shot/); assert.doesNotMatch(music, /Same faces/);
  assert.match(music, /0\.0-1\.8s \(homecam, no product\)/); assert.match(music, /first appears at 4\.0 s/);
  assert.doesNotMatch(music, /^Sound:/m, "no sound line when Seedance makes no sound");
  assert.doesNotMatch(music, /\.,|\.\./, "no doubled stops");
  const real = compileStoryPrompt({ ...v, story: { ...v.story, sound: "real" } }, wand, 15, { cast: false, refs: 1 });
  assert.match(real, /^Sound: /m); assert.ok(real.length <= MAX_PROMPT);
});

test("shot lines are shortened to whole sentences; a long first sentence is cut at a word", () => {
  assert.equal(cutSentences("One two. Three four five. Six.", 20), "One two.");
  assert.equal(cutSentences("One two. Three four five. Six.", 99), "One two. Three four five. Six.");
  assert.equal(cutSentences("A very long first sentence with no stop at all", 20), "A very long first");
});

test("two takes: the reveal on a whole second, the problem shots without the product, the rest with it", () => {
  const v = cleanStory(raw, 15);
  assert.equal(splitAt(v.story, 15), 5);
  assert.equal(splitAt({ ...v.story, shots: v.story.shots.map((x) => ({ ...x, role: "fix" as const })) }, 15), null, "no problem shot: one take");
  assert.equal(splitAt(v.story, 7), null, "too short for two 4 s takes");
  assert.equal(splitAt({ ...v.story, shots: v.story.shots.map((x, i) => (i === 0 ? { ...x, to: 2.4 } : i === 1 ? { ...x, from: 2.4 } : x)) }, 15), 5, "a 2.4 s problem: still the 5 s reveal (shot 2 is a problem too)");
  const snapped = snapStory(v, 15, 4);
  assert.deepEqual(snapped.story.shots.map((x) => [x.from, x.to]), [[0, 2.4], [2.4, 4], [4, 7.85], [7.85, 11.7], [11.7, 15]]);
  assert.deepEqual(storyPart(snapped, 4, 15).story.shots.map((x) => x.from), [0, 3.85, 7.7]);
  const sp = splitStory(v, facts, 15, { cast: null, refs: 2, endpoint: "bytedance/seedance-2.0/reference-to-video", resolution: "720p", env: {} })!;
  assert.equal(sp.at, 5);
  assert.equal(sp.problem.endpoint, "bytedance/seedance-2.0/text-to-video"); assert.deepEqual(sp.problem.inputs, {});
  assert.deepEqual({ d: sp.problem.params.duration, a: sp.problem.params.generate_audio, r: sp.problem.params.resolution }, { d: 5, a: false, r: "720p" });
  assert.doesNotMatch(sp.problem.params.prompt, /AMIR|night light|reference image|no product/i, "the problem take never hears of the product");
  assert.match(sp.problem.params.prompt, /^5-second 9:16/); assert.match(sp.problem.params.prompt, /0\.0-3\.0s \(nightcam\)/);
  assert.match(sp.main.prompt, /^10-second 9:16/); assert.match(sp.main.prompt, /AMIR motion night light/); assert.match(sp.main.prompt, /0\.0-3\.5s \(pov\)/);
  assert.doesNotMatch(sp.main.prompt, /first appears at|before its reveal/);
  assert.equal(sp.main.seconds, 10);
  const cast = splitStory(v, facts, 15, { cast: "c1", refs: 2, endpoint: "bytedance/seedance-2.5/reference-to-video", resolution: "720p", env: {} })!;
  assert.equal(cast.problem.endpoint, "bytedance/seedance-2.5/reference-to-video", "with a cast picture: the reference model, the face only");
  assert.deepEqual(cast.problem.inputs, { image_urls: ["c1"] });
  assert.equal(splitStory(v, facts, 15, { cast: null, refs: 2, endpoint: "x/reference-to-video", resolution: "720p", env: { STUDIO_PRODUCT_ADS_SPLIT: "false" } }), null);
  assert.equal(textEndpoint("bytedance/seedance-2.5/reference-to-video"), "bytedance/seedance-2.5/text-to-video");
  const a = joinTakesArgs("p.mp4", "m.mp4", "o.mp4", { w: 720, h: 1280 }, false);
  assert.ok(a.includes("[v0][v1]concat=n=2:v=1:a=0[v]") || a.join(" ").includes("[v0][v1]concat=n=2:v=1:a=0[v]"));
  assert.ok(!a.includes("[a]"), "a music-only story has no sound of its own to join");
  assert.ok(joinTakesArgs("p", "m", "o", { w: 720, h: 1280 }, true).join(" ").includes("[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]"));
});

test("the quote of a two-take story: the main take sent for its own seconds, the problem take kept beside it", async () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const row = { id, kind: "image", status: "ready", probe: { product: facts, shop_kit: { refs: [] } } };
  const sb: any = { from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }) }) }) };
  const v = cleanStory(raw, 15);
  const q = await shopQuoteRequest(sb, "u", { shop: { format: "story", product: id, quality: "standard", seconds: 15, variant: v } }, { env: {} });
  assert.equal(q.req.params.duration, 15, "priced on the whole length");
  const shop: any = q.keep.shop;
  assert.equal(shop.params.duration, 10); assert.equal(shop.split_at, 5);
  assert.equal(shop.problem.params.duration, 5); assert.equal(shop.problem.endpoint, "bytedance/seedance-2.0/text-to-video");
  assert.equal(shop.variant.story.shots[2].from, 5, "the plan's times stay the full story's, for the captions");
  const one = await shopQuoteRequest(sb, "u", { shop: { format: "story", product: id, quality: "standard", seconds: 15, variant: v } }, { env: { STUDIO_PRODUCT_ADS_SPLIT: "false" } });
  assert.equal((one.keep.shop as any).problem, undefined); assert.equal((one.keep.shop as any).params.duration, 15);
});

test("the room picture: the place and the pet, no product; the last reference of a take, its line under the prompt", async () => {
  const v = cleanStory({ ...raw, animal: "Brown tabby cat with dark stripes." }, 15);
  const room = storyRoom(v, "bytedance/seedance-2.0/reference-to-video");
  assert.match(room.prompt, /an upstairs hallway in a family home/); assert.match(room.prompt, /Brown tabby cat with dark stripes sits on the floor/);
  assert.doesNotMatch(room.prompt, /AMIR|night light/); assert.match(room.prompt, /No people\. No products/);
  assert.match(room.line, /LAST reference image is the place and the animal/);
  assert.doesNotMatch(storyRoom(cleanStory(raw, 15), "x").line, /animal/);
  const sp = splitStory(v, facts, 15, { cast: null, refs: 2, endpoint: "bytedance/seedance-2.0/reference-to-video", resolution: "720p", env: {} })!;
  assert.ok(sp.main.prompt.length + sp.room.line.length + 2 <= MAX_PROMPT); assert.ok(sp.problem.params.prompt.length + sp.room.line.length + 2 <= MAX_PROMPT);
  const body = withRoom({ prompt: "p", image_urls: ["a", "b"] }, "https://room", room.line);
  assert.deepEqual(body.image_urls, ["a", "b", "https://room"]); assert.ok(body.prompt.endsWith(room.line));
  assert.equal(withRoom({ prompt: "p", image_urls: Array.from({ length: 9 }, (_, i) => `i${i}`) }, "r", "l").image_urls.length, 9, "never more than nine references");
  assert.deepEqual(withRoom({ prompt: "p" }, "r", "l").image_urls, ["r"]);
  // made once: a kept key is signed again; no picture key = left out, remembered, never a failure
  const sb: any = { storage: { from: () => ({ createSignedUrl: async (k: string) => ({ data: { signedUrl: `https://signed/${k}` }, error: null }) }) } };
  const seen: any[] = [];
  assert.equal(await makeStoryRoom(sb, { env: {} }, { id: "j", options: { shop: { room } }, progress: { room_key: "u/j/t/room.jpg" } }, async () => undefined), "https://signed/u/j/t/room.jpg");
  assert.equal(await makeStoryRoom(sb, { env: {} }, { id: "j", options: { shop: { room } }, progress: {} }, async (p) => { seen.push(p); }), null);
  assert.deepEqual(seen, [{ room: "none" }]);
  assert.equal(await makeStoryRoom(sb, { env: { FAL_KEY: "k" } }, { id: "j", options: { shop: { room } }, progress: { room: "none" } }, async () => { throw new Error("not asked again"); }), null);
});

test("live job d0178137: a cut back to an earlier planned shot keeps the caption already reached", () => {
  const cap = (n: number) => `Caption ${n}`;
  const v = cleanStory({ ...raw, cta: "play", shots: [[0, 3, "problem", "homecam"], [3, 5, "problem", "phone"], [5, 8, "fix", "pov"], [8, 11, "payoff", "phone"], [11, 13, "payoff", "pov"], [13, 15, "payoff", "homecam"]]
    .map(([from, to, role, device], i) => ({ from, to, role, device, shot: `shot ${i + 1}`, caption: cap(i + 1) })) }, 15);
  // the labels of the live job: 9.88-11.08 s labelled as planned shot 3 again
  const shots: RealShot[] = ([[0, 1], [1.88, 2], [5.04, 3], [6.29, 3], [7.17, 4], [7.96, 4], [9.88, 3], [11.08, 5], [12.46, 6]] as const)
    .map(([from, plan], i, a) => ({ from, to: a[i + 1]?.[0] ?? 15.08, plan, product: "right" as const }));
  const caps = storyOverlayAss(v.story, shots, 15.08, { label: false, now: new Date() }).split("\n").filter((l) => l.includes(",Cap,")).map((l) => [l.split(",")[1], l.split(",,").pop()!.replace(/\{[^}]*\}/g, "")]);
  const order = caps.map((c) => c[1]).filter((t, i, a) => t !== a[i - 1]);
  assert.deepEqual(order.slice(0, 5), ["Caption 1", "Caption 2", "Caption 3", "Caption 4", "Caption 5"]);
  assert.ok(order[order.length - 1].startsWith('Comment "PLAY" for the link'));
  assert.ok(!caps.some((c, i) => c[1] === "Caption 3" && caps.slice(0, i).some((p) => p[1] === "Caption 4")), "never back to the solution line");
  assert.ok(caps.some((c) => c[1] === "Caption 4" && c[0] === "0:00:07.17"), "the reached caption runs on through the cut back");
});

test("Product Ads' page: templates with a film are offered; the planner gets the template; prices follow the story's", async () => {
  const { productAdsConfig } = await import("../src/studio-product-ads-page.js");
  assert.ok(STORY_TEMPLATES.length >= 8); assert.equal(new Set(STORY_TEMPLATES.map((t) => t.id)).size, STORY_TEMPLATES.length);
  for (const t of STORY_TEMPLATES) { assert.match(t.direction, /^Template: /); assert.ok(t.line.length <= 70, t.id); assert.ok(t.best_for.length >= 2); }
  const user = templatesOffered(false), admin = templatesOffered(true);
  assert.ok(user.every((t) => t.film && !t.held) && user.length >= 7); assert.equal(admin.length, STORY_TEMPLATES.length);
  assert.ok(!("direction" in user[0]), "the planner's direction stays on the server");
  assert.equal(templateById("nope"), null);
  const cfg = productAdsConfig(PLANS, {}, false);
  assert.equal(cfg.qualities[0].credits[15], TOTAL_MUSIC); assert.equal(cfg.qualities[0].credits_real[15], TOTAL_REAL); assert.equal(cfg.admin_only, true);
  let seen: any = null;
  const out = await planStories({ env: {}, claude: async (body: any) => { seen = body; return { variants: [raw] }; } }, { facts, seconds: 15, count: 1, notes: null, template: templateById("gift"), firstPerson: true, photo: null }, "u");
  const text = seen.messages[0].content.map((c: any) => c.text ?? "").join("\n");
  assert.match(text, /Template: The gift/); assert.match(text, /first-person story/); assert.equal(out.variants[0].story.voice, "first_person");
});

test("Product Ads: no template needed; an ad to copy and the seller's own pictures reach the planner, the takes and the prompts", async () => {
  // the planner: the reference ad's frames and words, the pictures, and no template line when none is chosen
  let seen: any = null;
  await planStories({ env: {}, claude: async (body: any) => { seen = body; return { variants: [raw] }; } }, { facts, seconds: 15, count: 1, notes: null, template: null,
    reference: { frames: [Buffer.from("f1"), Buffer.from("f2")], words: "my cat would not stop", seconds: 14 }, pictures: [{ bytes: Buffer.from("pet"), mediaType: "image/jpeg" }], photo: { bytes: Buffer.from("p"), mediaType: "image/jpeg" } }, "u");
  const parts = seen.messages[0].content, text = parts.map((c: any) => c.text ?? "").join("\n");
  assert.equal(parts.filter((c: any) => c.type === "image").length, 4, "the product, one picture, two frames");
  assert.match(text, /An ad the seller wants copied \(14 s; 2 frames/); assert.match(text, /Never copy its product, brand, people or exact words/);
  assert.match(text, /The seller's own pictures are attached/); assert.doesNotMatch(text, /Template:/);
  // the takes: the pictures go into the problem take (which then follows them) and after the product photos in the main take
  const v = cleanStory({ ...raw, animal: "a tabby" }, 15);
  const sp = splitStory(v, facts, 15, { cast: null, refs: 2, pictures: ["pic1", "pic2"], endpoint: "bytedance/seedance-2.0/reference-to-video", resolution: "720p", env: {} })!;
  assert.equal(sp.problem.endpoint, "bytedance/seedance-2.0/reference-to-video"); assert.deepEqual(sp.problem.inputs, { image_urls: ["pic1", "pic2"] });
  assert.match(sp.problem.params.prompt, /2 reference images are the seller's own pet, home or people/); assert.doesNotMatch(sp.problem.params.prompt, /AMIR/);
  assert.match(sp.main.prompt, /2 reference images after the product photos are the seller's own/);
  assert.doesNotMatch(sp.room.prompt, /tabby/, "their own pet is pictured: the room picture draws none");
  assert.ok(sp.main.prompt.length + sp.room.line.length + 2 <= MAX_PROMPT);
  // the run keeps at most three of them, ids only
  const run = cleanRun({ format: "story", product: "11111111-1111-4111-8111-111111111111", seconds: 15, variant: raw, pictures: ["22222222-2222-4222-8222-222222222222", "nope", "33333333-3333-4333-8333-333333333333", "44444444-4444-4444-8444-444444444444", "55555555-5555-4555-8555-555555555555"] });
  assert.equal(run.pictures!.length, 3);
});
