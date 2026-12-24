// content_first_steps (migrations/2026_12_24_content_first_steps.sql) on a real Postgres: what each person pressed before
// signing up, opened after the questions and made first.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

test("content_first_steps: the press before the questions, the first tools after them, the first thing made; service role only", async () => {
  const db = new PGlite();
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE studio_customers(user_id uuid, created_at timestamptz, onboarding jsonb);
    CREATE TABLE studio_events(id bigserial, user_id uuid, kind text, name text, created_at timestamptz);
    CREATE TABLE studio_jobs(user_id uuid, tool text, options jsonb, created_at timestamptz);`);
  await db.exec(readFileSync("migrations/2026_12_24_content_first_steps.sql", "utf8"));
  const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`, t = (s: number) => new Date(Date.UTC(2026, 11, 20) + s * 1000).toISOString();
  const page = (u: number, name: string, s: number, kind = "page") => db.query(`INSERT INTO studio_events(user_id,kind,name,created_at) VALUES ($1,$2,$3,$4)`, [id(u), kind, name, t(s)]);
  await db.query(`INSERT INTO studio_customers VALUES ($1,$2,$3),($4,$2,NULL),($5,$2,NULL),($6,$7,NULL)`, [id(1), t(0), JSON.stringify({ completed_at: t(90) }), id(2), id(3), id(4), "2026-01-01T00:00:00Z"]);
  // 1: pressed SEKAI, answered, then opened chat, clips, anime, swap, town; made an anime film first
  for (const [n, s] of [["onboarding", 2], ["anime", 4], ["clips", 60], ["pricing", 95], ["chat", 100], ["clips", 110], ["anime", 120], ["swap", 130], ["town", 140]] as const) await page(1, n, s);
  await db.query(`INSERT INTO studio_jobs VALUES ($1,'swap','{}',$2),($1,'kage_motion','{"anime_episode":{"a":1}}',$3)`, [id(1), t(900), t(500)]);
  // 2: no answers: what comes after the first minute is "opened", and three days later counts for nothing
  await page(2, "home", 3); await page(2, "swap", 80, "press"); await page(2, "town", 100); await page(2, "clips", 3 * 86400);
  await page(4, "clips", 4); // signed up before the date asked for
  const r = (await db.query<any>(`SELECT content_first_steps('2026-11-01') AS v`)).rows[0].v;
  assert.deepEqual([...r].sort((a: any, b: any) => (a[0] < b[0] ? -1 : 1)), [[id(1), "anime", ["clips", "anime", "swap"], "sekai"], [id(2), null, ["town"], null]]);
  assert.deepEqual((await db.query<any>(`SELECT content_first_steps('2027-01-01') AS v`)).rows[0].v, []);
  const can = async (role: string) => (await db.query<any>(`SELECT has_function_privilege($1,'content_first_steps(timestamptz)','execute') AS ok`, [role])).rows[0].ok;
  assert.equal(await can("anon"), false); assert.equal(await can("authenticated"), false); assert.equal(await can("service_role"), true);
  await db.close();
});
