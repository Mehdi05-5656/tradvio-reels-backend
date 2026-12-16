import { test } from "node:test";
import assert from "node:assert/strict";
import { ALL_PRESET_CHARACTERS, LEGACY_PRESET_CHARACTERS, PRESET_CHARACTERS } from "../src/studio-knowledge.js";
import { RECIPES } from "../src/text-bot/recipes.js";

// the owner, Dec 16 2026: presets are popular kinds of characters (animal and holiday crews), "not generic bob and john
// doe characters", in every tool; the six generic people stay accepted so saved automations and plans keep working
test("presets offered: the animal and holiday crews; the generic six accepted but never offered", () => {
  assert.equal(PRESET_CHARACTERS.length, 16);
  for (const id of ["cheetah", "panther", "borzoi", "santa", "elf", "gnome", "snowman"]) assert.ok(PRESET_CHARACTERS.some((p) => p.id === id), id);
  for (const p of PRESET_CHARACTERS) assert.match(p.id, /^[a-z0-9_-]{2,40}$/, "the renderer accepts the id");
  for (const old of LEGACY_PRESET_CHARACTERS) {
    assert.ok(!PRESET_CHARACTERS.some((p) => p.id === old.id), `${old.id} is not offered`);
    assert.ok(ALL_PRESET_CHARACTERS.some((p) => p.id === old.id), `${old.id} is still accepted`);
  }
  const swap = RECIPES.find((r) => r.id === "swap")!;
  assert.match(swap.needs, /cheetah/, "the text bot names the crews");
  assert.doesNotMatch(swap.needs, /noah/, "and not the generic six");
});
