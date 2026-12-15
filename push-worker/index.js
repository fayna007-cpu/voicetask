// VoiceTask Push Notification Worker
// Deploy to Cloudflare Workers (free tier)
// Secrets needed: VAPID_PUBLIC_KEY, VAPID_PRIVATE_JWK, VAPID_SUBJECT

// ── Helpers ────────────────────────────────────────────────────────────────────
function b64u(arr){return btoa(String.fromCharCode(...arr)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=/g,'');}
function b64uDec(s){const b=s.replace(/-/g,'+').replace(/_/g,'/');const p=b.padEnd(b.length+(4-b.length%4)%4,'=');return Uint8Array.from(atob(p),c=>c.charCodeAt(0));}
function concat(...a){const t=a.reduce((s,x)=>s+x.length,0),r=new Uint8Array(t);let o=0;for(const x of a){r.set(x,o);o+=x.length;}return r;}
async function hmac(key,data){const k=await crypto.subtle.importKey('raw',key,{name:'HMAC',hash:'SHA-256'},false,['sign']);return new Uint8Array(await crypto.subtle.sign('HMAC',k,data));}
async function hkdf(ikm,salt,info,len){const prk=await hmac(salt,ikm);return(await hmac(prk,concat(info,new Uint8Array([1])))).slice(0,len);}

// ── Web Push Encryption RFC 8291 ───────────────────────────────────────────────
async function encrypt(sub, payload) {
  const p256dh=b64uDec(sub.keys.p256dh), auth=b64uDec(sub.keys.auth);
  const eph=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
  const ephPub=new Uint8Array(await crypto.subtle.exportKey('raw',eph.publicKey));
  const recvPub=await crypto.subtle.importKey('raw',p256dh,{name:'ECDH',namedCurve:'P-256'},false,[]);
  const shared=new Uint8Array(await crypto.subtle.deriveBits({name:'ECDH',public:recvPub},eph.privateKey,256));
  const salt=crypto.getRandomValues(new Uint8Array(16));
  const ikm=await hkdf(shared,auth,concat(new TextEncoder().encode('WebPush: info\0'),p256dh,ephPub),32);
  const cek=await hkdf(ikm,salt,new TextEncoder().encode('Content-Encoding: aes128gcm\0'),16);
  const nonce=await hkdf(ikm,salt,new TextEncoder().encode('Content-Encoding: nonce\0'),12);
  const aes=await crypto.subtle.importKey('raw',cek,{name:'AES-GCM'},false,['encrypt']);
  const ct=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv:nonce},aes,concat(new TextEncoder().encode(payload),new Uint8Array([2]))));
  return concat(salt,new Uint8Array([0,0,16,0]),new Uint8Array([65]),ephPub,ct);
}

// ── VAPID JWT ──────────────────────────────────────────────────────────────────
async function vapidAuth(endpoint,pub,privJwk,subject){
  const origin=new URL(endpoint).origin,now=Math.floor(Date.now()/1000);
  const e=o=>btoa(JSON.stringify(o)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=/g,'');
  const input=`${e({typ:'JWT',alg:'ES256'})}.${e({aud:origin,exp:now+43200,sub:subject})}`;
  const key=await crypto.subtle.importKey('jwk',JSON.parse(privJwk),{name:'ECDSA',namedCurve:'P-256'},false,['sign']);
  const sig=b64u(new Uint8Array(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,new TextEncoder().encode(input))));
  return `vapid t=${input}.${sig},k=${pub}`;
}

// ── Send push ──────────────────────────────────────────────────────────────────
// notif shape: {title, body, actions?, payload?, requireInteraction?, tag?}
// - payload carries {type, id, stage} so the SW can filter by IDB status and
//   route notificationclick to the right deep link.
// - actions: array of {action, title} — SW passes to showNotification.
async function sendPush(sub,notif,env){
  // V53 lock-screen text: strip emoji (ADDENDUM 1 #3 + cleanup of old emoji titles), collapse spaces, clamp
  // title<=40 / body<=90, no trailing ellipsis.
  const _ne=s=>String(s||'').replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}️\u{1F1E6}-\u{1F1FF}]/gu,'').replace(/\s+/g,' ').trim();
  const body={
    title:_ne(notif.title||'Alfred').slice(0,40),body:_ne(notif.body).slice(0,90),
    icon:'./icon.svg',badge:'./icon.svg',dir:'rtl',vibrate:[200,100,200]
  };
  if(notif.actions&&Array.isArray(notif.actions))body.actions=notif.actions;
  if(notif.payload)body.payload=notif.payload;
  if(notif.requireInteraction)body.requireInteraction=true;
  if(notif.tag)body.tag=notif.tag;
  const payload=JSON.stringify(body);
  const [enc,auth]=await Promise.all([encrypt(sub,payload),vapidAuth(sub.endpoint,env.VAPID_PUBLIC_KEY,env.VAPID_PRIVATE_JWK,env.VAPID_SUBJECT)]);
  // Urgency 'high' so reminders wake the device promptly (was absent -> 'normal' default, which can let
  // the push service batch/delay delivery — the ~2-min lateness owners saw). TTL 1 day keeps a sensible window.
  return fetch(sub.endpoint,{method:'POST',headers:{Authorization:auth,'Content-Type':'application/octet-stream','Content-Encoding':'aes128gcm',TTL:'86400',Urgency:'high'},body:enc});
}

// Cache-Control:no-store on EVERY response (incl. OPTIONS, /health, errors) so no client ever caches a stale version.
const CORS={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'Content-Type','Access-Control-Allow-Methods':'POST,OPTIONS','Cache-Control':'no-store'};
const JH={...CORS,'Content-Type':'application/json'};
const json=(obj,status)=>new Response(JSON.stringify(obj),{status:status||200,headers:JH});
// parse the body, returning {ok:false} on malformed JSON (-> 400, never a 500 for bad client input)
async function readJson(req){try{return {ok:true,data:await req.json()};}catch(_){return {ok:false};}}

// ── Worker ─────────────────────────────────────────────────────────────────────
export default {
  async fetch(req,env){
   try{
    if(req.method==='OPTIONS')return new Response(null,{headers:CORS});
    const url=new URL(req.url);
    const path=url.pathname;

    // GET /health — capability probe (no secrets); always fresh (no-store via CORS).
    if(path==='/health'){
      if(req.method!=='GET'&&req.method!=='HEAD')return json({error:'method not allowed'},405);
      return json({version:'2026-12-02a',routes:['subscribe','schedule','cleanup','send-now']});
    }

    // the POST endpoints: parse the body ONCE here -> malformed JSON is a 400, never a 500 (W3)
    const POST_ROUTES={'/subscribe':1,'/schedule':1,'/cleanup':1,'/send-now':1};
    if(POST_ROUTES[path]){
      if(req.method!=='POST')return json({error:'method not allowed, use POST'},405);
      const parsed=await readJson(req);
      if(!parsed.ok)return json({error:'invalid JSON body'},400);
      const body=parsed.data||{};

      // POST /subscribe — store push subscription
      if(path==='/subscribe'){
        if(!body.userId||!body.subscription)return json({error:'userId and subscription required'},400);
        await env.KV.put(`sub:${body.userId}`,JSON.stringify(body.subscription),{expirationTtl:86400*365});
        return json({ok:true});
      }

      // POST /schedule — store scheduled notifications (also persists actions/payload/requireInteraction/tag)
      if(path==='/schedule'){
        const {userId,notifications}=body;
        if(!userId||!Array.isArray(notifications))return json({error:'userId and notifications[] required'},400);
        let stored=0;
        for(const n of notifications){
          if(!n||!n.id||!n.fireAt)continue;                    // skip a malformed entry rather than throw
          const ttl=Math.max(60,Math.ceil((new Date(n.fireAt)-Date.now())/1000)+3600);
          const rec={userId,title:n.title,body:n.body,fireAt:n.fireAt};
          if(n.actions)rec.actions=n.actions;
          if(n.payload)rec.payload=n.payload;
          if(n.requireInteraction)rec.requireInteraction=true;
          if(n.tag)rec.tag=n.tag;
          // V53 envelope fields: the cron uses these to enforce lock-screen quiet hours + 3/day cap + priority.
          if(n.level)rec.level=n.level;
          if(n.alfred!==undefined)rec.alfred=!!n.alfred;
          if(n.userSet)rec.userSet=true;                        // user-set reminders bypass cap + quiet hours
          if(n.priority!=null)rec.priority=n.priority;           // higher survives the 3/day lock cap
          if(n.channelLock!==undefined)rec.channelLock=!!n.channelLock;
          if(n.quietBypass)rec.quietBypass=true;                 // time-anchored moments (3,4,15) bypass quiet hours, still capped
          if(n.moment)rec.moment=n.moment;                       // 'rest_end' backup is exempt from the cap
          await env.KV.put(`notif:${n.id}`,JSON.stringify(rec),{expirationTtl:ttl});
          stored++;
        }
        // KV-budget: lower meta:sched.nextDue so the cron scans when these fire (read-modify-write; a lost update only makes
        // nextDue later and is healed by the cron's SAFETY reconcile). Only ever lowers nextDue — never hides an earlier item.
        try{ var _earliest=Math.min.apply(null,notifications.filter(function(n){return n&&n.fireAt;}).map(function(n){return +new Date(n.fireAt);}));
          if(isFinite(_earliest)){ var _m=null; try{_m=JSON.parse(await env.KV.get('meta:sched')||'null');}catch(_){_m=null;}
            if(!_m||_m.nextDue==null||_earliest<_m.nextDue) await env.KV.put('meta:sched',JSON.stringify({nextDue:_earliest}),{expirationTtl:172800}); } }catch(_){}
        return json({ok:true,stored});
      }

      // POST /cleanup — delete this user's stored notifs NOT in validIds (cancels the pending unlock+rescue on start)
      if(path==='/cleanup'){
        const {userId,validIds=[],cancelIds}=body;
        if(!userId)return json({error:'userId required'},400);
        // V53 cancel-by-id: delete exactly these pending pushes — used when the client will show the event in-app,
        // or when the trigger no longer holds (workout started, task done, workout moved/deleted).
        if(Array.isArray(cancelIds)&&cancelIds.length){
          let c=0;
          for(const id of cancelIds){try{const raw=await env.KV.get(`notif:${id}`);if(raw){const n=JSON.parse(raw);if(n&&n.userId===userId){await env.KV.delete(`notif:${id}`);c++;}}}catch(_){}}
          return json({ok:true,deleted:c,mode:'cancel'});
        }
        const valid=new Set(Array.isArray(validIds)?validIds:[]);
        const list=await env.KV.list({prefix:'notif:'});
        let deleted=0;
        // W1 FIX: sequential + per-entry try/catch. A single non-JSON legacy value used to throw here with no
        // catch -> the bare 500 "error code 1101" + no CORS. Now one bad key is skipped, never aborting the request.
        for(const {name} of list.keys){
          try{
            const raw=await env.KV.get(name);if(!raw)continue;
            let n;try{n=JSON.parse(raw);}catch(_){continue;}
            if(n&&n.userId===userId&&!valid.has(name.slice(6))){await env.KV.delete(name);deleted++;}
          }catch(_){/* one key failing never fails the whole cleanup */}
        }
        return json({ok:true,deleted});
      }

      // POST /send-now — immediately send a push (test); accepts the optional v2 shape
      if(path==='/send-now'){
        const {userId}=body;
        if(!userId)return json({error:'userId required'},400);
        const sub=JSON.parse(await env.KV.get(`sub:${userId}`)||'null');
        if(!sub)return json({error:'no subscription for '+userId},404);
        const r=await sendPush(sub,{title:body.title||'🧪 Test',body:body.body||'immediate test',actions:body.actions,payload:body.payload,requireInteraction:body.requireInteraction,tag:body.tag},env);
        return json({status:r.status,ok:r.ok});
      }
    }

    // GET /debug?userId=... — invented data only; no raw endpoint echoed back
    if(path==='/debug'&&req.method==='GET'){
      const userId=url.searchParams.get('userId')||'anon';
      const sub=await env.KV.get(`sub:${userId}`);
      // KV-budget: NO list() in this client-facing path. The 7-day per-family delivery counters are read by key (gets only)
      // and surfaced through this EXISTING status path (no new endpoint) for the client's "מצב התראות" counter.
      const ymdTZ=ts=>{try{return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Jerusalem'}).format(ts);}catch(_){return new Date(ts).toISOString().slice(0,10);}};
      const deliveryStats={};
      for(let d=0;d<7;d++){const day=ymdTZ(Date.now()-d*86400000);try{const s=await env.KV.get(`stats:${userId}:${day}`);if(s)deliveryStats[day]=JSON.parse(s);}catch(_){}}
      return json({hasSubscription:!!sub,deliveryStats});
    }

    return json({error:'not found',path},404);
   }catch(e){
    // W2: ANY unexpected failure returns JSON {error} + CORS + no-store — never a bare 1101 without CORS
    return json({error:'server error',detail:String((e&&e.message)||e)},500);
   }
  },

  // Runs every minute — sends due notifications
  async scheduled(_,env){
    const now=Date.now();
    // ── KV-BUDGET GATE (free plan: ~1000 list/day). A single meta key holds the earliest due time; when nothing is due
    // we return after ONE get — no list, no put. We list ONLY on a due minute or on every 5th wall-clock minute (the
    // stateless lost-update fallback). Missing/invalid meta -> always scan.
    const effMs=n=>Math.max(+new Date(n.fireAt),+(n.nextAttempt||0));   // retry backoff is respected in due-selection
    let _meta=null; try{_meta=JSON.parse(await env.KV.get('meta:sched')||'null');}catch(_){_meta=null;}
    // STATELESS safety: scan on the exact due minute (nextDue<=now), on every 5th wall-clock minute (recovers a lost
    // nextDue update within 5 min — under the 10-min at-time window), or when meta is missing. No lastScan is stored.
    const mod5=(new Date(now).getMinutes()%5===0);
    if(_meta&&_meta.nextDue!=null&&now<_meta.nextDue&&!mod5) return;   // idle tick between reconciles: ONE get total
    let list; try{ list=await env.KV.list({prefix:'notif:'}); }catch(e){ console.error('KV.list failed:',e); return; }   // quota/transient: do NOT advance meta, delete or mark anything; the next tick retries
    const _deleted={};   // ids removed this tick (so nextDue recompute ignores them)
    // group DUE notifs by user so quiet hours + the 3/day lock cap + priority can be enforced per user
    const due={}, allItems=[];
    for(const {name} of list.keys){
      let notif;try{notif=JSON.parse(await env.KV.get(name)||'null');}catch(_){continue;}
      if(!notif)continue;
      allItems.push({name,notif});
      if(effMs(notif)>now)continue;
      (due[notif.userId]=due[notif.userId]||[]).push({key:name,notif});
    }
    const hourTZ=ts=>{try{return +new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Jerusalem',hour:'2-digit',hour12:false}).formatToParts(ts).find(p=>p.type==='hour').value;}catch(_){return new Date(ts).getHours();}};
    const ymdTZ=ts=>{try{return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Jerusalem'}).format(ts);}catch(_){return new Date(ts).toISOString().slice(0,10);}};
    // BUDGET + TIERS (Part2 #2): the workout journey + user-set + rest-end + missed(warn) are EXEMPT (never counted).
    // Everything else shares 5/day by tier; higher tiers are filled first (processed in tier order each run, FIFO within).
    // T2 = task/routine at time (mostly userSet->exempt), evening-before, one morning summary · T3 = gcal "עוד מעט"
    // (max 2/day), weekly/morning-after/day summaries, before-time · T4 = generic. Quiet hours still apply (missed obeys quiet).
    const tierOf=n=>{const m=n.moment||'';
      if(n.userSet||m==='rest_end'||/^(rescue|r_miss|time_to_go|card_open|workout_morning|half_hour)$/.test(m))return 0;
      if(/^(evening_before|r_evening_before|r_morning_summary)$/.test(m))return 2;
      if(/^(weekly_summary|morning_after|r_day_summary|r_before_time|fridayTeaser|weeklyReview|backup)$/.test(m))return 3;
      return 4;};
    // ── delivery-reliability helpers (Batch-5 worker fix) ──────────────────────────────────────────
    // family = the leading push-id prefix (wk_<stage> kept whole), for per-family counters + the relevance window.
    const famOf=id=>{const m=String(id).match(/^(wk_[a-zA-Z]+|fup_task|fup_r|tmorning|overdue|mhead|mearly|mrepeat|mend|tat|task|rmorning|rslot|gcal_[a-z]+|gcal|bill[_a-z]*)/);return m?m[1]:(String(id).split('_')[0]||'other');};
    // relevance window: a "now"/"still-waiting" at-time ask is useless more than 10 min late; everything else keeps value ~30 min.
    const relWindowMs=fam=>/^(tat|mrepeat|wk_timetogo|wk_repeat)$/.test(fam)?600000:1800000;
    const isMorningFam=fam=>/^(tmorning|rmorning)$/.test(fam);
    // next 07:00 Asia/Jerusalem as an ISO string (defer morning drops instead of discarding them)
    const next7=ts=>{const base=ymdTZ(ts),h=hourTZ(ts);const ymd=(h>=7)?ymdTZ(ts+86400000):base;return new Date(ymd+'T07:00:00+02:00').toISOString();};
    for(const userId in due){
      const sub=JSON.parse(await env.KV.get(`sub:${userId}`)||'null');
      const today=ymdTZ(now), budKey=`budget:${userId}:${today}`, gpKey=`gcalpre:${userId}:${today}`;
      let budget=+(await env.KV.get(budKey)||0), gpre=+(await env.KV.get(gpKey)||0);
      const statsKey=`stats:${userId}:${today}`;
      let stats={}; try{stats=JSON.parse(await env.KV.get(statsKey)||'{}')||{};}catch(_){stats={};}
      const bump=(fam,k)=>{ (stats[fam]=stats[fam]||{}); stats[fam][k]=(stats[fam][k]||0)+1; };
      const items=due[userId].map(x=>{const id=x.key.replace(/^notif:/,'');return {key:x.key,notif:x.notif,id,tier:(/^gcal_/.test(id)?3:tierOf(x.notif)),gcalPre:/^gcal_p_/.test(id)};})
        .sort((a,b)=>a.tier-b.tier||(new Date(a.notif.fireAt)-new Date(b.notif.fireAt)));   // higher tier (lower number) first
      for(const {key,notif,tier,gcalPre,id} of items){
        const fam=famOf(id);
        const lock=notif.channelLock!==false, alfred=notif.alfred!==false;
        const quietOk=notif.userSet||notif.moment==='rest_end'||notif.quietBypass;
        const hr=hourTZ(now);
        // (3) quiet-hours / budget DROP of a non-exempt family: never a silent KV.delete.
        let drop=null;
        if(alfred&&lock){
          if((hr>=22||hr<7)&&!quietOk)drop='quiet';
          else if(tier>=2){ if(gcalPre&&gpre>=2)drop='budget'; else if(budget>=5)drop='budget'; }
        }
        if(drop){
          if(drop==='quiet'&&(isMorningFam(fam)||fam==='overdue')){      // morning families + overdue_ defer to the next 07:00
            notif.fireAt=next7(now); notif.deferred=(notif.deferred||0)+1;
            const ttl=Math.max(60,Math.ceil((new Date(notif.fireAt)-now)/1000)+3600);
            try{ await env.KV.put(key,JSON.stringify(notif),{expirationTtl:ttl}); bump(fam,'deferred'); }catch(_){}
          } else {                                                       // others: record the reason, then fire-once
            bump(fam,'dropped:'+drop);
            await env.KV.delete(key); _deleted[key]=1;
          }
          continue;
        }
        if(!sub){ await env.KV.delete(key); _deleted[key]=1; continue; }  // no subscription -> nothing to retry against
        // (1) SEND; delete ONLY on a confirmed success. (2) transient failure -> keep + retry, bounded by the window.
        let ok=false, expired=false;
        try{ const r=await sendPush(sub,notif,env); ok=(r.status>=200&&r.status<300); expired=(r.status===404||r.status===410); if(expired)await env.KV.delete(`sub:${userId}`); }
        catch(e){ console.error('sendPush failed:',e); }
        if(ok){
          bump(fam,'sent');
          if(tier>=2&&alfred&&lock){ budget++; if(gcalPre)gpre++; }      // budget consumed only on a real send
          await env.KV.delete(key); _deleted[key]=1;
        } else if(expired){
          bump(fam,'failed:expired'); await env.KV.delete(key); _deleted[key]=1;   // 404/410 -> dead subscription, no retry
        } else {
          const age=now-new Date(notif.fireAt).getTime(), win=relWindowMs(fam);
          // (retry) the item is kept but NOT re-written every minute: store the next-attempt time and skip it until then,
          // so a failing push writes once per backoff, not once per tick. Cap at MAX_RETRY re-puts (then drop + failed).
          if(age>win||(notif.attempts||0)>=5){ bump(fam,'failed'); await env.KV.delete(key); _deleted[key]=1; }   // past the window OR cap -> drop + record failed
          else{ notif.attempts=(notif.attempts||0)+1; notif.nextAttempt=now+120000;   // retry in ~2 min (effMs() keeps it out of due-selection until then)
                try{ await env.KV.put(key,JSON.stringify(notif),{expirationTtl:Math.max(60,Math.ceil((win-age)/1000)+180)}); }catch(_){} }
        }
      }
      // KV write volume per user per tick: 2 counter puts (budget+gcalpre) + 1 stats put (batched: bump() mutates memory,
      // one put here) + one put per DEFERRED item + at most MAX_RETRY(5) puts per still-failing item + the fire-once deletes.
      try{await env.KV.put(budKey,String(budget),{expirationTtl:172800});await env.KV.put(gpKey,String(gpre),{expirationTtl:172800});}catch(_){}
      try{await env.KV.put(statsKey,JSON.stringify(stats),{expirationTtl:604800});}catch(_){}   // (5) per-family counters, ONE put per user per tick, 7-day TTL
    }
    // recompute the earliest upcoming effective time across every remaining notif (deleted ones ignored; kept retries carry
    // their nextAttempt, deferred ones their new fireAt) and store it, so the next idle ticks return after a single get.
    let nextDue=null;
    for(const it of allItems){ if(_deleted[it.name])continue; const t=effMs(it.notif); if(nextDue==null||t<nextDue)nextDue=t; }
    if(!_meta||_meta.nextDue!==nextDue){ try{ await env.KV.put('meta:sched',JSON.stringify({nextDue:nextDue}),{expirationTtl:172800}); }catch(_){} }   // write only when it changes (no put on a quiet %5 reconcile)
  }
};
