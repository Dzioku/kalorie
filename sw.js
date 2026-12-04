// Najpierw sieć (żeby aktualizacje docierały), a bez zasięgu — z pamięci podręcznej.
// Pliki aplikacji zawsze sprawdzamy na serwerze ('no-cache'), żeby nie mieszać starego i nowego kodu.
const CACHE = 'kalorie-v4';
const FILES = ['./', 'index.html', 'styles.css', 'app.js', 'logic.js', 'sync.js', 'firebase-config.js', 'manifest.webmanifest', 'icon.png'];

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'no-cache' })))));
});

self.addEventListener('activate', e => e.waitUntil(
  caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim())
));

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  const own = url.origin === location.origin;
  // skaner (jsdelivr) i biblioteka Firebase (gstatic) mają działać też bez zasięgu
  const cdn = ['cdn.jsdelivr.net', 'fastly.jsdelivr.net'].includes(url.hostname)
    || (url.hostname === 'www.gstatic.com' && url.pathname.startsWith('/firebasejs/'));
  if (e.request.method !== 'GET' || !(own || cdn)) return;
  const request = own ? fetch(url.href, { cache: 'no-cache', credentials: 'same-origin' }) : fetch(e.request);
  e.respondWith(
    request.then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
