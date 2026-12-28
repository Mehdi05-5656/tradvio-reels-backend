// A clip whose run was cheaper for carrying the Clone8 watermark: cut for real, then made again in the Editor and exported
// from Editing Studios; the mark is there each time, once. A run without it stays clean.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cutClip } from "../src/studio-clips.js";
import { renderProject } from "../src/studio-editor.js";
import { exportProject } from "../src/studios-export.js";
import { keptMarked } from "../src/clip-mark.js";

const hasAss = / ass /.test(String(spawnSync("ffmpeg", ["-hide_banner", "-filters"]).stdout));
const U = "11111111-1111-4111-8111-111111111111", JOB = "22222222-2222-4222-8222-222222222222";
function store() {
  const rows: Record<string, any[]> = {}, files = new Map<string, Buffer>();
  const from = (t: string) => {
    const eq: Array<[string, any]> = []; let patch: any = null;
    const hit = () => (rows[t] ??= []).filter((r) => eq.every(([k, v]) => r[k] === v));
    const done = () => { const h = hit(); if (patch) h.forEach((r) => Object.assign(r, patch)); return { data: h, error: null }; };
    const q: any = { select: () => q, eq: (k: string, v: any) => { eq.push([k, v]); return q; }, maybeSingle: async () => ({ data: done().data[0] ?? null, error: null }),
      update: (v: any) => { patch = v; return q; }, insert: (v: any) => { (rows[t] ??= []).push({ ...v }); return Promise.resolve({ error: null }); }, upsert: async () => ({ error: null }), then: (ok: any, no: any) => Promise.resolve(done()).then(ok, no) };
    for (const k of ["neq", "in", "is", "gte", "lt", "gt", "order", "limit", "not", "delete"]) q[k] ??= () => q;
    return q;
  };
  const sb: any = { from, rpc: async () => ({ data: { files: 0, bytes: 0 }, error: null }), storage: { from: (b: string) => ({
    upload: async (k: string, body: any) => { files.set(`${b}/${k}`, Buffer.from(body)); return { error: null }; }, remove: async () => ({ error: null }),
    download: async (k: string) => (files.has(`${b}/${k}`) ? { data: new Blob([new Uint8Array(files.get(`${b}/${k}`)!)]), error: null } : { data: null, error: { message: "Object not found" } }) }) } };
  return { sb, rows, files };
}
/** the share of near-white points in the mark's place, on the left and on the right, at a moment of the film */
async function white(file: string, t: number) {
  const px = (x: string) => { const o = spawnSync("ffmpeg", ["-v", "error", "-ss", String(t), "-i", file, "-frames:v", "1", "-vf", `scale=720:1280,crop=150:32:${x}:99,format=gray`, "-f", "rawvideo", "-"]).stdout; let n = 0; for (const v of o) if (v > 200) n++; return n / o.length; };
  return { left: px("20"), right: px("550") };
}
for (const mark of [true, false]) test(`a clip ${mark ? "with" : "without"} the mark: cut, made again in the Editor, exported from Editing Studios`, { skip: !hasAss && "this ffmpeg draws no subtitles" }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "mark-again-")), run = await mkdtemp(join(tmpdir(), "mark-run-"));
  try {
    const video = join(dir, "v.mp4");
    assert.equal(spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=0x203040:s=720x1280:r=30:d=20", "-f", "lavfi", "-i", "sine=f=330:d=20", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", video]).status, 0);
    const { sb, rows, files } = store(), env: any = { STUDIO_EDITOR_ENABLED: "true" }, logs: string[] = [], log = (l: string) => { logs.push(l); };
    await cutClip({ sb, u: U, dir: run, src: { video, audio: null, proxy: null, width: 720, height: 1280, fps: 30 }, format: "vertical", length: "standard", collectionId: "c", jobId: JOB, sourceTitle: "t", captions: null, ...(mark ? { mark: true } : {}),
      deps: { env, log, frame: async (x: any) => x.frames.map(() => ({ layout: "person", x: 0.5, speaker_visible: true })) } } as any, { rank: 1, start: 2, end: 17, title: "One", hook: "h", why: "w", score: 80, tags: [], transcript: "", words: [], speech: [] } as any);
    const p = rows.studio_projects?.[0]; assert.ok(p?.source_key, logs.join("\n")); assert.equal(keptMarked(p.source_key), mark);
    const look = async (what: string, key: string) => {
      const f = join(dir, `${what}.mp4`); await writeFile(f, files.get(`studio-uploads/${key}`)!);
      const a = await white(f, 3), b = await white(f, 12), on = (v: number) => (mark ? v > 0.25 : v === 0);
      assert.ok(on(a.left) && a.right === 0, `${what} at 3 s: ${JSON.stringify(a)}`); assert.ok(on(b.right) && b.left === 0, `${what} at 12 s: ${JSON.stringify(b)}`);
    };
    const asset = () => rows.studio_assets.find((a) => a.id === p.asset_id);
    await look("cut", asset().object_key);
    p.rev = 2; assert.equal(await renderProject(sb, p.id, { env, log } as any), true, logs.join("\n"));
    await look("editor", asset().object_key);
    const id = await exportProject(sb, p.id, { env, log } as any); assert.ok(id, logs.join("\n"));
    await look("studio", rows.studio_assets.find((a) => a.id === id).object_key);
  } finally { await rm(dir, { recursive: true, force: true }); await rm(run, { recursive: true, force: true }); }
});
