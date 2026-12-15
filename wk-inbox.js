// wk-inbox.js — J9 NOTIFICATION CENTER. A persistent local inbox so no Alfred notification is lost.
// Storage = IndexedDB (survives restarts); works in BOTH the page and the service worker (shared DB).
// Items: {id, ts, category, title, body, read, deepLink}. Cap 100, keep 30 days, local only, nothing sent anywhere.
(function (root) {
  'use strict';
  var DB = 'alfred-inbox', STORE = 'items', CAP = 100, KEEP_MS = 30 * 24 * 3600 * 1000;

  function open() {
    return new Promise(function (res, rej) {
      var r = indexedDB.open(DB, 1);
      r.onupgradeneeded = function () { var db = r.result; if (!db.objectStoreNames.contains(STORE)) { var os = db.createObjectStore(STORE, { keyPath: 'id' }); os.createIndex('ts', 'ts'); } };
      r.onsuccess = function () { res(r.result); }; r.onerror = function () { rej(r.error); };
    });
  }
  function tx(mode, fn) { return open().then(function (db) { return new Promise(function (res, rej) { var t = db.transaction(STORE, mode), os = t.objectStore(STORE); var out = fn(os); t.oncomplete = function () { res(out && out.value !== undefined ? out.value : out); }; t.onerror = function () { rej(t.error); }; }); }); }
  function all() { return tx('readonly', function (os) { var box = { value: [] }; os.getAll().onsuccess = function (e) { box.value = e.target.result || []; }; return box; }); }

  // add an item (dedupe by id). Prunes to CAP newest + drops items older than KEEP_MS.
  function add(item) {
    if (!item || !item.id) return Promise.resolve(false);
    var it = { id: String(item.id), ts: item.ts || Date.now(), category: item.category || 'אחר', title: String(item.title || ''), body: String(item.body || ''), read: !!item.read, deepLink: item.deepLink || null, expireAt: item.expireAt || null, eventId: item.eventId || null };   // G2: eventId links the item to its ledger row (status line)
    if (item.test || /^(test|wk_test)/.test(it.id)) return Promise.resolve(false);   // never record a test PUSH as a journey item (N5's own 'בדיקה' item uses expireAt, not test)
    return open().then(function (db) {
      return new Promise(function (res, rej) {
        var t = db.transaction(STORE, 'readwrite'), os = t.objectStore(STORE);
        var g = os.get(it.id);
        g.onsuccess = function () { if (g.result) { res(false); return; } os.put(it); };   // dedupe: keep the first
        t.oncomplete = function () { prune().then(function () { res(true); }); };
        t.onerror = function () { rej(t.error); };
      });
    });
  }
  function prune() {
    return all().then(function (list) {
      var now = Date.now();
      var expired = function (x) { return (x.expireAt && now > x.expireAt) || (now - x.ts > KEEP_MS); };   // N5 'בדיקה' item auto-removes at expireAt (24h)
      var dead = list.filter(expired);
      var live = list.filter(function (x) { return !expired(x); }).sort(function (a, b) { return b.ts - a.ts; });
      var over = live.slice(CAP);                                 // beyond the newest CAP
      var drop = dead.concat(over).map(function (x) { return x.id; });
      if (!drop.length) return;
      return tx('readwrite', function (os) { drop.forEach(function (id) { os.delete(id); }); });
    });
  }
  function list() { return all().then(function (l) { return l.sort(function (a, b) { return b.ts - a.ts; }); }); }
  function unreadCount() { return all().then(function (l) { return l.filter(function (x) { return !x.read; }).length; }); }
  function markRead(id) { return tx('readwrite', function (os) { var g = os.get(String(id)); g.onsuccess = function () { var v = g.result; if (v && !v.read) { v.read = true; os.put(v); } }; }); }
  function markReadMany(ids) { if (!ids || !ids.length) return Promise.resolve(); return tx('readwrite', function (os) { ids.forEach(function (id) { var g = os.get(String(id)); g.onsuccess = function () { var v = g.result; if (v && !v.read) { v.read = true; os.put(v); } }; }); }); }   // G1: bulk mark-read for the 2s-viewed sweep
  function markAll() { return tx('readwrite', function (os) { os.getAll().onsuccess = function (e) { (e.target.result || []).forEach(function (v) { if (!v.read) { v.read = true; os.put(v); } }); }; }); }

  function _clear() { return tx('readwrite', function (os) { os.clear(); }); }
  function del(id) { return tx('readwrite', function (os) { os.delete(String(id)); }); }   // S7 swipe/מחק: remove one item
  root.WkInbox = { add: add, list: list, unreadCount: unreadCount, markRead: markRead, markAll: markAll, del: del, prune: prune, _clear: _clear, _DB: DB, _STORE: STORE, _CAP: CAP };

  // ── UI (page only): the notification center per ref 12 + the bell dot ──
  if (typeof document !== 'undefined') {
    var ICO = {
      dumbbell: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9v6M4 10v4M18 9v6M20 10v4M6 12h12"/></svg>',
      check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
      bellOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="9" r="7"/></svg>'
    };
    var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
    var ymd = function (ts) { try { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date(ts)); } catch (e) { return '' + ts; } };
    var hhmm = function (ts) { try { return new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ts)); } catch (e) { return ''; } };
    var filter = 'all';

    function group(ts) { var t = ymd(ts), today = ymd(Date.now()), y = ymd(Date.now() - 86400000); return t === today ? 'היום' : t === y ? 'אתמול' : 'מוקדם יותר'; }
    function heCat(c) { return c === 'routine' ? 'שגרה' : c === 'task' ? 'משימה' : c === 'workout' ? 'אימון' : c === 'meeting' ? 'פגישה' : c; }   // V53 cleanup: raw English labels -> Hebrew; R32: meeting tag
    function itemDone(id) {   // S7 swipe "בוצע": complete the underlying entity per type (id = type_entity_stage)
      try { var p = String(id).split('_'), type = p[0];
        if (type === 'task') { var tid = +p[1], t = (root.tasks || []).find(function (x) { return x.id === tid; }); if (t && !t.completed && root.toggleDone) root.toggleDone(tid); }
        else if (type === 'routine') { var rest = id.slice(8), m = rest.match(/^(.+?)__(.+)_[^_]*$/); if (m && root.toggleRoutineComplete) root.toggleRoutineComplete(m[1], m[2]); }
      } catch (_) { }
    }
    function catLabel(c) { c = heCat(c); var workout = c === 'אימון'; return '<span class="wk-nc-cat ' + (workout ? 'wk-nc-cat-w' : 'wk-nc-cat-t') + '"><span class="wk-nc-cat-ic">' + (workout ? ICO.dumbbell : ICO.check) + '</span>' + esc(c) + '</span>'; }

    var STATUS = { scheduled: 'נקבע', sent: 'נשלח', shown: 'התקבל', opened: 'נפתח', missed: 'נפספס' };   // S7 delivery-ledger status line
    // Part2-1: delivery TAG derived from the ledger row — how the event reached (or did not reach) the user, outside the app
    function delivTag(r) {
      if (!r) return '';
      if (r.inApp && r.outside) return 'באנר + התראה';
      if (r.inApp) return 'באנר';
      if (r.outside || r.state === 'shown') return 'התראה';
      if (r.suppressReason === 'cap') return 'ללא התראה חיצונית (תקרה יומית)';
      if (r.suppressReason === 'quiet') return 'ללא התראה חיצונית (שעות שקט)';
      return '';
    }
    function card(it) {
      var missed = /פספסת|באיחור/.test(it.title || '') || /היה ב-/.test(it.body || '');   // S7: missed items get a 3px warn side marker
      return '<div class="wk-nc-card' + (it.read ? '' : ' unread') + (missed ? ' wk-nc-missed' : '') + '" data-id="' + esc(it.id) + '" data-link="' + esc(it.deepLink || '') + '">'
        + '<div class="wk-nc-head">' + catLabel(it.category) + (function(){ try{ var c=(self.nfCenterChip)?self.nfCenterChip(it):''; return c?'<span class="wk-nc-chip-outcome">'+esc(c)+'</span>':''; }catch(_){return '';} })() + '<span class="wk-nc-time">' + (it.read ? '' : '<span class="wk-nc-dot" aria-label="חדש"></span>') + '<bdi dir="ltr">' + esc(hhmm(it.ts)) + '</bdi></span></div>'   // R24: outcome chip from the journey record
        + '<div class="wk-nc-title">' + esc(it.title) + '</div>'
        + (it.body ? '<div class="wk-nc-body">' + esc(it.body) + '</div>' : '')
        + '<div class="wk-nc-status" data-sid="' + esc(it.eventId || it.id) + '"></div>'
        + '<div class="wk-nc-acts"><button class="wk-nc-act" data-act="open" data-id="' + esc(it.id) + '">פתח</button><button class="wk-nc-act" data-act="snooze" data-id="' + esc(it.id) + '">דחה</button></div>'   // expanded (tap): פתח / דחה
        + '<div class="wk-nc-swipe"><button class="wk-nc-act" data-act="done" data-id="' + esc(it.id) + '">בוצע</button><button class="wk-nc-act" data-act="snooze" data-id="' + esc(it.id) + '">דחה</button><button class="wk-nc-act del" data-act="del" data-id="' + esc(it.id) + '">מחק</button></div>'   // S7 swipe: בוצע / דחה / מחק
        + '</div>';
    }
    // R41: ONE card per OCCURRENCE — type tag, title, time range, a mini tracker, a status chip; tap reveals the stage timeline.
    //      g = { occKey, type, occId, meeting, items[], rep, ids[], unread, category }. DISPLAY ONLY.
    function occCard(g) {
      var it = g.rep, oc = null;
      try { if (self.nfCenterOcc) oc = self.nfCenterOcc(g.type, g.occId, g.meeting, Date.now()); } catch (_) { }
      // R53: the header carries ONLY the type tag + time (no status chip); the one "סטטוס:" line lives under the title.
      var status = oc && oc.status ? oc.status : '';
      var tracker = oc && oc.tracker ? oc.tracker : '';
      var range = oc && oc.range ? oc.range : '';
      var tl = (oc && oc.timeline) || [];
      var tlHtml = tl.length ? '<div class="wk-nc-timeline">' + tl.map(function (r) { return '<div class="wk-nc-tl-row"><bdi dir="ltr">' + esc(r.line) + '</bdi></div>'; }).join('') + '</div>' : '';
      var cat = g.meeting ? 'meeting' : g.category;
      return '<div class="wk-nc-card wk-nc-occ' + (g.unread ? ' unread' : '') + '" data-id="' + esc(it.id) + '" data-ids="' + esc(g.ids.join(',')) + '" data-link="' + esc(it.deepLink || '') + '">'
        + '<div class="wk-nc-head">' + catLabel(cat) + '<span class="wk-nc-time">' + (g.unread ? '<span class="wk-nc-dot" aria-label="חדש"></span>' : '') + '<bdi dir="ltr">' + esc(hhmm(it.ts)) + '</bdi></span></div>'
        + '<div class="wk-nc-title">' + esc(it.title) + (range ? ' <span class="wk-nc-range"><bdi dir="ltr">' + esc(range) + '</bdi></span>' : '') + '</div>'
        + (status ? '<div class="wk-nc-status-line">' + esc(status) + '</div>' : '')
        + tracker
        + tlHtml
        + '<div class="wk-nc-acts"><button class="wk-nc-act" data-act="open" data-id="' + esc(it.id) + '">פתח</button><button class="wk-nc-act" data-act="snooze" data-id="' + esc(it.id) + '">דחה</button></div>'
        + '<div class="wk-nc-swipe"><button class="wk-nc-act" data-act="done" data-id="' + esc(it.id) + '">בוצע</button><button class="wk-nc-act" data-act="snooze" data-id="' + esc(it.id) + '">דחה</button><button class="wk-nc-act del" data-act="del-occ" data-id="' + esc(it.id) + '">מחק</button></div>'
        + '</div>';
    }
    // R41: group filtered items by occurrence; items with no parseable occurrence stay standalone.
    function groupByOcc(items) {
      var out = [], byKey = {};
      items.forEach(function (it) {
        var occ = null; try { if (self.nfOccFromItemId) occ = self.nfOccFromItemId(it.id); } catch (_) { }
        if (!occ) { out.push({ standalone: true, rep: it, ts: it.ts }); return; }
        var key = occ.type + ':' + occ.occId;
        if (!byKey[key]) { var g = { occKey: key, type: occ.type, occId: occ.occId, meeting: occ.meeting, items: [], ids: [], unread: false, category: it.category, rep: it, ts: it.ts }; byKey[key] = g; out.push(g); }
        var gg = byKey[key]; gg.items.push(it); gg.ids.push(it.id);
        if (!it.read) gg.unread = true;
        if (it.ts > gg.ts) { gg.ts = it.ts; gg.rep = it; }   // representative = latest stage
        if (occ.meeting) gg.meeting = true;
      });
      return out;
    }
    function render(el, items, unread) {
      var f = items.filter(function (it) { var c = heCat(it.category); return filter === 'all' || (filter === 'workout' && c === 'אימון') || (filter === 'routine' && c === 'שגרה') || (filter === 'task' && (c === 'משימה' || c === 'פגישה')); });   // R41/R32: a meeting lives under משימות too
      var chip = function (k, label) { return '<button class="wk-nc-chip' + (filter === k ? ' on' : '') + '" data-f="' + k + '">' + label + '</button>'; };
      var html = '<div class="wk-nc-top"><button class="wk-nc-x" aria-label="סגור"></button><div class="wk-nc-h-wrap"><h2 class="wk-nc-h">התראות</h2></div>'
        + '<div class="wk-nc-sub-row"><span class="wk-nc-sub">' + (unread ? unread + ' חדשות' : 'אין חדשות') + '</span>'
        + '<button class="wk-nc-markall"' + (unread ? '' : ' disabled') + '>סמן הכל כנקרא</button></div>'
        + '<div class="wk-nc-chips">' + chip('all', 'הכל') + chip('workout', 'אימון') + chip('routine', 'שגרות') + chip('task', 'משימות') + '</div></div><div class="wk-nc-scroll">';   // S7: tabs הכל/אימון/שגרות/משימות
      if (!f.length) {
        html += '<div class="wk-nc-empty"><div class="wk-nc-empty-ic">' + ICO.bellOff + '</div><div class="wk-nc-empty-t">כאן יופיעו ההתראות שלך</div><div class="wk-nc-empty-s">כל תזכורת ועדכון נשמרים כאן, גם אם לא היית בסביבה.</div></div>';
      } else {
        var lastG = null;
        groupByOcc(f).forEach(function (g) { var gl = group(g.ts); if (gl !== lastG) { html += '<div class="wk-nc-group">' + gl + '</div>'; lastG = gl; } html += g.standalone ? card(g.rep) : occCard(g); });
      }
      html += '</div>';
      el.innerHTML = html;
      // S7: fill each item's delivery-ledger status line from Notify.ledger (async; absent = blank)
      try { if (root.Notify && Notify.ledger) el.querySelectorAll('.wk-nc-status').forEach(function (s) { Notify.ledger.get(s.getAttribute('data-sid')).then(function (r) { if (r && r.state && STATUS[r.state]) { var tg = delivTag(r); s.textContent = STATUS[r.state] + (tg ? ' · ' + tg : ''); } }).catch(function () { }); }); } catch (_) { }
    }
    function openCenter() {
      var el = document.getElementById('wkInbox'); if (!el) { el = document.createElement('div'); el.id = 'wkInbox'; el.className = 'wk-nc'; el.setAttribute('dir', 'rtl'); el.setAttribute('role', 'dialog'); document.body.appendChild(el); }
      Promise.all([list(), unreadCount()]).then(function (r) {
        render(el, r[0], r[1]); el.classList.add('on');
        try { if ('clearAppBadge' in navigator) navigator.clearAppBadge().catch(function () { }); } catch (_) { }   // #12: badge cleared when the center is read
        // G1: items viewed for 2 seconds become read (so the unread counter stops piling up); opening/acting marks read too
        if (el._readT) clearTimeout(el._readT);
        el._readT = setTimeout(function () { var cards = el.querySelectorAll('.wk-nc-card.unread'); if (!cards.length) return; var ids = []; cards.forEach(function (c) { ids.push(c.getAttribute('data-id')); c.classList.remove('unread'); var d = c.querySelector('.wk-nc-dot'); if (d) d.remove(); }); markReadMany(ids).then(refreshBell).catch(function () { }); }, 2000);
        el.onclick = function (ev) {
          var x = ev.target.closest('.wk-nc-x'); if (x) { closeCenter(); return; }
          var ch = ev.target.closest('.wk-nc-chip'); if (ch) { filter = ch.getAttribute('data-f'); openCenter(); return; }
          var ma = ev.target.closest('.wk-nc-markall'); if (ma) { markAll().then(function () { refreshBell(); openCenter(); }); return; }
          var act = ev.target.closest('.wk-nc-act');   // S7 expanded actions פתח / דחה / מחק
          if (act) { ev.stopPropagation(); var aid = act.getAttribute('data-id'), a = act.getAttribute('data-act'), ce = act.closest('.wk-nc-card');
            if (a === 'done') { itemDone(aid); markRead(aid).then(function () { del(aid).then(function () { refreshBell(); openCenter(); }); }); return; }
            if (a === 'del') { del(aid).then(function () { refreshBell(); openCenter(); }); return; }
            if (a === 'del-occ') { var idsAttr = ce ? (ce.getAttribute('data-ids') || aid) : aid; var ids = idsAttr.split(',').filter(Boolean); Promise.all(ids.map(function (x) { return del(x); })).then(function () { refreshBell(); openCenter(); }); return; }
            if (a === 'snooze') { markRead(aid).then(function () { refreshBell(); if (ce) { ce.classList.remove('unread'); ce.classList.remove('expanded'); } }); return; }
            var link2 = ce ? ce.getAttribute('data-link') : ''; markRead(aid).then(refreshBell); closeCenter(); if (link2 && window.WorkoutHome && link2.indexOf('workout') === 0) { try { WorkoutHome.openFromNotif({ id: aid, payload: { type: 'workout' } }); } catch (e) { } } return;
          }
          var c = ev.target.closest('.wk-nc-card'); if (c) { c.classList.toggle('expanded'); var id = c.getAttribute('data-id'); markRead(id).then(function () { refreshBell(); c.classList.remove('unread'); }); return; }
        };
        // S7 swipe: drag a card left to delete
        var sx = 0, sc = null; el.addEventListener('touchstart', function (e) { sc = e.target.closest('.wk-nc-card'); sx = e.touches[0].clientX; }, { passive: true });
        el.addEventListener('touchend', function (e) { if (sc && sx) { var dx = sx - e.changedTouches[0].clientX; if (dx > 55) sc.classList.add('swiped'); else if (dx < -40) sc.classList.remove('swiped'); } sc = null; sx = 0; }, { passive: true });   // swipe left reveals בוצע/דחה/מחק, swipe right hides
      });
    }
    function closeCenter() { var el = document.getElementById('wkInbox'); if (el) el.classList.remove('on'); }
    function refreshBell() { unreadCount().then(function (n) { document.querySelectorAll('.bnav-item').forEach(function (b) { if (/התראות/.test(b.textContent)) { b.classList.toggle('has-unread', n > 0); b.setAttribute('data-unread', n > 0 ? '•' : ''); } }); }); }

    root.WkInbox.open = openCenter; root.WkInbox.close = closeCenter; root.WkInbox.refreshBell = refreshBell;
    // keep the bell dot fresh on open + when returning to the app
    try { window.addEventListener('load', function () { setTimeout(refreshBell, 300); }); document.addEventListener('visibilitychange', function () { if (!document.hidden) refreshBell(); }); } catch (e) { }
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = root.WkInbox;
})(typeof self !== 'undefined' ? self : this);
