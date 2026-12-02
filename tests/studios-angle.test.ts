import test from "node:test";
import assert from "node:assert/strict";
import { ANGLE_VIEWS, anglePrompt, parseAngleAsk } from "../src/studios-angle.js";
import { engineFor, genBody, genPrompt, quoteGen } from "../src/studios-gen.js";
import { ONE_SHOT_OPS } from "../src/studios-gen-run.js";
import { PLANS } from "../src/studio.js";

test("Change angle has Higgsfield's 16 views, each a distinct camera position", () => {
  assert.equal(ANGLE_VIEWS.length, 16);
  assert.equal(new Set(ANGLE_VIEWS.map((v) => v.id)).size, 16);
  assert.equal(new Set(ANGLE_VIEWS.map((v) => `${v.az}/${v.el}`)).size, 16);
});

test("a grid ask names the view and the shot size; other words pass through", () => {
  assert.deepEqual(parseAngleAsk("profileleft:close").size, "close");
  assert.equal(parseAngleAsk("profileleft:close").view?.name, "Profile left");
  assert.equal(parseAngleAsk("back").size, "default");
  assert.equal(parseAngleAsk("from the doorway behind her").view, null);
  const p = anglePrompt("34left:close", false);
  assert.match(p, /45 degrees to the person's left side/);
  assert.match(p, /close-up/);
  assert.match(p, /lip movements, mouth shapes/);
  assert.doesNotMatch(p, /first frame/); // never pinned to the old view
  assert.match(anglePrompt("from the doorway behind her", true), /The new camera position: from the doorway behind her\. .*text on screen stays/);
});

test("Change angle runs on Seedance as one shot, priced like Move camera, without the original first frame", () => {
  assert.equal(engineFor("angle"), "seedance");
  assert.ok(ONE_SHOT_OPS.has("angle"));
  const q = quoteGen("angle", 4, PLANS);
  assert.equal(q.res, "480p"); assert.equal(q.credits, quoteGen("camera", 4, PLANS).credits);
  assert.throws(() => quoteGen("angle", 2, PLANS, { pad: true }), /at least 4/);
  assert.equal(genPrompt("angle", "low", false), anglePrompt("low", false));
  assert.equal(genBody("seedance", "https://v", "P", q).image_urls, undefined);
});
