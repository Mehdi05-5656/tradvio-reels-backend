// Connector v2, groups "clips" and "post" (src/mcp-v2/clips.ts, src/mcp-v2/post.ts; docs/api/INTEGRATIONS_PLAN.md §2.2):
// each spend tool prices first (only /quote and /me), and with confirm: true sends /jobs the SAME body its page sends
// (tradvio-reels-v2 feat/studio, the page line cited at each check); helpers hit their page's route; bad input is
// refused before any call that spends; the Trial Reel tool keeps chat posting's gate and never posts without confirm.
import test from "node:test";
import assert from "node:assert/strict";
import { CLIPS_TOOLS } from "../src/mcp-v2/clips.ts";
import { POST_TOOLS } from "../src/mcp-v2/post.ts";
import { PRESETS } from "../src/caption-engine.ts";
import { cleanLayout } from "../src/splitscreen-layout.ts";

type Call = { method: string; path: string; body?: any; o?: any };
const ctx = { client: "claude" as const };
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", J = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const QUOTE = { status: 200, json: { credits: 42, summary: "A thing" } };
const ME = { status: 200, json: { balance: 900, active: true } };
const JOB = { status: 201, json: { job: { id: J } } };
const fake = (answers: Record<string, { status: number; json: any }> = {}) => {
  const calls: Call[] = [];
  const all = { "POST /api/studio/quote": QUOTE, "GET /api/studio/me": ME, "POST /api/studio/jobs": JOB, ...answers };
  const call = async (method: "GET" | "POST", path: string, body?: unknown, o?: any) => { calls.push({ method, path, body, o }); return (all as any)[`${method} ${path.split("?")[0]}`] ?? { status: 404, json: { error: "nope" } }; };
  return { call, calls };
};
const tool = (name: string) => { const t = [...CLIPS_TOOLS, ...POST_TOOLS].find((x) => x.def.name === name); assert.ok(t, name); return t!; };
const text = (r: any) => r.content[0].text as string;
const paths = (calls: Call[]) => calls.map((c) => `${c.method} ${c.path.split("?")[0]}`);

/** Without confirm: only the quote and the balance; with confirm: the same body to /jobs. Returns the body sent. */
async function spends(name: string, args: any, answers: Record<string, { status: number; json: any }> = {}) {
  const priced = fake(answers);
  const p = await tool(name).run(args, priced.call, ctx);
  assert.equal(p.isError, undefined, text(p)); assert.equal(p.structuredContent?.started, false);
  assert.ok(!paths(priced.calls).includes("POST /api/studio/jobs"), `${name} must not start without confirm`);
  const quoted = priced.calls.find((c) => c.path === "/api/studio/quote")!.body;
  const started = fake(answers);
  const s = await tool(name).run({ ...args, confirm: true }, started.call, ctx);
  assert.equal(s.structuredContent?.started, true, text(s)); assert.equal(s.structuredContent?.job_id, J);
  const job = started.calls.find((c) => c.path === "/api/studio/jobs")!;
  assert.deepEqual(job.body, quoted, "the job is the request that was priced");
  assert.equal(job.o?.headers?.["x-clone8-feature"], name);
  return { body: job.body, priced: priced.calls, started: started.calls };
}

test("the group's tools: grouped, behind the right switches, well described, the right hints", () => {
  assert.deepEqual(CLIPS_TOOLS.map((t) => [t.def.name, t.open]), [["clone8_make_clips", "clips"], ["clone8_live_lookup", "live_clips"], ["clone8_make_live_clips", "live_clips"], ["clone8_make_captions", "captions"],
    ["clone8_viral_hook_ideas", "clip_hooks"], ["clone8_make_viral_hook", "clip_hooks"], ["clone8_split_screen_options", "splitscreen"], ["clone8_make_split_screen", "splitscreen"]]);
  assert.deepEqual(POST_TOOLS.map((t) => [t.def.name, t.open]), [["clone8_post_trial_reel", null], ["clone8_auto_replies", null]]);
  for (const t of CLIPS_TOOLS) assert.equal(t.group, "clips"); for (const t of POST_TOOLS) assert.equal(t.group, "post");
  for (const t of [...CLIPS_TOOLS, ...POST_TOOLS]) {
    const d = t.def, spend = /^clone8_make_/.test(d.name);
    assert.match(d.description, spend ? /confirm: true it starts and spends the credits/ : d.name === "clone8_post_trial_reel" ? /confirm: true/ : /Free to call/, d.name);
    assert.equal((d.annotations as any).readOnlyHint, !spend && d.name !== "clone8_post_trial_reel", d.name);
    assert.doesNotMatch(`${d.title} ${d.description} ${JSON.stringify(d.inputSchema)}`, /higgsfield|\bfal\b|seedance|kling|seedream|wan |minimax|elevenlabs|replicate|runway|zernio|claude haiku|gemini|whisper/i, d.name);
  }
  assert.deepEqual(tool("clone8_post_trial_reel").def.annotations, { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true });
  assert.equal((tool("clone8_auto_replies").def.annotations as any).openWorldHint, false);
});

test("clips: a YouTube link or a library video, the page's body", async () => {
  // Clips.tsx:68: { tool: 'clips', asset_id, options: { ...(url ? { url, language, quality } : {}), format, length, ...(count), ...(captions) } }
  const yt = await spends("clone8_make_clips", { link: "https://www.youtube.com/watch?v=abc", length: "long", count: 5, quality: "1080", captions: "pill" });
  assert.deepEqual(yt.body, { tool: "clips", asset_id: null, options: { url: "https://www.youtube.com/watch?v=abc", language: "original", quality: "1080", format: "vertical", length: "long", count: 5, captions: { style: { id: "pill" }, keywords: true, fillers: true } } });
  assert.deepEqual(paths(yt.priced).sort(), ["GET /api/studio/me", "POST /api/studio/quote"]);
  const up = await spends("clone8_make_clips", { asset_id: A });
  assert.deepEqual(up.body, { tool: "clips", asset_id: A, options: { format: "vertical", length: "standard" } }, "an upload: no url, language or quality; no count until picked; no captions");
  for (const bad of [{}, { link: "https://www.youtube.com/watch?v=abc", asset_id: A }, { asset_id: "nope" }, { link: "https://vimeo.com/1" }, { asset_id: A, length: "huge" }, { asset_id: A, count: 0 }, { asset_id: A, captions: "luxe" }]) {
    const s = fake(); const r = await tool("clone8_make_clips").run(bad, s.call, ctx);
    assert.equal(r.isError, true, JSON.stringify(bad)); assert.deepEqual(s.calls, []);
  }
  const twitch = await tool("clone8_make_clips").run({ link: "https://www.twitch.tv/videos/123456789" }, fake().call, ctx);
  assert.match(text(twitch), /clone8_make_live_clips/);
});

test("live clips: lookup and search, then the page's body for a past broadcast and for one on now", async () => {
  const VOD = "https://www.twitch.tv/videos/123456789";
  const past = { status: 200, json: { platform: "twitch", channel: { login: "abc", channel: "Abc", live: false }, broadcasts: [{ url: VOD, title: "Day 1", seconds: 7200, started_at: "2026-12-01T10:00:00Z" }], live_mode: false } };
  const s = fake({ "GET /api/studio/live/lookup": past });
  const r = await tool("clone8_live_lookup").run({ link: "https://www.twitch.tv/abc" }, s.call, ctx);
  assert.equal(s.calls[0].path, `/api/studio/live/lookup?url=${encodeURIComponent("https://www.twitch.tv/abc")}`);
  assert.match(text(r), /Day 1 · 120 min · 2026-12-01 · https:\/\/www\.twitch\.tv\/videos\/123456789/);
  const q = fake({ "GET /api/studio/live/search": { status: 200, json: { creators: [{ login: "abc", channel: "Abc", live: true, url: "https://www.twitch.tv/abc" }] } } });
  assert.match(text(await tool("clone8_live_lookup").run({ name: "@abc" }, q.call, ctx)), /Abc \(live now\): https:\/\/www\.twitch\.tv\/abc/);
  assert.equal(q.calls[0].path, "/api/studio/live/search?q=abc");
  assert.equal((await tool("clone8_live_lookup").run({ link: "https://example.com/x" }, fake().call, ctx)).isError, true);

  // LiveClips.tsx:113: { tool: 'clips', asset_id: null, options: { url: picked.url, length, strictness, quality, ...partSent, ...(count), ...(captions) } }
  const done = await spends("clone8_make_live_clips", { broadcast: VOD, strictness: "best", captions: "neon" }, { "GET /api/studio/live/lookup": past });
  assert.deepEqual(done.body, { tool: "clips", asset_id: null, options: { url: VOD, length: "standard", strictness: "best", quality: "720", captions: { style: { id: "neon" }, keywords: true, fillers: true } } });
  // a stream on now, in the live flow (LiveClips.tsx:111-112): the part read is sent, latest hour by default
  const on = { status: 200, json: { ...past.json, broadcasts: [{ ...past.json.broadcasts[0], live: true }], live_mode: true } };
  assert.equal((await spends("clone8_make_live_clips", { broadcast: VOD }, { "GET /api/studio/live/lookup": on })).body.options.scope, "latest_60");
  assert.equal((await spends("clone8_make_live_clips", { broadcast: VOD, part: "latest_30", count: 4 }, { "GET /api/studio/live/lookup": on })).body.options.scope, "latest_30");
  // a part for a past broadcast, a channel link, a bad link: refused, nothing priced
  for (const [args, ans] of [[{ broadcast: VOD, part: "latest_30" }, past], [{ broadcast: "https://www.twitch.tv/abc" }, past], [{ broadcast: "https://youtube.com/watch?v=1" }, past]] as const) {
    const f = fake({ "GET /api/studio/live/lookup": ans }); const x = await tool("clone8_make_live_clips").run(args, f.call, ctx);
    assert.equal(x.isError, true, JSON.stringify(args)); assert.ok(!paths(f.calls).includes("POST /api/studio/quote"));
  }
});

test("captions: the chosen preset and switches, each video with its words, as Captions.tsx sends", async () => {
  // Captions.tsx:47-51: options { items: [{ asset_id, words }], style: settings.style (a preset), keywords, fillers, censor }
  const r = await spends("clone8_make_captions", { asset_ids: [A, B, A], style: "karaoke", censor: true });
  assert.deepEqual(r.body, { tool: "captions", asset_id: null, options: { items: [{ asset_id: A, words: null }, { asset_id: B, words: null }], style: PRESETS.find((p) => p.id === "karaoke"), keywords: true, fillers: true, censor: true } });
  assert.equal((await spends("clone8_make_captions", { asset_ids: [A] })).body.options.style.id, PRESETS[0].id, "the page starts on the first preset");
  for (const bad of [{ asset_ids: [] }, { asset_ids: ["x"] }, { asset_ids: [A], style: "nope" }]) {
    const s = fake(); assert.equal((await tool("clone8_make_captions").run(bad, s.call, ctx)).isError, true); assert.deepEqual(s.calls, []);
  }
});

test("viral hook: ideas from the page's route, then the pack the Viral Hook page sends", async () => {
  const ideas = { status: 200, json: { candidate: true, why: "", scene: "sky", zone: null, ideas: [{ kind: "meteor", title: "A meteor", event: "secret words", sound: "boom" }] } };
  const s = fake({ "POST /api/studio/clip-hook/ideas": ideas });
  const r = await tool("clone8_viral_hook_ideas").run({ asset_id: A }, s.call, ctx);
  assert.deepEqual(s.calls[0].body, { asset_id: A }); assert.match(text(r), /meteor: A meteor/);
  assert.deepEqual(r.structuredContent?.ideas, [{ kind: "meteor", title: "A meteor" }]);
  const k = fake({ "POST /api/studio/clip-hook/ideas": ideas }); await tool("clone8_viral_hook_ideas").run({ asset_id: A, kind: "meteor" }, k.call, ctx);
  assert.deepEqual(k.calls[0].body, { asset_id: A, kinds: ["meteor"] }, "ViralHook.tsx:133: one kind checked on a clip");
  // ViralHook.tsx:139 with lib/viral-hook.ts itemsOf: { asset_id, kind } | { asset_id, event } | { asset_id }
  const m = await spends("clone8_make_viral_hook", { clips: [{ asset_id: A, kind: "meteor" }, { asset_id: B, idea: "  a whale   jumps over the hill  " }, { asset_id: J }] });
  assert.deepEqual(m.body, { tool: "instrument", asset_id: null, options: { clip_hook_pack: { items: [{ asset_id: A, kind: "meteor" }, { asset_id: B, event: "a whale jumps over the hill" }, { asset_id: J }] } } });
  for (const bad of [{ clips: [] }, { clips: [{ asset_id: "x" }] }, { clips: [{ asset_id: A, kind: "meteor", idea: "a whale jumps over the hill" }] }, { clips: [{ asset_id: A, idea: "too short" }] }, { clips: Array.from({ length: 11 }, () => ({ asset_id: A })) }]) {
    const f = fake(); assert.equal((await tool("clone8_make_viral_hook").run(bad, f.call, ctx)).isError, true); assert.deepEqual(f.calls, []);
  }
});

test("split screen: the gameplays, then the editor's layout (auto-framed, then the person's choices) as the page sends it", async () => {
  const box = { x: 0.5, y: 0.4, zoom: 1.2 };
  const config = { status: 200, json: { kinds: [{ id: "runner", label: "Runners" }], price: { credits: 12 }, limits: { max_seconds: 180 }, loops: [{ id: "subway_1", kind: "runner", name: "Subway", box }, { id: "mc_1", kind: "craft", name: "Parkour", box }] } };
  const frame = { status: 200, json: { subject: null, size: { w: 1080, h: 1920 }, layout: { mode: "split", seam: 0.6, swap: true, clip: { x: 0.5, y: 0.3, zoom: 1 }, game: { x: 0.5, y: 0.5, zoom: 1 }, captions: true } } };
  const o = fake({ "GET /api/studio/splitscreen/config": config });
  const list = await tool("clone8_split_screen_options").run({ kind: "runner" }, o.call, ctx);
  assert.match(text(list), /12 credits a video/); assert.match(text(list), /subway_1: Subway/); assert.doesNotMatch(text(list), /mc_1/);
  const ans = { "GET /api/studio/splitscreen/config": config, "POST /api/studio/splitscreen/frame": frame };
  const r = await spends("clone8_make_split_screen", { asset_id: A, gameplay: "subway_1" }, ans);
  // SplitScreen.tsx:278 (the auto-sizer's layout, the loop's own framing for the game) then :288 { loop_id, layout, caption_style } and :58 { tool: 'splitscreen', asset_id }
  assert.deepEqual(r.body, { tool: "splitscreen", asset_id: A, options: { loop_id: "subway_1", layout: cleanLayout({ ...frame.json.layout, game: box, captions: true, mode: "split" }), caption_style: "bold_pop" } });
  assert.deepEqual(r.priced.find((c) => c.path === "/api/studio/splitscreen/frame")!.body, { asset_id: A, loop_id: "subway_1" });
  const mine = await spends("clone8_make_split_screen", { asset_id: A, gameplay: "subway_1", clip_on: "top", seam: 0.4, captions: false, caption_style: "pill" }, ans);
  assert.deepEqual(mine.body.options, { loop_id: "subway_1", layout: cleanLayout({ ...frame.json.layout, game: box, captions: false, mode: "split", swap: false, seam: 0.4 }), caption_style: "pill" });
  for (const bad of [{ asset_id: "x", gameplay: "subway_1" }, { asset_id: A, gameplay: "gone" }, { asset_id: A, gameplay: "subway_1", seam: 0.55 }, { asset_id: A, gameplay: "subway_1", caption_style: "luxe" }]) {
    const f = fake(ans); assert.equal((await tool("clone8_make_split_screen").run(bad, f.call, ctx)).isError, true, JSON.stringify(bad)); assert.ok(!paths(f.calls).includes("POST /api/studio/quote"));
  }
});

test("Trial Reel: the chat-posting gate, a preview that posts nothing, then the Post page's body", async () => {
  const IG = "acc_ig", TT = "acc_tt";
  const social = { status: 200, json: { enabled: true, accounts: [{ id: IG, platform: "instagram", username: "me" }, { id: TT, platform: "tiktok", username: "me" }] } };
  const done = { status: 200, json: { job: { id: J, status: "done", outputs: [{ key: "u/out1.mp4", kind: "video" }, { key: "u/out2.mp4", kind: "video" }] } } };
  const posted = { status: 201, json: { posts: [{ id: "p1", status: "scheduled", platforms: ["instagram"] }] } };
  const open = { "GET /api/studio/connectors/me": { status: 200, json: { chat_posting: true } }, "GET /api/studio/social": social, [`GET /api/studio/jobs/${J}`]: done, "POST /api/studio/social/posts": posted };
  const t = tool("clone8_post_trial_reel");
  // closed: refused like clone8_post, nothing else read
  const closed = fake({ "GET /api/studio/connectors/me": { status: 200, json: { chat_posting: false } } });
  const c = await t.run({ job_id: J, account: IG, confirm: true }, closed.call, ctx);
  assert.equal(c.isError, true); assert.equal(c.structuredContent?.error, "chat_posting_closed"); assert.deepEqual(paths(closed.calls), ["GET /api/studio/connectors/me"]);
  // preview: exactly what would go out; nothing posts
  const when = new Date(Date.now() + 86_400_000).toISOString().replace(/\.\d+Z$/, "Z");
  const p = fake(open);
  const pr = await t.run({ job_id: J, part: 2, account: IG, caption: "Hi", first_comment: "Comment GUIDE", at: when }, p.call, ctx);
  assert.equal(pr.structuredContent?.confirm_needed, true);
  assert.match(text(pr), /Video: video 2 of job/); assert.match(text(pr), /To: instagram @me, as a Trial Reel/); assert.match(text(pr), /Caption: "Hi"/); assert.match(text(pr), /First comment: "Comment GUIDE"/); assert.match(text(pr), /UTC/);
  assert.ok(!paths(p.calls).some((x) => x.startsWith("POST")), "the preview calls nothing that posts");
  // confirmed: the composer's Trial Reel body (Composer.tsx:541-553)
  const g = fake(open);
  const gr = await t.run({ job_id: J, part: 2, account: IG, caption: "Hi", first_comment: " Comment GUIDE ", share: "manual", at: when, confirm: true }, g.call, ctx);
  assert.equal(gr.isError, undefined, text(gr)); assert.match(text(gr), /Scheduled for .* as a Trial Reel/);
  const sent = g.calls.find((x) => x.path === "/api/studio/social/posts")!;
  assert.deepEqual(sent.body, { items: [{ job_id: J, output_key: "u/out2.mp4" }], platforms: ["instagram"], accounts: [IG], caption: "Hi", schedule_at: new Date(when).toISOString(), spacing_minutes: 0, options: { instagram: { trial: "manual", first_comment: "Comment GUIDE" } }, via: "claude" });
  const now = fake(open); await t.run({ asset_id: A, account: IG, confirm: true }, now.call, ctx);
  assert.deepEqual(now.calls.find((x) => x.path === "/api/studio/social/posts")!.body, { items: [{ asset_id: A }], platforms: ["instagram"], accounts: [IG], caption: "", schedule_at: null, spacing_minutes: 0, options: { instagram: { trial: "auto" } }, via: "claude" });
  // not Instagram, not linked, no video, a past time: refused, never posted
  for (const bad of [{ job_id: J, account: TT, confirm: true }, { job_id: J, account: "other", confirm: true }, { account: IG, confirm: true }, { job_id: J, account: IG, at: "2020-01-01T00:00:00Z", confirm: true }, { job_id: J, account: IG, share: "later", confirm: true }]) {
    const f = fake(open); const x = await t.run(bad, f.call, ctx);
    assert.equal(x.isError, true, JSON.stringify(bad)); assert.ok(!paths(f.calls).includes("POST /api/studio/social/posts"));
  }
});

test("auto-replies: a read of the page's own list, nothing changed", async () => {
  const list = { status: 200, json: { enabled: true, limit: 10, used: 1, accounts: [{ id: "acc_ig", platform: "instagram", username: "me" }],
    rules: [{ id: "r1", name: "Guide", platform: "instagram", account_id: "acc_ig", keywords: ["GUIDE"], comment_reply: "Sent!", dm: true, active: true, stats: { triggered: 7, sent: 6 } }] } };
  const s = fake({ "GET /api/studio/autoreply": list });
  const r = await tool("clone8_auto_replies").run({}, s.call, ctx);
  assert.deepEqual(paths(s.calls), ["GET /api/studio/autoreply"]);
  assert.match(text(r), /ON · instagram @me · "GUIDE" → a reply \+ a DM · 7 triggered, 6 sent/); assert.match(text(r), /1 of 10 on/);
  assert.match(text(await tool("clone8_auto_replies").run({}, fake({ "GET /api/studio/autoreply": { status: 200, json: { enabled: false } } }).call, ctx)), /not available/);
});
