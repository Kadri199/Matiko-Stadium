import { getApp } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-app.js";
import { getMessaging, getToken, onMessage, isSupported } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-messaging.js";
import { doc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js";
import { db } from "./firebase.js";

const VAPID_PUBLIC_KEY = "BJB8IWVT_oue9uAoeIXuy0efDA_Dk1fvBYSNfY0YQO9yT-gFj11nGkO2bIfMDajyjHmFMnxqWUjfwXY8m3x5CJU";
const messagingPromise = isSupported().then(supported => supported ? getMessaging(getApp()) : null).catch(() => null);
let foregroundListenerReady = false;

export async function registerMatikoWebPush(user, { requestPermission = false } = {}) {
  if (!user?.uid || !("serviceWorker" in navigator) || !("Notification" in window)) {
    throw new Error("هذا المتصفح لا يدعم إشعارات الويب.");
  }
  if (!window.isSecureContext) throw new Error("إشعارات الويب تتطلب اتصال HTTPS.");
  const permission = requestPermission ? await Notification.requestPermission() : Notification.permission;
  if (permission !== "granted") return { permission, registered: false };

  const messaging = await messagingPromise;
  if (!messaging) throw new Error("إشعارات Firebase غير مدعومة في هذا المتصفح.");
  const registration = await navigator.serviceWorker.register("./firebase-messaging-sw.js", { scope: "./" });
  await navigator.serviceWorker.ready;
  const token = await getToken(messaging, { vapidKey: VAPID_PUBLIC_KEY, serviceWorkerRegistration: registration });
  if (!token) throw new Error("لم يتمكن Firebase من إنشاء رمز إشعارات لهذا المتصفح.");
  await setDoc(doc(db, "users", user.uid, "deviceTokens", token), {
    token, platform: "web", userUid: user.uid, updatedAt: serverTimestamp()
  }, { merge: true });

  if (!foregroundListenerReady) {
    onMessage(messaging, payload => {
      window.dispatchEvent(new CustomEvent("matiko:push", { detail: payload }));
      if (Notification.permission === "granted" && payload.notification?.title) {
        const notification = new Notification(payload.notification.title, {
          body: payload.notification.body || "لديك إشعار جديد",
          icon: "./favicon.png",
          tag: payload.data?.callId ? "matiko-call-" + payload.data.callId : "matiko-foreground"
        });
        notification.onclick = () => {
          const target = payload.data?.url || "./team.html";
          // Close before navigation so changing pages cannot interrupt dismissal.
          notification.close();
          window.focus();
          location.href = target;
        };
      }
    });
    foregroundListenerReady = true;
  }
  return { permission, registered: true };
}
