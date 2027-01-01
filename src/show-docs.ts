// A show's own documents, read into text (the production room, Dec 29 2026; docs/anime/ADVANCED_MODE/PLAN.md).
// The owner: "read / go through it in detail (not leaving out any of their up to years of work)". So nothing is dropped
// quietly: every page is a row, a page that gives no text (a scan, a drawing) is named so it can be looked at, and
// what cannot be read at all is said. No model and no network here. Run off the server's main thread
// (show-doc-thread.ts): a 500-page PDF is seconds of work, and one held main thread is every customer waiting.
import { createHash } from "node:crypto";
import { deflateSync, inflateRawSync } from "node:zlib";

export type DocKind = "pdf" | "docx" | "text";
/** One page (or, in a file with no pages, one long stretch). `look`: it holds pictures or a scan, to be looked at too. */
export type DocPage = { page: number; text: string; look?: boolean };
export type DocPicture = { type: "image/jpeg" | "image/png"; data: Buffer; after: number };
export type DocRead = { kind: DocKind; pages: DocPage[]; /** false: the file has no pages of its own (a text file) */ paged: boolean; pictures?: DocPicture[]; /** what could not be read, said plainly */ missed?: Array<{ page: number; why: string }> };

export class DocError extends Error { constructor(public code: string, message: string) { super(message); } }
export const DOC_LIMITS = { bytes: 50 * 1024 * 1024, pages: 2000, chars: 6_000_000, unzipped: 200 * 1024 * 1024, passage: 1800, pictures: 120, picture_bytes: 4_500_000 };

const EXT: Record<string, DocKind> = { pdf: "pdf", docx: "docx", txt: "text", md: "text", markdown: "text", csv: "text", rtf: "text", fountain: "text", fdx: "text", srt: "text" };
/** What a file is by its name; null with words for the person when we cannot read that kind. */
export function docKind(name: string): { kind: DocKind; ext: string } | { why: string } {
  const ext = /\.([a-z0-9]{1,10})$/i.exec(name.trim())?.[1]?.toLowerCase() ?? "";
  if (EXT[ext]) return { kind: EXT[ext], ext };
  if (ext === "doc" || ext === "pages" || ext === "odt" || ext === "gdoc") return { why: "Save it as a PDF or a Word .docx first, then drop it here." };
  if (["zip", "rar", "7z"].includes(ext)) return { why: "Open the folder and drop the files themselves." };
  return { why: "Drop a PDF, a Word file, a text file, or a JPG or PNG picture." };
}

// ---------------------------------------------------------------------------------------------------
// Text files
// ---------------------------------------------------------------------------------------------------
// (Node's own windows-1252 reader answers Latin-1: curly quotes, dashes and the euro sign came out as invisible characters)
const CP1252 = "\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178";
const western = (b: Uint8Array): string => Buffer.from(b).toString("latin1").replace(/[\u0080-\u009f]/g, (c) => CP1252[c.charCodeAt(0) - 0x80]);
export function decodeText(b: Buffer): string {
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return new TextDecoder("utf-16le").decode(b.subarray(2));
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) return new TextDecoder("utf-16be").decode(b.subarray(2));
  try { return new TextDecoder("utf-8", { fatal: true }).decode(b); } catch { /* not UTF-8 */ }
  // an old Japanese or Western text file: whichever leaves fewer broken characters, Japanese only when it gives kana
  const sj = new TextDecoder("shift_jis").decode(b), bad = (t: string) => (t.match(/\uFFFD/g) ?? []).length;
  if (bad(sj) <= b.length / 500 && (sj.match(/[\u3040-\u30ff]/g) ?? []).length > sj.length / 50) return sj;
  return western(b);
}
/** The words of an RTF file: groups that hold no text (fonts, colours, pictures) left out. Its letters are in the code
 *  page it names (a Japanese one takes two bytes a letter, and the second may be written as a plain character). */
export function rtfText(src: string): string {
  const cpg = Number(/\\ansicpg(\d+)/.exec(src.slice(0, 2000))?.[1] ?? 1252), wide = ({ 932: "shift_jis", 936: "gbk", 949: "euc-kr", 950: "big5" } as Record<number, string>)[cpg];
  const lead = (n: number) => !!wide && n > 0x80 && n < 0xff && !(cpg === 932 && n > 0x9f && n < 0xe0);
  const letters = (b: number[]) => { const u = Uint8Array.from(b); if (cpg !== 1252) try { return new TextDecoder(wide ?? (cpg === 10000 ? "macintosh" : `windows-${cpg}`)).decode(u); } catch { /* a page we do not know */ } return western(u); };
  let out = "", i = 0, skip = 0, uc = 1; const stack: Array<{ skip: number; uc: number }> = [];
  const HIDDEN = /^(fonttbl|colortbl|stylesheet|info|pict|object|header|footer|themedata|colorschememapping|latentstyles|datastore|generator|listtable|listoverridetable|rsidtbl|xmlnstbl)$/;
  while (i < src.length) {
    const c = src[i];
    if (c === "{") { stack.push({ skip, uc }); i++; if (src.startsWith("\\*", i)) { skip = 1; i += 2; } continue; }
    if (c === "}") { const s = stack.pop(); if (s) ({ skip, uc } = s); i++; continue; }
    if (c === "\\") {
      if (src[i + 1] === "'") { const b: number[] = []; let half = false;
        for (;;) { const hex = /^\\'([0-9a-f]{2})/i.exec(src.slice(i, i + 4));
          if (hex) { const n = parseInt(hex[1], 16); b.push(n); half = !half && lead(n); i += 4; }
          else if (half && /[@-~]/.test(src[i] ?? "") && !/[\\{}]/.test(src[i])) { b.push(src.charCodeAt(i++)); half = false; }
          else break; }
        if (!b.length) { i += 2; continue; }
        if (!skip) out += letters(b); continue; }
      const w = /^\\([a-z]+)(-?\d+)? ?/i.exec(src.slice(i, i + 48));
      if (w) { i += w[0].length; const n = Number(w[2]);
        if (HIDDEN.test(w[1])) skip = 1;
        else if (w[1] === "uc") uc = Number.isFinite(n) ? n : 1;
        else if (skip) continue;
        else if (w[1] === "par" || w[1] === "line" || w[1] === "sect") out += "\n";
        else if (w[1] === "page") out += "\f";
        else if (w[1] === "tab" || w[1] === "cell") out += "\t";
        else if (w[1] === "row") out += "\n";
        else if (w[1] === "u" && Number.isFinite(n)) { out += String.fromCharCode(n < 0 ? n + 65536 : n); for (let k = 0; k < uc; k++) { if (src.startsWith("\\'", i)) i += 4; else if (!/[\\{}]/.test(src[i] ?? "\\")) i++; } }
        else if (w[1] === "emdash") out += "\u2014"; else if (w[1] === "endash") out += "\u2013"; else if (w[1] === "lquote" || w[1] === "rquote") out += "'"; else if (w[1] === "ldblquote" || w[1] === "rdblquote") out += "\"";
        continue; }
      if (!skip && /[\r\n]/.test(src[i + 1] ?? "")) out += "\n"; // (a backslash before a line break is a new paragraph)
      else if (!skip && /[\\{}]/.test(src[i + 1] ?? "")) out += src[i + 1];
      else if (!skip && src[i + 1] === "~") out += " ";
      i += 2; continue;
    }
    if (!skip && c !== "\r" && c !== "\n") out += c;
    i++;
  }
  return out;
}
/** Final Draft (.fdx): its paragraphs, a scene heading on its own line. */
const fdxText = (xml: string) => [...xml.matchAll(/<Paragraph\b([^>]*)>([\s\S]*?)<\/Paragraph>/g)].map((m) => { const t = [...m[2].matchAll(/<Text\b[^>]*>([\s\S]*?)<\/Text>/g)].map((x) => unxml(x[1])).join(""); return /Type="Scene Heading"/.test(m[1]) ? `\n${t.toUpperCase()}` : /Type="Character"/.test(m[1]) ? `\n${t}` : t; }).join("\n");

// ---------------------------------------------------------------------------------------------------
// Word (.docx): a zip of XML
// ---------------------------------------------------------------------------------------------------
const unxml = (t: string) => t.replace(/<[^>]+>/g, "").replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCodePoint(Math.min(0x10ffff, parseInt(h, 16)))).replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Math.min(0x10ffff, Number(n)))).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&apos;/g, "'").replace(/&amp;/g, "&");
/** The files in a zip, read from its directory. Sizes are held to a total, so a small file cannot unpack into gigabytes. */
export function unzip(b: Buffer, want: (name: string) => boolean): Map<string, Buffer> {
  let at = -1; for (let i = b.length - 22; i >= Math.max(0, b.length - 66_000); i--) if (b.readUInt32LE(i) === 0x06054b50) { at = i; break; }
  if (at < 0) throw new DocError("doc_broken", "This Word file is damaged and cannot be opened.");
  const count = b.readUInt16LE(at + 10); let p = b.readUInt32LE(at + 16), room = DOC_LIMITS.unzipped; const out = new Map<string, Buffer>();
  for (let n = 0; n < count && p + 46 <= b.length && b.readUInt32LE(p) === 0x02014b50; n++) {
    const how = b.readUInt16LE(p + 10), size = b.readUInt32LE(p + 20), full = b.readUInt32LE(p + 24), nl = b.readUInt16LE(p + 28), xl = b.readUInt16LE(p + 30), cl = b.readUInt16LE(p + 32), head = b.readUInt32LE(p + 42);
    const name = b.toString("utf8", p + 46, p + 46 + nl); p += 46 + nl + xl + cl;
    if (!want(name) || head + 30 > b.length) continue;
    const start = head + 30 + b.readUInt16LE(head + 26) + b.readUInt16LE(head + 28), raw = b.subarray(start, start + size);
    if (full > room) throw new DocError("doc_too_big", "This Word file is too big to open. Save it in smaller parts.");
    let data: Buffer; try { data = how === 0 ? Buffer.from(raw) : how === 8 ? inflateRawSync(raw, { maxOutputLength: room }) : Buffer.alloc(0); } catch { throw new DocError("doc_broken", "This Word file is damaged and cannot be opened."); }
    room -= data.length; out.set(name, data);
  }
  return out;
}
export function docxRead(b: Buffer): DocRead {
  if (b.length > 8 && b.readUInt32BE(0) === 0xd0cf11e0) throw new DocError("doc_locked", "This Word file has a password, or is an old .doc. Save a copy as .docx without a password.");
  const z = unzip(b, (n) => /^word\/(document|footnotes|endnotes|comments)\.xml$|^word\/diagrams\/data\d*\.xml$|^word\/_rels\/document\.xml\.rels$|^word\/media\/[^/]+\.(png|jpe?g)$/i.test(n));
  // (a text box is written twice, for new and for old Word: once is enough; and it sits inside a paragraph, whose own
  //  words went missing after it: a box is taken out, and comes after the paragraph it hangs on)
  const boxes: string[] = [], doc = z.get("word/document.xml")?.toString("utf8").replace(/<mc:Fallback\b[^>]*>[\s\S]*?<\/mc:Fallback>/g, "").replace(/<w:txbxContent\b[^>]*>([\s\S]*?)<\/w:txbxContent>/g, (_m, t) => `<box n="${boxes.push(t) - 1}"/>`);
  if (!doc) throw new DocError("doc_broken", "This Word file has no text we can open.");
  const rels = new Map([...(z.get("word/_rels/document.xml.rels")?.toString("utf8") ?? "").matchAll(/<Relationship\b[^>]*>/g)].map((m) => [/\bId="([^"]+)"/.exec(m[0])?.[1] ?? "", `word/${/\bTarget="([^"]+)"/.exec(m[0])?.[1] ?? ""}`]));
  const pages: DocPage[] = [{ page: 1, text: "" }], pictures: DocPicture[] = [], missed: Array<{ page: number; why: string }> = []; let broke = false;
  const turn = () => { pages.push({ page: pages.length + 1, text: "" }); broke = true; };
  // paragraphs in order; a table row's cells stay on one line
  const write = (xml: string) => { for (const m of xml.matchAll(/<w:p\b[^>]*?(?:\/>|>([\s\S]*?)<\/w:p>)|<\/w:tc>|<\/w:tr>/g)) {
    const cur = () => pages[pages.length - 1];
    if (m[0] === "</w:tc>") { cur().text = `${cur().text.replace(/\n$/, "")} | `; continue; }
    if (m[0] === "</w:tr>") { cur().text = `${cur().text.replace(/ \| $/, "")}\n`; continue; }
    const body = m[1] ?? "", level = /<w:pStyle w:val="(?:Heading|heading|Titre|berschrift)?\s?(\d)"/.exec(body)?.[1] ?? (/<w:pStyle w:val="Title"/.test(body) ? "1" : "");
    let line = ""; const hung: string[] = [];
    for (const t of body.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<box n="(\d+)"\/>|<w:noBreakHyphen\/>|<w:tab\/>|<w:br\b([^>]*)\/>|<w:lastRenderedPageBreak\/>|<w:cr\/>|<a:blip\b[^>]*r:embed="([^"]+)"/g)) {
      if (t[1] !== undefined) line += unxml(t[1]);
      else if (t[2] !== undefined) hung.push(boxes[Number(t[2])]);
      else if (t[0] === "<w:tab/>") line += "\t"; else if (t[0] === "<w:noBreakHyphen/>") line += "-";
      else if (t[4]) { const file = rels.get(t[4]), data = file ? z.get(file) : undefined, type = /\.png$/i.test(file ?? "") ? "image/png" as const : "image/jpeg" as const;
        if (data && data.length > 6000 && data.length <= DOC_LIMITS.picture_bytes && pictures.length < DOC_LIMITS.pictures) pictures.push({ type, data, after: cur().page });
        else if (!data || data.length > DOC_LIMITS.picture_bytes || pictures.length >= DOC_LIMITS.pictures) missed.push({ page: cur().page, why: "a picture in it could not be opened" }); }
      else if (/lastRenderedPageBreak/.test(t[0]) || /w:type="page"/.test(t[3] ?? "")) { if (line.trim()) cur().text += `${line}\n`; line = ""; if (cur().text.trim() || pages.length > 1) turn(); }
      else line += "\n";
    }
    cur().text += line.trim() && level ? `\n${"#".repeat(Math.min(6, Number(level)))} ${line.trim()}\n` : `${line}\n`;
    for (const x of hung) write(x);
  } };
  write(doc);
  // the words in its diagrams (a family tree, who fights whom), which are kept in files of their own
  const drawn = [...z].filter(([n]) => /diagrams\//.test(n)).map(([, x]) => [...x.toString("utf8").matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)].map((q) => [...q[1].matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)].map((y) => unxml(y[1])).join("")).filter((q) => q.trim()).join("\n")).filter(Boolean);
  if (drawn.length) pages[pages.length - 1].text += `\n## Diagrams\n${drawn.join("\n\n")}\n`;
  for (const [f, what] of [["word/footnotes.xml", "Footnotes"], ["word/endnotes.xml", "Endnotes"], ["word/comments.xml", "Comments"]] as const) {
    const t = [...(z.get(f)?.toString("utf8") ?? "").matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)].map((x) => [...x[1].matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)].map((y) => unxml(y[1])).join("")).filter((x) => x.trim()).join("\n");
    if (t) pages[pages.length - 1].text += `\n## ${what}\n${t}\n`;
  }
  return { kind: "docx", pages, paged: broke, ...(pictures.length ? { pictures } : {}), ...(missed.length ? { missed } : {}) };
}

// ---------------------------------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------------------------------
/** A page's text from the reader's pieces: a new line where the piece ends one, a blank line where the gap is wide. */
export function pageLines(items: Array<{ str?: string; hasEOL?: boolean; transform?: number[]; height?: number }>): string {
  let out = "", y: number | null = null, h = 0;
  for (const it of items) { if (typeof it.str !== "string") continue;
    const at = it.transform?.[5] ?? null;
    if (y !== null && at !== null && Math.abs(at - y) > Math.max(h, 6) * 1.9 && out && !out.endsWith("\n\n")) out += out.endsWith("\n") ? "\n" : "\n\n";
    out += it.str; if (it.hasEOL) out += "\n";
    if (at !== null && it.str.trim()) { y = at; h = it.height || Math.abs(it.transform?.[3] ?? 0) || h; } }
  return out;
}
/** Text that came out as rubbish (a font with no letters behind it) counts as none: the page is looked at instead. */
export const garbled = (t: string) => { const s = t.replace(/\s/g, ""); if (s.length < 20) return false; const odd = (s.match(/[\uFFFD\uE000-\uF8FF\u0000-\u0008\u000e-\u001f]/g) ?? []).length; return odd / s.length > 0.12 || /^(?:\(cid:\d+\)){5}/.test(s); };
export async function pdfRead(b: Buffer): Promise<DocRead> {
  const { getDocumentProxy, getResolvedPDFJS } = await import("unpdf");
  let pdf: any;
  try { pdf = await getDocumentProxy(new Uint8Array(b), { verbosity: 0 } as any); }
  catch (e: any) { if (/password/i.test(`${e?.name} ${e?.message}`)) throw new DocError("doc_locked", "This PDF has a password. Save a copy without it and drop that one."); throw new DocError("doc_broken", "This PDF is damaged and cannot be opened."); }
  try {
    if (pdf.numPages > DOC_LIMITS.pages) throw new DocError("doc_long", `This PDF has ${pdf.numPages.toLocaleString("en-US")} pages. Split it into files of up to ${DOC_LIMITS.pages.toLocaleString("en-US")} pages.`);
    const { OPS } = await getResolvedPDFJS() as any, pages: DocPage[] = [], missed: Array<{ page: number; why: string }> = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      try {
        const page = await pdf.getPage(n), text = pageLines((await page.getTextContent()).items as any[]);
        let look = false;
        try { const ops = await page.getOperatorList(); look = ops.fnArray.some((f: number, i: number) => (f === OPS.paintImageXObject || f === OPS.paintInlineImageXObject || f === OPS.paintJpegXObject) && Number(ops.argsArray[i]?.[1] ?? ops.argsArray[i]?.[0]?.width) * Number(ops.argsArray[i]?.[2] ?? ops.argsArray[i]?.[0]?.height) > 40_000); } catch { look = text.trim().length < 200; }
        const bad = garbled(text);
        // (a page of words with no picture is not looked at; an empty page that draws nothing is only empty)
        pages.push({ page: n, text: bad ? "" : text, ...(look || bad ? { look: true } : {}) });
        page.cleanup();
      } catch { pages.push({ page: n, text: "", look: true }); }
    }
    // (closed against copying: its words can be read, its pages cannot be taken out to be looked at. They came out blank, and nobody was told)
    if (pages.some((p) => p.look) && (await pdf.getMetadata().catch(() => null))?.info?.EncryptFilterName) for (const p of pages) if (p.look) { delete p.look; if (p.text.trim().length < 40) missed.push({ page: p.page, why: "it is a picture in a protected PDF. Save a copy without protection and drop that one" }); }
    return { kind: "pdf", pages, paged: true, ...(missed.length ? { missed } : {}) };
  } finally { await pdf.destroy?.().catch?.(() => undefined); }
}
/** Some pages of a PDF as small PDFs of their own (one per group), to be looked at. A group that cannot be cut is null. */
export async function pdfCut(b: Buffer, groups: number[][]): Promise<Array<Buffer | null>> {
  const { PDFDocument } = await import("pdf-lib"), src = await PDFDocument.load(b, { ignoreEncryption: true, updateMetadata: false }), res: Array<Buffer | null> = [];
  if (src.isEncrypted) return groups.map(() => null);
  for (const g of groups) try {
    const out = await PDFDocument.create(), want = g.map((n) => n - 1).filter((n) => n >= 0 && n < src.getPageCount());
    for (const p of await out.copyPages(src, want)) out.addPage(p);
    res.push(want.length ? Buffer.from(await out.save({ useObjectStreams: false })) : null);
  } catch { res.push(null); }
  return res;
}

/** A picture taken out of a PDF, as a PNG: at most `side` pixels on its long side. */
export type PagePicture = { page: number; w: number; h: number; data: Buffer };
export const PICTURE = { side: 2048, short: 200, area: 90_000, ratio: 4.2, most: 80, a_page: 6 };
const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const chunk = (type: string, data: Buffer): Buffer => { const b = Buffer.concat([Buffer.from(type, "latin1"), data]); let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); const len = Buffer.alloc(4), crc = Buffer.alloc(4); len.writeUInt32BE(data.length); crc.writeUInt32BE((c ^ 0xffffffff) >>> 0); return Buffer.concat([len, b, crc]); };
/** Pixels to a PNG, made smaller by whole steps when they are more than we keep; what is see-through is on white. */
export function pngOf(px: Uint8Array | Uint8ClampedArray, w: number, h: number, ch: number, side = PICTURE.side): { data: Buffer; w: number; h: number } {
  const k = Math.max(1, Math.ceil(Math.max(w, h) / side)), W = Math.floor(w / k), H = Math.floor(h / k), out = Buffer.alloc((W * 3 + 1) * H);
  for (let y = 0; y < H; y++) for (let x = 0, o = y * (W * 3 + 1) + 1; x < W; x++) {
    let r = 0, g = 0, b = 0;
    for (let dy = 0; dy < k; dy++) for (let dx = 0; dx < k; dx++) { const i = ((y * k + dy) * w + x * k + dx) * ch, a = ch === 4 ? px[i + 3] / 255 : ch === 2 ? px[i + 1] / 255 : 1, on = (v: number) => v * a + 255 * (1 - a); r += on(px[i]); g += on(ch >= 3 ? px[i + 1] : px[i]); b += on(ch >= 3 ? px[i + 2] : px[i]); }
    out[o++] = Math.round(r / (k * k)); out[o++] = Math.round(g / (k * k)); out[o++] = Math.round(b / (k * k));
  }
  const head = Buffer.alloc(13); head.writeUInt32BE(W, 0); head.writeUInt32BE(H, 4); head[8] = 8; head[9] = 2;
  return { data: Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(out, { level: 1 })), chunk("IEND", Buffer.alloc(0))]), w: W, h: H };
}
/** The pictures on some pages of a PDF (owner, Dec 30 2026: a show's own character sheets and places were in the PDF, and only
 *  words about them were kept). Icons, rules and strips are left out, and so is what stands on many pages (a logo, a page
 *  background). A page whose pictures cannot be taken out gives none; nothing here ever fails the reading. */
export async function pdfPictures(b: Buffer, pages: number[]): Promise<PagePicture[]> {
  const { extractImages, getDocumentProxy } = await import("unpdf"); let pdf: any; try { pdf = await getDocumentProxy(new Uint8Array(b), { verbosity: 0 } as any); } catch { return []; }
  const got: Array<PagePicture & { mark: string }> = [], on = new Map<string, Set<number>>();
  try {
    for (const n of pages) {
      if (got.length >= PICTURE.most * 2) break;
      let list: any[] = []; try { list = await extractImages(pdf, n) as any[]; } catch { continue; }
      const big = list.filter((x) => x?.data?.length && Math.min(x.width, x.height) >= PICTURE.short && x.width * x.height >= PICTURE.area && Math.max(x.width / x.height, x.height / x.width) <= PICTURE.ratio).sort((a, c) => c.width * c.height - a.width * a.height).slice(0, PICTURE.a_page);
      for (const x of big) {
        const ch = Math.round(x.data.length / (x.width * x.height)); if (![1, 2, 3, 4].includes(ch)) continue; // (the reader gives four values a pixel and does not always say so)
        const mark = createHash("sha1").update(x.data).digest("hex"), at = on.get(mark); if (at) { at.add(n); continue; } on.set(mark, new Set([n]));
        try { got.push({ page: n, ...pngOf(x.data, x.width, x.height, ch), mark }); } catch { /* one picture less */ }
      }
    }
  } finally { await pdf.destroy?.().catch?.(() => undefined); }
  return got.filter((x) => on.get(x.mark)!.size < 3).slice(0, PICTURE.most).map(({ mark: _m, ...x }) => x);
}

/** A document of any kind we take, read. Throws DocError with words for the person. */
export async function readDoc(b: Buffer, name: string): Promise<DocRead> {
  const k = docKind(name); if ("why" in k) throw new DocError("doc_kind", k.why);
  if (b.length > DOC_LIMITS.bytes) throw new DocError("doc_too_big", "A file is up to 50 MB. Split it into smaller ones.");
  if (!b.length) throw new DocError("doc_empty", "This file is empty.");
  // (what it is, not what it is called: a PDF saved as .txt, a zip renamed)
  const pdf = b.subarray(0, 1024).includes("%PDF-"), zip = b.length > 4 && b.readUInt32LE(0) === 0x04034b50;
  if (pdf) return pdfRead(b);
  if (k.kind === "pdf") throw new DocError("doc_broken", "This is not a real PDF. Export it again and drop the new one.");
  if (k.kind === "docx" || zip) return docxRead(b);
  let t = decodeText(b); if (k.ext === "rtf" || /^\{\\rtf/.test(t)) t = rtfText(t); else if (k.ext === "fdx") t = fdxText(t);
  if ((t.match(/\u0000/g) ?? []).length > t.length / 100) throw new DocError("doc_kind", "This file is not text we can read. Save it as a PDF or a Word .docx.");
  const parts = t.split("\f");
  return { kind: "text", pages: parts.map((x, i) => ({ page: i + 1, text: x })), paged: parts.length > 1 };
}

// ---------------------------------------------------------------------------------------------------
// The whole text in pieces, and a script's scenes
// ---------------------------------------------------------------------------------------------------
export type Passage = { page: number | null; heading: string; body: string };
export type DocScene = { n: number; title: string; page: number | null; chars: number; from: number; to: number };
const SLUG = /^\s*(?:\d+[A-Z]?[.)]?\s+)?(?:INT|EXT|INT\.?\s*\/\s*EXT|EXT\.?\s*\/\s*INT|I\/E)\b[.\s-]+\S/, NAMED = /^\s*(?:#{1,6}\s*)?(?:(?:episode|chapter|scene|act|part|ep|prologue|epilogue)\b[\s.:#-]*[\w'"“].{0,90}|(?:prologue|epilogue)|第[0-9０-９一二三四五六七八九十百]+[話章幕回場][^。]{0,60}|シーン\s*[0-9０-９]+[^。]{0,60})\s*$/i, HASH = /^\s*#{1,6}\s+\S/;
const isHeading = (l: string) => l.trim().length <= 120 && (SLUG.test(l) || HASH.test(l) || (NAMED.test(l) && !/[.!?,;]\s*$/.test(l.trim())));
const clean = (l: string) => l.replace(/^\s*#+\s*/, "").replace(/\s+/g, " ").trim().slice(0, 200);
/** The document cut at its headings and paragraphs into pieces a reader can hold, nothing left out. */
export function passagesOf(d: Pick<DocRead, "pages" | "paged">, max = DOC_LIMITS.passage): Passage[] {
  const out: Passage[] = []; let heading = "", body = "", page: number | null = null;
  const flush = () => { const t = body.replace(/\n{3,}/g, "\n\n").trim(); if (t) out.push({ page, heading, body: t }); body = ""; };
  for (const p of d.pages) {
    const no = d.paged ? p.page : null;
    if (body && page !== no) flush(); // (a piece is on one page, so the receipt can say which pages were read)
    for (const raw of p.text.replace(/\r\n?/g, "\n").replace(/[\u00a0\t]+/g, " ").replace(/\u0000/g, "").split("\n")) {
      // (what a picture shows is a piece of its own, so it is never taken for a decision of theirs)
      if (/^\[Picture/.test(raw) && raw.length < max) { flush(); page = no; body = raw.trim(); flush(); continue; }
      if (isHeading(raw)) { flush(); heading = clean(raw); page = no; body = `${raw.trim()}\n`; continue; }
      // a line longer than a whole piece is cut at its sentences
      for (let line = raw.trimEnd(); ;) {
        if (body.length + line.length + 1 <= max) { if (!body) page = no; body += `${line}\n`; break; }
        if (body.trim() && body.length > max * 0.5) { flush(); page = no; continue; }
        const room = Math.max(200, max - body.length), cut = line.slice(0, room), end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("。"), cut.lastIndexOf("! "), cut.lastIndexOf("? "), cut.lastIndexOf(" ")), at = line.length <= room ? line.length : end > room * 0.4 ? end + 1 : room;
        if (!body) page = no; body += line.slice(0, at); line = line.slice(at); flush(); page = no; if (!line) break;
      }
    }
    body += body && !body.endsWith("\n\n") && /[.!?。」"”]\s*$/.test(body) ? "\n" : "";
  }
  flush();
  return out;
}
/** The scenes (or episodes, or chapters) of a script: where each starts and ends in its pieces. One scene is no list. */
export function scenesOf(ps: Passage[]): DocScene[] {
  const starts = ps.flatMap((p, i) => { const first = p.body.split("\n")[0]; return p.heading && isHeading(first) && clean(first) === p.heading ? [i] : []; });
  // sluglines when it has them (a script), else its numbered parts, else its headings
  const by = (f: (h: string) => boolean) => starts.filter((i) => f(ps[i].body.split("\n")[0]));
  const slugs = by((l) => SLUG.test(l)), named = by((l) => NAMED.test(l)), use = slugs.length >= 2 ? slugs : named.length >= 2 ? named : [];
  return use.map((i, k) => { const to = use[k + 1] ?? ps.length; return { n: k + 1, title: ps[i].heading.slice(0, 120), page: ps[i].page, chars: ps.slice(i, to).reduce((a, p) => a + p.body.length + 1, 0), from: i, to }; }).filter((s) => s.chars > ps[s.from].body.split("\n")[0].length + 8).map((s, i) => ({ ...s, n: i + 1 })); // (a line of a contents list is no scene; a scene of three words is)
}
