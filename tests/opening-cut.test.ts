// A clip's opening measured on its own file (Dec 15 2026, job 0c8221c9: a clip that opened on a 0.4 s sliver of the
// shot before passed every check on its stored framing cuts, was paid for, and only the job refused it).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { PLANS } from "../src/studio.js";
import { openingCuts, parseCutTimes, openingCutArgs, OPENING_CUT, firstOpeningCut } from "../src/opening-cut.js";
import { ClipHookError, checkOpening, clipCant, clipIdeas, quoteClipHook } from "../src/studio-clip-hook.js";
import { clipsCan, quoteClipHookPack } from "../src/studio-clip-hook-run.js";

const UID = "11111111-1111-4111-8111-111111111111", AID = "22222222-2222-4222-8222-222222222222", PID = "33333333-3333-4333-8333-333333333333";
const ENV = { STUDIO_CLIP_HOOKS_ENABLED: "true", HIGGSFIELD_API_KEY: "k", ANTHROPIC_API_KEY: "k" };
const KEY = `${UID}/${AID}.mp4`;
const COMP: any = { v: 2, kind: "composition", engine: "studios-1", canvas: { w: 1080, h: 1920, fps: 30, format: "9:16" }, duck_db: -12, made_by: {},
  media: { m1: { key: "u1/edit/p1/source.mp4", bucket: "studio-outputs", seconds: 60, width: 1920, height: 1080, fps: 30, has_audio: true } },
  tracks: [{ id: "main", kind: "video", items: [{ id: "v1", type: "video", media: "m1", in: 15, out: 45, at: 0, speed: 1, volume: 1 }] }, { id: "captions", kind: "captions", source: "main", on: false, style: null, keys: [], fixes: [], censor: false, items: [] }], layers: [] };
const P = { source_key: "s", source_expires_at: new Date(Date.now() + 864e5).toISOString() };

function fakeSb(probe: any = {}) {
  const asset = { id: AID, user_id: UID, kind: "video", status: "ready", object_key: KEY, name: "Clip.mp4", collection_id: "c1", probe: { duration: 30, title: "Ken", cuts: [3.87], ...probe } };
  const project = { id: PID, user_id: UID, asset_id: AID, ...P, doc: { layout: { type: "follow", path: [], panes: [] } }, ai_doc: null, composition: COMP, composition_rev: 4 };
  const log = { downloads: [] as string[], updates: [] as any[] };
  const table = (name: string) => { const q: any = { select: () => q, eq: () => q, gte: () => q, in: () => q, order: () => q, limit: () => q,
    maybeSingle: async () => ({ data: name === "studio_assets" ? asset : name === "studio_projects" ? project : null, error: null }),
    update: (row: any) => { log.updates.push({ name, row }); return q; }, then: (f: any) => f({ data: name === "studio_assets" ? [asset] : name === "studio_projects" ? [project] : [], error: null, count: 0 }) }; return q; };
  const sb: any = { from: table, rpc: async () => ({ data: true, error: null }),
    storage: { from: (bucket: string) => ({ download: async (key: string) => { log.downloads.push(`${bucket}:${key}`); return key.endsWith(".txt") ? { data: null, error: { message: "not found" } } : { data: { arrayBuffer: async () => new ArrayBuffer(8) }, error: null }; },
      upload: async () => ({ error: null }) }) } };
  return { sb, log, asset };
}
const clipOf = (probe: any = {}) => ({ asset: { id: AID, name: "Clip.mp4", probe: { duration: 30, cuts: [3.87], ...probe }, collection_id: "c1", object_key: KEY }, project: { id: PID, user_id: UID, asset_id: AID, source_key: "s", doc: { layout: { type: "follow" } }, ai_doc: null, composition: null, composition_rev: 0 }, comp: null as any, seconds: 30, title: "Ken" });

test("the measure: ffmpeg's times inside the opening, top of the picture only", () => {
  assert.deepEqual(parseCutTimes("x pts_time:0.4 y pts_time:3.866667 z pts_time:0", 3.2), [0.4]);
  assert.equal(firstOpeningCut([0.03, 0.4]), 0.4); assert.equal(firstOpeningCut([0.03]), null); assert.equal(firstOpeningCut([]), null);
  const args = openingCutArgs("in.mp4", OPENING_CUT.within).join(" ");
  assert.match(args, /-t 3\.2 -i in\.mp4/, "an input limit: only the opening is read"); assert.match(args, /crop=iw:trunc\(ih\*0\.6\/2\)\*2:0:0/); assert.match(args, /gt\(scene,0\.3\)/);
});

let ff = true; try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); } catch { ff = false; }
test("on real files: a 0.4 s first shot is found; captions changing low in the frame are not a cut", { skip: !ff && "no ffmpeg" }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "opening-cut-"));
  try {
    const sliver = join(dir, "sliver.mp4"), captions = join(dir, "captions.mp4");
    // 0.4 s of one shot, then another (a hard cut), 4 s in all
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=360x640:r=30:d=0.4", "-f", "lavfi", "-i", "mandelbrot=s=360x640:r=30", "-filter_complex", "[1:v]trim=duration=3.6,setpts=PTS-STARTPTS[b];[0:v][b]concat=n=2:v=1[v]", "-map", "[v]", "-pix_fmt", "yuv420p", sliver]);
    // one steady shot whose bottom band flips between white and black every 0.3 s (burned captions popping word by word)
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "mandelbrot=s=360x640:r=30", "-t", "4", "-vf", "drawbox=x=0:y=420:w=360:h=120:color=white:t=fill:enable='lt(mod(t,0.6),0.3)',drawbox=x=0:y=420:w=360:h=120:color=black:t=fill:enable='gte(mod(t,0.6),0.3)'", "-pix_fmt", "yuv420p", captions]);
    const a = await openingCuts(sliver, OPENING_CUT.within);
    assert.ok(a.length && Math.abs(a[0] - 0.4) < 0.05, `the cut at 0.4 s: ${JSON.stringify(a)}`);
    assert.deepEqual(await openingCuts(captions, OPENING_CUT.within), [], "captions alone are not a cut");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("checkOpening: measured once, kept with the file, and a cut refuses before anything is paid", async () => {
  const f = fakeSb(); let n = 0;
  const deps: any = { env: ENV, log: () => undefined, opening: async () => { n++; return [0.4]; } };
  const clip = clipOf();
  await assert.rejects(checkOpening(f.sb, deps, UID, clip as any), (e: any) => e instanceof ClipHookError && e.code === "hook_cut" && /0\.4 s/.test(e.message));
  assert.equal(n, 1); assert.equal(f.log.downloads[0], `studio-uploads:${KEY}`);
  const row = f.log.updates.find((u) => u.name === "studio_assets")!.row.probe;
  assert.equal(row.opening_cut, 0.4); assert.equal(row.opening_cut_key, KEY); assert.deepEqual(row.cuts, [3.87], "the rest of the probe is kept");
  // the tile reads it from then on
  assert.equal(clipCant({ status: "ready", kind: "video", object_key: KEY, probe: row }, P)?.code, "hook_cut");
  // kept: not measured again
  await assert.rejects(checkOpening(f.sb, deps, UID, clipOf({ opening_cut: 0.4, opening_cut_key: KEY }) as any), (e: any) => e.code === "hook_cut"); assert.equal(n, 1);
  await checkOpening(f.sb, deps, UID, clipOf({ opening_cut: null, opening_cut_key: KEY }) as any); assert.equal(n, 1, "one shot, kept");
  // a clip saved again from the editor is a new file: measured again
  await assert.rejects(checkOpening(f.sb, deps, UID, clipOf({ opening_cut: null, opening_cut_key: "old.mp4" }) as any), (e: any) => e.code === "hook_cut"); assert.equal(n, 2);
  // a change on the first frames is not a shot (a clip that took a hook fine read one at 0.03 s)
  await checkOpening(fakeSb().sb, { ...deps, opening: async () => [0.03] }, UID, clipOf() as any);
  // a cut after the opening is fine; a measurement that fails lets the clip through (the job still measures)
  await checkOpening(fakeSb().sb, { ...deps, opening: async () => [3.4] }, UID, clipOf() as any);
  await checkOpening(fakeSb().sb, { ...deps, opening: async () => { throw new Error("no ffmpeg"); } }, UID, clipOf() as any);
});

test("clipCant: the measured cut counts only for the file it was measured on", () => {
  const a = { status: "ready", kind: "video", object_key: KEY, probe: { duration: 30, cuts: [3.87] } };
  assert.equal(clipCant(a, P), null);
  assert.equal(clipCant({ ...a, probe: { ...a.probe, opening_cut: 0.4, opening_cut_key: KEY } }, P)?.code, "hook_cut");
  assert.equal(clipCant({ ...a, probe: { ...a.probe, opening_cut: 0.4, opening_cut_key: "other.mp4" } }, P), null);
  assert.equal(clipCant({ ...a, probe: { ...a.probe, opening_cut: null, opening_cut_key: KEY } }, P), null);
  assert.equal(clipCant({ ...a, probe: { ...a.probe, opening_cut: 3.3, opening_cut_key: KEY } }, P), null, "after the hook's opening");
});

test("the Dec 15 case: the page's pack and the single hook are refused at the price, and the free look says it", async () => {
  const deps: any = { env: ENV, log: () => undefined, opening: async () => [0.4], ask: async () => { throw new Error("the look must not be asked"); } };
  await assert.rejects(quoteClipHookPack(fakeSb().sb, UID, { items: [{ asset_id: AID, kind: "explosion" }] }, PLANS as any, { admin: true, env: ENV, deps }), (e: any) => e.code === "hook_cut" && /0\.4 s/.test(e.message));
  await assert.rejects(quoteClipHook(fakeSb().sb, UID, { asset_id: AID, event: "Far away a fireball rises over the trees." }, PLANS as any, { admin: true, env: ENV, deps }), (e: any) => e.code === "hook_cut");
  await assert.rejects(clipIdeas(fakeSb().sb, deps, UID, AID, { run: true }), (e: any) => e.code === "hook_cut");
  // once measured, the page's tile says it with no download
  const f = fakeSb({ opening_cut: 0.4, opening_cut_key: KEY });
  const can = await clipsCan(f.sb, UID, [AID]); assert.equal((can[AID] as any).code, "hook_cut"); assert.equal(f.log.downloads.length, 0);
});
