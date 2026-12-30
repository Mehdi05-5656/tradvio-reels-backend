import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { applyAll, fromUpload, takeMedia, type CompositionDoc } from "../src/composition.js";
import { wordsKey } from "../src/studio-caption-video.js";
import { assColor, clipWordsInRecording, exportProject, speechFrom, textAss, wordsOnTimeline, wrapText } from "../src/studios-export.js";

const ff = (args: string[]) => spawnSync("ffmpeg", args, { encoding: "utf8" });
const measure = (s: string, _f: any, px: number) => s.length * px * 0.55;

test("ASS colours: #RRGGBB(AA) become &HAABBGGRR", () => {
  assert.equal(assColor("#FFD84D"), "&H004DD8FF");
  assert.equal(assColor("#0000008C"), "&H73000000");
  assert.equal(assColor("#FFFFFF"), "&H00FFFFFF");
});

test("text layers become one ASS file with each layer at its time, place, look and entrance", () => {
  let d = fromUpload({ key: "u/a.mp4", seconds: 20, width: 720, height: 1280, fps: 25, has_audio: true });
  d = applyAll(d, [{ op: "add_text", text: "I almost didn't post this one, honestly", at: 0, dur: 2.5, style: "hook", anim: "pop" }, { op: "add_text", text: "part {2}", at: 9, dur: 2, style: "bold", anim: "fade", box: { x: 0.1, y: 0.7, w: 0.8, h: 0.1 } }]);
  const ass = textAss(d, { w: 1080, h: 1920 }, measure)!;
  assert.match(ass, /PlayResX: 1080\nPlayResY: 1920/);
  assert.match(ass, /Style: hook,Poppins ExtraBold,81,/);
  const lines = ass.split("\n").filter((l) => l.startsWith("Dialogue:"));
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^Dialogue: 0,0:00:00\.00,0:00:02\.50,hook,,0,0,0,,\{\\an5\\pos\(540,384\)\\fscx70\\fscy70\\t\(0,250,\\fscx100\\fscy100\)\\fad\(0,200\)\}.+\\N.+/); // wrapped
  assert.match(lines[1], /0:00:09\.00,0:00:11\.00,bold,.*\\pos\(540,1440\)\\fad\(250,200\)\}PART 2$/); // upper case, braces removed
  assert.equal(textAss(fromUpload({ key: "k", seconds: 5, width: 1, height: 1, fps: 30, has_audio: true }), { w: 1080, h: 1920 }, measure), null);
  assert.deepEqual(wrapText("one two three four", 9 * 10 * 0.55 * 1.01, (s) => s.length * 10 * 0.55), ["one two", "three", "four"]);
});

test("the clip's words land on the timeline through the edits, and speech is merged for ducking", () => {
  let d = fromUpload({ key: "u/a.mp4", seconds: 30, width: 720, height: 1280, fps: 25, has_audio: true });
  d = applyAll(d, [{ op: "cut_range", from: 4, to: 6 }, { op: "speed", item: "v2", speed: 2 }]);
  const words = clipWordsInRecording([["hi", 0.5, 0.8, null], ["cut", 4.5, 4.9, null], ["fast", 10, 10.4, null], ["more", 10.5, 10.8, null]], 1, [2], [{ i: 0, text: "Hey" }]);
  assert.deepEqual(words.map((w) => [w.text, w.start, w.key]), [["Hey", 1.5, false], ["cut", 5.5, false], ["fast", 11, true], ["more", 11.5, false]]);
  const tw = wordsOnTimeline(d, "m1", words);
  assert.deepEqual(tw.map((w) => [w.text, w.start, w.end]), [["Hey", 1.5, 1.8], ["fast", 6.5, 6.7], ["more", 6.75, 6.9]]); // "cut" was cut; the rest is 2x faster after 4 s
  assert.deepEqual(speechFrom(tw), [[1.5, 1.8], [6.5, 6.9]]);
});

/** A stand-in for Supabase: one project row, files in memory, inserted library rows kept. */
function fakeDb(project: any, files: Record<string, Buffer>) {
  const rows: Record<string, any[]> = { studio_projects: [project], studio_assets: [] };
  const q = (table: string) => {
    let filt: Array<[string, any]> = [], patch: any = null, insert: any = null;
    const self: any = {
      select: () => self, eq: (k: string, v: any) => { filt.push([k, v]); return self; }, in: () => self, lt: () => self, order: () => self, limit: () => Promise.resolve({ data: [], error: null }),
      update: (p: any) => { patch = p; return self; }, insert: (r: any) => { insert = r; rows[table].push(r); return Promise.resolve({ error: null }); },
      maybeSingle: () => Promise.resolve({ data: rows[table].find((r) => filt.every(([k, v]) => r[k] === v)) ?? null, error: null }),
      then: (ok: any) => { if (patch) for (const r of rows[table]) if (filt.every(([k, v]) => r[k] === v)) Object.assign(r, patch); return Promise.resolve({ data: null, error: null }).then(ok); },
    };
    void insert;
    return self;
  };
  const storage = { from: (b: string) => ({
    download: async (k: string) => (files[`${b}/${k}`] ? { data: new Blob([files[`${b}/${k}`]]), error: null } : { data: null, error: new Error("not found") }),
    upload: async (k: string, body: Buffer) => { files[`${b}/${k}`] = Buffer.from(body); return { error: null }; },
    remove: async () => ({ error: null }), // (a link that really gives the file)
    createSignedUrl: async (k: string) => { const f = files[`${b}/${k}`]; return f ? { data: { signedUrl: `data:video/mp4;base64,${f.toString("base64")}` }, error: null } : { data: null, error: new Error("not found") }; },
  }) };
  return { sb: { from: q, storage } as any, rows, files };
}

test("Export renders the composition and saves a NEW library video beside the original", async () => {
  const dir = await mkdtemp(join(tmpdir(), "studios-exp-"));
  try {
    const src = join(dir, "a.mp4"), song = join(dir, "s.m4a");
    assert.equal(ff(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=720x1280:r=25:d=12", "-f", "lavfi", "-i", "sine=frequency=300:sample_rate=44100:duration=12", "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", src]).status, 0);
    assert.equal(ff(["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=660:sample_rate=44100:duration=20", "-c:a", "aac", song]).status, 0);
    const u = "11111111-1111-4111-8111-111111111111";
    let comp: CompositionDoc = fromUpload({ key: `${u}/a.mp4`, bucket: "studio-uploads", seconds: 12, width: 720, height: 1280, fps: 25, has_audio: true });
    comp = { ...comp, canvas: { ...comp.canvas, w: 540, h: 960 }, media: { ...comp.media, song: { key: `${u}/s.m4a`, bucket: "studio-uploads", seconds: 20, width: 0, height: 0, fps: null, has_audio: true } } };
    comp = applyAll(comp, [{ op: "cut_range", from: 3, to: 5 }, { op: "camera", item: "v1", move: "push_in" }, { op: "add_audio", media: "song", at: 0, out: 10 }]);
    const project = { id: "p1", user_id: u, asset_id: null, doc: null, ai_doc: null, source_key: null, composition: comp, composition_rev: 4, export_state: "queued" };
    const { sb, rows, files } = fakeDb(project, { [`studio-uploads/${u}/a.mp4`]: await readFile(src), [`studio-uploads/${u}/s.m4a`]: await readFile(song) });
    const id = await exportProject(sb, "p1", { log: () => {} });
    assert.ok(id, `export failed: ${project.export_state} ${(project as any).export_error}`);
    assert.equal(project.export_state, "done");
    assert.equal((project as any).export_asset_id, id);
    assert.equal((project as any).exported_rev, 4);
    const asset = rows.studio_assets[0];
    assert.equal(asset.user_id, u);
    assert.equal(asset.object_key, `${u}/${id}.mp4`);
    assert.ok(Math.abs(asset.probe.duration - 10) < 0.15, String(asset.probe.duration)); // 12 s less the 2 s cut = 10 s; the music ends there too
    assert.deepEqual([asset.probe.width, asset.probe.height], [540, 960]);
    assert.deepEqual(asset.probe.edited_from, { project_id: "p1", rev: 4, asset_id: null });
    assert.ok(files[`studio-uploads/${u}/${id}.mp4`].length > 10_000);
    assert.ok(files[`studio-outputs/${u}/assets/${id}.jpg`]);
    // the original upload is untouched
    assert.equal(files[`studio-uploads/${u}/a.mp4`].length, (await readFile(src)).length);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("a shot filmed again keeps its captions in the export, also when the film was never listened to; an unheard film has none", async () => {
  const u = "11111111-1111-4111-8111-111111111111", dir = await mkdtemp(join(tmpdir(), "studios-cap-"));
  try {
    const src = join(dir, "a.mp4"); assert.equal(ff(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=24:d=6", "-f", "lavfi", "-i", "sine=frequency=300:duration=6", "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", src]).status, 0); const file = await readFile(src);
    const captions = async (again: boolean, heard: boolean) => {
      const comp: any = applyAll(fromUpload({ key: `${u}/a.mp4`, bucket: "studio-uploads", seconds: 6, width: 320, height: 180, fps: 24, has_audio: true }), [{ op: "captions", on: true, style: { id: "bold" } }]); const it = comp.tracks.find((x: any) => x.kind === "video").items[0];
      if (again) { it.gen = { take: "t1", versions: [{ id: "t1", op: "refilm", params: { from: 0, to: 6, cuts: [{ from: 1, to: 4, line: { by: "x", text: "Not again" } }] }, range: { in: 0, out: 6 }, quality: "final", job_id: "j", key: `${u}/t.mp4`, state: "done" }] }; comp.media[takeMedia("t1")] = { key: `${u}/t.mp4`, bucket: "studio-outputs", seconds: 6, width: 320, height: 180, fps: 24, has_audio: true, sound: true }; }
      const files: Record<string, Buffer> = { [`studio-uploads/${u}/a.mp4`]: file, [`studio-outputs/${u}/t.mp4`]: file }; if (heard) files[`studio-outputs/${wordsKey(u, "as1")}`] = Buffer.from(JSON.stringify({ v: 1, at: "", words: [["Old", 1, 2, null], ["words", 2, 3, null]], keys: [] }));
      const project: any = { id: "p3", user_id: u, asset_id: "as1", doc: null, ai_doc: null, source_key: null, composition: comp, composition_rev: 1, export_state: "queued" }; let ass = "none", asked = false;
      await exportProject(fakeDb(project, files).sb, "p3", { log: () => {}, run: async (args) => { asked = true; const f = /([^='",;:]*captions\.ass)/.exec(args.join(" ")); if (f) ass = await readFile(f[1], "utf8"); throw new Error("seen enough"); } }); assert.ok(asked, `never came to the render: ${project.export_error}`); return ass === "none" ? ass : ass.split("\n").filter((l) => l.startsWith("Dialogue:")).map((l) => l.replace(/\{[^}]*\}/g, "")).join(" ").toLowerCase();
    };
    const [again, both, plain, silent] = [await captions(true, false), await captions(true, true), await captions(false, true), await captions(false, false)];
    assert.match(again, /\bnot\b/, "the new line, though nobody listened to the film"); assert.match(both, /\bnot\b/); assert.doesNotMatch(both, /\bold\b/); assert.match(plain, /\bold\b/); assert.equal(silent, "none");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("Export refuses a file that is not the person's, and says so on the project", async () => {
  const u = "11111111-1111-4111-8111-111111111111";
  const comp = fromUpload({ key: "someone-else/a.mp4", seconds: 5, width: 720, height: 1280, fps: 25, has_audio: true });
  const project: any = { id: "p2", user_id: u, asset_id: null, doc: null, ai_doc: null, source_key: null, composition: comp, composition_rev: 1, export_state: "queued" };
  const { sb } = fakeDb(project, {});
  assert.equal(await exportProject(sb, "p2", { log: () => {} }), null);
  assert.equal(project.export_state, "failed");
  assert.match(project.export_error, /not the person's/);
});
