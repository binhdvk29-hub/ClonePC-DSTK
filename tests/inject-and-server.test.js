import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ConfigStore, defaultAutoConfig } from '../src/config/store.js';
import { Coordinator } from '../src/core/coordinator.js';
import { createDashboardServer } from '../src/server/dashboard-server.js';
import { compareVersions, createAppUpdater } from '../src/core/updater.js';
import { buildHeadlessLaunchArgs, buildVisibleLaunchArgs, findBrowserExecutable, isHeadlessShellPath, writeNoTranslatePreferences } from '../src/cdp/browser-pool.js';
import { getHeadlessShellDir } from '../src/cdp/browser-installer.js';
import { generateAppIcon } from '../build/generate-icon.mjs';
import { buildPreloadScript } from '../src/inject/stealth-loop.js';
import { buildLoginAndProbeScript, buildCleanLogoutScript, buildScanCharNameScript } from '../src/inject/login-step.js';
import {
  buildAutoPilotInjectScript,
  buildPushAutoConfigScript,
  buildResetDayScript,
  SCRIPT_VER
} from '../src/inject/autopilot-core.js';
import {
  buildCloneSendMailScript,
  buildMainClaimMailScript
} from '../src/inject/transfer-mail-market.js';
import { patchGameScriptSource } from '../src/inject/game-patcher.js';

test('All generated volamidle.vn injection scripts parse with zero syntax errors and no leftover placeholders', () => {
  const preload = buildPreloadScript({ tabIndex: 2, accountId: 'acc-1', fpsHeadlessMs: 115, disableCanvasRender: true, sessionSnapshot: { k: 'v' } });
  const login = buildLoginAndProbeScript({ username: 'u1', password: 'p1', charName: 'TieuLongNu', characterSlot: 1 });
  const logout = buildCleanLogoutScript({ enableUyThac: false });
  const scanName = buildScanCharNameScript();
  const auto = buildAutoPilotInjectScript({
    tabIndex: 2,
    autoConfig: { ...defaultAutoConfig('CLONE'), evChristmasTreeHonor: true },
    touchMs: 0,
    immediate: true
  });
  const push = buildPushAutoConfigScript({ autoConfig: defaultAutoConfig('CLONE'), immediate: true });
  const reset = buildResetDayScript();
  const mailSend = buildCloneSendMailScript({ targetMainCharName: 'DaiCa', keepKnb: 100, sendKnbThreshold: 500 });
  const mailClaim = buildMainClaimMailScript();

  for (const [name, src] of [
    ['preload', preload], ['login', login], ['logout', logout], ['scanName', scanName],
    ['auto', auto], ['push', push], ['reset', reset], ['mailSend', mailSend], ['mailClaim', mailClaim]
  ]) {
    new vm.Script(src, { filename: name + '.js' });
  }

  assert.equal(preload.includes('__VLM_SKIP_DRAW__'), true);
  assert.equal(preload.includes('Math.min(Math.max(0, elapsed), 155)'), true);
  assert.equal(preload.includes('[native code]'), true);
  assert.equal(login.includes('#accountGate'), true);
  assert.equal(login.includes('heroName'), true);
  assert.equal(login.includes('#csel'), true);
  assert.equal(login.includes('#csGo'), true);
  assert.equal(login.includes('#tabLockBox'), true);
  assert.equal(login.includes('equipmentRecoveryNotice'), true);
  assert.equal(login.includes('lưu bản gốc và khôi phục trang bị'), true);
  assert.equal(auto.includes('Tự chọn Lưu bản gốc và khôi phục trang bị'), true);
  assert.equal(logout.includes('localGameAuth.logout'), true);
  assert.equal(auto.includes('__TAB__'), false);
  assert.equal(auto.includes('__CFG__'), false);
  assert.equal(auto.includes('__VER__'), false);
  assert.equal(auto.includes(SCRIPT_VER), true);
  assert.equal(auto.includes('evDongSonEnabled'), true);
  assert.equal(auto.includes('openDongSonBox'), true);
  assert.equal(auto.includes('satDailyLimit'), true);
  assert.equal(auto.includes('world-boss-native-hud'), true);
  assert.equal(mailSend.includes('/api/mail/send'), true);
  assert.equal(mailClaim.includes('/api/mail/'), true);

  const uiJs = fs.readFileSync(new URL('../src/ui/app.js', import.meta.url), 'utf8');
  assert.equal(uiJs.includes('aEvDongSon'), true);
  assert.equal(uiJs.includes('aSatDailyLimit'), true);
  assert.equal(uiJs.includes('aCharSlot'), true);
});

test('patchGameScriptSource patches real volamidle.vn game.js cleanly when available', () => {
  const realGameJs = 'd:/src vlidle/New folder/client/client/game.js';
  if (!fs.existsSync(realGameJs)) return;
  const raw = fs.readFileSync(realGameJs, 'utf8');
  const patched = patchGameScriptSource(raw);
  assert.equal(patched.includes('window.__VLM_GAME_STATE__'), true);
  assert.equal(patched.includes('__vlmTowerKiteStep'), true);
  assert.equal(patched.includes('__vlmGetTowerArena'), true);
  assert.equal(patched.includes('__vlmBlockTowerMount'), true);
  assert.equal(patched.includes('__vlmOrbitTowerActive'), true);
  assert.equal(patched.includes('!__vlmBlockTowerMount() && Ka(!0, !0)'), true);
  assert.equal(patched.includes('S3() && !__vlmBlockTowerMount()'), true);
  assert.equal(patched.includes('__vlmTowerKiteStep(A);\n  if (typeof __vlmVuotAiCombatStep === "function") __vlmVuotAiCombatStep(A);\n  ($1() && Ah(A),'), true);
  assert.equal(patched.includes('!window.__VLM_BLOCK_DATAU__ &&'), true);
  assert.equal(patched.includes('var __vlmDoingSatThu = () => !!l.sat &&'), true);
  assert.equal(patched.includes('startAssassin: function ()'), true);
  assert.equal(patched.includes('startBoat: function ()'), true);
  assert.equal(patched.includes('boss3tier'), true);
  new vm.Script(patched, { filename: 'game.patched.js' });
});


test('Dashboard HTTP server serves UI, state API, proxy CRUD, account CRUD, and preserves masked passwords', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clone-pc-srv-'));
  const store = new ConfigStore(dir);
  store.load();
  const coordinator = new Coordinator(store);
  const server = createDashboardServer({ store, coordinator });

  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;

    // Static assets
    const htmlRes = await fetch(`${base}/`);
    assert.equal(htmlRes.status, 200);
    assert.match(await htmlRes.text(), /ĐSTK Clone/);

    const jsRes = await fetch(`${base}/app.js`);
    assert.equal(jsRes.status, 200);

    // Add proxy
    const pxRes = await fetch(`${base}/api/proxies`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'px1', name: 'VN Proxy 1', rawProxy: '10.2.3.4:8080:u:p', maxOnline: 8 })
    });
    assert.equal(pxRes.status, 200);

    // Bulk import accounts
    const bulkRes = await fetch(`${base}/api/accounts/bulk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'main1|secretMain|MAIN|direct|Boss\nclone1|secret1|CLONE|px1' })
    });
    assert.equal(bulkRes.status, 200);
    const bulkJson = await bulkRes.json();
    assert.equal(bulkJson.addedCount, 2);

    // Check masked password in /api/state and password preservation on edit
    const stRes = await fetch(`${base}/api/state`);
    const stJson = await stRes.json();
    assert.equal(stJson.accounts.length, 2);
    const cloneDto = stJson.accounts.find((a) => a.username === 'clone1');
    assert.equal(cloneDto.password, '••••••');

    const editRes = await fetch(`${base}/api/accounts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...cloneDto, charName: 'CloneFarm01', password: '••••••' })
    });
    assert.equal(editRes.status, 200);
    assert.equal(store.getAccount(cloneDto.id).password, 'secret1');
    assert.equal(store.getAccount(cloneDto.id).charName, 'CloneFarm01');

    // Partial toggle of keepRunningAfterDaily preserves username/password/charName/configs
    const keepRes = await fetch(`${base}/api/accounts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: cloneDto.id, keepRunningAfterDaily: true })
    });
    assert.equal(keepRes.status, 200);
    assert.equal(store.getAccount(cloneDto.id).keepRunningAfterDaily, true);
    assert.equal(store.getAccount(cloneDto.id).username, 'clone1');
    assert.equal(store.getAccount(cloneDto.id).password, 'secret1');
    assert.equal(store.getAccount(cloneDto.id).charName, 'CloneFarm01');

    // Cross-platform Export & Bulk Update endpoints
    const expRes = await fetch(`${base}/api/accounts/export`);
    assert.equal(expRes.status, 200);
    const expJson = await expRes.json();
    assert.equal(expJson.ok, true);
    assert.match(expJson.text, /clone1\|secret1\|CLONE\|px1\|CloneFarm01\|1/);

    const bulkUpdRes = await fetch(`${base}/api/accounts/bulk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: 'clone1|secretUpdated|CLONE|px1|CloneFarm02|0',
        updateExisting: true
      })
    });
    assert.equal(bulkUpdRes.status, 200);
    const bulkUpdJson = await bulkUpdRes.json();
    assert.equal(bulkUpdJson.updatedCount, 1);
    assert.equal(store.getAccount(cloneDto.id).password, 'secretUpdated');
    assert.equal(store.getAccount(cloneDto.id).keepRunningAfterDaily, false);

    // Account reorder endpoint
    const reorderRes = await fetch(`${base}/api/accounts/reorder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: cloneDto.id, direction: 'up' })
    });
    assert.equal(reorderRes.status, 200);
    assert.equal(store.listAccounts()[0].id, cloneDto.id);

    // Health endpoint
    const healthRes = await fetch(`${base}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.accounts, 2);

    // Favicon endpoint (200 if generated, 204 if absent)
    const favRes = await fetch(`${base}/favicon.ico`);
    assert.ok(favRes.status === 200 || favRes.status === 204);

    // Apply auto to ALL accounts (MAIN + CLONE) with checked event exchange list
    const allAutoRes = await fetch(`${base}/api/accounts/apply-auto-all`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        autoConfig: {
          farmMap: 'Vi sơn đảo',
          stUseMax: 15,
          doiNguyenLieu: ['Tiểu Hồng Bao', 'Đại Hồng Bao', '__ALL_OTHERS__']
        }
      })
    });
    assert.equal(allAutoRes.status, 200);
    const allAutoJson = await allAutoRes.json();
    assert.equal(allAutoJson.updatedCount, 2);
    assert.equal(allAutoJson.pushedRunningCount, 0);
    for (const acc of store.listAccounts()) {
      assert.equal(acc.autoConfig.farmMap, 'Vi sơn đảo');
      assert.equal(acc.autoConfig.stUseMax, 15);
      assert.deepEqual(acc.autoConfig.doiNguyenLieu, ['Hồng Bao', 'Đại Hồng Bao']);
    }

    // Free RAM endpoint
    const ramRes = await fetch(`${base}/api/system/free-ram`, { method: 'POST' });
    assert.equal(ramRes.status, 200);
    const ramJson = await ramRes.json();
    assert.equal(ramJson.ok, true);
    assert.equal(ramJson.tabsCleaned, 0);
    assert.ok(ramJson.system.totalRamGb > 0);
    assert.ok(ramJson.system.nodeRssMb > 0);

    // Reset transfer stats endpoint
    const clAcc = store.listAccounts().find((a) => a.role === 'CLONE');
    store.recordTransferStats(clAcc.id, { knb: 5000, items: 3 });
    assert.equal(store.getAccount(clAcc.id).stats.totalKnbSent, 5000);
    const resetRes = await fetch(`${base}/api/system/reset-transfer-stats`, { method: 'POST' });
    assert.equal(resetRes.status, 200);
    const resetJson = await resetRes.json();
    assert.equal(resetJson.ok, true);
    assert.equal(store.getAccount(clAcc.id).stats.totalKnbSent, 0);
    assert.equal(store.getAccount(clAcc.id).stats.totalItemsSent, 0);

    // Updating MAIN charName automatically syncs targetMainCharName to unlinked CLONEs
    const mainAcc = store.listAccounts().find((a) => a.role === 'MAIN');
    const upMainRes = await fetch(`${base}/api/accounts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...mainAcc, password: '••••••', charName: 'DaiCa99' })
    });
    assert.equal(upMainRes.status, 200);
    const updatedClone = store.listAccounts().find((a) => a.role === 'CLONE');
    assert.equal(updatedClone.transferConfig.targetMainCharName, 'DaiCa99');
  } finally {
    server.cleanup();
    server.close();
    await coordinator.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Shutdown endpoint requires matching X-Shutdown-Token and triggers callback', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clone-pc-shut-'));
  const store = new ConfigStore(dir);
  store.load();
  const coordinator = new Coordinator(store);
  let shutdownCalled = false;
  const server = createDashboardServer({
    store,
    coordinator,
    shutdownToken: 'tok-secret-123',
    onShutdown: () => {
      shutdownCalled = true;
    }
  });

  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;

    const badRes = await fetch(`${base}/api/system/shutdown`, {
      method: 'POST',
      headers: { 'X-Shutdown-Token': 'wrong-token' }
    });
    assert.equal(badRes.status, 403);
    assert.equal(shutdownCalled, false);

    const okRes = await fetch(`${base}/api/system/shutdown`, {
      method: 'POST',
      headers: { 'X-Shutdown-Token': 'tok-secret-123' }
    });
    assert.equal(okRes.status, 200);
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(shutdownCalled, true);
  } finally {
    server.cleanup();
    server.close();
    await coordinator.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('generateAppIcon creates valid multi-resolution ICO with 5 images', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clone-pc-ico-'));
  const icoPath = path.join(dir, 'test.ico');
  try {
    generateAppIcon(icoPath);
    const buf = fs.readFileSync(icoPath);
    assert.equal(buf.readUInt16LE(0), 0); // reserved
    assert.equal(buf.readUInt16LE(2), 1); // type = 1 (ICO)
    assert.equal(buf.readUInt16LE(4), 5); // 16, 32, 48, 64, 256
    assert.equal(buf[6], 16);
    assert.equal(buf[6 + 16], 32);
    assert.equal(buf[6 + 32], 48);
    assert.equal(buf[6 + 48], 64);
    assert.equal(buf[6 + 64], 0); // 256 encoded as 0
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('buildHeadlessLaunchArgs includes strict low-RAM V8 and Chromium flags', () => {
  const args = buildHeadlessLaunchArgs({
    port: 9222,
    userDataDir: 'C:\\tmp\\pool-1',
    headless: true,
    lowRamMode: true,
    v8MaxHeapMb: 128
  });
  assert.ok(args.includes('--window-size=360,640'));
  assert.ok(args.includes('--headless=new'));
  assert.ok(args.includes('--js-flags=--max-old-space-size=128 --max-semi-space-size=2 --optimize-for-size'));
  assert.ok(args.includes('--aggressive-cache-discard'));
  assert.ok(args.includes('--disable-webgl'));
  assert.ok(args.includes('--force-webrtc-ip-handling-policy=disable_non_proxied_udp'));
  assert.ok(args.includes('--disable-component-update'));
  assert.ok(args.includes('--edge-skip-compat-layer-relaunch'));
  assert.ok(!args.includes('--simulate-outdated-no-au=Tue, 31 Dec 2099 23:59:59 GMT'));
  assert.equal(args.includes('--blink-settings=imagesEnabled=false'), false);

  const shellArgs = buildHeadlessLaunchArgs({
    port: 9223,
    userDataDir: 'C:\\tmp\\pool-2',
    headless: true,
    lowRamMode: true,
    v8MaxHeapMb: 128,
    isHeadlessShell: true
  });
  assert.equal(shellArgs.includes('--headless=new'), false);
  assert.equal(shellArgs.includes('--blink-settings=imagesEnabled=false'), false);
  assert.ok(shellArgs.includes('--js-flags=--max-old-space-size=128 --max-semi-space-size=2 --optimize-for-size'));
});

test('findBrowserExecutable selects chrome-headless-shell for headless and skips it for visible GUI', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clone-pc-shell-'));
  try {
    const shellDir = getHeadlessShellDir(dir);
    fs.mkdirSync(shellDir, { recursive: true });
    const fakeShell = path.join(shellDir, 'chrome-headless-shell.exe');
    fs.writeFileSync(fakeShell, 'stub');

    assert.equal(isHeadlessShellPath(fakeShell), true);
    const pickedHeadless = findBrowserExecutable('', { dataDir: dir, preferHeadlessShell: true, requireVisibleGui: false });
    assert.equal(pickedHeadless, fakeShell);

    const pickedGui = findBrowserExecutable(fakeShell, { dataDir: dir, preferHeadlessShell: true, requireVisibleGui: true });
    assert.notEqual(pickedGui, fakeShell);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createAppUpdater detects staged update in portable .update folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clone-pc-upd-'));
  try {
    const portableRoot = path.join(dir, 'ClonePC');
    const appDir = path.join(portableRoot, 'app');
    const updAppDir = path.join(portableRoot, '.update', 'app', 'src');
    fs.mkdirSync(appDir, { recursive: true });
    fs.mkdirSync(updAppDir, { recursive: true });
    fs.writeFileSync(path.join(portableRoot, 'DSTKClone.exe'), 'old');
    fs.writeFileSync(path.join(appDir, 'build-meta.json'), JSON.stringify({
      version: '1.0.0',
      buildId: '20261210-100000',
      builtAt: '2026-12-10T10:00:00.000Z'
    }));
    fs.writeFileSync(path.join(portableRoot, '.update', 'DSTKClone.exe'), 'new');
    fs.writeFileSync(path.join(updAppDir, 'main.js'), '// main');
    fs.writeFileSync(path.join(portableRoot, '.update', 'build-meta.json'), JSON.stringify({
      version: '1.0.0',
      buildId: '20261210-112000',
      builtAt: '2026-12-10T11:20:00.000Z'
    }));

    const updater = createAppUpdater({ projectRoot: appDir, onShutdown: () => {} });
    const st = updater.getStatus();
    assert.equal(st.isPortable, true);
    assert.equal(st.currentBuildId, '20261210-100000');
    assert.equal(st.hasStagedUpdate, true);
    assert.equal(st.stagedBuildId, '20261210-112000');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createAppUpdater disables local rebuild for standalone app outside sourceDir/dist/DSTKClone', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clone-pc-upd-outside-'));
  try {
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(path.join(repoDir, 'build'), { recursive: true });
    fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'build', 'build-app.mjs'), '// build');
    fs.writeFileSync(path.join(repoDir, 'src', 'main.js'), '// newer source');

    // 1. Standalone app OUTSIDE repoDir/dist/DSTKClone with leftover sourceDir
    const standaloneApp = path.join(dir, 'Standalone', 'DSTKClone', 'app');
    fs.mkdirSync(standaloneApp, { recursive: true });
    fs.writeFileSync(path.join(path.dirname(standaloneApp), 'DSTKClone.exe'), 'exe');
    fs.writeFileSync(path.join(standaloneApp, 'build-meta.json'), JSON.stringify({
      version: '1.0.52',
      releaseTag: 'v1.0.52',
      buildId: '20261226-215513',
      builtAt: '2020-01-01T00:00:00.000Z',
      sourceDir: repoDir
    }));

    const mockFetch = async (url) => {
      if (String(url).includes('/releases/latest')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            tag_name: 'v1.0.55',
            name: 'ĐSTK Clone v1.0.55',
            published_at: '2026-12-27T00:00:00.000Z',
            assets: [{ name: 'ClonePC-Update.zip', browser_download_url: 'https://example.com/ClonePC-Update.zip' }]
          })
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };

    const standaloneUpdater = createAppUpdater({ projectRoot: standaloneApp, onShutdown: () => {}, fetchImpl: mockFetch });
    const stOutside = await standaloneUpdater.getStatusAsync({ forceRemote: true });
    assert.equal(stOutside.isPortable, true);
    assert.equal(stOutside.canBuildFromSource, false);
    assert.equal(stOutside.hasSourceChanges, false);
    assert.equal(stOutside.hasGithubUpdate, true);
    assert.equal(stOutside.githubTargetId, 'v1.0.55');

    // 2. Portable app INSIDE repoDir/dist/DSTKClone keeps local rebuild enabled
    const repoDistApp = path.join(repoDir, 'dist', 'DSTKClone', 'app');
    fs.mkdirSync(repoDistApp, { recursive: true });
    fs.writeFileSync(path.join(path.dirname(repoDistApp), 'DSTKClone.exe'), 'exe');
    fs.writeFileSync(path.join(repoDistApp, 'build-meta.json'), JSON.stringify({
      version: '1.0.54',
      releaseTag: 'v1.0.54',
      buildId: '20261226-220000',
      builtAt: '2020-01-01T00:00:00.000Z',
      sourceDir: repoDir
    }));

    const devUpdater = createAppUpdater({ projectRoot: repoDistApp, onShutdown: () => {}, fetchImpl: mockFetch });
    const stInside = devUpdater.getStatus();
    assert.equal(stInside.isPortable, true);
    assert.equal(stInside.canBuildFromSource, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('Coordinator.startAccount deduplicates concurrent staggered starts and stopAll aborts queued launches', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clone-pc-dedup-'));
  try {
    const store = new ConfigStore(dir);
    store.load();
    store.updateSettings({ staggerLoginMs: 80 });
    const c1 = store.upsertAccount({ username: 'c1', password: 'p', role: 'CLONE' });
    const c2 = store.upsertAccount({ username: 'c2', password: 'p', role: 'CLONE' });

    const coordinator = new Coordinator(store);
    let createCalls = 0;
    let shutdownCalls = 0;
    const closedTargets = [];

    coordinator.pool.createIsolatedPage = async ({ accountId }) => {
      createCalls++;
      return {
        page: {
          onCdp: () => {},
          send: async () => ({})
        },
        closePage: async () => {
          closedTargets.push(accountId);
        }
      };
    };
    coordinator.pool.shutdownAll = async () => {
      shutdownCalls++;
    };

    // Call startAccount 5 times concurrently on the same account -> synchronously STARTING on call #1
    const p1 = coordinator.startAccount(c1.id);
    assert.equal(coordinator._getRuntime(c1.id).status, 'STARTING');
    await Promise.all([
      p1,
      coordinator.startAccount(c1.id),
      coordinator.startAccount(c1.id),
      coordinator.startAccount(c1.id),
      coordinator.startAccount(c1.id)
    ]);
    assert.equal(createCalls, 1);

    // Queue c2 (staggered), then call stopAll() immediately before stagger finishes -> c2 must NOT open a tab!
    const beforeCalls = createCalls;
    const p2 = coordinator.startAccount(c2.id);
    await coordinator.stopAll();
    await p2.catch(() => {});
    assert.equal(createCalls, beforeCalls);
    assert.ok(shutdownCalls >= 1);
    assert.ok(closedTargets.includes(c1.id));

    await coordinator.shutdown();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('createAppUpdater detects newer GitHub Release and ignores identical releaseTag', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clone-pc-gh-rel-'));
  try {
    const portableRoot = path.join(dir, 'ClonePC');
    const appDir = path.join(portableRoot, 'app');
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(path.join(portableRoot, 'DSTKClone.exe'), 'exe');
    fs.writeFileSync(path.join(appDir, 'build-meta.json'), JSON.stringify({
      version: '1.0.0',
      buildId: '20261210-100000',
      builtAt: '2026-12-10T10:00:00.000Z',
      releaseTag: 'v1.0.0',
      commitSha: 'aaaa1111',
      githubRepo: 'owner/repo',
      githubBranch: 'main'
    }));

    const mockFetchNewer = async (url) => {
      if (url.includes('/releases/latest')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            tag_name: 'v1.1.0',
            name: 'Clone PC v1.1.0',
            published_at: '2026-12-10T12:00:00.000Z',
            assets: [
              { name: 'ClonePC-Update.zip', browser_download_url: 'https://example.test/ClonePC-Update.zip' }
            ]
          })
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };

    const updater = createAppUpdater({ projectRoot: appDir, onShutdown: () => {}, fetchImpl: mockFetchNewer });
    const st = await updater.getStatusAsync({ forceRemote: true });
    assert.equal(st.hasGithubUpdate, true);
    assert.equal(st.githubSource, 'release');
    assert.equal(st.githubTargetId, 'v1.1.0');

    // Identical releaseTag + matching commitSha -> no update
    const mockFetchSame = async (url) => {
      if (url.includes('/releases/latest')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            tag_name: 'v1.0.0',
            published_at: '2026-12-10T10:00:00.000Z',
            assets: [
              { name: 'ClonePC-Update.zip', browser_download_url: 'https://example.test/ClonePC-Update.zip' }
            ]
          })
        };
      }
      if (url.includes('/commits/main')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            sha: 'aaaa1111',
            commit: { message: 'initial', committer: { date: '2026-12-10T10:00:00.000Z' } }
          })
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };
    const updaterSame = createAppUpdater({ projectRoot: appDir, onShutdown: () => {}, fetchImpl: mockFetchSame });
    const stSame = await updaterSame.getStatusAsync({ forceRemote: true });
    assert.equal(stSame.hasGithubUpdate, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createAppUpdater falls back to GitHub branch commit zipball when no release exists', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clone-pc-gh-br-'));
  try {
    const portableRoot = path.join(dir, 'ClonePC');
    const appDir = path.join(portableRoot, 'app');
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(path.join(portableRoot, 'DSTKClone.exe'), 'exe');
    fs.writeFileSync(path.join(appDir, 'build-meta.json'), JSON.stringify({
      version: '1.0.0',
      buildId: '20261210-100000',
      builtAt: '2026-12-10T10:00:00.000Z',
      commitSha: 'oldsha000',
      githubRepo: 'owner/repo',
      githubBranch: 'main'
    }));

    const mockFetchBranch = async (url) => {
      if (url.includes('/releases/latest')) {
        return { ok: false, status: 404, json: async () => ({}) };
      }
      if (url.includes('/commits/main')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            sha: 'abcdef1234567890',
            commit: { message: 'fix: update autopilot', committer: { date: '2026-12-10T10:05:00.000Z' } }
          })
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };

    const updater = createAppUpdater({ projectRoot: appDir, onShutdown: () => {}, fetchImpl: mockFetchBranch });
    const st = await updater.getStatusAsync({ forceRemote: true });
    assert.equal(st.hasGithubUpdate, true);
    assert.equal(st.githubSource, 'branch');
    assert.equal(st.githubTargetId, 'gh-abcdef1');
    assert.equal(st.githubNotes, 'fix: update autopilot');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('compareVersions and createAppUpdater prevent false alerts and downgrades when release exists', async () => {
  assert.equal(compareVersions('v1.2.2', '1.2.2'), 0);
  assert.equal(compareVersions('v1.2.1', '1.2.2'), -1);
  assert.equal(compareVersions('v1.2.3', '1.2.2'), 1);
  assert.equal(compareVersions('v1.10.0', '1.2.2'), 1);
  assert.equal(compareVersions('v20261211-234944', '1.2.2'), null);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clone-pc-semver-upd-'));
  try {
    const portableRoot = path.join(dir, 'ClonePC');
    const appDir = path.join(portableRoot, 'app');
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(path.join(portableRoot, 'DSTKClone.exe'), 'exe');
    fs.writeFileSync(path.join(appDir, 'build-meta.json'), JSON.stringify({
      version: '1.2.2',
      buildId: '20261212-135000',
      builtAt: '2026-12-12T06:50:00.000Z',
      releaseTag: 'v1.2.2',
      commitSha: 'localsha1',
      githubRepo: 'owner/repo',
      githubBranch: 'main'
    }));

    // 1. Same releaseTag v1.2.2 must NOT fall through to /commits/main even if commitSha differs!
    let hitCommits = false;
    const mockSameRelease = async (url) => {
      if (url.includes('/releases/latest')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            tag_name: 'v1.2.2',
            published_at: '2026-12-12T07:05:00.000Z',
            assets: [{ name: 'ClonePC-Update.zip', browser_download_url: 'https://example.test/u.zip' }]
          })
        };
      }
      if (url.includes('/commits/')) {
        hitCommits = true;
        return { ok: true, status: 200, json: async () => ({ sha: 'othersha9', commit: { message: 'later commit' } }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };
    const u1 = createAppUpdater({ projectRoot: appDir, onShutdown: () => {}, fetchImpl: mockSameRelease });
    const st1 = await u1.getStatusAsync({ forceRemote: true });
    assert.equal(st1.hasGithubUpdate, false);
    assert.equal(hitCommits, false, 'updater must NOT fall through to branch commits when valid release exists');

    // 2. Older remote release (v1.2.1 < v1.2.2) must NOT trigger downgrade alert
    const mockOlderRelease = async (url) => {
      if (url.includes('/releases/latest')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            tag_name: 'v1.2.1',
            published_at: '2026-12-12T07:10:00.000Z',
            assets: [{ name: 'ClonePC-Update.zip', browser_download_url: 'https://example.test/u.zip' }]
          })
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };
    const u2 = createAppUpdater({ projectRoot: appDir, onShutdown: () => {}, fetchImpl: mockOlderRelease });
    const st2 = await u2.getStatusAsync({ forceRemote: true });
    assert.equal(st2.hasGithubUpdate, false);

    // 3. Legacy timestamp tag on local (e.g. v20261211-234944) vs SemVer v1.2.2 -> if publishedAt is only 35s after builtAt, ignore false alert; if publishedAt is newer by >2m, allow upgrading to v1.2.2!
    const updDir = path.join(portableRoot, '.update');
    fs.mkdirSync(path.join(updDir, 'app', 'src'), { recursive: true });
    fs.writeFileSync(path.join(updDir, 'DSTKClone.exe'), 'exe');
    fs.writeFileSync(path.join(updDir, 'app', 'src', 'main.js'), '// stub');
    fs.writeFileSync(path.join(updDir, 'build-meta.json'), JSON.stringify({
      version: '1.2.2',
      buildId: '20261212-135000',
      releaseTag: 'v1.2.2',
      commitSha: 'localsha1'
    }));
    // Staged update with identical releaseTag/buildId must NOT set hasStagedUpdate=true
    assert.equal(u1.getStatus().hasStagedUpdate, false);

    // 4. Newer remote release (v1.2.3 > v1.2.2) MUST detect update
    const mockNewer = async (url) => {
      if (url.includes('/releases/latest')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            tag_name: 'v1.2.3',
            published_at: '2026-12-12T07:15:00.000Z',
            assets: [{ name: 'ClonePC-Update.zip', browser_download_url: 'https://example.test/u123.zip' }]
          })
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };
    const u3 = createAppUpdater({ projectRoot: appDir, onShutdown: () => {}, fetchImpl: mockNewer });
    const st3 = await u3.getStatusAsync({ forceRemote: true });
    assert.equal(st3.hasGithubUpdate, true);
    assert.equal(st3.githubTargetId, 'v1.2.3');

    // 5. HTTP 403 rate-limit on api.github.com must fall back to github.com web redirect + expanded_assets
    const mockRateLimited403 = async (url) => {
      if (url.startsWith('https://api.github.com/')) {
        return { ok: false, status: 403, json: async () => ({ message: 'API rate limit exceeded' }) };
      }
      if (url === 'https://github.com/owner/repo/releases/latest') {
        return {
          ok: false,
          status: 302,
          headers: new Map([['location', 'https://github.com/owner/repo/releases/tag/v1.2.19']])
        };
      }
      if (url.includes('/releases/expanded_assets/v1.2.19')) {
        return {
          ok: true,
          status: 200,
          text: async () => '<a href="/owner/repo/releases/download/v1.2.19/ClonePC-Update.zip">ClonePC-Update.zip</a>'
        };
      }
      return { ok: false, status: 404, text: async () => '' };
    };
    const u403 = createAppUpdater({ projectRoot: appDir, onShutdown: () => {}, fetchImpl: mockRateLimited403 });
    const gh403 = await u403.checkGithubUpdate({ force: true });
    assert.equal(gh403.hasGithubUpdate, true);
    assert.equal(gh403.githubSource, 'release');
    assert.equal(gh403.githubTargetId, 'v1.2.19');
    assert.equal(gh403.githubAssetName, 'ClonePC-Update.zip');
    assert.equal(
      gh403.githubDownloadUrl,
      'https://github.com/owner/repo/releases/download/v1.2.19/ClonePC-Update.zip'
    );
    assert.equal(gh403.githubError, '');
    const st403 = await u403.getStatusAsync({ forceRemote: false });
    assert.equal(st403.hasGithubUpdate, true);
    assert.equal(st403.githubTargetId, 'v1.2.19');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('buildVisibleLaunchArgs launches standalone app window directly at gameUrl and disables browser CPU bloat', () => {
  const directArgs = buildVisibleLaunchArgs({
    port: 9333,
    userDataDir: 'C:\\tmp\\inspect-1',
    gameUrl: 'https://volamidle.vn/',
    proxyGroup: { proxyUrl: 'socks5://127.0.0.1:41000' },
    needsAuth: false
  });
  assert.ok(directArgs.includes('--app=https://volamidle.vn/'));
  assert.equal(directArgs.includes('--app=about:blank'), false);
  assert.ok(directArgs.includes('--disable-background-networking'));
  assert.ok(directArgs.includes('--renderer-process-limit=1'));
  assert.ok(directArgs.includes('--force-webrtc-ip-handling-policy=disable_non_proxied_udp'));
  assert.ok(directArgs.includes('--disable-translate'));
  assert.ok(directArgs.includes('--lang=vi'));
  assert.ok(directArgs.includes('--disable-component-update'));
  assert.ok(directArgs.includes('--edge-skip-compat-layer-relaunch'));
  assert.ok(!directArgs.includes('--simulate-outdated-no-au=Tue, 31 Dec 2099 23:59:59 GMT'));

  const authArgs = buildVisibleLaunchArgs({
    port: 9334,
    userDataDir: 'C:\\tmp\\inspect-2',
    gameUrl: 'https://volamidle.vn/',
    proxyGroup: { proxyUrl: 'http://1.2.3.4:8080', username: 'u', password: 'p' },
    needsAuth: true
  });
  assert.ok(authArgs.includes('--app=about:blank'));
});

test('buildPreloadScript derives per-account jxDev, masks Function.prototype.toString, and skips stale save keys', () => {
  const s1 = buildPreloadScript({ accountId: 'acc-1', deviceIdSeed: 'pc-shared-seed-1234' });
  const s2 = buildPreloadScript({ accountId: 'acc-2', deviceIdSeed: 'pc-shared-seed-1234' });
  const m1 = s1.match(/var devSeed = "([^"]+)"/);
  const m2 = s2.match(/var devSeed = "([^"]+)"/);
  assert.ok(m1 && m2);
  assert.notEqual(m1[1], m2[1]);
  assert.notEqual(m1[1], 'pc-shared-seed-1234');
  assert.ok(s1.includes('nativeToStringMap'));
  assert.ok(s1.includes('isStaleSaveKey'));
  assert.ok(s1.includes('vltk_reward_pending:'));
  assert.ok(s1.includes('RTCPeerConnection'));
  assert.ok(s1.includes('iceTransportPolicy'));
  assert.ok(s1.includes('__PC_FORCE_SKIP_DRAW__'));

  const prefDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clone-pc-pref-'));
  try {
    writeNoTranslatePreferences(prefDir);
    const prefs = JSON.parse(fs.readFileSync(path.join(prefDir, 'Default', 'Preferences'), 'utf8'));
    assert.equal(prefs.translate.enabled, false);
  } finally {
    fs.rmSync(prefDir, { recursive: true, force: true });
  }
});


test('UI statusMeta assigns distinct colors for RUNNING, TRANSFERRING, PAUSED_VISIBLE, manualPaused, LOGGING_IN and ERROR', () => {
  const html = fs.readFileSync(path.join(process.cwd(), 'src/ui/index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(process.cwd(), 'src/ui/app.js'), 'utf8');
  assert.ok(html.includes('.st-b') && html.includes('.dot.b'));
  assert.ok(html.includes('.st-p') && html.includes('.dot.p'));
  const match = appJs.match(/function statusMeta\(st,\s*rt\s*=\s*null\)\s*\{[\s\S]*?\n\}/);
  assert.ok(match, 'statusMeta function must exist');
  const statusMeta = new Function(`${match[0]}; return statusMeta;`)();
  assert.equal(statusMeta('RUNNING').cls, 'st-g');
  assert.equal(statusMeta('TRANSFERRING').cls, 'st-b');
  assert.equal(statusMeta('PAUSED_VISIBLE').cls, 'st-p');
  assert.equal(statusMeta('LOGGING_IN').cls, 'st-r');
  assert.equal(statusMeta('STARTING').cls, 'st-r');
  assert.equal(statusMeta('ERROR').cls, 'st-r');
  assert.equal(statusMeta('STOPPED', { error: 'login fail' }).cls, 'st-r');
  assert.equal(statusMeta('STOPPED', { manualPaused: true }).cls, 'st-y');
  assert.equal(statusMeta('STOPPED', {}).cls, '');
});


test('UI renderTableAndSummary and renderSummaryTab render accounts without ReferenceError', () => {
  const appJs = fs.readFileSync(path.join(process.cwd(), 'src/ui/app.js'), 'utf8');
  const mkEl = () => ({
    innerHTML: '',
    textContent: '',
    value: '',
    checked: false,
    disabled: false,
    style: {},
    dataset: {},
    children: [],
    classList: { toggle() {}, add() {}, remove() {}, contains() { return false; } },
    addEventListener() {},
    getBoundingClientRect: () => ({ height: 800, width: 1200, top: 0, left: 0 }),
    querySelectorAll() { return []; },
    querySelector() { return null; },
    closest() { return null; },
    contains() { return false; }
  });
  const els = new Map();
  const getEl = (id) => {
    if (!els.has(id)) els.set(id, mkEl());
    return els.get(id);
  };
  const sandbox = {
    console,
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Map,
    Set,
    JSON,
    Promise,
    setTimeout: () => 0,
    clearTimeout: () => {},
    localStorage: { getItem: () => null, setItem() {} },
    fetch: () => new Promise(() => {}),
    EventSource: function EventSource() { this.addEventListener = () => {}; },
    document: {
      documentElement: { style: { setProperty() {} } },
      body: mkEl(),
      activeElement: null,
      getElementById: getEl,
      querySelectorAll: () => [],
      querySelector: () => null,
      addEventListener() {}
    },
    window: { addEventListener() {}, innerHeight: 800, innerWidth: 1200 }
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(appJs, ctx);
  vm.runInContext(`
    state = {
      accounts: [{
        id: 'a1',
        username: 'clone01',
        charName: 'TieuLongNu',
        role: 'CLONE',
        enabled: true,
        proxyGroupId: 'direct',
        autoConfig: {},
        transferConfig: { targetMainCharName: 'Main01' },
        stats: { dailyDate: '2026-12-16', knbSentToday: 500, itemsSentToday: 2, totalKnbSent: 1500, totalItemsSent: 5, totalTransfers: 2 },
        dailyProgress: { farmDoneDate: '2026-12-16', towerFloorToday: 120 },
        runtime: { status: 'RUNNING', knb: 100, gold: 50, heapMb: 80, telemetry: {} }
      }],
      proxyGroups: [{ id: 'direct', name: 'IP Goc', maxOnline: 8 }],
      settings: { maxPerIp: 8 },
      queueSummary: { vnDate: '2026-12-16', runningCount: 1, waitingCount: 0, doneTodayCount: 1, bossMissed: [] },
      rareLootHistory: [{ at: Date.now(), charName: 'TieuLongNu', kind: 'Đồ Phổ', itemName: 'Đồ Phổ Cấp 1', source: 'Boss HK giờ' }]
    };
    renderTableAndSummary();
    renderSummaryTab(document.getElementById('tabBody'));
  `, ctx);
  const tbodyHtml = els.get('accountsTbody').innerHTML;
  assert.ok(tbodyHtml.includes('TieuLongNu'), 'rendered row should include character name');
  assert.ok(tbodyHtml.includes('500'), 'rendered row should include knbSentToday');

  const html = fs.readFileSync(path.join(process.cwd(), 'src/ui/index.html'), 'utf8');
  assert.ok(html.includes('window.__vlmUiReady') && html.includes('vlm_boot_reload_cnt') && html.includes('location.reload()'), 'index.html boot watchdog must auto-reload');
  assert.ok(appJs.includes('bootInitialState') && appJs.includes('window.__vlmUiReady = true') && appJs.includes('sseDisconnectedSince'), 'app.js must retry boot and auto-reload on prolonged SSE disconnect');
});

test('leaveTown exits town cleanly and selectZone blocks map-start in town under serverAuth', () => {
  const patcherSrc = fs.readFileSync(path.join(process.cwd(), 'src/inject/game-patcher.js'), 'utf8');
  const startIdx = patcherSrc.indexOf('leaveTown: function ()');
  const endIdx = patcherSrc.indexOf('setAutoMap: function (enabled)');
  assert.ok(startIdx > 0 && endIdx > startIdx, 'game-patcher.js must expose leaveTown before setAutoMap');
  const snippet = `({ ${patcherSrc.slice(startIdx, endIdx).trim().replace(/,$/, '')} })`;

  let enCalls = 0;
  let onCalls = 0;
  const ctx = {
    o: { fac: 'wudang', mode: 'farm', autoMap: false },
    l: { town: true, dg: null, tower: null, deadT: 0, trongThuong: false, tpCd: 0 },
    en: () => { enCalls += 1; },
    On: () => { onCalls += 1; return Promise.resolve(); },
    localEquipmentSourceActive: () => true,
    localRewardBusy: false,
    localRewardPending: () => false,
    window: { localGameStorage: { frozen: false } }
  };
  const actions = vm.runInNewContext(snippet, ctx);

  // When dead or tpCd > 0 -> do not call en()
  ctx.l.deadT = 2;
  assert.deepEqual({ ...actions.leaveTown() }, { ok: false, reason: 'cooldown_or_dead' });
  assert.equal(enCalls, 0);
  ctx.l.deadT = 0;
  ctx.l.tpCd = 0.2;
  assert.deepEqual({ ...actions.leaveTown() }, { ok: false, reason: 'cooldown_or_dead' });
  assert.equal(enCalls, 0);
  ctx.l.tpCd = 0;

  // When storage frozen -> busy
  ctx.window.localGameStorage.frozen = true;
  assert.deepEqual({ ...actions.leaveTown() }, { ok: false, reason: 'busy' });
  assert.equal(enCalls, 0);
  ctx.window.localGameStorage.frozen = false;

  // selectZone must block map-start when serverAuth && l.town
  assert.deepEqual({ ...actions.selectZone(10, 0, false) }, { ok: false, reason: 'in_town' });
  assert.equal(onCalls, 0);

  // Ready in town -> leaveTown calls en()
  assert.deepEqual({ ...actions.leaveTown() }, { ok: true, left: true, promise: null });
  assert.equal(enCalls, 1);

  // Not in town -> leaveTown is a no-op
  ctx.l.town = false;
  assert.deepEqual({ ...actions.leaveTown() }, { ok: true, left: false, reason: 'not_in_town' });
  assert.equal(enCalls, 1);

  // Verify autopilot-template.js runs town exit before isSmartMap / isAutoLevel / fixed map
  const apSrc = fs.readFileSync(path.join(process.cwd(), 'src/inject/autopilot-template.js'), 'utf8');
  const townIdx = apSrc.indexOf('const inTownNow = Boolean(live?.town');
  const smartIdx = apSrc.indexOf('const isSmartMap = Boolean(ap.farmSmartMap)');
  assert.ok(townIdx > 0 && smartIdx > townIdx, 'autopilot must handle inTownNow before isSmartMap/isAutoLevel/fixed map');
  assert.ok(apSrc.includes('actions.leaveTown()'), 'autopilot must call actions.leaveTown()');
  assert.ok(apSrc.includes("document.getElementById('bBack')"), 'autopilot must fallback to #bBack');
});

test('Tower kite anti-lag guard, visible inspector anti-backgrounding flags, and openVisible failure recovery', async () => {
  const apSrc = fs.readFileSync(path.join(process.cwd(), 'src/inject/autopilot-template.js'), 'utf8');
  assert.ok(apSrc.includes("live?.inTower && ap.towerKiteMode !== 'off'"), 'checkAntiLagCorner must skip all tower kite modes');

  const visArgs = buildVisibleLaunchArgs({
    port: 9222,
    userDataDir: 'C:/tmp/inspect-test',
    gameUrl: 'https://volamidle.vn/',
    proxyGroup: null,
    needsAuth: false
  });
  assert.ok(visArgs.includes('--disable-renderer-backgrounding'));
  assert.ok(visArgs.includes('--disable-background-timer-throttling'));
  assert.ok(visArgs.includes('--disable-backgrounding-occluded-windows'));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clone-pc-vis-err-'));
  const store = new ConfigStore(dir);
  store.load();
  const acc1 = store.upsertAccount({ username: 'u1', password: 'p1', role: 'MAIN' });
  const acc2 = store.upsertAccount({ username: 'u2', password: 'p2', role: 'CLONE' });
  const coordinator = new Coordinator(store);
  try {
    const rt2 = coordinator._getRuntime(acc2.id);
    rt2.status = 'RUNNING';
    rt2.phase = 'IN_GAME';
    coordinator.pool.launchVisibleWindow = async () => {
      throw new Error('spawn failed');
    };
    await assert.rejects(() => coordinator.openVisibleInspector(acc1.id), /spawn failed/);
    assert.equal(coordinator._getRuntime(acc1.id).status, 'STOPPED');
    assert.equal(coordinator._getRuntime(acc1.id).phase, 'OFFLINE');
    assert.equal(coordinator._getRuntime(acc2.id).status, 'RUNNING');
  } finally {
    await coordinator.stopAll().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('startAssassin and startBoat run directly outside quest mode and respect guards', () => {
  const patcherSrc = fs.readFileSync(path.join(process.cwd(), 'src/inject/game-patcher.js'), 'utf8');
  const startIdx = patcherSrc.indexOf('startAssassin: function ()');
  const endIdx = patcherSrc.indexOf('buyKtcItem: async function');
  assert.ok(startIdx > 0 && endIdx > startIdx);
  const snippet = `({ ${patcherSrc.slice(startIdx, endIdx).trim().replace(/,$/, '')} })`;

  let ouCalls = 0;
  let nlCalls = 0;
  const ctx = {
    o: { fac: 'wudang', mode: 'farm', lvl: 60, characterId: 'c1' },
    l: { town: false, dg: null, tower: null, sat: null, battlefield: false, deadT: 0 },
    lbCount: 3,
    boatLeftVal: 2,
    sourceAssassinBudget: { characterId: 'c1', remaining: 5, resetAt: Date.now() + 60_000 },
    Ou: () => { ouCalls += 1; },
    qc: () => 50,
    N: (cat, k) => (cat === 'misc' && k === 'lb' ? ctx.lbCount : 0),
    nl: () => { nlCalls += 1; },
    d2: () => Boolean(ctx.l.dg || ctx.l.tower || ctx.l.deadT > 0),
    Xo: () => true,
    Ve: () => ctx.boatLeftVal,
    y0: () => true
  };
  const actions = vm.runInNewContext(snippet, ctx);

  // Assassin runs directly without switching o.mode to 'quest'
  assert.deepEqual({ ...actions.startAssassin() }, { ok: true, started: true });
  assert.equal(ouCalls, 1);
  assert.equal(ctx.o.mode, 'farm');

  // Blocked in town or when already fighting sat
  ctx.l.town = true;
  assert.deepEqual({ ...actions.startAssassin() }, { ok: false, reason: 'busy_or_town' });
  assert.deepEqual({ ...actions.startBoat() }, { ok: false, reason: 'busy_or_town' });
  ctx.l.town = false;
  ctx.l.sat = { id: 1 };
  assert.deepEqual({ ...actions.startAssassin() }, { ok: false, reason: 'busy_or_town' });
  assert.deepEqual({ ...actions.startBoat() }, { ok: false, reason: 'busy_or_town' });
  ctx.l.sat = null;

  // Budget exhausted blocks assassin
  ctx.sourceAssassinBudget.remaining = 0;
  assert.deepEqual({ ...actions.startAssassin() }, { ok: false, reason: 'budget_exhausted' });
  assert.equal(ouCalls, 1);

  // Boat runs directly without switching o.mode to 'quest'
  assert.deepEqual({ ...actions.startBoat() }, { ok: true, started: true });
  assert.equal(nlCalls, 1);
  assert.equal(ctx.o.mode, 'farm');

  // Autopilot must block Da Tau before schedule time and never force quest mode for extras
  const apSrc = fs.readFileSync(path.join(process.cwd(), 'src/inject/autopilot-template.js'), 'utf8');
  assert.ok(apSrc.includes('window.__VLM_BLOCK_DATAU__ = dtWaitingSchedule;'));
  assert.ok(apSrc.includes('if (dtWaitingSchedule && currentMode === \'quest\' && !live?.inSat && !live?.inDg)'));
  assert.ok(apSrc.includes('if (!dtWaitingSchedule && dtEnabledNow)'));
  assert.equal(apSrc.includes('(dtEnabledNow || ap.doQuestHelper || ap.daTauScheduleEnabled) && ap.doAssassinBoat !== false'), false);
  assert.ok(apSrc.includes('body.u2m:not(.mob) #app'));
  assert.equal(apSrc.includes('body.u2m #app'), false);
});

test('Auto mail claim, proxy captain 2-tier routing, and humanized transfer notes work cleanly', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clone-pc-captain-'));
  try {
    const store = new ConfigStore(dir);
    store.load();
    const px = store.upsertProxyGroup({ name: 'PX-1', rawProxy: 'socks5://1.2.3.4:1080' });
    const main = store.upsertAccount({ username: 'main_acc', password: '1', role: 'MAIN', charName: 'MainHero' });
    const cap = store.upsertAccount({ username: 'cap_acc', password: '1', role: 'CLONE', proxyGroupId: px.id, charName: 'CaptainHero' });
    const mem = store.upsertAccount({
      username: 'mem_acc',
      password: '1',
      role: 'CLONE',
      proxyGroupId: px.id,
      charName: 'MemberHero',
      transferConfig: { routeMode: 'PROXY_CAPTAIN' }
    });
    assert.equal(main.autoConfig.autoClaimMail, true);
    assert.equal(mem.transferConfig.routeMode, 'PROXY_CAPTAIN');
    assert.equal(mem.transferConfig.captainAutoForward, false);
    assert.equal(mem.transferConfig.humanizeTransfer, true);

    store.upsertProxyGroup({ id: px.id, captainAccountId: cap.id });
    assert.equal(store.listProxyGroups().find((g) => g.id === px.id).captainAccountId, cap.id);
    assert.equal(store.listProxyGroups().find((g) => g.id === px.id).proxyUrl, 'socks5://1.2.3.4:1080');

    const coord = new Coordinator(store);
    assert.equal(coord._isProxyCaptain(cap)?.id, px.id);
    assert.equal(coord._isProxyCaptain(mem), null);
    assert.equal(coord._resolveTargetMainCharName(mem), 'CaptainHero');
    assert.equal(coord._resolveTargetMainCharName(cap), 'MainHero');

    // Deleting captain clears captainAccountId
    store.deleteAccount(cap.id);
    assert.equal(store.listProxyGroups().find((g) => g.id === px.id).captainAccountId, '');

    const apSrc = fs.readFileSync(path.join(process.cwd(), 'src/inject/autopilot-template.js'), 'utf8');
    assert.ok(apSrc.includes('async function checkAutoClaimMail()'));
    assert.ok(apSrc.includes('autoClaimMail: true'));
    const trSrc = fs.readFileSync(path.join(process.cwd(), 'src/inject/transfer-mail-market.js'), 'utf8');
    assert.equal(trSrc.includes('PC Funnel'), false);
    assert.ok(trSrc.includes('pickHumanMailNote'));
    const coordSrc = fs.readFileSync(path.join(process.cwd(), 'src/core/coordinator.js'), 'utf8');
    assert.equal(coordSrc.includes('PC Funnel'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('LBDT ignores o.autoLdt===false, escapes tower when needed, and UI/API support reload & Mail autoClaimMail', () => {
  const gpSrc = fs.readFileSync(path.join(process.cwd(), 'src/inject/game-patcher.js'), 'utf8');
  assert.equal(gpSrc.includes('auto_ldt_off'), false);
  assert.ok(gpSrc.includes('const dtCanUseLdt = (o.lvl >= minDtLv) && (ldtCount > 0) && (ldtUsed < ldtCap) && (dtToday < dtHardCap);'));

  const apSrc = fs.readFileSync(path.join(process.cwd(), 'src/inject/autopilot-template.js'), 'utf8');
  assert.ok(apSrc.includes("if (typeof c.autoUseLdt === 'boolean') out.autoUseLdt = c.autoUseLdt;"));
  assert.ok(apSrc.includes('const needMoreLdt = Boolean('));
  assert.ok(apSrc.includes('if (needMoreLdt) {'));

  const htmlSrc = fs.readFileSync(path.join(process.cwd(), 'src/ui/index.html'), 'utf8');
  assert.ok(htmlSrc.includes('id="btnRowReload"'));
  assert.ok(htmlSrc.includes('id="btnReloadApp"'));

  const uiSrc = fs.readFileSync(path.join(process.cwd(), 'src/ui/app.js'), 'utf8');
  assert.ok(uiSrc.includes('id="tAutoClaimMail"'));
  assert.ok(uiSrc.includes('data-act="reload-acc"'));

  const srvSrc = fs.readFileSync(path.join(process.cwd(), 'src/server/dashboard-server.js'), 'utf8');
  assert.ok(srvSrc.includes('(start|stop|reload|visible|transfer|push-auto|scan-name)'));
});

test('EXP/h metrics, Tower anti-stuck 10m cooldown, Auto-Benchmark, Progress Stall Watchdog and Proxy Dead Guard', async () => {
  const gpSrc = fs.readFileSync(path.join(process.cwd(), 'src/inject/game-patcher.js'), 'utf8');
  assert.ok(gpSrc.includes('xp: xpNow'));
  assert.ok(gpSrc.includes('xpNext: xpNext'));

  const apSrc = fs.readFileSync(path.join(process.cwd(), 'src/inject/autopilot-template.js'), 'utf8');
  assert.ok(apSrc.includes('towerAntiStuck: true'));
  assert.ok(apSrc.includes('towerStuckCooldownMin: 10'));
  assert.ok(apSrc.includes('farmBenchmark: false'));
  assert.ok(apSrc.includes('function updatePerfMetrics(live, now)'));
  assert.ok(apSrc.includes("actionName === 'unstuck'"));

  const bpSrc = fs.readFileSync(path.join(process.cwd(), 'src/cdp/browser-pool.js'), 'utf8');
  assert.ok(bpSrc.includes('Network.loadingFailed'));
  assert.ok(bpSrc.includes('onNetworkError'));

  const coordSrc = fs.readFileSync(path.join(process.cwd(), 'src/core/coordinator.js'), 'utf8');
  assert.ok(coordSrc.includes('stallWatchdogMinutes'));
  assert.ok(coordSrc.includes("triggerQuickAction('unstuck')"));
  assert.ok(coordSrc.includes('proxyDead = true'));

  const uiSrc = fs.readFileSync(path.join(process.cwd(), 'src/ui/app.js'), 'utf8');
  assert.ok(uiSrc.includes('id="aFarmBenchmark"'));
  assert.ok(uiSrc.includes('id="aTowerAntiStuck"'));
  assert.ok(uiSrc.includes('id="aTowerStuckCooldown"'));
  assert.ok(uiSrc.includes('rt.expPerHour'));

  // Missing/unconfigured non-direct proxy must NEVER fall back to direct IP
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clone-pc-pxguard-'));
  try {
    const store = new ConfigStore(dir);
    store.load();
    const acc = store.upsertAccount({ username: 'pxtest', password: 'p', proxyGroupId: 'missing-proxy-id' });
    assert.equal(acc.autoConfig.towerAntiStuck, true);
    assert.equal(acc.autoConfig.towerStuckCooldownMin, 10);
    assert.equal(acc.autoConfig.farmBenchmark, false);
    const coord = new Coordinator(store);
    try {
      await coord.startAccount(acc.id, { bypassStagger: true });
      const rt = coord._getRuntime(acc.id);
      assert.equal(rt.status, 'ERROR');
      assert.equal(rt.proxyDead, true);
      assert.equal(rt.effectiveProxyGroupId, '');

      // Unreachable proxy TCP port must be blocked immediately before opening Chromium
      const deadPg = store.upsertProxyGroup({ name: 'DeadPxUnit', rawProxy: 'http://127.0.0.1:19999' });
      const accDead = store.upsertAccount({ username: 'pxdeadunit', password: 'p', proxyGroupId: deadPg.id });
      await coord.startAccount(accDead.id, { bypassStagger: true });
      const rtDead = coord._getRuntime(accDead.id);
      assert.equal(rtDead.status, 'ERROR');
      assert.equal(rtDead.proxyDead, true);
      assert.equal(rtDead.effectiveProxyGroupId, '');
    } finally {
      await coord.shutdown().catch(() => {});
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('1000 KNB single-shot buy, direct reward/mail APIs, KEEP_ALL spam fix, gold unit & Gold Rebalancer', () => {
  const gpSrc = fs.readFileSync(path.join(process.cwd(), 'src/inject/game-patcher.js'), 'utf8');
  assert.ok(gpSrc.includes('inHardCombat: function ()'));
  assert.ok(gpSrc.includes('claimDailyLogin: async function ()'));
  assert.ok(gpSrc.includes('claimLevelMilestones: async function ()'));
  assert.ok(gpSrc.includes('openPhucDuyenChest: async function ()'));
  assert.ok(gpSrc.includes('claimMail: async function (mailId)'));
  assert.ok(gpSrc.includes('sendMail: async function (payload)'));
  assert.ok(gpSrc.includes('includeStorage: true'));
  assert.ok(gpSrc.includes('adoptTradeVersions'));

  const apSrc = fs.readFileSync(path.join(process.cwd(), 'src/inject/autopilot-template.js'), 'utf8');
  assert.ok(apSrc.includes('const batch = Math.min(remain, canAfford);'));
  assert.equal(apSrc.includes('Math.min(remain, canAfford, 20)'), false);
  assert.ok(apSrc.includes('bridge.claimMail(unclaimed[i].id)'));
  assert.ok(apSrc.includes('bridge.claimDailyLogin()'));

  const coordSrc = fs.readFileSync(path.join(process.cwd(), 'src/core/coordinator.js'), 'utf8');
  assert.ok(coordSrc.includes('keepAllDoneLoggedDate'));
  assert.ok(coordSrc.includes('rt.gold = Math.round(probe.gold / 10000)'));
  assert.ok(coordSrc.includes('_maybeRunGoldRebalance'));

  const uiSrc = fs.readFileSync(path.join(process.cwd(), 'src/ui/app.js'), 'utf8');
  assert.ok(uiSrc.includes('id="setGoldRebalOn"'));
  assert.ok(uiSrc.includes('id="setGoldMinKeep"'));
  assert.ok(uiSrc.includes('id="setGoldTargetTopup"'));
  assert.ok(uiSrc.includes('id="setGoldDonorReserve"'));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clone-pc-goldreb-'));
  try {
    const store = new ConfigStore(dir);
    store.load();
    const s = store.getSettings();
    assert.equal(s.goldRebalanceEnabled, false);
    assert.equal(s.goldMinKeepVan, 12000);
    assert.equal(s.goldTargetTopupVan, 18000);
    assert.equal(s.goldDonorReserveVan, 25000);
    const upd = store.updateSettings({ goldRebalanceEnabled: true, goldMinKeepVan: 15000, goldTargetTopupVan: 14000 });
    assert.equal(upd.goldRebalanceEnabled, true);
    assert.equal(upd.goldTargetTopupVan, 16000);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Compact table display: sect/skill abbr, short status/actions, green checkmark done, and popover data-tip', () => {
  const gpSrc = fs.readFileSync(path.join(process.cwd(), 'src/inject/game-patcher.js'), 'utf8');
  assert.ok(gpSrc.includes('sectName: sectName') && gpSrc.includes('mainSkill: mainSkill'));
  const apSrc = fs.readFileSync(path.join(process.cwd(), 'src/inject/autopilot-template.js'), 'utf8');
  assert.ok(apSrc.includes('sectName: (live && live.sectName)') && apSrc.includes('mainSkill: (live && live.mainSkill)'));
  const html = fs.readFileSync(path.join(process.cwd(), 'src/ui/index.html'), 'utf8');
  assert.ok(html.includes('id="cellPopover"') && html.includes('.cell-popover'));

  const appJs = fs.readFileSync(path.join(process.cwd(), 'src/ui/app.js'), 'utf8');
  const abbrMatch = appJs.match(/function abbrSkillName\(name\)\s*\{[\s\S]*?\n\}/);
  const shortMatch = appJs.match(/function formatShortAction\(rawAction,\s*rt\s*=\s*\{\},\s*tel\s*=\s*\{\}\)\s*\{[\s\S]*?\n\}/);
  assert.ok(abbrMatch && shortMatch);
  const abbrSkillName = new Function(`${abbrMatch[0]}; return abbrSkillName;`)();
  const formatShortAction = new Function(`${shortMatch[0]}; return formatShortAction;`)();

  assert.equal(abbrSkillName('Nhân Kiếm Hợp Nhất'), 'NKHN');
  assert.equal(abbrSkillName('Đại Lực Kim Cang Chưởng'), 'ĐLKCC');
  assert.equal(abbrSkillName('Thiên Địa Vô Cực'), 'TĐVC');
  assert.equal(abbrSkillName('Lôi động Cửu Thiên'), 'LĐCT');

  assert.equal(formatShortAction('Đang Luyện công (Tự đổi theo cấp · Lv.119: Khoả Lang Động)'), 'LC · Khoả Lang Động');
  assert.equal(formatShortAction('Đang Luyện công (Bãi tối ưu Map 4 · Lv.119)'), 'LC · Map 4');
  assert.equal(formatShortAction('Đang đi Phó bản (dg)'), 'PB');
  assert.equal(formatShortAction('Đang chạy Dã Tẩu (15/40)'), 'DT 15/40');
  assert.equal(formatShortAction('Chuẩn bị gọi Sát Thủ (lệnh bài 2)'), 'ST (LB:2)');
  assert.equal(formatShortAction('Lên thuyền Phong Lăng Độ (còn 2 chuyến)'), 'PLD (2)');
  assert.equal(formatShortAction('Khiêu chiến Boss tuần (2/3)'), 'BT 2/3');
  assert.equal(formatShortAction('Đang săn Boss Hoàng Kim Thế Giới'), 'HK');
  assert.equal(formatShortAction('', {}, { inTower: true }), 'LT');
  assert.equal(formatShortAction('Rút khỏi Tháp (3 lần chết) · nghỉ 10p'), 'Rời LT (10p)');
  assert.equal(formatShortAction('Nghỉ kẹt Tháp (8p) · xả Sát Thủ (LB:2)'), 'ST (Nghỉ LT 8p)');
  assert.equal(appJs.includes('✓ Xong ngày'), false);
});

test('Anti-lag corner guard ignores World Boss HK, Battlefield, and active target hits (recentlyHit)', () => {
  const gpSrc = fs.readFileSync(path.join(process.cwd(), 'src/inject/game-patcher.js'), 'utf8');
  assert.ok(gpSrc.includes('const recentlyHit = safe(') && gpSrc.includes('recentlyHit: recentlyHit'));
  const apSrc = fs.readFileSync(path.join(process.cwd(), 'src/inject/autopilot-template.js'), 'utf8');
  const fnMatch = apSrc.match(/async function checkAntiLagCorner\(\)\s*\{[\s\S]*?\n  \}/);
  assert.ok(fnMatch, 'checkAntiLagCorner must exist');
  const fn = fnMatch[0];
  assert.ok(fn.includes('live?.inWorldBossArena'));
  assert.ok(fn.includes('live?.inBattlefield'));
  assert.ok(fn.includes('inBossDom'));
  assert.ok(fn.includes('if (live?.recentlyHit)'));
});

test('AutoPilot telemetry executes cleanly in VM with no ReferenceError and extracts real charName/lvl/sect/skill', () => {
  const gpSrc = fs.readFileSync(path.join(process.cwd(), 'src/inject/game-patcher.js'), 'utf8');
  assert.ok(gpSrc.includes('I[o.fac].key || I[o.fac].n'));
  assert.ok(gpSrc.includes('T[ms.id].n || T[ms.id].name'));
  assert.ok(gpSrc.includes('name: charName') && gpSrc.includes('lvl: Number(o.lvl) || 0'));

  const lsSrc = fs.readFileSync(path.join(process.cwd(), 'src/inject/login-step.js'), 'utf8');
  assert.ok(lsSrc.includes("heroTxt.toLowerCase() !== 'võ lâm idle'"));
  assert.ok(lsSrc.includes('__vlm_login_sess_rel_cnt'));
  assert.equal(lsSrc.includes('live.name) || heroTxt'), false);

  const coordSrc = fs.readFileSync(path.join(process.cwd(), 'src/core/coordinator.js'), 'utf8');
  assert.ok(coordSrc.includes("'vo dang phai'") && coordSrc.includes('bogusNames.has(folded)'));

  const apTemplate = fs.readFileSync(path.join(process.cwd(), 'src/inject/autopilot-template.js'), 'utf8');
  assert.equal(apTemplate.includes('state.config.autopilot.mainSkillName'), false);

  const runTelemetryCase = (liveObj, cfg) => {
    const emitted = [];
    const intervals = [];
    const nowRef = { v: 1_700_000_000_000 };
    const mkNode = (text = '') => ({
      textContent: text,
      value: '',
      hidden: false,
      style: {},
      classList: { contains: () => false, add() {}, remove() {}, toggle() {} },
      getAttribute: () => null,
      setAttribute() {},
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      remove() {},
      appendChild() {},
      getBoundingClientRect: () => ({ width: 100, height: 30, top: 0, left: 0 })
    });
    const fakeDoc = {
      readyState: 'complete',
      body: mkNode(),
      head: mkNode(),
      getElementById: (id) => (id === 'heroName' ? mkNode('Võ Đang phái') : (id === 'lv' ? mkNode('141') : null)),
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => mkNode(),
      addEventListener() {}
    };
    const fakeWindow = {
      document: fakeDoc,
      location: { href: 'https://volamidle.vn/', reload() {} },
      localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
      sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
      navigator: { userAgent: 'test' },
      requestAnimationFrame: () => 0,
      cancelAnimationFrame: () => {},
      addEventListener() {},
      removeEventListener() {},
      __pcEmitHost: (type, data) => emitted.push({ type, data }),
      __VLM_GAME_STATE__: { getLive: () => liveObj },
      __VLM_PC_BRIDGE__: null,
      __vlmAuto: null
    };
    const sandbox = {
      window: fakeWindow,
      document: fakeDoc,
      localStorage: fakeWindow.localStorage,
      sessionStorage: fakeWindow.sessionStorage,
      navigator: fakeWindow.navigator,
      location: fakeWindow.location,
      Date: Object.assign(function (...a) { return a.length ? new Date(...a) : new Date(nowRef.v); }, { now: () => nowRef.v }),
      Math, Number, String, Boolean, Array, Object, Map, Set, JSON, RegExp, Error, Promise, parseInt, parseFloat, isNaN, isFinite, encodeURIComponent,
      setTimeout: () => 0,
      clearTimeout: () => {},
      setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
      clearInterval: () => {},
      console: { log() {}, warn() {}, error() {} }
    };
    const code = apTemplate
      .replace(/__TAB__/g, '0')
      .replace(/__CFG__/g, JSON.stringify(cfg))
      .replace(/__TOUCH__/g, '0')
      .replace(/__IMMEDIATE__/g, 'false')
      .replace(/__VER__/g, 'vlmauto-test')
      .replace(/__DEVICE_OPT__/g, 'desktop');
    vm.runInContext(code, vm.createContext(sandbox));
    const telTimer = intervals.find((x) => x.ms === 4500);
    assert.ok(telTimer, '4500ms telemetry setInterval must be registered');
    nowRef.v += 5000;
    telTimer.fn();
    return emitted.find((e) => e.type === 'telemetry')?.data;
  };

  const t1 = runTelemetryCase(
    { name: 'Binhdvk31', lvl: 141, sectName: 'wudang', mainSkill: 'Nhân Kiếm Hợp Nhất', gold: 450000000, knb: 5101 },
    { enabled: true, mainSkillName: '' }
  );
  assert.ok(t1, 'telemetry event must be emitted');
  assert.equal(t1.charName, 'Binhdvk31');
  assert.equal(t1.level, 141);
  assert.equal(t1.sectName, 'wudang');
  assert.equal(t1.mainSkill, 'Nhân Kiếm Hợp Nhất');

  const t2 = runTelemetryCase(
    { name: 'Binhdvk31', lvl: 141, sectName: 'wudang', mainSkill: '', gold: 450000000, knb: 5101 },
    { enabled: true, mainSkillName: 'Nhân Kiếm Hợp Nhất' }
  );
  assert.ok(t2, 'telemetry fallback must not throw ReferenceError');
  assert.equal(t2.mainSkill, 'Nhân Kiếm Hợp Nhất');
});

test('v1.0.35 Vuot Ai store defaults, history cap, patcher hooks, preflight & UI tab', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vlm-va-test-'));
  try {
    const store = new ConfigStore(dir);
    store.load();
    const defVa = store.getSettings().vuotAi;
    assert.equal(defVa.autoAntiReflect, true, 'autoAntiReflect must default ON');
    assert.equal(defVa.potHpPct, 95);
    assert.equal(defVa.paidRequireClear29, true);

    store.updateSettings({ vuotAi: { enabled: true, scheduleTime: 'bad', potHpPct: 120, memberAccountIds: ['a', 'b', 'a'] } });
    const updVa = store.getSettings().vuotAi;
    assert.equal(updVa.enabled, true);
    assert.equal(updVa.scheduleTime, '21:00');
    assert.equal(updVa.potHpPct, 99);
    assert.deepEqual(updVa.memberAccountIds, ['a', 'b']);

    for (let i = 0; i < 35; i++) {
      store.addVuotAiHistory({ stageReached: i % 30, note: 'run ' + i });
    }
    assert.equal(store.listVuotAiHistory().length, 30);

    const acc1 = store.upsertAccount({ username: 'va1', password: 'pw', charName: 'Hero1', role: 'MAIN' });
    store.updateSettings({ vuotAi: { leaderAccountId: acc1.id, memberAccountIds: [acc1.id], paidBlockedTodayDate: '2026-12-25' } });
    const coord = new Coordinator(store);
    const bossTimeMs = Date.parse('2026-12-25T05:00:00Z'); // 12:00 VN
    const pfBoss = coord.checkVuotAiPreflight({ pay: false, nowMs: bossTimeMs });
    assert.equal(pfBoss.ok, false);
    assert.ok(pfBoss.issues.some((x) => x.includes('Boss Hoàng Kim')));
    const clearTimeMs = Date.parse('2026-12-25T08:00:00Z'); // 15:00 VN
    const pfPaid = coord.checkVuotAiPreflight({ pay: true, nowMs: clearTimeMs });
    assert.equal(pfPaid.ok, false);
    assert.ok(pfPaid.issues.some((x) => x.includes('Ải 29')));

    const mockGameSrc = 'var rD = function () {};\n  l.atkT = Math.max(0, (l.atkT || 0) - A);\n  ($1() && Ah(A),\n';
    const patched = patchGameScriptSource(mockGameSrc);
    assert.ok(patched.includes('function __vlmVuotAiCombatStep'));
    assert.ok(patched.includes('window.__VLM_VUOT_AI__'));
    assert.ok(patched.includes('__vlmVuotAiCombatStep(A)'));
    assert.ok(patched.includes('o.auraOff[k] = true'));

    const uiSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'ui', 'app.js'), 'utf8');
    assert.ok(uiSrc.includes("['vuotai', '⛩️ Vượt Ải']"));
    assert.ok(uiSrc.includes('function renderVuotAiTab(body)'));
    assert.ok(uiSrc.includes('VA ${tel.vuotAiStage}/29'));
    assert.ok(!uiSrc.includes('loadState('), 'must not reference undefined loadState()');

    const apSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'inject', 'autopilot-template.js'), 'utf8');
    assert.ok(apSrc.includes('live.inVuotAi'));
    assert.ok(apSrc.includes('vuotAiChests'));

    // v1.0.36: followLeader default + real VM simulation of __vlmVuotAiCombatStep across sects
    assert.equal(defVa.followLeader, true);
    assert.ok(patched.includes('if (!l.__vlmVaState) __vlmClearOwnMoveTarget();'));
    assert.ok(patched.includes('localTradeApi("/api/vuot-ai/state?"'));
    assert.ok(patched.includes('function __vlmPickSafeReflectSkill'));
    assert.ok(patched.includes('o.rot = false;'));

    const runVaVm = (init) => {
      const targetRef = { set: null, cleared: 0 };
      const fakeDate = { now: () => init.nowMs || 100000 };
      const sandbox = {
        window: { __VLM_VUOT_AI_CFG__: { autoAntiReflect: true, followLeader: true, potHpPct: 95 } },
        document: { getElementById: (id) => (id === 'vuotAiHud' ? {} : null) },
        Date: fakeDate,
        Math, Number, String, Boolean, Array, Object, Set, Map, JSON, URLSearchParams,
        o: init.o,
        l: init.l,
        v: init.v,
        Y: init.Y || { active: false, moved: false },
        T1: { v: [0, 0] },
        T: init.T || {},
        Yn: init.Yn || { 69: { el: 'poison' } },
        E3: () => true,
        X0: (x, y) => [Math.round(x), Math.round(y)],
        wt: () => true,
        vuotAi: {
          room: () => init.room,
          mates: () => init.mates || []
        },
        worldBossNativeClient: { battle: () => ({ worldBoss: { eventId: 'vuotai-r1', stage: init.stage, mode: init.mode } }) },
        __vlmSetAuthMoveTarget: (x, y) => { targetRef.set = { x, y }; },
        __vlmClearOwnMoveTarget: () => { targetRef.cleared++; }
      };
      const startIdx = patched.indexOf('function __vlmVuotAiMeta()');
      const endIdx = patched.indexOf('window.__VLM_VUOT_AI__ =');
      const slice = patched.slice(startIdx, endIdx);
      const ctx = vm.createContext(sandbox);
      vm.runInContext(slice, ctx);
      vm.runInContext('__vlmVuotAiCombatStep(0.05);', ctx);
      return { o: sandbox.o, l: sandbox.l, targetRef, ctx };
    };

    // Case 1: Vo Dang on Ai 27 with o.rot=true, AoE skill + 1-target leech skill -> locks 1-target, disables rot, follows leader
    const vd = runVaVm({
      stage: 27, mode: 'reflect',
      room: { phase: 'active', stage: 27, mode: 'reflect', leader: false, members: [{ leader: true, name: 'LeadTank' }] },
      mates: [{ n: 'LeadTank · 146', x: 500, y: 500, dead: false }],
      v: { x: 200, y: 500 },
      o: { fac: 8, potHp: 50, potOff: true, potBuy: false, autoBuff: false, rot: true, main: 365, mainLock: false, sk: {}, auraOff: {} },
      l: {
        life: 900, maxLife: 1000, atkT: 0, potCd: { life: 0 },
        enemies: [{ x: 650, y: 500, dead: false }],
        P: {
          life: 1000, leech: 5,
          basic: { id: 'basic', dps: 100, targets: 1, wpn: true, rad: 90, melee: true },
          main: { id: 365, dps: 9999, targets: 6, around: true, rad: 470, melee: false, parts: { light: 1 } },
          actives: [
            { id: 365, dps: 9999, targets: 6, around: true, rad: 470, melee: false, parts: { light: 1 } },
            { id: 155, dps: 500, targets: 1, wpn: true, rad: 480, melee: false, parts: { phys: 1 } }
          ]
        }
      },
      T: { 365: { around: true }, 155: { wpn: true } }
    });
    assert.equal(vd.o.rot, false, 'must disable skill rotation on stage 27');
    assert.equal(vd.o.main, 155, 'must pick single-target leech skill on stage 27');
    assert.equal(vd.o.mainLock, true);
    assert.equal(vd.o.potOff, false);
    assert.equal(vd.o.potBuy, true);
    assert.equal(vd.o.potHp, 95);
    assert.ok(vd.targetRef.set && vd.targetRef.set.x < 500, 'follower must move behind leader relative to monsters');

    // Case 2: Ngu Doc with [69] + poison AoE only -> turns off [69], forces "basic", does NOT freeze at 60-80% HP, holds atkT < 48% HP
    const nd = runVaVm({
      stage: 27, mode: 'reflect',
      room: { phase: 'active', stage: 27, mode: 'reflect', leader: true, members: [{ leader: true, name: 'Cay1' }] },
      v: { x: 400, y: 400 },
      o: { fac: 3, potHp: 40, rot: true, main: 353, mainLock: false, sk: { 69: 20 }, auraOff: { 69: false } },
      l: {
        life: 800, maxLife: 1000, atkT: 0, potCd: { life: 0.2 },
        enemies: [],
        P: {
          life: 1000, leech: 2,
          basic: { id: 'basic', dps: 120, targets: 1, wpn: true },
          actives: [{ id: 353, dps: 5000, targets: 5, parts: { poison: 1 } }]
        }
      }
    });
    assert.equal(nd.o.auraOff[69], true, 'must disable Vo Hinh Doc [69]');
    assert.equal(nd.o.main, 'basic', 'must fall back to basic when only poison AoE exists');
    assert.ok(nd.l.atkT === 0, 'must NOT freeze at 80% HP while potion is on CD');

    nd.l.life = 600;
    nd.l.__vlmVaState.lastPulseAt = 0;
    vm.runInContext('__vlmVuotAiCombatStep(0.05);', nd.ctx);
    assert.equal(nd.l.__vlmVaState.vaHold, false, 'must NOT trigger vaHold at 60% HP');
    assert.ok(nd.l.atkT === 0, 'must NOT freeze at 60% HP while potion is on CD');

    // Moderate HP (40%) must NOT freeze attack; critical HP (25% < 32%) must hold safely (capped at 1.5s)
    nd.l.life = 400;
    vm.runInContext('__vlmVuotAiCombatStep(0.05);', nd.ctx);
    assert.equal(nd.l.__vlmVaState.vaHold, false, 'must NOT freeze at 40% HP');
    nd.l.life = 250;
    vm.runInContext('__vlmVuotAiCombatStep(0.05);', nd.ctx);
    assert.ok(nd.l.atkT >= 0.20, 'must hold attack while critically low below 32% HP');

    // Case 3: Advance to stage 28 -> restores rot, main, mainLock, and auraOff[69]
    nd.ctx.worldBossNativeClient = { battle: () => ({ worldBoss: { eventId: 'vuotai-r1', stage: 28, mode: 'normal' } }) };
    nd.ctx.vuotAi = { room: () => ({ phase: 'active', stage: 28, mode: 'normal', leader: true, members: [] }), mates: () => [] };
    vm.runInContext('__vlmVuotAiCombatStep(0.05);', nd.ctx);
    assert.equal(nd.o.auraOff[69], false, 'must restore aura [69] on stage 28');
    assert.equal(nd.o.rot, true, 'must restore o.rot on stage 28');
    assert.equal(nd.o.main, 353, 'must restore o.main on stage 28');

    // Case 4 (v1.0.44): Stage 26 <=35% HP triggers early cutoff; Stage 27 pauses pet attack
    const pre26 = runVaVm({
      stage: 26, mode: 'normal',
      room: { phase: 'active', stage: 26, stageHp: 300, stageMaxHp: 1000, mode: 'normal', leader: true, members: [] },
      v: { x: 400, y: 400 },
      o: { fac: 3, potHp: 50, rot: true, main: 353, mainLock: false, sk: { 69: 20 }, auraOff: { 69: false } },
      l: {
        life: 1000, maxLife: 1000, atkT: 0, potCd: { life: 0 }, petPos: { t: 0 },
        enemies: [],
        P: { life: 1000, leech: 1, basic: { id: 'basic', dps: 100, targets: 1, wpn: true }, actives: [{ id: 353, dps: 5000, targets: 5, parts: { poison: 1 } }] }
      }
    });
    assert.equal(pre26.o.auraOff[69], true, 'stage 26 <=35% HP must pre-disable [69]');
    assert.equal(pre26.o.rot, false, 'stage 26 <=35% HP must pre-lock o.rot=false');
    assert.equal(pre26.o.main, 'basic', 'stage 26 <=35% HP must pre-switch to basic');
    pre26.ctx.worldBossNativeClient = { battle: () => ({ worldBoss: { eventId: 'vuotai-r1', stage: 27, mode: 'reflect' } }) };
    pre26.ctx.vuotAi = { room: () => ({ phase: 'active', stage: 27, mode: 'reflect', leader: true, members: [] }), mates: () => [] };
    vm.runInContext('__vlmVuotAiCombatStep(0.05);', pre26.ctx);
    assert.ok(pre26.l.petPos.t >= 0.5, 'stage 27 must hold pet cooldown >= 0.5');

    // Case 5 (v1.0.46): Real game.js 1x skills (targets: 2..3, pierce: true, poison dmg) MUST be selected instead of "basic"
    const vd1x = runVaVm({
      stage: 27, mode: 'reflect',
      room: { phase: 'active', stage: 27, mode: 'reflect', leader: true, members: [{ leader: true, name: 'Binhdvk31' }] },
      v: { x: 400, y: 400 },
      o: { fac: 8, potHp: 95, rot: true, main: 365, mainLock: false, sk: {}, auraOff: {} },
      l: {
        life: 600, maxLife: 1000, atkT: 0, potCd: { life: 0.2 },
        enemies: [],
        P: {
          life: 1000, leech: 2,
          basic: { id: 'basic', dps: 100, targets: 1, wpn: true },
          actives: [
            { id: 365, dps: 9999, targets: 6, around: true, parts: { light: 1 } },
            { id: 153, dps: 1200, targets: 3, nMis: 1, geo: { k: 'line', pierce: true }, parts: { light: 1 } }
          ]
        }
      },
      T: { 365: { req: 90, form: 6 }, 153: { req: 10, form: 1, childN: 1 } }
    });
    assert.equal(vd1x.o.main, 153, 'must pick real 1x No Loi Chi (153) even with targets:3 & pierce:true');
    assert.equal(vd1x.l.__vlmVaState.pickedReflect.isSafe1x, true);
    assert.equal(vd1x.l.atkT, 0, 'must NOT freeze at 60% HP on safe 1x skill');

    const nd1x = runVaVm({
      stage: 27, mode: 'reflect',
      room: { phase: 'active', stage: 27, mode: 'reflect', leader: true, members: [{ leader: true, name: 'Cay1' }] },
      v: { x: 400, y: 400 },
      o: { fac: 3, potHp: 95, rot: true, main: 353, mainLock: false, sk: { 69: 20 }, auraOff: { 69: false } },
      l: {
        life: 850, maxLife: 1000, atkT: 0, potCd: { life: 0 },
        enemies: [],
        P: {
          life: 1000, leech: 5,
          basic: { id: 'basic', dps: 120, targets: 1, wpn: true },
          actives: [
            { id: 353, dps: 5000, targets: 5, parts: { poison: 1 } },
            { id: 65, dps: 900, targets: 2, nMis: 1, wpn: true, parts: { poison: 500 } }
          ]
        }
      },
      T: { 353: { req: 90, form: 6 }, 65: { req: 10, form: 1, childN: 1, wpn: true } }
    });
    assert.equal(nd1x.o.auraOff[69], true, 'must keep Vo Hinh Doc [69] OFF');
    assert.equal(nd1x.o.main, 65, 'must pick 1x Huyet Dao Doc Sat (65) instead of falling back to basic');

    // Case 6 (v1.0.47): Persist original skill/aura to localStorage, survive reload, call D0/Zn/$, and auto-unlock stuck "basic"
    const lsMap = new Map();
    const uiCalls = { D0: 0, Zn: 0, save: 0 };
    const persistSandbox = {
      o: { characterId: 'c1', fac: 8, potHp: 50, potOff: false, potBuy: true, autoBuff: true, rot: true, main: 365, mainLock: false, sk: { 69: 20 }, auraOff: { 69: false } },
      l: {
        life: 900, maxLife: 1000, atkT: 0, potCd: { life: 0 }, enemies: [],
        P: { life: 1000, leech: 2, basic: { id: 'basic', dps: 100, targets: 1, wpn: true }, actives: [{ id: 365, dps: 9999, targets: 6, around: true }, { id: 153, dps: 1200, targets: 3, nMis: 1, geo: { k: 'line', pierce: true } }] }
      },
      T: { 365: { req: 90, form: 6 }, 153: { req: 10, form: 1, childN: 1 } },
      m0: 0,
      document: { getElementById: () => null },
      window: { __VLM_VUOT_AI_CFG__: { autoAntiReflect: true, followLeader: false, potHpPct: 95 }, localGameSlot: 0 },
      localStorage: {
        getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
        setItem: (k, v) => lsMap.set(k, String(v)),
        removeItem: (k) => lsMap.delete(k)
      },
      D0: () => { uiCalls.D0++; },
      Zn: () => { uiCalls.Zn++; },
      $: () => { uiCalls.save++; },
      vuotAi: { room: () => ({ phase: 'active', stage: 27, mode: 'reflect', leader: true, members: [] }), mates: () => [] },
      worldBossNativeClient: { battle: () => ({ worldBoss: { eventId: 'vuotai-r1', stage: 27, mode: 'reflect' } }) },
      __vlmClearOwnMoveTarget: () => {}
    };
    const pSlice = patched.slice(patched.indexOf('function __vlmVuotAiMeta()'), patched.indexOf('window.__VLM_VUOT_AI__ ='));
    const pCtx = vm.createContext(persistSandbox);
    vm.runInContext(pSlice, pCtx);
    vm.runInContext('__vlmVuotAiCombatStep(0.05);', pCtx);
    assert.equal(persistSandbox.o.main, 153);
    assert.equal(persistSandbox.o.mainLock, true);
    assert.equal(persistSandbox.o.rot, false);
    assert.equal(persistSandbox.o.auraOff[69], true);
    assert.equal(lsMap.size, 1, 'must persist backup to localStorage');

    // Simulate reload / exit to town (RAM wiped!)
    persistSandbox.l.__vlmVaState = null;
    persistSandbox.vuotAi = { room: () => null, mates: () => [] };
    persistSandbox.worldBossNativeClient = { battle: () => null };
    const restored1 = vm.runInContext('__vlmRestoreVuotAiState(true);', pCtx);
    assert.equal(restored1, true);
    assert.equal(persistSandbox.o.main, 365);
    assert.equal(persistSandbox.o.mainLock, false);
    assert.equal(persistSandbox.o.rot, true);
    assert.equal(persistSandbox.o.auraOff[69], false);
    assert.ok(uiCalls.D0 >= 1 && uiCalls.Zn >= 1 && uiCalls.save >= 1, 'must call D0, Zn, and $ on restore');
    assert.equal(lsMap.size, 0, 'must clear backup after restore');

    // Stuck "basic" auto-unlock fallback outside VA (and leave custom locked skill untouched)
    persistSandbox.o.main = 'basic';
    persistSandbox.o.mainLock = true;
    assert.equal(vm.runInContext('__vlmRestoreVuotAiState(true);', pCtx), true);
    assert.equal(persistSandbox.o.mainLock, false);
    persistSandbox.o.main = 368;
    persistSandbox.o.mainLock = true;
    assert.equal(vm.runInContext('__vlmRestoreVuotAiState(true);', pCtx), false);
    assert.equal(persistSandbox.o.mainLock, true);
    assert.ok(apSrc.includes('restoreIfNeeded()'));

    // v1.0.48: live game.js?v=622 wrapped tradeApiAnchor with status: response.status must patch & preserve status
    const v622TradeBlock =
      'var localTradeApi = async function (url, options) {\n' +
      '  const attempts = options && options.method === "POST" ? 2 : 1;\n' +
      '  for (let attempt = 0; attempt < attempts; attempt++) {\n' +
      '    let response;\n' +
      '    try {\n' +
      '      response = await fetch(url, {\n' +
      '        cache: "no-store",\n' +
      '        credentials: "same-origin",\n' +
      '        signal: AbortSignal.timeout(10000),\n' +
      '        ...options,\n' +
      '      });\n' +
      '    } catch (error) {\n' +
      '      if (attempt + 1 < attempts) continue;\n' +
      '      const message = error && error.name === "TimeoutError" ? "Máy chủ phản hồi quá chậm" : String(error && error.message || error);\n' +
      '      throw Object.assign(new Error(message), { uncertain: !!(options && options.method === "POST") });\n' +
      '    }\n' +
      '    let result;\n' +
      '    try {\n' +
      '      result = await response.json();\n' +
      '    } catch {\n' +
      '      throw Object.assign(new Error("Phản hồi máy chủ không hợp lệ."), { uncertain: !!(options && options.method === "POST") });\n' +
      '    }\n' +
      '    if (!response.ok)\n' +
      '      throw Object.assign(new Error(result.error || `HTTP ${response.status}`),\n' +
      '        { uncertain: response.status >= 500, status: response.status });\n' +
      '    return result;\n' +
      '  }\n' +
      '  throw new Error("Không thể kết nối máy chủ.");\n' +
      '};';
    const patchedTrade = patchGameScriptSource(v622TradeBlock);
    assert.ok(patchedTrade.includes('const retryablePost ='), 'must patch live v=622 localTradeApi');
    assert.ok(patchedTrade.includes('status: response.status'), 'must preserve HTTP status for Vuot Ai 402 flow');

    // v1.0.38: high-floor tower logic (towerEnemyHpPct, curFl != best, scaling ceiling, pSig bucket & dynamic sample window)
    assert.ok(patched.includes('towerEnemyHpPct:'));
    assert.ok(apSrc.includes('curFl !== state.towerStuckFloor'));
    assert.ok(apSrc.includes('curFl >= 6000 ? 35 : (curFl >= 3000 ? 25 : (curFl >= 1000 ? 15 : 8))'));
    assert.ok(apSrc.includes('towerEnemyHpPct: (live && typeof live.towerEnemyHpPct'));
    const coordSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'core', 'coordinator.js'), 'utf8');
    assert.ok(coordSrc.includes('towerHpBucket'));
    assert.ok(coordSrc.includes('getTowerSampleMs(rawAbs)'));
    assert.ok(coordSrc.includes('inHighTowerMidBoss'));

    // v1.0.39: exchange KNB directly inside tower + server KNB cache + enemyCount guard for stuckByNoDmg
    assert.ok(!apSrc.includes('Rời Tháp để đổi'), 'must never exit Tower just to exchange KNB');
    assert.ok(apSrc.includes('state.knbDoneDate'));
    assert.ok(apSrc.includes('live.enemyCount <= 0 || live.dead || live.inTransition'));
    assert.ok(patched.includes('window.__VLM_KNB_CACHE__'));

    // v1.0.40: clear stale vltk_reward_pending:* on reward blocker recovery & strip from session snapshots
    assert.ok(apSrc.includes('function clearStaleRewardPendingKeys()'));
    assert.ok(apSrc.includes("k.startsWith('vltk_reward_pending:')"));
    assert.ok(!apSrc.includes('Khóa giao dịch lặp 3 lần — tạm dừng tự reload'));
    store.saveSessionSnapshot(acc1.id, {
      ok_key: '1',
      h5_ipdu: 'drop-me',
      'vltk_reward_pending:u123': '{"url":"/api/ktc/buy"}'
    });
    const loadedSnap = store.loadSessionSnapshot(acc1.id);
    assert.equal(loadedSnap.ok_key, '1');
    assert.equal('h5_ipdu' in loadedSnap, false);
    assert.equal('vltk_reward_pending:u123' in loadedSnap, false);
    // Simulate legacy poisoned file on disk -> loadSessionSnapshot auto-heals it
    fs.writeFileSync(
      store.sessionFilePath(acc1.id),
      JSON.stringify({ ok_key: '2', 'vltk_reward_pending:u999': '{"x":1}' }),
      'utf8'
    );
    const healedSnap = store.loadSessionSnapshot(acc1.id);
    assert.equal(healedSnap.ok_key, '2');
    assert.equal('vltk_reward_pending:u999' in healedSnap, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
