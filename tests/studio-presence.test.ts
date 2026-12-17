import test from "node:test";
import assert from "node:assert/strict";
import "../src/studio-recast.js"; // the same load order as the server (studio-clips sits in an import cycle)
import { selection, partTimes, keepPlan, piecePresence, PRESENCE_PROMPT } from "../src/studio-presence.js";

const PEOPLE = [{ index: 1, label: "black vest, glasses, white shirt", key: "u/assets/a/people/1.jpg" }, { index: 2, label: "gray striped tee, short dark hair", key: "u/assets/a/people/2.jpg" }];

test("who was picked: page targets, a labelled cast, or a Trendjack template naming one of several; never when everyone changes", () => {
  const s = selection({ targets: ["gray striped tee, short dark hair"] }, { people: PEOPLE })!;
  assert.deepEqual(s.selected, [{ label: "gray striped tee, short dark hair", key: "u/assets/a/people/2.jpg" }]); assert.equal(s.others, 1); assert.equal(s.source, "targets");
  assert.equal(selection({ targets: PEOPLE.map((p) => p.label) }, { people: PEOPLE }), null, "everyone picked: nothing to keep");
  assert.equal(selection({ character: "cheetah" }, { people: [PEOPLE[0]] }), null, "one person, nobody picked: unchanged");
  assert.equal(selection({ targets: ["gray striped tee, short dark hair"] }, {})!.others, 1, "people not found on the clip: assume someone else");
  const cast = selection({ cast: [{ label: "black vest, glasses, white shirt", character: "a" }, { label: "red hoodie", character: "b" }] }, { people: [...PEOPLE, { index: 3, label: "red hoodie", key: null }] })!;
  assert.equal(cast.source, "cast"); assert.deepEqual(cast.selected.map((x) => x.label), ["black vest, glasses, white shirt", "red hoodie"]); assert.equal(cast.others, 1);
  assert.equal(selection({ cast: [{ character: "a" }, { character: "b" }] }, { people: PEOPLE }), null, "a cast without labels (by position) is left as before");
  assert.equal(selection({}, { trendjack: "couchdog" }), null, "a one-person template");
});

test("stills per part: every camera shot inside a part is looked at; a part with an unseen shot is never kept", () => {
  assert.deepEqual(partTimes([{ start: 0, end: 6 }, { start: 6, end: 8 }]).times, [[0.9, 3, 5.1], [7]], "one shot each: three moments in a 6 s shot, one in a 2 s shot");
  // the Closer clip: one 15 s part with 14 cuts: every shot gets a still (three spread over the part missed the named man)
  const closer = [1.37, 2.63, 3.43, 3.5, 4.7, 6.5, 7.23, 8.23, 9.13, 9.7, 11.13, 12.1, 13.27, 14.23];
  const c = partTimes([{ start: 0, end: 15.04 }], closer);
  assert.equal(c.times[0].length, 15, "15 shots, a still in each"); assert.deepEqual(c.complete, [true]);
  assert.ok(c.times[0].every((t, i, all) => i === 0 || t > all[i - 1]));
  // more shots than the budget: the longest are looked at, and the part is marked incomplete
  const many = Array.from({ length: 49 }, (_, i) => i + 1);
  const m = partTimes([{ start: 0, end: 50 }], many, 36);
  assert.equal(m.times[0].length, 36); assert.deepEqual(m.complete, [false]);
  assert.deepEqual(keepPlan([{ part: 1, present: "no", why: "" }, { part: 2, present: "yes", why: "" }], 2, [false, true]), [], "an incompletely seen part is rendered even on a no");
});

test("parts kept as filmed: only a clear no; unsure is rendered; all no means the person was not found: render everything", () => {
  assert.deepEqual(keepPlan([{ part: 1, present: "yes", why: "" }, { part: 2, present: "no", why: "" }, { part: 3, present: "unsure", why: "" }], 3), [1]);
  assert.deepEqual(keepPlan([{ part: 1, present: "no", why: "" }, { part: 2, present: "no", why: "" }], 2), []);
  assert.deepEqual(keepPlan([{ part: 9, present: "no", why: "" }, { part: 1, present: "yes", why: "" }], 2), [], "a part number outside the clip is ignored");
});

test("the presence call: the picked person's face crop, every part's stills, one answer per part (a missing part is rendered)", async () => {
  const bodies: any[] = [];
  const fetchFn: any = async (url: string, init: any) => {
    bodies.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({ model: "claude-sonnet-5-5", usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: "text", text: JSON.stringify({ parts: [{ part: 1, present: "yes", why: "picked man" }, { part: 2, present: "no", why: "only the man in the black vest" }] }) }] }) };
  };
  const sb: any = { storage: { from: () => ({ download: async (k: string) => ({ data: { arrayBuffer: async () => Buffer.from(`crop:${k}`) } }) }) } };
  const stills: number[] = [];
  const still = async (_v: string, at: number, t: string) => { stills.push(at); await (await import("node:fs/promises")).writeFile(t, "jpg"); };
  const sel = selection({ targets: ["gray striped tee, short dark hair"] }, { people: PEOPLE })!;
  const pr = await piecePresence(sb, { env: { ANTHROPIC_API_KEY: "k" }, fetch: fetchFn, still, log: () => undefined }, { id: "j", user_id: "u" }, "v.mp4", [{ start: 0, end: 6.05 }, { start: 6.05, end: 9.07 }, { start: 9.07, end: 12.1 }], sel);
  assert.deepEqual(pr.parts.map((p) => p.present), ["yes", "no", "unsure"], "part 3 was not answered: rendered");
  assert.deepEqual(pr.keep, [1]); assert.deepEqual(pr.selected, ["gray striped tee, short dark hair"]);
  assert.equal(stills.length, 7, "3 stills in the 6.05 s part, 2 in each 3 s part");
  const b = bodies[0]; assert.equal(b.model, "claude-sonnet-5-5"); assert.equal(b.system, PRESENCE_PROMPT);
  const c = b.messages[0].content; assert.match(c[0].text, /Picked person A: gray striped tee/); assert.equal(c[1].type, "image", "the face crop follows its label");
  assert.equal(c.filter((x: any) => x.type === "image").length, 8, "one crop and seven stills");
  assert.ok(c.some((x: any) => /^Part 2 \(6\.0-9\.1 s\)/.test(x.text ?? "")));
});
