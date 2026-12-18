// One Take: a product's specifications (owner, Dec 17 2026: "an optional field when users are inputting their physical
// product that says product specifications, where they can add anything from 3D Blender renderings ... its dimensions,
// length / width, anything else ... as plain text or a file ... maybe even liquid colour if it's a drink in a can").
// A photo cannot say how big a thing is, what is inside it, how it opens or the exact words on it; those are what a
// film gets wrong. The specs are kept on the product itself (studio_assets.probe.specs, beside probe.product, which a
// new read of the photo replaces whole), so they follow it into every brand and film.
// Where they are used: the director's brief (every field, as plain facts it must keep), the 3D layout of a guided
// one-take (the product part takes its real size), and the worker's description of the product, which the video
// engine is given and every take is checked against.
import { askModel, ShortsError, type ShortsDeps } from "./studio-shorts.js";

export type SpecUnit = "cm" | "mm" | "in";
export type ProductSpecs = {
  /** height, width and depth as the product stands, in `unit` (any may be missing) */
  size?: { h?: number; w?: number; d?: number; unit: SpecUnit };
  weight?: string;
  /** what it is made of and how its surface looks (matte aluminium, frosted glass, soft-touch plastic) */
  material?: string;
  /** what is inside and how it looks when it comes out (a drink's colour and fizz, a cream's colour) */
  inside?: string;
  /** how it opens or is used (a ring-pull tab, a twist cap, a dropper), or that it does not open */
  opens?: string;
  /** the words printed on it, exactly */
  label?: string;
  /** its colours, as exact as the person likes (names or hex codes) */
  colours?: string;
  /** what a film must never show it doing */
  never?: string;
  /** anything else */
  notes?: string;
  at?: string;
};
export const SPEC_LIMITS = { field: 300, notes: 1500, size_max_cm: 400, sheet_bytes: 3_500_000, reads_per_hour: 20 } as const;
const CM: Record<SpecUnit, number> = { cm: 1, mm: 0.1, in: 2.54 };
const words = (v: unknown, n: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const dim = (v: unknown, unit: SpecUnit) => { const n = Number(v); return Number.isFinite(n) && n > 0 && n * CM[unit] <= SPEC_LIMITS.size_max_cm ? Math.round(n * 100) / 100 : undefined; };

/** The person's specs, cleaned: unknown fields dropped, every text trimmed, sizes kept only when they are real numbers. */
export function cleanSpecs(raw: any): ProductSpecs {
  const s: ProductSpecs = {};
  const unit: SpecUnit = raw?.size?.unit === "mm" || raw?.size?.unit === "in" ? raw.size.unit : "cm";
  const h = dim(raw?.size?.h, unit), w = dim(raw?.size?.w, unit), d = dim(raw?.size?.d, unit);
  if (h || w || d) s.size = { ...(h ? { h } : {}), ...(w ? { w } : {}), ...(d ? { d } : {}), unit };
  for (const k of ["weight", "material", "inside", "opens", "label", "colours", "never"] as const) { const v = words(raw?.[k], SPEC_LIMITS.field); if (v) s[k] = v; }
  const notes = String(raw?.notes ?? "").replace(/[ \t]+/g, " ").trim().slice(0, SPEC_LIMITS.notes); if (notes) s.notes = notes;
  return s;
}
export const hasSpecs = (s: ProductSpecs | null | undefined) => !!s && Object.keys(s).some((k) => k !== "at");

/** Height, width and depth in metres for the 3D layout (width and depth fall back on each other; null without a height). */
export function sizeMetres(s: ProductSpecs | null | undefined): [number, number, number] | null {
  const z = s?.size; if (!z?.h) return null;
  const m = (v: number) => Math.round(v * CM[z.unit] * 10) / 1000; // centimetres to metres, to the millimetre
  const w = z.w ?? z.d ?? z.h * 0.4, d = z.d ?? z.w ?? z.h * 0.4;
  return [m(w), m(z.h), m(d)];
}
const sizeWords = (s: ProductSpecs) => { const z = s.size!; const p = [z.h ? `${z.h} ${z.unit} tall` : "", z.w ? `${z.w} ${z.unit} wide` : "", z.d ? `${z.d} ${z.unit} deep` : ""].filter(Boolean); return p.join(", "); };

/** The specs as facts (for the director's brief and the worker's description of the product). */
export function specsWords(s: ProductSpecs | null | undefined): string {
  if (!s || !hasSpecs(s)) return "";
  return [s.size ? `real size: ${sizeWords(s)}` : "", s.weight ? `weight: ${s.weight}` : "", s.material ? `material and finish: ${s.material}` : "",
    s.colours ? `colours: ${s.colours}` : "", s.inside ? `inside, and how it looks when it comes out: ${s.inside}` : "", s.opens ? `how it opens or is used: ${s.opens}` : "",
    s.label ? `the words on it, exactly: "${s.label}"` : "", s.never ? `never show: ${s.never}` : "", s.notes ? `also: ${s.notes}` : ""].filter(Boolean).join("; ");
}
/** What the director is told about specs it must keep (added to its rules when any product has them). */
export const SPECS_RULE = "THE SPECIFICATIONS. A product's \"specs\" are the maker's own facts: keep every one exactly. Its real size sets how big it is against people and things (say it in `products[].look`, and the layout's product part takes that size). What is inside it is exactly that colour and look when it is poured, dropped or squeezed. It opens only the way the specs say (and not at all when they say it does not open). Never show anything the specs say never to show.";

const S = { type: "string" } as const, N = { type: ["number", "null"] } as const;
export const SHEET_SCHEMA = { type: "object", additionalProperties: false, required: ["size", "weight", "material", "inside", "opens", "label", "colours", "never", "notes"],
  properties: { size: { type: "object", additionalProperties: false, required: ["h", "w", "d", "unit"], properties: { h: N, w: N, d: N, unit: { type: "string", enum: ["cm", "mm", "in"] } } },
    weight: S, material: S, inside: S, opens: S, label: S, colours: S, never: S, notes: S } } as const;
export const SHEET_READER = [
  "You read a product's spec sheet, packaging, label or product page (a document or a picture) and fill in the facts a film crew needs to show the real product exactly.",
  "Copy facts only from what you are given; leave a field as an empty string (or a size as null) when it is not there. Never guess.",
  "- size: the product's own height, width and depth as it stands (not the shipping box), in the unit the sheet uses (cm, mm or in).",
  "- weight: as written (for example \"355 ml\" or \"420 g\").",
  "- material: what it is made of and its finish (matte aluminium can, frosted glass bottle, soft-touch plastic).",
  "- inside: what is inside and how it looks (the drink's colour, clear or cloudy, fizzy or still; a cream's colour and thickness).",
  "- opens: how it opens or is used (ring-pull tab, twist cap, pump, dropper, flip lid).",
  "- label: the main words printed on the product, exactly as printed (brand, product name, flavour), at most 30 words.",
  "- colours: the product's colours (names, or the hex codes if given).",
  "- never: anything the sheet says must not be shown or claimed.",
  "- notes: any other fact that changes how the product looks or is used, in one or two sentences.",
].join("\n");

const reads = new Map<string, number[]>();
export function forgetSheetReads() { reads.clear(); }
/** A spec sheet (a PDF or a picture), read into specs for the person to check and save. Our cost: one model call. */
export async function readSpecSheet(d: ShortsDeps, u: string, file: { type: string; data: string }, now = Date.now()): Promise<ProductSpecs> {
  const type = String(file?.type ?? ""), data = String(file?.data ?? "");
  const pdf = type === "application/pdf", image = /^image\/(png|jpeg|webp|gif)$/.test(type);
  if (!pdf && !image) throw new ShortsError("specs_file", "Use a PDF or a picture of the spec sheet or label. For text, paste it into the box.", 400);
  if (!data || data.length * 0.75 > SPEC_LIMITS.sheet_bytes) throw new ShortsError("specs_file", "That file is too big. Use one under 3.5 MB, or paste the specs as text.", 400);
  const recent = (reads.get(u) ?? []).filter((t) => now - t < 3600_000);
  if (recent.length >= SPEC_LIMITS.reads_per_hour) throw new ShortsError("specs_many", "That is a lot of spec sheets for one hour. Try again a little later.", 429);
  reads.set(u, [...recent, now]);
  const env = d.env ?? process.env;
  const block = pdf ? { type: "document", source: { type: "base64", media_type: "application/pdf", data } } : { type: "image", source: { type: "base64", media_type: type, data } };
  const out = await askModel(d, { model: env.STUDIO_ADSTUDIO_READER_MODEL || "claude-sonnet-5-5", max_tokens: 1200, system: SHEET_READER, output_config: { format: { type: "json_schema", schema: SHEET_SCHEMA } },
    messages: [{ role: "user", content: [block, { type: "text", text: "Fill in the product's facts from this." }] }] }, "adstudio_spec_sheet", u, { attempt_ms: 90_000 });
  const specs = cleanSpecs(out);
  if (!hasSpecs(specs)) throw new ShortsError("specs_empty", "No product facts could be read from that file. Type them in instead.", 422);
  return specs;
}
