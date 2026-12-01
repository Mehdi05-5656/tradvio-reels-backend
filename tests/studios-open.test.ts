import test from "node:test";
import assert from "node:assert/strict";
import { addLibraryMedia, formatFor, openForAsset, uploadDoc } from "../src/studios-open.js";
import { apply, applyAll, duration, libMedia, mainTrack, mergeTakes, type CompositionDoc } from "../src/composition.js";
import { checkWhole } from "../src/studio-studios.js";

const U = "11111111-1111-4111-8111-111111111111";
const A = "22222222-2222-4222-8222-222222222222", B = "33333333-3333-4333-8333-333333333333";
const asset = (id: string, over: any = {}) => ({ id, user_id: U, kind: "video", status: "ready", object_key: `${U}/${id}.mp4`, name: "My take.mp4", probe: { duration: 12.5, width: 1080, height: 1920, fps: 30 }, ...over });

function fakeDb(assets: any[], projects: any[] = []) {
  const rows: Record<string, any[]> = { studio_assets: assets, studio_projects: projects };
  const q = (table: string) => {
    const filt: Array<[string, any]> = []; let ins: any = null;
    const self: any = {
      select: () => self, eq: (k: string, v: any) => { filt.push([k, v]); return self; },
      insert: (r: any) => { ins = { id: `proj-${rows[table].length + 1}`, ...r }; rows[table].push(ins); return self; },
      maybeSingle: () => Promise.resolve({ data: ins ?? rows[table].find((r) => filt.every(([k, v]) => r[k] === v)) ?? null, error: null }),
    };
    return self;
  };
  return { sb: { from: q } as any, rows };
}

test("a video opens in its own shape", () => {
  assert.equal(formatFor(1080, 1920), "9:16");
  assert.equal(formatFor(1920, 1080), "16:9");
  assert.equal(formatFor(1080, 1080), "1:1");
  assert.equal(formatFor(0, 0), "9:16");
});

test("opening a library video makes one project that reads the file in place, and reuses it after", async () => {
  const { sb, rows } = fakeDb([asset(A)]);
  const id = await openForAsset(sb, U, A);
  const p = rows.studio_projects[0];
  assert.equal(p.id, id);
  assert.deepEqual([p.tool, p.asset_id, p.source_key, p.composition_rev], ["editor", A, `${U}/${A}.mp4`, 0]);
  const c: CompositionDoc = p.composition;
  assert.deepEqual([c.canvas.format, c.canvas.w, c.canvas.h, duration(c)], ["9:16", 1080, 1920, 12.5]);
  assert.equal(c.media.m1.bucket, "studio-uploads");
  assert.equal(p.doc.source.bucket, "studio-uploads"); // the editor's preview maker reads it there
  assert.equal(p.doc.meta.title, "My take");
  assert.equal(await openForAsset(sb, U, A), id);
  assert.equal(rows.studio_projects.length, 1);
});

test("only the person's own ready videos open, up to 10 minutes", async () => {
  const { sb } = fakeDb([asset(A, { user_id: "someone-else" }), asset(B, { kind: "image" })]);
  await assert.rejects(openForAsset(sb, U, A), (e: any) => e.code === "asset_not_found" && e.status === 404);
  await assert.rejects(openForAsset(sb, U, B), (e: any) => e.code === "not_a_video");
  await assert.rejects(openForAsset(fakeDb([asset(A, { probe: { duration: 900 } })]).sb, U, A), (e: any) => e.code === "too_long");
  await assert.rejects(openForAsset(fakeDb([asset(A, { status: "uploading" })]).sb, U, A), (e: any) => e.code === "asset_not_ready");
  await assert.rejects(openForAsset(fakeDb([]).sb, U, "not-a-uuid"), (e: any) => e.code === "asset_not_found");
});

test("a library file joins a project as server-owned media; the person's ops place it; a save can't invent one", async () => {
  const { sb } = fakeDb([asset(B, { probe: { duration: 30, width: 1920, height: 1080, fps: 25 } })]);
  const { formatFor: _f } = await import("../src/studios-open.js"); void _f;
  const base = (await import("../src/composition.js")).fromUpload({ key: `${U}/${A}.mp4`, bucket: "studio-uploads", seconds: 12.5, width: 1080, height: 1920, fps: 30, has_audio: true });
  const { comp, media_id } = await addLibraryMedia(sb, U, base, B);
  assert.equal(media_id, libMedia(B));
  assert.equal(comp.media[media_id].key, `${U}/${B}.mp4`);
  // the person's screen gets it by the merge, then places it: as more video, and as music
  const local = mergeTakes(base, comp);
  const placed = applyAll(local, [{ op: "add_video", media: media_id, in: 2, out: 8 }, { op: "add_audio", media: media_id, at: 0, in: 10, out: 22 }]);
  assert.deepEqual(mainTrack(placed).items.map((i) => [i.media, i.at, i.in, i.out]), [["m1", 0, 0, 12.5], [media_id, 12.5, 2, 8]]);
  assert.equal(duration(placed), 18.5);
  // a whole-doc save keeps it (server-owned) but can't add another file of its own
  assert.equal(mainTrack(checkWhole(comp, placed)).items.length, 2);
  const forged = { key: "someone-else/f.mp4", seconds: 5, width: 1, height: 1, fps: 30, has_audio: true };
  const sneaky = checkWhole(comp, { ...placed, media: { ...placed.media, lib_x: forged } });
  assert.equal(sneaky.media.lib_x, undefined); // an invented library entry is dropped, never trusted
  const using = { ...placed, media: { ...placed.media, lib_x: forged }, tracks: placed.tracks.map((t) => t.kind !== "video" ? t : { ...t, items: [...t.items, { id: "v9", type: "video" as const, media: "lib_x", in: 0, out: 5, at: 18.5, speed: 1, volume: 1 }] }) } as CompositionDoc;
  assert.throws(() => checkWhole(comp, using), (e: any) => e.code === "bad_result"); // and an item pointing at it is refused
  // add_video ignores media that isn't a picture
  assert.equal(apply(placed, { op: "add_video", media: "nope" }), placed);
});

test("an upload's edit file is a plain whole-picture clip the old editor can read", () => {
  const d = uploadDoc(asset(A) as any);
  assert.deepEqual([d.layout.type, d.canvas.keep, d.trim.in, d.trim.out, d.captions.on], ["original", true, 0, 12.5, false]);
});
