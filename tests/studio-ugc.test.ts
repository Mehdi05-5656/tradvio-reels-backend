import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import opentype from "opentype.js";
import { toolsEnabled } from "../src/studio.js";
import { resetCutGate } from "../src/studio-capacity.js";
import { assFilter, fontsDir, serverMeasure } from "../src/studio-caption-video.js";
import type { AddressInfo } from "node:net";
import express from "express";
import { closeness, hookCheck, quoteUgc, registerUgc, runUgcJob, takeStrip, ugcCredits, UgcError, UGC_LIMITS } from "../src/studio-ugc.js";
import { bodySeconds, UGC_TEMPLATES, ugcTemplate } from "../src/studio-ugc-templates.js";
import { composeArgs, composeGraph, cropFor, frameEdge, layLabel, LABEL, textAss, UGC_FONTS } from "../src/ugc-compose.js";
import { chirp, countin, guideLeak, lineUp, SYNC_RATE } from "../src/ugc-sync.js";

const U = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", HOOK = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", BODY = "cccccccc-cccc-4ccc-8ccc-cccccccccccc", J = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const ON = { STUDIO_UGC_ENABLED: "true" }, OPEN = { ...ON, STUDIO_UGC_OPEN: "true" };
const TPL = ugcTemplate("clipping_stopwatch")!;
const BODY_S = bodySeconds(TPL);

// a take as a phone hears it: room noise, the guide's sounds (quiet) placed so the body starts at `bodyAt`, a "voice" in the body
function take(bodyAt: number, o: { guide?: boolean; gain?: number; noise?: number; stretch?: number; tail?: number } = {}): Float64Array {
  const sr = SYNC_RATE, total = bodyAt + BODY_S + (o.tail ?? 3), x = new Float64Array(Math.floor(total * sr));
  let seed = 7; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 - 0.5; };
  for (let i = 0; i < x.length; i++) x[i] = rnd() * 2 * (o.noise ?? 0.004);
  const add = (at: number, s: Float64Array, g: number) => { const i0 = Math.floor(at * sr); for (let i = 0; i < s.length && i0 + i < x.length; i++) if (i0 + i >= 0) x[i0 + i] += s[i] * g; };
  const k = o.stretch ?? 1, g = o.gain ?? 0.2;
  if (o.guide !== false) { add(bodyAt - TPL.guide.countin_s * k, countin(sr, TPL.guide.countin_s), g); add(bodyAt + (BODY_S + TPL.guide.end_marker_after_s) * k, chirp(sr, false), g); }
  for (let i = Math.floor(bodyAt * sr); i < Math.floor((bodyAt + BODY_S) * sr); i++) x[i] += 0.1 * Math.sin((2 * Math.PI * 180 * i) / sr) * (Math.floor(i / 4000) % 2);
  return x;
}

test("switches: off by default; admins only until the open switch; the tool list says open only when both are on", async () => {
  assert.equal((toolsEnabled({}) as any).ugc_video, false); assert.equal((toolsEnabled({}) as any).ugc_on, false);
  assert.equal((toolsEnabled(ON) as any).ugc_on, true); assert.equal((toolsEnabled(ON) as any).ugc_video, false);
  assert.equal((toolsEnabled(OPEN) as any).ugc_video, true);
  const { sb } = fakeSb();
  const code = async (env: any, who: any) => { try { await quoteUgc(sb, { env, sound: async () => take(8) }, U, opts(), who); } catch (e: any) { return e instanceof UgcError ? `${e.code}:${e.status}` : `other:${e?.message}`; } return "ok"; };
  assert.equal(await code({}, { owner: true }), "ugc_off:503");
  assert.equal(await code(ON, {}), "ugc_off:403");
  assert.equal(await code(ON, { owner: true }), "ok");
  assert.equal(await code(OPEN, {}), "ok");
});

test("line-up by sound: the body's start is found to the millisecond, quiet or loud; a take without the guide is refused", () => {
  for (const [at, o] of [[11.37, {}], [6.125, { gain: 0.05, noise: 0.01 }], [23.9, { gain: 0.03, noise: 0.012 }]] as Array<[number, any]>) {
    const r = lineUp(take(at, o), TPL.guide, BODY_S);
    assert.equal(r.ok, true, JSON.stringify(r));
    if (r.ok) { assert.ok(Math.abs(r.body_start_s - at) < 0.002, `${at}: found ${r.body_start_s}`); assert.ok(Math.abs(r.rate - 1) < 0.0002); assert.ok(r.match > 2 * r.next_best); }
  }
  // no countdown before the guide (owner, Dec 7 2026): they press record, take their time to sit, then press Start, and
  // the beeps come a second later. 40 s of setting up before them, with typing noise, still lands on the millisecond.
  const late = lineUp(take(45.3, { noise: 0.01 }), TPL.guide, BODY_S);
  assert.equal(late.ok, true, JSON.stringify(late)); if (late.ok) assert.ok(Math.abs(late.body_start_s - 45.3) < 0.002, String(late.body_start_s));
  const none: any = lineUp(take(9, { guide: false }), TPL.guide, BODY_S);
  assert.equal(none.ok, false); assert.equal(none.code, "ugc_guide_not_heard");
  const cut: any = lineUp(take(9).subarray(0, Math.floor((9 + BODY_S - 2) * SYNC_RATE)), TPL.guide, BODY_S);
  assert.equal(cut.code, "ugc_end_missing", "the recording stopped before DONE");
  const slow: any = lineUp(take(9, { stretch: 1.03, tail: 5 }), TPL.guide, BODY_S);
  assert.equal(slow.ok, false, "a guide that was paused or skipped is not lined up on");
  assert.equal(lineUp(new Float64Array(100), TPL.guide, BODY_S).ok, false);
});

test("clock drift between the two devices is measured and the start still lands", () => {
  const r: any = lineUp(take(8.5, { stretch: 0.999 }), TPL.guide, BODY_S);
  assert.equal(r.ok, true); assert.ok(Math.abs(r.rate - 0.999) < 0.0002, String(r.rate)); assert.ok(Math.abs(r.body_start_s - 8.5) < 0.002);
});

test("a finished video carries none of the guide's sounds: the check passes a clean body and catches a leaked marker", () => {
  const clean = take(0, { guide: false, tail: 0 });
  assert.equal(guideLeak(clean).ok, true);
  assert.equal(guideLeak(take(5)).ok, false, "a take with the count-in still in it");
});

test("the hook is the creator's own: reference hooks and near-copies are refused, own lines pass, the last three cannot repeat", () => {
  const refs = TPL.reference_hooks;
  for (const r of refs) assert.equal(hookCheck(r, refs).ok, false, r);
  assert.equal(hookCheck("How I make $5k-10k a month clipping streamers", refs).ok, false);
  assert.equal(hookCheck("I quit my job to clip streamers and this is day 40", refs).ok, true);
  assert.equal(hookCheck("My roommate thinks clipping streams is fake so I timed it", refs).ok, true);
  assert.equal(hookCheck("clip it", refs).ok, false);
  const mine = "My roommate thinks clipping is fake so I timed it";
  assert.equal(hookCheck(mine, refs, [mine]).ok, false);
  assert.equal(hookCheck(mine, refs, ["a", "b", "c", mine]).ok, true);
  assert.match(hookCheck(mine, refs, ["one two three x", "four five six x", "seven eight nine x", mine]).note ?? "", /older hook/);
  assert.equal(closeness("How to make $5k-10k / month clipping streams", refs[0]), 1);
});

test("fonts: Geist is bundled, and its metrics are the ones the text layer sizes by", () => {
  for (const f of Object.values(UGC_FONTS)) {
    const file = join(fontsDir({}), f.file);
    assert.ok(existsSync(file), f.file);
    const ft: any = opentype.loadSync(file), os2 = ft.tables.os2;
    assert.deepEqual([ft.names.fullName.en, ft.unitsPerEm, os2.usWinAscent, os2.usWinDescent, os2.sCapHeight], [f.name, f.upem, f.asc, f.desc, f.cap], f.file);
  }
  assert.match(readFileSync(join(fontsDir({}), "LICENSES.md"), "utf8"), /Geist/);
});

test("templates: step frames rise to the body's length, one label per step, cues inside the body, guidance is advice", () => {
  for (const t of UGC_TEMPLATES) {
    const s = t.body.step_frames;
    assert.equal(s[0], 0); assert.equal(s[s.length - 1], t.body.frames);
    for (let i = 1; i < s.length; i++) assert.ok(s[i] > s[i - 1]);
    assert.equal(t.body.captions.length, s.length - 1);
    for (const c of t.cues) assert.ok(c.t >= 0 && c.t < bodySeconds(t));
    assert.ok(t.guidance.usual.length >= 3 && t.guidance.tips.length <= 5);
    assert.ok(t.reference_hooks.length >= 3);
    for (const k of Object.values(t.media)) assert.match(k, new RegExp(`^ugc/${t.id}/`));
  }
});

test("labels: sized to fit the frame; a long line shrinks, never spills", () => {
  const m = serverMeasure({});
  const one = layLabel("Step 3: Copy the video link", m, { em1: LABEL.one_em, em2: LABEL.two_em, pitch2: LABEL.two_pitch, cy1: 950, cy2: 952 });
  assert.equal(one.length, 1, "a little too wide: shrunk a little, kept on one line"); assert.ok(one[0].em <= LABEL.one_em && one[0].em > LABEL.one_em * 0.9); assert.ok(m(one[0].text, UGC_FONTS.label, one[0].em) <= LABEL.max_w + 1);
  assert.equal(LABEL.max_w, 900, "the safe width: 90 px clear on each side for TikTok and Instagram");
  const long = layLabel("Step 3: Copy the video link of the very long stream you picked", m, { em1: LABEL.one_em, em2: LABEL.two_em, pitch2: LABEL.two_pitch, cy1: 950, cy2: 952 });
  assert.equal(long.length, 2, "too wide for one line: two balanced lines"); for (const l of long) assert.ok(m(l.text, UGC_FONTS.label, l.em) <= LABEL.max_w + 1);
  const two = layLabel("5 viral clips from one stream|(comment \"CLIPS\" for the link)", m, { em1: LABEL.one_em, em2: LABEL.two_em, pitch2: LABEL.two_pitch, cy1: 950, cy2: 952 });
  assert.equal(two.length, 2); assert.ok(two[1].cy - two[0].cy > 50);
  assert.deepEqual(layLabel(" | ", m, { em1: 70, em2: 60, pitch2: 60, cy1: 0, cy2: 0 }), []);
});

test("the text layer: a valid script; every frame of the body shows exactly one stopwatch value; labels sit in their step", () => {
  const hn = 131, ass = textAss(TPL, { hook_lines: ["My roommate thinks clipping is fake", "so I timed it"], ending: "5 clips ready to post|(comment \"CLIPS\" for the link)", hook_frames: hn }, serverMeasure({}));
  assert.match(ass, /PlayResX: 1080\nPlayResY: 1920/); assert.match(ass, /Style: L,Geist SemiBold,/); assert.match(ass, /Style: T,Geist Thin,/);
  const sec = (t: string) => { const [h, m, s] = t.split(":"); return Number(h) * 3600 + Number(m) * 60 + Number(s); };
  const ev = ass.split("\n").filter((l) => l.startsWith("Dialogue:")).map((l) => { const p = l.split(","); return { t0: sec(p[1]), t1: sec(p[2]), style: p[3], x: Number(/\\pos\(([\d.]+),/.exec(l)![1]), text: l.slice(l.indexOf("}") + 1) }; });
  const at = (n: number, style: string) => ev.filter((e) => e.style === style && e.t0 <= n / 30 + 1e-9 && n / 30 < e.t1 - 1e-9);
  // the stopwatch: 8 characters at every body frame, reading the body's own time; none during the hook
  assert.equal(at(hn - 1, "T").length, 0);
  for (const n of [0, 1, 2, 29, 30, 244, 599, 600, 792]) {
    const cells = at(hn + n, "T").sort((a, b) => a.x - b.x);
    const cs = Math.round((n / 30) * 100), want = `${String(Math.floor(cs / 6000)).padStart(2, "0")}:${String(Math.floor(cs / 100) % 60).padStart(2, "0")}.${String(cs % 100).padStart(2, "0")}`;
    assert.equal(cells.map((c) => c.text).join(""), want, `body frame ${n}`);
  }
  assert.equal(at(hn + 793, "T").length, 0);
  // the hook's two lines during the hook only; each step's label inside its window; the ending replaced
  assert.deepEqual(at(0, "L").map((e) => e.text), ["My roommate thinks clipping is fake", "so I timed it"]);
  assert.deepEqual(at(hn + 200, "L").map((e) => e.text), ["Step 3: Copy the video link"]);
  assert.deepEqual(at(hn + 89, "L").map((e) => e.text), ["Step 1: Open YouTube", "& search a streamer"]);
  assert.deepEqual(at(hn + 792, "L").map((e) => e.text), ["5 clips ready to post", "(comment \"CLIPS\" for the link)"]);
  assert.ok(!ass.includes("{\\an5\\pos") || !/\}[^\n]*[{}]/.test(ass.split("[Events]")[1]), "no braces from a person's text reach the script");
  assert.ok(frameEdge(10, 30) < 10 / 30 && frameEdge(11, 30) > 10 / 30);
  // no line above the hook is fine
  assert.equal(textAss(TPL, { hook_lines: [], hook_frames: 90 }, serverMeasure({})).split("\n").filter((l) => l.startsWith("Dialogue:") && l.includes(",L,") && l.startsWith("Dialogue: 0,0:00:00.00")).length, 0);
});

test("framing: as much of the take as the slot's shape allows, centred where asked, never outside the picture", () => {
  assert.deepEqual(cropFor({ w: 1920, h: 1080 }, { w: 1080, h: 848 }), { x: 273, y: 0, w: 1374, h: 1080 });
  const up = cropFor({ w: 1080, h: 1920 }, { w: 1080, h: 848 }, { cy: 0.3 });
  assert.equal(up.w, 1080); assert.equal(up.h, 848); assert.equal(up.y, 152);
  const edge = cropFor({ w: 1920, h: 1080 }, { w: 1080, h: 848 }, { cx: 0, zoom: 2 });
  assert.equal(edge.x, 0); assert.equal(edge.h, 540);
});

const takeOf = (file: string, o: any = {}) => ({ file, size: { w: 1920, h: 1080 }, fps: 30, hasAudio: true, ...o });
test("the command: each take opened half a source frame early and read only where used; a timed body is re-clocked, picture and sound", () => {
  const r = { tpl: TPL, hook: { ...takeOf("https://x/hook.mov", { fps: 60 }), in: 1, frames: 131 }, body: { ...takeOf("https://x/body.mov"), start: 11.3782, rate: 1.000261 }, screen: "https://x/screen.mp4", assFilter: "ass=text.ass", target: "out.mp4" };
  const a = composeArgs(r), g = a[a.indexOf("-filter_complex") + 1];
  const ss = a.map((v, i) => (v === "-ss" ? Number(a[i + 1]) : null)).filter((v) => v != null) as number[];
  assert.ok(Math.abs(ss[0] - (1 - 0.5 / 60)) < 1e-3 && Math.abs(ss[1] - (11.3782 - 0.5 / 30)) < 1e-3, JSON.stringify(ss));
  assert.equal(a[a.indexOf("-frames:v") + 1], "924");
  assert.match(g, /\[1:v\]setpts=\(PTS-STARTPTS\)\/1\.000261,fps=30,crop=1374:1080:273:0,scale=1080:848/);
  assert.match(g, /asetrate=48012\.528/);
  assert.match(g, /drawbox=x=324:y=738:w=432:h=110:color=black:t=fill/);
  assert.match(g, /concat=n=2:v=1:a=0\[cat\];\[cat\]ass=text\.ass,format=yuv420p\[v\]/);
  assert.equal(a.filter((v) => v === "-reconnect").length, 3);
  assert.match(composeGraph({ ...r, hook: { ...r.hook, hasAudio: false } }), /\[3:a\]atrim=end=4\.3667,asetpts=PTS-STARTPTS\[ha\]/, "a take without sound gets silence");
});

// ------------------------------------------------------------------ the quote and the run, against a fake project
function fakeSb(o: { hook?: number; body?: number; jobs?: any[] } = {}) {
  const rpc: any[] = [], uploads: any[] = [];
  const assets: Record<string, any> = {
    [HOOK]: { id: HOOK, kind: "video", name: "hook 1.mov", object_key: `${U}/hook.mov`, status: "ready", probe: { duration: o.hook ?? 6.2, width: 1920, height: 1080 } },
    [BODY]: { id: BODY, kind: "video", name: "body 1.mov", object_key: `${U}/body.mov`, status: "ready", probe: { duration: o.body ?? 42, width: 1920, height: 1080 } },
  };
  const sb: any = {
    rpc: async (name: string, args: any) => { rpc.push({ name, args }); return { data: name === "studio_renew" ? true : { ok: true }, error: null }; },
    from: (table: string) => {
      let id = ""; const q: any = { select: () => q, eq: (k: string, v: string) => { if (k === "id") id = v; return q; }, in: () => q, order: () => q,
        limit: async () => ({ data: o.jobs ?? [], error: null }), maybeSingle: async () => ({ data: table === "studio_assets" ? assets[id] ?? null : null, error: null }) };
      return q;
    },
    storage: { from: (bucket: string) => ({
      createSignedUrl: async (key: string) => ({ data: { signedUrl: `https://signed.example/${bucket}/${key}` }, error: null }),
      download: async () => ({ data: null, error: { message: "none" } }),
      upload: async (key: string, body: Buffer, opt: any) => { uploads.push({ bucket, key, bytes: body.length, type: opt?.contentType }); return { data: {}, error: null }; },
    }) },
  };
  return { sb, rpc, uploads };
}
const opts = (o: any = {}) => ({ template: "clipping_stopwatch", hook: { asset_id: HOOK, in: 0.5, out: 4.9, ...(o.hook ?? {}) }, body: { asset_id: BODY, timed: false, start: 2, ...(o.body ?? {}) }, hook_text: o.hook_text ?? ["My roommate thinks clipping is fake", "so I timed it"], ending: o.ending });
const quoteCode = async (sb: any, deps: any, raw: any) => { try { await quoteUgc(sb, { env: OPEN, ...deps }, U, raw); } catch (e: any) { return e instanceof UgcError ? e.code : `other:${e?.message}`; } return "ok"; };

test("quote: one flat price; a free body starts where the person said; everything that could fail is refused before any credit", async () => {
  assert.equal(ugcCredits({}), 20); assert.equal(ugcCredits({ STUDIO_UGC_CREDITS: "45" }), 45); assert.equal(ugcCredits({ STUDIO_UGC_CREDITS: "x" }), 20);
  const { sb } = fakeSb();
  const q = await quoteUgc(sb, { env: OPEN }, U, opts({ ending: "5 clips ready to post|(comment \"CLIPS\" for the link)" }));
  assert.equal(q.tool, "ugc_video"); assert.equal(q.credits, 20);
  assert.equal(q.options.hook.frames, 132); assert.equal(q.options.body.start, 2); assert.equal(q.options.body.rate, 1); assert.equal(q.options.body.timed, false);
  assert.deepEqual(q.options.hook_text, ["My roommate thinks", "clipping is fake so I timed it"], "a typed break that forced the text small is re-wrapped in two balanced lines");
  // one long line: wrapped in two inside the safe width; too long to read even then: refused before any credit
  assert.deepEqual((await quoteUgc(sb, { env: OPEN }, U, opts({ hook_text: ["Nobody tells you how much you can make clipping streams"] }))).options.hook_text.length, 2);
  assert.equal(await quoteCode(sb, {}, opts({ hook_text: ["Nobody ever tells you how much money people are quietly making every single week clipping"] })), "ugc_line_too_long");
  assert.equal(q.options.ending, "5 clips ready to post|(comment \"CLIPS\" for the link)");
  assert.equal(q.options.seconds, 30.83);
  assert.equal(await quoteCode(sb, {}, opts({ hook: { in: 0, out: 0.6 } })), "ugc_hook_too_short", "under 1 s does not read");
  assert.equal(await quoteCode(fakeSb({ hook: 40 }).sb, {}, opts({ hook: { in: 0, out: 31 } })), "ugc_hook_too_long", "a hook can be up to 30 s");
  assert.equal(await quoteCode(fakeSb({ hook: 40 }).sb, {}, opts({ hook: { in: 0, out: 20 } })), "ok", "over the 7 s ideal is fine");
  // a body started by hand late in the take: the screen plays faster to fit (up to 1.5x); shorter than that is refused
  const fast = await quoteUgc(sb, { env: OPEN }, U, opts({ body: { start: 20 } }));
  assert.equal(fast.options.fit.how, "free_fast"); assert.ok(Math.abs(fast.options.fit.screen_speed - 26.433 / 22) < 0.01); assert.equal(fast.options.fit.frames, 660);
  assert.equal(await quoteCode(sb, {}, opts({ body: { start: 30 } })), "ugc_body_too_short");
  assert.equal(await quoteCode(fakeSb({ body: 12 }).sb, {}, opts({ body: { start: 0 } })), "ugc_body_too_short");
  assert.equal(await quoteCode(sb, {}, opts({ hook_text: ["How to make $5k-10k / month", "clipping streams"] })), "ugc_hook_not_own");
  const earlier = (hookAsset: string) => [{ options: { template: "clipping_stopwatch", hook: { asset_id: hookAsset }, hook_text: ["My roommate thinks clipping is fake", "so I timed it"] } }];
  assert.equal(await quoteCode(fakeSb({ jobs: earlier("ffffffff-ffff-4fff-8fff-ffffffffffff") }).sb, {}, opts()), "ugc_hook_not_own", "the line of another hook take, one of the last three");
  assert.equal(await quoteCode(fakeSb({ jobs: earlier(HOOK) }).sb, {}, opts()), "ok", "the same hook take over another body keeps its line");
  assert.equal(await quoteCode(sb, {}, { ...opts(), template: "nope" }), "ugc_no_template");
  assert.equal(await quoteCode(sb, {}, opts({ hook: { asset_id: "nope" } })), "video_not_found");
  // no line above the hook is allowed; a person's braces and control characters never reach the text layer
  assert.deepEqual((await quoteUgc(sb, { env: OPEN }, U, opts({ hook_text: [] }))).options.hook_text, []);
  assert.deepEqual((await quoteUgc(sb, { env: OPEN }, U, opts({ hook_text: ["my {\\fs200}own line here"] }))).options.hook_text, ["my fs200 own line here"]);
  assert.equal(await quoteCode(sb, {}, opts({ hook_text: ["my own line", "x".repeat(200)] })), "ugc_line_too_long", "too long is said, never cut off silently");
  // the whole take when no end is given, up to the template's longest hook
  assert.equal((await quoteUgc(sb, { env: OPEN }, U, opts({ hook: { in: 0, out: undefined } }))).options.hook.frames, 186);
});

test("quote, a timed body: lined up by its sound; refused before any credit when the guide is not heard; the read is kept", async () => {
  const { sb, uploads } = fakeSb();
  const q = await quoteUgc(sb, { env: OPEN, sound: async () => take(11.37) }, U, opts({ body: { timed: true } }));
  assert.equal(q.options.body.timed, true); assert.ok(Math.abs(q.options.body.start - 11.37) < 0.002); assert.ok(q.options.body.match > 0.25);
  assert.equal(uploads.length, 1); assert.match(uploads[0].key, new RegExp(`^${U}/ugc/${BODY}\\.clipping_stopwatch\\.body\\.txt$`)); assert.equal(uploads[0].type, "text/plain");
  // no guide in the take: a free take from where the person is set up (nothing refused)
  const free = await quoteUgc(fakeSb().sb, { env: OPEN, sound: async () => take(9, { guide: false }), span: async () => ({ from: 1.5, to: 41, how: "seen" as const }) }, U, opts({ body: { timed: true } }));
  assert.equal(free.options.body.timed, false); assert.equal(free.options.body.start, 1.5); assert.equal(free.options.fit.how, "free");
  // started late: only the closing sweep is there; the video starts where they came in
  const late = await quoteUgc(fakeSb().sb, { env: OPEN, sound: async () => take(11.37).subarray(Math.floor(17.37 * 16000)), span: async () => ({ from: 0.2, to: 23, how: "whole" as const }) }, U, opts({ body: { timed: true } }));
  assert.equal(late.options.fit.how, "synced_part"); assert.ok(Math.abs(late.options.fit.screen_from - 6.2) < 0.05, String(late.options.fit.screen_from)); assert.match(late.options.fit.note, /you came in 6\.2 s into the screen/); assert.ok(Math.abs(late.options.body.start - 0.2) < 0.05, "the creator plays from where they came in");
  assert.equal(await quoteCode(fakeSb({ body: 900 }).sb, { sound: async () => { throw new Error("a take this long is never read"); }, span: async () => ({ from: 0, to: 900, how: "whole" as const }) }, opts({ body: { timed: true } })), "ok", "too long to listen to: a free take");
});

const jobOf = (options: any) => ({ id: J, user_id: U, lease_token: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", asset_id: BODY, credits_reserved: 20, attempts: 1, progress: {}, options });
const probe = async () => ({ w: 1920, h: 1080, fps: 30, seconds: 42, hasAudio: true });
test("a run: both takes read from the library, the text layer written, one render, the flat price charged", async () => {
  resetCutGate();
  const { sb, rpc, uploads } = fakeSb();
  const q = await quoteUgc(sb, { env: OPEN }, U, opts());
  let args: string[] = [];
  const out = await runUgcJob(sb, { env: OPEN, log: () => undefined, probe, render: async (a) => { args = a; await writeFile(a[a.length - 1], "video"); }, poster: async (_v, t) => writeFile(t, "jpg") }, jobOf(q.options));
  assert.equal(out, "done");
  assert.ok(args.includes(`https://signed.example/studio-uploads/${U}/hook.mov`) && args.includes(`https://signed.example/studio-uploads/${U}/body.mov`));
  assert.ok(args.includes("https://signed.example/studio-outputs/ugc/clipping_stopwatch/screen.mp4"));
  assert.match(args[args.indexOf("-filter_complex") + 1], /ass=.*text\.ass.*fontsdir=/);
  const done = rpc.find((r) => r.name === "studio_complete")!;
  assert.equal(done.args.p_credits_charged, 20);
  assert.equal(done.args.p_outputs[0].tool, "ugc_video"); assert.equal(done.args.p_outputs[0].duration, 30.83); assert.equal(done.args.p_outputs[0].template, "clipping_stopwatch");
  assert.deepEqual(uploads.map((u) => u.type), ["video/mp4", "image/jpeg"]);
  assert.ok(!rpc.some((r) => r.name === "studio_fail"));
});

test("a run that comes out wrong is not delivered: a missing frame is retried, the guide's sound in the result is refunded", async () => {
  resetCutGate();
  const mk = async (verify: any) => {
    const { sb, rpc, uploads } = fakeSb(); const q = await quoteUgc(sb, { env: OPEN }, U, opts());
    const out = await runUgcJob(sb, { env: OPEN, log: () => undefined, probe, verify, render: async (a) => writeFile(a[a.length - 1], "video"), poster: async (_v, t) => writeFile(t, "jpg") }, jobOf(q.options));
    return { out, fail: rpc.find((r) => r.name === "studio_fail")?.args, uploads, charged: rpc.some((r) => r.name === "studio_complete") };
  };
  const short = await mk(async () => ({ frames: 900, leak: { ok: true, countin: 0, end: 0 } }));
  assert.equal(short.out, "ugc_bad_output"); assert.equal(short.fail.p_retry, true); assert.equal(short.uploads.length, 0); assert.equal(short.charged, false);
  const leak = await mk(async () => ({ frames: 925, leak: { ok: false, countin: 0.6, end: 0.1 } }));
  assert.equal(leak.out, "ugc_guide_sound"); assert.equal(leak.fail.p_retry, false); assert.equal(leak.charged, false);
  const fine = await mk(async () => ({ frames: 925, leak: { ok: true, countin: 0.05, end: 0.1 } }));
  assert.equal(fine.out, "done");
});

// ------------------------------------------------------------------ reading takes for whoever plans the video
async function serveUgc(env: Record<string, string>, deps: any, owner = true) {
  const { sb, uploads } = fakeSb();
  const app = express(); app.use(express.json());
  registerUgc(app, { sbFn: () => sb, env, requireUser: () => U, fail: (res: any, e: any) => res.status(e?.status ?? 500).json({ error: e?.code ?? "failed", detail: String(e?.message ?? e) }), log: () => undefined, isOwner: async () => owner } as any, deps);
  const srv = app.listen(0); const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const post = async (path: string, body: unknown) => { const r = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json() as any }; };
  return { post, uploads, close: () => srv.close() };
}
test("takes: the words give a hook its start and end; a body is read for the guide; frames only for the take asked for; admins only until open", async () => {
  const heard = async (_u: string, id: string) => (id === HOOK ? [{ text: "nobody", start: 1.2, end: 1.5 }, { text: "believes", start: 1.5, end: 1.9 }, { text: "this", start: 1.9, end: 2.2 }] : []);
  let looked = 0;
  const s = await serveUgc(ON, { heard, sound: async () => take(11.37), strip: async () => { looked++; return Buffer.from("jpg"); } });
  try {
    const r = await s.post("/api/studio/ugc/takes", { template: "clipping_stopwatch", asset_ids: [HOOK, BODY, HOOK, "nope"], look: BODY });
    assert.equal(r.status, 200); assert.equal(r.json.takes.length, 2, "each take once; what is not an id is left out");
    const [h, b] = r.json.takes;
    assert.equal(h.long_enough_for_body, false); assert.deepEqual(h.words.map((w: any) => w.w), ["nobody", "believes", "this"]);
    assert.deepEqual(h.hook_suggest, { start: 0.95, end: 2.5, fits: true }, "from just before the first word to just after the last (1 s at least)");
    assert.equal(h.timed, undefined, "a hook-length take is never read for the guide");
    assert.equal(b.long_enough_for_body, true); assert.equal(b.timed.timed, true); assert.ok(Math.abs(b.timed.body_start_s - 11.37) < 0.002);
    assert.equal(r.json.look, BODY); assert.equal(r.json.strip, Buffer.from("jpg").toString("base64")); assert.equal(looked, 1);
    assert.deepEqual(r.json.hook_seconds, { min: 1, max: 30, ideal: 7 }); assert.equal(r.json.body_seconds, 26.43);
    const none = await s.post("/api/studio/ugc/takes", { template: "clipping_stopwatch", asset_ids: [HOOK] });
    assert.equal(none.json.strip, null); assert.equal(looked, 1, "no frames unless asked");
    assert.equal((await s.post("/api/studio/ugc/takes", { template: "clipping_stopwatch", asset_ids: [] })).status, 400);
    assert.equal((await s.post("/api/studio/ugc/takes", { template: "nope", asset_ids: [HOOK] })).status, 404);
  } finally { s.close(); }
  const notHeard = await serveUgc(ON, { heard: async () => { throw new Error("stt down"); }, sound: async () => take(9, { guide: false }) });
  try {
    const r = await notHeard.post("/api/studio/ugc/takes", { template: "clipping_stopwatch", asset_ids: [HOOK, BODY] });
    assert.equal(r.status, 200, "a take whose words cannot be heard is still listed");
    assert.match(r.json.takes[0].words_note, /could not be heard/); assert.equal(r.json.takes[1].timed.timed, false); assert.match(r.json.takes[1].timed.why, /None of the guide's sounds/); assert.equal(r.json.takes[1].body_fit.how, "free", "it still plays, as a free take");
  } finally { notHeard.close(); }
  const customer = await serveUgc(ON, {}, false);
  try { assert.equal((await customer.post("/api/studio/ugc/takes", { template: "clipping_stopwatch", asset_ids: [HOOK] })).status, 403); } finally { customer.close(); }
  assert.equal(await takeStrip("nowhere.mp4", 0), null);
});

// ------------------------------------------------------------------ one real render, where an ffmpeg with libass is on the machine
const FULL = ["/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg", "/usr/bin/ffmpeg"].find((b) => existsSync(b) && /\bass\b/.test(execFileSync(b, ["-hide_banner", "-filters"]).toString()));
test("a real render: 1080x1920, every frame there, sound on, the stopwatch drawn", { skip: !FULL && "no ffmpeg with libass here" }, () => {
  const d = mkdtempSync(join(tmpdir(), "ugc-test-")), bin = FULL!;
  const src = (name: string, s: string, secs: number, tone: number) => { const f = join(d, name); execFileSync(bin, ["-v", "error", "-y", "-f", "lavfi", "-i", `testsrc2=s=${s}:r=30:d=${secs}`, "-f", "lavfi", "-i", `sine=f=${tone}:d=${secs}`, "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", f]); return f; };
  const hook = src("hook.mp4", "1920x1080", 4, 300), body = src("body.mp4", "1080x1920", 30, 500), screen = src("screen.mp4", "1080x848", 27, 700);
  const ass = join(d, "text.ass"), out = join(d, "out.mp4");
  writeFileSync(ass, textAss(TPL, { hook_lines: ["My own hook line"], hook_frames: 90 }, serverMeasure({})));
  execFileSync(bin, composeArgs({ tpl: TPL, hook: { file: hook, size: { w: 1920, h: 1080 }, fps: 30, hasAudio: true, in: 0.5, frames: 90 }, body: { file: body, size: { w: 1080, h: 1920 }, fps: 30, hasAudio: true, start: 1, rate: 1 }, screen, assFilter: assFilter(ass, {}), target: out }));
  const p = JSON.parse(execFileSync(bin.replace(/ffmpeg$/, "ffprobe"), ["-v", "error", "-count_packets", "-show_entries", "stream=codec_type,width,height,nb_read_packets,r_frame_rate", "-of", "json", out]).toString());
  const v = p.streams.find((s: any) => s.codec_type === "video");
  assert.deepEqual([v.width, v.height, v.r_frame_rate, Number(v.nb_read_packets)], [1080, 1920, "30/1", 90 + 793]);
  assert.ok(p.streams.some((s: any) => s.codec_type === "audio"));
  // the stopwatch box: mostly black with some white digits in it at 10 s into the body (and plain picture there during the hook)
  const mean = (t: number) => { const raw = execFileSync(bin, ["-v", "error", "-ss", String(t), "-i", out, "-frames:v", "1", "-vf", "crop=432:110:324:738,format=gray", "-f", "rawvideo", "-"]); let s = 0, hi = 0; for (const b of raw) { s += b; if (b > 200) hi++; } return { mean: s / raw.length, white: hi / raw.length }; };
  const inBody = mean(3 + 10), inHook = mean(1);
  assert.ok(inBody.mean < 40 && inBody.white > 0.01 && inBody.white < 0.2, JSON.stringify(inBody));
  assert.ok(inHook.white < 0.01 || inHook.mean > 40, "no stopwatch during the hook");
});
