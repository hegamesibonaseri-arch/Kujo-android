/* ============================================================
   mobile-shell.js · KUJO v0.21 Mobile Ergonomics & A11y Controller
   Runs after proto/ui.js. Uses existing DOM IDs & event hooks.
   ============================================================ */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const rightPane = document.querySelector(".pane.right");
  if (!rightPane) return;
  const isPhone = () => (window.innerWidth || 0) <= 599;

  /* ---------- 1. Bottom Navigation Bar ---------- */
  const bnav = document.createElement("nav");
  bnav.className = "m-bnav";
  bnav.setAttribute("aria-label", "Main studio sections");
  const views = [
    { id: "write", label: "Write", desc: "Open lyric editor" },
    { id: "vault", label: "Vault", desc: "Open saved lines, titles, and ideas" },
    { id: "drafts", label: "Drafts", desc: "Open version history and snapshots" },
    { id: "deliver", label: "Deliver", desc: "Open export and print options" }
  ];
  bnav.innerHTML = views
    .map((v, i) => `<button type="button" data-mview="${v.id}" aria-label="${v.desc}" aria-current="${i === 0 ? "page" : "false"}" class="${i === 0 ? "on" : ""}">${v.label}</button>`)
    .join("");
  document.body.appendChild(bnav);

  /* ---------- 2. Studio Dock Bar (Analyze | Chords | Ambali) ---------- */
  const pill = document.createElement("div");
  pill.className = "m-pill";
  pill.setAttribute("role", "tablist");
  pill.setAttribute("aria-label", "Draft tools");
  pill.innerHTML =
    `<button type="button" role="tab" aria-selected="false" aria-label="Analyze lyric craft and singability" data-mtab="analyze">Analyze</button>` +
    `<button type="button" role="tab" aria-selected="false" aria-label="Chords, progressions, audio player, and melody lane" data-mtab="chords">Chords</button>` +
    `<button type="button" role="tab" aria-selected="false" aria-label="Ambali offline co-writer" data-mtab="kujo">Ambali</button>`;
  document.body.appendChild(pill);

  /* ---------- 3. Sheet Header + Drag-to-Resize ---------- */
  const sheetBar = document.createElement("div");
  sheetBar.className = "m-sheet-bar";
  sheetBar.setAttribute("role", "region");
  sheetBar.setAttribute("aria-label", "Tool drawer header");
  sheetBar.innerHTML =
    `<span class="m-sheet-title" id="mSheetTitle">Analyze</span>` +
    `<div class="m-handle" aria-hidden="true"></div>` +
    `<button type="button" class="m-sheet-close" id="mSheetClose" aria-label="Close drawer and return to editor">Done</button>`;
  rightPane.insertBefore(sheetBar, rightPane.firstChild);

  let activeSheet = null;
  function openSheet(tabName, fromSync) {
    activeSheet = tabName;
    if (!fromSync) {
      const desktopTab = document.querySelector(`.tab[data-tab="${tabName}"]`);
      if (desktopTab) desktopTab.click();
    }
    $("mSheetTitle").textContent = tabName === "kujo" ? "Ambali" : tabName;
    rightPane.classList.add("m-open");
    rightPane.classList.toggle("m-half", tabName === "kujo");
    pill.querySelectorAll("button").forEach((b) => {
      const on = b.dataset.mtab === tabName;
      b.classList.toggle("on", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
  }
  function closeSheet() {
    activeSheet = null;
    rightPane.classList.remove("m-open", "m-half");
    pill.querySelectorAll("button").forEach((b) => {
      b.classList.remove("on");
      b.setAttribute("aria-selected", "false");
    });
  }

  pill.querySelectorAll("button").forEach((b) => {
    b.onclick = () => {
      if (activeSheet === b.dataset.mtab) closeSheet();
      else openSheet(b.dataset.mtab, false);
    };
  });
  $("mSheetClose").onclick = closeSheet;

  let dragY = 0;
  sheetBar.addEventListener("touchstart", (e) => { dragY = e.touches[0].clientY; }, { passive: true });
  sheetBar.addEventListener("touchend", (e) => {
    const dy = e.changedTouches[0].clientY - dragY;
    if (dy > 60) {
      if (!rightPane.classList.contains("m-half")) rightPane.classList.add("m-half");
      else closeSheet();
    } else if (dy < -50) {
      rightPane.classList.remove("m-half");
    }
  }, { passive: true });

  bnav.querySelectorAll("button").forEach((b) => {
    b.onclick = () => {
      closeSheet();
      const target = document.querySelector(`.nav button[data-view="${b.dataset.mview}"]`);
      if (target) target.click();
    };
  });

  function syncViewChrome() {
    const onView = document.querySelector(".view.on");
    const vid = onView ? onView.id.replace("view-", "") : "write";
    bnav.querySelectorAll("button").forEach((x) => {
      const cur = x.dataset.mview === vid;
      x.classList.toggle("on", cur);
      x.setAttribute("aria-current", cur ? "page" : "false");
    });
    pill.classList.toggle("m-hide", vid !== "write");
    if (vid !== "write") closeSheet();
  }
  const viewObs = new MutationObserver(syncViewChrome);
  document.querySelectorAll(".view").forEach((v) => viewObs.observe(v, { attributes: true, attributeFilter: ["class"] }));

  /* Hide fixed bottom chrome on phones while typing in the lyric editor */
  const editorEl = $("editor");
  if (editorEl) {
    editorEl.addEventListener("focus", () => {
      if (isPhone()) document.body.classList.add("m-kbd");
    });
    editorEl.addEventListener("blur", () => {
      document.body.classList.remove("m-kbd");
    });
  }

  /* ---------- 4. Sticky Mini-Transport ---------- */
  const mini = document.createElement("div");
  mini.className = "m-mini hidden";
  mini.setAttribute("role", "region");
  mini.setAttribute("aria-label", "Playback transport");
  mini.innerHTML =
    `<button type="button" class="m-play" id="mMiniPlay" aria-label="Stop playback">&#9632;</button>` +
    `<span class="m-now" id="mMiniNow" aria-live="polite">PLAYING</span>` +
    `<span class="m-bpm" id="mMiniBpm">96 BPM</span>`;
  document.body.appendChild(mini);

  $("mMiniPlay").onclick = () => { const pb = $("playbtn"); if (pb) pb.click(); };

  function syncMini() {
    const playing = !!(window.KujoAudio && window.KujoAudio.isPlaying());
    mini.classList.toggle("hidden", !playing);
    pill.classList.toggle("has-mini", playing);
    if (playing) {
      const nb = $("nowbar"), bp = $("bpmnow");
      $("mMiniNow").textContent = (nb && nb.textContent.trim()) || "PLAYING";
      $("mMiniBpm").textContent = ((bp && bp.textContent.trim()) || "96") + " BPM";
    }
  }
  const obs = new MutationObserver(syncMini);
  if ($("nowbar")) obs.observe($("nowbar"), { childList: true, characterData: true, subtree: true });
  if ($("playbtn")) obs.observe($("playbtn"), { attributes: true, attributeFilter: ["class"] });

  /* ---------- 5. Tap-to-Inspect Popover (Gutter + Long-Press Melody + Save Alerts) ---------- */
  const toast = document.createElement("div");
  toast.className = "m-toast hidden";
  toast.setAttribute("role", "status");
  toast.setAttribute("aria-live", "polite");
  toast.setAttribute("aria-label", "Inspection details, tap to dismiss");
  document.body.appendChild(toast);

  let toastTimer = null;
  function showToast(msg) {
    if (!msg) return;
    toast.textContent = msg;
    toast.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.add("hidden"), 4200);
  }
  toast.onclick = () => toast.classList.add("hidden");

  /* Surface important save/export/error state messages on phones */
  const saveEl = $("savestate");
  if (saveEl) {
    const saveObs = new MutationObserver(() => {
      if (!isPhone()) return;
      const txt = (saveEl.textContent || "").trim();
      if (txt && /export|error|unreadable|not saved|dropped/i.test(txt)) {
        showToast(txt);
      }
    });
    saveObs.observe(saveEl, { childList: true, characterData: true, subtree: true });
  }

  if ($("dictstat")) {
    $("dictstat").style.cursor = "pointer";
    $("dictstat").setAttribute("role", "button");
    $("dictstat").setAttribute("aria-label", "Inspect syllable and dictionary status");
    $("dictstat").addEventListener("click", () => showToast($("dictstat").title || $("dictstat").textContent));
  }
  if ($("gutter")) {
    $("gutter").setAttribute("aria-label", "Line syllable count, rhyme scheme, and stress pattern");
    $("gutter").addEventListener("click", (e) => {
      const row = e.target.closest(".g");
      if (row && row.title) showToast(row.title);
      else if ($("dictstat") && $("dictstat").title) showToast($("dictstat").title);
    });
  }

  if ($("melgrid")) {
    let lpTimer = null;
    $("melgrid").addEventListener("touchstart", (e) => {
      const cell = e.target.closest(".mcell");
      if (!cell || !cell.title) return;
      lpTimer = setTimeout(() => showToast(cell.title), 400);
    }, { passive: true });
    const cancelLP = () => clearTimeout(lpTimer);
    $("melgrid").addEventListener("touchend", cancelLP, { passive: true });
    $("melgrid").addEventListener("touchmove", cancelLP, { passive: true });
  }
})();
