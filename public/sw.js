// 홈 화면 설치용 최소 서비스워커 — 아무것도 저장(캐시)하지 않고 그대로 네트워크로 보낸다.
// (캐시를 쓰면 배포해도 옛 화면이 남을 수 있어서 일부러 안 씀)
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
