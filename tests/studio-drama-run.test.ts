import test from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { joinArgs, quoteDrama, runDramaJob, sceneBody, DRAMA_ENDPOINT } from "../src/studio-drama-run.js";
import { SCENE_ENDPOINT, type Episode } from "../src/studio-drama.js";

const PLANS = [{ id: "creator", credits: 1000, monthly_usd: 19, annual_usd_per_month: 17 }] as any;
const INPUT = { cast: [{ name: "Maya", describe: "curly hair, cream sweater" }, { name: "Leo", describe: "", asset_id: "a-leo" }], story: "Maya finds a second phone in Leo's jacket.", vibe: "thriller", length: 30 };
const EP: Episode = { title: "The Second Phone", logline: "", hook: "", cliffhanger: "", scenes: [1, 2, 3].map((n) => ({ n, title: `S${n}`, place: "a hallway", cast: n === 1 ? ["Maya"] : ["Maya", "Leo"], shots: ["a", "b"], lines: [{ who: "Maya", text: "Hi." }], sound: "" })) };

function fakeSb(o: { assets?: any[] } = {}) {
  const store = new Map<string, Buffer>(), completes: any[] = [];
  const sb: any = {
    from: (t: string) => { const q: any = { _f: {} as any, select() { return q; }, eq(k: string, v: any) { q._f[k] = v; return q; }, in() { return q; },
      maybeSingle: async () => ({ data: (o.assets ?? []).find((a) => a.id === q._f.id) ?? null, error: null }),
      then: (res: any) => res({ data: o.assets ?? [], error: null }) }; return q; },
    storage: { from: (_b: string) => ({
      upload: async (k: string, b: Buffer) => { store.set(k, b); return { error: null }; },
      download: async (k: string) => ({ data: store.has(k) ? new Blob([store.get(k)!]) : null, error: store.has(k) ? null : { message: "missing" } }),
      createSignedUrl: async (k: string) => ({ data: { signedUrl: `https://signed/${k}` }, error: null }),
    }) },
    rpc: async (name: string, args: any) => { if (name === "studio_complete") completes.push(args); return { data: true, error: null }; },
  };
  return { sb, store, completes };
}
const job = (progress: any = {}) => ({ id: "j1", user_id: "u1", lease_token: "t1", credits_reserved: 700, options: { endpoint: DRAMA_ENDPOINT, drama: INPUT }, progress });
const ENV = { STUDIO_DRAMA_ENABLED: "true", FAL_KEY: "f", HIGGSFIELD_API_KEY: "h", ANTHROPIC_API_KEY: "a" };
const fetchFake = async (url: any) => {
  const u = String(url);
  if (u.startsWith("https://queue.fal.run/") && !u.includes("/requests/")) return new Response(JSON.stringify({ request_id: "fr1", status_url: "https://queue.fal.run/x/requests/fr1/status", response_url: "https://queue.fal.run/x/requests/fr1" }), { status: 200 });
  if (u.endsWith("/status")) return new Response(JSON.stringify({ status: "COMPLETED" }), { status: 200 });
  if (u.startsWith("https://queue.fal.run/")) return new Response(JSON.stringify({ images: [{ url: "https://img/cast.jpg" }] }), { status: 200 });
  return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
};
function hooks(o: { refuse?: Record<number, number> } = {}) {
  // refuse: scene n is refused on its first k takes (Infinity = every take)
  const calls: string[] = [], renews: any[] = [], fails: any[] = [];
  let progress: any = {};
  return { calls, renews, fails, get progress() { return progress; },
    h: { renew: async (p: any) => { progress = { ...progress, ...p }; renews.push(p); },
      fail: async (code: string, retry: boolean) => { fails.push({ code, retry }); return "failed"; },
      hf: async (path: string, init: any = {}) => {
        calls.push(`${init.method ?? "GET"} ${path} ${init.idempotency ?? ""}`);
        if (init.method === "POST") { const m = String(init.idempotency).match(/scene-(\d+)(?:-r(\d+))?$/)!; return { status: 200, body: { request_id: `s${m[1]}t${m[2] ?? 0}` } }; }
        const m = path.match(/s(\d+)t(\d+)/)!; const n = Number(m[1]), take = Number(m[2]);
        if (take < (o.refuse?.[n] ?? 0)) return { status: 200, body: { status: "nsfw", error: "potential copyright restrictions" } };
        return { status: 200, body: { status: "completed", video: { url: `https://cdn/scene-${n}.mp4` } } };
      } } };
}
const deps = (extra: any = {}) => ({ env: ENV, fetch: fetchFake as any, sleep: async () => undefined, direct: async () => EP,
  run: async (args: string[]) => { await writeFile(args[args.length - 1], Buffer.from("video")); }, probe: async () => ({ seconds: 10, audio: true }), ...extra });

test("scene body: Seedance 2.0 R2V at 720p, 9:16, 10 s, sound on; join keeps the sound", () => {
  assert.deepEqual(sceneBody("p", ["u1", "u2"]), { prompt: "p", image_urls: ["u1", "u2"], duration: 10, resolution: "720p", aspect_ratio: "9:16", generate_audio: true });
  const a = joinArgs(["a.mp4", "b.mp4"], "out.mp4").join(" ");
  assert.match(a, /concat=n=2:v=1:a=1\[v\]\[a\]/); assert.match(a, /-map \[a\]/); assert.match(a, /scale=720:1280/);
  assert.equal(SCENE_ENDPOINT, "bytedance/seedance-2.0/reference-to-video");
});

test("quote: admins only until open; imported cast must be the person's ready picture; ~60 s costs more than 30 s", async () => {
  const { sb } = fakeSb({ assets: [{ id: "a-leo", kind: "image", status: "ready" }] });
  await assert.rejects(quoteDrama(sb, "u1", INPUT, PLANS, { admin: false, env: ENV }), (e: any) => e.code === "drama_unknown");
  await assert.rejects(quoteDrama(sb, "u1", INPUT, PLANS, { admin: true, env: {} }), (e: any) => e.code === "drama_unknown");
  const q30 = await quoteDrama(sb, "u1", INPUT, PLANS, { admin: true, env: ENV });
  const q60 = await quoteDrama(sb, "u1", { ...INPUT, length: 60 }, PLANS, { admin: false, env: { ...ENV, STUDIO_DRAMA_OPEN: "true" } });
  assert.equal(q30.tool, "instrument"); assert.equal(q30.options.endpoint, DRAMA_ENDPOINT); assert.equal(q30.options.drama.length, 30);
  assert.ok(q60.credits > q30.credits && q30.credits > 0); assert.match(q60.summary, /Cliffhanger · 60 s · 6 scenes · Maya, Leo/);
  const { sb: empty } = fakeSb({ assets: [] });
  await assert.rejects(quoteDrama(empty, "u1", INPUT, PLANS, { admin: true, env: ENV }), (e: any) => e.code === "drama_cast_missing");
});

test("run: directs, casts the described character once, renders every scene, joins, completes with the episode first then each scene", async () => {
  const { sb, store, completes } = fakeSb({ assets: [{ id: "a-leo", kind: "image", status: "ready", object_key: "u1/leo.jpg" }] });
  const H = hooks();
  const r = await runDramaJob(sb, deps(), job(), H.h);
  assert.equal(r, "done");
  assert.equal(H.calls.filter((c) => c.startsWith("POST")).length, 3);
  assert.ok(store.has("u1/j1/t1/cast-1.jpg"), "the described cast member is drawn and kept");
  assert.ok(store.has("u1/j1/t1/scene-3.mp4") && store.has("u1/j1/t1/1.mp4"));
  const out = completes[0].p_outputs;
  assert.equal(completes[0].p_credits_charged, 700);
  assert.equal(out[0].key, "u1/j1/t1/1.mp4"); assert.equal(out[0].endpoint, DRAMA_ENDPOINT);
  assert.deepEqual(out.slice(1).map((x: any) => x.scene), [1, 2, 3]);
  assert.ok(H.progress.episode && H.progress.scenes["3"].key);
});

test("resume: a restart with requests already sent polls them and never sends them again", async () => {
  const { sb } = fakeSb({ assets: [{ id: "a-leo", kind: "image", status: "ready", object_key: "u1/leo.jpg" }] });
  const H = hooks();
  const r = await runDramaJob(sb, deps(), job({ episode: EP, cast_keys: { Maya: "u1/j1/t1/cast-1.jpg" }, scenes: { 1: { request: "s1t0" }, 2: { request: "s2t0" }, 3: { request: "s3t0" } }, submitted_at: new Date().toISOString() }), H.h);
  assert.equal(r, "done");
  assert.equal(H.calls.filter((c) => c.startsWith("POST")).length, 0);
});

test("a refused scene is filmed again, reworded, and the episode still completes", async () => {
  const { sb, completes } = fakeSb({ assets: [{ id: "a-leo", kind: "image", status: "ready", object_key: "u1/leo.jpg" }] });
  const H = hooks({ refuse: { 1: 1 } });
  const r = await runDramaJob(sb, deps(), job(), H.h);
  assert.equal(r, "done"); assert.equal(completes.length, 1);
  assert.ok(H.calls.some((c) => c.startsWith("POST") && c.endsWith("j1-scene-1-r1")), "the retake has its own idempotency key");
  assert.equal(H.calls.filter((c) => c.startsWith("POST")).length, 4);
});

test("a scene refused on every take fails the run (refunded) only after the others finished and were booked", async () => {
  const { sb, completes } = fakeSb({ assets: [{ id: "a-leo", kind: "image", status: "ready", object_key: "u1/leo.jpg" }] });
  const H = hooks({ refuse: { 2: Infinity } });
  const r = await runDramaJob(sb, deps(), job(), H.h);
  assert.equal(r, "failed"); assert.equal(completes.length, 0); assert.equal(H.fails[0].code, "recast_nsfw");
  assert.equal(H.calls.filter((c) => c.startsWith("POST")).length, 3 + 2, "3 scenes + 2 retakes of scene 2");
  assert.ok(H.progress.scenes["1"].booked && H.progress.scenes["3"].booked, "the scenes that finished are in the ledger");
  assert.equal(H.progress.scenes["2"].dead, "recast_nsfw");
});
