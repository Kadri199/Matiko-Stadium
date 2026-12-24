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


const OWNER_UID = "hU0pqkyVYMYhBQ5GBAPHcHemph23";

function normalizeTeamName(value) {
  return String(value || "").normalize("NFKC")
    .replace(/[\u064B-\u065F\u0670ـ]/g, "")
    .replace(/\s+/g, "")
    .toLowerCase();
}

function timeDescription(value) {
  const parts = String(value || "").split(/[–—-]/).map(part => part.trim()).filter(Boolean);
  return parts.length >= 2 ? "من الساعة " + parts[0] + " إلى الساعة " + parts[1] : "على الساعة " + String(value || "—");
}

async function getRegisteredTeams() {
  const snapshot = await db.collection("users").where("role", "==", "team").get();
  return snapshot.docs.map(item => ({ uid: item.id, ...item.data() }));
}

async function buildEventNotification(eventType, data) {
  const actorUid = String(data.actorUid || "");
  const sourceId = String(data.sourceId || "");
  const bookingId = String(data.bookingId || "");
  const challengeId = String(data.challengeId || "");
  const newsId = String(data.newsId || "");
  const status = String(data.status || "");
  const previousStatus = String(data.previousStatus || "");
  const isOwner = actorUid === OWNER_UID;

  if (!actorUid) throw new Error("Event is missing the authenticated actor UID.");

  if (eventType === "team_registered") {
    if (sourceId !== actorUid) throw new Error("Team registration actor does not match the new profile.");
    const profile = await db.collection("users").doc(sourceId).get();
    if (!profile.exists || profile.data().role !== "team") throw new Error("New team profile was not found.");
    return {
      recipients: [OWNER_UID],
      title: "👤 تسجيل فريق جديد",
      body: (profile.data().fullName || "فريق جديد") + " أنشأ حساباً جديداً في Matiko Stadium.",
      type: "team_registered",
      bookingId: ""
    };
  }

  if (eventType === "booking_requested") {
    const booking = await db.collection("bookings").doc(bookingId).get();
    if (!booking.exists) throw new Error("Booking request was not found.");
    const item = booking.data();
    if (item.teamUid !== actorUid || item.status !== "pending") throw new Error("Booking request does not belong to the signed-in team or is no longer pending.");
    const recipients = [OWNER_UID];
    if (item.opponentUid && item.opponentUid !== actorUid) recipients.push(item.opponentUid);
    return {
      recipients,
      title: "📅 طلب حجز جديد",
      body: (item.teamName || "فريق") + " يطلب حجز مباراة ضد " + (item.opponentName || "فريق") +
        " يوم " + (item.day || "—") + " " + timeDescription(item.time) + ".",
      type: "booking_request",
      bookingId
    };
  }

  if (eventType === "challenge_published") {
    const challenge = await db.collection("challenges").doc(challengeId).get();
    if (!challenge.exists) throw new Error("Published challenge was not found.");
    const item = challenge.data();
    if (item.teamUid !== actorUid || item.status !== "open") throw new Error("Challenge does not belong to the signed-in team or is not open.");
    const teams = await getRegisteredTeams();
    return {
      recipients: [OWNER_UID, ...teams.filter(team => team.uid !== actorUid).map(team => team.uid)],
      title: "🏆 تحدٍ جديد",
      body: (item.teamName || "فريق") + " نشر تحدياً ليوم " + (item.day || "—") +
        " على الساعة " + (item.time || "—") + ".",
      type: "challenge_new",
      bookingId: ""
    };
  }

  if (eventType === "admin_booking_created") {
    if (!isOwner) throw new Error("Only the stadium owner can publish a direct booking.");
    const booking = await db.collection("bookings").doc(bookingId).get();
    if (!booking.exists) throw new Error("Admin booking was not found.");
    const item = booking.data();
    if (item.teamUid !== "admin" || item.status !== "approved" || item.createdBy !== "owner") {
      throw new Error("This is not a confirmed admin-created booking.");
    }
    const teams = await getRegisteredTeams();
    const wanted = new Set([normalizeTeamName(item.teamName), normalizeTeamName(item.opponentName)].filter(Boolean));
    const recipients = teams.filter(team => wanted.has(normalizeTeamName(team.fullName))).map(team => team.uid);
    return {
      recipients,
      title: "⚽ تم حجز موعد مباراة",
      body: "حُجز يوم " + (item.day || "—") + " " + timeDescription(item.time) +
        " لمباراة " + (item.teamName || "الفريق الأول") + " × " + (item.opponentName || "الفريق الثاني") + ".",
      type: "admin_booking_created",
      bookingId
    };
  }

  if (eventType === "news_published") {
    if (!isOwner) throw new Error("Only the stadium owner can publish news.");
    const news = await db.collection("news").doc(newsId).get();
    if (!news.exists) throw new Error("Published news item was not found.");
    const teams = await getRegisteredTeams();
    return {
      recipients: teams.map(team => team.uid),
      title: "📰 خبر جديد في Matiko Stadium",
      body: String(news.data().title || "تم نشر خبر جديد").slice(0, 300),
      type: "news",
      bookingId: "",
      newsId
    };
  }

  if (eventType === "booking_decision") {
    if (!isOwner) throw new Error("Only the stadium owner can decide a booking.");
    if (!["approved", "rejected"].includes(status)) throw new Error("Invalid booking decision.");
    const booking = await db.collection("bookings").doc(bookingId).get();
    if (!booking.exists) throw new Error("Booking was not found.");
    const item = booking.data();
    if (item.status !== status || item.teamUid === "admin") {
      throw new Error("Booking status does not match this decision event.");
    }
    const recipients = [item.teamUid, item.opponentUid].filter(uid => uid && uid !== "admin");
    const cancelled = status === "rejected" && previousStatus === "approved";
    return {
      recipients,
      title: status === "approved" ? "✅ تمت الموافقة على الحجز" :
        (cancelled ? "⚠️ تم إلغاء الموافقة على الحجز" : "❌ لم تتم الموافقة على الحجز"),
      body: (cancelled ? "تم إلغاء الموافقة على " : status === "approved" ? "تمت الموافقة على " : "تم رفض ") +
        "حجز مباراة " + (item.teamName || "فريق") + " × " + (item.opponentName || "الفريق المنافس") +
        " يوم " + (item.day || "—") + " " + timeDescription(item.time) + ".",
      type: status === "approved" ? "booking_approved" : "booking_rejected",
      bookingId
    };
  }

  if (eventType === "chat_message") {
    const allowedCollections = new Set(["teamConversations", "adminConversations", "adminGroupConversations", "challenges"]);
    const chatCollection = String(data.chatCollection || "");
    const chatId = String(data.chatId || "");
    const messageId = String(data.messageId || "");
    if (!allowedCollections.has(chatCollection) || !chatId || !messageId) throw new Error("Invalid chat message reference.");
    const chatRef = db.collection(chatCollection).doc(chatId);
    const messageSnapshot = await chatRef.collection("messages").doc(messageId).get();
    if (!messageSnapshot.exists) throw new Error("Chat message was not found.");
    const message = messageSnapshot.data();
    if (message.senderUid !== actorUid) throw new Error("Chat message sender does not match the signed-in account.");
    let recipients = [];
    if (chatCollection === "teamConversations" || chatCollection === "adminGroupConversations") {
      const chatSnapshot = await chatRef.get();
      if (!chatSnapshot.exists) throw new Error("Chat conversation was not found.");
      recipients = Array.isArray(chatSnapshot.data().participantUids) ? chatSnapshot.data().participantUids : [];
      if (!recipients.includes(actorUid)) throw new Error("Sender is not a participant in this conversation.");
    } else if (chatCollection === "adminConversations") {
      if (actorUid !== OWNER_UID && actorUid !== chatId) throw new Error("Sender is not a participant in this conversation.");
      recipients = [OWNER_UID, chatId];
    } else {
      const challengeSnapshot = await chatRef.get();
      if (!challengeSnapshot.exists) throw new Error("Challenge conversation was not found.");
      const challenge = challengeSnapshot.data();
      recipients = [OWNER_UID, challenge.teamUid, challenge.acceptedByUid].filter(Boolean);
      if (!recipients.includes(actorUid)) throw new Error("Sender is not a participant in this challenge.");
    }
    recipients = [...new Set(recipients)].filter(uid => uid && uid !== actorUid);
    if (!recipients.length) throw new Error("Chat message has no recipients.");
    return {
      recipients,
      title: "💬 رسالة جديدة من " + String(message.senderName || "مشارك"),
      body: String(message.text || "لديك رسالة جديدة").slice(0, 140),
      type: "chat_message",
      bookingId: ""
    };
  }

  if (eventType === "call_invite") {
    const allowedCollections = new Set(["teamConversations", "adminConversations", "adminGroupConversations", "challenges"]);
    const chatCollection = String(data.chatCollection || "");
    const chatId = String(data.chatId || "");
    const callId = String(data.callId || "");
    if (!allowedCollections.has(chatCollection) || !chatId || !callId) {
      throw new Error("Invalid call conversation reference.");
    }
    const callSnapshot = await db.collection(chatCollection).doc(chatId).collection("calls").doc(callId).get();
    if (!callSnapshot.exists) throw new Error("Incoming call record was not found.");
    const call = callSnapshot.data();
    if (call.callerUid !== actorUid) {
      throw new Error("Call caller does not match the signed-in account.");
    }
    const participants = [...new Set(Array.isArray(call.participantUids) ? call.participantUids : [])];
    if (!participants.includes(actorUid)) throw new Error("Caller is not a participant in this conversation.");
    // The recipient may answer immediately while the push workflow is starting.
    // A call that is no longer ringing is stale, not a failed notification job.
    if (call.status !== "ringing") {
      return { skip: true, skipReason: "Call is no longer ringing (" + String(call.status || "unknown") + ")." };
    }
    if (!call.offer) throw new Error("Call offer is missing.");
    const recipients = participants.filter(uid => uid && uid !== actorUid);
    if (!recipients.length) throw new Error("Call has no other recipients.");
    return {
      recipients,
      title: call.mediaType === "video" ? "📹 مكالمة فيديو واردة" : "📞 مكالمة صوتية واردة",
      body: String(call.callerName || "فريق Matiko Stadium") + " يتصل بك الآن.",
      type: "incoming_call",
      bookingId: "",
      callId,
      chatCollection,
      chatId,
      mediaType: call.mediaType || "audio"
    };
  }

  throw new Error("Unsupported event type: " + eventType);
}

async function sendEventPush(eventType, data) {
  const eventId = String(data.eventId || "");
  if (!/^[A-Za-z0-9_-]{12,100}$/.test(eventId)) throw new Error("Missing or invalid event ID.");

  const eventRef = db.collection("notificationEvents").doc(eventId);
  const claimed = await db.runTransaction(async transaction => {
    const existing = await transaction.get(eventRef);
    if (existing.exists) {
      const old = existing.data();
      if (old.status === "completed") return false;
      const started = old.startedAt && old.startedAt.toMillis ? old.startedAt.toMillis() : 0;
      if (old.status === "processing" && Date.now() - started < 5 * 60 * 1000) return false;
    }
    transaction.set(eventRef, {
      eventType,
      actorUid: String(data.actorUid || ""),
      status: "processing",
      startedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
    return true;
  });
  if (!claimed) {
    console.log("Duplicate or already-processing event skipped:", eventId);
    return;
  }

  try {
    const event = await buildEventNotification(eventType, data);
    if (event.skip) {
      await eventRef.set({
        status: "completed",
        skipped: true,
        skipReason: String(event.skipReason || "Event is no longer actionable."),
        completedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
      }, { merge: true });
      console.log("Stale notification event skipped:", eventId, event.skipReason || "");
      return;
    }
    const recipients = [...new Set(event.recipients)].filter(uid => typeof uid === "string" && uid);
    // A single physical Matiko installation can be registered under more than
    // one account (for example, the same phone used for both team and admin).
    // Never deliver the same incoming-call FCM token twice for one call.
    const deliveredCallTokens = new Set();
    let successfulDeliveries = 0;
    let notificationRecords = 0;
    let noDeviceTokens = 0;
    const invalidCodes = new Set([
      "messaging/invalid-registration-token",
      "messaging/registration-token-not-registered"
    ]);
    // If the same native installation token is saved under multiple accounts,
    // route its single call alert to the account that most recently registered
    // that token (normally the account currently active on that device).
    const callTokenOwner = new Map();
    if (event.callId) {
      for (const uid of recipients) {
        const snapshot = await db.collection("users").doc(uid).collection("deviceTokens").get();
        for (const tokenDoc of snapshot.docs) {
          const token = String(tokenDoc.data().token || tokenDoc.id);
          if (!token) continue;
          const updatedAtMs = tokenDoc.data().updatedAt?.toMillis?.() || 0;
          const previous = callTokenOwner.get(token);
          if (!previous || updatedAtMs > previous.updatedAtMs) {
            callTokenOwner.set(token, { uid, updatedAtMs });
          }
        }
      }
    }

    for (const uid of recipients) {
      const notificationRef = db.collection("notifications").doc(eventId + "_" + uid);
      const existingNotification = await notificationRef.get();
      if (!existingNotification.exists) {
        const record = {
          userUid: uid,
          title: event.title,
          body: event.body,
          type: event.type,
          bookingId: event.bookingId || "",
          read: false,
          createdAt: FieldValue.serverTimestamp(),
          eventId
        };
        if (event.newsId) record.newsId = event.newsId;
        if (event.callId) { record.callId = event.callId; record.chatCollection = event.chatCollection; record.chatId = event.chatId; }
        await notificationRef.create(record);
        notificationRecords++;
      }

      const saved = existingNotification.exists ? existingNotification.data() : {};
      if (saved.pushSentAt) continue;

      let recipientSuccess = 0;
      const tokenSnapshot = await db.collection("users").doc(uid).collection("deviceTokens").get();
      const registeredTokens = tokenSnapshot.docs.map(tokenDoc => ({
        id: tokenDoc.id,
        ref: tokenDoc.ref,
        token: String(tokenDoc.data().token || tokenDoc.id)
      })).filter(item => item.token);
      const tokens = event.callId
        ? registeredTokens.filter(item =>
            callTokenOwner.get(item.token)?.uid === uid &&
            !deliveredCallTokens.has(item.token))
        : registeredTokens;

      if (!tokens.length) {
        if (event.callId && registeredTokens.length) {
          // This exact installation token was already notified through another
          // account record earlier in this same call event.
          await notificationRef.set({
            pushSentAt: FieldValue.serverTimestamp(),
            pushDuplicateTokenSuppressed: true
          }, { merge: true });
        } else {
          noDeviceTokens++;
          await notificationRef.set({ pushNoDeviceTokenAt: FieldValue.serverTimestamp() }, { merge: true });
        }
        continue;
      }

      for (let offset = 0; offset < tokens.length; offset += 500) {
        const batch = tokens.slice(offset, offset + 500);
        const targetUrl = "https://kadri199.github.io/Matiko-Stadium/" + (uid === OWNER_UID ? "admin.html" : "team.html");
        const clickUrl = new URL(targetUrl);
        if (event.callId) {
          clickUrl.searchParams.set("incomingCall", event.callId);
          clickUrl.searchParams.set("chatCollection", event.chatCollection || "");
          clickUrl.searchParams.set("chatId", event.chatId || "");
        }
        const response = await messaging.sendEachForMulticast({
          tokens: batch.map(item => item.token),
          ...(event.callId ? {} : { notification: { title: event.title, body: event.body } }),
          data: {
            notificationId: notificationRef.id,
            type: event.type,
            callId: event.callId || "",
            chatCollection: event.chatCollection || "",
            chatId: event.chatId || "",
            mediaType: event.mediaType || "audio",
            title: event.title || "مكالمة واردة",
            body: event.body || "لديك مكالمة واردة",
            url: clickUrl.href
          },
          android: {
            priority: "high",
            // Incoming calls must remain data-only on Android so MatikoCallMessagingService
            // can build the native notification with Accept/Reject actions and full-screen UI.
            ...(event.callId ? {} : {
              notification: { sound: "default", tag: "matiko-" + event.type, priority: "high" }
            })
          },
          webpush: {
            headers: { Urgency: event.callId ? "high" : "normal" },
            notification: {
              icon: "https://kadri199.github.io/Matiko-Stadium/favicon.png",
              badge: "https://kadri199.github.io/Matiko-Stadium/favicon.png",
              tag: event.callId ? "matiko-call-" + event.callId : "matiko-" + event.type,
              renotify: Boolean(event.callId)
            },
            fcmOptions: { link: clickUrl.href }
          }
        });
        successfulDeliveries += response.successCount;
        recipientSuccess += response.successCount;
        if (event.callId) {
          response.responses.forEach((result, index) => {
            if (result.success) deliveredCallTokens.add(batch[index].token);
          });
        }
        const invalidDeletes = [];
        response.responses.forEach((result, index) => {
          if (!result.success && invalidCodes.has(String(result.error && result.error.code || ""))) {
            invalidDeletes.push(batch[index].ref.delete());
          }
        });
        if (invalidDeletes.length) await Promise.all(invalidDeletes);
      }

      if (recipientSuccess > 0) {
        await notificationRef.set({
          pushSentAt: FieldValue.serverTimestamp(),
          pushSuccessCount: successfulDeliveries
        }, { merge: true });
      }
    }

    await eventRef.set({
      status: "completed",
      recipientCount: recipients.length,
      notificationRecords,
      successfulDeviceDeliveries: successfulDeliveries,
      recipientsWithoutDeviceTokens: noDeviceTokens,
      completedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });

    console.log("Event push complete:", JSON.stringify({
      eventType, eventId, recipients: recipients.length,
      notificationRecords, successfulDeviceDeliveries: successfulDeliveries,
      recipientsWithoutDeviceTokens: noDeviceTokens
    }));
  } catch (error) {
    await eventRef.set({
      status: "failed",
      error: String(error && error.message || error).slice(0, 500),
      updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
    throw error;
  }
}

async function main() {
  const eventType = String(process.env.EVENT_TYPE || "").trim();
  if (!eventType) {
    throw new Error("EVENT_TYPE is required. Matiko notifications are event-only; collection scans are disabled.");
  }
  let eventData = {};
  try { eventData = JSON.parse(process.env.EVENT_DATA || "{}"); }
  catch { throw new Error("EVENT_DATA must be valid JSON."); }
  await sendEventPush(eventType, eventData);
}

main().catch(error => {
  console.error("Push notification job failed:", error);
  process.exitCode = 1;
});
