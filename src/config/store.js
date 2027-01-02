import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { MAX_WARP_TUNNELS, parseWireGuardConf } from '../core/auto-warp.js';
import { createSecretBox, isEncryptedSecret } from './secret-box.js';

export const DEFAULT_GAME_URL = 'https://volamidle.vn/';
export const MAX_ACCOUNTS_PER_IP = 2;

export const SHARED_GOLD_SET_OPTIONS = [
  { id: 'kim_phong', label: 'Kim Phong', grps: [36] },
  { id: 'dinh_quoc', label: 'Định Quốc', grps: [32, 33] },
  { id: 'thien_hoang', label: 'Thiên Hoàng', grps: [35] },
  { id: 'nhu_tinh', label: 'Nhu Tình', grps: [38] },
  { id: 'hiep_cot', label: 'Hiệp Cốt', grps: [37] },
  { id: 'an_bang', label: 'An Bang', grps: [34] },
  { id: 'dong_sat', label: 'Động Sát', grps: [30] },
  { id: 'hong_anh', label: 'Hồng Ảnh', grps: [40] }
];

export const EXCHANGE_GOLD_SET_OPTIONS = [
  { id: 'kim_phong', key: 'kimphong', label: 'Kim Phong (20K)', grp: 36, kim: 20, defaultOn: true },
  { id: 'thien_hoang', key: 'thienhoang', label: 'Thiên Hoàng (30K)', grp: 35, kim: 30, defaultOn: true },
  { id: 'dinh_quoc', key: 'dinhquoc', label: 'Định Quốc (30K)', grp: 33, kim: 30, defaultOn: true },
  { id: 'dong_sat', key: 'dongsat', label: 'Động Sát (35K)', grp: 30, kim: 35, defaultOn: false },
  { id: 'hiep_cot', key: 'hiepcot', label: 'Hiệp Cốt (40K)', grp: 37, kim: 40, defaultOn: false },
  { id: 'nhu_tinh', key: 'nhutinh', label: 'Nhu Tình (40K)', grp: 38, kim: 40, defaultOn: false },
  { id: 'an_bang', key: 'anbang', label: 'An Bang (50K)', grp: 34, kim: 50, defaultOn: false }
];

export const DEFAULT_EXCHANGE_GOLD_SETS = ['kim_phong', 'thien_hoang', 'dinh_quoc'];

const VALID_SELL_GOLD_SET_IDS = new Set(SHARED_GOLD_SET_OPTIONS.map((x) => x.id));
const VALID_EXCHANGE_GOLD_SET_IDS = new Set(EXCHANGE_GOLD_SET_OPTIONS.map((x) => x.id));

export function normalizeSellSharedGoldSets(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const v of raw) {
    const id = String(v || '').trim();
    if (VALID_SELL_GOLD_SET_IDS.has(id) && !out.includes(id)) out.push(id);
  }
  return out;
}

export function normalizeExchangeGoldSets(raw, fallbackToDefault = false) {
  if (!Array.isArray(raw)) return fallbackToDefault ? DEFAULT_EXCHANGE_GOLD_SETS.slice() : [];
  const out = [];
  for (const v of raw) {
    const id = String(v || '').trim();
    if (VALID_EXCHANGE_GOLD_SET_IDS.has(id) && !out.includes(id)) out.push(id);
  }
  return out;
}

export const EVENT_EXCHANGE_ITEMS = [
  { key: 'qht', index: 0, cost: 10, label: 'Quế Hoa Tửu', desc: '10 Chuông Vàng' },
  { key: 'ldt', index: 1, cost: 35, label: 'Lệnh Bài Dã Tẩu', desc: '35 Chuông Vàng' },
  { key: 'hb', index: 2, cost: 50, label: 'Hồng Bao', desc: '50 Chuông Vàng' },
  { key: 'rngua', index: 3, cost: 80, label: 'Rương Ngựa', desc: '80 Chuông Vàng' },
  { key: 'ttsp', index: 4, cost: 150, label: 'Tiên Thảo Lộ Đặc Biệt', desc: '150 Chuông Vàng' },
  { key: 'dhb', index: 5, cost: 300, label: 'Đại Hồng Bao', desc: '300 Chuông Vàng' },
  { key: 'vlmt', index: 6, cost: 400, label: 'Võ Lâm Mật Tịch', desc: '400 Chuông Vàng' },
  { key: 'ttk', index: 7, cost: 400, label: 'Tẩy Tủy Kinh', desc: '400 Chuông Vàng' }
];

const SECT_ALIAS_LIST = [
  { abbr: 'TL', label: 'Thiếu Lâm', keys: ['thieu lam', 'shaolin', 'sl'] },
  { abbr: 'TV', label: 'Thiên Vương', keys: ['thien vuong', 'tianwang', 'tw'] },
  { abbr: 'ĐM', label: 'Đường Môn', keys: ['duong mon', 'tangmen', 'tm', 'dm'] },
  { abbr: 'NĐ', label: 'Ngũ Độc', keys: ['ngu doc', 'wudu', 'nd'] },
  { abbr: 'NM', label: 'Nga Mi', keys: ['nga mi', 'nga my', 'emei', 'em', 'nm'] },
  { abbr: 'TY', label: 'Thúy Yên', keys: ['thuy yen', 'cuiyan', 'cy', 'ty'] },
  { abbr: 'CB', label: 'Cái Bang', keys: ['cai bang', 'gaibang', 'gb', 'cb'] },
  { abbr: 'TN', label: 'Thiên Nhẫn', keys: ['thien nhan', 'tianren', 'tr', 'tn'] },
  { abbr: 'VĐ', label: 'Võ Đang', keys: ['vo dang', 'wudang', 'wd', 'vd'] },
  { abbr: 'CL', label: 'Côn Lôn', keys: ['con lon', 'con luan', 'kunlun', 'kl', 'cl'] }
];

export function normalizeSectInfo({ sectShort = '', sectName = '', mainSkill = '' } = {}) {
  const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const cleanShort = String(sectShort || '').trim();
  const cleanSect = String(sectName || '').trim();
  const cleanSkill = String(mainSkill || '').trim();
  let matchedSect = null;
  const fName = fold(cleanSect);
  for (const s of SECT_ALIAS_LIST) {
    if (fName && s.keys.some((k) => fName === k || (k.length >= 4 && fName.includes(k)))) {
      matchedSect = s;
      break;
    }
  }
  const fShortLeft = fold(cleanShort.split('-')[0] || '');
  if (!matchedSect && fShortLeft) {
    for (const s of SECT_ALIAS_LIST) {
      if (s.keys.some((k) => fShortLeft === k)) {
        matchedSect = s;
        break;
      }
    }
  }
  const finalSectName = matchedSect ? matchedSect.label : cleanSect;
  let finalShort = cleanShort;
  if (matchedSect) {
    const parts = cleanShort.split('-');
    const skillPart = parts.length > 1 ? parts.slice(1).join('-').trim() : '';
    finalShort = skillPart ? `${matchedSect.abbr}-${skillPart}` : matchedSect.abbr;
  }
  return { sectShort: finalShort, sectName: finalSectName, mainSkill: cleanSkill };
}

export function normalizeTowerMode(rawMode, fallback = 'AUTO') {
  const m = String(rawMode ?? '').toUpperCase().trim();
  if (m === 'AUTO' || m === 'NORMAL' || m === 'ORBIT' || m === 'CORNER') return m;
  return fallback;
}

export function defaultAutoConfig(role = 'CLONE') {
  const isMain = String(role).toUpperCase() === 'MAIN';
  return {
    on: true,
    theGiaoDich: false,
    theGiaoDichPendingPush: false,
    dt: true,
    ldtMua: true,
    k2k: 0,
    pd: true,
    st: true,
    lbMua: 0,
    knbMua: 0,
    knbGiu: 0,
    qua: true,
    khan: true,
    ttl: true,
    ttlMua: false,
    tt2: true,
    tt2Mua: false,
    pb: true,
    wb: false,
    afterDailyEnabled: !isMain,
    afterDailyFarm: !isMain,
    farmMap: 'Mạc Bắc Thảo Nguyên',
    thap: false,
    thapAfterMode: 'AUTO',
    thapNeDon: false,
    thapNeDonStyle: 'AUTO',
    thapOrbitSpeed: 'FAST',
    thapMainSkill: '',
    qht: false,
    qhtMua: false,
    tbkTinVat: false,
    bangLbdt: false,
    bangPd: false,
    doiNguyenLieu: [],
    dungDaiHongBao: true,
    tbk: true,
    stUseMax: 0,
    onlyTowerHetAction: 'FARM',
    onlyTowerStMax: 0,
    afterTowerHetAction: 'FARM',
    afterTowerStMax: 0,
    lienDau: false,
    lienDauMua: 0,
    uyThacWhenOut: false,
    treoMayToiManHinh: true,
    autoApplyGamePrefs: true,
    autoSellJunk: false,
    preferredServer: '',
    // v622 / volamidle.vn & Christmas 2026 options
    characterSlot: 0,
    doDailyGifts: true,
    doQuestHelper: true,
    daTauScheduleEnabled: false,
    daTauScheduleTime: '08:00',
    doDungeon: true,
    doWeeklyBoss: false,
    doWorldBossHk: true,
    doFieldGoldBoss: true,
    doAssassinBoat: true,
    satDailyLimit: 20,
    autoUseLdt: true,
    useQtyLdt: 0,
    autoBuyLdt: false,
    buyQtyLdt: 1,
    autoFinishStuckDt: false,
    autoBuyKnbQty: 0,
    autoRewards: true,
    autoClaimMail: true,
    farmAutoByLevel: true,
    farmSmartMap: false,
    farmBenchmark: false,
    farmZone: 0,
    farmAlt: 0,
    mainSkillName: '',
    towerKiteMode: 'auto',
    towerAntiStuck: true,
    towerStuckCooldownMin: 10,
    towerDailyLimit: 500,
    towerAfterLimitMode: 'farm',
    autoTowerEase: false,
    autoSellMarketShards: false,
    targetPriority: 'near',
    antiLagCorner: true,
    antiLagDelaySec: 12,
    autoUseTt: true,
    autoUseTtsp: true,
    autoUseQht: false,
    autoBuyTt: false,
    autoBuyTtsp: false,
    autoBuyQht: false,
    buyQtyTt: 1,
    buyQtyTtsp: 1,
    buyQtyQht: 1,
    afterDailyMode: 'farm',
    autoSellTown: false,
    sellSharedGoldSets: [],
    autoExchangeGoldSets: true,
    exchangeGoldSets: DEFAULT_EXCHANGE_GOLD_SETS.slice(),
    ensureAutoCombat: true,
    autoCloseIdleSec: 300,
    autoRide: false,
    evDongSonEnabled: false,
    evDongSonMaxBoxes: 8,
    evGhHarvestEnabled: false,
    evGhAutoPlant: false,
    evGhHarvestMode: 'free',
    evGhFreeWaitFull: false,
    evGhKnbTiers: [],
    evGhKnbShard: '',
    evGhKnbFallbackFree: true,
    evGhAutoTasks: false,
    evGhAutoUpgrade: false,
    evGhUpgradeUseRare: false,
    evGhGateUnlocked: false,
    tkcEnabled: false,
    tkcAutoEnter: true,
    tkcAutoBuy: false,
    tkcMaxTicketsPerDay: 1,
    tkcMinKnbKeep: 500,
    tkcStopAfterWeekGoal: false
  };
}

export function compactFarmPreset() {
  return {
    on: true,
    dt: true,
    ldtMua: true,
    pb: true,
    wb: false,
    knbMua: 1000,
    knbGiu: 0,
    k2k: 0,
    qua: true,
    khan: true,
    ttl: true,
    ttlMua: false,
    tt2: true,
    tt2Mua: false,
    doiNguyenLieu: ['Đại Hồng Bao'],
    dungDaiHongBao: true,
    afterDailyEnabled: true,
    afterDailyFarm: true,
    pd: false,
    st: false,
    stUseMax: 0,
    lbMua: 0,
    tbk: false,
    tbkTinVat: false,
    thap: false,
    thapNeDon: false,
    qht: false,
    qhtMua: false,
    bangLbdt: false,
    bangPd: false,
    onlyTowerHetAction: 'FARM',
    afterTowerHetAction: 'FARM',
    lienDau: false,
    lienDauMua: 0,
    uyThacWhenOut: false,
    treoMayToiManHinh: true,
    autoApplyGamePrefs: true,
    autoSellJunk: false,
    preferredServer: '',
    // v622 / volamidle.vn & Christmas 2026 options
    characterSlot: 0,
    doDailyGifts: true,
    doQuestHelper: true,
    daTauScheduleEnabled: false,
    daTauScheduleTime: '08:00',
    doDungeon: true,
    doWeeklyBoss: false,
    doWorldBossHk: true,
    doFieldGoldBoss: true,
    doAssassinBoat: true,
    satDailyLimit: 20,
    autoUseLdt: true,
    useQtyLdt: 0,
    autoBuyLdt: false,
    buyQtyLdt: 1,
    autoFinishStuckDt: false,
    autoBuyKnbQty: 0,
    autoRewards: true,
    autoClaimMail: true,
    farmAutoByLevel: true,
    farmSmartMap: false,
    farmBenchmark: false,
    farmZone: 0,
    farmAlt: 0,
    mainSkillName: '',
    towerKiteMode: 'auto',
    towerAntiStuck: true,
    towerStuckCooldownMin: 10,
    towerDailyLimit: 500,
    towerAfterLimitMode: 'farm',
    autoTowerEase: false,
    autoSellMarketShards: false,
    targetPriority: 'near',
    antiLagCorner: true,
    antiLagDelaySec: 12,
    autoUseTt: true,
    autoUseTtsp: true,
    autoUseQht: false,
    autoBuyTt: false,
    autoBuyTtsp: false,
    autoBuyQht: false,
    buyQtyTt: 1,
    buyQtyTtsp: 1,
    buyQtyQht: 1,
    afterDailyMode: 'farm',
    autoSellTown: false,
    sellSharedGoldSets: [],
    autoExchangeGoldSets: true,
    exchangeGoldSets: DEFAULT_EXCHANGE_GOLD_SETS.slice(),
    ensureAutoCombat: true,
    autoCloseIdleSec: 300,
    autoRide: false,
    evDongSonEnabled: false,
    evDongSonMaxBoxes: 8,
    evGhHarvestEnabled: false,
    evGhAutoPlant: false,
    evGhHarvestMode: 'free',
    evGhFreeWaitFull: false,
    evGhKnbTiers: [],
    evGhKnbShard: '',
    evGhKnbFallbackFree: true,
    evGhAutoTasks: false,
    evGhAutoUpgrade: false,
    evGhUpgradeUseRare: false,
    evGhGateUnlocked: false,
    tkcEnabled: false,
    tkcAutoEnter: true,
    tkcAutoBuy: false,
    tkcMaxTicketsPerDay: 1,
    tkcMinKnbKeep: 500,
    tkcStopAfterWeekGoal: false
  };
}

const LEGACY_DEFAULT_TRANSFER_CATS = new Set(['vlmt', 'ttk', 'rngua', 'hkmp', 'hk', 'bk', 'dophotim']);

export function isLegacyDefaultTransferCategories(list) {
  if (!Array.isArray(list) || list.length !== LEGACY_DEFAULT_TRANSFER_CATS.size) return false;
  const set = new Set(list.map((c) => String(c || '').toLowerCase()));
  if (set.size !== LEGACY_DEFAULT_TRANSFER_CATS.size) return false;
  for (const c of LEGACY_DEFAULT_TRANSFER_CATS) {
    if (!set.has(c)) return false;
  }
  return true;
}

export function defaultTransferConfig() {
  return {
    enabled: false,
    mode: 'MAIL', // 'MAIL' (recommended, zero snipe risk) | 'MARKET'
    routeMode: 'DIRECT_MAIN', // 'DIRECT_MAIN' | 'PROXY_CAPTAIN'
    captainAutoForward: false,
    humanizeTransfer: true,
    targetMainCharName: '',
    keepKnb: 0,
    sendKnbThreshold: 1000,
    categories: ['knb'],
    intervalMinutes: 60,
    transferAfterDaily: false
  };
}

export function defaultVuotAiSettings() {
  return {
    enabled: false,
    scheduleMode: 'TIME',
    scheduleTime: '21:00',
    leaderAccountId: '',
    memberAccountIds: [],
    paidRunsLimit: 0,
    paidRequireClear29: true,
    potHpPct: 95,
    followLeader: true,
    autoAntiReflect: true,
    reflectSkillMode: 'auto',
    memberReflectSkillModes: {},
    autoClaimXpAndMail: true,
    autoOpenChests: false,
    autoUnlockAndFunnel: true,
    funnelChestsToMain: true,
    chestMaxExpPctPerDay: 95,
    paidBlockedTodayDate: '',
    lastRunDate: ''
  };
}

export function normalizeVuotAiSettings(raw = {}, base = null) {
  const src = { ...defaultVuotAiSettings(), ...(base || {}), ...(raw && typeof raw === 'object' ? raw : {}) };
  const rawMode = String(src.scheduleMode || 'TIME').toUpperCase().trim();
  const rawTime = String(src.scheduleTime || '21:00').trim();
  const scheduleTime = /^([01]\d|2[0-3]):([0-5]\d)$/.test(rawTime) ? rawTime : '21:00';
  const members = Array.isArray(src.memberAccountIds)
    ? [...new Set(src.memberAccountIds.map((x) => String(x || '').trim()).filter(Boolean))].slice(0, 6)
    : [];
  const rawExpCap = Number(src.chestMaxExpPctPerDay);
  const chestMaxExpPctPerDay = Number.isFinite(rawExpCap) ? Math.max(0, Math.min(100, Math.floor(rawExpCap))) : 95;
  const cleanMemberModes = {};
  if (src.memberReflectSkillModes && typeof src.memberReflectSkillModes === 'object' && !Array.isArray(src.memberReflectSkillModes)) {
    for (const [k, v] of Object.entries(src.memberReflectSkillModes)) {
      const key = String(k || '').trim();
      const val = String(v || '').trim();
      if (key && ['auto', '1x', '3x', '150x'].includes(val)) cleanMemberModes[key] = val;
    }
  }
  return {
    enabled: Boolean(src.enabled),
    scheduleMode: rawMode === 'MANUAL' ? 'MANUAL' : 'TIME',
    scheduleTime,
    leaderAccountId: String(src.leaderAccountId || '').trim(),
    memberAccountIds: members,
    paidRunsLimit: Math.max(0, Math.min(2, Math.floor(Number(src.paidRunsLimit) || 0))),
    paidRequireClear29: src.paidRequireClear29 !== false,
    potHpPct: Math.max(50, Math.min(99, Math.floor(Number(src.potHpPct) || 95))),
    followLeader: src.followLeader !== false,
    autoAntiReflect: src.autoAntiReflect !== false,
    reflectSkillMode: ['auto', '1x', '3x', '150x'].includes(String(src.reflectSkillMode || 'auto')) ? String(src.reflectSkillMode || 'auto') : 'auto',
    memberReflectSkillModes: cleanMemberModes,
    autoClaimXpAndMail: src.autoClaimXpAndMail !== false,
    autoOpenChests: Boolean(src.autoOpenChests),
    autoUnlockAndFunnel: src.autoUnlockAndFunnel !== false,
    funnelChestsToMain: src.funnelChestsToMain !== false,
    chestMaxExpPctPerDay,
    paidBlockedTodayDate: String(src.paidBlockedTodayDate || '').trim(),
    lastRunDate: String(src.lastRunDate || '').trim()
  };
}

export function defaultSettings() {
  return {
    port: 8797,
    gameUrl: DEFAULT_GAME_URL,
    browserPath: '',
    headless: true,
    preferHeadlessShell: false,
    blockHeavyAssets: true,
    disableCanvasRender: true,
    lowRamMode: true,
    v8MaxHeapMb: 128,
    tabHeapLimitMb: 140,
    tabPrivateLimitMb: 350,
    smartScale8to16: false,
    autoScaleTabsWithWg: true,
    deviceIdSeed: '',
    maxConcurrentTabs: 4,
    fpsHeadlessMs: 115,
    staggerLoginMs: 4500,
    softReloadMinutes: 120,
    stallWatchdogMinutes: 10,
    goldRebalanceEnabled: false,
    goldSetShareEnabled: false,
    horseShareEnabled: false,
    horseAutoOpenChests: false,
    horseAutoSellExcess: false,
    goldMinKeepVan: 12000,
    goldTargetTopupVan: 18000,
    goldDonorReserveVan: 25000,
    marketSellShardMinPrice: 2000,
    marketSellShardExcludeGrps: [],
    maxAccountsPerIp: MAX_ACCOUNTS_PER_IP,
    shiftRotationEnabled: true,
    shiftDurationMinutes: 90,
    autoSwitchWhenDailyDone: true,
    schedulerMode: 'DYNAMIC_QUEUE',
    mainYieldSlotWhenDone: true,
    maxMinutesPerAccount: 120,
    bossHkSchedulerEnabled: true,
    bossHkMode: 'AUTO',
    bossHkPrepMinutes: 3,
    bossHkMaxFightMinutes: 0,
    bossHkBurstMaxTabs: 8,
    autoWarpEnabled: false,
    autoWarpOptInMigrated: true,
    edgeDefaultMigratedV1011: true,
    towerDailyLimit2000Migrated: true,
    towerDailyLimit500Rev2Migrated: true,
    humanMode: false,
    autoWarpMaxTunnels: 1,
    githubRepo: 'binhdvk29-hub/ClonePC-DSTK',
    githubBranch: 'main',
    vuotAi: defaultVuotAiSettings()
  };
}

export function defaultDirectProxyGroup() {
  return {
    id: 'direct',
    name: 'IP Gốc (Mạng nhà)',
    proxyUrl: '',
    username: '',
    password: '',
    captainAccountId: '',
    maxOnline: MAX_ACCOUNTS_PER_IP,
    notes: 'Mạng trực tiếp của máy PC (tối đa 2 acc online cùng lúc / IP).'
  };
}

/**
 * Parses proxy formats:
 * - http://user:pass@ip:port
 * - socks5://user:pass@ip:port
 * - http://ip:port | socks5://ip:port
 * - ip:port
 * - ip:port:user:pass
 */
export function parseProxyInput(raw, defaultScheme = 'http') {
  const s = String(raw || '').trim();
  if (!s) {
    return { proxyUrl: '', username: '', password: '' };
  }
  const cleanDefault = ['http', 'https', 'socks4', 'socks5'].includes(String(defaultScheme || '').toLowerCase())
    ? String(defaultScheme).toLowerCase()
    : 'http';

  // Handle ip:port:user:pass (and passwords containing colons)
  if (!s.includes('://')) {
    const parts = s.split(':');
    if (parts.length >= 4 && /^\d+$/.test(parts[1])) {
      return {
        proxyUrl: `${cleanDefault}://${parts[0].trim()}:${parts[1].trim()}`,
        username: parts[2].trim(),
        password: parts.slice(3).join(':').trim()
      };
    }
    if (parts.length === 2 && /^\d+$/.test(parts[1])) {
      return {
        proxyUrl: `${cleanDefault}://${parts[0].trim()}:${parts[1].trim()}`,
        username: '',
        password: ''
      };
    }
  }

  try {
    const withScheme = s.includes('://') ? s : `${cleanDefault}://${s}`;
    const u = new URL(withScheme);
    const scheme = u.protocol.replace(':', '').toLowerCase();
    if (!['http', 'https', 'socks4', 'socks5'].includes(scheme)) {
      throw new Error(`Unsupported proxy scheme: ${scheme}`);
    }
    if (!u.hostname || !u.port) {
      throw new Error('Proxy must include host and port');
    }
    const username = decodeURIComponent(u.username || '');
    const password = decodeURIComponent(u.password || '');
    return {
      proxyUrl: `${scheme}://${u.hostname}:${u.port}`,
      username,
      password
    };
  } catch (err) {
    throw new Error(`Proxy không hợp lệ "${s}": ${err.message}`);
  }
}

export function normalizeDoiNguyenLieu(list) {
  const rawArr = Array.isArray(list)
    ? list
    : String(list || '').split(/[,;\r\n]+/);
  const normKey = (s) => String(s || '')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ');

  const seen = new Set();
  const out = [];

  for (const entry of rawArr) {
    const label = String(entry || '').trim();
    if (!label || label === '*' || label === '__ALL_OTHERS__') continue;
    const rawKey = normKey(label);
    const key = rawKey === 'tieu hong bao' ? 'hong bao' : rawKey;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(rawKey === 'tieu hong bao' ? 'Hồng Bao' : label);
  }
  return out;
}

export function normalizeAccount(raw = {}, existing = null) {
  const role = String(raw.role || existing?.role || 'CLONE').toUpperCase() === 'MAIN' ? 'MAIN' : 'CLONE';
  const baseAuto = existing?.autoConfig || defaultAutoConfig(role);
  const baseTransfer = existing?.transferConfig || defaultTransferConfig();
  const mergedAuto = { ...baseAuto, ...(raw.autoConfig || {}) };
  delete mergedAuto._fromInGameSync;
  delete mergedAuto._forcePushTgd;
  mergedAuto.autoClaimMail = mergedAuto.autoClaimMail !== false;
  const mergedTransfer = { ...baseTransfer, ...(raw.transferConfig || {}) };
  mergedTransfer.routeMode = mergedTransfer.routeMode === 'PROXY_CAPTAIN' ? 'PROXY_CAPTAIN' : 'DIRECT_MAIN';
  mergedTransfer.captainAutoForward = Boolean(mergedTransfer.captainAutoForward);
  mergedTransfer.humanizeTransfer = mergedTransfer.humanizeTransfer !== false;
  mergedAuto.theGiaoDichPendingPush = Boolean(mergedAuto.theGiaoDichPendingPush);
  mergedAuto.thapAfterMode = normalizeTowerMode(mergedAuto.thapAfterMode, 'AUTO');
  mergedAuto.doiNguyenLieu = normalizeDoiNguyenLieu(mergedAuto.doiNguyenLieu);
  mergedAuto.lienDau = Boolean(mergedAuto.lienDau);
  mergedAuto.lienDauMua = Math.max(0, Math.min(20, Math.floor(Number(mergedAuto.lienDauMua) || 0)));
  mergedAuto.uyThacWhenOut = Boolean(mergedAuto.uyThacWhenOut);
  mergedAuto.treoMayToiManHinh = mergedAuto.treoMayToiManHinh !== false;
  mergedAuto.autoApplyGamePrefs = mergedAuto.autoApplyGamePrefs !== false;
  mergedAuto.autoSellJunk = false;
  mergedAuto.autoSellTown = false;
  mergedAuto.sellSharedGoldSets = normalizeSellSharedGoldSets(mergedAuto.sellSharedGoldSets);
  mergedAuto.autoExchangeGoldSets = mergedAuto.autoExchangeGoldSets !== false;
  mergedAuto.exchangeGoldSets = normalizeExchangeGoldSets(
    raw.autoConfig && Object.prototype.hasOwnProperty.call(raw.autoConfig, 'exchangeGoldSets')
      ? mergedAuto.exchangeGoldSets
      : undefined,
    true
  );
  mergedAuto.useQtyLdt = Math.max(0, Math.min(100, Math.floor(Number(mergedAuto.useQtyLdt) || 0)));
  mergedAuto.buyQtyLdt = Math.max(0, Math.min(100, Math.floor(Number(mergedAuto.buyQtyLdt ?? 1) || 0)));
  mergedAuto.autoFinishStuckDt = Boolean(mergedAuto.autoFinishStuckDt);
  mergedAuto.daTauScheduleEnabled = Boolean(mergedAuto.daTauScheduleEnabled);
  const dtTimeStr = String(mergedAuto.daTauScheduleTime || '08:00').trim();
  mergedAuto.daTauScheduleTime = /^([01]\d|2[0-3]):([0-5]\d)$/.test(dtTimeStr) ? dtTimeStr : '08:00';
  if (mergedAuto.daTauScheduleEnabled) {
    mergedAuto.doQuestHelper = false;
    mergedAuto.dt = false;
  }
  const wasSmartMap = Boolean(mergedAuto.farmSmartMap || mergedAuto.farmMap === '__SMART__');
  mergedAuto.farmSmartMap = false;
  mergedAuto.farmBenchmark = false;
  if (wasSmartMap) {
    mergedAuto.farmAutoByLevel = true;
    mergedAuto.farmMap = '__AUTO__';
  } else if (mergedAuto.farmAutoByLevel === undefined) {
    mergedAuto.farmAutoByLevel = true;
  }
  mergedAuto.towerAntiStuck = mergedAuto.towerAntiStuck !== false;
  mergedAuto.towerStuckCooldownMin = Math.max(2, Math.min(180, Math.floor(Number(mergedAuto.towerStuckCooldownMin) || 10)));
  mergedAuto.towerDailyLimit = mergedAuto.towerDailyLimit === undefined
    ? 500
    : Math.max(0, Math.min(50000, Math.floor(Number(mergedAuto.towerDailyLimit) || 0)));
  mergedAuto.towerAfterLimitMode = mergedAuto.towerAfterLimitMode === 'keep' ? 'keep' : 'farm';
  mergedAuto.autoTowerEase = Boolean(mergedAuto.autoTowerEase);
  const rawAutoCfg = (raw.autoConfig && typeof raw.autoConfig === 'object') ? raw.autoConfig : {};
  const explicitFarmSwitch = rawAutoCfg.afterDailyMode === 'farm' && rawAutoCfg.thap !== true;
  const wantTowerMode = !explicitFarmSwitch && (
    rawAutoCfg.afterDailyMode === 'tower' ||
    mergedAuto.afterDailyMode === 'tower' ||
    mergedAuto.thap === true
  );
  mergedAuto.afterDailyMode = wantTowerMode ? 'tower' : 'farm';
  mergedAuto.thap = wantTowerMode;
  mergedAuto.afterDailyFarm = !wantTowerMode;
  mergedAuto.sellSharedGoldSets = [];
  mergedAuto.evDongSonEnabled = Boolean(mergedAuto.evDongSonEnabled);
  mergedAuto.evDongSonMaxBoxes = Math.max(1, Math.min(8, Math.floor(Number(mergedAuto.evDongSonMaxBoxes) || 8)));
  mergedAuto.satDailyLimit = Number(mergedAuto.satDailyLimit) === 40 ? 40 : 20;
  mergedAuto.evGhAutoPlant = Boolean(mergedAuto.evGhAutoPlant);
  mergedAuto.tkcEnabled = Boolean(mergedAuto.tkcEnabled);
  mergedAuto.tkcAutoEnter = mergedAuto.tkcAutoEnter !== false;
  mergedAuto.tkcAutoBuy = Boolean(mergedAuto.tkcAutoBuy);
  mergedAuto.tkcMaxTicketsPerDay = Math.max(1, Math.min(10, Math.floor(Number(mergedAuto.tkcMaxTicketsPerDay) || 1)));
  mergedAuto.tkcMinKnbKeep = Math.max(0, Math.min(1000000, Math.floor(Number(mergedAuto.tkcMinKnbKeep) ?? 500)));
  mergedAuto.tkcStopAfterWeekGoal = Boolean(mergedAuto.tkcStopAfterWeekGoal);
  mergedAuto.preferredServer = String(mergedAuto.preferredServer || '').trim();
  const normSect = normalizeSectInfo({
    sectShort: raw.sectShort ?? existing?.sectShort ?? '',
    sectName: raw.sectName ?? existing?.sectName ?? '',
    mainSkill: raw.mainSkill ?? existing?.mainSkill ?? ''
  });
  return {
    id: String(raw.id || existing?.id || crypto.randomUUID()),
    username: String(raw.username ?? existing?.username ?? '').trim(),
    password: String(raw.password ?? existing?.password ?? ''),
    charName: String(raw.charName ?? existing?.charName ?? '').trim(),
    sectShort: normSect.sectShort,
    sectName: normSect.sectName,
    mainSkill: normSect.mainSkill,
    role,
    mainAccountId: String(raw.mainAccountId ?? existing?.mainAccountId ?? '').trim(),
    proxyGroupId: String(raw.proxyGroupId ?? existing?.proxyGroupId ?? 'direct').trim() || 'direct',
    shiftGroup: Number.isFinite(Number(raw.shiftGroup ?? existing?.shiftGroup))
      ? Math.max(0, Math.floor(Number(raw.shiftGroup ?? existing?.shiftGroup)))
      : 0, // 0 = auto balance <=8 per IP
    keepRunningAfterDaily: raw.keepRunningAfterDaily !== undefined
      ? Boolean(raw.keepRunningAfterDaily)
      : Boolean(existing?.keepRunningAfterDaily || false),
    enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : (existing?.enabled ?? true),
    notes: String(raw.notes ?? existing?.notes ?? '').trim(),
    autoConfig: mergedAuto,
    transferConfig: mergedTransfer,
    stats: {
      totalGoldSent: Number(raw.stats?.totalGoldSent ?? existing?.stats?.totalGoldSent ?? 0),
      totalKnbSent: Number(raw.stats?.totalKnbSent ?? existing?.stats?.totalKnbSent ?? 0),
      totalItemsSent: Number(raw.stats?.totalItemsSent ?? existing?.stats?.totalItemsSent ?? 0),
      totalTransfers: Number(raw.stats?.totalTransfers ?? existing?.stats?.totalTransfers ?? 0),
      lastTransferAt: raw.stats?.lastTransferAt ?? existing?.stats?.lastTransferAt ?? null,
      dailyDate: String(raw.stats?.dailyDate ?? existing?.stats?.dailyDate ?? ''),
      knbSentToday: Math.max(0, Number(raw.stats?.knbSentToday ?? existing?.stats?.knbSentToday ?? 0)),
      itemsSentToday: Math.max(0, Number(raw.stats?.itemsSentToday ?? existing?.stats?.itemsSentToday ?? 0)),
      transfersToday: Math.max(0, Number(raw.stats?.transfersToday ?? existing?.stats?.transfersToday ?? 0)),
      runDate: String(raw.stats?.runDate ?? existing?.stats?.runDate ?? ''),
      runSecondsToday: Math.max(0, Number(raw.stats?.runSecondsToday ?? existing?.stats?.runSecondsToday ?? 0) || 0),
      totalRunSeconds: Math.max(0, Number(raw.stats?.totalRunSeconds ?? existing?.stats?.totalRunSeconds ?? 0) || 0)
    },
    dailyProgress: {
      farmDoneDate: String(raw.dailyProgress?.farmDoneDate ?? existing?.dailyProgress?.farmDoneDate ?? ''),
      towerDoneDate: String(raw.dailyProgress?.towerDoneDate ?? existing?.dailyProgress?.towerDoneDate ?? ''),
      towerSpeedFpm: Math.max(0, Number(raw.dailyProgress?.towerSpeedFpm ?? existing?.dailyProgress?.towerSpeedFpm ?? 0) || 0),
      towerSpeedDate: String(raw.dailyProgress?.towerSpeedDate ?? existing?.dailyProgress?.towerSpeedDate ?? ''),
      towerFirstMeasureAt: Math.max(0, Number(raw.dailyProgress?.towerFirstMeasureAt ?? existing?.dailyProgress?.towerFirstMeasureAt ?? 0) || 0),
      towerSpeedSamples: Math.max(0, Math.floor(Number(raw.dailyProgress?.towerSpeedSamples ?? existing?.dailyProgress?.towerSpeedSamples ?? 0) || 0)),
      towerFloorToday: Math.max(0, Math.floor(Number(raw.dailyProgress?.towerFloorToday ?? existing?.dailyProgress?.towerFloorToday ?? 0) || 0)),
      towerFloorDate: String(raw.dailyProgress?.towerFloorDate ?? existing?.dailyProgress?.towerFloorDate ?? ''),
      towerStartFloorToday: Number.isFinite(Number(raw.dailyProgress?.towerStartFloorToday ?? existing?.dailyProgress?.towerStartFloorToday))
        ? Math.floor(Number(raw.dailyProgress?.towerStartFloorToday ?? existing?.dailyProgress?.towerStartFloorToday))
        : -1,
      towerAbsFloor: Math.max(0, Math.floor(Number(raw.dailyProgress?.towerAbsFloor ?? existing?.dailyProgress?.towerAbsFloor ?? 0) || 0)),
      towerServerCappedDate: String(raw.dailyProgress?.towerServerCappedDate ?? existing?.dailyProgress?.towerServerCappedDate ?? ''),
      towerServerCapCount: Math.max(0, Math.floor(Number(raw.dailyProgress?.towerServerCapCount ?? existing?.dailyProgress?.towerServerCapCount ?? 0) || 0)),
      lastUyThacAt: Math.max(0, Number(raw.dailyProgress?.lastUyThacAt ?? existing?.dailyProgress?.lastUyThacAt ?? 0) || 0),
      bossAvgSec: Math.max(0, Number(raw.dailyProgress?.bossAvgSec ?? existing?.dailyProgress?.bossAvgSec ?? 0) || 0),
      bossLastSec: Math.max(0, Number(raw.dailyProgress?.bossLastSec ?? existing?.dailyProgress?.bossLastSec ?? 0) || 0),
      bossSamples: Math.max(0, Math.floor(Number(raw.dailyProgress?.bossSamples ?? existing?.dailyProgress?.bossSamples ?? 0) || 0)),
      tgdUntilMs: Math.max(0, Number(raw.dailyProgress?.tgdUntilMs ?? existing?.dailyProgress?.tgdUntilMs ?? 0) || 0),
      tgdSmartState: String(raw.dailyProgress?.tgdSmartState ?? existing?.dailyProgress?.tgdSmartState ?? ''),
      tgdSmartNote: String(raw.dailyProgress?.tgdSmartNote ?? existing?.dailyProgress?.tgdSmartNote ?? ''),
      tgdDeferredUntilMs: Math.max(0, Number(raw.dailyProgress?.tgdDeferredUntilMs ?? existing?.dailyProgress?.tgdDeferredUntilMs ?? 0) || 0),
      bossHkSlotsDone: Array.isArray(raw.dailyProgress?.bossHkSlotsDone)
        ? raw.dailyProgress.bossHkSlotsDone.map(String)
        : (Array.isArray(existing?.dailyProgress?.bossHkSlotsDone) ? [...existing.dailyProgress.bossHkSlotsDone] : []),
      bossHkKillsDate: String(raw.dailyProgress?.bossHkKillsDate ?? existing?.dailyProgress?.bossHkKillsDate ?? ''),
      bossHkKillsToday: Math.max(0, Number(raw.dailyProgress?.bossHkKillsToday ?? existing?.dailyProgress?.bossHkKillsToday ?? 0)),
      lbstBossHkDate: String(raw.dailyProgress?.lbstBossHkDate ?? existing?.dailyProgress?.lbstBossHkDate ?? ''),
      lbstBossHkKillsToday: Math.max(0, Number(raw.dailyProgress?.lbstBossHkKillsToday ?? existing?.dailyProgress?.lbstBossHkKillsToday ?? 0)),
      bossHkMissReasons: (raw.dailyProgress?.bossHkMissReasons && typeof raw.dailyProgress.bossHkMissReasons === 'object' && !Array.isArray(raw.dailyProgress.bossHkMissReasons))
        ? { ...raw.dailyProgress.bossHkMissReasons }
        : ((existing?.dailyProgress?.bossHkMissReasons && typeof existing.dailyProgress.bossHkMissReasons === 'object' && !Array.isArray(existing.dailyProgress.bossHkMissReasons))
          ? { ...existing.dailyProgress.bossHkMissReasons }
          : {})
    }
  };
}

function parseKeepRunningFlag(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s) return null;
  if (['1', 'true', 'yes', 'y', 'keep', 'giu', 'on'].includes(s)) return true;
  if (['0', 'false', 'no', 'n', 'off', 'khong'].includes(s)) return false;
  return null;
}

/**
 * Bulk import parser:
 * Supported JSON array/{ accounts } OR delimited lines (separated by | or , or ; or tab):
 *   username|password
 *   username|password|role
 *   username|password|role|proxyGroupId
 *   username|password|role|proxyGroupId|charName
 *   username|password|role|proxyGroupId|charName|keepRunning(1/0)
 */
export function parseBulkAccounts(text, defaults = {}) {
  const rawStr = String(text || '').trim();
  if (!rawStr) return [];
  const out = [];
  if (rawStr.startsWith('[') || rawStr.startsWith('{')) {
    try {
      const parsedJson = JSON.parse(rawStr);
      const arr = Array.isArray(parsedJson)
        ? parsedJson
        : (Array.isArray(parsedJson?.accounts) ? parsedJson.accounts : null);
      if (arr) {
        for (const item of arr) {
          if (!item || typeof item !== 'object') continue;
          const username = String(item.username || '').trim();
          const password = String(item.password || '').trim();
          if (!username || !password) continue;
          const roleRaw = String(item.role || defaults.role || 'CLONE').trim().toUpperCase();
          const role = roleRaw === 'MAIN' ? 'MAIN' : 'CLONE';
          const proxyGroupId = String(item.proxyGroupId || defaults.proxyGroupId || 'direct').trim() || 'direct';
          const charName = String(item.charName || '').trim();
          const hasKeep = item.keepRunningAfterDaily !== undefined || item.keepRunning !== undefined;
          const keepFlag = item.keepRunningAfterDaily !== undefined
            ? Boolean(item.keepRunningAfterDaily)
            : Boolean(item.keepRunning);
          const acc = normalizeAccount({
            username,
            password,
            role,
            proxyGroupId,
            charName,
            keepRunningAfterDaily: keepFlag,
            mainAccountId: item.mainAccountId || defaults.mainAccountId || ''
          });
          Object.defineProperty(acc, '_hasKeepRunningFlag', { value: hasKeep, enumerable: false });
          out.push(acc);
        }
        return out;
      }
    } catch {}
  }

  const lines = rawStr.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    const parts = line.includes('|')
      ? line.split('|')
      : line.includes('\t')
        ? line.split('\t')
        : line.includes(';')
          ? line.split(';')
          : line.includes(',')
            ? line.split(',')
            : line.split(':');
    const username = (parts[0] || '').trim();
    const password = (parts[1] || '').trim();
    if (!username || !password) continue;
    const roleRaw = (parts[2] || defaults.role || 'CLONE').trim().toUpperCase();
    const role = roleRaw === 'MAIN' ? 'MAIN' : 'CLONE';
    const proxyGroupId = (parts[3] || defaults.proxyGroupId || 'direct').trim() || 'direct';
    const charName = (parts[4] || '').trim();
    const keepParsed = parseKeepRunningFlag(parts[5]);
    const hasKeep = keepParsed !== null;
    const acc = normalizeAccount({
      username,
      password,
      role,
      proxyGroupId,
      charName,
      keepRunningAfterDaily: keepParsed === true,
      mainAccountId: defaults.mainAccountId || ''
    });
    Object.defineProperty(acc, '_hasKeepRunningFlag', { value: hasKeep, enumerable: false });
    out.push(acc);
  }
  return out;
}

export class ConfigStore {
  constructor(dataDir) {
    this.dataDir = path.resolve(dataDir);
    this.dbPath = path.join(this.dataDir, 'db.json');
    this.sessionsDir = path.join(this.dataDir, 'sessions');
    this.profilesDir = path.join(this.dataDir, 'profiles');
    this.secretBox = null;
    this.data = {
      version: 1,
      lastStatsVnDate: this._currentVnDate(),
      settings: defaultSettings(),
      proxyGroups: [defaultDirectProxyGroup()],
      accounts: [],
      rareLootHistory: [],
      vuotAiHistory: [],
      knbLedger: { vnDate: this._currentVnDate(), byAccount: {} }
    };
  }

  ensureDirs() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.sessionsDir, { recursive: true });
    fs.mkdirSync(this.profilesDir, { recursive: true });
  }

  _getSecretBox() {
    if (!this.secretBox) {
      this.secretBox = createSecretBox(this.dataDir);
    }
    return this.secretBox;
  }

  load() {
    this.ensureDirs();
    const box = this._getSecretBox();
    if (!fs.existsSync(this.dbPath)) {
      this.save();
      return this.data;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.dbPath, 'utf8'));
      const settings = { ...defaultSettings(), ...(parsed.settings || {}) };
      settings.vuotAi = normalizeVuotAiSettings(parsed.settings?.vuotAi);
      const groups = Array.isArray(parsed.proxyGroups) ? parsed.proxyGroups : [];
      const hasDirect = groups.some((g) => g.id === 'direct');
      const proxyGroups = hasDirect ? groups : [defaultDirectProxyGroup(), ...groups];
      let migrated = false;
      if (Number(settings.port) === 8787) {
        settings.port = 8797;
        migrated = true;
      }
      if (!parsed.settings || !parsed.settings.autoWarpOptInMigrated) {
        settings.autoWarpEnabled = false;
        settings.autoWarpOptInMigrated = true;
        migrated = true;
      }
      if (!parsed.settings || !parsed.settings.edgeDefaultMigratedV1011) {
        settings.preferHeadlessShell = false;
        settings.edgeDefaultMigratedV1011 = true;
        migrated = true;
      }
      const needTower2000Migrate = !parsed.settings || !parsed.settings.towerDailyLimit2000Migrated;
      if (needTower2000Migrate) {
        settings.towerDailyLimit2000Migrated = true;
        migrated = true;
      }
      const needTower500Rev2Migrate = !parsed.settings || !parsed.settings.towerDailyLimit500Rev2Migrated;
      if (needTower500Rev2Migrate) {
        settings.towerDailyLimit500Rev2Migrated = true;
        migrated = true;
      }
      const accounts = Array.isArray(parsed.accounts)
        ? parsed.accounts.map((a) => {
          const rawPwd = String(a?.password || '');
          const decPwd = box.decrypt(rawPwd);
          if (rawPwd && !isEncryptedSecret(rawPwd)) migrated = true;
          const norm = normalizeAccount({ ...a, password: decPwd });
          if (needTower2000Migrate && norm.autoConfig?.towerDailyLimit === 500) {
            norm.autoConfig.towerDailyLimit = 2000;
            migrated = true;
          }
          if (needTower500Rev2Migrate && norm.autoConfig?.towerDailyLimit === 2000) {
            norm.autoConfig.towerDailyLimit = 500;
            migrated = true;
          }
          if (isLegacyDefaultTransferCategories(norm.transferConfig?.categories)) {
            norm.transferConfig.categories = ['dophotim'];
            migrated = true;
          }
          return norm;
        })
        : [];
      if (!settings.deviceIdSeed || !/^[a-zA-Z0-9-]{8,64}$/.test(settings.deviceIdSeed)) {
        settings.deviceIdSeed = 'pc-' + crypto.randomBytes(12).toString('hex');
        migrated = true;
      }
      this.data = {
        version: 1,
        lastStatsVnDate: String(parsed.lastStatsVnDate || this._currentVnDate()),
        settings,
        proxyGroups: proxyGroups.map((g) => {
          const rawPwd = String(g?.password || '');
          const decPwd = box.decrypt(rawPwd);
          if (rawPwd && !isEncryptedSecret(rawPwd)) migrated = true;
          let wgConfig = g.wgConfig || null;
          if (typeof wgConfig === 'string' && wgConfig) {
            if (!isEncryptedSecret(wgConfig)) migrated = true;
            const decWg = box.decrypt(wgConfig);
            try { wgConfig = decWg ? JSON.parse(decWg) : null; } catch { wgConfig = null; }
          } else if (wgConfig && typeof wgConfig === 'object') {
            migrated = true;
          }
          return {
            ...defaultDirectProxyGroup(),
            ...g,
            password: decPwd,
            type: g.type || (g.id === 'direct' ? 'direct' : 'proxy'),
            autoPool: g.type === 'wireguard' ? (g.autoPool !== false) : Boolean(g.autoPool),
            captainAccountId: String(g.captainAccountId || '').trim(),
            wgConfig,
            maxOnline: Math.max(1, Math.min(MAX_ACCOUNTS_PER_IP, Number(g.maxOnline || MAX_ACCOUNTS_PER_IP)))
          };
        }),
        accounts,
        rareLootHistory: Array.isArray(parsed.rareLootHistory) ? parsed.rareLootHistory.slice(0, 120) : [],
        vuotAiHistory: Array.isArray(parsed.vuotAiHistory) ? parsed.vuotAiHistory.slice(0, 30) : [],
        knbLedger: (parsed.knbLedger && typeof parsed.knbLedger === 'object' && parsed.knbLedger.byAccount && typeof parsed.knbLedger.byAccount === 'object')
          ? { vnDate: String(parsed.knbLedger.vnDate || this._currentVnDate()), byAccount: parsed.knbLedger.byAccount }
          : { vnDate: this._currentVnDate(), byAccount: {} }
      };
      if (migrated) this.save();
    } catch {
      this.save();
    }
    return this.data;
  }

  save() {
    this.ensureDirs();
    const box = this._getSecretBox();
    const diskData = {
      ...this.data,
      proxyGroups: (this.data.proxyGroups || []).map((g) => ({
        ...g,
        password: g.password ? box.encrypt(g.password) : '',
        wgConfig: g.wgConfig ? box.encrypt(typeof g.wgConfig === 'string' ? g.wgConfig : JSON.stringify(g.wgConfig)) : null
      })),
      accounts: (this.data.accounts || []).map((a) => ({
        ...a,
        password: a.password ? box.encrypt(a.password) : ''
      }))
    };
    const tmp = `${this.dbPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(diskData, null, 2), 'utf8');
    fs.renameSync(tmp, this.dbPath);
  }

  getSettings() {
    return this.data.settings;
  }

  updateSettings(patch = {}) {
    const cur = this.data.settings;
    const next = { ...cur, ...patch };
    next.port = Math.max(1024, Math.min(65535, Number(next.port) || 8797));
    next.maxAccountsPerIp = Math.max(1, Math.min(MAX_ACCOUNTS_PER_IP, Number(next.maxAccountsPerIp) || MAX_ACCOUNTS_PER_IP));
    next.fpsHeadlessMs = Math.max(50, Math.min(500, Number(next.fpsHeadlessMs) || 115));
    next.staggerLoginMs = Math.max(1000, Math.min(30000, Number(next.staggerLoginMs) || 4500));
    next.softReloadMinutes = Math.max(30, Math.min(1440, Number(next.softReloadMinutes) || 120));
    next.stallWatchdogMinutes = Math.max(3, Math.min(60, Math.floor(Number(next.stallWatchdogMinutes) || 10)));
    next.goldRebalanceEnabled = Boolean(next.goldRebalanceEnabled);
    next.goldSetShareEnabled = Boolean(next.goldSetShareEnabled);
    next.horseShareEnabled = Boolean(next.horseShareEnabled);
    next.horseAutoOpenChests = Boolean(next.horseAutoOpenChests);
    next.horseAutoSellExcess = Boolean(next.horseAutoSellExcess);
    next.goldMinKeepVan = Math.max(1000, Math.min(500000, Math.floor(Number(next.goldMinKeepVan) || 12000)));
    next.goldTargetTopupVan = Math.max(next.goldMinKeepVan + 1000, Math.min(1000000, Math.floor(Number(next.goldTargetTopupVan) || 18000)));
    next.goldDonorReserveVan = Math.max(5000, Math.min(2000000, Math.floor(Number(next.goldDonorReserveVan) || 25000)));
    next.marketSellShardMinPrice = Math.max(1, Math.min(50000000, Math.floor(Number(next.marketSellShardMinPrice) || 2000)));
    next.marketSellShardExcludeGrps = Array.isArray(next.marketSellShardExcludeGrps)
      ? [...new Set(next.marketSellShardExcludeGrps.map((n) => Math.floor(Number(n) || 0)).filter((n) => n >= 1 && n <= 28))]
      : [];
    next.shiftDurationMinutes = Math.max(10, Math.min(720, Number(next.shiftDurationMinutes) || 90));
    next.lowRamMode = next.lowRamMode !== false;
    next.preferHeadlessShell = next.preferHeadlessShell === true;
    next.v8MaxHeapMb = Math.max(64, Math.min(512, Number(next.v8MaxHeapMb) || 128));
    next.tabHeapLimitMb = Math.max(80, Math.min(1024, Number(next.tabHeapLimitMb) || 140));
    next.tabPrivateLimitMb = Math.max(180, Math.min(2048, Number(next.tabPrivateLimitMb) || 350));
    next.smartScale8to16 = Boolean(next.smartScale8to16);
    next.autoScaleTabsWithWg = next.autoScaleTabsWithWg !== false;
    if (!next.deviceIdSeed || !/^[a-zA-Z0-9-]{8,64}$/.test(next.deviceIdSeed)) {
      next.deviceIdSeed = 'pc-' + crypto.randomBytes(12).toString('hex');
    }
    const maxTabsParsed = Number(next.maxConcurrentTabs);
    next.maxConcurrentTabs = Number.isFinite(maxTabsParsed)
      ? Math.max(0, Math.min(128, Math.floor(maxTabsParsed)))
      : 8;
    const rawMode = String(next.schedulerMode || '').trim();
    next.schedulerMode = ['FIXED_SHIFT', 'KEEP_ALL_RUNNING'].includes(rawMode)
      ? rawMode
      : 'DYNAMIC_QUEUE';
    next.mainYieldSlotWhenDone = next.mainYieldSlotWhenDone !== false;
    next.maxMinutesPerAccount = Math.max(15, Math.min(720, Number(next.maxMinutesPerAccount) || 120));
    next.bossHkSchedulerEnabled = next.bossHkSchedulerEnabled !== false;
    next.bossHkMode = ['AUTO', 'RELAY_WAVE', 'ALL_GROUPS_BURST'].includes(next.bossHkMode)
      ? next.bossHkMode
      : 'AUTO';
    next.bossHkPrepMinutes = Math.max(1, Math.min(10, Number(next.bossHkPrepMinutes) || 3));
    const maxFightParsed = Number(patch.bossHkMaxFightMinutes !== undefined ? patch.bossHkMaxFightMinutes : next.bossHkMaxFightMinutes);
    next.bossHkMaxFightMinutes = Number.isFinite(maxFightParsed) ? Math.max(0, Math.min(30, Math.floor(maxFightParsed))) : 0;
    next.bossHkBurstMaxTabs = Math.max(4, Math.min(128, Number(next.bossHkBurstMaxTabs) || 8));
    next.autoWarpEnabled = Boolean(next.autoWarpEnabled);
    next.autoWarpOptInMigrated = true;
    next.edgeDefaultMigratedV1011 = true;
    next.towerDailyLimit2000Migrated = true;
    next.towerDailyLimit500Rev2Migrated = true;
    next.humanMode = Boolean(next.humanMode);
    next.autoWarpMaxTunnels = Math.max(1, Math.min(MAX_WARP_TUNNELS, Math.floor(Number(next.autoWarpMaxTunnels) || 1)));
    next.githubRepo = String(next.githubRepo || 'binhdvk29-hub/ClonePC-DSTK').trim() || 'binhdvk29-hub/ClonePC-DSTK';
    next.githubBranch = String(next.githubBranch || 'main').trim() || 'main';
    next.vuotAi = normalizeVuotAiSettings(patch.vuotAi !== undefined ? patch.vuotAi : next.vuotAi, cur.vuotAi);
    this.data.settings = next;
    this.save();
    return next;
  }

  listProxyGroups() {
    return this.data.proxyGroups;
  }

  upsertProxyGroup(input) {
    const id = String(input.id || crypto.randomUUID()).trim();
    const isDirect = id === 'direct';
    const existing = this.data.proxyGroups.find((g) => g.id === id) || null;
    const maxOnline = Math.max(1, Math.min(MAX_ACCOUNTS_PER_IP, Number(input.maxOnline || existing?.maxOnline || MAX_ACCOUNTS_PER_IP)));
    const isWireGuard = !isDirect && (
      input.type === 'wireguard' ||
      Boolean(input.wgConfText && String(input.wgConfText).trim()) ||
      Boolean(input.wgConfig) ||
      (existing?.type === 'wireguard' && !input.rawProxy && !input.proxyUrl)
    );

    let record;
    if (isWireGuard) {
      let wgConfig = input.wgConfig || null;
      if (!wgConfig && input.wgConfText) {
        wgConfig = parseWireGuardConf(input.wgConfText);
      }
      if (!wgConfig && existing?.wgConfig) {
        wgConfig = existing.wgConfig;
      }
      if (!wgConfig) {
        throw new Error('Thiếu nội dung cấu hình WireGuard (.conf).');
      }
      const dupWg = this.data.proxyGroups.find((g) => (
        g.id !== id &&
        g.type === 'wireguard' &&
        g.wgConfig &&
        g.wgConfig.privateKey === wgConfig.privateKey &&
        g.wgConfig.endpointHost === wgConfig.endpointHost &&
        Number(g.wgConfig.endpointPort || 51820) === Number(wgConfig.endpointPort || 51820)
      ));
      if (dupWg) {
        throw new Error(`File WireGuard này đã được nạp trong nhóm "${dupWg.name}". Hãy dùng file .conf của tài khoản/server VPN khác.`);
      }
      const baseDefaultName = `WireGuard (${wgConfig.endpointHost})`;
      let resolvedName = String(input.name || existing?.name || '').trim();
      if (!resolvedName) {
        const wgSameHostCount = this.data.proxyGroups.filter((g) => g.type === 'wireguard' && g.id !== id).length;
        resolvedName = wgSameHostCount > 0 ? `${baseDefaultName} #${wgSameHostCount + 1}` : baseDefaultName;
      }
      record = {
        id,
        type: 'wireguard',
        name: resolvedName,
        proxyUrl: '',
        username: '',
        password: '',
        wgConfig,
        autoPool: input.autoPool !== undefined ? Boolean(input.autoPool) : (existing ? existing.autoPool !== false : true),
        captainAccountId: input.captainAccountId !== undefined ? String(input.captainAccountId || '').trim() : String(existing?.captainAccountId || '').trim(),
        maxOnline,
        notes: String(input.notes ?? existing?.notes ?? '').trim()
      };
    } else {
      const requestedScheme = String(input.scheme || input.protocol || '').toLowerCase().trim();
      const rawUrlInput = input.proxyUrl !== undefined ? input.proxyUrl : input.rawProxy;
      let parsed;
      if (isDirect) {
        parsed = { proxyUrl: '', username: '', password: '' };
      } else if (rawUrlInput === undefined && existing?.proxyUrl) {
        let nextUrl = existing.proxyUrl;
        if (['http', 'https', 'socks4', 'socks5'].includes(requestedScheme)) {
          nextUrl = nextUrl.replace(/^[a-z0-9]+:\/\//i, `${requestedScheme}://`);
        }
        parsed = {
          proxyUrl: nextUrl,
          username: existing.username || '',
          password: existing.password || ''
        };
      } else {
        parsed = parseProxyInput(rawUrlInput || '', requestedScheme || 'http');
        if (['http', 'https', 'socks4', 'socks5'].includes(requestedScheme) && !String(rawUrlInput || '').includes('://')) {
          parsed.proxyUrl = parsed.proxyUrl.replace(/^[a-z0-9]+:\/\//i, `${requestedScheme}://`);
        }
      }
      record = {
        id,
        type: isDirect ? 'direct' : 'proxy',
        name: String(input.name || existing?.name || (isDirect ? 'IP Gốc (Mạng nhà)' : parsed.proxyUrl || id)).trim(),
        proxyUrl: parsed.proxyUrl,
        username: input.username !== undefined ? String(input.username).trim() : parsed.username,
        password: input.password !== undefined ? String(input.password) : parsed.password,
        autoPool: isDirect ? false : (input.autoPool !== undefined ? Boolean(input.autoPool) : (existing ? Boolean(existing.autoPool) : true)),
        captainAccountId: input.captainAccountId !== undefined ? String(input.captainAccountId || '').trim() : String(existing?.captainAccountId || '').trim(),
        maxOnline,
        notes: String(input.notes ?? existing?.notes ?? '').trim()
      };
    }
    const idx = this.data.proxyGroups.findIndex((g) => g.id === id);
    if (idx >= 0) this.data.proxyGroups[idx] = record;
    else this.data.proxyGroups.push(record);
    this.save();
    return record;
  }

  deleteProxyGroup(id) {
    if (id === 'direct') throw new Error('Không thể xóa nhóm IP Gốc (direct)');
    this.data.proxyGroups = this.data.proxyGroups.filter((g) => g.id !== id);
    for (const acc of this.data.accounts) {
      if (acc.proxyGroupId === id) acc.proxyGroupId = 'direct';
    }
    this.save();
  }

  listAccounts() {
    return this.data.accounts;
  }

  getAccount(id) {
    return this.data.accounts.find((a) => a.id === id) || null;
  }

  _didEnableNewDailyActivity(prevAc = {}, nextAc = {}) {
    const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd').toLowerCase();
    for (const key of ['dt', 'pb', 'tbk', 'st', 'lienDau']) {
      if (!prevAc[key] && Boolean(nextAc[key])) return true;
    }
    if ((Number(nextAc.knbMua) || 0) > (Number(prevAc.knbMua) || 0)) return true;
    const prevEv = new Set(Array.isArray(prevAc.doiNguyenLieu) ? prevAc.doiNguyenLieu.map((x) => fold(x)) : []);
    const nextEv = Array.isArray(nextAc.doiNguyenLieu) ? nextAc.doiNguyenLieu.map((x) => fold(x)) : [];
    if (nextEv.some((k) => k && !prevEv.has(k))) return true;
    return false;
  }

  upsertAccount(input) {
    const existing = input.id ? this.getAccount(input.id) : null;
    const acc = normalizeAccount(input, existing);
    if (!acc.username) throw new Error('Thiếu tên đăng nhập');
    if (input.autoConfig && Object.prototype.hasOwnProperty.call(input.autoConfig, 'theGiaoDich')) {
      if (input.autoConfig._fromInGameSync) {
        acc.autoConfig.theGiaoDichPendingPush = false;
      } else if (existing) {
        if (Boolean(existing.autoConfig?.theGiaoDich) !== Boolean(acc.autoConfig.theGiaoDich)) {
          acc.autoConfig.theGiaoDichPendingPush = true;
        }
      } else if (acc.autoConfig.theGiaoDich) {
        acc.autoConfig.theGiaoDichPendingPush = true;
      }
    }
    if (existing) {
      if (existing.dailyProgress?.farmDoneDate && this._didEnableNewDailyActivity(existing.autoConfig, acc.autoConfig)) {
        acc.dailyProgress = { ...acc.dailyProgress, farmDoneDate: '' };
      }
      const idx = this.data.accounts.findIndex((a) => a.id === acc.id);
      this.data.accounts[idx] = acc;
    } else {
      const dup = this.data.accounts.find((a) => a.username.toLowerCase() === acc.username.toLowerCase());
      if (dup) throw new Error(`Tài khoản "${acc.username}" đã tồn tại`);
      this.data.accounts.push(acc);
    }
    this.save();
    return acc;
  }

  updateAccountSect(accountId, { sectShort = '', sectName = '', mainSkill = '' } = {}) {
    const acc = this.getAccount(accountId);
    if (!acc) return false;
    const norm = normalizeSectInfo({ sectShort, sectName, mainSkill });
    if (!norm.sectShort && !norm.sectName && !norm.mainSkill) return false;
    let changed = false;
    if (norm.sectShort && acc.sectShort !== norm.sectShort) { acc.sectShort = norm.sectShort; changed = true; }
    if (norm.sectName && acc.sectName !== norm.sectName) { acc.sectName = norm.sectName; changed = true; }
    if (norm.mainSkill && acc.mainSkill !== norm.mainSkill) { acc.mainSkill = norm.mainSkill; changed = true; }
    if (changed) this.save();
    return changed;
  }

  exportAccountsText() {
    const header = [
      '# Clone PC / Android DSTK - File luu danh sach tai khoan',
      '# Dinh dang: username|password|role(MAIN/CLONE)|proxyGroupId|charName|keepRunning(1/0)'
    ];
    const lines = this.data.accounts.map((acc) => [
      acc.username || '',
      acc.password || '',
      acc.role || 'CLONE',
      acc.proxyGroupId || 'direct',
      acc.charName || '',
      acc.keepRunningAfterDaily ? '1' : '0'
    ].join('|'));
    return header.concat(lines).join('\n') + '\n';
  }

  bulkImportAccounts(text, defaults = {}, options = {}) {
    const parsed = parseBulkAccounts(text, defaults);
    const updateExisting = Boolean(options?.updateExisting ?? defaults?.updateExisting);
    const added = [];
    const updated = [];
    const skipped = [];
    for (const acc of parsed) {
      const validProxyId = this.data.proxyGroups.some((g) => g.id === acc.proxyGroupId)
        ? acc.proxyGroupId
        : 'direct';
      acc.proxyGroupId = validProxyId;
      const idx = this.data.accounts.findIndex(
        (a) => a.username.toLowerCase() === acc.username.toLowerCase()
      );
      if (idx >= 0) {
        if (!updateExisting) {
          skipped.push(acc.username);
          continue;
        }
        const existing = this.data.accounts[idx];
        const nextAcc = {
          ...existing,
          password: (acc.password && acc.password !== '••••••') ? acc.password : existing.password,
          role: acc.role,
          proxyGroupId: validProxyId,
          charName: acc.charName || existing.charName || '',
          keepRunningAfterDaily: acc._hasKeepRunningFlag ? acc.keepRunningAfterDaily : Boolean(existing.keepRunningAfterDaily)
        };
        this.data.accounts[idx] = nextAcc;
        updated.push(nextAcc);
        continue;
      }
      this.data.accounts.push(acc);
      added.push(acc);
    }
    if (added.length > 0 || updated.length > 0) this.save();
    return { added, updated, skipped };
  }

  deleteAccount(id) {
    this.data.accounts = this.data.accounts.filter((a) => a.id !== id);
    for (const g of this.data.proxyGroups) {
      if (g.captainAccountId === id) g.captainAccountId = '';
    }
    const snap = this.sessionFilePath(id);
    if (fs.existsSync(snap)) {
      try { fs.unlinkSync(snap); } catch {}
    }
    this.save();
  }

  reorderAccounts({ orderedIds = null, accountId = '', direction = '', targetIndex = null, sortBy = '' } = {}) {
    const list = this.data.accounts;
    if (list.length <= 1) return list;
    let next = list;

    if (Array.isArray(orderedIds) && orderedIds.length > 0) {
      const byId = new Map(list.map((a) => [a.id, a]));
      const seen = new Set();
      const reordered = [];
      for (const id of orderedIds) {
        const key = String(id || '').trim();
        if (!key || seen.has(key) || !byId.has(key)) continue;
        seen.add(key);
        reordered.push(byId.get(key));
      }
      for (const acc of list) {
        if (!seen.has(acc.id)) reordered.push(acc);
      }
      next = reordered;
    } else if (sortBy) {
      const key = String(sortBy).trim().toLowerCase();
      next = list.map((acc, idx) => ({ acc, idx })).sort((a, b) => {
        if (key === 'role_keep') {
          const rank = (x) => (x.role === 'MAIN' ? 0 : (x.keepRunningAfterDaily ? 1 : 2));
          const rDiff = rank(a.acc) - rank(b.acc);
          return rDiff !== 0 ? rDiff : a.idx - b.idx;
        }
        if (key === 'username') {
          const uDiff = String(a.acc.username || '').localeCompare(String(b.acc.username || ''), 'en', { sensitivity: 'base' });
          return uDiff !== 0 ? uDiff : a.idx - b.idx;
        }
        if (key === 'proxy') {
          const pa = String(a.acc.proxyGroupId || 'direct');
          const pb = String(b.acc.proxyGroupId || 'direct');
          const pRankA = pa === 'direct' ? 0 : 1;
          const pRankB = pb === 'direct' ? 0 : 1;
          if (pRankA !== pRankB) return pRankA - pRankB;
          const pDiff = pa.localeCompare(pb);
          return pDiff !== 0 ? pDiff : a.idx - b.idx;
        }
        return a.idx - b.idx;
      }).map((x) => x.acc);
    } else if (accountId) {
      const idx = list.findIndex((a) => a.id === accountId);
      if (idx >= 0) {
        let toIdx = idx;
        if (targetIndex !== null && targetIndex !== undefined && Number.isFinite(Number(targetIndex))) {
          toIdx = Math.max(0, Math.min(list.length - 1, Math.floor(Number(targetIndex))));
        } else {
          const dir = String(direction || '').trim().toLowerCase();
          if (dir === 'up') toIdx = Math.max(0, idx - 1);
          else if (dir === 'down') toIdx = Math.min(list.length - 1, idx + 1);
          else if (dir === 'top') toIdx = 0;
          else if (dir === 'bottom') toIdx = list.length - 1;
        }
        if (toIdx !== idx) {
          next = [...list];
          const [item] = next.splice(idx, 1);
          next.splice(toIdx, 0, item);
        }
      }
    }

    const changed = next.length === list.length && next.some((a, i) => a.id !== list[i].id);
    if (changed) {
      this.data.accounts = next;
      this.save();
    }
    return this.data.accounts;
  }

  applyPresetToClones({ autoConfig, transferConfig, accountIds = null, scope = 'CLONE' }) {
    const applyAll = String(scope || 'CLONE').toUpperCase() === 'ALL';
    let count = 0;
    for (const acc of this.data.accounts) {
      const match = applyAll
        ? true
        : (Array.isArray(accountIds) && accountIds.length > 0
          ? accountIds.includes(acc.id)
          : acc.role === 'CLONE');
      if (!match) continue;
      if (autoConfig && typeof autoConfig === 'object') {
        const prevAc = acc.autoConfig || {};
        const merged = { ...prevAc, ...autoConfig };
        const hasTgd = Object.prototype.hasOwnProperty.call(autoConfig, 'theGiaoDich');
        const forcePushTgd = Boolean(autoConfig._forcePushTgd);
        delete merged._fromInGameSync;
        delete merged._forcePushTgd;
        merged.theGiaoDich = Boolean(merged.theGiaoDich);
        if (hasTgd && !autoConfig._fromInGameSync && (Boolean(prevAc.theGiaoDich) !== merged.theGiaoDich || forcePushTgd)) {
          merged.theGiaoDichPendingPush = true;
        } else {
          merged.theGiaoDichPendingPush = Boolean(merged.theGiaoDichPendingPush);
        }
        if (autoConfig.doiNguyenLieu !== undefined) {
          merged.doiNguyenLieu = normalizeDoiNguyenLieu(merged.doiNguyenLieu);
        }
        merged.lienDau = Boolean(merged.lienDau);
        merged.lienDauMua = Math.max(0, Math.min(20, Math.floor(Number(merged.lienDauMua) || 0)));
        if (autoConfig.towerDailyLimit !== undefined) {
          merged.towerDailyLimit = Math.max(0, Math.min(50000, Math.floor(Number(autoConfig.towerDailyLimit) || 0)));
        }
        if (autoConfig.towerAfterLimitMode !== undefined) {
          merged.towerAfterLimitMode = autoConfig.towerAfterLimitMode === 'keep' ? 'keep' : 'farm';
        }
        if (autoConfig.autoTowerEase !== undefined) {
          merged.autoTowerEase = Boolean(autoConfig.autoTowerEase);
        }
        merged.uyThacWhenOut = Boolean(merged.uyThacWhenOut);
        merged.treoMayToiManHinh = merged.treoMayToiManHinh !== false;
        merged.autoApplyGamePrefs = merged.autoApplyGamePrefs !== false;
        merged.autoSellJunk = merged.autoSellJunk !== false;
        if (autoConfig.sellSharedGoldSets !== undefined) {
          merged.sellSharedGoldSets = normalizeSellSharedGoldSets(autoConfig.sellSharedGoldSets);
        } else {
          merged.sellSharedGoldSets = normalizeSellSharedGoldSets(merged.sellSharedGoldSets);
        }
        if (autoConfig.autoExchangeGoldSets !== undefined) {
          merged.autoExchangeGoldSets = Boolean(autoConfig.autoExchangeGoldSets);
        } else {
          merged.autoExchangeGoldSets = merged.autoExchangeGoldSets !== false;
        }
        if (autoConfig.exchangeGoldSets !== undefined) {
          merged.exchangeGoldSets = normalizeExchangeGoldSets(autoConfig.exchangeGoldSets, false);
        } else {
          merged.exchangeGoldSets = normalizeExchangeGoldSets(merged.exchangeGoldSets, true);
        }
        merged.preferredServer = String(merged.preferredServer || '').trim();
        acc.autoConfig = merged;
        if (acc.dailyProgress?.farmDoneDate && this._didEnableNewDailyActivity(prevAc, merged)) {
          acc.dailyProgress.farmDoneDate = '';
        }
      }
      if (transferConfig && typeof transferConfig === 'object' && (!applyAll || acc.role === 'CLONE')) {
        acc.transferConfig = { ...acc.transferConfig, ...transferConfig };
      }
      count++;
    }
    if (count > 0) this.save();
    return count;
  }

  applyAutoToAllAccounts(autoConfig) {
    return this.applyPresetToClones({ autoConfig, scope: 'ALL' });
  }

  syncInGameAutoTgd(accId, enabled, { clearPendingPush = false } = {}) {
    const acc = this.getAccount(accId);
    if (!acc) return false;
    if (!acc.autoConfig || typeof acc.autoConfig !== 'object') {
      acc.autoConfig = defaultAutoConfig(acc.role);
    }
    const nextVal = Boolean(enabled);
    const changed = Boolean(acc.autoConfig.theGiaoDich) !== nextVal ||
      (clearPendingPush && Boolean(acc.autoConfig.theGiaoDichPendingPush));
    acc.autoConfig.theGiaoDich = nextVal;
    if (clearPendingPush) acc.autoConfig.theGiaoDichPendingPush = false;
    if (changed) this.save();
    return changed;
  }

  applyTransferCategoriesToAll(categories = ['dophotim']) {
    const nextCats = Array.isArray(categories)
      ? categories.map((c) => String(c || '').trim()).filter(Boolean)
      : ['dophotim'];
    let count = 0;
    for (const acc of this.data.accounts) {
      if (!acc.transferConfig || typeof acc.transferConfig !== 'object') {
        acc.transferConfig = defaultTransferConfig();
      }
      acc.transferConfig = { ...acc.transferConfig, categories: [...nextCats] };
      count++;
    }
    if (count > 0) this.save();
    return count;
  }

  _currentVnDate() {
    const v = new Date(Date.now() + 7 * 3600_000);
    return `${v.getUTCFullYear()}-${v.getUTCMonth() + 1}-${v.getUTCDate()}`;
  }

  _normalizeBossSlotId(slotId) {
    const raw = String(slotId || '').trim();
    const parts = raw.split('_');
    if (parts.length === 2) {
      const dateSegs = parts[0].split('-').map((n) => String(Number(n)));
      if (dateSegs.length === 3 && dateSegs.every((x) => x !== 'NaN')) {
        return `${dateSegs.join('-')}_${Number(parts[1])}`;
      }
    }
    return raw;
  }

  recordTransferStats(accId, { gold = 0, knb = 0, items = 0, vnDate = '' }) {
    const acc = this.getAccount(accId);
    if (!acc) return;
    const d = String(vnDate || this._currentVnDate());
    const knbAdd = Math.max(0, Number(knb) || 0);
    const itemsAdd = Math.max(0, Number(items) || 0);
    acc.stats.totalGoldSent += Math.max(0, Number(gold) || 0);
    acc.stats.totalKnbSent += knbAdd;
    acc.stats.totalItemsSent += itemsAdd;
    acc.stats.totalTransfers += 1;
    acc.stats.lastTransferAt = new Date().toISOString();
    if (acc.stats.dailyDate !== d) {
      acc.stats.dailyDate = d;
      acc.stats.knbSentToday = 0;
      acc.stats.itemsSentToday = 0;
      acc.stats.transfersToday = 0;
    }
    acc.stats.knbSentToday = (Number(acc.stats.knbSentToday) || 0) + knbAdd;
    acc.stats.itemsSentToday = (Number(acc.stats.itemsSentToday) || 0) + itemsAdd;
    acc.stats.transfersToday = (Number(acc.stats.transfersToday) || 0) + 1;
    this.save();
  }

  resetAllTransferStats() {
    let count = 0;
    for (const acc of this.data.accounts) {
      acc.stats = {
        totalGoldSent: 0,
        totalKnbSent: 0,
        totalItemsSent: 0,
        totalTransfers: 0,
        lastTransferAt: null,
        dailyDate: '',
        knbSentToday: 0,
        itemsSentToday: 0,
        transfersToday: 0,
        runDate: '',
        runSecondsToday: 0,
        totalRunSeconds: 0
      };
      count++;
    }
    this.save();
    return count;
  }

  _ensureDailyProgress(acc) {
    if (!acc.dailyProgress || typeof acc.dailyProgress !== 'object') {
      acc.dailyProgress = {
        farmDoneDate: '',
        towerDoneDate: '',
        towerSpeedFpm: 0,
        towerSpeedDate: '',
        towerFirstMeasureAt: 0,
        towerSpeedSamples: 0,
        towerFloorToday: 0,
        towerFloorDate: '',
        towerStartFloorToday: -1,
        towerAbsFloor: 0,
        towerServerCappedDate: '',
        towerServerCapCount: 0,
        lastUyThacAt: 0,
        bossHkSlotsDone: [],
        bossHkKillsDate: '',
        bossHkKillsToday: 0,
        lbstBossHkDate: '',
        lbstBossHkKillsToday: 0,
        bossHkMissReasons: {}
      };
    }
    if (!acc.dailyProgress.bossHkMissReasons || typeof acc.dailyProgress.bossHkMissReasons !== 'object') {
      acc.dailyProgress.bossHkMissReasons = {};
    }
    return acc.dailyProgress;
  }

  updateAccountDailyProgress(accId, patch = {}) {
    const acc = this.getAccount(accId);
    if (!acc || !patch || typeof patch !== 'object') return false;
    const dp = this._ensureDailyProgress(acc);
    let changed = false;
    for (const [k, v] of Object.entries(patch)) {
      if (v !== undefined && dp[k] !== v) {
        dp[k] = v;
        changed = true;
      }
    }
    if (changed) this.save();
    return changed;
  }

  markAccountFarmDone(accId, vnDate) {
    const acc = this.getAccount(accId);
    if (!acc) return false;
    const dp = this._ensureDailyProgress(acc);
    const d = String(vnDate || '');
    if (dp.farmDoneDate === d) return true;
    dp.farmDoneDate = d;
    this.save();
    return true;
  }

  clearAccountFarmDone(accId) {
    const acc = this.getAccount(accId);
    if (!acc) return false;
    const dp = this._ensureDailyProgress(acc);
    if (!dp.farmDoneDate) return false;
    dp.farmDoneDate = '';
    this.save();
    return true;
  }

  markAccountTowerDone(accId, vnDate) {
    const acc = this.getAccount(accId);
    if (!acc) return false;
    const dp = this._ensureDailyProgress(acc);
    const d = String(vnDate || '');
    let changed = false;
    if (dp.towerDoneDate !== d) {
      dp.towerDoneDate = d;
      changed = true;
    }
    if (acc.autoConfig?.thapNeDon && dp.farmDoneDate !== d) {
      dp.farmDoneDate = d;
      changed = true;
    }
    if (changed) this.save();
    return true;
  }

  clearAccountTowerDone(accId, { floorToday = null, absFloor = null } = {}) {
    const acc = this.getAccount(accId);
    if (!acc) return false;
    const dp = this._ensureDailyProgress(acc);
    let changed = false;
    if (dp.towerDoneDate) {
      dp.towerDoneDate = '';
      changed = true;
    }
    if (dp.towerServerCappedDate) {
      dp.towerServerCappedDate = '';
      changed = true;
    }
    if (dp.towerServerCapCount) {
      dp.towerServerCapCount = 0;
      changed = true;
    }
    if (acc.autoConfig?.thapNeDon && dp.farmDoneDate) {
      dp.farmDoneDate = '';
      changed = true;
    }
    if (typeof floorToday === 'number' && Number.isFinite(floorToday) && floorToday >= 0) {
      const nextFloor = Math.floor(floorToday);
      if (dp.towerFloorToday !== nextFloor) {
        dp.towerFloorToday = nextFloor;
        changed = true;
      }
    }
    if (typeof absFloor === 'number' && Number.isFinite(absFloor) && absFloor > 0) {
      const nextAbs = Math.floor(absFloor);
      if (dp.towerAbsFloor !== nextAbs) {
        dp.towerAbsFloor = nextAbs;
        changed = true;
      }
    }
    if (changed) this.save();
    return changed;
  }

  markAccountUyThac(accId, ts = Date.now()) {
    const acc = this.getAccount(accId);
    if (!acc) return false;
    const dp = this._ensureDailyProgress(acc);
    dp.lastUyThacAt = Math.max(0, Math.floor(Number(ts) || Date.now()));
    this.save();
    return true;
  }

  updateAccountTowerMetrics(accId, { speedFpm = null, speedDate = '', floorToday = null, absFloor = null, startFloorToday = null, floorDate = '', serverCappedDate = '', serverCapCount = null, nowMs = Date.now() } = {}) {
    const acc = this.getAccount(accId);
    if (!acc) return false;
    const dp = this._ensureDailyProgress(acc);
    let changed = false;
    if (typeof speedFpm === 'number' && Number.isFinite(speedFpm) && speedFpm >= 0) {
      const clean = Math.min(120, Math.round(speedFpm * 100) / 100);
      const prev = Number(dp.towerSpeedFpm || 0);
      if (clean > 0) {
        if (!dp.towerFirstMeasureAt) {
          dp.towerFirstMeasureAt = nowMs;
          changed = true;
        }
        dp.towerSpeedSamples = (Number(dp.towerSpeedSamples) || 0) + 1;
        changed = true;
        const smoothed = prev > 0
          ? Math.round((0.65 * prev + 0.35 * clean) * 100) / 100
          : clean;
        if (dp.towerSpeedFpm !== smoothed) {
          dp.towerSpeedFpm = smoothed;
          changed = true;
        }
      }
      if (speedDate && dp.towerSpeedDate !== String(speedDate)) {
        dp.towerSpeedDate = String(speedDate);
        changed = true;
      }
    }
    if (typeof floorToday === 'number' && Number.isFinite(floorToday) && floorToday >= 0) {
      const nextFloor = Math.floor(floorToday);
      if (nextFloor !== dp.towerFloorToday) {
        dp.towerFloorToday = nextFloor;
        changed = true;
      }
    }
    if (floorDate && dp.towerFloorDate !== String(floorDate)) {
      dp.towerFloorDate = String(floorDate);
      changed = true;
    }
    if (typeof startFloorToday === 'number' && Number.isFinite(startFloorToday) && startFloorToday >= 0) {
      const nextStart = Math.floor(startFloorToday);
      if (nextStart !== dp.towerStartFloorToday) {
        dp.towerStartFloorToday = nextStart;
        changed = true;
      }
    }
    if (typeof absFloor === 'number' && Number.isFinite(absFloor) && absFloor > 0) {
      const nextAbs = Math.floor(absFloor);
      if (nextAbs !== dp.towerAbsFloor) {
        dp.towerAbsFloor = nextAbs;
        changed = true;
      }
    }
    if (serverCappedDate && dp.towerServerCappedDate !== String(serverCappedDate)) {
      dp.towerServerCappedDate = String(serverCappedDate);
      changed = true;
    }
    if (typeof serverCapCount === 'number' && Number.isFinite(serverCapCount) && serverCapCount > 0) {
      const nextCapCnt = Math.floor(serverCapCount);
      if (nextCapCnt !== dp.towerServerCapCount) {
        dp.towerServerCapCount = nextCapCnt;
        changed = true;
      }
    }
    if (changed) this.save();
    return changed;
  }

  markAccountBossSlotDone(accId, slotId, vnDate) {
    const acc = this.getAccount(accId);
    if (!acc || !slotId) return false;
    const dp = this._ensureDailyProgress(acc);
    const normSlotId = this._normalizeBossSlotId(slotId);
    const d = String(vnDate || '');
    if (dp.bossHkKillsDate !== d) {
      dp.bossHkSlotsDone = [];
      dp.bossHkKillsToday = 0;
      dp.bossHkKillsDate = d;
      dp.bossHkMissReasons = {};
    }
    let changed = false;
    if (dp.bossHkMissReasons && dp.bossHkMissReasons[normSlotId]) {
      delete dp.bossHkMissReasons[normSlotId];
      changed = true;
    }
    if (!dp.bossHkSlotsDone.includes(normSlotId)) {
      dp.bossHkSlotsDone.push(normSlotId);
      dp.bossHkKillsToday = dp.bossHkSlotsDone.length;
      changed = true;
    }
    if (changed) this.save();
    return true;
  }

  markAccountBossSlotMissed(accId, slotId, code, reason, vnDate) {
    const acc = this.getAccount(accId);
    if (!acc || !slotId) return false;
    const dp = this._ensureDailyProgress(acc);
    const normSlotId = this._normalizeBossSlotId(slotId);
    const d = String(vnDate || '');
    if (dp.bossHkKillsDate !== d) {
      dp.bossHkSlotsDone = [];
      dp.bossHkKillsToday = 0;
      dp.bossHkKillsDate = d;
      dp.bossHkMissReasons = {};
    }
    if (dp.bossHkSlotsDone.includes(normSlotId)) return false;
    const prev = dp.bossHkMissReasons[normSlotId];
    if (prev && prev.code === code && prev.reason === reason) return false;
    dp.bossHkMissReasons[normSlotId] = { code: String(code || 'MISSED'), reason: String(reason || ''), at: Date.now() };
    this.save();
    return true;
  }

  recordAccountLbstBossKill(accId, vnDate, totalToday) {
    const acc = this.getAccount(accId);
    if (!acc) return false;
    const dp = this._ensureDailyProgress(acc);
    const d = String(vnDate || this._currentVnDate());
    const n = Math.max(0, Math.floor(Number(totalToday) || 0));
    if (dp.lbstBossHkDate !== d) {
      dp.lbstBossHkDate = d;
      dp.lbstBossHkKillsToday = n;
      this.save();
      return true;
    }
    if (n > (Number(dp.lbstBossHkKillsToday) || 0)) {
      dp.lbstBossHkKillsToday = n;
      this.save();
      return true;
    }
    return false;
  }

  recordAccountBossDuration(accId, durSec) {
    const acc = this.getAccount(accId);
    if (!acc || !(Number(durSec) > 0)) return false;
    const dp = this._ensureDailyProgress(acc);
    const clean = Math.max(1, Math.min(1800, Math.round(Number(durSec))));
    const prev = Number(dp.bossAvgSec || 0);
    dp.bossLastSec = clean;
    dp.bossSamples = (Number(dp.bossSamples) || 0) + 1;
    dp.bossAvgSec = prev > 0 ? Math.round(0.6 * prev + 0.4 * clean) : clean;
    this.save();
    return true;
  }

  addAccountRunSeconds(accId, deltaSec, vnDate = '', { persist = true } = {}) {
    const acc = this.getAccount(accId);
    const add = Math.max(0, Math.floor(Number(deltaSec) || 0));
    if (!acc || add <= 0) return false;
    const d = String(vnDate || this._currentVnDate());
    if (!acc.stats || typeof acc.stats !== 'object') {
      acc.stats = { totalGoldSent: 0, totalKnbSent: 0, totalItemsSent: 0, totalTransfers: 0, lastTransferAt: null, dailyDate: '', knbSentToday: 0, itemsSentToday: 0, transfersToday: 0, runDate: d, runSecondsToday: 0, totalRunSeconds: 0 };
    }
    if (acc.stats.runDate !== d) {
      acc.stats.runDate = d;
      acc.stats.runSecondsToday = 0;
    }
    acc.stats.runSecondsToday = (Number(acc.stats.runSecondsToday) || 0) + add;
    acc.stats.totalRunSeconds = (Number(acc.stats.totalRunSeconds) || 0) + add;
    if (persist) this.save();
    return true;
  }

  updateAccountSmartTgd(accId, { tgdUntilMs = null, smartTgdState = null, smartTgdNote = null, deferredUntilMs = null } = {}) {
    const acc = this.getAccount(accId);
    if (!acc) return false;
    const dp = this._ensureDailyProgress(acc);
    let changed = false;
    if (typeof tgdUntilMs === 'number' && Number.isFinite(tgdUntilMs) && tgdUntilMs >= 0 && dp.tgdUntilMs !== tgdUntilMs) {
      dp.tgdUntilMs = tgdUntilMs;
      changed = true;
    }
    if (typeof smartTgdState === 'string') {
      const nextState = smartTgdState.trim();
      if (dp.tgdSmartState !== nextState) {
        dp.tgdSmartState = nextState;
        changed = true;
      }
    }
    if (typeof smartTgdNote === 'string') {
      const nextNote = smartTgdNote.trim();
      if (dp.tgdSmartNote !== nextNote) {
        dp.tgdSmartNote = nextNote;
        changed = true;
      }
    }
    if (typeof deferredUntilMs === 'number' && Number.isFinite(deferredUntilMs) && deferredUntilMs >= 0 && dp.tgdDeferredUntilMs !== deferredUntilMs) {
      dp.tgdDeferredUntilMs = deferredUntilMs;
      changed = true;
    }
    if (changed) this.save();
    return changed;
  }

  addRareLootEntry({ accountId = '', username = '', charName = '', kind = '', itemName = '', source = '', vnDate = '', at = Date.now() } = {}) {
    const cleanName = String(itemName || '').trim();
    const cleanKind = String(kind || '').trim();
    if (!cleanName) return false;
    // Bỏ qua đồ Hoàng Kim bộ chung; chỉ giữ Đồ Phổ, Đồ HKMP và Nhẫn +Kỹ năng
    if (cleanKind === 'Trang Bị Hoàng Kim') return false;
    if (!Array.isArray(this.data.rareLootHistory)) this.data.rareLootHistory = [];
    const nowTs = Number(at) || Date.now();
    const accKey = String(accountId || '');
    const dupIdx = this.data.rareLootHistory.findIndex((it) =>
      it &&
      it.accountId === accKey &&
      String(it.itemName || '').toLowerCase() === cleanName.toLowerCase() &&
      Math.abs(nowTs - (Number(it.at) || 0)) <= 15_000
    );
    if (dupIdx >= 0) {
      if (source && !this.data.rareLootHistory[dupIdx].source) {
        this.data.rareLootHistory[dupIdx].source = String(source).trim();
        this.save();
      }
      return false;
    }
    this.data.rareLootHistory.unshift({
      at: nowTs,
      vnDate: String(vnDate || this._currentVnDate()),
      accountId: accKey,
      username: String(username || ''),
      charName: String(charName || ''),
      kind: cleanKind,
      itemName: cleanName,
      source: String(source || '').trim()
    });
    if (this.data.rareLootHistory.length > 120) {
      this.data.rareLootHistory.length = 120;
    }
    this.save();
    return true;
  }

  listRareLootHistory() {
    if (!Array.isArray(this.data.rareLootHistory)) return [];
    return this.data.rareLootHistory.filter((it) => it && it.kind !== 'Trang Bị Hoàng Kim');
  }

  rolloverDailyStatsIfNeeded(vnDate = '') {
    const d = String(vnDate || this._currentVnDate()).trim();
    if (!d) return false;
    if (this.data.lastStatsVnDate === d) return false;
    this.data.lastStatsVnDate = d;
    this.data.knbLedger = { vnDate: d, byAccount: {} };
    for (const acc of this.data.accounts) {
      if (!acc.stats) {
        acc.stats = {
          totalGoldSent: 0, totalKnbSent: 0, totalItemsSent: 0, totalTransfers: 0,
          lastTransferAt: null, dailyDate: d, knbSentToday: 0, itemsSentToday: 0,
          transfersToday: 0, runDate: d, runSecondsToday: 0, totalRunSeconds: 0
        };
      } else {
        acc.stats.dailyDate = d;
        acc.stats.knbSentToday = 0;
        acc.stats.itemsSentToday = 0;
        acc.stats.transfersToday = 0;
        acc.stats.runDate = d;
        acc.stats.runSecondsToday = 0;
      }
      const dp = acc.dailyProgress || {};
      const keepAbsFloor = Math.max(0, Math.floor(Number(dp.towerAbsFloor || 0) || 0));
      acc.dailyProgress = {
        ...dp,
        farmDoneDate: '',
        towerDoneDate: '',
        towerFloorToday: 0,
        towerFloorDate: d,
        towerStartFloorToday: keepAbsFloor > 0 ? keepAbsFloor : -1,
        towerAbsFloor: keepAbsFloor,
        towerServerCappedDate: '',
        towerServerCapCount: 0,
        bossHkSlotsDone: [],
        bossHkKillsDate: d,
        bossHkKillsToday: 0,
        lbstBossHkDate: d,
        lbstBossHkKillsToday: 0,
        bossHkMissReasons: {}
      };
    }
    this.save();
    return true;
  }

  clearRareLootHistory() {
    const n = Array.isArray(this.data.rareLootHistory) ? this.data.rareLootHistory.length : 0;
    this.data.rareLootHistory = [];
    if (n > 0) this.save();
    return n;
  }

  addVuotAiHistory(entry = {}) {
    if (!Array.isArray(this.data.vuotAiHistory)) this.data.vuotAiHistory = [];
    const rec = {
      at: Number(entry.at) || Date.now(),
      vnDate: String(entry.vnDate || this._currentVnDate()),
      pay: Boolean(entry.pay),
      stageReached: Math.max(0, Math.min(29, Math.floor(Number(entry.stageReached) || 0))),
      cleared29: Boolean(entry.cleared29 || Number(entry.stageReached) >= 29),
      code: String(entry.code || '').trim(),
      members: Array.isArray(entry.members) ? entry.members.map((m) => String(m || '')).filter(Boolean).slice(0, 6) : [],
      status: String(entry.status || 'done').trim(),
      note: String(entry.note || '').trim().slice(0, 240)
    };
    this.data.vuotAiHistory.unshift(rec);
    if (this.data.vuotAiHistory.length > 30) {
      this.data.vuotAiHistory.length = 30;
    }
    this.save();
    return rec;
  }

  listVuotAiHistory() {
    if (!Array.isArray(this.data.vuotAiHistory)) return [];
    return this.data.vuotAiHistory.slice(0, 30);
  }

  _ensureKnbLedger(vnDate = '') {
    const d = String(vnDate || this._currentVnDate()).trim();
    if (!this.data.knbLedger || typeof this.data.knbLedger !== 'object' || !this.data.knbLedger.byAccount || this.data.knbLedger.vnDate !== d) {
      this.data.knbLedger = { vnDate: d, byAccount: {} };
    }
    return this.data.knbLedger;
  }

  recordKnbLedger(accId, vnDate = '', patch = {}) {
    const id = String(accId || '').trim();
    if (!id || !patch || typeof patch !== 'object') return null;
    const ledger = this._ensureKnbLedger(vnDate);
    const cur = ledger.byAccount[id] || {
      ktcBought: 0,
      goldSetKim: 0,
      goldSetCount: 0,
      wbDamage: 0,
      wbHit1mSlots: [],
      wbKimEst: 0,
      vaPaidSpent: 0,
      vaChestsOpened: 0,
      vaFunneledVac: 0,
      vaFunneledTtch: 0,
      mailSentKnb: 0
    };
    let dirty = false;
    if (typeof patch.ktcBought === 'number' && Number.isFinite(patch.ktcBought) && patch.ktcBought > cur.ktcBought) {
      cur.ktcBought = Math.floor(patch.ktcBought);
      dirty = true;
    }
    if (typeof patch.goldSetKim === 'number' && patch.goldSetKim > 0) {
      cur.goldSetKim = (Number(cur.goldSetKim) || 0) + Math.floor(patch.goldSetKim);
      dirty = true;
    }
    if (typeof patch.goldSetCount === 'number' && patch.goldSetCount > 0) {
      cur.goldSetCount = (Number(cur.goldSetCount) || 0) + Math.floor(patch.goldSetCount);
      dirty = true;
    }
    if (typeof patch.wbDamage === 'number' && Number.isFinite(patch.wbDamage) && patch.wbDamage > cur.wbDamage) {
      cur.wbDamage = Math.floor(patch.wbDamage);
      dirty = true;
    }
    if (patch.wbHit1mSlot) {
      const slotKey = String(patch.wbHit1mSlot).trim();
      if (!Array.isArray(cur.wbHit1mSlots)) cur.wbHit1mSlots = [];
      if (slotKey && !cur.wbHit1mSlots.includes(slotKey)) {
        cur.wbHit1mSlots.push(slotKey);
        cur.wbKimEst = (Number(cur.wbKimEst) || 0) + 50;
        dirty = true;
      }
    }
    for (const k of ['vaPaidSpent', 'vaChestsOpened', 'vaFunneledVac', 'vaFunneledTtch', 'mailSentKnb']) {
      if (typeof patch[k] === 'number' && patch[k] > 0) {
        cur[k] = (Number(cur[k]) || 0) + Math.floor(patch[k]);
        dirty = true;
      }
    }
    if (dirty) {
      ledger.byAccount[id] = cur;
      this.save();
    }
    return cur;
  }

  getKnbLedger(vnDate = '') {
    const ledger = this._ensureKnbLedger(vnDate || this.data.lastStatsVnDate || this._currentVnDate());
    const totals = {
      ktcBought: 0,
      goldSetKim: 0,
      goldSetCount: 0,
      wbKimEst: 0,
      wbHit1mCount: 0,
      vaPaidSpent: 0,
      vaChestsOpened: 0,
      vaFunneledVac: 0,
      vaFunneledTtch: 0,
      mailSentKnb: 0,
      netKnbEst: 0
    };
    const byAccount = {};
    for (const [id, rec] of Object.entries(ledger.byAccount || {})) {
      const item = {
        ktcBought: Math.max(0, Number(rec.ktcBought) || 0),
        goldSetKim: Math.max(0, Number(rec.goldSetKim) || 0),
        goldSetCount: Math.max(0, Number(rec.goldSetCount) || 0),
        wbDamage: Math.max(0, Number(rec.wbDamage) || 0),
        wbHit1mSlots: Array.isArray(rec.wbHit1mSlots) ? rec.wbHit1mSlots.slice() : [],
        wbKimEst: Math.max(0, Number(rec.wbKimEst) || 0),
        vaPaidSpent: Math.max(0, Number(rec.vaPaidSpent) || 0),
        vaChestsOpened: Math.max(0, Number(rec.vaChestsOpened) || 0),
        vaFunneledVac: Math.max(0, Number(rec.vaFunneledVac) || 0),
        vaFunneledTtch: Math.max(0, Number(rec.vaFunneledTtch) || 0),
        mailSentKnb: Math.max(0, Number(rec.mailSentKnb) || 0)
      };
      byAccount[id] = item;
      totals.ktcBought += item.ktcBought;
      totals.goldSetKim += item.goldSetKim;
      totals.goldSetCount += item.goldSetCount;
      totals.wbKimEst += item.wbKimEst;
      totals.wbHit1mCount += item.wbHit1mSlots.length;
      totals.vaPaidSpent += item.vaPaidSpent;
      totals.vaChestsOpened += item.vaChestsOpened;
      totals.vaFunneledVac += item.vaFunneledVac;
      totals.vaFunneledTtch += item.vaFunneledTtch;
      totals.mailSentKnb += item.mailSentKnb;
    }
    totals.netKnbEst = totals.ktcBought + totals.goldSetKim + totals.wbKimEst - totals.vaPaidSpent - (totals.vaChestsOpened * 25);
    return { vnDate: ledger.vnDate, byAccount, totals };
  }

  resetDailyProgress(accId = null) {
    let count = 0;
    for (const acc of this.data.accounts) {
      if (accId && acc.id !== accId) continue;
      const keepSpeedFpm = Math.max(0, Number(acc.dailyProgress?.towerSpeedFpm || 0) || 0);
      const keepSpeedDate = String(acc.dailyProgress?.towerSpeedDate || '');
      const keepFirstMeasureAt = Math.max(0, Number(acc.dailyProgress?.towerFirstMeasureAt || 0) || 0);
      const keepSamples = Math.max(0, Math.floor(Number(acc.dailyProgress?.towerSpeedSamples || 0) || 0));
      const keepAbsFloor = Math.max(0, Math.floor(Number(acc.dailyProgress?.towerAbsFloor || 0) || 0));
      const keepUyThacAt = Math.max(0, Number(acc.dailyProgress?.lastUyThacAt || 0) || 0);
      const keepBossAvg = Math.max(0, Number(acc.dailyProgress?.bossAvgSec || 0) || 0);
      const keepBossLast = Math.max(0, Number(acc.dailyProgress?.bossLastSec || 0) || 0);
      const keepBossSamples = Math.max(0, Math.floor(Number(acc.dailyProgress?.bossSamples || 0) || 0));
      const keepTgdUntil = Math.max(0, Number(acc.dailyProgress?.tgdUntilMs || 0) || 0);
      acc.dailyProgress = {
        farmDoneDate: '',
        towerDoneDate: '',
        towerSpeedFpm: keepSpeedFpm,
        towerSpeedDate: keepSpeedDate,
        towerFirstMeasureAt: keepFirstMeasureAt,
        towerSpeedSamples: keepSamples,
        towerFloorToday: 0,
        towerFloorDate: '',
        towerStartFloorToday: keepAbsFloor > 0 ? keepAbsFloor : -1,
        towerAbsFloor: keepAbsFloor,
        lastUyThacAt: keepUyThacAt,
        bossAvgSec: keepBossAvg,
        bossLastSec: keepBossLast,
        bossSamples: keepBossSamples,
        tgdUntilMs: keepTgdUntil,
        tgdSmartState: '',
        tgdSmartNote: '',
        tgdDeferredUntilMs: 0,
        bossHkSlotsDone: [],
        bossHkKillsDate: '',
        bossHkKillsToday: 0,
        lbstBossHkDate: '',
        lbstBossHkKillsToday: 0,
        bossHkMissReasons: {}
      };
      count++;
    }
    if (count > 0) this.save();
    return count;
  }

  sessionFilePath(accId) {
    const safe = String(accId || '').replace(/[^a-zA-Z0-9_-]/g, '_');
    return path.join(this.sessionsDir, `${safe}.json`);
  }

  _stripVolatileSessionKeys(obj) {
    if (!obj || typeof obj !== 'object') return obj;
    const clean = { ...obj };
    delete clean.h5_ipdu;
    for (const k of Object.keys(clean)) {
      if (k.startsWith('vltk_reward_pending:')) delete clean[k];
    }
    return clean;
  }

  loadSessionSnapshot(accId) {
    const p = this.sessionFilePath(accId);
    if (!fs.existsSync(p)) return null;
    try {
      return this._stripVolatileSessionKeys(JSON.parse(fs.readFileSync(p, 'utf8')));
    } catch {
      return null;
    }
  }

  saveSessionSnapshot(accId, snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return;
    this.ensureDirs();
    const clean = this._stripVolatileSessionKeys(snapshot);
    const p = this.sessionFilePath(accId);
    fs.writeFileSync(p, JSON.stringify(clean), 'utf8');
  }
}
