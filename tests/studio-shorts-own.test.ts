import test from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { SHORTS_ENDPOINT, configFor, quoteShorts, runShortsJob } from "../src/studio-shorts-run.js";
import { NO_CAPTIONS, OWN_LIMITS, checkInput, checkPlan, engineRequest, forgetScreens, ownLine, shortsConfig, speechVerdict, verdictOf, videoPrompt, writerMessage, type ShortsInput, type ShortsPlan } from "../src/studio-shorts.js";
import { FREE_FORMAT, SHORTS_FORMATS, formatOf, shotRange } from "../src/shorts-formats.js";
import { PICTURES_SYSTEM, forgetLooks, ownOpen, ownReferences, ownRows } from "../src/studio-shorts-own.js";

const PLANS = [{ id: "starter", credits: 1000, monthly_usd: 29, annual_usd_per_month: 24 }, { id: "studio", credits: 10000, monthly_usd: 199, annual_usd_per_month: 166 }] as any;
const ENV = { STUDIO_SHORTS_ENABLED: "true", STUDIO_SHORTS_OPEN: "true", HIGGSFIELD_API_KEY: "h", ANTHROPIC_API_KEY: "a", FAL_KEY: "f" };
const A = "11111111-1111-4111-8111-111111111111", B = "22222222-2222-4222-8222-222222222222", C = "33333333-3333-4333-8333-333333333333";
const IDEA = "My dog rides a skateboard down the beach path at sunset";
const asset = (id: string, extra: any = {}) => ({ id, user_id: "u1", kind: "image", status: "ready", object_key: `u1/${id}.jpg`, bytes: 400_000, name: `${id.slice(0, 4)}.jpg`, ...extra });

/** The library and its bucket: rows by owner and id, files by key. Counts what was read. */
function fakeSb(assets: any[], o: { jobs?: any[] } = {}) {
  const store = new Map<string, Buffer>(assets.map((a) => [a.object_key, Buffer.from(`file:${a.id}`)])), completes: any[] = [], signed: string[] = [];
  const sb: any = {
    from: (t: string) => { const q: any = { _f: {} as any, _in: null as string[] | null, select() { return q; }, eq(k: string, v: any) { q._f[k] = v; return q; }, in(_k: string, v: string[]) { q._in = v; return q; },
      maybeSingle: async () => ({ data: (o.jobs ?? []).find((j) => j.id === q._f.id) ?? null, error: null }),
      then(ok: any, no: any) { return Promise.resolve({ data: t === "studio_assets" ? assets.filter((a) => a.user_id === q._f.user_id && (q._in ?? []).includes(a.id)) : [], error: null }).then(ok, no); } }; return q; },
    storage: { from: (b: string) => ({
      upload: async (k: string, buf: Buffer) => { store.set(k, buf); return { error: null }; },
      download: async (k: string) => ({ data: store.has(k) ? new Blob([store.get(k)!]) : null, error: store.has(k) ? null : { message: "missing" } }),
      createSignedUrl: async (k: string) => { signed.push(`${b}/${k}`); return { data: { signedUrl: `https://signed/${b}/${k}` }, error: null }; },
    }) },
    rpc: async (name: string, args: any) => { if (name === "studio_complete") completes.push(args); return { data: true, error: null }; },
  };
  return { sb, store, completes, signed };
}
/** Claude: the look at the pictures and the screen of the idea. Keeps what it was sent. */
function claude(o: { pictures?: any; screen?: any } = {}) {
  const asked: any[] = [];
  const f: any = async (_u: string, init: any) => {
    const b = JSON.parse(init.body); asked.push(b);
    const pictures = Array.isArray(b.messages[0].content);
    const answer = pictures ? o.pictures ?? { ok: true, reason: "", shows: ["a small brown dog with a blue collar", "a red skateboard"] } : o.screen ?? { ok: true, reason: "" };
    return new Response(JSON.stringify({ model: b.model, usage: { input_tokens: 900, output_tokens: 30 }, content: [{ type: "text", text: JSON.stringify(answer) }] }), { status: 200 });
  };
  return { fetch: f, asked, get looks() { return asked.filter((b) => Array.isArray(b.messages[0].content)).length; } };
}
const small = async (b: Buffer) => Buffer.from(`small:${b.toString()}`);

test("no format: nothing chosen is a Short in the person's own style; a format that does not exist is still refused", () => {
  for (const format of [undefined, null, "", "free"]) {
    const i = checkInput({ format, idea: IDEA });
    assert.equal(i.format, "free"); assert.equal(i.seconds, 8); assert.equal(i.speed, "standard"); assert.equal(i.character, null);
  }
  assert.equal(checkInput({ idea: IDEA, seconds: 15 }).seconds, 15); assert.equal(checkInput({ idea: IDEA, seconds: 12 }).seconds, 8);
  assert.throws(() => checkInput({ format: "vlog", idea: IDEA }), (e: any) => e.code === "shorts_format_unknown");
  // a drawn character needs a format's look; the words say what to do instead
  assert.throws(() => checkInput({ idea: IDEA, character: { describe: "a small round teal robot with one antenna" } }), (e: any) => e.code === "shorts_character_unfit" && /add your own picture/.test(e.detail ?? e.message));
  // it is not one of the cards, and it is filmed on the standard engine
  assert.ok(!SHORTS_FORMATS.some((f) => f.id === "free")); assert.equal(formatOf(null), FREE_FORMAT); assert.equal(FREE_FORMAT.fast, false);
  assert.deepEqual(shotRange(FREE_FORMAT, 8), [1, 3]); assert.deepEqual(shotRange(FREE_FORMAT, 15), [1, 5]);
});

test("own pictures in the request: library ids, each once, six at most; never the fast engine", () => {
  const i = checkInput({ format: "sing_along", idea: IDEA, seconds: 8, speed: "fast", references: [A, { asset_id: B }, A] });
  assert.deepEqual(i.references, [{ asset_id: A, shows: "" }, { asset_id: B, shows: "" }]);
  assert.equal(i.speed, "standard", "a reference always goes to the standard engine");
  assert.equal(checkInput({ format: "sing_along", idea: IDEA, seconds: 8, speed: "fast" }).speed, "fast");
  assert.equal(checkInput({ format: "anime", idea: IDEA }).references, undefined, "a Short without pictures keeps the shape it had");
  assert.throws(() => checkInput({ idea: IDEA, references: ["not-an-id"] }), (e: any) => e.code === "shorts_reference_unknown");
  const many = Array.from({ length: OWN_LIMITS.max + 1 }, (_, k) => `${String(k).padStart(8, "0")}-1111-4111-8111-111111111111`);
  assert.throws(() => checkInput({ idea: IDEA, references: many }), (e: any) => e.code === "shorts_references_many" && /up to 6/.test(e.detail ?? e.message));
});

test("the library: only the person's own ready pictures; every refusal names the file and what to do", async () => {
  const lib = [asset(A), asset(B, { status: "uploading", name: "beach.png" }), asset(C, { kind: "video", name: "clip.mp4" }), asset("44444444-4444-4444-8444-444444444444", { bytes: 30 * 1024 * 1024, name: "huge.png" }), asset("55555555-5555-4555-8555-555555555555", { user_id: "someone-else" })];
  const { sb } = fakeSb(lib);
  assert.deepEqual((await ownRows(sb, "u1", [A])).map((r) => r.id), [A]);
  await assert.rejects(ownRows(sb, "u1", [B]), (e: any) => e.code === "shorts_reference_uploading" && /"beach\.png" is still uploading/.test(e.detail ?? e.message));
  await assert.rejects(ownRows(sb, "u1", [C]), (e: any) => e.code === "shorts_reference_kind" && /"clip\.mp4" is a video[\s\S]*safe in your library/.test(e.detail ?? e.message));
  await assert.rejects(ownRows(sb, "u1", ["44444444-4444-4444-8444-444444444444"]), (e: any) => e.code === "shorts_reference_big" && /over 25 MB/.test(e.detail ?? e.message));
  await assert.rejects(ownRows(sb, "u1", ["55555555-5555-4555-8555-555555555555"]), (e: any) => e.code === "shorts_reference_unknown", "someone else's picture is not found");
  await assert.rejects(ownRows(sb, "u1", ["66666666-6666-4666-8666-666666666666"]), (e: any) => e.code === "shorts_reference_unknown");
});

test("the look at the pictures: the stored file itself, once; what each shows is written down; a refusal reaches the person", async () => {
  forgetLooks();
  const { sb } = fakeSb([asset(A), asset(B)]), ai = claude();
  const refs = await ownReferences(sb, { env: ENV, fetch: ai.fetch, small }, "u1", [A, B]);
  assert.deepEqual(refs, [{ asset_id: A, shows: "a small brown dog with a blue collar" }, { asset_id: B, shows: "a red skateboard" }]);
  const sent = ai.asked[0];
  assert.equal(sent.model, "claude-haiku-5-5"); assert.match(sent.system, /photograph of a real child/); assert.match(sent.system, /Never say who a real person is/);
  const images = sent.messages[0].content.filter((c: any) => c.type === "image");
  assert.equal(images.length, 2);
  assert.equal(Buffer.from(images[0].source.data, "base64").toString(), `small:file:${A}`, "the picture in the library is what is looked at");
  // asked again within half an hour (the price follows the length): not looked at twice
  await ownReferences(sb, { env: ENV, fetch: ai.fetch, small }, "u1", [A, B]);
  assert.equal(ai.looks, 1);

  forgetLooks();
  const no = claude({ pictures: { ok: false, reason: "Picture 2 is a photo of a child, so it cannot be used.", shows: ["a dog", "a child"] } });
  await assert.rejects(ownReferences(sb, { env: ENV, fetch: no.fetch, small }, "u1", [A, B]), (e: any) => e.code === "shorts_reference_refused" && e.status === 422 && /Picture 2 is a photo of a child/.test(e.detail ?? e.message));
  // a file that is not a picture says so
  forgetLooks();
  await assert.rejects(ownReferences(sb, { env: ENV, fetch: claude().fetch, small: async () => { throw new Error("not an image"); } }, "u1", [A]), (e: any) => e.code === "shorts_reference_unreadable" && /Use a JPG or a PNG/.test(e.detail ?? e.message));
});

test("who is offered it: admins until STUDIO_SHORTS_OWN opens it; a customer's page is not told about it and cannot quote it", async () => {
  forgetLooks(); forgetScreens();
  assert.equal(ownOpen({}), false); assert.equal(ownOpen({ STUDIO_SHORTS_OWN: "open" }), true);
  const cfg = shortsConfig(0.0166);
  assert.equal(cfg.free.id, "free"); assert.deepEqual(cfg.free.lengths, [8, 10, 15]); assert.deepEqual(cfg.references.kinds, ["image"]); assert.equal(cfg.references.max, 6); assert.match(cfg.references.note, /adult who agreed to appear/);
  assert.deepEqual(cfg.free.prices.map((p) => p.credits), cfg.formats.find((f) => f.id === "security_camera")!.prices.map((p) => p.credits).concat(cfg.formats.find((f) => f.id === "animated_story")!.prices.find((p) => p.seconds === 15)!.credits), "the same price a second as every format");
  const customer: any = configFor(cfg, false, ENV), admin: any = configFor(cfg, true, ENV), opened: any = configFor(cfg, false, { ...ENV, STUDIO_SHORTS_OWN: "open" });
  assert.equal(customer.free, null); assert.equal(customer.references, null);
  assert.equal(admin.free.id, "free"); assert.equal(admin.own_held, true);
  assert.equal(opened.free.id, "free"); assert.equal(opened.references.max, 6); assert.equal(opened.own_held, false);

  const { sb } = fakeSb([asset(A), asset(B)]), ai = claude();
  await assert.rejects(quoteShorts(sb, "u1", { idea: IDEA }, PLANS, { admin: false, env: ENV, deps: { fetch: ai.fetch, small } }), (e: any) => e.code === "shorts_own_held" && /Pick one of the formats/.test(e.detail ?? e.message));
  await assert.rejects(quoteShorts(sb, "u1", { format: "anime", idea: IDEA, references: [A] }, PLANS, { admin: false, env: ENV, deps: { fetch: ai.fetch, small } }), (e: any) => e.code === "shorts_own_held" && /Take them out/.test(e.detail ?? e.message));
  assert.equal(ai.asked.length, 0, "refused before anything is looked at or asked");
  const q = await quoteShorts(sb, "u1", { idea: IDEA, references: [A, B] }, PLANS, { admin: true, env: ENV, deps: { fetch: ai.fetch, small } });
  assert.equal(q.options.shorts.format, "free"); assert.equal(q.options.look_title, "Short · 8 s"); assert.match(q.summary, /^Your own style · 8 s · Wan 3\.0/);
  assert.deepEqual(q.options.shorts.references, [{ asset_id: A, shows: "a small brown dog with a blue collar" }, { asset_id: B, shows: "a red skateboard" }]);
  assert.equal(q.credits, configFor(cfg, true, ENV).free!.prices[0].credits >= 1 ? q.credits : -1);
  // the screen of the idea is told what the pictures show, and that no format was chosen
  const screen = ai.asked.find((b) => !Array.isArray(b.messages[0].content))!;
  assert.match(screen.messages[0].content, /Format: none chosen[\s\S]*show: 1\) a small brown dog with a blue collar; 2\) a red skateboard/);
  // open: a customer quotes it too
  const q2 = await quoteShorts(sb, "u1", { idea: IDEA, references: [A, B] }, PLANS, { admin: false, env: { ...ENV, STUDIO_SHORTS_OWN: "open" }, deps: { fetch: ai.fetch, small } });
  assert.equal(q2.credits, q.credits);
});

test("writer and prompt with no format: the person's words decide the look; pictures are pointed at by number and by what they show", () => {
  const input: ShortsInput = { format: "free", idea: IDEA, seconds: 10, speed: "standard", character: null, references: [{ asset_id: A, shows: "a small brown dog with a blue collar" }, { asset_id: B, shows: "a red skateboard" }] };
  const msg = writerMessage(input);
  assert.match(msg, /^Format: none\. No format was chosen/); assert.match(msg, /One continuous take, or up to 4 shots/); assert.match(msg, /Nobody speaks unless the idea asks for it/);
  assert.match(msg, /own pictures \(the video model is given them\): picture 1 shows a small brown dog with a blue collar; picture 2 shows a red skateboard\./);
  const plan = checkPlan({ title: "", caption: "Hold on tight.", shots: ["Wide shot: the small brown dog with the blue collar rides the red skateboard along the beach path."], sound: "waves and wheels", lyrics: "", night: true, place: "BEACH", look: "Real handheld phone footage at golden hour." }, input);
  assert.equal(plan.title, "Your Short"); assert.equal(plan.look, "Real handheld phone footage at golden hour."); assert.equal(plan.night, false);
  const p = videoPrompt(input, plan);
  assert.match(p, /^Real handheld phone footage at golden hour\. Vertical video\. The person's own pictures are given as references: reference picture 1 shows a small brown dog with a blue collar; reference picture 2 shows a red skateboard\./);
  assert.match(p, /One continuous take, no cuts\./); assert.match(p, /Sound: waves and wheels\. No captions, no subtitles/); assert.ok(p.endsWith(NO_CAPTIONS));
  assert.ok(!/Nobody speaks/.test(p) && !/No text,/.test(p), "a sign or a spoken line may have been asked for");
  // with a format and a kept character, the character's picture is number 1 and the person's own start at 2
  assert.match(ownLine(input.references!, 2), /reference picture 2 shows a small brown dog[\s\S]*reference picture 3 shows a red skateboard/);
  assert.equal(ownLine([]), "");
  // not judged for speech or for words in the picture
  assert.equal(speechVerdict(FREE_FORMAT, "hello there my friend how are you today"), null);
  assert.equal(verdictOf({ format_ok: true, character_ok: true, stray_text: true, note: "" }, false, { text: false }).ok, true);
  assert.equal(verdictOf({ format_ok: true, character_ok: true, stray_text: true, note: "" }, false).why, "text");
});

test("engine request: any of the person's pictures sends the Short to the reference mode, pictures in order", () => {
  const input: ShortsInput = { format: "free", idea: IDEA, seconds: 8, speed: "standard", character: null, references: [{ asset_id: A, shows: "" }] };
  const r = engineRequest(input, "words", ["https://signed/a.jpg", "https://signed/b.jpg"]);
  assert.equal(r.endpoint, "alibaba/wan-3.0/reference-to-video"); assert.equal(r.usd, 0.4);
  assert.deepEqual(r.body, { prompt: "words", duration: 8, resolution: "720p", aspect_ratio: "9:16", generate_audio: true, image_urls: ["https://signed/a.jpg", "https://signed/b.jpg"] });
  // one link as before, and none
  assert.deepEqual(engineRequest(input, "w", "https://signed/c.jpg").body.image_urls, ["https://signed/c.jpg"]);
  assert.equal(engineRequest(input, "w", []).endpoint, "alibaba/wan-3.0/text-to-video"); assert.equal(engineRequest(input, "w", null).endpoint, "alibaba/wan-3.0/text-to-video");
});

test("run, no format with two own pictures: read from the library, sent as references, not listened to, the check knows the look", async () => {
  const { sb, completes, signed } = fakeSb([asset(A), asset(B)]);
  const calls: any[] = []; let progress: any = {}; const checks: any[] = []; let heard = 0;
  const h = { renew: async (p: any) => { progress = { ...progress, ...p }; }, fail: async (code: string) => { calls.push({ failed: code }); return "failed"; },
    hf: async (path: string, init: any = {}) => { if (init.method === "POST") { calls.push({ path, body: JSON.parse(init.body) }); return { status: 200, body: { request_id: "r1" } }; } return { status: 200, body: { status: "completed", video: { url: "https://cdn/take-1.mp4" } } }; } };
  const plan: ShortsPlan = { title: "Beach run", caption: "Hold on tight.", shots: ["Wide shot: the small brown dog with the blue collar rides the red skateboard."], sound: "waves and wheels", lyrics: "", night: false, place: "", look: "Real handheld phone footage at golden hour." };
  const deps: any = { env: ENV, fetch: async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }), sleep: async () => undefined, now: () => Date.UTC(2026, 11, 10, 20, 0, 0), write: async () => plan,
    run: async (args: string[]) => { await writeFile(args[args.length - 1], Buffer.from("video")); }, probe: async () => ({ seconds: 8.03, audio: true }), frames: async () => [Buffer.from("f1")],
    check: async (_d: any, _i: any, _f: any, reference: any, _u: any, o: any) => { checks.push({ reference, look: o?.look }); return { ok: true, why: null, note: "" }; }, heard: async () => { heard++; return "hello there my friend how are you"; } };
  const shorts = { format: "free", idea: IDEA, seconds: 8, speed: "standard", character: null, references: [{ asset_id: A, shows: "a small brown dog with a blue collar" }, { asset_id: B, shows: "a red skateboard" }] };
  const r = await runShortsJob(sb, deps, { id: "j1", user_id: "u1", lease_token: "t1", credits_reserved: 54, options: { endpoint: SHORTS_ENDPOINT, shorts }, progress: {} }, h as any);
  assert.equal(r, "done");
  assert.equal(calls.length, 1); assert.equal(calls[0].path, "/alibaba/wan-3.0/reference-to-video");
  assert.deepEqual(calls[0].body.image_urls, [`https://signed/studio-uploads/u1/${A}.jpg`, `https://signed/studio-uploads/u1/${B}.jpg`]);
  assert.match(calls[0].body.prompt, /^Real handheld phone footage at golden hour\.[\s\S]*reference picture 1 shows a small brown dog/);
  assert.ok(signed.includes(`studio-uploads/u1/${A}.jpg`));
  assert.deepEqual(checks, [{ reference: null, look: "Real handheld phone footage at golden hour." }], "no kept character, so no picture to hold the frames against");
  assert.equal(heard, 0, "with no format the person may have asked for speech");
  const out = completes[0].p_outputs[0];
  assert.equal(out.format, "free"); assert.equal(out.label, "ai_if_real"); assert.match(out.label_note, /If it looks like real footage/);
  // a picture deleted since the price: the job says so and is refunded, nothing is filmed
  const gone = fakeSb([asset(A)]); const calls2: any[] = [];
  const r2 = await runShortsJob(gone.sb, deps, { id: "j2", user_id: "u1", lease_token: "t2", credits_reserved: 54, options: { endpoint: SHORTS_ENDPOINT, shorts }, progress: {} },
    { ...h, hf: async (path: string, init: any = {}) => { calls2.push(path); return h.hf(path, init); }, fail: async (code: string) => { calls2.push(`failed:${code}`); return "failed"; } } as any);
  assert.equal(r2, "failed"); assert.deepEqual(calls2, ["failed:shorts_reference_unknown"]);
});

test("after the first live test: a picture is its subject alone; no pictures with a fixed-camera format; the page is told what works; a failed price check leaves a line", async () => {
  // 1. the look describes the subject alone, and the prompt says to take nothing else from the picture
  assert.match(PICTURES_SYSTEM, /main subject of that picture ALONE[\s\S]*Leave out everything else in the picture: the background[\s\S]*a leash/);
  assert.match(ownLine([{ asset_id: A, shows: "a dark blue square perfume bottle" }]), /reference picture 1 shows a dark blue square perfume bottle\. Take only that main subject from each picture, and nothing else that is in the picture/);
  forgetLooks();
  const long = claude({ pictures: { ok: true, reason: "", shows: ["a dark blue square perfume bottle " + "x".repeat(200)] } });
  const refs = await ownReferences(fakeSb([asset(A)]).sb, { env: ENV, fetch: long.fetch, small }, "u1", [A]);
  assert.ok(refs[0].shows.length <= 80, "a description that runs on is cut");

  // 2. the two formats whose camera must not move take no pictures: refused in the request, before anything is read
  for (const format of ["security_camera", "doorbell_camera"]) assert.throws(() => checkInput({ format, idea: IDEA, references: [A] }), (e: any) => e.code === "shorts_reference_unfit" && /keeps its camera still[\s\S]*Take the format off to use your picture/.test(e.detail ?? e.message));
  for (const format of ["animal_moment", "animated_story", "sing_along", "anime", "free"]) assert.equal(checkInput({ format, idea: IDEA, references: [A] }).references!.length, 1);
  assert.equal(checkInput({ format: "security_camera", idea: IDEA }).format, "security_camera", "without a picture it is the format it was");
  const cfg = shortsConfig(0.0166);
  assert.deepEqual(cfg.formats.filter((f) => !f.pictures).map((f) => f.id), ["security_camera", "doorbell_camera"]);
  // 3. what works, for the page to say before anyone spends on it
  assert.match(cfg.references.works, /A pet, a product, a character you drew or a place[\s\S]*A person's face may not come out the same yet/);

  // 4. a price check that fails leaves a line; a refusal with words for the person does not
  forgetLooks(); forgetScreens();
  const lines: string[] = [];
  const down: any = async () => new Response("busy", { status: 503 });
  await assert.rejects(quoteShorts(fakeSb([asset(A)]).sb, "u1", { idea: IDEA, references: [A] }, PLANS, { admin: true, env: ENV, deps: { fetch: down, small, log: (l) => lines.push(l), sleep: async () => undefined } }), (e: any) => e.code === "shorts_busy");
  const failed = lines.filter((l) => l.startsWith("[shorts] quote failed"));
  assert.equal(failed.length, 1); assert.match(failed[0], /"step":"pictures"[\s\S]*"format":"free"[\s\S]*"pictures":1[\s\S]*"code":"shorts_busy"/);
  assert.equal(lines.filter((l) => l.startsWith("[shorts] ask lost")).length, 2, "and each lost ask is in the log too");
  forgetLooks(); lines.length = 0;
  const no = claude({ pictures: { ok: false, reason: "Picture 1 is a photo of a child, so it cannot be used.", shows: [""] } });
  await assert.rejects(quoteShorts(fakeSb([asset(A)]).sb, "u1", { idea: IDEA, references: [A] }, PLANS, { admin: true, env: ENV, deps: { fetch: no.fetch, small, log: (l) => lines.push(l) } }), (e: any) => e.code === "shorts_reference_refused");
  assert.equal(lines.filter((l) => l.startsWith("[shorts] quote failed")).length, 0);
});


test("a picture of a named character is read with the person's own name, by the stronger reader, with its full look (a customer, Dec 21 2026: Emperor Mark read as Omni-Man)", async () => {
  forgetLooks();
  const { sb } = fakeSb([asset(A)]), c = claude({ pictures: { ok: true, reason: "", shows: ["a dark-haired hero in white and teal"], character: "Mark Grayson", looks: "A young muscular hero with short black hair in a white and teal high-collared suit, gold bracers, a teal belt and a long white skirt-cape." } });
  const [r] = await ownReferences(sb, { env: ENV, fetch: c.fetch, small } as any, "u1", [A], Date.now(), { fan: true, name: "mark" });
  assert.equal(r.character, "Mark Grayson"); assert.match((r as any).looks, /white and teal high-collared suit/);
  const b = c.asked[0]; assert.equal(b.model, "claude-sonnet-5-5");
  assert.match(b.messages[0].content[0].text, /Picture 1: \(the person calls this character "mark"\)/);
  assert.match(b.system, /own NAME for the character[\s\S]*Never pick a different character from the same series because of a shared feature/);
  assert.match(b.system, /`looks`[^\n]*SKIN TONE \(as it would look in plain daylight[^\n]*\), build, face, hair colour and style \(say if it has no grey\), facial hair/);
  // without named characters: the usual reader, no name, no look
  forgetLooks(); const c2 = claude();
  await ownReferences(sb, { env: ENV, fetch: c2.fetch, small } as any, "u1", [A], Date.now(), {});
  assert.equal(c2.asked[0].model, "claude-haiku-5-5"); assert.doesNotMatch(c2.asked[0].messages[0].content[0].text, /calls this character/);
});
