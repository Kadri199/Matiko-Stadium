# Matiko Stadium — Event-triggered notifications setup

The notification pipeline is event-driven. It does **not** use a cron schedule or poll Firestore every few minutes.

## 1. Deploy the Cloudflare Worker

1. Open Cloudflare Dashboard → Workers & Pages → Create Worker.
2. Name it exactly: `matiko-stadium-push-trigger`.
3. Replace the starter code with the contents of `notification-trigger-worker.js`.
4. Deploy the Worker.

The existing MyExam Worker uses the account subdomain `la3raba-9adri.workers.dev`, so the expected URL is:

`https://matiko-stadium-push-trigger.la3raba-9adri.workers.dev`

If Cloudflare shows a different subdomain, update `NOTIFICATION_TRIGGER_URL` in `push-trigger.js` before publishing the app.

## 2. Add Cloudflare Worker secrets

In the Worker → Settings → Variables and Secrets, add:

| Name | Value |
|---|---|
| `GITHUB_TOKEN` | Fine-grained GitHub token with access to `Kadri199/Matiko-Stadium` and **Actions: Read and write** permission |
| `FIREBASE_WEB_API_KEY` | The `apiKey` value in the project's `firebase.js` |

No `GITHUB_REPOSITORY` variable is required; the Worker defaults to `Kadri199/Matiko-Stadium`. No `GITHUB_WORKFLOW_ID` variable is required; it defaults to `push-notifications.yml`.

Keep the GitHub token private. Do not put it in browser code or commit it to the repository.

## 3. Check the GitHub Actions Firebase secret

In GitHub → Settings → Secrets and variables → Actions, ensure this repository secret exists:

- `FIREBASE_SERVICE_ACCOUNT_JSON`: the service-account JSON for the `matiko-stadium` Firebase project, used by the existing Firebase Admin sender.

The workflow already references this secret. It is not possible to read or verify its value from the repository.

## 4. Register phones for push notifications

On each Android phone:
1. Open the Matiko Stadium app.
2. Sign in to the team account, or the administrator account.
3. Press the existing **Activate notifications** button once and allow Android notifications.

The phone's FCM token is stored under `users/{uid}/deviceTokens`. Only registered devices can receive push notifications.

## 5. Events covered

- Admin creates a direct match booking → both registered teams named in the booking.
- Admin publishes news → all registered teams.
- A team publishes a challenge → the administrator and all other registered teams.
- A team requests a booking → administrator and the selected registered opponent team.
- Admin approves or rejects a booking → the requesting team and selected registered opponent.
- A new team account is registered → administrator.

The sender creates the corresponding in-app notification records as well as FCM push notifications. Event records are deduplicated by event ID.

## 6. Test

After deploying the Worker and confirming the GitHub secret:
1. Register or activate one admin phone and one team phone.
2. Publish a challenge from a team account.
3. Check GitHub → Actions → Send Matiko Stadium event notifications for the run result.
4. Confirm the admin phone and other team phones receive the expected alerts.

If a workflow fails, inspect its logs before repeating the test. The event sender logs the event type, recipient count, successful device deliveries, and devices without registered tokens.
