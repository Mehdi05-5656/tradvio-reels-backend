import test from "node:test";
import assert from "node:assert/strict";
import "../src/studio-recast.js"; // the same load order as the server (studio-clips sits in an import cycle)
import { presenceOn, selection, shotsOf, stillPlan, decide, piecePresence, verifyShots, PresenceUnavailable, PRESENCE_PROMPT, SECOND_LOOK, type ShotAnswer } from "../src/studio-presence.js";

const PEOPLE = [{ index: 1, label: "black vest, glasses, white shirt", key: "u/assets/a/people/1.jpg" }, { index: 2, label: "gray striped tee, short dark hair", key: "u/assets/a/people/2.jpg" }];
const GRAY = "gray striped tee, short dark hair";

test("who was picked: page targets, a labelled cast, or a Trendjack template naming one of several; never when everyone changes", () => {
  const s = selection({ targets: [GRAY] }, { people: PEOPLE })!;
  assert.deepEqual(s.selected, [{ label: GRAY, key: "u/assets/a/people/2.jpg" }]); assert.equal(s.others, 1); assert.equal(s.source, "targets");
  assert.equal(selection({ targets: PEOPLE.map((p) => p.label) }, { people: PEOPLE }), null, "everyone picked: nothing to keep");
  assert.equal(selection({ character: "cheetah" }, { people: [PEOPLE[0]] }), null);
  assert.equal(selection({ targets: [GRAY] }, {})!.others, 1, "people not found on the clip: assume someone else");
  const cast = selection({ cast: [{ label: PEOPLE[0].label, character: "a" }, { label: "red hoodie", character: "b" }] }, { people: [...PEOPLE, { index: 3, label: "red hoodie", key: null }] })!;
  assert.equal(cast.source, "cast"); assert.equal(cast.others, 1);
  assert.equal(selection({ cast: [{ character: "a" }, { character: "b" }] }, { people: PEOPLE }), null);
  assert.equal(selection({}, { trendjack: "couchdog" }), null, "a one-person template");
  assert.equal(selection({}, { trendjack: "carrepair" })!.source, "trendjack", "a template naming one of two");
});

test("shots and stills: every shot is looked at; a second look is closer; over budget the longest are seen and the rest unseen", () => {
  assert.deepEqual(shotsOf(12.1, [6.1]), [{ start: 0, end: 6.1 }, { start: 6.1, end: 12.1 }]);
  assert.deepEqual(stillPlan([{ start: 0, end: 6 }, { start: 6, end: 8 }]).times, [[0.9, 3, 5.1], [7]]);
  assert.deepEqual(stillPlan([{ start: 0, end: 6 }], true).times, [[0.6, 2.22, 3.78, 5.4]], "four stills on the closer look");
  const closer = shotsOf(15.04, [1.37, 2.63, 3.43, 3.5, 4.7, 6.5, 7.23, 8.23, 9.13, 9.7, 11.13, 12.1, 13.27, 14.23]);
  assert.equal(closer.length, 15); const p = stillPlan(closer); assert.ok(p.seen.every(Boolean)); assert.ok(p.times.every((t) => t.length >= 1));
  const many = shotsOf(50, Array.from({ length: 49 }, (_, i) => i + 1));
  const m = stillPlan(many); assert.equal(m.times.flat().length, 36); assert.equal(m.seen.filter((x) => !x).length, 14);
});

const A = (present: ShotAnswer["present"], start: number, end: number, shot = 1): ShotAnswer => ({ shot, start, end, present, why: "", pass: 1, seen: true });
test("the decision: confirmed absence keeps, doubt is checked after the render, nothing found means no render", () => {
  // parts = shots: the empty part is never sent
  assert.deepEqual(decide([A("yes", 0, 6.1), A("no", 6.1, 12.1)], [{ start: 0, end: 6.1 }, { start: 6.1, end: 12.1 }]), { established: true, keep: [1], restore: [], verify: [] });
  // one long part holding several shots: the empty shots are put back after the render, the doubtful one is checked
  const shots = [A("yes", 0, 2.6), A("no", 2.6, 5.6), A("yes", 5.6, 9.1), A("unsure", 9.1, 9.7), A("no", 9.7, 15)];
  assert.deepEqual(decide(shots, [{ start: 0, end: 15 }]), { established: true, keep: [], restore: [[2.6, 5.6], [9.7, 15]], verify: [[9.1, 9.7]] });
  // a long shot split into two parts, the person only in the second: the first part is kept, nothing put back
  assert.deepEqual(decide([A("no", 0, 3), A("yes", 3, 20)], [{ start: 0, end: 3 }, { start: 3, end: 11.5 }, { start: 11.5, end: 20 }]).keep, [0]);
  // nobody found (all no, or no and unsure): not established, nothing kept or rendered
  assert.deepEqual(decide([A("no", 0, 6), A("unsure", 6, 12)], [{ start: 0, end: 12 }]), { established: false, keep: [], restore: [], verify: [] });
});

function fakeModel(replies: any[]) {
  const bodies: any[] = []; let k = 0;
  const fetchFn: any = async (_u: string, init: any) => {
    bodies.push(JSON.parse(init.body)); const r = replies[Math.min(k++, replies.length - 1)];
    if (r === "fail") return { ok: false, status: 500, json: async () => ({}), text: async () => "down" };
    return { ok: true, status: 200, json: async () => ({ model: "claude-sonnet-5-5", usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: "text", text: JSON.stringify(r) }] }) };
  };
  return { fetchFn, bodies };
}
const sb: any = { storage: { from: () => ({ download: async (k: string) => ({ data: { arrayBuffer: async () => Buffer.from(`crop:${k}`) } }) }) } };
const stillFn = (log: any[]) => async (_v: string, at: number, t: string, size: number) => { log.push([at, size]); await (await import("node:fs/promises")).writeFile(t, "jpg"); };
const sel = selection({ targets: [GRAY] }, { people: PEOPLE })!;
const PARTS = [{ start: 0, end: 6.1 }, { start: 6.1, end: 12.1 }];

test("the check: one look when every shot is clear; the face crop goes first; shot answers decide", async () => {
  const m = fakeModel([{ shots: [{ shot: 1, present: "yes", why: "picked man" }, { shot: 2, present: "no", why: "only the man in the black vest" }] }]); const stills: any[] = [];
  const pr = await piecePresence(sb, { env: { ANTHROPIC_API_KEY: "k" }, fetch: m.fetchFn, still: stillFn(stills), log: () => undefined }, { id: "j", user_id: "u" }, "v.mp4", PARTS, sel, [6.1]);
  assert.equal(m.bodies.length, 1, "no second look"); assert.equal(pr.passes, 1); assert.equal(pr.established, true); assert.deepEqual(pr.keep, [1]);
  assert.equal(m.bodies[0].system, PRESENCE_PROMPT); const c = m.bodies[0].messages[0].content;
  assert.match(c[0].text, /Picked person A: gray striped tee/); assert.equal(c[1].type, "image");
  assert.ok(stills.every(([, size]) => size === 512)); assert.equal(stills.length, 6, "three stills in each 6 s shot");
});

test("the check: a doubtful shot gets a second, closer look; nobody found gets a second look at every shot", async () => {
  const m = fakeModel([{ shots: [{ shot: 1, present: "yes", why: "" }, { shot: 2, present: "unsure", why: "dark" }] }, { shots: [{ shot: 1, present: "no", why: "only the dancer" }] }]); const stills: any[] = [];
  const pr = await piecePresence(sb, { env: { ANTHROPIC_API_KEY: "k" }, fetch: m.fetchFn, still: stillFn(stills), log: () => undefined }, { id: "j", user_id: "u" }, "v.mp4", PARTS, sel, [6.1]);
  assert.equal(m.bodies.length, 2); assert.ok(m.bodies[1].system.endsWith(SECOND_LOOK)); assert.equal(pr.passes, 2);
  assert.deepEqual(pr.shots.map((s) => [s.present, s.pass]), [["yes", 1], ["no", 2]], "the closer look settled shot 2"); assert.deepEqual(pr.keep, [1]);
  assert.deepEqual(stills.slice(6).map(([, size]) => size), [768, 768, 768, 768], "four larger stills of the doubtful shot only");
  const n = fakeModel([{ shots: [{ shot: 1, present: "no", why: "" }, { shot: 2, present: "no", why: "" }] }, { shots: [{ shot: 1, present: "no", why: "" }, { shot: 2, present: "unsure", why: "" }] }]);
  const none = await piecePresence(sb, { env: { ANTHROPIC_API_KEY: "k" }, fetch: n.fetchFn, still: stillFn([]), log: () => undefined }, { id: "j", user_id: "u" }, "v.mp4", PARTS, sel, [6.1]);
  assert.equal(n.bodies.length, 2, "not found: looked again at every shot"); assert.equal(none.established, false); assert.deepEqual(none.keep, []);
});

test("the check cannot run: tried twice, then it says so (never 'render everything')", async () => {
  const m = fakeModel(["fail", "fail"]);
  await assert.rejects(piecePresence(sb, { env: { ANTHROPIC_API_KEY: "k" }, fetch: m.fetchFn, still: stillFn([]), log: () => undefined }, { id: "j", user_id: "u" }, "v.mp4", PARTS, sel, [6.1]), PresenceUnavailable);
  const ok = fakeModel(["fail", { shots: [{ shot: 1, present: "yes", why: "" }, { shot: 2, present: "yes", why: "" }] }]);
  const pr = await piecePresence(sb, { env: { ANTHROPIC_API_KEY: "k" }, fetch: ok.fetchFn, still: stillFn([]), log: () => undefined }, { id: "j", user_id: "u" }, "v.mp4", PARTS, sel, [6.1]);
  assert.equal(pr.established, true, "one failure is retried");
});

test("after the render: a doubtful shot goes back as filmed unless confirmed ok; a check that cannot run puts it back", async () => {
  const shots: Array<[number, number]> = [[9.1, 9.7], [12, 14]];
  const m = fakeModel([{ shots: [{ shot: 1, result: "wrong", why: "the dancer was changed" }, { shot: 2, result: "ok", why: "" }] }]); const stills: any[] = [];
  const v = await verifyShots(sb, { env: { ANTHROPIC_API_KEY: "k" }, fetch: m.fetchFn, still: stillFn(stills), log: () => undefined }, { id: "j", user_id: "u" }, "out.mp4", "src.mp4", shots, sel);
  assert.deepEqual(v.restore, [[9.1, 9.7]]); assert.equal(stills.length, 8, "two moments a shot, original and result");
  const f = fakeModel(["fail", "fail"]);
  const v2 = await verifyShots(sb, { env: { ANTHROPIC_API_KEY: "k" }, fetch: f.fetchFn, still: stillFn([]), log: () => undefined }, { id: "j", user_id: "u" }, "out.mp4", "src.mp4", shots, sel);
  assert.deepEqual(v2.restore, shots); assert.equal(v2.answers[0].result, "check_failed");
  assert.deepEqual((await verifyShots(sb, {}, { id: "j", user_id: "u" }, "o", "s", [], sel)).restore, []);
});

test("the switch: on, off (the default), or a list of accounts", () => {
  assert.equal(presenceOn({}, "u1"), false); assert.equal(presenceOn({ STUDIO_PRESENCE: "off" }, "u1"), false); assert.equal(presenceOn({ STUDIO_PRESENCE: "on" }, "u1"), true);
  assert.equal(presenceOn({ STUDIO_PRESENCE: "AAA, u1" }, "u1"), true); assert.equal(presenceOn({ STUDIO_PRESENCE: "aaa" }, "u1"), false); assert.equal(presenceOn({ STUDIO_PRESENCE: "aaa" }, null), false);
});
