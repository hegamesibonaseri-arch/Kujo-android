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
    } catch (_) {
      KEYS.forEach((k) => {
        try {
          const v = localStorage.getItem(k);
          if (v !== null) storeCache[k] = v;
        } catch (__) {}
      });
    }
  }

  function scheduleNativeFlush() {
    if (!isNative || !Filesystem) return;
    clearTimeout(writeTimer);
    writeTimer = setTimeout(async () => {
      try {
        await Filesystem.writeFile({
          path: STORE_FILE,
          data: JSON.stringify(storeCache),
          directory: "DATA",
          encoding: "utf8"
        });
      } catch (e) {
        console.warn("[KUJO Bridge] Filesystem write failed:", e);
      }
    }, 180);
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

  async function handleNativeDownload(filename, blob) {
    if (!Filesystem) return false;
    try {
      const text = await blob.text();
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
        handleNativeDownload(this.download, blobRegistry.get(this.href));
        return;
      }
      return origClick.call(this);
    };
  }

  /* ---------- 3. Print / PDF Bridge ---------- */
  if (isNative) {
    const origPrint = global.print ? global.print.bind(global) : null;
    global.print = function () {
      if (Plugins.Printer && Plugins.Printer.print) {
        const sheet = document.getElementById("printsheet");
        Plugins.Printer.print({ content: sheet ? sheet.innerHTML : document.body.innerHTML });
        return;
      }
      if (origPrint) origPrint();
    };
  }

  /* ---------- 4. Android Audio Focus & Lifecycle ---------- */
  if (isNative && App && App.addListener) {
    App.addListener("appStateChange", ({ isActive }) => {
      if (!isActive) {
        if (global.KujoAudio && global.KujoAudio.isPlaying()) {
          global.KujoAudio.stop(true);
        }
        scheduleNativeFlush();
      }
    });
  }

  /* ---------- 5. Boot Sequence: Hydrate -> Load ui.js -> Load mobile-shell.js ---------- */
  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.onload = resolve;
      s.onerror = reject;
      document.body.appendChild(s);
    });
  }

  async function boot() {
    await hydrateFromAndroid();
    patchLocalStorage();
    await loadScript("proto/ui.js");
    await loadScript("mobile-shell.js");
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})(window);
