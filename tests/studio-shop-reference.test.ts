import test from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { castLike, cleanScan, coverFilter, padBox, placeholderLine, sampleStep } from "../src/studio-shop-reference.js";
import { creditsCharged, runInstrumentJob, withoutVideo } from "../src/studio-instruments.js";

const HF_BASE = "https://api.higgsfield.ai";
const ENV = { HIGGSFIELD_API_KEY: "k:s" } as any;
const JOB = "11111111-1111-4111-8111-111111111111", ANN = "22222222-2222-4222-8222-222222222222", TOKEN = "33333333-3333-4333-8333-333333333333";
const PRODUCT = "44444444-4444-4444-8444-444444444444", CAST = "55555555-5555-4555-8555-555555555555", WINNER = "66666666-6666-4666-8666-666666666666";

test("frames every half second (at most 30); boxes padded inside the picture; grey only around each sample", () => {
  assert.equal(sampleStep(10), 0.5); assert.equal(sampleStep(60), 2);
  assert.deepEqual(padBox({ x: 0, y: 0, w: 900, h: 890 }), { x: 0, y: 0, w: 1000, h: 1000 });
  const p = padBox({ x: 400, y: 400, w: 100, h: 100 });
  assert.equal(p.x, 382); assert.equal(p.w, 136);
  assert.equal(coverFilter([{ t: 1, faces: [], insets: [] }], 0.5), null, "nothing to cover");
  const vf = coverFilter([{ t: 1, faces: [{ x: 100, y: 100, w: 300, h: 300 }], insets: [{ x: 550, y: 38, w: 350, h: 135 }] }], 0.5)!;
  assert.equal(vf.split("drawbox").length - 1, 2, "the face and the sticker");
  assert.match(vf, /color=0x808080:t=fill/, "solid grey (a mosaic was refused as unsafe)");
  assert.match(vf, /between\(t,0\.63,1\.37\)/, "half a step each side plus a margin, not into the next shot");
});

test("a scan keeps only well-formed boxes, each on its own frame's time", () => {
  const out = cleanScan({ frames: [{ i: 0, faces: [{ x: 10, y: 20, w: 300, h: 400 }, { x: 5, y: 5, w: 1, h: 1 }], insets: [] }, { i: 7, faces: [{ x: 1, y: 1, w: 10, h: 10 }], insets: [] }, { i: 1, faces: [{ x: 900, y: 900, w: 500, h: 500 }], insets: [{ x: "a" }] }] }, [0, 0.5]);
  assert.equal(out.length, 2, "frame 7 does not exist");
  assert.deepEqual(out[0], { t: 0, faces: [{ x: 10, y: 20, w: 300, h: 400 }], insets: [] });
  assert.deepEqual(out[1].faces[0], { x: 900, y: 900, w: 100, h: 100 }, "kept inside the picture");
  assert.deepEqual(out[1].insets, []);
});

test("the face picture: a Cast member like the original (gender, then age), the same one for the same video", () => {
  const list: any[] = [{ id: "a", gender: "woman", age: "20s", image: "x" }, { id: "b", gender: "man", age: "30s", image: "x" }, { id: "c", gender: "man", age: "20s", image: "x" }, { id: "d", gender: "man", age: "20s", image: null }];
  assert.equal(castLike("Man in his 20s, messy dark wavy hair", "w1", list)!.id, "c", "a man in his 20s with a picture");
  assert.equal(castLike("Woman in her 40s, bob", "w1", list)!.id, "a", "no woman in her 40s: any woman");
  assert.equal(castLike("Man in his 30s", "w1", list)!.id, castLike("Man in his 30s", "w1", list)!.id);
  assert.equal(castLike("a man", "w", [{ id: "z", gender: "woman", age: "20s", image: "x" }] as any), null);
  assert.match(placeholderLine(true), /first reference image/); assert.doesNotMatch(placeholderLine(false), /first reference image/);
});

test("a video made without the reference costs what one without it costs; inputs lose only the video", () => {
  const o = { shop: { fallback_credits: 300 } };
  assert.equal(creditsCharged(o, [], 397, true), 300);
  assert.equal(creditsCharged(o, [], 397, false), 397);
  assert.equal(creditsCharged({ shop: {} }, [], 397, true), 397, "no plain price kept: the reservation");
  assert.deepEqual(withoutVideo({ image_urls: ["a"], video_urls: ["v"] }), { image_urls: ["a"] });
});

function rig(statuses: Record<string, any>, opts: { faceOk?: boolean } = {}) {
  const calls: any[] = [], rpc: any[] = [];
  const fetchFn: any = async (url: string, init: any = {}) => {
    calls.push({ url, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
    const res = (status: number, body: any, type = "application/json") => ({ ok: status < 300, status, headers: new Headers({ "content-type": type }), text: async () => JSON.stringify(body), arrayBuffer: async () => Buffer.from("mp4") });
    if (url === `${HF_BASE}/bytedance/seedance-2.0/reference-to-video`) { const n = calls.filter((c) => c.url === url).length; return res(200, { status: "queued", request_id: `req_${n}` }); }
    const m = url.match(/requests\/(req_\d)\/status/);
    if (m) return res(200, statuses[m[1]]);
    if (url.startsWith("https://cdn/")) return res(200, null, "video/mp4");
    throw new Error(`unexpected ${url}`);
  };
  const assets = [PRODUCT, CAST, WINNER].map((id) => ({ id, object_key: `${ANN}/${id}`, kind: id === WINNER ? "video" : "image", status: "ready" }));
  const sb: any = {
    rpc: async (name: string, args: any) => { rpc.push({ name, args }); return { data: name === "studio_renew" ? true : { ok: true }, error: null }; },
    from: () => ({ select: () => ({ eq: () => ({ in: async (_c: string, ids: string[]) => ({ data: assets.filter((a) => ids.includes(a.id)), error: null }) }) }) }),
    storage: { from: (bucket: string) => ({ createSignedUrl: async (key: string) => ({ data: { signedUrl: `https://signed/${bucket}/${key}` }, error: null }), upload: async (key: string) => ({ data: { path: key }, error: null }) }) },
  };
  const deps: any = {
    fetch: fetchFn, env: ENV, sleep: async () => undefined, probeSeconds: async () => 15, poster: async (_f: string, still: string) => writeFile(still, "jpg"),
    finishLook: async () => ({ ok: true }), shopSpeech: async () => null, finishShop: async () => undefined,
    shopFaces: async () => ({ ok: opts.faceOk !== false, inset: false, problem: opts.faceOk === false ? "the face is a grey box" : "" }),
  };
  const job = { id: JOB, user_id: ANN, tool: "instrument", lease_token: TOKEN, attempts: 1, credits_reserved: 397, progress: {} as any, options: {
    endpoint: "bytedance/seedance-2.0/reference-to-video", inputs: { image_urls: [CAST, PRODUCT], video_urls: [WINNER] }, output: "video", usd: 3.192,
    shop: { params: { prompt: "covered prompt", duration: 15 }, fallback_params: { prompt: "plain prompt", duration: 15 }, covered_key: `${ANN}/assets/${WINNER}-covered-v1.mp4`, fallback_credits: 300 },
  } };
  return { calls, rpc, sb, deps, job };
}

test("a covered winner goes in place of the original; a refusal makes it once without the video, at the lower price", async () => {
  const r = rig({ req_1: { status: "failed", error: "Generation failed" }, req_2: { status: "completed", video: { url: "https://cdn/out.mp4" } } });
  const out = await runInstrumentJob(r.sb, r.deps, r.job as any);
  assert.equal(out, "done");
  const subs = r.calls.filter((c) => c.url === `${HF_BASE}/bytedance/seedance-2.0/reference-to-video`);
  assert.equal(subs.length, 2);
  assert.deepEqual(subs[0].body.video_urls, [`https://signed/studio-uploads/${ANN}/assets/${WINNER}-covered-v1.mp4`], "the covered copy, never the real face");
  assert.equal(subs[0].body.prompt, "covered prompt");
  assert.equal(subs[1].body.video_urls, undefined, "the plain version has no reference video");
  assert.equal(subs[1].body.prompt, "plain prompt");
  assert.deepEqual(subs[1].body.image_urls.length, 2, "the face picture and the product stay");
  assert.equal(subs[1].headers["idempotency-key"], `${JOB}-plain`);
  assert.equal(r.job.progress.fallback, "failed");
  assert.equal(r.rpc.find((x) => x.name === "studio_complete").args.p_credits_charged, 300);
});

test("a face that did not come out clear: made once more without the video; a second refusal is named for the page", async () => {
  const a = rig({ req_1: { status: "completed", video: { url: "https://cdn/a.mp4" } }, req_2: { status: "completed", video: { url: "https://cdn/b.mp4" } } }, { faceOk: false });
  assert.equal(await runInstrumentJob(a.sb, a.deps, a.job as any), "done");
  assert.equal(a.job.progress.fallback, "face");
  assert.equal(a.calls.filter((c) => c.url === `${HF_BASE}/bytedance/seedance-2.0/reference-to-video`).length, 2, "once only: the plain video is kept");
  const done = a.rpc.find((x) => x.name === "studio_complete");
  assert.equal(done.args.p_outputs[0].request_id, "req_2");

  const b = rig({ req_1: { status: "nsfw" }, req_2: { status: "failed", error: "Generation failed" } });
  assert.equal(await runInstrumentJob(b.sb, b.deps, b.job as any), "failed");
  assert.equal(b.rpc.find((x) => x.name === "studio_fail").args.p_reason, "shop_refused");
});

test("a story's product check is its shot labels, not the end frame; a music-only story is not listened to (live job ff398c2b)", async () => {
  const make = async (sound: "music" | "real", shots: any[]) => {
    const r = rig({ req_1: { status: "completed", video: { url: "https://cdn/s.mp4" } } });
    const seen = { look: 0, speech: 0, story: 0 };
    r.deps.finishLook = async () => { seen.look++; return { ok: false, problem: "The final frame shows only a cat" }; };
    r.deps.shopSpeech = async () => { seen.speech++; return null; };
    r.deps.finishStory = async () => { seen.story++; return { seconds: 15, shots }; };
    const plan = { shots: [{ role: "problem" }, { role: "problem" }, { role: "fix" }, { role: "payoff" }] };
    r.job.options = { ...r.job.options, inputs: { image_urls: [PRODUCT] }, shop: { params: { prompt: "story", duration: 15 }, variant: { story: { ...plan, sound } } } } as any;
    assert.equal(await runInstrumentJob(r.sb, r.deps, r.job as any), "done");
    return { seen, check: r.rpc.find((x) => x.name === "studio_complete").args.p_outputs[0].check, charged: r.rpc.find((x) => x.name === "studio_complete").args.p_credits_charged };
  };
  // ff398c2b's shape: the toy in the middle, the last shot on the cat alone
  const a = await make("music", [{ plan: 1, product: "absent" }, { plan: 3, product: "right" }, { plan: 4, product: "absent" }]);
  assert.deepEqual(a.seen, { look: 0, speech: 0, story: 1 });
  assert.equal(a.check.ok, true); assert.equal(a.charged, 397);
  const b = await make("real", [{ plan: 1, product: "right" }, { plan: 3, product: "wrong" }, { plan: 4, product: "right" }]);
  assert.equal(b.seen.speech, 1, "real sound: stray words still replaced");
  assert.equal(b.check.ok, false); assert.match(b.check.problem, /different in 1 shot/); assert.equal(b.check.early, 1);
  assert.equal(b.charged, 397, "a story is never refunded on this check");
});

test("a two-take story: the problem take is sent without the product photo, refused once, sent again, joined in front", async () => {
  const r = rig({ req_1: { status: "completed", video: { url: "https://cdn/main.mp4" } } });
  const base = r.deps.fetch, sent: any[] = [];
  let problemPolls = 0;
  r.deps.fetch = async (url: string, init: any = {}) => {
    if (url === `${HF_BASE}/bytedance/seedance-2.0/text-to-video`) { sent.push({ body: JSON.parse(init.body), key: init.headers["idempotency-key"] }); return { ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }), text: async () => JSON.stringify({ request_id: `prob_${sent.length}` }) }; }
    const m = url.match(/requests\/(prob_\d)\/status/);
    if (m) { problemPolls++; const body = m[1] === "prob_1" ? { status: "failed", error: "refused" } : { status: "completed", video: { url: "https://cdn/problem.mp4" } }; return { ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }), text: async () => JSON.stringify(body) }; }
    return base(url, init);
  };
  const joined: string[][] = [];
  r.deps.joinTakes = async (p: string, m: string) => { joined.push([p, m]); };
  r.deps.finishStory = async () => ({ seconds: 15, shots: [{ plan: 1, product: "absent" }, { plan: 3, product: "right" }] });
  r.job.options = { ...r.job.options, inputs: { image_urls: [PRODUCT] }, shop: {
    params: { prompt: "main", duration: 10 }, variant: { story: { sound: "music", shots: [{ role: "problem" }, { role: "problem" }, { role: "fix" }] } },
    problem: { endpoint: "bytedance/seedance-2.0/text-to-video", inputs: {}, seconds: 5, cost_usd: 0.8675, params: { prompt: "problem", duration: 5, resolution: "720p", aspect_ratio: "9:16", generate_audio: false } },
  } } as any;
  assert.equal(await runInstrumentJob(r.sb, r.deps, r.job as any), "done");
  assert.equal(sent.length, 2, "refused once, sent once more");
  assert.deepEqual(sent.map((x) => x.key), [`${JOB}-problem`, `${JOB}-problem-r1`]);
  assert.equal(sent[0].body.image_urls, undefined, "no product photo in the problem take");
  assert.equal(sent[0].body.duration, 5);
  assert.equal(joined.length, 1); assert.match(joined[0][0], /problem\.mp4$/); assert.match(joined[0][1], /1\.mp4$/);
  assert.equal(r.job.progress.problem.booked, true);
  const main = r.calls.filter((c) => c.url === `${HF_BASE}/bytedance/seedance-2.0/reference-to-video`);
  assert.equal(main.length, 1); assert.equal(main[0].body.prompt, "main"); assert.equal(main[0].body.duration, 10);

  // refused twice: the job fails (refunded), never a story without its problem
  const b = rig({ req_1: { status: "completed", video: { url: "https://cdn/main.mp4" } } });
  const bf = b.deps.fetch;
  b.deps.fetch = async (url: string, init: any = {}) => {
    if (url.endsWith("/text-to-video")) return { ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }), text: async () => JSON.stringify({ request_id: "prob_9" }) };
    if (url.includes("requests/prob_9/status")) return { ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }), text: async () => JSON.stringify({ status: "nsfw" }) };
    return bf(url, init);
  };
  b.deps.joinTakes = async () => undefined; b.deps.finishStory = async () => null;
  b.job.options = { ...r.job.options } as any;
  assert.equal(await runInstrumentJob(b.sb, b.deps, b.job as any), "failed");
  assert.equal(b.rpc.find((x) => x.name === "studio_fail").args.p_reason, "recast_nsfw");
});

test("a two-take story with its room picture: both takes get it last, the problem take moves to the reference model", async () => {
  const r = rig({ req_1: { status: "completed", video: { url: "https://cdn/main.mp4" } } });
  const base = r.deps.fetch, sent: any[] = [];
  r.deps.fetch = async (url: string, init: any = {}) => {
    const json = (b: any) => ({ ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }), text: async () => JSON.stringify(b) });
    if (url === `${HF_BASE}/bytedance/seedance-2.0/reference-to-video` && init.headers?.["idempotency-key"] === `${JOB}-problem`) { sent.push(JSON.parse(init.body)); return json({ request_id: "prob_1" }); }
    if (url.includes("requests/prob_1/status")) return json({ status: "completed", video: { url: "https://cdn/problem.mp4" } });
    return base(url, init);
  };
  let made = 0;
  r.deps.storyRoom = async () => { made++; return "https://signed/room.jpg"; };
  r.deps.joinTakes = async () => undefined; r.deps.finishStory = async () => ({ seconds: 15, shots: [{ plan: 1, product: "absent" }, { plan: 3, product: "right" }] });
  r.job.options = { ...r.job.options, inputs: { image_urls: [PRODUCT] }, shop: {
    params: { prompt: "main", duration: 10 }, variant: { story: { sound: "music", shots: [{ role: "problem" }, { role: "problem" }, { role: "fix" }] } },
    room: { prompt: "a room", line: "ROOM LINE", endpoint: "bytedance/seedance-2.0/reference-to-video" },
    problem: { endpoint: "bytedance/seedance-2.0/text-to-video", inputs: {}, seconds: 5, cost_usd: 0.8675, params: { prompt: "problem", duration: 5 } },
  } } as any;
  assert.equal(await runInstrumentJob(r.sb, r.deps, r.job as any), "done");
  const main = r.calls.find((c) => c.url === `${HF_BASE}/bytedance/seedance-2.0/reference-to-video` && c.headers?.["idempotency-key"] === JOB)!;
  assert.equal(main.body.image_urls.length, 2); assert.equal(main.body.image_urls[1], "https://signed/room.jpg");
  assert.equal(main.body.prompt, "main\n\nROOM LINE");
  assert.equal(sent.length, 1); assert.deepEqual(sent[0].image_urls, ["https://signed/room.jpg"]); assert.equal(sent[0].prompt, "problem\n\nROOM LINE");
  assert.equal(made, 2, "asked once per take (the second reads the kept key)");
});
