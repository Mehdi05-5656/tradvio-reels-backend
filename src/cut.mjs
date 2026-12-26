import { spawn } from "node:child_process";
import { mkdtemp, rm, stat, writeFile, readFile, statfs, open } from "node:fs/promises";
import { join } from "node:path"; import { tmpdir } from "node:os"; import { randomBytes } from "node:crypto";
const run = (bin, args) => new Promise((ok, no) => {
  const c = spawn("bash", ["-c", 'TIMEFORMAT="CPU %U %S"; time "$@"', "x", bin, ...args], { stdio: ["ignore", "ignore", "pipe"] });
  let e = ""; c.stderr.on("data", (b) => { e += b; }); c.on("error", no);
  c.on("close", (code) => { const m = e.match(/CPU ([\d.]+) ([\d.]+)\s*$/); if (code) no(new Error(`${bin} ${code}: ${e.slice(-400)}`)); else ok({ err: e, cpu: m ? +m[1] + +m[2] : NaN }); });
});
const cg = async (f) => { try { return (await readFile("/sys/fs/cgroup/" + f, "utf8")).trim(); } catch { return null; } };
// the same steps and options as cutClip() in the backend (src/studio-clips.ts at 608a1d9); the vision call in between is left out
export async function cutOne({ n, src, start, seconds, hd }) {
  const t0 = Date.now(), dir = await mkdtemp(join(tmpdir(), "cut-")), steps = {}; let cpu = 0;
  const step = async (name, bin, args) => { const t = Date.now(), r = await run(bin, args); steps[name] = (steps[name] ?? 0) + (Date.now() - t) / 1000; cpu += r.cpu; return r; };
  try {
    const h = hd ? 1080 : 720, W = hd ? 1080 : 720, H = hd ? 1920 : 1280, w = hd ? 1920 : 1280, cw = Math.round((h * 9 / 16) / 2) * 2, max = w - cw;
    const input = new URL(`../media/s${src}_${h}.mp4`, import.meta.url).pathname, mezz = join(dir, "m.mp4"), out = join(dir, "c.mp4"), ass = join(dir, "c.ass");
    await step("stretch", "ffmpeg", ["-v", "error", "-nostdin", "-y", "-ss", start.toFixed(3), "-i", input, "-t", seconds.toFixed(3), "-map", "0:v:0", "-map", "0:a:0?", "-vf", "scale='if(gt(iw,ih),-2,min(1080,iw))':'if(gt(iw,ih),min(1080,ih),-2)'", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "16", "-threads", "2", "-c:a", "aac", "-b:a", "192k", "-ac", "2", mezz]);
    const mezzMb = (await stat(mezz)).size / 1e6;
    await step("shots", "ffmpeg", ["-v", "info", "-nostdin", "-threads", "2", "-i", mezz, "-an", "-filter_threads", "1", "-vf", "scale=320:-2,select='gt(scene,0.3)',showinfo", "-f", "null", "-"]);
    const ts = Date.now(); let k = 0; const N = Math.floor(seconds);
    await Promise.all(Array.from({ length: 4 }, async () => { while (k < N) { const i = k++; const r = await run("ffmpeg", ["-v", "error", "-nostdin", "-y", "-ss", String(i), "-threads", "1", "-i", mezz, "-frames:v", "1", "-vf", "scale=512:-2", "-q:v", "5", join(dir, `f${i}.jpg`)]); cpu += r.cpu; } }));
    steps.stills = (Date.now() - ts) / 1000;
    const tc = (s) => `0:${String(Math.floor(s / 60)).padStart(2, "0")}:${(s % 60).toFixed(2).padStart(5, "0")}`;
    await writeFile(ass, `[Script Info]\nPlayResX: ${W}\nPlayResY: ${H}\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, OutlineColour, Bold, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV\nStyle: D,Sans,${Math.round(W / 11)},&H00FFFFFF,&H00000000,1,1,6,2,2,40,40,${Math.round(H / 5)}\n[Events]\nFormat: Layer, Start, End, Style, Text\n` + Array.from({ length: Math.floor(seconds / 0.4) }, (_, i) => `Dialogue: 0,${tc(i * 0.4)},${tc(i * 0.4 + 0.4)},D,{\\fscx110\\fscy110\\t(0,120,\\fscx100\\fscy100)}WORD NUMBER ${i}`).join("\n") + "\n");
    const third = seconds / 3, x = `if(lt(t,${third.toFixed(2)}),${Math.round(max * .3)},if(lt(t,${(2 * third).toFixed(2)}),${Math.round(max * .3)}+${Math.round(max * .3)}*(t-${third.toFixed(2)})/${third.toFixed(2)},${Math.round(max * .6)}))`;
    const graph = `[0:v]crop=${cw}:${h}:'${x}':0,scale=${W}:${H},setsar=1,format=yuv420p,ass=${ass}[v]`;
    await step("render", "ffmpeg", ["-v", "error", "-nostdin", "-y", "-threads", "2", "-i", mezz, "-filter_complex_threads", "1", "-filter_complex", graph, "-map", "[v]", "-map", "0:a:0?", "-af", `loudnorm=I=-14:TP=-1.5:LRA=11,afade=t=in:d=0.06,afade=t=out:st=${(seconds - .25).toFixed(3)}:d=0.25`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-threads", "2", "-rc-lookahead", "20", "-profile:v", "high", "-pix_fmt", "yuv420p", "-g", "60", "-c:a", "aac", "-b:a", "128k", "-ar", "44100", "-ac", "2", "-movflags", "+faststart", out]);
    await step("poster", "ffmpeg", ["-v", "error", "-nostdin", "-y", "-ss", "1", "-i", out, "-frames:v", "1", "-vf", "scale=540:-2", "-q:v", "4", join(dir, "p.jpg")]);
    const p = await new Promise((ok) => { const c = spawn("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,width,height,nb_frames:format=duration", "-of", "json", out]); let o = ""; c.stdout.on("data", (b) => { o += b; }); c.on("close", () => ok(JSON.parse(o))); });
    const v = p.streams.find((s) => s.codec_type === "video"), good = v?.width === W && v?.height === H && p.streams.some((s) => s.codec_type === "audio") && Math.abs(+p.format.duration - seconds) < 0.5;
    for (const s in steps) steps[s] = +steps[s].toFixed(1);
    const r = { n, hd, clip_s: seconds, wall_s: +((Date.now() - t0) / 1000).toFixed(1), cpu_s: +cpu.toFixed(1), steps, mezz_mb: +mezzMb.toFixed(0), out_mb: +((await stat(out)).size / 1e6).toFixed(1), mem_peak_mb: Math.round(+(await cg("memory.peak") ?? NaN) / 1e6) || null, good, start_ms: t0, end_ms: Date.now() };
    console.log(JSON.stringify(r)); return r;
  } finally { await rm(dir, { recursive: true, force: true }); }
}
export async function look(gb) {
  const v = await run("bash", ["-c", "ffmpeg -version >&2; nproc >&2; which yt-dlp python3 >&2 || true"]).then((r) => r.err.slice(0, 200) + " ... " + r.err.slice(-120));
  const s = await statfs(tmpdir()), f = join(tmpdir(), "fill"), h = await open(f, "w"), b = randomBytes(64 << 20), t = Date.now(); let mb = 0, error = null;
  try { while (mb < gb * 1024) { await h.write(b); mb += 64; if (mb % 512 === 0) console.log("tmp written MB", mb); } } catch (e) { error = String(e); } finally { await h.close(); await rm(f, { force: true }); }
  return { v, tmp_free_gb: +(s.bavail * s.bsize / 1e9).toFixed(1), wrote_mb: mb, write_s: (Date.now() - t) / 1000, error, cpu_max: await cg("cpu.max"), mem_max: await cg("memory.max") };
}
