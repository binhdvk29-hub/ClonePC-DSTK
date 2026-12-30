import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { defaultAutoConfig } from '../src/config/store.js';
import { patchGameScriptSource } from '../src/inject/game-patcher.js';

const ROOT = path.resolve(import.meta.dirname, '..');

test('defaultAutoConfig sets Golden Harvest defaults safely (evGhUpgradeUseRare = false)', () => {
  const cfg = defaultAutoConfig('CLONE');
  assert.equal(cfg.evGhHarvestEnabled, false);
  assert.equal(cfg.evGhHarvestMode, 'free');
  assert.equal(cfg.evGhFreeWaitFull, false);
  assert.deepEqual(cfg.evGhKnbTiers, []);
  assert.equal(cfg.evGhKnbShard, '');
  assert.equal(cfg.evGhKnbFallbackFree, true);
  assert.equal(cfg.evGhAutoTasks, false);
  assert.equal(cfg.evGhAutoUpgrade, false);
  assert.equal(cfg.evGhUpgradeUseRare, false);
  assert.equal(cfg.evGhGateUnlocked, false);
});

test('autopilot-template.js has cutover 2027-01-01, Seed Gate, Golden Harvest, and VA runs', () => {
  const tpl = fs.readFileSync(path.join(ROOT, 'src/inject/autopilot-template.js'), 'utf8');
  assert.ok(tpl.includes('EV_GH_CUTOVER_MS = 1798736400000'));
  assert.ok(tpl.includes('isGoldenHarvestActive'));
  assert.ok(tpl.includes('isEvSeedGateActive'));
  assert.ok(tpl.includes('checkGoldenHarvestEvent'));
  assert.ok(tpl.includes('checkVaRunsPeriodic'));
  assert.ok(tpl.includes('vaRuns: vaRunsCache'));
  // Valid JS syntax check (with placeholder tokens replaced)
  const runnable = tpl
    .replace(/__CFG__/g, '{}')
    .replace(/__TOUCH__/g, '0')
    .replace(/__IMMEDIATE__/g, 'false')
    .replace(/__TAB__/g, '0')
    .replace(/__VER__/g, '1.0.90');
  new vm.Script(runnable, { filename: 'autopilot-template.js' });
});

test('ui/index.html and ui/app.js include Seed Gate banner, cutover flip, Golden Harvest UI, and VA Free/KNB runs', () => {
  const html = fs.readFileSync(path.join(ROOT, 'src/ui/index.html'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'src/ui/app.js'), 'utf8');
  assert.ok(html.includes('id="evSeedGateBanner"'));
  assert.ok(app.includes('Đợi 8h, sau khi bạn Gieo cây, các chức năng sẽ mở lại, để các bạn không bỏ lỡ nhiệm vụ EV'));
  assert.ok(app.includes('EV_GH_CUTOVER_MS = 1798736400000'));
  assert.ok(app.includes('Sự kiện: Hái Quả Hoàng Kim'));
  assert.ok(app.includes('⛩️ Vượt Ải hôm nay:'));
  assert.ok(app.includes('VA: Free'));
});

test('game-patcher.js exposes __VLM_GOLDEN_HARVEST__ and vaRuns and patches live game.js cleanly', () => {
  const gp = fs.readFileSync(path.join(ROOT, 'src/inject/game-patcher.js'), 'utf8');
  assert.ok(gp.includes('window.__VLM_GOLDEN_HARVEST__'));
  assert.ok(gp.includes('window.__VLM_VA_RUNS__'));
  const livePath = 'C:/Users/dell/.gemini/antigravity/brain/e3640da3-93af-47c3-8d9c-e644f42c6094/scratch/game_live_latest.js';
  if (fs.existsSync(livePath)) {
    const liveSrc = fs.readFileSync(livePath, 'utf8');
    const patched = patchGameScriptSource(liveSrc);
    const code = typeof patched === 'string' ? patched : patched.code;
    assert.ok(code.includes('window.__VLM_GOLDEN_HARVEST__'));
    new vm.Script(code, { filename: 'game_live_patched.js' });
  }
});
