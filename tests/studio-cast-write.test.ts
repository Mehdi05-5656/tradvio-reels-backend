// Two characters finishing at the same moment both join (Dec 24 2026: Lelouch and Saitama were drawn, charged and in no
// cast, each wiped by the neighbour that finished a second later).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeCast, writeCast, type CastMember, type Show } from "../src/studio-cartoon.js";

const m = (id: string, over: Partial<CastMember> = {}): CastMember => ({ id, name: id, describe: `${id} looks`, asset_id: `a-${id}`, drawn: true, job_id: `j-${id}`, added_at: "2026-12-24T08:27:29Z", ...over });
/** One show row that keeps its version, as the real table does: an update asked of an old version changes nothing. */
function db(cast: CastMember[]) {
  const row: any = { id: "s1", user_id: "u1", name: "One-offs", look: "anime", studio: "anime", cast, bible: {}, created_at: "c", updated_at: "v0" }; let v = 0, writes = 0;
  const sb: any = { from: () => { let patch: any = null; const want: Array<[string, any]> = []; const q: any = { update: (p: any) => { patch = p; return q; }, select: () => q, eq: (k: string, x: any) => { want.push([k, x]); return q; },
    maybeSingle: async () => { await new Promise((r) => setTimeout(r, Math.random() * 4)); if (!want.every(([k, x]) => row[k] === x)) return { data: null, error: null }; if (patch) { Object.assign(row, structuredClone(patch), { updated_at: `v${++v}` }); writes++; } return { data: structuredClone(row), error: null }; } }; return q; } };
  return { sb, row, read: () => structuredClone(row) as Show, writes: () => writes };
}

test("six characters that finish at once all join, from the same old copy of the show", async () => {
  const d = db([m("old")]), names = ["Genos", "Android 18", "Lelouch", "Light", "Zeno", "Saitama"], seen = d.read();
  const back = await Promise.all(names.map((n) => writeCast(d.sb, structuredClone(seen), [...seen.cast, m(n)])));
  assert.deepEqual(d.row.cast.map((c: any) => c.name).sort(), ["old", ...names].sort());
  assert.equal(d.writes(), 6);
  for (const [i, s] of back.entries()) assert.ok(s.cast.some((c) => c.name === names[i]), "each gets its own back");
});

test("a change made on an old copy keeps what others did", () => {
  const before = [m("a"), m("b"), m("c")];
  const now = [m("a", { own_voice: { v: 1 } as any }), m("c"), m("d")]; // meanwhile: a got a voice, b was taken out, d joined
  const out = mergeCast(before, [m("a", { pose_key: "p" }), m("b"), m("e")], now); // this one: a's pose, c taken out, e joins
  assert.deepEqual(out.map((x) => x.id), ["a", "d", "e"]);
  assert.equal(out[0].pose_key, "p"); assert.deepEqual((out[0] as any).own_voice, { v: 1 });
});

test("the same drawing joins once, and a name taken meanwhile is numbered", () => {
  const out = mergeCast([], [m("x", { name: "Hulk", asset_id: "p1" }), m("y", { name: "Thor", asset_id: "p2" })], [m("z", { name: "Other", asset_id: "p1" }), m("w", { name: "thor", asset_id: "p3" })]);
  assert.deepEqual(out.map((x) => x.name), ["Other", "thor", "Thor 2"]);
});

test("a show removed meanwhile is said, not written", async () => {
  const d = db([m("a")]), s = d.read(); d.row.id = "gone";
  await assert.rejects(writeCast(d.sb, s, [m("b")]), (e: any) => e.code === "show_unknown");
});
