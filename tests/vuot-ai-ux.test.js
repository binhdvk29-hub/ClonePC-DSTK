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
    assert.ok(gp.includes('<= 0.35') && gp.includes('SK_1X_IDS') && gp.includes('SK_3X_IDS') && gp.includes('isSafe1x') && gp.includes('vaHoldSince'));
    assert.ok(gp.includes('st.bestSingleReflect') && !gp.includes('o.main = st.origMain; }'));
    assert.ok(ap.includes('live.vaPreparing') && ap.includes('vlm_tower_daily_v1'));
    assert.ok(srv.includes("'/api/vuotai/join-code'") && srv.includes("'/api/vuotai/prepare'") && srv.includes("'/api/vuotai/begin'") && srv.includes("'/api/vuotai/recall'"));
    assert.ok(ui.includes('vaBtnJoinCode') && ui.includes('vaBtnPrepareFree') && ui.includes('vaBtnBegin') && ui.includes('vaBtnRecall') && ui.includes('aTowerDailyLimit'));
    assert.ok(ui.includes('❌ Chưa vào phòng') && ui.includes('sn.joinError') && !ui.includes('rt.mapName'));
    assert.equal(acc.autoConfig.towerDailyLimit, 500);
    assert.equal(acc.autoConfig.towerAfterLimitMode, 'farm');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('refreshVuotAiState cross-checks server room.members and recallMissingVuotAiMembers skips already-joined accounts', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstk-va-recall-'));
  try {
    const store = new ConfigStore(dir);
    store.load();
    const accs = [];
    for (let i = 1; i <= 6; i++) {
      accs.push(store.upsertAccount({ username: `va_u${i}`, charName: `Hero${i}`, password: 'pw', role: i === 1 ? 'MAIN' : 'CLONE', enabled: true }));
    }
    store.updateSettings({
      vuotAi: { leaderAccountId: accs[0].id, memberAccountIds: accs.map((a) => a.id) }
    });
    const coord = new Coordinator(store);
    const calls = new Map();
    const inRoomSet = new Set([accs[0].id, accs[1].id, accs[2].id, accs[3].id, accs[4].id]);
    for (const a of accs) {
      calls.set(a.id, []);
      const rt = coord._getRuntime(a.id);
      rt.status = 'RUNNING';
      rt.charName = a.charName;
      rt.page = {
        evaluate: async (expr) => {
          const id = a.id;
          calls.get(id).push(expr);
          if (expr.includes('.setCfg(')) return { ok: true };
          if (expr.includes('.leaveInstances()')) return { ok: true };
          if (expr.includes('.refreshNative()')) return { ok: true };
          if (expr.includes('.joinRoom(')) {
            inRoomSet.add(id);
            return { ok: true };
          }
          if (expr.includes('.getSnapshot()')) {
            const members = [...inRoomSet].map((mid) => ({ name: accs.find((x) => x.id === mid).charName }));
            const isHero5 = id === accs[4].id; // server knows Hero5 is in room even if local roomJoined lags
            const joined = inRoomSet.has(id);
            return {
              ok: true,
              phase: joined ? (isHero5 ? 'idle' : 'lobby') : 'idle',
              code: joined && !isHero5 ? '123456' : '',
              roomJoined: joined && !isHero5,
              inVuotAi: false,
              inTower: false,
              inDungeon: false,
              members: id === accs[0].id ? members : []
            };
          }
          return { ok: true };
        }
      };
    }

    coord._vuotAiJoinErrors.set(accs[5].id, 'save_busy');
    const st1 = await coord.refreshVuotAiState();
    assert.equal(st1.phase, 'lobby');
    assert.equal(st1.code, '123456');
    assert.equal(st1.readyCount, 5);
    assert.equal(st1.missingCount, 1);
    assert.equal(st1.snapshots[accs[4].id].serverInRoom, true);
    assert.equal(st1.snapshots[accs[4].id].inRoom, true);
    assert.equal(st1.snapshots[accs[4].id].ready, true);
    assert.equal(st1.snapshots[accs[5].id].inRoom, false);
    assert.equal(st1.snapshots[accs[5].id].joinError, 'save_busy');

    for (const a of accs) calls.set(a.id, []);
    const res = await coord.recallMissingVuotAiMembers();
    assert.equal(res.ok, true);
    assert.equal(res.skipped, 5);
    assert.equal(res.recalled, 1);
    assert.equal(res.readyCount, 6);
    assert.equal(res.readyToStart, true);
    for (let i = 0; i < 5; i++) {
      const log = calls.get(accs[i].id);
      assert.ok(!log.some((e) => e.includes('.joinRoom(') || e.includes('.leaveInstances(')), `must skip ${accs[i].charName}`);
    }
    const log6 = calls.get(accs[5].id);
    assert.ok(log6.some((e) => e.includes('.leaveInstances(')) && log6.some((e) => e.includes('.joinRoom("123456"')));
    assert.equal(coord.vuotAiState.snapshots[accs[5].id].joinError, '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
