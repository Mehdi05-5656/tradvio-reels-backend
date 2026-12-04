import test from "node:test";
import assert from "node:assert/strict";
import { cloneChoice, quote } from "../src/studio.js";
import { clonePrompt } from "../src/studio-recast.js";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const video = { kind: "video", probe: { duration: 10 } };

test("clone: 1-8 of the person's pictures with a role each, and their scene words; no character needed", () => {
  const c = cloneChoice({ clone: { refs: [{ asset_id: A, role: "person" }, { asset_id: B, role: "product", note: " blue  tumbler " }, { asset_id: C, role: "weird" }], scene: "  on a  beach " } });
  assert.deepEqual(c, { clone: { refs: [{ asset_id: A, role: "person", note: null }, { asset_id: B, role: "product", note: "blue tumbler" }, { asset_id: C, role: "other", note: null }], scene: "on a beach" } });
  assert.equal(cloneChoice({}), null);
  assert.throws(() => cloneChoice({ clone: { refs: [] } }), (e: any) => e.code === "clone_refs_required");
  assert.throws(() => cloneChoice({ clone: { refs: Array.from({ length: 9 }, () => ({ asset_id: A, role: "person" })) } }), (e: any) => e.code === "clone_too_many");
  assert.throws(() => cloneChoice({ clone: { refs: [{ asset_id: "x", role: "person" }] } }), (e: any) => e.code === "clone_ref_invalid");
});

test("motion transfer (recast) and object swap (swap) quote a clone like any run of theirs, and keep the clone on the job", () => {
  const o = { model: "light", clone: { refs: [{ asset_id: A, role: "person" }, { asset_id: B, role: "place" }], scene: "at night" } };
  const r = quote("recast", o, video);
  assert.equal(r.options.clone.refs.length, 2); assert.equal(r.options.clone.scene, "at night"); assert.ok(r.credits > 0);
  assert.ok(!("character" in r.options) || r.options.character == null);
  const s = quote("swap", { ...o, model: "light" }, video);
  assert.equal(s.options.clone.refs[1].role, "place"); assert.equal(s.credits, r.credits, "same rates as Recast");
  assert.throws(() => quote("recast", { model: "light" }, video), (e: any) => e.code === "character_required", "without a clone a character is still needed");
});

test("the renderer's words: what each picture is; motion transfer keeps only the motion, object swap only changes what is shown", () => {
  const clone = { refs: [{ role: "person" }, { role: "outfit", note: "red trench coat" }, { role: "product" }], scene: "A rainy Tokyo street at night." };
  const m = clonePrompt("recast", clone);
  assert.match(m, /reference image 1 is a person; reference image 2 is an outfit \(red trench coat\); reference image 3 is a product/);
  assert.match(m, /exact motion, camera movement, framing and timing/); assert.match(m, /New scene: A rainy Tokyo street at night\./); assert.match(m, /same labels and colours/);
  const w = clonePrompt("swap", { refs: [{ role: "product" }], scene: "" });
  assert.match(w, /^Change only what the references show: reference image 1 is a product\./); assert.match(w, /Everything else stays exactly as filmed/);
  assert.match(clonePrompt("recast", { refs: [{ role: "person" }] }), /Keep a setting that fits the motion/);
});

test("motion control and Kling 2.5 Turbo have a table price (the platform gives no estimate for them; Dec 4 2026)", async () => {
  const { listPrice } = await import("../src/studio-instruments.js");
  assert.equal(listPrice("kling-video/v3/motion-control/std")?.usd, 0.092);
  assert.equal(listPrice("kling-video/v3/motion-control/pro")?.usd, 0.1189);
  assert.equal(listPrice("kling-video/motion-control/std")?.usd, 0.0523);
  assert.equal(listPrice("kling-video/v2.5-turbo/pro/text-to-video")?.usd, 0.0525);
  assert.equal(listPrice("kling-video/v2.5-turbo/standard/image-to-video")?.usd, 0.0315);
});
