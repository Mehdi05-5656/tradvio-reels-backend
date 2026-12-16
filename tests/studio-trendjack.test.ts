import { test } from "node:test";
import assert from "node:assert/strict";
import { TRENDJACK_TEMPLATES, templateById, templateList, templateKey, trendjackOn, trendjackOpen, useTemplate, TrendjackError , trendjackSwapPrompt, trendjackSwapOptions } from "../src/studio-trendjack.js";

const U = "11111111-1111-4111-8111-111111111111";
/** A stand-in for Supabase that keeps the real table's rule: studio_assets.bytes is NOT NULL (information_schema, Dec 15
 *  2026; a stand-in that accepted any row let the first live use fail). */
function fakeSb(opts: { copyError?: any; missing?: boolean; insertError?: any } = {}) {
  const copies: any[] = [], inserts: any[] = [], removed: string[] = [];
  return {
    copies, inserts, removed,
    storage: { from: (bucket: string) => ({
      list: async (_dir: string, o: any) => ({ data: opts.missing ? [] : [{ name: o.search, metadata: { size: 10029065 } }], error: null }),
      copy: async (from: string, to: string) => { copies.push({ bucket, from, to }); return opts.copyError ? { data: null, error: opts.copyError } : { data: { path: to }, error: null }; },
      remove: async (keys: string[]) => { removed.push(...keys); return { data: null, error: null }; },
    }) },
    from: (table: string) => ({ insert: async (row: any) => {
      if (opts.insertError) return { data: null, error: opts.insertError };
      for (const c of ["id", "user_id", "kind", "name", "object_key", "bytes"]) if (row[c] == null) return { data: null, error: { code: "23502", message: `null value in column "${c}" violates not-null constraint` } };
      inserts.push({ table, row }); return { data: null, error: null };
    } }),
  } as any;
}

test("the set: 22 real templates, each credited to its creator with a link, a length and its people", () => {
  assert.equal(TRENDJACK_TEMPLATES.length, 22);
  assert.equal(new Set(TRENDJACK_TEMPLATES.map((t) => t.id)).size, 22, "ids are unique");
  for (const t of TRENDJACK_TEMPLATES) {
    assert.ok(t.creator && /^https:\/\/(www\.)?(tiktok|instagram)\.com\//.test(t.link), `${t.id} credits its creator with a link`);
    assert.ok(t.seconds > 3 && t.seconds <= 30, `${t.id} is ${t.seconds} s`);
    assert.ok(t.people >= 1 && t.people <= 3);
    assert.ok((t.views ?? t.likes ?? 0) > 1_000_000, `${t.id} is proven viral`);
  }
  assert.deepEqual(TRENDJACK_TEMPLATES.filter((t) => t.explicit).map((t) => t.id), ["carrepair", "talking"], "the swearing ones are marked (owner: anything, marked Explicit)");
  assert.equal(templateById("vodka")?.name, "Two shots of vodka"); assert.equal(templateById("nope"), null);
});

test("switches: off unless set; open needs both", () => {
  assert.equal(trendjackOn({}), false); assert.equal(trendjackOpen({ STUDIO_TRENDJACK_OPEN: "true" }), false);
  assert.equal(trendjackOn({ STUDIO_TRENDJACK_ENABLED: "true" }), true);
  assert.equal(trendjackOpen({ STUDIO_TRENDJACK_ENABLED: "true", STUDIO_TRENDJACK_OPEN: "true" }), true);
});

test("the list: media addresses from the media base, none without it", () => {
  assert.equal(templateList({})[0].original_url, null);
  const l = templateList({ STUDIO_TRENDJACK_BASE: "https://media.example/trendjack/" });
  const v = l.find((t) => t.id === "vodka")!;
  assert.equal(v.original_url, "https://media.example/trendjack/vodka.mp4");
  assert.equal(v.mannequin_url, "https://media.example/trendjack/vodka-mannequin.mp4");
  assert.equal(v.poster_url, "https://media.example/trendjack/vodka.jpg");
});

test("use a template: its clip is copied into the person's library as an ordinary video, ready for a Swap", async () => {
  const sb = fakeSb(); const cuts: string[] = [];
  const r = await useTemplate(sb, U, "vodka", { log: () => undefined, detectCuts: async (_s, _u, id) => { cuts.push(id); } });
  assert.equal(r.template, "vodka"); assert.equal(r.seconds, 19.02); assert.equal(r.people, 1);
  assert.deepEqual(sb.copies, [{ bucket: "studio-uploads", from: templateKey("vodka"), to: `${U}/${r.asset_id}.mp4` }]);
  const row = sb.inserts[0].row;
  assert.equal(sb.inserts[0].table, "studio_assets");
  assert.deepEqual([row.user_id, row.kind, row.status, row.object_key, row.name], [U, "video", "ready", `${U}/${r.asset_id}.mp4`, "Trendjack · Two shots of vodka.mp4"]);
  assert.deepEqual(row.probe, { duration: 19.02, trendjack: "vodka" });
  assert.equal(row.bytes, 10029065, "the size, which the table requires");
  await new Promise((ok) => setImmediate(ok));
  assert.deepEqual(cuts, [r.asset_id], "the camera cuts are read, as for an upload");
});

test("use a template: an unknown one is refused, and one not uploaded yet says so without a library row", async () => {
  await assert.rejects(useTemplate(fakeSb(), U, "nope"), (e: any) => e instanceof TrendjackError && e.code === "template_not_found" && e.status === 404);
  const sb = fakeSb({ copyError: { message: "Object not found" } });
  await assert.rejects(useTemplate(sb, U, "vodka", { log: () => undefined }), (e: any) => e instanceof TrendjackError && e.code === "template_unavailable" && e.status === 503);
  assert.equal(sb.inserts.length, 0);
});

test("use a template: not in storage yet is refused before any copy; a refused library row leaves no copy behind", async () => {
  const none = fakeSb({ missing: true });
  await assert.rejects(useTemplate(none, U, "vodka", { log: () => undefined }), (e: any) => e.code === "template_unavailable");
  assert.equal(none.copies.length, 0);
  const sb = fakeSb({ insertError: { message: "boom" } });
  await assert.rejects(useTemplate(sb, U, "vodka", { log: () => undefined }));
  assert.deepEqual(sb.removed, [sb.copies[0].to], "the copy is removed when the row cannot be written");
});

test("the owner's hand-picks lead: the $100 Tip first, then You F'd the Transmission, You Talking Bout Me, the pool game, the couch pickup", () => {
  assert.deepEqual(TRENDJACK_TEMPLATES.slice(0, 5).map((t) => t.id), ["tip", "carrepair", "talking", "poolcats", "couchdog"]);
  const car = TRENDJACK_TEMPLATES[1];
  assert.equal(car.explicit, true, "strong language: marked Explicit, never on a Home loop");
  assert.equal(car.people, 2);
});

test("who changes: every template names one person (or the dog), or says both when everyone changes", () => {
  for (const t of TRENDJACK_TEMPLATES) {
    assert.ok(t.who && t.who.split(" ").length >= 4 && (t.everyone ? /^both /.test(t.who) : /^the /.test(t.who)), `${t.id} names who changes: "${t.who}"`);
  }
  assert.match(templateById("couchdog")!.who, /dog/, "the couch pickup's subject is the dog, not the camera holder");
  assert.match(templateById("carrepair")!.who, /lavender/, "the one the card's preview shows");
});

test("the swap words: who changes, everyone else and everything else as filmed", () => {
  const car = trendjackSwapPrompt(templateById("carrepair")!);
  assert.match(car, /^Replace the young man in the lavender tracksuit with the character from the reference image/);
  assert.match(car, /every other person stays exactly as filmed/, "two people: only the named one changes");
  assert.match(car, /camera cuts, lighting, on-screen text/);
  assert.doesNotMatch(trendjackSwapPrompt(templateById("parissuit")!), /every other person/, "one person: no such line");
});

test("a Trendjack copy's swap gets its template's words; anything with words of its own, or not a template, is left alone", () => {
  const filled = trendjackSwapOptions({ model: "light", prompt: "", seconds: 30 }, { duration: 29.9, trendjack: "couchdog" });
  assert.match(filled.prompt, /white long-haired dog/); assert.equal(filled.model, "light"); assert.equal(filled.seconds, 30);
  const own = { model: "light", prompt: "make him a robot" };
  assert.equal(trendjackSwapOptions(own, { trendjack: "couchdog" }), own, "their own words win");
  const cast = { model: "light", cast: [{ character: "noah" }, { character: "maya" }] };
  assert.equal(trendjackSwapOptions(cast, { trendjack: "closer" }), cast);
  const targets = { model: "light", targets: ["the man on the left"] };
  assert.equal(trendjackSwapOptions(targets, { trendjack: "closer" }), targets);
  const plain = { model: "light", prompt: "" };
  assert.equal(trendjackSwapOptions(plain, { duration: 9 }), plain, "not a Trendjack copy");
  assert.equal(trendjackSwapOptions(plain, { trendjack: "gone" }), plain, "a template no longer listed");
});

test("Elf changes both people and says so; mom is off the list and cannot be used again (owner, Dec 16 2026)", async () => {
  const elf = templateById("elf")!;
  assert.equal(elf.everyone, true);
  const words = trendjackSwapPrompt(elf);
  assert.match(words, /^Replace both people: the woman in the shower and the man/);
  assert.doesNotMatch(words, /every other person stays/, "no promise that the other one stays");
  const listed = templateList({}).map((t) => t.id);
  assert.ok(!listed.includes("mom"), "mom is off the list");
  assert.ok(listed.includes("elf") && listed.length === TRENDJACK_TEMPLATES.length - 1);
  assert.ok(templateById("mom"), "still known, so copies already made keep their words");
  await assert.rejects(() => useTemplate({} as any, "u1", "mom"), { code: "template_not_found" });
});
