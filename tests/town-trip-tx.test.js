import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('PC and Android autopilot-template replace consecutive runWithTxLock(6000) in stepTownTrip with waitTxIdle(4000) + 250ms and sync BK-stuck fixes', () => {
  const pcAp = fs.readFileSync(path.join(ROOT, 'src', 'inject', 'autopilot-template.js'), 'utf8');
  const andAp = fs.readFileSync('D:\\Clier Võ Lâm Idle\\Clone P-A ĐSTK\\Android\\app\\src\\main\\assets\\js\\autopilot-template.js', 'utf8');
  for (const [label, src] of [['PC', pcAp], ['Android', andAp]]) {
    const start = src.indexOf('async function stepTownTrip(');
    const end = src.indexOf('function maybeRequestTownErrand(', start);
    assert.ok(start > 0 && end > start, `${label} stepTownTrip bounds not found`);
    const body = src.slice(start, end);
    assert.ok(!body.includes('runWithTxLock('), `${label} stepTownTrip must NOT call runWithTxLock`);
    assert.ok(body.includes('const runTownTx = async'), `${label} stepTownTrip must define runTownTx`);
    assert.ok(body.includes('waitTxIdle(4000)') && body.includes('sleep(250)'), `${label} must waitTxIdle(4000) + sleep(250)`);
    assert.ok(body.includes('state.txCooldownUntil = 0;'), `${label} must clear txCooldownUntil between town steps`);
    assert.ok(body.includes('trip.leavingSince'), `${label} finishTrip must use leavingSince`);
    assert.ok(src.includes('if (isTownOnlyBlocked() && !live?.town && !overlayBusy && !isGameTxBusy())'), `${label} must check !live?.town before startTownTrip`);
    assert.ok(src.includes('state.stuckInTownSince = now - 5000;'), `${label} town watchdog must retry in 3s instead of resetting full 8s`);
  }
});

test('stepTownTrip VM simulation runs all 4 enabled steps sequentially without txCooldownUntil swallowing steps 2 & 3', async () => {
  const pcAp = fs.readFileSync(path.join(ROOT, 'src', 'inject', 'autopilot-template.js'), 'utf8');
  const start = pcAp.indexOf('async function stepTownTrip(');
  const end = pcAp.indexOf('function maybeRequestTownErrand(', start);
  const fnCode = pcAp.slice(start, end);

  const order = [];
  const sleeps = [];
  const waitCalls = [];
  const state = {
    txBusy: false,
    txCooldownUntil: 0,
    buffNeedsTown: true,
    lastSellAt: 0,
    lastGoldSetAt: 0,
    lastSellGoldSetsAt: 0,
    lastBuffUseAt: {},
    lastBuffBuyAt: {},
    rewardsNextAt: 99999,
    rewardsNeedsTown: true,
    townTrip: { active: true, returnMode: 'tower', reason: 'test', startedAt: Date.now() - 1000, readyAt: 0, doneSteps: false, stepIdx: 0, notes: [] }
  };
  const actions = {
    isTownOnlyActive: () => true,
    isTownReady: () => true,
    sellTownTrash: async () => { order.push('sellTrash'); return { ok: true, sold: 3 }; },
    exchangeGoldSets: async () => { order.push('exchangeGoldSets'); return { ok: true, exchanged: 1, kim: 20, sets: ['kim_phong'] }; },
    sellSharedGoldByGroups: async () => { order.push('sellSharedGold'); return { ok: true, sold: 2 }; }
  };
  const ctx = {
    state,
    window: {
      __VLM_GAME_ACTIONS__: actions,
      __VLM_EXTRAS__: { runTownChores: async () => { order.push('townChores'); } }
    },
    document: { getElementById: () => null },
    Date, Math, Number, String, Boolean, Array, Object,
    isVisible: () => false,
    isGameTxBusy: () => false,
    waitTxIdle: async (ms) => { waitCalls.push(ms); return true; },
    sleep: async (ms) => { sleeps.push(ms); },
    resolveGoldGrps: () => ['nhu_tinh'],
    checkAutoUseBuffs: async () => { order.push('buffs'); },
    runDailyGifts: async () => { order.push('gifts'); },
    checkRewardsAuto: async () => { order.push('rewards'); },
    setAction: () => {},
    log: () => {},
    withStealth: async (fn) => fn(),
    switchMode: async () => {}
  };
  vm.createContext(ctx);
  vm.runInContext(fnCode, ctx);

  const handled = await ctx.stepTownTrip({ town: true, invMax: 60 }, { inv: [] }, {
    autoSellTown: true,
    autoExchangeGoldSets: true,
    exchangeGoldSets: ['kim_phong'],
    doDailyGifts: true,
    autoRewards: true
  }, Date.now());

  assert.equal(handled, true);
  assert.deepEqual(order, ['sellTrash', 'exchangeGoldSets', 'sellSharedGold', 'buffs', 'gifts', 'rewards', 'townChores']);
  assert.equal(state.townTrip.doneSteps, true);
  assert.equal(state.townTrip.stepIdx, 4);
  assert.ok(sleeps.every((ms) => ms === 250), 'inter-step sleeps should only be concise 250ms');
  assert.ok(waitCalls.every((ms) => ms === 4000), 'waitTxIdle should use 4000ms timeout');
  assert.ok(state.townTrip.doneNotes.includes('bán 3 món'));
  assert.ok(state.townTrip.doneNotes.includes('đổi 1 bộ HKC (+20 KNB)'));
  assert.ok(state.townTrip.doneNotes.includes('bán 2 HKC thừa'));
});

test('PC and Android patchers include localTownCombatTokens in useBuffBottle and jobs/bBack in confirmReturn (p64)', () => {
  const pcGp = fs.readFileSync(path.join(ROOT, 'src', 'inject', 'game-patcher.js'), 'utf8');
  const andGp = fs.readFileSync('D:\\Clier Võ Lâm Idle\\Clone P-A ĐSTK\\Android\\app\\src\\main\\java\\com\\volam\\cloneandroid\\inject\\GamePatcher.kt', 'utf8');
  for (const [label, src] of [['PC', pcGp], ['Android', andGp]]) {
    assert.ok(src.includes('localTownCombatTokens.has(itemKey)'), `${label} useBuffBottle must allow localTownCombatTokens`);
    assert.ok(src.includes('localEquipmentJobs.size > 0'), `${label} confirmReturn must wait on localEquipmentJobs`);
    assert.ok(src.includes('document.getElementById("bBack")'), `${label} confirmReturn must include #bBack fallback`);
  }
  assert.ok(andGp.includes('PATCHER_CACHE_VER = "p65"'));
});

test('PC and Android include all 6 live-test fixes (buff batch, no spurious BK trips, inVuotAi guard, adHoc filter, curSkillId fallback, tower watchdog guard)', () => {
  const pcAp = fs.readFileSync(path.join(ROOT, 'src', 'inject', 'autopilot-template.js'), 'utf8');
  const andAp = fs.readFileSync('D:\\Clier Võ Lâm Idle\\Clone P-A ĐSTK\\Android\\app\\src\\main\\assets\\js\\autopilot-template.js', 'utf8');
  for (const [label, src] of [['PC', pcAp], ['Android', andAp]]) {
    assert.ok(!src.includes('checkBuffsAuto('), `${label} must NOT call nonexistent checkBuffsAuto()`);
    assert.ok(src.includes('await checkAutoUseBuffs({ inTownBatch: true });'), `${label} must call checkAutoUseBuffs({ inTownBatch: true })`);
    assert.ok(src.includes('!live.inWorldBossArena && !live.inVuotAi && !live.vaPreparing'), `${label} Exit Town Watchdog must use inVuotAi && !vaPreparing`);
    assert.ok(!src.includes('live.inVa'), `${label} must NOT reference undefined live.inVa`);
    assert.ok(src.includes('state.rewardsNeedsTown = hasClaimable;'), `${label} must only set rewardsNeedsTown when claimable rewards exist`);
    assert.ok(!src.includes('wantGiftTown'), `${label} must NOT blindly pull to BK on 30-min wantGiftTown timer`);
    assert.ok(src.includes('[12 * 60, 20 * 60, 22 * 60].some((m) => Math.abs(startMins - m) <= 5)'), `${label} must filter scheduled Boss HK slots from adHocWorldBoss`);
  }

  const pcGp = fs.readFileSync(path.join(ROOT, 'src', 'inject', 'game-patcher.js'), 'utf8');
  const andGp = fs.readFileSync('D:\\Clier Võ Lâm Idle\\Clone P-A ĐSTK\\Android\\app\\src\\main\\java\\com\\volam\\cloneandroid\\inject\\GamePatcher.kt', 'utf8');
  for (const [label, src] of [['PC', pcGp], ['Android', andGp]]) {
    assert.ok(src.includes('l.P && l.P.main && l.P.main.id'), `${label} curSkillId must fall back to l.P.main.id`);
  }

  const coord = fs.readFileSync(path.join(ROOT, 'src', 'core', 'coordinator.js'), 'utf8');
  assert.ok(coord.includes('rt.autoInstalledAt = Date.now();'), 'PC coordinator must track autoInstalledAt');
  assert.ok(coord.includes('Date.now() - (rt.lastReloadAt || 0) >= 90_000'), 'PC tower watchdog must guard against fresh reload');
  assert.ok(coord.includes('Date.now() - (rt.autoInstalledAt || 0) >= 90_000'), 'PC tower watchdog must guard against fresh autoInstalled');
});
