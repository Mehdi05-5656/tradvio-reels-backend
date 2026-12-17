// Provider and model text kept for the routing report (Dec 17 2026, routing V2, owner: "sanitized and cannot expose personal
// information, signed URLs or credentials"). Whatever a provider writes back is cut down to words: links (signed or not),
// email addresses, keys and tokens, ids (a user id is one), file names and long numbers are replaced before anything is kept.
const RULES: Array<[RegExp, string]> = [
  [/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[link]"],                                    // http(s)://, s3://, gs://, signed or not
  [/\bwww\.\S+/gi, "[link]"],
  [/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[email]"],
  [/\b(bearer|key|token|apikey|api_key|authorization|secret|password|sig|signature|x-amz-[a-z-]+)\s*[:=]?\s*\S+/gi, "$1 [hidden]"],
  [/\beyJ[\w-]+\.[\w-]+(\.[\w-]+)?/g, "[token]"],                                 // JWTs (Supabase signed links carry one)
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "[id]"],   // uuids: user, picture and job ids
  [/[^\s"'()[\]]+\.(jpe?g|png|webp|heic|gif|mp4|mov|m4v|webm|mp3|wav|m4a)\b/gi, "[file]"],
  [/(?:\/[\w.-]+){2,}/g, "[path]"],
  [/\b[A-Za-z0-9_-]{24,}\b/g, "[token]"],                                         // long opaque strings: keys, hashes
  [/\+?\d[\d\s().-]{6,}\d/g, "[number]"],                                         // phone-like and long numbers
];
export function scrubText(raw: unknown, max = 160): string | null {
  let t = String(raw ?? "").replace(/\s+/g, " ").trim();
  for (const [re, to] of RULES) t = t.replace(re, to);
  t = t.slice(0, max).trim();
  return t || null;
}
