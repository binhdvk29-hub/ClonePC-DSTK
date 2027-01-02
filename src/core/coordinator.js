import EventEmitter from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { BrowserPoolManager, findBrowserExecutable, isHeadlessShellPath } from '../cdp/browser-pool.js';
import { getHeadlessShellMeta, installChromeHeadlessShell } from '../cdp/browser-installer.js';
import { buildPreloadScript } from '../inject/stealth-loop.js';
import { buildLoginAndProbeScript, buildCleanLogoutScript, buildScanCharNameScript } from '../inject/login-step.js';
import { buildAutoPilotInjectScript, buildPushAutoConfigScript, SCRIPT_VER } from '../inject/autopilot-core.js';
import { buildCloneSendMailScript, buildMainClaimMailScript, pickHumanMailNote } from '../inject/transfer-mail-market.js';
import { MAX_ACCOUNTS_PER_IP, compactFarmPreset, normalizeSectInfo } from '../config/store.js';
import {
  AutoWarpManager,
  MAX_WARP_TUNNELS,
  buildEffectiveTopology,
  computeEffectiveMaxTabs,
  computeHardwareSpecRecommendation
} from './auto-warp.js';
import { Socks5BridgeManager } from './socks5-bridge.js';
import {
  BOSS_HK_DURATION_MIN,
  BOSS_HK_SLOTS_MIN,
  TOWER_SAMPLE_MS,
  TOWER_SLOW_COOLDOWN_MS,
  getTowerSampleMs,
  accountNeedsPhase1Daily,
  accountWantsTower,
  buildShiftPlan,
  canStartAccountOnIp,
  computeBossSpeedEvaluation,
  computeLevelEvaluation,
  computeTowerSpeedEvaluation,
  computeQueueOrderPreview,
  evaluateAccountFarmDone,
  hasIncompleteServerConfirmedDaily,
  getBossHkWindow,
  getVnClock,
  normalizeSlotId,
  selectBossHkWavePlan,
  selectNextAccountsForDynamicQueue,
  selectTowerSpeedSwapPlan
} from './shift-scheduler.js';

function probeTcpReachable(host, port, timeoutMs = 3500) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (res) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch {}
      resolve(res);
    };
    const socket = net.createConnection({ host, port: Number(port) });
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done({ ok: true }));
    socket.once('timeout', () => done({ ok: false, error: 'TCP timeout' }));
    socket.once('error', (err) => done({ ok: false, error: err?.code || err?.message || 'TCP error' }));
  });
}

export function computeGoldRebalanceNeed({
  goldVan = 0,
  knbBoughtToday = 0,
  knbDailyLimit = 1000,
  minKeepVan = 12000,
  targetTopupVan = 18000
} = {}) {
  const curGold = Math.max(0, Number(goldVan) || 0);
  const bought = Math.max(0, Math.floor(Number(knbBoughtToday) || 0));
  const limit = Math.max(1, Math.floor(Number(knbDailyLimit) || 1000));
  const knbRem = Math.max(0, limit - bought);
  const knbNeedVan = knbRem > 0 ? (knbRem * 10 + 2000) : 0;
  const effMin = Math.max(Math.max(1000, Number(minKeepVan) || 12000), Math.min(12000, knbNeedVan));
  const effTarget = Math.max(Math.max(effMin + 1000, Number(targetTopupVan) || 18000), knbNeedVan + 2000);
  return {
    needGold: curGold < effMin,
    knbRem,
    knbNeedVan,
    effMin,
    effTarget,
    shortfallVan: Math.max(0, effTarget - curGold)
  };
}

const GOLD_SET_SHARE_PRIORITY = [
  { id: 'an_bang', key: 'anbang', name: 'An Bang', kim: 50 },
  { id: 'hiep_cot', key: 'hiepcot', name: 'Hiệp Cốt', kim: 40 },
  { id: 'nhu_tinh', key: 'nhutinh', name: 'Nhu Tình', kim: 40 },
  { id: 'dong_sat', key: 'dongsat', name: 'Động Sát', kim: 35 },
  { id: 'dinh_quoc', key: 'dinhquoc', name: 'Định Quốc', kim: 30 },
  { id: 'thien_hoang', key: 'thienhoang', name: 'Thiên Hoàng', kim: 30 },
  { id: 'kim_phong', key: 'kimphong', name: 'Kim Phong', kim: 20 }
];

export function pickGoldSetShareTransfers(snapshots, {
  enabledSetIds = ['kim_phong', 'thien_hoang', 'dinh_quoc', 'dong_sat', 'hiep_cot', 'nhu_tinh', 'an_bang'],
  manual = false,
  now = Date.now(),
  sentAtMap = new Map(),
  cooldownMs = 15 * 60_000,
  maxTransfers = manual ? 10 : 3,
  mailGoldFee = 0
} = {}) {
  const list = Array.isArray(snapshots) ? snapshots : [];
  if (list.length < 2) return [];
  const allowed = new Set(Array.isArray(enabledSetIds) ? enabledSetIds.map((x) => String(x || '').trim()).filter(Boolean) : []);
  if (allowed.size === 0) return [];

  const accStates = list.map((s) => ({
    accountId: s.accountId,
    username: s.username || s.charName || s.accountId,
    charName: String(s.charName || '').trim(),
    role: s.role || 'CLONE',
    used: Math.max(0, Math.floor(Number(s.used) || 0)),
    daily: Math.max(1, Math.floor(Number(s.daily) || 10)),
    freeSlots: Math.max(0, Math.floor(Number(s.freeSlots) || 0)),
    transferInProgress: Boolean(s.transferInProgress),
    pieces: (Array.isArray(s.pieces) ? s.pieces : []).filter((p) => p && p.uid != null && p.pieceName && allowed.has(p.setId)).map((p) => ({ ...p }))
  }));

  // Discover canonical piece name lists per setId from what exists across accounts + totalPieces
  const pieceNamesBySet = new Map();
  const totalBySet = new Map();
  for (const a of accStates) {
    for (const p of a.pieces) {
      if (!pieceNamesBySet.has(p.setId)) pieceNamesBySet.set(p.setId, new Set());
      pieceNamesBySet.get(p.setId).add(p.pieceName);
      if (Number(p.totalPieces) > 0) {
        totalBySet.set(p.setId, Math.max(totalBySet.get(p.setId) || 0, Number(p.totalPieces)));
      }
    }
  }

  const usedUids = new Set();
  const plannedMoves = []; // { fromAccountId, toAccountId, toCharName, setId, setName, kim, uid, pieceName }

  const countOwnedDistinct = (acc, setId) => {
    const m = new Map();
    for (const p of acc.pieces) {
      if (p.setId !== setId || usedUids.has(`${acc.accountId}:${p.uid}`)) continue;
      if (!m.has(p.pieceName)) m.set(p.pieceName, []);
      m.get(p.pieceName).push(p);
    }
    return m;
  };

  for (const setDef of GOLD_SET_SHARE_PRIORITY) {
    if (!allowed.has(setDef.id)) continue;
    const allNames = [...(pieceNamesBySet.get(setDef.id) || [])];
    const reqTotal = totalBySet.get(setDef.id) || 0;
    if (reqTotal <= 0 || allNames.length < reqTotal) continue;

    // 1. Reserve already-complete sets on single accounts without mailing
    for (const acc of accStates) {
      while (acc.used < acc.daily) {
        const owned = countOwnedDistinct(acc, setDef.id);
        if (owned.size < reqTotal) break;
        for (const nm of allNames) {
          const arr = owned.get(nm);
          if (arr && arr.length > 0) usedUids.add(`${acc.accountId}:${arr[0].uid}`);
        }
        acc.used += 1;
      }
    }

    // 2. Iteratively assemble missing sets across accounts
    let safety = 20;
    while (safety-- > 0) {
      if (plannedMoves.length >= maxTransfers * 4) break;
      // Verify global supply still has >= 1 of each required piece
      const globalMap = new Map();
      for (const nm of allNames) globalMap.set(nm, []);
      for (const acc of accStates) {
        for (const p of acc.pieces) {
          if (p.setId !== setDef.id || usedUids.has(`${acc.accountId}:${p.uid}`)) continue;
          if (globalMap.has(p.pieceName)) globalMap.get(p.pieceName).push({ acc, p });
        }
      }
      if (allNames.some((nm) => (globalMap.get(nm) || []).length === 0)) break;

      // Pick best receiver (quota left, free slots, fewest missing, then most quota left, then MAIN)
      const candidates = [];
      for (const rec of accStates) {
        if (!rec.charName || rec.used >= rec.daily) continue;
        const owned = countOwnedDistinct(rec, setDef.id);
        const missing = allNames.filter((nm) => !owned.has(nm));
        if (missing.length === 0 || rec.freeSlots < missing.length + 2) continue;
        candidates.push({ rec, owned, missing });
      }
      if (candidates.length === 0) break;
      candidates.sort((a, b) => {
        if (a.missing.length !== b.missing.length) return a.missing.length - b.missing.length;
        const aRem = a.rec.daily - a.rec.used;
        const bRem = b.rec.daily - b.rec.used;
        if (aRem !== bRem) return bRem - aRem;
        return (b.rec.role === 'MAIN' ? 1 : 0) - (a.rec.role === 'MAIN' ? 1 : 0);
      });

      const chosen = candidates[0];
      const tempReserved = new Set();
      const picks = [];
      let possible = true;
      for (const nm of chosen.missing) {
        const donors = (globalMap.get(nm) || [])
          .filter(({ acc, p }) => {
            if (acc.accountId === chosen.rec.accountId) return false;
            if (acc.transferInProgress) return false;
            if (!manual && now - (sentAtMap.get(acc.accountId) || 0) < cooldownMs) return false;
            return !tempReserved.has(`${acc.accountId}:${p.uid}`);
          })
          .sort((a, b) => {
            const aDup = (countOwnedDistinct(a.acc, setDef.id).get(nm) || []).length >= 2 ? 1 : 0;
            const bDup = (countOwnedDistinct(b.acc, setDef.id).get(nm) || []).length >= 2 ? 1 : 0;
            if (aDup !== bDup) return bDup - aDup;
            const aCap = a.acc.used >= a.acc.daily ? 1 : 0;
            const bCap = b.acc.used >= b.acc.daily ? 1 : 0;
            if (aCap !== bCap) return bCap - aCap;
            return countOwnedDistinct(a.acc, setDef.id).size - countOwnedDistinct(b.acc, setDef.id).size;
          });
        if (donors.length === 0) {
          possible = false;
          break;
        }
        const best = donors[0];
        tempReserved.add(`${best.acc.accountId}:${best.p.uid}`);
        picks.push(best);
      }
      if (!possible) break;
      const feePerPiece = Math.max(0, Number(mailGoldFee) || 0);
      if (feePerPiece > 0 && picks.length * feePerPiece >= setDef.kim) break;

      // Reserve receiver's own pieces and donor pieces
      for (const nm of allNames) {
        const ownArr = chosen.owned.get(nm);
        if (ownArr && ownArr.length > 0) usedUids.add(`${chosen.rec.accountId}:${ownArr[0].uid}`);
      }
      for (const pk of picks) {
        usedUids.add(`${pk.acc.accountId}:${pk.p.uid}`);
        plannedMoves.push({
          fromAccountId: pk.acc.accountId,
          fromUsername: pk.acc.username,
          toAccountId: chosen.rec.accountId,
          toCharName: chosen.rec.charName,
          toUsername: chosen.rec.username,
          setId: setDef.id,
          setName: setDef.name,
          kim: setDef.kim,
          uid: pk.p.uid,
          pieceName: pk.p.pieceName
        });
        if (!manual) sentAtMap.set(pk.acc.accountId, now);
      }
      chosen.rec.freeSlots -= picks.length;
      chosen.rec.used += 1;
    }
  }

  // Group moves by (fromAccountId -> toAccountId), max 10 items per mail
  const grouped = new Map();
  for (const mv of plannedMoves) {
    const key = `${mv.fromAccountId}->${mv.toAccountId}`;
    if (!grouped.has(key)) {
      grouped.set(key, {
        fromAccountId: mv.fromAccountId,
        fromUsername: mv.fromUsername,
        toAccountId: mv.toAccountId,
        toCharName: mv.toCharName,
        toUsername: mv.toUsername,
        setId: mv.setId,
        setName: mv.setName,
        kim: mv.kim,
        itemUids: [],
        pieceNames: []
      });
    }
    const g = grouped.get(key);
    if (g.itemUids.length < 10) {
      g.itemUids.push(mv.uid);
      g.pieceNames.push(mv.pieceName);
    }
  }
  return [...grouped.values()].slice(0, maxTransfers);
}

export function pickHorseShareTransfers(snapshots, { manual = false, now = Date.now(), sentAtMap = new Map(), cooldownMs = 10 * 60_000, maxTransfers = manual ? 6 : 1 } = {}) {
  const list = Array.isArray(snapshots) ? snapshots : [];
  if (list.length < 2) return [];
  const state = list.map((s) => ({
    ...s,
    ownedSet: new Set(Array.isArray(s.owned) ? s.owned : []),
    sparesLeft: Array.isArray(s.spares) ? [...s.spares].sort((a, b) => (Number(b.tier) || 0) - (Number(a.tier) || 0)) : [],
    stableCount: Number(s.stableCount) || 0,
    stableCap: Number(s.stableCap) || 60
  }));
  const recipients = [...state]
    .filter((s) => s.charName && s.stableCount < s.stableCap)
    .sort((a, b) => {
      const aMain = a.role === 'MAIN' ? 1 : 0;
      const bMain = b.role === 'MAIN' ? 1 : 0;
      if (aMain !== bMain) return bMain - aMain;
      return a.ownedSet.size - b.ownedSet.size;
    });
  const transfers = [];
  const usedUids = new Set();
  for (const rec of recipients) {
    if (transfers.length >= maxTransfers) break;
    let best = null;
    for (const donor of state) {
      if (donor.accountId === rec.accountId) continue;
      if (donor.transferInProgress) continue;
      if (!manual && now - (sentAtMap.get(donor.accountId) || 0) < cooldownMs) continue;
      const candidate = donor.sparesLeft.find((h) => h && h.uid && !usedUids.has(h.uid) && h.species && !rec.ownedSet.has(h.species));
      if (!candidate) continue;
      if (!best || (Number(candidate.tier) || 0) > (Number(best.horse.tier) || 0)) {
        best = { donor, horse: candidate };
      }
    }
    if (!best) continue;
    usedUids.add(best.horse.uid);
    best.donor.sparesLeft = best.donor.sparesLeft.filter((h) => h.uid !== best.horse.uid);
    rec.ownedSet.add(best.horse.species);
    rec.stableCount += 1;
    transfers.push({
      donorId: best.donor.accountId,
      donorName: best.donor.username || best.donor.charName || best.donor.accountId,
      recipientId: rec.accountId,
      recipientName: rec.username || rec.charName || rec.accountId,
      toName: rec.charName,
      horse: best.horse
    });
    if (!manual) sentAtMap.set(best.donor.accountId, now);
  }
  return transfers;
}

export function pickExcessHorsesToSell(snapshots, { allEnabledCount = 0, sentUids = new Set() } = {}) {
  if (!Array.isArray(snapshots) || snapshots.length === 0 || snapshots.length < allEnabledCount) return [];
  const ownedSets = snapshots.map((s) => ({
    accountId: s.accountId,
    owned: new Set(Array.isArray(s.owned) ? s.owned : []),
    full: (Number(s.stableCount) || 0) >= (Number(s.stableCap) || 60)
  }));
  const sellPlan = [];
  for (const s of snapshots) {
    const uids = [];
    const names = [];
    for (const h of (Array.isArray(s.spares) ? s.spares : [])) {
      if (!h || !h.uid || !h.species || sentUids.has(h.uid)) continue;
      const everyoneHasOrFull = ownedSets.every((o) => o.full || o.owned.has(h.species));
      if (everyoneHasOrFull) {
        uids.push(h.uid);
        names.push(h.name || h.species);
      }
    }
    if (uids.length > 0) {
      sellPlan.push({ accountId: s.accountId, username: s.username || s.charName || s.accountId, uids, names });
    }
  }
  return sellPlan;
}

export const MAX_HKMP_ITEMS_PER_MAIL = 10;

export const HKMP_FACTION_SETS = [
  { faction: 'Thiếu Lâm phái', sets: [{ grp: 1, name: 'Mộng Long' }, { grp: 2, name: 'Phục Ma' }, { grp: 3, name: 'Tứ Không' }] },
  { faction: 'Thiên Vương Bang', sets: [{ grp: 4, name: 'Hám Thiên' }, { grp: 5, name: 'Kế Nghiệp' }, { grp: 6, name: 'Ngự Long' }] },
  { faction: 'Nga My phái', sets: [{ grp: 7, name: 'Vô Gian' }, { grp: 8, name: 'Vô Ma' }, { grp: 9, name: 'Vô Trần' }] },
  { faction: 'Thúy Yên môn', sets: [{ grp: 10, name: 'Tê Hoàng' }, { grp: 11, name: 'Bích Hải' }] },
  { faction: 'Ngũ Độc Giáo', sets: [{ grp: 12, name: 'U Lung' }, { grp: 13, name: 'Minh Ảo' }, { grp: 14, name: 'Chú Phược' }] },
  { faction: 'Đường Môn', sets: [{ grp: 15, name: 'Băng Hàn' }, { grp: 16, name: 'Thiên Quang' }, { grp: 17, name: 'Sâm Hoang' }, { grp: 18, name: 'Địa Phách' }] },
  { faction: 'Cái Bang', sets: [{ grp: 19, name: 'Đồng Cừu' }, { grp: 20, name: 'Địch Khái' }] },
  { faction: 'Thiên Nhẫn Giáo', sets: [{ grp: 21, name: 'Ma Sát' }, { grp: 22, name: 'Ma Hoàng' }, { grp: 23, name: 'Ma Thị' }] },
  { faction: 'Võ Đang phái', sets: [{ grp: 24, name: 'Lăng Nhạc' }, { grp: 25, name: 'Cập Phong' }] },
  { faction: 'Côn Lôn phái', sets: [{ grp: 26, name: 'Sương Tinh' }, { grp: 27, name: 'Lôi Khung' }, { grp: 28, name: 'Vụ Ảo' }] }
];

const HKMP_SET_PREFIX_GRPS = [
  ['mong long', 1], ['phuc ma', 2], ['tu khong', 3],
  ['ham thien', 4], ['ke nghiep', 5], ['tuc nghiep', 5], ['bon loi', 5], ['ngu long', 6], ['luong ngan', 6],
  ['vo gian', 7], ['vo ma', 8], ['vo yem', 8], ['tay tuong', 8], ['vo tran', 9],
  ['te hoang', 10], ['the hoang', 10], ['bich hai', 11],
  ['u lung', 12], ['o lung', 12], ['minh ao', 13], ['minh hoan', 13], ['chu phuoc', 14], ['chu phoc', 14],
  ['bang han', 15], ['thien quang', 16], ['thien ngoa', 16], ['hoa vu', 16], ['sam hoang', 17], ['phi tinh', 17], ['dia phach', 18],
  ['dong cuu', 19], ['dich khai', 20], ['luc ngoc', 20],
  ['ma sat', 21], ['u minh', 21], ['ma hoang', 22], ['ma thi', 23],
  ['lang nhac', 24], ['cap phong', 25], ['chan vu', 25],
  ['suong tinh', 26], ['thien nien', 26], ['loi khung', 27], ['vu ao', 28], ['vu hoan', 28]
];

function normHkmpFactionKey(name) {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function normHkmpBaseFactionKey(name) {
  return normHkmpFactionKey(name).replace(/\s+(phai|bang|giao|mon)$/, '').trim();
}

export function resolveHkmpSetGrp(item) {
  const g = Math.floor(Number(item?.grp) || 0);
  if (g >= 1 && g <= 28) return g;
  const nm = normHkmpFactionKey(typeof item === 'string' ? item : item?.name);
  if (!nm) return 0;
  for (const [prefix, grp] of HKMP_SET_PREFIX_GRPS) {
    if (nm.startsWith(prefix) || nm.includes(' ' + prefix + ' ')) return grp;
  }
  return 0;
}

export function matchesHkmpFilter(item, filter) {
  const fFac = normHkmpBaseFactionKey(filter?.faction || '');
  const fGrps = Array.isArray(filter?.grps)
    ? filter.grps.map((n) => Math.floor(Number(n) || 0)).filter((n) => n > 0)
    : [];
  if (!fFac && fGrps.length === 0) return true;
  if (!item) return false;
  const grp = resolveHkmpSetGrp(item);
  if (fGrps.length > 0) return grp > 0 && fGrps.includes(grp);
  const itemFac = normHkmpBaseFactionKey(item.faction || '');
  if (itemFac && (itemFac === fFac || itemFac.startsWith(fFac) || fFac.startsWith(itemFac))) return true;
  const entry = HKMP_FACTION_SETS.find((f) => normHkmpBaseFactionKey(f.faction) === fFac);
  if (entry && grp > 0 && entry.sets.some((s) => s.grp === grp)) return true;
  return false;
}

function mergeHkmpShardsByName(shards) {
  const merged = new Map();
  for (const s of (Array.isArray(shards) ? shards : [])) {
    if (!s || !s.name) continue;
    const nm = String(s.name).trim();
    const cnt = Math.max(0, Math.floor(Number(s.count) || 0));
    if (!nm || cnt <= 0) continue;
    const prev = merged.get(nm);
    if (prev) {
      prev.count += cnt;
      if (!prev.cost && Number(s.cost) > 0) prev.cost = Number(s.cost);
      if (!prev.faction && s.faction) prev.faction = String(s.faction);
      if (!prev.grp && Number(s.grp) > 0) prev.grp = Number(s.grp);
    } else {
      merged.set(nm, {
        name: nm,
        count: cnt,
        cost: Math.max(0, Number(s.cost) || 0),
        faction: String(s.faction || ''),
        grp: Number(s.grp) || 0
      });
    }
  }
  return Array.from(merged.values());
}

export function planHkmpConsolidatedWaves({
  readyPacked = [],
  shards = [],
  freeSlots = 0,
  reserveSlots = 2,
  maxItemsPerMail = MAX_HKMP_ITEMS_PER_MAIL,
  packRefused = false
} = {}) {
  const maxMail = Math.max(1, Math.min(MAX_HKMP_ITEMS_PER_MAIL, Math.floor(Number(maxItemsPerMail) || MAX_HKMP_ITEMS_PER_MAIL)));
  const reserve = Math.max(0, Math.floor(Number(reserveSlots) || 0));
  const packedQueue = (Array.isArray(readyPacked) ? readyPacked : [])
    .filter((p) => p && p.uid != null && (Number(p.count) || 0) > 0);
  const shardQueue = [];
  for (const s of mergeHkmpShardsByName(shards)) {
    let rem = s.count;
    while (rem > 0) {
      const take = Math.min(999, rem);
      shardQueue.push({ name: s.name, count: take, cost: s.cost, faction: s.faction, grp: s.grp });
      rem -= take;
    }
  }
  const waves = [];
  let curFree = Math.max(0, Math.floor(Number(freeSlots) || 0));
  let pi = 0;
  let si = 0;
  let blockedReason = '';
  while (pi < packedQueue.length || si < shardQueue.length) {
    const existing = packedQueue.slice(pi, pi + maxMail);
    pi += existing.length;
    const remCap = maxMail - existing.length;
    let pack = [];
    if (remCap > 0 && si < shardQueue.length) {
      if (packRefused) {
        blockedReason = 'pack_refused';
      } else {
        let canPack = Math.min(remCap, Math.max(0, curFree - reserve));
        if (canPack === 0 && existing.length === 0 && curFree >= 1) canPack = 1;
        if (canPack > 0) {
          pack = shardQueue.slice(si, si + canPack);
          si += pack.length;
        } else if (existing.length === 0) {
          blockedReason = 'bag_full';
        }
      }
    }
    if (existing.length === 0 && pack.length === 0) break;
    waves.push({ existing, pack });
    curFree = Math.max(0, curFree + existing.length);
  }
  return { waves, blockedReason };
}

export function resolveHkmpFactionTargets(accountSnapshots) {
  const snaps = Array.isArray(accountSnapshots) ? accountSnapshots : [];
  const targets = new Map();
  for (const s of snaps) {
    if (!s || !s.faction) continue;
    const key = normHkmpFactionKey(s.faction);
    if (!key) continue;
    const charName = String(s.charName || '').trim();
    if (!charName) continue;
    const cand = {
      accountId: s.accountId,
      username: s.username || '',
      charName,
      faction: String(s.faction).trim(),
      level: Number(s.level) || 0,
      role: s.role || 'CLONE',
      online: Boolean(s.online)
    };
    const prev = targets.get(key);
    if (!prev) {
      targets.set(key, cand);
      continue;
    }
    const better =
      cand.level > prev.level ||
      (cand.level === prev.level && cand.role === 'MAIN' && prev.role !== 'MAIN') ||
      (cand.level === prev.level && cand.role === prev.role && cand.online && !prev.online);
    if (better) targets.set(key, cand);
  }
  return targets;
}

export function scoreHkmpShardPriority({ count = 0, cost = 0, targetHave = 0, combinedTotal = 0 } = {}) {
  const c = Math.max(0, Number(cost) || 0);
  const th = Math.max(0, Number(targetHave) || 0);
  const ct = Math.max(th, Number(combinedTotal) || 0);
  const cnt = Math.max(0, Number(count) || 0);
  if (c > 0 && ct >= c && th < c) {
    // Tier 3: combining finishes a craftable item right now; smallest remaining gap first
    const gap = Math.max(1, c - th);
    return 3_000_000 + Math.max(0, 100_000 - gap * 1_000) + Math.min(999, Math.floor((ct / c) * 100)) + Math.min(99, cnt) / 100;
  }
  if (c > 0 && ct >= c && th >= c) {
    // Tier 2: target already has enough for 1 set; prioritize building the next set
    const nextPct = Math.min(99, Math.floor(((ct % c) / c) * 100));
    return 2_000_000 + nextPct * 1_000 + Math.min(999, cnt);
  }
  if (c > 0 && ct < c) {
    // Tier 1: approaching craftable; higher completion ratio first, then smaller remaining gap
    const pct = Math.min(999, Math.floor((ct / c) * 1000));
    const rem = Math.max(0, c - ct);
    return 1_000_000 + pct * 1_000 + Math.max(0, 999 - Math.min(999, rem)) + Math.min(99, cnt) / 100;
  }
  // Tier 0: unknown cost / loose shard
  return Math.min(999_999, cnt);
}

export function sortHkmpItemsByPriority(items, { combinedMap = new Map(), targetHaveMap = new Map() } = {}) {
  const list = Array.isArray(items) ? items.slice() : [];
  return list.sort((a, b) => {
    const nmA = String(a?.name || '').trim();
    const nmB = String(b?.name || '').trim();
    const infoA = combinedMap.get(nmA) || {};
    const infoB = combinedMap.get(nmB) || {};
    const sA = scoreHkmpShardPriority({
      count: Number(a?.count) || 0,
      cost: Math.max(Number(a?.cost) || 0, Number(infoA.cost) || 0),
      targetHave: targetHaveMap.get(nmA) || 0,
      combinedTotal: infoA.total || (Number(a?.count) || 0)
    });
    const sB = scoreHkmpShardPriority({
      count: Number(b?.count) || 0,
      cost: Math.max(Number(b?.cost) || 0, Number(infoB.cost) || 0),
      targetHave: targetHaveMap.get(nmB) || 0,
      combinedTotal: infoB.total || (Number(b?.count) || 0)
    });
    if (sB !== sA) return sB - sA;
    const cDiff = (Number(b?.count) || 0) - (Number(a?.count) || 0);
    if (cDiff !== 0) return cDiff;
    return nmA.localeCompare(nmB, 'vi');
  });
}

export function isServerMailLimitError(errStr) {
  const norm = normHkmpFactionKey(errStr);
  if (!norm) return false;
  const markers = [
    'toi da', '5 tai khoan', 'gioi han', 'hom nay', 'cap 90', 'level 90',
    'tu choi', 'refused', 'limit', 'quota', 'daily', 'qua luot', 'han che',
    'khong the gui', 'chua the gui', 'cansend', 'khong du cap', 'hop thu day',
    'hanh trang day', 'bag_full', 'mail_full', 'mail_rejected', 'recipient_limit'
  ];
  return markers.some((m) => norm.includes(m));
}

function isSenderMailLimitError(errStr) {
  const norm = normHkmpFactionKey(errStr);
  if (!norm) return false;
  return ['cap 90', 'level 90', 'khong du cap', 'chua the gui', 'cansend'].some((m) => norm.includes(m));
}

export function classifyHkmpBagPacks(snap, {
  mode = 'TO_MAIN',
  mainAccountId = '',
  mainCharName = '',
  factionTargetMap = new Map(),
  filter = null
} = {}) {
  const transferMode = String(mode || 'TO_MAIN').toUpperCase() === 'BY_FACTION' ? 'BY_FACTION' : 'TO_MAIN';
  const packed = Array.isArray(snap?.packed) ? snap.packed : [];
  const packRefused = String(snap?.packRefused || '');
  const toUnpackSelf = [];
  const toSendDirect = [];
  const toUnlockRepack = [];
  const blockedLocked = [];

  const pickTarget = (itemFaction) => {
    if (transferMode === 'BY_FACTION') {
      const fk = normHkmpFactionKey(itemFaction);
      const ft = fk ? factionTargetMap.get(fk) : null;
      if (ft) {
        if (ft.accountId === snap?.accountId) return null;
        return { accountId: ft.accountId, charName: ft.charName, label: `${ft.charName} (${ft.faction})` };
      }
    }
    if ((mainAccountId && snap?.accountId === mainAccountId) || snap?.role === 'MAIN') return null;
    if (!mainCharName) return null;
    return { accountId: mainAccountId || '', charName: mainCharName, label: mainCharName };
  };

  for (const p of packed) {
    if (!p || p.uid == null || (Number(p.count) || 0) <= 0) continue;
    if (!matchesHkmpFilter(p, filter)) continue;
    const target = pickTarget(p.faction);
    if (!target) {
      toUnpackSelf.push(p);
    } else if (!p.locked) {
      toSendDirect.push({ target, item: p });
    } else if (!packRefused) {
      toUnlockRepack.push({ target, item: p });
    } else {
      blockedLocked.push({ target, item: p, reason: packRefused });
    }
  }
  return { toUnpackSelf, toSendDirect, toUnlockRepack, blockedLocked };
}

export function aggregateHkmpShards(accountSnapshots, { now = Date.now() } = {}) {
  const snaps = Array.isArray(accountSnapshots) ? accountSnapshots : [];
  const mainSnap = snaps.find((s) => s && s.role === 'MAIN') || null;
  const mainMap = new Map();
  const cloneMap = new Map();
  const accounts = [];
  let mainShardsTotal = 0;
  let cloneShardsTotal = 0;
  let onlineCount = 0;

  for (const s of snaps) {
    if (!s) continue;
    const isOnline = Boolean(s.online);
    if (isOnline) onlineCount++;
    const rawList = Array.isArray(s.shards) ? s.shards : [];
    const packedList = Array.isArray(s.packed) ? s.packed : [];
    let rawTotal = 0;
    let packedTotal = 0;
    let packedLockedCount = 0;
    for (const r of rawList) rawTotal += Math.max(0, Math.floor(Number(r?.count) || 0));
    for (const p of packedList) {
      packedTotal += Math.max(0, Math.floor(Number(p?.count) || 0));
      if (p?.locked) packedLockedCount++;
    }

    accounts.push({
      accountId: s.accountId,
      username: s.username || '',
      charName: s.charName || '',
      role: s.role || 'CLONE',
      online: isOnline,
      faction: s.faction || '',
      rawTotal,
      packedTotal,
      packedPacksCount: packedList.length,
      packedLockedCount,
      freeSlots: Number.isFinite(Number(s.freeSlots)) ? Math.max(0, Math.floor(Number(s.freeSlots))) : 0,
      invUsed: Number.isFinite(Number(s.invUsed)) ? Math.max(0, Math.floor(Number(s.invUsed))) : 0,
      invMax: Number.isFinite(Number(s.invMax)) ? Math.max(0, Math.floor(Number(s.invMax))) : 60,
      packRefused: String(s.packRefused || '')
    });

    if (!isOnline) continue;
    const isMain = mainSnap ? s.accountId === mainSnap.accountId : s.role === 'MAIN';
    if (isMain) {
      for (const r of rawList) {
        const name = String(r?.name || '').trim();
        const cnt = Math.max(0, Math.floor(Number(r?.count) || 0));
        if (!name || cnt <= 0) continue;
        const cur = mainMap.get(name) || { name, faction: String(r.faction || ''), cost: Math.max(0, Number(r.cost) || 0), rawCount: 0, packedCount: 0 };
        if (!cur.faction && r.faction) cur.faction = String(r.faction);
        if (!cur.cost && r.cost) cur.cost = Math.max(0, Number(r.cost) || 0);
        cur.rawCount += cnt;
        mainMap.set(name, cur);
        mainShardsTotal += cnt;
      }
      for (const p of packedList) {
        const name = String(p?.name || '').trim();
        const cnt = Math.max(0, Math.floor(Number(p?.count) || 0));
        if (!name || cnt <= 0) continue;
        const cur = mainMap.get(name) || { name, faction: String(p.faction || ''), cost: Math.max(0, Number(p.cost) || 0), rawCount: 0, packedCount: 0 };
        if (!cur.faction && p.faction) cur.faction = String(p.faction);
        if (!cur.cost && p.cost) cur.cost = Math.max(0, Number(p.cost) || 0);
        cur.packedCount += cnt;
        mainMap.set(name, cur);
        mainShardsTotal += cnt;
      }
    } else {
      const perAcc = new Map();
      for (const r of rawList) {
        const name = String(r?.name || '').trim();
        const cnt = Math.max(0, Math.floor(Number(r?.count) || 0));
        if (!name || cnt <= 0) continue;
        const entry = perAcc.get(name) || { name, faction: String(r.faction || ''), cost: Math.max(0, Number(r.cost) || 0), rawCount: 0, packedCount: 0 };
        if (!entry.faction && r.faction) entry.faction = String(r.faction);
        if (!entry.cost && r.cost) entry.cost = Math.max(0, Number(r.cost) || 0);
        entry.rawCount += cnt;
        perAcc.set(name, entry);
      }
      for (const p of packedList) {
        const name = String(p?.name || '').trim();
        const cnt = Math.max(0, Math.floor(Number(p?.count) || 0));
        if (!name || cnt <= 0) continue;
        const entry = perAcc.get(name) || { name, faction: String(p.faction || ''), cost: Math.max(0, Number(p.cost) || 0), rawCount: 0, packedCount: 0 };
        if (!entry.faction && p.faction) entry.faction = String(p.faction);
        if (!entry.cost && p.cost) entry.cost = Math.max(0, Number(p.cost) || 0);
        entry.packedCount += cnt;
        perAcc.set(name, entry);
      }
      for (const [name, entry] of perAcc.entries()) {
        const total = entry.rawCount + entry.packedCount;
        if (total <= 0) continue;
        const cur = cloneMap.get(name) || { name, faction: entry.faction, cost: entry.cost, cloneTotal: 0, holders: [] };
        if (!cur.faction && entry.faction) cur.faction = entry.faction;
        if (!cur.cost && entry.cost) cur.cost = entry.cost;
        cur.cloneTotal += total;
        cur.holders.push({
          accountId: s.accountId,
          username: s.username || '',
          charName: s.charName || '',
          rawCount: entry.rawCount,
          packedCount: entry.packedCount,
          totalCount: total,
          packRefused: String(s.packRefused || '')
        });
        cloneMap.set(name, cur);
        cloneShardsTotal += total;
      }
    }
  }

  const mainShards = [];
  for (const m of mainMap.values()) {
    const totalCount = m.rawCount + m.packedCount;
    const cloneInfo = cloneMap.get(m.name);
    const cloneCount = cloneInfo ? cloneInfo.cloneTotal : 0;
    const combinedTotal = totalCount + cloneCount;
    const cost = Math.max(0, Number(m.cost) || 0);
    mainShards.push({
      name: m.name,
      faction: m.faction,
      cost,
      rawCount: m.rawCount,
      packedCount: m.packedCount,
      totalCount,
      craftable: cost > 0 && totalCount >= cost,
      craftableSets: cost > 0 ? Math.floor(totalCount / cost) : 0,
      cloneCount,
      combinedTotal,
      combinedCraftable: cost > 0 && combinedTotal >= cost
    });
  }
  mainShards.sort((a, b) => {
    if (a.craftable !== b.craftable) return a.craftable ? -1 : 1;
    const ra = a.cost > 0 ? a.totalCount / a.cost : 0;
    const rb = b.cost > 0 ? b.totalCount / b.cost : 0;
    if (rb !== ra) return rb - ra;
    if (b.totalCount !== a.totalCount) return b.totalCount - a.totalCount;
    return a.name.localeCompare(b.name, 'vi');
  });

  const cloneShards = [];
  for (const c of cloneMap.values()) {
    const m = mainMap.get(c.name);
    const mainTotal = m ? (m.rawCount + m.packedCount) : 0;
    const combinedTotal = mainTotal + c.cloneTotal;
    const cost = Math.max(0, Number(c.cost) || 0);
    cloneShards.push({
      name: c.name,
      faction: c.faction,
      cost,
      cloneTotal: c.cloneTotal,
      mainTotal,
      combinedTotal,
      combinedCraftable: cost > 0 && combinedTotal >= cost,
      holders: c.holders
    });
  }
  cloneShards.sort((a, b) => {
    if (a.combinedCraftable !== b.combinedCraftable) return a.combinedCraftable ? -1 : 1;
    if (b.cloneTotal !== a.cloneTotal) return b.cloneTotal - a.cloneTotal;
    return a.name.localeCompare(b.name, 'vi');
  });

  const allUniqueNames = new Set([...mainMap.keys(), ...cloneMap.keys()]);
  let combinedCraftableCount = 0;
  for (const nm of allUniqueNames) {
    const m = mainMap.get(nm);
    const c = cloneMap.get(nm);
    const cost = (m && m.cost) || (c && c.cost) || 0;
    const tot = (m ? m.rawCount + m.packedCount : 0) + (c ? c.cloneTotal : 0);
    if (cost > 0 && tot >= cost) combinedCraftableCount++;
  }

  const factionTargetMap = resolveHkmpFactionTargets(snaps);
  const factionRoutes = Array.from(factionTargetMap.values()).map((x) => ({
    faction: x.faction,
    targetAccountId: x.accountId,
    targetName: x.charName,
    targetLevel: x.level,
    targetOnline: x.online,
    targetRole: x.role
  }));

  return {
    ok: true,
    scannedAt: now,
    mainAccount: mainSnap ? {
      accountId: mainSnap.accountId,
      username: mainSnap.username || '',
      charName: mainSnap.charName || '',
      online: Boolean(mainSnap.online),
      faction: mainSnap.faction || ''
    } : null,
    factionRoutes,
    mainShards,
    cloneShards,
    accounts,
    totals: {
      mainShardsTotal,
      mainUniqueCount: mainShards.length,
      mainCraftableCount: mainShards.filter((x) => x.craftable).length,
      cloneShardsTotal,
      cloneUniqueCount: cloneShards.length,
      combinedShardsTotal: mainShardsTotal + cloneShardsTotal,
      combinedCraftableCount,
      onlineCount,
      totalCount: snaps.length
    }
  };
}

export function planHkmpPackBatches({ shards = [], existingPacked = [], freeSlots = 0, reserveSlots = 2, maxItemsPerMail = MAX_HKMP_ITEMS_PER_MAIL } = {}) {
  const maxMail = Math.max(1, Math.min(MAX_HKMP_ITEMS_PER_MAIL, Math.floor(Number(maxItemsPerMail) || MAX_HKMP_ITEMS_PER_MAIL)));
  const reserve = Math.max(0, Math.floor(Number(reserveSlots) || 0));
  const packedList = (Array.isArray(existingPacked) ? existingPacked : []).filter((p) => p && p.uid && (Number(p.count) || 0) > 0);
  const preSendMailBatches = [];
  for (let i = 0; i < packedList.length; i += maxMail) {
    preSendMailBatches.push(packedList.slice(i, i + maxMail));
  }

  const shardChunks = [];
  for (const s of (Array.isArray(shards) ? shards : [])) {
    if (!s || !s.name) continue;
    let rem = Math.max(0, Math.floor(Number(s.count) || 0));
    while (rem > 0) {
      const take = Math.min(999, rem);
      shardChunks.push({ name: String(s.name), count: take });
      rem -= take;
    }
  }

  const freeAfterPreSend = Math.max(0, Math.floor(Number(freeSlots) || 0)) + packedList.length;
  let packBatchSize = Math.min(maxMail, Math.max(0, freeAfterPreSend - reserve));
  if (packBatchSize === 0 && freeAfterPreSend >= 1) packBatchSize = 1;
  if (shardChunks.length > 0 && packBatchSize === 0) {
    return { blocked: true, reason: 'bag_full', preSendMailBatches, packBatches: [] };
  }

  const packBatches = [];
  for (let i = 0; i < shardChunks.length; i += packBatchSize) {
    packBatches.push(shardChunks.slice(i, i + packBatchSize));
  }
  return { blocked: false, reason: '', preSendMailBatches, packBatches };
}

export function filterAndSortMarketShardOrders(orders, {
  excludeGrps = [],
  minPricePerShard = 2000,
  claimedIds = new Map(),
  now = Date.now()
} = {}) {
  const exSet = new Set(Array.isArray(excludeGrps) ? excludeGrps.map((n) => Math.floor(Number(n) || 0)).filter((n) => n >= 1 && n <= 28) : []);
  const minUnit = Math.max(1, Number(minPricePerShard) || 2000);
  const out = [];
  for (const ord of (Array.isArray(orders) ? orders : [])) {
    if (!ord || !ord.id || !ord.name) continue;
    const id = Number(ord.id) || 0;
    const count = Math.max(1, Math.floor(Number(ord.count) || 0));
    const price = Math.max(0, Math.floor(Number(ord.price) || 0));
    if (id <= 0 || price <= 0) continue;
    const unitPrice = price / count;
    if (unitPrice < minUnit) continue;
    const exp = claimedIds instanceof Map ? (claimedIds.get(id) || 0) : 0;
    if (exp > now) continue;
    const grp = resolveHkmpSetGrp({ name: ord.name });
    if (grp <= 0 || exSet.has(grp)) continue;
    out.push({ ...ord, id, count, price, unitPrice, grp });
  }
  out.sort((a, b) => (b.unitPrice - a.unitPrice) || (b.price - a.price) || (a.id - b.id));
  return out;
}

export class Coordinator extends EventEmitter {
  constructor(store) {
    super();
    this.store = store;
    this.pool = new BrowserPoolManager({
      profilesDir: store.profilesDir,
      dataDir: store.dataDir,
      settingsGetter: () => store.getSettings(),
      maxTabsPerBrowser: 8
    });
    this.autoWarp = new AutoWarpManager({
      dataDir: store.dataDir,
      gameUrl: store.getSettings().gameUrl,
      onLog: (msg, level) => this._log(null, msg, level),
      onChange: () => this._emitState()
    });
    this.autoWarp.cleanupOrphanProcesses();
    this.socksBridge = new Socks5BridgeManager();

    this._cachedPoolMem = { totalPrivateMb: 0, totalWorkingSetMb: 0, processCount: 0 };
    this._installingShell = false;
    this._lastWarpHealthCheckAt = 0;
    this._lastGoldRebalanceAt = 0;
    this._goldRebalanceRecvAt = new Map();
    this._goldRebalanceSentAt = new Map();
    this._goldRebalanceBusy = false;
    this._lastGoldSetShareAt = 0;
    this._goldSetShareSentAt = new Map();
    this._goldSetShareBusy = false;
    this._lastHorseShareAt = 0;
    this._horseShareSentAt = new Map();
    this._horseShareBusy = false;
    this._hkmpShardReport = null;
    this._hkmpShardBusy = false;
    // Shared sequential lock so HKMP, Gold, Horse & HKC never run concurrently across tabs
    this._interAccountTransferBusy = false;

    // Runtime state per accountId
    this.workers = new Map();
    // Accounts manually stopped by user (won't auto-relogin until user clicks Chạy or Chạy tất cả)
    this.manualPausedIds = new Set();
    // Active shift index & metadata per proxyGroupId
    this.shiftState = new Map();
    this.logs = [];
    this.schedulerRunning = false;
    this.pendingMainMailSweep = false;
    this._lastBossSlotId = '';
    this._lastBossMode = '';
    this._completedBossSlotId = '';
    this._bossTimedOutSlotId = '';
    this._bossTimedOutIds = new Set();
    this._recordedMissSlotIds = new Set();
    this._bossKillStats = { date: '', slotId: '', slotDurationsSec: [], todayDurationsSec: [] };
    this._bossStepDebounceTimer = null;
    this._marketSellTimer = null;
    this._marketSellBusy = false;
    this._claimedMarketOrderIds = new Map();
    this._marketInvCache = new Map();
    this._marketPollCursor = 0;
    this.vuotAiState = {
      running: false,
      preparing: false,
      phase: 'idle',
      code: '',
      stage: 0,
      mode: '',
      pay: false,
      leaderId: '',
      memberIds: [],
      lastRefreshAt: 0,
      readyToStart: false,
      readyCount: 0,
      expectedCount: 0,
      missingCount: 0,
      readyNotifiedCode: '',
      stepText: '',
      snapshots: {},
      preflightIssues: [],
      startedAt: 0,
      completedAt: 0,
      lastError: ''
    };
    this._vuotAiMonitorTimer = null;
    this._vaLastAutoRejoinAt = new Map();
    this._vaLastActiveRecoverAt = new Map();
    this._vuotAiJoinErrors = new Map();
    this._towerSlowCooldownUntil = new Map();
    this._lastPhaseBanner = '';
    this._tickTimer = null;
    this._snapshotTimer = null;
    this._memTimer = null;
    this._loginQueuesByGroup = new Map();
    this._recipientLastMailAt = new Map();
    this._ipCooldownUntil = new Map();
    this._sharedDirectCapHint = null;
    this._lastKickAlertAt = new Map();
    this._launchGen = 0;
    this._visibleProcs = new Set();
    this._openingVisibleIds = new Set();
    this._tabCounter = 0;
  }

  _log(accountId, message, level = 'info') {
    const acc = accountId ? this.store.getAccount(accountId) : null;
    const tag = acc ? (acc.charName || acc.username) : 'HỆ THỐNG';
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      at: new Date().toISOString(),
      accountId: accountId || null,
      tag,
      level,
      message: String(message || '')
    };
    this.logs.push(entry);
    if (this.logs.length > 300) this.logs.shift();
    this.emit('log', entry);
  }

  _emitState() {
    this.emit('state', this.getDashboardSnapshot());
  }

  _getRuntime(accountId) {
    if (!this.workers.has(accountId)) {
      this.workers.set(accountId, {
        accountId,
        status: 'STOPPED', // STOPPED | STARTING | LOGGING_IN | RUNNING | PAUSED_VISIBLE | TRANSFERRING | ERROR
        phase: 'OFFLINE',
        error: '',
        charName: '',
        gold: 0,
        knb: 0,
        mapName: '',
        actionStatus: '',
        telemetry: {},
        heapMb: 0,
        startedAt: null,
        lastSeenAt: null,
        lastTelemetryAt: 0,
        lastTransferAt: null,
        nextTransferAt: 0,
        horseSummary: null,
        captainRelayHoldUntil: 0,
        lastMailClaimedAt: 0,
        keepAllDoneLoggedDate: '',
        lastAutoPushAt: 0,
        lastReloadAt: null,
        retryingSince: null,
        evalFailStreak: 0,
        cdpRecovering: false,
        lastCdpRecoverAt: 0,
        manualPaused: false,
        lastGcAt: Date.now(),
        loadingSince: null,
        lastLoadingAction: '',
        lastStuckReloadAt: 0,
        overHeapStrikes: 0,
        autoInstalled: false,
        launchGen: 0,
        mailSweepOnly: false,
        finishingOut: false,
        bossSlotStartedAt: 0,
        bossSlotTrackedId: '',
        bossSlotTimedId: '',
        dhbDoneSeenAt: 0,
        towerMeasureStartAt: 0,
        towerMeasureStartFloor: -1,
        towerLatestFloor: -1,
        towerAbsFloor: 0,
        towerStartFloorToday: -1,
        towerLastInTowerFloor: 0,
        towerClearedToday: 0,
        towerTrackDate: '',
        towerLiveFpm: -1,
        towerSampleReady: false,
        lastTowerMetricPersistAt: 0,
        lastMoiId: 0,
        multiSessionAlertedAt: 0,
        effectiveProxyGroupId: '',
        expPerHour: 0,
        goldPerMin: 0,
        progressSig: '',
        progressChangedAt: 0,
        stallSoftFixedAt: 0,
        lastStallReloadAt: 0,
        stallAlert: '',
        proxyFailStreak: 0,
        proxyDead: false,
        lastProxyErrAt: 0,
        page: null,
        closePage: null,
        tabIndex: 0
      });
    }
    return this.workers.get(accountId);
  }

  _getMergedPersistedProxyGroups() {
    return this.store.listProxyGroups().map((g) => {
      if (g.id === 'direct') {
        if (this._sharedDirectCapHint && Date.now() < this._sharedDirectCapHint.expiresAt) {
          const hintCap = Math.max(1, Math.min(g.maxOnline || MAX_ACCOUNTS_PER_IP, this._sharedDirectCapHint.cap));
          if (hintCap < (g.maxOnline || MAX_ACCOUNTS_PER_IP)) {
            return {
              ...g,
              maxOnline: hintCap,
              ipLimited: true,
              lastError: `IP dùng chung thiết bị khác (tạm chia sẻ ${hintCap}/${MAX_ACCOUNTS_PER_IP})`
            };
          }
        }
        return g;
      }
      if (g.type === 'proxy') return this.socksBridge.getEffectiveProxyGroup(g);
      if (g.type !== 'wireguard') return g;
      const info = this.autoWarp.getCustomTunnelInfo(g.id);
      if (!info || !info.alive) {
        return {
          ...g,
          proxyUrl: '',
          maxOnline: 0,
          baseMaxOnline: g.maxOnline || MAX_ACCOUNTS_PER_IP,
          ipLimited: false,
          lastError: info?.lastError || ''
        };
      }
      const baseMax = Math.min(g.maxOnline || MAX_ACCOUNTS_PER_IP, info.baseMaxOnline || MAX_ACCOUNTS_PER_IP);
      const dynCap = Math.min(baseMax, Number.isFinite(Number(info.maxOnline)) ? Number(info.maxOnline) : baseMax);
      return {
        ...g,
        proxyUrl: info.proxyUrl,
        exitIp: info.exitIp,
        colo: info.colo,
        name: `${g.name} (${info.exitIp})${dynCap < baseMax ? ` [IP chia sẻ: ${dynCap}/${baseMax}]` : ''}`,
        maxOnline: dynCap,
        baseMaxOnline: baseMax,
        ipLimited: dynCap < baseMax,
        lastError: ''
      };
    });
  }

  _getEffectiveTopology() {
    const accounts = this.store.listAccounts();
    const proxyGroups = this._getMergedPersistedProxyGroups();
    const activeWarpGroups = this.autoWarp.getActiveProxyGroups();
    const settings = this.store.getSettings();
    const runningEffectiveGroupById = new Map();
    for (const [id, rt] of this.workers.entries()) {
      if (rt && rt.effectiveProxyGroupId && ['STARTING', 'LOGGING_IN', 'RUNNING', 'TRANSFERRING', 'PAUSED_VISIBLE'].includes(rt.status)) {
        runningEffectiveGroupById.set(id, rt.effectiveProxyGroupId);
      }
    }
    return buildEffectiveTopology({
      accounts,
      proxyGroups,
      activeWarpGroups,
      runningEffectiveGroupById,
      settings
    });
  }

  _getEffectiveSettings(settings = this.store.getSettings()) {
    const mergedPersisted = this._getMergedPersistedProxyGroups();
    const accounts = this.store.listAccounts();
    const assignedCountByGroup = new Map();
    for (const a of accounts) {
      if (!a.enabled) continue;
      const pid = String(a.proxyGroupId || 'direct').trim() || 'direct';
      assignedCountByGroup.set(pid, (assignedCountByGroup.get(pid) || 0) + 1);
    }

    const maxPerIp = Math.max(1, Math.min(MAX_ACCOUNTS_PER_IP, Number(settings.maxAccountsPerIp) || MAX_ACCOUNTS_PER_IP));
    const persistedExtraSlots = mergedPersisted
      .filter((g) => g.id !== 'direct' && Boolean(g.proxyUrl))
      .reduce((sum, g) => {
        const cap = Math.min(maxPerIp, Math.max(0, Number(g.maxOnline) || 0));
        if (cap <= 0) return sum;
        const assigned = assignedCountByGroup.get(g.id) || 0;
        const usesAutoPool = (g.type === 'wireguard' && g.autoPool !== false) || g.autoPool === true;
        if (usesAutoPool) return sum + cap;
        return assigned > 0 ? sum + Math.min(cap, assigned) : sum;
      }, 0);

    const warpExtraSlots = settings.autoWarpEnabled === true
      ? this.autoWarp.getActiveProxyGroups().reduce((sum, g) => sum + Math.min(maxPerIp, Math.max(0, Number(g.maxOnline) || 0)), 0)
      : 0;

    const extraSlots = persistedExtraSlots + warpExtraSlots;
    const cpuThreads = os.cpus()?.length || 4;
    const effectiveMaxTabs = computeEffectiveMaxTabs({
      settings,
      activeWarpCount: this.autoWarp.getActiveProxyGroups().length,
      extraSlots,
      cpuThreads
    });
    if (effectiveMaxTabs === settings.maxConcurrentTabs) return settings;
    return { ...settings, maxConcurrentTabs: effectiveMaxTabs };
  }

  _ensureAutoWarpAsync() {
    if (this._autoWarpSyncInFlight) return;
    const settings = this.store.getSettings();
    const accounts = this.store.listAccounts();
    const rawProxyGroups = this.store.listProxyGroups();
    const persistedIds = new Set(rawProxyGroups.map((g) => g.id));
    const maxPerIp = Math.max(1, Math.min(MAX_ACCOUNTS_PER_IP, Number(settings.maxAccountsPerIp) || MAX_ACCOUNTS_PER_IP));
    const wgGroups = this.schedulerRunning
      ? rawProxyGroups.filter((g) => g.type === 'wireguard' && g.wgConfig)
      : [];

    const directEnabledCount = accounts.filter((a) => {
      if (!a.enabled) return false;
      const pid = String(a.proxyGroupId || 'direct').trim() || 'direct';
      return pid === 'direct' || !persistedIds.has(pid);
    }).length;

    const customActiveCount = this.autoWarp.customTunnels.size;
    const customChanged = wgGroups.length !== customActiveCount || wgGroups.some((g) => {
      const cur = this.autoWarp.customTunnels.get(g.id);
      return !cur || cur.configSig !== JSON.stringify(g.wgConfig);
    });

    const wgAutoSlots = wgGroups
      .filter((g) => g.autoPool !== false)
      .reduce((sum, g) => {
        const info = this.autoWarp.getCustomTunnelInfo(g.id);
        const cap = info?.alive ? Number(info.maxOnline) : (this.autoWarp.customErrors.has(g.id) ? 0 : Math.min(maxPerIp, Number(g.maxOnline) || maxPerIp));
        return sum + Math.max(0, Number.isFinite(cap) ? cap : 0);
      }, 0);

    let neededCount = 0;
    const uncoveredDirect = Math.max(0, directEnabledCount - maxPerIp - wgAutoSlots);
    if (this.schedulerRunning && settings.autoWarpEnabled === true && uncoveredDirect > 0) {
      const capTunnels = Math.max(1, Math.min(MAX_WARP_TUNNELS, Number(settings.autoWarpMaxTunnels) || 1));
      neededCount = Math.min(capTunnels, Math.ceil(uncoveredDirect / maxPerIp));
    }

    const activeCount = this.autoWarp.getActiveProxyGroups().length;
    const skipWarp = neededCount > 0 && this.autoWarp.state === 'FALLBACK' && this.autoWarp.lastError;
    const warpChanged = !skipWarp && neededCount !== activeCount;
    if (!customChanged && !warpChanged) return;

    this._autoWarpSyncInFlight = true;
    Promise.resolve()
      .then(async () => {
        await this.socksBridge.syncAll(rawProxyGroups);
        if (customChanged) {
          await this.autoWarp.ensureCustomWireGuardTunnels(wgGroups, { gameUrl: settings.gameUrl });
        }
        let nextWarpGroups = this.autoWarp.getActiveProxyGroups();
        if (warpChanged) {
          nextWarpGroups = await this.autoWarp.ensureTunnels({ neededCount, gameUrl: settings.gameUrl });
        }
        if (this.schedulerRunning && (nextWarpGroups.length > activeCount || this.autoWarp.customTunnels.size > customActiveCount)) {
          this._runSchedulerStep().catch(() => {});
        }
      })
      .catch(() => {})
      .finally(() => {
        this._autoWarpSyncInFlight = false;
      });
  }

  getRunningAccountsList() {
    const out = [];
    const { accounts } = this._getEffectiveTopology();
    for (const acc of accounts) {
      const rt = this.workers.get(acc.id);
      if (rt && ['STARTING', 'LOGGING_IN', 'RUNNING', 'TRANSFERRING', 'PAUSED_VISIBLE'].includes(rt.status)) {
        out.push(rt.effectiveProxyGroupId ? { ...acc, proxyGroupId: rt.effectiveProxyGroupId } : acc);
      }
    }
    return out;
  }

  _enqueueStaggered(fn, groupKey = 'direct') {
    const key = String(groupKey || 'direct');
    const stNow = this.store.getSettings();
    const baseDelay = stNow.staggerLoginMs || 4500;
    const delayMs = stNow.humanMode
      ? Math.max(1200, Math.round(baseDelay * (0.75 + Math.random() * 0.6)))
      : baseDelay;
    const prev = this._loginQueuesByGroup.get(key) || Promise.resolve();
    const next = prev.then(async () => {
      try {
        return await fn();
      } finally {
        await new Promise((r) => setTimeout(r, delayMs));
      }
    });
    const tail = next.catch(() => {});
    this._loginQueuesByGroup.set(key, tail);
    tail.then(() => {
      if (this._loginQueuesByGroup.get(key) === tail) {
        this._loginQueuesByGroup.delete(key);
      }
    });
    return next;
  }

  _normCharName(s) {
    return String(s || '')
      .trim()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[đĐ]/g, 'd')
      .toLowerCase()
      .replace(/\s+/g, ' ');
  }

  _isProxyCaptain(acc) {
    if (!acc || !acc.id) return null;
    const groups = this.store.listProxyGroups();
    return groups.find((g) => g.captainAccountId && g.captainAccountId === acc.id) || null;
  }

  _resolveTargetMainCharName(acc) {
    if (!acc) return '';
    const selfName = acc.charName || this.workers.get(acc.id)?.charName || '';
    const captainOf = this._isProxyCaptain(acc);
    if (acc.role === 'MAIN') {
      const target = String(acc.transferConfig?.targetMainCharName || '').trim();
      if (!target) return '';
      if (selfName && this._normCharName(target) === this._normCharName(selfName)) {
        return '';
      }
      return target;
    }
    const accounts = this.store.listAccounts();
    if (!captainOf && acc.transferConfig?.routeMode === 'PROXY_CAPTAIN') {
      const effGroupId = this.workers.get(acc.id)?.effectiveProxyGroupId || acc.proxyGroupId || 'direct';
      const pg = this.store.listProxyGroups().find((g) => g.id === effGroupId) || null;
      if (pg && pg.captainAccountId && pg.captainAccountId !== acc.id) {
        const capAcc = accounts.find((a) => a.id === pg.captainAccountId);
        const capName = capAcc ? (capAcc.charName || this.workers.get(capAcc.id)?.charName || '') : '';
        if (capName && (!selfName || this._normCharName(capName) !== this._normCharName(selfName))) {
          return capName;
        }
      }
    }
    if (acc.transferConfig?.targetMainCharName) {
      const explicit = String(acc.transferConfig.targetMainCharName).trim();
      if (selfName && this._normCharName(explicit) === this._normCharName(selfName)) return '';
      return explicit;
    }
    if (acc.mainAccountId) {
      const m = accounts.find((a) => a.id === acc.mainAccountId);
      const mName = m ? (m.charName || this.workers.get(m.id)?.charName || '') : '';
      if (mName && (!selfName || this._normCharName(mName) !== this._normCharName(selfName))) return mName;
    }
    const firstMain = accounts.find((a) => a.role === 'MAIN');
    if (firstMain) {
      const fmName = firstMain.charName || this.workers.get(firstMain.id)?.charName || '';
      if (fmName && (!selfName || this._normCharName(fmName) !== this._normCharName(selfName))) return fmName;
    }
    return '';
  }

  async startAccount(accountId, { bypassStagger = false, maxTabsOverride = null, mailSweepOnly = false } = {}) {
    const topoInit = this._getEffectiveTopology();
    const acc = topoInit.accounts.find((a) => a.id === accountId);
    if (!acc) throw new Error('Không tìm thấy tài khoản');

    const rt = this._getRuntime(accountId);
    rt.manualPaused = false;
    this.manualPausedIds.delete(accountId);
    this._ipCooldownUntil.delete(accountId);
    rt.evalFailStreak = 0;
    rt.ipFullStreak = 0;
    rt.kickRecoverStreak = 0;
    rt._polling = false;
    rt.retryingSince = null;
    rt.lastTelemetryAt = 0;
    if (['STARTING', 'LOGGING_IN', 'RUNNING', 'TRANSFERRING'].includes(rt.status)) {
      return rt;
    }

    const baseSettings = this.store.getSettings();
    const effSettingsInit = this._getEffectiveSettings(baseSettings);
    const guard = canStartAccountOnIp({
      targetAccount: acc,
      runningAccounts: this.getRunningAccountsList(),
      proxyGroups: topoInit.proxyGroups,
      settings: effSettingsInit
    });
    if (!guard.allowed) {
      rt.status = 'ERROR';
      rt.error = guard.reason;
      this._log(accountId, guard.reason, 'warn');
      this._emitState();
      throw new Error(guard.reason);
    }

    const maxTabs = maxTabsOverride !== null
      ? Number(maxTabsOverride)
      : Number(effSettingsInit.maxConcurrentTabs || 0);
    if (maxTabs > 0) {
      const activeOthers = this.getRunningAccountsList().filter((a) => a.id !== accountId);
      if (activeOthers.length >= maxTabs) {
        const msg = `Đã đạt giới hạn tiết kiệm RAM (${maxTabs} tab đồng thời). Tăng trong Cài Đặt PC nếu muốn.`;
        rt.status = 'ERROR';
        rt.error = msg;
        this._log(accountId, msg, 'warn');
        this._emitState();
        throw new Error(msg);
      }
    }

    this._ensureLoops();

    const globalGen = this._launchGen;
    const accGen = (rt.launchGen || 0) + 1;
    rt.launchGen = accGen;
    rt.status = 'STARTING';
    rt.phase = 'QUEUED';
    rt.error = '';
    rt.effectiveProxyGroupId = acc.proxyGroupId || 'direct';
    rt.finishingOut = false;
    rt.mailSweepOnly = Boolean(mailSweepOnly);
    rt.dhbDoneSeenAt = 0;
    rt.bossSlotStartedAt = 0;
    rt.bossSlotTrackedId = '';
    rt.towerMeasureStartAt = 0;
    rt.towerMeasureStartFloor = -1;
    rt.towerLatestFloor = -1;
    rt.towerAbsFloor = 0;
    rt.towerStartFloorToday = -1;
    rt.towerLastInTowerFloor = 0;
    rt.towerClearedToday = 0;
    rt.towerTrackDate = '';
    rt.towerLiveFpm = -1;
    rt.towerSampleReady = false;
    rt.lastTowerMetricPersistAt = 0;
    this._emitState();

    const launchFn = async () => {
      const origAcc = this.store.getAccount(accountId);
      const origProxyId = String(origAcc?.proxyGroupId || 'direct').trim() || 'direct';
      const topoNow = this._getEffectiveTopology();
      const freshAcc = topoNow.accounts.find((a) => a.id === accountId);
      if (!freshAcc) return;
      const runtime = this._getRuntime(accountId);
      if (this._launchGen !== globalGen || runtime.launchGen !== accGen || runtime.status !== 'STARTING') {
        return;
      }
      if (origProxyId !== 'direct') {
        const persistedPg = this.store.listProxyGroups().find((g) => g.id === origProxyId);
        if (!persistedPg || (!persistedPg.proxyUrl && !persistedPg.wgConfig) || freshAcc.proxyGroupId === 'direct') {
          runtime.status = 'ERROR';
          runtime.phase = 'OFFLINE';
          runtime.proxyDead = true;
          runtime.effectiveProxyGroupId = '';
          runtime.error = `🚫 Proxy "${persistedPg?.name || origProxyId}" không tồn tại/chưa sẵn sàng — chặn mở để không rơi IP gốc`;
          this._log(accountId, runtime.error, 'error');
          this._emitState();
          return;
        }
      }

      const rawSettingsNow = this.store.getSettings();
      const effSettingsNow = this._getEffectiveSettings(rawSettingsNow);
      const maxTabsNow = maxTabsOverride !== null
        ? Number(maxTabsOverride)
        : Number(effSettingsNow.maxConcurrentTabs || 0);

      const reGuard = canStartAccountOnIp({
        targetAccount: freshAcc,
        runningAccounts: this.getRunningAccountsList().filter((a) => a.id !== accountId),
        proxyGroups: topoNow.proxyGroups,
        settings: effSettingsNow
      });
      if (!reGuard.allowed) {
        runtime.status = 'STOPPED';
        runtime.phase = 'OFFLINE';
        runtime.effectiveProxyGroupId = '';
        this._emitState();
        return;
      }
      if (maxTabsNow > 0) {
        const activeOthersNow = this.getRunningAccountsList().filter((a) => a.id !== accountId);
        if (activeOthersNow.length >= maxTabsNow) {
          runtime.status = 'STOPPED';
          runtime.phase = 'OFFLINE';
          runtime.effectiveProxyGroupId = '';
          this._emitState();
          return;
        }
      }

      runtime.effectiveProxyGroupId = freshAcc.proxyGroupId || 'direct';

      if (runtime.closePage) {
        try { await runtime.closePage(); } catch {}
        runtime.page = null;
        runtime.closePage = null;
      }

      runtime.phase = 'LAUNCHING_TAB';
      runtime.error = '';
      runtime.startedAt = Date.now();
      runtime.lastReloadAt = Date.now();
      runtime.loadingSince = Date.now();
      runtime.lastStuckReloadAt = 0;
      runtime.autoInstalled = false;
      runtime.progressSig = '';
      runtime.progressChangedAt = 0;
      runtime.stallSoftFixedAt = 0;
      runtime.stallAlert = '';
      runtime.proxyFailStreak = 0;
      runtime.proxyDead = false;
      runtime.lastProxyErrAt = 0;
      runtime.tabIndex = this._tabCounter++;
      this._emitState();

      try {
        const settings = rawSettingsNow;
        const wantProxyId = String(freshAcc.proxyGroupId || 'direct').trim() || 'direct';
        const rawPersistedGroup = this.store.listProxyGroups().find((g) => g.id === wantProxyId);
        if (rawPersistedGroup?.type === 'proxy') {
          await this.socksBridge.ensureBridge(rawPersistedGroup);
        }
        const proxyGroup = (rawPersistedGroup?.type === 'proxy'
          ? this.socksBridge.getEffectiveProxyGroup(rawPersistedGroup)
          : topoNow.proxyGroups.find((g) => g.id === wantProxyId)) || null;
        if (wantProxyId !== 'direct' && (!proxyGroup || !proxyGroup.proxyUrl)) {
          runtime.status = 'ERROR';
          runtime.phase = 'OFFLINE';
          runtime.proxyDead = true;
          runtime.effectiveProxyGroupId = '';
          runtime.error = `🚫 Proxy "${rawPersistedGroup?.name || wantProxyId}" chưa sẵn sàng — chặn mở để không rơi IP gốc`;
          this._log(accountId, runtime.error, 'error');
          this._emitState();
          return;
        }
        if (wantProxyId !== 'direct' && proxyGroup?.proxyUrl) {
          const probeTarget = (rawPersistedGroup?.type === 'proxy' && rawPersistedGroup?.proxyUrl)
            ? rawPersistedGroup.proxyUrl
            : proxyGroup.proxyUrl;
          let probeErr = '';
          try {
            const u = new URL(probeTarget);
            const portNum = Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
            const probeRes = await probeTcpReachable(u.hostname, portNum, 3500);
            if (!probeRes.ok) probeErr = probeRes.error || 'TCP unreachable';
          } catch (e) {
            probeErr = e?.message || 'Invalid proxy URL';
          }
          if (probeErr) {
            runtime.status = 'ERROR';
            runtime.phase = 'OFFLINE';
            runtime.proxyDead = true;
            runtime.effectiveProxyGroupId = '';
            runtime.error = `🚫 Proxy không kết nối được (${proxyGroup.name || wantProxyId}): ${probeErr} — đã chặn để không rơi IP gốc`;
            this._log(accountId, `[${freshAcc.username}] ${runtime.error}`, 'error');
            this._emitState();
            return;
          }
        }
        const snapshot = this.store.loadSessionSnapshot(accountId);

        const preload = buildPreloadScript({
          tabIndex: runtime.tabIndex,
          accountId,
          fpsHeadlessMs: settings.fpsHeadlessMs,
          disableCanvasRender: settings.disableCanvasRender,
          deviceIdSeed: settings.deviceIdSeed,
          sessionSnapshot: snapshot
        });

        const handleProxyNetErr = (errText, resType = '') => {
          if (wantProxyId === 'direct' || runtime.status === 'STOPPED' || runtime.status === 'PAUSED_VISIBLE') return;
          const nowErr = Date.now();
          const isAuthErr = /ERR_PROXY_AUTH/i.test(String(errText || ''));
          const isMainDoc = resType === 'Document';
          if (!isAuthErr && runtime.lastProxyErrAt > 0 && nowErr - runtime.lastProxyErrAt > 60_000) {
            runtime.proxyFailStreak = 0;
          }
          if (!isAuthErr && !isMainDoc && nowErr - (runtime.lastProxyErrAt || 0) < 3000) return;
          runtime.lastProxyErrAt = nowErr;
          runtime.proxyFailStreak = (runtime.proxyFailStreak || 0) + (isAuthErr ? 3 : 1);
          if (!isAuthErr && isMainDoc && runtime.proxyFailStreak === 1) {
            this._log(accountId, `⚠️ [${freshAcc.username}] Lỗi proxy main-frame (${errText}) — thử lại 1 nhịp...`, 'warn');
            setTimeout(() => {
              if (runtime.page && !['STOPPED', 'PAUSED_VISIBLE', 'ERROR'].includes(runtime.status)) {
                runtime.page.send('Page.navigate', { url: settings.gameUrl || 'https://volamidle.vn/' }).catch(() => {});
              }
            }, 2500);
            return;
          }
          if (runtime.proxyFailStreak >= (isMainDoc ? 2 : 3)) {
            const pgName = proxyGroup?.name || wantProxyId;
            const errMsg = `🚫 Proxy lỗi (${pgName}): ${errText} — đã dừng để không rơi IP gốc`;
            runtime.proxyDead = true;
            runtime.error = errMsg;
            this._log(accountId, `[${freshAcc.username}] ${errMsg}`, 'error');
            this.stopAccount(accountId, { gracefulLogout: false }).then(() => {
              runtime.status = 'ERROR';
              runtime.proxyDead = true;
              runtime.error = errMsg;
              this._emitState();
            }).catch(() => {});
          }
        };

        const { page, closePage } = await this.pool.createIsolatedPage({
          accountId,
          proxyGroup,
          preloadScript: preload,
          blockHeavyAssets: settings.blockHeavyAssets !== false,
          onBridgeMessage: (raw) => this._handlePageBridge(accountId, raw),
          onNetworkError: handleProxyNetErr
        });

        if (this._launchGen !== globalGen || runtime.launchGen !== accGen || runtime.status !== 'STARTING') {
          await closePage().catch(() => {});
          return;
        }

        runtime.page = page;
        runtime.closePage = closePage;
        runtime.browserPid = page.browserPid || 0;
        runtime.status = 'LOGGING_IN';
        runtime.phase = 'NAVIGATING';

        page.onCdp('Inspector.detached', () => {
          if (runtime.status !== 'STOPPED' && runtime.status !== 'PAUSED_VISIBLE') {
            const wasActiveRun = ['LOGGING_IN', 'RUNNING', 'STARTING'].includes(runtime.status);
            runtime.status = 'ERROR';
            runtime.error = 'Tab bị đóng đột ngột';
            runtime.page = null;
            runtime.closePage = null;
            this._emitState();
            if (wasActiveRun && !runtime.manualPaused && !runtime.finishingOut && !runtime.cdpRecovering) {
              runtime.cdpRecovering = true;
              this._log(accountId, `⚠️ [${freshAcc.username}] Cửa sổ tab bị đóng/treo đột ngột -> tự mở lại sau 1.5s`, 'warn');
              setTimeout(() => {
                runtime.cdpRecovering = false;
                if (!this.manualPausedIds.has(accountId) && runtime.status !== 'PAUSED_VISIBLE' && runtime.status !== 'STOPPED') {
                  this.startAccount(accountId, { bypassStagger: true }).catch(() => {});
                }
              }, 1500);
            }
          }
        });

        const navRes = await page.send('Page.navigate', { url: settings.gameUrl || 'https://volamidle.vn/' });
        if (navRes?.errorText && /ERR_PROXY_|ERR_TUNNEL_CONNECTION_FAILED|ERR_SOCKS_CONNECTION_FAILED/i.test(String(navRes.errorText))) {
          handleProxyNetErr(navRes.errorText, 'Document');
        }
        this._log(accountId, `Đã mở tab siêu nhẹ (${proxyGroup?.name || 'direct'})`);
        this._emitState();
      } catch (err) {
        const isProxyErr = /ERR_PROXY_|ERR_TUNNEL_CONNECTION_FAILED|ERR_SOCKS_CONNECTION_FAILED/i.test(String(err.message || ''));
        runtime.status = 'ERROR';
        runtime.proxyDead = isProxyErr || Boolean(runtime.proxyDead);
        runtime.error = isProxyErr
          ? `🚫 Proxy lỗi: ${err.message} — đã dừng để không rơi IP gốc`
          : err.message;
        runtime.effectiveProxyGroupId = '';
        this._log(accountId, `Lỗi khởi chạy: ${runtime.error}`, 'error');
        this._emitState();
      }
    };

    if (bypassStagger) return launchFn();
    return this._enqueueStaggered(launchFn, acc.proxyGroupId || 'direct');
  }

  async reloadAccount(accountId) {
    const acc = this.store.getAccount(accountId);
    if (!acc) throw new Error('Không tìm thấy tài khoản');
    const rt = this._getRuntime(accountId);
    if (rt.status === 'PAUSED_VISIBLE' && rt.visibleHandle) {
      await rt.visibleHandle.evaluate('location.reload()', false, 5000).catch(() => {});
      this._log(accountId, `🔄 Đã tải lại cửa sổ Xem [${acc.charName || acc.username}]`);
      this._emitState();
      return { ok: true, mode: 'visible' };
    }
    if (rt.page && ['RUNNING', 'LOGGING_IN', 'TRANSFERRING'].includes(rt.status)) {
      rt.autoInstalled = false;
      rt.loadingSince = Date.now();
      rt.lastReloadAt = Date.now();
      await rt.page.send('Page.reload', { ignoreCache: false }).catch(() => {});
      this._log(accountId, `🔄 Đã tải lại tab [${acc.charName || acc.username}] theo yêu cầu`);
      this._emitState();
      return { ok: true, mode: 'headless' };
    }
    await this.startAccount(accountId, { bypassStagger: true });
    return { ok: true, mode: 'start' };
  }

  async stopAccount(accountId, { gracefulLogout = false, allowUyThac = true, manualPause = false, preserveVisiblePaused = false } = {}) {
    const rt = this._getRuntime(accountId);
    const acc = this.store.getAccount(accountId);
    if (manualPause) {
      rt.manualPaused = true;
      this.manualPausedIds.add(accountId);
    }
    this._flushRunMeter(accountId, rt, getVnClock().vnDate, true);
    rt.launchGen = (rt.launchGen || 0) + 1;
    let uyThacStarted = false;
    if (rt.page) {
      try {
        await rt.page.evaluate("window.__pcQueryGame ? window.__pcQueryGame('luu', null, 3500) : null", true, 8000).catch(() => null);
        await rt.page.evaluate("(async () => { try { if (window.localGameStorage && typeof window.localGameStorage.flush === 'function') await Promise.race([window.localGameStorage.flush(), new Promise(r => setTimeout(r, 3500))]); } catch {} return true; })()", true, 5000).catch(() => null);
        const snap = await rt.page.evaluate('window.__pcSnapshotStorage ? window.__pcSnapshotStorage() : null', true, 8000);
        if (snap) this.store.saveSessionSnapshot(accountId, snap);
      } catch {}

      if (gracefulLogout) {
        try {
          const enableUyThac = Boolean(allowUyThac && acc?.autoConfig?.uyThacWhenOut === true);
          const outRes = await rt.page.evaluate(buildCleanLogoutScript({ enableUyThac }), true, 25000);
          if (outRes?.uyThac) {
            uyThacStarted = true;
            this.store.markAccountUyThac(accountId, Date.now());
          }
        } catch {}
      }
    }

    if (rt.closePage) {
      try { await rt.closePage(); } catch {}
    }
    if (rt.visibleHandle && !preserveVisiblePaused) {
      try { rt.visibleHandle.close(); } catch {}
      rt.visibleHandle = null;
    }

    rt.page = null;
    rt.closePage = null;
    rt.status = preserveVisiblePaused ? 'PAUSED_VISIBLE' : 'STOPPED';
    rt.phase = preserveVisiblePaused ? 'VISIBLE_INSPECT' : 'OFFLINE';
    if (!preserveVisiblePaused) rt.effectiveProxyGroupId = '';
    rt.autoInstalled = false;
    rt.heapMb = 0;
    rt.retryingSince = null;
    rt.loadingSince = null;
    rt.lastLoadingAction = '';
    rt.evalFailStreak = 0;
    rt.ipFullStreak = 0;
    rt.kickRecoverStreak = 0;
    rt._polling = false;
    if (!preserveVisiblePaused) {
      this._log(
        accountId,
        manualPause
          ? `⏸ [${acc?.username || accountId}] Đã dừng thủ công → giữ ngoại tuyến, không tự đăng nhập lại cho tới khi bấm Chạy / Chạy tất cả`
          : gracefulLogout
            ? (uyThacStarted ? '🌙 Đã bật Ủy Thác (Treo máy offline) & tắt tab nhường slot' : 'Đã đăng xuất sạch & tắt tab (đổi ca)')
            : 'Đã dừng tài khoản'
      );
    }
    this._emitState();
  }

  async openVisibleInspector(accountId) {
    const acc = this.store.getAccount(accountId);
    if (!acc) throw new Error('Không tìm thấy tài khoản');
    const rt = this._getRuntime(accountId);

    if (this._openingVisibleIds.has(accountId)) return;
    if (rt.status === 'PAUSED_VISIBLE' && rt.visibleHandle) {
      this._log(accountId, 'Cửa sổ Xem đang mở sẵn — không mở trùng để tránh kẹt 2 phiên đăng nhập.', 'warn');
      return;
    }

    this._openingVisibleIds.add(accountId);
    let wasRunning = false;
    try {
      wasRunning = Boolean(rt.page && ['LOGGING_IN', 'RUNNING', 'TRANSFERRING'].includes(rt.status));
      const prevEffectiveGroupId = rt.effectiveProxyGroupId || '';
      let cookies = [];
      let sessionStorageSnapshot = null;

      // Bump launchGen & immediately pause polling/watchdog before tearing down headless CDP page
      rt.launchGen = (rt.launchGen || 0) + 1;
      rt.status = 'PAUSED_VISIBLE';
      rt.phase = 'VISIBLE_INSPECT';
      rt.error = '';

      // Capture live cookies & sessionStorage before pausing headless so visible window enters straight into game!
      if (rt.page) {
        try {
          const cRes = await rt.page.send('Network.getAllCookies').catch(() => null);
          if (Array.isArray(cRes?.cookies)) cookies = cRes.cookies;
        } catch {}
        try {
          sessionStorageSnapshot = await rt.page.evaluate(
            '(function(){var o={};try{for(var i=0;i<sessionStorage.length;i++){var k=sessionStorage.key(i);if(k)o[k]=sessionStorage.getItem(k);}}catch(e){}return o;})()',
            true,
            8000
          ).catch(() => null);
        } catch {}
        // Navigate headless tab to about:blank first so the game WebSocket closes cleanly on server
        try {
          await rt.page.send('Page.navigate', { url: 'about:blank' }).catch(() => {});
          await new Promise((r) => setTimeout(r, 200));
        } catch {}
        await this.stopAccount(accountId, { gracefulLogout: false, preserveVisiblePaused: true });
        await new Promise((r) => setTimeout(r, 700));
      }
      rt.status = 'PAUSED_VISIBLE';
      rt.phase = 'VISIBLE_INSPECT';
      rt.error = '';

      const settings = this.store.getSettings();
      const topo = this._getEffectiveTopology();
      const effAcc = topo.accounts.find((a) => a.id === accountId) || acc;
      const chosenGroupId = (prevEffectiveGroupId && topo.proxyGroups.some((g) => g.id === prevEffectiveGroupId))
        ? prevEffectiveGroupId
        : effAcc.proxyGroupId;
      const rawPersistedVisible = this.store.listProxyGroups().find((g) => g.id === chosenGroupId);
      if (rawPersistedVisible?.type === 'proxy') {
        await this.socksBridge.ensureBridge(rawPersistedVisible).catch(() => {});
      }
      const proxyGroup = (rawPersistedVisible?.type === 'proxy'
        ? this.socksBridge.getEffectiveProxyGroup(rawPersistedVisible)
        : topo.proxyGroups.find((g) => g.id === chosenGroupId)) || null;
      rt.effectiveProxyGroupId = proxyGroup?.id || 'direct';
      this._emitState();
      const rawSnap = this.store.loadSessionSnapshot(accountId);
      let snap = rawSnap;
      if (rawSnap && rawSnap.localStorage && typeof rawSnap.localStorage.jxidle_ui === 'string') {
        try {
          const clonedSnap = JSON.parse(JSON.stringify(rawSnap));
          const uiObj = JSON.parse(clonedSnap.localStorage.jxidle_ui);
          if (uiObj && typeof uiObj === 'object') {
            uiObj.black = false;
            clonedSnap.localStorage.jxidle_ui = JSON.stringify(uiObj);
            snap = clonedSnap;
          }
        } catch {}
      }

      const visibleAutoConfig = this._buildAutoConfigPayload(acc, rt, { treoMayToiManHinh: false });
      const autoInjectScript = buildAutoPilotInjectScript({
        tabIndex: 0,
        autoConfig: visibleAutoConfig,
        immediate: true
      });

      const proc = await this.pool.launchVisibleWindow({
        accountId,
        tabIndex: 0,
        gameUrl: settings.gameUrl,
        proxyGroup,
        sessionSnapshot: snap,
        sessionStorageSnapshot,
        cookies,
        credentials: {
          username: acc.username,
          password: acc.password,
          charName: acc.charName,
          preferredServer: acc.autoConfig?.preferredServer || ''
        },
        autoInjectScript,
        onBridgePayload: (payload) => this._handlePageBridge(accountId, payload),
        onAutoInstalled: () => {
          rt.autoInstalled = true;
          rt.autoInstalledAt = Date.now();
          rt.lastTelemetryAt = Date.now();
          this._log(accountId, '🤖 AutoPilot đang trực tiếp điều khiển trong cửa sổ Xem (bạn chạm chuột/phím sẽ tự nhường tay)');
          this._emitState();
        },
        onStorageSnapshot: (latestSnap) => {
          if (latestSnap && Object.keys(latestSnap).length > 0) {
            this.store.saveSessionSnapshot(accountId, latestSnap);
          }
        },
        onLog: (msg, level) => this._log(accountId, msg, level)
      });
      rt.visibleHandle = proc._visibleHandle || null;
      this._visibleProcs.add(proc);
      this._log(accountId, 'Đã mở cửa sổ Xem trực tiếp — AutoPilot vẫn đang điều khiển & đồng bộ trạng thái realtime');

      proc.once('exit', () => {
        this._visibleProcs.delete(proc);
        if (rt.visibleHandle === proc._visibleHandle) rt.visibleHandle = null;
        if (rt.status === 'PAUSED_VISIBLE') {
          rt.status = 'STOPPED';
          rt.phase = 'OFFLINE';
          if (wasRunning) {
            this._log(accountId, 'Cửa sổ hiển thị đã đóng -> tự động chạy lại chế độ ẩn (Headless)');
            this._emitState();
            setTimeout(() => {
              if (!this.manualPausedIds.has(accountId) && rt.status === 'STOPPED') {
                this.startAccount(accountId, { bypassStagger: true }).catch(() => {});
              }
            }, 1800);
          } else {
            rt.effectiveProxyGroupId = '';
            this._log(accountId, 'Cửa sổ hiển thị đã đóng');
            this._emitState();
          }
        }
      });
    } catch (err) {
      rt.visibleHandle = null;
      if (rt.status === 'PAUSED_VISIBLE') {
        rt.status = 'STOPPED';
        rt.phase = 'OFFLINE';
        rt.error = err?.message || 'Lỗi mở cửa sổ Xem';
        if (!wasRunning) rt.effectiveProxyGroupId = '';
        this._log(accountId, `⚠️ Không thể mở cửa sổ Xem (${rt.error})`, 'error');
        this._emitState();
        if (wasRunning && !this.manualPausedIds.has(accountId)) {
          setTimeout(() => {
            if (!this.manualPausedIds.has(accountId) && rt.status === 'STOPPED') {
              this.startAccount(accountId, { bypassStagger: true }).catch(() => {});
            }
          }, 1500);
        }
      }
      throw err;
    } finally {
      this._openingVisibleIds.delete(accountId);
    }
  }

  _onCharNameDetected(accountId, rawName) {
    const name = String(rawName || '').trim();
    const folded = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd').toLowerCase().replace(/\s+/g, ' ').trim();
    const bogusNames = new Set([
      'vo lam idle', 'thieu lam phai', 'thieu lam', 'thien vuong bang', 'thien vuong',
      'duong mon', 'ngu doc giao', 'ngu doc', 'nga mi phai', 'nga mi',
      'thuy yen mon', 'thuy yen', 'cai bang', 'thien nhan giao', 'thien nhan',
      'vo dang phai', 'vo dang', 'con lon phai', 'con lon'
    ]);
    if (!name || bogusNames.has(folded)) return false;
    const acc = this.store.getAccount(accountId);
    if (!acc) return false;
    const rt = this._getRuntime(accountId);
    const isNew = acc.charName !== name;
    rt.charName = name;
    if (isNew) {
      acc.charName = name;
      this.store.upsertAccount(acc);
    }
    if (acc.role === 'MAIN') {
      this.syncMainCharNameToClones(acc.id, name, isNew);
    }
    this._emitState();
    return true;
  }

  syncMainCharNameToClones(mainAccId, charName, forceLog = false) {
    const name = String(charName || '').trim();
    if (!name || name.toLowerCase() === 'võ lâm idle') return 0;
    const accounts = this.store.listAccounts();
    const firstMain = accounts.find((a) => a.role === 'MAIN');
    const isPrimaryMain = firstMain?.id === mainAccId;
    let syncedCount = 0;
    for (const acc of accounts) {
      if (acc.role !== 'CLONE') continue;
      const linked = acc.mainAccountId === mainAccId || (isPrimaryMain && !acc.mainAccountId);
      if (!linked) continue;
      if (acc.transferConfig?.targetMainCharName !== name) {
        this.store.upsertAccount({
          id: acc.id,
          transferConfig: { ...acc.transferConfig, targetMainCharName: name }
        });
        syncedCount++;
      }
    }
    if (forceLog || syncedCount > 0) {
      this._log(
        mainAccId,
        `👑 Đã xác định tên Nick Chính (Main): [${name}]${syncedCount > 0 ? ` — tự đồng bộ dồn Thư cho ${syncedCount} Clone` : ''}`,
        'success'
      );
      this._emitState();
    }
    return syncedCount;
  }

  async scanMainCharName(accountId) {
    const acc = this.store.getAccount(accountId);
    if (!acc) throw new Error('Không tìm thấy tài khoản');
    const rt = this._getRuntime(accountId);

    const scanHandle = this._getActiveHandle(rt);
    if (scanHandle) {
      const res = await scanHandle.evaluate(buildScanCharNameScript()).catch(() => null);
      if (res?.charName) {
        this._onCharNameDetected(accountId, res.charName);
        return { charName: res.charName, source: res.source };
      }
      return { charName: acc.charName || rt.charName || '', pending: false };
    }

    if (rt.status === 'STOPPED' || rt.status === 'ERROR') {
      const topoScan = this._getEffectiveTopology();
      const effScanAcc = topoScan.accounts.find((a) => a.id === accountId) || acc;
      const guard = canStartAccountOnIp({
        targetAccount: effScanAcc,
        runningAccounts: this.getRunningAccountsList(),
        proxyGroups: topoScan.proxyGroups,
        settings: this._getEffectiveSettings(this.store.getSettings())
      });
      if (!guard.allowed) {
        const msg = `IP đang đầy (${guard.reason}) — hãy dừng 1 Clone hoặc Đổi Ca để Nick Chính đăng nhập & tự quét tên nhân vật.`;
        this._log(accountId, msg, 'warn');
        return { charName: acc.charName || '', blocked: true, reason: guard.reason };
      }

      this._log(accountId, '🔍 Bắt đầu đăng nhập nhanh Nick Chính để quét tên nhân vật...');
      await this.startAccount(accountId, { bypassStagger: true });

      (async () => {
        for (let i = 0; i < 14; i++) {
          await new Promise((r) => setTimeout(r, 2000));
          const curAcc = this.store.getAccount(accountId);
          const curRt = this.workers.get(accountId);
          if (!curAcc || !curRt || curRt.status === 'STOPPED' || curRt.status === 'ERROR') break;
          if (curRt.charName && curAcc.charName) {
            if (curAcc.role === 'MAIN') this.syncMainCharNameToClones(accountId, curAcc.charName);
            break;
          }
          if (curRt.page && curRt.status === 'RUNNING') {
            const scanRes = await curRt.page.evaluate(buildScanCharNameScript()).catch(() => null);
            if (scanRes?.charName) {
              this._onCharNameDetected(accountId, scanRes.charName);
              break;
            }
          }
        }
      })().catch(() => {});

      return { started: true, charName: acc.charName || '' };
    }

    return { pending: true, charName: acc.charName || rt.charName || '' };
  }

  _handlePageBridge(accountId, rawPayload) {
    try {
    let msg;
    try { msg = JSON.parse(rawPayload); } catch { return; }
    const rt = this._getRuntime(accountId);
    rt.lastSeenAt = Date.now();
    if (msg.type === 'gameLog') {
      rt.lastTelemetryAt = Date.now();
      this._log(accountId, msg.data);
    } else if (msg.type === 'charName') {
      this._onCharNameDetected(accountId, msg.data);
    } else if (msg.type === 'multiSession') {
      rt.multiSessionAlertedAt = Date.now();
      this._log(accountId, '⚠️ Tài khoản đang được mở ở thiết bị/cửa sổ khác (phien=da) — tạm giữ, không tải lại tranh phiên!', 'warn');
    } else if (msg.type === 'rareDrop' && msg.data && typeof msg.data === 'object') {
      const dropId = Number(msg.data.id || 0);
      if (dropId > (rt.lastMoiId || 0)) {
        const firstSeen = !rt.lastMoiId;
        rt.lastMoiId = dropId;
        // Chỉ ghi Đồ Phổ từ d.st.moi (bỏ qua Trang Bị Hoàng Kim bộ chung; HKMP & Nhẫn +KN lấy chuẩn từ newRareLoots)
        if (!firstSeen && msg.data.n && msg.data.k === 'dp') {
          const accRare = this.store.getAccount(accountId);
          const vnNow = getVnClock();
          const bossWinNow = getBossHkWindow(Date.now(), { prepMinutes: 3, durationMinutes: BOSS_HK_DURATION_MIN });
          const curAct = String(rt.telemetry?.actionStatus || rt.telemetry?.actualMode || '').toLowerCase();
          let dpSource = 'Nhặt được';
          if (curAct.includes('lbst') || curAct.includes('sát thủ')) dpSource = 'Boss HK (LBST)';
          else if (bossWinNow.active) dpSource = 'Boss HK (giờ)';
          else if (curAct.includes('dã tẩu') || curAct.includes('quest') || curAct.includes('dt')) dpSource = 'Dã Tẩu';
          const added = this.store.addRareLootEntry({
            accountId,
            username: accRare?.username || '',
            charName: rt.charName || accRare?.charName || '',
            kind: 'Đồ Phổ',
            itemName: String(msg.data.n || ''),
            source: dpSource,
            vnDate: vnNow.vnDate
          });
          if (added) {
            this._log(accountId, `🎁 [${dpSource}] Đồ Phổ: ${msg.data.n}!`, 'success');
          }
        }
      }
    } else if (msg.type === 'inGameAutoTgd' && msg.data && typeof msg.data === 'object') {
      if (typeof msg.data.autoTgd === 'boolean') {
        this.store.syncInGameAutoTgd(accountId, msg.data.autoTgd, {
          clearPendingPush: Boolean(msg.data.clearPendingPush)
        });
      }
    } else if (msg.type === 'mailClaimed' && msg.data && typeof msg.data === 'object') {
      const claimed = Number(msg.data.claimed || 0);
      if (claimed > 0) {
        rt.lastMailClaimedAt = Date.now();
        const accMail = this.store.getAccount(accountId);
        if (this._isProxyCaptain(accMail)) {
          const holdMin = 15 + Math.floor(Math.random() * 31);
          rt.captainRelayHoldUntil = Date.now() + holdMin * 60_000;
          this._log(accountId, `👑 Đội trưởng đã tự nhận ${claimed} thư — giữ đồ/KNB tối thiểu ${holdMin}p trước khi chuyển tiếp`);
        } else {
          this._log(accountId, `📬 Tự động nhận ${claimed} thư`);
        }
      }
    } else if (msg.type === 'gameState' && msg.data && typeof msg.data === 'object') {
      if (typeof msg.data.luong === 'number' && msg.data.luong > 0) rt.gold = Math.round(msg.data.luong);
      if (typeof msg.data.knb === 'number' && msg.data.knb >= 0) rt.knb = Math.round(msg.data.knb);
      if (msg.data.ten) this._onCharNameDetected(accountId, msg.data.ten);
    } else if (msg.type === 'marketOrderAlert' && msg.data && Number(msg.data.orderId) > 0) {
      this.runMarketShardSellScan({ orderId: Number(msg.data.orderId) }).catch(() => {});
    } else if (msg.type === 'telemetry' && msg.data && typeof msg.data === 'object') {
      rt.lastTelemetryAt = Date.now();
      rt.telemetry = msg.data;
      if (typeof msg.data.expPerHour === 'number' && Number.isFinite(msg.data.expPerHour)) {
        rt.expPerHour = Math.max(0, Math.round(msg.data.expPerHour));
      }
      if (typeof msg.data.goldPerMin === 'number' && Number.isFinite(msg.data.goldPerMin)) {
        rt.goldPerMin = Math.max(0, Math.round(msg.data.goldPerMin));
      }
      if (rt.status === 'RUNNING') {
        const towerHpBucket = (msg.data.inTower && typeof msg.data.towerEnemyHpPct === 'number' && msg.data.towerEnemyHpPct >= 0)
          ? Math.floor(msg.data.towerEnemyHpPct / 2)
          : '';
        const pSig = [
          msg.data.level ?? rt.lvl ?? '',
          msg.data.xp ?? '',
          msg.data.goldNow ?? '',
          msg.data.towerFloor ?? rt.towerAbsFloor ?? '',
          towerHpBucket,
          msg.data.daTauQuest ?? '',
          msg.data.pbSummary ?? ''
        ].join('|');
        if (pSig !== rt.progressSig) {
          rt.progressSig = pSig;
          rt.progressChangedAt = Date.now();
          rt.stallSoftFixedAt = 0;
          rt.stallAlert = '';
        }
      }
      if (typeof msg.data.level === 'number' && msg.data.level > 0) {
        rt.lvl = msg.data.level;
        const curAcc = this.store.getAccount(accountId);
        if (curAcc && curAcc.dailyProgress?.lastLevel !== msg.data.level) {
          this.store.updateAccountDailyProgress(accountId, { lastLevel: msg.data.level });
        }
      }
      if (typeof msg.data.tokens === 'number' && msg.data.tokens >= 0) rt.tokens = msg.data.tokens;
      if (typeof msg.data.silverBells === 'number' && msg.data.silverBells >= 0) rt.silverBells = msg.data.silverBells;
      if (Array.isArray(msg.data.christmasShop) && msg.data.christmasShop.length > 0) {
        rt.christmasShop = msg.data.christmasShop;
        this.latestChristmasShop = msg.data.christmasShop;
      }
      if (typeof msg.data.treeContributed === 'number') rt.treeContributed = msg.data.treeContributed;
      if (typeof msg.data.treeMinimum === 'number') rt.treeMinimum = msg.data.treeMinimum;
      if (msg.data.ghSummary && typeof msg.data.ghSummary === 'object') {
        rt.ghSummary = msg.data.ghSummary;
        if ((Array.isArray(msg.data.ghSummary.specials) && msg.data.ghSummary.specials.length > 0) ||
            (Array.isArray(msg.data.ghSummary.choicesShards) && msg.data.ghSummary.choicesShards.length > 0)) {
          this.latestGhMeta = {
            specials: msg.data.ghSummary.specials || this.latestGhMeta?.specials || [],
            choicesShards: msg.data.ghSummary.choicesShards || this.latestGhMeta?.choicesShards || [],
            phase: msg.data.ghSummary.phase || ''
          };
        }
      }
      if (msg.data.vaRuns && typeof msg.data.vaRuns === 'object') rt.vaRuns = msg.data.vaRuns;
      if (typeof msg.data.evGateLocked === 'boolean') rt.evGateLocked = msg.data.evGateLocked;
      if (msg.data.ghGateUnlocked === true) {
        const curAccGate = this.store.getAccount(accountId);
        if (curAccGate && curAccGate.autoConfig && !curAccGate.autoConfig.evGhGateUnlocked) {
          this.store.upsertAccount({ ...curAccGate, autoConfig: { ...curAccGate.autoConfig, evGhGateUnlocked: true } });
        }
      }
      if (msg.data.adHocWorldBoss && Number(msg.data.adHocWorldBoss.startsAt) > 0) {
        const prevStart = Number(this._adHocBossWindow?.startsAt) || 0;
        const newStart = Number(msg.data.adHocWorldBoss.startsAt);
        const newEnd = Number(msg.data.adHocWorldBoss.endsAt) || (newStart + BOSS_HK_DURATION_MIN * 60_000);
        if (Math.abs(newStart - prevStart) > 60_000 && newEnd > Date.now()) {
          this._adHocBossWindow = { startsAt: newStart, endsAt: newEnd };
          this._log(accountId, '🐉 Phát hiện ô đếm ngược Boss HK do Admin mở đột xuất -> tự động kích hoạt lịch Boss HK!', 'warn');
          this._triggerImmediateSchedulerStep();
        }
      }
      if (msg.data.actionStatus) rt.actionStatus = msg.data.actionStatus;
      if (typeof msg.data.goldNow === 'number' && Number.isFinite(msg.data.goldNow) && msg.data.goldNow >= 0) {
        rt.gold = Math.round(msg.data.goldNow / 10000);
      }
      if (Number(msg.data.dhbDone || 0) >= 1 && !rt.dhbDoneSeenAt) {
        rt.dhbDoneSeenAt = Date.now();
      }
      if (msg.data.bossHkClearedSlot) {
        const { vnDate } = getVnClock();
        this.store.markAccountBossSlotDone(accountId, msg.data.bossHkClearedSlot, vnDate);
        this._recordBossKillDuration(accountId, msg.data.bossHkClearedSlot, rt, vnDate);
        this._triggerImmediateSchedulerStep();
      }
      if (typeof msg.data.lbstBossHkKills === 'number' && msg.data.lbstBossHkKills > 0) {
        const { vnDate } = getVnClock();
        this.store.recordAccountLbstBossKill(accountId, vnDate, msg.data.lbstBossHkKills);
      }
      {
        const { vnDate: ldgDate } = getVnClock();
        const ldgPatch = {};
        if (typeof msg.data.knbBoughtToday === 'number' && msg.data.knbBoughtToday > 0) {
          ldgPatch.ktcBought = msg.data.knbBoughtToday;
        }
        if (typeof msg.data.wbDamage === 'number' && msg.data.wbDamage > 0) {
          ldgPatch.wbDamage = msg.data.wbDamage;
          if (msg.data.wbDamage >= 1_000_000 || msg.data.wbHit1m) {
            ldgPatch.wbHit1mSlot = String(msg.data.wbEventId || `${ldgDate}-wb`);
          }
        }
        if (Object.keys(ldgPatch).length > 0) {
          this.store.recordKnbLedger(accountId, ldgDate, ldgPatch);
        }
        if (Array.isArray(msg.data.goldSetLedgerEvents) && msg.data.goldSetLedgerEvents.length > 0) {
          for (const ev of msg.data.goldSetLedgerEvents) {
            if (!ev || !(Number(ev.kim) > 0 || Number(ev.exchanged) > 0)) continue;
            this.store.recordKnbLedger(accountId, ldgDate, {
              goldSetKim: Number(ev.kim) || 0,
              goldSetCount: Number(ev.exchanged) || 0
            });
          }
        }
      }
      if (Array.isArray(msg.data.newRareLoots) && msg.data.newRareLoots.length > 0) {
        const { vnDate } = getVnClock();
        const accRare = this.store.getAccount(accountId);
        for (const rl of msg.data.newRareLoots) {
          if (!rl || !rl.itemName || !rl.kind) continue;
          const added = this.store.addRareLootEntry({
            accountId,
            username: accRare?.username || '',
            charName: rt.charName || accRare?.charName || '',
            kind: String(rl.kind),
            itemName: String(rl.itemName),
            source: String(rl.source || ''),
            vnDate
          });
          if (added) {
            const srcTxt = rl.source ? ` [${rl.source}]` : '';
            this._log(accountId, `🎁${srcTxt} ${rl.kind}: ${rl.itemName}!`, 'success');
          }
        }
      }
      const accTel = this.store.getAccount(accountId);
      const { vnDate: vnDateTel } = getVnClock();
      if (accTel && accTel.dailyProgress?.farmDoneDate === vnDateTel && !accTel.autoConfig?.thapNeDon) {
        const inc = hasIncompleteServerConfirmedDaily(accTel, msg.data);
        if (inc.incomplete) {
          this.store.clearAccountFarmDone(accountId);
          this._log(accountId, `🔧 [${accTel.username}] Đồng bộ lại HĐ ngày từ server: còn [${inc.reasons.join(', ')}] (gỡ Xong ngày ảo)!`, 'warn');
        }
      }
      if (msg.data.sectShort || msg.data.sectName || msg.data.mainSkill) {
        const normSect = normalizeSectInfo({
          sectShort: msg.data.sectShort || '',
          sectName: msg.data.sectName || '',
          mainSkill: msg.data.mainSkill || ''
        });
        if (normSect.sectShort) rt.sectShort = normSect.sectShort;
        if (normSect.sectName) rt.sectName = normSect.sectName;
        if (normSect.mainSkill) rt.mainSkill = normSect.mainSkill;
        this.store.updateAccountSect(accountId, normSect);
      }
      if (typeof msg.data.smartTgdState === 'string' && msg.data.smartTgdState) {
        const stTgd = String(msg.data.smartTgdState);
        this.store.updateAccountSmartTgd(accountId, {
          tgdUntilMs: typeof msg.data.tgdUntilMs === 'number' ? msg.data.tgdUntilMs : null,
          smartTgdState: stTgd,
          smartTgdNote: String(msg.data.smartTgdNote || ''),
          deferredUntilMs: (stTgd === 'ACTIVE' || stTgd === 'BUY_NOW') ? 0 : null
        });
      }
      this._flushRunMeter(accountId, rt, vnDateTel, false);
      if (accTel && typeof msg.data.inGameAutoTgd === 'boolean' && !accTel.autoConfig?.theGiaoDichPendingPush) {
        this.store.syncInGameAutoTgd(accountId, msg.data.inGameAutoTgd);
      }
      this._updateTowerSpeedTracker(accountId, rt, msg.data);
    }
    this._emitState();
    } catch (err) {
      this._log(accountId, `⚠️ Lỗi xử lý gói dữ liệu tab: ${err?.message || err}`, 'warn');
    }
  }

  _updateTowerSpeedTracker(accountId, rt, tel) {
    if (!rt || !tel || typeof tel !== 'object') return;
    const { vnDate } = getVnClock();
    const now = Date.now();
    const rawBest = (typeof tel.towerBest === 'number' && Number.isFinite(tel.towerBest) && tel.towerBest > 0)
      ? Math.floor(tel.towerBest)
      : 0;
    const rawCur = (typeof tel.towerCurFloor === 'number' && Number.isFinite(tel.towerCurFloor) && tel.towerCurFloor > 0)
      ? Math.floor(tel.towerCurFloor)
      : 0;
    const rawFloor = (typeof tel.towerFloor === 'number' && Number.isFinite(tel.towerFloor) && tel.towerFloor > 0)
      ? Math.floor(tel.towerFloor)
      : 0;
    const rawAbs = rawBest > 0 ? rawBest : (rawCur > 1 ? rawCur - 1 : rawFloor);

    const acc = this.store.getAccount(accountId);
    if (rt.towerTrackDate && rt.towerTrackDate !== vnDate) {
      const nextStart = rawAbs > 0 ? rawAbs : (rt.towerAbsFloor || acc?.dailyProgress?.towerAbsFloor || 0);
      rt.towerLatestFloor = 0;
      rt.towerStartFloorToday = nextStart > 0 ? nextStart : -1;
      rt.towerLastInTowerFloor = 0;
      rt.towerClearedToday = 0;
      rt.towerMeasureStartAt = 0;
      rt.towerMeasureStartFloor = -1;
      rt.towerLiveFpm = -1;
      rt.towerSampleReady = false;
      rt.lastTowerMetricPersistAt = now;
      this.store.updateAccountTowerMetrics(accountId, {
        floorToday: 0,
        absFloor: rawAbs > 0 ? rawAbs : null,
        startFloorToday: rt.towerStartFloorToday >= 0 ? rt.towerStartFloorToday : null,
        floorDate: vnDate,
        nowMs: now
      });
    } else if (!rt.towerTrackDate && acc?.dailyProgress) {
      if (acc.dailyProgress.towerFloorDate === vnDate) {
        if (typeof acc.dailyProgress.towerStartFloorToday === 'number' && acc.dailyProgress.towerStartFloorToday >= 0) {
          rt.towerStartFloorToday = acc.dailyProgress.towerStartFloorToday;
        }
        if ((acc.dailyProgress.towerFloorToday || 0) > 0) {
          rt.towerClearedToday = acc.dailyProgress.towerFloorToday;
          rt.towerLatestFloor = acc.dailyProgress.towerFloorToday;
        }
      } else {
        const baseline = rawAbs > 0 ? rawAbs : (acc.dailyProgress.towerAbsFloor || 0);
        rt.towerStartFloorToday = baseline > 0 ? baseline : -1;
        rt.towerClearedToday = 0;
        rt.towerLatestFloor = 0;
      }
    }
    rt.towerTrackDate = vnDate;

    const serverConfirmed = tel.towerServerConfirmed === true;
    const paidLimit = (typeof tel.towerPaidLimit === 'number' && Number.isFinite(tel.towerPaidLimit) && tel.towerPaidLimit > 0)
      ? Math.floor(tel.towerPaidLimit)
      : 0;
    const cfgLimit = Math.max(0, Math.floor(Number(acc?.autoConfig?.towerDailyLimit) || 0));
    const effectiveCap = cfgLimit > 0 ? cfgLimit : (paidLimit > 0 ? paidLimit : 500);
    const keepAfterLimit = acc?.autoConfig?.towerAfterLimitMode === 'keep';
    const rawToday = (typeof tel.towerToday === 'number' && Number.isFinite(tel.towerToday) && tel.towerToday >= 0)
      ? Math.floor(tel.towerToday)
      : -1;
    if (rawAbs > 0) {
      rt.towerAbsFloor = rawAbs;
      if (rt.towerStartFloorToday == null || rt.towerStartFloorToday < 0) {
        rt.towerStartFloorToday = rawAbs;
      }
    }

    // Không cộng dồn rawCur vì mỗi lần vào lại Tháp game bắt đầu ở towerBest - 4 (gây cộng ảo +4 tầng).
    if (tel.inTower && rawCur > 0) {
      rt.towerLastInTowerFloor = rawCur;
    } else if (!tel.inTower) {
      rt.towerLastInTowerFloor = 0;
    }

    // Tự chữa cờ sai đã lưu trước đó nếu server xác nhận hôm nay chưa đủ ngưỡng
    const paidTodaySrv = (typeof tel.towerPaidToday === 'number' && Number.isFinite(tel.towerPaidToday) && tel.towerPaidToday >= 0)
      ? Math.floor(tel.towerPaidToday)
      : -1;
    const effectiveServerToday = rawToday >= 0 ? rawToday : paidTodaySrv;
    const serverExplicitlyUnderLimit = Boolean(serverConfirmed && paidTodaySrv >= 0 && paidLimit > 0 && paidTodaySrv < paidLimit);
    if (serverConfirmed && effectiveServerToday >= 0 && effectiveServerToday < effectiveCap) {
      if (acc?.dailyProgress?.towerDoneDate === vnDate || acc?.dailyProgress?.towerServerCappedDate === vnDate) {
        this.store.clearAccountTowerDone(accountId, { floorToday: effectiveServerToday, absFloor: rawAbs > 0 ? rawAbs : null });
        this._log(accountId, `🔧 [${acc.username}] Đồng bộ lại bộ đếm Tháp từ server: ${effectiveServerToday}/${effectiveCap} tầng (gỡ trạng thái đủ/khóa Tháp ảo)!`, 'warn');
        this.pushAutoConfigToRunning(accountId).catch(() => {});
      }
    }

    if (tel.towerDailyCapped === true && !serverExplicitlyUnderLimit) {
      const rawCap = Math.floor(Number(tel.towerDailyCapCount) || 0);
      const capCnt = rawCap > 0 ? rawCap : (paidLimit > 0 ? paidLimit : 500);
      if (acc?.dailyProgress?.towerServerCappedDate !== vnDate || (acc?.dailyProgress?.towerServerCapCount || 0) < capCnt) {
        this.store.updateAccountTowerMetrics(accountId, {
          serverCappedDate: vnDate,
          serverCapCount: capCnt,
          nowMs: now
        });
      }
    }

    const deltaFromStart = (rawAbs > 0 && rt.towerStartFloorToday >= 0)
      ? Math.max(0, rawAbs - rt.towerStartFloorToday)
      : 0;
    const effectiveToday = (serverConfirmed && rawToday >= 0)
      ? rawToday
      : (rawToday >= 0 ? rawToday : deltaFromStart);
    rt.towerClearedToday = effectiveToday;

    if (serverConfirmed && !keepAfterLimit && rawToday >= effectiveCap) {
      rt.towerLatestFloor = effectiveToday;
      this.store.updateAccountTowerMetrics(accountId, {
        floorToday: effectiveToday,
        absFloor: rawAbs > 0 ? rawAbs : null,
        startFloorToday: rt.towerStartFloorToday >= 0 ? rt.towerStartFloorToday : null,
        floorDate: vnDate,
        nowMs: now
      });
      this.store.markAccountTowerDone(accountId, vnDate);
      return;
    }

    rt.towerLatestFloor = effectiveToday;
    const needPersistImmediate =
      (rawAbs > 0 && acc?.dailyProgress?.towerAbsFloor !== rawAbs) ||
      (acc?.dailyProgress?.towerFloorDate !== vnDate) ||
      (acc?.dailyProgress?.towerFloorToday !== effectiveToday);
    if (needPersistImmediate && (!tel.inTower || !rt.lastTowerMetricPersistAt || (now - rt.lastTowerMetricPersistAt) >= 10_000 || effectiveToday > (acc?.dailyProgress?.towerFloorToday || 0))) {
      rt.lastTowerMetricPersistAt = now;
      this.store.updateAccountTowerMetrics(accountId, {
        floorToday: effectiveToday,
        absFloor: rawAbs > 0 ? rawAbs : null,
        startFloorToday: rt.towerStartFloorToday >= 0 ? rt.towerStartFloorToday : null,
        floorDate: vnDate,
        nowMs: now
      });
    }

    if (!tel.inTower) return;

    if (!rt.towerMeasureStartAt || effectiveToday < rt.towerMeasureStartFloor) {
      rt.towerMeasureStartAt = now;
      rt.towerMeasureStartFloor = effectiveToday;
      rt.towerLiveFpm = -1;
      rt.towerSampleReady = false;
      this.store.updateAccountTowerMetrics(accountId, {
        floorToday: effectiveToday,
        absFloor: rawAbs > 0 ? rawAbs : null,
        startFloorToday: rt.towerStartFloorToday >= 0 ? rt.towerStartFloorToday : null,
        floorDate: vnDate,
        nowMs: now
      });
      return;
    }

    const elapsedMs = now - rt.towerMeasureStartAt;
    const gained = Math.max(0, effectiveToday - Math.max(0, rt.towerMeasureStartFloor));
    const sampleMs = getTowerSampleMs(rawAbs);
    if (elapsedMs >= sampleMs || (gained >= 1 && elapsedMs >= TOWER_SAMPLE_MS)) {
      const fpm = Math.min(120, Math.round((gained / (elapsedMs / 60_000)) * 100) / 100);
      rt.towerLiveFpm = fpm;
      rt.towerSampleReady = true;
      if (!rt.lastTowerMetricPersistAt || (now - rt.lastTowerMetricPersistAt) >= 60_000) {
        rt.lastTowerMetricPersistAt = now;
        this.store.updateAccountTowerMetrics(accountId, {
          speedFpm: fpm,
          speedDate: vnDate,
          floorToday: effectiveToday,
          absFloor: rawAbs > 0 ? rawAbs : null,
          startFloorToday: rt.towerStartFloorToday >= 0 ? rt.towerStartFloorToday : null,
          floorDate: vnDate,
          nowMs: now
        });
      }
    }
  }

  _recordBossKillDuration(accountId, slotId, rt, vnDate) {
    const normSlot = normalizeSlotId(slotId || '');
    if (!normSlot) return;
    if (this._bossKillStats.date !== vnDate) {
      this._bossKillStats.date = vnDate;
      this._bossKillStats.todayDurationsSec = [];
      this._bossKillStats.slotId = '';
      this._bossKillStats.slotDurationsSec = [];
    }
    if (this._bossKillStats.slotId !== normSlot) {
      this._bossKillStats.slotId = normSlot;
      this._bossKillStats.slotDurationsSec = [];
    }
    if (rt && rt.bossSlotTimedId === normSlot) return;
    if (rt) rt.bossSlotTimedId = normSlot;
    const baseAt = (rt && rt.bossSlotStartedAt > 0) ? rt.bossSlotStartedAt : ((rt && rt.startedAt > 0) ? rt.startedAt : 0);
    if (!baseAt) return;
    const durSec = Math.max(1, Math.min(1800, Math.round((Date.now() - baseAt) / 1000)));
    this.store.recordAccountBossDuration(accountId, durSec);
    this._bossKillStats.slotDurationsSec.push(durSec);
    if (this._bossKillStats.slotDurationsSec.length > 500) this._bossKillStats.slotDurationsSec.shift();
    this._bossKillStats.todayDurationsSec.push(durSec);
    if (this._bossKillStats.todayDurationsSec.length > 500) this._bossKillStats.todayDurationsSec.shift();
  }

  _flushRunMeter(accountId, rt, vnDate, forcePersist = false) {
    if (!rt) return;
    const now = Date.now();
    if (!['RUNNING', 'TRANSFERRING'].includes(rt.status)) {
      rt.lastRunMeterAt = 0;
      return;
    }
    if (!rt.lastRunMeterAt) {
      rt.lastRunMeterAt = rt.startedAt > 0 ? Math.max(rt.startedAt, now - 60_000) : now;
      return;
    }
    const elapsedSec = Math.floor((now - rt.lastRunMeterAt) / 1000);
    if (elapsedSec <= 0) return;
    if (!forcePersist && elapsedSec < 60) return;
    rt.lastRunMeterAt = now;
    this.store.addAccountRunSeconds(accountId, Math.min(3600, elapsedSec), vnDate, { persist: forcePersist || elapsedSec >= 120 });
  }

  _nextNoonVnMs(nowMs = Date.now()) {
    const v = new Date(nowMs + 7 * 3600_000);
    // 12:00 GMT+7 == 05:00 UTC of that VN calendar date
    let noonUtc = Date.UTC(v.getUTCFullYear(), v.getUTCMonth(), v.getUTCDate(), 5, 0, 0, 0);
    if (nowMs >= noonUtc) noonUtc += 86_400_000;
    return noonUtc;
  }

  _triggerImmediateSchedulerStep() {
    if (!this.schedulerRunning || this._bossStepDebounceTimer) return;
    this._bossStepDebounceTimer = setTimeout(() => {
      this._bossStepDebounceTimer = null;
      if (this.schedulerRunning && !this._watchdogBusy) {
        this._runSchedulerStep().catch(() => {});
      }
    }, 300);
  }

  _isBossHkActiveNow(settings = null) {
    const cfg = settings || this.store.getSettings();
    const activeAdHocBoss = this._adHocBossWindow && Date.now() < (Number(this._adHocBossWindow.endsAt) || 0)
      ? this._adHocBossWindow
      : null;
    if (activeAdHocBoss && Date.now() >= (Number(activeAdHocBoss.startsAt) || 0) - 3 * 60_000) return true;
    if (cfg.bossHkSchedulerEnabled !== false &&
      getBossHkWindow(Date.now(), { prepMinutes: cfg.bossHkPrepMinutes || 3, durationMinutes: BOSS_HK_DURATION_MIN, adHocWindow: activeAdHocBoss }).active) {
      return true;
    }
    if (this.workers) {
      for (const rt of this.workers.values()) {
        if (rt?.telemetry?.inWorldBossArena) return true;
      }
    }
    return false;
  }

  _isProtectedBattle(rt, settings = null) {
    const cfg = settings || this.store.getSettings();
    const activeBossWin = this._isBossHkActiveNow(cfg);
    return Boolean(
      rt?.telemetry?.inVuotAi ||
      rt?.telemetry?.vaPreparing ||
      rt?.telemetry?.inWorldBossArena ||
      this.vuotAiState?.running ||
      this.vuotAiState?.preparing ||
      activeBossWin
    );
  }

  async _pollWorker(accountId) {
    const acc = this.store.getAccount(accountId);
    const rt = this._getRuntime(accountId);
    if (!acc || !rt.page || !['LOGGING_IN', 'RUNNING'].includes(rt.status)) return;
    if (rt._polling) return;
    rt._polling = true;

    try {
      const probe = await rt.page.evaluate(buildLoginAndProbeScript({
        username: acc.username,
        password: acc.password,
        charName: acc.charName,
        preferredServer: acc.autoConfig?.preferredServer || '',
        characterSlot: Number(acc.autoConfig?.characterSlot || 0)
      }), true, 10000);
      if (!probe || typeof probe !== 'object') return;
      if (rt.status === 'PAUSED_VISIBLE' || rt.status === 'STOPPED') return;

      rt.lastSeenAt = Date.now();
      rt.evalFailStreak = 0;
      rt.phase = probe.phase || rt.phase;
      if (probe.phase !== 'IN_GAME' && probe.action) {
        rt.actionStatus = probe.action;
      }
      if (probe.phase !== 'IP_FULL') {
        rt.ipFullStreak = 0;
      }
      if (probe.phase === 'KICK_RECOVERING') {
        rt.kickRecoverStreak = (rt.kickRecoverStreak || 0) + 1;
        if (rt.kickRecoverStreak >= 6) {
          rt.actionStatus = 'Tranh phiên (#ssHere · thiết bị/cửa sổ khác đang mở acc này)';
          const lastKa = this._lastKickAlertAt.get(accountId) || 0;
          if (Date.now() - lastKa >= 60_000) {
            this._lastKickAlertAt.set(accountId, Date.now());
            this._log(accountId, `⚠️ [${acc.username}] Liên tục bị tranh phiên (#ssHere > 15s) — kiểm tra app điện thoại hoặc tab khác đang đăng nhập acc này!`, 'warn');
          }
        }
      } else {
        rt.kickRecoverStreak = 0;
      }
      if (probe.loginError) {
        rt.error = probe.loginError;
      } else if (probe.phase !== 'IP_FULL' && rt.error) {
        rt.error = '';
      }
      if (probe.charName) {
        this._onCharNameDetected(accountId, probe.charName);
      }
      if (typeof probe.gold === 'number' && probe.gold > 0) rt.gold = Math.round(probe.gold / 10000);
      if (typeof probe.knb === 'number' && probe.knb >= 0) rt.knb = probe.knb;
      if (probe.mapName) rt.mapName = probe.mapName;

      if (probe.phase === 'IN_GAME') {
        rt.status = 'RUNNING';
        rt.loadingSince = null;
        rt.retryingSince = null;
        rt.loadingReloadStreak = 0;
        rt.retryingReloadStreak = 0;
        rt.proxyFailStreak = 0;
        rt.proxyDead = false;
        if (!rt.lastTelemetryAt) rt.lastTelemetryAt = Date.now();
        if (!probe.loginError) rt.error = '';

        if (acc.role === 'MAIN' && !acc.charName && !rt.charName) {
          const scanRes = await rt.page.evaluate(buildScanCharNameScript(), true, 12000).catch(() => null);
          if (scanRes?.charName) {
            this._onCharNameDetected(accountId, scanRes.charName);
          }
        }

        // Inject or push AutoPilot core
        const verOk = probe.autoState !== null && probe.autoState !== undefined;
        if (!rt.autoInstalled || !verOk) {
          const autoScript = buildAutoPilotInjectScript({
            tabIndex: rt.tabIndex,
            autoConfig: this._buildAutoConfigPayload(acc, rt, { humanMode: Boolean(this.store.getSettings().humanMode) }),
            touchMs: 0,
            immediate: true
          });
          await rt.page.evaluate(autoScript, false, 15000);
          await rt.page.evaluate(`window.__VLM_TOWN_CHORES_POLICY__=${JSON.stringify(this._buildTownChoresPolicy(acc))};`, false, 5000).catch(() => {});
          rt.autoInstalled = true;
          rt.autoInstalledAt = Date.now();
          rt.lastTelemetryAt = Date.now();
          rt.lastAutoPushAt = Date.now();
          this._log(accountId, `Đã nạp lõi AutoPilot (${SCRIPT_VER})`);
          if (this._adHocBossWindow && Date.now() < (Number(this._adHocBossWindow.endsAt) || 0)) {
            rt.page.evaluate(`window.__VLM_ADHOC_BOSS__=${JSON.stringify(this._adHocBossWindow)};`, false, 4000).catch(() => {});
          }
          if (this.vuotAiState?.running && (this.vuotAiState.memberIds || []).includes(accountId)) {
            const vaCfg = this._getVuotAiConfig();
            this._syncVuotAiCfg(rt, vaCfg, accountId)
              .then(() => this._evalVuotAi(accountId, 'window.__VLM_VUOT_AI__ && (window.__VLM_VUOT_AI__.leaveInstances(), window.__VLM_VUOT_AI__.refreshNative())'))
              .catch(() => {});
          }
        } else if (Date.now() - rt.lastAutoPushAt > 45000) {
          await rt.page.evaluate(`window.__VLM_TOWN_CHORES_POLICY__=${JSON.stringify(this._buildTownChoresPolicy(acc))};`, false, 5000).catch(() => {});
          await rt.page.evaluate(buildPushAutoConfigScript({
            autoConfig: this._buildAutoConfigPayload(acc, rt, { humanMode: Boolean(this.store.getSettings().humanMode) }),
            immediate: false
          }), false, 10000).catch(() => {});
          rt.lastAutoPushAt = Date.now();
        }

        // Non-blocking Clone -> Main mail transfer so one long mail scan never stalls watchdog polling for all other tabs
        const canSendPeriodic = acc.role === 'CLONE' || (acc.role === 'MAIN' && Boolean(this._resolveTargetMainCharName(acc)));
        if (
          canSendPeriodic &&
          acc.transferConfig?.enabled &&
          !rt.transferInProgress &&
          rt.startedAt &&
          Date.now() - rt.startedAt >= 30_000
        ) {
          const intervalMs = Math.max(10, Number(acc.transferConfig.intervalMinutes) || 60) * 60_000;
          const humanize = acc.transferConfig.humanizeTransfer !== false;
          const due = rt.nextTransferAt > 0
            ? Date.now() >= rt.nextTransferAt
            : (!rt.lastTransferAt || (Date.now() - rt.lastTransferAt >= intervalMs));
          if (due) {
            if (this._isProtectedBattle(rt)) {
              rt.nextTransferAt = Date.now() + 180_000;
            } else {
              rt.nextTransferAt = Date.now() + Math.round(intervalMs * (humanize ? (0.7 + Math.random() * 0.6) : 1));
              this.runTransferForAccount(accountId).catch(() => {});
            }
          }
        }
      } else {
        if (rt.status === 'RUNNING') {
          rt.status = 'LOGGING_IN';
          rt.autoInstalled = false;
        }
        if (probe.phase === 'IP_FULL') {
          const curGroupId = rt.effectiveProxyGroupId || acc.proxyGroupId || 'direct';
          const isManagedTunnel = curGroupId.startsWith('auto-warp-') || Boolean(this.autoWarp.getCustomTunnelInfo(curGroupId));
          const confirmedInGameCount = this.getRunningAccountsList().filter((a) => {
            if (a.id === accountId) return false;
            const oRt = this.workers.get(a.id);
            const oGroup = oRt?.effectiveProxyGroupId || a.proxyGroupId || 'direct';
            return oGroup === curGroupId && oRt && ['RUNNING', 'TRANSFERRING'].includes(oRt.status);
          }).length;
          if (isManagedTunnel) {
            this.autoWarp.reportIpFull(curGroupId, confirmedInGameCount);
            await this.stopAccount(accountId, { gracefulLogout: false }).catch(() => {});
            this._log(accountId, `🔄 [${acc.username}] Thoát khỏi ${curGroupId} bị đầy IP (ip_du) → chuyển sang IP Gốc / luân phiên an toàn`, 'warn');
            if (this.schedulerRunning) {
              this._runSchedulerStep().catch(() => {});
            }
            return;
          }
          rt.ipFullStreak = (rt.ipFullStreak || 0) + 1;
          rt.error = probe.loginError || `IP đã đủ ${MAX_ACCOUNTS_PER_IP} tài khoản đang chơi (ip_du · PC đang ${confirmedInGameCount})`;
          if (rt.ipFullStreak >= 2 && this.schedulerRunning && !rt.finishingOut) {
            const topoIp = this._getEffectiveTopology();
            const curGroupObj = topoIp.proxyGroups.find((g) => g.id === curGroupId);
            const maxCap = Math.max(1, Math.min(MAX_ACCOUNTS_PER_IP, Number(curGroupObj?.maxOnline) || MAX_ACCOUNTS_PER_IP));
            const sharedMsg = confirmedInGameCount < maxCap
              ? `⚠️ [${acc.username}] Nhóm "${curGroupObj?.name || curGroupId}" mới có ${confirmedInGameCount}/${maxCap} acc trên PC nhưng server báo IP đủ 8 (ip_du) — có thiết bị/app khác dùng chung IP hoặc phiên cũ chưa thoát. Tạm nghỉ 90s giải phóng RAM!`
              : `⚠️ [${acc.username}] Nhóm "${curGroupObj?.name || curGroupId}" đã đủ ${confirmedInGameCount}/${maxCap} acc online (ip_du) → tạm chờ 90s!`;
            if (curGroupId === 'direct' && confirmedInGameCount > 0 && confirmedInGameCount < maxCap) {
              this._sharedDirectCapHint = {
                cap: Math.max(1, confirmedInGameCount),
                expiresAt: Date.now() + 10 * 60_000
              };
            }
            this._ipCooldownUntil.set(accountId, Date.now() + 90_000);
            const waitErr = `Tạm chờ 90s do IP đủ ${MAX_ACCOUNTS_PER_IP} phiên (PC: ${confirmedInGameCount}/${maxCap})`;
            this._log(accountId, sharedMsg, 'warn');
            await this.stopAccount(accountId, { gracefulLogout: false }).catch(() => {});
            rt.status = 'ERROR';
            rt.error = waitErr;
            this._emitState();
            this._runSchedulerStep().catch(() => {});
            return;
          }
        } else if (probe.phase === 'LOADING') {
          rt.retryingSince = null;
          const loadAct = String(probe.action || '');
          if (!rt.loadingSince || (loadAct && loadAct !== rt.lastLoadingAction)) {
            rt.loadingSince = Date.now();
            if (loadAct) rt.lastLoadingAction = loadAct;
          }
          const loadBackoffs = [105_000, 180_000, 300_000];
          const loadWaitMs = this._isProtectedBattle(rt)
            ? 20_000
            : (loadBackoffs[Math.min(2, rt.loadingReloadStreak || 0)] + (Number(rt.tabIndex) || 0) * 5_000);
          const loadCooldownMs = this._isProtectedBattle(rt) ? 25_000 : 90_000;
          if (
            Date.now() - rt.loadingSince >= loadWaitMs &&
            Date.now() - (rt.lastStuckReloadAt || 0) >= loadCooldownMs
          ) {
            rt.lastStuckReloadAt = Date.now();
            rt.loadingSince = Date.now();
            rt.loadingReloadStreak = (rt.loadingReloadStreak || 0) + 1;
            rt.autoInstalled = false;
            await rt.page.send('Page.reload', { ignoreCache: false }).catch(() => {});
            this._log(accountId, `🔄 [${acc.username}] Tab kẹt màn hình LOADING > ${Math.round(loadWaitMs / 1000)}s (lần ${rt.loadingReloadStreak}) -> tự tải lại để khôi phục`, 'warn');
          }
        } else if (probe.phase === 'RETRYING') {
          rt.loadingSince = null;
          rt.lastLoadingAction = '';
          if (!rt.retryingSince) rt.retryingSince = Date.now();
          const retryMsg = `${probe.action || ''} ${probe.loginError || ''}`;
          const isRateOrRestart = /429|quá nhanh|quá nhiều|serverRestartNotice|khởi động lại/i.test(retryMsg);
          const retryBaseMs = isRateOrRestart ? 90_000 : 45_000;
          const retryMult = [1, 2, 4][Math.min(2, rt.retryingReloadStreak || 0)];
          const retryWaitMs = this._isProtectedBattle(rt)
            ? (isRateOrRestart ? 30_000 : 12_000)
            : (Math.min(300_000, retryBaseMs * retryMult) + (Number(rt.tabIndex) || 0) * 4_000);
          const retryCooldownMs = this._isProtectedBattle(rt) ? 25_000 : (isRateOrRestart ? 90_000 : 45_000);
          if (
            Date.now() - rt.retryingSince >= retryWaitMs &&
            Date.now() - (rt.lastStuckReloadAt || 0) >= retryCooldownMs
          ) {
            rt.lastStuckReloadAt = Date.now();
            rt.retryingSince = Date.now();
            rt.retryingReloadStreak = (rt.retryingReloadStreak || 0) + 1;
            rt.autoInstalled = false;
            await rt.page.send('Page.reload', { ignoreCache: false }).catch(() => {});
            this._log(accountId, `🔌 [${acc.username}] Mất kết nối máy chủ (#h5lost / #sfRe > ${Math.round(retryWaitMs / 1000)}s, lần ${rt.retryingReloadStreak}) -> tự tải lại cửa sổ acc`, 'warn');
          }
        } else {
          rt.loadingSince = null;
          rt.lastLoadingAction = '';
          rt.retryingSince = null;
        }
      }

      // Periodic memory metrics, GC & per-tab RAM guard (every 30s to save CPU)
      if (!rt.lastMetricsAt || Date.now() - rt.lastMetricsAt >= 30_000) {
        rt.lastMetricsAt = Date.now();
        const metrics = await rt.page.send('Performance.getMetrics', {}, 8000).catch(() => null);
        if (metrics?.metrics) {
          const heap = metrics.metrics.find((m) => m.name === 'JSHeapUsedSize');
          if (heap) rt.heapMb = Math.round((heap.value / (1024 * 1024)) * 10) / 10;
        }
      }

      const settings = this.store.getSettings();
      const gcIntervalMs = 300_000 + ((Number(rt.tabIndex) || 0) % 8) * 15_000;
      if (Date.now() - (rt.lastGcAt || 0) >= gcIntervalMs) {
        await this.reclaimTabMemory(accountId, { level: 'moderate' }).catch(() => {});
      }

      const multiSessLocked = Boolean(
        rt.multiSessionAlertedAt && (Date.now() - rt.multiSessionAlertedAt) < 10 * 60_000
      );
      const heapLimit = Number(settings.tabHeapLimitMb || 140);
      const privLimit = Number(settings.tabPrivateLimitMb || 350);
      const instMem = (rt.browserPid && this._cachedPoolMem?.byRootPid)
        ? this._cachedPoolMem.byRootPid[String(rt.browserPid)]
        : null;
      const instMaxRendMb = Number(instMem?.maxRendMb || 0);
      if (instMaxRendMb > 0) rt.rendererPrivMb = instMaxRendMb;
      const protectedBattle = this._isProtectedBattle(rt, settings);
      const activeBossWin = settings.bossHkSchedulerEnabled !== false &&
        getBossHkWindow(Date.now(), { prepMinutes: settings.bossHkPrepMinutes || 3, durationMinutes: BOSS_HK_DURATION_MIN }).active;
      const privExceeded = !activeBossWin && privLimit > 0 && instMaxRendMb > privLimit;
      let didReload = false;
      if (!multiSessLocked && !protectedBattle && ((heapLimit > 0 && rt.heapMb > heapLimit) || privExceeded)) {
        rt.overHeapStrikes = (rt.overHeapStrikes || 0) + 1;
        await this.reclaimTabMemory(accountId, { level: 'critical' });
        if (rt.overHeapStrikes >= 2 && ((heapLimit > 0 && rt.heapMb > heapLimit) || privExceeded)) {
          rt.lastReloadAt = Date.now();
          rt.overHeapStrikes = 0;
          await rt.page.evaluate("window.__pcQueryGame ? window.__pcQueryGame('luu', null, 3500) : null").catch(() => null);
          const snap = await rt.page.evaluate('window.__pcSnapshotStorage ? window.__pcSnapshotStorage() : null').catch(() => null);
          if (snap) this.store.saveSessionSnapshot(accountId, snap);
          rt.autoInstalled = false;
          await rt.page.send('Page.reload', { ignoreCache: false }).catch(() => {});
          didReload = true;
          const overWhy = privExceeded
            ? `Private RAM ${Math.round(instMaxRendMb)}MB > ${privLimit}MB`
            : `Heap ${rt.heapMb}MB > ${heapLimit}MB`;
          this._log(accountId, `⚠️ Tab vượt ngưỡng ${overWhy} -> đã lưu server & làm mới giải phóng RAM`, 'warn');
        }
      } else {
        rt.overHeapStrikes = 0;
      }

      const reloadIntervalMs = (settings.softReloadMinutes || 120) * 60_000;
      const wantsTower = accountWantsTower(acc);
      if (
        !didReload &&
        !multiSessLocked &&
        !protectedBattle &&
        wantsTower &&
        rt.autoInstalled &&
        probe.phase === 'IN_GAME' &&
        rt.startedAt &&
        Date.now() - rt.startedAt >= 30_000 &&
        Date.now() - (rt.lastReloadAt || 0) >= 90_000 &&
        Date.now() - (rt.autoInstalledAt || 0) >= 90_000 &&
        rt.lastTelemetryAt > 0 &&
        Date.now() - rt.lastTelemetryAt >= 90_000 &&
        Date.now() - (rt.lastStuckReloadAt || 0) >= 120_000
      ) {
        rt.lastStuckReloadAt = Date.now();
        rt.lastTelemetryAt = Date.now();
        rt.lastReloadAt = Date.now();
        await rt.page.evaluate("window.__pcQueryGame ? window.__pcQueryGame('luu', null, 3000) : null").catch(() => null);
        const snapLag = await rt.page.evaluate('window.__pcSnapshotStorage ? window.__pcSnapshotStorage() : null').catch(() => null);
        if (snapLag) this.store.saveSessionSnapshot(accountId, snapLag);
        rt.autoInstalled = false;
        await rt.page.send('Page.reload', { ignoreCache: false }).catch(() => {});
        didReload = true;
        this._log(accountId, `🔄 [${acc.username}] Phát hiện lag/treo khi Leo Tháp (>90s không phản hồi) -> tự tải lại cửa sổ acc để vào lại Tháp!`, 'warn');
      }
      if (!didReload && !multiSessLocked && !protectedBattle && !rt.transferInProgress &&
          probe.phase === 'IN_GAME' && rt.status === 'RUNNING' && rt.startedAt &&
          Date.now() - rt.startedAt >= Math.max(3, Number(settings.stallWatchdogMinutes) || 10) * 60_000 &&
          rt.progressChangedAt > 0) {
        const stallMin = Math.max(3, Number(settings.stallWatchdogMinutes) || 10);
        const stallMs = stallMin * 60_000;
        const stalledFor = Date.now() - rt.progressChangedAt;
        if (stalledFor >= stallMs) {
          if (!rt.stallSoftFixedAt) {
            rt.stallSoftFixedAt = Date.now();
            rt.stallAlert = `Đứng tiến trình ${stallMin}p — đã thử gỡ kẹt`;
            await rt.page.evaluate("window.__VLM_PC_BRIDGE__ && window.__VLM_PC_BRIDGE__.triggerQuickAction('unstuck')").catch(() => {});
            this._log(accountId, `⚠️ [${acc.username}] ${stallMin}p không tăng EXP/Vạn/Tầng → thử gỡ kẹt tự động (rời thành / bật đánh / chọn lại map)`, 'warn');
          } else if (Date.now() - rt.stallSoftFixedAt >= 180_000 && Date.now() - (rt.lastStallReloadAt || 0) >= 15 * 60_000) {
            rt.lastStallReloadAt = Date.now();
            rt.progressChangedAt = Date.now();
            rt.stallSoftFixedAt = 0;
            rt.stallAlert = 'Vừa tự Reload do đứng tiến trình';
            await rt.page.evaluate("window.__pcQueryGame ? window.__pcQueryGame('luu', null, 3500) : null").catch(() => null);
            const snapStall = await rt.page.evaluate('window.__pcSnapshotStorage ? window.__pcSnapshotStorage() : null').catch(() => null);
            if (snapStall) this.store.saveSessionSnapshot(accountId, snapStall);
            rt.autoInstalled = false;
            await rt.page.send('Page.reload', { ignoreCache: false }).catch(() => {});
            didReload = true;
            this._log(accountId, `🔄 [${acc.username}] Vẫn đứng tiến trình sau gỡ kẹt (+3p) → đã lưu server & tự tải lại tab!`, 'warn');
          }
        }
      }
      if (!didReload && !multiSessLocked && !protectedBattle && rt.lastReloadAt && Date.now() - rt.lastReloadAt >= reloadIntervalMs) {
        const towerHpPct = rt.telemetry?.towerEnemyHpPct;
        const inHighTowerMidBoss = Boolean(
          rt.telemetry?.inTower &&
          (rt.towerAbsFloor || 0) >= 1000 &&
          typeof towerHpPct === 'number' &&
          towerHpPct > 0 &&
          towerHpPct <= 85
        );
        if (inHighTowerMidBoss && Date.now() < (rt.softReloadDeferredUntil || (Date.now() + 15 * 60_000))) {
          if (!rt.softReloadDeferredUntil) rt.softReloadDeferredUntil = Date.now() + 15 * 60_000;
          rt.lastReloadAt = Date.now() - Math.max(0, reloadIntervalMs - 2 * 60_000);
        } else {
          rt.softReloadDeferredUntil = 0;
          const f5Check = await rt.page.evaluate("window.__pcQueryGame ? window.__pcQueryGame('f5', null, 3500) : null").catch(() => null);
          if (f5Check && f5Check.ok === false) {
            this._log(accountId, `⏳ Hoãn làm mới RAM (${f5Check.why || 'đang bận'})`);
            rt.lastReloadAt = Date.now() - Math.max(0, reloadIntervalMs - 5 * 60_000);
          } else {
            rt.lastReloadAt = Date.now();
            rt.overHeapStrikes = 0;
            await rt.page.evaluate("window.__pcQueryGame ? window.__pcQueryGame('luu', null, 3500) : null").catch(() => null);
            const snap = await rt.page.evaluate('window.__pcSnapshotStorage ? window.__pcSnapshotStorage() : null').catch(() => null);
            if (snap) this.store.saveSessionSnapshot(accountId, snap);
            rt.autoInstalled = false;
            await rt.page.send('HeapProfiler.collectGarbage').catch(() => {});
            await rt.page.send('Page.reload', { ignoreCache: false }).catch(() => {});
            this._log(accountId, 'Soft-reload an toàn (đã lưu server) để giải phóng RAM');
          }
        }
      }
    } catch (err) {
      if (rt.status !== 'PAUSED_VISIBLE' && rt.status !== 'STOPPED') {
        rt.evalFailStreak = (rt.evalFailStreak || 0) + 1;
        const msgStr = String(err.message || '');
        const isCdpBroken = /CDP not connected|Target closed|Session closed|WebSocket|connection closed/i.test(msgStr);
        const protectedBattle = this._isProtectedBattle(rt);
        const telemetryFresh = rt.lastTelemetryAt > 0 && (Date.now() - rt.lastTelemetryAt) < 60_000;
        if (!isCdpBroken && (protectedBattle || telemetryFresh)) {
          if (telemetryFresh) rt.evalFailStreak = 0;
          return;
        }
        // Only surface CDP timeout to UI after 2 consecutive strikes so single-tick GC jitter doesn't paint RUNNING tabs red
        if (isCdpBroken || rt.evalFailStreak >= 2) {
          rt.error = msgStr;
        }
        if ((isCdpBroken || rt.evalFailStreak >= 8) && !rt.cdpRecovering && !rt.manualPaused &&
            Date.now() - (rt.lastCdpRecoverAt || 0) >= (isCdpBroken ? 20_000 : 120_000)) {
          rt.cdpRecovering = true;
          rt.lastCdpRecoverAt = Date.now();
          this._log(accountId, `⚠️ [${acc?.username || accountId}] Lỗi kết nối/treo tab (${msgStr}) -> tự khởi động lại cửa sổ acc để vào lại game!`, 'warn');
          setTimeout(async () => {
            try {
              if (rt.status !== 'PAUSED_VISIBLE' && !rt.manualPaused && !this.manualPausedIds.has(accountId)) {
                await this.stopAccount(accountId, { gracefulLogout: false }).catch(() => {});
                await new Promise((r) => setTimeout(r, 900));
                if (!rt.manualPaused && !this.manualPausedIds.has(accountId)) {
                  await this.startAccount(accountId, { bypassStagger: true }).catch(() => {});
                }
              }
            } finally {
              rt.cdpRecovering = false;
            }
          }, 250);
        } else if (rt.evalFailStreak === 5 && rt.page && Date.now() - (rt.lastStuckReloadAt || 0) >= 90_000) {
          rt.lastStuckReloadAt = Date.now();
          rt.autoInstalled = false;
          await rt.page.send('Page.reload', { ignoreCache: false }).catch(() => {});
          this._log(accountId, `🔄 [${acc?.username || accountId}] Tab lag phản hồi chậm (5 nhịp, mất telemetry) -> tự tải lại cửa sổ acc`, 'warn');
        }
      }
    } finally {
      rt._polling = false;
    }
  }

  async runTransferForClone(cloneId) {
    return this.runTransferForAccount(cloneId);
  }

  async runTransferForAccount(accountId, options = {}) {
    const acc = this.store.getAccount(accountId);
    const rt = this._getRuntime(accountId);
    const trHandle = this._getActiveHandle(rt);
    if (!acc || !trHandle) {
      return { ok: false, error: 'Tài khoản chưa sẵn sàng trong game' };
    }
    if (!options.manual && acc.role !== 'MAIN' && this.store.getSettings().humanMode) {
      const lastSent = Number(this._lastHumanMailAt || 0);
      const minGap = 45_000 + Math.floor(Math.random() * 65_000);
      if (lastSent > 0 && Date.now() - lastSent < minGap) {
        return { ok: false, skipped: true, reason: 'human_mode_mail_spacing' };
      }
      this._lastHumanMailAt = Date.now();
    }

    const smartTgdState = String(rt.telemetry?.smartTgdState || '');
    if (!options?.manual && acc.role !== 'MAIN' && acc.autoConfig?.theGiaoDich &&
        ['WAIT_NOON', 'HOLD_NEXT_CYCLE'].includes(smartTgdState)) {
      const skipMsg = rt.telemetry?.smartTgdNote || 'Thẻ GD thông minh đang giữ KNB sang lượt mới';
      this._log(accountId, `🛡️ [${acc.username}] ${skipMsg} — giữ KNB trên acc, chưa gửi Thư.`, 'info');
      rt.lastTransferAt = Date.now();
      return { ok: true, skipped: true, reason: skipMsg, sentKnb: 0, sentItems: 0 };
    }

    if (rt.transferInProgress) {
      return { ok: false, error: 'Đang thực hiện dồn thư trên tab này...' };
    }

    const isMain = acc.role === 'MAIN';
    const captainOf = this._isProxyCaptain(acc);
    const humanize = acc.transferConfig?.humanizeTransfer !== false;
    const isAutoHuman = !options.manual && humanize;
    if (!options.manual && captainOf) {
      if (!acc.transferConfig?.captainAutoForward) {
        rt.lastTransferAt = Date.now();
        return { ok: true, skipped: true, reason: 'captain_manual_only', sentKnb: 0, sentItems: 0 };
      }
      if (rt.captainRelayHoldUntil > Date.now()) {
        return { ok: true, skipped: true, reason: 'captain_relay_hold', sentKnb: 0, sentItems: 0 };
      }
    }
    const targetChar = this._resolveTargetMainCharName(acc);
    if (!isMain && !targetChar) {
      return { ok: false, error: 'Chưa xác định được tên nhân vật nhận Thư (Main / Đội trưởng)' };
    }
    if (isAutoHuman && targetChar) {
      const normRecip = this._normCharName(targetChar);
      const prevRecip = this._recipientLastMailAt.get(normRecip);
      if (prevRecip && (Date.now() - prevRecip.at) < prevRecip.nextGapMs) {
        return { ok: true, skipped: true, reason: 'recipient_human_spacing', sentKnb: 0, sentItems: 0 };
      }
    }

    const prevStatus = rt.status;
    rt.transferInProgress = true;
    rt.status = 'TRANSFERRING';
    this._emitState();
    try {
      let claimed = 0;
      if (isMain || captainOf) {
        try {
          const claimRes = await trHandle.evaluate(buildMainClaimMailScript({ humanize }), true, 45000);
          claimed = Number(claimRes?.claimed || 0);
          if (claimed > 0) {
            rt.lastMailClaimedAt = Date.now();
            this._log(accountId, `📬 ${isMain ? 'Nick Chính' : 'Đội trưởng'} đã nhận ${claimed} thư tài nguyên!`, 'success');
          }
          if (isMain) {
            await this._unpackMainHkmpShardsOnPage(acc, rt);
          }
        } catch {}
        await new Promise((r) => setTimeout(r, isAutoHuman ? (1500 + Math.floor(Math.random() * 2500)) : 800));
        if (isMain && !targetChar) {
          rt.lastTransferAt = Date.now();
          return {
            ok: true,
            claimed,
            sentKnb: 0,
            sentItems: 0,
            note: 'Main chỉ nhận thư (chưa điền tên nhân vật gửi đi)'
          };
        }
      }

      let totalKnb = 0;
      let totalItems = 0;
      let batches = 0;
      let lastRes = null;
      const intervalMs = Math.max(10, Number(acc.transferConfig?.intervalMinutes) || 60) * 60_000;
      const maxBatches = isAutoHuman ? 2 : 5;
      while (batches < maxBatches) {
        const batchMaxItems = isAutoHuman ? (3 + Math.floor(Math.random() * 5)) : 10;
        const res = await trHandle.evaluate(buildCloneSendMailScript({
          targetMainCharName: targetChar,
          keepKnb: acc.transferConfig?.keepKnb ?? 0,
          sendKnbThreshold: acc.transferConfig?.sendKnbThreshold ?? 1000,
          categories: acc.transferConfig?.categories,
          note: pickHumanMailNote(),
          humanize: isAutoHuman,
          maxItems: batchMaxItems
        }), true, 45000);
        lastRes = res;
        if (!res || !res.ok || res.skipped) break;
        if (typeof res.knbAfter === 'number' && res.knbAfter >= 0) {
          rt.knb = res.knbAfter;
        }
        totalKnb += Number(res.sentKnb || 0);
        totalItems += Number(res.sentItems || 0);
        batches++;
        if (res.sentItems < batchMaxItems) break;
        await new Promise((r) => setTimeout(r, isAutoHuman ? (4000 + Math.floor(Math.random() * 7000)) : 800));
      }

      if (lastRes && !lastRes.ok && totalKnb === 0 && totalItems === 0) {
        // Back off 5 minutes on real send failure instead of spamming or recording phantom stats
        rt.lastTransferAt = Date.now() - Math.max(0, intervalMs - 300_000);
        rt.nextTransferAt = Date.now() + 300_000;
        this._log(accountId, `⚠️ Dồn Thư thất bại: ${lastRes.error || 'không rõ nguyên nhân'}`, 'warn');
        return { ok: false, error: lastRes.error || 'Gửi thư thất bại' };
      }

      rt.lastTransferAt = Date.now();
      rt.nextTransferAt = Date.now() + Math.round(intervalMs * (humanize ? (0.7 + Math.random() * 0.6) : 1));
      if (totalKnb > 0 || totalItems > 0) {
        this._recipientLastMailAt.set(this._normCharName(targetChar), {
          at: Date.now(),
          nextGapMs: (180 + Math.floor(Math.random() * 300)) * 1000
        });
        const targetAcc = this.store.listAccounts().find((a) => {
          const nm = a.charName || this.workers.get(a.id)?.charName || '';
          return nm && this._normCharName(nm) === this._normCharName(targetChar);
        });
        if (targetAcc && this._isProxyCaptain(targetAcc)) {
          const tRt = this._getRuntime(targetAcc.id);
          tRt.captainRelayHoldUntil = Date.now() + (15 + Math.floor(Math.random() * 31)) * 60_000;
        }
        this.store.recordTransferStats(accountId, { knb: totalKnb, items: totalItems });
        if (totalKnb > 0) {
          const { vnDate: tVnDate } = getVnClock();
          this.store.recordKnbLedger(accountId, tVnDate, { mailSentKnb: totalKnb });
        }
        if (isMain) {
          this._log(accountId, `📦 Nick Chính đã dồn Thư đi [${targetChar}]: ${totalKnb.toLocaleString('vi-VN')} KNB không khóa + ${totalItems} vật phẩm`, 'success');
        } else {
          this._log(accountId, `📦 Đã gửi Thư về [${targetChar}]: ${totalKnb.toLocaleString('vi-VN')} KNB không khóa + ${totalItems} vật phẩm`, 'success');
          if (!isAutoHuman) {
            const hasRunningMain = this.store.listAccounts().some((a) => {
              if (a.role !== 'MAIN') return false;
              const mRt = this.workers.get(a.id);
              return Boolean(this._getActiveHandle(mRt));
            });
            if (hasRunningMain) {
              await this.claimAllOnMains();
            } else {
              this.pendingMainMailSweep = true;
            }
          }
        }
      } else {
        this._log(accountId, 'Kiểm tra dồn tài nguyên: chưa đủ ngưỡng KNB không khóa / không có đồ cần gửi');
      }
      return { ok: true, claimed, sentKnb: totalKnb, sentItems: totalItems };
    } finally {
      rt.transferInProgress = false;
      if (rt.status === 'TRANSFERRING') rt.status = prevStatus === 'PAUSED_VISIBLE' ? 'PAUSED_VISIBLE' : 'RUNNING';
      this._emitState();
    }
  }

  async claimAllOnMains() {
    const mains = this.store.listAccounts().filter((a) => a.role === 'MAIN');
    const results = [];
    for (const main of mains) {
      const rt = this.workers.get(main.id);
      const handle = this._getActiveHandle(rt);
      if (!handle) continue;
      try {
        const res = await handle.evaluate(buildMainClaimMailScript(), true, 35000);
        if (res?.claimed > 0) {
          this._log(main.id, `📬 Nick Chính đã nhận ${res.claimed} thư tài nguyên từ Clone!`, 'success');
        }
        const unpackRes = await this._unpackMainHkmpShardsOnPage(main, rt);
        results.push({ accountId: main.id, ...res, unpackedPacks: unpackRes.unpackedPacks || 0, unpackedShards: unpackRes.unpackedShards || 0 });
      } catch (err) {
        results.push({ accountId: main.id, ok: false, error: err.message });
      }
    }
    return results;
  }

  _buildTownChoresPolicy(acc) {
    const isMain = acc?.role === 'MAIN';
    const transferEnabled = Boolean(acc?.transferConfig?.enabled);
    const skipCats = (isMain || !transferEnabled)
      ? []
      : (Array.isArray(acc?.transferConfig?.categories) ? acc.transferConfig.categories.map((c) => String(c || '').toLowerCase()) : []);
    const settings = this.store.getSettings();
    return {
      isMain,
      allowUnpackHkmp: true,
      allowOpenHorseChests: Boolean(settings.horseAutoOpenChests || settings.horseShareEnabled),
      skipCats
    };
  }

  _buildAutoConfigPayload(acc, rt = null, extra = {}) {
    const { vnDate } = getVnClock();
    let startFloor = 0;
    if (rt && rt.towerTrackDate === vnDate && Number(rt.towerStartFloorToday) > 0) {
      startFloor = Math.floor(Number(rt.towerStartFloorToday));
    } else if (acc?.dailyProgress?.towerFloorDate === vnDate && Number(acc.dailyProgress.towerStartFloorToday) > 0) {
      startFloor = Math.floor(Number(acc.dailyProgress.towerStartFloorToday));
    }
    const srvCappedToday = acc?.dailyProgress?.towerServerCappedDate === vnDate;
    const rawSrvCap = Math.floor(Number(acc?.dailyProgress?.towerServerCapCount) || 0);
    const srvCapCount = srvCappedToday ? (rawSrvCap > 0 ? rawSrvCap : 500) : 0;
    return {
      ...(acc?.autoConfig || {}),
      ...(startFloor > 0 ? { _towerStartFloorToday: startFloor, _towerFloorDate: vnDate } : {}),
      ...(srvCappedToday ? { _towerServerCappedDate: vnDate, _towerServerCapCount: srvCapCount } : {}),
      ...extra
    };
  }

  async pushAutoConfigToRunning(accountId) {
    const acc = this.store.getAccount(accountId);
    const rt = this.workers.get(accountId);
    if (!acc || !rt) return;
    if (rt.status === 'PAUSED_VISIBLE' && rt.visibleHandle) {
      await rt.visibleHandle.evaluate(
        buildPushAutoConfigScript({
          autoConfig: this._buildAutoConfigPayload(acc, rt, { treoMayToiManHinh: false }),
          immediate: true
        })
      );
      this._log(accountId, 'Đã cập nhật cấu hình Auto tức thì vào cửa sổ Xem');
      return;
    }
    if (!rt.page || rt.status !== 'RUNNING') return;
    await rt.page.evaluate(buildPushAutoConfigScript({
      autoConfig: this._buildAutoConfigPayload(acc, rt, { humanMode: Boolean(this.store.getSettings().humanMode) }),
      immediate: true
    }), false);
    this._log(accountId, 'Đã cập nhật cấu hình Auto tức thì');
  }

  /**
   * Starts Shift Scheduler across all Proxy Groups (enforcing <= 2 acc/IP automatically).
   */
  async startAllWithShiftPlan() {
    this.manualPausedIds.clear();
    for (const rt of this.workers.values()) {
      rt.manualPaused = false;
    }
    this.schedulerRunning = true;
    await this.socksBridge.syncAll(this.store.listProxyGroups()).catch(() => {});
    this._ensureLoops();
    this._ensureAutoWarpAsync();
    const settings = this.store.getSettings();
    if (settings.schedulerMode === 'FIXED_SHIFT') {
      const topo = this._getEffectiveTopology();
      const plan = buildShiftPlan(
        topo.accounts,
        topo.proxyGroups,
        this._getEffectiveSettings(settings)
      );

      for (const [groupId, gp] of plan.entries()) {
        if (gp.shifts.length === 0) continue;
        if (!this.shiftState.has(groupId)) {
          this.shiftState.set(groupId, { currentShiftIdx: 0, startedAt: Date.now() });
        }
        const st = this.shiftState.get(groupId);
        const activeShift = gp.shifts[st.currentShiftIdx % gp.shifts.length] || [];
        const mainsFirst = activeShift.filter((a) => a.role === 'MAIN');
        const clonesAfter = activeShift.filter((a) => a.role !== 'MAIN');
        for (const acc of mainsFirst) {
          this.startAccount(acc.id, { bypassStagger: true }).catch(() => {});
        }
        for (const acc of clonesAfter) {
          this.startAccount(acc.id).catch(() => {});
        }
      }
      this._log(null, 'Đã khởi động điều phối Xoay Ca cố định (giới hạn an toàn <= 2 acc/IP)');
      this._emitState();
      return;
    }

    await this._runSchedulerStep().catch(() => {});
    const modeLabel = settings.schedulerMode === 'KEEP_ALL_RUNNING'
      ? 'Đã khởi động điều phối Duy trì chạy tất cả các acc (tôn trọng <= X acc/IP & ngưỡng máy)'
      : 'Đã khởi động điều phối Cuốn Chiếu + Boss HK (giới hạn an toàn <= 2 acc/IP)';
    this._log(null, modeLabel);
    this._emitState();
  }

  async rotateProxyGroupShift(groupId) {
    const topo = this._getEffectiveTopology();
    const plan = buildShiftPlan(
      topo.accounts,
      topo.proxyGroups,
      this._getEffectiveSettings(this.store.getSettings())
    );
    const gp = plan.get(groupId);
    if (!gp || gp.shifts.length <= 1) {
      throw new Error('Nhóm IP này chỉ có 1 ca (<= 2 acc), không cần xoay ca.');
    }

    const cur = this.shiftState.get(groupId) || { currentShiftIdx: 0, startedAt: Date.now() };
    const prevShift = gp.shifts[cur.currentShiftIdx % gp.shifts.length] || [];
    const nextIdx = (cur.currentShiftIdx + 1) % gp.shifts.length;
    const nextShift = gp.shifts[nextIdx] || [];
    const nextIds = new Set(nextShift.map((a) => a.id));

    // Funnel & gracefully log out clones leaving rotation (keep pinned MAIN online!)
    for (const acc of prevShift) {
      if (nextIds.has(acc.id)) continue;
      const rt = this.workers.get(acc.id);
      if (rt && rt.page && rt.status === 'RUNNING') {
        if (acc.role === 'CLONE' && acc.transferConfig?.transferAfterDaily !== false) {
          await this.runTransferForClone(acc.id).catch(() => {});
        }
        await this.stopAccount(acc.id, { gracefulLogout: true });
      }
    }

    this.shiftState.set(groupId, { currentShiftIdx: nextIdx, startedAt: Date.now() });
    this._log(null, `🔄 Nhóm "${gp.groupName}" chuyển sang Ca ${nextIdx + 1}/${gp.shifts.length}`);

    for (const acc of nextShift) {
      if (this.manualPausedIds.has(acc.id)) continue;
      const rt = this.workers.get(acc.id);
      if (!rt || rt.status === 'STOPPED' || rt.status === 'ERROR') {
        this.startAccount(acc.id).catch(() => {});
      }
    }
    this._emitState();
  }

  async stopAll() {
    this.schedulerRunning = false;
    this._launchGen++;
    this._loginQueuesByGroup.clear();
    this._ipCooldownUntil.clear();
    this._sharedDirectCapHint = null;
    const running = [...this.workers.keys()];
    await Promise.all(running.map((id) => this.stopAccount(id, { gracefulLogout: false })));
    for (const proc of [...this._visibleProcs]) {
      try {
        if (proc && proc.exitCode === null && proc.pid) {
          if (process.platform === 'win32') {
            await new Promise((r) => execFile('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true }, () => r()));
          } else {
            try { proc.kill('SIGKILL'); } catch {}
          }
        }
      } catch {}
    }
    this._visibleProcs.clear();
    await this.pool.shutdownAll();
    await this.autoWarp.stopAll().catch(() => {});
    await this.socksBridge.stopAll().catch(() => {});
    this._emitState();
  }

  _ensureLoops() {
    if (!this._tickTimer) {
      this._tickTimer = setInterval(() => {
        this._runWatchdogCycle().catch(() => {});
      }, 2500);
    }
    if (!this._snapshotTimer) {
      this._snapshotTimer = setInterval(() => {
        this._saveAllSnapshots().catch(() => {});
      }, 60_000);
    }
    if (!this._memTimer) {
      this._memTimer = setInterval(() => {
        this.pool.getPoolMemoryStats(false).then((m) => {
          this._cachedPoolMem = m;
          this._emitState();
        }).catch(() => {});
      }, 12_000);
    }
    if (!this._marketSellTimer) {
      this._marketSellTimer = setInterval(() => {
        this.runMarketShardSellScan().catch(() => {});
      }, 5_000);
    }
  }

  async _runWatchdogCycle() {
    if (this._watchdogBusy) return;
    this._watchdogBusy = true;
    try {
      const runningIds = [];
      for (const [id, rt] of this.workers.entries()) {
        if (['LOGGING_IN', 'RUNNING'].includes(rt.status)) runningIds.push(id);
      }
      // Race poll batch against a 3.5s soft cap; slow tabs stay protected by per-worker rt._polling lock without stalling logins/scheduler
      await Promise.race([
        Promise.allSettled(runningIds.map((id) => this._pollWorker(id))),
        new Promise((r) => setTimeout(r, 3500))
      ]);

      if (this.schedulerRunning) {
        const hasManaged = this.autoWarp.getActiveProxyGroups().length > 0 || this.autoWarp.customTunnels.size > 0;
        if (hasManaged && Date.now() - this._lastWarpHealthCheckAt >= 60_000) {
          this._lastWarpHealthCheckAt = Date.now();
          this.autoWarp.checkHealthAndRecover().catch(() => {});
          if (this.autoWarp.maybeProbeExpandCaps()) {
            this._runSchedulerStep().catch(() => {});
          }
        }
        await this._runSchedulerStep().catch(() => {});
        this._maybeRunGoldRebalance().catch(() => {});
        this._maybeRunGoldSetShare({ manual: false }).catch(() => {});
        this._maybeRunHorseShare({ manual: false }).catch(() => {});
      }

      if (runningIds.length > 0) {
        this._emitState();
      }
      this._maybeAutoRecoverProxyDead();
    } finally {
      this._watchdogBusy = false;
    }
  }

  _maybeAutoRecoverProxyDead() {
    const now = Date.now();
    const backoffs = [45_000, 60_000, 90_000, 120_000, 180_000];
    const groups = this.store.listProxyGroups();
    for (const acc of this.store.listAccounts()) {
      if (!acc.enabled) continue;
      const rt = this.workers.get(acc.id);
      if (!rt) continue;
      if (rt.status !== 'ERROR' || !rt.proxyDead || rt.manualPaused || this.manualPausedIds?.has(acc.id)) {
        if (rt.status === 'RUNNING') {
          rt.proxyProbeAttempts = 0;
          rt.nextProxyProbeAt = 0;
        }
        continue;
      }
      if (now < (rt.nextProxyProbeAt || 0)) continue;
      const attempt = Number(rt.proxyProbeAttempts || 0);
      rt.proxyProbeAttempts = attempt + 1;
      rt.nextProxyProbeAt = now + backoffs[Math.min(attempt, backoffs.length - 1)];

      const wantProxyId = String(acc.proxyGroupId || 'direct').trim() || 'direct';
      if (wantProxyId === 'direct') continue;
      const rawGroup = groups.find((g) => g.id === wantProxyId);
      if (!rawGroup?.proxyUrl) continue;
      let host = '';
      let port = 0;
      try {
        const u = new URL(rawGroup.proxyUrl);
        host = u.hostname;
        port = Number(u.port) || (u.protocol === 'socks5:' ? 1080 : (u.protocol === 'https:' ? 443 : 80));
      } catch {
        continue;
      }
      probeTcpReachable(host, port, 3500).then((res) => {
        if (!res?.ok) return;
        const cur = this.workers.get(acc.id);
        if (!cur || cur.status !== 'ERROR' || !cur.proxyDead || cur.manualPaused || this.manualPausedIds?.has(acc.id)) return;
        cur.proxyProbeAttempts = 0;
        cur.nextProxyProbeAt = 0;
        this._log(acc.id, `✅ [${acc.username}] Proxy đã kết nối lại — tự động khởi động lại tài khoản!`, 'success');
        this.startAccount(acc.id, { bypassStagger: true }).catch(() => {});
      }).catch(() => {});
    }
  }

  _getPausedIdsSet() {
    const paused = new Set();
    for (const [id, rt] of this.workers.entries()) {
      if (rt?.status === 'PAUSED_VISIBLE') paused.add(id);
    }
    return paused;
  }

  _getManualPausedIdsSet() {
    const res = new Set(this.manualPausedIds);
    for (const [id, rt] of this.workers.entries()) {
      if (rt?.manualPaused) res.add(id);
    }
    return res;
  }

  _hasClearedBossSlot(acc, rt, bossWin, vnDate) {
    const targetSlotId = normalizeSlotId(bossWin?.slotId || '');
    if (!targetSlotId) return false;
    const persistedMatch =
      acc.dailyProgress?.bossHkKillsDate === vnDate &&
      (acc.dailyProgress.bossHkSlotsDone || []).some((s) => normalizeSlotId(s) === targetSlotId);
    const liveMatch = normalizeSlotId(rt?.telemetry?.bossHkClearedSlot || '') === targetSlotId;
    return persistedMatch || liveMatch;
  }

  _checkVnMidnightRollover(vnDate = '') {
    const d = String(vnDate || getVnClock().vnDate);
    if (!this.store.rolloverDailyStatsIfNeeded(d)) return false;
    this._recordedMissSlotIds.clear();
    this._bossTimedOutIds.clear();
    this._bossTimedOutSlotId = '';
    this._completedBossSlotId = '';
    this._bossKillStats = { date: d, todayDurationsSec: [] };
    this._towerSlowCooldownUntil.clear();
    for (const rt of this.workers.values()) {
      if (rt) {
        rt.towerTrackDate = d;
        rt.towerLatestFloor = -1;
        rt.towerBaseFloor = -1;
        rt.keepAllDoneLoggedDate = '';
      }
    }
    this._log(null, `🌅 Sang ngày mới (${d} · 00:00 VN) — Đã tự động reset toàn bộ thống kê ngày, KNB dồn ngày & Boss HK!`, 'success');
    this._emitState();
    return true;
  }

  async _runSchedulerStep() {
    const vnClock = getVnClock();
    this._checkVnMidnightRollover(vnClock.vnDate);
    const rawSettings = this.store.getSettings();
    this._ensureAutoWarpAsync();
    const topo = this._getEffectiveTopology();
    const accounts = topo.accounts;
    const proxyGroups = topo.proxyGroups;
    const settings = this._getEffectiveSettings(rawSettings);
    const activeAdHocBoss = this._adHocBossWindow && Date.now() < (Number(this._adHocBossWindow.endsAt) || 0)
      ? this._adHocBossWindow
      : null;
    const bossWin = settings.bossHkSchedulerEnabled !== false
      ? getBossHkWindow(Date.now(), { prepMinutes: settings.bossHkPrepMinutes || 3, durationMinutes: BOSS_HK_DURATION_MIN, adHocWindow: activeAdHocBoss })
      : { active: false, phase: 'IDLE', slotId: '' };

    if (!bossWin.active && this._completedBossSlotId) {
      this._completedBossSlotId = '';
    }

    const useBossWindow = bossWin.active && this._completedBossSlotId !== bossWin.slotId;
    if (!useBossWindow) {
      this._maybeTriggerVuotAiSchedule(vnClock);
    }

    // Branch 1: Boss Hoàng Kim Preemption (30m relay, Auto Party Farm, Methods A & B)
    if (useBossWindow) {
      if (this._bossTimedOutSlotId !== bossWin.slotId) {
        this._bossTimedOutSlotId = bossWin.slotId;
        this._bossTimedOutIds.clear();
      }
      let pausedIds = this._getPausedIdsSet();
      const manualPausedIds = this._getManualPausedIdsSet();
      let activeNonPaused = this.getRunningAccountsList().filter((a) => !pausedIds.has(a.id));
      let wavePlan = selectBossHkWavePlan({
        accounts,
        runningAccounts: activeNonPaused,
        pausedIds,
        manualPausedIds,
        timedOutIds: this._bossTimedOutIds,
        proxyGroups,
        settings,
        bossWindow: bossWin,
        vnDate: vnClock.vnDate
      });

      if (wavePlan.totalEnabled > 0 && wavePlan.pendingCount === 0) {
        this._completedBossSlotId = bossWin.slotId;
        this._log(
          null,
          `🏆 Hoàn thành Boss HK ${bossWin.label} cho 100% tài khoản (${wavePlan.doneCount}/${wavePlan.totalEnabled}) sớm → chuyển ngay sang quét nhật ký & chạy lại!`
        );
      } else {
        if (this._lastBossSlotId !== bossWin.slotId || this._lastBossMode !== wavePlan.effectiveMode) {
          this._lastBossSlotId = bossWin.slotId;
          this._lastBossMode = wavePlan.effectiveMode;
          const modeDesc = wavePlan.effectiveMode === 'ALL_GROUPS_BURST'
            ? 'Phương án B: Bung đa Proxy'
            : 'Phương án A: Tiếp sức từng đợt 1 IP';
          this._log(
            null,
            `👹 Khung giờ Boss Hoàng Kim ${bossWin.label} (30p · Luyện công tổ đội · ${modeDesc}) — ${wavePlan.doneCount}/${wavePlan.totalEnabled} acc đã xong`
          );
        }

        const maxFightMin = Math.max(0, Number(settings.bossHkMaxFightMinutes ?? 0));
        const maxFightMs = maxFightMin * 60_000;
        const stopTargetIds = new Set(wavePlan.toStop.map((a) => a.id));
        const hasOfflineWaiting = (wavePlan.pendingQueueIds?.length || 0) > 0;

        for (const acc of activeNonPaused) {
          const rt = this._getRuntime(acc.id);
          if (rt.bossSlotTrackedId !== bossWin.slotId) {
            rt.bossSlotTrackedId = bossWin.slotId;
            rt.bossSlotStartedAt = 0;
          }
          if (bossWin.phase === 'FIGHT' && rt.status === 'RUNNING' && !rt.bossSlotStartedAt) {
            rt.bossSlotStartedAt = Date.now();
          }
          if (rt.finishingOut || rt.status !== 'RUNNING') continue;

          const clearedByTelemetryOrDb = this._hasClearedBossSlot(acc, rt, bossWin, vnClock.vnDate);
          if (clearedByTelemetryOrDb) {
            this.store.markAccountBossSlotDone(acc.id, bossWin.slotId, vnClock.vnDate);
            this._recordBossKillDuration(acc.id, bossWin.slotId, rt, vnClock.vnDate);
          }
          const timedOutFight =
            maxFightMin > 0 &&
            hasOfflineWaiting &&
            bossWin.phase === 'FIGHT' &&
            wavePlan.pendingCount > 0 &&
            rt.bossSlotStartedAt > 0 &&
            (Date.now() - rt.bossSlotStartedAt) >= maxFightMs;
          if (timedOutFight) {
            this._bossTimedOutIds.add(acc.id);
          }
          const clearedNow = clearedByTelemetryOrDb || timedOutFight || stopTargetIds.has(acc.id);

          // Trong 30p Boss HK: chỉ out nhường slot khi thực sự còn acc đợi ngoài hàng chờ (pendingQueueIds > 0)
          if (clearedNow && hasOfflineWaiting) {
            rt.finishingOut = true;
            await this.stopAccount(acc.id, { gracefulLogout: true, allowUyThac: false }).catch(() => {});
            this._log(
              acc.id,
              timedOutFight && !clearedByTelemetryOrDb
                ? `⏱ [${acc.username}] Đánh Boss HK ${bossWin.label} quá ${maxFightMin}p → tạm đẩy cuối hàng chờ nhường slot!`
                : `👹 [${acc.username}] Đã hạ Boss HK ${bossWin.label} → out ngay nhường slot (${wavePlan.doneCount}/${wavePlan.totalEnabled})!`
            );
          }
        }

        // Recompute plan after stops so freed slots are immediately filled
        const topoAfterStop = this._getEffectiveTopology();
        pausedIds = this._getPausedIdsSet();
        activeNonPaused = this.getRunningAccountsList().filter((a) => !pausedIds.has(a.id));
        wavePlan = selectBossHkWavePlan({
          accounts: topoAfterStop.accounts,
          runningAccounts: activeNonPaused,
          pausedIds,
          manualPausedIds: this._getManualPausedIdsSet(),
          timedOutIds: this._bossTimedOutIds,
          proxyGroups: topoAfterStop.proxyGroups,
          settings: this._getEffectiveSettings(rawSettings),
          bossWindow: bossWin,
          vnDate: vnClock.vnDate
        });

        for (const acc of wavePlan.toStart) {
          this.startAccount(acc.id, { maxTabsOverride: wavePlan.globalBossCap }).catch(() => {});
        }
        return;
      }
    }

    // Branch 2: Normal Hours (outside Boss HK window or finished 100% early)
    for (const slotMin of BOSS_HK_SLOTS_MIN) {
      if (vnClock.curMin >= slotMin + BOSS_HK_DURATION_MIN) {
        const pastSlotId = `${vnClock.vnDate}_${slotMin}`;
        if (!this._recordedMissSlotIds.has(pastSlotId)) {
          this._recordedMissSlotIds.add(pastSlotId);
          this._recordMissedBossSlots(pastSlotId, vnClock, accounts, effProxyGroups, settings);
        }
      }
    }

    const justExitedBoss = Boolean(this._lastBossSlotId);
    if (justExitedBoss) {
      this._lastBossSlotId = '';
      this._lastBossMode = '';
      this._bossTimedOutIds.clear();
      this._bossTimedOutSlotId = '';
      this._log(null, '✅ Kết thúc khung giờ Boss HK → quét lại nhật ký ngày, mở lại acc Giữ chạy & các acc chưa xong việc ngày');
      if (settings.schedulerMode === 'DYNAMIC_QUEUE' || (settings.schedulerMode === 'FIXED_SHIFT' && settings.smartScale8to16)) {
        const pausedNow = this._getPausedIdsSet();
        const latestNow = this.store.listAccounts();
        for (const acc of latestNow) {
          if (pausedNow.has(acc.id)) continue;
          const rt = this.workers.get(acc.id);
          if (!rt || !['STARTING', 'LOGGING_IN', 'RUNNING'].includes(rt.status) || rt.finishingOut) continue;
          const isDoneToday = acc.dailyProgress?.farmDoneDate === vnClock.vnDate && (!accountWantsTower(acc) || acc.dailyProgress?.towerDoneDate === vnClock.vnDate);
          const keepPinned = Boolean(acc.keepRunningAfterDaily) || (acc.role === 'MAIN' && settings.mainYieldSlotWhenDone === false);
          if (isDoneToday && !keepPinned) {
            rt.finishingOut = true;
            if (rt.status === 'RUNNING' && acc.transferConfig?.enabled && Date.now() - (rt.startedAt || 0) >= 30_000) {
              await this.runTransferForAccount(acc.id).catch(() => {});
            }
            await this.stopAccount(acc.id, { gracefulLogout: true }).catch(() => {});
            this._log(acc.id, `🔄 [Hậu Boss] [${acc.username}] Đã xong HĐ ngày (không Giữ chạy) → nhường slot / co tab tiết kiệm RAM`);
          }
        }
      }
    }

    if (settings.schedulerMode === 'FIXED_SHIFT') {
      if (settings.smartScale8to16) {
        const pausedScale = this._getPausedIdsSet();
        for (const acc of accounts) {
          if (pausedScale.has(acc.id)) continue;
          const rt = this.workers.get(acc.id);
          if (!rt || rt.status !== 'RUNNING' || rt.finishingOut) continue;
          if (acc.keepRunningAfterDaily || (acc.role === 'MAIN' && settings.mainYieldSlotWhenDone === false)) continue;
          const fullDoneToday = acc.dailyProgress?.farmDoneDate === vnClock.vnDate && (!accountWantsTower(acc) || acc.dailyProgress?.towerDoneDate === vnClock.vnDate);
          if (fullDoneToday) {
            rt.finishingOut = true;
            if (acc.transferConfig?.enabled && rt.startedAt && Date.now() - rt.startedAt >= 30_000) {
              await this.runTransferForAccount(acc.id).catch(() => {});
            }
            await this.stopAccount(acc.id, { gracefulLogout: true }).catch(() => {});
            this._log(acc.id, `📉 [4 <-> 8] [${acc.username}] Đã xong việc ngày → tự thoát giảm RAM/CPU`);
          }
        }
      }
      if (settings.shiftRotationEnabled) {
        const shiftMs = (settings.shiftDurationMinutes || 90) * 60_000;
        const plan = buildShiftPlan(accounts, proxyGroups, settings);
        for (const [groupId, gp] of plan.entries()) {
          if (!gp.needsRotation || gp.shifts.length <= 1) continue;
          const st = this.shiftState.get(groupId);
          if (!st) continue;

          const timeUp = Date.now() - st.startedAt >= shiftMs;
          let allDailyDone = false;
          if (settings.autoSwitchWhenDailyDone) {
            const curBatch = gp.shifts[st.currentShiftIdx % gp.shifts.length] || [];
            const clonesInBatch = curBatch.filter((a) => a.role === 'CLONE');
            allDailyDone = clonesInBatch.length > 0 && clonesInBatch.every((c) => {
              const rt = this.workers.get(c.id);
              const dt = String(rt?.telemetry?.daTauQuest || '');
              return rt?.status === 'RUNNING' && dt.includes('(Xong)');
            });
          }
          if (timeUp || allDailyDone) {
            await this.rotateProxyGroupShift(groupId).catch(() => {});
          }
        }
      }
      return;
    }

    // DYNAMIC_QUEUE & KEEP_ALL_RUNNING modes
    const isKeepAllMode = settings.schedulerMode === 'KEEP_ALL_RUNNING';
    // Step 2a: Trim excess tabs if e.g. Boss HK Burst just finished
    const maxTabs = Number(settings.maxConcurrentTabs || 0);
    if (maxTabs > 0) {
      const currentRunningAll = this.getRunningAccountsList();
      if (currentRunningAll.length > maxTabs) {
        let excess = currentRunningAll.length - maxTabs;
        const candidatesToTrim = [...currentRunningAll].sort((a, b) => {
          const keepDiff = (a.keepRunningAfterDaily ? 1 : 0) - (b.keepRunningAfterDaily ? 1 : 0);
          if (keepDiff !== 0) return keepDiff;
          const aDone = a.dailyProgress?.farmDoneDate === vnClock.vnDate ? 0 : 1;
          const bDone = b.dailyProgress?.farmDoneDate === vnClock.vnDate ? 0 : 1;
          return aDone - bDone;
        });
        for (const acc of candidatesToTrim) {
          if (excess <= 0) break;
          const rt = this._getRuntime(acc.id);
          if (rt.status === 'PAUSED_VISIBLE' || rt.finishingOut) continue;
          if (rt.status === 'RUNNING' && acc.transferConfig?.enabled && Date.now() - (rt.startedAt || 0) >= 30_000) {
            rt.finishingOut = true;
            await this.runTransferForAccount(acc.id).catch(() => {});
          }
          await this.stopAccount(acc.id, { gracefulLogout: true }).catch(() => {});
          excess--;
        }
      }
    }

    // Step 2b: Chế độ Cuốn Chiếu — xong Pha 1 tự dồn Thư & chạy thẳng Pha 2 Leo Tháp không chờ acc khác
    const latestTopo = this._getEffectiveTopology();
    const latestAccounts = latestTopo.accounts;
    const pendingDailyCount = latestAccounts.filter((a) => accountNeedsPhase1Daily(a, vnClock.vnDate)).length;
    const deferTower = false;
    const nextPhaseTag = pendingDailyCount > 0 ? 'DAILY' : 'TOWER';
    if (this._lastPhaseBanner && this._lastPhaseBanner !== nextPhaseTag) {
      this._log(
        null,
        nextPhaseTag === 'TOWER'
          ? '🗼 Pha 1 (HĐ ngày) đã xong 100% → chạy cuốn chiếu & đánh giá tốc độ Leo Tháp!'
          : `📋 Pha 1: Đang chạy ${pendingDailyCount} tài khoản HĐ ngày (xong acc nào vào tiếp Pha 2 cuốn chiếu ngay)`,
        'success'
      );
    }
    this._lastPhaseBanner = nextPhaseTag;

    for (const acc of latestAccounts) {
      const rt = this.workers.get(acc.id);
      if (!rt || rt.status !== 'RUNNING' || rt.finishingOut) continue;

      if (rt.mailSweepOnly) {
        if (rt.startedAt && (Date.now() - rt.startedAt) >= 20_000) {
          rt.finishingOut = true;
          await this.runTransferForAccount(acc.id).catch(() => {});
          this.pendingMainMailSweep = false;
          this._log(acc.id, '📬 Nick Chính đã thu & chuyển xong Thư → tự đăng xuất nhường slot', 'success');
          await this.stopAccount(acc.id, { gracefulLogout: true }).catch(() => {});
        }
        continue;
      }

      if (acc.role === 'MAIN' && (isKeepAllMode || settings.mainYieldSlotWhenDone === false)) {
        continue;
      }

      if ((isKeepAllMode || acc.keepRunningAfterDaily) && acc.dailyProgress?.farmDoneDate === vnClock.vnDate && (!accountWantsTower(acc) || acc.dailyProgress?.towerDoneDate === vnClock.vnDate)) {
        continue;
      }

      const evalRes = evaluateAccountFarmDone({
        account: acc,
        runtime: rt,
        settings,
        vnDate: vnClock.vnDate,
        deferTower
      });
      const dhbSettled = !rt.dhbDoneSeenAt || (Date.now() - rt.dhbDoneSeenAt) >= 15_000;
      if (!evalRes.done && evalRes.phase1Done && acc.dailyProgress?.farmDoneDate !== vnClock.vnDate && dhbSettled) {
        rt.finishingOut = true;
        try {
          if (acc.transferConfig?.enabled !== false) {
            await this.runTransferForAccount(acc.id).catch(() => {});
          }
          this.store.markAccountFarmDone(acc.id, vnClock.vnDate);
          this._log(acc.id, `✅ [${acc.username}] Xong Pha 1 & đã dồn Thư → chạy tiếp luôn Pha 2 Leo Tháp (cuốn chiếu)!`, 'success');
        } finally {
          rt.finishingOut = false;
        }
        continue;
      }
      if (evalRes.done && dhbSettled) {
        if (evalRes.reason === 'DAILY_COMPLETE_DEFER_TOWER') {
          if (isKeepAllMode || acc.keepRunningAfterDaily) {
            if (rt.keepAllDoneLoggedDate === vnClock.vnDate) continue;
            rt.keepAllDoneLoggedDate = vnClock.vnDate;
            rt.finishingOut = true;
            try {
              if (acc.transferConfig?.enabled !== false) {
                await this.runTransferForAccount(acc.id).catch(() => {});
              }
              this.store.markAccountFarmDone(acc.id, vnClock.vnDate);
              this._log(acc.id, `📌 [${acc.username}] Đã xong HĐ ngày & dồn Thư → ${isKeepAllMode ? 'DUY TRÌ CHẠY tất cả!' : 'GIỮ CHẠY tiếp!'}`, 'success');
            } finally {
              rt.finishingOut = false;
            }
            continue;
          }
          rt.finishingOut = true;
          if (acc.transferConfig?.enabled !== false) {
            await this.runTransferForAccount(acc.id).catch(() => {});
          }
          this.store.markAccountFarmDone(acc.id, vnClock.vnDate);
          this._log(acc.id, `✅ [${acc.username}] Xong HĐ ngày → nhường slot cho ${pendingDailyCount} acc còn HĐ ngày (sẽ Leo Tháp ở Pha 2)!`, 'success');
          await this.stopAccount(acc.id, { gracefulLogout: true }).catch(() => {});
          continue;
        }
        if (evalRes.reason === 'DEFER_TGD_12H') {
          if (isKeepAllMode || acc.keepRunningAfterDaily) continue;
          rt.finishingOut = true;
          const nextNoon = this._nextNoonVnMs(Date.now());
          this.store.updateAccountSmartTgd(acc.id, {
            deferredUntilMs: nextNoon,
            smartTgdState: 'WAIT_NOON',
            smartTgdNote: String(rt.telemetry?.smartTgdNote || 'Chờ mốc 12:00 mua Thẻ GD & đổi KNB')
          });
          this._log(acc.id, `⏳ [${acc.username}] Đã xong việc buổi sáng → tạm nhường slot chờ mốc 12:00 mua Thẻ GD & đổi KNB!`);
          await this.stopAccount(acc.id, { gracefulLogout: true }).catch(() => {});
          continue;
        }
        if (evalRes.reason === 'DEFER_ONLY_TOWER') {
          if (isKeepAllMode || acc.keepRunningAfterDaily) continue;
          rt.finishingOut = true;
          this._log(acc.id, `⏸ [${acc.username}] Chỉ Leo Tháp → tạm nhường slot cho Pha 1 (HĐ ngày)!`);
          await this.stopAccount(acc.id, { gracefulLogout: true }).catch(() => {});
          continue;
        }
        if (evalRes.reason === 'TOWER_COMPLETE') {
          this.store.markAccountTowerDone(acc.id, vnClock.vnDate);
          if (isKeepAllMode || acc.keepRunningAfterDaily) {
            if (rt.keepAllDoneLoggedDate === vnClock.vnDate) continue;
            rt.keepAllDoneLoggedDate = vnClock.vnDate;
            rt.finishingOut = true;
            try {
              if (acc.transferConfig?.enabled !== false) await this.runTransferForAccount(acc.id).catch(() => {});
              this.store.markAccountFarmDone(acc.id, vnClock.vnDate);
              this._log(acc.id, `🏆 [${acc.username}] Hoàn thành 1000 tầng Tháp → ${isKeepAllMode ? 'DUY TRÌ CHẠY tất cả!' : 'GIỮ CHẠY tiếp!'}`, 'success');
            } finally {
              rt.finishingOut = false;
            }
            continue;
          }
          rt.finishingOut = true;
          if (acc.transferConfig?.enabled !== false) await this.runTransferForAccount(acc.id).catch(() => {});
          this.store.markAccountFarmDone(acc.id, vnClock.vnDate);
          const fpmTxt = rt.towerLiveFpm >= 0 ? ` (${rt.towerLiveFpm} tầng/p)` : '';
          this._log(acc.id, `🏆 [${acc.username}] Đạt 1000 tầng Tháp${fpmTxt} → tự đăng xuất nhường slot!`, 'success');
          await this.stopAccount(acc.id, { gracefulLogout: true }).catch(() => {});
          continue;
        }

        if (isKeepAllMode || acc.keepRunningAfterDaily) {
          if (rt.keepAllDoneLoggedDate === vnClock.vnDate) continue;
          rt.keepAllDoneLoggedDate = vnClock.vnDate;
          rt.finishingOut = true;
          try {
            if (acc.transferConfig?.enabled !== false) {
              await this.runTransferForAccount(acc.id).catch(() => {});
            }
            this.store.markAccountFarmDone(acc.id, vnClock.vnDate);
            this._log(
              acc.id,
              `📌 [${acc.username}] Hoàn tất tất cả hoạt động ngày (${evalRes.reason}) & đã dồn Thư → ${isKeepAllMode ? 'DUY TRÌ CHẠY tất cả (không out)!' : 'GIỮ CHẠY tiếp (không out)!'}`,
              'success'
            );
          } finally {
            rt.finishingOut = false;
          }
          continue;
        }
        rt.finishingOut = true;
        if (acc.transferConfig?.enabled !== false) {
          await this.runTransferForAccount(acc.id).catch(() => {});
        }
        this.store.markAccountFarmDone(acc.id, vnClock.vnDate);
        this._log(
          acc.id,
          `✅ [${acc.username}] Hoàn tất Farm Gọn (${evalRes.reason}) & đã dồn Thư → tự đăng xuất nhường slot!`,
          'success'
        );
        await this.stopAccount(acc.id, { gracefulLogout: true }).catch(() => {});
      }
    }

    // Step 2b-2: Phase 2 Tower Speed Swap — evict slowest climbers (<900f, non-keepRunning) for faster ones
    if (!deferTower && !isKeepAllMode) {
      const topoSwap = this._getEffectiveTopology();
      const pausedSwap = this._getPausedIdsSet();
      const runningSwap = this.getRunningAccountsList().filter((a) => !pausedSwap.has(a.id));
      const swapPlan = selectTowerSpeedSwapPlan({
        accounts: topoSwap.accounts,
        runningAccounts: runningSwap,
        runtimesById: this.workers,
        pausedIds: pausedSwap,
        proxyGroups: topoSwap.proxyGroups,
        settings: this._getEffectiveSettings(rawSettings),
        vnDate: vnClock.vnDate,
        towerSlowCooldownUntil: this._towerSlowCooldownUntil
      });
      for (const sw of swapPlan.swaps) {
        const rtSlow = this.workers.get(sw.stopAccount.id);
        if (!rtSlow || rtSlow.finishingOut) continue;
        rtSlow.finishingOut = true;
        this._towerSlowCooldownUntil.set(sw.stopAccount.id, Date.now() + TOWER_SLOW_COOLDOWN_MS);
        this.store.updateAccountTowerMetrics(sw.stopAccount.id, {
          speedFpm: sw.stopFpm,
          speedDate: vnClock.vnDate,
          floorToday: rtSlow.towerLatestFloor >= 0 ? rtSlow.towerLatestFloor : null
        });
        if (sw.stopAccount.transferConfig?.enabled && rtSlow.startedAt && (Date.now() - rtSlow.startedAt) >= 30_000) {
          await this.runTransferForAccount(sw.stopAccount.id).catch(() => {});
        }
        await this.stopAccount(sw.stopAccount.id, { gracefulLogout: true }).catch(() => {});
        this._log(
          sw.stopAccount.id,
          `🐢 [${sw.stopAccount.username}] Leo Tháp chậm (${sw.stopFpm} tầng/p) → nhường slot cho [${sw.startAccount.username}] (${sw.isProbe ? 'đo tốc độ mới' : `${sw.startFpm} tầng/p`})!`
        );
      }
    }

    // Step 2c: Fill free slots with next queued accounts
    const topoNext = this._getEffectiveTopology();
    const pausedIdsNow = this._getPausedIdsSet();
    const runningIdsNow = new Set(
      this.getRunningAccountsList()
        .filter((a) => !pausedIdsNow.has(a.id))
        .map((a) => a.id)
    );
    const nextPlan = selectNextAccountsForDynamicQueue({
      accounts: topoNext.accounts,
      runningIds: runningIdsNow,
      pausedIds: pausedIdsNow,
      manualPausedIds: this._getManualPausedIdsSet(),
      proxyGroups: topoNext.proxyGroups,
      settings: this._getEffectiveSettings(rawSettings),
      vnDate: vnClock.vnDate,
      pendingMainMailSweep: this.pendingMainMailSweep,
      towerSlowCooldownUntil: this._towerSlowCooldownUntil,
      ipCooldownUntil: this._ipCooldownUntil
    });

    for (const item of nextPlan.toStart) {
      if (item.mailSweepOnly) {
        this.pendingMainMailSweep = false;
      }
      this.startAccount(item.account.id, { mailSweepOnly: item.mailSweepOnly }).catch(() => {});
    }
  }

  async applyCompactFarmPresetAll() {
    const updatedCount = this.store.applyAutoToAllAccounts(compactFarmPreset());
    this.store.applyTransferCategoriesToAll(['dophotim']);
    this.store.updateSettings({
      schedulerMode: 'DYNAMIC_QUEUE',
      mainYieldSlotWhenDone: true,
      bossHkSchedulerEnabled: true
    });
    let pushedRunningCount = 0;
    for (const acc of this.store.listAccounts()) {
      const rt = this.workers.get(acc.id);
      if (rt && rt.page && rt.status === 'RUNNING') {
        await this.pushAutoConfigToRunning(acc.id).then(() => {
          pushedRunningCount++;
        }).catch(() => {});
      }
    }
    this._log(
      null,
      `⚡ Đã áp dụng Preset Farm Gọn KNB cho ${updatedCount} tài khoản (${pushedRunningCount} tab đang chạy) & bật Cuốn Chiếu + Boss HK`,
      'success'
    );
    this._emitState();
    return { updatedCount, pushedRunningCount };
  }

  resetDailyQueue(accountId = null) {
    const resetCount = this.store.resetDailyProgress(accountId);
    if (accountId) this._towerSlowCooldownUntil.delete(accountId);
    else this._towerSlowCooldownUntil.clear();
    this.pendingMainMailSweep = false;
    this._log(null, `🔄 Đã đặt lại hàng chờ ngày hôm nay cho ${resetCount} tài khoản`);
    this._emitState();
    return resetCount;
  }

  async _saveAllSnapshots() {
    for (const [id, rt] of this.workers.entries()) {
      if (!rt.page || rt.status !== 'RUNNING') continue;
      try {
        const snap = await rt.page.evaluate('window.__pcSnapshotStorage ? window.__pcSnapshotStorage() : null');
        if (snap) this.store.saveSessionSnapshot(id, snap);
      } catch {}
    }
  }

  getSystemMetrics() {
    const totalBytes = os.totalmem();
    const freeBytes = os.freemem();
    const usedBytes = Math.max(0, totalBytes - freeBytes);
    const settings = this.store.getSettings();
    const exe = findBrowserExecutable(settings.browserPath, {
      dataDir: this.store.dataDir,
      preferHeadlessShell: settings.preferHeadlessShell !== false,
      requireVisibleGui: false
    });
    const activeEngine = !exe
      ? 'none'
      : (isHeadlessShellPath(exe)
        ? 'chrome-headless-shell'
        : (/msedge/i.test(exe) ? 'msedge' : (/chrome/i.test(exe) ? 'chrome' : 'browser')));
    const activeTabCount = this.getRunningAccountsList()
      .filter((a) => ['LOGGING_IN', 'RUNNING', 'TRANSFERRING'].includes(this.workers.get(a.id)?.status))
      .length;
    const browserPrivateMb = Number(this._cachedPoolMem?.totalPrivateMb || 0);
    const perTabRealMb = activeTabCount > 0 && browserPrivateMb > 0
      ? Math.round((browserPrivateMb / activeTabCount) * 10) / 10
      : 0;

    return {
      totalRamGb: Math.round((totalBytes / (1024 ** 3)) * 10) / 10,
      usedRamGb: Math.round((usedBytes / (1024 ** 3)) * 10) / 10,
      freeRamGb: Math.round((freeBytes / (1024 ** 3)) * 10) / 10,
      ramPercent: totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 100) : 0,
      nodeRssMb: Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10,
      browserInstances: this.pool.instances.filter((b) => b.isAlive()).length,
      browserPrivateMb,
      browserWorkingSetMb: Number(this._cachedPoolMem?.totalWorkingSetMb || 0),
      browserProcessCount: Number(this._cachedPoolMem?.processCount || 0),
      maxRendererPrivMb: Number(this._cachedPoolMem?.maxRendererPrivMb || 0),
      perTabRealMb,
      activeEngine,
      headlessShell: getHeadlessShellMeta(this.store.dataDir),
      hardwareRec: computeHardwareSpecRecommendation({
        totalRamGb: totalBytes / (1024 ** 3),
        freeRamGb: freeBytes / (1024 ** 3),
        cpuThreads: os.cpus()?.length || 4,
        preferHeadlessShell: settings.preferHeadlessShell !== false,
        lowRamMode: settings.lowRamMode !== false,
        disableCanvasRender: settings.disableCanvasRender !== false
      })
    };
  }

  async installHeadlessShellEngine() {
    if (this._installingShell) {
      throw new Error('Đang tải và cài đặt chrome-headless-shell, vui lòng chờ...');
    }
    this._installingShell = true;
    try {
      const res = await installChromeHeadlessShell(this.store.dataDir, (msg) => {
        this._log(null, msg);
      });
      this.store.updateSettings({ preferHeadlessShell: true });
      this._log(
        null,
        `⚡ Đã cài xong lõi siêu nhẹ chrome-headless-shell v${res.version}! Hãy Dừng Tất Cả rồi Chạy lại để các tab chuyển sang lõi mới.`,
        'success'
      );
      this._emitState();
      return res;
    } finally {
      this._installingShell = false;
    }
  }

  async reclaimTabMemory(accountId, { level = 'moderate' } = {}) {
    const rt = this.workers.get(accountId);
    if (!rt || !rt.page) return false;
    await rt.page.send('Memory.simulatePressureNotification', { level }, 8000).catch(() => {});
    const heapLimit = Number(this.store.getSettings().tabHeapLimitMb || 140);
    // Avoid freezing V8 on healthy low-heap tabs with synchronous full GC unless critical or near heap limit
    if (level === 'critical' || (rt.heapMb || 0) >= Math.max(85, heapLimit * 0.7)) {
      await rt.page.send('HeapProfiler.collectGarbage', {}, 8000).catch(() => {});
    }
    rt.lastGcAt = Date.now();
    const metrics = await rt.page.send('Performance.getMetrics', {}, 8000).catch(() => null);
    if (metrics?.metrics) {
      const heap = metrics.metrics.find((m) => m.name === 'JSHeapUsedSize');
      if (heap) rt.heapMb = Math.round((heap.value / (1024 * 1024)) * 10) / 10;
    }
    return true;
  }

  async freeRamAll() {
    const orphanRes = this.pool.cleanupOrphanBrowsers();
    this.pool.cleanupStaleProfiles();

    const targets = [];
    for (const [id, rt] of this.workers.entries()) {
      if (rt.page && ['LOGGING_IN', 'RUNNING', 'TRANSFERRING'].includes(rt.status)) {
        targets.push(id);
      }
    }
    let cleaned = 0;
    for (const id of targets) {
      const ok = await this.reclaimTabMemory(id, { level: 'critical' }).catch(() => false);
      if (ok) cleaned++;
    }
    this._cachedPoolMem = await this.pool.getPoolMemoryStats(true);
    const system = this.getSystemMetrics();
    const orphanMsg = orphanRes.killedCount > 0 ? ` + diệt ${orphanRes.killedCount} tiến trình trình duyệt mồ côi` : '';
    this._log(
      null,
      `🧹 Đã dọn RAM trên ${cleaned} tab${orphanMsg} — Trình duyệt thật: ${system.browserPrivateMb} MB | RAM máy: ${system.usedRamGb}/${system.totalRamGb} GB (${system.ramPercent}%)`,
      'success'
    );
    this._emitState();
    return { ok: true, tabsCleaned: cleaned, orphansKilled: orphanRes.killedCount, system };
  }

  async clearWebData() {
    let tabsCleared = 0;
    for (const [, rt] of this.workers.entries()) {
      if (!rt.page || !['LOGGING_IN', 'RUNNING', 'TRANSFERRING'].includes(rt.status)) continue;
      try {
        await rt.page.send('Network.clearBrowserCache', {}, 4000).catch(() => {});
        await rt.page.send('Page.resetNavigationHistory', {}, 4000).catch(() => {});
        tabsCleared++;
      } catch {}
    }

    let itemsRemoved = 0;
    const cacheNames = new Set([
      'Cache', 'Code Cache', 'GPUCache', 'DawnCache', 'GrShaderCache', 'ShaderCache',
      'Service Worker', 'Media Cache', 'History', 'History-journal', 'Visited Links',
      'Top Sites', 'Top Sites-journal', 'Network Action Predictor', 'Network Action Predictor-journal'
    ]);
    const cleanRoot = (rootDir) => {
      if (!rootDir || !fs.existsSync(rootDir)) return;
      const walk = (dir, depth = 0) => {
        if (depth > 3) return;
        let entries = [];
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const ent of entries) {
          const full = path.join(dir, ent.name);
          if (cacheNames.has(ent.name)) {
            try { fs.rmSync(full, { recursive: true, force: true }); itemsRemoved++; } catch {}
          } else if (ent.isDirectory()) {
            walk(full, depth + 1);
          }
        }
      };
      walk(rootDir, 0);
    };
    cleanRoot(this.pool.profilesDir);
    cleanRoot(path.join(this.pool.dataDir || '', 'ui-profile'));

    this._log(
      null,
      `🧼 Đã xóa cache & lịch sử web trên ${tabsCleared} tab đang chạy (+${itemsRemoved} mục cache/lịch sử trên đĩa, giữ nguyên đăng nhập)`,
      'success'
    );
    this._emitState();
    return { ok: true, tabsCleared, itemsRemoved };
  }

  async checkProxyExitIps() {
    const hostIp = await this.autoWarp.fetchHostDirectIp().catch(() => '');
    const groups = this.store.listProxyGroups().filter((g) => g.type === 'proxy' && g.proxyUrl);
    const results = [];
    const byIp = new Map();
    if (hostIp) byIp.set(hostIp, ['IP Gốc (Trực tiếp)']);

    for (const g of groups) {
      try {
        const r = await this.socksBridge.testProxyGroup(g, {
          gameUrl: this.store.getSettings().gameUrl,
          hostDirectIp: hostIp
        });
        const ip = String(r.exitIp || '').trim();
        results.push({ id: g.id, name: g.name, ok: true, exitIp: ip, latencyMs: r.latencyMs, sameAsHost: Boolean(hostIp && ip === hostIp) });
        if (ip) {
          if (!byIp.has(ip)) byIp.set(ip, []);
          byIp.get(ip).push(g.name);
        }
      } catch (e) {
        results.push({ id: g.id, name: g.name, ok: false, error: e.message });
      }
    }

    const duplicates = [];
    for (const [ip, names] of byIp.entries()) {
      if (names.length > 1) duplicates.push({ ip, groups: names });
    }
    if (duplicates.length > 0) {
      this._log(null, `⚠️ CẢNH BÁO TRÙNG EXIT IP: ${duplicates.map((d) => d.groups.join(', ')).join(' | ')}`, 'warn');
    } else {
      this._log(null, `✅ Kiểm tra ${results.length} proxy: không phát hiện trùng Exit IP`, 'success');
    }
    return { ok: true, hostIp, results, duplicates };
  }

  sanitizeProxyGroupForUi(g) {
    if (!g) return g;
    if (g.type !== 'wireguard') {
      const bridged = this.socksBridge.getEffectiveProxyGroup(g);
      return {
        ...g,
        socksBridged: Boolean(bridged?.socksBridged),
        lastError: bridged?.lastError || g.lastError || ''
      };
    }
    const { wgConfig, ...rest } = g;
    return {
      ...rest,
      hasWgConfig: Boolean(wgConfig),
      wgEndpoint: wgConfig ? `${wgConfig.endpointHost}:${wgConfig.endpointPort}` : '',
      liveTunnel: this.autoWarp.getCustomTunnelInfo(g.id)
    };
  }

  async testStandardProxy(groupId) {
    const g = this.store.listProxyGroups().find((x) => x.id === groupId);
    if (!g || g.type !== 'proxy' || !g.proxyUrl) {
      throw new Error('Không tìm thấy cấu hình Proxy cho nhóm này.');
    }
    const hostIp = await this.autoWarp.fetchHostDirectIp().catch(() => '');
    const res = await this.socksBridge.testProxyGroup(g, {
      gameUrl: this.store.getSettings().gameUrl,
      hostDirectIp: hostIp
    });
    this._log(
      null,
      `🧪 Kiểm tra ${res.protocol} [${g.name}]: Exit IP ${res.exitIp}${res.colo ? ` (${res.colo})` : ''} (${res.latencyMs}ms) ${res.distinctFromHost ? '(khác IP Gốc ✅)' : '(TRÙNG IP Gốc ⚠️)'}`,
      res.distinctFromHost ? 'success' : 'warn'
    );
    return res;
  }

  async testWireGuardProxy(groupId) {
    const g = this.store.listProxyGroups().find((x) => x.id === groupId);
    if (!g || g.type !== 'wireguard' || !g.wgConfig) {
      throw new Error('Không tìm thấy cấu hình WireGuard cho nhóm này.');
    }
    const res = await this.autoWarp.testWireGuardConfig(g.wgConfig, {
      gameUrl: this.store.getSettings().gameUrl
    });
    this._log(
      null,
      `🧪 Kiểm tra WireGuard [${g.name}]: Exit IP ${res.exitIp}${res.colo ? ` (${res.colo})` : ''} ${res.distinctFromHost ? '(khác IP Gốc ✅)' : '(TRÙNG IP Gốc ⚠️)'}`,
      res.distinctFromHost ? 'success' : 'warn'
    );
    return res;
  }

  getDashboardSnapshot() {
    const rawAccounts = this.store.listAccounts();
    const proxyGroups = this.store.listProxyGroups().map((g) => this.sanitizeProxyGroupForUi(g));
    const rawSettings = this.store.getSettings();
    const topo = this._getEffectiveTopology();
    const accounts = topo.accounts;
    const effProxyGroups = topo.proxyGroups;
    const settings = this._getEffectiveSettings(rawSettings);
    const plan = buildShiftPlan(accounts, effProxyGroups, settings);
    const { vnDate } = getVnClock();
    const pendingDailySnapCount = accounts.filter((a) => accountNeedsPhase1Daily(a, vnDate)).length;
    const deferTowerSnap = false;
    const towerEval = computeTowerSpeedEvaluation(accounts, vnDate, Date.now());
    const bossEval = computeBossSpeedEvaluation(accounts);
    const levelEval = computeLevelEvaluation(accounts, this.workers);
    const nowSnapMs = Date.now();

    const enrichedAccounts = rawAccounts.map((acc) => {
      const rt = this._getRuntime(acc.id);
      const effAcc = accounts.find((x) => x.id === acc.id) || acc;
      const effGroupId = rt.effectiveProxyGroupId || effAcc.proxyGroupId || acc.proxyGroupId || 'direct';
      const effGroupObj = effProxyGroups.find((g) => g.id === effGroupId);
      const effProxyName = effGroupObj?.name || topo.effectiveProxyNameByAccountId.get(acc.id) || '';
      let waitingFor = [];
      if (rt.status === 'RUNNING') {
        const evalRes = evaluateAccountFarmDone({ account: acc, runtime: rt, settings, vnDate, deferTower: deferTowerSnap });
        if (Array.isArray(evalRes.waitingFor)) waitingFor = evalRes.waitingFor;
      }
      const knbSentTodayAcc = acc.stats?.dailyDate === vnDate ? (Number(acc.stats?.knbSentToday) || 0) : 0;
      const liveDeltaSec = (['RUNNING', 'TRANSFERRING'].includes(rt.status) && rt.lastRunMeterAt > 0)
        ? Math.max(0, Math.floor((nowSnapMs - rt.lastRunMeterAt) / 1000))
        : 0;
      const runSecToday = (acc.stats?.runDate === vnDate ? (Number(acc.stats?.runSecondsToday) || 0) : 0) + liveDeltaSec;
      const knbPerHour = runSecToday >= 60 ? Math.round((knbSentTodayAcc * 3600 / runSecToday) * 10) / 10 : (knbSentTodayAcc > 0 ? knbSentTodayAcc : 0);
      const tel = rt.telemetry || {};
      const tgdState = String(tel.smartTgdState || acc.dailyProgress?.tgdSmartState || '');
      let bottleneck = '';
      if (acc.keepRunningAfterDaily) bottleneck = '📌 Ghim giữ chạy (không phân tốp)';
      else if (rt.manualPaused && rt.status === 'STOPPED') bottleneck = '⏸ Đã dừng thủ công (chờ Chạy tất cả)';
      else if (tgdState === 'WAIT_NOON') bottleneck = '⏳ Chờ mốc 12:00 mua Thẻ GD';
      else if (tgdState === 'HOLD_NEXT_CYCLE') bottleneck = '🛡️ Giữ KNB sau 12h sang lượt mới';
      else if (tgdState === 'WAIT_KNBK') bottleneck = '⚠️ Thiếu 200 KNB khóa mua Thẻ GD';
      else if (typeof tel.knbAffordable === 'number' && tel.knbAffordable <= 0 && Number(tel.knbRem || 0) > 0) {
        bottleneck = `⚠️ Hết Bạc (còn ${tel.knbRem} KNB ngày)`;
      } else if (rt.error) bottleneck = `❌ ${rt.error}`;
      return {
        ...acc,
        effectiveProxyGroupId: effGroupId,
        effectiveProxyName: effProxyName,
        password: acc.password ? '••••••' : '',
        hasPassword: Boolean(acc.password),
        towerSpeedEval: towerEval.byAccountId.get(acc.id) || null,
        bossSpeedEval: bossEval.byAccountId.get(acc.id) || null,
        levelEval: levelEval.byAccountId.get(acc.id) || null,
        auditMetrics: {
          knbSentToday: knbSentTodayAcc,
          runMinutesToday: Math.round(runSecToday / 60),
          knbPerHour,
          bottleneck
        },
        runtime: {
          status: rt.status,
          phase: rt.phase,
          error: rt.error,
          manualPaused: Boolean(rt.manualPaused),
          charName: rt.charName || acc.charName,
          sectShort: rt.sectShort || acc.sectShort || '',
          sectName: rt.sectName || acc.sectName || '',
          mainSkill: rt.mainSkill || acc.mainSkill || '',
          gold: rt.gold,
          knb: rt.knb,
          lvl: rt.lvl || rt.telemetry?.level || acc.dailyProgress?.lastLevel || 0,
          tokens: typeof rt.tokens === 'number' ? rt.tokens : (typeof rt.telemetry?.tokens === 'number' ? rt.telemetry.tokens : null),
          silverBells: typeof rt.silverBells === 'number' ? rt.silverBells : (typeof rt.telemetry?.silverBells === 'number' ? rt.telemetry.silverBells : null),
          christmasShop: rt.christmasShop || rt.telemetry?.christmasShop || null,
          treeContributed: typeof rt.treeContributed === 'number' ? rt.treeContributed : null,
          treeMinimum: typeof rt.treeMinimum === 'number' ? rt.treeMinimum : null,
          ghSummary: rt.ghSummary || rt.telemetry?.ghSummary || null,
          vaRuns: rt.vaRuns || rt.telemetry?.vaRuns || null,
          evGateLocked: Boolean(rt.evGateLocked || rt.telemetry?.evGateLocked),
          mapName: rt.mapName,
          actionStatus: rt.actionStatus,
          telemetry: rt.telemetry,
          waitingFor,
          towerLiveFpm: rt.towerLiveFpm,
          towerLatestFloor: rt.towerLatestFloor,
          towerAbsFloor: rt.towerAbsFloor || 0,
          towerStartFloorToday: typeof rt.towerStartFloorToday === 'number' ? rt.towerStartFloorToday : -1,
          towerSampleReady: Boolean(rt.towerSampleReady),
          expPerHour: rt.expPerHour || 0,
          goldPerMin: rt.goldPerMin || 0,
          stallAlert: rt.stallAlert || '',
          proxyDead: Boolean(rt.proxyDead),
          heapMb: rt.heapMb,
          startedAt: rt.startedAt,
          lastSeenAt: rt.lastSeenAt,
          lastTransferAt: rt.lastTransferAt,
          horseSummary: rt.horseSummary || null
        }
      };
    });

    const shiftSummary = [];
    for (const [groupId, gp] of plan.entries()) {
      const st = this.shiftState.get(groupId) || { currentShiftIdx: 0, startedAt: null };
      const onlineCount = accounts.filter((a) => {
        const rt = this.workers.get(a.id);
        const curPid = rt?.effectiveProxyGroupId || a.proxyGroupId || 'direct';
        return curPid === groupId && rt && ['STARTING', 'LOGGING_IN', 'RUNNING', 'TRANSFERRING', 'PAUSED_VISIBLE'].includes(rt.status);
      }).length;
      shiftSummary.push({
        groupId,
        groupName: gp.groupName,
        proxyUrl: gp.proxyUrl,
        cap: gp.cap,
        onlineCount,
        totalAccounts: gp.totalAccounts,
        needsRotation: gp.needsRotation,
        totalShifts: gp.shifts.length,
        currentShiftIdx: st.currentShiftIdx % Math.max(1, gp.shifts.length),
        shiftStartedAt: st.startedAt
      });
    }

    const enabledAccounts = accounts.filter((a) => a.enabled);
    const farmDoneCount = enabledAccounts.filter((a) => a.dailyProgress?.farmDoneDate === vnDate).length;
    const dailyEligibleAccounts = enabledAccounts.filter((a) => !a.autoConfig?.thapNeDon);
    const dailyDoneCount = dailyEligibleAccounts.filter((a) => a.dailyProgress?.farmDoneDate === vnDate).length;
    const towerAccounts = enabledAccounts.filter((a) => accountWantsTower(a));
    const towerDoneCount = towerAccounts.filter((a) => a.dailyProgress?.towerDoneDate === vnDate).length;
    const topTowerFpm = towerAccounts.reduce((mx, a) => {
      const rt = this.workers.get(a.id);
      const v = Math.max(Number(a.dailyProgress?.towerSpeedFpm || 0), rt && rt.towerLiveFpm >= 0 ? rt.towerLiveFpm : 0);
      return v > mx ? v : mx;
    }, 0);
    const queuePhase = pendingDailySnapCount > 0
      ? 'DAILY'
      : (towerAccounts.length > 0 && towerDoneCount < towerAccounts.length ? 'TOWER' : 'IDLE');
    const bossWin = getBossHkWindow(Date.now(), {
      prepMinutes: settings.bossHkPrepMinutes || 3,
      durationMinutes: BOSS_HK_DURATION_MIN
    });
    const bossPlan = selectBossHkWavePlan({
      accounts,
      runningAccounts: this.getRunningAccountsList().filter((a) => this.workers.get(a.id)?.status !== 'PAUSED_VISIBLE'),
      pausedIds: this._getPausedIdsSet(),
      timedOutIds: this._bossTimedOutIds,
      proxyGroups: effProxyGroups,
      settings,
      bossWindow: bossWin,
      vnDate
    });
    const totalKillsToday = enabledAccounts.reduce(
      (sum, a) => sum + (a.dailyProgress?.bossHkKillsDate === vnDate ? (Number(a.dailyProgress?.bossHkKillsToday) || 0) : 0),
      0
    );
    const lbstKillsToday = enabledAccounts.reduce(
      (sum, a) => sum + (a.dailyProgress?.lbstBossHkDate === vnDate ? (Number(a.dailyProgress?.lbstBossHkKillsToday) || 0) : 0),
      0
    );
    const bossHkTotalKillsToday = totalKillsToday + lbstKillsToday;
    const onlinePlayingCount = rawAccounts.filter((a) => {
      const rt = this.workers.get(a.id);
      return rt && ['RUNNING', 'TRANSFERRING'].includes(rt.status);
    }).length;
    const loggingInCount = rawAccounts.filter((a) => {
      const rt = this.workers.get(a.id);
      return rt && ['STARTING', 'LOGGING_IN'].includes(rt.status);
    }).length;
    const pausedVisibleCount = rawAccounts.filter((a) => this.workers.get(a.id)?.status === 'PAUSED_VISIBLE').length;
    const cloneAccountsForFunnel = rawAccounts.filter((a) => a.role !== 'MAIN');
    const funnelPool = cloneAccountsForFunnel.length > 0 ? cloneAccountsForFunnel : rawAccounts;
    const knbSentToday = funnelPool.reduce(
      (sum, a) => sum + (a.stats?.dailyDate === vnDate ? (Number(a.stats?.knbSentToday) || 0) : 0),
      0
    );
    const itemsSentToday = funnelPool.reduce(
      (sum, a) => sum + (a.stats?.dailyDate === vnDate ? (Number(a.stats?.itemsSentToday) || 0) : 0),
      0
    );
    const bossHkMissesToday = [];
    for (const a of enabledAccounts) {
      const reasonsMap = a.dailyProgress?.bossHkMissReasons;
      if (!reasonsMap || typeof reasonsMap !== 'object') continue;
      for (const [slotId, reason] of Object.entries(reasonsMap)) {
        if (!String(slotId).startsWith(`${vnDate}_`)) continue;
        const mMin = Number(String(slotId).split('_')[1] || 0);
        const hh = String(Math.floor(mMin / 60)).padStart(2, '0');
        const mm = String(mMin % 60).padStart(2, '0');
        bossHkMissesToday.push({
          accountId: a.id,
          username: a.username,
          charName: a.charName || '',
          slotId,
          slotLabel: `${hh}:${mm}`,
          reason: String(reason || '')
        });
      }
    }
    const statSamples = bossWin.active && this._bossKillStats.slotId === bossWin.slotId && this._bossKillStats.slotDurationsSec.length > 0
      ? this._bossKillStats.slotDurationsSec
      : (this._bossKillStats.date === vnDate ? this._bossKillStats.todayDurationsSec : []);
    const avgKillSec = statSamples.length > 0
      ? Math.round(statSamples.reduce((a, b) => a + b, 0) / statSamples.length)
      : 0;

    const activeRunIds = new Set(this.getRunningAccountsList().filter((a) => this.workers.get(a.id)?.status !== 'PAUSED_VISIBLE').map((a) => a.id));
    const queuePreview = computeQueueOrderPreview({
      accounts,
      runningIds: activeRunIds,
      pausedIds: this._getPausedIdsSet(),
      manualPausedIds: this._getManualPausedIdsSet(),
      timedOutIds: this._bossTimedOutIds,
      proxyGroups: effProxyGroups,
      settings,
      bossWindow: bossWin,
      vnDate,
      pendingMainMailSweep: this.pendingMainMailSweep,
      towerSlowCooldownUntil: this._towerSlowCooldownUntil,
      nowMs: nowSnapMs
    });

    return {
      schedulerRunning: this.schedulerRunning,
      system: this.getSystemMetrics(),
      settings: rawSettings,
      effectiveMaxConcurrentTabs: settings.maxConcurrentTabs,
      smartScaleActive: Boolean(rawSettings.smartScale8to16),
      autoWarp: this.autoWarp.getStatus(),
      proxyGroups,
      accounts: enrichedAccounts,
      shifts: shiftSummary,
      queuePreview: {
        dailyQueue: queuePreview.dailyQueue,
        bossQueue: queuePreview.bossQueue
      },
      rareLootHistory: this.store.listRareLootHistory(),
      vuotAi: this.getVuotAiPublicState(),
      vuotAiHistory: this.store.listVuotAiHistory(),
      hkmpShards: this._hkmpShardReport,
      latestChristmasShop: this.latestChristmasShop || [],
      latestGhMeta: this.latestGhMeta || { specials: [], choicesShards: [] },
      queueSummary: {
        vnDate,
        schedulerMode: settings.schedulerMode || 'DYNAMIC_QUEUE',
        phase: queuePhase,
        smartScaleActive: Boolean(rawSettings.smartScale8to16),
        onlinePlayingCount,
        loggingInCount,
        pausedVisibleCount,
        knbSentToday,
        itemsSentToday,
        knbLedger: this.store.getKnbLedger(),
        farmDoneCount,
        totalEnabled: enabledAccounts.length,
        dailyDoneCount,
        dailyTotalCount: dailyEligibleAccounts.length,
        towerDoneCount,
        towerTotalCount: towerAccounts.length,
        topTowerFpm: Math.round(topTowerFpm * 100) / 100,
        towerEvalReady: towerEval.evalReady,
        towerEvalHoursLeft: towerEval.hoursUntilReady,
        towerMeasuredCount: towerEval.measuredCount,
        pendingMainMailSweep: this.pendingMainMailSweep,
        bossHk: {
          ...bossWin,
          enabled: settings.bossHkSchedulerEnabled !== false,
          effectiveMode: bossPlan.effectiveMode,
          doneCount: bossPlan.doneCount,
          pendingCount: bossPlan.pendingCount,
          totalEnabled: bossPlan.totalEnabled,
          totalKillsToday,
          lbstKillsToday,
          bossHkTotalKillsToday,
          missesToday: bossHkMissesToday,
          avgKillSec,
          completedEarly: Boolean(bossWin.active && this._completedBossSlotId === bossWin.slotId),
          maxFightMinutes: Number(settings.bossHkMaxFightMinutes ?? 0)
        }
      },
      logs: this.logs.slice(-100)
    };
  }

  _recordMissedBossSlots(slotId, vnClock, accounts = [], proxyGroups = [], settings = {}) {
    const targetNorm = normalizeSlotId(slotId);
    if (!targetNorm) return;
    const rawMap = new Map(proxyGroups.map((g) => [g.id, g]));
    for (const acc of accounts) {
      if (!acc.enabled) continue;
      const doneAlready = acc.dailyProgress?.bossHkKillsDate === vnClock.vnDate &&
        (acc.dailyProgress?.bossHkSlotsDone || []).some((s) => normalizeSlotId(s) === targetNorm);
      if (doneAlready) continue;
      const existingMiss = acc.dailyProgress?.bossHkMissReasons?.[targetNorm];
      if (existingMiss) continue;

      const rt = this.workers.get(acc.id);
      let reason = 'Chưa kịp đến lượt xoay ca 30p Boss HK (giới hạn 2 acc/IP)';
      if (!this.schedulerRunning) {
        reason = 'Chưa bật chạy hệ thống (Scheduler dừng)';
      } else if (rt && rt.status === 'ERROR') {
        reason = `Lỗi tab/mạng (${rt.error || 'mất kết nối'})`;
      } else if (rt && ['STARTING', 'LOGGING_IN'].includes(rt.status)) {
        reason = `Kẹt ở bước đăng nhập (${rt.phase || rt.status})`;
      } else if ((rt && rt.bossSlotTrackedId === targetNorm && rt.bossSlotStartedAt > 0) || this._bossTimedOutIds.has(acc.id)) {
        reason = 'Vào đánh nhưng chưa hạ kịp trong 30p (hết giờ Boss)';
      } else if (rawMap.get(acc.proxyGroupId || 'direct')?.maxOnline === 0) {
        reason = 'Nhóm Proxy đang ngoại tuyến / chưa kết nối';
      }
      this.store.markAccountBossSlotMissed(acc.id, targetNorm, vnClock.vnDate, reason);
    }
  }

  resetTransferStats() {
    const resetCount = this.store.resetAllTransferStats();
    this._log(null, `🗑 Đã đặt lại số liệu thống kê dồn Thư về 0 (${resetCount} tài khoản)`);
    this._emitState();
    return resetCount;
  }

  async _maybeRunGoldRebalance() {
    if (this._goldRebalanceBusy || this._interAccountTransferBusy) return;
    const settings = this.store.getSettings();
    if (this.vuotAiState?.running || this.vuotAiState?.preparing || this._isBossHkActiveNow(settings)) {
      this._lastGoldRebalanceAt = Date.now() + 120_000;
      return;
    }
    if (!settings.goldRebalanceEnabled) return;
    const now = Date.now();
    if (now < (this._lastGoldRebalanceAt || 0)) return;
    const nextGapMs = (20 + Math.floor(Math.random() * 16)) * 60_000;
    this._lastGoldRebalanceAt = now + nextGapMs;

    const minKeep = Math.max(1000, Number(settings.goldMinKeepVan) || 12000);
    const targetTopup = Math.max(minKeep + 1000, Number(settings.goldTargetTopupVan) || 18000);
    const donorReserve = Math.max(5000, Number(settings.goldDonorReserveVan) || 25000);

    const accounts = this.store.listAccounts().filter((a) => a.enabled);
    const running = accounts
      .map((acc) => ({ acc, rt: this.workers.get(acc.id), handle: this._getActiveHandle(this.workers.get(acc.id)) }))
      .filter(({ acc, rt, handle }) => rt && handle && rt.gold > 0 && (rt.charName || acc.charName));
    if (running.length < 2) return;

    const recipientEntry = running
      .map(({ acc, rt }) => {
        const tel = rt.telemetry || {};
        const need = computeGoldRebalanceNeed({
          goldVan: rt.gold,
          knbBoughtToday: tel.knbBoughtToday,
          knbDailyLimit: tel.knbDailyLimit || 1000,
          minKeepVan: minKeep,
          targetTopupVan: targetTopup
        });
        return { acc, rt, need };
      })
      .filter(({ acc, need }) => {
        if (!need.needGold) return false;
        const lastRecv = this._goldRebalanceRecvAt.get(acc.id) || 0;
        return now - lastRecv >= 4 * 3600_000;
      })
      .sort((a, b) => {
        if ((b.need.knbRem > 0 ? 1 : 0) !== (a.need.knbRem > 0 ? 1 : 0)) {
          return (b.need.knbRem > 0 ? 1 : 0) - (a.need.knbRem > 0 ? 1 : 0);
        }
        return b.need.shortfallVan - a.need.shortfallVan;
      })[0];
    if (!recipientEntry) return;
    const recipient = recipientEntry;

    const recGroup = recipient.rt.effectiveProxyGroupId || recipient.acc.proxyGroupId || 'direct';
    const donors = running
      .map(({ acc, rt }) => {
        const tel = rt.telemetry || {};
        const donorKnbRem = Math.max(0, (Number(tel.knbDailyLimit) || 1000) - (Number(tel.knbBoughtToday) || 0));
        const safeReserve = Math.max(donorReserve, donorKnbRem * 10 + 3000);
        return { acc, rt, safeReserve };
      })
      .filter(({ acc, rt, safeReserve }) => {
        if (acc.id === recipient.acc.id) return false;
        if (rt.transferInProgress) return false;
        if (rt.gold <= safeReserve) return false;
        const lastSent = this._goldRebalanceSentAt.get(acc.id) || 0;
        return now - lastSent >= 3600_000;
      })
      .sort((a, b) => {
        const aSame = (a.rt.effectiveProxyGroupId || a.acc.proxyGroupId || 'direct') === recGroup ? 1 : 0;
        const bSame = (b.rt.effectiveProxyGroupId || b.acc.proxyGroupId || 'direct') === recGroup ? 1 : 0;
        if (aSame !== bSame) return bSame - aSame;
        const aCap = this._isProxyCaptain(a.acc) ? 1 : 0;
        const bCap = this._isProxyCaptain(b.acc) ? 1 : 0;
        if (aCap !== bCap) return bCap - aCap;
        return (b.rt.gold - b.safeReserve) - (a.rt.gold - a.safeReserve);
      });
    const donor = donors[0];
    if (!donor) return;

    const rawNeed = Math.max(1000, recipient.need.shortfallVan);
    const avail = Math.max(0, donor.rt.gold - donor.safeReserve);
    let sendVan = Math.floor(Math.min(rawNeed, avail) / 500) * 500;
    if (sendVan < 1000) sendVan = Math.min(rawNeed, avail);
    if (sendVan < 1000) return;

    const notes = ['gui it bac', 'mua mau nhe', 'cam tam it van', 'do knb di'];
    const note = notes[Math.floor(Math.random() * notes.length)];
    const toName = String(recipient.rt.charName || recipient.acc.charName || '').trim();
    if (!toName) return;

    this._goldRebalanceBusy = true;
    this._interAccountTransferBusy = true;
    donor.rt.transferInProgress = true;
    try {
      const payloadJson = JSON.stringify({ toName, itemUids: [], gold: Math.round(sendVan * 10000), knb: 0, note });
      const res = await donor.handle.evaluate(
        `(async function(){
          if (!window.__VLM_EXTRAS__ || typeof window.__VLM_EXTRAS__.sendMail !== 'function') return { ok: false, error: 'no_bridge' };
          return await window.__VLM_EXTRAS__.sendMail(${payloadJson});
        })()`,
        true,
        20000
      );
      if (res && res.ok) {
        this._goldRebalanceRecvAt.set(recipient.acc.id, now);
        this._goldRebalanceSentAt.set(donor.acc.id, now);
        this._log(
          donor.acc.id,
          `💰 [Luân chuyển Vạn] ${donor.acc.username} → ${recipient.acc.username} (${toName}): +${sendVan.toLocaleString('vi-VN')} vạn (acc nhận: ${recipient.rt.gold.toLocaleString('vi-VN')} vạn)`,
          'success'
        );
        await new Promise((r) => setTimeout(r, 3500));
      } else {
        this._log(
          donor.acc.id,
          `⚠️ [Luân chuyển Vạn] ${donor.acc.username} → ${recipient.acc.username} thất bại: ${res?.error || res?.reason || 'unknown'}`,
          'warn'
        );
      }
    } catch (err) {
      this._log(donor.acc.id, `⚠️ [Luân chuyển Vạn] Lỗi: ${err.message}`, 'warn');
    } finally {
      donor.rt.transferInProgress = false;
      this._goldRebalanceBusy = false;
      this._interAccountTransferBusy = false;
    }
  }

  async _maybeRunGoldSetShare({ manual = false } = {}) {
    if (this._goldSetShareBusy || this._interAccountTransferBusy) return { ok: false, sent: 0, exchanged: 0, kim: 0, reason: 'busy', error: '⏳ Đang có tác vụ luân chuyển khác đang chạy, vui lòng thử lại sau vài giây.' };
    const settings = this.store.getSettings();
    if (!manual && !settings.goldSetShareEnabled) return { ok: true, sent: 0, exchanged: 0, kim: 0, reason: 'disabled' };
    if (!manual && (this.vuotAiState?.running || this.vuotAiState?.preparing || this._isBossHkActiveNow(settings))) {
      this._lastGoldSetShareAt = Date.now() + 120_000;
      return { ok: true, sent: 0, exchanged: 0, kim: 0, reason: 'va_or_boss_active' };
    }
    const now = Date.now();
    if (!manual && now < (this._lastGoldSetShareAt || 0)) return { ok: true, sent: 0, exchanged: 0, kim: 0, reason: 'cooldown' };
    if (!manual) {
      this._lastGoldSetShareAt = now + (20 + Math.floor(Math.random() * 11)) * 60_000;
    }

    const running = this.store.listAccounts()
      .filter((a) => a.enabled)
      .map((acc) => ({ acc, rt: this.workers.get(acc.id), handle: this._getActiveHandle(this.workers.get(acc.id)) }))
      .filter(({ acc, rt, handle }) => rt && handle && (rt.charName || acc.charName));
    if (running.length < 2) return { ok: true, sent: 0, exchanged: 0, kim: 0, reason: 'need_2_running' };

    this._goldSetShareBusy = true;
    this._interAccountTransferBusy = true;
    try {
      const snaps = [];
      const enabledSets = new Set();
      for (const { acc, rt, handle } of running) {
        const list = (acc.autoConfig?.autoExchangeGoldSets !== false && Array.isArray(acc.autoConfig?.exchangeGoldSets))
          ? acc.autoConfig.exchangeGoldSets
          : ['kim_phong', 'thien_hoang', 'dinh_quoc'];
        for (const sid of list) enabledSets.add(sid);
        try {
          const snap = await handle.evaluate(
            `(async function(){
              if (!window.__VLM_GAME_ACTIONS__ || typeof window.__VLM_GAME_ACTIONS__.getGoldSetPieceSnapshot !== 'function') return { ok: false, pieces: [] };
              return await window.__VLM_GAME_ACTIONS__.getGoldSetPieceSnapshot();
            })()`,
            true,
            15000
          );
          if (snap && snap.ok) {
            snaps.push({
              accountId: acc.id,
              username: acc.username,
              charName: snap.charName || rt.charName || acc.charName,
              role: acc.role || 'CLONE',
              used: snap.used,
              daily: snap.daily,
              freeSlots: snap.freeSlots,
              transferInProgress: Boolean(rt.transferInProgress),
              pieces: Array.isArray(snap.pieces) ? snap.pieces : []
            });
          }
        } catch {}
      }
      if (snaps.length < 2 || enabledSets.size === 0) {
        return { ok: true, sent: 0, exchanged: 0, kim: 0, reason: 'no_pieces' };
      }
      let mailGoldFee = 0;
      for (const { handle } of running) {
        try {
          const feeVal = await handle.evaluate(
            `(async function(){
              try {
                if (typeof localTradeApi !== 'function') return 0;
                const opt = await localTradeApi('/api/market/options');
                return Number(opt && opt.rules && opt.rules.mailGold) || 0;
              } catch (_) { return 0; }
            })()`,
            true,
            5000
          );
          if (Number(feeVal) > 0) {
            mailGoldFee = Number(feeVal);
            break;
          }
        } catch {}
      }
      const plan = pickGoldSetShareTransfers(snaps, {
        enabledSetIds: [...enabledSets],
        manual,
        now,
        sentAtMap: this._goldSetShareSentAt,
        mailGoldFee
      });
      if (!plan.length) {
        return { ok: true, sent: 0, exchanged: 0, kim: 0, reason: 'no_complete_set' };
      }

      let sent = 0;
      const receiverIds = new Set();
      for (const mv of plan) {
        const donorRt = this.workers.get(mv.fromAccountId);
        const donorHandle = this._getActiveHandle(donorRt);
        if (!donorRt || !donorHandle || donorRt.transferInProgress) continue;
        donorRt.transferInProgress = true;
        try {
          const payloadJson = JSON.stringify({
            toName: mv.toCharName,
            itemUids: mv.itemUids,
            gold: 0,
            knb: 0,
            note: 'ghep bo hk'
          });
          const r = await donorHandle.evaluate(
            `(async function(){
              if (!window.__VLM_EXTRAS__ || typeof window.__VLM_EXTRAS__.sendMail !== 'function') return { ok: false, error: 'no_bridge' };
              return await window.__VLM_EXTRAS__.sendMail(${payloadJson});
            })()`,
            true,
            20000
          );
          if (r && r.ok) {
            sent += mv.itemUids.length;
            receiverIds.add(mv.toAccountId);
            this._log(
              mv.fromAccountId,
              `🟡 [Ghép HKC] ${mv.fromUsername} → ${mv.toUsername} (${mv.setName}): gửi ${mv.itemUids.length} món (${mv.pieceNames.join(', ')})`,
              'success'
            );
          } else {
            this._log(mv.fromAccountId, `⚠️ [Ghép HKC] Gửi thất bại: ${r?.error || r?.reason || 'unknown'}`, 'warn');
          }
        } catch (err) {
          this._log(mv.fromAccountId, `⚠️ [Ghép HKC] Lỗi gửi: ${err.message}`, 'warn');
        } finally {
          donorRt.transferInProgress = false;
        }
        await new Promise((r) => setTimeout(r, 2200));
      }

      let exchanged = 0;
      let kim = 0;
      if (receiverIds.size > 0) {
        await new Promise((r) => setTimeout(r, 1500));
        const { vnDate } = getVnClock();
        const setIdsJson = JSON.stringify([...enabledSets]);
        for (const rid of receiverIds) {
          const recRt = this.workers.get(rid);
          const recHandle = this._getActiveHandle(recRt);
          if (!recRt || !recHandle) continue;
          try {
            const ex = await recHandle.evaluate(
              `(async function(){
                const a = window.__VLM_GAME_ACTIONS__;
                const x = window.__VLM_EXTRAS__;
                const runWork = async () => {
                  if (x && typeof x.claimAllMail === 'function') {
                    await x.claimAllMail();
                  }
                  if (!a || typeof a.exchangeGoldSets !== 'function') return { ok: false, exchanged: 0, kim: 0 };
                  return await a.exchangeGoldSets(${setIdsJson});
                };
                if (window.__VLM_TOWN_RUNNER__ && typeof window.__VLM_TOWN_RUNNER__.run === 'function') {
                  return await window.__VLM_TOWN_RUNNER__.run(runWork, { maxWaitMs: 12000 });
                }
                return await runWork();
              })()`,
              true,
              35000
            );
            if (ex && ex.exchanged > 0) {
              exchanged += Number(ex.exchanged) || 0;
              kim += Number(ex.kim) || 0;
              this.store.recordKnbLedger(rid, vnDate, { goldSetKim: Number(ex.kim) || 0, goldSetCount: Number(ex.exchanged) || 0 });
              this._log(rid, `👑 [Ghép HKC] Đã đổi ${ex.exchanged} bộ (${(ex.sets || []).join(', ')}) → +${ex.kim} KNB qua Thư (${ex.used}/${ex.daily})`, 'success');
            }
          } catch {}
        }
      }
      return { ok: true, sent, exchanged, kim, transfers: plan.length };
    } finally {
      this._goldSetShareBusy = false;
      this._interAccountTransferBusy = false;
    }
  }

  async _maybeRunHorseShare({ manual = false } = {}) {
    if (this._horseShareBusy || this._interAccountTransferBusy) return { ok: false, sent: 0, opened: 0, sold: 0, reason: 'busy', error: '⏳ Đang có tác vụ luân chuyển khác đang chạy, vui lòng thử lại sau vài giây.' };
    const settings = this.store.getSettings();
    if (!manual && !settings.horseShareEnabled) return { ok: true, sent: 0, opened: 0, sold: 0, reason: 'disabled' };
    if (!manual && (this.vuotAiState?.running || this.vuotAiState?.preparing || this._isBossHkActiveNow(settings))) {
      this._lastHorseShareAt = Date.now() + 120_000;
      return { ok: true, sent: 0, opened: 0, sold: 0, reason: 'va_or_boss_active' };
    }
    const now = Date.now();
    if (!manual && now < (this._lastHorseShareAt || 0)) return { ok: true, sent: 0, opened: 0, sold: 0, reason: 'cooldown' };
    if (!manual) {
      const nextGapMs = (15 + Math.floor(Math.random() * 11)) * 60_000;
      this._lastHorseShareAt = now + nextGapMs;
    }

    const enabledAccounts = this.store.listAccounts().filter((a) => a.enabled);
    const running = enabledAccounts
      .map((acc) => ({ acc, rt: this.workers.get(acc.id), handle: this._getActiveHandle(this.workers.get(acc.id)) }))
      .filter(({ acc, rt, handle }) => rt && handle && (rt.charName || acc.charName));
    if (running.length < 1) return { ok: true, sent: 0, opened: 0, sold: 0, reason: 'none_running' };
    if (running.length < 2 && !settings.horseAutoOpenChests) return { ok: true, sent: 0, opened: 0, sold: 0, reason: 'need_2_running' };

    this._horseShareBusy = true;
    this._interAccountTransferBusy = true;
    try {
      let opened = 0;
      const snapshots = [];
      for (const { acc, rt, handle } of running) {
        try {
          if (settings.horseAutoOpenChests) {
            const openRes = await handle.evaluate(
              `(async function(){
                if (!window.__VLM_EXTRAS__ || typeof window.__VLM_EXTRAS__.openHorseChests !== 'function') return { ok: false, opened: 0 };
                return await window.__VLM_EXTRAS__.openHorseChests();
              })()`,
              true,
              25000
            );
            const got = Number(openRes?.opened) || 0;
            if (got > 0) {
              opened += got;
              this._log(acc.id, `🎁 [Chia Ngựa] ${acc.username}: mở ${got} Rương Ngựa`, 'success');
            }
            await new Promise((r) => setTimeout(r, 2000));
          }
          const snap = await handle.evaluate(
            `(async function(){
              if (!window.__VLM_EXTRAS__ || typeof window.__VLM_EXTRAS__.getHorseSnapshot !== 'function') return { ok: false };
              try { if (typeof window.__VLM_EXTRAS__.stashNewHorses === 'function') await window.__VLM_EXTRAS__.stashNewHorses(); } catch (_) {}
              return window.__VLM_EXTRAS__.getHorseSnapshot();
            })()`,
            true,
            18000
          );
          if (!snap || !snap.ok) continue;
          rt.horseSummary = {
            owned: Array.isArray(snap.owned) ? snap.owned.length : 0,
            total: Number(snap.total) || 0,
            hpPct: Number(snap.hpPct) || 0,
            xpPct: Number(snap.xpPct) || 0,
            spareCount: Array.isArray(snap.spares) ? snap.spares.length : 0,
            chests: Number(snap.horseChests) || 0
          };
          snapshots.push({
            accountId: acc.id,
            username: acc.username,
            role: acc.role,
            charName: String(rt.charName || acc.charName || '').trim(),
            transferInProgress: Boolean(rt.transferInProgress),
            owned: snap.owned,
            stableCount: snap.stableCount,
            stableCap: snap.stableCap,
            spares: snap.spares
          });
        } catch {}
      }
      const plan = pickHorseShareTransfers(snapshots, {
        manual,
        now,
        sentAtMap: new Map(this._horseShareSentAt),
        maxTransfers: manual ? 6 : 1
      });

      const notes = ['gui con ngua', 'bo sung ma truong', 'tang con ngua ne'];
      let sent = 0;
      const sentUids = new Set();
      const recipientIdsToClaim = new Set();
      for (const item of plan) {
        const donorRt = this.workers.get(item.donorId);
        const donorHandle = this._getActiveHandle(donorRt);
        if (!donorRt || !donorHandle) continue;
        const note = notes[Math.floor(Math.random() * notes.length)];
        donorRt.transferInProgress = true;
        try {
          const payloadJson = JSON.stringify({
            toName: item.toName,
            itemUids: [item.horse.uid],
            gold: 0,
            knb: 0,
            note
          });
          const res = await donorHandle.evaluate(
            `(async function(){
              if (!window.__VLM_EXTRAS__ || typeof window.__VLM_EXTRAS__.sendMail !== 'function') return { ok: false, error: 'no_bridge' };
              return await window.__VLM_EXTRAS__.sendMail(${payloadJson});
            })()`,
            true,
            20000
          );
          if (res && res.ok) {
            sent += 1;
            sentUids.add(item.horse.uid);
            this._horseShareSentAt.set(item.donorId, now);
            recipientIdsToClaim.add(item.recipientId);
            this._log(
              item.donorId,
              `🐎 [Chia Ngựa] ${item.donorName} → ${item.recipientName} (${item.toName}): ${item.horse.name}`,
              'success'
            );
          } else {
            this._log(
              item.donorId,
              `⚠️ [Chia Ngựa] ${item.donorName} → ${item.recipientName} thất bại (${item.horse.name}): ${res?.error || res?.reason || 'unknown'}`,
              'warn'
            );
          }
        } catch (err) {
          this._log(item.donorId, `⚠️ [Chia Ngựa] Lỗi: ${err.message}`, 'warn');
        } finally {
          donorRt.transferInProgress = false;
        }
        await new Promise((r) => setTimeout(r, 2200));
      }

      if (recipientIdsToClaim.size > 0) {
        await new Promise((r) => setTimeout(r, 2500));
        for (const recId of recipientIdsToClaim) {
          const recAcc = this.store.getAccount(recId);
          const recRt = this.workers.get(recId);
          const recHandle = this._getActiveHandle(recRt);
          if (!recRt || !recHandle) continue;
          if (!manual && recAcc?.autoConfig?.autoClaimMail === false) continue;
          await recHandle.evaluate(buildMainClaimMailScript({ humanize: true, maxPerCall: 10 }), true, 30000)
            .then(() => recHandle.evaluate('(async function(){if(window.__VLM_EXTRAS__&&window.__VLM_EXTRAS__.stashNewHorses)await window.__VLM_EXTRAS__.stashNewHorses();})()', true, 12000))
            .catch(() => {});
        }
      }

      let sold = 0;
      if (settings.horseAutoSellExcess) {
        const sellPlan = pickExcessHorsesToSell(snapshots, {
          allEnabledCount: enabledAccounts.length,
          sentUids
        });
        for (const entry of sellPlan) {
          const rt = this.workers.get(entry.accountId);
          const handle = this._getActiveHandle(rt);
          if (!rt || !handle) continue;
          try {
            const sellRes = await handle.evaluate(
              `(async function(){
                if (!window.__VLM_EXTRAS__ || typeof window.__VLM_EXTRAS__.sellSpareHorses !== 'function') return { ok: false, sold: 0 };
                return await window.__VLM_EXTRAS__.sellSpareHorses(${JSON.stringify(entry.uids)});
              })()`,
              true,
              25000
            );
            const cnt = Number(sellRes?.sold) || 0;
            if (cnt > 0) {
              sold += cnt;
              const names = Array.isArray(sellRes.soldNames) && sellRes.soldNames.length ? sellRes.soldNames.join(', ') : entry.names.join(', ');
              this._log(entry.accountId, `🪙 [Chia Ngựa] ${entry.username}: bán ${cnt} ngựa dư (toàn dàn đã đủ): ${names}`, 'success');
            }
          } catch {}
          await new Promise((r) => setTimeout(r, 2000));
        }
      }

      if (manual && opened === 0 && sent === 0 && sold === 0) {
        this._log(null, '🐎 [Chia Ngựa] Không có rương ngựa/ngựa dư phù hợp để xử lý.');
      }
      this._emitState();
      return { ok: true, sent, opened, sold };
    } finally {
      this._horseShareBusy = false;
      this._interAccountTransferBusy = false;
    }
  }

  async _unpackMainHkmpShardsOnPage(acc, rt, opts = null) {
    const handle = this._getActiveHandle(rt);
    if (!rt || !handle) return { ok: false, unpackedPacks: 0, unpackedShards: 0, items: [] };
    try {
      const optsJson = opts ? JSON.stringify(opts) : 'undefined';
      const res = await handle.evaluate(
        `(async function(){
          if (!window.__VLM_EXTRAS__ || typeof window.__VLM_EXTRAS__.unpackHkmpShards !== 'function') {
            return { ok: false, unpackedPacks: 0, unpackedShards: 0, items: [], error: 'no_bridge' };
          }
          return await window.__VLM_EXTRAS__.unpackHkmpShards(${optsJson});
        })()`,
        true,
        30000
      );
      const packs = Number(res?.unpackedPacks) || 0;
      const shards = Number(res?.unpackedShards) || 0;
      if (packs > 0) {
        this._log(acc.id, `📂 [Mảnh HKMP] ${rt.charName || acc.charName || acc.username} đã mở ${packs} gói (+${shards} mảnh)`, 'success');
      }
      return { ok: Boolean(res?.ok), unpackedPacks: packs, unpackedShards: shards, items: Array.isArray(res?.items) ? res.items : [], error: res?.error || '' };
    } catch (err) {
      return { ok: false, unpackedPacks: 0, unpackedShards: 0, items: [], error: String(err?.message || err) };
    }
  }

  async _collectHkmpShardSnapshots() {
    const accounts = this.store.listAccounts();
    const snaps = [];
    for (const acc of accounts) {
      const rt = this.workers.get(acc.id);
      const base = {
        accountId: acc.id,
        username: acc.username,
        charName: String(rt?.charName || acc.charName || '').trim(),
        role: acc.role || 'CLONE',
        online: false,
        faction: '',
        level: Number(rt?.telemetry?.lvl || rt?.lvl || 0) || 0,
        shards: [],
        packed: [],
        invUsed: 0,
        invMax: 60,
        freeSlots: 0,
        packRefused: ''
      };
      const handle = this._getActiveHandle(rt);
      if (!rt || !handle) {
        snaps.push(base);
        continue;
      }
      try {
        const res = await handle.evaluate(
          `(async function(){
            if (!window.__VLM_EXTRAS__ || typeof window.__VLM_EXTRAS__.getHkmpShardSnapshot !== 'function') {
              return { ok: false, error: 'no_bridge' };
            }
            return await window.__VLM_EXTRAS__.getHkmpShardSnapshot();
          })()`,
          true,
          15000
        );
        if (res && res.ok) {
          snaps.push({
            ...base,
            online: true,
            charName: String(res.charName || base.charName).trim(),
            faction: String(res.faction || ''),
            level: Number(res.level || base.level || 0) || 0,
            shards: Array.isArray(res.shards) ? res.shards : [],
            packed: Array.isArray(res.packed) ? res.packed : [],
            invUsed: Number(res.invUsed) || 0,
            invMax: Number(res.invMax) || 60,
            freeSlots: Number(res.freeSlots) || 0,
            packRefused: String(res.packRefused || '')
          });
        } else {
          snaps.push(base);
        }
      } catch {
        snaps.push(base);
      }
    }
    return snaps;
  }

  async exchangeGoldSetsForAccount(accountId) {
    const acc = this.store.getAccount(accountId);
    if (!acc) return { ok: false, error: 'Không tìm thấy tài khoản.' };
    const rt = this.workers.get(accountId);
    const handle = this._getActiveHandle(rt);
    if (!rt || !handle) {
      return { ok: false, error: 'Tài khoản chưa online.' };
    }
    const setIds = Array.isArray(acc.autoConfig?.exchangeGoldSets)
      ? acc.autoConfig.exchangeGoldSets
      : ['kim_phong', 'thien_hoang', 'dinh_quoc'];
    try {
      const res = await handle.evaluate(
        `(async () => {
          const a = window.__VLM_GAME_ACTIONS__;
          if (!a || typeof a.exchangeGoldSets !== 'function') return { ok: false, error: 'Chưa sẵn sàng API Thu Hồi Sứ' };
          const work = () => a.exchangeGoldSets(${JSON.stringify(setIds)});
          if (window.__VLM_TOWN_RUNNER__ && typeof window.__VLM_TOWN_RUNNER__.run === 'function') {
            return await window.__VLM_TOWN_RUNNER__.run(work, { maxWaitMs: 12000 });
          }
          return await work();
        })()`,
        true,
        35000
      );
      if (res && res.exchanged > 0) {
        this._log(accountId, `👑 [Thu Hồi Sứ] ${acc.charName || acc.username}: đổi ${res.exchanged} bộ (${(res.sets || []).join(', ')}) → +${res.kim} KNB qua Thư (${res.used}/${res.daily})`, 'success');
      } else if (res && ((res.errors && res.errors.length) || res.reason)) {
        const detail = (res.errors && res.errors.length) ? res.errors.join('; ') : res.reason;
        this._log(accountId, `⚠️ [Thu Hồi Sứ] ${acc.charName || acc.username}: chưa đổi được bộ (${detail})`, 'warn');
      }
      return res || { ok: false, error: 'Không có phản hồi' };
    } catch (e) {
      return { ok: false, error: e.message || String(e) };
    }
  }

  async scanHkmpShards() {
    const snaps = await this._collectHkmpShardSnapshots();
    this._hkmpShardReport = aggregateHkmpShards(snaps);
    this._emitState();
    return this._hkmpShardReport;
  }

  async unpackMainHkmpShards() {
    if (this._hkmpShardBusy || this._interAccountTransferBusy) {
      return { ok: false, error: 'Đang xử lý luân chuyển tài nguyên liên tài khoản, vui lòng chờ lượt hiện tại hoàn tất...' };
    }
    this._hkmpShardBusy = true;
    this._interAccountTransferBusy = true;
    try {
      const allAccounts = this.store.listAccounts();
      const snaps = await this._collectHkmpShardSnapshots();
      const mainAcc = allAccounts.find((a) => a.role === 'MAIN') || null;
      const mainRt = mainAcc ? this.workers.get(mainAcc.id) : null;
      const mainCharName = String(mainRt?.charName || mainAcc?.charName || '').trim();
      const factionTargetMap = resolveHkmpFactionTargets(snaps);
      let claimed = 0;
      let unpackedPacks = 0;
      let unpackedShards = 0;
      for (const acc of allAccounts) {
        const rt = this.workers.get(acc.id);
        const handle = this._getActiveHandle(rt);
        if (!rt || !handle) continue;
        try {
          for (let round = 0; round < 3; round++) {
            try {
              const cr = await handle.evaluate(
                `(async function(){
                  if (window.__VLM_EXTRAS__ && typeof window.__VLM_EXTRAS__.claimAllMail === 'function') {
                    return await window.__VLM_EXTRAS__.claimAllMail({ maxPerCall: 20, keepInTown: true, skipChores: true });
                  }
                  return await (${buildMainClaimMailScript({ humanize: false, maxPerCall: 20 })});
                })()`,
                true,
                35000
              );
              const got = Number(cr?.claimed) || 0;
              claimed += got;
              if (got < 20) break;
            } catch {
              break;
            }
          }
          if (acc.role === 'MAIN') {
            const ur = await this._unpackMainHkmpShardsOnPage(acc, rt, { keepInTown: false, skipChores: true });
            unpackedPacks += Number(ur.unpackedPacks) || 0;
            unpackedShards += Number(ur.unpackedShards) || 0;
          } else {
            const freshSnap = await handle.evaluate(
              `(async function(){
                if (!window.__VLM_EXTRAS__ || typeof window.__VLM_EXTRAS__.getHkmpShardSnapshot !== 'function') return { ok: false };
                return await window.__VLM_EXTRAS__.getHkmpShardSnapshot();
              })()`,
              true,
              15000
            ).catch(() => null);
            if (freshSnap && freshSnap.ok) {
              const cls = classifyHkmpBagPacks(
                { ...freshSnap, accountId: acc.id, role: acc.role },
                { mode: 'BY_FACTION', mainAccountId: mainAcc?.id || '', mainCharName, factionTargetMap }
              );
              const selfUids = cls.toUnpackSelf.map((p) => p.uid);
              if (selfUids.length > 0) {
                const ur = await this._unpackMainHkmpShardsOnPage(acc, rt, { uids: selfUids, keepInTown: false, skipChores: true });
                unpackedPacks += Number(ur.unpackedPacks) || 0;
                unpackedShards += Number(ur.unpackedShards) || 0;
              }
            }
          }
        } finally {
          try {
            await handle.evaluate(
              `(async function(){
                if (window.__VLM_TOWN_RUNNER__ && typeof window.__VLM_TOWN_RUNNER__.releaseTownHold === 'function' && Number(window.__VLM_TOWN_HOLD_UNTIL__ || 0) > 0) {
                  return await window.__VLM_TOWN_RUNNER__.releaseTownHold();
                }
                return { ok: true };
              })()`,
              true,
              10000
            );
          } catch {}
        }
        await new Promise((r) => setTimeout(r, 2000));
      }
      if (claimed > 0 || unpackedPacks > 0) {
        this._log(null, `📬 [Mảnh HKMP] Đã nhận ${claimed} thư & mở ${unpackedPacks} gói (+${unpackedShards} mảnh)`, 'success');
      }
      const report = await this.scanHkmpShards();
      return { ok: true, claimed, unpackedPacks, unpackedShards, report };
    } finally {
      this._hkmpShardBusy = false;
      this._interAccountTransferBusy = false;
    }
  }

  async runHkmpShardTransfer(mode = 'TO_MAIN', filter = null) {
    if (this._hkmpShardBusy || this._interAccountTransferBusy) {
      return { ok: false, error: 'Đang xử lý luân chuyển tài nguyên liên tài khoản, vui lòng chờ lượt hiện tại hoàn tất...' };
    }
    const transferMode = String(mode || 'TO_MAIN').toUpperCase() === 'BY_FACTION' ? 'BY_FACTION' : 'TO_MAIN';
    const normFilter = {
      faction: String(filter?.faction || '').trim(),
      grps: Array.isArray(filter?.grps)
        ? filter.grps.map((n) => Math.floor(Number(n) || 0)).filter((n) => n > 0)
        : [],
      label: String(filter?.label || '').trim()
    };
    const hasFilter = Boolean(normFilter.faction || normFilter.grps.length > 0);
    const allAccounts = this.store.listAccounts();
    const mainAcc = allAccounts.find((a) => a.role === 'MAIN') || null;
    const mainRt = mainAcc ? this.workers.get(mainAcc.id) : null;
    let mainCharName = String(mainRt?.charName || mainAcc?.charName || '').trim();
    if (!mainCharName) {
      const fallback = allAccounts.find((a) => a.role !== 'MAIN' && a.transferConfig?.targetMainCharName);
      mainCharName = String(fallback?.transferConfig?.targetMainCharName || '').trim();
    }
    if (transferMode === 'TO_MAIN' && !mainCharName) {
      return { ok: false, error: 'Chưa xác định được tên nhân vật acc Main' };
    }
    const scopeLabel = hasFilter
      ? (normFilter.label || normFilter.faction || `Bộ #${normFilter.grps.join(',')}`)
      : (transferMode === 'BY_FACTION' ? 'theo phái' : 'toàn bộ');

    this._hkmpShardBusy = true;
    this._interAccountTransferBusy = true;
    try {
      if (hasFilter) {
        this._log(null, `🎯 [Dồn HKMP] Bắt đầu quét & dồn ${scopeLabel} về ${mainCharName} (tối đa ${MAX_HKMP_ITEMS_PER_MAIL} món/thư)...`, 'info');
      } else if (transferMode === 'BY_FACTION') {
        this._log(null, `🔀 [Dồn HKMP] Bắt đầu quét & luân chuyển mảnh HKMP theo phái (tối đa ${MAX_HKMP_ITEMS_PER_MAIL} món/thư)...`, 'info');
      } else {
        this._log(null, `📦 [Dồn HKMP] Bắt đầu quét & dồn toàn bộ mảnh HKMP về ${mainCharName} (tối đa ${MAX_HKMP_ITEMS_PER_MAIL} món/thư)...`, 'info');
      }

      const snaps = await this._collectHkmpShardSnapshots();
      const factionTargetMap = resolveHkmpFactionTargets(snaps);
      const onlineCount = snaps.filter((s) => s && s.online).length;
      // Precompute combined totals & per-target owned counts for craft-priority sorting (near/craftable first!)
      const combinedMap = new Map();
      const targetHaveByChar = new Map();
      for (const s of snaps) {
        if (!s || !s.online) continue;
        const cName = String(s.charName || '').trim();
        if (cName && !targetHaveByChar.has(cName)) targetHaveByChar.set(cName, new Map());
        const haveMap = cName ? targetHaveByChar.get(cName) : null;
        for (const it of [...(s.shards || []), ...(s.packed || [])]) {
          const nm = String(it?.name || '').trim();
          const cnt = Math.max(0, Math.floor(Number(it?.count) || 0));
          const cost = Math.max(0, Number(it?.cost) || 0);
          if (!nm || cnt <= 0) continue;
          const prev = combinedMap.get(nm) || { total: 0, cost: 0 };
          prev.total += cnt;
          if (!prev.cost && cost) prev.cost = cost;
          combinedMap.set(nm, prev);
          if (haveMap) haveMap.set(nm, (haveMap.get(nm) || 0) + cnt);
        }
      }

      const pickTargetForItem = (senderSnap, itemFaction) => {
        if (transferMode === 'BY_FACTION') {
          const fk = normHkmpFactionKey(itemFaction);
          const fTarget = fk ? factionTargetMap.get(fk) : null;
          if (fTarget) {
            if (fTarget.accountId === senderSnap.accountId) return null;
            return { accountId: fTarget.accountId, charName: fTarget.charName, label: `${fTarget.charName} (${fTarget.faction})` };
          }
        }
        if (mainAcc && senderSnap.accountId === mainAcc.id) return null;
        if (senderSnap.role === 'MAIN') return null;
        if (!mainCharName) return null;
        return { accountId: mainAcc?.id || '', charName: mainCharName, label: mainCharName };
      };

      // Scan summary for matching outgoing items across online accounts
      let matchLooseShards = 0;
      const matchLooseKindsSet = new Set();
      let matchReadyPacks = 0;
      let matchReadyShards = 0;
      let matchAccCount = 0;
      for (const s of snaps) {
        if (!s || !s.online) continue;
        let hasMatch = false;
        for (const it of (s.shards || [])) {
          if (!matchesHkmpFilter(it, normFilter)) continue;
          if (!pickTargetForItem(s, it?.faction)) continue;
          const cnt = Math.max(0, Math.floor(Number(it?.count) || 0));
          if (cnt > 0) {
            matchLooseShards += cnt;
            matchLooseKindsSet.add(String(it.name || ''));
            hasMatch = true;
          }
        }
        for (const p of (s.packed || [])) {
          if (!matchesHkmpFilter(p, normFilter)) continue;
          if (!pickTargetForItem(s, p?.faction)) continue;
          const cnt = Math.max(0, Math.floor(Number(p?.count) || 0));
          if (cnt > 0) {
            matchReadyPacks++;
            matchReadyShards += cnt;
            hasMatch = true;
          }
        }
        if (hasMatch) matchAccCount++;
      }
      this._log(
        null,
        `🔍 [Dồn HKMP] Quét ${onlineCount}/${snaps.length} acc online: tìm thấy ${matchLooseShards} mảnh rời (${matchLooseKindsSet.size} loại) + ${matchReadyPacks} gói sẵn (${matchReadyShards} mảnh) trên ${matchAccCount} acc phụ.`,
        'info'
      );

      if (matchLooseShards === 0 && matchReadyPacks === 0) {
        const report = aggregateHkmpShards(snaps);
        this._hkmpShardReport = report;
        this._log(null, `ℹ️ [Dồn HKMP] Không có mảnh HKMP (${scopeLabel}) nào cần gửi trên các acc online.`, 'info');
        return {
          ok: true,
          mode: transferMode,
          scopeLabel,
          targetMain: mainCharName,
          sentPacks: 0,
          sentShards: 0,
          sentMails: 0,
          unpackedPacks: 0,
          unpackedShards: 0,
          skipped: [],
          report
        };
      }

      let sentPacks = 0;
      let sentShards = 0;
      let sentMails = 0;
      let unpackedPacks = 0;
      let unpackedShards = 0;
      const skipped = [];
      const recipientIds = new Set();
      const cappedTargets = new Set();
      const cappedSenders = new Set();

      const releaseTownHoldSafe = async (handle) => {
        try {
          await handle.evaluate(
            `(async function(){
              if (window.__VLM_TOWN_RUNNER__ && typeof window.__VLM_TOWN_RUNNER__.releaseTownHold === 'function' && Number(window.__VLM_TOWN_HOLD_UNTIL__ || 0) > 0) {
                return await window.__VLM_TOWN_RUNNER__.releaseTownHold();
              }
              return { ok: true };
            })()`,
            true,
            10000
          );
        } catch {}
      };

      const unpackToFreeBag = async (senderAccObj, senderRt, uids, keepInTown, targetName, reasonStr) => {
        if (!Array.isArray(uids) || uids.length === 0) return;
        const ur = await this._unpackMainHkmpShardsOnPage(senderAccObj, senderRt, { uids, keepInTown: Boolean(keepInTown), skipChores: true });
        const up = Number(ur?.unpackedPacks) || 0;
        const us = Number(ur?.unpackedShards) || 0;
        unpackedPacks += up;
        unpackedShards += us;
        if (up > 0) {
          this._log(senderAccObj.id, `🔓 [Dồn HKMP] ${senderAccObj.username} → ${targetName}: đạt giới hạn server (${reasonStr}) → tự mở lại ${up} gói (+${us} mảnh) để giải phóng rương, hôm sau gửi tiếp!`, 'warn');
        }
      };

      const sendPackMail = async (handle, toName, itemUids, keepInTown = false) => {
        const numericUids = (Array.isArray(itemUids) ? itemUids : [])
          .map((u) => Number(u))
          .filter((n) => Number.isSafeInteger(n) && n > 0);
        const payloadJson = JSON.stringify({
          toName,
          itemUids: numericUids,
          gold: 0,
          knb: 0,
          note: 'gui manh hkmp'
        });
        const optsJson = JSON.stringify({ keepInTown: Boolean(keepInTown), skipChores: true });
        return handle.evaluate(
          `(async function(){
            if (!window.__VLM_EXTRAS__ || typeof window.__VLM_EXTRAS__.sendMail !== 'function') return { ok: false, error: 'no_bridge' };
            return await window.__VLM_EXTRAS__.sendMail(${payloadJson}, ${optsJson});
          })()`,
          true,
          30000
        );
      };

      const scoreItemListTop = (items, targetName) => {
        let best = 0;
        const thMap = targetHaveByChar.get(targetName) || new Map();
        for (const it of (Array.isArray(items) ? items : [])) {
          const nm = String(it?.name || '').trim();
          const info = combinedMap.get(nm) || {};
          const sc = scoreHkmpShardPriority({
            count: Number(it?.count) || 0,
            cost: Math.max(Number(it?.cost) || 0, Number(info.cost) || 0),
            targetHave: thMap.get(nm) || 0,
            combinedTotal: info.total || (Number(it?.count) || 0)
          });
          if (sc > best) best = sc;
        }
        return best;
      };

      const scoreOutgoingSnap = (s) => {
        if (!s || !s.online) return -1;
        let best = 0;
        for (const it of [...(s.shards || []), ...(s.packed || [])]) {
          if (!matchesHkmpFilter(it, normFilter)) continue;
          const t = pickTargetForItem(s, it?.faction);
          if (!t) continue;
          const sc = scoreItemListTop([it], t.charName);
          if (sc > best) best = sc;
        }
        return best;
      };
      const orderedSnaps = snaps.slice().sort((a, b) => scoreOutgoingSnap(b) - scoreOutgoingSnap(a));

      for (const snap of orderedSnaps) {
        if (!snap.online) continue;
        if ((!snap.shards || snap.shards.length === 0) && (!snap.packed || snap.packed.length === 0)) continue;

        const cls = classifyHkmpBagPacks(snap, {
          mode: transferMode,
          mainAccountId: mainAcc?.id || '',
          mainCharName,
          factionTargetMap,
          filter: hasFilter ? normFilter : null
        });
        for (const bl of cls.blockedLocked) {
          skipped.push({ username: snap.username, reason: `locked_pack:${bl.reason}` });
          this._log(snap.accountId, `⚠️ [Dồn HKMP] ${snap.username}: gói khóa ${bl.item.name} không thể mở để gói lại (${bl.reason})`, 'warn');
        }

        const allTargetsMap = new Map();
        const ensureTargetBucket = (target) => {
          if (!allTargetsMap.has(target.charName)) {
            allTargetsMap.set(target.charName, { target, readyPacked: [], rawShards: [] });
          }
          return allTargetsMap.get(target.charName);
        };
        for (const { target, item } of cls.toSendDirect) {
          ensureTargetBucket(target).readyPacked.push(item);
        }
        let skippedSmallLoose = 0;
        for (const s of (snap.shards || [])) {
          if (!matchesHkmpFilter(s, normFilter)) continue;
          const t = pickTargetForItem(snap, s.faction);
          if (!t) continue;
          if (!hasFilter) {
            const nm = String(s.name || '').trim();
            const cnt = Math.max(0, Math.floor(Number(s.count) || 0));
            const info = combinedMap.get(nm);
            const cost = Math.max(0, Number(s.cost) || 0, info?.cost || 0);
            const canCraftNow = cost > 0 && (info?.total || cnt) >= cost;
            if (!canCraftNow && cnt < 5) {
              skippedSmallLoose++;
              continue;
            }
          }
          ensureTargetBucket(t).rawShards.push(s);
        }
        if (skippedSmallLoose > 0) {
          this._log(snap.accountId, `💡 [Dồn HKMP] ${snap.username}: giữ lại ${skippedSmallLoose} loại mảnh rời (<5 mảnh, chưa đủ ghép) để tiết kiệm phí gửi gói.`, 'info');
        }

        if (cls.toUnpackSelf.length === 0 && cls.toUnlockRepack.length === 0 && allTargetsMap.size === 0) continue;

        const rt = this.workers.get(snap.accountId);
        const handle = this._getActiveHandle(rt);
        if (!rt || !handle) continue;
        if (rt.transferInProgress) {
          skipped.push({ username: snap.username, reason: 'busy_transfer' });
          continue;
        }

        const senderAcc = allAccounts.find((a) => a.id === snap.accountId) || { id: snap.accountId, username: snap.username, charName: snap.charName };
        let accSentMails = 0;
        let accSentPacks = 0;
        let accSentShards = 0;
        let freedByUnpack = 0;
        const sentTargets = new Set();
        const sentItemCounts = new Map();
        const recordSentItem = (nm, cnt) => {
          const clean = String(nm || '').trim();
          if (!clean || cnt <= 0) return;
          sentItemCounts.set(clean, (sentItemCounts.get(clean) || 0) + cnt);
        };

        rt.transferInProgress = true;
        try {
          const preUnpackUids = [
            ...cls.toUnpackSelf.map((p) => p.uid),
            ...cls.toUnlockRepack.map((x) => x.item.uid)
          ];
          const willSendAfterPre = allTargetsMap.size > 0 || cls.toUnlockRepack.length > 0;
          if (preUnpackUids.length > 0) {
            const ur = await this._unpackMainHkmpShardsOnPage(senderAcc, rt, {
              uids: preUnpackUids,
              keepInTown: willSendAfterPre,
              skipChores: true
            });
            const openedUidSet = new Set((ur.items || []).map((it) => String(it.uid)));
            freedByUnpack = (ur.items || []).length;
            for (const p of cls.toUnpackSelf) {
              if (openedUidSet.has(String(p.uid))) {
                unpackedPacks++;
                unpackedShards += Number(p.count) || 0;
              }
            }
            for (const entry of cls.toUnlockRepack) {
              if (!openedUidSet.has(String(entry.item.uid))) continue;
              ensureTargetBucket(entry.target).rawShards.push({
                name: entry.item.name,
                count: Number(entry.item.count) || 0,
                cost: Number(entry.item.cost) || 0,
                faction: entry.item.faction || '',
                grp: Number(entry.item.grp) || 0
              });
            }
            if (cls.toUnlockRepack.length > 0 && freedByUnpack > 0) {
              this._log(snap.accountId, `🔓 [Dồn HKMP] ${snap.username}: đã mở ${cls.toUnlockRepack.length} gói khóa để gói lại gửi đi (hết khóa)`, 'info');
            }
          }

          let curFreeSlots = Math.max(0, Number(snap.freeSlots) || 0) + freedByUnpack;
          const orderedTargets = Array.from(allTargetsMap.values())
            .map((bucket) => {
              const thMap = targetHaveByChar.get(bucket.target.charName) || new Map();
              return {
                target: bucket.target,
                readyPacked: sortHkmpItemsByPriority(bucket.readyPacked, { combinedMap, targetHaveMap: thMap }),
                rawShards: sortHkmpItemsByPriority(mergeHkmpShardsByName(bucket.rawShards), { combinedMap, targetHaveMap: thMap })
              };
            })
            .sort((a, b) =>
              scoreItemListTop([...b.readyPacked, ...b.rawShards], b.target.charName) -
              scoreItemListTop([...a.readyPacked, ...a.rawShards], a.target.charName)
            );

          for (let ti = 0; ti < orderedTargets.length; ti++) {
            const g = orderedTargets[ti];
            const tKey = normHkmpFactionKey(g.target.charName);
            const isLastTarget = ti === orderedTargets.length - 1;
            if (cappedTargets.has(tKey) || cappedSenders.has(snap.accountId)) {
              const allUids = g.readyPacked.map((x) => x.uid);
              if (allUids.length > 0) {
                await unpackToFreeBag(senderAcc, rt, allUids, !isLastTarget, g.target.charName, 'server_limit');
                curFreeSlots += allUids.length;
              }
              continue;
            }

            const { waves, blockedReason } = planHkmpConsolidatedWaves({
              readyPacked: g.readyPacked,
              shards: g.rawShards,
              freeSlots: curFreeSlots,
              reserveSlots: 2,
              maxItemsPerMail: MAX_HKMP_ITEMS_PER_MAIL,
              packRefused: Boolean(snap.packRefused)
            });

            const packedUsedInWaves = waves.reduce((sum, w) => sum + w.existing.length, 0);
            const leftoverReady = g.readyPacked.slice(packedUsedInWaves);

            if (blockedReason === 'pack_refused') {
              skipped.push({ username: snap.username, reason: snap.packRefused });
              this._log(snap.accountId, `⚠️ [Dồn HKMP] ${snap.username} bị server từ chối đóng gói: ${snap.packRefused}`, 'warn');
            } else if (blockedReason === 'bag_full') {
              skipped.push({ username: snap.username, reason: 'bag_full' });
              this._log(snap.accountId, `⚠️ [Dồn HKMP] ${snap.username} hành trang đầy, không thể đóng gói thêm`, 'warn');
            }

            let targetAborted = false;
            for (let wi = 0; wi < waves.length; wi++) {
              const wave = waves[wi];
              const isFinalAction = isLastTarget && wi === waves.length - 1;
              let newPacked = [];
              let newUids = [];
              if (wave.pack.length > 0) {
                const packRes = await handle.evaluate(
                  `(async function(){
                    if (!window.__VLM_EXTRAS__ || typeof window.__VLM_EXTRAS__.packHkmpShards !== 'function') return { ok: false, error: 'no_bridge', packed: [], uids: [] };
                    return await window.__VLM_EXTRAS__.packHkmpShards(${JSON.stringify(wave.pack)}, { keepInTown: true, skipChores: true });
                  })()`,
                  true,
                  30000
                );
                newPacked = Array.isArray(packRes?.packed) ? packRes.packed : [];
                newUids = Array.isArray(packRes?.uids) ? packRes.uids : [];
                if (packRes?.error) {
                  this._log(snap.accountId, `⚠️ [Dồn HKMP] ${snap.username}: dừng đóng gói (${packRes.error})`, 'warn');
                  skipped.push({ username: snap.username, reason: packRes.error });
                  targetAborted = true;
                }
              }
              const existingUids = wave.existing.map((x) => x.uid);
              const sendUids = [...existingUids, ...newUids].slice(0, MAX_HKMP_ITEMS_PER_MAIL);
              if (sendUids.length > 0) {
                const mailRes = await sendPackMail(handle, g.target.charName, sendUids, !(isFinalAction && !targetAborted));
                if (mailRes && mailRes.ok) {
                  sentMails++;
                  accSentMails++;
                  accSentPacks += sendUids.length;
                  let waveShards = 0;
                  for (const x of wave.existing) {
                    const cnt = Number(x.count) || 0;
                    waveShards += cnt;
                    recordSentItem(x.name, cnt);
                  }
                  for (const x of newPacked) {
                    const cnt = Number(x.count) || 0;
                    waveShards += cnt;
                    recordSentItem(x.name, cnt);
                  }
                  accSentShards += waveShards;
                  curFreeSlots += existingUids.length;
                  sentTargets.add(g.target.charName);
                  if (g.target.accountId) recipientIds.add(g.target.accountId);
                } else {
                  const errStr = String(mailRes?.error || mailRes?.reason || 'send_failed');
                  this._log(snap.accountId, `⚠️ [Dồn HKMP] ${snap.username} → ${g.target.charName}: gửi thư thất bại (${errStr})`, 'warn');
                  skipped.push({ username: snap.username, reason: errStr });
                  if (isServerMailLimitError(errStr)) {
                    cappedTargets.add(tKey);
                    if (isSenderMailLimitError(errStr)) cappedSenders.add(snap.accountId);
                    const unsentUids = [
                      ...sendUids,
                      ...waves.slice(wi + 1).flatMap((w) => w.existing.map((x) => x.uid)),
                      ...leftoverReady.map((x) => x.uid)
                    ];
                    await unpackToFreeBag(senderAcc, rt, unsentUids, !isLastTarget, g.target.charName, errStr);
                    curFreeSlots += unsentUids.length;
                  }
                  break;
                }
              }
              if (targetAborted) break;
              if (!isFinalAction) await new Promise((r) => setTimeout(r, 1800));
            }
          }
        } catch (err) {
          skipped.push({ username: snap.username, reason: String(err?.message || err) });
          this._log(snap.accountId, `⚠️ [Dồn HKMP] ${snap.username} lỗi: ${err.message}`, 'warn');
        } finally {
          await releaseTownHoldSafe(handle);
          rt.transferInProgress = false;
        }

        if (accSentPacks > 0) {
          sentPacks += accSentPacks;
          sentShards += accSentShards;
          const destStr = Array.from(sentTargets).join(', ') || mainCharName;
          const detailParts = Array.from(sentItemCounts.entries())
            .sort((a, b) => b[1] - a[1])
            .slice(0, 6)
            .map(([nm, cnt]) => `${nm}×${cnt}`);
          const moreSuffix = sentItemCounts.size > 6 ? `, +${sentItemCounts.size - 6} loại khác` : '';
          this._log(
            snap.accountId,
            `👑 [Dồn HKMP] ${snap.username} → ${destStr}: gửi ${accSentMails} thư · ${accSentPacks} gói (${accSentShards} mảnh${detailParts.length ? `: ${detailParts.join(', ')}${moreSuffix}` : ''})`,
            'success'
          );
        }
        await new Promise((r) => setTimeout(r, 2500));
      }

      if (recipientIds.size > 0) {
        if (sentMails > 0) await new Promise((r) => setTimeout(r, 3000));
        for (const recId of recipientIds) {
          const recAcc = allAccounts.find((a) => a.id === recId);
          const recRt = this.workers.get(recId);
          const recHandle = this._getActiveHandle(recRt);
          if (!recAcc || !recRt || !recHandle) continue;
          let recClaimed = 0;
          let recUnpackedPacks = 0;
          let recUnpackedShards = 0;
          try {
            for (let round = 0; round < 3; round++) {
              try {
                const cr = await recHandle.evaluate(
                  `(async function(){
                    if (window.__VLM_EXTRAS__ && typeof window.__VLM_EXTRAS__.claimAllMail === 'function') {
                      return await window.__VLM_EXTRAS__.claimAllMail({ maxPerCall: 20, keepInTown: true, skipChores: true });
                    }
                    return await (${buildMainClaimMailScript({ humanize: false, maxPerCall: 20 })});
                  })()`,
                  true,
                  35000
                );
                const got = Number(cr?.claimed) || 0;
                recClaimed += got;
                if (got < 20) break;
              } catch {
                break;
              }
            }
            const recSnap = await recHandle.evaluate(
              `(async function(){
                if (!window.__VLM_EXTRAS__ || typeof window.__VLM_EXTRAS__.getHkmpShardSnapshot !== 'function') return { ok: false };
                return await window.__VLM_EXTRAS__.getHkmpShardSnapshot();
              })()`,
              true,
              15000
            ).catch(() => null);
            if (recSnap && recSnap.ok) {
              const rCls = classifyHkmpBagPacks(
                { ...recSnap, accountId: recAcc.id, role: recAcc.role },
                { mode: transferMode, mainAccountId: mainAcc?.id || '', mainCharName, factionTargetMap, filter: null }
              );
              const selfUids = rCls.toUnpackSelf.map((p) => p.uid);
              if (selfUids.length > 0) {
                const ur = await this._unpackMainHkmpShardsOnPage(recAcc, recRt, { uids: selfUids, keepInTown: false, skipChores: true });
                recUnpackedPacks = Number(ur.unpackedPacks) || 0;
                recUnpackedShards = Number(ur.unpackedShards) || 0;
                unpackedPacks += recUnpackedPacks;
                unpackedShards += recUnpackedShards;
              }
            }
          } finally {
            await releaseTownHoldSafe(recHandle);
          }
          const recName = recRt.charName || recAcc.charName || recAcc.username;
          this._log(
            recAcc.id,
            `📬 [Dồn HKMP] ${recName}: đã nhận ${recClaimed} thư & mở ${recUnpackedPacks} gói (+${recUnpackedShards} mảnh vào kho)`,
            recClaimed > 0 || recUnpackedPacks > 0 ? 'success' : 'info'
          );
          await new Promise((r) => setTimeout(r, 2000));
        }
      }

      this._log(
        null,
        `✅ [Dồn HKMP] Hoàn tất ${scopeLabel}: ${sentMails} thư · ${sentPacks} gói (${sentShards} mảnh gửi) · mở ${unpackedPacks} gói (+${unpackedShards} mảnh).`,
        sentPacks > 0 || unpackedPacks > 0 ? 'success' : 'info'
      );

      const report = await this.scanHkmpShards();
      return {
        ok: true,
        mode: transferMode,
        scopeLabel,
        targetMain: mainCharName,
        sentPacks,
        sentShards,
        sentMails,
        unpackedPacks,
        unpackedShards,
        skipped,
        report
      };
    } finally {
      this._hkmpShardBusy = false;
      this._interAccountTransferBusy = false;
    }
  }

  _getVuotAiConfig() {
    return this.store.getSettings().vuotAi || {};
  }

  _getVuotAiTeam(vaCfg = null) {
    const cfg = vaCfg || this._getVuotAiConfig();
    const enabledAccs = this.store.listAccounts().filter((a) => a.enabled);
    const validIds = new Set(enabledAccs.map((a) => a.id));
    let members = Array.isArray(cfg.memberAccountIds)
      ? [...new Set(cfg.memberAccountIds.filter((id) => validIds.has(id)))].slice(0, 6)
      : [];
    let leaderId = cfg.leaderAccountId && validIds.has(cfg.leaderAccountId) ? cfg.leaderAccountId : '';
    if (leaderId && !members.includes(leaderId)) {
      members = [leaderId, ...members].slice(0, 6);
    }
    if (!leaderId && members.length > 0) leaderId = members[0];
    return { leaderId, memberIds: members };
  }

  getVuotAiPublicState() {
    const cfg = this._getVuotAiConfig();
    const team = this._getVuotAiTeam(cfg);
    return {
      ...this.vuotAiState,
      leaderId: this.vuotAiState.leaderId || team.leaderId,
      memberIds: this.vuotAiState.memberIds?.length ? this.vuotAiState.memberIds : team.memberIds,
      preflight: this.checkVuotAiPreflight({ pay: false })
    };
  }

  _isVuotAiOnline(rt) {
    return Boolean(rt && (rt.status === 'RUNNING' || rt.status === 'PAUSED_VISIBLE'));
  }

  _getActiveHandle(rt) {
    if (!rt) return null;
    if (rt.status === 'PAUSED_VISIBLE' && rt.visibleHandle) return rt.visibleHandle;
    if (rt.status === 'RUNNING' && rt.page) return rt.page;
    return null;
  }

  _getVuotAiHandle(rt) {
    return this._getActiveHandle(rt);
  }

  checkVuotAiPreflight({ pay = false, manual = false, nowMs = Date.now() } = {}) {
    const vnClock = getVnClock(nowMs);
    const vnDate = vnClock.vnDate;
    const vnMins = vnClock.curMin;
    const cfg = this._getVuotAiConfig();
    const { leaderId, memberIds } = this._getVuotAiTeam(cfg);
    const issues = [];
    const warnings = [];

    if ((vnMins >= 11 * 60 + 55 && vnMins <= 12 * 60 + 15) || (vnMins >= 19 * 60 + 55 && vnMins <= 20 * 60 + 15)) {
      issues.push('Đang trong khung giờ Boss Hoàng Kim (11:55–12:15 hoặc 19:55–20:15 VN).');
    }
    if (pay && !manual && cfg.paidRequireClear29 !== false && cfg.paidBlockedTodayDate === vnDate) {
      issues.push('Hôm nay đã khóa lượt mua 100 Kim vì lượt trước chưa qua Ải 29.');
    }
    if (!leaderId || memberIds.length === 0) {
      issues.push('Chưa chọn Đội trưởng và thành viên Vượt Ải.');
    }
    for (const id of memberIds) {
      const acc = this.store.getAccount(id);
      if (!acc) continue;
      const rt = this.workers.get(id);
      const label = rt?.charName || acc.charName || acc.username;
      if (!this._isVuotAiOnline(rt)) {
        issues.push(`${label}: chưa online (RUNNING / Xem trực tiếp).`);
        continue;
      }
      if (rt.proxyDead) {
        issues.push(`${label}: Proxy mất kết nối.`);
      }
      if (String(rt.stallAlert || '').includes('Khóa giao dịch')) {
        issues.push(`${label}: đang bị khóa giao dịch (${rt.stallAlert}).`);
      }
      if (typeof rt.gold === 'number' && rt.gold >= 0 && rt.gold < 500) {
        issues.push(`${label}: thiếu Vạn (${rt.gold}v < 500v để mua Cửu Chuyển Ải 27).`);
      }
      if (pay && !manual && typeof rt.knb === 'number' && rt.knb < 100) {
        issues.push(`${label}: thiếu KNB (${rt.knb} < 100) cho lượt mua.`);
      }
      if (rt.telemetry?.inWorldBossArena) {
        warnings.push(`${label}: đang trong Boss Thế Giới.`);
      }
    }
    return { ok: issues.length === 0, issues, warnings, leaderId, memberIds, vnDate };
  }

  async _syncVuotAiCfg(rt, cfg, accountId = '') {
    const handle = this._getVuotAiHandle(rt);
    if (!handle) return;
    const accId = String(accountId || rt?.accountId || rt?.id || '');
    const accOverride = accId && cfg?.memberReflectSkillModes && typeof cfg.memberReflectSkillModes === 'object'
      ? String(cfg.memberReflectSkillModes[accId] || '')
      : '';
    const effReflectMode = ['auto', '1x', '3x', '150x'].includes(accOverride)
      ? accOverride
      : (['auto', '1x', '3x', '150x'].includes(cfg.reflectSkillMode) ? cfg.reflectSkillMode : 'auto');
    const payload = JSON.stringify({
      followLeader: cfg.followLeader !== false,
      autoAntiReflect: cfg.autoAntiReflect !== false,
      reflectSkillMode: effReflectMode,
      potHpPct: Math.max(50, Math.min(95, Number(cfg.potHpPct) || 95))
    });
    await handle.evaluate(`window.__VLM_VUOT_AI__ && window.__VLM_VUOT_AI__.setCfg(${payload})`).catch(() => null);
  }

  async _evalVuotAi(accountId, expr) {
    const rt = this.workers.get(accountId);
    const handle = this._getVuotAiHandle(rt);
    if (!this._isVuotAiOnline(rt) || !handle) {
      return { ok: false, error: 'offline' };
    }
    try {
      const res = await handle.evaluate(expr);
      return res && typeof res === 'object' ? res : { ok: Boolean(res), value: res };
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
  }

  _normVaName(name) {
    return String(name || '').split(' · ')[0].trim().toLowerCase();
  }

  _isMemberInRoom(sn, code = '') {
    if (!sn) return false;
    const hit = Boolean(sn.inRoom || sn.roomJoined || sn.phase === 'lobby' || sn.inVuotAi || sn.serverInRoom);
    if (!hit) return false;
    return !code || !sn.code || String(sn.code) === String(code);
  }

  _isMemberReady(sn, code = '') {
    return Boolean(this._isMemberInRoom(sn, code) && !sn.inTower && !sn.inDungeon);
  }

  async unlockEvSeedGate(accountId) {
    const targets = accountId
      ? [this.store.getAccount(accountId)].filter(Boolean)
      : this.store.listAccounts();
    for (const acc of targets) {
      const nextAuto = { ...(acc.autoConfig || {}), evGhGateUnlocked: true };
      this.store.upsertAccount({ ...acc, autoConfig: nextAuto });
      const rt = this.workers.get(acc.id);
      if (rt) rt.evGateLocked = false;
      await this.pushAutoConfigToAccount(acc.id).catch(() => {});
      this._log(acc.id, '🔓 Đã mở khóa thủ công EV Hái Quả Hoàng Kim (bỏ qua chờ 8h Gieo cây).', 'info');
    }
    this._scheduleStateBroadcast();
    return { ok: true, count: targets.length };
  }

  async getDailyReport(accountId = 'ALL', force = false) {
    const { vnDate } = getVnClock();
    const allAccs = this.store.listAccounts();
    const targets = (!accountId || accountId === 'ALL')
      ? allAccs
      : allAccs.filter((a) => a.id === accountId);

    const accounts = await Promise.all(targets.map(async (acc) => {
      const rt = this.workers.get(acc.id);
      const handle = this._getVuotAiHandle(rt);
      if (!handle || !this._isVuotAiOnline(rt)) {
        return {
          accountId: acc.id,
          username: acc.username,
          charName: acc.charName || rt?.charName || acc.username,
          online: false,
          ok: false,
          error: 'offline'
        };
      }
      const res = await handle.evaluate(
        `window.__VLM_DAILY_REPORT__ ? window.__VLM_DAILY_REPORT__.fetch(${Boolean(force)}) : { ok: false, error: "no_bridge" }`,
        true,
        20000
      ).catch((e) => ({ ok: false, error: String(e?.message || e) }));
      if (!res || !res.ok) {
        return {
          accountId: acc.id,
          username: acc.username,
          charName: acc.charName || rt?.charName || acc.username,
          online: true,
          ok: false,
          error: String(res?.error || 'failed')
        };
      }
      return {
        accountId: acc.id,
        username: acc.username,
        charName: res.charName || acc.charName || rt?.charName || acc.username,
        online: true,
        ...res
      };
    }));

    const spentMap = new Map();
    const earnedMap = new Map();
    const shardMap = new Map();
    let spentTotal = 0;
    let earnedTotal = 0;
    let shardTotal = 0;
    let towerToday = 0;
    let towerLimit = 0;
    let towerBest = 0;
    let vaFree = 0;
    let vaFreeLimit = 0;
    let vaPaid = 0;
    let vaPaidLimit = 0;
    let vaRunsCount = 0;
    const bossEntries = [];

    for (const r of accounts) {
      if (!r || !r.ok) continue;
      if (r.vaRuns && typeof r.vaRuns === 'object') {
        vaFree += Number(r.vaRuns.free) || 0;
        vaFreeLimit += Number(r.vaRuns.freeLimit) || 0;
        vaPaid += Number(r.vaRuns.paid) || 0;
        vaPaidLimit += Number(r.vaRuns.paidLimit) || 0;
        vaRunsCount++;
      }
      spentTotal += Number(r.knbSpent?.total) || 0;
      for (const it of (Array.isArray(r.knbSpent?.items) ? r.knbSpent.items : [])) {
        spentMap.set(it.source, (spentMap.get(it.source) || 0) + (Number(it.amount) || 0));
      }
      earnedTotal += Number(r.knbEarned?.total) || 0;
      for (const it of (Array.isArray(r.knbEarned?.items) ? r.knbEarned.items : [])) {
        earnedMap.set(it.source, (earnedMap.get(it.source) || 0) + (Number(it.amount) || 0));
      }
      for (const it of (Array.isArray(r.shards?.items) ? r.shards.items : [])) {
        const key = `${it.name}||${it.note || 'Khác'}`;
        const prev = shardMap.get(key) || { name: it.name, count: 0, note: it.note || 'Khác' };
        prev.count += Number(it.count) || 0;
        shardMap.set(key, prev);
        shardTotal += Number(it.count) || 0;
      }
      towerToday += Number(r.tower?.today) || 0;
      towerLimit = Math.max(towerLimit, Number(r.tower?.limit) || 500);
      towerBest = Math.max(towerBest, Number(r.tower?.best) || 0);
      if (r.worldBoss && typeof r.worldBoss === 'object' && Object.keys(r.worldBoss).length > 0) {
        bossEntries.push({ charName: r.charName, slots: r.worldBoss });
      }
    }

    return {
      ok: true,
      scope: (!accountId || accountId === 'ALL') ? 'ALL' : accountId,
      vnDate,
      accounts,
      aggregate: {
        onlineCount: accounts.filter((a) => a.ok).length,
        totalCount: accounts.length,
        knbSpent: {
          total: spentTotal,
          items: [...spentMap.entries()].map(([source, amount]) => ({ source, amount })).sort((a, b) => b.amount - a.amount)
        },
        knbEarned: {
          total: earnedTotal,
          items: [...earnedMap.entries()].map(([source, amount]) => ({ source, amount })).sort((a, b) => b.amount - a.amount)
        },
        tower: { today: towerToday, limit: towerLimit || 500, best: towerBest },
        vaRuns: vaRunsCount > 0 ? { free: vaFree, freeLimit: vaFreeLimit, paid: vaPaid, paidLimit: vaPaidLimit, count: vaRunsCount } : null,
        shards: {
          total: shardTotal,
          items: [...shardMap.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
        },
        worldBoss: bossEntries
      }
    };
  }

  async refreshVuotAiState() {
    const cfg = this._getVuotAiConfig();
    const { leaderId, memberIds } = this._getVuotAiTeam(cfg);
    const enabledIds = this.store.listAccounts().filter((a) => a.enabled).map((a) => a.id);
    const scanIds = [...new Set([...memberIds, ...enabledIds])];
    const memberSet = new Set(memberIds);
    const snapshots = {};

    await Promise.all(scanIds.map(async (id) => {
      const rt = this.workers.get(id);
      if (this._isVuotAiOnline(rt) && this._getVuotAiHandle(rt)) {
        await this._syncVuotAiCfg(rt, cfg, id);
        const snap = await this._evalVuotAi(id, 'window.__VLM_VUOT_AI__ ? window.__VLM_VUOT_AI__.getSnapshot() : { ok: false, error: "no_bridge" }');
        if (snap && snap.ok && typeof snap.knb === 'number') rt.knb = snap.knb;
        snapshots[id] = snap && typeof snap === 'object' ? { ...snap } : { ok: false, error: 'invalid_snapshot' };
      } else {
        snapshots[id] = { ok: false, error: 'offline' };
      }
    }));

    let maxStage = this.vuotAiState.stage || 0;
    let activeMode = '';
    let activePhase = 'idle';
    let roomCode = '';
    const serverMemberNames = new Set();

    for (const id of scanIds) {
      const sn = snapshots[id];
      if (!sn?.ok) continue;
      if (memberSet.has(id) && (sn.inVuotAi || sn.phase === 'active' || sn.phase === 'lobby')) {
        const ph = sn.phase || 'active';
        if (ph === 'active' || activePhase === 'idle') activePhase = ph;
        if (sn.code && !roomCode) roomCode = String(sn.code);
        if ((Number(sn.stage) || 0) >= maxStage) {
          maxStage = Number(sn.stage) || 0;
          activeMode = String(sn.mode || '');
        }
      }
      if (memberSet.has(id) && Array.isArray(sn.members) && sn.members.length > 0) {
        for (const m of sn.members) {
          const n = this._normVaName(m?.name || m?.n || '');
          if (n) serverMemberNames.add(n);
        }
      }
    }

    const nextCode = roomCode || (activePhase === 'idle' ? '' : this.vuotAiState.code);

    for (const id of scanIds) {
      const sn = snapshots[id];
      const acc = this.store.getAccount(id);
      const rt = this.workers.get(id);
      const candNames = [acc?.charName, rt?.charName, acc?.username].map((x) => this._normVaName(x)).filter(Boolean);
      const serverInRoom = Boolean(nextCode && candNames.some((n) => serverMemberNames.has(n)));
      sn.serverInRoom = serverInRoom;
      if (serverInRoom && !sn.code) sn.code = nextCode;
      const inRoom = Boolean((sn.roomJoined || sn.phase === 'lobby' || sn.inVuotAi || serverInRoom) && (!nextCode || !sn.code || String(sn.code) === String(nextCode)));
      sn.inRoom = inRoom;
      sn.ready = Boolean(inRoom && !sn.inTower && !sn.inDungeon);
      if (inRoom) this._vuotAiJoinErrors.delete(id);
      sn.joinError = this._vuotAiJoinErrors.get(id) || '';
    }

    let readyCount = 0;
    for (const id of memberIds) {
      if (snapshots[id]?.ready === true) readyCount++;
    }
    const expectedCount = memberIds.length;
    const missingCount = Math.max(0, expectedCount - readyCount);
    const readyToStart = Boolean(activePhase === 'lobby' && expectedCount > 0 && readyCount >= expectedCount);
    let nextStepText = this.vuotAiState.stepText || '';
    let nextNotifiedCode = this.vuotAiState.readyNotifiedCode || '';
    if (readyToStart && nextCode && nextNotifiedCode !== nextCode) {
      nextNotifiedCode = nextCode;
      nextStepText = `✅ ĐỦ ${readyCount}/${expectedCount} ACC SẴN SÀNG TRONG PHÒNG #${nextCode} — Bấm [⚔️ 2. Bắt đầu Vượt Ải] ngay!`;
      this._log(leaderId || null, `🔔 [Vượt Ải] ĐỦ ${readyCount}/${expectedCount} ACC SẴN SÀNG trong phòng #${nextCode} — Sẵn sàng bấm Bắt đầu!`, 'success');
    } else if (activePhase === 'lobby' && !readyToStart && nextCode) {
      nextStepText = `⏳ Phòng #${nextCode}: ${readyCount}/${expectedCount} acc đã sẵn sàng trong phòng...`;
    } else if (activePhase === 'active' && nextCode) {
      nextStepText = `⚔️ Đang Vượt Ải · Ải ${maxStage}/29 (Phòng #${nextCode})`;
    }
    const pf = this.checkVuotAiPreflight({ pay: false });
    this.vuotAiState = {
      ...this.vuotAiState,
      leaderId,
      memberIds,
      snapshots,
      preflightIssues: pf.issues,
      lastRefreshAt: Date.now(),
      phase: activePhase,
      code: nextCode,
      stage: activePhase === 'idle' ? 0 : maxStage,
      mode: activeMode,
      readyCount,
      expectedCount,
      missingCount,
      readyToStart,
      readyNotifiedCode: nextNotifiedCode,
      stepText: nextStepText
    };
    this._emitState();
    return this.getVuotAiPublicState();
  }

  _startVuotAiMonitor() {
    if (this._vuotAiMonitorTimer) clearInterval(this._vuotAiMonitorTimer);
    let sawLobby = this.vuotAiState.phase === 'lobby';
    let sawActive = this.vuotAiState.phase === 'active';
    let peakStage = 0;
    let consecutiveIdle = 0;
    const startedAt = this.vuotAiState.startedAt || Date.now();
    this._vuotAiMonitorTimer = setInterval(async () => {
      try {
        if (!this.vuotAiState.running) {
          clearInterval(this._vuotAiMonitorTimer);
          this._vuotAiMonitorTimer = null;
          return;
        }
        const st = await this.refreshVuotAiState();
        const anyTelInVa = (st.memberIds || this.vuotAiState.memberIds || []).some((id) => Boolean(this.workers.get(id)?.telemetry?.inVuotAi));
        if (st.phase === 'lobby') {
          sawLobby = true;
          consecutiveIdle = 0;
          const codeNow = st.code || this.vuotAiState.code || '';
          if (codeNow) {
            const nowRejoin = Date.now();
            const payNow = Boolean(this.vuotAiState.pay);
            for (const id of (st.memberIds || this.vuotAiState.memberIds || [])) {
              const rt = this.workers.get(id);
              if (!rt || rt.status !== 'RUNNING') continue;
              const sn = st.snapshots?.[id];
              if (this._isMemberInRoom(sn, codeNow)) continue;
              const lastAt = this._vaLastAutoRejoinAt.get(id) || 0;
              if (nowRejoin - lastAt < 12_000) continue;
              this._vaLastAutoRejoinAt.set(id, nowRejoin);
              this._log(id, `🔁 Tự gọi lại vào phòng VA #${codeNow} sau khi phục hồi kết nối...`, 'info');
              this._evalVuotAi(id, `window.__VLM_VUOT_AI__ && window.__VLM_VUOT_AI__.joinRoom(${JSON.stringify(codeNow)}, ${payNow})`).catch(() => {});
            }
          }
        } else if (st.phase === 'active' || anyTelInVa) {
          sawActive = true;
          consecutiveIdle = 0;
          peakStage = Math.max(peakStage, Number(st.stage) || 0);
          const nowRec = Date.now();
          for (const id of (st.memberIds || this.vuotAiState.memberIds || [])) {
            const rt = this.workers.get(id);
            if (!rt || rt.status !== 'RUNNING') continue;
            const sn = st.snapshots?.[id];
            if (!sn || !sn.ok || sn.inVuotAi || sn.isDead) continue;
            if (!sn.serverInRoom && !sn.roomJoined) continue;
            const lastRec = this._vaLastActiveRecoverAt.get(id) || 0;
            if (nowRec - lastRec < 10_000) continue;
            this._vaLastActiveRecoverAt.set(id, nowRec);
            const acc = this.store.getAccount(id);
            this._log(id, `🔁 [VA Active] Kéo lại ${acc?.charName || acc?.username || id} vào trận Vượt Ải sau khi tải lại...`, 'info');
            this._evalVuotAi(id, 'window.__VLM_VUOT_AI__ && (window.__VLM_VUOT_AI__.leaveInstances(), window.__VLM_VUOT_AI__.refreshNative())').catch(() => {});
          }
        } else {
          consecutiveIdle++;
        }
        // Phòng chờ tự giải tán (quá 3p) hoặc rời phòng ngoài App trước khi bắt đầu -> không ghi nhận lượt thua giả.
        if (!sawActive && sawLobby && st.phase === 'idle' && !anyTelInVa && consecutiveIdle >= 4) {
          clearInterval(this._vuotAiMonitorTimer);
          this._vuotAiMonitorTimer = null;
          for (const id of (this.vuotAiState.memberIds || [])) {
            await this._evalVuotAi(id, 'window.__VLM_VUOT_AI__ && window.__VLM_VUOT_AI__.clearHold && window.__VLM_VUOT_AI__.clearHold()');
          }
          this.vuotAiState.running = false;
          this.vuotAiState.phase = 'idle';
          this.vuotAiState.code = '';
          this.vuotAiState.stage = 0;
          this.vuotAiState.readyToStart = false;
          this.vuotAiState.readyCount = 0;
          this.vuotAiState.missingCount = 0;
          this.vuotAiState.readyNotifiedCode = '';
          this.vuotAiState.stepText = '';
          this._vuotAiJoinErrors.clear();
          this._log(null, 'ℹ️ Phòng chờ Vượt Ải đã đóng/giải tán trước khi bắt đầu — đã mở khóa AutoPilot.', 'info');
          this._emitState();
          return;
        }
        const elapsedMs = Date.now() - startedAt;
        if ((sawActive && st.phase === 'idle' && !anyTelInVa && consecutiveIdle >= 4) || elapsedMs > 18 * 60_000) {
          clearInterval(this._vuotAiMonitorTimer);
          this._vuotAiMonitorTimer = null;
          await this._finishVuotAiRun(peakStage);
        }
      } catch {}
    }, 3500);
  }

  async _finishVuotAiRun(peakStage) {
    this.vuotAiState.preparing = true;
    try {
      const cfg = this._getVuotAiConfig();
      const vnDate = getVnClock().vnDate;
      const cleared29 = Number(peakStage) >= 29;
      const pay = Boolean(this.vuotAiState.pay);
      const oldCode = this.vuotAiState.code || '';
      const members = (this.vuotAiState.memberIds || []).map((id) => {
        const a = this.store.getAccount(id);
        return a?.charName || a?.username || id;
      });
      this.vuotAiState.running = false;
      this.vuotAiState.phase = 'idle';
      this.vuotAiState.completedAt = Date.now();
      this.vuotAiState.stage = 0;
      this.vuotAiState.code = '';
      this.vuotAiState.readyToStart = false;
      this.vuotAiState.readyCount = 0;
      this.vuotAiState.missingCount = 0;
      this.vuotAiState.readyNotifiedCode = '';
      this.vuotAiState.stepText = '';
      this._vuotAiJoinErrors.clear();
      await new Promise((r) => setTimeout(r, 2500));
      for (const id of (this.vuotAiState.memberIds || [])) {
        await this._evalVuotAi(id, 'window.__VLM_VUOT_AI__ && window.__VLM_VUOT_AI__.clearHold && window.__VLM_VUOT_AI__.clearHold()');
      }
      if (!cleared29 && cfg.paidRequireClear29 !== false) {
        this.store.updateSettings({ vuotAi: { ...cfg, paidBlockedTodayDate: vnDate } });
      }
      this.store.addVuotAiHistory({
        at: Date.now(),
        vnDate,
        pay,
        stageReached: peakStage,
        cleared29,
        code: oldCode,
        members,
        status: cleared29 ? 'clear29' : (peakStage > 0 ? 'partial' : 'ended'),
        note: cleared29 ? 'Hoàn thành 29/29 ải!' : `Dừng ở ải ${peakStage}/29`
      });
      this._log(null, `⛩️ Vượt Ải kết thúc: đạt ải ${peakStage}/29 (${pay ? 'lượt 100 Kim' : 'miễn phí'})`, cleared29 ? 'success' : 'warn');
      if (cfg.autoClaimXpAndMail !== false) {
        await this.claimVuotAiXp().catch(() => {});
      }
      if (cfg.autoUnlockAndFunnel !== false) {
        await new Promise((r) => setTimeout(r, 1500));
        await this.unlockAndFunnelVuotAiLoot({ includeChests: cfg.funnelChestsToMain !== false }).catch(() => {});
      }
      if (cfg.autoOpenChests) {
        await this.openVuotAiChests(1).catch(() => {});
      }
      this._emitState();
    } finally {
      this.vuotAiState.preparing = false;
    }
  }

  _isNonRetryableVaJoinError(res) {
    const code = String(res?.code || '').trim();
    if (code === 'INSUFFICIENT_KNB' || code === 'NO_PAID_RUNS') return true;
    const err = String(res?.error || res?.data?.error || '');
    return /Thiếu KNB|hết lượt|Hết 2 lượt|không đủ|INSUFFICIENT_KNB|NO_PAID_RUNS/i.test(err);
  }

  _checkVaPaidQuota(sn, label) {
    if (!sn || !sn.ok) return '';
    if (sn.freeLeft === 0 && sn.paidLeft === 0) {
      return `${label}: hết lượt mua (0/2 Kim)`;
    }
    const needsKim = sn.freeLeft === 0 || sn.freeLeft == null;
    if (needsKim && typeof sn.knb === 'number' && sn.knb < 100) {
      return `${label} (${sn.knb}/100 Kim)`;
    }
    return '';
  }

  async prepareVuotAiRoom({ pay = false, force = false, manual = false } = {}) {
    if (this.vuotAiState.running && this.vuotAiState.phase === 'active') {
      return { ok: false, error: 'Đang có lượt Vượt Ải đang chiến đấu.' };
    }
    this.vuotAiState.preparing = true;
    try {
    const cfg = this._getVuotAiConfig();
    const pf = this.checkVuotAiPreflight({ pay, manual });
    if (!force && !pf.ok) {
      const errMsg = pf.issues[0] || 'Không đạt pre-flight';
      this.vuotAiState.lastError = errMsg;
      this.vuotAiState.preflightIssues = pf.issues;
      this._log(pf.leaderId || null, `⚠️ Chưa tạo được phòng Vượt Ải: ${errMsg}`, 'warn');
      this._emitState();
      return { ok: false, issues: pf.issues, error: errMsg };
    }
    const { leaderId, memberIds } = pf;
    if (!leaderId || memberIds.length === 0) {
      return { ok: false, error: 'Chưa cấu hình Đội trưởng/Thành viên Vượt Ải.' };
    }

    this.vuotAiState.stepText = `1/3 Đang khóa AutoPilot & đưa ${memberIds.length} acc về Biện Kinh...`;
    this.vuotAiState.readyToStart = false;
    this.vuotAiState.readyCount = 0;
    this.vuotAiState.expectedCount = memberIds.length;
    this.vuotAiState.missingCount = memberIds.length;
    this.vuotAiState.readyNotifiedCode = '';
    this._vuotAiJoinErrors.clear();
    this._emitState();

    // Verify 0 members stuck in Tower/Dungeon BEFORE opening room so no run/Kim is ever wasted.
    let stuckNames = [];
    const liveSnaps = {};
    for (let attempt = 1; attempt <= 3; attempt++) {
      for (const id of memberIds) {
        await this._syncVuotAiCfg(this.workers.get(id), cfg, id);
        await this._evalVuotAi(id, 'window.__VLM_VUOT_AI__ && window.__VLM_VUOT_AI__.leaveInstances()');
      }
      await new Promise((r) => setTimeout(r, 1200));
      stuckNames = [];
      for (const id of memberIds) {
        const sn = await this._evalVuotAi(id, 'window.__VLM_VUOT_AI__ ? window.__VLM_VUOT_AI__.getSnapshot() : { ok: false }');
        liveSnaps[id] = sn;
        const rt = this.workers.get(id);
        if (rt && sn?.ok && typeof sn.knb === 'number') rt.knb = sn.knb;
        if (sn?.inTower || sn?.inDungeon) {
          const acc = this.store.getAccount(id);
          stuckNames.push(acc?.charName || acc?.username || id);
        }
      }
      if (stuckNames.length === 0) break;
    }
    if (stuckNames.length > 0) {
      for (const id of memberIds) {
        await this._evalVuotAi(id, 'window.__VLM_VUOT_AI__ && window.__VLM_VUOT_AI__.clearHold && window.__VLM_VUOT_AI__.clearHold()');
      }
      const errMsg = `Chưa mở phòng vì còn acc kẹt trong Tháp/PB: ${stuckNames.join(', ')}`;
      this.vuotAiState.lastError = errMsg;
      this.vuotAiState.stepText = '';
      this._log(leaderId, `⚠️ ${errMsg}`, 'warn');
      this._emitState();
      return { ok: false, error: errMsg, stuck: stuckNames };
    }

    if (pay && !force) {
      const shortageList = [];
      for (const id of memberIds) {
        const acc = this.store.getAccount(id);
        const rt = this.workers.get(id);
        const label = rt?.charName || acc?.charName || acc?.username || id;
        const problem = this._checkVaPaidQuota(liveSnaps[id], label);
        if (problem) {
          shortageList.push(problem);
          this._vuotAiJoinErrors.set(id, problem.includes('hết lượt') ? 'Hết lượt mua Kim hôm nay' : `Thiếu KNB (${liveSnaps[id]?.knb ?? 0}/100 Kim)`);
        }
      }
      if (shortageList.length > 0) {
        for (const id of memberIds) {
          await this._evalVuotAi(id, 'window.__VLM_VUOT_AI__ && window.__VLM_VUOT_AI__.clearHold && window.__VLM_VUOT_AI__.clearHold()');
        }
        const errMsg = `Thiếu KNB / hết lượt cho VA (+100 Kim): ${shortageList.join(', ')}`;
        this.vuotAiState.lastError = errMsg;
        this.vuotAiState.stepText = '';
        this._log(leaderId, `⚠️ ${errMsg}`, 'warn');
        this._emitState();
        return { ok: false, error: errMsg, missingKnb: shortageList };
      }
    }

    this.vuotAiState.stepText = '2/3 Đội trưởng đang mở phòng riêng tư (mã 6 số)...';
    this._emitState();
    const openRes = await this._evalVuotAi(leaderId, `window.__VLM_VUOT_AI__ ? window.__VLM_VUOT_AI__.openRoom(true, ${Boolean(pay)}) : { ok: false, error: "no_bridge" }`);
    const code = String(openRes?.data?.code || openRes?.data?.room?.code || openRes?.code || '').trim();
    if (!openRes?.ok || !/^\d{6}$/.test(code)) {
      for (const id of memberIds) {
        await this._evalVuotAi(id, 'window.__VLM_VUOT_AI__ && window.__VLM_VUOT_AI__.clearHold && window.__VLM_VUOT_AI__.clearHold()');
      }
      const errMsg = String(openRes?.error || openRes?.data?.error || 'Không mở được phòng Vượt Ải.');
      this.vuotAiState.lastError = errMsg;
      this.vuotAiState.stepText = '';
      this._log(leaderId, `⚠️ Mở phòng Vượt Ải thất bại: ${errMsg}`, 'warn');
      this._emitState();
      return { ok: false, error: errMsg, detail: openRes };
    }

    let anyUsedPay = Boolean(openRes?.usedPay);
    const others = memberIds.filter((id) => id !== leaderId);
    this.vuotAiState = {
      ...this.vuotAiState,
      running: true,
      phase: 'lobby',
      code,
      stage: 0,
      mode: '',
      pay: anyUsedPay,
      leaderId,
      memberIds,
      startedAt: Date.now(),
      lastError: '',
      readyToStart: false,
      readyCount: 1,
      expectedCount: memberIds.length,
      readyNotifiedCode: '',
      stepText: `3/3 Mã phòng ${code} — đang cho ${others.length} acc phụ tự điền mã vào phòng...`
    };
    this._log(leaderId, `⛩️ Đã mở phòng chờ Vượt Ải mã ${code} (${memberIds.length} thành viên, ${anyUsedPay ? '100 Kim' : 'miễn phí'})`);
    this._emitState();

    const failed = [];
    for (const id of others) {
      let joined = false;
      let lastErr = 'unknown';
      for (let attempt = 1; attempt <= 3; attempt++) {
        await new Promise((r) => setTimeout(r, attempt === 1 ? (400 + Math.floor(Math.random() * 400)) : 900));
        const jr = await this._evalVuotAi(id, `window.__VLM_VUOT_AI__ ? window.__VLM_VUOT_AI__.joinRoom(${JSON.stringify(code)}, ${Boolean(pay)}) : { ok: false }`);
        const errStr = String(jr?.error || jr?.data?.error || '');
        if (jr?.ok || /already|đã ở trong phòng|already_in_room/i.test(errStr)) {
          if (jr?.usedPay) anyUsedPay = true;
          joined = true;
          break;
        }
        lastErr = errStr || 'unknown';
        if (this._isNonRetryableVaJoinError(jr)) break;
      }
      if (joined) {
        this._vuotAiJoinErrors.delete(id);
      } else {
        const acc = this.store.getAccount(id);
        const name = acc?.charName || acc?.username || id;
        this._vuotAiJoinErrors.set(id, lastErr);
        failed.push({ id, name, error: lastErr });
        this._log(id, `⚠️ Vào phòng ${code} thất bại: ${lastErr}`, 'warn');
      }
    }
    this.vuotAiState.pay = anyUsedPay;

    const st = await this.refreshVuotAiState();
    this._startVuotAiMonitor();
    return { ok: true, code, pay: anyUsedPay, memberIds, failed, readyCount: st.readyCount, expectedCount: st.expectedCount, readyToStart: st.readyToStart };
    } finally {
      this.vuotAiState.preparing = false;
    }
  }

  async beginVuotAiBattle({ force = false } = {}) {
    const st = await this.refreshVuotAiState();
    if (st.phase !== 'lobby') {
      return { ok: false, error: 'Chưa có phòng chờ Vượt Ải đang mở.' };
    }
    if (!force && !st.readyToStart) {
      const errMsg = `Chưa đủ thành viên sẵn sàng trong phòng (${st.readyCount || 0}/${st.expectedCount || 0}).`;
      this.vuotAiState.lastError = errMsg;
      this._emitState();
      return { ok: false, error: errMsg, readyCount: st.readyCount, expectedCount: st.expectedCount };
    }
    const leaderId = this.vuotAiState.leaderId || st.leaderId;
    const memberIds = this.vuotAiState.memberIds || st.memberIds || [];
    const code = this.vuotAiState.code || st.code;
    this.vuotAiState.stepText = '⚔️ Đội trưởng đang bấm Bắt đầu trận...';
    this._emitState();
    const startRes = await this._evalVuotAi(leaderId, 'window.__VLM_VUOT_AI__ ? window.__VLM_VUOT_AI__.startRoom() : { ok: false }');
    if (!startRes?.ok) {
      const errMsg = String(startRes?.error || startRes?.data?.error || 'Không thể bắt đầu Vượt Ải.');
      this.vuotAiState.lastError = errMsg;
      this._emitState();
      return { ok: false, error: errMsg, detail: startRes };
    }
    this.vuotAiState.phase = 'active';
    this.vuotAiState.startedAt = Date.now();
    this.vuotAiState.readyToStart = false;
    this.vuotAiState.stepText = `⚔️ Đang Vượt Ải (Mã phòng ${code})`;
    if (this.vuotAiState.pay) {
      const { vnDate: vaDate } = getVnClock();
      for (const id of memberIds) {
        this.store.recordKnbLedger(id, vaDate, { vaPaidSpent: 100 });
      }
    }
    for (const id of memberIds) {
      await this._evalVuotAi(id, 'window.__VLM_VUOT_AI__ && window.__VLM_VUOT_AI__.refreshNative()');
    }
    this._startVuotAiMonitor();
    this._emitState();
    return { ok: true, code, memberIds };
  }

  async startVuotAiRun({ pay = false, force = false } = {}) {
    const prep = await this.prepareVuotAiRoom({ pay, force });
    if (!prep?.ok) return prep;
    const deadline = Date.now() + 35_000;
    while (Date.now() < deadline) {
      if (!this.vuotAiState.running) {
        return { ok: false, error: 'Phòng chờ Vượt Ải đã bị hủy.' };
      }
      const st = await this.refreshVuotAiState();
      if (st.readyToStart) {
        return await this.beginVuotAiBattle({ force });
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
    await this.leaveVuotAiRun();
    const errMsg = 'Quá 35s vẫn chưa đủ 100% thành viên vào phòng — đã tự hủy phòng để hoàn lượt/Kim.';
    this.vuotAiState.lastError = errMsg;
    this._log(null, `⚠️ [Vượt Ải] ${errMsg}`, 'warn');
    this._emitState();
    return { ok: false, error: errMsg };
  }

  async recallMissingVuotAiMembers({ pay } = {}) {
    this.vuotAiState.preparing = true;
    try {
    const cur = await this.refreshVuotAiState();
    const code = String(cur.code || this.vuotAiState.code || '').trim();
    if (cur.phase !== 'lobby' || !/^\d{6}$/.test(code)) {
      return { ok: false, error: 'Chưa có phòng chờ Vượt Ải đang mở để gọi lại.' };
    }
    const usePay = (pay === undefined) ? Boolean(this.vuotAiState.pay) : Boolean(pay);
    const cfg = this._getVuotAiConfig();
    const memberIds = cur.memberIds || this._getVuotAiTeam(cfg).memberIds;
    const skippedInRoom = [];
    const needSyncOnly = [];
    const missingIds = [];

    for (const id of memberIds) {
      const sn = cur.snapshots?.[id] || {};
      if (this._isMemberReady(sn, code)) {
        skippedInRoom.push(id);
      } else if (this._isMemberInRoom(sn, code)) {
        needSyncOnly.push(id);
      } else {
        missingIds.push(id);
      }
    }

    if (needSyncOnly.length === 0 && missingIds.length === 0) {
      return {
        ok: true,
        code,
        skipped: skippedInRoom.length,
        recalled: 0,
        failed: [],
        readyCount: cur.readyCount,
        expectedCount: cur.expectedCount,
        readyToStart: cur.readyToStart,
        message: 'Tất cả thành viên đã ở trong phòng.'
      };
    }

    this.vuotAiState.stepText = `📢 Đang gọi lại ${missingIds.length + needSyncOnly.length} acc chưa sẵn sàng vào phòng #${code} (bỏ qua ${skippedInRoom.length} acc đã trong phòng)...`;
    this._emitState();

    let recalled = 0;
    const failed = [];

    for (const id of needSyncOnly) {
      const rt = this.workers.get(id);
      if (this._isVuotAiOnline(rt)) {
        const sn = cur.snapshots?.[id] || {};
        await this._syncVuotAiCfg(rt, cfg, id);
        if (sn.inTower || sn.inDungeon) {
          await this._evalVuotAi(id, 'window.__VLM_VUOT_AI__ && window.__VLM_VUOT_AI__.leaveInstances()');
        }
        await this._evalVuotAi(id, 'window.__VLM_VUOT_AI__ && window.__VLM_VUOT_AI__.refreshNative()');
        this._vuotAiJoinErrors.delete(id);
        recalled++;
      } else {
        const acc = this.store.getAccount(id);
        this._vuotAiJoinErrors.set(id, 'offline');
        failed.push({ id, name: acc?.charName || acc?.username || id, error: 'offline' });
      }
    }

    for (const id of missingIds) {
      const acc = this.store.getAccount(id);
      const name = acc?.charName || acc?.username || id;
      const rt = this.workers.get(id);
      if (!this._isVuotAiOnline(rt)) {
        this._vuotAiJoinErrors.set(id, 'offline');
        failed.push({ id, name, error: 'offline' });
        continue;
      }
      let stillStuck = false;
      let lastSn = null;
      for (let attempt = 1; attempt <= 3; attempt++) {
        await this._syncVuotAiCfg(rt, cfg, id);
        await this._evalVuotAi(id, 'window.__VLM_VUOT_AI__ && window.__VLM_VUOT_AI__.leaveInstances()');
        await new Promise((r) => setTimeout(r, 1200));
        const sn = await this._evalVuotAi(id, 'window.__VLM_VUOT_AI__ ? window.__VLM_VUOT_AI__.getSnapshot() : { ok: false }');
        lastSn = sn;
        if (sn?.ok && typeof sn.knb === 'number') rt.knb = sn.knb;
        stillStuck = Boolean(sn?.inTower || sn?.inDungeon);
        if (!stillStuck) break;
      }
      if (stillStuck) {
        const errTxt = 'Còn kẹt trong Tháp/PB';
        this._vuotAiJoinErrors.set(id, errTxt);
        failed.push({ id, name, error: errTxt });
        this._log(id, `⚠️ Gọi lại phòng ${code} chưa xong: ${errTxt}`, 'warn');
        continue;
      }
      if (usePay) {
        const quotaErr = this._checkVaPaidQuota(lastSn, name);
        if (quotaErr) {
          const shortErr = quotaErr.includes('hết lượt') ? 'Hết lượt mua Kim hôm nay' : `Thiếu KNB (${lastSn?.knb ?? 0}/100 Kim)`;
          this._vuotAiJoinErrors.set(id, shortErr);
          failed.push({ id, name, error: shortErr });
          this._log(id, `⚠️ Gọi lại phòng ${code} bỏ qua: ${shortErr}`, 'warn');
          continue;
        }
      }
      let ok = false;
      let usedPayThis = false;
      let lastErr = 'unknown';
      for (let attempt = 1; attempt <= 3; attempt++) {
        await new Promise((r) => setTimeout(r, attempt === 1 ? (400 + Math.floor(Math.random() * 300)) : 900));
        const jr = await this._evalVuotAi(id, `window.__VLM_VUOT_AI__ ? window.__VLM_VUOT_AI__.joinRoom(${JSON.stringify(code)}, ${Boolean(usePay)}) : { ok: false }`);
        const errStr = String(jr?.error || jr?.data?.error || '');
        if (jr?.ok || /already|đã ở trong phòng|already_in_room/i.test(errStr)) {
          await this._evalVuotAi(id, 'window.__VLM_VUOT_AI__ && window.__VLM_VUOT_AI__.refreshNative()');
          usedPayThis = Boolean(jr?.usedPay);
          ok = true;
          break;
        }
        lastErr = errStr || 'unknown';
        if (this._isNonRetryableVaJoinError(jr)) break;
      }
      if (ok) {
        if (usePay && usedPayThis) this.vuotAiState.pay = true;
        this._vuotAiJoinErrors.delete(id);
        recalled++;
      } else {
        this._vuotAiJoinErrors.set(id, lastErr);
        failed.push({ id, name, error: lastErr });
        this._log(id, `⚠️ Gọi lại phòng ${code} thất bại: ${lastErr}`, 'warn');
      }
    }

    const after = await this.refreshVuotAiState();
    this._startVuotAiMonitor();
    this._log(null, `📢 [Vượt Ải] Gọi lại phòng #${code}: bỏ qua ${skippedInRoom.length} acc đã trong phòng, gọi thêm ${recalled}/${missingIds.length + needSyncOnly.length} acc (sẵn sàng ${after.readyCount}/${after.expectedCount}).`);
    this._emitState();
    return {
      ok: true,
      code,
      skipped: skippedInRoom.length,
      recalled,
      failed,
      readyCount: after.readyCount,
      expectedCount: after.expectedCount,
      readyToStart: after.readyToStart
    };
    } finally {
      this.vuotAiState.preparing = false;
    }
  }

  async joinVuotAiByCode({ code: rawCode = '', pay = false } = {}) {
    const code = String(rawCode || '').trim();
    if (!/^\d{6}$/.test(code)) {
      return { ok: false, error: 'Mã phòng (mật khẩu) phải gồm đúng 6 chữ số.' };
    }
    this.vuotAiState.preparing = true;
    try {
    const cfg = this._getVuotAiConfig();
    const { memberIds } = this._getVuotAiTeam(cfg);
    const onlineIds = memberIds.filter((id) => this._isVuotAiOnline(this.workers.get(id)));
    if (onlineIds.length === 0) {
      return { ok: false, error: 'Không có tài khoản nào đang online trong đội hình Vượt Ải.' };
    }
    const cur = await this.refreshVuotAiState();
    const alreadyIn = [];
    const toJoin = [];
    for (const id of onlineIds) {
      const sn = cur.snapshots?.[id];
      if (this._isMemberReady(sn, code)) alreadyIn.push(id);
      else toJoin.push(id);
    }
    if (toJoin.length > 0) {
      this.vuotAiState.stepText = `Đang đưa ${toJoin.length} acc về Biện Kinh & nhập mã ${code} (bỏ qua ${alreadyIn.length} acc đã trong phòng)...`;
      this._emitState();
      for (const id of toJoin) {
        await this._syncVuotAiCfg(this.workers.get(id), cfg, id);
        await this._evalVuotAi(id, 'window.__VLM_VUOT_AI__ && window.__VLM_VUOT_AI__.leaveInstances()');
      }
      await new Promise((r) => setTimeout(r, 800));
    }
    let newlyJoined = 0;
    let anyUsedPay = false;
    const failed = [];
    for (const id of toJoin) {
      const acc = this.store.getAccount(id);
      const name = acc?.charName || acc?.username || id;
      const rt = this.workers.get(id);
      const sn = cur.snapshots?.[id];
      if (pay) {
        const quotaErr = this._checkVaPaidQuota(sn, name);
        if (quotaErr) {
          const shortErr = quotaErr.includes('hết lượt') ? 'Hết lượt mua Kim hôm nay' : `Thiếu KNB (${sn?.knb ?? 0}/100 Kim)`;
          this._vuotAiJoinErrors.set(id, shortErr);
          failed.push({ id, name, error: shortErr });
          this._log(id, `⚠️ Vào phòng ${code} bỏ qua: ${shortErr}`, 'warn');
          continue;
        }
      }
      if (rt && sn?.ok && typeof sn.knb === 'number') rt.knb = sn.knb;
      let ok = false;
      let lastErr = 'unknown';
      for (let attempt = 1; attempt <= 3; attempt++) {
        await new Promise((r) => setTimeout(r, attempt === 1 ? (400 + Math.floor(Math.random() * 300)) : 900));
        const jr = await this._evalVuotAi(id, `window.__VLM_VUOT_AI__ ? window.__VLM_VUOT_AI__.joinRoom(${JSON.stringify(code)}, ${Boolean(pay)}) : { ok: false }`);
        const errStr = String(jr?.error || jr?.data?.error || '');
        if (jr?.ok || /already|đã ở trong phòng|already_in_room/i.test(errStr)) {
          if (jr?.usedPay) anyUsedPay = true;
          ok = true;
          break;
        }
        lastErr = errStr || 'unknown';
        if (this._isNonRetryableVaJoinError(jr)) break;
      }
      if (ok) {
        this._vuotAiJoinErrors.delete(id);
        newlyJoined++;
      } else {
        this._vuotAiJoinErrors.set(id, lastErr);
        failed.push({ id, name, error: lastErr });
        this._log(id, `⚠️ Vào phòng ${code} thất bại: ${lastErr}`, 'warn');
      }
    }
    const joined = alreadyIn.length + newlyJoined;
    this.vuotAiState.code = code;
    if (joined > 0) {
      this.vuotAiState.phase = 'lobby';
      if (anyUsedPay) this.vuotAiState.pay = true;
    }
    this.vuotAiState.running = joined > 0;
    this.vuotAiState.stepText = `Đã vào phòng ${code}: ${joined}/${onlineIds.length} acc`;
    this._log(null, `🚪 [Vượt Ải] Đã nhập mã ${code} cho đội: ${joined}/${onlineIds.length} acc (bỏ qua ${alreadyIn.length} acc đã trong phòng).`);
    await this.refreshVuotAiState();
    if (joined > 0) this._startVuotAiMonitor();
    this._emitState();
    return { ok: joined > 0, code, pay: anyUsedPay, joined, skipped: alreadyIn.length, total: onlineIds.length, failed };
    } finally {
      this.vuotAiState.preparing = false;
    }
  }

  async leaveVuotAiRun() {
    if (this._vuotAiMonitorTimer) {
      clearInterval(this._vuotAiMonitorTimer);
      this._vuotAiMonitorTimer = null;
    }
    const { memberIds } = this._getVuotAiTeam();
    for (const id of memberIds) {
      await this._evalVuotAi(id, 'window.__VLM_VUOT_AI__ && window.__VLM_VUOT_AI__.leaveRoom()');
      await this._evalVuotAi(id, 'window.__VLM_VUOT_AI__ && window.__VLM_VUOT_AI__.clearHold && window.__VLM_VUOT_AI__.clearHold()');
    }
    this.vuotAiState.running = false;
    this.vuotAiState.phase = 'idle';
    this.vuotAiState.code = '';
    this.vuotAiState.stage = 0;
    this.vuotAiState.readyToStart = false;
    this.vuotAiState.readyCount = 0;
    this.vuotAiState.missingCount = 0;
    this.vuotAiState.readyNotifiedCode = '';
    this.vuotAiState.stepText = '';
    this._vuotAiJoinErrors.clear();
    this._log(null, '⛩️ Đã rời/hủy phòng Vượt Ải cho toàn đội.');
    this._emitState();
    return { ok: true };
  }

  async claimVuotAiXp() {
    const { memberIds } = this._getVuotAiTeam();
    const results = [];
    for (const id of memberIds) {
      const r = await this._evalVuotAi(id, 'window.__VLM_VUOT_AI__ ? window.__VLM_VUOT_AI__.claimXp() : { ok: false }');
      results.push({ accountId: id, ...r });
    }
    this._log(null, `⛩️ Đã gửi lệnh nhận EXP Vượt Ải cho ${results.length} acc.`);
    return { ok: true, results };
  }

  async openVuotAiChests(count = 1) {
    const cfg = this._getVuotAiConfig();
    const { memberIds } = this._getVuotAiTeam();
    const qty = Math.max(1, Math.min(20, Math.floor(Number(count) || 1)));
    const maxExpPct = Number.isFinite(Number(cfg.chestMaxExpPctPerDay)) ? Math.max(0, Math.min(100, Math.floor(Number(cfg.chestMaxExpPctPerDay)))) : 95;
    const { vnDate } = getVnClock();
    const results = [];
    let totalOpened = 0;
    let cappedCount = 0;
    for (const id of memberIds) {
      const snap = this.vuotAiState.snapshots?.[id];
      if (snap && (snap.chests <= 0 || snap.keys <= 0)) continue;
      const r = await this._evalVuotAi(id, `window.__VLM_VUOT_AI__ ? window.__VLM_VUOT_AI__.openChests(${qty}, ${maxExpPct}) : { ok: false }`);
      const opened = Number(r?.opened) || 0;
      totalOpened += opened;
      if (r?.stoppedByExpCap) cappedCount++;
      if (opened > 0) this.store.recordKnbLedger(id, vnDate, { vaChestsOpened: opened });
      results.push({ accountId: id, ...r });
    }
    const capNote = cappedCount > 0 ? ` · ${cappedCount} acc dừng tại trần EXP ngày (${maxExpPct}%)` : '';
    this._log(null, `⛩️ Mở Rương Vượt Ải: đã mở ${totalOpened} rương trên ${results.length} acc${capNote}.`);
    return { ok: true, opened: totalOpened, cappedCount, results };
  }

  async unlockAndFunnelVuotAiLoot({ includeChests = null } = {}) {
    const cfg = this._getVuotAiConfig();
    const wantChests = includeChests === null ? (cfg.funnelChestsToMain !== false) : Boolean(includeChests);
    const allEnabled = this.store.listAccounts().filter((a) => a.enabled);
    const mainAcc = allEnabled.find((a) => a.role === 'MAIN') || null;
    const mainName = String(mainAcc ? (this.workers.get(mainAcc.id)?.charName || mainAcc.charName || '') : '').trim();
    const online = allEnabled
      .map((acc) => ({ acc, rt: this.workers.get(acc.id), handle: this._getActiveHandle(this.workers.get(acc.id)) }))
      .filter(({ rt, handle }) => rt && handle);
    if (!online.length) return { ok: true, unlocked: 0, sentVac: 0, sentTtch: 0, reason: 'none_running' };

    const { vnDate } = getVnClock();
    let unlocked = 0;
    let sentVac = 0;
    let sentTtch = 0;
    for (const { acc, rt, handle } of online) {
      if (rt.transferInProgress) continue;
      try {
        await handle.evaluate(
          `(async function(){
            if (window.__VLM_EXTRAS__ && typeof window.__VLM_EXTRAS__.claimAllMail === 'function') {
              return await window.__VLM_EXTRAS__.claimAllMail();
            }
            return { ok: false };
          })()`,
          true,
          20000
        );
        const uRes = await this._evalVuotAi(
          acc.id,
          `window.__VLM_VUOT_AI__ && window.__VLM_VUOT_AI__.unlockAndCollectValuables ? window.__VLM_VUOT_AI__.unlockAndCollectValuables({ includeChests: ${wantChests ? 'true' : 'false'} }) : { ok: false, unlockedCount: 0, transferableUids: [] }`
        );
        if (uRes && uRes.ok) {
          unlocked += Number(uRes.unlockedCount) || 0;
          const uids = Array.isArray(uRes.transferableUids) ? uRes.transferableUids : [];
          if (acc.role !== 'MAIN' && mainAcc && mainName && uids.length > 0) {
            rt.transferInProgress = true;
            try {
              const payloadJson = JSON.stringify({ toName: mainName, itemUids: uids.slice(0, 10), gold: 0, knb: 0, note: 'do va' });
              const sr = await handle.evaluate(
                `(async function(){
                  if (!window.__VLM_EXTRAS__ || typeof window.__VLM_EXTRAS__.sendMail !== 'function') return { ok: false, error: 'no_bridge' };
                  return await window.__VLM_EXTRAS__.sendMail(${payloadJson});
                })()`,
                true,
                20000
              );
              if (sr && sr.ok) {
                const vq = Number(uRes.vacQty) || 0;
                const tq = Number(uRes.ttchQty) || 0;
                sentVac += vq;
                sentTtch += tq;
                this.store.recordKnbLedger(acc.id, vnDate, { vaFunneledVac: vq, vaFunneledTtch: tq });
                this._log(acc.id, `🔓 [VA Loot] ${acc.username} → ${mainName}: đã tách khóa & gửi ${vq} Rương VA + ${tq} Hồn`, 'success');
              }
            } finally {
              rt.transferInProgress = false;
            }
          }
        }
      } catch (err) {
        this._log(acc.id, `⚠️ [VA Loot] Lỗi tách khóa/gom: ${err.message}`, 'warn');
      }
    }
    if (mainAcc && (sentVac > 0 || sentTtch > 0)) {
      await new Promise((r) => setTimeout(r, 1200));
      await this.claimAllOnMains().catch(() => {});
    }
    this._log(null, `🔓 [VA Loot] Đã tách khóa ${unlocked} chồng · gom về Main ${sentVac} Rương + ${sentTtch} Thiên Tứ Chi Hồn.`);
    return { ok: true, unlocked, sentVac, sentTtch };
  }

  _maybeTriggerVuotAiSchedule(vnClock) {
    const cfg = this._getVuotAiConfig();
    if (!cfg.enabled || cfg.scheduleMode !== 'TIME') return;
    if (this.vuotAiState.running) return;
    if (cfg.lastRunDate === vnClock.vnDate) return;
    const target = String(cfg.scheduleTime || '21:00').trim();
    const m = target.match(/^([01]\d|2[0-3]):([0-5]\d)$/);
    if (!m) return;
    const tMins = Number(m[1]) * 60 + Number(m[2]);
    const nowMins = Number(vnClock.curMin);
    if (nowMins < tMins || nowMins > tMins + 2) return;
    const pf = this.checkVuotAiPreflight({ pay: false });
    if (!pf.ok) return;
    this.store.updateSettings({ vuotAi: { ...cfg, lastRunDate: vnClock.vnDate } });
    this._log(null, `⏰ Đến giờ hẹn Vượt Ải (${target} VN) — tự động lập phòng & xuất trận!`);
    this.startVuotAiRun({ pay: false }).catch(() => {});
  }

  async setMarketSellShardsForAccounts(enabled, accountIds = null) {
    const flag = Boolean(enabled);
    const idSet = Array.isArray(accountIds) && accountIds.length > 0 ? new Set(accountIds.map(String)) : null;
    let updated = 0;
    for (const acc of this.store.listAccounts()) {
      if (idSet && !idSet.has(acc.id)) continue;
      if (Boolean(acc.autoConfig?.autoSellMarketShards) !== flag) {
        this.store.updateAccount(acc.id, { autoConfig: { autoSellMarketShards: flag } });
        this.pushAutoConfigToRunning(acc.id).catch(() => {});
        updated++;
      }
    }
    this._emitState();
    return { ok: true, enabled: flag, updated };
  }

  async runMarketShardSellScan({ orderId = null, manual = false } = {}) {
    if (this._marketSellBusy) {
      return { ok: true, sold: 0, skipped: 'busy', message: '⏳ Đang có lượt quét Chợ khác đang chạy, vui lòng chờ vài giây...' };
    }
    const allAccounts = this.store.listAccounts();
    const settings = this.store.getSettings();
    if (!manual && (this.vuotAiState?.running || this.vuotAiState?.preparing || this._isBossHkActiveNow(settings))) {
      return { ok: true, sold: 0, skipped: 'va_or_boss_active', message: '⏳ Đang trong Vượt Ải / Boss HK — tạm hoãn tự bán mảnh Chợ.' };
    }
    const minPrice = Math.max(1, Number(settings.marketSellShardMinPrice) || 2000);
    const excludeGrps = Array.isArray(settings.marketSellShardExcludeGrps) ? settings.marketSellShardExcludeGrps : [];

    const candidates = [];
    for (const acc of allAccounts) {
      if (!acc || !acc.enabled || !acc.autoConfig?.autoSellMarketShards) continue;
      const rt = this.workers.get(acc.id);
      const handle = this._getActiveHandle(rt);
      if (!rt || !handle || !['RUNNING', 'PAUSED_VISIBLE'].includes(rt.status)) continue;
      if (rt.transferInProgress || rt.telemetry?.inVuotAi || rt.telemetry?.vaPreparing || rt.telemetry?.inWorldBossArena) continue;
      candidates.push({ acc, rt, handle });
    }
    if (candidates.length === 0) {
      const enabledInDb = allAccounts.filter((a) => a && a.enabled && a.autoConfig?.autoSellMarketShards).length;
      const msg = enabledInDb === 0
        ? '⚠️ Bạn chưa tích bật tự bán mảnh cho tài khoản nào. Hãy tích chọn ít nhất 1 tài khoản ở trên (hoặc bấm "Bật tất cả").'
        : '⏳ Các tài khoản đã bật tự bán hiện chưa vào game hoặc đang bận Vượt Ải / Boss HK.';
      return { ok: true, sold: 0, ordersFound: 0, reason: enabledInDb === 0 ? 'no_enabled_accounts' : 'no_online_accounts', message: msg };
    }

    this._marketSellBusy = true;
    try {
      const now = Date.now();
      for (const [k, exp] of this._claimedMarketOrderIds.entries()) {
        if (exp <= now) this._claimedMarketOrderIds.delete(k);
      }

      let rawOrders = [];
      let fetchOk = false;
      const startIdx = (this._marketPollCursor++) % candidates.length;
      for (let off = 0; off < candidates.length; off++) {
        const { handle } = candidates[(startIdx + off) % candidates.length];
        try {
          const r = await handle.evaluate(
            `(async function(){ return window.__VLM_MARKET_SELLER__ ? await window.__VLM_MARKET_SELLER__.fetchShardOrders(${orderId ? Number(orderId) : 'null'}) : { ok: false, orders: [] }; })()`,
            true,
            10000
          );
          if (r && r.ok && Array.isArray(r.orders)) {
            rawOrders = r.orders;
            fetchOk = true;
            break;
          }
        } catch {}
      }
      if (!fetchOk) {
        return { ok: false, sold: 0, ordersFound: 0, message: '⚠️ Không kết nối được bảng Chợ trong game, thử lại sau vài giây.' };
      }

      const validOrders = filterAndSortMarketShardOrders(rawOrders, {
        excludeGrps,
        minPricePerShard: minPrice,
        claimedIds: this._claimedMarketOrderIds,
        now
      });
      if (validOrders.length === 0) {
        const msg = rawOrders.length === 0
          ? '🛒 Trên Chợ hiện chưa có tin cần mua mảnh HKMP nào.'
          : `🛒 Đã quét ${rawOrders.length} tin cần mua mảnh, nhưng chưa có tin nào đạt ≥ ${minPrice.toLocaleString('vi-VN')} KNB/mảnh và ngoài danh sách ngoại trừ.`;
        if (manual) this._log(null, msg, 'info');
        return { ok: true, sold: 0, ordersFound: rawOrders.length, validOrders: 0, message: msg };
      }

      const invMap = new Map();
      for (const c of candidates) {
        const cached = !manual ? this._marketInvCache.get(c.acc.id) : null;
        if (cached && (now - cached.at) < 25_000 && cached.inv && !cached.inv.restricted && !cached.inv.frozen) {
          invMap.set(c.acc.id, { ...c, inv: cached.inv });
          continue;
        }
        try {
          const inv = await c.handle.evaluate(
            `(function(){ return window.__VLM_MARKET_SELLER__ ? window.__VLM_MARKET_SELLER__.getShardInventory() : { ok: false }; })()`,
            true,
            5000
          );
          if (inv && inv.ok) {
            this._marketInvCache.set(c.acc.id, { inv, at: Date.now() });
            if (!inv.restricted && !inv.frozen) {
              invMap.set(c.acc.id, { ...c, inv });
            }
          }
        } catch {}
      }

      let sold = 0;
      let earnedNet = 0;
      let lastErrMsg = '';
      for (const ord of validOrders) {
        let best = null;
        for (const entry of invMap.values()) {
          if (entry.rt.transferInProgress) continue;
          const info = entry.inv.shards?.[ord.name];
          if (!info) continue;
          const packs = Array.isArray(info.packs) ? info.packs : [];
          const packSum = packs.reduce((s, p) => s + (Number(p.count) || 0), 0);
          const totalHave = (Number(info.loose) || 0) + packSum;
          if (totalHave < ord.count) continue;
          const hasExactPack = packs.some((p) => Number(p.count) === ord.count);
          const score = (hasExactPack ? 1_000_000 : 0) + totalHave;
          if (!best || score > best.score) best = { entry, score };
        }
        if (!best) continue;

        const { entry } = best;
        this._claimedMarketOrderIds.set(ord.id, Date.now() + 90_000);
        this._marketInvCache.delete(entry.acc.id);
        entry.rt.transferInProgress = true;
        try {
          const ordJson = JSON.stringify({ id: ord.id, name: ord.name, count: ord.count, price: ord.price });
          const fillRes = await entry.handle.evaluate(
            `(async function(){ return window.__VLM_MARKET_SELLER__ ? await window.__VLM_MARKET_SELLER__.fillShardOrder(${ordJson}) : { ok: false, error: 'no_bridge' }; })()`,
            true,
            35000
          );
          if (fillRes && fillRes.ok) {
            sold++;
            const net = ord.price - Math.ceil(ord.price * 3 / 100);
            earnedNet += net;
            this._log(entry.acc.id, `💰 [Bán mảnh Chợ] ${entry.acc.charName || entry.acc.username} bán ${ord.count}× ${ord.name} cho ${ord.buyerName || 'người mua'} → +${net.toLocaleString('vi-VN')} KNB (sau phí 3%)`, 'success');
            invMap.delete(entry.acc.id);
          } else {
            lastErrMsg = String(fillRes?.error || 'fill_failed');
            this._log(entry.acc.id, `⚠️ [Bán mảnh Chợ] Không bán được đơn #${ord.id} (${ord.name} ×${ord.count}): ${lastErrMsg}`, 'warn');
          }
        } catch (err) {
          lastErrMsg = String(err.message || err);
          this._log(entry.acc.id, `⚠️ [Bán mảnh Chợ] Lỗi bán đơn #${ord.id}: ${lastErrMsg}`, 'warn');
        } finally {
          entry.rt.transferInProgress = false;
        }
      }
      const msg = sold > 0
        ? `💰 Đã bán thành công ${sold} đơn mảnh HKMP (+${earnedNet.toLocaleString('vi-VN')} KNB sau phí 3%, đã gửi vào Thư).`
        : (lastErrMsg
          ? `⚠️ Có ${validOrders.length} đơn đạt điều kiện nhưng giao dịch chưa thành công (${lastErrMsg}).`
          : `🛒 Quét ${rawOrders.length} đơn (${validOrders.length} đơn đạt giá/ngoại trừ) — các acc đang bật chưa có đủ mảnh khớp đơn.`);
      return { ok: true, sold, earnedNet, ordersFound: rawOrders.length, validOrders: validOrders.length, message: msg };
    } finally {
      this._marketSellBusy = false;
    }
  }

  async shutdown() {
    if (this._tickTimer) clearInterval(this._tickTimer);
    if (this._snapshotTimer) clearInterval(this._snapshotTimer);
    if (this._memTimer) clearInterval(this._memTimer);
    if (this._bossStepDebounceTimer) clearTimeout(this._bossStepDebounceTimer);
    if (this._marketSellTimer) clearInterval(this._marketSellTimer);
    if (this._vuotAiMonitorTimer) clearInterval(this._vuotAiMonitorTimer);
    this._tickTimer = null;
    this._snapshotTimer = null;
    this._memTimer = null;
    this._bossStepDebounceTimer = null;
    this._marketSellTimer = null;
    this._vuotAiMonitorTimer = null;
    await this.stopAll();
  }
}
