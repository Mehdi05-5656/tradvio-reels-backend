// The Dec 26 2026 crash and what fed it: relays closed while in use, every download on one session, whole videos side
// by side, a stop that did not stop, and runs not handed back when the server was taken down.
import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { closeRelay, ffmpegProxy, relayStats, withFfmpegProxy } from "../src/studio-proxy-relay.js";
import { resetYoutubeProxy, withYoutubeSession, youtubePool, youtubeProxy } from "../src/studio-youtube.js";
import { guardTick, resetTmpGuard, trackRun, trackedRuns, wholeVideoBytes, wholeVideoTurn } from "../src/studio-tmp-guard.js";
import { claimJob, markSuperseded, resetLeases, stopGracefully } from "../src/studio-leases.js";

const canConnect = (proxy: string) => new Promise<boolean>((ok) => { const u = new URL(proxy); const s = net.connect(Number(u.port), u.hostname, () => { s.destroy(); ok(true); }); s.on("error", () => ok(false)); });
const nap = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const up = (i: number) => `https://u:p_session-aaaaaaa${i}@127.0.0.1:9`;

test("a relay a download holds stays open however many newer sessions are asked for; unused ones do not pile up", async (t) => {
  t.after(() => closeRelay());
  let end!: () => void; const hold = new Promise<void>((ok) => { end = ok; });
  let held = "";
  const work = withFfmpegProxy(up(0), async (p) => { held = p!; await hold; });
  const others = await Promise.all(Array.from({ length: 9 }, (_, i) => withFfmpegProxy(up(i + 1), async (p) => { await nap(20); return canConnect(p!); })));
  assert.ok(others.every(Boolean), "ten at once, all reachable");
  assert.equal(await canConnect(held), true, "the one still held is reachable");
  end(); await work;
  assert.ok(relayStats().relays <= 6, `${relayStats().relays} left listening`);
  assert.match((await ffmpegProxy(up(3), () => {}))!, /^http:/);
  await assert.rejects(withFfmpegProxy(up(1), async () => { throw new Error("x"); }), /x/);
});

const refused = () => Object.assign(new Error("bot"), { code: "link_blocked" });
const YT = { STUDIO_YT_PROXY: "https://u:pw_session-aaaaaaaa_lifetime-1h@geo.example.com:12321", STUDIO_YT_SESSIONS: "3" };

test("sessions: a refused one is swapped at once and never used again; the ones that worked are kept and shared", async () => {
  resetYoutubeProxy();
  // 4 in 10 connections refused, as measured: every download gets through, on few connections
  const bad = new Set<string>(), seen = new Map<string, number>(); let drawn = 0;
  const work = async (p: string | null) => { if (!seen.has(p!)) { seen.set(p!, 0); if ([0, 1, 4].includes(drawn++ % 5)) bad.add(p!); } seen.set(p!, seen.get(p!)! + 1); await nap(1); if (bad.has(p!)) throw refused(); return p!; };
  for (let i = 0; i < 30; i++) await Promise.all([0, 1, 2, 3].map(() => withYoutubeSession(YT, false, work)));
  for (const p of bad) assert.equal(seen.get(p), 1, "a refused connection is asked once");
  assert.ok(youtubePool().length <= 3 && youtubePool().every((s) => s.worked && s.busy === 0 && !bad.has(s.proxy)), JSON.stringify(youtubePool()));
  const shares = youtubePool().map((s) => seen.get(s.proxy)!); assert.ok(Math.min(...shares) > 20, `shared: ${shares}`);
  // a retry takes one known to work
  const p = await withYoutubeSession(YT, true, work); assert.ok(seen.get(p)! > 1);
  // refused everywhere: gives up after four, with YouTube's own answer
  let n = 0; await assert.rejects(withYoutubeSession(YT, false, async () => { n++; throw refused(); }), (e: any) => e.code === "link_blocked"); assert.equal(n, 4);
  // one other failure does not cost a good session its place, two in a row do; a stop never does
  resetYoutubeProxy(); await withYoutubeSession(YT, false, async () => 1);
  const fail = (code: string) => withYoutubeSession({ ...YT, STUDIO_YT_SESSIONS: "3" }, true, async () => { throw Object.assign(new Error("x"), { code }); }).catch(() => undefined);
  await fail("link_stopped"); await fail("link_fetch_failed"); assert.equal(youtubePool().length, 1); await fail("link_fetch_failed"); assert.equal(youtubePool().length, 0);
});

test("STUDIO_YT_SESSIONS=1, a login without a session and no proxy: as before", async () => {
  resetYoutubeProxy(); const same = async (p: string | null) => p, one = { ...YT, STUDIO_YT_SESSIONS: "1" };
  assert.equal(await withYoutubeSession(one, false, same), YT.STUDIO_YT_PROXY);
  const g = await withYoutubeSession(one, true, same); assert.notEqual(g, YT.STUDIO_YT_PROXY); assert.equal(await withYoutubeSession(one, false, same), g); assert.equal(youtubeProxy(one).proxy, g);
  let n = 0; await assert.rejects(withYoutubeSession(one, false, async () => { n++; throw refused(); })); assert.equal(n, 1);
  assert.equal(await withYoutubeSession({ STUDIO_YT_PROXY: "https://u:plain@p.example.com:1" }, true, same), "https://u:plain@p.example.com:1");
  assert.equal(await withYoutubeSession({}, false, same), null);
  resetYoutubeProxy();
});

test("whole videos: too big is refused, one at a time, only when there is room, and never after a stop", async () => {
  resetTmpGuard();
  const env = {}, look = { env, lookMs: 5 };
  assert.ok(wholeVideoBytes(92 * 60, false) > 0.35 * 2e9 && wholeVideoBytes(30 * 60, true) < 0.35 * 2e9, "92 minutes never, half an hour yes");
  let ran = 0;
  assert.equal(await wholeVideoTurn("a", wholeVideoBytes(92 * 60, false), async () => { ran++; }, look), false); assert.equal(ran, 0);
  let going = 0, most = 0;
  const work = async () => { going++; most = Math.max(most, going); await nap(15); going--; };
  assert.deepEqual(await Promise.all(["a", "b", "c"].map((id) => wholeVideoTurn(id, 100e6, work, look))), [true, true, true]); assert.equal(most, 1, "one at a time");
  // a full folder: waits, then gives up; room appearing lets it go
  const measure = (n: number) => guardTick(null, env, () => {}, { measure: async () => n, root: "/nonexistent", cacheDir: "/nonexistent" });
  resetTmpGuard(); trackRun("a", { token: "t", booked: 50e6, stop: () => {} });
  await measure(1.4e9);
  assert.equal(await wholeVideoTurn("a", 400e6, work, { ...look, waitMs: 30 }), false);
  const later = wholeVideoTurn("a", 400e6, work, { ...look, waitMs: 2000 }); await nap(20); await measure(0.3e9);
  assert.equal(await later, true); assert.equal(trackedRuns()[0].booked, 250e6, "the merged file stays booked");
  const ac = new AbortController(); ac.abort(); assert.equal(await wholeVideoTurn("a", 1e6, work, { ...look, signal: ac.signal }), false);
  await assert.rejects(wholeVideoTurn("a", 1e6, async () => { throw new Error("refused"); }, look), /refused/);
  assert.equal(await wholeVideoTurn("a", 1e6, work, look), true, "a failed one frees the turn");
  resetTmpGuard();
});

test("the server taken down with no newer one up: jobs go back before the wait for open requests; on a deploy, after it", async () => {
  for (const deploy of [false, true]) {
    resetLeases(); const order: string[] = [];
    const sb = { rpc: async (n: string) => { order.push(n); return n === "studio_claim" ? { data: { id: "j", lease_token: "t" }, error: null } : { data: true, error: null }; } };
    await claimJob(sb, "clips", "w"); if (deploy) markSuperseded(); order.length = 0;
    await stopGracefully({ signal: "SIGTERM", sb: () => sb, server: { close(cb) { setTimeout(() => { order.push("closed"); cb?.(); }, 20); } }, log: () => {}, exit: () => { order.push("exit"); } });
    assert.deepEqual(order, deploy ? ["closed", "studio_release", "exit"] : ["studio_release", "closed", "exit"]);
  }
  resetLeases();
});
