import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beatQuestion, brokenOff, saidAgain, captionGroups, findBeats, keepSegs, mergeRanges, redoCuts, redoQuestion, lookFilter, lookGain, segFrames, takeCuts, mergeBeatAnswers, onVideo, restarts, strayWords, soundFilter, TALK, TALK_LOOKS, TALK_SOUNDS, talkLookOf, talkSoundOf, talkArgs, talkAss, talkGraph, talkLine, talkPlan, tidyWords, type TalkBeat, type Word } from "../src/ugc-talk.js";
import { levels, quietSpans } from "../src/ugc-quiet.js";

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
  assert.equal(segs.length, 2); assert.equal(segs[0].from, 1.85); assert.ok(Math.abs(segs[0].to - 2.97) < 1 / 30, "about 0.15 s kept after 'three'"); assert.ok(Math.abs(segs[1].from - 5.85) < 1 / 30); assert.ok(Math.abs(segs[1].to - 7.17) < 1 / 30); assert.deepEqual(segs.map((x) => x.k), [0, 0]);
  // every stretch is a whole number of frames, counted from the take's first kept moment: the picture (cut on frames) and the sound (cut exactly) stay the same length
  for (const x of segs) { assert.ok(Math.abs((x.to - x.from) * 30 - segFrames(x)) < 0.01, JSON.stringify(x)); assert.ok(Math.abs(((x.from - segs[0].from) * 30) % 1) < 0.01 || Math.abs(((x.from - segs[0].from) * 30) % 1 - 1) < 0.01); }
  const l0 = segs[0].to - segs[0].from;
  assert.ok(Math.abs(onVideo(segs, 2) - 0.15) < 1e-9); assert.ok(Math.abs(onVideo(segs, 6) - (l0 + 6 - segs[1].from)) < 1e-9); assert.equal(onVideo(segs, 4.5), l0, "a moment inside a cut lands on the cut");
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
  const r = { takes: [{ file: "take.mov", size: { w: 1080, h: 1920 }, fps: 30, hasAudio: true, frame: { cx: 0.5, cy: 0.3, zoom: 1 } }], plan, assFilter: "ass=t.ass", target: "o.mp4" };
  const g = talkGraph(r);
  // the picture is cut by frame numbers and the sound at the very same moments, in 1 ms pieces: both the same length
  const cuts = takeCuts(r.takes[0], plan.segs);
  assert.ok(g.includes(`select='between(n,${cuts[0].first},${cuts[0].first + cuts[0].count - 1})+between(n,${cuts[1].first},${cuts[1].first + cuts[1].count - 1})'`), g.slice(0, 120));
  assert.ok(g.includes(`asetnsamples=n=48:p=0,aselect='gte(t,${(cuts[0].first / 30).toFixed(4)})*lt(t,${((cuts[0].first + cuts[0].count) / 30).toFixed(4)})+gte(t,${(cuts[1].first / 30).toFixed(4)})`));
  assert.equal(cuts[0].count + cuts[1].count, plan.frames, "the frames kept are the frames planned, exactly");
  assert.equal(cuts[0].first, 1, "opened half a frame early, the first kept frame is frame 1");
  assert.match(g, /crop=1080:660:0:\d+,scale=1080:660/, "an upright take is cut to the wide box"); assert.equal((g.match(/overlay=202:/g) ?? []).length, 2);
  assert.match(g, new RegExp(`enable='between\\(t,${plan.clips[0].at.toFixed(4)},${plan.clips[0].until.toFixed(4)}\\)'`)); assert.match(g, /ass=t\.ass,trim=end_frame=/);
  const args = talkArgs(r);
  assert.equal(args[args.indexOf("-frames:v") + 1], String(plan.frames)); assert.equal(args.filter((x) => x === "-i").length, 4, "the take, two clips, silence");
  assert.equal(args[args.indexOf("-maxrate") + 1], "5M", "a grainy picture cannot make a huge file");
  assert.ok(args.indexOf("-reconnect") > 0, "a clip read over the network reconnects"); assert.equal(args[args.indexOf("take.mov") - 5], "-ss");
  const silent = talkGraph({ ...r, takes: [{ ...r.takes[0], hasAudio: false }] });
  assert.match(silent, /\[3:a\]atrim/);
});

// ------------------------------------------------------------------ the hook and the body apart; clips; false starts
const onTake = (k: number, ws: Word[]) => ws.map((w) => ({ ...w, k }));
const B3: TalkBeat[] = [{ id: "site", name: "Go to the site", say: "", keys: ["clone8.io", "the site"], clip: { src: "s.mp4", w: 676, h: 300, seconds: 2 } }, { id: "clip", name: "Open clipping", say: "", keys: ["clipping"], clip: { src: "c.mp4", w: 676, h: 300, seconds: 2 } }, { id: "end", name: "Comment", say: "", keys: ["comment"], end: true }];

test("the hook is its own take: its words are never taken for a step, and the first clip waits for the body", () => {
  const hook = onTake(0, W("nobody tells you the site pays this well so comment later", 0.4)), body = onTake(1, W("first open clone8.io then hit clipping and comment clip", 1));
  const words = [...hook, ...body], from = hook.length;
  const loose = findBeats(words, B3);
  assert.ok(loose[0].word! < from, "searched from the start, the hook's 'the site' would be taken for the first step");
  const hits = findBeats(words, B3, from);
  assert.ok(hits.every((h) => h.word! >= from), JSON.stringify(hits));
  const plan = talkPlan(words, B3, hits, { takes: [4, 5] });
  assert.equal(plan.segs.length, 2); assert.deepEqual(plan.segs.map((x) => x.k), [0, 1]);
  const hookLen = plan.segs[0].to - plan.segs[0].from;
  assert.ok(plan.clips[0].at >= hookLen - 0.06, "no clip over the hook"); assert.equal(plan.open_until, plan.clips[0].at); assert.ok(Math.abs(plan.hook_s - hookLen) < 0.4, String(plan.hook_s));
  assert.deepEqual(plan.points.map((p) => p.ok), [true, true, true]); assert.match(plan.points[0].said, /first open Clone8\.io|first open clone8\.io/i);
  // an answer by meaning may not land in the hook either
  const miss = findBeats(words, [{ ...B3[0], keys: ["zzz"] }, B3[1], B3[2]], from);
  assert.equal(mergeBeatAnswers(words, B3, miss, [{ id: "site", word: 2 }], from)[0].word, null);
  assert.equal(mergeBeatAnswers(words, B3, miss, [{ id: "site", word: from + 1 }], from)[0].word, from + 1);
  assert.match(beatQuestion(words, B3, miss, from).user, new RegExp(`before word ${from}`));
});

test("the body filmed as several clips (a phone that cannot pause): joined in order, each cut to its talking", () => {
  const a = onTake(0, W("first open clone8.io", 2)), b = onTake(1, W("then hit clipping", 1.5)), c = onTake(2, W("and comment clip for it", 0.8));
  const words = [...a, ...b, ...c], hits = findBeats(words, B3), plan = talkPlan(words, B3, hits, { takes: [6, 5, 4] });
  assert.deepEqual(plan.segs.map((x) => x.k), [0, 1, 2]); assert.equal(plan.found, 3);
  const l0 = plan.segs[0].to - plan.segs[0].from, l1 = plan.segs[1].to - plan.segs[1].from;
  assert.ok(Math.abs(plan.clips[1].at - (l0 + 0.15 - 0.05)) < 0.02, `the second clip starts with the second file's first word: ${plan.clips[1].at}`);
  assert.ok(Math.abs(plan.close_from! - (l0 + l1 + 0.15 - 0.05)) < 0.02, String(plan.close_from));
  assert.ok(plan.cut_s > 9, "the waiting at the start and end of each file is gone");
  const r = { takes: [0, 1, 2].map((k) => ({ file: `t${k}.mov`, size: { w: 1920, h: 1080 }, fps: 30, hasAudio: k !== 1 })), plan, assFilter: null, target: "o.mp4" };
  const g = talkGraph(r), args = talkArgs(r);
  assert.match(g, /\[tv0\]\[tv1\]\[tv2\]concat=n=3:v=1:a=0/); assert.match(g, /\[ta0\]\[ta1\]\[ta2\]concat=n=3:v=0:a=1/);
  assert.match(g, /\[5:a\]atrim=end=[\d.]+,asetpts=PTS-STARTPTS\[ta1\]/, "a file without sound is silence for its length (input 5 is the silence: 3 takes, 2 clips)");
  assert.equal(args.filter((x) => x === "-i").length, 6); assert.deepEqual(["t0.mov", "t1.mov", "t2.mov"].map((f) => args.indexOf(f) > 0), [true, true, true]);
  assert.match(g, /\[3:v\]setpts=\(PTS-STARTPTS\)/, "the clips come after the takes");
});

test("a step started, stopped and said again: the false start is cut, the clip starts on the good one, its words are not captioned", () => {
  const words = [...W("first open the site um", 1), ...W("first open the site and then", 4.5), ...W("hit clipping", 6.4, 0.3), ...W("and comment clip", 7.2)];
  const hits = findBeats(words, B3);
  assert.deepEqual(hits[0].retakes, [[0, 5]], "the first try: words 0 to 4"); assert.equal(hits[0].word, 5);
  const plan = talkPlan(words, B3, hits, { takes: [10] });
  assert.equal(plan.retakes, 1); assert.ok(plan.segs[0].from >= 4.3, `starts at the second try: ${plan.segs[0].from}`);
  assert.ok(!plan.captions.some((c) => /um/.test(c.text))); assert.equal(plan.captions.filter((c) => /first/.test(c.text)).length, 1);
  assert.ok(plan.clips[0].at < 0.2, "the clip comes in with the good try");
  // said twice in one breath is not a retake; and a later step is never swallowed
  assert.equal(findBeats(W("open the site yes the site and hit clipping then comment"), B3)[0].retakes, undefined);
  const far = [...W("open the site", 1), ...W("hit clipping now", 3), ...W("back on the site you comment", 6)];
  assert.equal(findBeats(far, B3)[0].retakes, undefined, "the site said again after the next step is not a retake of it");
});

// ------------------------------------------------------------------ one take, with stops: the dead space is cut
test("quiet stretches from the sound: set by the take's own room and voice; a click in a pause does not end it; no contrast, nothing", () => {
  const rate = 8000, sec = (n: number) => Math.round(n * rate), pcm = new Int16Array(sec(10));
  let seed = 3; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 - 0.5; };
  for (let i = 0; i < pcm.length; i++) pcm[i] = Math.round(rnd() * 120); // room tone
  const voice = (a: number, b: number) => { for (let i = sec(a); i < sec(b); i++) pcm[i] += Math.round(9000 * Math.sin((2 * Math.PI * 190 * i) / rate) * (0.6 + 0.4 * Math.sin(i / 300))); };
  voice(1, 3); voice(6.5, 9);
  for (let i = sec(4.6); i < sec(4.63); i++) pcm[i] = 16000; // a key press in the pause
  const q = quietSpans(levels(pcm));
  assert.equal(q.length, 3, JSON.stringify(q));
  assert.ok(Math.abs(q[0].to - 1) < 0.05 && Math.abs(q[1].from - 3) < 0.05 && Math.abs(q[1].to - 6.5) < 0.05 && Math.abs(q[2].from - 9) < 0.05, JSON.stringify(q));
  const flat = new Int16Array(sec(4)); for (let i = 0; i < flat.length; i++) flat[i] = Math.round(rnd() * 3000);
  assert.deepEqual(quietSpans(levels(flat)), [], "all noise: the word times are used alone");
});

test("cuts land in the real silence: a word's end stretched over a pause is still cut, and no cut clips a word", () => {
  // heard: "one two three" then "four five"; the transcriber stretched "three" to 5.9 s, the real stop is 3.0 to 6.0
  const words: Word[] = [{ w: "one", t0: 2, t1: 2.3 }, { w: "two", t0: 2.3, t1: 2.6 }, { w: "three", t0: 2.6, t1: 5.9 }, { w: "four", t0: 6.05, t1: 6.3 }, { w: "five", t0: 6.3, t1: 6.6 }];
  assert.equal(keepSegs(words, 10).length, 1, "by the word times there is no stop at all");
  const quiet = [[{ from: 0, to: 1.95 }, { from: 3.0, to: 6.0 }, { from: 6.7, to: 10 }]];
  const segs = keepSegs(words, 10, new Set(), quiet);
  assert.equal(segs.length, 2); assert.equal(segs[0].from, 1.8, "0.15 s before the sound starts"); assert.ok(Math.abs(segs[0].to - 3.15) < 1 / 30, "0.15 s into the silence, not at 5.9 (to the nearest frame)");
  assert.ok(Math.abs(segs[1].from - 5.85) < 1 / 30); assert.ok(Math.abs(segs[1].to - 7.05) < 1 / 30, "0.35 s after the sound ends (each to the nearest frame)");
  // a quiet stretch that would swallow a word is not trusted for it
  const odd = keepSegs(words, 10, new Set(), [[{ from: 2.0, to: 6.2 }]]);
  assert.equal(odd.length, 1); assert.equal(odd[0].from, 1.85);
});

test("stray sounds and restarts in one take: an um alone is cut, 'okay' alone is cut, a sentence begun twice keeps its second start", () => {
  const w = [...W("open the site um", 1), ...W("hit clipping okay", 4), ...W("then you can", 8)];
  w[3].t0 = 2.6; w[3].t1 = 2.8; w[6].t0 = 6; w[6].t1 = 6.3; // um after a breath; okay on its own
  assert.deepEqual(strayWords(w), [3, 6]);
  assert.deepEqual(strayWords(W("so open the site and um hit clipping okay")), [], "inside a sentence nothing is touched");
  const twice = [...W("now pick somebody who is streaming", 1), ...W("now pick somebody who is streaming live right now", 5)];
  assert.deepEqual(restarts(twice), [[0, 6]]);
  assert.deepEqual(restarts([...W("pick a campaign.", 1), ...W("pick a style now", 4)]), [], "two different sentences that open alike are both kept");
  assert.deepEqual(restarts([...W("so first you open", 1), ...W("so first you go ahead and open the site", 4)]), [[0, 4]]);
  assert.deepEqual(restarts([...W("then hit the join.", 1), ...W("then hit the submit button", 4)]), [], "a whole sentence is only a false start when it is said again whole");
  assert.deepEqual(restarts([...W("then hit the join.", 1), ...W("then hit the join. and submit", 4)]), [[0, 4]]);
  const plan = talkPlan(twice, [{ id: "live", name: "Live", say: "", keys: ["live"], clip: { src: "l.mp4", w: 676, h: 300, seconds: 2 } }], findBeats(twice, [{ id: "live", name: "Live", say: "", keys: ["live"] }]), { takes: [12] });
  assert.equal(plan.retakes, 1); assert.ok(plan.segs[0].from > 4.5); assert.equal(plan.captions.filter((c) => /now pick/.test(c.text)).length, 1);
  assert.match(plan.points[0].said, /pick somebody who is streaming live/);
});

// ------------------------------------------------------------------ the look on the creator's picture
test("the night look: every take is darkened to the same level from its own brightness; on the creator's picture only", () => {
  // a lit room comes down a lot, a dim one a little, one already dark is lifted a little (never crushed)
  assert.equal(lookGain("night", 130), 0.377); assert.equal(lookGain("night", 80), 0.612); assert.equal(lookGain("night", 38), 1.25); assert.equal(lookGain("night", 250), TALK_LOOKS.night.k_min);
  assert.equal(lookGain("night", null), lookGain("night", 110), "brightness unknown: treated as a lit room");
  const f = lookFilter("night", 80);
  assert.match(f, /^gblur=sigma=1,eq=saturation=0\.5,colorchannelmixer=rr=0\.8:gg=0\.95:bb=1\.45,lutyuv=y='clip\(16\+9\+\(val-16\)\*0\.612/); assert.ok(f.endsWith("vignette=a=PI/3.9,scale=iw*0.5:ih*0.5:flags=bilinear,noise=alls=6:allf=t,scale=iw/0.5:ih/0.5:flags=bilinear,format=yuv420p"), "the grain is made at half size: coarse, and kind to the file");
  assert.equal(lookFilter(null, 80), ""); assert.equal(talkLookOf("night"), "night"); assert.equal(talkLookOf("none"), null); assert.equal(talkLookOf("sepia"), null);
  const w = [...W("one two three four five six seven eight", 2)], beats: TalkBeat[] = [{ id: "a", name: "A", say: "", keys: ["three"], clip: { src: "a.mp4", w: 676, h: 300, seconds: 2 } }];
  const plan = talkPlan(w, beats, findBeats(w, beats), { takes: [8] });
  const base = { takes: [{ file: "t.mov", size: { w: 1920, h: 1080 }, fps: 30, hasAudio: true, luma: 130 }], plan, assFilter: "ass=t.ass", target: "o.mp4" };
  const on = talkGraph({ ...base, look: "night" }), off = talkGraph(base);
  assert.match(on, /scale=1080:660:flags=lanczos,setsar=1,gblur=sigma=1,.*\*0\.377.*\[tv0\]/, "after the take is cut to its box, with that take's own gain");
  assert.ok(!/gblur|vignette|noise=/.test(off), "no look, nothing added");
  assert.equal((on.match(/gblur/g) ?? []).length, 1, "the clips and the text are never touched");
  assert.ok(on.indexOf("vignette") < on.indexOf("overlay=202:"), "the clip goes over the finished creator picture");
});

// ------------------------------------------------------------------ the sound on the creator's voice
test("the headset sound: plain filters on the joined voice, levelled first, hiss mixed in, a phone line's cut-off; off leaves the sound as it was", () => {
  const w = [...W("one two three four five six seven eight", 2)], beats: TalkBeat[] = [{ id: "a", name: "A", say: "", keys: ["three"], clip: { src: "a.mp4", w: 676, h: 300, seconds: 2 } }];
  const plan = talkPlan(w, beats, findBeats(w, beats), { takes: [8] });
  const base = { takes: [{ file: "t.mov", size: { w: 1920, h: 1080 }, fps: 30, hasAudio: true, luma: 130 }], plan, assFilter: "ass=t.ass", target: "o.mp4" };
  const on = talkGraph({ ...base, sound: "headset" }), off = talkGraph(base);
  const audio = on.slice(on.indexOf("concat=n=1:v=0:a=1"));
  assert.match(audio, /^concat=n=1:v=0:a=1,atrim=end=[\d.]+,apad=whole_dur=[\d.]+,loudnorm=I=-20:TP=-3:LRA=11,aresample=48000,highpass=f=70,lowshelf=f=280:g=-13,equalizer=f=3300:t=q:w=0\.8:g=9,equalizer=f=5200:t=q:w=1\.4:g=5,volume=2\.5\[vx\];/, "on the voice after the cuts are joined, levelled before it is pushed");
  assert.match(audio, /anoisesrc=color=pink:sample_rate=48000:amplitude=0\.025:duration=[\d.]+\[hs\];\[vx\]\[hs\]amix=inputs=2:normalize=0:duration=first,asoftclip=type=tanh,aresample=11800,aformat=channel_layouts=stereo,aresample=48000,loudnorm=I=-16:TP=-1\.5:LRA=11,aresample=48000\[a\]$/, "hiss as long as the video, then the clip, the cut-off, and the usual loudness");
  assert.ok(!/anoisesrc|asoftclip|lowshelf/.test(off), "no sound chosen, nothing added"); assert.match(off, /apad=whole_dur=[\d.]+,loudnorm=I=-16:TP=-1\.5:LRA=11,aresample=48000\[a\]$/);
  // the same pieces of the take are kept either way: the sound never moves a cut
  assert.equal(on.slice(0, on.indexOf("concat=n=1:v=0:a=1")), off.slice(0, off.indexOf("concat=n=1:v=0:a=1")));
  assert.equal(soundFilter(null), null); assert.equal(talkSoundOf("headset"), "headset"); assert.equal(talkSoundOf("none"), null); assert.equal(talkSoundOf("radio"), null);
  assert.ok(TALK_SOUNDS.headset.band_hz / 2 < 6000, "nothing above about 6 kHz, like the example");
  // ffmpeg 5.1 (the server's) cannot choose a channel layout for a link with a resampler on both ends: every video
  // failed on live for 9 minutes on Dec 9 2026. No graph may put two resamplers side by side.
  for (const g of [on, off]) assert.ok(!/aresample=[^,;\[]*,aresample=/.test(g), "no two resamplers in a row");
});

test("many cuts do not move the lips: each stretch is whole frames, so picture and sound never drift apart", () => {
  // twelve bursts of talking with long stops between (found Dec 9 2026: 83 to 100 ms of drift after 11 cuts)
  const names = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel", "india", "juliet", "kilo", "lima"];
  const w: Word[] = []; for (let i = 0; i < 12; i++) for (let j = 0; j < 6; j++) { const t = 2 + i * 4.63 + j * 0.3; w.push({ w: `${names[i]}${j}`, t0: Math.round(t * 100) / 100, t1: Math.round((t + 0.25) * 100) / 100 }); }
  const plan = talkPlan(w, [], [], { takes: [56] });
  assert.equal(plan.segs.length, 12); assert.equal(plan.cuts, 11);
  const take = { file: "t.mov", size: { w: 1920, h: 1080 }, fps: 29.97, hasAudio: true }, cuts = takeCuts(take, plan.segs);
  assert.equal(cuts.reduce((a, c) => a + c.count, 0), plan.frames); assert.equal(plan.seconds, Math.round((plan.frames / 30) * 1000) / 1000);
  let frames = 0;
  plan.segs.forEach((sg, i) => {
    // where this stretch starts in the finished video, by the picture (frames so far) and by the sound (seconds so far)
    assert.ok(Math.abs(frames / 30 - onVideo(plan.segs, sg.from)) < 0.0006, `stretch ${i + 1}: picture ${frames / 30} vs sound ${onVideo(plan.segs, sg.from)}`);
    assert.ok(cuts[i].first > (i ? cuts[i - 1].first + cuts[i - 1].count - 1 : -1), "stretches never overlap");
    frames += cuts[i].count;
  });
});

test("a redo is cut only on a sign of one: saying more about a step after a pause loses nothing", () => {
  const say = (text: string): Word[] => { const out: Word[] = []; let t = 0.5; for (const tok of text.split(/\s+/)) { const m = /^\/([\d.]+)\/$/.exec(tok); if (m) { t += Number(m[1]); continue; } out.push({ w: tok, t0: Math.round(t * 100) / 100, t1: Math.round((t + 0.24) * 100) / 100 }); t += 0.3; } return out; };
  const cutOf = (text: string) => { const w = say(text), p = talkPlan(w, BEATS, findBeats(w, BEATS), { takes: [w[w.length - 1].t1 + 1] }); return { n: p.retakes, kept: w.filter((x) => p.segs.some((sg) => x.t0 >= sg.from - 0.03 && x.t1 <= sg.to + 0.03)).map((x) => x.w).join(" ") }; };
  const rest = "/1.5/ Now pick a streamer who is live right now. /1.5/ Then comment clip.";
  // not mistakes (the audit's wrong cut, and its cousins): everything stays
  for (const t of ["Go to clone8.io and open the clipping section. /1/ In the clipping section you will see two cards.", "Go to clone8.io. /1/ On clone8.io open the clipping section.", "Go to clone8.io. /1/ Go to the clipping section."]) {
    const r = cutOf(`${t} ${rest}`); assert.equal(r.n, 0, t); assert.ok(r.kept.startsWith(t.replace(/ \/1\/ /, " ")), r.kept);
  }
  const more = cutOf(`Go to clone8.io and open the clipping section. /1.5/ Now pick a streamer who is live. /1.5/ Choose how many clips you want. /1/ How many clips depends on how long the stream is. /1.5/ Then comment clip.`);
  assert.equal(more.n, 0); assert.match(more.kept, /Choose how many clips you want\. How many clips depends/);
  // mistakes: the earlier try goes
  const hung = cutOf(`Go to clone8.io and open the /2/ Go to clone8.io and open the clipping section. ${rest}`); assert.equal(hung.n, 1); assert.ok(hung.kept.startsWith("Go to clone8.io and open the clipping section."), "left hanging");
  const said = cutOf(`Go to clone8.io and open the wait sorry let me redo that. /2/ Go to clone8.io and open the clipping section. ${rest}`); assert.equal(said.n, 1); assert.ok(!/sorry/.test(said.kept), "they said so");
  const other = cutOf(`Head to clone8.io and click the clip thing. /2/ So first you go to clone8.io and open the clipping section. ${rest}`); assert.equal(other.n, 1); assert.ok(!/clip thing/.test(other.kept), "the step done again in other words, opening its sentence both times");
  const three = cutOf(`Go to clone8.io and /2/ Go to clone8.io and open /2/ Go to clone8.io and open the clipping section. ${rest}`); assert.equal(three.n, 2); assert.ok(three.kept.startsWith("Go to clone8.io and open the clipping section."));
});

// ------------------------------------------------------------------ only the last try of each thing stays
// The owner's own first take on live (Dec 9 2026, job e561ad4c), in its words and stops. What went wrong with it:
// "With YouTube clipping ... who is live right now" was cut as a retry (it was not one); "and then you're gonna go...",
// "and then you're..." and the first try at the caption style stayed in.
const OWNER = "You're gonna wanna go to clone8.io, and from there, you're gonna choose the clipping section. Once you're there, you're gonna choose between the YouTube clipping or live clipping. With live clipping, you can clip up until literally the latest moment. With YouTube clipping, of course, you can clip whatever content they have there. /0.9/ And then you're gonna pick any streamer who is live right now or any YouTube video, and once you do that, you're gonna choose how many clips you want. And from there, choose if you-- the style of captions that you want. /0.7/ And once you're there, from there, you're gonna choose the caption style that you want, and then you're gonna go... /2.8/ And then Clone8 is gonna watch it all and make the clips for you. Then go to contentrewards.com, /0.5/ find a campaign that works with you, /0.8/ and then you're... /1.5/ And then join the campaign and submit the clips. /9/ This one pays 1,000 dollars per 1,000 views. This one pays 100 dollars per 1,000 views. /1.7/ This one pays 1 dollar per 1,000 views. /3/ Comment the word clip if you want the link.";
const sayIt = (text: string): Word[] => { const out: Word[] = []; let t = 0.5; for (const tok of text.split(/\s+/)) { const m = /^\/([\d.]+)\/$/.exec(tok); if (m) { t += Number(m[1]); continue; } out.push({ w: tok, t0: Math.round(t * 100) / 100, t1: Math.round((t + 0.24) * 100) / 100 }); t += 0.3; } return out; };
const idx = (w: Word[], phrase: string, nth = 0) => { const p = phrase.split(" "); let seen = 0; for (let i = 0; i + p.length <= w.length; i++) if (p.every((x, j) => w[i + j].w === x) && seen++ === nth) return i; throw new Error(`not in the words: ${phrase}`); };
const textOf = (w: Word[], rs: Array<[number, number]>) => rs.map(([a, b]) => w.slice(a, b).map((x) => x.w).join(" "));

test("a step's word coming again later in the same sentence is not a retry: nothing of the owner's take is cut for it", () => {
  const w = sayIt(OWNER), hits = findBeats(w, BEATS);
  assert.deepEqual(hits.flatMap((h) => h.retakes ?? []), [], "no key-twice cut (25 words were lost here on live)");
  assert.equal(hits.filter((h) => h.word != null).length, BEATS.length);
  assert.equal(w[hits.find((h) => h.id === "youtube")!.word!].w, "With", "the YouTube step starts where they start on it");
});

test("sentences broken off and begun again are cut by the plain rule; a break inside a sentence is not", () => {
  const w = sayIt(OWNER);
  assert.deepEqual(textOf(w, brokenOff(w)), ["and then you're gonna go...", "and then you're..."]);
  // no stop after the break, or what follows opens on another word, or it is the take's last words: left alone
  assert.deepEqual(brokenOff(sayIt("Choose if you-- the style of captions that you want.")), []);
  assert.deepEqual(brokenOff(sayIt("Pick a campaign, and then you're... /2/ Now comment clip.")), []);
  assert.deepEqual(brokenOff(sayIt("Pick a campaign, and then...")), []);
  assert.deepEqual(mergeRanges([[5, 9], [1, 3], [8, 12], [3, 4]]), [[1, 4], [5, 12]]);
});

test("a model's cuts are made only when safe: whole stretches, a later try after them, the same figures, no step lost, not too much", () => {
  const w = sayIt(OWNER), i = (p: string, n = 0) => idx(w, p, n);
  const style: [number, number] = [i("And from there, choose"), i("And once you're there,")], broken = brokenOff(w);
  // the real retry: made
  assert.deepEqual(redoCuts(w, BEATS, 0, [{ from: style[0], to: style[1] }], broken), [style]);
  assert.equal(textOf(w, [style])[0], "And from there, choose if you-- the style of captions that you want.");
  // the same sentence said again with another figure is them correcting themselves (owner, Dec 9 2026): made
  const pays: Array<[number, number]> = [[i("This one pays 1,000"), i("This one pays 100")], [i("This one pays 100"), i("This one pays 1 dollar")]];
  assert.deepEqual(redoCuts(w, BEATS, 0, pays.map(([from, to]) => ({ from, to })), broken), pays);
  // a figure that does not come again, in a sentence that is not said again, is another fact: refused
  const f = sayIt("It pays 1,000 dollars per 1,000 views. /1/ And it can go up to 5,000 dollars a month. /1/ Then comment clip.");
  assert.deepEqual(redoCuts(f, BEATS, 0, [{ from: 0, to: idx(f, "And it can") }], []), []);
  // a start one joining word late ("And [from there, choose ...") is moved back to the clause's opening word
  assert.deepEqual(redoCuts(w, BEATS, 0, [{ from: style[0] + 1, to: style[1] }], broken), [style]);
  // not a whole stretch (it starts or ends inside a clause), no words after it, not numbers: refused
  assert.deepEqual(redoCuts(w, BEATS, 0, [{ from: style[0] + 5, to: style[1] }, { from: style[0], to: style[1] + 2 }, { from: i("Comment the word"), to: w.length }, { from: 3.5, to: 9 } as any, { from: 9, to: 4 }], broken), []);
  // a cut that would lose a step is refused on its own; the good cut beside it is still made
  const both: [number, number] = [style[0], i("and then you're gonna go...")];
  assert.deepEqual(redoCuts(w, BEATS, 0, [{ from: both[0], to: both[1] }], broken), [], "both tries at the caption style: the step would be gone");
  assert.deepEqual(redoCuts(w, BEATS, 0, [{ from: both[0], to: both[1] }, { from: style[0], to: style[1] }], broken), [style]);
  // more than a third of what they said: the model lost the plot, nothing is cut
  const m = sayIt("Go to clone8.io. /1/ Go to clone8.io now. /1/ Go to clone8.io then. /1/ Go to clone8.io and open the clipping section. /1.5/ Then comment clip.");
  assert.deepEqual(redoCuts(m, BEATS, 0, [{ from: 0, to: 3 }], []), [[0, 3]], "one retry of three words: made");
  assert.deepEqual(redoCuts(m, BEATS, 0, [{ from: 0, to: 3 }, { from: 3, to: 7 }, { from: 7, to: 11 }], []), [], "11 of 22 words: nothing is cut");
});

test("the same whole sentence said again, word for word or with another figure, keeps only the last one", () => {
  const w = sayIt(OWNER);
  assert.deepEqual(textOf(w, saidAgain(w)), ["This one pays 1,000 dollars per 1,000 views. This one pays 100 dollars per 1,000 views."]);
  // word for word, with or without a stop
  assert.deepEqual(textOf(sayIt("Then you join the campaign today. Then you join the campaign today. /1/ Comment clip."), saidAgain(sayIt("Then you join the campaign today. Then you join the campaign today. /1/ Comment clip."))), ["Then you join the campaign today."]);
  // a list names different things; another word changed is the model's call; a short line said twice can be meant
  assert.deepEqual(saidAgain(sayIt("The first one pays 1,000 dollars per 1,000 views. The second one pays 100 dollars per 1,000 views.")), []);
  assert.deepEqual(saidAgain(sayIt("Then you click the blue button there. Then you click the red button there.")), []);
  assert.deepEqual(saidAgain(sayIt("Comment clip. Comment clip. /1/ Do it now.")), []);
  // not across two takes, not when the first one was broken off (that is brokenOff's), not over words already cut
  const two = [...sayIt("This one pays 100 dollars per 1,000 views.").map((x) => ({ ...x, k: 0 })), ...sayIt("This one pays 1 dollar per 1,000 views.").map((x) => ({ ...x, k: 1 }))];
  assert.deepEqual(saidAgain(two), []);
  assert.deepEqual(saidAgain(sayIt("This one pays 100 dollars per... /1/ This one pays 1 dollar per 1,000 views.")), []);
});

test("with the cuts, the video says each thing once, each clip starts on the last try, and only the last 'pays' line stays", () => {
  const w = sayIt(OWNER), style: [number, number] = [idx(w, "And from there, choose"), idx(w, "And once you're there,")], redos = mergeRanges([...brokenOff(w), ...saidAgain(w), style]);
  const skip = new Set<number>(); for (const [a, b] of redos) for (let k = a; k < b; k++) skip.add(k);
  const hits = findBeats(w, BEATS, 0, skip), plan = talkPlan(w, BEATS, hits, { takes: [w[w.length - 1].t1 + 1], redos });
  assert.equal(plan.retakes, 4); assert.equal(plan.found, BEATS.length);
  const styleAt = hits.find((h) => h.id === "style")!.word!;
  assert.ok(styleAt >= style[1], "the caption-style clip starts on the try that stays"); assert.equal(w.slice(styleAt, styleAt + 6).map((x) => x.w).join(" "), "you're gonna choose the caption style");
  const said = plan.captions.map((c) => c.text).join(" ");
  assert.ok(!/choose if you/.test(said) && !/gonna go\b/.test(said) && !/then you're and then/.test(said), said);
  assert.match(said, /with YouTube clipping of course you can clip whatever content they have there and then you're gonna pick any streamer/i);
  assert.match(said, /choose how many clips you want and once you're there from there you're gonna choose the caption style that you want and then Clone8 is gonna watch/i);
  assert.equal((said.match(/this one pays/gi) ?? []).length, 1); assert.match(said, /this one pays 1 dollar per 1,000 views/i);
  assert.equal(w[hits.find((h) => h.id === "pay")!.word!].w, "This"); assert.equal(hits.find((h) => h.id === "pay")!.word, idx(w, "This one pays 1 dollar"), "the pay step is found on the last try");
  // the same cut given twice (by the rule and by the model) is one cut
  assert.equal(talkPlan(w, BEATS, hits, { takes: [w[w.length - 1].t1 + 1], redos: [...redos, ...brokenOff(w)] }).retakes, 4);
});

test("what the model is asked: the steps, every word with its number, the stops, the hook apart; its reading first, then cuts", () => {
  const hook = sayIt("I'm gonna delete this video in 12 hours.").map((x) => ({ ...x, k: 0 })), body = sayIt(OWNER).map((x) => ({ ...x, k: 1 })), w = [...hook, ...body];
  const q = redoQuestion(w, BEATS, hook.length);
  assert.match(q.user, /^STEPS, in order:\n- /); assert.match(q.user, /--- THE HOOK \(said before the steps\) ---\n0:I'm 1:gonna/); assert.match(q.user, new RegExp(`--- THE STEPS ---\\n${hook.length}:You're`));
  assert.match(q.user, /\[stop 2\.9s\] \d+:And \d+:then \d+:Clone8/); assert.match(q.user, /\d+:go\.\.\./);
  assert.deepEqual(q.schema.required, ["reading", "cuts"]); assert.match(q.system, /worse than leaving a slip in/); assert.match(q.system, /only the last one stays/); assert.match(q.system, /lines that name different things/);
});
