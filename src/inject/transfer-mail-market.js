/**
 * Resource transfer (Clone -> Main) and Mail Claim (Main) via volamidle.vn Server-Truth REST APIs.
 * Endpoints:
 *   GET  /api/trading/character?slot=<0..2>
 *   POST /api/mail/send  { slot, toName, itemUids, gold, knb, note }
 *   GET  /api/mail?slot=<0..2>
 *   POST /api/mail/<id>/claim  { slot }
 */

export function buildCloneSendMailScript({
  targetMainCharName,
  keepKnb = 0,
  sendKnbThreshold = 1000,
  categories = ['knb'],
  note = 'Auto PC DSTK'
}) {
  const target = JSON.stringify(String(targetMainCharName || '').trim());
  const cats = JSON.stringify(Array.isArray(categories) ? categories : ['knb']);
  const noteStr = JSON.stringify(String(note || 'Auto PC DSTK').slice(0, 80));
  const keepNum = Math.max(0, Number(keepKnb) || 0);
  const threshNum = Math.max(1, Number(sendKnbThreshold) || 1000);

  return `(async function () {
  var targetName = ${target};
  if (!targetName) return { ok: false, skipped: true, error: 'Chưa cấu hình tên nhân vật Main nhận thư' };
  if (window.localGameStorage && window.localGameStorage.frozen) {
    return { ok: false, skipped: true, error: 'Storage đang khóa (frozen)' };
  }
  var slot = Number(localStorage.getItem('jxidle_slot') || 0) || 0;
  var cats = ${cats};
  var wantKnb = cats.indexOf('knb') >= 0;
  var wantGold = cats.indexOf('gold') >= 0 || cats.indexOf('bac') >= 0;
  var wantItems = cats.some(function (c) { return c !== 'knb' && c !== 'gold' && c !== 'bac'; });

  async function apiJson(url, opts) {
    var res = await fetch(url, Object.assign({ credentials: 'same-origin', cache: 'no-store' }, opts || {}));
    var data = null;
    try { data = await res.json(); } catch (_) {}
    if (!res.ok) throw new Error((data && data.error) || ('HTTP ' + res.status));
    return data || {};
  }

  try {
    var ch = await apiJson('/api/trading/character?slot=' + encodeURIComponent(slot));
    var charObj = ch.character || ch;
    var curKnb = Math.max(0, Number(charObj.knb) || 0);
    var curGold = Math.max(0, Number(charObj.gold) || 0);

    var sendKnb = 0;
    if (wantKnb && curKnb - ${keepNum} >= ${threshNum}) {
      sendKnb = Math.floor(curKnb - ${keepNum});
    }
    var sendGold = 0;
    if (wantGold && curGold >= 100000) {
      sendGold = Math.floor(curGold);
    }

    var itemUids = [];
    if (wantItems && Array.isArray(charObj.inventory)) {
      for (var i = 0; i < charObj.inventory.length; i++) {
        var it = charObj.inventory[i];
        if (!it || it.locked || it.bound || it.isBound) continue;
        var nm = String(it.name || it.n || '').toLowerCase();
        var key = String(it.k || it.key || '').toLowerCase();
        // Skip bound red envelopes
        if (key === 'hb' || key === 'dhb' || /hồng bao/i.test(nm)) continue;
        if (typeof it.uid === 'number' || (typeof it.uid === 'string' && it.uid)) {
          itemUids.push(it.uid);
        }
        if (itemUids.length >= 20) break;
      }
    }

    if (sendKnb <= 0 && sendGold <= 0 && itemUids.length === 0) {
      return { ok: true, skipped: true, knbAfter: curKnb, sentKnb: 0, sentItems: 0 };
    }

    await apiJson('/api/mail/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slot: slot,
        toName: targetName,
        itemUids: itemUids,
        gold: sendGold,
        knb: sendKnb,
        note: ${noteStr}
      })
    });

    return {
      ok: true,
      skipped: false,
      knbAfter: Math.max(0, curKnb - sendKnb),
      sentKnb: sendKnb,
      sentGold: sendGold,
      sentItems: itemUids.length
    };
  } catch (err) {
    return { ok: false, skipped: false, error: String((err && err.message) || err) };
  }
})();`;
}

export function buildMainClaimMailScript() {
  return `(async function () {
  var slot = Number(localStorage.getItem('jxidle_slot') || 0) || 0;
  async function apiJson(url, opts) {
    var res = await fetch(url, Object.assign({ credentials: 'same-origin', cache: 'no-store' }, opts || {}));
    var data = null;
    try { data = await res.json(); } catch (_) {}
    if (!res.ok) throw new Error((data && data.error) || ('HTTP ' + res.status));
    return data || {};
  }

  try {
    var box = await apiJson('/api/mail?slot=' + encodeURIComponent(slot));
    var inbox = box.inbox || box;
    var msgs = Array.isArray(inbox.messages) ? inbox.messages : (Array.isArray(box.messages) ? box.messages : []);
    var claimed = 0;
    for (var i = 0; i < msgs.length; i++) {
      var m = msgs[i];
      if (!m || m.claimed || m.claimedAt || m.status === 'claimed') continue;
      try {
        await apiJson('/api/mail/' + encodeURIComponent(m.id) + '/claim', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ slot: slot })
        });
        claimed++;
      } catch (_) {}
    }
    return { ok: true, claimed: claimed };
  } catch (err) {
    return { ok: false, claimed: 0, error: String((err && err.message) || err) };
  }
})();`;
}
