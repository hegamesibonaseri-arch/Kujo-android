/* ============================================================
   android-bridge.js · KUJO v0.21 Android Native Adapter
   Loads BEFORE proto/ui.js. Zero changes to proto/ required.
   ============================================================ */
(function (global) {
  "use strict";

  const STORE_FILE = "kujo-store.json";
  const KEYS = ["kujo.v1", "kujo.history.v1", "kujo.melody.v1", "kujo.v1.broken"];
  const Cap = global.Capacitor || null;
  const isNative = !!(Cap && Cap.isNativePlatform && Cap.isNativePlatform());
  const Plugins = (Cap && Cap.Plugins) || {};
  const Filesystem = Plugins.Filesystem || null;
  const Share = Plugins.Share || null;
  const App = Plugins.App || null;

  /* ---------- 1. Atomic 4-Key Filesystem Persistence ---------- */
  let writeTimer = null;
  let storeCache = {};
  let flushInFlight = null;

  async function hydrateFromAndroid() {
    if (!isNative || !Filesystem) return;
    try {
      const res = await Filesystem.readFile({
        path: STORE_FILE,
        directory: "DATA",
        encoding: "utf8"
      });
      if (res && res.data) {
        const parsed = JSON.parse(res.data);
        if (parsed && typeof parsed === "object") {
          storeCache = parsed;
          KEYS.forEach((k) => {
            if (typeof parsed[k] === "string") {
              try { localStorage.setItem(k, parsed[k]); } catch (_) {}
            }
          });
        }
      }
    } catch (e) {
      const msg = String((e && e.message) || e || "");
      if (!/does not exist|ENOENT|not found/i.test(msg)) {
        console.warn("[KUJO Bridge] Hydrate failed, falling back to localStorage:", e);
      }
      KEYS.forEach((k) => {
        try {
          const v = localStorage.getItem(k);
          if (v !== null) storeCache[k] = v;
        } catch (__) {}
      });
    }
  }

  async function flushNow() {
    if (!isNative || !Filesystem) return;
    clearTimeout(writeTimer);
    writeTimer = null;
    if (flushInFlight) return flushInFlight;
    const payload = JSON.stringify(storeCache);
    const tmpFile = STORE_FILE + ".tmp";
    flushInFlight = (async () => {
      try {
        await Filesystem.writeFile({
          path: tmpFile,
          data: payload,
          directory: "DATA",
          encoding: "utf8"
        });
        await Filesystem.rename({
          from: tmpFile,
          to: STORE_FILE,
          directory: "DATA"
        });
      } catch (e) {
        console.warn("[KUJO Bridge] Atomic filesystem write failed:", e);
      } finally {
        flushInFlight = null;
      }
    })();
    return flushInFlight;
  }

  function scheduleNativeFlush() {
    if (!isNative || !Filesystem) return;
    clearTimeout(writeTimer);
    writeTimer = setTimeout(() => { flushNow(); }, 180);
  }

  function patchLocalStorage() {
    if (!isNative) return;
    const origSet = Storage.prototype.setItem;
    const origRemove = Storage.prototype.removeItem;
    Storage.prototype.setItem = function (k, v) {
      origSet.call(this, k, v);
      if (this === localStorage && KEYS.indexOf(k) >= 0) {
        storeCache[k] = String(v);
        scheduleNativeFlush();
      }
    };
    Storage.prototype.removeItem = function (k) {
      origRemove.call(this, k);
      if (this === localStorage && KEYS.indexOf(k) >= 0) {
        delete storeCache[k];
        scheduleNativeFlush();
      }
    };
  }

  /* ---------- 2. Native Export Interception (.kujo / .cho / .txt) ---------- */
  const blobRegistry = new Map();
  const origCreateURL = URL.createObjectURL.bind(URL);
  const origRevokeURL = URL.revokeObjectURL.bind(URL);

  URL.createObjectURL = function (blob) {
    const url = origCreateURL(blob);
    if (isNative && blob instanceof Blob) blobRegistry.set(url, blob);
    return url;
  };
  URL.revokeObjectURL = function (url) {
    blobRegistry.delete(url);
    return origRevokeURL(url);
  };

  async function handleNativeDownload(filename, blob, objectUrl) {
    if (!Filesystem) return false;
    try {
      const text = await blob.text();
      if (objectUrl) blobRegistry.delete(objectUrl);
      const safeName = String(filename || "song.kujo").replace(/[\\/:*?"<>|]+/g, "_");
      const isProject = safeName.toLowerCase().endsWith(".kujo");

      if (isProject) {
        await Filesystem.writeFile({
          path: "Kujo/" + safeName,
          data: text,
          directory: "DOCUMENTS",
          encoding: "utf8",
          recursive: true
        });
        const uriRes = await Filesystem.getUri({ path: "Kujo/" + safeName, directory: "DOCUMENTS" });
        const st = document.getElementById("savestate");
        if (st) st.textContent = "exported to Documents/Kujo/" + safeName;
        if (Share && uriRes && uriRes.uri) {
          await Share.share({ title: safeName, url: uriRes.uri, dialogTitle: "Share KUJO Project" });
        }
        return true;
      }

      await Filesystem.writeFile({
        path: safeName,
        data: text,
        directory: "CACHE",
        encoding: "utf8"
      });
      const uriRes = await Filesystem.getUri({ path: safeName, directory: "CACHE" });
      if (Share && uriRes && uriRes.uri) {
        await Share.share({ title: safeName, url: uriRes.uri, dialogTitle: "Export " + safeName });
      }
      return true;
    } catch (e) {
      console.warn("[KUJO Bridge] Native export failed:", e);
      return false;
    }
  }

  if (isNative) {
    const origClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.download && this.href && blobRegistry.has(this.href)) {
        handleNativeDownload(this.download, blobRegistry.get(this.href), this.href);
        return;
      }
      return origClick.call(this);
    };
  }

  /* ---------- 3. Print / PDF Bridge ---------- */
  if (isNative) {
    const origPrint = global.print ? global.print.bind(global) : null;
    global.print = async function () {
      const sheet = document.getElementById("printsheet");
      const content = sheet ? sheet.innerHTML : document.body.innerHTML;
      if (Plugins.Printer && Plugins.Printer.print) {
        Plugins.Printer.print({ content });
        return;
      }
      if (Filesystem && Share) {
        try {
          const titleEl = document.getElementById("doctitle");
          const rawTitle = (titleEl && titleEl.value && titleEl.value.trim()) || "kujo-sheet";
          const safeName = rawTitle.replace(/[\\/:*?"<>|]+/g, "_") + ".html";
          const docHtml =
            "<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"utf-8\">" +
            "<title>" + rawTitle.replace(/[<>&"]/g, "") + "</title>" +
            "<style>body{font:15px/1.6 Georgia,serif;max-width:720px;margin:24px auto;padding:0 16px;color:#111;}" +
            "h1{font-size:22px;margin-bottom:12px;}pre{white-space:pre-wrap;font-family:inherit;}</style>" +
            "</head><body>" + content + "</body></html>";
          await Filesystem.writeFile({ path: safeName, data: docHtml, directory: "CACHE", encoding: "utf8" });
          const uriRes = await Filesystem.getUri({ path: safeName, directory: "CACHE" });
          if (uriRes && uriRes.uri) {
            await Share.share({ title: safeName, url: uriRes.uri, dialogTitle: "Print / Share Lyric Sheet" });
            return;
          }
        } catch (e) {
          console.warn("[KUJO Bridge] HTML print-sheet share failed:", e);
        }
      }
      if (origPrint) origPrint();
    };
  }

  /* ---------- 4. Android Audio Focus, Lifecycle & Hardware Back ---------- */
  if (isNative && App && App.addListener) {
    App.addListener("appStateChange", ({ isActive }) => {
      if (!isActive) {
        if (global.KujoAudio && global.KujoAudio.isPlaying()) {
          global.KujoAudio.stop(true);
        }
        flushNow();
      }
    });

    App.addListener("backButton", () => {
      const rightPane = document.querySelector(".pane.right.m-open");
      if (rightPane) {
        const closeBtn = document.getElementById("mSheetClose");
        if (closeBtn) closeBtn.click();
        return;
      }
      const onView = document.querySelector(".view.on");
      if (onView && onView.id !== "view-write") {
        const writeNav = document.querySelector('.nav button[data-view="write"]');
        if (writeNav) writeNav.click();
        return;
      }
      if (App.exitApp) App.exitApp();
    });
  }

  if (isNative) {
    global.addEventListener("pagehide", () => { flushNow(); });
  }

  /* ---------- 5. Boot Sequence: Hydrate -> Load ui.js -> Load mobile-shell.js ---------- */
  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error("Failed to load script: " + src));
      document.body.appendChild(s);
    });
  }

  async function boot() {
    try {
      await hydrateFromAndroid();
      patchLocalStorage();
      await loadScript("proto/ui.js");
      await loadScript("mobile-shell.js");
    } catch (err) {
      console.error("[KUJO Bridge] Boot failed:", err);
      const st = document.getElementById("savestate");
      if (st) st.textContent = "startup error — please restart KUJO";
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})(window);
