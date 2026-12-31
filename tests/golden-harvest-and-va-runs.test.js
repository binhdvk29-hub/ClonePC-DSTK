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

test('autopilot-template.js 4500ms telemetry emits cleanly even when __VLM_VA_RUNS__ is pre-populated', () => {
  const tpl = fs.readFileSync(path.join(ROOT, 'src/inject/autopilot-template.js'), 'utf8');
  const emitted = [];
  const intervals = [];
  const vnToday = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
  const mkNode = () => ({
    textContent: '', value: '', hidden: false, style: {},
    classList: { contains: () => false, add() {}, remove() {}, toggle() {} },
    getAttribute: () => null, setAttribute() {}, querySelector: () => null, querySelectorAll: () => [],
    addEventListener() {}, remove() {}, appendChild() {}, getBoundingClientRect: () => ({ width: 100, height: 30 })
  });
  const doc = {
    readyState: 'complete', body: mkNode(), head: mkNode(),
    getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
    createElement: () => mkNode(), addEventListener() {}
  };
  const win = {
    document: doc,
    location: { href: 'https://volamidle.vn/', reload() {} },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    navigator: { userAgent: 'test' },
    requestAnimationFrame: () => 0, cancelAnimationFrame: () => {},
    addEventListener() {}, removeEventListener() {},
    __pcEmitHost: (type, data) => emitted.push({ type, data }),
    __VLM_GAME_STATE__: { getLive: () => ({ name: 'Lolololo', lvl: 151, gold: 100000, knb: 500 }) },
    __VLM_VA_RUNS__: { free: 2, freeLimit: 2, paid: 2, paidLimit: 2, paidKim: 100, vnDate: vnToday }
  };
  const sb = {
    window: win, document: doc, localStorage: win.localStorage, sessionStorage: win.sessionStorage,
    navigator: win.navigator, location: win.location,
    Date, Math, Number, String, Boolean, Array, Object, Map, Set, JSON, RegExp, Error, Promise,
    parseInt, parseFloat, isNaN, isFinite, encodeURIComponent,
    setTimeout: () => 0, clearTimeout: () => {},
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {}, console
  };
  const code = tpl
    .replace(/__TAB__/g, '0')
    .replace(/__CFG__/g, '{}')
    .replace(/__TOUCH__/g, '0')
    .replace(/__IMMEDIATE__/g, 'false')
    .replace(/__VER__/g, '1.0.91');
  vm.runInContext(code, vm.createContext(sb));
  const telTimer = intervals.find((x) => x.ms === 4500);
  assert.ok(telTimer);
  telTimer.fn();
  const tel = emitted.find((e) => e.type === 'telemetry')?.data;
  assert.ok(tel, 'telemetry must be emitted when __VLM_VA_RUNS__ is set');
  assert.equal(tel.charName, 'Lolololo');
  assert.deepEqual(tel.vaRuns, win.__VLM_VA_RUNS__);
});

test('game-patcher filters room.solo === true from VA detection and waits 500ms after tower-ease buy', () => {
  const gp = fs.readFileSync(path.join(process.cwd(), 'src/inject/game-patcher.js'), 'utf8');
  assert.ok(gp.includes('const room = (_rawRoom && _rawRoom.solo !== true) ? _rawRoom : null;'), 'must filter solo room');
  assert.ok(gp.includes('rm.phase === "active" && rm.solo !== true'), 'tryWeeklyBoss must ignore solo room');
  assert.ok(gp.includes('r.phase === "active" && r.solo !== true'), 'isVaClient must ignore solo room');
  assert.ok(gp.includes('await new Promise(function (r) { setTimeout(r, 500); });'), 'tower-ease buy must wait 500ms');
  assert.ok(gp.includes('await towerEase.load(true)'), 'tower-ease use must reload status');
  const liveSnap = 'C:\\Users\\dell\\.gemini\\antigravity\\brain\\e3640da3-93af-47c3-8d9c-e644f42c6094\\scratch\\game_live_20261231.js';
  if (fs.existsSync(liveSnap)) {
    return import('../src/inject/game-patcher.js').then(({ patchGameScriptSource }) => {
      const liveSrc = fs.readFileSync(liveSnap, 'utf8');
      const patched = patchGameScriptSource(liveSrc);
      new vm.Script(patched, { filename: 'patched-clone-pc-20261231.js' });
      assert.ok(patched.length > liveSrc.length);
    });
  }
});

test('autopilot-template retries tower-ease errors after 60s with clear logs', () => {
  const tpl = fs.readFileSync(path.join(process.cwd(), 'src/inject/autopilot-template.js'), 'utf8');
  assert.ok(tpl.includes('Mua LB Hồi Tháp chưa thành công'));
  assert.ok(tpl.includes('Dùng LB Hồi Tháp chưa thành công'));
  assert.ok(tpl.includes('Chưa thấy LB Hồi Tháp trong túi sau khi mua'));
  assert.ok(!tpl.includes("br.reason === 'busy' ? 10000 : 10 * 60000"));
});

test('autopilot-template clears stale reward pending keys & reloads during VA after 3/3 retry exhaustion', () => {
  const tpl = fs.readFileSync(path.join(process.cwd(), 'src/inject/autopilot-template.js'), 'utf8');
  assert.ok(tpl.includes('if (protectedBattle && (state.rewardRetryClicks < 3 || elapsed < 20000))'));
  assert.ok(tpl.includes('Khóa giao dịch kẹt sau 3/3 lần thử trong VA — tự dọn & tải lại tab...'));
  assert.ok(tpl.includes('clearStaleRewardPendingKeys();'));
});

test('game-patcher _enterRoom waits for tx idle and returns REWARD_BUSY if blocked', () => {
  const gp = fs.readFileSync(path.join(process.cwd(), 'src/inject/game-patcher.js'), 'utf8');
  assert.ok(gp.includes('const isTxBlocked = () => Boolean('));
  assert.ok(gp.includes('return { ok: false, code: "REWARD_BUSY", error: "reward_busy" };'));
});
