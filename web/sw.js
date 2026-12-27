// Lets browsers offer "Install as an app". It stores nothing and changes nothing:
// every request still goes straight to the server on your computer.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
