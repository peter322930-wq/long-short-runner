const fs = require('fs'), path = require('path');
// 多空跑酷核心測試：node tests/test_core.js
// 真實資料（_data，Binance 公開 K 線）和合成資料（synthetic，明確標示不是真實行情）分開跑。
const C = require(path.join(__dirname, '..', 'core.js'));
let fail = 0;
const ok = (cond, msg) => { if (!cond) { fail++; console.log('  ✗', msg); } };

// ── 物理 ──
const T = C.trajectories();
const H = t => Math.max(...t.hs);
console.log('物理：最低跳', H(T[0]).toFixed(1), '最高跳', H(T[36]).toFixed(1), '滯空步數', T[0].hs.length, '～', T[36].hs.length,
  '最遠水平', (T[36].hs.length * C.STEP), 'units');
ok(H(T[36]) > 170 && H(T[36]) < 185, '最高跳約 180');
ok(H(T[0]) > 40 && H(T[0]) < 50, '最低跳約 45');
ok(H(T[18]) > H(T[0]) + 30 && H(T[36]) > H(T[18]) + 30, '短按和長按高度明顯不同');

// 蓄力上限：按住 2 秒＝滿蓄
{
  const need = new Float32Array(C.N_TICKS + 200);
  const s = C.newState();
  C.step(s, { press: true }, need);
  for (let k = 0; k < 240; k++) C.step(s, null, need);
  ok(s.charge === 36, '蓄力上限 36 步');
  C.step(s, { release: true }, need);
  ok(!s.ground && Math.abs(s.vh - (760 - 1600 / 120)) < 1e-9, '滿蓄起跳速度 760');
  // 空中不能再跳
  const j = s.jumps;
  C.step(s, { press: true }, need); C.step(s, { release: true }, need);
  ok(s.jumps === j, '空中不能二段跳');
  // 按住不放落地：不會自動連跳（緩衝外按的）
  const s2 = C.newState();
  C.step(s2, { press: true, release: true }, need);
  C.step(s2, { press: true }, need);   // 剛起跳就按住
  while (!s2.ground) C.step(s2, null, need);
  for (let k = 0; k < 120; k++) C.step(s2, null, need);
  ok(s2.jumps === 1 && s2.ground && s2.charge === 0, '按住落地不自動連跳');
  // 落地前 100 ms 內按住：落地開始蓄力
  const s3 = C.newState();
  C.step(s3, { press: true, release: true }, need);
  const air = T[0].hs.length;
  for (let k = 0; k < air - 6; k++) C.step(s3, null, need);
  C.step(s3, { press: true }, need);
  while (!s3.ground) C.step(s3, null, need);
  for (let k = 0; k < 10; k++) C.step(s3, null, need);
  ok(s3.armed && s3.charge === 10, '輸入緩衝：落地後開始蓄力');
  // 取消（失去焦點）清掉蓄力
  C.step(s3, { cancel: true }, need); C.step(s3, { release: true }, need);
  ok(s3.jumps === 1 && s3.charge === 0, '取消後放開不會跳');
}

// ── 簡單模式物理：站得上去、撞側邊才死、走出邊緣會掉、邊緣 6 步內還能跳 ──
{
  const need = new Float32Array(C.N_TICKS + 200);
  for (let i = 100; i <= 400; i++) need[i] = 30;
  const run = (easy, evs, until, nd) => { const s = C.newState(easy); while (!s.dead && !s.done && s.i < until) C.step(s, evs[s.i] || null, nd || need); return s; };
  ok(run(true, {}, 500).dead && run(true, {}, 500).i === 100, '簡單模式：不跳要撞側邊死在第 100 步');
  const jump = { 60: { press: true }, 72: { release: true } };
  const a = run(true, jump, 300);
  ok(!a.dead && a.ground && a.h === 30, '簡單模式：跳上去要站在 30 高的頂端');
  const b = run(true, jump, 470);
  ok(!b.dead && b.ground && b.h === 0, '簡單模式：走出邊緣要掉回地面');
  ok(run(false, jump, 300).dead, '一般模式：同樣的跳法要撞死（不能站上去）');
  const c1 = run(true, Object.assign({}, jump, { 396: { press: true }, 403: { release: true } }), 470);
  ok(c1.jumps === 2, '簡單模式：走出邊緣後 6 步內放開還能跳');
  const c2 = run(true, Object.assign({}, jump, { 396: { press: true }, 412: { release: true } }), 470);
  ok(c2.jumps === 1, '簡單模式：超過 6 步才放開不能跳');
  const zero = new Float32Array(C.N_TICKS + 200);
  const z = run(true, {}, 1e9, zero);
  ok(z.done && !z.dead, '簡單模式：沒障礙一直跑要到終點');
  console.log('簡單模式物理：檢查完');
}

// ── 3 顆心：撞到扣一顆、無敵 1 秒穿過去、卡在裡面會延長、扣完才爆倉；hearts=1 跟原本一樣 ──
{
  const mk = (ranges) => { const n = new Float32Array(C.N_TICKS + 200); for (const [a, b, h] of ranges) for (let i = a; i <= b; i++) n[i] = h; return n; };
  const run = (easy, hearts, nd, until) => { const s = C.newState(easy, hearts); while (!s.dead && !s.done && s.i < until) C.step(s, null, nd); return s; };
  const wide = mk([[100, 400, 30]]);
  const w1 = run(false, 1, wide, 500);
  ok(w1.dead && w1.i === 100, '一顆心＝原本：第 100 步就爆倉');
  const w3 = run(false, 3, wide, 500);
  ok(!w3.dead && w3.hp === 2 && w3.hits === 1, '3 顆心：長障礙只扣一顆（卡在裡面無敵會延長）');
  const three = mk([[100, 110, 40], [300, 310, 40], [500, 510, 40]]);
  const t3 = run(false, 3, three, 900);
  ok(t3.dead && t3.i === 500 && t3.hits === 2 && t3.hp === 0, '3 顆心：撞第三次才爆倉');
  const close = mk([[100, 110, 40], [150, 160, 40]]);
  const c2 = run(false, 2, close, 400);
  ok(!c2.dead && c2.hits === 1, '無敵 1 秒內再碰到障礙不扣心');
  const e3 = run(true, 3, wide, 500);
  ok(!e3.dead && e3.hits === 1 && e3.ground && e3.h === 0, '簡單模式 3 顆心：撞側邊扣一顆、穿過去回到地面');
  const e1 = run(true, 1, wide, 500);
  ok(e1.dead && e1.i === 100, '簡單模式一顆心：跟原本一樣');
  const z = run(false, 3, mk([]), 1e9);
  ok(z.done && z.hp === 3, '沒撞到：3 顆心全留著跑到終點');
  console.log('3 顆心：檢查完');
}

// ── 生成＋驗證 ──
function check(name, data, expectOk) {
  const t0 = Date.now();
  const L = C.buildLevel(data);
  const ms = Date.now() - t0;
  if (!L.ok) {
    console.log(`  ${name}：不能發布（${L.error}）${ms}ms`);
    ok(!expectOk, name + ' 應該要能發布');
    return L;
  }
  const st = L.stats;
  const up = st.filter(s => s.side === 'short').length, dn = st.filter(s => s.side === 'long').length;
  // 漲只在做空側、跌只在做多側、每個障礙在自己的時間槽裡
  for (const side of ['long', 'short']) {
    for (const o of L.sides[side].obstacles) {
      ok(st[o.slot].side === side, `${name} 障礙側別錯 ${side} slot ${o.slot}`);
      const x0 = C.PHYS.startX + o.slot * C.PHYS.slot;
      ok(o.x >= x0 && o.x + o.w <= x0 + C.PHYS.slot, `${name} 障礙跑出時間槽 ${o.slot}`);
    }
    const rp = C.replay(L.sides[side].need, L.sides[side].witness);
    ok(rp.ok, `${name} ${side} 回放沒到終點`);
  }
  ok(L.sides.long.obstacles.length === dn && L.sides.short.obstacles.length === up, name + ' 障礙數量對不上 K 線');
  // 同資料重算雜湊一樣
  const L2 = C.buildLevel(JSON.parse(JSON.stringify(data)));
  ok(L2.hash === L.hash, name + ' 重算雜湊不一樣');
  const hMax = s => Math.max(0, ...L.sides[s].obstacles.map(o => o.h));
  // 簡單模式：同一張地圖兩面都要找得到路線、回放到終點
  const te = Date.now(), ez = {};
  for (const side of ['long', 'short']) {
    const e = C.easySide(L, side);
    ok(e && e.ok, `${name} ${side} 簡單模式驗證不過`);
    ez[side] = e && e.ok ? e.witness.length : '✗';
  }
  const ems = Date.now() - te;
  console.log(`  ${name}：OK 雜湊 ${L.hash}｜漲 ${up} 跌 ${dn} 平 ${288 - up - dn}｜修復 做多 ${L.sides.long.repairs}（${L.sides.long.mode}）做空 ${L.sides.short.repairs}（${L.sides.short.mode}）｜最高 ${hMax('long')}/${hMax('short')}｜跳 ${L.sides.long.witness.length}/${L.sides.short.witness.length} 次｜${ms}ms｜簡單 跳 ${ez.long}/${ez.short} 次 ${ems}ms`);
  return L;
}

console.log('真實資料：');
const realDir = path.join(__dirname, '..', '_data');
for (const f of fs.readdirSync(realDir).filter(f => /^\d{4}-\d\d-\d\d\.json$/.test(f)).sort()) {
  check(f.slice(0, 10), JSON.parse(fs.readFileSync(path.join(realDir, f), 'utf8')), true);
}

console.log('合成資料（不是真實行情，只測極端情況）：');
const t0 = Date.UTC(2026, 0, 1) - 8 * 3600000;
const make = (name, fn) => {
  let p = 90000;
  const candles = [];
  for (let i = 0; i < 288; i++) { const o = p, c = o * (1 + fn(i) / 100); candles.push([t0 + i * 300000, o, Math.max(o, c) * 1.0005, Math.min(o, c) * 0.9995, c, i % 7 === 0 ? 900 : 100]); p = c; }
  return { date: '2026-01-01', timezone: 'Asia/Taipei', symbol: 'BTC/USDT', source: 'synthetic:' + name, candles };
};
check('極端大漲（每根 +1.5%）', make('pump', () => 1.5), true);
check('極端大跌（每根 -1.5%）', make('dump', () => -1.5), true);
check('連續單向上漲（+0.2%）', make('trend', () => 0.2), true);
check('快速交替（±0.8%）', make('alt', i => (i % 2 ? 0.8 : -0.8)), true);
check('平盤（0）', make('flat', () => 0), true);
check('亂數大波動', make('noise', i => Math.sin(i * 12.9898) * 43758.5453 % 1 * 1.2), true);
check('練習模式', C.practiceData(7), true);

// 壞資料不能過
const bad = JSON.parse(fs.readFileSync(path.join(realDir, '2026-12-26.json'), 'utf8'));
bad.candles.splice(100, 1);
ok(C.validateCandles(bad) !== null, '缺一根 K 線要被擋');
const bad2 = JSON.parse(fs.readFileSync(path.join(realDir, '2026-12-26.json'), 'utf8'));
bad2.candles[5][2] = bad2.candles[5][3] / 2;
ok(C.validateCandles(bad2) !== null, '高低價不合理要被擋');

console.log(fail ? `\n${fail} 項失敗` : '\n全部通過');
process.exit(fail ? 1 : 0);
