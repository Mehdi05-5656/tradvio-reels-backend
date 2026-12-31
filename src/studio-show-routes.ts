// The production room's routes (docs/anime/ADVANCED_MODE/CONTRACT.md A and C), under /api/studio/anime/shows/:id. Registered by
// studio-anime-show.ts, whose gate, answers to a failure and people's names they share. Open to whom: STUDIO_ANIME_ROOM
// (unset = admins, on = everyone, off = nobody).
import type { Express } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ShortsError, type ShortsDeps } from "./studio-shorts.js";
import { readShow, type Show } from "./studio-cartoon.js";
import { placesConfig, seePlace } from "./studio-show-place.js";
import { addFile, addNote, bringOwn, scopeOf, notesOf, signer, changeNote, fileArrived, fileForPage, filesOf, noteForPage, placePicture, readNote, removeFile, removeNote, roomForPage, roomOpen, sceneText, talkForPage, type FileRow, type NoteRow } from "./studio-show-room.js";
import { kickReader, readAgain, readingRests } from "./studio-show-read.js";
import { inTurn, loosePictures, placeLoose, prepareProject, preparing, unprepared } from "./studio-show-prepare.js";
import { ownSeries } from "./studio-show-new.js";
import { talkTo, undoTalk } from "./studio-show-talk.js";

type Env = Record<string, string | undefined>;
export type RoomRouteDeps = { env: Env; log: (l: string) => void; gate: (req: any, res: any) => Promise<string | null>; fail: (res: any, e: any, where: string) => unknown; d: () => ShortsDeps; floor: () => Promise<number> };
const admin = async (req: any, sb: SupabaseClient, env: Env): Promise<boolean> => (await import("./studio-admin-auth.js")).isStudioAdmin(req, sb, env).catch(() => false);
/** Whether this person sees the switch. */
export const roomFor = async (req: any, sb: SupabaseClient, env: Env): Promise<boolean> => roomOpen(env) || (roomOpen(env, true) && await admin(req, sb, env));

export function registerRoom(app: Express, sbFn: () => SupabaseClient, o: RoomRouteDeps): void {
  const { env, log } = o, base = "/api/studio/anime/shows/:id";
  type In = { sb: SupabaseClient; u: string; show: Show; req: any; res: any };
  const route = (method: "get" | "post" | "patch" | "delete", path: string, where: string, run: (x: In) => Promise<unknown>) => app[method](`${base}${path}`, async (req: any, res: any) => {
    const u = await o.gate(req, res); if (!u) return;
    try {
      const sb = sbFn(); if (!(await roomFor(req, sb, env))) return res.status(503).json({ error: "tool_not_open", detail: "Advanced mode opens soon" });
      const out = await run({ sb, u, show: await readShow(sb, u, req.params.id, "anime"), req, res }); if (!res.headersSent) res.json(out);
    } catch (e) { o.fail(res, e, where); }
  });
  const page = async (sb: SupabaseClient, u: string, show: Show, notes: NoteRow[]) => { const files = new Map((await filesOf(sb, u, show.id)).map((f) => [f.id, f.name])); return Promise.all(notes.map((n) => noteForPage(sb, n, { cast: show.cast, files }))); };
  const one = async (sb: SupabaseClient, u: string, show: Show, n: NoteRow) => ({ note: (await page(sb, u, show, [n]))[0] });
  const file = async (sb: SupabaseClient, f: FileRow) => ({ file: await fileForPage(sb, f) });

  // `?files=1`: the files alone, for the page to ask often while one is being read (a big rulebook is only sent when it changed)
  route("get", "/room", "room", async ({ sb, u, show, req }) => (req.query?.files ? { files: await Promise.all((await filesOf(sb, u, show.id)).map((f) => fileForPage(sb, f))), preparing: preparing(show.id) } : whole(sb, u, show)));
  // the whole room, with what waits to be made: their pictures nobody could place, and how many entries nothing is prepared for
  const whole = async (sb: SupabaseClient, u: string, show: Show) => {
    const [room, notes, files, sign] = [await roomForPage(sb, u, show, placesConfig(await o.floor())), await notesOf(sb, u, show.id, "all"), await filesOf(sb, u, show.id), signer(sb)], loose = loosePictures(notes, files), ids = loose.map((p) => p.asset_id);
    const at = ids.length ? await sb.from("studio_assets").select("id,object_key").eq("user_id", u).eq("status", "ready").in("id", ids) : { data: [], error: null }; if (at.error) throw at.error; const key = new Map(((at.data ?? []) as any[]).map((a) => [a.id, a.object_key]));
    return { ...room, preparing: preparing(show.id), unprepared: unprepared(notes, show), loose: (await Promise.all(loose.map(async (p) => ({ asset_id: p.asset_id, is: p.is, shows: p.shows, page: p.page, file: p.file, ...(p.scope ? { scope: p.scope } : {}), url: await sign("studio-uploads", key.get(p.asset_id) ?? null) })))).filter((p) => p.url) };
  };
  // characters and places made ready to draw: asked by the page when some have nothing prepared; answers at once
  route("post", "/room/prepare", "room prepare", async ({ sb, u, show, req, res }) => {
    if (preparing(show.id)) return { preparing: true }; const rests = await readingRests(sb, u); if (rests) throw new ShortsError("room_rests", "I have read a great deal for you lately. I get your characters and places ready by myself as soon as I can again.", 429);
    void inTurn(show.id, () => prepareProject(sb, { ...o.d(), env, log }, u, show.id, scopeOf(req.body?.scope))).catch((e) => log(`[anime] nothing was prepared when asked ${JSON.stringify({ show: show.id, error: String(e?.message ?? e).slice(0, 200) })}`)); res.status(202); return { preparing: true };
  });
  route("post", "/room/pictures", "room picture placed", async ({ sb, u, show, req }) => one(sb, u, show, await placeLoose(sb, { ...o.d(), env, log }, u, show, req.body ?? {})));
  // files dropped on the one-offs (or on the wrong show) into a show of their own
  route("post", "/room/split", "room split", async ({ sb, u, show, req, res }) => { const r = await ownSeries(sb, u, show, req.body ?? {}); kickReader(); res.status(201); return { show: { id: r.show.id, name: r.show.name }, files: r.files, left: r.left, moved: r.moved }; });

  route("post", "/room/start", "room start", async ({ sb, u, show, res }) => { res.status(201); return { notes: await page(sb, u, show, await bringOwn(sb, u, show)) }; });
  route("post", "/room/notes", "room note", async ({ sb, u, show, req, res }) => { res.status(201); return one(sb, u, show, await addNote(sb, u, show.id, req.body ?? {}, "you")); });
  route("patch", "/room/notes/:note", "room note change", async ({ sb, u, show, req }) => one(sb, u, show, await changeNote(sb, u, show.id, req.params.note, req.body ?? {})));
  route("delete", "/room/notes/:note", "room note out", async ({ sb, u, show, req }) => { await removeNote(sb, u, show.id, req.params.note); return { ok: true }; });
  route("post", "/room/places/:note/picture", "room place picture", async ({ sb, u, show, req }) => {
    // (a picture of their own: looked at once, so the script and the picture say the same)
    const name = (await readNote(sb, u, show.id, req.params.note)).name, look = async (bucket: string, key: string) => { const f = await sb.storage.from(bucket).download(key); return f.error || !f.data ? null : seePlace({ ...o.d(), env }, Buffer.from(await f.data.arrayBuffer()), name, u); };
    return one(sb, u, show, await placePicture(sb, u, show.id, req.params.note, req.body ?? {}, look));
  });

  route("post", "/room/files", "room file", async ({ sb, u, show, req, res }) => { const r = await addFile(sb, u, show.id, req.body ?? {}); if (r.file.state === "waiting") kickReader(); res.status(201); return { ...(await file(sb, r.file)), ...(r.upload ? { upload: r.upload } : {}) }; });
  route("post", "/room/files/:file/complete", "room file there", async ({ sb, u, show, req }) => { const f = await fileArrived(sb, u, show.id, req.params.file); kickReader(); return file(sb, f); });
  route("post", "/room/files/:file/again", "room file again", async ({ sb, u, show, req }) => { const f = await readAgain(sb, u, show.id, String(req.params.file)); kickReader(); return file(sb, f); });
  route("get", "/room/files/:file/scenes/:n", "room scene", ({ sb, u, show, req }) => sceneText(sb, u, show.id, req.params.file, req.params.n));
  route("delete", "/room/files/:file", "room file out", async ({ sb, u, show, req }) => { const removed = await removeFile(sb, u, show.id, req.params.file, req.body?.notes === "drop" ? "drop" : "keep"); return { ok: true, removed }; });

  route("post", "/room/talk", "room talk", async ({ sb, u, show, req }) => { const r = await talkTo(sb, o.d(), u, show, req.body?.text, { scope: req.body?.scope, title: req.body?.film }); return { talk: r.talk.map(talkForPage), notes: await page(sb, u, show, r.notes) }; });
  route("post", "/room/talk/:talk/undo", "room undo", async ({ sb, u, show, req }) => { const r = await undoTalk(sb, u, show.id, String(req.params.talk)); return { talk: talkForPage(r.talk), notes: await page(sb, u, show, r.notes), ...(r.left.length ? { left: r.left } : {}) }; });

  // the film's own editing room, and shots filmed again (studio-show-film.ts)
  const film = async (x: In) => { const { readEpisode } = await import("./studio-anime-order.js"); return readEpisode(x.sb, x.u, x.show, x.req.params.film); };
  const deps = async (x: In) => ({ ...o.d(), env, log, plans: (await import("./studio.js")).PLANS, admin: await admin(x.req, x.sb, env) });
  route("get", "/episodes/:film/edit", "film as edited", async (x) => ({ edit: await (await import("./studio-show-film.js")).editedFilm(x.sb, x.u, x.show, await film(x)) }));
  route("post", "/episodes/:film/edit", "film edit", async (x) => (await import("./studio-show-film.js")).openFilm(x.sb, x.u, x.show, await film(x), { ...o.d(), env, log }));
  route("post", "/episodes/:film/refilm/plan", "refilm plan", async (x) => (await import("./studio-show-film.js")).planRefilm(x.sb, x.u, x.show, await film(x), x.req.body ?? {}, await deps(x)));
  route("post", "/episodes/:film/refilm", "refilm", async (x) => {
    const r = await (await import("./studio-show-film.js")).refilm(x.sb, x.u, x.show, await film(x), x.req.body ?? {}, await deps(x));
    x.res.status(202); return { project: await (await import("./studio-studios.js")).projectView(x.sb, r.project, { env, log }), job_id: r.job_id, ...(r.note ? { note: (await page(x.sb, x.u, x.show, [r.note]))[0] } : {}) };
  });
}
