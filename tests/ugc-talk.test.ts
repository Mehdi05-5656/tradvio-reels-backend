import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beatQuestion, captionGroups, findBeats, keepSegs, mergeBeatAnswers, onVideo, TALK, talkArgs, talkAss, talkGraph, talkLine, talkPlan, tidyWords, type TalkBeat, type Word } from "../src/ugc-talk.js";

// the owner's example (Dec 8 2026): its words as heard by the local transcriber, and the template's moments
const FX = JSON.parse(readFileSync("tests/fixtures/ugc-talk-example.json", "utf8"));
const BEATS: TalkBeat[] = FX.beats, VOCAB = FX.vocab;
const words = () => tidyWords(FX.words as Word[], VOCAB);
const measure = (t: string, _f: any, em: number) => t.length * em * 0.5;
const W = (text: string, t0 = 0, step = 0.3): Word[] => text.split(" ").map((w, i) => ({ w, t0: Math.round((t0 + i * step) * 100) / 100, t1: Math.round((t0 + i * step + 0.22) * 100) / 100 }));

test("words are tidied: split numbers and addresses joined, the brand written the template's way", () => {
  const w = words(), text = w.map((x) => x.w).join(" ");
  assert.match(text, /head over to Clone8\.io then/); assert.match(text, /and Clone8 is gonna watch/); assert.match(text, /every 1,000 views/); assert.match(text, /over \$30,000 every/);
  assert.ok(!/clonay/i.test(text));
});

test("every moment of the example is found in the creator's own words, at the start of its sentence", () => {
  const w = words(), hits = findBeats(w, BEATS);
  assert.deepEqual(hits.map((h) => h.id), BEATS.map((b) => b.id)); assert.ok(hits.every((h) => h.by === "words"), JSON.stringify(hits.filter((h) => h.by !== "words")));
  const at = (id: string) => hits.find((h) => h.id === id)!, first = (id: string) => w[at(id).word!].w;
  assert.equal(first("site"), "First,"); assert.equal(first("live"), "From"); assert.equal(first("youtube"), "or"); assert.equal(first("count"), "Select"); assert.equal(first("rewards"), "Once"); assert.equal(first("pay"), "You're"); assert.equal(first("end"), "comment");
  // within 0.4 s of where the example's own editor put each clip (the join clip: he waited for "just join")
  for (const b of BEATS.filter((x) => x.clip)) assert.ok(Math.abs(at(b.id).at! - b.at!) < 0.4 || b.id === "join", `${b.id}: ${at(b.id).at} vs ${b.at}`);
  for (let i = 1; i < hits.length; i++) assert.ok(hits[i].at! > hits[i - 1].at!, "in order");
});

test("said another way: what the word search misses is asked by meaning, and an answer out of order is not taken", () => {
  const w = W("ok so open the site I use then hit the tab for cutting streams pick somebody streaming right now tell it the number you want then it spits them all out");
  const beats = BEATS.filter((b) => ["site", "clipping", "live", "count", "clips"].includes(b.id));
  const hits = findBeats(w, beats);
  assert.deepEqual(hits.map((h) => h.word != null), [false, false, false, false, false]);
  const q = beatQuestion(w, beats, hits);
  assert.deepEqual(q.missing, ["site", "clipping", "live", "count", "clips"]); assert.match(q.user, /0:ok 1:so 2:open/); assert.match(q.user, /NOT FOUND/);
  const merged = mergeBeatAnswers(w, beats, hits, [{ id: "site", word: 2 }, { id: "clipping", word: 7 }, { id: "live", word: 14 }, { id: "count", word: 9 }, { id: "clips", word: 24 }, { id: "nope", word: 3 }]);
  assert.deepEqual(merged.map((h) => h.word), [2, 7, 14, null, 24], "count's answer lies before live's: left out");
  assert.equal(merged[0].by, "ai"); assert.equal(merged[0].at, w[2].t0);
  assert.deepEqual(mergeBeatAnswers(w, beats, hits, [{ id: "site", word: 999 }, { id: "live", word: null }]).map((h) => h.word), [null, null, null, null, null]);
});

test("the take is cut to the talking: a lead and a tail trimmed, a long silence shortened; times move with the cuts", () => {
  const w = [...W("one two three", 2), ...W("four five six", 6)];
  const segs = keepSegs(w, 20);
  assert.equal(segs.length, 2); assert.equal(segs[0].from, 1.85); assert.equal(segs[0].to, 2.97, "0.15 s kept after 'three'"); assert.equal(segs[1].from, 5.85); assert.equal(segs[1].to, 7.17);
  assert.ok(Math.abs(onVideo(segs, 2) - 0.15) < 1e-9); assert.ok(Math.abs(onVideo(segs, 6) - (1.12 + 0.15)) < 1e-9); assert.equal(onVideo(segs, 4.5), 1.12, "a moment inside a cut lands on the cut");
  assert.equal(keepSegs(W("a b c d", 1), 30).length, 1); assert.deepEqual(keepSegs([], 10), []);
});

test("captions: two or three words at a time, lower case, names and I kept, broken at a sentence's end", () => {
  const w = words(), caps = captionGroups(w, keepSegs(w, 42.63), VOCAB), texts = caps.map((c) => c.text);
  assert.ok(texts.every((t) => t.split(" ").length <= 3), texts.find((t) => t.split(" ").length > 3));
  assert.ok(texts.includes("and copy me")); assert.ok(texts.some((t) => /Clone8\.io/.test(t))); assert.ok(texts.some((t) => /^I /.test(t) || / I$/.test(t) || / I /.test(t)));
  assert.ok(texts.every((t) => !/[.,!?]$/.test(t)), "no trailing punctuation");
  assert.ok(texts.some((t) => /YouTube/.test(t)), "a name written with capitals inside keeps them");
  for (let i = 1; i < caps.length; i++) assert.ok(caps[i].at >= caps[i - 1].until - 1e-6, "never two at once");
});

test("the plan: each clip from its moment to the next, at a speed that fits, the opening line until the first clip, the closing line at its moment", () => {
  const w = words(), plan = talkPlan(w, BEATS, findBeats(w, BEATS), { takeSeconds: 42.63, vocab: VOCAB });
  assert.equal(plan.frames, 1279, "the example is 1,279 frames"); assert.equal(plan.found, 12); assert.deepEqual(plan.missing, []); assert.equal(plan.clips.length, 10);
  for (let i = 1; i < plan.clips.length; i++) assert.equal(plan.clips[i].at, plan.clips[i - 1].until);
  assert.ok(plan.clips.every((c) => c.speed >= TALK.clip_speed.min && c.speed <= TALK.clip_speed.max && c.box.y + c.box.h === TALK.creator_box.y && c.box.w === TALK.clip.w));
  assert.equal(plan.open_until, plan.clips[0].at); assert.ok(Math.abs(plan.close_from! - 40.6) < 0.2, String(plan.close_from));
  const join = plan.clips.at(-1)!; assert.equal(join.id, "join"); assert.ok(Math.abs(join.until - 32.8) < 0.2, "the last clip ends where the pay-off starts");
  // a take that skips a step: its clip is left out, the one before runs to the next step that was said
  const fewer = BEATS.filter((b) => b.id !== "youtube"), p2 = talkPlan(w, BEATS, findBeats(w, fewer).concat([{ id: "youtube", word: null, at: null, by: null }]), { takeSeconds: 42.63, vocab: VOCAB });
  assert.equal(p2.clips.length, 9); assert.deepEqual(p2.missing, ["Or any YouTube video"]); assert.equal(p2.clips.find((c) => c.id === "live")!.until, p2.clips.find((c) => c.id === "count")!.at);
});

test("the lines above: one line or two balanced ones inside the safe width; too long says so; closing marks are red", () => {
  assert.deepEqual(talkLine("deleting in 12 hours!!", measure).lines, ["deleting in 12 hours!!"]);
  const two = talkLine("nobody is going to tell you this about clipping streams", measure);
  assert.equal(two.lines.length, 2); assert.ok(two.ok);
  assert.equal(talkLine("x".repeat(30) + " " + "y".repeat(60) + " " + "z".repeat(60), measure).ok, false);
  const w = words(), plan = talkPlan(w, BEATS, findBeats(w, BEATS), { takeSeconds: 42.63, vocab: VOCAB });
  const ass = talkAss(plan, { open: "my own line!!", close: 'comment "clip"' }, measure);
  assert.match(ass, /my own line\{\\c&H3B30FF&\}!!/); assert.match(ass, /comment "clip"/); assert.match(ass, /DM Serif Display Regular/); assert.match(ass, /Geist SemiBold/);
  assert.equal(ass.split("\n").filter((l) => l.startsWith("Dialogue:") && l.includes(",C,")).length, plan.captions.length);
});

test("the render: the take cut by its kept stretches, one overlay per clip in its window, every frame counted", () => {
  const w = [...W("one two three four five six seven eight", 2), ...W("nine ten eleven twelve thirteen fourteen fifteen sixteen", 8)];
  const beats: TalkBeat[] = [{ id: "a", name: "A", say: "", keys: ["three"], clip: { src: "a.mp4", w: 676, h: 300, seconds: 2 } }, { id: "b", name: "B", say: "", keys: ["eleven"], clip: { src: "https://x.example/b.mp4", w: 676, h: 200, seconds: 1 } }, { id: "z", name: "Z", say: "", keys: ["sixteen"], end: true }];
  const plan = talkPlan(w, beats, findBeats(w, beats), { takeSeconds: 14 });
  assert.equal(plan.segs.length, 2); assert.equal(plan.clips.length, 2);
  const r = { take: { file: "take.mov", size: { w: 1080, h: 1920 }, fps: 30, hasAudio: true, frame: { cx: 0.5, cy: 0.3, zoom: 1 } }, plan, assFilter: "ass=t.ass", target: "o.mp4" };
  const g = talkGraph(r);
  assert.match(g, /select='between\(t,[\d.]+,[\d.]+\)\+between\(t,[\d.]+,[\d.]+\)'/); assert.match(g, /aselect='between/);
  assert.match(g, /crop=1080:660:0:\d+,scale=1080:660/, "an upright take is cut to the wide box"); assert.equal((g.match(/overlay=202:/g) ?? []).length, 2);
  assert.match(g, new RegExp(`enable='between\\(t,${plan.clips[0].at.toFixed(4)},${plan.clips[0].until.toFixed(4)}\\)'`)); assert.match(g, /ass=t\.ass,trim=end_frame=/);
  const args = talkArgs(r);
  assert.equal(args[args.indexOf("-frames:v") + 1], String(plan.frames)); assert.equal(args.filter((x) => x === "-i").length, 4, "the take, two clips, silence");
  assert.ok(args.indexOf("-reconnect") > 0, "a clip read over the network reconnects"); assert.equal(args[args.indexOf("take.mov") - 5], "-ss");
  const silent = talkGraph({ ...r, take: { ...r.take, hasAudio: false } });
  assert.match(silent, /\[3:a\]atrim/);
});
