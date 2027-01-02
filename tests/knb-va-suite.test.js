import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

import { ConfigStore, normalizeVuotAiSettings } from '../src/config/store.js';
import { computeGoldRebalanceNeed, pickGoldSetShareTransfers } from '../src/core/coordinator.js';
import { patchGameScriptSource } from '../src/inject/game-patcher.js';

test('normalizeVuotAiSettings persists autoUnlockAndFunnel, funnelChestsToMain and chestMaxExpPctPerDay', () => {
  const def = normalizeVuotAiSettings({});
  assert.equal(def.autoUnlockAndFunnel, true);
  assert.equal(def.funnelChestsToMain, true);
  assert.equal(def.chestMaxExpPctPerDay, 95);

  const custom = normalizeVuotAiSettings({ autoUnlockAndFunnel: false, funnelChestsToMain: false, chestMaxExpPctPerDay: 140 });
  assert.equal(custom.autoUnlockAndFunnel, false);
  assert.equal(custom.funnelChestsToMain, false);
  assert.equal(custom.chestMaxExpPctPerDay, 100);

  const zero = normalizeVuotAiSettings({ chestMaxExpPctPerDay: 0 });
  assert.equal(zero.chestMaxExpPctPerDay, 0);
});

test('computeGoldRebalanceNeed prioritizes incomplete 1000 KNB daily quota', () => {
  const incomplete = computeGoldRebalanceNeed({ goldVan: 3000, knbBoughtToday: 200, knbDailyLimit: 1000, minKeepVan: 12000, targetTopupVan: 18000 });
  assert.equal(incomplete.needGold, true);
  assert.equal(incomplete.knbRem, 800);
  assert.equal(incomplete.knbNeedVan, 10000);
  assert.equal(incomplete.shortfallVan, 15000);

  const done = computeGoldRebalanceNeed({ goldVan: 15000, knbBoughtToday: 1000, knbDailyLimit: 1000, minKeepVan: 12000, targetTopupVan: 18000 });
  assert.equal(done.needGold, false);
  assert.equal(done.knbRem, 0);
});

test('pickGoldSetShareTransfers assembles complete An Bang set across accounts and protects already-complete sets', () => {
  const mkPiece = (uid, pieceName) => ({
    uid,
    equipmentId: `eq-${uid}`,
    setKey: 'anbang',
    setId: 'an_bang',
    setName: 'An Bang',
    pieceName,
    kim: 50,
    totalPieces: 4
  });

  const snaps = [
    {
      accountId: 'main',
      username: 'main1',
      charName: 'MainHero',
      role: 'MAIN',
      used: 2,
      daily: 10,
      freeSlots: 20,
      pieces: [
        mkPiece('m1', 'An Bang Băng Tinh Hạng Liên'),
        mkPiece('m2', 'An Bang Cúc Hoa Thạch Chỉ Hoàn'),
        mkPiece('m3', 'An Bang Điền Hoàng Thạch Ngọc Bội')
      ]
    },
    {
      accountId: 'clone1',
      username: 'c1',
      charName: 'CloneOne',
      role: 'CLONE',
      used: 0,
      daily: 10,
      freeSlots: 20,
      pieces: [
        mkPiece('c1_4', 'An Bang Kê Huyết Thạch Giới Chỉ')
      ]
    },
    {
      accountId: 'clone2',
      username: 'c2',
      charName: 'CloneTwo',
      role: 'CLONE',
      used: 0,
      daily: 10,
      freeSlots: 20,
      pieces: [
        mkPiece('c2_1', 'An Bang Băng Tinh Hạng Liên'),
        mkPiece('c2_2', 'An Bang Cúc Hoa Thạch Chỉ Hoàn'),
        mkPiece('c2_3', 'An Bang Điền Hoàng Thạch Ngọc Bội'),
        mkPiece('c2_4', 'An Bang Kê Huyết Thạch Giới Chỉ')
      ]
    }
  ];

  const plan = pickGoldSetShareTransfers(snaps, { enabledSetIds: ['an_bang'], manual: true });
  assert.equal(plan.length, 1);
  assert.equal(plan[0].fromAccountId, 'clone1');
  assert.equal(plan[0].toAccountId, 'main');
  assert.deepEqual(plan[0].itemUids, ['c1_4']);
  assert.equal(plan[0].kim, 50);

  // Skip unprofitable gold set transfers when mailGoldFee >= set kim reward
  const skippedLoss = pickGoldSetShareTransfers(snaps, { enabledSetIds: ['an_bang'], manual: true, mailGoldFee: 50 });
  assert.equal(skippedLoss.length, 0);
});

test('ConfigStore records daily KNB ledger, dedupes WB 1M slots, and resets cleanly on rollover', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clone-pc-ledger-'));
  try {
    const store = new ConfigStore(dir);
    store.load();
    const vnDate = '2026-12-27';
    store.data.lastStatsVnDate = vnDate;
    store.recordKnbLedger('a1', vnDate, { ktcBought: 600 });
    store.recordKnbLedger('a1', vnDate, { ktcBought: 400 }); // monotonic max
    store.recordKnbLedger('a1', vnDate, { goldSetKim: 50, goldSetCount: 1 });
    store.recordKnbLedger('a1', vnDate, { wbDamage: 1200000, wbHit1mSlot: 'wb-12h' });
    store.recordKnbLedger('a1', vnDate, { wbDamage: 1500000, wbHit1mSlot: 'wb-12h' }); // dedupe slot
    store.recordKnbLedger('a1', vnDate, { vaPaidSpent: 100, vaChestsOpened: 2, vaFunneledVac: 3, vaFunneledTtch: 1, mailSentKnb: 500 });

    const ldg = store.getKnbLedger();
    assert.equal(ldg.totals.ktcBought, 600);
    assert.equal(ldg.totals.goldSetKim, 50);
    assert.equal(ldg.totals.wbHit1mCount, 1);
    assert.equal(ldg.totals.wbKimEst, 50);
    assert.equal(ldg.totals.vaPaidSpent, 100);
    assert.equal(ldg.totals.vaChestsOpened, 2);
    assert.equal(ldg.totals.vaFunneledVac, 3);
    assert.equal(ldg.totals.vaFunneledTtch, 1);
    assert.equal(ldg.totals.mailSentKnb, 500);
    assert.equal(ldg.totals.netKnbEst, 600 + 50 + 50 - 100 - 50);

    // Rollover to next day resets ledger
    store.rolloverDailyStatsIfNeeded('2026-12-28');
    const nextLdg = store.getKnbLedger();
    assert.equal(nextLdg.vnDate, '2026-12-28');
    assert.equal(nextLdg.totals.ktcBought, 0);
    assert.equal(nextLdg.totals.netKnbEst, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('game-patcher exposes unlockAndCollectValuables, EXP-capped openChests, WB damage, and getGoldSetPieceSnapshot', async () => {
  const sample = [
    'var __vlmTestStub = 1;',
    'var rD = function () {};',
    'function _tick(A) {',
    '  l.atkT = Math.max(0, (l.atkT || 0) - A);',
    '  ($1() && Ah(A), 0);',
    '}'
  ].join('\n');
  const patched = patchGameScriptSource(sample);
  assert.ok(patched.includes('unlockAndCollectValuables'));
  assert.ok(patched.includes('getGoldSetPieceSnapshot'));
  assert.ok(patched.includes('window.__VLM_WB_LIVE__'));

  const memStore = new Map();
  const inv = [
    { uid: 'u_vac', lock: true, ktc: { k: 'vac', c: 3 } },
    { uid: 'u_ttch', lock: true, ktc: { k: 'ttch', c: 1 } },
    { uid: 'u_vak', lock: false, ktc: { k: 'vak', c: 5 } },
    { uid: 'u_ab1', equipmentId: 'eq1', n: 'An Bang Băng Tinh Hạng Liên', set: { kind: 'gold', grp: 34 }, enh: 0 }
  ];
  const GOLD_SET_EXCHANGE = [{ key: 'anbang', n: 'An Bang', grp: 34, kim: 50 }];
  const sandbox = {
    window: { localGameAuth: { user: { id: 'u1' } }, localGameStorage: { generation: 1, frozen: false }, localGameConfig: { worldBossNative: true } },
    document: { getElementById: () => null, querySelector: () => null },
    localStorage: { getItem: (k) => memStore.get(k) || null, setItem: (k, v) => memStore.set(k, String(v)) },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }),
    localTradeApi: async () => ({
      enabled: true,
      serverNow: Date.now(),
      boss: { id: 'ev1', phase: 'active', hp: 5000, maxHp: 10000, startsAt: Date.now() - 1000, endsAt: Date.now() + 60000 },
      me: { participating: true, damage: 1250000 }
    }),
    localProgressionSplitAll: async (it) => { delete it.lock; return true; },
    GOLD_SET_EXCHANGE,
    goldSetOf: (it) => GOLD_SET_EXCHANGE.find((s) => it.set && s.grp === it.set.grp) || null,
    goldSetPieces: () => [{ n: 'An Bang Băng Tinh Hạng Liên' }, { n: 'p2' }, { n: 'p3' }, { n: 'p4' }],
    goldSetRefusal: () => '',
    INV_MAX: 60,
    m0: 0,
    S: { exp: [1000] },
    o: { fac: 'vd', name: 'TestChar', characterId: 'cid1', lvl: 1, xp: 0, inv },
    l: { clock: 10, enemies: [] },
    setTimeout,
    clearTimeout,
    Date,
    Math,
    JSON,
    URLSearchParams,
    console
  };
  sandbox.window.localTradeApi = sandbox.localTradeApi;
  vm.runInNewContext(patched, sandbox);

  const wb = await sandbox.window.__VLM_WORLD_BOSS__.getStatus();
  assert.equal(wb.myDamage, 1250000);
  assert.equal(wb.hit1m, true);

  const unlocked = await sandbox.window.__VLM_VUOT_AI__.unlockAndCollectValuables({ includeChests: true });
  assert.equal(unlocked.ok, true);
  assert.equal(unlocked.unlockedCount, 2);
  assert.equal(unlocked.vacQty, 3);
  assert.equal(unlocked.ttchQty, 1);

  const openRes = await sandbox.window.__VLM_VUOT_AI__.openChests(3, 10);
  assert.equal(openRes.opened, 2); // 6% + 6% = 12% >= 10% cap stops before 3rd chest
  assert.equal(openRes.stoppedByExpCap, true);

  const pieces = await sandbox.window.__VLM_GAME_ACTIONS__.getGoldSetPieceSnapshot();
  assert.equal(pieces.ok, true);
  assert.equal(pieces.pieces.length, 1);
  assert.equal(pieces.pieces[0].setId, 'an_bang');
});
