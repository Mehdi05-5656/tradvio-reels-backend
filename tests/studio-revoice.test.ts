import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { cutsOf, lineSpans, mixGraph, revoiceTake, speakersOf } from "../src/studio-revoice.js";
import { revoiced, shortsCredits } from "../src/studio-shorts.js";
import { cartoonConfig } from "../src/studio-cartoon.js";
import { creditValueFloor } from "../src/studio-pricing.js";
import { PLANS } from "../src/studio.js";

const LINES = [{ who: 1, text: "Tallest tower ever, watch me!" }, { who: 2, text: "The bottom ball is lopsided." }, { who: 1, text: "One more on top!" }];
const HEARD = [["Tallest", 0.2, 0.7], ["tower", 0.7, 1.1], ["ever.", 1.3, 1.6], ["Watch", 1.9, 2.2], ["me.", 2.3, 2.5], ["um", 2.6, 2.7], ["The", 3.1, 3.2], ["bottom", 3.2, 3.5], ["ball", 3.6, 3.8], ["is", 3.9, 4.0], ["lopsided.", 4.1, 4.9], ["One", 4.95, 5.1], ["more", 5.5, 5.7], ["on", 5.8, 5.9], ["top.", 6.0, 6.4]].map(([text, start, end]) => ({ text: text as string, start: start as number, end: end as number }));

test("re-voice: each heard word on its line, the cuts padded but never into the next line, two or more speakers", () => {
  const spans = lineSpans(HEARD, LINES);
  assert.deepEqual(spans.map((s) => [s.li, s.start, s.end]), [[0, 0.2, 2.5], [1, 3.1, 4.9], [2, 4.95, 6.4]]);
  const cuts = cutsOf(spans, 15);
  assert.deepEqual(cuts.map((c) => [c.li, +c.at.toFixed(3), +c.end.toFixed(3)]), [[0, 0.12, 2.65], [1, 3.02, 4.925], [2, 4.925, 6.55]]);
  assert.deepEqual(speakersOf(LINES), [1, 2]);
  assert.deepEqual(lineSpans([], LINES), []);
  const g = mixGraph([{ at: 0.12, end: 2.65, gain: 1.5 }, { at: 3.02, end: 4.93, gain: -2 }], 3.2);
  assert.match(g, /volume=enable='between\(t,0\.120,2\.650\)':volume=0\.05/);
  assert.match(g, /\[1:a\][^;]*volume=1\.50dB,adelay=120\|120\[v0\]/); assert.match(g, /\[2:a\][^;]*volume=-2\.00dB,adelay=3020\|3020\[v1\]/);
  assert.match(g, /amix=inputs=3:normalize=0:duration=first,volume=3\.20dB,alimiter=limit=0\.95\[out\]$/);
});

test("re-voice price: only a story scene where two or more talk costs more (124 / 235); Sing-along and silent scenes unchanged", () => {
  const floor = creditValueFloor(PLANS);
  assert.deepEqual([15, 30].map((s) => shortsCredits(s, floor, { story: true })), [112, 213]);
  assert.deepEqual([15, 30].map((s) => shortsCredits(s, floor, { story: true, revoice: true })), [124, 235]);
  const c = cartoonConfig(floor);
  assert.deepEqual(c.prices.map((p: any) => [p.credits, p.talk_credits]), [[112, 124], [213, 235]]);
  assert.deepEqual((c.prices_by_look as any).sing_along.map((p: any) => [p.credits, p.talk_credits]), [[97, undefined], [191, undefined]]);
  const cast = [{ id: "a" }, { id: "b" }] as any, show = { id: "s" } as any;
  assert.equal(revoiced({ format: "animated_story", show, cast, talk: "write" } as any), true);
  assert.equal(revoiced({ format: "animated_story", show, cast: [cast[0]], talk: "write" } as any), false);
  assert.equal(revoiced({ format: "animated_story", show, cast } as any), false, "silent");
  assert.equal(revoiced({ format: "animated_story", show, cast, talk: "own", lines: [{ who: "a", text: "x" }, { who: "a", text: "y" }] } as any), false);
  assert.equal(revoiced({ format: "animated_story", show, cast, talk: "own", lines: [{ who: "a", text: "x" }, { who: "b", text: "y" }] } as any), true);
  assert.equal(revoiced({ format: "sing_along", show, cast, talk: "write" } as any), false);
});

/** ElevenLabs as the re-voice uses it: clones, isolation, words, speech-to-speech, deletes. */
function eleven(o: { isolation?: number } = {}) {
  const calls: string[] = [];
  const f = (async (url: string, init: any) => {
    const u = new URL(url), m = (init?.method ?? "GET").toUpperCase(); calls.push(`${m} ${u.pathname}`);
    if (u.pathname === "/v1/voices/add") return new Response(JSON.stringify({ voice_id: `v${calls.filter((c) => c.endsWith("/voices/add")).length}` }), { status: 200 });
    if (u.pathname === "/v1/audio-isolation") return new Response(o.isolation && o.isolation !== 200 ? "busy" : Buffer.from("voice"), { status: o.isolation ?? 200 });
    if (u.pathname === "/v1/speech-to-text") return new Response(JSON.stringify({ words: HEARD.map((w) => ({ ...w, type: "word" })) }), { status: 200 });
    if (u.pathname.startsWith("/v1/speech-to-speech/")) return new Response(Buffer.from("line"), { status: 200 });
    if (m === "DELETE" && u.pathname.startsWith("/v1/voices/")) return new Response("{}", { status: 200 });
    return new Response("?", { status: 404 });
  }) as any;
  return { f, calls };
}
const SB = { storage: { from: () => ({ download: async (k: string) => ({ data: new Blob([Buffer.from(`sample ${k}`)]), error: null }) }) } } as any;
const CAST = [{ id: "m1", name: "Finn", describe: "a fox", asset_id: "a1", voice: "u/cartoon/s/m1/voice-1-0-ref.mp3" }, { id: "m2", name: "Pip", describe: "a penguin", asset_id: "a2", voice: "u/cartoon/s/m2/voice-2-0-ref.mp3" }];

test("re-voice a take: a clone per speaker from its full sample, each line spoken in its voice, the clones deleted; a failure leaves the take", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rv-")), logs: string[] = [], ran: string[][] = [];
  try {
    const run = async (args: string[]) => { ran.push(args); await writeFile(args[args.length - 1], "x"); };
    const loud = async () => -20;
    const asked: string[] = [];
    const sb = { storage: { from: () => ({ download: async (k: string) => { asked.push(k); return { data: new Blob([Buffer.from("s")]), error: null }; } }) } } as any;
    const e = eleven();
    const film = await revoiceTake(sb, { env: { ELEVENLABS_API_KEY: "k" }, log: (l) => logs.push(l), fetch: e.f, run, loud }, { id: "job12345", user_id: "u" }, { file: join(dir, "take.mp4"), dir, seconds: 15, lines: LINES, cast: CAST });
    assert.equal(film, join(dir, "rv-film.mp4"));
    assert.deepEqual(asked, ["u/cartoon/s/m1/voice-1-0.mp3", "u/cartoon/s/m2/voice-2-0.mp3"], "the full designed samples");
    assert.deepEqual(e.calls.filter((c) => c.includes("speech-to-speech")), ["POST /v1/speech-to-speech/v1", "POST /v1/speech-to-speech/v2", "POST /v1/speech-to-speech/v1"]);
    assert.deepEqual(e.calls.filter((c) => c.startsWith("DELETE")), ["DELETE /v1/voices/v1", "DELETE /v1/voices/v2"]);
    const last = ran[ran.length - 1]; assert.deepEqual(last.slice(-14, -1), ["-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-shortest", "-movflags", "+faststart"]);
    assert.ok(logs.some((l) => /\[shorts\] re-voiced \{"job":"job12345","lines":3,"of":3/.test(l)));
    // one speaker: nothing asked
    const one = eleven();
    assert.equal(await revoiceTake(SB, { env: { ELEVENLABS_API_KEY: "k" }, fetch: one.f, run, loud }, { id: "j" }, { file: "f", dir, seconds: 15, lines: [LINES[0], LINES[2]], cast: CAST }), null);
    assert.equal(one.calls.length, 0);
    // isolation fails: the take stays, the clones are still deleted
    const bad = eleven({ isolation: 400 }), why: string[] = [];
    assert.equal(await revoiceTake(SB, { env: { ELEVENLABS_API_KEY: "k" }, log: (l) => why.push(l), fetch: bad.f, run, loud }, { id: "j" }, { file: "f", dir, seconds: 15, lines: LINES, cast: CAST }), null);
    assert.equal(bad.calls.filter((c) => c.startsWith("DELETE")).length, 2);
    assert.ok(why.some((l) => /re-voice left out/.test(l)));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

// the graph on real ffmpeg, the Mac's and the server's version (5.1) when it is here
for (const bin of ["ffmpeg", "/opt/homebrew/opt/ffmpeg@5/bin/ffmpeg"]) {
  test(`re-voice mix graph runs on ${bin}`, { skip: bin !== "ffmpeg" && !existsSync(bin) }, async () => {
    const dir = await mkdtemp(join(tmpdir(), "rvg-"));
    try {
      execFileSync(bin, ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=220:duration=6", "-ac", "2", "-ar", "44100", join(dir, "mix.wav")]);
      execFileSync(bin, ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=1.2", "-ac", "1", "-ar", "44100", "-b:a", "128k", join(dir, "l0.mp3")]);
      execFileSync(bin, ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=330:duration=1", "-ac", "1", "-ar", "22050", join(dir, "l1.mp3")]);
      execFileSync(bin, ["-v", "error", "-y", "-i", join(dir, "mix.wav"), "-i", join(dir, "l0.mp3"), "-i", join(dir, "l1.mp3"), "-filter_complex", mixGraph([{ at: 0.5, end: 1.8, gain: 2 }, { at: 3, end: 4.1, gain: -3 }], 1.5), "-map", "[out]", join(dir, "out.wav")]);
      const d = +execFileSync(bin.replace(/ffmpeg$/, "ffprobe"), ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", join(dir, "out.wav")]).toString();
      assert.ok(Math.abs(d - 6) < 0.05, `length ${d}`);
      assert.ok((await readFile(join(dir, "out.wav"))).length > 1000);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
}
