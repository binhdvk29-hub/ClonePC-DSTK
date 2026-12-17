/**
 * ServerIntel — Bộ trinh sát & thống kê thụ động (B3 A/B Benchmark + B4 Trinh sát Server & Kênh Thế giới).
 * 100% đọc thụ động từ /api/config, HEAD /game.js và H.msgs sẵn có trong tab game.
 */

const CONFIG_WATCH_KEYS = [
  'bootId',
  'equipmentAuthority',
  'progressionAuthority',
  'authoritativeBattle',
  'equipmentSourcePaused',
  'adaptiveSourceSync',
  'worldBossNative',
  'clientPrediction',
  'sourceStorageBatch'
];

const RE_DROP_BROADCAST = /(?:nhặt được|rơi ra|nhận được|mở ra|rơi|đập được|ghép được).*(?:hoàng kim|hkmp|mảnh|đồ phổ|nhẫn|kỹ năng|bạch kim|thiên tứ)/i;
const RE_DROP_SHARD = /mảnh\s+(?:hoàng kim|hkmp|vũ khí|áo|nhẫn|dây chuyền|ngọc bội|mũ|giày|đai|hộ uyển)/i;
const RE_DROP_HKMP = /hkmp|hoàng kim môn phái|thiên tứ|bạch kim/i;
const RE_DROP_DP = /đồ phổ/i;
const RE_BUG_ADMIN = /(?:mất đồ|lỗi đồ|lỗi lưu|khôi phục|rollback|409|kẹt lưu|bảo trì|tỉ lệ rơi|tỷ lệ rơi|giảm tỉ lệ|tăng tỉ lệ|nerf|buff|fix bug|lỗi game|lỗi mảnh|mảnh hkmp|admin|gm\b|quét clone|khóa giao dịch|khóa acc|ban acc)/i;
const RE_MARKET = /(?:^|\s)(?:mua|cần mua|thu mua|bán|cần bán|thanh lý|đổi|giao lưu|ib giá|giá bao nhiêu)\b/i;
const RE_TIPS = /(?:mẹo|kinh nghiệm|hướng dẫn|cày knb|kiếm knb|kiếm bạc|farm map|map ngon|phái mạnh|leo tháp|đánh boss|nên đổi|nên mua|tối ưu)/i;

function normText(s) {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

export function classifyChatMessage(msg = {}) {
  const text = normText(msg.text || msg.message || msg.content || '');
  const sender = normText(msg.sender || msg.name || msg.author || '');
  const channel = normText(msg.channel || msg.kind || (msg.sys || msg.system ? 'sys' : 'world')).toLowerCase();
  const isSystem = Boolean(msg.sys || msg.system || channel === 'sys' || channel === 'system' || /^hệ thống$/i.test(sender));
  const at = Number(msg.at || msg.createdAt || msg.ts || Date.now()) || Date.now();
  const id = Number(msg.id) || 0;

  if (!text) return null;

  const tags = [];
  let dropKind = '';
  if (RE_DROP_BROADCAST.test(text) || (isSystem && (RE_DROP_SHARD.test(text) || RE_DROP_HKMP.test(text) || RE_DROP_DP.test(text)))) {
    tags.push('drop');
    if (RE_DROP_SHARD.test(text)) dropKind = 'Mảnh HKMP';
    else if (RE_DROP_HKMP.test(text)) dropKind = 'HKMP';
    else if (RE_DROP_DP.test(text)) dropKind = 'Đồ Phổ';
    else dropKind = 'Đồ hiếm';
  }
  if (RE_BUG_ADMIN.test(text) || (isSystem && /bảo trì|khởi động lại|tạm dừng|cập nhật|thông báo/i.test(text))) {
    tags.push('alert');
  }
  if (!isSystem && RE_MARKET.test(text)) {
    tags.push('market');
  }
  if (!isSystem && RE_TIPS.test(text) && text.length >= 16) {
    tags.push('tip');
  }

  return { id, at, sender: sender || (isSystem ? 'Hệ thống' : 'Người chơi'), channel, isSystem, text: text.slice(0, 260), tags, dropKind };
}

export function diffServerSnapshot(prev, next) {
  if (!prev || !next) return [];
  const changes = [];
  for (const key of CONFIG_WATCH_KEYS) {
    if (prev[key] !== undefined && next[key] !== undefined && prev[key] !== next[key]) {
      changes.push({
        field: key,
        from: prev[key],
        to: next[key],
        severity: (key === 'equipmentSourcePaused' && next[key] === true) || key === 'bootId' ? 'warn' : 'info'
      });
    }
  }
  if (prev.gameJsSig && next.gameJsSig && prev.gameJsSig !== next.gameJsSig) {
    changes.push({
      field: 'game.js',
      from: prev.gameJsSig,
      to: next.gameJsSig,
      severity: 'warn'
    });
  }
  return changes;
}

export function computeBenchmarkB3(accounts = [], vnDate = '') {
  const bySect = new Map();
  const byMap = new Map();
  const bottlenecks = [];

  for (const acc of accounts) {
    if (!acc || !acc.enabled) continue;
    const rt = acc.runtime || {};
    const am = acc.auditMetrics || {};
    const sect = acc.sectShort || rt.sectShort || 'Chưa rõ';
    const mapName = rt.mapName || acc.autoConfig?.farmMap || 'Chưa rõ';
    const lvl = Number(rt.telemetry?.level || rt.lvl || acc.dailyProgress?.lastLevel || 0) || 0;
    const knbPerHour = Number(am.knbPerHour || 0) || 0;
    const knbToday = Number(am.knbSentToday || 0) || 0;
    const runMin = Number(am.runMinutesToday || 0) || 0;
    const goldVan = Number(rt.gold || 0) || 0;
    const goldPerHour = runMin >= 5 ? Math.round((goldVan / runMin) * 60) : 0;

    const addBucket = (bucketMap, key) => {
      if (!bucketMap.has(key)) {
        bucketMap.set(key, { name: key, count: 0, lvlSum: 0, lvlCount: 0, knbPerHourSum: 0, knbToday: 0, goldVanSum: 0, runMinSum: 0 });
      }
      const b = bucketMap.get(key);
      b.count += 1;
      if (lvl > 0) { b.lvlSum += lvl; b.lvlCount += 1; }
      b.knbPerHourSum += knbPerHour;
      b.knbToday += knbToday;
      b.goldVanSum += goldVan;
      b.runMinSum += runMin;
    };

    addBucket(bySect, sect);
    addBucket(byMap, mapName);

    if (runMin >= 30 && knbPerHour === 0 && acc.role !== 'MAIN') {
      bottlenecks.push({
        name: acc.charName || acc.username,
        sect,
        lvl,
        reason: rt.error ? `Lỗi: ${rt.error}` : `Treo ${runMin}p chưa dồn được KNB (kiểm tra map/thư)`
      });
    }
  }

  const finalize = (bucketMap) => Array.from(bucketMap.values())
    .map((b) => ({
      name: b.name,
      count: b.count,
      avgLvl: b.lvlCount > 0 ? Math.round(b.lvlSum / b.lvlCount) : 0,
      avgKnbPerHour: b.count > 0 ? Math.round(b.knbPerHourSum / b.count) : 0,
      knbToday: b.knbToday,
      avgGoldVan: b.count > 0 ? Math.round(b.goldVanSum / b.count) : 0,
      totalRunMin: b.runMinSum
    }))
    .sort((a, b) => (b.avgKnbPerHour - a.avgKnbPerHour) || (b.knbToday - a.knbToday) || (b.avgLvl - a.avgLvl));

  return {
    vnDate,
    bySect: finalize(bySect),
    byMap: finalize(byMap),
    bottlenecks: bottlenecks.slice(0, 12)
  };
}

export class ServerIntelTracker {
  constructor({ gameUrl = 'https://volamidle.vn/' } = {}) {
    this.gameUrl = String(gameUrl || 'https://volamidle.vn/').replace(/\/+$/, '');
    this.lastServerSnapshot = null;
    this.lastServerCheckAt = 0;
    this.serverOnline = 0;
    this.serverEvents = [];
    this.seenChatIds = new Set();
    this.dropLogs = [];
    this.alertLogs = [];
    this.marketLogs = [];
    this.tipLogs = [];
  }

  setGameUrl(url) {
    if (url) this.gameUrl = String(url).replace(/\/+$/, '');
  }

  async pollServerConfig() {
    const now = Date.now();
    this.lastServerCheckAt = now;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
      const cfgRes = await fetch(`${this.gameUrl}/api/config`, { signal: ctrl.signal });
      if (!cfgRes.ok) throw new Error(`HTTP ${cfgRes.status}`);
      const cfg = await cfgRes.json();

      let gameJsSig = '';
      try {
        const headRes = await fetch(`${this.gameUrl}/game.js`, { method: 'HEAD', signal: ctrl.signal });
        if (headRes.ok) {
          gameJsSig = [
            headRes.headers.get('etag') || '',
            headRes.headers.get('content-length') || '',
            headRes.headers.get('last-modified') || ''
          ].filter(Boolean).join('|');
        }
      } catch {}

      const snap = { at: now, gameJsSig };
      for (const k of CONFIG_WATCH_KEYS) snap[k] = cfg[k];

      const changes = diffServerSnapshot(this.lastServerSnapshot, snap);
      if (changes.length > 0) {
        for (const ch of changes) {
          this.serverEvents.unshift({
            at: now,
            severity: ch.severity,
            field: ch.field,
            summary: ch.field === 'bootId'
              ? 'Server vừa khởi động lại / cập nhật (bootId thay đổi)'
              : ch.field === 'game.js'
                ? 'Phát hiện bản vá game.js mới từ máy chủ'
                : `Cờ server ${ch.field}: ${String(ch.from)} → ${String(ch.to)}`
          });
        }
        if (this.serverEvents.length > 40) this.serverEvents.length = 40;
      }
      this.lastServerSnapshot = snap;
      return { ok: true, snapshot: snap, changes };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    } finally {
      clearTimeout(timer);
    }
  }

  ingestChatBatch(messages = [], onlineCount = 0) {
    if (typeof onlineCount === 'number' && onlineCount >= 0) {
      this.serverOnline = onlineCount;
    }
    if (!Array.isArray(messages) || messages.length === 0) return 0;
    let added = 0;
    for (const raw of messages) {
      const id = Number(raw?.id) || 0;
      const dedupeKey = id > 0 ? `id:${id}` : `txt:${normText(raw?.text || '').slice(0, 80)}:${Math.floor((Number(raw?.at) || Date.now()) / 60000)}`;
      if (this.seenChatIds.has(dedupeKey)) continue;
      this.seenChatIds.add(dedupeKey);
      if (this.seenChatIds.size > 1500) {
        const first = this.seenChatIds.values().next().value;
        this.seenChatIds.delete(first);
      }
      const item = classifyChatMessage(raw);
      if (!item) continue;
      added++;
      if (item.tags.includes('drop')) {
        this.dropLogs.unshift(item);
        if (this.dropLogs.length > 200) this.dropLogs.length = 200;
      }
      if (item.tags.includes('alert')) {
        this.alertLogs.unshift(item);
        if (this.alertLogs.length > 100) this.alertLogs.length = 100;
      }
      if (item.tags.includes('market')) {
        this.marketLogs.unshift(item);
        if (this.marketLogs.length > 100) this.marketLogs.length = 100;
      }
      if (item.tags.includes('tip')) {
        this.tipLogs.unshift(item);
        if (this.tipLogs.length > 80) this.tipLogs.length = 80;
      }
    }
    return added;
  }

  computeDropPulse(nowMs = Date.now()) {
    const oneHourAgo = nowMs - 3600_000;
    const sixHoursAgo = nowMs - 6 * 3600_000;
    const last1h = this.dropLogs.filter((d) => d.at >= oneHourAgo);
    const last6h = this.dropLogs.filter((d) => d.at >= sixHoursAgo);
    const countKind = (arr, kind) => arr.filter((d) => d.dropKind === kind).length;

    const avgPerHour6h = last6h.length > 0 ? Math.round((last6h.length / 6) * 10) / 10 : 0;
    let trend = 'STABLE';
    if (last1h.length >= 6 && avgPerHour6h > 0 && last1h.length >= avgPerHour6h * 1.6) trend = 'SURGE';
    else if (avgPerHour6h >= 4 && last1h.length <= avgPerHour6h * 0.4) trend = 'DROP';

    return {
      totalTracked: this.dropLogs.length,
      last1hTotal: last1h.length,
      avgPerHour6h,
      trend,
      byKind1h: {
        shard: countKind(last1h, 'Mảnh HKMP'),
        hkmp: countKind(last1h, 'HKMP'),
        doPho: countKind(last1h, 'Đồ Phổ'),
        other: countKind(last1h, 'Đồ hiếm')
      }
    };
  }

  buildConclusions(benchmarkB3, nowMs = Date.now()) {
    const list = [];
    const snap = this.lastServerSnapshot;
    const pulse = this.computeDropPulse(nowMs);

    if (snap?.equipmentSourcePaused) {
      list.push({
        level: 'danger',
        title: 'Server đang TẠM KHÓA đồng bộ trang bị (equipmentSourcePaused = true)',
        advice: 'Tạm ngưng tháo lắp, đập đồ hoặc gửi đồ giá trị cao để tránh kẹt lưu / rollback; giữ acc đứng yên hoặc farm nhẹ.'
      });
    }

    const recentServerChange = this.serverEvents.find((e) => nowMs - e.at <= 30 * 60_000);
    if (recentServerChange) {
      list.push({
        level: 'warn',
        title: recentServerChange.summary,
        advice: 'Admin vừa cập nhật máy chủ/client. Theo dõi sát nhịp rơi mảnh HKMP & thông báo lỗi trong 15–30 phút tới trước khi dồn tài nguyên.'
      });
    }

    const recentBugAlerts = this.alertLogs.filter((a) => nowMs - a.at <= 30 * 60_000);
    if (recentBugAlerts.length >= 3) {
      list.push({
        level: 'danger',
        title: `Có ${recentBugAlerts.length} tín hiệu cảnh báo lỗi đồ / tỉ lệ / GM trong 30 phút qua`,
        advice: 'Kiểm tra mục Cảnh báo bên dưới; nếu nhiều người báo lỗi mất đồ/409 thì tạm tránh giao dịch lớn để bảo toàn đồ.'
      });
    }

    if (pulse.trend === 'SURGE') {
      list.push({
        level: 'opportunity',
        title: `Nhịp rơi đồ hiếm/mảnh HKMP đang TĂNG MẠNH (${pulse.last1hTotal}/giờ vs TB ${pulse.avgPerHour6h}/giờ)`,
        advice: 'Thời điểm thuận lợi để duy trì tối đa acc cày Boss / Tháp / Phó bản đúng quy định.'
      });
    } else if (pulse.trend === 'DROP') {
      list.push({
        level: 'warn',
        title: `Nhịp rơi đồ hiếm/mảnh HKMP đang GIẢM MẠNH (${pulse.last1hTotal}/giờ vs TB ${pulse.avgPerHour6h}/giờ)`,
        advice: 'Có khả năng tỉ lệ rơi vừa giảm hoặc ít người ăn Boss; ưu tiên hoàn thành HĐ ngày & tích Chuông/KNB an toàn.'
      });
    }

    if (benchmarkB3?.bySect?.length >= 2) {
      const topSect = benchmarkB3.bySect[0];
      if (topSect.avgKnbPerHour > 0) {
        list.push({
          level: 'ok',
          title: `Phái hiệu quả nhất hiện tại: ${topSect.name} (${topSect.avgKnbPerHour} KNB/giờ · ${topSect.count} acc)`,
          advice: benchmarkB3.byMap[0]
            ? `Map đang cho hiệu suất tốt nhất: ${benchmarkB3.byMap[0].name} (${benchmarkB3.byMap[0].avgKnbPerHour} KNB/giờ).`
            : 'Duy trì cấu hình hiện tại cho nhóm phái này.'
        });
      }
    }

    if (list.length === 0) {
      list.push({
        level: 'ok',
        title: 'Server hoạt động ổn định, chưa ghi nhận bất thường về đồ đạc hay tỉ lệ rơi',
        advice: 'Tiếp tục treo đều; hệ thống đang theo dõi thụ động /api/config, game.js và kênh Thế Giới.'
      });
    }
    return list;
  }

  getSnapshot(accounts = [], vnDate = '') {
    const benchmarkB3 = computeBenchmarkB3(accounts, vnDate);
    const dropPulse = this.computeDropPulse();
    const conclusions = this.buildConclusions(benchmarkB3);
    return {
      onlineCount: this.serverOnline,
      lastServerCheckAt: this.lastServerCheckAt,
      serverSnapshot: this.lastServerSnapshot,
      serverEvents: this.serverEvents.slice(0, 20),
      conclusions,
      benchmarkB3,
      dropPulse,
      drops: this.dropLogs.slice(0, 40),
      alerts: this.alertLogs.slice(0, 40),
      market: this.marketLogs.slice(0, 40),
      tips: this.tipLogs.slice(0, 30)
    };
  }
}
