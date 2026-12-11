/* ============================================================
   mobile-shell.js · KUJO v0.21 Mobile Ergonomics Controller
   Runs after proto/ui.js. Uses existing DOM IDs & event hooks.
   ============================================================ */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const rightPane = document.querySelector(".pane.right");
  if (!rightPane) return;

  /* ---------- 1. Bottom Navigation Bar ---------- */
  const bnav = document.createElement("nav");
  bnav.className = "m-bnav";
  bnav.setAttribute("aria-label", "Primary navigation");
  const views = [
    { id: "write", label: "Write" },
    { id: "vault", label: "Vault" },
    { id: "drafts", label: "Drafts" },
    { id: "deliver", label: "Deliver" }
  ];
  bnav.innerHTML = views
    .map((v, i) => `<button type="button" data-mview="${v.id}" class="${i === 0 ? "on" : ""}">${v.label}</button>`)
    .join("");
  document.body.appendChild(bnav);

  /* ---------- 2. Floating Write Pill (Analyze | Chords | Ambali) ---------- */
  const pill = document.createElement("div");
  pill.className = "m-pill";
  pill.innerHTML =
    `<button type="button" data-mtab="analyze">Analyze</button>` +
    `<button type="button" data-mtab="chords">Chords</button>` +
    `<button type="button" data-mtab="kujo">Ambali</button>`;
  document.body.appendChild(pill);

  /* ---------- 3. Sheet Header + Drag-to-Resize (Half / Full / Close) ---------- */
  const sheetBar = document.createElement("div");
  sheetBar.className = "m-sheet-bar";
  sheetBar.innerHTML =
    `<span class="m-sheet-title" id="mSheetTitle">Analyze</span>` +
    `<div class="m-handle" title="Drag up or down"></div>` +
    `<button type="button" class="m-sheet-close" id="mSheetClose">Done</button>`;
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
    pill.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.mtab === tabName));
  }
  function closeSheet() {
    activeSheet = null;
    rightPane.classList.remove("m-open", "m-half");
    pill.querySelectorAll("button").forEach((b) => b.classList.remove("on"));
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

  // Sync mobile chrome when ui.js switches views/tabs (e.g. Ambali "Show me" or Tour)
  function syncViewChrome() {
    const onView = document.querySelector(".view.on");
    const vid = onView ? onView.id.replace("view-", "") : "write";
    bnav.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x.dataset.mview === vid));
    pill.style.display = vid === "write" ? "flex" : "none";
    if (vid !== "write") closeSheet();
  }
  const viewObs = new MutationObserver(syncViewChrome);
  document.querySelectorAll(".view").forEach((v) => viewObs.observe(v, { attributes: true, attributeFilter: ["class"] }));

  /* ---------- 4. Sticky Mini-Transport ---------- */
  const mini = document.createElement("div");
  mini.className = "m-mini hidden";
  mini.innerHTML =
    `<button type="button" class="m-play" id="mMiniPlay">&#9632;</button>` +
    `<span class="m-now" id="mMiniNow">PLAYING</span>` +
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

  /* ---------- 5. Tap-to-Inspect Popover (Gutter + Long-Press Melody) ---------- */
  const toast = document.createElement("div");
  toast.className = "m-toast hidden";
  document.body.appendChild(toast);

  let toastTimer = null;
  function showToast(msg) {
    if (!msg) return;
    toast.textContent = msg;
    toast.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.add("hidden"), 3800);
  }
  toast.onclick = () => toast.classList.add("hidden");

  if ($("dictstat")) {
    $("dictstat").style.cursor = "pointer";
    $("dictstat").addEventListener("click", () => showToast($("dictstat").title || $("dictstat").textContent));
  }
  if ($("gutter")) {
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
