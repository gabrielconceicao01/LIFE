// Service Worker do LIFE: guarda o app no aparelho para abrir sem internet.
// Só arquivos do próprio app ficam aqui; Google Drive e letras vão direto à rede.
'use strict';

const VERSION = '__VERSION__';
const CACHE = `life-${VERSION}`;
const SHELL = [
  './',
  'index.html',
  'style.css',
  'config.js',
  'dist/main.js',
  'manifest.webmanifest',
  'assets/vitrola.png',
  'assets/arm.png',
  'assets/logo.png',
  'assets/logo-disc.jpg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/maskable-512.png',
  'icons/apple-touch-icon.png',
  'icons/favicon-48.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('life-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) {
    return;
  }
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const cached = await cache.match(request, { ignoreSearch: true });
      const network = fetch(request)
        .then((response) => {
          if (response.ok && response.type === 'basic') {
            cache.put(request, response.clone());
          }
          return response;
        })
        .catch(() => null);
      if (cached) {
        event.waitUntil(network);
        return cached;
      }
      const response = await network;
      if (response) {
        return response;
      }
      if (request.mode === 'navigate') {
        const shell = await cache.match('index.html');
        if (shell) {
          return shell;
        }
      }
      return new Response('Sem conexão.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    })()
  );
});
