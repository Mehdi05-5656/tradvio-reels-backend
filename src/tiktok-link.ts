// TikTok short links (tiktok.com/t/…, vm./vt.tiktok.com) followed to the full video link, which the
// video fetch needs (a customer's short links all failed, Nov 30 2026). Only TikTok hosts are followed;
// anything else, or any failure, returns the link as given.
/** the full video link for a TikTok link, or null: /@user/video/<id> (anything after the id dropped), m.tiktok.com/v/<id>.html */
function videoLink(u: URL): string | null {
  const full = /^\/(@[^/]+)\/video\/(\d+)/.exec(u.pathname);
  if (full) return `https://www.tiktok.com/${full[1]}/video/${full[2]}`;
  const m = /^\/v\/(\d+)\.html/.exec(u.pathname) ?? /^\/video\/(\d+)/.exec(u.pathname);
  return m ? `https://www.tiktok.com/@_/video/${m[1]}` : null;
}
/** a TikTok photo post (not a video): the fetch can't take it; the caller says so */
export const isTikTokPhoto = (url: string) => { try { return /(^|\.)tiktok\.com$/.test(new URL(url).hostname) && /\/photo\/\d+/.test(new URL(url).pathname); } catch { return false; } };
/** a TikTok sound page (tiktok.com/music/…): the customer of Nov 30 2026 sent two, meaning "this sound under my clip" */
export const isTikTokSound = (url: string) => { try { return /(^|\.)tiktok\.com$/.test(new URL(url).hostname) && /^\/music\//.test(new URL(url).pathname); } catch { return false; } };
export async function expandTikTok(url: string, fetchFn: typeof fetch = fetch): Promise<string> {
  let at = url;
  try {
    for (let hop = 0; hop < 4; hop++) {
      const u = new URL(at);
      if (!/^https?:$/.test(u.protocol) || !/(^|\.)tiktok\.com$/.test(u.hostname)) return url;
      const v = videoLink(u);
      if (v) return v;
      if (/\/photo\/\d+|^\/music\//.test(u.pathname)) return `https://www.tiktok.com${u.pathname}`; // a photo post or a sound: the caller says so
      if (!/^(vm|vt)\.tiktok\.com$/.test(u.hostname) && !/^\/t\//.test(u.pathname)) return url; // not a short link (a login or region page)
      u.protocol = "https:";
      const r = await fetchFn(u.toString(), { method: "GET", redirect: "manual", headers: { "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1" }, signal: AbortSignal.timeout(10_000) });
      const loc = r.headers.get("location");
      await r.body?.cancel().catch(() => undefined);
      if (!loc) return url;
      at = new URL(loc, u).toString();
    }
  } catch { /* the link as given */ }
  return url;
}
