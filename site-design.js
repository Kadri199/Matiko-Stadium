import { db } from "./firebase.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js";

(async function applyPublishedMatikoDesign() {
  try {
    const snapshot = await getDoc(doc(db, "settings", "siteDesign"));
    if (!snapshot.exists()) return;
    const css = snapshot.data()?.publishedCss;
    if (typeof css !== "string" || !css.trim() || css.length > 45000) return;
    if (/@import|expression\s*\(|javascript\s*:|behavior\s*:|-moz-binding|<\/style/i.test(css)) return;
    const style = document.createElement("style");
    style.id = "matiko-published-visual-design";
    style.textContent = css;
    document.head.appendChild(style);
  } catch (error) {
    console.warn("Could not load published Matiko visual design; default site styling remains active.", error);
  }
})();