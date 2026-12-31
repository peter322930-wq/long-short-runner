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
  // 打擊感（共用庫 wj-juice）：只管畫面和「時間走多快」，物理、地圖驗證都沒動——停格＝少餵幾步 step()。網址加 #juice=0 關掉、#juice=1.5 加強（比較用）
  const J = WJ.juice.create({ power: (m => (m ? +m[1] : 1))(/juice=([\d.]+)/.exec(location.hash)) });
  const DEV_WITNESS = /witness/.test(location.hash);   // 開發用：照驗證路線自動跑（正常挑戰不會有）
  // 跑步動畫圖：一排 8 格（主人給的 8 張原圖，不補幀）、每格 76×96、腳底下面留 6 格透明；載不到（或網址加 #oldrunner）就用原本畫線的火柴人
  const RUN_SHEET = { img: new Image(), ok: false, n: 8, cw: 76, ch: 96, pad: 6, airFrame: 3 };
  if (!/oldrunner/.test(location.hash)) { RUN_SHEET.img.onload = () => { RUN_SHEET.ok = true; }; RUN_SHEET.img.src = 'runner_sheet.png?v=2'; }

  // ── 狀態 ──
  let level = null, side = 'long', S = null, need = null;
  let phase = 'loading';     // loading / select / ready / play / paused / over
  let readyT = 0, acc = 0, playTicks = 0;
  let combo = 0, nextOb = 0, margin = Infinity, lineX = 0, trail = [];   // 連過幾根、下一根是第幾個障礙、這根最近擦過多少、線被踩凹的位置、跳躍軌跡
  const broken = new Set(), lit = new Map();                              // 被撞碎的 K 線、剛跳過正在發亮的 K 線
  const queue = [];          // 等著在下一個物理步處理的輸入
  let witnessEv = null;
  // 難度：normal＝5 顆心；easy＝K 線可以站上去、只有撞側邊才扣心（也是 5 顆心）；extreme＝極限，一碰就爆倉（原本的玩法）
  const MODES = ['normal', 'easy', 'extreme'];
  let mode = store.get('mode', 'normal'); if (MODES.indexOf(mode) < 0) mode = 'normal';
  let easy = mode === 'easy';
  const hearts = () => (mode === 'extreme' ? 1 : 5);
  const modeTag = () => (mode === 'easy' ? T('・簡單模式') : mode === 'extreme' ? T('・極限模式') : '');

  // ── 本機紀錄（版本化）──
  const REC_V = 1;
  function recAll() {
    const r = store.get('rec', null);
    return r && r.v === REC_V && r.d ? r : { v: REC_V, d: {} };
  }
  function recKey() { return (level.practice ? 'practice' : level.date + '|' + level.hash) + ({ normal: '|h5', easy: '|easy|h5', extreme: '' })[mode]; }   // 極限沿用舊的鍵（以前的成績都是一碰就死）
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
    if (easy) prepEasy();
  }
  // 簡單模式的路線驗證比較花時間：選了才算，兩面分開算、不要一次卡住畫面
  function prepEasy() {
    const L = level;
    setTimeout(() => { if (level === L) C.easySide(L, 'long'); setTimeout(() => { if (level === L) C.easySide(L, 'short'); }, 20); }, 20);
  }
  function setMode(m) {
    mode = m; easy = m === 'easy'; store.set('mode', m);
    for (const k of MODES) $('#m-' + k).setAttribute('aria-pressed', String(k === m));
    $('#m-note').textContent = m === 'easy' ? T('簡單模式：K 線變成平台，可以跳上去站著，只有撞到側邊才扣心。一樣有 5 顆心。')
      : m === 'extreme' ? T('極限模式：沒有心，碰到 K 線就爆倉。')
      : T('一般模式：有 5 顆心，碰到 K 線扣一顆、閃爍 1 秒不會再扣，5 顆扣完才爆倉。');
    if (level) { refreshBest(); if (easy) prepEasy(); }
  }
  for (const k of MODES) $('#m-' + k).onclick = () => setMode(k);
  setMode(mode);
  function refreshBest() {
    const a = rec('long'), b = rec('short');
    $('#s-best').textContent = (a.tries || b.tries) ? T('今天最佳：做多 {0}%・做空 {1}%（挑戰 {2} 次、過關 {3} 次）', fmtPct(a.best), fmtPct(b.best), a.tries + b.tries, a.wins + b.wins) : '';
  }
  const fmtPct = (p) => (p >= 100 ? '100' : p.toFixed(1));

  // ── 開局 ──
  function begin(sd) {
    side = sd;
    need = level.sides[sd].need;
    let wit = level.sides[sd].witness;
    if (easy) {
      const e = C.easySide(level, sd);
      if (!e || !e.ok) { WJ.toast(T('這張地圖的簡單模式沒驗證過，先玩一般模式'), 2600); setMode('normal'); return; }
      wit = e.witness;
    }
    S = C.newState(easy, hearts());
    queue.length = 0; acc = 0; playTicks = 0;
    J.reset(); combo = 0; nextOb = 0; margin = Infinity; trail = []; broken.clear(); lit.clear();
    witnessEv = null;
    if (DEV_WITNESS) {
      witnessEv = new Map();
      for (const [p, r] of wit) {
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
  $('#share-img').onclick = () => { shareCard().catch(() => WJ.toast(T('分享圖做不出來，請截圖分享'))); };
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
    const b = { ground: S.ground, jumps: S.jumps, hp: S.hp, vh: S.vh, h: S.h, charge: S.charge };
    S.ph = S.h;   // 上一步的高度：畫面在兩個物理步之間內插用（不影響物理）
    C.step(S, ev, need);
    playTicks++;
    feel(b);
    if (S.dead) die();
    else if (S.done) win();
  }
  // ── 手感：看這一步前後差在哪，決定要噴什麼、震多大、響什麼音 ──
  const up = () => (side === 'long' ? -1 : 1);                 // 頭的方向（畫面 y）
  const obCol = () => (side === 'long' ? COL.obsLong : COL.obsShort);
  const dust = (h, o) => J.burst(S.i * C.STEP + 11, CY + up() * h, Object.assign({ color: ['#c9d1d9', '#8b949e'], dir: up() * Math.PI / 2, spread: 2.6, g: -up() * 500, size: 4, life: 0.4, drag: 3 }, o));
  const popY = (d) => Math.max(92, Math.min(VH - 60, CY + up() * (S.h + d)));   // 跳得很高時字也不要跑出畫面、不蓋到愛心
  function feel(b) {
    const x = S.i * C.STEP;
    if (S.jumps > b.jumps) {                                    // 起跳：拉長、往後踢灰；蓄越滿踢越多
      const k = Math.max(0, Math.min(1, (S.vh - C.PHYS.vMin) / (C.PHYS.vMax - C.PHYS.vMin)));
      J.squash('run', -0.2 - 0.16 * k); dust(b.h, { n: 5 + 9 * k, speed: 90 + 110 * k, vx: -40 });
      if (k > 0.9) J.ring(x + 11, CY + up() * b.h, { r: 34, color: '#ffd33d' });
      beep(260 + S.vh * 0.6, 520 + S.vh * 0.8, 0.09, 0.06, 'triangle');
      trail = [];
    }
    if (!b.ground && S.ground) {                                // 落地：壓扁、線被踩凹、灰往兩邊噴；掉得越快越重
      const k = Math.min(1, -b.vh / C.PHYS.vMax);
      J.squash('run', 0.14 + 0.2 * k); if (S.h === 0) { J.squash('line', 0.12 + 0.3 * k); lineX = x + 11; }
      dust(S.h, { n: 4 + 8 * k, speed: 70 + 120 * k, spread: 3.1 });
      if (k > 0.75) J.shake(0.14 * k);
      beep(150, 55, 0.05 + 0.05 * k, 0.05 + 0.08 * k, 'sine');
    }
    if (S.charge >= C.PHYS.chargeMax && b.charge < C.PHYS.chargeMax) { beep(880, 1175, 0.05, 0.035, 'triangle'); J.squash('run', 0.12); }   // 蓄滿提示音
    if (!S.ground && S.i % 3 === 0) { trail.push([x + 11, S.h]); if (trail.length > 18) trail.shift(); }
    else if (S.ground && trail.length && S.i % 2 === 0) trail.shift();

    const obs = level.sides[side].obstacles, hit = S.hp < b.hp;
    for (let n = nextOb; n < obs.length && obs[n].x < x + 21; n++) {   // 現在重疊到的 K 線：撞進去（或無敵中穿過去）就撞碎，沒撞到就記最近擦過多少
      const o = obs[n];
      if (x >= o.x + o.w - 1 || S.dead) continue;
      if (S.h < o.h) { if (!broken.has(o)) smash(o, hit); }
      else if (!S.ground) margin = Math.min(margin, S.h - o.h);
    }
    if (hit && !S.dead) {                                       // 扣一顆心：停格＋鏡頭往角色撞一下
      J.stop(0.09); J.shake(0.65); J.kick(0.8); J.flash('#f85149', 0.3); J.squash('run', 0.34); J.buzz(60);
      J.pop('−1 ♥', x + 11, popY(62), { color: '#ff6b81', size: 24, vx: C.PHYS.speed, rise: 26 });
      try { WJ.sfx.noise(0.18, 0.2); } catch (e) {}
      beep(170, 45, 0.24, 0.24, 'square');
      combo = 0;
    }
    while (nextOb < obs.length && x > obs[nextOb].x + obs[nextOb].w) { if (!broken.has(obs[nextOb]) && !S.dead) passed(obs[nextOb]); nextOb++; margin = Infinity; }
  }
  function smash(o, first) {
    broken.add(o);
    J.burst(o.x + Math.min(o.w, 24) / 2, CY + up() * o.h / 2, { n: 14 + Math.min(20, o.w * o.h / 200), w: Math.min(o.w, 30), h: o.h, color: [obCol(), obCol(), '#ffffff'], speed: 300, dir: 0, spread: 2.6, size: 15, life: 0.95, g: -up() * 700, drag: 1, vx: 120 });
    if (!first) { J.shake(0.25); try { WJ.sfx.noise(0.08, 0.08); } catch (e) {} }
  }
  function passed(o) {                                          // 乾淨跳過一根：音階往上爬一格；擦邊過去的火花比較多；每 10 根一個大的
    combo++; lit.set(o, S.i);
    const x = S.i * C.STEP + 11, near = margin < 9, big = combo % 10 === 0;
    beep(WJ.juice.note(combo - 1), WJ.juice.note(combo - 1), 0.14, 0.05, 'triangle');
    J.burst(o.x + o.w, CY + up() * o.h, { n: near ? 14 : 4, color: near ? ['#ffd33d', '#ffffff'] : [obCol(), '#ffffff'], speed: near ? 220 : 110, size: near ? 4 : 3, life: 0.4 });
    if (near) { J.kick(0.35); beep(1500, 2300, 0.07, 0.03, 'sine'); }
    if (big) {
      J.kick(0.7); J.ring(x, CY + up() * (S.h + 18), { r: 90, w: 6, color: '#ffd33d', life: 0.45 }); J.buzz(15);
      [0, 2, 4].forEach((n, i) => beep(WJ.juice.note(n, 146.83), WJ.juice.note(n, 146.83), 0.4, 0.07, 'triangle', i * 0.03));
    }
    if (combo >= 3) J.pop('×' + combo, x + 44, popY(24), { color: big ? '#ffd33d' : '#e6edf3', size: big ? 40 : 18, vx: C.PHYS.speed, life: big ? 1 : 0.6, rise: 18 });
  }
  function die() {                                              // 爆倉：頓一下→慢動作看自己碎掉
    phase = 'dying';
    const x = S.i * C.STEP + 11, y = CY + up() * (S.h + 18);
    J.stop(0.12, 0.02); J.slow(0.3, 0.8); J.shake(1); J.kick(1.1); J.flash('#f85149', 0.5); J.buzz([50, 40, 120]);
    J.burst(x, y, { n: 36, w: 16, h: 30, color: ['#f0f6fc', '#f0f6fc', '#ff7b72'], speed: 380, size: 11, life: 1.3, g: -up() * 500, drag: 1.2 });
    J.ring(x, y, { r: 120, w: 7, color: '#ff7b72', life: 0.5 });
    try { WJ.sfx.noise(0.4, 0.28); } catch (e) {}
    beep(220, 40, 0.55, 0.22, 'sawtooth'); beep(90, 35, 0.5, 0.25, 'sine');
    setTimeout(() => finish(false), 950);
  }
  function win() {
    phase = 'dying'; sfx('win');
    const x = S.i * C.STEP + 11;
    J.kick(1); J.ring(x, CY + up() * (S.h + 18), { r: 160, w: 8, color: '#ffd33d', life: 0.6 });
    for (const dx of [0, 160, 320]) J.burst(x + dx, CY + up() * 20, { n: 26, color: ['#ffd33d', '#3fb950', '#f85149', '#58a6ff', '#ffffff'], speed: 460, dir: up() * Math.PI / 2, spread: 1.3, size: 8, life: 1.6, g: -up() * 420, drag: 1.4 });
    setTimeout(() => finish(true), 950);
  }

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
    $('#r-meta').textContent = (level.practice ? T('練習模式・假資料') : T('{0}・BTC/USDT 5 分鐘', level.date)) + '・' + (side === 'long' ? T('做多') : T('做空')) + modeTag();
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
    else f.textContent = T('跑完一整天，用時 {0}', mmss(playTicks / C.PHYS.hz)) + (S.maxHp > 1 ? T('・剩 {0} 顆心', S.hp) : '');
    const b = rec(side);
    $('#r-best').textContent = DEV_WITNESS ? T('驗證回放（開發用），不記成績') : T('這張地圖最佳 {0}%・挑戰 {1} 次・過關 {2} 次', fmtPct(b.best), b.tries, b.wins);
    $('#jump').hidden = true;
    $('#over').hidden = false;
    drawSpark(won ? -1 : passed);
    $('#over').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    // 分享圖先畫好：iOS 要在點擊當下就呼叫 share，不能等 toBlob
    shareRes = { won, pct, passed, day, side, meta: $('#r-meta').textContent, fail: f.textContent, title: t.firstChild.textContent, en: /^[A-Za-z]/.test(t.firstChild.textContent) ? '' : en, date: level.date, practice: level.practice, mode };
    shareBlob = null;
    const sr = shareRes;
    try { makeCard(sr).toBlob(b => { if (shareRes === sr) shareBlob = b; }, 'image/png'); } catch (e) {}
  }

  // ── 分享成績圖（1080×1350 直式，手機叫出系統分享，電腦直接下載）──
  let shareRes = null, shareBlob = null;
  const FONT = 'system-ui, "Noto Sans TC", "Microsoft JhengHei", "PingFang TC", sans-serif';
  function makeCard(r) {
    const W = 1080, H = 1350, M = 80;
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d');
    const accent = r.side === 'long' ? COL.long : COL.short;
    g.fillStyle = '#0d1117'; g.fillRect(0, 0, W, H);
    g.strokeStyle = 'rgba(139,148,158,.07)'; g.lineWidth = 1;
    for (let x = 0; x <= W; x += 60) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); }
    for (let y = 0; y <= H; y += 60) { g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
    g.fillStyle = accent; g.fillRect(0, 0, W, 12);
    const txt = (s, x, y, size, col, weight, align, maxW) => {
      g.font = (weight || '') + ' ' + size + 'px ' + FONT; g.fillStyle = col; g.textAlign = align || 'left';
      g.fillText(s, x, y, maxW || W - 2 * M);
    };
    // 抬頭
    const name = T('多空跑酷'), latin = /^[A-Za-z]/.test(name);
    txt(name, M, 120, 64, '#e6edf3', '800', 'left', latin ? W - 2 * M : 520);
    if (!latin) txt('LONG & SHORT RUNNER', W - M, 120, 26, 'rgba(230,237,243,.55)', '600', 'right', 360);
    txt(r.meta, M, 185, 32, '#8b949e', '500');
    // 結果
    txt(r.title, W / 2, 330, 112, r.won ? COL.long : COL.short, '900', 'center');
    txt(r.en, W / 2, 390, 30, 'rgba(230,237,243,.6)', '700', 'center');
    txt(fmtPct(r.pct) + '%', W / 2, 570, 170, '#ffffff', '900', 'center');
    txt(T('關卡完成率'), W / 2, 625, 30, '#8b949e', '500', 'center');
    // K 線圖：288 根，倒下的地方畫虛線
    const bx = M, by = 670, bw = W - 2 * M, bh = 300;
    g.fillStyle = 'rgba(22,27,34,.9)'; g.fillRect(bx - 16, by - 16, bw + 32, bh + 32);
    const cs = level.candles;
    let lo = Infinity, hi = -Infinity;
    for (const k of cs) { if (k[3] < lo) lo = k[3]; if (k[2] > hi) hi = k[2]; }
    if (hi - lo < 1e-9) { hi += 1; lo -= 1; }
    const Y = v => by + bh - (v - lo) / (hi - lo) * bh;
    const cw = bw / cs.length;
    cs.forEach((k, i) => {
      const up = k[4] >= k[1];
      const x = bx + i * cw + cw / 2;
      g.globalAlpha = r.won || i <= r.passed ? 1 : 0.28;
      g.fillStyle = up ? COL.obsShort : COL.obsLong;
      g.fillRect(x - 0.6, Y(k[2]), 1.2, Math.max(1, Y(k[3]) - Y(k[2])));
      const top = Y(Math.max(k[1], k[4])), bot = Y(Math.min(k[1], k[4]));
      g.fillRect(x - cw * 0.36, top, cw * 0.72, Math.max(1.5, bot - top));
    });
    g.globalAlpha = 1;
    if (!r.won) {
      const x = bx + Math.min(cs.length - 1, r.passed) * cw + cw / 2;
      g.strokeStyle = 'rgba(255,255,255,.75)'; g.lineWidth = 2; g.setLineDash([8, 6]);
      g.beginPath(); g.moveTo(x, by - 10); g.lineTo(x, by + bh + 10); g.stroke(); g.setLineDash([]);
      txt('💥', x, by - 18, 34, '#fff', '', 'center');
    }
    // 數字
    const cells = [
      [T('當日 BTC 漲跌幅'), (r.day >= 0 ? '+' : '') + r.day.toFixed(2) + '%', r.day >= 0 ? COL.long : COL.short],
      [T('通過 K 線'), T('{0} / 288 根', r.passed), '#e6edf3'],
      [T('上漲 K 線'), T('{0} 根', level.up), COL.long],
      [T('下跌 K 線'), T('{0} 根', level.down), COL.short],
    ];
    cells.forEach(([lab, val, col], n) => {
      const x = n % 2 ? W / 2 + 20 : M, y = 1060 + Math.floor(n / 2) * 105;
      txt(lab, x, y, 26, '#8b949e', '500', 'left', W / 2 - M - 20);
      txt(val, x, y + 54, 48, col, '800', 'left', W / 2 - M - 20);
    });
    txt(r.fail, W / 2, 1270, 28, '#c9d1d9', '500', 'center');
    // 頁尾
    g.fillStyle = '#30363d'; g.fillRect(M, 1295, W - 2 * M, 2);
    txt('wujiegames.com/longshort', M, 1332, 28, '#58a6ff', '700', 'left', 520);
    txt(T('這是遊戲成績，不代表交易獲利。'), W - M, 1332, 22, '#8b949e', '500', 'right', 420);
    return c;
  }
  async function shareCard() {
    if (!shareRes) return;
    const r = shareRes;
    const url = 'https://wujiegames.com/longshort/';
    const sideT = r.side === 'long' ? T('做多') : T('做空');
    const text = r.won ? T('我在《多空跑酷》{0}跑完了一整天的比特幣行情，你也來試試？', sideT)
      : T('我在《多空跑酷》{0}跑到 {1}% 就爆倉了，你能跑完嗎？', sideT, fmtPct(r.pct));
    const name = 'longshort_' + (r.practice ? 'practice' : r.date) + '_' + r.side + (r.mode === 'normal' ? '' : '_' + r.mode) + '.png';
    let blob = shareBlob;
    if (blob) {
      const file = new File([blob], name, { type: 'image/png' });
      const touch = matchMedia('(pointer: coarse)').matches;
      if (touch && navigator.canShare && navigator.canShare({ files: [file] })) {
        try { await navigator.share({ files: [file], text: text + ' ' + url }); return; }
        catch (e) { if (e && e.name === 'AbortError') return; }   // 使用者自己取消就不再下載
      }
    } else {
      blob = await new Promise(res => makeCard(r).toBlob(res, 'image/png'));
    }
    WJ.download(blob, name);
    WJ.copy(text + ' ' + url, true).catch(() => {});   // 不等：有些瀏覽器的剪貼簿權限會卡住
    WJ.toast(T('成績圖已下載，分享文字也複製好了'), 2600);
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
  function draw() {
    view.apply(ctx);
    ctx.fillStyle = '#0d1117'; ctx.fillRect(0, 0, VW, VH);
    // 物理 120 步／秒、畫面跟螢幕走：每格跑的步數不一定一樣（1、2、3 步），直接畫最新一步捲動會一頓一頓的。
    // 所以畫「上一步 → 這一步」之間的位置（a＝累積到一半的時間），捲動速度每格都一樣（晚 1 步＝8 毫秒，看不出來）。
    const a = S && phase === 'play' && S.i > 0 ? Math.min(1, acc * C.PHYS.hz) : 1;
    const px = S ? (S.i - 1 + a) * C.STEP : 0;
    const hNow = S ? (S.ph === undefined ? S.h : S.ph + (S.h - S.ph) * a) : 0;
    const cam = px - PX;
    J.begin(ctx, PX + 11, CY + up() * (hNow + 18));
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
          const gone = sd === side && broken.has(o);           // 撞碎的只留淡淡的影子（簡單模式還是踩得到）
          if (gone) ctx.globalAlpha = 0.16;
          if (sd === 'long') ctx.fillRect(x, CY - o.h, o.w, o.h); else ctx.fillRect(x, CY, o.w, o.h);
          if (gone) ctx.globalAlpha = 1;
          const la = sd === side && lit.has(o) ? 1 - (S.i - lit.get(o)) / 40 : 0;   // 剛跳過的亮一下
          if (la > 0) { ctx.save(); ctx.globalAlpha = la * 0.6 * Math.min(1, J.power); ctx.fillStyle = '#fff'; ctx.fillRect(x, sd === 'long' ? CY - o.h : CY, o.w, o.h); ctx.restore(); }
        }
        if (mine) {
          ctx.fillStyle = 'rgba(255,255,255,.35)';
          for (const o of obs) {
            const x = o.x - cam;
            if (x + o.w < -2 || x > VW + 2 || (sd === side && broken.has(o))) continue;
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
    // 線像繃緊的弦：落地的地方被踩凹、彈回來
    const dent = -up() * (1 - J.scaleOf('line').y) * 38, dx = lineX - cam;
    ctx.strokeStyle = '#c9d1d9'; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(-40, CY);
    if (dent) for (let q = -60; q <= 60; q += 6) ctx.lineTo(dx + q, CY + dent * Math.exp(-q * q / 700));
    ctx.lineTo(VW + 40, CY); ctx.stroke();
    if (trail.length > 1 && J.power) {                          // 跳躍軌跡
      ctx.strokeStyle = side === 'long' ? COL.long : COL.short; ctx.lineCap = 'round';
      for (let n = 1; n < trail.length; n++) {
        const k = n / trail.length; ctx.globalAlpha = k * 0.55; ctx.lineWidth = 1 + 5 * k;
        ctx.beginPath(); ctx.moveTo(trail[n - 1][0] - cam, CY + up() * (trail[n - 1][1] + 14)); ctx.lineTo(trail[n][0] - cam, CY + up() * (trail[n][1] + 14)); ctx.stroke();
      }
      ctx.globalAlpha = 1; ctx.lineCap = 'butt';
    }
    // 角色（自己那面）＋另一面的淡影子
    if (S && !S.dead) {
      const h = hNow;
      drawRunner(side, h, S.inv > 0 && Math.floor(S.inv / 8) % 2 ? 0.25 : 1);   // 扣心後無敵：閃爍
      drawRunner(side === 'long' ? 'short' : 'long', h, 0.1);
      if (S.ground && S.armed && S.holding) drawCharge(side, S.charge / C.PHYS.chargeMax);
    } else if (!S) {
      drawRunner('long', 0, 1); drawRunner('short', 0, 0.13);
    }
    ctx.save(); ctx.translate(-cam, 0); J.draw(ctx); ctx.restore();
    J.end(ctx);
    // 標籤
    ctx.font = 'bold 14px system-ui, sans-serif'; ctx.textAlign = 'left';
    ctx.fillStyle = COL.long; ctx.fillText('▲ ' + T('做多') + ' LONG', 14, 26);
    ctx.fillStyle = COL.short; ctx.fillText('▼ ' + T('做空') + ' SHORT', 14, VH - 14);
    ctx.textAlign = 'center'; ctx.fillStyle = 'rgba(201,209,217,.6)'; ctx.font = '12px system-ui, sans-serif';
    if (level) ctx.fillText((level.practice ? T('練習模式・假資料') : 'BTC / 5m・' + level.date) + modeTag(), VW / 2, 24);
    // 心：正上方中間（右上角是靜音／暫停鈕），有幾顆畫幾顆（極限模式只有一顆、不畫）
    if (S && S.maxHp > 1) {
      ctx.font = 'bold 22px system-ui, sans-serif'; ctx.textAlign = 'center';
      const pulse = S.inv > 0 && S.i - S.hitAt < 30;
      for (let n = 0; n < S.maxHp; n++) {
        const alive = n < S.hp;
        ctx.fillStyle = alive ? '#ff6b81' : 'rgba(139,148,158,.4)';
        ctx.fillText(alive ? '♥' : '♡', VW / 2 + (n - (S.maxHp - 1) / 2) * 28, 52 + (pulse && n === S.hp ? -5 : 0));
      }
    }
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
    J.drawFlash(ctx, VW, VH);
  }
  // 火柴人：腳底在線上（做多）或倒立在線下（做空）
  function drawRunner(sd, h, alpha) {
    const dir = sd === 'long' ? -1 : 1;               // 往「頭」的方向
    const baseY = CY + dir * h;                        // 腳底
    const t = S ? S.i / 9 : performance.now() / 110;
    const air = S && !S.ground;
    const crouch = S && S.ground && S.armed && S.holding ? 4 * (S.charge / C.PHYS.chargeMax) : 0;
    const cx = PX + 11;
    if (RUN_SHEET.ok) {                                // 跑步動畫圖（主人給的 8 張原圖，不補幀）
      const n = RUN_SHEET.n, cw = RUN_SHEET.cw, ch = RUN_SHEET.ch;
      const k = air ? RUN_SHEET.airFrame : Math.floor((((t / (Math.PI * 2)) % 1) + 1) % 1 * n);
      const D = 40 - crouch * 1.5, Wd = D * cw / ch, pad = RUN_SHEET.pad * D / ch;
      ctx.save(); ctx.globalAlpha = alpha;
      ctx.translate(cx + 2, baseY); if (dir > 0) ctx.scale(1, -1); if (S && sd === side) { const q = J.scaleOf('run'); ctx.scale(q.x, q.y); }   // 以腳底為原點壓扁／拉長
      ctx.drawImage(RUN_SHEET.img, (k % 8) * cw, Math.floor(k / 8) * ch, cw, ch, -Wd / 2, -D + pad, Wd, D);
      ctx.restore();
      return;
    }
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
  let wasPlaying = false;
  WJ.canvas.loop((dt) => {
    const g = J.step(phase === 'paused' ? 0 : dt);   // 停格、慢動作時 g 比 dt 小：物理少走幾步，結果跟平常一模一樣
    if (phase === 'ready') {
      readyT -= dt;
      if (readyT <= 0) { phase = 'play'; acc = 0; holdSet.clear(); $('#jump').classList.remove('on'); }
    } else if (phase === 'play') {
      acc += g;
      const h = 1 / C.PHYS.hz;
      let n = 0;
      while (acc >= h && n < 12 && phase === 'play') { tick(); acc -= h; n++; }
    }
    const playing = phase === 'play' || phase === 'ready';
    if (playing !== wasPlaying) { wasPlaying = playing; document.documentElement.classList.toggle('ls-playing', playing); }   // 玩的時候關掉下方工具列的毛玻璃（手機上每格重算很吃效能）
    draw();
  }, { fps: 120 });   // 跑酷要每格都畫：限 60 格在 90／120Hz 手機上會變成「一格長一格短」，捲動看起來一頓一頓（120 以下的螢幕等於不限）

  window.__ls = { get level() { return level; }, get S() { return S; }, get phase() { return phase; }, get combo() { return combo; }, get witness() { return witnessEv; }, J, begin };
  if (/practice/.test(location.hash)) $('#practice').click(); else load();
  try { window.wjUsed && window.wjUsed(); } catch (e) {}
})();
