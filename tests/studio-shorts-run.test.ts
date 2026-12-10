import test from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { MAX_REFUSALS, NOT_RIGHT, SHORTS_ENDPOINT, configFor, heldFormats, quoteShorts, runShortsJob, shortsEnabled, shortsOpen } from "../src/studio-shorts-run.js";
import { forgetScreens, type ShortsPlan } from "../src/studio-shorts.js";

// Starter $29 for 1,000 credits; Studio yearly sets the floor a credit earns
const PLANS = [{ id: "starter", credits: 1000, monthly_usd: 29, annual_usd_per_month: 24 }, { id: "studio", credits: 10000, monthly_usd: 199, annual_usd_per_month: 166 }] as any;
const ENV = { STUDIO_SHORTS_ENABLED: "true", HIGGSFIELD_API_KEY: "h", ANTHROPIC_API_KEY: "a", FAL_KEY: "f" };
const STORY = { format: "animated_story", idea: "A fox cub builds a snowman when a giant snowball rolls down the hill", seconds: 15 };
const ROBOT = { describe: "a small round teal robot with one orange antenna" };
const PLAN: ShortsPlan = { title: "Snow day", caption: "A snowball with a surprise.", shots: ["Wide shot: a giant snowball rolls toward the fox cub in the red scarf.", "Close-up: the fox cub in the red scarf turns.", "Low angle: a penguin in a green hat points at a sled.", "Wide shot: the snowball bursts into a snowman."], sound: "playful music", lyrics: "", night: false, place: "" };

function fakeSb(o: { jobs?: any[] } = {}) {
  const store = new Map<string, Buffer>(), completes: any[] = [];
  const sb: any = {
    from: (_t: string) => { const q: any = { _f: {} as any, select() { return q; }, eq(k: string, v: any) { q._f[k] = v; return q; },
      maybeSingle: async () => ({ data: (o.jobs ?? []).find((j) => j.id === q._f.id && (!q._f.user_id || j.user_id === q._f.user_id)) ?? null, error: null }) }; return q; },
    storage: { from: (_b: string) => ({
      upload: async (k: string, b: Buffer) => { store.set(k, b); return { error: null }; },
      download: async (k: string) => ({ data: store.has(k) ? new Blob([store.get(k)!]) : null, error: store.has(k) ? null : { message: "missing" } }),
      createSignedUrl: async (k: string) => ({ data: { signedUrl: `https://signed/${k}` }, error: null }),
    }) },
    rpc: async (name: string, args: any) => { if (name === "studio_complete") completes.push(args); return { data: true, error: null }; },
  };
  return { sb, store, completes };
}
/** The model screen says yes; counts how often it was asked. */
const screenOk = () => { let n = 0; const f: any = async (_u: string, init: any) => { n++; const b = JSON.parse(init.body);
  return new Response(JSON.stringify({ model: b.model, usage: { input_tokens: 200, output_tokens: 10 }, content: [{ type: "text", text: JSON.stringify({ ok: true, reason: "" }) }] }), { status: 200 }); }; return { fetch: f, get asked() { return n; } }; };
/** The picture host (character pictures and the fast engine) and every download. */
const fetchFake = (o: { falRefuse?: number } = {}) => { let falTakes = 0; const posts: Array<{ url: string; body: any }> = [];
  const f: any = async (url: any, init: any = {}) => {
    const u = String(url);
    if (u.startsWith("https://queue.fal.run/") && init.method === "POST") { posts.push({ url: u, body: JSON.parse(init.body) }); const id = `f${posts.length}`; return new Response(JSON.stringify({ request_id: id, status_url: `https://queue.fal.run/x/requests/${id}/status`, response_url: `https://queue.fal.run/x/requests/${id}` }), { status: 200 }); }
    if (u.endsWith("/status")) return new Response(JSON.stringify({ status: "COMPLETED" }), { status: 200 });
    if (u.startsWith("https://queue.fal.run/")) { const video = posts[Number(u.match(/requests\/f(\d+)/)![1]) - 1].url.includes("veo");
      if (video && falTakes++ < (o.falRefuse ?? 0)) return new Response(JSON.stringify({ detail: "content policy" }), { status: 422 });
      return new Response(JSON.stringify(video ? { video: { url: "https://cdn/fast.mp4" } } : { images: [{ url: "https://img/character.jpg" }] }), { status: 200 }); }
    return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
  };
  return { fetch: f, posts };
};
function hooks(o: { refuse?: number } = {}) {
  // refuse: the engine refuses this many takes before it makes one
  const calls: Array<{ line: string; body?: any }> = [], renews: any[] = [], fails: any[] = [];
  let progress: any = {}, sent = 0;
  return { calls, renews, fails, get progress() { return progress; },
    h: { renew: async (p: any) => { progress = { ...progress, ...p }; renews.push(p); },
      fail: async (code: string, retry: boolean, detail?: any) => { fails.push({ code, retry, detail: String(detail?.message ?? "") }); return "failed"; },
      hf: async (path: string, init: any = {}) => {
        calls.push({ line: `${init.method ?? "GET"} ${path} ${init.idempotency ?? ""}`.trim(), body: init.body ? JSON.parse(init.body) : undefined });
        if (init.method === "POST") return { status: 200, body: { request_id: `r${++sent}` } };
        const n = Number(path.match(/r(\d+)/)![1]);
        if (n <= (o.refuse ?? 0)) return { status: 200, body: { status: "nsfw", error: "This request was blocked due to potential copyright restrictions." } };
        return { status: 200, body: { status: "completed", video: { url: `https://cdn/take-${n}.mp4` } } };
      } } };
}
const OK = { ok: true, why: null, note: "" } as const;
const deps = (extra: any = {}) => ({ env: ENV, fetch: fetchFake().fetch, sleep: async () => undefined, now: () => Date.UTC(2026, 11, 9, 20, 0, 0), write: async () => PLAN,
  run: async (args: string[]) => { await writeFile(args[args.length - 1], Buffer.from("video")); }, probe: async () => ({ seconds: 15.02, audio: true }),
  frames: async () => [Buffer.from("f1"), Buffer.from("f2")], check: async () => OK, heard: async () => "[laughs]", ...extra });
const job = (shorts: any, extra: any = {}) => ({ id: "j1", user_id: "u1", lease_token: "t1", credits_reserved: 97, options: { endpoint: SHORTS_ENDPOINT, shorts }, progress: {}, ...extra });
const input = (raw: any) => ({ speed: "standard", character: null, ...raw });

test("switches: off without the flag or a key; admins only until open", () => {
  assert.equal(shortsEnabled({}), false); assert.equal(shortsEnabled({ STUDIO_SHORTS_ENABLED: "true", HIGGSFIELD_API_KEY: "h" }), false);
  assert.equal(shortsEnabled(ENV), true); assert.equal(shortsOpen(ENV), false); assert.equal(shortsOpen({ ...ENV, STUDIO_SHORTS_OPEN: "true" }), true);
  assert.equal(shortsOpen({ STUDIO_SHORTS_OPEN: "true" }), false, "open means nothing while it is off");
});

test("a held format (Doorbell camera): customers cannot quote it or see it, admins can; the setting releases it", async () => {
  forgetScreens();
  const { sb } = fakeSb(), s = screenOk();
  const OPEN = { ...ENV, STUDIO_SHORTS_OPEN: "true" }, DOOR = { format: "doorbell_camera", idea: "A goose brings a flower to the front door" };
  assert.deepEqual([...heldFormats({})], ["doorbell_camera"]); assert.equal(heldFormats({ STUDIO_SHORTS_HELD: "" }).size, 0);
  await assert.rejects(quoteShorts(sb, "u1", DOOR, PLANS, { admin: false, env: OPEN, deps: { fetch: s.fetch } }), (e: any) => e.code === "shorts_format_held" && e.status === 404 && /Doorbell camera is not open yet/.test(e.message));
  assert.equal(s.asked, 0, "a held format is refused before the idea is screened");
  assert.equal((await quoteShorts(sb, "u1", DOOR, PLANS, { admin: true, env: OPEN, deps: { fetch: s.fetch } })).credits, 54);
  assert.equal((await quoteShorts(sb, "u2", DOOR, PLANS, { admin: false, env: { ...OPEN, STUDIO_SHORTS_HELD: "" }, deps: { fetch: s.fetch } })).credits, 54);
  const cfg = { name: "x", formats: [{ id: "animated_story" }, { id: "doorbell_camera" }, { id: "animal_moment" }] };
  assert.deepEqual(configFor(cfg, false, OPEN).formats.map((f) => f.id), ["animated_story", "animal_moment"]);
  assert.deepEqual(configFor(cfg, true, OPEN).formats, [{ id: "animated_story" }, { id: "doorbell_camera", held: true }, { id: "animal_moment" }]);
  assert.equal(configFor(cfg, false, { ...OPEN, STUDIO_SHORTS_HELD: "" }).formats.length, 3);
});

test("quote: closed to everyone while off, admins while not open; the idea is screened before any price; prices from the plan", async () => {
  forgetScreens();
  const { sb } = fakeSb(), s = screenOk();
  await assert.rejects(quoteShorts(sb, "u1", STORY, PLANS, { admin: true, env: {}, deps: { fetch: s.fetch } }), (e: any) => e.code === "shorts_unknown" && e.status === 404);
  await assert.rejects(quoteShorts(sb, "u1", STORY, PLANS, { admin: false, env: ENV, deps: { fetch: s.fetch } }), (e: any) => e.code === "shorts_unknown");
  assert.equal(s.asked, 0, "nobody is screened, or charged for a screen, through a closed door");
  const q = await quoteShorts(sb, "u1", STORY, PLANS, { admin: true, env: ENV, deps: { fetch: s.fetch } });
  assert.equal(q.tool, "instrument"); assert.equal(q.options.endpoint, SHORTS_ENDPOINT); assert.equal(q.credits, 97); assert.equal(q.options.usd, 0.78);
  assert.deepEqual(q.options.shorts, { format: "animated_story", idea: STORY.idea, seconds: 15, speed: "standard", character: null });
  assert.match(q.summary, /Animated story · 15 s · Wan 3\.0 · about 3-6 min · not charged if it cannot be made/);
  const q8 = await quoteShorts(sb, "u1", { format: "security_camera", idea: "A raccoon discovers the trampoline at night" }, PLANS, { admin: false, env: { ...ENV, STUDIO_SHORTS_OPEN: "true" }, deps: { fetch: s.fetch } });
  assert.equal(q8.credits, 54); assert.equal(q8.options.units, 8);
  const withChar = await quoteShorts(sb, "u1", { ...STORY, character: ROBOT }, PLANS, { admin: true, env: ENV, deps: { fetch: s.fetch } });
  assert.equal(withChar.options.usd, 0.81); assert.equal(withChar.credits, 101, "a new character picture is priced once");
  await assert.rejects(quoteShorts(sb, "u1", { ...STORY, idea: "Peppa builds a snowman with her family" }, PLANS, { admin: true, env: ENV, deps: { fetch: s.fetch } }), (e: any) => e.code === "shorts_idea_refused" && e.status === 422);
});

test("quote, next episode: only the person's own finished Short with a saved character; the character is kept and not priced again", async () => {
  forgetScreens();
  const done = { id: "j0", user_id: "u1", status: "done", options: { endpoint: SHORTS_ENDPOINT, shorts: input({ ...STORY, character: { ...ROBOT, asset_id: null } }) }, progress: { character_key: "u1/j0/t0/character.jpg", plan: { title: "Snow day" } } };
  const { sb } = fakeSb({ jobs: [done, { ...done, id: "j-other", user_id: "u2" }, { ...done, id: "j-plain", progress: {} }] }), s = screenOk();
  const q = await quoteShorts(sb, "u1", { format: "animated_story", idea: "The robot learns to ice skate on a frozen pond", seconds: 10, previous_job: "j0", character: { describe: "a different purple dragon entirely" } }, PLANS, { admin: true, env: ENV, deps: { fetch: s.fetch } });
  assert.deepEqual(q.options.shorts.character, { ...ROBOT, asset_id: null }); assert.equal(q.options.shorts_previous, "j0"); assert.equal(q.options.usd, 0.53); assert.match(q.options.look_title, /next episode/);
  for (const id of ["j-other", "j-plain", "nope"]) await assert.rejects(quoteShorts(sb, "u1", { ...STORY, previous_job: id }, PLANS, { admin: true, env: ENV, deps: { fetch: s.fetch } }), (e: any) => e.code === "shorts_episode_unknown");
});

test("run: writes, films one take on Wan 3.0, checks it, stores the Short with its posting note; one take is booked", async () => {
  const { sb, store, completes } = fakeSb(), H = hooks();
  const r = await runShortsJob(sb, deps(), job(input(STORY)), H.h);
  assert.equal(r, "done"); assert.equal(H.fails.length, 0);
  const posts = H.calls.filter((c) => c.line.startsWith("POST"));
  assert.equal(posts.length, 1); assert.equal(posts[0].line, "POST /alibaba/wan-3.0/text-to-video j1-short-1");
  assert.deepEqual({ ...posts[0].body, prompt: "" }, { prompt: "", duration: 15, resolution: "720p", aspect_ratio: "9:16", generate_audio: true });
  assert.match(posts[0].body.prompt, /^Feature-film quality 3D animation[\s\S]*Shot 4: Wide shot: the snowball bursts into a snowman\.[\s\S]*Nobody speaks\. No text/);
  assert.ok(store.has("u1/j1/t1/1.mp4") && store.has("u1/j1/t1/1.jpg") && !store.has("u1/j1/t1/character.jpg"));
  const out = completes[0].p_outputs[0];
  assert.deepEqual({ kind: out.kind, endpoint: out.endpoint, title: out.title, format: out.format, label: out.label, takes: out.takes, duration: out.duration }, { kind: "video", endpoint: SHORTS_ENDPOINT, title: "Snow day", format: "animated_story", label: "none", takes: 1, duration: 15.02 });
  assert.match(out.label_note, /no AI label is needed/); assert.equal(completes[0].p_credits_charged, 97);
  assert.equal(H.progress.paid, 1); assert.equal(H.progress.take.booked, true); assert.deepEqual(H.progress.verdicts, [{ take: 1, ...OK }]);
});

test("run, saved character: drawn once, kept, and sent as the reference; the next episode reuses the same picture and draws nothing", async () => {
  const F = fetchFake(), { sb, store } = fakeSb(), H = hooks();
  let checkedWithReference = false;
  const r = await runShortsJob(sb, deps({ fetch: F.fetch, check: async (_d: any, _i: any, _frames: any, reference: Buffer | null) => { checkedWithReference = !!reference; return OK; } }), job(input({ ...STORY, character: { ...ROBOT, asset_id: null } })), H.h);
  assert.equal(r, "done");
  assert.equal(F.posts.length, 1); assert.match(F.posts[0].url, /seedream\/v5\.5\/text-to-image$/); assert.match(F.posts[0].body.prompt, /One character, full body, front view, standing: a small round teal robot/);
  assert.ok(store.has("u1/j1/t1/character.jpg")); assert.equal(H.progress.character_key, "u1/j1/t1/character.jpg"); assert.equal(checkedWithReference, true);
  const post = H.calls.find((c) => c.line.startsWith("POST"))!;
  assert.equal(post.line, "POST /alibaba/wan-3.0/reference-to-video j1-short-1"); assert.deepEqual(post.body.image_urls, ["https://signed/u1/j1/t1/character.jpg"]);
  assert.match(post.body.prompt, /exactly the one in the reference picture: a small round teal robot with one orange antenna/);
  // episode 2
  const F2 = fetchFake(), H2 = hooks(); let told: string[] = [];
  const prevJob = { id: "j1", user_id: "u1", progress: { character_key: "u1/j1/t1/character.jpg", plan: { title: "Snow day" }, series: [] } };
  const world = fakeSb({ jobs: [prevJob] }); world.store.set("u1/j1/t1/character.jpg", Buffer.from("pic"));
  const r2 = await runShortsJob(world.sb, deps({ fetch: F2.fetch, write: async (_d: any, _i: any, _u: any, before: string[]) => { told = before; return { ...PLAN, title: "Skate day" }; } }),
    job(input({ ...STORY, idea: "The robot learns to ice skate", character: { ...ROBOT, asset_id: null } }), { id: "j2", options: { endpoint: SHORTS_ENDPOINT, shorts: input({ ...STORY, character: { ...ROBOT, asset_id: null } }), shorts_previous: "j1" } }), H2.h);
  assert.equal(r2, "done"); assert.equal(F2.posts.length, 0, "no second picture is drawn or paid for");
  assert.deepEqual(told, ["Snow day"], "the writer is told what the series already did");
  assert.ok(world.store.has("u1/j2/t1/character.jpg"), "the episode keeps its own copy of the picture");
  assert.deepEqual(H2.calls.find((c) => c.line.startsWith("POST"))!.body.image_urls, ["https://signed/u1/j2/t1/character.jpg"]);
  assert.deepEqual(H2.progress.series, ["Snow day"]); assert.equal(H2.progress.character_key, "u1/j2/t1/character.jpg");
  const outs2 = world.completes[0].p_outputs;
  assert.deepEqual(outs2.map((o: any) => [o.index, o.kind]), [[1, "video"], [2, "image"]]); assert.equal(outs2[1].key, "u1/j2/t1/character.jpg"); assert.equal(outs2[1].character, ROBOT.describe);
});

test("run: a take the engine refuses is sent again reworded and is not counted as paid; refused every time, the run fails and refunds", async () => {
  const { sb, completes } = fakeSb(), H = hooks({ refuse: 1 });
  assert.equal(await runShortsJob(sb, deps(), job(input(STORY)), H.h), "done");
  const posts = H.calls.filter((c) => c.line.startsWith("POST"));
  assert.deepEqual(posts.map((c) => c.line.split(" ")[2]), ["j1-short-1", "j1-short-2"]);
  assert.ok(!/not from any film/.test(posts[0].body.prompt)); assert.match(posts[1].body.prompt, /not from any film, show, book, game or brand\.$/);
  assert.equal(H.progress.paid, 1); assert.equal(H.progress.refusals, 1); assert.equal(completes[0].p_outputs[0].takes, 1);
  const { sb: sb2, completes: none } = fakeSb(), H2 = hooks({ refuse: 99 });
  assert.equal(await runShortsJob(sb2, deps(), job(input(STORY)), H2.h), "failed");
  assert.equal(H2.calls.filter((c) => c.line.startsWith("POST")).length, MAX_REFUSALS + 1); assert.deepEqual([H2.fails[0].code, H2.fails[0].retry], ["recast_nsfw", false]); assert.equal(none.length, 0);
  assert.equal(H2.progress.paid ?? 0, 0, "nothing was billed");
});

test("run: a take that is not right is made once more at our cost; right the second time, it is delivered", async () => {
  const { sb, completes } = fakeSb(), H = hooks(); let looks = 0;
  const r = await runShortsJob(sb, deps({ check: async () => (++looks === 1 ? { ok: false, why: "text", note: "a name on the robot" } : OK) }), job(input(STORY)), H.h);
  assert.equal(r, "done"); assert.equal(H.calls.filter((c) => c.line.startsWith("POST")).length, 2);
  assert.equal(H.progress.paid, 2); assert.deepEqual(H.progress.verdicts.map((v: any) => [v.take, v.ok, v.why]), [[1, false, "text"], [2, true, null]]); assert.equal(completes[0].p_outputs[0].takes, 2);
});

test("run: not right twice, the job fails with words for the person and is refunded; speech where nobody should speak counts", async () => {
  const { sb, completes } = fakeSb(), H = hooks();
  const r = await runShortsJob(sb, deps({ heard: async () => "Look out, we have to run right now, come on" }), job(input(STORY)), H.h);
  assert.equal(r, "failed"); assert.equal(completes.length, 0); assert.equal(H.progress.paid, 2);
  assert.deepEqual([H.fails[0].code, H.fails[0].retry, H.fails[0].detail], ["shorts_not_right", false, NOT_RIGHT.speech]);
  assert.match(NOT_RIGHT.speech, /You were not charged/);
});

test("run: a check that cannot be done never blocks a finished take", async () => {
  const { sb } = fakeSb(), H = hooks();
  const r = await runShortsJob(sb, deps({ check: async () => { throw new Error("model down"); } }), job(input(STORY)), H.h);
  assert.equal(r, "done"); assert.equal(H.progress.paid, 1); assert.deepEqual(H.progress.verdicts, [{ take: 1, ...OK }]);
});

test("run, camera format: our overlay is burned in after the take, with the writer's place and a night clock", async () => {
  const { sb, completes } = fakeSb(), H = hooks(); const ran: string[][] = []; let ass = "";
  const run = async (args: string[]) => { ran.push(args); const vf = args[args.indexOf("-vf") + 1] ?? ""; if (vf.startsWith("ass=")) { const { readFile } = await import("node:fs/promises"); ass = await readFile(args[args.indexOf("-i") + 1].replace(/take-\d+\.mp4$/, "o.ass"), "utf8"); } await writeFile(args[args.length - 1], Buffer.from("video")); };
  const camPlan = { ...PLAN, shots: ["A raccoon climbs onto a small trampoline and bounces."], night: true, place: "BACKYARD" };
  const r = await runShortsJob(sb, deps({ run, write: async () => camPlan, probe: async () => ({ seconds: 8.03, audio: true }) }), job(input({ format: "security_camera", idea: "A raccoon discovers the trampoline at night", seconds: 8 }), { credits_reserved: 54 }), H.h);
  assert.equal(r, "done");
  const burn = ran.find((a) => (a[a.indexOf("-vf") + 1] ?? "").startsWith("ass="))!;
  assert.ok(burn, "the overlay pass ran"); assert.deepEqual(burn.slice(burn.indexOf("-c:a"), burn.indexOf("-c:a") + 2), ["-c:a", "copy"]);
  assert.match(ass, /CAM 01  BACKYARD/); assert.match(ass, /02:13:52/); assert.equal((ass.match(/,Clock,/g) ?? []).length, 8);
  const post = H.calls.find((c) => c.line.startsWith("POST"))!;
  assert.match(post.body.prompt, /Night: black-and-white infrared night vision\.[\s\S]*the camera never moves/); assert.ok(!/BACKYARD|REC\b/.test(post.body.prompt));
  assert.equal(completes[0].p_outputs[0].label, "ai"); assert.match(completes[0].p_outputs[0].label_note, /Turn on the AI label/);
});

test("run, fast engine: Veo 3.1 Lite through the picture host; a refusal there is retaken too", async () => {
  const F = fetchFake({ falRefuse: 1 }), { sb, completes } = fakeSb(), H = hooks();
  const song = { ...PLAN, shots: ["A duckling in blue rain boots jumps from puddle to puddle."], lyrics: "Splash, splash, little duck, jumping in the rain." };
  const r = await runShortsJob(sb, deps({ fetch: F.fetch, write: async () => song, probe: async () => ({ seconds: 8, audio: true }), heard: async () => { throw new Error("a song is never listened to as speech"); } }),
    job(input({ format: "sing_along", idea: "A duckling jumps in puddles", seconds: 8, speed: "fast" }), { credits_reserved: 54 }), H.h);
  assert.equal(r, "done"); assert.equal(H.calls.length, 0, "nothing went to the standard engine");
  assert.equal(F.posts.length, 2); assert.match(F.posts[0].url, /fal-ai\/veo3\.1\/lite$/);
  assert.deepEqual({ ...F.posts[1].body, prompt: "" }, { prompt: "", duration: "8s", resolution: "720p", generate_audio: true, aspect_ratio: "9:16" });
  assert.match(F.posts[1].body.prompt, /sung by a warm, friendly voice: "Splash, splash, little duck, jumping in the rain\."[\s\S]*not from any film/);
  assert.equal(H.progress.engine, "Veo 3.1 Lite"); assert.equal(H.progress.refusals, 1); assert.equal(completes[0].p_outputs[0].label, "ai_song");
});

test("run, restart: a take already sent is waited for, not sent or booked again", async () => {
  const { sb } = fakeSb(), H = hooks();
  const resumed = job(input(STORY), { progress: { plan: PLAN, series: [], paid: 1, refusals: 0, take: { n: 1, host: "hf", endpoint: "alibaba/wan-3.0/text-to-video", request: "r7", usd: 0.75, started: Date.UTC(2026, 11, 9, 19, 58, 0), booked: true } } });
  const r = await runShortsJob(sb, deps({ write: async () => { throw new Error("already written"); } }), resumed, H.h);
  assert.equal(r, "done"); assert.equal(H.calls.filter((c) => c.line.startsWith("POST")).length, 0);
  assert.deepEqual(H.calls.map((c) => c.line), ["GET /requests/r7/status"]); assert.equal(H.progress.paid ?? 1, 1);
});
