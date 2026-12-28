// SEKAI one-off reference clips (owner, Dec 20 2026): watched once by Gemini from a small inline copy, kept on the upload.
import test from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { ANIME_REF_READER, animeReferenceFrom, animeReferenceWords, offBlankEnd, readAnimeReference, refFlashes } from "../src/studio-anime-reference.js";

const ID = "11111111-1111-4111-8111-111111111111";
const ANSWER = { story: "the challenger punches the calm one, who flicks him through a mesa", world: "a red canyon at sunset", style: "crisp modern cel shading with warm rim light, painted canyon backgrounds, bold glowing effects and heavy smears on impact",
  roles: [{ role: "the challenger", does: "punches, fire aura", avoid: "flaming red braid, teal tunic" }, { role: "the calm one", does: "one finger flick", avoid: "grey hair bun with a pencil, green hoodie" }],
  scenes: [{ from: 0, to: 6, place: "a red canyon", who: "the challenger, the calm one", what: "The challenger punches; the calm one flicks him away and wins." }],
  shots: [{ from: 0, to: 2, camera: "static close-up", what: "a fist on a cheek", effects: "smoke", sound: "thud" }, { from: 2, to: 6.04, camera: "whip-pan", what: "a flick sends the challenger through a mesa", effects: "shockwave", sound: "boom" }] };
const db = (row: any) => { const updates: any[] = []; const sb: any = {
  from: () => { const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: row, error: null }), update: (v: any) => { updates.push(v); row.probe = v.probe; return { eq: () => ({ eq: async () => ({ error: null }) }) }; } }; return q; },
  storage: { from: () => ({ download: async () => { throw new Error("a clip is never downloaded whole"); }, createSignedUrl: async (k: string) => ({ data: { signedUrl: `https://store/${k}?sig` }, error: null }) }) } }; return { sb, updates }; };

test("a clip is watched from a small inline copy, its read kept on the upload, and a second plan reads nothing", async () => {
  const row: any = { id: ID, kind: "video", object_key: "u1/clip.mp4", status: "ready", probe: { poster_key: "p.jpg" } };
  const { sb, updates } = db(row); const sent: any[] = [];
  const read: string[] = [];
  const d: any = { env: { FAL_KEY: "k" }, log: () => undefined, probe: async (f: string) => { read.push(f); return 6.1; }, light: async (f: string, out: string) => { read.push(f); await writeFile(out, Buffer.from("small-copy")); },
    fetch: async (_u: string, init: any) => { sent.push(JSON.parse(init.body)); return new Response(JSON.stringify({ usage: { cost: 0.05, prompt_tokens: 6000, completion_tokens: 900 }, choices: [{ message: { content: JSON.stringify(ANSWER) } }] }), { status: 200 }); } };
  const r = await readAnimeReference(sb, d, "u1", ID);
  assert.equal(sent.length, 1); assert.equal(sent[0].model, "google/gemini-4-hydrogen");
  const part = sent[0].messages[0].content[1]; assert.equal(part.type, "video_url"); assert.equal(part.video_url.url, `data:video/mp4;base64,${Buffer.from("small-copy").toString("base64")}`, "the small copy, inline");
  assert.match(sent[0].messages[0].content[0].text, /Watch this 6\.1 s anime clip[\s\S]*never a person's hair, face, clothes or anything worn[\s\S]*In `avoid`, list ONLY their most recognisable visible traits[\s\S]*TEXTURE and finish \(film grain, paper or canvas texture, glow and bloom[\s\S]*Never write the name of any character/);
  assert.deepEqual([r.seconds, r.shots.length, r.shots[1].to, r.roles[0].role], [6.1, 2, 6, "the challenger"]);
  assert.deepEqual(read, ["https://store/u1/clip.mp4?sig", "https://store/u1/clip.mp4?sig"], "ffmpeg reads the clip from a signed link");
  assert.equal(updates.length, 1); assert.equal(updates[0].probe.poster_key, "p.jpg", "the upload's own probe kept"); assert.equal(updates[0].probe.animeref.v, 1);
  await readAnimeReference(sb, d, "u1", ID); assert.equal(sent.length, 1, "the kept read is used");
});

test("a long clip is read to its end: a read that stops early is asked again; an old read without scenes is watched once more, and serves when that fails (owner's 2:46 clip, Dec 24 2026)", async () => {
  const many = (n: number) => ({ ...ANSWER, shots: Array.from({ length: n }, (_, i) => ({ ...ANSWER.shots[0], from: i, to: i + 1 })), scenes: [{ ...ANSWER.scenes[0], to: n }] });
  const run = async (probe: any, answers: any[]) => { const row: any = { id: ID, kind: "video", object_key: "u1/clip.mp4", status: "ready", probe }; const { sb } = db(row); let n = 0;
    const d: any = { env: { FAL_KEY: "k" }, log: () => undefined, probe: async () => 166, light: async (_f: string, out: string) => { await writeFile(out, Buffer.from("x")); }, fetch: async () => { const a = answers[Math.min(n++, answers.length - 1)]; if (!a) throw new Error("busy"); return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(a) } }] }), { status: 200 }); } };
    return { r: await readAnimeReference(sb, d, "u1", ID), asked: () => n }; };
  const full = await run({}, [many(155)]); assert.equal(full.r.shots.length, 155); assert.equal(full.asked(), 1);
  assert.equal((await run({}, [many(160)])).r.shots.at(-1)!.to, 160);
  const again = await run({}, [many(100), many(160)]); assert.equal(again.asked(), 2); assert.equal(again.r.shots.length, 160);
  const short = await run({}, [many(100)]); assert.equal(short.asked(), 2); assert.equal(short.r.shots.length, 100, "still short: used, never an error");
  const { scenes: _s, ...old } = { v: 1, kind: "video", seconds: 166, ...many(60) } as any;
  // (Dec 24 2026: a read from before background people is watched once more, and one with them is kept, "" included)
  const noCrowd = { ...old, scenes: [{ from: 0, to: 60, place: "p", who: "w", what: "x" }] }; assert.equal((await run({ animeref: noCrowd }, [many(160)])).asked(), 1); assert.equal((await run({ animeref: { ...noCrowd, scenes: [{ ...noCrowd.scenes[0], crowd: "" }] } }, [many(160)])).asked(), 0);
  assert.equal((await run({ animeref: old }, [many(160)])).r.shots.length, 160); assert.equal((await run({ animeref: old }, [null])).r.shots.length, 60);
});

test("a clip that cannot be used is refused with a plain reason before anything is asked", async () => {
  const d: any = { env: { FAL_KEY: "k" }, log: () => undefined, probe: async () => 400, light: async () => undefined, fetch: async () => { throw new Error("asked"); } };
  await assert.rejects(readAnimeReference(db({ id: ID, kind: "video", object_key: "k.mp4", status: "ready", probe: {} }).sb, d, "u1", ID), /That clip is 400 seconds/);
  await assert.rejects(readAnimeReference(db({ id: ID, kind: "video", object_key: "k.mp4", status: "uploading" }).sb, d, "u1", ID), /not ready yet/);
  await assert.rejects(readAnimeReference(db({ id: ID, kind: "video", object_key: "k.mp4", status: "ready", probe: {}, bytes: 900_000_000 }).sb, d, "u1", ID), /too big to read \(over 500 MB\)/);
  await assert.rejects(readAnimeReference(db(null).sb, d, "u1", "nope"), /not in your library/);
});

test("the read: unusable answers are null; the writer is told to follow it with the person's cast, or with new originals", () => {
  assert.equal(animeReferenceFrom({ ...ANSWER, style: "" }, "video", 10), null);
  assert.equal(animeReferenceFrom({ ...ANSWER, shots: [] }, "video", 10), null);
  const r = animeReferenceFrom(ANSWER, "video", 60)!;
  assert.match(animeReferenceWords(r, true, 2, 30), /CASTING: the person's characters play these roles: give each role to the character who fits it best[\s\S]*THEIR OWN looks AND THEIR OWN POWERS[\s\S]*uses THEIR OWN closest move instead[\s\S]*The clip's own powers \(its fire, lightning, auras\) are used only by a character who has no powers of their own[\s\S]*It runs 60 s and this film is 30 s: keep its shape/);
  assert.match(animeReferenceWords(r, true, 0, 60), /THE CLIP'S OWN PEOPLE LOOK LIKE THIS \(for you only[\s\S]*the calm one: grey hair bun with a pencil, green hoodie[\s\S]*clearly DIFFERENT from the clip's people above: another hair colour AND hairstyle[\s\S]*follow it beat for beat, at its timing/);
  assert.match(animeReferenceWords({ ...r, seconds: 10 }, true, 0, 30), /fill the extra time with DETAIL in its style/);
  assert.match(ANIME_REF_READER("image", null), /^Study this anime picture/);
});

// (owner, Dec 20 2026: "a red toaster message that alerts the user as to why their run was stopped ... how Kling refused
//  it and how their credits were refunded")
test("a stopped film says why, whose doing it was, and that the credits came back", async () => {
  const { filmWhy } = await import("../src/studio-anime-order.js");
  const named = filmWhy({ code: "anime_engine_refused", detail: "the engine refused piece 2 (10-20 s of the film) 4 times", credits: 478, refunded: true, named: ["Hulk", "Conquest"] });
  assert.equal(named.kind, "refused_character"); assert.equal(named.title, "Kling refused to animate Hulk and Conquest");
  assert.match(named.text, /refused the part at 10-20 s every time we tried[\s\S]*That is Kling's rule, not a fault in your film\. Your 478 credits are back in your balance\./);
  assert.deepEqual([named.from, named.to, named.credits], [10, 20, 478]);
  const scene = filmWhy({ code: "anime_engine_refused", detail: null, credits: 258, refunded: true, named: [] });
  assert.equal(scene.title, "Kling refused part of this film"); assert.match(scene.text, /Kling, the video engine, refused it every time we tried\. We rewrote the part after each refusal[\s\S]*Your 258 credits are back/);
  assert.match(filmWhy({ code: "anime_engine_busy", credits: 100, refunded: true, named: [] }).text, /overloaded[\s\S]*Your 100 credits are back/);
  const ours = filmWhy({ code: "upload", credits: 100, refunded: true, named: [] });
  assert.equal(ours.kind, "ours"); assert.match(ours.text, /on our side[\s\S]*we have been told/);
  assert.match(filmWhy({ code: "upload", credits: 100, refunded: false, named: [] }).text, /Nothing was charged/);
});

// (Dec 26 2026: a customer's 129 s clip saved picture first, sound after; its small copy ran out of time, the cut-off file
//  was sent all the same, and the reader's "403 Blocked by Google" told them five times to try another clip)
test("the small copy is whole or it is not sent: out of time is ours and can be tried again, a file that is no video is theirs", async () => {
  const row = { id: ID, kind: "video", object_key: "k.mov", status: "ready", probe: {}, bytes: 20_000_000 }; let asked = 0; const said: string[] = [];
  const d = (why: string): any => ({ env: { FAL_KEY: "k" }, log: (l: string) => said.push(l), probe: async () => 129.2, light: async (_f: string, out: string) => { await writeFile(out, Buffer.from("half a file")); throw new Error(why); }, fetch: async () => { asked++; throw new Error("asked"); } });
  await assert.rejects(readAnimeReference(db(row).sb, d("process_aborted"), "u1", ID), (e: any) => e.code === "anime_reference_slow" && e.status === 502 && /Your clip is fine[\s\S]*nothing was charged/.test(e.message));
  await assert.rejects(readAnimeReference(db(row).sb, d("media_process_failed"), "u1", ID), (e: any) => e.code === "anime_reference" && /Try an MP4 or MOV/.test(e.message));
  assert.equal(asked, 0, "the reader never sees a cut-off copy"); assert.match(said[0], /small copy not made .*"asset":".*process_aborted/);
  // turned down for real: the reader's own words are kept in the log
  const no: any = { ...d(""), light: async (_f: string, out: string) => { await writeFile(out, Buffer.from("whole")); }, fetch: async () => new Response(JSON.stringify({ error: { message: "Blocked by Google", code: 403 } }), { status: 403 }) };
  await assert.rejects(readAnimeReference(db(row).sb, no, "u1", ID), /the reader turned it down/); assert.match(said.at(-1)!, /reference turned down .*Blocked by Google/);
});

test("the small copy keeps picture and sound together, and a clip with no sound is fine", async () => {
  const { lightCopy } = await import("../src/studio-anime-reference.js"), { command } = await import("../src/video-render.js"), { mkdtemp, rm } = await import("node:fs/promises"), { tmpdir } = await import("node:os"), { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "c8-light-test-"));
  try {
    const src = ["-f", "lavfi", "-i", "testsrc=s=640x360:d=3:r=24"], tone = ["-f", "lavfi", "-i", "sine=d=3"], enc = ["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"];
    await command("ffmpeg", ["-v", "error", "-y", ...src, ...tone, ...enc, "-c:a", "aac", join(dir, "a.mov")]); await command("ffmpeg", ["-v", "error", "-y", ...src, ...enc, join(dir, "b.mov")]);
    const streams = async (f: string) => (await command("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,duration", "-of", "csv=p=0", f])).toString().trim().split("\n").map((l) => { const [t, s] = l.split(","); return [t, Math.round(Number(s))]; });
    await lightCopy(join(dir, "a.mov"), join(dir, "a.mp4"), 3); assert.deepEqual(await streams(join(dir, "a.mp4")), [["video", 3], ["audio", 3]]);
    await lightCopy(join(dir, "b.mov"), join(dir, "b.mp4"), 3); assert.deepEqual(await streams(join(dir, "b.mp4")), [["video", 3]]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("a clip that stops on a black screen (the owner's painted clip, Dec 27 2026): the black is not one of its shots", () => {
  const r = animeReferenceFrom(ANSWER, "video", 60)!, shot = (from: number, to: number, what: string) => ({ from, to, camera: "static", what, effects: "", sound: "" }), base = [shot(0, 5, "A builder lifts a stone."), shot(5, 9, "He sets it down."), shot(9, 20, "He opens the door.")];
  const clip = (...end: ReturnType<typeof shot>[]) => ({ ...r, seconds: 24, shots: [...base, ...end], scenes: [{ from: 0, to: 20, place: "a valley", who: "", crowd: "", what: "He builds." }, { from: 20, to: 24, place: "", who: "", crowd: "", what: "The screen cuts to solid black." }] });
  for (const what of ["The screen cuts to solid black.", "Black screen.", "The screen fades to black.", "Cut to black", "The frame is completely black.", "Solid black", "The image fades out to a black screen."]) {
    const c = clip(shot(20, 24, what)), o = offBlankEnd(c); assert.equal(o.shots.length, 3, what); assert.equal(o.seconds, 20); assert.equal(o.scenes!.length, 1); assert.equal(c.shots.length, 4, "the saved read is not touched");
    for (const use of ["follow", "inspire"] as const) { const w = animeReferenceWords(c, use, 0, 30); assert.doesNotMatch(w, new RegExp(what.replace(/[.]/g, "\\."))); assert.match(w, /with no black screen after it/); }
    assert.match(animeReferenceWords(c, "follow", 0, 30), /It runs 20 s and this film is 30 s/); }
  // a real last picture stays, whatever it says about black; so does a black moment inside the clip
  for (const what of ["She takes his hand as the screen fades to black.", "The black dragon lands.", "A black screen lights up with his face.", "He fades into the dark.", "The black cat."]) assert.equal(offBlankEnd(clip(shot(20, 24, what))).shots.length, 4, what);
  const mid = { ...r, seconds: 24, shots: [base[0], shot(5, 6, "Cut to black."), base[2]] }; assert.equal(offBlankEnd(mid), mid); assert.doesNotMatch(animeReferenceWords(mid, "follow", 0, 30), /with no black screen after it/);
});

test("ink flashes are written only into a film whose clip has them", () => {
  const r = { ...animeReferenceFrom(ANSWER, "video", 60)!, style: "A soft painted storybook look with wobbly brown lines and muted greens; motion on slightly stepped frames, debris with grey smears." }, shot = (effects: string) => [{ from: 0, to: 5, camera: "static", what: "A stone grazes his cheek.", effects, sound: "" }, { from: 5, to: 10, camera: "static", what: "He lifts it.", effects: "", sound: "" }];
  for (const use of ["follow", "look", "inspire"] as const) {
    assert.match(animeReferenceWords({ ...r, shots: shot("tiny painted red droplets") }, use, 0, 30), /THE CLIP HAS NO IMPACT FRAMES/, use);
    for (const e of ["impact frames", "a white flash", "inverted frames", "black ink splatter"]) assert.equal(refFlashes({ ...r, shots: shot(e) }), true, e);
    assert.doesNotMatch(animeReferenceWords({ ...r, shots: shot("inverted impact frames, speed lines") }, use, 0, 30), /NO IMPACT FRAMES/, use);
    assert.doesNotMatch(animeReferenceWords({ ...r, kind: "image", seconds: null, shots: [] }, use, 0, 30), /NO IMPACT FRAMES/, "a still cannot say"); }
  assert.doesNotMatch(animeReferenceWords({ ...r, style: `${r.style} Heavy white ink flash impact frames.`, shots: shot("") }, "follow", 0, 30), /NO IMPACT FRAMES/);
});
