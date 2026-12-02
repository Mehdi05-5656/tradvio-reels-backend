import test from "node:test";
import assert from "node:assert/strict";
import { apply, applyAll, duration, fromUpload, hardEdge, mainTrack, takeMedia, type CompositionDoc, type GenVersion } from "../src/composition.js";
import { applyJobs, checkGen, waitingJobs, windowDoc, withLayerVersion } from "../src/studios-gen-run.js";
import { compositionArgs } from "../src/studios-render.js";

// AI edits as stacked layers (Nov 30 2026, after Higgsfield's Editing Room)
const base = (): CompositionDoc => fromUpload({ key: "u/a.mp4", bucket: "studio-uploads", seconds: 12, width: 1080, height: 1920, fps: 30, has_audio: true });
const v = (id: string, state: GenVersion["state"] = "done", job: string | null = null): GenVersion => ({ id, op: "relight", params: {}, range: { in: 0, out: 3 }, quality: "final", job_id: job, key: state === "done" ? `u/${id}.mp4` : null, state, credits: 30 });
const withTake = (d: CompositionDoc, layer: string, id: string) => {
  const L = d.layers!.find((l) => l.id === layer)!;
  return { ...withLayerVersion(d, layer, v(id), { id: takeMedia(id), m: { key: `u/${id}.mp4`, bucket: "studio-outputs", seconds: L.to - L.from, width: 1080, height: 1920, fps: 24, has_audio: false } }), layers: withLayerVersion(d, layer, v(id)).layers!.map((l) => (l.id === layer ? { ...l, gen: { ...l.gen, take: id } } : l)) };
};

test("a layer's input is its window of the timeline with only the layers below it, moved to start at 0", () => {
  let d = applyAll(base(), [{ op: "add_layer", tool: "relight", lane: 0, from: 0, to: 3 }, { op: "add_layer", tool: "location", lane: 0, from: 6, to: 12 }, { op: "add_layer", tool: "brush", lane: 1, from: 4.5, to: 9 }, { op: "add_layer", tool: "restyle", lane: 2, from: 9, to: 12 }]);
  d = withTake(withTake(d, "e2", "g2"), "e3", "g3");
  const w = windowDoc(d, d.layers!.find((l) => l.id === "e3")!); // lane 1, 4.5-9: sees lane 0 only
  assert.equal(duration(w), 4.5);
  assert.deepEqual(mainTrack(w).items.map((i) => [i.in, i.out, i.at]), [[4.5, 9, 0]]);
  assert.deepEqual(w.layers!.map((l: any) => [l.id, l.from, l.to, l.skip]), [["e2", 1.5, 4.5, 0]]); // e1 (0-3) is outside, e4 is above
  const w2 = windowDoc(d, d.layers!.find((l) => l.id === "e4")!); // lane 2, 9-12: sees e2 from 3 s into its take; e3 ends at 9
  assert.deepEqual(w2.layers!.map((l: any) => [l.id, l.from, l.to, l.skip]), [["e2", 0, 3, 3]]);
});

test("export lays each visible layer's take over its own seconds, lowest lane first, and skips hidden ones", () => {
  let d = applyAll(base(), [{ op: "add_layer", tool: "relight", lane: 0, from: 1, to: 4 }, { op: "add_layer", tool: "swap", lane: 1, from: 3, to: 6 }]);
  d = withTake(withTake(d, "e1", "g1"), "e2", "g2");
  const facts = { m1: { path: "/m1.mp4", w: 1080, h: 1920, fps: 30, has_audio: true }, take_g1: { path: "/g1.mp4", w: 720, h: 1280, fps: 24, has_audio: false }, take_g2: { path: "/g2.mp4", w: 720, h: 1280, fps: 24, has_audio: false } };
  const plan = compositionArgs(d, facts, "/out.mp4");
  const fc = plan.args[plan.args.indexOf("-filter_complex") + 1];
  assert.ok(plan.args.includes("/g1.mp4") && plan.args.includes("/g2.mp4"));
  assert.match(fc, /setpts=PTS-STARTPTS\+1\/TB.*\[ly0\]/);
  assert.match(fc, /\[mv\]\[ly0\]overlay=eof_action=pass:enable='between\(t,0\.98333,3\.98333\)'\[lo0\]/);
  assert.match(fc, /\[lo0\]\[ly1\]overlay=eof_action=pass:enable='between\(t,2\.98333,5\.98333\)'\[lo1\]/);
  assert.deepEqual(plan.args.slice(plan.args.indexOf("-map"), plan.args.indexOf("-map") + 2), ["-map", "[lo1]"]);
  // each layer switches on the frame, like a cut (no ease since Dec 1 2026)
  assert.match(fc, /format=yuva420p\[ly0\]/);
  assert.doesNotMatch(fc, /(?<!a)fade=/);
  const hid = compositionArgs(apply(d, { op: "set_layer", id: "e2", hidden: true }), facts, "/out.mp4");
  assert.ok(!hid.args.includes("/g2.mp4"));
});

test("a finished layer job becomes its file and is shown; waiting jobs include layers", () => {
  let d = apply(base(), { op: "add_layer", tool: "relight", lane: 0, from: 2, to: 5 });
  d = withLayerVersion(d, "e1", v("g1", "queued", "job-1"));
  assert.deepEqual(waitingJobs(d), ["job-1"]);
  const next = applyJobs(d, [{ id: "job-1", status: "done", outputs: [{ kind: "video", key: "u/out.mp4", duration: 3.04 }] }])!;
  assert.equal(next.layers![0].gen.versions[0].state, "done");
  assert.equal(next.layers![0].gen.take, "g1");
  assert.equal(next.media[takeMedia("g1")].key, "u/out.mp4");
  assert.equal(applyJobs(next, [{ id: "job-1", status: "done", outputs: [] }]), null);
});

test("Generate checks a layer request: the layer must exist; old piece requests still work", () => {
  const d = apply(base(), { op: "add_layer", tool: "relight", lane: 0, from: 2, to: 5 });
  assert.equal(checkGen(d, { layer: "e1", op: "relight", ask: "golden hour" }).layer!.id, "e1");
  assert.throws(() => checkGen(d, { layer: "e9", op: "relight", ask: "golden hour" }), (e: any) => e.code === "item_missing");
  assert.equal(checkGen(d, { item: "v1", op: "swap", ask: "a red can" }).item!.id, "v1");
  assert.throws(() => checkGen(d, { op: "swap", ask: "a red can" }), (e: any) => e.code === "item_missing");
});

test("layers never ease, at the video's ends or anywhere else (a loop stays seamless; edits cut like Higgsfield's)", () => {
  let d = applyAll(base(), [{ op: "add_layer", tool: "relight", lane: 0, from: 0, to: 4 }, { op: "add_layer", tool: "swap", lane: 0, from: 8, to: 12 }]);
  d = withTake(withTake(d, "e1", "g1"), "e2", "g2");
  const facts = { m1: { path: "/m1.mp4", w: 1080, h: 1920, fps: 30, has_audio: true }, take_g1: { path: "/g1.mp4", w: 720, h: 1280, fps: 24, has_audio: false }, take_g2: { path: "/g2.mp4", w: 720, h: 1280, fps: 24, has_audio: false } };
  const fc = compositionArgs(d, facts, "/out.mp4").args.find((a) => a.includes("overlay"))!;
  assert.match(fc, /format=yuva420p\[ly0\]/);
  assert.match(fc, /format=yuva420p\[ly1\]/);
});

test("a split-view export: Before has no AI edit in it; wide videos stack, tall ones sit side by side", async () => {
  const { beforeDoc, splitArgs } = await import("../src/studios-export.js");
  let d = applyAll(base(), [{ op: "add_layer", tool: "relight", lane: 0, from: 1, to: 4 }]);
  d = withTake(d, "e1", "g1");
  const b = beforeDoc(d);
  assert.deepEqual(b.layers, []);
  assert.equal(duration(b), duration(d));
  const facts = { m1: { path: "/m1.mp4", w: 1080, h: 1920, fps: 30, has_audio: true } };
  assert.ok(!compositionArgs(b, facts, "/b.mp4").args.includes("/g1.mp4"));
  const tall = splitArgs("/f.mp4", "/b.mp4", "/o.mp4", { w: 1080, h: 1920 }).join(" ");
  assert.match(tall, /hstack=inputs=2/);
  assert.match(tall, /-map 0:a\?/);
  assert.match(splitArgs("/f.mp4", "/b.mp4", "/o.mp4", { w: 1920, h: 1080 }).join(" "), /scale=1920:-2.*vstack=inputs=2/);
});

test("reference pictures: up to four library ids ride along with a Generate request", () => {
  const d = apply(base(), { op: "add_layer", tool: "swap", lane: 0, from: 2, to: 5 });
  const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
  assert.deepEqual(checkGen(d, { layer: "e1", op: "swap", ask: "a torch", refs: [id(1), id(1), "../etc/passwd", id(2)] }).refs, [id(1), id(2)]);
  assert.deepEqual(checkGen(d, { layer: "e1", op: "swap", ask: "a torch" }).refs, []);
  assert.throws(() => checkGen(d, { layer: "e1", op: "swap", ask: "a torch", refs: [1, 2, 3, 4, 5].map(id) }), (e: any) => e.code === "too_many_refs");
});

test("what a layer is made from: the pieces under its range, and a fingerprint that changes when an edit below changes", async () => {
  const { belowParts, belowKey } = await import("../src/composition.js");
  let d = applyAll(base(), [{ op: "add_layer", tool: "relight", lane: 0, from: 0, to: 3.5 }, { op: "add_layer", tool: "swap", lane: 0, from: 3.5, to: 7 }, { op: "add_layer", tool: "brush", lane: 1, from: 1, to: 5 }]);
  d = withTake(withTake(d, "e1", "g1"), "e2", "g2");
  const top = d.layers!.find((l) => l.id === "e3")!;
  assert.deepEqual(belowParts(d, 1, 0.5, 9).map((p) => [p.from, p.to, p.layer?.id ?? null]), [[0.5, 3.5, "e1"], [3.5, 7, "e2"], [7, 9, null]]); // relight, swap, then the original
  const k = belowKey(d, top);
  assert.equal(k, "e1:g1:1-3.5|e2:g2:3.5-5");
  assert.notEqual(belowKey(apply(d, { op: "set_layer", id: "e1", hidden: true }), top), k); // hiding an edit below changes it
  assert.equal(belowKey(d, { lane: 1, from: 7.5, to: 11 }), ""); // over the original only
});

test("a sliver of an edit below is left out of a window, and short layers never fade from before they start", () => {
  // the Seoul film (Dec 1 2026): a camera range from 14.96 s over an edit below that ends at 15 s
  let d = applyAll(fromUpload({ key: "u/a.mp4", bucket: "studio-uploads", seconds: 30, width: 1920, height: 1080, fps: 24, has_audio: true }),
    [{ op: "add_layer", tool: "location", lane: 1, from: 10, to: 15 }, { op: "add_layer", tool: "brush", lane: 3, from: 15, to: 20 }, { op: "add_layer", tool: "camera", lane: 5, from: 14.96, to: 19.95 }]);
  d = withTake(withTake(d, "e1", "g1"), "e2", "g2");
  const w = windowDoc(d, d.layers!.find((l) => l.id === "e3")!);
  assert.deepEqual(w.layers!.map((l) => l.id), ["e2"]); // the 0.04 s of e1 is not in it
  // a short layer (0.3 s) eases over 0.15 s each way: no fade starts before 0
  const short = { ...w, layers: [{ ...w.layers![0], from: 0.5, to: 0.8, skip: 0 }] } as CompositionDoc;
  const facts = { m1: { path: "/m1.mp4", w: 1920, h: 1080, fps: 24, has_audio: true }, take_g2: { path: "/g2.mp4", w: 1920, h: 1080, fps: 24, has_audio: false } };
  const fc = compositionArgs(short, facts, "/o.mp4").args.join(" ");
  assert.doesNotMatch(fc, /(?<!a)fade=/);   // no layer fades at all now
  assert.doesNotMatch(fc, /st=-/);
});

test("edits switch cleanly at cuts and at each other's edges, and ease only inside a shot (owner, Dec 1 2026)", () => {
  // the Seoul film: relight 0-5 under nothing, angle and swap both 5-10, a camera 15-20 over a cut at 15; one mid-shot edit
  let d = applyAll(fromUpload({ key: "u/a.mp4", bucket: "studio-uploads", seconds: 30, width: 1920, height: 1080, fps: 24, has_audio: true }),
    [{ op: "add_layer", tool: "relight", lane: 0, from: 0, to: 5 }, { op: "add_layer", tool: "angle", lane: 1, from: 5, to: 10 }, { op: "add_layer", tool: "swap", lane: 2, from: 5, to: 10 },
     { op: "add_layer", tool: "camera", lane: 0, from: 15, to: 20 }, { op: "add_layer", tool: "brush", lane: 0, from: 22, to: 24 }]);
  for (const [l, g] of [["e1", "g1"], ["e2", "g2"], ["e3", "g3"], ["e4", "g4"], ["e5", "g5"]]) d = withTake(d, l, g);
  const L = (id: string) => d.layers!.find((l) => l.id === id)!;
  assert.equal(hardEdge(d, L("e1"), 5), true);           // relight ends where the angle starts
  assert.equal(hardEdge(d, L("e2"), 10), true);          // the angle ends where the swap ends
  assert.equal(hardEdge(d, L("e4"), 15), false);         // no edit there: only the cut makes it hard
  assert.equal(hardEdge(d, L("e4"), 15, [5, 10, 15, 20, 25]), true);
  assert.equal(hardEdge(d, L("e5"), 22, [5, 10, 15, 20, 25]), false); // mid-shot: eases
  const facts: any = { m1: { path: "/m1.mp4", w: 1920, h: 1080, fps: 24, has_audio: true } };
  for (const g of ["g1", "g2", "g3", "g4", "g5"]) facts[`take_${g}`] = { path: `/${g}.mp4`, w: 1920, h: 1080, fps: 24, has_audio: false };
  const fc = compositionArgs(d, facts, "/o.mp4", { cuts: [5, 10, 15, 20, 25] }).args.join(" ");
  const fades = fc.match(/(?<!a)fade=t=(in|out):st=[\d.]+/g) ?? [];
  assert.deepEqual(fades, []); // every edge switches on the frame now, mid-shot too (owner: sharp, like Higgsfield)
});

test("two edits that meet leave no frame between them on the output's frame grid (Seoul v2: 13.167 s at 30 fps)", () => {
  let d = applyAll(fromUpload({ key: "u/a.mp4", bucket: "studio-uploads", seconds: 24.625, width: 1920, height: 1080, fps: 30, has_audio: true }),
    [{ op: "add_layer", tool: "swap", lane: 0, from: 9.292, to: 13.167 }, { op: "add_layer", tool: "location", lane: 0, from: 13.167, to: 16.833 }]);
  d = withTake(withTake(d, "e1", "g1"), "e2", "g2");
  const facts: any = { m1: { path: "/m1.mp4", w: 1920, h: 1080, fps: 30, has_audio: true }, take_g1: { path: "/g1.mp4", w: 1920, h: 1080, fps: 24, has_audio: false }, take_g2: { path: "/g2.mp4", w: 1920, h: 1080, fps: 24, has_audio: false } };
  const fc = compositionArgs(d, facts, "/o.mp4").args.join(" ");
  const win = [...fc.matchAll(/enable='between\(t,([\d.]+),([\d.]+)\)'/g)].map((m) => [Number(m[1]), Number(m[2])]);
  assert.equal(win[0][1], win[1][0]);                         // the first ends where the second starts
  for (let n = Math.round(9.4 * 30); n <= Math.round(16.7 * 30); n++) { const t = n / 30; assert.ok(win.some(([a, b]) => t >= a && t <= b), `frame ${n} uncovered`); }
});

test("a project without a frame rate renders at its video's own rate, so a 24 fps film is never stretched to 30", () => {
  // Seoul film, Dec 2 2026: the upload had no fps, the canvas fell back to 30 and every 4th frame was doubled
  let d = applyAll(fromUpload({ key: "u/a.mp4", bucket: "studio-uploads", seconds: 10, width: 1920, height: 1080, fps: null as any, has_audio: true }), [{ op: "add_layer", tool: "swap", lane: 0, from: 2, to: 6 }]);
  d = withTake(d, "e1", "g1");
  const facts: any = { m1: { path: "/m1.mp4", w: 1920, h: 1080, fps: 24, has_audio: true }, take_g1: { path: "/g1.mp4", w: 1920, h: 1080, fps: 24, has_audio: false } };
  const fc = compositionArgs(d, facts, "/o.mp4").args.join(" ");
  assert.match(fc, /fps=24/); assert.doesNotMatch(fc, /fps=30/);
  // the canvas said 30 (the old default): the file's own 24 still wins; a file that cannot be measured uses the canvas
  assert.equal(d.canvas.fps, 30);
  const unknown = { ...facts, m1: { ...facts.m1, fps: null } };
  assert.match(compositionArgs(d, unknown, "/o.mp4").args.join(" "), /fps=30/);
});
