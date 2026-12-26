// A check of the cutter on the machine it runs on, with made-up footage and storage on the machine itself (no keys, no
// customer data, nothing live). Run by the test service only: `node cutter/selftest.mjs`; the real one runs main.mjs.
import { task } from "@renderinc/sdk/workflows";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { look, render } from "./dist/worker.mjs";
const fonts = resolve(import.meta.dirname, "../assets/caption-fonts");
const ff = (bin, args) => { const r = spawnSync(bin, args, { encoding: "utf8", maxBuffer: 1 << 28 }); if (r.status) throw new Error(`${bin}: ${r.stderr.slice(-300)}`); return r; };
export async function selftest({ seconds = 40, hd = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "self-")), files = new Map();
  const srv = createServer((q, r) => { const k = q.url.slice(1); if (q.method === "PUT") { const b = []; q.on("data", (x) => b.push(x)); q.on("end", () => { files.set(k, Buffer.concat(b)); r.end("{}"); }); } else if (files.has(k)) r.end(files.get(k)); else { r.statusCode = 404; r.end(); } });
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok)); const url = (k) => `http://127.0.0.1:${srv.address().port}/${k}`;
  try {
    const [w, h, W, H] = hd ? [1920, 1080, 1080, 1920] : [1280, 720, 720, 1280], half = (seconds + 2) / 2;
    ff("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `testsrc2=s=${w}x${h}:r=30:d=${half}`, "-f", "lavfi", "-i", `mandelbrot=s=${w}x${h}:r=30`, "-filter_complex", `[1:v]trim=duration=${half}[b];[0:v][b]concat=n=2[v]`, "-map", "[v]", "-c:v", "libx264", "-preset", "ultrafast", "-b:v", hd ? "6M" : "3M", "-pix_fmt", "yuv420p", join(dir, "v.mp4")]);
    ff("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `sine=f=330:d=${seconds}`, "-ac", "2", join(dir, "a.flac")]);
    files.set("v", await readFile(join(dir, "v.mp4"))); files.set("a", await readFile(join(dir, "a.flac")));
    const src = { video: url("v"), audio: url("a"), stream: false, offset: 99, audioOffset: 100 };
    const l = await look({ v: 1, src, start: 100, seconds, frame: true, stills: url("s") });
    const stills = JSON.parse(files.get("s").toString());
    const cw = Math.round((h * 9) / 32) * 2, at = half - 1;
    const line = (font, t) => `[Script Info]\nPlayResX: ${W}\nPlayResY: ${H}\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, OutlineColour, Outline, Alignment, MarginV\nStyle: D,${font},${Math.round(W / 9)},&H00FFFFFF,&H00000000,6,2,${Math.round(H / 5)}\n[Events]\nFormat: Layer, Start, End, Style, Text\nDialogue: 0,0:00:00.00,0:10:00.00,D,${t}\n`;
    files.set("c", Buffer.from(line("Montserrat", "CAPTIONS WORK")));
    const graph = `[0:v]crop=${cw}:${h}:'if(lt(t,${at}),100,${w - cw - 100})':0,scale=${W}:${H},setsar=1,format=yuv420p`;
    const af = `afade=t=in:d=0.06,afade=t=out:st=${seconds - 0.25}:d=0.25`;
    const go = (ass, tag) => render({ v: 1, src, start: 100, seconds, graph: `${graph}${ass ? ",ass=__ASS__:fontsdir=__FONTS__" : ""}[v]`, ass, af, loud: `loudnorm=I=-14:TP=-1.5:LRA=11,${af}`, posterAt: 1, out: url(`o${tag}`), still: url(`p${tag}`) }, fonts);
    const r = await go(url("c"), 1), plain = seconds <= 20 ? await go(null, 2) : null;
    await writeFile(join(dir, "o.mp4"), files.get("o1"));
    const p = JSON.parse(ff("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,width,height:format=duration", "-of", "json", join(dir, "o.mp4")]).stdout), v = p.streams.find((s) => s.codec_type === "video");
    const good = { size: v.width === W && v.height === H, length: Math.abs(+p.format.duration - seconds) < 0.1, sound: p.streams.some((s) => s.codec_type === "audio"), bytes: r.bytes === files.get("o1").length, still: files.get("p1").length > 1000,
      cut: l.cuts.some((c) => Math.abs(c - at) < 0.1), stills: stills.length === l.times.length && stills.length >= Math.min(30, seconds - 2), captions: plain ? !files.get("p1").equals(files.get("p2")) : "not compared" };
    const peak = await readFile("/sys/fs/cgroup/memory.peak", "utf8").then((x) => Math.round(+x / 1e6), () => null);
    let badLink = ""; try { await look({ v: 1, src: { ...src, video: url("missing?token=abc") }, start: 100, seconds, frame: false, stills: url("s") }); } catch (e) { badLink = e.message; }
    good.failsCleanly = /404/.test(badLink) && !/token/.test(badLink);
    return { ok: Object.values(good).every(Boolean), good, seconds, hd, look_s: l.ms / 1000, render_s: r.ms / 1000, peak_mb: peak, ffmpeg: ff("ffmpeg", ["-version"]).stdout.slice(0, 24) };
  } finally { srv.closeAllConnections(); srv.close(); await rm(dir, { recursive: true, force: true }); }
}
task({ name: "selftest", plan: "2c-4g", timeoutSeconds: 600, retry: { maxRetries: 0, waitDurationMs: 1000 } }, (_c, o) => selftest(o));
