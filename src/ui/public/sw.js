// Installable window for the Studio server on this machine.
// index.html carries a launch token that changes every start, so nothing is cached.
// Slides, git, export, and AI all need that Node process.
self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  // Only pages. When the page cancels a request that has no answer yet, one that went through here
  // goes on, so an export would not stop.
  if (event.request.mode === "navigate") event.respondWith(fetch(event.request));
});
