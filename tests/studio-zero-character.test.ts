// Dec 31 2026: one customer could not add a picture to a show, twice ("cast: unsupported Unicode escape sequence").
// The database refuses one character in saved text, U+0000. Here the database says no the way the real one does.
import test from "node:test";
import assert from "node:assert/strict";
import { addOwnMember } from "../src/studio-cartoon.js";
import { askModel } from "../src/studio-shorts.js";
import { forgetLooks } from "../src/studio-shorts-own.js";
import { astraAnswer } from "../src/studio-anime-director.js";

const A = "11111111-1111-4111-8111-111111111111", ENV = { ANTHROPIC_API_KEY: "a", STUDIO_SHORTS_ENABLED: "true" };
const Z = String.fromCharCode(0);
const show = (): any => ({ id: "s1", user_id: "u1", name: "Show", look: "anime", cast: [], updated_at: "2026-12-31T00:00:00Z" });
function db() {
  const saved: any[] = [];
  const sb: any = {
    from: (t: string) => { let row: any = null; const q: any = { select: () => q, eq: () => q, in: () => q, is: () => q, update: (r: any) => { row = r; return q; },
      maybeSingle: async () => { if (!row) return { data: null, error: null }; if (JSON.stringify(row).includes("\\u0000")) return { data: null, error: new Error("unsupported Unicode escape sequence") }; saved.push(row); return { data: { ...show(), ...row }, error: null }; },
      then: (ok: any, no: any) => Promise.resolve({ data: t === "studio_assets" ? [{ id: A, user_id: "u1", kind: "image", status: "ready", object_key: "u1/a.jpg", bytes: 4000, name: "a.jpg" }] : [], error: null }).then(ok, no) }; return q; },
    storage: { from: () => ({ download: async () => ({ data: new Blob([Buffer.from("file")]), error: null }) }) },
  };
  return { sb, saved };
}
const reply = (text: string) => async () => new Response(JSON.stringify({ model: "m", usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: "text", text }] }), { status: 200 });
const deps = (answer: any): any => ({ env: ENV, fetch: reply(JSON.stringify(answer)), small: async (b: Buffer) => b, log: () => undefined });
const LOOKS = "A young man with short black hair, a red coat with gold buttons and brown boots";

test("a picture whose reading holds the zero character joins the cast, and pressing again is not stuck on it", async () => {
  forgetLooks(); const { sb, saved } = db();
  const d = deps({ ok: true, reason: "", shows: [`a young${Z} man`], character: "", looks: `${LOOKS}${Z}, a scarf` });
  const next = await addOwnMember(sb, d, "u1", show(), { name: "Kai", asset_id: A }, { fan: true });
  assert.equal(next.cast[0].describe, `${LOOKS}, a scarf`);
  await addOwnMember(sb, d, "u1", show(), { name: "Kai", asset_id: A }, { fan: true });
  assert.equal(saved.length, 2);
});

test("a name and a look the person pasted with it are saved too", async () => {
  forgetLooks(); const { sb } = db();
  const next = await addOwnMember(sb, deps({ ok: true, reason: "", shows: ["a man"], character: "", looks: LOOKS }), "u1", show(), { name: `Ka${Z}i`, describe: `a man in a${Z} long blue coat`, asset_id: A }, { fan: true });
  assert.equal(next.cast[0].name, "Kai"); assert.equal(next.cast[0].describe, "a man in a long blue coat");
});

test("both ways an answer comes in drop it, and every other answer is exactly what it was", async () => {
  const body = { model: "m", max_tokens: 100, messages: [] }, ask = (t: string) => askModel({ env: ENV, fetch: reply(t), log: () => undefined } as any, body, "t", null);
  const bad = JSON.stringify({ a: `x${Z}y`, b: [`${Z}z`, 3, null, true] }), good = { a: "x\n\ty \u0001 é 漢 😀 \\u0000 \\\\", b: [1.5, null, false, { c: "" }] };
  assert.deepEqual(await ask(bad), { a: "xy", b: ["z", 3, null, true] });
  assert.deepEqual(astraAnswer({ choices: [{ message: { content: bad } }] }), { a: "xy", b: ["z", 3, null, true] });
  // (the words backslash-u-0000, written out, are ordinary text and stay)
  assert.deepEqual(await ask(JSON.stringify(good)), good);
  assert.deepEqual(astraAnswer({ choices: [{ message: { content: JSON.stringify(good) } }] }), good);
});
