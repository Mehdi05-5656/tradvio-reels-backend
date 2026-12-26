import test from "node:test";
import assert from "node:assert/strict";
import { stretchSlots, stretchTurn } from "../src/studio-youtube.js";

const tickOn = () => new Promise((r) => setTimeout(r, 5));
test("stretches take turns: never more than the slots at once, first come first served, all done", async () => {
  const env = { STUDIO_YT_STRETCH_SLOTS: "2" }; let now = 0, most = 0; const order: number[] = [];
  await Promise.all([1, 2, 3, 4, 5, 6].map((n) => stretchTurn(env, undefined, async () => { order.push(n); most = Math.max(most, ++now); await tickOn(); now--; })));
  assert.equal(most, 2); assert.deepEqual(order, [1, 2, 3, 4, 5, 6]);
});
test("a failed stretch gives its place back, and a run that stopped leaves the line without taking one", async () => {
  const env = { STUDIO_YT_STRETCH_SLOTS: "1" }; let free = () => {}; let ran = false;
  const first = stretchTurn(env, undefined, () => new Promise<void>((_, no) => { free = () => no(new Error("refused")); }));
  const ac = new AbortController();
  const waiting = stretchTurn(env, ac.signal, async () => { ran = true; });
  const last = stretchTurn(env, undefined, async () => "ok");
  ac.abort();
  await assert.rejects(waiting, (e: any) => e.code === "link_stopped");
  free(); await assert.rejects(first, /refused/);
  assert.equal(await last, "ok"); assert.equal(ran, false);
  assert.equal(await stretchTurn(env, undefined, async () => "again"), "again");
  await assert.rejects(stretchTurn(env, ac.signal, async () => { ran = true; }), (e: any) => e.code === "link_stopped"); assert.equal(ran, false);
});
test("four at once unless set to something sensible", () => {
  assert.equal(stretchSlots({}), 4); assert.equal(stretchSlots({ STUDIO_YT_STRETCH_SLOTS: "0" }), 4); assert.equal(stretchSlots({ STUDIO_YT_STRETCH_SLOTS: "6" }), 6);
});
