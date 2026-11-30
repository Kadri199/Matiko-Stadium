const { initializeApp, cert } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { getMessaging } = require("firebase-admin/messaging");

const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON || "{}");
if (!serviceAccount.project_id || !serviceAccount.private_key || !serviceAccount.client_email) {
  throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON is missing or invalid.");
}

initializeApp({ credential: cert(serviceAccount) });
const db = getFirestore();
const messaging = getMessaging();

async function main() {
  const cutoff = Date.now() - 48 * 60 * 60 * 1000;
  const snapshot = await db.collection("notifications")
    .orderBy("createdAt", "desc")
    .limit(100)
    .get();

  let sent = 0;
  let skipped = 0;
  let pending = 0;
  let noDeviceToken = 0;
  let missingRecipient = 0;
  let attemptedNotifications = 0;
  let failedDeviceAttempts = 0;
  const fcmErrors = {};

  for (const notificationDoc of snapshot.docs) {
    const notification = notificationDoc.data();
    if (notification.pushSentAt || notification.pushSkippedAt) continue;
    pending++;

    const createdAt = notification.createdAt && notification.createdAt.toDate
      ? notification.createdAt.toDate().getTime()
      : Date.now();

    if (createdAt < cutoff) {
      await notificationDoc.ref.update({ pushSkippedAt: FieldValue.serverTimestamp() });
      skipped++;
      continue;
    }

    const uid = String(notification.userUid || "");
    if (!uid) {
      await notificationDoc.ref.update({ pushSkippedAt: FieldValue.serverTimestamp() });
      missingRecipient++;
      skipped++;
      continue;
    }

    const tokenSnapshot = await db.collection("users").doc(uid)
      .collection("deviceTokens").get();
    const tokens = tokenSnapshot.docs
      .map(doc => ({ id: doc.id, token: String(doc.data().token || doc.id) }))
      .filter(item => item.token);

    if (!tokens.length) {
      noDeviceToken++;
      console.warn(
        `No registered device token for notification ${notificationDoc.id}; recipient UID ends with ...${uid.slice(-6)}. Notification remains pending.`
      );
      continue;
    }

    attemptedNotifications++;
    const response = await messaging.sendEachForMulticast({
      tokens: tokens.map(item => item.token),
      notification: {
        title: String(notification.title || "Matiko Stadium"),
        body: String(notification.body || "لديك إشعار جديد")
      },
      data: {
        notificationId: notificationDoc.id,
        type: String(notification.type || "general")
      },
      android: { priority: "high" }
    });

    const invalidCodes = new Set([
      "messaging/invalid-registration-token",
      "messaging/registration-token-not-registered"
    ]);

    const deletions = [];
    response.responses.forEach((result, index) => {
      if (result.success) sent++;
      else {
        failedDeviceAttempts++;
        const code = String(result.error && result.error.code || "unknown");
        fcmErrors[code] = (fcmErrors[code] || 0) + 1;
        if (invalidCodes.has(code)) {
          const tokenDoc = tokenSnapshot.docs.find(doc => doc.id === tokens[index].id);
          if (tokenDoc) deletions.push(tokenDoc.ref.delete());
        }
      }
    });
    if (deletions.length) await Promise.all(deletions);

    if (response.successCount > 0) {
      await notificationDoc.ref.update({
        pushSentAt: FieldValue.serverTimestamp(),
        pushSuccessCount: response.successCount
      });
    }
  }

  console.log(
    `Push run complete. Notifications scanned: ${snapshot.size}. Pending: ${pending}. ` +
    `Notifications attempted: ${attemptedNotifications}. Successful device deliveries: ${sent}. ` +
    `No device token: ${noDeviceToken}. Missing recipient UID: ${missingRecipient}. ` +
    `Old/invalid notifications skipped: ${skipped}. Failed device attempts: ${failedDeviceAttempts}. ` +
    `FCM errors: ${JSON.stringify(fcmErrors)}.`
  );
}

main().catch(error => {
  console.error("Push notification job failed:", error);
  process.exitCode = 1;
});
