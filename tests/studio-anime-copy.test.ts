// Copy an animation (Dec 21 2026; src/studio-anime-copy.ts, docs/anime/COPY_ANIMATION_PLAN.md).
import test from "node:test";
import assert from "node:assert/strict";
import { copyLabel, candidateSeconds, copyBox, copyCasting, copyChoiceOf, copyDrawPrompt, copyForPage, copyName, cropOf, quoteCopyCharacter, readAnimeCopy, COPY_CHARACTER_USD, animeCopyOpen } from "../src/studio-anime-copy.js";
import { animeReferenceWords, type AnimeReference } from "../src/studio-anime-reference.js";
import { screenplayAsk } from "../src/studio-anime-screenplay.js";
import { fanAllowed, animeScope } from "../src/studio-anime-scope.js";
import { quoteCast } from "../src/studio-cartoon.js";
import { PLANS } from "../src/studio.js";
import { creditsForCost, creditValueFloor } from "../src/studio-pricing.js";

const CLIP = "11111111-1111-4111-8111-111111111111", ONE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const KEPT = { v: 1, shape: "9:16", characters: [
  { role: "the white-and-teal caped emperor", name: "Mark Grayson", looks: "black hair, white and teal suit, long white cape", known: "Mark Grayson, Invincible", at: 28, box: [0.2, 0.3, 0.4, 0.5], crop_key: "u1/copy/c/c1.jpg", frame_key: "u1/copy/c/c1-frame.jpg" },
  { role: "the lantern-bearing fox warrior", name: "Lantern-bearing fox warrior", looks: "a small fox spirit in a blue vest with a paper lantern", known: null, at: 1, box: [0, 0, 1, 1], crop_key: "u1/copy/c/c2.jpg", frame_key: "u1/copy/c/c2-frame.jpg" }] };
const REF: AnimeReference = { v: 1, kind: "video", seconds: 46.1, story: "The challenger ambushes the calm ruler.", world: "A frozen lake under mountains.", style: "Clean lines, flat shading.",
  roles: [{ role: "the challenger", does: "flies in fast", avoid: "red armour, black moustache" }], shots: [{ from: 0, to: 4, camera: "wide", what: "two figures face off on the ice", effects: "", sound: "wind" }] };
function memDb(o: { kept?: any; cast?: any[] } = {}) {
  const t: Record<string, any[]> = { studio_assets: [{ id: CLIP, user_id: "u1", kind: "video", object_key: "u1/clip.mp4", status: "ready", probe: { animeref: { ...REF, at: "x" }, ...(o.kept ? { animecopy: o.kept } : {}) } }],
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
