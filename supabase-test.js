import { auth } from "./firebase.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = "https://dvqgqdapzmelxfdvklxv.supabase.co";
const SUPABASE_KEY = "sb_publishable_HF6m7hZp7U_ufPXDFJQB9g_YVSUxrV-";
const output = document.getElementById("output");
const button = document.getElementById("test");

function show(value) {
  output.textContent = typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

onAuthStateChanged(auth, user => {
  if (user) {
    show("Firebase signed in: " + (user.email || user.uid) + "\nPress the test button.");
  } else {
    show("No Firebase user is signed in in this browser. Sign in to Matiko Stadium first, then reload this page.");
  }
});

button.addEventListener("click", async () => {
  button.disabled = true;
  try {
    const user = auth.currentUser;
    if (!user) throw new Error("No Firebase user is signed in. Sign in to Matiko Stadium first.");

    const token = await user.getIdToken(true);
    const payload = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    show({
      firebaseUser: user.email || user.uid,
      tokenSubject: payload.sub,
      tokenRole: payload.role || "(not present)",
      status: "Testing owner-only insert and delete…"
    });

    const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
      accessToken: async () => await auth.currentUser?.getIdToken() ?? null
    });

    const testId = "connection-test-" + crypto.randomUUID();
    const inserted = await supabase.from("public_news").insert({
      id: testId,
      data: { test: true, createdAt: new Date().toISOString() }
    }).select("id");

    if (inserted.error) {
      show({
        firebaseUser: user.email || user.uid,
        tokenSubject: payload.sub,
        tokenRole: payload.role || "(not present)",
        insert: "FAILED",
        error: inserted.error.message,
        details: inserted.error.details,
        hint: inserted.error.hint,
        code: inserted.error.code
      });
      return;
    }

    const removed = await supabase.from("public_news").delete().eq("id", testId);
    show({
      firebaseUser: user.email || user.uid,
      tokenSubject: payload.sub,
      tokenRole: payload.role || "(not present)",
      insert: "SUCCESS",
      delete: removed.error ? "FAILED" : "SUCCESS",
      deleteError: removed.error?.message || null,
      result: removed.error ? "Inserted test row remains; tell me the result so we can clean it up safely." : "Firebase authentication and owner write permissions are working."
    });
  } catch (error) {
    show({ error: error.message || String(error) });
  } finally {
    button.disabled = false;
  }
});