import test from "node:test";
import assert from "node:assert/strict";
import { allInstruments, instrumentsEnabled, instrumentById, quoteInstrument, publicInstrument, runInstrumentJob, tableUsd, tableUnits, instrumentCredits, InstrumentError } from "../src/studio-instruments.js";
import { falBody, falSize, FAL_QUEUE, SEEDREAM_55_USD } from "../src/studio-fal.js";
import { PLANS } from "../src/studio.js";
import { initCosts, resetCostsForTests, bufferedCostsForTests } from "../src/studio-costs.js";

const ANN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", JOB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", TOKEN = "cccccccc-cccc-4ccc-8ccc-cccccccccccc", IMG = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const ENV = { HIGGSFIELD_API_KEY: "id:secret", STUDIO_INSTRUMENTS_ENABLED: "true", FAL_KEY: "fal-key" };
const T2I = "bytedance/seedream/v5.5/text-to-image", EDIT = "bytedance/seedream/v5.5/edit";

test("Seedream 5.5 is in the catalog, offered only with FAL_KEY, a preview (admins first), and its maker reads ByteDance", () => {
  const all = allInstruments().filter((m) => m.family === "Seedream 5.5");
  assert.deepEqual(all.map((m) => m.id).sort(), [EDIT, T2I]);
  for (const m of all) { assert.equal(m.host, "fal"); assert.equal(m.provider, "ByteDance"); assert.equal(m.preview, true); assert.ok(!/fal/i.test(JSON.stringify({ t: m.title, s: m.summary, n: m.notes, p: m.provider }))); }
  assert.ok(!instrumentsEnabled({ ...ENV, FAL_KEY: "" }, { preview: true }).some((m) => m.host === "fal"), "no key: not offered");
  assert.ok(instrumentById(T2I, ENV, { preview: true }));
  assert.equal(instrumentById(T2I, ENV), null, "a preview: customers wait for PREVIEW_OPEN");
  assert.ok(instrumentById(T2I, { ...ENV, STUDIO_INSTRUMENTS_PREVIEW_OPEN: "true" }));
  // the Higgsfield models still need their own key, not this one
  assert.ok(!instrumentsEnabled({ STUDIO_INSTRUMENTS_ENABLED: "true", FAL_KEY: "k" }, { preview: true }).some((m) => !m.host && m.provider !== "elevenlabs"));
});

test("sizes: auto asks the host to choose (not at 4K); a shape gives pixels in steps of 16, inside its price tier and above the minimum", () => {
  assert.equal(falSize("2k", "auto"), "auto_2K"); assert.equal(falSize("1.5k", "auto"), "auto_1.5K");
  assert.throws(() => falSize("4k", "auto"), /4K needs a shape/);
  const tier: Record<string, [number, number]> = { "1k": [921_600, 2_601_123], "1.5k": [921_600, 2_601_123], "2k": [2_601_124, 4_624_220], "4k": [4_624_221, 8_294_400] };
  for (const res of ["1k", "1.5k", "2k", "4k"]) for (const a of ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "21:9"]) {
    const s = falSize(res, a) as { width: number; height: number };
    assert.equal(s.width % 16, 0); assert.equal(s.height % 16, 0);
    const area = s.width * s.height; assert.ok(area >= tier[res][0] && area <= tier[res][1], `${res} ${a}: ${s.width}x${s.height}=${area}`);
    const [x, y] = a.split(":").map(Number); assert.ok(Math.abs(s.width / s.height - x / y) < 0.03, `${res} ${a} shape`);
  }
  assert.deepEqual(falSize("4k", "16:9"), { width: 3840, height: 2160 });
});

test("the host's request: safety on, no watermark, by URL; see-through asks PNG; edits default to the picture's own shape", () => {
  assert.deepEqual(falBody({ prompt: "a red vase", resolution: "2k", aspect_ratio: "1:1", num_images: 2 }, null),
    { prompt: "a red vase", image_size: { width: 2048, height: 2048 }, num_images: 2, output_format: "jpeg", enable_safety_checker: true, watermark: false, sync_mode: false });
  const cut = falBody({ prompt: "a bottle", background: "transparent" }, null);
  assert.equal(cut.output_format, "png"); assert.equal(cut.background, "transparent"); assert.deepEqual(cut.image_size, { width: 2048, height: 2048 });
  const edit = falBody({ prompt: "make it night" }, ["https://a", "https://b"]);
  assert.equal(edit.image_size, "auto_2K"); assert.deepEqual(edit.image_urls, ["https://a", "https://b"]); assert.ok(!("background" in edit));
});

test("price: the host's table per picture by size, times the count; credits keep the 50 % margin", async () => {
  const t2i = instrumentById(T2I, ENV, { preview: true })!;
  for (const [res, usd] of Object.entries(SEEDREAM_55_USD)) assert.equal(tableUsd(t2i, { prompt: "x", resolution: res, aspect_ratio: "1:1" }, null), usd);
  assert.equal(tableUnits(t2i, { prompt: "x", num_images: 3 }, null), 3);
  assert.equal(tableUsd(t2i, { prompt: "x", num_images: 3 }, null), 3 * 0.0525, "default 2K");
  const fetchFn: any = async () => { throw new Error("no estimate call: the host has none"); };
  const q = await quoteInstrument({ env: ENV, fetch: fetchFn }, PLANS as any, { endpoint: T2I, params: { prompt: "a vase", resolution: "1k", num_images: 2 } }, async () => new Map(), { preview: true });
  assert.equal(q.options.priced_by, "table"); assert.equal(q.options.usd, 0.06); assert.equal(q.options.units, 2);
  assert.equal(q.credits, instrumentCredits(0.06, PLANS as any, ENV, { inst: t2i, seconds: null }));
  // at least double our cost at the cheapest credit (the 50 % floor)
  const floor = Math.min(...(PLANS as any[]).filter((p) => p.credits > 0 && p.price_usd > 0).map((p) => p.price_usd / p.credits));
  for (const usd of Object.values(SEEDREAM_55_USD)) { const c = instrumentCredits(usd, PLANS as any, ENV, { inst: t2i, seconds: null }); assert.ok(c * floor >= usd * 2 - 1e-9, `${usd}: ${c} credits`); }
  await assert.rejects(quoteInstrument({ env: ENV, fetch: fetchFn }, PLANS as any, { endpoint: T2I, params: { prompt: "x", resolution: "4k", aspect_ratio: "auto" } }, async () => new Map(), { preview: true }),
    (e: any) => e instanceof InstrumentError && e.code === "param_invalid" && /4K needs a shape/.test(e.message));
  const card = publicInstrument(t2i, ENV, PLANS as any);
  assert.equal(card.provider, "ByteDance"); assert.ok(card.price_hint && card.price_hint.per === "image");
});

function fakes(opts: { result?: any; status?: string; resultStatus?: number; png?: boolean } = {}) {
  const calls: any[] = [];
  const fetchFn: any = async (url: string, init: any = {}) => {
    calls.push({ url, method: init.method ?? "GET", headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
    const res = (status: number, body: any, type = "application/json") => ({ ok: status < 300, status, headers: new Headers({ "content-type": type }), text: async () => (typeof body === "string" ? body : JSON.stringify(body)), arrayBuffer: async () => body });
    if (url === `${FAL_QUEUE}/${EDIT}`) return res(200, { request_id: "fr_1", status_url: `${FAL_QUEUE}/bytedance/seedream/requests/fr_1/status`, response_url: `${FAL_QUEUE}/bytedance/seedream/requests/fr_1` });
    if (url === `${FAL_QUEUE}/bytedance/seedream/requests/fr_1/status`) return res(200, { status: opts.status ?? "COMPLETED" });
    if (url === `${FAL_QUEUE}/bytedance/seedream/requests/fr_1`) return res(opts.resultStatus ?? 200, opts.result ?? { images: [{ url: "https://fal.media/a.png" }, { url: "https://fal.media/b.png" }] });
    if (url.startsWith("https://fal.media/")) return res(200, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]), "image/png");
    throw new Error(`unexpected ${url}`);
  };
  const rpc: any[] = [], uploads: any[] = [];
  const sb: any = {
    rpc: async (name: string, args: any) => { rpc.push({ name, args }); return { data: name === "studio_renew" ? true : { ok: true }, error: null }; },
    from: () => ({ select: () => ({ eq: () => ({ in: async () => ({ data: [{ id: IMG, object_key: `${ANN}/${IMG}.jpg`, kind: "image", status: "ready" }], error: null }) }) }) }),
    storage: { from: (bucket: string) => ({
      createSignedUrl: async (key: string) => ({ data: { signedUrl: `https://signed/${bucket}/${key}` }, error: null }),
      upload: async (key: string, bytes: Buffer, o: any) => { uploads.push({ bucket, key, bytes: bytes.length, type: o.contentType }); return { data: { path: key }, error: null }; },
    }) },
  };
  return { calls, fetchFn, rpc, uploads, sb };
}
const job = (params: any) => ({ id: JOB, user_id: ANN, tool: "instrument", lease_token: TOKEN, attempts: 1, credits_reserved: 14, progress: {}, options: { endpoint: EDIT, params, inputs: { image_urls: [IMG] }, usd: 0.105, cost_usd: 0.105, priced_by: "table", units: 2, output: "image" } });

test("an edit runs end to end on the host: our form becomes its request, both pictures stored as JPEG, the reservation charged", async () => {
  const f = fakes();
  const out = await runInstrumentJob(f.sb, { fetch: f.fetchFn, env: ENV, sleep: async () => undefined, toJpeg: async (b) => Buffer.concat([Buffer.from("jpg:"), b]) }, job({ prompt: "make it night", num_images: 2, aspect_ratio: "16:9" }) as any);
  assert.equal(out, "done");
  const submit = f.calls.find((c) => c.url === `${FAL_QUEUE}/${EDIT}`);
  assert.equal(submit.headers.authorization, "Key fal-key");
  assert.deepEqual(submit.body, { prompt: "make it night", image_size: { width: 2720, height: 1536 }, num_images: 2, output_format: "jpeg", enable_safety_checker: true, watermark: false, sync_mode: false, image_urls: [`https://signed/studio-uploads/${ANN}/${IMG}.jpg`] });
  assert.equal(f.uploads.length, 2); assert.ok(f.uploads.every((u) => u.type === "image/jpeg" && /\.jpg$/.test(u.key)));
  const renewed = f.rpc.filter((r) => r.name === "studio_renew").map((r) => r.args.p_progress);
  assert.ok(renewed.some((p) => p.status_url?.endsWith("/requests/fr_1/status") && p.request_id === "fr_1"), "where to ask is kept, so a restart resumes");
  const done = f.rpc.find((r) => r.name === "studio_complete");
  assert.equal(done.args.p_credits_charged, 14); assert.equal(done.args.p_outputs.length, 2);
});

test("a see-through picture is kept as a PNG", async () => {
  const f = fakes();
  assert.equal(await runInstrumentJob(f.sb, { fetch: f.fetchFn, env: ENV, sleep: async () => undefined, toJpeg: async () => { throw new Error("must not flatten"); } }, job({ prompt: "cut out", background: "transparent" }) as any), "done");
  assert.ok(f.uploads.every((u) => u.type === "image/png" && /\.png$/.test(u.key)));
  assert.equal(f.calls.find((c) => c.url === `${FAL_QUEUE}/${EDIT}`).body.output_format, "png");
});

test("a refused or failed request refunds through studio_fail and says why", async () => {
  const blocked = fakes({ resultStatus: 422, result: { detail: [{ type: "content_policy_violation", msg: "flagged" }] } });
  assert.equal(await runInstrumentJob(blocked.sb, { fetch: blocked.fetchFn, env: ENV, sleep: async () => undefined }, job({ prompt: "x" }) as any), "failed");
  assert.equal(blocked.rpc.find((r) => r.name === "studio_fail").args.p_reason, "recast_nsfw");
  const broken = fakes({ status: "ERROR" });
  assert.equal(await runInstrumentJob(broken.sb, { fetch: broken.fetchFn, env: ENV, sleep: async () => undefined }, job({ prompt: "x" }) as any), "failed");
  assert.equal(broken.rpc.find((r) => r.name === "studio_fail").args.p_reason, "recast_failed");
});

test("the cost is booked once per request: a retry that resumes a finished request books nothing more (Dec 4 2026: 3 rows for 1 picture)", async () => {
  resetCostsForTests(); initCosts(() => ({}) as any);
  try {
    // first attempt: the picture is made, then storing it fails (as the PNG did): one row
    const f1 = fakes(); f1.sb.storage = { from: (bucket: string) => ({ createSignedUrl: async (key: string) => ({ data: { signedUrl: `https://signed/${bucket}/${key}` }, error: null }), upload: async () => ({ data: null, error: new Error("mime type image/png is not supported") }) }) };
    const j = job({ prompt: "x" });
    assert.equal(await runInstrumentJob(f1.sb, { fetch: f1.fetchFn, env: ENV, sleep: async () => undefined, toJpeg: async (b) => b }, j as any), "requeued");
    const after1 = bufferedCostsForTests().filter((c: any) => c.job_id === JOB);
    assert.equal(after1.length, 1); assert.equal(after1[0].ref, "fal:fr_1");
    // the retry resumes with the progress the first attempt saved (cost_booked): no second row
    const saved = f1.rpc.filter((r) => r.name === "studio_renew").map((r) => r.args.p_progress).pop();
    assert.equal(saved.cost_booked, "fr_1");
    const f2 = fakes();
    assert.equal(await runInstrumentJob(f2.sb, { fetch: f2.fetchFn, env: ENV, sleep: async () => undefined, toJpeg: async (b) => b }, { ...j, attempts: 2, progress: saved } as any), "done");
    assert.ok(!f2.calls.some((c) => c.url === `${FAL_QUEUE}/${EDIT}`), "not sent again");
    assert.equal(bufferedCostsForTests().filter((c: any) => c.job_id === JOB).length, 1);
  } finally { resetCostsForTests(); }
});
