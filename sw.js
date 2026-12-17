const CACHE_PREFIX = 'fpl-moneyball-';
const SHELL_CACHE = 'fpl-moneyball-shell-v35';
const DATA_CACHE = 'fpl-moneyball-data-v1';
const RUNTIME_CACHE = 'fpl-moneyball-runtime-v18';
const APP_SHELL = [
  './',
  './index.html',
  './ioc.html',
  './app.js',
  './app.js?v=35',
  './assets/league/124-nat-fantasy-crest.svg',
  './assets/league/124-nat-fantasy-icon-192.png',
  './assets/league/124-nat-fantasy-icon-512.png',
  './vendor/chart.umd.min.js',
  './vendor/fontawesome/css/all.min.css',
  './vendor/fontawesome/webfonts/fa-solid-900.woff2',
  './data.json',
  './tailwind.css',
  './assets/league/manager-ninh.jpg',
  './assets/league/manager-ninh-feature.webp',
  './assets/league/manager-showcase-ninh.webp',
  './assets/league/manager-showcase-trophy.webp',
  './assets/league/manager-tit.jpg',
  './assets/league/manager-showcase-tit.webp',
  './assets/league/manager-bao.jpg',
  './assets/league/manager-showcase-bao.webp',
  './assets/league/manager-ngoc.jpg',
  './assets/league/manager-ngoc-feature-v19.webp',
  './assets/league/manager-showcase-ngoc.webp',
  './assets/league/manager-cuong-a.jpg',
  './assets/league/manager-showcase-snal.webp',
  './assets/league/manager-cuong-b.jpg',
  './assets/league/manager-showcase-xoac.webp',
  './assets/league/manager-iken.jpg',
  './assets/league/manager-iken-suit-front.png',
  './assets/league/manager-iken-premium-portrait.png',
  './assets/league/manager-iken-premium-zoom.jpg',
  './assets/league/manager-ninh-premium.jpg',
  './assets/league/manager-tit-chelsea-stadium.jpg',
  './assets/league/manager-bao-premium.jpg',
  './assets/league/manager-ngoc-premium.jpg',
  './assets/league/manager-cuong-premium.jpg',
  './assets/league/manager-te-premium.jpg',
  './assets/league/manager-showcase-iken.webp',
  './fonts/plus-jakarta-sans-latin-variable.woff2',
  './fonts/plus-jakarta-sans-latin-ext-variable.woff2',
  './fonts/plus-jakarta-sans-vietnamese-variable.woff2',
  './fonts/jetbrains-mono-latin-variable.woff2',
  './fonts/jetbrains-mono-vietnamese-variable.woff2',
  './manifest.json'
];
const DATA_URL = new URL('./data.json', self.location.href);

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    await cache.addAll(APP_SHELL);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names
      .filter(name => name.startsWith(CACHE_PREFIX)
        && ![SHELL_CACHE, DATA_CACHE, RUNTIME_CACHE].includes(name))
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const requestUrl = new URL(request.url);
  if (requestUrl.origin === self.location.origin && requestUrl.pathname.endsWith('/data.json')) {
    event.respondWith((async () => {
      const cache = await caches.open(DATA_CACHE);
      const normalizedRequest = new Request(DATA_URL.href);
      const cached = await cache.match(normalizedRequest) || await caches.match(normalizedRequest);
      try {
        const response = await fetch(request);
        if (response.ok) await cache.put(normalizedRequest, response.clone());
        return response;
      } catch {
        return cached || new Response('{"error":"offline","data":null}', {
          status: 503,
          headers: { 'Content-Type': 'application/json; charset=utf-8' }
        });
      }
    })());
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(SHELL_CACHE);
      try {
        const response = await fetch(request);
        if (response.ok) await cache.put(request, response.clone());
        return response;
      } catch {
        return await cache.match(request)
          || await cache.match(new URL('./index.html', self.location.href));
      }
    })());
    return;
  }

  if (requestUrl.protocol === 'https:' || requestUrl.origin === self.location.origin) {
    event.respondWith((async () => {
      const cache = await caches.open(RUNTIME_CACHE);
      const cached = await cache.match(request) || await caches.match(request);
      const network = fetch(request).then(async response => {
        if (response.ok || response.type === 'opaque') {
          await cache.put(request, response.clone());
        }
        return response;
      }).catch(() => cached || Response.error());
      return cached || network;
    })());
  }
});
