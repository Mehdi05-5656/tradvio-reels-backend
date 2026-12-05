import test from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { editScene, quoteDramaJoin, quoteDramaScene, runDramaJoinJob, runDramaSceneJob, SCENE_JOB_ENDPOINT, JOIN_JOB_ENDPOINT } from "../src/studio-drama-studio.js";
import { quoteDrama, runDramaJob, DRAMA_ENDPOINT } from "../src/studio-drama-run.js";
import type { Episode } from "../src/studio-drama.js";

const PLANS = [{ id: "creator", credits: 1000, monthly_usd: 19, annual_usd_per_month: 17 }] as any;
const ENV = { STUDIO_DRAMA_ENABLED: "true" };
const DRAMA = { cast: [{ name: "Maya", describe: "curly hair", asset_id: null }, { name: "Leo", describe: "buzz cut", asset_id: null }], story: "Maya finds a second phone.", vibe: "thriller", vibe_text: null, length: 30 };
const EP: Episode = { title: "The Second Phone", logline: "", hook: "", cliffhanger: "She's outside.", scenes: [1, 2, 3].map((n) => ({ n, title: `S${n}`, place: "a hallway", cast: ["Maya", "Leo"], shots: ["wide", "close"], lines: [{ who: "Maya", text: "Hi." }], sound: "" })) };
const EPISODE_JOB = { id: "ep1", user_id: "u1", status: "done", options: { endpoint: DRAMA_ENDPOINT, drama: DRAMA }, progress: { episode: EP, cast_keys: { Maya: "u1/ep1/t/cast-1.jpg", Leo: "u1/ep1/t/cast-2.jpg" } },
  outputs: [{ key: "u1/ep1/t/1.mp4" }, { key: "u1/ep1/t/scene-1.mp4", scene: 1 }, { key: "u1/ep1/t/scene-2.mp4", scene: 2 }, { key: "u1/ep1/t/scene-3.mp4", scene: 3 }] };
const TAKE = { id: "take2", user_id: "u1", status: "done", options: { drama_scene: { episode_job: "ep1", n: 2 } }, outputs: [{ key: "u1/take2/t/1.mp4" }] };

function fakeSb(jobs: any[] = [EPISODE_JOB, TAKE]) {
  const store = new Map<string, Buffer>([["u1/ep1/t/scene-1.mp4", Buffer.from("a")], ["u1/ep1/t/scene-2.mp4", Buffer.from("b")], ["u1/ep1/t/scene-3.mp4", Buffer.from("c")], ["u1/take2/t/1.mp4", Buffer.from("B2")]]);
  const completes: any[] = [], downloads: string[] = [];
  const sb: any = {
    from: (t: string) => { const q: any = { f: {} as any, select() { return q; }, eq(k: string, v: any) { q.f[k] = v; return q; }, in() { return q; },
      maybeSingle: async () => ({ data: t === "studio_jobs" ? jobs.find((j) => j.id === q.f.id && (!q.f.user_id || j.user_id === q.f.user_id)) ?? null : null, error: null }) }; return q; },
    storage: { from: () => ({
      upload: async (k: string, b: Buffer) => { store.set(k, b); return { error: null }; },
      download: async (k: string) => { downloads.push(k); return { data: store.has(k) ? new Blob([store.get(k)!]) : null, error: store.has(k) ? null : { message: "missing" } }; },
      createSignedUrl: async (k: string) => ({ data: { signedUrl: `https://signed/${k}` }, error: null }),
    }) },
    rpc: async (name: string, args: any) => { if (name === "studio_complete") completes.push(args); return { data: true, error: null }; },
  };
  return { sb, store, completes, downloads };
}
const hooks = (refuseFirst = 0) => { const posts: any[] = []; let progress: any = {}; const fails: any[] = [];
  return { posts, fails, get progress() { return progress; }, h: {
    renew: async (p: any) => { progress = { ...progress, ...p }; }, fail: async (c: string) => { fails.push(c); return "failed"; },
    hf: async (path: string, init: any = {}) => {
      if (init.method === "POST") { posts.push({ path, body: JSON.parse(init.body), idem: init.idempotency }); return { status: 200, body: { request_id: `q${posts.length - 1}` } }; }
      const k = Number(path.match(/q(\d+)/)![1]);
      return { status: 200, body: k < refuseFirst ? { status: "nsfw" } : { status: "completed", video: { url: "https://cdn/x.mp4" } } };
    } } }; };
const deps = { env: ENV, fetch: (async () => new Response(new Uint8Array([1]), { status: 200 })) as any, sleep: async () => undefined,
  run: async (a: string[]) => { await writeFile(a[a.length - 1], Buffer.from("v")); }, probe: async () => ({ seconds: 10, audio: true }) };

test("edit a scene: shots, lines only from its cast and fitting 10 s, place, a note to the camera", () => {
  const s = editScene(EP.scenes[0], { shots: ["a", "b", "c", "d", "e"], lines: [{ who: "leo", text: "Give  it back." }, { who: "Stranger", text: "no" }], place: "a rooftop at night", note: "slow push-in" }, ["Maya", "Leo"]);
  assert.equal(s.shots.length, 4); assert.match(s.shots[3], /slow push-in/); assert.deepEqual(s.lines, [{ who: "Leo", text: "Give it back." }]); assert.equal(s.place, "a rooftop at night");
  assert.throws(() => editScene(EP.scenes[0], { lines: [{ who: "Maya", text: "word ".repeat(31) }] }, ["Maya"]), (e: any) => e.code === "drama_scene_wordy");
  assert.deepEqual(editScene(EP.scenes[0], {}, ["Maya", "Leo"]), EP.scenes[0]);
});

test("quotes: a scene re-make is one 10 s scene's price; a re-cut is free; only the person's own finished episode", async () => {
  const { sb } = fakeSb();
  const q = await quoteDramaScene(sb, "u1", { episode_job: "ep1", n: 2, scene: { place: "a rooftop" } }, PLANS, { admin: true, env: ENV });
  assert.equal(q.options.endpoint, SCENE_JOB_ENDPOINT); assert.equal(q.options.drama_scene.scene.place, "a rooftop"); assert.ok(q.credits > 150 && q.credits < 300, String(q.credits));
  const j = await quoteDramaJoin(sb, "u1", { episode_job: "ep1", picks: { 2: "take2", 9: "x" }, order: [3, 1, 2] }, { admin: true, env: ENV });
  assert.equal(j.credits, 0); assert.equal(j.options.endpoint, JOIN_JOB_ENDPOINT); assert.deepEqual(j.options.drama_join.picks, { 2: "take2" }); assert.deepEqual(j.options.drama_join.order, [3, 1, 2]);
  await assert.rejects(quoteDramaScene(sb, "u2", { episode_job: "ep1", n: 1 }, PLANS, { admin: true, env: ENV }), (e: any) => e.code === "drama_episode_unknown");
  await assert.rejects(quoteDramaScene(sb, "u1", { episode_job: "ep1", n: 7 }, PLANS, { admin: true, env: ENV }), (e: any) => e.code === "drama_scene_unknown");
  await assert.rejects(quoteDramaJoin(sb, "u1", { episode_job: "ep1", order: [1, 1] }, { admin: true, env: ENV }), (e: any) => e.code === "drama_join_order");
});

test("re-make a scene: the episode's own cast pictures, retaken when refused, one take stored and charged", async () => {
  const { sb, completes } = fakeSb();
  const H = hooks(1);
  const job = { id: "sj1", user_id: "u1", lease_token: "t9", credits_reserved: 216, options: { drama_scene: { episode_job: "ep1", n: 2, scene: { ...EP.scenes[1], place: "a rooftop" } } }, progress: {} };
  assert.equal(await runDramaSceneJob(sb, deps, job, H.h), "done");
  assert.equal(H.posts.length, 2); assert.equal(H.posts[1].idem, "sj1-r1"); assert.match(H.posts[1].body.prompt, /Original characters/);
  assert.deepEqual(H.posts[0].body.image_urls, ["https://signed/u1/ep1/t/cast-1.jpg", "https://signed/u1/ep1/t/cast-2.jpg"]);
  assert.match(H.posts[0].body.prompt, /a rooftop/);
  assert.equal(completes[0].p_credits_charged, 216); assert.equal(completes[0].p_outputs[0].scene, 2);
});

test("re-cut: the picked take for scene 2, the episode's own for the rest, in the new order, free", async () => {
  const { sb, completes, downloads } = fakeSb();
  const job = { id: "jj1", user_id: "u1", lease_token: "t1", credits_reserved: 0, options: { drama_join: { episode_job: "ep1", picks: { 2: "take2" }, order: [3, 1, 2] } }, progress: {} };
  assert.equal(await runDramaJoinJob(sb, deps, job, hooks().h), "done");
  assert.deepEqual(downloads, ["u1/ep1/t/scene-3.mp4", "u1/ep1/t/scene-1.mp4", "u1/take2/t/1.mp4"]);
  assert.equal(completes[0].p_credits_charged, 0);
  const bad = { ...job, id: "jj2", options: { drama_join: { episode_job: "ep1", picks: { 1: "take2" }, order: [1] } } };
  const H = hooks();
  assert.equal(await runDramaJoinJob(sb, deps, bad, H.h), "failed"); assert.equal(H.fails[0], "drama_take_unknown");
});

test("Part 2: the same cast (pictures reused, none drawn), the story so far given to the director", async () => {
  const { sb, completes } = fakeSb();
  const q = await quoteDrama(sb, "u1", { previous_job: "ep1", length: 30 }, PLANS, { admin: true, env: ENV });
  assert.equal(q.options.drama_previous, "ep1"); assert.match(q.options.look_title, /next part/); assert.deepEqual(q.options.drama.cast.map((c: any) => c.name), ["Maya", "Leo"]);
  const fresh = await quoteDrama(sb, "u1", DRAMA, PLANS, { admin: true, env: ENV });
  assert.ok(q.credits < fresh.credits, "no cast pictures to draw");
  let gotPrev: any = null;
  const job = { id: "ep2", user_id: "u1", lease_token: "t2", credits_reserved: q.credits, options: q.options, progress: {} };
  const H = hooks();
  const r = await runDramaJob(sb, { ...deps, direct: async (_d: any, _i: any, prev: any) => { gotPrev = prev; return EP; } } as any, job, H.h);
  assert.equal(r, "done"); assert.equal(gotPrev?.cliffhanger, "She's outside.");
  assert.deepEqual(H.posts[0].body.image_urls, ["https://signed/u1/ep1/t/cast-1.jpg", "https://signed/u1/ep1/t/cast-2.jpg"]);
  assert.equal(completes.length, 1);
});
