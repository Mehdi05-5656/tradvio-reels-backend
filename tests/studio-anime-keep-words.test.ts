// Dec 31 2026 (docs/anime/RATINGS_STUDY_2026-12-31.md): about 160 of 372 customer films lost part of what the person gave:
// ideas cut at 400 characters, scripts at 4,000, looks at 300, and a typed word or two replaced all we saw in a picture.
import test from "node:test";
import assert from "node:assert/strict";
import { animeConfig, quoteAnimeCast, ANIME_LIMITS } from "../src/studio-anime-show.js";
import { castOf, forgetEpisodes, writeEpisode } from "../src/studio-anime-episode.js";
import { screenplayAsk } from "../src/studio-anime-screenplay.js";
import { addOwnMember, memberDescribe } from "../src/studio-cartoon.js";
import { forgetLooks } from "../src/studio-shorts-own.js";
import { knownCharacter } from "../src/studio-anime-fan.js";
import { boardRev } from "../src/studio-anime-again.js";
import { HER_FACE, changeLook, lookFixed, sureLook, surePeople, withLook } from "../src/studio-anime-looks.js";
import { PLANS } from "../src/studio.js";

const SHOW = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", PIC = "11111111-1111-4111-8111-111111111111", FLOOR = 0.01609;
const ENV = { STUDIO_ANIME_ENABLED: "true", STUDIO_ANIME_OPEN: "true", STUDIO_ANIME_FAN_CHARACTERS: "true", STUDIO_SHORTS_ENABLED: "true", HIGGSFIELD_API_KEY: "h", ANTHROPIC_API_KEY: "a", FAL_KEY: "f" };
const text = (n: number, end: string) => { let t = ""; for (let i = 1; t.length < n - end.length - 1; i++) t += `The lamplighter climbs step ${i} of the tower. `; return `${t.slice(0, n - end.length - 1).trimEnd()} ${end}`; };
const mkShow = (x: any = {}): any => ({ id: SHOW, user_id: "u1", name: "Lamps", look: "anime", studio: "anime", state: "live", created_at: "2026-12-01", updated_at: "2026-12-02",
  cast: [{ id: "m1", name: "Oren", describe: "a tall man with short grey hair and a long green coat", asset_id: "a1", drawn: true }],
  bible: { logline: "A lamplighter keeps a dark city awake.", world: "A harbour city.", rules: [], tone: "", relationships: "", places: [], running_gags: [], banned: [], characters: [], anime: { genre: "shonen_action", idea: "i", arc: ["a"], places: [{ id: "p1", name: "The tower", describe: "stone", layout: "x" }], proposed: [] } }, ...x });
const SP = (total: number) => ({ title: "Lamps", logline: "He lights the last lamp.", plot: { setup: "a", development: "b", turn: "c", payoff: "d" }, premise: "a grey-haired man climbs a tower", world: "a harbour city at night",
  cast: [{ id: "m1", label: "the grey-haired man", look: "Tall build. Short grey hair. Long green coat, black boots." }], beats: Array.from({ length: total / 3 }, (_v, i) => ({ from: i * 3, to: (i + 1) * 3, camera: "follows him", what: "the grey-haired man climbs the stone stairs", sound: "wind", hit: false, line: null })) });
const say = (o: any) => new Response(JSON.stringify({ model: "m", usage: {}, stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(o) }] }), { status: 200 });
function writer(total = 30) {
  const asked: string[] = [], saved: any[] = [];
  const sb: any = { from: () => { const q: any = { select: () => q, eq: () => q, neq: () => q, in: () => q, is: () => q, order: async () => ({ data: [], error: null }), then: (ok: any) => ok({ data: [], error: null }), insert: (v: any) => { saved.push(v); return { select: () => ({ maybeSingle: async () => ({ data: { id: "e1", ...v }, error: null }) }) }; } }; return q; } };
  const fetch: any = async (_u: string, init: any) => { const b = JSON.parse(init.body); if (typeof b.system === "string") return say({ fixes: [] }); asked.push(b.messages.map((m: any) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n")); return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(SP(total)) } }], usage: {} }), { status: 200 }); };
  return { sb, asked, saved, d: { env: ENV, fetch, log: () => undefined } as any };
}
const film = (x: any) => ({ kind: "short", seconds: 30, aspect: "9:16", mode: "action", language: "en", tier: "standard", ...x });

test("a long idea reaches the writer whole and is kept whole", async () => {
  forgetEpisodes(); const w = writer(), note = text(1900, "At the very end he finds his sister's RED KITE.");
  await writeEpisode(w.sb, w.d, "u1", mkShow(), "starter", film({ note }), FLOOR);
  assert.ok(w.asked[0].includes(note)); assert.equal(w.saved[0].outline.asked, note);
});
test("a long script reaches the writer whole; its last scene used to be lost", async () => {
  forgetEpisodes(); const w = writer(), script = text(11_500, "Last scene: he hands the lamp to the child.");
  await writeEpisode(w.sb, w.d, "u1", mkShow(), "starter", film({ script }), FLOOR);
  assert.ok(w.asked[0].includes(script)); assert.equal(w.saved[0].outline.script, script);
});
test("what does not fit is said before anything is asked of the writer, never cut", async () => {
  forgetEpisodes(); const w = writer();
  await assert.rejects(writeEpisode(w.sb, w.d, "u1", mkShow(), "starter", film({ note: text(2001, "End here.") }), FLOOR), (e: any) => e.code === "note_long" && /2,000/.test(e.message) && /My script/.test(e.message));
  await assert.rejects(writeEpisode(w.sb, w.d, "u1", mkShow(), "starter", film({ script: text(12_001, "End here.") }), FLOOR), (e: any) => e.code === "script_long" && /12,000/.test(e.message));
  assert.equal(w.asked.length, 0); assert.equal(w.saved.length, 0);
});
test("the safety screen reads all of it: a refused line at the very end is refused", async () => {
  forgetEpisodes(); const w = writer(), bad = "Then a nude scene follows.";
  await assert.rejects(writeEpisode(w.sb, w.d, "u1", mkShow(), "starter", film({ note: text(1900, bad) }), FLOOR), (e: any) => e.code === "anime_refused");
  await assert.rejects(writeEpisode(w.sb, w.d, "u1", mkShow(), "starter", film({ script: text(11_900, bad) }), FLOOR), (e: any) => e.code === "anime_refused");
});
test("the page is told how much fits", () => {
  const c: any = animeConfig("starter", FLOOR);
  assert.deepEqual([c.limits.note_max, c.limits.script_max, c.limits.look_max, c.limits.idea_max, c.limits.film_looks], [2000, 12000, 2000, 2000, true]); assert.equal(ANIME_LIMITS.idea_max, 2000);
});

// ------------------------------------------------------------------------------------------------ characters
const castDb = (show: any) => ({ from: () => { const q: any = { select: () => q, eq: () => q, neq: () => q, in: () => q, is: () => q, order: () => q, limit: () => q, maybeSingle: async () => ({ data: show, error: null }), then: (ok: any) => ok({ data: [], error: null }) }; return q; } }) as any;
const LOOK = text(1500, "On his left hand he wears ONE SILVER GLOVE.");
test("a drawn character keeps a long look; someone else's character and the Cartoon Channel keep 300", async () => {
  const no = { env: ENV, fetch: async () => say({ known: false, character: "" }), log: () => undefined } as any;
  const mine: any = await quoteAnimeCast(castDb(mkShow()), "u1", { show_id: SHOW, name: "Ren", describe: LOOK }, PLANS, { admin: true, env: ENV, deps: no });
  assert.equal(mine.options.cartoon_cast.describe, LOOK);
  const famous: any = await quoteAnimeCast(castDb(mkShow()), "u1", { show_id: SHOW, name: "Ren", describe: LOOK, fan_ok: true }, PLANS, { admin: true, env: ENV, deps: no, known: "Somebody Famous" });
  assert.ok(famous.options.cartoon_cast.describe.length <= 300); assert.equal(memberDescribe(LOOK), famous.options.cartoon_cast.describe);
  await assert.rejects(quoteAnimeCast(castDb(mkShow()), "u1", { show_id: SHOW, name: "Ren", describe: text(2001, "End here.") }, PLANS, { admin: true, env: ENV, deps: no }), (e: any) => e.code === "cast_describe_long");
  await assert.rejects(quoteAnimeCast(castDb(mkShow()), "u1", { show_id: SHOW, name: "Ren", describe: text(1900, "A nude figure.") }, PLANS, { admin: true, env: ENV, deps: no }), (e: any) => e.code === "anime_refused");
});
test("a famous name late in a long look is still noticed", async () => {
  assert.ok(await knownCharacter(`Ren: ${text(1500, "He is Naruto Uzumaki.")}`, { env: ENV, fetch: async () => say({ known: false, character: "" }), log: () => undefined } as any));
});
const SEEN = `${"A lean young man with pale skin and a narrow face. ".repeat(7)}Black boots with a white star on each.`;
async function picture(describe: string | undefined, o: any, seen: any = {}) {
  forgetLooks(); let row: any = null;
  const sb: any = { from: (t: string) => { const q: any = { select: () => q, eq: () => q, in: () => q, is: () => q, update: (r: any) => { row = r; return q; }, maybeSingle: async () => ({ data: { ...mkShow({ cast: [] }), ...row }, error: null }),
    then: (ok: any) => ok({ data: t === "studio_assets" ? [{ id: PIC, user_id: "u1", kind: "image", status: "ready", object_key: "u1/a.jpg", bytes: 4000, name: "a.jpg" }] : [], error: null }) }; return q; }, storage: { from: () => ({ download: async () => ({ data: new Blob([Buffer.from("x")]), error: null }) }) } };
  const d: any = { env: ENV, fetch: async () => say({ ok: true, reason: "", shows: ["a young man"], character: "", looks: SEEN, ...seen }), small: async (b: Buffer) => b, log: () => undefined };
  return (await addOwnMember(sb, d, "u1", mkShow({ cast: [] }), { name: "Kai", asset_id: PIC, fan_ok: true, ...(describe ? { describe } : {}) }, o)).cast[0];
}
test("the picture is always read: typed words are added to it, first, and no longer replace it", async () => {
  const S = { fan: true, both: true }, a = await picture("the hero, his coat is dark red", S);
  assert.equal(a.describe, `the hero, his coat is dark red. In the picture: ${SEEN}`); assert.equal(a.both, true);
  assert.equal((await picture("brave", S)).describe, `brave. In the picture: ${SEEN}`, "a word too short to describe anybody is still kept");
  const b = await picture(undefined, S); assert.equal(b.describe, SEEN, "the boots at the end are in it"); assert.equal(b.both, undefined);
  assert.ok((await picture(LOOK, S)).describe.startsWith(`${LOOK} In the picture: `));
});
test("someone else's character, and the Cartoon Channel, join as they always did", async () => {
  const famous = { character: "Somebody Famous" }, typed = "spiky yellow hair and a blue tunic";
  const f = await picture(typed, { fan: true, both: true }, famous); assert.equal(f.describe, typed); assert.equal(f.both, undefined); assert.equal(f.fan, "Somebody Famous");
  assert.ok((await picture(undefined, { fan: true, both: true }, famous)).describe.length <= 300);
  const c = await picture(typed, {}); assert.equal(c.describe, typed); assert.equal(c.both, undefined);
});
test("the writer is told which words win, and only for such a character", () => {
  const ask = (x: any) => screenplayAsk({ cast: [{ id: "m1", name: "Kai", describe: "red coat. In the picture: a blue coat", ...x }], series: null, note: "n", script: "", seconds: 30, past: [] } as any);
  assert.match(ask({ both: true }), /where the two differ the person's words win/); assert.doesNotMatch(ask({}), /person's words win/);
  assert.equal(ask({ both: true }).replace(/ \(The person's own words come first[^)]*\)/, ""), ask({}));
});

// ------------------------------------------------------------------------------------------------ a look put right in the storyboard
const sp = (): any => ({ v: 1, premise: "The red-haired girl races a masked man", world: "rooftops", art: "x", sound: "y", cast: [{ id: "m1", label: "the red-haired girl", look: "Young woman, long red hair, white coat, black boots." }, { id: "m2", label: "the masked man", look: "Tall, black mask, grey suit." }],
  beats: [{ from: 0, to: 3, camera: "behind the red-haired girl", what: "the red-haired girl runs, her red hair streaming", sound: "steps", hit: false, soft: "she jogs" }, { from: 3, to: 6, camera: "wide", what: "the masked man cuts her sleeve", sound: "rip", hit: true, after: "the red-haired girl's sleeve is torn", looks: [{ who: "m1", look: "Young woman, long red hair, white coat with a torn left sleeve, black boots." }] },
    { from: 6, to: 9, camera: "close", what: "The red-haired girl smiles", sound: "-", hit: false, line: { who: "m1", text: "Red is my colour." } }] });
const NEW = "Young woman, short black hair, white coat, black boots.", TORN = "Young woman, short black hair, white coat with a torn left sleeve, black boots.";
const GOOD = { label: "the black-haired girl", later: [{ shot: 2, look: TORN }], shots: [{ shot: 1, what: "the red-haired girl runs, her short black hair streaming", after: "" }] };
test("a changed look goes everywhere it is written; the story, times and lines stay", () => {
  const was = sp(), n: any = withLook(was, "m1", NEW, GOOD);
  assert.deepEqual(was, sp(), "what was there is not touched");
  assert.equal(n.cast[0].look, NEW); assert.equal(n.cast[0].label, "the black-haired girl"); assert.equal(n.beats[1].looks[0].look, TORN);
  assert.equal(n.beats[0].what, "the black-haired girl runs, her short black hair streaming"); assert.equal(n.beats[0].soft, undefined); assert.equal(n.beats[0].camera, "behind the black-haired girl");
  assert.equal(n.beats[1].after, "the black-haired girl's sleeve is torn"); assert.equal(n.beats[2].what, "The black-haired girl smiles"); assert.equal(n.premise, "The black-haired girl races a masked man");
  assert.deepEqual(n.beats[2].line, was.beats[2].line); assert.deepEqual(n.cast[1], was.cast[1]); assert.deepEqual(n.beats.map((b: any) => [b.from, b.to]), was.beats.map((b: any) => [b.from, b.to]));
});
test("an answer that would change the story is not used", () => {
  assert.equal(withLook(sp(), "m1", NEW, { ...GOOD, later: [] }), null, "the torn sleeve would be whole again");
  assert.equal(withLook(sp(), "m1", NEW, null), null);
  const n: any = withLook(sp(), "m1", NEW, { ...GOOD, label: "the masked man", shots: [{ shot: 1, what: "the masked man runs", after: "" }, { shot: 9, what: "x y z w", after: "" }] });
  assert.equal(n.cast[0].label, "the red-haired girl"); assert.equal(n.beats[0].what, sp().beats[0].what);
});
const deps = (o: any) => ({ env: ENV, fetch: async () => (o ? say(o) : new Response("no", { status: 400 })), sleep: async () => undefined, log: () => undefined }) as any;
const show = (m: any = {}, bible: any = {}): any => ({ cast: [{ id: "m1", name: "Aya", describe: "long red hair", ...m }], bible });
test("a thing of theirs that someone else wears from then on changes with it; any other look of someone else stays", () => {
  const was: any = sp(), other = was.cast.find((c: any) => c.id !== "m1"); was.beats[1].looks = [...(was.beats[1].looks ?? []), { who: other.id, look: "A tall masked man in grey, her teal sash tied round his arm." }];
  const n: any = withLook(was, "m1", NEW, { ...GOOD, given: [{ shot: 2, who: other.label, look: "A tall masked man in grey, her orange sash tied round his arm." }, { shot: 1, who: other.label, look: "not there" }, { shot: 2, who: "nobody", look: "x" }] });
  assert.equal(n.beats[1].looks.find((l: any) => l.who === other.id).look, "A tall masked man in grey, her orange sash tied round his arm."); assert.match(was.beats[1].looks.at(-1).look, /teal/);
  const short: any = withLook(was, "m1", NEW, { ...GOOD, given: [{ shot: 2, who: other.label, look: "A man." }] }); assert.match(short.beats[1].looks.find((l: any) => l.who === other.id).look, /teal/, "a look that lost most of itself is not used");
  assert.ok(withLook(sp(), "m1", NEW, GOOD), "an answer without it still counts");
});
test("saved with its mark; refused words, names and a lost answer change nothing", async () => {
  const o = { title: "t", screenplay: sp() }, go = (look: string, s = show(), a: any = GOOD) => changeLook(deps(a), o, s, { id: "m1", look }, castOf(s), "u1");
  const n = await go(NEW); assert.deepEqual(n.looks_changed, ["m1"]); assert.equal(n.screenplay.cast[0].look, NEW); assert.deepEqual(o.screenplay, sp());
  assert.equal(await go(sp().cast[0].look), o, "the same words: nothing is asked");
  await assert.rejects(go("red"), (e: any) => e.code === "look_short"); await assert.rejects(go("x".repeat(1201)), (e: any) => e.code === "look_long" && /1,200/.test(e.message));
  await assert.rejects(go("a nude woman with long hair"), (e: any) => e.code === "anime_refused"); await assert.rejects(go("Aya with short black hair and a coat"), (e: any) => e.code === "look_named");
  await assert.rejects(go(NEW, show(), null), (e: any) => e.code === "look_not_saved" && /Nothing was changed/.test(e.message));
});
test("characters the engine is shown a drawing of, and famous ones, are changed in the cast", () => {
  const o = { screenplay: sp() };
  assert.equal(lookFixed(o, show(), "m1"), null); assert.equal(lookFixed(o, show(), "x1"), null, "someone the writer added");
  for (const s of [show({ fan: "Somebody" }), show({ photo: { asset_id: "p" } }), show({ copied: { asset_id: "c" } }), show({}, { anime: { style: { id: "own" } } })]) assert.ok(lookFixed(o, s, "m1"));
  for (const x of [{ copy: {} }, { toon: {} }, { ref_ids: ["r"] }, { look_id: "l" }]) assert.ok(lookFixed({ ...o, ...x }, show(), "m1"));
});
test("an open page knows when a look was changed elsewhere; every other storyboard keeps its letters", () => {
  const row = (outline: any): any => ({ mode: "action", tier: "standard", kind: "short", seconds: 9, aspect: "9:16", language: "en", outline }), a = boardRev(row({ screenplay: sp() })), other = sp(); other.cast[0].look = NEW;
  assert.equal(boardRev(row({ screenplay: other })), a); assert.notEqual(boardRev(row({ screenplay: other, looks_changed: ["m1"] })), a);
});

// ---- who someone is, under all they wear (Dec 31 2026: our test woman was drawn as a man in six of six whole-look takes)
const STRONG = `${HER_FACE} Her build is a strong woman's: slim neck, narrow shoulders, a clear waist.`, PLAIN = `${HER_FACE} Her build is a woman's: slim neck, narrow shoulders, a clear waist.`;
const LONG = `A tall woman of about thirty with a strong build. Copper-red hair in one braid. A plum coat worn open over a cream shirt. ${"Brass buttons. ".repeat(20)}`.trim();
const worn = (look: string, later?: string): any => ({ premise: "p", world: "w", art: "", sound: "", places: [], cast: [{ id: "m1", label: "the plum-coat woman", look }, { id: "x1", label: "the stone crab", look: "A crab of grey stone." }],
  beats: [{ from: 0, to: 3, camera: "c", what: "she runs", sound: "s", ...(later ? { looks: [{ who: "m1", look: later }, { who: "x1", look: "The crab, cracked." }] } : {}) }] });
test("a strong or shaven-headed grown woman's face is described, early, once; nobody else's look is touched, and the person's own words about a face win", () => {
  assert.equal(sureLook("A tall woman of about thirty with a strong build. Red hair."), `A tall woman of about thirty with a strong build. ${STRONG} Red hair.`);
  assert.equal(sureLook("Slender swordswoman, shaved head, a grey cloak"), `Slender swordswoman, shaved head, a grey cloak. ${PLAIN}`, "no sentence ends: at the end");
  assert.equal(sureLook("A thirty-year-old woman in a red coat. An undercut."), `A thirty-year-old woman in a red coat. ${PLAIN} An undercut.`, "an age is not 'old'");
  for (const yes of ["A strong, tall woman. Boots.", "A powerfully built woman. Boots.", "A woman with a strong athletic build. Boots.", "A bald woman in grey. Boots.", "A woman with red hair, one side shaved close. Boots."]) assert.ok(sureLook(yes).includes(HER_FACE), yes);
  for (const own of ["A broad-shouldered woman in furs. Axe.", "A muscular woman. Boots.", "A woman with wide shoulders. Boots."]) assert.equal(sureLook(own), own.replace(". ", `. ${HER_FACE} `), "her own build stays hers");
  assert.equal(sureLook(sureLook(LONG)), sureLook(LONG), "once only");
  const full = `A tall woman of about thirty with a strong build. ${"A red sash. ".repeat(91)}White shoes.`; // (1,154 letters: what we add would take them past the 1,200 the film worker tells the engine)
  assert.ok(full.length > 1100 && full.length <= 1200); assert.equal(sureLook(full), full, "her shoes are not pushed out by our words");
  // an ordinary woman goes out in her own words: she was right without ours in three of three, and made up with them in three of three
  for (const same of ["A woman of twenty-eight, of average height and ordinary build. Freckles.", "Slender swordswoman, pale skin, a grey cloak", "A thirty-year-old woman in a red coat. Boots.", "A stout woman of forty. Apron.", "A woman with an athletic build. Boots.", "A strong-willed young woman in blue. Boots.", "A woman with strong hands, slim build. Boots.", "A woman with a strong gaze, short hair. Boots."]) assert.equal(sureLook(same), same);
  for (const same of ["A lively seventeen-year-old girl with short hair. A red scarf.", "An old woman with a strong build. A shawl.", "A weathered fisherwoman, head shaved. Oilskins.", "A strong woman with thin lips. Boots.", "A muscular woman with a square jaw. Boots.", "A strong woman in a fox mask. A cloak.", "A boyish young woman, head shaved. Cap.", "A robot woman of white steel, bald. Blue lights.", "A strong girl with a shaved head. Boots.",
    "A strong man with a shaved head. A red coat.", "A strong knight with a tattoo of a woman on his arm. Steel boots.", "A tall human boy, no woman in sight. Boots.", "A huge wolf of black smoke.", "", "A man who carries a woman. Boots."]) assert.equal(sureLook(same), same);
});
test("only a character whose words are kept whole since step one; every other order is the same object, letter for letter", () => {
  const sp = worn(LONG, "The tall woman, her coat torn. Bare hands."), copy = structuredClone(sp);
  for (const c of [{ id: "m1", describe: "a tall woman in a plum coat" }, { id: "m1", describe: "x".repeat(300) }, { id: "m1", describe: LONG, fan: "Someone" }, { id: "m1", describe: LONG, photo: { look: "l" } }, { id: "m1", describe: LONG, copied: {} }, { id: "m9", describe: LONG }]) assert.equal(surePeople(sp, [c]), sp);
  for (const c of [{ id: "m1", describe: LONG }, { id: "m1", describe: "brave", both: true }]) { const n = surePeople(sp, [c]);
    assert.ok(n.cast[0].look.startsWith(`A tall woman of about thirty with a strong build. ${STRONG} Copper`)); assert.equal(n.cast[1], sp.cast[1]);
    assert.equal(n.beats[0].looks![0].look, `The tall woman, her coat torn. ${PLAIN} Bare hands.`); assert.equal(n.beats[0].looks![1].look, "The crab, cracked."); assert.equal(n.beats[0].what, "she runs"); }
  assert.deepEqual(sp, copy, "the storyboard itself is never written on");
  const ordinary = worn(LONG.replace("a strong build", "an ordinary build"), "The tall woman, her coat torn. Bare hands."); assert.equal(surePeople(ordinary, [{ id: "m1", describe: LONG }]), ordinary, "the very same order");
  const man = worn("A short man with a beard. Sandals."); assert.equal(surePeople(man, [{ id: "m1", describe: LONG }]), man);
});
