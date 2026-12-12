# KUJO Android (`studio.kujo.lyric`) — Technical & Security Audit Report

**Audit Date:** 2026-12-12  
**Repository:** `hegamesibonaseri-arch/Kujo-android` (v0.21.0, Capacitor 6 Hybrid Android App)  
**Scope:** Read-only full-stack audit (WebView runtime, Capacitor Android bridge, CI/CD pipeline, and Git hygiene)  
**Methodology:** OWASP MASVS / MASTG, Android Performance & Lifecycle Best Practices, WCAG 2.1 / Android Accessibility Guidelines

---

## 1. Executive Summary

`Kujo-android` is a **Capacitor 6** hybrid Android application (`appId: studio.kujo.lyric`) that wraps a single-page lyric/chord/melody studio (`www/index.html`, ~1.5 MB) with a custom native bridge (`www/android-bridge.js`) and mobile ergonomics layer (`www/mobile-shell.js`, `www/mobile.css`). The native `android/` Gradle project is **not committed** to version control (`.gitignore:2`); it is generated ephemerally during GitHub Actions CI via `npx cap add android && npx cap sync android`.

### Health Score per Pillar (1–10)

| # | Audit Pillar | Score | Summary |
|---|---|---|---|
| 1 | **Security & Privacy (OWASP MASVS)** | **4 / 10** | Stored XSS via unescaped `innerHTML` sinks (`.kujo` import & section names) with no CSP; full Capacitor `Filesystem`/`Share` plugin exposure in WebView. |
| 2 | **Architecture & Concurrency** | **5 / 10** | Severe root-vs-`www/` file duplication and drift; monkey-patched `Storage.prototype` & `URL.createObjectURL`; non-atomic async writes. |
| 3 | **Performance, Memory & Battery** | **5 / 10** | 1.5 MB monolithic `www/index.html` parsed synchronously on startup; unbounded `blobRegistry` map; continuous DOM `MutationObserver` on `subtree: true`. |
| 4 | **Reliability & Edge Cases** | **4 / 10** | 180 ms debounced flush on Android `appStateChange` risks data loss on process death; no hardware `backButton` handler; unhandled `boot()` promise rejections; broken `Plugins.Printer` fallback. |
| 5 | **Build, Dependencies & Play Store Compliance** | **3 / 10** | Ephemeral `android/` prevents R8/ProGuard, signing, and manifest auditing; no `package-lock.json` (`npm install` in CI); only builds `app-debug.apk`. |
| 6 | **UI/UX & Accessibility** | **5 / 10** | `www/index.html` missing `viewport-fit=cover` (safe-area broken); sub-48dp touch targets (`.mcell` 18×24px, `.m-play` 30×30px); missing `aria-label` and `aria-live`. |
| 7 | **Testability** | **2 / 10** | CI test gate (`www/proto/regress.js`) is missing and silently skipped; zero unit, integration, or instrumented Android tests in repo. |

### Top 3 Release Blockers
1. **[CRITICAL] Stored XSS in Capacitor WebView with No CSP** (`www/proto/ui.js:589,775,2569-2583,2700-2710`, `www/index.html:1-10`) — A crafted `.kujo` project file can execute arbitrary JavaScript with full access to `Capacitor.Plugins.Filesystem` and `Share`.
2. **[CRITICAL] Data Loss & File Corruption on Android Backgrounding / Process Death** (`www/android-bridge.js:50-65,169-176`) — `appStateChange` schedules a 180 ms delayed non-atomic `writeFile` instead of flushing immediately via atomic write-and-rename.
3. **[CRITICAL] Missing Release Build, Signing, Manifest, & Test Gate in CI** (`.github/workflows/build-android.yml:27-56`, `.gitignore:2`, `package.json`) — No `android/` source of truth, no `package-lock.json`, no release AAB/R8 pipeline, and a silently skipped test suite (`www/proto/regress.js` absent).

---

## 2. Phase 1: Repo Discovery, Git Hygiene & Diagnostics

### Project Structure & Drift
- **Capacitor Config:** `capacitor.config.json` (`appId: "studio.kujo.lyric"`, `webDir: "www"`, `allowMixedContent: false`).
- **Duplicate / Diverged Files:** The repository contains two copies of the web app and CI workflow that have drifted out of sync:
  - `build-android.yml` (root, **unused by GitHub Actions**) has `gradle/actions/setup-gradle@v4` and Maven 429 retry logic, whereas `.github/workflows/build-android.yml` (**active**) does not.
  - `index.html` (root, **unused by Capacitor**) includes `viewport-fit=cover`, whereas `www/index.html` (**bundled**) omits it.
  - `mobile.css` (486 lines) vs `www/mobile.css` (256 lines) and `mobile-shell.js` (188 lines) vs `www/mobile-shell.js` (165 lines) have diverged significantly.

### Git Hygiene
- **Committed Secrets / Keystores:** Clean. `git ls-files` shows no `.jks`, `.keystore`, `.p12`, `.pem`, `local.properties`, or `google-services.json` files. No hardcoded API keys or bearer tokens were found in `www/`.
- **Commit History:** 3 commits on `main` (`3ea725d`, `5eb2599`, `8192de7`), with two generic `"Add files via upload"` commits that introduced the root-vs-`www/` drift.

### Automated Diagnostics Status
- **Gradle Lint (`./gradlew lint`) & Unit Tests (`./gradlew test`):** **Cannot confirm:** `android/` is gitignored (`.gitignore:2`) and not present in the workspace, and `node_modules/` is not installed.
- **`AndroidManifest.xml` & `proguard-rules.pro`:** **Cannot confirm:** Generated dynamically by `npx cap add android` during CI; no custom manifest or ProGuard/R8 rules exist in the repository.

---

## 3. Detailed Findings

### [CRITICAL]

#### C-1: Stored XSS via Unescaped `innerHTML` Sinks in Capacitor WebView
- **Location:**
  - `www/proto/ui.js:2569-2583` (`renderVault`: `${f.kind}`, `${f.syllables}`, `${f.id}`)
  - `www/proto/ui.js:589` (`arclegend`: `${a.label}`)
  - `www/proto/ui.js:775` (`sectionmap`: `${sec.label}`)
  - `www/proto/ui.js:2700-2710` (`dlist`, `dA`, `dB`: `${h.id}`)
- **Root Cause:** `saneState()` (`www/proto/ui.js:49-65`) validates imported `.kujo` JSON files only for `typeof v.text === "string"` on vault items and does not sanitize or type-constrain `v.id`, `v.kind`, `v.syllables`, `h.id`, or `sectionNames`. These fields are later interpolated directly into `innerHTML` without `esc()`.
- **Production Impact:** Importing a malicious `.kujo` file (e.g., `"vault": [{"id": "\" onfocus=\"...", "kind": "<img src=x onerror=...>", "text": "x"}]`) executes arbitrary JS inside the Capacitor WebView, granting full access to `window.Capacitor.Plugins.Filesystem` (read/write `DOCUMENTS` and `DATA`) and `Share`.
- **Concrete Fix:**
  1. Escape all interpolated fields with `esc()` (and extend `esc()` at `www/proto/ui.js:2608` to also escape `'` as `&#39;`):
  ```js
  // www/proto/ui.js:2608
  function esc(s) {
    return String(s).replace(/[&<>"']/g, c => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[c]));
  }
  ```
  2. Apply `esc()` to `f.kind`, `f.syllables`, `f.id`, `a.label`, `sec.label`, and `h.id`, and enforce strict schema validation in `saneState()`.

#### C-2: Missing Content-Security-Policy (CSP) in WebView Entrypoint
- **Location:** `www/index.html:1-10`
- **Root Cause:** No `<meta http-equiv="Content-Security-Policy">` header is defined. Inline scripts and event handlers (`onerror`, `onclick`) are unrestricted.
- **Production Impact:** Amplifies any DOM/HTML injection (such as C-1) into immediate arbitrary code execution in the Capacitor WebView (violates OWASP MASVS-PLATFORM-2).
- **Concrete Fix:** Externalize inline scripts from `www/index.html` into `.js` modules and add a strict CSP meta tag:
  ```html
  <meta http-equiv="Content-Security-Policy"
        content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'none'; object-src 'none'; base-uri 'none';">
  ```

#### C-3: Data Loss & File Corruption on Android Backgrounding / Process Death
- **Location:** `www/android-bridge.js:50-65`, `www/android-bridge.js:169-176`
- **Root Cause:**
  1. On `appStateChange` (`!isActive`), line 174 calls `scheduleNativeFlush()`, which **defers** the write by `180ms` via `setTimeout`. On Android, WebView timers are throttled or killed immediately when backgrounded/swiped away.
  2. `Filesystem.writeFile` overwrites `kujo-store.json` directly in-place (not atomic, despite the comment on line 17). A mid-write process kill corrupts the JSON file.
- **Production Impact:** Users lose recent lyric/melody edits when switching apps or closing KUJO, or suffer a corrupted `kujo-store.json` on startup.
- **Concrete Fix:** Add an immediate `flushNow()` with atomic write-to-temp + rename, and call it directly on `!isActive` and `pagehide`:
  ```js
  // www/android-bridge.js
  async function flushNow() {
    if (!isNative || !Filesystem) return;
    clearTimeout(writeTimer);
    const tmp = STORE_FILE + ".tmp";
    await Filesystem.writeFile({ path: tmp, data: JSON.stringify(storeCache), directory: "DATA", encoding: "utf8" });
    await Filesystem.rename({ from: tmp, to: STORE_FILE, directory: "DATA" });
  }
  ```

#### C-4: Unreproducible & Unverified Release Pipeline (No `android/`, No Lockfile, Skipped Tests)
- **Location:** `.github/workflows/build-android.yml:27-56`, `.gitignore:2`, `package.json:5-12`
- **Root Cause:**
  - `android/` is gitignored and recreated on every CI run (`npx cap add android`), making it impossible to version-control `AndroidManifest.xml`, `build.gradle`, `proguard-rules.pro`, or Play Store signing/versioning.
  - `package-lock.json` is missing and CI runs `npm install` against caret ranges (`^6.1.0`), risking supply-chain drift.
  - `www/proto/regress.js` does not exist, so the CI test step prints `"skipping test gate"` and exits `0`.
  - CI only builds `app-debug.apk`, never a signed release `.aab` with R8 minification.
- **Production Impact:** Cannot ship to Google Play; builds are non-deterministic; regressions pass CI silently.
- **Concrete Fix:** Commit `package-lock.json` (switch CI to `npm ci`), commit the `android/` native project with explicit `proguard-rules.pro` and `AndroidManifest.xml`, add a release AAB job, and fail CI if the test suite is missing.

---

### [HIGH]

#### H-1: Severe Root-vs-`www/` File Duplication and Drift
- **Location:** Root `index.html`, `mobile.css`, `mobile-shell.js`, `ui.js`, `android-bridge.js`, `build-android.yml` vs `www/*` and `.github/workflows/build-android.yml`
- **Root Cause:** Files were uploaded to both the repo root and `www/`, and subsequent edits (such as `viewport-fit=cover` in `index.html`, 230 extra lines in `mobile.css`, and Gradle caching/retry in `build-android.yml`) were applied only to the unused root copies.
- **Production Impact:** Bug fixes and UI improvements in root files never reach the Android APK built from `www/` or the active GitHub Actions workflow.
- **Concrete Fix:** Merge intended updates from root `index.html`, `mobile.css`, `mobile-shell.js`, and `build-android.yml` into `www/` and `.github/workflows/build-android.yml`, then remove the duplicate root files.

#### H-2: Missing `viewport-fit=cover` in Bundled `www/index.html`
- **Location:** `www/index.html:5` vs `www/mobile.css:15-16,25-26`
- **Root Cause:** `www/mobile.css` relies on `env(safe-area-inset-top)` and `env(safe-area-inset-bottom)`, but `www/index.html:5` only declares `<meta name="viewport" content="width=device-width, initial-scale=1">` (missing `viewport-fit=cover`).
- **Production Impact:** On edge-to-edge Android 15+ devices and notched displays, `env(safe-area-inset-*)` evaluates to `0px`, causing the header and bottom nav bar to collide with system status/navigation bars.
- **Concrete Fix:** Update `www/index.html:5` to:
  ```html
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  ```

#### H-3: Missing Android Hardware Back Button Handling
- **Location:** `www/android-bridge.js:168-177`
- **Root Cause:** `App.addListener("appStateChange", ...)` is registered, but `App.addListener("backButton", ...)` is never registered.
- **Production Impact:** Pressing Android's hardware/gesture Back button while a bottom sheet (`.pane.right.m-open`) or secondary view (`vault`, `drafts`, `deliver`) is open immediately exits the app instead of dismissing the sheet or returning to `write`.
- **Concrete Fix:** Register `App.addListener("backButton", ...)` in `www/android-bridge.js` to close an open sheet first, then navigate back to `write`, and only call `App.exitApp()` when already on the root `write` view.

#### H-4: Unhandled Promise Rejection in Async `boot()` Sequence
- **Location:** `www/android-bridge.js:190-201`
- **Root Cause:** `boot()` is an `async` function invoked without `.catch()` or `try/catch`. If `loadScript("proto/ui.js")` or `loadScript("mobile-shell.js")` fails, the promise rejects silently.
- **Production Impact:** Leaves the user on an unresponsive, half-initialized screen with no error message or recovery path.
- **Concrete Fix:** Wrap `boot()` in `try { ... } catch (err) { ... }` and render a visible fallback error banner with a reload action.

---

### [MEDIUM]

#### M-1: Sub-48dp Touch Targets & Missing Accessibility Labels
- **Location:** `www/mobile.css:176-177,233`, `www/mobile-shell.js:41,106,128`
- **Root Cause:**
  - `.mcell` is `height: 24px; min-width: 18px` (`www/mobile.css:233`), and `.m-mini .m-play` is `30px × 30px` (`www/mobile.css:176-177`) — both below Android's 48dp minimum touch target.
  - `#mMiniPlay` (`www/mobile-shell.js:106`) renders `&#9632;` with no `aria-label`.
  - `.m-toast` (`www/mobile-shell.js:128`) lacks `role="status"` and `aria-live="polite"`.
  - `.m-handle` (`www/mobile-shell.js:41`) is a non-focusable `<div>` with no keyboard/TalkBack resize alternative.
- **Production Impact:** Poor ergonomics on touchscreens and fails Google Play / TalkBack accessibility checks.
- **Concrete Fix:** Increase `.m-play` to `44px–48px` (or add hit-area padding), add `aria-label="Stop playback"` to `#mMiniPlay`, add `role="status" aria-live="polite"` to `.m-toast`, and make `.m-handle` a `<button aria-label="Toggle sheet height">`.

#### M-2: Monolithic 1.5 MB `www/index.html` Blocks Main Thread on Cold Start
- **Location:** `www/index.html` (8,678 lines, 1,494,829 bytes)
- **Root Cause:** All CSS, HTML, CMUdict/Tok Pisin dictionaries, audio synthesis, chord engine, and Ambali assistant are inlined synchronously in `www/index.html`.
- **Production Impact:** High cold-start latency and main-thread jank on mid/low-end Android devices; increases ANR risk during WebView initialization.
- **Concrete Fix:** Split dictionaries (CMUdict / Tok Pisin lexicon) into lazy-loaded JSON/JS chunks fetched on demand or parsed in a Web Worker.

#### M-3: Uninstalled `Plugins.Printer` Reference in Print Bridge
- **Location:** `www/android-bridge.js:158-163`, `package.json:5-12`
- **Root Cause:** `global.print` checks `Plugins.Printer && Plugins.Printer.print`, but no printer Capacitor plugin is installed in `package.json`. It falls back to `window.print()`, which is unsupported/no-op in standard Android WebView.
- **Production Impact:** Print/PDF export silently fails on Android.
- **Concrete Fix:** Either install and configure a maintained Capacitor print/PDF plugin, or export a clean `.html`/`.txt` lyric sheet via `Filesystem` + `Share`.

#### M-4: Potential Memory Leak in `blobRegistry`
- **Location:** `www/android-bridge.js:88-100,145-150`
- **Root Cause:** Every `URL.createObjectURL(blob)` call caches the `Blob` in `blobRegistry`. If a caller forgets to invoke `URL.revokeObjectURL(url)`, the `Blob` is retained indefinitely in memory.
- **Production Impact:** Gradual memory growth across repeated exports.
- **Concrete Fix:** Delete the entry from `blobRegistry` inside `handleNativeDownload` once `blob.text()` completes, or cap/TTL entries.

---

### [LOW]

#### L-1: `MutationObserver` Watching `subtree: true` on `#nowbar`
- **Location:** `www/mobile-shell.js:123-125`
- **Root Cause:** `obs.observe($("nowbar"), { childList: true, characterData: true, subtree: true })` fires `syncMini()` on every DOM mutation inside `#nowbar`.
- **Production Impact:** Minor unnecessary DOM reads during audio playback ticks.
- **Concrete Fix:** Emit a lightweight `CustomEvent("kujo:playback")` from `ui.js` / `KujoAudio` instead of observing DOM mutations.

#### L-2: Silent `catch (_)` Blocks in Storage Hydration
- **Location:** `www/android-bridge.js:35,40-46`
- **Root Cause:** Errors during `Filesystem.readFile` or `JSON.parse` are swallowed silently without logging.
- **Production Impact:** Harder to diagnose corrupted `kujo-store.json` or Android storage permission issues in production.
- **Concrete Fix:** Log non-ENOENT errors via `console.warn("[KUJO Bridge] Hydrate failed:", err)`.

---

## 4. Prioritized Fix Plan

### Quick Wins (< 1 Day)
1. **Patch Stored XSS (`C-1`):** Extend `esc()` to escape `'` and wrap all unescaped interpolations in `www/proto/ui.js:589,775,2569-2583,2700-2710`.
2. **Fix Safe-Area & Root/www Drift (`H-1`, `H-2`):** Add `viewport-fit=cover` to `www/index.html`, reconcile `www/mobile.css`, `www/mobile-shell.js`, and `.github/workflows/build-android.yml`, and delete duplicate root files.
3. **Fix Background Flush & Boot Error Handling (`C-3`, `H-4`):** Implement immediate atomic `flushNow()` on `!isActive` / `pagehide` and wrap `boot()` in `try/catch`.
4. **Add Hardware Back Button Handler (`H-3`):** Register `App.addListener("backButton", ...)` in `www/android-bridge.js`.

### Short-Term Fixes (1–3 Days)
1. **Lock Dependencies & Commit `android/` (`C-4`):** Generate `package-lock.json`, switch CI to `npm ci`, commit `android/` with hardened `AndroidManifest.xml` (`android:allowBackup="false"`, `android:usesCleartextTraffic="false"`), R8 `proguard-rules.pro`, and a release AAB workflow.
2. **Restore Test Gate (`C-4`):** Add `www/proto/regress.js` (or Vitest/Jest unit tests for `saneState`, `esc`, and `android-bridge.js`) and make CI fail if tests are missing or failing.
3. **Accessibility & Touch Targets (`M-1`):** Fix `.m-play` / `.mcell` sizing, add `aria-label` and `aria-live="polite"`, and make `.m-handle` keyboard/TalkBack accessible.
4. **Fix Print/PDF Export & `blobRegistry` Cleanup (`M-3`, `M-4`):** Remove dead `Plugins.Printer` check or add a real plugin; evict `blobRegistry` entries after export.

### Long-Term Refactors (1–2 Weeks)
1. **Externalize Scripts & Enforce Strict CSP (`C-2`, `M-2`):** Split the 1.5 MB `www/index.html` into modular JS/CSS bundles + lazy-loaded dictionary JSONs, move heavy lyric/rhyme parsing to a Web Worker, and enforce a strict `Content-Security-Policy` without `'unsafe-inline'` scripts.
2. **Replace Prototype Monkey-Patching (`L-1`):** Replace `Storage.prototype` and `HTMLAnchorElement.prototype` overrides in `www/android-bridge.js` with an explicit storage/export adapter interface shared with `ui.js`.
