// Where a finished anime film's cuts really are (src/studio-show-cuts.ts), and the refilm that is ordered by them.
// The pictures are made here: a real film's are tried by hand (docs/anime/ADVANCED_MODE).
import test from "node:test";
import assert from "node:assert/strict";
import { CUTS, expectedCuts, filmCuts, inFilm, inScript, measureCuts, type FilmCut } from "../src/studio-show-cuts.js";

const SIZE = CUTS.w * CUTS.h * 3, FPS = 24;
/** A film of `n` shots, each its own colours with something moving in it, cut at the frames given; `over` paints on top. */
function film(at: number[], frames: number, over: Record<number, "black" | "white"> = {}, white: number[] = [], still = false): Buffer {
  const d = Buffer.alloc(frames * SIZE);
  for (let f = 0; f < frames; f++) { let s = 0; while (s + 1 < at.length && f >= at[s + 1]) s++;
    for (let y = 0; y < CUTS.h; y++) for (let x = 0; x < CUTS.w; x++) { const k = f * SIZE + (y * CUTS.w + x) * 3, moving = !still && Math.abs(((f * 2) % CUTS.w) - x) < 5, c = white.includes(s) ? [235, 236, 238] : [(s * 83 + 40) % 256, (s * 151 + 90 + y * 2) % 256, (s * 47 + 160) % 256], v = over[f] ? (((x + y + f) % 7 < 3) === (over[f] === "white") ? [250, 250, 250] : [4, 4, 4]) : moving ? [200, 60, 30] : c; d[k] = v[0]; d[k + 1] = v[1]; d[k + 2] = v[2]; } }
  return d;
}
const beats = (n: number, secs = 3, hit: number[] = []) => Array.from({ length: n }, (_, i) => ({ from: i * secs, to: i * secs + secs, camera: "wide", what: `shot ${i}`, sound: "", hit: hit.includes(i) }));
const frameOf = (c: FilmCut) => Math.max(0, Math.ceil(c.from * FPS - 0.01));

test("every cut is found where it is, not where the script has it, and never a frame late in the renderer", async () => {
  const at = [0, 74, 144, 205, 288, 372], b = beats(6), want = expectedCuts({ beats: b } as any, null, 18), { cuts, seen } = await measureCuts(film(at, 432), FPS, want, b as any, 18);
  assert.equal(seen, 5); assert.deepEqual(cuts.map(frameOf), at); assert.equal(cuts[5].to, 18); assert.deepEqual(cuts.map((c) => [c.s, c.e]), b.map((x) => [x.from, x.to]), "the script's own seconds go with each");
  for (const c of cuts.slice(1)) { const f = frameOf(c); assert.ok(c.from <= f / FPS && c.from > (f - 1) / FPS, `${c.from} takes frame ${f} and not the one before`); assert.equal(c.from, Math.round(c.from * 100) / 100); }
});
test("the black-and-white flashes of a blow are no cut; one right at a cut stays with its blow; a white scene is no flash", async () => {
  const flash = (from: number, n: number) => Object.fromEntries(Array.from({ length: n }, (_, k) => [from + k, k % 2 ? "white" : "black"])) as Record<number, "black" | "white">;
  const inside = await measureCuts(film([0, 72, 146], 216, flash(78, 5)), FPS, expectedCuts({ beats: beats(3) } as any, null, 9), beats(3, 3, [1]) as any, 9); assert.deepEqual(inside.cuts.map(frameOf), [0, 72, 146]);
  const opens = await measureCuts(film([0, 72, 144], 216, flash(70, 4)), FPS, expectedCuts({ beats: beats(3) } as any, null, 9), beats(3, 3, [1]) as any, 9); assert.equal(frameOf(opens.cuts[1]), 70, "the blow's own flashes open its shot");
  const ends = await measureCuts(film([0, 72, 144], 216, flash(142, 4)), FPS, expectedCuts({ beats: beats(3) } as any, null, 9), beats(3, 3, [1]) as any, 9); assert.equal(frameOf(ends.cuts[2]), 146, "and stay in it at its end");
  const snow = await measureCuts(film([0, 70, 144], 216, {}, [0]), FPS, expectedCuts({ beats: beats(3) } as any, null, 9), beats(3, 3, [1]) as any, 9); assert.deepEqual(snow.cuts.map(frameOf), [0, 70, 144]);
});
test("shots the engine ran together keep the script's moment; a shot that was left out is not there; one part's stretch is its own", async () => {
  const b = beats(4), run = await measureCuts(film([0, 72, 216], 288, {}, [], true), FPS, expectedCuts({ beats: b } as any, null, 12), b as any, 12); assert.deepEqual(run.cuts.map(frameOf), [0, 72, 144, 216]); assert.equal(run.seen, 2);
  // (when they move on through it, the piece ends on some drawing near it: nothing is seen of that)
  const on = await measureCuts(film([0, 72, 216], 288), FPS, expectedCuts({ beats: b } as any, null, 12), b as any, 12); assert.ok(Math.abs(on.cuts[2].from - 6) <= 0.62); assert.deepEqual([frameOf(on.cuts[1]), frameOf(on.cuts[3])], [72, 216]);
  // two parts of 6 s; the second opened on the third shot, already shown, so its other one fills the part
  const kept = { pieces: [{ from: 0, to: 6, secs: 6, beats: [b[0], b[1]] }, { from: 6, to: 12, secs: 6, beats: [{ ...b[2], from: 0, to: 3 }, { ...b[3], from: 3, to: 6 }] }], takes: { p1: { done: true }, p2: { done: true, shown: [1] } } }, e = expectedCuts({ beats: b } as any, kept, 12.1);
  assert.deepEqual(e.map((c) => c.i), [0, 1, 3]); assert.deepEqual(e.map((c) => Math.round(c.from * 100) / 100), [0, 3.03, 6.05]); assert.equal(e[2].to, 12.1); assert.equal(inFilm({ beats: b } as any, e).beats.length, 3);
  // only what was made: a part that never finished is not in the film
  assert.deepEqual(expectedCuts({ beats: b } as any, { ...kept, takes: { p1: { done: true } } }, 6).map((c) => c.i), [0, 1]);
});
test("back to the script for the worker: ends to the hundredth, the new shots spread over its stretch, nothing lost", () => {
  const b = beats(4) as any[], cuts: FilmCut[] = [{ i: 0, s: 0, e: 3, from: 0, to: 3.2 }, { i: 1, s: 3, e: 6, from: 3.2, to: 5.95 }, { i: 3, s: 9, e: 12, from: 5.95, to: 12.1 }], sp = { beats: b } as any, now = inFilm(sp, cuts).beats;
  const mine = [{ ...b[1], from: 3.2, to: 4.6, what: "new a" }, { ...b[1], from: 4.6, to: 5.95, what: "new b" }], o = inScript(sp, cuts, [now[0], ...mine, now[2]], { from: 3.2, to: 5.95 }); assert.deepEqual([o.from, o.to], [3, 6]);
  assert.deepEqual(o.beats.map((x) => x.what), ["shot 0", "new a", "new b", "shot 2", "shot 3"], "the shot the film left out is in its script again"); assert.deepEqual([o.beats[1].from, o.beats[2].from, o.beats[2].to], [3, 4.53, 6]); assert.deepEqual([o.beats[0].to, o.beats[4].from, o.beats[4].to], [3, 9, 12]);
  for (let i = 1; i < o.beats.length; i++) assert.ok(Math.abs(o.beats[i].from - o.beats[i - 1].to) < 0.011, `no gap before ${o.beats[i].what}`);
});
test("the map is made once and kept: a film that cannot be read opens at the script's moments, and stays so", async () => {
  const b = beats(3), row: any = { probe: { width: 1920 } }; let reads = 0, lost = false; const logs: string[] = [];
  const sb: any = { from: () => { const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: JSON.parse(JSON.stringify(row)), error: null }), update: (x: any) => { Object.assign(row, x); return { eq: () => ({ eq: async () => ({ error: null }) }) }; } }; return q; }, storage: { from: () => ({ download: async () => ({ data: null, error: { message: "gone" } }), createSignedUrl: async () => ({ data: { signedUrl: "https://x/film.mp4" } }) }) } };
  const go = (job: string) => filmCuts(sb, "u", { id: job }, { key: "k", duration: 9, fps: 24 }, "a", { beats: b } as any, { log: (l) => logs.push(l), frames: async () => { reads++; return lost ? null : film([0, 75, 140], 216); } });
  assert.deepEqual((await go("j1")).map(frameOf), [0, 75, 140]); assert.equal(row.probe.width, 1920, "what else is known of the file stays"); await go("j1"); assert.equal(reads, 1); lost = true;
  assert.deepEqual((await go("j2")).map(frameOf), [0, 72, 144]); assert.equal(reads, 3, "tried twice"); assert.match(logs[logs.length - 1], /ALERT no cut was found/); lost = false; assert.deepEqual((await go("j2")).map(frameOf), [0, 72, 144], "its pieces are cut there already"); assert.equal(reads, 3);
});
