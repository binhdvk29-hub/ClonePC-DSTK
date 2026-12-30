import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..');

function extractGoldBossFn() {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'inject', 'game-patcher.js'), 'utf8');
  const start = src.indexOf('goldBoss: (function () {');
  assert.ok(start > 0, 'goldBoss getter not found');
  const end = src.indexOf('\n    };\n  }\n};', start);
  assert.ok(end > start, 'goldBoss getter end not found');
  const fnExpr = src.slice(start + 'goldBoss: '.length, end).replace(/\\d/g, '\\d').replace(/\\s/g, '\\s').replace(/\\\//g, '\\/');
  return fnExpr.replace(/\\\\d/g, '\\d').replace(/\\\\s/g, '\\s').replace(/\\\\\//g, '\\/');
}

test('live.goldBoss persists 5/5 in localStorage across reload and blocks stale active flag', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'inject', 'game-patcher.js'), 'utf8');
  // Validate source strings & regex escaping in generated output
  assert.match(src, /vlm_gb_done_v1:/);
  assert.match(src, /if \(!out\.done && info\.boss && info\.alive !== false\)/);
  assert.match(src, /if \(outcome && outcome\.goldBoss\)/);

  const tpl = fs.readFileSync(path.join(ROOT, 'src', 'inject', 'autopilot-template.js'), 'utf8');
  assert.match(tpl, /const needEnterTower = currentMode !== 'tower'/);
  assert.match(tpl, /actionsTower\.enterTower\(\)/);
  assert.match(src, /enterTower:\s*function\s*\(\)/);
  assert.match(src, /var dm = txt\.match\(\/\(\\\\d\+\)\\\\s\*\\\\\/\\\\s\*\(\\\\d\+\)\/\)/);

  // Extract raw template snippet and unescape JS template literal double-backslashes
  const start = src.indexOf('goldBoss: (function () {');
  const end = src.indexOf('\n    };\n  }\n};', start);
  const rawExpr = src.slice(start + 'goldBoss: '.length, end)
    .replace(/\\\\/g, '\\');

  const store = new Map();
  const fakeLs = {
    getItem: (k) => store.has(k) ? store.get(k) : null,
    setItem: (k, v) => store.set(k, String(v))
  };
  const vnDay = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
  const chipEl = { hidden: true, textContent: '👑 Trùm Hoàng Kim: đủ 5/5 hôm nay' };

  // Case 1: 5/5 kills with stale boss object in RAM -> done=true, active=false, persisted to localStorage
  const ctx1 = {
    window: {
      localGameAuth: { user: { id: 'acc1' } },
      __VLM_GOLD_BOSS_RAW__: {
        info: { kills: 5, perDay: 5, alive: true, boss: { hp: 500, max: 1000, dps: 10, leftMs: 60000 } },
        at: Date.now(),
        day: vnDay,
        charId: 'c1'
      }
    },
    o: { characterId: 'c1', name: 'Hero' },
    l: { enemies: [{ goldBoss: true, dead: false, hp: 500, max: 1000 }] },
    document: { getElementById: () => null },
    localStorage: fakeLs
  };
  const res1 = vm.runInNewContext(`(${rawExpr})`, ctx1);
  assert.equal(res1.done, true);
  assert.equal(res1.active, false);
  assert.equal(res1.kills, 5);
  assert.ok(store.has('vlm_gb_done_v1:acc1'));

  // Case 2: After reload, RAM is empty & chip is hidden -> still done=true from localStorage
  const ctx2 = {
    window: { localGameAuth: { user: { id: 'acc1' } } },
    o: { characterId: 'c1', name: 'Hero' },
    l: { enemies: [] },
    document: { getElementById: () => null },
    localStorage: fakeLs
  };
  const res2 = vm.runInNewContext(`(${rawExpr})`, ctx2);
  assert.equal(res2.done, true);
  assert.equal(res2.known, true);
  assert.equal(res2.active, false);
  assert.equal(res2.kills, 5);

  // Case 3: Hidden chip containing "5/5" (even without word "đủ") -> done=true even with empty localStorage
  const store3 = new Map();
  const ctx3 = {
    window: { localGameAuth: { user: { id: 'acc2' } } },
    o: { characterId: 'c2', name: 'Hero2' },
    l: { enemies: [] },
    document: { getElementById: (id) => id === 'goldBossChip' ? { hidden: true, textContent: '5/5' } : null },
    localStorage: {
      getItem: (k) => store3.has(k) ? store3.get(k) : null,
      setItem: (k, v) => store3.set(k, String(v))
    }
  };
  const res3 = vm.runInNewContext(`(${rawExpr})`, ctx3);
  assert.equal(res3.done, true);
  assert.equal(res3.kills, 5);
  assert.ok(store3.has('vlm_gb_done_v1:acc2'));

  // Case 4: Previous day localStorage entry -> resets to done=false on new VN day
  const store4 = new Map([['vlm_gb_done_v1:acc3', JSON.stringify({ day: '2020-01-01', done: true, kills: 5, perDay: 5 })]]);
  const ctx4 = {
    window: { localGameAuth: { user: { id: 'acc3' } } },
    o: { characterId: 'c3', name: 'Hero3' },
    l: { enemies: [] },
    document: { getElementById: () => null },
    localStorage: {
      getItem: (k) => store4.has(k) ? store4.get(k) : null,
      setItem: (k, v) => store4.set(k, String(v))
    }
  };
  const res4 = vm.runInNewContext(`(${rawExpr})`, ctx4);
  assert.equal(res4.done, false);
  assert.equal(res4.kills, 0);
});
