// One Take's own models (owner, Dec 17 2026). Only One Take lists them; the shared Cast of every other tool is unchanged.
// The picker sees the card (in their setting); a film copies the clean reference; the look recipe never reaches the page.
import test from "node:test";
import assert from "node:assert/strict";
import { CAST, ONE_TAKE_CAST, castById, castFor, publicCast } from "../src/studio-cast.js";
import { adstudioConfig } from "../src/studio-adstudio-routes.js";

test("One Take's models: varied, complete, private recipe, card for the picker and the clean reference for filming", () => {
  assert.equal(ONE_TAKE_CAST.length, 29);
  const ids = new Set(ONE_TAKE_CAST.map((c) => c.id)); assert.equal(ids.size, 29); assert.ok(CAST.every((c) => !ids.has(c.id)), "no id taken from the shared cast");
  for (const c of ONE_TAKE_CAST) {
    assert.match(c.image!, /\/onetake-cast\/ot-[a-z]+\.jpg$/); assert.match(c.card!, /\/onetake-cast\/ot-[a-z]+-card\.jpg$/); assert.ok(c.look.length > 60 && c.setting && c.voice.id && c.group);
    assert.equal(castById(c.id), c);
    const pub: any = publicCast(c); assert.equal(pub.image, c.card, "the picker shows the card"); assert.equal(pub.look, undefined); assert.equal(pub.group, c.group);
  }
  assert.deepEqual([...new Set(ONE_TAKE_CAST.map((c) => c.group))], ["Athletes", "Parents", "Early 20s", "Every walk of life"]);
  assert.ok(new Set(ONE_TAKE_CAST.map((c) => c.gender)).size === 3 && new Set(ONE_TAKE_CAST.map((c) => c.age)).size >= 5);
});

test("only One Take lists them; every other tool's cast is unchanged; an earlier presenter from the shared cast still resolves", () => {
  const listed = adstudioConfig(0.016, { admin: false, env: {} as any }).cast.map((c: any) => c.id);
  assert.deepEqual(listed, ONE_TAKE_CAST.map((c) => c.id));
  assert.ok(castFor({ admin: true }).every((c) => !c.id.startsWith("ot-")), "the shared cast's list has none of them");
  assert.equal(castById("maya")?.name, "Maya"); assert.equal((publicCast(castById("maya")!) as any).image, castById("maya")!.image, "a shared-cast member shows its own picture as before");
});
