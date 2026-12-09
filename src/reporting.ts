import type { Express } from "express";
import { filterVisibleSlots } from "./auth.js";
import { loadSlots, ptNow, ptDateTimeToUtc } from "./publer-schedule.js";
import { fetchCompactSnapshots } from "./analytics-util.js";

export const MIN_REPORT_DATE="2026-09-05";
export const shiftDay=(day:string,n:number)=>new Date(Date.parse(day+"T12:00:00Z")+n*86400000).toISOString().slice(0,10);
export function resolveRange(query:any,now=new Date()){
  const today=ptNow(now).ymd;
  const from=String(query.from??shiftDay(today,-6)),to=String(query.to??today);
  for(const day of [from,to])if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isFinite(Date.parse(day))||new Date(day).toISOString().slice(0,10)!==day)throw new Error("invalid_date");
  if(from<MIN_REPORT_DATE||from>to||to>today||Date.parse(to)-Date.parse(from)>365*86400000)throw new Error("invalid_date_range");
  return {from,to,start:ptDateTimeToUtc(from,"00:00").toISOString(),end:ptDateTimeToUtc(shiftDay(to,1),"00:00").toISOString(),timezone:"America/Los_Angeles"};
}
export async function paged(fetchPage:(a:number,b:number)=>PromiseLike<any>,size=1000,maxPages=100){
  const rows:any[]=[];
  for(let i=0;i<maxPages;i++){
    const r=await fetchPage(i*size,(i+1)*size-1);
    if(r.error)throw r.error;
    rows.push(...(r.data??[]));
    if((r.data??[]).length<size)return rows;
  }
  throw new Error("report_too_large_choose_shorter_range");
}
const num=(v:any)=>v===null||v===undefined||v===""?null:Number.isFinite(Number(v))?Number(v):null;
const safeLink=(v:any)=>typeof v==="string"&&/^https:\/\/(www\.)?(instagram\.com|tiktok\.com)\//.test(v)?v:null;
// Publer stores a poster frame per post; only the small variant is publicly readable.
// dashboard_report_snapshots projects it as raw.thumbnail; full Publer rows carry raw.media[].thumbnails.
export function publerThumbnail(raw:any):string|null{
  const ok=(u:any)=>typeof u==="string"&&/^https:\/\/cdn\.publer\.com\//.test(u)?u:null;
  if(raw?.thumbnail)return ok(raw.thumbnail);
  const media=raw?.media?.[0];if(!media)return null;
  const idx=Number.isInteger(media.default_thumbnail)?media.default_thumbnail:0;
  return ok(media.thumbnails?.[idx]?.small??media.thumbnails?.[0]?.small);
}
const metrics=["video_views","reach","likes","comments","shares","saves"] as const;
const sumKnown=(rows:any[],key:string)=>{const values=rows.map(r=>num(r[key])).filter(v=>v!==null) as number[];return values.length?values.reduce((a,b)=>a+b,0):null;};
const identity=(r:any)=>`${r.phone_slot}|${r.publer_post_id}`;
// Platform identity shared by Publer and live sources: Instagram shortcode or TikTok video id.
export function platformKey(link:any):string|null{
  if(typeof link!=="string")return null;
  let m=link.match(/instagram\.com\/(?:[^/?#]+\/)?(?:reel|reels|p|tv)\/([A-Za-z0-9_-]+)/);if(m)return `ig:${m[1]}`;
  m=link.match(/tiktok\.com\/@[^/?#]+\/video\/(\d+)/);if(m)return `tt:${m[1]}`;
  return null;
}
// Live numbers win while they are no more than 6 hours older than Publer's latest capture.
export const LIVE_PREFERENCE_MS=6*3600_000;
type ReportArgs=[slots:any[],logs:any[],snapshots:any[],range:ReturnType<typeof resolveRange>,live?:any[],liveAccounts?:any[],now?:Date];
/** The report, built in one go. For the routes and the warmer use buildReportYielding: this one holds the server
 *  for as long as it takes (about a second for 30 days of every account). */
export function buildReport(...args:ReportArgs){
  const steps=buildReportSteps(...args);let r=steps.next();while(!r.done)r=steps.next();return r.value;
}
/** The same report, built in slices: after every `sliceMs` of work the server gets to answer whoever is waiting
 *  before the next slice starts. A long report can then never freeze the API (Nov 12 2026: the warmer's 30-day
 *  report held every request for 16 to 22 seconds, every eight minutes). */
export async function buildReportYielding(args:ReportArgs,sliceMs=12,stats?:{longest_ms:number;work_ms:number;pauses:number}):Promise<ReturnType<typeof buildReport>>{
  const steps=buildReportSteps(...args);let at=performance.now(),last=at,r=steps.next();
  const note=()=>{const now=performance.now();if(stats){stats.longest_ms=Math.max(stats.longest_ms,now-last);stats.work_ms+=now-last;}last=now;return now;};
  while(!r.done){
    // `longest_ms` is the longest stretch between two places the build could have paused (one sort, at worst)
    if(note()-at>=sliceMs){await new Promise<void>(go=>setImmediate(go));at=last=performance.now();if(stats)stats.pauses++;}
    r=steps.next();
  }
  note();
  return r.value;
}
/** How many readings are handled between two places where the yielding build may pause. */
const STEP=1500;
function* buildReportSteps(slots:any[],logs:any[],snapshots:any[],range:ReturnType<typeof resolveRange>,live:any[]=[],liveAccounts:any[]=[],now=new Date()){
  const allowed=new Set(slots.map(s=>s.phone_slot));
  logs=logs.filter(l=>allowed.has(l.phone_slot)&&l.slot_local_date>=range.from&&l.slot_local_date<=range.to);
  // Every reading's time is parsed once (`t`, in ms) and reused by the sorts and the day buckets below: parsing it
  // again in each comparison, on some 120,000 readings for 30 days, was seconds of work with the server held.
  const startMs=Date.parse(range.start),endMs=Date.parse(range.end);
  const prep=function*(rows:any[],source:string){
    const out:any[]=[];let n=0;
    for(const s of rows){if(++n%STEP===0)yield;if(!allowed.has(s.phone_slot))continue;const t=Date.parse(s.captured_at);if(!(t<endMs))continue;out.push({...s,source,captured_at:new Date(t).toISOString(),t});}
    yield;
    return out.sort((a,b)=>a.t-b.t||Number(a.id)-Number(b.id));
  };
  snapshots=yield* prep(snapshots,"publer");yield;live=yield* prep(live,"live");yield;
  let n=0;
  const alias=new Map<string,string>();
  // A reading's post key is worked out once (`k`) and read back everywhere after: it used to be rebuilt, with its
  // link patterns, three times per reading.
  const keyOf=(s:any):string=>s.k;
  for(const s of snapshots){if(++n%STEP===0)yield;const raw=s.raw??{},pkLink=platformKey(raw.post_link),pkId=platformKey(s.publer_post_id),pk=pkLink??pkId;
    const k=s.k=pk?`${s.phone_slot}|${pk}`:identity(s);
    // raw.old_id is the Publer post id our publisher recorded; TikTok posts often have no permalink in the log.
    for(const id of [s.publer_post_id,raw.id,raw.post_link,raw.old_id,pkLink,pkId])if(id)alias.set(`${s.phone_slot}|${id}`,k);}
  for(const s of live){if(++n%STEP===0)yield;const k=s.k=`${s.phone_slot}|${s.provider==="instagram"?"ig":"tt"}:${s.platform_post_id}`;
    for(const id of [s.publer_post_id,s.post_link,platformKey(s.post_link)])if(id)alias.set(`${s.phone_slot}|${id}`,k);}
  // One timeline per post and per source. Publer and the public profile count views differently
  // (for TikTok, Publer's "views" are reach), so a change is only ever measured between two
  // readings from the same source. When both sources observe a post on the same Pacific day,
  // the live readings are used for that day and the Publer readings are set aside.
  yield;
  const timeline=[...snapshots,...live]
    .sort((a,b)=>a.t-b.t||(a.source===b.source?Number(a.id)-Number(b.id):a.source==="publer"?-1:1));
  // One bucket per Pacific day; a single-day range (Today, Yesterday) is bucketed by Pacific hour instead,
  // "YYYY-MM-DDTHH", so the chart has a shape instead of one point. A DST day folds its repeated hour into
  // one bucket and leaves its skipped hour empty.
  const hourly=range.from===range.to;
  // Pacific time is a whole number of hours from UTC, so every reading in the same UTC hour has the same Pacific
  // day and hour: looked up once per hour, not once per reading.
  const ptHours=new Map<number,{ymd:string;hh:string}>();
  const ptOf=(t:number)=>{const h=Math.floor(t/3600_000);let p=ptHours.get(h);if(!p){const n=ptNow(new Date(t));p={ymd:n.ymd,hh:n.hhmm.slice(0,2)};ptHours.set(h,p);}return p;};
  const series:any[]=[];
  if(hourly)for(let h=0;h<24;h++)series.push({date:`${range.from}T${String(h).padStart(2,"0")}`,observed_views:null,observations:0,accounts:{}});
  else for(let d=range.from;d<=range.to;d=shiftDay(d,1))series.push({date:d,observed_views:null,observations:0,accounts:{}});
  const dayMap=new Map(series.map(d=>[d.date,d]));
  const previous=new Map<string,any>(),latestPub=new Map<string,any>(),latestLive=new Map<string,any>();
  const gains=new Map<string,number[]>(),coverage={missing_baselines:0,corrections:0,snapshots:0,posts_with_metrics:0,live_snapshots:0};
  const missing=new Set<string>(),counted=new Set<string>();
  // Gains are grouped per Pacific day and post so that one source is chosen per day; each gain also
  // remembers its bucket (the day, or the hour on a single-day report) so it lands in the right point.
  type Gain={delta:number;bucket:string};
  type DayGains={phone_slot:string;live:Gain[];publer:Gain[];liveSeed?:Gain;publerSeed?:Gain};
  const byDay=new Map<string,Map<string,DayGains>>();
  yield;
  for(const s of timeline){
    if(++n%STEP===0)yield;
    const key=keyOf(s),v=num(s.video_views),track=`${key}|${s.source}`,old=previous.get(track),pt=ptOf(s.t),day=pt.ymd,bucket=hourly?`${pt.ymd}T${pt.hh}`:pt.ymd;
    const published=s.source==="live"?s.posted_at:(s.raw?.scheduled_at??s.raw?.published_at);
    if(s.captured_at>=range.start){coverage.snapshots++;if(s.source==="live")coverage.live_snapshots++;}
    // A reading without a view count neither counts nor moves the baseline.
    if(v===null)continue;
    if(s.captured_at>=range.start&&dayMap.has(bucket)){
      const posts=byDay.get(day)??new Map<string,DayGains>();byDay.set(day,posts);
      const g=posts.get(key)??{phone_slot:s.phone_slot,live:[],publer:[]};posts.set(key,g);
      if(old){
        const delta=v-Number(old.video_views);
        // A downward correction is excluded and the higher baseline is kept, so climbing back
        // to an earlier value is not counted as new views.
        if(delta<0)coverage.corrections++;else{g[s.source as "live"|"publer"].push({delta,bucket});counted.add(key);}
      } else if(published&&Date.parse(published)>=startMs&&Date.parse(published)<=s.t){
        // First reading of a post published inside the range: its whole count is new (used once per post).
        g[s.source==="live"?"liveSeed":"publerSeed"]={delta:v,bucket};counted.add(key);
      } else missing.add(key);
    }
    if(!old||v>=Number(old.video_views))previous.set(track,s);
  }
  yield;
  const seeded=new Set<string>();
  for(const day of hourly?[range.from]:series.map(d=>d.date)){
    for(const [key,g] of byDay.get(day)??[]){
      const src=g.live.length||g.liveSeed!==undefined?"live":"publer";
      const seed=src==="live"?g.liveSeed:g.publerSeed;
      const values=[...(seed!==undefined&&!seeded.has(key)?[seed]:[]),...g[src]];
      if(seed!==undefined)seeded.add(key);
      for(const {delta,bucket} of values){
        const d=dayMap.get(bucket);if(!d)continue;
        d.observed_views=(d.observed_views??0)+delta;d.observations++;
        d.accounts[g.phone_slot]=(d.accounts[g.phone_slot]??0)+delta;
        const own=gains.get(g.phone_slot);if(own)own.push(delta);else gains.set(g.phone_slot,[delta]);
      }
    }
  }
  // Hours of a single day that have already begun read 0 when nothing was observed; hours still ahead stay unknown.
  if(hourly)for(const d of series)if(d.observed_views===null&&ptDateTimeToUtc(range.from,`${d.date.slice(11,13)}:00`).getTime()<=now.getTime())d.observed_views=0;
  yield;
  for(const s of snapshots)latestPub.set(keyOf(s),s);
  for(const s of live)latestLive.set(keyOf(s),s);
  yield;
  coverage.missing_baselines=[...missing].filter(k=>!counted.has(k)).length;
  // Per-metric merge: the preferred source supplies each number; the other fills gaps
  // (for example Instagram shares and saves, which are not public, come from Publer).
  const merged=(key:string)=>{
    const L=latestLive.get(key),P=latestPub.get(key);
    if(!L&&!P)return null;
    const primary=L&&(!P||Date.parse(L.captured_at)>=Date.parse(P.captured_at)-LIVE_PREFERENCE_MS)?L:(P??L);
    const other=primary===L?P:L;let filled=false;
    const values=Object.fromEntries(metrics.map(k=>{let v=num(primary?.[k]);if(v===null&&other){v=num(other[k]);if(v!==null)filled=true;}return [k,v];}));
    return {values,captured_at:primary.captured_at,live_captured_at:L?.captured_at??null,publer_captured_at:P?.captured_at??null,
      metrics_source:primary===L?(filled?"live+publer":"live"):(filled?"publer+live":"publer"),
      link:safeLink(L?.post_link)??safeLink(P?.raw?.post_link)??safeLink(P?.publer_post_id),
      thumbnail:publerThumbnail(P?.raw),
      caption:P?.raw?.text??P?.raw?.caption??L?.caption??null,
      at:P?.raw?.scheduled_at??P?.raw?.published_at??L?.posted_at??null};
  };
  const lookup=(l:any)=>alias.get(`${l.phone_slot}|${l.publer_post_link}`)??alias.get(`${l.phone_slot}|${platformKey(l.publer_post_link)}`)??alias.get(`${l.phone_slot}|${l.publer_post_id}`)??null;
  const liveBySlot=new Map(liveAccounts.map(a=>[a.phone_slot,a]));
  const posts:any[]=[],postKeys=new Set<string>(),matched=new Set<string>();
  const empty={values:Object.fromEntries(metrics.map(k=>[k,null])),captured_at:null,live_captured_at:null,publer_captured_at:null,metrics_source:null,link:null,thumbnail:null,caption:null,at:null};
  for(const l of logs.filter(l=>l.status==="published")){
    if(++n%STEP===0)yield;
    const key=`${l.phone_slot}|${l.publer_post_id??l.publer_post_link??l.queue_id??`${l.slot_local_date}:${l.slot_index}`}`;
    if(postKeys.has(key))continue;postKeys.add(key);
    const k=lookup(l),m=(k&&merged(k))||empty;
    if(k)matched.add(k);
    const publishedAt=new Date(l.updated_at??l.attempted_at).toISOString(),acct=liveBySlot.get(l.phone_slot);
    // If the hourly public check ran successfully an hour or more after publishing and still could not
    // see this video, it is probably not publicly visible yet (for example under platform review).
    const visibility=m.live_captured_at?"public":acct?.last_pulled_at&&String(acct.last_status??"").startsWith("ok")&&
      Date.parse(acct.last_pulled_at)-Date.parse(publishedAt)>=3600_000?"not_found_publicly":null;
    posts.push({id:key,phone_slot:l.phone_slot,post_link:safeLink(l.publer_post_link)??m.link,
      published_at:publishedAt,caption:l.caption_used??m.caption,thumbnail:m.thumbnail,
      status:"published",recorded_by:"publisher",captured_at:m.captured_at,live_captured_at:m.live_captured_at,
      publer_captured_at:m.publer_captured_at,metrics_source:m.metrics_source,public_visibility:visibility,...m.values});
  }
  yield;
  for(const key of new Set([...latestPub.keys(),...latestLive.keys()])){
    if(++n%STEP===0)yield;
    if(matched.has(key))continue;
    const m=merged(key)!,phone_slot=(latestPub.get(key)??latestLive.get(key)).phone_slot;
    if(!m.at||Date.parse(m.at)<Date.parse(range.start)||Date.parse(m.at)>=Date.parse(range.end))continue;
    posts.push({id:key,phone_slot,post_link:m.link,published_at:new Date(m.at).toISOString(),caption:m.caption,thumbnail:m.thumbnail,
      status:"provider_analytics",recorded_by:"analytics",captured_at:m.captured_at,live_captured_at:m.live_captured_at,
      publer_captured_at:m.publer_captured_at,metrics_source:m.metrics_source,public_visibility:m.live_captured_at?"public":null,...m.values});
  }
  yield;
  posts.sort((a,b)=>b.published_at.localeCompare(a.published_at));
  yield;
  coverage.posts_with_metrics=posts.filter(p=>p.captured_at).length;
  const accounts=slots.map(s=>{
    const attempts=logs.filter(l=>l.phone_slot===s.phone_slot).sort((a,b)=>Number(b.id)-Number(a.id));
    const windows=new Map<string,any[]>();
    for(const l of attempts){const k=`${l.slot_local_date}:${l.slot_index}`;windows.set(k,[...(windows.get(k)??[]),l]);}
    const unresolved=[...windows.values()].filter(ls=>!ls.some(l=>l.status==="published"));
    const own=posts.filter(p=>p.phone_slot===s.phone_slot),vs=gains.get(s.phone_slot);
    return {phone_slot:s.phone_slot,handle:s.handle,platform:s.provider,paused:s.paused,daily_target:s.daily_target,
      published:own.filter(p=>p.recorded_by==="publisher").length,posts:own.length,
      retry_windows:[...windows.values()].filter(ls=>ls.some(l=>l.status==="failed")&&ls.some(l=>l.status==="published")).length,
      attention:unresolved.length,observed_views:vs?.length?vs.reduce((a,b)=>a+b,0):null,
      known_post_views:sumKnown(own,"video_views"),metrics_available:own.filter(p=>p.captured_at).length,
      live:liveBySlot.has(s.phone_slot)?{username:liveBySlot.get(s.phone_slot).username,last_pulled_at:liveBySlot.get(s.phone_slot).last_pulled_at??null,
        ok:String(liveBySlot.get(s.phone_slot).last_status??"").startsWith("ok")}:null,
      not_found_publicly:own.filter(p=>p.public_visibility==="not_found_publicly").length,
      attempts:attempts.map(l=>({id:l.id,status:l.status,date:l.slot_local_date,slot_index:l.slot_index,
        planned_at:l.planned_at,at:l.attempted_at,error:l.error??null,post_link:safeLink(l.publer_post_link)}))};
  });
  return {range,checked_at:new Date().toISOString(),accounts,posts,series,coverage,
    totals:{accounts:accounts.length,published:accounts.reduce((n,a)=>n+a.published,0),
      attention:accounts.reduce((n,a)=>n+a.attention,0),attempts:logs.length,
      observed_views:sumKnown(accounts,"observed_views"),known_post_views:sumKnown(posts,"video_views"),
      latest_live_update:posts.map(p=>p.live_captured_at).filter(Boolean).sort().pop()??null,
      latest_publer_update:posts.map(p=>p.publer_captured_at).filter(Boolean).sort().pop()??null},
    notes:["View gains are changes observed between saved snapshots, attributed to the later capture day (capture hour for a single day); not exact time-of-view events.",
      "Missing baselines and downward metric corrections are excluded. Unknown metrics are not zero.",
      "Video totals use the latest available snapshot before the selected range ends. Daily history is an as-of view, not today's lifetime total.",
      "Views, likes and comments refresh about hourly from public profile data; Publer's insights refresh about once a day and fill in reach, and Instagram shares and saves."]};
}
export function registerReportingRoutes(app:Express,sbFn:()=>any,options:{warm?:boolean}={}){
  // A 7-day report over 18 accounts costs a 22k-row function call and ~800 KB; several screens ask for
  // the same ranges and poll. Results are kept per (accounts, range): 2 minutes for ranges that include
  // today, an hour for closed past ranges. Identical concurrent requests share one computation.
  // ?fresh=1 bypasses the cache (the Refresh button). The cache lives per app instance.
  const cache=new Map<string,{at:number;ttl:number;body:any}>(),inflight=new Map<string,Promise<any>>();
  let askedAt=0; // when someone last opened a report: the warmer only works while the screens are in use
  // One report is read from the database at a time, the shortest range first (Dec 9 2026): the operator's first screen
  // asks for seven ranges at once, the 30- and 90-day ones each a chain of 8-second calls, and with the warmer on top the
  // 2 GB database stopped answering and restarted. In line they take the same total time without the pile-up.
  const line=oneAtATime(),rest=new Map<string,number>();
  const days=(range:{start:string;end:string})=>Math.max(1,Math.round((Date.parse(range.end)-Date.parse(range.start))/86400_000));
  app.get("/api/v2/report",async(req,res)=>{
    askedAt=Date.now();
    try{
      const range=resolveRange(req.query),sb=sbFn();
      const visible=filterVisibleSlots(req,await loadSlots(sb));
      const requested=String(req.query.accounts??"").split(",").filter(Boolean);
      if(requested.some(id=>!visible.some(s=>s.phone_slot===id)))return res.status(403).json({error:"account_not_accessible"});
      const slots=requested.length?visible.filter(s=>requested.includes(s.phone_slot)):visible;
      if(!slots.length)return res.json(buildReport([],[],[],range));
      const ids=slots.map(s=>s.phone_slot);
      const key=`${[...ids].sort().join(",")}|${range.from}|${range.to}`,fresh=req.query.fresh==="1",hit=cache.get(key);
      if(!fresh&&hit&&Date.now()-hit.at<hit.ttl){res.set("Cache-Control","private, no-store").set("X-Report-Cache","hit");return res.json({...hit.body,cached_at:new Date(hit.at).toISOString()});}
      let pending=fresh?undefined:inflight.get(key);
      if(!pending){
        pending=line(days(range),()=>computeReport(sb,slots,ids,range)).then(result=>{
          cache.set(key,{at:Date.now(),ttl:range.to<ptNow().ymd?3600_000:120_000,body:result});
          if(cache.size>60)cache.delete(cache.keys().next().value as string);
          return result;
        }).finally(()=>inflight.delete(key));
        inflight.set(key,pending);
      }
      const result=await pending;
      res.set("Cache-Control","private, no-store").set("X-Report-Cache","miss").json(result);
    }catch(e:any){res.status(/^invalid_date/.test(e.message)?400:503).json({error:/report_too_large/.test(e.message)?"report_too_large_choose_shorter_range":/^invalid_date/.test(e.message)?e.message:"report_unavailable"});}
  });
  // Warmer: the operator's screens open with today, 7 and 30 days over every account, plus the previous
  // periods for the comparison. Recomputing those every 4 minutes keeps first loads at cache speed.
  // Warm entries live 6 minutes; closed past ranges an hour. Off in tests (options.warm).
  // Only while someone has opened a report in the last REPORT_WARM_IDLE_MS, and never at boot (Nov 28 2026): the 30-day
  // build reads ~250k analytics rows (8.4k more a day) in 6-8 s calls that hit the 8 s statement limit and split; every
  // 8 minutes all day, and after every restart, it held the shared database long enough that job claims, balances and
  // sign-up answers waited 14-30 s and Render answered 502. Nobody had opened a report in the week before.
  if(options.warm){
    const warmOnce=async()=>{
      if(!reportInUse(askedAt,Date.now()))return;
      try{
        const sb=sbFn(),slots=await loadSlots(sb);if(!slots.length)return;
        const ids=slots.map((s:any)=>s.phone_slot),today=ptNow().ymd;
        const ranges=[[today,today],[shiftDay(today,-6),today],[shiftDay(today,-29),today],[shiftDay(today,-13),shiftDay(today,-7)],[shiftDay(today,-59),shiftDay(today,-30)]]
          .map(([from,to])=>[from<MIN_REPORT_DATE?MIN_REPORT_DATE:from,to]).filter(([from,to])=>from<=to);
        for(const [from,to] of ranges){
          const key=`${[...ids].sort().join(",")}|${from}|${to}`,hit=cache.get(key);
          if(hit&&Date.now()-hit.at<hit.ttl-30_000)continue;
          // a range that was heavy or failed is left alone for an hour: rebuilding the 30-day one every 8 minutes is
          // what kept the database at its limit for the two hours after one visit
          if(!warmDue(rest.get(key),Date.now()))continue;
          try{
            const range=resolveRange({from,to});
            let ms=0;
            const result=await line(days(range),async()=>{const t0=Date.now();try{return await computeReport(sb,slots,ids,range);}finally{ms=Date.now()-t0;}});
            const heavy=ms>REPORT_HEAVY_MS;
            cache.set(key,{at:Date.now(),ttl:to<today||heavy?REPORT_HEAVY_REST_MS:6*60_000,body:result});
            if(heavy){rest.set(key,Date.now()+REPORT_HEAVY_REST_MS);console.warn(`[report] heavy range ${from}..${to}: ${ms} ms; kept for an hour, not warmed again until then`);}
          }catch(e:any){rest.set(key,Date.now()+REPORT_HEAVY_REST_MS);console.warn(`[report] warm failed for ${from}..${to} (left alone for an hour):`,e?.message??e);}
        }
      }catch(e:any){console.warn("[report] warm failed:",e?.message??e);}
    };
    setInterval(warmOnce,4*60_000).unref();
  }
}
/** A build this long ran into the database's 8-second statement limit at least once, or its read had to be split. */
export const REPORT_HEAVY_MS=8_000;
/** How long the warmer leaves a heavy or failed range alone, and how long a heavy warm answer is kept. */
export const REPORT_HEAVY_REST_MS=3600_000;
/** Whether the warmer may build a range now: not while it rests after a heavy or failed build. */
export function warmDue(restUntil:number|undefined,now:number):boolean{return !restUntil||now>=restUntil;}
/** A line for heavy work: one job runs at a time, and of those waiting the lightest goes next (ties: first come). */
export function oneAtATime(){
  const waiting:Array<{weight:number;seq:number;run:()=>void}>=[];
  let busy=false,seq=0;
  const next=()=>{
    if(busy||!waiting.length)return;
    let k=0;for(let i=1;i<waiting.length;i++)if(waiting[i].weight<waiting[k].weight||(waiting[i].weight===waiting[k].weight&&waiting[i].seq<waiting[k].seq))k=i;
    busy=true;waiting.splice(k,1)[0].run();
  };
  return <T>(weight:number,job:()=>Promise<T>):Promise<T>=>new Promise<T>((resolve,reject)=>{
    waiting.push({weight,seq:seq++,run:()=>{Promise.resolve().then(job).then(resolve,reject).finally(()=>{busy=false;next();});}});
    next();
  });
}
/** How long after the last report request the warmer keeps the operator's ranges warm. */
export const REPORT_WARM_IDLE_MS=2*3600_000;
/** Whether the warmer should work: a report was asked for within REPORT_WARM_IDLE_MS. */
export function reportInUse(askedAt:number,now:number):boolean{return askedAt>0&&now-askedAt<REPORT_WARM_IDLE_MS;}
/** The Pacific midnight nearest the middle of [start,end), as an ISO instant; null when none lies strictly inside. */
export function ptMidnightBetween(startMs:number,endMs:number):string|null{
  const day=ptNow(new Date((startMs+endMs)/2)).ymd;
  for(const d of [day,shiftDay(day,1),shiftDay(day,-1)]){const t=ptDateTimeToUtc(d,"00:00").getTime();if(t>startMs&&t<endMs)return new Date(t).toISOString();}
  return null;
}
async function computeReport(sb:any,slots:any[],ids:string[],range:ReturnType<typeof resolveRange>){
      const logs=await paged((a,b)=>sb.from("publer_publish_log")
        .select("id,phone_slot,queue_id,slot_local_date,slot_index,status,planned_at,attempted_at,updated_at,publer_post_id,publer_post_link,caption_used,error")
        .in("phone_slot",ids).gte("slot_local_date",range.from).lte("slot_local_date",range.to).order("id").range(a,b));
      const [r,lr,la]=await Promise.all([
        fetchCompactSnapshots((args)=>sb.rpc("dashboard_report_snapshots",args),ids,range.start,range.end,ptMidnightBetween)
          .then((data)=>({data,error:null as any}),(e:any)=>({data:null,error:e})),
        sb.rpc("dashboard_live_snapshots",{p_slots:ids,p_start:range.start,p_end:range.end}),
        sb.from("live_metric_accounts").select("phone_slot,username,last_pulled_at,last_status").in("phone_slot",ids)]);
      if(r.error)throw r.error;
      // Live metrics are an enhancement: if they are unavailable the report still loads from Publer.
      const liveOk=!lr.error&&!la.error;
      if(!liveOk)console.warn("[report] live metrics unavailable:",lr.error?.message??la.error?.message);
      // built in slices, so the API keeps answering while a large report is put together
      const stats={longest_ms:0,work_ms:0,pauses:0};
      const result:any=await buildReportYielding([slots,logs,r.data??[],range,liveOk?(lr.data??[]):[],liveOk?(la.data??[]):[]],12,stats);
      if(stats.longest_ms>250)console.warn(`[report] slow build ${JSON.stringify({from:range.from,to:range.to,longest_ms:Math.round(stats.longest_ms),work_ms:Math.round(stats.work_ms),pauses:stats.pauses})}`);
      result.live_metrics=liveOk?"available":"unavailable";
      return result;
}
