import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { inputArgs, quoteClips, runClipsJob, clipsPrice } from "../src/studio-clips.js";
import { LONG, mergeHeard, parseSegmentList, piecesFor, seamAt, soundTimeoutMs, splitSoundWith, pieceSoundWith, plainFfmpeg, longClipSound, sweepLongSound, heardPieceKey } from "../src/studio-clips-long.js";
import { PLANS } from "../src/studio.js";

const U = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ENV = { ANTHROPIC_API_KEY: "k", SCRAPECREATORS_API_KEY: "k", ELEVENLABS_API_KEY: "k", STUDIO_CLIPS_CACHE_GB: "0", STUDIO_CLIPS_STRETCH_RETRY_MS: "1,1,1,1", STUDIO_YT_PROXY: "http://proxy", STUDIO_CLIPS_LEAN: "on" };
const URL4 = "https://www.youtube.com/watch?v=G36NRLWdjzE";

// ---------------------------------------------------------------------------------------------------
// The pure parts
// ---------------------------------------------------------------------------------------------------
test("long clips: ffmpeg's segment list becomes pieces with their exact starts", () => {
  assert.deepEqual(parseSegmentList("p0000.mp4,0.000000,1800.001000\np0001.mp4,1800.001000,3600.001000\n\np0002.mp4,3600.001000,4000.5\n"),
    [{ file: "p0000.mp4", start: 0, end: 1800.001 }, { file: "p0001.mp4", start: 1800.001, end: 3600.001 }, { file: "p0002.mp4", start: 3600.001, end: 4000.5 }]);
  assert.deepEqual(parseSegmentList("bad\nx.mp4,5,5\n"), [], "a broken or empty line is no piece");
});

test("long clips: two pieces meet in the longest pause of their shared minute, so a word on the seam is kept once and whole", () => {
  const w = [{ start: 1805, end: 1806 }, { start: 1806.2, end: 1807 }, { start: 1820, end: 1821 }, { start: 1821.1, end: 1822 }];
  assert.equal(seamAt(w, 1805, 1855), 1838.5, "after the last word, the silence to the range's end is the longest pause");
  const busy = Array.from({ length: 60 }, (_, i) => ({ start: 1800 + i, end: 1800 + i + 0.9 })).filter((x) => x.start !== 1830);
  assert.ok(Math.abs(seamAt(busy, 1805, 1855) - 1830.45) < 0.01, "in the middle of the only real gap (1829.9 to 1831)");
  // two pieces that both heard 1800-1860: each word once
  const mk = (k: number, from: number, to: number) => Array.from({ length: Math.floor((to - from) / 2) }, (_, i) => ({ text: `w${from + 2 * i}`, start: from + 2 * i, end: from + 2 * i + 1.5, speaker: "s1" }));
  const a = { k: 0, start: 0, end: 1800, words: mk(0, 0, 1860), events: [{ text: "laughter", start: 1810, end: 1812 }], rms: new Array(1800).fill(-30), language: "eng" };
  const b = { k: 1, start: 1800, end: 3000, words: mk(1, 1800, 3000), events: [{ text: "laughter", start: 1810.1, end: 1812 }], rms: new Array(1200).fill(-20), language: "eng" };
  const m = mergeHeard([b, a]);
  const starts = m.words.map((x) => x.start);
  assert.equal(new Set(starts).size, starts.length, "no word twice");
  assert.deepEqual(starts, [...starts].sort((x, y) => x - y), "in order");
  assert.equal(starts.length, 1500, "every two seconds from 0 to 3000, once");
  assert.equal(m.events.length, 1, "the laugh both heard, once");
  assert.equal(m.rms.length, 3000); assert.equal(m.rms[10], -30); assert.equal(m.rms[2000], -20);
  assert.equal(m.language, "eng");
});

test("long clips: a clip's sound comes from the piece it falls in, or both across a seam; the sound's ceiling grows with the video", () => {
  const p = [{ k: 0, start: 0, end: 1800, bytes: 1 }, { k: 1, start: 1800, end: 3600, bytes: 1 }, { k: 2, start: 3600, end: 4000, bytes: 1 }];
  assert.deepEqual(piecesFor(p, 100, 160).map((x) => x.k), [0]);
  assert.deepEqual(piecesFor(p, 1780, 1830).map((x) => x.k), [0, 1]);
  assert.deepEqual(piecesFor(p, 3990, 4010).map((x) => x.k), [2], "the end of the video: the last piece");
  assert.equal(soundTimeoutMs(2 * 3600), 20 * 60_000, "never under the old ceiling");
  assert.equal(soundTimeoutMs(12 * 3600), 72 * 60_000);
  assert.equal(soundTimeoutMs(24 * 3600), 144 * 60_000);
  // the cut: the picture seeks inside its stretch, the sound inside its piece (or its ffconcat list)
  const a = inputArgs({ video: "s.webm", audio: "/t/snd-1-1.mp4", audioOffset: 1800.001, proxy: null, width: 0, height: 0, fps: null, offset: 1999.4 }, 2000, 30);
  assert.deepEqual(a.slice(0, 4), ["-ss", "0.600", "-i", "s.webm"]);
  assert.deepEqual(a.slice(4, 8), ["-ss", "199.999", "-i", "/t/snd-1-1.mp4"]);
  const c = inputArgs({ video: "s.webm", audio: "/t/snd-1.ffconcat", audioOffset: 0, proxy: "http://p", width: 0, height: 0, fps: null, offset: 1785 }, 1790, 30);
  const i = c.indexOf("1790.000") - 1;
  assert.deepEqual(c.slice(i, i + 8), ["-ss", "1790.000", "-f", "concat", "-safe", "0", "-i", "/t/snd-1.ffconcat"], "an ffconcat list is read as one track, never through the proxy");
});

// ---------------------------------------------------------------------------------------------------
// The quote
// ---------------------------------------------------------------------------------------------------
const metaOf = (seconds: number) => async () => ({ id: "G36NRLWdjzE", url: URL4, title: "A long stream", channel: "C", description: "", seconds, thumbnail_url: null, chapters: [], replay: [] });
test("long clips: a YouTube link up to 24 hours is quoted (always lean, priced by the minute); over 24 hours, an upload over 3 hours, or the switch off are refused as before", async () => {
  const q = await quoteClips({ env: ENV, meta: metaOf(13844) } as any, PLANS, null, { url: URL4, count: 10 });
  assert.equal(q.options.long, true); assert.equal(q.options.lean, true);
  assert.equal(q.options.price.analysis, Math.ceil(13844 / 60) * 2, "2 credits a minute, as every lean run (the owner sets the taper)");
  assert.equal(q.credits, q.options.price.analysis + 10 * q.options.price.per_clip);
  const q24 = await quoteClips({ env: ENV, meta: metaOf(24 * 3600) } as any, PLANS, null, { url: URL4, count: 10 });
  assert.equal(q24.options.price.analysis, 1440 * 2);
  // the lean safety switch paused: a long video is still lean (never the whole video)
  const qOff = await quoteClips({ env: { ...ENV, STUDIO_CLIPS_LEAN: "off" }, meta: metaOf(5 * 3600) } as any, PLANS, null, { url: URL4, count: 10 });
  assert.equal(qOff.options.lean, true); assert.equal(qOff.options.price.analysis, 300 * 2);
  await assert.rejects(quoteClips({ env: ENV, meta: metaOf(24 * 3600 + 60) } as any, PLANS, null, { url: URL4 }), /That video is 24 h 1 min; Clips takes up to 24 hours/);
  await assert.rejects(quoteClips({ env: { ...ENV, STUDIO_CLIPS_LONG: "off" }, meta: metaOf(4 * 3600) } as any, PLANS, null, { url: URL4 }), /That video is 4 hours; Clips takes up to 3 hours/);
  await assert.rejects(quoteClips({ env: { ...ENV, STUDIO_YT_PROXY: "" }, meta: metaOf(4 * 3600) } as any, PLANS, null, { url: URL4 }), /Clips takes up to 3 hours/, "a link our servers cannot read would need its file uploaded: 3 hours");
  await assert.rejects(quoteClips({ env: ENV } as any, PLANS, { id: "a", kind: "video", probe: { duration: 4 * 3600 } }, {}), /an uploaded video can be up to 3 hours \(a YouTube link can be up to 24\)/);
  // a 3-hour video is untouched: no long flag, the same price as before
  const q3 = await quoteClips({ env: ENV, meta: metaOf(3 * 3600) } as any, PLANS, null, { url: URL4, count: 10 });
  assert.equal(q3.options.long, undefined); assert.equal(q3.options.price.analysis, 360);
});

test("long clips: STUDIO_CLIPS_LONG_PER_MINUTE prices the minutes past 3 hours (never above the lean rate); the margin net still holds", () => {
  const p = (env: any, seconds: number) => clipsPrice(PLANS, { seconds, platform: "youtube", length: "standard", env: { ...ENV, ...env } }).analysis;
  assert.equal(p({ STUDIO_CLIPS_LONG_PER_MINUTE: "1.5" }, 12 * 3600), 180 * 2 + 540 * 1.5);
  assert.equal(p({ STUDIO_CLIPS_LONG_PER_MINUTE: "1.5" }, 2 * 3600), 240, "under 3 hours nothing changes");
  assert.equal(p({ STUDIO_CLIPS_LONG_PER_MINUTE: "9" }, 12 * 3600), 1440, "never above the rate of the first 3 hours");
  assert.ok(p({ STUDIO_CLIPS_LONG_PER_MINUTE: "0.1" }, 12 * 3600) > 180 * 2 + 540 * 0.1, "a rate under our cost is lifted by the margin net");
});

// ---------------------------------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------------------------------
function fakeSb() {
  const t: Record<string, any[]> = { studio_assets: [], studio_collections: [], studio_jobs: [], studio_customers: [{ user_id: U, plan_id: "studio", status: "active" }] };
  const files = new Map<string, Buffer>();
  const calls: Array<{ fn: string; args: any }> = [];
  const sb: any = {
    t, files, calls,
    rpc: async (fn: string, args: any) => { calls.push({ fn, args }); if (fn === "studio_renew") return { data: true, error: null }; if (fn === "studio_library_usage") return { data: [{ files: 0, bytes: 0 }], error: null }; return { data: { ok: true }, error: null }; },
    storage: { from: (bucket: string) => ({
      download: async (k: string) => (files.has(`${bucket}/${k}`) ? { data: new Blob([new Uint8Array(files.get(`${bucket}/${k}`)!)]), error: null } : { data: null, error: { message: "not found" } }),
      upload: async (k: string, b: Buffer) => { files.set(`${bucket}/${k}`, Buffer.from(b)); return { data: {}, error: null }; },
      createSignedUrl: async (k: string) => ({ data: { signedUrl: `https://signed/${k}` }, error: null }),
      list: async (prefix: string) => { const pre = `${bucket}/${prefix}/`; const names = new Set<string>(); for (const k of files.keys()) if (k.startsWith(pre)) names.add(k.slice(pre.length).split("/")[0]); return { data: [...names].map((name) => ({ name })), error: null }; },
      remove: async (keys: string[]) => { for (const k of keys) files.delete(`${bucket}/${k}`); return { data: [], error: null }; },
    }) },
    from(table: string) {
      const rows = () => (t[table] ??= []);
      const f: Array<(r: any) => boolean> = []; let op: any = null, one = false;
      const q: any = {
        select() { return q; }, order() { return q; }, limit() { return q; },
        eq(k: string, v: any) { f.push((r) => r[k] === v); return q; }, in(k: string, v: any[]) { f.push((r) => v.includes(r[k])); return q; },
        maybeSingle() { one = true; return q; }, single() { one = true; return q; },
        insert(v: any) { op = { k: "insert", v }; return q; }, update(v: any) { op = { k: "update", v }; return q; },
        then(res: any, rej: any) {
          let out: any[] = [];
          if (op?.k === "insert") { const v = { id: `id${rows().length}`, ...op.v }; rows().push(v); out = [v]; }
          else if (op?.k === "update") { out = rows().filter((r) => f.every((x) => x(r))); for (const r of out) Object.assign(r, op.v); }
          else out = rows().filter((r) => f.every((x) => x(r)));
          return Promise.resolve({ data: one ? out[0] ?? null : out, error: null }).then(res, rej);
        },
      };
      return q;
    },
  };
  return sb;
}
const SECONDS = 4 * 3600 + 1000; // 15,400 s: nine pieces (eight of 30 min, one of ~17 min)
const PIECES = Array.from({ length: 9 }, (_, k) => ({ start: k * 1800 + (k ? 0.001 : 0), end: Math.min(SECONDS, (k + 1) * 1800 + 0.001) }));
// a word every two seconds of each piece and of the minute after it (what the piece's sound holds), a thought every 9 words
const pieceWords = (k: number) => { const len = PIECES[k].end - PIECES[k].start + (k < 8 ? 60 : 0); return Array.from({ length: Math.floor(len / 2) }, (_, i) => ({ text: i % 9 === 8 ? `p${k}w${i}.` : `p${k}w${i}`, start: i * 2, end: i * 2 + 1.5, speaker: "speaker_0" })); };
const JOB = (extra: any = {}) => ({ id: "11111111-2222-4333-8444-555555555555", user_id: U, lease_token: "tok", asset_id: null, credits_reserved: 2000, progress: {}, attempts: 1,
  options: { collection_id: "col1", length: "standard", format: "vertical", price: { analysis: 514, per_clip: 6, lite: 300 }, count: 4, platform: "youtube", url: URL4, seconds: SECONDS, long: true, lean: true }, ...extra });
function longDeps(o: { log?: string[]; failStretch?: number[]; snapshot?: (files: Map<string, Buffer>) => void } = {}) {
  const seen = { sound: 0, words: [] as number[], choose: 0, cuts: [] as any[], download: 0, stretches: 0 };
  const deps: any = {
    env: ENV, plans: PLANS, log: (l: string) => o.log?.push(l), meta: metaOf(SECONDS), soundWaits: [1, 1, 1, 1], tmpUsed: async () => 0,
    download: async () => { seen.download++; throw new Error("a long run never fetches the whole video"); },
    sound: async (_u: string, t: string) => { seen.sound++; await writeFile(`${t}.webm`, Buffer.alloc(1000)); return `${t}.webm`; },
    split: async (_f: string, out: string) => { const { mkdir } = await import("node:fs/promises"); await mkdir(out, { recursive: true }); return Promise.all(PIECES.map(async (p, k) => { const f = join(out, `p${k}.mp4`); await writeFile(f, `piece ${k}`); return { file: f, ...p }; })); },
    pieceSound: async (inputs: string[], target: string, seconds: number) => {
      // the piece is read back from storage; the next piece's head joins it (all but the last)
      const k = Number(String(await readFile(inputs[0])).replace("piece ", ""));
      assert.equal(inputs.length, k < 8 ? 2 : 1);
      assert.ok(Math.abs(seconds - (PIECES[k].end - PIECES[k].start + (k < 8 ? 60 : 0))) < 0.01);
      await writeFile(target, String(k));
    },
    loudness: async () => Array.from({ length: 1860 }, (_, i) => (i === 900 ? -5 : -30)),
    words: async (audio: Buffer) => { const k = Number(String(audio)); seen.words.push(k); return { words: pieceWords(k), events: [], language: "eng" }; },
    choose: async (x: any) => { seen.choose++; const l = x.lines; return l.length > 40 ? [{ start_line: l[20].i, end_line: l[21].i, title: "t", hook: "h", why: "w", score: 70 + (seen.choose % 20), tags: [] }] : []; },
    stretch: async (_u: string, a: number, b: number, t: string) => {
      seen.stretches++;
      if (o.failStretch?.some((x) => a < x && x < b)) throw new Error("YouTube took too long to send the video");
      await writeFile(`${t}.webm`, "vp9"); return { file: `${t}.webm`, t0: a - 0.4 };
    },
    cut: async (ctx: any, m: any) => {
      o.snapshot?.(ctx.sb.files);
      assert.ok(existsSync(ctx.src.audio), "the clip's sound is on disk when it is cut");
      seen.cuts.push({ rank: m.rank, start: m.start, end: m.end, audio: ctx.src.audio, audioOffset: ctx.src.audioOffset, offset: ctx.src.offset, text: String(await readFile(ctx.src.audio)) });
      return { asset_id: `clip${m.rank}`, bytes: 1e6, seconds: m.end - m.start };
    },
  };
  return { deps, seen };
}

test("long clips, a 4.3-hour video: the sound once, in pieces kept in storage, each piece heard once, picks kept; each clip cut from its own stretch over its own piece; nothing left behind", async () => {
  const sb = fakeSb(); sb.t.studio_collections.push({ id: "col1", user_id: U, status: "processing" });
  const log: string[] = [];
  let mid: Map<string, Buffer> | null = null;
  const { deps, seen } = longDeps({ log, snapshot: (f) => { mid ??= new Map(f); } });
  assert.equal(await runClipsJob(sb, deps, JOB() as any), "done");
  assert.equal(seen.download, 0, "never the whole video");
  assert.equal(seen.sound, 1, "the sound once");
  assert.deepEqual([...seen.words].sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7, 8], "every piece heard once");
  assert.ok(seen.choose >= 6, "the transcript read window by window");
  assert.equal(seen.cuts.length, 4);
  for (const c of seen.cuts) {
    const k = Math.floor((c.start - 1) / 1800);
    assert.ok(Math.abs(c.audioOffset - PIECES[k].start) < 0.01, "the sound seeks inside the piece the clip starts in");
    assert.ok(c.start - c.offset < 2, "the picture inside its own stretch");
    assert.ok(c.text.startsWith("piece ") || c.audio.endsWith(".ffconcat"), "the piece itself, from storage");
  }
  const keys = [...mid!.keys()];
  assert.ok(keys.includes("studio-outputs/cache/clips-sound/11111111-2222-4333-8444-555555555555/manifest.json"));
  assert.equal(keys.filter((k) => /cache\/clips-sound\/.*\/\d+\.mp4$/.test(k)).length, 9, "the nine pieces were kept while the run worked");
  assert.equal(keys.filter((k) => k.includes("cache/youtube/G36NRLWdjzE-orig-long1800/")).length, 9, "each piece's words kept a week");
  assert.ok(keys.includes(`studio-outputs/${U}/clips/col1/picks.json`));
  assert.equal([...sb.files.keys()].filter((k) => k.includes("cache/clips-sound/")).length, 0, "the pieces are gone once the run settles");
  const done = sb.calls.find((c: any) => c.fn === "studio_complete");
  assert.ok(done.args.p_credits_charged <= 514 + 4 * 6 && done.args.p_credits_charged > 0);
  // a merged transcript with each word once: the run's lines run in time order with no repeats
  assert.ok(log.some((l) => l.includes("[clips-long] heard") && l.includes('"pieces":9')));
});

test("long clips: a second attempt (a restart) fetches nothing again: the kept sound, the words of the pieces heard and the picks are reused", async () => {
  const sb = fakeSb(); sb.t.studio_collections.push({ id: "col1", user_id: U, status: "processing" });
  let mid: Map<string, Buffer> | null = null;
  const first = longDeps({ snapshot: (f) => { mid ??= new Map(f); } });
  await runClipsJob(sb, first.deps, JOB() as any);
  // the server restarted while pieces 6-8 were being heard: the plan and those pieces' words never made it
  const sb2 = fakeSb(); sb2.t.studio_collections.push({ id: "col1", user_id: U, status: "processing" });
  for (const [k, v] of mid!) if (!k.endsWith("plan.txt") && !k.endsWith("picks.json") && !/long1800\/[678]\.json$/.test(k)) sb2.files.set(k, v);
  const again = longDeps();
  assert.equal(await runClipsJob(sb2, again.deps, JOB({ attempts: 2 }) as any), "done");
  assert.equal(again.seen.sound, 0, "the sound is not fetched again");
  assert.deepEqual([...again.seen.words].sort(), [6, 7, 8], "only the pieces not heard yet");
  assert.equal(again.seen.cuts.length, 4);
  // and with the picks kept too, the transcript is not read again
  const sb3 = fakeSb(); sb3.t.studio_collections.push({ id: "col1", user_id: U, status: "processing" });
  for (const [k, v] of mid!) if (!k.endsWith("plan.txt")) sb3.files.set(k, v);
  const third = longDeps();
  assert.equal(await runClipsJob(sb3, third.deps, JOB({ attempts: 2 }) as any), "done");
  assert.equal(third.seen.choose, 0, "the windows already read are not paid for again");
  assert.equal(third.seen.words.length, 0);
});

test("long clips: a stretch that fails every try costs only its clip (a spare takes its place); the whole video is never fetched, even after the rescue fails", async () => {
  const sb = fakeSb(); sb.t.studio_collections.push({ id: "col1", user_id: U, status: "processing" });
  // learn where the clips are, then fail two of their stretches
  const probe = longDeps(), probeSb = fakeSb(); probeSb.t.studio_collections.push({ id: "col1", user_id: U, status: "processing" });
  await runClipsJob(probeSb, probe.deps, JOB() as any);
  const bad = probe.seen.cuts.slice(0, 2).map((c) => (c.start + c.end) / 2);
  const { deps, seen } = longDeps({ failStretch: bad });
  deps.env = { ...deps.env, STUDIO_CLIPS_STRETCH_RESCUE_MS: "0" };
  assert.equal(await runClipsJob(sb, deps, JOB() as any), "done");
  assert.equal(seen.download, 0, "never the whole video");
  assert.ok(seen.cuts.every((c) => !bad.some((x) => c.start < x && x < c.end)), "the two clips whose stretch failed were not cut");
  assert.equal(seen.cuts.length, 4, "spares took their places");
});

test("long clips: YouTube refusing the sound every try fails the attempt for another (nothing charged), never the captions-and-upload route", async () => {
  const sb = fakeSb(); sb.t.studio_collections.push({ id: "col1", user_id: U, status: "processing" });
  const { deps, seen } = longDeps();
  const { LinkError } = await import("../src/studio-youtube.js");
  let tries = 0;
  deps.sound = async () => { tries++; throw new LinkError("link_blocked", "YouTube refused the download from our servers"); };
  deps.transcript = async () => { throw new Error("never the captions"); };
  const out = await runClipsJob(sb, deps, JOB() as any);
  assert.equal(out, "clips_youtube_refused");
  assert.equal(tries, 5, "five tries, each on a fresh session");
  const fail = sb.calls.find((c: any) => c.fn === "studio_fail");
  assert.ok(fail && fail.args.p_retry === true, "another attempt may get through");
  assert.ok(!sb.calls.some((c: any) => c.fn === "studio_complete"), "nothing charged");
  assert.equal(seen.cuts.length, 0);
});

test("long clips: the sweep removes the sound a dead run left behind, never a running run's", async () => {
  const sb = fakeSb();
  const live = "aaaaaaaa-0000-4000-8000-000000000001", dead = "aaaaaaaa-0000-4000-8000-000000000002", gone = "aaaaaaaa-0000-4000-8000-000000000003";
  sb.t.studio_jobs.push({ id: live, status: "running" }, { id: dead, status: "failed" });
  for (const id of [live, dead, gone]) { sb.files.set(`studio-outputs/cache/clips-sound/${id}/0.mp4`, Buffer.from("x")); sb.files.set(`studio-outputs/cache/clips-sound/${id}/manifest.json`, Buffer.from("{}")); }
  assert.equal(await sweepLongSound(sb, () => undefined), 2);
  assert.deepEqual([...sb.files.keys()].map((k) => k.split("/")[3]).sort(), [live, live]);
});

test("long clips: the heard words are kept by video, sound track and piece", () => {
  assert.equal(heardPieceKey(URL4, null, 3), "cache/youtube/G36NRLWdjzE-orig-long1800/3.json");
  assert.equal(heardPieceKey(URL4, "es", 0), "cache/youtube/G36NRLWdjzE-es-long1800/0.json");
  assert.equal(LONG.max_seconds, 86400);
});

// ---------------------------------------------------------------------------------------------------
// The real media steps (ffmpeg on this machine)
// ---------------------------------------------------------------------------------------------------
const hasFfmpeg = spawnSync("ffmpeg", ["-hide_banner", "-encoders"], { encoding: "utf8" }).stdout?.includes("libopus");
test("long clips (ffmpeg): the sound splits into pieces at their exact starts, a piece's sound reaches into the next, and a clip across a seam keeps its timing", { skip: !hasFfmpeg && "ffmpeg with libopus is not installed" }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "long-test-"));
  try {
    // 150 s of silence with a short tone at 59.5 s and at 61.0 s (either side of a 60 s seam)
    const src = join(dir, "sound.webm");
    await plainFfmpeg(["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=1000:sample_rate=48000:duration=150", "-af", "volume='if(between(t,59.5,59.6)+between(t,61,61.1),1,0)':eval=frame", "-c:a", "libopus", "-b:a", "48k", src]);
    const parts = await splitSoundWith(plainFfmpeg)(src, join(dir, "pieces"), 60);
    assert.equal(parts.length, 3);
    assert.ok(Math.abs(parts[1].start - 60) < 0.05 && Math.abs(parts[2].start - 120) < 0.05, "pieces start where the list says");
    // the tone's place, read back from a file (first loud sample, in seconds)
    const toneAt = (file: string, extra: string[] = []) => { const r = spawnSync("ffmpeg", ["-v", "error", ...extra, "-i", file, "-ac", "1", "-ar", "16000", "-f", "s16le", "-"], { maxBuffer: 1e8 }); const b = r.stdout as Buffer; for (let i = 0; i + 1 < b.length; i += 2) if (Math.abs(b.readInt16LE(i)) > 3000) return i / 2 / 16000; return -1; };
    // a piece's sound for speech-to-text: piece 0 and the head of piece 1, 70 s
    const mp3 = join(dir, "p0.mp3");
    await pieceSoundWith(plainFfmpeg)([parts[0].file, parts[1].file], mp3, 70);
    const d = Number(spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", mp3], { encoding: "utf8" }).stdout);
    assert.ok(Math.abs(d - 70) < 0.2, `70 s heard (${d})`);
    // a clip from 58 s to 63 s crosses the seam: its sound from both pieces, seeked as the cut seeks it
    const sbLike: any = { storage: { from: () => ({ download: async (k: string) => ({ data: new Blob([new Uint8Array(await readFile(parts[Number(k.split("/").pop()!.replace(".mp4", ""))].file))]), error: null }) }) } };
    const pieces = parts.map((p, k) => ({ k, start: p.start, end: p.end, bytes: 0 }));
    const snd = await longClipSound({ sb: sbLike, job: { id: "j", user_id: U } }, pieces, 57, 64, dir, "7");
    assert.ok(snd.audio.endsWith(".ffconcat") && snd.offset === pieces[0].start);
    const args = inputArgs({ video: "unused", audio: snd.audio, audioOffset: snd.offset, proxy: null, width: 0, height: 0, fps: null, offset: 0 }, 58, 5);
    const seek = args.slice(4, args.indexOf(snd.audio) - 1);
    const t1 = toneAt(snd.audio, seek);
    assert.ok(Math.abs(t1 - 1.5) < 0.03, `the first tone 1.5 s into the clip (${t1})`);
    const later = toneAt(snd.audio, ["-ss", String(60.5 - snd.offset), "-f", "concat", "-safe", "0"]);
    assert.ok(Math.abs(later - 0.5) < 0.03, `the second tone, past the seam, 0.5 s after 60.5 (${later})`);
    // the piece alone: the cut seeks to the time less the piece's start
    const one = await longClipSound({ sb: sbLike, job: { id: "j", user_id: U } }, pieces, 125, 128, dir, "8");
    assert.ok(one.audio.endsWith(".mp4") && Math.abs(one.offset - 120) < 0.05);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
