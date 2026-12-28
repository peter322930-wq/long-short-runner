/* 多空跑酷：放自己的音樂當背景音樂（12-28，照深淵房間 12-10「我的音樂」的做法搬過來）。
   檔案只在這台裝置播放、存在瀏覽器的 IndexedDB（longshort_mymusic），不會上傳；遊戲本身沒有配樂，只有音效。
   iPhone 不准用 audio.volume 調音量 → 接 WebAudio GainNode；有些瀏覽器（TG 內建等）GainNode 沒作用 → 兩個都設、各給平方根。
   手機要點一下才准播放：第一次點畫面／按鍵才開始，被擋就等下一次點擊再試。 */
(() => {
  'use strict';
  const T = (k, ...a) => (window.wjT ? window.wjT(k, ...a) : k.replace(/\{(\d+)\}/g, (_, i) => (a[i] === undefined ? '' : String(a[i]))));
  const $ = s => document.querySelector(s);
  const store = WJ.store('longshort');
  const MAX = 50, SAVE_MB = 300;   // 最多 50 首；總共超過 300MB 就不存進瀏覽器（這次照播，下次要重選）
  const M = { list: [], i: 0, a: null, g: null, url: '', bad: 0, dead: false, saved: true, ready: false, warn: false,
    on: store.get('mus_on', true) !== false, vol: Math.max(0, Math.min(1, +store.get('mus_vol', 45) / 100 || 0)), unlocked: false, pend: false };
  let AC = null;

  function ac() { try { AC = AC || new (window.AudioContext || window.webkitAudioContext)(); if (AC.state === 'suspended') AC.resume().catch(() => {}); return AC; } catch (e) { return null; } }
  function apply() {
    const a = M.a; if (!a) return;
    const v = M.vol, s = Math.sqrt(v);
    try { if (M.g) M.g.gain.value = s; } catch (e) {}
    try { a.volume = s; } catch (e) {}
    a.muted = v <= 0.001;
  }
  function el() {
    if (M.a) return M.a;
    const a = new Audio(); a.preload = 'auto'; M.a = a;
    const c = ac(); if (c) try { const g = c.createGain(); c.createMediaElementSource(a).connect(g).connect(c.destination); M.g = g; } catch (e) { M.g = null; }
    a.addEventListener('ended', () => load(M.i + 1));
    a.addEventListener('playing', () => { M.bad = 0; });
    a.addEventListener('error', () => { if (!M.url || !M.list.length) return; if (++M.bad >= M.list.length) { M.dead = true; draw(); } else load(M.i + 1); });   // 全部都播不了就停，不要一直換
    apply();
    return a;
  }
  const want = () => M.on && M.list.length > 0 && !M.dead;
  function play() {
    const a = M.a;
    if (!want() || !M.unlocked || document.hidden || !a || !M.url || !a.paused) return;
    const p = a.play(); if (p && p.catch) p.catch((e) => { if (e && e.name === 'NotAllowedError') M.pend = true; });   // 檔案壞掉走 error 事件換下一首
  }
  function load(i) {
    const n = M.list.length, a = el(), old = M.url;
    if (!n) { M.url = ''; M.i = 0; try { a.pause(); a.removeAttribute('src'); a.load(); } catch (e) {} }
    else { M.i = ((i % n) + n) % n; M.url = URL.createObjectURL(M.list[M.i].blob); a.src = M.url; }
    if (old) try { URL.revokeObjectURL(old); } catch (e) {}
    play(); draw();
  }
  function sync() {
    if (want()) { el(); if (!M.url) load(M.i); else { apply(); play(); } }
    else if (M.a && !M.a.paused) M.a.pause();
    draw();
  }

  // ── 存進瀏覽器（IndexedDB），下次打開還在 ──
  function db() { return new Promise((res, rej) => { try { const r = indexedDB.open('longshort_mymusic', 1); r.onupgradeneeded = () => { r.result.createObjectStore('t', { autoIncrement: true }); }; r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); } catch (e) { rej(e); } }); }
  function restore() {   // 只做一次；選檔視窗跳出來之前也會先叫，新選的才會接在舊的後面
    if (M.ready) return; M.ready = true;
    db().then((d) => { const q = d.transaction('t').objectStore('t').getAll();
      q.onsuccess = () => { if (!M.list.length) for (const r of q.result || []) if (r && r.blob && M.list.length < MAX) M.list.push({ name: String(r.name || '?').slice(0, 80), blob: r.blob }); d.close(); sync(); };
      q.onerror = () => d.close(); }).catch(() => {});
  }
  function save() {
    const keep = M.list.reduce((s, t) => s + (t.blob.size || 0), 0) / 1048576 <= SAVE_MB;
    db().then((d) => new Promise((res, rej) => { const tx = d.transaction('t', 'readwrite'), st = tx.objectStore('t'); st.clear(); if (keep) for (const t of M.list) st.put({ name: t.name, blob: t.blob });
      tx.oncomplete = () => { d.close(); res(0); }; tx.onerror = tx.onabort = () => { d.close(); rej(tx.error); }; }))
      .then(() => { M.saved = keep; draw(); }, () => { M.saved = false; draw(); });
  }
  function add(files) {   // 回傳 { add 加了幾首, skip 不是音樂或超過上限的 }
    let n = 0, skip = 0;
    for (const f of Array.from(files || [])) {
      if (!(/^audio\//.test(f.type) || /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac|weba)$/i.test(f.name)) || M.list.length >= MAX) { skip++; continue; }
      const name = String(f.name).replace(/\.[^.]+$/, '').slice(0, 80);
      if (M.list.some((t) => t.name === name && t.blob.size === f.size)) continue;
      M.list.push({ name, blob: f }); n++;
    }
    if (n) { M.ready = true; M.dead = false; M.bad = 0; if (!M.url) load(M.list.length - n); save(); }
    return { add: n, skip };
  }

  // ── 介面：右上角 🎵 打開「我的音樂」面板（玩到一半按會先暫停）──
  const panel = $('#music'), btn = $('#mus-btn'), fi = $('#mus-file'), now = $('#mus-now'), bOn = $('#mus-on'), vol = $('#mus-vol'), vt = $('#mus-volt');
  function draw() {
    const n = M.list.length, t = M.list[M.i];
    bOn.textContent = M.on ? T('🎵 音樂開') : T('🎵 音樂關');
    bOn.setAttribute('aria-pressed', String(M.on));
    $('#mus-next').disabled = $('#mus-clear').disabled = !n;
    const v = String(Math.round(M.vol * 100)); if (vol.value !== v) vol.value = v; vt.textContent = v + '%';
    now.textContent = M.warn ? T('選到的不是音樂檔') : !n ? T('還沒選音樂檔（mp3、m4a、ogg、wav…可以一次選很多首）')
      : M.dead ? T('這些檔案這個瀏覽器播不了，換成 mp3 試試')
      : (M.i + 1) + '/' + n + '　' + (t ? t.name : '') + (M.saved ? '' : T('（檔案太大沒辦法記住，下次要重選）'));
    btn.classList.toggle('on', want());
  }
  const open = () => { if (!$('#pause').hidden) $('#pause').click(); panel.hidden = false; restore(); draw(); panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); };
  const close = () => { panel.hidden = true; };
  btn.onclick = () => (panel.hidden ? open() : close());
  $('#mus-close').onclick = close;
  $('#mus-pick').addEventListener('click', restore);
  fi.onchange = () => {
    const r = add(fi.files); fi.value = '';
    M.warn = !r.add && r.skip > 0;
    if (!M.warn && M.list.length && !M.on) { M.on = true; store.set('mus_on', true); }   // 選好檔就自動打開音樂
    sync();
    if (M.warn) setTimeout(() => { M.warn = false; draw(); }, 5000);
  };
  bOn.onclick = () => { M.on = !M.on; store.set('mus_on', M.on); sync(); };
  $('#mus-next').onclick = () => { if (!M.list.length) return; M.dead = false; M.bad = 0; load(M.i + 1); };
  $('#mus-clear').onclick = () => { M.list = []; M.dead = false; M.bad = 0; M.ready = true; load(0); save(); };
  vol.oninput = () => { M.vol = Math.max(0, Math.min(1, +vol.value / 100)); store.set('mus_vol', Math.round(M.vol * 100)); apply(); draw(); };
  addEventListener('keydown', (e) => { if (e.code === 'Escape' && !panel.hidden) { e.stopImmediatePropagation(); close(); } }, true);   // Esc 先關面板，不要順便把暫停解掉

  // 第一次點畫面／按鍵才准出聲；被瀏覽器擋過就等下一次點擊再試
  function kick() {
    M.unlocked = true;
    if (AC && AC.state === 'suspended') AC.resume().catch(() => {});
    if (M.pend) M.pend = false;
    play();
  }
  for (const ev of ['pointerdown', 'pointerup', 'touchend', 'keydown']) addEventListener(ev, kick, { passive: true });   // 觸控要等放開手指那一下才算「使用者點了」
  document.addEventListener('visibilitychange', () => {   // 切到別的分頁就停，回來再接著放
    if (document.hidden) { try { M.a && M.a.pause(); } catch (e) {} try { AC && AC.state === 'running' && AC.suspend(); } catch (e) {} }
    else { try { AC && AC.state === 'suspended' && AC.resume(); } catch (e) {} play(); }
  });

  restore(); draw();
  window.__lsMusic = M;
})();
