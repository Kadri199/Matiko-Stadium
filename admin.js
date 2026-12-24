import { auth, db } from "./firebase.js";
import { triggerMatikoNotification } from "./push-trigger.js";
import { registerMatikoWebPush } from "./web-push.js";
import { attachChatCalling, attachGlobalIncomingCallListener } from "./webrtc-calls.js?v=notification-actions-duration-counter-20261224";
import { mirrorPublicRow, mirrorPublicRows, deletePublicRow } from "./supabase.js";
import { onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js";
import {
  collection, doc, getDocs, getDoc, addDoc, setDoc, deleteDoc, updateDoc, writeBatch, serverTimestamp, onSnapshot, query, where
} from "https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js";

const OWNER_UID = "hU0pqkyVYMYhBQ5GBAPHcHemph23";
const OWNER_EMAIL = "afterdark706@gmail.com";
const $ = id => document.getElementById(id);
const timesDefault = ["16:00 – 17:00","17:00 – 18:00","18:00 – 19:00","19:00 – 20:00","20:00 – 21:00","21:00 – 22:00"];
let ownerReady = false;
let stopGlobalIncomingCalls = null;
const normalizeBookingValue = value => String(value || "").trim().replace(/[–—−]/g,"-").replace(/\s+/g,"");

function message(id, text, error=false) {
  const el=$(id);
  if(!el){console.warn(`Message target #${id} was not found:`,text);return;}
  el.textContent=text;
  el.style.color=error?"#a34d43":"#16704d";
}

let adminNotificationsUnsubscribe=null;
function notificationIsRead(data){
  return data.read===true||data.isRead===true||data.seen===true||data.status==="read";
}
function watchAdminNotifications(){
  if(adminNotificationsUnsubscribe)return;
  adminNotificationsUnsubscribe=onSnapshot(query(collection(db,"notifications"),where("userUid","==",OWNER_UID)),snapshot=>{
    const host=$("adminNotificationsList");
    if(!host)return;
    // Show every notification that has not explicitly been hidden, including
    // older records already marked read by the previous implementation.
    const items=snapshot.docs
      .filter(item=>item.data().userUid===OWNER_UID&&!notificationIsRead(item.data()))
      .sort((a,b)=>(b.data().createdAt?.seconds||0)-(a.data().createdAt?.seconds||0));
    const unreadCount=items.filter(item=>!notificationIsRead(item.data())).length;
    const count=$("adminNotificationCount");
    if(count)count.textContent=unreadCount+" غير مقروء";
    host.innerHTML="";
    if(!items.length){host.innerHTML='<div class="empty-state">لا توجد إشعارات جديدة حالياً.</div>';return;}
    items.slice(0,40).forEach(item=>{
      const d=item.data(),card=document.createElement("article");
      card.className="admin-notification";
      const content=document.createElement("div"),title=document.createElement("strong"),body=document.createElement("p"),date=document.createElement("small");
      title.textContent=d.title||"إشعار جديد";body.textContent=d.body||"";
      date.textContent=d.createdAt?.toDate?d.createdAt.toDate().toLocaleString("ar-DZ"):"";
      content.append(title,body,date);card.append(content);
      const readButton=document.createElement("button");
      readButton.type="button";readButton.className="btn btn-ghost";readButton.textContent="تمت القراءة";
      readButton.addEventListener("click",async()=>{
        readButton.disabled=true;readButton.textContent="جارٍ الحفظ...";
        try{
          await updateDoc(doc(db,"notifications",item.id),{
            read:true,isRead:true,seen:true,status:"read",
            readAt:serverTimestamp(),
            deleteAfter:new Date(Date.now()+(10+Math.random()*10)*24*60*60*1000)
          });
        }catch(error){
          console.error("Mark admin notification as read failed:",error);
          readButton.disabled=false;readButton.textContent="تعذر الحفظ";
        }
      });
      card.append(readButton);
      host.append(card);
    });
  },error=>console.error("Admin notifications listener failed:",error));
}
let adminPushListenersReady=false;
let adminPushTokenRegistered=false;
async function prepareAdminPushNotifications(){
  if(!window.Capacitor?.isNativePlatform?.()){
    if("Notification" in window && Notification.permission==="granted"){
      try{const result=await registerMatikoWebPush(auth.currentUser);adminPushTokenRegistered=result.registered;}
      catch(error){console.warn("Admin web push registration unavailable:",error);}
    }
    return;
  }
  const PushNotifications=window.Capacitor?.Plugins?.PushNotifications;
  if(!PushNotifications)return;
  if(!adminPushListenersReady){
    await PushNotifications.addListener("registration",async token=>{
      if(!token?.value)return;
      try{
        await setDoc(doc(db,"users",OWNER_UID,"deviceTokens",token.value),{
          token:token.value,platform:"android",userUid:OWNER_UID,updatedAt:serverTimestamp()
        },{merge:true});
        adminPushTokenRegistered=true;
        const status=$("adminPushActivationMessage");
        if(status)status.textContent="تم تسجيل هذا الهاتف لاستقبال إشعارات الإدارة.";
        await refreshAdminPushButton();
      }catch(error){adminPushTokenRegistered=false;console.error("Could not save admin push token:",error);const status=$("adminPushActivationMessage");if(status)status.textContent="تعذر حفظ رمز الهاتف: "+(error?.message||"حاول مرة أخرى.");await refreshAdminPushButton();}
    });
    await PushNotifications.addListener("registrationError",async error=>{adminPushTokenRegistered=false;console.error("Admin push registration failed:",error);const status=$("adminPushActivationMessage");if(status)status.textContent="فشل تسجيل الهاتف: "+(error?.message||"خطأ غير معروف");await refreshAdminPushButton();});
    await PushNotifications.addListener("pushNotificationActionPerformed",async action=>{
      // Android may leave an action-tapped call notification visible while Matiko
      // is handling the accepted call. Remove this exact delivered notification first.
      try {
        const notification = action.notification;
        if (notification?.id !== undefined && notification?.id !== null) {
          await PushNotifications.removeDeliveredNotifications({ notifications: [{ id: notification.id }] });
        }
      } catch (error) {
        console.warn("Could not dismiss tapped push notification:", error);
      }
      const target=action.notification?.data?.url;
      if(typeof target==="string"&&(target.startsWith("/")||target.startsWith("https://kadri199.github.io/Matiko-Stadium/")))location.href=target;
    });
    adminPushListenersReady=true;
  }
  // If permission was granted earlier, silently refresh the owner device-token registration.
  const existingPermission=await PushNotifications.checkPermissions();
  if(existingPermission.receive==="granted")await PushNotifications.register();
}
async function refreshAdminPushButton(){
  const button=$("activateAdminNotifications"),status=$("adminPushActivationMessage");
  if(!button)return;
  if(!window.Capacitor?.isNativePlatform?.()){
    const granted="Notification" in window && Notification.permission==="granted";
    button.classList.remove("hidden");
    button.textContent=granted?"🔄 تحديث إشعارات المتصفح":"🔔 تفعيل إشعارات المتصفح";
    if(status)status.textContent=granted?"إشعارات المتصفح مفعّلة على هذا الجهاز.":"اسمح بالإشعارات لتصلك تنبيهات الإدارة والمكالمات حتى عند إغلاق الموقع.";
    return;
  }
  try{
    const PushNotifications=window.Capacitor?.Plugins?.PushNotifications;
    if(!PushNotifications)return;
    const permission=await PushNotifications.checkPermissions();
    // Keep this control visible on every device so the admin can register
    // additional phones. The FCM token is the document ID, so re-registering
    // this same device updates its existing record instead of creating duplicates.
    button.classList.remove("hidden");
    button.textContent=permission.receive==="granted"?"🔄 تسجيل هذا الجهاز / تحديثه":"🔔 تفعيل إشعارات الإدارة";
    if(status&&permission.receive==="granted"&&!adminPushTokenRegistered)status.textContent="الإذن مفعّل لكن تسجيل هذا الجهاز غير مؤكد. اضغط لإعادة التسجيل.";
    else if(status&&permission.receive!=="granted")status.textContent="فعّل الإشعارات على هذا الجهاز لتصلك تنبيهات الإدارة.";
  }catch(error){console.warn("Could not check admin notification permission:",error);}
}
async function activateAdminNotifications(){
  const button=$("activateAdminNotifications"),status=$("adminPushActivationMessage");
  if(button)button.disabled=true;
  try{
    if(!window.Capacitor?.isNativePlatform?.()){
      const result=await registerMatikoWebPush(auth.currentUser,{requestPermission:true});
      if(!result.registered)throw new Error("لم يتم منح إذن الإشعارات للمتصفح.");
      adminPushTokenRegistered=true;
      if(status)status.textContent="تم تفعيل إشعارات المتصفح بنجاح.";
      return;
    }
    await prepareAdminPushNotifications();
    const PushNotifications=window.Capacitor?.Plugins?.PushNotifications;
    if(!PushNotifications)throw new Error("خدمة الإشعارات غير متاحة. حدّث تطبيق Matiko Stadium.");
    let permission=await PushNotifications.checkPermissions();
    if(permission.receive!=="granted")permission=await PushNotifications.requestPermissions();
    if(permission.receive!=="granted")throw new Error("لم تسمح بتفعيل الإشعارات. فعّلها من إعدادات الهاتف ثم حاول مجدداً.");
    adminPushTokenRegistered=false;
    if(status)status.textContent="جارٍ تسجيل هاتف الإدارة... انتظر رسالة التأكيد.";
    await PushNotifications.register();
  }catch(error){if(status){status.textContent=error.message||"تعذر تفعيل الإشعارات.";status.style.color="#a34d43";}}
  finally{if(button)button.disabled=false;await refreshAdminPushButton();}
}
$("activateAdminNotifications")?.addEventListener("click",activateAdminNotifications);

function parseScorers(value) {
  return value.split("\n").map(line=>line.trim()).filter(Boolean).map(line=>{
    // Accept either "Player - 2" or just "Player"; never discard a name
    // merely because the goal count was omitted.
    const match=line.match(/^(.*?)\s*[-–:]\s*(\d+)\s*$/);
    if(match) return {name:match[1].trim(),goals:Number(match[2])};
    return {name:line.replace(/\s*\(\d+\)\s*$/,"").trim(),goals:0};
  }).filter(x=>x.name);
}
function openScorersEditor(team1, team2, current1, current2) {
  return new Promise(resolve => {
    const overlay=document.createElement("div");
    overlay.style.cssText="position:fixed;inset:0;z-index:9999;background:#071b13a8;display:flex;align-items:center;justify-content:center;padding:16px;overflow:auto";
    const panel=document.createElement("section");
    panel.dir="rtl";
    panel.style.cssText="width:min(560px,100%);max-height:90vh;overflow:auto;background:#fff;border-radius:18px;padding:20px;box-shadow:0 20px 60px #0004;color:#18352b;font-family:Cairo,sans-serif";
    const heading=document.createElement("h2");
    heading.textContent="تعديل أسماء مسجلي الأهداف";
    heading.style.cssText="font-size:18px;margin:0 0 14px";
    panel.appendChild(heading);
    const fields=[];
    [[team1,current1],[team2,current2]].forEach(([team,value])=>{
      const label=document.createElement("label");
      label.textContent="مسجلو "+team+" (كل لاعب في سطر)";
      label.style.cssText="display:block;font-size:13px;font-weight:800;margin:12px 0 6px";
      const area=document.createElement("textarea");
      area.value=value;
      area.rows=5;
      area.dir="rtl";
      area.placeholder="عادل محمد سمير\nلاعب آخر";
      area.style.cssText="display:block;width:100%;min-height:112px;resize:vertical;box-sizing:border-box;border:1px solid #cbd9d0;border-radius:10px;padding:11px 12px;font:16px/1.8 Cairo,sans-serif;color:#18352b;background:#fff;white-space:pre-wrap";
      area.setAttribute("aria-label",label.textContent);
      panel.append(label,area);
      fields.push(area);
    });
    const hint=document.createElement("p");
    hint.textContent="اضغط Enter لإضافة اسم اللاعب التالي في سطر جديد. يمكنك كتابة عدد الأهداف هكذا: محمد - 2";
    hint.style.cssText="font-size:11px;color:#708078;margin:10px 0";
    const actions=document.createElement("div");
    actions.style.cssText="display:flex;gap:9px;margin-top:14px";
    const cancel=document.createElement("button");
    cancel.type="button";cancel.textContent="إلغاء";
    cancel.style.cssText="flex:1;border:1px solid #dce6df;border-radius:10px;padding:11px;background:#f5f8f5;color:#18352b;font:700 13px Cairo,sans-serif";
    const save=document.createElement("button");
    save.type="button";save.textContent="حفظ المسجلين";
    save.style.cssText="flex:1;border:0;border-radius:10px;padding:11px;background:#116149;color:#fff;font:800 13px Cairo,sans-serif";
    actions.append(cancel,save);
    panel.append(hint,actions);
    overlay.appendChild(panel);
    document.body.appendChild(overlay);
    let finished=false;
    const close=value=>{
      if(finished)return;
      finished=true;
      document.removeEventListener("keydown",onKey);
      overlay.remove();
      resolve(value);
    };
    const onKey=e=>{if(e.key==="Escape")close(null);};
    document.addEventListener("keydown",onKey);
    cancel.addEventListener("click",()=>close(null));
    save.addEventListener("click",()=>close({scorers1:fields[0].value,scorers2:fields[1].value}));
    overlay.addEventListener("click",e=>{if(e.target===overlay)close(null);});
    fields[0].focus();
  });
}
const availableClubCrests = [["Real Madrid","https://upload.wikimedia.org/wikipedia/en/5/56/Real_Madrid_CF.svg"],["Barcelona","https://upload.wikimedia.org/wikipedia/en/4/47/FC_Barcelona_%28crest%29.svg"],["Manchester United","https://upload.wikimedia.org/wikipedia/en/7/7a/Manchester_United_FC_crest.svg"],["Liverpool","https://upload.wikimedia.org/wikipedia/en/0/0c/Liverpool_FC.svg"],["Manchester City","https://upload.wikimedia.org/wikipedia/en/e/eb/Manchester_City_FC_badge.svg"],["Arsenal","https://upload.wikimedia.org/wikipedia/en/5/53/Arsenal_FC.svg"],["Chelsea","https://upload.wikimedia.org/wikipedia/en/c/cc/Chelsea_FC.svg"],["Tottenham","https://upload.wikimedia.org/wikipedia/en/b/b4/Tottenham_Hotspur.svg"],["Bayern Munich","https://upload.wikimedia.org/wikipedia/commons/8/8d/FC_Bayern_M%C3%BCnchen_logo_%282024%29.svg"],["Borussia Dortmund","https://upload.wikimedia.org/wikipedia/commons/6/67/Borussia_Dortmund_logo.svg"],["Paris Saint-Germain","https://upload.wikimedia.org/wikipedia/en/a/a7/Paris_Saint-Germain_F.C..svg"],["Juventus","https://commons.wikimedia.org/wiki/Special:FilePath/Juventus_FC_2017_logo.svg"],["Inter Milan","https://upload.wikimedia.org/wikipedia/commons/0/05/FC_Internazionale_Milano_2021.svg"],["AC Milan","https://upload.wikimedia.org/wikipedia/commons/d/d0/Logo_of_AC_Milan.svg"],["Atletico Madrid","https://commons.wikimedia.org/wiki/Special:FilePath/Atletico_Madrid_2017_logo.svg"],["Ajax","https://upload.wikimedia.org/wikipedia/en/7/79/Ajax_Amsterdam.svg"],["CS Constantine","https://assets.football-logos.cc/logos/algeria/256x256/cs-constantine.7736f860.png"],["MC Alger","https://assets.football-logos.cc/logos/algeria/256x256/mc-alger.07948633.png"],["CR Belouizdad","https://assets.football-logos.cc/logos/algeria/256x256/cr-belouizdad.c27becc8.png"],["ES Sétif","https://assets.football-logos.cc/logos/algeria/256x256/es-setif.9dbc0932.png"],["Newcastle United","https://commons.wikimedia.org/wiki/Special:FilePath/Newcastle_United_Logo.svg"],["Aston Villa","https://commons.wikimedia.org/wiki/Special:FilePath/Aston_Villa_FC_crest_%282023%29.svg"],["West Ham United","https://upload.wikimedia.org/wikipedia/en/c/c2/West_Ham_United_FC_logo.svg"],["Everton","https://upload.wikimedia.org/wikipedia/en/7/7c/Everton_FC_logo.svg"],["Nottingham Forest","https://upload.wikimedia.org/wikipedia/en/e/e5/Nottingham_Forest_F.C._logo.svg"],["RB Leipzig","https://upload.wikimedia.org/wikipedia/en/0/04/RB_Leipzig_2014_logo.svg"],["Bayer Leverkusen","https://upload.wikimedia.org/wikipedia/en/5/59/Bayer_04_Leverkusen_logo.svg"],["AS Roma","https://upload.wikimedia.org/wikipedia/en/f/f7/AS_Roma_logo_%282017%29.svg"],["Napoli","https://upload.wikimedia.org/wikipedia/commons/2/2d/SSC_Neapel.svg"],["FC Porto","https://upload.wikimedia.org/wikipedia/en/f/f1/FC_Porto.svg"],["Benfica","https://upload.wikimedia.org/wikipedia/en/a/a2/SL_Benfica_logo.svg"],["Sporting CP","https://upload.wikimedia.org/wikipedia/en/3/3e/Sporting_Clube_de_Portugal_%28Logo%29.svg"],["Marseille","https://upload.wikimedia.org/wikipedia/commons/d/d8/Olympique_Marseille_logo.svg"],["Lyon","https://commons.wikimedia.org/wiki/Special:FilePath/Olympique_Lyonnais.svg"],["AS Monaco","https://commons.wikimedia.org/wiki/Special:FilePath/AS_Monaco_FC.svg"],["Celtic","https://upload.wikimedia.org/wikipedia/en/3/35/Celtic_FC.svg"],["Rangers","https://upload.wikimedia.org/wikipedia/en/4/43/Rangers_FC.svg"],["Galatasaray","https://upload.wikimedia.org/wikipedia/commons/2/20/Galatasaray_Sports_Club_Logo.svg"],["Fenerbahçe","https://upload.wikimedia.org/wikipedia/en/3/39/Fenerbah%C3%A7e.svg"],["Al Ahly","https://commons.wikimedia.org/wiki/Special:FilePath/Al-Ahly_SC_Logo_1952.svg"],["Zamalek","https://commons.wikimedia.org/wiki/Special:FilePath/Zamalek_SC_Logo.svg"],["USM Alger","https://commons.wikimedia.org/wiki/Special:FilePath/USMAlger4Stars.png"],["JS Kabylie","https://commons.wikimedia.org/wiki/Special:FilePath/Logo_JS_Kabylie.svg"]];

let adminTeamProfiles=[];
let adminUsersCache=[];
let adminDirectorySyncPromise=null;
let teamDirectoryUnsubscribe=null;
function watchPublicTeamDirectory(){
  if(teamDirectoryUnsubscribe)return;
  // This lightweight public directory is enough for team selectors and counts.
  teamDirectoryUnsubscribe=onSnapshot(collection(db,"teamDirectory"),snapshot=>{
    adminTeamProfiles=snapshot.docs
      .filter(d=>String(d.data().fullName||"").trim())
      .map(d=>({uid:d.id,fullName:String(d.data().fullName).trim()}));
    setupAdminTeamSelects();
    const count=$("userCount");
    if(count&&!adminUsersCache.length)count.textContent=String(adminTeamProfiles.length);
  },error=>console.error("Could not watch registered team directory:",error));
}
function sortedTeamNames(){return [...new Set(adminTeamProfiles.map(x=>String(x.fullName||"").trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b,"ar"));}
function fillAdminTeamSelect(select,placeholder){
  if(!select)return;
  const previous=select.value;
  select.innerHTML="";
  const first=document.createElement("option");
  first.value="";first.textContent=placeholder;select.appendChild(first);
  const other=document.createElement("option");other.value="__other__";other.textContent="فريق آخر";select.appendChild(other);
  const names=sortedTeamNames();
  names.forEach(name=>{const option=document.createElement("option");option.value=name;option.textContent=name;select.appendChild(option);});
  if(names.includes(previous)||previous==="__other__")select.value=previous;
}
function updateAdminBookingCrestPreview(index){
  const select=$("adminBookCrest"+index),preview=$("adminBookCrestPreview"+index);
  if(!select||!preview)return;
  if(select.value){preview.src=select.value;preview.style.display="block";}
  else{preview.removeAttribute("src");preview.style.display="none";}
}
function setupAdminBookingCrests(){
  [1,2].forEach(index=>{
    const select=$("adminBookCrest"+index);
    if(!select)return;
    const previous=select.value;
    fillCrestSelect(select,previous);
    if(select.dataset.previewBound!=="1"){select.addEventListener("change",()=>updateAdminBookingCrestPreview(index));select.dataset.previewBound="1";}
    updateAdminBookingCrestPreview(index);
  });
}
function setupAdminTeamSelects(){
  fillAdminTeamSelect($("adminBookTeam1"),"اختر الفريق الأول");
  fillAdminTeamSelect($("adminBookTeam2"),"اختر الفريق الثاني");
  updateOtherTeamInput("adminBookTeam1","adminBookTeam1Other");
  updateOtherTeamInput("adminBookTeam2","adminBookTeam2Other");
  setupAdminBookingCrests();
}
function updateOtherTeamInput(selectId,inputId){
  const select=$(selectId),input=$(inputId);
  if(!select||!input)return;
  const show=select.value==="__other__";
  input.classList.toggle("hidden",!show);
  input.required=show;
  if(!show)input.value="";
}
async function syncPublicTeamDirectory(){
  // Reuse the first user scan for this admin-page session. loadAll() is called
  // after many admin actions, so repeating this full collection read is wasteful.
  if(adminDirectorySyncPromise)return adminDirectorySyncPromise;
  adminDirectorySyncPromise=(async()=>{
    const users=await getDocs(collection(db,"users"));
    adminUsersCache=users.docs;
    const teams=users.docs.filter(d=>d.data().role==="team"&&String(d.data().fullName||"").trim());
    adminTeamProfiles=teams.map(d=>({uid:d.id,fullName:String(d.data().fullName).trim()}));
    setupAdminTeamSelects();
    renderRecords("usersAdminList",adminUsersCache,"users");
    $("userCount").textContent=String(adminUsersCache.length);
    // Backfill names-only public directory entries for older team accounts.
    for(const d of teams){
      setDoc(doc(db,"teamDirectory",d.id),{fullName:String(d.data().fullName).trim(),updatedAt:serverTimestamp()},{merge:true})
        .then(()=>mirrorPublicRow("public_teams",d.id,{fullName:String(d.data().fullName).trim()}))
        .catch(error=>console.warn("Team directory mirror was not updated:",error));
    }
    return adminUsersCache.length;
  })().catch(error=>{adminDirectorySyncPromise=null;throw error;});
  return adminDirectorySyncPromise;
}
function setResultTimeOptions(times, selected="") {
  const select=$("resultTime");
  if(!select)return;
  const choices=(Array.isArray(times)&&times.length?times:timesDefault).map(value=>String(value).trim()).filter(Boolean);
  const previous=selected||select.value;
  select.innerHTML="";
  choices.forEach(time=>{const option=document.createElement("option");option.value=time;option.textContent=time;select.appendChild(option);});
  select.value=choices.includes(previous)?previous:(choices[0]||"");
}
function fillCrestSelect(select, selectedUrl="") {
  if(!select) return;
  select.innerHTML="";
  const automatic=document.createElement("option");
  automatic.value="";
  automatic.textContent="اختيار تلقائي حسب اسم الفريق";
  select.appendChild(automatic);
  availableClubCrests.forEach(([name,url])=>{
    const option=document.createElement("option");
    option.value=url;option.textContent=name;
    select.appendChild(option);
  });
  select.value=selectedUrl||"";
}
function openCrestsEditor(team1,team2,crest1="",crest2="") {
  return new Promise(resolve=>{
    const overlay=document.createElement("div");
    overlay.style.cssText="position:fixed;inset:0;z-index:10000;background:#071b13a8;display:flex;align-items:center;justify-content:center;padding:16px";
    const panel=document.createElement("section");
    panel.dir="rtl";
    panel.style.cssText="width:min(520px,100%);max-height:90vh;overflow:auto;background:#fff;border-radius:18px;padding:20px;box-shadow:0 20px 60px #0004;color:#18352b;font-family:Cairo,sans-serif";
    const title=document.createElement("h2");title.textContent="اختيار شعاري الفريقين";title.style.cssText="font-size:18px;margin:0 0 14px";
    panel.appendChild(title);
    const selects=[];
    [[team1,crest1],[team2,crest2]].forEach(([team,url])=>{
      const label=document.createElement("label");
      label.textContent="شعار "+(team||"الفريق");
      label.style.cssText="display:block;font-size:13px;font-weight:800;margin:12px 0 6px";
      const select=document.createElement("select");
      select.style.cssText="width:100%;box-sizing:border-box;border:1px solid #cbd9d0;border-radius:10px;padding:12px;background:#fff;color:#18352b;font:15px Cairo,sans-serif";
      fillCrestSelect(select,url);
      const preview=document.createElement("img");
      preview.alt="معاينة الشعار";
      preview.style.cssText="display:block;width:64px;height:64px;object-fit:contain;margin:10px auto 14px";
      const updatePreview=()=>{preview.src=select.value||"";preview.style.display=select.value?"block":"none";};
      select.addEventListener("change",updatePreview);updatePreview();
      panel.append(label,select,preview);selects.push(select);
    });
    const actions=document.createElement("div");actions.style.cssText="display:flex;gap:9px;margin-top:14px";
    const cancel=document.createElement("button");cancel.type="button";cancel.textContent="إلغاء";cancel.style.cssText="flex:1;border:1px solid #dce6df;border-radius:10px;padding:11px;background:#f5f8f5;color:#18352b;font:700 13px Cairo,sans-serif";
    const save=document.createElement("button");save.type="button";save.textContent="حفظ الشعارين";save.style.cssText="flex:1;border:0;border-radius:10px;padding:11px;background:#116149;color:#fff;font:800 13px Cairo,sans-serif";
    actions.append(cancel,save);panel.appendChild(actions);overlay.appendChild(panel);document.body.appendChild(overlay);
    let done=false;
    const close=value=>{if(done)return;done=true;overlay.remove();resolve(value);};
    cancel.addEventListener("click",()=>close(null));
    save.addEventListener("click",()=>close({crest1:selects[0].value,crest2:selects[1].value}));
    overlay.addEventListener("click",e=>{if(e.target===overlay)close(null);});
  });
}
async function openResultTimeEditor(currentTime="") {
  const scheduleSnap=await getDoc(doc(db,"settings","schedule"));
  const configured=scheduleSnap.exists()&&Array.isArray(scheduleSnap.data().times)&&scheduleSnap.data().times.length
    ? scheduleSnap.data().times : timesDefault;
  const choices=[...configured.map(value=>String(value).trim()).filter(Boolean)];
  if(currentTime&&!choices.includes(currentTime)) choices.unshift(currentTime);
  return new Promise(resolve=>{
    const overlay=document.createElement("div");
    overlay.style.cssText="position:fixed;inset:0;z-index:10001;background:#071b13a8;display:flex;align-items:center;justify-content:center;padding:16px";
    const panel=document.createElement("section");
    panel.dir="rtl";
    panel.style.cssText="width:min(420px,100%);background:#fff;border-radius:18px;padding:20px;box-shadow:0 20px 60px #0004;color:#18352b;font-family:Cairo,sans-serif";
    const title=document.createElement("h2");
    title.textContent="تعديل وقت المباراة";
    title.style.cssText="font-size:18px;margin:0 0 14px";
    const label=document.createElement("label");
    label.textContent="اختر الوقت من جدول المواعيد";
    label.style.cssText="display:block;font-size:13px;font-weight:800;margin:10px 0 7px";
    const select=document.createElement("select");
    select.style.cssText="width:100%;box-sizing:border-box;border:1px solid #cbd9d0;border-radius:10px;padding:12px;background:#fff;color:#18352b;font:15px Cairo,sans-serif";
    choices.forEach(time=>{
      const option=document.createElement("option");
      option.value=time;option.textContent=time;select.appendChild(option);
    });
    select.value=currentTime&&choices.includes(currentTime)?currentTime:(choices[0]||"");
    label.appendChild(select);
    const actions=document.createElement("div");
    actions.style.cssText="display:flex;gap:9px;margin-top:16px";
    const cancel=document.createElement("button");
    cancel.type="button";cancel.textContent="إلغاء";
    cancel.style.cssText="flex:1;border:1px solid #dce6df;border-radius:10px;padding:11px;background:#f5f8f5;color:#18352b;font:700 13px Cairo,sans-serif";
    const save=document.createElement("button");
    save.type="button";save.textContent="حفظ الوقت";
    save.style.cssText="flex:1;border:0;border-radius:10px;padding:11px;background:#116149;color:#fff;font:800 13px Cairo,sans-serif";
    actions.append(cancel,save);
    panel.append(title,label,actions);overlay.appendChild(panel);document.body.appendChild(overlay);
    let done=false;
    const close=value=>{if(done)return;done=true;overlay.remove();resolve(value);};
    cancel.addEventListener("click",()=>close(null));
    save.addEventListener("click",()=>close(select.value));
    overlay.addEventListener("click",e=>{if(e.target===overlay)close(null);});
  });
}
function openCompleteResultEditor(data){
  return new Promise(resolve=>{
    const overlay=document.createElement("div");
    overlay.style.cssText="position:fixed;inset:0;z-index:10010;background:#071b13b8;display:flex;align-items:center;justify-content:center;padding:12px;overflow:auto";
    const panel=document.createElement("section");
    panel.dir="rtl";
    panel.style.cssText="width:min(680px,100%);max-height:92vh;overflow:auto;background:#fff;border-radius:18px;padding:18px;box-shadow:0 20px 60px #0005;color:#18352b;font-family:Cairo,sans-serif";
    const heading=document.createElement("h2");
    heading.textContent="تعديل المباراة";
    heading.style.cssText="font-size:18px;margin:0 0 12px";
    panel.append(heading);
    const fields={};
    const makeLabel=(text,control)=>{
      const label=document.createElement("label");
      label.textContent=text;
      label.style.cssText="display:block;font-size:13px;font-weight:800;margin:10px 0 5px";
      control.style.cssText="display:block;width:100%;box-sizing:border-box;border:1px solid #cbd9d0;border-radius:10px;padding:10px;background:#fff;color:#18352b;font:14px Cairo,sans-serif";
      label.append(control);panel.append(label);return control;
    };
    const grid=document.createElement("div");
    grid.style.cssText="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px";
    [[data.team1,"score1",data.score1],[data.team2,"score2",data.score2]].forEach(([team,key,value])=>{
      const wrap=document.createElement("div");
      const label=document.createElement("label");
      label.textContent="نتيجة "+team;
      label.style.cssText="display:block;font-size:13px;font-weight:800;margin:10px 0 5px";
      const input=document.createElement("input");input.type="number";input.min="0";input.step="1";input.value=value??"";
      input.style.cssText="width:100%;box-sizing:border-box;border:1px solid #cbd9d0;border-radius:10px;padding:10px;font:16px Cairo,sans-serif";
      label.append(input);wrap.append(label);grid.append(wrap);fields[key]=input;
    });
    panel.append(grid);
    [[data.team1,"crest1",data.crest1],[data.team2,"crest2",data.crest2]].forEach(([team,key,value])=>{
      const select=document.createElement("select");fillCrestSelect(select,value);
      makeLabel("شعار "+team,select);fields[key]=select;
      const preview=document.createElement("img");preview.alt="معاينة الشعار";
      preview.style.cssText="display:block;width:58px;height:58px;object-fit:contain;margin:5px auto";
      const refresh=()=>{preview.src=select.value||"";preview.style.display=select.value?"block":"none";};
      select.addEventListener("change",refresh);refresh();panel.append(preview);
    });
    [[data.team1,"scorers1",data.scorers1],[data.team2,"scorers2",data.scorers2]].forEach(([team,key,value])=>{
      const area=document.createElement("textarea");area.rows=4;area.value=value||"";
      area.placeholder="اسم اللاعب - عدد الأهداف";
      area.style.cssText="display:block;width:100%;box-sizing:border-box;border:1px solid #cbd9d0;border-radius:10px;padding:10px;font:14px/1.8 Cairo,sans-serif";
      makeLabel("مسجلو "+team+" (كل لاعب في سطر)",area);fields[key]=area;
    });
    const hint=document.createElement("p");
    hint.textContent="اكتب كل مسجل في سطر مستقل، ويمكن كتابة عدد أهدافه هكذا: محمد - 2";
    hint.style.cssText="font-size:11px;color:#718078;margin:8px 0";
    const actions=document.createElement("div");actions.style.cssText="display:flex;gap:9px;margin-top:14px";
    const cancel=document.createElement("button");cancel.type="button";cancel.textContent="إلغاء";
    cancel.style.cssText="flex:1;border:1px solid #dce6df;border-radius:10px;padding:11px;background:#f5f8f5;color:#18352b;font:700 13px Cairo,sans-serif";
    const save=document.createElement("button");save.type="button";save.textContent="حفظ التعديلات";
    save.style.cssText="flex:1;border:0;border-radius:10px;padding:11px;background:#116149;color:#fff;font:800 13px Cairo,sans-serif";
    actions.append(cancel,save);panel.append(hint,actions);overlay.append(panel);document.body.append(overlay);
    let done=false;
    const close=value=>{if(done)return;done=true;document.removeEventListener("keydown",onKey);overlay.remove();resolve(value);};
    const onKey=e=>{if(e.key==="Escape")close(null);};
    document.addEventListener("keydown",onKey);
    cancel.addEventListener("click",()=>close(null));
    save.addEventListener("click",()=>{
      if((fields.score1.value!==""&&Number(fields.score1.value)<0)||(fields.score2.value!==""&&Number(fields.score2.value)<0)){
        alert("النتيجة يجب أن تكون صفراً أو أكبر.");return;
      }
      close({score1:fields.score1.value,score2:fields.score2.value,crest1:fields.crest1.value,crest2:fields.crest2.value,scorers1:fields.scorers1.value,scorers2:fields.scorers2.value});
    });
    overlay.addEventListener("click",e=>{if(e.target===overlay)close(null);});
  });
}
function renderRecords(target, docs, type) {
  const host=$(target); host.innerHTML="";
  if(!docs.length){host.innerHTML='<div class="empty-state">لا توجد بيانات منشورة بعد.</div>';return;}
  docs.forEach(item=>{
    const d=item.data();
    const card=document.createElement("article");card.className="record";
    const content=document.createElement("div");
    const title=document.createElement("h3");
    const detail=document.createElement("p");
    if(type==="results"){
      title.textContent=d._upcoming?`${d.teamName||"الفريق الأول"} — VS — ${d.opponentName||"الفريق الثاني"}`:`${d.team1||"الفريق الأول"} ${d.score1??"—"} : ${d.score2??"—"} ${d.team2||"الفريق الثاني"}`;
      detail.textContent=d._upcoming?`مباراة مؤكدة | ${d.day||"—"} | ${d.time||"—"} | يمكنك تعديل الشعارين قبل المباراة.`:`الوقت: ${d.time||"—"}\nمسجلو ${d.team1}: ${(d.scorers1||[]).map(x=>x.name+" ("+x.goals+")").join("، ")||"—"}\nمسجلو ${d.team2}: ${(d.scorers2||[]).map(x=>x.name+" ("+x.goals+")").join("، ")||"—"}`;
    } else if(type==="news"){
      title.textContent=d.title||"خبر";
      detail.textContent=d.body||"";
      if(d.imageUrl){const img=document.createElement("img");img.src=d.imageUrl;img.alt="";img.loading="lazy";content.appendChild(img);}
    } else {
      title.textContent=d.fullName||"فريق بدون اسم";
      detail.textContent=d.email||"";
    }
    content.append(title,detail);
    const actions=document.createElement("div");actions.className="record-actions";
    if(type==="results"){
      const edit=document.createElement("button");
      edit.type="button";
      edit.className="edit-btn";
      edit.textContent="تعديل";
      edit.addEventListener("click",async()=>{
        const team1=d.team1||d.teamName||"الفريق الأول";
        const team2=d.team2||d.opponentName||"الفريق الثاني";
        const currentScorers1=(d.scorers1||[]).map(x=>x.name+(Number(x.goals)>0?" - "+x.goals:"")).join("\n");
        const currentScorers2=(d.scorers2||[]).map(x=>x.name+(Number(x.goals)>0?" - "+x.goals:"")).join("\n");
        const entered=await openCompleteResultEditor({
          team1,team2,score1:d.score1,score2:d.score2,
          crest1:d.crest1||"",crest2:d.crest2||"",
          scorers1:currentScorers1,scorers2:currentScorers2,
          upcoming:!!d._upcoming
        });
        if(!entered)return;
        edit.disabled=true;
        try{
          const changes={
            crest1:entered.crest1,crest2:entered.crest2,
            scorers1:parseScorers(entered.scorers1),
            scorers2:parseScorers(entered.scorers2)
          };
          if(entered.score1!==""&&entered.score2!==""){
            changes.score1=Number(entered.score1);
            changes.score2=Number(entered.score2);
          }
          await updateDoc(doc(db,item.sourceCollection||"results",item.id),changes);
          if ((item.sourceCollection||"results")==="results") { try{await mirrorPublicRow("public_results",item.id,{...d,...changes,_upcoming:false});}catch(syncError){console.warn("Result saved in Firestore but Supabase mirror failed:",syncError);} }
          await loadAll();
          message("resultMessage","تم حفظ تعديلات المباراة بنجاح.");
        }catch(error){
          alert("تعذر حفظ التعديلات: "+error.message);
          edit.disabled=false;
        }
      });
      actions.append(edit);
    }
    const del=document.createElement("button");del.className="danger-btn";del.textContent=type==="users"?"حذف الملف":type==="news"?"🗑 حذف الخبر":"🗑 حذف";
    del.addEventListener("click",async()=>{
      const warning=type==="users"?"سيُحذف ملف الفريق من Firestore فقط، ولن يُحذف حساب تسجيل الدخول. هل تريد المتابعة؟":"هل تريد حذف هذا المنشور نهائياً؟";
      if(!confirm(warning))return;
      try{
        if(type==="users"){
          await Promise.all([
            deleteDoc(doc(db,"users",item.id)),
            deleteDoc(doc(db,"teamDirectory",item.id))
          ]);
          try{await deletePublicRow("public_teams",item.id);}catch(syncError){console.warn("Team removed in Firestore but Supabase cleanup failed:",syncError);}
          adminDirectorySyncPromise=null;
        }else{
          await deleteDoc(doc(db,type,item.id));
          if(type==="news"||type==="results"){try{await deletePublicRow(type==="news"?"public_news":"public_results",item.id);}catch(syncError){console.warn("Firestore delete succeeded but Supabase cleanup failed:",syncError);}}
        }
        await loadAll();
        if(type==="users"){
          await syncPublicTeamDirectory();
        }
      }
      catch(e){alert("تعذر الحذف: "+e.message);}
    });
    actions.append(del);card.append(content,actions);host.append(card);
  });
}
async function loadCollection(name,target,type=name){
  let docs=[];
  if(type==="results"){
    const [resultsSnap,bookingsSnap]=await Promise.all([
      getDocs(collection(db,"results")),
      getDocs(query(collection(db,"bookings"),where("status","==","approved")))
    ]);
    docs=[...resultsSnap.docs,...bookingsSnap.docs.filter(item=>item.data().status==="approved").map(item=>({id:item.id,sourceCollection:"bookings",data:()=>({...item.data(),_upcoming:true})}))];
  }else{
    const snap=await getDocs(collection(db,name));
    docs=snap.docs;
  }
  docs.sort((a,b)=>{
    const ta=a.data().createdAt?.seconds||0,tb=b.data().createdAt?.seconds||0;return tb-ta;
  });
  renderRecords(target,docs,type);
  return docs.length;
}
function openAdminChallengeChat(challengeId, challengeTitle, participantUids=[]){
  const overlay=document.createElement("div");overlay.style.cssText="position:fixed;inset:0;z-index:10000;background:#071b13b8;display:flex;align-items:center;justify-content:center;padding:12px";
  const panel=document.createElement("section");panel.dir="rtl";panel.style.cssText="width:min(620px,100%);height:min(82vh,720px);display:flex;flex-direction:column;background:#fff;border-radius:18px;padding:16px;box-shadow:0 20px 60px #0005;font-family:Cairo,sans-serif;color:#18352b";
  const head=document.createElement("div");head.style.cssText="display:flex;align-items:center;justify-content:space-between;gap:10px;border-bottom:1px solid #e3ece6;padding-bottom:10px";
  const heading=document.createElement("h2");heading.textContent="محادثة التحدي";heading.style.cssText="font-size:18px;margin:0";
  const close=document.createElement("button");close.type="button";close.textContent="إغلاق";close.style.cssText="border:0;border-radius:9px;padding:8px 12px;background:#edf3ef;color:#18352b;font:700 12px Cairo,sans-serif";head.append(heading,close);
  const subtitle=document.createElement("p");subtitle.textContent=challengeTitle+" — محادثة خاصة بين الفريقين وإدارة الملعب";subtitle.style.cssText="font-size:12px;color:#64756b;margin:8px 0";
  const messages=document.createElement("div");messages.style.cssText="flex:1;min-height:0;overflow:auto;background:#f4f8f5;border-radius:12px;padding:10px;display:flex;flex-direction:column;gap:8px";
  const form=document.createElement("form");form.style.cssText="display:flex;gap:8px;margin-top:10px;align-items:stretch";
  const input=document.createElement("textarea");input.rows=2;input.maxLength=1000;input.placeholder="اكتب رسالة بصفتك إدارة الملعب...";input.required=true;input.style.cssText="flex:1;min-width:0;resize:vertical;border:1px solid #cad8ce;border-radius:10px;padding:10px;font:14px/1.7 Cairo,sans-serif";
  const send=document.createElement("button");send.type="submit";send.textContent="إرسال";send.style.cssText="border:0;border-radius:10px;padding:10px 16px;background:#116149;color:#fff;font:800 13px Cairo,sans-serif";form.append(input,send);
  panel.append(head,subtitle,messages,form);overlay.append(panel);document.body.append(overlay);
  const disposeCalling=attachChatCalling({form,basePath:["challenges",challengeId],participantUids:[OWNER_UID,...participantUids],currentName:"إدارة الملعب",title:challengeTitle});
  let unsubscribe=null,closed=false;
  const finish=()=>{if(closed)return;closed=true;unsubscribe?.();disposeCalling?.();document.removeEventListener("keydown",onKey);overlay.remove();};
  const onKey=e=>{if(e.key==="Escape")finish();};close.addEventListener("click",finish);overlay.addEventListener("click",e=>{if(e.target===overlay)finish();});document.addEventListener("keydown",onKey);
  unsubscribe=onSnapshot(collection(db,"challenges",challengeId,"messages"),snap=>{
    const docs=snap.docs.sort((a,b)=>(a.data().createdAt?.seconds||0)-(b.data().createdAt?.seconds||0));messages.innerHTML="";
    if(!docs.length){const empty=document.createElement("p");empty.textContent="لا توجد رسائل بعد.";empty.style.cssText="text-align:center;color:#718078;font-size:13px;margin:auto";messages.append(empty);}
    docs.forEach(item=>{const d=item.data();const bubble=document.createElement("article");bubble.style.cssText="max-width:88%;align-self:"+(d.senderUid===OWNER_UID?"flex-start":"flex-end")+";background:"+(d.senderUid===OWNER_UID?"#e2f3e9":"#fff")+";border:1px solid #dce8df;border-radius:12px;padding:8px 11px";
      const who=document.createElement("strong");who.textContent=d.senderName||"مشارك";who.style.cssText="display:block;font-size:11px;color:#27704f;margin-bottom:3px";
      const body=document.createElement("div");body.textContent=d.text||"";body.style.cssText="white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px;line-height:1.7";
      const time=document.createElement("small");time.textContent=d.createdAt?.toDate?d.createdAt.toDate().toLocaleString("ar-DZ"):"";time.style.cssText="display:block;color:#87948b;font-size:10px;margin-top:4px";bubble.append(who,body,time);messages.append(bubble);
    });messages.scrollTop=messages.scrollHeight;
  },error=>{messages.innerHTML="";const msg=document.createElement("p");msg.textContent="تعذر تحميل المحادثة: "+error.message;messages.append(msg);});
  form.addEventListener("submit",async e=>{e.preventDefault();const value=input.value.trim();if(!value)return;send.disabled=true;try{const challengeSnap=await getDoc(doc(db,"challenges",challengeId));const challenge=challengeSnap.exists()?challengeSnap.data():{};const sentMessage=await addDoc(collection(db,"challenges",challengeId,"messages"),{senderUid:OWNER_UID,senderName:"إدارة الملعب",text:value,createdAt:serverTimestamp()});await createFirstChatPushNotifications("challenge",challengeId,OWNER_UID,"إدارة الملعب",[challenge.teamUid,challenge.acceptedByUid],value,sentMessage.id);input.value="";}catch(error){alert("تعذر إرسال الرسالة: "+error.message);}finally{send.disabled=false;input.focus();}});
}
async function createFirstChatPushNotifications(chatType,chatId,senderUid,senderName,recipients,preview,messageId){
  // The message is already saved. Let the trusted server create notification records
  // and deliver FCM; never write chat_message notification documents from the client.
  const chatCollection=({teamDirect:"teamConversations",adminDirect:"adminConversations",adminGroup:"adminGroupConversations",challenge:"challenges"})[chatType];
  if(!chatCollection||!messageId)return;
  try{
    const result=await triggerMatikoNotification("chat_message",{
      chatCollection,
      chatId:String(chatId),
      messageId:String(messageId)
    });
    if(!result?.ok||!result?.queued)throw new Error("لم يؤكد خادم الإشعارات استلام طلب الإرسال.");
    return true;
  }catch(error){
    console.error("Chat push notification was not queued:",{chatCollection,chatId,messageId,error});
    const notice=$("adminMessageStatus")||$("pageMessage");
    if(notice)notice.textContent="تم إرسال الرسالة، لكن لم يتم تأكيد إرسال إشعار الطرف الآخر: "+(error?.message||"خطأ غير معروف");
    return false;
  }
}

function openAdminDirectChat(teamUid,teamName){
  const overlay=document.createElement("div");overlay.style.cssText="position:fixed;inset:0;z-index:10001;background:#071b13b8;display:flex;align-items:center;justify-content:center;padding:12px";
  const panel=document.createElement("section");panel.dir="rtl";panel.style.cssText="width:min(620px,100%);height:min(82vh,720px);display:flex;flex-direction:column;background:#fff;border-radius:18px;padding:16px;box-shadow:0 20px 60px #0005;font-family:Cairo,sans-serif;color:#18352b";
  const head=document.createElement("div");head.style.cssText="display:flex;align-items:center;justify-content:space-between;gap:10px;border-bottom:1px solid #e3ece6;padding-bottom:10px";
  const heading=document.createElement("h2");heading.textContent="رسائل الإدارة — "+teamName;heading.style.cssText="font-size:17px;margin:0";
  const close=document.createElement("button");close.type="button";close.textContent="إغلاق";close.style.cssText="border:0;border-radius:9px;padding:8px 12px;background:#edf3ef;color:#18352b;font:700 12px Cairo,sans-serif";head.append(heading,close);
  const subtitle=document.createElement("p");subtitle.textContent="محادثة خاصة بين إدارة الملعب وهذا الفريق.";subtitle.style.cssText="font-size:12px;color:#64756b;margin:8px 0";
  const messages=document.createElement("div");messages.style.cssText="flex:1;min-height:0;overflow:auto;background:#f4f8f5;border-radius:12px;padding:10px;display:flex;flex-direction:column;gap:8px";
  const form=document.createElement("form");form.style.cssText="display:flex;gap:8px;margin-top:10px;align-items:stretch";
  const input=document.createElement("textarea");input.rows=2;input.maxLength=2000;input.placeholder="اكتب رد الإدارة...";input.required=true;input.style.cssText="flex:1;min-width:0;resize:vertical;border:1px solid #cad8ce;border-radius:10px;padding:10px;font:14px/1.7 Cairo,sans-serif";
  const send=document.createElement("button");send.type="submit";send.textContent="إرسال";send.style.cssText="border:0;border-radius:10px;padding:10px 16px;background:#116149;color:#fff;font:800 13px Cairo,sans-serif";form.append(input,send);
  panel.append(head,subtitle,messages,form);overlay.append(panel);document.body.append(overlay);
  const disposeCalling=attachChatCalling({form,basePath:["adminConversations",teamUid],participantUids:[teamUid],currentName:"إدارة الملعب",title:"رسائل الإدارة — "+teamName});
  let unsubscribe=null,closed=false;
  const finish=()=>{if(closed)return;closed=true;unsubscribe?.();disposeCalling?.();document.removeEventListener("keydown",onKey);overlay.remove();};
  const onKey=e=>{if(e.key==="Escape")finish();};close.addEventListener("click",finish);overlay.addEventListener("click",e=>{if(e.target===overlay)finish();});document.addEventListener("keydown",onKey);
  unsubscribe=onSnapshot(collection(db,"adminConversations",teamUid,"messages"),snap=>{
    const docs=snap.docs.sort((a,b)=>(a.data().createdAt?.seconds||0)-(b.data().createdAt?.seconds||0));messages.innerHTML="";
    if(!docs.length){const empty=document.createElement("p");empty.textContent="لا توجد رسائل بعد. يمكنك بدء المحادثة.";empty.style.cssText="text-align:center;color:#718078;font-size:13px;margin:auto";messages.append(empty);}
    docs.forEach(item=>{const d=item.data(),bubble=document.createElement("article");bubble.style.cssText="max-width:88%;align-self:"+(d.senderUid===OWNER_UID?"flex-start":"flex-end")+";background:"+(d.senderUid===OWNER_UID?"#e2f3e9":"#fff")+";border:1px solid #dce8df;border-radius:12px;padding:8px 11px";
      const who=document.createElement("strong");who.textContent=d.senderName||"مشارك";who.style.cssText="display:block;font-size:11px;color:#27704f;margin-bottom:3px";
      const body=document.createElement("div");body.textContent=d.text||"";body.style.cssText="white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px;line-height:1.7";
      const time=document.createElement("small");time.textContent=d.createdAt?.toDate?d.createdAt.toDate().toLocaleString("ar-DZ"):"";time.style.cssText="display:block;color:#87948b;font-size:10px;margin-top:4px";bubble.append(who,body,time);messages.append(bubble);
    });messages.scrollTop=messages.scrollHeight;
  },error=>{messages.innerHTML="";const msg=document.createElement("p");msg.textContent="تعذر تحميل المحادثة: "+error.message;messages.append(msg);});
  form.addEventListener("submit",async e=>{
    e.preventDefault();const value=input.value.trim();if(!value)return;
    send.disabled=true;
    try{
      const sentMessage=await addDoc(collection(db,"adminConversations",teamUid,"messages"),{
        senderUid:OWNER_UID,senderName:"إدارة الملعب",text:value,createdAt:serverTimestamp()
      });
      try{await createFirstChatPushNotifications("adminDirect",teamUid,OWNER_UID,"إدارة الملعب",[teamUid],value,sentMessage.id); }
      catch(pushError){console.warn("Message sent, but chat push notification failed:",pushError);}
      input.value="";
    }catch(error){alert("تعذر إرسال الرسالة: "+error.message);}
    finally{send.disabled=false;input.focus();}
  });
}
let adminDirectMessagesUnsubscribe=null;
function watchAdminDirectMessages(){
  if(adminDirectMessagesUnsubscribe)return;
  adminDirectMessagesUnsubscribe=onSnapshot(collection(db,"teamDirectory"),snapshot=>{
    const host=$("adminDirectMessagesList");if(!host)return;
    const teams=snapshot.docs
      .filter(item=>String(item.data().fullName||"").trim())
      .sort((a,b)=>(a.data().fullName||"").localeCompare(b.data().fullName||"","ar"));
    host.innerHTML="";
    const heading=document.createElement("h2");
    heading.textContent="المحادثات الخاصة مع الفرق";
    heading.style.cssText="margin:0 0 12px;font-size:17px";
    host.append(heading);
    if(!teams.length){
      const empty=document.createElement("div");empty.className="empty-state";
      empty.textContent="لا توجد ملفات فرق مسجلة في قاعدة البيانات.";
      host.append(empty);return;
    }
    teams.forEach(item=>{
      const d=item.data(),teamName=String(d.fullName||"فريق").trim();
      const card=document.createElement("article");card.className="record";
      const content=document.createElement("div"),title=document.createElement("h3"),detail=document.createElement("p");
      title.textContent=teamName;detail.textContent="اضغط لعرض جميع الرسائل والرد على الفريق.";
      content.append(title,detail);
      const actions=document.createElement("div");actions.className="record-actions";
      const open=document.createElement("button");open.type="button";open.className="btn btn-primary";
      open.textContent="فتح المحادثة والرد";
      open.style.cssText="min-width:170px;padding:12px 18px;font-size:14px";
      open.addEventListener("click",()=>openAdminDirectChat(item.id,teamName));
      actions.append(open);card.append(content,actions);host.append(card);
    });
  },error=>{const host=$("adminDirectMessagesList");if(host)host.innerHTML='<div class="empty-state">تعذر تحميل الفرق: '+error.message+'</div>';});
}

function openAdminGroupCreator(){
 const overlay=document.createElement("div");overlay.style.cssText="position:fixed;inset:0;z-index:10002;background:#071b13b8;display:flex;align-items:center;justify-content:center;padding:12px";
 const panel=document.createElement("section");panel.dir="rtl";panel.style.cssText="width:min(520px,100%);max-height:85vh;overflow:auto;background:#fff;border-radius:18px;padding:18px;font-family:Cairo,sans-serif;color:#18352b";
 const title=document.createElement("h2");title.textContent="إنشاء مجموعة رسائل";const hint=document.createElement("p");hint.textContent="اختر حتى 3 فرق (فريق أساسي وفريقان إضافيان).";
 const list=document.createElement("div");list.style.cssText="display:grid;gap:8px;max-height:48vh;overflow:auto;padding:8px 2px";const status=document.createElement("p");status.style.color="#a34d43";
 const actions=document.createElement("div");actions.style.cssText="display:flex;gap:8px";const cancel=document.createElement("button");cancel.type="button";cancel.textContent="إلغاء";cancel.className="btn btn-ghost";const create=document.createElement("button");create.type="button";create.textContent="إنشاء المجموعة";create.className="btn btn-primary";actions.append(cancel,create);panel.append(title,hint,list,status,actions);overlay.append(panel);document.body.append(overlay);
 const chosen=new Set();let teams=[],stop=null,closed=false;const close=()=>{if(closed)return;closed=true;stop?.();overlay.remove();};cancel.onclick=close;overlay.addEventListener("click",e=>{if(e.target===overlay)close();});
 stop=onSnapshot(collection(db,"teamDirectory"),snap=>{teams=snap.docs.map(x=>({uid:x.id,name:x.data().fullName||"فريق"})).sort((x,y)=>x.name.localeCompare(y.name,"ar"));list.innerHTML="";
 teams.forEach(x=>{const label=document.createElement("label");label.style.cssText="display:flex;gap:10px;padding:9px;border:1px solid #e0e9e3;border-radius:10px";const cb=document.createElement("input");cb.type="checkbox";cb.checked=chosen.has(x.uid);cb.onchange=()=>{if(cb.checked&&chosen.size>=3){cb.checked=false;status.textContent="الحد الأقصى 3 فرق.";return;}cb.checked?chosen.add(x.uid):chosen.delete(x.uid);status.textContent="المختار: "+chosen.size+"/3";};const name=document.createElement("span");name.textContent=x.name;label.append(cb,name);list.append(label);});});
 create.onclick=async()=>{if(!chosen.size){status.textContent="اختر فريقاً واحداً على الأقل.";return;}create.disabled=true;try{const people=teams.filter(x=>chosen.has(x.uid));const ref=await addDoc(collection(db,"adminGroupConversations"),{participantUids:people.map(x=>x.uid),participantNames:people.map(x=>x.name),createdByUid:OWNER_UID,createdAt:serverTimestamp()});close();openAdminGroupChat(ref.id,people);}catch(e){status.textContent=e.message;create.disabled=false;}};
}

function watchAdminGroups(){
 const host=$("adminGroupMessagesList");if(!host)return;
 onSnapshot(collection(db,"adminGroupConversations"),snap=>{
  host.innerHTML="";
  if(!snap.docs.length){host.innerHTML='<div class="empty-state">لا توجد مجموعات منشأة بعد.</div>';return;}
  snap.docs.sort((x,y)=>(y.data().createdAt?.seconds||0)-(x.data().createdAt?.seconds||0)).forEach(item=>{
   const d=item.data(),card=document.createElement("article");card.className="record";
   const content=document.createElement("div"),title=document.createElement("h3"),detail=document.createElement("p");
   title.textContent="مجموعة: "+(d.participantNames||[]).join("، ");detail.textContent="عدد الفرق: "+(d.participantUids||[]).length;
   content.append(title,detail);const actions=document.createElement("div");actions.className="record-actions";
   const open=document.createElement("button");open.type="button";open.className="btn btn-primary";open.textContent="فتح المجموعة";open.onclick=()=>openAdminGroupChat(item.id,(d.participantUids||[]).map((uid,i)=>({uid,name:(d.participantNames||[])[i]||"فريق"})));
   actions.append(open);card.append(content,actions);host.append(card);
  });
 },err=>{host.textContent="تعذر تحميل المجموعات: "+err.message;});
}
function openAdminGroupChat(id,people){
 const overlay=document.createElement("div");overlay.style.cssText="position:fixed;inset:0;z-index:10003;background:#071b13b8;display:flex;align-items:center;justify-content:center;padding:12px";
 const panel=document.createElement("section");panel.dir="rtl";panel.style.cssText="width:min(620px,100%);height:min(82vh,720px);display:flex;flex-direction:column;background:#fff;border-radius:18px;padding:16px;font-family:Cairo,sans-serif;color:#18352b";
 const head=document.createElement("div");head.style.cssText="display:flex;justify-content:space-between;gap:8px";const title=document.createElement("h2");title.textContent="مجموعة: "+people.map(x=>x.name).join("، ");const close=document.createElement("button");close.textContent="إغلاق";close.type="button";close.className="btn btn-ghost";head.append(title,close);
 const box=document.createElement("div");box.style.cssText="flex:1;min-height:0;overflow:auto;background:#f4f8f5;border-radius:12px;padding:10px;margin:10px 0;display:flex;flex-direction:column;gap:8px";
 const form=document.createElement("form");form.style.cssText="display:flex;gap:8px";const input=document.createElement("textarea");input.rows=2;input.maxLength=2000;input.required=true;input.placeholder="اكتب رسالة للمجموعة";input.style.cssText="flex:1;min-width:0;border:1px solid #cad8ce;border-radius:10px;padding:10px;font:14px Cairo";const send=document.createElement("button");send.type="submit";send.textContent="إرسال";send.className="btn btn-primary";form.append(input,send);panel.append(head,box,form);overlay.append(panel);document.body.append(overlay);
 const disposeCalling=attachChatCalling({form,basePath:["adminGroupConversations",id],participantUids:[OWNER_UID,...people.map(person=>person.uid)],currentName:"إدارة الملعب",title:"مجموعة الإدارة"});
 let stop=null,closed=false;const finish=()=>{if(closed)return;closed=true;stop?.();disposeCalling?.();document.removeEventListener("keydown",key);overlay.remove();};const key=e=>{if(e.key==="Escape")finish();};document.addEventListener("keydown",key);close.onclick=finish;overlay.onclick=e=>{if(e.target===overlay)finish();};
 stop=onSnapshot(collection(db,"adminGroupConversations",id,"messages"),snap=>{box.innerHTML="";snap.docs.sort((x,y)=>(x.data().createdAt?.seconds||0)-(y.data().createdAt?.seconds||0)).forEach(item=>{const d=item.data(),b=document.createElement("article");b.style.cssText="align-self:"+(d.senderUid===OWNER_UID?"flex-start":"flex-end")+";max-width:90%;background:"+(d.senderUid===OWNER_UID?"#e2f3e9":"#fff")+";border:1px solid #dce8df;border-radius:12px;padding:8px";const who=document.createElement("strong"),body=document.createElement("div"),time=document.createElement("small");who.textContent=d.senderName||"مشارك";body.textContent=d.text||"";body.style.whiteSpace="pre-wrap";time.textContent=d.createdAt?.toDate?d.createdAt.toDate().toLocaleString("ar-DZ"):"";b.append(who,body,time);box.append(b);});box.scrollTop=box.scrollHeight;},e=>box.textContent="تعذر تحميل المحادثة: "+e.message);
 form.onsubmit=async e=>{e.preventDefault();const value=input.value.trim();if(!value)return;send.disabled=true;try{const sentMessage=await addDoc(collection(db,"adminGroupConversations",id,"messages"),{senderUid:OWNER_UID,senderName:"إدارة الملعب",text:value,createdAt:serverTimestamp()});await createFirstChatPushNotifications("adminGroup",id,OWNER_UID,"إدارة الملعب",people.map(person=>person.uid),value,sentMessage.id);input.value="";}catch(err){alert(err.message);}finally{send.disabled=false;}};
}

let adminChallengesUnsubscribe=null;
function renderAdminChallenges(snapshot){
  const host=$("challengesAdminList");
  if(!host)return;
  const docs=snapshot.docs.slice().sort((a,b)=>(b.data().createdAt?.seconds||0)-(a.data().createdAt?.seconds||0));
  host.innerHTML="";
  if(!docs.length){host.innerHTML='<div class="empty-state">لا توجد تحديات حتى الآن.</div>';return;}
  docs.forEach(item=>{
    const d=item.data();
    const card=document.createElement("article");card.className="record";
    const content=document.createElement("div");
    const title=document.createElement("h3");title.textContent=(d.teamName||"فريق")+" × "+(d.acceptedByName||"بانتظار اختيار الفريق المنافس");
    const status=document.createElement("strong");status.textContent=d.status==="accepted"?"تم الاتفاق النهائي":"تحدٍ مفتوح • "+Object.keys(d.acceptedTeams||{}).length+" فرق مهتمة";
    status.style.cssText="display:inline-block;margin:6px 0;padding:4px 10px;border-radius:999px;background:"+(d.status==="accepted"?"#dcfce7":"#fef3c7")+";color:"+(d.status==="accepted"?"#166534":"#92400e")+";font-size:12px";
    const detail=document.createElement("p");detail.textContent="اليوم: "+(d.day||"—")+" | الساعة: "+(d.time||"—");
    content.append(title,status,detail);
    if(d.note){const note=document.createElement("p");note.textContent="ملاحظة: "+d.note;content.append(note);}
    const actions=document.createElement("div");actions.className="record-actions";
    if(d.status==="accepted"){const chat=document.createElement("button");chat.type="button";chat.className="btn btn-primary";chat.textContent="💬 فتح المحادثة";chat.addEventListener("click",()=>openAdminChallengeChat(item.id,(d.teamName||"فريق")+" × "+(d.acceptedByName||"فريق مشارك"),[d.teamUid,d.acceptedByUid]));actions.append(chat);}
    const del=document.createElement("button");del.type="button";del.className="danger-btn";del.textContent="حذف التحدي";
    del.addEventListener("click",async()=>{if(!confirm("هل تريد حذف هذا التحدي نهائياً؟"))return;del.disabled=true;try{await deleteDoc(doc(db,"challenges",item.id));}catch(error){alert("تعذر حذف التحدي: "+error.message);del.disabled=false;}});
    actions.append(del);card.append(content,actions);host.append(card);
  });
}
function watchAdminChallenges(){
  if(adminChallengesUnsubscribe)return;
  adminChallengesUnsubscribe=onSnapshot(collection(db,"challenges"),renderAdminChallenges,error=>{
    console.error("Could not load admin challenges:",error);
    const host=$("challengesAdminList");
    if(host)host.innerHTML='<div class="empty-state">تعذر تحميل التحديات. تحقق من صلاحيات Firestore.</div>';
  });
}
async function getBookingNotificationRecipients(booking){
  // Resolve legacy name-only opponents from the small public team directory.
  const names=[booking.teamName,booking.opponentName]
    .map(name=>String(name||"").trim())
    .filter(Boolean);
  let teamProfiles=[];
  if(names.length){
    const directorySnap=await getDocs(query(collection(db,"teamDirectory"),where("fullName","in",[...new Set(names)])));
    teamProfiles=directorySnap.docs.map(team=>({uid:team.id,fullName:String(team.data().fullName||"").trim()}));
  }
  const recipients=[
    booking.teamUid&&booking.teamUid!=="admin"?booking.teamUid:null,
    booking.opponentUid&&booking.opponentUid!=="admin"?booking.opponentUid:null,
    ...teamProfiles.filter(team=>names.includes(team.fullName)).map(team=>team.uid)
  ];
  return [...new Set(recipients.filter(uid=>uid&&uid!=="admin"))];
}
function addBookingNotifications(batch,recipients,booking,title,body,type){
  recipients.forEach(uid=>{
    batch.set(doc(collection(db,"notifications")),{
      userUid:uid,title,body,type,bookingId:booking.id||"",
      read:false,createdAt:serverTimestamp()
    });
  });
}
async function loadBookings(){
  const host=$("bookingsAdminList");
  const snap=await getDocs(collection(db,"bookings"));
  const docs=snap.docs.sort((a,b)=>(b.data().createdAt?.seconds||0)-(a.data().createdAt?.seconds||0));
  host.innerHTML="";
  if(!docs.length){host.innerHTML='<div class="empty-state">لا توجد طلبات حجز حتى الآن.</div>';return;}
  docs.forEach(item=>{
    const d=item.data(),card=document.createElement("article");card.className="record booking-record";
    const bin=document.createElement("button");bin.type="button";bin.className="booking-delete-btn";bin.textContent="حذف";bin.title="حذف طلب الحجز";Object.assign(bin.style,{minWidth:"58px",padding:"6px 14px",display:"inline-grid",placeItems:"center",alignSelf:"center",border:"1px solid #b91c1c",borderRadius:"14px",backgroundColor:"#dc2626",color:"#ffeb3b",fontSize:"13px",fontWeight:"900",lineHeight:"1.5",cursor:"pointer",flex:"0 0 auto",boxShadow:"0 2px 5px #991b1b55"});bin.setAttribute("aria-label","حذف طلب الحجز");
    bin.addEventListener("click",async()=>{
      if(!confirm("هل تريد حذف طلب الحجز نهائياً؟ سيتم إشعار الفريقين قبل الحذف."))return;
      bin.disabled=true;
      try{
        const recipients=await getBookingNotificationRecipients(d);
        const batch=writeBatch(db);
        batch.delete(doc(db,"bookings",item.id));
        addBookingNotifications(
          batch,recipients,{...d,id:item.id},
          "تم إلغاء حجز المباراة",
          "تم إلغاء حجز مباراة "+(d.teamName||"فريق")+" × "+(d.opponentName||"الفريق المنافس")+" يوم "+(d.day||"")+" على الساعة "+(d.time||"")+".",
          "booking_cancelled"
        );
        await batch.commit();
        await loadBookings();
        const resultTotal=await loadCollection("results","resultsAdminList","results");$("resultCount").textContent=resultTotal;
      }catch(error){alert("تعذر حذف طلب الحجز أو إرسال الإشعار: "+error.message);bin.disabled=false;}
    });
    const content=document.createElement("div"),title=document.createElement("h3"),detail=document.createElement("p");
    title.textContent=(d.teamName||"فريق")+" × "+(d.opponentName||"فريق منافس");
    const statusText=d.status==="approved"?"تمت الموافقة":d.status==="completed"?"اكتملت المباراة":d.status==="rejected"?"مرفوض":"قيد الانتظار";
    detail.textContent="اليوم: "+d.day+" | الساعة: "+d.time+" | الحالة: "+statusText+(d.note?" | ملاحظة: "+d.note:"")+" | البريد: "+(d.teamEmail||"");
    content.append(title,detail);card.append(content);
    const actions=document.createElement("div");actions.className="record-actions";
    actions.appendChild(bin);
    // Owner can approve any request, or disapprove it to release the slot back to green.
    const actionOptions = d.status === "approved"
      ? [["rejected","إلغاء الموافقة (إعادة إلى الأخضر)"]]
      : d.status === "completed"
        ? []
        : d.status === "rejected"
          ? [["approved","موافقة (تحويل إلى الأحمر)"]]
          : [["approved","موافقة (تحويل إلى الأحمر)"],["rejected","عدم الموافقة (إبقاء الموعد أخضر)"]];
    for(const [status,label] of actionOptions){
      const btn=document.createElement("button");
      btn.className=status==="approved"?"btn btn-primary":"danger-btn";
      btn.textContent=label;
      btn.addEventListener("click",async()=>{
        btn.disabled=true;
        try{
          if(status==="approved"){
            const allBookings=await getDocs(collection(db,"bookings"));
            const conflict=allBookings.docs.some(x=>x.id!==item.id&&normalizeBookingValue(x.data().day)===normalizeBookingValue(d.day)&&normalizeBookingValue(x.data().time)===normalizeBookingValue(d.time)&&x.data().status==="approved");
            if(conflict) throw new Error("هذا الموعد محجوز بالفعل. اختر طلباً آخر.");
          }
          await updateDoc(doc(db,"bookings",item.id),{status,reviewedAt:serverTimestamp()});
          try {
            await triggerMatikoNotification("booking_decision", {
              bookingId: item.id,
              status,
              previousStatus: d.status || ""
            });
          } catch (pushError) {
            console.error("Booking decision saved, but team notifications could not be queued:", pushError);
          }
          await loadBookings();
          const resultTotal=await loadCollection("results","resultsAdminList","results");$("resultCount").textContent=resultTotal;
        }catch(e){alert("تعذر تحديث الطلب: "+e.message);btn.disabled=false;}
      });
      actions.append(btn);
    }
    card.append(actions);host.append(card);
  });
}
async function syncExistingPublicDataToSupabase(){
  const [newsSnap,resultsSnap,teamsSnap,aboutSnap]=await Promise.all([
    getDocs(collection(db,"news")),
    getDocs(collection(db,"results")),
    getDocs(collection(db,"teamDirectory")),
    getDoc(doc(db,"settings","about"))
  ]);
  const rows=(snap)=>snap.docs.map(item=>({id:item.id,data:item.data()}));
  await Promise.all([
    mirrorPublicRows("public_news",rows(newsSnap)),
    mirrorPublicRows("public_results",rows(resultsSnap)),
    mirrorPublicRows("public_teams",rows(teamsSnap)),
    aboutSnap.exists()?mirrorPublicRow("stadium_info","about",aboutSnap.data()):Promise.resolve()
  ]);
  return {news:newsSnap.size,results:resultsSnap.size,teams:teamsSnap.size,about:aboutSnap.exists()};
}
async function loadAll(){
  if(!ownerReady)return;
  try{
    // Do not scan every private user profile during every admin-page load.
    // Team names are supplied by the much smaller public teamDirectory.
    watchPublicTeamDirectory();
    watchAdminChallenges();
    const [results,news]=await Promise.all([
      loadCollection("results","resultsAdminList","results"),
      loadCollection("news","newsAdminList","news")
    ]);
    $("resultCount").textContent=results;$("newsCount").textContent=news;
    await loadBookings();
    const sched=await getDoc(doc(db,"settings","schedule"));
    if(sched.exists()){
      const configuredTimes=sched.data().times||timesDefault;
      $("scheduleTimes").value=configuredTimes.join("\n");
      $("scheduleEnabled").checked=sched.data().enabled!==false;
      setResultTimeOptions(configuredTimes);
      const bookingTime=$("adminBookTime");
      if(bookingTime){bookingTime.innerHTML="";configuredTimes.forEach(time=>{const option=document.createElement("option");option.value=time;option.textContent=time;bookingTime.appendChild(option);});}
    }else {
      $("scheduleTimes").value=timesDefault.join("\n");
      setResultTimeOptions(timesDefault);
      const bookingTime=$("adminBookTime");
      if(bookingTime){bookingTime.innerHTML="";timesDefault.forEach(time=>{const option=document.createElement("option");option.value=time;option.textContent=time;bookingTime.appendChild(option);});}
    }
    const about=await getDoc(doc(db,"settings","about"));
    if(about.exists()){
      $("aboutDescription").value=about.data().description||"";
      $("aboutLocation").value=about.data().location||"";
      $("aboutPhone").value=about.data().phone||"";
      $("aboutFacebook").value=about.data().facebookGroup||"";
      $("aboutGoogleMaps").value=about.data().googleMapsUrl||"";
    }
  }catch(e){$("accessMessage").textContent="تعذر تحميل بيانات اللوحة: "+e.message;}
}
function activateAdminPanel(name){
  document.querySelectorAll(".nav-item").forEach(x=>x.classList.toggle("active",x.dataset.panel===name));
  document.querySelectorAll(".panel").forEach(x=>x.classList.toggle("active",x.id==="panel-"+name));
  // Private user profiles are loaded only when the owner opens this panel.
  if(name==="users"){
    const host=$("usersAdminList");
    if(host&&!adminDirectorySyncPromise){
      host.innerHTML='<div class="empty-state">جارٍ تحميل حسابات الفرق...</div>';
      syncPublicTeamDirectory().catch(error=>{
        host.innerHTML='<div class="empty-state">تعذر تحميل حسابات الفرق: '+error.message+'</div>';
      });
    }
  }
}
document.querySelectorAll(".nav-item").forEach(btn=>btn.addEventListener("click",()=>activateAdminPanel(btn.dataset.panel)));
$("logoutBtn").addEventListener("click",async()=>{await signOut(auth);location.href="index.html";});

$("adminBookTeam1").addEventListener("change",()=>updateOtherTeamInput("adminBookTeam1","adminBookTeam1Other"));
$("adminBookTeam2").addEventListener("change",()=>updateOtherTeamInput("adminBookTeam2","adminBookTeam2Other"));
$("adminBookingForm").addEventListener("submit",async e=>{
 e.preventDefault();if(!ownerReady)return;
 const team1Selection=$("adminBookTeam1").value;
 const team2Selection=$("adminBookTeam2").value;
 const team1=(team1Selection==="__other__"?$("adminBookTeam1Other").value:team1Selection).trim();
 const team2=(team2Selection==="__other__"?$("adminBookTeam2Other").value:team2Selection).trim();
 const day=$("adminBookDay").value,time=$("adminBookTime").value;
 if(!team1||!team2||team1===team2){message("adminBookingMessage","يرجى اختيار فريقين مختلفين أو إدخال اسميهما.",true);return;}
 try{
  const all=await getDocs(collection(db,"bookings"));
  if(all.docs.some(d=>normalizeBookingValue(d.data().day)===normalizeBookingValue(day)&&normalizeBookingValue(d.data().time)===normalizeBookingValue(time)&&d.data().status==="approved"))throw new Error("هذا الموعد محجوز بالفعل.");
  const directBookingRef=await addDoc(collection(db,"bookings"),{teamUid:"admin",teamEmail:OWNER_EMAIL,teamName:team1,opponentName:team2,crest1,crest2,day,time,note:"حجز مباشر من إدارة الملعب",status:"approved",createdAt:serverTimestamp(),createdBy:"owner"});
  try{await triggerMatikoNotification("admin_booking_created",{bookingId:directBookingRef.id});}
  catch(pushError){console.error("Direct booking saved, but team notifications could not be queued:",pushError);}
  e.target.reset();setupAdminTeamSelects();[1,2].forEach(updateAdminBookingCrestPreview);message("adminBookingMessage","تم حجز الموعد بنجاح، وسيظهر مباشرة في نتائج المباريات بالصفحة الرئيسية.");await loadBookings();const resultTotal=await loadCollection("results","resultsAdminList","results");$("resultCount").textContent=resultTotal;
 }catch(err){message("adminBookingMessage",err.message,true);}
});
$("scheduleForm").addEventListener("submit",async e=>{
  e.preventDefault();if(!ownerReady)return;
  try{
    const times=$("scheduleTimes").value.split("\n").map(x=>x.trim()).filter(Boolean);
    if(!times.length)throw new Error("أدخل فترة واحدة على الأقل.");
    await setDoc(doc(db,"settings","schedule"),{times,enabled:$("scheduleEnabled").checked,updatedAt:serverTimestamp()},{merge:true});
    setResultTimeOptions(times);
    message("scheduleMessage","تم حفظ جدول المواعيد.");
  }catch(err){message("scheduleMessage",err.message,true);}
});
const CLOUDINARY_CLOUD_NAME = "vigpliv3";
const CLOUDINARY_UPLOAD_PRESET = "Kadri1992";
let selectedNewsImage = null;
let newsPreviewUrl = "";
const newsVideoInput = $("newsVideoUrl");
function parseNewsVideoUrl(value){
  const raw=String(value||"").trim();if(!raw)return null;
  try{
    const url=new URL(raw);const host=url.hostname.toLowerCase().replace(/^www\./,"").replace(/^m\./,"");
    if(host==="youtu.be"||host==="youtube.com"||host==="youtube-nocookie.com"){
      let id="";
      if(host==="youtu.be")id=url.pathname.split("/").filter(Boolean)[0]||"";
      else if(url.pathname==="/watch")id=url.searchParams.get("v")||"";
      else {const parts=url.pathname.split("/").filter(Boolean);if(["embed","shorts","live"].includes(parts[0]))id=parts[1]||"";}
      if(!/^[A-Za-z0-9_-]{11}$/.test(id))throw new Error("رابط YouTube غير صالح.");
      return {type:"youtube",url:"https://www.youtube.com/watch?v="+id,id};
    }
    if(host==="facebook.com"||host==="fb.watch"){
      if(!/(^|\.)facebook\.com$/.test(url.hostname.toLowerCase())&&host!=="fb.watch")throw new Error("رابط Facebook غير صالح.");
      if(!/(\/videos\/|\/watch\/|video\.php|\/reel\/|fb\.watch)/i.test(url.href))throw new Error("يرجى لصق رابط فيديو أو Reel من Facebook.");
      return {type:"facebook",url:raw};
    }
    if(host==="tiktok.com"){
      const match=url.pathname.match(/\/video\/(\d+)/)||url.pathname.match(/\/player\/v1\/(\d+)/);
      if(!match)throw new Error("رابط TikTok غير صالح.");
      return {type:"tiktok",url:"https://www.tiktok.com/@video/video/"+match[1],id:match[1]};
    }
    if(host==="instagram.com"){
      const parts=url.pathname.split("/").filter(Boolean);
      if(!["reel","reels","p","tv"].includes(parts[0])||!parts[1])throw new Error("يرجى لصق رابط Instagram Reel أو فيديو أو منشور صحيح.");
      return {type:"instagram",url:"https://www.instagram.com/"+parts[0]+"/"+parts[1]+"/"};
    }
  }catch(err){if(err instanceof TypeError)throw new Error("رابط الفيديو غير صالح.");throw err;}
  throw new Error("يدعم الموقع روابط YouTube وFacebook وTikTok فقط.");
}

$("newsImageFile").addEventListener("change",()=>{
  const file=$("newsImageFile").files?.[0]||null;
  selectedNewsImage=file;
  if(file&&newsVideoInput.value.trim()){selectedNewsImage=null;$("newsImageFile").value="";message("newsMessage","اختر صورة أو فيديو فقط، وليس الاثنين معاً.",true);return;}
  if(newsPreviewUrl)URL.revokeObjectURL(newsPreviewUrl);
  newsPreviewUrl="";
  if(!file){$("newsImagePreviewWrap").classList.add("hidden");return;}
  if(!file.type.startsWith("image/")){
    selectedNewsImage=null;$("newsImageFile").value="";
    message("newsMessage","يرجى اختيار ملف صورة صالح.",true);return;
  }
  newsPreviewUrl=URL.createObjectURL(file);
  $("newsImagePreview").src=newsPreviewUrl;
  $("newsImagePreviewWrap").classList.remove("hidden");
  message("newsMessage","تم اختيار الصورة. ستُرفع عند نشر الخبر.");
});
newsVideoInput.addEventListener("input",()=>{if(newsVideoInput.value.trim()&&selectedNewsImage){selectedNewsImage=null;$("newsImageFile").value="";$("newsImagePreview").removeAttribute("src");$("newsImagePreviewWrap").classList.add("hidden");if(newsPreviewUrl)URL.revokeObjectURL(newsPreviewUrl);newsPreviewUrl="";}});
$("clearNewsImage").addEventListener("click",()=>{
  selectedNewsImage=null;$("newsImageFile").value="";
  $("newsImagePreview").removeAttribute("src");
  $("newsImagePreviewWrap").classList.add("hidden");
  if(newsPreviewUrl)URL.revokeObjectURL(newsPreviewUrl);
  newsPreviewUrl="";
});
async function prepareNewsImage(file){
  let source,sourceWidth,sourceHeight,releaseSource=()=>{};
  try{
    if(typeof createImageBitmap==="function"){
      try{
        source=await createImageBitmap(file);
        sourceWidth=source.width;sourceHeight=source.height;
        releaseSource=()=>source.close?.();
      }catch(_){}
    }
    if(!source){
      const objectUrl=URL.createObjectURL(file);
      const img=new Image();
      try{
        await new Promise((resolve,reject)=>{
          img.onload=resolve;
          img.onerror=()=>reject(new Error("تعذر قراءة الصورة. اختر صورة بصيغة JPG أو PNG أو WebP."));
          img.src=objectUrl;
        });
        source=img;sourceWidth=img.naturalWidth;sourceHeight=img.naturalHeight;
        releaseSource=()=>URL.revokeObjectURL(objectUrl);
      }catch(err){
        URL.revokeObjectURL(objectUrl);
        throw err;
      }
    }
    if(!sourceWidth||!sourceHeight)throw new Error("ملف الصورة غير صالح أو أن صيغة الصورة غير مدعومة. اختر JPG أو PNG أو WebP.");
    const maxSide=1600,scale=Math.min(1,maxSide/Math.max(sourceWidth,sourceHeight));
    const canvas=document.createElement("canvas");
    canvas.width=Math.max(1,Math.round(sourceWidth*scale));canvas.height=Math.max(1,Math.round(sourceHeight*scale));
    const ctx=canvas.getContext("2d");
    if(!ctx)throw new Error("تعذر تجهيز الصورة على هذا الجهاز.");
    ctx.drawImage(source,0,0,canvas.width,canvas.height);
    const blob=await new Promise((resolve,reject)=>canvas.toBlob(result=>result?resolve(result):reject(new Error("تعذر تحويل الصورة. جرّب صورة أخرى بصيغة JPG أو PNG.")),"image/jpeg",0.82));
    return new File([blob],(file.name.replace(/\.[^.]+$/,"")||"news-photo")+".jpg",{type:"image/jpeg"});
  }finally{releaseSource();}
}
async function uploadNewsImage(file){
  const image=await prepareNewsImage(file);
  const form=new FormData();
  form.append("file",image);
  form.append("upload_preset",CLOUDINARY_UPLOAD_PRESET);
  const response=await fetch(`https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/image/upload`,{method:"POST",body:form});
  const data=await response.json();
  if(!response.ok||!data.secure_url)throw new Error(data.error?.message||"تعذر رفع الصورة إلى Cloudinary.");
  return data.secure_url;
}
$("newsForm").addEventListener("submit",async e=>{
  e.preventDefault();if(!ownerReady)return;
  const submit=e.submitter||e.target.querySelector('button[type="submit"],button:not([type])');
  if(submit)submit.disabled=true;
  try{
    let imageUrl="",videoUrl="",videoType="";
    const enteredVideoUrl=newsVideoInput.value.trim();
    let videoOrientation="auto";
    if(selectedNewsImage&&enteredVideoUrl)throw new Error("اختر صورة أو فيديو فقط، وليس الاثنين معاً.");
    if(enteredVideoUrl){const parsed=parseNewsVideoUrl(enteredVideoUrl);videoUrl=parsed.url;videoType=parsed.type;videoOrientation=document.querySelector("input[name=\"newsVideoOrientation\"]:checked")?.value||"portrait";}
    if(selectedNewsImage){
      message("newsMessage","جارٍ رفع الصورة...");
      imageUrl=await uploadNewsImage(selectedNewsImage);
    }
    const newsTitleValue=$("newsTitle").value.trim();
    const newsBodyValue=$("newsBody").value.trim();
    const newsData={title:newsTitleValue,body:newsBodyValue,imageUrl,videoUrl,videoType,videoOrientation,createdAt:new Date().toISOString()};
    const newsRef=await addDoc(collection(db,"news"),{...newsData,createdAt:serverTimestamp()});
    try{await mirrorPublicRow("public_news",newsRef.id,newsData);}catch(syncError){console.warn("News published in Firestore but Supabase mirror failed:",syncError);}

    try{await triggerMatikoNotification("news_published",{newsId:newsRef.id});}
    catch(pushError){console.error("News published, but team notifications could not be queued:",pushError);}
    e.target.reset();selectedNewsImage=null;
    $("newsImagePreviewWrap").classList.add("hidden");
    $("newsImagePreview").removeAttribute("src");
    if(newsPreviewUrl)URL.revokeObjectURL(newsPreviewUrl);newsPreviewUrl="";
    message("newsMessage","تم نشر الخبر بنجاح.");
    await loadAll();
  }catch(err){message("newsMessage",err.message,true);}
  finally{if(submit)submit.disabled=false;}
});
$("aboutForm").addEventListener("submit",async e=>{
  e.preventDefault();if(!ownerReady)return;
  try{
    const aboutData={description:$("aboutDescription").value.trim(),location:$("aboutLocation").value.trim(),
      phone:$("aboutPhone").value.trim(),facebookGroup:$("aboutFacebook").value.trim(),googleMapsUrl:$("aboutGoogleMaps").value.trim(),updatedAt:new Date().toISOString()};
    await setDoc(doc(db,"settings","about"),{...aboutData,updatedAt:serverTimestamp()});
    try{await mirrorPublicRow("stadium_info","about",aboutData);}catch(syncError){console.warn("Stadium info saved in Firestore but Supabase mirror failed:",syncError);}
    message("aboutMessage","تم حفظ معلومات الملعب.");
  }catch(err){message("aboutMessage",err.message,true);}
});
async function openIncomingCallFromNotification(){
  const params=new URLSearchParams(location.search);
  if(!params.get("incomingCall"))return;
  const collectionName=params.get("chatCollection"),chatId=params.get("chatId");
  if(!chatId)return;
  try{
    if(collectionName==="adminConversations"){
      const teamSnap=await getDoc(doc(db,"teamDirectory",chatId));
      openAdminDirectChat(chatId,teamSnap.exists()?teamSnap.data().fullName||"فريق":"فريق");
    }else if(collectionName==="adminGroupConversations"){
      const snap=await getDoc(doc(db,collectionName,chatId));
      if(snap.exists()){
        const d=snap.data(),uids=d.participantUids||[],names=d.participantNames||[];
        openAdminGroupChat(chatId,uids.map((uid,index)=>({uid,name:names[index]||"فريق"})));
      }
    }else if(collectionName==="challenges"){
      const snap=await getDoc(doc(db,"challenges",chatId));
      if(snap.exists()){
        const d=snap.data();
        openAdminChallengeChat(chatId,d.teamName||"تحدي",[d.teamUid,d.acceptedByUid].filter(Boolean));
      }
    }
  }catch(error){console.warn("Could not open incoming-call conversation from notification:",error);}
}
onAuthStateChanged(auth,async user=>{
  if(!user){location.href="index.html";return;}
  if(user.uid!==OWNER_UID||user.email?.toLowerCase()!==OWNER_EMAIL){
    await signOut(auth);$("accessMessage").textContent="هذا القسم مخصص لصاحب الملعب فقط.";return;
  }
  ownerReady=true;
  stopGlobalIncomingCalls?.();
  stopGlobalIncomingCalls = attachGlobalIncomingCallListener({ user, currentName: "إدارة الملعب" });
  $("ownerEmail").textContent=user.email;
  try{const synced=await syncExistingPublicDataToSupabase();console.info("Initial Firestore → Supabase public data sync completed:",synced);}
  catch(error){console.error("Supabase public data sync failed; Firestore remains active:",error);}
  $("accessMessage").classList.add("hidden");$("dashboard").classList.remove("hidden");
  watchAdminNotifications();
  watchAdminDirectMessages();
  $("createAdminGroupBtn")?.addEventListener("click",openAdminGroupCreator);
  watchAdminGroups();
  await prepareAdminPushNotifications();
  await refreshAdminPushButton();
  await loadAll();
  await openIncomingCallFromNotification();
  const params=new URLSearchParams(location.search);
  if(params.get("bookingResult")==="1"||params.get("panel")==="results")activateAdminPanel("results");
});