// Eight Clips runs at once: the temp folder's admission check with the real booking rule (Dec 26 2026).
import test from "node:test";
import assert from "node:assert/strict";
import { bookingFor, guardTick, noteRunDir, resetTmpGuard, tmpAdmission, trackRun } from "../src/studio-tmp-guard.js";
import { capacity } from "../src/studio-capacity.js";

const short = { lean: true, seconds: 2700 }, stream = { stream: true, seconds: 20000 };
async function starts(mix: any[], usedMb: (n: number) => number) {
  resetTmpGuard(); let n = 0;
  for (const o of mix) {
    await guardTick({}, {}, () => undefined, { measure: async (p) => (p === "/root" ? usedMb(n) * 1e6 : 0), root: "/root", cacheDir: "/none" });
    if (!tmpAdmission({}).ok) break;
    trackRun(`r${n}`, { token: "t", booked: bookingFor(o), stop: () => undefined }); noteRunDir(`r${n}`, `/run${n}`); n++;
  }
  resetTmpGuard(); return n;
}
test("eight runs: the setting is taken as given", () => assert.equal(capacity({ STUDIO_CLIPS_MAX_RUNS: "8" }).runs, 8));
test("eight runs start with room, and are held back before the folder's cap when it fills", async () => {
  const at = (n: number) => 334 + n * 67; // as measured: four downloads' programs, then about 67 MB a run
  const mixes = { "8 short": Array(8).fill(short), "2 streams + 6 short": [stream, stream, ...Array(6).fill(short)], "4 streams + 4 short": [...Array(4).fill(stream), ...Array(4).fill(short)] };
  for (const [k, m] of Object.entries(mixes)) console.log(`# ${k}: ${await starts(m, at)} of 8 start`);
  assert.equal(await starts(mixes["8 short"], at), 8);
  // the folder already high: none start, whatever the setting says
  assert.equal(await starts(mixes["8 short"], () => 1600), 0);
});
