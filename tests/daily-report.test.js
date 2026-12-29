import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { patchGameScriptSource } from '../src/inject/game-patcher.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function extractDailyReportBridge(src) {
  const start = src.indexOf('window.__VLM_DAILY_REPORT__ = {');
  const end = src.indexOf('\nwindow.__VLM_SAVE_TOWER_PAID__ = function', start);
  assert.ok(start > 0 && end > start, '__VLM_DAILY_REPORT__ bounds not found');
  return src.slice(start, end);
}

test('__VLM_DAILY_REPORT__ aggregates server kim history, mail shards (all + parenthetical notes), tower paidToday/best, and Boss HK 12h/22h', async () => {
  const gp = fs.readFileSync(path.join(ROOT, 'src', 'inject', 'game-patcher.js'), 'utf8');
  const code = extractDailyReportBridge(gp);
  const now = Date.now();
  const vnDate = new Date(now + 7 * 3600000).toISOString().slice(0, 10);
  const ts12 = Date.parse(`${vnDate}T12:25:00+07:00`);
  const ts22 = Date.parse(`${vnDate}T22:20:00+07:00`);
  const tsOld = Date.parse(`${vnDate}T00:00:00+07:00`) - 60000;

  const ls = new Map();
  ls.set('vlm_daily_shards_v1_c1', JSON.stringify({
    day: vnDate,
    items: [{ name: 'Mảnh Cập Phong', count: 1, note: 'Rơi Tháp', seq: 99, at: now }]
  }));

  const ctx = {
    window: {
      localGameAuth: { user: { id: 'u1' } },
      localGameStorage: { generation: 1 },
      __VLM_SAVE_TOWER_PAID__: () => {}
    },
    localStorage: {
      getItem: (k) => (ls.has(k) ? ls.get(k) : null),
      setItem: (k, v) => ls.set(k, String(v))
    },
    o: { characterId: 'c1', name: 'TestMain', knb: 320, stat: { towerBest: 7650 } },
    m0: 0,
    towerEase: { load: async () => ({ paidToday: 420, paidLimit: 500 }) },
    localTradeApi: async (url) => {
      if (url.includes('kind=kim')) {
        return {
          entries: [
            { source: 'Mua Kỳ Trân Các', delta: -50, createdAt: ts12 },
            { source: 'Mua Lệnh Bài Hồi Tháp', delta: -50, createdAt: ts12 },
            { source: 'Đổi lượng lấy Kim', delta: 200, createdAt: ts12 },
            { source: 'Bán Chợ', delta: 120, createdAt: ts22 },
            { source: 'Giao dịch hôm qua', delta: -999, createdAt: tsOld }
          ],
          nextBefore: null
        };
      }
      if (url.includes('kind=mail')) {
        return {
          entries: [
            {
              direction: 'received',
              fromName: 'Clone1',
              note: 'Gửi mảnh HKMP',
              createdAt: ts12,
              items: [{ kind: 'shard', name: 'Mảnh Định Quốc', count: 2 }]
            },
            {
              direction: 'received',
              fromName: 'Boss Thế Giới',
              note: 'Thưởng Boss Hoàng Kim hạng 3',
              createdAt: ts12,
              items: []
            },
            {
              direction: 'received',
              fromName: 'Boss Hoàng Kim',
              note: 'Thưởng Top 7 trận 22h',
              createdAt: ts22,
              items: [{ name: 'Mảnh Vô Đang', count: 1 }]
            }
          ],
          nextBefore: null
        };
      }
      if (url.includes('/api/world-boss/native/status')) {
        return { me: { rank: 7, damage: 1500000 }, boss: { startsAt: ts22 } };
      }
      return null;
    },
    URLSearchParams, Date, Math, Number, String, Boolean, JSON, Array, Object, Promise
  };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  const rep = await ctx.window.__VLM_DAILY_REPORT__.fetch(true);
  assert.equal(rep.ok, true);
  assert.equal(rep.knbSpent.total, 100);
  assert.equal(rep.knbEarned.total, 320);
  assert.equal(rep.tower.today, 420);
  assert.equal(rep.tower.limit, 500);
  assert.equal(rep.tower.best, 7650);
  assert.equal(rep.shards.total, 4);
  assert.ok(rep.shards.items.some((i) => i.name === 'Mảnh Cập Phong' && i.note === 'Rơi Tháp'));
  assert.ok(rep.shards.items.some((i) => i.name === 'Mảnh Định Quốc' && i.count === 2 && i.note === 'Thư từ Clone1'));
  assert.ok(rep.shards.items.some((i) => i.name === 'Mảnh Vô Đang' && i.note === 'Thư Boss HK'));
  assert.equal(rep.worldBoss['12h'].rank, 3);
  assert.equal(rep.worldBoss['22h'].rank, 7);
});

test('Hook B captures live Tower HKMP shard message without duplicating', () => {
  const mock = 'var towerDailyCapNotice = function (outcome) {\n  if (!outcome) return;\n};';
  const patched = patchGameScriptSource(mock);
  const ls = new Map();
  const ctx = {
    window: {},
    o: { characterId: 'c1', name: 'TestMain' },
    localStorage: { getItem: (k) => (ls.has(k) ? ls.get(k) : null), setItem: (k, v) => ls.set(k, String(v)) },
    Date, Math, Number, String, Array, JSON
  };
  vm.createContext(ctx);
  vm.runInContext(patched, ctx);
  ctx.towerDailyCapNotice({ sequence: 55, messages: ['<b style="color:#ffd24a">Mảnh Cập Phong (2/5)</b>'] });
  ctx.towerDailyCapNotice({ sequence: 55, messages: ['<b style="color:#ffd24a">Mảnh Cập Phong (2/5)</b>'] });
  const saved = JSON.parse(ls.get('vlm_daily_shards_v1_c1'));
  assert.equal(saved.items.length, 1);
  assert.equal(saved.items[0].name, 'Mảnh Cập Phong');
  assert.equal(saved.items[0].note, 'Rơi Tháp');
});

test('Clone PC & Android Nhật ký tab default to SELECTED account, fix selectedId bug, and guard stale responses', () => {
  const pcApp = fs.readFileSync(path.join(ROOT, 'src', 'ui', 'app.js'), 'utf8');
  const andApp = fs.readFileSync(path.resolve(ROOT, '..', 'Android', 'app', 'src', 'main', 'assets', 'ui', 'app.js'), 'utf8');
  for (const src of [pcApp, andApp]) {
    assert.ok(src.includes("let logFilter = 'SELECTED';"));
    assert.ok(!src.includes('selectedId'));
    assert.ok(src.includes('function getActiveDailyReportScope()'));
    assert.ok(src.includes('dailyReportReqSeq'));
    assert.ok(src.includes('const dailyReportCache = new Map();'));
    const reportIdx = src.indexOf('📊 Thống kê ngày');
    const selBtnIdx = src.indexOf('data-log-act="filter-sel"');
    const allBtnIdx = src.indexOf('data-log-act="filter-all"');
    const boxIdx = src.indexOf('id="dailyReportBox"');
    assert.ok(reportIdx >= 0 && reportIdx < selBtnIdx && selBtnIdx < allBtnIdx && allBtnIdx < boxIdx);
  }
});
