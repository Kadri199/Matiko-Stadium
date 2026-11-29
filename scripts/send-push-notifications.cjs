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

  for (const notificationDoc of snapshot.docs) {
    const notification = notificationDoc.data();
    if (notification.pushSentAt || notification.pushSkippedAt) continue;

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
      await notificationDoc.ref.update({ pushSkippedAt: admin.firestore.FieldValue.serverTimestamp() });
      skipped++;
      continue;
    }

    const tokenSnapshot = await db.collection("users").doc(uid)
      .collection("deviceTokens").get();
    const tokens = tokenSnapshot.docs
      .map(doc => ({ id: doc.id, token: String(doc.data().token || doc.id) }))
      .filter(item => item.token);

    if (!tokens.length) continue;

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
      else if (invalidCodes.has(result.error && result.error.code)) {
        deletions.push(tokenSnapshot.docs.find(doc => doc.id === tokens[index].id).ref.delete());
      }
    });
    if (deletions.length) await Promise.all(deletions);

    if (response.successCount > 0) {
      await notificationDoc.ref.update({
        pushSentAt: admin.firestore.FieldValue.serverTimestamp(),
        pushSuccessCount: response.successCount
      });
    }
  }

  console.log(`Push run complete. Successful device deliveries: ${sent}. Old/invalid notifications skipped: ${skipped}.`);
}

main().catch(error => {
  console.error("Push notification job failed:", error);
  process.exitCode = 1;
});
