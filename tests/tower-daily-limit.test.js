import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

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
