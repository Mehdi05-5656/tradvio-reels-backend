import test from "node:test";
import assert from "node:assert/strict";
import { PAINT_ENDPOINT, forgetSets, paintPrompt, quoteAnimePaint, quoteAnimeSet, runAnimePaintJob, setOk, writeSet } from "../src/studio-anime-art.js";

const PLANS = [{ id: "starter", credits: 1000, monthly_usd: 29, annual_usd_per_month: 24 }, { id: "studio", credits: 10000, monthly_usd: 199, annual_usd_per_month: 166 }] as any;
const ENV = { STUDIO_ANIME_ENABLED: "true", HIGGSFIELD_API_KEY: "h", ANTHROPIC_API_KEY: "a", FAL_KEY: "f" };
const SHOW = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", RENDER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SET = { ground: { size: [40, 60] }, light: "dusk", people: [{ id: "sora", name: "Sora Ito", color: "#f08a24", at: [-2, -7] }],
  parts: [{ kind: "block", label: "shop", at: [-5, 0, -8], size: [4, 4, 5] }, { kind: "sign", label: "sign", at: [-3.7, 3, -8], size: [0.2, 0.9, 3], color: "#2f8f8a" }, { kind: "lantern", label: "lantern", at: [-3.5, 2, -10], size: [0.5, 0.6, 0.5], glow: true }, { kind: "car", label: "taxi", at: [2, 0, -5], size: [2, 1.5, 4.2] }],
  cameras: [{ id: "wide", name: "Down the street", pos: [0.8, 2, 0.5], look: [-1, 1.6, -12], fov: 50 }, { id: "mid", name: "Shop", pos: [1.6, 1.6, -4.6], look: [-3.4, 1.5, -8.6], fov: 45 }, { id: "reverse", name: "Across", pos: [-3, 1.6, -6.4], look: [3.4, 1.2, -9.8], fov: 48 }] };
const PLACE = { id: "p1", name: "Mika's ramen street", describe: "Narrow wet street at dusk, red lanterns, a yellow taxi.", layout: "A 6 m street, shops both sides." };
const CAST = [{ id: "m1", name: "Sora Ito", describe: "white hair with a black streak, red scarf, yellow jacket", asset_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", drawn: true, added_at: "" }];
const showRow = (places: any[] = [PLACE]) => ({ id: SHOW, user_id: "u1", name: "Lantern Courier", look: "anime", studio: "anime", cast: CAST,
  bible: { logline: "x", world: "y", rules: [], tone: "", relationships: "", places: [], running_gags: [], banned: [], characters: [], anime: { genre: "shonen_action", idea: "i", arc: [], places, proposed: [] } } });
function db(tables: Record<string, any>) {
  const updates: any[] = [];
  const sb: any = { from: (t: string) => { const q: any = { _f: {} as any, select: () => q, eq: (k: string, v: any) => { q._f[k] = v; return q; }, in: () => q, order: () => q, limit: () => q,
    update: (v: any) => { updates.push([t, v]); return { eq: () => ({ eq: async () => ({ error: null }) }) }; },
    maybeSingle: async () => ({ data: typeof tables[t] === "function" ? tables[t](q._f) : tables[t], error: null }), then: (r: any) => r({ data: tables[t], error: null }) }; return q; },
    storage: { from: () => ({ createSignedUrl: async (k: string) => ({ data: { signedUrl: `https://signed/${k}` } }), upload: async () => ({ error: null }) }) }, rpc: async (n: string, a: any) => { updates.push([n, a]); return { data: true, error: null }; } };
  return { sb, updates };
}

test("set: the director's layout is kept on the place; an unreadable one is refused with words", async () => {
  forgetSets();
  const asked: any[] = [];
  const fetch = async (_u: string, init: any) => { asked.push(JSON.parse(init.body)); return new Response(JSON.stringify({ model: "m", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(SET) }], usage: {} }), { status: 200 }); };
  const { sb, updates } = db({});
  const out = await writeSet(sb, { env: ENV, fetch: fetch as any }, "u1", showRow() as any, "p1");
  const place = (out.bible as any).anime.places[0];
  assert.equal(place.set.cameras.length, 3);
  assert.equal(updates[0][0], "studio_shows");
  assert.match(asked[0].messages[0].content, /Mika's ramen street/);
  assert.match(asked[0].system, /greybox set/);
  assert.equal(setOk({ ...SET, parts: SET.parts.slice(0, 2) }), "too few parts");
  assert.equal(setOk({ ...SET, cameras: [SET.cameras[0], { ...SET.cameras[1], look: SET.cameras[1].pos }] }), "a camera is not readable");
  await assert.rejects(writeSet(sb, { env: ENV, fetch: fetch as any }, "u1", showRow() as any, "nope"), /not in this show/);
});

test("set render: priced from views and guide seconds, on the Kage Motion worker; an unbuilt place is refused", async () => {
  const { sb } = db({ studio_shows: showRow([{ ...PLACE, set: SET }]) });
  const q = await quoteAnimeSet(sb, "u1", { show_id: SHOW, place_id: "p1", guide: [{ camera: "wide", seconds: 4 }, { camera: "mid", seconds: 6 }] }, PLANS, { admin: true, env: ENV });
  assert.equal(q.tool, "kage_motion");
  assert.deepEqual(q.options.anime_set.views, ["wide", "mid", "reverse"]);
  assert.equal(q.options.usd, 0.03 + 0.04);
  assert.match(q.summary, /3 views \+ a 10 s motion guide/);
  assert.ok(q.credits >= 1);
  await assert.rejects(quoteAnimeSet(db({ studio_shows: showRow() }).sb, "u1", { show_id: SHOW, place_id: "p1" }, PLANS, { admin: true, env: ENV }), /Build this place first/);
  await assert.rejects(quoteAnimeSet(sb, "u1", { show_id: SHOW, place_id: "p1" }, PLANS, { admin: false, env: ENV }), /not open yet/);
});

test("paint prompts: each view from its own render in words; stand-ins become the cast; a page is black and white", () => {
  const v = paintPrompt("view", { genre: "Shonen action", look: PLACE.describe, shape: "16:9" });
  assert.match(v, /Keep the camera, the perspective/);
  assert.match(v, /Nobody in the picture/);
  const k = paintPrompt("keyframe", { genre: "Isekai", shape: "16:9", cast: [{ name: "Sora Ito", describe: "red scarf", color: "#f08a24" }] });
  assert.match(k, /the #f08a24 figure is Sora Ito \(red scarf\)/);
  const p = paintPrompt("page", { genre: "Shonen action", shape: "16:9", panels: ["Sora leaps", "The chain becomes a blade"], cast: [] });
  assert.match(p, /black-and-white manga page with 2 panels/);
  assert.match(p, /Panel 2: The chain becomes a blade/);
  assert.match(p, /no speech bubbles/);
});

test("paint quote: needs a finished render of this show; keyframes use Seedream, views and pages GPT Image 2.6", async () => {
  const job = { id: RENDER, user_id: "u1", status: "done", options: { anime_set: { show_id: SHOW, place_id: "p1", set: SET } }, outputs: [{ index: 2, kind: "image", key: "u1/r/t/view-2.png", view: "mid" }] };
  const { sb } = db({ studio_shows: showRow([{ ...PLACE, set: SET }]), studio_jobs: job });
  const k = await quoteAnimePaint(sb, "u1", { show_id: SHOW, kind: "keyframe", render: { job_id: RENDER, index: 2 }, cast: ["m1"] }, PLANS, { admin: true, env: ENV });
  assert.equal(k.options.endpoint, PAINT_ENDPOINT.keyframe);
  assert.equal(k.options.endpoint, "bytedance/seedream/v5.5/edit");
  assert.match(k.options.anime_paint.prompt, /#f08a24 figure is Sora Ito/);
  assert.match(k.options.anime_paint.prompt, /Narrow wet street at dusk/);
  const v = await quoteAnimePaint(sb, "u1", { show_id: SHOW, kind: "view", render: { job_id: RENDER, index: 2 } }, PLANS, { admin: true, env: ENV });
  assert.equal(v.options.endpoint, "openai/gpt-image-2.6/sunburst/edit");
  await assert.rejects(quoteAnimePaint(sb, "u1", { show_id: SHOW, kind: "keyframe", render: { job_id: RENDER, index: 2 } }, PLANS, { admin: true, env: ENV }), /Pick who is in this keyframe/);
  await assert.rejects(quoteAnimePaint(sb, "u1", { show_id: SHOW, kind: "view", render: { job_id: RENDER, index: 9 } }, PLANS, { admin: true, env: ENV }), /Render this view/);
  await assert.rejects(quoteAnimePaint(sb, "u1", { show_id: SHOW, kind: "page", panels: ["Goku powers up"] }, PLANS, { admin: true, env: ENV }), /belongs to someone else/);
  const page = await quoteAnimePaint(sb, "u1", { show_id: SHOW, kind: "page", panels: ["Sora leaps", "The clash"], cast: ["m1"] }, PLANS, { admin: true, env: ENV });
  assert.equal(page.options.anime_paint.render, null);
  assert.match(page.summary, /2 panels/);
});

test("paint job: render first then sheets, one request kept across a restart, the picture kept, cost booked", async () => {
  const calls: any[] = [];
  const fx = async (url: string, init?: any) => {
    calls.push([url, init?.body ? JSON.parse(init.body) : null]);
    if (url.startsWith("https://queue.fal.run") && init?.method === "POST") return new Response(JSON.stringify({ request_id: "r1", status_url: "https://queue.fal.run/s", response_url: "https://queue.fal.run/r" }), { status: 200 });
    if (url === "https://queue.fal.run/s") return new Response(JSON.stringify({ status: "COMPLETED" }), { status: 200 });
    if (url === "https://queue.fal.run/r") return new Response(JSON.stringify({ images: [{ url: "https://img/1.jpg" }] }), { status: 200 });
    return new Response(Buffer.from("jpg"), { status: 200 });
  };
  const { sb, updates } = db({ studio_assets: [{ id: CAST[0].asset_id, object_key: "u1/sheet.jpg", status: "ready" }] });
  const job = { id: "j1", user_id: "u1", lease_token: "t", credits_reserved: 5, progress: {}, options: { look_title: "Keyframe · Lantern Courier", anime_paint: { show_id: SHOW, kind: "keyframe", shape: "16:9", prompt: "Paint this", render: { job_id: RENDER, index: 2, key: "u1/r/t/view-2.png" }, place_id: "p1", cast: [{ id: "m1", name: "Sora Ito", asset_id: CAST[0].asset_id }] } } };
  const renews: any[] = [];
  const out = await runAnimePaintJob(sb, { env: ENV, fetch: fx as any, sleep: async () => undefined }, job, { renew: async (p) => { renews.push(p); }, fail: async (c) => `failed:${c}` });
  assert.equal(out, "done");
  const submit = calls.find((c) => c[0].includes("bytedance/seedream/v5.5/edit"))![1];
  assert.deepEqual(submit.image_urls, ["https://signed/u1/r/t/view-2.png", "https://signed/u1/sheet.jpg"], "the render first, then the sheet; never another painting");
  assert.deepEqual(submit.image_size, { width: 1920, height: 1080 }, "2.07 MP: the $0.03 tier (2560x1440 would be billed $0.0525)");
  assert.ok(renews.some((p) => p.request?.request_id === "r1"), "the request is kept for a restart");
  const done = updates.find((u) => u[0] === "studio_complete")![1];
  assert.equal(done.p_outputs[0].paint, "keyframe");
  assert.equal(done.p_credits_charged, 5);
  const again = await runAnimePaintJob(sb, { env: ENV, fetch: fx as any, sleep: async () => undefined }, { ...job, progress: { request: { request_id: "r1", status_url: "https://queue.fal.run/s", response_url: "https://queue.fal.run/r" } } }, { renew: async () => undefined, fail: async (c) => `failed:${c}` });
  assert.equal(again, "done");
  assert.equal(calls.filter((c) => c[0].includes("bytedance/seedream/v5.5/edit") && c[1]).length, 1, "a restart does not submit again");
});
