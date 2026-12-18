import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ServerIntelTracker,
  classifyChatMessage,
  computeBenchmarkB3,
  diffServerSnapshot
} from '../src/core/server-intel.js';

test('classifyChatMessage categorizes drops, bug/admin alerts, market demand, and player tips', () => {
  const dropMsg = classifyChatMessage({
    id: 1,
    sys: true,
    text: 'Người chơi ABC vừa nhận được Mảnh Hoàng Kim Vũ Khí từ Boss Thế Giới!'
  });
  assert.ok(dropMsg.tags.includes('drop'));
  assert.equal(dropMsg.dropKind, 'Mảnh HKMP');

  const bugMsg = classifyChatMessage({
    id: 2,
    sender: 'PlayerX',
    text: 'Sao nay nhiều người bị lỗi lưu 409 mất đồ vậy, admin có đang fix tỉ lệ rơi không?'
  });
  assert.ok(bugMsg.tags.includes('alert'));

  const marketMsg = classifyChatMessage({
    id: 3,
    sender: 'Trader1',
    text: 'Cần mua VLMT và Rương Ngựa số lượng lớn, ib giá KNB'
  });
  assert.ok(marketMsg.tags.includes('market'));

  const tipMsg = classifyChatMessage({
    id: 4,
    sender: 'ProFarm',
    text: 'Kinh nghiệm cày KNB ngon nhất ở Lv50 là chạy Dã Tẩu kèm Sát Thủ'
  });
  assert.ok(tipMsg.tags.includes('tip'));
});

test('diffServerSnapshot detects bootId, equipmentSourcePaused, and game.js changes', () => {
  const prev = { bootId: 'boot-1', equipmentSourcePaused: false, gameJsSig: 'etag-1|100' };
  const next = { bootId: 'boot-2', equipmentSourcePaused: true, gameJsSig: 'etag-2|105' };
  const changes = diffServerSnapshot(prev, next);
  assert.equal(changes.length, 3);
  assert.ok(changes.some((c) => c.field === 'bootId' && c.severity === 'warn'));
  assert.ok(changes.some((c) => c.field === 'equipmentSourcePaused' && c.to === true && c.severity === 'warn'));
  assert.ok(changes.some((c) => c.field === 'game.js'));
});

test('ServerIntelTracker builds actionable conclusions and B3 sect/map benchmarks', () => {
  const tracker = new ServerIntelTracker();
  const now = Date.now();
  tracker.lastServerSnapshot = { at: now, bootId: 'b1', equipmentSourcePaused: true };
  tracker.ingestChatBatch([
    { id: 10, sys: true, text: 'Nhặt được Mảnh HKMP Áo', at: now - 10_000 },
    { id: 11, sys: true, text: 'Rơi ra Đồ Phổ Vũ Khí', at: now - 20_000 },
    { id: 12, sender: 'U1', text: 'Bị lỗi đồ 409 rồi anh em ơi', at: now - 30_000 },
    { id: 13, sender: 'U2', text: 'Mất đồ sau khi khôi phục trang bị', at: now - 40_000 },
    { id: 14, sender: 'U3', text: 'Admin vừa thông báo bảo trì fix lỗi lưu', at: now - 50_000 }
  ], 128);

  const accounts = [
    { id: '1', username: 'c1', role: 'CLONE', enabled: true, sectShort: 'VĐ', runtime: { gold: 200, mapName: 'Thanh Thành sơn', lvl: 50 }, auditMetrics: { knbPerHour: 120, knbSentToday: 600, runMinutesToday: 60 } },
    { id: '2', username: 'c2', role: 'CLONE', enabled: true, sectShort: 'NĐ', runtime: { gold: 80, mapName: 'Thục Cương sơn', lvl: 42 }, auditMetrics: { knbPerHour: 0, knbSentToday: 0, runMinutesToday: 45 } }
  ];
  const b3 = computeBenchmarkB3(accounts, '2026-12-18');
  assert.equal(b3.bySect[0].name, 'VĐ');
  assert.equal(b3.bySect[0].avgKnbPerHour, 120);
  assert.equal(b3.bottlenecks.length, 1);
  assert.equal(b3.bottlenecks[0].name, 'c2');

  const snap = tracker.getSnapshot(accounts, '2026-12-18');
  assert.equal(snap.onlineCount, 128);
  assert.equal(snap.dropPulse.last1hTotal, 2);
  assert.ok(snap.conclusions.some((c) => c.level === 'danger' && c.title.includes('equipmentSourcePaused')));
});

test('Coordinator._handlePageBridge persists telemetry level via ConfigStore.updateAccountDailyProgress without crashing', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { ConfigStore } = await import('../src/config/store.js');
  const { Coordinator } = await import('../src/core/coordinator.js');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstk-bridge-test-'));
  try {
    const store = new ConfigStore(tmpDir);
    store.load();
    const acc = store.upsertAccount({ username: 'u_bridge', password: '123', role: 'CLONE' });
    const coord = new Coordinator(store);
    coord._handlePageBridge(acc.id, JSON.stringify({
      type: 'telemetry',
      data: {
        level: 55,
        tokens: 120,
        silverBells: 45,
        chatOnline: 99,
        chatBatch: [{ id: 1001, sys: true, text: 'Nhặt được Mảnh HKMP Áo' }]
      }
    }));
    const updated = store.getAccount(acc.id);
    assert.equal(updated.dailyProgress.lastLevel, 55);
    const snap = coord.getDashboardSnapshot();
    const row = snap.accounts.find((a) => a.id === acc.id);
    assert.equal(row.runtime.lvl, 55);
    assert.equal(row.runtime.tokens, 120);
    assert.equal(snap.intel.onlineCount, 99);
    assert.equal(snap.intel.dropPulse.last1hTotal, 1);
    if (coord._intelTimer) clearInterval(coord._intelTimer);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
