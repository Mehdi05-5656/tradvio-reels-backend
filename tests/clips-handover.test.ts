// A deploy in the middle of Clips runs (STUDIO_HANDOVER, studio-leases.ts, Dec 26 2026).
import test from "node:test";
import assert from "node:assert/strict";
import { writeFile, readFile } from "node:fs/promises";
import { runClipsJob, startClipsLoop } from "../src/studio-clips.js";
import { PLANS } from "../src/studio.js";
import { heldElsewhere, HANDOVER_WINDOW_S, isSuperseded, markSuperseded, resetLeases, SERVER_MARK, shouldHandOver, watchSuccessor } from "../src/studio-leases.js";
const U = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ENV = { ANTHROPIC_API_KEY: "k", SCRAPECREATORS_API_KEY: "k", ELEVENLABS_API_KEY: "k", STUDIO_CLIPS_CACHE_GB: "0", STUDIO_CLIPS_STRETCH_RETRY_MS: "1,1,1,1", STUDIO_CLIPS_LEAN: "on" };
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


const RUN = { platform: "youtube", url: "https://www.youtube.com/watch?v=L_Guz73e6fw", seconds: 1800 };
function world(env: any, sb = fakeSb()) {
  if (!sb.t.studio_collections.length) sb.t.studio_collections.push({ id: "col1", user_id: U, status: "processing" });
  const seen = { sound: 0, heard: 0, chose: 0, cut: [] as number[], audio: [] as string[], logs: [] as string[] };
  let onCut = (_rank: number) => {};
  const deps: any = { env: { ...ENV, ...env }, plans: PLANS, log: (l: string) => seen.logs.push(l), meta: META,
    download: async () => { throw new Error("the whole video is never fetched here"); },
    sound: async (_u: string, t: string) => { seen.sound++; await writeFile(`${t}.webm`, "opus sound"); return `${t}.webm`; },
    stretch: async (_u: string, a: number, _b: number, t: string) => { await writeFile(`${t}.webm`, "vp9"); return { file: `${t}.webm`, t0: a }; },
    extractAudio: writeStub, loudness: async () => [], words: async () => { seen.heard++; return { words: WORDS, events: [] }; }, choose: async () => { seen.chose++; return choose(); },
    cut: async (ctx: any, m: any) => { onCut(m.rank); seen.audio.push(await readFile(ctx.src.audio, "utf8")); seen.cut.push(m.rank); return { asset_id: `clip${m.rank}`, bytes: 1e6, seconds: m.end - m.start }; } };
  return { sb, deps, seen, cutting: (f: (r: number) => void) => { onCut = f; } };
}
const charged = (sb: any) => sb.calls.filter((c: any) => c.fn === "studio_complete").map((c: any) => c.args.p_credits_charged);
const lastProgress = (sb: any) => sb.calls.filter((c: any) => c.fn === "studio_renew").pop().args.p_progress;

test("a deploy during a run: the clip being cut is finished, the new server makes only the rest, nothing is fetched, heard or chosen twice, the price is the same", async () => {
  resetLeases();
  const whole = world({ STUDIO_HANDOVER: "on" });
  assert.equal(await runClipsJob(whole.sb, whole.deps, JOB(RUN) as any), "done");
  // the old server: the newer one shows up while clip 1 is being cut
  const old = world({ STUDIO_HANDOVER: "on" });
  old.sb.rpc = ((f) => async (fn: string, a: any) => (fn === "studio_release" ? (old.sb.calls.push({ fn, args: a }), { data: true, error: null }) : f(fn, a)))(old.sb.rpc);
  old.cutting(() => markSuperseded());
  assert.equal(await runClipsJob(old.sb, old.deps, JOB(RUN) as any), "handed over");
  assert.deepEqual(old.seen.cut, [1], "the clip in hand was finished and stored, the next one not begun");
  assert.deepEqual(old.sb.calls.filter((c: any) => c.fn === "studio_release").map((c: any) => [c.args.p_job, c.args.p_token]), [["job1", "tok"]]);
  assert.ok(!old.sb.calls.some((c: any) => ["studio_fail", "studio_complete"].includes(c.fn)), "nothing failed, charged or refunded");
  assert.equal(old.sb.t.studio_collections[0].status, "processing");
  const p = lastProgress(old.sb);
  assert.deepEqual([p.made.map((m: any) => m.rank), p.sound_kept], [[1], true]);
  // the new server
  resetLeases();
  const now = world({ STUDIO_HANDOVER: "on" }, old.sb);
  assert.equal(await runClipsJob(now.sb, now.deps, JOB(RUN, { progress: p, lease_token: "tok2" }) as any), "done");
  assert.deepEqual([now.seen.cut, now.seen.sound, now.seen.heard, now.seen.chose], [[2], 0, 0, 0]);
  assert.deepEqual(now.seen.audio, ["opus sound"], "cut over the very sound that was handed over");
  assert.deepEqual(charged(now.sb), charged(whole.sb), "the same price as a run nobody interrupted");
  resetLeases();
});

test("the sound did not make it: it is fetched again, as before", async () => {
  resetLeases();
  const a = world({ STUDIO_HANDOVER: "on" });
  a.cutting(() => markSuperseded());
  await runClipsJob(a.sb, a.deps, JOB(RUN) as any);
  const p = lastProgress(a.sb); resetLeases();
  for (const k of [...a.sb.files.keys()]) if (k.includes("ops/handover")) a.sb.files.delete(k);
  const b = world({ STUDIO_HANDOVER: "on" }, a.sb);
  assert.equal(await runClipsJob(b.sb, b.deps, JOB(RUN, { progress: p }) as any), "done");
  assert.deepEqual([b.seen.sound, b.seen.cut], [1, [2]]);
});

test("switched off, a newer server changes nothing for a run under way", async () => {
  resetLeases();
  const w = world({});
  w.cutting(() => markSuperseded());
  assert.equal(await runClipsJob(w.sb, w.deps, JOB(RUN) as any), "done");
  assert.deepEqual(w.seen.cut, [1, 2]);
  assert.ok(!w.sb.calls.some((c: any) => c.fn === "studio_release") && ![...w.sb.files.keys()].some((k) => String(k).includes("handover")));
  assert.equal(shouldHandOver({}), false);
  resetLeases();
});

function countSb(answer: () => any) {
  const asked: any[] = []; let claims = 0;
  const q: any = { select: (...a: any[]) => { asked.push(["select", ...a]); return q; }, then: (ok: any, no: any) => Promise.resolve(answer()).then(ok, no) };
  for (const k of ["eq", "neq", "gt"]) q[k] = (...a: any[]) => { asked.push([k, ...a]); return q; };
  return { asked, claims: () => claims, from: () => q, rpc: async (fn: string) => { if (fn === "studio_claim") claims++; return { data: null, error: null }; }, storage: { from: () => ({ list: async () => ({ data: [], error: null }) }) } } as any;
}
test("places kept for the old server's runs: only while new, only when on, and never a reason to stop working", async () => {
  const on = { STUDIO_HANDOVER: "on" }, sb = countSb(() => ({ count: 4, error: null }));
  assert.equal(await heldElsewhere(sb, "clips", "me", { env: on, upSeconds: 30 }), 4);
  assert.ok(sb.asked.some((a: any) => a[0] === "neq" && a[1] === "worker" && a[2] === "me") && sb.asked.some((a: any) => a[0] === "gt" && a[1] === "lease_until"), "others' live runs only");
  assert.equal(await heldElsewhere(sb, "clips", "me", { env: on, upSeconds: HANDOVER_WINDOW_S + 1 }), 0);
  assert.equal(await heldElsewhere(sb, "clips", "me", { env: {}, upSeconds: 30 }), 0);
  assert.equal(await heldElsewhere(countSb(() => ({ error: { message: "x" } })), "clips", "me", { env: on, upSeconds: 30 }), 0);
});

test("the loop: no queued run takes a place the old server's runs will need; the places open as they are handed over", async (t) => {
  resetLeases();
  let others = 2;
  const loop = (env: any, sb: any) => { const h = startClipsLoop(() => sb, { env: { ...ENV, STUDIO_CLIPS_MAX_RUNS: "2", ...env }, log: () => {}, room: async () => ({ ok: true }) } as any, 15)!; t.after(() => clearInterval(h)); return h; };
  const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
  const a = countSb(() => ({ count: others, error: null })), h = loop({ STUDIO_HANDOVER: "on" }, a);
  await wait(120); assert.equal(a.claims(), 0, "full: both places are kept");
  others = 1; await wait(120); assert.ok(a.claims() > 0, "one handed over: it can be taken");
  clearInterval(h);
  const b = countSb(() => ({ count: 2, error: null })), h2 = loop({}, b);
  await wait(120); assert.ok(b.claims() > 0, "off: as before"); clearInterval(h2);
});

test("the note naming the newest server is read through a fresh link, or the plain way when that fails", async () => {
  const run = async (fetchIt: any) => {
    resetLeases();
    const mark = JSON.stringify({ boot: "new", at: 2000, commit: null, instance: "new" }); let plain = 0;
    const sb: any = { storage: { from: () => ({ createSignedUrl: async () => ({ data: { signedUrl: "https://signed/x" } }), download: async () => { plain++; return { data: new Blob([mark]), error: null }; } }) } };
    const stop = watchSuccessor(() => sb, { env: { RENDER_INSTANCE_ID: "old", STUDIO_HANDOVER: "on" }, log: () => {}, boot: "old", at: 1000, fetch: async () => fetchIt(mark) })!;
    await new Promise((ok) => setTimeout(ok, SERVER_MARK.every_ms + 300)); stop();
    const r = [isSuperseded(), plain]; resetLeases(); return r;
  };
  const [fresh, fallback] = await Promise.all([run((m: string) => new Response(m)), null]);
  assert.deepEqual(fresh, [true, 0]);
  assert.equal(fallback, null);
  assert.deepEqual(await run(() => { throw new Error("down"); }), [true, 1]);
});
