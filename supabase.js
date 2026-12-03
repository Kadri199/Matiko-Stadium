import { auth } from "./firebase.js";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = "https://dvqgqdapzmelxfdvklxv.supabase.co";
const SUPABASE_KEY = "sb_publishable_HF6m7hZp7U_ufPXDFJQB9g_YVSUxrV-";

let client;
export function getSupabase() {
  if (!client) {
    client = createClient(SUPABASE_URL, SUPABASE_KEY, {
      accessToken: async () => auth.currentUser ? await auth.currentUser.getIdToken() : null
    });
  }
  return client;
}

export async function mirrorPublicRows(table, rows) {
  if (!rows?.length) return;
  const { error } = await getSupabase().from(table).upsert(
    rows.map(({ id, data }) => ({ id: String(id), data })),
    { onConflict: "id" }
  );
  if (error) throw new Error("Supabase " + table + ": " + error.message);
}

export async function mirrorPublicRow(table, id, data) {
  return mirrorPublicRows(table, [{ id, data }]);
}

export async function deletePublicRow(table, id) {
  const { error } = await getSupabase().from(table).delete().eq("id", String(id));
  if (error) throw new Error("Supabase " + table + ": " + error.message);
}

export async function readPublicRows(table) {
  const { data, error } = await getSupabase().from(table).select("id,data");
  if (error) throw new Error("Supabase " + table + ": " + error.message);
  return (data || []).map(row => ({ id: row.id, data: row.data || {} }));
}
