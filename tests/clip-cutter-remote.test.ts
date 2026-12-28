import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { cutClip, ffmpeg, runClipsJob, ClipsError, probeLocal } from "../src/studio-clips.js";
import { cleanSettings } from "../src/studio-caption-video.js";
import { RemoteClip, RemoteCutError, noteRemote, remoteCutOn, remotePaused, resetRemote, runTask, sweepTemp } from "../src/clip-cutter-remote.js";
import { look, render } from "../src/clip-cutter-worker.js";
import { markSuperseded, resetLeases } from "../src/studio-leases.js";
import { cutGate, resetCutGate } from "../src/studio-capacity.js";
import { resetCostsForTests } from "../src/studio-costs.js";
import { resetAlertsForTests } from "../src/vendor-alerts.js";
import { dayText, dayToReport, FAR_SOURCES, farDay, farSpendToday, lineNow, noteFarSpend, overDayLimit, readLine, resetStandby, startFarWatch } from "../src/clip-cutter-standby.js";

const U = "00000000-0000-4000-8000-000000000001";
const ON = { STUDIO_REMOTE_CUT: "on", STUDIO_REMOTE_CUT_KEY: "k-secret", STUDIO_REMOTE_CUT_WORKFLOW: "clip-cutter", STUDIO_REMOTE_CUT_MODE: "always" };
const FONTS = resolve("assets/caption-fonts");
const hasAss = (() => { try { return / ass /.test(execFileSync("ffmpeg", ["-hide_banner", "-filters"], { stdio: ["ignore", "pipe", "ignore"] }).toString()); } catch { return false; } })();

/** Storage over real HTTP, and Render's API answered by the machine's own code. */
async function world(o: { break?: (task: string, n: number) => any } = {}) {
  const files = new Map<string, Buffer>(), sent: any[] = [], runs = new Map<string, any>(), cancelled: string[] = []; let n = 0;
  const srv = createServer((q, r) => { const k = decodeURIComponent(q.url!.slice(1));
    if (q.method === "PUT") { const b: Buffer[] = []; q.on("data", (x) => b.push(x)); q.on("end", () => { files.set(k, Buffer.concat(b)); r.end("{}"); }); }
    else if (files.has(k)) r.end(files.get(k)); else { r.statusCode = 404; r.end(); } });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok)); srv.unref(); // (a failed check must not keep the tests open)
  const base = `http://127.0.0.1:${(srv.address() as any).port}`;
  const inserted: any[] = [];
  const q: any = { select: () => q, eq: () => q, neq: () => q, limit: async () => ({ data: [], error: null }), maybeSingle: async () => ({ data: null, error: null }), insert: (v: any) => { inserted.push(v); return Promise.resolve({ error: null }); }, upsert: async () => ({ error: null }) };
  const sb: any = { from: () => q, rpc: async () => ({ data: { files: 0, bytes: 0 }, error: null }), storage: { from: (b: string) => ({
    upload: async (k: string, body: Buffer) => { files.set(`${b}/${k}`, Buffer.from(body)); return { data: {}, error: null }; },
    createSignedUrl: async (k: string) => (files.has(`${b}/${k}`) ? { data: { signedUrl: `${base}/${encodeURIComponent(`${b}/${k}`)}` }, error: null } : { data: null, error: { message: "Object not found" } }),
    createSignedUploadUrl: async (k: string) => ({ data: { signedUrl: `${base}/${encodeURIComponent(`${b}/${k}`)}` }, error: null }),
    remove: async (ks: string[]) => { for (const k of ks) files.delete(`${b}/${k}`); return { data: [], error: null }; } }) } };
  const answer = (status: number, body: any) => new Response(status === 204 ? null : JSON.stringify(body), { status });
  const f: any = async (url: string, init: any = {}) => {
    if (!String(url).startsWith("https://api.render.com/v1/task-runs")) return fetch(url, init);
    if (init.method === "POST") {
      const b = JSON.parse(init.body); sent.push(b); const task = b.task.split("/")[1], k = ++n, bad = o.break?.(task, k);
      if (bad?.start) return answer(bad.start, { message: "no" });
      const id = `trn-${k}`, run: any = { status: bad?.status ?? "running", results: [], error: bad?.error }; runs.set(id, run);
      if (!bad) void (task === "look" ? look(b.input[0]) : render(b.input[0], FONTS)).then((x) => { run.results = [JSON.parse(JSON.stringify(x))]; run.status = "completed"; }, (e) => { run.status = "failed"; run.error = String(e.message); });
      return answer(202, { id });
    }
    const id = String(url).split("/").pop()!;
    if (init.method === "DELETE") { cancelled.push(id); return answer(204, null); }
    return answer(200, runs.get(id));
  };
  return { sb, files, sent, cancelled, inserted, f, close: () => new Promise((ok) => { srv.closeAllConnections(); srv.close(ok); }) };
}
const FAST = { poll_ms: 20, start_ms: 150, look_ms: 60_000, render_ms: 60_000, turn_ms: 60_000 };

test("the same clip, cut here and by the remote cutter: the same picture, sound, camera path, captions and still; nothing left behind", { skip: !existsSync(FONTS) }, async () => {
  resetRemote();
  const src = await mkdtemp(join(tmpdir(), "far-src-")), dirs: string[] = [];
  try {
    // a wide stretch with a camera cut, starting 3.2 s into the video, under the whole sound track (a lean run's shape)
    const whole = join(src, "w.mp4"), video = join(src, "v.mp4"), audio = join(src, "a.webm");
    await ffmpeg(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=1280x720:r=30:d=7", "-f", "lavfi", "-i", "smptebars=s=1280x720:r=30:d=7", "-f", "lavfi", "-i", "sine=f=330:d=14,volume='0.2+0.6*mod(t,2)':eval=frame", "-filter_complex", "[0:v][1:v]concat=n=2[v]", "-map", "[v]", "-map", "2:a", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", whole], { timeoutMs: 60_000 });
    await ffmpeg(["-v", "error", "-y", "-ss", "3.2", "-i", whole, "-an", "-c:v", "libx264", "-preset", "ultrafast", video], { timeoutMs: 60_000 });
    await ffmpeg(["-v", "error", "-y", "-i", whole, "-vn", "-c:a", "libopus", audio], { timeoutMs: 60_000 });
    const m: any = { rank: 1, start: 4.5, end: 12, title: "One", hook: "h", why: "w", score: 80, tags: [], transcript: "", words: [["Secret", 5, 5.6, "S1"], ["words.", 5.7, 6.4, "S1"]], speech: [[5, 6.4, "S1", "Secret words."]] };
    const cut = async (far: boolean) => {
      const w = await world(), dir = await mkdtemp(join(tmpdir(), "far-dir-")); dirs.push(dir); const seen: any[] = [];
      const deps: any = { env: ON, log: (l: string) => { throw new Error(l); }, fetch: w.f, frame: async (x: any) => { seen.push(x.frames.map((y: any) => [y.t, y.jpg.toString("base64").length])); return x.frames.map((y: any) => ({ layout: "person", x: y.t < 3 ? 0.3 : 0.7, speaker_visible: true })); } };
      const rc = far ? new RemoteClip({ env: ON, fetch: w.f, wait: FAST }, w.sb, dir, "1") : null;
      const r = await cutClip({ sb: w.sb, u: "u1", dir, src: { video, audio, proxy: null, width: 0, height: 0, fps: null, offset: 3.2 }, format: "vertical", length: "standard", collectionId: "c", jobId: "j", sourceTitle: "t", deps, far: rc, mark: hasAss, captions: hasAss ? { ...cleanSettings({}), keywords: false } : null } as any, m);
      await rc?.done();
      const clip = [...w.files].find(([k]) => k.startsWith("studio-uploads/"))![1], out = join(src, far ? "far.mp4" : "here.mp4"); await writeFile(out, clip);
      assert.deepEqual((await readdir(dir)).filter((f) => far || f !== "c1.ass"), [], "the run's folder is empty (this server's cutter keeps the small captions file until the run ends)");
      assert.equal([...w.files.keys()].filter((k) => k.includes("_cut/")).length, 0, "no temporary file is left in storage");
      assert.deepEqual([...w.files.keys()].map((k) => k.replace(/[0-9a-f-]{36}/g, "ID")).sort(), ["studio-outputs/u1/assets/ID.jpg", "studio-outputs/u1/captions/ID.json", "studio-uploads/u1/ID.mp4"], "the clip, its still and its words are stored, once");
      assert.equal(r.bytes, clip.length);
      await w.close(); return { out, seen, w, probe: w.inserted.find((x) => x.kind === "video").probe };
    };
    const here = await cut(false), far = await cut(true);
    const ssim = (await ffmpeg(["-v", "info", "-i", here.out, "-i", far.out, "-lavfi", "[0:v][1:v]ssim", "-f", "null", "-"])).match(/All:([0-9.]+)/)![1];
    assert.ok(Number(ssim) > 0.9999, `the pictures match (${ssim})`);
    const a = await probeLocal(here.out), b = await probeLocal(far.out);
    assert.deepEqual([b.w, b.h, b.fps], [a.w, a.h, a.fps]); assert.ok(Math.abs(a.seconds - b.seconds) < 0.03, `${a.seconds} ${b.seconds}`);
    // the sound lines up: what is left when one is taken from the other is far below the clip itself
    const vol = async (args: string[]) => Number((await ffmpeg(["-v", "info", ...args, "-f", "null", "-"])).match(/mean_volume: (-?[0-9.]+|-inf)/)![1].replace("-inf", "-200"));
    const left = await vol(["-i", here.out, "-i", far.out, "-filter_complex", "[1:a]volume=-1[n];[0:a][n]amix=inputs=2:normalize=0,volumedetect"]), full = await vol(["-i", here.out, "-af", "volumedetect"]);
    assert.ok(left < full - 25, `sound difference ${left} dB against ${full} dB`);
    assert.deepEqual(far.seen, here.seen, "the framing model sees the same stills");
    assert.deepEqual(far.probe.cuts, here.probe.cuts); assert.ok(far.probe.cuts.length > 0, "the camera path has its cut");
    // what Render is sent (and keeps for 30 days): no key, no words
    const sent = JSON.stringify(far.w.sent); assert.equal(far.w.sent.length, 2);
    assert.ok(!sent.includes("k-secret") && !/Secret words|words\./.test(sent), "no key and no words are sent");
  } finally { for (const d of [src, ...dirs]) await rm(d, { recursive: true, force: true }); }
});

test("off unless the switch, the key and the workflow are all there", () => {
  assert.equal(remoteCutOn({}, U), false); assert.equal(remoteCutOn({ STUDIO_REMOTE_CUT: "on" }, U), false);
  assert.equal(remoteCutOn({ ...ON, STUDIO_REMOTE_CUT: "off" }, U), false); assert.equal(remoteCutOn(ON, null), true);
  assert.equal(remoteCutOn({ ...ON, STUDIO_REMOTE_CUT: `x, ${U}` }, U), true); assert.equal(remoteCutOn({ ...ON, STUDIO_REMOTE_CUT: "x" }, U), false);
});

test("the admin buttons' Render key is used when the cutter has none of its own; with neither it is off", async () => {
  const { STUDIO_REMOTE_CUT_KEY: _k, ...none } = ON as any; assert.equal(remoteCutOn(none, U), false); assert.equal(remoteCutOn({ ...none, RENDER_API_KEY: "k-admin" }, U), true);
  const used = async (env: any) => { resetRemote(); let h = ""; const f: any = async (_u: string, i: any) => { h = i.headers.authorization; return new Response(JSON.stringify(i.method === "POST" ? { id: "t" } : { status: "completed", results: [{ ok: 1 }] })); }; await runTask({ env, fetch: f, wait: FAST }, "look", {}, 1000); return h; };
  assert.equal(await used({ ...none, RENDER_API_KEY: "k-admin" }), "Bearer k-admin"); assert.equal(await used({ ...ON, RENDER_API_KEY: "k-admin" }), `Bearer ${(ON as any).STUDIO_REMOTE_CUT_KEY}`);
});

test("a task that fails, never starts, runs too long or is refused is an error within its time, and is cancelled", async () => {
  for (const [bad, says, starts] of [[{ status: "failed", error: "boom" }, /failed: boom/, 1], [{ status: "pending" }, /did not start/, 1], [{ status: "running" }, /took over/, 1], [{ start: 401 }, /could not start look \(401\)/, 1]] as any[]) {
    resetRemote(); const w = await world({ break: () => bad });
    await assert.rejects(runTask({ env: ON, fetch: w.f, wait: FAST }, "look", {}, 200), (e: any) => e instanceof RemoteCutError && says.test(e.message));
    await new Promise((ok) => setTimeout(ok, 10));
    assert.equal(w.sent.length, starts); assert.equal(w.cancelled.length, bad.start ? 0 : 1); await w.close();
  }
  // a stopped run stops waiting at once
  resetRemote(); const w = await world({ break: () => ({ status: "running" }) }), stop = new AbortController(); setTimeout(() => stop.abort(), 60);
  await assert.rejects(runTask({ env: ON, fetch: w.f, wait: FAST, signal: stop.signal }, "look", {}, 60_000), /stopped/);
  assert.equal(w.cancelled.length, 1); await w.close();
});

test("a lost answer is repeated with the same key, so it never starts a second machine", async () => {
  resetRemote(); const keys: string[] = []; let k = 0;
  const f: any = async (_u: string, i: any) => { if (i.method === "POST") { keys.push(JSON.parse(i.body).idempotencyKey); if (++k === 1) throw new Error("socket closed"); return new Response(JSON.stringify({ id: "t" }), { status: 202 }); } return new Response(JSON.stringify({ status: "completed", results: [{ ok: 1 }] })); };
  assert.deepEqual(await runTask({ env: ON, fetch: f, wait: FAST }, "look", {}, 1000), { ok: 1 });
  assert.equal(keys.length, 2); assert.equal(keys[0], keys[1]);
});

test("three failures in ten minutes leave the remote cutter alone for ten minutes; a success clears the count", () => {
  resetRemote(); const t = 1e12;
  noteRemote(false, undefined, t); noteRemote(false, undefined, t); noteRemote(true, undefined, t); noteRemote(false, undefined, t); noteRemote(false, undefined, t);
  assert.equal(remotePaused(t), false); noteRemote(false, undefined, t); assert.equal(remotePaused(t + 1), true); assert.equal(remotePaused(t + 600_001), false); resetRemote();
});

test("the sweep removes only old days of the temporary folder", async () => {
  const now = Date.parse("2026-12-26T12:00:00Z"), gone: string[] = [];
  const tree: any = { "_cut": ["2026-12-24", "2026-12-25", "2026-12-26", "other"], "_cut/2026-12-24": ["a"], "_cut/2026-12-24/a": ["clip", "sound"] };
  const sb: any = { storage: { from: () => ({ list: async (p: string) => ({ data: (tree[p] ?? []).map((name: string) => ({ name })) }), remove: async (k: string[]) => { gone.push(...k); return {}; } }) } };
  await sweepTemp(sb, undefined, now); assert.deepEqual(gone, ["_cut/2026-12-24/a/clip", "_cut/2026-12-24/a/sound"]);
});

// ---- whole runs --------------------------------------------------------------------------------------------------
function runSb() {
  const calls: any[] = [], files = new Map<string, Buffer>();
  const q: any = { select: () => q, eq: () => q, neq: () => q, in: () => q, order: () => q, limit: () => q, update: () => q, insert: () => q, maybeSingle: () => q, single: () => q, then: (a: any, b: any) => Promise.resolve({ data: null, error: null }).then(a, b) };
  return { calls, sb: { from: () => q, rpc: async (fn: string, args: any) => { calls.push({ fn, args: JSON.parse(JSON.stringify(args)) }); await new Promise((ok) => setTimeout(ok, Math.random() * 6)); return { data: true, error: null }; },
    storage: { from: () => ({ download: async () => ({ data: null, error: { message: "no" } }), upload: async (k: string, b: Buffer) => { files.set(k, b); return { data: {}, error: null }; }, createSignedUrl: async (k: string) => ({ data: { signedUrl: `https://s/${k}` }, error: null }), remove: async () => ({}), list: async () => ({ data: [] }) }) } } as any };
}
const WORDS = Array.from({ length: 900 }, (_, k) => ({ text: k % 9 === 8 ? `w${k}.` : `w${k}`, start: k * 2, end: k * 2 + 1.5, speaker: "s1" }));
const N = 8;
const choose = async () => Array.from({ length: 13 }, (_, k) => ({ start_line: 4 + k * 7, end_line: 5 + k * 7, title: `T${k}`, hook: "h", why: "w", score: 95 - k, tags: [] }));
async function go(o: { env?: any; far?: any; here?: any; stretch?: any; line?: number; spent?: number; keep?: boolean; id?: string; hereMs?: number; farMs?: number } = {}) {
  if (!o.keep) resetRemote(); if (o.line) await readLine(lineSb(o.line), true, ON); if (o.spent) noteFarSpend(o.spent, { ...ON, ...o.env });
  const { sb, calls } = runSb(), log: string[] = [], st = { far: 0, farMax: 0, here: 0, hereMax: 0, farRanks: [] as number[], hereRanks: [] as number[], whole: 0 };
  const ok = (m: any) => ({ asset_id: `clip${m.rank}`, bytes: 1, seconds: m.end - m.start });
  const deps: any = { env: { ELEVENLABS_API_KEY: "x", ANTHROPIC_API_KEY: "x", STUDIO_CLIPS_LEAN: "on", STUDIO_CUT_SLOTS: "2", STUDIO_CLIPS_STRETCH_RETRY_MS: "1", ...ON, ...o.env }, plans: [], log: (l: string) => log.push(l),
    meta: async () => ({ id: "x", url: "u", title: "Show", channel: "C", description: "", seconds: 1800, thumbnail_url: null, chapters: [], replay: [] }),
    sound: async (_u: string, t: string) => { await writeFile(`${t}.webm`, "opus"); return `${t}.webm`; },
    stretch: o.stretch ?? (async (_u: string, a: number, _b: number, t: string) => { await writeFile(`${t}.webm`, "vp9"); return { file: `${t}.webm`, t0: a }; }),
    download: async (_u: string, t: string) => { st.whole++; await writeFile(t, "mp4"); },
    extractAudio: async (_s: any, t: string) => writeFile(t, "mp3"), loudness: async () => [], words: async () => ({ words: WORDS, events: [] }), choose,
    cut: async (c: any, m: any) => { st.here++; st.hereMax = Math.max(st.hereMax, st.here); st.hereRanks.push(m.rank); await new Promise((x) => setTimeout(x, o.hereMs ?? 8)); st.here--; return o.here ? o.here(c, m) : ok(m); },
    cutFar: async (c: any, m: any) => { st.far++; st.farMax = Math.max(st.farMax, st.far); st.farRanks.push(m.rank); await new Promise((x) => setTimeout(x, o.farMs ?? 5 + Math.random() * 25)); st.far--; if (o.far) await o.far(c, m); return ok(m); } };
  const out = await runClipsJob(sb, deps, { id: o.id ?? "job1", user_id: U, lease_token: "tok", asset_id: null, credits_reserved: 400, progress: {}, attempts: 1, options: { collection_id: "c", length: "standard", format: "vertical", price: { analysis: 100, per_clip: 14, lite: 12 }, count: N, platform: "youtube", url: "https://www.youtube.com/watch?v=L_Guz73e6fw", seconds: 1800 } } as any);
  const charged = calls.find((c) => c.fn === "studio_complete")?.args.p_credits_charged;
  const saves = calls.filter((c) => c.fn === "studio_renew").map((c) => c.args.p_progress), made = (saves.at(-1)?.made ?? []).map((x: any) => x.rank);
  return { out, st, log, charged, saves, made };
}
const FULL = 100 + N * 14;

test("a run cut remotely: several clips at once, each made exactly once, the progress only ever moves forward, charged the same", async () => {
  const r = await go();
  assert.equal(r.out, "done"); assert.equal(r.made.length, N); assert.equal(new Set(r.made).size, N); assert.equal(r.charged, FULL);
  assert.equal(r.st.farRanks.length, N); assert.equal(r.st.hereRanks.length, 0); assert.ok(r.st.farMax > 1 && r.st.farMax <= 4, `${r.st.farMax} at once`);
  const done = r.saves.map((p) => p.done ?? 0); assert.deepEqual(done, [...done].sort((a, b) => a - b));
});
test("switched off: this server's cutter alone, one clip at a time, exactly as before", async () => {
  const r = await go({ env: { STUDIO_REMOTE_CUT: "off" } });
  assert.equal(r.charged, FULL); assert.equal(r.st.farRanks.length, 0); assert.equal(r.st.hereMax, 1); assert.deepEqual(r.st.hereRanks, r.made);
});
test("the remote cutter down: every clip is still made here, one at a time, and it is left alone after three failures", async () => {
  const r = await go({ far: () => { throw new RemoteCutError("down"); } });
  assert.equal(r.out, "done"); assert.equal(r.made.length, N); assert.equal(new Set(r.made).size, N); assert.equal(r.charged, FULL);
  assert.equal(r.st.hereMax, 1, "a run keeps one place in this server's cutter"); assert.ok(r.st.farRanks.length < N, `${r.st.farRanks.length} tried`);
});
test("some clips fail there: those alone are cut here", async () => {
  const r = await go({ far: (_c: any, m: any) => { if (m.rank === 3) throw new Error("machine lost"); } });
  assert.equal(r.made.length, N); assert.deepEqual(r.st.hereRanks, [3]); assert.equal(r.charged, FULL);
});
test("a full library stops the run after the clips under way, charged for what was made; it is not tried again here", async () => {
  const r = await go({ far: (_c: any, m: any) => { if (m.rank === 2) throw new ClipsError("storage_full", "Your plan stores up to 10 GB", 409); } });
  assert.equal(r.out, "done"); assert.equal(r.st.hereRanks.length, 0); assert.ok(r.made.length >= 1 && r.made.length < N); assert.equal(r.charged, 100 + r.made.length * 14);
});
test("one failed stretch still costs only its own clip: a spare takes its place and the whole video is never fetched", async () => {
  const r = await go({ stretch: async (_u: string, a: number, _b: number, t: string) => { if (/lean-2$/.test(t)) throw new Error("refused"); await writeFile(`${t}.webm`, "x"); return { file: `${t}.webm`, t0: a }; } });
  assert.equal(r.out, "done"); assert.equal(r.st.whole, 0); assert.equal(r.made.length, N); assert.ok(!r.made.includes(2)); assert.equal(r.charged, FULL);
});
test("two failed stretches at once: tried once more each, the run stays lean, never the whole video", async () => {
  const tries = new Map<string, number>();
  const r = await go({ env: { STUDIO_CLIPS_STRETCH_RESCUE_MS: "5" }, stretch: async (_u: string, a: number, _b: number, t: string) => { const n = (tries.get(t) ?? 0) + 1; tries.set(t, n); if (/lean-[23]$/.test(t) && n <= 2) throw new Error("refused"); await writeFile(`${t}.webm`, "x"); return { file: `${t}.webm`, t0: a }; } });
  assert.equal(r.out, "done"); assert.equal(r.st.whole, 0); assert.equal(r.made.length, N); assert.equal(new Set(r.made).size, N); assert.ok(r.made.includes(2) && r.made.includes(3)); assert.equal(r.charged, FULL);
});
test("the lease lost while clips are cut: the run leaves quietly, nothing is charged, and no clip is still being cut", async () => {
  let live = 0; resetRemote();
  const r = await go({ far: async () => { live++; await new Promise((x) => setTimeout(x, 30)); live--; throw new ClipsError("lease_lost", "lease lost"); } });
  assert.equal(r.charged, undefined); assert.equal(live, 0);
});
test("a newer server comes up while clips are cut remotely: those under way are finished and kept, no other is started, the run goes back uncharged", async () => {
  resetLeases(); let live = 0, begun = 0;
  try {
    const r = await go({ far: async () => { live++; if (++begun === 2) markSuperseded(); await new Promise((x) => setTimeout(x, 20)); live--; } });
    assert.equal(r.out, "handed over"); assert.equal(r.charged, undefined); assert.equal(live, 0);
    assert.ok(r.made.length >= 2 && r.made.length <= 4, `${r.made.length} kept`); assert.equal(r.st.farRanks.length, r.made.length, "nothing cut is lost, nothing new is started");
    assert.equal(r.st.hereRanks.length, 0, "and none is cut here instead");
  } finally { resetLeases(); }
});
test("the newer server comes while clips wait for a remote place: they are left to it, not cut here", async () => {
  resetLeases(); let begun = 0;
  try {
    const r = await go({ env: { STUDIO_REMOTE_CUT_SLOTS: "1" }, far: async () => { if (++begun === 1) markSuperseded(); } });
    assert.equal(r.out, "handed over"); assert.equal(r.st.farRanks.length, 1); assert.equal(r.made.length, 1); assert.equal(r.st.hereRanks.length, 0);
    assert.ok(!r.log.some((l) => /instead of remotely/.test(l)), "it is not taken for a failure");
  } finally { resetLeases(); }
});

// ---- on standby (Dec 26 2026) -------------------------------------------------------------------------------------------
const STANDBY = { STUDIO_REMOTE_CUT_MODE: undefined };
const lineSb = (count: number) => { const q: any = { select: () => q, eq: () => q, lt: () => q, then: (a: any) => Promise.resolve({ count, error: null }).then(a) }; return { from: () => q }; };
test("standby, no line: the extra machines are never used and the run cuts one clip at a time here", async () => {
  resetCutGate();
  const r = await go({ env: STANDBY });
  assert.equal(r.out, "done"); assert.equal(r.charged, FULL); assert.equal(r.st.farRanks.length, 0); assert.equal(r.st.hereMax, 1); assert.equal(r.made.length, N);
});
test("standby, people waiting: this server and the extra machines cut together, each clip once, the price the same", async () => {
  resetCutGate();
  const r = await go({ env: STANDBY, line: 3 });
  assert.equal(r.out, "done"); assert.equal(r.charged, FULL); assert.equal(r.made.length, N); assert.equal(new Set(r.made).size, N);
  assert.ok(r.st.farRanks.length >= 3 && r.st.hereRanks.length >= 1, `${r.st.farRanks.length} there, ${r.st.hereRanks.length} here`); assert.equal(r.st.hereMax, 1);
});
test("standby, this server's cutter full: the clip goes to an extra machine instead of waiting", async () => {
  resetCutGate(); const g = cutGate({ STUDIO_CUT_SLOTS: "2" }); let free: any; const held = new Promise((ok) => { free = ok; });
  const busy = [g.run(() => held as any), g.run(() => held as any)];
  try { const r = await go({ env: STANDBY }); assert.equal(r.out, "done"); assert.equal(r.st.hereRanks.length, 0); assert.equal(r.st.farRanks.length, N); }
  finally { free(); await Promise.all(busy); resetCutGate(); }
});
test("standby with a line but the account not covered, or the day's limit passed: cut here, no run fails", async () => {
  for (const o of [{ env: { ...STANDBY, STUDIO_REMOTE_CUT: "someone-else" }, line: 3 }, { env: { ...STANDBY, STUDIO_REMOTE_CUT_DAY_USD: "5" }, line: 3, spent: 6 }]) {
    resetCutGate(); const r = await go(o); assert.equal(r.out, "done"); assert.equal(r.st.farRanks.length, 0); assert.equal(r.charged, FULL);
  }
});
test("the line: only runs waiting while this server is full; a stale reading is not trusted", async () => {
  resetCutGate(); resetStandby(); const env: any = { ...ON, STUDIO_CUT_SLOTS: "2" }, t = Date.now();
  await readLine(lineSb(4), false, env, t); assert.equal(lineNow(env, t), false, "places free: they wait for their own earlier runs");
  await readLine(lineSb(4), true, env, t); assert.equal(lineNow(env, t), true); assert.equal(lineNow(env, t + 5 * 60_000), false);
  await readLine(lineSb(0), true, env, t); assert.equal(lineNow(env, t), false);
});
test("the safety limit: one email at half, one when it stops, back on after midnight Pacific", async () => {
  resetStandby(); resetAlertsForTests(); const env: any = { ...ON, STUDIO_REMOTE_CUT_DAY_USD: "100" }, logs: string[] = [], log = (l: string) => { if (l.startsWith("[alert]")) logs.push(l); }, t = Date.parse("2026-12-28T20:00:00Z");
  noteFarSpend(49, env, t, log); assert.equal(logs.length, 0);
  noteFarSpend(2, env, t, log); noteFarSpend(2, env, t, log); assert.equal(logs.length, 1); assert.equal(overDayLimit(env, t), false);
  noteFarSpend(50, env, t, log); noteFarSpend(1, env, t, log); assert.equal(logs.length, 2); assert.match(logs[1], /were stopped/); assert.equal(overDayLimit(env, t), true);
  assert.equal(overDayLimit(env, Date.parse("2026-12-29T07:59:00Z")), true); assert.equal(overDayLimit(env, Date.parse("2026-12-29T08:01:00Z")), false);
});
test("a machine that ran and failed is still counted in the cost", async () => {
  resetRemote(); resetCostsForTests(); const w = await world({ break: () => ({ status: "failed", error: "boom" }) }), dir = await mkdtemp(join(tmpdir(), "far-cost-"));
  try {
    const f: any = async (u: string, i: any = {}) => { const r = await w.f(u, i); if (i.method === "DELETE" || i.method === "POST") return r; f.n = (f.n ?? 0) + 1; return f.n < 4 ? new Response(JSON.stringify({ status: "running" })) : r; };
    const rc = new RemoteClip({ env: ON, fetch: f, wait: FAST }, w.sb, dir, "1"); await rc.handOver({ video: "https://x/v.mp4", audio: null }, 0, async () => undefined);
    await assert.rejects(rc.look(0, 5, true)); await rc.done();
    assert.ok(farSpendToday() > 0);
  } finally { await w.close(); await rm(dir, { recursive: true, force: true }); }
});
test("the midnight email: the day that ended, only the extra machines, once across restarts, a quiet day too", async () => {
  const at = (s: string) => dayToReport(Date.parse(s));
  assert.equal(at("2026-12-29T08:01:00Z"), null); assert.equal(at("2026-12-29T08:03:00Z"), "2026-12-28"); assert.equal(at("2026-12-29T22:00:00Z"), null); assert.equal(at("2027-07-02T07:03:00Z"), "2027-07-01", "summer time");
  const rows = [{ job_id: "a", source: FAR_SOURCES.machine, usd: 0.3 }, { job_id: "a", source: FAR_SOURCES.machine, usd: 0.2 }, { job_id: "b", source: FAR_SOURCES.machine, usd: 0.1 }, { job_id: "a", source: FAR_SOURCES.data, usd: 0.4 }];
  const seen: any[] = [], events: any[] = [];
  const sb = { from: (t: string) => { const w: any = { t }; const q: any = { select: () => q, eq: () => q, in: (_c: string, v: any) => { w.in = v; return q; }, gte: (_c: string, v: any) => { w.from = v; return q; }, lt: (_c: string, v: any) => { w.to = v; return q; }, order: () => q, range: () => q, limit: () => q,
    then: (a: any) => { if (t === "studio_costs") seen.push(w); return Promise.resolve({ data: t === "studio_events" ? events : w.from.startsWith("2026-12-28") ? rows : [], error: null }).then(a); } }; return q; } };
  const d = await farDay(sb, "2026-12-28"); assert.deepEqual([Math.round(d.usd * 100), d.clips, d.runs], [100, 3, 2]); assert.deepEqual([seen[0].from, seen[0].to], ["2026-12-28T08:00:00.000Z", "2026-12-29T08:00:00.000Z"]);
  const m = dayText(d); assert.match(m.subject, /\$1\.00 on Monday, December 28/); assert.match(m.text, /3 clips, in 2 runs/); assert.match(dayText({ ...d, usd: 0, clips: 0 }).subject, /\$0\.00/);
  for (const had of [false, true]) {
    resetStandby(); resetAlertsForTests(); events.length = 0; if (had) events.push({ id: 1 }); const logs: string[] = [];
    const timer = startFarWatch(() => sb, { env: ON as any, log: (l: string) => logs.push(l), now: () => Date.parse("2026-12-29T08:03:00Z"), everyMs: 5 }); await new Promise((ok) => setTimeout(ok, 60)); clearInterval(timer!);
    assert.equal(logs.filter((l) => /^\[alert\] Extra cutting machines/.test(l)).length, had ? 0 : 1, logs.join("|"));
  }
  assert.equal(startFarWatch(() => sb, { env: {} }), null, "nothing runs when it is not set up");
});

// ---- everyone, at the smaller limit (owner, Dec 26 2026): 2 clips of a run at once, 5 on the machines in all ------------
const SMALL = { STUDIO_REMOTE_CUT: "on", STUDIO_REMOTE_CUT_MODE: "", STUDIO_REMOTE_CUT_PER_RUN: "2", STUDIO_REMOTE_CUT_SLOTS: "5", STUDIO_CUT_SLOTS: "4" };
/** Nine runs, five places, as the Clips loop gives them out; one clip takes 60 ms here and 85 on a machine (as measured:
 *  about 45 s and 64 s). Everything on that clock, 750 times real: a run's look for a line (2 s) and the loop's reading of
 *  it (10 s) too, or a 2 s pause would weigh as much as 30 clips. */
const realTimeout = globalThis.setTimeout;
async function crowd(o: { env?: any; far?: any } = {}) {
  resetRemote(); resetCutGate(); const env = { ...ON, ...SMALL, ...o.env }, ends: number[] = [], runs: any[] = []; let next = 0, on = 0, onMax = 0; const t0 = Date.now();
  (globalThis as any).setTimeout = (f: any, ms?: number, ...a: any[]) => realTimeout(f, ms === 2_000 ? 3 : ms, ...a);
  const reader = setInterval(() => void readLine(lineSb(Math.max(0, 9 - next)), next < 9, env), 13);
  const seat = async () => { while (next < 9) { const k = next++; await readLine(lineSb(9 - next), next < 9, env);
    const r = await go({ keep: true, id: `job${k}`, env, hereMs: 60, farMs: 85, far: async (c: any, m: any) => { on++; onMax = Math.max(onMax, on); try { await new Promise((x) => setTimeout(x, 1)); await o.far?.(c, m); } finally { on--; } } });
    ends.push(Date.now() - t0); runs.push(r); } };
  try { await Promise.all(Array.from({ length: 5 }, seat)); } finally { clearInterval(reader); globalThis.setTimeout = realTimeout; }
  return { runs, ends, onMax, busy: cutGate(env).busy, far: runs.reduce((a, r) => a + r.st.farRanks.length, 0) };
}
const whole = (c: any) => { for (const r of c.runs) { assert.equal(r.out, "done"); assert.equal(r.made.length, N); assert.equal(new Set(r.made).size, N); assert.equal(r.charged, FULL); } assert.equal(c.busy, 0, "every place given back"); };
test("a crowd at the smaller limit: nine runs all come out whole and at the same price, sooner than on this server alone", async () => {
  const off = await crowd({ env: { STUDIO_REMOTE_CUT: "off" } }), on = await crowd();
  whole(off); whole(on); assert.equal(off.far, 0); assert.ok(on.far > 0); assert.equal(on.runs.length, 9);
  for (const r of on.runs) assert.ok(r.st.farMax <= 2, `${r.st.farMax} of one run at once`);
  const avg = (x: number[]) => x.reduce((a, b) => a + b, 0) / x.length;
  console.log(`# crowd: average end ${Math.round(avg(off.ends))} -> ${Math.round(avg(on.ends))}, last ${Math.max(...off.ends)} -> ${Math.max(...on.ends)}, machines cut ${on.far} of ${9 * N}`);
  assert.ok(avg(on.ends) < avg(off.ends) * 0.9, `${avg(on.ends)} vs ${avg(off.ends)}`);
});
test("a crowd with every machine failing, or one in three: nobody loses a clip or pays more", async () => {
  whole(await crowd({ far: () => { throw new RemoteCutError("down"); } }));
  let k = 0; whole(await crowd({ far: () => { if (++k % 3 === 0) throw new Error("machine lost"); } }));
});
test("a restart in the middle of a crowd: every run goes back uncharged with its clips kept, none cut twice, no place held", async () => {
  resetLeases(); const t = setTimeout(markSuperseded, 220);
  try { const c = await crowd();
    assert.ok(c.runs.some((r) => r.out === "handed over")); assert.equal(c.busy, 0);
    for (const r of c.runs) { if (r.out === "handed over") assert.equal(r.charged, undefined); else assert.equal(r.charged, FULL);
      const cut = [...r.st.farRanks, ...r.st.hereRanks]; assert.equal(new Set(cut).size, cut.length); assert.equal(new Set(r.made).size, r.made.length); assert.ok(cut.length - r.made.length <= 0, "every clip cut is kept"); }
  } finally { clearTimeout(t); resetLeases(); }
});
