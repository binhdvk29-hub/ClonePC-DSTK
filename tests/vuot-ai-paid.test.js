import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { Coordinator } from '../src/core/coordinator.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadVaBridge(sandboxOverrides = {}) {
  const gpSrc = fs.readFileSync(path.join(ROOT, 'src', 'inject', 'game-patcher.js'), 'utf8');
  const start = gpSrc.indexOf('window.__VLM_VUOT_AI__ = {');
  const end = gpSrc.indexOf('  claimXp: async function ()');
  assert.ok(start > 0 && end > start, 'window.__VLM_VUOT_AI__ block must exist');
  const code = gpSrc.slice(start, end) + '\n};\n';
  const ctx = {
    window: { __VLM_VA_HOLD_UNTIL__: 0 },
    document: { getElementById: () => null },
    Date, Boolean, String, Number, Object, Array, JSON, Math, Promise, setTimeout, URLSearchParams,
    __vlmVuotAiMeta: () => ({ inVa: false, inLobby: false, vaPreparing: false, room: null, stage: 0, mode: '' }),
    __vlmRestoreVuotAiState: () => false,
    ...sandboxOverrides
  };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  return ctx.window.__VLM_VUOT_AI__;
}

test('PC and Android patchers use bare IIFE localRewardAction/localTradePost/localTradeApi and cache version bumped', () => {
  const pcGp = fs.readFileSync(path.join(ROOT, 'src', 'inject', 'game-patcher.js'), 'utf8');
  const andGp = fs.readFileSync('D:\\Clier Võ Lâm Idle\\Clone P-A ĐSTK\\Android\\app\\src\\main\\java\\com\\volam\\cloneandroid\\inject\\GamePatcher.kt', 'utf8');
  for (const [label, src] of [['PC', pcGp], ['Android', andGp]]) {
    assert.ok(src.includes('const rwFn = typeof localRewardAction === "function"'), `${label} must resolve bare localRewardAction`);
    assert.ok(src.includes('const trFn = typeof localTradePost === "function"'), `${label} must resolve bare localTradePost`);
    assert.ok(src.includes('if (typeof localTradeApi === "function")'), `${label} must resolve bare localTradeApi`);
    assert.ok(src.includes('_waitTownAndIdle: async function'), `${label} must include _waitTownAndIdle`);
    assert.ok(src.includes('INSUFFICIENT_KNB') && src.includes('NO_PAID_RUNS'), `${label} must report INSUFFICIENT_KNB and NO_PAID_RUNS`);
  }
  assert.ok(andGp.includes('PATCHER_CACHE_VER = "p63"'), 'Android GamePatcher must bump cache version to p63');
  assert.ok(!pcGp.includes('Q().stat.knb'), 'PC GamePatcher must not read nonexistent Q().stat.knb');
  assert.ok(!andGp.includes('Q().stat.knb'), 'Android GamePatcher must not read nonexistent Q().stat.knb');
});

test('__VLM_VUOT_AI__.getSnapshot reads real o.knb even when Q().stat exists without knb', async () => {
  const bridge = loadVaBridge({
    Q: () => ({ stat: { ktc: 5, towerBest: 500 } }),
    o: { knb: 500, gold: 10000000, lvl: 130, inv: [], characterId: 'c1' },
    l: { town: true, life: 1000, maxLife: 1000 },
    m0: 0
  });
  const snap = await bridge.getSnapshot();
  assert.equal(snap.ok, true);
  assert.equal(snap.knb, 500);
});

test('__VLM_VUOT_AI__._post returns ok:false when bare localRewardAction swallows error and returns undefined', async () => {
  const calls = [];
  const rwFn = async (url, payload) => {
    calls.push({ url, payload });
    rwFn.lastError = 'Không đủ Kim Nguyên Bảo';
    return undefined;
  };
  rwFn.lastError = '';
  const bridge = loadVaBridge({
    localRewardAction: rwFn,
    localRewardBusy: false,
    l: { town: true, tower: false, dg: null },
    o: { characterId: 'c1' },
    m0: 0
  });
  bridge.refreshNative = async () => ({ ok: true });
  const res = await bridge._post('/api/vuot-ai/open', { private: true, pay: true }, true);
  assert.equal(calls.length, 1);
  assert.equal(res.ok, false);
  assert.ok(res.error.includes('Không đủ Kim Nguyên Bảo'));
});

test('__VLM_VUOT_AI__.openRoom/joinRoom sync free-first, block NO_PAID_RUNS and INSUFFICIENT_KNB, and pay via localRewardAction', async () => {
  const calls = [];
  let snap = { ok: true, freeLeft: 1, paidLeft: 2, knb: 50 };
  const bridge = loadVaBridge();
  bridge.getSnapshot = async () => snap;
  bridge._post = async (url, body, useReward) => {
    calls.push({ url, body, useReward });
    return { ok: true, code: '123456' };
  };

  // Free left > 0 -> uses free first without spending Kim
  const rFree = await bridge.openRoom(true, true);
  assert.equal(rFree.ok, true);
  assert.equal(rFree.usedPay, false);
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), { url: '/api/vuot-ai/open', body: { private: true }, useReward: false });

  // Free exhausted, paid exhausted -> NO_PAID_RUNS
  snap = { ok: true, freeLeft: 0, paidLeft: 0, knb: 500 };
  const rNoPaid = await bridge.openRoom(true, true);
  assert.equal(rNoPaid.ok, false);
  assert.equal(rNoPaid.code, 'NO_PAID_RUNS');

  // Free exhausted, KNB < 100 -> INSUFFICIENT_KNB
  snap = { ok: true, freeLeft: 0, paidLeft: 2, knb: 60 };
  const rLowKnb = await bridge.joinRoom('123456', true);
  assert.equal(rLowKnb.ok, false);
  assert.equal(rLowKnb.code, 'INSUFFICIENT_KNB');
  assert.ok(rLowKnb.error.includes('60/100'));

  // Free exhausted, paid left > 0, KNB >= 100 -> calls _post with pay:true & useReward:true
  snap = { ok: true, freeLeft: 0, paidLeft: 2, knb: 150 };
  const rPaid = await bridge.joinRoom('123456', true);
  assert.equal(rPaid.ok, true);
  assert.equal(rPaid.usedPay, true);
  assert.deepEqual(JSON.parse(JSON.stringify(calls[1])), { url: '/api/vuot-ai/join', body: { code: '123456', pay: true }, useReward: true });
});

test('checkVuotAiPreflight respects manual override for paidBlockedTodayDate and reports low KNB on auto runs', () => {
  const vnNow = Date.UTC(2026, 11, 28, 8, 0, 0); // 15:00 VN (outside Boss HK)
  const c = Object.create(Coordinator.prototype);
  c.store = {
    getSettings: () => ({
      vuotAi: {
        leaderAccountId: 'a1',
        memberAccountIds: ['a1'],
        paidRequireClear29: true,
        paidBlockedTodayDate: '2026-12-28'
      }
    }),
    getAccount: (id) => ({ id, username: id, charName: 'Hero1', enabled: true }),
    listAccounts: () => [{ id: 'a1', username: 'a1', charName: 'Hero1', enabled: true }]
  };
  c.workers = new Map([['a1', { status: 'RUNNING', gold: 1000, knb: 40, telemetry: {} }]]);

  const pfAuto = c.checkVuotAiPreflight({ pay: true, manual: false, nowMs: vnNow });
  assert.equal(pfAuto.ok, false);
  assert.ok(pfAuto.issues.some((x) => x.includes('khóa lượt mua')));
  assert.ok(pfAuto.issues.some((x) => x.includes('thiếu KNB')));

  const pfManual = c.checkVuotAiPreflight({ pay: true, manual: true, nowMs: vnNow });
  assert.equal(pfManual.ok, true);
});

test('prepareVuotAiRoom(pay=true, manual=true) checks live KNB and reports exact lacking account names', async () => {
  const c = Object.create(Coordinator.prototype);
  const logs = [];
  c.store = {
    getSettings: () => ({
      vuotAi: { leaderAccountId: 'a1', memberAccountIds: ['a1', 'a2'], paidRequireClear29: true, paidBlockedTodayDate: '2026-12-28' }
    }),
    getAccount: (id) => ({ id, username: id, charName: id === 'a1' ? 'AccDu' : 'AccThieu', enabled: true })
  };
  c.workers = new Map([
    ['a1', { status: 'RUNNING', gold: 1000, knb: 0, telemetry: {} }],
    ['a2', { status: 'RUNNING', gold: 1000, knb: 200, telemetry: {} }]
  ]);
  c.vuotAiState = { running: false, phase: 'idle' };
  c._vuotAiJoinErrors = new Map();
  c._log = (_id, msg) => logs.push(msg);
  c._emitState = () => {};
  c._syncVuotAiCfg = async () => {};
  c.checkVuotAiPreflight = () => ({ ok: true, issues: [], leaderId: 'a1', memberIds: ['a1', 'a2'] });
  c._evalVuotAi = async (id, expr) => {
    if (expr.includes('getSnapshot')) {
      return id === 'a1'
        ? { ok: true, inTower: false, inDungeon: false, freeLeft: 0, paidLeft: 2, knb: 300 }
        : { ok: true, inTower: false, inDungeon: false, freeLeft: 0, paidLeft: 2, knb: 45 };
    }
    return { ok: true };
  };

  const r = await c.prepareVuotAiRoom({ pay: true, manual: true });
  assert.equal(r.ok, false);
  assert.ok(r.error.includes('AccThieu (45/100 Kim)'));
  assert.ok(c._vuotAiJoinErrors.get('a2').includes('45/100'));
  assert.equal(c.workers.get('a1').knb, 300);
  assert.equal(c.workers.get('a2').knb, 45);
  assert.ok(logs.some((m) => m.includes('AccThieu')));
});

test('PC and Android UI unify free/paid VA buttons into single auto-confirm flow', () => {
  const pcUi = fs.readFileSync(path.join(ROOT, 'src', 'ui', 'app.js'), 'utf8');
  const andUi = fs.readFileSync('D:\\Clier Võ Lâm Idle\\Clone P-A ĐSTK\\Android\\app\\src\\main\\assets\\ui\\app.js', 'utf8');
  for (const [label, src] of [['PC', pcUi], ['Android', andUi]]) {
    assert.ok(!src.includes('id="vaBtnPreparePaid"'), `${label} must remove separate vaBtnPreparePaid`);
    assert.ok(!src.includes('id="vaBtnRecallPaid"'), `${label} must remove separate vaBtnRecallPaid`);
    assert.ok(!src.includes('id="vaBtnJoinCodePaid"'), `${label} must remove separate vaBtnJoinCodePaid`);
    assert.ok(src.includes("api('/api/vuotai/prepare', 'POST', { pay: true })"), `${label} prepare must auto-confirm paid`);
    assert.ok(src.includes("api('/api/vuotai/recall', 'POST', { pay: true })"), `${label} recall must auto-confirm paid`);
    assert.ok(src.includes("api('/api/vuotai/join-code', 'POST', { code, pay: true })"), `${label} join-code must auto-confirm paid`);
  }
});
