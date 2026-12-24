import { auth, db } from "./firebase.js";
import { triggerMatikoNotification } from "./push-trigger.js";
import { registerMatikoWebPush } from "./web-push.js";
import { attachChatCalling, attachGlobalIncomingCallListener } from "./webrtc-calls.js?v=notification-actions-duration-counter-20261224";
import { onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js";
import {
  collection, doc, getDoc, getDocs, addDoc, updateDoc, deleteDoc, setDoc,
  query, where, serverTimestamp, onSnapshot
} from "https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js";

const OWNER_UID = "hU0pqkyVYMYhBQ5GBAPHcHemph23";
const OWNER_EMAIL = "afterdark706@gmail.com";
const $ = id => document.getElementById(id);
let currentUser = null;
let profile = null;
let stopGlobalIncomingCalls = null;
let ready = false;
let teamResultsUnsubscribers = [];
const goHome = () => { window.location.assign("https://kadri199.github.io/Matiko-Stadium/"); };
document.getElementById("homeBtn").addEventListener("click", goHome);
document.getElementById("homeBtnBottom").addEventListener("click", goHome);
const safe = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));

function showMessage(id, value, error=false) {
  const el=$(id); el.textContent=value; el.style.color=error?"#a34d43":"#16704d";
}

const LINEUP_POSITIONS=[["striker","مهاجم"],["rightWing","جناح أيمن"],["leftWing","جناح أيسر"],["midfielder","وسط ميدان"],["defenderOne","مدافع أول"],["defenderTwo","مدافع ثاني"],["goalkeeper","حارس مرمى"]];
let teamPublicProfile={};
let profileSaveBusy=false;
function teamInitials(name){const words=String(name||"FC").trim().split(/\\s+/).filter(Boolean);return (words.length>1?words[0][0]+words[1][0]:String(words[0]||"FC").slice(0,2)).toUpperCase();}
function crestSvg(color="#176044"){const initials=teamInitials(profile?.fullName);return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 280"><defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="'+color+'"/><stop offset="1" stop-color="#102c22"/></linearGradient></defs><path d="M120 8 224 43v91c0 64-43 112-104 138C59 246 16 198 16 134V43z" fill="url(#g)" stroke="#d8f0df" stroke-width="8"/><path d="M120 26 207 55v78c0 53-34 92-87 117-53-25-87-64-87-117V55z" fill="none" stroke="#fff" stroke-opacity=".75" stroke-width="3"/><circle cx="120" cy="112" r="42" fill="#fff" fill-opacity=".12" stroke="#fff" stroke-width="3"/><text x="120" y="127" text-anchor="middle" font-family="Arial" font-size="38" font-weight="900" fill="#fff">'+safe(initials)+'</text><path d="M64 184h112" stroke="#d8f0df" stroke-width="5" stroke-linecap="round"/><text x="120" y="211" text-anchor="middle" font-family="Arial" font-size="13" font-weight="700" fill="#fff">MATIKO FC</text></svg>';}
function svgDataUrl(svg){return "data:image/svg+xml;charset=UTF-8,"+encodeURIComponent(svg);}
function renderTeamProfileImages(){const cover=$("teamCoverImage"),crest=$("teamCrestImage");if(teamPublicProfile.coverPhoto){cover.src=teamPublicProfile.coverPhoto;cover.hidden=false;$("teamCover").classList.add("has-cover");}else{cover.removeAttribute("src");cover.hidden=true;$("teamCover").classList.remove("has-cover");}crest.src=teamPublicProfile.crest||svgDataUrl(crestSvg());}
function renderLineup(){const lineup=teamPublicProfile.lineup||{};LINEUP_POSITIONS.forEach(([key])=>{const input=$("lineup-"+key);if(input)input.value=String(lineup[key]||"");});}
async function loadTeamProfileExtras(){const snap=await getDoc(doc(db,"teamDirectory",currentUser.uid));teamPublicProfile=snap.exists()?snap.data():{};renderTeamProfileImages();renderLineup();}
function compressTeamImage(file,kind){return new Promise((resolve,reject)=>{if(!file||!file.type?.startsWith("image/"))return reject(new Error("اختر ملف صورة صالحاً."));if(file.size>12*1024*1024)return reject(new Error("الحد الأقصى لحجم الصورة 12 ميغابايت."));const reader=new FileReader();reader.onerror=()=>reject(new Error("تعذرت قراءة الصورة."));reader.onload=()=>{const img=new Image();img.onerror=()=>reject(new Error("صيغة الصورة غير مدعومة."));img.onload=()=>{const cover=kind==="coverPhoto",w=cover?1400:560,h=cover?500:560,scale=Math.max(w/img.width,h/img.height),sw=w/scale,sh=h/scale,sx=(img.width-sw)/2,sy=(img.height-sh)/2,canvas=document.createElement("canvas");canvas.width=w;canvas.height=h;const ctx=canvas.getContext("2d",{alpha:false});ctx.fillStyle="#fff";ctx.fillRect(0,0,w,h);ctx.drawImage(img,sx,sy,sw,sh,0,0,w,h);let quality=cover ? .76 : .84,data=canvas.toDataURL("image/jpeg",quality),limit=cover?390000:180000;while(data.length>limit&&quality>.42){quality-=.07;data=canvas.toDataURL("image/jpeg",quality);}if(data.length>limit)return reject(new Error("الصورة لا تزال كبيرة بعد الضغط. جرّب صورة أصغر."));resolve(data);};img.src=String(reader.result);};reader.readAsDataURL(file);});}
async function savePublicTeamFields(fields,statusId="teamProfileStatus"){if(!currentUser?.uid||profileSaveBusy)throw new Error("انتظر حتى يكتمل تحميل الحساب أو انتهاء الحفظ الحالي.");profileSaveBusy=true;try{await setDoc(doc(db,"teamDirectory",currentUser.uid),{...fields,fullName:profile?.fullName||"فريق",updatedAt:serverTimestamp()},{merge:true});teamPublicProfile={...teamPublicProfile,...fields};if(statusId==="teamProfileStatus")renderTeamProfileImages();else renderLineup();const status=$(statusId);if(status){status.textContent="تم الحفظ بنجاح ✓";status.style.color="#16704d";}}finally{profileSaveBusy=false;}}
function bindTeamImageUpload(inputId,field,kind){$(inputId)?.addEventListener("change",async()=>{const input=$(inputId),file=input.files?.[0];if(!file)return;const status=$("teamProfileStatus");status.textContent="جارٍ ضغط الصورة وحفظها...";try{await savePublicTeamFields({[field]:await compressTeamImage(file,kind)});status.textContent=kind==="coverPhoto"?"تم تحديث صورة الغلاف ✓":"تم تحديث شعار الفريق ✓";}catch(error){status.textContent="تعذر حفظ الصورة: "+error.message;status.style.color="#a34d43";}finally{input.value="";}});}
function openCrestGallery(){const host=$("crestOptions");host.innerHTML="";const colors=["#176044","#173b67","#8b2635","#8a5a12","#35256e","#202a35","#a34b20","#176c80"],labels=["الأخضر","الأزرق","الأحمر","الذهبي","البنفسجي","الأسود","البرتقالي","الفيروزي"];colors.forEach((color,i)=>{const button=document.createElement("button");button.type="button";button.className="crest-option";const img=document.createElement("img");img.alt="";img.src=svgDataUrl(crestSvg(color));const label=document.createElement("span");label.textContent=labels[i];button.append(img,label);button.addEventListener("click",async()=>{try{await savePublicTeamFields({crest:svgDataUrl(crestSvg(color))});$("crestGallery").hidden=true;}catch(error){$("teamProfileStatus").textContent="تعذر حفظ الشعار: "+error.message;$("teamProfileStatus").style.color="#a34d43";}});host.append(button);});$("crestGallery").hidden=false;}
bindTeamImageUpload("teamCoverInput","coverPhoto","coverPhoto");bindTeamImageUpload("teamCrestInput","crest","crest");
$("chooseTeamCrest")?.addEventListener("click",openCrestGallery);$("closeCrestGallery")?.addEventListener("click",()=>$("crestGallery").hidden=true);$("crestGallery")?.addEventListener("click",e=>{if(e.target===$("crestGallery"))$("crestGallery").hidden=true;});
$("saveLineup")?.addEventListener("click",async()=>{const button=$("saveLineup"),lineup={};LINEUP_POSITIONS.forEach(([key])=>lineup[key]=$("lineup-"+key).value.trim());button.disabled=true;$("lineupStatus").textContent="جارٍ حفظ التشكيلة...";try{await savePublicTeamFields({lineup},"lineupStatus");}catch(error){$("lineupStatus").textContent="تعذر حفظ التشكيلة: "+error.message;$("lineupStatus").style.color="#a34d43";}finally{button.disabled=false;}});

let activePushUid=null;
let teamPushListenersReady=false;
let teamPushTokenRegistered=false;
async function prepareTeamPushNotifications(){
  if(!currentUser?.uid)return;
  if(!window.Capacitor?.isNativePlatform?.()){
    if("Notification" in window && Notification.permission==="granted"){
      try{const result=await registerMatikoWebPush(currentUser);teamPushTokenRegistered=result.registered;}
      catch(error){console.warn("Web push registration unavailable:",error);}
    }
    return;
  }
  activePushUid=currentUser.uid;
  const PushNotifications=window.Capacitor?.Plugins?.PushNotifications;
  if(!PushNotifications)return;
  if(!teamPushListenersReady){
    await PushNotifications.addListener("registration",async token=>{
      const uid=activePushUid;
      if(!uid||!token?.value)return;
      try{
        await setDoc(doc(db,"users",uid,"deviceTokens",token.value),{
          token:token.value,platform:"android",userUid:uid,updatedAt:serverTimestamp()
        },{merge:true});
        teamPushTokenRegistered=true;
        console.info("Matiko Stadium push token registered for account:",uid);
        showMessage("pushActivationMessage","تم تسجيل هذا الهاتف لاستقبال إشعارات الفريق.");
        await refreshTeamPushButton();
      }catch(error){teamPushTokenRegistered=false;console.error("Could not save push token:",error);showMessage("pushActivationMessage","تعذر حفظ رمز الإشعارات: "+(error?.message||"حاول مرة أخرى."),true);await refreshTeamPushButton();}
    });
    await PushNotifications.addListener("registrationError",async error=>{
      teamPushTokenRegistered=false;
      console.error("Matiko Stadium push registration failed:",error);
      showMessage("pushActivationMessage","فشل تسجيل الهاتف: "+(error?.message||"خطأ غير معروف"),true);
      await refreshTeamPushButton();
    });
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
    teamPushListenersReady=true;
  }
  // If permission was granted earlier, silently refresh this account's device-token registration.
  const existingPermission=await PushNotifications.checkPermissions();
  if(existingPermission.receive==="granted")await PushNotifications.register();
}
async function refreshTeamPushButton(){
  const button=$("activateTeamNotifications");
  const note=$("pushActivationMessage");
  if(!button)return;
  if(!window.Capacitor?.isNativePlatform?.()){
    const granted="Notification" in window && Notification.permission==="granted";
    button.classList.remove("hidden");
    button.textContent=granted?"🔄 تحديث إشعارات المتصفح":"🔔 تفعيل إشعارات المتصفح";
    if(note)note.textContent=granted?"إشعارات المتصفح مفعّلة على هذا الجهاز.":"اسمح بالإشعارات ليصلك تنبيه الرسائل والمكالمات حتى عند إغلاق الموقع.";
    return;
  }
  try{
    const PushNotifications=window.Capacitor?.Plugins?.PushNotifications;
    if(!PushNotifications)return;
    const permission=await PushNotifications.checkPermissions();
    const active=permission.receive==="granted"&&teamPushTokenRegistered;
    button.classList.toggle("hidden",active);
    button.textContent=permission.receive==="granted"?"🔄 إصلاح تسجيل الإشعارات":"🔔 تفعيل الإشعارات";
    if(note&&!active&&permission.receive==="granted")note.textContent="الإذن مفعّل لكن لم نؤكد تسجيل الهاتف. اضغط لإعادة التسجيل.";
    else if(note&&!active)note.textContent="فعّل الإشعارات لتصلك تنبيهات الملعب.";
  }catch(error){console.warn("Could not check team notification permission:",error);}
}
async function activateTeamNotifications(){
  const button=$("activateTeamNotifications");
  if(!currentUser?.uid)return;
  button.disabled=true;
  try{
    if(!window.Capacitor?.isNativePlatform?.()){
      const result=await registerMatikoWebPush(currentUser,{requestPermission:true});
      if(!result.registered)throw new Error("لم يتم منح إذن الإشعارات للمتصفح.");
      teamPushTokenRegistered=true;
      showMessage("pushActivationMessage","تم تفعيل إشعارات المتصفح بنجاح.");
      return;
    }
    await prepareTeamPushNotifications();
    const PushNotifications=window.Capacitor?.Plugins?.PushNotifications;
    if(!PushNotifications)throw new Error("خدمة الإشعارات غير متاحة. حدّث تطبيق Matiko Stadium.");
    let permission=await PushNotifications.checkPermissions();
    if(permission.receive!=="granted")permission=await PushNotifications.requestPermissions();
    if(permission.receive!=="granted")throw new Error("لم تسمح بتفعيل الإشعارات. فعّلها من إعدادات الهاتف ثم حاول مجدداً.");
    teamPushTokenRegistered=false;
    showMessage("pushActivationMessage","جارٍ تسجيل هذا الهاتف... انتظر رسالة التأكيد.");
    await PushNotifications.register();
  }catch(error){showMessage("pushActivationMessage",error.message||"تعذر تفعيل الإشعارات.",true);}
  finally{button.disabled=false;await refreshTeamPushButton();}
}
$("activateTeamNotifications")?.addEventListener("click",activateTeamNotifications);

function notificationIsRead(data){
  return data.read===true||data.isRead===true||data.seen===true||data.status==="read";
}
function watchTeamNotifications(){
  const host=$("teamNotifications");
  if(!host||!currentUser)return;
  onSnapshot(query(collection(db,"notifications"),where("userUid","==",currentUser.uid)),snapshot=>{
    const items=snapshot.docs.filter(item=>!notificationIsRead(item.data())).sort((a,b)=>(b.data().createdAt?.seconds||0)-(a.data().createdAt?.seconds||0));
    $("notificationCount").textContent=items.length;
    $("notificationCount").classList.toggle("hidden",items.length===0);
    host.innerHTML="";
    if(!items.length){host.innerHTML='<div class="empty">لا توجد إشعارات جديدة حالياً.</div>';return;}
    items.forEach(item=>{
      const d=item.data(),card=document.createElement("article");card.className="team-notification";
      const content=document.createElement("div"),title=document.createElement("strong"),body=document.createElement("p"),date=document.createElement("small");
      title.textContent=d.title||"إشعار جديد";body.textContent=d.body||"لديك تحديث جديد.";
      date.textContent=d.createdAt?.toDate?d.createdAt.toDate().toLocaleString("ar-DZ"):"";
      content.append(title,body,date);card.append(content);
      const mark=document.createElement("button");mark.type="button";mark.className="btn btn-outline notification-read-btn";mark.textContent="تمت القراءة";
      mark.addEventListener("click",async()=>{mark.disabled=true;try{await updateDoc(doc(db,"notifications",item.id),{read:true});}catch(error){mark.disabled=false;showMessage("pageMessage","تعذر تحديث الإشعار: "+error.message,true);}});
      card.append(mark);host.append(card);
    });
  },error=>showMessage("pageMessage","تعذر تحميل الإشعارات: "+error.message,true));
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
    const notice=$("pageMessage")||$("teamAdminMessageStatus");
    if(notice)showMessage(notice.id,"تم إرسال الرسالة، لكن لم يتم تأكيد إرسال إشعار الطرف الآخر: "+(error?.message||"خطأ غير معروف"),true);
    return false;
  }
}

let teamAdminMessagesUnsubscribe=null;
function watchTeamAdminMessages(){
  if(teamAdminMessagesUnsubscribe||!currentUser)return;
  const host=$("teamAdminMessages");if(!host)return;
  attachChatCalling({form:$("teamAdminMessageForm"),basePath:["adminConversations",currentUser.uid],participantUids:[OWNER_UID],currentName:profile?.fullName||"فريق",title:"رسائل الإدارة"});
  teamAdminMessagesUnsubscribe=onSnapshot(collection(db,"adminConversations",currentUser.uid,"messages"),snapshot=>{
    const docs=snapshot.docs.sort((a,b)=>(a.data().createdAt?.seconds||0)-(b.data().createdAt?.seconds||0));
    host.innerHTML="";
    if(!docs.length){host.innerHTML='<div class="empty">لا توجد رسائل بعد. يمكنك إرسال أول رسالة إلى إدارة الملعب.</div>';return;}
    docs.forEach(item=>{
      const d=item.data(),isAdminMessage=d.senderUid!==currentUser.uid;
      const bubble=document.createElement("article");
      bubble.className="team-admin-message"+(isAdminMessage?" from-admin":" from-team");
      const who=document.createElement("strong"),body=document.createElement("div"),time=document.createElement("small");
      who.textContent=d.senderName||(isAdminMessage?"إدارة الملعب":"فريقك");
      body.textContent=d.text||"";
      body.style.whiteSpace="pre-wrap";
      time.textContent=d.createdAt?.toDate?d.createdAt.toDate().toLocaleString("ar-DZ"):"";
      if(isAdminMessage){
        const toggle=document.createElement("button");
        toggle.type="button";
        toggle.className="team-admin-message-toggle";
        toggle.textContent="📩 رسالة من الإدارة — اضغط لفتحها";
        toggle.setAttribute("aria-expanded","false");
        body.hidden=true;
        time.hidden=true;
        toggle.addEventListener("click",()=>{
          const opening=body.hidden;
          body.hidden=!opening;
          time.hidden=!opening;
          toggle.textContent=opening?"✉️ إخفاء رسالة الإدارة":"📩 رسالة من الإدارة — اضغط لفتحها";
          toggle.setAttribute("aria-expanded",String(opening));
        });
        bubble.append(toggle,body,time);
      }else{
        bubble.append(who,body,time);
      }
      host.append(bubble);
    });
    host.scrollTop=host.scrollHeight;
    // Show a prominent banner whenever the latest message is from the stadium admin.
    const banner=$("adminReplyBanner");
    const latest=docs.length?docs[docs.length-1].data():null;
    if(banner){
      const adminHasReplied=!!latest&&latest.senderUid!==currentUser.uid;
      banner.style.display=adminHasReplied?"block":"none";
      banner.onclick=()=>{
        $("teamAdminChatPanel")?.scrollIntoView({behavior:"smooth",block:"start"});
        banner.style.display="none";
      };
    }
  },error=>showMessage("teamAdminMessageStatus","تعذر تحميل رسائل الإدارة: "+error.message,true));
}
$("teamAdminMessageForm").addEventListener("submit",async e=>{
  e.preventDefault();
  if(!currentUser||!profile){showMessage("teamAdminMessageStatus","يرجى الانتظار حتى يكتمل تحميل حساب الفريق.",true);return;}
  const input=$("teamAdminMessageInput"),send=$("teamAdminMessageSend"),value=input.value.trim();
  if(!value)return;
  send.disabled=true;
  try{
    const messagesRef=collection(db,"adminConversations",currentUser.uid,"messages");
    const sentMessage=await addDoc(messagesRef,{
      senderUid:currentUser.uid,senderName:profile.fullName||"فريق",text:value,createdAt:serverTimestamp()
    });
    await createFirstChatPushNotifications("adminDirect",currentUser.uid,currentUser.uid,profile.fullName||"فريق",[OWNER_UID],value,sentMessage.id);
    input.value="";showMessage("teamAdminMessageStatus","تم إرسال رسالتك إلى إدارة الملعب.");
  }catch(error){showMessage("teamAdminMessageStatus","تعذر إرسال الرسالة: "+error.message,true);}
  finally{send.disabled=false;input.focus();}
});

let teamAdminGroupsUnsubscribe=null;
function watchTeamAdminGroups(){
 if(teamAdminGroupsUnsubscribe||!currentUser)return;const host=$("teamAdminGroups");if(!host)return;
 teamAdminGroupsUnsubscribe=onSnapshot(query(collection(db,"adminGroupConversations"),where("participantUids","array-contains",currentUser.uid)),snap=>{host.innerHTML="";if(!snap.docs.length){host.textContent="لا توجد مجموعات مشتركة مع فريقك حالياً.";return;}
 snap.docs.forEach(item=>{const d=item.data(),card=document.createElement("article");card.className="team-admin-message";const name=document.createElement("strong");name.textContent="مجموعة الإدارة: "+(d.participantNames||[]).join("، ");const btn=document.createElement("button");btn.type="button";btn.className="btn btn-outline";btn.textContent="فتح المجموعة";btn.onclick=()=>openTeamAdminGroupChat(item.id,d.participantNames||[],d.participantUids||[]);card.append(name,btn);host.append(card);});},e=>showMessage("teamAdminMessageStatus","تعذر تحميل المجموعات: "+e.message,true));
}
function openTeamAdminGroupChat(id,names,participantUids=[]){
 const overlay=document.createElement("div");overlay.style.cssText="position:fixed;inset:0;z-index:10003;background:#071b13b8;display:flex;align-items:center;justify-content:center;padding:12px";const panel=document.createElement("section");panel.dir="rtl";panel.style.cssText="width:min(620px,100%);height:min(82vh,720px);display:flex;flex-direction:column;background:#fff;border-radius:18px;padding:16px;font-family:Cairo,sans-serif;color:#18352b";
 const head=document.createElement("div");head.style.cssText="display:flex;justify-content:space-between;gap:8px";const title=document.createElement("h2");title.textContent="مجموعة الإدارة: "+names.join("، ");const close=document.createElement("button");close.type="button";close.textContent="إغلاق";close.className="btn btn-outline";head.append(title,close);
 const box=document.createElement("div");box.style.cssText="flex:1;min-height:0;overflow:auto;background:#f4f8f5;border-radius:12px;padding:10px;margin:10px 0;display:flex;flex-direction:column;gap:8px";const form=document.createElement("form");form.style.cssText="display:flex;gap:8px";const input=document.createElement("textarea");input.rows=2;input.maxLength=2000;input.required=true;input.placeholder="اكتب رسالة للمجموعة";input.style.cssText="flex:1;min-width:0;border:1px solid #cad8ce;border-radius:10px;padding:10px;font:14px Cairo";const send=document.createElement("button");send.type="submit";send.textContent="إرسال";send.className="btn btn-primary";form.append(input,send);panel.append(head,box,form);overlay.append(panel);document.body.append(overlay);
 const disposeCalling=attachChatCalling({form,basePath:["adminGroupConversations",id],participantUids:[OWNER_UID,...participantUids],currentName:profile?.fullName||"فريق",title:"مجموعة الإدارة"});
 let stop=null,closed=false;const finish=()=>{if(closed)return;closed=true;stop?.();disposeCalling?.();document.removeEventListener("keydown",key);overlay.remove();};const key=e=>{if(e.key==="Escape")finish();};document.addEventListener("keydown",key);close.onclick=finish;overlay.onclick=e=>{if(e.target===overlay)finish();};
 stop=onSnapshot(collection(db,"adminGroupConversations",id,"messages"),snap=>{box.innerHTML="";snap.docs.sort((x,y)=>(x.data().createdAt?.seconds||0)-(y.data().createdAt?.seconds||0)).forEach(item=>{const d=item.data(),b=document.createElement("article");b.style.cssText="align-self:"+(d.senderUid===currentUser.uid?"flex-start":"flex-end")+";max-width:90%;background:"+(d.senderUid===currentUser.uid?"#e2f3e9":"#fff")+";border:1px solid #dce8df;border-radius:12px;padding:8px";const who=document.createElement("strong"),body=document.createElement("div"),time=document.createElement("small");who.textContent=d.senderName||"مشارك";body.textContent=d.text||"";body.style.whiteSpace="pre-wrap";time.textContent=d.createdAt?.toDate?d.createdAt.toDate().toLocaleString("ar-DZ"):"";b.append(who,body,time);box.append(b);});box.scrollTop=box.scrollHeight;},e=>box.textContent="تعذر تحميل المحادثة: "+e.message);
 form.onsubmit=async e=>{e.preventDefault();const value=input.value.trim();if(!value||!currentUser||!profile)return;send.disabled=true;try{const groupSnap=await getDoc(doc(db,"adminGroupConversations",id));const participants=groupSnap.exists()?(groupSnap.data().participantUids||[]):[];const sentMessage=await addDoc(collection(db,"adminGroupConversations",id,"messages"),{senderUid:currentUser.uid,senderName:profile.fullName||"فريق",text:value,createdAt:serverTimestamp()});await createFirstChatPushNotifications("adminGroup",id,currentUser.uid,profile.fullName||"فريق",[OWNER_UID,...participants],value,sentMessage.id);input.value="";}catch(err){showMessage("teamAdminMessageStatus",err.message,true);}finally{send.disabled=false;}};
}


// Dashboard shortcut buttons expand and collapse their matching sections.
document.querySelectorAll("[data-collapse-target]").forEach(control=>{
  const target=document.getElementById(control.dataset.collapseTarget);
  if(!target)return;
  const toggle=()=>{
    const opening=target.classList.contains("is-collapsed");
    // Accordion behavior: opening one section closes every other section.
    if(opening){
      document.querySelectorAll("[data-collapse-target]").forEach(other=>{
        const otherTarget=document.getElementById(other.dataset.collapseTarget);
        if(!otherTarget||other===control)return;
        otherTarget.classList.add("is-collapsed");
        other.setAttribute("aria-expanded","false");
        const otherHint=other.querySelector("small");
        if(otherHint)otherHint.textContent="اضغط لفتح القسم";
      });
    }
    target.classList.toggle("is-collapsed",!opening);
    control.setAttribute("aria-expanded",String(opening));
    const hint=control.querySelector("small");
    if(hint)hint.textContent=opening?"اضغط مرة أخرى لإخفاء القسم":"اضغط لفتح القسم";
    if(opening)target.scrollIntoView({behavior:"smooth",block:"start"});
  };
  control.addEventListener("click",e=>{e.preventDefault();toggle();});
  control.addEventListener("keydown",e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();toggle();}});
});

const teamDirectUnsubs = new Map();
async function watchTeamDirectory(){
  const list=$("teamDirectoryList"), chats=$("teamDirectChats");
  if(!list||!currentUser)return;
  try{
    const directory=await getDocs(collection(db,"teamDirectory"));
    const teams=directory.docs.filter(x=>x.id!==currentUser.uid).sort((a,b)=>String(a.data().fullName||"").localeCompare(String(b.data().fullName||""),"ar"));
    list.innerHTML="";
    if(!teams.length){list.innerHTML='<div class="empty">لا توجد فرق أخرى مسجلة حالياً.</div>';return;}
    const search=$("teamDirectorySearch"),count=$("teamDirectoryCount");
    const renderTeams=()=>{
      const term=(search?.value||"").trim().toLocaleLowerCase("ar");
      const visible=teams.filter(item=>String(item.data().fullName||"فريق").toLocaleLowerCase("ar").includes(term));
      list.innerHTML="";
      if(count)count.textContent=visible.length+" فريق";
      if(!visible.length){list.innerHTML='<div class="empty">لا توجد نتائج مطابقة لبحثك.</div>';return;}
      visible.forEach(item=>{
        const d=item.data(),teamName=d.fullName||"فريق",card=document.createElement("article");card.className="team-directory-card";
        const avatar=document.createElement("span");avatar.className="team-directory-avatar";avatar.textContent=Array.from(teamName.trim())[0]||"⚽";
        const info=document.createElement("div");info.className="team-directory-info";
        const name=document.createElement("strong");name.textContent=teamName;
        const status=document.createElement("small");status.textContent="فريق مسجل في الملعب";
        info.append(name,status);
        const btn=document.createElement("button");btn.type="button";btn.className="btn btn-primary";btn.textContent="💬 مراسلة";btn.onclick=()=>openTeamDirectChat(item.id,teamName);
        card.append(avatar,info,btn);list.append(card);
      });
    };
    if(search&&!search.dataset.bound){search.dataset.bound="1";search.addEventListener("input",renderTeams);}
    renderTeams();
    const existing=await getDocs(query(collection(db,"teamConversations"),where("participantUids","array-contains",currentUser.uid)));
    chats.innerHTML="";
    existing.docs.filter(x=>!(x.data().hiddenFor||[]).includes(currentUser.uid)).forEach(item=>{
      const d=item.data(),other=(d.participantNames||[])[(d.participantUids||[]).findIndex(uid=>uid!==currentUser.uid)]||"فريق";
      const card=document.createElement("article");card.className="team-direct-chat-row";
      const label=document.createElement("strong");label.textContent="محادثة مع "+other;
      const open=document.createElement("button");open.type="button";open.className="btn btn-outline";open.textContent="فتح";open.onclick=()=>openTeamDirectChat((d.participantUids||[]).find(uid=>uid!==currentUser.uid),other,item.id);
      const del=document.createElement("button");del.type="button";del.className="btn btn-outline";del.textContent="🗑️ حذف من قائمتي";del.onclick=async()=>{if(!confirm("ستختفي المحادثة من قائمتك فقط، وسيحتفظ الفريق الآخر بكل الرسائل. عند مراسلة الفريق مجدداً ستظهر المحادثة نفسها برسائلها السابقة. هل تريد المتابعة؟"))return;del.disabled=true;try{const hidden=[...new Set([...(d.hiddenFor||[]),currentUser.uid])];await updateDoc(doc(db,"teamConversations",item.id),{hiddenFor:hidden,updatedAt:serverTimestamp()});card.remove();}catch(e){del.disabled=false;alert("تعذر إخفاء المحادثة من قائمتك: "+e.message);}};
      card.append(label,open,del);chats.append(card);
    });
  }catch(e){list.textContent="تعذر تحميل قائمة الفرق: "+e.message;}
}
async function openTeamDirectChat(otherUid,otherName,preferredConversationId=null){
  if(!otherUid||!currentUser||!profile)return;
  const pair=[currentUser.uid,otherUid].sort();
  let id=preferredConversationId||null;
  let conversationRef=id?doc(db,"teamConversations",id):null;
  try{
    if(!id){
      // Reuse the one existing conversation for this pair, even if this user hid it.
      // Contacting the team again restores that same conversation and its history.
      const candidates=await getDocs(query(collection(db,"teamConversations"),where("participantUids","array-contains",currentUser.uid)));
      const existingPair=candidates.docs.filter(item=>{
        const data=item.data();
        return (data.participantUids||[]).includes(otherUid);
      }).sort((x,y)=>(y.data().updatedAt?.seconds||0)-(x.data().updatedAt?.seconds||0))[0];
      if(existingPair){id=existingPair.id;conversationRef=existingPair.ref;}
    }
    if(!id){
      conversationRef=doc(collection(db,"teamConversations"));id=conversationRef.id;
      await setDoc(conversationRef,{participantUids:pair,participantNames:pair.map(uid=>uid===currentUser.uid?(profile.fullName||"فريق"):otherName),hiddenFor:[],createdAt:serverTimestamp(),updatedAt:serverTimestamp()});
    }else{
      const existing=await getDoc(conversationRef);
      if(!existing.exists())throw new Error("المحادثة غير موجودة.");
      const hiddenFor=existing.data().hiddenFor||[];
      if(hiddenFor.includes(currentUser.uid)){
        await updateDoc(conversationRef,{hiddenFor:hiddenFor.filter(uid=>uid!==currentUser.uid),updatedAt:serverTimestamp()});
      }
    }
  }catch(e){alert("تعذر فتح المحادثة: "+e.message);return;}
  const overlay=document.createElement("div");overlay.style.cssText="position:fixed;inset:0;z-index:10020;background:#071b13b8;display:flex;align-items:center;justify-content:center;padding:12px";
  const panel=document.createElement("section");panel.dir="rtl";panel.style.cssText="width:min(640px,100%);height:min(82vh,720px);display:flex;flex-direction:column;background:#fff;border-radius:18px;padding:16px;font-family:Cairo,sans-serif;color:#18352b";
  const head=document.createElement("div");head.style.cssText="display:flex;justify-content:space-between;align-items:center;gap:8px";
  const title=document.createElement("h2");title.textContent="محادثة مع "+otherName;
  const close=document.createElement("button");close.type="button";close.className="btn btn-outline";close.textContent="إغلاق";head.append(title,close);
  const messages=document.createElement("div");messages.style.cssText="flex:1;min-height:0;overflow:auto;background:#f4f8f5;border-radius:12px;padding:10px;margin:10px 0;display:flex;flex-direction:column;gap:8px";
  const form=document.createElement("form");form.style.cssText="display:flex;gap:8px;align-items:stretch";
  const input=document.createElement("textarea");input.rows=2;input.maxLength=2000;input.required=true;input.placeholder="اكتب رسالتك إلى "+otherName;input.style.cssText="flex:1;min-width:0;border:1px solid #cad8ce;border-radius:10px;padding:10px;font:14px Cairo";
  const send=document.createElement("button");send.type="submit";send.className="btn btn-primary";send.textContent="إرسال";form.append(input,send);
  panel.append(head,messages,form);overlay.append(panel);document.body.append(overlay);
  const disposeCalling=attachChatCalling({form,basePath:["teamConversations",id],participantUids:pair,currentName:profile.fullName||"فريق",title:"محادثة مع "+otherName});
  let stop=null,closed=false;
  const finish=()=>{if(closed)return;closed=true;stop?.();disposeCalling?.();overlay.remove();};
  close.onclick=finish;overlay.onclick=e=>{if(e.target===overlay)finish();};
  stop=onSnapshot(collection(db,"teamConversations",id,"messages"),snap=>{
    messages.innerHTML="";
    snap.docs.sort((a,b)=>(a.data().createdAt?.seconds||0)-(b.data().createdAt?.seconds||0)).forEach(item=>{
      const d=item.data(),bubble=document.createElement("article");bubble.style.cssText="align-self:"+(d.senderUid===currentUser.uid?"flex-start":"flex-end")+";max-width:90%;background:"+(d.senderUid===currentUser.uid?"#e2f3e9":"#fff")+";border:1px solid #dce8df;border-radius:12px;padding:8px 11px";
      const who=document.createElement("strong"),body=document.createElement("div"),time=document.createElement("small");who.textContent=d.senderName||"فريق";body.textContent=d.text||"";body.style.whiteSpace="pre-wrap";time.textContent=d.createdAt?.toDate?d.createdAt.toDate().toLocaleString("ar-DZ"):"";bubble.append(who,body,time);messages.append(bubble);
    });messages.scrollTop=messages.scrollHeight;
  },e=>messages.textContent="تعذر تحميل الرسائل: "+e.message);
  form.onsubmit=async e=>{e.preventDefault();const value=input.value.trim();if(!value)return;send.disabled=true;try{await updateDoc(conversationRef,{updatedAt:serverTimestamp()});const sentMessage=await addDoc(collection(db,"teamConversations",id,"messages"),{senderUid:currentUser.uid,senderName:profile.fullName||"فريق",text:value,createdAt:serverTimestamp()});await createFirstChatPushNotifications("teamDirect",id,currentUser.uid,profile.fullName||"فريق",[otherUid],value,sentMessage.id);input.value="";}catch(err){alert("تعذر إرسال الرسالة: "+err.message);}finally{send.disabled=false;input.focus();}};
}

function openChallengeChat(challengeId, challengeTitle, senderName, participantUids=[]){
  const overlay=document.createElement("div");
  overlay.style.cssText="position:fixed;inset:0;z-index:10000;background:#071b13b8;display:flex;align-items:center;justify-content:center;padding:12px";
  const panel=document.createElement("section");panel.dir="rtl";panel.style.cssText="width:min(620px,100%);height:min(82vh,720px);display:flex;flex-direction:column;background:#fff;border-radius:18px;padding:16px;box-shadow:0 20px 60px #0005;font-family:Cairo,sans-serif;color:#18352b";
  const head=document.createElement("div");head.style.cssText="display:flex;align-items:center;justify-content:space-between;gap:10px;border-bottom:1px solid #e3ece6;padding-bottom:10px";
  const heading=document.createElement("h2");heading.textContent="محادثة التحدي";heading.style.cssText="font-size:18px;margin:0";
  const close=document.createElement("button");close.type="button";close.textContent="إغلاق";close.style.cssText="border:0;border-radius:9px;padding:8px 12px;background:#edf3ef;color:#18352b;font:700 12px Cairo,sans-serif";
  head.append(heading,close);
  const subtitle=document.createElement("p");subtitle.textContent=challengeTitle+" — المحادثة خاصة بالفريقين وإدارة الملعب";subtitle.style.cssText="font-size:12px;color:#64756b;margin:8px 0";
  const messages=document.createElement("div");messages.style.cssText="flex:1;min-height:0;overflow:auto;background:#f4f8f5;border-radius:12px;padding:10px;display:flex;flex-direction:column;gap:8px";
  const form=document.createElement("form");form.style.cssText="display:flex;gap:8px;margin-top:10px;align-items:stretch";
  const input=document.createElement("textarea");input.rows=2;input.maxLength=1000;input.placeholder="اكتب رسالتك...";input.required=true;input.style.cssText="flex:1;min-width:0;resize:vertical;border:1px solid #cad8ce;border-radius:10px;padding:10px;font:14px/1.7 Cairo,sans-serif";
  const send=document.createElement("button");send.type="submit";send.textContent="إرسال";send.style.cssText="border:0;border-radius:10px;padding:10px 16px;background:#116149;color:#fff;font:800 13px Cairo,sans-serif";
  form.append(input,send);panel.append(head,subtitle,messages,form);overlay.append(panel);document.body.append(overlay);
  const disposeCalling=attachChatCalling({form,basePath:["challenges",challengeId],participantUids:[OWNER_UID,...participantUids],currentName:senderName||profile?.fullName||"فريق",title:challengeTitle});
  let unsubscribe=null,closed=false;
  const finish=()=>{if(closed)return;closed=true;unsubscribe?.();disposeCalling?.();document.removeEventListener("keydown",onKey);overlay.remove();};
  const onKey=e=>{if(e.key==="Escape")finish();};
  close.addEventListener("click",finish);overlay.addEventListener("click",e=>{if(e.target===overlay)finish();});document.addEventListener("keydown",onKey);
  unsubscribe=onSnapshot(collection(db,"challenges",challengeId,"messages"),snap=>{
    const docs=snap.docs.sort((a,b)=>(a.data().createdAt?.seconds||0)-(b.data().createdAt?.seconds||0));
    messages.innerHTML="";
    if(!docs.length){const empty=document.createElement("p");empty.textContent="لا توجد رسائل بعد. ابدأوا التنسيق هنا.";empty.style.cssText="text-align:center;color:#718078;font-size:13px;margin:auto";messages.append(empty);}
    docs.forEach(item=>{const d=item.data();const bubble=document.createElement("article");bubble.style.cssText="max-width:88%;align-self:"+(d.senderUid===currentUser.uid?"flex-start":"flex-end")+";background:"+(d.senderUid===currentUser.uid?"#e2f3e9":"#fff")+";border:1px solid #dce8df;border-radius:12px;padding:8px 11px";
      const who=document.createElement("strong");who.textContent=d.senderName||"مشارك";who.style.cssText="display:block;font-size:11px;color:#27704f;margin-bottom:3px";
      const body=document.createElement("div");body.textContent=d.text||"";body.style.cssText="white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px;line-height:1.7";
      const time=document.createElement("small");time.textContent=d.createdAt?.toDate?d.createdAt.toDate().toLocaleString("ar-DZ"):"";time.style.cssText="display:block;color:#87948b;font-size:10px;margin-top:4px";
      bubble.append(who,body,time);messages.append(bubble);
    });
    messages.scrollTop=messages.scrollHeight;
  },error=>{messages.innerHTML="";const msg=document.createElement("p");msg.textContent="تعذر تحميل المحادثة: "+error.message;messages.append(msg);});
  form.addEventListener("submit",async e=>{e.preventDefault();const value=input.value.trim();if(!value)return;send.disabled=true;try{const challengeSnap=await getDoc(doc(db,"challenges",challengeId));const challenge=challengeSnap.exists()?challengeSnap.data():{};const otherUid=challenge.teamUid===currentUser.uid?challenge.acceptedByUid:challenge.teamUid;const sentMessage=await addDoc(collection(db,"challenges",challengeId,"messages"),{senderUid:currentUser.uid,senderName,text:value,createdAt:serverTimestamp()});await createFirstChatPushNotifications("challenge",challengeId,currentUser.uid,senderName,[OWNER_UID,otherUid],value,sentMessage.id);}catch(error){alert("تعذر إرسال الرسالة: "+error.message);}finally{send.disabled=false;input.focus();}});
}
function challengeCard(item, own=false) {
  const d=item.data(),interested=d.acceptedTeams&&typeof d.acceptedTeams==="object"?d.acceptedTeams:{};
  const accepted=d.status==="accepted";
  const card=document.createElement("article");card.className="challenge-card";
  const title=document.createElement("h3");title.textContent=d.teamName||"فريق";
  const tag=document.createElement("span");tag.className="tag";tag.textContent=accepted?"تم الاتفاق النهائي":"تحدٍ مفتوح";
  const meta=document.createElement("div");meta.className="meta";meta.textContent="📅 "+d.day+"   •   🕒 "+d.time;
  const note=document.createElement("p");note.textContent=d.note||"لا توجد ملاحظة.";card.append(tag,title,meta,note);
  const actions=document.createElement("div");actions.className="card-actions";
  if(accepted){
    const line=document.createElement("p");line.textContent="الفريق الذي تم اختياره: "+(d.acceptedByName||"فريق مشارك");card.append(line);
    if(currentUser&&(currentUser.uid===d.teamUid||currentUser.uid===d.acceptedByUid)){
      const chat=document.createElement("button");chat.type="button";chat.className="btn btn-primary";chat.textContent="💬 فتح محادثة التحدي";
      chat.onclick=()=>openChallengeChat(item.id,(d.teamName||"فريق")+" × "+(d.acceptedByName||"فريق مشارك"),profile.fullName||"الفريق",[d.teamUid,d.acceptedByUid]);actions.append(chat);
    }
  }else if(d.teamUid===currentUser.uid){
    const entries=Object.entries(interested),heading=document.createElement("strong");heading.textContent="الفرق المهتمة ("+entries.length+")";heading.style.cssText="display:block;margin:12px 0 8px;color:#183b2c";card.append(heading);
    if(!entries.length){const empty=document.createElement("p");empty.className="empty";empty.textContent="لم تسجل أي فرق اهتمامها بهذا التحدي بعد.";card.append(empty);}
    entries.sort((a,b)=>(a[1]?.name||"").localeCompare(b[1]?.name||"","ar")).forEach(([uid,entry])=>{
      const row=document.createElement("div");row.className="challenge-interest-row";row.style.cssText="display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:9px 10px;margin:7px 0;border:1px solid #dce8df;border-radius:12px;background:#f8fbf9";
      const name=document.createElement("strong");name.textContent=entry?.name||"فريق مشارك";name.style.cssText="flex:1;min-width:110px";
      const chat=document.createElement("button");chat.type="button";chat.className="btn btn-outline";chat.textContent="💬 مراسلة";chat.onclick=()=>openTeamDirectChat(uid,entry?.name||"فريق");
      const choose=document.createElement("button");choose.type="button";choose.className="btn";choose.textContent="✓ قبول هذا الفريق";choose.style.cssText="background:#16834a;color:#fff;border:0;border-radius:9px;padding:9px 13px;font-weight:800";
      choose.onclick=async()=>{
        if(!confirm("هل تريد اختيار "+(entry?.name||"هذا الفريق")+" والاتفاق معه نهائياً؟ سيختفي التحدي من الصفحة الرئيسية."))return;
        choose.disabled=true;
        try{
          const ref=doc(db,"challenges",item.id),latest=await getDoc(ref);
          if(!latest.exists()||latest.data().status!=="open")throw new Error("تم حسم هذا التحدي بالفعل.");
          const latestInterested=latest.data().acceptedTeams||{};
          if(!latestInterested[uid])throw new Error("لم يعد هذا الفريق ضمن الفرق المهتمة.");
          await updateDoc(ref,{status:"accepted",acceptedByUid:uid,acceptedByName:latestInterested[uid].name||entry?.name||"فريق",acceptedAt:serverTimestamp()});
          await addDoc(collection(db,"notifications"),{userUid:OWNER_UID,title:"تم الاتفاق على تحدٍ",body:(profile.fullName||"فريق")+" اختار "+(latestInterested[uid].name||entry?.name||"فريق")+" يوم "+(d.day||"")+" على الساعة "+(d.time||""),type:"challenge_accepted",bookingId:"",read:false,createdAt:serverTimestamp()});
          showMessage("pageMessage","تم اختيار الفريق والاتفاق نهائياً. أصبح التحدي مغلقاً.");await loadChallenges();
        }catch(error){choose.disabled=false;showMessage("pageMessage","تعذر اعتماد الفريق: "+error.message,true);}
      };
      row.append(name,chat,choose);card.append(row);
    });
  }else if(!own&&d.teamUid!==currentUser.uid){
    const already=Object.prototype.hasOwnProperty.call(interested,currentUser.uid);
    const btn=document.createElement("button");btn.type="button";btn.className="btn "+(already?"btn-outline":"btn-primary");btn.textContent=already?"✓ تم تسجيل اهتمامك":"أنا مهتم بهذا التحدي";btn.disabled=already;
    btn.onclick=async()=>{
      btn.disabled=true;
      try{
        const ref=doc(db,"challenges",item.id),latest=await getDoc(ref);
        if(!latest.exists()||latest.data().status!=="open")throw new Error("لم يعد التحدي متاحاً.");
        const acceptedTeams=latest.data().acceptedTeams||{};
        if(acceptedTeams[currentUser.uid]){btn.textContent="✓ تم تسجيل اهتمامك";return;}
        await updateDoc(ref,{acceptedTeams:{...acceptedTeams,[currentUser.uid]:{name:profile.fullName||"فريق"}}});
        btn.textContent="✓ تم تسجيل اهتمامك";showMessage("pageMessage","تم تسجيل اهتمام فريقك. سيبقى التحدي مفتوحاً حتى يختار صاحبه فريقاً.");await loadChallenges();
      }catch(error){btn.disabled=false;showMessage("pageMessage","تعذر تسجيل الاهتمام: "+error.message,true);}
    };actions.append(btn);
  }
  if(own&&d.teamUid===currentUser.uid){
    const del=document.createElement("button");del.className="btn btn-outline";del.textContent="حذف التحدي";
    del.onclick=async()=>{if(!confirm("هل تريد حذف هذا التحدي؟"))return;try{await deleteDoc(doc(db,"challenges",item.id));await loadChallenges();}catch(e){showMessage("pageMessage","تعذر حذف التحدي: "+e.message,true);}};
    actions.append(del);
  }
  if(actions.childElementCount)card.append(actions);
  return card;
}
function renderTeamMatches(items){
  const host=$("teamMatchResults");
  const teamName=String(profile?.fullName||"").trim();
  const ordered=[...items].sort((a,b)=>{
    const da=a.data(),db=b.data();
    return String(db.date||"").localeCompare(String(da.date||"")) ||
      ((db.createdAt?.seconds||0)-(da.createdAt?.seconds||0));
  });
  const totals=ordered.reduce((sum,item)=>{
    const d=item.data();
    const isHome=String(d.team1||"").trim()===teamName;
    sum.scored+=Number(isHome?d.score1:d.score2)||0;
    sum.conceded+=Number(isHome?d.score2:d.score1)||0;
    return sum;
  },{scored:0,conceded:0});
  $("teamMatchesPlayed").textContent=ordered.length;
  $("teamGoalsScored").textContent=totals.scored;
  $("teamGoalsConceded").textContent=totals.conceded;
  host.innerHTML="";
  if(!ordered.length){host.innerHTML='<div class="empty">لا توجد نتائج منشورة لمقابلات فريقك حتى الآن.</div>';return;}
  ordered.forEach(item=>{
    const d=item.data();
    const card=document.createElement("article");card.className="team-match-card";
    const head=document.createElement("div");head.className="team-match-head";
    const date=document.createElement("time");date.textContent=[d.date,d.time].filter(Boolean).join(" • ");
    const status=document.createElement("span");status.className="tag";status.textContent="مباراة مكتملة";
    head.append(date,status);
    const score=document.createElement("div");score.className="team-match-score";
    const home=document.createElement("span");home.textContent=d.team1||"الفريق الأول";
    const result=document.createElement("b");result.textContent=String(d.score1??"—")+" - "+String(d.score2??"—");
    const away=document.createElement("span");away.textContent=d.team2||"الفريق الثاني";
    score.append(home,result,away);
    card.append(head,score);host.append(card);
  });
}
function loadTeamMatches(){
  if(!ready||!currentUser||!profile?.fullName)return;
  teamResultsUnsubscribers.forEach(unsubscribe=>unsubscribe());
  teamResultsUnsubscribers=[];
  const teamName=String(profile.fullName).trim();
  const matchesById=new Map();
  const sync=()=>{
    renderTeamMatches([...matchesById.values()]);
  };
  const handleError=e=>showMessage("pageMessage","تعذر مزامنة نتائج مقابلات فريقك: "+e.message,true);
  const homeQuery=query(collection(db,"results"),where("team1","==",teamName));
  const awayQuery=query(collection(db,"results"),where("team2","==",teamName));
  teamResultsUnsubscribers.push(onSnapshot(homeQuery,snap=>{
    snap.docChanges().forEach(change=>{
      if(change.type==="removed")matchesById.delete(change.doc.id);
      else matchesById.set(change.doc.id,change.doc);
    });
    sync();
  },handleError));
  teamResultsUnsubscribers.push(onSnapshot(awayQuery,snap=>{
    snap.docChanges().forEach(change=>{
      if(change.type==="removed")matchesById.delete(change.doc.id);
      else matchesById.set(change.doc.id,change.doc);
    });
    sync();
  },handleError));
}
function renderList(id,items,own=false){
  const host=$(id);host.innerHTML="";
  if(!items.length){host.innerHTML='<div class="empty">لا توجد تحديات لعرضها حالياً.</div>';return;}
  items.forEach(item=>host.append(challengeCard(item,own)));
}
async function loadChallenges(){
  if(!ready)return;
  try{
    const [openSnap,ownSnap,acceptedSnap]=await Promise.all([
      getDocs(query(collection(db,"challenges"),where("status","==","open"))),
      getDocs(query(collection(db,"challenges"),where("teamUid","==",currentUser.uid))),
      getDocs(query(collection(db,"challenges"),where("acceptedByUid","==",currentUser.uid)))
    ]);
    const openItems=openSnap.docs;
    const ownItems=[...ownSnap.docs,...acceptedSnap.docs.filter(d=>!ownSnap.docs.some(o=>o.id===d.id))];
    renderList("openChallenges",openItems,false);
    renderList("myChallenges",ownItems,true);
    $("myChallengeCount").textContent=ownItems.length;
    $("openChallengeCount").textContent=openItems.length;
    $("acceptedCount").textContent=acceptedSnap.size;
  }catch(e){showMessage("pageMessage","تعذر تحميل التحديات: "+e.message,true);}
}
$("challengeForm").addEventListener("submit",async e=>{
  e.preventDefault();
  const btn=$("publishBtn");
  if(!ready || !currentUser || !profile){
    showMessage("challengeMessage","يرجى الانتظار حتى يكتمل تحميل بيانات الفريق، ثم حاول مجدداً.",true);
    return;
  }
  const day=$("challengeDay").value;
  const time=$("challengeTime").value;
  if(!day || !time){
    showMessage("challengeMessage","يرجى اختيار اليوم والساعة أولاً.",true);
    return;
  }
  btn.disabled=true;
  btn.textContent="جارٍ نشر التحدي...";
  showMessage("challengeMessage","جارٍ إرسال التحدي...",false);
  try{
    const challengeRef = await addDoc(collection(db,"challenges"),{
      teamUid:currentUser.uid,
      teamName:profile.fullName || "فريق",
      day,
      time,
      note:$("challengeNote").value.trim(),
      status:"open",
      acceptedTeams:{},
      createdAt:serverTimestamp()
    });
    try {
      await triggerMatikoNotification("challenge_published", { challengeId: challengeRef.id });
    } catch (pushError) {
      console.error("Challenge published, but notifications could not be queued:", pushError);
    }
    e.target.reset();
    showMessage("challengeMessage","تم نشر التحدي بنجاح، وأصبح ظاهراً للفرق الأخرى.",false);
    await loadChallenges();
  }catch(err){
    console.error("Challenge publishing failed:",err);
    showMessage("challengeMessage","تعذر نشر التحدي: "+(err.message || "خطأ غير معروف"),true);
  }finally{
    btn.disabled=false;
    btn.textContent="＋ نشر تحدي";
  }
});
$("refreshBtn").addEventListener("click",loadChallenges);
$("logoutBtn").addEventListener("click",async()=>{await signOut(auth);location.href="index.html";});
async function openIncomingCallFromNotification(){
  const params=new URLSearchParams(location.search);
  if(!params.get("incomingCall"))return;
  const collectionName=params.get("chatCollection"),chatId=params.get("chatId");
  if(!chatId)return;
  try{
    if(collectionName==="teamConversations"){
      const snap=await getDoc(doc(db,"teamConversations",chatId));
      if(!snap.exists())return;
      const data=snap.data(),uids=data.participantUids||[];
      const otherUid=uids.find(uid=>uid!==currentUser.uid);
      const otherName=(data.participantNames||[])[uids.indexOf(otherUid)]||"الفريق الآخر";
      if(otherUid)await openTeamDirectChat(otherUid,otherName);
    }else if(collectionName==="adminGroupConversations"){
      const snap=await getDoc(doc(db,collectionName,chatId));
      if(snap.exists()){const d=snap.data();openTeamAdminGroupChat(chatId,d.participantNames||[],d.participantUids||[]);}
    }else if(collectionName==="challenges"){
      const snap=await getDoc(doc(db,"challenges",chatId));
      if(snap.exists()){const d=snap.data();openChallengeChat(chatId,d.teamName||"تحدي",d.teamName||"فريق", [d.teamUid,d.acceptedByUid].filter(Boolean));}
    }else if(collectionName==="adminConversations"&&chatId===currentUser.uid){
      watchTeamAdminMessages();
    }
  }catch(error){console.warn("Could not open incoming-call conversation from notification:",error);}
}
onAuthStateChanged(auth,async user=>{
  if(!user){location.href="index.html";return;}
  if(user.uid===OWNER_UID&&user.email?.toLowerCase()===OWNER_EMAIL){location.href="admin.html";return;}
  currentUser=user;
  try{
    const snap=await getDoc(doc(db,"users",user.uid));
    if(!snap.exists()||snap.data().role!=="team"){await signOut(auth);location.href="index.html";return;}
    profile=snap.data();ready=true;
    stopGlobalIncomingCalls?.();
    stopGlobalIncomingCalls = attachGlobalIncomingCallListener({ user, currentName: profile.fullName || "فريق" });
    $("teamName").textContent=profile.fullName||"فريقي";
    $("teamEmail").textContent=user.email||"";
    // Directory publishing must never block the rest of the team dashboard.
    watchTeamDirectory();
    try{
      await setDoc(doc(db,"teamDirectory",user.uid),{fullName:profile.fullName||"فريق",updatedAt:serverTimestamp()},{merge:true});
      await loadTeamProfileExtras();
    }catch(directoryError){
      console.error("Team directory publishing failed:",directoryError);
      showMessage("pageMessage","تم الدخول، لكن تعذر تحديث ظهور فريقك في قائمة المراسلة. يجب نشر قواعد Firestore الجديدة.",true);
    }
    watchTeamNotifications();
    watchTeamAdminMessages();
    watchTeamAdminGroups();
    await prepareTeamPushNotifications();
    await refreshTeamPushButton();
    $("teamName").textContent=profile.fullName||"فريقي";
    $("teamEmail").textContent=user.email||"";
    showMessage("pageMessage","تم تسجيل الدخول بنجاح.");
    await Promise.all([loadChallenges(),loadTeamMatches()]);
    await openIncomingCallFromNotification();
  }catch(e){showMessage("pageMessage","تعذر تحميل ملف الفريق: "+e.message,true);}
});