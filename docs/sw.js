// Service worker: lets the installed app open instantly (and offline) with the last data.
// App files: cache-first (bump VERSION when they change). Data files: network-first.
// Live weather API calls from "Refresh now" are not touched.
const VERSION = 'mss-v1';
const SHELL = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/app.js', 'js/core/config.js', 'js/core/geo.js', 'js/core/sources.js', 'js/core/scoring.js', 'js/core/alerts.js', 'js/core/run.js',
  'img/logo.png', 'img/icon-192.png', 'img/icon-512.png', 'img/favicon.png',
  'data/zips.geojson', 'data/nws-zones.json',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css', 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  const sameOrigin = url.origin === self.location.origin;
  if (sameOrigin) {
    // network first (so a new deploy or daily update shows up right away), cached copy when offline
    const key = url.origin + url.pathname;
    e.respondWith(fetch(e.request).then((r) => {
      if (r.ok) { const copy = r.clone(); caches.open(VERSION).then((c) => c.put(key, copy)); }
      return r;
    }).catch(() => caches.match(key).then((hit) => hit || caches.match(url.origin + url.pathname.replace(/\/$/, '/index.html')))));
    return;
  }
  const isLib = url.hostname === 'unpkg.com' || url.hostname.endsWith('gstatic.com') || url.hostname === 'fonts.googleapis.com';
  if (!isLib) return; // weather APIs and map tiles go straight to the network
  e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request).then((r) => {
    if (r.ok || r.type === 'opaque') { const copy = r.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); }
    return r;
  })));
});
