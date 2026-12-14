// Service worker: network-first for the app (always the newest code online), cache when offline.
// Bump CACHE when you deploy so the old cache gets cleared.
const CACHE = 'character-wheel-v2.8.0';
const SHELL = [
  './js/push.js', './js/push-config.js', './js/push-schedule.js',
  './', './index.html', './manifest.webmanifest', './css/app.css',
  './js/app.js', './js/engine.js', './js/store.js', './js/wheel.js', './js/card.js', './js/defaults.js',
  './js/reminders.js', './js/icons.js', './js/sync.js', './js/merge.js', './js/firebase-config.js',
  './icons/icon.svg', './icons/icon-192.png', './icons/icon-512.png', './icons/icon-180.png',
];

self.addEventListener('install', (e) => {
  // Take over at once: a waiting worker would keep serving the previous version's files.
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('message', (e) => { if (e.data === 'skip-waiting') self.skipWaiting(); });

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // The Firebase SDK files are versioned and immutable: cache them so groups load offline.
  if (url.origin === 'https://www.gstatic.com' && url.pathname.startsWith('/firebasejs/')) {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    })));
    return;
  }
  if (url.origin !== location.origin) return;
  // Navigations (including share links with #c=...) always get the app shell.
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).catch(() => caches.match('./index.html')));
    return;
  }
  // App files: network first so page and code are always the same version; cache only offline.
  e.respondWith(fetch(req, { cache: 'no-cache' }).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
    return res;
  }).catch(() => caches.match(req, { ignoreSearch: true })));
});

// ---------- push notifications ----------
// Every push must show a notification (browsers require it), so a malformed one still shows a default.
self.addEventListener('push', (e) => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch { /* not JSON */ }
  const tab = ['sheet', 'quests', 'group', 'me'].includes(m.tab) ? m.tab : 'quests';
  e.waitUntil(self.registration.showNotification(String(m.title || 'LifeForge').slice(0, 80), {
    body: String(m.body || 'Log today’s quests.').slice(0, 240),
    tag: String(m.tag || 'lifeforge').slice(0, 80),
    icon: './icons/icon-192.png',
    badge: './icons/icon-192.png',
    data: { tab },
  }));
});

// Tapping a notification opens LifeForge on the right tab (reusing an open window if there is one).
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const tab = e.notification.data?.tab || 'quests';
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).origin === location.origin) {
        w.postMessage({ type: 'open-tab', tab });
        return w.focus();
      }
    }
    return self.clients.openWindow(`./?tab=${tab}`);
  })());
});
