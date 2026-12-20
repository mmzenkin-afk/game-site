'use strict';

var DB_NAME = 'multitool-files-v1';

self.addEventListener('install', function () {
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil(self.clients.claim());
});

function openDb() {
  return new Promise(function (resolve, reject) {
    var req = indexedDB.open(DB_NAME);
    req.onupgradeneeded = function () {
      var db = req.result;
      if (!db.objectStoreNames.contains('zips')) db.createObjectStore('zips', { keyPath: 'gameId' });
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: ['gameId', 'path'] });
    };
    req.onsuccess = function () { resolve(req.result); };
    req.onerror = function () { reject(req.error); };
  });
}

function readFile(gameId, path) {
  return openDb().then(function (db) {
    return new Promise(function (resolve, reject) {
      var tx = db.transaction('files', 'readonly');
      var req = tx.objectStore('files').get([gameId, path]);
      req.onsuccess = function () { db.close(); resolve(req.result || null); };
      req.onerror = function () { db.close(); reject(req.error); };
    });
  });
}

self.addEventListener('fetch', function (event) {
  var url;
  try { url = new URL(event.request.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return;
  var marker = '/__zipgame/';
  var idx = url.pathname.indexOf(marker);
  if (idx === -1) return;
  var rest = url.pathname.slice(idx + marker.length);
  var slash = rest.indexOf('/');
  if (slash === -1) return;
  var gameId, path;
  try {
    gameId = decodeURIComponent(rest.slice(0, slash));
    path = decodeURIComponent(rest.slice(slash + 1));
  } catch (e) { return; }
  event.respondWith(
    readFile(gameId, path).then(function (rec) {
      if (!rec) {
        return new Response('Файл не найден в хранилище этого браузера', {
          status: 404,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
      }
      return new Response(rec.bytes, {
        headers: {
          'Content-Type': rec.type || 'application/octet-stream',
          'Cache-Control': 'no-store'
        }
      });
    }).catch(function () {
      return new Response('Ошибка чтения файла', { status: 500 });
    })
  );
});
