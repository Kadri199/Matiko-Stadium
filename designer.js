import { auth, db } from "./firebase.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js";
import { doc, getDoc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js";

const OWNER_UID = "hU0pqkyVYMYhBQ5GBAPHcHemph23";
const OWNER_EMAIL = "afterdark706@gmail.com";
const $ = id => document.getElementById(id);
const DRAFT_KEY = "matiko-visual-designer-draft-v1";
let editor = null;
let owner = null;

const previewMarkup = `
<header class="site-header">
  <div class="container nav-wrap">
    <a class="brand"><span class="brand-mark">⚽</span><span><strong>ملعب أولاد مبارك</strong><small>الملعب الجواري</small></span></a>
    <nav><a href="#results">نتائج المباريات</a>　<a href="#schedule">احجز موعداً</a>　<a href="#about">عن الملعب</a></nav>
    <button class="btn btn-light">دخول الإدارة</button>
  </div>
</header>
<section class="hero">
  <div class="hero-pattern"></div><div class="container hero-content">
    <span class="eyebrow">مرحباً بكم في ملعبنا</span>
    <h1>الملعب الجواري<br><em>أولاد مبارك</em></h1>
    <p>مكان المنافسة، الروح الرياضية، وصناعة أجمل اللحظات.</p>
    <div class="hero-actions"><a class="btn btn-lime">نتائج المباريات</a><a class="btn btn-outline">احجز موعداً</a></div>
    <div class="hero-note"><span class="live-dot"></span> المواعيد اليومية من 16:00 إلى 22:00</div>
  </div><div class="hero-ball">⚽</div>
</section>
<section class="section" id="results"><div class="container">
  <div class="section-heading"><div><span class="eyebrow green">حصيلة المنافسة</span><h2>نتائج المباريات</h2><p>المباريات المؤكدة والنتائج السابقة في مكان واحد.</p></div></div>
  <div class="results-grid"><article class="result-card"><div class="result-date">السبت - 18:00</div><div class="score-row"><strong>نسور أولاد مبارك</strong><b>3 : 2</b><strong>نجوم الحي</strong></div><div class="scorers"><div><b>مسجلو الفريق الأول</b><p>أحمد، ياسين</p></div><div><b>مسجلو الفريق الثاني</b><p>محمد</p></div></div></article></div>
</div></section>
<section class="section section-soft" id="schedule"><div class="container">
  <div class="section-heading"><div><span class="eyebrow green">نظّم مباراتك</span><h2>جدول المواعيد</h2><p>اختر اليوم ثم اطّلع على الفترات المتاحة.</p></div></div>
  <div class="schedule-toolbar"><label>اليوم</label><select><option>السبت</option></select><span class="legend">متاح　محجوز</span></div>
  <div class="slots-grid"><div class="slot-card">16:00 – 17:00　 متاح</div><div class="slot-card">17:00 – 18:00　 محجوز</div><div class="slot-card">18:00 – 19:00　 متاح</div></div>
</div></section>
<section class="section" id="challenges"><div class="container">
  <div class="section-heading"><div><span class="eyebrow green">التحدي يبدأ هنا</span><h2>تحدى الجميع</h2><p>ابحث عن فريق يواجه فريقك أو انشر تحدياً جديداً.</p></div><button class="btn btn-primary">＋ نشر تحدي</button></div>
  <div class="cards-grid"><article class="challenge-card"><span class="tag">تحدٍ مفتوح</span><h3>نسور أولاد مبارك</h3><p>نبحث عن فريق قوي لمباراة حماسية.</p><button class="btn btn-outline-dark">قبول التحدي</button></article></div>
</div></section>
<section class="section about-section" id="about"><div class="container"><div class="section-heading"><div><span class="eyebrow green">تعرف علينا</span><h2>عن الملعب</h2><p>مكان يجمعنا على الرياضة والروح الطيبة.</p></div></div></div></section>
<footer class="site-footer"><div class="container"><strong>الملعب الجواري أولاد مبارك</strong><p>نلتقي في الملعب ⚽</p></div></footer>`;

const canvasStyles = [
  "./styles.css?v=crest-popup-preview-20261214",
  "./modern-ui.css?v=20261220-premium-v2",
  "https://fonts.googleapis.com/css2?family=Cairo:wght@400;500;600;700;800;900&display=swap"
];

function status(text, error=false) {
  const node = $("designerStatus");
  if (node) { node.textContent = text; node.style.color = error ? "#ffb4a8" : "#b9e9d0"; }
}
function cleanCss(css) {
  const value = String(css || "");
  if (value.length > 45000) throw new Error("حجم التنسيقات كبير جداً.");
  if (/@import|expression\s*\(|javascript\s*:|behavior\s*:|-moz-binding|<\/style/i.test(value)) {
    throw new Error("تحتوي التنسيقات على تعليمة غير مسموح بها.");
  }
  return value;
}
function initEditor(savedProject) {
  if (!window.grapesjs) throw new Error("تعذر تحميل محرر GrapesJS. تحقق من اتصال الإنترنت ثم أعد المحاولة.");
  editor = window.grapesjs.init({
    container: "#gjs",
    height: "100%",
    width: "auto",
    fromElement: false,
    storageManager: false,
    components: savedProject?.components || previewMarkup,
    style: savedProject?.styles || "",
    projectData: savedProject || undefined,
    canvas: { styles: canvasStyles },
    deviceManager: { devices: [
      { id: "desktop", name: "كمبيوتر", width: "" },
      { id: "tablet", name: "لوحي", width: "768px", widthMedia: "992px" },
      { id: "mobile", name: "هاتف", width: "390px", widthMedia: "480px" }
    ]},
    selectorManager: { componentFirst: false },
    styleManager: { sectors: [
      { name: "الألوان والخلفية", open: true, properties: ["color","background","background-color","opacity"] },
      { name: "الخط والنص", open: false, properties: ["font-family","font-size","font-weight","line-height","letter-spacing","text-align","text-decoration"] },
      { name: "المسافات والأبعاد", open: false, properties: ["width","height","min-height","margin","padding"] },
      { name: "الحدود والظل", open: false, properties: ["border","border-radius","box-shadow"] },
      { name: "التخطيط", open: false, properties: ["display","flex-direction","justify-content","align-items","gap"] }
    ]}
  });
  editor.on("update", () => status("توجد تغييرات غير منشورة. احفظ المسودة أو انشر التصميم."));
}
function getProject() { return editor.getProjectData(); }
function loadDraft() {
  try { const raw = localStorage.getItem(DRAFT_KEY); return raw ? JSON.parse(raw) : null; }
  catch (error) { console.warn("Could not read local design draft:", error); return null; }
}
function bindControls() {
  $("desktopBtn").addEventListener("click", () => setDevice("desktop", "desktopBtn"));
  $("tabletBtn").addEventListener("click", () => setDevice("tablet", "tabletBtn"));
  $("mobileBtn").addEventListener("click", () => setDevice("mobile", "mobileBtn"));
  $("undoBtn").addEventListener("click", () => editor?.UndoManager.undo());
  $("redoBtn").addEventListener("click", () => editor?.UndoManager.redo());
  $("saveDraftBtn").addEventListener("click", () => {
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify(getProject())); status("تم حفظ المسودة على هذا المتصفح."); }
    catch (error) { status("تعذر حفظ المسودة: " + error.message, true); }
  });
  $("publishBtn").addEventListener("click", publishDesign);
}
function setDevice(device, buttonId) {
  editor?.setDevice(device);
  ["desktopBtn","tabletBtn","mobileBtn"].forEach(id => $(id).classList.toggle("active", id === buttonId));
}
async function publishDesign() {
  const button = $("publishBtn");
  if (!owner || !editor) return;
  if (!confirm("هل تريد نشر تنسيقات التصميم الحالية على الموقع؟ يمكنك التراجع لاحقاً بنشر تصميم آخر.")) return;
  button.disabled = true; button.textContent = "جارٍ النشر...";
  try {
    const publishedCss = cleanCss(editor.getCss());
    await setDoc(doc(db, "settings", "siteDesign"), {
      publishedCss,
      updatedAt: serverTimestamp(),
      updatedBy: owner.email || OWNER_EMAIL,
      editor: "GrapesJS 0.23.9",
      revision: 1
    }, { merge: true });
    localStorage.setItem(DRAFT_KEY, JSON.stringify(getProject()));
    status("تم نشر تنسيقات التصميم بنجاح. افتح الموقع أو حدّثه لمشاهدة التغييرات.");
  } catch (error) {
    console.error("Matiko design publish failed:", error);
    status("فشل النشر: " + (error?.message || "خطأ غير معروف"), true);
  } finally {
    button.disabled = false; button.textContent = "نشر التصميم";
  }
}

onAuthStateChanged(auth, async user => {
  if (!user) { location.replace("admin.html"); return; }
  if (user.uid !== OWNER_UID || user.email?.toLowerCase() !== OWNER_EMAIL) {
    $("authMessage").textContent = "هذا المحرر مخصص لصاحب الملعب فقط.";
    return;
  }
  owner = user;
  try {
    const draft = loadDraft();
    initEditor(draft);
    bindControls();
    $("authMessage").hidden = true;
    $("designerApp").hidden = false;
    status(draft ? "تم استرجاع آخر مسودة من هذا المتصفح." : "جاهز. اختر عنصراً من المعاينة لتعديل مظهره.");
    const live = await getDoc(doc(db, "settings", "siteDesign"));
    if (live.exists()) console.info("Current published design revision loaded.");
  } catch (error) {
    console.error("Designer initialization failed:", error);
    $("authMessage").textContent = error?.message || "تعذر تشغيل المحرر.";
  }
});