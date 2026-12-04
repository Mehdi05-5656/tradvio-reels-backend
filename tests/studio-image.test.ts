import test from "node:test";
import assert from "node:assert/strict";
import { cleanPrompt, describePicture, imageStudioOn, polishPrompt, PROMPT_MODEL, ImagePromptError } from "../src/studio-image.js";
import { falBody } from "../src/studio-fal.js";

const ENV = { HIGGSFIELD_API_KEY: "id:secret", STUDIO_INSTRUMENTS_ENABLED: "true", FAL_KEY: "k", ANTHROPIC_API_KEY: "a" };
const claudeReply = (prompt: string) => async (_url: string, init: any) => ({ ok: true, status: 200, json: async () => ({ model: PROMPT_MODEL, content: [{ type: "text", text: JSON.stringify({ prompt }) }], usage: { input_tokens: 300, output_tokens: 80 }, _sent: JSON.parse(init.body) }) }) as any;

test("the page is on with its model: admins while it is a preview or admins-only, everyone once it is open", () => {
  assert.equal(imageStudioOn(ENV, false), false, "a preview: customers wait");
  assert.equal(imageStudioOn(ENV, true), true);
  assert.equal(imageStudioOn({ ...ENV, STUDIO_INSTRUMENTS_PREVIEW_OPEN: "true" }, false), true);
  assert.equal(imageStudioOn({ ...ENV, STUDIO_INSTRUMENTS_PREVIEW_OPEN: "true", STUDIO_INSTRUMENTS_ADMIN_ONLY: "bytedance/seedream/v5.5/text-to-image,bytedance/seedream/v5.5/edit" }, false), false);
  assert.equal(imageStudioOn({ ...ENV, FAL_KEY: "" }, true), false, "no host key: off");
});

test("polish: Haiku with the person's words and whether they edit references; the answer is cleaned and capped", async () => {
  let sent: any = null;
  const fetchFn: any = async (url: string, init: any) => { sent = JSON.parse(init.body); return claudeReply('"A matte black ceramic tumbler on a pale stone plinth, soft window light from the left."')(url, init); };
  const out = await polishPrompt({ env: ENV, fetch: fetchFn }, "black tumbler product shot", { references: 2 });
  assert.equal(out, "A matte black ceramic tumbler on a pale stone plinth, soft window light from the left.");
  assert.equal(sent.model, PROMPT_MODEL); assert.match(sent.messages[0].content, /editing 2 reference pictures/); assert.match(sent.messages[0].content, /black tumbler product shot/);
  await assert.rejects(polishPrompt({ env: ENV, fetch: fetchFn }, "   "), (e: any) => e instanceof ImagePromptError && e.code === "prompt_required");
});

test("describe: the picture goes to the model by its signed link; an empty answer is an error, not a blank prompt", async () => {
  let sent: any = null;
  const fetchFn: any = async (url: string, init: any) => { sent = JSON.parse(init.body); return claudeReply("A golden-hour loft with a curved cream sofa and a brass chandelier.")(url, init); };
  assert.equal(await describePicture({ env: ENV, fetch: fetchFn }, "https://signed/x.png"), "A golden-hour loft with a curved cream sofa and a brass chandelier.");
  assert.deepEqual(sent.messages[0].content[0], { type: "image", source: { type: "url", url: "https://signed/x.png" } });
  assert.throws(() => cleanPrompt("  ", ""), (e: any) => e.code === "prompt_failed");
  assert.equal(cleanPrompt("", "their words"), "their words");
  assert.equal(cleanPrompt("x".repeat(3000), "").length, 2000);
});

test("up to 6 pictures a request (the host's most)", () => {
  assert.equal(falBody({ prompt: "x", num_images: 6 }, null).num_images, 6);
  assert.equal(falBody({ prompt: "x", num_images: 9 }, null).num_images, 6);
});
