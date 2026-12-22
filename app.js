(function () {
  'use strict';

  var SUPABASE_URL = 'https://kybaghqbciofaskewzaz.supabase.co';
  var SUPABASE_KEY = 'sb_publishable_M_lvy_LxYXGw1a6UgRRVVA_q226TnIO';
  var STORAGE_BUCKET = 'game-files';
  var TEARDOWN_ID = '11111111-1111-4111-8111-111111111111';
  var SESSION_KEY = 'multitool-platform-session-v1';
  var ROUND_MS = 20000;
  var SPARK_REWARD = 100;
  var MAX_UPLOAD = 45 * 1024 * 1024;
  // Деньги храним в копейках: 10000 = 100 ₽. Цена игры — от MIN_PRICE до MAX_PRICE.
  var MIN_PRICE = 10000;
  var MAX_PRICE = 10000000;

  var state = {
    session: null,
    profile: null,
    games: [],
    purchases: [],
    visitors: null,
    catalogLoaded: false,
    catalogError: false,
    storageOk: true
  };
  try { localStorage.setItem('multitool-probe', '1'); localStorage.removeItem('multitool-probe'); } catch (e) { state.storageOk = false; }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function kindLabel(kind) {
    if (kind === 'unity') return 'Unity · Windows';
    if (kind === 'html') return 'HTML-игра';
    if (kind === 'android') return 'Android · APK';
    if (kind === 'windows') return 'Windows';
    if (kind === 'archive') return 'Архив';
    if (kind === 'demo') return 'Демо';
    return 'по ссылке';
  }

  // 10500 -> «105 ₽», 10550 -> «105,50 ₽»
  function rub(kop) {
    var n = Math.round(Number(kop) || 0);
    var neg = n < 0; n = Math.abs(n);
    var whole = Math.floor(n / 100);
    var frac = n % 100;
    var s = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + (frac ? ',' + (frac < 10 ? '0' + frac : frac) : '');
    return (neg ? '−' : '') + s + ' ₽';
  }

  // «105» / «105,50» / «105.5» из поля ввода -> копейки; null, если не похоже на деньги
  function parseRub(text) {
    var s = String(text == null ? '' : text).replace(/\s+/g, '').replace(',', '.');
    if (!/^\d+([.]\d{1,2})?$/.test(s)) return null;
    var parts = s.split('.');
    var whole = Number(parts[0]);
    var frac = parts[1] ? Number((parts[1] + '00').slice(0, 2)) : 0;
    var kop = whole * 100 + frac;
    return isFinite(kop) ? kop : null;
  }

  function formatWhen(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    var p = function (x) { return x < 10 ? '0' + x : String(x); };
    return p(d.getDate()) + '.' + p(d.getMonth() + 1) + '.' + d.getFullYear() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function formatSize(bytes) {
    if (!bytes || bytes < 0) return '';
    if (bytes >= 1024 * 1024) return (bytes / 1048576).toFixed(1).replace('.', ',') + ' МБ';
    return Math.max(1, Math.round(bytes / 1024)) + ' КБ';
  }

  function suggestTitle(fileName) {
    var s = String(fileName || '').replace(/\.(zip|html?|rar|7z|apk)$/i, '').replace(/[-_.]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    return s.charAt(0).toUpperCase() + s.slice(1);
  }

  function parseHttpUrl(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s || /\s/.test(s)) return null;
    var candidate = s;
    if (!/^[a-z][a-z0-9+.-]*:/i.test(candidate) && /^[^\s/:]+\.[^\s/]+/.test(candidate)) candidate = 'https://' + candidate;
    var u = null;
    try { u = new URL(candidate); } catch (e) { u = null; }
    if (!u || (u.protocol !== 'https:' && u.protocol !== 'http:')) return null;
    if (!u.hostname || (u.hostname.indexOf('.') === -1 && u.hostname !== 'localhost')) return null;
    return u.href;
  }

  function uuid() {
    try {
      if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
      if (window.crypto && crypto.getRandomValues) {
        var b = new Uint8Array(16);
        crypto.getRandomValues(b);
        b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
        var h = [];
        for (var i = 0; i < 16; i++) h.push(('0' + b[i].toString(16)).slice(-2));
        return h.slice(0, 4).join('') + '-' + h.slice(4, 6).join('') + '-' + h.slice(6, 8).join('') + '-' + h.slice(8, 10).join('') + '-' + h.slice(10, 16).join('');
      }
    } catch (e) {}
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = Math.random() * 16 | 0; var v = c === 'x' ? r : (r & 0x3 | 0x8);
      return v.toString(16);
    });
  }

  function safeFileName(name) {
    var s = String(name || '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(-90);
    if (!s || s === '.' || s === '..') s = 'game';
    if (!/\.[A-Za-z0-9]{1,5}$/.test(s)) s += '.zip';
    return s;
  }

  function storagePublicUrl(path, downloadName) {
    var encoded = String(path).split('/').map(encodeURIComponent).join('/');
    var u = SUPABASE_URL + '/storage/v1/object/public/' + STORAGE_BUCKET + '/' + encoded;
    if (downloadName) u += '?download=' + encodeURIComponent(downloadName);
    return u;
  }

  /* ── Разбор ZIP и определение типа сборки ───────── */

  function readZipEntries(buffer) {
    try {
      var dv = new DataView(buffer);
      var u8 = new Uint8Array(buffer);
      var eocd = -1;
      var stop = Math.max(0, buffer.byteLength - 22 - 65535);
      for (var i = buffer.byteLength - 22; i >= stop; i--) {
        if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
      }
      if (eocd === -1) return null;
      var count = dv.getUint16(eocd + 10, true);
      var cdOffset = dv.getUint32(eocd + 16, true);
      if (!count || cdOffset >= buffer.byteLength) return null;
      var decoder = new TextDecoder('utf-8');
      var entries = [];
      var p = cdOffset;
      for (var n = 0; n < count; n++) {
        if (p + 46 > buffer.byteLength || dv.getUint32(p, true) !== 0x02014b50) return null;
        var method = dv.getUint16(p + 10, true);
        var compSize = dv.getUint32(p + 20, true);
        var size = dv.getUint32(p + 24, true);
        var nameLen = dv.getUint16(p + 28, true);
        var extraLen = dv.getUint16(p + 30, true);
        var commentLen = dv.getUint16(p + 32, true);
        var localOff = dv.getUint32(p + 42, true);
        if (p + 46 + nameLen > buffer.byteLength) return null;
        var name = decoder.decode(u8.subarray(p + 46, p + 46 + nameLen));
        entries.push({ name: name, method: method, compSize: compSize, size: size, offset: localOff });
        p += 46 + nameLen + extraLen + commentLen;
      }
      return entries;
    } catch (e) { return null; }
  }

  function detectZipKind(entries) {
    var files = entries
      .filter(function (e) { return !/\/$/.test(e.name); })
      .map(function (e) { return e.name.replace(/\\/g, '/').replace(/^\.?\/+/, ''); })
      .filter(function (n) { return n && !/^__MACOSX\//.test(n) && !/(^|\/)\.DS_Store$/.test(n); });
    var prefix = '';
    if (files.length > 1) {
      var root = files[0].split('/')[0];
      var common = files[0].indexOf('/') !== -1 && files.every(function (n) { return n.indexOf(root + '/') === 0; });
      if (common) prefix = root + '/';
    }
    var rel = files.map(function (n) { return (prefix && n.indexOf(prefix) === 0 ? n.slice(prefix.length) : n).toLowerCase(); });
    var hasIndex = rel.indexOf('index.html') !== -1 || rel.indexOf('index.htm') !== -1;
    var hasUnity = rel.some(function (n) { return /(^|\/)unityplayer\.dll$/.test(n) || /_data\/(managed|globalgamemanagers)/.test(n); });
    var hasApk = rel.some(function (n) { return /\.apk$/.test(n); });
    var hasExeRoot = rel.some(function (n) { return n.indexOf('/') === -1 && /\.exe$/.test(n); });
    var kind = 'archive';
    if (hasApk) kind = 'android';
    else if (hasUnity) kind = 'unity';
    else if (hasIndex) kind = 'html';
    else if (hasExeRoot) kind = 'windows';
    return { kind: kind, prefix: prefix, count: files.length };
  }

  function mimeFor(path) {
    var ext = (String(path).split('.').pop() || '').toLowerCase();
    var map = {
      html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
      css: 'text/css; charset=utf-8', json: 'application/json', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
      svg: 'image/svg+xml', webp: 'image/webp', ico: 'image/x-icon', mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav',
      mp4: 'video/mp4', webm: 'video/webm', wasm: 'application/wasm', txt: 'text/plain; charset=utf-8', xml: 'application/xml',
      glb: 'model/gltf-binary', gltf: 'model/gltf+json', fnt: 'text/plain; charset=utf-8', ttf: 'font/ttf', woff: 'font/woff', woff2: 'font/woff2'
    };
    return map[ext] || 'application/octet-stream';
  }

  function extractZipEntry(buffer, entry) {
    var dv = new DataView(buffer);
    var off = entry.offset;
    if (off + 30 > buffer.byteLength || dv.getUint32(off, true) !== 0x04034b50) return Promise.reject(new Error('bad local header'));
    var nameLen = dv.getUint16(off + 26, true);
    var extraLen = dv.getUint16(off + 28, true);
    var start = off + 30 + nameLen + extraLen;
    var end = start + entry.compSize;
    if (end > buffer.byteLength) return Promise.reject(new Error('bad entry size'));
    var slice = buffer.slice(start, end);
    if (entry.method === 0) return Promise.resolve(slice);
    if (entry.method === 8) {
      if (typeof DecompressionStream === 'undefined') return Promise.reject(new Error('no DecompressionStream'));
      var stream = new Blob([slice]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return new Response(stream).arrayBuffer();
    }
    return Promise.reject(new Error('unsupported method ' + entry.method));
  }

  function extractHtmlFiles(buffer, entries, prefix) {
    var out = [];
    var total = 0;
    var chain = Promise.resolve();
    var picked = [];
    for (var i = 0; i < entries.length && picked.length < 250; i++) {
      var e = entries[i];
      var name = e.name.replace(/\\/g, '/').replace(/^\.?\/+/, '');
      if (!name || /\/$/.test(name)) continue;
      if (prefix && name.indexOf(prefix) !== 0) continue;
      var rel = prefix ? name.slice(prefix.length) : name;
      if (!rel || rel.charAt(0) === '/' || rel.indexOf('..') !== -1) continue;
      if (/^__MACOSX\//.test(name) || /(^|\/)\.DS_Store$/.test(name)) continue;
      if (e.size > 25 * 1024 * 1024) continue;
      total += e.size;
      if (total > 38 * 1024 * 1024) return Promise.reject(new Error('too big'));
      picked.push({ entry: e, rel: rel });
    }
    picked.forEach(function (item) {
      chain = chain.then(function () {
        return extractZipEntry(buffer, item.entry).then(function (bytes) {
          out.push({ path: item.rel, type: mimeFor(item.rel), bytes: bytes });
        });
      });
    });
    return chain.then(function () { return out; });
  }

  /* ── Работа с Supabase: сессия, REST, Storage ───── */

  // Запрос с ограничением по времени: если сеть «зависла», не ждём вечно, а показываем ошибку.
  function fetchOnce(url, opts, ms) {
    opts = opts || {};
    if (typeof AbortController === 'undefined') return fetch(url, opts);
    var ctrl = new AbortController();
    var timer = setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, ms || 12000);
    var o = {};
    for (var k in opts) { if (Object.prototype.hasOwnProperty.call(opts, k)) o[k] = opts[k]; }
    o.signal = ctrl.signal;
    return fetch(url, o).then(function (r) { clearTimeout(timer); return r; }, function (e) { clearTimeout(timer); throw e; });
  }

  function restHeaders(token, extra) {
    var h = { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + (token || SUPABASE_KEY) };
    if (extra) { for (var k in extra) { if (Object.prototype.hasOwnProperty.call(extra, k)) h[k] = extra[k]; } }
    return h;
  }

  function setSession(data) {
    if (!data || !data.access_token || !data.user) return false;
    state.session = {
      access_token: data.access_token,
      refresh_token: data.refresh_token || '',
      expires_at: Date.now() + (Number(data.expires_in) || 3600) * 1000,
      user: { id: data.user.id, email: data.user.email || '' }
    };
    try { if (state.storageOk) localStorage.setItem(SESSION_KEY, JSON.stringify(state.session)); } catch (e) {}
    return state.session;
  }

  function clearLocalSession() {
    state.session = null;
    state.profile = null;
    state.purchases = [];
    try { localStorage.removeItem(SESSION_KEY); } catch (e) {}
  }

  async function ensureSession() {
    if (!state.session) return null;
    if (Date.now() < state.session.expires_at - 60000) return state.session;
    if (!state.session.refresh_token) { clearLocalSession(); return null; }
    try {
      var res = await fetchOnce(SUPABASE_URL + '/auth/v1/token?grant_type=refresh_token', {
        method: 'POST',
        headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: state.session.refresh_token })
      }, 15000);
      if (res.status === 400 || res.status === 401) { clearLocalSession(); return null; }
      if (!res.ok) throw new Error('refresh ' + res.status);
      var data = await res.json();
      if (!setSession(data)) throw new Error('refresh bad payload');
      return state.session;
    } catch (e) {
      // Сеть моргнула — не выкидываем пользователя из аккаунта, просто пробуем позже.
      return null;
    }
  }

  function authErrorText(data, status) {
    var code = (data && (data.error_code || data.code || data.error)) || '';
    var msg = (data && (data.msg || data.error_description || data.message)) || '';
    if (code === 'invalid_credentials' || /Invalid login credentials/i.test(msg)) return 'Неверная почта или пароль. Проверь, нет ли опечатки в почте (например, лишняя или пропущенная буква) и тот ли пароль ты вводишь — тот же, что при создании аккаунта.';
    if (code === 'email_exists' || code === 'user_already_exists' || /already (been )?registered/i.test(msg)) return 'Такая почта уже зарегистрирована — попробуй войти.';
    if (code === 'weak_password' || /password should be/i.test(msg)) return 'Пароль слишком простой: минимум 6 символов.';
    if (code === 'email_address_invalid' || /invalid.*email/i.test(msg)) return 'Похоже, почта указана неверно.';
    if (code === 'over_request_rate_limit' || status === 429) return 'Слишком много попыток — подожди минутку и повтори.';
    if (code === 'email_not_confirmed') return 'Почта ещё не подтверждена — проверь письмо.';
    return 'Не получилось: ' + (msg || ('код ' + status));
  }

  async function loadCatalog() {
    var lastErr = null;
    for (var attempt = 0; attempt < 3; attempt++) {
      try {
        var res = await fetchOnce(SUPABASE_URL + '/rest/v1/games?select=*&order=created_at.asc', { headers: restHeaders() }, 12000);
        if (!res.ok) throw new Error('catalog ' + res.status);
        var data = await res.json();
        state.games = Array.isArray(data) ? data : [];
        state.catalogLoaded = true;
        state.catalogError = false;
        return;
      } catch (e) {
        lastErr = e;
        if (attempt < 2) await new Promise(function (r) { setTimeout(r, 700 * (attempt + 1)); });
      }
    }
    throw lastErr || new Error('catalog failed');
  }

  async function loadSettings() {
    // Валюта на сайте одна — рубли, поэтому настройки больше не грузим и не даём менять.
  }

  async function loadVisitors() {
    if (!state.session) { state.visitors = null; return; }
    try {
      var res = await rpc('site_stats', {}, 8000);
      state.visitors = (res && res.ok) ? res : null;
    } catch (e) { state.visitors = null; }
  }

  function logEvent(name) {
    if (!state.session) return;
    rpc('log_event', { p_event: name }, 5000).catch(function () {});
  }

  async function loadProfile() {
    if (!state.session) { state.profile = null; return; }
    var s = await ensureSession();
    if (!s) { state.profile = null; return; }
    var res = await fetchOnce(SUPABASE_URL + '/rest/v1/profiles?id=eq.' + encodeURIComponent(s.user.id) + '&select=*', { headers: restHeaders(s.access_token) }, 12000);
    if (!res.ok) throw new Error('profile ' + res.status);
    var data = await res.json();
    state.profile = (Array.isArray(data) && data.length) ? data[0] : null;
  }

  async function loadPurchases() {
    if (!state.session) { state.purchases = []; return; }
    var s = await ensureSession();
    if (!s) { state.purchases = []; return; }
    var res = await fetchOnce(SUPABASE_URL + '/rest/v1/purchases?select=game_id', { headers: restHeaders(s.access_token) }, 12000);
    if (!res.ok) throw new Error('purchases ' + res.status);
    var data = await res.json();
    state.purchases = Array.isArray(data) ? data.map(function (r) { return r.game_id; }) : [];
  }

  async function rpc(name, args, ms) {
    var s = await ensureSession();
    if (!s) throw new Error('auth');
    var res = await fetchOnce(SUPABASE_URL + '/rest/v1/rpc/' + name, {
      method: 'POST',
      headers: restHeaders(s.access_token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(args || {})
    }, ms || 12000);
    var data = null;
    try { data = await res.json(); } catch (e) {}
    if (!res.ok) throw new Error((data && (data.message || data.msg)) || ('rpc ' + res.status));
    return data;
  }

  async function uploadToStorage(path, blob, contentType) {
    var s = await ensureSession();
    if (!s) throw new Error('auth');
    var encoded = String(path).split('/').map(encodeURIComponent).join('/');
    var res = await fetch(SUPABASE_URL + '/storage/v1/object/' + STORAGE_BUCKET + '/' + encoded, {
      method: 'POST',
      headers: restHeaders(s.access_token, { 'Content-Type': contentType || 'application/octet-stream', 'x-upsert': 'true' }),
      body: blob
    });
    if (!res.ok) {
      var t = '';
      try { t = await res.text(); } catch (e) {}
      throw new Error('upload ' + res.status + ' ' + t);
    }
    return true;
  }

  async function deleteStorageObjects(paths) {
    paths = (paths || []).filter(Boolean);
    if (!paths.length || !state.session) return;
    try {
      var s = await ensureSession();
      if (!s) return;
      await fetch(SUPABASE_URL + '/storage/v1/object/' + STORAGE_BUCKET, {
        method: 'DELETE',
        headers: restHeaders(s.access_token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ prefixes: paths })
      });
    } catch (e) {}
  }

  async function insertGame(row) {
    var s = await ensureSession();
    if (!s) throw new Error('auth');
    var res = await fetch(SUPABASE_URL + '/rest/v1/games', {
      method: 'POST',
      headers: restHeaders(s.access_token, { 'Content-Type': 'application/json', Prefer: 'return=representation' }),
      body: JSON.stringify(row)
    });
    if (!res.ok) {
      var t = '';
      try { t = await res.text(); } catch (e) {}
      throw new Error('insert ' + res.status + ' ' + t);
    }
    return await res.json();
  }

  /* ── Утилиты интерфейса ─────────────────────────── */

  function isOwned(id) { return state.purchases.indexOf(id) !== -1; }
  function isDemo(g) { return !!g.is_demo; }
  function isMine(g) { return !!(g && state.session && g.author && g.author === state.session.user.id); }
  function gameUrl(g) { return String(g.url || ''); }
  function gameKind(g) { return isDemo(g) ? 'demo' : (g.kind || 'link'); }

  var toastTimer = 0;
  function toast(msg) {
    var t = document.getElementById('toast');
    if (!t) return;
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 3600);
  }

  function updateChrome() {
    var bal = state.profile ? state.profile.balance : 0;
    var bc = document.getElementById('balanceChip');
    if (bc) bc.textContent = rub(bal);
    var wb = document.getElementById('walletBalance');
    if (wb) wb.textContent = rub(bal);
    var warn = document.getElementById('storageWarn');
    if (warn) warn.hidden = state.storageOk;
    document.body.classList.toggle('is-guest', !state.session);
  }

  /* ── Вкладки ────────────────────────────────────── */

  var VIEWS = ['shop', 'library', 'account'];
  var VIEW_TITLES = { shop: 'Магазин', library: 'Библиотека', account: 'Аккаунт' };

  function currentView() {
    var h = (location.hash || '').replace(/^#/, '');
    if (h.indexOf('reset=') === 0) return 'account';
    return VIEWS.indexOf(h) >= 0 ? h : 'shop';
  }

  function renderView() {
    var v = currentView();
    stopRound();
    Array.prototype.forEach.call(document.querySelectorAll('.view'), function (sec) {
      sec.hidden = sec.getAttribute('data-view') !== v;
    });
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (a) {
      if (a.getAttribute('data-tab') === v) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
    document.title = VIEW_TITLES[v] + ' — Платформа игр';
    window.scrollTo(0, 0);
  }

  /* ── Магазин и библиотека ───────────────────────── */

  function priceHtml(price) {
    if (price > 0) return '<span class="price">' + esc(rub(price)) + '</span>';
    return '<span class="price is-free">Бесплатно</span>';
  }

  function coverHtml(g) {
    if (g.id === TEARDOWN_ID) {
      return '<img class="card-cover" src="screenshots/screen-city.jpg" alt="Обложка игры «' + esc(g.title) + '»" loading="lazy">';
    }
    var letter = esc((String(g.title || '?').trim().charAt(0) || '?').toUpperCase());
    return '<div class="card-cover card-cover--plain" aria-hidden="true">' + letter + '</div>';
  }

  function kindHtml(g) {
    if (isDemo(g) || !g.kind || g.kind === 'link') return '';
    var s = kindLabel(g.kind);
    if (g.file_size) s += ' · ' + formatSize(g.file_size);
    return '<p class="card-kind">' + esc(s) + '</p>';
  }

  function downloadHref(g) {
    if (g.file_path) return storagePublicUrl(g.file_path, g.file_name || '');
    return gameUrl(g);
  }

  function renderShop() {
    var list = document.getElementById('shopList');
    if (!list) return;
    var notice = document.getElementById('shopNotice');
    if (state.catalogError) {
      list.innerHTML = '<li class="empty" style="grid-column:1/-1">Не удалось загрузить игры — пропал интернет или сервер не ответил. <button class="btn btn-ghost btn-small" type="button" data-action="reload-catalog">Попробовать снова</button></li>';
      return;
    }
    if (!state.catalogLoaded && !state.games.length) {
      list.innerHTML = '<li class="empty" style="grid-column:1/-1">Загружаю игры…</li>';
      return;
    }
    var html = '';
    for (var i = 0; i < state.games.length; i++) {
      var g = state.games[i];
      var mine = isMine(g);
      var actions;
      if (isOwned(g.id)) {
        actions = '<span class="owned-tag">В библиотеке</span><a class="btn btn-ghost btn-small" href="#library">Открыть библиотеку</a>';
      } else {
        var label = g.price > 0 ? ('Купить за ' + esc(rub(g.price))) : 'Получить бесплатно';
        actions = '<button class="btn btn-primary btn-small" type="button" data-action="buy" data-id="' + esc(g.id) + '">' + label + '</button>';
      }
      html += '<li class="card" data-game="' + esc(g.id) + '">'
        + coverHtml(g)
        + '<div class="card-body">'
        + '<div class="card-top"><h3>' + esc(g.title) + (mine ? '<span class="tag-own">твоя игра</span>' : '') + (isDemo(g) ? '<span class="tag-own tag-demo">демо</span>' : '') + '</h3>' + priceHtml(g.price) + '</div>'
        + kindHtml(g)
        + (g.description ? '<p class="card-desc">' + esc(g.description) + '</p>' : '')
        + '<div class="card-actions">' + actions + '</div>'
        + '</div></li>';
    }
    if (!html) html = '<li class="empty" style="grid-column:1/-1">В магазине пока нет игр — стань первой, кто выложит свою.</li>';
    list.innerHTML = html;
    if (notice && !notice.getAttribute('data-manual')) { notice.hidden = true; notice.textContent = ''; }
  }

  function showShopNotice(text) {
    var notice = document.getElementById('shopNotice');
    if (!notice) return;
    notice.setAttribute('data-manual', '1');
    notice.textContent = text;
    notice.hidden = false;
  }

  function renderLibrary() {
    var list = document.getElementById('libraryList');
    var empty = document.getElementById('libraryEmpty');
    var lead = document.getElementById('libraryLead');
    if (!list) return;
    if (!state.session) {
      list.innerHTML = '';
      if (lead) lead.textContent = 'Библиотека привязана к аккаунту: создай его или войди — и он появится здесь.';
      if (empty) {
        empty.innerHTML = '<button class="btn btn-primary" type="button" data-action="goto-account">Войти или создать аккаунт</button>';
        empty.hidden = false;
      }
      return;
    }
    if (lead) lead.textContent = 'Игры, которые ты получила или купила. Всё, что здесь есть, можно скачать.';
    var html = '';
    var count = 0;
    for (var i = 0; i < state.games.length; i++) {
      var g = state.games[i];
      if (!isOwned(g.id)) continue;
      count++;
      var mine = isMine(g);
      var actions;
      if (isDemo(g)) {
        actions = '<span class="owned-note">Демо-карточка: файла для скачивания пока нет</span>';
      } else {
        var href = downloadHref(g);
        actions = href ? '<a class="btn btn-primary btn-small" href="' + esc(href) + '" target="_blank" rel="noopener">Скачать</a>' : '<span class="owned-note">Ссылка на скачивание не указана</span>';
        if (gameKind(g) === 'html' && g.html_path) {
          actions += '<a class="btn btn-ghost btn-small" href="play.html?game=' + encodeURIComponent(g.id) + '" target="_blank" rel="noopener">Играть в браузере</a>';
        }
      }
      html += '<li class="card" data-game="' + esc(g.id) + '">'
        + coverHtml(g)
        + '<div class="card-body">'
        + '<div class="card-top"><h3>' + esc(g.title) + (mine ? '<span class="tag-own">твоя игра</span>' : '') + (isDemo(g) ? '<span class="tag-own tag-demo">демо</span>' : '') + '</h3>' + priceHtml(g.price) + '</div>'
        + kindHtml(g)
        + (g.description ? '<p class="card-desc">' + esc(g.description) + '</p>' : '')
        + (gameKind(g) === 'android' ? '<p class="card-desc">APK для Android: скачай файл на телефоне и открой — система предложит установить (разреши установку из браузера).</p>' : '')
        + '<div class="card-actions">' + actions + '</div>'
        + '</div></li>';
    }
    list.innerHTML = html;
    if (empty) {
      empty.innerHTML = 'В библиотеке пока пусто. Загляни в магазин — и начни с мини-игры в разделе «Аккаунт», чтобы накопить рубли.';
      empty.hidden = count !== 0;
    }
  }

  async function refreshData() {
    try {
      await Promise.all([loadCatalog(), loadSettings()]);
    } catch (e) {
      state.catalogError = true;
    }
    renderAll();
    if (state.session) {
      try {
        await loadProfile();
        await loadPurchases();
      } catch (e) { /* профиль не загрузился — покажем как есть */ }
      renderAll();
      loadVisitors().then(function () { if (currentView() === 'account') renderAccount(); });
    }
  }

  /* ── Покупка ────────────────────────────────────── */

  async function buyGame(id) {
    var g = state.games.filter(function (x) { return x.id === id; })[0];
    if (!g || isOwned(id)) return;
    if (!state.session) {
      showShopNotice('Чтобы покупать игры, сначала создай аккаунт или войди — это займёт полминуты.');
      return;
    }
    var my = state.profile ? state.profile.balance : 0;
    if (my < g.price) {
      showShopNotice('Не хватает ' + rub(g.price - my) + ': на балансе ' + rub(my) + '. Заработай рубли в разделе «Аккаунт» — там мини-игра и награда за серию входов.');
      return;
    }
    try {
      var res = await rpc('buy_game', { p_game: id });
      if (res && res.ok) {
        if (state.profile) state.profile.balance = res.balance;
        await loadPurchases();
        renderAll();
        toast(g.price > 0 ? ('«' + g.title + '» куплена — она уже в библиотеке.') : ('«' + g.title + '» добавлена в библиотеку.'));
      } else if (res && res.error === 'insufficient') {
        showShopNotice('Не хватает ' + rub(res.need) + ': на балансе ' + rub(res.balance) + '. Заработай рубли в разделе «Аккаунт» — там мини-игра и награда за серию входов.');
      } else if (res && res.error === 'owned') {
        await loadPurchases(); renderAll();
      } else {
        toast('Не получилось купить игру — попробуй ещё раз.');
      }
    } catch (e) {
      toast('Не получилось купить игру: проверь интернет и повтори.');
    }
  }

  /* ── Аккаунт ────────────────────────────────────── */

  function signupHtml() {
    return ''
      + '<div class="view-head"><div><h1 class="page-title" id="accountTitle">Аккаунт</h1>'
      + '<p class="page-lead">Создай аккаунт или войди, чтобы копить рубли, покупать игры и выкладывать собственные — их увидят все посетители сайта.</p></div></div>'
      + '<div class="account-grid">'
      + '<section class="panel"><h2>Регистрация</h2>'
      + '<form id="signupForm" novalidate>'
      + '<label for="signupName">Имя или ник</label>'
      + '<input id="signupName" name="name" type="text" maxlength="40" autocomplete="nickname" placeholder="Например, Кот в сапогах">'
      + '<label for="signupEmail">Почта</label>'
      + '<input id="signupEmail" name="email" type="email" maxlength="80" autocomplete="email" placeholder="name@example.com">'
      + '<label for="signupPass">Пароль</label>'
      + '<input id="signupPass" name="password" type="password" maxlength="72" autocomplete="new-password" placeholder="Минимум 6 символов">'
      + '<button type="button" class="btn-link show-pass-btn" data-action="toggle-pass" data-target="signupPass">Показать пароль</button>'
      + '<p id="signupError" class="field-error" role="alert" hidden></p>'
      + '<div class="form-actions"><button class="btn btn-primary" type="submit">Создать аккаунт</button></div>'
      + '<p class="field-hint">Почта настоящая? Supabase на бесплатном тарифе умеет слать письма только на ограниченный круг адресов, поэтому подтверждение почты отключено: аккаунт активен сразу.</p>'
      + '</form></section>'
      + '<section class="panel"><h2>Вход</h2>'
      + '<p class="panel-text">Уже есть аккаунт на этом сайте? Войди по почте и паролю.</p>'
      + '<form id="loginForm" novalidate>'
      + '<label for="loginEmail">Почта</label>'
      + '<input id="loginEmail" name="email" type="email" maxlength="80" autocomplete="email" placeholder="name@example.com">'
      + '<label for="loginPass">Пароль</label>'
      + '<input id="loginPass" name="password" type="password" maxlength="72" autocomplete="current-password" placeholder="Твой пароль">'
      + '<button type="button" class="btn-link show-pass-btn" data-action="toggle-pass" data-target="loginPass">Показать пароль</button>'
      + '<p id="loginError" class="field-error" role="alert" hidden></p>'
      + '<div class="form-actions"><button class="btn btn-primary" type="submit">Войти</button></div>'
      + '</form></section></div>';
  }

  var VISIT_LABELS = { signup: 'Регистрация', login: 'Вход', visit: 'Заход на сайт', failed_login: 'Неудачный вход' };

  function renderVisitors() {
    if (!state.visitors) return '<p class="panel-text">Журнал загружается… Если он не появился, обнови страницу.</p>';
    var v = state.visitors;
    var html = '<p class="panel-text">Зарегистрировано аккаунтов: <strong>' + esc(v.total_profiles) + '</strong> · уникальных пользователей с записями: <strong>' + esc(v.unique_visitors) + '</strong>. Журнал виден всем, кто вошёл на сайт, — для проверки.</p>';
    var list = v.recent || [];
    if (!list.length) return html + '<p class="panel-text">Пока никто не заходил.</p>';
    html += '<ul class="my-games" id="visitsList">';
    for (var i = 0; i < list.length; i++) {
      var r = list[i];
      var who = (r.name && r.email) ? (r.name + ' · ' + r.email) : (r.name || r.email || '—');
      html += '<li><span><span class="mg-title">' + esc(VISIT_LABELS[r.event] || r.event) + '</span><span class="mg-meta">' + esc(who) + '</span></span><span class="mg-meta">' + esc(formatWhen(r.created_at)) + '</span></li>';
    }
    return html + '</ul>';
  }

  function accountHtml() {
    var p = state.profile || { name: state.session.user.email || 'игрок', email: state.session.user.email || '', balance: 0, streak_last: null, streak_count: 0 };
    var bal = state.profile ? state.profile.balance : 0;
    var initial = esc((String(p.name || '?').replace(/\s+/g, '').charAt(0) || '?').toUpperCase());
    var info = nextStreak();
    var streakLine;
    if (info.already) streakLine = 'Серия входов: ' + p.streak_count + ' дн. подряд · награда за сегодня уже получена';
    else streakLine = 'Награда за вход сегодня: +' + esc(rub(info.reward)) + ' · серия станет ' + info.count + ' дн.';
    var mine = state.games.filter(isMine).sort(function (a, b) { return String(b.created_at).localeCompare(String(a.created_at)); });
    var gamesHtml = '';
    if (!mine.length) {
      gamesHtml = '<p class="panel-text" id="myGamesEmpty">Ты пока не выкладывала свои игры. Заполни форму выше — и они появятся здесь и в магазине.</p>';
    } else {
      for (var i = 0; i < mine.length; i++) {
        var g = mine[i];
        gamesHtml += '<li data-game="' + esc(g.id) + '"><span><span class="mg-title">' + esc(g.title) + '</span><span class="mg-meta">'
          + (g.price > 0 ? esc(rub(g.price)) : 'бесплатно') + ' · ' + esc(kindLabel(gameKind(g)))
          + '</span></span>'
          + '<button class="btn-link" type="button" data-action="delete-game" data-id="' + esc(g.id) + '">Убрать из магазина</button></li>';
      }
    }
    var visitorsHtml = renderVisitors();
    var gd = !!(typeof google !== 'undefined' && google.accounts && google.accounts.id);
    var googleHtml = gd
      ? '<div id="g_id_onload" data-client_id="' + esc(window.__GOOGLE_CLIENT_ID || '') + '" data-callback="onGoogleCredential"></div><div class="g_id_signin" data-type="standard"></div>'
      : '<button class="btn btn-google" type="button" disabled aria-describedby="googleNote">Войти через Google — пока недоступно</button>'
        + '<p id="googleNote" class="field-hint">Кнопка включится, когда владелец сайта добавит Google Client ID — без него вход через Google не заработает.</p>';
    return ''
      + '<div class="view-head"><div><h1 class="page-title" id="accountTitle">Аккаунт</h1>'
      + '<p class="page-lead">Кошелёк, серия входов, мини-игра и твои игры — всё в одном месте. Данные хранятся на сервере и видны с любого устройства.</p></div></div>'
      + '<div class="account-grid">'
      + '<section class="panel">'
      + '<div class="account-head"><span class="avatar" aria-hidden="true">' + initial + '</span>'
      + '<div><h2 id="accName">' + esc(p.name) + '</h2><p class="panel-text" id="accMeta">' + esc(p.email || '') + '</p></div>'
      + '<button class="btn-link" type="button" data-action="logout">Выйти</button></div>'
      + '<div class="wallet-balance"><span class="wallet-label">Баланс</span><strong id="walletBalance">' + esc(rub(bal)) + '</strong></div>'
      + '<p class="streak-line" id="streakLine">' + streakLine + '</p>'
      + (info.already ? '' : '<button class="btn btn-ghost btn-small" type="button" data-action="open-streak">Забрать награду за вход</button>')
      + '</section>'
      + '<section class="panel"><h2>Рубли</h2>'
      + '<p class="panel-text">Валюта на сайте одна — <strong>рубли</strong>, менять её нельзя. Копить их можно в мини-игре и за ежедневный вход, а тратить — на игры в магазине. Выложить свою игру можно от 100 ₽.</p>'
      + '</section></div>'
      + '<section class="panel"><h2>Мини-игра «Ловец искр»</h2>'
      + '<p class="panel-text">Искры падают сверху — успей кликнуть или тапнуть по каждой. Раунд длится 20 секунд, каждая пойманная искра приносит +' + rub(SPARK_REWARD) + ', награду начисляет сервер. Кнопки и Enter тоже работают.</p>'
      + '<div class="game-stage" id="sparkStage">'
      + '<div class="game-overlay" id="gameOverlay"><button class="btn btn-primary" type="button" data-action="game-start">Начать раунд</button></div>'
      + '</div>'
      + '<p class="game-status" id="gameStatus" role="status">Осталось: <b id="gameTime">20</b> с · Поймано: <b id="gameCaught">0</b></p>'
      + '</section>'
      + '<section class="panel"><h2>Выложить свою игру</h2>'
        + '<p class="panel-text">Заполни карточку и прикрепи файл — сайт сам определит тип: сборка Unity или на C#/C++ для Windows, HTML-игра, APK для Android или любой другой архив. Игра сразу появится в магазине у всех. Можно и без файла — просто вставить ссылку.</p>'
      + '<form id="publishForm" novalidate>'
      + '<label for="pubTitle">Название игры</label>'
      + '<input id="pubTitle" type="text" maxlength="60" placeholder="Например, Космические коты">'
      + '<label for="pubDesc">Короткое описание</label>'
      + '<textarea id="pubDesc" rows="2" maxlength="200" placeholder="О чём игра — пара предложений"></textarea>'
        + '<label for="pubFile">ZIP с игрой, APK для Android или один HTML-файл</label>'
      + '<input id="pubFile" type="file" accept=".zip,.apk,.html,.htm,application/zip,application/vnd.android.package-archive,text/html" aria-describedby="pubFileHint">'
      + '<p id="fileInfo" class="file-info" role="status" hidden></p>'
        + '<p id="pubFileHint" class="field-hint">Файл загружается на общий сервер (до 45 МБ) — его смогут скачать все посетители с любого устройства. HTML-игра сразу откроется в браузере по кнопке «Играть в браузере», а APK можно будет скачать и установить на телефон с Android.</p>'
      + '<label for="pubUrl">… или ссылка на скачивание</label>'
      + '<input id="pubUrl" type="url" maxlength="300" placeholder="https://…" inputmode="url" autocomplete="url">'
      + '<label for="pubPrice">Цена в рублях (от 100 ₽)</label>'
      + '<input id="pubPrice" type="text" inputmode="decimal" autocomplete="off" placeholder="Например, 100" aria-describedby="pubPriceHint">'
      + '<p id="pubPriceHint" class="field-hint">Минимальная цена — 100 ₽. Бесплатно выложить нельзя: минимальная игра — 100 ₽.</p>'
      + '<p id="publishError" class="field-error" role="alert" hidden></p>'
      + '<div class="form-actions"><button class="btn btn-primary" type="submit">Выложить в магазин</button></div>'
      + '</form></section>'
      + '<section class="panel"><h2>Мои игры в магазине</h2><ul class="my-games" id="myGamesList">' + gamesHtml + '</ul></section>'
      + '<section class="panel"><h2>Посетители сайта</h2>' + visitorsHtml + '</section>'
      + '<section class="panel"><h2>Вход через Google</h2>' + googleHtml + '</section>';
  }

  var pickedFile = null;
  var pickedKind = '';
  var pickedEntries = null;

  function renderAccount() {
    var root = document.getElementById('accountRoot');
    if (!root) return;
    stopRound();
    pickedFile = null;
    pickedKind = '';
    pickedEntries = null;
    if (!state.session) { root.innerHTML = signupHtml(); return; }
    root.innerHTML = accountHtml();
  }

  function setErr(id, text, bad) {
    var el = document.getElementById(id);
    if (el) { el.textContent = text; el.hidden = false; }
    if (bad) { bad.setAttribute('aria-invalid', 'true'); bad.focus(); }
  }

  function clearErr(id) {
    var el = document.getElementById(id);
    if (el && !el.hidden) { el.hidden = true; el.textContent = ''; }
  }

  async function handleSignup() {
    var n = document.getElementById('signupName');
    var e = document.getElementById('signupEmail');
    var pw = document.getElementById('signupPass');
    if (!n || !e || !pw) return;
    [n, e, pw].forEach(function (el) { el.removeAttribute('aria-invalid'); });
    clearErr('signupError');
    var name = n.value.replace(/\s+/g, ' ').trim();
    var email = e.value.trim();
    var pass = pw.value;
    email = email.replace(/\s+/g, '').toLowerCase();
    e.value = email;
    if (name.length < 2) return setErr('signupError', 'Напиши имя или ник — хотя бы 2 символа.', n);
    if (name.length > 40) return setErr('signupError', 'Имя слишком длинное — до 40 символов.', n);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return setErr('signupError', 'Проверь почту: нужен адрес вида name@example.com.', e);
    if (pass.length < 6) return setErr('signupError', 'Пароль слишком короткий: нужно минимум 6 символов.', pw);
    var btn = document.querySelector('#signupForm button[type=submit]');
    if (btn) { btn.disabled = true; btn.textContent = 'Создаю аккаунт…'; }
    try {
      var res = await fetchOnce(SUPABASE_URL + '/auth/v1/signup', {
        method: 'POST',
        headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email, password: pass, data: { name: name } })
      }, 20000);
      var data = null;
      try { data = await res.json(); } catch (er) {}
      if (!res.ok) { if (btn) { btn.disabled = false; btn.textContent = 'Создать аккаунт'; } return setErr('signupError', authErrorText(data, res.status), null); }
      if (!data || !data.access_token) {
        if (btn) { btn.disabled = false; btn.textContent = 'Создать аккаунт'; }
        setErr('signupError', 'Аккаунт создан и сохранён на сервере, но автоматический вход не сработал — зайди по этой же почте и паролю во втором поле «Вход».', null);
        return;
      }
      setSession(data);
      renderAll();
      toast('Аккаунт создан. Добро пожаловать, ' + name + '!');
      refreshData().then(function () { maybeShowStreak(false); });
    } catch (er) {
      if (btn) { btn.disabled = false; btn.textContent = 'Создать аккаунт'; }
      setErr('signupError', 'Сервер не ответил или пропал интернет. Проверь соединение и нажми «Создать аккаунт» ещё раз именно с этой почтой — если аккаунт уже создался, сайт подскажет войти.', null);
    }
  }

  async function handleLogin() {
    var e = document.getElementById('loginEmail');
    var pw = document.getElementById('loginPass');
    if (!e || !pw) return;
    [e, pw].forEach(function (el) { el.removeAttribute('aria-invalid'); });
    clearErr('loginError');
    var email = e.value.replace(/\s+/g, '').toLowerCase();
    e.value = email;
    var pass = pw.value;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return setErr('loginError', 'Проверь почту: нужен адрес вида name@example.com.', e);
    if (!pass) return setErr('loginError', 'Введи пароль.', pw);
    var btn = document.querySelector('#loginForm button[type=submit]');
    if (btn) { btn.disabled = true; btn.textContent = 'Вхожу…'; }
    try {
      var res = await fetchOnce(SUPABASE_URL + '/auth/v1/token?grant_type=password', {
        method: 'POST',
        headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email, password: pass })
      }, 20000);
      var data = null;
      try { data = await res.json(); } catch (er) {}
      if (!res.ok || !setSession(data)) {
        if (btn) { btn.disabled = false; btn.textContent = 'Войти'; }
        fetchOnce(SUPABASE_URL + '/rest/v1/rpc/log_failed_login', {
          method: 'POST',
          headers: restHeaders(null, { 'Content-Type': 'application/json' }),
          body: JSON.stringify({ p_email: email })
        }, 6000).catch(function () {});
        return setErr('loginError', authErrorText(data, res.status), null);
      }
      renderAll();
      toast('С возвращением!');
      logEvent('login');
      refreshData().then(function () { maybeShowStreak(false); });
    } catch (er) {
      if (btn) { btn.disabled = false; btn.textContent = 'Войти'; }
      setErr('loginError', 'Сервер не ответил или пропал интернет — проверь соединение и попробуй войти ещё раз.', null);
    }
  }

  function logout() {
    clearLocalSession();
    state.visitors = null;
    try { localStorage.removeItem('multitool-local-backup-v1'); } catch (e) {}
    renderAll();
    toast('Ты вышла из аккаунта. Данные аккаунта хранятся на сервере — войти можно на любом устройстве.');
  }

  async function handlePublish() {
    var tEl = document.getElementById('pubTitle');
    var dEl = document.getElementById('pubDesc');
    var uEl = document.getElementById('pubUrl');
    var pEl = document.getElementById('pubPrice');
    if (!tEl || !dEl || !uEl || !pEl) return;
    [tEl, dEl, uEl, pEl].forEach(function (el) { el.removeAttribute('aria-invalid'); });
    clearErr('publishError');
    var title = tEl.value.replace(/\s+/g, ' ').trim();
    var desc = dEl.value.replace(/\s+/g, ' ').trim();
    var file = pickedFile;
    var url = parseHttpUrl(uEl.value);
    var priceRaw = String(pEl.value).trim();
    var price = parseRub(priceRaw);
    if (title.length < 2) return setErr('publishError', 'Напиши название игры — хотя бы 2 символа.', tEl);
    if (title.length > 60) return setErr('publishError', 'Название слишком длинное — до 60 символов.', tEl);
    if (desc.length > 200) return setErr('publishError', 'Описание слишком длинное — до 200 символов.', dEl);
    if (price === null || price < MIN_PRICE || price > MAX_PRICE) {
      return setErr('publishError', 'Минимальная цена игры — 100 ₽. Впиши цену в рублях числом, например 100 или 250 (максимум 100 000 ₽).', pEl);
    }
    if (!file && !url) {
      return setErr('publishError', String(uEl.value).trim() !== ''
        ? 'Ссылка должна начинаться с http:// или https:// и вести на сайт — например, https://example.com/igra.zip'
        : 'Прикрепи ZIP или APK-файл с игрой либо вставь ссылку на скачивание — например, https://example.com/igra.zip', uEl);
    }
    var s = await ensureSession();
    if (!s) return setErr('publishError', 'Сессия истекла — войди заново.', null);

    var id = uuid();
    var kind = file ? (pickedKind || 'archive') : 'link';
    var uploaded = [];
    var submitBtn = document.querySelector('#publishForm button[type=submit]');
    if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'Загружаю…'; }

    var row = {
      id: id,
      author: s.user.id,
      author_name: (state.profile && state.profile.name) || '',
      title: title,
      description: desc,
      price: price,
      kind: kind,
      url: url || '',
      file_name: file ? file.name : '',
      file_size: file ? file.size : 0
    };

    try {
      if (file) {
        var isZip = /\.zip$/i.test(file.name);
        var isApk = /\.apk$/i.test(file.name);
        var buf = await file.arrayBuffer();
        if (isApk) {
          var apkPath = s.user.id + '/' + id + '/game/game.apk';
          var apkType = 'application/vnd.android.package-archive';
          await uploadToStorage(apkPath, new Blob([buf], { type: apkType }), apkType);
          uploaded.push(apkPath);
          row.kind = 'android';
          row.file_path = apkPath;
        } else if (!isZip) {
          var base = s.user.id + '/' + id + '/game/';
          var fpath = base + 'index.html';
          await uploadToStorage(fpath, new Blob([buf], { type: 'text/html; charset=utf-8' }), 'text/html; charset=utf-8');
          uploaded.push(fpath);
          row.file_path = fpath;
          if (kind === 'html') {
            row.html_path = fpath;
            var one = new ArrayBuffer(buf.byteLength);
            new Uint8Array(one).set(new Uint8Array(buf));
            row.html_files = [{ path: 'index.html', type: 'text/html; charset=utf-8', size: buf.byteLength }];
          }
        } else {
          var entries = readZipEntries(buf);
          if (!entries || !entries.length) throw new Error('bad zip');
          var det = detectZipKind(entries);
          kind = det.kind;
          row.kind = kind;
          var base2 = s.user.id + '/' + id + '/game/';
          var zpath = base2 + 'game.zip';
          if (kind === 'html') {
            var files = await extractHtmlFiles(buf, entries, det.prefix);
            if (!files || !files.length) throw new Error('no html files');
            for (var i = 0; i < files.length; i++) {
              var p = base2 + 'html/' + files[i].path;
              await uploadToStorage(p, new Blob([files[i].bytes], { type: files[i].type }), files[i].type);
              uploaded.push(p);
            }
            row.html_path = base2 + 'html/index.html';
            row.html_files = files.map(function (f) { return { path: f.path, type: f.type, size: f.bytes.byteLength }; });
          }
          await uploadToStorage(zpath, new Blob([buf], { type: 'application/zip' }), 'application/zip');
          uploaded.push(zpath);
          row.file_path = zpath;
        }
      }
      await insertGame(row);
      pickedFile = null; pickedKind = ''; pickedEntries = null;
      await refreshData();
      toast(file ? ('Игра «' + title + '» выложена в магазин (' + kindLabel(row.kind) + ') — её уже видят все.') : ('Игра «' + title + '» выложена в магазин — её уже видят все.'));
    } catch (e) {
      await deleteStorageObjects(uploaded);
      if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'Выложить в магазин'; }
      setErr('publishError', 'Не получилось выложить игру: проверь интернет и размер файла (до 45 МБ) и попробуй ещё раз.' + (file ? '' : ''), null);
    }
  }

  async function onFilePicked(input) {
    var info = document.getElementById('fileInfo');
    pickedFile = null; pickedKind = ''; pickedEntries = null;
    function failFile(text) {
      if (info) { info.textContent = text; info.className = 'file-info is-error'; info.hidden = false; }
      input.value = '';
    }
    var f = input.files && input.files[0];
    if (!f) { if (info) { info.hidden = true; info.textContent = ''; } return; }
    var name = f.name || '';
    var lower = name.toLowerCase();
    if (!/\.(zip|apk|html|htm)$/.test(lower)) return failFile('Подойдёт ZIP-архив с игрой, APK для Android или один HTML-файл.');
    if (f.size === 0) return failFile('Файл пустой — выбери другой.');
    if (f.size > MAX_UPLOAD) return failFile('Файл больше 45 МБ — сайт не загрузит его на сервер. Укажи ссылку на файл (GitHub Releases, itch.io) вместо файла.');
    var kind = 'html';
    var detail = 'HTML-файл';
    if (/\.apk$/.test(lower)) {
      var head = new Uint8Array(await f.slice(0, 4).arrayBuffer());
      if (head[0] !== 0x50 || head[1] !== 0x4B) return failFile('Это не похоже на APK-файл: переименуй настоящий файл игры (.apk) и выбери его снова.');
      kind = 'android';
      detail = 'APK для Android';
    } else if (!/\.(html|htm)$/.test(lower)) {
      try {
        var buf = await f.arrayBuffer();
        var entries = readZipEntries(buf);
        if (!entries || !entries.length) throw new Error('bad zip');
        var det = detectZipKind(entries);
        kind = det.kind;
        detail = kindLabel(kind) + ' · файлов: ' + det.count;
        pickedEntries = entries;
      } catch (e) {
        return failFile('Не получилось прочитать архив: файл повреждён или это не ZIP.');
      }
    }
    pickedFile = f;
    pickedKind = kind;
    if (info) {
      info.className = 'file-info';
      info.textContent = 'Выбран файл: ' + name + ' · ' + formatSize(f.size) + ' · определено: ' + detail;
      info.hidden = false;
    }
    var tEl = document.getElementById('pubTitle');
    if (tEl && !tEl.value.trim()) tEl.value = suggestTitle(name);
    clearErr('publishError');
  }

  async function deleteGame(id) {
    var g = state.games.filter(function (x) { return x.id === id; })[0];
    if (!g || !isMine(g)) return;
    try {
      var s = await ensureSession();
      if (!s) throw new Error('auth');
      var res = await fetch(SUPABASE_URL + '/rest/v1/games?id=eq.' + encodeURIComponent(id), {
        method: 'DELETE', headers: restHeaders(s.access_token)
      });
      if (!res.ok) throw new Error('delete ' + res.status);
      var paths = [];
      if (g.file_path && String(g.file_path).indexOf(s.user.id + '/' + id + '/') === 0) paths.push(g.file_path);
      if (Array.isArray(g.html_files)) {
        g.html_files.forEach(function (f) { paths.push(s.user.id + '/' + id + '/game/html/' + f.path); });
      }
      await deleteStorageObjects(paths);
      await refreshData();
      toast('Игра «' + g.title + '» убрана из магазина.');
    } catch (e) {
      toast('Не получилось убрать игру — проверь интернет и попробуй ещё раз.');
    }
  }

  /* ── Серия входов ───────────────────────────────── */

  function pad2(n) { return n < 10 ? '0' + n : String(n); }
  function mskDate(offsetDays) { var d = new Date(Date.now() + 3 * 60 * 60 * 1000); d.setUTCDate(d.getUTCDate() - (offsetDays || 0)); return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate()); }

  function nextStreak() {
    var p = state.profile;
    if (!p) return { already: true, count: 0, reward: 0 };
    var today = mskDate(0);
    var last = p.streak_last || '';
    if (last === today) return { already: true, count: p.streak_count || 0, reward: 0 };
    var count = last === mskDate(1) ? (p.streak_count || 0) + 1 : 1;
    return { already: false, count: count, reward: Math.min(10 + (count - 1) * 5, 40) * 100 };
  }

  function maybeShowStreak(force) {
    if (!state.session || !state.profile) return;
    var info = nextStreak();
    if (info.already) {
      if (force) toast('Награда за сегодня уже получена — возвращайся завтра!');
      return;
    }
    var dayEl = document.getElementById('streakDay');
    var amountEl = document.getElementById('streakAmount');
    var textEl = document.getElementById('streakText');
    var modal = document.getElementById('streakModal');
    if (!dayEl || !amountEl || !textEl || !modal) return;
    dayEl.textContent = String(info.count);
    amountEl.textContent = rub(info.reward);
    textEl.textContent = info.count <= 1
      ? 'Сегодня первый день серии. Заходи на сайт каждый день — награда будет расти.'
      : 'Ты заходишь ' + info.count + '-й день подряд. Награда растёт с каждым днём серии — не прерывай её!';
    modal.hidden = false;
    var btn = modal.querySelector('[data-action="streak-claim"]');
    if (btn) btn.focus();
  }

  function hideStreak() {
    var modal = document.getElementById('streakModal');
    if (modal) modal.hidden = true;
  }

  async function claimStreak() {
    var info = nextStreak();
    hideStreak();
    if (info.already) return;
    try {
      var res = await rpc('claim_streak');
      if (res && res.ok) {
        await loadProfile();
        renderAll();
        toast('Награда за вход получена: +' + rub(res.reward) + '. Серия — ' + res.count + ' дн.');
      } else if (res && res.already) {
        await loadProfile();
        renderAll();
      } else {
        toast('Не получилось забрать награду — попробуй ещё раз.');
      }
    } catch (e) {
      toast('Нет связи с сервером — попробуй ещё раз.');
    }
  }

  /* ── Мини-игра «Ловец искр» ─────────────────────── */

  var game = { running: false, caught: 0, spawnTimer: 0, endTimer: 0, tickTimer: 0, startedAt: 0 };
  var DEFAULT_STATUS = 'Осталось: <b id="gameTime">' + Math.round(ROUND_MS / 1000) + '</b> с · Поймано: <b id="gameCaught">0</b>';

  function stageEl() { return document.getElementById('sparkStage'); }

  function updateGameStatus() {
    var c = document.getElementById('gameCaught');
    if (c) c.textContent = String(game.caught);
    var t = document.getElementById('gameTime');
    if (t && game.running) {
      var left = Math.max(0, Math.ceil((ROUND_MS - (Date.now() - game.startedAt)) / 1000));
      t.textContent = String(left);
    }
  }

  function spawnSpark() {
    var stage = stageEl();
    if (!stage || !game.running) return;
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'spark-btn';
    btn.setAttribute('aria-label', 'Поймать искру');
    btn.title = 'Поймать искру';
    var inner = document.createElement('i');
    inner.setAttribute('aria-hidden', 'true');
    btn.appendChild(inner);
    var leftPct = 4 + Math.random() * 84;
    btn.style.left = 'calc(' + leftPct.toFixed(1) + '% - 23px)';
    btn.style.animationDuration = (2.9 + Math.random() * 1.1).toFixed(2) + 's';
    btn.addEventListener('click', function () { catchSpark(btn); });
    btn.addEventListener('animationend', function () {
      if (btn.parentNode && !btn.classList.contains('caught')) btn.parentNode.removeChild(btn);
    });
    stage.appendChild(btn);
  }

  function catchSpark(btn) {
    if (!game.running || btn.classList.contains('caught')) return;
    game.caught++;
    btn.style.top = getComputedStyle(btn).top;
    btn.classList.add('caught');
    setTimeout(function () { if (btn.parentNode) btn.parentNode.removeChild(btn); }, 200);
    updateGameStatus();
  }

  function stopRound() {
    game.running = false;
    clearInterval(game.spawnTimer);
    clearTimeout(game.endTimer);
    clearInterval(game.tickTimer);
    game.spawnTimer = game.endTimer = game.tickTimer = 0;
    var stage = stageEl();
    if (!stage) return;
    Array.prototype.forEach.call(stage.querySelectorAll('.spark-btn'), function (el) { el.remove(); });
    var overlay = document.getElementById('gameOverlay');
    if (overlay) {
      overlay.hidden = false;
      overlay.innerHTML = '<button class="btn btn-primary" type="button" data-action="game-start">Начать раунд</button>';
    }
    var status = document.getElementById('gameStatus');
    if (status) status.innerHTML = DEFAULT_STATUS;
  }

  function startRound() {
    var stage = stageEl();
    if (!stage) return;
    if (!state.session) { toast('Сначала создай аккаунт или войди — награда начисляется на баланс.'); return; }
    if (game.running) return;
    stopRound();
    game.running = true;
    game.caught = 0;
    game.startedAt = Date.now();
    var overlay = document.getElementById('gameOverlay');
    if (overlay) overlay.hidden = true;
    var status = document.getElementById('gameStatus');
    if (status) status.innerHTML = DEFAULT_STATUS;
    spawnSpark();
    game.spawnTimer = setInterval(spawnSpark, 430);
    game.tickTimer = setInterval(updateGameStatus, 200);
    game.endTimer = setTimeout(finishRound, ROUND_MS);
  }

  async function finishRound() {
    if (!game.running) return;
    var caught = game.caught;
    stopRound();
    var status = document.getElementById('gameStatus');
    var overlay = document.getElementById('gameOverlay');
    var reward = caught * SPARK_REWARD;
    var tooFast = false;
    try {
      var res = await rpc('add_game_reward', { p_caught: caught });
      if (res && res.ok) reward = res.reward;
      else if (res && res.error === 'too_fast') { reward = 0; tooFast = true; }
      if (state.profile && res && typeof res.balance === 'number') state.profile.balance = res.balance;
    } catch (e) { /* баланс обновим при следующей загрузке */ }
    if (overlay) {
      overlay.hidden = false;
      overlay.innerHTML = '<div class="game-result"><strong>+' + esc(rub(reward)) + '</strong><span>Поймано искр: ' + caught + (tooFast ? ' · рано, подожди 15 секунд' : '') + '</span></div>'
        + '<button class="btn btn-primary" type="button" data-action="game-start">Играть ещё</button>';
    }
    if (status) status.textContent = tooFast
      ? 'Раунд окончен: поймано ' + caught + ' · награда не начислена — играй не чаще раза в 15 секунд.'
      : 'Раунд окончен: поймано ' + caught + ' · начислено +' + rub(reward) + '.';
    updateChrome();
  }

  /* ── Сброс локальных данных этого браузера ──────── */

  var resetBtn = document.getElementById('resetAllBtn');

  function disarmReset() {
    if (!resetBtn) return;
    resetBtn.removeAttribute('data-armed');
    resetBtn.textContent = 'Сбросить вход в этом браузере';
  }

  function onResetClick() {
    if (!resetBtn) return;
    if (resetBtn.getAttribute('data-armed') !== '1') {
      resetBtn.setAttribute('data-armed', '1');
      resetBtn.textContent = 'Нажми ещё раз: сбросится только локальная копия, аккаунт на сервере останется';
      return;
    }
    disarmReset();
    state.session = null;
    try { localStorage.removeItem(SESSION_KEY); localStorage.removeItem('multitool-local-backup-v1'); } catch (e) {}
    hideStreak();
    refreshData();
    renderView();
    toast('Локальные данные сброшены. Аккаунт и игры на сервере не тронуты.');
  }

  /* ── События ────────────────────────────────────── */

  document.addEventListener('click', function (e) {
    var target = e.target && e.target.closest ? e.target.closest('[data-action]') : null;
    if (!target) return;
    var action = target.getAttribute('data-action');
    var id = target.getAttribute('data-id');
    if (action === 'buy') buyGame(id);
    else if (action === 'game-start') startRound();
    else if (action === 'streak-claim') claimStreak();
    else if (action === 'streak-later') hideStreak();
    else if (action === 'open-streak') maybeShowStreak(true);
    else if (action === 'logout') logout();
    else if (action === 'delete-game') deleteGame(id);
    else if (action === 'goto-account') { location.hash = '#account'; }
    else if (action === 'reset-progress') onResetClick();
    else if (action === 'reload-catalog') { state.catalogError = false; state.catalogLoaded = false; renderShop(); refreshData(); }
    else if (action === 'toggle-pass') {
      var inp = document.getElementById(target.getAttribute('data-target'));
      if (!inp) return;
      var show = inp.type === 'password';
      inp.type = show ? 'text' : 'password';
      target.textContent = show ? 'Скрыть пароль' : 'Показать пароль';
    }
  });

  document.addEventListener('submit', function (e) {
    var f = e.target;
    if (!f || !f.id) return;
    if (f.id === 'signupForm') { e.preventDefault(); handleSignup(); }
    else if (f.id === 'loginForm') { e.preventDefault(); handleLogin(); }
    else if (f.id === 'publishForm') { e.preventDefault(); handlePublish(); }
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      var modal = document.getElementById('streakModal');
      if (modal && !modal.hidden) hideStreak();
    }
  });

  document.addEventListener('change', function (e) {
    var t = e.target;
    if (t && t.id === 'pubFile') onFilePicked(t);
  });

  document.addEventListener('input', function (e) {
    var t = e.target;
    if (!t || !t.id) return;
    var errId = null;
    if (t.id === 'signupName' || t.id === 'signupEmail' || t.id === 'signupPass') errId = 'signupError';
    else if (t.id === 'loginEmail' || t.id === 'loginPass') errId = 'loginError';
    else if (t.id === 'pubTitle' || t.id === 'pubDesc' || t.id === 'pubUrl' || t.id === 'pubPrice') errId = 'publishError';
    if (!errId) return;
    t.removeAttribute('aria-invalid');
    clearErr(errId);
  });

  /* ── Запуск ─────────────────────────────────────── */

  function renderAll() {
    renderShop();
    renderLibrary();
    renderAccount();
    updateChrome();
  }

  window.addEventListener('hashchange', renderView);

  function loadStoredSession() {
    try {
      var raw = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
      if (raw && raw.access_token && raw.user && raw.user.id) state.session = raw;
    } catch (e) { state.session = null; }
  }

  loadStoredSession();
  renderView();
  updateChrome();
  refreshData().then(function () {
    if (state.session) logEvent('visit');
    maybeShowStreak(false);
  });
})();
