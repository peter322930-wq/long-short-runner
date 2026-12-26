/* 多空跑酷：畫面、輸入、流程。物理和關卡全部在 core.js（LSCore），這裡只呼叫。 */
(() => {
  'use strict';
  const C = window.LSCore;
  const T = (k, ...a) => (window.wjT ? window.wjT(k, ...a) : k.replace(/\{(\d+)\}/g, (_, i) => (a[i] === undefined ? '' : String(a[i]))));
  const $ = s => document.querySelector(s);
  const cv = $('#game'), ctx = cv.getContext('2d');
  const VW = 800, VH = 480, CY = 240, PX = 170;   // 畫面＝800×480 世界單位（不隨螢幕改變難度）；角色固定在左邊 170
  const view = WJ.canvas.fit(cv, { box: $('#play'), w: VW, h: VH, maxW: 960, maxH: () => Math.max(220, innerHeight - 190) });
  const store = WJ.store('longshort');
  const sfx = (n) => { try { WJ.sfx.play(n); } catch (e) {} };
  const beep = (...a) => { try { WJ.sfx.beep(...a); } catch (e) {} };
  const DEV_WITNESS = /witness/.test(location.hash);   // 開發用：照驗證路線自動跑（正常挑戰不會有）

  // ── 狀態 ──
  let level = null, side = 'long', S = null, need = null;
  let phase = 'loading';     // loading / select / ready / play / paused / over
  let readyT = 0, acc = 0, playTicks = 0, shake = 0, flash = 0, deathFx = null;
  const queue = [];          // 等著在下一個物理步處理的輸入
  let witnessEv = null;

  // ── 本機紀錄（版本化）──
  const REC_V = 1;
  function recAll() {
    const r = store.get('rec', null);
    return r && r.v === REC_V && r.d ? r : { v: REC_V, d: {} };
  }
  function recKey() { return level.practice ? 'practice' : level.date + '|' + level.hash; }
  function rec(sd) {
    const r = recAll(), k = recKey();
    const d = r.d[k] || {};
    return d[sd] || { best: 0, tries: 0, wins: 0 };
  }
  function saveRec(sd, pct, win) {
    if (DEV_WITNESS) return;
    const r = recAll(), k = recKey();
    const d = r.d[k] || (r.d[k] = {});
    const x = d[sd] || (d[sd] = { best: 0, tries: 0, wins: 0 });
    x.tries++; if (win) x.wins++;
    if (pct > x.best) x.best = pct;
    const keys = Object.keys(r.d).sort();
    while (keys.length > 40) delete r.d[keys.shift()];   // 只留最近 40 天
    store.set('rec', r);
  }

  // ── 行情載入 ──
  const twDate = (ms) => new Date(ms + 8 * 3600000).toISOString().slice(0, 10);
  const yesterday = () => twDate(Date.now() - 86400000);
  async function getJSON(url) {
    const r = await fetch(url, { cache: 'no-cache' });
    if (!r.ok) throw new Error(r.status === 404 ? T('還沒有資料') : 'HTTP ' + r.status);
    return r.json();
  }
  function showStart(state, msg) {
    $('#start').hidden = false; $('#jump').hidden = true;
    $('#s-ready').hidden = state !== 'ready';
    $('#s-err').hidden = state !== 'err';
    if (state === 'err') $('#s-errmsg').textContent = msg;
    if (state === 'loading') $('#s-meta').textContent = msg || T('行情載入中…');
  }
  async function load() {
    phase = 'loading';
    showStart('loading');
    $('#s-note').hidden = true;
    const want = (location.search.match(/[?&]d=(\d{4}-\d\d-\d\d)/) || [])[1];
    const tried = [];
    try {
      let cands;
      if (want) cands = [want];
      else {
        cands = ['latest'];
        try { const ix = await getJSON('_data/index.json'); cands = cands.concat((ix.dates || []).slice().reverse().slice(0, 4)); } catch (e) {}
      }
      for (const c of cands) {
        let data;
        try { data = await getJSON('_data/' + c + '.json'); } catch (e) { tried.push(c + '：' + e.message); continue; }
        if (tried.indexOf(data.date) >= 0) continue;
        showStart('loading', T('生成 {0} 的關卡、驗證兩面都跳得過…', data.date));
        await new Promise(r => setTimeout(r, 30));
        const L = C.buildLevel(data);
        if (L.ok) { setLevel(L); return; }
        tried.push(data.date + '：' + L.error);
      }
      throw new Error(tried.join('；') || T('沒有可用的行情'));
    } catch (e) {
      showStart('err', T('行情或關卡暫時不能用（{0}）。可以重試，或先玩練習模式（假資料，不是真實行情）。', e.message));
    }
  }
  function setLevel(L) {
    level = L;
    const st = L.stats;
    const up = st.filter(s => s.side === 'short').length, dn = st.filter(s => s.side === 'long').length;
    level.up = up; level.down = dn;
    $('#s-meta').textContent = L.practice ? T('練習模式・假資料，不是真實行情') : T('{0}（台灣時間）・BTC/USDT 5 分鐘 K 線・{1}', L.date, L.source);
    const note = $('#s-note');
    if (!L.practice && L.date !== yesterday()) { note.hidden = false; note.textContent = T('昨天的行情還沒準備好，先玩最近一個驗證過的日期。'); }
    else if (L.practice) { note.hidden = false; note.textContent = T('練習模式的障礙是亂數做的，跟真實行情無關。'); }
    $('#meta').textContent = (L.practice ? T('練習模式') : T('行情 {0}・{1}・資料來源 {2}', L.date, L.symbol, L.source)) + T('・地圖 {0}', L.hash);
    refreshBest();
    phase = 'select';
    showStart('ready');
  }
  function refreshBest() {
    const a = rec('long'), b = rec('short');
    $('#s-best').textContent = (a.tries || b.tries) ? T('今天最佳：做多 {0}%・做空 {1}%（挑戰 {2} 次、過關 {3} 次）', fmtPct(a.best), fmtPct(b.best), a.tries + b.tries, a.wins + b.wins) : '';
  }
  const fmtPct = (p) => (p >= 100 ? '100' : p.toFixed(1));

  // ── 開局 ──
  function begin(sd) {
    side = sd;
    need = level.sides[sd].need;
    S = C.newState();
    queue.length = 0; acc = 0; playTicks = 0; shake = 0; flash = 0; deathFx = null;
    witnessEv = null;
    if (DEV_WITNESS) {
      witnessEv = new Map();
      for (const [p, r] of level.sides[sd].witness) {
        if (p === r) witnessEv.set(p, { press: true, release: true });
        else { witnessEv.set(p, { press: true }); witnessEv.set(r, { release: true }); }
      }
    }
    for (const id of ['#start', '#over', '#paused']) $(id).hidden = true;
    $('#pause').hidden = false; $('#jump').hidden = false;
    const r = cv.getBoundingClientRect();
    if (r.top < 0 || r.bottom > innerHeight) cv.scrollIntoView({ block: 'start', behavior: 'smooth' });
    phase = 'ready'; readyT = 1.2;
    sfx('click');
  }
  $('#go-long').onclick = () => begin('long');
  $('#go-short').onclick = () => begin('short');
  $('#again').onclick = () => begin(side);
  $('#switch').onclick = () => { $('#over').hidden = true; refreshBest(); phase = 'select'; showStart('ready'); };
  $('#retry-load').onclick = () => load();
  $('#practice').onclick = () => { const L = C.buildLevel(C.practiceData(20261227)); if (L.ok) setLevel(L); };

  // ── 暫停 ──
  function pause() {
    if (phase !== 'play' && phase !== 'ready') return;
    cancelInput();
    phase = 'paused'; $('#paused').hidden = false;
  }
  $('#pause').onclick = pause;
  $('#resume').onclick = () => { $('#paused').hidden = true; phase = 'ready'; readyT = 1.0; cancelInput(); };
  $('#quit').onclick = () => { $('#paused').hidden = true; finish(false); };
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
  addEventListener('blur', () => { if (phase === 'play') pause(); else cancelInput(); });

  // ── 輸入：鍵盤、滑鼠、觸控都走同一個佇列 ──
  let downCount = 0;
  const holdSet = new Set();
  function press(src) {
    if (holdSet.has(src)) return;
    holdSet.add(src);
    if (holdSet.size === 1 && phase === 'play' && !DEV_WITNESS) queue.push('press');
    $('#jump').classList.add('on');
  }
  function release(src) {
    if (!holdSet.has(src)) return;
    holdSet.delete(src);
    if (holdSet.size === 0) { if (phase === 'play' && !DEV_WITNESS) queue.push('release'); $('#jump').classList.remove('on'); }
  }
  function cancelInput() {
    holdSet.clear(); queue.length = 0; $('#jump').classList.remove('on');
    if (S) C.cancel(S);   // 暫停、失去焦點：清掉沒完成的蓄力，回來不會誤跳
  }
  addEventListener('keydown', (e) => {
    if (e.code === 'Space' || e.code === 'ArrowUp' || e.code === 'KeyW') {
      if (phase === 'play' || phase === 'ready') e.preventDefault();
      if (!e.repeat) press('k:' + e.code);
    } else if ((e.code === 'KeyP' || e.code === 'Escape') && !e.repeat) {
      if (phase === 'play' || phase === 'ready') pause();
      else if (phase === 'paused') $('#resume').click();
    } else if (e.code === 'Enter' && phase === 'over') begin(side);
  });
  addEventListener('keyup', (e) => { release('k:' + e.code); });
  for (const el of [cv, $('#jump')]) {
    el.addEventListener('pointerdown', (e) => {
      if (e.button > 0) return;
      e.preventDefault();
      try { el.setPointerCapture(e.pointerId); } catch (x) {}
      press('p:' + e.pointerId);
    });
    el.addEventListener('pointerup', (e) => release('p:' + e.pointerId));
    el.addEventListener('pointercancel', (e) => { holdSet.delete('p:' + e.pointerId); if (holdSet.size === 0) { cancelInput(); if (S && phase === 'play') queue.push('cancel'); } });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }
  $('#mute').onclick = () => { WJ.sfx.setMuted(!WJ.sfx.muted); $('#mute').textContent = WJ.sfx.muted ? '🔇' : '🔊'; };
  $('#mute').textContent = WJ.sfx.muted ? '🔇' : '🔊';

  // ── 物理一步（120 次／秒）──
  function tick() {
    let ev = null;
    if (witnessEv) ev = witnessEv.get(S.i) || null;
    else if (queue.length) {
      ev = {};
      const a = queue.shift();
      ev[a] = true;
      if (a === 'press' && queue[0] === 'release') { queue.shift(); ev.release = true; }
    }
    const wasGround = S.ground, j0 = S.jumps;
    C.step(S, ev, need);
    playTicks++;
    if (S.jumps > j0) beep(260 + S.vh * 0.6, 520 + S.vh * 0.8, 0.09, 0.06, 'triangle');
    if (!wasGround && S.ground) beep(140, 90, 0.04, 0.04, 'sine');
    if (S.dead) die();
    else if (S.done) win();
  }
  function die() {
    phase = 'dying'; shake = 0.35; flash = 1;
    deathFx = { t: 0, x: S.i * C.STEP + 11, h: S.h + 16 };
    try { WJ.sfx.noise(0.35, 0.25); } catch (e) {}
    beep(220, 60, 0.4, 0.18, 'sawtooth');
    setTimeout(() => finish(false), 750);
  }
  function win() { phase = 'dying'; sfx('win'); setTimeout(() => finish(true), 500); }

  // ── 結算 ──
  function finish(won) {
    phase = 'over';
    $('#pause').hidden = true;
    const x = S.i * C.STEP;
    const span = C.END_X - C.PHYS.startX;
    const pct = won ? 100 : Math.max(0, Math.min(99.9, Math.floor((x - C.PHYS.startX) / span * 1000) / 10));
    const passed = won ? 288 : Math.max(0, Math.min(287, Math.floor((x - C.PHYS.startX) / C.PHYS.slot)));
    saveRec(side, pct, won);
    const t = $('#r-title');
    t.textContent = won ? (side === 'long' ? T('做多成功！') : T('做空成功！')) : T('爆倉！');
    const en = won ? (side === 'long' ? 'LONG SUCCESS' : 'SHORT SUCCESS') : 'LIQUIDATED';
    if (!/^[A-Za-z]/.test(t.textContent)) { const sm = document.createElement('small'); sm.className = 'en'; sm.style.cssText = 'display:block;font-size:12px;letter-spacing:.1em;opacity:.7'; sm.textContent = en; t.appendChild(sm); }
    t.className = won ? 'win' : 'lose';
    $('#r-meta').textContent = (level.practice ? T('練習模式・假資料') : T('{0}・BTC/USDT 5 分鐘', level.date)) + '・' + (side === 'long' ? T('做多') : T('做空'));
    const cs = level.candles, o0 = cs[0][1], c1 = cs[cs.length - 1][4];
    const day = (c1 - o0) / o0 * 100;
    const dEl = $('#r-day');
    dEl.textContent = (day >= 0 ? '+' : '') + day.toFixed(2) + '%'; dEl.className = day >= 0 ? 'up' : 'down';
    $('#r-pct').textContent = fmtPct(pct) + '%';
    $('#r-up').textContent = T('{0} 根', level.up);
    $('#r-down').textContent = T('{0} 根', level.down);
    $('#r-passed').textContent = T('{0} / 288 根', passed);
    $('#r-dist').textContent = T('{0} 公尺', Math.max(0, Math.round((x - C.PHYS.startX) / 24)));
    const f = $('#r-fail');
    if (!won && x >= C.PHYS.startX) {
      const k = Math.min(287, Math.max(0, Math.floor((x + 21 - C.PHYS.startX) / C.PHYS.slot)));
      const s = level.stats[k];
      f.textContent = T('倒在 {0} 那根 K 線（漲跌 {1}%）', hhmm(s.t), (s.r >= 0 ? '+' : '') + s.r.toFixed(3));
    } else if (!won) f.textContent = T('還沒跑到開盤就放棄了');
    else f.textContent = T('跑完一整天，用時 {0}', mmss(playTicks / C.PHYS.hz));
    const b = rec(side);
    $('#r-best').textContent = DEV_WITNESS ? T('驗證回放（開發用），不記成績') : T('這張地圖最佳 {0}%・挑戰 {1} 次・過關 {2} 次', fmtPct(b.best), b.tries, b.wins);
    $('#jump').hidden = true;
    $('#over').hidden = false;
    drawSpark(won ? -1 : passed);
    $('#over').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  const hhmm = (ms) => new Date(ms + 8 * 3600000).toISOString().slice(11, 16);
  const mmss = (s) => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
  function drawSpark(at) {
    const c = $('#spark'), g = c.getContext('2d');
    const dpr = Math.min(2, devicePixelRatio || 1), W = c.clientWidth || 380, H = c.clientHeight || 70;
    c.width = W * dpr; c.height = H * dpr; g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const cl = level.candles.map(k => k[4]);
    let lo = Math.min(...level.candles.map(k => k[3])), hi = Math.max(...level.candles.map(k => k[2]));
    if (hi - lo < 1e-9) { hi += 1; lo -= 1; }
    const X = i => 2 + i / (cl.length - 1) * (W - 4), Y = v => H - 4 - (v - lo) / (hi - lo) * (H - 8);
    const up = cl[cl.length - 1] >= level.candles[0][1];
    const col = up ? '#3fb950' : '#f85149';
    g.clearRect(0, 0, W, H);
    g.strokeStyle = 'rgba(255,255,255,.08)'; g.lineWidth = 1;
    for (let k = 1; k < 4; k++) { g.beginPath(); g.moveTo(0, H * k / 4); g.lineTo(W, H * k / 4); g.stroke(); }
    g.beginPath(); cl.forEach((v, i) => (i ? g.lineTo(X(i), Y(v)) : g.moveTo(X(i), Y(v))));
    g.strokeStyle = col; g.lineWidth = 2; g.stroke();
    g.lineTo(X(cl.length - 1), H); g.lineTo(X(0), H); g.closePath();
    g.fillStyle = up ? 'rgba(63,185,80,.14)' : 'rgba(248,81,73,.14)'; g.fill();
    if (at >= 0) {
      g.strokeStyle = 'rgba(255,255,255,.6)'; g.setLineDash([3, 3]);
      g.beginPath(); g.moveTo(X(at), 0); g.lineTo(X(at), H); g.stroke(); g.setLineDash([]);
      g.fillStyle = '#fff'; g.beginPath(); g.arc(X(at), Y(cl[at]), 3.5, 0, 7); g.fill();
    }
  }

  // ── 畫面 ──
  const COL = { long: '#3fb950', short: '#f85149', obsLong: '#f0525a', obsShort: '#2fbf71' };
  function draw(dtv) {
    view.apply(ctx);
    ctx.fillStyle = '#0d1117'; ctx.fillRect(0, 0, VW, VH);
    const px = S ? S.i * C.STEP : 0;
    const cam = px - PX;
    let sx = 0, sy = 0;
    if (shake > 0) { sx = (Math.random() - 0.5) * 10 * shake; sy = (Math.random() - 0.5) * 10 * shake; }
    ctx.save(); ctx.translate(sx, sy);
    // 網格：每根 K 線一條淡線，每小時一條亮線＋時間
    const slot = C.PHYS.slot, x0 = C.PHYS.startX;
    ctx.lineWidth = 1;
    const kFrom = Math.floor((cam - x0) / slot) - 1, kTo = Math.ceil((cam + VW - x0) / slot) + 1;
    ctx.font = '12px system-ui, sans-serif'; ctx.textAlign = 'left';
    for (let k = kFrom; k <= kTo; k++) {
      if (k < 0 || k > 288) continue;
      const x = x0 + k * slot - cam;
      const hour = k % 12 === 0;
      ctx.strokeStyle = hour ? 'rgba(139,148,158,.28)' : 'rgba(139,148,158,.09)';
      ctx.beginPath(); ctx.moveTo(x, 18); ctx.lineTo(x, VH - 18); ctx.stroke();
      if (hour && level) { ctx.fillStyle = 'rgba(139,148,158,.7)'; ctx.fillText(k === 288 ? '24:00' : hhmm(level.stats[k].t), x + 4, CY + 16); }
    }
    for (const hh of [60, 120, 180]) {
      ctx.strokeStyle = 'rgba(139,148,158,.06)';
      ctx.beginPath(); ctx.moveTo(0, CY - hh); ctx.lineTo(VW, CY - hh); ctx.moveTo(0, CY + hh); ctx.lineTo(VW, CY + hh); ctx.stroke();
    }
    // 障礙：自己這面亮、另一面淡（但看得清楚）
    if (level) {
      for (const sd of ['long', 'short']) {
        const mine = !S || sd === side || phase === 'select';
        ctx.globalAlpha = S && sd !== side ? 0.42 : 1;
        const obs = level.sides[sd].obstacles;
        ctx.fillStyle = sd === 'long' ? COL.obsLong : COL.obsShort;
        for (const o of obs) {
          const x = o.x - cam;
          if (x + o.w < -2 || x > VW + 2) continue;
          if (sd === 'long') ctx.fillRect(x, CY - o.h, o.w, o.h); else ctx.fillRect(x, CY, o.w, o.h);
        }
        if (mine) {
          ctx.fillStyle = 'rgba(255,255,255,.35)';
          for (const o of obs) {
            const x = o.x - cam;
            if (x + o.w < -2 || x > VW + 2) continue;
            if (sd === 'long') ctx.fillRect(x, CY - o.h, o.w, 2); else ctx.fillRect(x, CY + o.h - 2, o.w, 2);
          }
        }
      }
      ctx.globalAlpha = 1;
      // 開盤線、收盤（終點）線
      for (const [xx, label] of [[x0, T('開盤 00:00')], [C.END_X, T('收盤 終點')]]) {
        const x = xx - cam;
        if (x < -60 || x > VW + 60) continue;
        ctx.strokeStyle = '#e3b341'; ctx.lineWidth = 2; ctx.setLineDash([6, 5]);
        ctx.beginPath(); ctx.moveTo(x, 30); ctx.lineTo(x, VH - 30); ctx.stroke(); ctx.setLineDash([]);
        ctx.fillStyle = '#e3b341'; ctx.font = 'bold 13px system-ui, sans-serif'; ctx.fillText(label, x + 5, 44);
      }
    }
    // 中央線
    ctx.fillStyle = '#c9d1d9'; ctx.fillRect(0, CY - 1.5, VW, 3);
    // 角色（自己那面）＋另一面的淡影子
    if (S) {
      const h = S.h;
      drawRunner(side, h, 1);
      drawRunner(side === 'long' ? 'short' : 'long', h, 0.1);
      if (S.ground && S.armed && S.holding) drawCharge(side, S.charge / C.PHYS.chargeMax);
    } else {
      drawRunner('long', 0, 1); drawRunner('short', 0, 0.13);
    }
    if (deathFx) {
      deathFx.t += dtv;
      const k = deathFx.t;
      ctx.fillStyle = '#ff7b72';
      for (let n = 0; n < 14; n++) {
        const a = n / 14 * Math.PI * 2, r = 10 + k * 160;
        const yy = side === 'long' ? CY - deathFx.h : CY + deathFx.h;
        ctx.globalAlpha = Math.max(0, 1 - k * 1.6);
        ctx.fillRect(PX + 11 + Math.cos(a) * r - 2, yy + Math.sin(a) * r - 2, 4, 4);
      }
      ctx.globalAlpha = 1;
    }
    ctx.restore();
    // 標籤
    ctx.font = 'bold 14px system-ui, sans-serif'; ctx.textAlign = 'left';
    ctx.fillStyle = COL.long; ctx.fillText('▲ ' + T('做多') + ' LONG', 14, 26);
    ctx.fillStyle = COL.short; ctx.fillText('▼ ' + T('做空') + ' SHORT', 14, VH - 14);
    ctx.textAlign = 'center'; ctx.fillStyle = 'rgba(201,209,217,.6)'; ctx.font = '12px system-ui, sans-serif';
    if (level) ctx.fillText((level.practice ? T('練習模式・假資料') : 'BTC / 5m・' + level.date), VW / 2, 24);
    // HUD：進度條、時間、百分比
    if (S && level) {
      const span = C.END_X - x0;
      const p = Math.max(0, Math.min(1, (px - x0) / span));
      ctx.fillStyle = 'rgba(139,148,158,.18)'; ctx.fillRect(0, 0, VW, 5);
      ctx.fillStyle = side === 'long' ? COL.long : COL.short; ctx.fillRect(0, 0, VW * p, 5);
      const k = Math.min(287, Math.max(0, Math.floor((px - x0) / slot)));
      ctx.textAlign = 'right'; ctx.font = 'bold 15px system-ui, sans-serif'; ctx.fillStyle = '#e6edf3';
      const tl = px < x0 ? T('開盤前') : hhmm(level.stats[k].t);
      ctx.fillText(tl + '　' + (S.done ? '100' : (p * 100).toFixed(1)) + '%', VW - 14, VH - 14);
    }
    // 準備倒數
    if (phase === 'ready') {
      ctx.fillStyle = 'rgba(13,17,23,.45)'; ctx.fillRect(0, 0, VW, VH);
      ctx.textAlign = 'center'; ctx.fillStyle = '#e6edf3'; ctx.font = 'bold 40px system-ui, sans-serif';
      ctx.fillText(T('準備'), VW / 2, CY + (side === 'long' ? 90 : -70));
      ctx.font = '16px system-ui, sans-serif'; ctx.fillStyle = 'rgba(230,237,243,.8)';
      ctx.fillText(T('按住蓄力，放開跳'), VW / 2, CY + (side === 'long' ? 120 : -40));
    }
    if (flash > 0) { ctx.fillStyle = `rgba(248,81,73,${flash * 0.35})`; ctx.fillRect(0, 0, VW, VH); }
  }
  // 火柴人：腳底在線上（做多）或倒立在線下（做空）
  function drawRunner(sd, h, alpha) {
    const dir = sd === 'long' ? -1 : 1;               // 往「頭」的方向
    const baseY = CY + dir * h;                        // 腳底
    const t = S ? S.i / 9 : performance.now() / 110;
    const air = S && !S.ground;
    const crouch = S && S.ground && S.armed && S.holding ? 4 * (S.charge / C.PHYS.chargeMax) : 0;
    const cx = PX + 11;
    const Y = (u) => baseY + dir * u;                  // u＝離腳底的高度
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = '#f0f6fc'; ctx.lineWidth = 3.6; ctx.lineCap = 'round';
    const hip = 13 - crouch, neck = 25 - crouch;
    const sw = air ? 0.6 : Math.sin(t);
    ctx.beginPath();
    // 腿
    ctx.moveTo(cx, Y(hip)); ctx.lineTo(cx + 7 * sw, Y(air ? 4 : 0));
    ctx.moveTo(cx, Y(hip)); ctx.lineTo(cx - 7 * sw, Y(air ? 6 : 0));
    // 身體
    ctx.moveTo(cx, Y(hip)); ctx.lineTo(cx + 2, Y(neck));
    // 手
    ctx.moveTo(cx + 2, Y(neck - 3)); ctx.lineTo(cx + 2 - 7 * sw, Y(neck - 10));
    ctx.moveTo(cx + 2, Y(neck - 3)); ctx.lineTo(cx + 2 + 7 * sw, Y(neck - 9));
    ctx.stroke();
    ctx.beginPath(); ctx.arc(cx + 3, Y(neck + 4.5), 4.5, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
  }
  function drawCharge(sd, k) {
    const dir = sd === 'long' ? -1 : 1;
    const cx = PX + 11, cy = CY + dir * 16;
    ctx.save();
    ctx.lineWidth = 4; ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(255,255,255,.15)';
    ctx.beginPath(); ctx.arc(cx, cy, 24, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = k >= 1 ? '#ffd33d' : '#58a6ff';
    ctx.beginPath(); ctx.arc(cx, cy, 24, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * k); ctx.stroke();
    if (k >= 1) { ctx.fillStyle = '#ffd33d'; ctx.font = 'bold 12px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.fillText(T('蓄滿'), cx, cy + dir * 32 + (dir > 0 ? 10 : 0)); }
    ctx.restore();
  }

  // ── 主迴圈：畫面跟螢幕更新，物理固定 120 步／秒 ──
  WJ.canvas.loop((dt) => {
    if (phase === 'ready') {
      readyT -= dt;
      if (readyT <= 0) { phase = 'play'; acc = 0; holdSet.clear(); $('#jump').classList.remove('on'); }
    } else if (phase === 'play') {
      acc += dt;
      const h = 1 / C.PHYS.hz;
      let n = 0;
      while (acc >= h && n < 12 && phase === 'play') { tick(); acc -= h; n++; }
    }
    if (shake > 0) shake = Math.max(0, shake - dt);
    if (flash > 0) flash = Math.max(0, flash - dt * 2.5);
    draw(dt);
  });

  window.__ls = { get level() { return level; }, get S() { return S; }, get phase() { return phase; }, begin };
  if (/practice/.test(location.hash)) $('#practice').click(); else load();
  try { window.wjUsed && window.wjUsed(); } catch (e) {}
})();
