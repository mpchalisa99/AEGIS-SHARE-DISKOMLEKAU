const CACHE_NAME = 'aegis-share-static-v3';
const FONT_CACHE_NAME = 'aegis-share-fonts-v1';
const SHARE_CACHE_NAME = 'aegis-share-target-v1';

const STATIC_ASSETS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/icon.svg',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
  '/pwa-maskable-512x512.png',
  '/apple-touch-icon.png',
  '/assets/aistudio/swabhuwanapaksa_954409ac.jpg',
  '/assets/aistudio/1794622160588_bf320b0e-picsay__1__166e4b0f.png',
  '/assets/aistudio/1796147182749_388d591b.png',
];

async function precacheShellAndBundleAssets(cache) {
  await Promise.all(
    STATIC_ASSETS.map((asset) => cache.add(asset).catch(() => Promise.resolve()))
  );

  // Also parse /index.html so hashed Vite JS & CSS bundles are cached upfront for offline boots
  try {
    const htmlRes = await fetch('/index.html', { cache: 'no-store' });
    if (htmlRes && htmlRes.ok) {
      await cache.put('/index.html', htmlRes.clone());
      const htmlText = await htmlRes.text();
      const assetMatches = htmlText.matchAll(/(?:src|href)=["'](\/assets\/[^"']+)["']/gi);
      const bundleUrls = new Set();
      for (const match of assetMatches) {
        if (match[1]) bundleUrls.add(match[1]);
      }
      await Promise.all(
        Array.from(bundleUrls).map((url) =>
          cache.add(url).catch(() => Promise.resolve())
        )
      );
    }
  } catch {
    // Ignore precache errors during offline install retries
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then(precacheShellAndBundleAssets));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  const allowedCaches = new Set([CACHE_NAME, FONT_CACHE_NAME, SHARE_CACHE_NAME]);
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => !allowedCaches.has(key))
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

async function handleShareTarget(request) {
  try {
    const formData = await request.formData();
    const files = formData.getAll('files');
    const title = formData.get('title') || '';
    const text = formData.get('text') || '';
    const url = formData.get('url') || '';

    const cache = await caches.open(SHARE_CACHE_NAME);
    const existingKeys = await cache.keys();
    await Promise.all(existingKeys.map((k) => cache.delete(k)));

    const manifest = [];

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (file && typeof file.arrayBuffer === 'function' && file.size > 0) {
        const buffer = await file.arrayBuffer();
        const key = `/__shared_file_${Date.now()}_${i}`;
        const headers = new Headers({
          'Content-Type': file.type || 'application/octet-stream',
          'X-File-Name': encodeURIComponent(file.name || `shared-file-${i}`),
          'X-File-Size': String(file.size || buffer.byteLength),
        });
        await cache.put(key, new Response(buffer, { headers }));
        manifest.push({
          key,
          name: file.name || `shared-file-${i}`,
          type: file.type || 'application/octet-stream',
          size: file.size || buffer.byteLength,
        });
      }
    }

    await cache.put(
      '/__shared_meta.json',
      new Response(
        JSON.stringify({
          title: String(title),
          text: String(text),
          url: String(url),
          files: manifest,
          timestamp: Date.now(),
        }),
        { headers: { 'Content-Type': 'application/json' } }
      )
    );

    return Response.redirect('/?share_target=1', 303);
  } catch {
    return Response.redirect('/?share_error=1', 303);
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const reqUrl = new URL(request.url);

  // Intercept Web Share Target POST requests
  if (request.method === 'POST' && reqUrl.pathname === '/share-target') {
    event.respondWith(handleShareTarget(request));
    return;
  }

  // Only handle GET requests for caching
  if (request.method !== 'GET') return;

  // Cache-first runtime caching for Google Fonts
  if (
    reqUrl.origin === 'https://fonts.googleapis.com' ||
    reqUrl.origin === 'https://fonts.gstatic.com'
  ) {
    event.respondWith(
      caches.open(FONT_CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        try {
          const networkResponse = await fetch(request);
          if (networkResponse && networkResponse.ok) {
            cache.put(request, networkResponse.clone());
          }
          return networkResponse;
        } catch {
          return cached || Response.error();
        }
      })
    );
    return;
  }

  if (reqUrl.origin !== self.location.origin) {
    return;
  }

  // Navigation requests: Network-first with immediate cached /index.html offline fallback
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/index.html', copy));
          }
          return response;
        })
        .catch(async () => {
          const cached = await caches.match('/index.html');
          return cached || Response.error();
        })
    );
    return;
  }

  // Static app bundles & emblems: Cache-first / stale-while-revalidate
  event.respondWith(
    caches.match(request).then((cachedResponse) => {
      const fetchPromise = fetch(request)
        .then((networkResponse) => {
          if (
            networkResponse &&
            networkResponse.ok &&
            networkResponse.type === 'basic'
          ) {
            const copy = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return networkResponse;
        })
        .catch(() => cachedResponse);

      return cachedResponse || fetchPromise;
    })
  );
});
