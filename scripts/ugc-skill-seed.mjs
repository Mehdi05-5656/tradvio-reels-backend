// UGC Skills plan 2: the owner's first skill with templates, "Clone8 Clipping" (docs/ugc-skills/PLAN2_SKILL_TEMPLATES.md).
// A PRODUCTION DATA WRITE: run only on the owner's yes, after migration 20261219000000 is applied. --check only reads.
//
// It writes: one private skill (slug clone8-clipping) owned by --owner, two templates, and their files in the private
// bucket studio-outputs under ugc/skills/<template id>/:
//   1. "Clipping, stopwatch": today's Clips stopwatch template (copied from ugc/clipping_stopwatch/, put there by
//      scripts/ugc-seed.mjs on Dec 7), its step names, four directions with pictures cut from the example, the guide.
//   2. "TikTok Shop, stopwatch": the UGC thread's finished Justine TikTok Shop video as the example, its screen half
//      (cut here) as the screen, its step names; no directions and no guide yet (saving it once in the app builds one).
// Running it again changes nothing that exists (the skill and the templates are found by slug and name).
// The key is read from ops/.env (never printed, never committed).
// Usage: node scripts/ugc-skill-seed.mjs --owner <user uuid> --author "<name shown to creators>" [--check]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, "..", "..");
const PROJECT = "gzvxqzguthrpvjtflxcx"; // (Tradvio Reels; this script talks to no other project)
const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const owner = arg("--owner"), author = arg("--author"), check = process.argv.includes("--check");
if (!/^[0-9a-f-]{36}$/i.test(owner ?? "") || !author) { console.error("usage: node scripts/ugc-skill-seed.mjs --owner <user uuid> --author \"<name>\" [--check]"); process.exit(2); }
const envFile = path.join(ROOT, "ops", ".env"); const env = { ...process.env };
if (fs.existsSync(envFile)) for (const line of fs.readFileSync(envFile, "utf8").split("\n")) { const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/); if (m && !(m[1] in env)) env[m[1]] = m[2].replace(/^["']|["']$/g, ""); }
const key = env.SUPABASE_SERVICE_ROLE_KEY;
if (!key) { console.error("No SUPABASE_SERVICE_ROLE_KEY in ops/.env. It is never printed."); process.exit(3); }
const require = createRequire(path.join(HERE, "..", "package.json")); const { createClient } = require("@supabase/supabase-js");
const sb = createClient(`https://${PROJECT}.supabase.co`, key, { auth: { persistSession: false } });
const B = "studio-outputs", SLUG = "clone8-clipping";
const die = (m) => { console.error(m); process.exit(1); };

const tts = (() => { const d = path.join(ROOT, "ugc-lab", "remix", "styles", "justine-tiktok-shop", "final"); return path.join(d, fs.readdirSync(d).find((n) => n.endsWith(".mp4"))); })();
const clipEx = (() => { const d = path.join(ROOT, "ugc-lab", "remix", "styles", "justine-clipping", "final"); return path.join(d, fs.readdirSync(d).find((n) => n.endsWith(".mp4"))); })();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ugc-skill-seed-"));
const ff = (args) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
const pic = (video, at, name) => { const f = path.join(tmp, name); ff(["-ss", String(at), "-i", video, "-frames:v", "1", "-vf", "crop=700:700:190:20,scale=180:180", "-pix_fmt", "yuvj420p", "-q:v", "5", f]); return f; };

// the Clips template as it is in code today (src/studio-ugc-templates.ts): step names at their frames, its reference hooks
const CLIP_STEPS = [[0, "Step 1: Open YouTube|& search a streamer"], [90, "Step 2: Pick a long stream"], [180, "Step 3: Copy the video link"], [252, "Step 4: Google \"clone8.io\""], [296, "Step 5: Open Clips"], [334, "Step 6: Paste the link"], [424, "Step 7: Pick how many clips"], [549, "Step 8: Hit Find clips"], [647, "Step 9: LET IT COOK"], [711, "5 viral clips from one stream|(comment \"CLIPS\" for the link)"]];
const CLIP_REFS = ["How to make $5k-10k / month clipping streams", "How I make $5k-10k / month clipping streams", "How to make $5k-10k a month clipping streamers", "The $5k-10k / month clipping method", "Making $5k-10k / month clipping streams like this", "How to make $5k-10k / month clipping on YouTube"];
const CLIP_DIRS = [["d1", "Sit at a desk, laptop in frame", "Your own room as it is. Light on your face.", 5.0], ["d2", "Look at the screen, not the camera", null, 9.5], ["d3", "Type when the screen types", "Play the guide while you film and it tells you when.", 13.0], ["d4", "A sip or a thumbs up at the end", null, 28.0]];
const TTS_STEPS = [[0, "Step 1: Open TikTok Shop|& find a product"], [107, "Step 2: Select a product"], [166, "Step 3: Copy the product link"], [227, "Step 4: Google \"clone8.io\""], [271, "Step 5: Open|TikTok Shop Studio"], [309, "Step 6: Paste the link"], [399, "Step 7: Pick a feature you like"], [566, "Step 8: Hit make"], [647, "Step 9: LET IT COOK"], [711, "Ready-to-post TikTok Shop video|(comment \"SHOP\" for the link)"]];

const sk = await sb.from("studio_skills").select("id,user_id,state").eq("slug", SLUG).maybeSingle();
if (sk.error) die(`skills: ${sk.error.message}`);
const tt = await sb.from("studio_skill_templates").select("id,name").limit(1);
if (tt.error) die(`templates table: ${tt.error.message} (is migration 20261219000000 applied?)`);
if (check) {
  const have = await sb.storage.from(B).list("ugc/clipping_stopwatch", { limit: 20 });
  console.log(`skill ${SLUG}: ${sk.data ? `exists (owner ${sk.data.user_id === owner ? "matches" : "DIFFERS"}, ${sk.data.state})` : "not there"}`);
  console.log(`Clips template media: ${(have.data ?? []).map((f) => `${f.name} ${f.metadata?.size}`).join(", ") || "none"}`);
  console.log(`local files: ${[clipEx, tts].map((f) => `${path.basename(f)} ${fs.statSync(f).size}`).join(", ")}`);
  process.exit(0);
}
if (sk.data && sk.data.user_id !== owner) die(`${SLUG} belongs to someone else; nothing written`);
let skillId = sk.data?.id;
if (!skillId) {
  const ins = await sb.from("studio_skills").insert({ slug: SLUG, user_id: owner, author_name: author, title: "Clone8 Clipping", line: "Short how-to videos of you clipping a stream with Clone8, filmed at your desk.",
    category: "ugc", visibility: "private", state: "live", example: "@Clone8 /clone8-clipping",
    instructions: "# Clone8 Clipping\nA UGC skill: the creator picks a template, films a hook and a body, and drops them in on its page.\nCoach them through the template's directions. Their hook line is their own: never suggest the example's." }).select("id").single();
  if (ins.error) die(`skill: ${ins.error.message}`);
  skillId = ins.data.id; console.log(`skill ${SLUG} made (${skillId})`);
} else console.log(`skill ${SLUG} already there (${skillId})`);

const existing = await sb.from("studio_skill_templates").select("id,name").eq("skill_id", skillId).neq("state", "removed");
if (existing.error) die(existing.error.message);
const has = (n) => (existing.data ?? []).some((t) => t.name === n);
const put = async (k, file, type) => { const up = await sb.storage.from(B).upload(k, fs.readFileSync(file), { contentType: type, upsert: true }); if (up.error) die(`${k}: ${up.error.message}`); console.log(`  ${k} (${fs.statSync(file).size} bytes)`); };
const copy = async (from, to) => { const c = await sb.storage.from(B).copy(from, to); if (c.error && !/exists/i.test(c.error.message)) die(`copy ${from}: ${c.error.message}`); console.log(`  ${to} (copied)`); };

if (!has("Clipping, stopwatch")) {
  const id = randomUUID(), base = `ugc/skills/${id}`;
  console.log(`template "Clipping, stopwatch" (${id})`);
  for (const f of ["example.mp4", "example.jpg", "screen.mp4", "guide.mp4"]) await copy(`ugc/clipping_stopwatch/${f}`, `${base}/${f}`);
  const dirs = [];
  for (const [did, line, more, at] of CLIP_DIRS) { const k = `${base}/pics/${did}.jpg`; await put(k, pic(clipEx, at, `${did}.jpg`), "image/jpeg"); dirs.push({ id: did, line, more, at, pic_key: k, must: false }); }
  const r = await sb.from("studio_skill_templates").insert({ id, skill_id: skillId, name: "Clipping, stopwatch", line: "Clip a stream with Clone8 Clips while the clock runs.", layout: "stopwatch", state: "live", position: 0,
    example_key: `${base}/example.mp4`, example_poster_key: `${base}/example.jpg`, example_seconds: 30.8, hook_seconds: 4.37, screen_key: `${base}/screen.mp4`, guide_key: `${base}/guide.mp4`, body_frames: 793,
    steps: CLIP_STEPS.map(([f, name]) => ({ name, at: Math.round((f / 30) * 100) / 100 })), directions: dirs, reference_hooks: CLIP_REFS });
  if (r.error) die(`template: ${r.error.message}`);
}
// (Owner, Dec 7 2026: the Clipping skill has one template, the clipping one. The TikTok Shop one below runs only with
// --with-tiktok-shop, for a skill of its own later.)
if (process.argv.includes("--with-tiktok-shop") && !has("TikTok Shop, stopwatch")) {
  const id = randomUUID(), base = `ugc/skills/${id}`;
  console.log(`template "TikTok Shop, stopwatch" (${id})`);
  const ex = path.join(tmp, "example.mp4"), po = path.join(tmp, "example.jpg"), sc = path.join(tmp, "screen.mp4");
  ff(["-i", tts, "-vf", "scale=720:-2,fps=30", "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", ex]);
  ff(["-ss", "0.5", "-i", ex, "-frames:v", "1", "-vf", "scale=540:-2", "-q:v", "4", po]);
  ff(["-ss", "4.367", "-t", "26.433", "-i", tts, "-vf", "crop=1080:848:0:1072,fps=30", "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-movflags", "+faststart", sc]);
  await put(`${base}/example.mp4`, ex, "video/mp4"); await put(`${base}/example.jpg`, po, "image/jpeg"); await put(`${base}/screen.mp4`, sc, "video/mp4");
  const r = await sb.from("studio_skill_templates").insert({ id, skill_id: skillId, name: "TikTok Shop, stopwatch", line: "Turn a TikTok Shop product into a video with Clone8.", layout: "stopwatch", state: "live", position: 1,
    example_key: `${base}/example.mp4`, example_poster_key: `${base}/example.jpg`, example_seconds: 30.8, hook_seconds: 4.37, screen_key: `${base}/screen.mp4`, guide_key: null, body_frames: 793,
    steps: TTS_STEPS.map(([f, name]) => ({ name, at: Math.round((f / 30) * 100) / 100 })), directions: [], reference_hooks: ["How to make $5k-10k / month on TikTok Shop"] });
  if (r.error) die(`template: ${r.error.message}`);
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log("done");
