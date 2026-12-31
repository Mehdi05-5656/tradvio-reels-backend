import test from "node:test"; import assert from "node:assert/strict";
import { sayOutside, seenFromOutside } from "../src/studio-anime-outside.js";
const barn = { id: "barn", look: "A weathered red plank barn with heavy sliding double doors, a square open loft window and a packed-earth floor." };
const film = (cameras: string[], place = barn, whats: string[] = []): any => ({ places: [place], beats: cameras.map((camera, i) => ({ from: i, to: i + 1, camera, place: place.id, what: whats[i] ?? "the giant white goose spreads its wings.", sound: "", hit: false })) });

test("What's in the Coat?, Dec 28 2026: the goose outside the shut barn doors is said to be outside, and nothing else changes", () => {
  const sp = film(["Medium wide from inside the barn at floor height.", "Close exterior three-quarter angle looking up the red doors.", "Interior wide from behind a hay pile."]), was = structuredClone(sp);
  assert.deepEqual(sayOutside(sp), [2]); assert.equal(sp.beats[1].what, "Now outside the barn. The giant white goose spreads its wings.");
  assert.deepEqual([sp.beats[0], sp.beats[2]], [was.beats[0], was.beats[2]]); assert.equal(sp.beats[1].camera, was.beats[1].camera);
  assert.deepEqual(sayOutside(sp), [], "said once, never twice");
});
test("left alone: no inside shot beside it, already said, a car on a road, a bridge's trusses, a place without doors", () => {
  for (const sp of [film(["wide", "exterior wide", "low angle"]), film(["inside the barn", "exterior wide"], barn, ["", "The goose waits outside."]),
    film(["tight two-shot inside the cabin", "orbits outside the passenger window"], { id: "city road", look: "A road past shop doors." }),
    film(["inside the steel truss tunnel", "low angle outside the red steel trusses"], { id: "steel skybridge", look: "A walkway to a door." }),
    film(["inside the cave", "exterior wide"], { id: "cave", look: "A deep cave of blue ice." })]) { const was = structuredClone(sp); assert.deepEqual(sayOutside(sp), []); assert.deepEqual(sp, was); }
  assert.deepEqual(sayOutside({ beats: [] } as any), []);
});
test("the camera's own words", () => {
  assert.ok(seenFromOutside("low close-up outside the barn", "barn")); assert.ok(seenFromOutside("from outside the shut doors", "barn")); assert.ok(seenFromOutside("Exterior wide", "barn"));
  assert.ok(!seenFromOutside("interior, looking out at the exterior light", "barn")); assert.ok(!seenFromOutside("tracking outside the trusses", "barn"));
});
