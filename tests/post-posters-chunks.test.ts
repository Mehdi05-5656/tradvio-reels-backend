import test from "node:test";
import assert from "node:assert/strict";
import { withPostPosters } from "../src/studio-social.js";

test("post pictures for a big schedule: read in pieces, so one too-long read never blanks every card (owner, Nov 29 2026)", async () => {
  const U = "11111111-1111-4111-8111-111111111111";
  const n = 450, ids = Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
  const reads: number[] = [], signs: number[] = [];
  const sb: any = {
    from: () => { let asked: string[] = []; const q: any = { select: () => q, eq: () => q, in: (_k: string, v: string[]) => { asked = v; return q; },
      then: (res: any) => { reads.push(asked.length); return Promise.resolve(asked.length > 400 ? { data: null, error: { message: "fetch failed" } } : { data: asked.map((id) => ({ id, probe: { poster_key: `${U}/assets/${id}.jpg` } })), error: null }).then(res); } }; return q; },
    storage: { from: () => ({ createSignedUrls: async (keys: string[]) => { signs.push(keys.length); return { data: keys.map((k) => ({ path: k, signedUrl: `https://signed/${k}`, error: null })), error: null }; } }) },
  };
  const rows: any[] = ids.map((asset_id, i) => ({ id: `p${i}`, asset_id, output_key: null, status: "scheduled", platforms: ["tiktok"], options: {}, caption: "", results: [] }));
  const out: any[] = await withPostPosters(sb, U, rows);
  assert.ok(reads.every((x) => x <= 100), `reads ${reads}`); assert.ok(signs.every((x) => x <= 200));
  assert.equal(out.filter((p) => p.poster_url).length, n, "every card has its picture");
});
