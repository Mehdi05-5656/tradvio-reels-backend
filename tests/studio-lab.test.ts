import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { registerLab, labPrice, cleanInput, labAnchorFor, labTotalCap, labSpent, LAB_CALL_CAP_USD } from "../src/studio-lab.js";
import { clearAdminCacheForTests } from "../src/studio-admin-auth.js";
import { initCosts, flushCosts, resetCostsForTests } from "../src/studio-costs.js";

const ME = "166ee4e7-0de9-4038-b740-f6b3b609848c", ANN = "2f0c2a4e-1111-4222-8333-444455556666";
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const users: Record<string, any> = { [ME]: { id: ME, email: "support@clone8.io", email_confirmed_at: ago(1) }, [ANN]: { id: ANN, email: "ann@example.com", email_confirmed_at: ago(1) } };

test("lab prices: SAM 3 / 3.1 per 16 frames, upscalers per second or per output megapixel-frame, unknown refused", () => {
  assert.equal(labPrice("fal-ai/sam-3/video", { frames: 241 }), 0.08, "16 blocks x $0.005");
  assert.equal(labPrice("fal-ai/sam-3-1/video", { seconds: 10, fps: 24 }), 0.15);
  assert.equal(labPrice("fal-ai/bytedance-upscaler/upscale/video", { seconds: 12, fps: 24 }), 0.0864);
  assert.equal(labPrice("openimaginglab/flashvsr-plus", { width: 1080, height: 1920, frames: 288 }), 0.298598);
  assert.equal(labPrice("topaz/upscale/video/precision", { seconds: 12 }), 0.24);
  assert.equal(labPrice("fal-ai/some-other-model", { seconds: 10 }), null);
  assert.equal(labPrice("fal-ai/sam-3/video", {}), null, "no units: no price, nothing sent");
  assert.equal(labTotalCap({}), 28.6, "the round's $40 less the $11.40 spent before the lab"); assert.equal(labTotalCap({ STUDIO_LAB_CAP_USD: "0" }), 0);
});

test("lab input: https links only, never the host's own queue", () => {
  assert.ok(cleanInput({ video_url: "https://x.supabase.co/a.mp4", prompt: "person" }));
  assert.equal(cleanInput({ video_url: "http://169.254.169.254/latest" }), null);
  assert.equal(cleanInput({ image_urls: "file:///etc/passwd" }), null);
  assert.equal(cleanInput({ video_url: "https://queue.fal.run/fal-ai/x/requests/1" }), null);
  assert.equal(cleanInput([1, 2]), null);
});

test("lab anchor: honoured only on an admin's own job, and only for the known modes", async () => {
  const sb = { auth: { admin: { getUserById: async (id: string) => ({ data: { user: users[id] ?? null } }) } } } as any;
  const on = { STUDIO_LAB: "on" };
  assert.equal(await labAnchorFor(sb, { user_id: ME, options: { lab_anchor: "off" } }, on), "off");
  assert.equal(await labAnchorFor(sb, { user_id: ME, options: { lab_anchor: "off" } }, {}), null, "the lab switched off: ignored");
  assert.equal(await labAnchorFor(sb, { user_id: ANN, options: { lab_anchor: "off" } }, on), null, "a customer's job ignores it");
  assert.equal(await labAnchorFor(sb, { user_id: ME, options: { lab_anchor: "sideways" } }, on), null);
  assert.equal(await labAnchorFor(sb, { user_id: ME, options: {} }, on), null);
});

test("lab routes: 404 for anyone but the admin; priced, capped, booked as source lab; status only for the host's queue", async () => {
  clearAdminCacheForTests(); resetCostsForTests();
  const booked: any[] = [];
  let spent = 28.55, anchorJobsUsd = 0;
  const sb = {
    auth: { admin: { getUserById: async (id: string) => ({ data: { user: users[id] ?? null } }) } },
    from: (t: string) => ({
      select: () => ({
        eq: () => ({ limit: async () => ({ data: [{ usd: spent }], error: null }) }),
        not: () => ({ limit: async () => ({ data: anchorJobsUsd ? [{ id: "j1" }] : [], error: null }) }),
        in: () => ({ limit: async () => ({ data: [{ usd: anchorJobsUsd }], error: null }) }),
      }),
      insert: async (rows: any[]) => { assert.equal(t, "studio_costs"); booked.push(...rows); return { error: null }; },
    }),
  } as any;
  initCosts(() => sb);
  const sent: string[] = [];
  const f = (async (url: string, init: any) => {
    sent.push(`${init?.method} ${url}`);
    assert.ok(String(init?.headers?.Authorization ?? init?.headers?.authorization ?? "").startsWith("Key "), "the key goes to the host only");
    if (init?.method === "POST") return { status: 200, text: async () => JSON.stringify({ request_id: "r1" }) };
    if (url.endsWith("/status")) return { status: 200, text: async () => JSON.stringify({ status: "COMPLETED" }) };
    return { status: 200, text: async () => JSON.stringify({ video: { url: "https://v3.fal.media/files/x.mp4" } }) };
  }) as any;
  const app = express(); app.use(express.json());
  let who: any = null;
  app.use((req, _res, next) => { (req as any).auth = who; next(); });
  const env: Record<string, string> = { FAL_KEY: "k", STUDIO_LAB: "on" };
  registerLab(app, () => sb, { env, fetch: f });
  const srv = app.listen(0); const port = (srv.address() as any).port;
  const post = (p: string, body: any) => fetch(`http://127.0.0.1:${port}${p}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const sam = { endpoint: "fal-ai/sam-3/video", units: { frames: 241 }, input: { video_url: "https://x.supabase.co/a.mp4", prompt: "person" } };
  try {
    who = { user_id: ANN, email: "ann@example.com" };
    assert.equal((await post("/api/studio/admin/lab/fal", sam)).status, 404);
    who = { user_id: ME, email: "support@clone8.io" };
    const over = await post("/api/studio/admin/lab/fal", sam);
    assert.equal(over.status, 402, "28.55 + 0.08 is over what is left of the round's $40"); assert.equal(sent.length, 0, "nothing sent over the cap");
    spent = 1; anchorJobsUsd = 27.6;
    assert.equal(await labSpent(sb), 28.6, "the anchor test's own renders count too");
    assert.equal((await post("/api/studio/admin/lab/fal", sam)).status, 402, "1 + 27.6 spent: no room left");
    anchorJobsUsd = 0;
    env.STUDIO_LAB = "off";
    assert.equal((await post("/api/studio/admin/lab/fal", sam)).status, 404, "switched off: gone, even for the admin");
    env.STUDIO_LAB = "on";
    assert.equal((await post("/api/studio/admin/lab/fal", { ...sam, endpoint: "fal-ai/flux/dev" })).status, 400);
    assert.equal((await post("/api/studio/admin/lab/fal", { endpoint: "fal-ai/seedvr/upscale/video", units: { width: 1080, height: 1920, frames: 2000 }, input: sam.input })).status, 400, `over the $${LAB_CALL_CAP_USD} call cap`);
    const ok = await post("/api/studio/admin/lab/fal", sam);
    assert.equal(ok.status, 200);
    const b: any = await ok.json();
    assert.equal(b.usd, 0.08); assert.equal(b.request_id, "r1");
    assert.deepEqual(sent, ["POST https://queue.fal.run/fal-ai/sam-3/video"]);
    await flushCosts();
    assert.deepEqual([booked[0].source, booked[0].provider, booked[0].product, booked[0].usd, booked[0].ref, booked[0].user_id], ["lab", "fal", "fal-ai/sam-3/video", 0.08, "r1", ME]);
    assert.equal((await post("/api/studio/admin/lab/fal/status", { status_url: "https://evil.example/x", response_url: "https://evil.example/y" })).status, 400);
    const st: any = await (await post("/api/studio/admin/lab/fal/status", { status_url: b.status_url, response_url: b.response_url })).json();
    assert.equal(st.state, "done"); assert.equal(st.result.video.url, "https://v3.fal.media/files/x.mp4");
  } finally { srv.close(); resetCostsForTests(); }
});

test("lab budget: two calls sent at once cannot both slip under the cap (each cost is written before the next check)", async () => {
  clearAdminCacheForTests(); resetCostsForTests();
  const booked: any[] = [];
  const sb = {
    auth: { admin: { getUserById: async (id: string) => ({ data: { user: users[id] ?? null } }) } },
    from: (_t: string) => ({
      select: () => ({
        eq: () => ({ limit: async () => ({ data: [{ usd: 28.47 }, ...booked.map((r) => ({ usd: r.usd }))], error: null }) }),
        not: () => ({ limit: async () => ({ data: [], error: null }) }),
        in: () => ({ limit: async () => ({ data: [], error: null }) }),
      }),
      insert: async (rows: any[]) => { await new Promise((z) => setTimeout(z, 20)); booked.push(...rows); return { error: null }; },
    }),
  } as any;
  initCosts(() => sb);
  let n = 0;
  const f = (async () => ({ status: 200, text: async () => JSON.stringify({ request_id: `r${++n}` }) })) as any;
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { (req as any).auth = { user_id: ME, email: "support@clone8.io" }; next(); });
  registerLab(app, () => sb, { env: { FAL_KEY: "k", STUDIO_LAB: "on" }, fetch: f });
  const srv = app.listen(0); const port = (srv.address() as any).port;
  const body = JSON.stringify({ endpoint: "fal-ai/sam-3/video", units: { frames: 241 }, input: { video_url: "https://x.supabase.co/a.mp4" } });
  try {
    const both = await Promise.all([1, 2].map(() => fetch(`http://127.0.0.1:${port}/api/studio/admin/lab/fal`, { method: "POST", headers: { "Content-Type": "application/json" }, body })));
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 402], "28.47 + 0.08 fits, a second 0.08 does not");
    assert.equal(n, 1, "only one request reached the host");
  } finally { srv.close(); resetCostsForTests(); }
});
