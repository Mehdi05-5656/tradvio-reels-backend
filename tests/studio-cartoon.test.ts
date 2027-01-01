import test from "node:test";
import assert from "node:assert/strict";
import { CARTOON_LIMITS, CAST_ENDPOINT, addDrawnMember, addOwnMember, cartoonConfig, cartoonEnabled, cartoonOpen, episodesOf, forgetIdeas, memberDescribe, memberName, nextIdeas, openEpisode, placed, quoteCast, readShow, runCastJob, sceneOf, showLook, showName, storyOf, warmScene, joinWay, makeVoice, pickVoice, forgetVoices } from "../src/studio-cartoon.js";
import { writeFile } from "node:fs/promises";
import { SHORTS_ENDPOINT, quoteShorts, runShortsJob } from "../src/studio-shorts-run.js";
import { castLine, checkFrames, checkInput, checkPlan, engineRequest, forgetScreens, joinLine, linesVerdict, talkLine, videoPrompt, writerMessage, type ShortsInput, type ShortsPlan } from "../src/studio-shorts.js";
import { forgetLooks } from "../src/studio-shorts-own.js";
import { RecastError } from "../src/studio-recast.js";
import { length, mainTrack } from "../src/composition.js";

const PLANS = [{ id: "starter", credits: 1000, monthly_usd: 29, annual_usd_per_month: 24 }, { id: "studio", credits: 10000, monthly_usd: 199, annual_usd_per_month: 166 }] as any;
const ENV = { STUDIO_SHORTS_ENABLED: "true", STUDIO_SHORTS_OPEN: "true", STUDIO_CARTOON_ENABLED: "true", HIGGSFIELD_API_KEY: "h", ANTHROPIC_API_KEY: "a", FAL_KEY: "f" };
const U = "u1", SHOW = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", EP1 = "e1111111-1111-4111-8111-111111111111", EP2 = "e2222222-2222-4222-8222-222222222222";
const FOX = "11111111-1111-4111-8111-111111111111", PIP = "22222222-2222-4222-8222-222222222222", OWL = "33333333-3333-4333-8333-333333333333";
const member = (id: string, name: string, describe: string, asset_id: string, extra: any = {}) => ({ id, name, describe, asset_id, drawn: true, job_id: null, added_at: "2026-12-10T00:00:00Z", ...extra });
const CAST = [member("m-fox", "Finn", "a small orange fox cub with a red scarf", FOX), member("m-pip", "Pip", "a round blue penguin chick with a green bobble hat", PIP)];
const show = (extra: any = {}) => ({ id: SHOW, user_id: U, name: "Snow Pals", look: "animated_story", cast: CAST, state: "live", created_at: "2026-12-10T00:00:00Z", updated_at: "2026-12-10T00:00:00Z", ...extra });
const picture = (id: string, extra: any = {}) => ({ id, user_id: U, kind: "image", status: "ready", object_key: `${U}/${id}.jpg`, bytes: 300_000, name: `${id.slice(0, 4)}.jpg`, probe: {}, ...extra });
const film = (id: string, extra: any = {}) => ({ id, user_id: U, kind: "video", status: "ready", object_key: `${U}/${id}.mp4`, bytes: 9_000_000, name: `${id.slice(0, 4)}.mp4`, probe: { duration: 10 }, ...extra });
const scene = (id: string, episode: string, n: number, at: string, o: any = {}) => ({ id, user_id: U, status: o.status ?? "done", created_at: at,
  options: { endpoint: "clone8/shorts", shorts: { format: "animated_story", idea: "x", seconds: 10, show: { id: SHOW, name: "Snow Pals", episode, scene: n }, cast: [{ id: "m-fox", name: "Finn", describe: CAST[0].describe, asset_id: FOX }] } },
  progress: { plan: { title: o.title ?? `Title ${id}`, caption: o.caption ?? `Caption ${id}` }, note: "Filming your Short" },
  outputs: (o.status ?? "done") === "done" ? [{ index: 1, key: `${U}/${id}/t/1.mp4`, poster_key: `${U}/${id}/t/1.jpg`, kind: "video", duration: 10.03, title: o.title ?? `Title ${id}`, caption: o.caption ?? `Caption ${id}`, ...(o.asset_id ? { asset_id: o.asset_id } : {}) }] : [] });

/** A small database: tables as lists, the filters this feature uses (eq, in, also on a JSON path), insert, update, and
 *  the two buckets. */
function db(tables: Record<string, any[]>) {
  const files = new Map<string, Buffer>(), completes: any[] = [];
  const at = (row: any, path: string) => { let v = row; for (const k of path.split(/->>?/)) v = v?.[k]; return v; };
  const sb: any = {
    from: (t: string) => {
      const rows = (tables[t] ??= []);
      const q: any = { _w: [] as Array<(r: any) => boolean>, _op: "select", _set: null as any, _ins: null as any, _n: 0 as number,
        select() { return q; }, order() { return q; }, limit(n: number) { q._n = n; return q; },
        eq(k: string, v: any) { q._w.push((r: any) => String(at(r, k)) === String(v)); return q; },
        in(k: string, v: any[]) { q._w.push((r: any) => v.map(String).includes(String(at(r, k)))); return q; },
        insert(v: any) { q._op = "insert"; q._ins = v; return q; },
        update(v: any) { q._op = "update"; q._set = v; return q; },
        _run() {
          if (q._op === "insert") { const made = (Array.isArray(q._ins) ? q._ins : [q._ins]).map((v: any) => ({ id: v.id ?? `new-${t}-${rows.length + 1}`, state: "live", created_at: "2026-12-10T01:00:00Z", updated_at: "2026-12-10T01:00:00Z", composition_rev: 0, ...v })); rows.push(...made); return made; }
          const hit = rows.filter((r) => q._w.every((w: any) => w(r)));
          if (q._op === "update") { for (const r of hit) Object.assign(r, q._set); return hit; }
          return q._n ? hit.slice(0, q._n) : hit;
        },
        maybeSingle: async () => ({ data: q._run()[0] ?? null, error: null }),
        then(ok: any, no: any) { return Promise.resolve({ data: q._run(), error: null }).then(ok, no); } };
      return q;
    },
    storage: { from: (b: string) => ({
      upload: async (k: string, buf: Buffer) => { files.set(`${b}/${k}`, Buffer.from(buf)); return { error: null }; },
      download: async (k: string) => ({ data: files.has(`${b}/${k}`) ? new Blob([files.get(`${b}/${k}`)!]) : null, error: files.has(`${b}/${k}`) ? null : { message: "missing" } }),
      createSignedUrl: async (k: string) => ({ data: { signedUrl: `https://signed/${b}/${k}` }, error: null }),
    }) },
    rpc: async (name: string, args: any) => { if (name === "studio_complete") completes.push(args); return { data: true, error: null }; },
  };
  return { sb, tables, files, completes };
}
/** Claude: the look at pictures, and the screen. Keeps what it was sent. */
function claude(o: { pictures?: any; screen?: any } = {}) {
  const asked: any[] = [];
  const f: any = async (_u: string, init: any) => {
    const b = JSON.parse(init.body); asked.push(b);
    const pictures = Array.isArray(b.messages[0].content);
    const answer = pictures ? o.pictures ?? { ok: true, reason: "", shows: ["a grey toy owl with yellow eyes"] } : o.screen ?? { ok: true, reason: "" };
    return new Response(JSON.stringify({ model: b.model, usage: { input_tokens: 900, output_tokens: 30 }, content: [{ type: "text", text: JSON.stringify(answer) }] }), { status: 200 });
  };
  return { fetch: f, asked, get looks() { return asked.filter((b) => Array.isArray(b.messages[0].content)).length; } };
}
const small = async (b: Buffer) => Buffer.from(`small:${b.toString()}`);
const PLAN: ShortsPlan = { title: "The Big Snowball", caption: "It was only a small snowball.", shots: ["The fox cub rolls a snowball.", "It grows.", "They run."], sound: "soft wind, a playful tune", lyrics: "", night: false, place: "", look: "" };

test("the switches: off without its own switch or without AI Shorts; admins until it is opened", () => {
  assert.equal(cartoonEnabled(ENV), true); assert.equal(cartoonOpen(ENV), false);
  assert.equal(cartoonOpen({ ...ENV, STUDIO_CARTOON_OPEN: "open" }), true);
  assert.equal(cartoonEnabled({ ...ENV, STUDIO_CARTOON_ENABLED: "" }), false);
  assert.equal(cartoonEnabled({ ...ENV, STUDIO_SHORTS_ENABLED: "" }), false);
  const c = cartoonConfig(0.0166);
  assert.equal(c.name, "Cartoon Channel Studio"); assert.deepEqual(c.looks.map((l) => l.id), ["animated_story", "sing_along", "anime"]);
  assert.equal(c.limits.scene_cast_max, 3);
  // 15 s first (the default), then 30; upright first, then wide; a price for each length, 30 s about twice 15 s
  assert.deepEqual(c.lengths, [15, 30]); assert.deepEqual(c.aspects, ["9:16", "16:9"]);
  assert.deepEqual(c.prices.map((x) => x.seconds), [15, 30]); assert.deepEqual(c.prices.map((x) => x.minutes), [[3, 6], [12, 16]], "a 30 s scene says it takes longer"); assert.ok(c.prices[1].credits > c.prices[0].credits * 1.8 && c.prices[1].credits < c.prices[0].credits * 2.1, JSON.stringify(c.prices));
  assert.ok(c.character_credits >= 1 && c.character_credits <= 6); assert.equal(c.engine.name, "Wan 3.0");
});

test("what the person types: a show's name and look, a character's name and description, each refusal with what to do", () => {
  assert.equal(showName("  Snow   Pals "), "Snow Pals"); assert.throws(() => showName("a"), (e: any) => e.code === "show_name_short");
  assert.equal(showLook("anime"), "anime"); assert.throws(() => showLook("security_camera"), (e: any) => e.code === "show_look_unknown");
  assert.equal(memberName(' "Finn" <b>'), "Finn b"); assert.throws(() => memberName(""), (e: any) => e.code === "cast_name_short");
  assert.throws(() => memberName("finn", CAST as any), (e: any) => e.code === "cast_name_taken" && /already has a finn/i.test(e.message));
  assert.throws(() => memberDescribe("a fox"), (e: any) => e.code === "cast_describe_short");
  assert.equal(memberDescribe("x".repeat(500)).length, CARTOON_LIMITS.describe_max);
});

test("episodes are read from the show's jobs: grouped, in order, numbered; a failed scene is left out; one being made shows", () => {
  const jobs = [scene("j3", EP2, 1, "2026-12-10T03:00:00Z"), scene("j1", EP1, 1, "2026-12-10T01:00:00Z", { title: "The Big Snowball", caption: "A snowball grows." }), scene("j2", EP1, 2, "2026-12-10T02:00:00Z", { title: "The Chase" }),
    scene("j4", EP1, 3, "2026-12-10T04:00:00Z", { status: "failed" }), scene("j5", EP2, 2, "2026-12-10T05:00:00Z", { status: "running" })];
  const eps = episodesOf(jobs);
  assert.deepEqual(eps.map((e) => [e.id, e.number, e.scenes.map((s) => s.job_id).join(","), e.made, e.making]), [[EP1, 1, "j1,j2", 2, 0], [EP2, 2, "j3,j5", 1, 1]]);
  assert.equal(eps[0].title, "The Big Snowball"); assert.equal(eps[0].summary, "A snowball grows."); assert.equal(eps[0].seconds, 20.1);
  assert.equal(eps[1].scenes[1].status, "running"); assert.equal(eps[1].scenes[1].key, null); assert.equal(eps[1].scenes[1].note, "Filming your Short");
  assert.deepEqual(eps[0].scenes[0].cast, ["m-fox"]);
  assert.deepEqual(episodesOf([{ id: "x", status: "done", options: { shorts: { idea: "no show" } }, created_at: "2026-12-10T00:00:00Z" }]), []);
});

test("the story so far: one line per earlier episode, and this episode's finished scenes; the job being written is not read", async () => {
  const d = db({ studio_jobs: [scene("j1", EP1, 1, "2026-12-10T01:00:00Z", { title: "The Big Snowball", caption: "A snowball grows." }), scene("j2", EP1, 2, "2026-12-10T02:00:00Z", { title: "The Chase", caption: "They run." }),
    scene("j3", EP2, 1, "2026-12-10T03:00:00Z", { title: "The Lost Hat", caption: "Pip loses a hat." }), scene("j9", EP2, 2, "2026-12-10T04:00:00Z", { status: "running" })] });
  const s = await storyOf(d.sb, U, { id: SHOW, name: "Snow Pals", episode: EP2, scene: 2 }, "j9");
  assert.deepEqual(s.before, ["Episode 1, The Big Snowball: A snowball grows. Then: The Chase: They run."]);
  assert.deepEqual(s.scene, ["The Lost Hat: Pip loses a hat."]);
  const fresh = await storyOf(d.sb, U, { id: SHOW, name: "Snow Pals", episode: "e3333333-3333-4333-8333-333333333333", scene: 1 });
  assert.equal(fresh.before.length, 2); assert.deepEqual(fresh.scene, []);
});

test("a scene's request: the show gives the look and the cast; who is in it must be picked; a new episode gets its own id", async () => {
  const d = db({ studio_shows: [show()], studio_assets: [picture(FOX), picture(PIP)], studio_jobs: [scene("j1", EP1, 1, "2026-12-10T01:00:00Z")] });
  const o = { admin: true, env: ENV };
  await assert.rejects(sceneOf(d.sb, U, { show: { id: SHOW }, cast: ["m-fox"] }, { admin: false, env: ENV }), (e: any) => e.code === "cartoon_unknown");
  await assert.rejects(sceneOf(d.sb, "someone-else", { show: { id: SHOW }, cast: ["m-fox"] }, o), (e: any) => e.code === "show_unknown");
  await assert.rejects(sceneOf(d.sb, U, { show: { id: SHOW }, cast: [] }, o), (e: any) => e.code === "scene_cast_empty" && /Pick who is in this scene/.test(e.message));
  await assert.rejects(sceneOf(d.sb, U, { show: { id: SHOW }, cast: ["m-fox", "m-pip", "a", "b"] }, o), (e: any) => e.code === "scene_cast_many");
  await assert.rejects(sceneOf(d.sb, U, { show: { id: SHOW }, cast: ["m-gone"] }, o), (e: any) => e.code === "scene_cast_unknown");
  await assert.rejects(sceneOf(d.sb, U, { show: { id: SHOW, episode: EP2 }, cast: ["m-fox"] }, o), (e: any) => e.code === "episode_unknown");
  const first = await sceneOf(d.sb, U, { show: { id: SHOW }, cast: ["m-pip", "m-fox", "m-pip"] }, o);
  assert.equal(first.format, "animated_story"); assert.deepEqual(first.cast.map((c) => c.name), ["Pip", "Finn"]); assert.equal(first.show.scene, 1);
  assert.match(first.show.episode, /^[0-9a-f-]{36}$/); assert.notEqual(first.show.episode, EP1);
  const next = await sceneOf(d.sb, U, { show: { id: SHOW, episode: EP1 }, cast: ["m-fox"] }, o);
  assert.deepEqual(next.show, { id: SHOW, name: "Snow Pals", episode: EP1, scene: 2, at: 2 });
  assert.equal(first.show.at, 1); assert.equal(first.aspect, "9:16"); assert.deepEqual(first.lengths, [15, 30]);
  // a character whose picture left the library says so, with what to do
  d.tables.studio_assets = [picture(FOX)];
  await assert.rejects(sceneOf(d.sb, U, { show: { id: SHOW }, cast: ["m-pip"] }, o), (e: any) => e.code === "cast_picture_gone" && /add it again/.test(e.message));
});

test("a scene is an AI Shorts job: the story price, the cast as its pictures, described not looked at again; the writer, the prompt and the check know the cast", async () => {
  forgetScreens(); forgetLooks();
  const d = db({ studio_shows: [show()], studio_assets: [picture(FOX), picture(PIP)], studio_jobs: [] });
  const c = claude();
  const q: any = await quoteShorts(d.sb, U, { show: { id: SHOW }, cast: ["m-fox", "m-pip"], idea: "Finn rolls a snowball and it chases Pip down the hill", seconds: 15, format: "security_camera", references: [OWL], character: { describe: "ignored ignored ignored" } }, PLANS, { admin: true, env: ENV, deps: { fetch: c.fetch, small } });
  const plain: any = await quoteShorts(d.sb, U, { format: "animated_story", idea: "A fox cub rolls a snowball and it chases a penguin down the hill", seconds: 15 }, PLANS, { admin: true, env: ENV, deps: { fetch: c.fetch, small } });
  assert.equal(plain.credits, 97, "an AI Short keeps its price"); assert.equal(q.credits, 112, "a show's story scene is priced with its writing, reading and rewriting (owner: 109)");
  const input = q.options.shorts as ShortsInput;
  assert.equal(input.format, "animated_story"); assert.equal(input.character, null); assert.equal(input.speed, "standard");
  assert.deepEqual(input.references, [{ asset_id: FOX, shows: CAST[0].describe }, { asset_id: PIP, shows: CAST[1].describe }]);
  assert.deepEqual(input.cast!.map((m) => m.name), ["Finn", "Pip"]); assert.equal(input.show!.scene, 1); assert.equal(input.show!.name, "Snow Pals");
  assert.equal(c.looks, 0, "the cast's pictures were looked at when they joined: not again for every scene");
  assert.equal(q.options.look_title, "Snow Pals · new episode · 15 s"); assert.equal(input.aspect, undefined, "upright is the default and is not written");
  // the writer is told who is who by name, the earlier episodes and this episode so far
  const w = writerMessage(input, ["Episode 1, The Lost Hat: Pip loses a hat."], ["The Big Snowball: A snowball grows."]);
  assert.match(w, /The show's cast in this scene[\s\S]*never use a name[\s\S]*Picture 1, "Finn": a small orange fox cub with a red scarf; Picture 2, "Pip": a round blue penguin chick/);
  assert.match(w, /Earlier episodes of this show, which this one must not repeat: Episode 1, The Lost Hat/);
  assert.match(w, /This is scene 2 of one episode\. What has happened in this episode so far[\s\S]*The Big Snowball: A snowball grows\./);
  assert.doesNotMatch(w, /The person's own picture/);
  // the engine is pointed at each picture and never given a name
  const p = videoPrompt(input, PLAN);
  assert.match(p, /The characters are exactly the ones in the reference pictures: reference picture 1 is a small orange fox cub with a red scarf; reference picture 2 is a round blue penguin chick[\s\S]*Take only the character from each picture, not its background\. Each one looks exactly the same in every shot/);
  assert.doesNotMatch(p, /Finn|Pip|person's own/);
  assert.match(castLine([input.cast![0]]), /^The character is exactly the one in the reference picture: reference picture 1 is[\s\S]*It looks exactly the same/);
  // the look at a take is shown every cast picture, in order
  const ck = claude({ pictures: { format_ok: true, character_ok: true, stray_text: false, note: "" } });
  const v = await checkFrames({ env: ENV, fetch: ck.fetch }, input, [Buffer.from("f1"), Buffer.from("f2")], [Buffer.from("fox"), Buffer.from("pip")], U);
  assert.equal(v.ok, true);
  const sent = ck.asked[0].messages[0].content;
  assert.equal(sent.filter((x: any) => x.type === "image").length, 4); assert.match(sent[0].text, /reference pictures of the characters, in order/); assert.match(sent[3].text, /The characters: 1\. a small orange fox cub[\s\S]*2\. a round blue penguin chick/);
});

test("the cast: the person's own picture is looked at once and refused with words; a name is not used twice; six at most", async () => {
  forgetLooks();
  const d = db({ studio_shows: [show()], studio_assets: [picture(FOX), picture(PIP), picture(OWL)] });
  d.files.set(`studio-uploads/${U}/${OWL}.jpg`, Buffer.from("owl"));
  const c = claude();
  const s = await addOwnMember(d.sb, { env: ENV, fetch: c.fetch, small }, U, await readShow(d.sb, U, SHOW), { name: "Hoot", asset_id: OWL });
  assert.equal(s.cast.length, 3); assert.deepEqual([s.cast[2].name, s.cast[2].describe, s.cast[2].asset_id, s.cast[2].drawn], ["Hoot", "a grey toy owl with yellow eyes", OWL, false]);
  assert.equal(d.tables.studio_shows[0].cast.length, 3, "written on the show");
  await assert.rejects(addOwnMember(d.sb, { env: ENV, fetch: c.fetch, small }, U, s, { name: "Hoot 2", asset_id: OWL }), (e: any) => e.code === "cast_picture_taken");
  await assert.rejects(addOwnMember(d.sb, { env: ENV, fetch: c.fetch, small }, U, s, { name: "hoot", asset_id: FOX }), (e: any) => e.code === "cast_name_taken");
  // the person's own words describe it when they gave enough
  forgetLooks(); d.tables.studio_shows[0].cast = CAST;
  const typed = await addOwnMember(d.sb, { env: ENV, fetch: c.fetch, small }, U, await readShow(d.sb, U, SHOW), { name: "Hoot", asset_id: OWL, describe: "a sleepy grey owl with round glasses" });
  assert.equal(typed.cast[2].describe, "a sleepy grey owl with round glasses");
  // a picture that cannot be used is refused before anything is written
  forgetLooks(); d.tables.studio_shows[0].cast = CAST;
  const no = claude({ pictures: { ok: false, reason: "Picture 1 is a character from a film, so it cannot be used.", shows: [""] } });
  await assert.rejects(addOwnMember(d.sb, { env: ENV, fetch: no.fetch, small }, U, await readShow(d.sb, U, SHOW), { name: "Hoot", asset_id: OWL }), (e: any) => e.code === "shorts_reference_refused");
  assert.equal(d.tables.studio_shows[0].cast.length, 2);
  d.tables.studio_shows[0].cast = Array.from({ length: 6 }, (_, i) => member(`m${i}`, `N${i}`, "a small round robot with one antenna", FOX));
  await assert.rejects(addOwnMember(d.sb, { env: ENV, fetch: c.fetch, small }, U, await readShow(d.sb, U, SHOW), { name: "Seven", asset_id: OWL }), (e: any) => e.code === "cast_full" && /up to 6 characters/.test(e.message));
});

test("SEKAI with named characters on: a picture of an existing character gets the heads-up, then joins the cast named; without it, refused as before", async () => {
  forgetLooks();
  const d = db({ studio_shows: [show()], studio_assets: [picture(FOX), picture(PIP), picture(OWL)] });
  d.files.set(`studio-uploads/${U}/${OWL}.jpg`, Buffer.from("luffy"));
  const c = claude({ pictures: { ok: true, reason: "", shows: ["a boy in a straw hat and a red open vest"], character: "Monkey D. Luffy" } });
  // the fan screen: no refusal for the franchise, the character named
  await assert.rejects(addOwnMember(d.sb, { env: ENV, fetch: c.fetch, small }, U, await readShow(d.sb, U, SHOW), { name: "Luffy", asset_id: OWL }, { fan: true }), (e: any) => e.code === "fan_notice" && e.message === "Monkey D. Luffy");
  const sys = c.asked.find((b) => Array.isArray(b.messages[0].content)).system as string;
  assert.ok(!/plainly belongs to a film/.test(sys) && /characters from films, shows, anime/.test(sys) && /`character`/.test(sys), "the fan screen does not refuse franchise characters");
  assert.equal(d.tables.studio_shows[0].cast.length, 2, "nothing written before the heads-up");
  const s = await addOwnMember(d.sb, { env: ENV, fetch: c.fetch, small }, U, await readShow(d.sb, U, SHOW), { name: "Luffy", asset_id: OWL, fan_ok: true }, { fan: true });
  assert.deepEqual([s.cast[2].name, s.cast[2].fan, s.cast[2].drawn], ["Luffy", "Monkey D. Luffy", false]);
  assert.equal(c.looks, 1, "the picture is looked at once");
  // an original character in fan mode: no heads-up, no fan name
  forgetLooks(); d.tables.studio_shows[0].cast = CAST;
  const mine = claude({ pictures: { ok: true, reason: "", shows: ["a grey toy owl with yellow eyes"], character: "" } });
  const s2 = await addOwnMember(d.sb, { env: ENV, fetch: mine.fetch, small }, U, await readShow(d.sb, U, SHOW), { name: "Hoot", asset_id: OWL }, { fan: true });
  assert.equal(s2.cast[2].fan, undefined);
  // without fan mode the ordinary screen is used (it refuses franchise characters)
  forgetLooks(); d.tables.studio_shows[0].cast = CAST;
  const plainC = claude();
  await addOwnMember(d.sb, { env: ENV, fetch: plainC.fetch, small }, U, await readShow(d.sb, U, SHOW), { name: "Hoot", asset_id: OWL });
  assert.match(plainC.asked[0].system, /plainly belongs to a film, a show, a game or a brand/);
});

test("a drawn cast member: screened and priced, drawn once in the show's look, kept in the library and joined to the cast once", async () => {
  forgetScreens();
  const d = db({ studio_shows: [show({ cast: [CAST[0]] })], studio_assets: [picture(FOX)], studio_jobs: [] });
  const c = claude();
  const o = { admin: true, env: ENV, deps: { fetch: c.fetch } };
  await assert.rejects(quoteCast(d.sb, U, { show_id: SHOW, name: "Pip", describe: "a round blue penguin chick with a green bobble hat" }, PLANS, { ...o, admin: false }), (e: any) => e.code === "cartoon_unknown");
  await assert.rejects(quoteCast(d.sb, U, { show_id: SHOW, name: "Finn", describe: "a round blue penguin chick with a green bobble hat" }, PLANS, o), (e: any) => e.code === "cast_name_taken");
  await assert.rejects(quoteCast(d.sb, U, { show_id: SHOW, name: "Pip", describe: "penguin" }, PLANS, o), (e: any) => e.code === "cast_describe_short");
  const q: any = await quoteCast(d.sb, U, { show_id: SHOW, name: "Pip", describe: "a round blue penguin chick with a green bobble hat" }, PLANS, o);
  assert.equal(q.options.endpoint, CAST_ENDPOINT); assert.equal(q.options.output, "image"); assert.equal(q.options.usd, 0.03); assert.ok(q.credits >= 1 && q.credits <= 6, `credits ${q.credits}`);
  assert.deepEqual(q.options.cartoon_cast, { show_id: SHOW, look: "animated_story", name: "Pip", describe: "a round blue penguin chick with a green bobble hat" });
  assert.equal(c.asked.length, 1, "the description is screened before the price");
  forgetScreens();
  const refused = claude({ screen: { ok: false, reason: "That is a character from a film. Describe one of your own." } });
  await assert.rejects(quoteCast(d.sb, U, { show_id: SHOW, name: "Pip", describe: "the famous mouse from the theme park films" }, PLANS, { ...o, deps: { fetch: refused.fetch } }), (e: any) => /character from a film/.test(e.message));

  // the job: one picture, one completion, then into the cast
  const job: any = { id: "job-cast-1", user_id: U, lease_token: "t", credits_reserved: q.credits, attempts: 1, tool: "instrument", options: q.options, progress: {} };
  const renewed: any[] = [], joined: any[] = [];
  const fal: any = async (url: string, init: any) => {
    if (/queue\.fal\.run/.test(url) && init?.method === "POST") { assert.match(JSON.parse(init.body).prompt, /Character sheet for a children's 3D animated feature film[\s\S]*a round blue penguin chick/); return new Response(JSON.stringify({ request_id: "r1", status_url: "https://queue.fal.run/x/requests/r1/status", response_url: "https://queue.fal.run/x/requests/r1" }), { status: 200 }); }
    if (/\/status/.test(url)) return new Response(JSON.stringify({ status: "COMPLETED" }), { status: 200 });
    if (/requests\/r1$/.test(url)) return new Response(JSON.stringify({ images: [{ url: "https://cdn/pip.jpg" }] }), { status: 200 });
    if (url === "https://cdn/pip.jpg") return new Response(Buffer.from("pip-picture"), { status: 200 });
    throw new Error(`unexpected ${url}`);
  };
  const state = await runCastJob(d.sb, { env: ENV, fetch: fal, sleep: async () => undefined, join: async (...a: any[]) => { joined.push(a); return a[2]; } }, job, { renew: async (p) => { renewed.push(p); Object.assign(job.progress, p); }, fail: async (code) => { throw new Error(`failed ${code}`); } });
  assert.equal(state, "done"); assert.equal(d.completes.length, 1);
  const out = d.completes[0].p_outputs[0];
  assert.deepEqual([out.kind, out.title, out.endpoint, out.show_id], ["image", "Pip", CAST_ENDPOINT, SHOW]); assert.equal(d.files.get(`studio-outputs/${out.key}`)!.toString(), "pip-picture");
  assert.ok(renewed.some((p) => p.request?.request_id === "r1"), "the request is kept, so a restart does not pay twice");
  assert.equal(joined.length, 1); assert.equal(joined[0][3].status, "done");

  // joining: the picture already in the library is used, the member is written once
  const done = { ...job, status: "done", outputs: [{ ...out, asset_id: PIP }] };
  d.tables.studio_assets.push(picture(PIP));
  const s1 = await addDrawnMember(d.sb, U, await readShow(d.sb, U, SHOW), done);
  assert.deepEqual(s1.cast.map((m) => [m.name, m.asset_id, m.drawn, m.job_id]), [["Finn", FOX, true, null], ["Pip", PIP, true, "job-cast-1"]]);
  const s2 = await addDrawnMember(d.sb, U, await readShow(d.sb, U, SHOW), done);
  assert.equal(s2.cast.length, 2, "asked again, nothing changes");
  await assert.rejects(addDrawnMember(d.sb, U, s2, { ...done, id: "other", options: { cartoon_cast: { show_id: "another-show" } } }), (e: any) => e.code === "cast_drawing_unknown");
});

test("the editing room: one project from the first scene, later scenes joined in order once, each measured before it is joined", async () => {
  const A1 = "a1111111-1111-4111-8111-111111111111", A2 = "a2222222-2222-4222-8222-222222222222", A3 = "a3333333-3333-4333-8333-333333333333";
  const d = db({ studio_shows: [show()], studio_projects: [],
    studio_assets: [film(A1, { probe: { duration: 10, width: 720, height: 1280, fps: 30 } }), film(A2), film(A3)],
    studio_jobs: [scene("j1", EP1, 1, "2026-12-10T01:00:00Z", { asset_id: A1 }), scene("j2", EP1, 2, "2026-12-10T02:00:00Z", { asset_id: A2 }), scene("j3", EP1, 3, "2026-12-10T03:00:00Z", { status: "running" }), scene("j4", EP2, 1, "2026-12-10T04:00:00Z", { status: "running" })] });
  for (const a of [A1, A2, A3]) d.files.set(`studio-uploads/${U}/${a}.mp4`, Buffer.from(`film:${a}`));
  const measured: string[] = [];
  const dims = async (b: Buffer) => { measured.push(b.toString()); return { width: 720, height: 1280, fps: 30 }; };
  await assert.rejects(openEpisode(d.sb, U, SHOW, EP2, { dims }), (e: any) => e.code === "episode_unmade");
  const r = await openEpisode(d.sb, U, SHOW, EP1, { dims });
  assert.equal(r.scenes, 2); assert.equal(r.added, 1); assert.equal(d.tables.studio_projects.length, 1);
  assert.deepEqual(measured, [`film:${A2}`], "only the film without a recorded size is measured");
  assert.equal(d.tables.studio_assets.find((a) => a.id === A2).probe.width, 720);
  const p = d.tables.studio_projects[0];
  assert.equal(p.asset_id, A1); assert.equal(p.composition_rev, 1);
  const items = mainTrack(p.composition).items;
  assert.equal(items.length, 2); assert.deepEqual(items.map((i: any) => [i.at, i.out]), [[0, 10], [10, 10]]);
  // opened again: nothing is added twice; a scene finished since then joins at the end
  const again = await openEpisode(d.sb, U, SHOW, EP1, { dims });
  assert.deepEqual([again.project_id, again.added], [r.project_id, 0]); assert.equal(mainTrack(d.tables.studio_projects[0].composition).items.length, 2);
  Object.assign(d.tables.studio_jobs.find((j) => j.id === "j3"), scene("j3", EP1, 3, "2026-12-10T03:00:00Z", { asset_id: A3 }));
  const third = await openEpisode(d.sb, U, SHOW, EP1, { dims });
  assert.equal(third.added, 1); assert.equal(mainTrack(d.tables.studio_projects[0].composition).items.length, 3); assert.equal(d.tables.studio_projects[0].composition_rev, 2);
});

test("a scene through the job: the writer gets the story so far, the engine the cast's pictures in order, the look every cast picture", async () => {
  const d = db({ studio_shows: [show()], studio_assets: [picture(FOX), picture(PIP)],
    studio_jobs: [scene("j1", EP1, 1, "2026-12-10T01:00:00Z", { title: "The Lost Hat", caption: "Pip loses a hat." }), scene("j2", EP2, 1, "2026-12-10T02:00:00Z", { title: "The Big Snowball", caption: "A snowball grows." })] });
  const calls: any[] = [], wrote: any[] = [], checks: any[] = []; let progress: any = {};
  const h = { renew: async (p: any) => { progress = { ...progress, ...p }; }, fail: async (code: string) => { calls.push({ failed: code }); return "failed"; },
    hf: async (path: string, init: any = {}) => { if (init.method === "POST") { calls.push({ path, body: JSON.parse(init.body) }); return { status: 200, body: { request_id: "r1" } }; } return { status: 200, body: { status: "completed", video: { url: "https://cdn/take-1.mp4" } } }; } };
  const deps: any = { env: ENV, fetch: async (url: string) => new Response(Buffer.from(`bytes:${url}`), { status: 200 }), sleep: async () => undefined, now: () => Date.UTC(2026, 11, 10, 20, 0, 0), small,
    write: async (_d: any, _i: any, _u: any, before: string[], sceneBefore: string[]) => { wrote.push({ before, sceneBefore }); return PLAN; },
    run: async (args: string[]) => { await writeFile(args[args.length - 1], Buffer.from("video")); }, probe: async () => ({ seconds: 10.03, audio: true }), frames: async () => [Buffer.from("f1")],
    check: async (_d: any, _i: any, _f: any, reference: any) => { checks.push(reference); return { ok: true, why: null, note: "" }; }, heard: async () => "" };
  const shorts = { format: "animated_story", idea: "Finn and Pip run from the snowball", seconds: 10, speed: "standard", character: null,
    references: [{ asset_id: FOX, shows: CAST[0].describe }, { asset_id: PIP, shows: CAST[1].describe }], cast: CAST.map(({ id, name, describe, asset_id }) => ({ id, name, describe, asset_id })), show: { id: SHOW, name: "Snow Pals", episode: EP2, scene: 2 } };
  const r = await runShortsJob(d.sb, deps, { id: "j9", user_id: U, lease_token: "t9", credits_reserved: 66, options: { endpoint: SHORTS_ENDPOINT, shorts }, progress: {} }, h as any);
  assert.equal(r, "done");
  assert.deepEqual(wrote, [{ before: ["Episode 1, The Lost Hat: Pip loses a hat."], sceneBefore: ["The Big Snowball: A snowball grows."] }]);
  assert.deepEqual(progress.scene_after, []);
  assert.deepEqual(progress.series, ["Episode 1, The Lost Hat: Pip loses a hat."]); assert.deepEqual(progress.scene_before, ["The Big Snowball: A snowball grows."]);
  assert.equal(calls.length, 1); assert.equal(calls[0].path, "/alibaba/wan-3.0/reference-to-video");
  assert.deepEqual(calls[0].body.image_urls, [`https://signed/studio-uploads/${U}/${FOX}.jpg`, `https://signed/studio-uploads/${U}/${PIP}.jpg`]);
  assert.match(calls[0].body.prompt, /reference picture 1 is a small orange fox cub with a red scarf; reference picture 2 is a round blue penguin chick/); assert.doesNotMatch(calls[0].body.prompt, /Finn|Pip/);
  assert.equal(checks.length, 1); assert.equal(checks[0].length, 2, "both cast pictures are held against the frames");
  assert.match(checks[0][0].toString(), new RegExp(`^small:bytes:https://signed/studio-uploads/${U}/${FOX}`));
  assert.equal(d.completes[0].p_outputs[0].title, "The Big Snowball");
});

test("shape and length: a new episode may be wide and 30 s; a scene of an episode keeps its episode's shape; the engine is asked for it", async () => {
  forgetScreens();
  const wide = scene("j1", EP1, 1, "2026-12-10T01:00:00Z"); wide.options.shorts.aspect = "16:9";
  const d = db({ studio_shows: [show()], studio_assets: [picture(FOX), picture(PIP)], studio_jobs: [wide, scene("j2", EP2, 1, "2026-12-10T02:00:00Z")] });
  const c = claude(), o = { admin: true, env: ENV, deps: { fetch: c.fetch, small } };
  const q: any = await quoteShorts(d.sb, U, { show: { id: SHOW }, cast: ["m-fox"], idea: "Finn sails a paper boat across the big pond", seconds: 30, aspect: "16:9" }, PLANS, o);
  const input = q.options.shorts as ShortsInput;
  assert.equal(input.seconds, 30); assert.equal(input.aspect, "16:9");
  const q15: any = await quoteShorts(d.sb, U, { show: { id: SHOW }, cast: ["m-fox"], idea: "Finn sails a paper boat across the big pond", seconds: 15 }, PLANS, o);
  assert.ok(q.credits > q15.credits * 1.8, `30 s ${q.credits} against 15 s ${q15.credits}`);
  // a length the studio does not offer falls back to its first, as everywhere
  assert.equal((await quoteShorts(d.sb, U, { show: { id: SHOW }, cast: ["m-fox"], idea: "Finn sails a paper boat across the big pond", seconds: 10 }, PLANS, o) as any).options.shorts.seconds, 15);
  // the engine and the writer
  const rq = engineRequest(input, "words", ["https://signed/a.jpg"]);
  assert.equal(rq.body.aspect_ratio, "16:9"); assert.equal(rq.body.duration, 30); assert.equal(rq.usd, 1.5);
  assert.match(videoPrompt(input, PLAN), /Wide 16:9 video\./); assert.doesNotMatch(videoPrompt(input, PLAN), /Vertical video/);
  assert.match(writerMessage(input), /The picture is wide \(16:9\)[\s\S]*/); assert.match(writerMessage(input), /6 to 8 shots/);
  assert.match(videoPrompt({ ...input, aspect: undefined }, PLAN), /Vertical video\./);
  // a scene of a wide episode is wide whatever is asked; a scene of an upright one is upright
  assert.equal((await sceneOf(d.sb, U, { show: { id: SHOW, episode: EP1 }, cast: ["m-fox"], aspect: "9:16" }, { admin: true, env: ENV })).aspect, "16:9");
  assert.equal((await sceneOf(d.sb, U, { show: { id: SHOW, episode: EP2 }, cast: ["m-fox"], aspect: "16:9" }, { admin: true, env: ENV })).aspect, "9:16");
  assert.equal(episodesOf(d.tables.studio_jobs)[0].aspect, "16:9");
});

test("a scene's place: at the end, after a given scene, or before the first; episodes read in that order; the writer knows what comes after", async () => {
  const d = db({ studio_shows: [show()], studio_assets: [picture(FOX), picture(PIP)], studio_jobs: [
    scene("j1", EP1, 1, "2026-12-10T01:00:00Z", { title: "One", caption: "first." }), scene("j2", EP1, 2, "2026-12-10T02:00:00Z", { title: "Two", caption: "second." })] });
  d.tables.studio_jobs[0].progress.plan.shots = ["They wake up.", "They see snow.", "They run outside."];
  d.tables.studio_jobs[1].progress.plan.shots = ["They slide across the frozen pond.", "They fall in a heap."];
  const o = { admin: true, env: ENV };
  const end = await sceneOf(d.sb, U, { show: { id: SHOW, episode: EP1 }, cast: ["m-fox"] }, o);
  assert.deepEqual([end.show.scene, end.show.at], [3, 3]);
  const between = await sceneOf(d.sb, U, { show: { id: SHOW, episode: EP1, after: "j1" }, cast: ["m-fox"] }, o);
  assert.deepEqual([between.show.scene, between.show.at], [2, 1.5]);
  const start = await sceneOf(d.sb, U, { show: { id: SHOW, episode: EP1, after: "start" }, cast: ["m-fox"] }, o);
  assert.deepEqual([start.show.scene, start.show.at], [1, 0.5]);
  assert.deepEqual([(await sceneOf(d.sb, U, { show: { id: SHOW, episode: EP1, after: "j2" }, cast: ["m-fox"] }, o)).show.at], [3]);
  await assert.rejects(sceneOf(d.sb, U, { show: { id: SHOW, episode: EP1, after: "nope" }, cast: ["m-fox"] }, o), (e: any) => e.code === "scene_place_unknown");
  // the story for the scene put between: what stands before it (with how it ends), and what comes after
  const s = await storyOf(d.sb, U, between.show);
  assert.deepEqual(s.scene, ["One: first. (It ends: They run outside.)"]); assert.deepEqual(s.after, ["Two: second. (It opens: They slide across the frozen pond.)"]);
  assert.match(writerMessage({ format: "animated_story", idea: "They slip on the ice", seconds: 15, speed: "standard", character: null, show: between.show }, [], s.scene, s.after), /What happens right after this scene, which this scene must lead into and must not show itself: Two: second\. \(It opens: They slide across the frozen pond\.\)/);
  // it is joined to both: its first shot carries on from where scene one ends, its last shot ends on what scene two opens with
  const both = writerMessage({ format: "animated_story", idea: "They slip on the ice", seconds: 15, speed: "standard", character: null, show: between.show }, [], s.scene, s.after);
  assert.match(both, /Your FIRST shot continues the very moment the scene before ends/); assert.match(both, /Your LAST shot must end on exactly what the scene after opens with/);
  const atEnd = writerMessage({ format: "animated_story", idea: "x x x x", seconds: 15, speed: "standard", character: null, show: end.show }, [], ["One: first."], []);
  assert.match(atEnd, /Your FIRST shot continues/); assert.doesNotMatch(atEnd, /Your LAST shot must end/);
  const alone = writerMessage({ format: "animated_story", idea: "x x x x", seconds: 15, speed: "standard", character: null }, [], [], []);
  assert.doesNotMatch(alone, /cut straight together/, "a first scene, or an AI Short, is written as before");
  // once made, the scenes are read in their places
  const mid = scene("j3", EP1, 2, "2026-12-10T03:00:00Z", { title: "Middle" }); mid.options.shorts.show.at = 1.5;
  const head = scene("j4", EP1, 1, "2026-12-10T04:00:00Z", { title: "Opening" }); head.options.shorts.show.at = 0.5;
  d.tables.studio_jobs.push(mid, head);
  const ep = episodesOf(d.tables.studio_jobs)[0];
  assert.deepEqual(ep.scenes.map((x) => [x.scene, x.job_id]), [[1, "j4"], [2, "j1"], [3, "j3"], [4, "j2"]]); assert.equal(ep.title, "Opening");
  assert.deepEqual(ep.scenes[1].shots, ["They wake up.", "They see snow.", "They run outside."]);
});

test("magic next: three ideas from what already happened, for the next scene or the next episode; kept for the same question; a limit an hour", async () => {
  forgetIdeas();
  const d = db({ studio_shows: [show()], studio_jobs: [scene("j1", EP1, 1, "2026-12-10T01:00:00Z", { title: "The Big Snowball", caption: "A snowball grows." }), scene("j2", EP2, 1, "2026-12-10T02:00:00Z", { title: "The Lost Hat", caption: "Pip loses a hat." })] });
  d.tables.studio_jobs[1].progress.plan.shots = ["Pip looks under the sled.", "The hat is on the snowman."];
  const asked: any[] = [];
  const ai: any = async (_u: string, init: any) => { const b = JSON.parse(init.body); asked.push(b); return new Response(JSON.stringify({ model: b.model, usage: { input_tokens: 400, output_tokens: 60 }, content: [{ type: "text", text: JSON.stringify({ ideas: ["1. Finn climbs the snowman to fetch the hat and it starts to wobble", "\"Pip trades the snowman a carrot for the hat\"", "A gust of wind carries the hat up into a pine tree", "a fourth"] }) }] }), { status: 200 }); };
  const dd = { env: ENV, fetch: ai };
  const sc = await nextIdeas(d.sb, dd, U, await readShow(d.sb, U, SHOW), { episode: EP2 });
  assert.equal(sc.for, "scene"); assert.deepEqual(sc.ideas, ["Finn climbs the snowman to fetch the hat and it starts to wobble", "Pip trades the snowman a carrot for the hat", "A gust of wind carries the hat up into a pine tree"]);
  const msg = asked[0].messages[0].content as string;
  assert.match(msg, /Its characters: Finn, a small orange fox cub with a red scarf; Pip, a round blue penguin chick/);
  assert.match(msg, /Earlier episodes: Episode 1, The Big Snowball: A snowball grows\./);
  assert.match(msg, /This episode so far: The Lost Hat: Pip loses a hat\.\. The last scene's shots: Pip looks under the sled\. \/ The hat is on the snowman\./);
  assert.match(msg, /Pitch five ideas for the next SCENE/); assert.match(asked[0].system, /children's cartoon[\s\S]*never a character, name or place from a film/);
  // the same question is not asked twice; "more" asks again; a new episode is its own question
  await nextIdeas(d.sb, dd, U, await readShow(d.sb, U, SHOW), { episode: EP2 }); assert.equal(asked.length, 1);
  await nextIdeas(d.sb, dd, U, await readShow(d.sb, U, SHOW), { episode: EP2, more: true }); assert.equal(asked.length, 2);
  const epi = await nextIdeas(d.sb, dd, U, await readShow(d.sb, U, SHOW), {});
  assert.equal(epi.for, "episode"); assert.match(asked[2].messages[0].content, /Pitch five ideas for the next EPISODE/); assert.doesNotMatch(asked[2].messages[0].content, /This episode so far/);
  await assert.rejects(nextIdeas(d.sb, dd, U, await readShow(d.sb, U, SHOW), { episode: "e9999999-9999-4999-8999-999999999999" }), (e: any) => e.code === "episode_unknown");
  // forty an hour
  const t = Date.UTC(2026, 11, 11, 0, 0, 0);
  forgetIdeas(); for (let i = 0; i < 40; i++) await nextIdeas(d.sb, dd, U, await readShow(d.sb, U, SHOW), { more: true }, t + i);
  await assert.rejects(nextIdeas(d.sb, dd, U, await readShow(d.sb, U, SHOW), { more: true }, t + 50), (e: any) => e.code === "ideas_many" && e.status === 429);
  await nextIdeas(d.sb, dd, U, await readShow(d.sb, U, SHOW), { more: true }, t + 3600_001 + 50);
});

test("a finished scene goes into the library with its size, so the editing room has nothing to fetch; a scene put before the first joins at the front of the same project", async () => {
  const A1 = "a1111111-1111-4111-8111-111111111111", A2 = "a2222222-2222-4222-8222-222222222222", A0 = "a0000000-0000-4000-8000-000000000000";
  const d = db({ studio_shows: [show()], studio_projects: [],
    studio_assets: [film(A1, { probe: { duration: 10, width: 720, height: 1280, fps: 30 } }), film(A2, { probe: { duration: 10, width: 720, height: 1280 } }), film(A0)],
    studio_jobs: [scene("j1", EP1, 1, "2026-12-10T01:00:00Z", { asset_id: A1 }), scene("j2", EP1, 2, "2026-12-10T02:00:00Z", { asset_id: A2 })] });
  const dims = async () => { throw new Error("nothing should need measuring"); };
  const r = await openEpisode(d.sb, U, SHOW, EP1, { dims });
  assert.equal(r.added, 1);
  // a scene made later, placed before the first: its own job brings it over and writes its size
  const head = scene("j0", EP1, 1, "2026-12-10T05:00:00Z", { asset_id: A0 }); head.options.shorts.show.at = 0.5;
  d.tables.studio_jobs.push(head);
  const id = await warmScene(d.sb, U, { name: "Snow Pals" }, head, { width: 720, height: 1280, fps: 30 });
  assert.equal(id, A0); assert.deepEqual([d.tables.studio_assets[2].probe.width, d.tables.studio_assets[2].probe.height, d.tables.studio_assets[2].probe.duration], [720, 1280, 10]);
  const again = await openEpisode(d.sb, U, SHOW, EP1, { dims });
  assert.equal(again.project_id, r.project_id, "the episode keeps its project"); assert.equal(again.added, 1); assert.equal(d.tables.studio_projects.length, 1);
  const items = mainTrack(d.tables.studio_projects[0].composition).items as any[];
  assert.equal(items.length, 3); assert.match(items[0].media, /^lib_a0000000/); assert.deepEqual(items.map((x) => x.at), [0, 10, 20]);
  // the studio's own move of a scene on the track: closed up, nothing else touched
  const comp = d.tables.studio_projects[0].composition, moved = placed(comp, items[0].id, 2, length as any);
  assert.deepEqual(mainTrack(moved).items.map((x: any) => x.id), [items[1].id, items[2].id, items[0].id]); assert.deepEqual(mainTrack(moved).items.map((x: any) => x.at), [0, 10, 20]);
  assert.equal(placed(moved, "nope", 0, length as any), moved); assert.equal(placed(moved, items[1].id, 0, length as any), moved);
  assert.deepEqual(Object.keys(moved.media).sort(), Object.keys(comp.media).sort());
});

test("a long take: the lease is renewed while the engine works, so a 30 s scene is not picked up twice; a lost lease ends the run with nothing finished", async () => {
  const run = async (lose: boolean) => {
    const d = db({ studio_shows: [show()], studio_assets: [picture(FOX), picture(PIP)], studio_jobs: [] });
    let clock = Date.UTC(2026, 11, 10, 21, 0, 0), polls = 0, progress: any = {}; const renews: any[] = [], posts: any[] = [];
    const h = { renew: async (p: any) => { if (lose && renews.length >= 6) throw new RecastError("lease_lost"); renews.push({ at: clock, keys: Object.keys(p) }); progress = { ...progress, ...p }; },
      fail: async () => "failed",
      // the engine answers "in progress" for 13 minutes, then gives the film
      hf: async (path: string, init: any = {}) => { if (init.method === "POST") { posts.push(path); return { status: 200, body: { request_id: "r30" } }; } polls += 1; return { status: 200, body: clock - progress.take.started >= 13 * 60_000 ? { status: "completed", video: { url: "https://cdn/take-30.mp4" } } : { status: "in_progress" } }; } };
    const deps: any = { env: ENV, fetch: async (url: string) => new Response(Buffer.from(`bytes:${url}`), { status: 200 }), sleep: async (ms: number) => { clock += ms; }, now: () => clock, small,
      write: async () => PLAN, run: async (args: string[]) => { await writeFile(args[args.length - 1], Buffer.from("video")); }, probe: async () => ({ seconds: 30.02, audio: true }), frames: async () => [Buffer.from("f1")],
      check: async () => ({ ok: true, why: null, note: "" }), heard: async () => "" };
    const shorts = { format: "animated_story", idea: "Finn and Pip take a lost bunny home", seconds: 30, speed: "standard", character: null, aspect: "16:9",
      references: [{ asset_id: FOX, shows: CAST[0].describe }, { asset_id: PIP, shows: CAST[1].describe }], cast: CAST.map(({ id, name, describe, asset_id }) => ({ id, name, describe, asset_id })), show: { id: SHOW, name: "Snow Pals", episode: EP2, scene: 1, at: 1 } };
    const r = await runShortsJob(d.sb, deps, { id: "j30", user_id: U, lease_token: "t30", credits_reserved: 191, options: { endpoint: SHORTS_ENDPOINT, shorts }, progress: {} }, h as any).catch((e: any) => `threw:${e?.code ?? e?.message}`);
    return { r, d, renews, posts, polls, progress, started: Date.UTC(2026, 11, 10, 21, 0, 0) };
  };
  const ok = await run(false);
  assert.equal(ok.r, "done"); assert.equal(ok.posts.length, 1, "one request to the engine");
  const waiting = ok.renews.filter((x) => x.keys.length === 0);
  assert.ok(waiting.length >= 6, `the lease is renewed every two minutes of a 13-minute wait (${waiting.length} times)`);
  let last = ok.progress.take.started; for (const x of waiting) { assert.ok(x.at - last <= 2 * 60_000 + 8_000, "never more than two minutes and one poll apart"); last = x.at; }
  assert.equal(ok.progress.paid, 1); assert.equal(ok.progress.take.booked, true); assert.equal(ok.d.completes.length, 1);
  // the lease is lost while the engine still works: the run stops, finishes nothing and marks nothing paid
  const lost = await run(true);
  assert.match(String(lost.r), /lease_lost|failed|retry/, `the run ends on the lost lease (${lost.r})`); assert.equal(lost.d.completes.length, 0); assert.equal(lost.progress.paid ?? 0, 0); assert.equal(lost.posts.length, 1);
});

test("a scene meets its neighbours: it starts on the last frame of the scene before (and ends on the first of the scene after) when its cast were all in it; otherwise those frames go as reference pictures", async () => {
  // the way, for each place
  const sc = (id: string, cast: string[]) => ({ job_id: id, key: `${U}/${id}/t/1.mp4`, cast });
  assert.equal(joinWay(sc("a", ["m-fox", "m-pip"]), sc("b", []), ["m-fox", "m-pip"]).way, "frames");
  assert.equal(joinWay(sc("a", ["m-fox", "m-pip"]), null, ["m-pip"]).way, "frames", "a scene at the end starts on the frame before");
  assert.equal(joinWay(sc("a", ["m-fox"]), sc("b", []), ["m-fox", "m-pip"]).way, "reference", "a character the scene before did not have needs its picture");
  assert.equal(joinWay(null, sc("b", []), ["m-fox"]).way, "reference", "before the first scene there is no frame to start from");
  assert.equal(joinWay(null, null, ["m-fox"]).way, "cast");
  // the request: the same engine and price, its frames in place of pictures
  const input: any = { format: "animated_story", idea: "x x x x", seconds: 15, speed: "standard", character: null, cast: CAST.map(({ id, name, describe, asset_id }) => ({ id, name, describe, asset_id })) };
  const rq = engineRequest(input, "p", ["https://signed/fox", "https://signed/pip"], { start: "https://hf/start.jpg", end: "https://hf/end.jpg" });
  assert.equal(rq.endpoint, "alibaba/wan-3.0/image-to-video"); assert.equal(rq.usd, 0.75);
  assert.deepEqual([rq.body.image_url, rq.body.end_image_url, rq.body.image_urls, rq.body.aspect_ratio], ["https://hf/start.jpg", "https://hf/end.jpg", undefined, "9:16"]);
  assert.equal(engineRequest(input, "p", null, { start: "https://hf/start.jpg" }).body.end_image_url, undefined);
  const plan = { title: "t", caption: "c", shots: ["One.", "Two."], sound: "music", night: false, place: "", lyrics: "" } as any;
  const framesPrompt = videoPrompt(input, plan, { join: { way: "frames", start: true, end: true } });
  assert.match(framesPrompt, /The video starts exactly on the given first frame and ends exactly on the given last frame/);
  assert.match(framesPrompt, /The characters: a small orange fox cub/); assert.doesNotMatch(framesPrompt, /reference picture/i, "no pictures go with frames");
  assert.equal(joinLine({ way: "reference", start: false, end: true, from: 3 }), "Reference picture 3 is where it ends: the last frame is exactly this picture.");
  assert.equal(joinLine(null), "");

  // the job, for a scene put between two: the frames are cut from the neighbours' films, handed over once, and every take uses them
  const run = async (after: string) => {
    const d = db({ studio_shows: [show()], studio_assets: [picture(FOX), picture(PIP)], studio_jobs: [
      scene("j1", EP1, 1, "2026-12-10T01:00:00Z", { title: "One" }), scene("j2", EP1, 2, "2026-12-10T02:00:00Z", { title: "Two" })] });
    for (const j of d.tables.studio_jobs) { j.options.shorts.cast = CAST.map(({ id, name, describe, asset_id }) => ({ id, name, describe, asset_id })); d.files.set(`studio-outputs/${j.outputs[0].key}`, Buffer.from(`film ${j.id}`)); }
    const cuts: string[][] = [], posts: any[] = [], puts: string[] = []; let progress: any = {}, uploads = 0;
    const h = { renew: async (p: any) => { progress = { ...progress, ...p }; }, fail: async () => "failed",
      hf: async (path: string, init: any = {}) => {
        if (path === "/files/generate-upload-url") { uploads += 1; return { status: 200, body: { upload_url: `https://put/${uploads}`, public_url: `https://hf/frame-${uploads}.jpg` } }; }
        if (init.method === "POST") { posts.push({ path, body: JSON.parse(init.body) }); return { status: 200, body: { request_id: "r1" } }; }
        return { status: 200, body: { status: "completed", video: { url: "https://cdn/take-1.mp4" } } }; } };
    const deps: any = { env: ENV, sleep: async () => undefined, now: () => Date.UTC(2026, 11, 10, 22, 0, 0), small,
      fetch: async (url: string, init: any = {}) => { if (init.method === "PUT") { puts.push(url); return new Response("", { status: 200 }); } return new Response(Buffer.from(`bytes:${url}`), { status: 200 }); },
      write: async () => PLAN, run: async (args: string[]) => { if (args.some((x) => /\/n-(first|last)\.jpg$/.test(x))) cuts.push(args); await writeFile(args[args.length - 1], Buffer.from("x")); },
      probe: async () => ({ seconds: 15.02, audio: true }), frames: async () => [Buffer.from("f1")], check: async () => ({ ok: true, why: null, note: "" }), heard: async () => "" };
    const shorts = { format: "animated_story", idea: "They slide across the pond", seconds: 15, speed: "standard", character: null,
      references: [{ asset_id: FOX, shows: CAST[0].describe }, { asset_id: PIP, shows: CAST[1].describe }], cast: CAST.map(({ id, name, describe, asset_id }) => ({ id, name, describe, asset_id })),
      show: { id: SHOW, name: "Snow Pals", episode: EP1, scene: 2, at: after === "start" ? 0.5 : 1.5 } };
    const r = await runShortsJob(d.sb, deps, { id: "j9", user_id: U, lease_token: "t9", credits_reserved: 97, options: { endpoint: SHORTS_ENDPOINT, shorts }, progress: {} }, h as any);
    return { r, cuts, posts, puts, progress, uploads };
  };
  const between = await run("j1");
  assert.equal(between.r, "done");
  assert.equal(between.progress.join.way, "frames"); assert.deepEqual([between.progress.join.before, between.progress.join.after], ["j1", "j2"]);
  assert.equal(between.cuts.length, 2); assert.ok(between.cuts[0].includes("-sseof"), "the last frame of the scene before"); assert.ok(between.cuts[1].includes("-frames:v"), "the first frame of the scene after");
  assert.equal(between.posts.length, 1); assert.equal(between.posts[0].path, "/alibaba/wan-3.0/image-to-video");
  assert.deepEqual([between.posts[0].body.image_url, between.posts[0].body.end_image_url], ["https://hf/frame-1.jpg", "https://hf/frame-2.jpg"]);
  assert.match(between.posts[0].body.prompt, /starts exactly on the given first frame and ends exactly on the given last frame/);
  assert.equal(between.puts.length, 2);
  // put before the first scene: no frame to start from, so the cast's pictures go, then scene one's first frame as the end
  const first = await run("start");
  assert.equal(first.progress.join.way, "reference"); assert.equal(first.posts[0].path, "/alibaba/wan-3.0/reference-to-video");
  assert.equal(first.posts[0].body.image_urls.length, 3); assert.equal(first.posts[0].body.image_urls[2], "https://hf/frame-1.jpg");
  assert.match(first.posts[0].body.prompt, /Reference picture 3 is where it ends/);
});

test("characters that talk: a voice made for each from its description, three to pick from, kept; free to the person, a limit an hour", async () => {
  forgetVoices();
  const d = db({ studio_shows: [show()], studio_assets: [picture(FOX), picture(PIP)], studio_jobs: [] });
  const c = claude(); const asked: string[] = [];
  const deps: any = { env: ENV, fetch: async (url: string, init: any) => { if (/anthropic/.test(url)) { asked.push(JSON.parse(init.body).messages[0].content); return new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify({ voice: "A high, bubbly cartoon voice for a penguin character in an animated comedy." }) }], usage: {} }), { status: 200 }); } return c.fetch(url, init); },
    design: async (t: string) => { asked.push(`design:${t}`); return [0, 1, 2].map((i) => ({ audio: Buffer.from(`mp3-${i}`.repeat(400)), seconds: 11 + i })); }, trim: async (b: Buffer) => Buffer.from(`ref:${b.length}`) };
  const s1 = await makeVoice(d.sb, deps, U, await readShow(d.sb, U, SHOW), "m-pip", { sounds: "squeaky and fast" }, Date.UTC(2026, 11, 11, 1));
  const pip = s1.cast.find((m) => m.id === "m-pip")!;
  assert.equal(pip.voice_options!.length, 3); assert.equal(pip.voice!.key, pip.voice_options![0].key);
  assert.match(pip.voice!.ref_key, /-ref\.mp3$/); assert.equal(pip.voice!.describe, "A high, bubbly cartoon voice for a penguin character in an animated comedy.");
  assert.match(asked[0], /a round blue penguin chick[\s\S]*squeaky and fast/, "the voice is written from the character and how the person says it should sound");
  assert.ok(d.files.has(`studio-outputs/${pip.voice!.key}`) && d.files.has(`studio-outputs/${pip.voice!.ref_key}`));
  assert.equal((await readShow(d.sb, U, SHOW)).cast.find((m) => m.id === "m-pip")!.voice!.key, pip.voice!.key, "kept with the show");
  const s2 = await pickVoice(d.sb, U, s1, "m-pip", 2);
  assert.equal(s2.cast.find((m) => m.id === "m-pip")!.voice!.key, pip.voice_options![2].key);
  await assert.rejects(pickVoice(d.sb, U, s2, "m-pip", 7), (e: any) => e.code === "voice_unknown");
  for (let k = 0; k < 19; k++) await makeVoice(d.sb, deps, U, s2, "m-fox", {}, Date.UTC(2026, 11, 11, 1, 1));
  // full: what the limit is and when there is room again (Dec 30 2026: told only "try again later", someone pressed 16 more times)
  const at = (h: number, m: number, s = 0) => Date.UTC(2026, 11, 11, h, m, s), press = (now: number, more: any = {}) => makeVoice(d.sb, { ...deps, ...more }, U, s2, "m-fox", {}, now), full = (words: string) => (e: any) => { assert.deepEqual([e.code, e.status, e.message], ["voices_many", 429, words]); return true; };
  await assert.rejects(press(at(1, 2)), full("You've used all 20 tries for this hour. You can make another in 58 minutes."));
  await assert.rejects(press(at(1, 36), { whenFull: "Your film doesn't need it." }), full("You've used all 20 tries for this hour. You can make another in 24 minutes. Your film doesn't need it."));
  await assert.rejects(press(at(1, 59, 1)), full("You've used all 20 tries for this hour. You can make another in 1 minute."));
  await press(at(2, 0)); // the pressing in between made nobody wait longer: the time it said is the time
  await assert.rejects(press(at(2, 0, 30)), full("You've used all 20 tries for this hour. You can make another in 1 minute."), "one was free, and it was used");
  await press(at(2, 1));
});

test("characters that talk: the person's lines or the writer's, the voice way, each voice tied to its picture, the lines checked by ear", async () => {
  const PLAN4 = { ...PLAN, shots: [...PLAN.shots, "They laugh in the snow."] };
  // the input keeps the person's lines; none, or more words than fit, is refused with what to do
  const raw = { format: "animated_story", idea: "They find a flower", seconds: 15, talk: "own", lines: [{ who: "m-fox", text: "Look, Pip! The bunny loves the flower!" }, { who: "m-pip", text: "Ooh! Can we find one too?" }] };
  const input: any = checkInput(raw, null, { lengths: [15, 30] });
  assert.equal(input.talk, "own"); assert.equal(input.lines.length, 2);
  assert.throws(() => checkInput({ ...raw, lines: [] }, null, { lengths: [15, 30] }), (e: any) => e.code === "lines_none");
  assert.throws(() => checkInput({ ...raw, lines: [{ who: "m-fox", text: "word ".repeat(20) }, { who: "m-pip", text: "word ".repeat(20) }] }, null, { lengths: [15, 30] }), (e: any) => e.code === "lines_long");
  assert.ok(checkInput({ ...raw, seconds: 30, lines: [{ who: "m-fox", text: "word ".repeat(20) }, { who: "m-pip", text: "word ".repeat(20) }] }, null, { lengths: [15, 30] }), "the same lines fit 30 s");
  assert.throws(() => checkInput({ ...raw, lines: [{ who: "m-fox", text: "word ".repeat(40) }] }, null, { lengths: [15, 30] }), (e: any) => e.code === "line_long", "a long line is refused, never cut");
  input.cast = CAST.map(({ id, name, describe, asset_id }, i) => ({ id, name, describe, asset_id, voice: `voice-${i}.mp3` }));
  // the writer is given the lines to place, word for word; or told to write them within the words that fit
  assert.match(talkLine(input), /Use exactly these lines, word for word[\s\S]*picture 1 says "Look, Pip! The bunny loves the flower!"; picture 2 says "Ooh! Can we find one too\?"/);
  assert.match(talkLine({ ...input, talk: "write" }), /write their `lines`, at most 33 words/);
  assert.match(writerMessage(input), /The characters speak/); assert.doesNotMatch(writerMessage(input), /Nobody speaks/);
  // the person's lines are kept as they wrote them, whatever the writer sends back; the writer's are checked
  const plan = checkPlan({ ...PLAN4, lines: [{ who: 2, text: "changed" }] }, input);
  assert.deepEqual(plan.lines, [{ who: 1, text: "Look, Pip! The bunny loves the flower!" }, { who: 2, text: "Ooh! Can we find one too?" }]);
  assert.throws(() => checkPlan({ ...PLAN4, lines: [] }, { ...input, talk: "write" }), (e: any) => e.code === "shorts_plan_silent");
  assert.deepEqual(checkPlan({ ...PLAN4, lines: [{ who: 9, text: "x" }, { who: 2, text: "Hello there" }] }, { ...input, talk: "write" }).lines, [{ who: 2, text: "Hello there" }]);
  assert.equal(checkPlan(PLAN4, { format: "animated_story", idea: "x x x x", seconds: 15, speed: "standard", character: null } as any).lines, undefined, "an AI Short has no lines");
  // the prompt: each reference audio is the voice of its picture; the lines with who says them; no "nobody speaks"
  const p = videoPrompt(input, plan, { voices: [1, 2] });
  assert.match(p, /reference audio 1 is the voice of reference picture 1; reference audio 2 is the voice of reference picture 2/);
  assert.match(p, /the small orange fox cub with a red scarf \(reference picture 1\) says "Look, Pip! The bunny loves the flower!" Then the round blue penguin chick with a green bobble hat \(reference picture 2\) says "Ooh! Can we find one too\?"/);
  assert.doesNotMatch(p, /Nobody speaks/);
  const rq = engineRequest(input, p, ["https://p/1.jpg", "https://p/2.jpg"], null, ["https://a/1.mp3", "https://a/2.mp3"]);
  assert.equal(rq.endpoint, "alibaba/wan-3.0/reference-to-video"); assert.deepEqual(rq.body.audio_urls, ["https://a/1.mp3", "https://a/2.mp3"]); assert.equal(rq.usd, 0.75, "the same price");
  // a scene that talks never starts on a frame: the engine takes a frame or reference audio, not both
  const sc = (id: string, cast: string[]) => ({ job_id: id, key: `${U}/${id}/t/1.mp4`, cast });
  assert.equal(joinWay(sc("a", ["m-fox", "m-pip"]), null, ["m-fox", "m-pip"], { talk: true }).way, "reference");
  // by ear: most of the words must be heard
  assert.equal(linesVerdict(plan.lines!, "Look Pip the bunny loves the flower. Ooh can we find one too?"), null);
  assert.equal(linesVerdict(plan.lines!, "Look at that.")!.why, "lines");
});

test("a talking scene through the job: the voices handed over once, the voice way with the frame before as a picture, a take that drops its lines is made again", async () => {
  const d = db({ studio_shows: [show()], studio_assets: [picture(FOX), picture(PIP)], studio_jobs: [scene("j1", EP1, 1, "2026-12-10T01:00:00Z", { title: "One" })] });
  d.tables.studio_jobs[0].options.shorts.cast = CAST.map(({ id, name, describe, asset_id }) => ({ id, name, describe, asset_id }));
  d.files.set(`studio-outputs/${d.tables.studio_jobs[0].outputs[0].key}`, Buffer.from("film j1"));
  for (const k of ["fox", "pip"]) d.files.set(`studio-outputs/${U}/voice-${k}-ref.mp3`, Buffer.from(`voice ${k}`));
  const posts: any[] = [], uploads: string[] = [], revoiced: any[] = []; let progress: any = {}, hears = 0;
  const h = { renew: async (p: any) => { progress = { ...progress, ...p }; }, fail: async (code: string) => `failed:${code}`,
    hf: async (path: string, init: any = {}) => {
      if (path === "/files/generate-upload-url") { const t = JSON.parse(init.body).content_type; uploads.push(t); return { status: 200, body: { upload_url: `https://put/${uploads.length}`, public_url: `https://hf/${uploads.length}.${t === "audio/mpeg" ? "mp3" : "jpg"}` } }; }
      if (init.method === "POST") { posts.push({ path, body: JSON.parse(init.body) }); return { status: 200, body: { request_id: `r${posts.length}` } }; }
      return { status: 200, body: { status: "completed", video: { url: "https://cdn/take.mp4" } } }; } };
  const deps: any = { env: ENV, sleep: async () => undefined, now: () => Date.UTC(2026, 11, 11, 2), small,
    fetch: async (url: string, init: any = {}) => (init.method === "PUT" ? new Response("", { status: 200 }) : new Response(Buffer.from(`bytes:${url}`), { status: 200 })),
    write: async (_d: any, input: any) => checkPlan({ ...PLAN, shots: [...PLAN.shots, "They laugh."], lines: [] }, input),
    run: async (args: string[]) => { await writeFile(args[args.length - 1], Buffer.from("x")); }, probe: async () => ({ seconds: 15.02, audio: true }), frames: async () => [Buffer.from("f1")],
    check: async () => ({ ok: true, why: null, note: "" }),
    heard: async () => (++hears === 1 ? "mumble mumble" : "Look Pip the bunny loves the flower. Ooh can we find one too?"),
    revoice: async (_sb: any, _d: any, job: any, o: any) => { revoiced.push({ job: job.id, ...o }); const f = `${o.dir}/rv.mp4`; await writeFile(f, Buffer.from("revoiced film")); return f; } };
  const cast = CAST.map(({ id, name, describe, asset_id }, i) => ({ id, name, describe, asset_id, voice: `${U}/voice-${i ? "pip" : "fox"}-ref.mp3` }));
  const shorts = { format: "animated_story", idea: "They find a flower", seconds: 15, speed: "standard", character: null, talk: "own",
    lines: [{ who: "m-fox", text: "Look, Pip! The bunny loves the flower!" }, { who: "m-pip", text: "Ooh! Can we find one too?" }],
    references: [{ asset_id: FOX, shows: CAST[0].describe }, { asset_id: PIP, shows: CAST[1].describe }], cast, show: { id: SHOW, name: "Snow Pals", episode: EP1, scene: 2, at: 2 } };
  const r = await runShortsJob(d.sb, deps, { id: "j7", user_id: U, lease_token: "t7", credits_reserved: 97, options: { endpoint: SHORTS_ENDPOINT, shorts }, progress: {} }, h as any);
  assert.equal(r, "done");
  assert.equal(progress.join.way, "reference", "a talking scene does not start on the frame: it is a picture");
  assert.deepEqual(uploads, ["image/jpeg", "audio/mpeg", "audio/mpeg"], "the frame before and the two voices, handed over once");
  assert.equal(posts.length, 2, "the first take dropped its lines and was made again");
  for (const p of posts) {
    assert.equal(p.path, "/alibaba/wan-3.0/reference-to-video");
    assert.equal(p.body.image_urls.length, 3, "the two characters, then the frame the scene starts from");
    assert.deepEqual(p.body.audio_urls, ["https://hf/2.mp3", "https://hf/3.mp3"]);
    assert.match(p.body.prompt, /reference audio 1 is the voice of reference picture 1; reference audio 2 is the voice of reference picture 2/);
    assert.match(p.body.prompt, /Reference picture 3 is where this video starts/);
    assert.match(p.body.prompt, /says "Look, Pip! The bunny loves the flower!" Then/);
  }
  assert.equal(progress.verdicts[0].why, "lines"); assert.equal(progress.verdicts[1].ok, true);
  // two characters spoke: the passed take (only it) is re-voiced, and the re-voiced film is the one kept
  assert.equal(revoiced.length, 1); assert.deepEqual(revoiced[0].lines.map((l: any) => l.who), [1, 2]); assert.equal(revoiced[0].cast[1].voice, `${U}/voice-pip-ref.mp3`);
  assert.match(String(revoiced[0].file), /take-2\.mp4$/);
  const kept = [...d.files.entries()].find(([k]) => /j7\/t7\/1\.mp4$/.test(k));
  assert.equal(String(kept?.[1]), "revoiced film");
});

test("a talking scene through the quote: its lines are kept, and a speaker with no voice is refused by name", async () => {
  forgetScreens(); forgetLooks();
  const voiced = CAST.map((m, i) => ({ ...m, voice: { key: `${U}/v${i}.mp3`, ref_key: `${U}/v${i}-ref.mp3`, seconds: 11, describe: "a voice", made_at: "2026-12-11T00:00:00Z" } }));
  const ask = (cast: any[], body: any) => { const d = db({ studio_shows: [show({ cast })], studio_assets: [picture(FOX), picture(PIP)], studio_jobs: [] }); const c = claude(); return quoteShorts(d.sb, U, body, PLANS, { admin: true, env: ENV, deps: { fetch: c.fetch, small } }); };
  const body = { show: { id: SHOW }, cast: ["m-fox", "m-pip"], idea: "They build a snow fort and it falls on them", seconds: 15, talk: "own", lines: [{ who: "m-fox", text: "Look, our fort is huge!" }, { who: "m-pip", text: "Oh no, it is wobbling!" }] };
  await assert.rejects(ask(CAST, body), (e: any) => e.code === "voice_missing" && /Finn and Pip have no voice yet/.test(e.message));
  const q: any = await ask(voiced, body);
  const input = q.options.shorts as ShortsInput;
  assert.equal(input.talk, "own"); assert.deepEqual(input.lines, body.lines, "the lines are kept as written");
  assert.deepEqual(input.cast!.map((m) => m.voice), [`${U}/v0-ref.mp3`, `${U}/v1-ref.mp3`], "each speaker's voice goes with the scene");
  const silent: any = await ask(voiced, { ...body, talk: undefined, lines: undefined });
  assert.equal(silent.options.shorts.talk, undefined); assert.equal(silent.credits, 112); assert.equal(q.credits, 124, "two characters talking: re-voiced, 124 (owner, Dec 12 2026)");
  await assert.rejects(ask(voiced, { ...body, lines: [{ who: "m-owl", text: "Hoot hoot hoot" }] }), (e: any) => e.code === "lines_who");
});

test("a voice when the description cannot be written or is refused: each character gets its own preset, and the description used is the one kept", async () => {
  forgetVoices();
  const d = db({ studio_shows: [show()], studio_assets: [picture(FOX), picture(PIP)], studio_jobs: [] });
  const tried: string[] = [];
  const deps: any = { env: ENV, log: () => undefined,
    fetch: async () => new Response(JSON.stringify({ content: [{ type: "text", text: "{\"voice\": \"A cut-off answ" }], usage: {}, stop_reason: "max_tokens" }), { status: 200 }),
    design: async (t: string) => { tried.push(t); return /refuse/.test(t) ? [] : [0, 1, 2].map((i) => ({ audio: Buffer.from(`mp3-${i}`.repeat(400)), seconds: 11 })); }, trim: async (b: Buffer) => b };
  let s1 = await makeVoice(d.sb, deps, U, await readShow(d.sb, U, SHOW), "m-fox", {}, Date.UTC(2026, 11, 11, 2));
  s1 = await makeVoice(d.sb, deps, U, s1, "m-pip", {}, Date.UTC(2026, 11, 11, 2));
  const [fox, pip] = ["m-fox", "m-pip"].map((id) => s1.cast.find((m) => m.id === id)!.voice!);
  assert.notEqual(fox.describe, pip.describe, "two characters never share one voice description");
  assert.ok(fox.describe.startsWith("A bright, cheerful") && pip.describe.startsWith("A high-pitched, bubbly"), "the presets, by place in the cast");
  // a written description the service refuses: the preset is used, and kept as the description
  const deps2 = { ...deps, fetch: async () => new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify({ voice: "please refuse this one" }) }], usage: {} }), { status: 200 }) };
  const s2 = await makeVoice(d.sb, deps2, U, s1, "m-pip", {}, Date.UTC(2026, 11, 11, 2, 1));
  assert.deepEqual(tried.slice(-2), ["please refuse this one", s2.cast.find((m) => m.id === "m-pip")!.voice!.describe]);
});

test("a voice is written to be told apart from the voices the show already has", async () => {
  forgetVoices();
  const withFinn = CAST.map((m) => (m.id === "m-fox" ? { ...m, voice: { key: "k", ref_key: "r", seconds: 11, describe: "A high, bright, bubbly cartoon voice for a fox character.", made_at: "2026-12-11T00:00:00Z" } } : m));
  const d = db({ studio_shows: [show({ cast: withFinn })], studio_assets: [picture(FOX), picture(PIP)], studio_jobs: [] });
  const asked: any[] = [];
  const deps: any = { env: ENV, log: () => undefined,
    fetch: async (_u: string, init: any) => { asked.push(JSON.parse(init.body)); return new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify({ voice: "A low, slow, raspy cartoon voice for a penguin character in an animated comedy." }) }], usage: {} }), { status: 200 }); },
    design: async () => [0, 1, 2].map((i) => ({ audio: Buffer.from(`mp3-${i}`.repeat(400)), seconds: 11 })), trim: async (b: Buffer) => b };
  await makeVoice(d.sb, deps, U, await readShow(d.sb, U, SHOW), "m-pip", {}, Date.UTC(2026, 11, 11, 3));
  assert.match(asked[0].messages[0].content, /The voices the show already has, which this one must not sound like: Finn: A high, bright, bubbly cartoon voice for a fox character\./);
  assert.match(asked[0].system, /clearly different from every one of them in at least two of pitch/);
  assert.doesNotMatch(asked[0].messages[0].content, /Pip: /, "not told about its own voice");
});


import { forgetPersonalities, setPersonality, writePersonalities } from "../src/studio-cartoon.js";
import { PLAN_SCHEMA, SHOW_PLAN_SCHEMA, STORY_RULES, beatPlan, storyScene, writePlan } from "../src/studio-shorts.js";

const storyInput = (o: any = {}): ShortsInput => ({ format: "animated_story", idea: "Finn stacks a tall snowball tower to show off", seconds: 15, speed: "standard", character: null,
  cast: [{ id: "m-fox", name: "Finn", describe: CAST[0].describe, asset_id: FOX, personality: "A show-off who is sure every plan works; always says \"Watch this!\"" }, { id: "m-pip", name: "Pip", describe: CAST[1].describe, asset_id: PIP, personality: "Calm and deadpan, always right at the worst moment." }],
  show: { id: SHOW, name: "Snow Pals", episode: EP1, scene: 1 }, references: [{ asset_id: FOX, shows: CAST[0].describe }, { asset_id: PIP, shows: CAST[1].describe }], ...o });

test("a show's story scene is written to be followed: the idea kept, the goal said, every moment caused, one gag in 15 s, an ending by its place", () => {
  const alone = writerMessage(storyInput());
  assert.ok(storyScene(storyInput()));
  assert.ok(alone.includes(STORY_RULES));
  assert.match(alone, /a five-year-old must be able to follow it[\s\S]*Keep the person's idea[\s\S]*Say the goal plainly[\s\S]*Cause and effect, every shot[\s\S]*No magic, coincidence or secret helper[\s\S]*The ending comes from what the viewer already saw/);
  assert.match(alone, /is a trait, not something that must happen here[\s\S]*at most once[\s\S]*Nothing happens off screen/);
  assert.match(alone, /ONE clear gag[\s\S]*8-12 s it goes wrong BECAUSE of the try[\s\S]*12-15 s the punchline[\s\S]*`spine\.ending` is "button"/);
  assert.match(alone, /Work in this order\. First `spine`[\s\S]*Then `setups`[\s\S]*and `joke`/);
  assert.match(alone, /How this scene gets its laugh[\s\S]*Pick ONE joke technique[\s\S]*The laugh lands on a cut[\s\S]*Setups and payoffs[\s\S]*poses and faces/);
  assert.match(alone, /A gentle comedy scene for all ages/); assert.doesNotMatch(alone, /Calm pace|sweet payoff/);
  assert.match(alone, /Picture 1, "Finn": a small orange fox cub with a red scarf \(how it acts: A show-off/);
  const between = writerMessage(storyInput(), [], ["The Tower: Finn builds."], ["The Fall: it falls."]);
  assert.match(between, /does NOT finish the story[\s\S]*`spine\.ending` is "cliffhanger"/);
  assert.match(between, /a NEW one caused by how the scene before ended/);
  assert.match(beatPlan(30, false), /10-17 s BECAUSE OF THAT a second, bigger try built on what failed/);
  // a rewrite is told what the reader could not follow
  assert.match(writerMessage(storyInput(), [], [], [], ["Shot 3: why does the wind stack the bricks?"]), /could not follow it, or broke a rule: Shot 3: why does the wind stack the bricks\?/);
  // lines carry the story: the goal, the plan, then the punchline
  assert.match(talkLine(storyInput({ talk: "write" })), /about 21 words in all and never more than 33[\s\S]*the first line says the goal, a line says the plan/);
  const plain = writerMessage({ ...storyInput(), cast: undefined, show: undefined } as any);
  assert.doesNotMatch(plain, /five-year-old must|spine/); assert.match(plain, /Calm pace/);
  assert.equal(storyScene(storyInput({ format: "sing_along" })), false);
});

/** Claude for the writer and the cold reader, told apart by what they are asked. */
function writerAndReader(plans: any[], reads: any[]) {
  const asked: any[] = [];
  return { asked, fetch: async (_u: string, init: any) => { const b = JSON.parse(init.body); asked.push(b);
    const a = /cartoon scene for small children/.test(String(b.system)) ? reads.shift() : plans.shift();
    if (a === undefined) return new Response("no", { status: 500 });
    return new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify(a) }], usage: {} }), { status: 200 }); } };
}
const PLAN_A = { spine: { want: "a fort", obstacle: "wind", plant: "a log", ending: "button", last_beat: "the hat on top" }, setups: [{ setup: "a log", setup_shot: 1, payoff: "the log rolls", payoff_shot: 4 }], joke: { technique: "take", gag: "Pip stares", laugh_shot: 5 }, title: "Fort", caption: "x", shots: ["a", "b", "c", "d", "e"], sound: "s", lyrics: "", night: false, place: "", look: "", lines: [] };

test("a story scene is read cold before it is filmed: clear, it goes as written; not clear, it is written once more with what was not followed", async () => {
  const ok = writerAndReader([PLAN_A], [{ retell: "Finn wants a fort.", problems: [], idea_kept: true, clear: true }]);
  const p1 = await writePlan({ env: ENV, log: () => undefined, fetch: ok.fetch } as any, storyInput(), U);
  assert.equal(ok.asked.length, 2); assert.deepEqual(ok.asked[0].output_config.format.schema, SHOW_PLAN_SCHEMA);
  assert.equal(Object.keys(ok.asked[0].output_config.format.schema.properties)[0], "spine");
  assert.match(ok.asked[1].messages[0].content, /The shots:\n1\. a[\s\S]*Nobody speaks\.[\s\S]*The idea it was written from: Finn stacks/);
  assert.doesNotMatch(ok.asked[1].messages[0].content, /spine|a fort/, "the reader is not given the writer's plan");
  assert.match(ok.asked[1].system, /a thing finished, moved or fixed off screen[\s\S]*Jokes a child gets are not problems/);
  assert.deepEqual(p1.spine, PLAN_A.spine); assert.equal(p1.read!.clear, true); assert.equal(p1.rewrites, undefined);
  const PLAN_B = { ...PLAN_A, title: "Fort 2" };
  const bad = writerAndReader([PLAN_A, PLAN_B], [{ retell: "?", problems: ["Shot 3: why does the wind stack the bricks?"], idea_kept: false, clear: false }, { retell: "ok", problems: [], idea_kept: true, clear: true }]);
  const logs: string[] = [];
  const p2 = await writePlan({ env: ENV, log: (l: string) => logs.push(l), fetch: bad.fetch } as any, storyInput(), U);
  assert.equal(p2.title, "Fort 2"); assert.equal(p2.rewrites, 1); assert.equal(p2.read!.clear, true);
  assert.match(bad.asked[2].messages[0].content, /could not follow it, or broke a rule: Shot 3: why does the wind stack the bricks\?/);
  assert.ok(logs.some((l) => /table read: fix/.test(l)));
  // a reader that says clear while the idea was changed is not clear
  const flip = writerAndReader([PLAN_A, PLAN_B], [{ retell: "x", problems: [], idea_kept: false, clear: true }, { retell: "x", problems: [], idea_kept: true, clear: true }]);
  assert.equal((await writePlan({ env: ENV, log: () => undefined, fetch: flip.fetch } as any, storyInput(), U)).rewrites, 1);
  // a reader that fails leaves the scene as written; an AI Short is never read
  const none = writerAndReader([PLAN_A], []);
  const p3 = await writePlan({ env: ENV, log: () => undefined, fetch: none.fetch, sleep: async () => undefined } as any, storyInput(), U);
  assert.equal(p3.title, "Fort"); assert.equal(p3.read, undefined);
  const plainAsk = writerAndReader([{ ...PLAN_A, spine: undefined }], []);
  await writePlan({ env: ENV, log: () => undefined, fetch: plainAsk.fetch } as any, { ...storyInput(), cast: undefined, show: undefined } as any, U);
  assert.equal(plainAsk.asked.length, 1); assert.deepEqual(plainAsk.asked[0].output_config.format.schema, PLAN_SCHEMA);
  assert.equal(checkPlan(PLAN_A, { ...storyInput(), cast: undefined, show: undefined } as any).spine, undefined, "an AI Short keeps no spine");
});

test("a scene that ended on an open question hands it to the next scene and to the ideas", async () => {
  const s1 = scene("j1", EP1, 1, "2026-12-10T01:00:00Z");
  s1.progress.plan = { ...s1.progress.plan, shots: ["opens", "ends here"], spine: { want: "w", obstacle: "o", plant: "p", ending: "cliffhanger", last_beat: "the tower tips toward Pip" } } as any;
  const d = db({ studio_jobs: [s1] });
  const s = await storyOf(d.sb, U, { id: SHOW, name: "Snow Pals", episode: EP1, scene: 2 });
  assert.match(s.scene[0], /It left this open, for this scene to answer: the tower tips toward Pip/);
  assert.equal(episodesOf([s1])[0].scenes[0].left_open, "the tower tips toward Pip");
});

test("each character gets a personality, written for the cast at once and opposite to the ones it has; the person's own words win", async () => {
  forgetPersonalities();
  const withPip = CAST.map((m) => (m.id === "m-pip" ? { ...m, personality: "Calm and deadpan, always right at the worst moment." } : m));
  const d = db({ studio_shows: [show({ cast: withPip })] });
  const asked: any[] = [];
  const deps: any = { env: ENV, log: () => undefined, fetch: async (_u: string, init: any) => { asked.push(JSON.parse(init.body)); return new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify({ characters: [{ name: "Finn", personality: "A show-off sure every plan works; always says \"Watch this!\"" }, { name: "Pip", personality: "must not replace" }] }) }], usage: {} }), { status: 200 }); } };
  const s = await writePersonalities(d.sb, deps, U, await readShow(d.sb, U, SHOW));
  assert.match(asked[0].messages[0].content, /Pip: a round blue penguin chick with a green bobble hat \(personality, keep it: Calm and deadpan/);
  assert.match(asked[0].messages[0].content, /Write the personality of: Finn\./);
  assert.match(asked[0].system, /clear opposites/);
  assert.equal(s.cast[0].personality, "A show-off sure every plan works; always says \"Watch this!\"");
  assert.equal(s.cast[1].personality, "Calm and deadpan, always right at the worst moment.", "a written one is kept");
  // nothing more to write: no ask
  await writePersonalities(d.sb, deps, U, await readShow(d.sb, U, SHOW)); assert.equal(asked.length, 1);
  // the person's own words; empty clears it; too short is refused with words
  const own = await setPersonality(d.sb, await readShow(d.sb, U, SHOW), "m-fox", "  Grumpy   but secretly kind ");
  assert.equal(own.cast[0].personality, "Grumpy but secretly kind");
  await assert.rejects(setPersonality(d.sb, own, "m-fox", "odd"), (e: any) => e.code === "personality_short");
  assert.equal((await setPersonality(d.sb, own, "m-fox", "")).cast[0].personality, null);
  // a failed ask leaves the show as it was, and the scene is written without
  const bad: any = { env: ENV, log: () => undefined, fetch: async () => new Response("no", { status: 500 }) };
  const same = await writePersonalities(d.sb, bad, U, await readShow(d.sb, U, SHOW));
  assert.equal(same.cast[0].personality, null);
});

test("the page's prices: a story look's scene at the story price, the one-take look at the AI Short's", () => {
  const cfg: any = cartoonConfig(0.0161);
  assert.deepEqual(cfg.prices.map((p: any) => p.credits), [112, 213]);
  assert.deepEqual(cfg.prices_by_look.animated_story.map((p: any) => p.credits), [112, 213]);
  assert.deepEqual(cfg.prices_by_look.anime.map((p: any) => p.credits), [112, 213]);
  // owner, Dec 12 2026: "Yes, 213" for a 30 s story scene; the sing-along (no story writing) keeps its price
  assert.deepEqual(cfg.prices_by_look.sing_along.map((p: any) => p.credits), [97, 191]);
  assert.deepEqual(cfg.prices_by_look.sing_along.map((p: any) => p.credits), [97, 191]);
});


// ---------------------------------------------------------------------------------------------------
// The full story pipeline (docs/shorts-studio/STORY_PIPELINE_PLAN.md, Dec 11 2026)
// ---------------------------------------------------------------------------------------------------
import { BIBLE_SCHEMA, forgetBibles, memoryOf, overlap, pickIdeas, sceneBible, setBible, writeBible } from "../src/studio-cartoon.js";
import { COLD_SCHEMA, TECHNIQUES, bibleText, memoryText, storyProblems } from "../src/studio-shorts.js";

const BIBLE_OUT = { logline: "Two snow friends who never agree on how to play.", world: "A snowy hill by a frozen pond.", rules: ["animals talk", "nothing magic happens"], tone: "Gentle, quick, silly.", relationships: "Finn rushes in; Pip sighs and is right.",
  places: ["the hill", "the pond"], running_gags: [{ gag: "Finn says \"Watch this!\"", every: "at most once an episode" }], banned: ["anyone getting hurt", "magic"],
  characters: [{ name: "Finn", want: "to be the best at everything", flaw: "rushes in without looking", fear: "being laughed at", filter: "everything is a contest", voice: ["short loud sentences", "brags"], samples: ["Watch this!", "Easy peasy!"], poses: ["chest puffed out"], never: ["admits a mistake first"] },
    { name: "Pip", want: "a quiet afternoon", flaw: "too calm to warn anyone in time", fear: "loud noises", filter: "everything is a little silly", voice: ["slow", "deadpan"], samples: ["Told you.", "Hm."], poses: ["flat stare at the camera"], never: ["shouts"] }] };
const ask = (answers: any[]) => { const asked: any[] = []; return { asked, fetch: async (_u: string, init: any) => { const b = JSON.parse(init.body); asked.push(b); const a = answers.shift(); if (a === undefined) return new Response("no", { status: 500 }); return new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify(a) }], usage: {} }), { status: 200 }); } }; };

test("the show bible is written once for the whole cast, kept on the show, and only the new character's part is added later", async () => {
  forgetBibles();
  const d = db({ studio_shows: [show()] });
  const a = ask([BIBLE_OUT]);
  const s1 = await writeBible(d.sb, { env: ENV, log: () => undefined, fetch: a.fetch } as any, U, await readShow(d.sb, U, SHOW));
  assert.equal(a.asked[0].model, "claude-sonnet-5-5"); assert.deepEqual(a.asked[0].output_config.format.schema, BIBLE_SCHEMA);
  assert.match(a.asked[0].system, /show bible[\s\S]*Never write something that happens the same way every time[\s\S]*opposites[\s\S]*children's cartoon/);
  assert.equal(s1.bible!.logline, BIBLE_OUT.logline); assert.deepEqual(s1.bible!.characters.map((c) => c.id), ["m-fox", "m-pip"]);
  assert.equal(d.tables.studio_shows[0].bible.characters[1].filter, "everything is a little silly");
  // written: nothing is asked again
  await writeBible(d.sb, { env: ENV, log: () => undefined, fetch: a.fetch } as any, U, await readShow(d.sb, U, SHOW));
  assert.equal(a.asked.length, 1);
  // a third character: only its part, the show's part kept as it was
  d.tables.studio_shows[0].cast = [...CAST, member("m-owl", "Olive", "a grey owl with round glasses", OWL)];
  const b = ask([{ ...BIBLE_OUT, logline: "SOMETHING ELSE", characters: [{ ...BIBLE_OUT.characters[0], name: "Olive", filter: "everything is a puzzle" }] }]);
  const s2 = await writeBible(d.sb, { env: ENV, log: () => undefined, fetch: b.fetch } as any, U, await readShow(d.sb, U, SHOW));
  assert.match(b.asked[0].messages[0].content, /Write the parts of: Olive\./); assert.match(b.asked[0].messages[0].content, /must contrast with: Finn sees the world as everything is a contest/);
  assert.equal(s2.bible!.logline, BIBLE_OUT.logline, "the show's part is kept"); assert.equal(s2.bible!.characters.find((c) => c.id === "m-owl")!.filter, "everything is a puzzle");
  // a scene's bible has only its characters
  assert.deepEqual(sceneBible(s2, ["m-pip"])!.characters.map((c) => c.id), ["m-pip"]);
  // an answer missing what the writer needs leaves the show as it was
  forgetBibles(); const d2 = db({ studio_shows: [show()] }), logs: string[] = [];
  const s3 = await writeBible(d2.sb, { env: ENV, log: (l: string) => logs.push(l), fetch: ask([{ ...BIBLE_OUT, characters: [{ name: "Finn", want: "", flaw: "", fear: "", filter: "", voice: [], samples: [], poses: [], never: [] }] }]).fetch } as any, U, await readShow(d2.sb, U, SHOW));
  assert.equal(s3.bible ?? null, null); assert.ok(logs.some((l) => /bible not written/.test(l)));
});

test("the person changes the bible; their words are kept and a character keeps what the writer needs", async () => {
  forgetBibles();
  const d = db({ studio_shows: [show()] });
  const s1 = await writeBible(d.sb, { env: ENV, log: () => undefined, fetch: ask([BIBLE_OUT]).fetch } as any, U, await readShow(d.sb, U, SHOW));
  const s2 = await setBible(d.sb, s1, { show: { tone: "Loud and fast." }, characters: [{ id: "m-pip", never: ["runs"] }] });
  assert.equal(s2.bible!.tone, "Loud and fast."); assert.equal(s2.bible!.logline, BIBLE_OUT.logline); assert.deepEqual(s2.bible!.characters[1].never, ["runs"]); assert.ok(s2.bible!.edited_at);
  await assert.rejects(setBible(d.sb, s2, { characters: [{ id: "m-fox", flaw: "" }] }), (e: any) => e.code === "bible_character_short");
  await assert.rejects(setBible(d.sb, { ...s2, bible: null }, {}), (e: any) => e.code === "bible_none");
});

test("the writer gets the bible, the series memory and the comedy rules; the drama look gets a big moment instead", () => {
  const bible: any = { ...BIBLE_OUT, characters: BIBLE_OUT.characters.map((c, i) => ({ ...c, id: i ? "m-pip" : "m-fox" })) };
  const msg = writerMessage(storyInput({ bible }), [], [], [], [], [{ title: "The Tower", technique: "take", gag: "Pip stares", ending: "Finn under snow" }]);
  assert.match(msg, /The show bible, which every scene keeps to\. Two snow friends[\s\S]*Never in this show: anyone getting hurt; magic/);
  assert.match(msg, /Picture 2 \("Pip"\): wants a quiet afternoon; flaw: too calm to warn anyone in time[\s\S]*talks: slow; deadpan \(for example: "Told you\.", "Hm\."\)[\s\S]*never: shouts/);
  assert.match(msg, /must not repeat \(a different joke technique[\s\S]*"The Tower": technique take, gag: Pip stares, ending: Finn under snow/);
  assert.match(msg, /How this scene gets its laugh/);
  const drama = writerMessage(storyInput({ format: "anime" }));
  assert.match(drama, /lands its big moment/); assert.doesNotMatch(drama, /gets its laugh/);
  assert.equal(bibleText(undefined, []), null); assert.equal(memoryText([]), null);
  // the punch-up is told to keep the joke and the ending
  const punch = writerMessage(storyInput(), [], [], [], { problems: [], notes: ['Line 2 ("We go now"): sharpen, flat.'], lock: { laugh: "take: Pip stares", last_beat: "Finn under snow" } });
  assert.match(punch, /was clear\. A table read marked[\s\S]*Line 2[\s\S]*Keep the joke \(take: Pip stares\) and the ending \(Finn under snow\) exactly/);
});

test("the code checks: payoffs set up earlier, the laugh on a cut, lines in shots, no crowded shot, no repeated technique, nothing banned", () => {
  const input = storyInput({ talk: "write", bible: { banned: ["magic"] } as any });
  const good: ShortsPlan = { ...(checkPlan({ ...PLAN_A, lines: [{ who: 1, shot: 1, text: "Fort time!" }] }, input)) };
  assert.deepEqual(storyProblems(good, input), []);
  const bad: ShortsPlan = { ...good, shots: ["a", "b", "c", "d", "a magic gust " + "word ".repeat(70)], setups: [{ setup: "a log", setup_shot: 4, payoff: "it rolls", payoff_shot: 2 }], joke: { technique: "take", gag: "x", laugh_shot: 1 },
    lines: [{ who: 1, text: "a" }, { who: 2, shot: 3, text: "b" }, { who: 1, shot: 3, text: "c" }, { who: 2, shot: 3, text: "d" }] };
  const p = storyProblems(bad, input, [{ title: "t", technique: "take" }]).join(" | ");
  assert.match(p, /"it rolls" \(shot 2\) uses "a log", which must be shown in an earlier shot/);
  assert.match(p, /The laugh must land on a cut/); assert.match(p, /Every line must say which shot/); assert.match(p, /Shot 3 has 3 lines/);
  assert.match(p, /Shot 5 has too much in it/); assert.match(p, /same joke technique \(take\)/); assert.match(p, /The show bible says never: magic/);
  assert.match(storyProblems({ ...good, joke: undefined }, input).join(" "), /no chosen joke/);
  assert.deepEqual(storyProblems({ ...good, spine: undefined }, input), [], "an AI Short is not checked");
  // the writer's line shots are kept only when they name a shot; the person's own lines keep their words and take the writer's shots
  assert.deepEqual(checkPlan({ ...PLAN_A, lines: [{ who: 1, shot: 9, text: "x" }] }, input).lines, [{ who: 1, text: "x" }]);
  const own = storyInput({ talk: "own", lines: [{ who: "m-pip", text: "Told you." }] });
  assert.deepEqual(checkPlan({ ...PLAN_A, lines: [{ who: 1, shot: 4, text: "changed words" }] }, own).lines, [{ who: 2, text: "Told you.", shot: 4 }]);
  assert.ok(TECHNIQUES.includes(checkPlan(PLAN_A, storyInput()).joke!.technique));
});

test("the table read: a clear scene with flat lines gets one punch-up with its joke locked; a punch-up the reader cannot follow is thrown away", async () => {
  const input = storyInput({ talk: "write" });
  const withLines = { ...PLAN_A, lines: [{ who: 1, shot: 1, text: "Fort time!" }, { who: 2, shot: 3, text: "That log is round." }] };
  const clearRead = (o: any = {}) => ({ retell: "ok", problems: [], lines: [{ n: 1, verdict: "keep", note: "" }, { n: 2, verdict: "sharpen", note: "say it funnier" }], lands: true, laugh: "shot 5", idea_kept: true, clear: true, ...o });
  // punched and kept
  const a = writerAndReader([withLines, { ...withLines, title: "Fort punched" }], [clearRead(), clearRead({ lines: [] })]);
  const logs: string[] = [];
  const p = await writePlan({ env: ENV, log: (l: string) => logs.push(l), fetch: a.fetch } as any, input, U);
  assert.equal(p.title, "Fort punched"); assert.equal(p.punched, true); assert.equal(p.rewrites, 1);
  assert.deepEqual(a.asked[1].output_config.format.schema, COLD_SCHEMA);
  assert.match(a.asked[1].messages[0].content, /1\. the small orange fox cub with a red scarf \(shot 1\) says "Fort time!"/);
  assert.match(a.asked[2].messages[0].content, /table read marked[\s\S]*Line 2 \("That log is round\."\): sharpen, say it funnier[\s\S]*Keep the joke \(take: Pip stares\) and the ending \(the hat on top\)/);
  assert.ok(logs.some((l) => /table read: punch-up/.test(l)));
  // the punch-up broke clarity: the first version is kept
  const b = writerAndReader([withLines, { ...withLines, title: "Fort broken" }], [clearRead(), { retell: "?", problems: ["Shot 2: why?"], lines: [], lands: true, laugh: "", idea_kept: true, clear: false }]);
  const q = await writePlan({ env: ENV, log: () => undefined, fetch: b.fetch } as any, input, U);
  assert.equal(q.title, "Fort"); assert.equal(q.punched, false); assert.equal(q.read!.clear, true);
  // all keep and the ending lands: no second writing
  const c = writerAndReader([withLines], [clearRead({ lines: [{ n: 1, verdict: "keep", note: "" }, { n: 2, verdict: "keep", note: "" }] })]);
  const r = await writePlan({ env: ENV, log: () => undefined, fetch: c.fetch } as any, input, U);
  assert.equal(c.asked.length, 2); assert.equal(r.rewrites, undefined); assert.deepEqual(r.read!.notes, []);
  // the ending does not land: a punch-up that may change it
  const e = writerAndReader([withLines, withLines], [clearRead({ lines: [], lands: false }), clearRead({ lines: [] })]);
  await writePlan({ env: ENV, log: () => undefined, fetch: e.fetch } as any, input, U);
  assert.match(e.asked[2].messages[0].content, /The last shot does not land/); assert.doesNotMatch(e.asked[2].messages[0].content, /Keep the joke/);
  // a failed code check is a clarity fix, even when the reader followed it
  const f = writerAndReader([{ ...withLines, joke: { technique: "take", gag: "x", laugh_shot: 1 } }, withLines], [clearRead({ lines: [] }), clearRead({ lines: [] })]);
  const s = await writePlan({ env: ENV, log: () => undefined, fetch: f.fetch } as any, input, U);
  assert.match(f.asked[2].messages[0].content, /broke a rule: The laugh must land on a cut/); assert.equal(s.punched, undefined);
});

test("the voice fix: each line is put inside the shot it is said in, with its speaker's picture and voice", () => {
  const input = storyInput({ talk: "write" });
  const plan = checkPlan({ ...PLAN_A, lines: [{ who: 1, shot: 1, text: "Fort time!" }, { who: 1, shot: 2, text: "Watch this!" }, { who: 2, shot: 4, text: "Build behind the rock." }] }, input);
  const prompt = videoPrompt(input, plan, { voices: [1, 2] });
  assert.match(prompt, /Shot 1: a The small orange fox cub with a red scarf \(reference picture 1\), in the voice of reference audio 1, says aloud: "Fort time!"\. Shot 2: b The small/);
  assert.match(prompt, /Shot 4: d The round blue penguin chick with a green bobble hat \(reference picture 2\), in the voice of reference audio 2, says aloud: "Build behind the rock\."\. Shot 5: e/);
  assert.match(prompt, /Only the lines written in the shots are spoken, each by its own speaker/); assert.doesNotMatch(prompt, /Dialogue, spoken aloud/);
  // the voices may come in another order: each line names its own speaker's audio
  assert.match(videoPrompt(input, plan, { voices: [2, 1] }), /chick with a green bobble hat \(reference picture 2\), in the voice of reference audio 1,/);
  // a plan written before (no shots on its lines) is filmed as before
  const old = { ...plan, lines: plan.lines!.map(({ who, text }) => ({ who, text })) };
  assert.match(videoPrompt(input, old, { voices: [1, 2] }), /Dialogue, spoken aloud with exact lip sync/);
});

test("the pitch room: five ideas pitched, repeats and the last scene's technique dropped, three kept on different techniques; the memory is the show's last scenes", async () => {
  assert.ok(overlap("Finn builds a snow tower that leans", "Finn's snow tower leans over") >= 0.6);
  const picked = pickIdeas([
    { idea: "Finn builds a snow tower that leans toward Pip", technique: "escalation" },
    { idea: "Finn uses a sled as a shovel and digs himself in", technique: "object_misuse" },
    { idea: "Pip naps while Finn races the wind", technique: "take" },
    { idea: "Finn tries to carry three snowballs at once", technique: "escalation" },
    { idea: "Pip hides a snowman behind Finn who keeps missing it", technique: "irony" },
  ], ["The Tower: Finn's snow tower leans over"], [{ title: "t", technique: "take" }]);
  assert.deepEqual(picked.map((p) => p.technique), ["object_misuse", "escalation", "irony"]);
  assert.ok(!picked.some((p) => /tower/.test(p.idea)));
  const s1 = scene("j1", EP1, 1, "2026-12-10T01:00:00Z"), s2 = scene("j2", EP1, 2, "2026-12-10T02:00:00Z");
  (s2.progress.plan as any).joke = { technique: "take", gag: "Pip stares", laugh_shot: 4 }; (s2.progress.plan as any).spine = { want: "w", obstacle: "o", plant: "p", ending: "button", last_beat: "Finn under snow" };
  const mem = memoryOf(episodesOf([s1, s2]));
  assert.deepEqual(mem[1], { title: "Title j2", technique: "take", gag: "Pip stares", ending: "Finn under snow", said: null });
  const s = await storyOf(db({ studio_jobs: [s1, s2] }).sb, U, { id: SHOW, name: "Snow Pals", episode: EP2, scene: 1 });
  assert.equal(s.memory.length, 2);
  // the ideas are asked for five, with techniques, and told the memory
  forgetIdeas();
  const d = db({ studio_shows: [show()], studio_jobs: [s1, s2] });
  const a = ask([{ ideas: ["one idea here", "two idea here", "three idea here", "four idea here", "five idea here"].map((idea, i) => ({ idea, technique: TECHNIQUES[i + 1], from: "Finn" })) }]);
  const out = await nextIdeas(d.sb, { env: ENV, log: () => undefined, fetch: a.fetch } as any, U, await readShow(d.sb, U, SHOW), {});
  assert.equal(out.ideas.length, 3); assert.equal(out.techniques!.length, 3);
  assert.match(a.asked[0].messages[0].content, /must not repeat[\s\S]*technique take, gag: Pip stares/);
  assert.match(a.asked[0].system, /pitch five ideas[\s\S]*different comedy technique/i);
});

test("film-only characters (UTSUSHI New characters): join a full cast, never count, and only the newest six stay", async () => {
  const own = Array.from({ length: CARTOON_LIMITS.cast_max }, (_, i) => ({ id: `own${i}`, name: `Own ${i}`, describe: "x", asset_id: FOX, drawn: true }));
  const old = Array.from({ length: 6 }, (_, i) => ({ id: `f${i}`, name: `Fresh ${i}`, describe: "x", asset_id: FOX, drawn: true, added_at: `2026-12-2${i}T00:00:00Z`, copied: { asset_id: OWL, index: 0, role: "the host", fresh: true } }));
  const d = db({ studio_shows: [show({ cast: [...own, ...old] })], studio_assets: [picture(PIP)] });
  const job = { id: "job-fresh", status: "done", options: { cartoon_cast: { show_id: SHOW, name: "Moss", describe: "a mossy badger spirit", copy: { asset_id: OWL, index: 1, role: "the beast", fresh: true } } }, outputs: [{ kind: "image", key: "k", asset_id: PIP }] };
  const s = await addDrawnMember(d.sb, U, await readShow(d.sb, U, SHOW), job);
  const fresh = s.cast.filter((m: any) => m.copied?.fresh);
  assert.equal(s.cast.filter((m: any) => !m.copied?.fresh).length, CARTOON_LIMITS.cast_max, "the person's own all stay");
  assert.equal(fresh.length, 6); assert.ok(!fresh.some((m) => m.id === "f0"), "the oldest film-only one goes");
  assert.deepEqual((fresh.at(-1) as any).copied, { asset_id: OWL, index: 1, role: "the beast", fresh: true });
  await assert.rejects(addDrawnMember(d.sb, U, s, { ...job, id: "job-own", options: { cartoon_cast: { show_id: SHOW, name: "Own", describe: "x" } } }), (e: any) => e.code === "cast_full", "one of their own still needs room");
});

test("a long cast's pictures and poses are signed in one call per bucket (Dec 21 2026: one-offs hold up to 100)", async () => {
  const { viewShow } = await import("../src/studio-cartoon.js");
  const cast = Array.from({ length: 30 }, (_, i) => ({ id: `m${i}`, name: `C${i}`, describe: "x", asset_id: `a${i}`, drawn: true, job_id: null, added_at: "t", ...(i % 2 ? { pose_key: `p${i}.png` } : {}) }));
  const calls = { batch: 0, one: 0 };
  const q: any = { select: () => q, eq: () => q, in: () => q, then: (r: any) => r({ data: cast.map((c) => ({ id: c.asset_id, object_key: `k/${c.asset_id}.jpg`, status: "ready" })), error: null }) };
  const sb: any = { from: () => q, storage: { from: (b: string) => ({
    createSignedUrls: async (keys: string[]) => { calls.batch++; return { data: keys.map((k) => ({ path: k, signedUrl: `https://s/${b}/${k}` })), error: null }; },
    createSignedUrl: async (k: string) => { calls.one++; return { data: { signedUrl: `https://one/${b}/${k}` } }; } }) } };
  const v: any = await viewShow(sb, { id: "s", user_id: "u", name: "One-off films", look: "anime", cast, bible: { oneoff: true }, created_at: "c", updated_at: "u" } as any, []);
  assert.equal(calls.batch, 2, "pictures and poses: one call each"); assert.equal(calls.one, 0);
  assert.equal(v.cast[0].picture, "https://s/studio-uploads/k/a0.jpg"); assert.equal(v.cast[1].pose, "https://s/studio-outputs/p1.png"); assert.equal(v.cast[0].pose, null);
});

// Dec 27 2026: four Shorts of one person, three talking characters each, refused every time: three 6 s samples are 18 s of sound.
test("three voices in one scene: each sample is cut so that together they stay at 12 s; a refusal says which model and why", async () => {
  const three = [...CAST, { ...CAST[1], id: "m-bo", name: "Bo" }].map(({ id, name, describe, asset_id }, i) => ({ id, name, describe, asset_id, voice: `${U}/v${i}-ref.mp3` }));
  const go = async (n: number, refuse: string | null) => {
    const d = db({ studio_shows: [], studio_assets: [picture(FOX), picture(PIP)], studio_jobs: [] }), cast = three.slice(0, n), cuts: number[] = []; let progress: any = {}, failed: any = null, posts = 0;
    for (const c of cast) d.files.set(`studio-outputs/${c.voice}`, Buffer.from("voice"));
    const h = { renew: async (p: any) => { progress = { ...progress, ...p }; }, fail: async (code: string, _r: boolean, e: any) => { failed = { code, detail: e.message }; return "failed"; },
      hf: async (path: string, init: any = {}) => { if (path === "/files/generate-upload-url") return { status: 200, body: { upload_url: "https://put/1", public_url: "https://hf/1.mp3" } };
        if (init.method === "POST") { posts++; return { status: 200, body: { request_id: "r1" } }; }
        return { status: 200, body: refuse ? { status: "failed", error: refuse } : { status: "completed", video: { url: "https://cdn/take.mp4" } } }; } };
    const lines = cast.map((c) => ({ who: c.id, text: "Look at the flower" }));
    const deps: any = { env: ENV, sleep: async () => undefined, now: () => Date.UTC(2026, 11, 28, 2), small, trimVoice: async (b: Buffer, s: number) => { cuts.push(s); return b; },
      fetch: async (_u: string, init: any = {}) => (init.method === "PUT" ? new Response("", { status: 200 }) : new Response(Buffer.from("x"), { status: 200 })), write: async (_d: any, input: any) => checkPlan({ ...PLAN, shots: [...PLAN.shots, "They laugh."], lines: [] }, input),
      run: async (args: string[]) => { await writeFile(args[args.length - 1], Buffer.from("x")); }, probe: async () => ({ seconds: 15.02, audio: true }), frames: async () => [Buffer.from("f1")], check: async () => ({ ok: true, why: null, note: "" }), heard: async () => "Look at the flower. ".repeat(3), revoice: async () => null };
    const shorts = { format: "animated_story", idea: "They find a flower", seconds: 15, speed: "standard", character: null, talk: "own", lines, references: [{ asset_id: FOX, shows: "a" }, { asset_id: PIP, shows: "b" }], cast };
    const r = await runShortsJob(d.sb, deps, { id: "j9", user_id: U, lease_token: "t9", credits_reserved: 97, options: { endpoint: SHORTS_ENDPOINT, shorts }, progress: {} }, h as any);
    return { r, cuts, progress, failed, posts };
  };
  const ok = await go(3, null); assert.equal(ok.r, "done"); assert.deepEqual(ok.cuts, [3.9, 3.9, 3.9]);
  assert.deepEqual((await go(2, null)).cuts, [], "two voices are sent exactly as before");
  const no = await go(3, "The total duration of your reference audio files exceeds this model's limit."); assert.equal(no.failed.code, "recast_failed");
  assert.match(no.failed.detail, /^Wan 3\.0 refused 3 takes: The total duration/); assert.match(no.progress.why, /sound sent to Wan 3\.0 was longer/);
});
