// Writing a Google Sheet from the server (owner, Nov 29 2026: the daily tracker as a sheet in his Drive, refreshed by
// itself every night). No library: a service account signs its own token (RS256) and the Sheets API v4 is called with
// fetch. The sheet is shared with the service account's address as an editor; the account can touch nothing else.
//
//   GOOGLE_SHEETS_KEY   the service account's key file (the JSON as it was downloaded, or that JSON in base64)
//
// writeWorkbook replaces the named tabs whole (values, sizes, formats, colours) and leaves any other tab alone. Values
// are written RAW: text that starts with "=" stays text, nothing a person typed can become a formula.
import { createSign } from "node:crypto";

type Env = Record<string, string | undefined>;
export type Fmt = "text" | "int" | "usd" | "usd4" | "pct" | "min";
export type Cell = string | number | null;
export type Tab = {
  title: string; /** one or two sentences on how to read the tab: row 1 */ note: string; /** row 2, frozen with row 1 */ header: string[]; rows: Cell[][];
  /** each column's number format */ cols: Fmt[];
  /** a row whose numbers are formatted on their own (the Overview's lines): data-row index -> format for columns 1.. */ rowFmt?: Record<number, Fmt>;
  /** data rows that are a block's title: bold on a tint */ bands?: number[];
  /** red-to-green: whole columns, or single rows (columns 1..) */ colour?: Array<{ col?: number; row?: number; kind: "margin" | "success" }>;
  /** a filter on the header row */ filter?: boolean; frozenCols?: number; /** pixel widths, by column; the rest by format */ widths?: Record<number, number>;
};
export type SheetsDeps = { env?: Env; fetch?: typeof fetch; now?: () => number };

const API = "https://sheets.googleapis.com/v4/spreadsheets";
const PATTERN: Record<Exclude<Fmt, "text">, string> = { int: "#,##0", usd: "$#,##0.00", usd4: "$0.0000", pct: "0.0%", min: "0.0" };
const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");

/** The service account from the setting, or null when it is missing or not a key file. */
export function serviceAccount(env: Env = process.env): { client_email: string; private_key: string } | null {
  const raw = (env.GOOGLE_SHEETS_KEY ?? "").trim(); if (!raw) return null;
  for (const text of [raw, Buffer.from(raw, "base64").toString("utf8")]) {
    try { const k = JSON.parse(text); if (typeof k?.client_email === "string" && typeof k?.private_key === "string") return { client_email: k.client_email, private_key: k.private_key }; } catch { /* the other form */ }
  }
  return null;
}

/** An access token for the Sheets API, good for an hour. */
export async function sheetsToken(sa: { client_email: string; private_key: string }, deps: SheetsDeps = {}): Promise<string> {
  const now = Math.floor((deps.now ?? Date.now)() / 1000);
  const head = b64u(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64u(JSON.stringify({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/spreadsheets", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 }));
  const sig = b64u(createSign("RSA-SHA256").update(`${head}.${claim}`).sign(sa.private_key));
  const r = await (deps.fetch ?? fetch)("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${head}.${claim}.${sig}` }).toString() });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(`google token ${r.status}: ${String(j.error_description ?? j.error ?? "no token").slice(0, 160)}`);
  return String(j.access_token);
}

const quote = (title: string) => `'${title.replace(/'/g, "''")}'`;
const rgb = (hex: string) => ({ red: parseInt(hex.slice(1, 3), 16) / 255, green: parseInt(hex.slice(3, 5), 16) / 255, blue: parseInt(hex.slice(5, 7), 16) / 255 });
const RED = rgb("#f4c7c3"), WHITE = rgb("#ffffff"), GREEN = rgb("#b7e1cd");
/** Where red ends, white sits and green begins: margins in thirds around 30 %, success rates around 90 %. */
const SCALE = { margin: [0, 0.3, 0.6], success: [0.7, 0.9, 1] } as const;

/** Row 1: "How to read this" in the first column, the note itself in the first column that scrolls. */
export function noteRow(tab: Tab): Cell[] {
  const frozen = Math.min(tab.frozenCols ?? 1, Math.max(tab.header.length, 1) - 1), row: Cell[] = Array.from({ length: frozen + 1 }, () => "");
  row[0] = "How to read this"; row[frozen] = tab.note.replace(/^How to read this:\s*/, "");
  return row;
}

/** The requests that lay one tab out (after its values are written). Pure. */
export function formatRequests(sheetId: number, tab: Tab): any[] {
  const nCols = Math.max(tab.header.length, 1), nRows = tab.rows.length + 2, out: any[] = [];
  const range = (r0: number, r1: number, c0: number, c1: number) => ({ sheetId, startRowIndex: r0, endRowIndex: r1, startColumnIndex: c0, endColumnIndex: c1 });
  const cell = (r: any, format: any, fields: string) => out.push({ repeatCell: { range: r, cell: { userEnteredFormat: format }, fields } });
  // row 1: the note, across the page. It starts after the frozen columns: Google refuses a merge that crosses them.
  const frozen = Math.min(tab.frozenCols ?? 1, nCols - 1);
  if (nCols - frozen > 1) out.push({ mergeCells: { range: range(0, 1, frozen, Math.min(nCols, frozen + 10)), mergeType: "MERGE_ALL" } });
  cell(range(0, 1, 0, nCols), { wrapStrategy: "WRAP", verticalAlignment: "TOP", textFormat: { italic: true, foregroundColor: rgb("#444444") } }, "userEnteredFormat(wrapStrategy,verticalAlignment,textFormat)");
  out.push({ updateDimensionProperties: { range: { sheetId, dimension: "ROWS", startIndex: 0, endIndex: 1 }, properties: { pixelSize: 92 }, fields: "pixelSize" } });
  // row 2: the column names
  cell(range(1, 2, 0, nCols), { wrapStrategy: "WRAP", verticalAlignment: "MIDDLE", backgroundColor: rgb("#e8eaed"), textFormat: { bold: true } }, "userEnteredFormat(wrapStrategy,verticalAlignment,backgroundColor,textFormat)");
  out.push({ updateDimensionProperties: { range: { sheetId, dimension: "ROWS", startIndex: 1, endIndex: 2 }, properties: { pixelSize: 54 }, fields: "pixelSize" } });
  // number formats: runs of columns that share one, then the rows that have their own
  for (let c = 0; c < nCols;) {
    let e = c + 1; while (e < nCols && tab.cols[e] === tab.cols[c]) e++;
    const f = tab.cols[c] ?? "text";
    if (f !== "text" && nRows > 2) cell(range(2, nRows, c, e), { numberFormat: { type: f === "pct" ? "PERCENT" : f.startsWith("usd") ? "CURRENCY" : "NUMBER", pattern: PATTERN[f] }, horizontalAlignment: "RIGHT" }, "userEnteredFormat(numberFormat,horizontalAlignment)");
    c = e;
  }
  for (const [i, f] of Object.entries(tab.rowFmt ?? {})) if (f !== "text")
    cell(range(Number(i) + 2, Number(i) + 3, 1, nCols), { numberFormat: { type: f === "pct" ? "PERCENT" : f.startsWith("usd") ? "CURRENCY" : "NUMBER", pattern: PATTERN[f] }, horizontalAlignment: "RIGHT" }, "userEnteredFormat(numberFormat,horizontalAlignment)");
  for (const i of tab.bands ?? []) cell(range(i + 2, i + 3, 0, nCols), { backgroundColor: rgb("#d2e3fc"), textFormat: { bold: true } }, "userEnteredFormat(backgroundColor,textFormat)");
  // widths
  for (let c = 0; c < nCols; c++) out.push({ updateDimensionProperties: { range: { sheetId, dimension: "COLUMNS", startIndex: c, endIndex: c + 1 },
    properties: { pixelSize: tab.widths?.[c] ?? (c === 0 ? 190 : (tab.cols[c] ?? "text") === "text" ? 140 : 96) }, fields: "pixelSize" } });
  // red to green
  (tab.colour ?? []).forEach((k) => {
    const r = k.row != null ? range(k.row + 2, k.row + 3, 1, nCols) : range(2, nRows, k.col!, k.col! + 1), [lo, mid, hi] = SCALE[k.kind];
    if (r.endRowIndex > r.startRowIndex) out.push({ addConditionalFormatRule: { index: 0, rule: { ranges: [r], gradientRule: {
      minpoint: { color: RED, type: "NUMBER", value: String(lo) }, midpoint: { color: WHITE, type: "NUMBER", value: String(mid) }, maxpoint: { color: GREEN, type: "NUMBER", value: String(hi) } } } } });
  });
  if (tab.filter && tab.rows.length) out.push({ setBasicFilter: { filter: { range: range(1, nRows, 0, nCols) } } });
  return out;
}

/** Replaces each named tab of the sheet. Returns what was written. */
export async function writeWorkbook(spreadsheetId: string, tabs: Tab[], deps: SheetsDeps = {}): Promise<{ tabs: number; rows: number; cells: number }> {
  const sa = serviceAccount(deps.env ?? process.env); if (!sa) throw new Error("GOOGLE_SHEETS_KEY is not a service account key");
  const f = deps.fetch ?? fetch, token = await sheetsToken(sa, deps), base = `${API}/${encodeURIComponent(spreadsheetId)}`;
  const call = async (method: string, path: string, body?: unknown): Promise<any> => {
    const r = await f(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`google sheets ${method} ${path.split("?")[0]} ${r.status}: ${String(j?.error?.message ?? "").slice(0, 200)}`);
    return j;
  };
  const read = async () => new Map<string, any>(((await call("GET", "?fields=sheets(properties(sheetId,title),conditionalFormats,basicFilter)")).sheets ?? []).map((s: any) => [String(s.properties?.title), s]));
  let have = await read();
  const missing = tabs.filter((t) => !have.has(t.title));
  if (missing.length) { await call("POST", ":batchUpdate", { requests: missing.map((t) => ({ addSheet: { properties: { title: t.title } } })) }); have = await read(); }
  // 1. each tab emptied of its old layout and sized for tonight's rows
  const reset: any[] = [];
  tabs.forEach((t, i) => {
    const s = have.get(t.title), sheetId = Number(s.properties.sheetId), whole = { sheetId };
    for (let k = (s.conditionalFormats ?? []).length - 1; k >= 0; k--) reset.push({ deleteConditionalFormatRule: { sheetId, index: k } });
    if (s.basicFilter) reset.push({ clearBasicFilter: { sheetId } });
    reset.push({ unmergeCells: { range: whole } }, { updateCells: { range: whole, fields: "userEnteredValue,userEnteredFormat" } },
      { updateSheetProperties: { properties: { sheetId, index: i, gridProperties: { rowCount: Math.max(t.rows.length + 2, 3), columnCount: Math.max(t.header.length, 1), frozenRowCount: 2, frozenColumnCount: t.frozenCols ?? 1 } },
        fields: "index,gridProperties(rowCount,columnCount,frozenRowCount,frozenColumnCount)" } });
  });
  await call("POST", ":batchUpdate", { requests: reset });
  // 2. the values, a few thousand rows a request
  let rows = 0, cells = 0;
  for (const t of tabs) {
    const all: Cell[][] = [noteRow(t), t.header, ...t.rows];
    for (let at = 0; at < all.length; at += 4000) {
      const part = all.slice(at, at + 4000).map((r) => r.map((c) => (c == null || (typeof c === "number" && !Number.isFinite(c)) ? "" : c)));
      await call("POST", "/values:batchUpdate", { valueInputOption: "RAW", data: [{ range: `${quote(t.title)}!A${at + 1}`, majorDimension: "ROWS", values: part }] });
    }
    rows += t.rows.length; cells += t.rows.reduce((n, r) => n + r.length, 0);
  }
  // 3. the layout
  await call("POST", ":batchUpdate", { requests: tabs.flatMap((t) => formatRequests(Number(have.get(t.title).properties.sheetId), t)) });
  return { tabs: tabs.length, rows, cells };
}
