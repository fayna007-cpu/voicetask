// notify.js — window.Notify: the Alfred notification envelope (Session A).
// ONE dispatcher + an IndexedDB delivery ledger + three in-app slots (top banner, decision
// sheet, pinned strip). Built on the existing notification center (WkInbox), push pipeline
// (subscribe/schedule by userId — UNCHANGED here), coach line, and the vt-orb characters.
// Black (#000) cards on every in-app surface; gold = workout (coach), lavender = tasks/routines
// (assistant); warn = missed/rescue/overdue; green = achievement. RTL / Hebrew / inline-SVG only.
(function (root) {
  'use strict';
  var DB = 'alfred-notif-ledger', STORE = 'ledger';
  var COL = { gold: '#D4B06A', goldA: '#E3C58A', goldB: '#C9A45C', lav: '#B5A7F4', lavT: '#CFC4F8', warn: '#E58A6B', warnT: '#F0A98D', green: '#8FD1A8', text: '#F4F0E8', muted: '#9A968C', body: '#B9B2A3', btnGold: '#1A1405', btnLav: '#1B1440' };
  // voice/type -> colour family; trigger overrides to warn/green
  function fam(ev) { if (ev.trigger === 'warn') return 'warn'; if (ev.trigger === 'green') return 'green'; return (ev.voice === 'assistant' || ev.type === 'task' || ev.type === 'routine') ? 'lav' : 'gold'; }
  function prefix(ev) { return ev.voice === 'coach' || ev.type === 'workout' ? 'המאמן' : 'אלפרד'; }
  // KILL SWITCH (default ON). Turn the whole V53 envelope off with:
  //   localStorage.setItem('vt_notif_v53','0')  (then reload) — the scheduler + all in-app surfaces go silent and
  //   the OLD behavior (daily popup, missed scan, local reminders) takes over again. Remove the key / set '1' to re-enable.
  function enabled() { try { return localStorage.getItem('vt_notif_v53') !== '0'; } catch (_) { return true; } }
  var QUIET = [22, 7];                                  // 22:00–07:00
  var CAP = { l2: 4, l3: 2, lock: 3 };                  // Alfred-initiated daily caps
  var PRI = { workout_now: 4, rescue: 3, evening_before: 2, summary: 1 }; // lock-screen priority

  // ── inline SVG icons (stroke=currentColor) ──
  var IC = {
    bell: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/></svg>',
    bellOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M13.7 21a2 2 0 0 1-3.4 0"/><path d="M18 8a6 6 0 0 0-9.3-5"/><path d="M6 8c0 7-3 9-3 9h13"/><path d="M1 1l22 22"/></svg>',
    clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18M6 6l12 12"/></svg>',
    eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>'
  };
  function h(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function strip(s) { return String(s == null ? '' : s).replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}️\u{1F1E6}-\u{1F1FF}]/gu, '').replace(/\s+/g, ' ').trim(); }   // V53 cleanup (c): no emoji in any notification text
  function orbEl(family) {                               // a 40px vt-orb; gold for coach, lavender for assistant
    var cls = (family === 'lav') ? 'vt-orb--lav' : 'vt-orb--gold';
    var d = document.createElement('div'); d.className = 'nf-orb vt-orb ' + cls;
    d.innerHTML = '<span class="vt-orb-hi"></span><span class="vt-eyes"><span class="vt-eye vt-eye-l"></span><span class="vt-eye vt-eye-r"></span></span>';
    return d;
  }
  function iconCircle(family) {                          // warn clock / green check in a 40px circle (missed / achievement)
    var d = document.createElement('div'); d.className = 'nf-icirc nf-' + family;
    d.innerHTML = family === 'green' ? IC.check : IC.clock; return d;
  }

  // ── delivery ledger (IndexedDB) ──
  function open() { return new Promise(function (res, rej) { var r = indexedDB.open(DB, 1); r.onupgradeneeded = function () { var db = r.result; if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' }); }; r.onsuccess = function () { res(r.result); }; r.onerror = function () { rej(r.error); }; }); }
  function tx(mode, fn) { return open().then(function (db) { return new Promise(function (res, rej) { var t = db.transaction(STORE, mode), os = t.objectStore(STORE); var out = fn(os); t.oncomplete = function () { res(out && out.value !== undefined ? out.value : out); }; t.onerror = function () { rej(t.error); }; }); }); }
  var ledger = {
    get: function (id) { return tx('readonly', function (os) { var b = { value: null }; os.get(id).onsuccess = function (e) { b.value = e.target.result || null; }; return b; }); },
    put: function (rec) { return tx('readwrite', function (os) { os.put(rec); }); },
    list: function () { return tx('readonly', function (os) { var b = { value: [] }; os.getAll().onsuccess = function (e) { b.value = e.target.result || []; }; return b; }); },
    mark: function (id, state, meta) {                   // advance a ledger row's state + timestamp
      return ledger.get(id).then(function (r) { r = r || { id: id }; r.state = state; r[state + 'At'] = Date.now(); if (meta) for (var k in meta) r[k] = meta[k]; return ledger.put(r).then(function () { return r; }); });
    }
  };

  // ── quiet hours + caps (Alfred-initiated only; user reminders bypass) ──
  function inQuiet(d) { var hhr = (d || new Date()).getHours(); return QUIET[0] > QUIET[1] ? (hhr >= QUIET[0] || hhr < QUIET[1]) : (hhr >= QUIET[0] && hhr < QUIET[1]); }
  function ymd(ts) { try { return new Intl.DateTimeFormat('en-CA', { timeZone: (root.W && W.TZ) || 'Asia/Jerusalem' }).format(new Date(ts)); } catch (_) { return '' + ts; } }
  function capReached(list, level, kind) {               // kind: 'l2'|'l3'|'lock'
    var today = ymd(Date.now());
    var n = list.filter(function (r) { return r.alfred && r.shownAt && ymd(r.shownAt) === today && (kind === 'lock' ? r.channelLock : r.level === (kind === 'l3' ? 3 : 2)); }).length;
    return n >= CAP[kind];
  }

  // ── the dispatcher ──
  // ev = {type:'workout'|'task'|'routine', moment, entity:{id,label}, time, level:1|2|3,
  //       voice:'coach'|'assistant', trigger:'info'|'warn'|'green', userSet:bool,
  //       title, body, actions:[{label,action,primary}], deepLink, channels:[...], sound:bool}
  function eid(ev) { return ev.moment + '_' + (ev.entity && ev.entity.id != null ? ev.entity.id : '-') + '_' + (ev.time ? (typeof ev.time === 'number' ? ev.time : +new Date(ev.time)) : 'now'); }
  // occurrence id = the key for EVERY dedup layer (ledger row, schedulerTick _sched, recordCenter). ev.id alone is stable
  // across a snooze/edit (tat_<id> is identical before and after), so keying by id suppresses the new occurrence. schedAt
  // (batch events, = the natural fire time) or a day-stamped time (moments) makes a snoozed/moved item a NEW occurrence,
  // while a true double-fire of the SAME occurrence still collapses to one id. Matches nfEnrich's payload.eventId
  // (id@schedAt) so the client and the SW write/read the SAME ledger row; old rows stay as history.
  function occId(ev) { var t = (ev.schedAt != null) ? ev.schedAt : ((ev.time != null && typeof ev.time !== 'object') ? ev.time : null); return (t != null && t !== '') ? (ev.id + '@' + t) : ev.id; }
  function notify(ev) {
    if (!enabled()) return Promise.resolve(false);   // kill switch: envelope off -> old behavior intact
    if (!ev || !ev.moment) return Promise.resolve(false);
    try { return _notify(ev); } catch (e) { try { console.warn('[notify]', e && e.message); } catch (_) { } return Promise.resolve(false); }
  }
  function _notify(ev) {
    var id = ev.id || eid(ev); ev.id = id; ev.alfred = !ev.userSet; ev.level = ev.level || 1;
    ev.family = fam(ev);
    var oid = occId(ev);                                  // the occurrence key — a snooze/edit yields a new oid (new row); old rows stay
    return ledger.get(oid).then(function (prev) {
      // idempotent: already delivered. B2: on catch-up, don't re-show an event already 'sent'/'shown'/'opened' unless it is
      // still actionable (a miss / a decision still awaiting the user). Keyed by oid, so this only blocks the SAME occurrence.
      var actionable = (ev.moment === 'rescue' || ev.moment === 'r_miss' || !!ev.decision);
      if (prev && (prev.state === 'shown' || prev.state === 'opened' || (prev.state === 'sent' && !actionable))) return false;
      var base = { id: oid, eventId: id, schedAt: (ev.schedAt != null ? ev.schedAt : null), type: ev.type, moment: ev.moment, level: ev.level, alfred: ev.alfred, userSet: !!ev.userSet, title: ev.title, body: ev.body, deepLink: ev.deepLink || null, channelLock: (ev.channels || []).indexOf('lock') >= 0 };
      return ledger.put(Object.assign({ state: 'scheduled', scheduledAt: Date.now() }, prev || {}, base, { state: 'scheduled' })).then(function () {
        if (!ev.noCenter) recordCenter(ev);               // every occurrence recorded once in the notification center
        var meta = { alfred: ev.alfred, level: ev.level, channelLock: base.channelLock };
        // 'surfaced' events (PR, summary) are already shown by their own overlay — record ledger+center, no banner
        if (ev.surfaced) return ledger.mark(oid, 'shown', Object.assign({ inApp: true }, meta));   // 2b/2c: achievements (PR/summary) are shown by their own overlay -> ledger+center, delivery tag "בפנים", never an outside push
        if (document.visibilityState !== 'visible') {   // backgrounded/locked: a server push carries it; syncOnOpen reconciles
          // Part2-1: if this Alfred lock event lands in quiet hours (and can't bypass), the worker will drop it -> tag it so
          if (base.channelLock && ev.alfred && !ev.userSet && !ev.quietBypass && inQuiet(new Date())) return ledger.mark(oid, 'scheduled', Object.assign({ suppressed: true, suppressReason: 'quiet' }, meta));
          return ledger.mark(oid, 'scheduled', meta);
        }
        // stage D: Alfred-initiated events obey the daily caps + quiet hours (user-set bypasses). A suppressed event
        // is STILL in the notification center, just not surfaced as a banner / on the lock screen.
        return ledger.list().then(function (list) {
          // In-app suppression is ONLY the daily cap, applied to the event's OWN level (L1 is never capped).
          // Quiet hours (22:00-07:00), the 3/day lock cap and PRI priority govern LOCK-SCREEN pushes only and
          // are enforced in the worker (passed in the schedule payload), never on the visible in-app path.
          var capped = ev.alfred && (ev.level === 2 ? capReached(list, 2, 'l2') : ev.level === 3 ? capReached(list, 3, 'l3') : false);
          if (capped) return ledger.mark(oid, 'scheduled', Object.assign({ suppressed: true, suppressReason: 'cap' }, meta));   // Part2-1 tag: "ללא התראה חיצונית (תקרה יומית)"
          return surface(ev).then(function () { closeOutside(ev); return ledger.mark(oid, 'shown', Object.assign({ inApp: true }, meta)); });   // Part2-1: in-app banner shown -> tag "באנר"; B1: close the matching outside notification
        });
      });
    }).then(function () { return true; });
  }

  // B1: once an event is shown IN-APP, ask the SW to close the matching system notification (same tag as the push:
  // vt_<type>_<entityId>) so the user never sees both an in-app banner and a lock-screen copy of the same event.
  function closeOutside(ev) {
    try { var tag = 'vt_' + (ev.type || '') + '_' + (ev.entity && ev.entity.id != null ? ev.entity.id : '');
      if (navigator.serviceWorker && navigator.serviceWorker.controller) navigator.serviceWorker.controller.postMessage({ type: 'VT_INAPP_SHOWN', tag: tag, eventId: ev.id }); } catch (_) { }
  }
  function recordCenter(ev) {
    try {
      if (!root.WkInbox || !WkInbox.add) return;
      if (ev.entity && String(ev.entity.id).indexOf('__demo__') >= 0) return;   // 2d: sample-button events never persist in the center / never count as unread (the banner/sheet still shows)
      var cat = ev.type === 'workout' ? 'אימון' : ev.type === 'routine' ? 'שגרה' : 'משימה';
      // base matches the SW inbox-write format (type_id_stage) so a push and the in-app record dedup to ONE center item;
      // the schedAt suffix makes a snoozed/moved occurrence a NEW center row (the old row stays). eventId = the occurrence
      // ledger row (occId) so the status line resolves this occurrence.
      var cbase = (ev.type || 'nf') + '_' + (ev.entity && ev.entity.id != null ? ev.entity.id : '-') + '_' + (ev.stage || '');
      var cid = cbase + (ev.schedAt != null ? '@' + ev.schedAt : '');
      WkInbox.add({ id: cid, ts: ev.time && typeof ev.time !== 'object' ? ev.time : Date.now(), category: cat, title: strip(ev.title || ''), body: strip(ev.body || ''), deepLink: ev.deepLink || null, eventId: occId(ev) });   // G2: link to the ledger row for the status line
    } catch (_) { }
  }

  // ── choose the in-app slot by level/kind and render ──
  // show-once: a synchronous per-(event id + slot + scheduled time) guard. The ledger dedup (ledger.get->mark 'shown') is
  // async and not atomic, so two fires of the same id (schedulerTick + a live-workout resurface, or re-renders of unread
  // items) can both read prev before either marks 'shown' and both reach surface(). Set synchronously on first entry, so
  // the same event surfaces at most once per surface this session -- even across re-renders / resurfacing. The scheduled
  // fire time is in the key so a snoozed/edited task or a workout moved the same day (same id, new time) is NOT suppressed;
  // same id + same time (the real double-fire) still dedups to one. Across sessions, actionable re-show is still the
  // ledger's job (line 82). Due time: ev.schedAt (batch events, = n.fireAt) else ev.time (moments/home/missed events).
  var _surfaced = {};
  function surface(ev) {
    var at = ev.schedAt != null ? ev.schedAt : (ev.time != null ? ev.time : '');
    var sk = (ev.id || '') + '|' + (ev.decision ? 'sheet' : ev.homeCard ? 'home' : 'banner') + '|' + at;
    if (_surfaced[sk]) return Promise.resolve();          // already surfaced on this slot at this time -> never twice
    _surfaced[sk] = 1;
    if (ev.decision) return sheet(ev);                    // 3-answer decisions -> decision sheet
    if (ev.homeCard) { try { if (root.NotifyHome) NotifyHome(ev); } catch (_) { } return Promise.resolve(); }
    return banner(ev);                                    // L1/L2/L3 -> top banner (one at a time, queued)
  }

  // ── slot 1: top banner ──
  var bq = [], bShown = null;
  function banner(ev) {
    return new Promise(function (resolve) {
      bq.push({ ev: ev, done: resolve }); pumpBanner();
    });
  }
  function pumpBanner() {
    if (bShown || !bq.length) return;
    // during an active set (live workout, not resting) levels 1-2 wait; only level 3 shows
    if (root.WorkoutLive && typeof WorkoutLive.mode === 'function' && WorkoutLive.mode() === 'live' && !(root.WorkoutLive.isResting && WorkoutLive.isResting()) && bq[0].ev.level < 3) { setTimeout(pumpBanner, 1500); return; }
    var item = bq.shift(); bShown = item; renderBanner(item.ev, function () { bShown = null; item.done && item.done(); setTimeout(pumpBanner, 180); });
  }
  function renderBanner(ev, onClose) {
    var f = ev.family, L = ev.level, warnGreen = (f === 'warn' || f === 'green');
    var wrap = document.createElement('div'); wrap.className = 'nf-banner nf-l' + L + ' nf-' + f; wrap.setAttribute('dir', 'rtl'); wrap.setAttribute('role', 'alert');
    var head = document.createElement('div'); head.className = 'nf-b-head';
    var ic = warnGreen ? iconCircle(f) : orbEl(f);
    var txt = document.createElement('div'); txt.className = 'nf-b-txt';
    txt.innerHTML = '<div class="nf-b-title">' + h(ev.title || (prefix(ev) + ' · ')) + '</div><div class="nf-b-body">' + h(ev.body || '') + '</div>';
    var x = document.createElement('button'); x.className = 'nf-b-x'; x.setAttribute('aria-label', 'סגור'); x.innerHTML = IC.close;
    head.appendChild(ic); head.appendChild(txt); head.appendChild(x);   // RTL: first child = right -> orb right, X left (per spec)
    wrap.appendChild(head);
    var acts = (ev.actions || []).slice(0, 2);
    if (acts.length) {
      var row = document.createElement('div'); row.className = 'nf-b-acts';
      acts.forEach(function (a) { var b = document.createElement('button'); b.className = 'nf-btn ' + (a.primary ? 'nf-btn-pri' : 'nf-btn-sec'); b.textContent = a.label; b.onclick = function (e) { e.stopPropagation(); try { a.action && a.action(ev); } catch (_) { } if (a.navigate) openDeep(ev, true); close(); }; row.appendChild(b); });   // only navigate:true actions deep-link; snooze/דחה/dismiss never navigate
      wrap.appendChild(row);
    }
    var bar = document.createElement('div'); bar.className = 'nf-b-bar'; wrap.appendChild(bar);
    document.body.appendChild(wrap);
    var hideT = 0, closed = false;
    function close() { if (closed) return; closed = true; clearTimeout(hideT); wrap.classList.remove('on'); wrap.classList.add('out'); setTimeout(function () { try { wrap.remove(); } catch (_) { } onClose && onClose(); }, 300); }
    requestAnimationFrame(function () { wrap.classList.add('on'); bar.style.transition = 'transform 6s linear'; requestAnimationFrame(function () { bar.style.transform = 'scaleX(0)'; }); });
    x.onclick = function (e) { e.stopPropagation(); close(); };
    wrap.onclick = function () { openDeep(ev, true); close(); };
    // swipe up to dismiss
    var sy = null; wrap.addEventListener('touchstart', function (e) { sy = e.touches[0].clientY; }, { passive: true });
    wrap.addEventListener('touchmove', function (e) { if (sy == null) return; var dy = e.touches[0].clientY - sy; if (dy < -40) { sy = null; close(); } }, { passive: true });
    hideT = setTimeout(close, 6000);                      // stays 6s
  }

  // ── slot 3: decision sheet (3 answers) ──
  var sheetOpen = false;
  function sheet(ev) {
    return new Promise(function (resolve) {
      // during an active set, wait for rest
      if (root.WorkoutLive && typeof WorkoutLive.mode === 'function' && WorkoutLive.mode() === 'live' && !(root.WorkoutLive.isResting && WorkoutLive.isResting())) { var iv = setInterval(function () { if (!(root.WorkoutLive && WorkoutLive.mode() === 'live') || (root.WorkoutLive.isResting && WorkoutLive.isResting())) { clearInterval(iv); renderSheet(ev, resolve); } }, 1500); return; }
      renderSheet(ev, resolve);
    });
  }
  function renderSheet(ev, resolve) {
    if (sheetOpen) { setTimeout(function () { renderSheet(ev, resolve); }, 800); return; }
    sheetOpen = true;
    var f = ev.family; var dim = document.createElement('div'); dim.className = 'nf-dim'; dim.setAttribute('dir', 'rtl');
    var sh = document.createElement('div'); sh.className = 'nf-sheet nf-' + f;
    var head = '<div class="nf-sheet-handle"></div><div class="nf-sheet-head">' + orbEl(f).outerHTML + '<div class="nf-sheet-tt"><div class="nf-sheet-title">' + h(ev.title || '') + '</div><div class="nf-sheet-body">' + h(ev.body || '') + '</div></div></div>';
    var acts = ev.actions || [];
    var primary = acts.filter(function (a) { return a.primary; })[0] || acts[0];
    var rest = acts.filter(function (a) { return a !== primary; }).slice(0, 2);
    var btns = '<button class="nf-sheet-pri" data-i="p">' + h(primary ? primary.label : 'אישור') + '</button>' + (rest.length ? '<div class="nf-sheet-row">' + rest.map(function (a, i) { return '<button class="nf-sheet-out" data-i="' + i + '">' + h(a.label) + '</button>'; }).join('') + '</div>' : '');
    sh.innerHTML = head + btns; dim.appendChild(sh); document.body.appendChild(dim);
    requestAnimationFrame(function () { dim.classList.add('on'); });
    function done(a) { dim.classList.remove('on'); setTimeout(function () { try { dim.remove(); } catch (_) { } sheetOpen = false; resolve && resolve(); }, 260); try { a && a.action && a.action(ev); } catch (_) { } if (a && a.deep !== false) openDeep(ev, true); }
    sh.querySelector('.nf-sheet-pri').onclick = function () { done(primary); };
    sh.querySelectorAll('.nf-sheet-out').forEach(function (b) { b.onclick = function () { done(rest[+b.getAttribute('data-i')]); }; });
  }

  // ── slot 4: pinned strip (permission blocked / subscription expired) ──
  function pinned(show) {
    var host = document.getElementById('app') || document.body; var ex = document.getElementById('nfPinned');
    if (!show) { if (ex) ex.remove(); return; }
    if (ex) return;
    var el = document.createElement('div'); el.id = 'nfPinned'; el.className = 'nf-pinned'; el.setAttribute('dir', 'rtl');
    el.innerHTML = '<span class="nf-pin-ic">' + IC.bellOff + '</span><div class="nf-pin-tx"><b>ההתראות כבויות.</b><span>לא תקבל תזכורות לאימון ולמשימות.</span></div><button class="nf-pin-btn">הפעל</button>';
    el.querySelector('.nf-pin-btn').onclick = function () { try { if (root.requestNotificationPermission) requestNotificationPermission().then(function () { refreshPinned(); }); } catch (_) { } };
    var header = document.querySelector('.header');   // the real Home header (index.html:199); place the strip directly below it
    if (header && header.parentNode) header.parentNode.insertBefore(el, header.nextSibling); else host.insertBefore(el, host.firstChild);
  }
  function refreshPinned() {
    var perm = (root.Notification && Notification.permission) || 'default';
    pinned(perm !== 'granted');
  }

  // ── app badge (F) ──
  function refreshBadge() {
    try { if (!root.WkInbox || !WkInbox.unreadCount) return; WkInbox.unreadCount().then(function (n) { if ('setAppBadge' in navigator) { if (n > 0) navigator.setAppBadge(n).catch(function () { }); else navigator.clearAppBadge().catch(function () { }); } }); } catch (_) { }
  }

  // ── deep links (G) — reuse the existing v2 router ──
  function openDeep(ev, opened) {
    if (opened) { try { ledger.mark(occId(ev), 'opened'); } catch (_) { } }
    try {
      var id = ev.entity && ev.entity.id;
      // workout: any action lands on the preloaded READY screen (the existing v2 router handles type==='workout')
      if (ev.type === 'workout' && root._v2RouteAction) { _v2RouteAction('open', 'workout', id != null ? id : 'insights'); return; }
      // task/routine snooze uses the existing postpone route; a plain open just focuses Home where the item lives
      if ((ev.type === 'task' || ev.type === 'routine') && ev.deepAction === 'snooze' && root._v2RouteAction) { _v2RouteAction('snooze', ev.type, id); return; }
      try { if (root.WkInbox && WkInbox.close) WkInbox.close(); } catch (_) { }
    } catch (_) { }
  }

  // ── sync on open (C): reconcile ledger, show missed, renew pinned/badge ──
  function syncOnOpen() {
    try { refreshPinned(); } catch (_) { }
    try { if ('clearAppBadge' in navigator) navigator.clearAppBadge().catch(function(){}); } catch (_) { }   // #12: badge cleared when the app opens
    try { if (root.WkInbox && WkInbox.list) WkInbox.list().then(function(rs){ (rs||[]).forEach(function(r){ if(/^nj_/.test(r.id)&&WkInbox.del) WkInbox.del(r.id); }); }); } catch (_) { }   // #8a: reset stale journey-test rows on open
    try { if (root.ensureSubscribed) root.ensureSubscribed(); } catch (_) { }   // C: renew the push subscription on every open (idempotent)
    try { if (root.scheduleSmartPushNotifs) root.scheduleSmartPushNotifs(); } catch (_) { }   // req3: rebuild the worker batch on every open/sync so the workout journey reaches the worker even on a re-open
    try { schedulerTick(); } catch (_) { }   // surface any event that is already due, in-app
    return ledger.list().then(function (rows) {
      var now = Date.now();
      rows.forEach(function (r) {
        // a scheduled event whose time passed and was never shown -> missed (surfaced in the center via its item)
        if (r.state === 'scheduled' && r.scheduledAt && (now - r.scheduledAt > 6 * 3600000)) { ledger.mark(r.id, 'missed'); }
      });
    }).catch(function () { });
  }

  // ── moment registry (reference; the emitters in index.html/workout-live call notify()) ──
  var MOMENTS = {
    // workout
    evening_before: { type: 'workout', level: 2, voice: 'coach', channels: ['lock', 'home'] },
    workout_morning: { type: 'workout', level: 2, voice: 'coach', channels: ['lock', 'home'] },
    half_hour: { type: 'workout', level: 2, voice: 'coach', channels: ['lock', 'banner', 'home'] },
    card_open: { type: 'workout', level: 2, voice: 'coach', channels: ['lock', 'banner', 'home'] },
    time_to_go: { type: 'workout', level: 3, voice: 'coach', channels: ['lock', 'banner'] },
    coach_line: { type: 'workout', level: 1, voice: 'coach', channels: ['inapp'] },
    rest_end: { type: 'workout', level: 1, voice: 'coach', channels: ['inapp', 'lock'] },
    pr: { type: 'workout', level: 3, voice: 'coach', trigger: 'green', channels: ['banner'] },
    long_pause: { type: 'workout', level: 2, voice: 'coach', decision: true, channels: ['inapp'] },
    summary_now: { type: 'workout', level: 1, voice: 'coach', channels: ['lock', 'home'] },
    morning_after: { type: 'workout', level: 1, voice: 'coach', channels: ['lock', 'home'] },
    rescue: { type: 'workout', level: 3, voice: 'coach', trigger: 'warn', decision: true, channels: ['lock'] },
    weekly_summary: { type: 'workout', level: 1, voice: 'coach', channels: ['lock', 'home'] },
    // routines + tasks
    r_evening_before: { type: 'task', level: 1, voice: 'assistant', channels: ['lock', 'home'] },
    r_morning_summary: { type: 'task', level: 1, voice: 'assistant', channels: ['lock', 'home'] },
    r_before_time: { type: 'task', level: 2, voice: 'assistant', channels: ['lock', 'banner'] },
    r_at_time: { type: 'task', level: 3, voice: 'assistant', channels: ['lock', 'banner'] },
    r_now_card: { type: 'task', level: 2, voice: 'assistant', homeCard: true, channels: ['home'] },
    r_one_today: { type: 'task', level: 1, voice: 'assistant', channels: ['home'] },
    r_miss: { type: 'task', level: 2, voice: 'assistant', trigger: 'warn', channels: ['lock', 'banner'] },
    r_day_summary: { type: 'task', level: 1, voice: 'assistant', channels: ['lock', 'home'] },
    r_after: { type: 'task', level: 1, voice: 'assistant', channels: ['lock'] }
  };
  // merge a moment's defaults into an event before dispatch
  function fire(moment, ev) { var m = MOMENTS[moment] || {}; return notify(Object.assign({ moment: moment }, m, ev)); }

  // ── one client scheduler: while visible, surface due events in-app from the SAME batch that feeds
  //    server pushes (buildSmartPushBatch). Covers moments 1,2,3,4,11,12,13,15,16,19 in-app. ──
  var LBL = {
    evening_before: 'מחר אימון', workout_morning: 'אימון היום', half_hour: 'בעוד 30 דקות', time_to_go: 'זה הזמן',
    rescue: 'האימון לא התחיל', weekly_summary: 'סיכום שבועי', morning_after: 'סיכום אתמול',
    r_before_time: 'עוד מעט', r_at_time: 'זה הזמן', r_miss: 'פספסת', r_morning_summary: 'סיכום הבוקר',
    r_evening_before: 'מחר', r_one_today: 'המשימה של היום', r_day_summary: 'סיכום היום'
  };
  function cancelPush(id) {   // cancel-by-id: the client will show this event in-app, so drop the pending server push
    try { var uid = root.getPushUserId ? getPushUserId() : 'anon'; if (root.pushFetch) pushFetch('/cleanup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId: uid, cancelIds: [id] }) }); } catch (_) { }
  }
  function batchToEvent(n) {
    var p = n.payload; if (!p || !p.type) return null;
    var moment = n.moment;
    if (moment === 'rescue' || moment === 'r_miss') return null;   // A/B: the missed flow (nfMissedScan) owns the in-app miss — never a second banner from the batch
    var voice = p.type === 'workout' ? 'coach' : 'assistant', prefix = voice === 'coach' ? 'המאמן' : 'אלפרד';
    var label = LBL[moment] || '', decision = (moment === 'long_pause');
    var snooze = function (ev) { try { if (root._v2RouteAction) _v2RouteAction('snooze', p.type, p.id); } catch (_) { } };
    var done = function (ev) { try { if (root.nfComplete) root.nfComplete(p.type, p.id); } catch (_) { } };   // v70: "בוצע" funnels through the one completion path (markNotifDone/_swMarkDoneClient never existed -> was a no-op)
    var actions;
    if (p.type === 'workout') {
      if (decision) actions = [{ label: 'התחל עכשיו', primary: true, navigate: true }, { label: 'הזז למחר' }, { label: 'דלג השבוע' }];
      else actions = [{ label: 'התחל', primary: true, navigate: true }, { label: 'דחה ב-15 דק׳' }];
    } else {
      actions = [{ label: 'בוצע', primary: true, action: done }, { label: 'דחה לשעה', action: snooze }];
    }
    var schedAt = +new Date(n.fireAt); if (isNaN(schedAt)) schedAt = null;   // carry the scheduled fire time so the show-once key tracks a snoozed/edited task or a workout moved the same day
    return { id: n.id, type: p.type, moment: moment, level: n.level || 1, voice: voice, trigger: undefined, decision: decision, entity: { id: p.id, label: label }, stage: p.stage, title: strip(n.title || (prefix + ' · ' + label)), body: strip(n.body || n.title || ''), deepLink: p.type === 'workout' ? 'workout' : null, actions: actions, channels: ['lock'], priority: n.priority, userSet: !!n.userSet, schedAt: schedAt };
  }
  var _sched = {};
  function schedulerTick() {
    if (!enabled() || document.visibilityState !== 'visible') return;   // kill switch
    try { moments(); } catch (_) { }   // standalone time-based moments (10,13,14,17,18,20)
    if (!root.buildSmartPushBatch) return;
    var now = Date.now(), batch = [];
    try { batch = buildSmartPushBatch(2 * 3600000) || []; } catch (_) { }
    batch.forEach(function (n) {
      var fire = +new Date(n.fireAt);
      var oid = n.id + (isNaN(fire) ? '' : '@' + fire);   // occurrence key (= occId of the event batchToEvent builds); a snooze/move -> new fire -> new oid -> not blocked by _sched or a prior 'shown'
      if (isNaN(fire) || fire > now + 60000 || _sched[oid]) return;   // Item 3: app visible -> handle events due within ~60s in-app
      try { if (root.nfEnrich) nfEnrich(n); } catch (_) { }
      var ev = batchToEvent(n); if (!ev) return;
      _sched[oid] = 1;
      try { cancelPush(n.id); } catch (_) { }   // Item 3: cancel the worker push NOW (before it fires) so the lock screen stays quiet while the app is open; a cancelled push never counts toward the budget
      setTimeout(function () {
        ledger.get(oid).then(function (prev) {
          if (prev && (prev.state === 'shown' || prev.state === 'opened')) return;   // a push already delivered THIS occurrence
          notify(ev);
        });
      }, Math.max(0, fire - now));
    });
  }
  function fire_ev(ev) { notify(ev).then(function (shown) { if (shown) cancelPush(ev.id); }); }

  // ── Home card slot (S5 coach/assistant card + moments 17/18) — persistent L2 card under the header ──
  function NotifyHome(ev) {
    var slot = document.getElementById('nfHome');
    if (!slot) { slot = document.createElement('div'); slot.id = 'nfHome'; var hdr = document.querySelector('.header'); var host = document.getElementById('app') || document.body; if (hdr && hdr.parentNode) hdr.parentNode.insertBefore(slot, hdr.nextSibling); else host.insertBefore(slot, host.firstChild); }
    var f = ev.family || fam(ev); var warnGreen = (f === 'warn' || f === 'green');
    var card = document.createElement('div'); card.className = 'nf-home-card nf-l2 nf-' + f; card.setAttribute('dir', 'rtl');
    var head = document.createElement('div'); head.className = 'nf-b-head';
    var ic = warnGreen ? iconCircle(f) : orbEl(f);
    var txt = document.createElement('div'); txt.className = 'nf-b-txt'; txt.innerHTML = '<div class="nf-b-title">' + h(ev.title || '') + '</div><div class="nf-b-body">' + h(ev.body || '') + '</div>';
    var x = document.createElement('button'); x.className = 'nf-b-x'; x.setAttribute('aria-label', 'סגור'); x.innerHTML = IC.close; x.onclick = function () { card.remove(); };
    head.appendChild(ic); head.appendChild(txt); head.appendChild(x); card.appendChild(head);
    var acts = (ev.actions || []).slice(0, 2);
    if (acts.length) { var row = document.createElement('div'); row.className = 'nf-b-acts'; acts.forEach(function (a) { var b = document.createElement('button'); b.className = 'nf-btn ' + (a.primary ? 'nf-btn-pri' : 'nf-btn-sec'); b.textContent = a.label; b.onclick = function (e) { e.stopPropagation(); try { a.action && a.action(ev); } catch (_) { } if (a.navigate) openDeep(ev, true); card.remove(); }; row.appendChild(b); }); card.appendChild(row); }
    card.onclick = function () { openDeep(ev, true); };
    slot.innerHTML = ''; slot.appendChild(card);
  }
  root.NotifyHome = NotifyHome;

  // ── standalone time-based moments not in the push batch: 10 morning_after, 13 r_evening_before,
  //    14 r_morning_summary (greeting by name), 17 r_now_card, 18 r_one_today, 20 r_day_summary ──
  function hm(ts) { try { return new Intl.DateTimeFormat('he-IL', { timeZone: (root.W && W.TZ) || 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', hour12: false }).format(ts); } catch (_) { return ''; } }
  function hourNow() { return +hm(Date.now()).slice(0, 2); }
  function firstName() { try { return (root.gAuth && gAuth.name && String(gAuth.name).split(' ')[0]) || ''; } catch (_) { return ''; } }
  function todaysTasks() { try { var t = root.tasks || []; var tod = ymd(Date.now()); return t.filter(function (x) { return x && !x.completed && x.datetime && ymd(+new Date(x.datetime)) === tod; }).sort(function (a, b) { return +new Date(a.datetime) - +new Date(b.datetime); }); } catch (_) { return []; } }
  function momOk(id) { try { return !root.nfMomentEnabled || root.nfMomentEnabled(id); } catch (_) { return true; } }   // fix5: per-moment Settings toggle
  function moments() {
    if (!enabled() || document.visibilityState !== 'visible') return;   // kill switch
    var now = Date.now(), hr = hourNow(), tod = ymd(now), nm = firstName();
    // 17 r_now_card: a task whose time has arrived (within the last 2h), not done -> Home card, L2 lavender
    try { var active = momOk('r_now_card') && todaysTasks().filter(function (x) { var dt = +new Date(x.datetime); return dt <= now && now - dt < 2 * 3600000; })[0];
      if (active) fire('r_now_card', { entity: { id: active.id, label: active.text }, time: tod + 'now', homeCard: true, level: 2, voice: 'assistant', title: 'אלפרד · עכשיו', body: String(active.text || '').slice(0, 60) + (active.datetime ? ', ' + hm(+new Date(active.datetime)) + '.' : '.'), deepLink: 'task' }); } catch (_) { }
    // 18 r_one_today: morning (07-11) one task for today -> Home card
    try { if (hr >= 7 && hr < 11 && momOk('r_one_today')) { var one = todaysTasks()[0]; if (one) fire('r_one_today', { entity: { id: one.id, label: one.text }, time: tod + 'one', homeCard: true, level: 1, voice: 'assistant', title: 'אלפרד · המשימה של היום', body: String(one.text || '').slice(0, 60) + (one.datetime ? ', ' + hm(+new Date(one.datetime)) + '.' : '.'), deepLink: 'task' }); } } catch (_) { }
    // 14 r_morning_summary: 08:00 greeting by name + count
    try { if (hr === 8 && momOk('r_morning_summary')) { var tt = todaysTasks(); fire('r_morning_summary', { entity: { id: 'daily' }, time: tod + 'm', channels: ['lock', 'home'], homeCard: true, level: 1, voice: 'assistant', title: 'אלפרד · סיכום הבוקר', body: (nm ? nm + ', ' : '') + tt.length + ' משימות היום' + (tt[0] && tt[0].datetime ? '. הראשונה ב-' + hm(+new Date(tt[0].datetime)) + '.' : '.') }); } } catch (_) { }
    // 13 r_evening_before: 20:00 tomorrow's items
    try { if (hr === 20 && momOk('r_evening_before')) { var tomo = ymd(now + 86400000); var tn = (root.tasks || []).filter(function (x) { return x && !x.completed && x.datetime && ymd(+new Date(x.datetime)) === tomo; }).length; if (tn) fire('r_evening_before', { entity: { id: 'eve' }, time: tod + 'e', channels: ['lock', 'home'], homeCard: true, level: 1, voice: 'assistant', title: 'אלפרד · מחר', body: tn + ' משימות מחר. היכונו מראש.' }); } } catch (_) { }
    // 20 r_day_summary: 21:00 daily + Sunday 08:00 weekly
    try { if (hr === 21 && momOk('r_day_summary')) { var done = (root.tasks || []).filter(function (x) { return x && x.completed && x.datetime && ymd(+new Date(x.datetime)) === tod; }).length; fire('r_day_summary', { entity: { id: 'day' }, time: tod + 'd', channels: ['lock', 'home'], homeCard: true, level: 1, voice: 'assistant', title: 'אלפרד · סיכום היום', body: done + ' משימות הושלמו היום. כל הכבוד.' }); }
      if (new Date(now).getDay() === 0 && hr === 8 && momOk('r_day_summary')) { var wbody = ''; try { wbody = root.nfWeeklySummary ? root.nfWeeklySummary() : ''; } catch (_) { } fire('r_day_summary', { entity: { id: 'week' }, time: tod + 'w', channels: ['lock', 'home'], homeCard: true, level: 1, voice: 'assistant', title: 'אלפרד · סיכום שבועי', body: wbody || 'שבוע חדש מתחיל. בוא נתכנן אותו.' }); } } catch (_) { }
    // 10 morning_after: 08:00 if a workout was completed yesterday
    try { if (hr === 8 && root.WorkoutLive && momOk('morning_after')) { var y = ymd(now - 86400000); var ss = (root.WorkoutLive.recentSessions ? WorkoutLive.recentSessions() : []); var didY = ss && ss.some(function (s) { return (s.dateStr || s.date || '').slice(0, 10) === y; }); if (didY) fire('morning_after', { type: 'workout', entity: { id: 'ma', label: 'אימון' }, time: tod + 'ma', channels: ['lock', 'home'], homeCard: true, level: 1, voice: 'coach', title: 'המאמן · סיכום אתמול', body: 'אימון טוב אתמול. היום מנוחה או קל.' }); } } catch (_) { }
  }

  // ── THE single S8 formatter (R1): every push/banner/sheet/card/center title+body is built here.
  //    title = voice prefix + moment label; body = ONE fact; emoji stripped; S8 limits (title<=40, body<=90).
  //    voice: 'coach' -> "המאמן · ...", else "אלפרד · ...". label = the moment headline, fact = the single data fact.
  function s8(voice, label, fact) {
    var pre = (voice === 'coach') ? 'המאמן' : 'אלפרד';
    return { title: strip(pre + ' · ' + (label || '')).slice(0, 40), body: strip(fact || '').slice(0, 90) };
  }

  root.Notify = { notify: notify, fire: fire, ledger: ledger, banner: banner, sheet: sheet, pinned: pinned, refreshPinned: refreshPinned, badge: refreshBadge, syncOnOpen: syncOnOpen, enabled: enabled, schedulerTick: schedulerTick, moments: moments, home: NotifyHome, cancelPush: cancelPush, MOMENTS: MOMENTS, inQuiet: inQuiet, s8: s8, strip: strip, _IC: IC };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.Notify;
})(typeof self !== 'undefined' ? self : this);
