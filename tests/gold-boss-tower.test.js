import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..');

function extractGoldBossFn() {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'inject', 'game-patcher.js'), 'utf8');
  const start = src.indexOf('goldBoss: (function () {');
  assert.ok(start > 0, 'goldBoss getter not found');
  const end = src.indexOf('\n    };\n  }\n};', start);
  assert.ok(end > start, 'goldBoss getter end not found');
  const fnExpr = src.slice(start + 'goldBoss: '.length, end).replace(/\\d/g, '\\d').replace(/\\s/g, '\\s').replace(/\\\//g, '\\/');
  return fnExpr.replace(/\\\\d/g, '\\d').replace(/\\\\s/g, '\\s').replace(/\\\\\//g, '\\/');
}

test('live.goldBoss persists 5/5 in localStorage across reload and blocks stale active flag', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'inject', 'game-patcher.js'), 'utf8');
  // Validate source strings & regex escaping in generated output
  assert.match(src, /vlm_gb_done_v1:/);
  assert.match(src, /if \(!out\.done && info\.boss && info\.alive !== false\)/);
  assert.match(src, /if \(outcome && outcome\.goldBoss\)/);

  const tpl = fs.readFileSync(path.join(ROOT, 'src', 'inject', 'autopilot-template.js'), 'utf8');
  assert.match(tpl, /const needEnterTower = currentMode !== 'tower'/);
  assert.match(tpl, /actionsTower\.enterTower\(\)/);
  assert.match(src, /enterTower:\s*function\s*\(\)/);
  assert.match(src, /var dm = txt\.match\(\/\(\\\\d\+\)\\\\s\*\\\\\/\\\\s\*\(\\\\d\+\)\/\)/);

  // Extract raw template snippet and unescape JS template literal double-backslashes
  const start = src.indexOf('goldBoss: (function () {');
  const end = src.indexOf('\n    };\n  }\n};', start);
  const rawExpr = src.slice(start + 'goldBoss: '.length, end)
    .replace(/\\\\/g, '\\');

  const store = new Map();
  const fakeLs = {
    getItem: (k) => store.has(k) ? store.get(k) : null,
    setItem: (k, v) => store.set(k, String(v))
  };
  const vnDay = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
  const chipEl = { hidden: true, textContent: '👑 Trùm Hoàng Kim: đủ 5/5 hôm nay' };

  // Case 1: 5/5 kills with stale boss object in RAM -> done=true, active=false, persisted to localStorage
  const ctx1 = {
    window: {
      localGameAuth: { user: { id: 'acc1' } },
      __VLM_GOLD_BOSS_RAW__: {
        info: { kills: 5, perDay: 5, alive: true, boss: { hp: 500, max: 1000, dps: 10, leftMs: 60000 } },
        at: Date.now(),
        day: vnDay,
        charId: 'c1'
      }
    },
    o: { characterId: 'c1', name: 'Hero' },
    l: { enemies: [{ goldBoss: true, dead: false, hp: 500, max: 1000 }] },
    document: { getElementById: () => null },
    localStorage: fakeLs
  };
  const res1 = vm.runInNewContext(`(${rawExpr})`, ctx1);
  assert.equal(res1.done, true);
  assert.equal(res1.active, false);
  assert.equal(res1.kills, 5);
  assert.ok(store.has('vlm_gb_done_v1:acc1'));

  // Case 2: After reload, RAM is empty & chip is hidden -> still done=true from localStorage
  const ctx2 = {
    window: { localGameAuth: { user: { id: 'acc1' } } },
    o: { characterId: 'c1', name: 'Hero' },
    l: { enemies: [] },
    document: { getElementById: () => null },
    localStorage: fakeLs
  };
  const res2 = vm.runInNewContext(`(${rawExpr})`, ctx2);
  assert.equal(res2.done, true);
  assert.equal(res2.known, true);
  assert.equal(res2.active, false);
  assert.equal(res2.kills, 5);

  // Case 3: Hidden chip containing "5/5" (even without word "đủ") -> done=true even with empty localStorage
  const store3 = new Map();
  const ctx3 = {
    window: { localGameAuth: { user: { id: 'acc2' } } },
    o: { characterId: 'c2', name: 'Hero2' },
    l: { enemies: [] },
    document: { getElementById: (id) => id === 'goldBossChip' ? { hidden: true, textContent: '5/5' } : null },
    localStorage: {
      getItem: (k) => store3.has(k) ? store3.get(k) : null,
      setItem: (k, v) => store3.set(k, String(v))
    }
  };
  const res3 = vm.runInNewContext(`(${rawExpr})`, ctx3);
  assert.equal(res3.done, true);
  assert.equal(res3.kills, 5);
  assert.ok(store3.has('vlm_gb_done_v1:acc2'));

  // Case 4: Previous day localStorage entry -> resets to done=false on new VN day
  const store4 = new Map([['vlm_gb_done_v1:acc3', JSON.stringify({ day: '2020-01-01', done: true, kills: 5, perDay: 5 })]]);
  const ctx4 = {
    window: { localGameAuth: { user: { id: 'acc3' } } },
    o: { characterId: 'c3', name: 'Hero3' },
    l: { enemies: [] },
    document: { getElementById: () => null },
    localStorage: {
      getItem: (k) => store4.has(k) ? store4.get(k) : null,
      setItem: (k, v) => store4.set(k, String(v))
    }
  };
  const res4 = vm.runInNewContext(`(${rawExpr})`, ctx4);
  assert.equal(res4.done, false);
  assert.equal(res4.kills, 0);
});

test('afterDailyMode and thap stay synchronized in store, shift-scheduler, and autopilot', async () => {
  const { normalizeAccount } = await import('../src/config/store.js');
  const { accountWantsTower } = await import('../src/core/shift-scheduler.js');

  // Legacy mismatched account (UI showed TOWER while afterDailyMode was farm) -> reconciles to tower
  const legacy = normalizeAccount({
    username: 'u1',
    autoConfig: { afterDailyMode: 'farm', thap: true, afterDailyFarm: true, afterDailyEnabled: true }
  });
  assert.equal(legacy.autoConfig.afterDailyMode, 'tower');
  assert.equal(legacy.autoConfig.thap, true);
  assert.equal(legacy.autoConfig.afterDailyFarm, false);
  assert.equal(accountWantsTower(legacy), true);

  // Explicit switch back to farm on UI -> respects farm
  const switchedFarm = normalizeAccount(
    { username: 'u1', autoConfig: { afterDailyMode: 'farm', thap: false, afterDailyFarm: true } },
    legacy
  );
  assert.equal(switchedFarm.autoConfig.afterDailyMode, 'farm');
  assert.equal(switchedFarm.autoConfig.thap, false);
  assert.equal(switchedFarm.autoConfig.afterDailyFarm, true);
  assert.equal(accountWantsTower(switchedFarm), false);

  // Explicit afterDailyMode: 'tower' alone is recognized by accountWantsTower
  assert.equal(accountWantsTower({ autoConfig: { afterDailyMode: 'tower', thap: false, afterDailyFarm: true } }), true);

  // Autopilot static guards
  const tpl = fs.readFileSync(path.join(ROOT, 'src', 'inject', 'autopilot-template.js'), 'utf8');
  assert.match(tpl, /gbUnknownSince:\s*0/);
  assert.match(tpl, /Date\.now\(\) - state\.gbUnknownSince >= 45000/);
  assert.match(tpl, /const forceGbMapFix = Boolean\(ap\.doFieldGoldBoss !== false && live\?\.goldBoss\?\.wait === 'map'\);/);
  assert.match(tpl, /setAction\(`Đang Luyện công \(\$\{mapLabel\}\)\$\{cdSuffix\}`\)/);
  assert.match(tpl, /Chờ vào Tháp \(\$\{etRes\.reason \|\| 'busy'\}\)/);
  assert.match(tpl, /if \(szRes && szRes\.ok === false\)/);
  const directExtraBlock = tpl.slice(tpl.indexOf('const canDirectExtra ='), tpl.indexOf('const canDirectExtra =') + 260);
  assert.ok(!directExtraBlock.includes('!overlayBusy'), 'canDirectExtra must not be blocked by #modal overlayBusy');
});

test('stale vlm_tower_srv_cap_v1 and _towerServerCappedDate never override live paidToday < paidLimit', async () => {
  const gp = fs.readFileSync(path.join(ROOT, 'src', 'inject', 'game-patcher.js'), 'utf8');
  const tpl = fs.readFileSync(path.join(ROOT, 'src', 'inject', 'autopilot-template.js'), 'utf8');
  const vnDay = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);

  // 1) __VLM_SAVE_TOWER_PAID__(0, 500, 2389) clears stale cap localStorage & global
  const saveStart = gp.indexOf('window.__VLM_SAVE_TOWER_PAID__ = function');
  const saveEnd = gp.indexOf('\nwindow.__VLM_SYNC_TOWER_PAID__', saveStart);
  assert.ok(saveStart > 0 && saveEnd > saveStart);
  const storeMap = new Map([['vlm_tower_srv_cap_v1_c1', JSON.stringify({ cid: 'c1', count: 500, day: vnDay })]]);
  const lsMock = {
    getItem: (k) => storeMap.has(k) ? storeMap.get(k) : null,
    setItem: (k, v) => storeMap.set(k, String(v)),
    removeItem: (k) => storeMap.delete(k)
  };
  const winMock = { __VLM_TOWER_DAILY_CAPPED__: { cid: 'c1', count: 500, day: vnDay } };
  vm.runInNewContext(gp.slice(saveStart, saveEnd), { window: winMock, o: { characterId: 'c1', name: 'Hero' }, localStorage: lsMock });
  winMock.__VLM_SAVE_TOWER_PAID__(0, 500, 2389);
  assert.equal(storeMap.has('vlm_tower_srv_cap_v1_c1'), false, 'stale vlm_tower_srv_cap_v1 must be removed when paidToday < paidLimit');
  assert.equal(winMock.__VLM_TOWER_DAILY_CAPPED__, null);

  // 2) getLive().towerDailyCapped trusts live __tp (0/500) even if stale srv_cap is still in localStorage
  const capStart = gp.indexOf('towerDailyCapped: Boolean((() => {');
  const capEnd = gp.indexOf('\n      towerDailyCapCount:', capStart);
  assert.ok(capStart > 0 && capEnd > capStart);
  const capExpr = gp.slice(capStart + 'towerDailyCapped: '.length, capEnd).replace(/,\s*$/, '');
  const storeMap2 = new Map([
    ['vlm_tower_srv_cap_v1_c1', JSON.stringify({ cid: 'c1', count: 500, day: vnDay })],
    ['vlm_tower_paid_v1_c1', JSON.stringify({ cid: 'c1', day: vnDay, paidToday: 0, paidLimit: 500, baseBest: 2389 })]
  ]);
  const cappedLive = vm.runInNewContext(capExpr, {
    window: {},
    o: { characterId: 'c1', name: 'Hero' },
    localStorage: { getItem: (k) => storeMap2.has(k) ? storeMap2.get(k) : null }
  });
  assert.equal(cappedLive, false, 'live 0/500 must override stale srv_cap in localStorage');

  // 3) evalTowerDailyLimit ignores stale _towerServerCappedDate when live paidToday < paidLimit
  assert.match(tpl, /const hasServerPaid = paidToday >= 0 && paidLimit > 0;/);
  assert.match(tpl, /towerToday: typeof state\.lastTowerToday === 'number'/);
  assert.ok(!tpl.slice(tpl.indexOf('var lastTelemetryAt = 0;')).includes('evalTowerDailyLimit('), 'outer telemetry block must not call IIFE-scoped evalTowerDailyLimit');

  // 4) store.clearAccountTowerDone clears towerServerCappedDate and towerServerCapCount
  const osMod = await import('node:os');
  const { ConfigStore } = await import('../src/config/store.js');
  const tmp = fs.mkdtempSync(path.join(osMod.tmpdir(), 'vlm-tower-cap-'));
  try {
    const cs = new ConfigStore(tmp);
    cs.load();
    const acc = cs.upsertAccount({ username: 'captest', charName: 'Hero', role: 'CLONE' });
    cs.updateAccountTowerMetrics(acc.id, { serverCappedDate: vnDay, serverCapCount: 500, floorToday: 0, absFloor: 2389, floorDate: vnDay });
    cs.markAccountTowerDone(acc.id, vnDay);
    cs.clearAccountTowerDone(acc.id, { floorToday: 0, absFloor: 2389 });
    const after = cs.getAccount(acc.id);
    assert.equal(after.dailyProgress.towerDoneDate, '');
    assert.equal(after.dailyProgress.towerServerCappedDate, '');
    assert.equal(after.dailyProgress.towerServerCapCount, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
