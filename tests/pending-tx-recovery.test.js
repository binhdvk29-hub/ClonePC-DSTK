import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function loadRewardsBridge(overrides = {}) {
  const src = fs.readFileSync(new URL('../src/inject/game-patcher.js', import.meta.url), 'utf8');
  const start = src.indexOf('window.__VLM_REWARDS__ = {');
  assert.ok(start > 0, 'window.__VLM_REWARDS__ must exist');
  const end = src.indexOf('window.__VLM_CHRISTMAS__ = {', start);
  assert.ok(end > start, 'window.__VLM_CHRISTMAS__ must exist');
  const snippet = src.slice(start, end);
  const windowObj = { localGameStorage: { frozen: false }, ...overrides.window };
  const sandbox = {
    window: windowObj,
    Number,
    String,
    Boolean,
    localRewardBusy: false,
    localRewardPending: () => null,
    localRewardAction: async () => true,
    ...overrides
  };
  sandbox.window = windowObj;
  vm.createContext(sandbox);
  vm.runInContext(snippet, sandbox);
  return sandbox.window.__VLM_REWARDS__;
}

test('__VLM_REWARDS__.retryPending handles none, busy, success, and error cleanly', async () => {
  // No pending tx
  const rNone = await loadRewardsBridge({ localRewardPending: () => null }).retryPending();
  assert.equal(rNone.ok, true);
  assert.equal(rNone.none, true);

  // Busy tx
  const rBusy = await loadRewardsBridge({ localRewardBusy: true, localRewardPending: () => ({ key: 'x' }) }).retryPending();
  assert.equal(rBusy.ok, false);
  assert.equal(rBusy.reason, 'busy');

  // Pending exists -> invokes official retry=true and reports cleared
  let pending = { key: 'vltk_reward_pending:1:abc' };
  const calls = [];
  const bridgeOk = loadRewardsBridge({
    localRewardPending: () => pending,
    localRewardAction: async (url, payload, retry) => {
      calls.push([url, retry]);
      pending = null;
      return true;
    }
  });
  const rOk = await bridgeOk.retryPending();
  assert.deepEqual(calls, [['', true]]);
  assert.equal(rOk.ok, true);
  assert.equal(rOk.cleared, true);
});

test('PC and Android autopilot-template include headless pendingTx/rewardBusy recovery, canonical-gear guard, and clear christmas pending keys', () => {
  const pcAp = fs.readFileSync(new URL('../src/inject/autopilot-template.js', import.meta.url), 'utf8');
  const andAp = fs.readFileSync('D:\\Clier Võ Lâm Idle\\Clone P-A ĐSTK\\Android\\app\\src\\main\\assets\\js\\autopilot-template.js', 'utf8');
  for (const [label, src] of [['PC', pcAp], ['Android', andAp]]) {
    assert.ok(src.includes("k.startsWith('vltk_christmas_pending:')"), `${label} should clear vltk_christmas_pending`);
    assert.ok(src.includes('window.__VLM_REWARDS__.retryPending'), `${label} should invoke retryPending`);
    assert.ok(src.includes('lockElapsed >= 12000') && src.includes('lockElapsed >= reloadWaitMs') && src.includes(': 75000'), `${label} missing 12s/75s thresholds`);
    assert.ok(src.includes('isCanonicalGearErr') && src.includes('canonical gear|allocation budget'), `${label} missing canonical gear guard`);
    assert.ok(src.includes('AbortSignal.timeout(8000)'), `${label} health check timeout should be 8000ms`);
  }
});

test('browser-pool serves SVG stub for .svg assets and login-step handles appLoading retry/skip', () => {
  const poolSrc = fs.readFileSync(new URL('../src/cdp/browser-pool.js', import.meta.url), 'utf8');
  assert.ok(poolSrc.includes('TRANSPARENT_SVG_B64') && poolSrc.includes("'image/svg+xml'"));
  const loginSrc = fs.readFileSync(new URL('../src/inject/login-step.js', import.meta.url), 'utf8');
  assert.ok(loginSrc.includes("window.localGameLoading.finish()") && loginSrc.includes("appLoadingRetry"));
});

test('socks5-bridge enables TCP keep-alive and disables idle tunnel timeout for long-lived streams', () => {
  const src = fs.readFileSync(new URL('../src/core/socks5-bridge.js', import.meta.url), 'utf8');
  assert.ok(src.includes('clientSock.setKeepAlive(true, 15000)'));
  assert.ok(src.includes('upstreamSock.setKeepAlive(true, 15000)'));
  assert.ok(src.includes("if (upStage === 'tunnel') cleanup();"));
  assert.ok(src.includes('upstreamSock.setTimeout(0)'));
  assert.ok(src.includes('clientSock.setTimeout(0)'));
  assert.ok(!src.includes('clientSock.setTimeout(120000)'));
});

test('PC and Android patchers do not contain circular localEquipmentJobs deadlock inside localRewardAction', () => {
  const pcGp = fs.readFileSync(new URL('../src/inject/game-patcher.js', import.meta.url), 'utf8');
  const andGp = fs.readFileSync('D:\\Clier Võ Lâm Idle\\Clone P-A ĐSTK\\Android\\app\\src\\main\\java\\com\\volam\\cloneandroid\\inject\\GamePatcher.kt', 'utf8');
  assert.ok(!pcGp.includes('Promise.allSettled(Array.from(localEquipmentJobs'), 'PC must not await localEquipmentJobs inside localRewardAction');
  assert.ok(!andGp.includes('Promise.allSettled(Array.from(localEquipmentJobs'), 'Android must not await localEquipmentJobs inside localRewardAction');
  assert.ok(pcGp.includes('reason: "equip_busy"') && andGp.includes('reason: "equip_busy"'));
});
