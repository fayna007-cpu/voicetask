const V = 'alfred-v83';
// deploy: journey push detection (4-min tolerance + nj routing) [v50]
const STATIC = ['./manifest.json', './icon.svg', './hebrew-time.js', './routine-schedule.js', './workout-core.js', './workout.js', './wk-copy.js', './wk-coach.js', './wk-mascot.js', './wk-brief.js', './wk-insights.js', './wk-inbox.js', './workout-live.js', './notify.js', './celebrate.js', './heebo.woff2', './heebo-latin.woff2', './heebo-latin-ext.woff2', './frank-ruhl.woff2'];
try { importScripts('./wk-inbox.js'); } catch (e) { }   // J9: the inbox store (WkInbox) is available in the SW too

// ═══════════════════════════════════════════════════════════════════
// Notif v2 — IDB shadow store access (mirrors index.html Stage 1 module)
// ═══════════════════════════════════════════════════════════════════
const NOTIF_DB_NAME='vt_notif_db';
const NOTIF_DB_VERSION=1;
const NOTIF_STORE='notif_state';
function _swOpenNotifDb(){
  return new Promise((res,rej)=>{
    try{
      const req=indexedDB.open(NOTIF_DB_NAME,NOTIF_DB_VERSION);
      req.onupgradeneeded=()=>{
        const db=req.result;
        if(!db.objectStoreNames.contains(NOTIF_STORE)){
          const os=db.createObjectStore(NOTIF_STORE,{keyPath:'key'});
          os.createIndex('type','type',{unique:false});
        }
      };
      req.onsuccess=()=>res(req.result);
      req.onerror=()=>rej(req.error);
    }catch(e){rej(e);}
  });
}
function _swIdbGet(key){
  return new Promise(async(res)=>{
    try{
      const db=await _swOpenNotifDb();
      const tx=db.transaction(NOTIF_STORE,'readonly');
      const req=tx.objectStore(NOTIF_STORE).get(key);
      req.onsuccess=()=>res(req.result||null);
      req.onerror=()=>res(null);
    }catch(_){res(null);}
  });
}
function _swIdbPut(record){
  return new Promise(async(res)=>{
    try{
      const db=await _swOpenNotifDb();
      const tx=db.transaction(NOTIF_STORE,'readwrite');
      tx.oncomplete=()=>res(true);
      tx.onerror=()=>res(false);
      tx.objectStore(NOTIF_STORE).put(record);
    }catch(_){res(false);}
  });
}
async function _swV2Enabled(){
  const rec=await _swIdbGet('meta:v2Enabled');
  return !!(rec&&rec.enabled);
}
// fix6/decision4: write the Notify delivery-ledger row ('shown') on push receipt, into the SAME IndexedDB the client
// envelope uses (notify.js: DB 'alfred-notif-ledger', store 'ledger', keyPath 'id'), so the center status line reflects
// pushes that arrived while the app was closed. Best-effort; never blocks the guaranteed showNotification.
function _swLedgerShown(id,meta){
  return new Promise((res)=>{
    try{
      const req=indexedDB.open('alfred-notif-ledger',1);
      req.onupgradeneeded=()=>{const db=req.result;if(!db.objectStoreNames.contains('ledger'))db.createObjectStore('ledger',{keyPath:'id'});};
      req.onsuccess=()=>{try{const db=req.result;if(!db.objectStoreNames.contains('ledger')){res(false);return;}const tx=db.transaction('ledger','readwrite');const os=tx.objectStore('ledger');const g=os.get(id);g.onsuccess=()=>{const r=g.result||{id:id};r.state='shown';r.shownAt=Date.now();if(meta)for(const k in meta)r[k]=meta[k];os.put(r);};tx.oncomplete=()=>res(true);tx.onerror=()=>res(false);}catch(_){res(false);}};
      req.onerror=()=>res(false);
    }catch(_){res(false);}
  });
}
// ── SW debug log — writes to IDB debug:log for the in-app viewer ──
// Two entry points:
//   _swLogPersist(...)   — returns a promise; callers inside waitUntil()
//                          MUST await it or its IDB write races SW death.
//   _swLogSync(msg)      — best-effort fire-and-forget, only used from the
//                          console.log wrapper for casual logs where losing
//                          the last line is acceptable.
async function _swLogPersist(level,parts){
  try{
    const s=(typeof parts==='string')?parts:parts.map(p=>{
      if(typeof p==='string')return p;
      if(p&&typeof p==='object'){try{return JSON.stringify(p).slice(0,300);}catch(_){return String(p);}}
      return String(p);
    }).join(' ');
    const existing=await _swIdbGet('debug:log');
    const arr=(existing&&Array.isArray(existing.entries))?existing.entries:[];
    arr.push({t:Date.now(),lvl:level,msg:s});
    if(arr.length>60)arr.splice(0,arr.length-60);
    await _swIdbPut({key:'debug:log',entries:arr});
  }catch(_){}
}
function _swLogSync(msg){_swLogPersist('log',msg);/* fire-and-forget */}
// Wrap console so all our existing [sw:v2] logs get captured without editing
// every call site. Only messages containing [sw: are persisted to keep noise
// (fetch/install/other SW chatter) out of the debug view.
(function(){
  const _l=console.log,_w=console.warn,_e=console.error;
  const shouldCapture=a=>a.some(x=>typeof x==='string'&&x.includes('[sw:'));
  console.log=function(...a){if(shouldCapture(a))_swLogPersist('log',a);_l.apply(console,a);};
  console.warn=function(...a){if(shouldCapture(a))_swLogPersist('warn',a);_w.apply(console,a);};
  console.error=function(...a){if(shouldCapture(a))_swLogPersist('error',a);_e.apply(console,a);};
})();
// Given the payload {type, id, stage}, return true if the item is already
// resolved and the notification should be swallowed.
async function _swShouldSwallow(payload){
  if(!payload||!payload.type||payload.id==null)return false;
  if(payload.type==='task'){
    const r=await _swIdbGet('task:'+payload.id);
    return !!(r&&(r.completed===true||r.status==='done'||r.status==='skipped'));
  }
  if(payload.type==='routine'){
    // payload.id shape: "<routineId>__<isoDate>"
    const parts=String(payload.id).split('__');
    if(parts.length<2)return false;
    const rid=parts[0],dt=parts.slice(1).join('__');
    const r=await _swIdbGet('routine:'+rid);
    if(!r)return false;
    if(r.enabled===false)return true;
    if(Array.isArray(r.completedDates)&&r.completedDates.includes(dt))return true;
    if(Array.isArray(r.skippedDates)&&r.skippedDates.includes(dt))return true;
    return false;
  }
  if(payload.type==='crm'){
    const r=await _swIdbGet('crm:'+payload.id);
    return !!(r&&r.status==='done');
  }
  if(payload.type==='bill'){
    const r=await _swIdbGet('bill:'+payload.id);
    return !!(r&&r.status==='paid');
  }
  return false;
}
// Mark an item as done from within the SW (for the "בוצע" action).
async function _swMarkDone(payload){
  if(!payload||!payload.type||payload.id==null)return false;
  const now=Date.now();
  if(payload.type==='task'){
    const r=(await _swIdbGet('task:'+payload.id))||{key:'task:'+payload.id,type:'task',id:payload.id};
    r.completed=true;r.status='done';r.updatedAt=now;r.doneViaSw=true;
    return _swIdbPut(r);
  }
  if(payload.type==='routine'){
    const parts=String(payload.id).split('__');
    if(parts.length<2)return false;
    const rid=parts[0],dt=parts.slice(1).join('__');
    const r=(await _swIdbGet('routine:'+rid))||{key:'routine:'+rid,type:'routine',id:rid,completedDates:[],skippedDates:[]};
    if(!Array.isArray(r.completedDates))r.completedDates=[];
    if(!r.completedDates.includes(dt))r.completedDates.push(dt);
    r.updatedAt=now;r.doneViaSw=true;
    return _swIdbPut(r);
  }
  if(payload.type==='crm'){
    const r=(await _swIdbGet('crm:'+payload.id))||{key:'crm:'+payload.id,type:'crm',id:payload.id};
    r.status='done';r.updatedAt=now;r.doneViaSw=true;
    return _swIdbPut(r);
  }
  if(payload.type==='bill'){
    const r=(await _swIdbGet('bill:'+payload.id))||{key:'bill:'+payload.id,type:'bill',id:payload.id};
    r.status='paid';r.updatedAt=now;r.doneViaSw=true;
    return _swIdbPut(r);
  }
  return false;
}

self.addEventListener('install', e => {
  // skipWaiting() returns a promise; must be inside waitUntil so the
  // install lifecycle actually waits for the "waiting" state to be
  // skipped before completing. Fire-and-forget outside waitUntil lets
  // the install resolve before skipWaiting has taken effect, leaving
  // the old SW in control until the client closes the tab manually.
  e.waitUntil((async()=>{
    try{
      const c=await caches.open(V);
      await c.addAll(STATIC);
    }catch(err){console.error('[sw] install cache failed',err);}
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  // clients.claim() returns a promise. Awaiting inside waitUntil
  // guarantees this SW is controlling every open client BEFORE any
  // subsequent push/notificationclick event is routed. Without this
  // the newly-installed SW may activate but the old SW keeps serving
  // events until the user force-closes the app — which is exactly
  // what we're fixing.
  e.waitUntil((async()=>{
    try{
      const keys=await caches.keys();
      await Promise.all(keys.filter(k => k !== V).map(k => caches.delete(k)));
    }catch(err){console.error('[sw] activate cache cleanup failed',err);}
    await self.clients.claim();
    // Announce takeover to any currently-open client so it can
    // reload or at least sync in-memory state to match new code.
    try{
      const cs=await self.clients.matchAll({type:'window',includeUncontrolled:true});
      cs.forEach(c=>{try{c.postMessage({type:'VT_SW_ACTIVATED',version:V});}catch(_){}});
    }catch(_){}
  })());
});

self.addEventListener('push', e => {
  let data={title:'Alfred 🔔',body:''};
  try{data={...data,...e.data.json()};}catch(_){}
  const payload=data.payload||data.data||null;
  // HOTFIX pop: a UNIQUE tag per notification (never the shared 'vt-push', which made iOS silently replace/coalesce
  // one notification over another with no re-alert) + renotify so even a same-tag update actually pops again.
  // V53: tag PER ENTITY (vt_<type>_<id>) — stages of the same entity (30-min-before, time-to-go) SHARE it so the
  // later stage replaces the earlier; renotify:true still re-alerts. Different entities never share a tag.
  const _tag=data.tag||((payload&&payload.type&&payload.id!=null)?('vt_'+payload.type+'_'+payload.id):('vt_'+Date.now()+'_'+Math.random().toString(36).slice(2)));
  const opts={
    body:data.body||'',
    icon:'./icon.svg',badge:'./icon.svg',
    dir:'rtl',vibrate:[200,100,200],
    tag:_tag,renotify:true,
    data:payload
  };
  if(data.actions&&Array.isArray(data.actions))opts.actions=data.actions;
  if(data.requireInteraction)opts.requireInteraction=true;
  // Show full body on lock screen / drawer
  if(data.body&&data.body.length>40)opts.requireInteraction=true;
  // v2: read live status from IDB and swallow if resolved.
  // If IDB read or flag lookup throws → fail-open (show the notification).
  e.waitUntil((async()=>{
    // REGRESSION FIX (ADDITION 4): showNotification MUST always run. The J9 inbox write used to sit BEFORE it and
    // could hang/throw in the SW, silently killing the pop. Now the pop is GUARANTEED; logging + inbox + meta are
    // best-effort in the background and can never block or prevent it. The 'swallow' is ADVISORY only (don't re-pop a
    // genuinely-resolved task/routine) and fails OPEN (any error -> we still show).
    let swallow=false;
    try{ const v2=await _swV2Enabled(); if(v2&&payload&&await _swShouldSwallow(payload)) swallow=true; }catch(_){/* fail-open: show */}
    // best-effort writes — fire in parallel, NEVER awaited before the notification
    const bg=(async()=>{
      try{await _swLogPersist('log','[sw] push title='+data.title+' type='+((payload&&payload.type)||'-')+' swallow='+swallow);}catch(_){}
      try{if(payload&&payload.type&&payload.id!=null)await _swIdbPut({key:'meta:lastPushArrival',payload,at:Date.now()});}catch(_){}
      try{if(payload&&payload.test){const cs=await self.clients.matchAll({type:'window',includeUncontrolled:true});cs.forEach(c=>{try{c.postMessage({type:'VT_TEST_PUSH',at:Date.now(),nj:payload.nj||null});}catch(_){}});}}catch(_){}
      // V53 dedup: tell any visible client this event was shown as a system push, so it does NOT also surface an
      // in-app card for the same event id (eventId = the client ledger id, carried in the push payload).
      try{if(payload&&payload.eventId){const cs=await self.clients.matchAll({type:'window',includeUncontrolled:true});cs.forEach(c=>{try{c.postMessage({type:'VT_NOTIF_SHOWN',id:payload.eventId});}catch(_){}});}}catch(_){}
      // R25/R34 FIX: an ASK stage arriving while the app is OPEN must surface as a foreground confirm SHEET, not merely
      // the system banner. The VT_NOTIF_SHOWN mark above sets the ledger row 'shown', which makes the client's own
      // scheduler bail at notify.js _notify (prev.state==='shown' -> return false) so the sheet never opened. Here we tell
      // every visible client to open the confirm sheet directly (nfOpenConfirmCard -> Notify.sheet bypasses that dedup).
      try{if(payload&&payload.ask&&payload.type&&payload.id!=null){const cs=await self.clients.matchAll({type:'window',includeUncontrolled:true});cs.forEach(c=>{try{if(c.visibilityState==='visible'||c.focused)c.postMessage({type:'VT_NOTIF_ASK',payload});}catch(_){}});}}catch(_){}
      // fix6/decision4: category = the TAB KEY (workout/routine/task), preferring the worker-sent payload.category;
      // write BOTH the center item (WkInbox) AND the Notify ledger row so the tab filter + status line are correct.
      try{if(!swallow&&self.WkInbox&&self.WkInbox.add&&!(payload&&payload.id==='__demo__')&&!/^vt_demo_/.test(data.tag||'')){const cat=(payload&&payload.category)||(payload&&payload.type)||'אחר';const id=(payload&&payload.type&&payload.id!=null)?(payload.type+'_'+payload.id+'_'+(payload.stage||'')):((data.tag||'push')+'_'+Date.now());await self.WkInbox.add({id:id,ts:Date.now(),category:cat,title:data.title||'',body:data.body||'',deepLink:(payload&&payload.type==='workout')?'workout':null,eventId:(payload&&payload.eventId)||null,test:/בדיקה/.test(data.body||'')});}}catch(_){}   // 2d: sample (__demo__) pushes still pop, but never persist in the center
      try{const lid=(payload&&payload.eventId)||(payload&&payload.type&&payload.id!=null?(payload.type+'_'+payload.id+'_'+(payload.stage||'')):null);if(!swallow&&lid)await _swLedgerShown(lid,{type:(payload&&payload.type)||null,moment:(payload&&payload.moment)||null,title:data.title||'',body:data.body||'',outside:true});}catch(_){}
    })();
    if(!swallow){ try{await self.registration.showNotification(data.title,opts);}catch(_){} }   // the guaranteed pop
    // V53 (F): set the app badge from the SW on each shown push (count of currently-shown system notifications);
    // the client clears it on open.
    try{if(!swallow&&self.navigator&&self.navigator.setAppBadge){const ns=await self.registration.getNotifications();self.navigator.setAppBadge(ns.length).catch(()=>{});}}catch(_){}
    try{await bg;}catch(_){}
  })());
});

self.addEventListener('notificationclick', e => {
  const action=e.action;
  const payload=e.notification.data||{};
  e.notification.close();
  e.waitUntil((async()=>{
    // Guaranteed-committed log AT THE TOP of waitUntil. If this line
    // doesn't appear in the debug viewer after tapping a notification,
    // notificationclick did NOT fire on the OS — iOS PWA quirk where
    // body-taps sometimes just launch the app and skip the SW event.
    await _swLogPersist('log','[sw:v2] notificationclick action='+(action||'(body)')+' payload='+JSON.stringify(payload||{}));
    // J9: mark the inbox item read when its notification is tapped
    try{ if(self.WkInbox&&payload&&payload.type&&payload.id!=null){ await self.WkInbox.markRead(payload.type+'_'+payload.id+'_'+(payload.stage||'')); } }catch(_){}
    const v2=await _swV2Enabled().catch(()=>false);

    // v2 "בוצע": write completion to IDB and STOP. No client open.
    if(v2&&action==='done'&&payload&&payload.type&&payload.id!=null){
      await _swMarkDone(payload).catch(()=>{});
      // Notify any already-open client so its in-memory arrays stay in sync
      // (fire-and-forget; if no client is open, next boot will re-sync from IDB in Stage 4)
      const cs=await self.clients.matchAll({type:'window',includeUncontrolled:true});
      cs.forEach(c=>{try{c.postMessage({type:'VT_NOTIF_ACTION',action:'done',payload});}catch(_){}});
      return;
    }

    const cs=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    // Notify any open client about the action (or just click)
    cs.forEach(c=>{
      try{c.postMessage({type:'VT_NOTIF_ACTION',action:action||'click',payload});}catch(_){}
    });

    // Build an ABSOLUTE URL rooted at the SW's registered scope. On GitHub
    // Pages the app is served under /voicetask/, so a bare "/?action=..."
    // would land at the domain root and 404. self.registration.scope always
    // points to the correct base regardless of hosting path.
    function _v2DeepLinkUrl(payload,act){
      const qs=`?action=${encodeURIComponent(act)}&type=${encodeURIComponent(payload.type)}&id=${encodeURIComponent(payload.id)}&stage=${encodeURIComponent(payload.stage||'')}`;   // BC-1: carry the stage so the client opens the right confirm card
      try{return new URL(qs,self.registration.scope).href;}
      catch(_){return self.registration.scope+qs;}
    }
    // Warm-client dispatch: send the deep-link via postMessage and bring the
    // window to focus. Do NOT call client.navigate() — a same-origin URL
    // change causes a full reload that fights the message handler which
    // already opened the picker. postMessage is universally supported wherever
    // notification actions work.
    // Pending payload is also stashed as a fallback (see below) so if the
    // client is currently mid-boot the router picks it up on ready.
    async function _v2WarmDispatch(c,dl){
      try{c.postMessage(dl);}catch(_){}
      try{if('focus'in c)await c.focus();}catch(_){}
      return c;
    }

    // BC-1: a BODY-TAP (iOS has no action buttons) opens the CONFIRM CARD ('open'), never the postpone screen.
    // Only an EXPLICIT "snooze" action goes to the move picker. The tap itself changes nothing.
    const isSnooze=action==='snooze';
    const isBodyOpen=!action&&v2&&payload&&payload.type&&payload.id!=null;
    if(isBodyOpen){
      const dl={type:'VT_NOTIF_DEEP_LINK',action:'open',payload};
      await _swStashDeepLink('open',payload);
      if(cs.length)return _v2WarmDispatch(cs[0],dl);
      return clients.openWindow(_v2DeepLinkUrl(payload,'open'));
    }
    // Persist a pending deep-link in IDB before opening the window. iOS PWA
    // is known to sometimes re-navigate to the manifest's start_url on
    // cold-launch, discarding the query string we set. The client reads
    // this record on boot and, if present, uses it regardless of the URL.
    // TTL: 60s — the client should consume it within that window.
    async function _swStashDeepLink(action,payload){
      try{await _swIdbPut({key:'meta:pendingDeepLink',action,payload,ts:Date.now()});}catch(_){}
    }

    if(isSnooze&&payload&&payload.type&&payload.id!=null){
      console.log('[sw:v2] snooze click, cs=',cs.length,'payload=',payload);
      const url=_v2DeepLinkUrl(payload,'snooze');
      const dl={type:'VT_NOTIF_DEEP_LINK',action:'snooze',payload};
      if(cs.length){
        await _swStashDeepLink('snooze',payload);
        return _v2WarmDispatch(cs[0],dl);
      }
      await _swStashDeepLink('snooze',payload);
      return clients.openWindow(url);
    }

    // Legacy path (v1 / no payload): existing behavior unchanged except the
    // URL is now absolute so cold-start opens the right origin+path.
    if(action&&payload&&payload.id){
      console.log('[sw:v2] legacy action click, action=',action,'cs=',cs.length);
      if(cs.length){
        const dl={type:'VT_NOTIF_DEEP_LINK',action,payload};
        await _swStashDeepLink(action,payload);
        return _v2WarmDispatch(cs[0],dl);
      }
      await _swStashDeepLink(action,payload);
      return clients.openWindow(_v2DeepLinkUrl(payload,action));
    }
    const c=cs.find(x=>x.url.includes(self.location.origin)&&'focus'in x);
    // Absolute scope URL as the "just open the app" fallback.
    return c?c.focus():clients.openWindow(self.registration.scope);
  })());
});

self.addEventListener('message', event => {
  if(event.data&&event.data.type==='SHOW_NOTIFICATION'){
    const opts={
      body:event.data.body,icon:'./icon.svg',badge:'./icon.svg',
      tag:event.data.tag,dir:'rtl',vibrate:[200,100,200],
      data:event.data.payload||null
    };
    if(event.data.actions)opts.actions=event.data.actions;
    if(event.data.requireInteraction||(event.data.body&&event.data.body.length>40))opts.requireInteraction=true;
    self.registration.showNotification(event.data.title,opts);
  }
  // B1: the app showed this event in-app -> close the matching system notification by tag (and badge-refresh) so the user never sees both.
  if(event.data&&event.data.type==='VT_INAPP_SHOWN'&&event.data.tag){
    event.waitUntil((async()=>{ try{ const ns=await self.registration.getNotifications({tag:event.data.tag}); ns.forEach(n=>{try{n.close();}catch(_){}});
      if(self.navigator&&self.navigator.setAppBadge){const all=await self.registration.getNotifications();if(all.length)self.navigator.setAppBadge(all.length).catch(()=>{});else self.navigator.clearAppBadge&&self.navigator.clearAppBadge().catch(()=>{});} }catch(_){} })());
  }
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);

  // Bypass SW for cross-origin requests (Gemini, Google APIs, etc)
  if (url.origin !== self.location.origin) return;
  // Bypass non-GET requests (POST/PUT/DELETE go straight to network)
  if (e.request.method !== 'GET') return;

  // Share target
  if (url.searchParams.has('share_text')) {
    e.respondWith((async () => {
      const text  = url.searchParams.get('share_text') || '';
      const title = url.searchParams.get('share_title') || '';
      const link  = url.searchParams.get('share_url') || '';
      const cs = await self.clients.matchAll({type:'window'});
      if (cs.length) {
        cs[0].postMessage({type:'VT_SHARE', text, title, url: link});
        cs[0].focus();
      } else {
        const cache = await caches.open(V);
        await cache.put('/__vt_share__', new Response(JSON.stringify({text,title,url:link})));
      }
      return Response.redirect('./index.html', 303);
    })());
    return;
  }

  // HTML, CSS, JS — always network first, fallback to cache
  const isNetworkFirst =
    e.request.destination === 'document' ||
    url.pathname.endsWith('.html') ||
    url.pathname.endsWith('/') ||
    url.pathname.endsWith('.css') ||
    url.pathname.endsWith('.js');

  if (isNetworkFirst) {
    e.respondWith(
      fetch(e.request)
        .then(res => {
          if (res.ok) caches.open(V).then(c => c.put(e.request, res.clone()));
          return res;
        })
        .catch(() => caches.match(e.request))
    );
  } else {
    // Static assets (images, icons) — cache first
    e.respondWith(caches.match(e.request).then(r => r || fetch(e.request)));
  }
});
