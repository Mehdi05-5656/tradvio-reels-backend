// One project at a time (owner, Dec 30 2026; docs/anime/ADVANCED_MODE/PROJECTS.md): a series set up from its own files, its
// characters, places and episodes ready to be made; what is one film's alone kept out of every other film; files dropped on
// the one-offs taken out into a series of their own. Real Postgres, real migrations; the models' answers are given here.
import test from "node:test";
import assert from "node:assert/strict";
import { addFile, addNote, changeNote, filesOf, notesOf, roomForPage, sceneText } from "../src/studio-show-room.js";
import { roomTick } from "../src/studio-show-read.js";
import { nameFrom, ownSeries, showFromFiles } from "../src/studio-show-new.js";
import { aroundPlaces, frameShow, loosePictures, placeLoose, prepareNotes, unprepared } from "../src/studio-show-prepare.js";
import { roomForFilm, showLooks } from "../src/studio-show-use.js";
import { talkTo } from "../src/studio-show-talk.js";
import { readShow } from "../src/studio-cartoon.js";
import { ANN, animeShow, BOB, pgSb, studioDb } from "./helpers/pg-sb.js";

const ENV: any = { ANTHROPIC_API_KEY: "a", STUDIO_ANIME_ROOM: "on" }, EP4 = "44444444-4444-4444-8444-444444444444", EP5 = "55555555-5555-4555-8555-555555555555";
const model = (say: (sys: string, user: string, body: any) => any) => { const calls: any[] = []; return { calls, d: { env: ENV, log: () => undefined, sleep: async () => undefined, fetch: (async (_u: string, i: any) => { const b = JSON.parse(i.body); calls.push(b); const c = b.messages[0].content, out = say(String(b.system), typeof c === "string" ? c : JSON.stringify(c), b); if (out === undefined) return new Response("down", { status: 400 }); return new Response(JSON.stringify({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(out) }], usage: { input_tokens: 10, output_tokens: 5 } }), { status: 200, headers: { "content-type": "application/json" } }); }) as any } }; };
let shared: any; const start = async () => { shared ??= await studioDb(); await shared.exec("DELETE FROM studio_shows; DELETE FROM studio_assets;"); const sb = pgSb(shared, {}), raw = await animeShow(sb), show: any = await readShow(sb, ANN, raw.id, "anime"); return { db: shared, sb, show, id: raw.id as string }; };
test.after(() => shared?.close());
const isFramer = (s: string) => /set up the page of a person's own anime show/.test(s);
const put = async (sb: any, id: string, name: string, text: string, scope: string | null = null) => { const { file, upload } = await addFile(sb, ANN, id, { name, bytes: Buffer.byteLength(text), ...(scope ? { scope } : {}) }); await sb.storage.from(upload!.bucket).upload(upload!.path, Buffer.from(text)); await sb.from("studio_show_files").update({ state: "waiting" }).eq("id", file.id).select("id"); return file.id as string; };
const person = (n: number, x: any = {}) => ({ n, name: "", draw: true, same_as: 0, given: true, look: "A thin boy of nineteen in a patched orange work jacket, cropped black hair.", role: "lead", personality: "quick", voice_of: "man", picture: 0, want: "w", flaw: "f", fear: "f", filter: "f", voice: ["short"], samples: ["Go."], poses: ["leans"], never: ["begs"], ...x });

test("the migration can be run twice, and what was there before it stays as it was", async () => {
  const { db, sb, id } = await start(), n = await addNote(sb, ANN, id, { kind: "rule", body: "Lanterns never burn blue." }, "you");
  await db.exec(await (await import("node:fs/promises")).readFile("migrations/20261231000000_studio_show_projects.sql", "utf8"));
  const [now] = await notesOf(sb, ANN, id); assert.deepEqual([now.id, now.body, now.scope ?? null, now.make ?? null], [n.id, n.body, null, null]);
});
test("a place is prepared knowing the hour and the weather told in other entries, and nothing of another film", async () => {
  const { sb, id } = await start(), { calls, d } = model((_s, u) => (/THEIR PICTURES OF PLACES/.test(u) ? { places: [{ n: 1, paint: true, part_of: 0, name: "Rice field stop", look: "A bus stop in a dark rice field at night, lit by one vending machine.", given: true, layout: "", picture: 0 }] } : { people: [person(1, { name: "Ume" })] }));
  await addNote(sb, ANN, id, { kind: "place", name: "Rice field stop", body: "A vending machine glows there.", scope: EP4 }, "file"); await addNote(sb, ANN, id, { kind: "person", name: "Ume", body: "She wakes at the Rice field stop on the last bus of the night.", scope: EP4 }, "file"); await addNote(sb, ANN, id, { kind: "rule", body: "Always snowing.", always: true, scope: EP5 }, "file");
  await prepareNotes(sb, d, ANN, id, EP4); const asked = calls.map((c) => c.messages[0].content as string).find((x) => /THEIR PICTURES OF PLACES/.test(x))!;
  assert.match(asked, /THE REST OF WHAT THEY WROTE\n[\s\S]*last bus of the night/); assert.doesNotMatch(asked, /snowing/); assert.match((await notesOf(sb, ANN, id, EP4)).find((n) => n.kind === "place")!.make!.look, /night/);
  // what holds everywhere first, then who names the place, then the rest, and never more than fits
  const n = (x: any) => ({ id: x.name, aka: [], kind: "person", always: false, live: true, ...x }) as any, all = [n({ name: "Oda", body: "Drives." }), n({ name: "Ume", body: "Sleeps at the Stop." }), n({ name: "Rain", kind: "rule", always: true, body: "It rains." }), n({ name: "Off", live: false, body: "Gone." }), n({ name: "Stop", kind: "place", body: "A stop." })];
  assert.equal(aroundPlaces(all, [all[4]]), "\n\nTHE REST OF WHAT THEY WROTE\n- Rain: It rains.\n- Ume: Sleeps at the Stop.\n- Oda: Drives."); assert.equal(aroundPlaces(all, [all[4]], 40), "\n\nTHE REST OF WHAT THEY WROTE\n- Rain: It rains.\n- Oda: Drives."); assert.equal(aroundPlaces([all[4]], [all[4]]), "");
});
test("a rule of one film is that film's alone: not in another film, not in the project's own rules, not in the look", async () => {
  const { sb, id, show } = await start(), { d } = model(() => ({ picked: [], keep: [], numbers: [] }));
  await addNote(sb, ANN, id, { kind: "rule", body: "Lanterns never burn blue.", always: true }, "you"); await addNote(sb, ANN, id, { kind: "rule", body: "It rains the whole time.", always: true, scope: EP4 }, "you"); await addNote(sb, ANN, id, { kind: "look", name: "Ink", body: "Drawn in grey ink wash.", always: true, scope: EP4 }, "you");
  const film = (scope?: string) => roomForFilm(sb, d as any, ANN, show, { ask: "They meet at the gate.", seconds: 30, cast: [], ...(scope ? { scope } : {}) } as any);
  const four = await film(EP4), five = await film(EP5), none = await film(); const text = (r: any) => JSON.stringify([r?.block, r?.rules]);
  assert.match(text(four), /rains the whole time/); assert.match(text(four), /never burn blue/); for (const r of [five, none]) { assert.doesNotMatch(text(r), /rains the whole time|ink wash/); assert.match(text(r), /never burn blue/); }
  assert.match(String(await showLooks(sb, ENV, ANN, id, undefined, EP4)), /ink wash/); assert.doesNotMatch(String(await showLooks(sb, ENV, ANN, id)), /ink wash/);
});
test("two entries of the same name, one for the project and one for a film, are two entries", async () => {
  const { sb, id } = await start(); await addNote(sb, ANN, id, { kind: "person", name: "Rafi", body: "Nineteen." }, "you"); await addNote(sb, ANN, id, { kind: "person", name: "Rafi", body: "Here he is nine.", scope: EP4 }, "you");
  assert.deepEqual((await notesOf(sb, ANN, id)).map((n) => n.body), ["Nineteen."]); assert.deepEqual((await notesOf(sb, ANN, id, EP4)).map((n) => n.body).sort(), ["Here he is nine.", "Nineteen."]); assert.equal((await notesOf(sb, ANN, id, "all")).length, 2);
});
test("what is told to the director with one film open is kept for that film", async () => {
  let asked = ""; const { sb, id, show } = await start(), { d } = model((_s, u) => (asked += u, { reply: "Kept.", changes: [{ do: "add", id: "", kind: "rule", name: "Rain", add: ["It rains the whole time."], always: true, aka: [] }] }));
  await talkTo(sb, d as any, ANN, show, "It rains the whole time", { scope: EP4, title: "The Tide Bell" });
  const all = await notesOf(sb, ANN, id, "all"); assert.deepEqual(all.map((n) => [n.body, n.scope]), [["It rains the whole time.", EP4]]); assert.match(asked, /The Tide Bell/);
  const page: any = await roomForPage(sb, ANN, show, { credits: 13, count: 3, one: 5 }); assert.deepEqual([...new Set(page.talk.map((t: any) => t.scope))], [EP4]);
});

test("a series starts at once under its folder's name, empty, and never past the most there can be", async () => {
  const { sb } = await start(), s = await showFromFiles(sb, ANN, { name: "Work/BREAKFALL_series v3.pdf" }); assert.equal(s.name, "BREAKFALL series v3"); assert.deepEqual([(s.bible as any).anime.from, (s.bible as any).anime.named ?? null, s.cast.length], ["files", null, 0]);
  const t = await showFromFiles(sb, ANN, { name: "My own name", typed: true }); assert.equal((t.bible as any).anime.named, true); assert.equal((await showFromFiles(sb, ANN, { name: "" })).name, "New series"); await assert.rejects(showFromFiles(sb, ANN, { name: "x", typed: true }), /two letters/);
  assert.equal(nameFrom("a/b/Salt <Couriers>.docx"), "Salt Couriers"); for (let i = 0; i < 30; i++) if (await showFromFiles(sb, ANN, { name: `S${i} show` }).then(() => false, (e) => e.code === "shows_full")) return; assert.fail("never full");
});
test("characters and places are got ready from the words: who to draw, who is only a crowd, what nobody described", async () => {
  const { sb, id, show } = await start(), a = await addNote(sb, ANN, id, { kind: "person", name: "Rafi Daro", body: "Nineteen, thin, orange jacket." }, "you"), b = await addNote(sb, ANN, id, { kind: "person", name: "Dock crowd", body: "Many workers." }, "you"), c = await addNote(sb, ANN, id, { kind: "place", name: "Sail loft", body: "Where Rafi sleeps." }, "you"), e4 = await addNote(sb, ANN, id, { kind: "person", name: "Guard", body: "Only here.", scope: EP4 }, "you");
  assert.equal(unprepared(await notesOf(sb, ANN, id), show), 3); let asked = "";
  const { d, calls } = model((s, u) => { asked += u; if (/THEIR PICTURES OF PLACES/.test(u)) return { places: [{ n: 1, name: "Sail loft", paint: true, part_of: 0, given: false, look: "A long wooden loft, sails hung to dry, one round window.", layout: "Window at the far end.", picture: 0 }] };
    return { people: [...u.split("THEIR PICTURES")[0].matchAll(/^(\d+)\. ([^:(\n]+)/gm)].map((m) => person(Number(m[1]), { name: m[2].trim(), draw: !/crowd/.test(m[2]) })) }; });
  const r = await prepareNotes(sb, d as any, ANN, id, null); assert.deepEqual(r, { people: 1, places: 1, failed: 0 }); assert.doesNotMatch(asked, /Guard/, "one film's people are not the project's");
  const n = new Map((await notesOf(sb, ANN, id, "all")).map((x) => [x.id, x])); assert.equal(n.get(a.id)!.make!.on, true); assert.equal(n.get(b.id)!.make!.on, false); assert.equal(n.get(c.id)!.make!.ours, true); assert.equal(n.get(e4.id)!.make ?? null, null);
  const page: any = await roomForPage(sb, ANN, show, { credits: 13, count: 3, one: 5 }), rafi = page.notes.find((x: any) => x.id === a.id); assert.equal(rafi.make.on, true); assert.match(rafi.make.look, /orange/); assert.equal(rafi.make.part, undefined, "the acting notes stay on the server");
  // nothing is asked twice; a changed entry is got ready again; what the person said themself is left alone
  const had = calls.length; await prepareNotes(sb, d as any, ANN, id, null); assert.equal(calls.length, had); await changeNote(sb, ANN, id, a.id, { body: "Nineteen, thin, a red jacket now." }); await prepareNotes(sb, d as any, ANN, id, null); assert.equal(calls.length, had + 1);
  await changeNote(sb, ANN, id, a.id, { make: { look: "My own words for how he looks, a green coat." } }); await changeNote(sb, ANN, id, a.id, { body: "Nineteen again." }); const mid = calls.length; await prepareNotes(sb, d as any, ANN, id, null); assert.equal(calls.length, mid); assert.match((await notesOf(sb, ANN, id)).find((x) => x.id === a.id)!.make!.look, /green coat/);
});
test("the model down: nothing is lost, it is said how many are not ready, and asked for again they are", async () => {
  const { sb, id, show } = await start(); await addNote(sb, ANN, id, { kind: "person", name: "Rafi", body: "Nineteen." }, "you"); let up = false; const { d } = model((_s, u) => (up ? { people: [person(1, { name: "Rafi" })] } : undefined));
  assert.equal((await prepareNotes(sb, d as any, ANN, id, null)).failed, 1); assert.equal(unprepared(await notesOf(sb, ANN, id), show), 1); up = true; assert.equal((await prepareNotes(sb, d as any, ANN, id, null)).people, 1); assert.equal(unprepared(await notesOf(sb, ANN, id), show), 0);
});

const SCRIPT = (n: number) => `EPISODE ${n}: ${["The Load", "The Fall"][n - 1]}\n\n0:00 Safra harbour. Rafi runs along the crane.\n\nRAFI\nHold the line ${n}.\n\n${"The sea turns over the stones. ".repeat(20)}`;
const reader = (over: (s: string, u: string) => any = () => undefined) => model((s, u) => { const o = over(s, u); if (o !== undefined) return o; if (isFramer(s)) { const h = [...u.matchAll(/F1, heading (\d+)[^:]*: EPISODE (\d)/g)]; return { title: "Breakfall", logline: "A boy who can hold any weight must learn to fall.", world: "Two cities.", tone: "Tense.", relationships: "", genre: "shonen_action", arc: ["He learns."], episodes: (h.length ? h : [["", "0", "1"]]).map((m) => ({ file: 1, heading: Number(m[1]), event: 0, number: Number(m[2]), title: ["The Load", "The Fall"][Number(m[2]) - 1], line: "It happens.", cast: [1], places: [], seconds: 180 })) }; }
  if (/THEIR PICTURES OF PEOPLE/.test(u)) return { people: [person(1, { name: "Rafi Daro" })] }; if (/THEIR PICTURES OF PLACES/.test(u)) return { places: [] }; if (/marked pairs/.test(s)) return { pairs: [] };
  return /entries/.test(s) ? (/ALREADY WRITTEN DOWN/.test(u) || !/Rafi/.test(u) ? { entries: [] } : { entries: [{ kind: "person", name: "Rafi Daro", aka: ["Rafi"], always: false, facts: [{ p: 1, t: "Rafi is nineteen and thin." }] }] }) : { keep: [1], clash: [] }; });
test("a series from its files: named, its page written, each episode with its own whole script", async () => {
  const { sb } = await start(), s = await showFromFiles(sb, ANN, { name: "breakfall v3.txt" }), { d, calls } = reader(); await put(sb, s.id, "breakfall v3.txt", `${SCRIPT(1)}\n\n${SCRIPT(2)}`); await roomTick(sb, d as any);
  const f = (await filesOf(sb, ANN, s.id))[0]; assert.equal(f.state, "read", f.error ?? ""); const now = await readShow(sb, ANN, s.id, "anime"), a: any = (now.bible as any).anime; assert.equal(now.name, "Breakfall"); assert.match((now.bible as any).logline, /learn to fall/);
  assert.deepEqual(a.plan.map((e: any) => [e.n, e.title, e.seconds, e.cast]), [[1, "The Load", 180, ["Rafi Daro"]], [2, "The Fall", 180, ["Rafi Daro"]]]); assert.deepEqual(a.proposed.map((p: any) => p.name), ["Rafi Daro"]);
  const two = await sceneText(sb, ANN, s.id, f.id, a.plan[1].scene); assert.match(two.text, /Hold the line 2/); assert.doesNotMatch(two.text, /Hold the line 1/);
  // read again, or one more file: the episodes keep their ids, so what is kept for one stays with it
  const ids = a.plan.map((e: any) => e.id), had = calls.length; assert.equal((await frameShow(sb, d as any, ANN, s.id)).episodes, 2); assert.equal(calls.length, had, "nothing new: nothing is asked");
  await sb.from("studio_shows").update({ bible: { ...(now.bible as any), anime: { ...a, framed: "old" } } }).eq("id", s.id).select("id"); await frameShow(sb, d as any, ANN, s.id); assert.deepEqual((((await readShow(sb, ANN, s.id, "anime")).bible as any).anime.plan).map((e: any) => e.id), ids);
});
test("a list of episodes, a line each: every one of them is there, not only the first", async () => {
  const { sb } = await start(), s = await showFromFiles(sb, ANN, { name: "glass-orchard.md" }), titles = ["The Flat Note", "Bram Climbs", "The Storm Choir"], { d } = reader((sys) => (isFramer(sys) ? { title: "Glass Orchard", logline: "A girl tunes glass trees.", world: "", tone: "", relationships: "", genre: "shonen_action", arc: [], episodes: titles.map((t, i) => ({ file: 1, heading: 0, event: 0, number: i + 1, title: t, line: `Line ${i + 1}.`, cast: [], places: [], seconds: 0 })) } : undefined));
  assert.equal(s.name, "Glass orchard", "a file's name is made readable"); await put(sb, s.id, "glass-orchard.md", `# Glass Orchard\n\n${titles.map((t, i) => `${i + 1}. ${t}. Line ${i + 1}.`).join("\n")}`); await addNote(sb, ANN, s.id, { kind: "event", name: "Bram Climbs", body: "Bram climbs the tallest tree." }, "you"); await roomTick(sb, d as any);
  const plan = ((await readShow(sb, ANN, s.id, "anime")).bible as any).anime.plan; assert.deepEqual(plan.map((e: any) => [e.n, e.title, e.line, !!e.file_id, !!e.note_id]), [[1, "The Flat Note", "Line 1.", false, false], [2, "Bram Climbs", "Line 2.", false, true], [3, "The Storm Choir", "Line 3.", false, false]]); assert.equal(new Set(plan.map((e: any) => e.id)).size, 3);
});
test("a name the person wrote stays, and a show made from an idea keeps its own page", async () => {
  const { sb, id, show } = await start(), { d } = reader(), t = await showFromFiles(sb, ANN, { name: "Load Bearers", typed: true }); await put(sb, t.id, "a.txt", SCRIPT(1)); await put(sb, id, "b.txt", SCRIPT(1)); await roomTick(sb, d as any); await roomTick(sb, d as any);
  assert.equal((await readShow(sb, ANN, t.id, "anime")).name, "Load Bearers"); const now = await readShow(sb, ANN, id, "anime"), was: any = show.bible, is: any = now.bible; assert.equal(now.name, show.name); assert.equal(is.logline, was.logline); assert.equal(is.anime.idea, was.anime.idea); assert.equal(is.anime.plan.length, 1);
});
test("files taken out of the one-offs: their entries leave, the person's own stay, and they are read into their own series", async () => {
  const { sb, id, show } = await start(), { d } = reader(); const own = await addNote(sb, ANN, id, { kind: "rule", body: "Nobody ever bleeds.", always: true }, "you"), f = await put(sb, id, "breakfall.txt", SCRIPT(1)), g = await put(sb, id, "other.txt", "A lamp stands on the pier. ".repeat(10)); await roomTick(sb, d as any); await roomTick(sb, d as any);
  assert.ok((await notesOf(sb, ANN, id)).some((n) => n.name === "Rafi Daro")); await assert.rejects(ownSeries(sb, BOB, show, { files: [f] })); await assert.rejects(ownSeries(sb, ANN, show, { files: [] }), /Pick the files/);
  const r = await ownSeries(sb, ANN, show, { files: [f] }); assert.deepEqual([r.files, r.left, r.moved, r.show.name], [1, 1, 0, "Breakfall"]); assert.deepEqual((await notesOf(sb, ANN, id)).map((n) => n.id), [own.id]); assert.deepEqual((await filesOf(sb, ANN, id)).map((x) => x.id), [g]);
  await roomTick(sb, d as any); assert.deepEqual((await notesOf(sb, ANN, r.show.id)).map((n) => n.name), ["Rafi Daro"]); assert.equal((await readShow(sb, ANN, r.show.id, "anime")).name, "Breakfall"); assert.equal(((await readShow(sb, ANN, r.show.id, "anime")).bible as any).anime.plan.length, 1);
  assert.equal((await sb.from("studio_show_passages").select("show_id").eq("file_id", f)).data.every((p: any) => p.show_id === r.show.id), true, "its pages are only in the new series");
});
test("an entry the person changed moves along when it is about those files alone; a file still being read is waited for", async () => {
  const { sb, id, show } = await start(), { d } = reader(), f = await put(sb, id, "breakfall.txt", SCRIPT(1)); await assert.rejects(ownSeries(sb, ANN, show, { files: [f] }), (e: any) => e.code === "file_busy"); await roomTick(sb, d as any);
  const n = (await notesOf(sb, ANN, id)).find((x) => x.name === "Rafi Daro")!; await changeNote(sb, ANN, id, n.id, { body: "He is twenty." }); const r = await ownSeries(sb, ANN, show, { files: [f], name: "My series" }); assert.deepEqual([r.left, r.moved, r.show.name], [0, 1, "My series"]); assert.equal((await notesOf(sb, ANN, id)).length, 0); assert.equal((await notesOf(sb, ANN, r.show.id))[0].body, "He is twenty.");
});
test("a picture nobody could name is asked about, and becomes who they say it is", async () => {
  const { sb, id, show } = await start(), asset = "77777777-7777-4777-8777-777777777777", f = await put(sb, id, "a.txt", "words"); await sb.from("studio_show_files").update({ state: "read", pictures: [{ asset_id: asset, page: 3, is: "person", of: "", figure: "sheet", shows: "A tall woman in a grey coat with a scar over one eye." }] }).eq("id", f).select("id");
  const loose = loosePictures(await notesOf(sb, ANN, id), await filesOf(sb, ANN, id)); assert.deepEqual(loose.map((x) => [x.asset_id, x.page]), [[asset, 3]]); const { d } = model(() => ({})); await assert.rejects(placeLoose(sb, d as any, ANN, show, { asset_id: "x" }), /not in this project/); await assert.rejects(placeLoose(sb, d as any, ANN, show, { asset_id: asset }), /who or where/);
  const n = await placeLoose(sb, d as any, ANN, show, { asset_id: asset, name: "Sana" }); assert.deepEqual([n.name, n.make!.on, n.make!.pic!.asset_id], ["Sana", true, asset]); assert.equal(loosePictures(await notesOf(sb, ANN, id), await filesOf(sb, ANN, id)).length, 0);
});
test("a script dropped for one film: its people are got ready for that film, and the series' own page is not touched", async () => {
  const { sb, id, show } = await start(), { d, calls } = reader(); await put(sb, id, "heist.txt", SCRIPT(1), EP4); await roomTick(sb, d as any); assert.ok(!calls.some((c) => isFramer(String(c.system))));
  assert.deepEqual((await notesOf(sb, ANN, id)).length, 0); const mine = (await notesOf(sb, ANN, id, EP4)).filter((n) => n.scope === EP4); assert.deepEqual(mine.map((n) => [n.name, n.make?.on]), [["Rafi Daro", true]]); assert.deepEqual((await readShow(sb, ANN, id, "anime")).bible, show.bible);
});
