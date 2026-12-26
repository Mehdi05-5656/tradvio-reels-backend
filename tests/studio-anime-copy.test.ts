// Copy an animation (Dec 21 2026; src/studio-anime-copy.ts, docs/anime/COPY_ANIMATION_PLAN.md).
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyShape, pictureOf, copyLabel, pickTimes, picksFrom, COPY_PICK_FRAMES, candidateSeconds, copyBox, copyCasting, copyChoiceOf, copyDrawPrompt, copyForPage, copyName, cropOf, quoteCopyCharacter, readAnimeCopy, COPY_CHARACTER_USD, animeCopyOpen, designCopyCharacters, styledDrawPrompt, styleFrames, whole } from "../src/studio-anime-copy.js";
import { animeReferenceWords, type AnimeReference } from "../src/studio-anime-reference.js";
import { screenplayAsk } from "../src/studio-anime-screenplay.js";
import { fanAllowed, animeScope } from "../src/studio-anime-scope.js";
import { quoteCast, counted, filmOnly, FILM_ONLY_KEEP, castMax, CARTOON_LIMITS } from "../src/studio-cartoon.js";
import { PLANS } from "../src/studio.js";
import { creditsForCost, creditValueFloor } from "../src/studio-pricing.js";

const CLIP = "11111111-1111-4111-8111-111111111111", ONE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const KEPT = { v: 1, picked: true, shape: "9:16", characters: [
  { role: "the white-and-teal caped emperor", name: "Mark Grayson", looks: "black hair, white and teal suit, long white cape", known: "Mark Grayson, Invincible", at: 28, box: [0.2, 0.3, 0.4, 0.5], crop_key: "u1/copy/c/c1.jpg", frame_key: "u1/copy/c/c1-frame.jpg" },
  { role: "the lantern-bearing fox warrior", name: "Lantern-bearing fox warrior", looks: "a small fox spirit in a blue vest with a paper lantern", known: null, at: 1, box: [0, 0, 1, 1], crop_key: "u1/copy/c/c2.jpg", frame_key: "u1/copy/c/c2-frame.jpg" }] };
const REF: AnimeReference = { v: 1, kind: "video", seconds: 46.1, story: "The challenger ambushes the calm ruler.", world: "A frozen lake under mountains.", style: "Clean lines, flat shading.",
  roles: [{ role: "the challenger", does: "flies in fast", avoid: "red armour, black moustache" }], shots: [{ from: 0, to: 4, camera: "wide", what: "two figures face off on the ice", effects: "", sound: "wind" }] };
function memDb(o: { kept?: any; cast?: any[] } = {}) {
  const t: Record<string, any[]> = { studio_assets: [{ id: CLIP, user_id: "u1", kind: "video", object_key: "u1/clip.mp4", status: "ready", probe: { animeref: { scenes: [], ...REF, at: "x" }, ...(o.kept ? { animecopy: o.kept } : {}) } }],
    studio_shows: o.cast ? [{ id: ONE, user_id: "u1", name: "One-offs", look: "anime", studio: "anime", state: "live", cast: o.cast, bible: { oneoff: true }, created_at: "c", updated_at: "u" }] : [] };
  const sb: any = { storage: { from: () => ({ createSignedUrl: async (k: string) => ({ data: { signedUrl: `https://s/${k}` } }) }) },
    from: (name: string) => { const table = t[name] ?? (t[name] = []); let rows = [...table], up: any = null;
      const q: any = { select: () => q, eq: (c: string, v: any) => { rows = /->>/.test(c) ? rows.filter((r) => String(r[c.split("->>")[0]]?.[c.split("->>")[1]]) === String(v)) : rows.filter((r) => r[c] === undefined || r[c] === v); return q; },
        neq: () => q, in: () => q, order: () => q, limit: () => q,
        maybeSingle: async () => { if (up) for (const r of rows) Object.assign(r, up); return { data: rows[0] ?? null, error: null }; },
        then: (res: any) => { if (up) { for (const r of rows) Object.assign(r, up); return res({ error: null }); } return res({ data: rows, error: null }); },
        insert: (v: any) => { const row = { id: name === "studio_shows" ? ONE : "x", state: "live", created_at: "c", updated_at: "u", cast: [], ...v }; table.push(row); rows = [row]; return q; },
        update: (v: any) => { up = v; return q; } };
      return q; } };
  return { sb, t };
}

test("copy: boxes, crops and frame times are read safely", () => {
  assert.deepEqual(copyBox([0.2, 0.3, 0.4, 0.5]), [0.2, 0.3, 0.4, 0.5]);
  assert.deepEqual(copyBox([0.9, 0.9, 0.5, 0.5]), [0.9, 0.9, 0.09999999999999998, 0.09999999999999998], "kept inside the frame");
  assert.deepEqual(copyBox("nonsense"), [0, 0, 1, 1]); assert.deepEqual(copyBox([0.1, 0.1, 0.01, 0.5]), [0, 0, 1, 1], "a sliver is the whole frame");
  const [x, y, w, h] = cropOf([0.2, 0.3, 0.4, 0.5], 1920, 1080);
  assert.deepEqual([x, y], [268, 259]); assert.ok(w % 2 === 0 && h % 2 === 0 && x + w <= 1920 && y + h <= 1080, "even and inside");
  assert.deepEqual(candidateSeconds(28, 46.1), [27.4, 27.7, 28, 28.3, 28.6]);
  assert.deepEqual(candidateSeconds(0.1, 46.1), [0, 0.1, 0.4, 0.7], "never before the start, no repeats");
  assert.ok(candidateSeconds(46.05, 46.1).every((s) => s <= 46.02), "never past the end");
});

test("copy: names, the exact-copy request, casting and choices", () => {
  assert.equal(copyName("the white-and-teal caped emperor", "Mark Grayson, Invincible"), "Mark Grayson");
  assert.equal(copyName("the lantern-bearing fox warrior", null), "Lantern-bearing fox warrior");
  const p = copyDrawPrompt("a fox in a blue vest");
  assert.match(p, /THIS EXACT CHARACTER/); assert.match(p, /a fox in a blue vest/); assert.doesNotMatch(p, /Invincible|Mark Grayson/, "no name goes to the engine");
  assert.equal(copyCasting([{ role: "the emperor", name: "Mark Grayson", copied: true }, { role: "the fox", name: null, copied: false }, { role: "the rival", name: "Kai", copied: false }]),
    "the emperor is played by Mark Grayson (the clip's own character, copied: keep their look exactly as in the cast); the fox is played by a NEW ORIGINAL character of your own design; the rival is played by Kai.");
  assert.deepEqual(copyChoiceOf({ characters: "mix", setting: "new", setting_text: "  a rainy   rooftop ", story: "new" }), { characters: "mix", setting: "new", setting_text: "a rainy rooftop", story: "new" });
  assert.deepEqual(copyChoiceOf({ characters: "x", setting: "y" }), { characters: "same", setting: "same", story: "same" }, "anything unknown is the same");
  assert.equal(copyChoiceOf(null), null);
});

test("copy: the reference words take the person's casting, and drop the rule against the clip's people", () => {
  const plain = animeReferenceWords(REF, true, 0, 30);
  assert.match(plain, /Never copy the clip's characters' looks or names/); assert.match(plain, /THE CLIP'S OWN PEOPLE LOOK LIKE THIS/);
  const copied = animeReferenceWords(REF, true, 2, 30, "the challenger is played by Mark Grayson (the clip's own character, copied: keep their look exactly as in the cast).");
  assert.match(copied, /CASTING \(the person's choice; follow it exactly\): the challenger is played by Mark Grayson/);
  assert.doesNotMatch(copied, /Never copy the clip's characters|THE CLIP'S OWN PEOPLE LOOK LIKE THIS|invent ORIGINAL characters/);
});

test("copy: the read kept on the upload is used again, and the page gets signed crops", async () => {
  const { sb } = memDb({ kept: KEPT });
  const r = await readAnimeCopy(sb, { env: { FAL_KEY: "f" }, fetch: async () => { throw new Error("not called"); } } as any, "u1", CLIP);
  assert.deepEqual([r.shape, r.seconds, r.story, r.characters.length], ["9:16", 46.1, REF.story, 2]);
  const page = await copyForPage(sb, r);
  assert.deepEqual(page.characters.map((c) => [c.index, c.name, c.known, c.crop_url]), [[0, "Mark Grayson", "Mark Grayson, Invincible", "https://s/u1/copy/c/c1.jpg"], [1, "Lantern-bearing fox warrior", null, "https://s/u1/copy/c/c2.jpg"]]);
  assert.ok(!("crop_key" in page.characters[0]), "storage keys stay on the server");
  await assert.rejects(readAnimeCopy(sb, { env: {} } as any, "u1", "nope"), /not in your library/);
});

test("copy: a copied character is quoted into the one-off cast; a well-known one asks first; the cast job gets the frame", async () => {
  const { sb } = memDb({ kept: KEPT, cast: [] });
  const floor = creditValueFloor(PLANS as any);
  await assert.rejects(quoteCopyCharacter(sb, "u1", { copy: { asset_id: CLIP, index: 0 } }, PLANS as any, {}), (e: any) => e.code === "fan_notice" && e.status === 409 && e.message === "Mark Grayson, Invincible");
  const q = await quoteCopyCharacter(sb, "u1", { copy: { asset_id: CLIP, index: 0 }, fan_ok: true }, PLANS as any, {});
  assert.equal(q.credits, creditsForCost(COPY_CHARACTER_USD, floor));
  const c = q.options.cartoon_cast;
  assert.deepEqual([c.studio, c.show_id, c.name, c.fan, c.copy.crop_key, c.copy.frame_key, c.copy.index], ["anime", ONE, "Mark Grayson", "Mark Grayson, Invincible", "u1/copy/c/c1.jpg", "u1/copy/c/c1-frame.jpg", 0]);
  const fox = await quoteCopyCharacter(sb, "u1", { copy: { asset_id: CLIP, index: 1 } }, PLANS as any, {});
  assert.equal(fox.options.cartoon_cast.fan, undefined, "an original asks nothing");
  await assert.rejects(quoteCopyCharacter(sb, "u1", { copy: { asset_id: CLIP, index: 7 } }, PLANS as any, {}), /could not be found/);
  // through the drawing quote: open to admins until STUDIO_ANIME_COPY=open
  await assert.rejects(quoteCast(sb, "u1", { studio: "anime", copy: { asset_id: CLIP, index: 1 } }, PLANS as any, { admin: false, env: {} }), /not open yet/);
  assert.equal((await quoteCast(sb, "u1", { studio: "anime", copy: { asset_id: CLIP, index: 1 } }, PLANS as any, { admin: false, env: { STUDIO_ANIME_COPY: "open" } })).options.cartoon_cast.name, "Lantern-bearing fox warrior");
  assert.equal(animeCopyOpen({ STUDIO_ANIME_COPY: "open" }), true); assert.equal(animeCopyOpen({}), false);
});

test("copy: with the switch on \"admin\", a copy request may still use a well-known character (after its pop-up)", () => {
  const env = { STUDIO_ANIME_FAN_CHARACTERS: "admin" };
  assert.equal(animeScope.run({ admin: false }, () => fanAllowed(env)), false);
  assert.equal(animeScope.run({ admin: false, copy: true }, () => fanAllowed(env)), true);
  assert.equal(animeScope.run({ admin: true }, () => fanAllowed(env)), true);
  assert.equal(animeScope.run({ admin: false, copy: true }, () => fanAllowed({})), false, "the switch still counts");
});

test("copy: the writer gets a copy's exact look, never the character's usual costume; a label naming the wrong colours is renamed", () => {
  const ask = screenplayAsk({ seconds: 30, cast: [{ id: "c1", name: "Mark Grayson", describe: "black hair, a white and teal suit, a long white cape", fan: "Mark Grayson", canon: null, copied: true }] });
  assert.match(ask, /COPIED EXACTLY from the person's clip/); assert.match(ask, /NEVER their usual costume/); assert.match(ask, /a white and teal suit, a long white cape/);
  assert.doesNotMatch(ask, /a FAMOUS character \(for you only/, "not the plain famous-character line, which let the writer use the usual costume");
  assert.equal(copyLabel("the yellow-and-blue goggled flyer", "black hair, white and teal suit, long white cape", "the white-and-teal caped emperor"), "the white-and-teal caped emperor");
  assert.equal(copyLabel("the white-caped emperor", "black hair, white and teal suit", "the white-and-teal caped emperor"), "the white-caped emperor", "a label true to the copy stays");
});

test("copy: the pick pass (owner's test, Dec 21: the beast's card was flames) takes stills from across the clip and reads each pick safely", () => {
  const t = pickTimes(45.2, [10.9, 17.6, 99]);
  assert.equal(t.length, COPY_PICK_FRAMES + 3, "sixteen across the clip and the reader's own seconds");
  assert.ok(t.every((x, i) => i === 0 || x > t[i - 1]), "in order, no repeats"); assert.ok(t.includes(10.9) && t.includes(17.6) && Math.max(...t) <= 45.1, "a reader second past the end is kept inside it");
  const times = [1, 5, 17.6];
  const p = picksFrom({ picks: [{ character: 2, frame: 3, box: [0.3, 0, 0.39, 1], clear: true }, { character: 1, frame: 3, box: [0, 0, 0.34, 1], clear: true }, { character: 1, frame: 1, box: [0, 0, 0.5, 0.5], clear: true },
    { character: 3, frame: 9, box: [0, 0, 0.2, 0.2], clear: true }, { character: 4, frame: 1, box: [0, 0, 0.2, 0.2], clear: true }] }, times, 3);
  assert.deepEqual(p, [{ at: 17.6, box: [0, 0, 0.34, 1] }, { at: 17.6, box: [0.3, 0, 0.39, 1] }, null], "the first pick per character; a frame or character that is not there is ignored");
  assert.deepEqual(picksFrom({ picks: [{ character: 1, frame: 1, box: "x", clear: true }] }, times, 1), [null], "an unreadable box keeps the video read's");
  assert.deepEqual(picksFrom(null, times, 2), [null, null]);
});
test("copy: a read from before the pick pass is read again (its crops may be wrong); a picture's is kept", async () => {
  const { sb } = memDb({ kept: { ...KEPT, picked: undefined } });
  await assert.rejects(readAnimeCopy(sb, { env: { FAL_KEY: "f" }, fetch: async () => { throw new Error("called"); }, light: async () => undefined } as any, "u1", CLIP));
});
test("copy: a copied character the first engine refuses is drawn again on the second; refused there too, it fails as fan_refused (refunded, the page offers a look-alike)", async () => {
  const { runCastJob } = await import("../src/studio-cartoon.js");
  const calls: string[] = [];
  const fx = (hf: "ok" | "refuse"): any => async (url: string, init: any) => {
    calls.push(`${init?.method ?? "GET"} ${url.replace(/\?.*/, "")}`);
    if (/queue\.fal\.run/.test(url) && init?.method === "POST") return new Response(JSON.stringify({ request_id: "r1", status_url: "https://queue.fal.run/x/requests/r1/status", response_url: "https://queue.fal.run/x/requests/r1" }), { status: 200 });
    if (/fal\.run.*\/status/.test(url)) return new Response(JSON.stringify({ status: "COMPLETED" }), { status: 200 });
    if (/fal\.run.*requests\/r1$/.test(url)) return new Response(JSON.stringify({ detail: [{ msg: "Content policy violation", type: "content_policy_violation" }] }), { status: 422 });
    if (/api\.higgsfield\.ai\/bytedance\/seedream\/v5\.0\/pro\/edit/.test(url)) return hf === "ok" ? new Response(JSON.stringify({ request_id: "h1" }), { status: 200 }) : new Response(JSON.stringify({ detail: "ip_detected" }), { status: 422 });
    if (/api\.higgsfield\.ai\/requests\/h1\/status/.test(url)) return new Response(JSON.stringify({ status: "completed", images: [{ url: "https://cdn/h.jpg" }] }), { status: 200 });
    if (url === "https://cdn/h.jpg") return new Response(Buffer.from("grinch"), { status: 200 });
    throw new Error(`unexpected ${url}`);
  };
  const uploads: Array<[string, string]> = [];
  const sb: any = { storage: { from: () => ({ upload: async (k: string, b: Buffer) => { uploads.push([k, String(b)]); return { error: null }; }, createSignedUrl: async (k: string) => ({ data: { signedUrl: `https://s/${k}` } }) }) }, rpc: async () => ({ error: null }),
    from: () => { const q: any = { select: () => q, eq: () => q, neq: () => q, maybeSingle: async () => ({ data: null, error: null }) }; return q; } };
  const job = { id: "j", user_id: "u1", lease_token: "t", credits_reserved: 4, progress: {}, options: { cartoon_cast: { show_id: ONE, look: "anime", name: "The Grinch", describe: "green fur, yellow eyes, red scarf", fan: "The Grinch, How the Grinch Stole Christmas!",
    copy: { asset_id: CLIP, index: 2, crop_key: "u1/copy/c/c3.jpg", frame_key: "u1/copy/c/c3-frame.jpg", role: "the green-furred creature" } } } };
  const notes: string[] = [];
  const run = (hf: "ok" | "refuse") => runCastJob(sb, { env: { FAL_KEY: "k", HIGGSFIELD_API_KEY: "h" }, fetch: fx(hf), sleep: async () => undefined, join: async (...a: any[]) => a[2] } as any, { ...job, progress: {} },
    { renew: async (p: any) => { if (p.note) notes.push(p.note); }, fail: async (c: string) => c });
  assert.equal(await run("ok"), "done");
  assert.ok(calls.some((c) => /nano-banana-pro\/edit/.test(c)), "the first engine first");
  assert.ok(calls.some((c) => /POST https:\/\/api\.higgsfield\.ai\/bytedance\/seedream\/v5\.0\/pro\/edit/.test(c)), "then the second, on the same crop");
  assert.deepEqual(uploads[0], ["u1/j/t/1.jpg", "grinch"], "the second engine's picture is the character");
  assert.ok(notes.includes("Drawing The Grinch (second engine)"));
  calls.length = 0;
  assert.equal(await run("refuse"), "fan_refused", "refused twice: told, refunded, a look-alike offered");
});
test("copy: a look-alike for a refused character is quoted as an ordinary SEKAI character, in the clip's drawing style, standing in for that character", async () => {
  const { sb } = memDb({ kept: KEPT, cast: [] });
  const env = { STUDIO_ANIME_ENABLED: "on", STUDIO_ANIME_OPEN: "on", HIGGSFIELD_API_KEY: "h", ANTHROPIC_API_KEY: "a" };
  const q: any = await quoteCopyCharacter(sb, "u1", { copy: { asset_id: CLIP, index: 0, alike: { name: "Kaito Sora", describe: "a caped teen in white and teal with a star crest" } } }, PLANS as any, { env });
  const c = q.options.cartoon_cast;
  assert.deepEqual([c.studio, c.show_id, c.name, c.describe, c.fan, c.copy], ["anime", ONE, "Kaito Sora", "a caped teen in white and teal with a star crest", undefined, { asset_id: CLIP, index: 0, role: "the white-and-teal caped emperor", alike: true }], "no pop-up, no crop: drawn from words, kept as the clip's character's stand-in");
  assert.equal(c.style_sheet, `Character sheet drawn exactly in this look: ${REF.style}`, "drawn in the clip's look");
  assert.match(q.summary, /a look-alike for Mark Grayson/);
});
test("copy: \"inspire\" (owner, Dec 21 2026: similar, not a 1 to 1 copy) gives the idea, the world and how each fights, never the shots", async () => {
  const w = animeReferenceWords(REF, "inspire", 2, 30, "the challenger is played by Mark Grayson (the clip's own character, copied: keep their look exactly as in the cast)");
  assert.match(w, /INSPIRATION, not a plan to copy/); assert.match(w, /never copy its shots one by one/);
  assert.match(w, /The idea in one line: The challenger ambushes the calm ruler\./); assert.match(w, /Its overall world \(the same kind of place, season, light and mood, seen from your own angles, not the same shots; [^)]*\): A frozen lake/);
  assert.match(w, /CASTING \(the person's choice; follow it exactly\): the challenger is played by Mark Grayson/);
  assert.match(w, /A FAMOUS character .* uses their real signature moves[\s\S]*An ORIGINAL character gets moves you invent/);
  assert.match(w, /THE CLIP'S KIND OF FILM WINS[\s\S]*NO fight/, "a quiet clip stays quiet");
  assert.doesNotMatch(w, /Its shots, timed|two figures face off on the ice/, "no shot list to copy");
  assert.equal(animeReferenceWords(REF, true, 0, 30), animeReferenceWords(REF, "follow", 0, 30), "true is follow, as before");
  assert.match(animeReferenceWords(REF, false, 0, 30), /its LOOK only/);
  // (owner, Dec 24 2026: "the same story plot but executed different is still right") read with its scenes, the plot is kept
  const plot = { ...REF, scenes: [{ from: 0, to: 10, place: "the ring", who: "the challenger, the calm ruler", what: "They face off." }, { from: 10, to: 14, place: "the booth", who: "the judge", what: "The judge explains the rules." }] };
  const p = animeReferenceWords(plot, "inspire", 2, 30, "x");
  assert.match(p, /tells THE SAME STORY, executed its OWN way\. KEEP its plot below[\s\S]*who wins and how it ends/); assert.match(p, /2\. \(10-14 s, the booth; there: the judge\) The judge explains the rules\./); assert.match(p, /never copy its shots one by one/);
  assert.doesNotMatch(p, /Its shots, timed|INSPIRATION/);
  assert.doesNotMatch(animeReferenceWords(plot, "inspire", 2, 30, "x", { story: "new" }), /ITS PLOT, SCENE BY SCENE/, "the person's own story replaces it");
  const { COPY_READER } = await import("../src/studio-anime-copy.js");
  assert.match(COPY_READER("video"), /folklore, myth or a holiday[\s\S]*Krampus/, "folklore figures are named, so they keep their own moves");
});
test("copy: New place, New characters and New story keep the clip as the spine (owner, Dec 21 2026: an old woman and a tiger became a rooftop sword duel)", async () => {
  const QUIET = { ...REF, story: "An elderly host shelters a giant rain-soaked beast in a cabin during a storm.", world: "A wooden cabin in a forest at night, in a storm.",
    roles: [{ role: "the host", does: "welcomes and dries the guest", avoid: "grey bun, olive vest" }, { role: "the giant beast", does: "seeks shelter, shields the host", avoid: "orange fur, black stripes" }] };
  const w = animeReferenceWords(QUIET, "inspire", 0, 45, undefined, { setting: "new", story: "new", characters: "new" });
  assert.match(w, /The idea in one line: An elderly host shelters/, "the clip's idea is still given");
  assert.match(w, /THE PLACE IS THE PERSON'S[\s\S]*move this same kind of story into it/);
  assert.doesNotMatch(w, /Its overall world \(/, "the clip's place is not asked for");
  assert.match(w, /THE STORY IS THE PERSON'S[\s\S]*tell it THE CLIP'S WAY/);
  assert.match(w, /the host \(welcomes and dries the guest\); the giant beast/, "the same roles");
  assert.match(w, /invent ORIGINAL characters for these SAME roles: the same kind of being[\s\S]*a giant animal stays a giant creature/);
  assert.match(w, /never write these traits\): the host: grey bun, olive vest; the giant beast: orange fur, black stripes/, "new designs, not the clip's");
  assert.match(w, /NO fight, no weapons and no battle/);
  const same = animeReferenceWords(QUIET, "inspire", 0, 45, undefined, { setting: "same", story: "same", characters: "new" });
  assert.doesNotMatch(same, /THE PLACE IS THE PERSON'S|THE STORY IS THE PERSON'S/);
});
test("copy: a famous character's card keeps its own move names out of the engine's words, never plain words (Krampus's chains, Dec 21 2026)", async () => {
  const { screenplayNames } = await import("../src/studio-anime-screenplay.js");
  const n = screenplayNames([{ id: "k", name: "Horned beast", describe: "a horned beast", fan: "Krampus", canon: { source: "Krampus", moves: [{ name: "birch rods", looks: "" }, { name: "chains", looks: "" }, { name: "Krampuslauf", looks: "" }], forms: [{ name: "the strength of ten Grinches plus two", looks: "" }], style: "", personality: "", catchphrases: [] } } as any]);
  assert.ok(n.written.includes("Krampus") && n.written.includes("Krampuslauf"), "the name and a move's own name stay out");
  assert.ok(!n.written.includes("chains") && !n.written.includes("birch rods"), "plain words a card lists are allowed");
});

test("copy: New characters are designed for the clip's roles, in the person's place, and drawn for that film only (owner, Dec 21 2026: \"draw each one\")", async () => {
  const { sb } = memDb({ kept: KEPT, cast: Array.from({ length: 6 }, (_, i) => ({ id: `m${i}`, name: `Own ${i}`, describe: "x", asset_id: `a${i}`, drawn: true })) });
  let asked = "";
  const fetch: any = async (_u: string, init: any) => { asked = JSON.parse(init.body).messages[0].content; return new Response(JSON.stringify({ model: "m", stop_reason: "end_turn", usage: {},
    content: [{ type: "text", text: JSON.stringify({ characters: [{ index: 1, name: "Moss Ember", describe: "A small round badger spirit with moss-green fur, a copper scarf and a tin oil lamp, wide amber eyes, stubby legs and a patched satchel." }] }) }] }), { status: 200 }); };
  const r = await designCopyCharacters(sb, { env: { ANTHROPIC_API_KEY: "a" }, fetch } as any, "u1", { asset_id: CLIP, indexes: [1], setting_text: "A rainy Tokyo rooftop at night", note: "Years later, they meet again" });
  assert.deepEqual(r.characters.map((c) => [c.index, c.name]), [[1, "Moss Ember"]]);
  assert.match(asked, /THE NEW FILM'S PLACE: A rainy Tokyo rooftop at night/); assert.match(asked, /THE NEW FILM'S STORY: Years later/);
  assert.match(asked, /1\. the lantern-bearing fox warrior.*NOT to copy: a small fox spirit in a blue vest/);
  await assert.rejects(designCopyCharacters(sb, { env: { ANTHROPIC_API_KEY: "a" }, fetch } as any, "u1", { asset_id: CLIP, indexes: [9] }), /Pick which characters/);
  // drawn even with a full cast (six of the person's own): film-only, in the clip's look, standing in for that role
  const env = { STUDIO_ANIME_ENABLED: "on", STUDIO_ANIME_OPEN: "on", HIGGSFIELD_API_KEY: "h", ANTHROPIC_API_KEY: "a" };
  const q: any = await quoteCopyCharacter(sb, "u1", { copy: { asset_id: CLIP, index: 1, fresh: { name: "Moss Ember", describe: r.characters[0].describe } } }, PLANS as any, { env });
  assert.deepEqual(q.options.cartoon_cast.copy, { asset_id: CLIP, index: 1, role: "the lantern-bearing fox warrior", fresh: true });
  assert.equal(q.options.cartoon_cast.style_sheet, `Character sheet drawn exactly in this look: ${REF.style}`);
  // (owner, Dec 21 2026: "without users needing to delete any characters") six of their own is no longer full for one-offs
  const q2: any = await quoteCopyCharacter(sb, "u1", { copy: { asset_id: CLIP, index: 1 } }, PLANS as any, { env });
  assert.equal(q2.options.cartoon_cast.copy.index, 1, "a seventh character is copied into the one-off films");
  const full = memDb({ kept: KEPT, cast: Array.from({ length: 100 }, (_, i) => ({ id: `m${i}`, name: `Own ${i}`, describe: "x", asset_id: `a${i}`, drawn: true })) });
  await assert.rejects(quoteCopyCharacter(full.sb, "u1", { copy: { asset_id: CLIP, index: 1 } }, PLANS as any, { env }), (e: any) => e.code === "cast_full" && /100 characters in your one-off films/.test(e.detail ?? e.message), "a hundred is the one-off limit");
  // they never count toward the limit, never pass as the clip's own copy, and the writer casts them as originals
  const cast: any[] = [{ id: "a" }, { id: "b", copied: { asset_id: CLIP, index: 0, role: "r", fresh: true } }];
  assert.deepEqual(counted(cast).map((m) => m.id), ["a"]); assert.ok(filmOnly(cast[1]) && !filmOnly(cast[0])); assert.equal(FILM_ONLY_KEEP, 6);
  assert.equal(copyCasting([{ role: "the host", name: "Moss Ember", copied: false, fresh: true }]), "the host is played by Moss Ember (an ORIGINAL character drawn for this film: keep their look exactly as in the cast).");
});
// (owner, Dec 24 2026: "for NEW user should be able to describe the character that they want", famous or brand-new, every one of them, in the clip's own style)
test("copy: a person's own words for each New character: a famous one, one of their own, a real person refused, none left out", async () => {
  const { sb } = memDb({ kept: KEPT, cast: [] }), bodies: any[] = [];
  const say = (o: any) => new Response(JSON.stringify({ model: "m", stop_reason: "end_turn", usage: {}, content: [{ type: "text", text: JSON.stringify(o) }] }), { status: 200 });
  const model = (chars: any[]): any => async (_u: string, init: any) => { const b = JSON.parse(init.body); bodies.push(b); return /haiku/.test(b.model) ? say({ character: null }) : say({ characters: chars }); };
  const d = (chars: any[]) => ({ env: { ANTHROPIC_API_KEY: "a" }, fetch: model(chars) }) as any;
  const asks = [{ index: 0, text: "Gandalf but in a tracksuit" }, { index: 1, text: "a sleepy pizza courier with green braids" }];
  const famous = { index: 0, kind: "famous", known: "Gandalf (The Lord of the Rings)", name: "Gandalf", describe: "a tall old wizard with a long grey beard, in a grey tracksuit" }, own = { index: 1, kind: "own", known: "", name: "Mina Volt", describe: "A sleepy pizza courier with neon green braids, an orange jacket and a dented silver helmet." };
  const r = await designCopyCharacters(sb, d([famous, own]), "u1", { asset_id: CLIP, indexes: [0, 1], asks });
  assert.deepEqual(r, { characters: [{ index: 0, name: "Gandalf", describe: famous.describe, known: famous.known }, { index: 1, name: "Mina Volt", describe: own.describe }] });
  const ask = bodies.find((b) => /sonnet/.test(b.model)); assert.match(ask.messages[0].content, /THEY WANT: Gandalf but in a tracksuit/); assert.match(ask.system, /keeps EVERY detail the person gave/); assert.doesNotMatch(ask.system, /You design ORIGINAL|Never a famous/);
  assert.equal(bodies.filter((b) => /haiku/.test(b.model)).length, 2, "each one's words get SEKAI's own check too");
  // written up as an invention though SEKAI's check knows who it is: nobody's look is not kept, the person's words are
  const found: any = async (u: string, init: any) => /haiku/.test(JSON.parse(init.body).model) && /Gandalf/.test(init.body) ? say({ character: "Gandalf" }) : model([{ index: 0, kind: "own", known: "", name: "Copper Tam", describe: "A young man with messy copper hair, amber eyes and a navy jacket." }, own])(u, init);
  const slip = await designCopyCharacters(sb, { env: { ANTHROPIC_API_KEY: "a" }, fetch: found } as any, "u1", { asset_id: CLIP, indexes: [0, 1], asks });
  assert.deepEqual(slip.characters[0], { index: 0, name: "Gandalf", describe: "Gandalf, as asked for: Gandalf but in a tracksuit", known: "Gandalf" });
  const real = await designCopyCharacters(sb, d([{ index: 0, kind: "real", known: "Some Singer", name: "", describe: "" }, own]), "u1", { asset_id: CLIP, indexes: [0, 1], asks });
  assert.deepEqual(real.characters.map((c) => c.index), [1]); assert.deepEqual(real.refused?.map((x) => x.index), [0]); assert.match(real.refused![0].why, /Some Singer is a real person/);
  bodies.length = 0;
  await assert.rejects(designCopyCharacters(sb, d([famous, own]), "u1", { asset_id: CLIP, indexes: [0, 1], asks: asks.slice(0, 1) }), (e: any) => e.code === "anime_copy_describe" && /Lantern-bearing fox warrior/.test(e.message)); assert.equal(bodies.length, 0, "not half of them: nothing is asked");
});
test("copy: a New character is quoted with the clip's frames, a famous one after the notice, both at one price", async () => {
  const { sb } = memDb({ kept: KEPT, cast: [] }), env = { STUDIO_ANIME_ENABLED: "on", STUDIO_ANIME_OPEN: "on", STUDIO_ANIME_FAN_CHARACTERS: "on", HIGGSFIELD_API_KEY: "h", ANTHROPIC_API_KEY: "a" };
  const fresh = { name: "Gandalf", describe: "a tall old wizard with a long grey beard", known: "Gandalf (The Lord of the Rings)", asked: "Gandalf in a tracksuit" };
  if (fanAllowed(env as any, false)) await assert.rejects(quoteCopyCharacter(sb, "u1", { copy: { asset_id: CLIP, index: 1, fresh } }, PLANS as any, { env }), (e: any) => e.code === "fan_notice" && e.message === fresh.known);
  const q: any = await quoteCopyCharacter(sb, "u1", { copy: { asset_id: CLIP, index: 1, fresh }, fan_ok: true }, PLANS as any, { env }), c = q.options.cartoon_cast;
  assert.deepEqual(c.style_frames, ["u1/copy/c/c2-frame.jpg", "u1/copy/c/c1-frame.jpg"], "its own role's frame first"); assert.equal(c.asked, fresh.asked);
  if (fanAllowed(env as any, false)) assert.equal(c.fan, fresh.known);
  await assert.rejects(quoteCopyCharacter(sb, "u1", { copy: { asset_id: CLIP, index: 1, fresh: { ...fresh, asked: "Gandalf naked" } }, fan_ok: true }, PLANS as any, { env }), (e: any) => e.code === "anime_refused", "the person's own words go to the artist, so they are read at the price too");
  const own: any = await quoteCopyCharacter(sb, "u1", { copy: { asset_id: CLIP, index: 0, fresh: { name: "Moss Ember", describe: "a round badger spirit with a copper scarf" } } }, PLANS as any, { env });
  assert.equal(own.credits, q.credits); const floor = creditValueFloor(PLANS as any); assert.ok(0.165 / (own.credits * floor) <= 0.5, "the drawing and its reading stay under half the price");
  assert.deepEqual(styleFrames([{ frame_key: "a" }], 0), ["a"]); assert.deepEqual(styleFrames([{ frame_key: "a" }, { frame_key: "a" }, {}], 2), ["a"]);
  assert.match(styledDrawPrompt(1, "a frog"), /^The image is a frame of/); assert.match(styledDrawPrompt(2, "a frog"), /THE CHARACTER: a frog/);
});
test("copy: a New character is drawn beside the clip's frames: its own design on the first engine, a famous one after its research, and no lobby pose", async () => {
  const { runCastJob } = await import("../src/studio-cartoon.js");
  const posts: Array<{ url: string; body: any }> = [], costs: string[] = []; let refuse = false, unread = false, done: any = null;
  const say = (o: any) => new Response(JSON.stringify({ model: "m", stop_reason: "end_turn", usage: {}, content: [{ type: "text", text: JSON.stringify(o) }] }), { status: 200 });
  const card = { same: true, look: "A tall thin old man with a long grey beard. Wears a pointed blue-grey hat and a grey robe.", voice: "elderly man, deep, warm gravelly voice, slow and commanding, British accent", moves: [], forms: [], style: "staff and sword", personality: "calm", catchphrases: [] };
  const fx: any = async (url: string, init?: any) => { const body = init?.body ? JSON.parse(init.body) : null; if (init?.method === "POST") posts.push({ url, body });
    if (/anthropic/.test(url)) return /haiku/.test(body.model) ? say({ work: "The Lord of the Rings", wiki: "" }) : Array.isArray(body.messages[0].content) && body.messages[0].content[0]?.type === "image" ? (unread ? say({}) : say({ looks: "A tall thin old man with a long grey beard, grey eyes, a grey tracksuit with white stripes and white running shoes." })) : /WHAT THE PERSON ASKED FOR/.test(body.messages[0].content) ? (unread ? say({}) : say({ new_outfit: true, clothes: [2], outfit: "grey tracksuit with white stripes, white running shoes" })) : say(card);
    if (/wikipedia/.test(url)) return new Response(JSON.stringify({ query: { pages: { 1: { title: "Gandalf", extract: "Gandalf is a wizard in The Lord of the Rings. ".repeat(20), categories: [{ title: "Category:Fictional characters" }] } } } }));
    if (/queue\.fal\.run/.test(url) && init?.method === "POST") return new Response(JSON.stringify({ request_id: "r1", status_url: "https://queue.fal.run/x/requests/r1/status", response_url: "https://queue.fal.run/x/requests/r1" }));
    if (/fal\.run.*\/status/.test(url)) return new Response(JSON.stringify({ status: "COMPLETED" }));
    if (/fal\.run.*requests\/r1$/.test(url)) return refuse ? new Response(JSON.stringify({ detail: [{ msg: "Content policy violation", type: "content_policy_violation" }] }), { status: 422 }) : new Response(JSON.stringify({ images: [{ url: "https://cdn/f.jpg" }] }));
    if (/higgsfield\.ai\/bytedance/.test(url)) return new Response(JSON.stringify({ request_id: "h1" }));
    if (/higgsfield\.ai\/requests/.test(url)) return new Response(JSON.stringify({ status: "completed", images: [{ url: "https://cdn/h.jpg" }] }));
    return new Response(Buffer.from("pic")); };
  const sb: any = { storage: { from: () => ({ upload: async () => ({ error: null }), createSignedUrl: async (k: string) => ({ data: { signedUrl: `https://s/${k}` } }) }) }, rpc: async (_n: string, a: any) => { done = a; return { error: null }; },
    from: () => { const q: any = { select: () => q, eq: () => q, neq: () => q, maybeSingle: async () => ({ data: null, error: null }) }; return q; } };
  const run = (extra: any) => { posts.length = 0; done = null; return runCastJob(sb, { env: { FAL_KEY: "k", HIGGSFIELD_API_KEY: "h", ANTHROPIC_API_KEY: "a" }, fetch: fx, sleep: async () => undefined, join: async (...a: any[]) => a[2], small: async (b: Buffer) => b } as any,
    { id: "j", user_id: "u1", lease_token: "t", credits_reserved: 23, progress: {}, options: { cartoon_cast: { studio: "anime", show_id: ONE, look: "anime", name: "Moss", describe: "a round badger spirit", style_frames: ["f1.jpg", "f2.jpg"], copy: { asset_id: CLIP, index: 1, role: "the host", fresh: true }, ...extra } } }, { renew: async () => undefined, fail: async (c: string) => { costs.push(c); return c; } }); };
  assert.equal(await run({}), "done"); assert.match(posts[0].url, /nano-banana-pro\/edit/); assert.deepEqual(posts[0].body.image_urls, ["https://s/f1.jpg", "https://s/f2.jpg"]); assert.match(posts[0].body.prompt, /THE CHARACTER: a round badger spirit/);
  assert.equal(posts.length, 1, "one picture, no pose"); assert.equal(done.p_outputs.length, 1);
  refuse = true; assert.equal(await run({}), "done"); assert.match(posts[1].url, /seedream\/v5\.0\/pro\/edit/); assert.deepEqual(posts[1].body.image_urls, ["https://s/f1.jpg", "https://s/f2.jpg"], "refused there: the same request on the second engine"); refuse = false;
  assert.equal(await run({ name: "Gandalf", fan: "Gandalf (The Lord of the Rings)", describe: "an old wizard", asked: "Gandalf in a tracksuit" }), "done");
  const draw = posts.filter((p) => /seedream|nano/.test(p.url)); assert.equal(draw.length, 1); assert.match(draw[0].url, /v5\.0\/pro\/edit/); assert.match(draw[0].body.prompt, /Gandalf \(The Lord of the Rings\), the famous character themself, exactly like this: A tall thin old man with a long grey beard\. Wears: grey tracksuit with white stripes, white running shoes\. \(The person asked for: Gandalf in a tracksuit/); assert.doesNotMatch(draw[0].body.prompt, /pointed blue-grey hat/, "one look for the artist, never the usual clothes beside the new ones");
  assert.ok(posts.findIndex((p) => /anthropic/.test(p.url)) < posts.indexOf(draw[0]), "looked up before it is drawn"); assert.equal(posts.filter((p) => /anthropic/.test(p.url)).length, 4, "one card, not two, one look written, and the finished drawing read once");
  const out = done.p_outputs[0]; assert.equal(out.canon.voice, card.voice); assert.equal(out.character, "A tall thin old man with a long grey beard, grey eyes, a grey tracksuit with white stripes and white running shoes.", "the film is told the look that was drawn, not the usual one"); assert.deepEqual(costs, []);
  unread = true; assert.equal(await run({ name: "Gandalf", fan: "Gandalf (The Lord of the Rings)", describe: "an old wizard", asked: "Gandalf in a tracksuit" }), "done", "a drawing that cannot be read never fails the character"); assert.match(done.p_outputs[0].character, /pointed blue-grey hat.*As asked for: Gandalf in a tracksuit/); unread = false;
  assert.equal(await run({ name: "Gandalf", fan: "Gandalf (The Lord of the Rings)", describe: "an old wizard", asked: "Gandalf from Lord of the Rings" }), "done"); assert.equal(posts.filter((p) => /anthropic/.test(p.url)).length, 2, "nothing changed, nothing to read"); assert.match(done.p_outputs[0].character, /pointed blue-grey hat/);
  // the look-alike of a refused one: in the same frames' drawing, on its usual engine, and it stays in the cast
  await run({ copy: { asset_id: CLIP, index: 1, role: "the host", alike: true } }); assert.match(posts[0].url, /seedream\/v5\.5\/edit/); assert.equal(posts[0].body.image_urls.length, 2);
});
test("copy: the writer hears how a famous New character sounds and how it is drawn, and casts it as itself", () => {
  const canon = { source: "Gandalf", moves: [], forms: [], style: "", personality: "", catchphrases: [], voice: "elderly man, deep and gravelly, slow, British accent" };
  const w = screenplayAsk({ cast: [{ id: "g", name: "Gandalf", describe: "x", fan: "Gandalf", canon, drawn_as: "a tall old man in a grey tracksuit" } as any, { id: "m", name: "Moss", describe: "a badger" } as any], seconds: 30 });
  assert.match(w, /one-line plain look, true to how they are drawn here: a tall old man in a grey tracksuit/); assert.match(w, /HOW THEY SOUND \(write their voice from this[^)]*\): elderly man, deep and gravelly/); assert.equal(w.match(/HOW THEY SOUND/g)!.length, 1);
  assert.match(copyCasting([{ role: "the host", name: "Gandalf", copied: false, fresh: true, famous: true }]), /a FAMOUS character who takes this part AS THEMSELF/);
});
test("copy: a new outfit replaces only the sentences about clothes; who they are stays word for word, and any other change leaves the look alone", async () => {
  const { changedLook } = await import("../src/studio-anime-copy.js"), usual = "A small, square, bright yellow sea sponge. He has big round blue eyes. He wears a white shirt, brown square pants and a red tie.";
  const ask = (o: any) => changedLook({ env: { ANTHROPIC_API_KEY: "a" }, fetch: (async () => new Response(JSON.stringify({ model: "m", stop_reason: "end_turn", usage: {}, content: [{ type: "text", text: JSON.stringify(o) }] }))) as any } as any, usual, "as a knight");
  assert.equal(await ask({ new_outfit: true, clothes: [3], outfit: "steel plate armour, a plumed helmet, iron boots." }), "A small, square, bright yellow sea sponge. He has big round blue eyes. Wears: steel plate armour, a plumed helmet, iron boots.");
  for (const o of [{ new_outfit: false, clothes: [3], outfit: "" }, { new_outfit: true, clothes: [1, 2, 3], outfit: "steel plate armour" }, { new_outfit: true, clothes: [], outfit: "steel plate armour" }, { new_outfit: true, clothes: [3], outfit: "" }]) assert.equal(await ask(o), null);
});
test("copy: a designed look is cut at a sentence or clause, never inside a word", () => {
  const t = "A small stout elderly woman with round glasses. Short silver hair pinned with a red comb, a yellow rain poncho over an indigo coat, wide trousers and wooden sandals.";
  assert.equal(whole(t, 400), t);
  assert.equal(whole(t, 100), "A small stout elderly woman with round glasses. Short silver hair pinned with a red comb.");
  assert.ok(!/\w$/.test(whole("word ".repeat(80), 50)) || whole("word ".repeat(80), 50).endsWith("word"));
});

test("a famous character in the person's own picture is written in the picture's look, and the clip's people are not avoided when the person casts characters (a customer, Dec 21 2026)", async () => {
  const { screenplayFrom, screenplayArt } = await import("../src/studio-anime-screenplay.js");
  const own = { id: "m1", name: "mark", fan: "Mark Grayson", own: true, canon: null, describe: "A young muscular hero with short black hair. He wears a white and teal high-collared suit, gold bracers, a teal belt and a long white skirt-cape, white boots." };
  const ask = screenplayAsk({ cast: [own as any], seconds: 30, only: true, reference: animeReferenceWords(REF, "follow", 1, 30) });
  assert.match(ask, /FAMOUS character \(for you only, never written anywhere: Mark Grayson\) in the person's OWN picture\. THEIR LOOK IS THE PICTURE'S, not their usual costume[\s\S]*white and teal high-collared suit/);
  assert.doesNotMatch(ask, /Give them a one-line plain look/);
  assert.doesNotMatch(animeReferenceWords(REF, "follow", 1, 30), /THE CLIP'S OWN PEOPLE LOOK LIKE THIS/, "their characters play the clip's roles: nobody is pushed away from them");
  assert.match(animeReferenceWords(REF, "follow", 0, 30), /THE CLIP'S OWN PEOPLE LOOK LIKE THIS/, "originals still never copy the clip's people");
  // the parser keeps the picture's look in full (a famous one's own canon design stays one short line)
  const out = { title: "T", premise: "p", world: "w", places: [{ id: "lake", look: "a frozen lake" }], cast: [{ id: "m1", label: "the teal-and-white hero", look: own.describe, flies: true }],
    beats: [{ from: 0, to: 30, what: "the teal-and-white hero stands on the ice", camera: "wide", sound: "wind", place: "lake", air: [], hit: false }] };
  const r: any = screenplayFrom(out, { seconds: 30, mode: "action", language: "en", cast: [own as any], art: screenplayArt("x") } as any);
  assert.equal(r.screenplay.cast[0].look, own.describe);
  const r2: any = screenplayFrom(out, { seconds: 30, mode: "action", language: "en", cast: [{ ...own, own: false }] as any, art: screenplayArt("x") } as any);
  assert.ok(r2.screenplay.cast[0].look.length <= 200, "a famous one drawn by us keeps the short line");
});

test("a series show keeps six characters; the one-off films hold a hundred (owner, Dec 21 2026)", () => {
  assert.equal(castMax({ bible: { oneoff: true } } as any), 100); assert.equal(castMax({ bible: null } as any), 6); assert.equal(CARTOON_LIMITS.cast_max, 6);
});

test("the talking style (owner, Dec 21 2026): voiced films get banter with a payoff, every character speaks, and each has one voice", async () => {
  const { SCREENPLAY_WRITER, screenplaySchema, screenplayFrom, screenplayArt, screenplayNameFaults } = await import("../src/studio-anime-screenplay.js");
  const w = SCREENPLAY_WRITER({ seconds: 45, shape: "tall", mode: "acted", language: "en", genre: "anime" } as any);
  assert.match(w, /THE TALKING STYLE[\s\S]*6 to 9 short lines[\s\S]*EVERY character speaks at least once[\s\S]*PAYOFF line right after the biggest moment/);
  assert.match(w, /VOICES: every cast entry's `voice`[\s\S]*A FAMOUS character: their usual English dub voice, DESCRIBED \(never an actor's name/);
  assert.doesNotMatch(SCREENPLAY_WRITER({ seconds: 45, shape: "tall", mode: "action", language: "en", genre: "anime" } as any), /THE TALKING STYLE|VOICES:/, "a film without words: no talk, no voices");
  assert.ok((screenplaySchema() as any).properties.cast.items.required.includes("voice"));
  const cast = [{ id: "a", name: "Sorcerer", describe: "white kimono" }, { id: "b", name: "Warrior", describe: "white cape" }] as any;
  const out = { title: "T", logline: "l", plot: { setup: "s", development: "d", turn: "t", payoff: "p" }, premise: "p", world: "w", tone: "action", places: [{ id: "x", look: "street" }],
    cast: [{ id: "a", label: "the tattooed sorcerer", look: "white kimono", flies: false, voice: "mid-low, smooth and menacing, cocky young man." }, { id: "b", label: "the green warrior", look: "white cape", flies: true, voice: "low, deep, gravelly, calm and unimpressed" }],
    beats: [{ from: 0, to: 45, camera: "wide", what: "the tattooed sorcerer faces the green warrior", sound: "wind", hit: false, line: { who: "a", text: "Interesting.", how: "smug" }, after: "", soft: "", looks: [], place: "x", air: [] }] };
  const r: any = screenplayFrom(out, { seconds: 45, mode: "acted", language: "en", cast, art: screenplayArt("x") } as any);
  assert.deepEqual(r.screenplay.cast.map((c: any) => c.voice), ["mid-low, smooth and menacing, cocky young man", "low, deep, gravelly, calm and unimpressed"]);
  const quiet: any = screenplayFrom(out, { seconds: 45, mode: "action", language: "en", cast, art: screenplayArt("x") } as any);
  assert.ok(quiet.screenplay.cast.every((c: any) => !c.voice), "no voices kept for a film without words");
  const named = screenplayNameFaults({ ...r.screenplay, cast: [{ ...r.screenplay.cast[0], voice: "like Ryomen Sukuna's dub" }] }, { written: ["Ryomen Sukuna", "Sukuna"], spoken: [] });
  assert.ok(named.some((f: string) => /Sukuna/.test(f)), "a voice that names the character is caught");
});

test("a character sheet is told how the clip is drawn, not where it plays", async () => {
  const { drawnStyle } = await import("../src/studio-anime-copy.js");
  const s = drawnStyle("Sharp hand-drawn 2D character animation composited over 3D-assisted geometric backgrounds, blending clean, tapered black line art. Characters use hard-edged cel shading. Backgrounds combine painted crowd stands with arena geometry. Motion mixes held poses and heavy handheld camera shake.");
  assert.equal(s, "Sharp hand-drawn 2D character animation blending clean, tapered black line art. Characters use hard-edged cel shading.");
  assert.equal(drawnStyle(null), "");
});

// a wide film saved into a tall file (owner, Dec 25 2026: his 1:01 clip was read as tall, so its copy was filmed tall)
const ff = (...a: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...a]);
const has = (() => { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();
const shapes = mkdtempSync(join(tmpdir(), "copy-shape-")), WIDE = "testsrc2=size=1280x720:rate=24:duration=3";
const made = (name: string, src: string, vf: string, ...a: string[]) => { const f = join(shapes, name); ff("-f", "lavfi", "-i", src, "-filter_complex", vf, ...a, ...(/jpg$/.test(name) ? ["-frames:v", "1"] : ["-pix_fmt", "yuv420p"]), f); return f; };
const TALL_BARS = "scale=720:-2,pad=720:1280:0:(oh-ih)/2:black";

test("copy: the film's shape is the picture's, not the file's", () => {
  const p = (ratio: number) => ({ x: 0, y: 0.3, w: 1, h: 0.3, ratio });
  assert.equal(copyShape(null, "9:16"), "9:16"); assert.equal(copyShape(null, "16:9"), "16:9");
  assert.equal(copyShape(p(1.78), "9:16"), "16:9", "a wide film in a tall file");
  assert.equal(copyShape(p(0.56), "16:9"), "9:16", "a tall film in a wide file");
  assert.equal(copyShape(p(0.75), "9:16"), "9:16"); assert.equal(copyShape(p(2.39), "16:9"), "16:9");
  assert.equal(copyShape(p(1.0), "9:16"), "9:16", "a square one says nothing: the file decides"); assert.equal(copyShape(p(1.0), "16:9"), "16:9");
});

test("copy: the picture is found inside a clip's black and blurred bars; a still and a figure on black are taken as they are", { skip: !has }, async () => {
  const shape = async (f: string, file: "16:9" | "9:16", kind: "video" | "image" = "video") => copyShape(await pictureOf(f, kind === "video" ? 3 : null, kind), file);
  assert.equal(await shape(made("bars.mp4", WIDE, TALL_BARS), "9:16"), "16:9");
  assert.equal(await shape(made("caption.mp4", WIDE, "scale=720:-2,pad=720:1280:0:300:black,drawbox=x=160:y=200:w=400:h=50:color=white@1:t=fill"), "9:16"), "16:9", "a caption in the bar");
  assert.equal(await shape(made("cinema.mp4", WIDE, "crop=iw:iw/2.39,scale=720:-2,pad=720:1280:0:(oh-ih)/2:black"), "9:16"), "16:9", "a cinema-wide film: three quarters of the file is bars");
  assert.equal(await shape(made("blur.mp4", WIDE, "split[a][b];[b]scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,boxblur=30:2[g];[a]scale=720:-2[f];[g][f]overlay=0:(H-h)/2"), "9:16"), "16:9");
  assert.equal(await shape(made("side.mp4", "testsrc2=size=720x1280:rate=24:duration=3", "scale=-2:720,pad=1280:720:(ow-iw)/2:0:black"), "16:9"), "9:16", "a tall film in a wide file");
  assert.equal(await pictureOf(made("tall.mp4", "testsrc2=size=720x1280:rate=24:duration=3", "null"), 3, "video"), null, "a tall film fills its file");
  // a character standing on plain black is not a tall film in a wide file (review, Dec 26 2026: it was read as one)
  const FIGURE = "scale=270:720,pad=1280:720:(ow-iw)/2:0:black";
  assert.equal(await pictureOf(made("figure.jpg", "testsrc2=size=270x720:rate=24:duration=3", FIGURE), null, "image"), null, "a still is taken as it is");
  assert.equal(await pictureOf(made("figure.mp4", "testsrc2=size=270x720:rate=24:duration=3", FIGURE), 3, "video"), null, "narrower than any film");
});

test("copy: a read kept from before is measured once, then kept; when it cannot be, the old shape stands and it is tried again", async () => {
  const { sb, t } = memDb({ kept: structuredClone(KEPT) }); let n = 0, down = true;
  const d: any = { env: {}, log: () => undefined, picture: async (f: string, s: number, kind: string) => { n++; assert.deepEqual([f, s, kind], ["https://s/u1/clip.mp4", 46.1, "video"]); if (down) throw new Error("no answer"); return { x: 0, y: 0.34, w: 1, h: 0.32, ratio: 1.78 }; } };
  const a = await readAnimeCopy(sb, d, "u1", CLIP); assert.deepEqual([a.shape, a.picture, n], ["9:16", null, 1]);
  assert.ok(!("picture" in t.studio_assets[0].probe.animecopy), "not kept as measured");
  down = false;
  const b = await readAnimeCopy(sb, d, "u1", CLIP); assert.deepEqual([b.shape, b.picture?.ratio, n], ["16:9", 1.78, 2]);
  assert.equal(b.characters.length, 2); assert.equal(t.studio_assets[0].probe.animecopy.shape, "16:9"); assert.ok(t.studio_assets[0].probe.animeref, "the rest of the upload's reads stay");
  const c = await readAnimeCopy(sb, d, "u1", CLIP); assert.deepEqual([c.shape, n], ["16:9", 2], "not measured again");
  assert.deepEqual((await copyForPage(sb, c)).picture, { x: 0, y: 0.34, w: 1, h: 0.32, ratio: 1.78 }, "the page can leave the bars out");
});

test("copy: a first read of a wide film in a tall file comes out wide, end to end", { skip: !has }, async () => {
  const f = made("first.mp4", WIDE, TALL_BARS), { sb, t } = memDb();
  sb.storage = { from: () => ({ createSignedUrl: async () => ({ data: { signedUrl: f }, error: null }), upload: async () => ({ error: null }) }) };
  const answer = { characters: [{ role: "the runner", looks: "a tall runner in red", at: 1, box: [0.1, 0.35, 0.8, 0.3], known: "" }] };
  const d = (o: any = {}): any => ({ env: { FAL_KEY: "f" }, log: () => undefined, light: async (_: string, out: string) => { copyFileSync(f, out); }, sharpness: async () => 1, fetch: async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] })), ...o });
  const r = await readAnimeCopy(sb, d(), "u1", CLIP);
  assert.deepEqual([r.shape, r.characters.length], ["16:9", 1]); assert.ok(Math.abs(r.picture!.ratio - 1.78) < 0.05, JSON.stringify(r.picture));
  assert.equal(t.studio_assets[0].probe.animecopy.shape, "16:9");
  // the bars cannot be looked for: the read still comes back, with the file's shape, and nothing is kept as measured
  const two = memDb(); two.sb.storage = sb.storage;
  const s = await readAnimeCopy(two.sb, d({ picture: async () => { throw new Error("x"); } }), "u1", CLIP);
  assert.deepEqual([s.shape, s.picture, s.characters.length], ["9:16", null, 1]); assert.ok(!("picture" in two.t.studio_assets[0].probe.animecopy));
});
