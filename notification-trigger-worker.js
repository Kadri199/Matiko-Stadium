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
    if (request.method === "GET" && pathname === "/health") return json({ ok: true, service: "matiko-stadium-push-trigger", version: "2026-12-13-chat-push-v2", chatMessagePush: true });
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
    if (eventType === "booking_decision" && !["approved", "rejected"].includes(eventData.status)) {
      return json({ error: "Invalid booking decision" }, 400);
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
