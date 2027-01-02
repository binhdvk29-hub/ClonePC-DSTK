import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

import { ConfigStore } from '../src/config/store.js';
import { pickHorseShareTransfers, pickExcessHorsesToSell } from '../src/core/coordinator.js';

function readGamePatcher() {
  return fs.readFileSync(path.resolve('src/inject/game-patcher.js'), 'utf8');
}

function extractExtrasBridge() {
  const src = readGamePatcher();
  const start = src.indexOf('window.__VLM_EXTRAS__ = {');
  assert.ok(start > 0, 'window.__VLM_EXTRAS__ should exist');
  const end = src.indexOf('window.__VLM_REWARDS__ = {', start);
  assert.ok(end > start, 'window.__VLM_REWARDS__ should follow __VLM_EXTRAS__');
  return src.slice(start, end);
}

test('store defaults horseShareEnabled to false and persists updates', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstk-horse-'));
  try {
    const store = new ConfigStore(dir);
    store.load();
    assert.equal(store.getSettings().horseShareEnabled, false);
    assert.equal(store.getSettings().horseAutoOpenChests, false);
    assert.equal(store.getSettings().horseAutoSellExcess, false);
    const updated = store.updateSettings({ horseShareEnabled: true, horseAutoOpenChests: true, horseAutoSellExcess: true });
    assert.equal(updated.horseShareEnabled, true);
    assert.equal(updated.horseAutoOpenChests, true);
    assert.equal(updated.horseAutoSellExcess, true);
    const reloaded = new ConfigStore(dir);
    reloaded.load();
    assert.equal(reloaded.getSettings().horseShareEnabled, true);
    assert.equal(reloaded.getSettings().horseAutoOpenChests, true);
    assert.equal(reloaded.getSettings().horseAutoSellExcess, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('game-patcher getHorseSnapshot skips unique-only inventory horse and locked/thanma horses', async () => {
  const bridgeSrc = extractExtrasBridge();
  const stashedItems = [];
  const serverCmds = [];
  const soldUids = [];
  let chestCount = 3;
  const ctx = {
    window: {},
    document: { getElementById: () => null },
    o: {
      stable: [{ uid: 's1', d: 10, n: 'Xich Tho 1' }],
      eq: { horse: { uid: 'e1', d: 10, n: 'O Van Dap Tuyet 2' } },
      inv: [
        { uid: 'i1', d: 10, n: 'Xich Tho 3' }, // spare (in stable)
        { uid: 'i2', d: 10, n: 'O Van Dap Tuyet 4' }, // spare (equipped)
        { uid: 'i3', d: 10, n: 'Dich Lo 1', equipmentId: 'eq-i3' }, // unique in inv -> NOT spare
        { uid: 'i4', d: 10, n: 'Tuyet Anh 1' }, // 1st copy in inv -> NOT spare
        { uid: 'i5', d: 10, n: 'Tuyet Anh 2' }, // 2nd copy in inv -> spare!
        { uid: 'i6', d: 10, n: 'Xich Tho 5', lock: true }, // locked -> skip
        { uid: 'i7', d: 10, n: 'Xich Tho 6', thanma: true } // thanma -> skip
      ]
    },
    INV_MAX: 60,
    R0: () => ctx.o.stable,
    Jh: () => ({ n: 2, hp: 2, xp: 9 }),
    Xh: () => new Map([['a', 1], ['b', 2], ['c', 3], ['d', 4]]),
    zt: 60,
    E4: (k) => (k === 'rngua' ? chestCount : 0),
    it: async (cnt, _c, all) => {
      serverCmds.push(['horse-chest', cnt, all]);
      chestCount = 0;
    },
    localEquipmentCommand: async (cmd, args, fallback) => {
      serverCmds.push([cmd, ...args]);
      return fallback();
    },
    Ef: async (item) => {
      soldUids.push(item.uid);
      ctx.o.inv = ctx.o.inv.filter((x) => x.uid !== item.uid);
    },
    st: (it) => (it.n.includes('Xich Tho') ? 5 : it.n.includes('Tuyet Anh') ? 4 : 3),
    Ie: () => {
      const m = new Map();
      for (const h of ctx.o.stable.concat(ctx.o.eq.horse ? [ctx.o.eq.horse] : [])) {
        if (h && h.d === 10) m.set(h.n.replace(/\s+\d+$/, '').trim().toLowerCase(), 1);
      }
      return m;
    },
    Au: (it) => {
      stashedItems.push(it.uid);
      ctx.o.stable.push(it);
      ctx.o.inv = ctx.o.inv.filter((x) => x.uid !== it.uid);
      return { ok: true };
    }
  };
  vm.createContext(ctx);
  vm.runInContext(bridgeSrc, ctx);
  const snap = ctx.window.__VLM_EXTRAS__.getHorseSnapshot();
  assert.equal(snap.ok, true);
  assert.equal(snap.horseChests, 3);
  assert.deepEqual(Array.from(snap.owned).sort(), ['o van dap tuyet', 'xich tho']);
  assert.equal(snap.total, 4);
  assert.equal(snap.hpPct, 2);
  assert.equal(snap.xpPct, 9);
  assert.deepEqual(
    Array.from(snap.spares, (s) => s.uid),
    ['i1', 'i5', 'i2']
  );

  const openRes = await ctx.window.__VLM_EXTRAS__.openHorseChests();
  assert.equal(openRes.ok, true);
  assert.equal(openRes.opened, 3);
  assert.deepEqual(stashedItems, ['i3', 'i4']);
  assert.ok(serverCmds.some((c) => c[0] === 'horse-chest' && c[1] === 3 && c[2] === true));
  assert.ok(serverCmds.some((c) => c[0] === 'stable-in' && c[1] === 'eq-i3'));

  const sellRes = await ctx.window.__VLM_EXTRAS__.sellSpareHorses(['i1', 'i6', 'i7']);
  assert.equal(sellRes.ok, true);
  assert.equal(sellRes.sold, 1);
  assert.deepEqual(soldUids, ['i1']);
});

test('pickExcessHorsesToSell only sells when 100% enabled accounts are scanned and all own or are full', () => {
  const snaps = [
    {
      accountId: 'a1',
      username: 'u1',
      owned: ['xich tho', 'dich lo'],
      stableCount: 2,
      stableCap: 60,
      spares: [
        { uid: 'h1', name: 'Xich Tho 2', species: 'xich tho' },
        { uid: 'h2', name: 'Dich Lo 2', species: 'dich lo' },
        { uid: 'h3', name: 'Xich Tho 3', species: 'xich tho' }
      ]
    },
    {
      accountId: 'a2',
      username: 'u2',
      owned: ['xich tho'],
      stableCount: 1,
      stableCap: 60,
      spares: []
    },
    {
      accountId: 'a3',
      username: 'u3',
      owned: [],
      stableCount: 60,
      stableCap: 60,
      spares: []
    }
  ];

  // Offline account blocks all selling.
  assert.deepEqual(pickExcessHorsesToSell(snaps, { allEnabledCount: 4 }), []);

  // All 3 online: only xich tho is owned/full across all; skip sentUid h3.
  const plan = pickExcessHorsesToSell(snaps, { allEnabledCount: 3, sentUids: new Set(['h3']) });
  assert.equal(plan.length, 1);
  assert.deepEqual(plan[0].uids, ['h1']);
});

test('pickHorseShareTransfers prioritizes MAIN, highest tier, skips full stable, respects cooldown and prevents double-send', () => {
  const now = 1_000_000_000;
  const snapshots = [
    {
      accountId: 'clone1',
      username: 'c1',
      role: 'CLONE',
      charName: 'Clone1',
      owned: ['xich tho', 'bach long', 'dich lo'],
      stableCount: 3,
      stableCap: 60,
      spares: [
        { uid: 'u1', name: 'Xich Tho 2', species: 'xich tho', tier: 5 },
        { uid: 'u2', name: 'Bach Long 2', species: 'bach long', tier: 2 }
      ]
    },
    {
      accountId: 'clone2',
      username: 'c2',
      role: 'CLONE',
      charName: 'Clone2',
      owned: [],
      stableCount: 0,
      stableCap: 60,
      spares: []
    },
    {
      accountId: 'main',
      username: 'm1',
      role: 'MAIN',
      charName: 'MainChar',
      owned: ['dich lo'],
      stableCount: 1,
      stableCap: 60,
      spares: []
    },
    {
      accountId: 'full',
      username: 'f1',
      role: 'MAIN',
      charName: 'FullMain',
      owned: [],
      stableCount: 60,
      stableCap: 60,
      spares: []
    }
  ];

  // Auto mode: max 1 transfer, MAIN (non-full) gets highest tier horse first.
  const autoSent = new Map();
  const autoPlan = pickHorseShareTransfers(snapshots, { manual: false, now, sentAtMap: autoSent });
  assert.equal(autoPlan.length, 1);
  assert.equal(autoPlan[0].recipientId, 'main');
  assert.equal(autoPlan[0].horse.uid, 'u1');

  // Cooldown blocks clone1 in auto mode.
  const cooledPlan = pickHorseShareTransfers(snapshots, { manual: false, now: now + 60_000, sentAtMap: autoSent });
  assert.equal(cooledPlan.length, 0);

  // Manual mode ignores cooldown, sends up to 6, and never double-sends the same uid.
  const manualPlan = pickHorseShareTransfers(snapshots, { manual: true, now: now + 60_000, sentAtMap: autoSent });
  assert.equal(manualPlan.length, 2);
  assert.equal(manualPlan[0].recipientId, 'main');
  assert.equal(manualPlan[0].horse.uid, 'u1');
  assert.equal(manualPlan[1].recipientId, 'clone2');
  assert.equal(manualPlan[1].horse.uid, 'u2');
});

test('horse system tx safety guards and allowOpenHorseChests policy are enforced in patcher and coordinator', () => {
  const gp = readGamePatcher();
  assert.match(gp, /_waitHorseTxIdle: async function/);
  assert.match(gp, /localEquipmentAutoStable/);
  assert.match(gp, /Math\.max\(0, beforeCnt - afterCnt\)/);
  assert.match(gp, /const stillThere = o\.inv\.some/);
  assert.match(gp, /policy\.allowOpenHorseChests !== false/);

  const coord = fs.readFileSync(path.resolve('src/core/coordinator.js'), 'utf8');
  assert.match(coord, /allowOpenHorseChests: Boolean\(settings\.horseAutoOpenChests \|\| settings\.horseShareEnabled\)/);
  const start = coord.indexOf('async _maybeRunHorseShare(');
  const end = coord.indexOf('async _collectHkmpShardSnapshots(', start);
  const body = coord.slice(start, end);
  assert.ok(!body.includes('setTimeout(() =>'), 'claimHorseMail must run inside horseShareBusy lock');
  assert.ok(body.includes('await recHandle.evaluate(buildMainClaimMailScript'));
});
