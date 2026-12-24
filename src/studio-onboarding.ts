// Version 6 (Dec 18 2026): three screens, one tap each (owner: "analyse where users are coming from upon sign up ...
// without a lot of clutter"): came_for (the one feature that brought them), role (seven kinds, version-5 ids) and heard
// (with heard_video, the account or video they saw, optional). The app also saves the same answer the version-4 way
// (goals, goal, wants), so the emails and the assistant read it unchanged. docs/onboarding/PLAN_V6.md.
// Version 5 (Dec 2 2026): a business track: business roles get their own goals, a team screen (team, clients, ad spend,
// what is in the way) and an optional "Also interested in" row; saved with track. docs/onboarding/PLAN_V3_BUSINESS.md.
// Version 4 (Dec 2 2026): nine broad goals and, under the ones that cover different tools, "Which ones?" chips (wants),
// plus what to change in Editing Studios (edits) and seller or affiliate on TikTok Shop (shop). docs/onboarding/PLAN_V2.md.
// The questions after sign-up (version 3, Nov 10 2026): what each answer may be, how a saved answer reads to the
// assistant, the first prompts it suggests, and the totals the admin panel shows ("who is signing up").
// The dashboard asks the questions (tradvio-reels-v2 src/lib/onboarding.ts keeps the same ids): change an id in
// both places or not at all, and deploy this side first: an id this file does not know is dropped from the save.
// Version 3 keeps the five screens of version 2 and re-words them for what Clone8 does now (Clips, Stories, Films,
// Captions, Kage, account remakes, the creator program). Ids only version 2 or version 1 used are still read.

type Spec = { multi?: boolean; max?: number; values: Record<string, string> };

/** Every question, its allowed answers and how each reads in a sentence. */
export const QUESTIONS: Record<string, Spec> = {
  // version 6 (Dec 18 2026): what brought them, one feature
  came_for: { values: { clipping: "Clipping (clips from streams and long videos)", sekai: "SEKAI (their idea made into an anime series)", town: "In This Town (blocky town stories)",
    faceless: "Faceless videos (narrated 3D story shorts)", cartoon: "Cartoon Channel (their own cartoon show)", shorts: "AI Shorts (a Short from one line)", motivation: "Motivation videos",
    films: "long YouTube films (Films)", shop: "TikTok Shop videos (TikTok Shop Studio)", commercial: "Commercial Studio (a commercial of their real product)",
    trendjack: "Trendjack (starring in viral videos)", influencer: "an AI influencer (AI Influencer)", edit: "editing their own videos (Editing Studios, Captions, Reshoot)",
    create: "AI images and video (any model)", other: "something else (in their own words)" } },
  role: { values: { personal_brand: "a personal brand: the face of their own content (Blueprint, posting and auto-replies matter most)", creator: "a creator growing their own audience", clipper: "a clipper paid to clip streams, podcasts and campaigns", yt_automation: "running faceless YouTube channels (YouTube automation)", pages: "a theme page owner (faceless, meme or niche pages on short-form)", ugc: "a UGC creator or affiliate (brand deals, TikTok Shop, affiliate links)", ai_influencer: "an AI influencer builder", business: "an online store or brand selling its own products (Products, ads, Editing Studios)", marketplace: "a TikTok Shop, Amazon or Etsy seller", marketing_team: "an in-house marketing team for one company", app: "an app, game or software company (installs and sign-ups)", studio: "a production or creative studio (films, shoots, effects)", media: "a media or entertainment company (publisher, network, label or sports)", local: "a local business (shop, restaurant, salon, gym)", services: "a real estate or professional services business", enterprise: "a large company (many teams, brands and approvals)", education: "a school, course or nonprofit", other_business: "another kind of business", agency: "a marketing or ad agency making content and ads for clients", exploring: "just exploring" } },
  niche: { multi: true, max: 3, values: { money: "business and money", fitness: "fitness and health", beauty: "beauty and fashion", gaming: "gaming and streaming", comedy: "comedy and entertainment", education: "education and how-to", tech: "tech and AI", food: "food", travel: "travel and lifestyle", music: "music", podcast: "podcasts and interviews", sports: "sports", motivation: "motivation and mindset", news: "news and commentary", other: "something else" } },
  sells: { values: { ecommerce: "physical products", app: "an app or software", services: "coaching, courses or services", local: "a local business", media: "media, music or entertainment", other: "something else" } },
  team: { values: { solo: "just them", "2_10": "2 to 10 people", "11_50": "11 to 50 people", "51_200": "51 to 200 people", gt200: "more than 200 people", "2_5": "2 to 5 people", "6_20": "6 to 20 people", gt20: "more than 20 people" } },
  // version 5 (Dec 2 2026): which questions they were asked, and the business ones
  track: { values: { business: "for a business", creator: "for their own content" } },
  ad_spend: { values: { none: "not running ads", lt5k: "under $5k a month on ads", "5k_50k": "$5k to $50k a month on ads", gt50k: "over $50k a month on ads" } },
  interest: { multi: true, values: { api: "API access", brand_kit: "a brand kit", seats: "team seats and roles", approvals: "client approvals", dubbing: "dubbing into other languages", ad_launch: "launching ads to Meta and TikTok", ad_library: "a competitor ad tracker" } },
  clients: { values: { "1_3": "1 to 3 clients", "4_10": "4 to 10 clients", "11_30": "11 to 30 clients", gt30: "more than 30 clients" } },
  goals: { multi: true, values: {
    // asked today (version 4, Dec 2 2026); clips, multiply, earn, publish and other carry over from version 3
    faceless: "running a faceless channel (Stories, In This Town, Motivation, Films)", edit: "editing their own videos (Editing Studios, Captions, Reshoot)",
    ai: "making AI videos and images (Instruments, AI Influencer, Swap)", sell: "selling products (TikTok Shop Studio, Kage)",
    // version 5 (Dec 2 2026): what a business's team will make
    b_ads: "video ads and creative tests (Kage, Swap, Blueprint)", b_product: "product shots and videos (Instruments, Kage)", b_footage: "editing footage they shot (Editing Studios, Captions, Reshoot)",
    b_people: "AI presenters and UGC (AI Influencer, Characters, Swap)", b_social: "social content at scale (Blueprint, Post, Auto-replies)", b_clips: "clips from long videos (Clips)",
    b_visuals: "brand visuals with any model (Instruments, Styles, Characters)", b_shop: "TikTok Shop videos (TikTok Shop Studio)",
    // version 3 (Nov 10 – Dec 2 2026), still read
    clips: "clipping long videos into shorts (Clips)", stories: "making faceless shorts from an idea (Stories)", films: "running a faceless YouTube channel with long films (Films)",
    captions: "adding captions that keep people watching (Captions)", multiply: "posting one video across many accounts as originals (Blueprint)", remake: "remaking an account's videos as their own (Accounts)",
    swap: "putting someone else in their video (Swap, Recast, Styles)", character: "building an AI influencer (AI Influencer)", trends: "hopping on trends fast (Trends)",
    ads: "making ads and product videos (Kage)", earn: "getting paid for their views (creator program)", publish: "posting, scheduling and tracking everything (Publish, Performance)", managed: "done-for-you posting (managed service)", other: "something else (in their own words)",
    // asked before Nov 10 2026, still read
    network: "running a page network without duplicate files (Blueprint)", generate: "creating from a prompt (Instruments)", analytics: "growing with their numbers (Performance)",
  } },
  goal: { values: {} }, // one of goals; checked against them below
  // the tools named under a goal ("Which ones?"), in the order tapped (version 4)
  wants: { multi: true, values: {
    live_streams: "clips from live streams (Live Clips)", long_videos: "clips from videos and podcasts (YouTube Clips)", films: "long YouTube videos (Films)", stories: "3D story shorts (Build Stories)",
    town: "Roblox-style town stories (In This Town)", motivation: "motivation videos (Motivation)", remake: "remaking a channel that works (Copy an account)", ai_edit: "editing with AI (Editing Studios)",
    captions: "captions (Captions)", reshoot: "multi-camera from one take (Reshoot)", splitscreen: "split screen with gameplay (Split screen)", stunts: "impossible stunt endings (Stunts)",
    prompt: "any model from a prompt (Instruments)", character: "an AI influencer or character (AI Influencer, Characters)", swap: "someone else in their video (Swap, Recast)",
    restyle: "restyling a video (Styles)", trends: "this week's trends (Trends)", shop: "selling on TikTok Shop (TikTok Shop Studio)", brand_ads: "ads for their brand or app (Kage)",
    ugc_ads: "UGC-style ads (Swap, Kage)", originals: "many originals of one video (Blueprint)", schedule: "scheduling posts (Post)", replies: "auto-replies to comments and DMs (Auto-replies)",
    performance: "seeing what works (Performance)", automations: "repeating what works (Automations)",
    // version 5, businesses
    motion_ads: "motion-graphics ads (Kage)", ad_versions: "many versions of one ad (Blueprint)", trend_ads: "ads on this week's trends (Trends)", product_shots: "product photos with any model (Instruments)",
    product_motion: "product videos that move (Kage)", recast: "recasting the talent, keeping the take (Recast)", stunt_ads: "impossible endings for ads (Stunts)", presenter: "a brand ambassador or AI presenter (AI Influencer, Characters)", brand_character: "a brand character (Characters)",
  } },
  edits: { multi: true, values: { location: "change the place", relight: "relight", remove: "remove something", swap: "swap an object", brush: "change anything with a brush", restyle: "restyle", camera: "move the camera", angle: "change the angle" } },
  shop: { values: { seller: "a TikTok Shop seller", affiliate: "a TikTok Shop affiliate creator" } },
  platforms: { multi: true, values: { tiktok: "TikTok", instagram: "Instagram", youtube: "YouTube", facebook: "Facebook", x: "X", linkedin: "LinkedIn", threads: "Threads", snapchat: "Snapchat", none: "not posting yet" } },
  accounts: { values: { one: "1 account", "2_5": "2 to 5 accounts", "6_20": "6 to 20 accounts", "21_100": "21 to 100 accounts", gt100: "more than 100 accounts" } },
  posts_now: { values: { none: "not posting yet", lt10: "a few a month", "10_30": "a few a week", "30_100": "1 to 3 a day", "100_500": "several a day", gt500: "dozens a day" } },
  posts_goal: { values: { lt30: "up to 1 a day", "30_100": "1 to 3 a day", "100_500": "several a day", "500_2000": "dozens a day", gt2000: "hundreds a day" } },
  library: { values: { none: "no finished videos yet", lt20: "under 20 finished videos", "20_100": "20 to 100 finished videos", "100_500": "100 to 500 finished videos", gt500: "more than 500 finished videos" } },
  blocker: { values: { volume: "can't post enough", filming: "editing and filming eat their time", camera: "not wanting to show their face", views: "flat views without knowing why", flagged: "reposts getting flagged as unoriginal", monetize: "not making money from it yet", ideas: "running out of ideas to post", accounts: "running many accounts is a grind", cost: "editors and UGC creators cost too much", quality: "AI video still looking fake", b_variations: "can't make enough ad versions", b_shoots: "shoots cost too much", b_slow: "content takes too long", b_convert: "ads that don't convert", b_platforms: "too many sizes and platforms", b_brand: "keeping the brand consistent", b_tools: "too many tools" } },
  tools: { multi: true, values: { capcut: "CapCut", higgsfield: "Higgsfield", heygen: "HeyGen or Synthesia", captions: "Captions", ugc: "Arcads, Creatify or MakeUGC", clipping: "OpusClip or another clipper", models: "Kling, Veo, Runway or Sora", chatgpt: "ChatGPT or Claude", editor: "an editor or agency", scheduler: "a scheduler", none: "nothing yet" } },
  spend: { values: { zero: "$0", lt100: "under $100", "100_500": "$100 to $500", "500_2000": "$500 to $2,000", gt2000: "over $2,000" } },
  heard: { values: { tiktok: "TikTok", instagram: "Instagram", youtube: "YouTube", x: "X", discord: "Discord", reddit: "Reddit", google: "Google", ai: "ChatGPT or another AI", friend: "a friend", creator: "a creator they follow", ad: "an ad", other: "somewhere else" } },
};
/** Version 1 keys still accepted (people who answered before Oct 31 2026, or an old cached dashboard). */
const V1 = new Set(["intent", "source", "recast_reason", "length", "character", "start",
  "heard_account"]); // Nov 18 2026: the tracked content account they saw (an id from content_accounts, or "unsure"); studio-content-perf.ts reads it
/** Free text: first_make (the older flow) and goal_other (what "Other" on the goals screen means, asked since Nov 10 2026). */
const TEXT_KEYS: Record<string, number> = { first_make: 400, goal_other: 160, heard_video: 120 };
const STEP_IDS = new Set(["came_for", "role", "about", "goals", "goal", "team", "channels", "volume", "blocker", "stack", "heard", "first", "heard_account"]);
/** The five screens asked today, in order, and how each reads in the admin panel. */
export const STEPS: Array<[string, string]> = [["came_for", "What brought them"], ["role", "Who they are"], ["goals", "What they want to do"], ["team", "Their team (businesses)"], ["channels", "Where they post"], ["blocker", "What holds them back"], ["heard", "How they found us"]];
const ATTRIBUTION = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "ref", "landing", "at", "aff",
  // the tools they pressed on the home before they had an account, in order, by page name with a space between (Dec 24 2026)
  "pressed"];

const word = (v: unknown, max = 40) => (typeof v === "string" ? v.replace(/[^\w-]/g, "").slice(0, max) : "");
const plain = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "");

/** Keep only answers that exist, with values that exist; drop everything else without failing the save. */
export function sanitizeAnswers(input: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, spec] of Object.entries(QUESTIONS)) {
    const v = input[k];
    if (v == null || k === "goal") continue;
    if (spec.multi) {
      const ids = (Array.isArray(v) ? v : [v]).map((x) => word(x)).filter((x, i, all) => x && spec.values[x] && all.indexOf(x) === i);
      if (ids.length) out[k] = spec.max ? ids.slice(0, spec.max) : ids;
    } else if (spec.values[word(v)]) out[k] = word(v);
  }
  const goals: string[] = out.goals ?? [];
  if (goals.includes(word(input.goal))) out.goal = word(input.goal);
  else if (goals.length === 1) out.goal = goals[0];
  for (const [k, max] of Object.entries(TEXT_KEYS)) { const t = plain(input[k], max); if (t) out[k] = t; }
  // the words for "Other" are kept only while Other is picked, and Other only counts with at least three characters of them
  if (!goals.includes("other")) delete out.goal_other;
  else if (!out.goal_other || out.goal_other.length < 3) { out.goals = goals.filter((g) => g !== "other"); if (!out.goals.length) delete out.goals; if (out.goal === "other") { if (out.goals?.length) out.goal = out.goals[0]; else delete out.goal; } delete out.goal_other; }
  for (const k of V1) {
    const v = input[k];
    if (Array.isArray(v)) { const ids = v.map((x) => word(x)).filter(Boolean).slice(0, 12); if (ids.length) out[k] = ids; }
    else if (word(v)) out[k] = word(v);
  }
  // v1 used the same names with other values; keep them as they came if v2 did not recognise them
  for (const k of ["library", "accounts"]) if (out[k] == null && word(input[k])) out[k] = word(input[k]);
  if (input.version === 2 || input.version === 3 || input.version === 4 || input.version === 5 || input.version === 6) out.version = input.version;
  // version 5: which questions they were asked (a business or someone making their own content)
  if (input.track === "business" || input.track === "creator") out.track = input.track;
  // Editing Studios' edits only with "Edit with AI", TikTok Shop's role only with the TikTok Shop chip
  if (!(out.wants ?? []).includes("ai_edit")) delete out.edits;
  if (!(out.wants ?? []).includes("shop")) delete out.shop;
  if (STEP_IDS.has(word(input.skipped_at))) out.skipped_at = word(input.skipped_at);
  if (input.attribution && typeof input.attribution === "object" && !Array.isArray(input.attribution)) {
    const a: Record<string, string> = {};
    for (const k of ATTRIBUTION) { const t = plain(input.attribution[k], 80).replace(/[^\w .:/@#+-]/g, ""); if (t) a[k] = t; }
    if (Object.keys(a).length) out.attribution = a;
  }
  return out;
}

/** What to store when someone has answered some screens and not finished: their answers so far, when they began and
 *  the screen they were on. A finished record is never touched (null). The questions are due again on their next
 *  visit, because nothing here sets completed_at. */
export function partialRecord(existing: Record<string, any> | null | undefined, input: Record<string, any>, step: unknown, now = new Date().toISOString()): Record<string, any> | null {
  if (existing?.completed_at) return null;
  const at = word(step);
  if (!STEPS.some(([id]) => id === at)) return null;
  const a = sanitizeAnswers(input);
  return { ...a, started_at: typeof existing?.started_at === "string" ? existing.started_at : now, stopped_at: at, progress_at: now };
}
/** The finished record: the answers, when they finished, and when they began if we saw them begin. */
export function finishedRecord(existing: Record<string, any> | null | undefined, input: Record<string, any>, now = new Date().toISOString()): Record<string, any> {
  const a = sanitizeAnswers(input);
  return { ...a, ...(typeof existing?.started_at === "string" && !existing?.completed_at ? { started_at: existing.started_at } : {}), completed_at: now };
}

const said = (k: string, v: unknown) => (typeof v === "string" ? QUESTIONS[k]?.values[v] : undefined);
const saidAll = (k: string, v: unknown) => (Array.isArray(v) ? v.map((x) => said(k, x)).filter(Boolean) as string[] : []);

/** How the person described themselves at sign-up, as lines for the assistant's system prompt. */
export function profileLines(ob: Record<string, any> | null | undefined): string[] {
  if (!ob || typeof ob !== "object") return [];
  const lines: string[] = [];
  const who = said("role", ob.role);
  if (who) {
    const more = [said("sells", ob.sells) && `sells ${said("sells", ob.sells)}`, said("clients", ob.clients), said("team", ob.team) && `content made by ${said("team", ob.team)}`, saidAll("niche", ob.niche).length && `about ${saidAll("niche", ob.niche).join(", ")}`].filter(Boolean);
    lines.push(`They are ${who}${more.length ? ` (${more.join("; ")})` : ""}.`);
  }
  if (said("came_for", ob.came_for)) lines.push(`Came to Clone8 for ${said("came_for", ob.came_for)}.`);
  const goals = saidAll("goals", ob.goals);
  if (goals.length && !ob.came_for) lines.push(`Wants: ${goals.join("; ")}${said("goals", ob.goal) && goals.length > 1 ? `. First priority: ${said("goals", ob.goal)}` : ""}.`);
  const wants = saidAll("wants", ob.wants);
  if (wants.length) lines.push(`Tools they named: ${wants.join("; ")}${saidAll("edits", ob.edits).length ? `; in Editing Studios they want to ${saidAll("edits", ob.edits).join(", ")}` : ""}${said("shop", ob.shop) ? `; they are ${said("shop", ob.shop)}` : ""}.`);
  if (typeof ob.goal_other === "string" && ob.goal_other.trim()) lines.push(`In their own words, they are here to: "${ob.goal_other.trim().slice(0, 160)}"`);
  else if (ob.intent) lines.push(`Came for: ${String(ob.intent)}.`);
  const nets = saidAll("platforms", ob.platforms);
  if (nets.length || said("accounts", ob.accounts)) lines.push(`Posts on: ${[nets.join(", "), said("accounts", ob.accounts)].filter(Boolean).join(", ")}.`);
  if (said("posts_now", ob.posts_now) || said("posts_goal", ob.posts_goal)) lines.push(`Volume: ${said("posts_now", ob.posts_now) ?? "unknown"} today, wants ${said("posts_goal", ob.posts_goal) ?? "more"}${said("library", ob.library) ? `; has ${said("library", ob.library)}` : ""}.`);
  if (said("blocker", ob.blocker)) lines.push(`Biggest problem: ${said("blocker", ob.blocker)}.`);
  if (said("ad_spend", ob.ad_spend)) lines.push(`Ad spend: ${said("ad_spend", ob.ad_spend)}.`);
  if (saidAll("interest", ob.interest).length) lines.push(`Also interested in (not built yet; never promise a date): ${saidAll("interest", ob.interest).join(", ")}.`);
  const tools = saidAll("tools", ob.tools).filter((t) => t !== "nothing yet");
  if (tools.length) lines.push(`Uses today: ${tools.join(", ")}.`);
  if (typeof ob.first_make === "string" && ob.first_make.trim()) lines.push(`First thing they said they want to make: "${ob.first_make.trim().slice(0, 400)}"`);
  return lines;
}

const NICHE_WORD: Record<string, string> = { money: "business", fitness: "fitness", beauty: "beauty", gaming: "gaming", comedy: "comedy", education: "how-to", tech: "tech", food: "food", travel: "travel", music: "music", podcast: "podcast", sports: "sports", motivation: "motivation", news: "news" };
const SELLS_WORD: Record<string, string> = { ecommerce: "product", app: "app", services: "offer", local: "business", media: "release" };
/** Prompts to start a chat with, from what they told us (their own words first). */
export function profileSuggestions(ob: Record<string, any> | null | undefined): Array<{ label: string; prompt: string }> {
  if (!ob || typeof ob !== "object") return [];
  const out: Array<{ label: string; prompt: string }> = [];
  if (typeof ob.first_make === "string" && ob.first_make.trim()) { const t = ob.first_make.trim(); out.push({ label: t.length > 48 ? `${t.slice(0, 46).trimEnd()}…` : t, prompt: t }); }
  const topic = NICHE_WORD[Array.isArray(ob.niche) ? ob.niche[0] : ""] ?? "";
  const by: Record<string, [string, string]> = {
    clips: ["Clip my latest long video", "Clip my latest long video into shorts."],
    stories: ["A story short from one idea", `Make a narrated 3D story short${topic ? ` about ${topic}` : ""}.`],
    films: ["A 10-minute YouTube film", `Make a 10-minute YouTube film${topic ? ` about ${topic}` : ""}, with its thumbnail and title.`],
    captions: ["Caption my newest video", "Add animated captions to my newest video."],
    remake: ["Remake an account's videos", "Bring in an account's videos and remake them as mine."],
    earn: ["How do I get paid for views?", "How does the creator program pay me for my views?"],
    multiply: ["10 originals of my best video", "Turn my best video into 10 originals."],
    network: ["One original per account", "Make one original of my latest video for each of my accounts."],
    character: ["Create my character", `Create a character for my ${topic ? `${topic} ` : ""}videos.`],
    swap: ["Swap me in my newest video", "Swap me for a character in my newest video."],
    trends: ["A trend for this week", "Show me a trend my character can perform this week."],
    ads: ob.version === 3 ? [`A motion ad for my ${SELLS_WORD[ob.sells] ?? "product"}`, `Make a short motion-graphics ad for my ${SELLS_WORD[ob.sells] ?? "product"}.`] : [`A UGC ad for my ${SELLS_WORD[ob.sells] ?? "product"}`, `Make a 15-second UGC ad for my ${SELLS_WORD[ob.sells] ?? "product"}.`],
    generate: [`A ${topic ? `${topic} ` : ""}clip from a prompt`, `Make a 10-second ${topic ? `${topic} ` : ""}clip from a prompt.`],
    publish: ["Schedule my next videos", "Schedule my next videos on my networks."],
    analytics: ["What should I post next?", "What should I post next, based on my numbers?"],
    managed: ["How would you run my accounts?", "How would the managed service run my accounts?"],
    // version 4 goals and chips
    faceless: ["A story short from one idea", `Make a narrated 3D story short${topic ? ` about ${topic}` : ""}.`],
    edit: ["Caption my newest video", "Add animated captions to my newest video."],
    ai: ["A clip from a prompt", "Make a 10-second clip from a prompt."],
    sell: ["A product video", "Make a short product video for my product."],
    town: ["A blocky town story", "Make an In This Town story short."],
    motivation: ["A motivation video", "Make a motivation video for today."],
    live_streams: ["Clip a streamer", "Clip the best moments from a streamer's last broadcast."],
    long_videos: ["Clip my latest long video", "Clip my latest long video into shorts."],
    // version 5, businesses
    b_ads: ["Three versions of one ad", "Make three versions of a short ad for our product, each with a different hook."], motion_ads: ["A motion-graphics ad", "Make a short motion-graphics ad for our product."],
    b_product: ["A packshot of our product", "Make a studio packshot of our product from a photo."], product_shots: ["A packshot of our product", "Make a studio packshot of our product from a photo."],
    b_footage: ["Relight a shot we filmed", "Relight a shot we already filmed."], b_people: ["An AI presenter for our brand", "Create an AI presenter for our brand."],
    b_social: ["Plan a week of posts", "Plan and schedule a week of posts across our accounts."], b_clips: ["Clip our latest long video", "Clip our latest long video into shorts."],
    b_visuals: ["A brand visual from a prompt", "Make a brand visual from a prompt."], b_shop: ["A TikTok Shop video", "Make a TikTok Shop video for one of our products."],
  };
  // version 6: the feature they came for leads
  const CAME: Record<string, [string, string]> = {
    sekai: ["An anime episode from my idea", "Make the first episode of an anime series from my idea."], cartoon: ["My own cartoon show", "Start my own cartoon show with a first episode."],
    shorts: ["A Short from one line", "Make a Short from one line."], commercial: ["A commercial for my product", "Make a commercial of my product."],
    trendjack: ["Put me in a viral video", "Put me in a viral video that is working this week."], town: ["A blocky town story", "Make an In This Town story short."],
    clipping: ["Clip a streamer", "Clip the best moments from a streamer's last broadcast."], faceless: ["A story short from one idea", "Make a narrated 3D story short."],
    motivation: ["A motivation video", "Make a motivation video for today."], films: ["A 10-minute YouTube film", "Make a 10-minute YouTube film, with its thumbnail and title."],
    shop: ["A TikTok Shop video", "Make a TikTok Shop video for my product."], influencer: ["Create my AI influencer", "Create an AI influencer with a face that stays the same."],
    edit: ["Caption my newest video", "Add animated captions to my newest video."], create: ["A clip from a prompt", "Make a 10-second clip from a prompt."],
  };
  if (CAME[ob.came_for]) out.push({ label: CAME[ob.came_for][0], prompt: CAME[ob.came_for][1] });
  // the tools they named first (version 4), then their goals
  const goals = [...(Array.isArray(ob.wants) ? ob.wants : []), ob.goal, ...(Array.isArray(ob.goals) ? ob.goals : [])].filter((g, i, all) => typeof g === "string" && by[g] && all.indexOf(g) === i);
  for (const g of goals) out.push({ label: by[g][0], prompt: by[g][1] });
  return out.slice(0, 3);
}

/** The managed service is worth a call: they asked, or their size says so. Mirrors the dashboard's managedFit. */
export function managedFit(ob: Record<string, any> | null | undefined): string | null {
  if (!ob) return null;
  const goals: string[] = Array.isArray(ob.goals) ? ob.goals : [];
  const accounts = ({ one: 1, "2_5": 4, "6_20": 12, "21_100": 50, gt100: 150 } as Record<string, number>)[ob.accounts] ?? 0;
  const volume = ({ lt30: 30, "30_100": 100, "100_500": 300, "500_2000": 1000, gt2000: 3000 } as Record<string, number>)[ob.posts_goal] ?? 0;
  if (goals.includes("managed") || ob.intent === "managed") return "asked for it";
  if (ob.role === "agency" && ["11_30", "gt30"].includes(ob.clients)) return "agency with 11+ clients";
  if (accounts >= 12 && (volume >= 300 || ["500_2000", "gt2000"].includes(ob.spend))) return "many accounts at volume";
  if (ob.spend === "gt2000" && accounts >= 4) return "spends $2,000+ a month";
  return null;
}

/** Totals over everyone who answered: one count per answer, most common first. For the operator console. */
export function signupInsights(rows: Array<{ onboarding: any; status?: string | null }>) {
  const answered = rows.filter((r) => r.onboarding && typeof r.onboarding === "object" && r.onboarding.completed_at);
  const paying = (r: { status?: string | null }) => r.status === "active" || r.status === "trialing";
  const tally = (k: string) => {
    const spec = QUESTIONS[k === "goal" ? "goals" : k];
    const counts = new Map<string, { n: number; paying: number }>();
    for (const r of answered) {
      const v = r.onboarding[k];
      for (const id of Array.isArray(v) ? v : v ? [v] : []) {
        if (!spec?.values[id]) continue;
        const c = counts.get(id) ?? { n: 0, paying: 0 };
        c.n++; if (paying(r)) c.paying++;
        counts.set(id, c);
      }
    }
    return [...counts.entries()].map(([id, c]) => ({ id, label: spec.values[id].replace(/ \([^)]*\)$/, ""), n: c.n, paying: c.paying })).sort((a, b) => b.n - a.n || a.id.localeCompare(b.id));
  };
  const keys = ["came_for", "role", "goal", "goals", "blocker", "platforms", "accounts", "posts_goal", "library", "tools", "spend", "heard", "sells", "niche", "clients", "team", "ad_spend", "interest", "track", "wants", "edits", "shop"];
  const sources = new Map<string, number>();
  for (const r of answered) { const a = r.onboarding.attribution; const s = a?.utm_source || a?.ref; if (s) sources.set(String(s), (sources.get(String(s)) ?? 0) + 1); }
  // people who answered at least one screen and have not finished, by the screen they stopped on
  const unfinished = rows.filter((r) => r.onboarding && typeof r.onboarding === "object" && !r.onboarding.completed_at && r.onboarding.started_at);
  const stopped = STEPS.map(([id, label]) => ({ id, label, n: unfinished.filter((r) => r.onboarding.stopped_at === id).length })).filter((x) => x.n > 0);
  return {
    answered: answered.length,
    /** on the questions asked since Oct 31 2026 (version 2 or 3) */
    version2: answered.filter((r) => Number(r.onboarding.version) >= 2).length,
    /** on the questions asked today (version 4 or 5; version 4 was never shown live, it shipped with 5) */
    current: answered.filter((r) => Number(r.onboarding.version) >= 4).length,
    unfinished: unfinished.length,
    stopped,
    skipped: answered.filter((r) => r.onboarding.skipped_at).length,
    by: Object.fromEntries(keys.map((k) => [k, tally(k)])),
    sources: [...sources.entries()].map(([source, n]) => ({ source, n })).sort((a, b) => b.n - a.n || a.source.localeCompare(b.source)).slice(0, 12),
    /** what people who picked "Other" wrote, newest first */
    /** version 6: what brought them, by where they found us (today's questions only) */
    came_by_heard: (() => {
      const m = new Map<string, { came_for: string; heard: string; n: number; paying: number }>();
      for (const r of answered) {
        const c = r.onboarding.came_for, h = r.onboarding.heard;
        if (!QUESTIONS.came_for.values[c] || !QUESTIONS.heard.values[h]) continue;
        const k = `${c}|${h}`; const x = m.get(k) ?? { came_for: c, heard: h, n: 0, paying: 0 };
        x.n++; if (paying(r)) x.paying++; m.set(k, x);
      }
      return [...m.values()].sort((a, b) => b.n - a.n);
    })(),
    /** the accounts or videos they named (version 6), the same words counted together however they were typed */
    heard_videos: (() => {
      const m = new Map<string, { text: string; n: number; heard: string | null }>();
      for (const r of answered) {
        const t = typeof r.onboarding.heard_video === "string" ? r.onboarding.heard_video.trim() : "";
        if (!t) continue;
        const key = t.toLowerCase().replace(/^@+/, "").replace(/\s+/g, " ");
        const x = m.get(key) ?? { text: t, n: 0, heard: typeof r.onboarding.heard === "string" ? r.onboarding.heard : null };
        x.n++; m.set(key, x);
      }
      return [...m.values()].sort((a, b) => b.n - a.n || a.text.localeCompare(b.text)).slice(0, 30);
    })(),
    goal_others: answered.filter((r) => typeof r.onboarding.goal_other === "string" && r.onboarding.goal_other.trim()).sort((a, b) => String(b.onboarding.completed_at).localeCompare(String(a.onboarding.completed_at))).slice(0, 40).map((r) => String(r.onboarding.goal_other)),
    first_makes: answered.filter((r) => typeof r.onboarding.first_make === "string").sort((a, b) => String(b.onboarding.completed_at).localeCompare(String(a.onboarding.completed_at))).slice(0, 12).map((r) => String(r.onboarding.first_make)),
  };
}
