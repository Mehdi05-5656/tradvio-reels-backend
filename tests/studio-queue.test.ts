import test from "node:test";
import assert from "node:assert/strict";
import { Gate, FAST_LANE_STREAK, niceFor, inCutter, cutGate, resetCutGate, longReadGate, resetLongReadGate } from "../src/studio-capacity.js";

/** A gate whose one place is held until `release()`, so waiters can be lined up and the serving order read. */
function held(gate: Gate) {
  let release!: () => void;
  const first = gate.run(() => new Promise<void>((ok) => { release = ok; }), undefined, { book: false });
  return { release: () => release(), first };
}
const tick = () => new Promise((ok) => setTimeout(ok, 5));

test("the cutter serves requests in the order they were asked for, not the order their clips reached it (owner, Dec 3 2026)", async () => {
  const g = new Gate(1);
  const h = held(g);
  const served: string[] = [];
  const told: string[] = [];
  // a later request's clip reaches the gate first; the earlier requests' clips come after it
  const late = g.run(async () => { served.push("late run (asked at 300)"); }, () => { told.push("late"); }, { order: 300, book: false });
  const early = g.run(async () => { served.push("early run (asked at 100)"); }, () => { told.push("early"); }, { order: 100, book: false });
  const mid = g.run(async () => { served.push("middle run (asked at 200)"); }, () => { told.push("mid"); }, { order: 200, book: false });
  await tick();
  assert.equal(g.queued, 3);
  assert.deepEqual(told.sort(), ["early", "late", "mid"], "each waiter is told once that it is queued");
  h.release(); await Promise.all([h.first, late, early, mid]);
  assert.deepEqual(served, ["early run (asked at 100)", "middle run (asked at 200)", "late run (asked at 300)"]);
  // same request time: who came to the gate first
  const g2 = new Gate(1); const h2 = held(g2); const s2: string[] = [];
  const a = g2.run(async () => { s2.push("a"); }, undefined, { order: 5, book: false });
  const b = g2.run(async () => { s2.push("b"); }, undefined, { order: 5, book: false });
  await tick(); h2.release(); await Promise.all([h2.first, a, b]);
  assert.deepEqual(s2, ["a", "b"]);
  // no order given: the moment it reached the gate (as before)
  const g3 = new Gate(1); const h3 = held(g3); const s3: string[] = [];
  const x = g3.run(async () => { s3.push("x"); }, undefined, { book: false });
  await tick();
  const y = g3.run(async () => { s3.push("y"); }, undefined, { book: false });
  await tick(); h3.release(); await Promise.all([h3.first, x, y]);
  assert.deepEqual(s3, ["x", "y"]);
});

test("the fast lane: small jobs wait for at most the cut in progress, but never more than three turns in a row ahead of a big run", async () => {
  assert.equal(FAST_LANE_STREAK, 3);
  const g = new Gate(1);
  const h = held(g);
  const served: string[] = [];
  const jobs: Promise<void>[] = [];
  jobs.push(g.run(async () => { served.push("A"); }, undefined, { order: 1, book: false }));
  jobs.push(g.run(async () => { served.push("B"); }, undefined, { order: 2, book: false }));
  for (let i = 1; i <= 5; i++) jobs.push(g.run(async () => { served.push(`q${i}`); }, undefined, { order: 10 + i, quick: true, book: false }));
  await tick(); h.release(); await Promise.all([h.first, ...jobs]);
  assert.deepEqual(served, ["q1", "q2", "q3", "A", "q4", "q5", "B"]);
  // alone, the fast lane just runs in its own order
  const g2 = new Gate(1); const h2 = held(g2); const s2: string[] = [];
  const qs = [3, 1, 2].map((o) => g2.run(async () => { s2.push(`q${o}`); }, undefined, { order: o, quick: true, book: false }));
  await tick(); h2.release(); await Promise.all([h2.first, ...qs]);
  assert.deepEqual(s2, ["q1", "q2", "q3"]);
});

test("work in the cutter runs ahead of every other video job on the CPU (nice 5 against 15)", async () => {
  resetCutGate(); resetLongReadGate();
  assert.equal(inCutter(), false); assert.equal(niceFor(), 15);
  const inside = await cutGate({}).run(async () => ({ cut: inCutter(), nice: niceFor() }), undefined, { book: false });
  assert.deepEqual(inside, { cut: true, nice: 5 });
  // a long run's reading is not the cutter's
  const reading = await longReadGate({}).run(async () => ({ cut: inCutter(), nice: niceFor() }), undefined, { book: false });
  assert.deepEqual(reading, { cut: false, nice: 15 });
  // the mark does not leak out of the cutter, even across awaits
  await cutGate({}).run(async () => { await tick(); assert.equal(niceFor(), 5); }, undefined, { book: false });
  assert.equal(niceFor(), 15);
  resetCutGate(); resetLongReadGate();
});
