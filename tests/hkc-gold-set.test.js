import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {
  DEFAULT_EXCHANGE_GOLD_SETS,
  normalizeSellSharedGoldSets,
  normalizeExchangeGoldSets,
  defaultAutoConfig
} from '../src/config/store.js';
import { patchGameScriptSource } from '../src/inject/game-patcher.js';

const ROOT = path.resolve(import.meta.dirname, '..');

test('store.js defaults and normalizers for HKC exchange & auto-sell', () => {
  const def = defaultAutoConfig('CLONE');
  assert.equal(def.autoExchangeGoldSets, true);
  assert.deepEqual(def.exchangeGoldSets, ['kim_phong', 'thien_hoang', 'dinh_quoc']);
  assert.deepEqual(def.sellSharedGoldSets, []);
  assert.deepEqual(DEFAULT_EXCHANGE_GOLD_SETS, ['kim_phong', 'thien_hoang', 'dinh_quoc']);

  assert.deepEqual(normalizeSellSharedGoldSets(['kim_phong', 'invalid', 'nhu_tinh', 'kim_phong']), ['kim_phong', 'nhu_tinh']);
  assert.deepEqual(normalizeExchangeGoldSets(['an_bang', 'hong_anh', 'dong_sat', 'an_bang']), ['an_bang', 'dong_sat']);
  assert.deepEqual(normalizeExchangeGoldSets(undefined, true), ['kim_phong', 'thien_hoang', 'dinh_quoc']);
  assert.deepEqual(normalizeExchangeGoldSets([], false), []);
});

test('game-patcher.js patches lootSharedGoldSellable and towerDailyCapped hooks cleanly', () => {
  const mockGame = [
    'var lootSharedGoldSellable = item =>',
    '  WA().autoSellSharedGold === true && autoLootEquipment(item) && !lootAlwaysProtected(item) &&',
    '  autoLootCommonGold(item) && [32,33,35,36,37,38].includes(item.set.grp);',
    'var towerDailyCapNotice = function (outcome) {',
    '  if (!outcome || !Array.isArray(outcome.messages)) return;',
    '};'
  ].join('\n');
  const out = patchGameScriptSource(mockGame);
  assert.match(out, /var __vlmShouldKeepGoldSetPiece = function/);
  assert.match(out, /!__vlmShouldKeepGoldSetPiece\(item\)/);
  assert.match(out, /window\.__VLM_TOWER_DAILY_CAPPED__/);
  assert.match(out, /window\.__VLM_TOWER_EASE_DONE__/);
  const gpSrc = fs.readFileSync(path.join(ROOT, 'src', 'inject', 'game-patcher.js'), 'utf8');
  assert.match(gpSrc, /sellSharedGoldByGroups: async function/);
  assert.match(gpSrc, /exchangeGoldSets: async function/);
  assert.match(gpSrc, /setGoldSetProtectKeys: function/);
  assert.doesNotMatch(gpSrc, /await Promise\.allSettled\(Array\.from\(localEquipmentJobs\.values\(\)\)\)/);
});

test('sellSharedGoldByGroups keeps 1st valid piece of protected sets and sells duplicates + Nhu Tinh, never locked/enhanced', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'inject', 'game-patcher.js'), 'utf8');
  const start = src.indexOf('window.__VLM_GAME_ACTIONS__ = {');
  const end = src.indexOf('exitTowerForWb: function () {', start);
  const snippet = src.slice(start, end) + '};';

  const inv = [
    { uid: 1, equipmentId: 'e1', n: 'Kim Phong A', set: { kind: 'gold', grp: 36 }, enh: 0, lock: false },
    { uid: 2, equipmentId: 'e2', n: 'Kim Phong A', set: { kind: 'gold', grp: 36 }, enh: 0, lock: false }, // duplicate -> SELL
    { uid: 3, equipmentId: 'e3', n: 'Kim Phong B', set: { kind: 'gold', grp: 36 }, enh: 1, lock: false }, // enhanced -> NEVER sell
    { uid: 4, equipmentId: 'e4', n: 'Kim Phong C', set: { kind: 'gold', grp: 36 }, enh: 0, lock: true },  // locked -> NEVER sell
    { uid: 5, equipmentId: 'e5', n: 'Nhu Tinh A', set: { kind: 'gold', grp: 38 }, enh: 0, lock: false }   // non-exchange -> SELL
  ];
  let soldIds = [];
  const goldSets = [
    { key: 'kimphong', n: 'Kim Phong', grp: 36, kim: 20 },
    { key: 'thienhoang', n: 'Thiên Hoàng', grp: 35, kim: 30 },
    { key: 'dinhquoc', n: 'Định Quốc', grp: 33, kim: 30 },
    { key: 'dongsat', n: 'Động Sát', grp: 30, kim: 35 },
    { key: 'anbang', n: 'An Bang', grp: 34, kim: 50 }
  ];
  const ctx = {
    window: {},
    console,
    o: { fac: 'wd', inv, knb: 0 },
    GOLD_SET_EXCHANGE: goldSets,
    GOLD_SET_EXCHANGE_DAILY: 10,
    goldSetOf: (it) => goldSets.find((s) => s.grp === it?.set?.grp) || null,
    goldSetPieces: (s) => s.key === 'kimphong' ? [{ n: 'Kim Phong A' }, { n: 'Kim Phong B' }] : [],
    goldSetRefusal: (it) => it.lock ? 'locked' : (it.enh > 0 ? 'enh' : ''),
    goldSetCheck: (items) => items.length === 2 ? { set: goldSets[0], error: '' } : { set: null, error: 'missing' },
    lootAlwaysProtected: () => false,
    autoLootEquipment: () => true,
    autoLootCommonGold: () => true,
    localEquipmentAuthority: () => true,
    localEquipmentRun: async (_name, fn) => fn(),
    localEquipmentSell: async (items) => { soldIds = items.map((x) => x.uid); return { n: items.length, gold: items.length * 5000 }; },
    localEquipmentJobs: new Set(),
    localRewardBusy: false,
    localRewardPending: () => null,
    localEquipmentCommand: async (_op, _args, fn) => fn(),
    goldSetExchange: (items) => {
      for (const it of items) inv.splice(inv.indexOf(it), 1);
      return { ok: true, kim: 20 };
    },
    mA: () => true // Must NOT block selling when explicitly checked!
  };
  vm.createContext(ctx);
  vm.runInContext(snippet, ctx);

  // Even with 10/10 daily cap, keep 1st valid Kim Phong A & sell only duplicate #2 and Nhu Tinh #5
  const dayNow = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
  ctx.window.__VLM_GOLD_SET_QUOTA__ = { used: 10, daily: 10, day: dayNow, slot: '', at: Date.now() };
  const exCapped = await ctx.window.__VLM_GAME_ACTIONS__.exchangeGoldSets(['kim_phong']);
  assert.equal(exCapped.capped, true);
  assert.equal(exCapped.exchanged, 0);

  const sellRes = await ctx.window.__VLM_GAME_ACTIONS__.sellSharedGoldByGroups([36, 38], ['kim_phong']);
  assert.equal(sellRes.ok, true);
  assert.deepEqual(soldIds, [2, 5]);
  assert.equal(sellRes.kept, 1);

  // Complete Kim Phong set with fresh quota -> exchanges cleanly
  ctx.window.__VLM_GOLD_SET_QUOTA__ = { used: 0, daily: 10, day: dayNow, slot: '', at: Date.now() };
  inv.push({ uid: 6, equipmentId: 'e6', n: 'Kim Phong B', set: { kind: 'gold', grp: 36 }, enh: 0, lock: false });
  const exOk = await ctx.window.__VLM_GAME_ACTIONS__.exchangeGoldSets(['kim_phong']);
  assert.equal(exOk.exchanged, 1);
  assert.equal(exOk.kim, 20);
  assert.equal(exOk.used, 1);
  assert.equal(ctx.o.knb, 20);
});

test('autoCloseIdleSec defaults to 300s, supports 0=off, and exchangeGoldSets auto-unlocks only complete sets', async () => {
  const def = defaultAutoConfig('CLONE');
  assert.equal(def.autoCloseIdleSec, 300);

  const tplSrc = fs.readFileSync(path.join(ROOT, 'src', 'inject', 'autopilot-template.js'), 'utf8');
  assert.match(tplSrc, /autoCloseIdleSec:\s*300/);
  assert.doesNotMatch(tplSrc, /autoCloseIdleSec:\s*12\b/);
  assert.match(tplSrc, /Number\.isFinite\(rawIdle\)/);

  const appSrc = fs.readFileSync(path.join(ROOT, 'src', 'ui', 'app.js'), 'utf8');
  assert.match(appSrc, /id="aAutoCloseIdle"/);
  assert.match(appSrc, /id="aAutoCloseIdleSec"/);

  const socksSrc = fs.readFileSync(path.join(ROOT, 'src', 'core', 'socks5-bridge.js'), 'utf8');
  assert.match(socksSrc, /upstreamSock\.setTimeout\(0\);/);
  assert.match(socksSrc, /clientSock\.setTimeout\(0\);/);

  // Test exchangeGoldSets auto-unlock: incomplete set must NOT unlock; complete set with locked piece unlocks & exchanges
  const src = fs.readFileSync(path.join(ROOT, 'src', 'inject', 'game-patcher.js'), 'utf8');
  const start = src.indexOf('window.__VLM_GAME_ACTIONS__ = {');
  const end = src.indexOf('exitTowerForWb: function () {', start);
  const snippet = src.slice(start, end) + '};';

  const goldSets = [
    { key: 'kimphong', n: 'Kim Phong', grp: 36, kim: 20 },
    { key: 'thienhoang', n: 'Thiên Hoàng', grp: 35, kim: 30 }
  ];
  const inv = [
    { uid: 10, equipmentId: 'e10', n: 'Kim Phong A', set: { kind: 'gold', grp: 36 }, enh: 0, lock: true },
    { uid: 11, equipmentId: 'e11', n: 'Thiên Hoàng A', set: { kind: 'gold', grp: 35 }, enh: 0, lock: true }
  ];
  const unlockCalls = [];
  const ctx = {
    window: {},
    console,
    setTimeout,
    o: { fac: 'wd', inv, eq: {}, knb: 0 },
    GOLD_SET_EXCHANGE: goldSets,
    GOLD_SET_EXCHANGE_DAILY: 10,
    goldSetOf: (it) => goldSets.find((s) => s.grp === it?.set?.grp) || null,
    goldSetPieces: (s) => s.key === 'kimphong'
      ? [{ n: 'Kim Phong A' }, { n: 'Kim Phong B' }]
      : [{ n: 'Thiên Hoàng A' }, { n: 'Thiên Hoàng B' }],
    goldSetRefusal: (it) => it.lock ? 'đang khóa' : (it.enh > 0 ? 'đã cường hóa' : ''),
    goldSetCheck: (items) => items.length === 2 ? { set: goldSets.find((s) => s.grp === items[0].set.grp), error: '' } : { set: null, error: 'missing' },
    Y2: () => false,
    localEquipmentAuthority: () => true,
    localEquipmentManaged: () => true,
    localEquipmentAction: async (action, item, payload) => {
      if (action === 'lock') {
        unlockCalls.push({ uid: item.uid, locked: payload.locked });
        item.lock = Boolean(payload.locked);
        return { ok: true };
      }
      return { ok: false };
    },
    localEquipmentJobs: new Set(),
    localRewardBusy: false,
    localRewardPending: () => null,
    localEquipmentCommand: async (_op, _args, fn) => fn(),
    goldSetExchange: (items) => {
      for (const it of items) inv.splice(inv.indexOf(it), 1);
      return { ok: true, kim: 20 };
    }
  };
  vm.createContext(ctx);
  vm.runInContext(snippet, ctx);

  const dayNow = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
  ctx.window.__VLM_GOLD_SET_QUOTA__ = { used: 0, daily: 10, day: dayNow, slot: '', at: Date.now() };

  // Incomplete sets -> must NOT unlock any locked item
  const resIncomplete = await ctx.window.__VLM_GAME_ACTIONS__.exchangeGoldSets(['kim_phong', 'thien_hoang']);
  assert.equal(resIncomplete.exchanged, 0);
  assert.equal(unlockCalls.length, 0);
  assert.equal(inv[0].lock, true);
  assert.equal(inv[1].lock, true);

  // Add missing piece for Kim Phong -> unlocks Kim Phong A ONLY (not Thiên Hoàng A) and exchanges
  inv.push({ uid: 12, equipmentId: 'e12', n: 'Kim Phong B', set: { kind: 'gold', grp: 36 }, enh: 0, lock: false });
  const resComplete = await ctx.window.__VLM_GAME_ACTIONS__.exchangeGoldSets(['kim_phong', 'thien_hoang']);
  assert.equal(resComplete.exchanged, 1);
  assert.equal(resComplete.unlocked, 1);
  assert.equal(resComplete.kim, 20);
  assert.deepEqual(unlockCalls, [{ uid: 10, locked: false }]);
  assert.equal(inv.find((x) => x.uid === 11).lock, true);
});
