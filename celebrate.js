/* celebrate.js — Batch 6 (R55). ONE shared celebration module vtCelebrate(kind, opts).
   The visual engine (PAL, CFG, rnd/cl/eo/eb/rr/fire/star/loop) is ported VERBATIM from the Guy-approved
   celebrate-ref.js (2026-12-16): identical visuals, timings, particle counts and palette. Only the BINDING changed:
   - canvas: position fixed, inset 0, pointer-events none, z-index 9000, appended to document.body, removed at the end,
     DPR capped at 2, self-stopping requestAnimationFrame, nothing runs while the page is hidden.
   - origin = center of opts.originEl, else bottom-center of the viewport minus 120 px.
   - card = getBoundingClientRect of opts.cardEl (glow + sweeps); missing -> skip glow/sweeps, text falls to mid-screen.
   - text = opts.text {main, sub} from REAL values only (no hard-coded numbers).
   - reduced-motion: no particles, a 600 ms gold border glow on the card + the text. Light haptic if available.
   - Guards: once per occurrence (opts.occId), global throttle 4 s, skip while one is playing.
   - Everything is wrapped in try/catch: a celebration failure never blocks or delays logging a set / completing a task.
*/
(function (root) {
  'use strict';
  var PAL = [['#e9c46a', '#a8842f'], ['#f4ecd8', '#b9ae92'], ['#ffffff', '#bfc3c9'], ['#7fd39a', '#3f8f5b'], ['#f08a6b', '#b0553a'], ['#b9a2ff', '#6f58c9']];
  var CFG = {
    small: { dur: 1500, seal: 'small', pops: [{ at: 140, sp: 50, pa: 14, tw: 6, pow: .85, o: 'c' }], rings: [], sweeps: [], glow: null, text: { at: 260, len: 1100, big: false } },
    good: { dur: 2600, seal: 'full', pops: [{ at: 420, sp: 90, pa: 60, tw: 10, pow: 1, o: 'c' }, { at: 800, sp: 45, pa: 24, tw: 8, pow: .8, o: [.28, -70] }, { at: 980, sp: 45, pa: 24, tw: 8, pow: .8, o: [.72, -90] }], rings: [{ at: 420, max: 130, lw: 3.5 }], sweeps: [420], glow: { from: 420, to: 1700, amp: .8 }, text: { at: 560, len: 1700, big: false } },
    pr: { dur: 3700, seal: 'full', pops: [{ at: 420, sp: 130, pa: 80, tw: 20, pow: 1.2, o: 's' }, { at: 840, sp: 75, pa: 44, tw: 12, pow: .95, o: [.25, -110] }, { at: 1080, sp: 75, pa: 44, tw: 12, pow: .95, o: [.75, -140] }, { at: 1360, sp: 60, pa: 30, tw: 14, pow: .9, o: [.5, -170] }], rings: [{ at: 420, max: 210, lw: 4 }, { at: 600, max: 320, lw: 3 }, { at: 1360, max: 200, lw: 2.5 }], sweeps: [420, 1250], glow: { from: 420, to: 2800, amp: 1 }, text: { at: 600, len: 2600, big: true } }
  };
  // module-scope engine state (one celebration at a time; new ones are skipped while playing)
  var ctx, D, W, H, raf = 0, S = null, canvas = null, playing = false, lastAt = 0;
  var celebrated = {};
  try { celebrated = JSON.parse(root.localStorage.getItem('vt_celebrated') || '{}') || {}; } catch (_) { celebrated = {}; }

  function rnd(a, b) { return a + Math.random() * (b - a); }
  function cl(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }
  function eo(t) { return 1 - Math.pow(1 - t, 3); }
  function eb(t) { var c = 1.70158; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); }
  function rr(x, y, w, h, r) { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }
  function fire(p) {
    var k = S.kind, orgs = [], i;
    if (p.o === 'c') orgs = [[S.ox, S.oy, 0]];
    else if (p.o === 's') orgs = [[S.ox, S.oy, 0], [16, H - 24, 1], [W - 16, H - 24, 2]];
    else orgs = [[W * p.o[0], S.oy + p.o[1], 0]];
    var per = function (n) { return Math.round(n / orgs.length); };
    orgs.forEach(function (o) {
      for (i = 0; i < per(p.sp); i++) { var a = rnd(0, 6.283), v = rnd(3.5, 12) * p.pow; S.sp.push({ x: o[0], y: o[1], vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: rnd(520, 1050), age: 0, c: Math.random() < .5 ? '#f0c777' : Math.random() < .5 ? '#ffffff' : '#d9b45a' }); }
      for (i = 0; i < per(p.pa); i++) {
        var b, w = rnd(7, 13) * p.pow; if (o[2] === 0) b = (-90 + rnd(-55, 55)) * Math.PI / 180; else if (o[2] === 1) b = (-62 + rnd(-20, 20)) * Math.PI / 180; else b = (-118 + rnd(-20, 20)) * Math.PI / 180;
        var pl = PAL[(Math.random() * PAL.length) | 0], rib = Math.random() < .22; S.pa.push({ x: o[0], y: o[1], vx: Math.cos(b) * w, vy: Math.sin(b) * w, rot: rnd(0, 6.28), vr: rnd(-.2, .2), w: rib ? rnd(16, 26) : rnd(6, 10), h: rib ? rnd(1.8, 2.6) : rnd(3, 5.5), ph: rnd(0, 6.28), pf: rnd(.008, .016), c: pl, life: rnd(1100, 1900), age: 0, sw: rnd(.3, .9) });
      }
      for (i = 0; i < per(p.tw); i++) { S.tw.push({ x: o[0] + rnd(-90, 90), y: o[1] + rnd(-120, -10), vy: -rnd(.3, 1.1), sz: rnd(3, 6.5), life: rnd(900, 1600), age: 0, d: rnd(0, 300) }); }
    });
    S.flash = Math.max(S.flash, k === 'small' ? .1 : k === 'good' ? .22 : .34); S.fx = orgs[0][0]; S.fy = orgs[0][1];
  }
  function star(s) { ctx.beginPath(); ctx.moveTo(0, -s); ctx.lineTo(s * .3, -s * .3); ctx.lineTo(s, 0); ctx.lineTo(s * .3, s * .3); ctx.lineTo(0, s); ctx.lineTo(-s * .3, s * .3); ctx.lineTo(-s, 0); ctx.lineTo(-s * .3, -s * .3); ctx.closePath(); ctx.fill(); }
  function cleanup() { try { if (canvas && canvas.parentNode) canvas.parentNode.removeChild(canvas); } catch (_) { } canvas = null; ctx = null; S = null; raf = 0; playing = false; }
  function loop(now) {
    try {
      if (!S) { return; }
      if (root.document.visibilityState === 'hidden') { cleanup(); return; }   // nothing runs while hidden
      if (!S.t0) { S.t0 = now; S.last = now; }
      var t = now - S.t0, dt = Math.min(32, now - S.last), f = dt / 16.7, c = S.cfg, i; S.last = now;
      ctx.setTransform(D, 0, 0, D, 0, 0); ctx.clearRect(0, 0, W, H); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
      c.pops.forEach(function (p, ix) { if (!S.fired[ix] && t >= p.at) { S.fired[ix] = 1; fire(p); } });
      if (S.flash > .01) { var g = ctx.createRadialGradient(S.fx, S.fy, 0, S.fx, S.fy, W * .7); g.addColorStop(0, 'rgba(233,196,106,' + S.flash + ')'); g.addColorStop(1, 'rgba(233,196,106,0)'); ctx.fillStyle = g; ctx.fillRect(0, 0, W, H); S.flash *= Math.pow(.92, f); }
      if (c.glow && S.hasCard) { var gg = cl((t - c.glow.from) / (c.glow.to - c.glow.from)); if (gg > 0 && gg < 1) { ctx.save(); ctx.globalAlpha = c.glow.amp * Math.sin(gg * 3.14159) * (.7 + .3 * Math.sin(t * .012)); ctx.strokeStyle = '#e9c46a'; ctx.lineWidth = 2; ctx.shadowColor = '#e9c46a'; ctx.shadowBlur = 18; rr(S.card.x, S.card.y, S.card.w, S.card.h, 16); ctx.stroke(); ctx.restore(); } }
      if (S.hasCard) c.sweeps.forEach(function (s0) { var gt = (t - s0) / 700; if (gt > 0 && gt < 1) { ctx.save(); ctx.beginPath(); ctx.rect(S.card.x, S.card.y, S.card.w, S.card.h); ctx.clip(); ctx.translate(S.card.x - 80 + eo(gt) * (S.card.w + 160), S.card.y); ctx.rotate(.35); ctx.globalAlpha = .17 * Math.sin(gt * 3.14159); ctx.fillStyle = '#fff'; ctx.fillRect(-18, -40, 36, S.card.h + 80); ctx.restore(); } });
      var full = c.seal === 'full', fade = full ? cl(1 - (t - 1150) / 450) : cl(1 - (t - 700) / 300);
      if (fade > 0) {
        ctx.save(); ctx.globalAlpha = fade; ctx.translate(S.ox, S.oy); var R = full ? 32 : 20; ctx.shadowColor = '#e9c46a'; ctx.shadowBlur = 14; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        if (full) { ctx.strokeStyle = 'rgba(233,196,106,.2)'; ctx.lineWidth = 3.5; ctx.beginPath(); ctx.arc(0, 0, R, 0, 6.283); ctx.stroke(); ctx.strokeStyle = '#e9c46a'; ctx.beginPath(); ctx.arc(0, 0, R, -1.5708, -1.5708 + 6.283 * eo(cl(t / 430))); ctx.stroke(); }
        var q = eo(cl((t - (full ? 150 : 0)) / (full ? 320 : 260))), sc = R / 32, pts = [[-11, 1], [-3, 9], [12, -8]], L1 = 11.3, L2 = 21.2, cur = q * (L1 + L2);
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 3.2 * sc + .6; ctx.beginPath(); ctx.moveTo(pts[0][0] * sc, pts[0][1] * sc);
        if (cur <= L1) { var u = cur / L1; ctx.lineTo((pts[0][0] + (pts[1][0] - pts[0][0]) * u) * sc, (pts[0][1] + (pts[1][1] - pts[0][1]) * u) * sc); } else { ctx.lineTo(pts[1][0] * sc, pts[1][1] * sc); var v = (cur - L1) / L2; ctx.lineTo((pts[1][0] + (pts[2][0] - pts[1][0]) * v) * sc, (pts[1][1] + (pts[2][1] - pts[1][1]) * v) * sc); }
        ctx.stroke(); ctx.restore();
      }
      c.rings.forEach(function (r) { var rt = (t - r.at) / 750; if (rt > 0 && rt < 1) { ctx.save(); ctx.globalAlpha = (1 - rt) * .85; ctx.strokeStyle = '#f0c777'; ctx.lineWidth = r.lw * (1 - rt) + .6; ctx.shadowColor = '#e9c46a'; ctx.shadowBlur = 10; ctx.beginPath(); ctx.arc(S.ox, S.oy, 30 + eo(rt) * r.max, 0, 6.283); ctx.stroke(); ctx.restore(); } });
      ctx.globalCompositeOperation = 'lighter'; ctx.lineCap = 'round';
      for (i = S.sp.length - 1; i >= 0; i--) {
        var s = S.sp[i]; s.age += dt; if (s.age >= s.life) { S.sp.splice(i, 1); continue; }
        s.vx *= Math.pow(.955, f); s.vy = s.vy * Math.pow(.955, f) + .05 * f; var px = s.x, py = s.y; s.x += s.vx * f; s.y += s.vy * f;
        ctx.globalAlpha = 1 - s.age / s.life; ctx.strokeStyle = s.c; ctx.lineWidth = 1.7; ctx.beginPath(); ctx.moveTo(px - s.vx * 1.8, py - s.vy * 1.8); ctx.lineTo(s.x, s.y); ctx.stroke();
      }
      ctx.fillStyle = '#fff3c8';
      for (i = S.tw.length - 1; i >= 0; i--) { var w = S.tw[i]; w.age += dt; if (w.age >= w.life + w.d) { S.tw.splice(i, 1); continue; } if (w.age < w.d) continue; w.y += w.vy * f; var kk = (w.age - w.d) / w.life; ctx.save(); ctx.translate(w.x, w.y); ctx.globalAlpha = Math.sin(kk * 3.14159); ctx.rotate(kk * 1.2); star(w.sz * (.6 + .6 * Math.sin(kk * 3.14159))); ctx.restore(); }
      ctx.globalCompositeOperation = 'source-over';
      for (i = S.pa.length - 1; i >= 0; i--) {
        var a = S.pa[i]; a.age += dt; if (a.age >= a.life) { S.pa.splice(i, 1); continue; }
        a.vx *= Math.pow(.985, f); a.vy = Math.min(a.vy * Math.pow(.985, f) + .17 * f, 2.8); a.x += a.vx * f + Math.sin(a.age * .005 + a.ph) * a.sw; a.y += a.vy * f; a.rot += a.vr * f;
        var k2 = a.age / a.life, al = k2 < .7 ? 1 : 1 - (k2 - .7) / .3, flp = Math.cos(a.ph + a.age * a.pf * 6);
        ctx.save(); ctx.translate(a.x, a.y); ctx.rotate(a.rot); ctx.globalAlpha = al; ctx.fillStyle = flp >= 0 ? a.c[0] : a.c[1]; ctx.scale(1, Math.max(.12, Math.abs(flp))); ctx.fillRect(-a.w / 2, -a.h / 2, a.w, a.h); ctx.restore();
      }
      var tx = c.text, bg = (t - tx.at) / tx.len;
      if (S.txt && S.txt.main && bg > 0 && bg < 1) {
        var sc2 = bg < .16 ? eb(bg / .16) : 1, al3 = bg > .8 ? 1 - (bg - .8) / .2 : 1, ty = S.card.y + S.card.h + (tx.big ? 56 : 44);
        ctx.save(); ctx.translate(W / 2, ty); ctx.scale(.6 + .4 * sc2, .6 + .4 * sc2); ctx.globalAlpha = al3; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillStyle = '#e9c46a'; ctx.shadowColor = '#e9c46a'; ctx.shadowBlur = tx.big ? 18 : 8; ctx.font = (tx.big ? '500 24px' : '500 17px') + ' system-ui, sans-serif'; ctx.fillText(S.txt.main, 0, 0);
        if (S.txt.sub) { ctx.shadowBlur = 0; ctx.fillStyle = '#cdbf9c'; ctx.font = '400 13px system-ui, sans-serif'; ctx.fillText(S.txt.sub, 0, tx.big ? 30 : 24); }
        ctx.restore();
      }
      ctx.globalAlpha = 1;
      if (t < c.dur || S.sp.length || S.pa.length || S.tw.length) { raf = root.requestAnimationFrame(loop); }
      else { cleanup(); }
    } catch (e) { try { console.warn('[vtCelebrate:loop]', e); } catch (_) { } cleanup(); }
  }
  function reducedGlow(opts) {
    try {
      var cardEl = opts && opts.cardEl, txt = opts && opts.text;
      var g = root.document.createElement('div'); g.className = 'vt-celebrate-glow'; g.setAttribute('aria-hidden', 'true');
      if (cardEl && cardEl.getBoundingClientRect) { var r = cardEl.getBoundingClientRect(); g.style.cssText = 'position:fixed;left:' + r.left + 'px;top:' + r.top + 'px;width:' + r.width + 'px;height:' + r.height + 'px;border-radius:16px;pointer-events:none;z-index:9000;box-shadow:0 0 0 2px #e9c46a,0 0 18px 2px rgba(233,196,106,.6);animation:vt-celebrate-glow .6s ease-out forwards'; }
      else { g.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:9000;background:radial-gradient(circle at 50% 50%,rgba(233,196,106,.28),transparent 60%);animation:vt-celebrate-glow .6s ease-out forwards'; }
      if (txt && txt.main) { var tEl = root.document.createElement('div'); tEl.textContent = txt.sub ? (txt.main + ' · ' + txt.sub) : txt.main; tEl.style.cssText = 'position:fixed;left:0;right:0;top:' + (cardEl && cardEl.getBoundingClientRect ? (cardEl.getBoundingClientRect().bottom + 8) : (root.innerHeight / 2)) + 'px;text-align:center;color:#e9c46a;font:500 17px system-ui,sans-serif;pointer-events:none;z-index:9000;animation:vt-celebrate-glow .6s ease-out forwards'; g.appendChild(tEl); }
      root.document.body.appendChild(g);
      root.setTimeout(function () { try { g.remove(); } catch (_) { } }, 600);
    } catch (_) { }
  }
  function markCelebrated(occId) {
    if (occId == null) return; celebrated[String(occId)] = 1;
    try { var keys = Object.keys(celebrated); if (keys.length > 300) { for (var i = 0; i < keys.length - 300; i++) delete celebrated[keys[i]]; } root.localStorage.setItem('vt_celebrated', JSON.stringify(celebrated)); } catch (_) { }
  }
  // the ONE entry point. kind ∈ {small, good, pr}. opts = {occId, originEl, cardEl, text:{main,sub}}.
  function vtCelebrate(kind, opts) {
    try {
      opts = opts || {}; if (!CFG[kind]) kind = 'small';
      if (opts.occId != null && celebrated[String(opts.occId)]) return false;   // once per occurrence
      if (playing) return false;                                                 // skip while one is playing
      var now = Date.now(); if (now - lastAt < 4000) return false;               // global throttle 4 s
      if (!root.document || root.document.visibilityState === 'hidden') return false;
      lastAt = now; markCelebrated(opts.occId);
      try { if (root.navigator && root.navigator.vibrate) root.navigator.vibrate(kind === 'pr' ? 18 : kind === 'good' ? 12 : 8); } catch (_) { }
      var reduce = false; try { reduce = root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (_) { }
      if (reduce) { reducedGlow(opts); return true; }
      W = root.innerWidth || 390; H = root.innerHeight || 700; D = Math.min(2, root.devicePixelRatio || 1);
      canvas = root.document.createElement('canvas'); canvas.className = 'vt-celebrate'; canvas.setAttribute('aria-hidden', 'true');
      canvas.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:9000'; canvas.width = Math.round(W * D); canvas.height = Math.round(H * D); canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
      root.document.body.appendChild(canvas); ctx = canvas.getContext('2d');
      var ox, oy; if (opts.originEl && opts.originEl.getBoundingClientRect) { var rc = opts.originEl.getBoundingClientRect(); ox = rc.left + rc.width / 2; oy = rc.top + rc.height / 2; } else { ox = W / 2; oy = H - 120; }
      var card, hasCard = false; if (opts.cardEl && opts.cardEl.getBoundingClientRect) { var cr = opts.cardEl.getBoundingClientRect(); card = { x: cr.left, y: cr.top, w: cr.width, h: cr.height }; hasCard = true; } else { card = { x: W / 2 - 110, y: H * 0.5 - 24, w: 220, h: 48 }; }   // no card -> text falls to mid-screen; glow/sweeps skipped
      S = { kind: kind, cfg: CFG[kind], t0: 0, last: 0, ox: ox, oy: oy, card: card, hasCard: hasCard, sp: [], pa: [], tw: [], fired: [], flash: 0, fx: ox, fy: oy, txt: (opts.text && opts.text.main) ? opts.text : null };
      playing = true; raf = root.requestAnimationFrame(loop);
      return true;
    } catch (e) { try { console.warn('[vtCelebrate]', e); } catch (_) { } try { cleanup(); } catch (_) { } return false; }
  }
  try { root.vtCelebrate = vtCelebrate; } catch (_) { }
})(typeof window !== 'undefined' ? window : this);
