import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Coordinator } from '../src/core/coordinator.js';

function makeStubCoordinator({ bossActive = false, vaRunning = false } = {}) {
  const c = Object.create(Coordinator.prototype);
  c.store = {
    getSettings: () => ({
      bossHkSchedulerEnabled: bossActive,
      bossHkPrepMinutes: 3
    })
  };
  c.vuotAiState = { running: vaRunning };
  return c;
}

test('_isProtectedBattle protects VA, vaPreparing, WorldBossArena, and vuotAiState.running', () => {
  const c = makeStubCoordinator({ bossActive: false, vaRunning: false });
  assert.equal(c._isProtectedBattle({ telemetry: {} }), false);
  assert.equal(c._isProtectedBattle({ telemetry: { inVuotAi: true } }), true);
  assert.equal(c._isProtectedBattle({ telemetry: { vaPreparing: true } }), true);
  assert.equal(c._isProtectedBattle({ telemetry: { inWorldBossArena: true } }), true);

  const cVa = makeStubCoordinator({ bossActive: false, vaRunning: true });
  assert.equal(cVa._isProtectedBattle({ telemetry: {} }), true);
});

test('PC and Android autopilot-template shield reward/storage reloads during VA/Boss HK and emit vaPreparing', () => {
  const pcAp = fs.readFileSync(new URL('../src/inject/autopilot-template.js', import.meta.url), 'utf8');
  const andAp = fs.readFileSync('D:\\Clier Võ Lâm Idle\\Clone P-A ĐSTK\\Android\\app\\src\\main\\assets\\js\\autopilot-template.js', 'utf8');
  for (const [label, src] of [['PC', pcAp], ['Android', andAp]]) {
    assert.ok(src.includes('function isProtectedBattleLive(live)'), `${label} missing isProtectedBattleLive`);
    assert.ok(src.includes('const protectedBattle = isProtectedBattleLive(null);'), `${label} handleRewardBlocker missing protectedBattle guard`);
    assert.ok(src.includes('!isProtectedBattleLive(live) && (live.rewardBusy || live.pendingTx || live.storageFrozen)'), `${label} storageLockSince missing battle guard`);
    assert.ok(src.includes('vaPreparing: Boolean(live && live.vaPreparing),'), `${label} telemetry missing vaPreparing`);
  }
});

test('coordinator.js uses _isProtectedBattle and backoff/jitter across reload watchdogs', () => {
  const src = fs.readFileSync(new URL('../src/core/coordinator.js', import.meta.url), 'utf8');
  assert.ok(src.includes('_isProtectedBattle(rt, settings = null)'), 'coordinator missing _isProtectedBattle');
  assert.ok(src.includes('const loadBackoffs = [105_000, 180_000, 300_000];'), 'coordinator missing LOADING backoff');
  assert.ok(src.includes('const retryBaseMs = isRateOrRestart ? 90_000 : 45_000;'), 'coordinator missing RETRYING rate-limit backoff');
  assert.ok(src.includes('!multiSessLocked && !protectedBattle && ((heapLimit > 0 && rt.heapMb > heapLimit) || privExceeded)'), 'RAM guard must respect protectedBattle');
  assert.ok(src.includes('if (!isCdpBroken && (protectedBattle || telemetryFresh))'), 'evalFailStreak must skip reload when battle protected or telemetry fresh');
  assert.ok(src.includes('rt.evalFailStreak >= 8'), 'full restart threshold must be raised to 8');
  assert.ok(src.includes('rt.evalFailStreak === 5'), 'soft reload threshold must be raised to 5');
});
