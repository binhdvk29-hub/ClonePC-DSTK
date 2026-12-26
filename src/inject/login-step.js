/**
 * Login, character-select, session-notice, and clean-logout scripts for volamidle.vn (v622).
 */
export function buildLoginAndProbeScript({
  username,
  password,
  charName = '',
  preferredServer = '',
  characterSlot = 0
}) {
  return `(async function () {
  function norm(s) {
    return String(s || '').toLowerCase().normalize('NFC').replace(/\\s+/g, ' ').trim();
  }
  function isVis(el) {
    if (!el) return false;
    try {
      var cur = el;
      while (cur && cur !== document.body && cur !== document.documentElement) {
        if (cur.hidden) return false;
        if (cur.classList && cur.classList.contains('hidden')) return false;
        if (cur.getAttribute && cur.getAttribute('aria-hidden') === 'true') return false;
        var st = window.getComputedStyle ? getComputedStyle(cur) : null;
        if (st && (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0)) return false;
        cur = cur.parentElement;
      }
      if (typeof el.getClientRects === 'function') {
        return !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
      }
      return true;
    } catch (e) {
      return !!(el.offsetWidth || el.offsetHeight);
    }
  }
  function canClickCooled(key, ms) {
    var map = (window.__pcLoginCool = window.__pcLoginCool || {});
    var now = Date.now();
    if (map[key] && now - map[key] < (ms || 2500)) return false;
    map[key] = now;
    return true;
  }
  function realClick(el) {
    if (!el) return false;
    try { if (el.scrollIntoView) el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) {}
    try { el.click(); return true; } catch (e2) {}
    return false;
  }
  function setInputVal(el, val) {
    if (!el) return;
    try {
      var proto = window.HTMLInputElement && window.HTMLInputElement.prototype;
      var desc = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null;
      if (desc && desc.set) desc.set.call(el, val);
      else el.value = val;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } catch (e) { el.value = val; }
  }

  // 1. Session ended or server restart notices
  var sessNotice = document.getElementById('sessionEndedNotice');
  if (isVis(sessNotice)) {
    var relBtn = null;
    try {
      var sBtns = sessNotice.querySelectorAll('button');
      for (var si = 0; si < sBtns.length; si++) {
        if (/đăng nhập lại/i.test(sBtns[si].textContent || '')) { relBtn = sBtns[si]; break; }
      }
      if (!relBtn && sBtns.length) relBtn = sBtns[0];
    } catch (eSb) {}
    var nowS = Date.now();
    var lastS = 0, cntS = 0, winS = 0;
    try {
      lastS = parseInt(sessionStorage.getItem('__vlm_login_sess_rel_at') || '0', 10) || 0;
      cntS = parseInt(sessionStorage.getItem('__vlm_login_sess_rel_cnt') || '0', 10) || 0;
      winS = parseInt(sessionStorage.getItem('__vlm_login_sess_rel_win') || '0', 10) || 0;
    } catch (eSs) {}
    if (!winS || nowS - winS > 120000) { winS = nowS; cntS = 0; }
    if (relBtn && cntS < 3 && nowS - lastS >= 10000) {
      try {
        sessionStorage.setItem('__vlm_login_sess_rel_at', String(nowS));
        sessionStorage.setItem('__vlm_login_sess_rel_cnt', String(cntS + 1));
        sessionStorage.setItem('__vlm_login_sess_rel_win', String(winS));
      } catch (eSw) {}
      realClick(relBtn);
    }
    return {
      phase: 'KICK_RECOVERING',
      action: 'Phiên đăng nhập đã kết thúc (#sessionEndedNotice)',
      loginError: String(sessNotice.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 140)
    };
  }
  var restartNotice = document.getElementById('serverRestartNotice');
  if (isVis(restartNotice)) {
    return {
      phase: 'RETRYING',
      action: 'Máy chủ đang khởi động lại (#serverRestartNotice)'
    };
  }
  var eqNotice = document.getElementById('equipmentRecoveryNotice');
  if (isVis(eqNotice)) {
    var eqBtns = eqNotice.querySelectorAll('button');
    var eqBtn = null;
    for (var ei = 0; ei < eqBtns.length; ei++) {
      if (/lưu bản gốc và khôi phục trang bị|khôi phục trang bị/i.test(eqBtns[ei].textContent || '')) {
        eqBtn = eqBtns[ei];
        break;
      }
    }
    if (!eqBtn && eqBtns.length) eqBtn = eqBtns[0];
    if (eqBtn && canClickCooled('eqRecover', 8000)) {
      realClick(eqBtn);
      return {
        phase: 'RETRYING',
        action: 'Tự chọn Lưu bản gốc và khôi phục trang bị (#equipmentRecoveryNotice)'
      };
    }
    return {
      phase: 'RETRYING',
      action: 'Đang chờ khôi phục trang bị (#equipmentRecoveryNotice)'
    };
  }

  // 2. Loading screen
  var appLoading = document.getElementById('appLoading');
  if (isVis(appLoading)) {
    var lbl = document.querySelector('[data-loading-label]');
    var lblTxt = lbl ? String(lbl.textContent || '').trim() : '';
    if (window.__VLM_SKIP_DRAW__ && window.localGameLoading && typeof window.localGameLoading.finish === 'function' && /chưa tải được/i.test(lblTxt)) {
      try { window.localGameLoading.finish(); } catch (_) {}
      return { phase: 'LOADING', action: 'Bỏ qua tài nguyên ảnh bị chặn, vào thẳng game...' };
    }
    var retryBtn = appLoading.querySelector('button');
    if (retryBtn && isVis(retryBtn) && !retryBtn.disabled && /thử tải lại|tải lại trang/i.test(retryBtn.textContent || '') && canClickCooled('appLoadingRetry', 5000)) {
      realClick(retryBtn);
      return { phase: 'LOADING', action: 'Tự bấm [' + String(retryBtn.textContent || '').trim() + '] (' + (lblTxt || 'tải tài nguyên') + ')' };
    }
    return {
      phase: 'LOADING',
      action: lblTxt || 'Đang tải tài nguyên game...'
    };
  }

  // 3. Old tab lock overlay (#tabLockBox -> #tabGo)
  var tabLock = document.getElementById('tabLockBox');
  if (isVis(tabLock)) {
    var tabGo = document.getElementById('tabGo');
    if (isVis(tabGo) && canClickCooled('tabGo', 2500)) realClick(tabGo);
    return { phase: 'KICK_RECOVERING', action: 'Mở khóa tab cũ (#tabGo)' };
  }

  // 4. Account login gate (#accountGate)
  var gate = document.getElementById('accountGate');
  if (isVis(gate)) {
    var msgEl = gate.querySelector('.account-message') || document.querySelector('.account-message');
    var msgTxt = msgEl ? String(msgEl.textContent || '').replace(/\\s+/g, ' ').trim() : '';
    if (msgTxt && /sai|không đúng|tồn tại|khóa|429|quá nhanh|quá nhiều|invalid|error|thất bại/i.test(msgTxt)) {
      return {
        phase: /429|quá nhanh|quá nhiều/i.test(msgTxt) ? 'RETRYING' : 'LOGIN_ERROR',
        action: 'Lỗi đăng nhập: ' + msgTxt.slice(0, 120),
        loginError: msgTxt.slice(0, 140)
      };
    }

    var uEl = document.getElementById('accountUsername');
    var pEl = document.getElementById('accountPassword');
    var formEl = document.getElementById('accountForm');
    var btnEl = gate.querySelector('button.primary[type="submit"], button[type="submit"]');
    if (uEl && pEl && canClickCooled('accountSubmit', 4000)) {
      var uVal = ${JSON.stringify(String(username || ''))};
      var pVal = ${JSON.stringify(String(password || ''))};
      if (uVal && uEl.value !== uVal) setInputVal(uEl, uVal);
      if (pVal && pEl.value !== pVal) setInputVal(pEl, pVal);
      if (btnEl && !btnEl.disabled) realClick(btnEl);
      else if (formEl) formEl.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      return { phase: 'LOGGING_IN', action: 'Đang đăng nhập (#accountGate)' };
    }
    return { phase: 'LOGGING_IN', action: 'Chờ phản hồi đăng nhập (#accountGate)' };
  }

  // 5. Character selection (#csel)
  var csel = document.getElementById('csel');
  if (isVis(csel)) {
    var wantName = norm(${JSON.stringify(String(charName || ''))});
    var wantSlot = Math.max(0, Math.min(2, Number(${Number(characterSlot) || 0}) || 0));
    var slots = csel.querySelectorAll('.cs-slot');
    var picked = null;
    if (wantName && slots.length) {
      for (var i = 0; i < slots.length; i++) {
        if (norm(slots[i].textContent || '').indexOf(wantName) >= 0) {
          picked = slots[i];
          break;
        }
      }
    }
    if (!picked && slots.length) {
      for (var j = 0; j < slots.length; j++) {
        if (String(slots[j].dataset && slots[j].dataset.i) === String(wantSlot)) {
          picked = slots[j];
          break;
        }
      }
      if (!picked) picked = slots[wantSlot] || slots[0];
    }
    if (picked && !picked.classList.contains('on') && canClickCooled('csSlot', 1500)) {
      realClick(picked);
    }
    var csGo = document.getElementById('csGo');
    if (isVis(csGo) && !csGo.disabled && canClickCooled('csGo', 3500)) {
      realClick(csGo);
      return { phase: 'CHAR_SELECT', action: 'Đang vào nhân vật (#csGo)' };
    }
    return { phase: 'CHAR_SELECT', action: 'Đang ở màn hình chọn nhân vật (#csel)' };
  }

  // 6. In-game detection via patched __VLM_GAME_STATE__ or #u20menu
  var live = null;
  try {
    if (window.__VLM_GAME_STATE__ && typeof window.__VLM_GAME_STATE__.getLive === 'function') {
      live = window.__VLM_GAME_STATE__.getLive();
    }
  } catch (eLive) {}

  var menuEl = document.getElementById('u20menu');
  var heroNameEl = document.getElementById('heroName');
  var heroTxt = heroNameEl ? String(heroNameEl.textContent || '').trim() : '';
  if (live || isVis(menuEl) || (heroTxt.length > 0 && heroTxt.toLowerCase() !== 'võ lâm idle' && !isVis(gate) && !isVis(csel) && !isVis(appLoading))) {
    var detectedName = String((live && live.name) || window.__pcCharName || '').trim();
    if (detectedName) window.__pcCharName = detectedName;
    return {
      phase: 'IN_GAME',
      action: 'Đang trong game',
      charName: detectedName,
      gold: live && typeof live.gold === 'number' ? live.gold : null,
      knb: live && typeof live.knb === 'number' ? live.knb : null,
      mapName: live && live.mapName ? String(live.mapName) : '',
      autoState: window.__vlmAuto && typeof window.__vlmAuto.getState === 'function'
        ? window.__vlmAuto.getState()
        : null
    };
  }

  return { phase: 'LOADING', action: 'Đang chờ giao diện game khởi tạo...' };
})();`;
}

export function buildCleanLogoutScript({ enableUyThac = false } = {}) {
  return `(async function () {
  try {
    if (window.localGameAuth && typeof window.localGameAuth.logout === 'function') {
      await window.localGameAuth.logout();
      return { ok: true, method: 'localGameAuth.logout' };
    }
  } catch (e) {}
  try {
    var csOut = document.getElementById('csOut');
    if (csOut) {
      csOut.click();
      return { ok: true, method: 'csOut' };
    }
  } catch (e2) {}
  try {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
  } catch (e3) {}
  try {
    sessionStorage.removeItem('jxidle_in');
  } catch (e4) {}
  return { ok: true, method: 'fallback', enableUyThac: ${Boolean(enableUyThac)} };
})();`;
}

export function buildScanCharNameScript() {
  return `(function () {
  try {
    if (window.__VLM_GAME_STATE__ && typeof window.__VLM_GAME_STATE__.getLive === 'function') {
      var live = window.__VLM_GAME_STATE__.getLive();
      if (live && live.name) {
        window.__pcCharName = String(live.name).trim();
        return { charName: window.__pcCharName };
      }
    }
  } catch (e) {}
  try {
    var el = document.querySelector('#u20name, .u20name, #csel .cs-slot.on .cs-name');
    if (el && el.textContent) {
      return { charName: String(el.textContent).trim() };
    }
  } catch (e2) {}
  return { charName: String(window.__pcCharName || '').trim() };
})();`;
}
