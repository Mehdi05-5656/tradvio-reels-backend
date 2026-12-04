import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { inputArgs, quoteClips, runClipsJob, clipsPrice, longReadUsd } from "../src/studio-clips.js";
import { LONG, joinRegionWords, parseSegmentList, piecesFor, soundTimeoutMs, splitSoundWith, plainFfmpeg, longClipSound, sweepLongSound, parseCaptions, regionsFrom, sampleCands, type Cand } from "../src/studio-clips-long.js";
import { creditValueFloor } from "../src/studio-pricing.js";
import { PLANS } from "../src/studio.js";
import { captionsAsks } from "../src/studio-youtube.js";
import { longReadGate, longReads, resetLongReadGate } from "../src/studio-capacity.js";

const U = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ENV = { ANTHROPIC_API_KEY: "k", SCRAPECREATORS_API_KEY: "k", ELEVENLABS_API_KEY: "k", STUDIO_CLIPS_CACHE_GB: "0", STUDIO_CLIPS_STRETCH_RETRY_MS: "1,1,1,1", STUDIO_YT_PROXY: "http://proxy", STUDIO_CLIPS_LEAN: "on", STUDIO_CLIPS_LONG: "on" };
const URL4 = "https://www.youtube.com/watch?v=G36NRLWdjzE";

// ---------------------------------------------------------------------------------------------------
// The pure parts
// ---------------------------------------------------------------------------------------------------
test("long clips: YouTube's json3 captions become timed words and sound tags; a bleep stays a word; untimed words are spread", () => {
  const j = { events: [
    { tStartMs: 1000, dDurationMs: 2000, segs: [{ utf8: ">> Hello" }, { utf8: " there", tOffsetMs: 400 }, { utf8: " [laughter]", tOffsetMs: 900 }] },
    { tStartMs: 5000, dDurationMs: 2000, segs: [{ utf8: "what" }, { utf8: " the [ __ ]" }] },
    { tStartMs: 9000, segs: [{ utf8: "\n" }] },
  ] };
  const { words, events } = parseCaptions(j);
  assert.deepEqual(words.map((w) => [w.text, w.start]), [["Hello", 1], ["there", 1.4], ["what", 5], ["the", 6], ["(bleep)", 6.25]]);
  assert.deepEqual(events, [{ text: "(laughter)", start: 1.9, end: 3.9 }]);
  assert.ok(words.every((w) => w.end > w.start && w.speaker === null));
  assert.deepEqual(parseCaptions({}), { words: [], events: [] });
});

test("long clips: the regions to hear are the candidates (best first, the free signals taking turns), padded, merged, within the budget, none too long", () => {
  const c = (start: number, score: number, from: Cand["from"] = "scan"): Cand => ({ start, end: start + 30, score, from });
  const cands = [c(1000, 90), c(1020, 70), c(5000, 85), c(9000, 60), c(20000, 0, "loud"), c(30000, 0, "tag"), c(40000, 0, "heat")];
  const r = regionsFrom(cands, { budget: 3600, pad: 75, max: 360, duration: 50000 });
  assert.ok(r.every((x, i) => i === 0 || x.start >= r[i - 1].start), "in time order");
  assert.ok(r.some((x) => x.start <= 925 && x.end >= 1125), "two candidates 20 s apart: one region, padded 75 s");
  for (const t of [5000, 9000, 20000, 30000, 40000]) assert.ok(r.some((x) => x.start <= t && x.end >= t + 30), `the candidate at ${t} is heard`);
  assert.ok(r.every((x) => x.end - x.start <= 360 + 15));
  const tight = regionsFrom(cands, { budget: 400, pad: 75, max: 360, duration: 50000 });
  const heard = tight.reduce((a, x) => a + (x.end - x.start), 0);
  assert.ok(heard <= 400 + 15 && tight.some((x) => x.start <= 925), `the budget holds and the best candidate is kept (${heard} s)`);
  const long = regionsFrom([{ start: 100, end: 1100, score: 80, from: "scan" }], { budget: 5400, pad: 0, max: 360, duration: 5000 });
  assert.equal(long.length, 3, "a 1000 s region is fetched as three");
  assert.ok(long[0].end > long[1].start, "the parts overlap so nothing falls between them");
});

test("long clips: segment lists, the pieces a clip falls in, the sound's ceiling, and where the cut seeks", () => {
  assert.deepEqual(parseSegmentList("p0000.mp4,0.000000,1800.001000\np0001.mp4,1800.001000,3600.001000\n\n"), [{ file: "p0000.mp4", start: 0, end: 1800.001 }, { file: "p0001.mp4", start: 1800.001, end: 3600.001 }]);
  const p = [{ k: 0, start: 0, end: 1800, bytes: 1 }, { k: 1, start: 1800, end: 3600, bytes: 1 }];
  assert.deepEqual(piecesFor(p, 100, 160).map((x) => x.k), [0]);
  assert.deepEqual(piecesFor(p, 1780, 1830).map((x) => x.k), [0, 1]);
  assert.equal(soundTimeoutMs(2 * 3600), 20 * 60_000);
  assert.equal(soundTimeoutMs(8 * 3600), 48 * 60_000);
  const a = inputArgs({ video: "s.webm", audio: "/t/snd-1-1.mp4", audioOffset: 1800.001, proxy: null, width: 0, height: 0, fps: null, offset: 1999.4 }, 2000, 30);
  assert.deepEqual(a.slice(0, 8), ["-ss", "0.600", "-i", "s.webm", "-ss", "199.999", "-i", "/t/snd-1-1.mp4"]);
  const c = inputArgs({ video: "s.webm", audio: "/t/snd-1.ffconcat", audioOffset: 0, proxy: "http://p", width: 0, height: 0, fps: null, offset: 1785 }, 1790, 30);
  const i = c.indexOf("1790.000") - 1;
  assert.deepEqual(c.slice(i, i + 8), ["-ss", "1790.000", "-f", "concat", "-safe", "0", "-i", "/t/snd-1.ffconcat"], "an ffconcat list is one track, never through the proxy");
});

// ---------------------------------------------------------------------------------------------------
// The quote and the price
// ---------------------------------------------------------------------------------------------------
const metaOf = (seconds: number) => async () => ({ id: "G36NRLWdjzE", url: URL4, title: "A long stream", channel: "C", description: "", seconds, thumbnail_url: null, chapters: [], replay: [] });
test("long clips: reading a YouTube video never costs more than 350 credits (2 a minute to 175 minutes), up to 24 hours; uploads and the switch off stop at 3 hours", async () => {
  for (const [s, want] of [[3600, 120], [175 * 60, 350], [3 * 3600, 350], [13844, 350], [12 * 3600, 350], [24 * 3600, 350]] as const) {
    const q = await quoteClips({ env: ENV, meta: metaOf(s) } as any, PLANS, null, { url: URL4, count: 10 });
    assert.equal(q.options.price.analysis, want, `${s} s`);
    assert.equal(q.options.long, s > 3 * 3600 ? true : undefined);
    assert.equal(q.credits, want + 10 * q.options.price.per_clip);
  }
  const qOff = await quoteClips({ env: { ...ENV, STUDIO_CLIPS_LEAN: "off" }, meta: metaOf(5 * 3600) } as any, PLANS, null, { url: URL4, count: 10 });
  assert.equal(qOff.options.lean, true, "a long video is always lean, the safety switch paused or not");
  await assert.rejects(quoteClips({ env: ENV, meta: metaOf(24 * 3600 + 60) } as any, PLANS, null, { url: URL4 }), /That video is 24 h 1 min; Clips takes up to 24 hours/);
  await assert.rejects(quoteClips({ env: { ...ENV, STUDIO_CLIPS_LONG: "off" }, meta: metaOf(4 * 3600) } as any, PLANS, null, { url: URL4 }), /That video is 240 minutes; Clips takes up to 3 hours/);
  await assert.rejects(quoteClips({ env: { ...ENV, STUDIO_YT_PROXY: "" }, meta: metaOf(4 * 3600) } as any, PLANS, null, { url: URL4 }), /Clips takes up to 3 hours/);
  await assert.rejects(quoteClips({ env: ENV } as any, PLANS, { id: "a", kind: "video", probe: { duration: 4 * 3600 } }, {}), /an uploaded video can be up to 3 hours \(a YouTube link can be up to 24\)/);
  await assert.rejects(quoteClips({ env: ENV, meta: metaOf(4 * 3600) } as any, PLANS, null, { url: URL4, language: "es" }), /dubbed voice track can be used for videos up to 3 hours/);
});

test("long clips: the switch: unset, nobody gets the long path or the 350 cap (exactly as before); a list opens it to those accounts only", async () => {
  const closed = { ...ENV, STUDIO_CLIPS_LONG: "" }, OWNER = "0wner000-0000-4000-8000-000000000000";
  await assert.rejects(quoteClips({ env: closed, meta: metaOf(13844) } as any, PLANS, null, { url: URL4 }), /That video is 231 minutes; Clips takes up to 3 hours/);
  assert.equal((await quoteClips({ env: closed, meta: metaOf(3 * 3600) } as any, PLANS, null, { url: URL4, count: 10 })).options.price.analysis, 360, "3 hours priced by the minute, as before");
  const listed = { ...ENV, STUDIO_CLIPS_LONG: `someone-else, ${OWNER}` };
  const mine = await quoteClips({ env: listed, meta: metaOf(13844), userId: OWNER } as any, PLANS, null, { url: URL4, count: 10 });
  assert.equal(mine.options.long, true); assert.equal(mine.options.price.analysis, 350);
  await assert.rejects(quoteClips({ env: listed, meta: metaOf(13844), userId: "a-customer" } as any, PLANS, null, { url: URL4 }), /231 minutes; Clips takes up to 3 hours/);
  assert.equal((await quoteClips({ env: listed, meta: metaOf(3 * 3600), userId: "a-customer" } as any, PLANS, null, { url: URL4, count: 10 })).options.price.analysis, 360);
  // testing: the listed account can send a shorter link down the long path; nobody else, and never once open to everyone
  const early = { ...listed, STUDIO_CLIPS_LONG_AFTER: "600" };
  assert.equal((await quoteClips({ env: early, meta: metaOf(7200), userId: OWNER } as any, PLANS, null, { url: URL4, count: 10 })).options.long, true);
  assert.equal((await quoteClips({ env: early, meta: metaOf(7200), userId: "a-customer" } as any, PLANS, null, { url: URL4, count: 10 })).options.long, undefined);
  assert.equal((await quoteClips({ env: { ...ENV, STUDIO_CLIPS_LONG_AFTER: "600" }, meta: metaOf(7200), userId: "a-customer" } as any, PLANS, null, { url: URL4, count: 10 })).options.long, undefined);
});

test("long clips: our cost of reading stays far under 350 credits at the cheapest credit (the 50 % floor) at any length", () => {
  const floor = creditValueFloor(PLANS);
  for (const h of [3.5, 8, 8.5, 12, 24]) {
    const usd = longReadUsd(h * 3600, { STUDIO_YT_PROXY: "http://p", STUDIO_YT_PROXY_USD_PER_GB: "6.25" });
    assert.ok(usd < 350 * floor * 0.5, `${h} h: $${usd.toFixed(2)} against $${(350 * floor).toFixed(2)}`);
  }
  assert.equal(clipsPrice(PLANS, { seconds: 24 * 3600, platform: "youtube", length: "standard", env: { ...ENV, STUDIO_YT_PROXY_USD_PER_GB: "6.25" } }).analysis, 350);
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
const JOB_ID = "11111111-2222-4333-8444-555555555555";
const JOB = (seconds: number, extra: any = {}) => ({ id: JOB_ID, user_id: U, lease_token: "tok", asset_id: null, credits_reserved: 2000, progress: {}, attempts: 1,
  options: { collection_id: "col1", length: "standard", format: "vertical", price: { analysis: 350, per_clip: 6, lite: 300 }, count: 4, platform: "youtube", url: URL4, seconds, long: true, lean: true }, ...extra });
// captions: a word every 2 s, a thought every 9 words, a laugh every ~20 minutes
const captionsJson = (seconds: number) => ({ events: Array.from({ length: Math.floor(seconds / 18) }, (_, i) => ({ tStartMs: i * 18000, dDurationMs: 18000, segs: Array.from({ length: 9 }, (_, n) => ({ utf8: ` c${i}w${n}${n === 8 ? "." : ""}${n === 4 && i % 67 === 0 ? " [laughter]" : ""}`, tOffsetMs: n * 2000 })) })) });
function longDeps(seconds: number, o: { failSection?: boolean } = {}) {
  const seen = { sound: 0, captions: 0, scan: 0, decide: 0, scribe_s: 0, sections: 0, cuts: [] as any[], download: 0 };
  const PIECES = Array.from({ length: Math.ceil(seconds / 1800) }, (_, k) => ({ start: k * 1800 + (k ? 0.001 : 0), end: Math.min(seconds, (k + 1) * 1800 + 0.001) }));
  const deps: any = {
    env: ENV, plans: PLANS, log: () => {}, meta: metaOf(seconds), soundWaits: [1, 1, 1, 1], captionWaits: [1, 1, 1], tmpUsed: async () => 0,
    download: async () => { seen.download++; throw new Error("a long run never fetches the whole video"); },
    captions: async (_u: string, target: string) => { seen.captions++; const f = `${target}.en-orig.json3`; await writeFile(f, JSON.stringify(captionsJson(seconds))); return f; },
    sound: async (_u: string, t: string) => { seen.sound++; await writeFile(`${t}.webm`, Buffer.alloc(1000)); return `${t}.webm`; },
    split: async (_f: string, out: string) => { const { mkdir } = await import("node:fs/promises"); await mkdir(out, { recursive: true }); return Promise.all(PIECES.map(async (p, k) => { const f = join(out, `p${k}.mp4`); await writeFile(f, `piece ${k}`); return { file: f, ...p }; })); },
    section: async (_u: string, a: number, _b: number, t: string) => { seen.sections++; if (o.failSection && seen.sections % 3 === 0) throw new Error("YouTube took too long"); await writeFile(`${t}.webm`, `section ${a}`); return { file: `${t}.webm`, t0: a - 0.4 }; },
    probe: async () => ({ start: 0, seconds: 400, audio: true }),
    // ffmpeg stands in: the mp3 sent to Scribe says how long it is
    longFfmpeg: async (args: string[]) => { const t = args.indexOf("-t"); await writeFile(args[args.length - 1], t >= 0 ? String(args[t + 1]) : "copy"); return ""; },
    loudness: async () => Array.from({ length: 1800 }, (_, i) => (i === 900 ? -5 : -30)),
    words: async (audio: Buffer) => { const len = Number(String(audio)) || 300; seen.scribe_s += len; return { words: Array.from({ length: Math.floor(len / 2) }, (_, i) => ({ text: i % 9 === 8 ? `s${i}.` : `s${i}`, start: i * 2, end: i * 2 + 1.5, speaker: "speaker_0" })), events: [], language: "eng" }; },
    scan: async (x: any) => { seen.scan++; const l = x.lines; return l.length > 60 ? [10, 40].map((n) => ({ start_line: l[n].i, end_line: l[n + 1].i, title: "t", hook: "h", why: "w", score: 70 + n / 2, tags: [] })) : []; },
    choose: async (x: any) => { seen.decide++; const l = x.lines; return l.length > 12 ? [{ start_line: l[4].i, end_line: l[5].i, title: "t", hook: "h", why: "w", score: 75 + (seen.decide % 15), tags: [] }] : []; },
    stretch: async (_u: string, a: number, _b: number, t: string) => { await writeFile(`${t}.webm`, "vp9"); return { file: `${t}.webm`, t0: a - 0.4 }; },
    cut: async (ctx: any, m: any) => { seen.cuts.push({ rank: m.rank, start: m.start, end: m.end, audio: ctx.src.audio, audioOffset: ctx.src.audioOffset, text: String(await readFile(ctx.src.audio)) }); return { asset_id: `clip${m.rank}`, bytes: 1e6, seconds: m.end - m.start }; },
  };
  return { deps, seen };
}
const newSb = () => { const sb = fakeSb(); sb.t.studio_collections.push({ id: "col1", user_id: U, status: "processing" }); return sb; };

test("long clips, 4.3 hours: captions skimmed, the sound once (for loudness and the cut), only the candidates heard, picks decided on them; never the whole video; nothing left behind", async () => {
  const S = 4 * 3600 + 1000, sb = newSb();
  const { deps, seen } = longDeps(S);
  assert.equal(await runClipsJob(sb, deps, JOB(S) as any), "done");
  assert.equal(seen.download, 0, "never the whole video");
  assert.equal(seen.captions, 1); assert.equal(seen.sound, 1);
  assert.ok(seen.scan >= 6, "the captions skimmed window by window");
  assert.ok(seen.scribe_s > 0 && seen.scribe_s <= LONG.heard_budget_seconds + 60, `Scribe heard only the candidates (${seen.scribe_s} s of ${S})`);
  assert.equal(seen.sections, 0, "under 8 hours the regions come from the kept sound");
  assert.equal(seen.cuts.length, 4);
  for (const c of seen.cuts) assert.ok(c.text.startsWith("piece ") || c.audio.endsWith(".ffconcat"), "each clip's sound from the kept pieces");
  assert.equal([...sb.files.keys()].filter((k) => k.includes("cache/clips-sound/")).length, 0, "the kept sound is gone once the run settles");
  const done = sb.calls.find((c: any) => c.fn === "studio_complete");
  assert.ok(done.args.p_credits_charged <= 350 + 4 * 6);
});

test("long clips, 11 hours: no whole sound; each region's sound fetched on its own, kept, and laid under its clips; a region that cannot be fetched is skipped", async () => {
  const S = 11 * 3600, sb = newSb();
  const { deps, seen } = longDeps(S, { failSection: true });
  deps.sound = async () => { throw new Error("over 8 hours the whole sound is never fetched"); };
  assert.equal(await runClipsJob(sb, deps, JOB(S) as any), "done");
  assert.ok(seen.sections > 0);
  assert.ok(seen.cuts.length > 0 && seen.cuts.every((c) => c.text.startsWith("copy")), "the clip's sound is its region's kept sound");
  assert.ok(seen.cuts.every((c) => c.audioOffset != null && c.start - c.audioOffset >= 0 && c.start - c.audioOffset < 400), "seeked inside the region");
});

test("long clips: a restart pays for nothing again (captions, sound, loudness, scan and regions kept); a video with no captions is refused, nothing charged", async () => {
  const S = 4 * 3600 + 1000, sb = newSb();
  let mid: Map<string, Buffer> | null = null;
  const first = longDeps(S);
  const cut0 = first.deps.cut; first.deps.cut = async (ctx: any, m: any) => { mid ??= new Map(ctx.sb.files); return cut0(ctx, m); };
  await runClipsJob(sb, first.deps, JOB(S) as any);
  const sb2 = newSb();
  for (const [k, v] of mid!) if (!k.endsWith("plan.txt") && !k.endsWith("picks.json")) sb2.files.set(k, v);
  const again = longDeps(S);
  assert.equal(await runClipsJob(sb2, again.deps, JOB(S, { attempts: 2 }) as any), "done");
  assert.deepEqual([again.seen.captions, again.seen.sound, again.seen.scan, again.seen.scribe_s], [0, 0, 0, 0], "nothing fetched, skimmed or heard again");
  assert.ok(again.seen.decide > 0, "only the decision (its picks were not kept yet) runs again");
  const sb3 = newSb(), none = longDeps(S);
  none.deps.captions = async () => null;
  assert.equal(await runClipsJob(sb3, none.deps, JOB(S) as any), "clips_no_captions");
  assert.equal(none.seen.sound + none.seen.scan + none.seen.scribe_s, 0, "nothing else fetched or paid for");
  assert.ok(!sb3.calls.some((c: any) => c.fn === "studio_complete"));
  assert.match(sb3.t.studio_collections[0].note, /no captions, so Clips can only take up to 3 hours/);
});

test("long clips: no captions: up to 8 hours its sound is written down by Groq and the run goes on; over 8 hours its most-replayed parts and samples are heard", async () => {
  const S = 4 * 3600 + 1000, sb = newSb(), { deps, seen } = longDeps(S);
  deps.env = { ...deps.env, GROQ_API_KEY: "g" };
  deps.captions = async () => null;
  let groq = 0;
  deps.groq = async () => { groq++; return { words: Array.from({ length: 900 }, (_, i) => ({ text: i % 9 === 8 ? `g${i}.` : `g${i}`, start: i * 2, end: i * 2 + 1.5, speaker: null })) }; };
  assert.equal(await runClipsJob(sb, deps, JOB(S) as any), "done");
  assert.equal(groq, Math.ceil(S / 1800), "each piece of the sound written down once");
  assert.ok(seen.scan > 0 && seen.scribe_s > 0 && seen.cuts.length === 4, "then skimmed, the candidates heard and cut as usual");
  // over 8 hours: never the whole sound; the most-replayed parts and samples across it are heard, at the same price, and the run says so
  const sb2 = newSb(), long = longDeps(11 * 3600);
  long.deps.env = { ...long.deps.env, GROQ_API_KEY: "g" }; long.deps.captions = async () => null;
  long.deps.sound = async () => { throw new Error("never the whole sound"); };
  long.deps.meta = async () => ({ ...(await metaOf(11 * 3600)()), replay: [{ start: 20000, end: 20400, score: 0.9 }] });
  assert.equal(await runClipsJob(sb2, long.deps, JOB(11 * 3600) as any), "done");
  assert.equal(long.seen.scan, 0, "nothing to skim");
  assert.ok(long.seen.sections > 0 && long.seen.sections <= Math.ceil(LONG.heard_budget_seconds / 180) + 2, `only the sampled stretches fetched and heard (${long.seen.sections})`);
  assert.ok(long.seen.cuts.length > 0);
  assert.match(sb2.t.studio_collections[0].note, /no captions, so we listened to its most-replayed parts and samples across it/);
  assert.ok(sb2.calls.find((c: any) => c.fn === "studio_complete").args.p_credits_charged <= 350 + 4 * 6, "the same price");
});

test("long clips: samples for a long video without captions: the heatmap's peaks first, then stretches spread evenly, within the budget", () => {
  const c = sampleCands(12 * 3600, [{ start: 0, end: 400, score: 1 }, { start: 30000, end: 30400, score: 0.8 }, { start: 9000, end: 9400, score: 0.1 }]);
  assert.deepEqual(c.filter((x) => x.from === "heat").map((x) => x.start), [30000], "the opening and weak peaks are left out");
  const grid = c.filter((x) => x.from === "grid");
  assert.ok(grid.length >= 10 && grid[0].start < 3600 && grid[grid.length - 1].start > 10 * 3600, "spread over the whole video");
  const r = regionsFrom(c, { budget: LONG.heard_budget_seconds, pad: LONG.region_pad, max: LONG.region_max, duration: 12 * 3600 });
  assert.ok(r.reduce((a, x) => a + (x.end - x.start), 0) <= LONG.heard_budget_seconds + 15);
  assert.ok(r.some((x) => x.start <= 30000 && x.end > 30000) && r.some((x) => x.start < 30400 && x.end >= 30400), "the most-replayed stretch is heard (in two overlapping parts)");
});

test("long clips: YouTube refusing its captions every try: the backup transcript stands in and the run goes on", async () => {
  const S = 4 * 3600 + 1000, sb = newSb(), { deps, seen } = longDeps(S);
  const { LinkError } = await import("../src/studio-youtube.js");
  let tries = 0;
  deps.captions = async () => { tries++; throw new LinkError("link_blocked", "Sign in to confirm you're not a bot"); };
  deps.transcript = async () => Array.from({ length: Math.floor(S / 18) }, (_, i) => ({ start: i * 18, end: i * 18 + 18, text: `line ${i} with nine words here and there now.` }));
  assert.equal(await runClipsJob(sb, deps, JOB(S) as any), "done");
  assert.equal(tries, 4, "four tries on fresh sessions first");
  assert.ok(seen.scan > 0 && seen.cuts.length === 4);
  const sb2 = newSb(), d2 = longDeps(S);
  d2.deps.captions = deps.captions; d2.deps.transcript = async () => null;
  assert.equal(await runClipsJob(sb2, d2.deps, JOB(S) as any), "clips_youtube_refused", "no backup either: another attempt later, nothing charged");
});

test("long clips: a video whose skim finds nothing (hours of music) ends as 'nothing stands out', nothing heard or charged", async () => {
  const S = 4 * 3600 + 1000, sb = newSb(), { deps, seen } = longDeps(S);
  deps.scan = async () => []; deps.loudness = async () => Array.from({ length: 1800 }, () => -30);
  deps.captions = async (_u: string, target: string) => { const f = `${target}.en-orig.json3`; await writeFile(f, JSON.stringify({ events: [{ tStartMs: 0, segs: [{ utf8: "[music]" }] }, { tStartMs: 5000, segs: [{ utf8: "la la" }] }] })); return f; };
  assert.equal(await runClipsJob(sb, deps, JOB(S) as any), "clips_none_found");
  assert.equal(seen.scribe_s, 0);
  assert.ok(!sb.calls.some((c: any) => c.fn === "studio_complete"));
});

test("long clips: the sweep removes the sound a dead run left behind, never a running run's", async () => {
  const sb = fakeSb();
  const live = "aaaaaaaa-0000-4000-8000-000000000001", dead = "aaaaaaaa-0000-4000-8000-000000000002", gone = "aaaaaaaa-0000-4000-8000-000000000003";
  sb.t.studio_jobs.push({ id: live, status: "running" }, { id: dead, status: "failed" });
  for (const id of [live, dead, gone]) { sb.files.set(`studio-outputs/cache/clips-sound/${id}/0.mp4`, Buffer.from("x")); sb.files.set(`studio-outputs/cache/clips-sound/${id}/manifest.json`, Buffer.from("{}")); }
  assert.equal(await sweepLongSound(sb, () => undefined), 2);
  assert.deepEqual([...sb.files.keys()].map((k) => k.split("/")[3]).sort(), [live, live]);
});

// ---------------------------------------------------------------------------------------------------
// The real media steps (ffmpeg on this machine)
// ---------------------------------------------------------------------------------------------------
const hasFfmpeg = spawnSync("ffmpeg", ["-hide_banner", "-encoders"], { encoding: "utf8" }).stdout?.includes("libopus");
test("long clips (ffmpeg): the sound splits into pieces at their exact starts, and a clip across a seam keeps its timing", { skip: !hasFfmpeg && "ffmpeg with libopus is not installed" }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "long-test-"));
  try {
    const src = join(dir, "sound.webm");
    await plainFfmpeg(["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=1000:sample_rate=48000:duration=150", "-af", "volume='if(between(t,59.5,59.6)+between(t,61,61.1),1,0)':eval=frame", "-c:a", "libopus", "-b:a", "48k", src]);
    const parts = await splitSoundWith(plainFfmpeg)(src, join(dir, "pieces"), 60);
    assert.equal(parts.length, 3);
    assert.ok(Math.abs(parts[1].start - 60) < 0.05 && Math.abs(parts[2].start - 120) < 0.05);
    const toneAt = (file: string, extra: string[] = []) => { const r = spawnSync("ffmpeg", ["-v", "error", ...extra, "-i", file, "-ac", "1", "-ar", "16000", "-f", "s16le", "-"], { maxBuffer: 1e8 }); const b = r.stdout as Buffer; for (let i = 0; i + 1 < b.length; i += 2) if (Math.abs(b.readInt16LE(i)) > 3000) return i / 2 / 16000; return -1; };
    const sbLike: any = { storage: { from: () => ({ download: async (k: string) => ({ data: new Blob([new Uint8Array(await readFile(parts[Number(k.split("/").pop()!.replace(".mp4", ""))].file))]), error: null }) }) } };
    const pieces = parts.map((p, k) => ({ k, start: p.start, end: p.end, bytes: 0 }));
    const snd = await longClipSound({ sb: sbLike, job: { id: "j", user_id: U } }, pieces, 57, 64, dir, "7");
    assert.ok(snd.audio.endsWith(".ffconcat") && snd.offset === pieces[0].start);
    const args = inputArgs({ video: "unused", audio: snd.audio, audioOffset: snd.offset, proxy: null, width: 0, height: 0, fps: null, offset: 0 }, 58, 5);
    const t1 = toneAt(snd.audio, args.slice(4, args.indexOf(snd.audio) - 1));
    assert.ok(Math.abs(t1 - 1.5) < 0.03, `the first tone 1.5 s into the clip (${t1})`);
    const later = toneAt(snd.audio, ["-ss", String(60.5 - snd.offset), "-f", "concat", "-safe", "0"]);
    assert.ok(Math.abs(later - 0.5) < 0.03, `past the seam, still in time (${later})`);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("captions are asked one track at a time: the video's language's -orig first, never every dubbed track at once (429s, Dec 3 2026)", () => {
  assert.deepEqual(captionsAsks("en").map((a) => a.langs), ["^en-orig$", "^en$"]);
  assert.deepEqual(captionsAsks("es").map((a) => a.langs), ["^es-orig$", "^es$", "^en-orig$", "^en$"]);
  assert.deepEqual(captionsAsks("en-US").map((a) => a.langs), ["^en-US-orig$", "^en-US$", "^en-orig$", "^en$"]);
  assert.deepEqual(captionsAsks("zh-Hans").map((a) => a.langs), ["^zh-Hans-orig$", "^zh-Hans$", "^zh-orig$", "^zh$", "^en-orig$", "^en$"]);
  // unknown language: English, then any original track as the last resort
  assert.deepEqual(captionsAsks(null).map((a) => a.langs), ["^en-orig$", "^en$", ".*-orig"]);
  assert.deepEqual(captionsAsks("not a language; rm").map((a) => a.langs), ["^en-orig$", "^en$", ".*-orig"]);
  // -orig tracks are automatic only; a language's own track may be written (yt-dlp prefers it) or automatic
  for (const a of captionsAsks("de")) assert.equal(a.written, !a.langs.endsWith("-orig$"));
});

test("long clips: the words of overlapping heard parts are kept once, cut at the overlap's longest pause (\"You You know, know\", Dec 3 2026)", () => {
  const w = (text: string, start: number, end = start + 0.3) => ({ text, start, end }) as any;
  // part A 1000-1375 and part B 1360-1700 (a 15 s overlap); both heard "you know the memes" around 1362-1366, pause at 1364
  const A = { start: 1000, end: 1375, words: [w("before", 1350), w("you", 1362), w("know", 1362.4), w("the", 1365), w("memes", 1365.4), w("tail", 1372)] };
  const B = { start: 1360, end: 1700, words: [w("you", 1362.02), w("know", 1362.41), w("the", 1365.01), w("memes", 1365.42), w("tail", 1372.03), w("after", 1400)] };
  const C = { start: 2000, end: 2100, words: [w("later", 2050)] };
  const got = joinRegionWords([B, C, A]).map((x: any) => x.text);
  assert.deepEqual(got, ["before", "you", "know", "the", "memes", "tail", "after", "later"]);
  // no overlap: every word stays
  assert.deepEqual(joinRegionWords([{ start: 0, end: 10, words: [w("a", 1)] }, { start: 20, end: 30, words: [w("b", 21)] }]).map((x: any) => x.text), ["a", "b"]);
  // an overlap with no words in it: cut at its middle, nothing lost
  assert.deepEqual(joinRegionWords([{ start: 0, end: 30, words: [w("a", 5)] }, { start: 15, end: 40, words: [w("b", 35)] }]).map((x: any) => x.text), ["a", "b"]);
});

test("long clips: at most two long runs read at once (STUDIO_CLIPS_LONG_MAX_READS); a third waits, says so, then goes", async () => {
  assert.equal(longReads({}), 2); assert.equal(longReads({ STUDIO_CLIPS_LONG_MAX_READS: "1" }), 1); assert.equal(longReads({ STUDIO_CLIPS_LONG_MAX_READS: "50" }), 8);
  resetLongReadGate();
  const g = longReadGate({});
  const order: string[] = [], told: string[] = [];
  let release: Array<() => void> = [];
  const work = (name: string) => () => new Promise<void>((ok) => { order.push(`start ${name}`); release.push(() => { order.push(`end ${name}`); ok(); }); });
  const a = g.run(work("a"), () => { told.push("a"); }, { book: false });
  const b = g.run(work("b"), () => { told.push("b"); }, { book: false });
  const c = g.run(work("c"), () => { told.push("c"); }, { book: false });
  await new Promise((ok) => setTimeout(ok, 10));
  assert.deepEqual(order, ["start a", "start b"]);
  assert.deepEqual(told, ["c"], "only the third is told to wait");
  assert.equal(g.queued, 1, "one waiting (the claim loop does not count it against the run limit)");
  release.shift()!();
  await a; await new Promise((ok) => setTimeout(ok, 10));
  assert.deepEqual(order, ["start a", "start b", "end a", "start c"]);
  release.shift()!(); release.shift()!(); await Promise.all([b, c]);
  assert.equal(g.queued, 0); assert.equal(g.busy, 0);
  resetLongReadGate();
});
