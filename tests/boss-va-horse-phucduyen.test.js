import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Coordinator } from '../src/core/coordinator.js';

function makeMockCoordinator(settings = {}) {
  const fakeStore = {
    getSettings: () => ({
      bossHkSchedulerEnabled: true,
      bossHkPrepMinutes: 3,
      horseAutoOpenChests: false,
      horseShareEnabled: true,
      ...settings
    }),
    listAccounts: () => []
  };
  const coord = Object.create(Coordinator.prototype);
  coord.store = fakeStore;
  coord.workers = new Map();
  coord.vuotAiState = { running: false, preparing: false };
  coord._adHocBossWindow = null;
  coord._horseShareBusy = false;
  coord._interAccountTransferBusy = false;
  return coord;
}

test('_buildTownChoresPolicy allows opening horse chests when transferConfig.enabled is false even if rngua is in categories', () => {
  const coord = makeMockCoordinator({ horseAutoOpenChests: false, horseShareEnabled: true });
  const acc = {
    id: 'clone-1',
    role: 'CLONE',
    transferConfig: { enabled: false, categories: ['rngua', 'knb'] }
  };
  const policy = coord._buildTownChoresPolicy(acc);
  assert.equal(policy.allowOpenHorseChests, true);
  assert.deepEqual(policy.skipCats, []);
});

test('_buildTownChoresPolicy skips rngua only when transferConfig.enabled is true', () => {
  const coord = makeMockCoordinator({ horseAutoOpenChests: true, horseShareEnabled: true });
  const acc = {
    id: 'clone-2',
    role: 'CLONE',
    transferConfig: { enabled: true, categories: ['rngua'] }
  };
  const policy = coord._buildTownChoresPolicy(acc);
  assert.equal(policy.allowOpenHorseChests, true);
  assert.deepEqual(policy.skipCats, ['rngua']);
});

test('_maybeRunHorseShare busy response returns Vietnamese error string (no generic HTTP 200)', async () => {
  const coord = makeMockCoordinator();
  coord._horseShareBusy = true;
  const res = await coord._maybeRunHorseShare({ manual: true });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'busy');
  assert.ok(typeof res.error === 'string' && res.error.length > 5);
});

test('autopilot-template.js and game-patcher.js enforce Startup Recovery Gate, Boss HK/VA priority, and open-all Phuc Duyen', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const apSrc = fs.readFileSync(path.join(root, 'src/inject/autopilot-template.js'), 'utf8');
  const gpSrc = fs.readFileSync(path.join(root, 'src/inject/game-patcher.js'), 'utf8');

  assert.ok(!apSrc.includes("if (document.querySelector('.world-boss-native-hud') || document.getElementById('vuotAiHud')) { return; }"), 'must not early-return blindly on Boss HK HUD');
  assert.ok(apSrc.includes('state.startupRecoveryDone'), 'must include Startup Recovery Gate');
  assert.ok(apSrc.includes('isBossHkBusyNow('), 'must guard background loops against Boss HK');
  assert.ok(apSrc.includes('runTownChores({ force: true })'), 'stepTownTrip must force runTownChores');
  assert.ok(gpSrc.includes('const count = Math.floor(fd / fdCost);'), 'openPhucDuyenChest must open all chests at once');
  assert.ok(apSrc.includes('actions.setAutoMap(true)'), 'isAutoLevel must link directly to in-game autoMap');
  assert.ok(!apSrc.includes('if (isSmartMap)'), 'smart map branch must be removed');
});
