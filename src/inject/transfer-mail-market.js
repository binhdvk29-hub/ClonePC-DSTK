/**
 * Resource transfer (Clone -> Main) and Mail Claim (Main) via volamidle.vn Server-Truth REST APIs.
 * Endpoints:
 *   GET  /api/trading/character?slot=<0..2>
 *   POST /api/mail/send  { slot, toName, itemUids, gold, knb, note }
 *   GET  /api/mail?slot=<0..2>
 *   POST /api/mail/<id>/claim  { slot }
 */

const HUMAN_MAIL_NOTES = [
  'gửi đồ',
  'cất hộ',
  'gom đồ',
  'nhờ giữ',
  'trả đồ',
  'gửi ít knb',
  'đồ dư',
  'đưa trước',
  'gửi tạm',
  'nhờ cầm'
];

export function pickHumanMailNote(rng = Math.random) {
  if (rng() < 0.4) return '';
  return HUMAN_MAIL_NOTES[Math.floor(rng() * HUMAN_MAIL_NOTES.length)];
}

export function buildCloneSendMailScript({
  targetMainCharName,
  keepKnb = 0,
  sendKnbThreshold = 1000,
  categories = ['knb'],
  note = undefined,
  humanize = true,
  maxItems = 20
}) {
  const target = JSON.stringify(String(targetMainCharName || '').trim());
  const cats = JSON.stringify(Array.isArray(categories) ? categories : ['knb']);
  const finalNote = note !== undefined ? String(note || '') : pickHumanMailNote();
  const noteStr = JSON.stringify(finalNote.slice(0, 80));
  const keepNum = Math.max(0, Number(keepKnb) || 0);
  const threshNum = Math.max(1, Number(sendKnbThreshold) || 1000);
  const maxItemsNum = Math.max(1, Math.min(20, Math.floor(Number(maxItems) || 20)));
  const humFlag = humanize ? 'true' : 'false';

  return `(async function () {
  var targetName = ${target};
  if (!targetName) return { ok: false, skipped: true, error: 'Chưa cấu hình tên nhân vật nhận thư' };
  if (window.localGameStorage && window.localGameStorage.frozen) {
    return { ok: false, skipped: true, error: 'Storage đang khóa (frozen)' };
  }
  var slot = (typeof m0 === 'number' && m0 >= 0) ? m0 : (Number(localStorage.getItem('jxidle_slot') || 0) || 0);
  var cats = ${cats};
  var humanize = ${humFlag};
  var maxItems = ${maxItemsNum};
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

    var knbFeeOf = function (amt) { return amt > 0 ? Math.ceil(amt * 5 / 100) : 0; };
    var maxSendableKnb = function (avail) {
      var a = Math.max(0, Math.floor(avail * 100 / 105));
      while (a > 0 && a + knbFeeOf(a) > avail) a--;
      while (a + 1 + knbFeeOf(a + 1) <= avail) a++;
      return a;
    };
    var sendKnb = 0;
    var extraKeep = humanize ? (15 + Math.floor(Math.random() * 106)) : 0;
    var availKnb = Math.max(0, Math.floor(curKnb - (${keepNum} + extraKeep)));
    var maxSendKnb = maxSendableKnb(availKnb);
    if (wantKnb && maxSendKnb >= ${threshNum}) {
      sendKnb = (humanize && maxSendKnb >= 100) ? Math.floor(maxSendKnb / 10) * 10 : maxSendKnb;
    }
    var sendGold = 0;
    if (wantGold && curGold >= 100000) {
      var rawGold = humanize ? Math.floor((curGold - (10000 + Math.floor(Math.random() * 40000))) / 1000) * 1000 : Math.floor(curGold);
      sendGold = rawGold >= 100000 ? rawGold : 0;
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
        if (itemUids.length >= maxItems) break;
      }
    }

    if (sendKnb <= 0 && sendGold <= 0 && itemUids.length === 0) {
      return { ok: true, skipped: true, knbAfter: curKnb, sentKnb: 0, sentItems: 0 };
    }

    if (window.__VLM_EXTRAS__ && typeof window.__VLM_EXTRAS__.sendMail === 'function') {
      var sr = await window.__VLM_EXTRAS__.sendMail({
        toName: targetName,
        itemUids: itemUids,
        gold: sendGold,
        knb: sendKnb,
        note: ${noteStr}
      });
      if (!sr || !sr.ok) throw new Error((sr && (sr.error || sr.reason)) || 'send_mail_failed');
    } else {
      var sReqId = (window.crypto && typeof window.crypto.randomUUID === 'function') ? window.crypto.randomUUID() : ('s-' + Date.now());
      await apiJson('/api/mail/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slot: slot,
          requestId: sReqId,
          toName: targetName,
          itemUids: itemUids,
          gold: sendGold,
          knb: sendKnb,
          note: ${noteStr}
        })
      });
    }

    var sentKnbFee = knbFeeOf(sendKnb);
    return {
      ok: true,
      skipped: false,
      knbAfter: Math.max(0, curKnb - sendKnb - sentKnbFee),
      sentKnb: sendKnb,
      knbFee: sentKnbFee,
      sentGold: sendGold,
      sentItems: itemUids.length
    };
  } catch (err) {
    return { ok: false, skipped: false, error: String((err && err.message) || err) };
  }
})();`;
}

export function buildMainClaimMailScript({ humanize = true, maxPerCall = 20 } = {}) {
  const humFlag = humanize ? 'true' : 'false';
  const maxNum = Math.max(1, Math.min(50, Math.floor(Number(maxPerCall) || 20)));
  return `(async function () {
  var slot = (typeof m0 === 'number' && m0 >= 0) ? m0 : (Number(localStorage.getItem('jxidle_slot') || 0) || 0);
  var humanize = ${humFlag};
  var maxPerCall = ${maxNum};
  async function apiJson(url, opts) {
    var res = await fetch(url, Object.assign({ credentials: 'same-origin', cache: 'no-store' }, opts || {}));
    var data = null;
    try { data = await res.json(); } catch (_) {}
    if (!res.ok) throw new Error((data && data.error) || ('HTTP ' + res.status));
    return data || {};
  }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  try {
    var box = await apiJson('/api/mail?slot=' + encodeURIComponent(slot));
    var inbox = box.inbox || box;
    var msgs = Array.isArray(inbox.messages) ? inbox.messages : (Array.isArray(box.messages) ? box.messages : []);
    var claimed = 0;
    var errors = [];
    for (var i = 0; i < msgs.length && claimed < maxPerCall; i++) {
      var m = msgs[i];
      if (!m || m.claimed || m.claimedAt || m.status === 'claimed') continue;
      if (humanize && claimed > 0) {
        await sleep(1200 + Math.floor(Math.random() * 2300));
      }
      try {
        if (window.__VLM_EXTRAS__ && typeof window.__VLM_EXTRAS__.claimMail === 'function') {
          var cr = await window.__VLM_EXTRAS__.claimMail(m.id);
          if (cr && cr.ok) claimed++;
          else errors.push(String((cr && (cr.error || cr.reason)) || 'claim_failed'));
        } else {
          var cReqId = (window.crypto && typeof window.crypto.randomUUID === 'function') ? window.crypto.randomUUID() : ('c-' + Date.now() + '-' + i);
          await apiJson('/api/mail/' + encodeURIComponent(m.id) + '/claim', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ slot: slot, requestId: cReqId, includeStorage: true })
          });
          claimed++;
        }
      } catch (eClaim) {
        errors.push(String((eClaim && eClaim.message) || eClaim));
      }
    }
    return { ok: true, claimed: claimed, failed: errors.length, errors: errors };
  } catch (err) {
    return { ok: false, claimed: 0, error: String((err && err.message) || err) };
  }
})();`;
}
