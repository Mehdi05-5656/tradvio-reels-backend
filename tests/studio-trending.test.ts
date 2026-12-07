import test from "node:test";
import assert from "node:assert/strict";
import { pageOf, rankPages } from "../src/studio-trending.js";

test("trending: jobs map to the feature people see (live vs clipping, drama, images, remake)", () => {
  assert.equal(pageOf({ tool: "clips", user_id: "a", platform: "twitch" }), "live");
  assert.equal(pageOf({ tool: "clips", user_id: "a", platform: "youtube" }), "clips");
  assert.equal(pageOf({ tool: "instrument", user_id: "a", endpoint: "clone8/drama" }), "cliffhanger");
  assert.equal(pageOf({ tool: "instrument", user_id: "a", endpoint: "bytedance/seedream/v5.5/text-to-image" }), "image");
  assert.equal(pageOf({ tool: "instrument", user_id: "a", endpoint: "bytedance/seedance-2.0/reference-to-video" }), "instruments");
  assert.equal(pageOf({ tool: "swap", user_id: "a" }), "remake");
  assert.equal(pageOf({ tool: "publish", user_id: "a" }), null);
});

test("trending: ranked by different people, not by runs (one heavy user does not lead)", () => {
  const rows = [
    ...Array.from({ length: 50 }, () => ({ tool: "instrument", user_id: "owner", endpoint: "clone8/drama" })),
    { tool: "clips", user_id: "a", platform: "youtube" }, { tool: "clips", user_id: "b", platform: "youtube" }, { tool: "clips", user_id: "c", platform: "youtube" },
    { tool: "kage_motion", user_id: "a" }, { tool: "kage_motion", user_id: "b" },
  ];
  assert.deepEqual(rankPages(rows), ["clips", "stories", "cliffhanger"]);
});
