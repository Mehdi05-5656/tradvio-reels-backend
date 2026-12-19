import test from "node:test";
import assert from "node:assert/strict";
import { QUESTIONS, sanitizeAnswers, profileLines, profileSuggestions, managedFit, signupInsights, partialRecord, finishedRecord } from "../src/studio-onboarding.js";

test("answers are kept only when the question and the answer exist", () => {
  const out = sanitizeAnswers({
    version: 2, role: "business", sells: "app", team: "evil<script>", goals: ["ads", "publish", "ads", "hack"], goal: "publish",
    niche: ["money", "tech", "food", "travel"], platforms: "tiktok", accounts: "2_5", first_make: "  Make a UGC ad\u0000 for my app  ",
    skipped_at: "stack", unknown: "x", attribution: { utm_source: "tiktok", landing: "/#signup", ref: "google.com", evil: "x", utm_campaign: "<b>launch</b>" },
  });
  assert.deepEqual(out, {
    role: "business", sells: "app", goals: ["ads", "publish"], goal: "publish", niche: ["money", "tech", "food"], platforms: ["tiktok"], accounts: "2_5",
    first_make: "Make a UGC ad for my app", version: 2, skipped_at: "stack", attribution: { utm_source: "tiktok", utm_campaign: "blaunch/b", ref: "google.com", landing: "/#signup" },
  });
});

test("a first goal that is not among the goals is not kept; one goal is the first goal", () => {
  assert.equal(sanitizeAnswers({ goals: ["ads"], goal: "managed" }).goal, "ads");
  assert.equal(sanitizeAnswers({ goals: ["ads", "trends"], goal: "managed" }).goal, undefined);
});

test("first-version answers still save", () => {
  assert.deepEqual(sanitizeAnswers({ intent: "blueprint", source: ["podcast", "clipping"], library: "100_500", accounts: "gt20" }), { intent: "blueprint", source: ["podcast", "clipping"], library: "100_500", accounts: "gt20" });
});

test("every question has answers that read in a sentence, with ids the dashboard can store", () => {
  for (const [k, spec] of Object.entries(QUESTIONS)) {
    if (k === "goal") continue;
    assert.ok(Object.keys(spec.values).length >= (k === "shop" || k === "track" ? 2 : 4), k);
    for (const [id, text] of Object.entries(spec.values)) { assert.match(id, /^[a-z0-9_]+$/); assert.ok(text.length > 0, `${k}.${id}`); }
  }
});

test("the assistant reads who they are, what they want, their size, their problem and their first idea", () => {
  const lines = profileLines({ role: "agency", clients: "4_10", niche: ["fitness"], goals: ["network", "publish"], goal: "network", platforms: ["tiktok", "instagram"], accounts: "21_100", posts_now: "30_100", posts_goal: "500_2000", library: "100_500", blocker: "flagged", tools: ["capcut", "none"], first_make: "Ten originals of my best gym clip" });
  assert.deepEqual(lines, [
    "They are a marketing or ad agency making content and ads for clients (4 to 10 clients; about fitness and health).",
    "Wants: running a page network without duplicate files (Blueprint); posting, scheduling and tracking everything (Publish, Performance). First priority: running a page network without duplicate files (Blueprint).",
    "Posts on: TikTok, Instagram, 21 to 100 accounts.",
    "Volume: 1 to 3 a day today, wants dozens a day; has 100 to 500 finished videos.",
    "Biggest problem: reposts getting flagged as unoriginal.",
    "Uses today: CapCut.",
    "First thing they said they want to make: \"Ten originals of my best gym clip\"",
  ]);
  assert.deepEqual(profileLines({ intent: "recast" }), ["Came for: recast."]);
  assert.deepEqual(profileLines(null), []);
});

test("chat suggestions start with their own words, then their goals", () => {
  const s = profileSuggestions({ first_make: "A UGC ad for my protein app with a gym character", goal: "ads", goals: ["ads", "character"], sells: "app", niche: ["fitness"] });
  assert.equal(s.length, 3);
  assert.equal(s[0].prompt, "A UGC ad for my protein app with a gym character");
  assert.ok(s[0].label.length <= 48);
  assert.equal(s[1].prompt, "Make a 15-second UGC ad for my app.");
  assert.equal(s[2].prompt, "Create a character for my fitness videos.");
  assert.deepEqual(profileSuggestions({}), []);
});

test("managed fit mirrors the dashboard", () => {
  assert.equal(managedFit({ goals: ["managed"] }), "asked for it");
  assert.equal(managedFit({ role: "agency", clients: "gt30" }), "agency with 11+ clients");
  assert.equal(managedFit({ accounts: "6_20", spend: "500_2000" }), "many accounts at volume");
  assert.equal(managedFit({ accounts: "2_5", posts_goal: "30_100" }), null);
});

test("who is signing up: counts per answer, paying alongside, sources and first ideas", () => {
  const t = (o: any, status = "none") => ({ onboarding: { completed_at: "2026-10-31T00:00:00Z", ...o }, status });
  const s = signupInsights([
    t({ version: 2, role: "creator", goal: "faceless", goals: ["faceless", "trends"], heard: "tiktok", attribution: { utm_source: "tiktok" }, first_make: "a" }, "active"),
    t({ version: 2, role: "creator", goal: "trends", goals: ["trends"], heard: "friend", skipped_at: "stack" }),
    t({ version: 2, role: "agency", goal: "network", goals: ["network"], attribution: { ref: "google.com" } }, "trialing"),
    t({ intent: "blueprint" }),
    { onboarding: {}, status: "none" },
  ]);
  assert.equal(s.answered, 4); assert.equal(s.version2, 3); assert.equal(s.skipped, 1);
  assert.deepEqual(s.by.role.map((r) => [r.id, r.n, r.paying]), [["creator", 2, 1], ["agency", 1, 1]]);
  assert.deepEqual(s.by.goals.map((r) => [r.id, r.n]), [["trends", 2], ["faceless", 1], ["network", 1]]);
  assert.equal(s.by.goal[0].label, "running a faceless channel", "labels drop the tool in brackets");
  assert.deepEqual(s.sources, [{ source: "google.com", n: 1 }, { source: "tiktok", n: 1 }]);
  assert.deepEqual(s.first_makes, ["a"]);
});

test("today's roles, blockers and sources are kept", () => {
  assert.deepEqual(sanitizeAnswers({ role: "clipper", blocker: "monetize", heard: "discord" }), { role: "clipper", blocker: "monetize", heard: "discord" });
  for (const r of ["ugc", "ai_influencer", "pages", "agency"]) assert.equal(sanitizeAnswers({ role: r }).role, r);
});

// ---- version 3 (Nov 10 2026): the same five screens, re-worded for what Clone8 does now ----
// The same lists are in the dashboard's tests/onboarding.test.ts: an id on one side only is dropped from the save.
const V3 = {
  role: ["personal_brand", "creator", "clipper", "yt_automation", "pages", "ugc", "ai_influencer", "business", "agency", "exploring"],
  goals: ["clips", "stories", "films", "captions", "multiply", "remake", "swap", "character", "trends", "ads", "earn", "publish", "managed", "other"],
  platforms: ["tiktok", "instagram", "youtube", "facebook", "x", "linkedin", "threads", "snapchat", "none"],
  accounts: ["one", "2_5", "6_20", "21_100", "gt100"],
  posts_goal: ["lt30", "30_100", "100_500", "500_2000", "gt2000"],
  blocker: ["volume", "filming", "ideas", "camera", "views", "monetize", "flagged", "accounts", "cost", "quality"],
  heard: ["tiktok", "instagram", "youtube", "x", "discord", "reddit", "ai", "google", "creator", "friend", "ad", "other"],
};
test("version 3: every answer the dashboard can send is kept", () => {
  for (const [k, ids] of Object.entries(V3)) for (const id of ids) assert.ok(QUESTIONS[k].values[id], `${k}.${id} is known`);
  const all = { version: 3, role: "yt_automation", goals: V3.goals, goal: "films", goal_other: "Dub my videos into Spanish", platforms: ["youtube", "tiktok"], accounts: "2_5", posts_goal: "30_100", blocker: "ideas", heard: "ad" };
  assert.deepEqual(sanitizeAnswers(all), all);
});
test("answers from before version 3 are still read and counted", () => {
  assert.deepEqual(sanitizeAnswers({ version: 2, goals: ["network", "faceless", "generate", "analytics"] }).goals, ["network", "faceless", "generate", "analytics"]);
  const s = signupInsights([
    { onboarding: { completed_at: "2026-11-01T00:00:00Z", version: 2, role: "clipper", goal: "multiply", goals: ["multiply"] }, status: "active" },
    { onboarding: { completed_at: "2026-11-11T00:00:00Z", version: 3, role: "clipper", goal: "clips", goals: ["clips", "captions"] }, status: "none" },
  ]);
  assert.equal(s.answered, 2); assert.equal(s.version2, 2, "both are on the newer questions"); assert.equal(s.current, 0, "today's questions are version 4 or 5");
  assert.deepEqual(s.by.goal.map((r) => r.id).sort(), ["clips", "multiply"]);
  assert.equal(s.by.goal.find((r) => r.id === "clips")!.label, "clipping long videos into shorts");
});
test("the assistant and chat read the new goals", () => {
  assert.deepEqual(profileLines({ role: "yt_automation", goals: ["films", "stories"], goal: "films", blocker: "ideas" }), [
    "They are running faceless YouTube channels (YouTube automation).",
    "Wants: running a faceless YouTube channel with long films (Films); making faceless shorts from an idea (Stories). First priority: running a faceless YouTube channel with long films (Films).",
    "Biggest problem: running out of ideas to post.",
  ]);
  assert.deepEqual(profileSuggestions({ version: 3, goal: "clips", goals: ["clips", "captions", "ads"] }).map((x) => x.prompt), ["Clip my latest long video into shorts.", "Add animated captions to my newest video.", "Make a short motion-graphics ad for my product."]);
});
test("part-way saves: kept with the screen they stopped on, never marked done, never over a finished record", () => {
  const first = partialRecord(null, { version: 3, role: "clipper", evil: "x" }, "role", "2026-11-10T10:00:00Z")!;
  assert.deepEqual(first, { version: 3, role: "clipper", started_at: "2026-11-10T10:00:00Z", stopped_at: "role", progress_at: "2026-11-10T10:00:00Z" });
  const second = partialRecord(first, { version: 3, role: "clipper", goals: ["clips"], goal: "clips" }, "goals", "2026-11-10T10:01:00Z")!;
  assert.equal(second.started_at, "2026-11-10T10:00:00Z", "the start is kept"); assert.equal(second.stopped_at, "goals"); assert.equal(second.completed_at, undefined);
  assert.equal(partialRecord({ completed_at: "2026-11-01T00:00:00Z", role: "creator" }, { role: "clipper" }, "role"), null, "finished answers are left alone");
  assert.equal(partialRecord(null, { role: "clipper" }, "nonsense"), null);
  const done = finishedRecord(second, { version: 3, role: "clipper", goals: ["clips"], goal: "clips", heard: "tiktok" }, "2026-11-10T10:03:00Z");
  assert.deepEqual(done, { role: "clipper", goals: ["clips"], goal: "clips", heard: "tiktok", version: 3, started_at: "2026-11-10T10:00:00Z", completed_at: "2026-11-10T10:03:00Z" });
});
test("who started and did not finish, by the screen they stopped on", () => {
  const s = signupInsights([
    { onboarding: { started_at: "a", stopped_at: "goals", role: "clipper" } }, { onboarding: { started_at: "b", stopped_at: "goals" } }, { onboarding: { started_at: "c", stopped_at: "channels" } },
    { onboarding: { started_at: "d", completed_at: "e", role: "creator", version: 3 } }, { onboarding: {} },
  ]);
  assert.equal(s.unfinished, 3); assert.equal(s.answered, 1);
  assert.deepEqual(s.stopped, [{ id: "goals", label: "What they want to do", n: 2 }, { id: "channels", label: "Where they post", n: 1 }]);
  assert.deepEqual(s.by.role.map((r) => r.id), ["creator"], "unfinished answers are not counted as answers");
});

test('"Other" on the goals screen: kept with its words, dropped without them', () => {
  assert.deepEqual(sanitizeAnswers({ goals: ["clips", "other"], goal: "clips", goal_other: "  Dub my videos\u0000 into Spanish " }), { goals: ["clips", "other"], goal: "clips", goal_other: "Dub my videos into Spanish" });
  assert.deepEqual(sanitizeAnswers({ goals: ["clips", "other"], goal: "other", goal_other: "ab" }), { goals: ["clips"], goal: "clips" }, "under three characters is not an answer");
  assert.deepEqual(sanitizeAnswers({ goals: ["other"], goal: "other" }), {}, "Other alone with no words saves nothing");
  assert.deepEqual(sanitizeAnswers({ goals: ["clips"], goal: "clips", goal_other: "left over" }), { goals: ["clips"], goal: "clips" }, "words without Other are dropped");
  assert.equal(sanitizeAnswers({ goals: ["other"], goal_other: "x".repeat(400) }).goal_other.length, 160);
  assert.ok(profileLines({ goals: ["other"], goal: "other", goal_other: "Dub my videos" }).includes('In their own words, they are here to: "Dub my videos"'));
  const s = signupInsights([{ onboarding: { completed_at: "2026-11-11T00:00:00Z", version: 3, goals: ["other"], goal: "other", goal_other: "Dub my videos" } }]);
  assert.deepEqual(s.goal_others, ["Dub my videos"]); assert.equal(s.by.goal[0].label, "something else");
});

test("version 4: the tools named under a goal, Editing Studios' edits and TikTok Shop's role are kept, and only with their chip", () => {
  const a = sanitizeAnswers({ version: 4, role: "creator", goals: ["faceless", "edit", "sell"], goal: "faceless", wants: ["films", "town", "ai_edit", "shop", "nonsense"], edits: ["relight", "angle", "x"], shop: "affiliate" });
  assert.equal(a.version, 4);
  assert.deepEqual(a.goals, ["faceless", "edit", "sell"]);
  assert.deepEqual(a.wants, ["films", "town", "ai_edit", "shop"], "an unknown chip is dropped");
  assert.deepEqual(a.edits, ["relight", "angle"]);
  assert.equal(a.shop, "affiliate");
  const b = sanitizeAnswers({ version: 4, goals: ["edit"], wants: ["captions"], edits: ["relight"], shop: "seller" });
  assert.equal(b.edits, undefined, "edits only with Edit with AI");
  assert.equal(b.shop, undefined, "seller or affiliate only with the TikTok Shop chip");
  const lines = profileLines(a);
  assert.ok(lines.some((l) => l.startsWith("Tools they named: long YouTube videos (Films); Roblox-style town stories (In This Town)") && l.includes("relight, change the angle") && l.includes("a TikTok Shop affiliate creator")), lines.join("\n"));
});

test("a home tap is kept only when it is well formed", async () => {
  const { recordHomePick } = await import("../src/studio-events.js");
  const u = "11111111-1111-4111-8111-111111111111";
  assert.equal(recordHomePick(u, { place: "slide", pos: 1, page: "films", named: true, goal: "faceless" }), true);
  assert.equal(recordHomePick(u, { place: "banner", pos: 1, page: "films" }), false, "an unknown slot");
  assert.equal(recordHomePick(u, { place: "card", pos: 0, page: "films" }), false, "positions start at 1");
  assert.equal(recordHomePick(u, { place: "card", pos: 2, page: "../x" }), false, "a page name is checked");
});

test("version 5: a business's answers are kept, and read to the assistant", () => {
  const a = sanitizeAnswers({ version: 5, track: "business", role: "marketing_team", goals: ["b_ads", "b_footage"], goal: "b_ads", wants: ["motion_ads", "ai_edit"], edits: ["relight"],
    team: "11_50", ad_spend: "5k_50k", blocker: "b_variations", interest: ["api", "approvals", "nope"], platforms: ["tiktok"], heard: "google" });
  assert.equal(a.version, 5); assert.equal(a.track, "business"); assert.equal(a.role, "marketing_team"); assert.deepEqual(a.goals, ["b_ads", "b_footage"]);
  assert.deepEqual(a.wants, ["motion_ads", "ai_edit"]); assert.deepEqual(a.edits, ["relight"]); assert.equal(a.team, "11_50"); assert.equal(a.ad_spend, "5k_50k");
  assert.equal(a.blocker, "b_variations"); assert.deepEqual(a.interest, ["api", "approvals"], "an unknown interest is dropped");
  const lines = profileLines(a).join(" ");
  assert.match(lines, /in-house marketing team/); assert.match(lines, /Ad spend: \$5k to \$50k/); assert.match(lines, /not built yet; never promise a date/);
  assert.equal(sanitizeAnswers({ track: "admin" }).track, undefined);
});

test("version 5: the admin totals count the business answers and the tools named", () => {
  const s = signupInsights([
    { onboarding: { completed_at: "2026-12-03T00:00:00Z", version: 5, track: "business", role: "agency", goals: ["b_ads"], goal: "b_ads", wants: ["motion_ads"], team: "2_10", clients: "4_10", ad_spend: "lt5k", blocker: "b_shoots", interest: ["api", "seats"] }, status: "active" },
    { onboarding: { completed_at: "2026-12-03T00:00:00Z", version: 5, track: "creator", role: "creator", goals: ["faceless"], goal: "faceless", wants: ["stories"], blocker: "volume" }, status: "none" },
  ]);
  assert.equal(s.current, 2);
  assert.deepEqual(s.by.track.map((r) => [r.id, r.n, r.paying]).sort(), [["business", 1, 1], ["creator", 1, 0]]);
  for (const k of ["team", "clients", "ad_spend", "interest", "wants"]) assert.ok(s.by[k]?.length, k);
  assert.equal(s.by.goal.find((r) => r.id === "b_ads")!.label, "video ads and creative tests");
  assert.equal(s.by.blocker.find((r) => r.id === "b_shoots")!.label, "shoots cost too much");
  assert.equal(s.by.role.find((r) => r.id === "agency")!.label, "a marketing or ad agency making content and ads for clients");
});

// ---- version 6 (Dec 18 2026): three screens; came_for, the seven roles, heard with heard_video ----
test("version 6: the feature they came for, the account they saw, and the version-4 way of saying it are kept", () => {
  const out = sanitizeAnswers({ version: 6, track: "creator", came_for: "sekai", role: "creator", heard: "tiktok", heard_video: "  @clone8.anime  ", goals: ["ai"], goal: "ai", attribution: { ref: "google.com" } });
  assert.equal(out.version, 6); assert.equal(out.came_for, "sekai"); assert.equal(out.heard_video, "@clone8.anime"); assert.deepEqual(out.goals, ["ai"]);
  assert.equal(sanitizeAnswers({ came_for: "not-a-feature" }).came_for, undefined, "an unknown feature is dropped");
  for (const id of ["clipping", "sekai", "town", "faceless", "cartoon", "shorts", "motivation", "films", "shop", "commercial", "trendjack", "influencer", "edit", "create", "other"]) assert.ok(QUESTIONS.came_for.values[id], id);
  for (const id of ["clipper", "creator", "yt_automation", "ai_influencer", "business", "agency", "exploring"]) assert.ok(QUESTIONS.role.values[id], id);
});
test("version 6: a sign-up stopped on the first screen is counted on it", () => {
  const rec = partialRecord(null, { came_for: "town" }, "came_for", "2026-12-18T00:00:00.000Z");
  assert.equal(rec?.stopped_at, "came_for");
});
test("version 6: the admin totals count the feature, the feature by source, and the accounts named", () => {
  const done = (o: any, status = "inactive") => ({ onboarding: { ...o, completed_at: "2026-12-18" }, status });
  const s = signupInsights([done({ came_for: "sekai", heard: "tiktok", heard_video: "@clone8" }, "active"), done({ came_for: "sekai", heard: "tiktok", heard_video: "clone8 " }), done({ came_for: "town", heard: "instagram" })]);
  assert.deepEqual(s.by.came_for.map((r: any) => [r.id, r.n, r.paying]), [["sekai", 2, 1], ["town", 1, 0]]);
  assert.deepEqual(s.came_by_heard.map((r: any) => [r.came_for, r.heard, r.n]), [["sekai", "tiktok", 2], ["town", "instagram", 1]]);
  assert.equal(s.heard_videos[0].n, 2, "@clone8 and clone8 count together");
  assert.ok(profileLines({ came_for: "commercial", role: "business" }).some((l) => l.includes("Commercial Studio")));
  assert.equal(profileSuggestions({ came_for: "sekai" })[0].label, "An anime episode from my idea");
});
