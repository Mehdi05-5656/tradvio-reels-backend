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

/** The same as readAll, returning { data, error } like a single query, for code that checks r.error. */
export async function readAllResult<T>(page: (from: number, to: number) => PromiseLike<{ data: any; error: any }>, cap = 200_000): Promise<{ data: T[] | null; error: any }> {
  try { return { data: await readAll<T>(page, cap), error: null }; } catch (error) { return { data: null, error }; }
}
