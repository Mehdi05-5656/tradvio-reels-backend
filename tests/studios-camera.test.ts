import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CAMERA_AI_MOVES, cameraPrompt, REAL_CAMERA } from "../src/studios-camera.js";
import { genBody, genPrompt, quoteGen, GenError } from "../src/studios-gen.js";
import { checkGen } from "../src/studios-gen-run.js";
import { fitLength } from "../src/studio-instruments.js";
import { PLANS } from "../src/studio.js";
import { fromUpload } from "../src/composition.js";

test("every move describes the camera's travel, never a zoom (round 1 made flat zooms from those words)", () => {
  assert.ok(CAMERA_AI_MOVES.length >= 10);
  assert.equal(new Set(CAMERA_AI_MOVES.map((m) => m.id)).size, CAMERA_AI_MOVES.length);
  for (const m of CAMERA_AI_MOVES) {
    const p = cameraPrompt(m.id, false);
    assert.match(p, /^Re-film this exact shot with /);
    assert.match(p, /Only the camera moves/);
    if (m.optical) { assert.ok(!p.includes(REAL_CAMERA), m.id); continue; }
    assert.ok(p.includes(REAL_CAMERA), m.id);
    assert.doesNotMatch(m.path, /\bzoom|tighter|enlarg/i, m.id);
  }
  assert.ok(CAMERA_AI_MOVES.filter((m) => m.tested).map((m) => m.id).includes("swing"));
});

test("a person's own move is wrapped in the same recipe; text on screen is kept", () => {
  const p = genPrompt("camera", "the camera rises over the table and looks down at her", true);
  assert.match(p, /physically travels: the camera rises over the table and looks down at her\./);
  assert.ok(p.includes(REAL_CAMERA));
  assert.match(p, /Any text on screen stays where it is/);
});

test("Move camera runs on Seedance: 480p by default, 4 s minimum, whole seconds, 50 % floor", () => {
  const q = quoteGen("camera", 5, PLANS);
  assert.equal(q.engine, "seedance"); assert.equal(q.res, "480p");
  assert.equal(q.usd, 0.6935);
  const best = quoteGen("camera", 4.2, PLANS, { res: "720p" });
  assert.equal(best.usd, 1.632); assert.equal(best.billed_note, "billed as 5 s");
  assert.ok(best.credits > q.credits);
  assert.throws(() => quoteGen("camera", 3.5, PLANS), (e: any) => e instanceof GenError && e.code === "too_short");
  assert.deepEqual(genBody("seedance", "https://x/r.mp4", "P", q), { prompt: "P", video_url: "https://x/r.mp4", resolution: "480p", generate_audio: false });
});

test("a Move camera request is accepted on a layer with a move id as the ask", () => {
  const comp = fromUpload({ key: "k", bucket: "b", seconds: 10, width: 720, height: 1280, fps: 30, has_audio: true } as any);
  const withLayer = { ...comp, layers: [{ id: "L1", tool: "camera" as const, lane: 1, from: 1, to: 6, gen: { take: null, versions: [] } }] };
  const r = checkGen(withLayer as any, { layer: "L1", op: "camera", ask: "dollyin" });
  assert.equal(r.op, "camera"); assert.equal(r.ask, "dollyin"); assert.equal(r.res, undefined);
});

test("a take that comes back short is stretched to its range", { skip: !hasFfmpeg() }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "fit-")); const f = join(dir, "t.mp4");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=160x120:rate=24", "-t", "4.71", "-pix_fmt", "yuv420p", f]);
  await fitLength(f, 4.71, 5);
  const d = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f]).toString());
  assert.ok(Math.abs(d - 5) < 0.06, String(d));
});
function hasFfmpeg() { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } }
