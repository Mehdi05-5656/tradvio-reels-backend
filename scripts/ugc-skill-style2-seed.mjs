// UGC Skills: "Clipping style 2", the talking template, added to the owner's skill "Clone8 Clipping" (owner, Dec 8 2026).
// A PRODUCTION DATA WRITE: run only on the owner's yes, after migration 20261220000000 is applied. --check only reads.
//
// It writes one template (layout "talk") into skill clone8-clipping and its files into the private bucket
// studio-outputs under ugc/skills/<template id>/: the example the owner shared (and a still of it), and the ten screen
// clips cut from it (ugc-lab/ugc-skills/style2/clips, made Dec 8 2026). Its moments (what is said, the words that mark
// each, the clip each brings in) and its lines come from ugc-lab/ugc-skills/style2/template.json.
// Running it again changes nothing that exists (the template is found by its name).
// The key is read from ops/.env (never printed, never committed).
// Usage: node scripts/ugc-skill-style2-seed.mjs [--check]
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, "..", "..");
const PROJECT = "gzvxqzguthrpvjtflxcx"; // (Tradvio Reels; this script talks to no other project)
const check = process.argv.includes("--check");
const envFile = path.join(ROOT, "ops", ".env"); const env = { ...process.env };
if (fs.existsSync(envFile)) for (const line of fs.readFileSync(envFile, "utf8").split("\n")) { const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/); if (m && !(m[1] in env)) env[m[1]] = m[2].replace(/^["']|["']$/g, ""); }
const key = env.SUPABASE_SERVICE_ROLE_KEY;
if (!key) { console.error("No SUPABASE_SERVICE_ROLE_KEY in ops/.env. It is never printed."); process.exit(3); }
const require = createRequire(path.join(HERE, "..", "package.json")); const { createClient } = require("@supabase/supabase-js");
const sb = createClient(`https://${PROJECT}.supabase.co`, key, { auth: { persistSession: false } });
const B = "studio-outputs", SLUG = "clone8-clipping", DIR = path.join(ROOT, "ugc-lab", "ugc-skills", "style2");
const die = (m) => { console.error(m); process.exit(1); };
const tpl = JSON.parse(fs.readFileSync(path.join(DIR, "template.json"), "utf8"));
const files = ["example.mp4", "example.jpg", ...tpl.beats.filter((b) => b.clip).map((b) => b.clip.src)];
for (const f of files) if (!fs.existsSync(path.join(DIR, f))) die(`missing ${f} in ${DIR}`);

const sk = await sb.from("studio_skills").select("id,state").eq("slug", SLUG).maybeSingle();
if (sk.error || !sk.data) die(`skill ${SLUG}: ${sk.error?.message ?? "not there"}`);
const col = await sb.from("studio_skill_templates").select("id,config").limit(1);
if (col.error) die(`templates table: ${col.error.message} (is migration 20261220000000 applied?)`);
const have = await sb.from("studio_skill_templates").select("id,name,layout,state").eq("skill_id", sk.data.id).neq("state", "removed");
if (have.error) die(have.error.message);
const there = (have.data ?? []).find((t) => t.name === tpl.name);
if (check) {
  console.log(`skill ${SLUG}: ${sk.data.state}; templates: ${(have.data ?? []).map((t) => `${t.name} (${t.layout}, ${t.state})`).join(", ") || "none"}`);
  console.log(`"${tpl.name}": ${there ? "already there" : "not there yet"}; ${files.length} files ready, ${files.reduce((n, f) => n + fs.statSync(path.join(DIR, f)).size, 0)} bytes; ${tpl.beats.length} moments`);
  process.exit(0);
}
if (there) { console.log(`"${tpl.name}" is already there (${there.id}); nothing written`); process.exit(0); }
const id = randomUUID(), base = `ugc/skills/${id}`;
const put = async (k, file, type) => { const up = await sb.storage.from(B).upload(k, fs.readFileSync(file), { contentType: type, upsert: true }); if (up.error) die(`${k}: ${up.error.message}`); console.log(`  ${k} (${fs.statSync(file).size} bytes)`); };
console.log(`template "${tpl.name}" (${id})`);
await put(`${base}/example.mp4`, path.join(DIR, "example.mp4"), "video/mp4");
await put(`${base}/example.jpg`, path.join(DIR, "example.jpg"), "image/jpeg");
const steps = [];
for (const b of tpl.beats) {
  const row = { id: b.id, name: b.name, say: b.say, keys: b.keys, at: b.at ?? 0, end: b.end === true };
  if (b.clip) { const k = `${base}/clips/${b.id}.mp4`; await put(k, path.join(DIR, b.clip.src), "video/mp4"); Object.assign(row, { clip_key: k, clip_w: b.clip.w, clip_h: b.clip.h, clip_s: b.clip.seconds }); }
  steps.push(row);
}
const pos = (have.data ?? []).length;
const r = await sb.from("studio_skill_templates").insert({ id, skill_id: sk.data.id, name: tpl.name, line: tpl.line, layout: "talk", state: "live", position: pos,
  example_key: `${base}/example.mp4`, example_poster_key: `${base}/example.jpg`, example_seconds: tpl.example_seconds, hook_seconds: tpl.opening?.example_s ?? null,
  screen_key: null, guide_key: null, body_frames: null, steps, directions: [], reference_hooks: [tpl.open_line.replace(/!+$/, "")],
  config: { open_line: tpl.open_line, close_line: tpl.close_line, vocab: tpl.vocab, opening_say: tpl.opening?.say ?? "", opening_seconds: tpl.opening?.example_s ?? 0 } });
if (r.error) die(`template: ${r.error.message}`);
console.log("done");
