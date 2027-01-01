// What the server saves is always something the database can read (Dec 27 2026). Text cut by .slice() can end in half of
// an emoji (a lone UTF-16 surrogate); JSON.stringify writes that half as "\ud83c", and the database's API refuses the
// whole request with PGRST102 "Empty or invalid json". A Clips run on a video whose title had an emoji across its 100th
// character could never be started: 50 tries from about 8 customers between Dec 26 15:23 and Dec 27 20:48 PT, all answered 500.
// More than a thousand places cut text, so the half is dropped here, where every save goes by. JSON.stringify writes a
// "\ud..." escape ONLY for a lone half (whole emoji go out as themselves), so a body without one is sent on untouched,
// the same string, and only a request that would certainly have been refused is changed. The same trap on the Claude side:
// claude-body.ts.
const ESCAPE = /\\(?:u(d[89a-f][0-9a-f]{2})|[\s\S])/g;

/** JSON text without its lone halves; the same string when there are none. */
export const dbBody = (json: string): string =>
  json.includes("\\ud") ? json.replace(ESCAPE, (m, half) => (half ? "" : m)) : json;

/** fetch for the database client: JSON bodies to the tables and functions (/rest/v1/) go through dbBody, all else as is. */
export const dbFetch: typeof fetch = (input, init) => {
  if (typeof init?.body === "string" && init.body.includes("\\ud") && String((input as any)?.url ?? input).includes("/rest/v1/")) {
    return fetch(input, { ...init, body: dbBody(init.body) });
  }
  return fetch(input, init);
};
