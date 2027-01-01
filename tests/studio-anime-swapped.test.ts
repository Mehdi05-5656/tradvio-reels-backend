import test from "node:test"; import assert from "node:assert/strict";
import { castSwapped, keptOf, screenplayRoom } from "../src/studio-anime-swapped.js";
import { ASTRA_MODEL, FAN_DIRECTOR_MODEL, GEMINI_ROOM, askDirector, astraBody } from "../src/studio-anime-director.js";
const chemist = "Middle-aged bald man with a lean build, brown goatee, stern eyes, and silver-framed rectangular glasses. Wears a tan jacket over an olive-green button-up shirt, beige chinos, black belt, wristwatch, and a black porkpie hat.";
const hero = "Comic-book superhero, tall and heavily muscular, light fair skin, stern face, long swept-back blond hair with no grey, no facial hair. Wears a golden-yellow bodysuit, dark blue gloves, boots and high-collared flowing blue cape, with a black belt.";
const given = (describe: string, more = {}): any => ({ id: "a", name: "N", describe, fan: "Somebody, A Show", copied: true, ...more });
const wrote = (label: string, look: string) => ({ cast: [{ id: "a", label, look }] });

test("Last Order, Dec 28 2026: the second writer's own people in a copied character's place are seen", () => {
  assert.equal(castSwapped(wrote("the white-haired chemist", "A tall, wiry woman of fifty-eight with long forearms, narrow shoulders and warm brown skin. White hair swept back in three large curved sections into a square knot. An ivory coat and an ultramarine scarf."), [given(chemist)]).length, 1);
  assert.equal(castSwapped(wrote("the white-haired chemist", "A tall, narrow man of sixty with long forearms, angular shoulders and warm brown skin. Thick white hair, a short white moustache, a green vest."), [given(chemist)]).length, 1, "another man is somebody else too");
  assert.equal(castSwapped(wrote("the gold-caped woman", "An adult woman with dark skin, black hair in five locks, copper gloves and a gold cape."), [given(hero)]).length, 1);
  assert.match(castSwapped(wrote("the woman", "A woman."), [given(chemist)])[0], /somebody else.*porkpie hat/s, "the next try is told who it is");
});
test("the same person, word for word or a little shorter, is left alone; so is anyone whose look is not set", () => {
  assert.equal(castSwapped(wrote("the bald man in the tan jacket", chemist), [given(chemist)]).length, 0);
  assert.equal(castSwapped(wrote("the bald chemist", "Bald man, brown goatee, silver-framed rectangular glasses, tan jacket over an olive-green shirt, beige chinos, black porkpie hat."), [given(chemist)]).length, 0);
  const other = wrote("the woman", "A woman in a red coat.");
  assert.equal(castSwapped(other, [given(chemist, { copied: false })]).length, 0, "a famous one the writer describes itself");
  assert.equal(castSwapped(other, [given(chemist, { copied: false, own: true })]).length, 1, "a famous one in the person's own picture");
  assert.equal(castSwapped({ cast: [] }, [given(chemist)]).length, 0); assert.equal(castSwapped(null, [given(chemist)]).length, 0); assert.equal(keptOf("", "x"), 1);
});
test("a script has the room it takes, within what one try has time for; every other question is asked as before", () => {
  for (const [s, took] of [[30, 18918], [45, 33939], [60, 25036]]) assert.ok(screenplayRoom(s) > took * 1.2, `${s} s`);
  assert.ok(screenplayRoom(90) <= 55000); assert.equal(screenplayRoom(600), GEMINI_ROOM);
  const ask = { system: "s", user: "u", schema: {}, max_tokens: 8950 };
  assert.equal((astraBody(ask, FAN_DIRECTOR_MODEL) as any).max_tokens, 27900); assert.equal((astraBody({ ...ask, gemini_room: 42150 }, FAN_DIRECTOR_MODEL) as any).max_tokens, 42150);
  assert.equal((astraBody({ ...ask, gemini_room: 42150 }, ASTRA_MODEL) as any).max_tokens, 8950, "the second writer's own room is unchanged");
});
test("who wrote the answer that is used is told", async () => {
  const by: string[] = [], fetch = (async (_u: string, i: any) => { const m = JSON.parse(i.body).model; return new Response(JSON.stringify(m === ASTRA_MODEL ? { choices: [{ message: { content: "{\"ok\":2}" } }] } : { choices: [{ finish_reason: "length", message: { content: "{" } }], usage: { completion_tokens: 99999 } })); }) as any;
  await askDirector({ env: { FAL_KEY: "f" }, fetch, log: () => undefined }, { system: "s", user: "u", schema: {}, max_tokens: 100, fan: true, by: (m) => by.push(m) }, "anime_screenplay", null);
  assert.deepEqual(by, [ASTRA_MODEL]);
});
