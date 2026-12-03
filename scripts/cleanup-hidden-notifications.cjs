const { initializeApp, cert } = require("firebase-admin/app");
const { getFirestore, Timestamp } = require("firebase-admin/firestore");

const OWNER_UID = "hU0pqkyVYMYhBQ5GBAPHcHemph23";
const PAGE_SIZE = 400;
const MAX_PAGES_PER_RUN = 5;

const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON || "{}");
if (!serviceAccount.project_id || !serviceAccount.private_key || !serviceAccount.client_email) {
  throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON is missing or invalid.");
}

initializeApp({ credential: cert(serviceAccount) });
const db = getFirestore();

async function main() {
  const cutoff = Timestamp.now();
  const baseQuery = db.collection("notifications")
    .where("deleteAfter", "<=", cutoff)
    .orderBy("deleteAfter", "asc")
    .limit(PAGE_SIZE);

  let cursor = null;
  let scanned = 0;
  let deleted = 0;
  let pages = 0;

  while (pages < MAX_PAGES_PER_RUN) {
    const pageQuery = cursor ? baseQuery.startAfter(cursor) : baseQuery;
    const snapshot = await pageQuery.get();
    if (snapshot.empty) break;

    const batch = db.batch();
    let pageDeletes = 0;

    for (const notificationDoc of snapshot.docs) {
      const data = notificationDoc.data();
      scanned++;
      // Remove admin notifications after their scheduled retention period.
      // Also clean up older notifications that used the previous hide fields.
      if (data.userUid === OWNER_UID && data.deleteAfter && (data.read === true || data.hiddenAt)) {
        batch.delete(notificationDoc.ref);
        pageDeletes++;
      }
    }

    if (pageDeletes) {
      await batch.commit();
      deleted += pageDeletes;
    }

    cursor = snapshot.docs[snapshot.docs.length - 1];
    pages++;
    if (snapshot.size < PAGE_SIZE) break;
  }

  console.log("Hidden notification cleanup complete. Scanned: " + scanned +
    ". Deleted: " + deleted + ". Pages: " + pages + ".");
}

main().catch(error => {
  console.error("Hidden notification cleanup failed:", error);
  process.exitCode = 1;
});
