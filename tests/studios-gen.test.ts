import test from "node:test";
import assert from "node:assert/strict";
import { ENGINES, engineFor, genBody, genPrompt, quoteGen, sendFps, GenError } from "../src/studios-gen.js";
import { PLANS } from "../src/studio.js";
import { creditValueFloor } from "../src/studio-pricing.js";

test("each op goes to the engine the bake-off picked", () => {
  assert.equal(engineFor("brush"), "kling_40");                   // Dec 2 2026: sharper and smoother than O3
  assert.equal(engineFor("remove"), "kling_40");
  assert.equal(engineFor("swap", "standard", true), "kling_o3");  // reference pictures: only O3 takes them
  assert.equal(engineFor("swap", "fast"), "kling_flash");
  assert.equal(engineFor("relight"), "kling_40");
  assert.equal(engineFor("relight", "fast"), "kling_40"); // Flash did not relight
  assert.equal(engineFor("camera"), "seedance"); // camera R&D round 2
  assert.equal(engineFor("angle"), "seedance");
  assert.equal(engineFor("extend"), null);
});

test("our cost matches the rates measured in the bake-off", () => {
  assert.ok(Math.abs(ENGINES.kling_o3.usd(5, "720p") - 0.4725) < 1e-9);
  assert.ok(Math.abs(ENGINES.kling_40.usd(5, "720p") - 0.772) < 1e-9);
  assert.ok(Math.abs(ENGINES.kling_flash.usd(5, "720p") - 0.63) < 1e-9);
  assert.ok(Math.abs(ENGINES.wan_vace.usd(81 / 16, "720p") - (0.405 + 0.03)) < 0.01);
});

test("every quote keeps at least 50 % margin at the cheapest credit", () => {
  const floor = creditValueFloor(PLANS);
  for (const op of ["brush", "swap", "location", "relight", "remove", "restyle"] as const)
    for (const speed of ["standard", "fast"] as const)
      for (const res of ["720p", "1080p"] as const)
        for (const s of [3, 4.4, 7.5, 15]) {
          const q = quoteGen(op, s, PLANS, { res, speed });
          assert.ok(q.credits * floor * 0.5 >= q.usd - 1e-9, `${op} ${speed} ${res} ${s}s: ${q.credits} credits for $${q.usd}`);
        }
});

test("a quote says when a range is billed as whole seconds, and refuses ranges out of bounds", () => {
  const q = quoteGen("brush", 4.4, PLANS);
  assert.equal(q.engine, "kling_40");
  assert.equal(q.billed_note, "billed as 5 s"); // Kling 4.0 bills whole seconds up
  assert.equal(quoteGen("brush", 4.4, PLANS, { refs: true }).billed_note, "billed as 5 s"); // O3: 4.4 s is sent as 4.71 s so it covers all of it
  assert.equal(quoteGen("brush", 5, PLANS).billed_note, null);
  assert.equal(quoteGen("relight", 4.4, PLANS).billed_note, "billed as 5 s");
  assert.equal(quoteGen("swap", 5, PLANS, { res: "1080p", speed: "fast" }).res, "720p"); // Flash is 720p only
  assert.throws(() => quoteGen("brush", 2, PLANS), (e: any) => e instanceof GenError && e.code === "too_short");
  assert.throws(() => quoteGen("brush", 31, PLANS), (e: any) => e.code === "too_long"); // Kling 4.0 takes up to 30 s (O3: 15)
  assert.throws(() => quoteGen("extend", 5, PLANS), (e: any) => e.code === "op_unavailable");
});

test("request bodies have the shape each engine accepts; ranges go at 24-30 fps", () => {
  const p = genPrompt("swap", "the brown bottle with a red soda can", true);
  assert.match(p, /^Replace: the brown bottle with a red soda can\. Keep everything else exactly the same: .* any text on screen\.$/);
  assert.deepEqual(genBody("kling_o3", "https://x/a.mp4", p, { seconds: 5, res: "720p" }), { prompt: p, video_urls: ["https://x/a.mp4"], mode: "std" });
  assert.deepEqual(genBody("kling_40", "u", p, { seconds: 4.2, res: "1080p" }), { prompt: p, video_url: "u", duration: 5, resolution: "1080p", aspect_ratio: "adaptive" });
  assert.equal((genBody("wan_vace", "u", p, { seconds: 5.06, res: "720p" }, { mask_url: "m" }) as any).num_frames, 81);
  assert.equal(sendFps(16), 24); assert.equal(sendFps(60), 30); assert.equal(sendFps(25), 25); assert.equal(sendFps(null), 30);
});

test("a short shot from a split edit is priced at the engine's minimum, padded; a camera move is not padded", () => {
  const q = quoteGen("swap", 1.2, PLANS, { pad: true });
  assert.equal(q.billed_note, "billed as 3 s"); assert.equal(q.usd, 0.4632); // Kling 4.0, 3 s
  assert.throws(() => quoteGen("swap", 1.2, PLANS), (e: any) => e.code === "too_short");
  assert.throws(() => quoteGen("swap", 0.2, PLANS, { pad: true }), (e: any) => e.code === "too_short");
  assert.throws(() => quoteGen("camera", 2, PLANS, { pad: true }), (e: any) => e.code === "too_short");
});

test("Kling O3 ranges are sent padded to its 8k+1 frames, so the take covers the whole range (Seoul film, Dec 1 2026)", async () => {
  const { klingO3Send } = await import("../src/studios-gen.js");
  assert.equal(Math.round(klingO3Send(3.875) * 24), 97);   // came back 89 frames (3.709 s) when sent as 93
  assert.equal(klingO3Send(5), 5);                          // 120 frames: Kling rounds up to 121 itself, no padding
  assert.equal(klingO3Send(3), 3);                          // 72 frames: Kling gives back 73
  for (const s of [3, 3.4, 3.667, 3.875, 4.375, 4.792, 7.3, 12]) assert.ok(klingO3Send(s) >= s - 1e-9 && klingO3Send(s) - s < 8 / 24 + 1e-9, String(s));
  // the price is on what is sent, rounded to the second as before
  assert.equal(quoteGen("swap", 3.875, PLANS, { refs: true }).credits, 47); // O3 (reference pictures)
  assert.equal(quoteGen("swap", 5, PLANS, { refs: true }).credits, 59);
});
