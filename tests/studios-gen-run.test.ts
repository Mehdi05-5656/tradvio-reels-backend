import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { apply, applyAll, clipFrom, fromUpload, mainTrack, mergeTakes, resolveTakes, takeMedia, type CompositionDoc } from "../src/composition.js";
import { applyJobs, checkGen, startGen, waitingJobs, withVersion, MAX_RUNNING_TAKES } from "../src/studios-gen-run.js";
import { compositionArgs } from "../src/studios-render.js";
import { PLANS } from "../src/studio.js";

const U = "11111111-1111-4111-8111-111111111111";
const base = (): CompositionDoc => applyAll(fromUpload({ key: `${U}/a.mp4`, bucket: "studio-uploads", seconds: 20, width: 1280, height: 720, fps: 30, has_audio: true }), [{ op: "split", item: "v1", t: 6 }, { op: "split", item: "v2", t: 11 }]);
const ver = (id: string, state: any, job = `job-${id}`) => ({ id, op: "swap" as const, params: { ask: "x" }, range: { in: 6, out: 11 }, quality: "final" as const, job_id: job, key: null, state, credits: 60 });
const ff = (args: string[]) => spawnSync("ffmpeg", args, { encoding: "utf8" });

test("a Generate request names a real edit, a real ask and a piece of the main track", () => {
  const c = base();
  assert.equal(checkGen(c, { item: "v2", op: "swap", ask: "the bottle becomes a can" }).item.id, "v2");
  assert.throws(() => checkGen(c, { item: "v2", op: "extend", ask: "two more seconds" }), (e: any) => e.code === "op_unavailable");
  assert.throws(() => checkGen(c, { item: "v2", op: "swap", ask: " " }), (e: any) => e.code === "ask_missing");
  assert.throws(() => checkGen(c, { item: "zz", op: "swap", ask: "a can" }), (e: any) => e.code === "item_missing");
  let busy = c; for (let i = 1; i <= MAX_RUNNING_TAKES; i++) busy = withVersion(busy, "v1", ver(`g${i}`, "queued"));
  assert.throws(() => checkGen(busy, { item: "v2", op: "swap", ask: "a can" }), (e: any) => e.code === "too_many_takes");
});

test("jobs move takes along: running, then done (a file, picked when it is the first), or failed", () => {
  let c = withVersion(withVersion(base(), "v3", ver("g1", "queued")), "v3", ver("g2", "queued"));
  assert.deepEqual(waitingJobs(c), ["job-g1", "job-g2"]);
  assert.equal(applyJobs(c, [{ id: "job-g1", status: "queued", outputs: null }]), null);
  c = applyJobs(c, [{ id: "job-g1", status: "running", outputs: null }])!;
  c = applyJobs(c, [{ id: "job-g1", status: "done", outputs: [{ kind: "video", key: `${U}/job-g1/t/1.mp4`, duration: 5.04 }] }, { id: "job-g2", status: "failed", outputs: null }])!;
  const v3 = mainTrack(c).items.find((i) => i.id === "v3")!;
  assert.deepEqual(v3.gen!.versions.map((v) => [v.id, v.state, v.key]), [["g1", "done", `${U}/job-g1/t/1.mp4`], ["g2", "failed", null]]);
  assert.equal(v3.gen!.take, "g1");
  assert.equal(c.media[takeMedia("g1")].key, `${U}/job-g1/t/1.mp4`);
  assert.deepEqual(waitingJobs(c), []);
});

test("a picked take plays its file; a clip's layout still lines up with the recording", () => {
  let c = withVersion(base(), "v2", ver("g1", "queued"));
  c = applyJobs(c, [{ id: "job-g1", status: "done", outputs: [{ kind: "video", key: "k", duration: 5 }] }])!;
  const r = mainTrack(resolveTakes(c)).items;
  assert.deepEqual([r[1].media, r[1].in, r[1].out, r[1].at], [takeMedia("g1"), 0, 5, 6]);
  assert.equal(mainTrack(resolveTakes(apply(c, { op: "pick_take", item: "v2", version: null }))).items[1].media, "m1"); // back to the original
  const clip: any = { trim: { in: 100, out: 130 } };
  const moved = clipFrom(clip, 106, 0);
  // the layout reads clip time as (played time - trim.in): take time 0 must be clip time 6 (recording 106)
  assert.equal(0 - moved.trim.in, 6);
  assert.equal(2.5 - moved.trim.in, 8.5);
});

test("the person's edits and the server's takes merge both ways", () => {
  const server = applyJobs(withVersion(base(), "v2", ver("g1", "queued")), [{ id: "job-g1", status: "done", outputs: [{ kind: "video", key: "k1", duration: 5 }] }])!;
  // the person split v3 and added a title while the take was rendering
  const local = applyAll(withVersion(base(), "v2", ver("g1", "queued")), [{ op: "split", item: "v3", t: 15 }, { op: "add_text", text: "wait", at: 0, dur: 2 }]);
  const m = mergeTakes(local, server);
  assert.equal(mainTrack(m).items.length, 4); // their split kept
  assert.equal(m.tracks.find((t) => t.kind === "text")!.items.length, 1); // their text kept
  const v2 = mainTrack(m).items.find((i) => i.id === "v2")!;
  assert.equal(v2.gen!.versions[0].state, "done"); assert.equal(v2.gen!.take, "g1");
  assert.ok(m.media[takeMedia("g1")]);
  assert.equal(mergeTakes(m, server), m); // nothing new: the same doc back
  // a take started elsewhere shows up on the item
  const elsewhere = withVersion(server, "v1", ver("g9", "queued"));
  assert.equal(mainTrack(mergeTakes(m, elsewhere)).items[0].gen!.versions[0].id, "g9");
});

/** A stand-in for Supabase storage and the job RPC. */
function fakeDb(files: Record<string, Buffer>, rpc: (name: string, args: any) => any) {
  // its links really give the files
  const net = globalThis.fetch;
  globalThis.fetch = (async (u: any, o: any) => { const m = /^https:\/\/signed\.example\/(.+)\?t=1$/.exec(String(u)); return m ? (files[m[1]] ? new Response(new Uint8Array(files[m[1]])) : new Response("", { status: 404 })) : net(u, o); }) as any;
  return { storage: { from: (b: string) => ({
    download: async (k: string) => (files[`${b}/${k}`] ? { data: new Blob([files[`${b}/${k}`]]), error: null } : { data: null, error: new Error("nf") }),
    upload: async (k: string, body: Buffer) => { files[`${b}/${k}`] = Buffer.from(body); return { error: null }; },
    createSignedUrl: async (k: string) => ({ data: { signedUrl: `https://signed.example/${b}/${k}?t=1` }, error: null }),
  }) }, rpc: async (n: string, a: any) => rpc(n, a) } as any;
}

test("Move camera / Change angle are sent at 30 fps (blended, never repeated frames) with a 0.45 s tail, cut back and held to the range (Dec 3 2026)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gen-"));
  try {
    const src = join(dir, "a.mp4");
    assert.equal(ff(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=1280x720:r=24:d=20", "-f", "lavfi", "-i", "sine=duration=20", "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", src]).status, 0);
    const files: Record<string, Buffer> = { [`studio-uploads/${U}/a.mp4`]: await readFile(src) };
    let call: any = null;
    const sb = fakeDb(files, (n, a) => { call = { n, a }; return { data: { id: "job-9" }, error: null }; });
    const p = { id: "p1", user_id: U, source_key: null, doc: null };
    await startGen(sb, p, base(), { item: "v2", op: "angle", ask: "34left:close" }, PLANS, { sceneCuts: async () => [], contentBox: async () => null } as any);
    assert.equal(call.a.p_options.endpoint, "bytedance/seedance-2.5/video-edit");
    assert.deepEqual({ hold: call.a.p_options.studios.hold, trim: call.a.p_options.studios.trim }, { hold: 5, trim: 5 });
    assert.equal(call.a.p_options.studios.fit, undefined); // never stretched
    assert.match(call.a.p_options.params.prompt, /second camera the person does not know about/);
    const cutKey = Object.keys(files).find((k) => k.includes("/range-g1-"))!;
    const j = JSON.parse(spawnSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,r_frame_rate:format=duration", "-of", "json", "-i", "pipe:0"], { input: files[cutKey] }).stdout.toString());
    assert.equal(j.streams.find((s: any) => s.codec_type === "video").r_frame_rate, "30/1");
    assert.ok(Math.abs(Number(j.format.duration) - 5.45) < 0.05, j.format.duration); // 5 s range + 0.45 s tail
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("Generate cuts the piece at its own frame rate, holds the credits in an instrument job and records the take", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gen-"));
  try {
    const src = join(dir, "a.mp4");
    assert.equal(ff(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=1280x720:r=30:d=20", "-f", "lavfi", "-i", "sine=duration=20", "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", src]).status, 0);
    const files: Record<string, Buffer> = { [`studio-uploads/${U}/a.mp4`]: await readFile(src) };
    let call: any = null;
    const sb = fakeDb(files, (n, a) => { call = { n, a }; return { data: { id: "job-123" }, error: null }; });
    const p = { id: "p1", user_id: U, source_key: null, doc: null };
    const { comp, version } = await startGen(sb, p, base(), { item: "v2", op: "swap", ask: "the bottle becomes a red can" }, PLANS);
    assert.equal(call.n, "studio_create_job");
    assert.equal(call.a.p_tool, "instrument");
    assert.equal(call.a.p_credits, version.credits);
    assert.equal(call.a.p_options.endpoint, "kling-video/v4.0/video-edit"); // Kling 4.0 since Dec 2 2026
    assert.match(call.a.p_options.params.video_url, /^https:\/\/signed\.example\/studio-outputs\/11111111-[^/]+\/studios\/p1\/range-g1-/);
    assert.match(call.a.p_options.params.prompt, /^Replace: the bottle becomes a red can\. Keep everything else exactly the same/);
    assert.deepEqual(call.a.p_options.studios, { project_id: "p1", item: "v2", version: "g1", op: "swap" });
    const cutKey = Object.keys(files).find((k) => k.includes("/range-g1-"))!;
    const probe = spawnSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,r_frame_rate:format=duration", "-of", "json", "-i", "pipe:0"], { input: files[cutKey] });
    const j = JSON.parse(probe.stdout.toString());
    assert.ok(Math.abs(Number(j.format.duration) - 5) < 0.1, j.format.duration);
    assert.equal(j.streams.find((s: any) => s.codec_type === "video").r_frame_rate, "30/1");
    assert.ok(j.streams.some((s: any) => s.codec_type === "audio"));
    assert.deepEqual([version.id, version.state, version.job_id, version.range], ["g1", "queued", "job-123", { in: 6, out: 11 }]);
    assert.equal(mainTrack(comp).items[1].gen!.versions[0].id, "g1");
    // not enough credits: a clear 402, nothing recorded
    const poor = fakeDb(files, () => ({ data: null, error: { message: "insufficient_credits" } }));
    await assert.rejects(startGen(poor, p, base(), { item: "v2", op: "swap", ask: "a can" }, PLANS), (e: any) => e.code === "not_enough_credits" && e.status === 402);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("the render plays a picked take's picture with the original sound", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gen-r-"));
  try {
    const src = join(dir, "a.mp4"), take = join(dir, "t.mp4"), out = join(dir, "o.mp4");
    assert.equal(ff(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=1280x720:r=30:d=20", "-f", "lavfi", "-i", "sine=duration=20", "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", src]).status, 0);
    assert.equal(ff(["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=red:s=1280x720:r=24:d=5", "-c:v", "libx264", "-pix_fmt", "yuv420p", take]).status, 0); // silent, like an edit can be
    let c = withVersion(base(), "v2", ver("g1", "queued"));
    c = applyJobs(c, [{ id: "job-g1", status: "done", outputs: [{ kind: "video", key: "k", duration: 5 }] }])!;
    c = { ...c, canvas: { ...c.canvas, w: 360, h: 640 } };
    const plan = compositionArgs(c, { m1: { path: src, w: 1280, h: 720, fps: 30, has_audio: true }, [takeMedia("g1")]: { path: take, w: 1280, h: 720, fps: 24, has_audio: false } }, out);
    const r = ff(plan.args); assert.equal(r.status, 0, r.stderr);
    // at 8 s (inside the take) the picture is red; the sound is there all the way
    const px = spawnSync("ffmpeg", ["-v", "error", "-ss", "8", "-i", out, "-frames:v", "1", "-vf", "scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
    const [R, G, B] = [...px.stdout];
    assert.ok(R > 200 && G < 60 && B < 60, `pixel ${R},${G},${B}`);
    const vol = ff(["-v", "info", "-ss", "7", "-t", "2", "-i", out, "-af", "volumedetect", "-f", "null", "-"]).stderr;
    const mean = Number(/mean_volume: (-?[0-9.]+) dB/.exec(vol)?.[1]);
    assert.ok(mean > -40, `sound inside the take: ${mean} dB`);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
