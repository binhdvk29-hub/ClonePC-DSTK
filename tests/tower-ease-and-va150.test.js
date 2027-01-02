import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function extractTowerEaseBridge(src) {
  const start = src.indexOf('window.__VLM_TOWER_EASE__ = {');
  const end = src.indexOf('\nwindow.__VLM_VUOT_AI__ = {', start);
  assert.ok(start > 0 && end > start, '__VLM_TOWER_EASE__ bridge bounds not found');
  return src.slice(start, end);
}

test('__VLM_TOWER_EASE__ buys only when tokens=0, !boughtToday, knb>=50; blocks use inTower/easeActive; always calls towerEase.load(true)', async () => {
  const gp = fs.readFileSync(path.join(ROOT, 'src', 'inject', 'game-patcher.js'), 'utf8');
  const code = extractTowerEaseBridge(gp);

  let loadCalls = [];
  let buyCalls = 0;
  let useCalls = 0;
  const state = { tokens: 0, boughtToday: false, usedToday: false, kim: 50, floors: 500, paidToday: 0, paidLimit: 500, ease: null, next: { from: 5001, to: 5500 } };
  const lsMap = new Map();
  const ctx = {
    window: {
      localGameAuth: { user: { id: 'u1' } },
      localGameStorage: { generation: 1, frozen: false },
      crypto: { randomUUID: () => 'req-1' }
    },
    localStorage: {
      getItem: (k) => lsMap.has(k) ? lsMap.get(k) : null,
      setItem: (k, v) => lsMap.set(k, String(v))
    },
    o: { characterId: 'c1', knb: 30, stat: { towerBest: 5000 } },
    l: { tower: false },
    m0: 0,
    localRewardBusy: false,
    localRewardPending: () => false,
    towerEase: {
      load: async (force) => { loadCalls.push(Boolean(force)); return { ...state }; }
    },
    localRewardAction: async (url, payload) => {
      assert.equal(url, '/api/tower-ease/buy');
      buyCalls++;
      state.boughtToday = true;
      state.tokens += 1;
      ctx.o.knb -= 50;
      return { ok: true };
    },
    localTradeApi: async (url, init) => {
      assert.equal(url, '/api/tower-ease/use');
      useCalls++;
      state.usedToday = true;
      state.tokens -= 1;
      state.ease = { from: 5001, to: 5500 };
      return { ok: true, from: 5001, to: 5500, floors: 500 };
    },
    Date, Math, Number, String, Boolean, JSON, setTimeout
  };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  const bridge = ctx.window.__VLM_TOWER_EASE__;

  // 0. Paid cap exhausted -> buy & use refused, server cap synced
  state.paidToday = 500;
  let r = await bridge.buy();
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'paid_cap_reached');
  assert.equal(buyCalls, 0);
  assert.equal(ctx.window.__VLM_TOWER_DAILY_CAPPED__.count, 500);
  state.tokens = 1;
  r = await bridge.use();
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'paid_cap_reached');
  assert.equal(useCalls, 0);
  state.paidToday = 0;
  state.tokens = 0;
  delete ctx.window.__VLM_TOWER_DAILY_CAPPED__;

  // 0b. ignorePaidCap allows buy/use when paidToday >= paidLimit; localGameStorage.pending > 0 does not block
  state.paidToday = 500;
  ctx.o.knb = 100;
  ctx.window.localGameStorage.pending = 2;
  r = await bridge.buy({ ignorePaidCap: true });
  assert.equal(r.ok, true);
  r = await bridge.use({ ignorePaidCap: true });
  assert.equal(r.ok, true);
  state.paidToday = 0;
  state.tokens = 0;
  state.boughtToday = false;
  state.usedToday = false;
  state.ease = null;
  ctx.window.localGameStorage.pending = 0;
  ctx.o.knb = 20;
  buyCalls = 0;
  useCalls = 0;
  delete ctx.window.__VLM_TOWER_DAILY_CAPPED__;

  // 1. Insufficient KNB -> buy refused
  r = await bridge.buy();
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'insufficient_knb');
  assert.equal(buyCalls, 0);

  // 2. Enough KNB outside town -> buy succeeds directly at KTC without town detour and calls load(true)
  ctx.o.knb = 100;
  loadCalls = [];
  r = await bridge.buy();
  assert.equal(r.ok, true);
  assert.equal(buyCalls, 1);
  assert.equal(state.tokens, 1);
  assert.ok(loadCalls.includes(true), 'buy must refresh towerEase.load(true)');

  // 3. Cannot use while inTower
  ctx.l.tower = true;
  r = await bridge.use();
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'in_tower');
  assert.equal(useCalls, 0);

  // 4. Cannot overwrite active ease when towerBest < ease.to
  ctx.l.tower = false;
  state.ease = { from: 4000, to: 6000 };
  r = await bridge.use();
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'ease_active');
  assert.equal(useCalls, 0);

  // 5. Cleared ease -> use succeeds and calls load(true)
  state.ease = null;
  loadCalls = [];
  r = await bridge.use();
  assert.equal(r.ok, true);
  assert.equal(r.from, 5001);
  assert.equal(r.to, 5500);
  assert.equal(r.floors, 500);
  assert.equal(useCalls, 1);
  assert.ok(loadCalls.includes(true), 'use must refresh towerEase.load(true)');
});

test('Stage 27 reflectSkillMode 150x & Hook B live towerDailyCapNotice work in Clone PC', () => {
  const gp = fs.readFileSync(path.join(ROOT, 'src', 'inject', 'game-patcher.js'), 'utf8');
  assert.ok(gp.includes('__VLM_TOWER_EASE__'), 'ClonePC missing __VLM_TOWER_EASE__');
  assert.ok(gp.includes('1055, 1056') && gp.includes('best150'), 'ClonePC missing 150x skill detection');
  assert.ok(gp.includes('"150x"'), 'ClonePC missing 150x mode selection');
  assert.ok(gp.includes('var towerDailyCapNotice = function (outcome) {'), 'ClonePC missing Hook B towerDailyCapNotice anchor');
  assert.ok(gp.includes('__VLM_TOWER_EASE_DONE__'), 'ClonePC missing ease-done notice capture');
});

test('Per-member Stage 27 reflectSkillMode normalizes and syncs per account', async () => {
  const { normalizeVuotAiSettings } = await import('../src/config/store.js');
  const norm = normalizeVuotAiSettings({
    reflectSkillMode: '1x',
    memberReflectSkillModes: { a1: '150x', a2: '3x', a3: 'invalid', '': '1x' }
  });
  assert.deepEqual(norm.memberReflectSkillModes, { a1: '150x', a2: '3x' });

  const { Coordinator } = await import('../src/core/coordinator.js');
  const sent = [];
  const fakeThis = {
    _getVuotAiHandle: () => ({
      evaluate: async (expr) => { sent.push(expr); return { ok: true }; }
    })
  };
  await Coordinator.prototype._syncVuotAiCfg.call(fakeThis, {}, norm, 'a1');
  await Coordinator.prototype._syncVuotAiCfg.call(fakeThis, {}, norm, 'a3');
  assert.ok(sent[0].includes('"reflectSkillMode":"150x"'));
  assert.ok(sent[1].includes('"reflectSkillMode":"1x"'));
});
