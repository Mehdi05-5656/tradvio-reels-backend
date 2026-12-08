// UGC Skills: put a template's media in the private bucket (studio-outputs, under ugc/<template>/), where the job and
// the page read it: the cut screen recording, the guide video, the example and its poster.
// A PRODUCTION DATA WRITE: run only on the owner's yes. It writes four objects and nothing else; --check only lists.
//
// The files come from the UGC lab on this Mac (built by ugc-lab/ugc-skills/phase1/tools, the example is the UGC
// thread's finished Justine Clipping video, read only). The key is read from ops/.env (never printed, never committed).
// Usage: node scripts/ugc-seed.mjs clipping_stopwatch [--check]
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, "..", "..");
const PROJECT = "gzvxqzguthrpvjtflxcx"; // (Tradvio Reels; this script talks to no other project)
const id = process.argv[2], check = process.argv.includes("--check");
const LAB = path.join(ROOT, "ugc-lab", "ugc-skills", "phase1");
const SOURCES = {
  clipping_stopwatch: () => {
    const finalDir = path.join(ROOT, "ugc-lab", "remix", "styles", "justine-clipping", "final");
    const example = path.join(finalDir, fs.readdirSync(finalDir).find((n) => n.endsWith(".mp4")));
    const poster = path.join(LAB, "build", "example.jpg");
    if (!fs.existsSync(poster)) execFileSync("ffmpeg", ["-v", "error", "-y", "-ss", "12.5", "-i", example, "-frames:v", "1", "-vf", "scale=540:-2", "-pix_fmt", "yuvj420p", "-q:v", "4", poster]);
    return { "screen.mp4": path.join(LAB, "build", "window.mp4"), "guide.mp4": path.join(LAB, "kit", "guide.mp4"), "example.mp4": example, "example.jpg": poster };
  },
};
if (!SOURCES[id]) { console.error(`usage: node scripts/ugc-seed.mjs <${Object.keys(SOURCES).join("|")}> [--check]`); process.exit(2); }
const envFile = path.join(ROOT, "ops", ".env"); const env = { ...process.env };
if (fs.existsSync(envFile)) for (const line of fs.readFileSync(envFile, "utf8").split("\n")) { const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/); if (m && !(m[1] in env)) env[m[1]] = m[2].replace(/^["']|["']$/g, ""); }
const key = env.SUPABASE_SERVICE_ROLE_KEY;
if (!key) { console.error("No SUPABASE_SERVICE_ROLE_KEY in ops/.env. It is never printed."); process.exit(3); }
const require = createRequire(path.join(HERE, "..", "package.json")); const { createClient } = require("@supabase/supabase-js");
const sb = createClient(`https://${PROJECT}.supabase.co`, key, { auth: { persistSession: false } });
const files = SOURCES[id]();
const have = await sb.storage.from("studio-outputs").list(`ugc/${id}`, { limit: 100 });
if (have.error) { console.error(`could not list: ${have.error.message}`); process.exit(1); }
const there = new Map((have.data ?? []).map((f) => [f.name, f.metadata?.size ?? null]));
for (const [name, file] of Object.entries(files)) {
  const bytes = fs.statSync(file).size;
  if (check) { console.log(`${name}: local ${bytes} bytes; in the bucket: ${there.has(name) ? `${there.get(name)} bytes` : "not there"}`); continue; }
  const type = name.endsWith(".jpg") ? "image/jpeg" : "video/mp4";
  const up = await sb.storage.from("studio-outputs").upload(`ugc/${id}/${name}`, fs.readFileSync(file), { contentType: type, upsert: true });
  if (up.error) { console.error(`${name}: ${up.error.message}`); process.exit(1); }
  console.log(`${name}: ${bytes} bytes -> studio-outputs/ugc/${id}/${name}`);
}
