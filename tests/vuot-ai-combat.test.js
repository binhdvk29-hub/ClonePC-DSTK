import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..');

function loadVaCombatHarness({ actives, o, l, v, Y, room, enemies = [], mates = [], localStorageData = {} }) {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'inject', 'game-patcher.js'), 'utf8');
  const start = src.indexOf('function __vlmVuotAiMeta()');
  const end = src.indexOf('window.__VLM_VUOT_AI__ = {');
  const code = src.slice(start, end);
  let d0Calls = 0;
  let nowVal = 1_000_000;
  const store = new Map(Object.entries(localStorageData));

  const ctx = {
    window: { __VLM_VUOT_AI_CFG__: { autoAntiReflect: true, followLeader: true, potHpPct: 95 } },
    document: { getElementById: () => ({}) },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, val) => store.set(k, String(val)),
      removeItem: (k) => store.delete(k)
    },
    Date: { now: () => nowVal },
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    JSON,
    console,
    o,
    l: Object.assign({ enemies, P: { life: 1000, leech: 5, actives, main: actives.find((x) => x.id === o.main) || actives[0], basic: { id: 'basic', dps: 10, rad: 90, melee: true } }, life: 900, atkT: 0, tgtHitT: 0, moveTo: null }, l),
    v,
    Y,
    T: Object.fromEntries(actives.map((a) => [a.id, { id: a.id, n: a.n, req: a.req, form: a.form, childN: a.nMis || 1, wpn: a.wpn }])),
    E3: () => true,
    te: () => false,
    X0: (x, y) => [x, y],
    wt: () => true,
    D0: () => {
      d0Calls++;
      ctx.l.P.main = o.main === 'basic'
        ? ctx.l.P.basic
        : (ctx.l.P.actives.find((a) => a.id === o.main) || ctx.l.P.actives[0]);
      ctx.l.dirty = false;
    },
    Zn: () => {},
    $: () => {},
    __vlmClearOwnMoveTarget: () => {
      if (ctx.Y.__vlmAutoTarget) {
        ctx.Y.target = null;
        ctx.Y.tmp = false;
        ctx.Y.__vlmAutoTarget = false;
      }
    },
    __vlmSetAuthMoveTarget: (x, y) => {
      ctx.Y.target = { x: Math.round(x), y: Math.round(y) };
      ctx.Y.tmp = true;
      ctx.Y.__vlmAutoTarget = true;
    },
    vuotAi: {
      room: () => room,
      mates: () => mates
    }
  };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  return {
    ctx,
    getD0Calls: () => d0Calls,
    advanceMs: (ms) => { nowVal += ms; }
  };
}

test('Melee follow-leader (VĐ NKHN rad=90) never pulls behind leader when in combat range and clears after timeout', () => {
  const nkhn = { id: 368, n: 'Nhân Kiếm Hợp Nhất', req: 80, form: 1, nMis: 3, rad: 90, melee: true, dps: 500, wpn: true };
  const h = loadVaCombatHarness({
    actives: [nkhn],
    o: { fac: 8, name: 'CloneVD', main: 368, mainLock: true, rot: false, sk: { 368: 20 } },
    l: { life: 900 },
    v: { x: 180, y: 0 },
    Y: { target: { x: 50, y: 0 }, tmp: true, __vlmAutoTarget: true },
    room: { phase: 'active', stage: 12, mode: 'normal', leader: false, members: [{ name: 'Leader', leader: true }, { name: 'CloneVD', leader: false }] },
    mates: [{ n: 'Leader · Võ Đang', x: 0, y: 0, dead: false }],
    enemies: [{ x: 220, y: 0, dead: false }]
  });

  // Inside 260px of leader with enemies present -> must clear Y.target/Y.tmp immediately!
  h.ctx.__vlmVuotAiCombatStep(0.05);
  assert.equal(h.ctx.Y.tmp, false);
  assert.equal(h.ctx.Y.target, null);

  // Far (> 260px) from leader -> moves toward leader, then auto-clears after 1.2s timeout
  h.ctx.v.x = 400;
  h.ctx.v.y = 0;
  h.ctx.__vlmVuotAiCombatStep(0.05);
  assert.equal(h.ctx.Y.tmp, true);
  assert.equal(h.ctx.Y.target.x, 0);
  h.advanceMs(1250);
  h.ctx.__vlmVuotAiCombatStep(0.05);
  assert.equal(h.ctx.Y.tmp, false);
  assert.equal(h.ctx.Y.target, null);
});

test('Stage 27 switches immediately with D0() to 1x, falls back to 3x when no 1x, recovers null bestSingleReflect, and restores on Stage 28', () => {
  const nkhn = { id: 368, n: 'Nhân Kiếm Hợp Nhất', req: 80, form: 1, nMis: 3, rad: 90, melee: true, dps: 500, wpn: true };
  const s155 = { id: 155, n: 'Thương Hải Minh Nguyệt', req: 10, form: 1, nMis: 1, rad: 480, melee: false, dps: 120, wpn: true };
  const s158 = { id: 158, n: 'Kiếm Phi Kinh Thiên', req: 30, form: 6, nMis: 1, rad: 400, melee: false, dps: 220, wpn: true };

  // Case A: has 155 (1x) -> picks 155 (Number) and calls D0() in SAME frame
  const h1 = loadVaCombatHarness({
    actives: [nkhn, s155, s158],
    o: { fac: 8, name: 'VD1', main: 368, mainLock: true, rot: true, sk: { 368: 20, 155: 1, 158: 1 } },
    l: { life: 900 },
    v: { x: 0, y: 0 },
    Y: {},
    room: { phase: 'active', stage: 27, mode: 'reflect', leader: true, members: [{ name: 'VD1', leader: true }] },
    enemies: [{ x: 100, y: 0, dead: false }]
  });
  h1.ctx.__vlmVuotAiCombatStep(0.05);
  assert.equal(h1.ctx.o.main, 155);
  assert.equal(h1.ctx.l.P.main.id, 155);
  assert.equal(h1.getD0Calls(), 1);
  assert.equal(h1.ctx.l.__vlmVaReflectInfo.tier, '1x');

  // Stage 28 restores origMain (368)
  h1.ctx.vuotAi.room = () => ({ phase: 'active', stage: 28, mode: 'normal', leader: true, members: [{ name: 'VD1', leader: true }] });
  h1.ctx.__vlmVuotAiCombatStep(0.05);
  assert.equal(h1.ctx.o.main, 368);

  // Case B: NO 1x, only 3x (158) -> picks 158 instead of "basic"
  const h2 = loadVaCombatHarness({
    actives: [nkhn, s158],
    o: { fac: 8, name: 'VD2', main: 368, mainLock: false, rot: true, sk: { 368: 20, 158: 1 } },
    l: { life: 900 },
    v: { x: 0, y: 0 },
    Y: {},
    room: { phase: 'active', stage: 27, mode: 'reflect', leader: true, members: [{ name: 'VD2', leader: true }] },
    enemies: [{ x: 100, y: 0, dead: false }]
  });
  h2.ctx.__vlmVuotAiCombatStep(0.05);
  assert.equal(h2.ctx.o.main, 158);
  assert.equal(h2.ctx.l.__vlmVaReflectInfo.tier, '3x');

  // Case C: restored localStorage with reflectSwitched=true, bestSingleReflect=null -> recomputes and enforces 155
  const h3 = loadVaCombatHarness({
    actives: [nkhn, s155],
    o: { fac: 8, name: 'VD3', main: 368, mainLock: false, rot: true, sk: { 368: 20, 155: 1 } },
    l: { life: 900 },
    v: { x: 0, y: 0 },
    Y: {},
    room: { phase: 'active', stage: 27, mode: 'reflect', leader: true, members: [{ name: 'VD3', leader: true }] },
    localStorageData: {
      vlm_va_orig_v1_0_VD3: JSON.stringify({ origMain: 368, origMainLock: true, origRot: true, reflectSwitched: true })
    }
  });
  h3.ctx.__vlmVuotAiCombatStep(0.05);
  assert.equal(h3.ctx.o.main, 155);
  assert.equal(h3.ctx.l.P.main.id, 155);
});

test('Stage 27 anti-freeze releases vaHold after 1.5s and does not throttle atkT while walking', () => {
  const s155 = { id: 155, n: 'Thương Hải Minh Nguyệt', req: 10, form: 1, nMis: 1, rad: 480, melee: false, dps: 120, wpn: true };
  const h = loadVaCombatHarness({
    actives: [s155],
    o: { fac: 8, name: 'VD4', main: 155, mainLock: true, rot: false, sk: { 155: 1 } },
    l: { life: 250, atkT: 0.05, moveTo: { x: 200, y: 0 } },
    v: { x: 0, y: 0 },
    Y: {},
    room: { phase: 'active', stage: 27, mode: 'reflect', leader: true, members: [{ name: 'VD4', leader: true }] },
    enemies: [{ x: 60, y: 0, dead: false }]
  });

  // HP = 25% -> enters vaHold
  h.ctx.__vlmVuotAiCombatStep(0.05);
  assert.equal(h.ctx.l.__vlmVaState.vaHold, true);

  // HP hovers at 38% (below releaseAt 45%) for 1.55s -> MUST force release so character attacks & leeches!
  h.ctx.l.life = 380;
  h.advanceMs(1550);
  h.ctx.__vlmVuotAiCombatStep(0.05);
  assert.equal(h.ctx.l.__vlmVaState.vaHold, false);
  assert.equal(h.ctx.Y.tmp, false);

  // Walking (l.moveTo != null) with tgtHitT unchanged -> atkT must NOT be inflated!
  h.ctx.l.atkT = 0.05;
  h.ctx.__vlmVuotAiCombatStep(0.05);
  assert.equal(h.ctx.l.atkT, 0.05);
});

test('formatShortAction displays LC (never LT) when farming after hitting tower limit or cooldown', () => {
  const uiSrc = fs.readFileSync(path.join(ROOT, 'src', 'ui', 'app.js'), 'utf8');
  const start = uiSrc.indexOf('function formatShortAction(');
  const end = uiSrc.indexOf('function isPairDone(');
  const ctx = { state: {} };
  vm.createContext(ctx);
  vm.runInContext(uiSrc.slice(start, end), ctx);

  const fn = ctx.formatShortAction;
  assert.equal(fn('Đang Luyện công (Map thông minh · Lv.133) · Đủ 830/500t Tháp', {}, {}), 'LC · Map thông minh · Lv.133');
  assert.equal(fn('Đang Luyện công (Sa Mạc 3) · Nghỉ Tháp 8p', {}, {}), 'LC · Sa Mạc 3');
  assert.equal(fn('✓ Đủ 500/500t Tháp · đang chuyển Luyện công...', {}, {}), 'LC');
  assert.equal(fn('Đang Leo Tháp (Né vòng: RANGED)', {}, {}), 'LT');
});

test('evalTowerDailyLimit honors server 500-floor cap even after alternating re-login (startFloor === curBestFl)', () => {
  const apSrc = fs.readFileSync(path.join(ROOT, 'src', 'inject', 'autopilot-template.js'), 'utf8');
  const start = apSrc.indexOf('function evalTowerDailyLimit(');
  const end = apSrc.indexOf('// ==================== AUTOPILOT v622 ACTIONS ====================');
  const store = new Map();
  const vnDayKey = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
  const ctx = {
    Date,
    Math,
    Number,
    String,
    Boolean,
    JSON,
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, val) => store.set(k, String(val))
    }
  };
  vm.createContext(ctx);
  vm.runInContext(apSrc.slice(start, end), ctx);

  // Fresh login: startFloor === curBestFl (local delta = 0), but server cap flag persisted in ConfigStore/ap!
  const r = ctx.evalTowerDailyLimit(
    { name: 'AltHero', towerBest: 5000, towerCurFloor: 5001, towerDailyCapped: false, towerDailyCapCount: 0 },
    { afterDailyMode: 'tower', towerDailyLimit: 500, towerAfterLimitMode: 'farm', _towerServerCappedDate: vnDayKey, _towerServerCapCount: 500 }
  );
  assert.equal(r.serverCapped, true);
  assert.equal(r.reached, true);
  assert.equal(r.todayCount, 500);
});
