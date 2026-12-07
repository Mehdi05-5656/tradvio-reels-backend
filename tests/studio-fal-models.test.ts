import test from "node:test";
import assert from "node:assert/strict";
import { falCheck, falFamily, falRequest } from "../src/studio-fal.js";
import { allInstruments, listPrice, tableUsd } from "../src/studio-instruments.js";

test("each new model on the second host gets its own request (Dec 6 2026 first batch)", () => {
  assert.equal(falFamily("fal-ai/nano-banana-pro/edit"), "nanoBananaPro");
  assert.equal(falFamily("openai/gpt-image-2.6/sunburst/text-to-image"), "gptImage26");
  assert.equal(falFamily("fal-ai/veo3.1/lite/image-to-video"), "veo31");
  assert.equal(falFamily("google/gemini-omni-flash/v1.2/text-to-video"), "omniFlash");
  assert.equal(falFamily("something/else"), null);

  const nb = falRequest("fal-ai/nano-banana-pro/edit", { prompt: "on a beach", resolution: "2k", num_images: 9 }, { image_urls: ["https://a"] });
  assert.deepEqual([nb.resolution, nb.aspect_ratio, nb.num_images, nb.image_urls], ["2K", "auto", 4, ["https://a"]]);

  const g = falRequest("openai/gpt-image-2.6/sunburst/text-to-image", { prompt: "poster", aspect_ratio: "3:4", background: "transparent" }, {});
  assert.deepEqual([g.image_size, g.quality, g.output_format, g.background], ["portrait_4_3", "high", "png", "transparent"]);

  const v = falRequest("fal-ai/veo3.1/fast/image-to-video", { prompt: "go", duration: 6 }, { image_url: ["https://p"] });
  assert.deepEqual([v.duration, v.resolution, v.generate_audio, v.aspect_ratio, v.image_url], ["6s", "720p", true, "auto", "https://p"]);
  assert.equal(falRequest("fal-ai/veo3.1/lite", { prompt: "x", duration: 5 }, {}).duration, "8s", "only 4, 6 or 8 s; anything else is 8");

  const o = falRequest("google/gemini-omni-flash/v1.2/image-to-video", { prompt: "x", duration: 30 }, { image_url: ["https://a"], end_image_url: ["https://b"] });
  assert.deepEqual([o.duration, o.image_url, o.end_image_url], [10, "https://a", "https://b"]);
});

test("settings the host cannot take are refused before charging", () => {
  assert.throws(() => falCheck("fal-ai/veo3.1/lite", { resolution: "4k" }, false), /4K is not offered/);
  assert.throws(() => falCheck("openai/gpt-image-2.6/sunburst/text-to-image", { aspect_ratio: "21:9" }, false), /aspect_ratio/);
  assert.doesNotThrow(() => falCheck("fal-ai/veo3.1/fast", { resolution: "4k" }, false));
});

test("prices: per picture by size or quality, per second by size; every new model is priced and named for what it is", () => {
  const fal = allInstruments().filter((m) => (m as any).host === "fal");
  assert.equal(fal.length, 12);
  for (const m of fal) assert.ok(listPrice(m.api_path ?? m.id), `${m.id} has a price`);
  const by = (id: string) => fal.find((m) => m.id === id)!;
  assert.equal(tableUsd(by("fal-ai/nano-banana-pro"), { resolution: "4K", num_images: 2 }, null), 0.6);
  assert.equal(tableUsd(by("openai/gpt-image-2.6/sunburst/text-to-image"), { quality: "medium" }, null), 0.08);
  assert.equal(tableUsd(by("fal-ai/veo3.1/fast"), { duration: 8, resolution: "720p" }, null), 1.2);
  assert.ok(Math.abs(tableUsd(by("fal-ai/veo3.1/lite/image-to-video"), { duration: 6, resolution: "1080p" }, null)! - 0.48) < 1e-9);
  assert.ok(Math.abs(tableUsd(by("google/gemini-omni-flash/v1.2/text-to-video"), { duration: 8, resolution: "720p" }, null)! - 0.68) < 1e-9);
  // owner rule Dec 6 2026: the model's own name and maker, never "Clone8 ..." for a model we did not make
  for (const m of allInstruments()) if (/^Clone8 (Halo|Audio)$/.test(m.family)) assert.fail(`${m.id} still reads ${m.family}`);
  assert.ok(allInstruments().some((m) => m.family === "MAGI-2" && m.provider === "Sand AI"));
  assert.deepEqual([...new Set(fal.map((m) => m.provider))].sort(), ["ByteDance", "Google", "OpenAI"]);
});
