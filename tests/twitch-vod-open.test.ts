import test from "node:test";
import assert from "node:assert/strict";
import { twitchVodPlaylists, twitchVodRetryMs, LiveSourceError } from "../src/live-sources.js";

const CRASH = "ERROR: 'NoneType' object is not subscriptable";
const ok = (rung: string) => ({ code: 0, so: `https://d2vi6trrdongqn.cloudfront.net/x_lacy_1/${rung}/index-dvr.m3u8\n`, se: "" });
const fail = (se: string) => ({ code: 1, so: "", se });
function setup(answers: Array<{ code: number | null; so: string; se: string }>, env: Record<string, string | undefined> = {}) {
  const asked: string[][] = [], waited: number[] = [], logs: string[] = [];
  const deps: any = { env: { YT_DLP_PATH: "/bin/true", STUDIO_YT_PROXY: "https://user:pass@geo.iproyal.com:12321", ...env }, log: (l: string) => logs.push(l),
    sleep: async (ms: number) => { waited.push(ms); }, ytDlpRun: async (a: string[]) => { asked.push(a); return answers.shift() ?? fail(CRASH); } };
  return { deps, asked, waited, logs };
}
const proxyOf = (a: string[]) => { const i = a.indexOf("--proxy"); return i >= 0 ? a[i + 1] : null; };

test("Dec 17 2026 (run f6e78ad3): Twitch's null token crashes yt-dlp twice, the third try opens it: no failure", async () => {
  const { deps, asked, waited, logs } = setup([fail(CRASH), fail(CRASH), ok("160p30"), ok("720p60")]);
  const r = await twitchVodPlaylists(deps, "2961604334");
  assert.match(r.audio, /160p30/); assert.match(r.video, /720p60/);
  assert.deepEqual(waited, [10_000, 30_000], "waits before the second and third tries");
  assert.equal(proxyOf(asked[0]), null, "first try direct"); assert.equal(proxyOf(asked[1]), null, "second try direct");
  assert.match(String(proxyOf(asked[2])), /iproyal/, "from the third try, through the residential proxy");
  assert.ok(logs.some((l) => /opened on try 3 \(through the proxy\)/.test(l)));
  assert.ok(!logs.some((l) => /user:pass/.test(l)), "the proxy's password is never logged");
});

test("still refused after every try: vod_unreadable (retryable), after about 100 s of waiting", async () => {
  const { deps, asked, waited } = setup([]);
  await assert.rejects(twitchVodPlaylists(deps, "1"), (e: any) => e instanceof LiveSourceError && e.code === "vod_unreadable" && e.retry === true && /NoneType/.test(e.message));
  assert.equal(asked.length, 4); assert.deepEqual(waited, [10_000, 30_000, 60_000]);
});

test("subscribers only is said at once, never retried; no proxy configured: every try direct", async () => {
  const a = setup([fail("ERROR: You must be logged into an account that has access to this subscriber-only content")]);
  await assert.rejects(twitchVodPlaylists(a.deps, "2"), (e: any) => e.code === "vod_restricted");
  assert.equal(a.asked.length, 1);
  const b = setup([fail(CRASH), fail(CRASH), fail(CRASH), ok("160p30"), ok("720p60")], { STUDIO_YT_PROXY: undefined });
  await twitchVodPlaylists(b.deps, "3");
  assert.ok(b.asked.every((x) => proxyOf(x) === null));
  assert.deepEqual(twitchVodRetryMs({ STUDIO_TWITCH_VOD_RETRY_MS: "0,0" }), [0, 0]);
  assert.deepEqual(twitchVodRetryMs({}), [10_000, 30_000, 60_000], "no setting: the defaults");
});
