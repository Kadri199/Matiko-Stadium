// Activate the updated handler immediately instead of leaving it waiting behind old tabs.
self.addEventListener("install", event => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));

// Run our handler before Firebase Messaging's built-in notification-click handler.
self.addEventListener("notificationclick", event => {
  event.stopImmediatePropagation();
  const notification = event.notification;
  const raw = notification.data || {};
  const data = raw.FCM_MSG?.data || raw.data || raw;
  const target = new URL(data.url || "./team.html", self.location.href);
  if (data.callId) {
    target.searchParams.set("incomingCall", data.callId);
    if (data.chatCollection) target.searchParams.set("chatCollection", data.chatCollection);
    if (data.chatId) target.searchParams.set("chatId", data.chatId);
  }

  // Close immediately, before navigating or awaiting anything.
  notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const appWindow = windows.find(client => {
      try { return new URL(client.url).origin === self.location.origin; }
      catch { return false; }
    });
    if (appWindow) {
      await appWindow.navigate(target.href);
      await appWindow.focus();
      return;
    }
    await self.clients.openWindow(target.href);
  })());
});

importScripts("https://www.gstatic.com/firebasejs/11.6.0/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/11.6.0/firebase-messaging-compat.js");
firebase.initializeApp({
  apiKey: "AIzaSyCe87G_tncL4f6g6JmGwi6S8tX5XNs90Rw",
  authDomain: "matiko-stadium.firebaseapp.com",
  projectId: "matiko-stadium",
  messagingSenderId: "123987900465",
  appId: "1:123987900465:web:22e17c5c3d9f5c5ec83d10"
});
firebase.messaging();
