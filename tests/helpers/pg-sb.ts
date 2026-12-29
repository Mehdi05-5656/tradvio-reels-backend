// A stand-in for the Supabase client over a real Postgres (PGlite) with the real studio migrations, so what a test proves
// about a table (its limits, its cascades, a write that must not go over a newer one) is what production would do.
// Covers what the Anime Studio room uses; anything else throws, so a test never passes on something it does not do.
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

export const ANN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", BOB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
export async function studioDb(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE SCHEMA auth; CREATE SCHEMA storage;
    CREATE TABLE auth.users(id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb, created_at timestamptz DEFAULT now(), last_sign_in_at timestamptz, email_confirmed_at timestamptz);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';
    CREATE TABLE storage.buckets(id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    CREATE TABLE storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid, metadata jsonb, created_at timestamptz DEFAULT now());
    GRANT USAGE ON SCHEMA public, auth, storage TO anon, authenticated, service_role;
    INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES ('${ANN}','ann@synthetic.invalid','{}'),('${BOB}','bob@synthetic.invalid','{}');`);
  const skipped: string[] = [];
  for (const f of (await readdir("migrations")).filter((x) => /studio/.test(x)).sort()) try { await db.exec(await readFile(`migrations/${f}`, "utf8")); } catch (e: any) { await db.exec("ROLLBACK").catch(() => undefined); skipped.push(`${f}: ${String(e?.message ?? e).slice(0, 120)}`); }
  (db as any).skipped = skipped; return db;
}

const COL = /^[a-z_][a-z0-9_]*((->>?)([a-z_][a-z0-9_]*|\d+))*$/i;
const col = (c: string) => { if (!COL.test(c)) throw new Error(`pg-sb: column "${c}"`); return c.split(/(->>?)/).map((p, i) => (i === 0 ? `"${p}"` : /^->/.test(p) || /^\d+$/.test(p) ? p : `'${p}'`)).join(""); };
const val = (v: unknown) => (v !== null && typeof v === "object" ? JSON.stringify(v) : v);
type Out = { data: any; error: any; count?: number | null };
class Query implements PromiseLike<Out> {
  private wheres: string[] = []; private args: unknown[] = []; private orders: string[] = []; private lim = ""; private cols = "*"; private one: "" | "maybe" | "single" = ""; private want = false; private head = false; private counted = false;
  constructor(private db: PGlite, private table: string, private verb: "select" | "insert" | "update" | "delete" | "upsert" = "select", private body?: any, private opt: any = {}, private seen?: (q: { table: string; verb: string; body?: any }) => void) { this.want = verb === "select"; }
  select(cols = "*", o: { count?: string; head?: boolean } = {}) { this.cols = cols; this.want = true; this.head = !!o.head; this.counted = !!o.count; return this; }
  private arg(v: unknown) { this.args.push(val(v)); return `$${this.args.length}`; }
  private cmp(c: string, op: string, v: unknown) { this.wheres.push(`${col(c)} ${op} ${this.arg(/->>/.test(c) ? String(v) : v)}`); return this; }
  eq(c: string, v: unknown) { return this.cmp(c, "=", v); } neq(c: string, v: unknown) { return this.cmp(c, "<>", v); } lt(c: string, v: unknown) { return this.cmp(c, "<", v); } lte(c: string, v: unknown) { return this.cmp(c, "<=", v); } gt(c: string, v: unknown) { return this.cmp(c, ">", v); } gte(c: string, v: unknown) { return this.cmp(c, ">=", v); }
  ilike(c: string, v: string) { return this.cmp(c, "ILIKE", v); } like(c: string, v: string) { return this.cmp(c, "LIKE", v); }
  is(c: string, v: null | boolean) { this.wheres.push(`${col(c)} IS ${v === null ? "NULL" : v ? "TRUE" : "FALSE"}`); return this; }
  in(c: string, v: unknown[]) { this.wheres.push(v.length ? `${col(c)}::text IN (${v.map((x) => this.arg(String(x))).join(",")})` : "FALSE"); return this; }
  not(c: string, op: string, v: unknown) { if (op === "is" && v === null) this.wheres.push(`${col(c)} IS NOT NULL`); else if (op === "in") this.wheres.push(`${col(c)}::text <> ALL(string_to_array(${this.arg(String(v).replace(/^\(|\)$/g, "").replace(/"/g, ""))}, ','))`); else throw new Error(`pg-sb: not ${op}`); return this; }
  order(c: string, o: { ascending?: boolean; nullsFirst?: boolean } = {}) { this.orders.push(`${col(c)} ${o.ascending === false ? "DESC" : "ASC"}`); return this; }
  limit(n: number) { this.lim = ` LIMIT ${Number(n)}`; return this; } range(a: number, b: number) { this.lim = ` LIMIT ${b - a + 1} OFFSET ${a}`; return this; }
  maybeSingle() { this.one = "maybe"; return this; } single() { this.one = "single"; return this; } abortSignal() { return this; } returns() { return this; }
  private picked() { if (this.cols.trim() === "*") return "to_jsonb(t.*)"; const parts = this.cols.split(",").map((x) => x.trim()).filter(Boolean).map((x) => { const m = /^([a-z_0-9]+):(.+)$/i.exec(x); const c = m ? m[2] : x, name = m ? m[1] : c.split(/->>?/).pop()!; return `'${name}', ${col(c)}`; });
    const out: string[] = []; for (let i = 0; i < parts.length; i += 45) out.push(`jsonb_build_object(${parts.slice(i, i + 45).join(", ")})`); return out.join(" || "); }
  private async run(): Promise<Out> {
    this.seen?.({ table: this.table, verb: this.verb, body: this.body }); const T = `public."${this.table}"`, where = () => (this.wheres.length ? ` WHERE ${this.wheres.join(" AND ")}` : ""); let rows: any[] = [], count: number | null = null;
    if (this.verb === "select") {
      if (this.counted) count = Number((await this.db.query<any>(`SELECT count(*) n FROM ${T} t${where()}`, this.args as any[])).rows[0].n); if (this.head) return { data: null, error: null, count };
      rows = (await this.db.query<any>(`SELECT ${this.picked()} r FROM ${T} t${where()}${this.orders.length ? ` ORDER BY ${this.orders.join(", ")}` : ""}${this.lim}`, this.args as any[])).rows;
    } else if (this.verb === "delete") rows = (await this.db.query<any>(`DELETE FROM ${T} t${where()} RETURNING ${this.picked()} r`, this.args as any[])).rows;
    else if (this.verb === "update") { const keys = Object.keys(this.body).filter((k) => this.body[k] !== undefined), at = this.args.length + 1; if (!keys.length) throw new Error("pg-sb: empty update");
      rows = (await this.db.query<any>(`UPDATE ${T} t SET (${keys.map((k) => `"${k}"`).join(",")}) = ROW(${keys.map((k) => `(SELECT s."${k}" FROM jsonb_populate_record(NULL::${T}, $${at}::jsonb) s)`).join(",")})${where()} RETURNING ${this.picked()} r`, [...this.args, JSON.stringify(this.body)] as any[])).rows; }
    else { const list: any[] = Array.isArray(this.body) ? this.body : [this.body]; if (!list.length) return { data: [], error: null }; const keys = [...new Set(list.flatMap((r) => Object.keys(r).filter((k) => r[k] !== undefined)))];
      const clash = this.verb === "upsert" ? ` ON CONFLICT (${String(this.opt.onConflict ?? "id").split(",").map((k) => `"${k.trim()}"`).join(",")}) DO ${this.opt.ignoreDuplicates ? "NOTHING" : `UPDATE SET ${keys.map((k) => `"${k}" = EXCLUDED."${k}"`).join(", ")}`}` : "";
      rows = (await this.db.query<any>(`INSERT INTO ${T} AS t (${keys.map((k) => `"${k}"`).join(",")}) SELECT ${keys.map((k) => `s."${k}"`).join(",")} FROM jsonb_populate_recordset(NULL::${T}, $1::jsonb) s${clash} RETURNING ${this.picked()} r`, [JSON.stringify(list)])).rows; }
    const data = rows.map((r) => r.r); if (!this.want) return { data: null, error: null };
    if (this.one) { if (data.length > 1) return { data: null, error: { code: "PGRST116", message: "more than one row" } }; if (!data.length) return this.one === "single" ? { data: null, error: { code: "PGRST116", message: "no rows" } } : { data: null, error: null }; return { data: data[0], error: null }; }
    return { data, error: null, count };
  }
  then<A = Out, B = never>(ok?: ((v: Out) => A | PromiseLike<A>) | null, no?: ((e: any) => B | PromiseLike<B>) | null): Promise<A | B> {
    return this.run().catch((e: any): Out => { if (/^pg-sb/.test(String(e?.message))) throw e; return { data: null, error: { code: e?.code ?? "XX000", message: String(e?.message ?? e) } }; }).then(ok as any, no as any);
  }
  catch(no: (e: any) => any) { return this.then(undefined, no); } finally(f: () => void) { return this.then().finally(f); }
}
export type Files = Map<string, { bytes: Buffer; type?: string }>;
/** `down`: names of tables whose next asks fail (a hiccup), one per entry. `seen`: every ask, for counting and proving. */
export function pgSb(db: PGlite, o: { files?: Files; down?: string[]; seen?: (q: { table: string; verb: string; body?: any }) => void; url?: (bucket: string, key: string) => string } = {}): any {
  const files: Files = o.files ?? new Map(), link = o.url ?? ((b, k) => `https://files.test/${b}/${k}`), at = (b: string, k: string) => `${b}/${k}`;
  const from = (table: string) => { const i = o.down?.indexOf(table) ?? -1; if (i >= 0) { o.down!.splice(i, 1); const bad: any = new Proxy({}, { get: (_t, p) => (p === "then" ? (ok: any) => Promise.resolve({ data: null, error: { code: "08006", message: "connection lost" } }).then(ok) : () => bad) }); return bad; }
    const q = (verb: any, body?: any, opt?: any) => new Query(db, table, verb, body, opt, o.seen);
    return { select: (c?: string, x?: any) => q("select").select(c, x), insert: (b: any) => q("insert", b), update: (b: any) => q("update", b), upsert: (b: any, x?: any) => q("upsert", b, x), delete: () => q("delete") }; };
  return { from, files, rpc: (fn: string, args: Record<string, unknown> = {}) => { const keys = Object.keys(args).filter((k) => args[k] !== undefined);
      const run = db.query<any>(`SELECT to_jsonb(${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")})) r`, keys.map((k) => val(args[k])) as any[]).then((r) => ({ data: r.rows.length === 1 ? r.rows[0].r : r.rows.map((x) => x.r), error: null }), (e: any) => ({ data: null, error: { code: e?.code, message: String(e?.message ?? e) } }));
      return Object.assign(run, { maybeSingle: () => run, single: () => run }); },
    storage: { from: (b: string) => ({
      upload: async (k: string, bytes: any, x: any = {}) => { files.set(at(b, k), { bytes: Buffer.from(bytes), type: x.contentType }); return { data: { path: k }, error: null }; },
      download: async (k: string) => { const f = files.get(at(b, k)); return f ? { data: new Blob([f.bytes as any]), error: null } : { data: null, error: { message: "Object not found" } }; },
      createSignedUrl: async (k: string) => (files.has(at(b, k)) ? { data: { signedUrl: link(b, k) }, error: null } : { data: null, error: { message: "Object not found" } }),
      createSignedUrls: async (ks: string[]) => ({ data: ks.map((k) => ({ path: k, signedUrl: files.has(at(b, k)) ? link(b, k) : null, error: null })), error: null }),
      createSignedUploadUrl: async (k: string) => ({ data: { path: k, token: "t", signedUrl: link(b, k) }, error: null }),
      list: async (dir: string, x: any = {}) => ({ data: [...files.entries()].filter(([p]) => p.startsWith(`${at(b, dir)}/`)).map(([p, f]) => ({ name: p.slice(at(b, dir).length + 1), metadata: { size: f.bytes.length } })).filter((f) => !f.name.includes("/") && (!x.search || f.name.includes(x.search))).slice(0, x.limit ?? 100), error: null }),
      remove: async (ks: string[]) => { for (const k of ks) files.delete(at(b, k)); return { data: ks.map((name) => ({ name })), error: null }; } }) },
    auth: { admin: { getUserById: async (id: string) => ({ data: { user: { id, email: `${id.slice(0, 3)}@synthetic.invalid` } }, error: null }) } } };
}
/** An anime show with a written series and drawn characters, as the studio keeps them. */
export async function animeShow(sb: any, u = ANN, over: Record<string, unknown> = {}): Promise<any> {
  const pic = async (name: string) => { const key = `${u}/${randomUUID()}.png`, a = await sb.from("studio_assets").insert({ user_id: u, kind: "image", name: `${name}.png`, object_key: key, bytes: 1000, status: "ready" }).select("*").maybeSingle(); if (a.error) throw new Error(a.error.message); sb.files.set(`studio-uploads/${key}`, { bytes: Buffer.from("png") }); return a.data.id; };
  const cast = [{ id: "c1", name: "Kaoru", describe: "a girl of 17 with short black hair and a grey coat", asset_id: await pic("kaoru"), personality: "quiet, stubborn" }, { id: "c2", name: "Jun", describe: "a boy of 15 with a red scarf", asset_id: await pic("jun") }];
  const bible = { logline: "A lantern keeper guards a drowned village.", world: "An island of salt flats.", rules: ["The sea took the old village."], tone: "calm", anime: { v: 1, genre: "fantasy", idea: "lanterns", arc: [], places: [{ id: "harbour", name: "The harbour", describe: "a small harbour", layout: "" }], proposed: [] } };
  const r = await sb.from("studio_shows").insert({ user_id: u, name: "Salt Lanterns", look: "anime", studio: "anime", cast, bible, ...over }).select("*").maybeSingle(); if (r.error) throw new Error(r.error.message); return r.data;
}
