// The files people bring: every kind we say we read is read whole, and what cannot be read says so (Dec 29 2026).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { crc32, deflateRawSync } from "node:zlib";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { passagesOf, pdfCut, readDoc, scenesOf } from "../src/show-docs.js";

const zip = (files: Record<string, string | Buffer>): Buffer => { const parts: Buffer[] = [], dir: Buffer[] = []; let at = 0;
  for (const [n, v] of Object.entries(files)) { const raw = Buffer.from(v as any), data = deflateRawSync(raw), name = Buffer.from(n), h = Buffer.alloc(30), c = Buffer.alloc(46);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(8, 8); h.writeUInt32LE(crc32(raw), 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(name.length, 26);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(crc32(raw), 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(at, 42);
    parts.push(h, name, data); dir.push(c, name); at += 30 + name.length + data.length; }
  const d = Buffer.concat(dir), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(Object.keys(files).length, 10); e.writeUInt32LE(d.length, 12); e.writeUInt32LE(at, 16); return Buffer.concat([...parts, d, e]); };
const P = (t: string, pr = "") => `<w:p>${pr}<w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`, word = (body: string, more: Record<string, string> = {}) => zip({ "word/document.xml": `<w:document><w:body>${body}</w:body></w:document>`, ...more });
const lines = async (b: Buffer, name: string) => (await readDoc(b, name)).pages.map((p) => p.text).join("\n").split("\n").map((l) => l.trim()).filter(Boolean);
const refused = async (b: Buffer, name: string) => { try { await readDoc(b, name); return "read"; } catch (e: any) { assert.ok(e.message.length > 15, "in words for the person"); return e.code; } };
const fix = (n: string) => readFileSync(`tests/fixtures/${n}`);

test("a Word file is read whole: tables by row, a text box once and nothing lost after it, the newest of tracked changes, a diagram's words", async () => {
  const box = P("The mask never comes off.") + P("Not even asleep.");
  assert.deepEqual(await lines(word(`<w:p><w:r><w:t>Before, </w:t></w:r><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><w:txbxContent>${box}</w:txbxContent></w:drawing></mc:Choice><mc:Fallback><w:pict><w:txbxContent>${box}</w:txbxContent></w:pict></mc:Fallback></mc:AlternateContent></w:r><w:r><w:t>and after the box.</w:t></w:r></w:p>${P("Next.")}`), "a.docx"), ["Before, and after the box.", "The mask never comes off.", "Not even asleep.", "Next."]);
  assert.deepEqual(await lines(word(`${P("Cast", `<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>`)}<w:tbl><w:tr><w:tc>${P("Riku")}</w:tc><w:tc>${P("16")}</w:tc></w:tr><w:tr><w:tc>${P("Mei")}</w:tc><w:tc>${P("40")}</w:tc></w:tr></w:tbl>`), "a.docx"), ["# Cast", "Riku | 16", "Mei | 40"]);
  assert.deepEqual(await lines(word(`<w:p><w:r><w:t>Riku is </w:t></w:r><w:del><w:r><w:delText>fifteen</w:delText></w:r></w:del><w:ins><w:r><w:t>sixteen</w:t></w:r></w:ins><w:r><w:t>, well</w:t><w:noBreakHyphen/><w:t>known.</w:t></w:r></w:p>`), "a.docx"), ["Riku is sixteen, well-known."]);
  assert.deepEqual(await lines(word(P("Family"), { "word/diagrams/data1.xml": `<dgm><a:p><a:r><a:t>Mei, mother</a:t></a:r></a:p><a:p/><a:p><a:r><a:t>Riku</a:t></a:r></a:p></dgm>`, "word/footnotes.xml": `<w:footnotes>${P("She is lying here.")}</w:footnotes>` }), "a.docx"), ["Family", "## Diagrams", "Mei, mother", "Riku", "## Footnotes", "She is lying here."]);
});
test("text files in the letters they were written in: Windows, Unicode, old Japanese, RTF of any country, a script program's own", async () => {
  assert.deepEqual(await lines(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("Riku’s glove 陸", "utf16le")]), "a.txt"), ["Riku’s glove 陸"]);
  assert.deepEqual(await lines(Buffer.from([0x52, 0x69, 0x6b, 0x75, 0x92, 0x73, 0x20, 0x63, 0x61, 0x66, 0xe9]), "a.txt"), ["Riku’s café"]);
  assert.deepEqual(await lines(Buffer.from([0x83, 0x8a, 0x83, 0x4e, 0x82, 0xcd, 0x97, 0xa4]), "a.txt"), ["リクは陸"]);
  assert.deepEqual(await lines(Buffer.from("{\\rtf1\\ansi\\ansicpg1252{\\fonttbl{\\f0 Arial;}}{\\*\\generator X;}\\f0 Riku\\'92s glove\\par Is \\u12354? left.\\par{\\field{\\*\\fldinst HYPERLINK \"http://x\"}{\\fldrslt the link}}}"), "a.rtf"), ["Riku’s glove", "Is あ left.", "the link"]);
  assert.deepEqual(await lines(Buffer.from("{\\rtf1\\ansi\\ansicpg932 \\'83\\'8a\\'83N\\'82\\'cd\\'97\\'a4 Riku\\par}"), "a.rtf"), ["リクは陸 Riku"], "the second half of a letter written as a plain N");
  assert.deepEqual(await lines(Buffer.from("{\\rtf1\\ansi\\ansicpg1251 \\'d0\\'e8\\'ea\\'f3\\par}"), "a.rtf"), ["Рику"]);
  assert.deepEqual(await lines(Buffer.from(`<FinalDraft><Content><Paragraph Type="Scene Heading"><Text>Int. Yard - Day</Text></Paragraph><Paragraph Type="Action"><Text>Riku </Text><Text Style="Bold">runs &amp; falls.</Text></Paragraph><Paragraph Type="Character"><Text>RIKU</Text></Paragraph><Paragraph Type="Dialogue"><Text>No.</Text></Paragraph></Content></FinalDraft>`), "a.fdx"), ["INT. YARD - DAY", "Riku runs & falls.", "RIKU", "No."]);
  const old = await readDoc(Buffer.from("INT. YARD - DAY\rRiku runs.\rINT. ROOF - NIGHT\rRiku sits."), "a.txt"); assert.deepEqual(scenesOf(passagesOf(old)).map((s) => s.title), ["INT. YARD - DAY", "INT. ROOF - NIGHT"], "an old Mac's line ends");
});
test("a file is what it is, not what it is called; what cannot be opened says why", async () => {
  const d = await PDFDocument.create(), f = await d.embedFont(StandardFonts.Helvetica); d.addPage().drawText("Riku is sixteen.", { x: 40, y: 700, size: 12, font: f }); const pdf = Buffer.from(await d.save());
  assert.deepEqual(await lines(pdf, "a.txt"), ["Riku is sixteen."]);
  assert.deepEqual([await refused(Buffer.from("just words"), "a.pdf"), await refused(pdf.subarray(0, 300), "a.pdf"), await refused(fix("show-password.pdf"), "a.pdf")], ["doc_broken", "doc_broken", "doc_locked"]);
  assert.deepEqual([await refused(Buffer.concat([Buffer.from("d0cf11e0a1b11ae1", "hex"), Buffer.alloc(600)]), "a.docx"), await refused(word(P("x")).subarray(0, 90), "a.docx"), await refused(zip({ "hello.txt": "hi" }), "a.docx")], ["doc_locked", "doc_broken", "doc_broken"]);
  assert.deepEqual([await refused(Buffer.alloc(0), "a.txt"), await refused(Buffer.alloc(900), "a.txt"), await refused(Buffer.from("x"), "a.odt")], ["doc_empty", "doc_kind", "doc_kind"]);
  assert.equal(await refused(zip({ "word/document.xml": Buffer.alloc(201 * 1024 * 1024, 32) }), "a.docx"), "doc_too_big", "a small file that unpacks into gigabytes");
});
test("a scan in a PDF closed against copying is named, never handed on as a blank page", async () => {
  const b = fix("show-protected-scan.pdf"), r = await readDoc(b, "a.pdf");
  assert.equal(r.pages[0].look, undefined); assert.match(r.missed![0].why, /protected PDF. Save a copy without protection/);
  assert.deepEqual(await pdfCut(b, [[1]]), [null]);
});
