// A real Postgres in memory (PGlite) with the Clone8 API's migration applied, and a small stand-in for the Supabase
// client that turns the handful of query shapes the API uses into SQL. The API's routes are tested against the real
// tables and functions this way, not against a hand-written fake of them.
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

export const API_MIGRATION = "migrations/20261129000000_api_core.sql";
export const OWNER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", ANN = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
export const USERS: Record<string, { email: string }> = { [OWNER]: { email: "support@clone8.io" }, [ANN]: { email: "ann@synthetic.invalid" } };

export async function apiDb(t: any) {
  const db = new PGlite(); t.after(() => db.close());
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users(id uuid PRIMARY KEY, email text);
    GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
    INSERT INTO auth.users VALUES ${Object.entries(USERS).map(([id, u]) => `('${id}','${u.email}')`).join(",")};
    -- the Studio's own tables, with only the columns the API's hand-off reads or writes
    CREATE TABLE public.studio_collections(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, name text, kind text, status text DEFAULT 'ready', source jsonb DEFAULT '{}', job_id uuid, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
    CREATE TABLE public.studio_assets(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, kind text, name text, object_key text, bytes bigint, status text DEFAULT 'ready', probe jsonb, collection_id uuid, created_at timestamptz DEFAULT now());
    CREATE TABLE public.studio_jobs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, tool text NOT NULL, status text NOT NULL DEFAULT 'queued', asset_id uuid, options jsonb NOT NULL DEFAULT '{}', credits_reserved integer NOT NULL CHECK(credits_reserved >= 0), credits_charged integer, progress jsonb NOT NULL DEFAULT '{}', outputs jsonb NOT NULL DEFAULT '[]', error_code text, notified_at timestamptz, push_notified_at timestamptz, hidden_at timestamptz, created_at timestamptz DEFAULT now(), finished_at timestamptz, updated_at timestamptz DEFAULT now());
  `);
  const sql = await readFile(API_MIGRATION, "utf8");
  await db.exec(sql);
  await db.exec(sql); // safe to run twice
  const rpc = async (fn: string, args: Record<string, unknown>) => {
    const names = Object.keys(args);
    const call = names.map((n, i) => `${n} => $${i + 1}${args[n] !== null && typeof args[n] === "object" ? "::jsonb" : ""}`).join(", ");
    const values = names.map((n) => (args[n] !== null && typeof args[n] === "object" ? JSON.stringify(args[n]) : args[n]));
    return (await db.query<any>(`SELECT to_jsonb(public.${fn}(${call})) r`, values)).rows[0].r;
  };
  return { db, rpc, sb: supabaseLike(db, rpc) };
}

type Filter = { sql: string; value?: unknown };
/** The parts of the Supabase client the API uses. Anything else throws, so a new query shape shows up in a test. */
export function supabaseLike(db: PGlite, rpc: (fn: string, args: Record<string, unknown>) => Promise<any>): any {
  const ident = (s: string) => { if (!/^[a-z_][a-z0-9_]*$/.test(s)) throw new Error(`bad identifier ${s}`); return s; };
  function builder(table: string) {
    ident(table);
    const st: { op: "select" | "insert" | "update" | "upsert"; cols: string; filters: Filter[]; order: string[]; limit: number | null; row: any; returning: boolean; head: boolean; count: boolean; conflict: string | null; join: boolean } =
      { op: "select", cols: "*", filters: [], order: [], limit: null, row: null, returning: false, head: false, count: false, conflict: null, join: false };
    const where = (params: unknown[]) => st.filters.length ? " WHERE " + st.filters.map((f) => { if (f.value === undefined) return f.sql; params.push(f.value); return f.sql.replace("?", `$${params.length}`); }).join(" AND ") : "";
    const project = (r: any) => {
      if (st.cols === "*" || st.join) return r;
      const keep = st.cols.split(",").map((c) => c.trim());
      return Object.fromEntries(keep.map((c) => [c, r[c]]));
    };
    async function run(): Promise<{ data: any; error: any; count?: number | null }> {
      try {
        const params: unknown[] = [];
        if (st.op === "select") {
          if (st.head) { const w = where(params); const n = (await db.query<any>(`SELECT count(*)::int n FROM public.${table} t${w}`, params)).rows[0].n; return { data: null, error: null, count: n }; }
          const w = where(params);
          const q = `SELECT to_jsonb(t.*) r FROM public.${table} t${w}${st.order.length ? " ORDER BY " + st.order.join(", ") : ""}${st.limit ? ` LIMIT ${st.limit}` : ""}`;
          let rows = (await db.query<any>(q, params)).rows.map((x) => x.r);
          if (st.join) for (const r of rows) r.workspace = (await db.query<any>("SELECT to_jsonb(w.*) r FROM public.api_workspaces w WHERE id = $1", [r.workspace_id])).rows[0]?.r ?? null;
          return { data: rows.map(project), error: null };
        }
        const keys = Object.keys(st.row).map(ident);
        params.push(JSON.stringify(st.row));
        const rec = `jsonb_populate_record(null::public.${table}, $1::jsonb) r`;
        if (st.op === "update") {
          const w = where(params);
          const q = `UPDATE public.${table} t SET ${keys.map((k) => `${k} = r.${k}`).join(", ")} FROM ${rec}${w} RETURNING to_jsonb(t.*) r`;
          return { data: (await db.query<any>(q, params)).rows.map((x) => project(x.r)), error: null };
        }
        const conflict = st.op === "upsert" && st.conflict ? ` ON CONFLICT (${ident(st.conflict)}) DO UPDATE SET ${ident(st.conflict)} = EXCLUDED.${st.conflict}` : "";
        const q = `INSERT INTO public.${table}(${keys.join(", ")}) SELECT ${keys.map((k) => `r.${k}`).join(", ")} FROM ${rec}${conflict} RETURNING to_jsonb(${table}.*) r`;
        return { data: (await db.query<any>(q, params)).rows.map((x) => project(x.r)), error: null };
      } catch (e: any) { return { data: null, error: { message: String(e?.message ?? e) } }; }
    }
    const one = async (strict: boolean) => { const r = await run(); if (r.error) return r; const rows = r.data as any[]; if (rows.length > 1 || (strict && rows.length !== 1)) return { data: null, error: { message: `expected one row, got ${rows.length}` } }; return { data: rows[0] ?? null, error: null }; };
    const b: any = {
      select(cols = "*", o: any = {}) {
        if (st.op === "select") { st.cols = cols; st.head = !!o.head; st.count = !!o.count; if (/workspace:api_workspaces/.test(cols)) st.join = true; }
        else { st.returning = true; st.cols = cols; }
        return b;
      },
      insert(row: any) { st.op = "insert"; st.row = row; return b; },
      update(row: any) { st.op = "update"; st.row = row; return b; },
      upsert(row: any, o: any = {}) { st.op = "upsert"; st.row = row; st.conflict = o.onConflict ?? null; return b; },
      eq(c: string, v: unknown) { st.filters.push({ sql: `t.${ident(c)} = ?`, value: v }); return b; },
      lt(c: string, v: unknown) { st.filters.push({ sql: `t.${ident(c)} < ?`, value: v }); return b; },
      lte(c: string, v: unknown) { st.filters.push({ sql: `t.${ident(c)} <= ?`, value: v }); return b; },
      gte(c: string, v: unknown) { st.filters.push({ sql: `t.${ident(c)} >= ?`, value: v }); return b; },
      is(c: string, v: null) { if (v !== null) throw new Error("is() only with null"); st.filters.push({ sql: `t.${ident(c)} IS NULL` }); return b; },
      not(c: string, op: string, v: null) { if (op !== "is" || v !== null) throw new Error("not() only as not(col, 'is', null)"); st.filters.push({ sql: `t.${ident(c)} IS NOT NULL` }); return b; },
      in(c: string, vs: unknown[]) { st.filters.push({ sql: `t.${ident(c)}::text = ANY(string_to_array(?, ','))`, value: vs.map(String).join(",") }); return b; },
      order(c: string, o: any = {}) { st.order.push(`t.${ident(c)} ${o.ascending === false ? "DESC" : "ASC"}`); return b; },
      limit(n: number) { st.limit = Math.floor(n); return b; },
      maybeSingle: () => one(false),
      single: () => one(true),
      then: (ok: any, err: any) => run().then(ok, err),
    };
    return b;
  }
  return {
    from: builder,
    rpc: async (fn: string, args: Record<string, unknown>) => { try { return { data: await rpc(ident(fn), args), error: null }; } catch (e: any) { return { data: null, error: { message: String(e?.message ?? e) } }; } },
    storage: { from: (bucket: string) => ({ createSignedUrl: async (key: string, seconds: number) => ({ data: { signedUrl: `https://storage.test/${bucket}/${key}?for=${seconds}` }, error: null }) }) },
    auth: { admin: { getUserById: async (id: string) => ({ data: { user: USERS[id] ? { email: USERS[id].email, email_confirmed_at: "2026-01-01T00:00:00Z" } : null }, error: null }) } },
  };
}
