import test from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { youtubeSound } from "../src/studio-youtube.js";

// Dec 25 2026: the standalone yt-dlp unpacks 73 MB into the temp folder on every start and a killed one left it there.
const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const mine = async () => (await readdir(tmpdir())).filter((n) => n.startsWith("ytdlp-"));
/** Waits for a condition (at most `ms`), so the test does not hang on a machine under load. */
async function until(f: () => Promise<boolean>, ms: number) { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return true; await wait(50); } return f(); }
const unpacked = (before: string[]) => async () => {
  for (const n of (await mine()).filter((x) => !before.includes(x))) if ((await readdir(join(tmpdir(), n)).catch(() => [])).some((x) => x.startsWith("_MEI"))) return true;
  return false;
};
const cleared = (before: string[]) => async () => (await mine()).every((n) => before.includes(n));

async function stopped(bin: string, startMs: number) {
  const dir = await mkdtemp(join(tmpdir(), "own-temp-test-")), before = await mine(), ac = new AbortController();
  // a local address that takes the call and never answers
  const quiet = createServer(() => undefined); await new Promise<void>((ok) => quiet.listen(0, "127.0.0.1", ok));
  try {
    const call = youtubeSound(`http://127.0.0.1:${(quiet.address() as any).port}/x.mp4`, join(dir, "s"), { env: { YT_DLP_PATH: bin }, signal: ac.signal }).catch((e: any) => e);
    assert.ok(await until(unpacked(before), startMs), "it unpacked into a folder of its own");
    ac.abort();
    assert.equal((await call).code, "link_stopped");
    assert.ok(await until(cleared(before), 5_000), "nothing is left behind once it is killed");
  } finally { ac.abort(); quiet.close(); await rm(dir, { recursive: true, force: true }); }
}

test("a killed yt-dlp leaves nothing in the temp folder", async () => {
  const dir = await mkdtemp(join(tmpdir(), "own-temp-bin-")), fake = join(dir, "yt-dlp");
  await writeFile(fake, '#!/bin/sh\nmkdir "$TMPDIR/_MEItest"\nhead -c 200000 /dev/zero > "$TMPDIR/_MEItest/lib"\nsleep 60\n'); await chmod(fake, 0o755);
  try { await stopped(fake, 5_000); } finally { await rm(dir, { recursive: true, force: true }); }
});

test("one that ends by itself leaves nothing either", async () => {
  const dir = await mkdtemp(join(tmpdir(), "own-temp-bin-")), fake = join(dir, "yt-dlp"), before = await mine();
  await writeFile(fake, '#!/bin/sh\nmkdir "$TMPDIR/_MEItest"\necho "ERROR: no video formats found" >&2\nexit 1\n'); await chmod(fake, 0o755);
  try {
    await assert.rejects(youtubeSound("http://127.0.0.1:9/x.mp4", join(dir, "s"), { env: { YT_DLP_PATH: fake } }));
    assert.ok(await until(cleared(before), 5_000));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

// the real standalone build, when a path to it is given (REAL_YT_DLP=/path/to/yt-dlp_macos)
test("the real standalone build", { skip: !process.env.REAL_YT_DLP }, () => stopped(process.env.REAL_YT_DLP!, 40_000));
