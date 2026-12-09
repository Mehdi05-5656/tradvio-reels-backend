// UGC Skills: the hook examples of the owner's skill "Clone8 Clipping" (owner, Dec 8 2026: a "View hook examples"
// button on every hook section, with the three videos they shared).
// A PRODUCTION DATA WRITE: run only on the owner's yes, after migration 20261220000000 is applied. --check only reads.
//
// It uploads the videos and their stills from ugc-lab/ugc-skills/hook-examples/ (hooks.json lists them) into the
// private bucket studio-outputs under ugc/skill-hooks/<skill id>/ and writes the list to
// studio_skills.ugc_hook_examples. Running it again replaces the list with what hooks.json says.
// The key is read from ops/.env (never printed, never committed).
// Usage: node scripts/ugc-skill-hook-examples-seed.mjs [--check]
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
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
const B = "studio-outputs", SLUG = "clone8-clipping", DIR = path.join(ROOT, "ugc-lab", "ugc-skills", "hook-examples");
const die = (m) => { console.error(m); process.exit(1); };
const list = JSON.parse(fs.readFileSync(path.join(DIR, "hooks.json"), "utf8"));
for (const h of list) for (const f of [h.file, h.poster]) if (!fs.existsSync(path.join(DIR, f))) die(`missing ${f} in ${DIR}`);
const sk = await sb.from("studio_skills").select("id,ugc_hook_examples").eq("slug", SLUG).maybeSingle();
if (sk.error) die(`skill: ${sk.error.message} (is migration 20261220000000 applied?)`);
if (!sk.data) die(`skill ${SLUG} is not there`);
if (check) { console.log(`skill ${SLUG}: ${(sk.data.ugc_hook_examples ?? []).length} hook examples now; ${list.length} ready to write: ${list.map((h) => `${h.title} (${h.seconds} s)`).join(", ")}`); process.exit(0); }
const base = `ugc/skill-hooks/${sk.data.id}`, rows = [];
for (const h of list) {
  for (const [f, type] of [[h.file, "video/mp4"], [h.poster, "image/jpeg"]]) { const up = await sb.storage.from(B).upload(`${base}/${f}`, fs.readFileSync(path.join(DIR, f)), { contentType: type, upsert: true }); if (up.error) die(`${f}: ${up.error.message}`); console.log(`  ${base}/${f} (${fs.statSync(path.join(DIR, f)).size} bytes)`); }
  rows.push({ id: h.id, title: h.title, line: h.line, why: h.why, key: `${base}/${h.file}`, poster_key: `${base}/${h.poster}`, seconds: h.seconds });
}
const up = await sb.from("studio_skills").update({ ugc_hook_examples: rows }).eq("id", sk.data.id);
if (up.error) die(`skill: ${up.error.message}`);
console.log(`done: ${rows.length} hook examples on ${SLUG}`);
