/* ================= KUJO · app layer ================= */
(function () {
  const $ = (id) => document.getElementById(id);
  const K = window.Kujo;

  /* An Enter that commits an IME composition is not an Enter that means "send".
     Japanese, Chinese and Korean input fire keydown with isComposing set (or the
     legacy keyCode 229) on the key that selects a candidate; five handlers here
     treated that as a submit, so a half-composed line got sent or committed. */
  const composing = e => !!(e && (e.isComposing || e.keyCode === 229));

  /* ---------- persistence (safe: the preview sandbox may block storage) ---------- */
  const KEY = "kujo.v1", BROKEN = "kujo.v1.broken", HISTKEY = "kujo.history.v1";
  const SNAP_BYTES_MAX = 2 * 1024 * 1024;
  let mem = null;
  let loaded = undefined;        // parsed profile, computed once: load() used to re-parse on every call
  let profileBroken = false;     // the stored blob exists but could not be read
  let brokenRaw = "";            // kept verbatim so it can always be rescued

  /* Everything the app reads structurally is type-checked here — once, whether it
     came from localStorage or from a .kujo file. A field of the wrong type used
     to travel as far as a .filter deep inside a render and take the panel with
     it; now it becomes its empty value and the song text still opens. */
  function saneHistory(arr) {
    if (!Array.isArray(arr)) return [];
    const h = arr.filter(x => x && typeof x === "object" && typeof x.text === "string").slice(0, 60);
    trimHistory(h);
    return h;
  }

  /* Snapshots live in their own key. They were inside the profile, so every
     debounced keystroke re-serialised up to 2 MB of unchanged history on the
     same thread that has to repaint the editor. The signature is cheap (a walk
     over at most sixty entries) and lets every path that mutates history —
     snapshot, delete, import, quota shed — persist it without being told to. */
  let histSig = null;
  function histSignature(h) {
    let chars = 0;
    for (let i = 0; i < h.length; i++) chars += (h[i].text || "").length + 1;
    return h.length + "/" + chars + "/" + (h.length ? h[0].id : "-") + "/" + (h.length ? h[h.length - 1].id : "-");
  }
  function saveHistory(force) {
    if (!Array.isArray(S.history)) return;
    const sig = histSignature(S.history);
    if (!force && sig === histSig) return;
    try { localStorage.setItem(HISTKEY, JSON.stringify(S.history)); histSig = sig; } catch (e) {}
  }

  function saneState(o) {
    if (!o || typeof o !== "object" || Array.isArray(o)) return null;
    const s = o;
    if (typeof s.text !== "string") s.text = "";
    if (typeof s.title !== "string") s.title = "";
    if (typeof s.tune !== "string") s.tune = "Porchlight";
    if (typeof s.lang !== "string") delete s.lang;                 // falls back to "auto"
    if (typeof s.vol !== "number" || !(s.vol >= 0 && s.vol <= 100)) s.vol = 75;
    if (typeof s.voice !== "string" || !K.VOICE || !K.VOICE[s.voice]) delete s.voice;   // falls back to "tenor"
    if (!Array.isArray(s.sectionNames)) s.sectionNames = [];
    if (!Array.isArray(s.vault)) s.vault = [];
    else s.vault = s.vault.filter(v => v && typeof v === "object" && typeof v.text === "string");
    s.history = saneHistory(s.history);
    if (!Array.isArray(s.melody)) s.melody = [];
    else s.melody = s.melody.filter(m => m && typeof m === "object");
    return s;
  }

  function load() {
    if (loaded !== undefined) return loaded;
    let raw = null;
    try { raw = localStorage.getItem(KEY); } catch (e) { loaded = mem; return loaded; }
    if (!raw) { loaded = mem; return loaded; }
    let parsed = null;
    try { parsed = JSON.parse(raw); } catch (e) { parsed = null; }
    const clean = saneState(parsed);
    if (!clean) {
      /* Unreadable. Do not hand it back as a profile, and — more importantly —
         do not let the first keystroke overwrite it. It is copied aside
         verbatim, the app opens empty, and nothing is written until the writer
         has a copy in hand (rescueLabel). */
      profileBroken = true; brokenRaw = raw;
      try { localStorage.setItem(BROKEN, raw); } catch (e) {}
      loaded = null;
      return loaded;
    }
    /* history moved out of the profile; a profile written before that still
       carries it, and reading it here is the whole migration */
    let hist = null;
    try { const hraw = localStorage.getItem(HISTKEY); if (hraw) hist = JSON.parse(hraw); } catch (e) { hist = null; }
    if (Array.isArray(hist)) {
      clean.history = saneHistory(hist);
      histSig = histSignature(clean.history);      // already written where it belongs
    } else {
      /* an old profile: the snapshots came out of kujo.v1, and the next save no
         longer writes them there — so force the first write to the new key or
         they would be dropped on the way out */
      histSig = null;
    }
    loaded = clean;
    return loaded;
  }

  function save(state) {
    mem = state;
    if (profileBroken) { rescueLabel(); return; }   // never overwrite an unreadable profile
    const body = Object.assign({}, state);
    delete body.history;                            // its own key — see saveHistory
    try {
      localStorage.setItem(KEY, JSON.stringify(body));
      $("savestate").textContent = "saved " + clock(new Date());
      saveHistory();
      return;
    } catch (e) {}
    /* Full, or nearly. The history is almost always what filled it, and telling
       the writer their work is not being saved and then leaving it there is the
       worst answer available: shed the old snapshots and try once more. */
    try {
      if (Array.isArray(state.history) && state.history.length > 1) {
        state.history = state.history.slice(0, 3);
        trimHistory(state.history);
        localStorage.setItem(KEY, JSON.stringify(body));
        $("savestate").textContent = "saved " + clock(new Date()) + " \u2014 old snapshots dropped";
        saveHistory(true);
        return;
      }
    } catch (e2) {}
    $("savestate").textContent = "not saved \u2014 storage full";
    saveHistory();
  }

  /* The only visible trace of a broken profile: the existing save label. Not a
     new button — the status line itself becomes the rescue. It hands over the
     raw bytes, and only then does saving resume (a copy also stays under
     kujo.v1.broken, which is never deleted). */
  function rescueLabel() {
    const el = $("savestate");
    if (!el || el.dataset.rescue === "1") return;
    el.dataset.rescue = "1";
    el.textContent = "saved data unreadable \u2014 click to keep a copy";
    el.title = "Kujo could not read the project saved in this browser. Nothing has been overwritten. " +
               "Click to download the raw data; saving resumes once you have it.";
    el.style.cursor = "pointer";
    el.style.textDecoration = "underline dotted";
    el.onclick = function () {
      try {
        const blob = new Blob([brokenRaw], { type: "text/plain" });
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = "kujo-broken-" + new Date().toISOString().slice(0, 10) + ".kujo.txt";
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => { try { URL.revokeObjectURL(a.href); } catch (e) {} }, 4000);
      } catch (e) {}
      profileBroken = false;
      el.onclick = null; el.dataset.rescue = ""; el.style.cursor = ""; el.style.textDecoration = "";
      el.title = "";
      el.textContent = "kept \u2014 saving again";
      persist();
    };
  }
  function clock(d) { return d.toTimeString().slice(0, 5); }

  /* The melody memory lives outside the song. It is the list of outlines this
     machine has already been given, so the next project starts somewhere new
     instead of being handed the same tune under a different title. */
  const MEMKEY = "kujo.melody.v1";
  let memFallback = [];
  function melodyMemory() {
    try { const raw = localStorage.getItem(MEMKEY); return raw ? JSON.parse(raw) : memFallback; }
    catch (e) { return memFallback; }
  }
  function rememberMelody(sig) {
    if (!sig) return melodyMemory();
    const a = melodyMemory().filter(x => x !== sig).concat([sig]).slice(-120);
    memFallback = a;
    try { localStorage.setItem(MEMKEY, JSON.stringify(a)); } catch (e) {}
    return a;
  }

  const SAMPLE = `I left the porch light on again
Your coffee cup still on the sill
The radio plays a song we knew
The kitchen window won't stay still

Some nights I hear your key in the door
Some nights the whole house holds its breath
I count the floorboards to the hall
And learn the shape of all this emptiness

And I am not afraid of the dark
I am afraid of the quiet part
Where everything I never said
Is standing in the doorway of my head

So let the record spin all night
Let the needle find the scar
I will love you like a bruise
In the shape of where you are`;

  /* A profile that could not be read must not be replaced by the demo draft:
     opening the sample after a broken load reads as "your song is gone, here is
     someone else's", and the first keystroke would then save it over the top. */
  let S = load() || (profileBroken
    ? { title: "Untitled", text: "", vault: [], history: [], lastSnap: 0, key: null }
    : { title: "Porchlight", text: SAMPLE, vault: [], history: [], lastSnap: 0, key: null });
  if (!S.vault) S.vault = [];
  if (!S.history) S.history = [];
  if (!S.sectionNames) S.sectionNames = [];
  if (!S.melody) S.melody = [];
  if (S.tune == null) S.tune = "Porchlight";
  if (!S.voice) S.voice = "tenor";
  /* auto | en | tp — auto reads the draft and says which language it thinks it has */
  if (!S.lang) S.lang = "auto";

  const editor = $("editor");
  editor.value = S.text;
  $("doctitle").value = S.title;

  let tpSaid = false;          // one honest note per session, not one per reply
  let A = null, chordState = { prog: 0, chord: 0, data: null, dirty: true,
    offset: S.chordOffset || 0, rot: S.chordRot || 0,
    /* the writer's own progression takes over the player and the lane when it
       is on; the suggestion list stays behind it, unchanged */
    custom: !!S.customOn };
  if (typeof S.customProg !== "string") S.customProg = "";
  /* "" = every section, otherwise the index of the section row it belongs to */
  if (typeof S.customWhere !== "string") S.customWhere = "";
  const genreState = {
    g: (S.genre && window.KUJO_GENRES && window.KUJO_GENRES.find(S.genre)) ? S.genre : null,
    sub: S.genreSub || null
  };
  let userBpm = S.userBpm || null, playSig = null, warmedSig = "", inst = "both", melOn = true, drumOn = false;

  /* genre, tempo and transposition are song-level decisions, not per-keystroke
     ones: they survive edits, and they survive a reload */
  function persistChords() {
    S.genre = genreState.g;
    S.genreSub = genreState.sub;
    S.userBpm = userBpm || null;
    S.chordOffset = chordState.offset || 0;
    S.chordRot = chordState.rot || 0;
    S.customOn = !!chordState.custom;
    S.customProg = String(S.customProg || "");
    persist();
  }

  /* ================= first-run tour =================
     Five steps, in the order the app is actually used. Each one points at the
     thing it describes rather than describing it in the abstract, and each
     switches to the right view or tab so the words match what is on screen. */
  const TOUR = [
    {
      view: "write", tab: null, sel: "#editor",
      title: "This is the page. Write first.",
      body: "Kujo is the studio; Ambali is the co-writer inside it. It reads what you type and says what it sees \u2014 nothing is uploaded, ever. " +
        "Everything it tells you is a reading of your own words, not a rule you have to accept. " +
        "You can disagree with any of it, and the app will tell you why it thinks what it thinks."
    },
    {
      view: "write", tab: null, sel: "#gutter",
      title: "The gutter is your meter.",
      body: "Each line carries three things: the <b>syllable count</b>, the <b>stress pattern</b> " +
        "(a filled bar for every stressed syllable), and a <b>letter</b> for its rhyme. Lines " +
        "sharing a letter rhyme with each other \u2014 that is your rhyme scheme, read as you write it."
    },
    {
      view: "write", tab: "analyze", sel: "#notes",
      title: "Every judgement explains itself.",
      body: "The Analyze tab flags what it notices \u2014 imagery, senses, meter, rhyme, address, hook. " +
        "Each flag has a <b>WHY?</b> button that gives you the principle, not just the verdict. " +
        "That is the part worth keeping: you should be able to argue with it."
    },
    {
      view: "write", tab: "chords", sel: "#tab-chords",
      title: "Then hear it.",
      body: "The Chords tab turns the emotional read into a key, a tempo and four progressions. " +
        "<b>Play</b> loops them with guitar and piano. A <b>genre</b> narrows the palette; the " +
        "<b>melody lane</b> lets you write a line and hear how it sits on the chords. All of it is " +
        "synthesised here \u2014 no samples, no network."
    },
    {
      view: "deliver", tab: null, sel: "#btnsave",
      title: "Your work lives on this machine.",
      body: "Drafts, the vault and snapshots are stored in this browser profile. Clearing site data " +
        "erases them. So: <b>Deliver \u2192 .kujo</b> is the real copy. Export when you finish something " +
        "you would be upset to lose."
    }
  ];

  let tourIdx = 0, tourOpen = false, tourReturn = "write";

  function tourStart() {
    const on = document.querySelector(".view.on");
    tourReturn = on ? on.id.replace("view-", "") : "write";
    tourIdx = 0; tourOpen = true;
    $("tour").classList.remove("hidden");
    tourShow();
    window.addEventListener("resize", tourPlace);
  }

  function tourEnd(save) {
    tourOpen = false;
    $("tour").classList.add("hidden");
    window.removeEventListener("resize", tourPlace);
    if (save) { S.onboarded = true; persist(); }
    showView(tourReturn || "write");   // put them back where they were
  }

  function tourShow() {
    const st = TOUR[tourIdx];
    if (st.view && typeof showView === "function") showView(st.view);
    if (st.tab && typeof showTab === "function") showTab(st.tab);

    const last = tourIdx === TOUR.length - 1;
    $("tourcard").innerHTML =
      `<div class="tourstep">Step ${tourIdx + 1} of ${TOUR.length}</div>` +
      `<div class="tourtitle">${st.title}</div>` +
      `<div class="tourbody">${st.body}</div>` +
      `<div class="tourfoot">` +
        `<span class="dots">${TOUR.map((_, i) => `<i class="${i === tourIdx ? "on" : ""}"></i>`).join("")}</span>` +
        (tourIdx > 0 ? `<button class="tourbtn" id="tourback">Back</button>` : "") +
        `<button class="tourbtn" id="tourskip">Skip</button>` +
        `<button class="tourbtn go" id="tournext">${last ? "Start writing" : "Next"}</button>` +
      `</div>`;

    if ($("tourback")) $("tourback").onclick = () => { tourIdx--; tourShow(); };
    $("tourskip").onclick = () => tourEnd(true);
    $("tournext").onclick = () => {
      if (last) { tourEnd(true); return; }
      tourIdx++; tourShow();
    };
    // let the view/tab switch lay out before measuring
    setTimeout(tourPlace, 30);
    setTimeout(function () {
      const el = st.sel ? document.querySelector(st.sel) : null;
      if (el && el.scrollIntoView) el.scrollIntoView({ block: "nearest" });
      setTimeout(tourPlace, 120);
    }, 60);
  }

  function tourPlace() {
    if (!tourOpen) return;
    const st = TOUR[tourIdx];
    const hole = $("tourhole"), card = $("tourcard");
    const el = st.sel ? document.querySelector(st.sel) : null;
    const vw = window.innerWidth, vh = window.innerHeight;

    let holeRect = null;
    if (!el) { hole.style.display = "none"; }
    else {
      const r = el.getBoundingClientRect();
      const pad = 6;
      // a tall target gets a window onto its top third, so the card still has room
      const maxH = Math.max(160, vh * 0.5);
      const h = Math.min(maxH, Math.max(28, r.height + pad * 2));
      const top = Math.max(2, r.top - pad);
      hole.style.display = "block";
      hole.style.left = Math.max(2, r.left - pad) + "px";
      hole.style.top = top + "px";
      hole.style.width = Math.min(vw - 4, r.width + pad * 2) + "px";
      hole.style.height = h + "px";
      holeRect = { left: r.left, top: top, width: r.width, height: h, bottom: top + h };
    }

    const chr = card.getBoundingClientRect();
    const ch = chr.height || 200, cw = chr.width || 460;

    let top, left;
    if (holeRect) {
      const below = holeRect.bottom + 18;
      const above = holeRect.top - ch - 18;
      if (below + ch < vh - 12) top = below;
      else if (above > 12) top = above;
      else top = Math.max(12, (vh - ch) / 2);
      left = Math.min(vw - cw - 16, Math.max(16, holeRect.left + holeRect.width / 2 - cw / 2));
    } else {
      top = Math.max(12, (vh - ch) / 2);
      left = (vw - cw) / 2;
    }
    card.style.top = Math.round(top) + "px";
    card.style.left = Math.round(left) + "px";
  }

  /* ================= views ================= */
  const VIEWS = ["write", "vault", "drafts", "deliver"];

  /* ---- what is actually in front of the reader ----
     Every panel used to be rebuilt on every edit: the Analyze cards, and with
     the Chords tab open, the 416-cell melody lane and every chord card. Nobody
     can see two panels at once, so an edit marks them stale and a panel is
     drawn when it is next on screen. */
  const dirty = { analyze: true, chords: true, sing: true, deliver: true };
  function visiblePanel() {
    const view = VIEWS.filter(x => $("view-" + x) && $("view-" + x).classList.contains("on"))[0] || "write";
    const tabs = ["analyze", "chords", "kujo"];
    const tab = tabs.filter(t => $("tab-" + t) && !$("tab-" + t).classList.contains("hidden"))[0] || "analyze";
    return { view: view, tab: tab };
  }
  function flushPanels() {
    const v = visiblePanel();
    if (v.view === "deliver") {
      if (dirty.deliver) { renderDeliver(); dirty.deliver = false; }
      return;
    }
    if (v.view !== "write") return;          /* vault and drafts keep their own state */
    if (v.tab === "analyze") {
      if (dirty.analyze) { renderAnalyze(); dirty.analyze = false; }
      if (dirty.sing) { renderSing(); dirty.sing = false; }
    } else if (v.tab === "chords") {
      if (dirty.chords) { renderChords(); dirty.chords = false; }
    }
  }

  function showView(v) {
    VIEWS.forEach(x => $("view-" + x).classList.toggle("on", x === v));
    [...document.querySelectorAll(".nav button")].forEach(b => b.classList.toggle("on", b.dataset.view === v));
    if (v === "vault") renderVault();
    if (v === "drafts") renderDrafts();
    flushPanels();
  }
  [...document.querySelectorAll(".nav button")].forEach(b => b.onclick = () => showView(b.dataset.view));

  /* ================= gutter ================= */
  /* One row per line, and one line usually changes per keystroke. The rows are
     patched in place rather than rebuilt: the old version replaced the whole
     column, which also threw away the scroll transform on #gin — so typing
     while scrolled down silently put the gauge back at the top of the page. */
  function gutterRows() {
    const raw = editor.value.split("\n");
    const queue = A.lines.slice();
    const rows = [];
    let n = 0;
    raw.forEach((txt) => {
      if (!txt.trim()) { rows.push({ cls: "g", body: "" }); return; }
      // a typed section label is not a lyric line, and gets no gauge
      if (K.LABEL_LINE && K.LABEL_LINE.test(txt.trim())) { rows.push({ cls: "g lab", body: "" }); return; }
      const ln = queue.shift();
      if (!ln) { rows.push({ cls: "g", body: "" }); return; }
      n++;
      const beats = ln.stress.split(" ").join("").split("")
        .map(c => `<i class="${c === "x" ? "on" : "off"}"></i>`).join("");
      const exact = ln.rhymeType === "perfect" || ln.rhymeType === "family";
      const mark = ambMarks[n] || "";
      rows.push({
        cls: "g" + (mark ? " flagged" : ""),
        title: mark,
        body: `<span class="syl">${ln.syllables}</span>` +
          `<span class="rhy ${exact ? "" : "slant"}">${ln.rhymeLetter || ""}</span>` +
          `<span class="beats">${beats}</span>`
      });
    });
    return rows;
  }
  function renderGutter() {
    let gin = $("gin");
    if (!gin) { $("gutter").innerHTML = '<div id="gin"></div>'; gin = $("gin"); }
    if (!gin) return;
    const rows = gutterRows();
    const kids = gin.children;
    for (let i = 0; i < rows.length; i++) {
      let el = kids[i];
      if (!el) { el = document.createElement("div"); gin.appendChild(el); }
      const sig = rows[i].cls + "|" + (rows[i].title || "") + "|" + rows[i].body;
      if (el._sig === sig) continue;
      el._sig = sig;
      if (el.className !== rows[i].cls) el.className = rows[i].cls;
      if (rows[i].title) el.title = rows[i].title; else el.removeAttribute("title");
      el.innerHTML = rows[i].body;
    }
    while (gin.children.length > rows.length) gin.removeChild(gin.lastChild);
    /* keep the column beside the line it belongs to, whatever the scroll */
    gin.style.transform = "translateY(" + (-editor.scrollTop) + "px)";
  }

  /* ================= section names ================= */
  function applySectionNames() {
    A.blocks.forEach((b, i) => {
      const custom = S.sectionNames[i];
      if (custom && custom.trim()) b.label = custom.trim();
    });
    A.emotion.arc.forEach((a, i) => { if (A.blocks[i]) a.label = A.blocks[i].label; });
    A.stanzaStats.forEach((st, i) => { if (A.blocks[i]) st.label = A.blocks[i].label; });
  }

  function renderSectionStrip() {
    if (!A.blocks.length) {
      $("seclabels").innerHTML = `<span class="cap">Sections</span><span class="hint">blank lines create sections</span>`;
      return;
    }
    $("seclabels").innerHTML = `<span class="cap">Sections</span>` +
      A.blocks.map((b, i) => {
        const custom = S.sectionNames[i] && S.sectionNames[i].trim();
        return `<button class="secchip ${custom ? "custom" : ""}" data-sec="${i}" title="click to rename (blank = automatic)">
          ${esc(b.label)}<i>${custom ? "✎" : "A"}</i></button>`;
      }).join("") +
      `<span class="hint">click a section to rename it</span>`;

    [...$("seclabels").querySelectorAll("[data-sec]")].forEach(chip => chip.onclick = () => {
      const i = +chip.dataset.sec;
      const cur = S.sectionNames[i] || A.blocks[i].autoLabel || A.blocks[i].label;
      const inp = document.createElement("input");
      inp.className = "secinput"; inp.value = cur; inp.maxLength = 22;
      chip.replaceWith(inp);
      inp.focus(); inp.select();
      let done = false;
      const commit = (saveIt) => {
        if (done) return; done = true;
        if (saveIt) {
          const v = inp.value.trim();
          S.sectionNames[i] = (v && v !== A.blocks[i].autoLabel) ? v : null;
        }
        persist(); refresh();
      };
      inp.addEventListener("keydown", e => {
        if (e.key === "Enter" && !composing(e)) { e.preventDefault(); commit(true); }
        if (e.key === "Escape") { e.preventDefault(); commit(false); }
      });
      inp.addEventListener("blur", () => commit(true));
    });
  }

  /* ================= analyze ================= */
  function setBar(id, v, bg) {
    const el = $(id);
    if (!el) return;
    el.style.width = Math.max(3, v * 100) + "%";
    el.style.background = bg;
  }
  /* Which language is being read, why it thinks so, and what the pack does and
     does not claim. A word list that lies silently is worse than none. */
  function renderLang() {
    if (!$("langchips")) return;
    const det = A.detected || { lang: "en", why: [] };
    const choice = A.langChoice || "auto";
    [...$("langchips").querySelectorAll(".langchip")].forEach(b => {
      b.classList.toggle("on", choice === b.dataset.lang);
      b.onclick = () => { S.lang = b.dataset.lang; persist(); refresh(); };
    });
    const pk = A.pack;
    $("langwhy").textContent = pk ? pk.name : "English";
    if (pk) {
      const n = window.KUJO_TP ? Object.keys(window.KUJO_TP.lexicon).length : 0;
      const w = window.KUJO_TP ? window.KUJO_TP.words.length : 0;
      $("langnote").innerHTML =
        `Reading this draft as <b>Tok Pisin</b>` +
        (choice === "auto"
          ? ` \u2014 detected from ${det.why.length ? det.why.slice(0, 4).map(x => `<i>${esc(x)}</i>`).join(", ") : "its spelling"}.`
          : ` \u2014 you chose it.`) +
        ` One syllable per vowel, with <i>ai</i> <i>au</i> <i>oi</i> counting as one;` +
        ` stress assumed penultimate, which is approximate and said so.` +
        ` Feeling and craft are read from Kujo\u2019s own Tok Pisin word list \u2014 ${n} feeling words and ${w} common words for rhyme suggestions.`;
    } else {
      $("langnote").innerHTML =
        `Reading this draft as <b>English</b>` +
        (choice === "auto" ? ` \u2014 detected from CMUdict and English function words.` : ` \u2014 you chose it.`) +
        ` Switch to <b>Tok Pisin</b> and the same tab reads syllables, stress, rhyme and feeling with Tok Pisin rules.`;
    }
  }

  function renderAnalyze() {
    renderLang();
    const e = A.emotion;
    const hits = Math.round(e.hits || 0);
    $("mood").textContent = A.totals.mood;
    $("moodsub").textContent = hits === 0
      ? "no emotion-bearing words yet \u2014 nothing to read"
      : `valence ${Math.round(e.valence * 100)} · arousal ${Math.round(e.arousal * 100)}` +
        (hits < 4 ? ` · from ${hits} word${hits > 1 ? "s" : ""}, a thin read` : "");
    $("hits").textContent = hits === 0 ? "nothing read yet" : `${hits} emotion-bearing words`;
    setBar("bv", e.valence, "linear-gradient(90deg,#3a4250,#e9b872)");
    setBar("ba", e.arousal, "linear-gradient(90deg,#3a4250,#7fb8ac)");
    setBar("bd", e.dominance, "linear-gradient(90deg,#3a4250,#9d8ecf)");
    $("nv").textContent = Math.round(e.valence * 100);
    $("na").textContent = Math.round(e.arousal * 100);
    $("nd").textContent = Math.round(e.dominance * 100);

    const colors = ["#e9b872", "#7fb8ac", "#d98b8b", "#9d8ecf", "#8fa6d8"];
    $("chips").innerHTML = e.top.map((t, i) =>
      `<span class="chip"><span class="dot" style="background:${colors[i % 5]}"></span>${t.name}<em>${t.pct}%</em></span>`).join("");

    const arc = e.arc, W = 320, H = 86, pad = 10;
    const px = i => arc.length === 1 ? W / 2 : pad + (i * (W - pad * 2)) / (arc.length - 1);
    const py = v => (H - pad) - v * (H - pad * 2);
    const line = (k, col, dash) => {
      const pts = arc.map((a, i) => `${px(i)},${py(a[k])}`).join(" ");
      return `<polyline points="${pts}" fill="none" stroke="${col}" stroke-width="2" ${dash ? 'stroke-dasharray="4 4" opacity=".65"' : ""} stroke-linejoin="round"/>` +
        arc.map((a, i) => `<circle cx="${px(i)}" cy="${py(a[k])}" r="3.4" fill="${col}"/>`).join("");
    };
    $("arc").innerHTML = `<line x1="0" y1="${py(.5)}" x2="${W}" y2="${py(.5)}" stroke="#252b34" stroke-dasharray="2 5"/>` +
      line("a", "#7fb8ac", true) + line("v", "#e9b872", false);
    $("arclegend").innerHTML = arc.map(a => `<span>${esc(a.label)}</span>`).join("");

    $("craftrt").textContent = `${A.craft.words} words scanned`;
    $("notes").innerHTML = A.craft.notes.length
      ? A.craft.notes.map((n, i) => `<div class="note ${n.good ? "good" : ""}"><span class="tag">${n.tag}</span><span>${n.txt}
          <button class="whytoggle" data-why="${n.tag}">why?</button></span></div>`).join("")
      : `<div class="note"><span class="tag">clean</span><span>No craft flags on this pass.</span></div>`;
    $("notes").innerHTML += `<div class="whybox" id="whybox"></div>`;
    [...document.querySelectorAll(".whytoggle")].forEach(b => b.onclick = () => showWhy(b.dataset.why));

    const avg = A.lines.length ? (A.totals.syllables / A.lines.length) : 0;
    $("stats").innerHTML = [["Lines", A.totals.lines], ["Syllables", A.totals.syllables],
      ["Rhyme %", A.totals.rhymeDensity], ["Avg syl/line", avg.toFixed(1)]]
      .map(([k, v]) => `<div class="stat"><b>${v}</b><span>${k}</span></div>`).join("");
  }
  function showWhy(tag) {
    const w = K.whyFor(tag);
    const box = $("whybox");
    if (!box) return;
    box.innerHTML = `<b>${w.t}</b> — ${w.b}${w.ex ? `<span class="ex">e.g. ${w.ex}</span>` : ""}`;
    box.classList.add("on");
    box.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  /* ================= chords ================= */
  /* the writer's progression, parsed against the key the engine is hearing */
  let customCache = { key: "", res: null };
  function customParse() {
    const d = chordState.data;
    if (!d) return null;
    const text = String(S.customProg || "");
    if (!text.trim()) return null;
    const key = text + "|" + d.tonic + "|" + (d.minor ? "m" : "M");
    if (customCache.key === key) return customCache.res;
    const res = K.parseProgression(text, { tonic: d.tonic, minor: !!d.minor });
    customCache = { key: key, res: res };
    return res;
  }
  function customActive() {
    const p = customParse();
    return !!(chordState.custom && p && p.ok);
  }
  /* where in the song the writer's loop belongs. An index that no longer
     exists after an edit falls back to every section rather than pointing at
     nothing the writer can see. */
  function customWhereIndex() {
    const d = chordState.data;
    const raw = String(S.customWhere == null ? "" : S.customWhere);
    if (raw === "" || !d || !d.sections || !d.sections.length) return -1;
    const i = parseInt(raw, 10);
    return (i >= 0 && i < d.sections.length) ? i : -1;
  }
  function inKeyName() {
    const d = chordState.data;
    return d ? (d.tonic + (d.minor ? " minor" : " major")) : "this key";
  }
  /* what the app can honestly say about a progression it did not choose */
  function customWhy(chords) {
    const d = chordState.data;
    const info = K.describeProgression(chords, d.tonic, !!d.minor);
    const out = [];
    out.push("Your own: " + chords.join(" \u2013 ") + "  (" + info.degrees.join(" \u2013 ") + " in " + inKeyName() + ")");
    if (info.outside.length) {
      out.push(info.outside.length + " chord" + (info.outside.length > 1 ? "s sit" : " sits") + " outside the key \u2014 " +
        info.outside.map(o => o.chord + " (" + o.degree + ")").join(", ") +
        ". That is a colour, not a mistake: borrowed chords are most of what makes a progression sound like a particular song.");
    } else {
      out.push("Every chord is in the key, so the loop needs no explaining away.");
    }
    if (info.repeats.length) {
      out.push("It comes back to " + info.repeats.map(r => r.chord + (r.n > 2 ? " " + r.n + " times" : " twice")).join(" and ") +
        ", so that chord is the one the ear will hear as home even if it is not the tonic.");
    }
    out.push(info.startsOnTonic
      ? "It starts on the tonic, so the first bar tells you where you are."
      : "It does not start on the tonic, so the first bar leans rather than settles \u2014 that is a choice, and it is a strong one under a chorus.");
    out.push(info.endsOnTonic
      ? "It ends on the tonic, so the loop closes and you can repeat it forever."
      : "It ends away from the tonic, so the loop hangs open at the join \u2014 good under a last line that does not resolve.");
    out.push("I did not choose this and I will not grade it. Transpose and rotate move it, the melody lane and the singability card read it, and the .cho export writes it out with the words.");
    return out.join("\n\n");
  }

  function activeProg() {
    computeChords();
    const d = chordState.data;
    if (!d) return { chords: [], name: "", why: "" };
    const cu = customParse();
    if (chordState.custom && cu && cu.ok) {
      const moved = cu.chords.map(c => K.transposeChord(c, chordState.offset));
      return { chords: K.rotateChords(moved, chordState.rot), name: "your progression",
        why: customWhy(cu.chords), matched: [], custom: true };
    }
    const base = d.progressions[chordState.prog] || { chords: [], name: "", why: "", matched: [] };
    const moved = base.chords.map(c => K.transposeChord(c, chordState.offset));
    return Object.assign({}, base, { chords: K.rotateChords(moved, chordState.rot) });
  }
  function activeKey() {
    const d = chordState.data;
    if (!d) return "—";
    const root = K.noteName(K.pc(d.tonic) + chordState.offset);
    return root + (d.minor ? " minor" : " major");
  }

  /* The chord data used to be computed as a side effect of drawing the chord
     panel, so anything that needed a progression without that panel on screen
     was reading whatever was left over. Compute on demand instead. */
  function computeChords() {
    if (chordState.data && !chordState.dirty) return chordState.data;
    const secs = A.blocks.map(b => ({ label: b.label, role: (b.autoLabel || "") + " " + b.label }));
    const gopt = genreResolved();
    /* hysteresis: a song that already has a key keeps it while the writer edits.
       Without this the whole tune re-notates every time a word changes length. */
    const prev = S.chordTonic ? { prevTonic: S.chordTonic, prevMinor: !!S.chordMinor } : {};
    chordState.data = A.emotion.top.length
      ? K.suggestChords(A.emotion, Object.assign({ sections: secs, genre: gopt }, prev))
      : K.suggestChords(Object.assign({ valence: .5, arousal: .4, top: [] }, prev), { sections: secs, genre: gopt });
    S.chordTonic = chordState.data.tonic;
    S.chordMinor = !!chordState.data.minor;
    chordState.dirty = false;
    // the progression choice depends on the new emotional read; the
    // transposition and rotation are the player's decisions and stay put
    if (chordState.prog >= chordState.data.progressions.length) chordState.prog = 0;
    chordState.chord = 0;
    return chordState.data;
  }

  function renderChords() {
    computeChords();
    const d = chordState.data;
    $("keyname").textContent = activeKey();
    // show the tempo you are actually playing; keep the suggestion in the tooltip
    $("bpm").textContent = curBpm();
    $("bpm").title = "suggested " + d.bpm + " BPM" + (userBpm ? " \u00b7 your setting: " + userBpm : "");
    $("capo").textContent = chordState.offset
      ? "Transposed " + (chordState.offset > 0 ? "+" : "") + chordState.offset + " semitone" + (Math.abs(chordState.offset) === 1 ? "" : "s") + " · " + d.capoNote
      : d.capoNote;
    $("feel").textContent = d.feel;
    $("keywhy").textContent = (A.totals.hits ? "" : "No lyric to read yet, so this is a starting palette, not a reading. ") + d.keyWhy;

    $("progbtns").innerHTML = d.progressions.map((p, i) => {
      const moved = K.rotateChords(p.chords.map(c => K.transposeChord(c, chordState.offset)), chordState.rot);
      const chips = (p.genrePick ? [`<span style="color:var(--teal)">genre fit</span>`] : [])
        .concat((p.matched || []).map(t => `<span>${t}</span>`));
      const tags = chips.length ? `<span class="match">${chips.join("")}</span>` : "";
      return `<button class="progbtn ${i === chordState.prog && !customActive() ? "on" : ""}" data-i="${i}">
        <b>${moved.join("  –  ")}</b>
        <span style="opacity:.65">${p.name}</span>
        ${tags}</button>`;
    }).join("");
    const p = activeProg();
    $("why").textContent = p.why;

    $("chordrow").innerHTML = p.chords.map((c, i) =>
      `<button class="chordbtn ${i === chordState.chord ? "on" : ""}" data-c="${i}">${c}</button>`).join("");

    const cur = p.chords[chordState.chord] || "C";
    $("voicingrt").textContent = `${cur} · guitar + piano`;
    $("diagrams").innerHTML =
      `<div class="diag"><div class="lbl">GUITAR</div>${guitarSVG(cur)}</div>` +
      `<div class="diag"><div class="lbl">PIANO</div>${pianoSVG(cur)}</div>`;
    $("tip").innerHTML = `<b>Colour:</b> ${d.colour}`;
    $("xinfo").textContent = chordState.rot || chordState.offset
      ? `start on ${p.chords[0]}` + (chordState.offset ? ` · key ${activeKey()}` : "")
      : "rotate to change which chord feels like home";

    // section map — one loop is loaded at a time, and the map says which
    const whereIdx = customWhereIndex();
    const mineLoaded = customActive() && whereIdx >= 0;
    if (customActive() && whereIdx < 0) {
      $("sectionmap").innerHTML = `<div class="empty" style="padding:0">Your progression is playing in every section, ` +
        `so there is no per-section map to draw. Pick one section under <b>plays in</b> to keep the map, ` +
        `or press <b>Back to suggestions</b> for the mapped version.</div>`;
    } else {
      const cu = mineLoaded ? customParse() : null;
      const mineChords = (cu && cu.ok)
        ? K.rotateChords(cu.chords.map(c => K.transposeChord(c, chordState.offset)), chordState.rot) : [];
      const rows = (d.sections || []).map((sec, i) => {
        const isMine = mineLoaded && i === whereIdx;
        const base = d.progressions[sec.prog];
        if (!isMine && !base) return "";
        const chords = isMine ? mineChords
          : K.rotateChords(base.chords.map(c => K.transposeChord(c, chordState.offset)), chordState.rot);
        const loaded = isMine || (!customActive() && sec.prog === chordState.prog);
        return `<button type="button" class="sect${loaded ? " loaded" : ""}" data-s="${i}" title="` +
          (loaded ? "this is what the player is looping" : "load this section's harmony") + `">
          <div class="lab">${esc(sec.label)}</div><div class="val">
          <div class="ch">${chords.join(" – ")}${isMine ? ' <span class="mine">your own</span>' : ""}</div>
          <div class="rs">${isMine ? "You put this here, so this is what the player is looping now." : sec.reason}</div>
          </div></button>`;
      }).join("");
      $("sectionmap").innerHTML = rows || `<div class="empty" style="padding:0">Write a couple of sections and I'll spread the progressions across them.</div>`;
    }

    /* the writer's own card: status, note, and the diatonic chips to click */
    const onCustom = customActive();
    const pc12 = $("pcard");
    if (pc12) pc12.classList.toggle("customon", onCustom);
    if ($("customstate")) {
      $("customstate").textContent = onCustom
        ? (whereIdx >= 0 ? "playing in " + String(d.sections[whereIdx].label || "one section").toLowerCase()
                         : "playing in every section")
        : (chordState.custom && customParse() && !customParse().ok ? "not readable yet" : "not in use");
    }
    const inp = $("customprog");
    if (inp && document.activeElement !== inp) {
      /* re-seed the box from the committed progression — but never over an
         unreadable draft, so a typo stays visible and fixable instead of
         vanishing under the writer's hands */
      const draftNow = String(inp.value || "");
      const parsedNow = draftNow.trim()
        ? K.parseProgression(draftNow, { tonic: d.tonic, minor: !!d.minor }) : null;
      if (!draftNow.trim() || (parsedNow && parsedNow.ok)) inp.value = String(S.customProg || "");
    }
    if ($("customoff")) $("customoff").hidden = !chordState.custom;
    const note = $("customnote");
    if (note) {
      /* the box is a draft; the player reads the last progression that parsed.
         A typo must never change what is coming out of the speakers. */
      const draftText = String((inp && inp.value) || S.customProg || "");
      const dv = draftText.trim()
        ? K.parseProgression(draftText, { tonic: d.tonic, minor: !!d.minor })
        : null;
      const committed = String(S.customProg || "").trim();
      if (!draftText.trim()) {
        note.className = "cnote";
        note.textContent = "Type your own loop (two to eight chords) or click a degree below. " +
          "Chord names stay where you put them; degrees follow the key.";
      } else if (!dv || !dv.ok) {
        note.className = "cnote bad";
        note.textContent = ((dv && dv.error) || "That is not a progression I can read.") +
          (onCustom && committed ? "  Still playing " + committed + "." : "");
      } else {
        note.className = "cnote";
        const info = K.describeProgression(dv.chords, d.tonic, !!d.minor);
        note.textContent = dv.chords.join(" \u2013 ") + "  \u00b7  " + info.degrees.join(" \u2013 ") +
          " in " + inKeyName() +
          (onCustom && dv.chords.join(" ") === committed ? "  \u00b7  playing now" : "  \u00b7  press Use it to play this");
      }
    }
    /* where the loop plays: every section, or one of the sections the draft has */
    const cw = $("cwhere");
    if (cw) {
      const secs = d.sections || [];
      cw.hidden = !secs.length;
      const wsig = secs.map(sec => sec.label).join("|") + "#" + whereIdx;
      if (cw.dataset.sig !== wsig) {
        cw.dataset.sig = wsig;
        cw.innerHTML = secs.length
          ? `<span class="wlab">plays in</span>` +
            `<button type="button" class="wbtn ${whereIdx < 0 ? "on" : ""}" data-w="">every section</button>` +
            secs.map((sec, i) => `<button type="button" class="wbtn ${whereIdx === i ? "on" : ""}" data-w="${i}">${sec.label}</button>`).join("")
          : "";
      }
      [...cw.querySelectorAll(".wbtn")].forEach(b => b.onclick = () => {
        S.customWhere = String(b.dataset.w || "");
        const cu2 = customParse();
        if (cu2 && cu2.ok) { chordState.custom = true; chordState.chord = 0; }
        persistChords(); renderChords();
      });
    }

    const chips = $("cdegchips");
    const chipSig = (d.tonic || 0) + (d.minor ? "m" : "M");
    if (chips && chips.dataset.sig !== chipSig) {
      chips.dataset.sig = chipSig;
      const toks = d.minor ? ["i", "ii\u00b0", "III", "iv", "v", "VI", "VII"]
                           : ["I", "ii", "iii", "IV", "V", "vi", "vii\u00b0"];
      chips.innerHTML = toks.map(t => {
        const c = K.parseProgression(t + " " + t, { tonic: d.tonic, minor: !!d.minor });
        const name = (c.ok && c.chords[0]) || "";
        return `<button type="button" class="cdeg" data-t="${t}" title="${name}">${t}</button>`;
      }).join("");
      [...chips.children].forEach(b => b.onclick = () => {
        const cur = String($("customprog").value || "").trim();
        $("customprog").value = (cur ? cur + " " : "") + b.dataset.t;
        customCommit(false);
      });
    }
    if (chips) [...chips.children].forEach(b => b.onclick = () => {
      const cur = String($("customprog").value || "").trim();
      $("customprog").value = (cur ? cur + " " : "") + b.dataset.t;
      customCommit(false);
    });

    [...document.querySelectorAll(".progbtn")].forEach(b => b.onclick = () => {
      chordState.prog = +b.dataset.i; chordState.chord = 0;
      if (chordState.custom) { chordState.custom = false; persistChords(); }
      renderChords();
    });
    [...document.querySelectorAll("#sectionmap .sect")].forEach(b => b.onclick = () => {
      const i = parseInt(b.dataset.s, 10);
      const sec = ((chordState.data && chordState.data.sections) || [])[i];
      if (!sec) return;
      if (customActive() && customWhereIndex() === i) return;   /* already looping it */
      chordState.custom = false;
      chordState.prog = sec.prog || 0;
      chordState.chord = 0;
      persistChords(); renderChords();
    });
    [...document.querySelectorAll(".chordbtn")].forEach(b => b.onclick = () => {
      chordState.chord = +b.dataset.c; renderChords();
    });
    [...document.querySelectorAll("#xform button")].forEach(b => b.onclick = () => {
      const x = b.dataset.x;
      if (x === "rot") chordState.rot = (chordState.rot + 1) % 4;
      else if (x === "0") { chordState.rot = 0; chordState.offset = 0; }
      else chordState.offset = Math.max(-6, Math.min(6, chordState.offset + parseInt(x, 10)));
      chordState.chord = 0;
      persistChords();
      renderChords();
    });
    updatePlayer();
    renderMelody();
    renderSing();
  }


  /* ================= the built-in tune ================= */
  /* Melody is stored as scale degrees above the tonic, not as pitches, so it
     transposes itself into whatever key the chord engine lands on. Four bars,
     one chord per bar, eighth-note grid. */
  /* the melody library lives in proto/melody.js: twelve written tunes, eight
     outlines and eight rhythms to write new ones from, and a memory of the
     outlines this writer has already used */
  const MEL = window.KUJO_MELODY;
  const TUNES = {};
  ((MEL && MEL.BANK) || []).forEach(function (t) { TUNES[t.name] = t; });

  let lastFit = "";
  let autofitSig = "";
  function melNotes() { return S.melody || []; }

  function tonicPc() {
    computeChords();
    if (!chordState.data) return 0;
    return K.pc(K.noteName(K.pc(chordState.data.tonic) + chordState.offset));
  }

  /* the picker: written tunes grouped by mode (this song's mode first), then
     the shapes a new tune can be written in, then your own */
  let selMode = null;
  function fillTuneSel() {
    const sel = $("tunesel");
    if (!sel || !MEL) return;
    const dark = !!(chordState.data && chordState.data.minor);
    const label = n => TUNES[n].character;
    if (selMode !== dark || !sel.options.length) {
      selMode = dark;
      const mine = Object.keys(TUNES).filter(n => !!TUNES[n].minor === dark);
      const theirs = Object.keys(TUNES).filter(n => !!TUNES[n].minor !== dark);
      const opt = n => `<option value="t:${n}">${n} \u2014 ${label(n)}</option>`;
      const shapes = MEL.CONTOUR_IDS.map(id => `<option value="s:${id}">${MEL.CONTOURS[id].label}</option>`).join("");
      sel.innerHTML =
        '<optgroup label="Written tunes \u2014 ' + (dark ? "minor, like this song" : "major, like this song") + '">' +
          mine.map(opt).join("") + '</optgroup>' +
        '<optgroup label="Written tunes \u2014 ' + (dark ? "major" : "minor") + '">' +
          theirs.map(opt).join("") + '</optgroup>' +
        '<optgroup label="Write a new one">' +
          '<option value="genre">Any shape \u2014 let the genre decide</option>' + shapes +
        '</optgroup>' +
        '<option value="custom">Your own</option>';
      sel.onchange = () => {
        const v = sel.value;
        if (v === "genre") { S.melShape = null; writeTune(null); }
        else if (v.indexOf("s:") === 0) writeTune(v.slice(2));
        else if (v.indexOf("t:") === 0) loadTune(v.slice(2));
        setTuneSel();
      };
    }
    setTuneSel();
  }
  function setTuneSel() {
    const sel = $("tunesel");
    if (sel) sel.value = TUNES[S.tune] ? "t:" + S.tune : "custom";
  }

  function loadTune(name) {
    const t = TUNES[name];
    S.melody = ((t && t.notes) || []).map(function (n) { return { bar: n.bar, beat: n.beat, deg: n.deg }; });
    S.tune = name;
    // the built-in tunes were written in one mode each; move them into the
    // key this song is actually in instead of handing you a clash
    fitCurrentMelody(name, true);
    ensureOctave();
  }

  /* Write a tune instead of loading one.
     contour: one of the library's outlines, or null for "the genre decides".
     Every press writes a different tune from the same materials, and the
     outlines already used in this project are skipped where it can manage it. */
  function writeTune(contour) {
    if (!MEL || !chordState.data) return;
    const G = window.KUJO_GENRES;
    const g = genreResolved();
    const prof = G ? G.melody(g ? g.genre : "pop") : null;
    const chords = playChords();
    if (contour) S.melShape = contour;
    const seed = (S.genreVar || 1);
    const before = melodyMemory();
    const r = MEL.write({
      seed: seed, bars: Math.max(2, chords.length), minor: !!chordState.data.minor,
      chords: chords, tonicPc: tonicPc(), profile: prof,
      contour: S.melShape || null, avoid: before
    });
    S.melody = r.notes;
    S.tune = "custom";
    S.lastShape = r.shape;
    S.genreVar = seed + 1;
    S.used = rememberMelody(r.signature);
    ensureOctave();
    lastFit = "Wrote a " + (g ? g.genreName + " " : "") + "tune \u2014 the shape it took is described below. " +
      "Press \u21bb Another for a different one in the same shape.";
    void before;
    persist(); renderMelody(); updatePlayer();
  }

  /* put every note that is outside the key, or clashing with the chord under a
     strong beat, onto the nearest note that fits */
  function fitCurrentMelody(name, quiet) {
    if (!chordState.data) return 0;
    const r = K.fitMelody(melNotes(), {
      minor: !!chordState.data.minor, chords: playChords(), tonicPc: tonicPc()
    });
    S.melody = r.notes;
    if (r.changes.length) S.tune = "custom";
    persist();
    const t = name ? TUNES[name] : null;
    const modeClash = t && (!!t.minor !== !!chordState.data.minor);
    const sameMode = Object.keys(TUNES).filter(n => !!TUNES[n].minor === !!chordState.data.minor).join(", ");
    lastFit = r.changes.length
      ? (modeClash
          ? name + " is a " + (t.minor ? "minor" : "major") + " tune and this song is " + (chordState.data.minor ? "minor" : "major") +
            ", so " + r.changes.length + " note" + (r.changes.length > 1 ? "s" : "") + " moved to fit it. " +
            "The " + (chordState.data.minor ? "minor" : "major") + " tunes are " + sameMode + "."
          : (name ? name + " was written in another key. " : "")) +
        (modeClash ? "" : "Fitted " + r.changes.length + " note" + (r.changes.length > 1 ? "s" : "") + " to this one: ") +
        r.changes.slice(0, 3).map(function (c) {
          return "bar " + (c.bar + 1) + " " + K.degreeLabel(c.from, chordState.data.minor) + "\u2192" +
            K.degreeLabel(c.to, chordState.data.minor);
        }).join(", ") + (r.changes.length > 3 ? "\u2026" : "") + "."
      : (name ? name + " already fits this key." : "Every note already belongs to the key and the chords under it.");
    renderMelody(); updatePlayer();
    return r.changes.length;
  }

  /* lane notes -> what the audio engine wants (with a duration for each note) */
  function melodyForAudio() {
    const notes = melNotes().slice().sort(function (a, b) { return a.bar - b.bar || a.beat - b.beat; });
    const oct = S.melOct || 0;
    const out = [];
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i], nx = notes[i + 1];
      let dur = (nx && nx.bar === n.bar) ? nx.beat - n.beat : 4 - n.beat;
      if (!(dur > 0)) dur = 0.5;
      out.push({ bar: n.bar, beat: n.beat, deg: n.deg, dur: Math.max(0.5, dur), oct: oct });
    }
    return out;
  }

  /* Put the tune where this voice actually lives. The melody's register is
     arbitrary \u2014 shifting it by whole octaves keeps the key and the chords
     exactly where they are, which is what a singer does when a song sits low. */
  /* choose the octave the whole tune sits in for this voice: no note outside
     what the singer can reach if we can help it, then closest to the sweet spot */
  function autoOctave() {
    const notes = melNotes();
    if (!notes.length || !chordState.data) return 0;
    const prof = K.VOICE[S.voice || "tenor"] || K.VOICE.tenor;
    const base = tonicPc() + 48;
    const degs = notes.map(n => n.deg).sort((a, b) => a - b);
    const med = degs[Math.floor(degs.length / 2)];
    const lo = degs[0], hi = degs[degs.length - 1];
    const centre = (prof.sweet[0] + prof.sweet[1]) / 2;
    const opts = [0, -12, 12];
    const inside = (o, a, b) => base + lo + o >= a && base + hi + o <= b;
    const sweet = opts.filter(o => inside(o, prof.sweet[0], prof.sweet[1]));
    if (sweet.length) return sweet[0];
    const reach = opts.filter(o => inside(o, prof.lo, prof.hi));
    if (reach.length) return reach[0];
    let best = 0, bestD = 1e9;
    opts.forEach(o => {
      const d = Math.abs(base + med + o - centre);
      if (d < bestD) { bestD = d; best = o; }
    });
    return best;
  }

  /* if the tune as written now sits outside the chosen voice, move the octave
     once so it can actually be sung. Never touches a melody that fits. */
  function ensureOctave() {
    const notes = melNotes();
    if (!notes.length || !chordState.data) return;
    const prof = K.VOICE[S.voice || "tenor"] || K.VOICE.tenor;
    const base = tonicPc() + 48 + (S.melOct || 0);
    const ds = notes.map(n => n.deg);
    const lo = base + Math.min.apply(null, ds), hi = base + Math.max.apply(null, ds);
    if (hi > prof.hi || lo < prof.lo) S.melOct = autoOctave();
  }

  function genreResolved() {
    if (!genreState.g || !window.KUJO_GENRES) return null;
    return window.KUJO_GENRES.resolve(genreState.g, genreState.sub);
  }

  function playChords() {
    const p = activeProg();
    if (!p) return [];
    return K.rotateChords(p.chords.map(c => K.transposeChord(c, chordState.offset)), chordState.rot);
  }

  function curBpm() {
    if (userBpm) return userBpm;
    return (chordState.data && chordState.data.bpmNum) || 96;
  }

  function patternFor() {
    const g = genreResolved();
    return (g && g.pat) || (chordState.data && chordState.data.feel && /finger/i.test(chordState.data.feel) ? "fingerpick" : "strum");
  }

  /* the groove the player should use: the genre's, or a plain backbeat when no
     genre is picked. Derived here so the card can describe it and the player can
     play it from the same object. */
  function grooveFor() {
    const D = window.KUJO_DRUMS;
    if (!D) return null;
    const g = genreResolved();
    return D.resolve(g ? g.genre : (genreState.g || null));
  }

  /* the guitar technique the genre calls for */
  function guitarFor() {
    const G = window.KUJO_GUITAR;
    if (!G) return null;
    const g = genreResolved();
    return G.resolve(g ? g.genre : (genreState.g || null));
  }

  /* the piano comping the genre calls for */
  function bassFor() {
    const B = window.KUJO_BASS;
    if (!B) return null;
    const g = genreResolved();
    return B.resolve(g ? g.genre : (genreState.g || null));
  }

  function pianoFor() {
    const P = window.KUJO_PIANO;
    if (!P) return null;
    const g = genreResolved();
    return P.resolve(g ? g.genre : (genreState.g || null));
  }

  function playOpts() {
    const d = chordState.data;
    const tonicName = K.noteName(K.pc(d.tonic) + chordState.offset);
    return {
      chords: playChords(), bpm: curBpm(), pattern: patternFor(),
      instrument: inst, melody: melOn, drums: drumOn, groove: grooveFor(), guitar: guitarFor(),
      pianoPattern: pianoFor(), bass: bassFor(),
      melodyNotes: melodyForAudio(), tonicPc: K.pc(tonicName)
    };
  }

  function updatePlayer() {
    if (!chordState.data || !$("bpmnow")) return;
    $("bpmnow").textContent = curBpm();
    const g = genreResolved();
    if ($("groovenote")) {
      const D = window.KUJO_DRUMS;
      const gr = grooveFor();
      $("groovenote").innerHTML = !D || !gr
        ? ""
        : `<b>Drums:</b> ${drumOn ? "" : "<span class=\"off\">off \u2014 tick Drums to hear it \u00b7 </span>"}` +
          `${gr.name}${g ? "" : " \u00b7 no genre picked"}` +
          `<span style="color:#4f565f"> \u2014 ${gr.says}.</span>` +
          `<span class="off"> ${curBpm()} BPM${gr.swing ? " \u00b7 shuffle " + Math.round(gr.swing * 100) + "%" : ""}` +
          `${gr.fills.length ? " \u00b7 fill every 4th bar" : ""}.</span>`;
    }
    if ($("bassnote")) {
      const BA = window.KUJO_BASS;
      const pat = bassFor();
      $("bassnote").innerHTML = !BA || !pat
        ? ""
        : `<b>Bass:</b> ${pat.name}` +
          `<span style="color:#4f565f"> \u2014 ${pat.says}</span>` +
          `<span class="off"> ${pat.swing ? "\u00b7 shuffle " + Math.round(pat.swing * 100) + "% " : ""}` +
          `\u00b7 one note at a time, an octave under the chord.</span>`;
    }
    if ($("guitarnote")) {
      const GU = window.KUJO_GUITAR;
      const pat = guitarFor();
      $("guitarnote").innerHTML = !GU || !pat
        ? ""
        : `<b>Guitar:</b> ${pat.name}` +
          `<span style="color:#4f565f"> \u2014 ${pat.says}</span>` +
          `<span class="off"> ${pat.swing ? "\u00b7 shuffle " + Math.round(pat.swing * 100) + "% " : ""}` +
          `\u00b7 ${inst === "piano" ? "guitar is off \u2014 switch to Guitar or Both" : "played with the chord shapes above"}.</span>`;
    }
    if ($("pianonote")) {
      const PN = window.KUJO_PIANO;
      const pat = pianoFor();
      $("pianonote").innerHTML = !PN || !pat
        ? ""
        : `<b>Piano:</b> ${pat.name}` +
          `<span style="color:#4f565f"> \u2014 ${pat.says}</span>` +
          `<span class="off"> ${pat.swing ? "\u00b7 shuffle " + Math.round(pat.swing * 100) + "% " : ""}` +
          `\u00b7 ${inst === "guitar" ? "piano is off \u2014 switch to Piano or Both" : "played as the nearest inversion of the chord above"}.</span>`;
    }
    $("pnote").innerHTML =
      `<b style="color:var(--mut)">${S.tune === "custom" ? "Your melody" : S.tune}</b> is written in scale ` +
      `degrees, so it rewrites itself into whatever key you choose. Play it, then change the progression ` +
      `underneath: the same notes land differently, which is how you pick a chord that supports a melody ` +
      `instead of fighting it. Edit the notes in the Melody card below.` +
      (g ? `<br><span style="color:var(--dim)">Playing: ${g.genreName}${g.sub ? " / " + g.sub : ""} &middot; ${g.bpm[0]}&ndash;${g.bpm[1]} BPM &middot; ${patternFor()} pattern</span>` : "");
    if ($("playbtn")) $("playbtn").innerHTML = KujoAudio.isPlaying() ? "&#9632; Stop" : "&#9654; Play";
    if ($("playbtn")) $("playbtn").classList.toggle("on", KujoAudio.isPlaying());

    if (KujoAudio.isPlaying()) {
      const sig = JSON.stringify(playOpts());
      if (sig !== playSig) { playSig = sig; KujoAudio.play(playOpts()); }
    } else {
      const wsig = playChords().join(",") + "|" + patternFor() + "|" +
        (pianoFor() ? pianoFor().name : "") + "|" + (guitarFor() ? guitarFor().name : "") +
        "|" + (bassFor() ? bassFor().name : "") + "|" + inst;
      if (wsig !== warmedSig) {
        warmedSig = wsig;
        KujoAudio.warm(playChords(), patternFor(), { pianoPattern: pianoFor(), guitar: guitarFor(), instrument: inst, bass: bassFor() });
      }
    }
  }

  function highlight(i) {
    const btns = document.querySelectorAll(".chordbtn");
    for (let k = 0; k < btns.length; k++) btns[k].classList.toggle("on", k === i);
    const cs = playChords();
    $("nowbar").textContent = "PLAYING  " + (cs[i] || "") + "   bar " + (i + 1) + " of " + cs.length;
  }

  function togglePlay() {
    if (KujoAudio.isPlaying()) {
      KujoAudio.stop();
      $("nowbar").textContent = "";
      renderChords();
    } else {
      playSig = JSON.stringify(playOpts());
      const ok = KujoAudio.play(playOpts());
      if (!ok) { $("nowbar").textContent = "AUDIO UNAVAILABLE IN THIS WINDOW"; return; }
      renderChords();
    }
  }

  function wirePlayer() {
    if (!$("playbtn")) return;
    $("playbtn").onclick = togglePlay;
    KujoAudio.setOnChord(highlight);

    /* volume: applied immediately, remembered on release rather than on every
       pixel of the drag */
    const volEl = $("vol");
    if (volEl) {
      const level = (S.vol == null ? 75 : S.vol);
      volEl.value = String(level);
      KujoAudio.setVolume(level / 100);
      volEl.addEventListener("input", () => { KujoAudio.setVolume(+volEl.value / 100); });
      volEl.addEventListener("change", () => {
        S.vol = +volEl.value;
        KujoAudio.setVolume(S.vol / 100);
        persist();
      });
    }

    [...document.querySelectorAll("#instseg button")].forEach(b => {
      b.onclick = () => {
        inst = b.dataset.i;
        [...document.querySelectorAll("#instseg button")].forEach(x => x.classList.toggle("on", x.dataset.i === inst));
        playSig = null; updatePlayer();
      };
    });
    $("togmel").onchange = e => { melOn = e.target.checked; playSig = null; updatePlayer(); };
    $("togdrum").onchange = e => { drumOn = e.target.checked; playSig = null; updatePlayer(); };
    [...document.querySelectorAll("#tempobox button")].forEach(b => {
      b.onclick = () => {
        userBpm = Math.max(50, Math.min(200, curBpm() + parseInt(b.dataset.t, 10)));
        playSig = null; persistChords(); updatePlayer();
        $("bpm").textContent = chordState.data
          ? (chordState.data.bpm + "") : "";
      };
    });
  }

  /* ================= melody lane ================= */
  let melCells = new Map();      // "bar|beat|deg" -> cell element, rebuilt with the grid
  let lastDeg = null;            // the cell a click started on, when it held a note
  function renderMelody() {
    const grid = $("melgrid");
    if (!grid || !chordState.data) return;
    const chords = playChords();
    const bars = Math.max(1, chords.length);
    const dark = !!chordState.data.minor;

    // The stock tunes were written in the mode their chord pattern implies. The
    // first time the lane is drawn for a song in another key, move them into it
    // and say so, instead of letting the writer hear a clash and hunt for it.
    if (TUNES[S.tune]) {
      const sig = tonicPc() + ":" + (dark ? "m" : "M") + ":" + chords.join(",");
      if (autofitSig !== sig) {
        autofitSig = sig;
        let name = S.tune, why = "";
        // the stock tunes come in pairs, one per mode. If this song is in the
        // other mode, start on the tune that was written for it rather than
        // rewriting the one that wasn't.
        if (!!TUNES[name].minor !== dark) {
          const alt = Object.keys(TUNES).find(n => !!TUNES[n].minor === dark);
          if (alt) {
            why = "This song is in a " + (dark ? "minor" : "major") + " key, so the lane opened " +
              alt + " (a " + (dark ? "minor" : "major") + " tune) instead of " + name + ". ";
            name = alt;
            S.tune = alt;
            S.melody = TUNES[alt].notes.map(n => ({ bar: n.bar, beat: n.beat, deg: n.deg }));
          }
        }
        const r = K.fitMelody(melNotes(), { minor: dark, chords: chords, tonicPc: tonicPc() });
        if (r.changes.length || why) {
          S.melody = r.notes;
          persist();
          lastFit = why + (r.changes.length
            ? r.changes.length + " note" + (r.changes.length > 1 ? "s were" : " was") +
              " moved to sit in this key. Press Fit to key any time to do the same by hand."
            : "");
        }
      }
    }

    const has = {};
    melNotes().forEach(n => { has[n.bar + ":" + n.beat + ":" + n.deg] = 1; });

    let head = '<div class="sp"></div>';
    for (let b = 0; b < bars; b++) head += `<div class="b">${chords[b] || ""}</div>`;
    $("melhead").innerHTML = head;

    let html = "";
    for (let deg = 12; deg >= 0; deg--) {
      const keyed = K.inKey(deg, dark);
      html += `<div class="melrow"><div class="deg ${keyed ? "nat" : "out"}" ` +
        `title="${keyed ? "in the key of this song" : "outside the key \u2014 it will sound wrong against these chords"}">` +
        `${K.degreeLabel(deg, dark)}</div>`;
      for (let b = 0; b < bars; b++) {
        const role = K.degreeRole(deg, chords[b] || "C", tonicPc(), dark);
        for (let e = 0; e < 8; e++) {
          const beat = e * 0.5;
          const on = has[b + ":" + beat + ":" + deg];
          html += `<div class="mcell ${e === 7 ? "barend" : ""} ${keyed ? "" : "off"} ${on ? "on " + role.role : ""}"` +
            ` data-bar="${b}" data-beat="${beat}" data-deg="${deg}"` +
            (on ? ` title="${role.text}"` : "") + `></div>`;
        }
      }
      html += "</div>";
    }
    grid.innerHTML = html;
    /* F7: keep a handle on each cell so a click can repaint the two cells it
       touched instead of rebuilding all 416. Placing a note by ear is the most
       repeated action in the app; it should not cost a whole grid. */
    melCells = new Map();
    [...grid.querySelectorAll(".mcell")].forEach(el => {
      melCells.set(el.dataset.bar + "|" + el.dataset.beat + "|" + el.dataset.deg, el);
    });
    grid.onclick = ev => {
      const c = ev.target.closest(".mcell");
      if (!c) return;
      toggleNote(+c.dataset.bar, +c.dataset.beat, +c.dataset.deg);
    };

    fillTuneSel();
    if ($("octnow")) $("octnow").textContent = (S.melOct ? ((S.melOct > 0 ? "+" : "\u2212") + Math.abs(S.melOct) / 12) : "0");
    if ($("melplay")) $("melplay").innerHTML = KujoAudio.isPlaying() ? "&#9632; Stop" : "&#9654; Play with chords";
    melodyReadout(chords);
  }

  /* one cell, redrawn from the data rather than from a fresh grid */
  function paintCell(bar, beat, deg) {
    const c = melCells.get(bar + "|" + beat + "|" + deg);
    if (!c || !chordState.data) return false;
    const dark = !!chordState.data.minor;
    const keyed = K.inKey(deg, dark);
    const on = melNotes().some(n => n.bar === bar && n.beat === beat && n.deg === deg);
    const role = K.degreeRole(deg, playChords()[bar] || "C", tonicPc(), dark);
    c.className = "mcell" + (beat === 3.5 ? " barend" : "") + (keyed ? "" : " off") +
      (on ? " on " + role.role : "");
    if (on) c.setAttribute("title", role.text); else c.removeAttribute("title");
    return true;
  }

  function toggleNote(bar, beat, deg) {
    const i = melNotes().findIndex(n => n.bar === bar && n.beat === beat && n.deg === deg);
    lastDeg = i >= 0 ? deg : null;
    if (i >= 0) { S.melody.splice(i, 1); lastFit = ""; S.lastShape = null; }
    else {
      // "in key only" is on by default: a click on a row outside the key lands
      // on the nearest note that belongs to it, and says so
      if (S.keyLock !== false && chordState.data && !K.inKey(deg, chordState.data.minor)) {
        const snapped = K.nearestInKey(deg, chordState.data.minor);
        lastFit = "Moved " + K.degreeLabel(deg, chordState.data.minor) + " to " +
          K.degreeLabel(snapped, chordState.data.minor) + " \u2014 " + K.degreeLabel(deg, chordState.data.minor) +
          " is outside the key. Untick \u201cin key only\u201d to place it anyway.";
        deg = snapped;
      } else { lastFit = ""; S.lastShape = null; }
      S.melody = melNotes().filter(n => !(n.bar === bar && n.beat === beat)); // one note per slot
      S.melody.push({ bar: bar, beat: beat, deg: deg });
    }
    S.tune = "custom";
    playSig = null;
    persist();
    /* repaint only what changed; the grid itself is untouched. Anything that
       depends on the whole melody — the range, the readout — is text, and is
       still rebuilt cheaply. */
    const painted = paintCell(bar, beat, deg);
    const repainted = lastDeg === null ? true : paintCell(bar, beat, lastDeg);
    if (!painted || !repainted) renderMelody();
    else { setTuneSel(); melodyReadout(playChords()); updatePlayer(); }
  }

  function melodyReadout(chords) {
    const el = $("melread");
    if (!el) return;
    const notes = melNotes().slice().sort((a, b) => a.bar - b.bar || a.beat - b.beat);
    const dark = chordState.data ? !!chordState.data.minor : false;
    if (!notes.length) {
      el.innerHTML = "No notes yet. Load one of the written tunes from the dropdown, ask for one to be written " +
        "in a shape you choose, or click squares to place your own " +
        "&mdash; each row is a scale degree, each column an eighth note.";
      return;
    }
    const base = tonicPc() + (S.melOct || 0);
    const midiOf = deg => base + 48 + deg;
    const nameOf = deg => K.noteName(midiOf(deg) % 12) + (Math.floor(midiOf(deg) / 12) - 1);

    let tone = 0, tens = 0, pass = 0, outKey = 0;
    notes.forEach(n => {
      const r = K.degreeRole(n.deg, chords[n.bar] || "C", tonicPc(), dark);
      if (r.role === "tone") tone++;
      else if (r.role === "tension") tens++;
      else if (r.role === "out") outKey++;
      else pass++;
    });

    const degs = notes.map(n => n.deg);
    const lo = Math.min.apply(null, degs), hi = Math.max.apply(null, degs);
    const span = hi - lo;
    const SPAN = { 0: "unison", 1: "minor 2nd", 2: "2nd", 3: "minor 3rd", 4: "major 3rd", 5: "4th",
                   6: "tritone", 7: "5th", 8: "minor 6th", 9: "major 6th", 10: "minor 7th", 11: "major 7th", 12: "octave" };
    const spanName = span > 12 ? "more than an octave" : SPAN[span];

    let warn = "";
    for (let i = 1; i < notes.length; i++) {
      const jump = Math.abs(notes[i].deg - notes[i - 1].deg);
      if (jump > 9) {
        const iv = { 10: "a minor 7th", 11: "a major 7th", 12: "an octave" }[jump] || (jump + " semitones");
        warn = ` <span class="warn">Bar ${notes[i].bar + 1} leaps ${iv} \u2014 hard to hit cold; give it a breath or a run-up.</span>`;
        break;
      }
    }
    const emptyBars = [];
    for (let b = 0; b < chords.length; b++) if (!notes.some(n => n.bar === b)) emptyBars.push(b + 1);

    const offKey = notes.filter(n => !K.inKey(n.deg, dark)).length;
    const clash = notes.filter(n => {
      if (n.beat !== 0) return false;
      const r = K.degreeRole(n.deg, chords[n.bar] || "C", tonicPc(), dark);
      return r.role !== "tone";
    }).length;
    const prof = K.VOICE[S.voice || "tenor"] || K.VOICE.tenor;
    const ml = midiOf(lo), mh = midiOf(hi);
    const rangeLine = (mh > prof.hi || ml < prof.lo)
      ? `<br><span class="warn">That range runs outside what a ${prof.name} can comfortably sing ` +
        `(${prof.note}). Press the <b>&minus;</b> or <b>+</b> octave button above the lane, or use the voice picker.</span>`
      : "";
    const memoryLine = (S.tune === "custom" && (S.used || []).length > 2)
      ? `<br><span style="color:#4f565f">${(S.used || []).length} outlines are in Kujo\u2019s memory on this machine, and that list survives new songs. New tunes steer away from the shapes you have already used, so you are not handed the same melody under a new title.</span>`
      : "";
    const keyLine = (offKey || clash)
      ? `<br><span class="warn">${offKey ? offKey + " of " + notes.length + " notes are outside the key" : ""}` +
        `${offKey && clash ? "; " : ""}${clash ? clash + " land on a downbeat that the chord does not contain" : ""}. ` +
        `That is what sounds out of tune or off the chords \u2014 press <b>Fit to key</b>.</span>`
      : (notes.length ? `<br><span style="color:#6fa89b">Every note is in the key, and every downbeat is a note the chord contains` +
        (tens > 0 ? `; the notes in between are off-beat colour, which is where passing notes belong` : "") + `.</span>` : "");
    el.innerHTML = (lastFit ? `<span style="color:#c9a86a">${lastFit}</span><br>` : "") +
      `<b>${notes.length} note${notes.length === 1 ? "" : "s"}</b> &middot; ${tone} chord tone${tone === 1 ? "" : "s"}, ` +
      `${pass} passing, ${tens} tension` +
      (outKey ? `, <span class="warn">${outKey} outside the key</span>` : "") +
      `. Range ${nameOf(lo)}&ndash;${nameOf(hi)} (${spanName}).` + warn +
      (emptyBars.length && notes.length < 6 ? ` Bar${emptyBars.length > 1 ? "s " : " "}${emptyBars.join(", ")} ${emptyBars.length > 1 ? "are" : "is"} empty &mdash; a rest there gives the voice somewhere to breathe.` : "") +
      (tone === 0 ? ` <span class="warn">No chord tones at all — every note is ${outKey ? "outside the key or " : ""}passing over the harmony. That can be deliberate, but check it's what you meant.</span>`
        : (clash > 0 && tone / notes.length < 0.4 ? ` Most of the strong beats sit outside the harmony below them, which is either the tension you want or a sign these chords aren't the ones for this tune.` : "")) +
      (TUNES[S.tune] ? ` <span style="color:var(--dim)">${S.tune} is written for ${TUNES[S.tune].fits}.</span>` : "") +
      (S.tune === "custom" && S.lastShape
        ? ` <span style="color:var(--dim)">Shape: ${S.lastShape.contourLabel.toLowerCase()} \u2014 ${S.lastShape.contourSays}; ` +
          `${S.lastShape.rhythmLabel}; ${S.lastShape.deviceSays}.</span>` : "") +
      rangeLine + keyLine + memoryLine;
  }

  function wireMelody() {
    if (!$("melgrid")) return;
    fillTuneSel();
    if ($("melfit")) $("melfit").onclick = () => fitCurrentMelody();
    if ($("melvar")) $("melvar").onclick = () => writeTune(S.melShape || null);
    if ($("mellock")) {
      $("mellock").checked = S.keyLock !== false;
      $("mellock").onchange = () => { S.keyLock = $("mellock").checked; persist(); };
    }
    $("melclear").onclick = () => {
      S.melody = []; S.tune = "custom"; playSig = null; lastFit = ""; S.lastShape = null;
      persist(); renderMelody(); updatePlayer();
    };
    $("melplay").onclick = togglePlay;
    [...document.querySelectorAll(".octbtn")].forEach(btn => {
      btn.onclick = () => {
        S.melOct = Math.max(-24, Math.min(24, (S.melOct || 0) + parseInt(btn.dataset.o, 10)));
        playSig = null;
        persist(); renderMelody(); updatePlayer(); renderSing && renderSing();
      };
    });
    if (!S.melody.length && TUNES[S.tune]) {
      S.melody = TUNES[S.tune].notes.map(n => ({ bar: n.bar, beat: n.beat, deg: n.deg }));
    }
  }

  /* ================= rhyme finder ================= */
  function copyText(t) {
    try { if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(t); return true; } } catch (e) {}
    try {
      const ta = document.createElement("textarea");
      ta.value = t; ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select(); document.execCommand("copy"); ta.remove(); return true;
    } catch (e) { return false; }
  }

  function renderRhyme(word) {
    const out = $("rout");
    if (!out) return;
    const w = String(word || "").trim().replace(/[^A-Za-z'\-]/g, "");
    if (!w) { out.innerHTML = ""; return; }
    const r = K.rhymesForWord(w, { limit: 30 });
    if (!r.ok) {
      const guessed = r.why === "guessed";
      out.innerHTML = `<div class="rgroup"><div class="hint" style="margin:0">` +
        (guessed
          ? `<b style="color:var(--mut)">${w}</b> isn't in the pronunciation dictionary \u2014 I can only guess its ` +
            `sound from spelling, and rhymes built on a guess would mislead you. Try the word it resembles, or a ` +
            `different line ending.`
          : `<b style="color:var(--mut)">${w}</b> is not in the pronunciation dictionary, so I cannot rhyme it by ` +
            `sound. Names and coinages usually are not listed.`) +
        `</div></div>`;
      return;
    }
    const grp = (label, note, arr, cls) => arr.length
      ? `<div class="rgroup"><div class="rlab">${label} <b>${note}</b></div><div class="rchips">` +
        arr.map(x => `<button class="rchip ${cls || ""}" data-w="${x.w}">${x.w}<i>${x.syl}</i></button>`).join("") +
        `</div></div>` : "";
    out.innerHTML =
      `<div class="rgroup"><div class="rlab">Sound <b>${r.tail}</b> &mdash; the part that rhymes`
        + `<span style="float:right;text-transform:none;letter-spacing:0">${r.perfect.length} perfect</span></div></div>` +
      grp("Perfect", "same vowel, same ending", r.perfect.slice(0, 24), "perfect") +
      grp("Family", "related vowel, same ending", r.family.slice(0, 12)) +
      grp("Slant", "same vowel, near ending", r.assonance.slice(0, 12));
    out.querySelectorAll(".rchip").forEach(b => {
      b.onclick = () => {
        copyText(b.dataset.w);
        b.style.borderColor = "var(--amber)"; b.style.color = "#f3d9ae";
        setTimeout(() => { b.style.borderColor = ""; b.style.color = ""; }, 700);
      };
    });
  }

  function wireRhyme() {
    if (!$("rink")) return;
    $("rgo").onclick = () => renderRhyme($("rink").value);
    $("rink").addEventListener("keydown", e => { if (e.key === "Enter" && !composing(e)) renderRhyme($("rink").value); });
  }

  let seededWord = "";
  function seedRhyme() {
    const inp = $("rink");
    if (!inp) return;
    // follow the draft until the user types their own word, then leave it alone
    if (inp.value.trim() && inp.value.trim() !== seededWord) return;
    const lines = A.lines.filter(l => l.lastWord);
    if (!lines.length) return;
    const w = lines[lines.length - 1].lastWord;
    if (w === seededWord && inp.value.trim()) return;
    seededWord = w;
    inp.value = w;
    renderRhyme(w);
  }

  function wireGenres() {
    if (!window.KUJO_GENRES || !$("genreSel")) return;
    const G = window.KUJO_GENRES;
    $("genreSel").innerHTML = '<option value="">No genre &mdash; follow the lyric</option>' +
      G.list.map(g => `<option value="${g.id}">${g.n}</option>`).join("");

    function fillSubs() {
      const sel = $("subSel");
      const g = genreState.g ? G.find(genreState.g) : null;
      if (!g) { sel.style.display = "none"; sel.innerHTML = ""; return; }
      sel.style.display = "";
      sel.innerHTML = `<option value="">All ${g.n}</option>` +
        g.subs.map(x => `<option value="${x.n}">${x.n}</option>`).join("");
      sel.value = genreState.sub || "";
    }

    function describe() {
      const g = genreResolved();
      if (!g) {
        $("gfeel").textContent = "No genre selected — chord suggestions come from the emotional read alone.";
        $("gnote").textContent = "Pick one to bias tempo, characteristic progressions and the playing pattern. The lyric still gets the final say.";
      } else {
        $("gfeel").textContent = g.feel || "";
        const d = chordState.data;
        const noFit = d && d.progressions && !d.progressions.some(p => p.genrePick);
        $("gnote").textContent = (g.sub ? "" : g.parentNote + " ") +
          `${g.bpm[0]}–${g.bpm[1]} BPM · ${patternFor()} pattern.` +
          (noFit ? ` None of this genre's signature progressions fit the mode your lyric reads, so these are the closest available fits rather than textbook ones.` : "");
      }
    }

    $("genreSel").onchange = () => {
      genreState.g = $("genreSel").value || null;
      genreState.sub = null; userBpm = null;
      fillSubs();
      chordState.dirty = true; persistChords(); renderChords(); describe();
    };
    $("subSel").onchange = () => {
      genreState.sub = $("subSel").value || null; userBpm = null;
      chordState.dirty = true; persistChords(); renderChords(); describe();
    };
    /* ---- the writer's own progression ---- */
    function customCommit(activate) {
      const inp = $("customprog");
      const d = chordState.data;
      const drafted = String((inp && inp.value) || "");
      const res = d ? K.parseProgression(drafted, { tonic: d.tonic, minor: !!d.minor }) : null;
      if (res && res.ok) {
        S.customProg = drafted;          /* only a progression that parsed is kept */
        customCache = { key: "", res: null };
        if (activate) chordState.custom = true;
      } else if (activate) {
        renderChords();                  /* the note says why nothing changed */
        return;
      }
      chordState.chord = 0;
      persistChords();
      renderChords();
      describe();
    }
    if ($("customprog")) {
      let ct = 0;
      $("customprog").addEventListener("input", () => {
        clearTimeout(ct);
        ct = setTimeout(() => customCommit(false), 260);
      });
      $("customprog").addEventListener("keydown", e => {
        if (e.key === "Enter" && !composing(e)) { e.preventDefault(); customCommit(true); }
      });
    }
    if ($("customgo")) $("customgo").onclick = () => customCommit(true);
    if ($("customoff")) $("customoff").onclick = () => {
      chordState.custom = false;
      persistChords();
      renderChords();
      describe();
    };

    $("genreSel").value = genreState.g || "";
    fillSubs(); describe();
  }

  /* ================= singability ================= */
  function singResult() {
    if (!A) return null;
    const mel = (typeof melodyForAudio === "function") ? melodyForAudio() : [];
    return K.singability(A, {
      profile: S.voice || "tenor",
      bpm: (chordState.data && chordState.data.bpmNum) ? curBpm() : 96,
      melody: mel,
      tonicPc: chordState.data ? tonicPc() : 0
    });
  }

  function renderSing() {
    const bar = $("singbar");
    if (!bar || !A) return;
    const r = singResult();
    if (!r) return;
    const b = r.bounds;
    const LO = 40, HI = 82, W = 620, H = 74;
    const x = m => ((m - LO) / (HI - LO)) * W;
    const band = (a, c, fill) => `<rect x="${x(a).toFixed(1)}" y="0" width="${Math.max(0, x(c) - x(a)).toFixed(1)}" height="46" fill="${fill}"/>`;

    let svg = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">`;
    svg += band(LO, b.lo, "#241c1c");
    svg += band(b.lo, b.sweet[0], "#1c2026");
    svg += band(b.sweet[0], b.sweet[1], "#1e2a28");
    svg += band(b.sweet[1], b.gear, "#2a2219");
    svg += band(b.gear, HI, "#241f2c");

    // axis ticks at every C
    let ticks = "";
    for (let m = LO; m <= HI; m++) {
      if (m % 12 !== 0) continue;
      ticks += `<line x1="${x(m).toFixed(1)}" y1="46" x2="${x(m).toFixed(1)}" y2="52" stroke="#2d3540"/>` +
        `<text x="${x(m).toFixed(1)}" y="64" fill="#5f666f" font-size="9" font-family="ui-monospace,Consolas,monospace" text-anchor="middle">C${m / 12 - 1}</text>`;
    }
    svg += ticks;

    // note histogram
    if (r.tessitura) {
      const counts = {};
      r.tessitura.midis.forEach(m => { counts[m] = (counts[m] || 0) + 1; });
      const maxC = Math.max.apply(null, Object.keys(counts).map(k => counts[k]));
      Object.keys(counts).forEach(k => {
        const m = +k, z = r.tessitura.zoneOf(m);
        const col = z === "sweet" ? "#6fa89b" : (z === "top" ? "#e9b872" : (z === "low" ? "#8a9098" : "#d98b8b"));
        const h = 6 + (counts[k] / maxC) * 24;
        svg += `<rect x="${(x(m) - 2.5).toFixed(1)}" y="${(44 - h).toFixed(1)}" width="5" height="${h.toFixed(1)}" rx="1.5" fill="${col}"/>`;
      });
    } else {
      svg += `<text x="${W / 2}" y="26" fill="#5f666f" font-size="11" text-anchor="middle" font-family="Segoe UI,sans-serif">Write a melody in the Chords tab and it will be plotted here</text>`;
    }
    // sweet-spot bracket
    svg += `<line x1="${x(b.sweet[0]).toFixed(1)}" y1="4" x2="${x(b.sweet[1]).toFixed(1)}" y2="4" stroke="#3f6a60" stroke-width="1"/>`;
    svg += `<text x="${((x(b.sweet[0]) + x(b.sweet[1])) / 2).toFixed(1)}" y="13" fill="#6fa89b" font-size="8.5" text-anchor="middle" font-family="Segoe UI,sans-serif" letter-spacing="1.5">SWEET SPOT</text>`;
    svg += `</svg>`;
    bar.innerHTML = svg;

    const vs = $("voicesel");
    if (vs && !vs.options.length) {
      vs.innerHTML = Object.keys(K.VOICE).map(k => `<option value="${k}">${K.VOICE[k].name}</option>`).join("");
      vs.onchange = () => { S.voice = vs.value; S.melOct = autoOctave(); persist(); renderChords(); renderSing(); };
    }
    if (vs) vs.value = S.voice || "tenor";
    $("singnote").innerHTML = `<b>${r.profileName}</b> \u2014 ${r.profileNote}. ` +
      (r.tessitura
        ? `Your melody runs ${noteName(r.tessitura.lo)} to ${noteName(r.tessitura.hi)}.`
        : `No melody yet, so this checks the words alone.`);

    $("singchecks").innerHTML = r.checks.map(c =>
      `<div class="srow ${c.level}"><span class="tag">${c.label}</span><span class="txt">${c.text}</span></div>`).join("");

    const tr = $("strans");
    if (r.tessitura && r.tessitura.shiftAdvice) {
      tr.style.display = "";
      tr.innerHTML = `<span>\u2192 ${r.tessitura.shiftAdvice}.</span>
        <button class="btn" id="singtrans" data-s="${r.tessitura.shift}">Transpose ${r.tessitura.shift > 0 ? "+" : ""}${r.tessitura.shift}</button>`;
      const btn = $("singtrans");
      if (btn) btn.onclick = () => {
        chordState.offset = Math.max(-6, Math.min(6, chordState.offset + (+btn.dataset.s)));
        playSig = null;
        persistChords();
        renderChords(); renderSing();
      };
    } else {
      tr.style.display = "none";
    }
  }

  function noteName(midi) {
    const n = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"][((midi % 12) + 12) % 12];
    return n + (Math.floor(midi / 12) - 1);
  }

  function guitarSVG(name) {
    const sh = K.guitarShape(name);
    const W = 96, H = 116, L = 14, T = 20, SW = 13, FH = 16;
    const x = i => L + i * SW, y = f => T + f * FH;
    let s = `<svg class="dg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`;
    if (sh.base === 1) s += `<rect x="${x(0)}" y="${T - 2.5}" width="${SW * 5}" height="3.4" rx="1.2" fill="#5b636e"/>`;
    for (let f = 0; f <= 5; f++) s += `<line x1="${x(0)}" y1="${y(f)}" x2="${x(5)}" y2="${y(f)}" stroke="#333a45"/>`;
    for (let i = 0; i < 6; i++) s += `<line x1="${x(i)}" y1="${y(0)}" x2="${x(i)}" y2="${y(5)}" stroke="#454e5b" stroke-width="${i === 0 || i === 5 ? 1.4 : 1}"/>`;
    if (sh.base > 1) s += `<text x="${x(0) - 5}" y="${y(0.6)}" fill="#8a9098" font-size="9" text-anchor="end" font-family="monospace">${sh.base}fr</text>`;
    sh.frets.forEach((f, i) => {
      if (f === null) s += `<text x="${x(i)}" y="${T - 12}" fill="#6c737d" font-size="9" text-anchor="middle" font-family="monospace">×</text>`;
      else if (f === 0) s += `<circle cx="${x(i)}" cy="${T - 15}" r="3.1" fill="none" stroke="#8a9098" stroke-width="1.1"/>`;
      else { const rel = f - sh.base + 1; if (rel >= 1 && rel <= 5) s += `<circle cx="${x(i)}" cy="${y(rel - 0.5)}" r="4.6" fill="#e9b872"/>`; }
    });
    return s + `</svg>`;
  }

  function pianoSVG(name) {
    const v = K.pianoVoicing(name);
    const LO = 48, HI = 72, KW = 15, H = 62, BW = 9.4, BH = 39;
    const isB = m => [1, 3, 6, 8, 10].indexOf(m % 12) >= 0;
    const whites = [], blacks = [];
    let x = 0;
    for (let m = LO; m <= HI; m++) {
      if (isB(m)) blacks.push({ m, x: x - BW / 2 });
      else { whites.push({ m, x }); x += KW; }
    }
    const on = m => v.midi.indexOf(m) >= 0;
    let s = `<svg class="dg" width="${x}" height="${H}" viewBox="0 0 ${x} ${H}">`;
    whites.forEach(k => s += `<rect x="${k.x}" y="0" width="${KW - 1}" height="${H - 2}" rx="2" fill="${on(k.m) ? "#e9b872" : "#e7e4de"}" stroke="#0d0f13"/>`);
    blacks.forEach(k => s += `<rect x="${k.x}" y="0" width="${BW}" height="${BH}" rx="1.6" fill="${on(k.m) ? "#c08a45" : "#2c333d"}" stroke="#0d0f13"/>`);
    v.midi.forEach(m => { const k = whites.filter(w => w.m === m)[0]; if (k) s += `<text x="${k.x + KW / 2 - 1}" y="${H - 8}" font-size="8" text-anchor="middle" font-family="monospace" fill="#2a2118">${K.noteName(m)}</text>`; });
    return s + `</svg>`;
  }

  /* ================= ambali · the co-writer =================
     The chat is a thin skin over window.Ambali (proto/ambali.js): that module
     owns the craft passes and the knowledge of this software, this one owns
     the screen. Every answer can carry an "act" — a view, a tab and an element
     to point at — so a question about where something lives ends with the app
     showing you, not describing. */
  /* lines Ambali has flagged, by 1-based line number — drawn in the gutter */
  let ambMarks = {};
  /* a change Ambali has proposed and is waiting for the word "proceed" on */
  let pending = null;

  const SUGG = ["How is my rhyme scheme?", "Check my syllables", "What chords fit this?",
    "Read the emotion for me", "What should I do next?"];
  const STARTERS = SUGG.map(function (t) { return { q: t, label: t }; });
  /* What to offer when there is nothing to read: the questions that still have
     an answer before a line has been written. */
  const EMPTY_CHIPS = [
    { focus: "editor", label: "Paste a verse" },
    { q: "what can you do?", label: "What can you do?" },
    { q: "where do my drafts live", label: "Where do my drafts live?" },
    { q: "how do I start", label: "How do I start?" }
  ];
  /* a pass run twice against an unchanged draft gets told so, once */
  const REPEAT_NOTE = "Same draft as when I last ran this, so it is the same answer.\n\n";
  let greeted = false;
  let lastSubject = null;   // the line the last answer was about
  let lastRunKey = null;    // pass + draft signature, for the repeat note
  let lastTask = null;

  if (!S.axchat) S.axchat = [];
  const CHAT_MAX = 60;
  /* capped by count and by bytes, the same discipline as the snapshots: a
     long conversation should not be able to fill the profile on its own */
  const CHAT_BYTES = 65536;
  function chatBytes() {
    return S.axchat.reduce(function (n, m) { return n + (m.text ? m.text.length : 0); }, 0);
  }
  function trimChat() {
    if (S.axchat.length > CHAT_MAX) S.axchat = S.axchat.slice(-CHAT_MAX);
    let guard = 0;
    while (S.axchat.length > 2 && chatBytes() > CHAT_BYTES && guard++ < 200) S.axchat.shift();
  }
  function saveChat() { trimChat(); persist(); }

  function currentView() {
    const on = document.querySelector(".view.on");
    return on ? on.id.replace("view-", "") : "write";
  }
  function ambaliCtx() {
    return {
      title: $("doctitle").value, view: currentView(),
      genre: genreState.g, sub: genreState.sub, pending: !!pending,
      /* the tempo the player is actually using, so "how long is it" can put a
         clock on the draft instead of guessing */
      bpm: (function () { const b = $("bpm"); const v = b ? parseInt(b.textContent, 10) : 0; return v > 0 ? v : null; })(),
      /* the melody lane, for the singability reading */
      melody: (S.melody && S.melody.length) ? { notes: S.melody } : null
    };
  }

  /* ---------------------------------------------------------------
     WHICH LINE DID THEY MEAN?
     The engine only counts lines it can read, so "line 3" has to mean the
     same thing here as in the gutter. An explicit number is left to Ambali.
     "that line" reuses the line the last answer was about; "this line" is
     wherever the cursor is, because that is what the writer is looking at.
  ---------------------------------------------------------------- */
  function cursorLine() {
    if (!A || !A.lines || !A.lines.length) return null;
    const src = editor.value.split("\n");
    const rows = [];
    let i = 0;
    src.forEach(function (row) {
      if (i < A.lines.length && A.lines[i].raw.trim() === row.trim()) rows.push(++i);
      else rows.push(0);
    });
    const pos = editor.value.slice(0, editor.selectionStart);
    const rowNow = pos.split("\n").length;
    let n = rows[rowNow - 1] || 0;
    if (!n) for (let k = rowNow - 2; k >= 0; k--) if (rows[k]) { n = rows[k]; break; }
    return n || null;
  }
  function lineContext(t) {
    if (!A || !A.lines || !A.lines.length) return null;
    if (/\bline\s+(\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten)\b/.test(t)) return null;
    /* "that line" points back at the last answer; "this line" points at the
       page, which is the caret's business, not the conversation's */
    if (/\b(that|the same|same|previous) line\b|\bthat one\b|\bthe one you (?:just )?(?:said|mentioned|picked|named)\b/.test(t)) {
      return (lastSubject && lastSubject.line) || null;
    }
    if (/\b(this line|the line|my line)\b/.test(t) || /^(tighten|cut|fix|shorten|trim|change) (this|it)\b/.test(t)) {
      return cursorLine();
    }
    return null;
  }

  function greet() {
    if (greeted) return;
    greeted = true;
    addMsg("ambali", "I'm Ambali \u2014 I read this draft with you. Nothing you type leaves this machine.\n\n" +
      "I can do two kinds of work. Ask me to read the draft and I will tell you what is carrying it and what " +
      "isn't: hook, stress, rhyme in meter, imagery, the line doing the least work. Or ask me about the software " +
      "\u2014 \u201chow do I export\u201d, \u201cwhere do my drafts live\u201d, \u201cwhat does the gutter mean\u201d \u2014 and I will take " +
      "you to the control and point at it.\n\nI will not invent your images for you. When I suggest something, " +
      "the numbers that changed are attached, so you can argue with me.");
    setSuggestions(chipsFor(null));
  }

  /* ---------------------------------------------------------------
     THE TRANSCRIPT
     Buttons and chips are siblings of the message body, never inside it:
     the text of an answer stays the text of an answer, which is what the
     tests measure and what a screen reader reads.
  ---------------------------------------------------------------- */
  /* ---------------------------------------------------------------
     A three-dot bubble while the work is being done. The old code always
     waited 150 ms and showed nothing, which reads as lag; this shows the
     wait honestly and disappears the instant the answer can be shown.
  ---------------------------------------------------------------- */
  let typingEl = null;
  function showTyping() {
    if (typingEl) return typingEl;
    const box = $("msgs");
    if (!box) return null;
    const el = document.createElement("div");
    el.className = "msg ambtyping";
    el.setAttribute("aria-hidden", "true");
    el.innerHTML = '<div class="who">A</div><div class="col"><div class="body">' +
      '<span class="dots"><i></i><i></i><i></i></span></div></div>';
    box.appendChild(el);
    box.scrollTop = box.scrollHeight;
    typingEl = el;
    return el;
  }
  function hideTyping() {
    if (typingEl && typingEl.parentNode) typingEl.parentNode.removeChild(typingEl);
    typingEl = null;
  }
  /* run the work a moment after the dots have painted, so a slow pass shows a
     live panel instead of a frozen one */
  function later(fn) { showTyping(); setTimeout(fn, 120); }

  function updateChatCount() {
    const el = $("chatcount");
    if (!el) return;
    const n = S.axchat.length;
    el.textContent = n ? n + (n === 1 ? " message" : " messages") : "";
  }

  function actButton(d) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = d.chip ? "ambchip" : "ambact" + (d.quiet ? " ambquiet" : "");
    b.textContent = d.label;
    b.onclick = function () {
      if (d.apply) return applyPending();
      if (d.drop) return dropPending();
      if (d.focus) {
        try { showView("write"); const el = $(d.focus); if (el) { el.focus(); el.classList.add("ambfocus"); setTimeout(function () { el.classList.remove("ambfocus"); }, 2600); } } catch (e) {}
        return;
      }
      if (d.run) return runTask(d.run);
      if (d.q) return ask(d.q);
      if (d.act) return goTo(d.act);
    };
    return b;
  }

  function addMsg(who, text, act, opts) {
    opts = opts || {};
    const box = $("msgs");
    if (!box) return;
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 90;

    const el = document.createElement("div");
    el.className = "msg " + (who === "me" ? "me" : "");
    const w = document.createElement("div");
    w.className = "who";
    w.textContent = who === "me" ? "Y" : "A";
    w.setAttribute("aria-hidden", "true");
    const col = document.createElement("div");
    col.className = "col";
    const body = document.createElement("div");
    body.className = "body";
    body.textContent = text;
    col.appendChild(body);

    const acts = [];
    if (act) acts.push({ label: act.label || "Show me", act: act });
    (opts.acts || []).forEach(function (a) { acts.push(a); });
    const chips = opts.chips || [];
    if (acts.length || chips.length) {
      const row = document.createElement("div");
      row.className = "acts";
      acts.forEach(function (a) { row.appendChild(actButton(a)); });
      chips.forEach(function (c) {
        const d = { label: c.label, chip: true };
        if (c.run) d.run = c.run; else d.q = c.q;
        row.appendChild(actButton(d));
      });
      col.appendChild(row);
    }
    el.appendChild(w);
    el.appendChild(col);
    box.appendChild(el);

    if (opts.keep !== false) {
      S.axchat.push({
        who: who, text: text,
        acts: acts.filter(function (a) { return a.act || a.q; })
          .map(function (a) { return { label: a.label, act: a.act || null, q: a.q || null }; }),
        chips: chips
      });
      saveChat();
      updateChatCount();
    }

    if (opts.scroll !== false) {
      if (atBottom || opts.force) { box.scrollTop = box.scrollHeight; const na = $("newans"); if (na) na.hidden = true; }
      else { const na = $("newans"); if (na) na.hidden = false; }
    }
    return el;
  }

  /* the conversation came back from the last session — buttons that applied a
     change are dropped, because the change itself did not survive the reload */
  function restoreChat() {
    if (!S.axchat || !S.axchat.length) return false;
    S.axchat.forEach(function (m) {
      addMsg(m.who, m.text, null, { acts: (m.acts || []), chips: (m.chips || []), keep: false, scroll: false });
    });
    const box = $("msgs");
    if (box) box.scrollTop = box.scrollHeight;
    greeted = true;
    const lastA = S.axchat.filter(function (m) { return m.who !== "me"; }).pop();
    if (lastA) { const ln = /\bLine (\d+)\b/.exec(lastA.text || ""); if (ln) lastSubject = { line: +ln[1], task: null }; }
    return true;
  }

  function setSuggestions(list) {
    const box = $("sugg");
    if (!box) return;
    box.innerHTML = "";
    (list || []).slice(0, 4).forEach(function (c) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = c.label;
      b.onclick = function () { if (c.run) runTask(c.run); else ask(c.q); };
      box.appendChild(b);
    });
  }
  function chipsFor(task) {
    if (!window.Ambali || !window.Ambali.followUps) return STARTERS.slice(0, 4);
    if (!A || !A.lines || !A.lines.length) return EMPTY_CHIPS;
    const f = window.Ambali.followUps(task) || [];
    return f.map(function (x) { return x.id ? { run: x.id, label: x.label } : { q: x.q, label: x.label }; });
  }

  /* take the user to the thing an answer is about, and flash it */
  function goTo(act) {
    if (!act) return;
    if (act.view) showView(act.view);
    if (act.tab) showTab(act.tab);
    let el = null;
    try { el = document.querySelector(act.sel); } catch (e) { el = null; }
    if (!el) return;
    try { el.scrollIntoView({ block: "center", behavior: "smooth" }); } catch (e) {}
    el.classList.add("ambfocus");
    setTimeout(function () { try { el.classList.remove("ambfocus"); } catch (e) {} }, 2600);
    /* keyboard and screen-reader users land on what was pointed at */
    try { if (el.focus && !/^(INPUT|TEXTAREA)$/.test(el.tagName)) el.setAttribute("tabindex", "-1"); el.focus({ preventScroll: true }); } catch (e) {}
  }

  function genreAnswer() {
    const g = genreResolved();
    const G = window.KUJO_GENRES;
    if (!G) return "";
    if (!g) {
      return "No genre is selected, so the chord engine is following the emotional read alone. The picker holds " +
        G.list.length + " genres and " + G.count() + " subgenres. Choosing one biases the tempo, which progressions " +
        "surface first, and the strum or arpeggio pattern the player uses \u2014 but the lyric still outranks it. " +
        "A genre nudges; it will not turn a grief line into a major key.";
    }
    return g.genreName + (g.sub ? " / " + g.sub : "") + " is selected.\n\n" + (g.feel || "") + "\n\n" +
      "Tempo " + g.bpm[0] + "\u2013" + g.bpm[1] + " BPM, " + g.pat + " pattern." +
      (g.sub ? "\nParent genre: " + g.parentNote : "") +
      "\n\nGenre is a bias, not a cage: it lifts its own characteristic progressions up the list, but a progression " +
      "that genuinely fits this lyric can still win. Change it at the top of the Chords tab.";
  }

  /* what the app is currently set to — a question about state, not about craft */
  function stateAnswer(q) {
    const t = q.toLowerCase();
    const keyEl = $("keyname"), bpmEl = $("bpm");
    if (/\b(what|which)\b.*\bkey\b|\bwhat key\b|\bkey am i\b/.test(t) && !/keyboard|key cap/.test(t)) {
      const k = keyEl ? keyEl.textContent.trim() : "";
      return {
        text: (k && k !== "\u2014" ? "The chords are in " + k + ". " : "No key has been worked out yet, because the chord engine has not run on this draft. ") +
          "That is the sounding key after any transposition, not the key the draft was written in. " +
          "Transpose buttons under the key name move it without touching a word; the tiny reset beside them puts it back.",
        act: { view: "write", tab: "chords", sel: "#xform", label: "Show me the transpose" }, label: "Show me the transpose"
      };
    }
    if (/\b(tempo|bpm|how fast|what speed|speed)\b/.test(t) && !/temp\b/.test(t)) {
      const b = bpmEl ? bpmEl.textContent.trim() : "";
      const g = genreResolved();
      return {
        text: (b && b !== "\u2014" ? "It is playing at " + b + " BPM. " : "") +
          (userBpm ? "You set that by hand, so it stays put until you move it." :
            g ? "That came from the " + g.genreName + " preset (" + g.bpm[0] + "\u2013" + g.bpm[1] + " BPM), which is a starting point rather than a rule." :
              "No tempo is set yet: pick a genre or drag the tempo control and the player uses it.") +
          " Tempo lives in the Chords tab, under the key.",
        act: { view: "write", tab: "chords", sel: "#bpmnow", label: "Show me the tempo" }, label: "Show me the tempo"
      };
    }
    return null;
  }

  /* the Tok Pisin pack returns an intent; the button used to say "Show me the
     analysis" whatever it had just read */
  function tpAct(intent) {
    const map = {
      rhythm: { sel: "#gutter", label: "Show me the meter" },
      meter: { sel: "#gutter", label: "Show me the meter" },
      prosody: { sel: "#gutter", label: "Show me the meter" },
      rhyme: { sel: "#gutter", label: "Show me the scheme" },
      imagery: { sel: "#gutter", label: "Show me the images" },
      hook: { sel: "#notes", label: "Show me the analysis" },
      emotion: { sel: "#notes", label: "Show me the emotion" },
      next: { sel: "#notes", label: "Show me what is next" }
    };
    const m = map[intent] || { sel: "#notes", label: "Show me the analysis" };
    return { view: "write", tab: "analyze", sel: m.sel, label: m.label };
  }

  function tpFallback() {
    return (A && A.pack && window.KUJO_TP && window.KUJO_TP.ambali) ? window.KUJO_TP.ambali.fallbackLine : "";
  }

  /* one door for every Ambali reply, so chips, pending buttons and the notice
     about which line was read are never forgotten on one path and not another */
  function deliver(text, opts) {
    opts = opts || {};
    hideTyping();
    const chips = opts.chips || chipsFor(opts.task);
    addMsg("ambali", text, opts.act || null, { acts: opts.acts, chips: chips });
    setSuggestions(chips);
    if (opts.task) lastTask = opts.task;
    const m = /\bLine (\d+)\b/.exec(text);
    if (m) lastSubject = { line: +m[1], task: opts.task || null };
    syncPending();
  }

  function ask(q) {
    q = String(q || "").trim();
    if (!q) return;
    const t = q.toLowerCase();
    addMsg("me", q);
    if (/^(proceed|apply|do it|go ahead|yes|yep|ok|okay|make the changes|make it so)[.!\s]*$/i.test(q)) {
      setTimeout(applyPending, 150);
      return;
    }
    if (/^(no|nope|cancel|stop|don't|dont|leave it)[.!\s]*$/i.test(q)) {
      if (pending) { setTimeout(dropPending, 150); return; }
    }
    const rq = q.match(/rhyme[s]?\s+(?:with|for|to)\s+([A-Za-z'\-\u00c0-\u024f]+)/i);
    if (rq) {
      /* the word may not be in the draft's language: "laikim" read as English
         gives him and Jim, which is not wrong and is completely useless */
      let cross = "";
      const wdet = K.detectLang ? K.detectLang(rq[1]) : null;
      if (wdet && wdet.lang === "tp" && !(A && A.pack) && window.KUJO_TP) {
        try {
          K.setLang("tp");
          const tp = K.rhymesForWord(rq[1], { limit: 8 });
          if (tp && tp.ok) {
            const list = (tp.perfect.length ? tp.perfect : tp.family).map(function (x) { return x.w; }).slice(0, 8);
            if (list.length) cross = "\n\n\u201c" + rq[1] + "\u201d reads as Tok Pisin to me. Read as Tok Pisin it rhymes with " +
              list.join(", ") + " \u2014 those are the ones to try if the line is Tok Pisin.";
          }
        } catch (e) {} finally {
          K.setLang(A && A.pack ? "tp" : "en");
        }
      }
      const r = K.rhymesForWord(rq[1], { limit: 14 });
      const txt = !r.ok
        ? "\u201c" + rq[1] + "\u201d is not in my pronunciation dictionary, so I cannot rhyme it by sound \u2014 names and coinages usually are not listed."
        : "Rhymes for \u201c" + rq[1] + "\u201d:\n\n" +
          "Perfect \u2014 " + (r.perfect.map(function (x) { return x.w; }).slice(0, 12).join(", ") || "none") + "\n" +
          "Family \u2014 " + (r.family.map(function (x) { return x.w; }).slice(0, 10).join(", ") || "none") + "\n" +
          "Slant \u2014 " + (r.assonance.map(function (x) { return x.w; }).slice(0, 10).join(", ") || "none") + "\n\n" +
          "Perfect rhymes share the vowel and everything after it; family shares the ending with a related vowel; slant only shares the vowel. " +
          "The number in the Rhyme finder is the syllable count." + cross;
      later(function () { deliver(txt, { task: "rhyme" }); });
      return;
    }
    /* "what genres are there" asks for the catalogue; "what genre is this" asks
       what is selected. They used to be the same question. */
    const asksCatalogue = /\b(what|which)\s+(genres|presets|sub-?genres)\b|\blist\b.*\b(genres?|presets?)\b|genres? (are|is) (there|available)|available genres/i.test(q);
    if (!asksCatalogue && /\b(what|which)\b.*\b(genre|style)\b|what style|\bgenre is this\b/i.test(q) && window.KUJO_GENRES) {
      const a = genreAnswer();
      if (a) {
        later(function () {
          deliver(a, { task: "genre", act: { view: "write", tab: "chords", sel: "#genreSel", label: "Show me the picker" } });
        });
        return;
      }
    }
    /* what the app is set to, before any craft pass can guess */
    const st = stateAnswer(q);
    if (st) {
      later(function () { deliver(st.text, { task: "state", act: st.act }); });
      return;
    }
    if (A && A.pack && window.KUJO_TP && window.KUJO_TP.ambali) {
      const tpa = window.KUJO_TP.ambali.answer(q, A);
      if (tpa) {
        later(function () {
          deliver(tpa.text, { task: "reading", act: tpAct(tpa.intent) });
        });
        return;
      }
    }
    const ctx = ambaliCtx();
    const ln0 = lineContext(t);
    if (ln0) ctx.line = ln0;
    const r = (window.Ambali && A) ? window.Ambali.answer(q, A, ctx) : { text: K.kujoAnswer(q, A) };
    let body = r.text || r.body || "";
    if (A && A.pack) body = (tpFallback() ? tpFallback() + "\n\n" : "") + body;
    /* the gutter flags come from the last pass. If the writer asks why a line is
       flagged and nothing is, say that before answering about the line. */
    const askedLine = ctx.line || (window.Ambali && window.Ambali.lineRef ? window.Ambali.lineRef(t, A) : null);
    if (/\bflag/g.test(t) && askedLine) {
      body = (ambMarks[askedLine]
        ? "Line " + askedLine + " is flagged: " + ambMarks[askedLine] + ". That flag came from the last pass I ran, not from the line being wrong in itself.\n\n"
        : "Nothing is flagged on line " + askedLine + " at the moment \u2014 the gutter flags come from the last pass I ran, and that was a different line.\n\n") + body;
    }
    later(function () {
      if (window.Ambali && A) takeResult(r);
      deliver(body, { task: r.task, act: r.act, acts: actsFor(r) });
    });
  }

  /* a plan or a frame gets buttons, so the writer never has to remember the
     word "proceed" */
  function actsFor(r) {
    if (!pending) return null;
    if (r && r.pending === "frame") return [{ label: "Write the frame in", apply: true }, { label: "Not this", drop: true, quiet: true }];
    if (pending.kind === "plan") return [{ label: "Apply the changes", apply: true }, { label: "Not this", drop: true, quiet: true }];
    return null;
  }

  function runTask(id) {
    if (!window.Ambali || !A) return;
    if (!A.lines.length) {
      addMsg("ambali", "There is nothing to read yet \u2014 the passes work on lines you have written. " +
        "Put one line in the page and every one of them opens up.\n\nUntil then I can still tell you where things live.",
        null, { chips: EMPTY_CHIPS });
      setSuggestions(EMPTY_CHIPS);
      return;
    }
    const r = window.Ambali.run(id, A, ambaliCtx());
    takeResult(r);
    let body = r.body || "";
    const key = id + "|" + editor.value;
    if (key === lastRunKey) body = REPEAT_NOTE + body;
    lastRunKey = key;
    const line = tpFallback();
    deliver((line ? line + "\n\n" : "") + body, { task: id, act: r.act, acts: actsFor(r) });
  }

  /* a task may flag lines, or leave something for the writer to approve */
  function takeResult(r) {
    if (r.marks) { ambMarks = r.marks; renderGutter(); }
    if (r.plan && r.plan.changed) pending = { kind: "plan", plan: r.plan, from: editor.value };
    else if (r.pending === "frame" && r.frame) pending = { kind: "frame", text: r.frame, from: editor.value };
    syncPending();
  }

  function syncPending() {
    const flag = $("pendflag"), bar = $("pendbar"), txt = $("pendtext");
    if (flag) flag.hidden = !pending;
    if (bar) bar.hidden = !pending;
    if (txt && pending) {
      txt.textContent = pending.kind === "plan"
        ? pending.plan.changed + " line" + (pending.plan.changed > 1 ? "s" : "") + " waiting to change."
        : "A frame is waiting to be written into the page.";
    }
  }

  function dropPending() {
    if (!pending) { deliver("Nothing is waiting. The draft is exactly as it was.", { task: "reading" }); return; }
    pending = null;
    syncPending();
    deliver("Left alone. The draft is exactly as it was.", { task: "reading" });
  }

  function applyPending() {
    if (!pending) {
      deliver("Nothing is waiting to be applied. Ask for a Genre fit and I will show you a change list first.", { task: "reading" });
      return;
    }
    if (pending.from !== editor.value) {
      pending = null;
      syncPending();
      deliver("The draft has changed since I made that plan, so applying it now would land the edits on the wrong lines. " +
        "Ask for the Genre fit again and I will redo it against what is in the page now.", { task: "reading" });
      return;
    }
    const before = { lines: A.totals.lines, syl: A.totals.syllables };
    snapshot("before Ambali edit");
    let what = "";
    if (pending.kind === "plan") {
      editor.value = window.Ambali.applyToText(editor.value, pending.plan.edits);
      what = pending.plan.changed + " line" + (pending.plan.changed > 1 ? "s" : "") + " changed";
    } else {
      editor.value = pending.text;
      what = "the frame is in the page";
    }
    const wasFrame = pending.kind === "frame";
    pending = null;
    syncPending();
    ambMarks = {};
    onEdit(true);
    persist();
    renderDrafts();
    const after = A.totals.syllables;
    const measure = wasFrame
      ? "The syllable counts in the brackets are targets, not a measurement \u2014 replace each one and the gutter will tell you when you have hit it."
      : before.syl + " \u2192 " + after + " syllables across " + A.totals.lines + " lines.";
    deliver("Done \u2014 " + what + ".\n\n" + measure + "\n\n" +
      "Drafts now holds \u201cbefore Ambali edit\u201d, so nothing is lost if you hate it \u2014 open Drafts, pick it, Restore.\n\n" +
      "Read it out loud before you keep it. I changed the mechanics, not the song.", { task: "reading" });
    /* the writer's next move is on the page, not in the chat */
    try { showView("write"); editor.focus({ preventScroll: true }); } catch (e) {}
  }

  /* ---------- chat toolbar: copy and clear ---------- */
  function chatText() {
    return S.axchat.map(function (m) {
      return (m.who === "me" ? "You: " : "Ambali: ") + m.text;
    }).join("\n\n");
  }
  function copyChat() {
    const txt = chatText();
    if (!txt) return;
    const done = function () {
      const b = $("chatcopy");
      if (!b) return;
      b.textContent = "Copied";
      setTimeout(function () { b.textContent = "Copy"; }, 1500);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(done).catch(fallbackCopy);
    } else fallbackCopy();
    function fallbackCopy() {
      try {
        const ta = document.createElement("textarea");
        ta.value = txt;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
        done();
      } catch (e) {
        /* no clipboard in this browser: say so on the button rather than
           putting a message in the transcript the writer did not ask for */
        const b = $("chatcopy");
        if (b) { b.textContent = "No clipboard"; setTimeout(function () { b.textContent = "Copy"; }, 1800); }
      }
    }
  }
  let clearArmed = false;
  function clearChat() {
    /* destructive, so it asks once — in the button, not in a dialog that a
       keyboard user has to hunt for */
    const btn = $("chatclear");
    if (!clearArmed) {
      clearArmed = true;
      if (btn) { btn.textContent = "Really clear?"; btn.classList.add("armed"); }
      setTimeout(function () {
        clearArmed = false;
        if (btn) { btn.textContent = "Clear"; btn.classList.remove("armed"); }
      }, 4000);
      return;
    }
    clearArmed = false;
    if (btn) { btn.textContent = "Clear"; btn.classList.remove("armed"); }
    const had = S.axchat.length;
    S.axchat = [];
    const box = $("msgs");
    if (box) box.innerHTML = "";
    saveChat();
    lastSubject = null;
    lastRunKey = null;
    greeted = true;
    /* the confirmation is shown but not stored, so Clear really empties the
       transcript rather than leaving a receipt of itself in the file */
    updateChatCount();
    if (had) addMsg("ambali", "Cleared. The draft was not touched \u2014 this only removed the conversation.", null, { chips: chipsFor(null), keep: false });
    setSuggestions(chipsFor(null));
  }

  /* ---------- wiring ---------- */
  setSuggestions(STARTERS);
  restoreChat();
  if (!greeted) setSuggestions(chipsFor(null));

  if ($("ambtasks") && window.Ambali) {
    $("ambtasks").innerHTML = window.Ambali.tasks.map(function (t) {
      return '<button type="button" data-task="' + t.id + '" title="' + t.hint + '">' + t.label + '</button>';
    }).join("");
    [...$("ambtasks").children].forEach(function (b) { b.onclick = function () { runTask(b.dataset.task); }; });
  }
  if ($("ambmore")) {
    const narrow = (window.innerWidth || 1024) <= 680;
    if (narrow) $("ambtasks").classList.add("collapsed");
    $("ambmore").setAttribute("aria-expanded", narrow ? "false" : "true");
    $("ambmore").onclick = function () {
      const c = $("ambtasks").classList.toggle("collapsed");
      $("ambmore").setAttribute("aria-expanded", c ? "false" : "true");
      $("ambmore").textContent = c ? "More passes \u2193" : "Fewer passes \u2191";
    };
  }
  if ($("chatcopy")) $("chatcopy").onclick = copyChat;
  if ($("chatclear")) $("chatclear").onclick = clearChat;
  if ($("pendapply")) $("pendapply").onclick = applyPending;
  if ($("penddrop")) $("penddrop").onclick = dropPending;
  if ($("newans")) {
    $("newans").onclick = function () {
      const box = $("msgs");
      if (box) box.scrollTop = box.scrollHeight;
      $("newans").hidden = true;
      if ($("ask")) $("ask").focus({ preventScroll: true });
    };
  }
  $("send").onclick = function () { const v = $("ask").value.trim(); if (!v) return; $("ask").value = ""; ask(v); };
  /* keyboard route in: Ctrl+J or Ctrl+/ from anywhere in the app */
  document.addEventListener("keydown", function (e) {
    const k = e.key || "";
    if (composing(e)) return;
    if ((e.ctrlKey || e.metaKey) && (k === "j" || k === "J" || k === "/")) {
      e.preventDefault();
      try { showView("write"); showTab("kujo"); } catch (err) {}
      if ($("ask")) $("ask").focus();
    }
  });
  $("ask").addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !composing(e)) { e.preventDefault(); $("send").click(); }
    /* escape empties the box rather than leaving half a question in it */
    if (e.key === "Escape") { $("ask").value = ""; }
  });

  /* right-pane tabs */
  function showTab(name) {
    ["analyze", "chords", "kujo"].forEach(t => $("tab-" + t).classList.toggle("hidden", t !== name));
    [...document.querySelectorAll(".tab")].forEach(b => b.classList.toggle("on", b.dataset.tab === name));
    if (name === "kujo") greet();
    /* both of these used to redraw whether or not anything had changed */
    flushPanels();
  }
  [...document.querySelectorAll(".tab")].forEach(b => b.onclick = () => showTab(b.dataset.tab));

  /* ================= vault ================= */
  let vFilter = { kind: "all", mood: null };
  /* Both of these read a cached value and, if it was missing, computed it and
     threw the answer away: the guard was falsy, so `rk: ""` (a fragment with no
     readable last word) and every fragment from a save older than this field
     went through a full analysis again, every time it was touched. The vault
     compares each fragment against the whole vault, so a search box keystroke
     over a few hundred of those was a second of work. Memoised, empty answer
     included. */
  /* The key depends on the language the draft is being read in, so each cache
     remembers which language it was computed under — switching a Tok Pisin
     verse to English rules must not leave an English key on it. Two caches,
     two stamps: one shared stamp let whichever ran first validate the other. */
  function fragRhymeKey(f) {
    const lang = K.lang ? K.lang() : "en";
    if (f.rk !== undefined && f.rkIn === lang) return f.rk;
    const a = K.analyze(f.text);
    const w = a.lines.length ? a.lines[a.lines.length - 1].lastWord : "";
    f.rkIn = lang;
    return (f.rk = w ? K.rhymeKey(w) : "");
  }
  function fragRhymeLabel(f) {
    const lang = K.lang ? K.lang() : "en";
    if (f.rkLabel !== undefined && f.rkLabelIn === lang) return f.rkLabel;
    const a = K.analyze(f.text);
    const w = a.lines.length ? a.lines[a.lines.length - 1].lastWord : "";
    f.rkLabelIn = lang;
    return (f.rkLabel = w ? K.rhymeLabel(w) : "");
  }
  function addFragment(kind) {
    const v = $("capinput").value.trim();
    if (!v) return;
    const a = K.analyze(v);
    const lastW = a.lines.length ? a.lines[a.lines.length - 1].lastWord : "";
    S.vault.unshift({
      id: Date.now() + Math.random().toString(16).slice(2, 6),
      text: v, kind, at: new Date().toISOString(),
      mood: a.totals.mood, syllables: a.totals.syllables,
      rk: lastW ? K.rhymeKey(lastW) : "",
      rkLabel: lastW ? K.rhymeLabel(lastW) : ""
    });
    $("capinput").value = "";
    persist(); renderVault();
  }
  $("capline").onclick = () => addFragment("line");
  $("captitle").onclick = () => addFragment("title");
  $("capidea").onclick = () => addFragment("idea");
  $("capinput").addEventListener("keydown", e => { if (e.key === "Enter" && !composing(e)) { e.preventDefault(); addFragment("idea"); } });
  /* the search box re-renders the whole list, so wait for the typist to land
     on a word rather than doing it between every letter */
  let vqTimer = 0;
  $("vquery").addEventListener("input", () => {
    clearTimeout(vqTimer);
    vqTimer = setTimeout(renderVault, 120);
  });

  function renderVault() {
    // ---- filter chips ----
    const kinds = ["all", "line", "title", "idea"];
    const count = k => k === "all" ? S.vault.length : S.vault.filter(f => f.kind === k).length;
    const moods = {};
    S.vault.forEach(f => { if (f.mood) moods[f.mood] = (moods[f.mood] || 0) + 1; });
    const topMoods = Object.keys(moods).sort((a, b) => moods[b] - moods[a]).slice(0, 5);
    $("vfilter").innerHTML =
      kinds.map(k => `<button class="fchip ${vFilter.kind === k && !vFilter.mood ? "on" : ""}" data-kind="${k}">
        ${k === "all" ? "everything" : k + "s"}<em>${count(k)}</em></button>`).join("") +
      (topMoods.length ? `<span style="width:10px"></span>` : "") +
      topMoods.map(m => `<button class="fchip ${vFilter.mood === m ? "on" : ""}" data-mood="${esc(m)}">
        ${esc(m)}<em>${moods[m]}</em></button>`).join("");
    [...$("vfilter").querySelectorAll("[data-kind]")].forEach(b => b.onclick = () => {
      vFilter = { kind: b.dataset.kind, mood: null }; renderVault();
    });
    [...$("vfilter").querySelectorAll("[data-mood]")].forEach(b => b.onclick = () => {
      vFilter = { kind: vFilter.kind, mood: vFilter.mood === b.dataset.mood ? null : b.dataset.mood };
      renderVault();
    });

    // ---- filter + search ----
    const q = ($("vquery").value || "").toLowerCase().trim();
    const draftLower = editor.value.toLowerCase();
    const items = S.vault.filter(f => {
      if (vFilter.kind !== "all" && f.kind !== vFilter.kind) return false;
      if (vFilter.mood && f.mood !== vFilter.mood) return false;
      if (!q) return true;
      return (f.text + " " + (f.mood || "") + " " + f.kind + " " + fragRhymeLabel(f)).toLowerCase().indexOf(q) >= 0;
    });
    $("vcount").textContent = items.length + " of " + S.vault.length;

    if (!S.vault.length) {
      $("vgrid").innerHTML = `<div class="empty">Nothing in the vault yet.<br><br>This is where you capture before you judge: half-lines, titles, hooks, images you don't have a song for yet. Each one is tagged with its mood, syllable count and rhyme sound, so later you can search <em>“sad, ends on ‑ain”</em> and find it.<br><br>Type something above and press Enter.</div>`;
      return;
    }
    if (!items.length) {
      $("vgrid").innerHTML = `<div class="empty">Nothing matches that filter.</div>`;
      return;
    }

    /* one count per rhyme sound, not one scan of the whole vault per row:
       the old inner filter re-keyed every fragment for every rendered
       fragment, which is quadratic in the size of the vault */
    const matesByKey = new Map();
    S.vault.forEach(x => { const k = fragRhymeKey(x); if (k) matesByKey.set(k, (matesByKey.get(k) || 0) + 1); });
    $("vgrid").innerHTML = items.map(f => {
      const rk = fragRhymeKey(f);
      const mates = rk ? (matesByKey.get(rk) || 0) - 1 : 0;
      const inDraft = f.kind === "title" && f.text.trim() && draftLower.indexOf(f.text.trim().toLowerCase()) >= 0;
      const isTitle = f.kind === "title";
      const tags = [
        `<span>${esc(f.kind)}</span>`,
        `<span>${esc(f.syllables)} syl</span>`,
        !isTitle && f.mood ? `<span>${esc(f.mood)}</span>` : "",
        !isTitle && fragRhymeLabel(f) ? `<span title="rhyme sound">${esc(fragRhymeLabel(f))}</span>` : "",
        !isTitle && mates ? `<span class="mates" title="other fragments with the same rhyme sound">+${mates} same rhyme</span>` : "",
        isTitle && f.text.trim().split(/\s+/).length > 5 ? `<span>long for a title</span>` : "",
        inDraft ? `<span class="indraft">in your draft</span>` : ""
      ].filter(Boolean).join("");
      const fid = esc(f.id);
      return `<div class="frag">
        <div class="txt">${esc(f.text)}</div>
        <div class="meta">${tags}</div>
        <div class="acts">
          <button data-ins="${fid}">Insert</button>
          <button data-copy="${fid}">Copy</button>
          <button data-del="${fid}">Delete</button>
        </div>
      </div>`;
    }).join("");

    [...$("vgrid").querySelectorAll("[data-ins]")].forEach(b => b.onclick = () => {
      const f = S.vault.find(x => x.id === b.dataset.ins);
      if (!f) return;
      const pos = editor.selectionStart;
      const before = editor.value.slice(0, pos), after = editor.value.slice(pos);
      const pad = before.endsWith("\n") || !before.length ? "" : "\n";
      editor.value = before + pad + f.text + "\n" + after;
      onEdit(true); showView("write"); showTab("analyze");
      editor.focus();
    });
    [...$("vgrid").querySelectorAll("[data-copy]")].forEach(b => b.onclick = () => {
      const f = S.vault.find(x => x.id === b.dataset.copy);
      if (f) copy(f.text);
    });
    [...$("vgrid").querySelectorAll("[data-del]")].forEach(b => b.onclick = () => {
      S.vault = S.vault.filter(x => x.id !== b.dataset.del);
      persist(); renderVault();
    });
  }
  function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

  /* ================= drafts / history ================= */
  /* A count cap is not a size cap: sixty snapshots of a long draft is more than
     a browser will store (localStorage is about 5 MB), and a refused write
     leaves the app working in memory only. History is for getting back to
     something written a minute ago, so give it a byte budget and let the oldest
     go first. */
  function trimHistory(arr) {
    const h = arr || S.history;
    let total = 0;
    for (let i = 0; i < h.length; i++) total += (h[i].text || "").length;
    while (total > SNAP_BYTES_MAX && h.length > 1) {
      total -= (h.pop().text || "").length;
    }
  }
  function snapshot(note) {
    if (!editor.value.trim()) return;
    const last = S.history[0];
    if (last && last.text === editor.value && (!note || note === "auto" || note === "opened")) return;
    S.history.unshift({ id: Date.now(), at: new Date().toISOString(), note: note || "",
      title: $("doctitle").value, text: editor.value });
    S.history = S.history.slice(0, 60);
    trimHistory();
    S.lastSnap = Date.now();
    persist();
  }
  $("snapbtn").onclick = () => { snapshot("manual"); renderDrafts(); flashSave(); };

  let selA = null, selB = "current";

  function lineDiff(oldLines, newLines) {
    const n = oldLines.length, m = newLines.length;
    const dp = [];
    for (let i = 0; i <= n; i++) dp.push(new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        dp[i][j] = oldLines[i] === newLines[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    const ops = [];
    let x = 0, y = 0;
    while (x < n && y < m) {
      if (oldLines[x] === newLines[y]) { ops.push({ t: "=", o: oldLines[x], n: newLines[y] }); x++; y++; }
      else if (dp[x + 1][y] >= dp[x][y + 1]) { ops.push({ t: "-", o: oldLines[x] }); x++; }
      else { ops.push({ t: "+", n: newLines[y] }); y++; }
    }
    while (x < n) ops.push({ t: "-", o: oldLines[x++] });
    while (y < m) ops.push({ t: "+", n: newLines[y++] });
    return ops;
  }

  function pairRuns(ops) {
    const out = [];
    let i = 0;
    while (i < ops.length) {
      if (ops[i].t === "=") { out.push({ t: "=", n: ops[i].n }); i++; continue; }
      const dels = [], adds = [];
      while (i < ops.length && ops[i].t === "-") { dels.push(ops[i].o); i++; }
      while (i < ops.length && ops[i].t === "+") { adds.push(ops[i].n); i++; }
      const k = Math.max(dels.length, adds.length);
      for (let j = 0; j < k; j++) {
        if (j < dels.length && j < adds.length) out.push({ t: "pair", o: dels[j], n: adds[j] });
        else if (j < dels.length) out.push({ t: "-", o: dels[j] });
        else out.push({ t: "+", n: adds[j] });
      }
    }
    return out;
  }

  function textOf(key) {
    if (key === "current") return editor.value;
    const h = S.history.find(x => String(x.id) === String(key));
    return h ? h.text : "";
  }
  function labelOf(key) {
    if (key === "current") return "current draft";
    const h = S.history.find(x => String(x.id) === String(key));
    if (!h) return "—";
    return (h.note || "snapshot") + " · " + new Date(h.at).toLocaleString();
  }

  function renderDrafts() {
    if (!S.history.length) {
      $("dlist").innerHTML = `<div class="empty">No snapshots yet. Hit <b>Snapshot</b> in the Write view — or just keep typing; one is taken automatically every few minutes.</div>`;
      $("dview").innerHTML = "";
      $("dA").innerHTML = ""; $("dB").innerHTML = ""; $("dstats").innerHTML = "";
      return;
    }
    if (!selA || !S.history.find(h => String(h.id) === String(selA))) selA = String(S.history[0].id);

    $("dlist").innerHTML = S.history.map(h => {
      const d = new Date(h.at);
      const first = (h.text.split("\n").find(l => l.trim()) || "").slice(0, 32);
      return `<button class="ditem ${String(h.id) === String(selA) ? "on" : ""}" data-snap="${esc(h.id)}">
        <b>${esc(h.note || "snapshot")} · ${d.toLocaleDateString()}</b>
        <small>${clock(d)} · ${esc(first)}…</small></button>`;
    }).join("");
    [...$("dlist").querySelectorAll("[data-snap]")].forEach(b => b.onclick = () => {
      selA = String(b.dataset.snap); renderDrafts();
    });

    const optsA = S.history.map(h => `<option value="${esc(h.id)}" ${String(h.id) === String(selA) ? "selected" : ""}>${esc((h.note || "snapshot") + " · " + new Date(h.at).toLocaleString())}</option>`).join("");
    const optsB = `<option value="current" ${selB === "current" ? "selected" : ""}>current draft</option>` +
      S.history.map(h => `<option value="${esc(h.id)}" ${String(h.id) === String(selB) ? "selected" : ""}>${esc((h.note || "snapshot") + " · " + new Date(h.at).toLocaleString())}</option>`).join("");
    $("dA").innerHTML = optsA; $("dB").innerHTML = optsB;
    if (!$("dA").onchange) {
      $("dA").onchange = e => { selA = e.target.value; renderDrafts(); };
      $("dB").onchange = e => { selB = e.target.value; renderDrafts(); };
    }

    const oldText = textOf(selA), newText = textOf(selB);
    const ops = lineDiff(oldText.split("\n"), newText.split("\n"));

    // stats
    const rows = pairRuns(ops);
    let added = 0, removed = 0, changed = 0;
    rows.forEach(r => {
      if (r.t === "pair") changed++;
      else if (r.t === "-") removed++;
      else if (r.t === "+") added++;
    });
    const sA = K.analyze(oldText).totals.syllables, sB = K.analyze(newText).totals.syllables;
    const dSyl = sB - sA;
    // the diff stops at 1,800 words to stay fast; if it did, say so rather
    // than showing a partial comparison as if it were the whole thing
    const capped = oldText.split(/\s+/).length > 1800 || newText.split(/\s+/).length > 1800;
    $("dstats").innerHTML =
      (capped ? `<span style="color:#c99a55">first 1,800 words only</span>` : "") +
      (changed ? `<span style="color:#c6a86a">${changed} line${changed > 1 ? "s" : ""} rewritten</span>` : "") +
      (added ? `<span style="color:#a9e0c4">+${added} added</span>` : "") +
      (removed ? `<span style="color:#c98d95">−${removed} removed</span>` : "") +
      (!added && !removed && !changed ? `<span>identical</span>` : "") +
      `<span>${dSyl === 0 ? "same syllable count" : (dSyl > 0 ? "+" : "") + dSyl + (Math.abs(dSyl) === 1 ? " syllable" : " syllables")}</span>`;

    // rows
    let num = 0, html = "";
    rows.forEach(r => {
      if (r.t === "=") {
        num++;
        html += r.n.trim()
          ? `<div class="drow"><div class="n">${num}</div><div class="s">${esc(r.n)}</div></div>`
          : `<div class="drow blank"></div>`;
      } else if (r.t === "pair") {
        const wd = K.wordDiff(r.o, r.n);
        const full = wd.map(d => d.t === "=" ? esc(d.s) : d.t === "+" ? `<ins>${esc(d.s)}</ins>` : `<del>${esc(d.s)}</del>`).join("");
        num++;
        html += `<div class="drow del"><div class="n"></div><div class="s">${full}</div></div>`;
        html += `<div class="drow add"><div class="n">${num}</div><div class="s">${full}</div></div>`;
      } else if (r.t === "-") {
        html += `<div class="drow del"><div class="n"></div><div class="s">${esc(r.o)}</div></div>`;
      } else {
        num++;
        html += `<div class="drow add"><div class="n">${num}</div><div class="s">${esc(r.n)}</div></div>`;
      }
    });

    const canRestore = selA !== "current";
    $("dview").innerHTML = `
      <div class="dhead">
        <b>${esc(labelOf(selA))}</b>
        <span style="color:#5f666f">→</span>
        <b style="color:#8f959d">${esc(labelOf(selB))}</b>
        <span class="sp">
          <button class="btn" id="btnrestore" ${canRestore ? "" : "disabled style=opacity:.4"}>Restore that version</button>
          <button class="btn" id="btndelsnap" ${selA !== "current" ? "" : "disabled style=opacity:.4"}>Delete</button>
        </span>
      </div>
      <div style="font-size:10.5px;color:#5f666f;letter-spacing:.09em;text-transform:uppercase;margin-bottom:8px">
        line by line · changed words highlighted
      </div>
      <div class="diff">${html}</div>`;
    if ($("btnrestore")) $("btnrestore").onclick = () => {
      const t = textOf(selA);
      snapshot("before restore");
      editor.value = t;
      onEdit(true); showView("write");
    };
    if ($("btndelsnap")) $("btndelsnap").onclick = () => {
      S.history = S.history.filter(x => String(x.id) !== String(selA));
      selA = null; persist(); renderDrafts();
    };
  }

  /* ================= deliver ================= */
  function renderDeliver() {
    $("sheetprev").innerHTML = sheetHTML(true);
  }
  function sheetHTML(preview) {
    let h = "";
    A.blocks.forEach(b => {
      h += `<div class="sec">${b.label}</div>`;
      b.lines.forEach(l => { h += `<div class="line">${esc(l.raw)}</div>`; });
    });
    return h;
  }
  function plainSheet() { return K.sheetText(A, $("doctitle").value); }

  $("btnprint").onclick = () => {
    const t = $("doctitle").value || "Untitled";
    $("printsheet").innerHTML = `<h1>${esc(t)}</h1>
      <div class="meta">${esc(activeKey())} · ${A.totals.lines} lines · ${A.totals.mood}</div>
      ${sheetHTML(false)}`;
    window.print();
  };
  $("btncopy").onclick = () => copy(plainSheet());
  $("btnprocopy").onclick = () => copy(chordPro());
  function chordPro() {
    const d = chordState.data || K.suggestChords(A.emotion);
    return K.chordProText(A, $("doctitle").value, activeKey(), d.bpm, activeProg());
  }
  $("btnchordpro").onclick = () => download(($("doctitle").value || "song") + ".cho", chordPro());
  $("btntxt").onclick = () => download(($("doctitle").value || "song") + ".txt", plainSheet());
  $("btnsave").onclick = () => download(($("doctitle").value || "song") + ".kujo",
    JSON.stringify({ version: 2, app: "Kujo", savedAt: new Date().toISOString(),
      title: $("doctitle").value, text: editor.value,
      sectionNames: S.sectionNames, vault: S.vault, history: S.history, key: S.key,
      melody: S.melody, tune: S.tune, melOct: S.melOct, voice: S.voice }, null, 2));
  $("btnload").onclick = () => {
    const inp = document.createElement("input");
    inp.type = "file"; inp.accept = ".kujo,.json";
    inp.onchange = () => {
      const f = inp.files[0]; if (!f) return;
      /* a project file is a few hundred KB at most. Reading a mistaken 40 MB
         selection fully into memory first is a hang, not an error message. */
      if (f.size > 8 * 1024 * 1024) { flashSave("that file is too big to be a Kujo project"); return; }
      const r = new FileReader();
      r.onload = () => {
        try {
          /* Presence is read off the file, values are taken from the sanitised
             copy: assigning an unvalidated o.history used to be able to push the
             whole profile past the storage quota, after which every save failed
             for the rest of the session. */
          const got = JSON.parse(r.result);
          const o = saneState(got);
          if (!o) throw new Error("not a project");
          if (typeof got.text === "string") editor.value = got.text;
          if (typeof got.title === "string" && got.title) $("doctitle").value = got.title;
          if (Array.isArray(got.sectionNames)) S.sectionNames = o.sectionNames;
          if (Array.isArray(got.vault)) S.vault = o.vault;
          if (Array.isArray(got.history)) S.history = o.history;
          if (got.key != null) S.key = got.key;
          // v2 files carry the melody; a v1 file simply has none
          if (Array.isArray(got.melody)) S.melody = o.melody;
          if (typeof got.tune === "string" && got.tune) S.tune = got.tune;
          if (got.melOct != null) S.melOct = got.melOct;
          if (got.voice && K.VOICE[got.voice]) S.voice = got.voice;
          chordState.dirty = true;
          onEdit(true); renderMelody(); showView("write");
          if (got.version > 2) flashSave("newer project file \u2014 unknown settings ignored");
        } catch (e) { alert("That file could not be read as a Kujo project."); }
      };
      r.readAsText(f);
    };
    inp.click();
  };

  function copy(text) {
    const done = ok => flashSave(ok ? "copied" : "copy blocked \u2014 select it and press Ctrl+C");
    const legacy = () => {
      let ok = false;
      try {
        const ta = document.createElement("textarea");
        ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
        document.body.appendChild(ta); ta.select();
        ok = document.execCommand("copy"); ta.remove();
      } catch (_) { ok = false; }
      done(ok);
    };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        const p = navigator.clipboard.writeText(text);
        if (p && p.then) p.then(() => done(true)).catch(legacy);
        else done(true);
      } else legacy();
    } catch (e) { legacy(); }
  }
  function download(name, text) {
    const b = new Blob([text], { type: "text/plain;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(b); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  function flashSave(msg) {
    $("savestate").textContent = msg || "saved " + clock(new Date());
  }

  /* ================= main loop ================= */
  function persist() {
    S.text = editor.value;
    S.title = $("doctitle").value;
    save(S);
    fileLabel();
  }
  function fileLabel() {
    const el = $("filelabel");
    if (!el) return;
    const slug = String($("doctitle").value || "song").toLowerCase()
      .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "song";
    el.textContent = slug + ".kujo";
  }
  function onEdit(fromVault) {
    if (!fromVault) { ambMarks = {}; pending = null; }
    persist();
    refresh();
    if (typeof seedRhyme === "function") seedRhyme();
    /* the sing card is in the Analyze tab: flushPanels() draws it if that is
       what is on screen */
    flushPanels();
  }
  function refresh() {
    /* which language is this draft? auto reads it, and the reader can overrule
       the guess with one click — a two-line draft can fool any rule. */
    const det = K.detectLang(editor.value);
    const choice = S.lang || "auto";
    const use = choice === "auto" ? det.lang : choice;
    K.setLang(use);
    A = K.analyze(editor.value);
    A.detected = det; A.langChoice = choice;
    applySectionNames();
    renderGutter();                 /* beside the caret: always current */
    renderSectionStrip();
    chordState.dirty = true;
    /* everything else is marked stale and drawn when it is next in front of the
       reader, rather than while they are still typing */
    dirty.analyze = dirty.chords = dirty.sing = dirty.deliver = true;
    flushPanels();
    const est = A.totals.estimated || [];
    const ds = $("dictstat");
    if (A.pack) {
      /* Tok Pisin has no pronunciation dictionary on this machine: it has
         rules, and it says so rather than borrowing CMUdict's numbers. */
      const TP = window.KUJO_TP;
      ds.textContent = "Tok Pisin · rules + " + (TP ? TP.words.length : 0) + "-word list";
      ds.title = "Syllables are counted from the spelling (one per vowel, ai/au/oi as one). " +
        "Stress is assumed penultimate and is approximate — Tok Pisin stress is weak and varies by region. " +
        "Nothing here comes from CMUdict.";
      ds.style.color = "#8f7f5e";
    } else if (K.dictReady()) {
      const wl = A.totals.wordless || 0;
      ds.textContent = "CMUdict " + Math.round(K.dictSize() / 1000) + "k · " +
        (wl ? wl + " line" + (wl > 1 ? "s" : "") + " unreadable"
            : est.length ? est.length + " word" + (est.length > 1 ? "s" : "") + " by rule" : "every word exact");
      ds.title = wl
        ? wl + " line" + (wl > 1 ? "s contain" : " contains") + " no words I can read — symbols, digits or another script. " +
          (wl > 1 ? "They are" : "It is") + " counted as zero syllables, not guessed at."
        : est.length
          ? "Counted by spelling rule, not pronunciation: " + est.slice(0, 12).join(", ") + (est.length > 12 ? "…" : "")
          : "Syllables and stress come from the pronunciation dictionary.";
      ds.style.color = (wl || est.length) ? "#c99a55" : "#5f666f";
    } else {
      ds.textContent = "no dictionary · heuristic only";
    }
    $("f-lines").textContent = A.totals.lines;
    $("f-syl").textContent = A.totals.syllables;
    $("f-rhy").textContent = A.totals.rhymeDensity + "%";
    $("f-words").textContent = A.totals.words;
    const longest = A.lines.slice().sort((a, b) => b.syllables - a.syllables)[0];
    $("f-hint").textContent = longest ? `longest line: ${longest.syllables} syllables` : "";
  }

  let t = null;
  editor.addEventListener("input", () => {
    clearTimeout(t);
    t = setTimeout(() => onEdit(), 150);
  });
  /* one write per frame: on a 120 Hz display a scroll can deliver more than one
     event per frame, and each write forces the gutter's transform to be
     recalculated for no visible difference */
  let scrollRaf = 0;
  editor.addEventListener("scroll", () => {
    if (scrollRaf) return;
    const raf = (typeof requestAnimationFrame === "function")
      ? requestAnimationFrame : (f => setTimeout(f, 16));
    scrollRaf = raf(() => {
      scrollRaf = 0;
      const gin = $("gin");
      if (gin) gin.style.transform = `translateY(${-editor.scrollTop}px)`;
    });
  }, { passive: true });
  /* Q12 — the gutter sits on the editor's line box. If the environment gives
     the textarea a different line height than the token (a user stylesheet, a
     minimum-font-size setting, a future font change), the gutter follows the
     editor instead of quietly drifting out of step with the syllable counts. */
  (function syncLineHeight() {
    try {
      const lh = parseFloat(getComputedStyle(editor).lineHeight);
      if (lh && lh > 4 && Math.abs(lh - 26) > 0.5) {
        document.documentElement.style.setProperty("--line-h", lh + "px");
      }
    } catch (e) {}
  })();

  /* F11: the title used to serialise the whole state and write it synchronously
     on every keystroke, while the editor ten lines away debounced its own saves
     by 150 ms. Same debounce, same reason; the label still updates immediately
     because it is text, not storage. */
  let titleT = 0;
  const saveTitle = () => { clearTimeout(titleT); titleT = 0; persist(); };
  $("doctitle").addEventListener("input", () => {
    fileLabel();
    clearTimeout(titleT);
    titleT = setTimeout(saveTitle, 250);
  });
  $("doctitle").addEventListener("blur", () => { if (titleT) saveTitle(); });

  document.addEventListener("keydown", e => {
    /* a held key repeats every ~30 ms, and each of these writes the whole
       profile: one snapshot per press, not one per repeat */
    if (e.repeat || composing(e)) return;
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === "s" || e.key === "S")) {
      e.preventDefault();
      snapshot("manual");
      renderDrafts();
      flashSave("snapshot saved " + clock(new Date()));
    }
  });

  /* auto-snapshot every 4 minutes of active editing */
  setInterval(() => {
    /* a hidden tab cannot be "four minutes of active editing", and the write it
       would do is the largest one the app makes */
    if (document.hidden) return;
    if (Date.now() - (S.lastSnap || 0) > 4 * 60 * 1000) snapshot("auto");
  }, 60 * 1000);

  /* A 150 ms debounce is a deliberate trade; a hard close, a crash or a Ctrl+W
     must not charge the writer for it. Both pending writes flush here. */
  window.addEventListener("pagehide", () => {
    if (t) { clearTimeout(t); t = 0; persist(); }
    if (titleT) saveTitle();
  });

  /* The rhyme index is built on first use and costs about 90 ms. On a new song
     that first use is the first line the reader types — seedRhyme has nothing
     to seed until the draft has a last word. Build it after the first paint
     instead, when the machine is otherwise idle. */
  (function warmRhymeIndex() {
    const go = () => { try { K.dictReady(); K.rhymesForWord("time", {}); } catch (e) {} };
    if (typeof requestIdleCallback === "function") requestIdleCallback(go, { timeout: 3000 });
    else setTimeout(go, 1200);
  })();

  if (!load() || S.history.length === 0) snapshot("opened");

  if ($("helptour")) $("helptour").onclick = () => tourStart();
  document.addEventListener("keydown", e => {
    if (!tourOpen) return;
    if (e.key === "Escape") { e.preventDefault(); tourEnd(true); }
    if (e.key === "ArrowRight") { e.preventDefault(); $("tournext") && $("tournext").click(); }
    if (e.key === "ArrowLeft") { e.preventDefault(); $("tourback") && $("tourback").click(); }
  });

  wireGenres();
  wirePlayer();
  wireMelody();
  wireRhyme();

  refresh();
  if (!S.onboarded) setTimeout(tourStart, 500);
  seedRhyme();
  if (!chordState.data) renderChords();
  if (S.melOct == null) { S.melOct = autoOctave(); persist(); renderChords(); }
  renderSing();
  showView("write");
})();
