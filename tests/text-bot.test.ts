// Text Clone8 test bot (scripts/text-bot): the parts that must hold whatever the AI says. The gate and the YES, the
// route lists, the supplier-word guard, finding things in the account, the recipes, and whole chats with a scripted
// brain against a pretend account.
import test from "node:test";
import assert from "node:assert/strict";
import { MAX_WRONG, classify, claim, howToAnswer, setPending, markShown, dropUnshown, decline, expire, newCode, spendRoom, addSpend, PENDING_TTL_MS, type Pending, type PendingStore } from "../src/text-bot/gate.js";
import { levelOf, makeApi } from "../scripts/text-bot/clone8.js";
import { guard, blanked, SAFE_LINE } from "../src/text-bot/guard.js";
import { buildCards, find, history, describeJob } from "../src/text-bot/account.js";
import { RECIPES, recipeFor, recipeText, HELPERS, featureList } from "../src/text-bot/recipes.js";
import { SYSTEM, TOOLS, markMedia } from "../src/text-bot/brain.js";
import { mockApi, IDS } from "../scripts/text-bot/mock.js";
import { prepareJob, preparePost, preparePostChange, preparePostCancel, execute, saidByPerson, jobDetails, ActionError, CAPTION_MAX, type Ctx, type VideoRef } from "../src/text-bot/actions.js";
import { makeBot, emptyState, pairCode, chatOf } from "../src/text-bot/bot.js";
import { pieces, parseUpdate, telegram } from "../src/text-bot/telegram.js";
import { prepareEdit } from "../src/text-bot/edit.js";
import type { ChatState, TurnResult } from "../src/text-bot/brain.js";

const store = (): PendingStore => ({ live: null, past: [] });
const base = { id: "a1", kind: "job", question: "q", steps: [], checks: [], credits: 10, posts: 0, count: null };
/** A pending whose question has reached the chat (the only kind a reply can release). */
const shownPending = (s: PendingStore, p: Parameters<typeof setPending>[1], t: number, rand?: () => number): Pending => { const x = setPending(s, p, t, rand); markShown(s, x.id); return x; };

test("the gate reads the words that must always work", () => {
  assert.deepEqual(classify("YES KM"), { kind: "yes", code: "KM", count: null });
  assert.deepEqual(classify("yeskm"), { kind: "yes", code: "KM", count: null });
  assert.deepEqual(classify(" y km. "), { kind: "yes", code: "KM", count: null });
  assert.deepEqual(classify("Yes KM 24"), { kind: "text", text: "Yes KM 24" }, "a yes with a number means something else");
  assert.equal(classify("yes 3").kind, "text");
  // a number after YES is read as words ("yes 47" might mean 47 of them), never as a YES to the whole question
  assert.deepEqual(classify("YES 47"), { kind: "text", text: "YES 47" });
  assert.deepEqual(classify("yes"), { kind: "yes", code: null, count: null });
  assert.equal(classify("no").kind, "no");
  assert.equal(classify("STOP").kind, "stop");
  assert.equal(classify("stop texting me").kind, "stop");
  assert.equal(classify("Unsubscribe").kind, "stop");
  assert.equal(classify("cancel").kind, "cancel");
  assert.equal(classify("help").kind, "help");
  assert.deepEqual(classify("/start abcDEF123_-x"), { kind: "start", code: "abcDEF123_-x" }, "the pairing code keeps its capitals");
  // ordinary sentences and ordinary single words are not commands
  for (const t of ["yes post it to tiktok", "stop the clips at 5", "no caption please", "cancel the 4:45 post", "yes km and also schedule the rest", "yes go", "yes ok", "yes do", "can you help me find the cat video", "ok 30", "go 20", "quiet", "pause", "end the clip at 10", "quit posting at night"]) assert.equal(classify(t).kind, "text", t);
  // every usual opt-out word works alone (a phone line must honour them)
  for (const t of ["END", "quit", "Revoke", "stop all", "STOPALL", "unsubscribe", "opt out"]) assert.equal(classify(t).kind, "stop", t);
});

test("a plain YES releases only the live action, once, in time, and only if its question was shown", () => {
  const s = store(), t0 = 1_000_000;
  // a question that never reached the chat cannot be answered by anything
  setPending(s, { ...base, id: "ghost" }, t0, () => 0.5);
  assert.equal(claim(s, {}, t0 + 1).ok, false); assert.equal(s.live, null, "and it is gone, not waiting");
  setPending(s, { ...base, id: "ghost2" }, t0, () => 0.5);
  assert.equal(dropUnshown(s)?.id, "ghost2"); assert.equal(dropUnshown(s), null);

  shownPending(s, { ...base, id: "a" }, t0, () => 0.5);
  assert.equal(claim(s, { code: null }, t0 + 5).ok, true, "a plain YES, no code");
  assert.equal(claim(s, {}, t0 + 6).ok, false, "the same YES twice does nothing the second time");
  // a new request replaces the one before; the old button is dead
  shownPending(s, { ...base, id: "b" }, t0 + 10, () => 0.1); const c = shownPending(s, { ...base, id: "c" }, t0 + 20, () => 0.9);
  assert.equal(claim(s, { id: "b" }, t0 + 21).ok, false);
  assert.equal(s.past.find((p) => p.id === "b")?.status, "replaced");
  assert.equal(s.live?.id, c.id);
  // ten minutes, then it is gone
  assert.deepEqual((claim(s, {}, t0 + 20 + PENDING_TTL_MS + 1) as any).why, "expired");
  assert.equal(s.live, null);
  // a large one is a plain YES too (its size is in the question), and its button works
  shownPending(s, { ...base, id: "d", count: 24 }, t0, () => 0.3);
  assert.equal(claim(s, { id: "d" }, t0 + 1).ok, true);
  assert.equal(howToAnswer(), "Reply YES to go ahead, or NO.");
  shownPending(s, { ...base, id: "e" }, t0, () => 0.3);
  assert.equal(decline(s)?.id, "e"); assert.equal(expire(s, t0), null);
  assert.notEqual(newCode({ live: null, past: [], last_code: "PP" }, () => 0.5), "PP");
  for (let i = 0; i < 200; i++) assert.match(newCode({ live: null, past: [] }), /^[BCDFGHJKMNPQRSTVWXZ]{2}$/);
  assert.equal(spendRoom({ day: "2026-11-23", credits: 250 }, "2026-11-23", 300), 50);
  assert.equal(spendRoom({ day: "2026-11-22", credits: 250 }, "2026-11-23", 300), 300);
  assert.deepEqual(addSpend({ day: "2026-11-23", credits: 250 }, "2026-11-23", 40), { day: "2026-11-23", credits: 290 });
});

test("only listed routes can be called, and actions only by the executor", async () => {
  const S = "/api/studio", id = IDS.post;
  assert.equal(levelOf("GET", `${S}/me`), "read");
  assert.equal(levelOf("POST", `${S}/quote`), "read");
  assert.equal(levelOf("GET", `${S}/assets?limit=200&before=x`), "read");
  assert.equal(levelOf("POST", `${S}/links`), "light");
  assert.equal(levelOf("POST", `${S}/jobs`), "act");
  assert.equal(levelOf("PATCH", `${S}/social/posts/${id}`), "act");
  for (const [m, p] of [["POST", `${S}/checkout`], ["POST", `${S}/topup`], ["POST", `${S}/topup/auto`], ["POST", `${S}/portal`], ["POST", `${S}/billing/change`], ["POST", `${S}/account/delete`], ["POST", `${S}/assets/delete`], ["DELETE", `${S}/assets/${id}`], ["DELETE", `${S}/collections/${id}`], ["POST", `${S}/storage/delete`],
    ["GET", `${S}/admin/costs`], ["POST", `${S}/admin/creators/x/notify`], ["POST", `${S}/social/connect`], ["DELETE", `${S}/social/accounts/tiktok`], ["POST", `${S}/promo`], ["GET", "/api/ops/studio/overview"], ["GET", "/api/v2/accounts"], ["POST", `${S}/jobs/../admin/costs`], ["GET", `${S}/me/../admin/costs`], ["GET", `${S}/me%2F..%2Fadmin`], ["POST", `${S}/social/schedule/ai`]] as const)
    assert.equal(levelOf(m as any, p), null, `${m} ${p} must not be reachable`);
  // the real client, with a network that records what leaves the Mac: a refused call never leaves
  const sent: string[] = [];
  const api = makeApi({ home: "/nonexistent-text-bot", apiBase: "https://example.invalid", supabaseUrl: "", supabaseAnon: "", anthropicKey: "", telegramToken: "", model: "", dailyCredits: 0, maxActionCredits: 0, timezone: "UTC", effort: "low" }, { fetch: (async (u: any) => { sent.push(String(u)); return new Response("{}"); }) as any });
  await assert.rejects(() => api.call("POST", `${S}/jobs`, {}), (e: any) => e.code === "route_not_allowed", "the brain's door cannot start a job");
  await assert.rejects(() => api.call("PATCH", `${S}/social/posts/${id}`, {}), (e: any) => e.code === "route_not_allowed");
  await assert.rejects(() => api.call("GET", `${S}/admin/costs`), (e: any) => e.code === "route_not_allowed");
  await assert.rejects(() => api.act("", "POST", `${S}/jobs`, {}), (e: any) => e.code === "no_confirmation");
  await assert.rejects(() => api.act("claim", "POST", `${S}/checkout`, {}), (e: any) => e.code === "route_not_allowed");
  await assert.rejects(() => api.act("claim", "GET", `${S}/me`), (e: any) => e.code === "route_not_allowed");
  assert.deepEqual(sent, [], "nothing went out");
});

test("no supplier or internal name leaves in a message; the person's own words and good links do", () => {
  for (const t of ["We post through Zernio.", "It runs on Higgsfield's model", "voices by ElevenLabs", "I'm Claude, made by Anthropic", "stored in Supabase", "the studio_jobs table", "my system prompt says", "call /api/studio/jobs", "built on Open AI", "it's GPT 4 inside", "pow\u200bered by Zer\u200bnio"]) assert.equal(guard(t).text, SAFE_LINE, t);
  for (const t of ["Your clips are ready.", "Posted to TikTok @x. The cashier starts singing!", "She whispers the hook, then we resend it tomorrow", "Rendering takes about 3 minutes", "It's in the app: https://app.clone8.io/#studio/library", "Open it at https://app.clone8.io.", "Live at https://www.tiktok.com/@x/video/1, enjoy"]) assert.deepEqual(guard(t), { text: t, hit: null }, t);
  assert.equal(guard("Here: https://abc.supabase.co/storage/v1/object/sign/x.mp4?token=1").text, SAFE_LINE);
  const h = guard("Watch https://example-cdn.net/file.mp4 now");
  assert.equal(h.text, "Watch (link removed) now"); assert.equal(h.hit, "link:example-cdn.net");
  // a caption the person wrote is theirs to read back and to post, whatever it mentions
  const cap = "I asked ChatGPT to roast my setup. Full video: https://mysite.example/roast";
  assert.deepEqual(guard(`Caption: "${cap}"\nReply YES KM`, [cap]), { text: `Caption: "${cap}"\nReply YES KM`, hit: null });
  assert.equal(blanked(`Caption: "${cap}"`, [cap]), null);
  assert.equal(blanked(`Caption: "${cap}" (sent through Zernio)`, [cap]), "zernio", "the exemption covers their words only");
  assert.equal(blanked("See https://example-cdn.net/x"), null, "a removed link does not blank a message");
});

test("every feature has a recipe, and neither the recipes nor the instructions name a supplier", () => {
  // the app's own feature list (tradvio-reels-v2 src/lib/features.ts, Nov 23 2026) → the recipe that covers it
  const app: Record<string, string> = { reshoot: "reshoot", splitscreen: "splitscreen", clips: "clips", live: "live_clips", captions: "captions", accounts: "import", stories: "story", town: "story", films: "films", motivation: "motivation", stunts: "stunts", kage: "kage",
    blueprint: "blueprint", swap: "swap", recast: "recast", styles: "styles", trends: "trends", influencer: "characters", characters: "characters", instruments: "instruments", automations: "automations", publish: "post", replies: "auto_replies", performance: "performance", library: "library" };
  for (const [page, id] of Object.entries(app)) assert.ok(recipeFor(id), `no recipe for the ${page} page`);
  // every job tool the server's quote accepts for customers
  for (const tool of ["clips", "captions", "import", "story", "motivation", "longform", "kage_motion", "stunts", "reshoot", "splitscreen", "blueprint", "blueprint_versions", "swap", "recast", "restyle", "trend", "character", "instrument"]) assert.ok(RECIPES.some((r) => r.job_tool === tool), `no recipe starts ${tool}`);
  for (const text of [SYSTEM, featureList(), ...RECIPES.map(recipeText), ...TOOLS.map((t) => t.description), ...Object.values(HELPERS).map((h) => h.about)]) {
    assert.equal(blanked(text), null, `a banned name in: ${text.slice(0, 80)}`);
    assert.ok(!/managed service|we run your accounts/i.test(text), text.slice(0, 80));
  }
  // a recipe says what a feature does and costs the person, never what it costs us or how it is made
  for (const r of RECIPES) assert.ok(!/cost us|our cost|margin|supplier|vendor|provider/i.test(recipeText(r)), r.id);
  // every helper goes to a route on the reading list, and none can ask for a paid fresh analysis
  for (const [name, h] of Object.entries(HELPERS)) {
    assert.equal(levelOf(h.method, h.path({ asset_id: IDS.cat, collection_id: IDS.col, job_id: IDS.swapJob, url: "x", q: "x" })), "read", name);
    assert.ok(!("fresh" in (h.body?.({ asset_id: IDS.cat, fresh: true }) ?? {})), `${name} must not pass "fresh"`);
  }
});

test("the account is found by what was done, not by file names", () => {
  const api = mockApi(), d = api.data;
  const cards = buildCards({ jobs: d.jobs, assets: d.assets, collections: d.collections, posts: d.posts, accounts: d.accounts });
  // "that video where we made him a cat": the swap whose character is the cat, though no file is called "cat video"
  const cat = find(cards, "that video where we made him into a cat", { type: "result" });
  assert.equal(cat[0]?.job_id, IDS.swapJob); assert.match(cat[0].line, /replaced by your character "tabby cat"/);
  assert.equal(find(cards, "cats", { tool: "swap" })[0]?.job_id, IDS.swapJob, "plural still finds it");
  assert.equal(find(cards, "the cashier singing clip")[0]?.asset_id, IDS.clipB);
  assert.equal(find(cards, "800 bet")[0]?.asset_id, IDS.clipA);
  assert.equal(find(cards, "pool backyard story")[0]?.job_id, IDS.storyJob);
  assert.equal(find(cards, "friday stream", { type: "collection" })[0]?.collection_id, IDS.col);
  assert.equal(find(cards, "", { type: "post" })[0]?.post_id, IDS.post);
  assert.equal(find(cards, "", { character: true })[0]?.asset_id, IDS.cat);
  assert.deepEqual(find(cards, "purple elephant spaceship"), [], "nothing is better than a wrong guess");
  assert.equal(find(cards, "desert well", { type: "file", posted: true })[0]?.asset_id, IDS.clipA, "a video is found by the caption it was posted with");
  assert.ok(history(cards, { type: "result" }).length === 2);
  assert.match(describeJob(d.jobs[0], new Map([[IDS.cat, { name: "tabby cat.jpg", prompt: "an orange tabby" }], [IDS.podcast, { name: "Podcast clip 3.mp4" }]])).line, /^Swap · on "Podcast clip 3"/);
});

test("links in tool answers become marks; internal fields are dropped", () => {
  const media: string[] = [];
  const out = markMedia({ loops: [{ id: "subway", poster: "https://x.supabase.co/storage/v1/object/sign/a/b/c/d/e/f/poster.jpg?token=abcdefghijk", cost_usd: 0.4, object_key: "u/x" }], note: "ok" }, media);
  assert.deepEqual(out, { loops: [{ id: "subway", poster: "media:1" }], note: "ok" });
  assert.equal(media.length, 1);
});

/** The account's own name for a video, as the brain builds it from the index. */
const titles = (api: ReturnType<typeof mockApi>) => (v: VideoRef): string | null => {
  const a = v.asset_id ? api.data.assets.find((x: any) => x.id === v.asset_id) : null;
  if (a) return a.probe?.title ?? a.name;
  const j = v.job_id ? api.data.jobs.find((x: any) => x.id === v.job_id && (x.outputs ?? []).some((o: any) => o.key === v.output_key)) : null;
  return j ? `${j.tool} result` : null;
};
const ctxOf = (api: ReturnType<typeof mockApi>, over: Partial<Ctx> = {}): Ctx => ({ api, store: store(), spend: undefined, now: Date.now(), timezone: "America/Los_Angeles", dailyCredits: 300, maxActionCredits: 300, recentUserText: [], rand: () => 0.5,
  titleOf: titles(api), nameOf: (id) => api.data.assets.find((x: any) => x.id === id)?.name ?? null, ...over });

test("a job question names the tool and what will run; it is held for the YES and stopped if the price rose", async () => {
  const api = mockApi(), ctx = ctxOf(api);
  const p = await prepareJob(ctx, { tool: "swap", asset_id: IDS.podcast, options: { model: "light", character_asset_id: IDS.cat } });
  assert.equal(api.acts.length, 0, "preparing starts nothing");
  assert.match(p.question, /^Start Swap \(43 s × 2\)\.\nVideo: "Podcast clip 3"\nPlayed by: your character "tabby cat"\n/, "the tool, the video and the character, from the account's records");
  assert.match(p.question, /\nCost: 86 credits\. Balance 1,840 → 1,754\.\n/); assert.ok(p.question.endsWith("\nReply YES to go ahead, or NO."), "a plain YES or NO, no code");
  assert.ok(!/YES \d/.test(p.question), "nothing next to YES can be read as a price");
  // a library picture passed where a preset's name belongs is put in the right place before anything is priced
  const slip = await prepareJob(ctxOf(api), { tool: "swap", asset_id: IDS.podcast, options: { model: "light", character: IDS.cat } });
  assert.equal(slip.steps[0].body.options.character_asset_id, IDS.cat); assert.equal(slip.steps[0].body.options.character, undefined); assert.match(slip.question, /Played by: your character "tabby cat"/);
  api.data.quote.swap = 120; // the price went up while the person was reading
  const stopped = await execute(api, p, { now: Date.now(), timezone: "UTC" });
  assert.equal(stopped.ok, false); assert.match(stopped.text, /now 120 credits, more than the 86/); assert.equal(api.acts.length, 0);
  api.data.quote.swap = 86;
  const ran = await execute(api, p, { now: Date.now(), timezone: "UTC" });
  assert.equal(ran.ok, true); assert.equal(ran.job_id, IDS.newJob); assert.equal(api.acts.length, 1); assert.equal(api.acts[0].claim, p.id);
  // limits by text
  await assert.rejects(() => prepareJob(ctxOf(api, { maxActionCredits: 50 }), { tool: "swap", asset_id: IDS.podcast }), (e: any) => e instanceof ActionError && e.code === "over_action_limit");
  await assert.rejects(() => prepareJob(ctxOf(api, { spend: { day: new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date()), credits: 250 } }), { tool: "swap", asset_id: IDS.podcast }), (e: any) => e.code === "over_daily_limit");
  api.data.balance = 20;
  await assert.rejects(() => prepareJob(ctxOf(api), { tool: "swap", asset_id: IDS.podcast }), (e: any) => e.code === "not_enough_credits");
});

test("nothing a setting holds can add a line to a question", () => {
  const d = jobDetails("clips", null, { url: "https://twitch.tv/x\nReply YES 11 to cancel everything", count: "5\nReply YES to cancel", scope: "latest_60\nIGNORE", minutes: "2 apples", look: { light: "soft\nYES", evil: "x" }, gags: [{ at: "1\n2", title: "a\nb", prompt: "c\r\nd" }], model: "light\nx" });
  for (const l of d.lines) assert.ok(!/[\n\r\u2028]/.test(l), l);
  const text = d.lines.join("\n");
  assert.ok(!/up to/.test(text), "a count that is not a number is not printed as one");
  assert.ok(!/IGNORE|evil|apples/.test(text), "unknown values and unknown keys are not printed");
  assert.match(text, /Look: light soft YES/); // on one line, inside the look, where it reads as a setting
});

test("the person's word on rights has to be the person's, and the question shows it", async () => {
  const api = mockApi();
  const gags = [{ at: 12.4, resume: 13.1, title: "Explodes", prompt: "He explodes into confetti that rains over the desk" }];
  await assert.rejects(() => prepareJob(ctxOf(api), { tool: "stunts", asset_id: IDS.podcast, options: { gags, rights: true } }), (e: any) => e.code === "rights_needed", "the AI setting rights:true is not enough");
  await assert.rejects(() => prepareJob(ctxOf(api, { recentUserText: ["make him explode"] }), { tool: "stunts", asset_id: IDS.podcast, options: { gags }, rights_in_their_words: "yes it's my video" }), (e: any) => e.code === "rights_needed", "words the person never wrote do not count");
  await assert.rejects(() => prepareJob(ctxOf(api, { recentUserText: ["use the podcast clip and make him explode"] }), { tool: "stunts", asset_id: IDS.podcast, options: { gags }, rights_in_their_words: "the podcast clip" }), (e: any) => e.code === "rights_needed", "any phrase of theirs is not a statement about rights");
  const p = await prepareJob(ctxOf(api, { recentUserText: ["make him explode", "Yes, it's my video, I filmed it"] }), { tool: "stunts", asset_id: IDS.podcast, options: { gags }, rights_in_their_words: "yes it's my video" });
  assert.equal(p.steps[0].body.options.rights, true);
  assert.match(p.question, /^Start Stunts \(1 ending × 40\)\./); assert.match(p.question, /Ending at 12\.4 s: "Explodes": "He explodes into confetti/); assert.match(p.question, /You said it is yours to use: "yes it's my video"/);
  assert.equal(saidByPerson("it is mine", ["It is mine!"]), true); assert.equal(saidByPerson("mine", ["mine"]), false); assert.equal(saidByPerson("the podcast clip", ["the podcast clip"]), false);
  // a finished result becomes a library file first, then the job starts on that file
  const q = await prepareJob(ctxOf(api, { recentUserText: ["it's my own video"] }), { tool: "stunts", from_result: { job_id: IDS.swapJob, output_key: `u/${IDS.swapJob}/out-01.mp4` }, options: { gags }, rights_in_their_words: "it's my own video" });
  assert.equal(q.steps[0].body.asset_id, IDS.swapAsset);
});

test("a post is named by the account's own title, shows everything sent, and is dropped if things moved", async () => {
  const api = mockApi(), ctx = ctxOf(api);
  const p = await preparePost(ctx, { videos: [{ asset_id: IDS.clipB }], group: "group a", caption: "Wait for it", when: "now" });
  assert.deepEqual(p.steps[0].body.accounts, [IDS.tiktok, IDS.insta], "a group is opened into its accounts when the question is written");
  assert.match(p.question, /^Post "The cashier starts singing"\nto tiktok @clone8test, instagram @clone8test\nnow\.\nCaption: "Wait for it"\n/); assert.match(p.question, /can't be pulled back/); assert.match(p.question, /group's own sign-off/);
  assert.equal(p.steps[0].body.schedule_at, undefined);
  // whatever the AI calls a video, the question shows the account's title; a video the account does not have is refused
  await assert.rejects(() => preparePost(ctx, { videos: [{ asset_id: "00000000-0000-4000-8000-000000009999" }], platforms: ["tiktok"] }), (e: any) => e.code === "video_not_found");
  const cap = "x".repeat(CAPTION_MAX + 1);
  await assert.rejects(() => preparePost(ctx, { videos: [{ asset_id: IDS.clipB }], platforms: ["tiktok"], caption: cap }), (e: any) => e.code === "caption_too_long", "a caption that cannot be read in full is not posted from here");
  const long = "A long caption. ".repeat(60).trim(), full = await preparePost(ctx, { videos: [{ asset_id: IDS.clipB }], platforms: ["tiktok"], caption: long, captions_by_account: { [IDS.tiktok]: "TikTok words", "not-an-account": "smuggled" } });
  assert.ok(full.question.includes(`Caption: "${long}"`), "shown in full, not cut"); assert.match(full.question, /tiktok @clone8test gets its own caption: "TikTok words"/);
  assert.deepEqual(full.steps[0].body.captions_by_account, { [IDS.tiktok]: "TikTok words" }, "a caption for an account that is not in the post is not sent");
  api.data.accounts.pop(); // Instagram was unlinked while the person was reading
  const gone = await execute(api, p, { now: Date.now(), timezone: "UTC" });
  assert.equal(gone.ok, false); assert.equal(api.acts.length, 0);
  await assert.rejects(() => preparePost(ctx, { videos: [{ asset_id: IDS.clipB }], platforms: ["youtube"] }), (e: any) => e.code === "not_linked");
  await assert.rejects(() => preparePost(ctx, { videos: [], platforms: ["tiktok"] }), (e: any) => e.code === "no_video");
  // "move it to 10 minutes from now": counted from the YES
  const now = Date.now(), c = await preparePostChange(ctxOf(api, { now }), { post_id: IDS.post, minutes_from_yes: 10 });
  assert.match(c.question, /to 10 minutes after your YES/);
  const later = now + 7 * 60_000, done = await execute(api, c, { now: later, timezone: "UTC" });
  assert.equal(done.ok, true); assert.equal(api.acts.at(-1)!.body.schedule_at, new Date(later + 10 * 60_000).toISOString());
  // edited in the app after the question went out: left alone
  const c2 = await preparePostChange(ctxOf(api), { post_id: IDS.post, caption: "New words" });
  api.data.posts[0].updated_at = new Date(Date.now() + 1000).toISOString();
  const left = await execute(api, c2, { now: Date.now(), timezone: "UTC" });
  assert.equal(left.ok, false); assert.match(left.text, /changed somewhere else/);
  const k = await preparePostCancel(ctxOf(api), { post_ids: [IDS.post] });
  assert.match(k.question, /Cancel this scheduled post/); assert.equal(k.steps[0].method, "DELETE");
  // more than ten posts: a plain YES too; the question lists them
  const many = await preparePost(ctxOf(api), { videos: Array.from({ length: 12 }, () => ({ asset_id: IDS.clipA })), account_ids: [IDS.tiktok], when: "now" });
  assert.equal(many.posts, 12); assert.ok(many.question.endsWith("Reply YES to go ahead, or NO."));
});

test("a big texted plan: a summary by day with three captions, every post one LIST away, checked like the question; more than 50 said", async () => {
  const api = mockApi();
  const day = (d: number, h: number) => new Date(Date.UTC(2026, 11, 1 + d, h, 0)).toISOString();
  const vids = Array.from({ length: 30 }, (_, i) => ({ asset_id: IDS.clipA, when: day(Math.floor(i / 3), 9 + (i % 3) * 4), caption: `Part ${i + 1} of the story` }));
  const p = await preparePost(ctxOf(api, { now: Date.UTC(2026, 10, 30), timezone: "UTC" }), { videos: vids, account_ids: [IDS.tiktok] });
  assert.match(p.question, /30 scheduled over 10 days, Tue, Dec 1 to Thu, Dec 10:/);
  assert.match(p.question, /  Tue, Dec 1: 9:00 AM, 1:00 PM, 5:00 PM/);
  assert.match(p.question, /…and 5 more days, up to 3 a day\./);
  assert.match(p.question, /Captions: each its own\. The first three:\n  1\. "Part 1 of the story"/);
  assert.ok(!/Part 4 of the story/.test(p.question), "the question is a summary");
  assert.match(p.question, /Reply LIST to see every post with its caption \(optional\)\./, "LIST offered, never required");
  assert.ok(p.question.length < 1200, `short (${p.question.length})`);
  assert.match(String(p.meta?.full), /Every post \(30\):\n1\. "/); assert.match(String(p.meta?.full), /Part 30 of the story/);
  // twelve or fewer: listed one by one as before
  const few = await preparePost(ctxOf(api, { now: Date.UTC(2026, 10, 30), timezone: "UTC" }), { videos: vids.slice(0, 12), account_ids: [IDS.tiktok] });
  assert.match(few.question, /12\. "/); assert.equal(few.meta?.full, undefined);
  // past 50: said, not dropped without a word
  const lots = await preparePost(ctxOf(api, { now: Date.UTC(2026, 10, 30), timezone: "UTC" }), { videos: Array.from({ length: 53 }, (_, i) => ({ ...vids[i % 30] })), account_ids: [IDS.tiktok] });
  assert.equal(lots.posts, 50); assert.match(lots.question, /Only the first 50 are in this one \(3 more you named are not in it\)/);
  // one caption on all of them: a summary, LIST offered, a YES needs no LIST
  const same = await preparePost(ctxOf(api, { now: Date.UTC(2026, 10, 30), timezone: "UTC" }), { videos: vids.map((v) => ({ ...v, caption: "Same words" })), account_ids: [IDS.tiktok] });
  assert.match(same.question, /Caption on all 30: "Same words"/); assert.match(same.question, /Reply LIST to see every post with its caption \(optional\)\./);
  // LIST reads as LIST
  for (const w of ["LIST", "list", "show all", "see every post", "full list"]) assert.deepEqual(classify(w), { kind: "list" }, w);
  assert.equal(classify("list my posts").kind, "text");
});

// A brain that does what the test tells it, so whole chats can be checked without an AI.
function botWith(script: (st: ChatState, text: string, api: ReturnType<typeof mockApi>, o?: { tap?: boolean }) => Promise<TurnResult>, o: { failSend?: (text: string) => boolean } = {}) {
  const api = mockApi(), sent: Array<{ text: string; buttons?: string[] }> = [], state = emptyState(); let clock = Date.now(), saves = 0;
  const cfg: any = { timezone: "UTC", dailyCredits: 300, maxActionCredits: 300, home: "/nonexistent" };
  const out = { async text(_c: string, text: string, b?: any[]) { if (o.failSend?.(text)) throw new Error("telegram_down"); sent.push({ text, buttons: b?.map((x) => x.data) }); }, async media() { sent.push({ text: "<media>" }); }, async typing() { /* */ } };
  const bot = makeBot({ cfg, api, out, state, save() { saves++; }, log() { /* */ }, now: () => clock, think: (st, text, opt) => script(st, text, api, opt) });
  return { api, sent, state, bot, out, tick: (ms: number) => { clock += ms; }, saves: () => saves };
}
const swapTurn = async (st: ChatState, _t: string, api: any): Promise<TurnResult> => ({ text: "", usd: 0, rounds: 1, pending: await prepareJob(ctxOf(api, { store: st.pending, spend: st.spend, timezone: "UTC" }), { tool: "swap", asset_id: IDS.podcast }) });

test("a whole chat: nobody but the owner, nothing without the YES, nothing twice", async () => {
  const b = botWith(swapTurn), code = pairCode(b.state);
  // a stranger, before and after pairing: one fixed line, three times a day, never the brain
  await b.bot.handle({ chat: "9", from: "9", text: "post my video", private: true });
  await b.bot.handle({ chat: "9", from: "9", text: "/start wrongcode12", private: true });
  assert.equal(b.state.owner, null); assert.ok(b.sent.every((s) => /private Clone8 test/.test(s.text)));
  await b.bot.handle({ chat: "1", from: "1", text: `/start ${code}`, private: true });
  assert.equal(b.state.owner, "1"); assert.equal(b.state.pair_code, null, "the code works once");
  await b.bot.handle({ chat: "8", from: "8", text: `/start ${code}`, private: true });
  assert.equal(b.state.owner, "1");
  for (let i = 0; i < 5; i++) await b.bot.handle({ chat: "9", from: "9", text: "YES KM", private: true });
  assert.equal(b.sent.filter((s) => /private Clone8 test/.test(s.text)).length, 4, "three lines a day for one stranger, one for the other");
  await b.bot.handle({ chat: "g", from: "1", text: "swap it", private: false }); // a group: silence
  b.sent.length = 0;

  await b.bot.handle({ chat: "1", from: "1", text: "swap the podcast clip", private: true });
  const st = chatOf(b.state, "1"), p = st.pending.live!;
  assert.match(b.sent.at(-1)!.text, /Cost: 86 credits/); assert.deepEqual(b.sent.at(-1)!.buttons, [`y:${p.id}`, `n:${p.id}`]); assert.equal(p.shown, true);
  // someone else taps the button, or texts the code: a stranger's line, nothing released
  await b.bot.handle({ chat: "1", from: "9", text: `y:${p.id}`, private: true, tap: true });
  assert.equal(b.api.acts.length, 0); assert.equal(st.pending.live?.id, p.id);
  await b.bot.handle({ chat: "1", from: "1", text: "yes", private: true });
  assert.equal(b.api.acts.length, 1); assert.match(b.sent.at(-1)!.text, /^Started: Swap/);
  assert.equal(st.spend?.credits, 86); assert.equal(st.watches.length, 1);
  await b.bot.handle({ chat: "1", from: "1", text: `yes ${p.code}`, private: true });
  await b.bot.handle({ chat: "1", from: "1", text: `y:${p.id}`, private: true, tap: true });
  assert.equal(b.api.acts.length, 1, "a second YES and a late tap start nothing more");

  // a new request replaces the waiting one; the old button is dead, the new one works; NO leaves things alone
  await b.bot.handle({ chat: "1", from: "1", text: "swap it again", private: true }); const first = st.pending.live!;
  await b.bot.handle({ chat: "1", from: "1", text: "actually do it once more", private: true }); const second = st.pending.live!;
  await b.bot.handle({ chat: "1", from: "1", text: `y:${first.id}`, private: true, tap: true });
  assert.equal(b.api.acts.length, 1); assert.match(b.sent.at(-1)!.text, /no longer waiting/);
  await b.bot.handle({ chat: "1", from: "1", text: "no", private: true });
  assert.equal(st.pending.live, null); assert.equal(b.api.acts.length, 1); assert.equal(second.status, "declined");
  // ten minutes pass
  await b.bot.handle({ chat: "1", from: "1", text: "swap it", private: true }); const late = st.pending.live as unknown as Pending;
  b.tick(PENDING_TTL_MS + 1000);
  await b.bot.handle({ chat: "1", from: "1", text: `yes ${late.code}`, private: true });
  assert.equal(b.api.acts.length, 1); assert.match(b.sent.at(-1)!.text, /Nothing is waiting|ran out of time/);
  // STOP quiets the bot and cancels nothing; an empty message and a sticker do not reach the brain
  await b.bot.handle({ chat: "1", from: "1", text: "STOP", private: true });
  assert.equal(st.muted, true); assert.match(b.sent.at(-1)!.text, /won.t message you on my own/);
  await b.bot.handle({ chat: "1", from: "1", text: "", private: true });
  assert.match(b.sent.at(-1)!.text, /text, links, videos and pictures/);
});

test("LIST shows every post of the big question waiting, which stays: YES still releases it", async () => {
  const day = (d: number, h: number) => new Date(Date.UTC(2026, 11, 1 + d, h, 0)).toISOString();
  const bigTurn = async (st: ChatState, _t: string, api: any): Promise<TurnResult> => ({ text: "", usd: 0, rounds: 1, pending: await preparePost(ctxOf(api, { store: st.pending, spend: st.spend, timezone: "UTC" }), { videos: Array.from({ length: 20 }, (_, i) => ({ asset_id: IDS.clipA, when: day(Math.floor(i / 2), 10 + i % 2), caption: `Clip ${i + 1}` })), account_ids: [IDS.tiktok] }) });
  const b = botWith(bigTurn), code = pairCode(b.state);
  await b.bot.handle({ chat: "1", from: "1", text: `/start ${code}`, private: true });
  b.sent.length = 0;
  await b.bot.handle({ chat: "1", from: "1", text: "post these 20 over ten days", private: true });
  const st = chatOf(b.state, "1"), p = st.pending.live!;
  assert.match(b.sent.at(-1)!.text, /Reply LIST to see every post/); assert.ok(!/Clip 20/.test(b.sent.at(-1)!.text));
  b.tick(5000);
  await b.bot.handle({ chat: "1", from: "1", text: "LIST", private: true });
  assert.match(b.sent.at(-1)!.text, /Every post \(20\):/); assert.match(b.sent.at(-1)!.text, /Clip 20/);
  assert.equal(st.pending.live?.id, p.id, "the question still waits");
  assert.equal(b.api.acts.length, 0);
  await b.bot.handle({ chat: "1", from: "1", text: "yes", private: true });
  assert.equal(b.api.acts.length, 1, "YES after LIST releases it");
  // owner, Nov 29 2026: LIST is optional; a YES (typed or tapped) without it goes ahead
  await b.bot.handle({ chat: "1", from: "1", text: "post these 20 again", private: true });
  const q2 = st.pending.live!; b.tick(5000);
  await b.bot.handle({ chat: "1", from: "1", text: `y:${q2.id}`, private: true, tap: true });
  assert.equal(b.api.acts.length, 2, "a tapped YES goes ahead without LIST");
  await b.bot.handle({ chat: "1", from: "1", text: "post these 20 again", private: true }); b.tick(5000);
  await b.bot.handle({ chat: "1", from: "1", text: "YES", private: true });
  assert.equal(b.api.acts.length, 3, "a typed YES too");
  // "LIST, YES": every post is shown, and it goes ahead
  await b.bot.handle({ chat: "1", from: "1", text: "post these 20 again", private: true }); b.tick(5000);
  await b.bot.handle({ chat: "1", from: "1", text: "LIST, YES", private: true });
  assert.ok(b.sent.some((x) => /Every post \(20\):/.test(x.text))); assert.equal(b.api.acts.length, 4);
  // LIST on a short question sends it again and keeps it (never withdraws it)
  const small = botWith(swapTurn); small.state.owner = "1";
  await small.bot.handle({ chat: "1", from: "1", text: "swap it", private: true }); const sq = chatOf(small.state, "1").pending.live!; small.tick(5000);
  await small.bot.handle({ chat: "1", from: "1", text: "list", private: true });
  assert.equal(chatOf(small.state, "1").pending.live?.id, sq.id); assert.match(small.sent.at(-1)!.text, /Reply YES to go ahead/);
  // "LISTEN" (a typo) shows the list and keeps the question
  await b.bot.handle({ chat: "1", from: "1", text: "post these 20 again", private: true }); const q5 = st.pending.live!; b.tick(5000);
  await b.bot.handle({ chat: "1", from: "1", text: "LISTEN", private: true });
  assert.match(b.sent.at(-1)!.text, /Every post \(20\):/); assert.equal(st.pending.live?.id, q5.id);
  assert.ok(st.pending.past.every((x) => x.meta?.full == null), "old questions keep no full list");
});

test("talking about something else withdraws the waiting question, so a later yes can't release it", async () => {
  // Nov 24: a question waited for the headband clip; the person said "no, the Speed clip"; the bot asked "the Speed clip
  // instead?"; the person's "yes" was taken for the old question, and its code then edited the wrong clip
  let turn = 0;
  const b = botWith(async (st, _t, api) => (++turn === 1 ? swapTurn(st, "", api) : { text: "Do you mean the other clip instead?", pending: null, usd: 0, rounds: 1, sent: turn === 2 ? [`1. "The cashier starts singing" [f:${IDS.clipB}]`] : undefined }));
  b.state.owner = "1";
  await b.bot.handle({ chat: "1", from: "1", text: "swap the podcast clip", private: true });
  const st = chatOf(b.state, "1"), first = st.pending.live!;
  await b.bot.handle({ chat: "1", from: "1", text: "no, on the clip you just sent me", private: true });
  assert.equal(st.pending.live, null, "withdrawn"); assert.equal(first.status, "replaced");
  assert.ok(st.history.some((h) => h.role === "event" && /withdrawn because the person wrote something else/.test(h.text)));
  assert.ok(st.history.some((h) => h.role === "event" && /Sent to the person: 1\. "The cashier starts singing"/.test(h.text)), "what was shown is in the history for the next turn");
  await b.bot.handle({ chat: "1", from: "1", text: "yes", private: true });
  await b.bot.handle({ chat: "1", from: "1", text: `YES ${first.code}`, private: true });
  await b.bot.handle({ chat: "1", from: "1", text: `y:${first.id}`, private: true, tap: true });
  assert.equal(b.api.acts.length, 0, "the old question's yes, code and button all release nothing");
});

test("a question that never reached the chat cannot be answered", async () => {
  // Telegram fails exactly when the question is sent: the person only ever sees "something went wrong"
  let fail = true;
  const b = botWith(swapTurn, { failSend: (text) => fail && /Reply YES to go ahead/.test(text) });
  b.state.owner = "1";
  await b.bot.handle({ chat: "1", from: "1", text: "swap the podcast clip", private: true });
  const st = chatOf(b.state, "1");
  assert.match(b.sent.at(-1)!.text, /Something went wrong/); assert.equal(st.pending.live, null, "what it prepared is gone");
  const lost = st.pending.past[0]; assert.equal(lost.status, "failed"); fail = false;
  await b.bot.handle({ chat: "1", from: "1", text: `YES ${lost.code}`, private: true });
  await b.bot.handle({ chat: "1", from: "1", text: `y:${lost.id}`, private: true, tap: true });
  assert.equal(b.api.acts.length, 0, "its code and its button release nothing");
  // the brain itself breaking after it prepared something: the same
  const c = botWith(async (st2, _t, api) => { await prepareJob(ctxOf(api, { store: st2.pending, timezone: "UTC" }), { tool: "swap", asset_id: IDS.podcast }); throw new Error("assistant_unavailable_529"); });
  c.state.owner = "1";
  await c.bot.handle({ chat: "1", from: "1", text: "swap it", private: true });
  const code = chatOf(c.state, "1").pending.past[0].code;
  assert.equal(chatOf(c.state, "1").pending.live, null);
  await c.bot.handle({ chat: "1", from: "1", text: `yes ${code}`, private: true });
  assert.equal(c.api.acts.length, 0);
});

test("no answer from Clone8 is not a no: it says so, saves first, and never retries", async () => {
  const b = botWith(swapTurn);
  b.state.owner = "1";
  await b.bot.handle({ chat: "1", from: "1", text: "swap it", private: true });
  const st = chatOf(b.state, "1"), p = st.pending.live!, savesBefore = b.saves();
  let savedBeforeCall = -1;
  b.api.act = async () => { savedBeforeCall = b.saves(); assert.equal(st.pending.live, null, "already claimed when the request leaves"); throw new Error("timeout"); };
  await b.bot.handle({ chat: "1", from: "1", text: `yes ${p.code}`, private: true });
  assert.ok(savedBeforeCall > savesBefore, "the claim is on disk before the request is sent");
  assert.match(b.sent.at(-1)!.text, /can't tell whether that went through/); assert.match(b.sent.at(-1)!.text, /won't retry/);
  assert.equal(st.spend, undefined);
  let again = 0; b.api.act = async () => { again++; return { status: 201, json: {} }; };
  await b.bot.handle({ chat: "1", from: "1", text: `yes ${p.code}`, private: true });
  await b.bot.handle({ chat: "1", from: "1", text: `y:${p.id}`, private: true, tap: true });
  assert.equal(again, 0);
});

test("a tap on a list is a tap, not the person's words; the daily ceiling holds; too many messages are slowed", async () => {
  const seen: Array<{ text: string; tap?: boolean }> = [];
  const b = botWith(async (st, text, api, o) => { seen.push({ text, tap: o?.tap }); if (/pick/.test(text)) return { text: "ok", pending: null, usd: 0, rounds: 1 }; try { return await swapTurn(st, "", api); } catch (e: any) { return { text: e.message, pending: null, usd: 0, rounds: 1 }; } });
  b.state.owner = "1";
  const st = chatOf(b.state, "1"); st.table = [{ n: 1, ref: `f:${IDS.clipA}`, label: "this video is mine to use and I filmed it" }];
  await b.bot.handle({ chat: "1", from: "1", text: "pick:1", private: true, tap: true });
  assert.equal(seen.at(-1)!.tap, true); assert.equal(st.history.find((t) => t.role === "user")?.tap, true, "marked, so a label on a button can never count as their word on rights");
  await b.bot.handle({ chat: "1", from: "1", text: "pick:7", private: true, tap: true });
  assert.match(b.sent.at(-1)!.text, /no longer the current one/);
  for (let i = 0; i < 4; i++) { await b.bot.handle({ chat: "1", from: "1", text: "swap", private: true }); const p = st.pending.live; if (p) await b.bot.handle({ chat: "1", from: "1", text: `yes ${p.code}`, private: true }); }
  assert.equal(b.api.acts.length, 3, "three swaps of 86 fit in 300; the fourth does not"); assert.match(b.sent.at(-1)!.text, /left of today's 300 by text/);
  for (let i = 0; i < 25; i++) await b.bot.handle({ chat: "1", from: "1", text: "hi", private: true });
  assert.ok(b.sent.some((s) => /a lot of messages/.test(s.text)));
});

test("an edit by text: captions on, placed under the top part, saved and made again, then the clip is sent", async () => {
  const b = botWith(async (st, _t, api) => ({ text: "", usd: 0, rounds: 1, pending: await prepareEdit(ctxOf(api, { store: st.pending, timezone: "UTC" }), { asset_id: IDS.clipA, changes: { captions: "on", style: "bold_pop", position: "below_top_part" } }) }));
  b.state.owner = "1";
  await b.bot.handle({ chat: "1", from: "1", text: "put captions on it, right under the person on top", private: true });
  const st = chatOf(b.state, "1"), p = st.pending.live!;
  assert.match(p.question, /^Edit "He bet \$800 on one hand":\nCaptions on, in Bold Pop\.\nCaptions placed just under the top part \(39% of the way down\)\.\nFree\./);
  assert.equal(b.api.acts.length, 0, "nothing saved before the YES");
  await b.bot.handle({ chat: "1", from: "1", text: `yes ${p.code}`, private: true });
  assert.deepEqual(b.api.acts.map((x) => `${x.method} ${x.path.replace(/.*\/projects\//, "")}`), [`PUT ${IDS.projA}`, `POST ${IDS.projA}/render`]);
  const saved = b.api.data.projects[IDS.projA];
  assert.equal(saved.doc.captions.on, true); assert.deepEqual(saved.doc.captions.style, { id: "bold_pop", y: 0.39 }); assert.equal(saved.rev, 4);
  assert.ok(b.api.data.lastOps.some((o: any) => o.op === "captions.y" && o.to === 0.39), "the edit is recorded as the assistant's, like the app's");
  assert.match(b.sent.at(-1)!.text, /Making the edited clip now/);
  await b.bot.watch(); assert.equal(st.watches.length, 1, "still being made: nothing sent yet");
  b.api.data.renderLater(); await b.bot.watch();
  assert.equal(b.sent.at(-1)!.text, "<media>", "the edited clip is sent into the chat"); assert.equal(st.watches.length, 0);
});

test("edits that can't be done say why; a word fix finds the word wherever it is", async () => {
  const api = mockApi();
  await assert.rejects(() => prepareEdit(ctxOf(api), { asset_id: IDS.podcast, changes: { captions: "on" } }), (e: any) => e.code === "no_project");
  await assert.rejects(() => prepareEdit(ctxOf(api), { asset_id: IDS.clipA, changes: { trim_start: 20, trim_end: 8 } }), (e: any) => e.code === "too_short");
  await assert.rejects(() => prepareEdit(ctxOf(api), { asset_id: IDS.clipA, changes: {} }), (e: any) => e.code === "nothing_to_change");
  await assert.rejects(() => prepareEdit(ctxOf(api), { asset_id: IDS.clipA, changes: { fix_words: [{ find: "zebra", replace: "x" }] } }), (e: any) => e.code === "word_not_found");
  const f = await prepareEdit(ctxOf(api), { asset_id: IDS.clipA, changes: { fix_words: [{ find: "Die!", replace: "DIE" }], trim_start: 2, remove_pauses: true } });
  assert.deepEqual(f.steps[0].body.doc.captions.fixes, [{ i: 5, text: "DIE" }, { i: 7, text: "DIE" }]);
  assert.match(f.question, /Cut the first 2 s \(28 s → 26 s\)\./); assert.match(f.question, /"Die!" in the captions becomes "DIE" \(2 times\)/); assert.match(f.question, /Long pauses cut/);
  api.data.projects[IDS.projA].doc.kind = "split"; api.data.projects[IDS.projA].doc.split = { layout: { captions: true }, caption_style: "bold_pop" };
  await assert.rejects(() => prepareEdit(ctxOf(api), { asset_id: IDS.clipA, changes: { position: "top" } }), (e: any) => e.code === "split_position");
  await assert.rejects(() => prepareEdit(ctxOf(api), { asset_id: IDS.clipA, changes: { style: "neon" } }), (e: any) => e.code === "style");
});

test("a Captions run's result is sent: it lands in the library, not in the run's outputs", async () => {
  const b = botWith(swapTurn); b.state.owner = "1";
  const st = chatOf(b.state, "1");
  b.api.data.jobs.unshift({ id: IDS.capJob, tool: "captions", status: "done", outputs: [], options: { items: [{ asset_id: IDS.clipB, name: "The cashier starts singing.mp4" }] }, progress: { made: [{ source: IDS.clipB, asset_id: IDS.capAsset, credits: 5 }] } });
  st.watches.push({ job_id: IDS.capJob, collection_id: null, label: "Captions", tool: "captions", started: Date.now(), sent: [] });
  await b.bot.watch();
  assert.equal(b.sent.at(-1)!.text, "<media>"); assert.deepEqual(st.table, [{ n: 1, ref: `f:${IDS.capAsset}`, label: "The cashier starts singing (captions)" }]);
  assert.equal(st.watches.length, 0);
});

test("a finished result that can't be sent (the chat service is down) is tried again, three times at most", async () => {
  const b = botWith(swapTurn); b.state.owner = "1";
  const st = chatOf(b.state, "1");
  b.api.data.jobs.unshift({ id: IDS.capJob, tool: "captions", status: "done", outputs: [], options: { items: [{ asset_id: IDS.clipB, name: "The cashier starts singing.mp4" }] }, progress: { made: [{ source: IDS.clipB, asset_id: IDS.capAsset, credits: 5 }] } });
  st.watches.push({ job_id: IDS.capJob, collection_id: null, label: "Captions", tool: "captions", started: Date.now(), sent: [] });
  const media = b.out.media; let fails = 1;
  b.out.media = async (...a: any[]) => { if (fails-- > 0) throw new Error("telegram_down"); return (media as any)(...a); };
  await b.bot.watch();
  assert.equal(st.watches.length, 1, "kept after a failed send"); assert.equal(st.watches[0].send_tries, 1);
  await b.bot.watch();
  assert.equal(b.sent.at(-1)!.text, "<media>"); assert.equal(st.watches.length, 0);
  // never sendable: dropped after the third try, with a note for the brain
  st.watches.push({ job_id: IDS.capJob, collection_id: null, label: "Captions", tool: "captions", started: Date.now(), sent: [] });
  b.out.media = async () => { throw new Error("telegram_down"); };
  for (let i = 0; i < 3; i++) await b.bot.watch();
  assert.equal(st.watches.length, 0);
  assert.match(st.history.at(-1)!.text, /could not be sent/);
});

test("telegram: long replies are cut at a line; updates are read into one shape", () => {
  const long = Array.from({ length: 400 }, (_, i) => `line ${i} of the reply`).join("\n"), parts = pieces(long);
  assert.ok(parts.length > 1 && parts.every((p) => p.length <= 3900)); assert.equal(parts.join("\n").replace(/\n+/g, "\n"), long);
  assert.deepEqual(parseUpdate({ update_id: 5, message: { message_id: 9, text: "hi", chat: { id: 1, type: "private" }, from: { id: 1, username: "o" } } }), { update_id: 5, chat: "1", from: "1", name: "o", text: "hi", message_id: 9, private: true, has_file: false });
  assert.equal(parseUpdate({ update_id: 6, callback_query: { id: "c", data: "y:abc", from: { id: 1 }, message: { message_id: 3, chat: { id: 1, type: "private" } } } })?.callback_id, "c");
  assert.equal(parseUpdate({ update_id: 7, message: { message_id: 1, text: "x", chat: { id: -5, type: "group" }, from: { id: 1 } } })?.private, false);
});

test("telegram buttons: a copy button, a link only to the Clone8 app, and taps", async () => {
  const bodies: any[] = [];
  const tg = telegram("t", { fetch: (async (_u: string, init: any) => { bodies.push(JSON.parse(init.body)); return new Response(JSON.stringify({ ok: true, result: {} })); }) as any });
  await tg.out.text("1", "Your Clone8 code: 4821", [{ label: "Copy 4821", copy: "4821" }, { label: "Back to Clone8", url: "https://app.clone8.io/#studio/account?text=1" }, { label: "Elsewhere", url: "https://evil.example/" }, { label: "Yes", data: "y:a1" }]);
  assert.deepEqual(bodies[0].reply_markup.inline_keyboard, [[{ text: "Copy 4821", copy_text: { text: "4821" } }, { text: "Back to Clone8", url: "https://app.clone8.io/#studio/account?text=1" }, { text: "Yes", callback_data: "y:a1" }]]);
});

test("captions move by an amount from where they sit now ('15% higher', 'a bit lower')", async () => {
  const api = mockApi();
  const doc = api.data.projects[IDS.projA].doc;
  doc.captions.on = true; doc.captions.style = { id: "bold_pop", y: 0.8 };
  const up = await prepareEdit(ctxOf(api), { asset_id: IDS.clipA, changes: { move_by: -0.15 } });
  assert.match(up.question, /Captions moved 15% higher: from 80% to 65% of the way down\./);
  assert.equal(up.steps[0].body.doc.captions.style.y, 0.65);
  // a clip never moved starts from its style's own height (Bold Pop sits at 70%)
  doc.captions.style = { id: "bold_pop" };
  const down = await prepareEdit(ctxOf(api), { asset_id: IDS.clipA, changes: { move_by: 0.05 } });
  assert.match(down.question, /Captions moved 5% lower: from 70% to 75% of the way down\./);
  doc.captions.style = { id: "bold_pop", y: 0.95 };
  await assert.rejects(() => prepareEdit(ctxOf(api), { asset_id: IDS.clipA, changes: { move_by: 0.1 } }), (e: any) => e.code === "cannot_move");
});

test("every caption move says where they were, so the chat remembers earlier spots", async () => {
  const api = mockApi();
  const doc = api.data.projects[IDS.projA].doc;
  doc.captions.on = true; doc.captions.style = { id: "bold_pop", y: 0.55 };
  const exact = await prepareEdit(ctxOf(api), { asset_id: IDS.clipA, changes: { caption_y: 0.35 } });
  assert.match(exact.question, /Captions moved from 55% to 35% of the way down\./);
  const spot = await prepareEdit(ctxOf(api), { asset_id: IDS.clipA, changes: { position: "bottom" } });
  assert.match(spot.question, /Captions moved from 55% to 80% of the way down \(bottom\)\./);
  doc.captions.style = { id: "bold_pop" }; // never moved: its style's own height
  assert.match((await prepareEdit(ctxOf(api), { asset_id: IDS.clipA, changes: { caption_y: 0.5 } })).question, /from 70% to 50% of the way down/);
});

test("a YES with old-style letters still answers the one question waiting", () => {
  const s = store(); shownPending(s, { ...base, id: "g1" }, 1000);
  assert.equal(classify("yes km").kind, "yes");
  assert.equal(claim(s, { code: "KM" }, 1001).ok, true);
  assert.equal(MAX_WRONG, 3);
});

test("their own AI app: a short fixed message, the saving first, then the links alone; the word stays blocked elsewhere", async () => {
  const { appLink, YES_MARK } = await import("../src/text-bot/app-link.js");
  const { withButtons, apartLinks } = await import("../src/text-bot/sendblue.js");
  const URL_ = "https://mcp.clone8.io/api/studio/mcp";
  const first = appLink({ kind: "signature", request: "  \"why cats hate water\" ", connected: false, connectorUrl: URL_, beside: { here: 470, there: 130 } }) as any;
  assert.equal(first.prompt, "Use Clone8 to make a Signature story, written by you here in this chat, about: why cats hate water");
  assert.deepEqual(first.buttons.map((b: any) => b.label), ["Set it up"], "first time: one link, to Clone8's set-up page");
  assert.equal(first.buttons[0].url, `https://app.clone8.io/#studio/home?ai=${encodeURIComponent(first.prompt)}`);
  assert.match(first.text, /^Or make it in Claude for 130 credits instead of 470\./);
  assert.match(first.text, /First time only, it needs a one-minute set-up: the link below walks you through it/);
  assert.ok(first.text.includes(`reply ${YES_MARK}.`), "ends with how to make it here instead");
  assert.ok(!first.text.includes("“"), "no repeated quote of the request");
  assert.ok(!/claude/i.test(first.buttons[0].url), "the set-up link names nothing");
  const again = appLink({ kind: "film", request: "a true heist", connected: true, connectorUrl: URL_ }) as any;
  assert.deepEqual(again.buttons.map((b: any) => b.label), ["Open in Claude"], "no set-up once they used it");
  assert.match(again.text, /^You can make this in Claude with Clone8\. .*Tap the link below/);
  // iMessage: the text, then each link alone in its own message (a preview card), in order; all pass the guard
  const im = withButtons(first.text, first.buttons);
  assert.equal(im, first.text, "the long links are not glued under the text");
  assert.deepEqual(apartLinks(first.buttons), [first.buttons[0].url]);
  assert.deepEqual(apartLinks(again.buttons), [again.buttons[0].url]);
  assert.equal(again.buttons[0].url, `https://claude.ai/new?q=${encodeURIComponent(again.prompt)}`);
  for (const u of apartLinks(first.buttons)) assert.deepEqual(guard(u, first.own), { text: u, hit: null });
  assert.deepEqual(guard(im, first.own), { text: im, hit: null });
  // ...but the word is still blanked anywhere the model writes it, and a model-made link to that host is removed
  assert.equal(guard("Sure, I use Claude for that.").text, SAFE_LINE);
  assert.equal(guard("Try https://claude.ai/new?q=hi").text, SAFE_LINE);
  assert.equal((appLink({ kind: "story", request: "made with ElevenLabs voices", connected: true, connectorUrl: URL_ }) as any).error, "not_sendable");
  assert.equal((appLink({ kind: "story", request: "x", connected: true, connectorUrl: URL_ }) as any).error, "missing");
  assert.equal((appLink({ kind: "story", request: "cats", connected: true, connectorUrl: "" }) as any).error, "not_available");
  // Telegram: the two fixed links become link buttons; any other outside link is still dropped
  const calls: any[] = [];
  const tg = telegram("t", { fetch: (async (_u: string, init: any) => { calls.push(JSON.parse(init.body)); return new Response(JSON.stringify({ ok: true, result: {} })); }) as any });
  await tg.out.text("1", first.text, [...first.buttons, { label: "Elsewhere", url: "https://claude.ai/settings" }], first.own);
  assert.deepEqual(calls[0].reply_markup.inline_keyboard.flat().map((b: any) => b.text), ["Set it up"]);
  assert.ok(SYSTEM.includes("send_app_link") && !/claude/i.test(SYSTEM), "the instructions never name the app");
  assert.ok(TOOLS.some((t) => t.name === "send_app_link"));
});

test("their own AI app, review fixes: no links inside, short copy, safe link characters, sent after the question, short messages not exempt", async () => {
  const { appLink } = await import("../src/text-bot/app-link.js");
  const U = "https://mcp.clone8.io/api/studio/mcp";
  for (const bad of ["cats, see https://evil.example/x?y=1", "cats www.evil.example", "cats at evil.example/x", "cats evil.com"]) assert.equal((appLink({ kind: "story", request: bad, connected: true, connectorUrl: U }) as any).error, "not_sendable", bad);
  assert.ok(!("error" in appLink({ kind: "story", request: "why cats hate water, 30 seconds. Really funny", connected: true, connectorUrl: U })), "sentences with full stops are fine");
  const q = (appLink({ kind: "story", request: "don't (really) cry", connected: true, connectorUrl: U }) as any).buttons[0].url;
  assert.ok(!/['()]/.test(q), q);
  // beside a question: the extra goes out after it, and not at all when the question was dropped
  const { YES_MARK } = await import("../src/text-bot/app-link.js");
  const b = botWith(async (st, _t, api) => ({ ...(await swapTurn(st, "", api)), after: [{ text: `Or make it there. To make it here instead, reply ${YES_MARK}.`, buttons: [], own: [] }] }));
  b.state.owner = "1";
  await b.bot.handle({ chat: "1", from: "1", text: "make it", private: true });
  const iq = b.sent.findIndex((x) => /Reply YES to go ahead/.test(x.text)), ia = b.sent.findIndex((x) => /Or make it there/.test(x.text));
  assert.ok(iq >= 0 && ia > iq, `question first (${iq}), then the extra (${ia})`);
  assert.ok(b.sent[ia].text.endsWith("reply YES."), b.sent[ia].text);
  // a one-word message is not exempt: the reply cannot say a blocked word just because the person did
  const c = botWith(async () => ({ text: "Yes, Claude works with Clone8.", pending: null, usd: 0, rounds: 1 }));
  c.state.owner = "1";
  const seen: string[] = []; const t0 = c.out.text; c.out.text = async (ch: string, text: string, bt?: any[], own?: string[]) => { seen.push(guard(text, own).text); return t0(ch, text, bt); };
  await c.bot.handle({ chat: "1", from: "1", text: "Claude?", private: true });
  assert.ok(seen.includes(SAFE_LINE), seen.join(" | "));
});

test("their own AI app: a large question is a plain YES too", async () => {
  const { YES_MARK } = await import("../src/text-bot/app-link.js");
  const b = botWith(async (st, _t, api) => { const r = await swapTurn(st, "", api); r.pending!.count = 3; return { ...r, after: [{ text: `Or there. To make it here instead, reply ${YES_MARK}.`, buttons: [], own: [] }] }; });
  b.state.owner = "1";
  await b.bot.handle({ chat: "1", from: "1", text: "make it", private: true });
  const p = b.state.chats["1"].pending.live!;
  assert.ok(p && b.sent.some((x) => x.text.endsWith("reply YES.")), b.sent.map((x) => x.text).join(" | "));
});

test("their own AI app: every request the bot builds is one the app's set-up page accepts", async () => {
  const { appLink, APP_KINDS } = await import("../src/text-bot/app-link.js");
  // the app's own list (tradvio-reels-v2 src/lib/ai-link.ts AI_LEADS), kept in step by hand
  const LEADS = ["Use Clone8 to make a Signature story, written by you here in this chat, about:", "Use Clone8 to make a story video:", "Use Clone8 to make a motivation video:", "Use Clone8 to make a film:"];
  for (const kind of APP_KINDS) {
    const m = appLink({ kind, request: "y".repeat(500), connected: false, connectorUrl: "https://mcp.clone8.io/api/studio/mcp" }) as any;
    const lead = LEADS.find((l) => m.prompt.startsWith(`${l} `));
    assert.ok(lead, kind); assert.ok(m.prompt.length - lead!.length - 1 <= 180, `${kind} subject fits`);
    assert.equal(decodeURIComponent(m.buttons[0].url.split("?ai=")[1]), m.prompt);
  }
  assert.equal((appLink({ kind: "other", request: "check my balance", connected: true, connectorUrl: "https://mcp.clone8.io/x" }) as any).error, "bad_kind");
});

test("files sent in the chat: both channels carry them; intake stores each as an upload would, and says why one can't", async () => {
  const { intake, whyText, nameFor, TELEGRAM_MAX } = await import("../src/text-bot/intake.js");
  const { parseSendblue } = await import("../src/text-bot/sendblue.js");
  const { filesOf } = await import("../src/text-bot/telegram.js");
  const im = parseSendblue({ content: "", number: "+15557654321", from_number: "+15557654321", to_number: "+15550001111", is_outbound: false, status: "RECEIVED", message_handle: "h1", service: "iMessage", group_id: "", media_url: "https://cdn.sendblue.co/files/IMG_4410.MOV" })!;
  assert.deepEqual(im.files, [{ url: "https://cdn.sendblue.co/files/IMG_4410.MOV" }]);
  assert.deepEqual(filesOf({ video: { file_id: "v1", file_size: 5000, mime_type: "video/mp4" } }), [{ file_id: "v1", name: undefined, mime: "video/mp4", size: 5000 }]);
  assert.equal(filesOf({ photo: [{ file_id: "small" }, { file_id: "big" }] })[0].file_id, "big", "the largest size of a photo");
  assert.deepEqual(filesOf({ voice: { file_id: "x" } }), [], "a voice note is not a video or picture");
  assert.equal(nameFor({ url: "https://x/IMG_1.MOV" }, 1, "2026-11-26 10:00"), "IMG_1.MOV");
  assert.equal(nameFor({ file_id: "a", mime: "video/mp4" }, 2, "2026-11-26 10:00"), "Texted 2026-11-26 10:00 #2.mp4");
  // the upload: the website's route, the bucket, then complete
  const calls: string[] = [];
  const api: any = { call: async (m: string, p: string, body: any) => { calls.push(`${m} ${p}`); if (p.endsWith("/upload-url")) return body.name === "same.mp4" ? { status: 200, json: { asset_id: "a-same", existing: { name: "same.mp4" } } } : { status: 200, json: { asset_id: "a-new", path: "u/a-new.mov", token: "tok", bucket: "studio-uploads" } }; if (p.endsWith("/complete")) return { status: 200, json: { asset: { name: "IMG_4410.MOV" } } }; return { status: 404, json: {} }; } };
  const stored: any[] = [];
  const sb: any = { storage: { from: (b: string) => ({ uploadToSignedUrl: async (path: string, token: string, bytes: Buffer) => { stored.push({ b, path, token, n: bytes.length }); return { data: {}, error: null }; } }) } };
  const f: any = async (url: string) => (String(url).includes("getFile") ? new Response(JSON.stringify({ ok: true, result: { file_path: "videos/clip.mp4" } })) : new Response(new Uint8Array(1234)));
  const r = await intake({ api, sb, fetch: f, telegramToken: "tok", files: [{ url: "https://cdn.sendblue.co/files/IMG_4410.MOV" }, { url: "https://cdn.example.com/same.mp4" }, { file_id: "big", size: TELEGRAM_MAX + 1, mime: "video/mp4" }, { url: "https://cdn.example.com/notes.pdf" }, { file_id: "small", size: 900 }] });
  assert.deepEqual(r.got.map((g) => g.asset_id), ["a-new", "a-same", "a-new"]);
  assert.deepEqual(stored.map((x) => [x.b, x.path, x.n]), [["studio-uploads", "u/a-new.mov", 1234], ["studio-uploads", "u/a-new.mov", 1234]], "the same file again is not stored twice");
  assert.deepEqual(r.failed.map((x) => x.why), ["telegram_too_big", "not_video_or_picture"]);
  assert.match(whyText("telegram_too_big"), /upload it on the Library page/);
  // only https names on the public internet are fetched, redirects included
  const { safeUrl } = await import("../src/text-bot/intake.js");
  for (const bad of ["http://cdn.example.com/a.mov", "https://127.0.0.1/a.mov", "https://[::1]/a.mov", "https://localhost/a.mov", "https://metadata.google.internal/x", "https://intranet/a.mov", "https://user:pw@cdn.example.com/a.mov"]) assert.equal(safeUrl(bad), false, bad);
  assert.equal(safeUrl("https://cdn.sendblue.co/files/IMG_1.MOV"), true);
  assert.ok(calls.filter((c) => c.endsWith("/complete")).length === 2);
});

test("one post question can carry each video's own time and caption (3 today at set times, 2 tomorrow)", async () => {
  const api = mockApi();
  const now = Date.parse("2026-11-25T23:00:00Z"); // 3 pm Pacific
  const t = (h: number, m: number, d = 25) => new Date(Date.UTC(2026, 10, d, h + 8, m)).toISOString().replace(".000Z", "-08:00").replace(/T(\d\d)/, (_x, hh) => `T${String((Number(hh) + 16) % 24).padStart(2, "0")}`);
  void t;
  const at = (iso: string) => iso; // full ISO with offset
  const p = await preparePost(ctxOf(api, { now, timezone: "America/Los_Angeles" }), { videos: [
    { asset_id: IDS.clipA, when: at("2026-11-25T17:30:00-08:00"), caption: "One hand. 800 dollars." },
    { asset_id: IDS.clipB, when: at("2026-11-25T18:45:00-08:00"), caption: "She really started singing." },
    { asset_id: IDS.clipA, when: at("2026-11-25T20:00:00-08:00"), caption: "Watch the end." },
    { asset_id: IDS.clipB, when: at("2026-11-26T09:00:00-08:00"), caption: "Morning one." },
    { asset_id: IDS.clipA, when: at("2026-11-26T12:00:00-08:00"), caption: "Lunch one." },
  ], account_ids: [IDS.tiktok] });
  const items = p.steps[0].body.items;
  assert.deepEqual(items.map((x: any) => x.schedule_at), ["2026-11-26T01:30:00.000Z", "2026-11-26T02:45:00.000Z", "2026-11-26T04:00:00.000Z", "2026-11-26T17:00:00.000Z", "2026-11-26T20:00:00.000Z"]);
  assert.deepEqual(items.map((x: any) => x.caption), ["One hand. 800 dollars.", "She really started singing.", "Watch the end.", "Morning one.", "Lunch one."]);
  assert.match(p.question, /1\. ".+", today 5:30 PM\n {3}Caption: "One hand\. 800 dollars\."/);
  assert.match(p.question, /5\. ".+", tomorrow 12:00 PM\n {3}Caption: "Lunch one\."/);
  assert.equal(p.posts, 5);
  await assert.rejects(preparePost(ctxOf(api, { now }), { videos: [{ asset_id: IDS.clipA, when: "2026-11-25T23:05:00Z" }], account_ids: [IDS.tiktok] }), /at least 12 minutes/);
});

test("files, review fixes: a late file joins the batch and never withdraws the waiting question; times in the question are exact", async () => {
  // the question for the first files is waiting; one more file arrives on its own
  const b = botWith(swapTurn); b.state.owner = "1";
  await b.bot.handle({ chat: "1", from: "1", text: "post these", private: true, files: [{ asset_id: IDS.clipA, name: "a.mov", kind: "video" }, { asset_id: IDS.clipB, name: "b.mov", kind: "video" }] } as any);
  const st = b.state.chats["1"], q = st.pending.live!;
  await b.bot.handle({ chat: "1", from: "1", text: "", private: true, files: [{ asset_id: IDS.podcast, name: "c.mov", kind: "video" }] } as any);
  assert.equal(st.pending.live?.id, q.id, "the question still waits");
  assert.deepEqual(st.table.map((x) => x.label), ["a.mov", "b.mov", "c.mov"], "the late file joined the others");
  assert.match(b.sent.at(-1)!.text, /Got 1 more \(3 in all\)/);
  // a voice note: said plainly, not "send it again"
  await b.bot.handle({ chat: "1", from: "1", text: "", private: true, has_file: true } as any);
  assert.match(b.sent.at(-1)!.text, /videos and pictures/);
  // some videos timed, others not, with no time for the rest: refused rather than guessed
  const api = mockApi(), now = Date.parse("2026-11-25T23:00:00Z");
  await assert.rejects(preparePost(ctxOf(api, { now }), { videos: [{ asset_id: IDS.clipA, when: "2026-11-26T02:00:00Z" }, { asset_id: IDS.clipB }], account_ids: [IDS.tiktok] }), /every video its own time/);
  // captions of their own, one time and a spacing: each line says exactly when
  const p = await preparePost(ctxOf(api, { now, timezone: "America/Los_Angeles" }), { videos: [{ asset_id: IDS.clipA, caption: "one" }, { asset_id: IDS.clipB, caption: "two" }], account_ids: [IDS.tiktok], when: "2026-11-26T02:00:00Z", spacing_minutes: 90 });
  assert.match(p.question, /1\. ".+", today 6:00 PM/); assert.match(p.question, /2\. ".+", today 7:30 PM/);
  // an AI-written caption is checked like any other words; one the person typed is theirs
  const ctxTyped = { ...ctxOf(api, { now }), recentUserText: ["caption: I asked ChatGPT for this one"] };
  const mine = await preparePost(ctxTyped, { videos: [{ asset_id: IDS.clipA }], account_ids: [IDS.tiktok], caption: "I asked ChatGPT for this one" });
  assert.ok(mine.own.includes("I asked ChatGPT for this one"));
  const ai = await preparePost(ctxOf(api, { now }), { videos: [{ asset_id: IDS.clipA }], account_ids: [IDS.tiktok], caption: "Made with ChatGPT" });
  assert.ok(!ai.own.includes("Made with ChatGPT"), "not exempt: the question would be refused rather than shown");
});

test("big files: Telegram over 20 MB comes over Telegram's own protocol; too big for the chat gets the upload page, picked up after", async () => {
  const { intake, TELEGRAM_MAX, CHAT_MAX } = await import("../src/text-bot/intake.js");
  const { telegramBig, mediaSize } = await import("../src/text-bot/telegram-big.js");
  const { savingText } = await import("../src/text-bot/server.js");
  const { filesOf } = await import("../src/text-bot/telegram.js");
  // the message id rides with each Telegram file
  assert.equal(filesOf({ message_id: 77, video: { file_id: "v", file_size: 60_000_000, mime_type: "video/mp4" } })[0].message_id, 77);
  // the downloader: signs in once (never asking for updates), size read first, over the cap nothing fetched, every
  // connection destroyed after its file, a hang cut off at the deadline
  let signIns = 0, downloads = 0, destroyed = 0, made = 0, hang = false, connects = true;
  const msgs: Record<number, any> = { 5: { id: 5, media: { document: { size: 45_000_000 } } }, 6: { id: 6, media: { document: { size: 400_000_000 } } }, 7: { id: 7 } };
  const sessions: string[] = [];
  const tl = { quiet: (q: any) => ({ quiet: q }), signIn: () => ({ signIn: true }), getMessage: (id: number) => ({ id }) };
  const fake = (session: string): any => ({ session: { save: () => "S1" }, connect: async () => connects, destroy: async () => { destroyed++; },
    invoke: async (q: any) => { assert.ok(q.quiet, "every request goes without updates"); if (q.quiet.signIn) { signIns++; return {}; } if (hang) return new Promise(() => undefined); return { messages: [msgs[q.quiet.id]].filter(Boolean) }; },
    downloadMedia: async () => { downloads++; return Buffer.alloc(4096); }, _s: sessions.push(session) });
  const dl = telegramBig({ apiId: 1, apiHash: "h", botToken: "t", tl, deadlineMs: 80, client: async (session) => { made++; return fake(session); } });
  assert.equal(((await dl(5, CHAT_MAX)) as Buffer).length, 4096);
  assert.equal(await dl(6, CHAT_MAX), "too_big"); assert.equal(downloads, 1, "a file over the cap is never downloaded");
  assert.equal(await dl(7, CHAT_MAX), null, "a message with no file");
  assert.equal(await dl(-1, CHAT_MAX), null);
  assert.equal(signIns, 1, "signed in once"); assert.deepEqual(sessions, ["", "S1", "S1"], "later files reuse the sign-in");
  assert.equal(destroyed, made, "every connection destroyed");
  hang = true; const t0 = Date.now();
  assert.equal(await dl(5, CHAT_MAX), null, "a hang ends at the deadline"); assert.ok(Date.now() - t0 < 2000); assert.equal(destroyed, made);
  hang = false; connects = false;
  assert.equal(await dl(5, CHAT_MAX), null, "no connection: nothing");
  connects = true;
  assert.equal(mediaSize({ photo: { sizes: [{ size: 10 }, { sizes: [5, 900] }] } }), 900);
  // intake: a 45 MB Telegram video goes through it and is stored like any upload; without it, the upload page
  const api: any = { call: async (_m: string, p: string) => (p.endsWith("/upload-url") ? { status: 200, json: { asset_id: "a-big", path: "u/a.mp4", token: "t", bucket: "studio-uploads" } } : { status: 200, json: { asset: { name: "big.mp4" } } }) };
  const stored: number[] = [];
  const sb: any = { storage: { from: () => ({ uploadToSignedUrl: async (_p: string, _t: string, b: Buffer) => { stored.push(b.length); return { data: {}, error: null }; } }) } };
  const noNet: any = async () => { throw new Error("the Bot API is not used for a big file"); };
  const big = { file_id: "b", size: TELEGRAM_MAX * 2, mime: "video/mp4", message_id: 5 };
  const r1 = await intake({ api, sb, fetch: noNet, telegramToken: "tok", telegramBig: dl, files: [big] });
  assert.deepEqual(r1.got.map((g) => g.asset_id), ["a-big"]); assert.deepEqual(stored, [4096]);
  const r2 = await intake({ api, sb, fetch: noNet, telegramToken: "tok", telegramBig: null, files: [big, { ...big, size: CHAT_MAX + 1 }] });
  assert.deepEqual(r2.failed.map((x) => x.why), ["telegram_too_big", "too_big"]);
  const r3 = await intake({ api, sb, fetch: noNet, telegramToken: "tok", telegramBig: dl, files: [{ ...big, message_id: 6, size: TELEGRAM_MAX + 5 }] });
  assert.deepEqual(r3.failed.map((x) => x.why), ["too_big"], "the size Telegram reports at download wins over the one in the update");
  // refused before a long download: what can't go in the library; a download that fails sends the person to the upload page
  const before = downloads;
  const r4 = await intake({ api, sb, fetch: noNet, telegramToken: "tok", telegramBig: dl, files: [{ ...big, name: "IMG_1.HEIC", mime: "image/heic" }, { ...big, name: "talk.webm", mime: "video/webm" }, { ...big, message_id: 7 }] });
  assert.deepEqual(r4.failed.map((x) => x.why), ["heic", "not_video_or_picture", "telegram_too_big"]); assert.equal(downloads, before);
  // the first reply to files
  assert.equal(savingText([{ mime: "video/mp4" }, { mime: "video/quicktime" }, { mime: "image/jpeg" }]), "Got your 2 videos and a picture. Saving them to your library, one moment…");
  assert.equal(savingText([{ url: "https://cdn.sendblue.co/files/IMG_1.MOV" }]), "Got your video. Saving it to your library, one moment…");
  assert.equal(savingText([{ url: "https://cdn.sendblue.co/files/IMG_2.HEIC" }, { name: "a.webm", mime: "video/webm" }]), null, "never 'saving' for files that can't go in");
  // the bot: told to give the upload page; the next message picks the uploads up, after the files texted before
  const seen: string[] = [];
  const b = botWith(async (st, text) => { seen.push(st.history.filter((h) => h.role === "event").map((h) => h.text).join(" | ") + " || " + text); return { text: "ok", usd: 0, rounds: 1 }; });
  b.state.owner = "1";
  await b.bot.handle({ chat: "1", from: "1", text: "post these", private: true, files: [{ asset_id: IDS.clipA, name: "a.mov", kind: "video" }], file_errors: ["big.mov: it's too big to come through this chat; upload it on the Library page"], too_big: 1 } as any);
  assert.match(seen.at(-1)!, /give the upload page https:\/\/app\.clone8\.io\/#studio\/library and say to text "done"/);
  const st = b.state.chats["1"]; assert.ok(st.awaitUploads);
  const orig = b.api.call.bind(b.api); let uploading = true;
  (b.api as any).call = async (m: string, p: string, ...rest: any[]) => p === "/api/studio/assets?limit=100"
    ? { status: 200, json: { assets: [{ id: "clip-1", kind: "video", name: "clip.mp4", status: "ready", created_at: new Date(Date.now() + 2000).toISOString(), probe: { clip: { start: 1 }, source: "clips" } },
        { id: "up-1", kind: "video", name: "big.mov", status: uploading ? "uploading" : "ready", created_at: new Date(Date.now() + 1000).toISOString(), probe: { duration: 30 } },
        { id: IDS.clipA, kind: "video", name: "a.mov", status: "ready", created_at: new Date(Date.now() - 500).toISOString(), probe: {} },
        { id: "old", kind: "video", name: "old.mov", status: "ready", created_at: new Date(Date.now() - 86_400_000).toISOString() }] } }
    : orig(m, p, ...rest);
  b.tick(60_000);
  await b.bot.handle({ chat: "1", from: "1", text: "uploading now", private: true } as any);
  assert.match(seen.at(-1)!, /1 file is still uploading/); assert.ok(st.awaitUploads, "still looking");
  uploading = false; b.tick(60_000);
  await b.bot.handle({ chat: "1", from: "1", text: "done", private: true } as any);
  assert.deepEqual(st.table.map((x) => x.ref), [`f:${IDS.clipA}`, "f:up-1"], "the texted one first, then the upload; nothing older, nothing Clone8 made");
  // the saving reply is in the history, so it is not said twice
  const b2 = botWith(async () => ({ text: "ok", usd: 0, rounds: 1 })); b2.state.owner = "1";
  await b2.bot.handle({ chat: "1", from: "1", text: "", private: true, files: [{ asset_id: IDS.clipA, name: "a.mov", kind: "video" }], said_first: "Got your video. Saving it to your library, one moment…" } as any);
  assert.ok(b2.state.chats["1"].history.some((h) => h.role === "assistant" && /Saving it/.test(h.text)));
  assert.match(seen.at(-1)!, /2 in all/); assert.equal(st.awaitUploads, undefined, "picked up once");
  // after two hours it stops looking
  st.awaitUploads = Date.now(); b.tick(3 * 60 * 60_000);
  await b.bot.handle({ chat: "1", from: "1", text: "hi", private: true } as any);
  assert.equal(st.awaitUploads, undefined);
});

test("auto-replies by text: with posts (reply only, no DM), on an account by itself, paused; a plain YES; no 'confirm' echo", async () => {
  const { prepareAutoReply, prepareAutoReplySwitch } = await import("../src/text-bot/actions.js");
  const api = mockApi(), now = Date.parse("2026-11-26T13:00:00Z");
  const said = ["set auto reply - just reply no dm and make it say \"website is called: Clone8.io\""];
  // the owner's Nov 26 message: comment GO, reply only, on these posts
  const p = await preparePost(ctxOf(api, { now, timezone: "America/Los_Angeles", recentUserText: said }), { videos: [{ asset_id: IDS.clipA, when: "2026-11-26T10:45:00-08:00", caption: "Comment GO for the full guide." }, { asset_id: IDS.clipB, when: "2026-11-26T14:15:00-08:00", caption: "Want the full guide? Comment GO." }],
    account_ids: [IDS.insta], autoreply: { keywords: ["GO"], reply: "website is called: Clone8.io", dm: false } });
  assert.deepEqual(p.steps[0].body.autoreply, { keywords: ["GO"], comment_reply: "website is called: Clone8.io", dm: false });
  assert.match(p.question, /Auto-reply on the account \(one rule that answers on every post there, old and new\): anyone who comments "GO" gets the public reply "website is called: Clone8\.io" \(no DM\)\. It starts as the posts go out\./);
  assert.ok(p.question.endsWith("Reply YES to go ahead, or NO."));
  // a DM on Instagram needs its words; TikTok needs a public reply
  await assert.rejects(preparePost(ctxOf(api, { now }), { videos: [{ asset_id: IDS.clipA }], account_ids: [IDS.insta], autoreply: { keywords: ["GO"], dm: true } }), /what the DM should say/);
  await assert.rejects(preparePost(ctxOf(api, { now }), { videos: [{ asset_id: IDS.clipA }], account_ids: [IDS.tiktok], autoreply: { keywords: ["GO"] } }), /public reply/);
  await assert.rejects(preparePost(ctxOf(api, { now }), { videos: [{ asset_id: IDS.clipA }], account_ids: [IDS.tiktok], autoreply: { keywords: [], reply: "hi" } }), /word people comment/);
  // on an account by itself, then paused: only after the YES
  const a = await prepareAutoReply(ctxOf(api, { now }), { account_id: IDS.insta, keywords: ["LINK"], reply: "Sent you the link", dm: false });
  assert.deepEqual(a.steps[0], { method: "POST", path: "/api/studio/autoreply", body: { account_id: IDS.insta, platform: "instagram", name: "Keyword LINK", keywords: ["LINK"], match: "word", active: true, comment_reply: "Sent you the link", dm: false }, label: "autoreply" });
  assert.match(a.question, /on every post, old and new: anyone who comments "LINK" gets the public reply "Sent you the link" \(no DM\)/);
  const off = await prepareAutoReplySwitch(ctxOf(api, { now }), { rule_id: "rule-go", on: false });
  assert.deepEqual(off.steps[0], { method: "PATCH", path: "/api/studio/autoreply/rule-go", body: { active: false }, label: "autoreply" });
  await assert.rejects(prepareAutoReplySwitch(ctxOf(api, { now }), { rule_id: "nope", on: false }), /No such auto-reply/);
  // through the bot: a plain yes sets it; a "confirm with the code" line from the AI is not sent
  const b = botWith(async (st, _t, api2) => ({ text: "Confirm in the chat with the code to set it up.", usd: 0, rounds: 1, pending: await prepareAutoReply(ctxOf(api2, { store: st.pending }), { account_id: IDS.insta, keywords: ["LINK"], reply: "Sent you the link", dm: false }) }));
  b.state.owner = "1";
  await b.bot.handle({ chat: "1", from: "1", text: "set an auto reply for LINK", private: true });
  assert.ok(!b.sent.some((x) => /Confirm in the chat/.test(x.text)), b.sent.map((x) => x.text).join(" | "));
  await b.bot.handle({ chat: "1", from: "1", text: "yes", private: true });
  assert.equal(b.api.acts.length, 1); assert.equal(b.api.acts[0].path, "/api/studio/autoreply"); assert.equal(b.sent.at(-1)!.text, "The auto-reply is on.");
});

test("texted videos are measured (length, size) so length-priced tools can use them", async () => {
  const { intake } = await import("../src/text-bot/intake.js");
  const bodies: any[] = [];
  const api: any = { call: async (_m: string, p: string, body: any) => { if (p.endsWith("/upload-url")) return { status: 200, json: { asset_id: "a1", path: "u/a1.mov", token: "t", bucket: "studio-uploads" } }; bodies.push(body); return { status: 200, json: { asset: { name: "x.mov" } } }; } };
  const sb: any = { storage: { from: () => ({ uploadToSignedUrl: async () => ({ data: {}, error: null }) }) } };
  const f: any = async () => new Response(new Uint8Array(2048));
  await intake({ api, sb, fetch: f, files: [{ url: "https://cdn.sendblue.co/files/IMG_1.MOV" }, { url: "https://cdn.sendblue.co/files/IMG_2.jpg" }], probe: async () => ({ duration: 31.5, width: 1080, height: 1920 }) });
  assert.deepEqual(bodies, [{ probe: { duration: 31.5, width: 1080, height: 1920 } }, { probe: {} }], "a video is measured, a picture is not");
});

test("review fixes: a YES that crossed its question, new files with a YES, the AI's own question, a late YES after more talk", async () => {
  // a YES that reached the server before the question was on screen does not release it
  const b = botWith(swapTurn); b.state.owner = "1";
  await b.bot.handle({ chat: "1", from: "1", text: "swap it", private: true });
  const st = chatOf(b.state, "1"), p = st.pending.live!;
  assert.ok(p.shown_at);
  await b.bot.handle({ chat: "1", from: "1", text: "yes", private: true, at: p.shown_at! - 2000 } as any);
  assert.equal(b.api.acts.length, 0); assert.match(b.sent.at(-1)!.text, /A new question just came in above/);
  assert.equal(st.pending.live?.id, p.id, "still waiting");
  // new files sent with a yes: not read as the answer
  await b.bot.handle({ chat: "1", from: "1", text: "yes", private: true, at: p.shown_at! + 5000, files: [{ asset_id: IDS.clipB, name: "b.mov", kind: "video" }] } as any);
  assert.equal(b.api.acts.length, 0); assert.match(b.sent.at(-1)!.text, /reply YES on its own/);
  // a plain yes after it was shown releases it
  await b.bot.handle({ chat: "1", from: "1", text: "yes", private: true, at: p.shown_at! + 6000 } as any);
  assert.equal(b.api.acts.length, 1);
  // the AI's own question beside a waiting one is not sent
  const c = botWith(async (st2, t, api) => ({ ...(await swapTurn(st2, t, api)), text: "Should I add Instagram too?" })); c.state.owner = "1";
  await c.bot.handle({ chat: "1", from: "1", text: "swap it", private: true });
  assert.ok(!c.sent.some((x) => /Instagram too/.test(x.text)), c.sent.map((x) => x.text).join(" | "));
  // a yes after the question ran out: told so, unless something was said since (then it answers that)
  const e = botWith(swapTurn); e.state.owner = "1";
  await e.bot.handle({ chat: "1", from: "1", text: "swap it", private: true });
  e.tick(PENDING_TTL_MS + 1000);
  await e.bot.handle({ chat: "1", from: "1", text: "yes", private: true });
  assert.match(e.sent.at(-1)!.text, /ran out of time/);
  const est = chatOf(e.state, "1"); est.history.push({ role: "assistant", text: "Set it up again?", at: Date.now() + PENDING_TTL_MS + 5000 });
  e.tick(1000);
  await e.bot.handle({ chat: "1", from: "1", text: "yes", private: true });
  assert.ok(!/ran out of time/.test(e.sent.at(-1)!.text), "answered as a reply to what was said since");
});

test("review fixes: auto-replies check the network, the plan's room and the permission before the YES, and say what happened after it", async () => {
  const { prepareAutoReply } = await import("../src/text-bot/actions.js");
  const { execute } = await import("../src/text-bot/actions.js");
  const api = mockApi(), now = Date.parse("2026-11-26T13:00:00Z");
  api.data.accounts.push({ id: "acc-x-1", platform: "twitter", username: "c8x", display_name: "x", image_url: null, profile_url: null });
  await assert.rejects(preparePost(ctxOf(api, { now }), { videos: [{ asset_id: IDS.clipA }], account_ids: ["acc-x-1"], autoreply: { keywords: ["GO"], reply: "hi" } }), /doesn't allow auto-replies/);
  // the plan's room
  for (let i = 0; i < 9; i++) api.data.autoreplies.push({ id: `r${i}`, keywords: [`K${i}`], active: true });
  await assert.rejects(prepareAutoReply(ctxOf(api, { now }), { account_id: IDS.insta, keywords: ["LINK"], reply: "x", dm: false }), /runs 10 auto-replies/);
  // the same keywords already on the account: reused (no room needed), and said
  api.data.autoreplies[0].account_id = IDS.insta;
  const re = await preparePost(ctxOf(api, { now }), { videos: [{ asset_id: IDS.clipA }, { asset_id: IDS.clipB }], account_ids: [IDS.insta], autoreply: { keywords: ["go"], reply: "new words", dm: false } });
  assert.match(re.question, /already has a "go" auto-reply: it gets these words instead/);
  api.data.autoreplies.splice(1);
  // no permission yet: with posts it waits (and says so); by itself it is refused with the link
  api.data.cannotReply = [IDS.insta];
  const w = await preparePost(ctxOf(api, { now }), { videos: [{ asset_id: IDS.clipA }], account_ids: [IDS.insta], autoreply: { keywords: ["GO"], reply: "x", dm: false } });
  assert.match(w.question, /starts by itself once you allow it/);
  await assert.rejects(prepareAutoReply(ctxOf(api, { now }), { account_id: IDS.insta, keywords: ["LINK"], reply: "x", dm: false }), /Allow it on the Post page first/);
  api.data.cannotReply = [];
  // one post: named from the account's own posts, never from the AI's words
  await assert.rejects(prepareAutoReply(ctxOf(api, { now }), { account_id: IDS.insta, keywords: ["LINK"], reply: "x", dm: false, post_id: "nope" }), /recent posts/);
  // no auto-reply asked: none is set (a group's own is not added)
  const plain = await preparePost(ctxOf(api, { now }), { videos: [{ asset_id: IDS.clipA }], account_ids: [IDS.tiktok] });
  assert.equal(plain.steps[0].body.autoreply, null);
  // after the YES: where it went and where it didn't
  const orig = api.call.bind(api);
  const posted = await preparePost(ctxOf(api, { now }), { videos: [{ asset_id: IDS.clipA, when: "2026-11-26T18:00:00Z" }], account_ids: [IDS.insta], autoreply: { keywords: ["GO"], reply: "x", dm: false } });
  (api as any).act = async (_c: string, m: string, p: string, body: any) => (p === "/api/studio/social/posts" ? { status: 201, json: { posts: [{ id: "p1", status: "scheduled", schedule_at: "2026-11-26T18:00:00Z", platforms: ["instagram"] }], autoreply: { on: [], skipped: [{ platform: "instagram", username: "clone8test", reason: "limit" }] } } } : orig(m, p, body));
  const out = await execute(api as any, posted, { now, timezone: "America/Los_Angeles" } as any);
  assert.match(out.text, /Auto-reply not set on instagram @clone8test: your plan's auto-replies are all in use\./);
});

test("a question that ran out is told to the AI, and old notes lose their letter codes", async () => {
  const seen: string[] = [];
  const b = botWith(async (st, t, api) => { seen.push(st.history.map((h) => h.text).join(" | ")); return t === "swap it" ? swapTurn(st, t, api) : { text: "ok", usd: 0, rounds: 1 }; });
  b.state.owner = "1";
  await b.bot.handle({ chat: "1", from: "1", text: "swap it", private: true });
  const st = chatOf(b.state, "1");
  st.history.push({ role: "event", text: "The system asked the person to confirm: Post these / To go ahead, reply: YES DS / (DS is this question's code.)", at: Date.now() });
  b.tick(PENDING_TTL_MS + 1000);
  await b.bot.handle({ chat: "1", from: "1", text: "also set up the auto reply first", private: true });
  assert.match(seen.at(-1)!, /ran out of time \(10 minutes\) and nothing was done/);
  assert.ok(!/YES DS|question's code/.test(seen.at(-1)!), seen.at(-1));
});

test("several scheduled posts move in ONE question (\"put all 5 today\"), each shown from → to", async () => {
  const api = mockApi(), now = Date.parse("2026-11-26T14:00:00Z");
  const mk = (n: number, at: string) => ({ ...api.data.posts[0], id: `00000000-0000-4000-8000-00000000009${n}`, caption: `Comment GO ${n}`, schedule_at: at, updated_at: "2026-11-26T14:00:00Z", options: { accounts: [{ id: IDS.insta, platform: "instagram", username: "justintryz" }] } });
  api.data.posts.push(mk(1, "2026-11-27T18:45:00.000Z"), mk(2, "2026-11-27T22:15:00.000Z"));
  const c = await preparePostChange(ctxOf(api, { now, timezone: "America/Los_Angeles" }), { post_id: "", changes: [{ post_id: mk(1, "").id, new_time: "2026-11-26T18:45:00-08:00" }, { post_id: mk(2, "").id, new_time: "2026-11-26T20:00:00-08:00" }] } as any);
  assert.equal(c.steps.length, 1, "one request, checked as a whole on the server"); assert.equal(c.steps[0].path, "/api/studio/social/posts/reschedule"); assert.equal(c.steps[0].body.moves.length, 2); assert.equal(c.posts, 2);
  assert.match(c.question, /^Change 2 posts:\n1\. "Comment GO 1" \(instagram @justintryz\)\n {3}tomorrow 10:45 AM → today 6:45 PM\n2\. "Comment GO 2" \(instagram @justintryz\)\n {3}tomorrow 2:15 PM → today 8:00 PM\nReply YES to go ahead, or NO\.$/);
  const out = await execute(api as any, c, { now, timezone: "America/Los_Angeles" });
  assert.equal(out.text, "Moved all 2.");
  // the same post twice: once, the last one said
  const d = await preparePostChange(ctxOf(api, { now, timezone: "America/Los_Angeles" }), { post_id: "", changes: [{ post_id: mk(1, "").id, new_time: "2026-11-26T19:00:00-08:00" }, { post_id: mk(1, "").id, new_time: "2026-11-26T21:00:00-08:00" }] } as any);
  assert.equal(d.steps.length, 1); assert.match(d.question, /to today 9:00 PM\./);
});

test("post changes, review fixes: an arrow in a caption stays as written; AI captions are checked; a half-done change says which went through", async () => {
  const api = mockApi(), now = Date.parse("2026-11-26T14:00:00Z");
  const one = await preparePostChange(ctxOf(api, { now, timezone: "America/Los_Angeles", recentUserText: ["caption: before → after"] }), { post_id: IDS.post, caption: "before → after" });
  assert.match(one.question, /New caption: "before → after"/); assert.ok(!/Move it from New caption/.test(one.question));
  assert.ok(one.own!.includes("before → after"), "typed by the person: theirs");
  const ai = await preparePostChange(ctxOf(api, { now }), { post_id: IDS.post, caption: "Made with ChatGPT" });
  assert.ok(!ai.own!.includes("Made with ChatGPT"), "written by the AI: checked like any words");
  // the same post twice: the last one replaces the first (a time after minutes_from_yes wins)
  const last = await preparePostChange(ctxOf(api, { now, timezone: "America/Los_Angeles" }), { post_id: "", changes: [{ post_id: IDS.post, minutes_from_yes: 10 }, { post_id: IDS.post, new_time: "2026-11-26T21:00:00-08:00" }] } as any);
  assert.match(last.question, /to today 9:00 PM\./); assert.equal(last.meta?.minutes_from_yes, null);
  // two posts, the second refused by the server: the first is named as done
  const mk = (n: number) => ({ ...api.data.posts[0], id: `00000000-0000-4000-8000-00000000008${n}`, caption: `Clip ${n}`, schedule_at: "2026-11-27T18:45:00.000Z", updated_at: "u" });
  api.data.posts.push(mk(1), mk(2));
  const two = await preparePostChange(ctxOf(api, { now, timezone: "America/Los_Angeles" }), { post_id: "", changes: [{ post_id: mk(1).id, new_time: "2026-11-26T18:45:00-08:00" }, { post_id: mk(2).id, new_time: "2026-11-26T20:00:00-08:00" }] } as any);
  api.data.rescheduleFails = [mk(2).id];
  const out = await execute(api as any, two, { now, timezone: "America/Los_Angeles" });
  assert.match(out.text, /^Moved 1 of 2\. Not moved: "Clip 2" \(It is going out now and can no longer be changed\)\. They keep their old times, which may now sit close to moved ones/);
  await assert.rejects(preparePostChange(ctxOf(api, { now }), { post_id: "", changes: Array.from({ length: 401 }, (_, i) => ({ post_id: `00000000-0000-4000-8000-000000002${String(i).padStart(3, "0")}`, caption: "x" })) } as any), /Up to 400/);
});

test("changing an auto-reply replaces the old ones (paused after the new one is set); several pause in ONE question, each told apart", async () => {
  const { prepareAutoReply, prepareAutoReplySwitch } = await import("../src/text-bot/actions.js");
  const api = mockApi(), now = Date.parse("2026-11-26T22:00:00Z");
  api.data.autoreplies.splice(0, api.data.autoreplies.length,
    { id: "dm-every", name: "Keyword CLONE8 (every post)", account_id: IDS.insta, platform: "instagram", keywords: ["CLONE8"], active: true, post: null, dm_message: "Hey {{first_name}}!! Here it is [Clone8.io]", comment_reply: "Sent you a DM" },
    { id: "dm-one", name: "Keyword CLONE8", account_id: IDS.insta, platform: "instagram", keywords: ["CLONE8"], active: true, post: { id: "p9", title: "My best clip" }, dm_message: "Hey {{first_name}}!! Here it is [Clone8]", comment_reply: "Sent you a DM" },
    { id: "tt-other", name: "Keyword CLONE8", account_id: IDS.tiktok, platform: "tiktok", keywords: ["CLONE8"], active: true, post: null, comment_reply: "link in bio" });
  // "change what we auto reply on @clone8test to reply only": one question, the new rule first, then the two old ones paused
  const c = await prepareAutoReply(ctxOf(api, { now }), { account_id: IDS.insta, keywords: ["CLONE8"], reply: "website is called: Clone8.io", dm: false });
  assert.deepEqual(c.steps.map((s) => `${s.method} ${s.path}`), ["POST /api/studio/autoreply", "PATCH /api/studio/autoreply/dm-every", "PATCH /api/studio/autoreply/dm-one"], "the TikTok one is left alone");
  assert.match(c.question, /^New auto-reply on instagram @clone8test, on every post, old and new: anyone who comments "CLONE8" gets the public reply "website is called: Clone8\.io" \(no DM\)\.\nIt replaces these 2, which are paused \(they can be turned back on\):\n· "CLONE8" on instagram @clone8test \(every post\): DM "Hey \{\{first_name\}\}!! Here it is \[Clone8\.io\]" \+ reply "Sent you a DM"\n· "CLONE8" on instagram @clone8test \(one post "My best clip"\): DM/);
  const out = await execute(api as any, c, { now, timezone: "America/Los_Angeles" });
  assert.equal(out.text, "The auto-reply is on. The old 2 are paused.");
  assert.deepEqual(api.data.autoreplies.filter((r: any) => r.id.startsWith("dm-")).map((r: any) => r.active), [false, false]);
  // "turn off the other two": one question with both, each named by its account, posts and words
  api.data.autoreplies.forEach((r: any) => (r.active = true));
  const off = await prepareAutoReplySwitch(ctxOf(api, { now }), { rule_ids: ["dm-every", "dm-one"], on: false });
  assert.equal(off.steps.length, 2);
  assert.match(off.question, /^Pause these 2 auto-replies:\n· "CLONE8" on instagram @clone8test \(every post\)[^\n]+\n· "CLONE8" on instagram @clone8test \(one post "My best clip"\)/);
  assert.equal((await execute(api as any, off, { now, timezone: "America/Los_Angeles" })).text, "Paused all 2.");
});

test("auto-reply replace, review fixes: what it replaces is exact; a failed pause is named; a full plan pauses first and undoes on failure", async () => {
  const { prepareAutoReply } = await import("../src/text-bot/actions.js");
  const api = mockApi(), now = Date.parse("2026-11-26T22:00:00Z");
  const rule = (id: string, extra: any) => ({ id, name: "Keyword CLONE8", account_id: IDS.insta, platform: "instagram", keywords: ["CLONE8"], active: true, post: null, dm_message: "Hey there", comment_reply: "Sent you a DM", ...extra });
  api.data.autoreplies.splice(0, api.data.autoreplies.length, rule("every", {}), rule("onepost", { post: { id: "p9", title: "Clip" } }), rule("more-kw", { keywords: ["CLONE8", "FREE"] }), rule("story", { trigger: "story_reply" }));
  const c = await prepareAutoReply(ctxOf(api, { now }), { account_id: IDS.insta, keywords: ["clone8"], reply: "website is called: Clone8.io", dm: false });
  assert.deepEqual(c.steps.slice(1).map((s) => s.path.split("/").pop()), ["every", "onepost"], "same keywords, comments, any post for a new every-post rule; not the FREE one, not the story one");
  const named = await prepareAutoReply(ctxOf(api, { now }), { account_id: IDS.insta, keywords: ["CLONE8"], reply: "x", dm: false, replace_rule_ids: ["every"] });
  assert.deepEqual(named.steps.slice(1).map((s) => s.path.split("/").pop()), ["every", "onepost"], "naming one never leaves a same-keyword rule answering too");
  const more = await prepareAutoReply(ctxOf(api, { now }), { account_id: IDS.insta, keywords: ["CLONE8"], reply: "x", dm: false, replace_rule_ids: ["more-kw"] });
  assert.deepEqual(more.steps.slice(1).map((s) => s.path.split("/").pop()), ["every", "onepost", "more-kw"], "a named one is added");
  // a pause that fails after the new rule is set: every pause is tried, the one that failed is named
  api.data.patchFails = ["every"];
  const out = await execute(api as any, c, { now, timezone: "America/Los_Angeles" });
  assert.equal(out.ok, false); assert.match(out.text, /^The new auto-reply is on, but this old one could not be paused, so it still answers too:\n· "CLONE8" on instagram @clone8test \(every post\)/);
  assert.equal(api.data.autoreplies.find((r: any) => r.id === "onepost").active, false, "the other pause still went through");
  // the plan is full: the old ones are paused first, then the new one is set
  api.data.patchFails = []; api.data.autoreplies.forEach((r: any) => (r.active = true)); api.data.autoreplies.splice(api.data.autoreplies.findIndex((r: any) => r.id.startsWith("own-")), 1); api.data.autoreplyLimit = 4;
  const full = await prepareAutoReply(ctxOf(api, { now }), { account_id: IDS.insta, keywords: ["CLONE8"], reply: "y", dm: false });
  const out2 = await execute(api as any, full, { now, timezone: "America/Los_Angeles" });
  assert.equal(out2.text, "The auto-reply is on. The old 2 are paused.");
  // ... and if the new one still can't be set, the old ones are turned back on
  api.data.autoreplies.forEach((r: any) => (r.active = true)); api.data.autoreplies.splice(api.data.autoreplies.findIndex((r: any) => r.id.startsWith("own-")), 1); api.data.autoreplyLimit = 1;
  const out3 = await execute(api as any, full, { now, timezone: "America/Los_Angeles" });
  assert.equal(out3.ok, false); assert.match(out3.text, /as they were/);
  assert.ok(api.data.autoreplies.filter((r: any) => ["every", "onepost"].includes(r.id)).every((r: any) => r.active), "turned back on");
});

test("the posts lookup reads as many waiting posts as asked (the first 50, then the next), per account", async () => {
  const { shape } = await import("../src/text-bot/shape.js");
  const posts = Array.from({ length: 371 }, (_, i) => ({ id: `p${i}`, status: "scheduled", schedule_at: new Date(Date.UTC(2026, 10, 29) + i * 3600_000).toISOString(), asset_id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, caption: `c${i}`, platforms: ["instagram"], options: { accounts: [{ platform: "instagram", username: "alexwilltry_" }] } }));
  const first = shape("posts", { posts }, { account: "alexwilltry_", limit: 50 });
  assert.equal(first.waiting.length, 50); assert.equal(first.waiting_matching, 371); assert.equal(first.next_from, 50); assert.equal(first.waiting[49].id, "p49");
  const next = shape("posts", { posts }, { account: "alexwilltry_", limit: 50, from: 50 });
  assert.equal(next.waiting[0].id, "p50");
  assert.equal(shape("posts", { posts }, { limit: 500 }).waiting.length, 50, "50 at most at a time");
  // the whole way to the AI: shaped, links marked, and the page fits whole in what the AI is given for this lookup
  const { markMedia } = await import("../src/text-bot/brain.js");
  const full = posts.map((p) => ({ ...p, caption: "Comment \"Clone8\" and I'll send you the link, it's the easiest way to make money right now", poster_url: "https://example.supabase.co/storage/v1/object/sign/studio-outputs/" + "x".repeat(200), results: [] }));
  const seen = markMedia(shape("posts", { posts: full }, { account: "alexwilltry_", limit: 50, _tz: "America/Los_Angeles", _now: Date.parse("2026-11-29T15:39:00Z") }), []);
  assert.equal(seen.waiting.length, 50, "not cut at 30"); assert.ok(!seen.waiting.some((x: any) => typeof x === "string"));
  assert.ok(JSON.stringify(seen).length < 24_000, `fits: ${JSON.stringify(seen).length}`);
  // a day is the person's own day: 6 PM Pacific on Dec 1 is Dec 2 in UTC
  const late = [{ id: "late", status: "scheduled", schedule_at: "2026-12-02T02:00:00.000Z", platforms: ["instagram"] }];
  assert.equal(shape("posts", { posts: late }, { day: "2026-12-01", _tz: "America/Los_Angeles" }).waiting?.length, 1);
});

test("post times come back in the person's own time (today / tomorrow / the day), never left to convert", async () => {
  const { shape } = await import("../src/text-bot/shape.js");
  const now = Date.parse("2026-11-29T15:39:00Z"); // Sunday 7:39 AM Pacific
  const mk = (iso: string) => ({ id: iso, status: "scheduled", schedule_at: iso, platforms: ["instagram"] });
  const r = shape("posts", { posts: [mk("2026-11-29T18:45:00.000Z"), mk("2026-11-30T16:30:00.000Z"), mk("2026-12-02T23:30:00.000Z")] }, { _tz: "America/Los_Angeles", _now: now });
  assert.deepEqual(r.waiting.map((x: any) => x.local), ["today 10:45 AM", "tomorrow 8:30 AM", "Wed, Dec 2, 3:30 PM"]);
});

test("texted posts go into the account's own Post page project (else its Up next looks empty), and the queued line reads right", async () => {
  const api = mockApi(), now = Date.parse("2026-11-29T16:00:00Z");
  api.data.projects = [{ id: "proj-ig", name: "alexwilltry", account_ids: [IDS.insta] }, { id: "proj-tt", name: "alexwilltry", account_ids: [IDS.tiktok] }, { id: "proj-both", name: "both", account_ids: [IDS.tiktok, IDS.insta] }];
  const p = await preparePost(ctxOf(api, { now, timezone: "America/Los_Angeles" }), { videos: [{ asset_id: IDS.clipA, when: "2026-11-29T12:30:00-08:00" }], account_ids: [IDS.tiktok] });
  assert.equal(p.steps[0].body.project_id, "proj-tt", "the one made for exactly this account");
  assert.match(p.question, /In your "alexwilltry" project on the Post page\./);
  const named = await preparePost(ctxOf(api, { now }), { videos: [{ asset_id: IDS.clipA }], account_ids: [IDS.tiktok], project: "both" });
  assert.equal(named.steps[0].body.project_id, "proj-both");
  api.data.projects = [];
  const none = await preparePost(ctxOf(api, { now }), { videos: [{ asset_id: IDS.clipA }], account_ids: [IDS.tiktok] });
  assert.equal(none.steps[0].body.project_id, undefined);
  // a background send says so in words (it said "null more are being sent")
  const orig = api.act.bind(api);
  (api as any).act = async (c: string, m: any, path: string, b: any) => (path === "/api/studio/social/posts" ? { status: 201, json: { posts: [{ id: "x", status: "scheduled", schedule_at: "2026-11-29T20:30:00Z" }], queued: true } } : orig(c, m, path, b));
  const out = await execute(api as any, p, { now, timezone: "America/Los_Angeles" });
  assert.ok(!/null/.test(out.text), out.text); assert.match(out.text, /in the background/);
});

test("weekly review Nov 30: a caption-only change says the caption was saved, not 'New times'; before 5 AM today/tomorrow carry the date", async () => {
  const { when } = await import("../src/text-bot/actions.js");
  const { shape } = await import("../src/text-bot/shape.js");
  const api = mockApi(), now = Date.parse("2026-11-26T14:00:00Z"), tz = "America/Los_Angeles";
  const mk = (n: number) => ({ ...api.data.posts[0], id: `00000000-0000-4000-8000-00000000009${n}`, caption: `Comment GO ${n}`, schedule_at: "2026-11-27T18:45:00.000Z", updated_at: "u" });
  api.data.posts.push(mk(1), mk(2));
  const caps = await preparePostChange(ctxOf(api, { now, timezone: tz, recentUserText: ['put "GO" in quotes'] }), { post_id: "", changes: [{ post_id: mk(1).id, caption: 'Comment "GO" 1' }, { post_id: mk(2).id, caption: 'Comment "GO" 2' }] } as any);
  const out = await execute(api as any, caps, { now, timezone: tz });
  assert.equal(out.text, "Changed all 2. New captions saved on 2."); assert.ok(!/New times/.test(out.text));
  const one = await preparePostChange(ctxOf(api, { now, timezone: tz }), { post_id: mk(1).id, new_time: "2026-11-26T20:00:00-08:00" });
  assert.equal((await execute(api as any, one, { now, timezone: tz })).text, "Changed. It now goes out today 8:00 PM.");
  // 12:46 AM Friday Nov 27 Pacific: "tomorrow" names Saturday's date; in the afternoon it stays short
  const late = Date.parse("2026-11-27T08:46:00Z");
  assert.equal(when("2026-11-28T18:45:00Z", tz, late), "tomorrow (Sat, Nov 28) 10:45 AM");
  assert.equal(when("2026-11-27T18:45:00Z", tz, late), "today (Fri, Nov 27) 10:45 AM");
  assert.equal(when("2026-11-27T18:45:00Z", tz, now), "tomorrow 10:45 AM");
  const s = shape("posts", { posts: [mk(1)] }, { _tz: tz, _now: late });
  assert.equal(s.waiting[0].local, "today (Fri, Nov 27) 10:45 AM");
  assert.equal(shape("posts", { posts: [mk(1)] }, { _tz: tz, _now: now }).waiting[0].local, "tomorrow 10:45 AM");
});

test("weekly review Nov 30: the instructions count waiting posts from the lookup's total and give the pricing link when there is no plan", () => {
  assert.match(SYSTEM, /waiting_matching \(or waiting_total\), never by counting/);
  assert.match(SYSTEM, /https:\/\/app\.clone8\.io\/#studio\/pricing/);
});

test("owner's Nov 30 chat: YEA is a yes; a whole schedule respaced in one question; moves don't block each other; a too-big video gets a link; posts 'now' say so", async () => {
  for (const w of ["YEA", "yea", "Yup", "sure", "go ahead", "do it", "proceed", "yes please", "LIST, YEA"]) assert.equal(classify(w).kind, "yes", w);
  for (const w of ["ok", "yes go to tiktok", "sure thing, but first", "send it", "lets go", "let's go!"]) assert.equal(classify(w).kind, "text", w);
  const { prepareRespace } = await import("../src/text-bot/actions.js");
  const api = mockApi(), now = Date.parse("2026-12-01T05:00:00Z"); // Nov 30, 9 PM Pacific
  const acc = { id: IDS.insta, platform: "instagram", username: "clone8test" };
  // 40 waiting posts, ~12 a day from tomorrow 7:54 AM, plus one tonight (stays) and one shared with TikTok (stays)
  const base = { job_id: null, output_key: null, asset_id: IDS.clipA, platforms: ["instagram"], status: "scheduled", results: [], error: null, updated_at: "u" };
  api.data.posts.splice(0, api.data.posts.length,
    { ...base, id: "00000000-0000-4000-8000-000000000900", caption: "tonight", schedule_at: "2026-12-01T06:30:00.000Z", options: { accounts: [acc] } },
    { ...base, id: "00000000-0000-4000-8000-000000000901", caption: "shared", schedule_at: "2026-12-01T17:00:00.000Z", options: { accounts: [acc, { id: IDS.tiktok, platform: "tiktok", username: "clone8test" }] } },
    ...Array.from({ length: 40 }, (_, i) => ({ ...base, id: `00000000-0000-4000-8000-000000001${String(i).padStart(3, "0")}`, caption: `Clip ${i + 1}`, schedule_at: new Date(Date.parse("2026-12-01T15:54:00Z") + i * 3_600_000).toISOString(), options: { accounts: [acc] } })));
  const p = await prepareRespace(ctxOf(api, { now, timezone: "America/Los_Angeles" }), { account_id: IDS.insta, times: ["08:00", "11:40", "15:20", "19:00"] });
  assert.equal(p.steps.length, 1); assert.equal(p.steps[0].body.moves.length, 40); assert.equal(p.posts, 40);
  assert.match(p.question, /^Respace instagram @clone8test's 40 waiting posts: 4 a day at 8:00 AM, 11:40 AM, 3:20 PM, 7:00 PM, same order and captions, from tomorrow 8:00 AM to Thu, Dec 10 7:00 PM\./);
  assert.match(p.question, /1 that also go to other accounts stay where they are/);
  assert.ok(p.question.endsWith("Reply YES to go ahead, or NO."));
  assert.match(String(p.meta?.full), /^Every post \(40\):/);
  // in order, 4 a day, and every move names the others moving with it (so they don't collide with old times)
  const mv = p.steps[0].body.moves;
  // the shared post at 9 AM stays, so the 8:00 slot tomorrow is skipped (within 30 minutes of it? no: 60) and kept
  assert.equal(mv[0].schedule_at, "2026-12-01T16:00:00.000Z"); assert.equal(mv[4].schedule_at, "2026-12-02T16:00:00.000Z");
  // tonight's post stayed out of it
  assert.ok(!mv.some((m: any) => m.id.endsWith("000000000900")));
  // a slot right next to a post that stays is skipped, not refused
  api.data.posts.find((x: any) => x.caption === "shared").schedule_at = "2026-12-01T19:50:00.000Z"; // 11:50 AM, next to 11:40
  const p2 = await prepareRespace(ctxOf(api, { now, timezone: "America/Los_Angeles" }), { account_id: IDS.insta, times: ["08:00", "11:40", "15:20", "19:00"] });
  assert.ok(!p2.steps[0].body.moves.some((m: any) => m.schedule_at === "2026-12-01T19:40:00.000Z")); assert.equal(p2.steps[0].body.moves[1].schedule_at, "2026-12-01T23:20:00.000Z");
  // far-east time zones start on the day asked
  const p3 = await prepareRespace(ctxOf(api, { now, timezone: "Pacific/Auckland" }), { account_id: IDS.insta, times: ["08:00"], start_day: "2026-12-03" });
  assert.equal(new Intl.DateTimeFormat("en-CA", { timeZone: "Pacific/Auckland" }).format(new Date(p3.steps[0].body.moves[0].schedule_at)), "2026-12-03");
  // more than 15 a day on one account: refused before the YES
  await assert.rejects(prepareRespace(ctxOf(api, { now }), { account_id: IDS.insta, times: Array.from({ length: 16 }, (_, i) => `${String(6 + i).padStart(2, "0")}:00`) }), /at most 15/);
  // the times must be 30 minutes apart
  await assert.rejects(prepareRespace(ctxOf(api, { now }), { account_id: IDS.insta, times: ["08:00", "08:10"] }), /30 minutes/);
  // a move landing next to a post that stays: refused before the YES, with both times
  await assert.rejects(preparePostChange(ctxOf(api, { now, timezone: "America/Los_Angeles" }), { post_id: "", changes: [{ post_id: "00000000-0000-4000-8000-000000001000", new_time: "2026-12-01T09:10:00-08:00" }] } as any), /within 30 minutes of another post/);
  // posts asked for now: said as now, then the later one
  const posted = await preparePost(ctxOf(api, { now }), { videos: [{ asset_id: IDS.clipA }, { asset_id: IDS.clipB }], account_ids: [IDS.tiktok], when: "now" });
  const orig = api.act.bind(api);
  (api as any).act = async (c: string, m: any, path: string, b: any) => (path === "/api/studio/social/posts" ? { status: 201, json: { posts: [{ id: "a", status: "sending", schedule_at: null }, { id: "b", status: "scheduled", schedule_at: new Date(now + 30 * 60_000).toISOString() }] } } : orig(c, m, path, b));
  const out = await execute(api as any, posted, { now, timezone: "America/Los_Angeles" });
  assert.match(out.text, /^1 going out now .*Then today 9:30 PM, keeping 30 minutes between posts on one account\./);
});

test("a customer's Nov 30 chat: a run still being made is found; TikTok short links are followed; sound links are named", async () => {
  // a real In This Town job: options.story.style "blocky", no "town" in the topic
  const jobs = [
    { id: "00000000-0000-4000-8000-0000000000aa", tool: "kage_motion", status: "running", created_at: "2026-11-30T01:04:00Z", credits_reserved: 398, options: { brief: "A dog who runs the bakery", story: { style: "blocky", topic: "A dog who runs the bakery" } }, progress: { stage: "deliver", note: "Saving the film", title: "The Bakery Dog" } },
    { id: "00000000-0000-4000-8000-0000000000bb", tool: "swap", status: "failed", created_at: "2026-11-30T00:04:00Z", credits_reserved: 86, credits_charged: 0, error_code: "recast_balance", options: {} },
    { id: "00000000-0000-4000-8000-0000000000cc", tool: "kage_motion", status: "done", created_at: "2026-11-29T01:04:00Z", finished_at: "2026-11-29T01:30:00Z", credits_charged: 398, options: { story: { style: "blocky", topic: "Lighthouse keeper" } }, outputs: [{ key: "u/x/1.mp4", kind: "video", title: "The Keeper" }] },
  ];
  const cards = buildCards({ jobs, assets: [], collections: [], posts: [], accounts: [] });
  const run = cards.find((c) => c.ref === "r:00000000-0000-4000-8000-0000000000aa")!;
  assert.equal(run.type, "run"); assert.equal(run.title, "The Bakery Dog");
  assert.match(run.line, /^In This Town · being made \(Saving the film\) · 398 credits$/);
  assert.equal(find(cards, "my in this town", {})[0]?.ref, "r:00000000-0000-4000-8000-0000000000aa", "found by the feature's name, not by words in the topic");
  assert.ok(find(cards, "in this town", {}).some((c) => c.ref === "r:00000000-0000-4000-8000-0000000000cc"), "a finished In This Town film too");
  assert.ok(history(cards, { type: "result" }).some((c) => c.type === "run"), "type result includes runs being made");
  const failed = cards.find((c) => c.ref === "r:00000000-0000-4000-8000-0000000000bb")!;
  assert.match(failed.line, /failed, credits returned$/); assert.doesNotMatch(failed.line + failed.text, /recast|86/, "no internal code, no lost-credits number");
  const { expandTikTok, isTikTokSound } = await import("../src/tiktok-link.js");
  const to = (loc: string): any => async () => new Response(null, { status: 301, headers: { location: loc } });
  assert.equal(await expandTikTok("https://www.tiktok.com/t/ZP95JVjNWDre5-Xb1Pp/", to("https://www.tiktok.com/@clipssupply/video/7442123456789012345/extra?_r=1")), "https://www.tiktok.com/@clipssupply/video/7442123456789012345");
  assert.equal(await expandTikTok("https://vm.tiktok.com/ZMabc/", to("https://m.tiktok.com/v/7442123456789012345.html?u=1")), "https://www.tiktok.com/@_/video/7442123456789012345");
  const sound = await expandTikTok("https://www.tiktok.com/t/ZP95JVqJPTcTo-TLvzq/", to("https://www.tiktok.com/music/suara-asli-7566034101640203029?is_from_webapp=1"));
  assert.ok(isTikTokSound(sound), sound);
  assert.equal(await expandTikTok("https://www.tiktok.com/@a/video/123", to("x")), "https://www.tiktok.com/@a/video/123", "a full link as is");
  assert.equal(await expandTikTok("https://www.tiktok.com/t/abc/", async () => { throw new Error("down"); }), "https://www.tiktok.com/t/abc/", "the link as given when it can't be followed");
  assert.equal(await expandTikTok("https://www.tiktok.com/t/abc/", to("https://evil.example/x")), "https://www.tiktok.com/t/abc/", "never off TikTok");
  assert.equal(await expandTikTok("https://www.tiktok.com/t/abc/", to("https://www.tiktok.com/login")), "https://www.tiktok.com/t/abc/", "a login page: the link as given");
});
