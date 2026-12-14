/* ==========================================================================
   Skill Master — Arc v1 Web Workbench Client
   Zero external dependencies · All Phase 1-4 capabilities + 30d Heatmap
   ========================================================================== */

const AGENT_INFO = {
  agents: { label: "Antigravity", color: "#5b6ef5" },
  claude: { label: "Claude Code", color: "#d97757" },
  codex: { label: "Codex", color: "#10a37f" },
  gemini: { label: "Gemini CLI", color: "#3b82f6" },
};

const AGENT_TITLES = {
  all: "全部空间",
  claude: "Claude Code 空间",
  codex: "Codex 空间",
  agents: "Antigravity 空间",
  gemini: "Gemini CLI 空间",
};

const OWNER_LABELS = {
  "npx-skills": "npx skills",
  "skills-manager": "Skills Manager",
  "local-dev-repo": "本地 Git 仓",
  "app-bundled": "软件自带",
  "git-clone": "Git Clone",
  "github-bound": "GitHub 绑定",
  untracked: "未绑定源",
};

const DIFF_LABELS = {
  identical: { tag: "内容一致", cls: "pill", tip: "多目录物理副本完全相同，可统一为单源 Junction。" },
  "cache-noise-only": { tag: "仅缓存差异", cls: "pill", tip: "核心 SKILL.md 与脚本 0 差异，仅多了 __pycache__ 等缓存文件。" },
  "local-config-only": { tag: "私有配置不同", cls: "pill warn", tip: "仅本地私有配置（如 config/servers.json）存在差异，切勿盲目覆盖。" },
  "host-adaptation": { tag: "宿主适配", cls: "pill", tip: "仅不同 Agent 称呼或脚本路径微调，属正常差异。" },
  "version-drift": { tag: "版本分叉", cls: "pill danger", tip: "多目录技能正文内容已不同，建议核对后统一成新版。" },
};

const UPDATE_LABELS = {
  "update-available": { label: "有新版", cls: "pill update-ready" },
  "local-modified": { label: "本地已改", cls: "pill warn" },
  "up-to-date": { label: "已是最新", cls: "pill tool-on" },
  untracked: { label: "未绑定源", cls: "pill" },
  "local-owned": { label: "本地自管", cls: "pill" },
  error: { label: "检查失败", cls: "pill danger" },
};

const DOCTOR_CAT_LABELS = {
  runtime: "运行时",
  portability: "跨工具兼容",
  "silent-failure": "静默失败",
  routing: "触发与篇幅",
};

const VIEW_TITLES = {
  skills: null, // uses AGENT_TITLES[state.agent]
  stashed: "暂存柜",
  heatmap: "近 30 天调用统计",
  updates: "更新与回滚",
  doctor: "健康体检",
  install: "安装技能",
};

const state = {
  report: null,
  telemetry: null,
  updates: [],
  snapshots: [],
  view: "skills",
  filter: "all",
  doctorCategory: "all",
  agent: "all",
  sort: "active-first",
  groupMode: "suite",
  expandedSuites: new Set(),
  expandedUpdateSuites: new Set(),
  selectedDay: undefined, // undefined = auto-show latest active day; "" = user collapsed; "YYYY-MM-DD" = pinned day
  search: "",
  selected: new Set(),
  drawerSkill: null,
  lastUndo: null,
  theme: "mist",
  checkingUpdates: false,
  hasFullUpdateCheck: false,
  updateCheckSeq: 0,
  updatesError: null,
  loadingTelemetry: false,
  telemetryError: null,
  cmdActiveIndex: 0,
  cmdItems: [],
};

const ICON_CHEVRON = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>`;
const ICON_CHECK_CIRCLE = `<span class="inline-status-icon" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="m9 12 2 2 4-4"/></svg></span>`;

const $ = (sel) => document.querySelector(sel);

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function needsBinding(sk) {
  return !sk.source?.repo && sk.owner !== "local-dev-repo" && sk.owner !== "app-bundled";
}

function getUpdateFor(name) {
  return state.updates.find((u) => u.name === name);
}

/* ============================================================
   UNIFIED APPLE-HIG MOTION PRIMITIVES (Interruptible & Reduced-Motion Safe)
   ============================================================ */
const REDUCED_MOTION_MQ = window.matchMedia?.("(prefers-reduced-motion: reduce)");
function prefersReducedMotion() {
  return Boolean(REDUCED_MOTION_MQ?.matches);
}

function animateSwap(el, keyframes, opts) {
  if (!el || prefersReducedMotion() || typeof el.animate !== "function") return null;
  if (el._smAnim) {
    try { el._smAnim.cancel(); } catch {}
  }
  const anim = el.animate(keyframes, { fill: "none", ...opts });
  el._smAnim = anim;
  anim.onfinish = () => { if (el._smAnim === anim) el._smAnim = null; };
  anim.oncancel = () => { if (el._smAnim === anim) el._smAnim = null; };
  return anim;
}

function setCounterText(el, nextValue) {
  if (!el) return;
  const next = String(nextValue);
  const prev = el.textContent;
  if (prev === next) return;
  el.textContent = next;
  if (prev && prev !== "-") {
    animateSwap(
      el,
      [
        { transform: "translate3d(0, -2px, 0) scale(1.08)", opacity: 0.72 },
        { transform: "translate3d(0, 0, 0) scale(1)", opacity: 1 },
      ],
      { duration: 180, easing: "cubic-bezier(0.32, 0.72, 0, 1)" }
    );
  }
}

let pillRafId = 0;
let pillForceInstant = false;

function ensureTabIndicator(container) {
  let ind = container.querySelector(":scope > .tab-indicator");
  if (!ind) {
    ind = document.createElement("span");
    ind.className = "tab-indicator";
    ind.setAttribute("aria-hidden", "true");
    container.prepend(ind);
    container.classList.add("has-indicator");
  }
  return ind;
}

function measureAndApplyPills(containers, instant = false) {
  const valid = containers.filter(Boolean);
  if (valid.length === 0) return;

  // Phase 1: Batch DOM reads (zero interleaved read/write layout thrash)
  const measurements = valid.map((container) => {
    const ind = ensureTabIndicator(container);
    const active = container.querySelector(".arc-tab.active:not([hidden])");
    if (!active || container.hidden || active.offsetWidth === 0) {
      return { ind, visible: false };
    }
    return {
      ind,
      visible: true,
      left: active.offsetLeft,
      top: active.offsetTop,
      width: active.offsetWidth,
      height: active.offsetHeight,
      shouldSnap: instant || !ind.classList.contains("is-ready") || prefersReducedMotion(),
    };
  });

  // Phase 2: Batch DOM writes
  const snapped = [];
  for (const m of measurements) {
    if (!m.visible) {
      m.ind.classList.remove("is-ready");
      continue;
    }
    if (m.shouldSnap) {
      m.ind.classList.add("is-instant");
      snapped.push(m.ind);
    }
    m.ind.style.width = `${m.width}px`;
    m.ind.style.height = `${m.height}px`;
    m.ind.style.transform = `translate3d(${m.left}px, ${m.top}px, 0)`;
    m.ind.classList.add("is-ready");
  }

  if (snapped.length > 0) {
    requestAnimationFrame(() => {
      for (const ind of snapped) ind.classList.remove("is-instant");
    });
  }
}

function syncSlidingPill(container, instant = false) {
  if (!container) return;
  measureAndApplyPills([container], instant);
}

function syncAllSlidingPills(instant = false) {
  if (instant) pillForceInstant = true;
  if (pillRafId) return;
  pillRafId = requestAnimationFrame(() => {
    const useInstant = pillForceInstant;
    pillRafId = 0;
    pillForceInstant = false;
    measureAndApplyPills(
      [$("#status-filters"), $("#group-mode-toggle"), $("#doctor-category-filters")],
      useInstant
    );
  });
}

function updateToastLift() {
  const toast = $("#toast");
  const dock = $("#batch-dock");
  if (!toast) return;
  const dockVisible = Boolean(dock && dock.classList.contains("is-visible"));
  const lift = dockVisible ? -Math.max(56, (dock.offsetHeight || 48) + 12) : 0;
  toast.style.setProperty("--toast-lift", `${lift}px`);
  toast.classList.toggle("with-dock", dockVisible);
}

function hideToast() {
  const el = $("#toast");
  if (!el) return;
  state.lastUndo = null;
  if (el.contains(document.activeElement)) {
    document.activeElement.blur();
  }
  el.classList.remove("is-visible");
  el.setAttribute("aria-hidden", "true");
  el.inert = true;
}

function showToast(msg, undoAction = null) {
  const el = $("#toast");
  const undoBtn = $("#toast-undo");
  $("#toast-msg").textContent = msg;
  state.lastUndo = undoAction;
  undoBtn.hidden = !undoAction;
  updateToastLift();
  el.inert = false;
  el.setAttribute("aria-hidden", "false");
  el.classList.add("is-visible");
  const sr = $("#sr-status");
  if (sr) {
    sr.textContent = "";
    requestAnimationFrame(() => { sr.textContent = msg; });
  }
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => {
    hideToast();
  }, undoAction ? 8000 : 3400);
}

async function api(url, opts) {
  const res = await fetch(url, opts);
  const raw = await res.text();
  let data = null;
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    throw new Error(
      res.status === 404
        ? `接口不存在 (${url})，如刚更新过代码请重启 sm ui`
        : `服务返回异常 (${res.status}): ${raw.slice(0, 80)}`
    );
  }
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `请求失败 (${res.status})`);
  }
  return data;
}

/* ============================================================
   THEME PERSISTENCE & RESPONSIVE DRAWER / INSPECTOR SYNC
   ============================================================ */
const MOBILE_MQ = window.matchMedia?.("(max-width: 960px)");
const WIDE_INSPECTOR_MQ = window.matchMedia?.("(min-width: 1600px)");
const THEME_STORAGE_KEY = "sm.arc.theme.v2";
let veilRafId = 0;

function isMobileLayout() {
  return Boolean(MOBILE_MQ?.matches);
}

function isWideInspectorLayout() {
  return Boolean(WIDE_INSPECTOR_MQ?.matches);
}

function syncMobileSidebarState(open = false, { restoreFocus = false } = {}) {
  const sidebar = $("#arc-sidebar");
  const scrim = $("#mobile-scrim");
  const menuBtn = $("#btn-mobile-menu");
  const canvas = $("#arc-canvas");
  const topbar = $("#mobile-topbar");
  const dock = $("#batch-dock");
  if (!sidebar) return;
  const wasOpen = sidebar.classList.contains("is-mobile-open");

  if (!isMobileLayout()) {
    sidebar.classList.remove("is-mobile-open");
    sidebar.inert = false;
    sidebar.setAttribute("aria-hidden", "false");
    scrim?.classList.remove("open");
    menuBtn?.setAttribute("aria-expanded", "false");
    if (canvas) canvas.inert = false;
    if (topbar) topbar.inert = false;
    if (dock) dock.inert = state.selected.size === 0;
    return;
  }
  if (!open && sidebar.contains(document.activeElement)) {
    document.activeElement.blur();
  }
  sidebar.classList.toggle("is-mobile-open", open);
  sidebar.inert = !open;
  sidebar.setAttribute("aria-hidden", String(!open));
  scrim?.classList.toggle("open", open);
  menuBtn?.setAttribute("aria-expanded", String(open));
  if (canvas) canvas.inert = open;
  if (topbar) topbar.inert = open;
  if (dock) dock.inert = open || state.selected.size === 0;

  if (open && !wasOpen) {
    requestAnimationFrame(() => $("#btn-mobile-close")?.focus());
  } else if (!open && wasOpen && restoreFocus) {
    requestAnimationFrame(() => menuBtn?.focus());
  }
}

function openMobileMenu() {
  syncMobileSidebarState(true);
}

function closeMobileMenu(restoreFocus = false) {
  syncMobileSidebarState(false, { restoreFocus });
}

function setArcTheme(themeName, persist = true, animate = true) {
  const valid = ["mist", "periwinkle", "sunset", "glacier", "midnight", "ember"];
  const next = valid.includes(themeName) ? themeName : "mist";
  const prev = state.theme;
  const shell = $("#arc-shell");
  const veil = $("#arc-theme-veil");

  if (animate && prev !== next && veil && shell && !prefersReducedMotion()) {
    const currentVeilOpacity = Number.parseFloat(getComputedStyle(veil).opacity || "0");
    if (currentVeilOpacity <= 0.05) {
      const prevGrad = getComputedStyle(shell).getPropertyValue("--frame-grad").trim();
      if (prevGrad) {
        if (veilRafId) {
          cancelAnimationFrame(veilRafId);
          veilRafId = 0;
        }
        veil.style.background = prevGrad;
        veil.classList.add("is-fading");
        void veil.offsetWidth;
      }
    }
  }

  state.theme = next;
  document.documentElement.dataset.theme = next;
  shell.dataset.theme = next;
  document.querySelectorAll("#theme-dots .space-dot-btn").forEach((b) => {
    const isActive = b.dataset.theme === next;
    b.classList.toggle("active", isActive);
    b.setAttribute("aria-checked", String(isActive));
  });

  if (veil && veil.classList.contains("is-fading")) {
    if (veilRafId) cancelAnimationFrame(veilRafId);
    veilRafId = requestAnimationFrame(() => {
      veilRafId = 0;
      veil.classList.remove("is-fading");
    });
  }

  if (persist) {
    try { localStorage.setItem(THEME_STORAGE_KEY, next); } catch {}
  }
}

function initPersistedAppearance() {
  try {
    const savedTheme = localStorage.getItem(THEME_STORAGE_KEY);
    if (savedTheme) {
      setArcTheme(savedTheme, false, false);
    } else {
      // Preserve opt-in dark preferences from v1; migrate old auto-set light themes to calm silver default
      const legacyTheme = localStorage.getItem("sm.arc.theme");
      if (legacyTheme === "midnight" || legacyTheme === "ember") {
        setArcTheme(legacyTheme, true, false);
      } else {
        setArcTheme("mist", false, false);
      }
    }
  } catch {
    setArcTheme("mist", false, false);
  }
  const isMac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || "");
  const kbd = $("#cmd-kbd");
  if (kbd) kbd.textContent = isMac ? "⌘K" : "Ctrl K";

  syncMobileSidebarState(false);
  MOBILE_MQ?.addEventListener?.("change", () => syncMobileSidebarState(false));
  WIDE_INSPECTOR_MQ?.addEventListener?.("change", () => {
    const card = $("#peek-modal .peek-card");
    if (card) card.setAttribute("aria-modal", String(!isWideInspectorLayout()));
    syncAllSlidingPills(true);
  });

  if (typeof ResizeObserver === "function") {
    const ro = new ResizeObserver(() => {
      syncAllSlidingPills(true);
      updateToastLift();
    });
    for (const el of [$("#arc-canvas"), $("#status-filters"), $("#group-mode-toggle"), $("#doctor-category-filters"), $("#batch-dock")]) {
      if (el) ro.observe(el);
    }
  } else {
    window.addEventListener("resize", () => {
      syncAllSlidingPills(true);
      updateToastLift();
    });
  }
}

/* ============================================================
   INITIAL DATA LOAD
   ============================================================ */
async function loadScan() {
  const [scanData, snapData, telData] = await Promise.all([
    api("/api/scan"),
    api("/api/snapshots").catch(() => ({ snapshots: [] })),
    api("/api/telemetry").catch(() => ({ summary: null })),
  ]);
  state.report = scanData;
  state.snapshots = snapData.snapshots || [];
  state.telemetry = telData.summary || null;
  state.selected.clear();
  renderAll();
  if (state.drawerSkill) {
    openDrawer(state.drawerSkill);
  }
}

function renderAll() {
  if (!state.report) return;
  renderSidebarAndHeader();
  renderSidebarSuites();
  renderWhisperStrip();
  renderSkillsList();
  renderHeatmapView();
  renderUpdatesView();
  renderDoctorView();
}

function updateCanvasTitle() {
  const custom = VIEW_TITLES[state.view];
  const nextTitle = custom ?? (AGENT_TITLES[state.agent] || "全部空间");
  const h1 = $("#page-title");
  if (h1.textContent !== nextTitle) {
    h1.textContent = nextTitle;
    animateSwap(
      h1,
      [
        { opacity: 0.45, transform: "translate3d(0, 3px, 0)" },
        { opacity: 1, transform: "translate3d(0, 0, 0)" },
      ],
      { duration: 150, easing: "cubic-bezier(0.2, 0, 0, 1)" }
    );
  }
}

function updateCanvasActions() {
  if (!state.report) return;
  const unboundCount = state.report.skills.filter(needsBinding).length;
  const availCount = state.updates.filter((u) => u.status === "update-available").length;
  const fixableDefects = getAutoFixableDefects();

  const discBtn = $("#btn-discover-batch");
  const hmBtn = $("#btn-heatmap-refresh-top");
  const fixAllBtn = $("#btn-doctor-fix-all-top");
  const updAllBtn = $("#btn-update-all-top");
  const chkBtn = $("#btn-check-updates");
  const refreshBtn = $("#btn-refresh");

  const v = state.view;
  discBtn.hidden = !(unboundCount > 0 && (v === "skills" || v === "updates"));
  discBtn.textContent = `查找仓库 (${unboundCount})`;

  hmBtn.hidden = v !== "heatmap";
  if (!state.loadingTelemetry) {
    hmBtn.disabled = false;
    hmBtn.textContent = "刷新 30 天日志";
  }

  fixAllBtn.hidden = !(v === "doctor" && fixableDefects.length > 0);
  fixAllBtn.textContent = `一键修复全部 (${fixableDefects.length})`;

  updAllBtn.hidden = !(v === "updates" && availCount > 0);
  updAllBtn.textContent = `全部升级 (${availCount})`;

  chkBtn.hidden = !(v === "skills" || v === "updates");
  chkBtn.className = v === "updates" && availCount > 0 ? "pill-btn" : "pill-btn primary";

  refreshBtn.hidden = v === "install";
}

function getAutoFixableDefects() {
  if (!state.report?.defects) return [];
  const seen = new Set();
  const list = [];
  for (const d of state.report.defects) {
    if (d.kind !== "utf8-bom" && d.kind !== "skill-md-casing") continue;
    const key = `${d.skill}::${d.kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    list.push({ name: d.skill, kind: d.kind });
  }
  return list;
}

function renderSidebarAndHeader() {
  const s = state.report.summary;
  setCounterText($("#nav-count-skills"), s.totalUnique);
  setCounterText($("#side-agent-all"), s.activeUnique);
  setCounterText($("#side-agent-agents"), s.byAgentActive.agents);
  setCounterText($("#side-agent-claude"), s.byAgentActive.claude);
  setCounterText($("#side-agent-codex"), s.byAgentActive.codex);
  setCounterText($("#side-agent-gemini"), s.byAgentActive.gemini);

  const hasGeminiSkills = state.report.skills.some(
    (sk) => sk.activeAgents.includes("gemini") || sk.stashedAgents.includes("gemini")
  );
  $("#btn-agent-gemini").hidden = !hasGeminiSkills && state.agent !== "gemini";

  const stashedAnyCount = state.report.skills.filter((sk) => sk.stashedAgents.length > 0).length;
  setCounterText($("#meta-active"), s.activeUnique);
  setCounterText($("#meta-stashed"), stashedAnyCount);
  $("#meta-goto-stashed").style.color = stashedAnyCount > 0 ? "var(--accent)" : "var(--muted)";
  setCounterText($("#meta-tracked"), `${s.trackedSources}/${s.totalUnique}`);

  const totalDefects = s.defectsHigh + s.defectsMedium + s.defectsLow;
  const metaHealth = $("#meta-health");
  metaHealth.textContent =
    s.defectsHigh > 0 ? `${s.defectsHigh} 高危` : totalDefects > 0 ? `${totalDefects} 项提示` : "全健康";
  metaHealth.style.color =
    s.defectsHigh > 0 ? "var(--danger)" : totalDefects > 0 ? "var(--warn)" : "var(--ok)";

  const stashedNav = $("#nav-count-stashed");
  setCounterText(stashedNav, stashedAnyCount);
  stashedNav.hidden = stashedAnyCount === 0;

  const stashTab = document.querySelector('#status-filters .arc-tab[data-filter="stashed"]');
  if (stashTab) {
    stashTab.hidden = stashedAnyCount === 0 && state.filter !== "stashed";
    stashTab.textContent = stashedAnyCount > 0 ? `已暂存 (${stashedAnyCount})` : "已暂存";
  }

  const unboundCount = state.report.skills.filter(needsBinding).length;
  const untrackedTab = document.querySelector('#status-filters .arc-tab[data-filter="untracked"]');
  if (untrackedTab) {
    untrackedTab.hidden = unboundCount === 0 && state.filter !== "untracked";
    untrackedTab.textContent = unboundCount > 0 ? `未关联仓库 (${unboundCount})` : "未关联仓库";
  }

  const availCount = state.updates.filter((u) => u.status === "update-available").length;
  const updNav = $("#nav-count-updates");
  const updDot = $("#nav-dot-updates");
  setCounterText(updNav, availCount);
  updNav.hidden = availCount === 0;
  updDot.hidden = availCount === 0;

  const defNav = $("#nav-count-defects");
  setCounterText(defNav, totalDefects);
  defNav.hidden = totalDefects === 0;

  const hasTelemetry = Boolean(state.report.telemetryUpdatedAt);
  const coldActive = state.report.skills.filter(
    (sk) => sk.activeAgents.length > 0 && (sk.hits30d ?? 0) === 0
  );
  const coldTab = document.querySelector('#status-filters .arc-tab[data-filter="cold"]');
  if (coldTab) {
    coldTab.hidden = (!hasTelemetry || coldActive.length === 0) && state.filter !== "cold";
    coldTab.textContent = `30天未用 (${coldActive.length})`;
  }
  const hmNav = $("#nav-count-heatmap");
  if (hmNav) {
    const totalHits = state.telemetry?.totalHits ?? 0;
    hmNav.hidden = !hasTelemetry || totalHits === 0;
    setCounterText(hmNav, totalHits);
  }

  updateCanvasTitle();
  updateCanvasActions();
  syncAllSlidingPills();
}

function getSuiteKey(sk) {
  if (sk.source?.repo) return `repo:${sk.source.repo}`;
  if (sk.owner === "local-dev-repo" && sk.source?.url) {
    const m = sk.source.url.match(/[\\/]Dev[\\/][^\\/]+[\\/]([^\\/]+)/i);
    if (m) return `local:${m[1]}`;
  }
  return null;
}

function getSuiteDisplayName(key) {
  if (key.startsWith("repo:")) return key.slice(5);
  if (key.startsWith("local:")) return `${key.slice(6)}（本地仓）`;
  return key;
}

function renderSidebarSuites() {
  const section = $("#sidebar-suites-section");
  const el = $("#sidebar-suites");
  const buckets = new Map();
  for (const sk of state.report.skills) {
    const k = getSuiteKey(sk);
    if (!k) continue;
    buckets.set(k, (buckets.get(k) ?? 0) + 1);
  }
  const suites = Array.from(buckets.entries())
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6);

  if (suites.length === 0) {
    section.hidden = true;
    el.innerHTML = "";
    return;
  }
  section.hidden = false;

  el.innerHTML = suites
    .map(([key, count]) => {
      const label = key.startsWith("repo:")
        ? key.slice(5)
        : key.startsWith("local:")
          ? key.slice(6)
          : key;
      const query = key.startsWith("repo:") ? key.slice(5) : label;
      return `
        <button type="button" class="arc-nav-item" data-jump-suite="${esc(key)}" data-jump-query="${esc(query)}">
          <span class="arc-nav-icon" aria-hidden="true">${ICON_CHEVRON}</span>
          <span class="arc-nav-label">${esc(label)}</span>
          <span class="arc-nav-num">${count}</span>
        </button>
      `;
    })
    .join("");
}

function invalidateUpdatesFor(names) {
  const set = new Set(Array.isArray(names) ? names : [names]);
  state.updates = state.updates.filter((u) => !set.has(u.name));
  state.updateCheckSeq++;
}

function renderWhisperStrip() {
  const strip = $("#whisper-strip");
  const textEl = $("#whisper-text");
  const actBtn = $("#whisper-action");

  if (state.view === "stashed") {
    strip.hidden = true;
    return;
  }

  const avail = state.updates.filter((u) => u.status === "update-available");

  if (avail.length > 0) {
    const sample = avail
      .slice(0, 2)
      .map((u) => `<strong>${esc(u.name)}</strong>${u.remoteVersion ? `（${esc(u.remoteVersion)}）` : ""}`)
      .join("、");
    const more = avail.length > 2 ? ` 等 ${avail.length} 个技能` : "";
    textEl.innerHTML = `<span class="whisper-badge">可升级</span><span>${sample}${more} 有新版本，升级前支持查看文件变更与风险提示。</span>`;
    actBtn.textContent = avail.length === 1 ? "查看变更" : "查看更新";
    actBtn.onclick = () => {
      if (avail.length === 1) openDiffPreviewModal(avail[0].name, false);
      else switchView("updates");
    };
    strip.hidden = false;
    return;
  }

  // Unbound skills already have a dedicated top-bar button "查找仓库 (N)" — no duplicate CTA here
  strip.hidden = true;
}

/* ============================================================
   SKILLS LIBRARY LIST (ARC BORDERLESS ROWS & SUITES)
   ============================================================ */
function getFilteredSkills() {
  const q = state.search.trim().toLowerCase();
  const list = state.report.skills.filter((sk) => {
    if (state.agent !== "all") {
      if (!sk.activeAgents.includes(state.agent) && !sk.stashedAgents.includes(state.agent)) {
        return false;
      }
    }
    const isActiveInScope =
      state.agent === "all" ? sk.activeAgents.length > 0 : sk.activeAgents.includes(state.agent);
    const isStashedInScope =
      state.agent === "all" ? sk.stashedAgents.length > 0 : sk.stashedAgents.includes(state.agent);

    if (state.filter === "active" && !isActiveInScope) return false;
    if (state.filter === "stashed" && !isStashedInScope) return false;
    if (state.filter === "auto" && (sk.visibility !== "auto" || !isActiveInScope)) return false;
    if (state.filter === "slash-only" && sk.visibility !== "slash-only") return false;
    if (state.filter === "cold" && (!isActiveInScope || (sk.hits30d ?? 0) > 0)) return false;
    if (state.filter === "untracked" && !needsBinding(sk)) return false;

    if (q) {
      const hay = `${sk.name} ${sk.description} ${OWNER_LABELS[sk.owner] ?? ""} ${sk.source.repo ?? ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (state.sort === "active-first") {
    list.sort((a, b) => (b.activeAgents.length > 0 ? 1 : 0) - (a.activeAgents.length > 0 ? 1 : 0) || a.name.localeCompare(b.name));
  } else if (state.sort === "stashed-first") {
    list.sort((a, b) => (b.stashedAgents.length > 0 ? 1 : 0) - (a.stashedAgents.length > 0 ? 1 : 0) || a.name.localeCompare(b.name));
  } else if (state.sort === "hits-desc") {
    list.sort((a, b) => (b.hits30d ?? -1) - (a.hits30d ?? -1) || a.name.localeCompare(b.name));
  } else if (state.sort === "hits-asc") {
    list.sort((a, b) => (a.hits30d ?? 999999) - (b.hits30d ?? 999999) || a.name.localeCompare(b.name));
  } else {
    list.sort((a, b) => a.name.localeCompare(b.name));
  }
  return list;
}

function updateBatchDock() {
  const dock = $("#batch-dock");
  const n = state.selected.size;
  const visible = n > 0;
  if (!visible && dock.contains(document.activeElement)) {
    document.activeElement.blur();
  }
  dock.inert = !visible;
  dock.classList.toggle("is-visible", visible);
  dock.setAttribute("aria-hidden", String(!visible));
  if (visible) {
    setCounterText($("#batch-count"), `已选中 ${n} 个技能`);
  }
  updateToastLift();
}

function renderSingleSkillRow(sk, { hideRepo = false } = {}) {
  const selected = state.selected.has(sk.name);
  const inspecting = state.drawerSkill === sk.name;
  const isChecked = selected ? "checked" : "";
  const isOn =
    state.agent === "all" ? sk.activeAgents.length > 0 : sk.activeAgents.includes(state.agent);

  const triggerBadge =
    sk.visibility === "slash-only"
      ? `<span class="pill trigger-manual" title="不会自动触发，需要输入 /${esc(sk.name)} 手动调用">仅 /命令</span>`
      : "";

  const capBadge = sk.hasScripts
    ? `<span class="pill warn" title="包含 ${sk.scriptFiles.length} 个可执行脚本，运行时会使用当前工具的终端权限">含脚本·${sk.scriptFiles.length}</span>`
    : "";

  const usageStat =
    typeof sk.hits30d === "number"
      ? sk.hits30d > 0
        ? `<span class="row-stat" title="近 30 天实际触发 ${sk.hits30d} 次（${sk.sessions30d ?? 0} 个会话，最近：${sk.lastSeen ? sk.lastSeen.slice(0, 10) : "-"}）">30天 ${sk.hits30d}次</span>`
        : `<span class="row-stat is-cold" title="近 30 天未使用">30天 未用</span>`
      : "";

  const upd = getUpdateFor(sk.name);
  const updBadge =
    upd?.status === "update-available"
      ? `<span class="pill update-ready">${esc(upd.remoteVersion || "有新版")}</span>`
      : "";

  const defectBadge =
    sk.defects.length > 0
      ? `<span class="pill ${sk.defects.some((d) => d.severity === "HIGH") ? "danger" : "warn"}">体检·${sk.defects.length}</span>`
      : "";

  const repoText = hideRepo
    ? ""
    : sk.source.repo
      ? `<span class="row-repo">${esc(sk.source.repo)}</span>`
      : needsBinding(sk)
        ? `<button type="button" class="btn-link" data-discover-one="${esc(sk.name)}">查找仓库</button>`
        : `<span class="row-repo">${esc(OWNER_LABELS[sk.owner] ?? sk.owner)}</span>`;

  const agentDots = [
    ...sk.activeAgents.map((a) => {
      const info = AGENT_INFO[a] ?? { label: a, color: "#64748b" };
      return `<span class="mini-agent"><i style="background:${info.color}"></i>${esc(info.label)}</span>`;
    }),
    ...sk.stashedAgents.map((a) => {
      const info = AGENT_INFO[a] ?? { label: a, color: "#94a3b8" };
      return `<span class="mini-agent off" title="已暂存，不参与触发"><i style="background:${info.color}"></i>${esc(info.label)}</span>`;
    }),
  ].join("");

  return `
    <div class="arc-row ${isOn ? "" : "is-paused"} ${selected ? "is-selected" : ""} ${inspecting ? "is-inspecting" : ""}" data-open-drawer="${esc(sk.name)}">
      <input type="checkbox" class="row-check" data-name="${esc(sk.name)}" ${isChecked} aria-label="选择技能 ${esc(sk.name)}" />
      <div class="row-main">
        <div class="row-top">
          <span class="row-name">${esc(sk.name)}</span>
          ${repoText}
          ${triggerBadge}
          ${usageStat}
          ${capBadge}
          ${updBadge}
          ${defectBadge}
        </div>
        <div class="row-desc">${esc(sk.description || "暂无简介，点击查看技能详情")}</div>
      </div>
      <div class="agent-dots-row">${agentDots}</div>
      <div class="skill-actions">
        ${!isOn ? `<span class="row-status-tag">已暂存</span>` : ""}
        <button type="button" class="arc-switch" role="switch" aria-checked="${isOn}" aria-label="${isOn ? "暂存" : "恢复"} ${esc(sk.name)}" data-toggle-skill="${esc(sk.name)}" data-currently-on="${isOn}" title="${isOn ? "点击暂存（不删文件，随时恢复）" : "点击恢复启用"}"></button>
      </div>
    </div>
  `;
}

function renderSkillsList() {
  const rows = getFilteredSkills();
  const container = $("#skills-list");
  container.removeAttribute("aria-busy");
  const isStashedView = state.view === "stashed";
  $("#status-filters").hidden = isStashedView;
  $("#sort-select-wrap").hidden = isStashedView;
  $("#stashed-intro").hidden = !isStashedView;
  $("#list-meta").textContent = `共 ${rows.length} 个技能 · 点击行查看详情`;

  const allStashedNames = state.report.skills.filter((s) => s.stashedAgents.length > 0).map((s) => s.name);
  $("#btn-restore-all-stashed").hidden = !((state.filter === "stashed" || isStashedView) && allStashedNames.length > 0);

  const coldActiveNames = state.report.skills
    .filter((s) => s.activeAgents.length > 0 && (s.hits30d ?? 0) === 0)
    .map((s) => s.name);
  const stashColdBtn = $("#btn-stash-all-cold");
  stashColdBtn.hidden = !(
    state.report.telemetryUpdatedAt &&
    state.filter === "cold" &&
    coldActiveNames.length > 0
  );
  stashColdBtn.textContent = `一键暂存全部未用 (${coldActiveNames.length})`;

  if (rows.length === 0) {
    if (isStashedView && !state.search.trim()) {
      container.innerHTML = `<div class="empty-state">暂存柜是空的。需要暂时停用某个技能时，在技能库关闭它的开关即可安全收进这里。</div>`;
    } else {
      container.innerHTML = `
        <div class="empty-state">
          当前筛选下没有匹配的技能。
          <div style="margin-top:12px"><button type="button" class="btn btn-secondary btn-sm" data-reset-filters="1">清空筛选条件</button></div>
        </div>
      `;
    }
    updateBatchDock();
    syncAllSlidingPills();
    return;
  }

  if (state.groupMode === "flat" || state.search.trim().length > 0) {
    container.innerHTML = rows.map(renderSingleSkillRow).join("");
    updateBatchDock();
    syncAllSlidingPills();
    return;
  }

  const buckets = new Map();
  const singles = [];
  for (const sk of rows) {
    const k = getSuiteKey(sk);
    if (!k) singles.push(sk);
    else {
      const arr = buckets.get(k) ?? [];
      arr.push(sk);
      buckets.set(k, arr);
    }
  }

  const suites = [];
  for (const [key, items] of buckets.entries()) {
    if (items.length >= 2) suites.push({ key, items });
    else singles.push(...items);
  }
  suites.sort((a, b) => b.items.length - a.items.length);

  const suiteHtml = suites
    .map(({ key, items }) => {
      const expanded = state.expandedSuites.has(key);
      const onCount = items.filter((sk) =>
        state.agent === "all" ? sk.activeAgents.length > 0 : sk.activeAgents.includes(state.agent)
      ).length;
      const offCount = items.length - onCount;
      const updCount = items.filter((sk) => getUpdateFor(sk.name)?.status === "update-available").length;
      const namesJson = esc(JSON.stringify(items.map((x) => x.name)));

      const panelId = `suite-panel-${key.replace(/[^a-zA-Z0-9_-]+/g, "-")}`;
      return `
        <div class="suite-group ${expanded ? "expanded" : ""}">
          <div class="suite-header" data-toggle-suite="${esc(key)}">
            <button type="button" class="suite-head-left suite-trigger" data-toggle-suite="${esc(key)}" aria-expanded="${expanded}" aria-controls="${esc(panelId)}">
              <span class="suite-chevron" aria-hidden="true">${ICON_CHEVRON}</span>
              <div>
                <div class="suite-title">
                  <span>${esc(getSuiteDisplayName(key))}</span>
                  <span class="suite-meta-text">${onCount}/${items.length} 已启用</span>
                  ${updCount > 0 ? `<span class="pill update-ready">${updCount} 可升级</span>` : ""}
                </div>
              </div>
            </button>
            <div class="suite-head-right">
              ${onCount > 0 ? `<button type="button" class="btn btn-warn btn-sm" data-suite-stash='${namesJson}' data-suite-label="${esc(getSuiteDisplayName(key))}">暂存整套</button>` : ""}
              ${offCount > 0 ? `<button type="button" class="btn btn-ok btn-sm" data-suite-unstash='${namesJson}' data-suite-label="${esc(getSuiteDisplayName(key))}">恢复整套</button>` : ""}
            </div>
          </div>
          <div class="suite-collapse" id="${esc(panelId)}" aria-hidden="${!expanded}" ${expanded ? "" : "inert"}>
            <div class="suite-body">
              ${items.map((sk) => renderSingleSkillRow(sk, { hideRepo: true })).join("")}
            </div>
          </div>
        </div>
      `;
    })
    .join("");

  const singlesHtml =
    singles.length > 0
      ? `<div class="group-heading">独立技能 · ${singles.length}</div>` +
        singles.map(renderSingleSkillRow).join("")
      : "";

  container.innerHTML = suiteHtml + singlesHtml;
  updateBatchDock();
  syncAllSlidingPills();
}

function renderHeatmapDayDetail(daily) {
  const detailWrap = $("#hm-day-detail-wrap");
  const detailEl = $("#hm-day-detail");
  if (!detailWrap || !detailEl || !Array.isArray(daily)) return;
  const pickedDay =
    state.selectedDay === ""
      ? null
      : state.selectedDay
        ? daily.find((d) => d.date === state.selectedDay)
        : [...daily].reverse().find((d) => d.total > 0);

  document.querySelectorAll("#hm-calendar-grid .hm-day-cell").forEach((cell) => {
    const isSel = Boolean(pickedDay && cell.dataset.hmDay === pickedDay.date);
    cell.classList.toggle("selected", isSel);
    cell.setAttribute("aria-pressed", String(isSel));
  });

  if (pickedDay) {
    const wasOpen = detailWrap.classList.contains("is-open");
    const prevDate = detailEl.dataset.dayDate;
    detailEl.dataset.dayDate = pickedDay.date;
    const installedSet = new Set((state.report?.skills || []).map((s) => s.name));
    const chips =
      pickedDay.topSkills.length > 0
        ? pickedDay.topSkills
            .map((x) => {
              const isGlobal = installedSet.has(x.skill);
              return `<button type="button" class="pill ${isGlobal ? "" : "usage-cold"}" style="cursor:pointer" data-open-drawer="${esc(x.skill)}" title="${isGlobal ? "点击查看技能详情" : "来自历史会话（项目级或已卸载技能）"}">${esc(x.skill)} · ${x.count}次${isGlobal ? "" : " (项目/历史)"}</button>`;
            })
            .join(" ")
        : `<span style="color:var(--muted)">当天无技能调用记录</span>`;
    detailEl.innerHTML = `
      <div><strong>${esc(pickedDay.date)}</strong> · 共 <strong>${pickedDay.total}</strong> 次触发</div>
      <div style="display:flex;gap:6px;flex-wrap:wrap">${chips}</div>
    `;
    detailWrap.inert = false;
    detailWrap.classList.add("is-open");
    detailWrap.setAttribute("aria-hidden", "false");
    if (wasOpen && prevDate && prevDate !== pickedDay.date) {
      animateSwap(
        detailEl,
        [{ opacity: 0.45, transform: "translate3d(0, 2px, 0)" }, { opacity: 1, transform: "translate3d(0, 0, 0)" }],
        { duration: 150, easing: "cubic-bezier(0.2, 0, 0, 1)" }
      );
    }
  } else {
    if (detailWrap.contains(document.activeElement)) {
      document.activeElement.blur();
    }
    detailWrap.inert = true;
    detailWrap.classList.remove("is-open");
    detailWrap.setAttribute("aria-hidden", "true");
    delete detailEl.dataset.dayDate;
  }
}

/* ============================================================
   30-DAY LOCAL USAGE HEATMAP DASHBOARD (#view-heatmap)
   ============================================================ */
function renderHeatmapView() {
  const emptyEl = $("#heatmap-empty");
  const dashEl = $("#heatmap-dashboard");
  const loadEl = $("#heatmap-loading");
  const tel = state.telemetry;

  if (state.loadingTelemetry && !tel) {
    loadEl.hidden = false;
    emptyEl.hidden = true;
    dashEl.hidden = true;
    return;
  }
  loadEl.hidden = true;

  if (!tel || !Array.isArray(tel.daily) || tel.daily.length === 0) {
    emptyEl.hidden = false;
    dashEl.hidden = true;
    emptyEl.innerHTML = state.telemetryError
      ? `扫描近 30 天本机会话日志失败：${esc(state.telemetryError)}<div style="margin-top:12px"><button type="button" class="btn btn-primary btn-sm" data-retry-telemetry="1">重试扫描</button></div>`
      : "近 30 天暂未在本机会话日志中发现技能调用记录。";
    return;
  }
  emptyEl.hidden = true;
  dashEl.hidden = false;

  const activeSkills = state.report.skills.filter((s) => s.activeAgents.length > 0);
  const usedActive = activeSkills.filter((s) => (s.hits30d ?? 0) > 0);
  const coldActive = activeSkills.filter((s) => (s.hits30d ?? 0) === 0);
  const utilPct = activeSkills.length > 0 ? Math.round((usedActive.length / activeSkills.length) * 100) : 0;

  setCounterText($("#hm-total-hits"), tel.totalHits ?? 0);
  $("#hm-updated-at").textContent = `更新于 ${formatSnapTime(tel.updatedAt)}`;
  setCounterText($("#hm-util-rate"), `${utilPct}%`);
  $("#hm-util-sub").textContent = `${usedActive.length} / ${activeSkills.length} 个已启用技能有调用`;
  setCounterText($("#hm-cold-count"), coldActive.length);

  // Agent share stacked bar
  const agentOrder = [
    { id: "claude", label: "Claude", color: "#d97757" },
    { id: "codex", label: "Codex", color: "#10a37f" },
    { id: "agents", label: "Antigravity", color: "#5b6ef5" },
  ];
  const byAgent = tel.byAgentTotal || {};
  const grandTotal = Math.max(1, tel.totalHits || 0);
  $("#hm-agent-bar").innerHTML = agentOrder
    .map((a) => {
      const n = byAgent[a.id] ?? 0;
      const pct = (n / grandTotal) * 100;
      return pct > 0 ? `<div class="agent-share-seg" style="width:${pct.toFixed(1)}%;background:${a.color}" title="${a.label}: ${n} 次"></div>` : "";
    })
    .join("");
  $("#hm-agent-legend").textContent = agentOrder
    .map((a) => `${a.label} ${byAgent[a.id] ?? 0}`)
    .join(" · ");

  // 30-day calendar heatmap cells
  const daily = tel.daily;
  const maxDay = Math.max(1, ...daily.map((d) => d.total));
  $("#hm-calendar-grid").innerHTML = daily
    .map((d) => {
      let lvl = 0;
      if (d.total > 0) {
        const ratio = d.total / maxDay;
        lvl = ratio >= 0.75 ? 4 : ratio >= 0.45 ? 3 : ratio >= 0.2 ? 2 : 1;
      }
      const shortDate = d.date.slice(5); // MM-DD
      const selCls = state.selectedDay === d.date ? "selected" : "";
      const tipSkills = d.topSkills.slice(0, 3).map((x) => `${x.skill}(${x.count})`).join(", ");
      const title = `${d.date}：${d.total} 次调用${tipSkills ? " · " + tipSkills : ""}`;
      return `
        <button type="button" class="hm-day-cell lvl-${lvl} ${selCls}" data-hm-day="${esc(d.date)}" title="${esc(title)}">
          <span class="hm-day-d">${esc(shortDate)}</span>
          <span class="hm-day-v">${d.total}</span>
        </button>
      `;
    })
    .join("");

  renderHeatmapDayDetail(daily);

  // Top 15 stacked horizontal bars
  const ranked = [...state.report.skills]
    .filter((s) => (s.hits30d ?? 0) > 0)
    .sort((a, b) => (b.hits30d ?? 0) - (a.hits30d ?? 0))
    .slice(0, 15);
  const maxHits = Math.max(1, ranked[0]?.hits30d ?? 1);
  const barsEl = $("#hm-top-bars");
  if (ranked.length === 0) {
    barsEl.innerHTML = `<div class="list-meta">近 30 天暂无调用记录。</div>`;
  } else {
    barsEl.innerHTML = ranked
      .map((sk) => {
        const total = sk.hits30d ?? 0;
        const c = sk.hitsByAgent?.claude ?? 0;
        const x = sk.hitsByAgent?.codex ?? 0;
        const a = sk.hitsByAgent?.agents ?? 0;
        const wC = (c / maxHits) * 100;
        const wX = (x / maxHits) * 100;
        const wA = (a / maxHits) * 100;
        return `
          <div class="hm-bar-row" data-open-drawer="${esc(sk.name)}" title="点击查看 ${esc(sk.name)} 详情（Claude ${c} / Codex ${x} / Antigravity ${a}）">
            <span class="hm-bar-name">${esc(sk.name)}</span>
            <div class="hm-bar-track">
              ${wC > 0 ? `<div class="hm-bar-seg" style="width:${wC.toFixed(1)}%;background:#d97757"></div>` : ""}
              ${wX > 0 ? `<div class="hm-bar-seg" style="width:${wX.toFixed(1)}%;background:#10a37f"></div>` : ""}
              ${wA > 0 ? `<div class="hm-bar-seg" style="width:${wA.toFixed(1)}%;background:#5b6ef5"></div>` : ""}
            </div>
            <span class="hm-bar-meta">${total}次 · ${sk.sessions30d ?? 0}会话</span>
          </div>
        `;
      })
      .join("");
  }

  // 0-Hit Cold Active Skills declutter panel
  const coldBtn = $("#btn-hm-stash-cold");
  coldBtn.hidden = coldActive.length === 0;
  coldBtn.textContent = `一键暂存全部未用 (${coldActive.length})`;
  const coldEl = $("#hm-cold-list");
  if (coldActive.length === 0) {
    coldEl.innerHTML = `<div class="list-meta">所有已启用技能在近 30 天内都有实际使用，没有吃灰项。</div>`;
  } else {
    coldEl.innerHTML = coldActive
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(
        (sk) => `
          <div class="hm-cold-chip">
            <span class="cold-name" data-open-drawer="${esc(sk.name)}">${esc(sk.name)}</span>
            ${sk.visibility === "slash-only" ? `<span class="pill trigger-manual">仅 /命令</span>` : ""}
            <button type="button" class="btn-link" style="color:var(--warn)" data-toggle-skill="${esc(sk.name)}" data-currently-on="true">暂存</button>
          </div>
        `
      )
      .join("");
  }
}

/* ============================================================
   UPDATES & SNAPSHOTS VIEW
   ============================================================ */
function formatSnapTime(iso) {
  if (!iso) return "-";
  return String(iso).replace("T", " ").slice(0, 19);
}

function renderSingleUpdateCard(u) {
  const meta = UPDATE_LABELS[u.status] ?? { label: u.status, cls: "pill" };
  const srcText = u.source.repo
    ? `${u.source.repo}${u.source.subpath ? " / " + u.source.subpath : ""}`
    : OWNER_LABELS[u.owner] ?? u.owner;

  const trackBadge =
    u.trackUsed === "release"
      ? `<span class="pill trigger-auto">Release 正式版</span>`
      : u.trackUsed === "main"
        ? `<span class="pill">main 分支</span>`
        : "";

  const verBadge = u.remoteVersion
    ? `<span class="pill" style="font-family:var(--font-mono)">${esc(u.localVersion ? `${u.localVersion} → ${u.remoteVersion}` : u.remoteVersion)}</span>`
    : u.remoteSha && u.status === "update-available"
      ? `<span class="pill" style="font-family:var(--font-mono)">${esc(u.localSha ?? "local")} → ${esc(u.remoteSha)}</span>`
      : "";

  const copiesBadge =
    u.copiesCount && u.copiesCount > 1
      ? `<span class="pill">同步 ${u.copiesCount} 副本</span>`
      : "";

  const staleBadge =
    u.isStale && typeof u.staleDays === "number"
      ? `<span class="pill warn" title="该外部技能上游超过 180 天未更新，可评估是否暂存">上游 ${u.staleDays} 天未更新</span>`
      : "";

  let sub = "";
  if (u.status === "update-available") {
    const relLink = u.releaseUrl
      ? ` · <a href="${esc(u.releaseUrl)}" target="_blank" rel="noreferrer" class="btn-link">Release 详情 ↗</a>`
      : "";
    const dateStr = u.remoteCommitDate ? ` · ${u.remoteCommitDate.slice(0, 10)}` : "";
    sub = `来源：${esc(srcText)}${dateStr}${relLink}`;
  } else if (u.status === "local-modified") {
    sub = `来源：${esc(srcText)} · 检测到本地改过文件，已阻止静默覆盖。`;
  } else if (u.status === "untracked") {
    sub = "尚未登记上游 GitHub 仓库地址。";
  } else if (u.status === "local-owned") {
    sub = `${esc(OWNER_LABELS[u.owner] ?? "本地自管")}，无需从外部下载更新。`;
  } else if (u.error) {
    sub = `检查遇到问题：${esc(u.error)}`;
  } else {
    sub = `来源：${esc(srcText)} · 当前已是最新版本。`;
  }

  const notesHtml =
    u.status === "update-available" && (u.releaseNotes || u.remoteCommitMessage)
      ? `<div class="release-excerpt">${esc(u.releaseNotes || u.remoteCommitMessage)}</div>`
      : "";

  let actionBtn = "";
  if (u.status === "update-available") {
    actionBtn = `
      <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end">
        <button type="button" class="btn btn-secondary btn-sm" data-preview-update="${esc(u.name)}">查看变更</button>
        <button type="button" class="btn btn-primary btn-sm" data-apply-update="${esc(u.name)}">升级</button>
      </div>
    `;
  } else if (u.status === "local-modified") {
    actionBtn = `
      <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end">
        <button type="button" class="btn btn-secondary btn-sm" data-preview-update="${esc(u.name)}" data-preview-force="true">查看变更</button>
        <button type="button" class="btn btn-warn btn-sm" data-force-update="${esc(u.name)}">备份并覆盖</button>
      </div>
    `;
  } else if (u.status === "untracked") {
    actionBtn = `
      <button type="button" class="btn btn-primary btn-sm" data-discover-one="${esc(u.name)}">查找仓库</button>
      <button type="button" class="btn-link" data-bind="${esc(u.name)}" data-repo="" data-subpath="">手动填写</button>
    `;
  }

  const channelBtn =
    u.source.kind === "github" && u.source.repo
      ? `<button type="button" class="btn-link" data-switch-channel="${esc(u.name)}" data-next-channel="${u.channel === "main" ? "stable" : "main"}">${u.channel === "main" ? "切回正式版 (Release)" : "追踪主干 (main)"}</button>`
      : "";

  return `
    <div class="item-card">
      <div class="item-card-body">
        <div class="item-card-title">
          <span style="font-family:var(--font-mono)">${esc(u.name)}</span>
          <span class="${meta.cls}">${esc(meta.label)}</span>
          ${trackBadge}
          ${verBadge}
          ${copiesBadge}
          ${staleBadge}
        </div>
        <p class="item-card-sub">${sub}</p>
        ${notesHtml}
      </div>
      <div class="card-actions-col">
        ${actionBtn}
        ${channelBtn}
      </div>
    </div>
  `;
}

function renderUpdatesView() {
  const listEl = $("#updates-list");
  const loadEl = $("#updates-loading");
  updateCanvasActions();

  if (state.checkingUpdates && state.updates.length === 0) {
    loadEl.hidden = false;
    listEl.innerHTML = "";
    renderSnapshotsSection();
    return;
  }
  loadEl.hidden = true;

  if (state.updates.length === 0) {
    listEl.innerHTML = state.updatesError
      ? `<div class="empty-state">检查远端版本失败：${esc(state.updatesError)}<div style="margin-top:12px"><button type="button" class="btn btn-primary btn-sm" data-run-check-updates="1">重试检查</button></div></div>`
      : `<div class="empty-state">尚未检查远端版本，请点击右上角「检查更新」。</div>`;
    renderSnapshotsSection();
    return;
  }

  const repoBuckets = new Map();
  const singles = [];
  for (const u of state.updates) {
    if (u.source.repo) {
      const arr = repoBuckets.get(u.source.repo) ?? [];
      arr.push(u);
      repoBuckets.set(u.source.repo, arr);
    } else {
      singles.push(u);
    }
  }

  const entries = [];
  for (const [repo, items] of repoBuckets.entries()) {
    if (items.length >= 2) {
      const availItems = items.filter((x) => x.status === "update-available");
      const modItems = items.filter((x) => x.status === "local-modified");
      const rank = availItems.length > 0 ? 0 : modItems.length > 0 ? 1 : 4;
      entries.push({ kind: "suite", rank, repo, items, availItems });
    } else {
      singles.push(items[0]);
    }
  }

  const order = { "update-available": 0, "local-modified": 1, error: 2, untracked: 3, "up-to-date": 4, "local-owned": 5 };
  for (const u of singles) {
    entries.push({ kind: "single", rank: order[u.status] ?? 9, u });
  }
  entries.sort((a, b) => a.rank - b.rank);

  listEl.innerHTML = entries
    .map((entry) => {
      if (entry.kind === "single") return renderSingleUpdateCard(entry.u);
      const { repo, items, availItems } = entry;
      const expanded = state.expandedUpdateSuites.has(repo);
      const rep = availItems[0] ?? items[0];
      const allMain = items.every((x) => x.channel === "main");
      const trackBadge =
        rep.trackUsed === "release"
          ? `<span class="pill trigger-auto">Release 正式版</span>`
          : rep.trackUsed === "main"
            ? `<span class="pill">main 分支</span>`
            : "";
      const verBadge = rep.remoteVersion ? `<span class="pill" style="font-family:var(--font-mono)">${esc(rep.remoteVersion)}</span>` : "";
      const statusPill =
        availItems.length > 0
          ? `<span class="pill update-ready">${availItems.length}/${items.length} 待升级</span>`
          : `<span class="pill tool-on">整套 ${items.length} 个均最新</span>`;

      const relLink = rep.releaseUrl
        ? ` · <a href="${esc(rep.releaseUrl)}" target="_blank" rel="noreferrer" class="btn-link">Release ↗</a>`
        : "";
      const dateStr = rep.remoteCommitDate ? ` · ${rep.remoteCommitDate.slice(0, 10)}` : "";
      const availNamesJson = esc(JSON.stringify(availItems.map((x) => x.name)));
      const allNamesJson = esc(JSON.stringify(items.map((x) => x.name)));
      const notes = availItems.length > 0 ? (rep.releaseNotes || rep.remoteCommitMessage || "") : "";

      const membersHtml = items
        .map((m) => {
          const meta = UPDATE_LABELS[m.status] ?? { label: m.status, cls: "pill" };
          const ver = m.remoteVersion
            ? `${m.localVersion ?? m.localSha ?? "local"} → ${m.remoteVersion}`
            : m.remoteSha
              ? `${m.localSha ?? "local"} → ${m.remoteSha}`
              : "";
          const btn =
            m.status === "update-available"
              ? `<div style="display:flex;gap:6px"><button type="button" class="btn btn-secondary btn-sm" data-preview-update="${esc(m.name)}">查看变更</button><button type="button" class="btn btn-primary btn-sm" data-apply-update="${esc(m.name)}">升级</button></div>`
              : m.status === "local-modified"
                ? `<div style="display:flex;gap:6px"><button type="button" class="btn btn-secondary btn-sm" data-preview-update="${esc(m.name)}" data-preview-force="true">查看变更</button><button type="button" class="btn btn-warn btn-sm" data-force-update="${esc(m.name)}">备份并覆盖</button></div>`
                : "";
          return `
            <div class="suite-member-row">
              <div>
                <span style="font-family:var(--font-mono);font-weight:600">${esc(m.name)}</span>
                <span class="${meta.cls}" style="margin-left:6px">${esc(meta.label)}</span>
                ${ver ? `<span style="margin-left:8px;font-family:var(--font-mono);font-size:11.5px;color:var(--muted)">${esc(ver)}</span>` : ""}
              </div>
              <div>${btn}</div>
            </div>
          `;
        })
        .join("");

      const panelId = `upd-suite-panel-${repo.replace(/[^a-zA-Z0-9_-]+/g, "-")}`;
      return `
        <div class="suite-group ${expanded ? "expanded" : ""}">
          <div class="suite-header" data-toggle-update-suite="${esc(repo)}">
            <button type="button" class="suite-head-left suite-trigger" data-toggle-update-suite="${esc(repo)}" aria-expanded="${expanded}" aria-controls="${esc(panelId)}">
              <span class="suite-chevron" aria-hidden="true">${ICON_CHEVRON}</span>
              <div>
                <div class="suite-title">
                  <span style="font-family:var(--font-mono)">${esc(repo)}</span>
                  <span class="suite-meta-text">${items.length} 个技能</span>
                  ${statusPill}
                  ${trackBadge}
                  ${verBadge}
                </div>
                <div class="suite-sub">同仓库套件已聚合${dateStr}${relLink} · 点击展开单个成员</div>
              </div>
            </button>
            <div class="suite-head-right">
              <button type="button" class="btn-link" data-switch-suite-channel='${allNamesJson}' data-suite-repo="${esc(repo)}" data-next-channel="${allMain ? "stable" : "main"}">${allMain ? "整套切回正式版" : "整套追踪 main"}</button>
              ${availItems.length > 0 ? `<button type="button" class="btn btn-primary btn-sm" data-update-suite='${availNamesJson}' data-suite-repo="${esc(repo)}" data-suite-ver="${esc(rep.remoteVersion ?? "最新版")}" data-suite-notes="${esc(notes)}">升级整套 (${availItems.length})</button>` : ""}
            </div>
          </div>
          ${notes ? `<div class="suite-notes-wrap"><div class="release-excerpt">${esc(notes)}</div></div>` : ""}
          <div class="suite-collapse" id="${esc(panelId)}" aria-hidden="${!expanded}" ${expanded ? "" : "inert"}>
            <div class="suite-body">${membersHtml}</div>
          </div>
        </div>
      `;
    })
    .join("");

  renderSnapshotsSection();
}

function renderSnapshotsSection() {
  const listEl = $("#snapshots-list");
  const metaEl = $("#snapshots-meta");
  if (!listEl || !metaEl) return;
  const snaps = state.snapshots || [];
  metaEl.textContent = `共 ${snaps.length} 条快照（存于 ~/.skill-master/snapshots/）`;
  if (snaps.length === 0) {
    listEl.innerHTML = `<div class="empty-state">暂无回滚快照。执行任意一次升级时，系统会自动在此保存旧版完整备份。</div>`;
    return;
  }
  listEl.innerHTML = snaps
    .slice(0, 30)
    .map((s) => {
      const reasonBadge =
        s.reason === "pre-update"
          ? `<span class="pill trigger-auto">升级前备份</span>`
          : s.reason === "pre-rollback"
            ? `<span class="pill warn">回滚前保护</span>`
            : `<span class="pill">历史快照</span>`;
      const verBadge = s.fromVersion
        ? `<span class="pill" style="font-family:var(--font-mono)">${esc(s.fromVersion)}${s.toVersion ? " → " + esc(s.toVersion) : ""}</span>`
        : "";
      return `
        <div class="item-card">
          <div class="item-card-body">
            <div class="item-card-title">
              <span style="font-family:var(--font-mono)">${esc(s.skill)}</span>
              ${reasonBadge}
              ${verBadge}
              <span class="pill">${s.fileCount} 文件</span>
            </div>
            <p class="item-card-sub">时间：${esc(formatSnapTime(s.createdAt))} · ID：<code>${esc(s.id)}</code></p>
          </div>
          <button type="button" class="btn btn-secondary btn-sm" data-rollback-snap="${esc(s.id)}" data-rollback-skill="${esc(s.skill)}">回滚到此版本</button>
        </div>
      `;
    })
    .join("");
}

/* ============================================================
   HEALTH DOCTOR v2 VIEW
   ============================================================ */
function renderDoctorView() {
  const allDefs = state.report.defects;
  const sevRank = { HIGH: 0, MEDIUM: 1, LOW: 2 };
  const sortedAll = [...allDefs].sort(
    (a, b) => sevRank[a.severity] - sevRank[b.severity] || a.skill.localeCompare(b.skill)
  );

  const catCounts = {
    all: sortedAll.length,
    runtime: sortedAll.filter((d) => (d.category ?? "runtime") === "runtime").length,
    portability: sortedAll.filter((d) => d.category === "portability").length,
    "silent-failure": sortedAll.filter((d) => d.category === "silent-failure").length,
    routing: sortedAll.filter((d) => d.category === "routing").length,
  };
  document.querySelectorAll("#doctor-category-filters .arc-tab").forEach((btn) => {
    const cat = btn.dataset.docCat;
    const baseLabel = cat === "all" ? "全部" : DOCTOR_CAT_LABELS[cat] ?? cat;
    const n = catCounts[cat] ?? 0;
    btn.textContent = n > 0 ? `${baseLabel} (${n})` : baseLabel;
  });

  const defs =
    state.doctorCategory === "all"
      ? sortedAll
      : sortedAll.filter((d) => (d.category ?? "runtime") === state.doctorCategory);

  const defsEl = $("#defects-list");
  if (defs.length === 0) {
    defsEl.innerHTML = `<div class="item-card"><div class="item-card-body"><div class="item-card-title">${ICON_CHECK_CIRCLE}<span>当前分类无体检异常</span></div><p class="item-card-sub">已启用的技能在该维度下全部表现健康。</p></div></div>`;
  } else {
    defsEl.innerHTML = defs
      .map((d) => {
        const sevLabel = d.severity === "HIGH" ? "高风险" : d.severity === "MEDIUM" ? "中度提示" : "轻量建议";
        const sevCls = d.severity === "HIGH" ? "pill danger" : d.severity === "MEDIUM" ? "pill warn" : "pill";
        const catLabel = DOCTOR_CAT_LABELS[d.category ?? "runtime"] ?? "运行时";
        const fixBtn =
          d.kind === "utf8-bom" || d.kind === "skill-md-casing"
            ? `<button type="button" class="btn btn-primary btn-sm" data-doctor-fix="${esc(d.skill)}" data-fix-kind="${esc(d.kind)}">一键修复</button>`
            : "";
        return `
          <div class="item-card">
            <div class="item-card-body">
              <div class="item-card-title">
                <span class="${sevCls}">${sevLabel}</span>
                <span class="pill">${esc(catLabel)}</span>
                <span style="font-family:var(--font-mono)">${esc(d.skill)}</span>
                <span class="pill">${esc(AGENT_INFO[d.agent]?.label ?? d.agent)}</span>
              </div>
              <p class="item-card-sub">${esc(d.detail)}</p>
              <p class="item-card-tip">建议处理：${esc(d.suggestion)}</p>
            </div>
            <div style="display:flex;gap:6px;flex-shrink:0">
              ${fixBtn}
              <button type="button" class="btn btn-secondary btn-sm" data-open-drawer="${esc(d.skill)}">查看详情</button>
            </div>
          </div>
        `;
      })
      .join("");
  }

  const diffs = state.report.diffs;
  const diffsSection = $("#diffs-section");
  const diffsEl = $("#diffs-list");
  if (diffs.length === 0) {
    diffsSection.hidden = true;
    diffsEl.innerHTML = "";
  } else {
    diffsSection.hidden = false;
    diffsEl.innerHTML = diffs
      .map((df) => {
        const info = DIFF_LABELS[df.category] ?? { tag: df.category, cls: "pill", tip: df.summary };
        const sideA = df.agentsA.map((a) => AGENT_INFO[a]?.label ?? a).join("、");
        const sideB = df.agentsB.map((a) => AGENT_INFO[a]?.label ?? a).join("、");
        return `
          <div class="item-card">
            <div class="item-card-body">
              <div class="item-card-title">
                <span style="font-family:var(--font-mono)">${esc(df.name)}</span>
                <span class="${info.cls}">${esc(info.tag)}</span>
              </div>
              <p class="item-card-sub">同时出现在「${esc(sideA)}」和「${esc(sideB)}」</p>
              <p class="item-card-tip">${esc(info.tip)}</p>
            </div>
            <button type="button" class="btn btn-secondary btn-sm" data-open-drawer="${esc(df.name)}">查看详情</button>
          </div>
        `;
      })
      .join("");
  }
  updateCanvasActions();
  syncAllSlidingPills();
}

/* ============================================================
   ARC PEEK CENTERED DETAIL MODAL
   ============================================================ */
function syncInspectingRowHighlight() {
  document.querySelectorAll("#skills-list .arc-row").forEach((row) => {
    row.classList.toggle("is-inspecting", Boolean(state.drawerSkill && row.dataset.openDrawer === state.drawerSkill));
  });
}

async function openDrawer(skillName) {
  state.drawerSkill = skillName;
  const modal = $("#peek-modal");
  const card = $("#peek-modal .peek-card");
  if (card) card.setAttribute("aria-modal", String(!isWideInspectorLayout()));
  modal.inert = false;
  modal.setAttribute("aria-hidden", "false");
  modal.classList.add("open");
  $("#arc-canvas")?.classList.add("has-inspector");
  syncInspectingRowHighlight();
  syncAllSlidingPills(true);
  $("#drawer-name").textContent = skillName;
  $("#drawer-badges").innerHTML = "";
  $("#drawer-desc").textContent = "正在加载技能信息...";
  $("#drawer-agents").innerHTML = "";
  $("#drawer-source").innerHTML = "";
  $("#drawer-telemetry-block").hidden = true;
  $("#drawer-scripts-block").hidden = true;
  $("#drawer-defects-block").hidden = true;
  $("#drawer-snapshots-block").hidden = true;
  $("#drawer-md-block").hidden = false;
  $("#drawer-md").textContent = "正在读取技能说明...";

  const existsGlobally = state.report?.skills?.some((s) => s.name === skillName);
  if (state.report && !existsGlobally) {
    $("#drawer-badges").innerHTML = `<span class="pill warn">项目级 / 历史记录</span>`;
    $("#drawer-desc").textContent =
      "该技能出现在近 30 天会话日志中，但当前不在全局技能目录里（通常是某个代码仓库内的项目级技能，或已卸载/改名）。";
    $("#drawer-agents").innerHTML = `<div class="list-meta">当前全局 AI 工具目录中未安装「${esc(skillName)}」</div>`;
    $("#drawer-source").innerHTML = `<div><strong>无全局仓库记录</strong><br/><span style="color:var(--muted)">项目级技能由对应仓库自行维护，不纳入全局管理。</span></div>`;
    $("#drawer-md-block").hidden = true;
    return;
  }

  try {
    const data = await api(`/api/skill-detail?name=${encodeURIComponent(skillName)}`);
    if (state.drawerSkill !== skillName) return;
    const sk = data.skill;

    $("#drawer-badges").innerHTML = `
      <span class="pill ${sk.visibility === "slash-only" ? "trigger-manual" : "trigger-auto"}">
        ${sk.visibility === "slash-only" ? "仅 /命令" : "自动触发"}
      </span>
      <span class="pill ${sk.hasScripts ? "warn" : ""}">
        ${sk.hasScripts ? `含可执行脚本 (${sk.scriptFiles.length})` : "纯文档指南"}
      </span>
      ${sk.lineCount ? `<span class="pill">${sk.lineCount} 行</span>` : ""}
      <span class="pill">${esc(OWNER_LABELS[sk.owner] ?? sk.owner)}</span>
    `;
    $("#drawer-desc").textContent = sk.description || "该技能未填写简介，可阅读下方原文了解用途。";

    const telBlock = $("#drawer-telemetry-block");
    if (typeof sk.hits30d === "number") {
      telBlock.hidden = false;
      const byAgentStr = Object.entries(sk.hitsByAgent ?? {})
        .map(([a, n]) => `${AGENT_INFO[a]?.label ?? a}: ${n} 次`)
        .join(" · ");
      const lastStr = sk.lastSeen ? sk.lastSeen.slice(0, 10) : "近 30 天未使用";
      $("#drawer-telemetry").innerHTML = `
        <div>
          <strong>${sk.hits30d} 次调用（${sk.sessions30d ?? 0} 个会话）</strong><br/>
          <span style="color:var(--muted)">最近使用：${esc(lastStr)}${byAgentStr ? " · " + esc(byAgentStr) : ""}</span>
        </div>
        ${sk.hits30d === 0 && sk.activeAgents.length > 0 ? `<button type="button" class="btn btn-warn btn-sm" data-toggle-skill="${esc(sk.name)}" data-currently-on="true">暂存</button>` : ""}
      `;
    } else {
      telBlock.hidden = true;
    }

    const byAgent = new Map();
    for (const inst of sk.instances) byAgent.set(inst.agent, inst);
    $("#drawer-agents").innerHTML = Array.from(byAgent.entries())
      .map(([agent, inst]) => {
        const isOn = inst.status === "active";
        return `
          <div class="agent-switch-row">
            <div>
              <div class="agent-switch-name">${esc(AGENT_INFO[agent]?.label ?? agent)}</div>
              <div class="agent-switch-path">${esc(inst.isLink ? "Junction → " + (inst.linkTarget ?? "") : inst.path)}</div>
            </div>
            <label class="switch-wrap">
              <span class="switch-state ${isOn ? "on" : ""}">${isOn ? "已启用" : "已暂存"}</span>
              <button type="button" class="switch" role="switch" aria-checked="${isOn}" data-toggle-agent="${esc(agent)}" data-toggle-skill="${esc(sk.name)}" data-currently-on="${isOn}"></button>
            </label>
          </div>
        `;
      })
      .join("");

    if (sk.source.repo) {
      $("#drawer-source").innerHTML = `
        <div>
          <strong>${esc(OWNER_LABELS[sk.owner] ?? sk.owner)}</strong><br/>
          <a href="https://github.com/${esc(sk.source.repo)}" target="_blank" rel="noreferrer" class="btn-link">github.com/${esc(sk.source.repo)}${sk.source.subpath ? "/" + esc(sk.source.subpath) : ""} ↗</a>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" data-bind="${esc(sk.name)}" data-repo="${esc(sk.source.repo)}" data-subpath="${esc(sk.source.subpath ?? "")}">修改仓库</button>
      `;
    } else if (sk.owner === "local-dev-repo" || sk.owner === "app-bundled") {
      $("#drawer-source").innerHTML = `<div><strong>${esc(OWNER_LABELS[sk.owner])}</strong><br/><span style="color:var(--muted)">由本机仓库或对应软件自行维护</span></div>`;
    } else {
      $("#drawer-source").innerHTML = `
        <div><strong>暂未关联上游仓库</strong><br/><span style="color:var(--muted)">关联 GitHub 后即可跟踪新版并一键升级</span></div>
        <div style="display:flex;gap:6px;flex-shrink:0">
          <button type="button" class="btn btn-primary btn-sm" data-discover-one="${esc(sk.name)}">查找仓库</button>
          <button type="button" class="btn btn-secondary btn-sm" data-bind="${esc(sk.name)}" data-repo="" data-subpath="">手动填写</button>
        </div>
      `;
    }

    const scriptsBlock = $("#drawer-scripts-block");
    if (sk.hasScripts && sk.scriptFiles?.length > 0) {
      scriptsBlock.hidden = false;
      $("#drawer-scripts").innerHTML = sk.scriptFiles
        .map((f) => `<span class="pill" style="font-family:var(--font-mono)">${esc(f)}</span>`)
        .join("");
    } else {
      scriptsBlock.hidden = true;
    }

    const defBlock = $("#drawer-defects-block");
    if (sk.defects.length > 0) {
      defBlock.hidden = false;
      $("#drawer-defects").innerHTML = sk.defects
        .map((d) => `<div class="safe-tip" style="margin-bottom:6px"><strong>${esc(d.detail)}</strong><p>${esc(d.suggestion)}</p></div>`)
        .join("");
    } else {
      defBlock.hidden = true;
    }

    const snapBlock = $("#drawer-snapshots-block");
    const skillSnaps = (state.snapshots || []).filter((s) => s.skill === sk.name);
    if (skillSnaps.length > 0) {
      snapBlock.hidden = false;
      $("#drawer-snapshots").innerHTML = skillSnaps
        .slice(0, 6)
        .map((s) => {
          const ver = s.fromVersion ? `${s.fromVersion}${s.toVersion ? " → " + s.toVersion : ""}` : s.reason;
          return `
            <div class="snap-mini-row">
              <div>
                <strong>${esc(ver)}</strong>
                <div style="color:var(--muted);font-size:11px">${esc(formatSnapTime(s.createdAt))} · ${s.fileCount} 文件</div>
              </div>
              <button type="button" class="btn btn-secondary btn-sm" data-rollback-snap="${esc(s.id)}" data-rollback-skill="${esc(s.skill)}">回滚</button>
            </div>
          `;
        })
        .join("");
    } else {
      snapBlock.hidden = true;
    }

    $("#drawer-md").textContent = data.markdown || "(无 SKILL.md 内容)";
    animateSwap(
      $("#peek-modal .peek-body"),
      [{ opacity: 0.55 }, { opacity: 1 }],
      { duration: 150, easing: "cubic-bezier(0.2, 0, 0, 1)" }
    );
  } catch (err) {
    if (state.drawerSkill !== skillName) return;
    $("#drawer-badges").innerHTML = `<span class="pill warn">无法读取详情</span>`;
    $("#drawer-desc").textContent = `暂时无法加载「${skillName}」的详情：${err.message}`;
    $("#drawer-agents").innerHTML = `<div class="list-meta">请刷新后重试</div>`;
    $("#drawer-source").innerHTML = `<div><strong>未知</strong></div>`;
    $("#drawer-md-block").hidden = true;
  }
}

function closeDrawer() {
  state.drawerSkill = null;
  const modal = $("#peek-modal");
  if (modal.contains(document.activeElement)) {
    document.activeElement.blur();
  }
  modal.classList.remove("open");
  modal.setAttribute("aria-hidden", "true");
  modal.inert = true;
  $("#arc-canvas")?.classList.remove("has-inspector");
  syncInspectingRowHighlight();
  syncAllSlidingPills(true);
}

/* ============================================================
   COMMAND PALETTE (Ctrl K / ⌘K with full keyboard navigation)
   ============================================================ */
let cmdFocusTimer = 0;

function openCmdPalette() {
  const modal = $("#cmd-modal");
  modal.inert = false;
  modal.setAttribute("aria-hidden", "false");
  modal.classList.add("open");
  const inp = $("#cmd-input");
  inp.value = "";
  state.cmdActiveIndex = 0;
  renderCmdList("");
  clearTimeout(cmdFocusTimer);
  cmdFocusTimer = setTimeout(() => {
    if (modal.classList.contains("open")) inp.focus();
  }, 30);
}

function closeCmdPalette() {
  clearTimeout(cmdFocusTimer);
  const modal = $("#cmd-modal");
  if (modal.contains(document.activeElement)) {
    document.activeElement.blur();
  }
  modal.classList.remove("open");
  modal.setAttribute("aria-hidden", "true");
  modal.inert = true;
}

function renderCmdList(query) {
  const q = query.trim().toLowerCase();
  const actions = [
    { id: "view:heatmap", label: "打开「调用统计」查看近 30 天使用分布", tag: "视图" },
    { id: "action:telemetry", label: "重新扫描近 30 天本机会话日志", tag: "统计" },
    { id: "action:discover", label: "批量查找未关联技能的 GitHub 仓库", tag: "仓库" },
    { id: "action:check", label: "检查全部技能上游更新", tag: "更新" },
    { id: "view:doctor", label: "打开「健康体检」排查兼容与格式问题", tag: "体检" },
    { id: "view:install", label: "打开「安装技能」搜索或粘贴 GitHub 链接", tag: "安装" },
    { id: "view:stashed", label: "打开「暂存柜」查看已暂存技能", tag: "暂存" },
    { id: "theme:mist", label: "切换外观：极简银灰（默认浅色）", tag: "外观" },
    { id: "theme:periwinkle", label: "切换外观：雾蓝紫（浅色）", tag: "外观" },
    { id: "theme:sunset", label: "切换外观：暖桃（浅色）", tag: "外观" },
    { id: "theme:glacier", label: "切换外观：冰青（浅色）", tag: "外观" },
    { id: "theme:midnight", label: "切换外观：深空（暗色）", tag: "外观" },
    { id: "theme:ember", label: "切换外观：余烬（暗色）", tag: "外观" },
  ];

  const items = [];
  if (state.report?.skills) {
    const matchedSkills = state.report.skills
      .filter((s) => !q || `${s.name} ${s.description} ${s.source.repo || ""}`.toLowerCase().includes(q))
      .slice(0, q ? 8 : 4);
    for (const s of matchedSkills) {
      items.push({
        id: `peek:${s.name}`,
        label: `${s.name}${s.source.repo ? ` · ${s.source.repo}` : ""}`,
        tag: s.activeAgents.length > 0 ? "详情" : "已暂存",
      });
    }
  }
  for (const a of actions) {
    if (!q || `${a.label} ${a.tag} ${a.id}`.toLowerCase().includes(q)) {
      items.push(a);
    }
  }

  state.cmdItems = items.slice(0, 14);
  if (state.cmdActiveIndex >= state.cmdItems.length) state.cmdActiveIndex = 0;

  $("#cmd-list").innerHTML =
    state.cmdItems
      .map(
        (it, idx) =>
          `<div class="cmd-item ${idx === state.cmdActiveIndex ? "active" : ""}" data-cmd-exec="${esc(it.id)}" data-cmd-idx="${idx}"><span>${esc(it.label)}</span><span class="pill">${esc(it.tag)}</span></div>`
      )
      .join("") || `<div style="padding:18px;text-align:center;color:var(--muted)">无匹配命令或技能</div>`;
}

function moveCmdSelection(delta) {
  if (!state.cmdItems.length) return;
  state.cmdActiveIndex = (state.cmdActiveIndex + delta + state.cmdItems.length) % state.cmdItems.length;
  const rows = document.querySelectorAll("#cmd-list .cmd-item");
  rows.forEach((el, idx) => {
    const active = idx === state.cmdActiveIndex;
    el.classList.toggle("active", active);
    if (active) el.scrollIntoView({ block: "nearest" });
  });
}

function executeCmd(cmdId) {
  closeCmdPalette();
  if (cmdId.startsWith("peek:")) {
    openDrawer(cmdId.slice(5));
  } else if (cmdId.startsWith("theme:")) {
    setArcTheme(cmdId.slice(6));
  } else if (cmdId.startsWith("view:")) {
    switchView(cmdId.slice(5));
  } else if (cmdId === "action:telemetry") {
    switchView("heatmap");
    runRefreshTelemetry();
  } else if (cmdId === "action:discover") {
    openBatchDiscoverModal();
  } else if (cmdId === "action:check") {
    runCheckUpdates();
  }
}

/* ============================================================
   CONFIRMATION, STASH, UPDATES, TELEMETRY, DISCOVERY, DIFF, INSTALL
   ============================================================ */
function confirmAction({ title, desc, items = [], changelog = "", note = "", danger = false, okText = "确认执行" }) {
  return new Promise((resolve) => {
    const dlg = $("#confirm-dialog");
    $("#confirm-title").textContent = title;
    $("#confirm-desc").textContent = desc;

    const itemsEl = $("#confirm-items");
    if (items.length > 0) {
      itemsEl.hidden = false;
      itemsEl.innerHTML = items.map((n) => `<span class="pill">${esc(n)}</span>`).join("");
    } else itemsEl.hidden = true;

    const clEl = $("#confirm-changelog");
    if (changelog) {
      clEl.hidden = false;
      clEl.textContent = changelog;
    } else clEl.hidden = true;

    const noteEl = $("#confirm-note");
    if (note) {
      noteEl.hidden = false;
      noteEl.textContent = note;
      noteEl.className = danger ? "confirm-note danger" : "confirm-note";
    } else noteEl.hidden = true;

    const okBtn = $("#confirm-ok");
    const cancelBtn = $("#confirm-cancel");
    okBtn.textContent = okText;
    okBtn.className = danger ? "btn btn-danger" : "btn btn-primary";

    const cleanup = (result) => {
      okBtn.onclick = null;
      cancelBtn.onclick = null;
      dlg.oncancel = null;
      if (dlg.open) dlg.close();
      resolve(result);
    };
    okBtn.onclick = () => cleanup(true);
    cancelBtn.onclick = () => cleanup(false);
    dlg.oncancel = (e) => { e.preventDefault(); cleanup(false); };
    dlg.showModal();
    // Guard against accidental Enter on destructive confirmations
    if (danger) {
      setTimeout(() => cancelBtn.focus(), 10);
    }
  });
}

async function revertExactStashOps(reverseAction, changedOps) {
  const endpoint = reverseAction === "stash" ? "/api/stash" : "/api/unstash";
  const bySkill = new Map();
  for (const op of changedOps) {
    const arr = bySkill.get(op.skill) ?? [];
    if (!arr.includes(op.agent)) arr.push(op.agent);
    bySkill.set(op.skill, arr);
  }
  let lastReport = null;
  let failed = 0;
  for (const [skill, agents] of bySkill.entries()) {
    try {
      const data = await api(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ names: [skill], agents }),
      });
      lastReport = data.report;
    } catch {
      failed++;
    }
  }
  if (lastReport) state.report = lastReport;
  else await loadScan().catch(() => {});
  renderAll();
  if (state.drawerSkill) openDrawer(state.drawerSkill);
  const verb = reverseAction === "stash" ? "已撤回并重新暂存" : "已撤回并恢复启用";
  showToast(failed > 0 ? `${verb}部分技能，${failed} 项撤销失败` : `${verb} ${bySkill.size} 个技能`);
}

async function toggleSkills(action, names, agents = undefined, triggerBtn = null) {
  const endpoint = action === "stash" ? "/api/stash" : "/api/unstash";
  const reverseAction = action === "stash" ? "unstash" : "stash";
  const prevChecked = triggerBtn?.getAttribute?.("aria-checked");
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.classList.add("is-busy");
    if (prevChecked !== null && prevChecked !== undefined) {
      triggerBtn.setAttribute("aria-checked", String(action !== "stash"));
    }
  }
  try {
    const data = await api(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ names, agents }),
    });
    state.report = data.report;
    state.selected.clear();
    const chkAll = $("#check-all");
    if (chkAll) chkAll.checked = false;
    renderAll();
    if (state.drawerSkill) openDrawer(state.drawerSkill);

    const expectedAction = action === "stash" ? "stashed" : "restored";
    const changedOps = (data.results || [])
      .filter((r) => r.action === expectedAction)
      .map((r) => ({ skill: r.skill, agent: r.agent }));
    const changedSkills = Array.from(new Set(changedOps.map((x) => x.skill)));

    if (changedOps.length === 0) {
      showToast(action === "stash" ? "所选技能均已在暂存状态，未发生改动" : "所选技能均已启用，未发生改动");
      return;
    }

    const verb = action === "stash" ? "已暂存" : "已恢复启用";
    const label = changedSkills.length === 1 ? `「${changedSkills[0]}」` : `${changedSkills.length} 个技能`;
    showToast(`${verb} ${label}（不删文件，工具将在下一轮同步）`, () => revertExactStashOps(reverseAction, changedOps));
  } catch (err) {
    if (triggerBtn) {
      triggerBtn.disabled = false;
      triggerBtn.classList.remove("is-busy");
      if (prevChecked !== null && prevChecked !== undefined) {
        triggerBtn.setAttribute("aria-checked", prevChecked);
      }
    }
    showToast(`操作失败：${err.message}`);
  }
}

async function runCheckUpdates(silent = false, targetNames = undefined) {
  if (state.checkingUpdates && !targetNames) return;
  const reqSeq = ++state.updateCheckSeq;
  const btn = $("#btn-check-updates");
  const txt = $("#btn-check-text");
  if (!targetNames) {
    state.checkingUpdates = true;
    state.updatesError = null;
    if (btn) btn.disabled = true;
    if (txt) txt.textContent = "检查中...";
    if (state.view === "updates") renderUpdatesView();
  }
  try {
    const data = await api("/api/check-updates", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(targetNames ? { names: targetNames } : {}),
    });
    // Discard stale responses superseded by newer checks or source mutations
    if (reqSeq !== state.updateCheckSeq) return;
    if (targetNames) {
      for (const r of data.results || []) {
        const idx = state.updates.findIndex((x) => x.name === r.name);
        if (idx >= 0) state.updates[idx] = r;
        else state.updates.push(r);
      }
    } else {
      state.updates = data.results;
      state.hasFullUpdateCheck = true;
      state.updatesError = null;
    }
    renderAll();
    if (!silent) {
      const avail = state.updates.filter((u) => u.status === "update-available").length;
      const errCount = state.updates.filter((u) => u.status === "error").length;
      if (avail > 0 && errCount > 0) {
        showToast(`检查完成：发现 ${avail} 个新版，另有 ${errCount} 个检查失败`);
      } else if (avail > 0) {
        showToast(`检查完成：发现 ${avail} 个技能有新版本`);
      } else if (errCount > 0) {
        showToast(`检查完成：${errCount} 个技能检查失败，其余均为最新版`);
      } else {
        showToast("检查完成：已关联技能全部为最新版");
      }
    }
  } catch (err) {
    if (!targetNames && reqSeq === state.updateCheckSeq) {
      state.updatesError = err.message;
    }
    if (!silent) showToast(`检查失败：${err.message}`);
  } finally {
    if (!targetNames) {
      state.checkingUpdates = false;
      if (btn) btn.disabled = false;
      if (txt) txt.textContent = "检查更新";
      if (state.view === "updates") renderUpdatesView();
    }
  }
}

async function runApplyUpdates(names, force = false) {
  showToast(`正在为 ${names.length} 个技能自动备份并升级...`);
  try {
    const data = await api("/api/update", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ names, force }),
    });
    state.report = data.report;
    invalidateUpdatesFor(names);
    const snapData = await api("/api/snapshots").catch(() => ({ snapshots: state.snapshots }));
    state.snapshots = snapData.snapshots || [];
    const okCount = data.results.filter((r) => r.updated).length;
    showToast(`升级完成：成功 ${okCount} / ${names.length} 个（旧版已存入回滚快照）`);
    await runCheckUpdates(true);
  } catch (err) {
    showToast(`升级失败：${err.message}`);
  }
}

async function runRefreshTelemetry(silent = false) {
  if (state.loadingTelemetry) return;
  const hadTelemetryBefore = Boolean(state.telemetry);
  state.loadingTelemetry = true;
  state.telemetryError = null;
  const topBtn = $("#btn-heatmap-refresh-top");
  if (topBtn) {
    topBtn.disabled = true;
    topBtn.textContent = "扫描日志中...";
  }
  if (state.view === "heatmap") renderHeatmapView();
  try {
    const data = await api("/api/telemetry", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ windowDays: 30 }),
    });
    state.report = data.report;
    state.telemetry = data.summary;
    state.telemetryError = null;
    renderAll();
    if (!hadTelemetryBefore && state.view === "heatmap" && state.telemetry) {
      requestAnimationFrame(animateHeatmapBars);
    }
    if (!silent) {
      const s = data.summary;
      const coldCount = state.report.skills.filter(
        (sk) => sk.activeAgents.length > 0 && (sk.hits30d ?? 0) === 0
      ).length;
      showToast(
        `30 天统计已刷新（耗时 ${s.durationMs}ms）：共 ${s.totalHits} 次触发，${coldCount} 个未用技能`
      );
    }
  } catch (err) {
    state.telemetryError = err.message;
    if (!silent) showToast(`统计刷新失败：${err.message}`);
  } finally {
    state.loadingTelemetry = false;
    updateCanvasActions();
    if (state.view === "heatmap") renderHeatmapView();
  }
}

function animateHeatmapBars() {
  if (prefersReducedMotion()) return;
  const tracks = document.querySelectorAll("#hm-top-bars .hm-bar-track, #hm-agent-bar .agent-share-seg");
  tracks.forEach((el, idx) => {
    animateSwap(
      el,
      [
        { transform: "scaleX(0.08)", opacity: 0.4 },
        { transform: "scaleX(1)", opacity: 1 },
      ],
      {
        duration: 240,
        delay: Math.min(idx * 14, 140),
        easing: "cubic-bezier(0.32, 0.72, 0, 1)",
        fill: "backwards",
      }
    );
  });
}

function switchView(viewName) {
  closeMobileMenu();
  const prevView = state.view;
  state.view = viewName;
  document.querySelectorAll("#nav-views .arc-nav-item").forEach((n) =>
    n.classList.toggle("active", n.dataset.view === viewName)
  );
  const showSkillsPanel = viewName === "skills" || viewName === "stashed";
  $("#view-skills").hidden = !showSkillsPanel;
  $("#view-heatmap").hidden = viewName !== "heatmap";
  $("#view-updates").hidden = viewName !== "updates";
  $("#view-doctor").hidden = viewName !== "doctor";
  $("#view-install").hidden = viewName !== "install";
  updateCanvasTitle();
  updateCanvasActions();

  if (prevView !== viewName) {
    const activeSection = showSkillsPanel ? $("#view-skills") : $(`#view-${viewName}`);
    animateSwap(
      activeSection,
      [
        { opacity: 0.01, transform: "translate3d(0, 6px, 0)" },
        { opacity: 1, transform: "translate3d(0, 0, 0)" },
      ],
      { duration: 190, easing: "cubic-bezier(0.2, 0, 0, 1)" }
    );
  }

  if (viewName === "stashed") {
    state.filter = "stashed";
    document.querySelectorAll("#status-filters .arc-tab").forEach((b) =>
      b.classList.toggle("active", b.dataset.filter === "stashed")
    );
    renderWhisperStrip();
    renderSkillsList();
  } else if (viewName === "skills") {
    if (state.filter === "stashed") {
      state.filter = "all";
      document.querySelectorAll("#status-filters .arc-tab").forEach((b) =>
        b.classList.toggle("active", b.dataset.filter === "all")
      );
    }
    renderWhisperStrip();
    renderSkillsList();
  } else if (viewName === "heatmap") {
    renderHeatmapView();
    if (prevView !== "heatmap" && state.telemetry) {
      requestAnimationFrame(animateHeatmapBars);
    }
    if (!state.telemetry && !state.loadingTelemetry && !state.telemetryError) {
      runRefreshTelemetry(true);
    }
  } else if (viewName === "updates") {
    renderUpdatesView();
    if (!state.hasFullUpdateCheck && !state.checkingUpdates && !state.updatesError) {
      runCheckUpdates(true);
    }
  } else if (viewName === "doctor") {
    renderDoctorView();
    syncAllSlidingPills(true);
  }
}

/* ============================================================
   PHASE 1: SINGLE & BATCH SOURCE DISCOVERY (EXPLICIT CONFIRM)
   ============================================================ */
const bindState = {
  detectedSubpath: null,
  manualEdited: false,
  discoveredCandidates: [],
  pickedRepo: null,
  detectSeq: 0,
};

const batchDiscoverState = {
  results: [],
  selections: new Map(),
};

function resetBindDetectUI() {
  bindState.detectedSubpath = null;
  bindState.manualEdited = false;
  bindState.discoveredCandidates = [];
  bindState.pickedRepo = null;
  $("#bind-detect-status").hidden = true;
  $("#bind-candidates").hidden = true;
  $("#bind-candidates").innerHTML = "";
  $("#bind-discover-box").hidden = true;
  $("#bind-discover-list").innerHTML = "";
  $("#bind-advanced").open = false;
}

function confidenceBadgeHtml(conf) {
  if (conf === "high") return `<span class="pill tool-on">高置信</span>`;
  if (conf === "medium") return `<span class="pill warn">待核对</span>`;
  return `<span class="pill">低置信</span>`;
}

function formatCandidateOptionLabel(c) {
  const sub = c.subpathVerified ? (c.subpath ? `/${c.subpath}` : " (根目录)") : " (待确认目录)";
  const parts = [`${c.repo}${sub}`];
  if (typeof c.contentSimilarity === "number") parts.push(`相似度 ${Math.round(c.contentSimilarity * 100)}%`);
  if (typeof c.installs === "number") parts.push(`${c.installs.toLocaleString("en-US")} 安装`);
  else if (typeof c.stars === "number") parts.push(`★ ${c.stars}`);
  return parts.join(" · ");
}

function showDetectStatus(msg, cls = "") {
  const el = $("#bind-detect-status");
  el.textContent = msg;
  el.className = `detect-status ${cls}`.trim();
  el.hidden = false;
  if (cls === "danger" && !prefersReducedMotion()) {
    el.classList.remove("is-error-shake");
    void el.offsetWidth;
    el.classList.add("is-error-shake");
  }
}

function renderBindCandidates(candidates) {
  const box = $("#bind-candidates");
  if (!candidates || candidates.length === 0) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  box.innerHTML = candidates
    .map((c) => {
      const label = c === "" ? "(仓库根目录)" : c;
      const sel = bindState.detectedSubpath === c ? "selected" : "";
      return `<button type="button" class="cand-btn ${sel}" data-pick-subpath="${esc(c)}">${esc(label)}</button>`;
    })
    .join("");
}

function renderSingleDiscoverCandidates(result) {
  const box = $("#bind-discover-box");
  const statusEl = $("#bind-discover-status");
  const listEl = $("#bind-discover-list");
  box.hidden = false;

  const cands = result?.candidates ?? [];
  bindState.discoveredCandidates = cands;

  if (cands.length === 0) {
    statusEl.className = "detect-status warn";
    statusEl.textContent = "未在 skills.sh / SkillHub / GitHub 中找到明显匹配的公开仓库，请在下方手动输入地址。";
    listEl.innerHTML = "";
    return;
  }

  if (result.status === "matched" && result.recommended) {
    statusEl.className = "detect-status ok";
    statusEl.textContent = "找到高置信候选源（纯只读推荐）：核对后点击下方「确认关联」才会保存。";
  } else {
    statusEl.className = "detect-status warn";
    statusEl.textContent = `找到 ${cands.length} 个候选仓库（存在同名冲突或待核对），请核实后选定再点「确认关联」：`;
  }

  listEl.innerHTML = cands
    .map((c, idx) => {
      const picked = bindState.pickedRepo === `${c.repo}|${c.subpath ?? ""}` ? "picked" : "";
      const subBadge = c.subpathVerified
        ? `<span class="pill">${esc(c.subpath ? c.subpath : "根目录")}</span>`
        : `<span class="pill warn">子目录待确认</span>`;
      const simBadge =
        typeof c.contentSimilarity === "number"
          ? `<span class="pill">内容相似度 ${Math.round(c.contentSimilarity * 100)}%</span>`
          : "";
      const popBadge =
        typeof c.installs === "number"
          ? `<span class="pill">${c.installs.toLocaleString("en-US")} 安装</span>`
          : typeof c.stars === "number"
            ? `<span class="pill">★ ${c.stars}</span>`
            : "";
      const desc = c.descriptionZh || c.remoteDescription || "";
      const reasons = (c.reasons || []).slice(0, 3).join(" · ");
      return `
        <div class="discover-cand-card ${picked}">
          <div class="discover-cand-main">
            <div class="discover-cand-head">
              <a href="${esc(c.url)}" target="_blank" rel="noreferrer">${esc(c.repo)} ↗</a>
              ${confidenceBadgeHtml(c.confidence)}
              ${subBadge}
              ${simBadge}
              ${popBadge}
            </div>
            ${reasons ? `<div class="discover-cand-meta">${esc(reasons)}</div>` : ""}
            ${desc ? `<div class="discover-cand-desc">${esc(desc)}</div>` : ""}
          </div>
          <button type="button" class="btn btn-secondary btn-sm" data-pick-discovered="${idx}">选定此源</button>
        </div>
      `;
    })
    .join("");
}

function applyDiscoveredCandidateToForm(cand, showStatus = true) {
  $("#bind-repo").value = cand.repo;
  bindState.pickedRepo = `${cand.repo}|${cand.subpath ?? ""}`;
  if (cand.subpathVerified && cand.subpath !== undefined) {
    $("#bind-subpath").value = cand.subpath;
    bindState.detectedSubpath = cand.subpath;
    bindState.manualEdited = true;
    if (showStatus) {
      const where = cand.subpath ? `${cand.subpath}/SKILL.md` : "仓库根目录 (SKILL.md)";
      showDetectStatus(`已选定：${cand.repo} → ${where}。点击下方「确认关联」完成保存。`, "ok");
    }
  } else {
    $("#bind-subpath").value = "";
    bindState.detectedSubpath = null;
    bindState.manualEdited = false;
    if (showStatus) {
      showDetectStatus(`已填入 ${cand.repo}，可点「重新识别」或直接点「确认关联」。`, "warn");
    }
  }
  renderSingleDiscoverCandidates({
    status: cand.confidence === "high" ? "matched" : "ambiguous",
    recommended: cand.confidence === "high" ? cand : undefined,
    candidates: bindState.discoveredCandidates,
  });
}

async function runSingleDiscover(name) {
  const btn = $("#bind-discover-btn");
  const box = $("#bind-discover-box");
  const statusEl = $("#bind-discover-status");
  const listEl = $("#bind-discover-list");
  btn.disabled = true;
  btn.textContent = "查找中...";
  box.hidden = false;
  statusEl.className = "detect-status";
  statusEl.textContent = `正在多源查找「${name}」（本地线索 → skills.sh → SkillHub → GitHub，纯只读）...`;
  listEl.innerHTML = "";
  try {
    const data = await api("/api/discover", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ names: [name] }),
    });
    const result = (data.results || [])[0];
    renderSingleDiscoverCandidates(result);
    if (result?.status === "matched" && result.recommended) {
      applyDiscoveredCandidateToForm(result.recommended, false);
    }
  } catch (err) {
    statusEl.className = "detect-status danger";
    statusEl.textContent = `自动查找失败：${err.message}`;
  } finally {
    btn.disabled = false;
    btn.textContent = "自动查找仓库";
  }
}

function openBindModal(name, repo, subpath, autoDiscover = false) {
  resetBindDetectUI();
  bindState.detectSeq++;
  $("#bind-skill-name").textContent = name;
  $("#bind-repo").value = repo || "";
  $("#bind-subpath").value = subpath || "";
  const sk = state.report?.skills?.find((s) => s.name === name);
  const isUserBound = sk?.source?.provider === "user-registry";
  const unbindBtn = $("#bind-unbind-btn");
  if (unbindBtn) unbindBtn.hidden = !isUserBound;
  if (subpath) {
    bindState.detectedSubpath = subpath;
    bindState.manualEdited = true;
    $("#bind-advanced").open = true;
  }
  $("#bind-dialog").showModal();
  if (autoDiscover) runSingleDiscover(name);
}

async function runBindDetect() {
  const name = $("#bind-skill-name").textContent;
  const repo = $("#bind-repo").value.trim();
  if (!repo) {
    showDetectStatus("请先输入 GitHub 仓库地址。", "warn");
    return;
  }
  const reqSeq = ++bindState.detectSeq;
  const btn = $("#bind-detect-btn");
  btn.disabled = true;
  btn.textContent = "识别中...";
  showDetectStatus(`正在扫描仓库，寻找「${name}」对应的 SKILL.md...`);
  $("#bind-candidates").hidden = true;
  try {
    const data = await api("/api/detect-subpath", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, repo }),
    });
    if (
      reqSeq !== bindState.detectSeq ||
      !$("#bind-dialog").open ||
      $("#bind-skill-name").textContent !== name ||
      $("#bind-repo").value.trim() !== repo ||
      bindState.manualEdited
    ) {
      return;
    }
    if (data.matchedSubpath !== null && data.matchedSubpath !== undefined) {
      bindState.detectedSubpath = data.matchedSubpath;
      bindState.manualEdited = true;
      $("#bind-subpath").value = data.matchedSubpath;
      const where = data.matchedSubpath ? `${data.matchedSubpath}/SKILL.md` : "仓库根目录 (SKILL.md)";
      showDetectStatus(`已自动定位到：${data.repo} → ${where}`, "ok");
      if (data.candidates && data.candidates.length > 1) renderBindCandidates(data.candidates);
    } else if (data.reason === "ambiguous") {
      showDetectStatus(`仓库 ${data.repo} 中有 ${data.candidates.length} 个 Skill，请点选下方对应目录：`, "warn");
      renderBindCandidates(data.candidates);
    } else {
      showDetectStatus(`未在 ${data.repo} 中扫描到 SKILL.md，请确认地址或手动填写。`, "danger");
    }
  } catch (err) {
    if (reqSeq !== bindState.detectSeq) return;
    showDetectStatus(`识别失败：${err.message}`, "danger");
  } finally {
    if (reqSeq === bindState.detectSeq) {
      btn.disabled = false;
      btn.textContent = "重新识别";
    }
  }
}

function updateBatchDiscoverFooter() {
  let count = 0;
  for (const sel of batchDiscoverState.selections.values()) if (sel.checked) count++;
  $("#discover-selected-hint").textContent = `已勾选 ${count} 项待关联（仅勾选项目会被保存）`;
  const btn = $("#discover-confirm-btn");
  btn.disabled = count === 0;
  btn.textContent = `确认关联已选 (${count})`;
}

function renderBatchDiscoverResults() {
  const results = batchDiscoverState.results;
  const summaryEl = $("#discover-summary");
  const container = $("#discover-results");

  const matched = results.filter((r) => r.status === "matched");
  const ambiguous = results.filter((r) => r.status === "ambiguous");
  const notFound = results.filter((r) => r.status === "not-found");

  summaryEl.hidden = false;
  summaryEl.innerHTML = `
    <span class="pill tool-on">高置信推荐 ${matched.length}（已预选）</span>
    <span class="pill warn">多源待核对 ${ambiguous.length}（默认未选）</span>
    <span class="pill">未找到 ${notFound.length}</span>
  `;

  const renderGroup = (title, items) => {
    if (items.length === 0) return "";
    return (
      `<div class="discover-group-title">${esc(title)}</div>` +
      items
        .map((r) => {
          const sel = batchDiscoverState.selections.get(r.skill) ?? { checked: false, candidateIndex: 0 };
          const hasCands = r.candidates && r.candidates.length > 0;
          const activeCand = hasCands ? r.candidates[sel.candidateIndex] ?? r.candidates[0] : null;
          const optionsHtml = hasCands
            ? r.candidates
                .map((c, i) => `<option value="${i}" ${i === sel.candidateIndex ? "selected" : ""}>${esc(formatCandidateOptionLabel(c))}</option>`)
                .join("")
            : "";
          const signals = activeCand ? (activeCand.reasons || []).slice(0, 3).join(" · ") : "未在公开索引中找到匹配项";
          const ghLink = activeCand
            ? `<a href="${esc(activeCand.url)}" target="_blank" rel="noreferrer" class="btn-link">打开 GitHub ↗</a>`
            : `<button type="button" class="btn-link" data-manual-bind-from-batch="${esc(r.skill)}">手动填写</button>`;

          return `
            <div class="discover-row ${sel.checked ? "is-checked" : ""}">
              <input type="checkbox" class="discover-row-check" data-disc-skill="${esc(r.skill)}" ${sel.checked ? "checked" : ""} ${hasCands ? "" : "disabled"} />
              <div style="min-width:0">
                <div class="discover-row-head">
                  <span class="discover-skill-name">${esc(r.skill)}</span>
                  ${activeCand ? confidenceBadgeHtml(activeCand.confidence) : `<span class="pill">未命中</span>`}
                  ${r.status === "ambiguous" ? `<span class="pill warn">请核对作者</span>` : ""}
                </div>
                ${hasCands ? `<select class="discover-select" data-disc-select="${esc(r.skill)}">${optionsHtml}</select>` : ""}
                <div class="discover-row-signals">${esc(signals)}</div>
              </div>
              <div style="flex-shrink:0;padding-top:2px">${ghLink}</div>
            </div>
          `;
        })
        .join("")
    );
  };

  container.innerHTML =
    renderGroup("高置信推荐（已默认勾选，请快速核对后确认）", matched) +
    renderGroup("存在多源歧义或待核对（默认不勾选，请选择正确仓库并勾选）", ambiguous) +
    renderGroup("未找到公开仓库（建议保持本地或手动填写）", notFound) ||
    `<div class="empty-state">太棒了，当前所有外部技能都已经关联了上游 GitHub 仓库！</div>`;
  updateBatchDiscoverFooter();
}

async function openBatchDiscoverModal() {
  const dlg = $("#discover-dialog");
  const unbound = state.report.skills.filter(needsBinding);
  if (unbound.length === 0) {
    showToast("当前没有待关联的外部技能");
    return;
  }
  batchDiscoverState.results = [];
  batchDiscoverState.selections.clear();
  $("#discover-summary").hidden = true;
  $("#discover-results").innerHTML = "";
  $("#discover-loading").hidden = false;
  $("#discover-loading-title").textContent = `正在为 ${unbound.length} 个未关联技能多源查找候选仓库...`;
  updateBatchDiscoverFooter();
  dlg.showModal();

  try {
    const data = await api("/api/discover", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ names: unbound.map((s) => s.name) }),
    });
    batchDiscoverState.results = data.results || [];
    for (const r of batchDiscoverState.results) {
      const recIdx =
        r.recommended && r.candidates
          ? Math.max(0, r.candidates.findIndex((c) => c.repo === r.recommended.repo))
          : 0;
      batchDiscoverState.selections.set(r.skill, {
        checked: r.status === "matched" && Boolean(r.recommended),
        candidateIndex: recIdx,
      });
    }
    $("#discover-loading").hidden = true;
    renderBatchDiscoverResults();
  } catch (err) {
    $("#discover-loading").hidden = true;
    $("#discover-results").innerHTML = `<div class="empty-state">查找失败：${esc(err.message)}</div>`;
  }
}

async function confirmBatchDiscoverBind() {
  const items = [];
  for (const r of batchDiscoverState.results) {
    const sel = batchDiscoverState.selections.get(r.skill);
    if (!sel?.checked) continue;
    const cand = r.candidates?.[sel.candidateIndex];
    if (!cand) continue;
    items.push({
      name: r.skill,
      repo: cand.repo,
      subpath: cand.subpathVerified ? (cand.subpath ?? "") : undefined,
    });
  }
  if (items.length === 0) return;

  const btn = $("#discover-confirm-btn");
  btn.disabled = true;
  btn.textContent = "正在写入关联...";
  try {
    const data = await api("/api/bind-batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items }),
    });
    state.report = data.report;
    $("#discover-dialog").close();
    renderAll();
    if (state.drawerSkill) openDrawer(state.drawerSkill);
    const boundItems = data.bound || [];
    const prevBindings = data.previousBindings || [];
    const okN = boundItems.length;
    const failN = (data.failed || []).length;
    if (okN > 0) invalidateUpdatesFor(boundItems.map((b) => b.name));
    renderAll();
    if (state.drawerSkill) openDrawer(state.drawerSkill);
    showToast(
      failN > 0 ? `已关联 ${okN} 个技能，${failN} 个需手动选目录` : `已关联 ${okN} 个技能，正在后台检查更新...`,
      prevBindings.length > 0
        ? async () => {
            try {
              const res = await api("/api/restore-binding", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ items: prevBindings }),
              });
              state.report = res.report;
              invalidateUpdatesFor(prevBindings.map((x) => x.name));
              renderAll();
              if (state.drawerSkill) openDrawer(state.drawerSkill);
              showToast(`已撤销 ${res.restoredCount ?? prevBindings.length} 项仓库关联`);
            } catch (err) {
              showToast(`撤销关联失败：${err.message}`);
            }
          }
        : null
    );
    if (okN > 0) {
      runCheckUpdates(true, boundItems.map((b) => b.name));
    }
  } catch (err) {
    showToast(`批量关联失败：${err.message}`);
    updateBatchDiscoverFooter();
  }
}

/* ============================================================
   PHASE 2: DIFF PREVIEW & ROLLBACK
   ============================================================ */
const diffPreviewState = { skill: null, force: false };

async function openDiffPreviewModal(skillName, force = false) {
  diffPreviewState.skill = skillName;
  diffPreviewState.force = force;
  const dlg = $("#diff-dialog");
  $("#diff-title").textContent = `查看文件变更与风险提示 · ${skillName}`;
  $("#diff-sub-badges").innerHTML = "";
  $("#diff-content").hidden = true;
  $("#diff-loading").hidden = false;
  const applyBtn = $("#diff-apply-btn");
  applyBtn.disabled = true;
  applyBtn.className = force ? "btn btn-danger" : "btn btn-primary";
  applyBtn.textContent = force ? "先备份并覆盖升级" : "确认升级";
  dlg.showModal();

  try {
    const data = await api("/api/update-preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: skillName }),
    });
    const p = data.preview;
    const verJump = p.remoteVersion
      ? `${p.localVersion ? p.localVersion + " → " : ""}${p.remoteVersion}`
      : p.remoteCommitSha;
    $("#diff-sub-badges").innerHTML = `
      <span class="pill" style="font-family:var(--font-mono)">${esc(p.repo)}${p.subpath ? "/" + esc(p.subpath) : ""}</span>
      <span class="pill trigger-auto">${p.trackUsed === "release" ? "Release 正式版" : "main 分支"}</span>
      <span class="pill" style="font-family:var(--font-mono)">${esc(verJump)}</span>
      ${p.releaseUrl ? `<a href="${esc(p.releaseUrl)}" target="_blank" rel="noreferrer" class="btn-link">Release ↗</a>` : ""}
    `;

    const notesEl = $("#diff-release-notes");
    if (p.releaseNotes) {
      notesEl.hidden = false;
      notesEl.textContent = p.releaseNotes;
    } else notesEl.hidden = true;

    const s = p.summary;
    $("#diff-summary").innerHTML = `
      <span class="pill tool-on">+${s.added} 新增</span>
      <span class="pill">~${s.modified} 修改</span>
      <span class="pill">-${s.removed} 移除</span>
      <span class="pill" style="font-family:var(--font-mono)">+${s.totalAddedLines} / -${s.totalRemovedLines} 行</span>
      ${s.newScriptsCount > 0 ? `<span class="pill warn">新增 ${s.newScriptsCount} 脚本</span>` : ""}
    `;

    const riskPanel = $("#diff-risk-panel");
    if (!p.risks || p.risks.length === 0) {
      riskPanel.innerHTML = `<div class="risk-safe-banner">${ICON_CHECK_CIRCLE}<span><strong>增量风险审计通过：</strong>本次更新的新增/改动行未发现高危命令、敏感凭据访问或疑似提示词注入。</span></div>`;
    } else {
      riskPanel.innerHTML = p.risks
        .map((r) => {
          const cls = r.severity === "HIGH" ? "risk-high" : r.severity === "MEDIUM" ? "risk-medium" : "";
          const bCls = r.severity === "HIGH" ? "pill danger" : r.severity === "MEDIUM" ? "pill warn" : "pill";
          const loc = r.line ? `${r.file}:${r.line}` : r.file;
          return `
            <div class="risk-card ${cls}">
              <div class="risk-card-head">
                <span class="${bCls}">${esc(r.severity)}</span>
                <span style="font-family:var(--font-mono)">${esc(loc)}</span>
                <span>${esc(r.summary)}</span>
              </div>
              <pre class="risk-card-code">${esc(r.snippet)}</pre>
            </div>
          `;
        })
        .join("");
    }

    const changed = (p.files || []).filter((f) => f.status !== "unchanged");
    const filesEl = $("#diff-files");
    if (changed.length === 0) {
      filesEl.innerHTML = `<div class="empty-state">本地文件与远端目标版本内容完全一致。</div>`;
    } else {
      filesEl.innerHTML = changed
        .map((f, idx) => {
          const tag =
            f.status === "added"
              ? `<span class="pill tool-on">新增</span>`
              : f.status === "removed"
                ? `<span class="pill danger">移除</span>`
                : `<span class="pill">修改</span>`;
          const scriptPill = f.isScript ? `<span class="pill warn">脚本</span>` : "";
          const linesHtml = (f.hunks || [])
            .map((line) => {
              const cls = line.startsWith("@@") ? "hunk" : line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : "";
              return `<span class="diff-line ${cls}">${esc(line)}</span>`;
            })
            .join("");
          const trunc = f.truncated ? `<span class="diff-line hunk">...（差异较长已截断）</span>` : "";
          return `
            <details class="diff-file-card" ${idx < 3 ? "open" : ""}>
              <summary>
                <div class="diff-file-meta">${tag}<strong>${esc(f.path)}</strong>${scriptPill}</div>
                <span style="color:var(--muted)">+${f.addedLines} / -${f.removedLines}</span>
              </summary>
              <pre class="diff-code">${linesHtml}${trunc}</pre>
            </details>
          `;
        })
        .join("");
    }

    if (p.localModified && !force) {
      diffPreviewState.force = true;
      applyBtn.className = "btn btn-danger";
      applyBtn.textContent = "先备份并覆盖升级（检测到本地改动）";
    }
    applyBtn.disabled = false;
    $("#diff-loading").hidden = true;
    $("#diff-content").hidden = false;
  } catch (err) {
    $("#diff-loading").hidden = true;
    $("#diff-content").hidden = false;
    $("#diff-summary").innerHTML = "";
    $("#diff-risk-panel").innerHTML = "";
    $("#diff-files").innerHTML = `<div class="empty-state">无法生成 Diff 预览：${esc(err.message)}</div>`;
  }
}

async function runRollbackSnapshot(snapshotId, skillName) {
  const ok = await confirmAction({
    title: `确认将「${skillName}」回滚到此快照？`,
    desc: `快照 ID：${snapshotId}。回滚会还原快照时的文件状态，并自动移除升级后多出来的非私有文件。`,
    note: "双保险机制：回滚前会自动把当前版本再次备份为 pre-rollback 快照，同时完整保留 config/servers.json 等本地私有配置。",
    okText: "确认回滚",
  });
  if (!ok) return;
  showToast(`正在回滚「${skillName}」...`);
  try {
    const data = await api("/api/rollback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ snapshotId }),
    });
    state.report = data.report;
    state.snapshots = data.snapshots || [];
    renderAll();
    if (state.drawerSkill === skillName) openDrawer(skillName);
    showToast(data.result?.message || `已将「${skillName}」回滚至快照`);
  } catch (err) {
    showToast(`回滚失败：${err.message}`);
  }
}

/* ============================================================
   PHASE 4: RESTRAINED PRECISION INSTALL
   ============================================================ */
const installPreviewState = {
  preview: null,
  hasExactOverlap: false,
  needsRiskAck: false,
  installing: false,
  reqSeq: 0,
};

function syncInstallConfirmButton() {
  const confirmBtn = $("#inst-prev-confirm");
  const ack = $("#inst-risk-ack");
  if (installPreviewState.installing || !installPreviewState.preview) {
    confirmBtn.disabled = true;
    return;
  }
  confirmBtn.disabled = installPreviewState.needsRiskAck && !ack.checked;
}

function precheckInstallAgents() {
  const activeByAgent = state.report?.summary?.byAgentActive || {};
  const defaults = new Set();
  if (state.agent !== "all") {
    defaults.add(state.agent);
  } else {
    for (const id of ["agents", "claude", "codex", "gemini"]) {
      if ((activeByAgent[id] ?? 0) > 0) defaults.add(id);
    }
    if (defaults.size === 0) defaults.add("agents");
  }
  document.querySelectorAll("#inst-agent-checks input[type='checkbox']").forEach((el) => {
    el.checked = defaults.has(el.value);
  });
}

async function runInstallSearch(e) {
  e.preventDefault();
  const q = $("#install-search-input").value.trim();
  if (!q) return;
  const btn = $("#install-search-btn");
  const warnEl = $("#install-search-warnings");
  const listEl = $("#install-search-results");
  btn.disabled = true;
  btn.textContent = "检索中...";
  warnEl.hidden = true;
  listEl.innerHTML = `
    <div class="skeleton-cards" role="status" aria-live="polite">
      <span class="sr-only">正在查询 skills.sh / SkillHub / GitHub，请稍候...</span>
      <div class="skeleton-card"><div class="sk-col"><span class="sk sk-title" style="width:180px"></span><span class="sk sk-desc" style="width:68%"></span></div><span class="sk sk-btn"></span></div>
      <div class="skeleton-card"><div class="sk-col"><span class="sk sk-title" style="width:150px"></span><span class="sk sk-desc" style="width:55%"></span></div><span class="sk sk-btn"></span></div>
      <div class="skeleton-card"><div class="sk-col"><span class="sk sk-title" style="width:210px"></span><span class="sk sk-desc" style="width:72%"></span></div><span class="sk sk-btn"></span></div>
    </div>
  `;
  try {
    const data = await api("/api/registry-search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: q }),
    });
    if (data.warnings?.length > 0) {
      warnEl.textContent = data.warnings.join(" · ");
      warnEl.hidden = false;
    }
    const items = data.items || [];
    if (items.length === 0) {
      listEl.innerHTML = `<div class="empty-state">未找到匹配项，试试更换关键词或直接粘贴 GitHub <code>owner/repo</code> 地址。</div>`;
      return;
    }
    listEl.innerHTML = items
      .map((item) => {
        const pop =
          typeof item.installs === "number"
            ? `<span class="pill">${item.installs.toLocaleString("en-US")} 安装</span>`
            : typeof item.stars === "number"
              ? `<span class="pill">★ ${item.stars}</span>`
              : "";
        const installedPill = item.alreadyInstalled ? `<span class="pill tool-on">本机已装</span>` : "";
        const desc = item.descriptionZh || item.description || "";
        return `
          <div class="item-card">
            <div class="item-card-body">
              <div class="item-card-title">
                <span style="font-family:var(--font-mono)">${esc(item.skillId)}</span>
                <span class="pill">${esc(item.provider)}</span>
                ${pop}
                ${installedPill}
              </div>
              <p class="item-card-sub">
                仓库：<a href="${esc(item.url)}" target="_blank" rel="noreferrer" class="btn-link">${esc(item.repo)} ↗</a>
                ${desc ? " · " + esc(desc) : ""}
              </p>
            </div>
            <button type="button" class="btn btn-primary btn-sm" data-open-install-preview="${esc(item.repo)}" data-preview-skill="${esc(item.skillId)}">预检并安装</button>
          </div>
        `;
      })
      .join("");
  } catch (err) {
    listEl.innerHTML = `<div class="empty-state">检索失败：${esc(err.message)}</div>`;
  } finally {
    btn.disabled = false;
    btn.textContent = "搜索技能";
  }
}

async function openInstallPreviewModal(repo, skillName) {
  const reqSeq = ++installPreviewState.reqSeq;
  installPreviewState.preview = null;
  installPreviewState.hasExactOverlap = false;
  installPreviewState.needsRiskAck = false;
  installPreviewState.installing = false;
  const dlg = $("#install-preview-dialog");
  $("#inst-prev-title").textContent = `安装前预检 · ${skillName || repo}`;
  $("#inst-prev-badges").innerHTML = "";
  $("#inst-prev-content").hidden = true;
  $("#inst-prev-loading").hidden = false;
  $("#inst-risk-ack-wrap").hidden = true;
  $("#inst-risk-ack").checked = false;
  precheckInstallAgents();
  const confirmBtn = $("#inst-prev-confirm");
  confirmBtn.disabled = true;
  confirmBtn.className = "btn btn-primary";
  confirmBtn.textContent = "确认安装";
  dlg.showModal();

  try {
    const data = await api("/api/install-preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repo, skillName }),
    });
    if (reqSeq !== installPreviewState.reqSeq || !dlg.open) return;
    const p = data.preview;
    installPreviewState.preview = p;
    installPreviewState.hasExactOverlap = (p.overlaps || []).some((o) => o.kind === "exact-name");
    const hasHighRisk = (p.risks || []).some((r) => r.severity === "HIGH");
    installPreviewState.needsRiskAck = installPreviewState.hasExactOverlap || hasHighRisk;

    $("#inst-prev-title").textContent = `安装前预检 · ${p.skillName}`;
    $("#inst-prev-badges").innerHTML = `
      <span class="pill" style="font-family:var(--font-mono)">${esc(p.repo)}${p.subpath ? "/" + esc(p.subpath) : ""}</span>
      <span class="pill trigger-auto">${p.trackUsed === "release" ? "Release 正式版" : "main 分支"}</span>
      <span class="pill" style="font-family:var(--font-mono)">${esc(p.remoteVersion ?? p.remoteCommitSha)}</span>
      <span class="pill ${p.hasScripts ? "warn" : ""}">${p.hasScripts ? `含可执行脚本 (${p.scriptFiles.length})` : "纯文档指南"}</span>
      <span class="pill">${p.fileCount} 文件 · ${p.lineCount} 行</span>
    `;

    const ovEl = $("#inst-prev-overlaps");
    ovEl.innerHTML =
      p.overlaps?.length > 0
        ? p.overlaps
            .map(
              (o) => `
                <div class="risk-card ${o.kind === "exact-name" ? "risk-high" : "risk-medium"}">
                  <div class="risk-card-head">
                    <span class="pill ${o.kind === "exact-name" ? "danger" : "warn"}">${o.kind === "exact-name" ? "同名冲突" : "本地重叠预警"}</span>
                    <span>${esc(o.reason)}</span>
                  </div>
                </div>
              `
            )
            .join("")
        : `<div class="risk-safe-banner">${ICON_CHECK_CIRCLE}<span><strong>防重叠检查通过：</strong>与你当前已安装的技能库无明显同名或功能重叠。</span></div>`;

    const rkEl = $("#inst-prev-risks");
    rkEl.innerHTML =
      p.risks?.length > 0
        ? p.risks
            .map((r) => {
              const cls = r.severity === "HIGH" ? "risk-high" : r.severity === "MEDIUM" ? "risk-medium" : "";
              const bCls = r.severity === "HIGH" ? "pill danger" : r.severity === "MEDIUM" ? "pill warn" : "pill";
              return `
                <div class="risk-card ${cls}">
                  <div class="risk-card-head">
                    <span class="${bCls}">${esc(r.severity)}</span>
                    <span style="font-family:var(--font-mono)">${esc(r.file)}</span>
                    <span>${esc(r.summary)}</span>
                  </div>
                  <pre class="risk-card-code">${esc(r.snippet)}</pre>
                </div>
              `;
            })
            .join("")
        : `<div class="risk-safe-banner">${ICON_CHECK_CIRCLE}<span><strong>静态增量风险预检通过：</strong>未发现高危命令、敏感凭据引用或可疑脚本模式。</span></div>`;

    const lnEl = $("#inst-prev-lints");
    lnEl.innerHTML =
      p.lintWarnings?.length > 0
        ? p.lintWarnings
            .map((w) => `<div class="risk-card risk-medium"><div class="risk-card-head"><span class="pill warn">兼容提示</span><span>${esc(w)}</span></div></div>`)
            .join("")
        : "";

    $("#inst-prev-lines").textContent = `${p.lineCount} 行`;
    $("#inst-prev-md").textContent = p.markdownPreview || "(无 SKILL.md 内容)";

    if (installPreviewState.hasExactOverlap) {
      confirmBtn.className = "btn btn-danger";
      confirmBtn.textContent = "先备份并覆盖安装";
    } else if (installPreviewState.needsRiskAck) {
      confirmBtn.className = "btn btn-danger";
      confirmBtn.textContent = "确认知晓风险并安装";
    }
    if (installPreviewState.needsRiskAck) {
      $("#inst-risk-ack-wrap").hidden = false;
      $("#inst-risk-ack-text").textContent = installPreviewState.hasExactOverlap
        ? "我已确认覆盖本机同名技能（旧版将自动备份至回滚快照）"
        : "我已阅读上述高风险脚本提示，确认继续安装";
    }
    syncInstallConfirmButton();
    $("#inst-prev-loading").hidden = true;
    $("#inst-prev-content").hidden = false;
  } catch (err) {
    if (reqSeq !== installPreviewState.reqSeq || !dlg.open) return;
    $("#inst-prev-loading").hidden = true;
    $("#inst-prev-content").hidden = false;
    $("#inst-prev-overlaps").innerHTML = `<div class="empty-state">预检失败：${esc(err.message)}</div>`;
    $("#inst-prev-risks").innerHTML = "";
    $("#inst-prev-lints").innerHTML = "";
  }
}

async function confirmInstallFromPreview() {
  if (installPreviewState.installing) return;
  const p = installPreviewState.preview;
  if (!p) return;
  if (installPreviewState.needsRiskAck && !$("#inst-risk-ack").checked) {
    showToast("请先勾选风险/覆盖确认框");
    return;
  }
  const agents = Array.from(document.querySelectorAll("#inst-agent-checks input:checked")).map((el) => el.value);
  if (agents.length === 0) {
    showToast("请至少选择一个目标 AI 工具");
    return;
  }
  installPreviewState.installing = true;
  const btn = $("#inst-prev-confirm");
  btn.disabled = true;
  btn.textContent = "正在安装...";
  try {
    const data = await api("/api/install", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        repo: p.repo,
        skillName: p.skillName,
        subpath: p.subpath,
        agents,
        overwrite: installPreviewState.hasExactOverlap,
        expectedCommitSha: p.remoteCommitFullSha,
      }),
    });
    state.report = data.report;
    invalidateUpdatesFor([p.skillName]);
    installPreviewState.reqSeq++;
    $("#install-preview-dialog").close();
    renderAll();
    showToast(data.result?.message || `已安装「${p.skillName}」`);
  } catch (err) {
    showToast(`安装失败：${err.message}`);
    btn.textContent = installPreviewState.hasExactOverlap
      ? "先备份并覆盖安装"
      : installPreviewState.needsRiskAck
        ? "确认知晓风险并安装"
        : "确认安装";
  } finally {
    installPreviewState.installing = false;
    syncInstallConfirmButton();
  }
}

async function runDoctorFixAll() {
  const items = getAutoFixableDefects();
  if (items.length === 0) return;
  const btn = $("#btn-doctor-fix-all-top");
  btn.disabled = true;
  btn.textContent = "修复中...";
  try {
    const data = await api("/api/doctor-fix", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items }),
    });
    state.report = data.report;
    renderAll();
    showToast(data.message || `已修复 ${items.length} 项体检问题`);
  } catch (err) {
    showToast(`批量修复失败：${err.message}`);
  } finally {
    btn.disabled = false;
    updateCanvasActions();
  }
}

/* ============================================================
   EVENT BINDINGS
   ============================================================ */
function selectAgentSpace(agent, targetView = "skills") {
  closeMobileMenu();
  if (state.agent !== agent) {
    state.selected.clear();
    const chkAll = $("#check-all");
    if (chkAll) chkAll.checked = false;
  }
  state.agent = agent;
  document.querySelectorAll("#fav-agents .fav-tile").forEach((t) =>
    t.classList.toggle("active", t.dataset.agent === agent)
  );
  $("#btn-agent-gemini").classList.toggle("active", agent === "gemini");
  if (targetView) switchView(targetView);
  else renderSkillsList();
}

document.querySelectorAll("#fav-agents .fav-tile").forEach((tile) => {
  tile.addEventListener("click", () => selectAgentSpace(tile.dataset.agent));
});
$("#btn-agent-gemini").addEventListener("click", () => selectAgentSpace("gemini"));

$("#btn-mobile-menu")?.addEventListener("click", openMobileMenu);
$("#btn-mobile-close")?.addEventListener("click", () => closeMobileMenu(true));
$("#mobile-scrim")?.addEventListener("click", () => closeMobileMenu(true));
$("#btn-mobile-cmd")?.addEventListener("click", () => {
  closeMobileMenu();
  openCmdPalette();
});

document.querySelectorAll("#nav-views .arc-nav-item").forEach((btn) => {
  btn.addEventListener("click", () => switchView(btn.dataset.view));
});

document.querySelectorAll("#theme-dots .space-dot-btn").forEach((btn) => {
  btn.addEventListener("click", () => setArcTheme(btn.dataset.theme));
});

$("#meta-goto-active").addEventListener("click", () => {
  state.filter = "active";
  document.querySelectorAll("#status-filters .arc-tab").forEach((b) =>
    b.classList.toggle("active", b.dataset.filter === "active")
  );
  switchView("skills");
});
$("#meta-goto-stashed").addEventListener("click", () => switchView("stashed"));
$("#meta-goto-updates").addEventListener("click", () => switchView("updates"));
$("#meta-goto-doctor").addEventListener("click", () => switchView("doctor"));

$("#open-cmd").addEventListener("click", openCmdPalette);
$("#cmd-modal").addEventListener("click", (e) => { if (e.target.id === "cmd-modal") closeCmdPalette(); });
$("#cmd-input").addEventListener("input", (e) => {
  state.cmdActiveIndex = 0;
  renderCmdList(e.target.value);
});
$("#cmd-input").addEventListener("keydown", (e) => {
  if (e.isComposing || e.keyCode === 229 || !$("#cmd-modal").classList.contains("open")) return;
  if (e.key === "ArrowDown") {
    e.preventDefault();
    moveCmdSelection(1);
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    moveCmdSelection(-1);
  } else if (e.key === "Enter") {
    e.preventDefault();
    const active = state.cmdItems[state.cmdActiveIndex];
    if (active) executeCmd(active.id);
  }
});
$("#cmd-list").addEventListener("click", (e) => {
  const it = e.target.closest("[data-cmd-exec]");
  if (it) executeCmd(it.dataset.cmdExec);
});
$("#cmd-list").addEventListener("mousemove", (e) => {
  const it = e.target.closest("[data-cmd-idx]");
  if (!it) return;
  const idx = Number.parseInt(it.dataset.cmdIdx, 10);
  if (!Number.isNaN(idx) && idx !== state.cmdActiveIndex) {
    state.cmdActiveIndex = idx;
    document.querySelectorAll("#cmd-list .cmd-item").forEach((el, i) =>
      el.classList.toggle("active", i === idx)
    );
  }
});

$("#drawer-close").addEventListener("click", closeDrawer);
$("#peek-modal").addEventListener("click", (e) => { if (e.target.id === "peek-modal") closeDrawer(); });

document.addEventListener("keydown", (e) => {
  const tag = document.activeElement?.tagName;
  const inInput = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    openCmdPalette();
  } else if (e.key === "/" && !inInput && (state.view === "skills" || state.view === "stashed")) {
    e.preventDefault();
    $("#search-input")?.focus();
  } else if (e.key === "Escape") {
    if (document.activeElement === $("#search-input") && $("#search-input").value) {
      $("#search-input").value = "";
      state.search = "";
      renderSkillsList();
      return;
    }
    if ($("#arc-sidebar")?.classList.contains("is-mobile-open")) {
      closeMobileMenu(true);
      return;
    }
    closeCmdPalette();
    if (state.drawerSkill) closeDrawer();
  }
});

$("#status-filters").addEventListener("click", (e) => {
  const btn = e.target.closest(".arc-tab");
  if (!btn) return;
  document.querySelectorAll("#status-filters .arc-tab").forEach((b) => b.classList.remove("active"));
  btn.classList.add("active");
  syncSlidingPill($("#status-filters"));
  state.filter = btn.dataset.filter;
  renderSkillsList();
});

$("#doctor-category-filters").addEventListener("click", (e) => {
  const btn = e.target.closest(".arc-tab");
  if (!btn) return;
  document.querySelectorAll("#doctor-category-filters .arc-tab").forEach((b) => b.classList.remove("active"));
  btn.classList.add("active");
  syncSlidingPill($("#doctor-category-filters"));
  state.doctorCategory = btn.dataset.docCat;
  renderDoctorView();
});

$("#search-input").addEventListener("input", (e) => {
  state.search = e.target.value;
  renderSkillsList();
});
$("#sort-select").addEventListener("change", (e) => {
  state.sort = e.target.value;
  renderSkillsList();
});
$("#group-mode-toggle").addEventListener("click", (e) => {
  const btn = e.target.closest(".arc-tab");
  if (!btn) return;
  document.querySelectorAll("#group-mode-toggle .arc-tab").forEach((b) => b.classList.remove("active"));
  btn.classList.add("active");
  syncSlidingPill($("#group-mode-toggle"));
  state.groupMode = btn.dataset.groupMode;
  renderSkillsList();
});
$("#check-all").addEventListener("change", (e) => {
  const rows = getFilteredSkills();
  if (e.target.checked) rows.forEach((r) => state.selected.add(r.name));
  else rows.forEach((r) => state.selected.delete(r.name));
  renderSkillsList();
});

async function promptStashAllCold() {
  const names = state.report.skills
    .filter((s) => s.activeAgents.length > 0 && (s.hits30d ?? 0) === 0)
    .map((s) => s.name);
  if (names.length === 0) return;
  const ok = await confirmAction({
    title: `确认暂存全部 ${names.length} 个近 30 天未使用的技能？`,
    desc: "它们将被移入暂存柜（不删任何文件），可降低模型触发干扰，随时可一键恢复。",
    items: names,
    note: "随时可在左侧「暂存柜」一键原样恢复。",
    okText: `确认暂存 (${names.length})`,
  });
  if (ok) toggleSkills("stash", names);
}

$("#btn-stash-all-cold").addEventListener("click", promptStashAllCold);
$("#btn-hm-stash-cold").addEventListener("click", promptStashAllCold);

$("#btn-restore-all-stashed").addEventListener("click", async () => {
  const names = state.report.skills.filter((s) => s.stashedAgents.length > 0).map((s) => s.name);
  if (names.length === 0) return;
  const ok = await confirmAction({
    title: `确认恢复全部 ${names.length} 个已暂存技能？`,
    desc: "它们将原样恢复到各自的 AI 工具目录中。",
    items: names,
    okText: "确认恢复启用",
  });
  if (ok) toggleSkills("unstash", names);
});

// User explicitly checked these items -> execute directly with 8s Toast Undo (no interrupting modal)
$("#btn-batch-stash").addEventListener("click", () => {
  const names = Array.from(state.selected);
  if (names.length === 0) return;
  const agents = state.agent !== "all" ? [state.agent] : undefined;
  toggleSkills("stash", names, agents);
});
$("#btn-batch-unstash").addEventListener("click", () => {
  const names = Array.from(state.selected);
  if (names.length === 0) return;
  const agents = state.agent !== "all" ? [state.agent] : undefined;
  toggleSkills("unstash", names, agents);
});
$("#btn-batch-clear").addEventListener("click", () => {
  state.selected.clear();
  $("#check-all").checked = false;
  renderSkillsList();
});

$("#btn-refresh").addEventListener("click", () => {
  animateSwap(
    $("#btn-refresh svg"),
    [{ transform: "rotate(0deg)" }, { transform: "rotate(360deg)" }],
    { duration: 420, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
  );
  loadScan().then(() => showToast("已重新扫描本机技能"));
});
$("#btn-heatmap-refresh-top").addEventListener("click", () => runRefreshTelemetry(false));
$("#btn-doctor-fix-all-top").addEventListener("click", runDoctorFixAll);
$("#btn-check-updates").addEventListener("click", () => runCheckUpdates(false));
$("#btn-update-all-top").addEventListener("click", async () => {
  const names = state.updates.filter((u) => u.status === "update-available").map((u) => u.name);
  if (names.length === 0) return;
  const ok = await confirmAction({
    title: `确认升级全部 ${names.length} 个可更新技能？`,
    desc: "将逐个拉取上游最新版本并同步到所有工具目录。",
    items: names,
    note: "每个技能升级前都会自动保存回滚快照，并跳过你在本地修改过的技能。",
    okText: `确认升级 (${names.length})`,
  });
  if (ok) runApplyUpdates(names, false);
});

$("#btn-discover-batch").addEventListener("click", openBatchDiscoverModal);
$("#discover-cancel").addEventListener("click", () => $("#discover-dialog").close());
$("#discover-close-x").addEventListener("click", () => $("#discover-dialog").close());
$("#discover-confirm-btn").addEventListener("click", confirmBatchDiscoverBind);
$("#discover-results").addEventListener("change", (e) => {
  const chk = e.target.closest(".discover-row-check");
  if (chk) {
    const skill = chk.dataset.discSkill;
    const prev = batchDiscoverState.selections.get(skill) ?? { checked: false, candidateIndex: 0 };
    batchDiscoverState.selections.set(skill, { ...prev, checked: chk.checked });
    chk.closest(".discover-row")?.classList.toggle("is-checked", chk.checked);
    updateBatchDiscoverFooter();
    return;
  }
  const sel = e.target.closest(".discover-select");
  if (sel) {
    const skill = sel.dataset.discSelect;
    const idx = Number.parseInt(sel.value, 10) || 0;
    batchDiscoverState.selections.set(skill, { checked: true, candidateIndex: idx });
    renderBatchDiscoverResults();
  }
});
$("#discover-results").addEventListener("click", (e) => {
  const manualBtn = e.target.closest("[data-manual-bind-from-batch]");
  if (manualBtn) {
    $("#discover-dialog").close();
    openBindModal(manualBtn.dataset.manualBindFromBatch, "", "", false);
  }
});

$("#bind-cancel").addEventListener("click", () => $("#bind-dialog").close());
$("#bind-detect-btn").addEventListener("click", runBindDetect);
$("#bind-discover-btn").addEventListener("click", () => {
  const name = $("#bind-skill-name").textContent;
  if (name) runSingleDiscover(name);
});
$("#bind-discover-list").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-pick-discovered]");
  if (!btn) return;
  const cand = bindState.discoveredCandidates[Number.parseInt(btn.dataset.pickDiscovered, 10)];
  if (cand) applyDiscoveredCandidateToForm(cand, true);
});
let bindAutoDetectTimer = null;
$("#bind-repo").addEventListener("input", () => {
  bindState.detectedSubpath = null;
  bindState.manualEdited = false;
  bindState.detectSeq++;
  $("#bind-subpath").value = "";
  $("#bind-candidates").hidden = true;
  clearTimeout(bindAutoDetectTimer);
  const raw = $("#bind-repo").value.trim();
  if (/^(https?:\/\/github\.com\/[^/\s]+\/[^/\s]+(\/.*)?|[^/\s]+\/[^/\s]+)$/.test(raw)) {
    bindAutoDetectTimer = setTimeout(() => {
      if ($("#bind-dialog").open && $("#bind-repo").value.trim() === raw && !bindState.manualEdited) {
        runBindDetect();
      }
    }, 650);
  }
});
$("#bind-unbind-btn").addEventListener("click", async () => {
  const name = $("#bind-skill-name").textContent;
  if (!name) return;
  try {
    const data = await api("/api/unbind", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    const prevBinding = data.previousBinding ?? null;
    state.report = data.report;
    invalidateUpdatesFor([name]);
    $("#bind-dialog").close();
    renderAll();
    if (state.drawerSkill === name) openDrawer(name);
    showToast(`已解除「${name}」的手动仓库关联`, prevBinding ? async () => {
      try {
        const r = await api("/api/restore-binding", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name, binding: prevBinding }),
        });
        state.report = r.report;
        invalidateUpdatesFor([name]);
        renderAll();
        if (state.drawerSkill === name) openDrawer(name);
        showToast(`已恢复「${name}」原有的仓库关联`);
      } catch (err) {
        showToast(`恢复关联失败：${err.message}`);
      }
    } : null);
  } catch (err) {
    showDetectStatus(`解除关联失败：${err.message}`, "danger");
  }
});
$("#bind-subpath").addEventListener("input", () => {
  bindState.manualEdited = true;
  bindState.detectedSubpath = $("#bind-subpath").value.trim();
});
$("#bind-candidates").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-pick-subpath]");
  if (!btn) return;
  const sub = btn.dataset.pickSubpath;
  bindState.detectedSubpath = sub;
  bindState.manualEdited = true;
  $("#bind-subpath").value = sub;
  document.querySelectorAll("#bind-candidates .cand-btn").forEach((b) =>
    b.classList.toggle("selected", b === btn)
  );
  showDetectStatus(`已选择目录：${sub || "(仓库根目录)"}，点击「确认关联」即可保存。`, "ok");
});
$("#bind-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("#bind-skill-name").textContent;
  const repo = $("#bind-repo").value.trim();
  const subpath = $("#bind-subpath").value.trim();
  const submitBtn = $("#bind-submit-btn");
  submitBtn.disabled = true;
  submitBtn.textContent = "处理中...";
  try {
    const res = await fetch("/api/bind", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, repo, subpath, manualSubpath: bindState.manualEdited }),
    });
    const data = await res.json();
    if (data.needsSelection) {
      showDetectStatus(data.error, "warn");
      renderBindCandidates(data.candidates);
      return;
    }
    if (!res.ok || data.ok === false) {
      showDetectStatus(data.error || "关联失败", "danger");
      return;
    }
    state.report = data.report;
    const prevBinding = data.previousBinding ?? null;
    invalidateUpdatesFor([name]);
    $("#bind-dialog").close();
    renderAll();
    if (state.drawerSkill === name) openDrawer(name);
    const subLabel = data.binding.subpath ? `/${data.binding.subpath}` : "（根目录）";
    showToast(`已关联「${name}」→ ${data.binding.repo}${subLabel}`, async () => {
      try {
        const r = await api("/api/restore-binding", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name, binding: prevBinding }),
        });
        state.report = r.report;
        invalidateUpdatesFor([name]);
        renderAll();
        if (state.drawerSkill === name) openDrawer(name);
        showToast(prevBinding ? `已恢复「${name}」原有仓库关联` : `已撤销「${name}」的仓库关联`);
      } catch (err) {
        showToast(`撤销关联失败：${err.message}`);
      }
    });
    runCheckUpdates(true, [name]);
  } catch (err) {
    showDetectStatus(`关联失败：${err.message}`, "danger");
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = "确认关联";
  }
});

$("#diff-cancel").addEventListener("click", () => $("#diff-dialog").close());
$("#diff-close-x").addEventListener("click", () => $("#diff-dialog").close());
$("#diff-apply-btn").addEventListener("click", () => {
  if (!diffPreviewState.skill) return;
  $("#diff-dialog").close();
  runApplyUpdates([diffPreviewState.skill], diffPreviewState.force);
});

const closeInstallPreview = () => {
  installPreviewState.reqSeq++;
  $("#install-preview-dialog").close();
};
$("#install-search-form").addEventListener("submit", runInstallSearch);
$("#inst-prev-cancel").addEventListener("click", closeInstallPreview);
$("#inst-prev-close-x").addEventListener("click", closeInstallPreview);
$("#install-preview-dialog").addEventListener("cancel", () => { installPreviewState.reqSeq++; });
$("#inst-prev-confirm").addEventListener("click", confirmInstallFromPreview);
$("#inst-risk-ack").addEventListener("change", syncInstallConfirmButton);

$("#toast-undo").addEventListener("click", () => {
  const toastEl = $("#toast");
  if (!toastEl.classList.contains("is-visible") || !state.lastUndo) return;
  const fn = state.lastUndo;
  hideToast();
  Promise.resolve(fn()).catch((err) => showToast(`撤销失败：${err?.message ?? err}`));
});

// Unified delegated global clicks (specific interactive controls MUST be checked before container rows/headers)
document.addEventListener("click", (e) => {
  const chk = e.target.closest(".row-check");
  if (chk) {
    if (chk.checked) state.selected.add(chk.dataset.name);
    else state.selected.delete(chk.dataset.name);
    chk.closest(".arc-row")?.classList.toggle("is-selected", chk.checked);
    updateBatchDock();
    return;
  }

  const quickInst = e.target.closest("[data-quick-install]");
  if (quickInst) {
    const kw = quickInst.dataset.quickInstall;
    const inp = $("#install-search-input");
    if (inp && kw) {
      inp.value = kw;
      $("#install-search-form")?.requestSubmit();
    }
    return;
  }

  const resetFiltersBtn = e.target.closest("[data-reset-filters]");
  if (resetFiltersBtn) {
    state.search = "";
    $("#search-input").value = "";
    if (state.view === "stashed") {
      state.filter = "stashed";
      if (state.agent !== "all") selectAgentSpace("all", "stashed");
      else renderSkillsList();
      return;
    }
    state.filter = "all";
    document.querySelectorAll("#status-filters .arc-tab").forEach((b) =>
      b.classList.toggle("active", b.dataset.filter === "all")
    );
    if (state.agent !== "all") selectAgentSpace("all", "skills");
    else renderSkillsList();
    return;
  }

  const runCheckBtn = e.target.closest("[data-run-check-updates]");
  if (runCheckBtn) {
    runCheckUpdates(false);
    return;
  }

  const retryTelBtn = e.target.closest("[data-retry-telemetry]");
  if (retryTelBtn) {
    runRefreshTelemetry(false);
    return;
  }

  const hmDay = e.target.closest("[data-hm-day]");
  if (hmDay) {
    const clicked = hmDay.dataset.hmDay;
    const shownDate = $("#hm-day-detail")?.dataset?.dayDate;
    state.selectedDay = shownDate === clicked ? "" : clicked;
    if (state.telemetry?.daily) renderHeatmapDayDetail(state.telemetry.daily);
    else renderHeatmapView();
    return;
  }

  const jumpSuite = e.target.closest("[data-jump-suite]");
  if (jumpSuite) {
    const key = jumpSuite.dataset.jumpSuite;
    state.expandedSuites.add(key);
    state.filter = "all";
    state.search = "";
    $("#search-input").value = "";
    // Ensure suite grouping mode is active so suite header renders and scrolls into view
    if (state.groupMode !== "suite") {
      state.groupMode = "suite";
      document.querySelectorAll("#group-mode-toggle .arc-tab").forEach((b) =>
        b.classList.toggle("active", b.dataset.groupMode === "suite")
      );
    }
    // Auto-switch to "all" space if current Agent space has fewer than 2 skills in this suite (and clear stale batch selection)
    if (state.agent !== "all") {
      const countInSpace = state.report.skills.filter(
        (sk) => getSuiteKey(sk) === key && (sk.activeAgents.includes(state.agent) || sk.stashedAgents.includes(state.agent))
      ).length;
      if (countInSpace < 2) {
        selectAgentSpace("all", null);
      }
    }
    switchView("skills");
    renderSkillsList();
    const targetEl =
      document.querySelector(`[data-toggle-suite="${CSS.escape(key)}"]`) ||
      document.querySelector(".arc-row");
    if (targetEl) targetEl.scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }

  const toggle = e.target.closest("[data-toggle-skill]");
  if (toggle) {
    e.stopPropagation();
    if (toggle.disabled) return;
    const skillName = toggle.dataset.toggleSkill;
    const isOn = toggle.dataset.currentlyOn === "true";
    const specificAgent = toggle.dataset.toggleAgent
      ? [toggle.dataset.toggleAgent]
      : state.agent !== "all"
        ? [state.agent]
        : undefined;
    toggleSkills(isOn ? "stash" : "unstash", [skillName], specificAgent, toggle);
    return;
  }

  const discOne = e.target.closest("[data-discover-one]");
  if (discOne) {
    e.stopPropagation();
    openBindModal(discOne.dataset.discoverOne, "", "", true);
    return;
  }

  const bind = e.target.closest("[data-bind]");
  if (bind) {
    e.stopPropagation();
    openBindModal(bind.dataset.bind, bind.dataset.repo, bind.dataset.subpath, false);
    return;
  }

  const openInst = e.target.closest("[data-open-install-preview]");
  if (openInst) {
    e.stopPropagation();
    openInstallPreviewModal(openInst.dataset.openInstallPreview, openInst.dataset.previewSkill);
    return;
  }

  const docFix = e.target.closest("[data-doctor-fix]");
  if (docFix) {
    e.stopPropagation();
    if (docFix.disabled) return;
    docFix.disabled = true;
    docFix.textContent = "修复中...";
    api("/api/doctor-fix", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: docFix.dataset.doctorFix, kind: docFix.dataset.fixKind }),
    })
      .then((data) => {
        state.report = data.report;
        renderAll();
        showToast(data.message || "已修复");
      })
      .catch((err) => {
        docFix.disabled = false;
        docFix.textContent = "一键修复";
        showToast(`修复失败：${err.message}`);
      });
    return;
  }

  const prevUpd = e.target.closest("[data-preview-update]");
  if (prevUpd) {
    e.stopPropagation();
    openDiffPreviewModal(prevUpd.dataset.previewUpdate, prevUpd.dataset.previewForce === "true");
    return;
  }

  const rbSnap = e.target.closest("[data-rollback-snap]");
  if (rbSnap) {
    e.stopPropagation();
    runRollbackSnapshot(rbSnap.dataset.rollbackSnap, rbSnap.dataset.rollbackSkill);
    return;
  }

  const upd = e.target.closest("[data-apply-update]");
  if (upd) {
    const name = upd.dataset.applyUpdate;
    const info = getUpdateFor(name);
    const verJump = info?.remoteVersion
      ? `${info.localVersion ? info.localVersion + " → " : ""}${info.remoteVersion}`
      : info?.remoteSha
        ? `${info.localSha ?? "local"} → ${info.remoteSha}`
        : "最新版";
    confirmAction({
      title: `确认升级「${name}」（${verJump}）？`,
      desc: info?.source?.repo
        ? `来源：${info.source.repo}（${info.trackUsed === "release" ? "Release 正式版" : "main 分支"}）。`
        : "将从上游仓库拉取最新版本。",
      changelog: info?.releaseNotes || info?.remoteCommitMessage || "",
      note: "写入前自动保存回滚快照，并保留本地私有配置。",
      okText: "确认升级",
    }).then((ok) => { if (ok) runApplyUpdates([name], false); });
    return;
  }

  const fupd = e.target.closest("[data-force-update]");
  if (fupd) {
    const name = fupd.dataset.forceUpdate;
    confirmAction({
      title: `确认覆盖本地修改并升级「${name}」？`,
      desc: "系统检测到你在本地修改过该技能，继续将用上游最新版覆盖本地改动。",
      note: "高危操作：当前版本会先完整备份至回滚快照，随时可一键回滚。",
      danger: true,
      okText: "先备份并覆盖升级",
    }).then((ok) => { if (ok) runApplyUpdates([name], true); });
    return;
  }

  // Suite action buttons MUST be checked BEFORE suiteToggle / updSuiteToggle!
  const suiteStash = e.target.closest("[data-suite-stash]");
  if (suiteStash) {
    if (suiteStash.disabled) return;
    const names = JSON.parse(suiteStash.dataset.suiteStash);
    const agents = state.agent !== "all" ? [state.agent] : undefined;
    toggleSkills("stash", names, agents, suiteStash);
    return;
  }

  const suiteUnstash = e.target.closest("[data-suite-unstash]");
  if (suiteUnstash) {
    if (suiteUnstash.disabled) return;
    const names = JSON.parse(suiteUnstash.dataset.suiteUnstash);
    const agents = state.agent !== "all" ? [state.agent] : undefined;
    toggleSkills("unstash", names, agents, suiteUnstash);
    return;
  }

  const updSuite = e.target.closest("[data-update-suite]");
  if (updSuite) {
    const names = JSON.parse(updSuite.dataset.updateSuite);
    const repo = updSuite.dataset.suiteRepo;
    const ver = updSuite.dataset.suiteVer;
    const notes = updSuite.dataset.suiteNotes || "";
    confirmAction({
      title: `确认升级整套「${repo}」至 ${ver}（${names.length} 个技能）？`,
      desc: "将统一拉取对应版本并同步到所有工具目录。",
      items: names,
      changelog: notes,
      note: "升级前自动保存每个技能的当前旧版快照，随时可回滚。",
      okText: `确认升级 (${names.length})`,
    }).then((ok) => { if (ok) runApplyUpdates(names, false); });
    return;
  }

  const switchChannel = (namesPayload, label, nextChannel, btnEl) => {
    const prevChannel = nextChannel === "main" ? "stable" : "main";
    const affectedNames = Array.isArray(namesPayload) ? namesPayload : [namesPayload];
    invalidateUpdatesFor(affectedNames);
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.textContent = "切换中...";
    }
    const body = Array.isArray(namesPayload)
      ? { names: namesPayload, channel: nextChannel }
      : { name: namesPayload, channel: nextChannel };
    const reqSeq = ++state.updateCheckSeq;
    api("/api/set-channel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
      .then((data) => {
        state.report = data.report;
        if (reqSeq === state.updateCheckSeq) {
          const list = data.updateResults || (data.updateResult ? [data.updateResult] : []);
          for (const r of list) {
            const idx = state.updates.findIndex((x) => x.name === r.name);
            if (idx >= 0) state.updates[idx] = r;
            else state.updates.push(r);
          }
        }
        renderAll();
        showToast(
          `已切换${label}为 ${nextChannel === "main" ? "main 主干" : "正式版 (Release)"}`,
          () => switchChannel(namesPayload, label, prevChannel, null)
        );
      })
      .catch((err) => {
        if (btnEl) btnEl.disabled = false;
        showToast(`切换失败：${err.message}`);
      });
  };

  const chSuite = e.target.closest("[data-switch-suite-channel]");
  if (chSuite) {
    const names = JSON.parse(chSuite.dataset.switchSuiteChannel);
    const repo = chSuite.dataset.suiteRepo;
    switchChannel(names, `套件「${repo}」`, chSuite.dataset.nextChannel, chSuite);
    return;
  }

  const chBtn = e.target.closest("[data-switch-channel]");
  if (chBtn) {
    const name = chBtn.dataset.switchChannel;
    switchChannel(name, `「${name}」`, chBtn.dataset.nextChannel, chBtn);
    return;
  }

  // Ignore clicks inside action wrappers or links so they don't accidentally open row detail or collapse suite
  if (e.target.closest(".skill-actions, .suite-head-right, a[href]")) {
    return;
  }

  // In-place DOM accordion toggle (preserves live CSS transitions + inert & aria-expanded semantics!)
  const suiteToggle = e.target.closest("[data-toggle-suite]");
  if (suiteToggle) {
    const key = suiteToggle.dataset.toggleSuite;
    const willExpand = !state.expandedSuites.has(key);
    if (willExpand) state.expandedSuites.add(key);
    else state.expandedSuites.delete(key);
    const groupEl = suiteToggle.closest(".suite-group");
    if (groupEl) {
      groupEl.classList.toggle("expanded", willExpand);
      const trigger = groupEl.querySelector(".suite-trigger");
      if (trigger) trigger.setAttribute("aria-expanded", String(willExpand));
      const collapse = groupEl.querySelector(":scope > .suite-collapse");
      if (collapse) {
        if (!willExpand && collapse.contains(document.activeElement)) {
          document.activeElement.blur();
        }
        collapse.inert = !willExpand;
        collapse.setAttribute("aria-hidden", String(!willExpand));
      }
    } else {
      renderSkillsList();
    }
    return;
  }

  const updSuiteToggle = e.target.closest("[data-toggle-update-suite]");
  if (updSuiteToggle) {
    const repo = updSuiteToggle.dataset.toggleUpdateSuite;
    const willExpand = !state.expandedUpdateSuites.has(repo);
    if (willExpand) state.expandedUpdateSuites.add(repo);
    else state.expandedUpdateSuites.delete(repo);
    const groupEl = updSuiteToggle.closest(".suite-group");
    if (groupEl) {
      groupEl.classList.toggle("expanded", willExpand);
      const trigger = groupEl.querySelector(".suite-trigger");
      if (trigger) trigger.setAttribute("aria-expanded", String(willExpand));
      const collapse = groupEl.querySelector(":scope > .suite-collapse");
      if (collapse) {
        if (!willExpand && collapse.contains(document.activeElement)) {
          document.activeElement.blur();
        }
        collapse.inert = !willExpand;
        collapse.setAttribute("aria-hidden", String(!willExpand));
      }
    } else {
      renderUpdatesView();
    }
    return;
  }

  const drawerTrigger = e.target.closest("[data-open-drawer]");
  if (drawerTrigger) {
    openDrawer(drawerTrigger.dataset.openDrawer);
  }
});

initPersistedAppearance();
loadScan().catch((err) => showToast(`加载失败：${err.message}`));
