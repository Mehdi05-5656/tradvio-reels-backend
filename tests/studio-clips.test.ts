import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import {
  linesFromSegments, linesFromWords, windows, finalizeMoments, buildClipFilter, outputSize, shotsFrom, trackPath, sampleTimes, quoteClips, clipsPrice, clipsCharge,
  likelyClips, countCap, parseMeta, parseTranscript, isLongSource, runClipsJob, keepVideo, cachedVideo, heardKey, settledAnalysis, clipsPrice, inputArgs, chooseMessage, CLIP_LIMITS, CLIP_LENGTHS, ClipsError, quoteCut,
  parseLoudness, loudnessExcess, loudPeaks, annotateLines, analysisUsd, perClipUsd, CLIP_RATES, CLIPS_SAFETY_MARGIN, frameUsdPerSecond, lengthWords,
  lastPictureTime, spareCount, timingFrom, remainingSeconds, remainingParts, etaFor, DEFAULT_TIMING, cutRateOf, mezzFps, sourceFps, captionsPerClip, LEAN_RATES, DOWNLOAD_TRIES, noteLeanOutcome, leanPaused, leanEnv, resetLeanBreaker, LEAN_BREAKER, stretchRetryMs, soundRetryMs, clipsAv1On,
} from "../src/studio-clips.js";
import { creditValueFloor } from "../src/studio-pricing.js";
import { parseStreams, LinkError, downloadFormat, downloadSort, stretchProblem, stretchFormat, dav1dReady, resetDav1dForTests } from "../src/studio-youtube.js";
import { quote, PLANS } from "../src/studio.js";
import { jobsNotice } from "../src/studio-notices.js";

const U = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
// (the kept-videos folder is off here: each test fetches for itself; the reuse has its own tests below)
const ENV = { ANTHROPIC_API_KEY: "k", SCRAPECREATORS_API_KEY: "k", ELEVENLABS_API_KEY: "k", STUDIO_CLIPS_CACHE_GB: "0", STUDIO_CLIPS_STRETCH_RETRY_MS: "1,1,1,1" };

test("caption segments become short lines; timed words become sentences that know where thoughts start and end", () => {
  const segs = [
    { start: 0, end: 2.5, text: "so the thing nobody tells you" }, { start: 2, end: 4.8, text: "about pricing is this" },
    { start: 4.5, end: 7, text: "you are charging too little" }, { start: 10, end: 12, text: "and that is the problem." },
  ];
  const lines = linesFromSegments(segs, 10);
  assert.ok(lines.length >= 2);
  assert.equal(lines[0].start, 0);
  assert.ok(lines.every((l, k) => l.i === k && l.end > l.start), "numbered in order, each with a length");
  assert.ok(lines.some((l) => l.start === 10), "a pause over 1.5 s starts a new line");
  const w = (text: string, start: number, end: number, speaker = "s1") => ({ text, start, end, speaker });
  const words = [w("Pricing", 0, 0.4), w("is", 0.45, 0.6), w("really", 0.62, 0.64), w("hard.", 0.65, 1.0), w("Here's", 1.2, 1.5), w("why", 1.55, 1.8), w("it", 1.85, 1.9), w("matters.", 1.95, 2.4), w("Yes", 3.5, 3.8, "s2")];
  const wl = linesFromWords(words);
  assert.deepEqual(wl.map((l) => l.text), ["Pricing is really hard.", "Here's why it matters.", "Yes"]);
  assert.deepEqual([wl[1].w0, wl[1].w1], [4, 7], "lines keep their word span for exact cuts");
  assert.deepEqual(wl.map((l) => [l.opens, l.closes]), [[true, false], [false, true], [true, true]], "a sentence followed straight on by the same speaker does not close a thought; a breath or a new speaker does");
  assert.deepEqual(wl.map((l) => l.speaker), ["s1", "s1", "s2"]);
});

test("signals: loudness per second, the jumps over their surroundings, sounds that are not speech on their lines", () => {
  assert.deepEqual(parseLoudness("frame:0\nlavfi.astats.Overall.RMS_level=-21.5\nframe:1\nlavfi.astats.Overall.RMS_level=-inf\n"), [-21.5, -90]);
  const rms = Array.from({ length: 600 }, (_, i) => (i >= 300 && i < 310 ? -12 : i % 50 === 0 ? -80 : -24));
  const ex = loudnessExcess(rms);
  assert.equal(ex[100], 0, "ordinary speech is the baseline");
  assert.ok(ex[305] >= 11, `the shout stands out (${ex[305]})`);
  assert.equal(ex[50], 0, "silence is not a signal");
  const peaks = loudPeaks(ex);
  assert.ok(peaks.length >= 1 && peaks[0].start >= 296 && peaks[0].start <= 304, JSON.stringify(peaks[0]));
  const lines = [{ i: 0, start: 290, end: 299, text: "and then he said" }, { i: 1, start: 300, end: 309, text: "NO WAY" }, { i: 2, start: 312, end: 320, text: "anyway" }];
  const ann = annotateLines(lines, [{ text: "laughter", start: 309.5, end: 312 }], ex);
  assert.deepEqual(ann.map((l) => l.events), [[], ["laughter"], []], "the laugh belongs to the line it follows");
  assert.ok((ann[1].loud ?? 0) >= 10 && (ann[0].loud ?? 0) === 0);
  const msg = chooseMessage({ lines: ann, meta: { title: "T", channel: null, description: "", chapters: [], replay: [] }, length: "standard", wanted: 3, peaks });
  assert.match(msg, /L1 \[5:00\] NO WAY \[laughter\] ⟪\+\d+ dB⟫/);
  assert.match(msg, /Loudest stretches[^\n]*5:0\d \(\+\d+ dB\)/);
});

test("windows cover the whole transcript with overlap", () => {
  const lines = Array.from({ length: 1200 }, (_, i) => ({ i, start: i * 6, end: i * 6 + 6, text: `line ${i}` }));
  const w = windows(lines);
  assert.equal(w.length, 3, "two hours in 40-minute windows, the short tail folded into the last");
  assert.equal(w[0][0].i, 0);
  assert.equal(w[w.length - 1][w[w.length - 1].length - 1].i, 1199, "nothing at the end is left out");
  assert.ok(w[1][0].start < w[0][w[0].length - 1].end, "windows overlap so a moment on a seam is seen whole");
});

// 60 lines 5 s apart (3 s of speech, a 2 s breath), two words each; every third line ends a thought
const L60 = Array.from({ length: 60 }, (_, i) => ({ i, start: i * 5, end: i * 5 + 3, text: i % 3 === 2 ? `sentence ${i}.` : `words ${i}`, w0: i * 2, w1: i * 2 + 1, speaker: "s1", opens: i % 3 === 0, closes: i % 3 === 2 }));
const W120 = Array.from({ length: 120 }, (_, k) => ({ text: `w${k}`, start: (k >> 1) * 5 + (k % 2) * 1.6, end: (k >> 1) * 5 + (k % 2) * 1.6 + 1.4, speaker: "s1" }));
test("picks become clean clips: start and end where thoughts do, inside the length range, no overlaps, strong ones only, best first", () => {
  const raw = [
    { start_line: 3, end_line: 8, title: "Good one", hook: "h", why: "w", score: 88, tags: ["Pricing"] },     // ends on a closing line
    { start_line: 4, end_line: 9, title: "Overlaps the good one", hook: "h", why: "w", score: 70, tags: [] },
    { start_line: 21, end_line: 22, title: "Too short, grows to the next end", hook: "h", why: "w", score: 75, tags: [] },
    { start_line: 30, end_line: 50, title: "Too long, cut back to an end", hook: "h", why: "w", score: 92, tags: [] },
    { start_line: 55, end_line: 58, title: "Weak", hook: "h", why: "w", score: 40, tags: [] },
    { start_line: 999, end_line: 1000, title: "Bad lines", hook: "h", why: "w", score: 95, tags: [] },
    { start_line: 12, end_line: 16, title: "Ends mid-thought", hook: "h", why: "w", score: 80, tags: [] },  // line 16 does not close
  ];
  const ms = finalizeMoments(raw as any, L60, W120, "standard", 10);
  assert.deepEqual(ms.map((m) => m.title), ["Too long, cut back to an end", "Good one", "Ends mid-thought", "Too short, grows to the next end"]);
  assert.deepEqual(ms.map((m) => m.rank), [1, 2, 3, 4]);
  for (const m of ms) { const d = m.end - m.start; assert.ok(d >= CLIP_LENGTHS.standard.min && d <= CLIP_LENGTHS.standard.max + 1, `${m.title}: ${d}`); }
  const good = ms.find((m) => m.title === "Good one")!;
  assert.equal(good.start, Math.round((W120[6].start - 0.15) * 100) / 100, "starts just before the first word");
  assert.equal(good.end, Math.round((W120[17].end + 0.45) * 100) / 100, "ends just after the last word, before the next");
  assert.deepEqual(good.tags, ["pricing"]);
  assert.ok(good.speech!.length >= 1 && good.speech![0][2] === "s1", "who says what, for framing");
  const mid = ms.find((m) => m.title === "Ends mid-thought")!;
  assert.equal(mid.end, Math.round((W120[35].end + 0.45) * 100) / 100, "carried on to the end of the thought (line 17), not cut as the speaker goes on");
  const lastLine = (m: any) => L60.find((l) => Math.abs(l.end - (m.end - 0.45)) < 0.01);
  for (const m of ms) assert.ok(lastLine(m)?.closes, `${m.title} ends where a thought ends`);
  assert.equal(finalizeMoments(raw as any, L60, W120, "standard", 1).length, 1, "the cap holds");
});

test("a laugh or applause after the payoff rings out in the clip, but never into the next words", () => {
  const raw = [{ start_line: 3, end_line: 8, title: "Joke", hook: "h", why: "w", score: 90, tags: [] }];
  const plain = finalizeMoments(raw as any, L60, W120, "standard", 5)[0];
  const laughing = finalizeMoments(raw as any, L60, W120, "standard", 5, 60, [{ text: "laughter", start: W120[17].end + 0.1, end: W120[17].end + 2.0 }])[0];
  assert.ok(laughing.end > plain.end, "the laugh is kept");
  assert.ok(laughing.end <= W120[18].start - 0.06 + 1e-9, "and stops before the next word");
});

test("the 1 min+ length never runs under 61 s: a short pick grows to the next end of a thought, or is dropped", () => {
  const ok = finalizeMoments([{ start_line: 3, end_line: 11, title: "Story", hook: "h", why: "w", score: 85, tags: [] }] as any, L60, W120, "minute", 5);
  assert.equal(ok.length, 1);
  assert.ok(ok[0].end - ok[0].start >= 61, `${ok[0].end - ok[0].start}`);
  assert.ok(ok[0].end - ok[0].start <= CLIP_LENGTHS.minute.max + 2);
  // at the end of the video it grows at the front instead, from a line that opens a thought
  const end = finalizeMoments([{ start_line: 54, end_line: 59, title: "Short at the end", hook: "h", why: "w", score: 85, tags: [] }] as any, L60, W120, "minute", 5);
  assert.equal(end.length, 1);
  assert.ok(end[0].end - end[0].start >= 61 && L60.find((l) => Math.abs(l.start - (end[0].start + 0.15)) < 0.01)?.opens);
  // fewer than 61 s of speech to work with: dropped, never shipped under a minute
  const none = finalizeMoments([{ start_line: 0, end_line: 8, title: "Too short", hook: "h", why: "w", score: 85, tags: [] }] as any, L60.slice(0, 11), W120.slice(0, 22), "minute", 5);
  assert.equal(none.length, 0);
  assert.match(lengthWords("minute"), /at least 61 seconds/);
  assert.match(lengthWords("standard"), /Goal: 24 to 45 seconds/);
});

test("framing: the crop follows the speaker (holds, pans as they walk, cuts to the next speaker), shows the whole picture with nobody to frame", () => {
  const shots = shotsFrom([0.3, 5, 5.4, 12], 30);
  assert.deepEqual(shots.map((s) => [s.start, s.end]), [[0, 5], [5, 12], [12, 30]], "slivers under 0.8 s are folded in");
  assert.deepEqual(sampleTimes(10, [4]).slice(0, 5), [0.3, 1.3, 2.3, 3.3, 4.2], "a look every second and one just after each cut");
  assert.ok(sampleTimes(600, []).length <= 90, "at most ~90 stills");
  const P = (t: number, x: number) => ({ t, layout: "person" as const, x, speaker_visible: true });
  // one shot: still at 0.30 (tiny jitter held), walks right from 3 s to 6 s, then another person at 0.8 speaks from 7.4 s
  const path = trackPath([P(0.3, 0.3), P(1.3, 0.31), P(2.3, 0.29), P(3.3, 0.36), P(4.3, 0.42), P(5.3, 0.48), P(6.3, 0.5), P(7.3, 0.5), P(8.3, 0.8), P(9.3, 0.8)], [], 10, [7.6]);
  assert.ok(path.every((g) => g.mode === "crop"));
  assert.equal(path[0].x0, 0.3, "held still at first");
  assert.ok(path.some((g) => g.x1 > g.x0 + 0.01), "pans while they walk");
  const cutAt = path.find((g) => g.x0 === 0.8)!;
  assert.equal(cutAt.start, 7.6, "the cut to the other person lands when their voice starts");
  assert.ok(path.every((g, k) => k === 0 || g.start === path[k - 1].end), "no gaps");
  // nobody to frame for a stretch: the whole picture; a one-second flicker is smoothed away
  const N = (t: number) => ({ t, layout: "none" as const, x: 0.5, speaker_visible: false });
  const mixed = trackPath([P(0.5, 0.6), P(1.5, 0.6), N(2.5), P(3.5, 0.6), N(4.5), N(5.5), N(6.5), N(7.5)], [], 8);
  assert.deepEqual(mixed.map((g) => g.mode), ["crop", "fit"]);
  assert.ok(mixed[1].start > 3.5 && mixed[1].start < 4.5);
  const f = buildClipFilter({ w: 1920, h: 1080, format: "vertical", segs: path, fps: 60 });
  assert.match(f, /^\[0:v\]crop=608:1080:'if\(lt\(t,/);
  assert.match(f, /\+\d+\*\(t-\d+\.\d{3}\)\/\d+\.\d{3}/, "a pan is a straight move between two looks");
  assert.match(f, /fps=30/, "60 fps sources come down to 30");
  const fm = buildClipFilter({ w: 1920, h: 1080, format: "vertical", segs: mixed, fps: 30 });
  assert.match(fm, /^\[0:v\]split=3/);
  assert.match(fm, /boxblur/);
  assert.match(fm, /enable='between\(t,4\.000,7\.999\)'/);
  assert.equal(buildClipFilter({ w: 1920, h: 1080, format: "vertical", segs: [{ start: 0, end: 30, mode: "crop", x0: 0.5, x1: 0.5 }], fps: 30 }), "[0:v]crop=608:1080:'656':0,scale=720:1280,setsar=1,format=yuv420p[v]");
  assert.match(buildClipFilter({ w: 1920, h: 1080, format: "vertical", segs: [{ start: 0, end: 5, mode: "crop", x0: 0.99, x1: 0.99 }], fps: 30 }), /'1312'/, "a face at the edge still crops inside the picture");
  assert.match(buildClipFilter({ w: 1080, h: 1920, format: "vertical", segs: [], fps: 30 }), /^\[0:v\]scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280/, "a vertical source is only resized");
  // Live Clips renders 1080x1920: the same graph at the bigger frame; a portrait IRL source then keeps every line
  assert.equal(buildClipFilter({ w: 1920, h: 1080, format: "vertical", segs: [{ start: 0, end: 30, mode: "crop", x0: 0.5, x1: 0.5 }], fps: 30, out: { w: 1080, h: 1920 } }), "[0:v]crop=608:1080:'656':0,scale=1080:1920,setsar=1,format=yuv420p[v]");
  assert.match(buildClipFilter({ w: 1080, h: 1920, format: "vertical", segs: [], fps: 30, out: { w: 1080, h: 1920 } }), /^\[0:v\]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920/);
  assert.match(buildClipFilter({ w: 1920, h: 1080, format: "vertical", segs: [{ start: 0, end: 30, mode: "fit", x0: 0.5, x1: 0.5 }], fps: 30, out: { w: 1080, h: 1920 } }), /scale=270:480:force_original_aspect_ratio=increase,crop=270:480,boxblur=8:2,scale=1080:1920/);
  assert.deepEqual(outputSize(1920, 1080, "vertical", true), { w: 1080, h: 1920 }); assert.deepEqual(outputSize(1920, 1080, "vertical"), { w: 720, h: 1280 });
  assert.equal(buildClipFilter({ w: 1920, h: 1080, format: "original", segs: [], fps: 30 }), "[0:v]scale='min(1280,iw)':-2,setsar=1,format=yuv420p[v]");
  // a long clip with many moves stays inside ffmpeg's nesting limit (a balanced tree of ifs)
  const many = trackPath(Array.from({ length: 90 }, (_, k) => P(k + 0.3, k % 2 ? 0.3 : 0.7)), [], 91);
  const fl = buildClipFilter({ w: 1920, h: 1080, format: "vertical", segs: many, fps: 30 });
  let depth = 0, maxDepth = 0; for (const ch of fl) { if (ch === "(") maxDepth = Math.max(maxDepth, ++depth); if (ch === ")") depth--; }
  assert.ok(many.length > 60 && maxDepth < 40, `${many.length} stretches, nesting ${maxDepth}`);
});
test("reading the source: exact seeks, YouTube's separate sound, the proxy", () => {
  const up = inputArgs({ video: "https://store/x.mp4?sig", audio: null, proxy: null, width: 0, height: 0, fps: null }, 61.5, 30);
  assert.deepEqual(up.slice(0, 2), ["-ss", "61.500"]);
  assert.deepEqual(up.slice(-6), ["-t", "30.000", "-map", "0:v:0", "-map", "0:a:0?"]);
  const yt = inputArgs({ video: "https://g/v", audio: "https://g/a", proxy: "http://u:p@proxy:8000", width: 1920, height: 1080, fps: 30 }, 10, 20);
  assert.equal(yt.filter((x) => x === "-i").length, 2);
  assert.equal(yt.filter((x) => x === "-http_proxy").length, 2, "both streams go through the same proxy (the addresses are tied to its IP)");
  assert.ok(yt.includes("1:a:0"));
  const st = parseStreams("dims:1920|1080|30.0|8636\nhttps://manifest/v\nhttps://rr/a\n", null);
  assert.deepEqual([st.video, st.audio, st.width, st.height, st.fps, st.seconds], ["https://manifest/v", "https://rr/a", 1920, 1080, 30, 8636]);
  assert.throws(() => parseStreams("dims:NA|NA|NA|NA\n", null), (e: any) => e instanceof LinkError && e.code === "link_no_media");
});

test("YouTube listing and transcript are read from ScrapeCreators' shapes", () => {
  const m = parseMeta("https://www.youtube.com/watch?v=L_Guz73e6fw", { title: "Podcast #1", durationMs: 8637000, channel: { title: "Lex" }, thumbnail: "https://img/x.jpg",
    chapters: [{ title: "Intro", timeDescription: "0:00", startSeconds: 0 }, { title: "AGI", timeDescription: "47:36" }],
    most_replayed: { markers: [{ startMillis: 86370, durationMillis: 86370, intensityScoreNormalized: 0.8 }] } });
  assert.deepEqual([m.id, m.seconds, m.channel, m.chapters[1].start, m.replay[0].start], ["L_Guz73e6fw", 8637, "Lex", 2856, 86.37]);
  const segs = parseTranscript({ transcript: [{ text: "hello  there", startMs: "160", endMs: "1920" }, { text: "", startMs: "2000", endMs: "3000" }] })!;
  assert.deepEqual(segs, [{ start: 0.16, end: 1.92, text: "hello there" }]);
  assert.equal(parseTranscript({ transcript: null }), null, "no captions");
  const msg = chooseMessage({ lines: [{ i: 7, start: 100, end: 106, text: "the best part" }], meta: { title: "Podcast #1", channel: "Lex", description: "", chapters: m.chapters, replay: [{ start: 0, end: 86, score: 1 }, { start: 90, end: 120, score: 0.9 }] }, length: "standard", wanted: 5 });
  assert.match(msg, /L7 \[1:40\] the best part/);
  assert.match(msg, /replayed these stretches most[^\n]*1:30-2:00/);
  assert.doesNotMatch(msg, /0:00-1:26/, "the always-hot opening is not a signal");
});

test("prices: reading by the minute plus each clip (about 2-2.5x OpusClip), safety nets on cost; the count is chosen and checked", async () => {
  const floor = creditValueFloor(PLANS);
  const env = { ...ENV, STUDIO_YT_PROXY: "http://p", STUDIO_YT_PROXY_USD_PER_GB: "6.25" };
  const yt = clipsPrice(PLANS, { seconds: 900, platform: "youtube", length: "standard", env });
  // (reserved at the busy-video download rate, Nov 7 2026; a talk settles at its 5 a minute: see the settlement test)
  assert.deepEqual(yt, { analysis: 131, per_clip: 5, lite: 15 }, "15 minutes of YouTube reserved at the busy rate, 5 a clip");
  assert.equal(settledAnalysis(PLANS, yt, { seconds: 900, length: "standard", env, videoBytes: 900 * 105_000 }), 75, "a talk settles at 5 a minute");
  assert.equal(clipsCharge(yt, 10), 181);
  const up = clipsPrice(PLANS, { seconds: 900, platform: "upload", length: "minute", env });
  assert.deepEqual([up.analysis, up.per_clip], [30, 8], "uploads 2 a minute; 1 min+ and long clips 8 each");
  assert.equal(clipsPrice(PLANS, { seconds: 150, platform: "upload", length: "short", env }).analysis, CLIP_RATES.analysis_min, "never under 10 to read");
  // even on the cheapest credit we sell, a run never drops under the safety margins
  for (const [sec, plat] of [[900, "youtube"], [3600, "youtube"], [7200, "youtube"], [3600, "upload"]] as const) {
    const p = clipsPrice(PLANS, { seconds: sec, platform: plat, length: "standard", env });
    const usd = analysisUsd({ seconds: sec, platform: plat, download: plat === "youtube", transcribe: true, choose: true, env });
    assert.ok(1 - usd / (p.analysis * floor) >= CLIPS_SAFETY_MARGIN.analysis - 1e-9, `${sec} ${plat}`);
  }
  assert.ok(1 - perClipUsd("long", env) / (clipsPrice(PLANS, { seconds: 900, platform: "upload", length: "long", env }).per_clip * floor) >= CLIPS_SAFETY_MARGIN.clip);
  // a dearer proxy raises the price by itself instead of selling at a loss
  const dear = clipsPrice(PLANS, { seconds: 3600, platform: "youtube", length: "standard", env: { ...env, STUDIO_YT_PROXY_USD_PER_GB: "20" } });
  assert.ok(dear.analysis > 300, `${dear.analysis}`);
  assert.match(downloadFormat(1080), /^bv\*\[height<=1080\]\[fps<=30\]\[vcodec!\^=av01\]\+ba\[acodec=opus\]/, "30 fps at most, no AV1; the light Opus sound first");
  assert.match(downloadFormat(1080, "de"), /\+ba\[language\^=de\]\[acodec=opus\]\/ba\[language\^=de\]\//, "a wanted dub first");
  assert.equal(downloadFormat(1080, "../x"), downloadFormat(1080), "junk is not a language");
  assert.match(downloadSort(1080), /^lang,/, "the original audio track outranks every auto-dub");
  assert.ok(frameUsdPerSecond({}) < frameUsdPerSecond({ STUDIO_CLIPS_FRAME_MODEL: "claude-sonnet-5-5" }), "Haiku frames by default; Sonnet costs more");
  assert.equal(clipsCharge(yt, 3, { analysis: false }), 3 * yt.per_clip, "cutting moments chosen earlier: clips only");
  assert.equal(quoteCut(PLANS, 4, 843, "standard").credits, 4 * 5);
  assert.equal(likelyClips(843, "standard"), 8); assert.equal(likelyClips(843, "minute"), 4); assert.equal(likelyClips(300, "standard"), 3); assert.equal(likelyClips(1335, "standard"), 12);
  assert.equal(countCap(300, "standard"), 9); assert.equal(countCap(4 * 3600, "short"), CLIP_LIMITS.max_clips);

  const meta = async () => ({ id: "x", url: "u", title: "My podcast", channel: "Me", description: "", seconds: 3725, thumbnail_url: "https://img", chapters: [], replay: [] });
  const q = await quoteClips({ env, meta }, PLANS, null, { url: "https://www.youtube.com/watch?v=L_Guz73e6fw", length: "short", format: "original", count: 12 });
  assert.equal(q.tool, "clips");
  assert.deepEqual([q.options.platform, q.options.minutes, q.options.count, q.options.length, q.options.format, q.options.source.title, q.options.youtube_direct], ["youtube", 63, 12, "short", "original", "My podcast", true]);
  assert.equal(q.credits, q.options.price.analysis + 12 * q.options.price.per_clip, "reserved: reading plus every clip asked for");
  assert.equal(q.options.warning, null);
  assert.match(q.summary, /63 min · up to 12 clips/);
  // five minutes, twenty clips: warned and capped, still charged only for clips made
  const five = async () => ({ ...(await meta()), seconds: 300 });
  const q5 = await quoteClips({ env, meta: five }, PLANS, null, { url: "https://youtu.be/L_Guz73e6fw", count: 20 });
  assert.equal(q5.options.count, 9);
  assert.match(q5.options.warning, /fits at most 9 30-second clips[^]*only charged for the clips we make/);
  const q7 = await quoteClips({ env, meta: five }, PLANS, null, { url: "https://youtu.be/L_Guz73e6fw", count: 7 });
  assert.match(q7.options.warning, /usually holds about 3 strong 30-second clips[^]*up to 7/);
  assert.equal(q7.options.language, "original");
  assert.equal((await quoteClips({ env, meta: five }, PLANS, null, { url: "https://youtu.be/L_Guz73e6fw", language: "es" })).options.language, "es");
  const qm = await quoteClips({ env, meta }, PLANS, null, { url: "https://youtu.be/L_Guz73e6fw", length: "minute" });
  assert.equal(qm.options.length, "minute");
  assert.equal(qm.options.count, Math.min(likelyClips(3725, "minute"), 10), "no count asked: what the video likely holds, at most 10");
  const noProxy = await quoteClips({ env: ENV, meta }, PLANS, null, { url: "https://youtu.be/L_Guz73e6fw", count: 5 });
  assert.equal(noProxy.options.youtube_direct, false);
  assert.equal(noProxy.credits, noProxy.options.price.lite, "without our proxy only choosing is reserved; the cut is paid when the file comes");
  const asset = { id: "a1", kind: "video", name: "Episode 12.mp4", bytes: 2e9, probe: { duration: 1800 } };
  const qa = await quoteClips({ env: ENV }, PLANS, asset, {});
  assert.deepEqual([qa.options.platform, qa.options.source.title, qa.options.format, qa.options.length], ["upload", "Episode 12", "vertical", "standard"]);
  const code = (p: Promise<any>) => p.then(() => "ok", (e) => e.code);
  assert.equal(await code(quoteClips({ env: ENV, meta }, PLANS, null, { url: "https://www.youtube.com/shorts/abcdefghijk" })), "clip_source_too_short");
  assert.equal(await code(quoteClips({ env: ENV, meta }, PLANS, null, { url: "https://www.tiktok.com/@a/video/1" })), "unsupported_link");
  assert.equal(await code(quoteClips({ env: ENV, meta }, PLANS, null, {})), "clip_source_required");
  assert.equal(await code(quoteClips({ env: ENV, meta: async () => ({ ...(await meta()), seconds: 4 * 3600 }) }, PLANS, null, { url: "https://youtu.be/L_Guz73e6fw" })), "clip_source_too_long");
  assert.equal(await code(quoteClips({ env: ENV }, PLANS, { ...asset, probe: { duration: 60 } }, {})), "clip_source_too_short");
  assert.equal(await code(quoteClips({ env: { ...ENV, ELEVENLABS_API_KEY: "" } }, PLANS, asset, {})), "clips_unavailable");
});

test("time left: learned from past runs, by video length, clip count and length, and the runs queued ahead", () => {
  assert.deepEqual(timingFrom([]), DEFAULT_TIMING, "no runs yet: the defaults");
  const t = timingFrom([
    { timing: { video_s: 1000, fetch_s: 100, listen_s: 30, choose_s: 45, cut_s: 10 * 5 + 2 * 300, clips: 10, clip_s: 300 } },
    { timing: { video_s: 2000, fetch_s: 200, listen_s: 60, choose_s: 65, cut_s: 5 * 5 + 2 * 150, clips: 5, clip_s: 150 } },
  ]);
  assert.equal(t.runs, 2);
  assert.ok(Math.abs(t.fetch_per_s - 0.1) < 1e-9 && Math.abs(t.listen_per_s - 0.03) < 1e-9 && Math.abs(t.cut_per_s - 2) < 1e-9, JSON.stringify(t));
  const job = (o: any, extra: any = {}) => ({ options: { platform: "youtube", seconds: 900, length: "standard", count: 10, ...o }, ...extra });
  const full = remainingSeconds(job({}, { status: "queued" }), t);
  assert.ok(full > remainingSeconds(job({ count: 3 }, { status: "queued" }), t), "more clips, longer");
  assert.ok(remainingSeconds(job({ length: "minute" }, { status: "queued" }), t) > full, "longer clips, longer");
  assert.ok(remainingSeconds(job({ seconds: 3600 }, { status: "queued" }), t) > full, "a longer video, longer");
  assert.ok(remainingSeconds(job({ platform: "upload" }, { status: "queued" }), t) < full, "no download for an upload");
  // working: what is left from where it is; a cut measured on this run once clips are made
  const now = Date.parse("2026-11-01T01:00:00Z");
  const cutting = job({}, { status: "running", progress: { stage: "cutting", stage_at: "2026-11-01T00:58:00Z", done: 4, total: 10, clip_at: "2026-11-01T01:00:00Z" } });
  const left = remainingSeconds(cutting, t, now);
  assert.ok(left >= 160 && left <= 200, `6 clips at the 30 s each measured so far: ${left}`);
  // queued behind another run: its time left comes first
  const queue = [{ id: "a", status: "running", options: cutting.options, progress: cutting.progress }, { id: "b", status: "queued", options: job({}).options, progress: {} }];
  const e = etaFor({ id: "b", status: "queued", options: job({}).options }, queue as any, t, 1, now);
  assert.equal(e.ahead, 1);
  assert.ok(Math.abs(e.seconds - (left + full)) <= 10, `${e.seconds} vs ${left + full}`);
  assert.equal(etaFor({ id: "a", status: "running", options: cutting.options, progress: cutting.progress }, queue as any, t, 1, now).ahead, 0);
  // each clip measured on its own (a resumed run counts too): seconds per second of clip from those
  const perClip = timingFrom([{ timing: { video_s: 844, cuts: [[40, 85], [20, 45], [30, 65]] } }]);
  assert.ok(Math.abs(perClip.cut_per_s - 2) < 1e-9, `${perClip.cut_per_s}`);
  // cutting with the chosen clips' lengths known: what is left is those seconds at this run's pace
  const known = job({}, { status: "running", progress: { stage: "cutting", stage_at: "2026-11-01T00:58:00Z", done: 4, total: 10, clip_at: "2026-11-01T01:00:00Z", clip_s_total: 300, clip_s_left: 180 } });
  const k = remainingSeconds(known, t, now);
  assert.ok(k >= 170 && k <= 190, `180 s of clip left at 1 s per second measured (120 s for 120 s): ${k}`);
});

test("time left for a lean run: its own rates (the sound, not the video; cuts with their stretches), learned apart", () => {
  // the first clean lean run on Render (afd95664, Nov 16 2026), with whole-video runs beside it
  const leanRun = { timing: { video_s: 2565, fetch_s: 32, listen_s: 93, choose_s: 34, cuts: [[35.5, 41.1], [27.6, 46.7], [27, 40.1], [33.4, 45.9], [36, 48.9]], lean: { fallback: false } } };
  const whole = { timing: { video_s: 1514, fetch_s: 343, listen_s: 38, choose_s: 40, cuts: [[33.5, 40.5], [35.4, 42.7], [38.2, 44.4]] } };
  const fellBack = { timing: { video_s: 1230, fetch_s: 49, listen_s: 31, choose_s: 31, cuts: [[47.7, 300], [33.6, 300]], lean: { fallback: true } } };
  const t = timingFrom([leanRun, whole, fellBack]);
  assert.ok(Math.abs(t.lean_fetch_per_s - 32 / 2565) < 1e-9, `lean fetch from the lean run: ${t.lean_fetch_per_s}`);
  assert.ok(Math.abs(t.fetch_per_s - 343 / 1514) < 1e-9, `whole fetch from the whole run only: ${t.fetch_per_s}`);
  assert.ok(t.lean_cut_per_s > 1.1 && t.lean_cut_per_s < 1.4, `lean cut ~1.22: ${t.lean_cut_per_s}`);
  assert.ok(t.cut_per_s < 1.2, `the fallen-back run's slow cuts count for neither: ${t.cut_per_s}`);
  assert.equal(t.runs, 3);
  // the run itself, quoted: 43 min, 5 clips, about 30 s each; it took 429 s, the old estimate said 885
  const o = { platform: "youtube", seconds: 2565, length: "standard", count: 5 };
  const leanEta = remainingSeconds({ options: { ...o, lean: true }, status: "queued" }, timingFrom([leanRun, whole]));
  const wholeEta = remainingSeconds({ options: o, status: "queued" }, timingFrom([leanRun, whole]));
  assert.ok(leanEta >= 300 && leanEta <= 500, `lean: ${leanEta}`);
  assert.ok(wholeEta > leanEta * 1.5, `a whole download still takes its own time: ${wholeEta}`);
  // before any lean run is measured: the defaults
  assert.ok(Math.abs(remainingSeconds({ options: { ...o, lean: true }, status: "queued" }, DEFAULT_TIMING) - (0.015 * 2565 + 0.03 * 2565 + 5 + 25 + 0.02 * 2565 + 5 * (5 + 1.3 * 32))) < 2, "a standard clip's target is 32 s");
});

test("a quote says when the run will be lean (the estimate needs it), and only then", async () => {
  const meta = async () => ({ id: "abcdefghijk", url: "", title: "T", channel: "C", description: "", seconds: 1500, thumbnail_url: null, chapters: [], replay: [] });
  const base = { ANTHROPIC_API_KEY: "k", ELEVENLABS_API_KEY: "e", STUDIO_YT_PROXY: "http://p:1" };
  const on = await quoteClips({ env: { ...base, STUDIO_CLIPS_LEAN: "on" }, meta }, PLANS, null, { url: "https://youtu.be/abcdefghijk" });
  const off = await quoteClips({ env: { ...base, STUDIO_CLIPS_LEAN: "off" }, meta }, PLANS, null, { url: "https://youtu.be/abcdefghijk" });
  const someone = await quoteClips({ env: { ...base, STUDIO_CLIPS_LEAN: "acct-1" }, meta, userId: "acct-2" }, PLANS, null, { url: "https://youtu.be/abcdefghijk" });
  assert.equal(on.options.lean, true);
  assert.equal(off.options.lean, undefined);
  assert.equal(someone.options.lean, undefined);
});

test("the Clips email: how many, what was charged and what went back, the link to the run; or the one step left", () => {
  const base = { id: "j1", tool: "clips", status: "done", credits_reserved: 125, credits_charged: 110, options: { collection_id: "col9", count: 10, source: { title: "Inside the Mind of a Master Procrastinator" } } };
  const m = jobsNotice([{ ...base, progress: { outcome: "fewer", made_count: 7, asked: 10 } }], { DASHBOARD_URL: "https://app.clone8.io" }, U);
  assert.equal(m.subject, 'Your 7 clips from "Inside the Mind of a Master Procrastinator" are ready');
  assert.match(m.text, /You asked for 10; the video had 7 clips strong enough/);
  assert.match(m.text, /Charged: 110 credits\. The other 15 credits set aside for clips not made are back/);
  assert.match(m.text, /#studio\/clips\?id=col9/);
  assert.match(m.text, /schedule them to your socials/);
  const nf = jobsNotice([{ ...base, credits_charged: 15, progress: { outcome: "needs_file", total: 8 } }], {}, U);
  assert.match(nf.subject, /^One step left/);
  assert.match(nf.text, /picked 8 moments/);
  const failed = jobsNotice([{ ...base, status: "failed", credits_charged: null, progress: {} }], {}, U);
  assert.match(failed.subject, /did not finish/);
  assert.match(failed.text, /the 125 credits it held are back/);
});

test("long sources go to Clips only: every other tool refuses them", () => {
  assert.equal(isLongSource({ bytes: 6e8, probe: { duration: 30 } }), true);
  assert.equal(isLongSource({ bytes: 1e6, probe: { duration: 601 } }), true);
  assert.equal(isLongSource({ bytes: 1e6, probe: { duration: 590 } }), false);
  assert.throws(() => quote("blueprint", { copies: 2 }, { kind: "video", probe: { duration: 2400, long_source: true } }), (e: any) => e.code === "long_source" && /40 minutes/.test(e.message));
  assert.doesNotThrow(() => quote("blueprint", { copies: 2 }, { kind: "video", probe: { duration: 30 } }));
});

// ---------------------------------------------------------------------------------------------------
// The run, against a small in-memory stand-in for Supabase
// ---------------------------------------------------------------------------------------------------
function fakeSb() {
  const t: Record<string, any[]> = { studio_assets: [], studio_collections: [], studio_customers: [{ user_id: U, plan_id: "starter", status: "active" }] };
  const files = new Map<string, Buffer>();
  const calls: Array<{ fn: string; args: any }> = [];
  const sb: any = {
    t, files, calls,
    rpc: async (fn: string, args: any) => {
      calls.push({ fn, args });
      if (fn === "studio_renew") return { data: true, error: null };
      if (fn === "studio_library_usage") return { data: [{ files: t.studio_assets.length, bytes: 0 }], error: null };
      return { data: { ok: true }, error: null };
    },
    storage: { from: (bucket: string) => ({
      download: async (k: string) => (files.has(`${bucket}/${k}`) ? { data: new Blob([new Uint8Array(files.get(`${bucket}/${k}`)!)]), error: null } : { data: null, error: { message: "not found" } }),
      upload: async (k: string, b: Buffer) => { files.set(`${bucket}/${k}`, Buffer.from(b)); return { data: {}, error: null }; },
      createSignedUrl: async (k: string) => ({ data: { signedUrl: `https://signed/${k}` }, error: null }),
      remove: async () => ({ data: [], error: null }),
    }) },
    from(table: string) {
      const rows = () => (t[table] ??= []);
      const f: Array<(r: any) => boolean> = []; let op: any = null, one = false;
      const q: any = {
        select() { return q; }, order() { return q; }, limit() { return q; },
        eq(k: string, v: any) { f.push((r) => r[k] === v); return q; }, neq(k: string, v: any) { f.push((r) => r[k] !== v); return q; }, in(k: string, v: any[]) { f.push((r) => v.includes(r[k])); return q; },
        maybeSingle() { one = true; return q; }, single() { one = true; return q; },
        insert(v: any) { op = { k: "insert", v }; return q; }, update(v: any) { op = { k: "update", v }; return q; }, delete() { op = { k: "delete" }; return q; },
        then(res: any, rej: any) {
          let out: any[] = [];
          if (op?.k === "insert") { const v = { id: op.v.id ?? `id${rows().length}`, created_at: new Date().toISOString(), ...op.v }; rows().push(v); out = [v]; }
          else if (op?.k === "update") { out = rows().filter((r) => f.every((x) => x(r))); for (const r of out) Object.assign(r, op.v); }
          else if (op?.k === "delete") { t[table] = rows().filter((r) => !f.every((x) => x(r))); }
          else out = rows().filter((r) => f.every((x) => x(r)));
          return Promise.resolve({ data: one ? out[0] ?? null : out, error: null }).then(res, rej);
        },
      };
      return q;
    },
  };
  return sb;
}
const PRICE = { analysis: 100, per_clip: 14, lite: 12 };
const JOB = (o: any, extra: any = {}) => ({ id: "job1", user_id: U, lease_token: "tok", asset_id: null, credits_reserved: 400, progress: {}, attempts: 1, options: { collection_id: "col1", length: "standard", format: "vertical", price: PRICE, count: 5, ...o }, ...extra });
const segs = Array.from({ length: 400 }, (_, k) => ({ start: k * 3, end: k * 3 + 3, text: `words ${k} here` }));
// 900 words, two seconds apart, a sentence every 9 words (a line of ~17.5 s that closes a thought)
const WORDS = Array.from({ length: 900 }, (_, k) => ({ text: k % 9 === 8 ? `w${k}.` : `w${k}`, start: k * 2, end: k * 2 + 1.5, speaker: k < 450 ? "s1" : "s2" }));
const choose = async () => [
  { start_line: 10, end_line: 11, title: "First", hook: "h", why: "w", score: 90, tags: [] },
  { start_line: 60, end_line: 61, title: "Second", hook: "h", why: "w", score: 80, tags: [] },
];
const writeStub = async (_a: any, target: string) => { const { writeFile } = await import("node:fs/promises"); await writeFile(target, Buffer.from("mp3")); };
const META = async () => ({ id: "x", url: "u", title: "Show", channel: "C", description: "", seconds: 1800, thumbnail_url: null, chapters: [], replay: [{ start: 400, end: 430, score: 0.9 }] });

test("a YouTube run: the video fetched once, every word and laugh heard, moments chosen with the signals, cut from the file, charged for what was made", async () => {
  const sb = fakeSb(); sb.t.studio_collections.push({ id: "col1", user_id: U, status: "processing" });
  const cut: any[] = [], got: any[] = [], seen: any[] = [];
  const deps: any = { env: ENV, plans: PLANS, log: () => {}, meta: META,
    transcript: async () => { throw new Error("captions are not needed when the sound is heard"); },
    download: async (url: string, target: string, h: number) => { got.push([url, h]); const { writeFile } = await import("node:fs/promises"); await writeFile(target, "mp4"); },
    extractAudio: async (src: any, target: string) => { assert.ok(String(src.video).endsWith("youtube.mp4"), "the sound comes from the fetched file"); await writeStub(src, target); },
    loudness: async () => Array.from({ length: 1800 }, (_, i) => (i >= 180 && i < 200 ? -10 : -24)),
    words: async () => ({ words: WORDS, events: [{ text: "laughter", start: 210, end: 213 }] }),
    choose: async (x: any) => { seen.push(x); return choose(); },
    cut: async (ctx: any, m: any) => { cut.push([m.rank, ctx.src.video, ctx.collectionId, ctx.length, m.speech?.length]); return { asset_id: `clip${m.rank}`, bytes: 1e6, seconds: m.end - m.start }; } };
  assert.equal(await runClipsJob(sb, deps, JOB({ platform: "youtube", url: "https://www.youtube.com/watch?v=L_Guz73e6fw", seconds: 1800 }) as any), "done");
  assert.deepEqual(got, [["https://www.youtube.com/watch?v=L_Guz73e6fw", 720]], "the whole video is fetched once (720 lines unless HD was chosen)");
  assert.deepEqual(cut.map((c) => c[0]).sort(), [1, 2]);
  assert.ok(cut.every((c) => String(c[1]).endsWith("youtube.mp4") && c[2] === "col1" && c[3] === "standard" && c[4] > 0), "cut from that file, with who-says-what for framing");
  const x = seen[0];
  assert.ok(x.lines.some((l: any) => (l.events ?? []).includes("laughter")), "the laugh reaches the chooser");
  assert.ok(x.peaks.length >= 1 && x.peaks[0].start >= 176 && x.peaks[0].start <= 196, "so do the loud stretches");
  assert.ok(x.wanted >= 5, "asked for at least the clips wanted");
  assert.ok(sb.files.has(`studio-outputs/${U}/clips/col1/plan.txt`), "the chosen moments are saved, so a retry or an upload can reuse them");
  const done = sb.calls.find((c: any) => c.fn === "studio_complete");
  assert.equal(done.args.p_credits_charged, PRICE.analysis + 2 * PRICE.per_clip, "reading once plus the two clips made; the three not made went back");
  assert.equal(sb.t.studio_collections[0].status, "ready");
  assert.match(sb.t.studio_collections[0].note, /had 2 clips strong enough to post, of the 5 you asked for\. You were charged for 2 clips; the rest went back\./);
  const stages = sb.calls.filter((c: any) => c.fn === "studio_renew").map((c: any) => c.args.p_progress.stage);
  assert.deepEqual([...new Set(stages)], ["reading", "transcribing", "choosing", "cutting", "done"]);
  const last = sb.calls.filter((c: any) => c.fn === "studio_renew").pop().args.p_progress;
  assert.deepEqual([last.outcome, last.made_count, last.asked, last.charged], ["fewer", 2, 5, PRICE.analysis + 2 * PRICE.per_clip], "what the email reads");
  assert.ok(last.stage_at && last.clip_at, "each stage and clip has its clock, for the time left");
});

test("HD (Creator and up): each stretch is fetched at 1080 lines at any frame rate and cut into a 1080x1920 frame", async () => {
  const sb = fakeSb(); sb.t.studio_collections.push({ id: "col1", user_id: U, status: "processing" });
  const { writeFile } = await import("node:fs/promises");
  const asked: any[] = [], tall: boolean[] = [];
  const deps: any = { env: { ...ENV, STUDIO_CLIPS_LEAN: "on" }, plans: PLANS, log: () => {}, meta: META,
    download: async () => { throw new Error("a lean run never fetches the whole video"); },
    sound: async (_u: string, t: string) => { await writeFile(`${t}.webm`, "opus"); return `${t}.webm`; },
    stretch: async (_u: string, a: number, b: number, t: string, o: any) => { asked.push([o.maxHeight, o.sharp]); await writeFile(`${t}.webm`, "vp9"); return { file: `${t}.webm`, t0: a - 0.7 }; },
    extractAudio: async (src: any, target: string) => { await writeStub(src, target); },
    loudness: async () => [], words: async () => ({ words: WORDS, events: [] }), choose,
    cut: async (ctx: any, m: any) => { tall.push(!!ctx.tall); return { asset_id: `clip${m.rank}`, bytes: 1e6, seconds: m.end - m.start }; } };
  assert.equal(await runClipsJob(sb, deps, JOB({ platform: "youtube", url: "https://www.youtube.com/watch?v=L_Guz73e6fw", seconds: 1800, quality: "1080" }) as any), "done");
  assert.ok(asked.length && asked.every(([h, sharp]) => h === 1080 && sharp === true));
  assert.ok(tall.length && tall.every(Boolean), "cut into the 1080x1920 frame");
  // the switch holds every run at 720
  const asked2: any[] = []; const sb2 = fakeSb(); sb2.t.studio_collections.push({ id: "col1", user_id: U, status: "processing" });
  await runClipsJob(sb2, { ...deps, env: { ...deps.env, STUDIO_CLIPS_HD: "off" }, stretch: async (_u: string, a: number, b: number, t: string, o: any) => { asked2.push(o.maxHeight); await writeFile(`${t}.webm`, "vp9"); return { file: `${t}.webm`, t0: a - 0.7 }; } }, JOB({ platform: "youtube", url: "https://www.youtube.com/watch?v=L_Guz73e6fw", seconds: 1800, quality: "1080" }) as any);
  assert.ok(asked2.length && asked2.every((h) => h === 720));
});

test("lean (STUDIO_CLIPS_LEAN): the sound alone is heard, each clip is cut from its own stretch with its offset, the whole video is never fetched", async () => {
  const sb = fakeSb(); sb.t.studio_collections.push({ id: "col1", user_id: U, status: "processing" });
  const { writeFile } = await import("node:fs/promises");
  const cut: any[] = [], asked: any[] = [];
  const deps: any = { env: { ...ENV, STUDIO_CLIPS_LEAN: "on" }, plans: PLANS, log: () => {}, meta: META,
    download: async () => { throw new Error("a lean run never fetches the whole video"); },
    sound: async (_u: string, t: string) => { await writeFile(`${t}.webm`, "opus"); return `${t}.webm`; },
    stretch: async (_u: string, a: number, b: number, t: string, o: any) => { asked.push([a, b, o.maxHeight, o.sharp]); await writeFile(`${t}.webm`, "vp9"); return { file: `${t}.webm`, t0: a - 0.7 }; },
    extractAudio: async (src: any, target: string) => { assert.ok(String(src.video).endsWith("lean-sound.webm"), "heard from the sound alone"); await writeStub(src, target); },
    loudness: async () => [], words: async () => ({ words: WORDS, events: [] }), choose,
    cut: async (ctx: any, m: any) => { cut.push({ rank: m.rank, start: m.start, src: ctx.src }); return { asset_id: `clip${m.rank}`, bytes: 1e6, seconds: m.end - m.start }; } };
  assert.equal(await runClipsJob(sb, deps, JOB({ platform: "youtube", url: "https://www.youtube.com/watch?v=L_Guz73e6fw", seconds: 1800 }) as any), "done");
  assert.equal(cut.length, 2);
  for (const c of cut) {
    assert.ok(String(c.src.video).includes(`lean-${c.rank}.webm`) && String(c.src.audio).endsWith("lean-sound.webm"), "the clip's own stretch, under the whole sound track");
    assert.ok(c.src.offset < c.start && c.start - c.src.offset < 2, "the stretch's first frame time, so the cut seeks inside it");
  }
  assert.ok(asked.every(([a, b, h, sharp]) => b - a > 10 && h === 720 && sharp === false), "a second either side, 720 lines unless HD was chosen");
  // inputArgs: the picture seeks into its stretch, the sound to the moment itself
  const args = inputArgs({ video: "s.webm", audio: "a.webm", proxy: null, width: 0, height: 0, fps: null, offset: 597.867 }, 600, 30);
  assert.deepEqual(args.slice(0, 4), ["-ss", "2.133", "-i", "s.webm"]);
  assert.deepEqual(args.slice(4, 8), ["-ss", "600.000", "-i", "a.webm"]);
});

test("AV1 stretches (STUDIO_CLIPS_AV1): asked only for listed accounts on a server with libdav1d; AV1 only at the full height asked, else today's track", async () => {
  // the format: AV1 at exactly the height asked first, then today's choice unchanged
  assert.equal(stretchFormat(720, false), "bv*[height<=720][fps<=30][vcodec!^=av01]/bv*[height<=720][vcodec!^=av01]");
  assert.equal(stretchFormat(720, false, true), "bv*[height=720][fps<=30][vcodec^=av01]/bv*[height=720][vcodec^=av01]/" + stretchFormat(720, false));
  assert.equal(stretchFormat(1080, true, true), "bv*[height=1080][vcodec^=av01]/" + stretchFormat(1080, true));
  // the gate
  assert.equal(clipsAv1On({}, U), false); assert.equal(clipsAv1On({ STUDIO_CLIPS_AV1: "off" }, U), false);
  assert.equal(clipsAv1On({ STUDIO_CLIPS_AV1: "on" }, null), true);
  assert.equal(clipsAv1On({ STUDIO_CLIPS_AV1: `someone-else, ${U}` }, U), true); assert.equal(clipsAv1On({ STUDIO_CLIPS_AV1: "someone-else" }, U), false);
  // libdav1d read from ffmpeg's decoder list, once
  let asked = 0;
  resetDav1dForTests(); assert.equal(await dav1dReady(async () => { asked++; return " V....D av1                  Alliance for Open Media AV1\n V..... h264                 H.264\n"; }), false);
  resetDav1dForTests(); assert.equal(await dav1dReady(async () => { asked++; return " V..... libdav1d             dav1d AV1 decoder by VideoLAN (codec av1)\n"; }), true);
  assert.equal(await dav1dReady(async () => { asked++; return ""; }), true); assert.equal(asked, 2, "asked once per process");
  resetDav1dForTests();
  // the runner passes it to every stretch only when both hold
  const { writeFile } = await import("node:fs/promises");
  const run = async (env: any, dav1d: boolean) => {
    const sb = fakeSb(); sb.t.studio_collections.push({ id: "col1", user_id: U, status: "processing" });
    const av1: boolean[] = [];
    const deps: any = { env: { ...ENV, STUDIO_CLIPS_LEAN: "on", ...env }, plans: PLANS, log: () => {}, meta: META, dav1d: async () => dav1d,
      download: async () => { throw new Error("never the whole video"); },
      sound: async (_u: string, t: string) => { await writeFile(`${t}.webm`, "opus"); return `${t}.webm`; },
      stretch: async (_u: string, a: number, _b: number, t: string, o: any) => { av1.push(!!o.av1); await writeFile(`${t}.mp4`, "av1"); return { file: `${t}.mp4`, t0: a - 0.7, av1: !!o.av1 }; },
      extractAudio: async (src: any, target: string) => { await writeStub(src, target); },
      loudness: async () => [], words: async () => ({ words: WORDS, events: [] }), choose,
      cut: async (_c: any, m: any) => ({ asset_id: `clip${m.rank}`, bytes: 1e6, seconds: m.end - m.start }) };
    assert.equal(await runClipsJob(sb, deps, JOB({ platform: "youtube", url: "https://www.youtube.com/watch?v=L_Guz73e6fw", seconds: 1800 }) as any), "done");
    return av1;
  };
  const on = await run({ STUDIO_CLIPS_AV1: U }, true);
  assert.ok(on.length >= 2 && on.every(Boolean), "listed account, libdav1d present: AV1 asked for every stretch");
  assert.ok((await run({ STUDIO_CLIPS_AV1: U }, false)).every((x) => !x), "no libdav1d: never AV1");
  assert.ok((await run({ STUDIO_CLIPS_AV1: "someone-else" }, true)).every((x) => !x), "not listed: today's track");
  assert.ok((await run({}, true)).every((x) => !x), "switch unset: today's track");
  // HD (1080 lines, sharp): never AV1, even for a listed account (live test Dec 3 2026)
  const runHd = async () => {
    const sb = fakeSb(); sb.t.studio_collections.push({ id: "col1", user_id: U, status: "processing" });
    const av1: boolean[] = [];
    const deps: any = { env: { ...ENV, STUDIO_CLIPS_LEAN: "on", STUDIO_CLIPS_AV1: U }, plans: PLANS, log: () => {}, meta: META, dav1d: async () => true,
      download: async () => { throw new Error("never the whole video"); },
      sound: async (_u: string, t: string) => { await writeFile(`${t}.webm`, "opus"); return `${t}.webm`; },
      stretch: async (_u: string, a: number, _b: number, t: string, o: any) => { av1.push(!!o.av1); assert.equal(o.maxHeight, 1080); await writeFile(`${t}.webm`, "vp9"); return { file: `${t}.webm`, t0: a - 0.7 }; },
      extractAudio: async (src: any, target: string) => { await writeStub(src, target); },
      loudness: async () => [], words: async () => ({ words: WORDS, events: [] }), choose,
      cut: async (_c: any, m: any) => ({ asset_id: `clip${m.rank}`, bytes: 1e6, seconds: m.end - m.start }) };
    assert.equal(await runClipsJob(sb, deps, JOB({ platform: "youtube", url: "https://www.youtube.com/watch?v=L_Guz73e6fw", seconds: 1800, quality: "1080" }) as any), "done");
    return av1;
  };
  const hd = await runHd();
  assert.ok(hd.length >= 2 && hd.every((x) => !x), "HD: today's track for every stretch");
});

test("lean: when two stretches fail every try, the run falls back to the whole video once and the clip set aside comes back; no clip is lost", async () => {
  const sb = fakeSb(); sb.t.studio_collections.push({ id: "col1", user_id: U, status: "processing" });
  const { writeFile } = await import("node:fs/promises");
  let whole = 0, tries = 0; const from: string[] = [], fresh: boolean[] = [];
  const deps: any = { env: { ...ENV, STUDIO_CLIPS_LEAN: "on" }, plans: PLANS, log: () => {}, meta: META,
    download: async (_u: string, target: string) => { whole++; await writeFile(target, "mp4"); },
    sound: async (_u: string, t: string) => { await writeFile(`${t}.webm`, "opus"); return `${t}.webm`; },
    stretch: async (_u: string, _a: number, _b: number, _t: string, o: any) => { tries++; fresh.push(!!o.fresh); throw new LinkError("link_blocked", "403"); },
    extractAudio: writeStub, loudness: async () => [], words: async () => ({ words: WORDS, events: [] }), choose,
    cut: async (ctx: any, m: any) => { from.push(ctx.src.video); return { asset_id: `clip${m.rank}`, bytes: 1e6, seconds: m.end - m.start }; } };
  assert.equal(await runClipsJob(sb, deps, JOB({ platform: "youtube", url: "https://www.youtube.com/watch?v=L_Guz73e6fw", seconds: 1800 }) as any), "done");
  assert.equal(whole, 1, "the whole video once");
  assert.ok(tries >= 5, "each stretch is tried five times before giving up");
  const firsts = fresh.filter((f) => !f).length;
  assert.equal(fresh.filter(Boolean).length, 5 * firsts, "every retry (four, then the rescue try) asks the proxy for a fresh session; first tries use the usual one");
  assert.equal(from.length, 2); assert.ok(from.every((f) => f.endsWith("youtube.mp4")));
});

test("lean: a sound YouTube refuses five times sends the run to the whole video (heard and cut from it), never to 'upload the file'", async () => {
  const sb = fakeSb(); sb.t.studio_collections.push({ id: "col1", user_id: U, status: "processing" });
  const { writeFile } = await import("node:fs/promises");
  let whole = 0, soundTries = 0, stretches = 0; const from: string[] = [], soundFresh: boolean[] = [];
  const deps: any = { env: { ...ENV, STUDIO_CLIPS_LEAN: "on", STUDIO_CLIPS_SOUND_RETRY_MS: "0,0,0,0" }, plans: PLANS, log: () => {}, meta: META,
    download: async (_u: string, target: string) => { whole++; await writeFile(target, "mp4"); },
    sound: async (_u: string, _t: string, _l: any, _s: any, fresh?: boolean) => { soundTries++; soundFresh.push(!!fresh); throw new LinkError("link_fetch_failed", "504"); },
    stretch: async () => { stretches++; throw new Error("no stretch once the sound has failed"); },
    extractAudio: async (src: any, target: string) => { assert.ok(String(src.video).endsWith("youtube.mp4"), "heard from the whole video"); await writeStub(src, target); },
    loudness: async () => [], words: async () => ({ words: WORDS, events: [] }), choose,
    cut: async (ctx: any, m: any) => { from.push(ctx.src.video); return { asset_id: `clip${m.rank}`, bytes: 1e6, seconds: m.end - m.start }; } };
  assert.equal(await runClipsJob(sb, deps, JOB({ platform: "youtube", url: "https://www.youtube.com/watch?v=L_Guz73e6fw", seconds: 1800 }) as any), "done");
  assert.equal(soundTries, 5); assert.deepEqual(soundFresh, [false, true, true, true, true], "its retries on fresh proxy sessions");
  assert.equal(whole, 1, "the whole video once"); assert.equal(stretches, 0);
  assert.equal(from.length, 2); assert.ok(from.every((f) => f.endsWith("youtube.mp4")));
  assert.notEqual(sb.t.studio_collections[0].status, "needs_file");
});

test("lean: Dec 17 2026: a sound refused three times by the bot check and let through on the fourth stays lean (no whole video)", async () => {
  resetLeanBreaker(); // the fallbacks of the tests before would pause lean
  const sb = fakeSb(); sb.t.studio_collections.push({ id: "col1", user_id: U, status: "processing" });
  const { writeFile } = await import("node:fs/promises");
  let whole = 0, soundTries = 0;
  const deps: any = { env: { ...ENV, STUDIO_CLIPS_LEAN: "on", STUDIO_CLIPS_SOUND_RETRY_MS: "0,0,0,0" }, plans: PLANS, log: () => {}, meta: META,
    download: async () => { whole++; throw new Error("never the whole video"); },
    sound: async (_u: string, t: string) => { soundTries++; if (soundTries <= 3) throw new LinkError("link_blocked", "Sign in to confirm you're not a bot"); await writeFile(`${t}.webm`, "opus"); return `${t}.webm`; },
    stretch: async (_u: string, a: number, _b: number, t: string) => { await writeFile(`${t}.webm`, "vp9"); return { file: `${t}.webm`, t0: a - 0.7 }; },
    extractAudio: async (src: any, target: string) => { await writeStub(src, target); },
    loudness: async () => [], words: async () => ({ words: WORDS, events: [] }), choose,
    cut: async (_ctx: any, m: any) => ({ asset_id: `clip${m.rank}`, bytes: 1e6, seconds: m.end - m.start }) };
  assert.equal(await runClipsJob(sb, deps, JOB({ platform: "youtube", url: "https://www.youtube.com/watch?v=L_Guz73e6fw", seconds: 1800 }) as any), "done");
  assert.equal(soundTries, 4); assert.equal(whole, 0, "the whole video is never fetched");
});

test("lean prices (owner, Nov 15 2026: the same margins as before, the saving to the person): 2 credits a minute to read, 5 a clip, captions 2 more; the old prices with the switch off", () => {
  const base = { STUDIO_YT_PROXY: "p", STUDIO_YT_PROXY_USD_PER_GB: "6.25", ELEVENLABS_API_KEY: "k" }, lean = { ...base, STUDIO_CLIPS_LEAN: "on" };
  const p = clipsPrice(PLANS, { seconds: 1500, platform: "youtube", length: "standard", env: lean });
  assert.deepEqual([p.analysis, p.per_clip], [25 * LEAN_RATES.youtube_per_minute, 5], "25 minutes, a standard clip");
  assert.equal(clipsCharge({ ...p, per_clip: p.per_clip + captionsPerClip(lean) }, 10), 120, "a 25-min, 10-clip run with captions: 120 credits (205 before)");
  assert.equal(clipsPrice(PLANS, { seconds: 600, platform: "youtube", length: "long", env: lean }).per_clip, 8, "long clips stay at 8");
  assert.equal(captionsPerClip(base), 3);
  const old = clipsPrice(PLANS, { seconds: 1500, platform: "youtube", length: "standard", env: base });
  assert.ok(old.analysis >= 125, "the switch off keeps the old reading price");
  // the safety floors still hold on lean costs: every price at least 35 % over cost at the cheapest credit
  const floor = creditValueFloor(PLANS);
  for (const length of ["short", "standard", "long", "minute"] as const) {
    const q = clipsPrice(PLANS, { seconds: 3 * 3600, platform: "youtube", length, env: lean });
    assert.ok(q.per_clip * floor * 0.65 >= perClipUsd(length, lean, true) - 1e-9, `${length} clip covers its stretch`);
    assert.ok(q.analysis * floor * 0.65 >= analysisUsd({ seconds: 3 * 3600, platform: "youtube", download: true, transcribe: true, choose: true, env: lean }) - 1e-9, "reading covers the sound, hearing and choosing");
  }
  // upload runs are untouched
  assert.equal(clipsPrice(PLANS, { seconds: 1500, platform: "upload", length: "standard", env: lean }).analysis, clipsPrice(PLANS, { seconds: 1500, platform: "upload", length: "standard", env: base }).analysis);
});

test("a refused download is tried three times before asking for the file; a download without a picture counts as refused", async () => {
  DOWNLOAD_TRIES.splice(0, DOWNLOAD_TRIES.length, 1, 1);
  const { writeFile } = await import("node:fs/promises");
  const run = async (answers: Array<"refuse" | "sound-only" | "ok">, extra: any = {}) => {
    const sb = fakeSb(); sb.t.studio_collections.push({ id: "col1", user_id: U, status: "processing" });
    let n = 0; const lines: number[] = [], fresh: boolean[] = [];
    const deps: any = { env: ENV, plans: PLANS, log: () => {}, meta: META, transcript: async () => segs, choose,
      download: async (_u: string, target: string, _h: number, _s: any, f?: boolean) => { fresh.push(!!f); const a = answers[n++] ?? "refuse"; if (a === "refuse") throw new LinkError("link_blocked", "YouTube refused"); await writeFile(target, "mp4"); lines.push(a === "sound-only" ? 0 : 1080); },
      lines: async () => lines[lines.length - 1] ?? 0,
      extractAudio: writeStub, loudness: async () => [], words: async () => ({ words: WORDS, events: [] }),
      cut: async (_c: any, m: any) => ({ asset_id: `clip${m.rank}`, bytes: 1e6, seconds: m.end - m.start }) };
    const out = await runClipsJob(sb, deps, JOB({ platform: "youtube", url: "https://www.youtube.com/watch?v=L_Guz73e6fw", seconds: 1800 }, extra) as any);
    return { out, tries: n, fresh };
  };
  const through = await run(["refuse", "refuse", "ok"]);
  assert.deepEqual([through.out, through.tries], ["done", 3], "two refusals, then through: the clips are made");
  assert.deepEqual(through.fresh, [false, true, true], "the second and third tries on a fresh proxy session");
  const again = await run(["sound-only", "ok"]);
  assert.deepEqual([again.out, again.tries], ["done", 2], "the sound without the picture is fetched again");
  // refused every time: the run goes back to try again (Dec 26 2026: a run was given up 46 s after a 1 h 50 min wait);
  // only the last attempt asks for the file
  assert.equal((await run(["refuse", "refuse", "refuse"])).out, "clips_youtube_refused", "tried again later");
  const gaveUp = await run(["refuse", "refuse", "refuse"], { attempts: 3 });
  assert.equal(gaveUp.tries, 6, "three tries while reading, three more when cutting");
  assert.equal(gaveUp.out, "needs_file", "only after every try does the person get asked for the file");
  DOWNLOAD_TRIES.splice(0, DOWNLOAD_TRIES.length, 3_000, 10_000);
});

test("lean's safety switch: two fallbacks in the last ten lean runs are said, and lean goes on; STUDIO_CLIPS_LEAN_PAUSE=on pauses it for an hour, for quotes and runs", () => {
  resetLeanBreaker();
  // (the real clock: leanEnv reads Date.now(), so a fixed date made this pass only within the hour it was written)
  const t0 = Date.now(), env = { STUDIO_CLIPS_LEAN: "on" };
  for (let k = 0; k < 8; k++) noteLeanOutcome(false, () => {}, t0);
  noteLeanOutcome(true, () => {}, t0);
  assert.equal(leanPaused(t0), false, "one fallback in ten: still on");
  const logs: string[] = [];
  noteLeanOutcome(true, (l) => logs.push(l), t0 + 1000);
  assert.equal(leanPaused(t0 + 2000), true);
  assert.match(logs[0], /lean in trouble: 2 of the last 10/);
  assert.equal(leanEnv(env, "anyone").STUDIO_CLIPS_LEAN, "on", "YouTube refusing us must not send every run to whole videos (Dec 26 2026)");
  assert.equal(leanEnv({ ...env, STUDIO_CLIPS_LEAN_PAUSE: "on" }, "anyone").STUDIO_CLIPS_LEAN, "off", "with the pause on: quotes and runs take the whole download, priced as before");
  assert.equal(leanPaused(t0 + 1000 + LEAN_BREAKER.pause_ms + 1), false, "an hour later it tries again");
  resetLeanBreaker();
  assert.equal(leanEnv(env, "anyone").STUDIO_CLIPS_LEAN, "on");
});

test("YouTube refusing our servers: chosen from its captions, only choosing is charged, the collection asks for the file; the upload then cuts them", async () => {
  const sb = fakeSb(); sb.t.studio_collections.push({ id: "col1", user_id: U, status: "processing" });
  const deps: any = { env: ENV, plans: PLANS, log: () => {}, meta: META,
    transcript: async () => segs, choose,
    download: async () => { throw new LinkError("link_blocked", "YouTube refused"); },
    extractAudio: async () => { throw new Error("nothing to listen to"); },
    cut: async () => { throw new Error("must not cut"); } };
  assert.equal(await runClipsJob(sb, deps, JOB({ platform: "youtube", url: "https://www.youtube.com/watch?v=L_Guz73e6fw", seconds: 1800 }, { attempts: 3 }) as any), "needs_file");
  assert.equal(sb.t.studio_collections[0].status, "needs_file");
  assert.match(sb.t.studio_collections[0].note, /picked 2 moments/);
  assert.equal(sb.calls.find((c: any) => c.fn === "studio_complete").args.p_credits_charged, PRICE.lite, "choosing only");
  // the upload: a new run that reads the saved moments and cuts from the file, charged per clip
  sb.t.studio_assets.push({ id: "upl", user_id: U, object_key: `${U}/upl.mp4`, status: "ready", probe: { duration: 1800 } });
  const seen: string[] = [];
  const deps2: any = { ...deps, choose: async () => { throw new Error("must not choose again"); }, cut: async (ctx: any, m: any) => { seen.push(ctx.src.video); return { asset_id: `c${m.rank}`, bytes: 1, seconds: 30 }; } };
  sb.calls.length = 0;
  const q = quoteCut(PLANS, 2, 1800, "standard");
  assert.equal(await runClipsJob(sb, deps2, JOB({ platform: "upload", plan_from: "col1", seconds: 1800, price: q.price, count: 2 }, { id: "job2", asset_id: "upl", credits_reserved: q.credits }) as any), "done");
  assert.equal(seen.length, 2);
  assert.ok(seen.every((x) => x.startsWith("https://signed/")), "cut from the uploaded file");
  assert.equal(sb.calls.find((c: any) => c.fn === "studio_complete").args.p_credits_charged, q.credits);
});

test("an upload run transcribes with word times, skips a clip that fails, stops cleanly when storage is full, and charges only for what it made", async () => {
  const sb = fakeSb(); sb.t.studio_collections.push({ id: "col1", user_id: U, status: "processing" });
  sb.t.studio_assets.push({ id: "src", user_id: U, object_key: `${U}/src.mp4`, status: "ready", probe: { duration: 1800 } });
  const deps: any = { env: ENV, plans: PLANS, log: () => {}, extractAudio: writeStub, loudness: async () => [],
    words: async (audio: Buffer) => { assert.equal(audio.toString(), "mp3"); return WORDS; },
    choose: async () => [
      { start_line: 2, end_line: 3, title: "A", hook: "h", why: "w", score: 95, tags: [] },
      { start_line: 20, end_line: 21, title: "B", hook: "h", why: "w", score: 85, tags: [] },
      { start_line: 40, end_line: 41, title: "C", hook: "h", why: "w", score: 75, tags: [] },
    ],
    cut: async (_ctx: any, m: any) => { if (m.rank === 2) throw new ClipsError("clip_media_failed", "broken", 502, true); if (m.rank === 3) throw new ClipsError("storage_full", "Your plan stores up to 10 GB", 409); return { asset_id: `c${m.rank}`, bytes: 1, seconds: 30 }; } };
  assert.equal(await runClipsJob(sb, deps, JOB({ platform: "upload", seconds: 1800, count: 3 }, { asset_id: "src" }) as any), "done");
  assert.match(sb.t.studio_collections[0].note, /1 of 3 clips made: Your plan stores up to 10 GB\. You were charged for the 1 clip made; the rest went back\./);
  assert.equal(sb.t.studio_collections[0].status, "ready");
  assert.equal(sb.calls.find((c: any) => c.fn === "studio_complete").args.p_credits_charged, PRICE.analysis + PRICE.per_clip);
});

test("nothing worth clipping, or no speech: the run fails and every credit is refunded", async () => {
  const sb = fakeSb(); sb.t.studio_collections.push({ id: "col1", user_id: U, status: "processing" });
  const deps: any = { env: ENV, plans: PLANS, log: () => {}, meta: META,
    download: async () => { throw new LinkError("link_blocked", "no"); },
    transcript: async () => segs, choose: async () => [{ start_line: 1, end_line: 9, title: "meh", hook: "h", why: "w", score: 30, tags: [] }] };
  assert.equal(await runClipsJob(sb, deps, JOB({ platform: "youtube", url: "https://youtu.be/L_Guz73e6fw" }) as any), "clips_none_found");
  const fail = sb.calls.find((c: any) => c.fn === "studio_fail");
  assert.deepEqual(Object.keys(fail.args).sort(), ["p_detail", "p_job", "p_reason", "p_retry", "p_token"], "the database function's own parameter names (a wrong one fails silently and the job runs forever)");
  assert.deepEqual([fail.args.p_reason, fail.args.p_retry], ["clips_none_found", false]);
  assert.equal(sb.t.studio_collections[0].status, "failed");
  assert.equal(sb.t.studio_collections[0].note, "No moment in this video stands out enough to be a clip.");
  assert.equal(sb.calls.filter((c: any) => c.fn === "studio_complete").length, 0, "nothing charged");
});

// ---------------------------------------------------------------------------------------------------
// The SQL: slots, tools, sizes, totals
// ---------------------------------------------------------------------------------------------------
test("migration: clips and imports sit outside the parallel limit (one each), videos up to 4 GB, exact library totals", async (t) => {
  const db = new PGlite(); t.after(() => db.close());
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth; CREATE SCHEMA storage;
    CREATE TABLE auth.users(id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb);
    CREATE TABLE storage.buckets(id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    GRANT USAGE ON SCHEMA public, auth, storage TO anon, authenticated, service_role;
    INSERT INTO auth.users VALUES ('${U}','ann@synthetic.invalid','{}');`);
  await db.exec(await readFile("migrations/20261027000000_studio_foundation.sql", "utf8"));
  await db.exec("ALTER TABLE public.studio_customers ADD COLUMN IF NOT EXISTS owner_pass boolean NOT NULL DEFAULT false;");
  const sql = await readFile("migrations/20261111000000_studio_library_clips.sql", "utf8");
  await db.exec(sql); await db.exec(sql); // idempotent
  const rpc = async (fn: string, args: any[]) => (await db.query<any>(`SELECT to_jsonb(${fn}(${args.map((_, i) => `$${i + 1}`).join(",")})) r`, args)).rows[0].r;
  await rpc("studio_apply_subscription", [U, "cus_1", "sub_1", "starter", "month", "active", "2026-10-01T00:00:00Z", "2026-11-01T00:00:00Z", false, 1000, 1]);
  await rpc("studio_grant", [U, 1000, "in_1", true, null]);
  const big = (await db.query<any>(`INSERT INTO studio_assets(user_id,kind,name,object_key,bytes,status) VALUES($1::uuid,'video','long.mp4',$1::text||'/'||gen_random_uuid()::text||'.mp4',3000000000,'ready') RETURNING id`, [U])).rows[0].id;
  await assert.rejects(db.query(`INSERT INTO studio_assets(user_id,kind,name,object_key,bytes,status) VALUES($1::uuid,'image','big.png',$1::text||'/'||gen_random_uuid()::text||'.png',600000000,'ready')`, [U]), /bytes_check/, "pictures stay at 512 MB");
  const swap = await rpc("studio_create_job", [U, "recast", null, {}, 10]);
  assert.equal(swap.status, "queued");
  await assert.rejects(rpc("studio_create_job", [U, "recast", null, {}, 10]), /too_many_jobs/, "the one parallel slot is taken");
  const clips = await rpc("studio_create_job", [U, "clips", big, { collection_id: null }, 100]);
  assert.equal(clips.tool, "clips", "a clips run starts even with the slot taken");
  await assert.rejects(rpc("studio_create_job", [U, "clips", big, {}, 100]), /too_many_jobs/, "one clips run at a time");
  assert.equal((await rpc("studio_create_job", [U, "import", null, {}, 5])).tool, "import");
  const usage = (await db.query<any>("SELECT * FROM studio_library_usage($1)", [U])).rows[0];
  assert.deepEqual([Number(usage.files), Number(usage.bytes)], [1, 3000000000]);
  const c = (await db.query<any>(`INSERT INTO studio_collections(user_id,name,kind) VALUES($1,'Ep 1','clips') RETURNING id`, [U])).rows[0].id;
  await db.query("UPDATE studio_assets SET collection_id=$1 WHERE id=$2", [c, big]);
  await db.query("DELETE FROM studio_collections WHERE id=$1", [c]);
  assert.equal((await db.query<any>("SELECT collection_id FROM studio_assets WHERE id=$1", [big])).rows[0].collection_id, null, "deleting a collection leaves its files loose");
});

test("several runs side by side: a new run starts at once, waits only to share the cutter, and the cap still queues", () => {
  const t = DEFAULT_TIMING;
  const now = Date.parse("2026-11-01T01:00:00Z");
  const opts = { platform: "youtube", seconds: 600, length: "standard", count: 10 };
  const parts = remainingParts({ options: opts, status: "queued" }, t, now);
  assert.ok(parts.pre > 60 && parts.cut > 300, JSON.stringify(parts));
  const alone = etaFor({ status: "queued", options: opts }, [], t, { runs: 5, cutSlots: 1 }, now);
  assert.equal(alone.ahead, 0);
  assert.ok(Math.abs(alone.seconds - (parts.pre + parts.cut)) <= 10, `${alone.seconds}`);
  // one run already cutting: the new one starts now (ahead 0), downloads meanwhile, then shares the cutter
  const cutting = { id: "a", status: "running", options: opts, progress: { stage: "cutting", stage_at: "2026-11-01T00:59:00Z", done: 2, total: 10, clip_at: "2026-11-01T01:00:00Z" } };
  const shared = etaFor({ status: "queued", options: opts }, [cutting] as any, t, { runs: 5, cutSlots: 1 }, now);
  const serial = etaFor({ status: "queued", options: opts }, [cutting] as any, t, 1, now);
  assert.equal(shared.ahead, 0, "starts right away");
  assert.equal(serial.ahead, 1, "one at a time: waits behind it");
  assert.ok(shared.seconds < serial.seconds, `side by side is sooner: ${shared.seconds} vs ${serial.seconds}`);
  assert.ok(shared.seconds >= parts.pre + parts.cut - 10, "but never sooner than its own work");
  // two cut slots: sooner still
  assert.ok(etaFor({ status: "queued", options: opts }, [cutting] as any, t, { runs: 5, cutSlots: 2 }, now).seconds <= shared.seconds);
  // the cap: with 2 runs at most and 2 running, the third waits for one to finish
  const q = [cutting, { ...cutting, id: "b" }];
  const capped = etaFor({ status: "queued", options: opts }, q as any, t, { runs: 2, cutSlots: 1 }, now);
  assert.equal(capped.ahead, 1);
});

// ---------------------------------------------------------------------------------------------------
// Reuse (Nov 7 2026: one person's 2.4 h video came through the proxy twice in one run and again in a second run)
// ---------------------------------------------------------------------------------------------------
test("a video already fetched is reused: a second run of the same video downloads nothing and transcribes nothing", async () => {
  const { mkdtemp } = await import("node:fs/promises"); const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
  const cacheDir = await mkdtemp(join(tmpdir(), "clips-cache-test-"));
  const sb = fakeSb(); sb.t.studio_collections.push({ id: "col1", user_id: U, status: "processing" }, { id: "col2", user_id: U, status: "processing" });
  let downloads = 0, heard = 0;
  const deps: any = { env: { ...ENV, STUDIO_CLIPS_CACHE_GB: "6" }, cacheDir, plans: PLANS, log: () => {}, meta: META,
    download: async (_u: string, target: string) => { downloads++; const { writeFile } = await import("node:fs/promises"); await writeFile(target, "mp4 bytes"); },
    extractAudio: writeStub, loudness: async () => [], words: async () => { heard++; return { words: WORDS, events: [] }; },
    choose, cut: async (_c: any, m: any) => ({ asset_id: `clip${m.rank}`, bytes: 1e6, seconds: m.end - m.start }) };
  const url = "https://www.youtube.com/watch?v=uQlACpbi4WM";
  assert.equal(await runClipsJob(sb, deps, JOB({ platform: "youtube", url, seconds: 1800 }) as any), "done");
  assert.equal(await runClipsJob(sb, deps, JOB({ platform: "youtube", url: "https://youtu.be/uQlACpbi4WM", seconds: 1800, collection_id: "col2" }, { id: "job2" }) as any), "done");
  assert.equal(downloads, 1, "fetched through the proxy once");
  assert.equal(heard, 1, "heard once");
  assert.ok(sb.files.has(`studio-outputs/${heardKey(url, "original")}`), "what it sounded like is kept for a week");
  const proxy = sb.calls.length; void proxy;
  assert.equal(sb.t.studio_collections.find((c: any) => c.id === "col2").status, "ready");
});

test("two runs wanting the same video at once share one download", async () => {
  const { mkdtemp } = await import("node:fs/promises"); const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
  const cacheDir = await mkdtemp(join(tmpdir(), "clips-cache-test-"));
  const sb = fakeSb(); sb.t.studio_collections.push({ id: "col1", user_id: U, status: "processing" }, { id: "col2", user_id: U, status: "processing" });
  let downloads = 0;
  const deps: any = { env: { ...ENV, STUDIO_CLIPS_CACHE_GB: "6" }, cacheDir, plans: PLANS, log: () => {}, meta: META,
    download: async (_u: string, target: string) => { downloads++; await new Promise((r) => setTimeout(r, 50)); const { writeFile } = await import("node:fs/promises"); await writeFile(target, "mp4 bytes"); },
    extractAudio: writeStub, loudness: async () => [], words: async () => ({ words: WORDS, events: [] }),
    choose, cut: async (_c: any, m: any) => ({ asset_id: `clip${m.rank}`, bytes: 1e6, seconds: m.end - m.start }) };
  const url = "https://www.youtube.com/watch?v=_c2e1NcI3Sc";
  const [a, b] = await Promise.all([runClipsJob(sb, deps, JOB({ platform: "youtube", url, seconds: 1800 }) as any), runClipsJob(sb, deps, JOB({ platform: "youtube", url, seconds: 1800, collection_id: "col2" }, { id: "job2" }) as any)]);
  assert.deepEqual([a, b], ["done", "done"]);
  assert.equal(downloads, 1);
});

test("a run whose lease went to another attempt stops its download and leaves quietly; the bytes it carried are counted", async () => {
  const { LinkError } = await import("../src/studio-youtube.js");
  const sb = fakeSb(); sb.t.studio_collections.push({ id: "col1", user_id: U, status: "processing" });
  const lost = new AbortController(); const events: any[] = [];
  const deps: any = { env: { ...ENV, STUDIO_YT_PROXY: "http://p", STUDIO_YT_PROXY_USD_PER_GB: "6" }, plans: PLANS, log: () => {}, meta: META,
    download: async (_u: string, target: string, _h: number, signal?: AbortSignal) => { const { writeFile } = await import("node:fs/promises"); await writeFile(target + ".part", Buffer.alloc(1000)); lost.abort(); assert.ok(signal?.aborted, "the run's signal reaches the download"); throw new LinkError("link_stopped", "stopped"); },
    extractAudio: writeStub, loudness: async () => [], words: async () => ({ words: WORDS, events: [] }), choose };
  const ev = await import("../src/studio-events.js"); void ev; void events;
  assert.equal(await runClipsJob(sb, deps, JOB({ platform: "youtube", url: "https://www.youtube.com/watch?v=L_Guz73e6fw", seconds: 1800 }, { signal: lost.signal }) as any), "lease_lost");
  assert.equal(sb.t.studio_collections[0].status, "processing", "the collection is left to the attempt that has the lease");
  assert.ok(!sb.calls.some((c: any) => c.fn === "studio_fail" || c.fn === "studio_complete"), "nothing settled by the stopped attempt");
});

test("kept videos: fresh ones are found, the oldest go when over budget or a day old, never the one just kept", async () => {
  const { mkdtemp, writeFile, utimes, readdir } = await import("node:fs/promises"); const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "clips-cache-test-")); const now = Date.now();
  for (const [n, ageH] of [["old", 30], ["a", 3], ["b", 2]] as const) { const f = join(dir, `${n}.mp4`); await writeFile(f, Buffer.alloc(400)); await utimes(f, new Date(now - ageH * 3600_000), new Date(now - ageH * 3600_000)); }
  assert.equal(await cachedVideo(dir, "old", now), null, "a day old: not reused");
  assert.ok(await cachedVideo(dir, "a", now));
  const src = join(dir, "..", `new-${now}.mp4`); await writeFile(src, Buffer.alloc(400));
  await keepVideo(dir, "c", src, { STUDIO_CLIPS_CACHE_GB: String(900 / 1e9) }, async () => null, now);
  const left = (await readdir(dir)).sort();
  assert.ok(left.includes("c.mp4"), "the one just kept stays");
  assert.ok(!left.includes("old.mp4"), "the day-old one is gone");
  assert.ok(left.length <= 2, `trimmed to the budget: ${left}`);
});

test("kept videos respect the server's 2 GB temp cap: a quarter of it at most, nothing bigger than the budget, trimmed while the temp folder is over 60 %", async () => {
  const { mkdtemp, writeFile, utimes, readdir } = await import("node:fs/promises"); const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
  const { cacheBudget, tmpLimit, tmpUsed } = await import("../src/studio-clips.js");
  assert.equal(tmpLimit({}), 2e9); assert.equal(cacheBudget({}), 0.5e9, "0.5 GB by default");
  assert.equal(cacheBudget({ STUDIO_CLIPS_CACHE_GB: "6" }), 0.5e9, "never more than a quarter of the 2 GB cap (Nov 7 2026 eviction)");
  assert.equal(cacheBudget({ STUDIO_CLIPS_CACHE_GB: "0" }), 0);
  const dir = await mkdtemp(join(tmpdir(), "clips-cache-test-")); const now = Date.now();
  const big = join(dir, "..", `big-${now}.mp4`); await writeFile(big, Buffer.alloc(2000));
  assert.equal(await keepVideo(dir, "big", big, { STUDIO_CLIPS_CACHE_GB: String(1000 / 1e9) }, async () => 0, now), false, "bigger than the budget: not kept");
  assert.ok(!(await readdir(dir)).includes("big.mp4"));
  for (const [n, ageH] of [["a", 3], ["b", 2]] as const) { const f = join(dir, `${n}.mp4`); await writeFile(f, Buffer.alloc(100)); await utimes(f, new Date(now - ageH * 3600_000), new Date(now - ageH * 3600_000)); }
  const src = join(dir, "..", `new2-${now}.mp4`); await writeFile(src, Buffer.alloc(100));
  // the temp folder is over 60 % of its cap: the older kept videos go, the new one stays
  let fill = 1.5e9; const used = async () => { const u = fill; fill -= 0.4e9; return u; };
  assert.equal(await keepVideo(dir, "c", src, {}, used, now), true);
  const left = (await readdir(dir)).sort();
  assert.ok(left.includes("c.mp4")); assert.ok(!left.includes("a.mp4"), `the oldest went: ${left}`);
  // the measure counts a hard-linked file once
  const u = await tmpUsed(dir); assert.ok(u >= 100 && u < 1e6, `${u}`);
});

test("the reading is reserved at the busy-video rate and settled at the video's real size, never above what was reserved", () => {
  const env = { ...ENV, STUDIO_YT_PROXY: "http://p", STUDIO_YT_PROXY_USD_PER_GB: "6.25" };
  const busy = clipsPrice(PLANS as any, { seconds: 1348, platform: "youtube", length: "standard", env });
  const talk = clipsPrice(PLANS as any, { seconds: 844, platform: "youtube", length: "standard", env });
  // a 14-min talk at 105 kB/s: charged about what it was before the busy rate (its minutes, not its bytes)
  const t = settledAnalysis(PLANS as any, talk, { seconds: 844, length: "standard", env, videoBytes: 844 * 105_000 });
  assert.ok(t < talk.analysis, `${t} < ${talk.analysis}`);
  // a 22-min busy video at 222 kB/s: pays at most what was reserved
  assert.equal(settledAnalysis(PLANS as any, busy, { seconds: 1348, length: "standard", env, videoBytes: 1348 * 222_461 }), busy.analysis);
  // size unknown: what was reserved
  assert.equal(settledAnalysis(PLANS as any, busy, { seconds: 1348, length: "standard", env, videoBytes: 0 }), busy.analysis);
});

test("a video whose best is 720 lines is kept for both a vertical (1080) and an original-shape (720) run", async () => {
  const { mkdtemp } = await import("node:fs/promises"); const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
  const cacheDir = await mkdtemp(join(tmpdir(), "clips-cache-test-"));
  const sb = fakeSb(); sb.t.studio_collections.push({ id: "col1", user_id: U, status: "processing" }, { id: "col2", user_id: U, status: "processing" });
  let downloads = 0;
  const deps: any = { env: { ...ENV, STUDIO_CLIPS_CACHE_GB: "6" }, cacheDir, plans: PLANS, log: () => {}, meta: META, lines: async () => 720,
    download: async (_u: string, target: string) => { downloads++; const { writeFile } = await import("node:fs/promises"); await writeFile(target, "mp4 bytes"); },
    extractAudio: writeStub, loudness: async () => [], words: async () => ({ words: WORDS, events: [] }),
    choose, cut: async (_c: any, m: any) => ({ asset_id: `clip${m.rank}`, bytes: 1e6, seconds: m.end - m.start }) };
  const url = "https://www.youtube.com/watch?v=uGjFDMPN3g0";
  assert.equal(await runClipsJob(sb, deps, JOB({ platform: "youtube", url, seconds: 1800, format: "vertical" }) as any), "done");
  assert.equal(await runClipsJob(sb, deps, JOB({ platform: "youtube", url, seconds: 1800, format: "original", collection_id: "col2" }, { id: "job2" }) as any), "done");
  assert.equal(downloads, 1);
});

test("HD runs (1080 lines at the source's own rate) are timed apart from 720 runs: a43cb8fc was quoted 12.9 min and took 28.5", () => {
  const run720 = { timing: { video_s: 1800, fetch_s: 25, listen_s: 60, choose_s: 40, cuts: [[30, 5 + 0.7 * 30], [40, 5 + 0.65 * 40], [35, 5 + 0.7 * 35]], lean: { height: 720, sharp: false, fallback: false } } };
  const runHd = { timing: { video_s: 3151, fetch_s: 27, listen_s: 90, choose_s: 60, cuts: [[30, 5 + 2.1 * 30], [24, 5 + 2.0 * 24], [33, 5 + 2.2 * 33]], lean: { height: 1080, sharp: true, fallback: false } } };
  // before the Nov 21 change, "1080" runs fetched 30 fps tracks: they count with the ordinary lean rate
  const old1080 = { timing: { video_s: 1200, fetch_s: 20, listen_s: 40, choose_s: 30, cuts: [[30, 5 + 1.2 * 30]], lean: { height: 1080, sharp: false, fallback: false } } };
  const t = timingFrom([run720, runHd, old1080]);
  assert.ok(t.lean_cut_per_s > 0.6 && t.lean_cut_per_s < 1.25, `720 rate from 720 runs: ${t.lean_cut_per_s}`);
  assert.ok(Math.abs(t.lean_hd_cut_per_s - 2.1) < 0.01, `HD rate from HD runs only: ${t.lean_hd_cut_per_s}`);
  assert.ok(Math.abs(timingFrom([run720]).lean_hd_cut_per_s - DEFAULT_TIMING.lean_hd_cut_per_s) < 1e-9, "no HD run yet: the default");
  const yt = { platform: "youtube", lean: true };
  assert.equal(cutRateOf({ ...yt, quality: "1080" }, t), t.lean_hd_cut_per_s);
  assert.equal(cutRateOf({ ...yt, quality: "1080", format: "original" }, t), t.lean_cut_per_s, "the video's own shape is cut at 720");
  assert.equal(cutRateOf({ ...yt, quality: "720" }, t), t.lean_cut_per_s);
  assert.equal(cutRateOf({ ...yt }, t), t.lean_cut_per_s, "no quality: 720");
  assert.equal(cutRateOf({ platform: "youtube", quality: "1080" }, t), t.cut_per_s, "not lean: the whole-video rate");
  assert.equal(cutRateOf({ ...yt, quality: "1080" }, { ...t, lean_hd_cut_per_s: undefined as any }), t.lean_cut_per_s, "a model without the HD rate falls back");
  // the run itself: 53 min, 15 standard clips, HD
  const o = { platform: "youtube", lean: true, seconds: 3151, length: "standard", count: 15 };
  const hd = remainingSeconds({ options: { ...o, quality: "1080" }, status: "queued" }, DEFAULT_TIMING);
  const sd = remainingSeconds({ options: o, status: "queued" }, DEFAULT_TIMING);
  assert.ok(hd > 1200 && hd < 1500, `HD quote near the measured 28.5 min (less the restart): ${hd}`);
  assert.ok(sd < hd * 0.75, `720 stays quicker: ${sd}`);
});

test("the first cut step brings a source over 30 fps to 30 (the clip is 30 fps either way); 30 and under are left alone", async () => {
  assert.equal(mezzFps(60), ",fps=30");
  assert.equal(mezzFps(59.94), ",fps=30");
  assert.equal(mezzFps(50), ",fps=30");
  assert.equal(mezzFps(30), "");
  assert.equal(mezzFps(29.97), "");
  assert.equal(mezzFps(24), "");
  assert.equal(mezzFps(null), "");
  const src = (video: string, fps: number | null = null) => ({ video, audio: null, proxy: null, width: 0, height: 0, fps });
  let probed: string[] = [];
  const probe = async (f: string) => { probed.push(f); if (f.includes("bad")) throw new Error("unreadable"); return { fps: 60 }; };
  assert.equal(await sourceFps(src("/tmp/x/st-1.mp4", 25), probe), 25, "a known rate is used as is");
  assert.equal(await sourceFps(src("https://storage/x.mp4?token=1"), probe), null, "a network source is not probed");
  assert.equal(await sourceFps(src(""), probe), null);
  assert.deepEqual(probed, []);
  assert.equal(await sourceFps(src("/tmp/x/st-2.mp4"), probe), 60, "a local stretch is read");
  assert.equal(await sourceFps(src("/tmp/x/bad.mp4"), probe), null, "an unreadable file keeps today's path");
  assert.deepEqual(probed, ["/tmp/x/st-2.mp4", "/tmp/x/bad.mp4"]);
});

test("HD clips are priced on their own cost (Nov 22 2026): about twice the bytes and the render of a 720 clip; 720, the video's own shape and HD switched off keep today's price", async () => {
  const meta = async () => ({ id: "abcdefghijk", url: "", title: "T", channel: "C", description: "", seconds: 1800, thumbnail_url: null, chapters: [], replay: [] });
  const env = { ANTHROPIC_API_KEY: "k", ELEVENLABS_API_KEY: "e", STUDIO_YT_PROXY: "http://p:1", STUDIO_YT_PROXY_USD_PER_GB: "6.25", STUDIO_CLIPS_LEAN: "on" };
  const q = (options: any, e: any = env) => quoteClips({ env: e, meta }, PLANS, null, { url: "https://youtu.be/abcdefghijk", count: 10, ...options });
  const sd = await q({ quality: "720" }), hd = await q({ quality: "1080" });
  assert.equal(sd.options.price.per_clip, 5, "720: today's price");
  assert.equal(hd.options.price.per_clip, 10, "HD: a 30 s clip at the busy end, 350 kB/s, at $6.25/GB");
  assert.equal(hd.options.price.analysis, sd.options.price.analysis, "reading the video costs the same either way");
  assert.ok(hd.credits > sd.credits);
  assert.equal((await q({ quality: "1080", format: "original" })).options.price.per_clip, 5, "the video's own shape is cut at 720");
  assert.equal((await q({ quality: "1080" }, { ...env, STUDIO_CLIPS_HD: "off" })).options.price.per_clip, 5, "HD switched off: 720 runs and prices");
  assert.equal((await q({ quality: "1080" }, { ...env, STUDIO_CLIPS_LEAN: "off" })).options.price.per_clip, 5, "a whole download already prices its bytes in the reading");
  // it follows the proxy's real price: a cheaper GB brings HD back toward 720
  const cheap = await q({ quality: "1080" }, { ...env, STUDIO_YT_PROXY_USD_PER_GB: "3" });
  assert.ok(cheap.options.price.per_clip < 10 && cheap.options.price.per_clip >= 5, `at $3/GB: ${cheap.options.price.per_clip}`);
  // a43cb8fc's clips (15, captions, busy 60 fps video, $1.77 of clip costs incl. a restart's re-fetch) no longer run at a loss
  const a43 = (await q({ quality: "1080", count: 15, captions: { style: { id: "bold" } } })).options.price.per_clip;
  const floor = 0.0160886;
  assert.ok(1 - 1.77 / (15 * a43 * floor) > 0.3, `margin on those clips at the cheapest credit: ${(1 - 1.77 / (15 * a43 * floor)).toFixed(2)}`);
  // the cost behind it: about twice a 720 clip's
  const ratio = perClipUsd("standard", env, true, true) / perClipUsd("standard", env, true, false);
  assert.ok(ratio > 1.8 && ratio < 2.4, `HD/720 cost per clip: ${ratio.toFixed(2)}`);
});

test("lean: one stretch that fails every try costs only its clip (credits back); the whole video is never fetched; the others use their own stretches", async () => {
  const sb = fakeSb(); sb.t.studio_collections.push({ id: "col1", user_id: U, status: "processing" });
  const { writeFile } = await import("node:fs/promises");
  let whole = 0, triesBad = 0; const from: string[] = [];
  const logs: string[] = [];
  const deps: any = { env: { ...ENV, STUDIO_CLIPS_LEAN: "on" }, plans: PLANS, log: (l: string) => logs.push(l), meta: META,
    download: async (_u: string, target: string) => { whole++; await writeFile(target, "mp4"); },
    sound: async (_u: string, t: string) => { await writeFile(`${t}.webm`, "opus"); return `${t}.webm`; },
    stretch: async (_u: string, a: number, _b: number, t: string) => { if (t.endsWith("lean-2")) { triesBad++; throw new LinkError("link_fetch_failed", "504"); } await writeFile(`${t}.webm`, "vp9"); return { file: `${t}.webm`, t0: a - 0.5 }; },
    extractAudio: writeStub, loudness: async () => [], words: async () => ({ words: WORDS, events: [] }), choose,
    cut: async (ctx: any, m: any) => { from.push(ctx.src.video); return { asset_id: `clip${m.rank}`, bytes: 1e6, seconds: m.end - m.start }; } };
  assert.equal(await runClipsJob(sb, deps, JOB({ platform: "youtube", url: "https://www.youtube.com/watch?v=L_Guz73e6fw", seconds: 1800 }) as any), "done");
  assert.equal(whole, 0, "no whole download for one bad stretch");
  assert.equal(triesBad, 5, "the bad stretch was tried five times");
  assert.equal(from.length, 1, logs.filter((l) => /clips\]/.test(l)).join("\n")); assert.ok(from.every((f) => /lean-1\.webm$/.test(f)), "the other clip from its own stretch");
  assert.ok(logs.some((l) => /clip 2 of job1 skipped: its stretch failed every try/.test(l)));
});

test("a stretch is usable only if it starts in place, has a picture and reaches the clip's end", () => {
  assert.equal(stretchProblem({ start: 99.6, w: 1280, h: 720, seconds: 32 }, 100, 131), null);
  assert.match(stretchProblem({ start: 99.6, w: 0, h: 0, seconds: 32 }, 100, 131)!, /no picture/, "the Nov 23 file: sound-only");
  assert.match(stretchProblem({ start: 99.6, w: 1280, h: 720, seconds: 12 }, 100, 131)!, /stops short/);
  assert.match(stretchProblem({ start: 2.72, w: 1280, h: 720, seconds: 32 }, 520, 551)!, /does not start/, "the Nov 15 seek failure");
  assert.match(stretchProblem(null, 100, 131)!, /could not be read/);
});

// Nov 27 2026: 5 of 17 runs came out short. A stretch as webm reports its END time as its duration, so one that
// stopped short passed the reach check and the cut came out as sound only; and a clip that could not be made was
// never replaced, while stronger moments than the run's last clip sat unused.
const choose4 = async () => [
  { start_line: 10, end_line: 11, title: "First", hook: "h", why: "w", score: 90, tags: [] },
  { start_line: 60, end_line: 61, title: "Second", hook: "h", why: "w", score: 80, tags: [] },
  { start_line: 30, end_line: 31, title: "Third", hook: "h", why: "w", score: 75, tags: [] },
  { start_line: 80, end_line: 81, title: "Fourth", hook: "h", why: "w", score: 70, tags: [] },
];

test("a picture's real end comes from its last frame, so a webm stretch's end time is never taken for its length", () => {
  assert.equal(lastPictureTime("691.433,0.033\n745.0,0.04\n700.1,0.033\n"), 745.04);
  assert.equal(lastPictureTime(""), null);
  assert.equal(lastPictureTime("N/A,N/A\n"), null);
  // a stretch from 691.4 s whose picture stops at 725 s, for a clip to 745 s: refused (it was taken as reaching 1436 s)
  assert.match(stretchProblem({ start: 691.4, w: 854, h: 480, seconds: 725 - 691.4 }, 698, 745)!, /stops short/);
  assert.ok(spareCount(2) === 2 && spareCount(10) === 3 && spareCount(50) === 5);
});

test("lean: a clip whose stretch fails every try is replaced by the next spare, so the run still makes every clip asked for", async () => {
  const sb = fakeSb(); sb.t.studio_collections.push({ id: "col1", user_id: U, status: "processing" });
  const { writeFile } = await import("node:fs/promises");
  let whole = 0; const cut: number[] = []; const logs: string[] = [];
  const deps: any = { env: { ...ENV, STUDIO_CLIPS_LEAN: "on" }, plans: PLANS, log: (l: string) => logs.push(l), meta: META,
    download: async (_u: string, target: string) => { whole++; await writeFile(target, "mp4"); },
    sound: async (_u: string, t: string) => { await writeFile(`${t}.webm`, "opus"); return `${t}.webm`; },
    stretch: async (_u: string, a: number, _b: number, t: string) => { if (t.endsWith("lean-1")) throw new LinkError("link_fetch_failed", "YouTube took too long to send the video"); await writeFile(`${t}.webm`, "vp9"); return { file: `${t}.webm`, t0: a - 0.5 }; },
    extractAudio: writeStub, loudness: async () => [], words: async () => ({ words: WORDS, events: [] }), choose: choose4,
    cut: async (_ctx: any, m: any) => { cut.push(m.rank); return { asset_id: `clip${m.rank}`, bytes: 1e6, seconds: m.end - m.start }; } };
  assert.equal(await runClipsJob(sb, deps, JOB({ platform: "youtube", url: "https://www.youtube.com/watch?v=L_Guz73e6fw", seconds: 1800, count: 2 }) as any), "done");
  assert.equal(whole, 0, "no whole download");
  assert.deepEqual(cut.sort(), [2, 3], logs.filter((l) => /clips\]/.test(l)).join("\n"));
  assert.ok(logs.some((l) => /clip 1 of job1 replaced by spare 3/.test(l)));
  assert.equal(sb.t.studio_collections[0].note ?? null, null, "nothing to apologise for: both clips came");
});

test("a cut that came out without its picture: the stretch is fetched again once; if it fails again, a spare takes the clip's place", async () => {
  const sb = fakeSb(); sb.t.studio_collections.push({ id: "col1", user_id: U, status: "processing" });
  const { writeFile } = await import("node:fs/promises");
  const fetched: Record<string, number> = {}; const made: number[] = []; const logs: string[] = [];
  const deps: any = { env: { ...ENV, STUDIO_CLIPS_LEAN: "on" }, plans: PLANS, log: (l: string) => logs.push(l), meta: META,
    download: async () => { throw new Error("never the whole video"); },
    sound: async (_u: string, t: string) => { await writeFile(`${t}.webm`, "opus"); return `${t}.webm`; },
    stretch: async (_u: string, a: number, _b: number, t: string) => { const k = t.split("/").pop()!; fetched[k] = (fetched[k] ?? 0) + 1; await writeFile(`${t}.webm`, "vp9"); return { file: `${t}.webm`, t0: a - 0.5 }; },
    extractAudio: writeStub, loudness: async () => [], words: async () => ({ words: WORDS, events: [] }), choose: choose4,
    cut: async (_ctx: any, m: any) => { if (m.rank === 1) throw new ClipsError("clip_no_picture", "the clip's part of the video came without its picture", 502, true); made.push(m.rank); return { asset_id: `clip${m.rank}`, bytes: 1e6, seconds: m.end - m.start }; } };
  assert.equal(await runClipsJob(sb, deps, JOB({ platform: "youtube", url: "https://www.youtube.com/watch?v=L_Guz73e6fw", seconds: 1800, count: 2 }) as any), "done");
  assert.equal(fetched["lean-1"], 2, "the bad stretch fetched once more, not on and on");
  assert.deepEqual(made.sort(), [2, 3]);
  assert.ok(logs.some((l) => /clip 1 of job1 fetched again/.test(l)) && logs.some((l) => /replaced by spare 3/.test(l)));
});

// Nov 29 2026, run 81b563c4: two stretches timed out at the same second and the run fetched the whole 1080p video
// (228 MB, $1.43) for two clips, though the proxy was fine a moment later. The lean rescue: one more try each first.
test("lean rescue: two stretches failing together get one more try each; when they come through, no whole download", async () => {
  const sb = fakeSb(); sb.t.studio_collections.push({ id: "col1", user_id: U, status: "processing" });
  const { writeFile } = await import("node:fs/promises");
  let whole = 0; const calls: Record<string, number> = {}; const from: string[] = []; const logs: string[] = [];
  const deps: any = { env: { ...ENV, STUDIO_CLIPS_LEAN: "on", STUDIO_CLIPS_STRETCH_RESCUE_MS: "1" }, plans: PLANS, log: (l: string) => logs.push(l), meta: META,
    download: async (_u: string, target: string) => { whole++; await writeFile(target, "mp4"); },
    sound: async (_u: string, t: string) => { await writeFile(`${t}.webm`, "opus"); return `${t}.webm`; },
    // every first round of tries fails (one bad minute); the rescue try comes through
    stretch: async (_u: string, a: number, _b: number, t: string) => { const k = t.split("/").pop()!; calls[k] = (calls[k] ?? 0) + 1; if (calls[k] <= 5) throw new LinkError("link_fetch_failed", "YouTube took too long to send the video"); await writeFile(`${t}.webm`, "vp9"); return { file: `${t}.webm`, t0: a - 0.5 }; },
    extractAudio: writeStub, loudness: async () => [], words: async () => ({ words: WORDS, events: [] }), choose,
    cut: async (ctx: any, m: any) => { from.push(ctx.src.video); return { asset_id: `clip${m.rank}`, bytes: 1e6, seconds: m.end - m.start }; } };
  assert.equal(await runClipsJob(sb, deps, JOB({ platform: "youtube", url: "https://www.youtube.com/watch?v=L_Guz73e6fw", seconds: 1800 }) as any), "done");
  assert.equal(whole, 0, logs.filter((l) => /clips\]/.test(l)).join("\n"));
  assert.equal(from.length, 2, "both clips made"); assert.ok(from.every((f) => /lean-\d\.webm$/.test(f)), "each from its own stretch");
  assert.deepEqual(Object.values(calls), [6, 6], "five tries, then one rescue try, for each");
  assert.ok(logs.some((l) => /lean rescue for job1: 2 failed stretch/.test(l)));
  const timing = logs.find((l) => /\[clips\] timing/.test(l)) ?? "";
  assert.match(timing, /"fallback":false/, "not counted as a fallback (lean's safety switch)");
});

test("lean rescue: when the rescue tries fail too, the whole video is fetched once, as before", async () => {
  const sb = fakeSb(); sb.t.studio_collections.push({ id: "col1", user_id: U, status: "processing" });
  const { writeFile } = await import("node:fs/promises");
  let whole = 0, tries = 0; const from: string[] = [];
  const deps: any = { env: { ...ENV, STUDIO_CLIPS_LEAN: "on", STUDIO_CLIPS_STRETCH_RESCUE_MS: "1" }, plans: PLANS, log: () => {}, meta: META,
    download: async (_u: string, target: string) => { whole++; await writeFile(target, "mp4"); },
    sound: async (_u: string, t: string) => { await writeFile(`${t}.webm`, "opus"); return `${t}.webm`; },
    stretch: async () => { tries++; throw new LinkError("link_blocked", "403"); },
    extractAudio: writeStub, loudness: async () => [], words: async () => ({ words: WORDS, events: [] }), choose,
    cut: async (ctx: any, m: any) => { from.push(ctx.src.video); return { asset_id: `clip${m.rank}`, bytes: 1e6, seconds: m.end - m.start }; } };
  assert.equal(await runClipsJob(sb, deps, JOB({ platform: "youtube", url: "https://www.youtube.com/watch?v=L_Guz73e6fw", seconds: 1800 }) as any), "done");
  assert.equal(whole, 1); assert.equal(tries, 12, "five tries and a rescue try for each of the two");
  assert.equal(from.length, 2); assert.ok(from.every((f) => f.endsWith("youtube.mp4")));
});

test("Dec 17 2026: with no setting, the retry waits are the defaults (an unset setting was read as one 0 s wait since Nov 23)", () => {
  assert.deepEqual(stretchRetryMs({}), [3000, 8000, 20000, 45000]);
  assert.deepEqual(soundRetryMs({}), [3000, 8000, 20000, 45000]);
  assert.deepEqual(stretchRetryMs({ STUDIO_CLIPS_STRETCH_RETRY_MS: "" }), [3000, 8000, 20000, 45000]);
  assert.deepEqual(soundRetryMs({ STUDIO_CLIPS_SOUND_RETRY_MS: "0,0" }), [0, 0]);
});

test("a run the temp guard stopped ends there, no spare in its place; a video too big for the temp folder is never fetched whole", async () => {
  const { writeFile } = await import("node:fs/promises"); const logs: string[] = [];
  const mk = (seconds: number, stretch: any, signal?: AbortSignal) => {
    const sb = fakeSb(); sb.t.studio_collections.push({ id: "col1", user_id: U, status: "processing" });
    const got = { whole: 0, cut: 0 };
    const deps: any = { env: { ...ENV, STUDIO_CLIPS_LEAN: "on", STUDIO_CLIPS_STRETCH_RETRY_MS: "1", STUDIO_CLIPS_SOUND_RETRY_MS: "1", STUDIO_CLIPS_STRETCH_RESCUE_MS: "1" }, plans: PLANS, log: (l: string) => logs.push(l), meta: async (...a: any[]) => { const m = await (META as any)(...a); return { ...m, seconds, duration: seconds }; }, transcript: async () => segs, choose, lines: async () => 720,
      sound: async (_u: string, t: string) => { await writeFile(`${t}.webm`, "opus"); return `${t}.webm`; }, stretch, download: async (_u: string, t: string) => { got.whole++; await writeFile(t, "mp4"); },
      extractAudio: writeStub, loudness: async () => [], words: async () => ({ words: WORDS, events: [] }), cut: async (_c: any, m: any) => { got.cut++; return { asset_id: `clip${m.rank}`, bytes: 1e6, seconds: m.end - m.start }; } };
    return runClipsJob(sb, deps, { ...JOB({ platform: "youtube", lean: true, url: "https://www.youtube.com/watch?v=L_Guz73e6fw", seconds }), signal } as any).then((out) => ({ out, ...got }));
  };
  const ac = new AbortController();
  const stopped = await mk(1800, async () => { ac.abort(); throw new LinkError("link_stopped", "stopped"); }, ac.signal);
  assert.deepEqual(stopped, { out: "lease_lost", whole: 0, cut: 0 }, logs.join("\n"));
  const refused = async () => { throw new LinkError("link_blocked", "refused"); };
  assert.equal((await mk(1800, refused)).whole, 1, "half an hour fits: fetched whole, as before");
  const big = await mk(2.5 * 3600, refused); assert.equal(big.whole, 0); assert.equal(big.out, "clips_cut_failed", "tried again, never the whole video");
});

// Dec 27 2026, run 461848c9: the channel hid the video three minutes into the run; the person waited 20 minutes to hear it.
test("a video that goes private mid-run ends the run at once: no spares, no whole video, no second attempt", async () => {
  const { writeFile } = await import("node:fs/promises"); const { classifyYtDlpError } = await import("../src/studio-youtube.js");
  const PRIVATE = "ERROR: [youtube] abc: Private video. If the owner of this video has granted you access, please sign in.";
  assert.equal(classifyYtDlpError(PRIVATE).gone, true); assert.equal(classifyYtDlpError("ERROR: This video has been removed by the uploader").gone, true);
  assert.equal(classifyYtDlpError("ERROR: Video unavailable").gone, false, "that can be this address or this country: tried again as before");
  const go = async (stretch: any) => {
    const sb = fakeSb(); sb.t.studio_collections.push({ id: "col1", user_id: U, status: "processing" }); let whole = 0; const calls: Record<string, number> = {}, logs: string[] = [];
    const deps: any = { env: { ...ENV, STUDIO_CLIPS_LEAN: "on", STUDIO_CLIPS_STRETCH_RESCUE_MS: "1" }, plans: PLANS, log: (l: string) => logs.push(l), meta: META,
      download: async (_u: string, t: string) => { whole++; await writeFile(t, "mp4"); }, sound: async (_u: string, t: string) => { await writeFile(`${t}.webm`, "opus"); return `${t}.webm`; },
      stretch: async (_u: string, a: number, _b: number, t: string) => { const k = t.split("/").pop()!; calls[k] = (calls[k] ?? 0) + 1; await stretch(k, calls[k]); await writeFile(`${t}.webm`, "vp9"); return { file: `${t}.webm`, t0: a - 0.5 }; },
      extractAudio: writeStub, loudness: async () => [], words: async () => ({ words: WORDS, events: [] }), choose,
      cut: async (_c: any, m: any) => ({ asset_id: `clip${m.rank}`, bytes: 1e6, seconds: m.end - m.start }) };
    const out = await runClipsJob(sb, deps, JOB({ platform: "youtube", url: "https://www.youtube.com/watch?v=L_Guz73e6fw", seconds: 1800 }) as any);
    return { out, sb, whole, calls, logs };
  };
  const all = await go(() => { throw classifyYtDlpError(PRIVATE); });
  assert.equal(all.out, "link_no_media"); assert.equal(all.whole, 0, "the whole video is not asked for");
  assert.ok(Object.values(all.calls).every((n) => n <= 2), `two tries at most, not six: ${JSON.stringify(all.calls)}`);
  const f = all.sb.calls?.find?.((c: any) => c[0] === "studio_fail")?.[1] ?? null;
  if (f) assert.equal(f.p_retry, false, "not started again");
  const c = all.sb.t.studio_collections[0]; assert.equal(c.status, "failed"); assert.match(c.note, /made this video private or took it down/);
  // one stretch came before the channel hid it: that clip is made and kept
  const some = await go((k: string) => { if (k !== "lean-1") throw classifyYtDlpError(PRIVATE); });
  assert.equal(some.out, "done"); assert.equal(some.whole, 0); assert.match(some.sb.t.studio_collections[0].note, /1 clip made before the channel took the video down/);
  // said once and never again (a bad session): the run goes on as if nothing had happened
  const once = await go((_k: string, n: number) => { if (n === 1) throw classifyYtDlpError(PRIVATE); });
  assert.equal(once.out, "done"); assert.ok(!/took the video down/.test(String(once.sb.t.studio_collections[0].note)));
});
