// The "ready in" time while extra cutting machines help (Dec 26 2026): it follows the rules the runs themselves follow.
import test from "node:test";
import assert from "node:assert/strict";
import { clipsCapacity, DEFAULT_TIMING as T, etaFor, remainingParts, timingFrom, type FarHelp } from "../src/studio-clips.js";
import { noteRemote, resetRemote } from "../src/clip-cutter-remote.js";
import { noteFarSpend } from "../src/clip-cutter-standby.js";
import { resetAlertsForTests } from "../src/vendor-alerts.js";

const NOW = Date.parse("2026-12-27T02:00:00Z");
const opts = (x: any = {}) => ({ platform: "youtube", lean: true, seconds: 1200, length: "standard", count: 10, quality: "720", ...x });
const cutting = (id: string, x: any = {}, done = 0, sinceS = 0, total = 10) => ({ id, user_id: id, status: "running", options: opts(x), progress: { stage: "cutting", stage_at: new Date(NOW - sinceS * 1000).toISOString(), done, total, clip_s_total: total * 30, clip_s_left: (total - done) * 30, clip_at: new Date(NOW).toISOString() } });
const queued = (id: string, x: any = {}) => ({ id, user_id: id, status: "queued", options: opts(x), progress: {} });
const far = (covers: (u: any) => boolean = () => true, x: Partial<FarHelp> = {}): FarHelp => ({ covers, perRun: 4, slots: 16, always: false, ...x });
const CAP = { runs: 5, cutSlots: 4 };
const eta = (id: string, q: any[], f: FarHelp | null) => etaFor(q.find((x) => x.id === id), q, T, { ...CAP, far: f }, NOW).seconds;

test("no line: the machines are not counted on, and the time is what it was", () => {
  const q = [cutting("a"), cutting("b")];
  assert.equal(eta("a", q, far()), eta("a", q, null));
  assert.equal(etaFor(queued("new"), [], T, { ...CAP, far: far() }, NOW).seconds, etaFor(queued("new"), [], T, { ...CAP, far: null }, NOW).seconds);
});

test("a line: covered runs end sooner, and so do the people waiting behind them; the place in line stays", () => {
  const q = [..."abcde"].map((k) => cutting(k)).concat([queued("w1"), queued("w2")] as any);
  const w = (f: FarHelp | null) => etaFor(q[6], q, T, { ...CAP, far: f }, NOW);
  assert.ok(eta("a", q, far()) < eta("a", q, null) * 0.6, `${eta("a", q, far())} vs ${eta("a", q, null)}`);
  assert.ok(w(far()).seconds < w(null).seconds * 0.8, `${w(far()).seconds} vs ${w(null).seconds}`);
  assert.equal(w(far()).ahead, w(null).ahead);
  // one covered account only: its own run ends sooner, and somebody else's waiting run is never told a longer time
  const only = far((u) => u === "a");
  assert.ok(eta("a", q, only) < eta("a", q, null)); assert.ok(eta("w1", q, only) <= eta("w1", q, null));
  // nobody covered: exactly as before
  for (const x of q) assert.equal(eta(x.id, q, far(() => false)), eta(x.id, q, null));
});

test("a long stream's own cutting is not said to be helped", () => {
  const q = [..."abcde"].map((k) => cutting(k, { stream: { id: "1" } })).concat([queued("w", { stream: { id: "2" } })] as any);
  for (const x of q) assert.equal(eta(x.id, q, far()), eta(x.id, q, null));
});

test("a run already helped is not sped up twice", () => {
  // 5 of 10 clips in 60 s: four side by side. Alone from here on, each clip takes this server's time again.
  const helped = cutting("a", {}, 5, 60);
  assert.ok(remainingParts(helped, T, NOW).cut < 100, "its own pace, as read for a run cut here");
  assert.ok(eta("a", [helped], far()) >= 5 * (T.lean_cut_per_s * 30) * 0.9, `${eta("a", [helped], far())}`);
  // somebody not covered keeps their own measured pace
  assert.equal(eta("a", [helped], far(() => false)), eta("a", [helped], null));
});

test("the machines are limited: per run, in all, and by the clips left", () => {
  const q = [..."abcde"].map((k) => cutting(k)).concat([queued("w")] as any);
  assert.ok(eta("a", q, far(undefined, { perRun: 2 })) > eta("a", q, far()));
  assert.ok(eta("e", q, far(undefined, { slots: 2 })) > eta("e", q, far()));
  const one = [..."abcde"].map((k) => cutting(k, {}, 0, 0, 1)).concat([queued("w")] as any);
  assert.ok(eta("a", one, far()) >= T.lean_cut_per_s * 30 * 0.9, "one clip cannot be split");
});

test("Dec 26's two real runs: the estimate is near what they took, never much under", () => {
  // every clip on the machines, 5 clips, 4 side by side: cutting took 200 s (720) and 167 s (1080), stretches included
  for (const [quality, secs, total] of [["720", 201.8, 200], ["1080", 175.7, 167]] as Array<[string, number, number]>) {
    const run: any = cutting("a", { quality, format: "vertical" }, 0, 0, 5);
    run.progress.clip_s_total = run.progress.clip_s_left = secs;
    const e = eta("a", [run], far(undefined, { always: true }));
    assert.ok(e >= total * 0.8 && e <= total * 1.6, `${quality}: ${e} for ${total}`);
  }
});

test("the machines' own pace is learned from finished runs, apart from this server's", () => {
  const t = timingFrom([{ timing: { video_s: 1348, cuts: [], lean: { height: 720, sharp: false, fallback: false }, remote: { cuts: [[20, 65], [40, 125]] } } },
    { timing: { video_s: 1348, cuts: [], lean: { height: 1080, sharp: true, fallback: false }, remote: { cuts: [[20, 105]] } } }]);
  assert.equal(t.far_cut_per_s, 3); assert.equal(t.far_hd_cut_per_s, 5);
  assert.equal(t.lean_cut_per_s, T.lean_cut_per_s); assert.equal(t.lean_hd_cut_per_s, T.lean_hd_cut_per_s);
  assert.equal(timingFrom([{ timing: { video_s: 1000, cuts: [[30, 60]] } }]).far_cut_per_s, T.far_cut_per_s);
});

test("the estimate counts on the machines only while they can be used", () => {
  resetRemote(); resetAlertsForTests();
  const env = { STUDIO_REMOTE_CUT: "u1,u2", STUDIO_REMOTE_CUT_KEY: "k", STUDIO_REMOTE_CUT_WORKFLOW: "clip-cutter", STUDIO_CUT_SLOTS: "4" };
  const f = clipsCapacity(env).far!;
  assert.deepEqual([f.covers("u1"), f.covers("u3"), f.covers(null), f.perRun, f.slots, f.always], [true, false, false, 4, 16, false]);
  assert.equal(clipsCapacity({ STUDIO_CUT_SLOTS: "4" }).far, null);
  assert.equal(clipsCapacity({ ...env, STUDIO_REMOTE_CUT: "off" }).far, null);
  for (let i = 0; i < 3; i++) noteRemote(false, () => undefined, Date.now(), {});
  assert.equal(clipsCapacity(env).far, null, "paused after failures");
  resetRemote(); assert.ok(clipsCapacity(env).far);
  noteFarSpend(100, env); assert.equal(clipsCapacity(env).far, null, "past the day's safety limit");
  resetRemote(); resetAlertsForTests();
});
