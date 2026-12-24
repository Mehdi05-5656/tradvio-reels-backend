import test from "node:test";
import assert from "node:assert/strict";
import { hearClip, keepTalk, keptTalk, talkFrom, talkWords, NO_TALK } from "../src/studio-anime-listen.js";
import { screenplayNameFaults, screenplayNames, namesToLabels, screenplayCraftFaults } from "../src/studio-anime-screenplay.js";

const ID = "306e5fb5-422b-4adc-b40e-e032dcec879e";
const db = (row: any) => { const writes: any[] = []; const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: row, error: null }), update: (v: any) => { writes.push(v); return q; } };
  return { writes, sb: { from: () => q, storage: { from: () => ({ createSignedUrl: async () => ({ data: { signedUrl: "https://x/clip.mp4" } }) }) } } as any }; };
const says = (o: any) => async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(o) } }], usage: { cost: 0.001 } }));

test("a clip is heard (owner, Dec 24 2026): talk, a narrator, or nobody; a singer is nobody", () => {
  assert.equal(talkFrom({ characters_s: 18, narrator_s: 0, lines: 18, language: "ja", about: "They shout \"now\"." })!.kind, "acted");
  assert.equal(talkFrom({ characters_s: 18, narrator_s: 0, lines: 18, language: "ja", about: "They shout \"now\"." })!.about, "They shout now.");
  assert.equal(talkFrom({ characters_s: 1, narrator_s: 6, lines: 4, language: "JA", about: "" })!.kind, "narrated");
  assert.deepEqual(talkFrom({ characters_s: 0, narrator_s: 0, lines: 0, language: "", about: "" }), NO_TALK);
  assert.equal(talkFrom({}), null); assert.equal(talkFrom(null), null);
});

test("hearing: kept on the upload and not paid for twice; no sound is no talk; a failure assumes nothing", async () => {
  let calls = 0; const go = (o: any) => async (...a: any[]) => { calls++; return (says(o) as any)(...a); };
  const env = { FAL_KEY: "k" }, sound = async () => Buffer.from("mp3"), log = () => undefined, row = { kind: "video", object_key: "u/x.mp4", probe: { animeref: { v: 1 } } };
  const a = db(row), t = await hearClip(a.sb, { env, sound, log, fetch: go({ characters_s: 9, narrator_s: 0, lines: 5, language: "en", about: "Banter." }) } as any, "u", ID);
  assert.equal(t!.kind, "acted"); assert.equal(a.writes.length, 0, "hearing writes nothing: the other reads write the same probe");
  await keepTalk(a.sb, "u", ID, t); assert.ok(a.writes[0].probe.animeref, "the other reads stay"); assert.equal(keptTalk(a.writes[0].probe)!.lines, 5);
  const b = db({ ...row, probe: a.writes[0].probe }); await hearClip(b.sb, { env, sound, log, fetch: go({}) } as any, "u", ID); assert.equal(calls, 1);
  assert.deepEqual(await hearClip(db(row).sb, { env, log, sound: async () => null, fetch: go({}) } as any, "u", ID), NO_TALK); assert.equal(calls, 1);
  assert.equal(await hearClip(db(row).sb, { env, sound, log, fetch: async () => { throw new Error("down"); } } as any, "u", ID), null);
  assert.deepEqual(await hearClip(db({ ...row, kind: "image" }).sb, { env, log } as any, "u", ID), NO_TALK);
});

test("the writer is told how the clip talks, never its lines; a number only when it says little", () => {
  const t = { v: 1 as const, kind: "acted" as const, language: "ja", lines: 18, talk_s: 18, about: "A long talk first, then shouts." };
  const w = talkWords(t, { mode: "acted", seconds: 166, clip: 166 }); assert.match(w, /A long talk first/); assert.doesNotMatch(w, /about 18/);
  assert.match(talkWords({ ...t, lines: 1 }, { mode: "acted", seconds: 40, clip: 40 }), /about 1 spoken line in all/);
  assert.doesNotMatch(talkWords(t, { mode: "acted", seconds: 166, clip: 166, story: "new" }), /A long talk first/);
  assert.equal(talkWords(t, { mode: "action", seconds: 166, clip: 166 }), ""); assert.equal(talkWords(NO_TALK, { mode: "acted", seconds: 166, clip: 166 }), ""); assert.equal(talkWords(null, { mode: "acted", seconds: 9, clip: 9 }), "");
});

const light = { id: "l", name: "Light Yagami", fan: "Light Yagami, Death Note", describe: "a young man in a grey suit", canon: { source: "Light Yagami (deathnote.fandom.com)", moves: [], forms: [{ name: "Kira", looks: "" }] } } as any;
const a18 = { id: "a", name: "Android 18", fan: "Android 18, Dragon Ball", describe: "a blonde woman", canon: { source: "Android 18 (Dragon Ball) + Future Android 18 + Android 18/Power and Abilities (dragonball.fandom.com)", moves: [{ name: "Flight", looks: "" }, { name: "Destructo Disc", looks: "" }], forms: [] } } as any;
const play = (what: string, o: any = {}) => ({ premise: "a duel", world: "Clear golden light over an arena.", cast: [{ id: "l", label: "the grey-suited judge", look: "Light brown hair, a grey suit" }, { id: "a", label: "the blonde fighter", look: "a denim vest" }], beats: [{ from: 0, to: 2, camera: "low wide", what, sound: "wind", hit: false }], ...o }) as any;

test("an ordinary word is not a name (the owner's 2:46 copy, Dec 24 2026: \"light\" and \"power\" threw away two finished scripts)", () => {
  const names = screenplayNames([light, a18]), ok = (t: string) => assert.deepEqual(screenplayNameFaults(play(t), names), [], t), bad = (t: string, n: RegExp) => assert.match(screenplayNameFaults(play(t), names).join("; "), n, t);
  ok("Golden light floods the ring as the power of the blow lifts dust."); ok("Light floods the ring. Power crackles over her fist."); ok("She takes flight for a second, then a note falls."); ok("LIGHT bursts out.");
  bad("The judge named Light nods.", /names "Light"/); bad("Light Yagami nods.", /Light Yagami/); bad("light yagami nods.", /Light Yagami/); bad("Kira smiles.", /Kira/); bad("She throws a Destructo Disc.", /Destructo Disc/); bad("she throws a destructo disc.", /Destructo Disc/);
  assert.ok(!names.written.some((n) => /abilities|power/i.test(n)), "a wiki page's section is no name");
});

test("the last try: a cast name left in the script becomes the label instead of losing the script", () => {
  const sp = play("Light Yagami nods. Beside him Android 18 cracks her knuckles while Light smirks in the light."); namesToLabels(sp, [light, a18]);
  assert.equal(sp.beats[0].what, "The grey-suited judge nods. Beside him the blonde fighter cracks her knuckles while the grey-suited judge smirks in the light.");
  assert.deepEqual(screenplayNameFaults(sp, screenplayNames([light, a18])), []);
});

test("a copied character's colours never send a script back: their look is put in afterwards", () => {
  const g = { ...light, describe: "Light Yagami, brown hair, a grey suit, a red tie" }, sp = play("He nods."); sp.cast[0].look = "a suit";
  const about = (x: any) => screenplayCraftFaults(sp, 60, [x]).filter((f) => /leaves out/.test(f)).length;
  assert.equal(about(g), 1); assert.equal(about({ ...g, copied: true }), 0); assert.equal(about({ ...g, own: true }), 0);
});
