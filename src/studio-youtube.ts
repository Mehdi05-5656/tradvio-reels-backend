// Clone8 Studio: YouTube videos and Shorts as sources. The metadata service has no file download for YouTube, so the
// file itself comes through yt-dlp: a standalone build fetched once onto the instance (no Python needed), kept in the
// temp directory, and run with a size and length cap. YouTube sometimes refuses cloud addresses ("confirm you're not a
// bot"); that becomes a plain failure the person can act on (upload the file), never a hang or a retry storm.
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { ytdlpTemps } from "./ytdlp-temps.js";
import { access, chmod, mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { arch, platform, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { freshProxySession, withFfmpegProxy } from "./studio-proxy-relay.js";
import { niceFor } from "./studio-capacity.js";

/** yt-dlp (and the ffmpeg it starts) below the cutter on Linux (niceFor: 15 outside the cutter): downloads and sound
 *  fetches never take the CPU from a cut in progress (Dec 3 2026). */
const lowSpawn: typeof spawn = ((bin: string, args: readonly string[], opts: any) => {
  const own = ownTemp(), o = own ? { ...opts, env: { ...(opts?.env ?? process.env), TMPDIR: own } } : opts;
  const child = process.platform === "linux" ? spawn("nice", ["-n", String(niceFor()), bin, ...args], o) : spawn(bin, args, o);
  if (own) { const clear = () => void rm(own, { recursive: true, force: true }).catch(() => undefined).finally(() => ytdlpTemps.delete(own)); child.once("close", clear); child.once("error", clear); }
  return child;
}) as any;
/** A temp folder of its own for one yt-dlp process, removed when it ends (Dec 25 2026). The standalone build unpacks
 *  itself there on every start (73 MB, measured) and clears it when it ends by itself, but a killed one (a try past its
 *  time, a run that stopped) leaves it: during the Christmas surge that was filling Render's 2 GB temp folder. */
function ownTemp(): string | null { try { const d = mkdtempSync(join(tmpdir(), "ytdlp-")); ytdlpTemps.add(d); return d; } catch { return null; } }

export const YT_DLP_RELEASE = "https://github.com/yt-dlp/yt-dlp/releases/latest/download";
export type DownloadOpts = { maxBytes: number; maxSeconds: number; timeoutMs?: number; fetch?: typeof fetch; env?: Record<string, string | undefined> };
export class LinkError extends Error { constructor(public code: "link_blocked" | "link_no_media" | "link_too_large" | "link_too_long" | "link_fetch_failed" | "link_stopped", message: string,
  /** YouTube says the video itself is gone for everybody (private, removed, members only): no other try can bring it back.
   *  "Video unavailable" alone is not that: it can be this address or this country. */ public gone = false) { super(message); } }

/** The file name of the standalone build for this machine. */
export function ytDlpAsset(os = platform(), cpu = arch()): string {
  if (os === "darwin") return "yt-dlp_macos";
  if (os === "linux") return cpu === "arm64" ? "yt-dlp_linux_aarch64" : "yt-dlp_linux";
  return "yt-dlp";
}

let ready: Promise<string> | null = null;
/** The path of a runnable yt-dlp: YT_DLP_PATH if set, else a copy downloaded once into the temp directory. */
export function ensureYtDlp(deps: { fetch?: typeof fetch; env?: Record<string, string | undefined> } = {}): Promise<string> {
  const env = deps.env ?? process.env;
  if (env.YT_DLP_PATH) return Promise.resolve(env.YT_DLP_PATH);
  if (!ready) ready = (async () => {
    const dir = join(tmpdir(), "clone8-bin"), bin = join(dir, "yt-dlp");
    try { await access(bin); return bin; } catch { /* not there yet */ }
    await mkdir(dir, { recursive: true });
    const r = await (deps.fetch ?? fetch)(`${YT_DLP_RELEASE}/${ytDlpAsset()}`, { redirect: "follow", signal: AbortSignal.timeout(120_000) });
    if (!r.ok) throw new LinkError("link_fetch_failed", `the downloader could not be fetched (${r.status})`);
    const tmp = `${bin}.${process.pid}.part`;
    await writeFile(tmp, Buffer.from(await r.arrayBuffer()));
    await chmod(tmp, 0o755);
    await rename(tmp, bin);
    return bin;
  })().catch((e) => { ready = null; throw e; });
  return ready;
}
export const resetYtDlp = () => { ready = null; };

/** What yt-dlp's complaint means for the person. */
export function classifyYtDlpError(stderr: string): LinkError {
  const s = stderr.toLowerCase();
  if (/sign in to confirm|not a bot|captcha|http error 429|too many requests/.test(s)) return new LinkError("link_blocked", "YouTube refused the download from our servers; upload the file instead");
  if (/file is larger than max-filesize|max-filesize/.test(s)) return new LinkError("link_too_large", "That video is over 512 MB");
  if (/does not pass filter|duration/.test(s) && /filter/.test(s)) return new LinkError("link_too_long", "That video is longer than the limit");
  if (/private video|this video is private|has been removed|removed by the uploader|account associated with this video has been terminated|members-only/.test(s)) return new LinkError("link_no_media", "That video cannot be fetched (private, removed, live or age-restricted)", true);
  if (/private video|video unavailable|this video is not available|removed|members-only|age-restricted|sign in to confirm your age|premieres in|is live|live event/.test(s)) return new LinkError("link_no_media", "That video cannot be fetched (private, removed, live or age-restricted)");
  if (/unsupported url|is not a valid url|no video formats found/.test(s)) return new LinkError("link_no_media", "No video was found at that link");
  return new LinkError("link_fetch_failed", `The video could not be downloaded: ${stderr.replace(/\s+/g, " ").trim().slice(-200)}`);
}

/** Kills a yt-dlp started in its own process group, and everything it started (ffmpeg); the process alone if that fails. */
export function killTree(child: { pid?: number; kill: (s?: NodeJS.Signals) => boolean }) {
  try { if (child.pid) { process.kill(-child.pid, "SIGKILL"); return; } } catch { /* already gone, or no group */ }
  try { child.kill("SIGKILL"); } catch { /* gone */ }
}
/** yt-dlp runs in their own process groups, so they no longer end with the server: every one still running is killed
 *  when the server exits (a deploy, after the graceful stop has handed the jobs back). */
const liveGroups = new Set<{ pid?: number; kill: (s?: NodeJS.Signals) => boolean }>();
let exitHook = false;
function track(child: ReturnType<typeof spawn>) {
  liveGroups.add(child); child.once("close", () => liveGroups.delete(child));
  if (!exitHook) { exitHook = true; process.once("exit", () => { for (const c of liveGroups) killTree(c); }); }
  return child;
}

/** yt-dlp's arguments: best MP4 up to 1080p with sound, merged with ffmpeg, capped in size and length, no playlists.
 *  Node serves as the JavaScript runtime YouTube's challenges need (the official build carries the solver scripts).
 *  STUDIO_YT_PROXY (an http(s):// or socks5:// URL, ideally residential) and a cookies file are passed when given. */
export function ytDlpArgs(url: string, target: string, o: { maxBytes: number; maxSeconds: number; proxy?: string | null; cookies?: string | null; node?: string | null }): string[] {
  return [
    "--no-playlist", "--no-warnings", "--no-progress", "--no-cache-dir", "--quiet",
    "--force-ipv4", "--socket-timeout", "30", "--retries", "2",
    ...(o.node === null ? [] : ["--no-js-runtimes", "--js-runtimes", `node:${o.node ?? process.execPath}`]),
    ...(o.proxy ? ["--proxy", o.proxy] : []),
    ...(o.cookies ? ["--cookies", o.cookies] : []),
    "--max-filesize", String(o.maxBytes),
    "--match-filter", `duration <= ${Math.floor(o.maxSeconds)}`,
    "-f", "bv*[ext=mp4][height<=1080]+ba[ext=m4a]/b[ext=mp4][height<=1080]/b[height<=1080]/b",
    "--merge-output-format", "mp4",
    "-o", target,
    url,
  ];
}

/** The cookies file for YouTube, when STUDIO_YT_COOKIES (base64 of a Netscape cookies file) is set; written once. */
async function cookiesFile(env: Record<string, string | undefined>): Promise<string | null> {
  const b64 = env.STUDIO_YT_COOKIES; if (!b64) return null;
  const dir = join(tmpdir(), "clone8-bin"), file = join(dir, "yt-cookies.txt");
  await mkdir(dir, { recursive: true });
  await writeFile(file, Buffer.from(b64, "base64"), { mode: 0o600 });
  return file;
}

/** Downloads a YouTube video or Short to `target` (an .mp4 path). Resolves with the title yt-dlp saw. */
export async function downloadYouTube(url: string, target: string, o: DownloadOpts): Promise<{ title: string | null }> {
  const bin = await ensureYtDlp(o);
  const env = o.env ?? process.env;
  const args = [...ytDlpArgs(url, target, { ...o, proxy: youtubeProxy(env).proxy, cookies: await cookiesFile(env) }), "--print", "after_move:title"];
  const out = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = track(lowSpawn(bin, args, { stdio: ["ignore", "pipe", "pipe"], detached: true }));
    let stdout = "", stderr = "", killed = false;
    const timer = setTimeout(() => { killed = true; killTree(child); }, o.timeoutMs ?? 600_000);
    child.stdout.on("data", (b) => { stdout += b.toString(); if (stdout.length > 65536) stdout = stdout.slice(-65536); });
    child.stderr.on("data", (b) => { stderr += b.toString(); if (stderr.length > 65536) stderr = stderr.slice(-65536); });
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => { clearTimeout(timer); if (killed) reject(new LinkError("link_fetch_failed", "The download took too long")); else resolve({ code, stdout, stderr }); });
  });
  if (out.code !== 0) throw classifyYtDlpError(out.stderr || out.stdout);
  try { await access(target); } catch { throw classifyYtDlpError(out.stderr || "no file was written"); }
  const title = out.stdout.split("\n").map((s) => s.trim()).filter(Boolean).pop() ?? null;
  return { title: title && title !== "NA" ? title : null };
}

/** The direct stream addresses of a YouTube video (1080p or less; VP9 preferred, it is about a third smaller than H.264
 *  at the same quality), without downloading anything. ffmpeg then reads only the stretches it cuts. The addresses are
 *  tied to the IP that asked (forced IPv4, the same proxy) and last about six hours. */
export type YouTubeStreams = { video: string; audio: string | null; width: number; height: number; fps: number | null; seconds: number | null; proxy: string | null };
export function streamArgs(url: string, o: { proxy?: string | null; cookies?: string | null; node?: string | null }): string[] {
  return [
    "--no-playlist", "--no-warnings", "--quiet", "--no-cache-dir", "--force-ipv4", "--socket-timeout", "30",
    ...(o.node === null ? [] : ["--no-js-runtimes", "--js-runtimes", `node:${o.node ?? process.execPath}`]),
    ...(o.proxy ? ["--proxy", o.proxy] : []),
    ...(o.cookies ? ["--cookies", o.cookies] : []),
    "-f", "bv*[height<=1080][vcodec^=vp09]+ba/bv*[height<=1080][vcodec^=avc1]+ba/b[height<=1080]",
    "--print", "dims:%(width)s|%(height)s|%(fps)s|%(duration)s",
    "--print", "urls",
    url,
  ];
}
export function parseStreams(stdout: string, proxy: string | null): YouTubeStreams {
  const lines = stdout.split("\n").map((s) => s.trim()).filter(Boolean);
  const dims = lines.find((l) => l.startsWith("dims:"))?.slice(5).split("|") ?? [];
  const urls = lines.filter((l) => /^https?:\/\//.test(l));
  if (!urls.length) throw new LinkError("link_no_media", "No video stream was found at that link");
  const n = (v: string | undefined) => { const x = Number(v); return Number.isFinite(x) && x > 0 ? x : null; };
  return { video: urls[0], audio: urls[1] ?? null, width: n(dims[0]) ?? 0, height: n(dims[1]) ?? 0, fps: n(dims[2]), seconds: n(dims[3]), proxy };
}
export async function youtubeStreams(url: string, o: { fetch?: typeof fetch; env?: Record<string, string | undefined>; timeoutMs?: number } = {}): Promise<YouTubeStreams> {
  const bin = await ensureYtDlp(o);
  const env = o.env ?? process.env;
  const proxy = youtubeProxy(env).proxy;
  const args = streamArgs(url, { proxy, cookies: await cookiesFile(env) });
  const out = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = track(lowSpawn(bin, args, { stdio: ["ignore", "pipe", "pipe"], detached: true }));
    let stdout = "", stderr = "", killed = false;
    const timer = setTimeout(() => { killed = true; killTree(child); }, o.timeoutMs ?? 120_000);
    child.stdout.on("data", (b) => { stdout += b.toString(); if (stdout.length > 65536) stdout = stdout.slice(-65536); });
    child.stderr.on("data", (b) => { stderr += b.toString(); if (stderr.length > 65536) stderr = stderr.slice(-65536); });
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => { clearTimeout(timer); if (killed) reject(new LinkError("link_fetch_failed", "YouTube took too long to answer")); else resolve({ code, stdout, stderr }); });
  });
  if (out.code !== 0) throw classifyYtDlpError(out.stderr || out.stdout);
  return parseStreams(out.stdout, proxy);
}

/** The proxy session this server uses for YouTube: STUDIO_YT_PROXY as set, until a call fails and its retry works on a
 *  fresh session (freshProxySession); from then on every call uses that one, so the rest of a run (and the next runs)
 *  do not each lose a try on the session that went bad. A restart goes back to the one set. */
let pinned: { base: string; proxy: string } | null = null;
export function youtubeProxy(env: Record<string, string | undefined>, fresh = false): { proxy: string | null; fresh: boolean } {
  const base = env.STUDIO_YT_PROXY || null;
  if (!base) return { proxy: null, fresh: false };
  if (fresh) return { proxy: freshProxySession(base), fresh: true };
  return { proxy: pinned && pinned.base === base ? pinned.proxy : base, fresh: false };
}
/** A fresh session worked: keep it. */
export function pinYoutubeProxy(env: Record<string, string | undefined>, proxy: string | null) {
  const base = env.STUDIO_YT_PROXY || null;
  if (!base || !proxy || proxy === base) return;
  if (!pinned || pinned.proxy !== proxy) console.log("[youtube] the proxy session was replaced (a fresh one worked after a failure)");
  pinned = { base, proxy };
}
/** Home connections that work, remembered (Dec 26 2026). YouTube's "Sign in to confirm you're not a bot" goes with the
 *  connection, not the video: of 14 fresh sessions tried that day with five customers' videos, 6 were refused and 8
 *  let through, each the same way both times, while every one of the videos opened from an ordinary home line. Until
 *  then one session was used for everything and every retry drew a new one blind (about 4 in 10 refused), forgetting
 *  the ones that had worked: with ~100 stretches an hour some lost every draw (17 given up on that day, 15 the day
 *  before). Now up to STUDIO_YT_SESSIONS (default 6) sessions share the work; those that have worked are taken first,
 *  retries too; a refused one is dropped and another tried at once (REFUSED_TRIES), before the slower retries of the
 *  callers. The proxy bills by the gigabyte: more sessions cost nothing. STUDIO_YT_SESSIONS=1 goes back to the old way. */
type Session = { base: string; proxy: string; busy: number; last: number; worked: boolean; strikes: number };
const pool: Session[] = [];
let turns = 0;
export const REFUSED_TRIES = 4;
export const youtubeSessions = (env: Record<string, string | undefined>) => { const n = Math.floor(Number(env.STUDIO_YT_SESSIONS)); return n >= 1 && n <= 40 ? n : 6; };
/** Runs one download on a session, moving to another at once when YouTube refuses it. */
export async function withYoutubeSession<T>(env: Record<string, string | undefined>, fresh: boolean, work: (proxy: string | null) => Promise<T>): Promise<T> {
  const base = env.STUDIO_YT_PROXY || null, size = youtubeSessions(env);
  // (no proxy, one session, or a login with none to change: as before)
  if (!base || size === 1 || freshProxySession(base) === base) {
    const c = youtubeProxy(env, fresh), out = await work(c.proxy);
    if (c.fresh) pinYoutubeProxy(env, c.proxy);
    return out;
  }
  for (let i = pool.length - 1; i >= 0; i--) if (pool[i].base !== base) pool.splice(i, 1); // (the setting changed)
  for (let n = 1; ; n++) {
    const known = pool.filter((x) => x.worked).sort((x, y) => x.busy - y.busy || x.last - y.last)[0];
    // a first try also fills the pool up to its size, so the work is not all on the first one that worked; a retry
    // wants one that is known to work
    let s = known && (fresh || n > 1 || pool.length >= size) ? known : undefined;
    if (!s) { s = { base, proxy: freshProxySession(base)!, busy: 0, last: 0, worked: false, strikes: 0 }; pool.push(s); }
    const mine = s; mine.busy++; mine.last = ++turns;
    const drop = () => { const at = pool.indexOf(mine); if (at >= 0) pool.splice(at, 1); };
    try {
      const out = await work(mine.proxy);
      mine.worked = true; mine.strikes = 0;
      if (pool.length > size) { const spare = pool.filter((x) => x.busy === 0 && x !== mine).sort((x, y) => x.last - y.last)[0]; if (spare) pool.splice(pool.indexOf(spare), 1); }
      return out;
    } catch (e: any) {
      // refused: out at once. Another failure may be the download's own: out if it has never worked, or at the second in a row.
      if (e?.code === "link_blocked") { drop(); if (n < REFUSED_TRIES) continue; }
      else if (e?.code === "link_fetch_failed") { if (!mine.worked || ++mine.strikes >= 2) drop(); }
      else if (!mine.worked) drop(); // (stopped before it said anything about the session)
      throw e;
    } finally { mine.busy--; }
  }
}
export const youtubePool = () => pool.map((s) => ({ proxy: s.proxy, busy: s.busy, worked: s.worked }));
/** For tests. */
export function resetYoutubeProxy() { pinned = null; pool.length = 0; turns = 0; }

/** yt-dlp run with our usual settings (proxy, cookies, Node for YouTube's challenges); its complaint becomes a LinkError. */
async function runYtDlp(args: string[], o: Parameters<typeof ytDlpOnce>[1]): Promise<string> {
  if (o.proxy !== undefined) return ytDlpOnce(args, o);
  // a retry asks the proxy for a different home connection (freshProxySession): the one that failed may be bad
  return withYoutubeSession(o.env ?? process.env, !!o.fresh, (proxy) => ytDlpOnce(args, { ...o, proxy }));
}
async function ytDlpOnce(args: string[], o: { fetch?: typeof fetch; env?: Record<string, string | undefined>; timeoutMs?: number; signal?: AbortSignal; proxy?: string | null; fresh?: boolean }): Promise<string> {
  const bin = await ensureYtDlp(o);
  const env = o.env ?? process.env;
  const cookies = await cookiesFile(env);
  const proxy = o.proxy ?? null;
  const full = [
    // not --quiet: when ffmpeg fails inside yt-dlp, its own words are the only clue, and --quiet swallows them
    "--no-playlist", "--no-warnings", "--no-progress", "--force-ipv4", "--socket-timeout", "30", "--retries", "3",
    "--no-js-runtimes", "--js-runtimes", `node:${process.execPath}`,
    ...(proxy ? ["--proxy", proxy] : []),
    ...(cookies ? ["--cookies", cookies] : []),
    ...args,
  ];
  const out = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    // its own process group, so a kill reaches the ffmpeg it starts too (killing yt-dlp alone left ffmpeg downloading
    // and holding the pipes: tries ran 4-20 minutes past their ceiling in the Nov 15 2026 stress test)
    const child = track(lowSpawn(bin, full, { stdio: ["ignore", "pipe", "pipe"], detached: true }));
    let stdout = "", stderr = "", killed = false, stopped = false, settled = false;
    const finish = (fn: () => void) => { if (settled) return; settled = true; clearTimeout(timer); o.signal?.removeEventListener("abort", stop); fn(); };
    const end = () => finish(() => stopped ? reject(new LinkError("link_stopped", "The download was stopped")) : reject(new LinkError("link_fetch_failed", "YouTube took too long to send the video")));
    // killed: settled when it closes, or 5 s later whatever is still holding on
    const kill = () => { killTree(child); setTimeout(end, 5_000).unref?.(); };
    const timer = setTimeout(() => { killed = true; kill(); }, o.timeoutMs ?? 8 * 60_000);
    // the run that asked for it is gone (its lease went to another attempt): stop paying for the download now
    const stop = () => { stopped = true; kill(); };
    if (o.signal?.aborted) stop(); else o.signal?.addEventListener("abort", stop, { once: true });
    child.stdout.on("data", (b) => { stdout += b.toString(); if (stdout.length > 65536) stdout = stdout.slice(-65536); });
    child.stderr.on("data", (b) => { stderr += b.toString(); if (stderr.length > 65536) stderr = stderr.slice(-65536); });
    child.on("error", (e) => finish(() => reject(e)));
    child.on("close", (code) => { if (stopped || killed) end(); else finish(() => resolve({ code, stdout, stderr })); });
  });
  if (out.code !== 0) {
    const said = redactProxy(`${out.stderr}\n${out.stdout}`).split("\n").filter((l) => l.trim() && !/^\[(download|youtube|info|hlsnative)\]/.test(l)).slice(-12).join(" | ");
    console.log(`[youtube] yt-dlp failed: ${said.slice(-900)}`);
    throw classifyYtDlpError(out.stderr || out.stdout);
  }
  return out.stdout;
}
/** Any proxy address with a password in a line of text, the password blanked. */
export const redactProxy = (text: string) => text.replace(/(\w+:\/\/)[^\s:@/]+:[^\s@/]+@/g, "$1***:***@");
/** What the server's ffmpeg is and whether it opens https addresses (Clips reads signed upload links and YouTube through it). */
export async function ffmpegReport(): Promise<string> {
  const run = (args: string[]) => new Promise<string>((resolve) => { const c = spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "pipe"] }); let o = ""; c.stdout.on("data", (b) => { o += b; }); c.stderr.on("data", (b) => { o += b; }); c.on("error", () => resolve("missing")); c.on("close", () => resolve(o)); });
  const version = (await run(["-hide_banner", "-version"])).split("\n")[0]?.slice(0, 120) ?? "?";
  const protocols = await run(["-hide_banner", "-protocols"]);
  const has = (p: string) => new RegExp(`^\\s*${p}\\s*$`, "m").test(protocols.split("Output:")[0] ?? "");
  // Captions render through libass (the "ass" filter); without it every captions job would fail at the render
  const filters = await run(["-hide_banner", "-filters"]);
  const ass = /^\s*\S+\s+ass\s/m.test(filters);
  return `${version}; https ${has("https") ? "yes" : "NO"}, tls ${has("tls") ? "yes" : "NO"}, httpproxy ${has("httpproxy") ? "yes" : "NO"}, libass ${ass ? "yes" : "NO (captions cannot render)"}, libdav1d ${(await dav1dReady()) ? "yes" : "NO (AV1 stretches stay off)"}`;
}
/** One stretch of a YouTube video, cut exactly (keyframes forced at the cuts) to an H.264 + AAC MP4 at up to 1080 lines.
 *  yt-dlp fetches it itself: YouTube refuses its stream addresses when another program asks for them (seen Oct 31 2026:
 *  every external ffmpeg read got 403 while yt-dlp's own section download worked from the same address). */
export async function youtubeSection(url: string, start: number, end: number, target: string, o: { fetch?: typeof fetch; env?: Record<string, string | undefined> } = {}): Promise<void> {
  await runYtDlp([
    "-f", "bv*[height<=1080]+ba/b[height<=1080]/b",
    "--download-sections", `*${start.toFixed(2)}-${end.toFixed(2)}`, "--force-keyframes-at-cuts",
    "--downloader-args", "ffmpeg_o:-c:v libx264 -preset ultrafast -crf 16 -pix_fmt yuv420p -c:a aac -b:a 192k -ac 2",
    "--merge-output-format", "mp4", "-o", target, url,
  ], { ...o, timeoutMs: 8 * 60_000 });
  try { await access(target); } catch { throw new LinkError("link_fetch_failed", "The stretch of the video could not be fetched"); }
}
/** The format list for a whole-video download: at most `h` lines and 30 fps (a 1080p60 vlog came down at 338 kB/s and
 *  cut twice as slowly, Nov 1 2026), never AV1 (slow to decode here), with the ~70 kb/s Opus sound when there is one.
 *  `language`: a dubbed track to prefer (YouTube's auto-dubs), else the video's own original track (see downloadSort). */
/** The sound track the whole download takes: a dubbed track when asked for, else small Opus (sorted to the original). */
export const soundFormat = (language?: string | null) => {
  const lang = language && /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(language) ? language : null;
  return lang ? `ba[language^=${lang}][acodec=opus]/ba[language^=${lang}]/ba[acodec=opus][abr<=100]/ba` : "ba[acodec=opus][abr<=100]/ba";
};
export const downloadFormat = (h: number, language?: string | null) => {
  const audio = soundFormat(language);
  return `bv*[height<=${h}][fps<=30][vcodec!^=av01]+${audio}/bv*[height<=${h}][vcodec!^=av01]+${audio}/b[height<=${h}]/b`;
};
/** How yt-dlp ranks what matches: the original audio track first (lang = YouTube's own default track, never an
 *  auto-dub: a German dub was picked once), then the size wanted, then the smaller file. */
export const downloadSort = (h: number) => `lang,res:${h},fps:30,+size,+br`;
/** The whole video, downloaded by yt-dlp's own downloader (no ffmpeg reading YouTube: through the proxy on Render every
 *  ffmpeg read of a YouTube address got 403, Oct 31 2026); at most `maxHeight` lines (1080, or 720 for long videos). */
export async function youtubeDownload(url: string, target: string, o: { fetch?: typeof fetch; env?: Record<string, string | undefined>; maxHeight?: number; language?: string | null; signal?: AbortSignal; fresh?: boolean } = {}): Promise<void> {
  const h = o.maxHeight ?? 1080;
  await runYtDlp([
    "-f", downloadFormat(h, o.language), "-S", downloadSort(h),
    "--merge-output-format", "mp4", "--concurrent-fragments", "4", "-o", target, url,
  ], { ...o, timeoutMs: 40 * 60_000 });
  try { await access(target); } catch { throw new LinkError("link_fetch_failed", "The video could not be downloaded"); }
}
/** The sound of a YouTube video (for speech-to-text when it has no captions), fetched by yt-dlp. */
export async function youtubeAudio(url: string, target: string, o: { fetch?: typeof fetch; env?: Record<string, string | undefined> } = {}): Promise<void> {
  await runYtDlp(["-f", "ba[abr<=96]/ba/b", "-o", target, url], { ...o, timeoutMs: 20 * 60_000 });
  try { await access(target); } catch { throw new LinkError("link_fetch_failed", "The sound of the video could not be fetched"); }
}

/** A video's listing (title, channel, length, chapters, most-replayed heat) read by yt-dlp itself through our proxy,
 *  nothing downloaded: the stand-in when ScrapeCreators cannot answer (its credits ran out on Nov 16 2026 and every
 *  pasted link failed for 8 hours with "listing could not be read (402)"). One fresh-session retry. Only the fields
 *  Clips uses are printed (the full -J listing is hundreds of kB, past what runYtDlp keeps). */
export const INFO_FIELDS = "%(.{id,title,channel,uploader,description,duration,thumbnail,chapters,heatmap,live_status})j";
export async function youtubeInfo(url: string, o: { fetch?: typeof fetch; env?: Record<string, string | undefined>; timeoutMs?: number } = {}): Promise<Record<string, any>> {
  const once = (fresh: boolean) => runYtDlp(["--skip-download", "--ignore-no-formats-error", "--print", INFO_FIELDS, url], { ...o, fresh, timeoutMs: o.timeoutMs ?? 60_000 });
  let out: string;
  try { out = await once(false); } catch (e: any) {
    if (e instanceof LinkError && e.code === "link_no_media") throw e;
    out = await once(true);
  }
  const line = out.split("\n").map((s) => s.trim()).filter((s) => s.startsWith("{")).pop();
  try { if (line) return JSON.parse(line); } catch { /* below */ }
  throw new LinkError("link_fetch_failed", "YouTube's listing could not be read");
}

// ---------------------------------------------------------------------------------------------------
// Clips without the whole video (STUDIO_CLIPS_LEAN, Nov 15 2026): the sound alone to hear and choose the moments, then
// only the stretches that become clips. The proxy bills by the gigabyte and the whole video was ~78 % of a run's cost.
// ---------------------------------------------------------------------------------------------------
/** The sound of a YouTube video for Clips: heard for speech-to-text and laid under every clip. `target` has no
 *  extension; resolves with the file written (.webm or .m4a). */
export async function youtubeSound(url: string, target: string, o: { fetch?: typeof fetch; env?: Record<string, string | undefined>; language?: string | null; signal?: AbortSignal; fresh?: boolean;
  /** a long video's sound (studio-clips-long.ts): more time, and a size it may not pass (the server's temp disk) */ timeoutMs?: number; maxBytes?: number } = {}): Promise<string> {
  const said = await runYtDlp(["-f", soundFormat(o.language), "-S", "lang,+size,+br", ...(o.maxBytes ? ["--max-filesize", String(Math.round(o.maxBytes))] : []), "-o", `${target}.%(ext)s`, url], { ...o, timeoutMs: o.timeoutMs ?? 20 * 60_000 });
  // (yt-dlp skips a file over --max-filesize and still exits 0: said so, not retried as a failed fetch)
  if (/larger than max-filesize/i.test(said)) throw new LinkError("link_too_large", "The video's sound is larger than we can read at once");
  for (const ext of ["webm", "m4a", "opus", "mp4", "mp3"]) { try { await access(`${target}.${ext}`); return `${target}.${ext}`; } catch { /* next */ } }
  throw new LinkError("link_fetch_failed", "The sound of the video could not be fetched");
}
/** The picture track for stretches: the whole download's choice (at most `h` lines, 30 fps first, never AV1), or with
 *  `sharp` the most lines up to `h` at any frame rate (a 60 fps video's 1080 lines instead of its 720 at 30 fps; clips
 *  render at 30 either way). Only the stretches come down, so the bigger track costs little. */
export const stretchFormat = (h: number, sharp: boolean, av1 = false) => (av1 ? `${av1Format(h, sharp)}/` : "") + (sharp
  ? `bv*[height<=${h}][vcodec!^=av01]`
  : `bv*[height<=${h}][fps<=30][vcodec!^=av01]/bv*[height<=${h}][vcodec!^=av01]`);
/** AV1 first (STUDIO_CLIPS_AV1, Dec 3 2026): YouTube's AV1 track of the same picture is ~20-35 % fewer bytes through the
 *  proxy at the same or better quality (measured on customers' videos), and libdav1d decodes it. Taken only at the full
 *  height asked (720, or 1080 for HD): a video whose AV1 stops lower keeps today's track, never a smaller picture. With
 *  `sharp` any frame rate (as today's sharp choice); otherwise 30 fps first. Falls through to today's choice. */
export const av1Format = (h: number, sharp: boolean) => sharp
  ? `bv*[height=${h}][vcodec^=av01]`
  : `bv*[height=${h}][fps<=30][vcodec^=av01]/bv*[height=${h}][vcodec^=av01]`;
let dav1d: Promise<boolean> | null = null;
/** Whether the server's ffmpeg has libdav1d (ffmpeg 5.1's own "av1" decoder needs a hardware accelerator: without
 *  libdav1d an AV1 stretch could not be cut). Asked once per process. */
export function dav1dReady(run: () => Promise<string> = () => new Promise<string>((resolve) => { const c = spawn("ffmpeg", ["-hide_banner", "-decoders"], { stdio: ["ignore", "pipe", "pipe"] }); let o = ""; c.stdout.on("data", (b) => { o += b; }); c.on("error", () => resolve("")); c.on("close", () => resolve(o)); })): Promise<boolean> {
  return (dav1d ??= run().then((o) => /^\s*V\S*\s+libdav1d\s/m.test(o), () => false));
}
export const resetDav1dForTests = () => { dav1d = null; };
export const stretchSort = (h: number, sharp: boolean) => (sharp ? `res:${h},+size` : `res:${h},fps:30,+size`);
/** ffmpeg's limit on a read or write that gets nothing back (microseconds). Without it ffmpeg waits forever on a tunnel
 *  that went silent: the first live lean run sat 8 minutes on one stretch (Nov 15 2026). */
export const STRETCH_STALL_US = 30_000_000;
/** The most one stretch may take: 3 minutes, or 4 s per second of stretch for long clips (a 40 s stretch took 47-68 s
 *  through the real proxy, page read included, Nov 15 2026); then the next try, on a fresh session. */
export const STRETCH_TIMEOUT_MS = 3 * 60_000;
export const stretchTimeoutMs = (seconds: number) => Math.max(STRETCH_TIMEOUT_MS, Math.ceil(seconds) * 4_000);
/** One stretch of the picture (no sound), copied as YouTube sends it from the keyframe before `start`, with the video's
 *  own timestamps kept (-copyts): the file starts at that keyframe's time, which `t0` reports, so a cut seeks exactly.
 *  yt-dlp fetches it itself (only its download-stage addresses are accepted: the ones it prints without downloading
 *  were refused with 403, even locally, Nov 15 2026). */
/** Clip stretches fetched at once on this server (STUDIO_YT_STRETCH_SLOTS, default 4); the rest wait their turn, first
 *  come first served. Every yt-dlp unpacks its own 73 MB into the temp folder while it works, and each run asks for four
 *  stretches at once: three runs reaching their stretches together (Dec 25 2026, 14:27 PT) put ~880 MB there, the folder
 *  hit 90 % and the guard stopped a run on its last clip. Only stretches wait: a run's sound and a pasted link never do.
 *  A try's time limit starts with its turn, not while it waits. */
export const stretchSlots = (env: Record<string, string | undefined>) => { const n = Math.floor(Number(env.STUDIO_YT_STRETCH_SLOTS)); return n >= 1 && n <= 32 ? n : 4; };
let stretchesGoing = 0;
const stretchLine: Array<() => void> = [];
export async function stretchTurn<T>(env: Record<string, string | undefined>, signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
  const stopped = () => new LinkError("link_stopped", "The download was stopped");
  if (signal?.aborted) throw stopped();
  if (stretchesGoing < stretchSlots(env)) stretchesGoing++;
  else await new Promise<void>((resolve, reject) => {
    // (whoever finishes hands its place straight to the next in line, so the count does not change)
    const go = () => { signal?.removeEventListener("abort", quit); resolve(); };
    const quit = () => { const i = stretchLine.indexOf(go); if (i >= 0) { stretchLine.splice(i, 1); reject(stopped()); } };
    stretchLine.push(go); signal?.addEventListener("abort", quit, { once: true });
  });
  try { return await work(); }
  finally { const next = stretchLine.shift(); if (next) next(); else stretchesGoing--; }
}

/** What a fetched stretch must be before a clip is cut from it: it starts at (or just before) the asked start, it has a
 *  picture, and it runs to the asked end. Nov 23 2026 (run ff37f63e): a stretch came back with no picture track (5.7 MB),
 *  passed the start check, and the clip failed at the cut (crop 2x2) and was lost; now it is refused and fetched again.
 *  Returns why it is not usable, or null. */
export function stretchProblem(info: { start: number | null; w: number; h: number; seconds: number } | null, start: number, end: number): string | null {
  if (!info) return "the stretch could not be read";
  const t0 = info.start;
  if (t0 == null || !(t0 <= start + 0.05) || t0 < start - 30) return `the stretch does not start where it should (${t0} for ${start.toFixed(2)})`;
  if (!(info.w > 0 && info.h > 0)) return "the stretch has no picture";
  // the file runs from t0 for `seconds`; it must reach the clip's end (the stretch asks a second past it, so 0.5 s slack)
  if (!(t0 + info.seconds >= end - 1.5)) return `the stretch stops short (${(t0 + info.seconds).toFixed(2)} for ${end.toFixed(2)})`;
  return null;
}
export async function youtubeStretch(url: string, start: number, end: number, target: string, o: { fetch?: typeof fetch; env?: Record<string, string | undefined>; maxHeight?: number; sharp?: boolean; av1?: boolean; signal?: AbortSignal; fresh?: boolean; probe: (file: string) => Promise<{ start: number | null; w: number; h: number; seconds: number } | null> }): Promise<{ file: string; t0: number; av1?: boolean }> {
  const h = o.maxHeight ?? 1080, sharp = !!o.sharp;
  // ffmpeg fetches the stretch and only uses an http:// proxy: an https:// one goes through the local relay
  // (studio-proxy-relay.ts), or YouTube sees our server's own address and refuses it (403 on Render, Nov 15 2026).
  // yt-dlp itself goes through the same relay, so the address YouTube signs its stream links for is the one ffmpeg uses.
  const env = o.env ?? process.env;
  // nothing left from an earlier try (a part file or another format's file) can be taken for this try's stretch
  const exts = ["webm", "mp4", "mkv"];
  await Promise.all(exts.flatMap((x) => [`${target}.${x}`, `${target}.${x}.part`]).map((f) => rm(f, { force: true })));
  // (the session and its relay are taken when the turn comes, not while waiting for it, and held until yt-dlp ends)
  return stretchTurn(env, o.signal, () => withYoutubeSession(env, !!o.fresh, (via) => withFfmpegProxy(via, async (proxy) => {
  const said = await runYtDlp(["-f", stretchFormat(h, sharp, !!o.av1), "-S", stretchSort(h, sharp), "--downloader-args", `ffmpeg_i:-copyts -rw_timeout ${STRETCH_STALL_US}`,
    "--download-sections", `*${Math.max(0, start).toFixed(2)}-${end.toFixed(2)}`, "--print", "after_move:%(format_id)s %(vcodec)s %(protocol)s %(ext)s",
    "-o", `${target}.%(ext)s`, url], { ...o, proxy, timeoutMs: stretchTimeoutMs(end - Math.max(0, start)) });
  const format = said.trim().split("\n").pop()?.slice(0, 60) ?? "?";
  for (const ext of exts) {
    const file = `${target}.${ext}`;
    try { await access(file); } catch { continue; }
    const info = await o.probe(file).catch(() => null);
    // (Nov 15 2026 on Render: two stretches came back starting at 2.72 s instead of ~521 and ~1081; Nov 23 2026 one came
    //  back with no picture: each is refused here and fetched again; the format is in the message so it can be traced)
    const bad = stretchProblem(info, Math.max(0, start), end);
    if (bad) { await rm(file, { force: true }).catch(() => undefined); throw new LinkError("link_fetch_failed", `${bad}; format ${format}`); }
    return { file, t0: info!.start!, av1: /\bav01/.test(format) };
  }
  throw new LinkError("link_fetch_failed", "The stretch of the video could not be fetched");
  })));
}

/** Which caption tracks to ask for, in order, one at a time: the video's own language's automatic track ("<lang>-orig",
 *  a time on every word), then that language (automatic or written), then English. Dec 3 2026: asking for
 *  ".*-orig,en.*" in one go downloaded every matching track (a dubbed video lists one "-orig" per dubbed language, plus
 *  English translations: 12+ files), and YouTube answered 429 Too Many Requests on every try (three owner test runs
 *  failed at "Reading the captions"). Only a video whose language YouTube does not say falls back to any "-orig". */
export function captionsAsks(language: string | null | undefined): Array<{ langs: string; auto: boolean; written: boolean }> {
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const l = language && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(language) ? language : null;
  const asks: Array<{ langs: string; auto: boolean; written: boolean }> = [];
  // ("en-US" is asked as itself, then as "en")
  for (const x of l ? [...new Set([l, l.split("-")[0]])] : []) asks.push({ langs: `^${esc(x)}-orig$`, auto: true, written: false }, { langs: `^${esc(x)}$`, auto: true, written: true });
  if (l?.split("-")[0] !== "en") asks.push({ langs: "^en-orig$", auto: true, written: false }, { langs: "^en$", auto: true, written: true });
  if (!l) asks.push({ langs: ".*-orig", auto: true, written: false });
  return asks;
}
/** YouTube's own captions of a video (json3), for a long Clips run's cheap scan (studio-clips-long.ts): the video's
 *  language first (a listing call, nothing downloaded), then one track per call in captionsAsks' order until one comes
 *  down. ~1 MB an hour of video. Resolves with the file written, or null when the video has none. */
export async function youtubeCaptions(url: string, target: string, o: { fetch?: typeof fetch; env?: Record<string, string | undefined>; signal?: AbortSignal; fresh?: boolean; /** the video's length: the ceiling grows with it */ seconds?: number } = {}): Promise<string | null> {
  const listed = await runYtDlp(["--skip-download", "--ignore-no-formats-error", "--print", "%(language)s", url], { ...o, timeoutMs: 60_000 });
  const language = listed.split("\n").map((x) => x.trim()).filter(Boolean).pop() ?? null;
  const found = async () => (await readdir(dirname(target)).catch(() => [] as string[])).filter((n) => n.startsWith(`${basename(target)}.`) && n.endsWith(".json3"));
  for (const ask of captionsAsks(language === "NA" ? null : language)) {
    // (a 24-hour video's captions are ~28 MB; through a slow proxy, 4 minutes was too little: live test Dec 3 2026)
    await runYtDlp(["--skip-download", ...(ask.auto ? ["--write-auto-subs"] : []), ...(ask.written ? ["--write-subs"] : []), "--sub-langs", ask.langs, "--sub-format", "json3", "-o", target, url],
      { ...o, timeoutMs: 4 * 60_000 + Math.ceil((o.seconds ?? 0) / 3600) * 30_000 });
    const names = await found();
    const pick = names.find((n) => /-orig\.json3$/.test(n)) ?? names[0];
    if (pick) return join(dirname(target), pick);
  }
  return null;
}
/** A stretch of a video's sound alone, as a stretch of the picture is fetched (yt-dlp through the relay, from just before
 *  `start`, the video's own timestamps kept): a long run hears only its candidate moments, and cuts their sound from it.
 *  Checked like a stretch (starts in time, has sound, reaches the end); resolves with the file and the time it starts at. */
export async function youtubeSoundSection(url: string, start: number, end: number, target: string, o: { fetch?: typeof fetch; env?: Record<string, string | undefined>; signal?: AbortSignal; fresh?: boolean; probe: (file: string) => Promise<{ start: number | null; seconds: number; audio: boolean } | null> }): Promise<{ file: string; t0: number }> {
  const env = o.env ?? process.env;
  return withYoutubeSession(env, !!o.fresh, (via) => withFfmpegProxy(via, async (proxy) => {
  const exts = ["webm", "m4a", "mp4", "opus"];
  await Promise.all(exts.flatMap((x) => [`${target}.${x}`, `${target}.${x}.part`]).map((f) => rm(f, { force: true })));
  // (measured Dec 3 2026: 3 minutes of sound in 147 s; 2 s a second of sound, at least 3 minutes, before the next try)
  await runYtDlp(["-f", soundFormat(null), "-S", "+size,+br", "--downloader-args", `ffmpeg_i:-copyts -rw_timeout ${STRETCH_STALL_US}`,
    "--download-sections", `*${Math.max(0, start).toFixed(2)}-${end.toFixed(2)}`, "-o", `${target}.%(ext)s`, url], { ...o, proxy, timeoutMs: Math.max(STRETCH_TIMEOUT_MS, Math.ceil(end - Math.max(0, start)) * 2_000) });
  for (const ext of exts) {
    const file = `${target}.${ext}`;
    try { await access(file); } catch { continue; }
    const info = await o.probe(file).catch(() => null);
    const t0 = info?.start;
    const bad = !info ? "the sound could not be read" : !info.audio ? "no sound came" : t0 == null || !(t0 <= Math.max(0, start) + 0.05) || t0 < start - 30 ? `the sound does not start where it should (${t0} for ${start.toFixed(2)})` : !(t0 + info.seconds >= end - 1.5) ? `the sound stops short (${(t0 + info.seconds).toFixed(2)} for ${end.toFixed(2)})` : null;
    if (bad) { await rm(file, { force: true }).catch(() => undefined); throw new LinkError("link_fetch_failed", bad); }
    return { file, t0: t0! };
  }
  throw new LinkError("link_fetch_failed", "The stretch of sound could not be fetched");
  }));
}

/** The 11-character video id, for a clean name when there is no title. */
export function youtubeId(url: string): string | null {
  try {
    const u = new URL(url); const h = u.hostname.toLowerCase();
    if (/(^|\.)youtu\.be$/.test(h)) return u.pathname.split("/")[1]?.slice(0, 11) || null;
    const m = u.pathname.match(/\/(?:shorts|embed|live|v)\/([A-Za-z0-9_-]{11})/); if (m) return m[1];
    const v = u.searchParams.get("v"); return v && /^[A-Za-z0-9_-]{11}$/.test(v) ? v : null;
  } catch { return null; }
}
