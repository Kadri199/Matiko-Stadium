const { initializeApp, cert } = require("firebase-admin/app");
const { getFirestore, FieldValue, Timestamp } = require("firebase-admin/firestore");
const { getMessaging } = require("firebase-admin/messaging");

const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON || "{}");
if (!serviceAccount.project_id || !serviceAccount.private_key || !serviceAccount.client_email) {
  throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON is missing or invalid.");
}

initializeApp({ credential: cert(serviceAccount) });
const db = getFirestore();
const messaging = getMessaging();

const NOTIFICATION_RETENTION_MS = 48 * 60 * 60 * 1000;
const NO_TOKEN_RETRY_MS = 60 * 60 * 1000;
const PAGE_SIZE = 100;

const stats = {
  scanned: 0,
  attemptedNotifications: 0,
  successfulDeviceDeliveries: 0,
  noDeviceToken: 0,
  missingRecipient: 0,
  skipped: 0,
  failedDeviceAttempts: 0,
  fcmErrors: {}
};

// Reuse a recipient's token read for every notification sent to that recipient
// during this run. This avoids repeated Firestore reads for active teams.
const recipientTokenCache = new Map();
const processedNotificationIds = new Set();

async function getRecipientTokens(uid) {
  if (!recipientTokenCache.has(uid)) {
    const snapshot = await db.collection("users").doc(uid)
      .collection("deviceTokens").get();
    recipientTokenCache.set(uid, snapshot.docs.map(tokenDoc => ({
      id: tokenDoc.id,
      ref: tokenDoc.ref,
      token: String(tokenDoc.data().token || tokenDoc.id)
    })).filter(item => item.token));
  }
  return recipientTokenCache.get(uid);
}

async function processNotification(notificationDoc) {
  if (processedNotificationIds.has(notificationDoc.id)) return;
  processedNotificationIds.add(notificationDoc.id);

  const notification = notificationDoc.data();
  if (notification.pushSentAt || notification.pushSkippedAt) return;

  stats.scanned++;

  const createdAt = notification.createdAt && notification.createdAt.toDate
    ? notification.createdAt.toDate().getTime()
    : Date.now();

  if (createdAt < Date.now() - NOTIFICATION_RETENTION_MS) {
    await notificationDoc.ref.update({
      pushSkippedAt: FieldValue.serverTimestamp(),
      pushRetryAt: FieldValue.delete()
    });
    stats.skipped++;
    return;
  }

  const uid = String(notification.userUid || "");
  if (!uid) {
    await notificationDoc.ref.update({
      pushSkippedAt: FieldValue.serverTimestamp(),
      pushRetryAt: FieldValue.delete()
    });
    stats.missingRecipient++;
    stats.skipped++;
    return;
  }

  const tokens = await getRecipientTokens(uid);

  if (!tokens.length) {
    await notificationDoc.ref.update({
      pushRetryAt: Timestamp.fromMillis(Date.now() + NO_TOKEN_RETRY_MS),
      pushNoDeviceTokenAt: FieldValue.serverTimestamp()
    });
    stats.noDeviceToken++;
    return;
  }

  stats.attemptedNotifications++;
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
    if (result.success) {
      stats.successfulDeviceDeliveries++;
    } else {
      stats.failedDeviceAttempts++;
      const code = String(result.error && result.error.code || "unknown");
      stats.fcmErrors[code] = (stats.fcmErrors[code] || 0) + 1;
      if (invalidCodes.has(code)) {
        const token = tokens[index];
        if (token) {
          deletions.push(token.ref.delete());
          recipientTokenCache.set(uid, tokens.filter(item => item.id !== token.id));
        }
      }
    }
  });

  if (deletions.length) await Promise.all(deletions);

  if (response.successCount > 0) {
    await notificationDoc.ref.update({
      pushSentAt: FieldValue.serverTimestamp(),
      pushSuccessCount: response.successCount,
      pushRetryAt: FieldValue.delete()
    });
  } else {
    await notificationDoc.ref.update({
      pushRetryAt: Timestamp.fromMillis(Date.now() + NO_TOKEN_RETRY_MS)
    });
  }
}

async function processNewNotifications(startedAt) {
  const cursorRef = db.collection("settings").doc("pushNotificationCursor");
  const cursorSnapshot = await cursorRef.get();
  const initialCursor = startedAt - NOTIFICATION_RETENTION_MS;
  const cursorMillis = cursorSnapshot.exists && cursorSnapshot.data().lastScannedAt?.toMillis
    ? cursorSnapshot.data().lastScannedAt.toMillis()
    : initialCursor;

  const upperBound = Timestamp.fromMillis(startedAt);
  const baseQuery = db.collection("notifications")
    .where("createdAt", ">=", Timestamp.fromMillis(cursorMillis))
    .where("createdAt", "<=", upperBound)
    .orderBy("createdAt", "asc")
    .limit(PAGE_SIZE);

  let lastDocument = null;
  let totalScanned = 0;

  while (true) {
    const pageQuery = lastDocument ? baseQuery.startAfter(lastDocument) : baseQuery;
    const snapshot = await pageQuery.get();
    if (snapshot.empty) break;

    for (const notificationDoc of snapshot.docs) {
      await processNotification(notificationDoc);
      totalScanned++;
    }

    lastDocument = snapshot.docs[snapshot.docs.length - 1];
    if (snapshot.size < PAGE_SIZE) break;
  }

  // Advance only after every page completed. If sending fails midway, the next
  // run safely retries the same page and skips notifications already marked sent.
  if (totalScanned > 0) {
    await cursorRef.set({
      lastScannedAt: upperBound,
      updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
  }

  return totalScanned;
}

async function processDueRetries(now) {
  const snapshot = await db.collection("notifications")
    .where("pushRetryAt", "<=", Timestamp.fromMillis(now))
    .orderBy("pushRetryAt", "asc")
    .limit(PAGE_SIZE)
    .get();

  for (const notificationDoc of snapshot.docs) {
    await processNotification(notificationDoc);
  }
  return snapshot.size;
}

async function main() {
  const startedAt = Date.now();
  const newNotifications = await processNewNotifications(startedAt);
  const retriedNotifications = await processDueRetries(Date.now());

  console.log(
    "Push run complete. " +
    "New notifications scanned: " + newNotifications + ". " +
    "Due retries scanned: " + retriedNotifications + ". " +
    "Notifications processed: " + stats.scanned + ". " +
    "Notifications attempted: " + stats.attemptedNotifications + ". " +
    "Successful device deliveries: " + stats.successfulDeviceDeliveries + ". " +
    "No device token: " + stats.noDeviceToken + ". " +
    "Missing recipient UID: " + stats.missingRecipient + ". " +
    "Old/invalid notifications skipped: " + stats.skipped + ". " +
    "Failed device attempts: " + stats.failedDeviceAttempts + ". " +
    "FCM errors: " + JSON.stringify(stats.fcmErrors) + "."
  );
}

main().catch(error => {
  console.error("Push notification job failed:", error);
  process.exitCode = 1;
});
