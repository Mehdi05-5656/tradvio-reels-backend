// The production room of an anime show (owner, Dec 29 2026: "an advanced mode ... a chat box where they can set rules ...
// make their specific characters and everything ... they can also input their own files ... it retains it"): what is kept,
// how it is read back, and the person's own changes to it. docs/anime/ADVANCED_MODE/PLAN.md and CONTRACT.md.
//   studio-show-read.ts  their files, read in full      studio-show-talk.ts   the chat with the show's director
//   studio-show-use.ts   what a film is written with     studio-show-place.ts  pictures of their places
// A show whose room was never opened has no rows here, and nothing about how its films are written or made changes.
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { ShortsError } from "./studio-shorts.js";
import { screenAnimeText } from "./studio-anime.js";
import { animeScope } from "./studio-anime-scope.js";
import { DOC_LIMITS, docKind, type DocScene } from "./show-docs.js";
import type { Show } from "./studio-cartoon.js";

type Env = Record<string, string | undefined>;
/** Who has the room: STUDIO_ANIME_ROOM (open/on/true = everyone, off = nobody, unset = Studio admins). */
export function roomOpen(env: Env = process.env, admin?: boolean): boolean {
  const v = String(env.STUDIO_ANIME_ROOM ?? "").trim().toLowerCase();
  if (/^(0|false|no|off)$/.test(v)) return false;
  return /^(1|true|yes|on|open|all)$/.test(v) || (admin ?? animeScope.getStore()?.admin ?? false);
}

export type NoteKind = "rule" | "person" | "place" | "thing" | "event" | "look";
export const NOTE_KINDS: NoteKind[] = ["rule", "person", "place", "thing", "event", "look"];
export type NoteBy = "you" | "chat" | "file" | "fix";
export type NoteSource = { file_id: string; page: number | null };
/** Where an entry brought in from the show's own page came from (in place of a file's id). */
export const FROM_SHOW = "show";
export const fromShow = (n: Pick<NoteRow, "source">): boolean => n.source.some((s) => s.file_id === FROM_SHOW);
export type NotePicture = { id: string; /** the library's own, when it is one of theirs */ asset_id?: string; key: string; bucket: "studio-outputs" | "studio-uploads"; how: "words" | "drawing" | "photo" | "own"; words?: string; /** what is in it, seen by us: told to the writer so the words and the picture agree */ seen?: string; at: string };
/** A picture taken out of a document, or a dropped one: where it is kept, what and whom it shows. */
export type FilePicture = { asset_id: string; page: number | null; is: "person" | "place" | "thing" | "look"; /** the name it goes by on its page */ of: string; /** a sheet of one person from several sides, one whole figure, head and shoulders, a scene */ figure: "sheet" | "figure" | "portrait" | "scene"; shows: string; w?: number; h?: number };
/** What was prepared for a person or a place, so it is one tap from being made. `on`: worth making (a crowd or a corner of
 *  another place is not); `ours`: the files do not say how it looks, so the look is our suggestion; `pic`: their own picture of it. */
export type Make = { on: boolean; name: string; look: string; ours?: true; role?: string; personality?: string; voice_of?: "woman" | "man" | "neither"; part?: { want: string; flaw: string; fear: string; filter: string; voice: string[]; samples: string[]; poses: string[]; never: string[] }; layout?: string; pic?: { asset_id: string; figure: FilePicture["figure"]; page: number | null; file: string }; /** they left it out, or put it back, themself */ said?: "in" | "out"; /** the words it was prepared from */ from: string };
export type NoteClash = { a: string; b: string; /** where each is told: "notes.docx, page 5", "your rulebook" */ pa?: string; pb?: string; /** the questions after this one */ more?: Array<{ a: string; b: string; pa?: string; pb?: string }> };
export type NoteRow = { id: string; user_id: string; show_id: string; kind: NoteKind; name: string; aka: string[]; body: string; always: boolean; live: boolean; by_whom: NoteBy; source: NoteSource[]; pictures: NotePicture[]; chosen: string | null; clash: NoteClash | null; used: number; state: "live" | "removed"; created_at: string; updated_at: string; /** only for one film or one episode; empty = the whole project */ scope?: string | null; /** what was prepared for a person or a place (studio-show-prepare.ts) */ make?: Make | null };
export type FileRow = { id: string; user_id: string; show_id: string; name: string; kind: "pdf" | "docx" | "text" | "image"; bytes: number; object_key: string | null; asset_id: string | null; state: "uploading" | "waiting" | "reading" | "read" | "failed" | "removed"; pages: number; pages_read: number; missed: Array<{ page: number; why: string }>; scenes: DocScene[]; found: number; looks_like: "place" | "person" | "look" | null; tries: number; error: string | null; beat_at: string | null; created_at: string; updated_at: string; scope?: string | null; pictures?: FilePicture[]; /** "kept": its facts are in the rulebook, only the preparing is left */ stage?: string | null };
export type TalkDid = { do: "added" | "changed" | "removed" | "off" | "on"; note_id: string; kind: NoteKind; name: string; body: string; was?: string; /** the whole entry before, to undo with (never sent to the page) */ before?: Partial<NoteRow> | null };
export type TalkRow = { id: string; user_id: string; show_id: string; role: "you" | "director"; body: string; did: TalkDid[]; from_files: Array<{ file: string; page: number | null }>; undone: boolean; created_at: string; scope?: string | null };

export const ROOM_LIMITS = { notes_max: 3000, note_chars: 24_000, /** all of a show's entries together */ book_chars: 2_000_000, name_chars: 80, aka_max: 12, always_max: 60, always_chars: 14_000, files_max: 200, file_mb: DOC_LIMITS.bytes / 1024 / 1024, user_bytes: 1024 ** 3, pictures_max: 24, talk_shown: 80 };
export const ROOM_BUCKET = "studio-show-files";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const line = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max).trim();
/** Several lines kept as lines (an entry's facts, one a line). */
export const lines = (v: unknown, max: number) => String(v ?? "").replace(/\r\n?/g, "\n").replace(/[^\S\n]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, max).trim();
export const sameName = (t: string) => t.normalize("NFKC").toLowerCase().replace(/^(the|a|an)\s+/, "").replace(/['"’“”.,!?()\-_:;]+/g, " ").replace(/\s+/g, " ").trim();

// ---------------------------------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------------------------------
/** Every row of a read, past the database's 1,000 a time. */
export async function all<T>(ask: (from: number, to: number) => PromiseLike<{ data: any; error: any }>, max = 20_000): Promise<T[]> {
  const out: T[] = [];
  for (let at = 0; at < max; at += 1000) { const r = await ask(at, at + 999); if (r.error) throw r.error; const rows = (r.data ?? []) as T[]; out.push(...rows); if (rows.length < 1000) break; }
  return out;
}
/** The room's tables are not there yet (the code is live before its migration): the room is only empty, never an error. */
export const noTable = (e: any) => ["42P01", "PGRST205", "PGRST204"].includes(String(e?.code ?? "")) || /studio_show_(notes|files|passages|talk).*(does not exist|schema cache)/i.test(String(e?.message ?? ""));
/** The entries of a project: what holds for all of it, and with `scope` also what is only for that film or episode ("all":
 *  every one, for the page and for counting). One film's own rules never reach another (owner, Dec 30 2026). */
export const notesOf = async (sb: SupabaseClient, u: string, showId: string, scope: string | null = null): Promise<NoteRow[]> =>
  (await all<NoteRow>((a, b) => sb.from("studio_show_notes").select("*").eq("show_id", showId).eq("user_id", u).eq("state", "live").order("created_at", { ascending: true }).order("id").range(a, b), ROOM_LIMITS.notes_max + 1000)).filter((n) => !n.scope || scope === "all" || n.scope === scope);
/** Which film or episode something is only for, as asked; null = the whole project. */
export const scopeOf = (v: unknown): string | null => (UUID.test(String(v ?? "")) ? String(v).toLowerCase() : null);
export const filesOf = (sb: SupabaseClient, u: string, showId: string): Promise<FileRow[]> =>
  all<FileRow>((a, b) => sb.from("studio_show_files").select("*").eq("show_id", showId).eq("user_id", u).neq("state", "removed").order("created_at", { ascending: true }).order("id").range(a, b));
export async function readNote(sb: SupabaseClient, u: string, showId: string, id: unknown): Promise<NoteRow> {
  if (!UUID.test(String(id ?? ""))) throw new ShortsError("note_unknown", "That entry is not in your rulebook any more.", 404);
  const r = await sb.from("studio_show_notes").select("*").eq("id", String(id)).eq("show_id", showId).eq("user_id", u).eq("state", "live").maybeSingle();
  if (r.error) throw r.error; if (!r.data) throw new ShortsError("note_unknown", "That entry is not in your rulebook any more.", 404);
  return r.data as NoteRow;
}
export async function readFileRow(sb: SupabaseClient, u: string, showId: string, id: unknown): Promise<FileRow> {
  if (!UUID.test(String(id ?? ""))) throw new ShortsError("file_unknown", "That file is not in this show any more.", 404);
  const r = await sb.from("studio_show_files").select("*").eq("id", String(id)).eq("show_id", showId).eq("user_id", u).neq("state", "removed").maybeSingle();
  if (r.error) throw r.error; if (!r.data) throw new ShortsError("file_unknown", "That file is not in this show any more.", 404);
  return r.data as FileRow;
}

// ---------------------------------------------------------------------------------------------------
// What the page is shown
// ---------------------------------------------------------------------------------------------------
/** Why an entry is kept but not sent to a film: what a film may never show stays out of its script, wherever it was
 *  written. Said on the entry; nothing is deleted. */
export const heldWhy = (n: Pick<NoteRow, "name" | "body">): string | null => (screenAnimeText(`${n.name}\n${n.body}`, { written: true }) ? "Films leave this one out: it asks for something that cannot be made here." : null);
/** The cast member an entry is about, by its name or another name for it. */
export const memberOf = (n: Pick<NoteRow, "kind" | "name" | "aka">, cast: Show["cast"]) => { if (n.kind !== "person") return null; const names = new Set([n.name, ...n.aka, (n as NoteRow).make?.name ?? ""].map(sameName).filter(Boolean)); return cast.find((c) => !(c as any).gone && names.has(sameName(c.name))) ?? null; };
export const signer = (sb: SupabaseClient) => { const had = new Map<string, Promise<string | null>>(); return (bucket: string, key: string | null) => { if (!key) return Promise.resolve(null); const k = `${bucket}/${key}`; let p = had.get(k); if (!p) had.set(k, p = sb.storage.from(bucket).createSignedUrl(key, 7200).then((r) => r.data?.signedUrl ?? null, () => null)); return p; }; };
export async function noteForPage(sb: SupabaseClient, n: NoteRow, o: { cast: Show["cast"]; files: Map<string, string>; sign?: ReturnType<typeof signer> }) {
  const sign = o.sign ?? signer(sb);
  return { id: n.id, kind: n.kind, name: n.name, aka: n.aka, body: n.body, always: n.always, on: n.live, by: n.by_whom, held: heldWhy(n),
    source: n.source.filter((s) => s.file_id === FROM_SHOW || o.files.has(s.file_id)).slice(0, 40).map((s) => ({ file_id: s.file_id, file: s.file_id === FROM_SHOW ? "Your show's page" : o.files.get(s.file_id)!, page: s.page })),
    pictures: await Promise.all(n.pictures.map(async (p) => ({ id: p.id, url: await sign(p.bucket, p.key), how: p.how, ...(p.words ? { words: p.words } : {}), chosen: p.id === n.chosen }))),
    ...(n.scope ? { scope: n.scope } : {}), ...(n.make ? { make: await makeForPage(sb, n, sign) } : {}),
    member_id: memberOf(n, o.cast)?.id ?? null, clash: n.clash ? { a: n.clash.a, b: n.clash.b, ...(n.clash.pa ? { pa: n.clash.pa } : {}), ...(n.clash.pb ? { pb: n.clash.pb } : {}), ...(n.clash.more?.length ? { more: n.clash.more.length } : {}) } : null, used: n.used, updated_at: n.updated_at };
}
async function makeForPage(sb: SupabaseClient, n: NoteRow, sign: ReturnType<typeof signer>) {
  const { from: _f, part: _p, pic, ...m } = n.make!; let url: string | null = null;
  if (pic) { const a = await sb.from("studio_assets").select("object_key").eq("id", pic.asset_id).eq("user_id", n.user_id).eq("status", "ready").maybeSingle(); url = await sign("studio-uploads", (a.data as any)?.object_key ?? null); }
  return { ...m, ...(pic && url ? { pic: { asset_id: pic.asset_id, url, figure: pic.figure, page: pic.page, file: pic.file } } : {}) };
}
export async function fileForPage(sb: SupabaseClient, f: FileRow, sign = signer(sb)) {
  let url: string | null = null;
  if (f.kind === "image" && f.asset_id) { const a = await sb.from("studio_assets").select("object_key").eq("id", f.asset_id).eq("user_id", f.user_id).maybeSingle(); url = await sign("studio-uploads", (a.data as any)?.object_key ?? null); }
  return { id: f.id, name: f.name, kind: f.kind, bytes: Number(f.bytes), state: f.state, pages: f.pages, pages_read: f.pages_read, missed: f.missed.slice(0, 200), found: f.found, asset_id: f.asset_id,
    scenes: f.scenes.map(({ n, title, page, chars }) => ({ n, title, page, chars })), error: f.error, url, looks_like: f.looks_like, created_at: f.created_at, ...(f.scope ? { scope: f.scope } : {}), pictures: (f.pictures ?? []).length };
}
export const talkForPage = (t: TalkRow) => ({ id: t.id, role: t.role, body: t.body, did: t.did.map(({ before: _b, ...d }) => d), undone: t.undone, ...(t.from_files.length ? { from: t.from_files } : {}), ...(t.scope ? { scope: t.scope } : {}), created_at: t.created_at });
/** What the show already has on its own page, as entries: its rules, and the places its series was written with. */
export function ownOf(show: Pick<Show, "bible">): NoteAsk[] {
  const b = show.bible as any; if (b?.anime?.from === "files") return []; // (a show made from their files: its places came from the rulebook)
  const places = Array.isArray(b?.anime?.places) ? b.anime.places as any[] : [];
  return [...((b?.rules ?? []) as unknown[]).map((r) => ({ kind: "rule", body: lines(r, 600) })), ...places.map((p) => ({ kind: "place", name: line(p?.name, ROOM_LIMITS.name_chars), body: lines([p?.describe, p?.layout].filter(Boolean).join("\n"), 1200) }))].filter((x: any) => x.body && (x.kind === "rule" || x.name));
}
const brought = async (sb: SupabaseClient, u: string, showId: string): Promise<boolean> => { const r = await sb.from("studio_show_notes").select("id").eq("show_id", showId).eq("user_id", u).eq("source->0->>file_id", FROM_SHOW).limit(1); if (r.error) throw r.error; return !!r.data?.length; }; // (removed ones count: what they took out is not offered again)
/** Put into the rulebook when the person asks, once: opening the room by itself changes nothing about their films. */
export async function bringOwn(sb: SupabaseClient, u: string, show: Pick<Show, "id" | "bible">): Promise<NoteRow[]> {
  if (await brought(sb, u, show.id)) throw new ShortsError("own_there", "They are in your rulebook already.", 409);
  const have = await notesOf(sb, u, show.id), out: NoteRow[] = [], said = new Set(have.map((n) => sameName(n.kind === "rule" ? n.body : n.name)));
  for (const x of ownOf(show)) { if (said.has(sameName(String(x.kind === "rule" ? x.body : x.name)))) continue; const n = await addNote(sb, u, show.id, x, "you", [...have, ...out]); out.push(await patchNote(sb, n, { source: [{ file_id: FROM_SHOW, page: null }] })); }
  return out;
}
export async function roomForPage(sb: SupabaseClient, u: string, show: Show, places: { credits: number; count: number; one?: number }) {
  const own = ownOf(show);
  const [there, notes, files, talk] = await Promise.all([own.length ? brought(sb, u, show.id) : true, notesOf(sb, u, show.id, "all"), filesOf(sb, u, show.id),
    sb.from("studio_show_talk").select("*").eq("show_id", show.id).eq("user_id", u).order("created_at", { ascending: false }).limit(ROOM_LIMITS.talk_shown).then((r) => { if (r.error) throw r.error; return ((r.data ?? []) as TalkRow[]).reverse(); })]);
  const names = new Map(files.map((f) => [f.id, f.name])), sign = signer(sb);
  return { notes: await Promise.all(notes.map((n) => noteForPage(sb, n, { cast: show.cast, files: names, sign }))), files: await Promise.all(files.map((f) => fileForPage(sb, f, sign))), talk: talk.map(talkForPage),
    limits: { always_max: ROOM_LIMITS.always_max, notes_max: ROOM_LIMITS.notes_max, file_mb: ROOM_LIMITS.file_mb, files_max: ROOM_LIMITS.files_max, note_chars: ROOM_LIMITS.note_chars }, places, own: there ? null : { rules: own.filter((x) => x.kind === "rule").length, places: own.filter((x) => x.kind === "place").length } };
}

// ---------------------------------------------------------------------------------------------------
// Entries
// ---------------------------------------------------------------------------------------------------
const akaOf = (v: unknown, name: string) => { const out = new Map<string, string>(); for (const x of (Array.isArray(v) ? v : []).map((y) => line(y, ROOM_LIMITS.name_chars))) { const k = sameName(x); if (k && k !== sameName(name) && !out.has(k)) out.set(k, x); } return [...out.values()].slice(0, ROOM_LIMITS.aka_max); };
/** Whether one more entry can always be sent: past this the script itself gets worse, so the rest come up when they matter. */
export const alwaysRoom = (notes: Array<Pick<NoteRow, "always" | "live" | "body">>, more = 0) => { const on = notes.filter((n) => n.always && n.live); return on.length < ROOM_LIMITS.always_max && on.reduce((a, n) => a + n.body.length, 0) + more <= ROOM_LIMITS.always_chars; };
export const ALWAYS_FULL = `The always list is full (${ROOM_LIMITS.always_max} entries). Set one to "when it comes up" first; entries still come up by themselves when a film needs them.`;

export type NoteAsk = { kind?: unknown; name?: unknown; body?: unknown; aka?: unknown; always?: unknown; /** only for this film or episode */ scope?: unknown };
export async function addNote(sb: SupabaseClient, u: string, showId: string, raw: NoteAsk, by: NoteBy, have?: NoteRow[]): Promise<NoteRow> {
  const kind = NOTE_KINDS.find((k) => k === raw.kind); if (!kind) throw new ShortsError("note_kind", "Pick what this is: a rule, a person, a place, a thing, an event or a look.", 400);
  const body = lines(raw.body, ROOM_LIMITS.note_chars), name = line(raw.name, ROOM_LIMITS.name_chars);
  if (!body && kind !== "place") throw new ShortsError("note_empty", "Write something first.", 400); // (a place can start from a photo or a sketch: its picture then says what is there)
  if (kind !== "rule" && kind !== "look" && !name) throw new ShortsError("note_name", "Give it a name, so your films know when it comes up.", 400);
  const scope = scopeOf(raw.scope), every = have ?? await notesOf(sb, u, showId, "all"), notes = every.filter((n) => !n.scope || n.scope === scope);
  if (every.length >= ROOM_LIMITS.notes_max) throw new ShortsError("notes_full", `A show keeps up to ${ROOM_LIMITS.notes_max.toLocaleString("en-US")} entries. Remove some you no longer need.`, 409);
  const wants = raw.always === undefined ? kind === "rule" || kind === "look" : raw.always === true;
  if (wants && raw.always === true && !alwaysRoom(notes, body.length)) throw new ShortsError("always_full", ALWAYS_FULL, 409);
  const r = await sb.from("studio_show_notes").insert({ user_id: u, show_id: showId, kind, name, aka: akaOf(raw.aka, name), body, always: wants && alwaysRoom(notes, body.length), by_whom: by, ...(scope ? { scope } : {}) }).select("*").maybeSingle();
  if (r.error || !r.data) throw r.error ?? new Error("entry not kept");
  return r.data as NoteRow;
}
/** A change to an entry, on the entry as it is now: another tab's change in between is never written over. */
export async function patchNote(sb: SupabaseClient, n: NoteRow, set: Partial<NoteRow>): Promise<NoteRow> {
  const r = await sb.from("studio_show_notes").update({ ...set, updated_at: new Date().toISOString() }).eq("id", n.id).eq("user_id", n.user_id).eq("updated_at", n.updated_at).select("*").maybeSingle();
  if (r.error) throw r.error; if (!r.data) throw new ShortsError("note_changed", "This entry was just changed somewhere else. Look at it again.", 409);
  return r.data as NoteRow;
}
// Contradictions. A document (or years of them) can tell one thing in many ways: each open question is one pair, asked one
// after the other. A pair whose side went takes the other sides that pair had: "a or b" and "b or c", b gone, is "a or c".
type Pair = Omit<NoteClash, "more">;
const pairsOf = (c: NoteClash | null): Pair[] => (c ? [{ a: c.a, b: c.b, ...(c.pa ? { pa: c.pa } : {}), ...(c.pb ? { pb: c.pb } : {}) }, ...(c.more ?? [])] : []);
export const queued = (p: Pair[]): NoteClash | null => (p.length ? { ...p[0], ...(p.length > 1 ? { more: p.slice(1, 40) } : {}) } : null);
/** One question less for every version already asked about: five ages are four questions, not ten. */
const asker = () => { const root = new Map<string, string>(), top = (k: string): string => { const r = root.get(k); return r === undefined || r === k ? k : top(r); }; return (p: Pair): boolean => { const a = top(sameName(p.a)), b = top(sameName(p.b)); if (a === b) return false; root.set(a, b); return true; }; };
export const questions = (p: Pair[]): Pair[] => p.filter(asker());
/** New questions behind the ones already open. */
export function clashWith(had: NoteClash | null, more: NoteClash | null): { clash: NoteClash | null; added: number } { const old = pairsOf(had), all = questions([...old, ...pairsOf(more)]), n = questions(old).length; return { clash: queued(all), added: all.length - n }; }
/** The questions left when one of the told versions is gone. */
export function clashWithout(c: NoteClash | null, gone: string): NoteClash | null {
  const k = sameName(gone), all = pairsOf(c), hit = all.filter((p) => sameName(p.a) === k || sameName(p.b) === k); if (!hit.length) return c;
  const sides = hit.map((p) => (sameName(p.a) === k ? { t: p.b, p: p.pb } : { t: p.a, p: p.pa })), chain = sides.slice(1).map((x, i): Pair => ({ a: sides[i].t, b: x.t, ...(sides[i].p ? { pa: sides[i].p } : {}), ...(x.p ? { pb: x.p } : {}) })).filter((p) => sameName(p.a) !== sameName(p.b));
  return queued([...chain, ...all.filter((p) => !hit.includes(p))]);
}
/** The questions that still stand in an entry whose words were changed. */
export const clashIn = (c: NoteClash | null, body: string): NoteClash | null => { const k = ` ${sameName(body)} `; let left = c; for (const t of new Set(pairsOf(c).flatMap((p) => [p.a, p.b]))) if (!k.includes(sameName(t))) left = clashWithout(left, t); return left; };
/** An entry with one side of its contradiction decided: the other side's line goes, or the decision is written under it. */
export function settled(n: Pick<NoteRow, "body" | "clash">, pick: "a" | "b"): { body: string; clash: NoteClash | null } {
  if (!n.clash) return { body: n.body, clash: null }; const win = pick === "a" ? n.clash.a : n.clash.b, lose = pick === "a" ? n.clash.b : n.clash.a, t = n.body.split("\n"), said = t.some((x) => sameName(x).includes(sameName(win)));
  const at = t.findIndex((x) => sameName(x).includes(sameName(lose)) && !sameName(x).includes(sameName(win))), whole = at >= 0 && sameName(t[at]).length <= sameName(lose).length + 40;
  const next = whole ? t.flatMap((x, i) => (i !== at ? [x] : said ? [] : [win])) : at >= 0 ? [...t, `Decided: ${win} (not ${lose}).`] : said ? t : [win, ...t];
  return { body: lines(next.join("\n"), ROOM_LIMITS.note_chars), clash: clashWithout(n.clash, lose) };
}
const COMMON = new Set("about after again against because before being between could every first from have into just like make more most never only other over scene show some such than that their them then there these they this those through under until very want what when where which while with would your film video anime story character characters episode always".split(" "));
export const commonWord = (w: string) => COMMON.has(w);
/** The lines of a long entry that matter here, in `room` characters, each with its own number: its first ones (the most
 *  useful come first) and those that speak of what is asked. A short entry is given whole. */
export function linesFor(body: string, said: string, room: number): { lines: Array<{ n: number; t: string }>; more: number } {
  const all = body.split("\n").filter((x) => x.trim()).map((t, i) => ({ n: i + 1, t })); if (body.length <= room) return { lines: all, more: 0 };
  const words = new Set(sameName(said).split(" ").filter((w) => w.length > 3 && !COMMON.has(w))), score = (t: string) => new Set(sameName(t).split(" ").filter((w) => words.has(w))).size, got = new Set<number>(); let size = 0;
  const take = (list: typeof all, most: number) => { for (const x of list) { if (got.has(x.n) || size + x.t.length + 1 > most) continue; got.add(x.n); size += x.t.length + 1; } };
  take(all.slice(0, 12), room * 0.5); take(all.map((x) => ({ ...x, s: score(x.t) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s || a.n - b.n), room); take(all, room);
  if (!got.size) return { lines: [{ n: 1, t: all[0].t.slice(0, room) }], more: all.length - 1 };
  return { lines: all.filter((x) => got.has(x.n)), more: all.length - got.size };
}
/** An entry's words saved by someone who began from `was` while it changed under them (a file being read, the chat, another
 *  tab): their words, without the lines the other took out, with the lines the other put in. Changed by both: both stay. */
export function together(was: string, mine: string, now: string): string {
  const L = (t: string) => t.split("\n").map((x) => x.trim()).filter(Boolean), of = (t: string) => new Set(L(t).map(sameName)), base = of(was), there = of(now), said = of(mine);
  return [...L(mine).filter((x) => !base.has(sameName(x)) || there.has(sameName(x))), ...L(now).filter((x) => !base.has(sameName(x)) && !said.has(sameName(x)))].join("\n");
}
export async function changeNote(sb: SupabaseClient, u: string, showId: string, id: unknown, raw: any): Promise<NoteRow> {
  // (what is asked is one change to one thing: on an entry that moved in the same moment it is simply made again)
  for (let t = 1; ; t++) try { return await changeOnce(sb, u, showId, id, raw); } catch (e) { if (t >= 4 || (e as any)?.code !== "note_changed" || (e as any)?.asked) throw e; }
}
async function changeOnce(sb: SupabaseClient, u: string, showId: string, id: unknown, raw: any): Promise<NoteRow> {
  const n = await readNote(sb, u, showId, id), set: Partial<NoteRow> = {};
  if (raw?.clash === "a" || raw?.clash === "b") {
    const decided = () => Object.assign(new ShortsError("note_changed", "This was already decided somewhere else.", 409), { asked: true }), of = Array.isArray(raw.of) ? raw.of.map((x: unknown) => sameName(String(x))) : null;
    if (!n.clash) { if (of && !sameName(n.body).includes(of[raw.clash === "a" ? 0 : 1])) throw decided(); return n; }
    // the question they looked at, which another tab may have answered or moved back
    if (of) { const [a, b] = of, all = pairsOf(n.clash), at = all.findIndex((p) => sameName(p.a) === a && sameName(p.b) === b); if (at < 0) throw decided(); n.clash = queued([all[at], ...all.filter((_p, i) => i !== at)]); }
    Object.assign(set, { ...settled(n, raw.clash), by_whom: "you" });
  }
  if (raw?.name !== undefined) { const name = line(raw.name, ROOM_LIMITS.name_chars); if (!name && n.kind !== "rule" && n.kind !== "look") throw new ShortsError("note_name", "Give it a name, so your films know when it comes up.", 400); set.name = name; }
  if (raw?.body !== undefined) {
    const whole = typeof raw.was === "string" && raw.was.trim() !== n.body ? together(raw.was, String(raw.body ?? ""), n.body) : raw.body, body = lines(whole, ROOM_LIMITS.note_chars); if (whole !== raw.body && String(whole).length > ROOM_LIMITS.note_chars) throw Object.assign(new ShortsError("note_changed", "This entry was just changed somewhere else, and both together are too long for one entry. Look at it again.", 409), { asked: true });
    if (!body && n.kind !== "place") throw new ShortsError("note_empty", "Write something, or remove the entry.", 400); if (body !== n.body) Object.assign(set, { body, by_whom: "you", ...(n.clash ? { clash: clashIn(n.clash, body) } : {}) }); }
  if (raw?.aka !== undefined) set.aka = akaOf(raw.aka, set.name ?? n.name);
  if (raw?.on !== undefined) set.live = raw.on === true;
  if (raw?.make !== undefined && n.make) set.make = changedMake(n.make, raw.make);
  if (raw?.always !== undefined) { if (raw.always === true && !n.always && !alwaysRoom((await notesOf(sb, u, showId, n.scope ?? null)).filter((x) => x.id !== n.id), (set.body ?? n.body).length)) throw new ShortsError("always_full", ALWAYS_FULL, 409); set.always = raw.always === true; }
  return Object.keys(set).length ? patchNote(sb, n, set) : n;
}
/** What the person changed on the page where things wait to be made: in or out, the name, the look, their own picture or not.
 *  Whatever they touched is theirs from then on (`said`): a file read later never prepares it over. */
export function changedMake(m: Make, raw: any): Make {
  const next: Make = { ...m }; if (raw?.on === true || raw?.on === false) { next.on = raw.on; next.said = raw.on ? "in" : "out"; }
  if (raw?.name !== undefined) next.name = line(raw.name, 24) || m.name;
  if (raw?.look !== undefined) { const look = line(raw.look, 300); if (look.length >= 12) { next.look = look; delete next.ours; } }
  if (raw?.pic === null) delete next.pic;
  if (next.name !== m.name || next.look !== m.look || (m.pic && !next.pic)) next.said = next.on ? "in" : "out"; return next;
}
export async function removeNote(sb: SupabaseClient, u: string, showId: string, id: unknown): Promise<NoteRow> { return patchNote(sb, await readNote(sb, u, showId, id), { state: "removed" }); }

/** Which picture of a place is filmed in, one of the person's own library pictures used as it is, or one taken off. */
export async function placePicture(sb: SupabaseClient, u: string, showId: string, id: unknown, raw: any, look: (bucket: string, key: string) => Promise<string | null>): Promise<NoteRow> {
  const n = await readNote(sb, u, showId, id); if (n.kind !== "place") throw new ShortsError("place_only", "Pictures are kept for places.", 400);
  if (raw?.drop) { const left = n.pictures.filter((p) => p.id !== String(raw.drop)); return patchNote(sb, n, { pictures: left, chosen: n.chosen === String(raw.drop) ? null : n.chosen }); }
  if (raw?.pick !== undefined) { if (raw.pick === null) return patchNote(sb, n, { chosen: null }); const p = n.pictures.find((x) => x.id === String(raw.pick)); if (!p) throw new ShortsError("picture_unknown", "That picture is not kept any more.", 404); return patchNote(sb, n, { chosen: p.id }); }
  if (raw?.asset_id) {
    const a = UUID.test(String(raw.asset_id)) ? (await sb.from("studio_assets").select("id,kind,status,object_key").eq("id", String(raw.asset_id)).eq("user_id", u).maybeSingle()).data as any : null;
    if (!a || a.kind !== "image" || a.status !== "ready" || !a.object_key) throw new ShortsError("picture_unknown", "That picture is not in your library, or is still uploading.", 400);
    if (n.pictures.length >= ROOM_LIMITS.pictures_max) throw new ShortsError("pictures_full", `A place keeps up to ${ROOM_LIMITS.pictures_max} pictures. Remove one first.`, 409);
    const seen = await look("studio-uploads", a.object_key).catch(() => null), p: NotePicture = { id: randomUUID().slice(0, 8), key: a.object_key, bucket: "studio-uploads", how: "own", asset_id: String(a.id), ...(seen ? { seen } : {}), at: new Date().toISOString() };
    const now = await readNote(sb, u, showId, id); return patchNote(sb, now, { pictures: [...now.pictures, p], chosen: p.id }); // (looking took seconds: the entry as it is now)
  }
  throw new ShortsError("picture_what", "Pick a picture.", 400);
}

// ---------------------------------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------------------------------
/** A new file: a picture already in their library, or a document with a link to upload it to. */
export async function addFile(sb: SupabaseClient, u: string, showId: string, raw: any): Promise<{ file: FileRow; upload?: { bucket: string; path: string; token: string } }> {
  const files = await filesOf(sb, u, showId), n = files.length;
  if (n >= ROOM_LIMITS.files_max) throw new ShortsError("files_full", `A show keeps up to ${ROOM_LIMITS.files_max} files. Remove some, or join small ones into one.`, 409);
  const scope = scopeOf(raw?.scope), keep = async (row: Record<string, unknown>) => { const r = await sb.from("studio_show_files").insert({ user_id: u, show_id: showId, ...(scope ? { scope } : {}), ...row }).select("*").maybeSingle(); if (r.error || !r.data) throw r.error ?? new Error("file not kept"); return r.data as FileRow; };
  if (raw?.asset_id) {
    const a = UUID.test(String(raw.asset_id)) ? (await sb.from("studio_assets").select("id,kind,status,name,bytes").eq("id", String(raw.asset_id)).eq("user_id", u).maybeSingle()).data as any : null;
    if (!a || a.kind !== "image" || a.status !== "ready") throw new ShortsError("file_picture", "That picture is not in your library, or is still uploading.", 400);
    const had = files.find((f) => f.asset_id === a.id); if (had) return { file: had };
    // (the name it has on their computer, its folder too: "Characters/Mika.png" says who it is)
    return { file: await keep({ name: line(raw.name, 200) || line(a.name, 200) || "Picture", kind: "image", bytes: Math.min(Number(a.bytes) || 0, DOC_LIMITS.bytes), asset_id: a.id, state: "waiting", pages: 1 }) };
  }
  const name = line(raw?.name, 200), bytes = Number(raw?.bytes), k = docKind(name); if ("why" in k) throw new ShortsError("file_kind", k.why, 400);
  if (!(bytes > 0)) throw new ShortsError("file_empty", "This file is empty.", 400);
  if (bytes > DOC_LIMITS.bytes) throw new ShortsError("file_big", `A file is up to ${ROOM_LIMITS.file_mb} MB. Split it into smaller ones.`, 400);
  // (a removed show's files are kept 30 days in case it was a slip, and take none of the person's room)
  const ls = await sb.from("studio_shows").select("id").eq("user_id", u).eq("state", "live").limit(1000); if (ls.error) throw ls.error; const live = new Set([showId, ...((ls.data ?? []) as any[]).map((x) => String(x.id))]);
  const held = (await all<{ bytes: number; show_id: string }>((a, b) => sb.from("studio_show_files").select("bytes,show_id").eq("user_id", u).neq("state", "removed").order("id").range(a, b))).filter((f) => live.has(f.show_id)).reduce((a, f) => a + (Number(f.bytes) || 0), 0);
  if (held + bytes > ROOM_LIMITS.user_bytes) throw new ShortsError("files_room", "Your show files have reached 1 GB. Remove some you no longer need; what was read from them stays in your rulebook.", 409);
  const id = randomUUID(), key = `${u}/${showId}/${id}.${k.ext}`, file = await keep({ id, name, kind: k.kind, bytes, object_key: key });
  const up = await sb.storage.from(ROOM_BUCKET).createSignedUploadUrl(key);
  if (up.error || !up.data) { await sb.from("studio_show_files").delete().eq("id", id); throw up.error ?? new Error("upload link not made"); }
  return { file, upload: { bucket: ROOM_BUCKET, path: up.data.path, token: up.data.token } };
}
/** The upload is there: it joins the line to be read. */
export async function fileArrived(sb: SupabaseClient, u: string, showId: string, id: unknown): Promise<FileRow> {
  const f = await readFileRow(sb, u, showId, id); if (f.state !== "uploading") return f;
  const at = f.object_key!.lastIndexOf("/"), l = await sb.storage.from(ROOM_BUCKET).list(f.object_key!.slice(0, at), { search: f.object_key!.slice(at + 1), limit: 5 });
  if (l.error) throw l.error; const o: any = (l.data ?? []).find((x: any) => x.name === f.object_key!.slice(at + 1));
  if (!o) throw new ShortsError("file_missing", "The upload did not finish. Drop the file again.", 409);
  return setFile(sb, f, { state: "waiting", bytes: Math.min(Number(o.metadata?.size) || f.bytes, DOC_LIMITS.bytes) });
}
export async function setFile(sb: SupabaseClient, f: Pick<FileRow, "id">, set: Partial<FileRow>): Promise<FileRow> {
  const r = await sb.from("studio_show_files").update({ ...set, updated_at: new Date().toISOString() }).eq("id", f.id).neq("state", "removed").select("*").maybeSingle();
  if (r.error) throw r.error; if (!r.data) throw new ShortsError("file_unknown", "That file is not in this show any more.", 404); return r.data as FileRow;
}
/** The text of one scene of a script they dropped, whole; in parts a film can hold when it is longer. */
export async function sceneText(sb: SupabaseClient, u: string, showId: string, id: unknown, n: unknown, max = 4000): Promise<{ title: string; text: string; parts: string[] }> {
  // (0 is the whole file: a script of one episode in a file of its own)
  const f = await readFileRow(sb, u, showId, id), s = Number(n) === 0 && f.kind !== "image" ? { title: f.name.replace(/^.*\//, "").replace(/\.[a-z0-9]+$/i, ""), from: 0, to: 1_000_000 } : f.scenes.find((x) => x.n === Number(n)); if (!s) throw new ShortsError("scene_unknown", "That scene is not in this file any more.", 404);
  const r = await sb.from("studio_show_passages").select("n,body").eq("file_id", f.id).eq("user_id", u).gte("n", s.from).lt("n", s.to).order("n", { ascending: true }).limit(1000); if (r.error) throw r.error;
  const rows = ((r.data ?? []) as any[]).map((p) => String(p.body)), body: string[] = [], parts: string[] = [];
  // a sentence that ran over a page break is one sentence again
  for (const p of rows) { const last = body[body.length - 1]; if (last !== undefined && /[^\s.!?。」"”:)\]]$/.test(last) && /^[a-z,;]/.test(p) && last.length + p.length < max) body[body.length - 1] = `${last} ${p}`; else body.push(p); }
  const text = body.join("\n\n");
  for (const p of body) { const last = parts[parts.length - 1]; if (last !== undefined && last.length + p.length + 2 <= max) parts[parts.length - 1] = `${last}\n\n${p}`; else parts.push(p); }
  return { title: s.title, text, parts };
}
/** A file taken out. What was read from it stays in the rulebook unless they say otherwise; then only entries that came from
 *  this file alone, and were never changed by them, go too. */
export async function removeFile(sb: SupabaseClient, u: string, showId: string, id: unknown, notes: "keep" | "drop"): Promise<number> {
  const f = await readFileRow(sb, u, showId, id); let gone = 0;
  if (notes === "drop") for (const n of (await notesOf(sb, u, showId, "all")).filter((x) => x.by_whom === "file" && x.source.length > 0 && x.source.every((s) => s.file_id === f.id) && x.pictures.every((p) => p.asset_id && (f.pictures ?? []).some((y) => y.asset_id === p.asset_id)))) { await patchNote(sb, n, { state: "removed" }).then(() => { gone++; }, () => undefined); }
  await eraseFile(sb, f); return gone;
}
/** The file itself and its text: gone from the store. Its row stays as "removed", for the receipts that name it. */
export async function eraseFile(sb: SupabaseClient, f: FileRow): Promise<void> {
  await setFile(sb, f, { state: "removed" });
  const p = await sb.from("studio_show_passages").delete().eq("file_id", f.id).eq("user_id", f.user_id); if (p.error) throw p.error;
  if (f.object_key) await sb.storage.from(ROOM_BUCKET).remove([f.object_key]).then(() => undefined, () => undefined);
}
