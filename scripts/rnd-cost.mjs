#!/usr/bin/env node
// Book an R&D test cost that the app never saw (a lab script calling fal, Higgsfield, ElevenLabs, Claude ... directly), so
// the admin panel's R&D cost page counts it (src/studio-rnd.ts; owner, Dec 17 2026: track absolutely all R&D spend).
// Writes one studio_costs row: source "r&d test", writer "<thread>-thread". A ref makes it safe to run twice (a row with
// the same ref is not written again). Writing to the database is a production data write: book only on the owner's yes.
//
//   node scripts/rnd-cost.mjs --thread ad-studio --vendor fal --usd 4.31 --what "Kling 2.5 clips, round 2" \
//        [--product kling-2.5] [--basis metered|list|estimated|invoice] [--date 2026-12-16] [--tool ad_studio] [--ref ad-studio-v2:r2] [--dry]
//   node scripts/rnd-cost.mjs --file costs.jsonl --thread ad-studio [--dry]   (one JSON object per line, same fields)
//
// The service key comes from SUPABASE_SERVICE_ROLE_KEY, or from ../ops/.env beside this repo. It is never printed.
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const args = {}; const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) { const a = argv[i]; if (!a.startsWith("--")) continue; const k = a.slice(2); const v = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : true; args[k] = v; }
const die = (m) => { console.error(`rnd-cost: ${m}`); process.exit(1); };
if (!args.thread) die("--thread is required (the thread or lab the test belongs to, e.g. ad-studio)");
const thread = String(args.thread).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32);
const BASIS = new Set(["metered", "list", "estimated", "invoice"]);
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function row(o) {
  const usd = Number(o.usd); if (!Number.isFinite(usd) || usd <= 0) die(`bad usd: ${o.usd}`);
  if (!o.vendor) die("vendor is required (fal, higgsfield, elevenlabs, anthropic, ...)"); if (!o.what) die("what is required (what the test was, in plain words)");
  const basis = o.basis ?? "metered"; if (!BASIS.has(basis)) die(`basis must be one of ${[...BASIS].join(", ")}`);
  const when = o.date ? (DAY.test(o.date) ? `${o.date}T20:00:00Z` : o.date) : new Date().toISOString(); if (!Number.isFinite(Date.parse(when))) die(`bad date: ${o.date}`);
  return { spent_at: new Date(when).toISOString(), provider: String(o.vendor).toLowerCase().slice(0, 40), product: String(o.product ?? o.what).slice(0, 120), source: "r&d test",
    tool: o.tool ? String(o.tool).slice(0, 40) : null, units: o.units ?? {}, usd: Math.round(usd * 1e6) / 1e6, basis, note: String(o.what).slice(0, 300), writer: `${thread}-thread`, ref: o.ref ? String(o.ref).slice(0, 120) : null };
}
const rows = args.file ? readFileSync(String(args.file), "utf8").split("\n").filter((l) => l.trim()).map((l) => row(JSON.parse(l))) : [row(args)];
const total = rows.reduce((a, r) => a + r.usd, 0);
console.log(`rnd-cost: ${rows.length} row${rows.length === 1 ? "" : "s"}, $${total.toFixed(4)}, writer ${thread}-thread`);
for (const r of rows.slice(0, 20)) console.log(`  ${r.spent_at.slice(0, 10)}  ${r.provider.padEnd(12)} $${r.usd.toFixed(4).padStart(9)}  ${r.note}${r.ref ? `  [${r.ref}]` : ""}`);
if (rows.length > 20) console.log(`  ... ${rows.length - 20} more`);
if (args.dry) { console.log("rnd-cost: dry run, nothing written"); process.exit(0); }

let key = process.env.SUPABASE_SERVICE_ROLE_KEY, url = process.env.SUPABASE_URL;
const envFile = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "ops", ".env");
if ((!key || !url) && existsSync(envFile)) for (const l of readFileSync(envFile, "utf8").split("\n")) { const i = l.indexOf("="); if (i < 1 || l.startsWith("#")) continue; const k = l.slice(0, i).trim(), v = l.slice(i + 1).trim().replace(/^"|"$/g, ""); if (k === "SUPABASE_SERVICE_ROLE_KEY" && !key) key = v; if (k === "SUPABASE_URL" && !url) url = v; }
url = url || "https://gzvxqzguthrpvjtflxcx.supabase.co";
if (!/gzvxqzguthrpvjtflxcx/.test(url)) die("refusing: not the Tradvio Reels Supabase project");
if (!key) die("no SUPABASE_SERVICE_ROLE_KEY (env or ../ops/.env)");
const h = { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
const refs = rows.map((r) => r.ref).filter(Boolean);
let skip = new Set();
if (refs.length) { const q = await fetch(`${url}/rest/v1/studio_costs?select=ref&ref=in.(${refs.map((r) => `"${r.replace(/"/g, "")}"`).join(",")})`, { headers: h }); if (!q.ok) die(`could not check refs (${q.status})`); skip = new Set((await q.json()).map((x) => x.ref)); }
const todo = rows.filter((r) => !r.ref || !skip.has(r.ref));
if (!todo.length) { console.log("rnd-cost: every ref is already booked; nothing written"); process.exit(0); }
const w = await fetch(`${url}/rest/v1/studio_costs`, { method: "POST", headers: { ...h, Prefer: "return=representation" }, body: JSON.stringify(todo) });
if (!w.ok) die(`write failed (${w.status}): ${(await w.text()).slice(0, 200)}`);
const ids = (await w.json()).map((x) => x.id);
console.log(`rnd-cost: booked ${ids.length} row${ids.length === 1 ? "" : "s"} (ids ${ids[0]}${ids.length > 1 ? `-${ids[ids.length - 1]}` : ""})${skip.size ? `, ${skip.size} already booked` : ""}`);
