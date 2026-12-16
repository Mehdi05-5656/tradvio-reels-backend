// Anime Studio 60 s test (owner, Dec 15 2026: "make a 60 sec test, it should be fully animated, no stillness ever").
// Director outline (Claude) -> worker episode job with real services. Cap $6 of ours. Not committed.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { EPISODE_WRITER, EPISODE_SCHEMA, outlineFrom } from "../src/studio-anime-episode.js";
import { askModel } from "../src/studio-shorts.js";
import { runEpisode, realServices } from "../../kage-motion-anime/worker/anime-episode.ts";
const ASTRA = process.env.DIRECTOR === "astra", R = "/Users/mehdidebbagh/tradvio/anime-rnd", D = `${R}/${ASTRA ? "ep60-astra" : "ep60"}`, KM = "/Users/mehdidebbagh/tradvio/kage-motion-anime";
const env: Record<string, string> = {};
for (const f of ["/Users/mehdidebbagh/tradvio/clone8-longform/.env", "/Users/mehdidebbagh/tradvio/kage-motion/.env"]) for (const l of fs.readFileSync(f, "utf8").split("\n")) { const m = /^([A-Z_]+)=(.*)$/.exec(l.trim()); if (m && !env[m[1]]) env[m[1]] = m[2].replace(/^["']|["']$/g, ""); }
const log = (l: string) => { console.log(l); fs.appendFileSync(`${D}/log.txt`, `${new Date().toISOString().slice(11, 19)} ${l}\n`); };
const set = JSON.parse(fs.readFileSync(`${KM}/src/anime/sample-street.json`, "utf8")); set.light = "night";
const cast = [
  { id: "m1", name: "Sora Ito", describe: "lean courier, white hair with one black streak, a scar, red scarf, yellow jacket with reflective stripes, glowing blue chain wrapped on the right forearm", asset_id: "a1", sheet: `${R}/out/sheet_hero.png` },
  { id: "m2", name: "Mika Tan", describe: "ramen cook, teal bob haircut, round glasses, fish hair clip, white headband, navy shirt and apron", asset_id: "a2", sheet: `${R}/out/sheet_mika.png` },
  { id: "m3", name: "Lantern Wraith", describe: "a tall spirit of black rags and long claws with a cracked paper lantern for a head, one burning eye inside", asset_id: "a3", sheet: `${R}/out/sheet_wraith.png` },
];
const show: any = { id: "s", user_id: "owner", name: "Lantern Courier", look: "anime", cast,
  bible: { logline: "A courier with a chain of light fights the lantern spirits that haunt his city's night streets.", world: "A rain-soaked harbour city where paper lanterns keep night spirits away.", rules: ["Spirits cannot cross running water", "Sora's chain only lights when he is honest"], tone: "Fast, earnest, a little funny.", relationships: "Mika feeds Sora and scolds him like a big sister.", places: [], running_gags: [], banned: [], characters: [],
    anime: { genre: "shonen_action", idea: "a courier fights lantern spirits", arc: ["A Lantern Wraith steals Mika's shop lantern", "Sora chases it and learns his chain's rule"], places: [{ id: "p1", name: "Mika's ramen street", describe: "Narrow wet street at night, red paper lanterns, red noren curtains, a teal shop sign, glowing vending machines, a yellow taxi, rain.", layout: "x", set }], proposed: [] } } };
const upCache: Record<string, string> = fs.existsSync(`${D}/uploads.json`) ? JSON.parse(fs.readFileSync(`${D}/uploads.json`, "utf8")) : {};
async function upload(file: string): Promise<string> {
  const key = `${file}:${fs.statSync(file).size}`; if (upCache[key]) return upCache[key];
  const ct = file.endsWith(".mp4") ? "video/mp4" : file.endsWith(".png") ? "image/png" : "image/jpeg";
  const r = await fetch("https://rest.alpha.fal.ai/storage/upload/initiate?storage_type=fal-cdn-v3", { method: "POST", headers: { authorization: `Key ${env.FAL_KEY.trim()}`, "content-type": "application/json" }, body: JSON.stringify({ content_type: ct, file_name: path.basename(file) }) });
  const b: any = await r.json(); if (!b.upload_url) throw new Error(`upload ${r.status}`);
  const u = await fetch(b.upload_url, { method: "PUT", headers: { "content-type": ct }, body: fs.readFileSync(file) }); if (!u.ok) throw new Error(`put ${u.status}`);
  upCache[key] = b.file_url; fs.writeFileSync(`${D}/uploads.json`, JSON.stringify(upCache)); return b.file_url;
}
// GPT-6.3 Astra through fal's OpenRouter endpoint (owner, Dec 15: "try astra as the director too"), same writer and schema
async function astra(system: string, user: string): Promise<any> {
  const r = await fetch("https://fal.run/openrouter/router/openai/v1/chat/completions", { method: "POST", headers: { authorization: `Key ${env.FAL_KEY.trim()}`, "content-type": "application/json" },
    body: JSON.stringify({ model: "openai/gpt-6.3-astra", messages: [{ role: "system", content: system }, { role: "user", content: user }], max_tokens: 16000, response_format: { type: "json_schema", json_schema: { name: "episode", strict: true, schema: EPISODE_SCHEMA } } }) });
  const b: any = await r.json(); if (!r.ok) throw new Error(`astra ${r.status} ${JSON.stringify(b).slice(0, 300)}`);
  log(`astra usage ${JSON.stringify(b.usage)}`);
  return JSON.parse(b.choices[0].message.content);
}
const SPOTS: Array<[number, number]> = [[-2.2, -7.6], [-1.0, -8.4], [0.4, -9.4]];
const renderSet = async (place: any, camera: string, stand: Array<{ id: string; name: string; color: string }>, out: string) => {
  const s = { ...place.set, people: stand.map((p, i) => ({ id: p.id, name: p.name, color: p.color, at: SPOTS[i], yaw: camera === "reverse" ? 1.6 : -1.3 })) };
  const r = spawnSync("npx", ["remotion", "still", "src/index.ts", "AnimeSetView", out, `--props=${JSON.stringify({ set: s, camera, people: true })}`, "--gl=angle", "--log=error"], { cwd: KM, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`render: ${r.stderr.slice(0, 300)}`);
};
const main = async () => {
  let outline: any = fs.existsSync(`${D}/outline.json`) ? JSON.parse(fs.readFileSync(`${D}/outline.json`, "utf8")) : null;
  fs.mkdirSync(D, { recursive: true });
  if (!outline && fs.existsSync(`${D}/outline-raw.json`)) { outline = outlineFrom(JSON.parse(fs.readFileSync(`${D}/outline-raw.json`, "utf8")), show, 1); fs.writeFileSync(`${D}/outline.json`, JSON.stringify(outline, null, 1)); log("outline: written in the session (the local Claude key was refused), checked by outlineFrom"); }
  if (!outline) {
    const d: any = { env, log };
    const user = `The series: ${show.bible.logline} ${show.bible.world}\nThe one place: Mika's ramen street (${show.bible.anime.places[0].describe}).\nThe characters: ${cast.map((c) => `${c.name}: ${c.describe}`).join(" | ")}.\nThis is a 1-minute test episode (60 seconds): the Lantern Wraith snatches the red lantern from Mika's shop and Sora fights it in the street. Write it.`;
    for (let n = 0; n < 2 && !outline; n++) {
      const out = ASTRA ? await astra(EPISODE_WRITER("Shonen action", "narrated", 1), user) : await askModel(d, { model: "claude-sonnet-5-5", max_tokens: 12000, system: EPISODE_WRITER("Shonen action", "narrated", 1), output_config: { format: { type: "json_schema", schema: EPISODE_SCHEMA } }, messages: [{ role: "user", content: user }] }, "anime_episode_test", "owner", { attempt_ms: 240_000 });
      try { outline = outlineFrom(out, show, 1); } catch (e: any) { log(`outline not usable: ${e.message}`); }
    }
    if (!outline) throw new Error("no outline");
    fs.writeFileSync(`${D}/outline.json`, JSON.stringify(outline, null, 1));
  }
  log(`outline: "${outline.title}" ${outline.seconds} s, ${outline.scenes.reduce((a: number, s: any) => a + s.shots.length, 0)} shots`);
  const svc = realServices(env, { upload, renderSet, log });
  const r = await runEpisode({ title: outline.title, genre: "shonen action", mode: "narrated", tier: "standard", shape: "16:9", cast, places: show.bible.anime.places, scenes: outline.scenes, narratorVoice: env.KAGE_VOICE_ID_MALE }, D, svc, { parallel: 3, log });
  log(`DONE ${JSON.stringify(r)}`);
};
main().catch((e) => { log(`FAILED ${e?.stack ?? e}`); process.exit(1); });
