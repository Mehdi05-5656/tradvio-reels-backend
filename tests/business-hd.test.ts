// A plan that sells 1080p HD clips must be allowed to make them (Dec 26 2026: Business sold it and was refused).
import test from "node:test";
import assert from "node:assert/strict";
import { hdAllowed } from "../src/studio-quality.js";
import { businessPlan } from "../src/studio-business.js";
test("Business sells 1080p HD clips, and the server lets it make them; Starter still cannot", () => {
  const p = businessPlan(10000);
  assert.equal(p.hd_clips, true);
  for (const id of ["creator", "studio", p.id]) assert.equal(hdAllowed({ plan_id: id }), true, id);
  assert.equal(hdAllowed({ plan_id: "starter" }), false); assert.equal(hdAllowed({ plan_id: null }), false);
});
