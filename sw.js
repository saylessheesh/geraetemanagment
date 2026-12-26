// Service Worker: speichert die App-Dateien, damit sie komplett offline läuft.
// Nach einer Änderung an den Dateien die Versionsnummer erhöhen.
const PREFIX = 'geraeteapp-';
const CACHE = PREFIX + 'v4';
const ASSETS = [
  './', './index.html', './style.css', './app.js', './manifest.json',
  './view.html', './view.js', './view.webmanifest', './crypto.js', './appicons.js',
  './icon-192.png', './icon-512.png',
];
const DATA_FILE = 'daten.json';

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)));
  self.skipWaiting();
});

// Nur eigene alte Caches löschen – andere Apps auf derselben Domain bleiben unberührt.
self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith(PREFIX) && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;   // z. B. GitHub-API: nicht anfassen

  // Veröffentlichte Daten: immer zuerst frisch aus dem Netz, offline der zuletzt geladene Stand.
  if (url.pathname.endsWith('/' + DATA_FILE)) {
    e.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const key = new URL(DATA_FILE, self.registration.scope).href;
      try {
        const res = await fetch(req);
        if (res.ok) cache.put(key, res.clone());
        return res;
      } catch {
        return (await cache.match(key)) || Response.error();
      }
    })());
    return;
  }

  // App-Dateien: zuerst aus dem Cache.
  e.respondWith(caches.match(req, { ignoreSearch: true }).then(r => r || fetch(req)));
});
