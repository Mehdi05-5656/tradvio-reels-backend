// The owner's condition for advanced mode (Dec 29 2026): ordinary anime films are written and ordered exactly as before.
// A show with nothing in its production room sends its writer and the film worker the same bytes as with the room
// switched off; a show with something in it sends the same and the room's words on top.
import test from "node:test";
import assert from "node:assert/strict";
import { writeEpisode, forgetEpisodes } from "../src/studio-anime-episode.js";
import { filmInput } from "../src/studio-anime-order.js";
import { readShow } from "../src/studio-cartoon.js";
import { addNote, changeNote, removeNote, notesOf } from "../src/studio-show-room.js";
import { ANN, animeShow, pgSb, studioDb } from "./helpers/pg-sb.js";

const ENV: any = { STUDIO_ANIME_ENABLED: "true", STUDIO_ANIME_STORY_CHECK: "off", STUDIO_ANIME_OPEN: "true", HIGGSFIELD_API_KEY: "h", ANTHROPIC_API_KEY: "a", FAL_KEY: "f" };
let db: any; test.after(() => db?.close());
const plain = (v: unknown) => JSON.stringify(v).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<id>").replace(/\d{4}-\d\d-\d\d[T ][\d:.]+(Z|\+00(:00)?)?/g, "<time>");
const script = (place: string) => ({ title: "The Tide Bell", logline: "A girl rings a bell.", plot: { setup: "a", development: "b", turn: "c", payoff: "d" }, premise: "a black-haired girl climbs a tower", world: "salt flats at dusk",
  cast: [{ id: "c1", label: "the black-haired girl", look: "Short black hair, a grey coat." }], places: [{ id: place, look: "a tower of grey stone" }],
  beats: Array.from({ length: 10 }, (_, i) => ({ from: i * 3, to: i * 3 + 3, camera: "slow push in", what: "the black-haired girl climbs the narrow steps with the lantern held out before her", sound: "wind", hit: false, line: null, place, seen: ["c1"] })) });
/** One film written on this show, and everything that was sent out for it. */
async function film(sb: any, id: string, env: any, raw: any, place = "tower") {
  forgetEpisodes(); const sent: any[] = [], show: any = await readShow(sb, ANN, id, "anime");
  const fetch = async (u: string, i: any) => { const b = JSON.parse(i.body); sent.push({ u, b }); if (/anthropic/.test(u)) { const f = JSON.stringify(b.output_config ?? ""), out = /"breaks"/.test(f) ? { breaks: [] } : /"ids"/.test(f) ? { ids: [] } : { fixes: [] }; return new Response(JSON.stringify({ model: "m", usage: {}, stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(out) }] }), { status: 200 }); }
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(script(place)) } }], usage: { cost: 0.05 } }), { status: 200 }); };
  const ep: any = await writeEpisode(sb, { env: { ...ENV, ...env }, fetch: fetch as any, log: () => undefined, sleep: async () => undefined } as any, ANN, show, "creator", raw, 0.01609); const order = await filmInput(sb, ANN, show, ep);
  await db.exec(`DELETE FROM studio_episodes WHERE show_id='${id}'`); return { sent, ep, order };
}
const ASKS: any[] = [{ kind: "short", aspect: "16:9", seconds: 30, mode: "acted", note: "She climbs the bell tower at dusk." }, { kind: "short", aspect: "9:16", seconds: 30, mode: "action" }, { kind: "short", aspect: "16:9", seconds: 30, mode: "narrated", language: "ja", note: "A quiet night." },
  { kind: "short", aspect: "16:9", seconds: 30, mode: "acted", script: "She climbs the tower. She rings the bell once. She waits for an answer from the sea." }];

test("a show with nothing in its room: every film is written and ordered byte for byte as with advanced mode off", async () => {
  db ??= await studioDb(); const sb = pgSb(db), show = await animeShow(sb), id = show.id; assert.equal((await notesOf(sb, ANN, id)).length, 0);
  for (const raw of ASKS) { const off = await film(sb, id, { STUDIO_ANIME_ROOM: "off" }, raw), on = await film(sb, id, { STUDIO_ANIME_ROOM: "on" }, raw), unset = await film(sb, id, {}, raw);
    assert.ok(off.sent.length >= 1); assert.equal(plain(on.sent), plain(off.sent), `${raw.mode}: what the writer is asked`); assert.equal(plain(unset.sent), plain(off.sent)); assert.equal(plain(on.order), plain(off.order), `${raw.mode}: what the film worker gets`); assert.equal(plain(on.ep.outline), plain(off.ep.outline)); assert.equal("room" in on.ep.outline, false); assert.equal("place_looks" in on.order, false); }
});
test("a room whose entries are all switched off or taken out is nothing too; one rule adds its words and changes none", async () => {
  db ??= await studioDb(); const sb = pgSb(db), id = (await animeShow(sb)).id, raw = ASKS[0], off = await film(sb, id, { STUDIO_ANIME_ROOM: "off" }, raw), n = await addNote(sb, ANN, id, { kind: "rule", body: "Lanterns never burn blue." }, "you");
  const on = await film(sb, id, {}, raw), a: string = off.sent[0].b.messages[1]?.content ?? off.sent[0].b.messages[0].content, b: string = on.sent[0].b.messages[1]?.content ?? on.sent[0].b.messages[0].content; assert.match(b, /Lanterns never burn blue/); const at = b.indexOf("THE SHOW'S OWN RULEBOOK"), extra = b.length - a.length; assert.ok(at > 0); assert.equal(b.slice(0, at) + b.slice(at + extra), a, "nothing else of the request changes"); assert.equal(on.ep.outline.room.rules, 1);
  await changeNote(sb, ANN, id, n.id, { on: false }); const quiet = await film(sb, id, {}, raw); assert.equal(plain(quiet.sent), plain(off.sent)); await removeNote(sb, ANN, id, n.id); assert.equal(plain((await film(sb, id, {}, raw)).sent), plain(off.sent));
});
test("a place with an approved picture is filmed from it; without one the order is as before", async () => {
  db ??= await studioDb(); const sb = pgSb(db), id = (await animeShow(sb)).id, raw = ASKS[0], n = await addNote(sb, ANN, id, { kind: "place", name: "Bell tower", body: "Leans toward the sea." }, "you"); const bare = await film(sb, id, {}, raw, "bell-tower"); assert.equal("place_looks" in bare.order, false);
  await sb.from("studio_show_notes").update({ pictures: [{ id: "p1", key: `${ANN}/x/1.jpg`, bucket: "studio-outputs", how: "words", seen: "Grey stone left, black water right.", at: "2026-12-29T00:00:00Z" }], chosen: "p1" }).eq("id", n.id);
  const got = await film(sb, id, {}, raw, "bell-tower"); assert.deepEqual((got.order as any).place_looks, [{ id: "bell-tower", name: "Bell tower", key: `${ANN}/x/1.jpg`, bucket: "studio-outputs" }]); assert.equal(got.ep.outline.screenplay.places[0].look, "Grey stone left, black water right."); assert.match(JSON.stringify(got.sent[0].b), /Grey stone left, black water right/);
});
test("a show whose maker wrote down how it is drawn: only the film's look changes, and it is their look", async () => {
  db ??= await studioDb(); const sb = pgSb(db), id = (await animeShow(sb)).id, raw = ASKS[0], off: any = (await film(sb, id, { STUDIO_ANIME_ROOM: "off" }, raw)).order; await addNote(sb, ANN, id, { kind: "look", name: "Look", body: "Only black, white and one warm colour.", always: true }, "you");
  const on: any = (await film(sb, id, {}, raw)).order, A = JSON.stringify(off), art = JSON.stringify(on).match(/"art":"(.*?)(?<!\\)"/)![1], was = A.match(/"art":"(.*?)(?<!\\)"/)![1]; assert.match(art, /^Only black, white and one warm colour\./); assert.ok(art.endsWith(was)); assert.equal(plain(JSON.parse(JSON.stringify(on).replace(art, was))), plain(off), "everything else the film worker gets is the same");
});
test("an episode their own files tell of keeps the name it has there; any other film keeps the writer's", async () => {
  db ??= await studioDb(); const sb = pgSb(db), show: any = await animeShow(sb), id = show.id, EP = "0a0b0c0d-1111-4222-8333-444455556666", now: any = await readShow(sb, ANN, id, "anime");
  await sb.from("studio_shows").update({ bible: { ...now.bible, anime: { ...now.bible.anime, plan: [{ id: EP, n: 2, title: "Bram Climbs", line: "", cast: [], places: [], seconds: null }] } } }).eq("id", id);
  const told = await film(sb, id, {}, { ...ASKS[0], scope: EP }), other = await film(sb, id, {}, ASKS[0]); assert.equal(told.ep.title, "Bram Climbs"); assert.equal(told.ep.outline.title, "Bram Climbs"); assert.equal(told.ep.outline.scope, EP); assert.equal(other.ep.title, "The Tide Bell");
});
