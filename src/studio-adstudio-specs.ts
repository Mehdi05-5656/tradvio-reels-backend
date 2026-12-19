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
  /** what the check against the product's photo found when they were saved (null: nothing to check, or it could not run) */
  check?: SpecCheck | null;
};
export type SpecField = "size" | "label" | "inside" | "colours" | "material" | "opens" | "weight";
export type SpecIssue = { field: SpecField; problem: string; /** a corrected value the person can take with one tap */ fix?: string | null; fix_size?: { h?: number; w?: number; d?: number; unit: SpecUnit } | null };
/** `kept`: the person said their values are right ("it really is 1 cm"), so they are used as written */
export type SpecCheck = { at: string; issues: SpecIssue[]; kept?: boolean; failed?: boolean };
export const SPEC_LIMITS = { field: 300, notes: 1500, size_max_cm: 400, sheet_bytes: 3_500_000, reads_per_hour: 20, checks_per_hour: 40, /** the worker keeps a product's description to 1,200 characters (film.ts) */ worker_describe: 1200 } as const;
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
export const hasSpecs = (s: ProductSpecs | null | undefined) => !!s && Object.keys(s).some((k) => k !== "at" && k !== "check");
/** A size the check doubted and the person has not confirmed: not used (the director's own estimate is), until it is. */
export const sizeDoubted = (s: ProductSpecs | null | undefined) => !!s?.check && !s.check.kept && (s.check.issues ?? []).some((i) => i.field === "size");

/** Height, width and depth in metres for the 3D layout (width and depth fall back on each other; null without a height). */
export function sizeMetres(s: ProductSpecs | null | undefined): [number, number, number] | null {
  const z = s?.size; if (!z?.h || sizeDoubted(s)) return null;
  const m = (v: number) => Math.round(v * CM[z.unit] * 10) / 1000; // centimetres to metres, to the millimetre
  const w = z.w ?? z.d ?? z.h * 0.4, d = z.d ?? z.w ?? z.h * 0.4;
  return [m(w), m(z.h), m(d)];
}
const sizeWords = (s: ProductSpecs) => { const z = s.size!; const p = [z.h ? `${z.h} ${z.unit} tall` : "", z.w ? `${z.w} ${z.unit} wide` : "", z.d ? `${z.d} ${z.unit} deep` : ""].filter(Boolean); const scale = scaleWords(s); return `${p.join(", ")}${scale ? ` (${scale})` : ""}`; };
/** An adult's hand, for scale: what a camera can see (Bloom test, Dec 18 2026: given "15.7 cm tall, 5.8 cm wide", the
 *  engine filmed a slim 12 oz can as a full-size one; the owner: "the can size looks bigger than it should ... they are
 *  like skinny cans"). Numbers alone do not reach a picture; a shape and a hand do. */
export const HAND_CM = { length: 18.5, palm: 8.5 };
export function scaleWords(s: ProductSpecs | null | undefined): string {
  const z = s?.size; if (!z?.h) return "";
  const h = z.h * CM[z.unit], w = (z.w ?? z.d ?? 0) * CM[z.unit], out: string[] = [];
  const r = Math.round((h / (w || h)) * 10) / 10;
  if (w && r >= 2.3) out.push(`slim and tall: ${r} times as tall as it is wide, visibly narrower than an ordinary one of its kind`); else if (w && r <= 0.5) out.push(`low and wide: ${Math.round((w / h) * 10) / 10} times as wide as it is tall`);
  const lh = h / HAND_CM.length;
  out.push(lh < 0.35 ? "smaller than the palm of a hand, it hides in a closed fist" : lh < 0.65 ? "about the size of a palm" : lh < 0.85 ? "a little shorter than a hand from wrist to fingertips" : lh < 1.15 ? "about as tall as a hand from wrist to fingertips" : lh < 1.6 ? "a little taller than a hand from wrist to fingertips" : lh < 3 ? "about as long as a forearm" : `about ${Math.round(lh)} hand-lengths tall`);
  if (w) out.push(w < 4 ? "thin: the fingers close all the way round it with room to spare" : w < 7 ? "the fingers wrap all the way round it and the fingertips reach the thumb" : w < 10 ? "one hand only just goes round it" : "too wide to grip in one hand: held with two hands or by a handle");
  return `in an adult's hand: ${out.join("; ")}`;
}
/** What no product of its kind can be: a size off by a slipped decimal or a wrong unit (Bloom test, Dec 18 2026: a
 *  "1.57 cm" can was used as written when the photo check could not run). Free, in code, before any model: the person
 *  is shown the doubt with a one-tap fix, as for the model's doubts, and can keep their value. Largest side, cm. */
export const KIND_CM: Record<string, [number, number]> = { beverage: [5, 50], drink: [5, 50], beauty: [2, 40], skincare: [2, 40], fragrance: [3, 30], supplements: [3, 35], food: [2, 60], snack: [2, 60],
  footwear: [12, 45], shoes: [12, 45], tech: [2, 120], electronics: [2, 120], fashion: [3, 150], apparel: [3, 150], home: [2, 250], accessories: [1, 80], jewelry: [0.5, 30], jewellery: [0.5, 30], pet: [2, 150], toys: [2, 120], fitness: [3, 250], sports: [3, 250] };
export function sizeSense(s: ProductSpecs | null | undefined, category?: string | null): SpecIssue | null {
  const z = s?.size; if (!z) return null;
  const sides = [z.h, z.w, z.d].filter((v): v is number => !!v); if (!sides.length) return null;
  const big = Math.max(...sides) * CM[z.unit], kind = String(category ?? "").toLowerCase().trim(), range = KIND_CM[kind] ?? [0.5, SPEC_LIMITS.size_max_cm];
  if (big >= range[0] && big <= range[1]) return null;
  const say = (v: number) => `${Math.round(v * 100) / 100} ${z.unit}`;
  const scaled = (k: number) => ({ ...(z.h ? { h: Math.round(z.h * k * 100) / 100 } : {}), ...(z.w ? { w: Math.round(z.w * k * 100) / 100 } : {}), ...(z.d ? { d: Math.round(z.d * k * 100) / 100 } : {}), unit: z.unit });
  const k = [10, 0.1, 100, 0.01, 2.54, 1 / 2.54].find((f) => big * f >= range[0] && big * f <= range[1]);
  const what = kind ? `a ${kind} product` : "a product";
  const problem = big < range[0] ? `${say(Math.max(...sides))} is very small for ${what}${big < 2.5 ? " (smaller than a coin)" : ""}.` : `${say(Math.max(...sides))} is very big for ${what}.`;
  return { field: "size", problem: k ? `${problem} Did you mean ${[z.h, z.w, z.d].filter(Boolean).map((v) => say(v! * k)).join(" x ")}?` : `${problem} Check the numbers and the unit.`, fix: null, fix_size: k ? scaled(k) : null };
}
/** The check as saved: the code's own size check first (free), then the model's doubts (it may have doubted the size too). */
export function withSense(check: SpecCheck | null, s: ProductSpecs, category?: string | null): SpecCheck | null {
  const sense = sizeSense(s, category); if (!sense) return check;
  const issues = [sense, ...(check?.issues ?? []).filter((i) => i.field !== "size")];
  return { ...(check ?? {}), at: check?.at ?? new Date().toISOString(), issues };
}

/** The specs as facts (for the director's brief and the worker's description of the product), most important first,
 *  within `max` characters: what does not fit is left off from the end, never cut through the middle (the worker keeps
 *  a product's description to 1,200 characters, so long specs used to lose "never show" and "also" silently). A size
 *  the check doubted and the person has not confirmed is left out (the director's own estimate stands). */
export function specsWords(s: ProductSpecs | null | undefined, max = 2400): string {
  if (!s || !hasSpecs(s)) return "";
  const items = [s.size && !sizeDoubted(s) ? `real size: ${sizeWords(s)}` : "", s.inside ? `inside, and how it looks when it comes out: ${s.inside}` : "", s.opens ? `how it opens or is used: ${s.opens}` : "",
    s.label ? `the words on it, exactly: "${s.label}"` : "", s.never ? `never show: ${s.never}` : "", s.colours ? `colours: ${s.colours}` : "", s.material ? `material and finish: ${s.material}` : "",
    s.weight ? `weight: ${s.weight}` : ""].filter(Boolean);
  const out: string[] = []; let len = 0;
  for (const x of items) { if (len + x.length + 2 > max) break; out.push(x); len += x.length + 2; }
  if (s.notes && out.length === items.length) { const room = max - len - 8; if (room > 40) out.push(`also: ${s.notes.length > room ? s.notes.slice(0, s.notes.lastIndexOf(" ", room)).trim() : s.notes}`); }
  return out.join("; ");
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

export const CHECK_SCHEMA = { type: "object", additionalProperties: false, required: ["issues"], properties: { issues: { type: "array", items: { type: "object", additionalProperties: false, required: ["field", "problem", "fix", "fix_size"],
  properties: { field: { type: "string", enum: ["size", "label", "inside", "colours", "material", "opens", "weight"] }, problem: S, fix: { type: ["string", "null"] },
    fix_size: { anyOf: [{ type: "null" }, { type: "object", additionalProperties: false, required: ["h", "w", "d", "unit"], properties: { h: N, w: N, d: N, unit: { type: "string", enum: ["cm", "mm", "in"] } } }] } } } } } } as const;
export const CHECK_READER = [
  "You check a product's specifications, typed by a person, against a photo of the product and what it is, before a film is made from them. People make typing mistakes; catch the ones that would make the film wrong.",
  "Report an issue only when you are confident it is a mistake:",
  "- size: impossible or far off for this kind of product (a basketball 1 cm across; a can 2 m tall), a likely unit slip (millimetres typed as centimetres), or height and width swapped against the photo's shape. Give fix_size with the corrected numbers (the person's unit when it fits), or null.",
  "- label: the words do not match what is printed on the product in the photo. Give the corrected words as fix, or null.",
  "- inside / colours / material / opens / weight: clearly contradicts the photo or the kind of product (a clear glass bottle said to be matte black; a can said to open with a pump).",
  "Never flag a choice the person may really mean: an unusual flavour, a colour the photo cannot show, a miniature or giant version when the words say so. Each problem in one short plain sentence the person reads, e.g. \"A basketball is usually about 24 cm across; you wrote 1 cm.\" No issues: an empty list.",
].join("\n");
const checks = new Map<string, number[]>();
export function forgetSpecChecks() { checks.clear(); }
/** Is anything checkable different from what was saved (a check runs only then: it costs a model call) */
export function needsCheck(next: ProductSpecs, before: ProductSpecs | null | undefined): boolean {
  const key = (s: ProductSpecs | null | undefined) => JSON.stringify([s?.size ?? null, s?.label ?? "", s?.inside ?? "", s?.colours ?? "", s?.material ?? "", s?.opens ?? "", s?.weight ?? ""]);
  return hasSpecs(next) && key(next) !== key(before);
}
/** The specs checked against the product's photo and facts. Never blocks a save: when the check cannot run, the specs
 *  are kept with `failed` and used as written. */
export async function checkSpecs(d: ShortsDeps, u: string, photo: { bytes: Buffer; mediaType: string }, product: { name: string; category?: string | null }, specs: ProductSpecs, now = Date.now()): Promise<SpecCheck> {
  const at = new Date(now).toISOString();
  const recent = (checks.get(u) ?? []).filter((t) => now - t < 3600_000);
  if (recent.length >= SPEC_LIMITS.checks_per_hour) return { at, issues: [], failed: true };
  checks.set(u, [...recent, now]);
  try {
    const env = d.env ?? process.env;
    const { check: _c, at: _a, ...typed } = specs;
    const out: any = await askModel(d, { model: env.STUDIO_ADSTUDIO_READER_MODEL || "claude-sonnet-5-5", max_tokens: 900, system: CHECK_READER, output_config: { format: { type: "json_schema", schema: CHECK_SCHEMA } },
      messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: photo.mediaType, data: photo.bytes.toString("base64") } },
        { type: "text", text: `The product: ${product.name}${product.category ? ` (${product.category})` : ""}.\nThe specifications the person typed: ${JSON.stringify(typed)}` }] }] }, "adstudio_spec_check", u, { attempt_ms: 60_000 });
    const fields = new Set(["size", "label", "inside", "colours", "material", "opens", "weight"]);
    const issues: SpecIssue[] = (Array.isArray(out?.issues) ? out.issues : []).filter((i: any) => fields.has(i?.field) && words(i?.problem, 300)).slice(0, 6).map((i: any) => {
      const fs = i.fix_size && typeof i.fix_size === "object" ? cleanSpecs({ size: i.fix_size }).size ?? null : null;
      return { field: i.field, problem: words(i.problem, 300), fix: words(i.fix, SPEC_LIMITS.field) || null, ...(i.field === "size" ? { fix_size: fs } : {}) };
    });
    return { at, issues };
  } catch { return { at, issues: [], failed: true }; }
}
