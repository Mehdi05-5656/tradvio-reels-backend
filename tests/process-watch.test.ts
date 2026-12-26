// The process recorder (Dec 26 2026): what it says, and that a command line never leaves it.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lookAtProcesses, parseProc, readProcesses, startProcessWatch, type Look, type Proc } from "../src/process-watch.js";
import { noteRunDir, resetTmpGuard, trackRun } from "../src/studio-tmp-guard.js";

const stat = (pid: number, name: string, ppid: number, cpu: number, start: number, ended = 0) => `${pid} (${name}) S ${ppid} 1 1 0 -1 0 0 0 0 0 ${cpu * 100} 0 ${ended * 100} 0 20 0 1 0 ${start * 100} 1000 10`;
const SECRET = "http://user:hunter2@proxy.example:12321", LINK = "https://x.supabase.co/storage/v1/object/sign/a.mp4?token=eyJabc";
const P = (pid: number, name: string, ppid: number, cpu_s: number, start_s: number, dir: string | null = null, ended_s = 0): Proc => ({ pid, ppid, name, cpu_s, ended_s, start_s, dir });

test("a process is read from /proc, whatever its name holds", () => {
  assert.deepEqual(parseProc(stat(42, "ffmpeg", 7, 12, 300), `ffmpeg\0-i\0${LINK}\0/tmp/studio-clips-aB3dE9/c1.mp4`), P(42, "ffmpeg", 7, 12, 300, "studio-clips-aB3dE9"));
  assert.equal(parseProc(stat(43, "a) (b c", 7, 1, 2), "")!.name, "other");
  assert.equal(parseProc(stat(43, "a) (b c", 7, 1, 2), "")!.ppid, 7);
  assert.equal(parseProc("nonsense", ""), null);
});

test("two looks: CPU by program, a child whose parent died, and one working for a run that is over", () => {
  const before: Look = { at: 0, up_s: 1000, procs: [P(1, "npm", 0, 1, 0), P(10, "node", 1, 100, 5, null, 50), P(20, "ffmpeg", 10, 30, 900, "studio-clips-AAAAAA"), P(30, "ffmpeg", 1, 200, 100), P(40, "ffmpeg", 10, 0, 990, "studio-live-GONEEE")] };
  const after: Look = { at: 0, up_s: 1300, procs: [P(1, "npm", 0, 1, 0), P(10, "node", 1, 160, 5, null, 350), P(20, "ffmpeg", 10, 330, 900, "studio-clips-AAAAAA"), P(30, "ffmpeg", 1, 500, 100), P(40, "ffmpeg", 10, 150, 990, "studio-live-GONEEE"), P(20 + 31, "yt-dlp", 10, 30, 1290, "studio-clips-NEWNEW")] };
  const r = readProcesses(before, after, 10, [{ id: "job-1", dirs: ["/tmp/studio-clips-AAAAAA"] }]);
  assert.equal(r.server, 0.2); assert.equal(r.ended, 1); assert.equal(r.count, 4, "the server and what started it are not counted");
  assert.deepEqual(r.by_program, { ffmpeg: { n: 3, cpu: 2.5 }, "yt-dlp": { n: 1, cpu: 0.1 } });
  assert.equal(r.strays, 2); assert.equal(r.stray_cpu, 1.5);
  assert.deepEqual(r.top.slice(0, 2).map((x) => [x.stray, x.cpu, x.old]), [["no_parent", 1, true], ["run_over", 0.5, false]], "strays first");
  assert.equal(r.top.find((x) => x.job === "job-1")!.stray, null, "a run still going is no stray");
  assert.equal(r.top.find((x) => x.program === "yt-dlp")!.stray, null, "a process seconds old is not judged");
});

test("a pid used again is a new process, not a negative or huge reading", () => {
  const r = readProcesses({ at: 0, up_s: 0, procs: [P(10, "node", 1, 0, 0), P(20, "ffmpeg", 10, 500, 0)] }, { at: 0, up_s: 100, procs: [P(10, "node", 1, 0, 0), P(20, "ffmpeg", 10, 10, 50)] }, 10, []);
  assert.equal(r.by_program.ffmpeg.cpu, 0.1);
});

test("links and passwords on a command line are never recorded or logged", async () => {
  const root = await mkdtemp(join(tmpdir(), "proc-"));
  const put = async (pid: number, s: string, cmd: string) => { await mkdir(join(root, String(pid)), { recursive: true }); await writeFile(join(root, String(pid), "stat"), s); await writeFile(join(root, String(pid), "cmdline"), cmd); };
  try {
    resetTmpGuard(); trackRun("job-9", { token: "t", booked: 0, stop: () => undefined }); noteRunDir("job-9", "/tmp/studio-clips-Zz9Zz9");
    const events: any[] = [], logs: string[] = [];
    let up = 1000;
    const write = async (cpu: number) => { await writeFile(join(root, "uptime"), `${up} 1`); await put(10, stat(10, "node", 1, 5, 1), "node\0dist/index.js"); await put(77, stat(77, "yt-dlp", 1, cpu, 10), `yt-dlp\0--proxy\0${SECRET}\0${LINK}`); await put(78, stat(78, "ffmpeg", 10, cpu, 10), `ffmpeg\0-i\0${LINK}\0/tmp/studio-clips-Zz9Zz9/x.mp4`); };
    await write(0);
    const t = startProcessWatch({ RENDER_INSTANCE_ID: "i1" }, (l) => logs.push(l), { look: () => lookAtProcesses(root), record: ((e: any) => events.push(e)) as any, self: 10, everyMs: 40 });
    await new Promise((ok) => setTimeout(ok, 25)); up = 1300; await write(300);
    for (let k = 0; k < 50 && !events.some((e) => e.props.stray_cpu > 0); k++) await new Promise((ok) => setTimeout(ok, 20));
    clearInterval(t!);
    const said = JSON.stringify([events, logs]), e = events.find((x) => x.props.stray_cpu > 0);
    assert.ok(e, "a reading was recorded"); assert.equal(e.name, "process_watch");
    assert.equal(e.props.top[0].stray, "no_parent"); assert.ok(e.props.top.some((x: any) => x.job === "job-9" && !x.stray));
    assert.ok(logs.some((l) => l.includes("no run owns")));
    for (const bad of ["hunter2", "proxy.example", "supabase", "token=", "--proxy", "x.mp4"]) assert.ok(!said.includes(bad), bad);
  } finally { resetTmpGuard(); await rm(root, { recursive: true, force: true }); }
});

test("off by its switch, and quiet where there is no /proc", async () => {
  assert.equal(startProcessWatch({ STUDIO_PROCESS_WATCH: "off" }), null);
  assert.equal(await lookAtProcesses("/nowhere-at-all"), null);
});
