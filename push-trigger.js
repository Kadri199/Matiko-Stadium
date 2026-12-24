import { getAuth } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js";

// Deploy notification-trigger-worker.js as the Cloudflare Worker named below.
// The account subdomain matches the existing MyExam Worker deployment.
const NOTIFICATION_TRIGGER_URL = "https://matiko-stadium-push-trigger.la3raba-9adri.workers.dev";

export async function triggerMatikoNotification(eventType, data = {}) {
  const user = getAuth().currentUser;
  if (!user) throw new Error("يجب تسجيل الدخول أولاً.");
  const eventId = globalThis.crypto?.randomUUID
    ? globalThis.crypto.randomUUID()
    : Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);

  const idToken = await user.getIdToken();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  let response;
  try {
    response = await fetch(NOTIFICATION_TRIGGER_URL, {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + idToken,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        event_type: eventType,
        data: { ...data, eventId }
      }),
      signal: controller.signal
    });
  } catch (error) {
    if (error?.name === "AbortError") {
      throw new Error("انتهت مهلة خادم الإشعارات بعد 15 ثانية دون رد.");
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error([result.error, result.detail].filter(Boolean).join(": ") || "تعذر تشغيل إرسال الإشعار.");
  }
  return response.json();
}
