import { auth, db } from "./firebase.js";
import { readPublicRows } from "./supabase.js";
import { triggerMatikoNotification } from "./push-trigger.js";
import { attachGlobalIncomingCallListener } from "./webrtc-calls.js?v=global-popup-fix-20261213d";
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js";
import {
  doc, getDoc, getDocs, setDoc, collection, addDoc, deleteDoc, serverTimestamp, onSnapshot, query, where
} from "https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js";

const $ = (id) => document.getElementById(id);
$("year").textContent = new Date().getFullYear();

const OWNER_EMAIL = "afterdark706@gmail.com";
const OWNER_UID = "hU0pqkyVYMYhBQ5GBAPHcHemph23";
const isOwnerAccount = (user) => !!user && user.uid === OWNER_UID && user.email?.toLowerCase() === OWNER_EMAIL;
const defaultTimes = ["16:00 – 17:00","17:00 – 18:00","18:00 – 19:00","19:00 – 20:00","20:00 – 21:00","21:00 – 22:00"];
let times = [...defaultTimes];
const slotsGrid = $("slotsGrid");
let selectedSlot = "";
const arabicWeekdays = ["الأحد","الإثنين","الثلاثاء","الأربعاء","الخميس","الجمعة","السبت"];
const daySelect = $("daySelect");
daySelect.value = arabicWeekdays[new Date().getDay()];
let selectedDay = daySelect.value;
daySelect.addEventListener("change", () => {
  selectedDay = daySelect.value;
  renderSlots();
});
let approvedMatches = new Map();
const bookingSyncStatus = $("bookingSyncStatus");
let registeredTeamProfiles=[];
function sortTeamNames(values){return [...new Set(values.map(x=>String(x||"").trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b,"ar"));}
function populateOpponentOptions(){const select=$("teamTwo");if(!select)return;select.innerHTML="";const placeholder=document.createElement("option");placeholder.value="";placeholder.textContent="اختر الفريق المنافس";placeholder.disabled=true;placeholder.selected=true;select.appendChild(placeholder);const other=document.createElement("option");other.value="__other__";other.textContent="فريق آخر";select.appendChild(other);registeredTeamProfiles.filter(x=>x.uid!==currentUser?.uid).sort((a,b)=>String(a.fullName).localeCompare(String(b.fullName),"ar")).forEach(team=>{const option=document.createElement("option");option.value=team.uid;option.textContent=team.fullName;select.appendChild(option);});select.value="";toggleOtherTeamInput();}
function fillAdminMatchTeamSelect(id,placeholder){const select=$(id);if(!select)return;const previous=select.value;select.innerHTML="";const first=document.createElement("option");first.value="";first.textContent=placeholder;select.appendChild(first);const other=document.createElement("option");other.value="__other__";other.textContent="فريق آخر";select.appendChild(other);sortTeamNames(registeredTeamProfiles.map(x=>x.fullName)).forEach(name=>{const option=document.createElement("option");option.value=name;option.textContent=name;select.appendChild(option);});if([...select.options].some(x=>x.value===previous))select.value=previous;}
function toggleAdminOtherTeamInput(selectId,inputId){const select=$(selectId),input=$(inputId);if(!select||!input)return;const custom=select.value==="__other__";input.classList.toggle("hidden",!custom);input.disabled=!custom;input.required=custom;if(!custom)input.value="";}
function populateAdminMatchTeamOptions(){fillAdminMatchTeamSelect("adminMatchTeam1","اختر الفريق الأول");fillAdminMatchTeamSelect("adminMatchTeam2","اختر الفريق الثاني");toggleAdminOtherTeamInput("adminMatchTeam1","adminMatchTeam1Other");toggleAdminOtherTeamInput("adminMatchTeam2","adminMatchTeam2Other");}
$("adminMatchTeam1").addEventListener("change",()=>toggleAdminOtherTeamInput("adminMatchTeam1","adminMatchTeam1Other"));
$("adminMatchTeam2").addEventListener("change",()=>toggleAdminOtherTeamInput("adminMatchTeam2","adminMatchTeam2Other"));
function getAdminSelectedTeam(selectId,inputId){const value=$(selectId).value;return value==="__other__"?$(inputId).value.trim():value.trim();}
function configureBookingModalForCurrentUser(){const owner=isOwnerAccount(currentUser);const teamFields=["teamOneTeamWrap","teamTwoTeamWrap","teamTwoOtherWrap"];const adminFields=["teamOneAdminWrap","teamTwoAdminWrap"];teamFields.forEach(id=>{const el=$(id);el.hidden=owner;el.classList.toggle("hidden",owner);});adminFields.forEach(id=>{const el=$(id);el.hidden=!owner;el.classList.toggle("hidden",!owner);});$("teamOne").required=!owner;$("teamTwo").required=!owner;$("teamTwoOther").required=false;$("teamTwoOther").disabled=owner;$("adminMatchTeam1").required=owner;$("adminMatchTeam2").required=owner;$("requestSubmit").textContent=owner?"تأكيد الحجز مباشرة":"إرسال الطلب";if(owner)populateAdminMatchTeamOptions();else{populateOpponentOptions();toggleOtherTeamInput();}}
function toggleOtherTeamInput(){const select=$("teamTwo"),input=$("teamTwoOther"),wrap=$("teamTwoOtherWrap");if(!select||!input||!wrap)return;const custom=select.value==="__other__";wrap.classList.toggle("hidden",!custom);wrap.hidden=!custom;wrap.style.display=custom?"":"none";input.required=custom;input.disabled=!custom;if(!custom)input.value="";}
$("teamTwo").addEventListener("change",toggleOtherTeamInput);
onSnapshot(collection(db,"teamDirectory"),snapshot=>{registeredTeamProfiles=snapshot.docs.map(d=>({uid:d.id,...d.data()})).filter(d=>d.fullName);populateOpponentOptions();},error=>console.error("Could not load team directory:",error));

function setBookingSyncStatus(message, isError=false){ if(bookingSyncStatus){ bookingSyncStatus.textContent=message; bookingSyncStatus.classList.toggle("sync-error",isError); } }
function normalizeMatchKey(day, time){
  const normalizeArabic = value => String(value||"")
    .normalize("NFKC")
    .replace(/[\u064B-\u065F\u0670ـ]/g,"")
    .replace(/[أإآٱ]/g,"ا")
    .replace(/ى/g,"ي")
    .replace(/[٠-٩]/g,d=>String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
    .replace(/[۰-۹]/g,d=>String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/\s+/g,"")
    .trim();
  const cleanDay=normalizeArabic(day);
  const cleanTime=normalizeArabic(time).replace(/[–—−]/g,"-");
  return cleanDay+"|"+cleanTime;
}
let matchInfoBackdrop = null;
const TEAM_LINEUP_POSITIONS=[["striker","مهاجم"],["rightWing","جناح أيمن"],["leftWing","جناح أيسر"],["midfielder","وسط ميدان"],["defenderOne","مدافع أول"],["defenderTwo","مدافع ثاني"],["goalkeeper","حارس مرمى"]];
const publicTeamProfileCache=new Map();
const normalizePublicTeamName=value=>String(value||"").normalize("NFKC").replace(/[\\u064B-\\u065F\\u0670ـ]/g,"").replace(/[أإآٱ]/g,"ا").replace(/ى/g,"ي").replace(/\\s+/g,"").toLowerCase();
async function getPublicTeamProfile(uid,name){
  let resolvedUid=String(uid||"").trim();
  if((!resolvedUid||resolvedUid==="admin")&&name){
    const found=registeredTeamProfiles.find(team=>normalizePublicTeamName(team.fullName)===normalizePublicTeamName(name));
    resolvedUid=found?.uid||"";
  }
  if(!resolvedUid||resolvedUid==="admin")return null;
  if(!publicTeamProfileCache.has(resolvedUid)){
    publicTeamProfileCache.set(resolvedUid,getDoc(doc(db,"teamDirectory",resolvedUid)).then(snap=>snap.exists()?snap.data():null).catch(error=>{console.warn("Could not load public team lineup:",error);return null;}));
  }
  return publicTeamProfileCache.get(resolvedUid);
}
function buildLineupSide(name,profile,side){
  const sideEl=document.createElement("section");sideEl.className="lineup-side lineup-side-"+side;
  const head=document.createElement("div");head.className="lineup-side-head";
  if(profile?.crest){const crest=document.createElement("img");crest.src=profile.crest;crest.alt="";crest.className="lineup-side-crest";head.append(crest);}
  const title=document.createElement("strong");title.textContent=name||"فريق";head.append(title);sideEl.append(head);
  const pitch=document.createElement("div");pitch.className="lineup-half-pitch";
  const realPlayerFaces={
    striker:"https://commons.wikimedia.org/wiki/Special:FilePath/Cristiano_Ronaldo_2018_(cropped).jpg?width=120",
    rightWing:"https://commons.wikimedia.org/wiki/Special:FilePath/Mo_Salah.jpg?width=120",
    leftWing:"https://commons.wikimedia.org/wiki/Special:FilePath/Neymar_PSG.jpg?width=120",
    midfielder:"https://commons.wikimedia.org/wiki/Special:FilePath/Luka_Modric.jpg?width=120",
    defenderOne:"https://commons.wikimedia.org/wiki/Special:FilePath/Virgil_van_Dijk_2019.jpg?width=120",
    defenderTwo:"https://commons.wikimedia.org/wiki/Special:FilePath/Sergio_Ramos.jpg?width=120",
    goalkeeper:"https://commons.wikimedia.org/wiki/Special:FilePath/S04_Manuel_Neuner_01.jpg?width=120"
  };
  // Each half is laid out from its own goal toward the halfway line.
  // Keep the goalkeeper on the OUTSIDE goal line and the striker nearest the centre.
  const positions=side==="home"
    ?{goalkeeper:[3,50],defenderOne:[23,34],defenderTwo:[23,66],midfielder:[48,50],rightWing:[70,27],leftWing:[70,73],striker:[97,50]}
    :{goalkeeper:[97,50],defenderOne:[77,34],defenderTwo:[77,66],midfielder:[52,50],rightWing:[30,27],leftWing:[30,73],striker:[3,50]};
  TEAM_LINEUP_POSITIONS.forEach(([key,label])=>{
    const [x,y]=positions[key];const player=document.createElement("div");player.className="lineup-player lineup-player-"+key;player.style.setProperty("position","absolute","important");player.style.setProperty("left",x+"%","important");player.style.setProperty("top",y+"%","important");
    const avatar=document.createElement("span");avatar.className="lineup-player-avatar";avatar.setAttribute("role","img");avatar.setAttribute("aria-label",label);
    const face=document.createElement("img");face.src=realPlayerFaces[key];face.alt=label+" footballer";face.loading="lazy";face.referrerPolicy="no-referrer";
    face.onerror=()=>{avatar.classList.add("lineup-avatar-fallback");avatar.textContent="⚽";};
    avatar.append(face);
    const playerName=document.createElement("span");playerName.className="lineup-player-name";playerName.textContent=String(profile?.lineup?.[key]||"").trim()||"—";
    const position=document.createElement("small");position.textContent=label;
    player.append(avatar,playerName,position);pitch.append(player);
  });
  sideEl.append(pitch);
  if(!profile?.lineup||!Object.values(profile.lineup).some(value=>String(value||"").trim())){
    const empty=document.createElement("p");empty.className="lineup-empty";empty.textContent="لم يضف هذا الفريق تشكيلته بعد.";sideEl.append(empty);
  }
  return sideEl;
}
async function renderBookedMatchLineups(match,host){
  host.innerHTML='<p class="lineup-loading">جارٍ تحميل تشكيلتي الفريقين...</p>';
  const [home,away]=await Promise.all([
    getPublicTeamProfile(match.teamUid,match.teamName||match.team1),
    getPublicTeamProfile(match.opponentUid,match.opponentName||match.team2)
  ]);
  if(!matchInfoBackdrop?.classList.contains("open"))return;
  host.innerHTML="";
  const field=document.createElement("div");field.className="lineup-match-field";
  field.append(buildLineupSide(match.teamName||match.team1||"الفريق الأول",home,"home"));
  const vs=document.createElement("div");vs.className="lineup-field-vs";vs.textContent="VS";field.append(vs);
  field.append(buildLineupSide(match.opponentName||match.team2||"الفريق الثاني",away,"away"));
  host.append(field);
}
function showApprovedMatch(match){
  if(!matchInfoBackdrop){
    matchInfoBackdrop=document.createElement("div");
    matchInfoBackdrop.className="modal-backdrop";
    matchInfoBackdrop.id="approvedMatchBackdrop";
    matchInfoBackdrop.innerHTML='<section class="modal match-info-modal" role="dialog" aria-modal="true" aria-label="تفاصيل المباراة"><button type="button" class="modal-close" aria-label="إغلاق">×</button><div class="match-team match-team-home"></div><div class="match-vs">VS</div><div class="match-team match-team-away"></div><p class="match-info-time"></p><h3 class="lineup-modal-title">تشكيلة الفريقين</h3><div class="lineup-modal-content"></div><button type="button" class="btn btn-primary admin-add-result hidden">إدراج النتيجة والهدافين</button></section>';
    document.body.appendChild(matchInfoBackdrop);
    matchInfoBackdrop.querySelector(".modal-close").addEventListener("click",()=>matchInfoBackdrop.classList.remove("open"));
    matchInfoBackdrop.addEventListener("click",e=>{if(e.target===matchInfoBackdrop)matchInfoBackdrop.classList.remove("open");});
  }
  matchInfoBackdrop.querySelector(".match-team-home").textContent=match.teamName||match.team1||"الفريق الأول";
  matchInfoBackdrop.querySelector(".match-team-away").textContent=match.opponentName||match.team2||"الفريق الثاني";
  matchInfoBackdrop.querySelector(".match-info-time").textContent=(match.day||"")+" — "+(match.time||"");
  const adminResultButton=matchInfoBackdrop.querySelector(".admin-add-result");
  adminResultButton.classList.toggle("hidden",!isOwnerAccount(currentUser));
  adminResultButton.onclick=()=>{
    if(!isOwnerAccount(currentUser))return;
    const params=new URLSearchParams({panel:"results",bookingResult:"1",bookingId:match.id||"",team1:match.teamName||match.team1||"",team2:match.opponentName||match.team2||"",day:match.day||"",time:match.time||""});
    location.href="admin.html?"+params.toString();
  };
  matchInfoBackdrop.classList.add("open");
  renderBookedMatchLineups(match,matchInfoBackdrop.querySelector(".lineup-modal-content"));
}
let authMode = "login";
let currentUser = null;
let stopHomepageIncomingCalls = null;

function showMessage(id, message, isError = true) {
  const el = $(id);
  el.textContent = message;
  el.style.color = isError ? "#a34d43" : "#16704d";
}

function renderSlots(){
  slotsGrid.innerHTML = "";
  times.forEach((time) => {
    const button = document.createElement("button");
    const key = normalizeMatchKey(selectedDay,time);
    const match = approvedMatches.get(key);
    const isBooked = Boolean(match && match.status === "approved");
    button.className = isBooked ? "slot booked-slot" : "slot";
    button.innerHTML = `${time}<small>${isBooked ? (match ? "اضغط لعرض المباراة" : "محجوز — تمت الموافقة") : "متاح — اضغط لطلب الحجز"}</small>`;
    if (isBooked) {
      button.addEventListener("click", () => { if(match) showApprovedMatch(match); });
      button.setAttribute("aria-label",match ? `مباراة ${match.teamName} ضد ${match.opponentName}` : "موعد محجوز");
    } else button.addEventListener("click", () => {
      selectedSlot = time;
      $("requestTitle").textContent = (isOwnerAccount(currentUser)?"حجز مباراة من الإدارة — ":"طلب حجز — ") + selectedDay + " — " + time;
      $("requestMessage").textContent = currentUser ? "" : "يرجى تسجيل الدخول أولاً لإرسال طلب الحجز.";
      configureBookingModalForCurrentUser();
      $("requestBackdrop").classList.add("open");
    });
    slotsGrid.appendChild(button);
  });
}
renderSlots();

onSnapshot(doc(db, "settings", "schedule"), snapshot => {
  const data = snapshot.exists() ? snapshot.data() : {};
  const configuredTimes = Array.isArray(data.times)
    ? data.times.map(value => String(value).trim()).filter(Boolean)
    : [];
  times = configuredTimes.length ? configuredTimes : [...defaultTimes];
  if (!times.includes(selectedSlot)) selectedSlot = "";
  renderSlots();
}, error => console.error("Could not load schedule settings:", error));

onSnapshot(query(collection(db, "bookings"), where("status", "==", "approved")), snapshot => {
  approvedMatches = new Map();
  snapshot.docs.forEach(item => {
    const match = {id:item.id,...item.data()};
    if (match.day && match.time) approvedMatches.set(normalizeMatchKey(match.day,match.time), match);
  });
  // Reuse this same live snapshot for homepage results instead of opening
  // a second identical Firestore listener.
  latestApprovedBookingsSnapshot = snapshot;
  renderSlots();
  if (latestResultsSnapshot) renderHomepageResults();
  setBookingSyncStatus(approvedMatches.size ? `المواعيد المؤكدة: ${approvedMatches.size}` : "لا توجد مواعيد مؤكدة حالياً.");
}, error => {
  console.error("Could not load approved match details:", error);
  setBookingSyncStatus("تعذر تحميل الحجوزات المؤكدة. تحقق من صلاحيات قراءة الحجوزات في Firestore.", true);
});

function renderHomepageChallenges(snapshot) {
  const host = $("challengeList");
  host.innerHTML = "";
  const items = snapshot.docs
    .map(item => ({ id: item.id, ...item.data() }))
    .sort((a,b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
  if (!items.length) {
    host.innerHTML = '<article class="empty-card"><span>🏆</span><h3>لا توجد تحديات مفتوحة حالياً</h3><p>سجّل الدخول وانشر تحدياً لفريقك.</p></article>';
    return;
  }
  items.forEach(item => {
    const card = document.createElement("article");
    card.className = "challenge-card";
    const top = document.createElement("div");
    top.className = "card-top";
    const tag = document.createElement("span");
    tag.className = "tag";
    tag.textContent = "تحدٍ مفتوح";
    top.append(tag);
    const title = document.createElement("h3");
    title.textContent = item.teamName || "فريق";
    const meta = document.createElement("div");
    meta.className = "match-meta";
    const day = document.createElement("span");
    day.textContent = "📅 " + (item.day || "");
    const time = document.createElement("span");
    time.textContent = "🕕 " + (item.time || "");
    meta.append(day,time);
    const note = document.createElement("p");
    note.textContent = item.note || "لا توجد ملاحظة.";
    const interestCount = Object.keys(item.acceptedTeams || {}).length;
    const interest = document.createElement("small");
    interest.textContent = "👥 " + interestCount + " فريق مهتم";
    interest.style.cssText = "display:block;color:#527064;margin:8px 0 12px;font-weight:700";
    const action = document.createElement("button");
    action.className = "btn btn-outline-dark";
    action.textContent = "قبول التحدي";
    action.addEventListener("click", () => {
      if (currentUser && !isOwnerAccount(currentUser)) location.href = "team.html";
      else openAuth("login");
    });
    card.append(top,title,meta,note,interest,action);
    host.append(card);
  });
}


function renderHomepageNews(snapshot) {
  const host = $("newsList");
  host.innerHTML = "";
  const items = snapshot.docs
    .map(item => ({ id: item.id, ...item.data() }))
    .sort((a, b) => {
      const ta = a.createdAt?.seconds || 0;
      const tb = b.createdAt?.seconds || 0;
      return tb - ta;
    });

  if (!items.length) {
    host.innerHTML = '<article class="news-placeholder"><span>📰</span><h3>لا توجد أخبار حالياً</h3><p>ستظهر هنا أخبار وإعلانات إدارة الملعب عند نشرها.</p></article>';
    return;
  }

  items.forEach(item => {
    const card = document.createElement("article");
    card.className = "news-card";
    if (item.videoUrl) {
      let videoType=item.videoType||"";
      if(!videoType){try{const u=new URL(item.videoUrl);videoType=u.hostname.includes("youtu")||u.hostname==="youtu.be"?"youtube":u.hostname.includes("facebook")||u.hostname==="fb.watch"?"facebook":u.hostname.includes("tiktok")?"tiktok":"";}catch(_){}}
      const orientation=item.videoOrientation||"auto";
      let facebookPortrait=false;
      if(videoType==="facebook"&&orientation==="auto"){try{facebookPortrait=/\/reel\//i.test(new URL(item.videoUrl).pathname);}catch(_){}}
      const portrait=videoType==="facebook"||orientation==="portrait"||(orientation==="auto"&&(videoType==="tiktok"||videoType==="instagram"||facebookPortrait));
      let embedUrl="";
      if(videoType==="youtube"){try{const u=new URL(item.videoUrl);const id=u.hostname==="youtu.be"?u.pathname.split("/").filter(Boolean)[0]:u.searchParams.get("v");if(id)embedUrl="https://www.youtube-nocookie.com/embed/"+encodeURIComponent(id);}catch(_){}}
      else if(videoType==="facebook"){const fbWidth=portrait?390:560;const fbHeight=portrait?693:315;embedUrl="https://www.facebook.com/plugins/video.php?href="+encodeURIComponent(item.videoUrl)+"&show_text=false&width="+fbWidth+"&height="+fbHeight;}
      else if(videoType==="tiktok"){const match=item.videoUrl.match(/\/video\/(\d+)/);if(match)embedUrl="https://www.tiktok.com/player/v1/"+match[1];}
      else if(videoType==="instagram"){try{const u=new URL(item.videoUrl);const parts=u.pathname.split("/").filter(Boolean);if(["reel","reels","p","tv"].includes(parts[0])&&parts[1])embedUrl="https://www.instagram.com/"+parts[0]+"/"+parts[1]+"/embed/";}catch(_){}}
      if(embedUrl){
        const videoWrap=document.createElement("div");
        videoWrap.className="news-video-wrap "+(portrait?"news-video-portrait":"news-video-wide");
        const frame=document.createElement("iframe");
        frame.className="news-video";
        frame.src=embedUrl;
        frame.title=item.title||"فيديو من الملعب";
        frame.loading="lazy";
        frame.allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share";
        frame.referrerPolicy="strict-origin-when-cross-origin";
        frame.allowFullscreen=true;
        videoWrap.appendChild(frame);
        card.appendChild(videoWrap);
      }
    } else if (item.imageUrl) {
      const img = document.createElement("img");
      img.className = "news-image";
      img.src = item.imageUrl;
      img.alt = item.title || "صورة الخبر";
      img.loading = "lazy";
      card.appendChild(img);
    }
    const content = document.createElement("div");
    content.className = "news-content";
    const title = document.createElement("h3");
    title.textContent = item.title || "خبر من إدارة الملعب";
    const body = document.createElement("p");
    body.textContent = item.body || "";
    content.append(title, body);
    if (item.createdAt?.toDate) {
      const date = document.createElement("time");
      date.className = "news-date";
      date.dateTime = item.createdAt.toDate().toISOString();
      date.textContent = item.createdAt.toDate().toLocaleDateString("ar-DZ");
      content.appendChild(date);
    }
    card.appendChild(content);
    host.appendChild(card);
  });
}

let latestResultsSnapshot = null;
let latestApprovedBookingsSnapshot = null;
function renderHomepageResults() {
  const host = $("resultsList");
  host.innerHTML = "";
  const previousResults = (latestResultsSnapshot?.docs || []).map(item => ({ id:item.id, ...item.data(), _upcoming:false }));
  const upcomingBookings = (latestApprovedBookingsSnapshot?.docs || []).map(item => ({ id:item.id, ...item.data(), _upcoming:true }));
  const items = [...upcomingBookings,...previousResults].sort((a,b)=>{
    if(a._upcoming!==b._upcoming)return a._upcoming?-1:1;
    const ta=a.createdAt?.seconds||(a.date?Date.parse(a.date)/1000:0);
    const tb=b.createdAt?.seconds||(b.date?Date.parse(b.date)/1000:0);
    return tb-ta;
  });

  if (!items.length) {
    host.innerHTML = '<article class="result-card"><div class="result-date">لا توجد نتائج منشورة بعد</div><div class="score-row"><strong>ننتظر المباراة القادمة</strong></div></article>';
    return;
  }

  const formatScorers = scorers => {
    if (!Array.isArray(scorers) || !scorers.length) return "—";
    return scorers.map(player => {
      const name = String(player.name || "").trim();
      const goals = Number(player.goals || 0);
      return name ? (goals > 0 ? name + " (" + goals + ")" : name) : "";
    }).filter(Boolean).join("، ") || "—";
  };

  items.forEach(item => {
    const card = document.createElement("article");
    card.className = "result-card broadcast-card";

    const top = document.createElement("div");
    top.className = "broadcast-topline";
    const brand = document.createElement("span");
    brand.className = "broadcast-brand";
    brand.textContent = "MATIKO SPORTS";
    const status = document.createElement("span");
    status.className = "broadcast-status";
    if (item._upcoming) {
      status.classList.add("broadcast-live");
      const liveDot = document.createElement("i");
      liveDot.className = "broadcast-live-dot";
      liveDot.setAttribute("aria-hidden", "true");
      const liveLabel = document.createElement("span");
      liveLabel.textContent = "LIVE";
      status.append(liveDot, liveLabel);
    } else {
      status.textContent = "نهاية المباراة";
    }
    top.append(brand, status);

    const date = document.createElement("div");
    date.className = "broadcast-date";
    if(item._upcoming){
      date.textContent="📅 "+(item.day||"موعد المباراة");
    }else if (item.date) {
      const parsed = new Date(item.date + "T00:00:00");
      date.textContent = Number.isNaN(parsed.getTime()) ? item.date : parsed.toLocaleDateString("ar-DZ", { day: "numeric", month: "long", year: "numeric" });
    } else {
      date.textContent = "نتيجة مباراة";
    }
    const time = document.createElement("div");
    time.className = "broadcast-time";
    time.textContent = item.time || "";

    const scoreRow = document.createElement("div");
    scoreRow.className = "broadcast-score-row";
    const knownClubCrests = [
      { names:["real madrid","ريال مدريد"], url:"https://upload.wikimedia.org/wikipedia/en/5/56/Real_Madrid_CF.svg" },
      { names:["barcelona","fc barcelona","برشلونة"], url:"https://upload.wikimedia.org/wikipedia/en/4/47/FC_Barcelona_%28crest%29.svg" },
      { names:["manchester united","man united","مانشستر يونايتد"], url:"https://upload.wikimedia.org/wikipedia/en/7/7a/Manchester_United_FC_crest.svg" },
      { names:["liverpool","ليفربول"], url:"https://upload.wikimedia.org/wikipedia/en/0/0c/Liverpool_FC.svg" },
      { names:["manchester city","مانشستر سيتي"], url:"https://upload.wikimedia.org/wikipedia/en/e/eb/Manchester_City_FC_badge.svg" },
      { names:["arsenal","ارسنال","أرسنال"], url:"https://upload.wikimedia.org/wikipedia/en/5/53/Arsenal_FC.svg" },
      { names:["chelsea","تشيلسي"], url:"https://upload.wikimedia.org/wikipedia/en/c/cc/Chelsea_FC.svg" },
      { names:["tottenham","tottenham hotspur","توتنهام"], url:"https://upload.wikimedia.org/wikipedia/en/b/b4/Tottenham_Hotspur.svg" },
      { names:["bayern munich","fc bayern","fc bayern munich","fc bayern münchen","bayern münchen","bayern","بايرن ميونخ","بايرن ميونيخ","بايرن"], url:"https://upload.wikimedia.org/wikipedia/commons/8/8d/FC_Bayern_M%C3%BCnchen_logo_%282024%29.svg" },
      { names:["borussia dortmund","dortmund","بوروسيا دورتموند","دورتموند"], url:"https://upload.wikimedia.org/wikipedia/commons/6/67/Borussia_Dortmund_logo.svg" },
      { names:["paris saint-germain","paris saint germain","psg","باريس سان جيرمان"], url:"https://upload.wikimedia.org/wikipedia/en/a/a7/Paris_Saint-Germain_F.C..svg" },
      { names:["juventus","يوفنتوس"], url:"https://commons.wikimedia.org/wiki/Special:FilePath/Juventus_FC_2017_logo.svg" },
      { names:["inter milan","inter","انتر ميلان","إنتر ميلان"], url:"https://upload.wikimedia.org/wikipedia/commons/0/05/FC_Internazionale_Milano_2021.svg" },
      { names:["ac milan","milan","ميلان"], url:"https://upload.wikimedia.org/wikipedia/commons/d/d0/Logo_of_AC_Milan.svg" },
      { names:["atletico madrid","اتلتيكو مدريد","أتلتيكو مدريد"], url:"https://commons.wikimedia.org/wiki/Special:FilePath/Atletico_Madrid_2017_logo.svg" },
      { names:["ajax","أياكس","اياكس"], url:"https://upload.wikimedia.org/wikipedia/en/7/79/Ajax_Amsterdam.svg" },
      { names:["newcastle united","newcastle","نيوكاسل"], url:"https://commons.wikimedia.org/wiki/Special:FilePath/Newcastle_United_Logo.svg" },
      { names:["aston villa","استون فيلا","أستون فيلا"], url:"https://commons.wikimedia.org/wiki/Special:FilePath/Aston_Villa_FC_crest_%282023%29.svg" },
      { names:["west ham","west ham united","وست هام"], url:"https://upload.wikimedia.org/wikipedia/en/c/c2/West_Ham_United_FC_logo.svg" },
      { names:["everton","ايفرتون","إيفرتون"], url:"https://upload.wikimedia.org/wikipedia/en/7/7c/Everton_FC_logo.svg" },
      { names:["nottingham forest","نوتنغهام فورست"], url:"https://upload.wikimedia.org/wikipedia/en/e/e5/Nottingham_Forest_F.C._logo.svg" },
      { names:["rb leipzig","leipzig","لايبزيغ"], url:"https://upload.wikimedia.org/wikipedia/en/0/04/RB_Leipzig_2014_logo.svg" },
      { names:["bayer leverkusen","leverkusen","باير ليفركوزن"], url:"https://upload.wikimedia.org/wikipedia/en/5/59/Bayer_04_Leverkusen_logo.svg" },
      { names:["roma","as roma","روما"], url:"https://upload.wikimedia.org/wikipedia/en/f/f7/AS_Roma_logo_%282017%29.svg" },
      { names:["napoli","نابولي"], url:"https://upload.wikimedia.org/wikipedia/commons/2/2d/SSC_Neapel.svg" },
      { names:["porto","fc porto","بورتو"], url:"https://upload.wikimedia.org/wikipedia/en/f/f1/FC_Porto.svg" },
      { names:["benfica","بنفيكا"], url:"https://upload.wikimedia.org/wikipedia/en/a/a2/SL_Benfica_logo.svg" },
      { names:["sporting lisbon","sporting cp","سبورتينغ لشبونة"], url:"https://upload.wikimedia.org/wikipedia/en/3/3e/Sporting_Clube_de_Portugal_%28Logo%29.svg" },
      { names:["marseille","olympique marseille","مارسيليا"], url:"https://upload.wikimedia.org/wikipedia/commons/d/d8/Olympique_Marseille_logo.svg" },
      { names:["lyon","olympique lyonnais","ليون"], url:"https://commons.wikimedia.org/wiki/Special:FilePath/Olympique_Lyonnais.svg" },
      { names:["monaco","as monaco","موناكو"], url:"https://commons.wikimedia.org/wiki/Special:FilePath/AS_Monaco_FC.svg" },
      { names:["celtic","سيلتيك"], url:"https://upload.wikimedia.org/wikipedia/en/3/35/Celtic_FC.svg" },
      { names:["rangers","رينجرز"], url:"https://upload.wikimedia.org/wikipedia/en/4/43/Rangers_FC.svg" },
      { names:["galatasaray","غلطة سراي","جالاتاسراي"], url:"https://upload.wikimedia.org/wikipedia/commons/2/20/Galatasaray_Sports_Club_Logo.svg" },
      { names:["fenerbahce","فنربخشة"], url:"https://upload.wikimedia.org/wikipedia/en/3/39/Fenerbah%C3%A7e.svg" },
      { names:["al ahly","al-ahly","الاهلي","الأهلي"], url:"https://commons.wikimedia.org/wiki/Special:FilePath/Al-Ahly_SC_Logo_1952.svg" },
      { names:["zamalek","الزمالك"], url:"https://commons.wikimedia.org/wiki/Special:FilePath/Zamalek_SC_Logo.svg" },
      { names:["usm alger","اتحاد العاصمة","اتحاد الجزائر"], url:"https://commons.wikimedia.org/wiki/Special:FilePath/USMAlger4Stars.png" },
      { names:["js kabylie","شبيبة القبائل"], url:"https://commons.wikimedia.org/wiki/Special:FilePath/Logo_JS_Kabylie.svg" }
    ];
    const normalizeClubName = value => String(value || "").toLowerCase().normalize("NFKD")
      .replace(/[\u064B-\u065F\u0670ـ]/g,"").replace(/[أإآٱ]/g,"ا")
      .replace(/[^a-z0-9\u0600-\u06ff]/g,"");
    const knownNationalTeams = [
      {names:["italy","italia","italian national team","ايطاليا","إيطاليا"],code:"it"},
      {names:["algeria","الجزائر"],code:"dz"},
      {names:["france","فرنسا"],code:"fr"},
      {names:["brazil","brasil","البرازيل"],code:"br"},
      {names:["argentina","الارجنتين","الأرجنتين"],code:"ar"},
      {names:["germany","المانيا","ألمانيا"],code:"de"},
      {names:["spain","اسبانيا","إسبانيا"],code:"es"},
      {names:["portugal","البرتغال"],code:"pt"},
      {names:["england","انجلترا","إنجلترا"],code:"gb-eng"},
      {names:["morocco","المغرب"],code:"ma"},
      {names:["tunisia","تونس"],code:"tn"},
      {names:["egypt","مصر"],code:"eg"},
      {names:["saudi arabia","السعودية"],code:"sa"},
      {names:["netherlands","holland","هولندا","هولندا"],code:"nl"},
      {names:["belgium","بلجيكا"],code:"be"},
      {names:["croatia","كرواتيا"],code:"hr"},
      {names:["japan","اليابان"],code:"jp"},
      {names:["south korea","كوريا الجنوبية"],code:"kr"},
      {names:["senegal","السنغال"],code:"sn"},
      {names:["nigeria","نيجيريا"],code:"ng"},
      {names:["cameroon","الكاميرون"],code:"cm"},
      {names:["ivory coast","cote d ivoire","ساحل العاج"],code:"ci"},
      {names:["ghana","غانا"],code:"gh"},
      {names:["united states","usa","امريكا","أمريكا"],code:"us"},
      {names:["mexico","المكسيك"],code:"mx"},
      {names:["uruguay","اوروغواي","أوروغواي"],code:"uy"},
      {names:["switzerland","سويسرا"],code:"ch"},
      {names:["turkey","turkiye","تركيا"],code:"tr"},
      {names:["russia","روسيا"],code:"ru"}
    ];
    const makeTeam = (name, side) => {
      const team = document.createElement("div");
      team.className = "broadcast-team broadcast-team-" + side;
      const cleanName = normalizeClubName(name);
      const club = knownClubCrests.find(entry => entry.names.some(alias => normalizeClubName(alias) === cleanName));
      const country = knownNationalTeams.find(entry => entry.names.some(alias => normalizeClubName(alias) === cleanName));
      if (item[side === "home" ? "crest1" : "crest2"]) {
        const chosenCrest = document.createElement("img");
        chosenCrest.className = "broadcast-crest-img";
        chosenCrest.src = item[side === "home" ? "crest1" : "crest2"];
        chosenCrest.alt = "شعار " + name;
        chosenCrest.loading = "lazy";
        chosenCrest.onerror = () => { chosenCrest.replaceWith(makeFallbackCrest(name)); };
        team.appendChild(chosenCrest);
      } else if (club) {
        const crest = document.createElement("img");
        crest.className = "broadcast-crest-img";
        if (normalizeClubName(name).includes("bayern")) crest.classList.add("broadcast-crest-bayern");
        crest.src = club.url;
        crest.alt = "شعار " + name;
        crest.loading = "lazy";
        crest.referrerPolicy = "no-referrer";
        crest.onerror = () => { crest.replaceWith(makeFallbackCrest(name)); };
        team.appendChild(crest);
      } else if (country) {
        const flag = document.createElement("img");
        flag.className = "broadcast-crest-img broadcast-country-flag";
        flag.src = "https://flagcdn.com/" + country.code + ".svg";
        flag.alt = "علم " + name;
        flag.loading = "lazy";
        flag.onerror = () => { flag.replaceWith(makeFallbackCrest(name)); };
        team.appendChild(flag);
      } else {
        team.appendChild(makeFallbackCrest(name));
      }
      const label = document.createElement("strong");
      label.textContent = name || (side === "home" ? "الفريق الأول" : "الفريق الثاني");
      team.appendChild(label);
      return team;
    };
    const makeFallbackCrest = (teamName) => {
      const normalized = String(teamName || "").trim();
      let hash = 2166136261;
      for (let i = 0; i < normalized.length; i++) hash = Math.imul(hash ^ normalized.charCodeAt(i), 16777619) >>> 0;
      const palettes = [["#123b70","#e9c46a"],["#8b1e2d","#f3d7a2"],["#075b4b","#f2f5e9"],["#33256f","#e7b94e"],["#202a44","#e65d45"],["#8a4c16","#f6e4bd"],["#12647a","#f2f2f2"],["#4b275f","#d6a7e8"]];
      const [main,accent] = palettes[hash % palettes.length];
      const initials = normalized.replace(/[^\p{L}\p{N} ]/gu," ").trim().split(/\s+/).filter(Boolean).slice(0,2).map(part=>Array.from(part)[0]||"").join("").toUpperCase() || "FC";
      const stripe = hash % 3;
      const stripes = stripe===0 ? '<path d="M25 25h12v42H25zm28 0h12v42H53z" fill="'+accent+'" opacity=".9"/>' : stripe===1 ? '<path d="M25 25l42 42h-14L25 39zM67 25L25 67V53l28-28z" fill="'+accent+'" opacity=".75"/>' : '<path d="M25 35h42v8H25zm0 17h42v8H25z" fill="'+accent+'" opacity=".8"/>';
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 92 104"><path d="M8 8h76v48c0 21-16 34-38 43C24 90 8 77 8 56z" fill="'+main+'" stroke="'+accent+'" stroke-width="5"/><path d="M17 17h58v39c0 17-12 27-29 35-17-8-29-18-29-35z" fill="none" stroke="'+accent+'" stroke-width="2"/>'+stripes+'<circle cx="46" cy="45" r="17" fill="'+main+'" stroke="'+accent+'" stroke-width="2"/><text x="46" y="51" text-anchor="middle" font-family="Arial,sans-serif" font-size="'+(initials.length>1?13:18)+'" font-weight="900" fill="#fff">'+initials+'</text><path d="M28 75h36" stroke="'+accent+'" stroke-width="3" stroke-linecap="round"/></svg>';
      const crest = document.createElement("div");
      crest.className = "broadcast-crest broadcast-crest-random";
      crest.setAttribute("role","img");
      crest.setAttribute("aria-label","شعار افتراضي لفريق "+normalized);
      crest.style.width="58px";crest.style.height="64px";crest.style.padding="0";crest.style.border="0";crest.innerHTML=svg;
      return crest;
    };
    // Resolve names from either booking records or published results.
    // This also supports older records and manually entered admin team names.
    const firstNonEmptyName = (...values) => values.map(value => String(value ?? "").trim()).find(Boolean) || "";
    const displayTeam1 = firstNonEmptyName(item.teamName, item.team1, item.homeTeam, item.teamA, item.team);
    const displayTeam2 = firstNonEmptyName(item.opponentName, item.team2, item.awayTeam, item.teamB, item.opponent);
    const team1 = makeTeam(displayTeam1, "home");
    const team2 = makeTeam(displayTeam2, "away");
    const homeScore = Number(item.score1);
    const awayScore = Number(item.score2);
    if (!item._upcoming && Number.isFinite(homeScore) && Number.isFinite(awayScore) && homeScore !== awayScore) {
      const winnerTeam = homeScore > awayScore ? team1 : team2;
      const winnerCrest = winnerTeam.querySelector(".broadcast-crest-img, .broadcast-crest");
      if (winnerCrest) winnerCrest.classList.add("broadcast-winner-crest");
    }
    const score = document.createElement("div");
    score.className = "broadcast-score" + (item._upcoming ? " broadcast-upcoming-score" : "");
    const numbers = document.createElement("strong");
    numbers.textContent = item._upcoming ? "—  VS  —" : String(item.score1 ?? "—") + " : " + String(item.score2 ?? "—");
    const fullTime = document.createElement("span");
    fullTime.textContent = item._upcoming ? "UPCOMING MATCH" : "FULL TIME";
    score.append(numbers, fullTime);
    scoreRow.append(team1, score, team2);

    const scorerTitle = document.createElement("div");
    scorerTitle.className = "broadcast-scorers-title";
    scorerTitle.textContent = "مسجلو الأهداف";
    const scorers = document.createElement("div");
    scorers.className = "broadcast-scorers";
    const addScorers = (list, side) => {
      const column = document.createElement("div");
      column.className = "broadcast-scorer-column broadcast-scorer-" + side;
      const players = Array.isArray(list) ? list : [];
      if (!players.length) {
        const empty = document.createElement("span");
        empty.className = "broadcast-no-scorers";
        empty.textContent = "—";
        column.append(empty);
      } else {
        players.forEach(player => {
          const row = document.createElement("div");
          row.className = "broadcast-scorer";
          const name = document.createElement("span");
          name.textContent = String(player.name || "").trim();
          const goals = Number(player.goals || 0);
          if (goals > 0) {
            const count = document.createElement("b");
            count.className = "broadcast-goal-count";
            count.textContent = "⚽ × " + goals;
            row.append(name, count);
            const goalMilestones = {
              3: "هاتريك",
              4: "سوبر هاتريك",
              5: "كوادرو هاتريك",
              6: "دوبل هاتريك"
            };
            if (goalMilestones[goals]) {
              const achievement = document.createElement("span");
              achievement.className = "broadcast-hattrick";
              achievement.textContent = goalMilestones[goals];
              row.appendChild(achievement);
            }
          } else {
            row.append(name);
          }
          if (name.textContent) column.append(row);
        });
      }
      return column;
    };
    scorers.append(addScorers(item.scorers1, "home"), addScorers(item.scorers2, "away"));
    if(item._upcoming){
      const upcomingNote=document.createElement("div");
      upcomingNote.className="broadcast-upcoming-note";
      upcomingNote.textContent="المباراة مؤكدة — "+(item.time||"");
      const lineupButton=document.createElement("button");
      lineupButton.type="button";lineupButton.className="broadcast-lineup-button";
      lineupButton.textContent="⚽ عرض تشكيلتي الفريقين";
      lineupButton.addEventListener("click",()=>showApprovedMatch(item));
      card.append(top,date,time,scoreRow,upcomingNote,lineupButton);
    }else{
      card.append(top,date,time,scoreRow,scorerTitle,scorers);
    }

    host.appendChild(card);
  });
}

function makePublicSnapshot(rows) {
  const docs = rows.map(row => {
    const data = { ...(row.data || {}) };
    if (typeof data.createdAt === "string" || (data.createdAt && typeof data.createdAt.seconds === "number")) {
      const date = typeof data.createdAt === "string"
        ? new Date(data.createdAt)
        : new Date(data.createdAt.seconds * 1000);
      if (!Number.isNaN(date.getTime())) {
        const seconds = Math.floor(date.getTime() / 1000);
        data.createdAt = { seconds, toDate: () => new Date(date.getTime()) };
      }
    }
    return { id: row.id, data: () => data };
  });
  return { docs, size: docs.length, empty: docs.length === 0 };
}

async function loadPublicHomepageData() {
  // Supabase is preferred for public content. If a table returns no visible
  // rows (for example because its public read policy is misconfigured), use
  // Firestore for that section rather than displaying an empty section.
  let results = [], news = [], aboutRows = [];
  let supabaseFailed = false;
  try {
    [results, news, aboutRows] = await Promise.all([
      readPublicRows("public_results"),
      readPublicRows("public_news"),
      readPublicRows("stadium_info")
    ]);
  } catch (error) {
    supabaseFailed = true;
    console.warn("Supabase public read failed; using Firestore:", error);
  }

  try {
    const needsResultsFallback = supabaseFailed || !results.length;
    const needsNewsFallback = supabaseFailed || !news.length;
    const needsAboutFallback = supabaseFailed || !aboutRows.some(row => row.id === "about");
    const [resultsSnap, newsSnap, aboutSnap] = await Promise.all([
      needsResultsFallback ? getDocs(collection(db, "results")) : Promise.resolve(null),
      needsNewsFallback ? getDocs(collection(db, "news")) : Promise.resolve(null),
      needsAboutFallback ? getDoc(doc(db, "settings", "about")) : Promise.resolve(null)
    ]);

    latestResultsSnapshot = needsResultsFallback
      ? resultsSnap
      : makePublicSnapshot(results);
    renderHomepageResults();

    renderHomepageNews(needsNewsFallback
      ? newsSnap
      : makePublicSnapshot(news));

    const about = needsAboutFallback
      ? (aboutSnap.exists() ? aboutSnap.data() : {})
      : (aboutRows.find(row => row.id === "about")?.data || {});
    renderStadiumInformation(about);

    console.info("Homepage public content loaded.", {
      resultsSource: needsResultsFallback ? "Firestore" : "Supabase",
      resultsCount: latestResultsSnapshot?.size ?? latestResultsSnapshot?.docs?.length ?? 0,
      newsSource: needsNewsFallback ? "Firestore" : "Supabase",
      newsCount: needsNewsFallback ? newsSnap.size : news.length,
      aboutSource: needsAboutFallback ? "Firestore" : "Supabase"
    });
  } catch (error) {
    console.error("Could not load public homepage content from either source:", error);
    $("resultsList").innerHTML = '<article class="result-card"><div class="result-date">تعذر تحميل النتائج</div><p>يرجى تحديث الصفحة لاحقاً.</p></article>';
    $("newsList").innerHTML = '<article class="news-placeholder"><span>📰</span><h3>تعذر تحميل الأخبار</h3><p>يرجى تحديث الصفحة لاحقاً.</p></article>';
  }
}

function renderStadiumInformation(data) {
  const description = $("aboutDescriptionHome");
  const contact = $("aboutContactHome");
  const mapLink = $("aboutGoogleMapsHome");
  if (mapLink) {
    let mapUrl = String(data.googleMapsUrl || "").trim();
    if (mapUrl && !/^https?:\/\//i.test(mapUrl)) mapUrl = "https://" + mapUrl;
    try {
      const parsedMapUrl = mapUrl ? new URL(mapUrl) : null;
      if (parsedMapUrl && (parsedMapUrl.protocol === "https:" || parsedMapUrl.protocol === "http:")) {
        mapLink.href = parsedMapUrl.href;
        mapLink.target = "_blank";
        mapLink.rel = "noopener noreferrer";
        mapLink.classList.remove("hidden");
        mapLink.hidden = false;
        mapLink.style.display = "inline-flex";
      } else {
        mapLink.removeAttribute("href");
        mapLink.classList.add("hidden");
        mapLink.hidden = true;
        mapLink.style.display = "none";
      }
    } catch {
      mapLink.removeAttribute("href");
      mapLink.classList.add("hidden");
      mapLink.hidden = true;
      mapLink.style.display = "none";
    }
  }
  if (description && data.description) description.textContent = data.description;
  if (contact) {
    contact.replaceChildren();
    if (data.location && String(data.location).trim()) {
      const locationItem = document.createElement("span");
      locationItem.className = "about-contact-item";
      locationItem.textContent = "📍 " + String(data.location).trim();
      contact.appendChild(locationItem);
    }
    if (data.phone && String(data.phone).trim()) {
      const phoneItem = document.createElement("a");
      phoneItem.className = "about-contact-item";
      phoneItem.href = "tel:" + String(data.phone).trim().replace(/[^+\\d]/g, "");
      phoneItem.textContent = "📞 " + String(data.phone).trim();
      phoneItem.setAttribute("aria-label", "اتصل بالملعب هاتفياً");
      contact.appendChild(phoneItem);
    }
    if (data.facebookGroup && String(data.facebookGroup).trim()) {
      const facebookItem = document.createElement("a");
      facebookItem.className = "about-contact-item";
      let groupUrl = String(data.facebookGroup).trim();
      if (!/^https?:\/\//i.test(groupUrl)) groupUrl = "https://" + groupUrl;
      facebookItem.href = groupUrl;
      facebookItem.target = "_blank";
      facebookItem.rel = "noopener noreferrer";
      facebookItem.textContent = "ⓕ مجموعة الملعب على Facebook";
      contact.appendChild(facebookItem);
    }
    contact.classList.toggle("hidden", !contact.children.length);
  }
}

loadPublicHomepageData();

onSnapshot(query(collection(db, "challenges"), where("status", "==", "open")), renderHomepageChallenges, error => {
  console.error("Could not load homepage challenges:", error);
  $("challengeList").innerHTML = '<article class="empty-card"><h3>تعذر تحميل التحديات</h3><p>يرجى تحديث الصفحة لاحقاً.</p></article>';
});

$("daySelect").addEventListener("change", () => {
  selectedDay = $("daySelect").value;
  renderSlots();
});

function openAuth(mode){
  authMode = mode;
  $("modalTitle").textContent = mode === "owner" ? "دخول إدارة الملعب" : "تسجيل الدخول";
  $("modalDescription").textContent = mode === "owner" ? "الدخول مخصص لصاحب الملعب فقط." : "أدخل بيانات حسابك للمتابعة.";
  $("authSubmit").textContent = "تسجيل الدخول";
  $("nameField").classList.add("hidden");
  $("authSwitch").classList.toggle("hidden", mode === "owner");
  $("formMessage").textContent = "";
  $("modalBackdrop").classList.add("open");
}
$("loginOpen").addEventListener("click", () => openAuth("login"));
$("ownerLogin").addEventListener("click", () => {
  if (isOwnerAccount(currentUser)) {
    location.href = "admin.html";
    return;
  }
  openAuth("owner");
});
$("publishChallenge").addEventListener("click", () => {
  if (currentUser && !isOwnerAccount(currentUser)) {
    location.href = "team.html";
  } else {
    openAuth("login");
  }
});
$("modalClose").addEventListener("click", () => $("modalBackdrop").classList.remove("open"));
$("requestClose").addEventListener("click", () => $("requestBackdrop").classList.remove("open"));
$("modalBackdrop").addEventListener("click", e => { if(e.target === $("modalBackdrop")) $("modalBackdrop").classList.remove("open"); });
$("requestBackdrop").addEventListener("click", e => { if(e.target === $("requestBackdrop")) $("requestBackdrop").classList.remove("open"); });

$("registerSwitch").addEventListener("click", () => {
  authMode = "register";
  $("modalTitle").textContent = "إنشاء حساب فريق";
  $("modalDescription").textContent = "أدخل اسمك الكامل وبريدك الإلكتروني لإنشاء حساب.";
  $("nameField").classList.remove("hidden");
  $("authSubmit").textContent = "إنشاء الحساب";
  $("formMessage").textContent = "";
});

$("authForm").addEventListener("submit", async e => {
  e.preventDefault();
  const email = $("email").value.trim().toLowerCase();
  const password = $("password").value;
  const fullName = $("fullName").value.trim();
  const submit = $("authSubmit");
  submit.disabled = true;
  submit.textContent = "يرجى الانتظار...";
  try {
    if (authMode === "register") {
      if (!fullName) throw new Error("يرجى إدخال الاسم الكامل.");
      if (email === OWNER_EMAIL) throw new Error("هذا البريد مخصص لإدارة الملعب. استخدم دخول الإدارة.");
      const credential = await createUserWithEmailAndPassword(auth, email, password);
      try {
        await setDoc(doc(db, "users", credential.user.uid), {
          fullName,
          email,
          role: "team",
          createdAt: serverTimestamp()
        });
        await setDoc(doc(db, "teamDirectory", credential.user.uid), {
          fullName,
          updatedAt: serverTimestamp()
        });
        try {
          await triggerMatikoNotification("team_registered", { sourceId: credential.user.uid });
        } catch (pushError) {
          console.error("Team account created, but its admin notification could not be queued:", pushError);
        }
      } catch (profileError) {
        await signOut(auth);
        throw new Error("تم إنشاء حساب الدخول، لكن تعذر إنشاء ملف الفريق في قاعدة البيانات: " + profileError.message);
      }
      showMessage("formMessage", "تم إنشاء الحساب بنجاح. يمكنك الآن تسجيل الدخول.", false);
      authMode = "login";
      $("authSubmit").textContent = "تسجيل الدخول";
      $("nameField").classList.add("hidden");
      $("authSwitch").classList.remove("hidden");
      await signOut(auth);
    } else {
      const credential = await signInWithEmailAndPassword(auth, email, password);
      if (authMode === "owner") {
        if (credential.user.email?.toLowerCase() !== OWNER_EMAIL) {
          await signOut(auth);
          throw new Error("This is not the stadium owner's email account.");
        }
        if (credential.user.uid !== OWNER_UID) {
          const actualUid = credential.user.uid;
          await signOut(auth);
          throw new Error("Owner account UID does not match the configured owner UID. Actual UID: " + actualUid + ". Please send me this UID.");
        }
        location.href = "admin.html";
        return;
      }
      if (authMode !== "owner" && isOwnerAccount(credential.user)) {
        await signOut(auth);
        throw new Error("يرجى استخدام زر دخول الإدارة لهذا الحساب.");
      }
      const teamProfile = await getDoc(doc(db, "users", credential.user.uid));
      if (!teamProfile.exists() || teamProfile.data().role !== "team") {
        await signOut(auth);
        throw new Error("لم يتم العثور على ملف فريق صالح لهذا الحساب. يرجى التواصل مع إدارة الملعب.");
      }
      location.href = "team.html";
      return;
    }
  } catch (error) {
    const messages = {
      "auth/email-already-in-use": "هذا البريد مسجل من قبل. جرّب تسجيل الدخول.",
      "auth/invalid-email": "البريد الإلكتروني غير صحيح.",
      "auth/weak-password": "كلمة المرور يجب أن تتكون من 6 أحرف على الأقل.",
      "auth/invalid-credential": "البريد الإلكتروني أو كلمة المرور غير صحيحة.",
      "auth/network-request-failed": "تعذر الاتصال. تحقق من الإنترنت وحاول مجدداً."
    };
    showMessage("formMessage", messages[error.code] || error.message || "حدث خطأ. حاول مرة أخرى.");
  } finally {
    submit.disabled = false;
    submit.textContent = authMode === "register" ? "إنشاء الحساب" : "تسجيل الدخول";
  }
});

$("requestForm").addEventListener("submit", async e => {
  e.preventDefault();
  const submit=e.submitter || e.target.querySelector('button[type="submit"],button:not([type])');
  if (!currentUser) { showMessage("requestMessage", "يرجى تسجيل الدخول أولاً."); return; }
  if (!selectedSlot) { showMessage("requestMessage", "يرجى اختيار الفترة الزمنية أولاً."); return; }
  const owner=isOwnerAccount(currentUser);
  if (submit) { submit.disabled=true; submit.textContent=owner?"جارٍ تأكيد الحجز...":"جارٍ إرسال الطلب..."; }
  try {
    if(owner){
      const team1=getAdminSelectedTeam("adminMatchTeam1","adminMatchTeam1Other"),team2=getAdminSelectedTeam("adminMatchTeam2","adminMatchTeam2Other");
      if(!team1||!team2||team1===team2)throw new Error("اختر فريقين مختلفين من قائمة البروفايلات.");
      if(approvedMatches.has(normalizeMatchKey(selectedDay,selectedSlot)))throw new Error("هذا الموعد محجوز بالفعل.");
      const directBookingRef = await addDoc(collection(db,"bookings"),{teamUid:"admin",teamEmail:OWNER_EMAIL,teamName:team1,opponentName:team2,day:selectedDay,time:selectedSlot,note:$("requestNote").value.trim()||"حجز مباشر من إدارة الملعب",status:"approved",createdAt:serverTimestamp(),createdBy:"owner"});
      try {
        await triggerMatikoNotification("admin_booking_created", { bookingId: directBookingRef.id });
      } catch (pushError) {
        console.error("Direct booking saved, but team notifications could not be queued:", pushError);
      }
      e.target.reset();$("requestBackdrop").classList.remove("open");showMessage("requestMessage","تم تأكيد المباراة وحجز الموعد مباشرة.",false);return;
    }
    const profileSnap=await getDoc(doc(db,"users",currentUser.uid));
    if(!profileSnap.exists() || profileSnap.data().role!=="team") throw new Error("يجب تسجيل الدخول بحساب فريق صالح.");
    const teamName=profileSnap.data().fullName || $("teamOne").value.trim();
    $("teamOne").value=teamName;
    const selectedOpponentUid=$("teamTwo").value==="__other__"?"":$("teamTwo").value;
    const opponentProfile=registeredTeamProfiles.find(x=>x.uid===selectedOpponentUid);
    const opponent=$("teamTwo").value==="__other__"?$("teamTwoOther").value.trim():String(opponentProfile?.fullName||"").trim();
    if(!opponent) throw new Error("يرجى اختيار فريق منافس صالح أو إدخال اسم الفريق الآخر.");
    if(selectedOpponentUid && selectedOpponentUid===currentUser.uid) throw new Error("لا يمكنك اختيار فريقك لمواجهته.");
    const normalizeTeamName=value=>String(value||"").normalize("NFKC").replace(/[\u064B-\u065F\u0670ـ]/g,"").replace(/\s+/g,"").toLowerCase();
    if(normalizeTeamName(opponent)===normalizeTeamName(teamName)) throw new Error("لا يمكنك اختيار اسم فريقك لمواجهته.");
    const bookingRef=await addDoc(collection(db,"bookings"),{
      teamUid:currentUser.uid,teamEmail:currentUser.email||"",teamName,
      opponentUid:selectedOpponentUid,opponentName:opponent,day:selectedDay,time:selectedSlot,
      note:$("requestNote").value.trim(),status:"pending",createdAt:serverTimestamp()
    });
    try {
      await triggerMatikoNotification("booking_requested", { bookingId: bookingRef.id });
    } catch (pushError) {
      console.error("Booking request saved, but its notifications could not be queued:", pushError);
    }
    e.target.reset();populateOpponentOptions();
    showMessage("requestMessage","تم إرسال طلب الحجز بنجاح. يبقى الطلب قيد الانتظار حتى موافقة إدارة الملعب.",false);
  } catch(err) { showMessage("requestMessage","تعذر إرسال الطلب: "+err.message); }
  finally { if(submit){submit.disabled=false;submit.textContent="إرسال الطلب";} }
});

$("teamLogout").addEventListener("click", async () => {
  try {
    await signOut(auth);
  } catch (error) {
    alert("تعذر تسجيل الخروج: " + error.message);
  }
});

onAuthStateChanged(auth, async user => {
  stopHomepageIncomingCalls?.();
  stopHomepageIncomingCalls = null;
  currentUser = user;
  configureBookingModalForCurrentUser();
  populateOpponentOptions();
  $("teamOne").value = "";
  document.body.classList.toggle("owner-signed-in", isOwnerAccount(user));
  if (latestResultsSnapshot || latestApprovedBookingsSnapshot) renderHomepageResults();
  const teamHeader = $("teamHeaderAccount");
  teamHeader.classList.add("hidden");
  $("loginOpen").classList.remove("hidden");
  $("loginOpen").textContent = user ? "تسجيل الخروج" : "تسجيل الدخول";
  $("loginOpen").title = user?.email || "";
  $("loginOpen").onclick = user ? async () => { await signOut(auth); } : () => openAuth("login");

  if (user?.email?.toLowerCase() === OWNER_EMAIL && user.uid !== OWNER_UID) {
    showMessage("formMessage", "Owner UID mismatch. Current UID: " + user.uid + ". Send this UID so I can update the owner configuration.");
  }

  if (user && !isOwnerAccount(user)) {
    try {
      const profile = await getDoc(doc(db, "users", user.uid));
      if (auth.currentUser?.uid === user.uid && profile.exists() && profile.data().role === "team") {
        const accountTeamName = String(profile.data().fullName || "").trim();
        // Keep incoming-call popups and ringtone active on the public homepage
        // whenever a team account is signed in, not only inside team.html.
        stopHomepageIncomingCalls?.();
        stopHomepageIncomingCalls = attachGlobalIncomingCallListener({
          user,
          currentName: accountTeamName || "فريق"
        });
        $("headerTeamName").textContent = accountTeamName || "فريقي";
        $("teamOne").value = accountTeamName;
        teamHeader.classList.remove("hidden");
        $("loginOpen").classList.add("hidden");
      }
    } catch (error) {
      console.error("Could not load team name for header:", error);
    }
  }
});

$("menuToggle").addEventListener("click", () => $("mainNav").classList.toggle("open"));
document.querySelectorAll("#mainNav a").forEach(a => a.addEventListener("click", () => $("mainNav").classList.remove("open")));
