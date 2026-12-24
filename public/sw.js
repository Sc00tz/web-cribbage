// Service worker: app shell is cached per release so the app opens instantly.
// Game data (/api) always goes to the network.
const CACHE = 'cribbage-__VERSION__';
const SHELL = [
  '/',
  '/app.js?v=__VERSION__',
  '/styles.css?v=__VERSION__',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/apple-touch-icon.png',
  '/scoring.js?v=__VERSION__',
  '/img/board.webp?v=__VERSION__',
  '/backs/damask-blue.svg?v=__VERSION__',
  '/backs/damask-burgundy.svg?v=__VERSION__',
  '/backs/mandala-green.svg?v=__VERSION__',
  '/backs/mandala-blue.svg?v=__VERSION__',
  '/backs/classic.svg?v=__VERSION__',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;

  if (e.request.mode === 'navigate') {
    // Network first so new releases show up; fall back to the cached shell when offline.
    e.respondWith(
      fetch(e.request)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put('/', copy));
          return res;
        })
        .catch(() => caches.match('/'))
    );
    return;
  }

  // Versioned static assets: cache first.
  e.respondWith(
    caches.match(e.request).then(
      (hit) =>
        hit ||
        fetch(e.request).then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(e.request, copy));
          }
          return res;
        })
    )
  );
});

// ---------- notifications ----------
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data?.json() ?? {}; } catch {}
  const show = self.registration.showNotification(d.title || 'Cribbage', {
    body: d.body || '',
    tag: d.tag, // one notification per game: a newer one replaces the last
    renotify: !!d.tag,
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    data: { url: d.url || '/' },
  });
  const badge = 'setAppBadge' in self.navigator ? (d.badge ? self.navigator.setAppBadge(d.badge) : self.navigator.clearAppBadge()) : null;
  e.waitUntil(Promise.all([show, badge].filter(Boolean)).catch(() => {}));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/', self.location.origin).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const win = wins.find((w) => new URL(w.url).origin === self.location.origin);
    if (win) {
      await win.focus();
      win.postMessage({ type: 'open', url: new URL(url).pathname });
      return;
    }
    await self.clients.openWindow(url);
  })());
});
