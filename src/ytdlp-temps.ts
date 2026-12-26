// The temp folders yt-dlp processes are using right now: studio-youtube.ts adds and removes them, the temp guard's sweep
// leaves them alone. A file of its own, importing nothing, so the two do not import each other.
export const ytdlpTemps = new Set<string>();
