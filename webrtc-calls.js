import { auth, db } from "./firebase.js";
import { triggerMatikoNotification } from "./push-trigger.js";
import {
  collection, collectionGroup, doc, setDoc, updateDoc, addDoc, onSnapshot, query, where, serverTimestamp, runTransaction
} from "https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js";

const ICE_CONFIG = {
  iceServers: [
    { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }
  ]
};

const TURN_CREDENTIALS_URL = "https://matiko-stadium-push-trigger.la3raba-9adri.workers.dev/turn-credentials";

async function getCallIceConfig() {
  const user = auth.currentUser;
  if (!user) throw new Error("يجب تسجيل الدخول قبل بدء المكالمة.");
  const idToken = await user.getIdToken();
  const response = await fetch(TURN_CREDENTIALS_URL, {
    method: "POST",
    headers: {
      "Authorization": "Bearer " + idToken,
      "Content-Type": "application/json"
    },
    body: "{}"
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    throw new Error(detail.error || "تعذر تجهيز خوادم الاتصال.");
  }
  const data = await response.json();
  if (!Array.isArray(data.iceServers) || !data.iceServers.length) {
    throw new Error("لم تصل بيانات خوادم الاتصال.");
  }
  return { iceServers: data.iceServers };
}

const activeChats = new Set();


const globalIncomingCards = new Set();
let ringtoneContext = null;
let ringtoneTimer = null;
const ringingCallIds = new Set();

function primeRingtoneAudio() {
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    if (!ringtoneContext) ringtoneContext = new AudioContextClass();
    if (ringtoneContext.state === "suspended") ringtoneContext.resume().catch(() => {});
  } catch (error) {
    console.warn("Call ringtone audio is unavailable:", error);
  }
}

if (typeof document !== "undefined") {
  document.addEventListener("pointerdown", primeRingtoneAudio, { once: true, capture: true });
  document.addEventListener("keydown", primeRingtoneAudio, { once: true, capture: true });
}

function playRingtoneBurst() {
  if (!ringingCallIds.size) return;
  primeRingtoneAudio();
  if (!ringtoneContext || ringtoneContext.state !== "running") return;
  const start = ringtoneContext.currentTime + 0.03;
  // Three clear double-tone pulses: ring-ring-ring, followed by a short pause.
  [0, 0.43, 0.86].forEach(offset => {
    [440, 480].forEach(frequency => {
      const oscillator = ringtoneContext.createOscillator();
      const gain = ringtoneContext.createGain();
      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(frequency, start + offset);
      gain.gain.setValueAtTime(0.0001, start + offset);
      gain.gain.linearRampToValueAtTime(0.12, start + offset + 0.025);
      gain.gain.setValueAtTime(0.12, start + offset + 0.19);
      gain.gain.linearRampToValueAtTime(0.0001, start + offset + 0.24);
      oscillator.connect(gain);
      gain.connect(ringtoneContext.destination);
      oscillator.start(start + offset);
      oscillator.stop(start + offset + 0.25);
    });
  });
}

function startIncomingRingtone(callId) {
  ringingCallIds.add(callId);
  primeRingtoneAudio();
  if (!ringtoneTimer) {
    playRingtoneBurst();
    ringtoneTimer = setInterval(playRingtoneBurst, 2900);
  }
}

function stopIncomingRingtone(callId) {
  ringingCallIds.delete(callId);
  if (!ringingCallIds.size && ringtoneTimer) {
    clearInterval(ringtoneTimer);
    ringtoneTimer = null;
  }
}

export function attachChatCalling({ form, basePath, participantUids = [], currentName = "مشارك", title = "محادثة", incomingOnly = false }) {
  const user = auth.currentUser;
  if ((!form && !incomingOnly) || !user?.uid || !Array.isArray(basePath) || !basePath.length) return;
  const chatKey = basePath.join("/");
  const instanceKey = chatKey + ":" + user.uid;
  const activeKey = instanceKey + (incomingOnly ? ":incoming" : "");
  if (activeChats.has(activeKey)) return;
  activeChats.add(activeKey);

  const members = [...new Set([user.uid, ...participantUids].filter(Boolean))];
  const callsRef = collection(db, ...basePath, "calls");
  const bar = document.createElement("div");
  bar.className = "matiko-call-bar";
  bar.dir = "rtl";
  bar.style.cssText = "display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:9px;padding:9px;background:#edf6ef;border:1px solid #d7e9dc;border-radius:12px;font:700 12px Cairo,sans-serif";
  const callButton = document.createElement("button");
  callButton.type = "button";
  callButton.textContent = "📞";
  callButton.title = "اتصال صوتي أو فيديو";
  callButton.setAttribute("aria-label", "اتصال صوتي أو فيديو");
  callButton.style.cssText = "border:0;border-radius:9px;padding:9px 16px;background:#116149;color:white;font:800 12px Cairo,sans-serif;cursor:pointer";
  const audioButton = document.createElement("button");
  audioButton.type = "button";
  audioButton.textContent = "📞 صوت فقط";
  const videoButton = document.createElement("button");
  videoButton.type = "button";
  videoButton.textContent = "📹 صوت + فيديو";
  const choiceBox = document.createElement("div");
  choiceBox.style.cssText = "display:none;align-items:center;gap:7px;flex-wrap:wrap";
  choiceBox.append(audioButton, videoButton);
  const status = document.createElement("span");
  status.textContent = "المكالمات عبر الإنترنت";
  status.style.cssText = "color:#527060;font-weight:600";
  bar.append(callButton, choiceBox, status);
  callButton.onclick = () => {
    choiceBox.style.display = choiceBox.style.display === "flex" ? "none" : "flex";
  };
  if (!incomingOnly) form.append(bar);

  let currentCall = null;
  let currentPeer = null;
  let localStream = null;
  let remoteStream = null;
  let callDocStop = null;
  let candidateStop = null;
  let incomingStop = null;
  let remoteCandidateQueue = [];
  let callWindow = null;
  let handlingIncoming = false;
  let callConnectedAt = null;
  let callDurationTimer = null;
  let activeMediaType = null;
  let activeFacingMode = "user";
  const incomingCards = new Map();

  function setStatus(value, error = false) {
    status.textContent = value;
    status.style.color = error ? "#a34d43" : "#527060";
  }

  function makeCallWindow(mediaType, remoteName) {
    callWindow?.remove();
    const overlay = document.createElement("div");
    overlay.className = "matiko-call-overlay";
    overlay.dir = "rtl";
    overlay.style.cssText = "position:fixed;inset:0;z-index:10050;background:#071b13e8;display:flex;align-items:center;justify-content:center;padding:14px;font-family:Cairo,sans-serif";
    const panel = document.createElement("section");
    panel.className = "matiko-call-panel";
    panel.style.cssText = "width:min(680px,100%);max-height:94vh;overflow:auto;background:#fff;border-radius:18px;padding:16px;color:#18352b;display:flex;flex-direction:column;gap:10px";
    const heading = document.createElement("h2");
    heading.textContent = (mediaType === "video" ? "📹 مكالمة فيديو" : "📞 مكالمة صوتية") + " — " + (remoteName || title);
    heading.style.cssText = "font-size:17px;margin:0";
    const state = document.createElement("p");
    state.className = "matiko-call-state";
    state.textContent = "جارٍ الاتصال...";
    state.style.cssText = "margin:0;color:#64756b;font-size:12px";
    const timeInfo = document.createElement("p");
    timeInfo.className = "matiko-call-time";
    timeInfo.textContent = "سيظهر وقت المكالمة عند الاتصال";
    timeInfo.style.cssText = "margin:0;color:#176b4a;font-size:13px;font-weight:800;font-variant-numeric:tabular-nums";
    const videos = document.createElement("div");
    videos.className = "matiko-call-video-grid";
    videos.style.cssText = "display:" + (mediaType === "video" ? "grid" : "none") + ";grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:8px";
    const remoteVideo = document.createElement("video");
    remoteVideo.className = "matiko-call-video matiko-call-remote-video";
    remoteVideo.autoplay = true;
    remoteVideo.playsInline = true;
    remoteVideo.style.cssText = "width:100%;max-height:48vh;min-height:180px;object-fit:cover;background:#10251c;border-radius:12px";
    const localVideo = document.createElement("video");
    localVideo.className = "matiko-call-video matiko-call-local-video";
    localVideo.autoplay = true;
    localVideo.muted = true;
    localVideo.playsInline = true;
    localVideo.style.cssText = "width:100%;max-height:30vh;min-height:120px;object-fit:cover;background:#10251c;border-radius:12px";
    videos.append(remoteVideo, localVideo);
    const remoteAudio = document.createElement("audio");
    remoteAudio.autoplay = true;
    remoteAudio.playsInline = true;
    remoteAudio.setAttribute("aria-label", "صوت المشارك الآخر");
    const playbackButton = document.createElement("button");
    playbackButton.type = "button";
    playbackButton.textContent = "🔊 تفعيل الصوت والصورة";
    playbackButton.style.cssText = "display:none;align-self:center;justify-content:center;border:0;border-radius:10px;padding:11px 16px;background:#176b4a;color:#fff;font:800 13px Cairo,sans-serif;cursor:pointer";
    playbackButton.onclick = () => playRemoteMedia();
    const cameraSwitch = document.createElement("button");
    cameraSwitch.className = "matiko-call-switch";
    cameraSwitch.type = "button";
    cameraSwitch.textContent = "🔄 تبديل الكاميرا";
    cameraSwitch.style.cssText = "display:" + (mediaType === "video" ? "inline-flex" : "none") + ";align-self:center;justify-content:center;border:1px solid #cbded2;border-radius:10px;padding:10px 14px;background:#e7f0eb;color:#14543c;font:800 12px Cairo,sans-serif;cursor:pointer";
    const hangup = document.createElement("button");
    hangup.className = "matiko-call-hangup";
    hangup.type = "button";
    hangup.textContent = "إنهاء المكالمة";
    hangup.style.cssText = "border:0;border-radius:10px;padding:11px 16px;background:#a83232;color:#fff;font:800 13px Cairo,sans-serif;cursor:pointer";
    panel.append(heading, state, timeInfo, videos, remoteAudio, playbackButton, cameraSwitch, hangup);
    overlay.append(panel);
    document.body.append(overlay);
    callWindow = overlay;
    hangup.onclick = () => endCall(true);
    return {
      state,
      timeInfo,
      remoteVideo,
      localVideo,
      remoteAudio,
      playbackButton,
      cameraSwitch,
      close: () => { overlay.remove(); if (callWindow === overlay) callWindow = null; }
    };
  }

  let mediaUi = null;
  let remoteVideoStream = null;

  async function playRemoteMedia() {
    if (!mediaUi) return;
    const attempts = [];
    if (activeMediaType === "video") {
      if (mediaUi.remoteVideo && mediaUi.remoteVideo.srcObject) {
        attempts.push(mediaUi.remoteVideo.play());
      }
      if (mediaUi.remoteAudio && mediaUi.remoteAudio.srcObject) {
        attempts.push(mediaUi.remoteAudio.play());
      }
    } else if (mediaUi.remoteAudio && mediaUi.remoteAudio.srcObject) {
      attempts.push(mediaUi.remoteAudio.play());
    }
    const results = await Promise.allSettled(attempts);
    const blocked = results.some(result => result.status === "rejected");
    if (mediaUi?.playbackButton) {
      mediaUi.playbackButton.style.display = blocked ? "inline-flex" : "none";
    }
    if (blocked && mediaUi?.state) {
      mediaUi.state.textContent = "الاتصال قائم؛ اضغط «تفعيل الصوت والصورة» للسماح بتشغيل الوسائط.";
    }
  }

  function formatCallDuration(totalSeconds) {
    const seconds = Math.max(0, Math.floor(totalSeconds));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const remainder = seconds % 60;
    return hours
      ? [hours, minutes, remainder].map(value => String(value).padStart(2, "0")).join(":")
      : [minutes, remainder].map(value => String(value).padStart(2, "0")).join(":");
  }

  function startCallDurationClock() {
    if (!mediaUi || !callConnectedAt || callDurationTimer) return;
    const connectedTime = new Date(callConnectedAt).toLocaleTimeString("ar-DZ", { hour: "2-digit", minute: "2-digit" });
    const updateClock = () => {
      if (!mediaUi) return;
      mediaUi.state.textContent = "متصل";
      if (mediaUi.timeInfo) {
        mediaUi.timeInfo.textContent = "بدأت المكالمة " + connectedTime + " • المدة " + formatCallDuration((Date.now() - callConnectedAt) / 1000);
      }
    };
    updateClock();
    callDurationTimer = setInterval(updateClock, 1000);
  }

  async function acquireMedia(mediaType, facingMode = "user") {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("المتصفح لا يدعم تشغيل الكاميرا والميكروفون. افتح الموقع عبر HTTPS أو حدّث التطبيق.");
    }
    return navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: mediaType === "video" ? { facingMode: { ideal: facingMode }, width: { ideal: 640 }, height: { ideal: 480 } } : false
    });
  }

  async function preparePeer(callRef, isCaller, mediaType, remoteName, facingMode = "user") {
    activeFacingMode = facingMode;
    localStream = await acquireMedia(mediaType, facingMode);
    // Keep incoming audio and video in separate streams. This prevents muted
    // video autoplay from suppressing call audio on mobile browsers/WebViews.
    remoteStream = new MediaStream();
    remoteVideoStream = new MediaStream();
    let rtcConfig = ICE_CONFIG;
    try {
      rtcConfig = await getCallIceConfig();
    } catch (turnError) {
      console.warn("Turnix credentials unavailable; falling back to STUN only:", turnError);
      setStatus("تعذر تجهيز TURN؛ ستُجرّب المكالمة بالاتصال المباشر.", true);
    }
    currentPeer = new RTCPeerConnection(rtcConfig);
    localStream.getTracks().forEach(track => currentPeer.addTrack(track, localStream));
    currentPeer.ontrack = event => {
      const track = event.track;
      if (track) {
        const targetStream = track.kind === "video" ? remoteVideoStream : remoteStream;
        if (!targetStream.getTracks().some(existing => existing.id === track.id)) {
          targetStream.addTrack(track);
        }
      }

      // Some browsers provide an empty event.streams array; event.track above
      // still attaches the received media. Also accept any additional tracks
      // supplied by the browser without adding duplicates.
      event.streams?.forEach(stream => {
        stream.getTracks().forEach(streamTrack => {
          const targetStream = streamTrack.kind === "video" ? remoteVideoStream : remoteStream;
          if (!targetStream.getTracks().some(existing => existing.id === streamTrack.id)) {
            targetStream.addTrack(streamTrack);
          }
        });
      });

      if (mediaUi) {
        if (mediaType === "video") {
          mediaUi.remoteVideo.srcObject = remoteVideoStream;
          mediaUi.remoteVideo.muted = true;
          mediaUi.remoteAudio.srcObject = remoteStream;
        } else {
          mediaUi.remoteAudio.srcObject = remoteStream;
        }
        playRemoteMedia().catch(error => console.warn("Remote media playback attempt failed:", error));
        track?.addEventListener("unmute", () => {
          playRemoteMedia().catch(error => console.warn("Remote media playback retry failed:", error));
        });
      }
      console.info("Remote WebRTC track received:", {
        kind: track?.kind,
        id: track?.id,
        readyState: track?.readyState,
        streams: event.streams?.length || 0
      });
    };
    currentPeer.onicecandidate = async event => {
      if (!event.candidate || !currentCall) return;
      const side = isCaller ? "callerCandidates" : "calleeCandidates";
      try { await addDoc(collection(callRef, side), event.candidate.toJSON()); }
      catch (error) { console.warn("Could not send call network candidate:", error); }
    };
    currentPeer.onconnectionstatechange = () => {
      if (!currentPeer) return;
      if (currentPeer.connectionState === "connected") {
        if (!callConnectedAt) callConnectedAt = Date.now();
        startCallDurationClock();
        updateDoc(callRef, { status: "active", startedAt: serverTimestamp() }).catch(() => {});
      } else if (["failed", "closed"].includes(currentPeer.connectionState)) {
        if (currentPeer.connectionState === "failed") setStatus("تعذر إنشاء الاتصال. جرّب شبكة أخرى.", true);
      }
    };
    mediaUi = makeCallWindow(mediaType, remoteName);
    if (mediaType === "video") {
      mediaUi.remoteVideo.muted = true;
      mediaUi.localVideo.srcObject = localStream;
      mediaUi.localVideo.play().catch(error => console.warn("Local preview autoplay blocked:", error));
      mediaUi.cameraSwitch.onclick = () => switchCamera();
    } else {
      mediaUi.localVideo.parentElement.style.display = "none";
    }
    mediaUi.remoteVideo.addEventListener("loadedmetadata", () => {
      playRemoteMedia().catch(error => console.warn("Remote video playback retry failed:", error));
    });
    mediaUi.remoteAudio.addEventListener("loadedmetadata", () => {
      playRemoteMedia().catch(error => console.warn("Remote audio playback retry failed:", error));
    });

    const remoteSide = isCaller ? "calleeCandidates" : "callerCandidates";
    candidateStop = onSnapshot(collection(callRef, remoteSide), snapshot => {
      snapshot.docChanges().forEach(change => {
        if (change.type !== "added") return;
        const candidate = new RTCIceCandidate(change.doc.data());
        if (currentPeer?.remoteDescription) currentPeer.addIceCandidate(candidate).catch(console.warn);
        else remoteCandidateQueue.push(candidate);
      });
    });
    return currentPeer;
  }

  async function switchCamera() {
    const button = mediaUi?.cameraSwitch;
    // Give immediate visible feedback even when call state is incomplete.
    if (button) {
      button.disabled = true;
      button.textContent = "جارٍ فحص الكاميرا...";
    }
    if (!localStream || !currentPeer || activeMediaType !== "video" || !mediaUi) {
      if (mediaUi?.state) mediaUi.state.textContent = "وصل الضغط على زر التبديل، لكن حالة الفيديو غير جاهزة. أعد الاتصال بالفيديو ثم حاول مجدداً.";
      if (button) {
        button.disabled = false;
        button.textContent = "🔄 إعادة المحاولة";
      }
      console.warn("Camera switch blocked: call state is not ready", {
        hasLocalStream: !!localStream,
        hasPeer: !!currentPeer,
        activeMediaType,
        hasMediaUi: !!mediaUi
      });
      return;
    }

    const currentTrack = localStream.getVideoTracks()[0];
    const sender = currentPeer.getSenders().find(item => item.track?.kind === "video");
    if (!sender || !currentTrack) {
      mediaUi.state.textContent = "وصل الضغط على زر التبديل، لكن لم يتم العثور على مسار الفيديو المرسل.";
      if (button) {
        button.disabled = false;
        button.textContent = "🔄 إعادة المحاولة";
      }
      return;
    }

    const previousFacing = activeFacingMode;
    const previousDeviceId = currentTrack.getSettings?.().deviceId || "";
    const nextFacing = previousFacing === "environment" ? "user" : "environment";
    button.disabled = true;
    button.textContent = "جارٍ تبديل الكاميرا...";
    let replacementStream = null;
    let replacementTrack = null;

    try {
      // Prefer selecting the actual other physical camera by deviceId.
      // This is more reliable than facingMode on several Android WebViews.
      let cameras = [];
      try {
        cameras = (await navigator.mediaDevices.enumerateDevices())
          .filter(device => device.kind === "videoinput");
      } catch (enumerateError) {
        console.warn("Camera enumeration failed; using facingMode:", enumerateError);
      }

      const currentCamera = cameras.find(device => device.deviceId === previousDeviceId);
      const label = (currentCamera?.label || "").toLowerCase();
      const wantsBack = nextFacing === "environment";
      const preferred = cameras.filter(device => device.deviceId !== previousDeviceId);
      const namedTarget = preferred.find(device => {
        const name = (device.label || "").toLowerCase();
        return wantsBack
          ? /back|rear|environment|world|خلف/.test(name)
          : /front|user|facetime|أمام|امام/.test(name);
      });
      const targetCamera = namedTarget || preferred[0];

      // Release the old camera before opening another one (Android camera HAL).
      localStream.removeTrack(currentTrack);
      currentTrack.stop();

      if (targetCamera?.deviceId) {
        try {
          replacementStream = await navigator.mediaDevices.getUserMedia({
            video: {
              deviceId: { exact: targetCamera.deviceId },
              width: { ideal: 640 },
              height: { ideal: 480 }
            },
            audio: false
          });
        } catch (deviceError) {
          console.warn("Could not open alternate camera by deviceId; trying facingMode:", deviceError);
        }
      }

      if (!replacementStream) {
        replacementStream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { exact: nextFacing },
            width: { ideal: 640 },
            height: { ideal: 480 }
          },
          audio: false
        });
      }

      replacementTrack = replacementStream.getVideoTracks()[0];
      if (!replacementTrack) throw new Error("لم يتم العثور على كاميرا متاحة.");

      const actualDeviceId = replacementTrack.getSettings?.().deviceId || "";
      if (previousDeviceId && actualDeviceId && previousDeviceId === actualDeviceId && cameras.length > 1) {
        throw new Error("المتصفح أعاد تشغيل الكاميرا نفسها بدل الكاميرا الأخرى.");
      }

      await sender.replaceTrack(replacementTrack);
      localStream.addTrack(replacementTrack);
      activeFacingMode = nextFacing;
      mediaUi.localVideo.srcObject = localStream;
      await mediaUi.localVideo.play().catch(() => {});
      mediaUi.state.textContent = "تم تبديل الكاميرا.";
      button.textContent = nextFacing === "environment" ? "🔄 إلى الأمامية" : "🔄 إلى الخلفية";
    } catch (error) {
      console.error("Camera switch failed:", error);
      replacementStream?.getTracks().forEach(track => track.stop());

      // Restore the exact previous camera when possible, not just its facing hint.
      try {
        const restoreConstraints = previousDeviceId
          ? { deviceId: { exact: previousDeviceId }, width: { ideal: 640 }, height: { ideal: 480 } }
          : { facingMode: { ideal: previousFacing }, width: { ideal: 640 }, height: { ideal: 480 } };
        const restoreStream = await navigator.mediaDevices.getUserMedia({
          video: restoreConstraints,
          audio: false
        });
        const restoredTrack = restoreStream.getVideoTracks()[0];
        if (restoredTrack) {
          await sender.replaceTrack(restoredTrack);
          localStream.addTrack(restoredTrack);
          mediaUi.localVideo.srcObject = localStream;
          await mediaUi.localVideo.play().catch(() => {});
        } else {
          restoreStream.getTracks().forEach(track => track.stop());
        }
      } catch (restoreError) {
        console.warn("Could not restore previous camera:", restoreError);
      }
      mediaUi.state.textContent = "فشل تبديل الكاميرا: " + (error.message || "تحقق من أذونات الكاميرا.");
      button.textContent = "🔄 إعادة محاولة تبديل الكاميرا";
    } finally {
      if (mediaUi) button.disabled = false;
    }
  }

  async function flushRemoteCandidates() {
    if (!currentPeer?.remoteDescription) return;
    const pending = remoteCandidateQueue.splice(0);
    for (const candidate of pending) {
      try { await currentPeer.addIceCandidate(candidate); } catch (error) { console.warn(error); }
    }
  }

  async function startCall(mediaType, facingMode = "user") {
    if (currentCall) return;
    activeMediaType = mediaType;
    const targets = members.filter(uid => uid !== user.uid);
    if (!targets.length) { setStatus("لا يوجد مشارك آخر في هذه المحادثة.", true); return; }
    audioButton.disabled = videoButton.disabled = true;
    try {
      const callRef = doc(callsRef);
      currentCall = callRef;
      await setDoc(callRef, {
        callerUid: user.uid,
        callerName: currentName,
        participantUids: members,
        mediaType,
        cameraFacingMode: facingMode,
        status: "ringing",
        createdAt: serverTimestamp()
      });
      await preparePeer(callRef, true, mediaType, "المشارك الآخر", facingMode);
      const offer = await currentPeer.createOffer();
      await currentPeer.setLocalDescription(offer);
      await updateDoc(callRef, { offer: { type: offer.type, sdp: offer.sdp } });
      // Best-effort push alert for recipients whose app is backgrounded or closed.
      // The live WebRTC session still starts only after the recipient opens the app.
      const callStatusText = "جارٍ الاتصال بالمشارك...";
      setStatus(callStatusText);
      if (mediaUi?.state) mediaUi.state.textContent = callStatusText;
      const pushStatusText = "جارٍ إرسال إشعار المكالمة إلى هاتف المشارك...";
      setStatus(pushStatusText);
      if (mediaUi?.state) mediaUi.state.textContent = pushStatusText;
      triggerMatikoNotification("call_invite", {
        chatCollection: String(basePath[0] || ""),
        chatId: String(basePath[1] || ""),
        callId: callRef.id
      }).then(result => {
        console.info("Incoming-call push result:", result);
        const accepted = Number(result?.successfulDeviceDeliveries || 0);
        const pushResultText = accepted > 0
          ? "قبل Firebase إرسال الإشعار إلى " + accepted + " جهاز. إذا لم يظهر، نتحقق من استقبال Android."
          : "لم يؤكد Firebase إرسال الإشعار إلى أي جهاز: " + JSON.stringify(result);
        setStatus(pushResultText, accepted === 0);
        if (mediaUi?.state) mediaUi.state.textContent = pushResultText;
      }).catch(error => {
        console.warn("Incoming-call push could not be sent directly:", error);
        const pushErrorText = "تعذر إرسال إشعار الهاتف: " + (error.message || "خطأ غير معروف");
        setStatus(pushErrorText, true);
        if (mediaUi?.state) mediaUi.state.textContent = pushErrorText;
      });
      watchCurrentCall(callRef, true);
    } catch (error) {
      console.error("Start call failed:", error);
      setStatus("تعذر بدء المكالمة: " + (error.message || "تحقق من إذن الكاميرا والميكروفون."), true);
      if (currentCall) { try { await updateDoc(currentCall, { status: "ended" }); } catch (_) {} }
      await cleanupCall();
    } finally {
      audioButton.disabled = videoButton.disabled = false;
    }
  }

  function watchCurrentCall(callRef, isCaller) {
    callDocStop?.();
    callDocStop = onSnapshot(callRef, async snapshot => {
      if (!snapshot.exists()) { await cleanupCall(); return; }
      const data = snapshot.data();
      if (data.status === "rejected") { setStatus("رفض المشارك المكالمة."); await cleanupCall(); return; }
      if (data.status === "ended") { setStatus("انتهت المكالمة."); await cleanupCall(); return; }
      if (isCaller && data.answer && currentPeer && !currentPeer.remoteDescription) {
        try {
          await currentPeer.setRemoteDescription(new RTCSessionDescription(data.answer));
          await flushRemoteCandidates();
          setStatus("تم قبول المكالمة. جارٍ ربط الصوت والصورة...");
        } catch (error) { console.error(error); setStatus("تعذر إكمال الاتصال.", true); }
      }
    }, error => setStatus("انقطع الاتصال بخدمة المكالمات: " + error.message, true));
  }

  async function acceptCall(callRef, data, incomingCard) {
    if (currentCall || handlingIncoming) return;
    handlingIncoming = true;
    try {
      // Claim the call and use the freshest offer from the transaction snapshot.
      // This avoids accepting with an older notification/listener snapshot.
      const acceptedCallData = await runTransaction(db, async transaction => {
        const latest = await transaction.get(callRef);
        if (!latest.exists()) return null;
        const latestData = latest.data();
        if (latestData.status !== "ringing" || latestData.answeredByUid || !latestData.offer) return null;
        transaction.update(callRef, {
          answeredByUid: user.uid,
          answeredByName: currentName,
          status: "connecting"
        });
        return latestData;
      });
      if (!acceptedCallData) { incomingCard?.remove(); return; }
      currentCall = callRef;
      await preparePeer(callRef, false, acceptedCallData.mediaType, acceptedCallData.callerName || "مشارك");
      await currentPeer.setRemoteDescription(new RTCSessionDescription(acceptedCallData.offer));
      await flushRemoteCandidates();
      const answer = await currentPeer.createAnswer();
      await currentPeer.setLocalDescription(answer);
      await updateDoc(callRef, { answer: { type: answer.type, sdp: answer.sdp } });
      watchCurrentCall(callRef, false);
      incomingCard.remove();
      incomingCards.delete(callRef.id);
      globalIncomingCards.delete(callRef.id);
      stopIncomingRingtone(callRef.id);
      setStatus("تم قبول المكالمة.");
      if (window.__matikoCallActionResult === "pending") window.__matikoCallActionResult = "accepted";
    } catch (error) {
      if (window.__matikoCallActionResult === "pending") window.__matikoCallActionResult = "failed";
      console.error("Accept call failed:", error);
      const acceptError = error.message || "تحقق من أذونات الجهاز.";
      await cleanupCall();
      // Do not kill the call when local permission/device setup fails.
      // Restore ringing so the recipient can retry after fixing the permission.
      try {
        await updateDoc(callRef, {
          status: "ringing",
          answeredByUid: null,
          answeredByName: null,
          answer: null,
          lastAcceptError: String(acceptError).slice(0, 240)
        });
      } catch (resetError) {
        console.warn("Could not restore incoming call after accept failure:", resetError);
      }
      setStatus("لم يكتمل القبول: " + acceptError + " — بقيت المكالمة واردة ويمكن إعادة المحاولة.", true);
    } finally { handlingIncoming = false; }
  }

  async function endCall(updateRemote) {
    const ref = currentCall;
    const connectedAt = callConnectedAt;
    const durationSeconds = connectedAt ? Math.max(1, Math.floor((Date.now() - connectedAt) / 1000)) : 0;
    if (updateRemote && ref) {
      try { await updateDoc(ref, { status: "ended", endedAt: serverTimestamp() }); } catch (error) { console.warn(error); }
      if (connectedAt) {
        try {
          await addDoc(collection(db, ...basePath, "messages"), {
            senderUid: user.uid,
            senderName: currentName || "مشارك",
            text: (activeMediaType === "video" ? "📹 انتهت مكالمة فيديو" : "📞 انتهت مكالمة صوتية") + " • المدة: " + formatCallDuration(durationSeconds),
            createdAt: serverTimestamp()
          });
        } catch (error) { console.warn("Could not add call summary to chat:", error); }
      }
    }
    await cleanupCall();
    setStatus("لا توجد مكالمة نشطة.");
  }

  async function cleanupCall() {
    if (callDurationTimer) clearInterval(callDurationTimer);
    callDurationTimer = null;
    callConnectedAt = null;
    activeMediaType = null;
    callDocStop?.(); callDocStop = null;
    candidateStop?.(); candidateStop = null;
    currentPeer?.close(); currentPeer = null;
    for (const [callId, card] of incomingCards) {
      card.remove();
      globalIncomingCards.delete(callId);
      stopIncomingRingtone(callId);
    }
    incomingCards.clear();
    localStream?.getTracks().forEach(track => track.stop()); localStream = null;
    remoteStream = null;
    remoteVideoStream = null;
    remoteCandidateQueue = [];
    mediaUi?.close(); mediaUi = null;
    currentCall = null;
  }

  incomingStop = onSnapshot(query(callsRef, where("participantUids", "array-contains", user.uid)), snapshot => {
    snapshot.docChanges().forEach(change => {
      if (!["added", "modified"].includes(change.type)) return;
      const data = change.doc.data();
      if (data.callerUid === user.uid) return;
      if (data.status !== "ringing") {
        incomingCards.get(change.doc.id)?.remove();
        incomingCards.delete(change.doc.id);
        globalIncomingCards.delete(change.doc.id);
        stopIncomingRingtone(change.doc.id);
        return;
      }
      if (!data.offer || currentCall || incomingCards.has(change.doc.id) || globalIncomingCards.has(change.doc.id)) return;
      const callRef = doc(callsRef, change.doc.id);
      const card = document.createElement("div");
      card.dir = "rtl";
      card.style.cssText = "position:fixed;top:18px;left:50%;transform:translateX(-50%);z-index:20000;width:min(420px,calc(100vw - 24px));display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:10px;padding:14px;background:#fff;border:1px solid #b9d8c5;border-radius:14px;box-shadow:0 12px 40px #0004;font:700 13px Cairo,sans-serif;color:#18352b";
      const label = document.createElement("strong");
      label.textContent = (data.mediaType === "video" ? "📹 مكالمة فيديو واردة من " : "📞 مكالمة صوتية واردة من ") + (data.callerName || "مشارك");
      const accept = document.createElement("button");
      accept.type = "button"; accept.textContent = "قبول";
      accept.style.cssText = "border:0;border-radius:8px;padding:8px 12px;background:#16804f;color:#fff;font:800 12px Cairo,sans-serif";
      const reject = document.createElement("button");
      reject.type = "button"; reject.textContent = "تجاهل";
      reject.style.cssText = "border:0;border-radius:8px;padding:8px 12px;background:#a83232;color:#fff;font:800 12px Cairo,sans-serif";
      accept.onclick = () => acceptCall(callRef, data, card);
      reject.onclick = async () => {
        reject.disabled = true;
        reject.textContent = "جارٍ الرفض...";
        try {
          await updateDoc(callRef, { status: "rejected" });
          card.remove();
          incomingCards.delete(change.doc.id);
          globalIncomingCards.delete(change.doc.id);
          stopIncomingRingtone(change.doc.id);
        } catch (error) {
          console.error("Reject call failed:", error);
          reject.disabled = false;
          reject.textContent = "تعذر الرفض - أعد المحاولة";
        }
      };
      card.append(label, accept, reject);
      document.body.append(card);
      incomingCards.set(change.doc.id, card);
      globalIncomingCards.add(change.doc.id);
      startIncomingRingtone(change.doc.id);

      // A native Android notification action can reopen the app with a one-shot
      // callAction parameter. Consume it only for the matching incoming call.
      const actionParams = new URLSearchParams(location.search);
      const requestedCallId = actionParams.get("incomingCall");
      const requestedAction = actionParams.get("callAction");
      if (requestedCallId === change.doc.id && ["accept", "reject"].includes(requestedAction)) {
        actionParams.delete("callAction");
        const nextQuery = actionParams.toString();
        history.replaceState({}, "", location.pathname + (nextQuery ? "?" + nextQuery : "") + location.hash);
        if (requestedAction === "accept") {
          window.__matikoCallActionResult = "pending";
          acceptCall(callRef, data, card).catch(error => {
            window.__matikoCallActionResult = "failed";
            console.error("Notification accept action failed:", error);
          });
        } else {
          window.__matikoCallActionResult = "pending";
          updateDoc(callRef, { status: "rejected", rejectedAt: serverTimestamp() }).then(() => {
            card.remove();
            incomingCards.delete(change.doc.id);
            globalIncomingCards.delete(change.doc.id);
            stopIncomingRingtone(change.doc.id);
            window.__matikoCallActionResult = "rejected";
          }).catch(error => {
            window.__matikoCallActionResult = "failed";
            console.error("Notification reject action failed:", error);
          });
        }
      }
    });
  }, error => setStatus("تعذر استقبال المكالمات: " + error.message, true));

  audioButton.onclick = () => {
    choiceBox.style.display = "none";
    startCall("audio");
  };
  videoButton.onclick = () => {
    choiceBox.style.display = "none";
    startCall("video", "user");
  };
  setStatus("جاهز للاتصال. اسمح باستخدام الميكروفون أو الكاميرا عند الطلب.");
  return () => {
    incomingStop?.(); incomingStop = null;
    activeChats.delete(activeKey);
    if (currentCall) endCall(true).catch(console.warn);
    else cleanupCall().catch(console.warn);
    bar.remove();
  };
}


// Keep incoming-call alerts alive across the whole signed-in screen, not only
// while a particular conversation window is open. Each call still uses the
// existing per-conversation WebRTC acceptance and media setup.
export function attachGlobalIncomingCallListener({ user = auth.currentUser, currentName = "مشارك" } = {}) {
  if (!user?.uid) {
    console.warn("Global incoming-call listener was not started: no signed-in user.");
    return () => {};
  }

  const conversationDisposers = new Map();
  let stopped = false;

  function showListenerError(error) {
    console.error("Global incoming-call listener failed:", error);
    let notice = document.getElementById("matiko-global-call-error");
    if (!notice) {
      notice = document.createElement("div");
      notice.id = "matiko-global-call-error";
      notice.dir = "rtl";
      notice.style.cssText = "position:fixed;bottom:14px;left:14px;z-index:30000;max-width:min(420px,calc(100vw - 28px));padding:10px 13px;border-radius:10px;background:#7f1d1d;color:#fff;font:700 12px Cairo,sans-serif;box-shadow:0 8px 24px #0003";
      document.body.append(notice);
    }
    notice.textContent = "تعذر تفعيل استقبال المكالمات على جميع الصفحات: " + (error?.code || error?.message || "خطأ غير معروف");
  }

  const callsQuery = query(
    collectionGroup(db, "calls"),
    where("participantUids", "array-contains", user.uid)
  );

  const stop = onSnapshot(callsQuery, snapshot => {
    if (stopped) return;
    // Inspect every matching call on each snapshot. This also handles a call
    // that was already ringing before this screen finished signing in.
    snapshot.docs.forEach(callSnapshot => {
      const data = callSnapshot.data();
      if (data.callerUid === user.uid || data.status !== "ringing" || !data.offer) return;

      // Resolve the parent references instead of relying on a hard-coded
      // slash count; this works for every supported conversation collection.
      const callsCollection = callSnapshot.ref.parent;
      const conversationRef = callsCollection?.parent;
      if (!conversationRef) {
        console.warn("Incoming call has no conversation parent:", callSnapshot.ref.path);
        return;
      }

      const basePath = conversationRef.path.split("/").filter(Boolean);
      if (basePath.length !== 2) {
        console.warn("Unsupported incoming-call conversation path:", conversationRef.path);
        return;
      }

      const conversationKey = conversationRef.path;
      if (conversationDisposers.has(conversationKey)) return;

      const detachedForm = document.createElement("form");
      const dispose = attachChatCalling({
        form: detachedForm,
        basePath,
        participantUids: data.participantUids || [],
        currentName,
        title: "مكالمة واردة",
        incomingOnly: true
      });

      if (typeof dispose === "function") {
        conversationDisposers.set(conversationKey, dispose);
        console.info("Global incoming-call watcher attached:", conversationKey);
      }
    });
  }, showListenerError);

  return () => {
    stopped = true;
    stop();
    conversationDisposers.forEach(dispose => {
      try { dispose(); } catch (error) { console.warn(error); }
    });
    conversationDisposers.clear();
    [...ringingCallIds].forEach(stopIncomingRingtone);
    document.getElementById("matiko-global-call-error")?.remove();
  };
}
