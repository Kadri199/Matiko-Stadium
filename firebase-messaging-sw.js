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
messaging.onBackgroundMessage(payload => {
  const n = payload.notification || {}, d = payload.data || {};
  return self.registration.showNotification(n.title || "Matiko Stadium", {
    body: n.body || "لديك إشعار جديد",
    icon: "./favicon.png", badge: "./favicon.png",
    tag: d.callId ? "matiko-call-" + d.callId : "matiko-" + (d.notificationId || Date.now()),
    renotify: Boolean(d.callId),
    data: { url: d.url || "./team.html", type: d.type || "general", callId: d.callId || "", chatCollection: d.chatCollection || "", chatId: d.chatId || "" }
  });
});
self.addEventListener("notificationclick", event => {
  event.notification.close();
  const d = event.notification.data || {};
  const target = new URL(d.url || "./team.html", self.location.href);
  if (d.callId) {
    target.searchParams.set("incomingCall", d.callId);
    if (d.chatCollection) target.searchParams.set("chatCollection", d.chatCollection);
    if (d.chatId) target.searchParams.set("chatId", d.chatId);
  }
  event.waitUntil((async () => {
    const windows = await clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if ("focus" in client) { await client.navigate(target.href); return client.focus(); }
    }
    return clients.openWindow(target.href);
  })());
});
