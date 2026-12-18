/*
 * Dealwise service worker: makes the app installable and lets it open without a connection.
 *  - App pages: network first (so a new deploy shows up right away), cached copy when offline.
 *  - Built files (/assets/*, hashed names, never change): cache first.
 *  - Fonts: cached after first use.
 *  - /api/*: never cached here; data always comes from the server (which has its own cache).
 */
const VERSION = 'v1';
const SHELL = `dealwise-shell-${VERSION}`;
const ASSETS = `dealwise-assets-${VERSION}`;
const FONTS = `dealwise-fonts-${VERSION}`;
const SHELL_URLS = ['/', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/apple-touch-icon.png', '/icons/favicon-32.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const shell = await caches.open(SHELL);
      await shell.addAll(SHELL_URLS);
      // Also cache the built JS/CSS the current page uses, so the first offline launch works.
      const html = await (await shell.match('/')).text();
      const files = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
      if (files.length) await (await caches.open(ASSETS)).addAll(files);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keep = [SHELL, ASSETS, FONTS];
      for (const k of await caches.keys()) if (!keep.includes(k)) await caches.delete(k);
      await self.clients.claim();
    })(),
  );
});

async function trim(cacheName, max) {
  const c = await caches.open(cacheName);
  const keys = await c.keys();
  for (const k of keys.slice(0, Math.max(0, keys.length - max))) await c.delete(k);
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    event.respondWith(
      caches.open(FONTS).then(async (c) => {
        const hit = await c.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok || res.type === 'opaque') c.put(req, res.clone());
        return res;
      }),
    );
    return;
  }
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const res = await fetch(req);
          if (res.ok) (await caches.open(SHELL)).put('/', res.clone());
          return res;
        } catch {
          return (await caches.match('/')) || Response.error();
        }
      })(),
    );
    return;
  }

  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      (async () => {
        const hit = await caches.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) {
          (await caches.open(ASSETS)).put(req, res.clone());
          trim(ASSETS, 40);
        }
        return res;
      })(),
    );
    return;
  }

  // Icons, manifest and other static files: network, falling back to the cache.
  event.respondWith(fetch(req).catch(async () => (await caches.match(req)) || Response.error()));
});
