importScripts("https://www.gstatic.com/firebasejs/11.6.0/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/11.6.0/firebase-messaging-compat.js");
firebase.initializeApp({
  apiKey: "AIzaSyCe87G_tncL4f6g6JmGwi6S8tX5XNs90Rw",
  authDomain: "matiko-stadium.firebaseapp.com",
  projectId: "matiko-stadium",
  messagingSenderId: "123987900465",
  appId: "1:123987900465:web:22e17c5c3d9f5c5ec83d10"
});
const messaging = firebase.messaging();
self.addEventListener("notificationclick", event => {
  // Both "Accept" and "Refuse" notification actions intentionally do the same thing:
  // dismiss the notification and open the app. In-app call controls remain unchanged.
  event.notification.close();
  const d = event.notification.data || {};
  const target = new URL(d.url || "./team.html", self.location.href);
  if (d.callId) {
    target.searchParams.set("incomingCall", d.callId);
    if (d.chatCollection) target.searchParams.set("chatCollection", d.chatCollection);
    if (d.chatId) target.searchParams.set("chatId", d.chatId);
  }
  event.waitUntil((async () => {
    // Dismiss this call alert immediately, then open/focus Matiko.
    const tag = event.notification.tag;
    event.notification.close();
    const windows = await clients.matchAll({ type: "window", includeUncontrolled: true });
    let opened;
    for (const client of windows) {
      if ("focus" in client) {
        await client.navigate(target.href);
        opened = await client.focus();
        break;
      }
    }
    if (!opened) opened = await clients.openWindow(target.href);

    // Some browsers retain a notification surface briefly while navigating.
    // Clear any remaining notification for this same call after the app opens.
    if (tag) {
      const remaining = await self.registration.getNotifications({ tag });
      remaining.forEach(notification => notification.close());
    }
    return opened;
  })());
});
