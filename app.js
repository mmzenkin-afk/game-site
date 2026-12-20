(function () {
  'use strict';

  var KEY = 'multitool-platform-v1';
  var ROUND_MS = 20000;
  var SPARK_REWARD = 2;

  var BASE_GAMES = [{
    id: 'teardown-city',
    title: 'Teardown City',
    desc: 'Песочница с разрушаемой физикой от первого лица: кувалда, дробовик, РПГ и гравипушка, город, деревня и смена погоды.',
    url: 'TeardownCity-Windows-v1.0.zip',
    price: 0,
    own: true,
    cover: 'screenshots/screen-city.jpg',
    kind: 'unity',
    size: 33213279
  }, {
    id: 'demo-runner',
    title: 'Неоновый бегун',
    desc: 'Демо-карточка для витрины: пример платной игры за валюту. Файла для скачивания у неё пока нет — она показывает, как устроена покупка.',
    url: '',
    price: 5,
    own: false,
    demo: true
  }, {
    id: 'demo-garden',
    title: 'Пиксельный огород',
    desc: 'Ещё одна демо-карточка подороже: пример игры за 20 валюты. Файла для скачивания тоже нет.',
    url: '',
    price: 20,
    own: false,
    demo: true
  }];

  function freshState() {
    return { currency: 'искр', account: null, balance: 0, streak: { lastClaim: '', count: 0 }, library: ['teardown-city'], games: [] };
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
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

  /* ── Файлы: ZIP-разбор, типы сборок, IndexedDB ──── */

  var DB_NAME = 'multitool-files-v1';
  var MAX_FILE_BYTES = 200 * 1024 * 1024;

  function kindLabel(kind) {
    if (kind === 'unity') return 'Unity · Windows';
    if (kind === 'html') return 'HTML-игра';
    if (kind === 'android') return 'Android';
    if (kind === 'windows') return 'Windows';
    if (kind === 'archive') return 'Архив';
    return 'по ссылке';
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
    for (var i = 0; i < entries.length && picked.length < 1200; i++) {
      var e = entries[i];
      var name = e.name.replace(/\\/g, '/').replace(/^\.?\/+/, '');
      if (!name || /\/$/.test(name)) continue;
      if (prefix && name.indexOf(prefix) !== 0) continue;
      var rel = prefix ? name.slice(prefix.length) : name;
      if (!rel || rel.charAt(0) === '/' || rel.indexOf('..') !== -1) continue;
      if (/^__MACOSX\//.test(name) || /(^|\/)\.DS_Store$/.test(name)) continue;
      if (e.size > 80 * 1024 * 1024) continue;
      total += e.size;
      if (total > 220 * 1024 * 1024) return Promise.reject(new Error('too big'));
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

  function openFilesDb() {
    return new Promise(function (resolve, reject) {
      if (typeof indexedDB === 'undefined') { reject(new Error('no idb')); return; }
      var req = null;
      try { req = indexedDB.open(DB_NAME, 1); } catch (e) { reject(e); return; }
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains('zips')) db.createObjectStore('zips', { keyPath: 'gameId' });
        if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: ['gameId', 'path'] });
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error('idb open failed')); };
    });
  }

  function idbPutZip(gameId, name, blob) {
    return openFilesDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction('zips', 'readwrite');
        tx.objectStore('zips').put({ gameId: gameId, name: name, blob: blob });
        tx.oncomplete = function () { db.close(); resolve(); };
        tx.onerror = function () { db.close(); reject(tx.error); };
        tx.onabort = function () { db.close(); reject(tx.error); };
      });
    });
  }

  function idbGetZip(gameId) {
    return openFilesDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction('zips', 'readonly');
        var rq = tx.objectStore('zips').get(gameId);
        rq.onsuccess = function () { db.close(); resolve(rq.result || null); };
        rq.onerror = function () { db.close(); reject(rq.error); };
      });
    });
  }

  function idbPutFiles(gameId, records) {
    return openFilesDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction('files', 'readwrite');
        var store = tx.objectStore('files');
        for (var i = 0; i < records.length; i++) {
          store.put({ gameId: gameId, path: records[i].path, type: records[i].type, bytes: records[i].bytes });
        }
        tx.oncomplete = function () { db.close(); resolve(); };
        tx.onerror = function () { db.close(); reject(tx.error); };
        tx.onabort = function () { db.close(); reject(tx.error); };
      });
    });
  }

  function idbDeleteGame(gameId) {
    return openFilesDb().then(function (db) {
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction(['zips', 'files'], 'readwrite');
          tx.objectStore('zips').delete(gameId);
          tx.objectStore('files').delete(IDBKeyRange.bound([gameId, ''], [gameId, '\uffff']));
          tx.oncomplete = function () { db.close(); resolve(); };
          tx.onerror = function () { db.close(); resolve(); };
        } catch (e) { db.close(); resolve(); }
      });
    }).catch(function () {});
  }

  function idbReset() {
    return openFilesDb().then(function (db) {
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction(['zips', 'files'], 'readwrite');
          tx.objectStore('zips').clear();
          tx.objectStore('files').clear();
          tx.oncomplete = function () { db.close(); resolve(); };
          tx.onerror = function () { db.close(); resolve(); };
        } catch (e) { db.close(); resolve(); }
      });
    }).catch(function () {});
  }

  var storageOk = true;
  try { localStorage.setItem(KEY + '-probe', '1'); localStorage.removeItem(KEY + '-probe'); } catch (e) { storageOk = false; }

  var state = freshState();

  if (storageOk) {
    try {
      var raw = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (raw && typeof raw === 'object') {
        if (typeof raw.currency === 'string' && raw.currency.trim()) state.currency = raw.currency.trim().slice(0, 24);
        if (raw.account && typeof raw.account === 'object' && typeof raw.account.name === 'string' && raw.account.name.trim()) {
          state.account = { name: raw.account.name.slice(0, 40), email: String(raw.account.email || '').slice(0, 80), createdAt: String(raw.account.createdAt || '') };
        }
        if (typeof raw.balance === 'number' && isFinite(raw.balance) && raw.balance >= 0) state.balance = Math.floor(raw.balance);
        if (raw.streak && typeof raw.streak === 'object') {
          state.streak = {
            lastClaim: typeof raw.streak.lastClaim === 'string' ? raw.streak.lastClaim : '',
            count: typeof raw.streak.count === 'number' && raw.streak.count >= 0 ? Math.floor(raw.streak.count) : 0
          };
        }
        if (Array.isArray(raw.library)) {
          state.library = raw.library.filter(function (x) { return typeof x === 'string'; });
        }
        if (Array.isArray(raw.games)) {
          state.games = raw.games
            .filter(function (g) { return g && typeof g.id === 'string' && /^own-[a-z0-9]+$/.test(g.id) && typeof g.title === 'string'; })
            .map(function (g) {
              return {
                id: g.id,
                title: String(g.title).slice(0, 60),
                desc: String(g.desc || '').slice(0, 200),
                url: String(g.url || ''),
                price: Math.max(0, Math.floor(Number(g.price) || 0)),
                own: true,
                createdAt: Number(g.createdAt) || Date.now()
              };
            })
            .filter(function (g) { return parseHttpUrl(g.url) !== null; });
        }
      }
    } catch (e) { /* повреждённые данные — начинаем с чистого состояния */ }
  }
  if (state.library.indexOf('teardown-city') === -1) state.library.unshift('teardown-city');

  function save() {
    if (!storageOk) return;
    try { localStorage.setItem(KEY, JSON.stringify(state)); }
    catch (e) { storageOk = false; }
  }

  function catalog() { return BASE_GAMES.concat(state.games); }

  function findGame(id) {
    var all = catalog();
    for (var i = 0; i < all.length; i++) { if (all[i].id === id) return all[i]; }
    return null;
  }

  function isOwned(id) { return state.library.indexOf(id) !== -1; }

  /* ── Уведомления и верхняя панель ───────────────── */

  var toastTimer = 0;
  function toast(msg) {
    var t = document.getElementById('toast');
    if (!t) return;
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 3400);
  }

  function updateChrome() {
    var bc = document.getElementById('balanceChip');
    if (bc) bc.textContent = String(state.balance);
    Array.prototype.forEach.call(document.querySelectorAll('[data-currency]'), function (n) { n.textContent = state.currency; });
    var wb = document.getElementById('walletBalance');
    if (wb) wb.textContent = String(state.balance);
    var warn = document.getElementById('storageWarn');
    if (warn) warn.hidden = storageOk;
  }

  /* ── Вкладки ────────────────────────────────────── */

  var VIEWS = ['shop', 'library', 'account'];
  var VIEW_TITLES = { shop: 'Магазин', library: 'Библиотека', account: 'Аккаунт' };

  function currentView() {
    var h = (location.hash || '').replace(/^#/, '');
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

  /* ── Магазин ────────────────────────────────────── */

  function priceHtml(price) {
    if (price > 0) return '<span class="price">' + price + ' ' + esc(state.currency) + '</span>';
    return '<span class="price is-free">Бесплатно</span>';
  }

  function coverHtml(g) {
    if (g.cover) {
      return '<img class="card-cover" src="' + esc(g.cover) + '" alt="Обложка игры «' + esc(g.title) + '»" loading="lazy">';
    }
    var letter = esc((String(g.title).trim().charAt(0) || '?').toUpperCase());
    return '<div class="card-cover card-cover--plain" aria-hidden="true">' + letter + '</div>';
  }

  function kindHtml(g) {
    if (!g.kind || g.kind === 'link' || g.demo) return '';
    var s = kindLabel(g.kind);
    if (g.size) s += ' · ' + formatSize(g.size);
    return '<p class="card-kind">' + esc(s) + '</p>';
  }

  function renderShop() {
    var list = document.getElementById('shopList');
    if (!list) return;
    var all = catalog();
    var html = '';
    for (var i = 0; i < all.length; i++) {
      var g = all[i];
      var actions;
      if (isOwned(g.id)) {
        actions = '<span class="owned-tag">В библиотеке</span><a class="btn btn-ghost btn-small" href="#library">Открыть библиотеку</a>';
      } else {
        var label = g.price > 0 ? ('Купить за ' + g.price + ' ' + esc(state.currency)) : 'Получить бесплатно';
        actions = '<button class="btn btn-primary btn-small" type="button" data-action="buy" data-id="' + esc(g.id) + '">' + label + '</button>';
      }
      html += '<li class="card" data-game="' + esc(g.id) + '">'
        + coverHtml(g)
        + '<div class="card-body">'
        + '<div class="card-top"><h3>' + esc(g.title) + (g.own ? '<span class="tag-own">твоя игра</span>' : '') + (g.demo ? '<span class="tag-own tag-demo">демо</span>' : '') + '</h3>' + priceHtml(g.price) + '</div>'
        + kindHtml(g)
        + (g.desc ? '<p class="card-desc">' + esc(g.desc) + '</p>' : '')
        + '<div class="card-actions">' + actions + '</div>'
        + '</div></li>';
    }
    list.innerHTML = html;
    var notice = document.getElementById('shopNotice');
    if (notice && notice.getAttribute('data-sticky') !== '1') { notice.hidden = true; notice.textContent = ''; }
  }

  function showShopNotice(text) {
    var notice = document.getElementById('shopNotice');
    if (!notice) return;
    notice.textContent = text;
    notice.hidden = false;
  }

  function buyGame(id) {
    var g = findGame(id);
    if (!g || isOwned(g.id)) return;
    if (!state.account) {
      showShopNotice('Чтобы покупать игры, сначала создай аккаунт в разделе «Аккаунт» — это займёт полминуты.');
      return;
    }
    if (state.balance < g.price) {
      showShopNotice('Не хватает ' + (g.price - state.balance) + ' ' + state.currency + ': на балансе ' + state.balance + '. Заработай валюту в разделе «Аккаунт» — там мини-игра и награда за серию входов.');
      return;
    }
    state.balance -= g.price;
    state.library.push(g.id);
    save();
    renderAll();
    toast(g.price > 0 ? ('«' + g.title + '» куплена — она уже в библиотеке.') : ('«' + g.title + '» добавлена в библиотеку.'));
  }

  /* ── Библиотека ─────────────────────────────────── */

  function renderLibrary() {
    var list = document.getElementById('libraryList');
    var empty = document.getElementById('libraryEmpty');
    if (!list) return;
    var html = '';
    var count = 0;
    var all = catalog();
    for (var i = 0; i < all.length; i++) {
      var g = all[i];
      if (!isOwned(g.id)) continue;
      count++;
      var actions;
      if (g.demo) {
        actions = '<span class="owned-note">Демо-карточка: файла для скачивания пока нет</span>';
      } else if (g.fileName) {
        actions = '<button class="btn btn-primary btn-small" type="button" data-action="download-local" data-id="' + esc(g.id) + '">Скачать</button>';
        if (g.kind === 'html') {
          actions += '<button class="btn btn-ghost btn-small" type="button" data-action="play-html" data-id="' + esc(g.id) + '">Играть в браузере</button>';
        }
      } else {
        actions = '<a class="btn btn-primary btn-small" href="' + esc(g.url) + '" target="_blank" rel="noopener">Скачать</a>';
      }
      html += '<li class="card" data-game="' + esc(g.id) + '">'
        + coverHtml(g)
        + '<div class="card-body">'
        + '<div class="card-top"><h3>' + esc(g.title) + (g.own ? '<span class="tag-own">твоя игра</span>' : '') + (g.demo ? '<span class="tag-own tag-demo">демо</span>' : '') + '</h3>' + priceHtml(g.price) + '</div>'
        + kindHtml(g)
        + (g.desc ? '<p class="card-desc">' + esc(g.desc) + '</p>' : '')
        + '<div class="card-actions">' + actions + '</div>'
        + '</div></li>';
    }
    list.innerHTML = html;
    if (empty) empty.hidden = count !== 0;
  }

  /* ── Аккаунт ────────────────────────────────────── */

  function signupHtml() {
    return ''
      + '<div class="view-head"><div><h1 class="page-title" id="accountTitle">Аккаунт</h1>'
      + '<p class="page-lead">Создай аккаунт, чтобы копить валюту, покупать игры и выкладывать собственные.</p></div></div>'
      + '<div class="account-grid">'
      + '<section class="panel"><h2>Создать аккаунт</h2>'
      + '<p class="panel-text">Регистрация занимает полминуты и не требует пароля. Аккаунт хранится только в этом браузере.</p>'
      + '<form id="signupForm" novalidate>'
      + '<label for="signupName">Имя или ник</label>'
      + '<input id="signupName" name="name" type="text" maxlength="40" autocomplete="nickname" placeholder="Например, Кот в сапогах">'
      + '<label for="signupEmail">Почта</label>'
      + '<input id="signupEmail" name="email" type="email" maxlength="80" autocomplete="email" placeholder="name@example.com">'
      + '<p id="signupError" class="field-error" role="alert" hidden></p>'
      + '<div class="form-actions"><button class="btn btn-primary" type="submit">Создать аккаунт</button></div>'
      + '</form></section>'
      + '<section class="panel"><h2>Вход через Google</h2>'
      + '<p class="panel-text">Настоящий вход через Google для этого сайта пока не подключён: для него нужны OAuth-клиент в Google Cloud и серверная проверка токена. Без этого кнопка была бы ненастоящей, поэтому она отключена.</p>'
      + '<button class="btn btn-google" type="button" disabled aria-describedby="googleNote">Войти через Google — пока недоступно</button>'
      + '<p id="googleNote" class="field-hint">Когда появится серверная часть и доступ к Google Cloud, вход можно будет включить по-настоящему.</p>'
      + '</section></div>';
  }

  function accountHtml() {
    var acc = state.account;
    var initial = esc((acc.name.replace(/\s+/g, '').charAt(0) || '?').toUpperCase());
    var info = nextStreak();
    var streakLine;
    if (info.already) streakLine = 'Серия входов: ' + state.streak.count + ' дн. подряд · награда за сегодня уже получена';
    else streakLine = 'Награда за вход сегодня: +' + info.reward + ' ' + esc(state.currency) + ' · серия станет ' + info.count + ' дн.';
    var gamesHtml = '';
    if (state.games.length === 0) {
      gamesHtml = '<p class="panel-text" id="myGamesEmpty">Ты пока не выкладывала свои игры. Заполни форму выше — и они появятся здесь и в магазине.</p>';
    } else {
      for (var i = state.games.length - 1; i >= 0; i--) {
        var g = state.games[i];
        gamesHtml += '<li><span><span class="mg-title">' + esc(g.title) + '</span><span class="mg-meta">'
          + (g.price > 0 ? (g.price + ' ' + esc(state.currency)) : 'бесплатно') + '</span></span>'
          + '<button class="btn-link" type="button" data-action="delete-game" data-id="' + esc(g.id) + '">Убрать из магазина</button></li>';
      }
    }
    return ''
      + '<div class="view-head"><div><h1 class="page-title" id="accountTitle">Аккаунт</h1>'
      + '<p class="page-lead">Кошелёк, серия входов, мини-игра и твои игры — всё в одном месте.</p></div></div>'
      + '<div class="account-grid">'
      + '<section class="panel">'
      + '<div class="account-head"><span class="avatar" aria-hidden="true">' + initial + '</span>'
      + '<div><h2 id="accName">' + esc(acc.name) + '</h2><p class="panel-text" id="accMeta">' + esc(acc.email) + (acc.createdAt ? ' · с ' + esc(acc.createdAt) : '') + '</p></div>'
      + '<button class="btn-link" type="button" data-action="logout">Выйти</button></div>'
      + '<div class="wallet-balance"><span class="wallet-label">Баланс</span><strong id="walletBalance">' + state.balance + '</strong><span data-currency>' + esc(state.currency) + '</span></div>'
      + '<p class="streak-line" id="streakLine">' + streakLine + '</p>'
      + (info.already ? '' : '<button class="btn btn-ghost btn-small" type="button" data-action="open-streak">Забрать награду за вход</button>')
      + '</section>'
      + '<section class="panel"><h2>Название валюты</h2>'
      + '<p class="panel-text">Придумай название — оно подставляется везде, где написано «10 …». Удобнее в форме родительного падежа: «монет», «кредитов», «самоцветов».</p>'
      + '<form id="currencyForm" novalidate><label for="currencyInput">Валюта (форма «10 …»)</label>'
      + '<div class="inline-row"><input id="currencyInput" type="text" maxlength="24" autocomplete="off" value="' + esc(state.currency) + '"><button class="btn btn-primary btn-small" type="submit">Сохранить</button></div>'
      + '<p id="currencyError" class="field-error" role="alert" hidden></p></form>'
      + '</section></div>'
      + '<section class="panel"><h2>Мини-игра «Ловец искр»</h2>'
      + '<p class="panel-text">Искры падают сверху — успей кликнуть или тапнуть по каждой, пока она не улетела вниз. Раунд длится 20 секунд, каждая пойманная искра приносит +' + SPARK_REWARD + ' ' + esc(state.currency) + '. Кнопки и Enter тоже работают.</p>'
      + '<div class="game-stage" id="sparkStage">'
      + '<div class="game-overlay" id="gameOverlay"><button class="btn btn-primary" type="button" data-action="game-start">Начать раунд</button></div>'
      + '</div>'
      + '<p class="game-status" id="gameStatus" role="status">Осталось: <b id="gameTime">20</b> с · Поймано: <b id="gameCaught">0</b></p>'
      + '</section>'
      + '<section class="panel"><h2>Выложить свою игру</h2>'
      + '<p class="panel-text">Заполни карточку и прикрепи файл — сайт сам определит тип: сборка Unity для Windows, HTML-игра (запускается прямо в браузере), APK или любой другой архив. Можно и без файла — просто вставить ссылку.</p>'
      + '<form id="publishForm" novalidate>'
      + '<label for="pubTitle">Название игры</label>'
      + '<input id="pubTitle" type="text" maxlength="60" placeholder="Например, Космические коты">'
      + '<label for="pubDesc">Короткое описание</label>'
      + '<textarea id="pubDesc" rows="2" maxlength="200" placeholder="О чём игра — пара предложений"></textarea>'
      + '<label for="pubFile">ZIP-файл с игрой или один HTML-файл</label>'
      + '<input id="pubFile" type="file" accept=".zip,.html,.htm,application/zip,text/html" aria-describedby="pubFileHint">'
      + '<p id="fileInfo" class="file-info" role="status" hidden></p>'
      + '<p id="pubFileHint" class="field-hint">Файл до 200 МБ остаётся в этом браузере — скачать его сможет тот, кто откроет сайт на этом устройстве. Чтобы игру могли скачать все друзья, загрузи файл на GitHub (или itch.io) и вставь ссылку вместо файла.</p>'
      + '<label for="pubUrl">… или ссылка на скачивание</label>'
      + '<input id="pubUrl" type="url" maxlength="300" placeholder="https://…" inputmode="url" autocomplete="url">'
      + '<label for="pubPrice">Цена (0 — бесплатно)</label>'
      + '<input id="pubPrice" type="number" min="0" max="10000" step="1" value="0" inputmode="numeric">'
      + '<p id="publishError" class="field-error" role="alert" hidden></p>'
      + '<div class="form-actions"><button class="btn btn-primary" type="submit">Выложить в магазин</button></div>'
      + '</form></section>'
      + '<section class="panel"><h2>Мои игры в магазине</h2><ul class="my-games" id="myGamesList">' + gamesHtml + '</ul></section>';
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
    if (!state.account) { root.innerHTML = signupHtml(); return; }
    root.innerHTML = accountHtml();
  }

  function handleSignup() {
    var nameEl = document.getElementById('signupName');
    var emailEl = document.getElementById('signupEmail');
    var errEl = document.getElementById('signupError');
    if (!nameEl || !emailEl || !errEl) return;
    var name = nameEl.value.replace(/\s+/g, ' ').trim();
    var email = emailEl.value.trim();
    nameEl.removeAttribute('aria-invalid');
    emailEl.removeAttribute('aria-invalid');
    var err = '';
    if (name.length < 2) { err = 'Напиши имя или ник — хотя бы 2 символа.'; nameEl.setAttribute('aria-invalid', 'true'); nameEl.focus(); }
    else if (name.length > 40) { err = 'Имя слишком длинное — до 40 символов.'; nameEl.setAttribute('aria-invalid', 'true'); nameEl.focus(); }
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { err = 'Проверь почту: нужен адрес вида name@example.com.'; emailEl.setAttribute('aria-invalid', 'true'); emailEl.focus(); }
    if (err) { errEl.textContent = err; errEl.hidden = false; return; }
    state.account = { name: name, email: email, createdAt: todayStr() };
    save();
    renderAll();
    toast('Аккаунт создан. Добро пожаловать, ' + name + '!');
    maybeShowStreak(false);
  }

  function logout() {
    state.account = null;
    save();
    renderAll();
    toast('Ты вышла из аккаунта. Баланс и игры остались в этом браузере.');
  }

  function handleCurrency() {
    var input = document.getElementById('currencyInput');
    var errEl = document.getElementById('currencyError');
    if (!input || !errEl) return;
    var v = input.value.replace(/\s+/g, ' ').trim();
    input.removeAttribute('aria-invalid');
    if (v.length < 1) { errEl.textContent = 'Напиши слово для валюты — например, «монет».'; errEl.hidden = false; input.setAttribute('aria-invalid', 'true'); input.focus(); return; }
    if (v.length > 24) { errEl.textContent = 'Слишком длинное название — до 24 символов.'; errEl.hidden = false; input.setAttribute('aria-invalid', 'true'); input.focus(); return; }
    state.currency = v;
    save();
    renderAll();
    toast('Название валюты сохранено: 10 ' + v + '.');
  }

  async function handlePublish() {
    var tEl = document.getElementById('pubTitle');
    var dEl = document.getElementById('pubDesc');
    var uEl = document.getElementById('pubUrl');
    var pEl = document.getElementById('pubPrice');
    var errEl = document.getElementById('publishError');
    if (!tEl || !dEl || !uEl || !pEl || !errEl) return;
    [tEl, dEl, uEl, pEl].forEach(function (el) { el.removeAttribute('aria-invalid'); });
    var title = tEl.value.replace(/\s+/g, ' ').trim();
    var desc = dEl.value.replace(/\s+/g, ' ').trim();
    var file = pickedFile;
    var url = parseHttpUrl(uEl.value);
    var priceRaw = String(pEl.value).trim();
    var price = Number(priceRaw);
    var err = '', bad = null;
    if (title.length < 2) { err = 'Напиши название игры — хотя бы 2 символа.'; bad = tEl; }
    else if (title.length > 60) { err = 'Название слишком длинное — до 60 символов.'; bad = tEl; }
    else if (desc.length > 200) { err = 'Описание слишком длинное — до 200 символов.'; bad = dEl; }
    else if (priceRaw === '' || !isFinite(price) || Math.floor(price) !== price || price < 0 || price > 10000) { err = 'Цена — целое число от 0 до 10 000. 0 значит «бесплатно».'; bad = pEl; }
    else if (!file && !url) {
      err = String(uEl.value).trim() !== ''
        ? 'Ссылка должна начинаться с http:// или https:// и вести на сайт — например, https://example.com/igra.zip'
        : 'Прикрепи ZIP-файл с игрой или вставь ссылку на скачивание — например, https://example.com/igra.zip';
      bad = uEl;
    }
    if (err) { errEl.textContent = err; errEl.hidden = false; if (bad) { bad.setAttribute('aria-invalid', 'true'); bad.focus(); } return; }

    var game = {
      id: 'own-' + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36),
      title: title, desc: desc, url: url || '', price: price, own: true, createdAt: Date.now(),
      kind: file ? (pickedKind || 'archive') : 'link',
      fileName: file ? file.name : '',
      size: file ? file.size : 0
    };

    if (file) {
      var submitBtn = document.querySelector('#publishForm button[type=submit]');
      if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'Сохраняю файл…'; }
      try {
        var buf = await file.arrayBuffer();
        var isZip = /\.zip$/i.test(file.name);
        await idbPutZip(game.id, file.name, new Blob([buf], { type: isZip ? 'application/zip' : 'text/html' }));
        if (game.kind === 'html') {
          var files;
          if (!isZip) {
            files = [{ path: 'index.html', type: 'text/html; charset=utf-8', bytes: buf }];
          } else {
            var entries = readZipEntries(buf) || [];
            var det = detectZipKind(entries);
            files = await extractHtmlFiles(buf, entries, det.prefix);
            if (!files || !files.length) throw new Error('no html files');
          }
          await idbPutFiles(game.id, files);
        }
      } catch (e) {
        try { await idbDeleteGame(game.id); } catch (e2) {}
        if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'Выложить в магазин'; }
        errEl.textContent = 'Не получилось сохранить файл в браузере: возможно, архив повреждён или не хватает места. Попробуй другой файл или укажи ссылку.';
        errEl.hidden = false;
        return;
      }
    }

    state.games.push(game);
    state.library.push(game.id);
    save();
    pickedFile = null; pickedKind = ''; pickedEntries = null;
    renderAll();
    toast(file ? ('Игра «' + title + '» выложена в магазин (' + kindLabel(game.kind) + ').') : ('Игра «' + title + '» выложена в магазин.'));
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
    if (!/\.(zip|html|htm)$/.test(lower)) { failFile('Подойдёт ZIP-архив с игрой или один HTML-файл.'); return; }
    if (f.size === 0) { failFile('Файл пустой — выбери другой.'); return; }
    if (f.size > MAX_FILE_BYTES) { failFile('Файл больше 200 МБ — загрузи его на GitHub Releases или itch.io и вставь ссылку вместо файла.'); return; }
    var kind = 'html';
    var detail = 'HTML-файл';
    if (!/\.(html|htm)$/.test(lower)) {
      try {
        var buf = await f.arrayBuffer();
        var entries = readZipEntries(buf);
        if (!entries || !entries.length) throw new Error('bad zip');
        var det = detectZipKind(entries);
        kind = det.kind;
        detail = kindLabel(kind) + ' · файлов: ' + det.count;
        pickedEntries = entries;
      } catch (e) {
        failFile('Не получилось прочитать архив: файл повреждён или это не ZIP.');
        return;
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
    var errEl = document.getElementById('publishError');
    if (errEl && !errEl.hidden) { errEl.hidden = true; errEl.textContent = ''; }
  }

  function downloadLocal(id) {
    idbGetZip(id).then(function (rec) {
      if (!rec || !rec.blob) {
        toast('Файл не найден в этом браузере — его могли загрузить на другом устройстве или удалить.');
        return;
      }
      var url = URL.createObjectURL(rec.blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = rec.name || 'game.zip';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
    }).catch(function () {
      toast('Не получилось достать файл из хранилища браузера.');
    });
  }

  function playHtml(id) {
    if (!findGame(id)) return;
    if (!('serviceWorker' in navigator) || location.protocol === 'file:') {
      toast('Запуск HTML-игр работает на сайте по https. Здесь нажми «Скачать» и открой index.html из архива.');
      return;
    }
    window.open('play.html?id=' + encodeURIComponent(id), '_blank', 'noopener');
  }

  function deleteGame(id) {
    var idx = -1;
    for (var i = 0; i < state.games.length; i++) { if (state.games[i].id === id) { idx = i; break; } }
    if (idx === -1) return;
    var g = state.games[idx];
    state.games.splice(idx, 1);
    var li = state.library.indexOf(id);
    if (li !== -1) state.library.splice(li, 1);
    save();
    idbDeleteGame(id);
    renderAll();
    toast('Игра «' + g.title + '» убрана из магазина.');
  }

  /* ── Серия входов ───────────────────────────────── */

  function pad2(n) { return n < 10 ? '0' + n : String(n); }
  function dateStr(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  function todayStr() { return dateStr(new Date()); }
  function yesterdayStr() { var d = new Date(); d.setDate(d.getDate() - 1); return dateStr(d); }

  function nextStreak() {
    var today = todayStr();
    var st = state.streak || { lastClaim: '', count: 0 };
    if (st.lastClaim === today) return { already: true, count: st.count, reward: 0 };
    var count = st.lastClaim === yesterdayStr() ? st.count + 1 : 1;
    return { already: false, count: count, reward: Math.min(10 + (count - 1) * 5, 40) };
  }

  function maybeShowStreak(force) {
    if (!state.account) return;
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
    amountEl.textContent = String(info.reward);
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

  function claimStreak() {
    var info = nextStreak();
    hideStreak();
    if (info.already) return;
    state.streak = { lastClaim: todayStr(), count: info.count };
    state.balance += info.reward;
    save();
    renderAll();
    toast('Награда за вход получена: +' + info.reward + ' ' + state.currency + '. Серия — ' + info.count + ' дн.');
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
    if (!state.account) { toast('Сначала создай аккаунт — награда начисляется на баланс.'); return; }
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

  function finishRound() {
    if (!game.running) return;
    var caught = game.caught;
    stopRound();
    var reward = caught * SPARK_REWARD;
    state.balance += reward;
    save();
    var status = document.getElementById('gameStatus');
    var overlay = document.getElementById('gameOverlay');
    if (overlay) {
      overlay.hidden = false;
      overlay.innerHTML = '<div class="game-result"><strong>+' + reward + ' ' + esc(state.currency) + '</strong><span>Поймано искр: ' + caught + '</span></div>'
        + '<button class="btn btn-primary" type="button" data-action="game-start">Играть ещё</button>';
    }
    if (status) status.textContent = 'Раунд окончен: поймано ' + caught + ' · начислено +' + reward + ' ' + state.currency + '.';
    updateChrome();
  }

  /* ── Сброс прогресса ────────────────────────────── */

  var resetBtn = document.getElementById('resetAllBtn');

  function disarmReset() {
    if (!resetBtn) return;
    resetBtn.removeAttribute('data-armed');
    resetBtn.textContent = 'Сбросить прогресс';
  }

  function resetProgressNow() {
    state = freshState();
    try { if (storageOk) localStorage.removeItem(KEY); } catch (e) {}
    idbReset();
    disarmReset();
    hideStreak();
    save();
    renderAll();
    renderView();
    toast('Прогресс сброшен: аккаунт, баланс, библиотека и выдуманные игры удалены.');
  }

  function onResetClick() {
    if (!resetBtn) return;
    if (resetBtn.getAttribute('data-armed') !== '1') {
      resetBtn.setAttribute('data-armed', '1');
      resetBtn.textContent = 'Нажми ещё раз, чтобы точно сбросить';
      return;
    }
    resetProgressNow();
  }

  /* ── События ────────────────────────────────────── */

  document.addEventListener('click', function (e) {
    var target = e.target && e.target.closest ? e.target.closest('[data-action]') : null;
    if (!target) return;
    var action = target.getAttribute('data-action');
    var id = target.getAttribute('data-id');
    if (action === 'buy') buyGame(id);
    else if (action === 'download-local') downloadLocal(id);
    else if (action === 'play-html') playHtml(id);
    else if (action === 'game-start') startRound();
    else if (action === 'streak-claim') claimStreak();
    else if (action === 'streak-later') hideStreak();
    else if (action === 'open-streak') maybeShowStreak(true);
    else if (action === 'logout') logout();
    else if (action === 'delete-game') deleteGame(id);
    else if (action === 'reset-progress') onResetClick();
  });

  document.addEventListener('submit', function (e) {
    var f = e.target;
    if (!f || !f.id) return;
    if (f.id === 'signupForm') { e.preventDefault(); handleSignup(); }
    else if (f.id === 'publishForm') { e.preventDefault(); handlePublish(); }
    else if (f.id === 'currencyForm') { e.preventDefault(); handleCurrency(); }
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
    if (t.id === 'signupName' || t.id === 'signupEmail') errId = 'signupError';
    else if (t.id === 'pubTitle' || t.id === 'pubDesc' || t.id === 'pubUrl' || t.id === 'pubPrice') errId = 'publishError';
    else if (t.id === 'currencyInput') errId = 'currencyError';
    if (!errId) return;
    t.removeAttribute('aria-invalid');
    var errEl = document.getElementById(errId);
    if (errEl && !errEl.hidden) { errEl.hidden = true; errEl.textContent = ''; }
  });

  /* ── Запуск ─────────────────────────────────────── */

  function renderAll() {
    renderShop();
    renderLibrary();
    renderAccount();
    updateChrome();
  }

  window.addEventListener('hashchange', renderView);

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(function () {});
  }

  renderAll();
  renderView();
  maybeShowStreak(false);
})();
