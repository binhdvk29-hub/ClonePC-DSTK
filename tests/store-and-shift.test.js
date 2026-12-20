import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ConfigStore,
  compactFarmPreset,
  parseProxyInput,
  parseBulkAccounts,
  normalizeDoiNguyenLieu,
  MAX_ACCOUNTS_PER_IP
} from '../src/config/store.js';
import {
  TOWER_EVAL_MIN_AGE_MS,
  TOWER_PROTECT_FLOOR,
  buildShiftPlan,
  canStartAccountOnIp,
  computeBossSpeedEvaluation,
  computeLevelEvaluation,
  computeQueueOrderPreview,
  computeTowerSpeedEvaluation,
  evaluateAccountFarmDone,
  hasIncompleteServerConfirmedDaily,
  isDaTauRequiredNow,
  getBossHkWindow,
  normalizeSlotId,
  selectBossHkWavePlan,
  selectNextAccountsForDynamicQueue,
  selectTowerSpeedSwapPlan
} from '../src/core/shift-scheduler.js';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clone-pc-test-'));
}

test('parseProxyInput parses standard and ip:port:user:pass formats', () => {
  assert.deepEqual(parseProxyInput('http://u1:p1@103.1.2.3:8080'), {
    proxyUrl: 'http://103.1.2.3:8080',
    username: 'u1',
    password: 'p1'
  });
  assert.deepEqual(parseProxyInput('socks5://10.0.0.2:1080'), {
    proxyUrl: 'socks5://10.0.0.2:1080',
    username: '',
    password: ''
  });
  assert.deepEqual(parseProxyInput('45.12.13.14:3128:myuser:my:pass'), {
    proxyUrl: 'http://45.12.13.14:3128',
    username: 'myuser',
    password: 'my:pass'
  });
  assert.throws(() => parseProxyInput('ftp://bad:21'));
});

test('ConfigStore persists accounts, bulk import, presets, and transfer stats', () => {
  const dir = makeTempDir();
  try {
    const store = new ConfigStore(dir);
    store.load();

    store.upsertProxyGroup({ id: 'px1', name: 'Proxy 1', rawProxy: '10.1.1.1:8080:u:p' });
    const bulk = store.bulkImportAccounts(
      '# comment line\nmain01|passM|MAIN|direct|DaiCa\nclone01|pass1\nclone02|pass2|CLONE|px1\nclone01|dup',
      { role: 'CLONE', proxyGroupId: 'direct' }
    );
    assert.equal(bulk.added.length, 3);
    assert.deepEqual(bulk.skipped, ['clone01']);
    assert.equal(store.listAccounts().find((a) => a.username === 'clone01').autoConfig.thapOrbitSpeed, 'FAST');

    const updated = store.applyPresetToClones({
      autoConfig: { onlyTowerHetAction: 'SAT_THU', stUseMax: 25, thapOrbitSpeed: 'TURBO' },
      transferConfig: { keepKnb: 250, sendKnbThreshold: 1000 }
    });
    assert.equal(updated, 2);

    const store2 = new ConfigStore(dir);
    store2.load();
    const cl1 = store2.listAccounts().find((a) => a.username === 'clone01');
    assert.equal(cl1.autoConfig.onlyTowerHetAction, 'SAT_THU');
    assert.equal(cl1.autoConfig.stUseMax, 25);
    assert.equal(cl1.autoConfig.thapOrbitSpeed, 'TURBO');
    assert.equal(cl1.transferConfig.keepKnb, 250);
    assert.equal(cl1.transferConfig.sendKnbThreshold, 1000);

    store2.recordTransferStats(cl1.id, { knb: 1500, items: 4 });
    assert.equal(store2.getAccount(cl1.id).stats.totalKnbSent, 1500);
    assert.equal(store2.getAccount(cl1.id).stats.totalItemsSent, 4);

    assert.equal(cl1.autoConfig.dungDaiHongBao, true);
    store2.resetAllTransferStats();
    assert.equal(store2.getAccount(cl1.id).stats.totalKnbSent, 0);
    assert.equal(store2.getAccount(cl1.id).stats.totalItemsSent, 0);
    assert.equal(store2.getAccount(cl1.id).stats.totalTransfers, 0);

    // Apply Auto config to ALL accounts (both MAIN and CLONE)
    const allCount = store2.applyAutoToAllAccounts({ farmMap: 'Vi sơn đảo', knbMua: 5 });
    assert.equal(allCount, 3);
    const mainAcc = store2.listAccounts().find((a) => a.role === 'MAIN');
    const cloneAcc = store2.listAccounts().find((a) => a.username === 'clone02');
    assert.equal(mainAcc.autoConfig.farmMap, 'Vi sơn đảo');
    assert.equal(mainAcc.autoConfig.knbMua, 5);
    assert.equal(cloneAcc.autoConfig.farmMap, 'Vi sơn đảo');
    assert.equal(cloneAcc.autoConfig.knbMua, 5);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('normalizeDoiNguyenLieu preserves checked event order and strips __ALL_OTHERS__ without forcing DHB first', () => {
  assert.deepEqual(
    normalizeDoiNguyenLieu(['__ALL_OTHERS__', 'Hồng Bao', 'Đại Hồng Bao', 'Tiên Thảo Lộ', 'tiểu hồng bao']),
    ['Hồng Bao', 'Đại Hồng Bao', 'Tiên Thảo Lộ']
  );
  assert.deepEqual(
    normalizeDoiNguyenLieu(['*', 'Tiên Thảo Lộ', 'Quế Hoa Tửu']),
    ['Tiên Thảo Lộ', 'Quế Hoa Tửu']
  );
});

test('ShiftScheduler enforces <= 8 acc/IP and rotates 1 Main + 15 Clones into balanced shifts', () => {
  const accounts = [
    { id: 'main', username: 'main', role: 'MAIN', proxyGroupId: 'direct', enabled: true, shiftGroup: 0 }
  ];
  for (let i = 1; i <= 15; i++) {
    accounts.push({
      id: `c${i}`,
      username: `c${i}`,
      role: 'CLONE',
      proxyGroupId: 'direct',
      enabled: true,
      shiftGroup: 0
    });
  }
  const proxyGroups = [{ id: 'direct', name: 'IP Gốc', proxyUrl: '', maxOnline: 2 }];
  const plan = buildShiftPlan(accounts, proxyGroups, { maxAccountsPerIp: 2, shiftRotationEnabled: true });
  const direct = plan.get('direct');

  assert.equal(direct.needsRotation, true);
  // 1 pinned main + max 1 clone per shift => 15 clones = 15 shifts under 2 acc/IP limit
  assert.equal(direct.shifts.length, 15);
  for (const sh of direct.shifts) {
    assert.ok(sh.length <= MAX_ACCOUNTS_PER_IP);
    assert.ok(sh.some((a) => a.id === 'main'));
  }

  // Guard check: 2 running on direct blocks the 3rd
  const running2 = accounts.slice(0, 2);
  const blockRes = canStartAccountOnIp({
    targetAccount: accounts[2],
    runningAccounts: running2,
    proxyGroups,
    settings: { maxAccountsPerIp: 2 }
  });
  assert.equal(blockRes.allowed, false);

  // Account on another proxy is allowed simultaneously
  const otherProxyAcc = { id: 'px', username: 'px', role: 'CLONE', proxyGroupId: 'proxy2', enabled: true };
  const allowRes = canStartAccountOnIp({
    targetAccount: otherProxyAcc,
    runningAccounts: running2,
    proxyGroups: [...proxyGroups, { id: 'proxy2', name: 'Proxy 2', maxOnline: 2 }],
    settings: { maxAccountsPerIp: 2 }
  });
  assert.equal(allowRes.allowed, true);
});

test('compactFarmPreset and dailyProgress persistence work correctly', () => {
  const preset = compactFarmPreset();
  assert.equal(preset.dt, true);
  assert.equal(preset.pb, true);
  assert.equal(preset.knbMua, 1000);
  assert.deepEqual(preset.doiNguyenLieu, ['Đại Hồng Bao']);
  assert.equal(preset.dungDaiHongBao, true);
  assert.equal(preset.st, false);
  assert.equal(preset.tbk, false);
  assert.equal(preset.thap, false);
  assert.equal(preset.pd, false);

  const dir = makeTempDir();
  try {
    const store = new ConfigStore(dir);
    store.load();
    const acc = store.upsertAccount({ username: 'farm01', password: '123', role: 'CLONE' });
    store.markAccountFarmDone(acc.id, '2026-12-10');
    store.markAccountBossSlotDone(acc.id, '2026-12-10_720', '2026-12-10');
    store.markAccountBossSlotDone(acc.id, '2026-12-10_720', '2026-12-10'); // dedup

    const store2 = new ConfigStore(dir);
    store2.load();
    const loaded = store2.getAccount(acc.id);
    assert.equal(loaded.dailyProgress.farmDoneDate, '2026-12-10');
    assert.deepEqual(loaded.dailyProgress.bossHkSlotsDone, ['2026-12-10_720']);
    assert.equal(loaded.dailyProgress.bossHkKillsToday, 1);

    const resetN = store2.resetDailyProgress();
    assert.equal(resetN, 1);
    assert.equal(store2.getAccount(acc.id).dailyProgress.farmDoneDate, '');
    assert.equal(store2.getAccount(acc.id).dailyProgress.bossHkKillsToday, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('getBossHkWindow and normalizeSlotId resolve 12:00 & 20:00 daily slots and ad-hoc Admin Boss accurately (GMT+7)', () => {
  const vnTimeMs = (y, m, d, hh, mm) => Date.UTC(y, m - 1, d, hh, mm, 0) - 7 * 3600_000;

  assert.equal(normalizeSlotId('2026-01-05_720'), '2026-1-5_720');
  assert.equal(normalizeSlotId('2026-1-5_720'), '2026-1-5_720');

  const prep12 = getBossHkWindow(vnTimeMs(2026, 12, 10, 11, 57), { prepMinutes: 3 });
  assert.equal(prep12.active, true);
  assert.equal(prep12.phase, 'PREP');
  assert.equal(prep12.label, '12:00');
  assert.equal(prep12.slotId, '2026-12-10_720');

  const fight12 = getBossHkWindow(vnTimeMs(2026, 12, 10, 12, 25), { prepMinutes: 3 });
  assert.equal(fight12.active, true);
  assert.equal(fight12.phase, 'FIGHT');
  assert.equal(fight12.minutesRemaining, 5);

  const idleMid = getBossHkWindow(vnTimeMs(2026, 12, 10, 12, 30), { prepMinutes: 3 });
  assert.equal(idleMid.active, false);
  assert.equal(idleMid.phase, 'IDLE');
  assert.equal(idleMid.nextLabel, '20:00');
  assert.equal(idleMid.minutesUntilNext, (20 * 60) - (12 * 60 + 30));

  const adHocStart = vnTimeMs(2026, 12, 10, 15, 0);
  const adHocPrep = getBossHkWindow(adHocStart - 2 * 60_000, {
    prepMinutes: 3,
    adHocWindow: { startsAt: adHocStart, endsAt: adHocStart + 30 * 60_000 }
  });
  assert.equal(adHocPrep.active, true);
  assert.equal(adHocPrep.adHoc, true);
  assert.equal(adHocPrep.phase, 'PREP');

  const idleLate = getBossHkWindow(vnTimeMs(2026, 12, 10, 20, 31), { prepMinutes: 3 });
  assert.equal(idleLate.active, false);
  assert.equal(idleLate.nextLabel, '12:00');
});

test('evaluateAccountFarmDone handles settle delay, DHB bag, insufficient gold, and timeout', () => {
  const vnDate = '2026-12-10';
  const now = 1_700_000_200_000;
  const account = {
    id: 'a1',
    autoConfig: compactFarmPreset(),
    dailyProgress: { farmDoneDate: '' }
  };
  const settings = { maxMinutesPerAccount: 120 };

  // Settling guard (< 60s)
  assert.equal(
    evaluateAccountFarmDone({
      account,
      runtime: { status: 'RUNNING', autoInstalled: true, startedAt: now - 20_000, telemetry: { dtDone: true, pbDone: true, knbDone: 1000, dhbDone: 1, dhbInBag: 0 } },
      settings,
      vnDate,
      nowMs: now
    }).done,
    false
  );

  // Blocked while Đại Hồng Bao is still in bag unopened
  assert.equal(
    evaluateAccountFarmDone({
      account,
      runtime: { status: 'RUNNING', autoInstalled: true, startedAt: now - 120_000, telemetry: { dtDone: true, pbDone: true, knbDone: 1000, dhbDone: 1, dhbInBag: 1 } },
      settings,
      vnDate,
      nowMs: now
    }).done,
    false
  );

  // Allowed when gold < 10000 even if knbDone < knbCap
  const resLowGold = evaluateAccountFarmDone({
    account,
    runtime: { status: 'RUNNING', autoInstalled: true, startedAt: now - 120_000, telemetry: { dtDone: true, pbDone: true, knbDone: 350, goldNow: 4500, dhbDone: 1, dhbInBag: 0 } },
    settings,
    vnDate,
    nowMs: now
  });
  assert.equal(resLowGold.done, true);
  assert.equal(resLowGold.reason, 'COMPLETE');
  assert.deepEqual(resLowGold.waitingFor, []);

  // Waiting for PB only
  const resWaitPb = evaluateAccountFarmDone({
    account,
    runtime: { status: 'RUNNING', autoInstalled: true, startedAt: now - 120_000, telemetry: { dtDone: true, pbDone: false, knbDone: 1000, dhbDone: 1, dhbInBag: 0 } },
    settings,
    vnDate,
    nowMs: now
  });
  assert.equal(resWaitPb.done, false);
  assert.deepEqual(resWaitPb.waitingFor, ['PB']);

  // Complete when dtDone + pbDone + knbDone + dhbDone + dhbInBag===0
  const resDoneAll = evaluateAccountFarmDone({
    account,
    runtime: { status: 'RUNNING', autoInstalled: true, startedAt: now - 120_000, telemetry: { dtDone: true, pbDone: true, knbDone: 1000, dhbDone: 1, dhbInBag: 0 } },
    settings,
    vnDate,
    nowMs: now
  });
  assert.equal(resDoneAll.done, true);
  assert.deepEqual(resDoneAll.waitingFor, []);

  // Manual/other-app KNB completion flag + evAllDone
  const resManualFlag = evaluateAccountFarmDone({
    account,
    runtime: { status: 'RUNNING', autoInstalled: true, startedAt: now - 70_000, telemetry: { dtDone: true, pbDone: true, knbDone: 0, knbFlagDone: true, dhbDone: 0, evAllDone: true, dhbInBag: 0 } },
    settings,
    vnDate,
    nowMs: now
  });
  assert.equal(resManualFlag.done, true);

  // knbAffordable > 0 does NOT falsely finish, while knbAffordable === 0 waits for knbSynced before 120s
  const resCanAfford = evaluateAccountFarmDone({
    account,
    runtime: { status: 'RUNNING', autoInstalled: true, startedAt: now - 70_000, telemetry: { dtDone: true, pbDone: true, knbDone: 0, knbAffordable: 50, knbSynced: false, dhbDone: 1, dhbInBag: 0 } },
    settings,
    vnDate,
    nowMs: now
  });
  assert.equal(resCanAfford.done, false);
  assert.deepEqual(resCanAfford.waitingFor, ['KNB']);

  const resCantAffordUnsynced = evaluateAccountFarmDone({
    account,
    runtime: { status: 'RUNNING', autoInstalled: true, startedAt: now - 70_000, telemetry: { dtDone: true, pbDone: true, knbDone: 0, knbAffordable: 0, knbSynced: false, dhbDone: 1, dhbInBag: 0 } },
    settings,
    vnDate,
    nowMs: now
  });
  assert.equal(resCantAffordUnsynced.done, false);

  const resCantAffordSynced = evaluateAccountFarmDone({
    account,
    runtime: { status: 'RUNNING', autoInstalled: true, startedAt: now - 70_000, telemetry: { dtDone: true, pbDone: true, knbDone: 0, knbAffordable: 0, knbSynced: true, dhbDone: 0, dhbUnavailable: true, dhbInBag: 0 } },
    settings,
    vnDate,
    nowMs: now
  });
  assert.equal(resCantAffordSynced.done, true);

  // Level < 20 exempts DT and KNB
  const resLowLevel = evaluateAccountFarmDone({
    account,
    runtime: { status: 'RUNNING', autoInstalled: true, startedAt: now - 70_000, telemetry: { level: 15, dtDone: false, pbDone: true, knbDone: 0, knbAffordable: 10, dhbDone: 1, dhbInBag: 0 } },
    settings,
    vnDate,
    nowMs: now
  });
  assert.equal(resLowLevel.done, true);

  // Chỉ Leo Tháp (thapNeDon: true) + Né quái (ORBIT) waits solely for towerDone
  const accOnlyTower = {
    id: 't1',
    autoConfig: { ...compactFarmPreset(), thapNeDon: true, thapAfterMode: 'ORBIT', thapNeDonStyle: 'RANGED' },
    dailyProgress: { farmDoneDate: '' }
  };
  const resOnlyTowerWait = evaluateAccountFarmDone({
    account: accOnlyTower,
    runtime: { status: 'RUNNING', autoInstalled: true, startedAt: now - 70_000, telemetry: { dtDone: false, pbDone: false, towerDone: false } },
    settings,
    vnDate,
    nowMs: now
  });
  assert.equal(resOnlyTowerWait.done, false);
  assert.deepEqual(resOnlyTowerWait.waitingFor, ['Leo Tháp']);

  const resOnlyTowerDone = evaluateAccountFarmDone({
    account: accOnlyTower,
    runtime: { status: 'RUNNING', autoInstalled: true, startedAt: now - 70_000, telemetry: { dtDone: false, pbDone: false, towerDone: true } },
    settings,
    vnDate,
    nowMs: now
  });
  assert.equal(resOnlyTowerDone.done, true);

  // Xong hoạt động → Leo Tháp (afterDailyEnabled: true, thap: true, afterDailyFarm: false) waits for Leo Tháp after daily tasks finish
  const accAfterTower = {
    id: 't2',
    autoConfig: { ...compactFarmPreset(), afterDailyEnabled: true, afterDailyFarm: false, thap: true, thapAfterMode: 'ORBIT' },
    dailyProgress: { farmDoneDate: '' }
  };
  const resAfterTowerWait = evaluateAccountFarmDone({
    account: accAfterTower,
    runtime: { status: 'RUNNING', autoInstalled: true, startedAt: now - 70_000, telemetry: { dtDone: true, pbDone: true, knbDone: 1000, dhbDone: 1, dhbInBag: 0, towerDone: false } },
    settings,
    vnDate,
    nowMs: now
  });
  assert.equal(resAfterTowerWait.done, false);
  assert.deepEqual(resAfterTowerWait.waitingFor, ['Leo Tháp']);

  const resAfterTowerDone = evaluateAccountFarmDone({
    account: accAfterTower,
    runtime: { status: 'RUNNING', autoInstalled: true, startedAt: now - 70_000, telemetry: { dtDone: true, pbDone: true, knbDone: 1000, dhbDone: 1, dhbInBag: 0, towerDone: true } },
    settings,
    vnDate,
    nowMs: now
  });
  assert.equal(resAfterTowerDone.done, true);

  // Timeout override after 120m
  const resTimeout = evaluateAccountFarmDone({
    account,
    runtime: { status: 'RUNNING', autoInstalled: true, startedAt: now - 125 * 60_000, telemetry: { dtDone: false } },
    settings,
    vnDate,
    nowMs: now
  });
  assert.equal(resTimeout.done, true);
  assert.equal(resTimeout.reason, 'TIMEOUT');
});

test('selectNextAccountsForDynamicQueue caps at 8/IP, yields done MAIN, and wakes MAIN for mail sweep', () => {
  const vnDate = '2026-12-10';
  const proxyGroups = [{ id: 'direct', name: 'IP Gốc', maxOnline: 4 }];
  const accounts = [
    { id: 'main', username: 'main', role: 'MAIN', charName: 'DaiCa', proxyGroupId: 'direct', enabled: true, dailyProgress: { farmDoneDate: vnDate } }
  ];
  for (let i = 1; i <= 13; i++) {
    accounts.push({
      id: `c${i}`,
      username: `c${i}`,
      role: 'CLONE',
      proxyGroupId: 'direct',
      enabled: true,
      dailyProgress: { farmDoneDate: '' }
    });
  }

  // With Main done & no mail sweep pending, 2 slots go to clones c1..c2 (2 acc/IP cap)
  const q1 = selectNextAccountsForDynamicQueue({
    accounts,
    runningIds: new Set(),
    proxyGroups,
    settings: { maxAccountsPerIp: 2, maxConcurrentTabs: 4 },
    vnDate,
    pendingMainMailSweep: false
  });
  assert.equal(q1.toStart.length, 2);
  assert.equal(q1.toStart.some((x) => x.account.id === 'main'), false);
  assert.equal(q1.remainingTodayCount, 13);

  // When 1 clone remains (12 done) and pendingMainMailSweep=true, wakes MAIN in mailSweepOnly mode within 2 acc/IP cap!
  for (let i = 1; i <= 12; i++) accounts[i].dailyProgress.farmDoneDate = vnDate;
  const q2 = selectNextAccountsForDynamicQueue({
    accounts,
    runningIds: new Set(),
    proxyGroups,
    settings: { maxAccountsPerIp: 2, maxConcurrentTabs: 4 },
    vnDate,
    pendingMainMailSweep: true
  });
  assert.equal(q2.toStart.length, 2);
  const mainEntry = q2.toStart.find((x) => x.account.id === 'main');
  assert.ok(mainEntry);
  assert.equal(mainEntry.mailSweepOnly, true);
});

test('selectBossHkWavePlan supports Method A (RELAY_WAVE on 1 IP) and Method B (ALL_GROUPS_BURST across proxies)', () => {
  const vnDate = '2026-12-10';
  const bossWindow = { active: true, phase: 'FIGHT', slotId: '2026-12-10_720' };

  // Method A: 14 accounts on 1 direct IP, fair rotation picks fewer kills today first (capped at 2 acc/IP)
  const directGroups = [{ id: 'direct', name: 'IP Gốc', maxOnline: 2 }];
  const accountsA = [];
  for (let i = 1; i <= 14; i++) {
    accountsA.push({
      id: `a${i}`,
      username: `a${i}`,
      role: i === 1 ? 'MAIN' : 'CLONE',
      proxyGroupId: 'direct',
      enabled: true,
      dailyProgress: {
        bossHkKillsDate: vnDate,
        bossHkSlotsDone: i <= 2 ? ['2026-12-10_720'] : [],
        bossHkKillsToday: i >= 10 ? 0 : 1
      }
    });
  }
  const planA = selectBossHkWavePlan({
    accounts: accountsA,
    runningAccounts: [accountsA[0], accountsA[1]], // a1 & a2 cleared slot -> should stop!
    proxyGroups: directGroups,
    settings: { maxAccountsPerIp: 2, maxConcurrentTabs: 4, bossHkMode: 'AUTO', bossHkBurstMaxTabs: 16 },
    bossWindow,
    vnDate
  });
  assert.equal(planA.effectiveMode, 'RELAY_WAVE');
  assert.equal(planA.toStop.length, 2);
  assert.equal(planA.toStart.length, 2);
  // Priority goes to accounts with bossHkKillsToday === 0 (a10..a14)
  assert.deepEqual(planA.toStart.slice(0, 2).map((a) => a.id), ['a10', 'a11']);

  // Method B: 14 accounts split across 2 proxies (2 acc/IP each -> 4 launched simultaneously!)
  const dualGroups = [
    { id: 'direct', name: 'IP Gốc', maxOnline: 2 },
    { id: 'px1', name: 'Proxy 1', maxOnline: 2 }
  ];
  const accountsB = accountsA.map((a, idx) => ({
    ...a,
    proxyGroupId: idx < 4 ? 'direct' : 'px1',
    dailyProgress: { bossHkKillsDate: vnDate, bossHkSlotsDone: [], bossHkKillsToday: 0 }
  }));
  const planB = selectBossHkWavePlan({
    accounts: accountsB,
    runningAccounts: [],
    proxyGroups: dualGroups,
    settings: { maxAccountsPerIp: 2, maxConcurrentTabs: 4, bossHkMode: 'AUTO', bossHkBurstMaxTabs: 16 },
    bossWindow,
    vnDate
  });
  assert.equal(planB.effectiveMode, 'ALL_GROUPS_BURST');
  assert.equal(planB.globalBossCap, 16);
  assert.equal(planB.toStart.length, 4);
});

test('keepRunningAfterDaily pins clones across shifts and keeps them eligible in DYNAMIC_QUEUE', () => {
  const groups = [{ id: 'direct', name: 'IP Gốc', maxOnline: 4 }];
  const vnDate = '2026-12-10';
  const accounts = [
    { id: 'c1', username: 'c1', role: 'CLONE', proxyGroupId: 'direct', enabled: true, keepRunningAfterDaily: true, dailyProgress: { farmDoneDate: vnDate } },
    { id: 'c2', username: 'c2', role: 'CLONE', proxyGroupId: 'direct', enabled: true, keepRunningAfterDaily: false, dailyProgress: { farmDoneDate: '' } },
    { id: 'c3', username: 'c3', role: 'CLONE', proxyGroupId: 'direct', enabled: true, keepRunningAfterDaily: false, dailyProgress: { farmDoneDate: '' } },
    { id: 'c4', username: 'c4', role: 'CLONE', proxyGroupId: 'direct', enabled: true, keepRunningAfterDaily: false, dailyProgress: { farmDoneDate: '' } },
    { id: 'c5', username: 'c5', role: 'CLONE', proxyGroupId: 'direct', enabled: true, keepRunningAfterDaily: false, dailyProgress: { farmDoneDate: '' } }
  ];

  const shiftPlan = buildShiftPlan(accounts, groups, { maxAccountsPerIp: 4, shiftRotationEnabled: true });
  const directPlan = shiftPlan.get('direct');
  assert.equal(directPlan.pinnedMains.length, 1);
  assert.equal(directPlan.pinnedMains[0].id, 'c1');

  // Option 1: keepRunningAfterDaily (c1) reopens FIRST (with 1 running -> 1 slot left under 2 acc/IP)
  const q1 = selectNextAccountsForDynamicQueue({
    accounts,
    runningIds: new Set(['c2']),
    proxyGroups: groups,
    settings: { maxAccountsPerIp: 2, maxConcurrentTabs: 4 },
    vnDate,
    pendingMainMailSweep: false
  });
  assert.deepEqual(q1.toStart.map((x) => x.account.id), ['c1']);

  // Once only c1 is idle after all daily farm done, queue still starts/keeps c1 online
  const allDone = accounts.map((a) => ({ ...a, dailyProgress: { farmDoneDate: vnDate } }));
  const q2 = selectNextAccountsForDynamicQueue({
    accounts: allDone,
    runningIds: new Set(),
    proxyGroups: groups,
    settings: { maxAccountsPerIp: 4, maxConcurrentTabs: 4 },
    vnDate,
    pendingMainMailSweep: false
  });
  assert.deepEqual(q2.toStart.map((x) => x.account.id), ['c1']);
});

test('exportAccountsText, updateExisting bulk import, and unlimited bossHkMaxFightMinutes=0 work cleanly', () => {
  const dir = makeTempDir();
  try {
    const store = new ConfigStore(dir);
    store.load();
    assert.equal(store.getSettings().bossHkMaxFightMinutes, 0);
    const updatedSet = store.updateSettings({ bossHkMaxFightMinutes: 0 });
    assert.equal(updatedSet.bossHkMaxFightMinutes, 0);

    store.upsertProxyGroup({ id: 'px1', name: 'PX 1', rawProxy: '10.1.1.2:8080:u:p' });
    const first = store.bulkImportAccounts('acc1|pass1|CLONE|direct|NhanVat1|0\nacc2|pass2|MAIN|px1|DaiCa|1');
    assert.equal(first.added.length, 2);
    const id1 = first.added[0].id;
    store.markAccountFarmDone(id1, '2026-12-11');

    const exported = store.exportAccountsText();
    assert.ok(exported.includes('acc1|pass1|CLONE|direct|NhanVat1|0'));
    assert.ok(exported.includes('acc2|pass2|MAIN|px1|DaiCa|1'));

    // Re-import with edited fields + updateExisting=true preserves existing id & dailyProgress
    const edited = 'acc1|pass1New|MAIN|px1|NhanVatMoi|1\nacc3|pass3|CLONE|direct||1';
    const res = store.bulkImportAccounts(edited, {}, { updateExisting: true });
    assert.equal(res.added.length, 1);
    assert.equal(res.updated.length, 1);

    const store2 = new ConfigStore(dir);
    store2.load();
    const acc1Loaded = store2.getAccount(id1);
    assert.equal(acc1Loaded.password, 'pass1New');
    assert.equal(acc1Loaded.role, 'MAIN');
    assert.equal(acc1Loaded.proxyGroupId, 'px1');
    assert.equal(acc1Loaded.charName, 'NhanVatMoi');
    assert.equal(acc1Loaded.keepRunningAfterDaily, true);
    assert.equal(acc1Loaded.dailyProgress.farmDoneDate, '2026-12-11');

    // Reorder accounts by direction, orderedIds, and sortBy, verifying persistence
    store2.reorderAccounts({ accountId: id1, direction: 'down' });
    assert.deepEqual(store2.listAccounts().map((a) => a.username), ['acc2', 'acc1', 'acc3']);
    store2.reorderAccounts({ sortBy: 'username' });
    assert.deepEqual(store2.listAccounts().map((a) => a.username), ['acc1', 'acc2', 'acc3']);
    store2.reorderAccounts({ sortBy: 'role_keep' });
    assert.deepEqual(store2.listAccounts().map((a) => a.username), ['acc1', 'acc2', 'acc3']); // acc1 & acc2 MAIN, acc3 CLONE keepRunning
    const ids = store2.listAccounts().map((a) => a.id);
    store2.reorderAccounts({ orderedIds: [ids[2], ids[0], ids[1]] });
    const store3 = new ConfigStore(dir);
    store3.load();
    assert.deepEqual(store3.listAccounts().map((a) => a.username), ['acc3', 'acc1', 'acc2']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Rolling Phase 2 Tower + 24h Speed Evaluation + Lien Dau daily gate work coherently', () => {
  const dir = makeTempDir();
  try {
    const vnDate = '2026-12-11';
    const now = 1_765_440_000_000;
    const store = new ConfigStore(dir);
    store.load();

    // Update EMA tower metrics + mark done + resetDailyProgress preserves historical speedFpm & towerFirstMeasureAt
    const tAcc = store.upsertAccount({
      username: 't_ema',
      password: '123',
      autoConfig: { thapNeDon: true, lienDau: true, lienDauMua: 2 }
    });
    assert.equal(store.getAccount(tAcc.id).autoConfig.lienDau, true);
    assert.equal(store.getAccount(tAcc.id).autoConfig.lienDauMua, 2);
    assert.equal(store.getAccount(tAcc.id).autoConfig.uyThacWhenOut, false);
    assert.equal(store.getAccount(tAcc.id).autoConfig.treoMayToiManHinh, true);

    store.updateAccountTowerMetrics(tAcc.id, { speedFpm: 10, speedDate: vnDate, floorToday: 300, absFloor: 4300, nowMs: now });
    store.updateAccountTowerMetrics(tAcc.id, { speedFpm: 20, speedDate: vnDate, floorToday: 500, absFloor: 4500, nowMs: now + 60_000 });
    assert.equal(store.getAccount(tAcc.id).dailyProgress.towerSpeedFpm, 13.5); // 0.65*10 + 0.35*20
    assert.equal(store.getAccount(tAcc.id).dailyProgress.towerFloorToday, 500);
    assert.equal(store.getAccount(tAcc.id).dailyProgress.towerAbsFloor, 4500);
    assert.equal(store.getAccount(tAcc.id).dailyProgress.towerFirstMeasureAt, now);
    store.markAccountTowerDone(tAcc.id, vnDate);
    assert.equal(store.getAccount(tAcc.id).dailyProgress.towerDoneDate, vnDate);
    assert.equal(store.getAccount(tAcc.id).dailyProgress.farmDoneDate, vnDate);
    store.clearAccountTowerDone(tAcc.id, { floorToday: 0 });
    assert.equal(store.getAccount(tAcc.id).dailyProgress.towerDoneDate, '');
    assert.equal(store.getAccount(tAcc.id).dailyProgress.farmDoneDate, '');
    assert.equal(store.getAccount(tAcc.id).dailyProgress.towerFloorToday, 0);
    store.markAccountTowerDone(tAcc.id, vnDate);
    assert.equal(store.getAccount(tAcc.id).dailyProgress.towerDoneDate, vnDate);
    store.markAccountUyThac(tAcc.id, now + 120_000);
    assert.equal(store.getAccount(tAcc.id).dailyProgress.lastUyThacAt, now + 120_000);
    store.resetDailyProgress(tAcc.id);
    assert.equal(store.getAccount(tAcc.id).dailyProgress.towerDoneDate, '');
    assert.equal(store.getAccount(tAcc.id).dailyProgress.towerFloorToday, 0);
    assert.equal(store.getAccount(tAcc.id).dailyProgress.towerSpeedFpm, 13.5);
    assert.equal(store.getAccount(tAcc.id).dailyProgress.towerFirstMeasureAt, now);

    // Liên Đấu gates Phase 1 completion when enabled
    const dailyLdAcc = {
      id: 'c_ld',
      username: 'c_ld',
      enabled: true,
      autoConfig: { ...compactFarmPreset(), lienDau: true, lienDauMua: 2, thap: true, afterDailyEnabled: true, afterDailyFarm: false },
      dailyProgress: { farmDoneDate: '' }
    };
    const rtPendingLd = {
      status: 'RUNNING',
      autoInstalled: true,
      startedAt: now - 180_000,
      telemetry: { dtDone: true, pbDone: true, knbDone: 1000, knbRem: 0, dhbDone: 1, dhbInBag: 0, lienDauDone: false, towerDone: false }
    };
    const pendingLdRes = evaluateAccountFarmDone({
      account: dailyLdAcc,
      runtime: rtPendingLd,
      settings: { maxMinutesPerAccount: 120 },
      vnDate,
      nowMs: now,
      deferTower: false
    });
    assert.equal(pendingLdRes.done, false);
    assert.equal(pendingLdRes.phase1Done, false);
    assert.deepEqual(pendingLdRes.waitingFor, ['Liên Đấu', 'Leo Tháp']);

    // Once Liên Đấu finishes, Phase 1 is done and account enters rolling Phase 2 Tower without yielding
    const rtDoneDailyWithLd = {
      status: 'RUNNING',
      autoInstalled: true,
      startedAt: now - 180_000,
      telemetry: { dtDone: true, pbDone: true, knbDone: 1000, knbRem: 0, dhbDone: 1, dhbInBag: 0, lienDauDone: true, towerDone: false }
    };
    const rollingPhase2Res = evaluateAccountFarmDone({
      account: dailyLdAcc,
      runtime: rtDoneDailyWithLd,
      settings: { maxMinutesPerAccount: 120 },
      vnDate,
      nowMs: now,
      deferTower: false
    });
    assert.equal(rollingPhase2Res.done, false);
    assert.equal(rollingPhase2Res.phase1Done, true);
    assert.equal(rollingPhase2Res.reason, 'TOWER_CLIMBING');
    assert.deepEqual(rollingPhase2Res.waitingFor, ['Leo Tháp']);

    // Rolling queue starts Phase 1 daily account FIRST, and also starts Tower accounts in leftover free slots
    const groups = [{ id: 'direct', name: 'IP Gốc', maxOnline: 4 }];
    const p1Accounts = [
      { id: 'onlyT', username: 'onlyT', role: 'CLONE', proxyGroupId: 'direct', enabled: true, autoConfig: { thapNeDon: true }, dailyProgress: {} },
      { id: 'd1', username: 'd1', role: 'CLONE', proxyGroupId: 'direct', enabled: true, autoConfig: { dt: true, thapNeDon: false }, dailyProgress: {} }
    ];
    const qRolling = selectNextAccountsForDynamicQueue({
      accounts: p1Accounts,
      runningIds: new Set(),
      proxyGroups: groups,
      settings: { maxAccountsPerIp: 4, maxConcurrentTabs: 2 },
      vnDate,
      nowMs: now
    });
    assert.equal(qRolling.inTowerPhase, false);
    assert.deepEqual(qRolling.toStart.map((x) => x.account.id), ['d1', 'onlyT']);

    // Immediate speed evaluation without waiting 24h: tiers FAST / MEDIUM / SLOW & immediate swaps
    const firstAt = now - 600_000;
    const day1Accounts = [
      { id: 'slow1', username: 'slow1', role: 'CLONE', proxyGroupId: 'direct', enabled: true, autoConfig: { thapNeDon: true }, dailyProgress: { farmDoneDate: vnDate, towerSpeedFpm: 4.0, towerSpeedDate: vnDate, towerFirstMeasureAt: firstAt } },
      { id: 'fast1', username: 'fast1', role: 'CLONE', proxyGroupId: 'direct', enabled: true, autoConfig: { thapNeDon: true }, dailyProgress: { farmDoneDate: vnDate, towerSpeedFpm: 12.5, towerSpeedDate: vnDate, towerFirstMeasureAt: firstAt } },
      { id: 'mid1', username: 'mid1', role: 'CLONE', proxyGroupId: 'direct', enabled: true, autoConfig: { thapNeDon: true }, dailyProgress: { farmDoneDate: vnDate, towerSpeedFpm: 7.0, towerSpeedDate: vnDate, towerFirstMeasureAt: firstAt } }
    ];
    const evalDay1 = computeTowerSpeedEvaluation(day1Accounts, vnDate, now);
    assert.equal(evalDay1.evalReady, true);
    assert.equal(evalDay1.byAccountId.get('fast1').tier, 'FAST');
    assert.equal(evalDay1.byAccountId.get('mid1').tier, 'MEDIUM');
    assert.equal(evalDay1.byAccountId.get('slow1').tier, 'SLOW');

    const rts = new Map([
      ['slow1', { status: 'RUNNING', towerSampleReady: true, towerLiveFpm: 4.0, towerLatestFloor: 250, towerMeasureStartAt: now - 240_000 }]
    ]);
    const swapDay1 = selectTowerSpeedSwapPlan({
      accounts: day1Accounts,
      runningAccounts: [day1Accounts[0]],
      runtimesById: rts,
      proxyGroups: groups,
      settings: { maxAccountsPerIp: 4, maxConcurrentTabs: 1 },
      vnDate,
      nowMs: now
    });
    assert.equal(swapDay1.swaps.length, 1);
    assert.equal(swapDay1.swaps[0].stopAccount.id, 'slow1');
    assert.equal(swapDay1.swaps[0].startAccount.id, 'fast1');

    // Pinned account (keepRunningAfterDaily) gets PINNED tier (excluded from ranking) & protected from swaps
    const after24hNow = firstAt + TOWER_EVAL_MIN_AGE_MS + 60_000;
    const day2Accounts = [
      { ...day1Accounts[0] },
      { ...day1Accounts[1] },
      { ...day1Accounts[2] },
      { id: 'keepSlow', username: 'keepSlow', role: 'CLONE', proxyGroupId: 'direct', enabled: true, keepRunningAfterDaily: true, autoConfig: { thapNeDon: true }, dailyProgress: { farmDoneDate: vnDate, towerSpeedFpm: 2.0, towerSpeedDate: vnDate, towerFirstMeasureAt: firstAt } },
      { id: 'nearTop', username: 'nearTop', role: 'CLONE', proxyGroupId: 'direct', enabled: true, autoConfig: { thapNeDon: true }, dailyProgress: { farmDoneDate: vnDate, towerSpeedFpm: 3.0, towerSpeedDate: vnDate, towerFirstMeasureAt: firstAt } }
    ];

    const evalDay2 = computeTowerSpeedEvaluation(day2Accounts, vnDate, after24hNow);
    assert.equal(evalDay2.evalReady, true);
    assert.equal(evalDay2.byAccountId.get('fast1').tier, 'FAST');
    assert.equal(evalDay2.byAccountId.get('mid1').tier, 'FAST');
    assert.equal(evalDay2.byAccountId.get('slow1').tier, 'MEDIUM');
    assert.equal(evalDay2.byAccountId.get('nearTop').tier, 'SLOW');
    assert.equal(evalDay2.byAccountId.get('keepSlow').tier, 'SLOW');
    assert.equal(evalDay2.byAccountId.get('keepSlow').pinned, true);
    assert.ok(evalDay2.byAccountId.get('keepSlow').label.startsWith('📌 '));

    // Boss HK speed evaluation & wave ordering (pinned still ranked in tiers, still prioritized in wave)
    const bossTestAccs = [
      { id: 'bSlow', username: 'bSlow', role: 'CLONE', proxyGroupId: 'direct', enabled: true, dailyProgress: { bossAvgSec: 420, lastLevel: 40 } },
      { id: 'bFast', username: 'bFast', role: 'CLONE', proxyGroupId: 'direct', enabled: true, dailyProgress: { bossAvgSec: 45, lastLevel: 65 } },
      { id: 'bMid', username: 'bMid', role: 'CLONE', proxyGroupId: 'direct', enabled: true, dailyProgress: { bossAvgSec: 120, lastLevel: 50 } },
      { id: 'bPin', username: 'bPin', role: 'CLONE', proxyGroupId: 'direct', enabled: true, keepRunningAfterDaily: true, dailyProgress: { bossAvgSec: 600, lastLevel: 72 } }
    ];
    const bossEval = computeBossSpeedEvaluation(bossTestAccs);
    assert.equal(bossEval.byAccountId.get('bFast').tier, 'FAST');
    assert.equal(bossEval.byAccountId.get('bMid').tier, 'MEDIUM');
    assert.equal(bossEval.byAccountId.get('bSlow').tier, 'MEDIUM');
    assert.equal(bossEval.byAccountId.get('bPin').tier, 'SLOW');
    assert.equal(bossEval.byAccountId.get('bPin').pinned, true);

    const lvlEval = computeLevelEvaluation(bossTestAccs);
    assert.equal(lvlEval.byAccountId.get('bPin').rank, 1);
    assert.equal(lvlEval.byAccountId.get('bPin').tier, 'FAST');
    assert.equal(lvlEval.byAccountId.get('bPin').lvl, 72);
    assert.equal(lvlEval.byAccountId.get('bSlow').rank, 4);

    const bossPlan = selectBossHkWavePlan({
      accounts: bossTestAccs,
      runningAccounts: [],
      proxyGroups: groups,
      settings: { maxConcurrentTabs: 4 },
      bossWindow: { active: true, slotId: `${vnDate}_720` },
      vnDate
    });
    assert.deepEqual(bossPlan.toStart.map((a) => a.id), ['bPin', 'bFast']);

    const qPreview = computeQueueOrderPreview({
      accounts: day2Accounts,
      runningIds: new Set(),
      proxyGroups: groups,
      settings: { maxAccountsPerIp: 4, maxConcurrentTabs: 2 },
      bossWindow: { active: true, slotId: `${vnDate}_720` },
      vnDate,
      nowMs: after24hNow
    });
    assert.equal(qPreview.dailyQueue[0].id, 'keepSlow');
    assert.equal(qPreview.dailyQueue[1].id, 'fast1');

    const rtsDay2 = new Map([
      ['slow1', { status: 'RUNNING', towerSampleReady: true, towerLiveFpm: 4.0, towerLatestFloor: 250, towerMeasureStartAt: after24hNow - 240_000 }],
      ['keepSlow', { status: 'RUNNING', towerSampleReady: true, towerLiveFpm: 2.0, towerLatestFloor: 150, towerMeasureStartAt: after24hNow - 240_000 }],
      ['nearTop', { status: 'RUNNING', towerSampleReady: true, towerLiveFpm: 3.0, towerLatestFloor: TOWER_PROTECT_FLOOR + 10, towerMeasureStartAt: after24hNow - 240_000 }]
    ]);
    const swapRes = selectTowerSpeedSwapPlan({
      accounts: day2Accounts,
      runningAccounts: [day2Accounts[0], day2Accounts[3], day2Accounts[4]],
      runtimesById: rtsDay2,
      proxyGroups: groups,
      settings: { maxAccountsPerIp: 4, maxConcurrentTabs: 3 },
      vnDate,
      nowMs: after24hNow
    });
    // keepSlow protected (keepRunningAfterDaily), nearTop protected (>=900f) -> slow1 evicted for fast1
    assert.equal(swapRes.swaps.length, 1);
    assert.equal(swapRes.swaps[0].stopAccount.id, 'slow1');
    assert.equal(swapRes.swaps[0].startAccount.id, 'fast1');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Server-Truth First: strict daily gates (PB, KNB, DHB bag, Event, TBK, ST) and farmDoneDate self-healing', () => {
  const dir = makeTempDir();
  try {
    const vnDate = '2026-12-11';
    const now = 1_765_440_000_000;
    const store = new ConfigStore(dir);
    store.load();

    const acc = store.upsertAccount({
      username: 'srv_truth',
      password: '123',
      role: 'CLONE',
      autoConfig: {
        ...compactFarmPreset(),
        tbk: true,
        st: true,
        lienDau: true,
        qua: true,
        khan: true
      }
    });

    // 1. Server telemetry proves PB has 4 turns left, 2 DHB in bag, TBK has 25p left, ST has 3 LB -> CANNOT finish!
    const rtIncomplete = {
      status: 'RUNNING',
      autoInstalled: true,
      startedAt: now - 180_000,
      telemetry: {
        level: 150,
        dtDone: false,
        daTauQuest: '120/200',
        pbDone: false,
        pbRem: 4,
        pbServerConfirmed: true,
        knbDone: 200,
        knbRem: 800,
        knbAffordable: 500,
        knbServerConfirmed: true,
        dhbDone: 0,
        dhbInBag: 2,
        dhbBagServerConfirmed: true,
        evActive: true,
        evServerConfirmed: true,
        tbkDone: false,
        tbkRemMin: 25,
        tbkServerConfirmed: true,
        stDone: false,
        stLb: 3,
        lienDauDone: false,
        lienDauRem: 5,
        quaDone: false,
        khanDone: false
      }
    };
    const resInc = evaluateAccountFarmDone({
      account: acc,
      runtime: rtIncomplete,
      settings: { maxMinutesPerAccount: 120 },
      vnDate,
      nowMs: now
    });
    assert.equal(resInc.done, false);
    assert.equal(resInc.phase1Done, false);
    assert.deepEqual(resInc.waitingFor, [
      'DT',
      'PB (còn 4)',
      'KNB',
      'ĐHB',
      'Mở ĐHB (2)',
      'Liên Đấu',
      'TBK (25p)',
      'Sát Thủ (3 LB)',
      'Quà',
      'Khấn'
    ]);

    // 2. Self-healing detects stale farmDoneDate when server reports remaining tasks & store.clearAccountFarmDone clears it
    store.markAccountFarmDone(acc.id, vnDate);
    const savedAcc = store.getAccount(acc.id);
    const incCheck = hasIncompleteServerConfirmedDaily(savedAcc, rtIncomplete.telemetry);
    assert.equal(incCheck.incomplete, true);
    assert.ok(incCheck.reasons.includes('PB (còn 4)'));
    assert.ok(incCheck.reasons.includes('Mở ĐHB (2)'));
    assert.ok(incCheck.reasons.includes('TBK (25p)'));
    assert.equal(store.clearAccountFarmDone(acc.id), true);
    assert.equal(store.getAccount(acc.id).dailyProgress.farmDoneDate, '');

    // 3. Re-enabling a newly ticked daily activity on an account marked farmDoneDate also clears farmDoneDate
    store.markAccountFarmDone(acc.id, vnDate);
    assert.equal(store.getAccount(acc.id).dailyProgress.farmDoneDate, vnDate);
    store.applyPresetToClones({ accountIds: [acc.id], autoConfig: { pd: true, tbk: false } });
    // Now turn tbk back ON via upsertAccount -> clears farmDoneDate
    store.upsertAccount({ id: acc.id, username: acc.username, autoConfig: { tbk: true } });
    assert.equal(store.getAccount(acc.id).dailyProgress.farmDoneDate, '');

    // 4. Server confirms no seasonal event (evServerConfirmed=true, evActive=false) + all other tasks done -> cleanly COMPLETE
    const rtComplete = {
      status: 'RUNNING',
      autoInstalled: true,
      startedAt: now - 180_000,
      telemetry: {
        level: 150,
        dtDone: true,
        daTauQuest: '200/200 (Xong)',
        pbDone: true,
        pbRem: 0,
        pbServerConfirmed: true,
        knbDone: 1000,
        knbRem: 0,
        knbAffordable: 500,
        knbServerConfirmed: true,
        dhbDone: 0,
        dhbInBag: 0,
        dhbBagServerConfirmed: true,
        evActive: false,
        evServerConfirmed: true,
        tbkDone: true,
        tbkRemMin: 0,
        tbkServerConfirmed: true,
        stDone: true,
        stLb: 0,
        lienDauDone: true,
        lienDauRem: 0,
        quaDone: true,
        khanDone: true
      }
    };
    const resDone = evaluateAccountFarmDone({
      account: store.getAccount(acc.id),
      runtime: rtComplete,
      settings: { maxMinutesPerAccount: 120 },
      vnDate,
      nowMs: now
    });
    assert.equal(resDone.done, true);
    assert.equal(resDone.phase1Done, true);
    assert.equal(resDone.reason, 'COMPLETE');
    assert.deepEqual(resDone.waitingFor, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('manualPausedIds blocks auto-login across dynamic queue, boss HK wave & queue preview', () => {
  const accounts = [
    { id: 'a1', username: 'c1', role: 'CLONE', enabled: true, proxyGroupId: 'direct', autoConfig: { dt: true } },
    { id: 'a2', username: 'c2', role: 'CLONE', enabled: true, proxyGroupId: 'direct', autoConfig: { dt: true } }
  ];
  const dyn = selectNextAccountsForDynamicQueue({
    accounts,
    runningIds: new Set(),
    pausedIds: new Set(),
    manualPausedIds: new Set(['a1']),
    proxyGroups: [],
    settings: { maxAccountsPerIp: 4 },
    vnDate: '2026-12-14'
  });
  assert.deepEqual(dyn.toStart.map((x) => x.account.id), ['a2']);

  const boss = selectBossHkWavePlan({
    accounts,
    runningAccounts: [],
    pausedIds: new Set(),
    manualPausedIds: new Set(['a1']),
    proxyGroups: [],
    settings: {},
    bossWindow: { active: true, phase: 'FIGHT', slotId: '2026-12-14_720' },
    vnDate: '2026-12-14'
  });
  assert.deepEqual(boss.toStart.map((a) => a.id), ['a2']);
  assert.equal(boss.totalEnabled, 1);

  const preview = computeQueueOrderPreview({
    accounts,
    runningIds: new Set(),
    pausedIds: new Set(),
    manualPausedIds: new Set(['a1']),
    proxyGroups: [],
    settings: {},
    vnDate: '2026-12-14'
  });
  assert.deepEqual(preview.dailyQueue.map((x) => x.id), ['a2']);
});

test('ipCooldownUntil pauses ip_du accounts cleanly and re-enables them after cooldown expires', () => {
  const accounts = [
    { id: 'a1', username: 'c1', role: 'CLONE', enabled: true, proxyGroupId: 'direct', autoConfig: { dt: true } },
    { id: 'a2', username: 'c2', role: 'CLONE', enabled: true, proxyGroupId: 'direct', autoConfig: { dt: true } }
  ];
  const now = 1_765_500_000_000;
  const cooldown = new Map([['a1', now + 60_000]]);
  const blocked = selectNextAccountsForDynamicQueue({
    accounts,
    runningIds: new Set(),
    pausedIds: new Set(),
    proxyGroups: [],
    settings: { maxAccountsPerIp: 4 },
    vnDate: '2026-12-14',
    ipCooldownUntil: cooldown,
    nowMs: now
  });
  assert.deepEqual(blocked.toStart.map((x) => x.account.id), ['a2']);

  const resumed = selectNextAccountsForDynamicQueue({
    accounts,
    runningIds: new Set(),
    pausedIds: new Set(),
    proxyGroups: [],
    settings: { maxAccountsPerIp: 4 },
    vnDate: '2026-12-14',
    ipCooldownUntil: cooldown,
    nowMs: now + 61_000
  });
  assert.deepEqual(resumed.toStart.map((x) => x.account.id), ['a1', 'a2']);
});

test('KEEP_ALL_RUNNING persists setting, keeps completed & MAIN accounts queued up to IP/tab caps, respects manualPausedIds, and disables tower swap', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clone-pc-keepall-'));
  try {
    const store = new ConfigStore(dir);
    store.load();
    const updated = store.updateSettings({ schedulerMode: 'KEEP_ALL_RUNNING' });
    assert.equal(updated.schedulerMode, 'KEEP_ALL_RUNNING');

    const vnDate = '2026-12-15';
    const futureNoon = Date.now() + 3600_000;
    const accounts = [
      { id: 'm1', username: 'main1', role: 'MAIN', enabled: true, proxyGroupId: 'direct', dailyProgress: { farmDoneDate: vnDate } },
      { id: 'c1', username: 'c1', role: 'CLONE', enabled: true, proxyGroupId: 'direct', autoConfig: { dt: true }, dailyProgress: { farmDoneDate: vnDate, tgdDeferredUntilMs: futureNoon } },
      { id: 'c2', username: 'c2', role: 'CLONE', enabled: true, proxyGroupId: 'direct', autoConfig: { dt: true }, dailyProgress: { farmDoneDate: vnDate } },
      { id: 'c3_paused', username: 'c3_paused', role: 'CLONE', enabled: true, proxyGroupId: 'direct', autoConfig: { dt: true } }
    ];

    // Respects manualPausedIds, maxConcurrentTabs (2), and IP cap
    const planCap2 = selectNextAccountsForDynamicQueue({
      accounts,
      runningIds: new Set(),
      pausedIds: new Set(),
      manualPausedIds: new Set(['c3_paused']),
      proxyGroups: [],
      settings: { schedulerMode: 'KEEP_ALL_RUNNING', maxAccountsPerIp: 4, maxConcurrentTabs: 2 },
      vnDate
    });
    assert.deepEqual(planCap2.toStart.map((x) => x.account.id), ['m1', 'c1']);

    // With higher tab cap (4) on 1 IP, still strictly capped at 2 acc/IP
    const planAll = selectNextAccountsForDynamicQueue({
      accounts,
      runningIds: new Set(),
      pausedIds: new Set(),
      manualPausedIds: new Set(['c3_paused']),
      proxyGroups: [],
      settings: { schedulerMode: 'KEEP_ALL_RUNNING', maxAccountsPerIp: 2, maxConcurrentTabs: 4 },
      vnDate
    });
    assert.deepEqual(planAll.toStart.map((x) => x.account.id), ['m1', 'c1']);

    // Tower speed swap never evicts in KEEP_ALL_RUNNING
    const swapPlan = selectTowerSpeedSwapPlan({
      accounts: [
        { id: 't1', username: 't1', enabled: true, proxyGroupId: 'direct', autoConfig: { tower: true, towerAfterDaily: true }, dailyProgress: { farmDoneDate: vnDate, towerSpeedFpm: 5, towerSpeedDate: vnDate, towerMeasureWindowStartMs: 1 } },
        { id: 't2', username: 't2', enabled: true, proxyGroupId: 'direct', autoConfig: { tower: true, towerAfterDaily: true }, dailyProgress: { farmDoneDate: vnDate, towerSpeedFpm: 25, towerSpeedDate: vnDate, towerMeasureWindowStartMs: 1 } }
      ],
      runningAccounts: [{ id: 't1', username: 't1', enabled: true, proxyGroupId: 'direct', autoConfig: { tower: true, towerAfterDaily: true } }],
      runtimesById: new Map([['t1', { status: 'RUNNING', towerSampleReady: true, towerLiveFpm: 5, towerLatestFloor: 100 }]]),
      proxyGroups: [],
      settings: { schedulerMode: 'KEEP_ALL_RUNNING', maxAccountsPerIp: 4 },
      vnDate,
      nowMs: 2 * 24 * 3600_000
    });
    assert.deepEqual(swapPlan.swaps, []);

    // Boss HK: when everyone is already online (pendingQueueIds empty), nobody is marked toStop
    const bossAllOnline = selectBossHkWavePlan({
      accounts: [
        { id: 'b1', username: 'b1', enabled: true, proxyGroupId: 'direct', dailyProgress: { bossHkKillsDate: vnDate, bossHkSlotsDone: ['2026-12-15_720'] } },
        { id: 'b2', username: 'b2', enabled: true, proxyGroupId: 'direct', dailyProgress: {} }
      ],
      runningAccounts: [
        { id: 'b1', username: 'b1', enabled: true, proxyGroupId: 'direct' },
        { id: 'b2', username: 'b2', enabled: true, proxyGroupId: 'direct' }
      ],
      proxyGroups: [],
      settings: { schedulerMode: 'KEEP_ALL_RUNNING', maxAccountsPerIp: 4 },
      bossWindow: { active: true, phase: 'FIGHT', slotId: '2026-12-15_720' },
      vnDate
    });
    assert.deepEqual(bossAllOnline.pendingQueueIds, []);
    assert.deepEqual(bossAllOnline.toStop, []);
    assert.equal(bossAllOnline.pendingCount, 1);

    // Boss HK: when accounts exceed IP cap (offline waiting), wave rotates normally
    const bossOverflow = selectBossHkWavePlan({
      accounts: [
        { id: 'b1', username: 'b1', enabled: true, proxyGroupId: 'direct', dailyProgress: { bossHkKillsDate: vnDate, bossHkSlotsDone: ['2026-12-15_720'] } },
        { id: 'b2', username: 'b2', enabled: true, proxyGroupId: 'direct', dailyProgress: {} }
      ],
      runningAccounts: [
        { id: 'b1', username: 'b1', enabled: true, proxyGroupId: 'direct', dailyProgress: { bossHkKillsDate: vnDate, bossHkSlotsDone: ['2026-12-15_720'] } }
      ],
      proxyGroups: [],
      settings: { schedulerMode: 'KEEP_ALL_RUNNING', maxAccountsPerIp: 1 },
      bossWindow: { active: true, phase: 'FIGHT', slotId: '2026-12-15_720' },
      vnDate
    });
    assert.deepEqual(bossOverflow.pendingQueueIds, ['b2']);
    assert.deepEqual(bossOverflow.toStop.map((a) => a.id), ['b1']);
    assert.deepEqual(bossOverflow.toStart.map((a) => a.id), ['b2']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('RareLoot filters generic gold, keeps DP with source, HKMP & skill rings, and rolloverDailyStatsIfNeeded resets daily stats while preserving totals', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clone-pc-rare-rollover-'));
  try {
    const store = new ConfigStore(dir);
    store.load();
    const acc = store.upsertAccount({ username: 'c1', password: 'p1', role: 'CLONE' });
    const d1 = '2026-12-15';
    const d2 = '2026-12-16';
    store.data.lastStatsVnDate = d1;

    // 1. Generic Trang Bị Hoàng Kim must be rejected
    assert.equal(store.addRareLootEntry({ accountId: acc.id, username: 'c1', kind: 'Trang Bị Hoàng Kim', itemName: 'Đồ HK chung', vnDate: d1 }), false);
    // 2. Đồ Phổ with source + dedupe within 15s + source backfill
    const t0 = 1_765_800_000_000;
    assert.equal(store.addRareLootEntry({ accountId: acc.id, username: 'c1', kind: 'Đồ Phổ', itemName: 'Đồ Phổ Vũ Khí', source: '', vnDate: d1, at: t0 }), true);
    assert.equal(store.addRareLootEntry({ accountId: acc.id, username: 'c1', kind: 'Đồ Phổ', itemName: 'Đồ Phổ Vũ Khí', source: 'Boss HK (LBST)', vnDate: d1, at: t0 + 3000 }), false);
    assert.equal(store.addRareLootEntry({ accountId: acc.id, username: 'c1', kind: 'Đồ HKMP', itemName: 'Định Quốc Kiếm', source: 'Boss HK (giờ)', vnDate: d1, at: t0 + 20000 }), true);
    assert.equal(store.addRareLootEntry({ accountId: acc.id, username: 'c1', kind: 'Nhẫn +Kỹ năng', itemName: 'Vô Danh Chỉ (+1 Tất cả KN)', source: 'Dã Tẩu', vnDate: d1, at: t0 + 40000 }), true);

    const list = store.listRareLootHistory();
    assert.equal(list.length, 3);
    assert.equal(list[2].source, 'Boss HK (LBST)');

    // 3. Record daily stats on d1, then rollover to d2
    store.recordTransferStats(acc.id, { knb: 5000, items: 4, vnDate: d1 });
    store.markAccountBossSlotDone(acc.id, `${d1}_720`, d1);
    store.recordAccountLbstBossKill(acc.id, d1, 2);
    store.addAccountRunSeconds(acc.id, 900, d1);
    store.updateAccountTowerMetrics(acc.id, { speedFpm: 18.5, speedDate: d1, floorToday: 300 });
    store.updateAccountSmartTgd(acc.id, { tgdUntilMs: t0 + 86_400_000 });

    assert.equal(store.rolloverDailyStatsIfNeeded(d1), false);
    assert.equal(store.rolloverDailyStatsIfNeeded(d2), true);
    assert.equal(store.rolloverDailyStatsIfNeeded(d2), false);

    const after = store.getAccount(acc.id);
    assert.equal(after.stats.knbSentToday, 0);
    assert.equal(after.stats.itemsSentToday, 0);
    assert.equal(after.stats.runSecondsToday, 0);
    assert.equal(after.stats.totalKnbSent, 5000);
    assert.equal(after.dailyProgress.bossHkKillsToday, 0);
    assert.equal(after.dailyProgress.lbstBossHkKillsToday, 0);
    assert.deepEqual(after.dailyProgress.bossHkSlotsDone, []);
    assert.equal(after.dailyProgress.towerFloorToday, 0);
    assert.equal(after.dailyProgress.towerSpeedFpm, 18.5);
    assert.equal(after.dailyProgress.tgdUntilMs, t0 + 86_400_000);

    // 4. Verify UI anti-click-swallow, template rare classifier & mail clamp
    const uiJs = fs.readFileSync(path.join(process.cwd(), 'src', 'ui', 'app.js'), 'utf8');
    const tplJs = fs.readFileSync(path.join(process.cwd(), 'src', 'inject', 'autopilot-template.js'), 'utf8');
    const mailJs = fs.readFileSync(path.join(process.cwd(), 'src', 'inject', 'transfer-mail-market.js'), 'utf8');
    assert.ok(uiJs.includes('scheduleSseRender') && uiJs.includes('pointerDownActive') && uiJs.includes('classList.toggle'));
    assert.ok(tplJs.includes('__VLM_PC_BRIDGE__') && tplJs.includes('evChristmasTreeHonor') && tplJs.includes('tree-honor'));
    assert.ok(mailJs.includes('/api/mail/send') && mailJs.includes('/api/mail/'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Coordinator._handlePageBridge persists telemetry level via ConfigStore.updateAccountDailyProgress without crashing', async () => {
  const { Coordinator } = await import('../src/core/coordinator.js');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstk-bridge-test-'));
  try {
    const store = new ConfigStore(tmpDir);
    store.load();
    const acc = store.upsertAccount({ username: 'u_bridge', password: '123', role: 'CLONE' });
    const coord = new Coordinator(store);
    coord._handlePageBridge(acc.id, JSON.stringify({
      type: 'telemetry',
      data: { level: 55, tokens: 120, silverBells: 45 }
    }));
    const updated = store.getAccount(acc.id);
    assert.equal(updated.dailyProgress.lastLevel, 55);
    const snap = coord.getDashboardSnapshot();
    const row = snap.accounts.find((a) => a.id === acc.id);
    assert.equal(row.runtime.lvl, 55);
    assert.equal(row.runtime.tokens, 120);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Smart Farm Map (__SMART__): ConfigStore normalization, UI option, and computeSmartFarmZone boundaries', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstk-smart-map-'));
  try {
    const store = new ConfigStore(tmpDir);
    store.load();
    const acc = store.upsertAccount({
      username: 'u_smart',
      password: '123',
      role: 'CLONE',
      autoConfig: { farmMap: '__SMART__', farmAutoByLevel: true }
    });
    assert.equal(acc.autoConfig.farmSmartMap, true);
    assert.equal(acc.autoConfig.farmAutoByLevel, false);
    assert.equal(acc.autoConfig.farmMap, '__SMART__');

    const uiJs = fs.readFileSync(path.join(process.cwd(), 'src', 'ui', 'app.js'), 'utf8');
    assert.ok(uiJs.includes('value="__SMART__"') && uiJs.includes('Chọn map thông minh'));

    const tplJs = fs.readFileSync(path.join(process.cwd(), 'src', 'inject', 'autopilot-template.js'), 'utf8');
    const match = tplJs.match(/function computeSmartFarmZone\(lvl\)\s*\{[\s\S]*?\}/);
    assert.ok(match, 'computeSmartFarmZone helper must exist in autopilot-template.js');
    const computeSmartFarmZone = new Function(`return (${match[0]});`)();
    const cases = [
      [1, 0], [6, 0], [7, 1], [16, 1], [17, 2],
      [27, 3], [107, 11], [117, 12], [187, 19], [195, 19]
    ];
    for (const [lvl, expectedZone] of cases) {
      assert.equal(computeSmartFarmZone(lvl), expectedZone, `Lv.${lvl} should map to zone ${expectedZone}`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Christmas Gold/Silver Bell exchange & Tree contribution use valid game API payloads and gate', () => {
  const patcherJs = fs.readFileSync(path.join(process.cwd(), 'src', 'inject', 'game-patcher.js'), 'utf8');
  assert.ok(patcherJs.includes('localRewardAction("/api/reward-wallet/event", { slot: m0, item: idx })'));
  assert.ok(!patcherJs.includes('localRewardAction("/api/reward-wallet/event", { index: idx })'));
  assert.ok(patcherJs.includes('bridge.runAction({ action: "contribute", amount: amt }'));

  const tplJs = fs.readFileSync(path.join(process.cwd(), 'src', 'inject', 'autopilot-template.js'), 'utf8');
  assert.ok(tplJs.includes('ap.evChristmasTreeHonor'));
  assert.ok(tplJs.includes('ap.evChristmasContribute'));
  assert.ok(tplJs.includes('Array.isArray(ap.evChristmasShopItems) && ap.evChristmasShopItems.length > 0'));
});

test('Tower real floor (towerBest/towerCurFloor) & daily floor counter reset at midnight while preserving towerAbsFloor', async () => {
  const { Coordinator } = await import('../src/core/coordinator.js');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstk-tower-real-'));
  try {
    const store = new ConfigStore(tmpDir);
    store.load();
    const acc = store.upsertAccount({ username: 'u_tower', password: '123', role: 'CLONE' });
    const coord = new Coordinator(store);

    // 1. First telemetry outside tower sets real floor = 120, today = 0
    coord._handlePageBridge(acc.id, JSON.stringify({
      type: 'telemetry',
      data: { inTower: false, towerBest: 120, towerCurFloor: 0, towerFloor: 120 }
    }));
    let saved = store.getAccount(acc.id);
    assert.equal(saved.dailyProgress.towerAbsFloor, 120);
    assert.equal(saved.dailyProgress.towerStartFloorToday, 120);
    assert.equal(saved.dailyProgress.towerFloorToday, 0);

    // 2. Climbing inside tower from 120 -> 125 updates real floor to 125 and today = +5
    coord._handlePageBridge(acc.id, JSON.stringify({
      type: 'telemetry',
      data: { inTower: true, towerBest: 125, towerCurFloor: 125, towerFloor: 125 }
    }));
    saved = store.getAccount(acc.id);
    assert.equal(saved.dailyProgress.towerAbsFloor, 125);
    assert.equal(saved.dailyProgress.towerFloorToday, 5);

    const snap = coord.getDashboardSnapshot();
    const row = snap.accounts.find((a) => a.id === acc.id);
    assert.equal(row.runtime.towerAbsFloor, 125);
    assert.equal(row.runtime.towerLatestFloor, 5);

    // 3. Midnight rollover resets today = 0, keeps towerAbsFloor = 125 and sets start baseline = 125
    assert.equal(store.rolloverDailyStatsIfNeeded('2099-01-02'), true);
    const rolled = store.getAccount(acc.id);
    assert.equal(rolled.dailyProgress.towerFloorToday, 0);
    assert.equal(rolled.dailyProgress.towerAbsFloor, 125);
    assert.equal(rolled.dailyProgress.towerStartFloorToday, 125);

    const patcherJs = fs.readFileSync(path.join(process.cwd(), 'src', 'inject', 'game-patcher.js'), 'utf8');
    assert.ok(patcherJs.includes('towerBest:') && patcherJs.includes('towerCurFloor:'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Da Tau 30m stuck auto-finish, flexible LDT buy/use (0=max), dual-login guard, and proxy stealth flags', async () => {
  const { buildHeadlessLaunchArgs, buildVisibleLaunchArgs } = await import('../src/cdp/browser-pool.js');
  const { buildPreloadScript } = await import('../src/inject/stealth-loop.js');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstk-dt-stealth-'));
  try {
    const store = new ConfigStore(tmpDir);
    store.load();
    const acc = store.upsertAccount({
      username: 'u_dt',
      password: '123',
      role: 'CLONE',
      autoConfig: { autoFinishStuckDt: true, useQtyLdt: 0, buyQtyLdt: 0 }
    });
    assert.equal(acc.autoConfig.autoFinishStuckDt, true);
    assert.equal(acc.autoConfig.useQtyLdt, 0);
    assert.equal(acc.autoConfig.buyQtyLdt, 0);

    const patcherJs = fs.readFileSync(path.join(process.cwd(), 'src', 'inject', 'game-patcher.js'), 'utf8');
    assert.ok(patcherJs.includes('const ldtCap = 100;'));
    assert.ok(patcherJs.includes('dthtCount:') && patcherJs.includes('dtFinishUsed:') && patcherJs.includes('dtTaskSig:'));
    assert.ok(patcherJs.includes('useDaTauFinishToken: async function'));

    const tplJs = fs.readFileSync(path.join(process.cwd(), 'src', 'inject', 'autopilot-template.js'), 'utf8');
    assert.ok(tplJs.includes('autoFinishStuckDt') && tplJs.includes('30 * 60 * 1000') && tplJs.includes('useDaTauFinishToken'));
    assert.ok(tplJs.includes('useQtyLdt') && tplJs.includes('buyQtyLdt'));

    const hArgs = buildHeadlessLaunchArgs({ port: 9222, userDataDir: 'tmp', hasProxy: true });
    assert.ok(hArgs.includes('--disable-blink-features=AutomationControlled'));
    assert.ok(hArgs.some((a) => a.startsWith('--host-resolver-rules=')));
    assert.ok(!hArgs.some((a) => a.includes('simulate-outdated-no-au')));

    const vArgs = buildVisibleLaunchArgs({ port: 9223, userDataDir: 'tmp', gameUrl: 'https://volamidle.vn/', proxyGroup: { proxyUrl: 'socks5://127.0.0.1:1080' } });
    assert.ok(vArgs.includes('--disable-blink-features=AutomationControlled'));
    assert.ok(!vArgs.some((a) => a.includes('simulate-outdated-no-au')));
    assert.ok(!vArgs.some((a) => a.startsWith('--host-resolver-rules=')));

    const preload = buildPreloadScript({ tabIndex: 0, accountId: 'u_dt' });
    assert.ok(preload.includes("'webdriver'") && preload.includes('vi-VN'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('MAX_ACCOUNTS_PER_IP is 2 and pickDeviceProfile returns deterministic specific real device profiles', async () => {
  const { pickDeviceProfile, buildPreloadScript } = await import('../src/inject/stealth-loop.js');
  assert.equal(MAX_ACCOUNTS_PER_IP, 2);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstk-cap2-dev-'));
  try {
    const store = new ConfigStore(tmpDir);
    store.load();
    const px = store.upsertProxyGroup({ name: 'Test PX', rawProxy: '10.0.0.2:8080', maxOnline: 4 });
    assert.equal(px.maxOnline, 2);

    const p1 = pickDeviceProfile('acc-alpha');
    const p1Again = pickDeviceProfile('acc-alpha');
    assert.deepEqual(p1, p1Again);
    assert.ok(p1.model && p1.ua.includes(p1.model) && p1.webglRenderer);

    const preload = buildPreloadScript({ tabIndex: 0, accountId: 'acc-alpha' });
    assert.ok(preload.includes('userAgentData') && preload.includes(p1.model) && preload.includes(p1.webglRenderer));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Scheduled Da Tau enforces mutual exclusion with doQuestHelper and UI uses LBDT label', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstk-dt-sched-'));
  try {
    const store = new ConfigStore(tmpDir);
    store.load();
    const acc = store.upsertAccount({
      username: 'u_sched',
      password: '123',
      role: 'CLONE',
      autoConfig: { doQuestHelper: true, daTauScheduleEnabled: true, daTauScheduleTime: '21:30' }
    });
    assert.equal(acc.autoConfig.daTauScheduleEnabled, true);
    assert.equal(acc.autoConfig.daTauScheduleTime, '21:30');
    assert.equal(acc.autoConfig.doQuestHelper, false);

    const uiJs = fs.readFileSync(path.join(process.cwd(), 'src', 'ui', 'app.js'), 'utf8');
    assert.ok(uiJs.includes('Dùng LBDT:') && !uiJs.includes('Dùng LĐT:'));
    assert.ok(uiJs.includes('id="aDtSched"') && uiJs.includes('id="aDtSchedTime"'));

    const tplJs = fs.readFileSync(path.join(process.cwd(), 'src', 'inject', 'autopilot-template.js'), 'utf8');
    assert.ok(tplJs.includes('function isDaTauActiveNow'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('KTC LBDT buy respects kx:1, eliminates false buy success, awaits dtht finish, and checks event exchange result', () => {
  const patcherJs = fs.readFileSync(path.join(process.cwd(), 'src', 'inject', 'game-patcher.js'), 'utf8');
  assert.ok(patcherJs.includes('typeof entry.kx === "number" && entry.kx > 0'));
  assert.ok(patcherJs.includes('if (!res || res === false || res === 0) return { ok: false, reason: "rejected", n: 0 };'));
  assert.ok(patcherJs.includes('Math.max(afterLdt - prevLdt, afterMua - prevMua, 0)'));
  assert.ok(patcherJs.includes('useDaTauFinishToken: async function'));
  assert.ok(patcherJs.includes('return { ok: Boolean(r) };'));

  const tplJs = fs.readFileSync(path.join(process.cwd(), 'src', 'inject', 'autopilot-template.js'), 'utf8');
  assert.ok(tplJs.includes('lastLdtBuyAt') && tplJs.includes('lastLdtUseAt'));
  assert.ok(tplJs.includes("actions.buyKtcItem('ldt', 1)"));
});

test('isDaTauRequiredNow and evaluateAccountFarmDone honor scheduled Da Tau time (VN UTC+7)', () => {
  const ac = {
    dt: false,
    daTauScheduleEnabled: true,
    daTauScheduleTime: '20:00',
    pb: false,
    knbMua: 0,
    doiNguyenLieu: [],
    dungDaiHongBao: false,
    tbk: false,
    st: false,
    lienDau: false,
    qua: false,
    khan: false
  };
  const beforeMs = Date.UTC(2026, 11, 20, 12, 59, 0); // 19:59 VN
  const afterMs = Date.UTC(2026, 11, 20, 13, 0, 0);   // 20:00 VN
  assert.equal(isDaTauRequiredNow(ac, beforeMs), false);
  assert.equal(isDaTauRequiredNow(ac, afterMs), true);

  const acc = { id: 'dt1', role: 'CLONE', autoConfig: ac, dailyProgress: {} };
  const rtBefore = { status: 'RUNNING', autoInstalled: true, startedAt: beforeMs - 120_000, telemetry: { level: 60, dtDone: false, daTauQuest: '0/40' } };
  const rtAfter = { status: 'RUNNING', autoInstalled: true, startedAt: afterMs - 120_000, telemetry: { level: 60, dtDone: false, daTauQuest: '0/40' } };
  const settings = { maxMinutesPerAccount: 120 };

  assert.equal(evaluateAccountFarmDone({ account: acc, runtime: rtBefore, settings, vnDate: '2026-12-20', nowMs: beforeMs }).checks.dtOk, true);
  assert.equal(evaluateAccountFarmDone({ account: acc, runtime: rtAfter, settings, vnDate: '2026-12-20', nowMs: afterMs }).checks.dtOk, false);
  assert.equal(hasIncompleteServerConfirmedDaily(acc, rtBefore.telemetry, beforeMs).incomplete, false);
  assert.equal(hasIncompleteServerConfirmedDaily(acc, rtAfter.telemetry, afterMs).incomplete, true);
});
