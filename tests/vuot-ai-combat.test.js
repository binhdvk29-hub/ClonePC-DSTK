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

test('Stage 27 live-character strategy: VĐK Lolololo picks 158 (3x) with high leech, drops to 155 <45%, blocks companion', () => {
  const s155 = { id: 155, n: 'Thương Hải Minh Nguyệt', req: 10, form: 1, nMis: 1, rad: 480, melee: false, tot: 700, dps: 1000, rate: 1.4, wpn: true };
  const s158 = { id: 158, n: 'Kiếm Phi Kinh Thiên', req: 30, form: 6, nMis: 1, rad: 400, melee: false, tot: 2100, dps: 3000, rate: 1.4, wpn: true };
  const s368 = { id: 368, n: 'Nhân Kiếm Hợp Nhất', req: 80, form: 1, nMis: 3, rad: 90, melee: true, tot: 4000, dps: 6000, rate: 1.5, wpn: true, ev: true };
  const h = loadVaCombatHarness({
    actives: [s368, s158, s155],
    o: { fac: 8, name: 'Lolololo', main: 368, mainLock: true, rot: false, sk: { 368: 20, 158: 12, 155: 1 } },
    l: { life: 2273, maxLife: 2273, petPos: { t: 0 }, P: { life: 2273, leech: 14, lifeRecoveryPct: 0, actives: [s368, s158, s155], main: s368 } },
    v: { x: 0, y: 0 },
    Y: {},
    room: { phase: 'active', stage: 27, mode: 'reflect', leader: true, members: [{ name: 'Lolololo', leader: true }] },
    enemies: [{ x: 100, y: 0, dead: false }, { x: 140, y: 10, dead: false }]
  });
  h.ctx.__vlmVuotAiCombatStep(0.05);
  assert.equal(h.ctx.o.main, 158, 'Lolololo with 14% leech & 2100 hit dmg must pick 158 (3x)');
  assert.equal(h.ctx.window.__VLM_VA_BLOCK_COMPANION__, true);
  assert.ok(h.ctx.l.petPos.t >= 0.8);
  assert.equal(h.ctx.l.__vlmVaState.vaHold, false);

  // Full lifesteal breakeven (>85%): HP at 25% must NOT freeze in vaHold!
  h.ctx.l.life = Math.round(2273 * 0.25);
  h.ctx.__vlmVuotAiCombatStep(0.05);
  assert.equal(h.ctx.o.main, 155, 'HP <45% drops from 158 burst back to 155 safe');
  assert.equal(h.ctx.window.__VLM_VA_BLOCK_COMPANION__, true);

  // Stage 28 restores 368 & re-enables companion
  h.ctx.vuotAi.room = () => ({ phase: 'active', stage: 28, mode: 'normal', leader: true, members: [{ name: 'Lolololo', leader: true }] });
  h.ctx.__vlmVuotAiCombatStep(0.05);
  assert.equal(h.ctx.o.main, 368);
  assert.equal(h.ctx.window.__VLM_VA_BLOCK_COMPANION__, false);
});

test('Stage 27 VĐ Khí dynamically toggles 164 (<=6 mobs in 96px, HP>=90%, 360ms gap) <-> 153 (>=7 mobs or HP<85%)', () => {
  const s153 = { id: 153, n: 'Nộ Lôi Chỉ', req: 10, form: 1, nMis: 1, rad: 400, melee: false, tot: 400, dps: 500, rate: 1.2 };
  const s164 = { id: 164, n: 'Bác Cấp Nhi Phục', req: 30, form: 6, nMis: 1, rad: 470, melee: false, tot: 1200, dps: 1500, rate: 1.2, geo: { k: 'spot', r: 96 } };
  const s365 = { id: 365, n: 'Thiên Địa Vô Cực', req: 80, form: 6, nMis: 1, rad: 470, melee: false, tot: 3000, dps: 5000, rate: 1.2, geo: { k: 'spot', r: 150 } };
  const mobs4 = [0, 1, 2, 3].map((i) => ({ x: 100 + i * 10, y: 0, dead: false }));
  const mobs8 = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({ x: 100 + i * 8, y: 0, dead: false }));
  const h = loadVaCombatHarness({
    actives: [s365, s164, s153],
    o: { fac: 8, name: '3KEV30', main: 365, mainLock: true, rot: false, sk: { 365: 20, 164: 14, 153: 1 } },
    l: { life: 2805, maxLife: 2805, tgtHitT: 0, atkT: 0, potCd: { life: 0 }, P: { life: 2805, leech: 0, actives: [s365, s164, s153], main: s365 } },
    v: { x: 0, y: 0 },
    Y: {},
    room: { phase: 'active', stage: 27, mode: 'reflect', leader: true, members: [{ name: '3KEV30', leader: true }] },
    enemies: mobs4
  });

  // 4 mobs in 96px + 100% HP -> picks 164 (3x) with 0.36s post-hit gap matching Cửu Chuyển 0.3s CD
  h.ctx.__vlmVuotAiCombatStep(0.05);
  assert.equal(h.ctx.o.main, 164);
  h.ctx.l.tgtHitT = 1.0;
  h.ctx.l.moveTo = null;
  h.ctx.__vlmVuotAiCombatStep(0.05);
  assert.ok(h.ctx.l.atkT >= 0.36, '164 gap must be >= 0.36s for Cửu Chuyển 0.3s CD');

  // 8 mobs in 96px -> instantly switches back to 153 (1x)
  h.ctx.l.enemies = mobs8;
  h.ctx.__vlmVuotAiCombatStep(0.05);
  assert.equal(h.ctx.o.main, 153);

  // 4 mobs but HP 80% -> stays on 153 (1x)
  h.ctx.l.enemies = mobs4;
  h.ctx.l.life = Math.round(2805 * 0.80);
  h.ctx.__vlmVuotAiCombatStep(0.05);
  assert.equal(h.ctx.o.main, 153);
});

test('Stuck-skill self-heal restores 3KEV30 (153 Lv.1 -> 365) and Cay1 (basic + auraOff[69] -> 353 + on)', () => {
  const s153 = { id: 153, req: 10, dps: 400 };
  const s365 = { id: 365, req: 80, dps: 5000 };
  const h1 = loadVaCombatHarness({
    actives: [s365, s153],
    o: { fac: 8, name: '3KEV30', main: 153, mainLock: false, rot: false, sk: { 153: 1, 365: 20 }, auraOff: {} },
    l: { life: 2805, maxLife: 2805, P: { life: 2805, actives: [s365, s153], main: s153 } },
    v: { x: 0, y: 0 },
    Y: {},
    room: null
  });
  assert.equal(h1.ctx.__vlmRestoreVuotAiState(true), true);
  assert.equal(h1.ctx.o.main, 365);

  const s353 = { id: 353, req: 80, dps: 4500 };
  const h2 = loadVaCombatHarness({
    actives: [s353],
    o: { fac: 'wudu', name: 'Cay1', main: 'basic', mainLock: false, rot: false, sk: { 69: 20, 353: 20 }, auraOff: { 69: true } },
    l: { life: 3924, maxLife: 3924, P: { life: 3924, actives: [s353] } },
    v: { x: 0, y: 0 },
    Y: {},
    room: null
  });
  assert.equal(h2.ctx.__vlmRestoreVuotAiState(true), true);
  assert.equal(h2.ctx.o.main, 353);
  assert.equal(h2.ctx.o.auraOff[69], false);
});

test('window.__VLM_VUOT_AI__.getSnapshot reports hasStrongLeech=true for VĐK 368/158 via P.actives', () => {
  const gpSrc = fs.readFileSync(path.join(ROOT, 'src', 'inject', 'game-patcher.js'), 'utf8');
  assert.ok(gpSrc.includes('const pAct = (typeof l !== "undefined" && l && l.P && Array.isArray(l.P.actives))'));
  assert.ok(gpSrc.includes('hasStrongLeech: Boolean(isWpnSkill && leechVal >= 3)'));
  assert.ok(gpSrc.includes('!window.__VLM_VA_BLOCK_COMPANION__'));
});

test('__VLM_VA_HOLD_UNTIL__ persists across combat frames while preparing (!inVa && !inLobby) and clears on clearHold()', () => {
  const gpSrc = fs.readFileSync(path.join(ROOT, 'src', 'inject', 'game-patcher.js'), 'utf8');
  const start = gpSrc.indexOf('function __vlmVuotAiMeta()');
  const bridgeEnd = gpSrc.indexOf('  claimXp: async function ()');
  const code = gpSrc.slice(start, bridgeEnd) + '\n};\n';
  const nowVal = 1_000_000;
  const ctx = {
    window: { __VLM_VUOT_AI_CFG__: { autoAntiReflect: true, followLeader: true, potHpPct: 95 }, __VLM_VA_HOLD_UNTIL__: 0 },
    document: { getElementById: () => null },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    Date: { now: () => nowVal },
    Math, Number, String, Boolean, Array, Object, Set, JSON, console,
    o: { fac: 8, name: 'Leader', main: 368, sk: { 368: 20 } },
    l: { town: false, tower: false, dg: null, enemies: [] },
    vuotAi: { room: () => null, mates: () => [] }
  };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);

  ctx.window.__VLM_VUOT_AI__.leaveInstances();
  assert.equal(ctx.window.__VLM_VA_HOLD_UNTIL__, nowVal + 180000);
  // Combat tick before lobby is created must NOT wipe hold!
  ctx.__vlmVuotAiCombatStep(0.05);
  assert.equal(ctx.window.__VLM_VA_HOLD_UNTIL__, nowVal + 180000);
  assert.equal(ctx.__vlmVuotAiMeta().vaPreparing, true);
  // Explicit clearHold() resets it to 0
  ctx.window.__VLM_VUOT_AI__.clearHold();
  assert.equal(ctx.window.__VLM_VA_HOLD_UNTIL__, 0);
  assert.equal(ctx.__vlmVuotAiMeta().vaPreparing, false);
});

test('openRoom/joinRoom match game.js payload (omit pay when false, send pay:true when paid)', async () => {
  const gpSrc = fs.readFileSync(path.join(ROOT, 'src', 'inject', 'game-patcher.js'), 'utf8');
  const start = gpSrc.indexOf('window.__VLM_VUOT_AI__ = {');
  const end = gpSrc.indexOf('  claimXp: async function ()');
  const code = gpSrc.slice(start, end) + '\n};\n';
  const calls = [];
  const ctx = {
    window: { __VLM_VA_HOLD_UNTIL__: 0 },
    Date, Boolean, String, Number, Object, Array, JSON, Math,
    __vlmVuotAiMeta: () => ({ inVa: false, inLobby: false, vaPreparing: false }),
    __vlmRestoreVuotAiState: () => false
  };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  ctx.window.__VLM_VUOT_AI__._post = async (url, body, useReward) => {
    calls.push({ url, body, useReward });
    return { ok: true };
  };
  await ctx.window.__VLM_VUOT_AI__.openRoom(true, false);
  await ctx.window.__VLM_VUOT_AI__.openRoom(true, true);
  await ctx.window.__VLM_VUOT_AI__.joinRoom('123456', false);
  await ctx.window.__VLM_VUOT_AI__.joinRoom('654321', true);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    { url: '/api/vuot-ai/open', body: { private: true }, useReward: false },
    { url: '/api/vuot-ai/open', body: { private: true, pay: true }, useReward: true },
    { url: '/api/vuot-ai/join', body: { code: '123456' }, useReward: false },
    { url: '/api/vuot-ai/join', body: { code: '654321', pay: true }, useReward: true }
  ]);
});

test('Stage 27 picks grounded 1x/3x skill (never basic) and dismounts when l.mounted=true with autoRide on', () => {
  const nkhn = { id: 368, n: 'Nhân Kiếm Hợp Nhất', req: 80, form: 1, nMis: 3, rad: 90, melee: true, dps: 500, wpn: true };
  const s155 = { id: 155, n: 'Thương Hải Minh Nguyệt', req: 10, form: 1, nMis: 1, rad: 480, melee: false, dps: 120, wpn: true };
  const s158 = { id: 158, n: 'Kiếm Phi Kinh Thiên', req: 30, form: 6, nMis: 1, rad: 400, melee: false, dps: 220, wpn: true };
  const kaCalls = [];
  const h = loadVaCombatHarness({
    actives: [nkhn, s155, s158],
    o: { fac: 8, name: 'VDMount', main: 368, mainLock: true, rot: false, autoRide: true, sk: { 368: 20, 155: 1, 158: 1 } },
    l: { life: 900, mounted: true, rideCd: 0.5 },
    v: { x: 0, y: 0 },
    Y: {},
    room: { phase: 'active', stage: 27, mode: 'reflect', leader: true, members: [{ name: 'VDMount', leader: true }] },
    enemies: [{ x: 100, y: 0, dead: false }]
  });
  h.ctx.E3 = (meta, mnt) => !(mnt && [155, 158, 368].includes(Number(meta?.id)));
  h.ctx.S3 = () => true;
  h.ctx.Ka = (want, silent) => {
    kaCalls.push([want, silent]);
    h.ctx.l.mounted = Boolean(want);
    return true;
  };
  h.ctx.__vlmVuotAiCombatStep(0.05);
  assert.notEqual(h.ctx.o.main, 'basic', 'must not fall back to basic when mounted with autoRide enabled');
  assert.ok([155, 158].includes(h.ctx.o.main), 'must pick grounded 1x/3x skill');
  assert.equal(h.ctx.l.mounted, false, 'must proactively dismount for grounded Stage 27 skill');
  assert.deepEqual(kaCalls, [[false, true]]);
});

test('Stage 27 JUST_RESTORED 15s guard blocks server snapshot overwrite back to 158/155 and fixes low origMain', () => {
  const nkhn = { id: 368, n: 'Nhân Kiếm Hợp Nhất', req: 80, form: 1, nMis: 3, rad: 90, melee: true, dps: 500, wpn: true };
  const s158 = { id: 158, n: 'Kiếm Phi Kinh Thiên', req: 30, form: 6, nMis: 1, rad: 400, melee: false, dps: 220, wpn: true };
  const h = loadVaCombatHarness({
    actives: [nkhn, s158],
    o: { fac: 8, name: 'VDRestore', main: 158, mainLock: true, rot: false, sk: { 368: 20, 158: 10 } },
    l: { life: 900 },
    v: { x: 0, y: 0 },
    Y: {},
    room: { phase: 'active', stage: 27, mode: 'reflect', leader: true, members: [{ name: 'VDRestore', leader: true }] },
    enemies: [{ x: 100, y: 0, dead: false }]
  });
  h.ctx.__vlmVuotAiCombatStep(0.05);
  assert.equal(h.ctx.o.main, 158);
  assert.equal(h.ctx.l.__vlmVaState.origMain, 368, 'must normalize low 158 origMain to high-tier 368');
  // Exit VA -> restores 368 and sets JUST_RESTORED
  h.ctx.vuotAi.room = () => null;
  h.ctx.document.getElementById = () => null;
  h.ctx.__vlmVuotAiCombatStep(0.05);
  assert.equal(h.ctx.o.main, 368);
  // Simulate server snapshot overwriting o.main back to 158 within 15s window
  h.ctx.o.main = 158;
  h.advanceMs(3000);
  h.ctx.__vlmVuotAiCombatStep(0.05);
  assert.equal(h.ctx.o.main, 368, 'JUST_RESTORED must re-apply 368');
});

test('__VLM_TOWN_RUNNER__ nests without ping-pong, exits Tower, waits townReady, and confirms return to Tower', async () => {
  const gpSrc = fs.readFileSync(path.join(ROOT, 'src', 'inject', 'game-patcher.js'), 'utf8');
  const gaStart = gpSrc.indexOf('window.__VLM_TOWN_RUNNER__ = {');
  const gaEnd = gpSrc.indexOf('window.__VLM_EXTRAS__ = {');
  const code = gpSrc.slice(gaStart, gaEnd);
  const events = [];
  const ctx = {
    window: { __VLM_TOWER_DAILY_CAPPED__: false },
    Date, Math, Number, String, Boolean, Array, Object, Set, JSON, Promise, setTimeout,
    o: { mode: 'tower' },
    l: { town: false, tower: true, tpCd: 0 },
    rg: (m) => { events.push('rg:' + m); ctx.l.town = false; ctx.l.tower = (m === 'tower'); },
    en: () => { events.push('en'); ctx.l.town = false; },
    __vlmVuotAiMeta: () => ({ vaPreparing: false })
  };
  ctx.window.__VLM_GAME_ACTIONS__ = {
    isTownOnlyActive: () => true,
    isTownReady: () => ctx.l.town,
    ensureInTownReady: async () => { events.push('goTown'); ctx.o.mode = 'farm'; ctx.l.tower = false; ctx.l.town = true; return { ok: true, ready: true }; },
    leaveTown: () => { events.push('leaveTown'); ctx.l.town = false; return { ok: true }; }
  };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  await ctx.window.__VLM_TOWN_RUNNER__.run(async () => {
    events.push('outer');
    await ctx.window.__VLM_TOWN_RUNNER__.run(async () => {
      events.push('inner');
    });
    assert.equal(ctx.l.town, true, 'inner run must NOT leave town early');
  });
  assert.deepEqual(events, ['goTown', 'outer', 'inner', 'leaveTown', 'rg:tower']);
  assert.equal(ctx.l.town, false);
  assert.equal(ctx.l.tower, true);
});

test('game-patcher blocks ph(A)/A2() during World Boss HK/VA & restores autoMap in confirmReturn', () => {
  const gpSrc = fs.readFileSync(path.join(ROOT, 'src', 'inject', 'game-patcher.js'), 'utf8');
  assert.ok(gpSrc.includes('wbTowerGuard'), 'missing wbTowerGuard in game-patcher.js');
  assert.ok(gpSrc.includes('disarmTowerMode: function ()'), 'missing disarmTowerMode');
  assert.ok(gpSrc.includes('__VLM_GOLD_SET_FAIL_CD__'), 'missing __VLM_GOLD_SET_FAIL_CD__');
  assert.ok(gpSrc.includes('__VLM_SAVED_AUTO_MAP__'), 'missing __VLM_SAVED_AUTO_MAP__');
  assert.ok(gpSrc.includes('finishAndExitArena: async function ()'), 'missing finishAndExitArena');
  assert.ok(gpSrc.includes('đã nhận thưởng lần đầu đủ'), 'missing mid-climb tower cap detection');

  const apSrc = fs.readFileSync(path.join(ROOT, 'src', 'inject', 'autopilot-template.js'), 'utf8');
  assert.ok(apSrc.includes('isStaleStopped'), 'missing isStaleStopped reward blocker check');
  assert.ok(apSrc.includes('if (inActiveBoss) {'), 'missing inActiveBoss early return guard');
  assert.ok(apSrc.includes('vnMins >= 21 * 60 + 58 && vnMins <= 22 * 60 + 35'), 'missing 22:00 boss window');
  assert.ok(apSrc.includes('!__townRunnerBusy && (!state.townTrip || !state.townTrip.active)'), 'watchdog must respect __townRunnerBusy');
});

test('VA team selection UI patches live status without wiping checkboxes and auto-saves on change', () => {
  const uiSrc = fs.readFileSync(path.join(ROOT, 'src', 'ui', 'app.js'), 'utf8');
  assert.ok(uiSrc.includes('function patchVuotAiLiveOnly(body)'), 'missing patchVuotAiLiveOnly');
  assert.ok(uiSrc.includes('patchVuotAiLiveOnly(body);\n        return;'), 'renderActiveTab must patch live status without wiping DOM');
  assert.ok(uiSrc.includes('vaBtnSelectAll') && uiSrc.includes('vaBtnSelectOnline') && uiSrc.includes('vaBtnSelectNone'), 'missing quick select buttons');
  assert.ok(uiSrc.includes("body.querySelectorAll('.va-member-chk').forEach((chk) =>"), 'missing checkbox change auto-save listener');
  assert.ok(uiSrc.includes("state.settings = { ...(state.settings || {}), vuotAi:"), 'saveVa must update local state.settings immediately');
});

test('__VLM_EXTRAS__.claimAllMail claims unclaimed mails & buildMainClaimMailScript prefers live m0 slot', async () => {
  const gpSrc = fs.readFileSync(path.join(ROOT, 'src', 'inject', 'game-patcher.js'), 'utf8');
  const mStart = gpSrc.indexOf('  claimMail: async function (mailId) {');
  const mEnd = gpSrc.indexOf('  sendMail: async function (payload) {');
  const objCode = 'const extras = {\n' + gpSrc.slice(mStart, mEnd) + '};\nextras;';
  const claimedIds = [];
  const ctx = {
    m0: 2,
    localStorage: { getItem: () => '0' },
    Date, Math, Number, String, Boolean, Array, Object, Set, JSON, encodeURIComponent,
    localTradeApi: async (url) => {
      assert.ok(url.includes('slot=2'), 'claimAllMail must prefer live m0 slot=2');
      return { inbox: { messages: [{ id: 'm1', claimed: false }, { id: 'm2', claimed: true }, { id: 'm3' }] } };
    }
  };
  vm.createContext(ctx);
  const extras = vm.runInContext(objCode, ctx);
  extras.runMailMutation = async (url) => {
    claimedIds.push(url);
    return url.includes('m3') ? { ok: false, error: 'bag_full' } : { ok: true };
  };
  extras.stashNewHorses = async () => ({ ok: true });
  const res = await extras.claimAllMail();
  assert.equal(res.claimed, 1);
  assert.equal(res.failed, 1);
  assert.deepEqual(Array.from(res.errors), ['bag_full']);
  assert.equal(claimedIds.length, 2);

  const tm = await import('../src/inject/transfer-mail-market.js');
  const script = tm.buildMainClaimMailScript({ humanize: false, maxPerCall: 5 });
  assert.ok(script.includes("typeof m0 === 'number' && m0 >= 0"));
  assert.ok(script.includes('errors: errors'));
});
