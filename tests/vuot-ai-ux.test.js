import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ConfigStore } from '../src/config/store.js';
import { Coordinator } from '../src/core/coordinator.js';

test('Vuot Ai accepts PAUSED_VISIBLE as online in preflight and exposes join-code route + town gather', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstk-va-ux-'));
  try {
    const store = new ConfigStore(dir);
    store.load();
    const acc = store.upsertAccount({ username: 'va_vis', password: 'pw', role: 'MAIN', enabled: true });
    store.updateSettings({
      vuotAi: { leaderAccountId: acc.id, memberAccountIds: [acc.id] }
    });
    const coord = new Coordinator(store);
    const rt = coord._getRuntime(acc.id);
    rt.status = 'PAUSED_VISIBLE';
    rt.gold = 2000;
    rt.knb = 500;

    // Avoid time-window flakiness during Boss HK hours.
    const safeNoon = Date.UTC(2026, 11, 25, 8, 0, 0); // 15:00 VN
    const pf = coord.checkVuotAiPreflight({ pay: false, nowMs: safeNoon });
    assert.equal(pf.ok, true, JSON.stringify(pf.issues));

    const gp = fs.readFileSync(path.resolve('src/inject/game-patcher.js'), 'utf8');
    const ap = fs.readFileSync(path.resolve('src/inject/autopilot-template.js'), 'utf8');
    const srv = fs.readFileSync(path.resolve('src/server/dashboard-server.js'), 'utf8');
    const ui = fs.readFileSync(path.resolve('src/ui/app.js'), 'utf8');
    assert.ok(gp.includes('nc(true)') && gp.includes('inTown:'));
    assert.ok(gp.includes('__VLM_VA_HOLD_UNTIL__') && gp.includes('fanAngles'));
    assert.ok(gp.includes('<= 0.35') && gp.includes('hpRatio < 0.65'));
    assert.ok(gp.includes('st.bestSingleReflect') && !gp.includes('o.main = st.origMain; }'));
    assert.ok(ap.includes('live.vaPreparing') && ap.includes('vlm_tower_daily_v1'));
    assert.ok(srv.includes("'/api/vuotai/join-code'") && srv.includes("'/api/vuotai/prepare'") && srv.includes("'/api/vuotai/begin'"));
    assert.ok(ui.includes('vaBtnJoinCode') && ui.includes('vaBtnPrepareFree') && ui.includes('vaBtnBegin') && ui.includes('aTowerDailyLimit'));
    assert.equal(acc.autoConfig.towerDailyLimit, 500);
    assert.equal(acc.autoConfig.towerAfterLimitMode, 'farm');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
