// One Take: a product's specifications (owner, Dec 17 2026). Cleaning, the real size in metres, the words the director
// and the worker get, a spec sheet read (refusals before any model call), and the layout's product taking its real size.
// No model, engine or database is called.
import test from "node:test";
import assert from "node:assert/strict";
import { cleanSpecs, forgetSheetReads, hasSpecs, readSpecSheet, sizeMetres, specsWords, SPECS_RULE } from "../src/studio-adstudio-specs.js";
import { realSize, writeAdFilm, forgetAdBriefs, type AdBrief } from "../src/studio-adstudio.js";
import { specsOfRow } from "../src/studio-adstudio-routes.js";

const ENV = { STUDIO_ADSTUDIO_ENABLED: "true", ANTHROPIC_API_KEY: "a", STUDIO_ANIME_DIRECTOR: "claude" };
const claude = (o: unknown) => new Response(JSON.stringify({ model: "m", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(o) }], usage: {} }), { status: 200 });
const CAN = { size: { h: 12.2, w: 6.6, unit: "cm" }, weight: "355 ml", material: "matte aluminium can", inside: "pale pink sparkling drink, fine bubbles, light foam when poured", opens: "ring-pull tab", label: "BLOOM sparkling energy raspberry lemon", never: "never shown with alcohol" };

test("specs are cleaned: unknown fields dropped, texts trimmed, sizes only as real numbers in a known unit", () => {
  const s = cleanSpecs({ ...CAN, size: { h: "12.2", w: -3, d: "x", unit: "furlong" }, colour_secret: "drop me", notes: "  a\n  note  " });
  assert.deepEqual(s.size, { h: 12.2, unit: "cm" }); assert.equal(s.notes, "a\n note"); assert.equal((s as any).colour_secret, undefined);
  assert.equal(hasSpecs(cleanSpecs({})), false); assert.equal(cleanSpecs({ size: { h: 9000, unit: "cm" } }).size, undefined, "a 90 m product is a typo");
  assert.ok(cleanSpecs({ label: "x".repeat(900) }).label!.length <= 300);
});

test("the real size in metres: width and depth fall back on each other; inches and millimetres converted; no height, no size", () => {
  assert.deepEqual(sizeMetres(cleanSpecs(CAN)), [0.066, 0.122, 0.066]);
  assert.deepEqual(sizeMetres(cleanSpecs({ size: { h: 8, w: 3, d: 2, unit: "in" } })), [0.076, 0.203, 0.051]);
  assert.deepEqual(sizeMetres(cleanSpecs({ size: { h: 180, unit: "mm" } })), [0.072, 0.18, 0.072]);
  assert.equal(sizeMetres(cleanSpecs({ size: { w: 6, unit: "cm" } })), null);
});

test("the words the director and the worker get: every field as a plain fact", () => {
  const w = specsWords(cleanSpecs(CAN));
  assert.match(w, /real size: 12\.2 cm tall, 6\.6 cm wide/); assert.match(w, /inside, and how it looks when it comes out: pale pink sparkling drink/); assert.match(w, /how it opens or is used: ring-pull tab/);
  assert.match(w, /the words on it, exactly: "BLOOM sparkling energy raspberry lemon"/); assert.match(w, /never show: never shown with alcohol/);
  assert.equal(specsWords(null), ""); assert.deepEqual(specsOfRow({ probe: {} }), {});
  assert.deepEqual(specsOfRow({ probe: { specs: cleanSpecs(CAN) } }).size, [0.066, 0.122, 0.066]);
});

test("the layout's product parts take the real sizes, in order, standing where they were put", () => {
  const set = { parts: [{ kind: "block", label: "ledge", at: [0, 0, 0], size: [3, 1, 0.5] }, { kind: "cylinder", label: "product", at: [0.2, 1, 0], size: [0.1, 0.3, 0.1] }] };
  realSize(set, [{ id: "p", name: "can", facts: "", size: [0.066, 0.122, 0.066] }]);
  assert.deepEqual(set.parts[1].size, [0.066, 0.122, 0.066]); assert.deepEqual(set.parts[1].at, [0.2, 1, 0]); assert.deepEqual(set.parts[0].size, [3, 1, 0.5]);
  realSize(set, [{ id: "p", name: "can", facts: "" }]); assert.deepEqual(set.parts[1].size, [0.066, 0.122, 0.066], "no size: left as it is");
});

test("a spec sheet: only a PDF or a picture, not too big, not too often; read into cleaned specs; nothing read is refused", async () => {
  forgetSheetReads();
  const kinds: string[] = []; let asked = 0; const d = { env: ENV, fetch: (async (_u: string, init: any) => { asked++; kinds.push(JSON.parse(init.body).messages[0].content[0].type); return claude({ ...CAN, size: { h: 12.2, w: 6.6, d: null, unit: "cm" }, colours: "", notes: "" }); }) as any, log: () => undefined };
  await assert.rejects(readSpecSheet(d, "u", { type: "text/plain", data: "eA==" }), (e: any) => e.code === "specs_file" && e.status === 400);
  await assert.rejects(readSpecSheet(d, "u", { type: "application/pdf", data: "x".repeat(5_000_000) }), (e: any) => e.code === "specs_file");
  assert.equal(asked, 0);
  const s = await readSpecSheet(d, "u", { type: "application/pdf", data: "JVBERi0=" });
  assert.equal(kinds[0], "document"); assert.equal(s.opens, "ring-pull tab"); assert.deepEqual(s.size, { h: 12.2, w: 6.6, unit: "cm" }); assert.equal(s.colours, undefined);
  await assert.rejects(readSpecSheet({ ...d, fetch: (async () => claude({ size: { h: null, w: null, d: null, unit: "cm" }, weight: "", material: "", inside: "", opens: "", label: "", colours: "", never: "", notes: "" })) as any }, "u2", { type: "image/png", data: "iVBO" }), (e: any) => e.code === "specs_empty" && e.status === 422);
  for (let i = 0; i < 20; i++) await readSpecSheet(d, "u3", { type: "image/jpeg", data: "/9j/" }).catch(() => undefined);
  await assert.rejects(readSpecSheet(d, "u3", { type: "image/jpeg", data: "/9j/" }), (e: any) => e.code === "specs_many" && e.status === 429);
});

test("a brief with specs: the director hears them and the rule to keep them", async () => {
  forgetAdBriefs();
  const asked: string[] = [];
  const brief: AdBrief = { format: "launch_film", seconds: 30, shape: "9:16", look: "handheld", voice_over: false, brand: { name: "Volt", line: "" }, idea: "The can on a rooftop at sunset",
    people: [], products: [{ id: "p1", name: "the can", facts: "drink; colour: pink", specs: specsWords(cleanSpecs(CAN)), size: [0.066, 0.122, 0.066] }] };
  await writeAdFilm({ env: ENV, fetch: (async (_u: string, init: any) => { asked.push(JSON.parse(init.body).messages.at(-1).content); return claude({}); }) as any, log: () => undefined }, "u-specs", brief).catch(() => undefined);
  assert.match(asked[0], /specs: real size: 12\.2 cm tall/); assert.ok(asked[0].includes(SPECS_RULE));
});
