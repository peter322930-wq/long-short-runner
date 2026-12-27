/* 多空跑酷 核心（純函數，瀏覽器和 Node 測試共用同一份）
 * 物理（固定步長）、行情驗證、行情→障礙、可通過性驗證（搜尋＋局部修復＋真實物理回放）。
 * 遊戲和驗證器都只呼叫這裡的 step()，所以兩邊的跳躍、碰撞一模一樣。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LSCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ── 物理參數（改任何一個都要重新驗證關卡；version 會進地圖雜湊）──
  const PHYS = {
    version: 'p1',
    hz: 120,            // 固定步長 1/120 秒
    speed: 240,         // 水平跑速 units/s → 每步 2 units
    g: 1600,            // 重力（朝各自的地面）
    vMin: 380, vMax: 760,
    chargeMax: 36,      // 蓄滿＝36 步＝300 ms
    bufferTicks: 12,    // 落地前 100 ms 內按下算數
    boxW: 22, boxH: 32, inset: 1,   // 角色 22×32，左右各內縮 1（碰撞寬 20）
    slot: 240,          // 一根 K 線＝240 units＝1 秒
    startX: 480,        // 起步安全區 2 秒
    endPad: 480,        // 終點後的緩衝
  };
  const STEP = PHYS.speed / PHYS.hz;   // 2
  const DT = 1 / PHYS.hz;

  // ── 生成參數（version 會進地圖雜湊）──
  const GEN = {
    version: 'g1',
    neutral: 0.005,     // |漲跌幅| 小於 0.005% 當平盤
    ref: 0.12,          // 漲跌幅參考值（%）：intensity = 1 - exp(-|r|/ref)
    rangeRef: 0.25,     // 振幅參考值（%）
    iCap: 0.97,
    hMin: 20, hMax: 105,
    wMin: 18, wMax: 85,
    shrink: 0.85, maxLevel: 6,           // 局部修復：每級高、寬各乘 0.85，最多 6 級
    safeH: 22, safeW: 16,                // 修完還不行：該障礙改成最保守的矮窄方塊
    window: 4,                           // 每次跳躍，放開時間前後各 4 步（共 9 步≈75 ms）都要能過
  };

  const N_SLOTS = 288;
  const END_X = PHYS.startX + N_SLOTS * PHYS.slot;   // 最後一根 K 線末端
  const END_I = END_X / STEP;                         // 走到這一步＝100%
  const N_TICKS = END_I + PHYS.endPad / STEP + 4;

  const lerp = (a, b, t) => a + (b - a) * t;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

  // ════════ 物理 ════════
  // easy＝簡單模式：K 線變成可以站上去的平台，只有撞到側邊才算爆倉
  // hearts＝幾顆心（預設 1＝一碰就爆倉，驗證器都用 1）：撞到扣一顆、無敵 INV 步，期間穿過障礙；扣到 0 才爆倉
  function newState(easy, hearts) {
    const hp = Math.max(1, hearts | 0 || 1);
    return { i: 0, h: 0, vh: 0, ground: true, holding: false, armed: false, charge: 0,
      airPress: -1, airTap: false, autoJump: false, dead: false, done: false, jumps: 0,
      easy: !!easy, coyote: 0, hp, maxHp: hp, inv: 0, hits: 0, hitAt: -1 };
  }
  const COYOTE = 6;   // 簡單模式：走出平台邊緣後 6 步（50 ms）內還能起跳
  const INV = 120;    // 扣心後無敵 120 步＝1 秒（最寬的障礙約 54 步就穿過去了）
  // 撞到：還有心就扣一顆、開始無敵（回傳 false＝沒死）；最後一顆才爆倉
  function hurt(s) {
    if (s.hp > 1) { s.hp--; s.hits++; s.inv = INV; s.hitAt = s.i; return false; }
    s.hp = 0; s.dead = true; return true;
  }
  function cancel(s) { s.holding = false; s.armed = false; s.charge = 0; s.airPress = -1; s.airTap = false; s.autoJump = false; }
  function jumpV(charge) { return lerp(PHYS.vMin, PHYS.vMax, Math.min(charge, PHYS.chargeMax) / PHYS.chargeMax); }

  // 一步。ev = { press, release, cancel }（同一步裡先 press 再 release）。need＝碰撞高度表（見 buildNeed）。
  function step(s, ev, need) {
    if (s.dead || s.done) return s;
    let jump = -1;
    const foot = s.ground || s.coyote > 0;   // 一般模式 coyote 永遠是 0，等於 s.ground
    // 1. 地面蓄力：按住中每一步 +1（按下的那一步不算）
    if (foot && s.armed && s.holding) s.charge = Math.min(PHYS.chargeMax, s.charge + 1);
    if (s.autoJump && s.ground) { jump = 0; s.autoJump = false; }
    // 2. 輸入
    if (ev) {
      if (ev.cancel) cancel(s);
      if (ev.press) {
        s.holding = true;
        if (foot) { s.armed = true; s.charge = 0; }
        else { s.airPress = s.i; s.airTap = false; s.armed = false; }
      }
      if (ev.release) {
        if (foot && s.armed && s.holding) jump = s.charge;
        else if (!s.ground && s.airPress >= 0) s.airTap = true;
        s.holding = false; s.armed = false;
      }
    }
    // 3. 起跳
    if (jump >= 0 && foot) {
      s.vh = jumpV(jump); s.ground = false; s.coyote = 0; s.armed = false; s.charge = 0; s.jumps++;
    }
    // 4. 移動（半隱式尤拉）
    const h0 = s.h;
    s.i++;
    if (s.easy) {
      // 簡單模式：腳下的高度＝這一步重疊到的障礙頂端（need），從上面下來就站上去，從側面撞到才死
      let floor = need[s.i] || 0;
      if (s.coyote > 0) s.coyote--;
      if (s.inv > 0) {   // 無敵中：比自己高的障礙直接穿過去（腳下當成地面 0）；時間到了還卡在裡面就延長
        s.inv--;
        if (floor > h0) { floor = 0; if (!s.inv) s.inv = 1; }
      }
      if (s.ground) {
        if (floor > s.h) { if (hurt(s)) return s; floor = 0; }            // 跑著撞到側邊
        if (floor < s.h) { s.ground = false; s.vh = 0; s.coyote = COYOTE; }   // 走出平台邊緣，開始往下掉
      }
      if (!s.ground) {
        s.vh -= PHYS.g * DT;
        s.h += s.vh * DT;
        if (s.h <= floor) {
          if (h0 < floor) {                              // 還沒高過頂端就碰到＝撞側邊
            if (hurt(s)) return s;
            if (s.h <= 0) landOn(s, 0);
          } else landOn(s, floor);
        }
      }
      if (s.i >= END_I) s.done = true;
      return s;
    }
    if (!s.ground) {
      s.vh -= PHYS.g * DT;
      s.h += s.vh * DT;
      if (s.h <= 0) landOn(s, 0);
    }
    // 5. 碰撞、終點
    const nd = need[s.i] || 0;
    if (s.inv > 0) { s.inv--; if (!s.inv && s.h < nd) s.inv = 1; }   // 無敵中穿過障礙；還卡在裡面就延長
    else if (s.h < nd && hurt(s)) return s;
    if (s.i >= END_I) s.done = true;
    return s;
  }
  function landOn(s, floor) {
    s.h = floor; s.vh = 0; s.ground = true; s.coyote = 0;
    // 輸入緩衝：落地前 100 ms 內按的，只算一次
    if (s.airPress >= 0 && s.i - s.airPress <= PHYS.bufferTicks) {
      if (s.holding) { s.armed = true; s.charge = 0; }
      else if (s.airTap) s.autoJump = true;
    }
    s.airPress = -1; s.airTap = false;
  }

  // 碰撞高度表：need[i]＝角色左緣在 x=2i 時，碰撞寬度範圍內最高的障礙高度（0＝這一步站地上安全）
  function buildNeed(obstacles) {
    const need = new Float32Array(N_TICKS + 200);
    for (const o of obstacles) addNeed(need, o);
    return need;
  }
  function needRange(o) {
    const a = o.x - (PHYS.boxW - PHYS.inset), b = o.x + o.w - PHYS.inset;   // 角色左緣 x ∈ (a, b) 時重疊
    return [Math.floor(a / STEP) + 1, Math.ceil(b / STEP) - 1];
  }
  function addNeed(need, o) {
    const [i0, i1] = needRange(o);
    for (let i = Math.max(0, i0); i <= i1 && i < need.length; i++) if (need[i] < o.h) need[i] = o.h;
  }

  // 每種蓄力（0～36 步）的跳躍軌跡：用 step() 本身算，保證跟遊戲一致
  let TRAJ = null;
  function trajectories() {
    if (TRAJ) return TRAJ;
    const zero = new Float32Array(400);
    TRAJ = [];
    for (let c = 0; c <= PHYS.chargeMax; c++) {
      const s = newState();
      for (let k = 0; k < c; k++) step(s, k === 0 ? { press: true } : null, zero);
      const r0 = s.i;
      step(s, c === 0 ? { press: true, release: true } : { release: true }, zero);
      const hs = [s.h];
      while (!s.ground) { step(s, null, zero); hs.push(s.h); }
      TRAJ.push({ off: s.i - r0, hs: Float64Array.from(hs), from: r0 });   // 64 位元：跟遊戲裡的 s.h 完全一樣，邊界不會差一點
    }
    return TRAJ;
  }
  const MAX_AIR = () => trajectories()[PHYS.chargeMax].hs.length;

  // ════════ 行情 ════════
  function validateCandles(d) {
    if (!d || !Array.isArray(d.candles)) return '資料格式不對';
    const c = d.candles;
    if (c.length !== N_SLOTS) return `只有 ${c.length} 根 K 線（要 288 根）`;
    const t0 = c[0][0];
    for (let i = 0; i < c.length; i++) {
      const [t, o, h, l, cl, v] = c[i];
      if (t !== t0 + i * 300000) return `第 ${i + 1} 根時間不對`;
      if (![o, h, l, cl, v].every(Number.isFinite)) return `第 ${i + 1} 根有非數字`;
      if (Math.min(o, h, l, cl) <= 0 || v < 0) return `第 ${i + 1} 根價格不合理`;
      if (h < Math.max(o, cl) || l > Math.min(o, cl)) return `第 ${i + 1} 根開高低收不合理`;
    }
    // 第一根要是台灣時間 00:00
    const tw = new Date(t0 + 8 * 3600000);
    if (tw.getUTCHours() !== 0 || tw.getUTCMinutes() !== 0) return '開頭不是台灣時間 00:00';
    if (d.date && tw.toISOString().slice(0, 10) !== d.date) return '日期對不上';
    return null;
  }

  // 每根 K 線的漲跌幅、強度
  function candleStats(candles) {
    const vols = candles.map(c => c[5]).slice().sort((a, b) => a - b);
    const med = vols[vols.length >> 1] || 1;
    return candles.map(([t, o, h, l, c, v]) => {
      const r = (c - o) / o * 100, range = (h - l) / o * 100;
      const side = Math.abs(r) < GEN.neutral ? null : r > 0 ? 'short' : 'long';   // 漲→做空側有障礙；跌→做多側有障礙
      const I = Math.min(GEN.iCap, 1 - Math.exp(-Math.abs(r) / GEN.ref));
      const rI = 1 - Math.exp(-range / GEN.rangeRef);
      const vw = clamp(Math.log2(Math.max(v, 1e-9) / med) / 2, 0, 1);
      return { t, r, range, side, I, rI, vw };
    });
  }

  // 一根 K 線＋修復等級 → 障礙尺寸（都在自己的時間槽裡、置中）
  function shapeFor(st, slotIndex, level) {
    let h = GEN.hMin + (GEN.hMax - GEN.hMin) * st.I + 6 * st.rI;
    let w = GEN.wMin + 52 * Math.pow(st.I, 0.8) + 15 * st.vw;
    h = clamp(h, GEN.hMin, GEN.hMax); w = clamp(w, GEN.wMin, GEN.wMax);
    if (level > GEN.maxLevel) { h = GEN.safeH; w = GEN.safeW; }
    else if (level > 0) {
      const k = Math.pow(GEN.shrink, level);
      h = Math.max(GEN.safeH, h * k); w = Math.max(GEN.safeW, w * k);
    }
    h = Math.round(h); w = Math.round(w);
    const x0 = PHYS.startX + slotIndex * PHYS.slot;
    return { x: x0 + Math.round((PHYS.slot - w) / 2), w, h };
  }

  // ════════ 可通過性驗證 ════════
  // 狀態：在第 i 步站在地上、這段地面從第 seg[i] 步開始（越早＝能蓄越多力）。
  // 從地面第 r 步放開、按下在第 p 步（p ≥ seg[r]）：蓄力 min(36, r-p)。
  // 只接受「放開時間前後各 window 步都能過」的跳躍（人的手不會剛好準到 1/120 秒）。
  // 一次性驗證（測試、工具用）
  function solveSide(need, opts) { return makeSolver(need, opts).run(0); }

  // 可以「只重算後半段」的驗證器：修完一個障礙，只從它前面一小段重新搜尋（前面的結果不受影響）
  function makeSolver(need, opts) {
    const W = (opts && opts.window != null) ? opts.window : GEN.window;
    const T = trajectories(), CM = PHYS.chargeMax, A = MAX_AIR();
    const LEN = T.map(t => t.hs.length);   // 蓄力 c 的落地步數
    const n = END_I + 1;
    const INF = 1e9;
    const seg = new Int32Array(n + A + 4).fill(INF);
    const predR = new Int32Array(n + A + 4).fill(-1), predP = new Int32Array(n + A + 4).fill(-1);
    const memo = new Int32Array((n + 1) * (CM + 1)).fill(-2);   // -2 沒算、-1 撞到、≥0 落地那步
    const wallAfter = new Int32Array(n + 1);
    const margin = A + W + 4;   // 一個決定最多看到後面這麼遠
    // need 在 iOld 之後變了：清掉受影響的快取，回傳要從哪一步重跑
    function invalidate(iOld) {
      const k = Math.max(0, iOld - margin);
      memo.fill(-2, Math.max(0, k - margin) * (CM + 1));
      seg.fill(INF, k + 1); predR.fill(-1, k + 1); predP.fill(-1, k + 1);
      return Math.max(0, k - margin);
    }
    function run(from) {
      let nextWall = n + 1;
      for (let j = n; j >= 0; j--) { if (need[j] > 0) nextWall = j; wallAfter[j] = nextWall; }
      if (from === 0) { seg.fill(INF); seg[0] = 0; }
      return search(from);
    }
    const land = (r, c) => {
      const key = r * (CM + 1) + c;
      let v = memo[key];
      if (v !== -2) return v;
      const hs = T[c].hs;
      v = r + hs.length;
      for (let k = 0; k < hs.length; k++) {
        let j = r + 1 + k;
        if (need[j] <= 0) {                              // 空地直接跳到下一個障礙（高度不會小於 0）
          const w = wallAfter[Math.min(j, n)];
          if (w > r + hs.length) { if (r + hs.length >= END_I) v = END_I; break; }
          k = w - r - 1; j = w;
        }
        if (j >= END_I) { v = END_I; break; }            // 空中越過終點也算過關
        if (hs[k] < need[j]) { v = -1; break; }
      }
      if (v > END_I) v = END_I;
      memo[key] = v;
      return v;
    };
    function search(from) {
    let far = 0, goal = -1;
    for (let j = from; j < n; j++) {
      const g0 = seg[j];
      if (g0 >= INF) continue;
      far = j;
      if (j >= END_I) { goal = j; break; }
      if (need[j + 1] <= 0) { if (seg[j + 1] > g0) seg[j + 1] = g0; }
      const wall = wallAfter[j + 1];
      if (wall > n) continue;                     // 前面沒有障礙：一直跑就好
      if (wall - j > A + W + 2) continue;         // 牆還很遠：現在跳沒意義（跑過去能蓄更多力）
      if (wall - 1 - j < W) continue;             // 放開時間往後 W 步會撞牆
      // 按下時間 p：p 越早蓄越多；超過 36+W 步前按下都一樣（整個容錯區間都是滿蓄）
      // 容錯區間最早那次放開（j-W）也要飛得過牆：蓄力至少 cNeed
      const gap = wall - (j - W);
      let cNeed = 0;
      while (cNeed <= CM && LEN[cNeed] <= gap) cNeed++;
      if (cNeed > CM) continue;
      const pLo = Math.max(g0, j - CM - W), pHi = j - W - cNeed;
      for (let p = pLo; p <= pHi; p++) {
        let ok = true, L = -1;
        for (let d = -W; d <= W; d++) {
          const r = j + d;
          if (r < g0 || r < p) { ok = false; break; }
          const c = Math.min(CM, r - p);
          const l = land(r, c);
          if (l < 0 || l < wall || (l < END_I && need[l] > 0)) { ok = false; break; }   // 容錯區間內每一次都要越過這道牆
          if (d === 0) L = l;
        }
        if (!ok) continue;
        if (L <= j) continue;
        if (seg[L] > L) { seg[L] = L; predR[L] = j; predP[L] = p; }
        if (L >= END_I && goal < 0) { goal = L; }
      }
      if (goal >= 0) break;
    }
    if (goal < 0) return { ok: false, far };
    // 還原成功路線（witness）：每次跳躍的按下／放開時間
    const jumps = [];
    let G = seg[Math.min(goal, seg.length - 1)];
    if (goal >= END_I && predR[goal] >= 0 && seg[goal] === goal) G = goal;
    while (G > 0) {
      const r = predR[G], p = predP[G];
      if (r < 0) break;
      jumps.push([p, r]);
      G = seg[r];
    }
    jumps.reverse();
    return { ok: true, far: END_I, jumps };
    }
    return { run, invalidate };
  }

  // ── 簡單模式的驗證：可以站在障礙上，地面高度一直變，直接用 step() 搜尋 ──
  // 節點＝「剛站穩在某個高度」的狀態；每個節點試各種放開時間 × 蓄力，落點越遠的先試（深度優先、走過的不再走）。
  // 一樣只接受放開時間前後各 window 步都不會死的跳躍。
  function solveEasy(need, opts) {
    const W = (opts && opts.window != null) ? opts.window : GEN.window;
    const CH = [36, 30, 24, 18, 12, 6, 0];
    const seen = new Set(), segBest = new Map();
    const cp = s => Object.assign({}, s);
    let far = 0, sims = 0;
    const LIMIT = 6e6;   // 模擬步數上限（防止極端資料卡住瀏覽器）
    // 從 s0 開始：按 p 步按下、r 步放開（p<0＝不按），跑到下一次站穩／死／終點
    function sim(s0, p, r) {
      const s = cp(s0);
      let left = false;
      while (!s.dead && !s.done) {
        const ev = s.i === p && s.i === r ? { press: true, release: true } : s.i === p ? { press: true } : s.i === r ? { release: true } : null;
        step(s, ev, need); sims++;
        if (!s.ground) left = true;
        else if (left && (p < 0 || s.i > r)) break;
        if (sims > LIMIT) return null;
      }
      return s;
    }
    function dfs(s0, jumps) {
      if (sims > LIMIT) return null;
      const key = s0.i + ':' + Math.round(s0.h);
      if (seen.has(key)) return null;
      seen.add(key);
      if (s0.i > far) far = s0.i;
      // 不按鍵能在這塊地上站到第幾步；順便存每一步的狀態，之後從按下那一步直接開始模擬
      const snaps = [];
      const t = cp(s0);
      while (!t.dead && !t.done && t.ground) { snaps.push(cp(t)); step(t, null, need); sims++; }
      if (t.done) return jumps;
      const lastG = t.i - 1;
      // 同一塊地（同高度、同一個盡頭）已經從更早的落點試過＝這次只會更差
      const sk = lastG + ':' + Math.round(s0.h);
      if (segBest.has(sk) && segBest.get(sk) <= s0.i) return null;
      segBest.set(sk, s0.i);
      const from = (p) => (p >= s0.i && p - s0.i < snaps.length ? snaps[p - s0.i] : s0);
      // 依序試：越晚放開、蓄越滿的先試（通常飛最遠）；一找到能接下去的就不再試別的；最後才試「不跳、直接走下平台」
      const tried = new Set();
      const tryKid = (p, r) => {
        const e = p < 0 ? sim(snaps[snaps.length - 1] || s0, -1, -1) : sim(from(p), p, r);
        if (!e || e.dead) return null;
        const kk = e.i + ':' + Math.round(e.h);
        if (tried.has(kk) || seen.has(kk)) return null;
        if (p >= 0) {   // 容錯：放開時間 ±W 步都不能死
          for (let d = -W; d <= W; d++) {
            if (!d) continue;
            const rr = Math.max(s0.i, r + d), pp = Math.min(p, rr);
            const v = sim(from(pp), pp, rr);
            if (!v || v.dead) return null;
          }
        }
        tried.add(kk);
        const next = p >= 0 ? jumps.concat([[p, r]]) : jumps;
        if (e.done) return next;
        return dfs(e, next);
      };
      for (let r = lastG; r >= s0.i; r -= 2) {
        for (const c0 of CH) {
          const c = Math.min(c0, r - s0.i);
          if (c !== c0 && c0 !== CH[0]) continue;   // 地面不夠長：只試「從站穩那一步就按」一次
          const res = tryKid(r - c, r);
          if (res) return res;
          if (sims > LIMIT) return null;
        }
      }
      return tryKid(-1, -1);
    }
    const jumps = dfs(newState(true), []);
    return jumps ? { ok: true, jumps, sims } : { ok: false, far, sims };
  }

  // 用真正的遊戲物理照 witness 從頭跑到尾
  function replay(need, jumps, easy) {
    const s = newState(easy);
    const ev = new Map();
    for (const [p, r] of jumps) {
      if (p === r) ev.set(p, { press: true, release: true });
      else { ev.set(p, Object.assign(ev.get(p) || {}, { press: true })); ev.set(r, Object.assign(ev.get(r) || {}, { release: true })); }
    }
    while (!s.dead && !s.done && s.i < N_TICKS) step(s, ev.get(s.i) || null, need);
    return { ok: s.done && !s.dead, i: s.i, jumps: s.jumps };
  }

  // FNV-1a 32 位元（地圖雜湊，不是加密用）
  function fnv(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return ('0000000' + h.toString(16)).slice(-8);
  }

  // 一面的關卡：生成 → 驗證 → 卡住就修卡住那一帶 → 再驗證 → 回放
  function buildSide(stats, side, mode) {
    const slots = [];
    for (let i = 0; i < stats.length; i++) if (stats[i].side === side) slots.push(i);
    const level = new Map(slots.map(i => [i, mode === 'safe' ? GEN.maxLevel + 1 : 0]));
    let repairs = 0;
    const need = new Float32Array(N_TICKS + 200);
    const solver = makeSolver(need);
    let from = 0;
    for (let iter = 0; iter < 2000; iter++) {
      const obs = slots.map(i => Object.assign({ slot: i }, shapeFor(stats[i], i, level.get(i))));
      need.fill(0);
      for (const o of obs) addNeed(need, o);
      const res = solver.run(from);
      if (res.ok) {
        const rp = replay(need, res.jumps);
        if (!rp.ok) return { ok: false, reason: '回放失敗', obs, repairs };
        return { ok: true, obs, need, jumps: res.jumps, repairs };
      }
      // 卡在第 far 步：修前面那道牆＋前一個障礙（決定落地點的那個）
      const xFar = res.far * STEP;
      const ahead = obs.filter(o => o.x + o.w > xFar - PHYS.boxW).sort((a, b) => a.x - b.x)[0];
      const behind = obs.filter(o => o.x + o.w <= xFar).sort((a, b) => b.x - a.x)[0];
      let changed = false, iOld = Infinity;
      for (const o of [ahead, behind]) {
        if (!o) continue;
        const lv = level.get(o.slot);
        if (lv <= GEN.maxLevel) { level.set(o.slot, lv + 1); changed = true; iOld = Math.min(iOld, needRange(o)[0]); }
      }
      if (!changed) return { ok: false, reason: `第 ${ahead ? ahead.slot + 1 : '?'} 根 K 線附近修不過`, obs, repairs };
      from = solver.invalidate(iOld);
      repairs++;
    }
    return { ok: false, reason: '修復次數用完', repairs };
  }

  // 簡單模式（站得上 K 線）用同一張地圖，另外驗證一次；比較花時間，選了簡單模式才算，算完記在關卡裡
  function easySide(L, side) {
    const sd = L.sides[side];
    if (!sd) return null;
    if (!sd.easy) {
      const e = solveEasy(sd.need);
      const ok = e.ok && replay(sd.need, e.jumps, true).ok;
      sd.easy = { ok, witness: ok ? e.jumps : null };
    }
    return sd.easy;
  }
  // 整天的關卡（兩面都要過，同一個時間軸）
  function buildLevel(data) {
    const t0 = Date.now();
    const bad = validateCandles(data);
    if (bad) return { ok: false, error: bad };
    const stats = candleStats(data.candles);
    const out = { ok: true, date: data.date, timezone: data.timezone || 'Asia/Taipei', symbol: data.symbol || 'BTC/USDT',
      source: data.source || '', practice: !!data.practice, generatorVersion: GEN.version, physicsVersion: PHYS.version,
      stats, candles: data.candles, sides: {}, endX: END_X, startX: PHYS.startX, slotLength: PHYS.slot, validation: {} };
    for (const side of ['long', 'short']) {
      let r = buildSide(stats, side, 'normal');
      let mode = 'normal';
      if (!r.ok) { r = buildSide(stats, side, 'safe'); mode = 'safe'; }   // 保守映射：一樣照漲跌分側、一樣的時間槽
      out.sides[side] = r.ok ? { obstacles: r.obs, need: r.need, witness: r.jumps, repairs: r.repairs, mode } : null;
      out.validation[side] = r.ok;
      if (!r.ok) { out.ok = false; out.error = (side === 'long' ? '做多' : '做空') + '面驗證不過：' + r.reason; }
    }
    if (out.ok) {
      const flat = ['long', 'short'].map(s => out.sides[s].obstacles.map(o => [o.slot, o.x, o.w, o.h].join(',')).join(';')).join('|');
      out.hash = fnv([out.date, out.symbol, GEN.version, PHYS.version, flat].join('#'));
    }
    out.ms = Date.now() - t0;
    return out;
  }

  // 練習模式用的假行情（明確標示「不是真實行情」）：固定種子
  function practiceData(seed) {
    let s = seed >>> 0 || 1;
    const rnd = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
    const t0 = Date.UTC(2000, 0, 1) - 8 * 3600000;
    let p = 50000;
    const candles = [];
    for (let i = 0; i < N_SLOTS; i++) {
      const o = p, ch = (rnd() - 0.5) * 0.004 * o;
      const c = o + ch, h = Math.max(o, c) * (1 + rnd() * 0.001), l = Math.min(o, c) * (1 - rnd() * 0.001);
      candles.push([t0 + i * 300000, o, h, l, c, 50 + rnd() * 100]);
      p = c;
    }
    return { date: '2000-01-01', timezone: 'Asia/Taipei', symbol: 'BTC/USDT', source: '練習用假資料', practice: true, candles };
  }

  return { PHYS, GEN, STEP, END_X, END_I, N_SLOTS, N_TICKS, newState, step, cancel, buildNeed, trajectories,
    validateCandles, candleStats, shapeFor, solveSide, solveEasy, easySide, replay, COYOTE, INV, buildLevel, practiceData, fnv };
});
