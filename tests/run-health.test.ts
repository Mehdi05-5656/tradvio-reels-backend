import test from "node:test";
import assert from "node:assert/strict";
import { Gate, onQueueWait, type QueueWait } from "../src/studio-capacity.js";
import { withCostRun } from "../src/studio-costs.js";
import { cpuShare, healthAlerts, healthDigest, healthWindow, LIMITS, OWNER_ID, resetCpuForTests, type Snapshot } from "../src/run-health.js";

const snap = (o: Partial<Snapshot> = {}): Snapshot => ({ at: "2026-12-04T08:00:00.000Z", instance: "i1", running: { clips: 1 }, waiting: {}, oldest_start_wait_s: 0, oldest_start_tool: null,
  cutter: { busy: 1, line: 0, longest_s: 0 }, long_read: { busy: 0, line: 0, longest_s: 0 }, cpu: 0.4, mem: 0.3, ...o });

test("a wait in a server line is reported once it ends, tagged with its run; waits under a second are not", async () => {
  const seen: QueueWait[] = [];
  onQueueWait((w) => seen.push(w));
  try {
    const g = new Gate(1, false, "cutter");
    let release!: () => void;
    const first = g.run(() => new Promise<void>((ok) => { release = ok; }), undefined, { book: false });
    const second = withCostRun({ job_id: "job-b", user_id: "u-b", tool: "clips" }, () => g.run(async () => "cut", undefined, { book: false }));
    await new Promise((ok) => setTimeout(ok, 1100));
    assert.ok(g.oldestWaitMs() >= 1000, "the longest current wait is known while it waits");
    release(); await first; assert.equal(await second, "cut");
    assert.equal(seen.length, 1);
    assert.equal(seen[0].gate, "cutter"); assert.ok(seen[0].ms >= 1000);
    assert.deepEqual(seen[0].run, { job_id: "job-b", user_id: "u-b", tool: "clips" });
    assert.equal(g.oldestWaitMs(), 0);
    // no wait at all: nothing reported
    await g.run(async () => undefined, undefined, { book: false });
    assert.equal(seen.length, 1);
  } finally { onQueueWait(null); }
});

test("alerts: a run waiting 10+ min to start, 15+ min at the cutter, CPU pinned for three snapshots, memory 85 %+, framing and stretch failures in an hour", () => {
  assert.deepEqual(healthAlerts(snap(), [snap(), snap()], []), [], "a normal moment says nothing");
  const keys = (a: ReturnType<typeof healthAlerts>) => a.map((x) => x.key).sort();
  assert.deepEqual(keys(healthAlerts(snap({ oldest_start_wait_s: 11 * 60, oldest_start_tool: "clips" }), [], [])), ["health_start_wait"]);
  assert.deepEqual(keys(healthAlerts(snap({ oldest_start_wait_s: 9 * 60 }), [], [])), []);
  assert.deepEqual(keys(healthAlerts(snap({ cutter: { busy: 1, line: 4, longest_s: 16 * 60 } }), [], [])), ["health_cutter_wait"]);
  // CPU: three snapshots in a row at 90 %+, not two
  assert.deepEqual(keys(healthAlerts(snap({ cpu: 0.95 }), [snap({ cpu: 0.4 }), snap({ cpu: 0.97 })], [])), []);
  assert.deepEqual(keys(healthAlerts(snap({ cpu: 0.95 }), [snap({ cpu: 0.92 }), snap({ cpu: 0.97 })], [])), ["health_cpu"]);
  assert.deepEqual(keys(healthAlerts(snap({ cpu: null }), [snap({ cpu: 0.92 }), snap({ cpu: 0.97 })], [])), [], "an unreadable CPU never alerts");
  assert.deepEqual(keys(healthAlerts(snap({ mem: 0.86 }), [], [])), ["health_memory"]);
  const framing = Array.from({ length: LIMITS.framing_per_hour }, () => ({ kind: "framing_fallback" }));
  const stretch = Array.from({ length: LIMITS.stretch_per_hour }, () => ({ kind: "stretch_failed" }));
  assert.deepEqual(keys(healthAlerts(snap(), [], [...framing, ...stretch])), ["health_framing", "health_stretch"]);
  assert.deepEqual(keys(healthAlerts(snap(), [], framing.slice(1))), []);
});

test("the window: waits to start and in line per run, failures ours and theirs, problems, peaks; the owner's test runs kept apart", () => {
  const now = Date.parse("2026-12-04T08:00:00Z");
  const at = (min: number) => new Date(now - min * 60_000).toISOString();
  const jobs = [
    { id: "a", user_id: "cust1", tool: "clips", status: "done", created_at: at(60), started_at: at(59.9), attempts: 1 },
    { id: "b", user_id: "cust2", tool: "clips", status: "done", created_at: at(50), started_at: at(48), attempts: 2 },
    { id: "c", user_id: "cust3", tool: "clips", status: "failed", created_at: at(40), started_at: at(40), attempts: 1, error_code: "clips_youtube_refused" },
    { id: "d", user_id: "cust3", tool: "captions", status: "failed", created_at: at(30), started_at: at(30), attempts: 1, error_code: "clips_no_speech" },
    { id: "e", user_id: "cust4", tool: "clips", status: "queued", created_at: at(14), started_at: null, attempts: 0 },
    { id: "f", user_id: "cust5", tool: "kage_motion", status: "queued", created_at: at(300), started_at: null, attempts: 0, progress: { parked: true } },
    { id: "o", user_id: OWNER_ID, tool: "clips", status: "done", created_at: at(20), started_at: at(5), attempts: 1 },
  ];
  const waits = [{ props: { job: "a", ms: 30_000 } }, { props: { job: "a", ms: 90_000 } }, { props: { job: "b", ms: 600_000 } }, { props: { job: "o", ms: 999_000 } }];
  const problems = [{ user_id: "cust1", created_at: at(10), props: { job: "a", tool: "clips", kind: "framing_fallback", detail: "too long to read" } }, { user_id: OWNER_ID, created_at: at(9), props: { kind: "stretch_failed", detail: "x" } }];
  const failures = [{ at: at(39), job_id: "c", user_id: "cust3", tool: "clips", kind: "failed", code: "clips_youtube_refused", detail: "429" }, { at: at(29), job_id: "d", user_id: "cust3", tool: "captions", kind: "failed", code: "clips_no_speech", detail: null }];
  const snapshots = [{ props: snap({ at: at(10), running: { clips: 2 }, cutter: { busy: 1, line: 3, longest_s: 400 }, cpu: 0.9, mem: 0.4 }) }, { props: snap({ at: at(5), running: { clips: 1 }, cpu: 0.5, mem: 0.6 }) }];
  const w = healthWindow({ jobs, waits, problems, failures, snapshots }, 24, now);
  assert.equal(w.owner_excluded, true);
  const clips = w.tools.find((t) => t.tool === "clips")!;
  assert.deepEqual({ runs: clips.runs, done: clips.done, failed: clips.failed, ours: clips.ours, theirs: clips.theirs, running: clips.running, handed_back: clips.handed_back }, { runs: 4, done: 2, failed: 1, ours: 1, theirs: 0, running: 1, handed_back: 1 });
  const cap = w.tools.find((t) => t.tool === "captions")!;
  assert.deepEqual({ ours: cap.ours, theirs: cap.theirs }, { ours: 0, theirs: 1 }, "no speech is the person's video, not our failure");
  assert.equal(w.tools.find((t) => t.tool === "kage_motion")!.start_wait_s.n, 0, "a parked film is not waiting on us");
  assert.equal(clips.start_wait_s.max, 840, "a run still waiting counts its wait so far (14 min)");
  assert.equal(clips.line_wait_s.max, 600); assert.equal(w.line_wait_s.max, 600, "the owner's 999 s are left out");
  assert.equal(w.slowest[0].job, "e"); assert.equal(w.slowest[1].job, "b");
  assert.deepEqual(w.problems.counts, { framing_fallback: 1 });
  assert.equal(w.failures.length, 2); assert.equal(w.failures.find((f) => f.code === "clips_no_speech")!.theirs, true);
  assert.deepEqual(w.peaks, { running: 2, cutter_line: 3, cutter_longest_s: 400, long_line: 0, cpu: 0.9, mem: 0.6 });
  assert.equal(w.series.length, 2);
  // with the owner
  const all = healthWindow({ jobs, waits, problems, failures, snapshots }, 24, now, true);
  assert.equal(all.line_wait_s.max, 999); assert.deepEqual(all.problems.counts, { framing_fallback: 1, stretch_failed: 1 });
  // the daily email
  const d = healthDigest(w);
  assert.match(d.subject, /Studio health: 6 runs, 1 failed on our side, longest line wait 10 min/);
  assert.match(d.text, /Waiting to start: median/); assert.match(d.text, /framing_fallback 1/); assert.match(d.text, /clips clips_youtube_refused: 429/);
});

test("CPU from the container's cgroup: the share of its CPUs used between two readings; unreadable gives nothing", async () => {
  resetCpuForTests();
  let usage = 1_000_000;
  const read = async (p: string) => (p.endsWith("cpu.stat") ? `usage_usec ${usage}\nuser_usec 1\n` : p.endsWith("cpu.max") ? "200000 100000\n" : (() => { throw new Error("no"); })());
  assert.equal(await cpuShare(read, 1_000_000), null, "the first reading only sets the baseline");
  usage += 1_500_000; // 1.5 CPU-seconds in 1 second on 2 CPUs
  assert.deepEqual(await cpuShare(read, 1_001_000), { share: 0.75, cpus: 2 });
  resetCpuForTests();
  assert.equal(await cpuShare(async () => { throw new Error("not linux"); }, 5), null);
  resetCpuForTests();
});
