/**
 * Matiko Stadium event-to-GitHub notification bridge.
 * Deploy as Cloudflare Worker: matiko-stadium-push-trigger
 *
 * Required Worker secrets:
 *   GITHUB_TOKEN          Fine-grained PAT with Actions: write on Kadri199/Matiko-Stadium
 *   FIREBASE_WEB_API_KEY  Matiko Stadium Firebase Web API key
 *
 * GITHUB_REPOSITORY defaults to Kadri199/Matiko-Stadium.
 * GITHUB_WORKFLOW_ID defaults to push-notifications.yml.
 */
const OWNER_EMAIL = "afterdark706@gmail.com";
const REPOSITORY = "Kadri199/Matiko-Stadium";
const OWNER_UID = "hU0pqkyVYMYhBQ5GBAPHcHemph23";
let cachedGoogleAccessToken = "";
let cachedGoogleAccessTokenExpiry = 0;

function base64Url(value) {
  // JWT header/claims are JSON strings; signatures are raw Uint8Array bytes.
  // Never JSON.stringify a typed array: that changes the signature payload.
  const bytes = value instanceof Uint8Array
    ? value
    : value instanceof ArrayBuffer
      ? new Uint8Array(value)
      : new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("=", "").replaceAll("+", "-").replaceAll("/", "_");
}

async function getGoogleAccessToken(serviceAccount) {
  if (cachedGoogleAccessToken && Date.now() < cachedGoogleAccessTokenExpiry - 60000) {
    return cachedGoogleAccessToken;
  }
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url({ alg: "RS256", typ: "JWT" });
  const claim = base64Url({
    iss: serviceAccount.client_email,
    scope: "https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600
  });
  const unsigned = header + "." + claim;
  const pem = String(serviceAccount.private_key || "").replace("-----BEGIN PRIVATE KEY-----", "").replace("-----END PRIVATE KEY-----", "").replaceAll(String.fromCharCode(10), "").replaceAll(String.fromCharCode(13), "").replaceAll(" ", "");
  const binary = atob(pem);
  const keyBytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  const key = await crypto.subtle.importKey(
    "pkcs8", keyBytes,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false, ["sign"]
  );
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned));
  const assertion = unsigned + "." + base64Url(new Uint8Array(signature));
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion
    })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.access_token) throw new Error("Google service authentication failed: " + (result.error_description || result.error || response.status));
  cachedGoogleAccessToken = result.access_token;
  cachedGoogleAccessTokenExpiry = Date.now() + Number(result.expires_in || 3600) * 1000;
  return cachedGoogleAccessToken;
}

function firestoreString(document, field) {
  return document?.fields?.[field]?.stringValue || "";
}
function firestoreArray(document, field) {
  return (document?.fields?.[field]?.arrayValue?.values || [])
    .map(value => value.stringValue || "")
    .filter(Boolean);
}
async function firestoreGet(projectId, path, token) {
  const url = "https://firestore.googleapis.com/v1/projects/" + encodeURIComponent(projectId) +
    "/databases/(default)/documents/" + path.split("/").map(encodeURIComponent).join("/");
  const response = await fetch(url, { headers: { authorization: "Bearer " + token } });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("Firestore read failed (" + response.status + "): " + (await response.text()).slice(0, 300));
  return response.json();
}
async function firestoreList(projectId, path, token) {
  const url = "https://firestore.googleapis.com/v1/projects/" + encodeURIComponent(projectId) +
    "/databases/(default)/documents/" + path.split("/").map(encodeURIComponent).join("/") + "?pageSize=1000";
  const response = await fetch(url, { headers: { authorization: "Bearer " + token } });
  if (!response.ok) throw new Error("Firestore token lookup failed (" + response.status + ")");
  const result = await response.json();
  return result.documents || [];
}

async function sendCallInviteDirect(identity, eventData, env) {
  const serviceAccount = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON || "{}");
  if (!serviceAccount.project_id || !serviceAccount.private_key || !serviceAccount.client_email) {
    throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON is missing or invalid.");
  }
  const token = await getGoogleAccessToken(serviceAccount);
  const callPath = eventData.chatCollection + "/" + eventData.chatId + "/calls/" + eventData.callId;
  const call = await firestoreGet(serviceAccount.project_id, callPath, token);
  if (!call) throw new Error("Incoming call does not exist.");
  if (firestoreString(call, "callerUid") !== identity.uid) throw new Error("Call sender does not match the signed-in user.");
  if (firestoreString(call, "status") !== "ringing" || !call.fields?.offer?.mapValue) {
    return { ok: true, skipped: true, reason: "Call is no longer ringing." };
  }
  const participants = [...new Set(firestoreArray(call, "participantUids"))];
  if (!participants.includes(identity.uid)) throw new Error("Caller is not a call participant.");
  const recipients = participants.filter(uid => uid !== identity.uid);
  if (!recipients.length) throw new Error("Call has no other participants.");
  if (["teamConversations", "adminConversations"].includes(eventData.chatCollection) && recipients.length !== 1) {
    throw new Error("Direct call must have exactly one recipient.");
  }

  const callerName = firestoreString(call, "callerName") || "مشارك";
  const mediaType = firestoreString(call, "mediaType") || "audio";
  const title = mediaType === "video" ? "📹 مكالمة فيديو واردة" : "📞 مكالمة صوتية واردة";
  const body = "مكالمة واردة من " + callerName;
  const seenTokens = new Set();
  let sentCount = 0;
  let attemptedCount = 0;
  let lastFcmError = "";
  const fcmUrl = "https://fcm.googleapis.com/v1/projects/" + encodeURIComponent(serviceAccount.project_id) + "/messages:send";

  for (const uid of recipients) {
    const tokenDocuments = await firestoreList(serviceAccount.project_id, "users/" + uid + "/deviceTokens", token);
    for (const tokenDocument of tokenDocuments) {
      const deviceToken = firestoreString(tokenDocument, "token") || tokenDocument.name?.split("/").pop() || "";
      if (!deviceToken || seenTokens.has(deviceToken)) continue;
      seenTokens.add(deviceToken);
      const targetPage = uid === OWNER_UID ? "admin.html" : "team.html";
      const targetUrl = "https://kadri199.github.io/Matiko-Stadium/" + targetPage;
      const message = {
        message: {
          token: deviceToken,
          data: {
            type: "incoming_call",
            callId: eventData.callId,
            chatCollection: eventData.chatCollection,
            chatId: eventData.chatId,
            mediaType,
            title,
            body,
            url: targetUrl + "?incomingCall=" + encodeURIComponent(eventData.callId) +
              "&chatCollection=" + encodeURIComponent(eventData.chatCollection) +
              "&chatId=" + encodeURIComponent(eventData.chatId)
          },
          android: { priority: "HIGH" },
          webpush: {
            headers: { Urgency: "high" },
            notification: {
              title,
              body,
              icon: "https://kadri199.github.io/Matiko-Stadium/favicon.png",
              badge: "https://kadri199.github.io/Matiko-Stadium/favicon.png",
              tag: "matiko-call-" + eventData.callId,
              renotify: false,
              actions: [
                { action: "open-app", title: "قبول" },
                { action: "open-app", title: "رفض" }
              ]
            }
          }
        }
      };
      attemptedCount++;
      const response = await fetch(fcmUrl, {
        method: "POST",
        headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: JSON.stringify(message)
      });
      if (response.ok) sentCount++;
      else {
        lastFcmError = "FCM rejected a recipient token (" + response.status + "): " + (await response.text()).slice(0, 220);
        console.error("Direct call push failed for one token:", lastFcmError);
      }
    }
  }
  if (sentCount === 0) {
    throw new Error(attemptedCount === 0
      ? "No registered device tokens were found for the recipient account."
      : (lastFcmError || "FCM did not accept any recipient device token."));
  }
  return { ok: true, direct: true, recipientCount: recipients.length, attemptedDeviceDeliveries: attemptedCount, successfulDeviceDeliveries: sentCount };
}

const ALLOWED_EVENTS = {
  team_registered: "team",
  booking_requested: "team",
  challenge_published: "team",
  admin_booking_created: "owner",
  news_published: "owner",
  booking_decision: "owner",
  call_invite: "any",
  chat_message: "any"
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "POST, OPTIONS",
      "access-control-allow-headers": "Authorization, Content-Type",
      "cache-control": "no-store"
    }
  });
}

export default {
  async fetch(request, env) {
    const pathname = new URL(request.url).pathname.replace(/\/+$/, "") || "/";
    if (request.method === "OPTIONS") return json({ ok: true });
    if (request.method === "GET" && pathname === "/health") return json({ ok: true, service: "matiko-stadium-push-trigger", version: "2026-12-24-direct-call-push-v2", chatMessagePush: true });
    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);

    const authorization = request.headers.get("Authorization") || "";
    const match = authorization.match(/^Bearer\s+(.+)$/i);
    if (!match) return json({ error: "Firebase sign-in required" }, 401);
    if (!env.FIREBASE_WEB_API_KEY) {
      return json({ error: "Firebase authentication is not configured" }, 503);
    }

    let identity;
    try {
      const verify = await fetch(
        "https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=" +
          encodeURIComponent(env.FIREBASE_WEB_API_KEY),
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ idToken: match[1] })
        }
      );
      const result = await verify.json().catch(() => ({}));
      const user = result.users && result.users[0];
      if (!verify.ok || !user || !user.localId || !user.email) {
        return json({ error: "Invalid or expired Firebase token" }, 401);
      }
      identity = { uid: user.localId, email: String(user.email).trim().toLowerCase() };
    } catch {
      return json({ error: "Could not verify Firebase sign-in" }, 502);
    }

    if (pathname === "/turn-credentials") {
      if (!env.TURNIX_API_TOKEN) return json({ error: "TURN service is not configured" }, 503);
      let turnResponse;
      try {
        const headers = {
          "authorization": "Bearer " + env.TURNIX_API_TOKEN,
          "content-type": "application/json"
        };
        const clientIp = request.headers.get("CF-Connecting-IP");
        if (clientIp) headers["X-TURN-CLIENT-IP"] = clientIp;
        turnResponse = await fetch("https://turnix.io/api/v1/credentials/ice", {
          method: "POST",
          headers,
          body: JSON.stringify({ ttl: 3600 })
        });
      } catch (error) {
        console.error("Turnix credential request failed:", error);
        return json({ error: "Could not obtain call network credentials" }, 502);
      }
      if (!turnResponse.ok) {
        console.error("Turnix returned:", turnResponse.status, await turnResponse.text());
        return json({ error: "Turn service could not issue credentials" }, 502);
      }
      const turnData = await turnResponse.json().catch(() => null);
      if (!turnData || !Array.isArray(turnData.iceServers) || !turnData.iceServers.length) {
        return json({ error: "Turn service returned invalid credentials" }, 502);
      }
      return json({ iceServers: turnData.iceServers, expiresAt: turnData.expiresAt || null });
    }

    let body;
    try { body = await request.json(); }
    catch { return json({ error: "Invalid JSON" }, 400); }

    const eventType = String(body.event_type || "");
    const requiredRole = ALLOWED_EVENTS[eventType];
    if (!requiredRole) return json({ error: "Unsupported notification event" }, 400);

    const actualRole = identity.email === OWNER_EMAIL ? "owner" : "team";
    if (requiredRole !== "any" && actualRole !== requiredRole) {
      return json({ error: "This account cannot trigger that event" }, 403);
    }

    const input = body.data && typeof body.data === "object" ? body.data : {};
    const eventData = {
      eventId: String(input.eventId || "").slice(0, 100),
      actorUid: identity.uid
    };
    const copyString = (key, max = 140) => {
      if (typeof input[key] === "string") eventData[key] = input[key].slice(0, max);
    };
    copyString("sourceId");
    copyString("bookingId");
    copyString("challengeId");
    copyString("newsId");
    copyString("status", 20);
    copyString("previousStatus", 20);
    copyString("chatCollection", 60);
    copyString("chatId", 140);
    copyString("callId", 140);
    copyString("messageId", 140);

    if (!/^[A-Za-z0-9_-]{12,100}$/.test(eventData.eventId)) {
      return json({ error: "A valid event ID is required" }, 400);
    }
    const requiredFields = {
      team_registered: ["sourceId"],
      booking_requested: ["bookingId"],
      challenge_published: ["challengeId"],
      admin_booking_created: ["bookingId"],
      news_published: ["newsId"],
      booking_decision: ["bookingId", "status"],
      call_invite: ["chatCollection", "chatId", "callId"],
      chat_message: ["chatCollection", "chatId", "messageId"]
    }[eventType];
    if (requiredFields.some(key => !eventData[key])) {
      return json({ error: "Missing event reference" }, 400);
    }
    if (eventType === "call_invite" && !["teamConversations", "adminConversations", "adminGroupConversations", "challenges"].includes(eventData.chatCollection)) {
      return json({ error: "Invalid call conversation" }, 400);
    }
    if (eventType === "booking_decision" && !["approved", "rejected"].includes(eventData.status)) {
      return json({ error: "Invalid booking decision" }, 400);
    }

    // Incoming calls must use the direct FCM route. Never hide a direct-send
    // failure behind a slow GitHub Actions fallback: return the exact reason.
    if (eventType === "call_invite") {
      if (!env.FIREBASE_SERVICE_ACCOUNT_JSON) {
        return json({ error: "Direct call push is not configured: FIREBASE_SERVICE_ACCOUNT_JSON is missing." }, 503);
      }
      try {
        const result = await sendCallInviteDirect(identity, eventData, env);
        return json(result, 200);
      } catch (error) {
        const detail = String(error?.message || error || "Unknown direct push error").slice(0, 400);
        console.error("Direct call push failed:", detail);
        return json({ error: "Direct call push failed", detail, direct: true }, 502);
      }
    }

    if (!env.GITHUB_TOKEN) {
      return json({ error: "Notification bridge is not configured" }, 503);
    }

    const repository = env.GITHUB_REPOSITORY || REPOSITORY;
    const workflow = env.GITHUB_WORKFLOW_ID || "push-notifications.yml";
    console.log("Dispatching Matiko notification workflow:", JSON.stringify({ eventType, eventId: eventData.eventId, actorUid: identity.uid }));
    const response = await fetch(
      "https://api.github.com/repos/" + repository +
      "/actions/workflows/" + encodeURIComponent(workflow) + "/dispatches",
      {
        method: "POST",
        headers: {
          "authorization": "Bearer " + env.GITHUB_TOKEN,
          "accept": "application/vnd.github+json",
          "content-type": "application/json",
          "x-github-api-version": "2022-11-28",
          "user-agent": "Matiko-Stadium-Notification-Bridge"
        },
        body: JSON.stringify({
          ref: "main",
          inputs: {
            event_type: eventType,
            event_data: JSON.stringify(eventData)
          }
        })
      }
    );

    if (response.status !== 204) {
      const detail = await response.text();
      console.error("GitHub workflow dispatch failed:", response.status, detail);
      return json({ error: "Could not start notification workflow", githubStatus: response.status, eventId: eventData.eventId }, 502);
    }
    console.log("Matiko notification workflow queued:", eventData.eventId, eventType);
    return json({ ok: true, queued: true, eventId: eventData.eventId }, 202);
  }
};
