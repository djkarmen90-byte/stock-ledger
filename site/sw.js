// 인터넷이 없을 때도 마지막으로 받은 앱과 종가로 열리게 합니다.
const CACHE = 'ledger-v1';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const isFont = url.pathname.endsWith('.woff2');
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const saved = await cache.match(e.request);
    if (isFont && saved) return saved;
    try {
      // 브라우저가 따로 저장해 둔 예전 파일을 쓰지 않고, 바뀐 게 있는지 항상 서버에 묻는다.
      const fresh = await fetch(e.request, { cache: 'no-cache' });
      if (fresh.ok) await cache.put(e.request, fresh.clone());
      return fresh.ok ? fresh : saved ?? fresh;
    } catch (err) {
      if (saved) return saved;
      throw err;
    }
  })());
});
