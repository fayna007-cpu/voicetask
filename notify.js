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
      // R52 (E12): a SW push being delivered OUTSIDE (ledger 'shown', inApp falsy) must NOT block the IN-APP surface —
      // the user gets the banner/sheet at the stage time without tapping the push. Block only if it was already surfaced
      // IN-APP (prev.inApp, enforces "one in-app surface per stage, never twice") or the user engaged ('opened'); a
      // non-actionable event merely 'sent' (scheduled, not yet due to re-show on catch-up) still waits.
      if (prev && (prev.state === 'opened' || prev.inApp || (prev.state === 'sent' && !actionable))) return false;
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
  // ══════════════════════════════════════════════════════════════════════════════════════════════
  // BANNER LOOKS — a presentation layer ONLY. It changes how a banner LOOKS, never when/why it fires.
  // The single render function nfbCard(ev,[look]) builds the DOM for 4 types × 3 looks from the SPEC.
  // It derives the type from existing ev fields (never renames an id), reads vt_banner_looks at EVERY
  // render (no load-time caching -> a settings change applies to the very next banner, no reload), and
  // shows a data element only when the event truly carries it (never undefined/NaN/0). Any failure in
  // type/look/data resolution falls back to the default look for that type; the banner still renders.
  var NFB_DEF = { gold: '3', lav: '1', cor: '2', grn: '3' };           // spec §4 defaults per type
  var NFB_GLYPH = {                                                     // spec §6 glyphs (stroke 2, rgb(var(--rgb)))
    gold: '<path d="M6 8v8M3 10v4M18 8v8M21 10v4M6 12h12"/>',
    lav: '<path d="M6 17V11a6 6 0 0 1 12 0v6l1.5 2h-15z"/><path d="M10 21h4"/>',
    cor: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    grn: '<path d="M12 3l2.6 5.6 6 .7-4.5 4.1 1.2 6L12 16.5 6.7 19.4l1.2-6L3.4 9.3l6-.7z"/>'
  };
  function nfbGlyph(type, sz) { sz = sz || 24; return '<svg viewBox="0 0 24 24" width="' + sz + '" height="' + sz + '" fill="none" stroke="rgb(var(--rgb))" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (NFB_GLYPH[type] || NFB_GLYPH.lav) + '</svg>'; }
  // event -> type (spec §1). Derived from EXISTING fields: moment (enriched, most reliable), then id prefix,
  // then trigger/family, then type. Unmapped -> 'lav' (reported). Renames nothing.
  function nfbType(ev) {
    try {
      var id = String((ev && ev.id) || ''), m = (ev && ev.moment) || '', st = (ev && ev.stage) || '', tr = (ev && ev.trigger) || '', fm = (ev && ev.family) || '';
      var GRN = { pr: 1, summary_now: 1, morning_after: 1, weekly_summary: 1, r_day_summary: 1 };
      var COR = { rescue: 1, r_miss: 1 };
      var GOLD = { evening_before: 1, workout_morning: 1, half_hour: 1, card_open: 1, time_to_go: 1, coach_line: 1, rest_end: 1, long_pause: 1 };
      var LAV = { r_at_time: 1, r_before_time: 1, r_morning_summary: 1, r_evening_before: 1, r_now_card: 1, r_one_today: 1, r_after: 1, bill: 1 };
      if (GRN[m]) return 'grn'; if (COR[m]) return 'cor'; if (GOLD[m]) return 'gold'; if (LAV[m]) return 'lav';
      if (/^overdue_/.test(id) || /^r_miss/.test(id) || st === 'overdue' || st === 'rescue') return 'cor';
      if (/^(tat_|task_|tmorning_|fup_task_|fup_r_|rslot_|rmorning_|bill_|gcal_|evening_|ms_|weekly_)/.test(id)) return 'lav';
      if (tr === 'green' || fm === 'green') return 'grn';
      if (tr === 'warn' || fm === 'warn') return 'cor';
      if (fm === 'gold' || (ev && ev.type === 'workout')) return 'gold';
      if (fm === 'lav' || (ev && (ev.type === 'task' || ev.type === 'routine' || ev.type === 'bill'))) return 'lav';
    } catch (_) { }
    return 'lav';
  }
  // look for a type: explicit override wins (settings preview / ev.nfbLook), else vt_banner_looks (READ EVERY
  // render), else the type default. Missing / invalid / out-of-range (not 1..3) -> default. try/catch (spec §4).
  function nfbLook(type, override) {
    var v = override;
    if (v == null) { try { var s = JSON.parse(localStorage.getItem('vt_banner_looks') || 'null'); if (s && s[type] != null) v = s[type]; } catch (_) { } }
    v = parseInt(v, 10);
    if (!(v >= 1 && v <= 3)) v = parseInt(NFB_DEF[type] || '1', 10);
    return v;
  }
  function nfbMs(ev) { try { if (ev && ev.schedAt != null && !isNaN(+ev.schedAt)) return +ev.schedAt; if (ev && ev.time != null && typeof ev.time !== 'object' && !isNaN(+ev.time) && ('' + ev.time).length >= 10) return +ev.time; } catch (_) { } return null; }
  function nfbHM(ms) { try { var s = new Date(ms).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit', hour12: false }); return /NaN|Invalid/.test(s) ? null : s; } catch (_) { return null; } }
  // data elements (spec §3) — ONLY what the event really carries. A preview/demo may pass an explicit ev.nfb bag
  // {chip, arc(0..1), stats:[{s,b}]}; a real event derives a minimal safe set. Nothing fabricated: a missing piece
  // is omitted (no "0"/undefined/NaN). Validation strips any non-finite arc or empty stat.
  function nfbData(ev, type) {
    var d = { chip: null, arc: null, stats: [] };
    try {
      var bag = ev && ev.nfb;
      if (bag && typeof bag === 'object') {
        if (bag.chip != null && bag.chip !== '' && !/undefined|NaN/.test(String(bag.chip))) d.chip = String(bag.chip);
        if (typeof bag.arc === 'number' && isFinite(bag.arc)) d.arc = Math.max(0, Math.min(1, bag.arc));
        if (Array.isArray(bag.stats)) d.stats = bag.stats.filter(function (s) { return s && s.s != null && s.s !== '' && s.b != null && s.b !== '' && !/undefined|NaN/.test(String(s.b)); }).map(function (s) { return { s: String(s.s), b: String(s.b) }; }).slice(0, 3);
        return d;
      }
      var ms = nfbMs(ev), hhmm = ms ? nfbHM(ms) : null;
      if (type === 'lav') { if (hhmm) { d.chip = hhmm; d.stats.push({ s: 'שעה', b: hhmm }); } }
      else if (type === 'cor') { if (ms) { var late = Math.round((Date.now() - ms) / 60000); if (late > 0 && isFinite(late)) d.chip = '+' + late + ' דק׳'; } d.arc = 1; }
      else if (type === 'grn') { d.arc = 1; }
      else if (type === 'gold') { /* duration/exercises/cell need a lookup the render layer must not do -> omitted unless an ev.nfb bag carries them */ }
    } catch (_) { }
    return d;
  }
  function nfbSplitTitle(ev) {
    var t = ''; try { t = strip((ev && ev.title) || ''); } catch (_) { t = ''; }
    var pf = 'אלפרד'; try { pf = prefix(ev); } catch (_) { }
    var head = t, i = t.indexOf(' · ');
    if (i >= 0) { pf = t.slice(0, i); head = t.slice(i + 3); }
    return { pf: pf, head: head || t || pf };
  }
  function nfbEyebrowName(ev, type) { return type === 'gold' ? 'אימון' : type === 'cor' ? 'פספוס' : type === 'grn' ? 'הישג' : (ev && ev.type === 'routine' ? 'שגרה' : 'משימה'); }
  function nfbWhen(ev, data) { try { if (data && data.chip && /^\d{1,2}:\d{2}$/.test(data.chip)) return data.chip; } catch (_) { } return 'עכשיו'; }
  function nfbRing(type, arc) {
    var a = (typeof arc === 'number' && isFinite(arc)) ? Math.max(0, Math.min(1, arc)) : 1, off = (125.66 * (1 - a)).toFixed(2);
    return '<span class="nfb-ring"><svg class="nfb-ring-track" viewBox="0 0 50 50" width="50" height="50" aria-hidden="true"><circle cx="25" cy="25" r="20" fill="none" stroke="rgba(255,255,255,.12)" stroke-width="3"/><circle class="nfb-ring-arc" cx="25" cy="25" r="20" fill="none" style="stroke:rgb(var(--rgb))" stroke-width="3" stroke-linecap="round" stroke-dasharray="125.66" stroke-dashoffset="' + off + '" transform="rotate(-90 25 25)"/></svg>' + nfbGlyph(type, 22) + '</span>';
  }
  function nfbActs(ev) {
    var acts = ((ev && ev.actions) || []).slice(0, 2); if (!acts.length) return '';
    var anyPri = acts.some(function (a) { return a.primary; });
    return '<div class="nfb-acts">' + acts.map(function (a, i) { var cls = (a.primary || (!anyPri && i === 0)) ? 'nfb-b-pri' : 'nfb-b-sec'; return '<button type="button" class="' + cls + '" data-ai="' + i + '">' + h(a.label) + '</button>'; }).join('') + '</div>';
  }
  function nfbBuild(ev, type, look, data) {
    var card = document.createElement('div'); card.className = 'nfb-bn nfb-l' + look + ' nfb-t-' + type; card.setAttribute('dir', 'rtl');
    var T = nfbSplitTitle(ev), body = h(strip((ev && ev.body) || '')), glyph = nfbGlyph(type, 24), html;
    if (look === 1) {
      var chip = (data && data.chip) ? '<span class="nfb-chip">' + h(data.chip) + '</span>' : '';
      html = '<div class="nfb-rw"><span class="nfb-tile">' + glyph + '</span><div class="nfb-tx"><div class="nfb-tt"><span class="nfb-pf">' + h(T.pf) + ' ·</span> ' + h(T.head) + '</div>' + (body ? '<div class="nfb-bd">' + body + '</div>' : '') + '</div>' + chip + '</div>';
    } else if (look === 2) {
      html = '<div class="nfb-rw" style="gap:14px">' + nfbRing(type, data && data.arc) + '<div class="nfb-tx"><div class="nfb-ey"><i></i><span>' + h(nfbEyebrowName(ev, type)) + '</span><span class="nfb-tm">' + h(nfbWhen(ev, data)) + '</span></div><div class="nfb-tt">' + h(T.head) + '</div>' + (body ? '<div class="nfb-bd">' + body + '</div>' : '') + '</div></div>' + nfbActs(ev);
    } else {
      var stats = (data && data.stats && data.stats.length) ? '<div class="nfb-stats">' + data.stats.map(function (s) { return '<div><span>' + h(s.s) + '</span><b>' + h(s.b) + '</b></div>'; }).join('') + '</div>' : '';
      html = '<div class="nfb-ey"><i></i><span>' + h(nfbEyebrowName(ev, type)) + '</span><span class="nfb-tm">' + h(nfbWhen(ev, data)) + '</span></div><div><div class="nfb-tt"><span class="nfb-pf2">' + h(T.pf) + '</span>' + h(T.head) + '</div>' + (body ? '<div class="nfb-bd">' + body + '</div>' : '') + '</div>' + stats + nfbActs(ev);
    }
    card.innerHTML = html; return card;
  }
  function nfbMinimal(ev, type) { var c = document.createElement('div'); c.className = 'nfb-bn nfb-l1 nfb-t-' + (type || 'lav'); c.setAttribute('dir', 'rtl'); var T = nfbSplitTitle(ev); c.innerHTML = '<div class="nfb-rw"><span class="nfb-tile">' + nfbGlyph(type || 'lav', 24) + '</span><div class="nfb-tx"><div class="nfb-tt">' + h(T.head) + '</div></div></div>'; return c; }
  // THE single render function. (ev, [lookOverride]) -> a detached card element. Failsafe (spec §0.3): any throw
  // in type/look/data/build falls back to the type's default look; a second throw yields a minimal safe card.
  function nfbCard(ev, lookOverride) {
    try { nfbEnsureCSS(); } catch (_) { }   // so a standalone preview (settings screen) is styled too; idempotent
    var type, look, data;
    try { type = nfbType(ev); } catch (_) { type = 'lav'; }
    if (lookOverride == null && ev && ev.nfbLook != null) lookOverride = ev.nfbLook;
    try { look = nfbLook(type, lookOverride); } catch (_) { look = parseInt(NFB_DEF[type] || '1', 10); }
    try { data = nfbData(ev, type); } catch (_) { data = { chip: null, arc: null, stats: [] }; }
    try { return nfbBuild(ev, type, look, data); }
    catch (_) { try { return nfbBuild(ev, type, parseInt(NFB_DEF[type] || '1', 10), { chip: null, arc: null, stats: [] }); } catch (e) { return nfbMinimal(ev, type); } }
  }
  // CSS (spec §5, nfb- prefix) injected once from the render layer — no change to style.css.
  function nfbEnsureCSS() {
    try {
      if (document.getElementById('nfb-css')) return;
      var st = document.createElement('style'); st.id = 'nfb-css';
      st.textContent = ''
        + '.nfb-t-gold{--rgb:216,184,120;--al:#EBD6A6;--f1:#F6E6BE;--f2:#C9A867;--d1:#2B2213;--d2:#14100A;--gl:#2A200C}'
        + '.nfb-t-lav{--rgb:169,159,216;--al:#CFC8EE;--f1:#E6E1FA;--f2:#A296D6;--d1:#26213F;--d2:#121020;--gl:#1C1640}'
        + '.nfb-t-cor{--rgb:217,139,115;--al:#EFB9A6;--f1:#F8D2C4;--f2:#D08068;--d1:#3B2019;--d2:#1A0F0C;--gl:#2E130A}'
        + '.nfb-t-grn{--rgb:134,184,154;--al:#BFE0CC;--f1:#D8F0E0;--f2:#78AA8B;--d1:#15291F;--d2:#0A1510;--gl:#0C2216}'
        + '.nfb-bn{position:relative;box-sizing:border-box;display:flex;flex-direction:column;overflow:hidden;font-variant-numeric:tabular-nums;width:100%}'
        + '.nfb-bn:after{content:"";position:absolute;inset:0;border-radius:inherit;padding:1px;pointer-events:none;background:linear-gradient(145deg,rgba(255,255,255,.5),rgba(255,255,255,.08) 34%,rgba(var(--rgb),.06) 62%,rgba(var(--rgb),.5));-webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;mask:linear-gradient(#000 0 0) content-box exclude,linear-gradient(#000 0 0)}'
        + '.nfb-rw{display:flex;align-items:center;gap:12px}'
        + '.nfb-tx{flex:1;min-width:0}'
        + '.nfb-pf{color:rgb(var(--rgb))}'
        + '.nfb-tile{position:relative;width:42px;height:42px;border-radius:13px;flex:none;display:flex;align-items:center;justify-content:center;background:linear-gradient(145deg,rgba(var(--rgb),.3),rgba(var(--rgb),.05));box-shadow:inset 0 1px 0 rgba(255,255,255,.28),0 4px 12px rgba(0,0,0,.35)}'
        + '.nfb-tile svg{filter:drop-shadow(0 0 6px rgba(var(--rgb),.7))}'
        + '.nfb-ring{position:relative;width:50px;height:50px;flex:none;display:flex;align-items:center;justify-content:center}'
        + '.nfb-ring svg.nfb-ring-track{position:absolute;inset:0}'
        + '.nfb-ring .nfb-ring-arc{filter:drop-shadow(0 0 6px rgba(var(--rgb),.7))}'
        + '.nfb-ey{display:flex;align-items:center;gap:7px;font-size:11px;font-weight:700;letter-spacing:.6px;color:rgb(var(--rgb))}'
        + '.nfb-ey i{width:6px;height:6px;border-radius:50%;background:currentColor;box-shadow:0 0 8px currentColor;flex:none}'
        + '.nfb-ey .nfb-tm{margin-right:auto;color:rgba(235,235,245,.5);font-weight:600;letter-spacing:0;font-size:12px}'
        + '.nfb-chip{align-self:center;flex:none;font-size:12px;font-weight:650;padding:4px 10px;border-radius:999px;color:var(--al);background:rgba(255,255,255,.06);box-shadow:inset 0 0 0 .5px rgba(255,255,255,.16)}'
        + '.nfb-b-pri{min-height:44px;height:44px;padding:0 20px;border-radius:22px;border:0;font-family:inherit;font-size:15px;font-weight:650;cursor:pointer;background:linear-gradient(180deg,var(--f1),var(--f2));color:var(--gl);box-shadow:inset 0 1px 0 rgba(255,255,255,.6),0 6px 16px rgba(var(--rgb),.22)}'
        + '.nfb-b-sec{min-height:44px;height:44px;padding:0 18px;border-radius:22px;border:0;font-family:inherit;font-size:15px;font-weight:600;cursor:pointer;background:rgba(255,255,255,.08);color:#F5F5F7;box-shadow:inset 0 0 0 .5px rgba(255,255,255,.18)}'
        + '.nfb-l1{padding:12px 14px;border-radius:22px;background:linear-gradient(180deg,rgba(255,255,255,.06),rgba(255,255,255,.02)),rgba(34,34,38,.7);-webkit-backdrop-filter:blur(30px) saturate(180%);backdrop-filter:blur(30px) saturate(180%);box-shadow:0 12px 30px rgba(0,0,0,.5)}'
        + '.nfb-l1 .nfb-tt{font-size:15px;font-weight:650;color:#F5F5F7;line-height:1.3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
        + '.nfb-l1 .nfb-bd{font-size:13.5px;color:rgba(235,235,245,.6);margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
        + '.nfb-l2{padding:14px;gap:12px;border-radius:26px;background:radial-gradient(120% 100% at 100% 0%,rgba(var(--rgb),.2),rgba(var(--rgb),0) 60%),linear-gradient(180deg,rgba(255,255,255,.07),rgba(255,255,255,.02)),rgba(30,30,34,.74);-webkit-backdrop-filter:blur(30px) saturate(180%);backdrop-filter:blur(30px) saturate(180%);box-shadow:0 14px 36px rgba(0,0,0,.5)}'
        + '.nfb-l2 .nfb-tt{font-size:17px;font-weight:650;color:#F5F5F7;line-height:1.25;margin-top:5px}'
        + '.nfb-l2 .nfb-bd{font-size:14px;color:rgba(235,235,245,.64);margin-top:2px;line-height:1.4}'
        + '.nfb-l2 .nfb-acts{display:flex;gap:8px}.nfb-l2 .nfb-acts .nfb-b-pri{flex:1.3}.nfb-l2 .nfb-acts .nfb-b-sec{flex:1}'
        + '.nfb-l3{padding:18px;gap:14px;border-radius:30px;background:radial-gradient(90% 80% at 100% 0%,rgba(var(--rgb),.3),rgba(var(--rgb),0) 62%),linear-gradient(160deg,var(--d1),var(--d2));box-shadow:0 22px 48px rgba(0,0,0,.55),0 0 0 .5px rgba(0,0,0,.6)}'
        + '.nfb-l3:before{content:"";position:absolute;inset:0;pointer-events:none;background-image:radial-gradient(rgba(255,255,255,.1) 1px,transparent 1.3px);background-size:10px 10px;-webkit-mask-image:linear-gradient(205deg,#000,transparent 52%);mask-image:linear-gradient(205deg,#000,transparent 52%)}'
        + '.nfb-l3 > *{position:relative}'
        + '.nfb-l3 .nfb-tt{font-size:27px;font-weight:700;line-height:1.1;margin-top:8px;background:linear-gradient(180deg,var(--f1),var(--f2));-webkit-background-clip:text;background-clip:text;color:transparent;-webkit-text-fill-color:transparent}'
        + '.nfb-l3 .nfb-tt .nfb-pf2{font-size:15px;font-weight:600;-webkit-text-fill-color:rgba(235,235,245,.7);color:rgba(235,235,245,.7);display:block;margin-bottom:3px}'
        + '.nfb-l3 .nfb-bd{font-size:14.5px;color:rgba(235,235,245,.7);margin-top:6px;line-height:1.4}'
        + '.nfb-l3 .nfb-stats{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;padding-top:12px;border-top:.5px solid rgba(255,255,255,.14)}'
        + '.nfb-l3 .nfb-stats div span{display:block;font-size:11px;color:rgba(235,235,245,.5);letter-spacing:.3px}'
        + '.nfb-l3 .nfb-stats div b{display:block;font-size:15px;font-weight:650;color:#F5F5F7;margin-top:1px}'
        + '.nfb-l3 .nfb-acts{display:flex;align-items:center;gap:8px}.nfb-l3 .nfb-acts .nfb-b-pri{flex:1.4;height:48px;min-height:48px;border-radius:24px}.nfb-l3 .nfb-acts .nfb-b-sec{flex:1;height:48px;min-height:48px;border-radius:24px}'
        // positioned slide host + close affordance (placement/timing identical to the old .nf-banner)
        + '.nfb-host{position:fixed;top:calc(env(safe-area-inset-top,0px) + 8px);left:12px;right:12px;z-index:9000;max-width:468px;margin:0 auto;transform:translateY(-130%);transition:transform .28s cubic-bezier(.2,.9,.3,1),opacity .2s;opacity:0}'
        + '.nfb-host.on{transform:none;opacity:1}.nfb-host.out{transform:translateY(-130%);opacity:0}'
        + '.nfb-x{position:absolute;top:8px;inset-inline-start:8px;width:44px;height:44px;border-radius:50%;border:0;background:rgba(255,255,255,.07);color:#F5F5F7;display:flex;align-items:center;justify-content:center;cursor:pointer;z-index:4;padding:0}'
        + '.nfb-x svg{width:17px;height:17px}'
        + '@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))){.nfb-l1,.nfb-l2{background:rgba(30,30,34,.96)}}'
        + '@media (prefers-reduced-motion:reduce){.nfb-host{transition:none}}';
      (document.head || document.documentElement).appendChild(st);
    } catch (_) { }
  }
  // demo/preview sample events (used by the settings screen "שלח דוגמה" + thumbnails; __demo__ -> recordCenter skips)
  var NFB_SAMPLE = {
    gold: { type: 'workout', moment: 'time_to_go', voice: 'coach', family: 'gold', title: 'המאמן · הגיע הזמן', body: 'גב וכתפיים', entity: { id: '__demo__', label: 'אימון' }, actions: [{ label: 'התחל', primary: true }, { label: 'דחה ב-15 דק׳' }], nfb: { chip: '52 דק׳', arc: 1, stats: [{ s: 'משך', b: '52 דק׳' }, { s: 'תרגילים', b: '6' }, { s: 'תא', b: '214' }] } },
    lav: { type: 'task', moment: 'r_at_time', voice: 'assistant', family: 'lav', title: 'אלפרד · זה הזמן', body: 'עריכת וידאו בקלוד', entity: { id: '__demo__', label: 'משימה' }, actions: [{ label: 'בוצע', primary: true }, { label: 'דחה לשעה' }], nfb: { chip: '09:00', arc: 0.68, stats: [{ s: 'שעה', b: '09:00' }, { s: 'יום', b: 'שלישי' }, { s: 'קטגוריה', b: 'מקצועי' }] } },
    cor: { type: 'task', moment: 'r_miss', voice: 'assistant', trigger: 'warn', family: 'warn', title: 'אלפרד · פספסת', body: 'מדיטציה', entity: { id: '__demo__', label: 'שגרה' }, actions: [{ label: 'עשה עכשיו', primary: true }, { label: 'דלג' }], nfb: { chip: '+45 דק׳', arc: 1, stats: [{ s: 'היה ב', b: '08:00' }, { s: 'איחור', b: '45 דק׳' }, { s: 'קטגוריה', b: 'אישי' }] } },
    grn: { type: 'workout', moment: 'pr', voice: 'coach', trigger: 'green', family: 'green', title: 'המאמן · שיא חדש', body: 'משיכה בכבל', entity: { id: '__demo__', label: 'הישג' }, actions: [{ label: 'מעולה', primary: true }, { label: 'הצג' }], nfb: { chip: '+2.5 ק״ג', arc: 1, stats: [{ s: 'משקל', b: '62.5 ק״ג' }, { s: 'חזרות', b: '9' }, { s: 'שיפור', b: '+2.5' }] } }
  };
  // "שלח דוגמה": a real transient banner for a type+look, rendered by the SAME render function — but it BYPASSES
  // notify()/_notify(), so it writes NO ledger row, NO center item, and never touches the show-once guard of real
  // events (spec §4 / acceptance 7). It is only the slot-1 banner() queue + renderBanner.
  function previewBanner(type, look) {
    try { var base = NFB_SAMPLE[type] || NFB_SAMPLE.lav; var ev = Object.assign({}, base, { id: 'nfbdemo_' + type, level: 2 }); if (look != null) ev.nfbLook = look; return banner(ev); } catch (_) { return Promise.resolve(); }
  }

  function renderBanner(ev, onClose) {
    nfbEnsureCSS();
    var host = document.createElement('div'); host.className = 'nfb-host'; host.setAttribute('dir', 'rtl'); host.setAttribute('role', 'alert');
    var card; try { card = nfbCard(ev); } catch (_) { card = nfbMinimal(ev, 'lav'); }   // look read at render time (no cache); failsafe -> still a card
    host.appendChild(card);
    var x = document.createElement('button'); x.type = 'button'; x.className = 'nfb-x'; x.setAttribute('aria-label', 'סגור'); x.innerHTML = IC.close; host.appendChild(x);
    document.body.appendChild(host);
    var hideT = 0, closed = false;
    function close() { if (closed) return; closed = true; clearTimeout(hideT); host.classList.remove('on'); host.classList.add('out'); setTimeout(function () { try { host.remove(); } catch (_) { } onClose && onClose(); }, 300); }
    // buttons are the event's existing actions (SAME handlers as before): a.action(ev), navigate -> openDeep, then close
    var acts = (ev.actions || []).slice(0, 2);
    try { card.querySelectorAll('[data-ai]').forEach(function (b) { var a = acts[+b.getAttribute('data-ai')]; if (!a) return; b.onclick = function (e) { e.stopPropagation(); try { a.action && a.action(ev); } catch (_) { } if (a.navigate) openDeep(ev, true); close(); }; }); } catch (_) { }
    requestAnimationFrame(function () { host.classList.add('on'); });
    x.onclick = function (e) { e.stopPropagation(); close(); };
    host.onclick = function () { openDeep(ev, true); close(); };
    // swipe up to dismiss (unchanged)
    var sy = null; host.addEventListener('touchstart', function (e) { sy = e.touches[0].clientY; }, { passive: true });
    host.addEventListener('touchmove', function (e) { if (sy == null) return; var dy = e.touches[0].clientY - sy; if (dy < -40) { sy = null; close(); } }, { passive: true });
    hideT = setTimeout(close, 6000);                      // stays 6s
  }

  // ── slot 3: decision sheet (3 answers) ──
  var sheetOpen = false;
  function sheet(ev) {
    // R25 (v6 user decision 2026-12-09): an ASK stage ALWAYS pops up as a sheet in the foreground — NO exception for a live
    // workout or for typing. The old live-workout defer and the typing/live-workout banner fallback (nfSurfaceException) are
    // REMOVED. Reason: the user prefers an unmissable pop-up over a banner that can be ignored. Safety (R25 a–d) is preserved
    // because the sheet is a modal OVERLAY: it never touches the underlying input/draft/caret or the WorkoutLive timer/session
    // (those live in the page/WorkoutLive behind the dim), and closing it restores the exact screen underneath. R25c queueing
    // (an already-open sheet defers the next) stays via the sheetOpen gate below.
    return new Promise(function (resolve) { renderSheet(ev, resolve); });
  }
  function renderSheet(ev, resolve) {
    if (sheetOpen) { setTimeout(function () { renderSheet(ev, resolve); }, 800); return; }   // R25c: only an already-open confirm card queues the next one (never a banner, never dropped)
    sheetOpen = true;
    try { if (ev.ask && root.nfJourneyRecordShown && ev.entity) root.nfJourneyRecordShown(ev.type === 'workout' ? 'workout' : 'task', ev.entity.id, ev.stage || 't0', 'card'); } catch (_) { }   // R23: record the ask shown
    var f = ev.family; var dim = document.createElement('div'); dim.className = 'nf-dim'; dim.setAttribute('dir', 'rtl');
    var sh = document.createElement('div'); sh.className = 'nf-sheet nf-' + f;
    var head = '<div class="nf-sheet-handle"></div><div class="nf-sheet-head">' + orbEl(f).outerHTML + '<div class="nf-sheet-tt"><div class="nf-sheet-title">' + h(ev.title || '') + '</div><div class="nf-sheet-body">' + h(ev.body || '') + '</div></div></div>';
    var acts = ev.actions || [];
    var primary = acts.filter(function (a) { return a.primary; })[0] || acts[0];
    var rest = acts.filter(function (a) { return a !== primary; }).slice(0, 3);   // confirm card: up to 4 answers (primary + 3)
    var btns = '<button class="nf-sheet-pri" data-i="p">' + h(primary ? primary.label : 'אישור') + '</button>' + (rest.length ? '<div class="nf-sheet-row">' + rest.map(function (a, i) { return '<button class="nf-sheet-out" data-i="' + i + '">' + h(a.label) + '</button>'; }).join('') + '</div>' : '');
    sh.innerHTML = head + btns; dim.appendChild(sh); document.body.appendChild(dim);
    requestAnimationFrame(function () { dim.classList.add('on'); });
    var answered = false;
    function close() { dim.classList.remove('on'); setTimeout(function () { try { dim.remove(); } catch (_) { } sheetOpen = false; resolve && resolve(); }, 260); }
    function done(a) { answered = true; close(); try { a && a.action && a.action(ev); } catch (_) { } if (a && a.deep !== false) openDeep(ev, true); }
    sh.querySelector('.nf-sheet-pri').onclick = function () { done(primary); };
    sh.querySelectorAll('.nf-sheet-out').forEach(function (b) { b.onclick = function () { done(rest[+b.getAttribute('data-i')]); }; });
    // R25/R26: dismiss (tap the backdrop) without answering = unanswered -> close, leave the pending item; do NOT loop.
    dim.addEventListener('click', function (e) { if (e.target === dim && !answered) close(); });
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
      // in-app parity (addendum): a TASK banner tap opens the confirm card for that exact occurrence (stage-aware),
      // never a bare screen; the tap itself changes nothing (nfOpenConfirmCard only shows the card).
      if (ev.type === 'task' && root.nfOpenConfirmCard) { root.nfOpenConfirmCard('task', id, ev.stage); return; }
      if (ev.type === 'routine' && root.nfOpenConfirmCard) { root.nfOpenConfirmCard('routine', id, ev.stage); return; }   // R28: routine banner tap -> its own confirm card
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
    // R8/R9: a JOURNEY ask stage (task T0/follow-up, workout T0/repeat) opens the confirm card (§3 labels) -> nfJourneyAnswer.
    // Batch-2 journey = PLAIN TASK (R14) + WORKOUT (R15). Routines (recurring, non-workout) keep their legacy banner — their
    // own journey/confirm-card (task-style answers via toggleRoutineComplete) is Batch 3; routing a routine here would show
    // §3 task answers whose "בוצע" calls nfComplete('task',rid__dt) and no-ops. So: task only.
    // Batch-3: a meeting (task flagged פגישה) carries p.meeting; its stages use MEETING labels (§3), NOT the plain-task ones.
    var jmeeting = p.type === 'task' && p.meeting && /^(headsup|early|primary|repeat|end)$/.test(p.stage || '');
    var jtask = p.type === 'task' && !p.meeting && /^(primary|followup)$/.test(p.stage || '');
    var jwk = p.type === 'workout' && /^(timetogo|repeat|eve|eveningBefore|morn|morning|warmup|unlock|end)$/.test(p.stage || '');   // Batch-3: lead-up + end are journey stages too (WkBrief uses morning/eveningBefore; the inline emitter uses morn/eve)
    var jbefore = p.type === 'task' && !p.meeting && (p.stage === 'before');   // BC-1: informational early reminder (plain task)
    var jroutine = p.type === 'routine' && /^(primary|followup)$/.test(p.stage || '');   // R28: routine ask -> confirm sheet (existing answers/functions)
    var jroutinePre = p.type === 'routine' && (p.stage === 'morning');   // R30: routine FIRST pre-time stage (morning heads-up) -> אני זוכר / נדחה
    var rtPreConfirmed = jroutinePre && root.nfJourneyHasConfirm && root.nfJourneyHasConfirm('routine', p.id);
    var jwkLead = jwk && /^(eve|eveningBefore|morn|morning|warmup|unlock)$/.test(p.stage || '');
    // the inline emitter marks a R22-confirmed pre-stage with p.ask===false. The WkBrief path (resolved program) sets no
    // p.ask, so for a workout LEAD-UP we also consult the journey record directly -> once confirmed, it goes informational.
    var wkConfirmed = jwkLead && root.nfJourneyHasConfirm && root.nfJourneyHasConfirm('workout', p.id);
    var isAsk = (p.ask !== false) && !wkConfirmed;
    var ask = (jtask || (jwk && isAsk) || (jmeeting && isAsk)), jtype = (p.type === 'workout') ? 'workout' : 'task', A = root.nfJourneyAnswer;
    var mk = function (lbl, ans, pri, nav) { return { label: lbl, primary: !!pri, navigate: !!nav, deep: false, action: function () { A(jtype, p.id, ans, { stage: p.stage, surface: 'card' }); } }; };
    var actions;
    if (jmeeting && A && isAsk) {   // §3 meeting cards -> confirm sheet
      actions = (p.stage === 'headsup') ? [mk('אני זוכר', 'confirm', true), mk('נדחה', 'move'), mk('בטל פגישה', 'cancelled')]
        : (p.stage === 'early') ? [mk('עדיין בתוקף', 'confirm_valid', true), mk('נדחה', 'move'), mk('לא בתוקף (ביטול)', 'cancelled')]
          : (p.stage === 'end') ? [mk('הגעתי', 'arrived', true), mk('נדחה', 'move'), mk('לא הגעתי', 'notarrived')]   // §3 v7: END has no "בדרך"
            : [mk('הגעתי', 'arrived', true), mk('בדרך', 'onway'), mk('נדחה', 'move'), mk('לא הגעתי', 'notarrived')];   // T0 / repeat
      decision = true;
    } else if (ask && A) {
      actions = jwk
        ? (jwkLead ? [mk('אני מתכונן', 'confirm', true), mk('נדחה', 'move'), mk('לא אתאמן', 'notdone')]   // §3 workout lead-up
          : (p.stage === 'end') ? [mk('התאמנתי', 'done', true), mk('לא התאמנתי', 'notdone'), mk('נדחה', 'move')]   // §3 workout end
            : [mk('להתחיל עכשיו', 'start', true, true), mk("בעוד 10 דק'", 'remind'), mk('נדחה', 'move'), mk('לא אתאמן', 'notdone')])   // §3 workout T0/repeat
        : [mk('בוצע', 'done', true), mk("בעוד 10 דק'", 'remind'), mk('נדחה', 'move'), mk('לא בוצע', 'notdone')];                    // §3 task T0/repeat
      decision = true;   // route to the confirm card (sheet); R25: ask stages always a sheet (no banner fallback)
    } else if (jbefore && A) {
      actions = [mk('אני מטפל בזה', 'ack', true), mk('נדחה', 'move')];   // BC-1: informational banner shows the SAME buttons as its card (in-app parity); NOT an ask (banner, not sheet); tap opens the card
    } else if (jmeeting && A) {   // informational meeting pre-stage (R22 already confirmed) -> banner; tap opens the card
      actions = [mk('אני זוכר', 'confirm', true)];
    } else if (jwkLead && A) {   // R22: a CONFIRMED workout lead-up -> informational banner (no ask); its tap opens the card
      actions = [mk('אני מתכונן', 'confirm', true)];
    } else if (jroutinePre && A && !rtPreConfirmed) {   // R30: routine FIRST pre-time stage (unconfirmed) -> ask sheet "אני זוכר / נדחה" (confirm recorded via the one answer fn)
      actions = [{ label: 'אני זוכר', primary: true, action: function () { A('routine', p.id, 'confirm', { stage: 'morning', surface: 'card' }); } }, { label: 'נדחה', action: function () { A('routine', p.id, 'move', { stage: 'morning', surface: 'card' }); } }];
      decision = true;
    } else if (jroutinePre && A) {   // R30: after confirmation, a routine pre-time stage is an informational banner (tap opens the card)
      actions = [{ label: 'אני זוכר', primary: true, action: function () { A('routine', p.id, 'confirm', { stage: 'morning', surface: 'card' }); } }];
    } else if (jroutine && A) {   // R28/BC-2: routine at-time ask -> confirm sheet; answers via the EXISTING functions (nfComplete->toggleRoutineComplete; openPostpone), NOT the task answer fn
      actions = [{ label: 'בוצע', primary: true, action: done }, { label: 'דחה לשעה', action: snooze }];
      decision = true;
    } else if (p.type === 'workout') {
      if (decision) actions = [{ label: 'התחל עכשיו', primary: true, navigate: true }, { label: 'הזז למחר' }, { label: 'דלג השבוע' }];
      else actions = [{ label: 'התחל', primary: true, navigate: true }, { label: 'דחה ב-15 דק׳' }];
    } else {
      actions = [{ label: 'בוצע', primary: true, action: done }, { label: 'דחה לשעה', action: snooze }];
    }
    var schedAt = +new Date(n.fireAt); if (isNaN(schedAt)) schedAt = null;   // carry the scheduled fire time so the show-once key tracks a snoozed/edited task or a workout moved the same day
    return { id: n.id, type: p.type, moment: moment, level: n.level || 1, voice: voice, trigger: undefined, decision: decision, ask: ask, entity: { id: p.id, label: label }, stage: p.stage, title: strip(n.title || (prefix + ' · ' + label)), body: strip(n.body || n.title || ''), deepLink: p.type === 'workout' ? 'workout' : null, actions: actions, channels: ['lock'], priority: n.priority, userSet: !!n.userSet, schedAt: schedAt };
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

  root.Notify = { notify: notify, fire: fire, ledger: ledger, banner: banner, sheet: sheet, pinned: pinned, refreshPinned: refreshPinned, badge: refreshBadge, syncOnOpen: syncOnOpen, enabled: enabled, schedulerTick: schedulerTick, moments: moments, home: NotifyHome, cancelPush: cancelPush, MOMENTS: MOMENTS, inQuiet: inQuiet, s8: s8, strip: strip, _IC: IC,
    // banner-looks presentation layer (spec): the single render fn + helpers, used by the settings screen + proofs
    bannerType: nfbType, bannerLook: nfbLook, renderBannerCard: nfbCard, previewBanner: previewBanner, bannerLookDefaults: NFB_DEF,
    bannerSample: function (t) { var s = NFB_SAMPLE[t] || NFB_SAMPLE.lav; try { return JSON.parse(JSON.stringify(s)); } catch (_) { return s; } } };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.Notify;
})(typeof self !== 'undefined' ? self : this);
