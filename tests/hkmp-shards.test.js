import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import {
  aggregateHkmpShards,
  planHkmpPackBatches,
  planHkmpConsolidatedWaves,
  resolveHkmpFactionTargets,
  resolveHkmpSetGrp,
  matchesHkmpFilter,
  HKMP_FACTION_SETS,
  MAX_HKMP_ITEMS_PER_MAIL,
  classifyHkmpBagPacks,
  isServerMailLimitError,
  sortHkmpItemsByPriority
} from '../src/core/coordinator.js';

function loadExtrasBridge(ctxOverrides = {}) {
  const src = fs.readFileSync(new URL('../src/inject/game-patcher.js', import.meta.url), 'utf8');
  const start = src.indexOf('window.__VLM_EXTRAS__ = {');
  assert.ok(start > 0, 'window.__VLM_EXTRAS__ block must exist');
  const end = src.indexOf('window.__VLM_REWARDS__ = {', start);
  assert.ok(end > start, 'window.__VLM_REWARDS__ marker must exist');
  const snippet = src.slice(start, end);
  const windowObj = {
    localGameAuth: null,
    localGameStorage: { frozen: false },
    ...ctxOverrides.window
  };
  const sandbox = {
    window: windowObj,
    console,
    setTimeout,
    clearTimeout,
    Date,
    Math,
    JSON,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean,
    encodeURIComponent,
    localRewardBusy: false,
    localRewardPending: () => false,
    INV_MAX: 60,
    I: { wd: { n: 'Võ Đang' }, tm: { n: 'Đường Môn' } },
    NA: { 'Chân Vũ Thất Tiệt': 6, 'Băng Hàn Đơn Chỉ': 4 },
    hkFactionName: (name) => (name === 'Chân Vũ Thất Tiệt' ? 'Võ Đang' : 'Đường Môn'),
    shardRefused: () => '',
    shardExchangeAccount: null,
    ...ctxOverrides
  };
  sandbox.window = windowObj;
  vm.createContext(sandbox);
  vm.runInContext(snippet, sandbox);
  return sandbox.window.__VLM_EXTRAS__;
}

test('aggregateHkmpShards builds Main summary (craftable first) and clone pending breakdown', () => {
  const report = aggregateHkmpShards([
    {
      accountId: 'main1',
      username: 'main',
      charName: 'ChuAcc',
      role: 'MAIN',
      online: true,
      faction: 'Võ Đang',
      shards: [
        { name: 'Chân Vũ Thất Tiệt', faction: 'Võ Đang', cost: 6, count: 4 },
        { name: 'Băng Hàn Đơn Chỉ', faction: 'Đường Môn', cost: 4, count: 4 }
      ],
      packed: [{ uid: 'p1', name: 'Chân Vũ Thất Tiệt', faction: 'Võ Đang', cost: 6, count: 1 }],
      freeSlots: 10,
      invUsed: 50,
      invMax: 60,
      packRefused: ''
    },
    {
      accountId: 'c1',
      username: 'clone1',
      charName: 'Phu1',
      role: 'CLONE',
      online: true,
      faction: 'Võ Đang',
      shards: [{ name: 'Chân Vũ Thất Tiệt', faction: 'Võ Đang', cost: 6, count: 2 }],
      packed: [],
      freeSlots: 5,
      invUsed: 55,
      invMax: 60,
      packRefused: ''
    },
    {
      accountId: 'c2',
      username: 'clone2',
      charName: 'Phu2',
      role: 'CLONE',
      online: false,
      faction: 'Cái Bang',
      shards: [{ name: 'Ignored Offline', faction: 'Cái Bang', cost: 4, count: 9 }],
      packed: [],
      freeSlots: 0,
      invUsed: 0,
      invMax: 60,
      packRefused: ''
    }
  ], { now: 123456 });

  assert.equal(report.ok, true);
  assert.equal(report.scannedAt, 123456);
  assert.equal(report.mainAccount.charName, 'ChuAcc');
  assert.equal(report.totals.onlineCount, 2);
  assert.equal(report.totals.totalCount, 3);
  assert.equal(report.totals.mainShardsTotal, 9);
  assert.equal(report.totals.mainCraftableCount, 1);
  assert.equal(report.totals.cloneShardsTotal, 2);
  assert.equal(report.totals.combinedCraftableCount, 2);

  // Craftable item sorts first on Main
  assert.equal(report.mainShards[0].name, 'Băng Hàn Đơn Chỉ');
  assert.equal(report.mainShards[0].craftable, true);
  assert.equal(report.mainShards[1].name, 'Chân Vũ Thất Tiệt');
  assert.equal(report.mainShards[1].rawCount, 4);
  assert.equal(report.mainShards[1].packedCount, 1);
  assert.equal(report.mainShards[1].totalCount, 5);
  assert.equal(report.mainShards[1].cloneCount, 2);
  assert.equal(report.mainShards[1].combinedTotal, 7);
  assert.equal(report.mainShards[1].combinedCraftable, true);
});

test('planHkmpPackBatches splits >999 stacks, frees slots via pre-send, and guards full bags', () => {
  const normal = planHkmpPackBatches({
    shards: [
      { name: 'A', count: 1200 },
      { name: 'B', count: 5 },
      { name: 'C', count: 3 }
    ],
    existingPacked: [{ uid: 'u1', name: 'X', count: 2 }],
    freeSlots: 3,
    reserveSlots: 2,
    maxItemsPerMail: 20
  });
  assert.equal(normal.blocked, false);
  assert.equal(normal.preSendMailBatches.length, 1);
  // freeAfterPreSend = 3 + 1 = 4, reserve 2 => batch size 2
  assert.equal(normal.packBatches.length, 2);
  assert.deepEqual(normal.packBatches[0], [{ name: 'A', count: 999 }, { name: 'A', count: 201 }]);
  assert.deepEqual(normal.packBatches[1], [{ name: 'B', count: 5 }, { name: 'C', count: 3 }]);

  const tight = planHkmpPackBatches({
    shards: [{ name: 'A', count: 2 }, { name: 'B', count: 3 }],
    existingPacked: [],
    freeSlots: 1,
    reserveSlots: 2
  });
  assert.equal(tight.blocked, false);
  assert.equal(tight.packBatches.length, 2);

  const blocked = planHkmpPackBatches({
    shards: [{ name: 'A', count: 2 }],
    existingPacked: [],
    freeSlots: 0,
    reserveSlots: 2
  });
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.reason, 'bag_full');
});

test('__VLM_EXTRAS__ HKMP bridge snapshots, packs via localEquipmentCommand, respects refusal, and unpacks', async () => {
  const shardBag = { 'Chân Vũ Thất Tiệt': 5, 'Băng Hàn Đơn Chỉ': 2 };
  const calls = [];
  const o = { name: 'TestMain', fac: 'wd', uid: 100, inv: [] };
  const extras = loadExtrasBridge({
    o,
    m0: 0,
    N: (k, name) => (k === 'shard' ? (shardBag[name] || 0) : 0),
    U: (k, name, d) => { if (k === 'shard') shardBag[name] = (shardBag[name] || 0) + d; },
    m9: (name, cnt) => {
      shardBag[name] -= cnt;
      o.inv.push({ uid: o.uid++, d: 99, pack: { k: 'shard', n: name, c: cnt } });
      return { ok: true, msg: 'ok' };
    },
    w9: (it) => {
      const idx = o.inv.indexOf(it);
      if (idx < 0) return { ok: false, msg: 'missing' };
      o.inv.splice(idx, 1);
      shardBag[it.pack.n] = (shardBag[it.pack.n] || 0) + it.pack.c;
      return { ok: true, msg: 'ok' };
    },
    localEquipmentCommand: async (op, args, standalone) => {
      calls.push([op, args]);
      return standalone();
    }
  });

  const snap = await extras.getHkmpShardSnapshot();
  assert.equal(snap.ok, true);
  assert.equal(snap.shards.length, 2);
  assert.equal(snap.freeSlots, 60);

  const packRes = await extras.packHkmpShards([{ name: 'Chân Vũ Thất Tiệt', count: 5 }]);
  assert.equal(packRes.ok, true);
  assert.equal(packRes.uids.length, 1);
  assert.equal(shardBag['Chân Vũ Thất Tiệt'], 0);
  assert.equal(calls[0][0], 'pack-shards');

  const unpackRes = await extras.unpackHkmpShards();
  assert.equal(unpackRes.ok, true);
  assert.equal(unpackRes.unpackedPacks, 1);
  assert.equal(unpackRes.unpackedShards, 5);
  assert.equal(shardBag['Chân Vũ Thất Tiệt'], 5);
  assert.equal(calls[1][0], 'open-shards');

  // Refusal check
  const refusedExtras = loadExtrasBridge({
    o: { name: 'RefusedAcc', fac: 'wd', uid: 1, inv: [] },
    m0: 0,
    N: () => 3,
    m9: () => ({ ok: true }),
    w9: () => ({ ok: true }),
    shardRefused: (op) => (op === 'pack-shards' ? 'Cần xác thực tài khoản' : '')
  });
  const refPack = await refusedExtras.packHkmpShards([{ name: 'Chân Vũ Thất Tiệt', count: 3 }]);
  assert.equal(refPack.ok, false);
  assert.equal(refPack.refused, true);
  assert.equal(refPack.error, 'Cần xác thực tài khoản');
});

test('resolveHkmpFactionTargets picks highest-level per faction (tie-break MAIN) and sendMail wraps town runner', async () => {
  const snaps = [
    { accountId: 'a1', username: 'u1', charName: 'VDLow', faction: 'Võ Đang', level: 112, role: 'CLONE', online: true },
    { accountId: 'a2', username: 'u2', charName: 'VDHigh', faction: 'Võ Đang', level: 150, role: 'MAIN', online: true },
    { accountId: 'a3', username: 'u3', charName: 'NMHigh', faction: 'Nga My', level: 129, role: 'CLONE', online: true },
    { accountId: 'a4', username: 'u4', charName: 'NMLow', faction: 'Nga My', level: 105, role: 'CLONE', online: true },
    { accountId: 'a5', username: 'u5', charName: 'NDOne', faction: 'Ngũ Độc', level: 119, role: 'CLONE', online: true }
  ];
  const map = resolveHkmpFactionTargets(snaps);
  assert.equal(map.get('vo dang').charName, 'VDHigh');
  assert.equal(map.get('nga my').charName, 'NMHigh');
  assert.equal(map.get('ngu doc').charName, 'NDOne');

  const agg = aggregateHkmpShards(snaps);
  assert.equal(agg.factionRoutes.length, 3);

  const runnerCalls = [];
  const extras = loadExtrasBridge({
    window: {
      __VLM_TOWN_RUNNER__: {
        run: async (fn, opts) => {
          runnerCalls.push(opts);
          return await fn();
        }
      }
    }
  });
  let sentPayload = null;
  extras.runMailMutation = async (_url, payload) => { sentPayload = payload; return { ok: true }; };
  const smRes = await extras.sendMail({ toName: 'VDHigh', itemUids: ['42', 77, 'bad'] }, { keepInTown: true });
  assert.equal(smRes.ok, true);
  assert.deepEqual(sentPayload.itemUids, [42, 77]);
  assert.deepEqual({ ...runnerCalls[0] }, { skipChores: true, keepInTown: true });
});

test('classifyHkmpBagPacks handles self-unpack, direct send, locked unpack->repack->send, and refusal guard', () => {
  const fMap = resolveHkmpFactionTargets([
    { accountId: 'main', charName: 'VDMain', faction: 'Võ Đang', level: 150, role: 'MAIN', online: true },
    { accountId: 'nm', charName: 'NMHigh', faction: 'Nga My', level: 130, role: 'CLONE', online: true }
  ]);
  const snap = {
    accountId: 'nm',
    role: 'CLONE',
    packRefused: '',
    packed: [
      { uid: 1, name: 'Goi NM Khoa', faction: 'Nga My', count: 3, locked: true },
      { uid: 2, name: 'Goi VD Mo', faction: 'Võ Đang', count: 4, locked: false },
      { uid: 3, name: 'Goi VD Khoa', faction: 'Võ Đang', count: 5, locked: true }
    ]
  };
  const cls = classifyHkmpBagPacks(snap, { mode: 'BY_FACTION', mainAccountId: 'main', mainCharName: 'VDMain', factionTargetMap: fMap });
  assert.equal(cls.toUnpackSelf.length, 1);
  assert.equal(cls.toUnpackSelf[0].uid, 1);
  assert.equal(cls.toSendDirect.length, 1);
  assert.equal(cls.toSendDirect[0].item.uid, 2);
  assert.equal(cls.toUnlockRepack.length, 1);
  assert.equal(cls.toUnlockRepack[0].item.uid, 3);
  assert.equal(cls.blockedLocked.length, 0);

  const blocked = classifyHkmpBagPacks({ ...snap, packRefused: 'refused' }, { mode: 'BY_FACTION', mainAccountId: 'main', mainCharName: 'VDMain', factionTargetMap: fMap });
  assert.equal(blocked.toUnlockRepack.length, 0);
  assert.equal(blocked.blockedLocked.length, 1);
  assert.equal(blocked.blockedLocked[0].reason, 'refused');
});

test('unpackHkmpShards opens locked packs by uid filter and runTownChores respects caps & VA guard', async () => {
  const shardBag = {};
  const o = {
    name: 'TestNM',
    fac: 'tm',
    uid: 200,
    inv: [
      { uid: 101, d: 99, lock: true, pack: { k: 'shard', n: 'Chân Vũ Thất Tiệt', c: 4 } },
      { uid: 102, d: 99, lock: false, pack: { k: 'shard', n: 'Băng Hàn Đơn Chỉ', c: 2 } }
    ]
  };
  let mergedCalled = 0;
  let soldCalled = 0;
  let chestCalled = 0;
  const booksUsed = [];
  const miscBag = { rngua: 2, vlmt: 2, ttk: 1 };
  const extras = loadExtrasBridge({
    o,
    m0: 0,
    l: { town: true },
    document: { getElementById: () => null },
    N: (k, name) => (k === 'shard' ? (shardBag[name] || 0) : 0),
    E4: (k) => miscBag[k] || 0,
    Bt: () => true,
    O4: (k) => k === 'vlmt', // ttk already maxed -> must skip!
    C7: (k) => { booksUsed.push(k); miscBag[k]--; },
    stackMergeSavings: () => 2,
    stackMergeRun: () => { mergedCalled++; },
    w9: (it) => {
      const idx = o.inv.indexOf(it);
      if (idx < 0) return { ok: false };
      o.inv.splice(idx, 1);
      shardBag[it.pack.n] = (shardBag[it.pack.n] || 0) + it.pack.c;
      return { ok: true };
    },
    window: {
      __VLM_TOWN_CHORES_POLICY__: { isMain: false, allowUnpackHkmp: true, skipCats: [] },
      __VLM_GAME_ACTIONS__: { sellTownTrash: async () => { soldCalled++; return { ok: true, sold: 3 }; } }
    }
  });
  extras.openHorseChests = async () => { chestCalled++; return { ok: true, opened: 2 }; };

  const snap = await extras.getHkmpShardSnapshot();
  assert.equal(snap.packed.length, 2);
  assert.equal(snap.packed[0].uid, 101);
  assert.equal(snap.packed[0].locked, true);

  // Unpack only locked uid 101, keep 102 intact
  const ur = await extras.unpackHkmpShards({ uids: [101] });
  assert.equal(ur.unpackedPacks, 1);
  assert.equal(ur.items[0].uid, 101);
  assert.equal(ur.items[0].wasLocked, true);
  assert.equal(o.inv.length, 1);
  assert.equal(o.inv[0].uid, 102);

  // runTownChores runs all 5 steps and unpacks matching faction (tm -> Băng Hàn Đơn Chỉ)
  const cr = await extras.runTownChores({ force: true });
  assert.equal(cr.ok, true);
  assert.equal(mergedCalled, 1);
  assert.equal(soldCalled, 1);
  assert.equal(cr.unpackedPacks, 1);
  assert.equal(chestCalled, 1);
  assert.deepEqual(booksUsed, ['vlmt', 'vlmt']);
  assert.equal(cr.usedVlmt, 2);
  assert.equal(cr.usedTtk, 0);
});

test('goTown switches to farm first, __VLM_TOWN_RUNNER__ holds across keepInTown chain, and isServerMailLimitError matches limits', async () => {
  const src = fs.readFileSync(new URL('../src/inject/game-patcher.js', import.meta.url), 'utf8');
  const gaStart = src.indexOf('window.__VLM_GAME_ACTIONS__ = {');
  const gaEnd = src.indexOf('window.__VLM_TOWN_RUNNER__ = {');
  const trEnd = src.indexOf('window.__VLM_EXTRAS__ = {', gaEnd);
  const events = [];
  const win = { __VLM_TOWER_DAILY_CAPPED__: false, __VLM_TOWN_HOLD_UNTIL__: 0 };
  const ctx = {
    window: win,
    Date, Math, Number, String, Boolean, Array, Object, Set, JSON, Promise, setTimeout,
    o: { fac: 'wd', mode: 'tower' },
    l: { town: false, tower: true, tpCd: 0, deadT: 0, trongThuong: false },
    rg: (m) => { events.push('rg:' + m); ctx.o.mode = m; if (m === 'farm') ctx.l.tower = false; if (m === 'tower') { ctx.l.town = false; ctx.l.tower = true; } },
    Cs: () => { events.push('Cs'); ctx.l.tower = false; },
    nc: () => { events.push('nc'); ctx.l.town = true; },
    en: () => { events.push('en'); ctx.l.town = false; },
    localTownOnlyEnabled: () => true,
    localTownReady: () => ctx.l.town,
    __vlmVuotAiMeta: () => ({ inVa: false, vaPreparing: false })
  };
  vm.createContext(ctx);
  vm.runInContext(src.slice(gaStart, trEnd), ctx);

  // goTown must call rg:farm BEFORE nc
  const g = ctx.window.__VLM_GAME_ACTIONS__.goTown();
  assert.equal(g.ok, true);
  assert.equal(events[0], 'rg:farm');
  assert.equal(events[1], 'nc');

  // Reset to tower & verify keepInTown preserves savedPrev and __VLM_TOWN_HOLD_UNTIL__ until final step
  events.length = 0;
  ctx.o.mode = 'tower'; ctx.l.town = false; ctx.l.tower = true;
  await ctx.window.__VLM_TOWN_RUNNER__.run(async () => { events.push('step1'); }, { keepInTown: true, skipChores: true });
  assert.ok(win.__VLM_TOWN_HOLD_UNTIL__ > Date.now(), 'must keep town hold between keepInTown steps');
  assert.equal(ctx.l.town, true, 'must stay in town on keepInTown=true');
  assert.equal(ctx.window.__VLM_TOWN_RUNNER__.savedPrev.prevMode, 'tower');

  await ctx.window.__VLM_TOWN_RUNNER__.run(async () => { events.push('step2'); }, { keepInTown: false, skipChores: true });
  assert.equal(win.__VLM_TOWN_HOLD_UNTIL__, 0);
  assert.equal(ctx.window.__VLM_TOWN_RUNNER__.savedPrev, null);
  assert.equal(ctx.l.town, false);
  assert.equal(ctx.l.tower, true);
  assert.ok(events.includes('rg:tower'));

  // releaseTownHold after aborted keepInTown chain
  ctx.o.mode = 'quest'; ctx.l.town = false; ctx.l.tower = false;
  await ctx.window.__VLM_TOWN_RUNNER__.run(async () => {}, { keepInTown: true, skipChores: true });
  assert.equal(ctx.l.town, true);
  await ctx.window.__VLM_TOWN_RUNNER__.releaseTownHold();
  assert.equal(win.__VLM_TOWN_HOLD_UNTIL__, 0);
  assert.equal(ctx.o.mode, 'quest');

  // Limit error detection
  assert.equal(isServerMailLimitError('Mỗi tài khoản chỉ nhận quà từ tối đa 5 tài khoản khác mỗi ngày'), true);
  assert.equal(isServerMailLimitError('Gửi vật phẩm cần nhân vật cấp 90'), true);
  assert.equal(isServerMailLimitError('recipient_limit'), true);
  assert.equal(isServerMailLimitError('network timeout'), false);

  const tpl = fs.readFileSync(new URL('../src/inject/autopilot-template.js', import.meta.url), 'utf8');
  assert.ok(tpl.includes('__VLM_TOWN_HOLD_UNTIL__') && tpl.includes('__townRunnerBusy'));
});

test('sortHkmpItemsByPriority ranks craftable-now > extra-set > near-complete > sparse and coordinator uses shared sequential lock', () => {
  const combinedMap = new Map([
    ['Sparse', { total: 1, cost: 12 }],
    ['Near', { total: 5, cost: 6 }],
    ['ExtraSet', { total: 9, cost: 6 }],
    ['CraftGap3', { total: 6, cost: 6 }],
    ['CraftGap1', { total: 6, cost: 6 }]
  ]);
  const targetHaveMap = new Map([
    ['Sparse', 0],
    ['Near', 4],
    ['ExtraSet', 6],
    ['CraftGap3', 3],
    ['CraftGap1', 5]
  ]);
  const sorted = sortHkmpItemsByPriority([
    { name: 'Sparse', count: 1, cost: 12 },
    { name: 'Near', count: 1, cost: 6 },
    { name: 'ExtraSet', count: 3, cost: 6 },
    { name: 'CraftGap3', count: 3, cost: 6 },
    { name: 'CraftGap1', count: 1, cost: 6 }
  ], { combinedMap, targetHaveMap });
  assert.deepEqual(sorted.map((x) => x.name), ['CraftGap1', 'CraftGap3', 'ExtraSet', 'Near', 'Sparse']);

  const coordSrc = fs.readFileSync(new URL('../src/core/coordinator.js', import.meta.url), 'utf8');
  assert.ok(coordSrc.includes('this._interAccountTransferBusy = false;'));
  assert.ok(coordSrc.includes('this._goldRebalanceBusy || this._interAccountTransferBusy'));
  assert.ok(coordSrc.includes('this._horseShareBusy || this._interAccountTransferBusy'));
  assert.ok(coordSrc.includes('this._hkmpShardBusy || this._interAccountTransferBusy'));
  assert.ok(coordSrc.includes('orderedSnaps'));
});

test('HKMP_FACTION_SETS covers 10 factions / 28 sets and matchesHkmpFilter handles grp, faction, and legacy variants', () => {
  assert.equal(MAX_HKMP_ITEMS_PER_MAIL, 10);
  assert.equal(HKMP_FACTION_SETS.length, 10);
  const allGrps = HKMP_FACTION_SETS.flatMap((f) => f.sets.map((s) => s.grp)).sort((a, b) => a - b);
  assert.deepEqual(allGrps, Array.from({ length: 28 }, (_, i) => i + 1));

  assert.equal(resolveHkmpSetGrp({ name: 'Lăng Nhạc Thái Cực Kiếm', grp: 24 }), 24);
  assert.equal(resolveHkmpSetGrp({ name: 'Thê Hoàng Băng Tuy Cẩm Uyển' }), 10);
  assert.equal(resolveHkmpSetGrp({ name: 'Ô Lung Xích Hạt Bí Trang' }), 12);
  assert.equal(resolveHkmpSetGrp({ name: 'Hãm Thiên Thừa Long Chiến Ngoa' }), 4);
  assert.equal(resolveHkmpSetGrp({ name: 'Chú Phọc Phá Giáp Đầu Hoàn' }), 14);
  assert.equal(resolveHkmpSetGrp({ name: 'Vụ Hoan Tùng Phong Tuyết ảnh Ngoa' }), 28);

  // Filter by faction
  assert.equal(matchesHkmpFilter({ name: 'Lăng Nhạc Thái Cực Kiếm', faction: 'Võ Đang phái', grp: 24 }, { faction: 'Võ Đang phái', grps: [] }), true);
  assert.equal(matchesHkmpFilter({ name: 'Cập Phong Chân Vũ Kiếm', faction: 'Võ Đang', grp: 0 }, { faction: 'Võ Đang phái', grps: [] }), true);
  assert.equal(matchesHkmpFilter({ name: 'Mộng Long Chính Hồng Tăng Mão', faction: 'Thiếu Lâm phái', grp: 1 }, { faction: 'Võ Đang phái', grps: [] }), false);

  // Filter by set grp
  assert.equal(matchesHkmpFilter({ name: 'Lăng Nhạc Thái Cực Kiếm', faction: 'Võ Đang phái', grp: 24 }, { faction: '', grps: [24] }), true);
  assert.equal(matchesHkmpFilter({ name: 'Cập Phong Chân Vũ Kiếm', faction: 'Võ Đang phái', grp: 25 }, { faction: '', grps: [24] }), false);

  // classifyHkmpBagPacks leaves non-matching packs untouched
  const cls = classifyHkmpBagPacks({
    accountId: 'c1',
    role: 'CLONE',
    packed: [
      { uid: 1, name: 'Lăng Nhạc Thái Cực Kiếm', faction: 'Võ Đang phái', grp: 24, count: 3, locked: false },
      { uid: 2, name: 'Cập Phong Chân Vũ Kiếm', faction: 'Võ Đang phái', grp: 25, count: 2, locked: true },
      { uid: 3, name: 'Mộng Long Chính Hồng Tăng Mão', faction: 'Thiếu Lâm phái', grp: 1, count: 4, locked: false }
    ]
  }, {
    mode: 'TO_MAIN',
    mainAccountId: 'm1',
    mainCharName: 'MainChar',
    filter: { faction: '', grps: [24] }
  });
  assert.equal(cls.toSendDirect.length, 1);
  assert.equal(cls.toSendDirect[0].item.uid, 1);
  assert.equal(cls.toUnlockRepack.length, 0);
  assert.equal(cls.toUnpackSelf.length, 0);
});

test('planHkmpConsolidatedWaves merges ready packs + new packs up to 10 items/mail and caps planHkmpPackBatches at 10', () => {
  // 1. Existing 3 + loose 7 = 1 wave of 10
  const w1 = planHkmpConsolidatedWaves({
    readyPacked: [{ uid: 1, name: 'P1', count: 2 }, { uid: 2, name: 'P2', count: 3 }, { uid: 3, name: 'P3', count: 1 }],
    shards: [
      { name: 'S1', count: 2 }, { name: 'S2', count: 1 }, { name: 'S3', count: 3 },
      { name: 'S4', count: 1 }, { name: 'S5', count: 2 }, { name: 'S6', count: 1 }, { name: 'S7', count: 4 }
    ],
    freeSlots: 15,
    reserveSlots: 2
  });
  assert.equal(w1.blockedReason, '');
  assert.equal(w1.waves.length, 1);
  assert.equal(w1.waves[0].existing.length, 3);
  assert.equal(w1.waves[0].pack.length, 7);

  // 2. Existing 3 + loose 12 = wave 1 (3+7=10) + wave 2 (0+5=5)
  const loose12 = Array.from({ length: 12 }, (_, i) => ({ name: `L${i}`, count: 1 }));
  const w2 = planHkmpConsolidatedWaves({
    readyPacked: [{ uid: 1, name: 'P1', count: 1 }, { uid: 2, name: 'P2', count: 1 }, { uid: 3, name: 'P3', count: 1 }],
    shards: loose12,
    freeSlots: 20,
    reserveSlots: 2
  });
  assert.equal(w2.waves.length, 2);
  assert.equal(w2.waves[0].existing.length + w2.waves[0].pack.length, 10);
  assert.equal(w2.waves[1].existing.length + w2.waves[1].pack.length, 5);

  // 3. Duplicate shard names merged before packing
  const w3 = planHkmpConsolidatedWaves({
    readyPacked: [],
    shards: [{ name: 'Dup', count: 4 }, { name: 'Dup', count: 5 }, { name: 'Other', count: 2 }],
    freeSlots: 10,
    reserveSlots: 2
  });
  assert.equal(w3.waves.length, 1);
  assert.equal(w3.waves[0].pack.length, 2);
  assert.equal(w3.waves[0].pack[0].count, 9);

  // 4. Existing > 10 splits strictly into 10 + 3, packRefused stops loose packing
  const w4 = planHkmpConsolidatedWaves({
    readyPacked: Array.from({ length: 13 }, (_, i) => ({ uid: i + 1, name: `P${i}`, count: 1 })),
    shards: [{ name: 'S1', count: 3 }],
    freeSlots: 10,
    reserveSlots: 2,
    packRefused: true
  });
  assert.equal(w4.blockedReason, 'pack_refused');
  assert.equal(w4.waves.length, 2);
  assert.equal(w4.waves[0].existing.length, 10);
  assert.equal(w4.waves[1].existing.length, 3);
  assert.equal(w4.waves[1].pack.length, 0);

  // 5. Tight bag (freeSlots=1) allows packing 1 at a time when no existing pack
  const w5 = planHkmpConsolidatedWaves({
    readyPacked: [],
    shards: [{ name: 'A', count: 2 }, { name: 'B', count: 3 }],
    freeSlots: 1,
    reserveSlots: 2
  });
  assert.equal(w5.blockedReason, '');
  assert.equal(w5.waves.length, 2);
  assert.equal(w5.waves[0].pack.length, 1);

  // 6. planHkmpPackBatches hard-caps at 10 even if caller passes 20
  const capped = planHkmpPackBatches({
    shards: Array.from({ length: 12 }, (_, i) => ({ name: `K${i}`, count: 1 })),
    existingPacked: Array.from({ length: 12 }, (_, i) => ({ uid: `u${i}`, name: `E${i}`, count: 1 })),
    freeSlots: 30,
    reserveSlots: 2,
    maxItemsPerMail: 20
  });
  assert.equal(capped.preSendMailBatches[0].length, 10);
  assert.equal(capped.preSendMailBatches[1].length, 2);
  assert.equal(capped.packBatches[0].length, 10);
  assert.equal(capped.packBatches[1].length, 2);
});
