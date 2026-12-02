import test from "node:test";
import assert from "node:assert/strict";
import { cleanResearch, factsWithResearch, linkWords, researchBrief, researchProduct } from "../src/studio-product-research.js";
import { byViews, relevantWinners } from "../src/studio-tiktok-shop.js";

const tub = { name: "BASED white round tub", category: "other", colour: "white", label_text: "BASED", line: "A white round tub; the contents are not stated.", use: null } as any;

test("the shop link's own words are read (the owner's hair clay link said what it was)", () => {
  assert.equal(linkWords("https://shop.tiktok.com/us/pdp/hair-clay-by-based-bodyworks-high-hold-low-shine-matte-finish-2-5oz/1730341031414305078?x=1"), "hair clay by based bodyworks high hold low shine matte finish 2 5oz");
  assert.equal(linkWords("https://www.tiktok.com/shop/pdp/1729965353009058102"), null);
  assert.equal(linkWords("not a url"), null);
});

test("research: the link words, label and photo reading go to Claude with a web search; the answer is cleaned", async () => {
  let sent: any = null;
  const r = await researchProduct({ env: {}, claude: async (b) => { sent = b; return { name: "Based Bodyworks Hair Clay", brand: "Based Bodyworks", category: "beauty", what: "A matte hair clay.", use: "worked through dry hair at a mirror", steps: ["Scoop a fingertip.", "Rub between palms.", "Work through hair."], buyer: "men", points: ["High hold", "Matte"], search: ["Based Hair Clay", "matte hair clay"], not: ["bathtub", "paint"], confidence: "high" }; } },
    { url: "https://shop.tiktok.com/us/pdp/hair-clay-by-based-bodyworks/1730341031414305078", facts: tub }, "u");
  const text = JSON.stringify(sent.messages[0].content);
  assert.match(text, /hair clay by based bodyworks/); assert.match(text, /Words on the label: BASED/);
  assert.equal(sent.tools[0].type, "web_search_20260209");
  assert.deepEqual(r.search, ["based hair clay", "matte hair clay"]);
  const f = factsWithResearch(tub, r);
  assert.equal(f.name, "Based Bodyworks Hair Clay"); assert.equal(f.category, "beauty"); assert.equal(f.use, "worked through dry hair at a mirror");
  assert.match(researchBrief(r)!, /step by step: Scoop a fingertip/);
  // unsure research leaves the photo reading alone; junk is dropped
  assert.equal(factsWithResearch(tub, { ...r, confidence: "low" }).name, "BASED white round tub");
  const junk = cleanResearch({ category: "spaceship", steps: "no" }, tub);
  assert.equal(junk.category, "other"); assert.deepEqual(junk.steps, []); assert.equal(junk.confidence, "low");
});

test("winners: off-topic videos out (research words, then Claude on captions), the listing's own kept, most viewed first", async () => {
  const r = cleanResearch({ name: "Hair Clay", what: "A hair clay.", not: ["bathtub", "paint"], confidence: "high" }, tub);
  const v = (id: string, title: string, views: number, from: any = "search") => ({ id, url: `https://www.tiktok.com/@a/video/${id}`, author: "a", title, views, likes: null, posted_at: null, seconds: 10, cover: null, from });
  const list = [v("1", "my bathtub makeover", 900), v("2", "best matte hair clay for men", 500), v("3", "cozy room tour vlog", 800), v("4", "", 100, "listing"), v("5", "paint magic", 50)];
  let asked = "";
  const out = await relevantWinners({ env: {}, claude: async (b) => { asked = b.messages[0].content[0].text; return { keep: ["2"] }; } }, list as any, r, "u");
  assert.deepEqual(out.map((x) => x.id), ["2", "4"]);
  assert.doesNotMatch(asked, /bathtub|paint magic/, "word-filtered videos never reach Claude");
  const failed = await relevantWinners({ env: {}, claude: async () => { throw new Error("down"); } }, list as any, r, "u");
  assert.deepEqual(failed.map((x) => x.id), ["2", "3", "4"]);
  assert.deepEqual(byViews(list as any).map((x) => x.id), ["1", "3", "2", "4", "5"]);
});
