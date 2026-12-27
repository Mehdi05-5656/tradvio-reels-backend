// A long stream's progress through a restart (Dec 26 2026): whatever moment a deploy comes, the run ends with the same
// clips, checks no moment twice, reads the chat once, and is charged once.
import test from "node:test";
import assert from "node:assert/strict";
import { PLANS } from "../src/studio.js";
import { linesFromWords } from "../src/studio-clips.js";
import { HALF, loadHalf, runStreamClipsJob, sweepHalf } from "../src/studio-live-clips.js";
import { beginStopping, markSuperseded, resetLeases } from "../src/studio-leases.js";

const ENV = { STUDIO_LIVE_CLIPS_ENABLED: "true", STUDIO_LIVE_CLIPS_OPEN: "true", ANTHROPIC_API_KEY: "k", ELEVENLABS_API_KEY: "k", TWITCH_CLIENT_ID: "cid", TWITCH_CLIENT_SECRET: "sec" };
const SECONDS = 6 * 3600;
/** A steady chat with a burst every 12 minutes. */
const chat = (() => { const out: any[] = []; for (let t = 0; t < SECONDS; t += 3) out.push({ t, u: `u${(t / 3) % 40}`, c: "ok then", e: 0 });
  for (let b = 600; b < SECONDS - 300; b += 720) for (let k = 0; k < 90; k++) out.push({ t: b + k / 4, u: `r${k}`, c: k % 2 ? "LMAOOO" : "NO WAY", e: 0 }); return out.sort((a, b) => a.t - b.t); })();
const words = (seconds: number) => { const w: any[] = []; let t = 1; for (let i = 0; t < seconds - 2; i++) { const end = i % 8 === 7; w.push({ text: end ? "yeah." : i % 8 === 0 ? "So" : "so", start: t, end: t + 0.3, speaker: "S1" }); t += end ? 1 : 0.5; } return w; };

function world() {
  const store = new Map<string, { body: string; at: string }>(), calls: any[] = [];
  const sb: any = {
    rpc: async (fn: string, args: any) => { calls.push([fn, JSON.parse(JSON.stringify(args))]); return { data: true, error: null }; },
    from: () => { const q: any = { update: () => q, eq: () => q, then: (a: any) => Promise.resolve({ error: null, data: null }).then(a) }; return q; },
    storage: { from: () => ({
      upload: async (k: string, b: Buffer, o: any) => { assert.equal(o.contentType, "text/plain", "the bucket refuses anything else"); store.set(k, { body: b.toString(), at: new Date().toISOString() }); return { error: null }; },
      createSignedUrl: async (k: string) => (store.has(k) ? { data: { signedUrl: `mem:${k}` }, error: null } : { data: null, error: { message: "not found" } }),
      download: async (k: string) => (store.has(k) ? { data: new Blob([store.get(k)!.body]), error: null } : { data: null, error: { message: "not found" } }),
      remove: async (ks: string[]) => { for (const k of ks) store.delete(k); return { error: null }; },
      list: async (d: string) => ({ data: [...store].filter(([k]) => k.startsWith(`${d}/`)).map(([k, v]) => ({ name: k.slice(d.length + 1), updated_at: v.at })) }) }) } };
  return { store, calls, sb, fetch: (async (u: string) => new Response(store.get(String(u).slice(4))!.body)) as any };
}
/** Runs the job, a fresh server each time it is handed back, until it ends. `stop(n)`: a newer server comes up during check n. */
async function through(stop: (check: number) => "newer" | "kill" | null, o: { cutStop?: number } = {}) {
  const w = world(), st = { chats: 0, checked: [] as number[], cuts: [] as any[], logs: [] as string[], attempts: 0, tried: 0 }; let progress: any = {}, out = "";
  for (let k = 0; k < 40; k++) {
    resetLeases(); st.attempts++;
    const killed = new AbortController();
    const deps: any = { env: ENV, plans: PLANS, drawtext: true, log: (l: string) => st.logs.push(l), fetch: w.fetch,
      chat: async () => { st.chats++; return chat; }, playlists: async () => ({ audio: "a", video: "v" }), muted: [[0, 30]], stills: async () => [], fetchWindow: async () => undefined, fetchStretch: async () => undefined,
      hearHour: async (_f: string, sec: number) => ({ words: words(sec), events: [], language: "en" }), pick: async () => [],
      hear: async () => { const x = words(150); return { words: x, events: [], lines: linesFromWords(x), excess: null, language: "en" }; },
      verify: async (i: any) => {
        const n = ++st.tried, at = Number(/Window: (\d+):(\d+)/.exec(i.head)?.slice(1).reduce((a, x) => String(Number(a) * 60 + Number(x)), "0")); st.checked.push(at);
        const s = stop(n); if (s === "newer") markSuperseded(); if (s === "kill") { beginStopping(); killed.abort(); }
        const nth = Math.round(at / 720), good = nth % 3 !== 0, score = 70 + ((nth * 7) % 23);
        return { keep: good, score, standalone: good, start_line: i.lines[0].i, end_line: i.lines[Math.min(i.lines.length - 1, 5)].i, title: `T${at}`, hook: "h", why: "w", why_not: good ? "" : "no", tags: [] }; },
      rerank: async () => null,
      cut: async (_c: any, m: any) => { st.cuts.push([m.start, m.end, m.title]); if (o.cutStop === st.cuts.length) markSuperseded(); return { asset_id: `a${m.rank}`, bytes: 1, seconds: m.end - m.start }; } };
    const job: any = { id: "job-s", user_id: "u", lease_token: "t", asset_id: null, credits_reserved: 400, attempts: 1, progress, signal: killed.signal,
      options: { platform: "twitch", url: "https://www.twitch.tv/videos/1", stream: { platform: "twitch", vod_id: "1", login: "x", channel_id: "1", started_at: "2026-12-20T00:00:00Z", strictness: "balanced" }, source: { title: "T", channel: "X" }, seconds: SECONDS, count: 6, length: "standard", format: "vertical", price: { analysis: 30, per_clip: 10, lite: 0 }, collection_id: "col" } };
    out = await runStreamClipsJob(w.sb, deps, job); progress = job.progress ?? progress;
    if (out === "done") break;
  }
  resetLeases();
  const charges = w.calls.filter((c) => c[0] === "studio_complete").map((c) => c[1].p_credits_charged);
  return { ...st, out, charges, store: w.store, w };
}
const plain = through(() => null);

test("the uninterrupted run: chat read once, clips made, no progress file left behind", async () => {
  const r = await plain;
  assert.equal(r.out, "done"); assert.equal(r.attempts, 1); assert.equal(r.chats, 1); assert.equal(r.cuts.length, 6); assert.equal(r.charges.length, 1); assert.ok(r.checked.length >= 8, `${r.checked.length} checks`);
  assert.ok(![...r.store.keys()].some((k) => k.includes(".live-")));
});
test("a newer server at any check: the same clips in the same order, no moment checked twice, the chat read once, one charge", async () => {
  const a = await plain;
  for (let at = 1; at <= a.checked.length; at++) {
    const r = await through((n) => (n === at ? "newer" : null));
    assert.equal(r.out, "done"); assert.equal(r.attempts, 2, `stopped at check ${at}`); assert.equal(r.chats, 1);
    assert.deepEqual(r.checked, a.checked); assert.deepEqual(r.cuts, a.cuts); assert.deepEqual(r.charges, a.charges);
  }
});
test("a newer server at every single check: it still gets there, with the same clips", async () => {
  const a = await plain, r = await through(() => "newer");
  assert.equal(r.out, "done"); assert.deepEqual(r.checked, a.checked); assert.deepEqual(r.cuts, a.cuts); assert.equal(r.chats, 1);
});
test("a newer server between clips: the clip under way is finished, only the rest are cut", async () => {
  const a = await plain, r = await through(() => null, { cutStop: 2 });
  assert.equal(r.attempts, 2); assert.equal(r.chats, 1); assert.deepEqual(r.checked, a.checked); assert.deepEqual(r.cuts, a.cuts); assert.deepEqual(r.charges, a.charges);
});
test("a server killed without warning: the chat and what was saved are kept; at most the checks since the last save are done again", async () => {
  const was = HALF.every_ms; HALF.every_ms = -1; // (saved before every check)
  try {
    const a = await plain, r = await through((n) => (n === 5 ? "kill" : null));
    assert.equal(r.out, "done"); assert.equal(r.chats, 1); assert.equal(r.checked.length, a.checked.length + 1, "only the check it died in"); assert.deepEqual(r.cuts, a.cuts);
  } finally { HALF.every_ms = was; }
});
test("a damaged or foreign progress file is not used; the sweep removes only old ones", async () => {
  const w = world(), put = (k: string, body: string, days: number) => w.store.set(k, { body, at: new Date(Date.now() - days * 86400_000).toISOString() });
  put("ops/handover/j1.live-base.txt", "{half", 0); assert.equal(await loadHalf(w.sb, "j1", w.fetch), null);
  put("ops/handover/j1.live-base.txt", JSON.stringify({ v: 1, job: "other", cands: [{}], signals: { rate: [] }, hourReads: [], muted: [] }), 0); assert.equal(await loadHalf(w.sb, "j1", w.fetch), null);
  put("ops/handover/old.live-at.txt", "{}", 3); put("ops/handover/old.sound", "x", 9);
  await sweepHalf(w.sb);
  assert.deepEqual([...w.store.keys()].sort(), ["ops/handover/j1.live-base.txt", "ops/handover/old.sound"]);
});
