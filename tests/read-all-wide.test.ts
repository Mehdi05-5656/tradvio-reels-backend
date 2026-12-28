import test from "node:test";
import assert from "node:assert/strict";
import { gate, readAll, readAllWide } from "../src/read-all.js";

const table = (n: number) => Array.from({ length: n }, (_, i) => i);
test("several pages at once give the same rows in the same order as one after the other", async () => {
  for (const n of [0, 1, 999, 1000, 1001, 4999, 5000, 5001, 26_246]) {
    let at = 0, most = 0; const rows = table(n);
    const page = async (a: number, b: number) => { most = Math.max(most, ++at); await new Promise((r) => setTimeout(r, Math.random() * 3)); at--; return { data: rows.slice(a, b + 1), error: null }; };
    assert.deepEqual(await readAllWide(gate(3), page), rows);
    assert.ok(most <= 3, `${most} at once`);
  }
});
test("the cap holds, and an error is thrown as before", async () => {
  const rows = table(9000), page = async (a: number, b: number) => ({ data: rows.slice(a, b + 1), error: null });
  assert.deepEqual(await readAllWide(gate(6), page, 2500), await readAll(page, 2500));
  await assert.rejects(readAllWide(gate(6), async (a: number) => (a === 3000 ? { data: null, error: new Error("lost") } : { data: rows.slice(a, a + 1000), error: null })), /lost/);
});
