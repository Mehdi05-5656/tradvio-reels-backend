// Who may use named characters in SEKAI (owner, Dec 21 2026, before opening SEKAI to everyone: named characters stay
// admin-only; "that's fine"). STUDIO_ANIME_FAN_CHARACTERS was one global switch read in the text screen, the writer's
// rating, the picture screen, the cast and show routes and the page's settings, none of which knew who was asking. Now
// SEKAI's routes record once per request whether the person is a Studio admin (registerAnime's middleware), and the
// switch counts only for them. Outside a request (or a route that did not record it) the answer is no: the safe side.
// A caller that knows (the drawing quote, which runs outside SEKAI's routes) passes `admin` itself.
import { AsyncLocalStorage } from "node:async_hooks";

type Env = Record<string, string | undefined>;
const on = (v: unknown) => /^(1|true|yes|on|open)$/i.test(String(v ?? ""));
export const animeScope = new AsyncLocalStorage<{ admin: boolean; /** a Copy-an-animation request (Dec 21 2026): a copied well-known character is allowed after its pop-up, for anyone */ copy?: boolean }>();
/** Named characters are allowed for this request: the switch on (everyone), or set to "admin" and the person an admin
 *  (or a Copy-an-animation request). */
export function fanAllowed(env: Env = process.env, admin?: boolean): boolean {
  // (owner, Dec 21 2026: "I want it to be able for all users, not just for admins ... including all users": on/open/
  //  all = everyone, after the pop-up; "admin" = Studio admins, and Copy-an-animation requests, only)
  const v = String(env.STUDIO_ANIME_FAN_CHARACTERS ?? "").trim().toLowerCase();
  if (v === "admin") return (admin ?? animeScope.getStore()?.admin ?? false) || animeScope.getStore()?.copy === true;
  return on(v) || v === "all";
}
