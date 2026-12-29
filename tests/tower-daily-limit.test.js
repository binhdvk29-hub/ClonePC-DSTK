import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { ConfigStore } from '../src/config/store.js';

function extractEvalTowerDailyLimit(templateSrc) {
  const start = templateSrc.indexOf('function evalTowerDailyLimit(live, ap) {');
  assert.ok(start > 0, 'evalTowerDailyLimit must exist');
  const end = templateSrc.indexOf('// ==================== AUTOPILOT v622 ACTIONS ====================', start);
  assert.ok(end > start, 'end marker must exist');
  const fnCode = templateSrc.slice(start, end);
  const store = new Map();
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    clear: () => { store.clear(); }
  };
  const sandbox = {
    localStorage,
    Date,
    Math,
    JSON,
    Number,
    String,
    Boolean
  };
  vm.createContext(sandbox);
  vm.runInContext(fnCode, sandbox);
  return { fn: sandbox.evalTowerDailyLimit, localStorage };
}

test('evalTowerDailyLimit does not oscillate or re-enter tower after clearing 500th floor', () => {
  const pcSrc = fs.readFileSync(new URL('../src/inject/autopilot-template.js', import.meta.url), 'utf8');
  const { fn, localStorage } = extractEvalTowerDailyLimit(pcSrc);
  const vnToday = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
  const ap = { afterDailyMode: 'tower', towerDailyLimit: 500, towerAfterLimitMode: 'farm' };

  // Start of day at floor 6000
  let r = fn({ name: 'Binhdvk31', towerBest: 6000, towerCurFloor: 6000 }, ap);
  assert.equal(r.todayCount, 0);
  assert.equal(r.reached, false);

  // Entered 500th floor (6500) but NOT cleared yet (towerBest still 6499) -> do NOT exit prematurely
  r = fn({ name: 'Binhdvk31', towerBest: 6499, towerCurFloor: 6500 }, ap);
  assert.equal(r.todayCount, 499);
  assert.equal(r.reached, false);

  // Cleared 500th floor (towerBest = 6500) -> reached = true
  r = fn({ name: 'Binhdvk31', towerBest: 6500, towerCurFloor: 6501 }, ap);
  assert.equal(r.todayCount, 500);
  assert.equal(r.reached, true);

  // After exiting tower (towerCurFloor drops to 0) -> MUST stay reached = true!
  r = fn({ name: 'Binhdvk31', towerBest: 6500, towerCurFloor: 0 }, ap);
  assert.equal(r.todayCount, 500);
  assert.equal(r.reached, true);

  // Transient frame where towerBest reads 0 -> maxBest keeps reached = true
  r = fn({ name: 'Binhdvk31', towerBest: 0, towerCurFloor: 0 }, ap);
  assert.equal(r.todayCount, 500);
  assert.equal(r.reached, true);

  // Cleared localStorage, Coordinator syncs _towerStartFloorToday -> STILL reached = true!
  localStorage.clear();
  const apSynced = { ...ap, _towerStartFloorToday: 6000, _towerFloorDate: vnToday };
  r = fn({ name: 'Binhdvk31', towerBest: 6500, towerCurFloor: 0 }, apSynced);
  assert.equal(r.todayCount, 500);
  assert.equal(r.reached, true);

  // Increasing limit to 800 allows climbing again
  r = fn({ name: 'Binhdvk31', towerBest: 6500, towerCurFloor: 0 }, { ...apSynced, towerDailyLimit: 800 });
  assert.equal(r.todayCount, 500);
  assert.equal(r.reached, false);

  // Switching after-limit mode to 'keep' allows climbing again
  r = fn({ name: 'Binhdvk31', towerBest: 6500, towerCurFloor: 0 }, { ...apSynced, towerAfterLimitMode: 'keep' });
  assert.equal(r.reached, false);

  // Separate character key does not collide
  const other = fn({ name: 'Cay1', towerBest: 2000, towerCurFloor: 0 }, ap);
  assert.equal(other.todayCount, 0);
  assert.equal(other.reached, false);
});

test('PC and Android autopilot-template guard worldBossPrevMode against tower limit and cooldown', () => {
  const pcSrc = fs.readFileSync(new URL('../src/inject/autopilot-template.js', import.meta.url), 'utf8');
  const andSrc = fs.readFileSync('D:\\Clier Võ Lâm Idle\\Clone P-A ĐSTK\\Android\\app\\src\\main\\assets\\js\\autopilot-template.js', 'utf8');
  for (const [label, src] of [['PC', pcSrc], ['Android', andSrc]]) {
    assert.ok(src.includes('function evalTowerDailyLimit(live, ap)'), `${label} missing evalTowerDailyLimit`);
    assert.ok(src.includes('_tdWb.reached || _inTowerCdWb'), `${label} missing worldBossPrevMode guard`);
    assert.ok(src.includes('_towerStartFloorToday'), `${label} missing Coordinator sync field`);
  }
});

test('towerDailyLimit defaults to 500, migrates 2000->500 once preserving custom values, and fixes latent tower bugs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstk-tower-500-'));
  try {
    const dbPath = path.join(dir, 'db.json');
    fs.writeFileSync(dbPath, JSON.stringify({
      settings: { port: 8797, towerDailyLimit2000Migrated: true },
      accounts: [
        { id: 'a1', username: 'u1', autoConfig: { towerDailyLimit: 2000 } },
        { id: 'a2', username: 'u2', autoConfig: { towerDailyLimit: 0 } },
        { id: 'a3', username: 'u3', autoConfig: { towerDailyLimit: 1234 } }
      ]
    }));
    const store = new ConfigStore(dir);
    store.load();
    assert.equal(store.getSettings().towerDailyLimit500Rev2Migrated, true);
    assert.equal(store.getAccount('a1').autoConfig.towerDailyLimit, 500);
    assert.equal(store.getAccount('a2').autoConfig.towerDailyLimit, 0);
    assert.equal(store.getAccount('a3').autoConfig.towerDailyLimit, 1234);

    // Setting back to 2000 manually after migration must stick on reload
    store.upsertAccount({ id: 'a1', username: 'u1', autoConfig: { towerDailyLimit: 2000 } });
    const store2 = new ConfigStore(dir);
    store2.load();
    assert.equal(store2.getAccount('a1').autoConfig.towerDailyLimit, 2000);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // evalTowerDailyLimit: effectiveLimit never 0, _towerServerCapCount gated by vnDayKey
  const pcSrc = fs.readFileSync(new URL('../src/inject/autopilot-template.js', import.meta.url), 'utf8');
  const { fn } = extractEvalTowerDailyLimit(pcSrc);
  const resZeroLim = fn(
    { name: 'TestZero', towerBest: 5000, towerDailyCapped: true, towerDailyCapCount: 500 },
    { afterDailyMode: 'tower', towerDailyLimit: 0, towerAfterLimitMode: 'farm' }
  );
  assert.equal(resZeroLim.reached, true);
  assert.equal(resZeroLim.effectiveLimit, 500);

  const resStaleSrv = fn(
    { name: 'TestStale', towerBest: 5000, towerDailyCapped: false, towerDailyCapCount: 0 },
    { afterDailyMode: 'tower', towerDailyLimit: 500, towerAfterLimitMode: 'farm', _towerServerCappedDate: '2020-01-01', _towerServerCapCount: 9999 }
  );
  assert.equal(resStaleSrv.serverCapCount, 0);
  assert.equal(resStaleSrv.reached, false);

  // Exit Town Watchdog must NOT invert towerAfterLimitMode === 'keep'
  assert.ok(!pcSrc.includes("ap.afterDailyMode === 'tower' && ap.towerAfterLimitMode !== 'keep' && !_tdWd.reached"));
  assert.ok(pcSrc.includes("ap.afterDailyMode === 'tower' && !_tdWd.reached"));

  // Hook B must anchor on towerDailyCapNotice (v622+) and parse both cap & ease-done notices
  const gpSrc = fs.readFileSync(new URL('../src/inject/game-patcher.js', import.meta.url), 'utf8');
  assert.ok(gpSrc.includes('var towerDailyCapNotice = function (outcome) {'));
  assert.ok(gpSrc.includes('🎫 Đã leo hết'));
  assert.ok(gpSrc.includes('match(/đã nhận thưởng lần đầu đủ'));
  assert.ok(gpSrc.includes('window.__VLM_TOWER_KEEP_AFTER_LIMIT__'));
});

test('evalTowerDailyLimit uses server paidToday/paidLimit accurately (cross-device, cap, custom limit > 500, no +4 phantom)', () => {
  const pcSrc = fs.readFileSync(new URL('../src/inject/autopilot-template.js', import.meta.url), 'utf8');
  const { fn } = extractEvalTowerDailyLimit(pcSrc);
  const ap = { afterDailyMode: 'tower', towerDailyLimit: 500, towerAfterLimitMode: 'farm' };

  // (a) Cross-device mid-day login: local startFloor === curBestFl (0 local delta), server says 320/500
  let r = fn({ name: 'CrossDev', towerBest: 7600, towerPaidToday: 320, towerPaidLimit: 500, towerPaidBaseBest: 7600, towerPaidCapBest: 0 }, ap);
  assert.equal(r.serverConfirmed, true);
  assert.equal(r.todayCount, 320);
  assert.equal(r.reached, false);

  // (b) Re-entering Tower at towerBest - 4 adds 0 phantom floors
  r = fn({ name: 'CrossDev', towerBest: 7600, towerCurFloor: 7596, towerPaidToday: 320, towerPaidLimit: 500, towerPaidBaseBest: 7600, towerPaidCapBest: 0 }, ap);
  assert.equal(r.todayCount, 320);

  // Climbed +15 floors since last server sync -> 335
  r = fn({ name: 'CrossDev', towerBest: 7615, towerPaidToday: 320, towerPaidLimit: 500, towerPaidBaseBest: 7600, towerPaidCapBest: 0 }, ap);
  assert.equal(r.todayCount, 335);

  // (c) Server reports 500/500 -> reached=true; with custom limit 800 tracks 500 + delta past capBest
  r = fn({ name: 'CapTest', towerBest: 7780, towerPaidToday: 500, towerPaidLimit: 500, towerPaidBaseBest: 7780, towerPaidCapBest: 7780 }, ap);
  assert.equal(r.serverCapped, true);
  assert.equal(r.todayCount, 500);
  assert.equal(r.reached, true);

  r = fn({ name: 'CapTest', towerBest: 7850, towerPaidToday: 500, towerPaidLimit: 500, towerPaidBaseBest: 7800, towerPaidCapBest: 7780 }, { ...ap, towerDailyLimit: 800 });
  assert.equal(r.todayCount, 570);

  // (d) Fallback to local counter when server paidToday unavailable (-1)
  r = fn({ name: 'OfflineSync', towerBest: 1000, towerPaidToday: -1, towerPaidLimit: 0 }, ap);
  assert.equal(r.serverConfirmed, false);
  assert.equal(r.todayCount, 0);
  r = fn({ name: 'OfflineSync', towerBest: 1025, towerPaidToday: -1, towerPaidLimit: 0 }, ap);
  assert.equal(r.todayCount, 25);

  // Coordinator no longer accumulates phantom +4 from rawCur
  const coordSrc = fs.readFileSync(new URL('../src/core/coordinator.js', import.meta.url), 'utf8');
  assert.ok(!coordSrc.includes('rt.towerClearedToday = (rt.towerClearedToday || 0) + step'));
  // Game patcher exposes __VLM_SYNC_TOWER_PAID__
  const gpSrc = fs.readFileSync(new URL('../src/inject/game-patcher.js', import.meta.url), 'utf8');
  assert.ok(gpSrc.includes('window.__VLM_SYNC_TOWER_PAID__') && gpSrc.includes('towerPaidToday'));
});
