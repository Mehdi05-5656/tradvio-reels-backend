// The production room of an anime show (docs/anime/ADVANCED_MODE): its bible, its files, its chat, and what a film gets
// from it. On a real Postgres with the real migrations (tests/helpers/pg-sb.ts); the models' answers are given here.
import test from "node:test";
import assert from "node:assert/strict";
import { addFile, addNote, alwaysRoom, changeNote, clashWithout, fileArrived, linesFor, notesOf, patchNote, placePicture, removeFile, removeNote, roomForPage, ROOM_LIMITS, sceneText, settled, filesOf, type NoteRow } from "../src/studio-show-room.js";
import { groupFound, intoBible, READ, readAgain, readShowFile, roomTick, stretchesOf, sweepFiles } from "../src/studio-show-read.js";
import { carryOut, shelf, talkTo, undoTalk } from "../src/studio-show-talk.js";
import { keepRules, placeId, placeLooks, roomForFilm, roomOrNot, settlePlaces } from "../src/studio-show-use.js";
import { readShow } from "../src/studio-cartoon.js";
import { ANN, animeShow, BOB, pgSb, studioDb } from "./helpers/pg-sb.js";

const ENV: any = { ANTHROPIC_API_KEY: "a", STUDIO_ANIME_ROOM: "on" }, no = "00000000-0000-4000-8000-000000000000";
/** Claude, answering by what it is asked for. `say(system, user)` gives the form; undefined = the host is down. */
const model = (say: (sys: string, user: string, body: any) => any) => { const calls: any[] = []; return { calls, d: { env: ENV, log: () => undefined, sleep: async () => undefined, fetch: (async (_u: string, i: any) => { const b = JSON.parse(i.body); calls.push(b); const c = b.messages[0].content, out = say(String(b.system), typeof c === "string" ? c : JSON.stringify(c), b); if (out === undefined) return new Response("down", { status: 500 }); return new Response(JSON.stringify({ model: b.model, usage: {}, stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(out) }] }), { status: 200 }); }) as any } as any }; };
const isReader = (s: string) => /`entries`|You read/i.test(s) && !/bring together|index of the show/i.test(s);
let shared: any; const start = async (o: any = {}) => { shared ??= await studioDb(); await shared.exec("DELETE FROM studio_shows; DELETE FROM studio_assets;"); const sb = pgSb(shared, o), raw = await animeShow(sb), show: any = await readShow(sb, ANN, raw.id, "anime"); return { db: shared, sb, show, id: raw.id as string }; };
test.after(() => shared?.close());

test("the room's tables: made twice without harm, closed to browsers, gone with the show", async () => {
  const { db, sb, id } = await start(); assert.deepEqual(db.skipped.map((x: string) => x.split(":")[0]), ["20261122000100_studio_credit_expiry_cron.sql"]);
  await db.exec(await (await import("node:fs/promises")).readFile("migrations/20261230000000_studio_show_room.sql", "utf8"));
  const n = await addNote(sb, ANN, id, { kind: "rule", body: "Lanterns never burn blue." }, "you"); assert.equal(n.always, true);
  for (const role of ["anon", "authenticated"]) { await db.exec(`SET ROLE ${role}`); for (const t of ["notes", "files", "passages", "talk"]) await assert.rejects(db.query(`SELECT * FROM studio_show_${t}`), /permission denied/); await db.exec("RESET ROLE"); }
  const b = (await db.query("SELECT public, file_size_limit FROM storage.buckets WHERE id='studio-show-files'")).rows[0]; assert.deepEqual([b.public, Number(b.file_size_limit)], [false, 50 * 1024 * 1024]);
  await sb.from("studio_shows").delete().eq("id", id); assert.equal((await notesOf(sb, ANN, id)).length, 0);
});
test("entries: theirs only, never over a newer change, held to their limits", async () => {
  const { sb, id } = await start(), n = await addNote(sb, ANN, id, { kind: "person", name: "  Kaoru   Mizuhara ", body: "17 years old.\n\n\nLeft-handed.", aka: ["Kao", "kao", "Kaoru Mizuhara"] }, "you");
  assert.deepEqual([n.name, n.body, n.aka, n.always], ["Kaoru Mizuhara", "17 years old.\n\nLeft-handed.", ["Kao"], false]);
  await assert.rejects(changeNote(sb, BOB, id, n.id, { body: "x" }), /not in this show|any more/); await assert.rejects(changeNote(sb, ANN, id, "nonsense", { body: "x" }));
  const newer = await changeNote(sb, ANN, id, n.id, { body: "18 years old." }); assert.equal(newer.by_whom, "you");
  await assert.rejects(patchNote(sb, n, { body: "an old tab's words" }), /just changed somewhere else/); assert.equal((await notesOf(sb, ANN, id))[0].body, "18 years old.");
  await assert.rejects(addNote(sb, ANN, id, { kind: "place", body: "a room" }, "you"), /Give it a name/); await assert.rejects(addNote(sb, ANN, id, { kind: "spell", body: "x" }, "you"), /Pick what this is/);
  await removeNote(sb, ANN, id, n.id); assert.equal((await notesOf(sb, ANN, id)).length, 0);
});
test("the always list has an end: past it a rule is kept, and comes up when it matters", async () => {
  const { sb, id } = await start(); for (let i = 0; i < ROOM_LIMITS.always_max; i++) await addNote(sb, ANN, id, { kind: "rule", body: `Law ${i}.` }, "you");
  const x = await addNote(sb, ANN, id, { kind: "rule", body: "One law more." }, "you"); assert.equal(x.always, false); await assert.rejects(changeNote(sb, ANN, id, x.id, { always: true }), /always list is full/);
  assert.equal(alwaysRoom(await notesOf(sb, ANN, id)), false);
});
test("told in several ways: each question once, one after the other, until one is left", () => {
  const chain = { a: "She is 17.", b: "She is 19.", more: [{ a: "She is 19.", b: "She is 21." }] }, n = { body: "She is 17.\nShe is 19.\nShe is 21.\nShe has a scar.", clash: chain };
  const one = settled(n, "a"); assert.equal(one.body, "She is 17.\nShe is 21.\nShe has a scar."); assert.deepEqual(one.clash, { a: "She is 17.", b: "She is 21." }, "19 is out: 17 stands against 21");
  const two = settled(one, "b"); assert.deepEqual([two.body, two.clash], ["She is 21.\nShe has a scar.", null]);
  assert.deepEqual(clashWithout({ a: "x is 1", b: "x is 2", more: [{ a: "y is 1", b: "y is 2" }] }, "x is 1"), { a: "y is 1", b: "y is 2" }, "another question is left alone");
  const inside = settled({ body: "Tetsu is 71 and has been blind for many years, since a storm took his boat and his brother.", clash: { a: "Tetsu is 68.", b: "Tetsu is 71" } }, "a"); assert.match(inside.body, /blind for many years/, "a line that says more than the loser keeps its other facts"); assert.match(inside.body, /Decided: Tetsu is 68/);
});
test("a long entry is given by the lines that matter, each with its own number; a short one whole", () => {
  const body = Array.from({ length: 400 }, (_, i) => (i === 333 ? "Her brother drowned under the lighthouse." : `Fact number ${i} about nothing much at all.`)).join("\n"), r = linesFor(body, "the lighthouse at night", 3000);
  assert.ok(r.lines.some((l) => l.n === 334 && /lighthouse/.test(l.t))); assert.equal(r.lines[0].n, 1); assert.equal(r.lines.length + r.more, 400); assert.ok(r.lines.reduce((a, l) => a + l.t.length + 1, 0) <= 3000);
  assert.deepEqual(linesFor("one\ntwo", "x", 3000), { lines: [{ n: 1, t: "one" }, { n: 2, t: "two" }], more: 0 }); assert.equal(linesFor("y".repeat(9000), "x", 500).lines[0].t.length, 500);
});

const pdfless = (text: string, name = "bible.txt") => ({ bytes: Buffer.from(text), name });
const drop = async (sb: any, id: string, f: { bytes: Buffer; name: string }, u = ANN) => { const { file, upload } = await addFile(sb, u, id, { name: f.name, bytes: f.bytes.length }); assert.equal(upload!.bucket, "studio-show-files"); assert.equal((await fileArrived(sb, u, id, file.id).catch((e) => e.code)) as any, "file_missing"); await sb.storage.from(upload!.bucket).upload(upload!.path, f.bytes); return fileArrived(sb, u, id, file.id); };
test("a file: uploaded, read whole, its facts in the bible with their source, its receipt in the chat, its scenes to film", async () => {
  const { sb, show, id } = await start(), text = `The lanterns\n\nLanterns never burn blue.\n\nKaoru Mizuhara is seventeen and left-handed.\n\nEpisode 1: The Tide Bell\n\nINT. BELL TOWER - NIGHT\n\nKaoru climbs. The bell is cracked.\n\nKAORU\nIt rang by itself.\n\nEXT. SALT FLATS - DAWN\n\nShe walks home.`;
  const { d } = model((s, u) => isReader(s) ? (/ALREADY WRITTEN DOWN/.test(u) ? { entries: [] } : { entries: [{ kind: "rule", name: "Lantern fire", aka: [], always: true, facts: [{ p: 1, t: "Lanterns never burn blue." }] }, { kind: "person", name: "Kaoru Mizuhara", aka: ["Kaoru"], always: false, facts: [{ p: 1, t: "Kaoru is seventeen." }, { p: 1, t: "Kaoru is left-handed." }] }] }) : { keep: [1, 2], clash: [] });
  const f = await drop(sb, id, pdfless(text)); assert.equal(f.state, "waiting"); await roomTick(sb, d);
  const done = (await filesOf(sb, ANN, id))[0]; assert.equal(done.state, "read", done.error ?? ""); assert.equal(done.pages_read, done.pages); assert.equal(done.missed.length, 0); assert.ok(done.scenes.length >= 2);
  const notes = await notesOf(sb, ANN, id), k = notes.find((n) => n.kind === "person")!; assert.match(k.body, /left-handed/); assert.equal(k.source[0].file_id, f.id); assert.equal(k.by_whom, "file"); assert.ok(notes.some((n) => n.kind === "rule" && n.always));
  const all = (await sb.from("studio_show_passages").select("body").eq("file_id", f.id).order("n")).data.map((p: any) => p.body).join(" ").replace(/\s+/g, " "); for (const w of text.split(/\s+/)) assert.ok(all.includes(w), `"${w}" is kept`);
  const s = await sceneText(sb, ANN, id, f.id, done.scenes.find((x) => /BELL TOWER/.test(x.title))!.n); assert.match(s.text, /bell is cracked[\s\S]*It rang by itself/); assert.doesNotMatch(s.text, /walks home/);
  const page: any = await roomForPage(sb, ANN, show, { credits: 9, count: 3 }); assert.match(page.talk.at(-1).body, /I read bible\.txt/); assert.ok(!JSON.stringify(page).includes(done.object_key!), "where a file is kept is never sent to the page");
  // taken out: its text and the upload go; what only it said goes when they ask for that, what they changed stays
  await changeNote(sb, ANN, id, k.id, { body: "Kaoru is sixteen." }); assert.equal(await removeFile(sb, ANN, id, f.id, "drop"), notes.length - 1); assert.deepEqual((await notesOf(sb, ANN, id)).map((n) => n.body), ["Kaoru is sixteen."]); assert.equal(sb.files.has(`studio-show-files/${done.object_key}`), false); assert.equal((await sb.from("studio_show_passages").select("n").eq("file_id", f.id)).data.length, 0);
});
test("a restart half way: what was read is not read again, nothing is in the bible twice", async () => {
  const { sb, id } = await start(), text = Array.from({ length: 24 }, (_, i) => `Chapter ${i + 1}\n\nThe lantern of house ${i + 1} is kept by keeper number ${i + 1}. ${"The tide comes and goes over the salt. ".repeat(70)}`).join("\n\n");
  let up = true, reads = 0; const asked: string[] = []; const { d } = model((s, u) => { if (!isReader(s)) return { keep: [1, 2, 3, 4], clash: [] }; if (/ALREADY WRITTEN DOWN/.test(u)) return { entries: [] }; const m = [...u.matchAll(/keeper number (\d+)/g)].map((x) => x[1]); if (!up && !asked.includes(m[0])) return undefined; reads++; asked.push(m[0]); if (reads >= 3) up = false; return { entries: m.map((n) => ({ kind: "thing", name: `Lantern ${n}`, aka: [], always: false, facts: [{ p: 1, t: `Kept by keeper number ${n}.` }] })) }; });
  const f = await drop(sb, id, pdfless(text)); const first = await readShowFile(sb, d, (await sb.from("studio_show_files").update({ state: "reading", tries: 1 }).eq("id", f.id).select("*").maybeSingle()).data);
  assert.equal(first.state, "read"); assert.ok(first.pages_read < first.pages, "it says that part was not read"); assert.ok(first.missed.some((m) => /not read this time/.test(m.why)));
  const before = [...asked], had = (await notesOf(sb, ANN, id)).length; up = true; reads = -99; await readAgain(sb, ANN, id, f.id); await roomTick(sb, d); const second = (await filesOf(sb, ANN, id))[0];
  assert.deepEqual([second.pages_read, second.missed.length], [second.pages, 0]); for (const b of before) assert.equal(asked.filter((x) => x === b).length, 1, `stretch ${b} was read once`);
  const names = (await notesOf(sb, ANN, id)).map((n) => n.name).sort(); assert.equal(new Set(names).size, names.length); assert.equal(names.length, 24); assert.ok(had < 24);
});
test("a file that cannot be opened says why at once; a file taken out while it is read leaves nothing", async () => {
  const { sb, id } = await start(), { d } = model(() => ({ entries: [] })); await drop(sb, id, { bytes: Buffer.from("%PDF-1.4 broken"), name: "a.pdf" }); await roomTick(sb, d); const f = (await filesOf(sb, ANN, id))[0]; assert.equal(f.state, "failed"); assert.ok((f.error ?? "").length > 10); assert.doesNotMatch(f.error!, /Error:|undefined/);
  await assert.rejects(addFile(sb, ANN, id, { name: "x.exe", bytes: 5 })); await assert.rejects(addFile(sb, ANN, id, { name: "a.pdf", bytes: 60 * 1024 * 1024 }), /up to 50 MB/); await assert.rejects(addFile(sb, ANN, id, { name: "a.pdf", bytes: 0 }), /empty/);
  const g = await drop(sb, id, pdfless("Some words about a lantern. ".repeat(30), "b.txt")); let hit = false; const m = model((s) => { if (isReader(s) && !hit) { hit = true; } return isReader(s) ? { entries: [{ kind: "thing", name: "Lantern", aka: [], always: false, facts: [{ p: 1, t: "It glows." }] }] } : { keep: [1], clash: [] }; });
  const inner = m.d.fetch; m.d.fetch = async (...a: any[]) => { if (!hit) { hit = true; await removeFile(sb, ANN, id, g.id, "keep"); } return inner(...a); }; await roomTick(sb, m.d); assert.equal((await sb.from("studio_show_passages").select("n").eq("file_id", g.id)).data.length, 0); assert.ok(!(await filesOf(sb, ANN, id)).some((x) => x.id === g.id));
});
test("five ages in one person's pages are four questions, not ten; places that only share a word stay apart", async () => {
  const { sb, id } = await start(), f: any = { id: no, user_id: ANN, show_id: id }, ages = [14, 15, 16, 17, 18].map((n, i) => ({ t: `Mio is ${n}.`, page: i + 1 }));
  const pairs: any[] = []; for (let a = 1; a <= 5; a++) for (let b = a + 1; b <= 5; b++) pairs.push({ a, b }); const { d } = model((s) => (/marked pairs/.test(s) ? { real: pairs.map((_, i) => i + 1) } : { keep: [1, 2, 3, 4, 5], clash: pairs }));
  await intoBible(sb, d, f, [{ kind: "person", name: "Mio", aka: [], facts: ages }]); const n = (await notesOf(sb, ANN, id))[0]; assert.equal(1 + (n.clash?.more?.length ?? 0), 4); assert.equal(n.clash!.pa, "page 1");
  let x: NoteRow = n; for (let i = 0; i < 4; i++) x = await changeNote(sb, ANN, id, n.id, { clash: "a" }); assert.equal(x.clash, null); assert.equal(x.body.split("\n").length, 1, "one age is left");
  const g = groupFound([{ kind: "place", name: "Mizuue salt pans", aka: [], facts: [{ t: "White.", page: 1 }] }, { kind: "place", name: "Mizuue terraces", aka: [], facts: [{ t: "Green.", page: 2 }] }, { kind: "person", name: "Kaoru Mizuhara", aka: [], facts: [{ t: "17.", page: 1 }] }, { kind: "person", name: "Kaoru", aka: [], facts: [{ t: "Left-handed.", page: 3 }] }], []); assert.equal(g.length, 3); assert.equal(g.find((y) => y.kind === "person")!.facts.length, 2);
});

test("a big document leaves room for the person's own rules, and for how the show looks", async () => {
  const { sb, id } = await start(), f: any = { id: no, user_id: ANN, show_id: id }, { d } = model((s) => (/marked pairs/.test(s) ? { real: [] } : { keep: Array.from({ length: 200 }, (_, i) => i + 1), clash: [{ a: 1, b: 2 }] }));
  await intoBible(sb, d, f, [{ kind: "rule", name: "Law", aka: [], always: true, facts: Array.from({ length: 90 }, (_, i) => ({ t: `Law ${i} holds.`, page: 1 })) }, { kind: "look", name: "Look", aka: [], always: true, facts: Array.from({ length: 90 }, (_, i) => ({ t: `Colour ${i} is used.`, page: 2 })) }]);
  const n = await notesOf(sb, ANN, id), on = (k: string) => n.filter((x) => x.kind === k && x.always).length; assert.deepEqual([n.length, on("rule"), on("look")], [180, 28, 12]); assert.ok(n.every((x) => !x.clash), "a pair that is no real contradiction is not marked"); assert.equal((await addNote(sb, ANN, id, { kind: "rule", body: "Mine." }, "chat")).always, true);
});
test("reading has an end: past its cost a person's files wait and say so, somebody else's are read; they go on when the day has moved on", async () => {
  const { db, sb, id } = await start(), other = await animeShow(sb, BOB, { name: "Bob's" }), { d } = model((s) => (/marked pairs/.test(s) ? { real: [] } : /entries/.test(s) ? { entries: [] } : { keep: [], clash: [] })), text = "Kaoru lights the lantern on the sea wall every night. ".repeat(4);
  const put = async (u: string, show: string, name: string) => { const r = await addFile(sb, u, show, { name, bytes: text.length }); sb.files.set(`studio-show-files/${r.upload!.path}`, { bytes: Buffer.from(text) }); return (await fileArrived(sb, u, show, r.file.id)).id; };
  await db.exec(`INSERT INTO studio_costs (user_id, provider, product, source, usd, basis, spent_at) VALUES ('${ANN}', 'anthropic', 'm', 'anime_room_read', ${READ.usd_day}, 'metered', now() - interval '2 hours')`);
  const mine = [await put(ANN, id, "a.txt"), await put(ANN, id, "b.txt")], bobs = await put(BOB, other.id, "c.txt"); await roomTick(sb, d);
  const st = async (u: string, s: string) => (await filesOf(sb, u, s)).map((f) => [f.state, !!f.error]); assert.deepEqual(await st(ANN, id), [["waiting", true], ["waiting", true]]); assert.deepEqual(await st(BOB, other.id), [["read", false]]); assert.match((await filesOf(sb, ANN, id))[0].error!, /today.*tomorrow/); assert.ok(mine && bobs);
  await roomTick(sb, { ...d, now: () => Date.now() + 25 * 3600_000 } as any); assert.deepEqual(await st(ANN, id), [["read", false], ["read", false]]); await db.exec("DELETE FROM studio_costs");
});
test("a removed show's files: no room taken at once, kept 30 days in case it was a slip, then erased; an upload that never came goes after a day", async () => {
  const { db, sb, id } = await start(), two = await animeShow(sb, ANN, { name: "Second" }), a = await addFile(sb, ANN, two.id, { name: "a.txt", bytes: 50 * 1024 * 1024 }); sb.files.set(`studio-show-files/${a.upload!.path}`, { bytes: Buffer.from("x") }); await db.exec(`UPDATE studio_show_files SET state='read', bytes=52428800`);
  await db.exec(`INSERT INTO studio_show_files (user_id, show_id, name, kind, bytes, state) SELECT '${ANN}', '${two.id}', 'x' || g, 'pdf', 52428800, 'read' FROM generate_series(1, 20) g`); await assert.rejects(addFile(sb, ANN, id, { name: "b.txt", bytes: 9 }), /1 GB/);
  await db.exec(`UPDATE studio_shows SET state='removed', updated_at=now() WHERE id='${two.id}'`); const b = await addFile(sb, ANN, id, { name: "b.txt", bytes: 9 }); assert.equal(await sweepFiles(sb), 0); assert.ok(sb.files.has(`studio-show-files/${a.upload!.path}`));
  assert.equal(await sweepFiles(sb, Date.now() + 26 * 3600_000), 1, "the upload that never came"); assert.equal((await filesOf(sb, ANN, id)).some((f) => f.id === b.file.id), false); assert.equal(await sweepFiles(sb, Date.now() + 31 * 86_400_000), 21); assert.equal(sb.files.has(`studio-show-files/${a.upload!.path}`), false); assert.equal(await sweepFiles(sb, Date.now() + 31 * 86_400_000), 0);
});
test("the chat: a decision becomes an entry, a correction drops the old line, undo puts it back", async () => {
  const { sb, show, id } = await start(); await addNote(sb, ANN, id, { kind: "person", name: "Kaoru", body: "17 years old.\nHer scar is on the right wrist." }, "you"); let answer: any; const { d, calls } = model(() => answer);
  answer = { reply: "Her scar is on the left wrist now.", changes: [{ do: "change", entry: 1, kind: "person", name: "", aka: [], drop: [2], add: ["Her scar is on the left wrist."], always: false }, { do: "add", entry: 0, kind: "rule", name: "Lantern fire", aka: [], drop: [], add: ["Lanterns never burn blue."], always: true }] };
  const r = await talkTo(sb, d, ANN, show, "no this isn't right, the scar is on her LEFT wrist. and lanterns never burn blue"); assert.deepEqual(r.talk.map((t) => t.role), ["you", "director"]); assert.deepEqual(r.talk[1].did.map((x) => x.do), ["changed", "added"]); assert.equal(r.talk[1].did[0].was, "Her scar is on the right wrist.");
  const bodies = async () => (await notesOf(sb, ANN, id)).map((n) => n.body).sort(); assert.deepEqual(await bodies(), ["Her scar is on the left wrist.\n17 years old.", "Lanterns never burn blue."]); assert.match(calls[0].messages[0].content, /2\) Her scar is on the right wrist/);
  const u = await undoTalk(sb, ANN, id, r.talk[1].id); assert.deepEqual(u.left, []); assert.deepEqual(await bodies(), ["17 years old.\nHer scar is on the right wrist."]); assert.equal((await undoTalk(sb, ANN, id, r.talk[1].id)).notes.length, 0, "undone once");
  await assert.rejects(undoTalk(sb, BOB, id, r.talk[1].id), /nothing to undo/); await assert.rejects(talkTo(sb, d, ANN, show, "x".repeat(4001)), /up to 4,000/); await assert.rejects(talkTo(sb, d, ANN, show, "  "), /Write something/);
});
test("the chat: an entry changed by hand since is not undone over; a line nobody was shown is never dropped; a down host keeps nothing", async () => {
  const { sb, show, id } = await start(); let answer: any = { reply: "Kept.", changes: [{ do: "add", entry: 0, kind: "place", name: "Bell tower", aka: [], drop: [], add: ["Leans toward the sea."], always: false }] }; const { d } = model(() => answer), r = await talkTo(sb, d, ANN, show, "there is a leaning bell tower"); const n = r.notes[0]; await changeNote(sb, ANN, id, n.id, { body: "It stands straight." });
  assert.deepEqual((await undoTalk(sb, ANN, id, r.talk[1].id)).left, ["Bell tower"]); assert.equal((await notesOf(sb, ANN, id))[0].body, "It stands straight.");
  const many = Array.from({ length: 80 }, (_, i) => ({ id: `n${i}`, kind: "thing", name: `Thing ${i}`, aka: [], body: "Heavy. ".repeat(600), always: false, live: true, updated_at: "2026-01-01" })) as any, s = shelf(many, "tell me about thing 42"); assert.ok(s.full.some((x) => x.id === "n42")); assert.equal(s.full.length + s.index.length, 80); assert.ok(s.full.length < 80);
  answer = undefined; const had = (await sb.from("studio_show_talk").select("id").eq("show_id", id)).data.length; await assert.rejects(talkTo(sb, d, ANN, show, "hello"), (e: any) => e.status === 503); assert.equal((await sb.from("studio_show_talk").select("id").eq("show_id", id)).data.length, had);
  const res = await carryOut(sb, ANN, id, await notesOf(sb, ANN, id), await notesOf(sb, ANN, id), { changes: [{ do: "remove", entry: 99 }, { do: "add", kind: "rule", add: [] }, { do: "explode", entry: 1 }, null] }); assert.deepEqual(res.did, []);
});

test("a film gets the rules, whoever is in it, what it touches and its places with their own ids; an empty room gives nothing", async () => {
  const { sb, show, id } = await start(), cast = [{ id: "c1", name: "Kaoru" }], ask = { ask: "Kaoru runs up the bell tower while it rings", seconds: 30, cast }; let picks: any = { ids: [1] }; const { d, calls } = model(() => picks);
  assert.equal(await roomForFilm(sb, d, ANN, show, ask), null); assert.equal(calls.length, 0, "nothing in the room: nobody is asked anything");
  await addNote(sb, ANN, id, { kind: "rule", body: "Lanterns never burn blue." }, "you"); await addNote(sb, ANN, id, { kind: "person", name: "Kaoru", body: "Left-handed. Scar on the left wrist." }, "you"); await addNote(sb, ANN, id, { kind: "place", name: "The Bell Tower", body: "131 steps, leans toward the sea." }, "you"); const law = await addNote(sb, ANN, id, { kind: "event", name: "The drowned year", body: "Every bell was silent for a year." }, "you"); await addNote(sb, ANN, id, { kind: "thing", name: "Rusty kettle", body: "Whistles in G." }, "you"); const off = await addNote(sb, ANN, id, { kind: "rule", body: "Everybody wears hats." }, "you"); await changeNote(sb, ANN, id, off.id, { on: false });
  const r = (await roomForFilm(sb, d, ANN, show, ask))!; assert.match(r.block, /Lanterns never burn blue/); assert.match(r.block, /Kaoru \(person, who is character id c1\): Left-handed/); assert.match(r.block, /id bell-tower: The Bell Tower\. 131 steps/); assert.doesNotMatch(r.block, /hats/); assert.deepEqual([r.places.has("bell-tower"), r.record.rules], [true, 1]);
  assert.ok(r.record.used.some((x) => x.id === law.id) !== r.record.used.some((x) => x.name === "Rusty kettle"), "one of the two is picked, by its number"); picks = undefined; assert.match((await roomForFilm(sb, d, ANN, show, ask))!.block, /Left-handed/, "without the picker the names still do");
  assert.equal(await roomForFilm(sb, { ...d, env: { ...ENV, STUDIO_ANIME_ROOM: "off" } }, ANN, show, ask), null); const t = new Set<string>(); assert.deepEqual([placeId("The Café", t), placeId("Cafe", t), placeId("潮の鐘", t)], ["cafe", "cafe-2", "潮の鐘"]);
});
test("the room cannot be read: asked once more, then the script is written without it and its record says so", async () => {
  const down: string[] = [], { sb, show, id } = await start({ down }), { d } = model(() => ({ ids: [] })); await addNote(sb, ANN, id, { kind: "rule", body: "Lanterns never burn blue." }, "you"); const o = { ask: "a run", seconds: 30, cast: [] };
  down.push("studio_show_notes"); assert.equal((await roomOrNot(sb, d, ANN, show, o))!.record.rules, 1); down.push("studio_show_notes", "studio_show_notes"); const r = (await roomOrNot(sb, d, ANN, show, o))!; assert.deepEqual([r.block, r.record.unread], ["", true]);
});
test("a place's approved picture: told in the script's words, filmed as it is chosen on the day, left out when taken off", async () => {
  const { sb, show, id } = await start(), n = await addNote(sb, ANN, id, { kind: "place", name: "Bell tower", body: "Leans." }, "you"), own = (await sb.from("studio_assets").select("id").eq("user_id", ANN).limit(1)).data[0].id;
  const p = await placePicture(sb, ANN, id, n.id, { asset_id: own }, async () => "A grey stone tower over black water."); assert.equal(p.chosen, p.pictures[0].id); await assert.rejects(placePicture(sb, BOB, id, n.id, { asset_id: own }, async () => null)); await assert.rejects(placePicture(sb, ANN, id, n.id, { pick: "nope" }, async () => null), /not kept any more/);
  const { d } = model(() => ({ ids: [] })), room = (await roomForFilm(sb, d, ANN, show, { ask: "at the bell tower", seconds: 30, cast: [] }))!; const sp: any = { places: [{ id: "bell-tower", look: "a tower" }, { id: "beach", look: "sand" }], beats: [{ from: 0, to: 4, place: "bell-tower", what: "x", camera: "y", sound: "z" }], cast: [] }; settlePlaces(sp, room); assert.equal(sp.places[0].look, "A grey stone tower over black water."); assert.equal(sp.places[1].look, "sand");
  const outline = { screenplay: sp, room: room.record }, L = (await placeLooks(sb, ANN, id, outline))!; assert.deepEqual(L.map((x) => [x.id, x.name, x.bucket]), [["bell-tower", "Bell tower", "studio-uploads"]]); await placePicture(sb, ANN, id, n.id, { pick: null }, async () => null); assert.equal(await placeLooks(sb, ANN, id, outline), null); assert.equal(await placeLooks(sb, ANN, id, { screenplay: sp }), null);
});
test("the script against the rules: a plain break is written again in place; a doubt or their own script is only told; a hiccup changes nothing", async () => {
  const sp = () => ({ cast: [{ id: "c1", label: "the black-haired girl", look: "short black hair" }], places: [], beats: [{ from: 0, to: 4, camera: "slow push in", what: "the black-haired girl lifts a lantern that burns bright blue", sound: "wind", line: { who: "c1", text: "Still burning." } }, { from: 4, to: 8, camera: "wide", what: "the black-haired girl walks along the shore", sound: "waves" }] }) as any, room: any = { rules: [{ id: "1", text: "Lanterns never burn blue." }], facts: [], record: {} }; let sure = 5, what = "the black-haired girl lifts a lantern that burns a warm amber";
  const { d } = model(() => ({ breaks: [{ rule: 1, shot: 1, sure, why: "The lantern burns blue.", camera: "slow push in", what, sound: "wind", line: "" }] })), o = { ask: "x", mend: true, user: ANN };
  const a = sp(); assert.equal((await keepRules(d, a, room, o)).mended, 1); assert.match(a.beats[0].what, /warm amber/); assert.equal(a.beats[0].line.text, "Still burning."); const own = sp(); assert.deepEqual((await keepRules(d, own, room, { ...o, mend: false })).missed.map((m) => m.beat), [1]); assert.deepEqual(own, sp());
  sure = 2; const b = sp(); assert.deepEqual(await keepRules(d, b, room, o), { mended: 0, missed: [] }); assert.deepEqual(b, sp()); sure = 5; what = "a lantern burns amber in an empty room, nobody there"; const c = sp(); assert.deepEqual([(await keepRules(d, c, room, o)).mended, c.beats[0].what], [0, sp().beats[0].what], "a rewrite that loses the person is not taken");
  const bad = model(() => undefined), e = sp(); assert.deepEqual(await keepRules(bad.d, e, room, o), { mended: 0, missed: [] }); assert.deepEqual(e, sp());
});
test("big shows stay quick: 3,000 entries, a million characters", async () => {
  const { sb, show, id } = await start(), rows = Array.from({ length: ROOM_LIMITS.notes_max }, (_, i) => ({ user_id: ANN, show_id: id, kind: ["person", "place", "thing", "event"][i % 4], name: `Entry ${i}`, aka: [], body: `Fact about entry ${i}. ${"The salt and the tide keep their own time here. ".repeat(7)}`, always: false, by_whom: "file", source: [] })); for (let i = 0; i < rows.length; i += 500) { const r = await sb.from("studio_show_notes").insert(rows.slice(i, i + 500)); assert.equal(r.error, null); }
  const { d } = model(() => ({ ids: [1, 2, 3] })); let t = Date.now(); const r = (await roomForFilm(sb, d, ANN, show, { ask: "Entry 1234 meets entry 77 at entry 9", seconds: 60, cast: [] }))!; const film = Date.now() - t; assert.ok(r.block.length <= 34_000, `${r.block.length}`); assert.match(r.block, /Entry 1234/); assert.match(r.block, /Entry 77\b/);
  t = Date.now(); const page = JSON.stringify(await roomForPage(sb, ANN, show, { credits: 9, count: 3 })), ms = Date.now() - t; await assert.rejects(addNote(sb, ANN, id, { kind: "thing", name: "One more", body: "x" }, "you"), /keeps up to 3,000/); console.log(`# room: film ${film} ms, page ${ms} ms, ${(page.length / 1e6).toFixed(2)} MB`); assert.ok(film < 4000 && ms < 4000);
});
test("stretches keep their cuts, so a restart finds its place", () => { const ps = Array.from({ length: 50 }, (_, i) => ({ body: "x".repeat(1000 + (i % 7) * 300) })), a = stretchesOf(ps); assert.deepEqual(a.map((s) => s.length), stretchesOf(ps).map((s) => s.length)); assert.equal(a.flat().length, 50); assert.ok(a.every((s) => s.reduce((x, p) => x + p.body.length, 0) <= READ.stretch)); });
