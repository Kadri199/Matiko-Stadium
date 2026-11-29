import { App } from "https://esm.sh/@capacitor/app@7.0.0";

const banner = document.getElementById("appUpdateBanner");
const button = document.getElementById("appUpdateButton");
const message = document.getElementById("appUpdateMessage");

function isNativeApp() {
  try {
    return !!(window.Capacitor && typeof window.Capacitor.isNativePlatform === "function" && window.Capacitor.isNativePlatform());
  } catch {
    return /; wv\)|Capacitor/i.test(navigator.userAgent);
  }
}

function versionCodeFromTag(tag) {
  const match = String(tag || "").match(/^android-v(\d+)$/i);
  return match ? Number(match[1]) : 0;
}

async function checkForAppUpdate() {
  if (!banner || !button || !isNativeApp()) return;

  let installedCode = 0;
  try {
    const info = await App.getInfo();
    const version = String(info.version || "");
    const match = version.match(/(\d+)\.(\d+)\.(\d+)/);
    if (match) installedCode = Number(match[3]);
  } catch (error) {
    // Older installed builds may not include the App info plugin yet.
    // Treat an unknown native version as outdated so it can receive this updater.
    console.info("Installed app version is unavailable; offering the latest APK.", error);
  }

  try {
    const response = await fetch("https://api.github.com/repos/Kadri199/Matiko-Stadium/releases/latest", {
      headers: { Accept: "application/vnd.github+json" },
      cache: "no-store"
    });
    if (!response.ok) throw new Error("Release check returned HTTP " + response.status);
    const release = await response.json();
    const latestCode = versionCodeFromTag(release.tag_name);
    const apk = (release.assets || []).find(asset => asset.name === "app-release.apk");
    if (!latestCode || latestCode <= installedCode || !apk?.browser_download_url) return;

    message.textContent = "الإصدار " + (release.tag_name.replace("android-v", "1.0.")) + " جاهز. حدّث التطبيق الآن للحصول على آخر التحسينات.";
    button.href = apk.browser_download_url;
    button.setAttribute("download", "Matiko-Stadium.apk");
    banner.hidden = false;
  } catch (error) {
    console.warn("Could not check for Matiko Stadium updates:", error);
  }
}

checkForAppUpdate();
