// One Take: a reference ad the person drops in (owner, Dec 17 2026). Its read (stills to a vision model, kept on the
// asset), the refusals before anything is paid, and what the director is told. No model, engine or database is called.
import test from "node:test";
import assert from "node:assert/strict";
import { readAdReference, referenceFrom, referenceWords, REF_READER, REF_LIMITS } from "../src/studio-adstudio-reference.js";
import { writeAdFilm, forgetAdBriefs, type AdBrief } from "../src/studio-adstudio.js";

const ENV = { STUDIO_ADSTUDIO_ENABLED: "true", ANTHROPIC_API_KEY: "a", STUDIO_ANIME_DIRECTOR: "claude" };
const ID = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const READ = { camera: "Low and fast toward the can, then a half circle at label height", pace: "One continuous rush", framing: "Wide to tight close-up, product centred", light: "Neon at night on wet street", place: "A city street after rain", action: "A hand lifts the can", mood: "Loud street energy", summary: "A low night rush down a wet neon street to the product." };
const claude = (o: unknown) => new Response(JSON.stringify({ model: "m", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(o) }], usage: {} }), { status: 200 });
/** a stand-in library: one asset, its file, and what was written back */
function lib(row: any, bytes = Buffer.from("x")) {
  const writes: any[] = [];
  const sb: any = {
    from: () => { const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: row, error: null }), update: (v: any) => { writes.push(v); return q; } }; return q; },
    storage: { from: () => ({ download: async () => ({ data: new Blob([bytes]), error: null }) }) },
  };
  return { sb, writes };
}

test("a reference read: trimmed fields; nothing usable is null; the reader never names brands, words or faces", () => {
  const r = referenceFrom({ ...READ, camera: "  x ".repeat(200) }, "video", 12, 3)!;
  assert.ok(r.camera.length <= REF_LIMITS.field); assert.equal(r.cuts, 3); assert.equal(r.kind, "video");
  assert.equal(referenceFrom({ summary: "" }, "image", null, 0), null);
  assert.match(REF_READER, /Never name or describe the brand/); assert.match(REF_READER, /what any person looks like/);
});

test("the director is told to film ours in the reference's language, never its brand, words or people; one take either way", () => {
  const w = referenceWords({ kind: "video", seconds: 20, cuts: 7, ...READ });
  assert.match(w, /Film OUR product in its visual language/); assert.match(w, /Never copy its brand, its product, its logos, any words on it, or its people/);
  assert.match(w, /It has 7 cuts; ours is ONE continuous take/); assert.match(w, /Camera: Low and fast/); assert.match(w, /their words win/);
  assert.match(referenceWords({ kind: "image", seconds: null, cuts: 0, ...READ }), /single picture/);
});

test("a reference is refused with a reason before any model is asked: not theirs, not ready, too long", async () => {
  let asked = 0; const d = { env: ENV, fetch: (async () => { asked++; return claude(READ); }) as any, log: () => undefined };
  await assert.rejects(readAdReference(lib(null).sb, d, "u", "nope"), (e: any) => e.code === "film_reference" && e.status === 400);
  await assert.rejects(readAdReference(lib(null).sb, d, "u", ID), (e: any) => e.code === "film_reference" && e.status === 409);
  await assert.rejects(readAdReference(lib({ id: ID, kind: "audio", status: "ready", object_key: "k" }).sb, d, "u", ID), (e: any) => e.status === 409);
  await assert.rejects(readAdReference(lib({ id: ID, kind: "video", status: "ready", object_key: "k.mp4" }).sb, { ...d, probe: async () => 600, cuts: async () => [], stills: async () => ["s"] }, "u", ID), (e: any) => e.status === 422 && /600 seconds/.test(e.message));
  assert.equal(asked, 0);
});

test("a video reference: stills across it to the model, the read kept on the asset; read again it costs nothing", async () => {
  const bodies: any[] = []; const d = { env: ENV, fetch: (async (_u: string, init: any) => { bodies.push(JSON.parse(init.body)); return claude(READ); }) as any, log: () => undefined, probe: async () => 14.2, cuts: async () => [3, 7], stills: async (_f: string, _s: number, n: number) => Array.from({ length: n }, () => "c3RpbGw=") };
  const { sb, writes } = lib({ id: ID, kind: "video", status: "ready", object_key: "u/ref.mp4", probe: { duration: 14.2 } });
  const r = await readAdReference(sb, d, "u", ID);
  assert.equal(r.asset_id, ID); assert.equal(r.cuts, 2); assert.equal(r.seconds, 14.2); assert.equal(r.summary, READ.summary);
  const content = bodies[0].messages[0].content; assert.equal(content.filter((c: any) => c.type === "image").length, REF_LIMITS.stills); assert.match(content.at(-1).text, /14\.2 s ad with 2 cuts/);
  assert.equal(writes[0].probe.duration, 14.2, "the asset's own probe is kept"); assert.equal(writes[0].probe.adref.summary, READ.summary);
  const again = await readAdReference(lib({ id: ID, kind: "video", status: "ready", object_key: "u/ref.mp4", probe: writes[0].probe }).sb, { ...d, fetch: (async () => { throw new Error("no second read"); }) as any }, "u", ID);
  assert.equal(again.camera, READ.camera);
});

test("a storyboard with a reference: the director hears it, and the storyboard keeps what it was asked to look like", async () => {
  forgetAdBriefs();
  const asked: string[] = [];
  const brief: AdBrief = { format: "launch_film", seconds: 30, shape: "9:16", look: "handheld", voice_over: false, brand: { name: "Northside", line: "" }, idea: "My bottle, like this ad", people: [], products: [],
    reference: { asset_id: ID, kind: "video", seconds: 14, cuts: 2, ...READ } };
  await writeAdFilm({ env: ENV, fetch: (async (_u: string, init: any) => { asked.push(JSON.parse(init.body).messages.at(-1).content); return claude({}); }) as any, log: () => undefined }, "u-ref", brief).catch(() => undefined);
  assert.ok(asked.length > 0); assert.match(asked[0], /THE REFERENCE\./); assert.match(asked[0], /Light: Neon at night on wet street/);
});
