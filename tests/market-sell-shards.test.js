import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ConfigStore, defaultAutoConfig } from '../src/config/store.js';
import { filterAndSortMarketShardOrders } from '../src/core/coordinator.js';
import { patchGameScriptSource } from '../src/inject/game-patcher.js';

test('Market shard seller defaults: per-acc off, global minPrice=2000, excludeGrps=[]', () => {
  const ac = defaultAutoConfig('CLONE');
  assert.equal(ac.autoSellMarketShards, false);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clone-pc-mkt-'));
  try {
    const store = new ConfigStore(dir);
    store.load();
    const s = store.getSettings();
    assert.equal(s.marketSellShardMinPrice, 2000);
    assert.deepEqual(s.marketSellShardExcludeGrps, []);
    store.updateSettings({ marketSellShardMinPrice: 2500, marketSellShardExcludeGrps: [24, 25, 24, 99, 0] });
    const s2 = store.getSettings();
    assert.equal(s2.marketSellShardMinPrice, 2500);
    assert.deepEqual(s2.marketSellShardExcludeGrps, [24, 25]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('filterAndSortMarketShardOrders enforces minPrice, excludeGrps, unknown grp, claimedIds, and sorts by unitPrice desc', () => {
  const now = Date.now();
  const claimed = new Map([[104, now + 30_000]]);
  const orders = [
    { id: 101, name: 'Mộng Long Giày', count: 2, price: 3999 }, // 1999.5 < 2000 -> skip
    { id: 102, name: 'Lăng Nhạc Giày', count: 1, price: 5000 }, // grp 24 excluded -> skip
    { id: 103, name: 'Mảnh Không Tên Lạ', count: 1, price: 9000 }, // grp 0 unknown -> skip
    { id: 104, name: 'Mộng Long Giày', count: 1, price: 4500 }, // claimed -> skip
    { id: 105, name: 'Phục Ma Đao', count: 2, price: 5000 }, // 2500/shard -> valid
    { id: 106, name: 'Tứ Không Giày', count: 1, price: 3200 } // 3200/shard -> valid (highest)
  ];
  const res = filterAndSortMarketShardOrders(orders, {
    excludeGrps: [24, 25],
    minPricePerShard: 2000,
    claimedIds: claimed,
    now
  });
  assert.deepEqual(res.map((x) => x.id), [106, 105]);
});

test('game-patcher injects __VLM_MARKET_SELLER__ and marketOrderAlert link + chat hooks', () => {
  const patched = patchGameScriptSource('(function(){ var marketBoard = { link: function(h){ return h; } }; var localChatRequest = async function(){ return {}; }; })();');
  assert.ok(patched.includes('window.__VLM_MARKET_SELLER__'));
  assert.ok(patched.includes('marketOrderAlert'));
  assert.ok(patched.includes('__VLM_MKT_CHAT_HOOKED__'));
  assert.ok(patched.includes('/api/market/orders/'));
});
