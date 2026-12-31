// Every row of a query, 1,000 at a time. The database answers at most 1,000 rows a request whatever .limit() asks for
// (Dec 11 2026: the Content page read 1,000 of 1,801 sign-ups; the checkout watcher's "already written" check saw
// 1,000 of its own rows and wrote about 1,070 duplicates after every restart, 104,000 in all). Give it a query ordered
// by a unique column (an id last) so pages never overlap or skip, and a cap on how many rows to read at most.
export async function readAll<T>(page: (from: number, to: number) => PromiseLike<{ data: any; error: any }>, cap = 200_000): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < cap; from += 1000) {
    const r = await page(from, Math.min(from + 999, cap - 1));
    if (r.error) throw r.error;
    const rows = (r.data ?? []) as T[];
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  return out;
}

export type Gate = <T>(f: () => Promise<T>) => Promise<T>;
/** At most `n` reads of the database in flight at once. One gate is shared by a whole read of the tables, so the read
 *  can go side by side without ever holding more of the database's attention than `n` requests (the server's other
 *  requests go through the same database). */
export function gate(n: number): Gate {
  let free = Math.max(1, n); const waiting: Array<() => void> = [];
  return async (f) => {
    if (free > 0) free--; else await new Promise<void>((r) => waiting.push(r));
    try { return await f(); } finally { const next = waiting.shift(); if (next) next(); else free++; }
  };
}
/** Lists that come in pages of 1,000, several pages asked together: the first alone (most lists fit in it), then `wide` at
 *  a time. The rows come back in order and end at the first page that is not full, as when read one after the other. */
export async function inPages<T>(page: (n: number) => Promise<T[]>, pages: number, wide = 4): Promise<T[]> {
  const out: T[] = [];
  for (let n = 0, k = 1; n < pages; n += k, k = wide) {
    const got = await Promise.all(Array.from({ length: Math.min(k, pages - n) }, (_, i) => page(n + i)));
    for (const rows of got) { for (const r of rows) out.push(r); if (rows.length < 1000) return out; }
  }
  return out;
}
/** The same rows as readAll, with several pages asked together through `go`. */
export function readAllWide<T>(go: Gate, page: (from: number, to: number) => PromiseLike<{ data: any; error: any }>, cap = 200_000): Promise<T[]> {
  return inPages<T>((n) => go(async () => { const r = await page(n * 1000, Math.min(n * 1000 + 999, cap - 1)); if (r.error) throw r.error; return (r.data ?? []) as T[]; }), Math.ceil(cap / 1000));
}

/** The same as readAll, returning { data, error } like a single query, for code that checks r.error. */
export async function readAllResult<T>(page: (from: number, to: number) => PromiseLike<{ data: any; error: any }>, cap = 200_000): Promise<{ data: T[] | null; error: any }> {
  try { return { data: await readAll<T>(page, cap), error: null }; } catch (error) { return { data: null, error }; }
}
