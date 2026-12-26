/* ==========================================================================
   Skill Master — Arc v1 Web Workbench Client
   Zero external dependencies · All Phase 1-4 capabilities + 30d Heatmap
   ========================================================================== */

const AGENT_INFO = {
  agents: { label: "Antigravity", color: "#4f64e8" },
  claude: { label: "Claude Code", color: "#d97757" },
  codex: { label: "Codex", color: "#10a37f" },
  gemini: { label: "Gemini CLI", color: "#3b82f6" },
  cursor: { label: "Cursor", color: "#6366f1" },
  windsurf: { label: "Windsurf", color: "#06b6d4" },
  opencode: { label: "OpenCode", color: "#8b5cf6" },
  copilot: { label: "GitHub Copilot", color: "#6e40c9" },
  openclaw: { label: "OpenClaw", color: "#f97316" },
  cline: { label: "Cline", color: "#0ea5e9" },
  roo: { label: "Roo Code", color: "#ec4899" },
  kiro: { label: "Kiro", color: "#7c3aed" },
  dsh: { label: "DeepSeek Harness", color: "#4d6bfe" },
};

const SIGNAL_LABELS = {
  "skills-dir": "技能目录",
  "home-dir": "配置目录",
  "cli-bin": "命令行",
  "custom-config": "自定义配置",
};

function getAgentMeta(id) {
  const detected = state.report?.agents?.find((a) => a.id === id);
  if (detected) return { label: detected.label, color: detected.color };
  return AGENT_INFO[id] ?? { label: id, color: "#64748b" };
}

function getAgentSpaceTitle(id) {
  if (!id || id === "all") return "全部工具";
  return getAgentMeta(id).label;
}

function formatAgentTooltip(agent) {
  const sigs = (agent.signals || [])
    .map((s) => (s === "cli-bin" && agent.cliFound ? `CLI (${agent.cliFound})` : SIGNAL_LABELS[s] || s))
    .join(" · ");
  const header = sigs ? `已自动发现：${sigs}` : "技能目录";
  return `${header}\n${agent.skillsDir}`;
}

const OWNER_LABELS = {
  "npx-skills": "npx skills",
  "skills-manager": "Skills Manager",
  "local-dev-repo": "本地 Git 仓",
  "app-bundled": "软件自带",
  "git-clone": "Git Clone",
  "github-bound": "GitHub 关联",
  untracked: "未关联源",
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
  untracked: { label: "未关联源", cls: "pill" },
  "local-owned": { label: "本地自管", cls: "pill" },
  error: { label: "检查失败", cls: "pill danger" },
};

const DOCTOR_CAT_LABELS = {
  runtime: "运行问题",
  portability: "跨工具兼容",
  "silent-failure": "编码与格式",
  routing: "触发与篇幅",
};

const DOCTOR_CAT_HINTS = {
  runtime: "运行问题：路径失效、找不到命令等运行环境问题。",
  portability: "跨工具兼容：同一技能在不同 AI 工具目录中的差异。",
  "silent-failure": "编码与格式：BOM、SKILL.md 文件名大小写等可一键修复的格式问题。",
  routing: "触发与篇幅：自动触发方式、说明书过长影响匹配等问题。",
};

const VIEW_TITLES = {
  skills: null, // uses AGENT_TITLES[state.agent]
  stashed: "暂存柜",
  heatmap: "近 30 天调用统计",
  updates: "升级与回滚",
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
  installTargetAgent: null,
  sort: "active-first",
  groupMode: "suite",
  expandedSuites: new Set(),
  expandedUpdateSuites: new Set(),
  updatesSegment: "updates",
  updatesFilter: "available",
  updatesQuery: "",
  updatesSelected: new Set(),
  selectedDay: undefined, // undefined = auto-show latest active day; "" = user collapsed; "YYYY-MM-DD" = pinned day
  search: "",
  selected: new Set(),
  drawerSkill: null,
  lastUndo: null,
  theme: "mist",
  checkingUpdates: false,
  applyingUpdates: false,
  togglingSkills: false,
  hasFullUpdateCheck: false,
  updateCheckSeq: 0,
  updatesError: null,
  updatesCheckedAt: null,
  updateCacheNeedsRefresh: false,
  loadingTelemetry: false,
  telemetryError: null,
  cmdActiveIndex: 0,
  cmdItems: [],
};

const UPDATE_CACHE_TTL_MS = 10 * 60 * 1000;
const ROUTE_VIEWS = new Set(["skills", "stashed", "heatmap", "updates", "doctor", "install"]);
let lastHandledHash = "";

const UPDATES_UI_KEY = "sm-updates-ui-v1";
const UPDATES_FILTERS = new Set(["all", "available", "local-modified", "error", "untracked", "latest"]);
function loadUpdatesUI() {
  try {
    const raw = sessionStorage.getItem(UPDATES_UI_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved && UPDATES_FILTERS.has(saved.filter)) state.updatesFilter = saved.filter;
    if (saved && Array.isArray(saved.selected)) {
      state.updatesSelected = new Set(saved.selected.filter((n) => typeof n === "string"));
    }
  } catch {}
}
function saveUpdatesUI() {
  try {
    sessionStorage.setItem(
      UPDATES_UI_KEY,
      JSON.stringify({ filter: state.updatesFilter, selected: [...state.updatesSelected] })
    );
  } catch {}
}
loadUpdatesUI();

function safeDecodeURIComponent(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parseHashRoute(hash = typeof location !== "undefined" ? location.hash : "") {
  const raw = String(hash || "").replace(/^#\/?/, "");
  const parts = raw.split("/").map(safeDecodeURIComponent).filter(Boolean);
  const view = ROUTE_VIEWS.has(parts[0]) ? parts[0] : null;
  let agent;
  let updatesSegment;
  if (view === "skills" && parts[1] && /^[A-Za-z0-9_-]+$/.test(parts[1])) {
    agent = parts[1];
  }
  if (view === "updates") {
    updatesSegment = parts[1] === "snapshots" ? "snapshots" : "updates";
  }
  return { view, agent, updatesSegment };
}

function buildRouteHash() {
  if (state.view === "skills") {
    return state.agent && state.agent !== "all" ? `#/skills/${state.agent}` : "#/skills";
  }
  if (state.view === "updates") {
    return state.updatesSegment === "snapshots" ? "#/updates/snapshots" : "#/updates";
  }
  return `#/${state.view}`;
}

function syncRouteHash(mode = "replace") {
  const hash = buildRouteHash();
  try {
    if (typeof location !== "undefined" && location.hash === hash) {
      lastHandledHash = hash;
      return;
    }
    if (mode === "push") history.pushState(null, "", hash);
    else history.replaceState(null, "", hash);
    lastHandledHash = hash;
  } catch {}
}

// Restore the last visited view from the URL hash so a refresh keeps the user
// where they were (view + agent space + updates segment).
(function applyInitialHashRoute() {
  const route = parseHashRoute();
  if (route.view === "stashed") {
    state.view = "skills";
    state.filter = "stashed";
  } else if (route.view) {
    state.view = route.view;
  }
  if (route.agent) state.agent = route.agent;
  if (route.updatesSegment) state.updatesSegment = route.updatesSegment;
  lastHandledHash = typeof location !== "undefined" ? location.hash : "";
})();

const ICON_CHEVRON = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>`;
const ICON_CHECK_CIRCLE = `<span class="inline-status-icon" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="m9 12 2 2 4-4"/></svg></span>`;

const $ = (sel) => document.querySelector(sel);

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Only allow https links to known GitHub hosts for any server-supplied URL. */
function safeUrl(raw) {
  try {
    const u = new URL(String(raw ?? ""));
    if (u.protocol !== "https:") return "#";
    if (!["github.com", "api.github.com", "raw.githubusercontent.com"].includes(u.hostname)) return "#";
    return u.toString();
  } catch {
    return "#";
  }
}

/** Escape a filesystem path and insert <wbr> after separators so long paths wrap between segments. */
function breakablePathHtml(p) {
  return esc(p).replace(/([\\/_-])/g, "$1<wbr>");
}

const TELEMETRY_AGENT_IDS = new Set(["claude", "codex", "agents"]);

function isTelemetryAgent(agentId) {
  return TELEMETRY_AGENT_IDS.has(agentId);
}

function getScopedHits(sk, agentId = state.view === "skills" ? state.agent : "all") {
  if (agentId && agentId !== "all") {
    if (!isTelemetryAgent(agentId)) return undefined;
    if (typeof sk.hits30d !== "number") return undefined;
    return sk.hitsByAgent?.[agentId] ?? 0;
  }
  return typeof sk.hits30d === "number" ? sk.hits30d : undefined;
}

function isColdSkillInScope(sk, isScoped, agentId) {
  if (isScoped && agentId) {
    if (!isTelemetryAgent(agentId)) return false;
    if (typeof sk.hits30d !== "number") return false;
    return (sk.hitsByAgent?.[agentId] ?? 0) === 0;
  }
  return (sk.hits30d ?? 0) === 0;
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
      [$("#status-filters"), $("#group-mode-toggle"), $("#doctor-category-filters"), $("#updates-segment-tabs")],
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
  clearTimeout(showToast._timer);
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
  const duration = undoAction ? 10000 : 3400;
  showToast._duration = duration;
  const armTimer = () => {
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => hideToast(), showToast._duration || duration);
  };
  showToast._armTimer = armTimer;
  if (!el.dataset.pauseWired) {
    el.dataset.pauseWired = "1";
    const pause = () => clearTimeout(showToast._timer);
    const resume = () => {
      if (el.classList.contains("is-visible")) showToast._armTimer?.();
    };
    el.addEventListener("mouseenter", pause);
    el.addEventListener("focusin", pause);
    el.addEventListener("mouseleave", resume);
    el.addEventListener("focusout", resume);
  }
  armTimer();
}

async function api(url, opts = {}) {
  const { timeoutMs = 30000, allowOkFalse = false, ...fetchOpts } = opts || {};
  if (!fetchOpts.signal && typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    fetchOpts.signal = AbortSignal.timeout(timeoutMs);
  }
  let res;
  try {
    res = await fetch(url, fetchOpts);
  } catch (err) {
    if (err && (err.name === "TimeoutError" || err.name === "AbortError")) {
      throw new Error(`请求超时（${url}，${Math.round(timeoutMs / 1000)} 秒无响应），请稍后重试`);
    }
    throw err;
  }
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
    if (allowOkFalse && res.ok) return data;
    const err = new Error(data.error || `请求失败 (${res.status})`);
    err.data = data;
    err.status = res.status;
    throw err;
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
    if (dock) dock.inert = isBackgroundInertRequired() || state.selected.size === 0;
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
  if (dock) dock.inert = open || isBackgroundInertRequired() || state.selected.size === 0;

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
  const themeColorMeta = $("#meta-theme-color");
  if (themeColorMeta) {
    const pageBg = getComputedStyle(document.documentElement).getPropertyValue("--page-bg").trim();
    if (pageBg) themeColorMeta.setAttribute("content", pageBg);
  }
  document.querySelectorAll("#theme-dots .space-dot-btn").forEach((b) => {
    const isActive = b.dataset.theme === next;
    b.classList.toggle("active", isActive);
    b.setAttribute("aria-checked", String(isActive));
    b.tabIndex = isActive ? 0 : -1;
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
      // Preserve opt-in dark preferences from v1; migrate old auto-set light themes to calm silver default.
      // First-time users follow the OS color scheme (not persisted, so OS changes still apply next load).
      const legacyTheme = localStorage.getItem("sm.arc.theme");
      if (legacyTheme === "midnight" || legacyTheme === "ember") {
        setArcTheme(legacyTheme, true, false);
      } else if (legacyTheme) {
        setArcTheme("mist", false, false);
      } else {
        setArcTheme(window.matchMedia("(prefers-color-scheme: dark)").matches ? "midnight" : "mist", false, false);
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
    syncModalBackgroundInert();
    syncAllSlidingPills(true);
  });

  if (typeof ResizeObserver === "function") {
    const ro = new ResizeObserver(() => {
      syncAllSlidingPills(true);
      updateToastLift();
    });
    for (const el of [$("#arc-canvas"), $("#status-filters"), $("#group-mode-toggle"), $("#doctor-category-filters"), $("#updates-segment-tabs"), $("#batch-dock")]) {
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
let loadScanSeq = 0;

async function loadScan(opts = {}) {
  const seq = ++loadScanSeq;
  const scanUrl = opts.force ? "/api/scan?refresh=1" : "/api/scan";
  const [scanData, snapData, telData, updData] = await Promise.all([
    api(scanUrl),
    api("/api/snapshots").catch(() => ({ snapshots: [] })),
    api("/api/telemetry").catch(() => ({ summary: null })),
    api("/api/updates").catch(() => ({ results: [], checkedAt: null, needsRefresh: true })),
  ]);
  if (seq !== loadScanSeq) return; // stale response superseded by a newer scan
  const report = scanData.report ?? scanData;
  if (!report || !Array.isArray(report.skills) || !report.summary) {
    throw new Error("服务返回了不完整的扫描数据，请重启 sm ui 后重试");
  }
  state.report = report;
  state.snapshots = snapData.snapshots || [];
  state.telemetry = telData.summary || null;
  if (state.agent !== "all") {
    const knownAgents = new Set([
      ...(report.agents || []).map((a) => a.id),
      ...Object.keys(AGENT_INFO),
    ]);
    if (!knownAgents.has(state.agent)) state.agent = "all";
  }
  const cachedUpdates = Array.isArray(updData?.results) ? updData.results : [];
  // Only adopt the server cache when this scan has not already been superseded
  // by a fresher full check started in this session.
  if (!state.checkingUpdates) {
    state.updates = cachedUpdates;
    state.updatesCheckedAt = updData?.checkedAt || null;
    state.updateCacheNeedsRefresh = Boolean(updData?.needsRefresh);
    state.hasFullUpdateCheck = Boolean(
      cachedUpdates.length > 0 && !state.updateCacheNeedsRefresh && !isUpdateCacheStale()
    );
  }
  state.selected.clear();
  const chkAll = $("#check-all");
  if (chkAll) {
    chkAll.checked = false;
    chkAll.indeterminate = false;
  }
  renderAll();
  updateBatchDock();
  if (state.drawerSkill) {
    openDrawer(state.drawerSkill);
  }
}

function renderInitialLoadError(err) {
  const list = $("#skills-list");
  if (list) {
    list.removeAttribute("aria-busy");
    list.innerHTML = `
      <div class="empty-state">
        加载本机技能列表失败：${esc(err?.message ?? err)}
        <div style="margin-top:12px">
          <button type="button" class="btn btn-primary btn-sm" data-retry-scan="1">重试加载</button>
        </div>
      </div>
    `;
  }
  const meta = $("#list-meta");
  if (meta) meta.textContent = "加载失败";
}

function focusKeyForElement(el) {
  if (!el || !(el instanceof HTMLElement)) return null;
  const escAttr = (v) => String(v).replace(/["\\]/g, "\\$&");
  if (el.dataset.toggleSkill) {
    return el.dataset.toggleAgent
      ? `[data-toggle-skill="${escAttr(el.dataset.toggleSkill)}"][data-toggle-agent="${escAttr(el.dataset.toggleAgent)}"]`
      : `[data-toggle-skill="${escAttr(el.dataset.toggleSkill)}"]`;
  }
  if (el.dataset.openDrawer) return `button[data-open-drawer="${escAttr(el.dataset.openDrawer)}"]`;
  if (el.dataset.name) return `input[data-name="${escAttr(el.dataset.name)}"]`;
  if (el.dataset.doctorFix) return `[data-doctor-fix="${escAttr(el.dataset.doctorFix)}"]`;
  if (el.id) return `#${CSS.escape ? CSS.escape(el.id) : el.id}`;
  return null;
}

function restoreFocusByKey(key) {
  if (!key) return;
  try {
    const target = document.querySelector(key);
    if (target && typeof target.focus === "function") target.focus();
  } catch {
    // ignore invalid selector / detached node
  }
}

const ONBOARDING_KEY = "sm-onboarding-dismissed-v1";
function isOnboardingDismissed() {
  try {
    return localStorage.getItem(ONBOARDING_KEY) === "1";
  } catch {
    return false;
  }
}
function syncOnboardingCard() {
  const card = $("#onboarding-card");
  if (!card) return;
  const hasSkills = (state.report?.skills?.length ?? 0) > 0;
  const show =
    !isOnboardingDismissed() &&
    state.view === "skills" &&
    state.filter !== "stashed" &&
    hasSkills &&
    !state.search.trim();
  card.hidden = !show;
}

function renderAll() {
  if (!state.report) return;
  const focusKey = focusKeyForElement(document.activeElement);
  const partitions = [
    ["sidebar", renderSidebarAndHeader],
    ["suites", renderSidebarSuites],
    ["whisper", renderWhisperStrip],
    ["skills", renderSkillsList],
    ["heatmap", renderHeatmapView],
    ["updates", renderUpdatesView],
    ["doctor", renderDoctorView],
  ];
  activeScopeCache = null;
  renderAllScopeMemo = true;
  try {
  for (const [name, fn] of partitions) {
    try {
      fn();
    } catch (err) {
      console.error(`[render:${name}]`, err);
      if (name === "skills") {
        const list = $("#skills-list");
        if (list) {
          list.removeAttribute("aria-busy");
          list.innerHTML = `<div class="empty-state">列表渲染失败：${esc(err?.message ?? err)}<div style="margin-top:12px"><button type="button" class="btn btn-primary btn-sm" data-retry-scan="1">重试加载</button></div></div>`;
        }
      }
    }
  }
  } finally {
    renderAllScopeMemo = false;
    activeScopeCache = null;
  }
  // InnerHTML rebuilds destroy the focused node; restore it by stable data key.
  if (focusKey && (document.activeElement === document.body || !document.activeElement)) {
    restoreFocusByKey(focusKey);
  }
}

function updateCanvasTitle() {
  const custom = VIEW_TITLES[state.view];
  let nextTitle = custom ?? getAgentSpaceTitle(state.agent);
  // Non-skills views always show global data; say so when an agent is selected.
  if (custom && state.agent !== "all" && state.view !== "skills") {
    nextTitle = `${custom}（全部工具）`;
  }
  const mobileTitle = $("#mobile-page-title");
  if (mobileTitle) mobileTitle.textContent = nextTitle;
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

let activeScopeCache = null;
let renderAllScopeMemo = false;

function getSpaceScope() {
  if (activeScopeCache) return activeScopeCache;
  const computed = computeSpaceScope();
  if (renderAllScopeMemo) activeScopeCache = computed;
  return computed;
}

function computeSpaceScope() {
  const allSkills = state.report?.skills || [];
  const allDefects = state.report?.defects || [];
  const isScoped = state.view === "skills" && state.agent !== "all";
  const agentId = isScoped ? state.agent : null;
  const skills = isScoped
    ? allSkills.filter((sk) => sk.activeAgents.includes(agentId) || sk.stashedAgents.includes(agentId))
    : allSkills;
  const activeCount = isScoped
    ? skills.filter((sk) => sk.activeAgents.includes(agentId)).length
    : (state.report?.summary?.activeUnique ?? 0);
  const stashedCount = isScoped
    ? skills.filter((sk) => sk.stashedAgents.includes(agentId)).length
    : allSkills.filter((sk) => sk.stashedAgents.length > 0).length;
  const trackedCount = isScoped
    ? skills.filter(
        (sk) => sk.source.kind === "github" || sk.source.kind === "git" || sk.owner === "local-dev-repo"
      ).length
    : (state.report?.summary?.trackedSources ?? 0);
  const unboundCount = skills.filter(needsBinding).length;
  const coldActive = skills.filter((sk) => {
    const isOn = isScoped ? sk.activeAgents.includes(agentId) : sk.activeAgents.length > 0;
    return isOn && isColdSkillInScope(sk, isScoped, agentId);
  });
  const defects = isScoped ? allDefects.filter((d) => d.agent === agentId) : allDefects;
  const defectsHigh = defects.filter((d) => d.severity === "HIGH").length;
  const agentRecord = isScoped ? (state.report?.agents || []).find((a) => a.id === agentId) : null;
  return {
    isScoped,
    agentId,
    agentRecord,
    skills,
    totalCount: skills.length,
    activeCount,
    stashedCount,
    trackedCount,
    unboundCount,
    coldActive,
    defects,
    defectsHigh,
  };
}

function updateCanvasActions() {
  if (!state.report) return;
  const scope = getSpaceScope();
  const globalUnboundCount = state.report.skills.filter(needsBinding).length;
  const unboundCount = state.view === "skills" ? scope.unboundCount : globalUnboundCount;
  const availCount = state.updates.filter((u) => u.status === "update-available").length;
  const fixableDefects = getAutoFixableDefects();

  const discBtn = $("#btn-discover-batch");
  const hmBtn = $("#btn-heatmap-refresh-top");
  const fixAllBtn = $("#btn-doctor-fix-all-top");
  const updAllBtn = $("#btn-update-all-top");
  const chkBtn = $("#btn-check-updates");
  const refreshBtn = $("#btn-refresh");

  const v = state.view;
  const isEmptyAgentSpace = v === "skills" && scope.isScoped && scope.totalCount === 0;

  discBtn.hidden = !(unboundCount > 0 && (v === "skills" || v === "updates"));
  discBtn.textContent = `查找仓库 (${unboundCount})`;

  hmBtn.hidden = v !== "heatmap";
  if (!state.loadingTelemetry) {
    hmBtn.disabled = false;
    hmBtn.textContent = "刷新 30 天日志";
  }

  fixAllBtn.hidden = !(v === "doctor" && fixableDefects.length > 0);
  fixAllBtn.textContent = `一键修复全部 (${fixableDefects.length})`;

  const selCount = state.updatesSelected.size;
  updAllBtn.hidden = !(v === "updates" && state.updatesSegment !== "snapshots" && selCount > 0);
  updAllBtn.textContent = `升级已选 (${selCount})`;

  chkBtn.hidden = !(v === "updates" || (v === "skills" && !isEmptyAgentSpace));
  chkBtn.className = v === "updates" && availCount === 0 ? "pill-btn primary" : "pill-btn";

  const installBtn = $("#btn-open-install");
  if (installBtn) {
    installBtn.hidden = !(v === "skills" || v === "install");
    installBtn.textContent = v === "install" ? "← 返回技能库" : "＋ 添加技能";
  }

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

function renderDetectedAgentSpaces() {
  const grid = $("#fav-agents");
  const extraEl = $("#extra-agents-list");
  if (!grid || !extraEl) return;

  const allAgents = state.report?.agents || [];
  const visible = allAgents.filter((a) => a.detected || a.id === state.agent);

  // Put active-skill agents first (preserving provider priority), then detected 0-skill agents
  const ordered = [...visible].sort((a, b) => {
    const aHas = a.activeCount + a.stashedCount > 0 ? 1 : 0;
    const bHas = b.activeCount + b.stashedCount > 0 ? 1 : 0;
    if (aHas !== bHas) return bHas - aHas;
    return 0;
  });

  const primary = ordered.slice(0, 3);
  const extra = ordered.slice(3);
  const activeUnique = state.report?.summary?.activeUnique ?? 0;

  const showSpaceActive = state.view === "skills";
  grid.innerHTML =
    `
      <button type="button" class="fav-tile ${showSpaceActive && state.agent === "all" ? "active" : ""}" data-agent="all" aria-pressed="${showSpaceActive && state.agent === "all"}" title="查看所有已发现工具中的技能">
        <div class="fav-top">
          <span class="fav-mark" data-mark="all" aria-hidden="true">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>
          </span>
          <span class="fav-cnt" id="side-agent-all">${activeUnique}</span>
        </div>
        <span class="fav-name">全部工具</span>
      </button>
    ` +
    primary
      .map(
        (a) => `
          <button type="button" class="fav-tile ${showSpaceActive && state.agent === a.id ? "active" : ""}" data-agent="${esc(a.id)}" aria-pressed="${showSpaceActive && state.agent === a.id}" title="${esc(formatAgentTooltip(a))}">
            <div class="fav-top">
              <span class="fav-mark" aria-hidden="true"><i class="fav-dot" style="background:${esc(a.color)}"></i></span>
              <span class="fav-cnt">${a.activeCount}</span>
            </div>
            <span class="fav-name">${esc(a.label)}</span>
          </button>
        `
      )
      .join("");

  if (extra.length === 0) {
    extraEl.hidden = true;
    extraEl.innerHTML = "";
  } else {
    extraEl.hidden = false;
    extraEl.innerHTML = extra
      .map(
        (a) => `
          <button type="button" class="extra-agent-btn ${showSpaceActive && state.agent === a.id ? "active" : ""}" data-agent="${esc(a.id)}" aria-pressed="${showSpaceActive && state.agent === a.id}" title="${esc(formatAgentTooltip(a))}">
            <span class="extra-agent-dot" style="background:${esc(a.color)}" aria-hidden="true"></span>
            <span style="flex:1;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(a.label)}</span>
            <span class="fav-cnt">${a.activeCount}</span>
          </button>
        `
      )
      .join("");
  }
}

const SKILLS_FILTER_LABELS = {
  all: "全部",
  active: "已启用",
  stashed: "已暂存",
  cold: "未用",
  auto: "自动触发",
  "slash-only": "仅 /命令",
  untracked: "未关联仓库",
};
const PRIMARY_SKILLS_FILTERS = new Set(["all", "active", "stashed", "cold"]);

function applySkillsFilterUI() {
  const mainActive = PRIMARY_SKILLS_FILTERS.has(state.filter);
  document.querySelectorAll("#status-filters .arc-tab").forEach((b) => {
    const on = b.dataset.filter === state.filter;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", String(on));
  });
  document.querySelectorAll("#more-filters .arc-tab").forEach((b) => {
    const on = b.dataset.filter === state.filter;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", String(on));
  });
  document.querySelectorAll("#group-mode-toggle .arc-tab").forEach((b) => {
    const on = b.dataset.groupMode === state.groupMode;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", String(on));
  });
  const badge = $("#view-menu-badge");
  if (badge) {
    badge.hidden = mainActive;
    badge.textContent = mainActive ? "" : (SKILLS_FILTER_LABELS[state.filter] ?? "");
  }
  syncSlidingPill($("#status-filters"));
}

function renderHeaderMetaAndFilters() {
  if (!state.report) return;
  const scope = getSpaceScope();

  setCounterText($("#meta-active"), scope.activeCount);
  setCounterText($("#meta-stashed"), scope.stashedCount);
  $("#meta-goto-stashed").style.color = scope.stashedCount > 0 ? "var(--accent-text, var(--accent))" : "var(--muted)";
  setCounterText(
    $("#meta-tracked"),
    scope.totalCount > 0 ? `${scope.trackedCount}/${scope.totalCount}` : "0"
  );

  const scopedDefectCount = scope.defects.length;
  const metaHealth = $("#meta-health");
  metaHealth.textContent =
    scope.defectsHigh > 0
      ? `${scope.defectsHigh} 高危`
      : scopedDefectCount > 0
        ? `${scopedDefectCount} 项提示`
        : "全健康";
  metaHealth.style.color =
    scope.defectsHigh > 0 ? "var(--danger)" : scopedDefectCount > 0 ? "var(--warn)" : "var(--ok)";

  const stashTab = document.querySelector('#status-filters .arc-tab[data-filter="stashed"]');
  if (stashTab) {
    stashTab.hidden = false;
    stashTab.textContent = scope.stashedCount > 0 ? `已暂存 (${scope.stashedCount})` : "已暂存";
  }

  const untrackedTab = document.querySelector('#more-filters .arc-tab[data-filter="untracked"]');
  if (untrackedTab) {
    untrackedTab.hidden = scope.unboundCount === 0 && state.filter !== "untracked";
    untrackedTab.textContent = scope.unboundCount > 0 ? `未关联仓库 (${scope.unboundCount})` : "未关联仓库";
  }

  const hasTelemetry = Boolean(state.report.telemetryUpdatedAt);
  const coldTab = document.querySelector('#status-filters .arc-tab[data-filter="cold"]');
  if (coldTab) {
    coldTab.hidden = (!hasTelemetry || scope.coldActive.length === 0) && state.filter !== "cold";
    coldTab.textContent = `未用 (${scope.coldActive.length})`;
  }

  // Expose selected state to assistive tech (visual .active alone is not enough)
  applySkillsFilterUI();
  document.querySelectorAll("#doctor-category-filters .arc-tab").forEach((b) => {
    b.setAttribute("aria-pressed", String(b.dataset.docCat === state.doctorCategory));
  });

  updateCanvasTitle();
  updateCanvasActions();
  syncAllSlidingPills();
}

function renderSidebarAndHeader() {
  const s = state.report.summary;
  setCounterText($("#nav-count-skills"), s.totalUnique);
  renderDetectedAgentSpaces();

  const globalDefectsCount = s.defectsHigh + s.defectsMedium + s.defectsLow;

  const availCount = state.updates.filter((u) => u.status === "update-available").length;
  const updNav = $("#nav-count-updates");
  const updDot = $("#nav-dot-updates");
  setCounterText(updNav, availCount);
  updNav.hidden = availCount === 0;
  updDot.hidden = availCount === 0;

  const defNav = $("#nav-count-defects");
  setCounterText(defNav, globalDefectsCount);
  defNav.hidden = globalDefectsCount === 0;

  const hasTelemetry = Boolean(state.report.telemetryUpdatedAt);
  const hmNav = $("#nav-count-heatmap");
  if (hmNav) {
    const totalHits = state.telemetry?.totalHits ?? 0;
    hmNav.hidden = !hasTelemetry || totalHits === 0;
    setCounterText(hmNav, totalHits);
  }

  renderHeaderMetaAndFilters();
}

function getSuiteKey(sk) {
  if (sk.source?.repo) return `repo:${sk.source.repo}`;
  if (sk.owner === "local-dev-repo" && sk.source?.url) {
    const m = sk.source.url.match(/[\\/]Dev[\\/][^\\/]+[\\/]([^\\/]+)/i);
    if (m) return `local:${m[1]}`;
    const normalized = String(sk.source.url).replace(/\\/g, "/").replace(/\/+$/g, "");
    const skillsIdx = normalized.toLowerCase().lastIndexOf("/skills/");
    if (skillsIdx > 0) {
      const before = normalized.slice(0, skillsIdx);
      const rootSeg = before.split("/").filter(Boolean).pop();
      if (rootSeg) return `local:${rootSeg}`;
    }
    const segs = normalized.split("/").filter(Boolean);
    if (segs.length >= 2) return `local:${segs[segs.length - 2]}`;
    if (segs.length === 1) return `local:${segs[0]}`;
  }
  return null;
}

function getSuiteDisplayName(key) {
  if (key.startsWith("repo:")) return key.slice(5);
  if (key.startsWith("local:")) return `${key.slice(6)}（本地仓）`;
  return key;
}

function renderSidebarSuites() {
  if (!state.report) return;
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
  state.updateCacheNeedsRefresh = true;
}

function isUpdateCacheStale() {
  if (!state.updatesCheckedAt) return true;
  const t = Date.parse(state.updatesCheckedAt);
  return !Number.isFinite(t) || Date.now() - t > UPDATE_CACHE_TTL_MS;
}

function shouldAutoRefreshUpdates() {
  return state.updateCacheNeedsRefresh || isUpdateCacheStale() || !state.hasFullUpdateCheck;
}

function formatUpdatesCheckedAt() {
  if (!state.updatesCheckedAt) return "";
  const t = Date.parse(state.updatesCheckedAt);
  if (!Number.isFinite(t)) return "";
  const d = new Date(t);
  const hhmm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const mins = Math.max(0, Math.floor((Date.now() - t) / 60000));
  return mins < 1 ? `上次检查 ${hhmm}（刚刚）` : `上次检查 ${hhmm}（${mins} 分钟前）`;
}

function renderUpdatesCheckedMeta() {
  const el = $("#updates-checked-meta");
  if (!el) return;
  const label = formatUpdatesCheckedAt();
  const checkingSuffix = state.checkingUpdates && state.updates.length > 0 ? " · 后台检查中…" : "";
  el.textContent = label ? `${label}${checkingSuffix}` : checkingSuffix ? "后台检查中…" : "";
  el.hidden = !el.textContent;
}

function renderWhisperStrip() {
  if (!state.report) return;
  const strip = $("#whisper-strip");
  const textEl = $("#whisper-text");
  const actBtn = $("#whisper-action");

  if (state.view === "stashed" || (state.view === "skills" && state.filter === "stashed")) {
    strip.hidden = true;
    return;
  }

  let avail = state.updates.filter((u) => u.status === "update-available");
  if (state.view === "skills" && state.agent !== "all") {
    const scopeNames = new Set(
      (state.report.skills || [])
        .filter(
          (sk) =>
            sk.activeAgents.includes(state.agent) || sk.stashedAgents.includes(state.agent)
        )
        .map((sk) => sk.name)
    );
    avail = avail.filter((u) => scopeNames.has(u.name));
  }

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
  if (!state.report) return [];
  const q = state.search.trim().toLowerCase();
  const effectiveAgent = state.agent;
  const effectiveFilter = state.filter;

  const list = state.report.skills.filter((sk) => {
    if (effectiveAgent !== "all") {
      if (!sk.activeAgents.includes(effectiveAgent) && !sk.stashedAgents.includes(effectiveAgent)) {
        return false;
      }
    }
    const isActiveInScope =
      effectiveAgent === "all" ? sk.activeAgents.length > 0 : sk.activeAgents.includes(effectiveAgent);
    const isStashedInScope =
      effectiveAgent === "all" ? sk.stashedAgents.length > 0 : sk.stashedAgents.includes(effectiveAgent);

    if (effectiveFilter === "active" && !isActiveInScope) return false;
    if (effectiveFilter === "stashed" && !isStashedInScope) return false;
    if (effectiveFilter === "auto" && (sk.visibility !== "auto" || !isActiveInScope)) return false;
    if (effectiveFilter === "slash-only" && (sk.visibility !== "slash-only" || !isActiveInScope)) return false;
    if (
      effectiveFilter === "cold" &&
      (!isActiveInScope ||
        !isColdSkillInScope(sk, effectiveAgent !== "all", effectiveAgent))
    ) {
      return false;
    }
    if (effectiveFilter === "untracked" && !needsBinding(sk)) return false;

    if (q) {
      const hay = `${sk.name} ${sk.description} ${OWNER_LABELS[sk.owner] ?? ""} ${sk.source.repo ?? ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (state.sort === "active-first") {
    list.sort((a, b) => {
      const aOn = effectiveAgent === "all" ? a.activeAgents.length > 0 : a.activeAgents.includes(effectiveAgent);
      const bOn = effectiveAgent === "all" ? b.activeAgents.length > 0 : b.activeAgents.includes(effectiveAgent);
      return (bOn ? 1 : 0) - (aOn ? 1 : 0) || a.name.localeCompare(b.name);
    });
  } else if (state.sort === "stashed-first") {
    list.sort((a, b) => {
      const aSt = effectiveAgent === "all" ? a.stashedAgents.length > 0 : a.stashedAgents.includes(effectiveAgent);
      const bSt = effectiveAgent === "all" ? b.stashedAgents.length > 0 : b.stashedAgents.includes(effectiveAgent);
      return (bSt ? 1 : 0) - (aSt ? 1 : 0) || a.name.localeCompare(b.name);
    });
  } else if (state.sort === "hits-desc") {
    list.sort((a, b) => {
      const ah = getScopedHits(a, effectiveAgent);
      const bh = getScopedHits(b, effectiveAgent);
      return (bh ?? -1) - (ah ?? -1) || a.name.localeCompare(b.name);
    });
  } else if (state.sort === "hits-asc") {
    list.sort((a, b) => {
      const ah = getScopedHits(a, effectiveAgent);
      const bh = getScopedHits(b, effectiveAgent);
      return (ah ?? 999999) - (bh ?? 999999) || a.name.localeCompare(b.name);
    });
  } else {
    list.sort((a, b) => a.name.localeCompare(b.name));
  }
  return list;
}

function isBackgroundInertRequired() {
  const peekOpen = Boolean($("#peek-modal")?.classList.contains("open"));
  const cmdOpen = Boolean($("#cmd-modal")?.classList.contains("open"));
  return cmdOpen || (peekOpen && !isWideInspectorLayout());
}

function syncModalBackgroundInert() {
  const inert = isBackgroundInertRequired();
  const peek = $("#peek-modal");
  if (peek && peek.classList.contains("open")) {
    peek.inert = Boolean($("#cmd-modal")?.classList.contains("open"));
  }
  const shell = $("#arc-shell");
  if (shell) shell.inert = inert;
  const dock = $("#batch-dock");
  if (dock) {
    if (inert) dock.inert = true;
    else updateBatchDock();
  }
}

function updateBatchDock() {
  const dock = $("#batch-dock");
  const n = state.selected.size;
  const visible = n > 0;
  if (!visible && dock.contains(document.activeElement)) {
    document.activeElement.blur();
  }
  dock.inert = !visible || isBackgroundInertRequired();
  dock.classList.toggle("is-visible", visible);
  dock.setAttribute("aria-hidden", String(!visible));
  if (visible) {
    setCounterText($("#batch-count"), `已选中 ${n} 个技能`);
  }
  updateToastLift();
}

function renderSingleSkillRow(sk) {
  const selected = state.selected.has(sk.name);
  const inspecting = state.drawerSkill === sk.name;
  const isChecked = selected ? "checked" : "";
  const isOn =
    state.agent === "all" ? sk.activeAgents.length > 0 : sk.activeAgents.includes(state.agent);

  const capBadge = sk.hasScripts
    ? `<span class="pill warn" title="包含 ${sk.scriptFiles.length} 个可执行脚本，运行时会使用当前工具的终端权限">含脚本·${sk.scriptFiles.length}<span class="sr-only">，包含可执行脚本，运行时会使用当前工具的终端权限</span></span>`
    : "";

  const upd = getUpdateFor(sk.name);
  const updBadge =
    upd?.status === "update-available"
      ? `<span class="pill update-ready" data-tip="上游有新版本，可在「升级与回滚」中查看变更并升级">${esc(upd.remoteVersion || "有新版")}</span>`
      : "";

  const scopedDefects =
    state.agent !== "all"
      ? sk.defects.filter((d) => d.agent === state.agent)
      : sk.defects;
  const defectBadge =
    scopedDefects.length > 0
      ? `<span class="pill ${scopedDefects.some((d) => d.severity === "HIGH") ? "danger" : "warn"}" data-tip="健康体检发现 ${scopedDefects.length} 项提示，点击技能查看详情">体检·${scopedDefects.length}</span>`
      : "";

  const switchScopeLabel = state.agent === "all" ? "全部工具" : getAgentMeta(state.agent).label;
  const switchMultiCopy = state.agent === "all" && sk.activeAgents.length + sk.stashedAgents.length > 1;

  return `
    <div class="arc-row ${isOn ? "" : "is-paused"} ${selected ? "is-selected" : ""} ${inspecting ? "is-inspecting" : ""}" data-open-drawer="${esc(sk.name)}">
      <input type="checkbox" class="row-check" data-name="${esc(sk.name)}" ${isChecked} aria-label="选择技能 ${esc(sk.name)}" />
      <div class="row-main">
        <div class="row-top">
          <button type="button" class="row-name" data-open-drawer="${esc(sk.name)}" aria-haspopup="dialog" aria-label="查看技能 ${esc(sk.name)} 详情">${esc(sk.name)}</button>
          ${updBadge}
          ${defectBadge}
          ${capBadge}
        </div>
        <div class="row-desc" title="${esc(sk.description || "")}">${esc(sk.description || "暂无简介，点击查看技能详情")}</div>
      </div>
      <div class="skill-actions">
        ${!isOn ? `<span class="row-status-tag">已暂存</span>` : ""}
        <button type="button" class="arc-switch" role="switch" aria-checked="${isOn}" aria-label="在${esc(switchScopeLabel)}中启用 ${esc(sk.name)}" data-toggle-skill="${esc(sk.name)}" data-currently-on="${isOn}" title="${isOn ? `点击暂存（不删文件，随时恢复）${switchMultiCopy ? "，作用于全部工具副本" : ""}` : "点击恢复启用"}"></button>
      </div>
    </div>
  `;
}

function syncCheckAllState(rows = getFilteredSkills()) {
  const chkAll = $("#check-all");
  if (!chkAll) return;
  const selectedVisible = rows.reduce((n, r) => n + (state.selected.has(r.name) ? 1 : 0), 0);
  chkAll.checked = rows.length > 0 && selectedVisible === rows.length;
  chkAll.indeterminate = selectedVisible > 0 && selectedVisible < rows.length;
}

function syncSelectionToVisible(rows = getFilteredSkills()) {
  const visible = new Set(rows.map((r) => r.name));
  let pruned = 0;
  for (const name of Array.from(state.selected)) {
    if (!visible.has(name)) {
      state.selected.delete(name);
      pruned++;
    }
  }
  syncCheckAllState(rows);
  updateBatchDock();
  if (pruned > 0) showToast(`已清除 ${pruned} 项不在当前筛选中的选择`);
}

function renderSkillsList() {
  if (!state.report) return;
  const scope = getSpaceScope();
  const rows = getFilteredSkills();
  syncSelectionToVisible(rows);
  const container = $("#skills-list");
  container.removeAttribute("aria-busy");
  syncOnboardingCard();
  const isStashedFilter = state.filter === "stashed";
  const isEmptyAgentSpace = scope.isScoped && scope.totalCount === 0;

  $("#skills-subbar").hidden = isEmptyAgentSpace;
  const listHeaderEl = $("#view-skills .list-header");
  if (listHeaderEl) listHeaderEl.hidden = isEmptyAgentSpace;
  $("#stashed-intro").hidden = !isStashedFilter;
  const skillsLead = $("#skills-lead");
  if (skillsLead) skillsLead.hidden = isStashedFilter;
  $("#list-meta").textContent = `共 ${rows.length} 个技能 · 点击行查看详情`;

  const scopedStashedNames = scope.skills
    .filter((s) => (scope.isScoped ? s.stashedAgents.includes(scope.agentId) : s.stashedAgents.length > 0))
    .map((s) => s.name);
  $("#btn-restore-all-stashed").hidden = !(isStashedFilter && scopedStashedNames.length > 0);

  const coldActiveNames = scope.coldActive.map((s) => s.name);
  const stashColdBtn = $("#btn-stash-all-cold");
  stashColdBtn.hidden = !(
    state.report.telemetryUpdatedAt &&
    state.filter === "cold" &&
    coldActiveNames.length > 0
  );
  stashColdBtn.textContent = `一键暂存全部未用 (${coldActiveNames.length})`;

  if (rows.length === 0) {
    if (!isStashedFilter && state.report.summary.totalUnique === 0 && !state.search.trim()) {
      container.innerHTML = `
        <div class="empty-state empty-state-install">
          <p class="empty-state-title">还没发现任何技能 — 从添加第一个开始</p>
          <p class="empty-state-sub">Skill Master 会自动扫描本机各 AI 工具的技能目录（见左侧工具列表），并把停用的技能暂存起来统一管理（不删文件）。当前所有目录都是空的，可以先搜索安装一个，或点「重新扫描」刷新。</p>
          <div style="margin-top:14px;display:flex;gap:8px;flex-wrap:wrap;justify-content:center">
            <button type="button" class="btn btn-primary btn-sm" data-install-for-agent="agents">安装技能</button>
            <button type="button" class="btn btn-secondary btn-sm" data-retry-scan="1">重新扫描</button>
          </div>
        </div>
      `;
    } else if (isEmptyAgentSpace) {
      const meta = getAgentMeta(scope.agentId);
      const rec = scope.agentRecord;
      const sigs = (rec?.signals || [])
        .map((s) => (s === "cli-bin" && rec?.cliFound ? `CLI: ${rec.cliFound}` : SIGNAL_LABELS[s] || s))
        .join(" · ");
      const dirNote = rec?.skillsDir ? `，技能目录：<code>${esc(rec.skillsDir)}</code>` : "";
      container.innerHTML = `
        <div class="empty-state empty-state-install">
          <p class="empty-state-title">${esc(meta.label)} 里目前还没有技能</p>
          <p class="empty-state-sub">已自动发现本机安装${sigs ? `（${esc(sigs)}）` : ""}${dirNote}</p>
          <div style="margin-top:14px;display:flex;gap:8px;flex-wrap:wrap;justify-content:center">
            <button type="button" class="btn btn-primary btn-sm" data-install-for-agent="${esc(scope.agentId)}">安装技能到 ${esc(meta.label)}</button>
            <button type="button" class="btn btn-secondary btn-sm" data-goto-all-spaces="1">查看全部工具</button>
          </div>
        </div>
      `;
    } else if (isStashedFilter && !state.search.trim()) {
      container.innerHTML = `<div class="empty-state">当前没有已暂存的技能。关闭技能开关即可把它暂存到这里，文件不会删除，随时可以恢复。</div>`;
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
    .map(({ key, items }, suiteIdx) => {
      const expanded = state.expandedSuites.has(key);
      const onCount = items.filter((sk) =>
        state.agent === "all" ? sk.activeAgents.length > 0 : sk.activeAgents.includes(state.agent)
      ).length;
      const offCount = items.length - onCount;
      const updCount = items.filter((sk) => getUpdateFor(sk.name)?.status === "update-available").length;
      const panelId = `suite-panel-skills-${suiteIdx}`;
      const suiteSummaryText = `${onCount}/${items.length} 已启用`;
      return `
        <div class="suite-group ${expanded ? "expanded" : ""}">
          <div class="suite-header" data-toggle-suite="${esc(key)}">
            <button type="button" class="suite-head-left suite-trigger" data-toggle-suite="${esc(key)}" aria-expanded="${expanded}" aria-controls="${esc(panelId)}">
              <span class="suite-chevron" aria-hidden="true">${ICON_CHEVRON}</span>
              <div>
                <div class="suite-title">
                  <span>${esc(getSuiteDisplayName(key))}</span>
                  <span class="suite-meta-text">${suiteSummaryText}</span>
                  ${updCount > 0 ? `<span class="pill update-ready">${updCount} 可升级</span>` : ""}
                </div>
              </div>
            </button>
            <div class="suite-head-right">
              ${onCount > 0 ? `<button type="button" class="btn btn-warn btn-sm" data-suite-stash="1" data-suite-key="${esc(key)}" data-suite-label="${esc(getSuiteDisplayName(key))}">暂存整套</button>` : ""}
              ${offCount > 0 ? `<button type="button" class="btn btn-ok btn-sm" data-suite-unstash="1" data-suite-key="${esc(key)}" data-suite-label="${esc(getSuiteDisplayName(key))}">恢复整套</button>` : ""}
            </div>
          </div>
          <div class="suite-collapse" id="${esc(panelId)}" aria-hidden="${!expanded}" ${expanded ? "" : "inert"}>
            <div class="suite-body">
              ${items.map((sk) => renderSingleSkillRow(sk)).join("")}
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
  if (!state.report) return;
  if ($("#view-heatmap")?.hidden) return;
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

  const hasHits = Boolean(tel && typeof tel.totalHits === "number" && tel.totalHits > 0);
  if (!tel || !Array.isArray(tel.daily) || tel.daily.length === 0 || !hasHits) {
    emptyEl.hidden = false;
    dashEl.hidden = true;
    emptyEl.innerHTML = state.telemetryError
      ? `扫描近 30 天本机会话日志失败：${esc(state.telemetryError)}<div style="margin-top:12px"><button type="button" class="btn btn-primary btn-sm" data-retry-telemetry="1">重试扫描</button></div>`
      : (state.report?.skills?.length ?? 0) === 0
        ? "近 30 天还没有技能调用记录 — 先在「安装技能」添加或到技能库启用技能，使用后这里会自动统计。"
        : "近 30 天还没有技能调用记录 — 正常使用 AI 工具后，这里会自动统计。";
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
  setCounterText($("#hm-util-rate"), activeSkills.length > 0 ? `${utilPct}%` : "—");
  $("#hm-util-sub").textContent =
    activeSkills.length > 0 ? `${usedActive.length} / ${activeSkills.length} 个已启用技能有调用` : "暂无已启用技能";
  setCounterText($("#hm-cold-count"), coldActive.length);

  // Agent share stacked bar
  const agentOrder = ["claude", "codex", "agents"].map((id) => ({
    id,
    label: getAgentMeta(id).label,
    color: getAgentMeta(id).color,
  }));
  const byAgent = tel.byAgentTotal || {};
  const grandTotal = Math.max(1, tel.totalHits || 0);
  $("#hm-agent-bar").innerHTML = agentOrder
    .map((a) => {
      const n = byAgent[a.id] ?? 0;
      const pct = (n / grandTotal) * 100;
      return pct > 0 ? `<div class="agent-share-seg" aria-hidden="true" style="width:${pct.toFixed(1)}%;background:${esc(a.color)}" title="${esc(a.label)}: ${n} 次"></div>` : "";
    })
    .join("");
  $("#hm-agent-legend").textContent = agentOrder
    .map((a) => {
      const n = byAgent[a.id] ?? 0;
      const pct = grandTotal > 0 ? Math.round((n / grandTotal) * 100) : 0;
      return `${a.label} ${n} (${pct}%)`;
    })
    .join(" · ");
  document.querySelectorAll("[data-agent-dot]").forEach((dot) => {
    const meta = getAgentMeta(dot.dataset.agentDot);
    if (meta?.color) dot.style.background = meta.color;
  });
  // 30-day calendar heatmap cells
  const daily = tel.daily;
  {
    const peak = daily.reduce((best, d) => (!best || d.total > best.total ? d : best), null);
    const totalCalls = daily.reduce((sum, d) => sum + d.total, 0);
    const range = daily.length ? `${daily[0].date} 至 ${daily[daily.length - 1].date}` : "";
    const gridEl = $("#hm-calendar-grid");
    if (gridEl) {
      gridEl.setAttribute(
        "aria-label",
        `近 30 天每日调用次数，${range}，共 ${totalCalls} 次${peak ? `，峰值 ${peak.date} ${peak.total} 次` : ""}`
      );
    }
  }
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
        <button type="button" class="hm-day-cell lvl-${lvl} ${selCls}" data-hm-day="${esc(d.date)}" title="${esc(title)}" aria-label="${esc(title)}">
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
            <button type="button" class="hm-bar-name" data-open-drawer="${esc(sk.name)}" aria-haspopup="dialog" aria-label="查看技能 ${esc(sk.name)} 详情（Claude ${c} 次、Codex ${x} 次、Antigravity ${a} 次）">${esc(sk.name)}</button>
            <div class="hm-bar-track" aria-hidden="true">
              ${wC > 0 ? `<div class="hm-bar-seg" style="width:${wC.toFixed(1)}%;background:${esc(getAgentMeta("claude").color)}"></div>` : ""}
              ${wX > 0 ? `<div class="hm-bar-seg" style="width:${wX.toFixed(1)}%;background:${esc(getAgentMeta("codex").color)}"></div>` : ""}
              ${wA > 0 ? `<div class="hm-bar-seg" style="width:${wA.toFixed(1)}%;background:${esc(getAgentMeta("agents").color)}"></div>` : ""}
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
  const coldViewBtn = $("#btn-hm-view-cold");
  if (coldViewBtn) coldViewBtn.hidden = coldActive.length === 0;
  const coldEl = $("#hm-cold-list");
  if (coldActive.length === 0) {
    coldEl.innerHTML = `<div class="list-meta">${
      activeSkills.length === 0
        ? "当前没有已启用的技能，先在技能库启用或安装技能。"
        : "所有已启用技能在近 30 天内都有实际使用，没有吃灰项。"
    }</div>`;
  } else {
    coldEl.innerHTML = coldActive
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(
        (sk) => `
          <div class="hm-cold-chip">
            <button type="button" class="cold-name" data-open-drawer="${esc(sk.name)}" aria-haspopup="dialog" aria-label="查看技能 ${esc(sk.name)} 详情">${esc(sk.name)}</button>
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
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).replace("T", " ").slice(0, 19);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function renderSingleUpdateCard(u) {
  const meta = UPDATE_LABELS[u.status] ?? { label: u.status, cls: "pill" };
  const srcText = u.source.repo
    ? `${u.source.repo}${u.source.subpath ? " / " + u.source.subpath : ""}`
    : OWNER_LABELS[u.owner] ?? u.owner;

  const trackLabel =
    u.trackUsed === "release"
      ? `<span data-tip="更新渠道：优先跟随正式 Release，没有 Release 时追踪 main 分支">渠道 Release 正式版</span>`
      : u.trackUsed === "main"
        ? `<span data-tip="更新渠道：优先跟随正式 Release，没有 Release 时追踪 main 分支">渠道 main 分支</span>`
        : "";

  const verBadge = u.remoteVersion
    ? `<span class="pill" style="font-family:var(--font-mono)">${esc(u.localVersion ? `${u.localVersion} → ${u.remoteVersion}` : u.remoteVersion)}</span>`
    : u.remoteSha && u.status === "update-available"
      ? `<span class="pill" style="font-family:var(--font-mono)">${esc(u.localSha ?? "local")} → ${esc(u.remoteSha)}</span>`
      : "";

  const copiesLabel =
    u.copiesCount && u.copiesCount > 1
      ? `<span data-tip="同一个技能在多个 AI 工具目录里的副本数量，升级时会一起同步">同步 ${u.copiesCount} 副本</span>`
      : "";

  const staleLabel =
    u.isStale && typeof u.staleDays === "number"
      ? `<span class="sub-warn">上游 ${u.staleDays} 天未更新，可评估是否暂存</span>`
      : "";

  let sub = "";
  if (u.status === "update-available") {
    const relLink = u.releaseUrl
      ? ` · <a href="${esc(safeUrl(u.releaseUrl))}" target="_blank" rel="noreferrer" class="btn-link">Release 详情 ↗</a>`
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

  // Secondary facts ride the sub line as plain text; title keeps only status + version pills.
  const subBits = [trackLabel, copiesLabel, staleLabel].filter(Boolean);
  if (subBits.length) sub += ` · ${subBits.join(" · ")}`;

  let actionBtn = "";
  if (u.status === "update-available") {
    actionBtn = `
      <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;align-items:center">
        <button type="button" class="btn-link" data-preview-update="${esc(u.name)}" aria-label="查看 ${esc(u.name)} 的变更">查看变更</button>
        <button type="button" class="btn btn-secondary btn-sm" data-apply-update="${esc(u.name)}" aria-label="升级 ${esc(u.name)}">升级</button>
      </div>
    `;
  } else if (u.status === "local-modified") {
    actionBtn = `
      <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;align-items:center">
        <button type="button" class="btn-link" data-preview-update="${esc(u.name)}" data-preview-force="true" aria-label="查看 ${esc(u.name)} 的变更">查看变更</button>
        <button type="button" class="btn btn-warn btn-sm" data-force-update="${esc(u.name)}" aria-label="备份并覆盖升级 ${esc(u.name)}">备份并覆盖</button>
      </div>
    `;
  } else if (u.status === "untracked") {
    actionBtn = `
      <button type="button" class="btn btn-primary btn-sm" data-discover-one="${esc(u.name)}">查找仓库</button>
      <button type="button" class="btn-link" data-bind="${esc(u.name)}" data-repo="" data-subpath="">手动填写</button>
    `;
  }

  const selectCheck =
    u.status === "update-available"
      ? `<input type="checkbox" class="upd-select-check" data-upd-select="${esc(u.name)}" ${state.updatesSelected.has(u.name) ? "checked" : ""} aria-label="选择 ${esc(u.name)} 加入批量升级">`
      : "";

  return `
    <div class="item-card">
      <div class="item-card-body">
        <div class="item-card-title">
          ${selectCheck}
          <span style="font-family:var(--font-mono)">${esc(u.name)}</span>
          <span class="${meta.cls}">${esc(meta.label)}</span>
          ${verBadge}
        </div>
        <p class="item-card-sub">${sub}</p>
      </div>
      <div class="card-actions-col">
        ${actionBtn}
      </div>
    </div>
  `;
}

function setUpdatesSegment(segment, opts = {}) {
  const nextSegment = segment === "snapshots" ? "snapshots" : "updates";
  const changed = state.updatesSegment !== nextSegment;
  state.updatesSegment = nextSegment;
  if (changed && !opts.fromHash && !opts.skipHash && state.view === "updates") {
    syncRouteHash("push");
  }
  document.querySelectorAll("#updates-segment-tabs .arc-tab").forEach((tab) => {
    const active = tab.dataset.updatesSegment === state.updatesSegment;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
  });
  const updatesPanel = $("#updates-panel");
  const snapshotsPanel = $("#snapshots-panel");
  const filterBar = $("#updates-filter-bar");
  if (filterBar) filterBar.hidden = segment !== "updates";
  if (updatesPanel) updatesPanel.hidden = state.updatesSegment !== "updates";
  if (snapshotsPanel) snapshotsPanel.hidden = state.updatesSegment !== "snapshots";
  updateCanvasActions();
  syncSlidingPill($("#updates-segment-tabs"));
  if (state.updatesSegment === "snapshots") renderSnapshotsSection();
}

const UPD_FILTER_GROUPS = {
  available: ["update-available"],
  "local-modified": ["local-modified"],
  error: ["error"],
  untracked: ["untracked"],
  latest: ["up-to-date"],
};

function updMatchesFilter(u) {
  const f = state.updatesFilter;
  if (f !== "all" && !(UPD_FILTER_GROUPS[f] ?? []).includes(u.status)) return false;
  const q = state.updatesQuery.trim().toLowerCase();
  if (q && !u.name.toLowerCase().includes(q) && !String(u.source?.repo ?? "").toLowerCase().includes(q)) return false;
  return true;
}

function visibleAvailInRepo(repo) {
  const r = String(repo).toLowerCase();
  return state.updates.filter(
    (u) =>
      u.source?.repo?.toLowerCase() === r &&
      u.status === "update-available" &&
      (state.updatesFilter === "all" || updMatchesFilter(u))
  );
}

function syncUpdatesSelectionUI() {
  const availNames = new Set(state.updates.filter((u) => u.status === "update-available").map((u) => u.name));
  if (state.updates.length > 0) {
    for (const n of [...state.updatesSelected]) {
      if (!availNames.has(n)) state.updatesSelected.delete(n);
    }
  }
  saveUpdatesUI();
  document.querySelectorAll("[data-upd-select]").forEach((cb) => {
    cb.checked = state.updatesSelected.has(cb.dataset.updSelect);
  });
  document.querySelectorAll("[data-upd-select-suite]").forEach((cb) => {
    const members = visibleAvailInRepo(cb.dataset.updSelectSuite);
    const sel = members.filter((u) => state.updatesSelected.has(u.name)).length;
    cb.checked = sel > 0 && sel === members.length;
    cb.indeterminate = sel > 0 && sel < members.length;
  });
  const tools = $("#updates-select-tools");
  if (tools) {
    tools.hidden = availNames.size === 0;
    const cnt = $("#updates-selected-count");
    if (cnt) cnt.textContent = String(state.updatesSelected.size);
  }
  updateCanvasActions();
}

async function confirmBulkUpgrade(names, title) {
  if (names.length === 0) return;
  const scriptByName = new Map((state.report?.skills ?? []).map((s) => [s.name, Boolean(s.hasScripts)]));
  const updByName = new Map(state.updates.map((u) => [u.name, u]));
  const scriptCount = names.filter((n) => scriptByName.get(n)).length;
  const groups = new Map();
  for (const n of names) {
    const u = updByName.get(n);
    const g = u?.source?.repo ?? "单独技能";
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(n);
  }
  const suiteGroups = [...groups.values()].filter((g) => g.length >= 2);
  const items = [...groups.entries()].flatMap(([g, ns]) =>
    ns.map((n) => {
      const u = updByName.get(n);
      const verSpan = u?.remoteVersion
        ? `${u.localVersion ?? u.localSha ?? "local"} → ${u.remoteVersion}`
        : u?.remoteSha
          ? `${u.localSha ?? "local"} → ${u.remoteSha}`
          : "";
      const hasScript = scriptByName.get(n);
      const meta = [
        verSpan,
        u?.copiesCount > 1 ? `${u.copiesCount} 个工具副本` : "",
        hasScript ? "本地含脚本" : "",
      ]
        .filter(Boolean)
        .join(" · ");
      return { name: n, meta, group: g, cls: hasScript ? "pill warn" : "" };
    })
  );
  const scopeDesc =
    suiteGroups.length > 0
      ? `共 ${names.length} 个技能，来自 ${groups.size} 个来源（含 ${suiteGroups.length} 个仓库套件）。`
      : "";
  const ok = await confirmAction({
    title: title ?? `确认升级已选 ${names.length} 个技能？`,
    desc: `${scopeDesc}将逐个拉取上游最新版本并同步到所有工具目录，升级前自动保存回滚快照；本地修改过的技能不在本次范围内。批量升级不逐个弹出 diff，需要审阅具体改动请先点单卡「查看变更」。`,
    items,
    note:
      scriptCount > 0
        ? `${scriptCount} 个已选技能本地含有脚本。若本次更新新增脚本或含高风险命令，会被风险门禁拦截、不会执行，并在结果弹窗中列明原因。`
        : "若更新含新增脚本或高风险命令，会被风险门禁拦截、不会执行，并在结果弹窗中列明原因。",
    okText: `确认升级 (${names.length})`,
  });
  if (ok) runApplyUpdates(names, false);
}

function renderUpdatesView() {
  if (!state.report) return;
  const listEl = $("#updates-list");
  const loadEl = $("#updates-loading");
  updateCanvasActions();
  renderUpdatesCheckedMeta();
  const segCountEl = $("#updates-segment-count");
  if (segCountEl) {
    const avail = state.updates.filter((u) => u.status === "update-available").length;
    segCountEl.textContent = avail > 0 ? `(${avail})` : "";
    syncSlidingPill($("#updates-segment-tabs"), true);
  }
  document.querySelectorAll("[data-updates-filter]").forEach((chip) => {
    const f = chip.dataset.updatesFilter;
    const n =
      f === "all"
        ? state.updates.length
        : state.updates.filter((u) => (UPD_FILTER_GROUPS[f] ?? []).includes(u.status)).length;
    const cntEl = chip.querySelector(".uf-count");
    if (cntEl) cntEl.textContent = `(${n})`;
    const active = state.updatesFilter === f;
    chip.classList.toggle("active", active);
    chip.setAttribute("aria-pressed", String(active));
  });
  syncUpdatesSelectionUI();
  if ($("#view-updates")?.hidden) return;

  if (state.checkingUpdates && state.updates.length === 0) {
    loadEl.hidden = false;
    listEl.innerHTML = "";
    renderSnapshotsSection();
    return;
  }
  loadEl.hidden = true;

  if (state.updates.length === 0) {
    const hasSkills = (state.report?.skills?.length ?? 0) > 0;
    const emptyMsg = !hasSkills
      ? "技能库里还没有技能 — 去「安装技能」添加后即可检查更新。"
      : state.updatesCheckedAt
        ? "当前没有需要检查更新的技能。"
        : "还没有检查过更新 — 点右上角「检查更新」看看有没有新版。";
    listEl.innerHTML = state.updatesError
      ? `<div class="empty-state">检查远端版本失败：${esc(state.updatesError)}<div style="margin-top:12px"><button type="button" class="btn btn-primary btn-sm" data-run-check-updates="1">重试检查</button></div></div>`
      : `<div class="empty-state">${emptyMsg}</div>`;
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

  const visibleEntries = entries.filter((entry) => {
    if (entry.kind === "single") return updMatchesFilter(entry.u);
    const repoQ = state.updatesQuery.trim().toLowerCase();
    entry.visibleItems = repoQ && entry.repo.toLowerCase().includes(repoQ) ? entry.items : entry.items.filter(updMatchesFilter);
    return entry.visibleItems.length > 0;
  });
  const isLatestEntry = (entry) =>
    entry.kind === "single"
      ? entry.u.status === "up-to-date" || entry.u.status === "local-owned"
      : entry.items.every((x) => x.status === "up-to-date" || x.status === "local-owned");
  const showLatestInline = state.updatesFilter === "latest";
  const mainEntries = showLatestInline ? visibleEntries : visibleEntries.filter((e) => !isLatestEntry(e));
  const latestEntries = showLatestInline ? [] : visibleEntries.filter(isLatestEntry);

  const renderEntry = (entry, entryIdx) => {
      if (entry.kind === "single") return renderSingleUpdateCard(entry.u);
      const { repo, items } = entry;
      const scopedItems = entry.visibleItems ?? items;
      const scopedAvail = scopedItems.filter((x) => x.status === "update-available");
      const expanded = state.expandedUpdateSuites.has(repo);
      const rep = scopedAvail[0] ?? scopedItems[0] ?? items[0];
      const allMain = items.every((x) => x.channel === "main");
      const trackBadge =
        rep.trackUsed === "release"
          ? `<span class="pill trigger-auto">Release 正式版</span>`
          : rep.trackUsed === "main"
            ? `<span class="pill">main 分支</span>`
            : "";
      const verBadge = rep.remoteVersion
        ? `<span class="pill" style="font-family:var(--font-mono)">${esc(rep.localVersion ?? rep.localSha ?? "local")} → ${esc(rep.remoteVersion)}</span>`
        : rep.remoteSha
          ? `<span class="pill" style="font-family:var(--font-mono)">${esc(rep.localSha ?? "local")} → ${esc(rep.remoteSha)}</span>`
          : "";
      const hasLocalModified = scopedItems.some((x) => x.status === "local-modified");
      const hasError = scopedItems.some((x) => x.status === "error");
      const hasUntracked = scopedItems.some((x) => x.status === "untracked");
      const scopedLatest = scopedItems.filter((x) => x.status === "up-to-date" || x.status === "local-owned").length;
      const isScopedAll = scopedItems.length === items.length;
      const statusPill =
        scopedAvail.length > 0
          ? `<span class="pill update-ready">${scopedAvail.length}/${items.length} 待升级</span>`
          : hasLocalModified
            ? `<span class="pill warn">含本地修改</span>`
            : hasError
              ? `<span class="pill danger">部分检查失败</span>`
              : hasUntracked
                ? `<span class="pill">待关联</span>`
                : isScopedAll
                  ? `<span class="pill tool-on">整套 ${items.length} 个均最新</span>`
                  : `<span class="pill tool-on">已最新 ${scopedLatest}/${items.length}</span>`;

      const releaseLink = rep.releaseUrl
        ? `<a href="${esc(safeUrl(rep.releaseUrl))}" target="_blank" rel="noreferrer" class="btn-link" aria-label="查看 ${esc(repo)} 的 Release 详情">Release ↗</a>`
        : "";
      const dateStr = rep.remoteCommitDate ? ` · ${rep.remoteCommitDate.slice(0, 10)}` : "";
      const nMod = scopedItems.filter((x) => x.status === "local-modified").length;
      const nLatest = scopedItems.filter((x) => x.status === "up-to-date" || x.status === "local-owned").length;
      const nErr = scopedItems.filter((x) => x.status === "error").length;
      const nUntracked = scopedItems.filter((x) => x.status === "untracked").length;
      const memberBits = [
        nMod > 0 ? `本地已改 ${nMod}` : "",
        nLatest > 0 ? `已最新 ${nLatest}` : "",
        nErr > 0 ? `检查失败 ${nErr}` : "",
        nUntracked > 0 ? `未关联 ${nUntracked}` : "",
      ].filter(Boolean);
      const memberSummary = memberBits.length > 0 ? ` · ${memberBits.join(" · ")}` : "";

      const membersHtml = (entry.visibleItems ?? items)
        .map((m) => {
          const meta = UPDATE_LABELS[m.status] ?? { label: m.status, cls: "pill" };
          const ver = m.remoteVersion
            ? `${m.localVersion ?? m.localSha ?? "local"} → ${m.remoteVersion}`
            : m.remoteSha
              ? `${m.localSha ?? "local"} → ${m.remoteSha}`
              : "";
          const btn =
            m.status === "update-available"
              ? `<div style="display:flex;gap:6px;align-items:center"><button type="button" class="btn-link" data-preview-update="${esc(m.name)}" aria-label="查看 ${esc(m.name)} 的变更">查看变更</button><button type="button" class="btn btn-secondary btn-sm" data-apply-update="${esc(m.name)}" aria-label="升级 ${esc(m.name)}">升级</button></div>`
              : m.status === "local-modified"
                ? `<div style="display:flex;gap:6px;align-items:center"><button type="button" class="btn-link" data-preview-update="${esc(m.name)}" data-preview-force="true" aria-label="查看 ${esc(m.name)} 的变更">查看变更</button><button type="button" class="btn btn-warn btn-sm" data-force-update="${esc(m.name)}" aria-label="备份并覆盖升级 ${esc(m.name)}">备份并覆盖</button></div>`
                : "";
          const memberCheck =
            m.status === "update-available"
              ? `<input type="checkbox" class="upd-select-check" data-upd-select="${esc(m.name)}" ${state.updatesSelected.has(m.name) ? "checked" : ""} aria-label="选择 ${esc(m.name)} 加入批量升级">`
              : "";
          return `
            <div class="suite-member-row">
              <div style="display:flex;align-items:center;gap:6px;min-width:0">
                ${memberCheck}
                <span style="font-family:var(--font-mono);font-weight:600">${esc(m.name)}</span>
                <span class="${meta.cls}">${esc(meta.label)}</span>
                ${ver ? `<span style="font-family:var(--font-mono);font-size:11.5px;color:var(--muted)">${esc(ver)}</span>` : ""}
              </div>
              <div>${btn}</div>
            </div>
          `;
        })
        .join("");

      const panelId = `upd-suite-panel-${entryIdx}`;
      return `
        <div class="suite-group ${expanded ? "expanded" : ""}">
          <div class="suite-header" data-toggle-update-suite="${esc(repo)}">
            ${scopedAvail.length > 0 ? `<input type="checkbox" class="upd-select-check suite-select-check" data-upd-select-suite="${esc(repo)}" aria-label="选择整套 ${esc(repo)} 的可升级技能">` : ""}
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
                <div class="suite-sub">同仓库套件已聚合${dateStr}${memberSummary} · 点击展开单个成员</div>
              </div>
            </button>
            <div class="suite-head-right">
              ${releaseLink}
              <button type="button" class="btn-link" data-switch-suite-channel="1" data-suite-repo="${esc(repo)}" data-next-channel="${allMain ? "stable" : "main"}" aria-label="将整套 ${esc(repo)} 切换到${allMain ? "正式版 (Release)" : "主干 (main)"}频道">${allMain ? "切到正式版 (Release)" : "切到主干 (main)"}</button>
              ${scopedAvail.length > 0 ? `<button type="button" class="btn btn-secondary btn-sm" data-update-suite="1" data-suite-repo="${esc(repo)}" data-suite-ver="${esc(rep.remoteVersion ?? "最新版")}">升级整套 (${scopedAvail.length})</button>` : ""}
            </div>
          </div>
          <div class="suite-collapse" id="${esc(panelId)}" aria-hidden="${!expanded}" ${expanded ? "" : "inert"}>
            <div class="suite-body">${membersHtml}</div>
          </div>
        </div>
      `;
  };

  let html = mainEntries.map((entry, i) => renderEntry(entry, i)).join("");
  if (visibleEntries.length === 0) {
    if (state.updatesFilter === "available") {
      html = `<div class="empty-state">当前没有待升级的技能 — 其余技能已是最新、本地已改或尚未关联仓库。<div style="margin-top:12px"><button type="button" class="btn btn-secondary btn-sm" data-updates-filter="all">查看全部 (${state.updates.length})</button></div></div>`;
    } else {
      html = `<div class="empty-state">没有符合当前筛选的技能。<div style="margin-top:12px"><button type="button" class="btn btn-secondary btn-sm" data-clear-updates-filter="1">回到待升级</button></div></div>`;
    }
  } else if (latestEntries.length > 0) {
    html += `<details class="updates-latest-disclosure"><summary>已是最新 / 本地自管（${latestEntries.length} 项）</summary><div class="update-cards" style="margin-top:10px">${latestEntries.map((entry, i) => renderEntry(entry, `latest-${i}`)).join("")}</div></details>`;
  }
  listEl.innerHTML = html;
  syncUpdatesSelectionUI();

  renderSnapshotsSection();
}

function renderSnapshotsSection() {
  const listEl = $("#snapshots-list");
  const metaEl = $("#snapshots-meta");
  if (!listEl || !metaEl) return;
  const snaps = state.snapshots || [];
  metaEl.textContent = `共 ${snaps.length} 条快照（存于 ~/.skill-master/snapshots/）`;
  const segSnapCount = $("#snapshots-segment-count");
  if (segSnapCount) segSnapCount.textContent = snaps.length > 0 ? `(${snaps.length})` : "";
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
      const copyBadge = s.copyLabel ? `<span class="pill">${esc(s.copyLabel)}</span>` : "";
      return `
        <div class="item-card">
          <div class="item-card-body">
            <div class="item-card-title">
              <span style="font-family:var(--font-mono)">${esc(s.skill)}</span>
              ${reasonBadge}
              ${verBadge}
              ${copyBadge}
              <span class="pill">${s.fileCount} 文件</span>
            </div>
            <p class="item-card-sub">时间：${esc(formatSnapTime(s.createdAt))} · ID：<code>${esc(s.id)}</code></p>
          </div>
          <button type="button" class="btn btn-secondary btn-sm" data-rollback-snap="${esc(s.id)}" data-rollback-skill="${esc(s.skill)}">回滚到此版本</button>
        </div>
      `;
    })
    .join("");
  if (snaps.length > 30) {
    listEl.innerHTML += `<div class="list-meta" style="text-align:center;padding:8px">仅显示最近 30 条，共 ${snaps.length} 条。用 CLI \`sm snapshots\` 查看全部。</div>`;
  }
}

/* ============================================================
   HEALTH DOCTOR v2 VIEW
   ============================================================ */
function renderDoctorView() {
  if (!state.report) return;
  if ($("#view-doctor")?.hidden) return;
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

  const hintEl = $("#doctor-cat-hint");
  if (hintEl) {
    const hint = state.doctorCategory === "all" ? "" : (DOCTOR_CAT_HINTS[state.doctorCategory] ?? "");
    hintEl.textContent = hint;
    hintEl.hidden = !hint;
  }

  const defs =
    state.doctorCategory === "all"
      ? sortedAll
      : sortedAll.filter((d) => (d.category ?? "runtime") === state.doctorCategory);

  const defsEl = $("#defects-list");
  if (defs.length === 0) {
    const hasSkills = (state.report?.skills?.length ?? 0) > 0;
    defsEl.innerHTML = `<div class="item-card"><div class="item-card-body"><div class="item-card-title">${ICON_CHECK_CIRCLE}<span>${hasSkills ? "当前分类无体检异常" : "还没有可体检的技能"}</span></div><p class="item-card-sub">${hasSkills ? "已启用的技能在该维度下全部表现健康。" : "先在技能库启用或安装技能，再回来查看体检结果。"}</p></div></div>`;
  } else {
    defsEl.innerHTML = defs
      .map((d) => {
        const sevLabel = d.severity === "HIGH" ? "高风险" : d.severity === "MEDIUM" ? "中度提示" : "轻量建议";
        const sevCls = d.severity === "HIGH" ? "pill danger" : d.severity === "MEDIUM" ? "pill warn" : "pill";
        const catLabel = DOCTOR_CAT_LABELS[d.category ?? "runtime"] ?? "运行问题";
        const fixBtn =
          d.kind === "utf8-bom" || d.kind === "skill-md-casing"
            ? `<button type="button" class="btn btn-primary btn-sm" data-doctor-fix="${esc(d.skill)}" data-fix-kind="${esc(d.kind)}">一键修复</button>`
            : "";
        return `
          <div class="item-card">
            <div class="item-card-body">
              <div class="item-card-title">
                <span class="${sevCls}">${sevLabel}</span>
                <span style="font-family:var(--font-mono)">${esc(d.skill)}</span>
                <span class="list-meta">${esc(catLabel)} · ${esc(getAgentMeta(d.agent).label)}</span>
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
        const sideA = df.agentsA.map((a) => getAgentMeta(a).label).join("、");
        const sideB = df.agentsB.map((a) => getAgentMeta(a).label).join("、");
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

let peekTriggerEl = null;
let cmdTriggerEl = null;

let peekTriggerKey = null;
let cmdTriggerKey = null;

async function openDrawer(skillName) {
  state.drawerSkill = skillName;
  const modal = $("#peek-modal");
  const card = $("#peek-modal .peek-card");
  const wasOpen = modal.classList.contains("open");
  if (!wasOpen) {
    peekTriggerEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    peekTriggerKey = focusKeyForElement(peekTriggerEl);
  }
  if (card) card.setAttribute("aria-modal", String(!isWideInspectorLayout()));
  modal.inert = false;
  modal.setAttribute("aria-hidden", "false");
  modal.classList.add("open");
  syncModalBackgroundInert();
  if (!wasOpen) {
    requestAnimationFrame(() => {
      const closeBtn = $("#drawer-close");
      if (closeBtn && modal.classList.contains("open")) closeBtn.focus();
    });
  }
  $("#arc-canvas")?.classList.add("has-inspector");
  syncInspectingRowHighlight();
  syncAllSlidingPills(true);
  $("#drawer-name").textContent = skillName;
  $("#drawer-badges").innerHTML = "";
  $("#drawer-desc").textContent = "正在加载技能信息...";
  $("#drawer-summary").hidden = true;
  $("#drawer-summary").textContent = "";
  $("#drawer-agents").innerHTML = "";
  $("#drawer-sync-btn").hidden = true;
  $("#drawer-source").innerHTML = "";
  $("#drawer-telemetry-block").hidden = true;
  $("#drawer-scripts-block").hidden = true;
  $("#drawer-defects-block").hidden = true;
  $("#drawer-snapshots-block").hidden = true;
  $("#drawer-md-block").hidden = false;
  const mdFold = $("#drawer-md-fold");
  if (mdFold) mdFold.open = false;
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
      <span class="pill">${esc(OWNER_LABELS[sk.owner] ?? sk.owner)}</span>
    `;
    $("#drawer-desc").textContent = sk.description || "该技能未填写简介，可阅读下方原文了解用途。";
    const activeAgentCount = sk.instances.filter((i) => i.status === "active").length;
    const summaryParts = [
      activeAgentCount > 0 ? `已在 ${activeAgentCount} 个 AI 工具中启用` : "当前未启用（已暂存）",
      sk.hasScripts ? `含 ${sk.scriptFiles.length} 个脚本` : "纯文档指南",
      sk.defects?.length ? `${sk.defects.length} 项体检提示` : null,
      sk.source?.repo ? `关联 ${sk.source.repo}` : "未关联仓库",
    ].filter(Boolean);
    const summaryEl = $("#drawer-summary");
    summaryEl.textContent = summaryParts.join(" · ");
    summaryEl.hidden = false;

    const telBlock = $("#drawer-telemetry-block");
    const drawerScopeAgent = state.view === "skills" ? state.agent : "all";
    const drawerScopedHits = getScopedHits(sk, drawerScopeAgent);
    if (typeof drawerScopedHits === "number") {
      telBlock.hidden = false;
      const byAgentStr = Object.entries(sk.hitsByAgent ?? {})
        .map(([a, n]) => `${getAgentMeta(a).label}: ${n} 次`)
        .join(" · ");
      const lastStr = sk.lastSeen ? sk.lastSeen.slice(0, 10) : "近 30 天未使用";
      const headline =
        drawerScopeAgent === "all"
          ? `${drawerScopedHits} 次调用（${sk.sessions30d ?? 0} 个会话）`
          : `${getAgentMeta(drawerScopeAgent).label}：${drawerScopedHits} 次调用 · 全部工具 ${sk.hits30d ?? 0} 次（${sk.sessions30d ?? 0} 个会话）`;
      const canQuickStash =
        drawerScopedHits === 0 &&
        (drawerScopeAgent === "all"
          ? sk.activeAgents.length > 0
          : sk.activeAgents.includes(drawerScopeAgent));
      const stashAgentAttr =
        drawerScopeAgent !== "all" ? ` data-toggle-agent="${esc(drawerScopeAgent)}"` : "";
      $("#drawer-telemetry").innerHTML = `
        <div>
          <strong>${esc(headline)}</strong><br/>
          <span style="color:var(--muted)">最近使用：${esc(lastStr)}${byAgentStr ? " · " + esc(byAgentStr) : ""}</span>
        </div>
        ${canQuickStash ? `<button type="button" class="btn btn-warn btn-sm" data-toggle-skill="${esc(sk.name)}"${stashAgentAttr} data-currently-on="true">暂存</button>` : ""}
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
              <div class="agent-switch-name">${esc(getAgentMeta(agent).label)}</div>
              <div class="agent-switch-path">${breakablePathHtml(inst.isLink ? "Junction → " + (inst.linkTarget ?? "") : inst.path)}</div>
            </div>
            <label class="switch-wrap">
              <span class="switch-state ${isOn ? "on" : ""}">${isOn ? "已启用" : "已暂存"}</span>
              <button type="button" class="switch" role="switch" aria-checked="${isOn}" aria-label="在 ${esc(getAgentMeta(agent).label)} 中启用 ${esc(sk.name)}" data-toggle-agent="${esc(agent)}" data-toggle-skill="${esc(sk.name)}" data-currently-on="${isOn}"></button>
            </label>
          </div>
        `;
      })
      .join("");

    const syncBtn = $("#drawer-sync-btn");
    if (syncBtn) {
      const hasActive = sk.instances.some((i) => i.status === "active");
      const eligible = (state.report?.agents || []).filter(
        (a) => !sk.instances.some((i) => i.agent === a.id)
      );
      syncBtn.hidden = !hasActive || eligible.length === 0;
      syncBtn.textContent = eligible.length > 0 ? `同步到其他工具 (${eligible.length})…` : "同步到其他工具…";
    }

    if (sk.source.repo) {
      const curChannel = sk.source.channel === "main" ? "main" : "stable";
      const nextChannel = curChannel === "main" ? "stable" : "main";
      $("#drawer-source").innerHTML = `
        <div>
          <strong>${esc(OWNER_LABELS[sk.owner] ?? sk.owner)}</strong><br/>
          <a href="${esc(safeUrl(`https://github.com/${sk.source.repo}`))}" target="_blank" rel="noreferrer" class="btn-link">github.com/${esc(sk.source.repo)}${sk.source.subpath ? "/" + esc(sk.source.subpath) : ""} ↗</a><br/>
          <span style="color:var(--muted)" data-tip="更新渠道：优先跟随正式 Release，没有 Release 时追踪 main 分支">当前频道：${curChannel === "main" ? "追踪主干 (main)" : "正式版 (Release)"}</span>
        </div>
        <div style="display:flex;gap:6px;flex-shrink:0;flex-wrap:wrap">
          <button type="button" class="btn btn-secondary btn-sm" data-switch-channel="${esc(sk.name)}" data-next-channel="${nextChannel}" aria-label="将 ${esc(sk.name)} 切换到${nextChannel === "main" ? "主干 (main)" : "正式版 (Release)"}频道">切到${nextChannel === "main" ? "主干 (main)" : "正式版 (Release)"}</button>
          <button type="button" class="btn btn-secondary btn-sm" data-bind="${esc(sk.name)}" data-repo="${esc(sk.source.repo)}" data-subpath="${esc(sk.source.subpath ?? "")}">修改仓库</button>
        </div>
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
          const copyPill = s.copyLabel ? ` <span class="pill">${esc(s.copyLabel)}</span>` : "";
          return `
            <div class="snap-mini-row">
              <div>
                <strong>${esc(ver)}</strong>${copyPill}
                <div style="color:var(--muted);font-size:12px">${esc(formatSnapTime(s.createdAt))} · ${s.fileCount} 文件</div>
              </div>
              <button type="button" class="btn btn-secondary btn-sm" data-rollback-snap="${esc(s.id)}" data-rollback-skill="${esc(s.skill)}">回滚</button>
            </div>
          `;
        })
        .join("") +
        (skillSnaps.length > 6
          ? `<div class="list-meta" style="padding:4px 0">仅显示最近 6 条，共 ${skillSnaps.length} 条，在「升级与回滚」页查看全部。</div>`
          : "");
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
    $("#drawer-summary").hidden = true;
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
  syncModalBackgroundInert();
  const trigger = peekTriggerEl;
  const triggerKey = peekTriggerKey;
  peekTriggerEl = null;
  peekTriggerKey = null;
  requestAnimationFrame(() => {
    if (trigger && trigger.isConnected && typeof trigger.focus === "function") {
      try { trigger.focus(); return; } catch { /* fall through to key lookup */ }
    }
    restoreFocusByKey(triggerKey);
  });
  $("#arc-canvas")?.classList.remove("has-inspector");
  syncInspectingRowHighlight();
  syncAllSlidingPills(true);
}

/* ============================================================
   SYNC SKILL COPY TO OTHER AGENTS
   ============================================================ */
let syncDialogSkill = null;
let syncDialogPlan = null;

function shortHash(h) {
  return String(h ?? "").slice(0, 10);
}

function syncAgentDir(agentId) {
  return state.report?.agents?.find((a) => a.id === agentId)?.skillsDir ?? "";
}

function syncSourceNeedsChoice() {
  const candidates = syncDialogPlan?.candidates ?? [];
  return new Set(candidates.map((c) => c.contentHash)).size > 1;
}

function updateSyncConfirmState() {
  const btn = $("#sync-confirm-btn");
  if (!btn) return;
  const targets = document.querySelectorAll('#sync-target-list input[name="sync-target"]:checked');
  const needSource = syncSourceNeedsChoice();
  const sourcePicked = document.querySelector('#sync-source-list input[name="sync-source"]:checked');
  const ok = targets.length > 0 && (!needSource || Boolean(sourcePicked));
  btn.disabled = !ok;
  btn.textContent = `确认同步 (${targets.length})`;
}

async function openSyncDialog(skillName) {
  try {
    const data = await api(`/api/sync-copy?name=${encodeURIComponent(skillName)}`);
    syncDialogSkill = skillName;
    syncDialogPlan = data.plan;
    $("#sync-skill-name").textContent = skillName;

    const candidates = data.plan.candidates || [];
    const ambiguous = syncSourceNeedsChoice();
    const srcSection = $("#sync-source-section");
    const srcSingle = $("#sync-source-single");
    if (ambiguous) {
      srcSection.hidden = false;
      srcSingle.hidden = true;
      $("#sync-source-list").innerHTML = candidates
        .map(
          (c) => `
          <label class="sync-option">
            <input type="radio" name="sync-source" value="${esc(c.agent)}" />
            <div>
              <div class="sync-option-title">${esc(getAgentMeta(c.agent).label)}
                <span class="sync-option-meta">${esc(shortHash(c.contentHash))}${
                  c.matchesBaseline === true
                    ? " · 与上游一致"
                    : c.matchesBaseline === false
                      ? " · 本地已改"
                      : ""
                }${c.isLink ? " · 链接副本" : ""}</span>
              </div>
              <div class="sync-option-meta">${esc(c.path)}</div>
            </div>
          </label>`
        )
        .join("");
    } else {
      srcSection.hidden = true;
      srcSingle.hidden = false;
      const src = data.plan.source;
      srcSingle.textContent = src
        ? `将复制源副本：${getAgentMeta(src.agent).label}（${src.path}）`
        : "";
    }

    const eligible = data.plan.eligibleTargets || [];
    $("#sync-target-list").innerHTML =
      eligible.length > 0
        ? eligible
            .map(
              (a) => `
          <label class="sync-option">
            <input type="checkbox" name="sync-target" value="${esc(a)}" />
            <div>
              <div class="sync-option-title">${esc(getAgentMeta(a).label)}</div>
              <div class="sync-option-meta">${breakablePathHtml(syncAgentDir(a))}</div>
            </div>
          </label>`
            )
            .join("")
        : `<div class="list-meta">所有 AI 工具都已有该技能，没有可同步的目标。</div>`;

    updateSyncConfirmState();
    $("#sync-dialog").showModal();
  } catch (err) {
    showToast(`无法准备同步：${err.message}`);
  }
}

async function applySyncCopy() {
  if (!syncDialogSkill) return;
  const to = [...document.querySelectorAll('#sync-target-list input[name="sync-target"]:checked')].map(
    (i) => i.value
  );
  if (to.length === 0) return;
  const body = { name: syncDialogSkill, to };
  if (syncSourceNeedsChoice()) {
    const picked = document.querySelector('#sync-source-list input[name="sync-source"]:checked');
    if (!picked) return;
    body.from = picked.value;
  }
  const btn = $("#sync-confirm-btn");
  btn.disabled = true;
  btn.textContent = "同步中...";
  try {
    const data = await api("/api/sync-copy", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const plan = data.plan;
    const created = (plan.targets || []).filter((t) => t.created).map((t) => getAgentMeta(t.agent).label);
    const skipped = (plan.targets || [])
      .filter((t) => t.action === "skip")
      .map((t) => `${getAgentMeta(t.agent).label}（${t.reason}）`);
    const failed = (plan.targets || []).filter((t) => t.error);
    $("#sync-dialog").close();
    if (data.report) {
      state.report = data.report;
      renderAll();
    }
    if (state.drawerSkill) openDrawer(state.drawerSkill);
    const parts = [];
    if (created.length > 0) parts.push(`已同步到 ${created.join("、")}`);
    if (skipped.length > 0) parts.push(`跳过：${skipped.join("、")}`);
    if (failed.length > 0) parts.push(`失败：${failed.map((t) => `${t.agent}: ${t.error}`).join("、")}`);
    showToast(parts.join("；") || "没有可同步的目标");
  } catch (err) {
    showToast(`同步失败：${err.message}`);
    btn.disabled = false;
    updateSyncConfirmState();
  }
}

/* ============================================================
   COMMAND PALETTE (Ctrl K / ⌘K with full keyboard navigation)
   ============================================================ */
let cmdFocusTimer = 0;

function openCmdPalette() {
  const modal = $("#cmd-modal");
  if (!modal.classList.contains("open")) {
    cmdTriggerEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cmdTriggerKey = focusKeyForElement(cmdTriggerEl);
  }
  modal.inert = false;
  modal.setAttribute("aria-hidden", "false");
  modal.classList.add("open");
  syncModalBackgroundInert();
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
  syncModalBackgroundInert();
  const trigger = cmdTriggerEl;
  const triggerKey = cmdTriggerKey;
  cmdTriggerEl = null;
  cmdTriggerKey = null;
  requestAnimationFrame(() => {
    if (trigger && trigger.isConnected && typeof trigger.focus === "function") {
      try { trigger.focus(); return; } catch { /* fall through to key lookup */ }
    }
    restoreFocusByKey(triggerKey);
  });
}

function renderCmdList(query) {
  const q = query.trim().toLowerCase();
  const actions = [
    { id: "view:skills", label: "打开「技能库」查看全部技能", tag: "视图" },
    { id: "view:updates", label: "打开「升级与回滚」检查更新与快照", tag: "视图" },
    { id: "view:heatmap", label: "打开「调用统计」查看近 30 天使用分布", tag: "视图" },
    { id: "action:telemetry", label: "重新扫描近 30 天本机会话日志", tag: "统计" },
    { id: "action:discover", label: "批量查找未关联技能的 GitHub 仓库", tag: "仓库" },
    { id: "action:check", label: "检查全部技能上游更新", tag: "更新" },
    { id: "action:guide", label: "重新观看新手导览", tag: "引导" },
    { id: "action:about", label: "打开「关于 Skill Master」项目说明与术语", tag: "关于" },
    { id: "view:doctor", label: "打开「健康体检」排查兼容与格式问题", tag: "体检" },
    { id: "view:install", label: "打开「添加技能」搜索或粘贴 GitHub 链接", tag: "添加" },
    { id: "view:stashed", label: "在技能库查看已暂存的技能", tag: "暂存" },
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
          `<div class="cmd-item ${idx === state.cmdActiveIndex ? "active" : ""}" id="cmd-opt-${idx}" role="option" aria-selected="${idx === state.cmdActiveIndex}" data-cmd-exec="${esc(it.id)}" data-cmd-idx="${idx}"><span>${esc(it.label)}</span><span class="pill">${esc(it.tag)}</span></div>`
      )
      .join("") || `<div style="padding:18px;text-align:center;color:var(--muted)">无匹配命令或技能</div>`;
  const cmdInput = $("#cmd-input");
  if (cmdInput && state.cmdItems.length > 0) {
    cmdInput.setAttribute("aria-activedescendant", `cmd-opt-${state.cmdActiveIndex}`);
  } else if (cmdInput) {
    cmdInput.removeAttribute("aria-activedescendant");
  }
}

function moveCmdSelection(delta) {
  if (!state.cmdItems.length) return;
  state.cmdActiveIndex = (state.cmdActiveIndex + delta + state.cmdItems.length) % state.cmdItems.length;
  const rows = document.querySelectorAll("#cmd-list .cmd-item");
  rows.forEach((el, idx) => {
    const active = idx === state.cmdActiveIndex;
    el.classList.toggle("active", active);
    el.setAttribute("aria-selected", String(active));
    if (active) el.scrollIntoView({ block: "nearest" });
  });
  $("#cmd-input")?.setAttribute("aria-activedescendant", `cmd-opt-${state.cmdActiveIndex}`);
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
  } else if (cmdId === "action:guide") {
    startTour();
  } else if (cmdId === "action:about") {
    openAboutDialog();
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
      const grouped = items.some((it) => typeof it === "object" && it.group);
      if (grouped) {
        const groupsMap = new Map();
        for (const it of items) {
          const key = (typeof it === "object" && it.group) || "其他";
          if (!groupsMap.has(key)) groupsMap.set(key, []);
          groupsMap.get(key).push(it);
        }
        itemsEl.innerHTML = [...groupsMap.entries()]
          .map(
            ([g, arr]) => `
              <div class="confirm-group">
                <div class="confirm-group-head"><strong>${esc(g)}</strong><span class="list-meta">${arr.length} 个</span></div>
                <div class="confirm-group-items">${arr
                  .map(
                    (it) =>
                      `<span class="pill ${it.cls ?? ""}">${esc(`${it.name}${it.meta ? " · " + it.meta : ""}`)}</span>`
                  )
                  .join("")}</div>
              </div>
            `
          )
          .join("");
      } else {
        itemsEl.innerHTML = items
          .map((n) => `<span class="pill">${esc(typeof n === "string" ? n : n.meta ? `${n.name} · ${n.meta}` : n.name)}</span>`)
          .join("");
      }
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
  if (state.togglingSkills) {
    showToast("正在处理暂存/恢复，请稍候再试");
    return;
  }
  state.togglingSkills = true;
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

    const expectedAction = action === "stash" ? "stashed" : "unstashed";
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
  } finally {
    state.togglingSkills = false;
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
      timeoutMs: 120000,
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
      state.updateCacheNeedsRefresh = false;
    } else {
      state.updates = data.results;
      state.updatesCheckedAt = data.checkedAt || new Date().toISOString();
      state.updateCacheNeedsRefresh = false;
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
    if (!targetNames && reqSeq === state.updateCheckSeq) {
      state.checkingUpdates = false;
      if (btn) btn.disabled = false;
      if (txt) txt.textContent = "检查更新";
      if (state.view === "updates") renderUpdatesView();
    }
  }
}

async function runApplyUpdates(names, force = false, opts = {}) {
  if (state.applyingUpdates) {
    showToast("正在升级中，请等待完成后再操作");
    return;
  }
  state.applyingUpdates = true;
  showToast(`正在为 ${names.length} 个技能自动备份并升级...`);
  try {
    const data = await api("/api/update", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      timeoutMs: 120000,
      body: JSON.stringify({ names, force, riskAcknowledged: Boolean(opts.riskAcknowledged) }),
    });
    state.report = data.report;
    invalidateUpdatesFor(names);
    renderAll();
    const snapData = await api("/api/snapshots").catch(() => ({ snapshots: state.snapshots }));
    state.snapshots = snapData.snapshots || [];
    const results = data.results || [];
    const okCount = results.filter((r) => r.updated).length;
    const failed = results.filter((r) => !r.updated);
    const missing = data.missing || [];
    if (failed.length === 0 && missing.length === 0) {
      showToast(`升级完成：成功 ${okCount} / ${names.length} 个（旧版已存入回滚快照）`);
    } else {
      const detailLines = [
        ...failed.map((r) => `${r.skill}：${r.message}`),
        ...missing.map((n) => `${n}：找不到该技能`),
      ].join("\n");
      showToast(`升级部分完成：成功 ${okCount} / ${names.length} 个，详情见弹窗`);
      await confirmAction({
        title: `升级未完全成功（成功 ${okCount} / ${names.length}）`,
        desc: "以下技能未升级，可复制明细与日志按时间段一起反馈定位：",
        changelog: detailLines,
        note: data.logPath ? `本地日志文件：${data.logPath}` : "日志记录在服务端 ~/.skill-master/logs/skill-master.log",
        okText: "知道了",
      });
    }
    await runCheckUpdates(true);
  } catch (err) {
    const logHint = err?.data?.logPath ? `（日志：${err.data.logPath}）` : "";
    showToast(`升级失败：${err.message}${logHint}`, null);
  } finally {
    state.applyingUpdates = false;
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

function switchView(viewName, opts = {}) {
  closeMobileMenu(true);
  // Legacy "stashed" route/links now land on the skills library with the stashed filter active.
  if (viewName === "stashed") {
    state.filter = "stashed";
    viewName = "skills";
    applySkillsFilterUI();
  }
  const prevView = state.view;
  state.view = viewName;
  if (!opts.fromHash && !opts.skipHash) {
    syncRouteHash(prevView !== viewName ? "push" : "replace");
  }
  if (prevView !== viewName) {
    state.selected.clear();
    const chkAll = $("#check-all");
    if (chkAll) {
      chkAll.checked = false;
      chkAll.indeterminate = false;
    }
    updateBatchDock();
    if (viewName !== "install") {
      state.installTargetAgent = null;
    }
  }
  document.querySelectorAll("#nav-views .arc-nav-item").forEach((n) => {
    const isActiveView =
      n.dataset.view === viewName || (viewName === "install" && n.dataset.view === "skills");
    n.classList.toggle("active", isActiveView);
    if (isActiveView) n.setAttribute("aria-current", "page");
    else n.removeAttribute("aria-current");
  });
  const showSpaceActive = viewName === "skills";
  document.querySelectorAll("#fav-agents .fav-tile, #extra-agents-list .extra-agent-btn").forEach((t) => {
    const isActiveTile = showSpaceActive && t.dataset.agent === state.agent;
    t.classList.toggle("active", isActiveTile);
    t.setAttribute("aria-pressed", String(isActiveTile));
  });
  const showSkillsPanel = viewName === "skills";
  $("#view-skills").hidden = !showSkillsPanel;
  $("#view-heatmap").hidden = viewName !== "heatmap";
  $("#view-updates").hidden = viewName !== "updates";
  $("#view-doctor").hidden = viewName !== "doctor";
  $("#view-install").hidden = viewName !== "install";

  renderHeaderMetaAndFilters();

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

  if (viewName === "skills") {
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
    setUpdatesSegment(state.updatesSegment, { skipHash: true });
    renderUpdatesView();
    const blockedByError = state.updates.length === 0 && Boolean(state.updatesError);
    if (shouldAutoRefreshUpdates() && !state.checkingUpdates && !blockedByError) {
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
  discoverSeq: 0,
};

const batchDiscoverState = {
  results: [],
  selections: new Map(),
  seq: 0,
};

function resetBindDetectUI() {
  bindState.detectedSubpath = null;
  bindState.manualEdited = false;
  bindState.discoveredCandidates = [];
  bindState.pickedRepo = null;
  bindState.discoverSeq++;
  $("#bind-detect-status").hidden = true;
  $("#bind-candidates").hidden = true;
  $("#bind-candidates").innerHTML = "";
  $("#bind-discover-box").hidden = true;
  $("#bind-discover-list").innerHTML = "";
  $("#bind-advanced").open = false;
  const detectBtn = $("#bind-detect-btn");
  if (detectBtn) {
    detectBtn.disabled = false;
    detectBtn.textContent = "重新识别";
  }
  const discoverBtn = $("#bind-discover-btn");
  if (discoverBtn) {
    discoverBtn.disabled = false;
    discoverBtn.textContent = "自动查找仓库";
  }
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
  const repoInput = $("#bind-repo");
  if (repoInput) {
    if (cls === "danger") repoInput.setAttribute("aria-invalid", "true");
    else repoInput.removeAttribute("aria-invalid");
  }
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
              <a href="${esc(safeUrl(c.url))}" target="_blank" rel="noreferrer">${esc(c.repo)} ↗</a>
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
  const reqSeq = ++bindState.discoverSeq;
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
  const isStale = () =>
    reqSeq !== bindState.discoverSeq ||
    !$("#bind-dialog").open ||
    $("#bind-skill-name").textContent !== name;
  try {
    const data = await api("/api/discover", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ names: [name] }),
    });
    if (isStale()) return;
    const result = (data.results || [])[0];
    renderSingleDiscoverCandidates(result);
    if (result?.status === "matched" && result.recommended) {
      applyDiscoveredCandidateToForm(result.recommended, false);
    }
  } catch (err) {
    if (isStale()) return;
    statusEl.className = "detect-status danger";
    statusEl.textContent = `自动查找失败：${err.message}`;
  } finally {
    if (reqSeq === bindState.discoverSeq) {
      btn.disabled = false;
      btn.textContent = "自动查找仓库";
    }
  }
}

function openBindModal(name, repo, subpath, autoDiscover = false) {
  resetBindDetectUI();
  const __submit = $("#bind-submit-btn");
  if (__submit) {
    __submit.disabled = false;
    __submit.textContent = "确认关联";
    __submit.className = "btn btn-primary";
  }
  $("#bind-repo").removeAttribute("aria-invalid");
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
    <span class="pill tool-on">高置信推荐 ${matched.length}（默认未选，请核对后勾选）</span>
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
            ? `<a href="${esc(safeUrl(activeCand.url))}" target="_blank" rel="noreferrer" class="btn-link">打开 GitHub ↗</a>`
            : `<button type="button" class="btn-link" data-manual-bind-from-batch="${esc(r.skill)}">手动填写</button>`;

          return `
            <div class="discover-row ${sel.checked ? "is-checked" : ""}">
              <input type="checkbox" class="discover-row-check" data-disc-skill="${esc(r.skill)}" aria-label="勾选关联 ${esc(r.skill)}" ${sel.checked ? "checked" : ""} ${hasCands ? "" : "disabled"} />
              <div style="min-width:0">
                <div class="discover-row-head">
                  <span class="discover-skill-name">${esc(r.skill)}</span>
                  ${activeCand ? confidenceBadgeHtml(activeCand.confidence) : `<span class="pill">未命中</span>`}
                  ${r.status === "ambiguous" ? `<span class="pill warn">请核对作者</span>` : ""}
                </div>
                ${hasCands ? `<select class="discover-select" data-disc-select="${esc(r.skill)}" aria-label="${esc(r.skill)} 的候选仓库">${optionsHtml}</select>` : ""}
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
    renderGroup("高置信推荐（默认不勾选，核对仓库无误后再勾选确认）", matched) +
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
  const reqSeq = ++batchDiscoverState.seq;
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
    if (reqSeq !== batchDiscoverState.seq || !dlg.open) return;
    batchDiscoverState.results = data.results || [];
    for (const r of batchDiscoverState.results) {
      const recIdx =
        r.recommended && r.candidates
          ? Math.max(0, r.candidates.findIndex((c) => c.repo === r.recommended.repo))
          : 0;
      batchDiscoverState.selections.set(r.skill, {
        // Default-unchecked everywhere: binding changes the update channel,
        // so nothing may be pre-selected (matches CLI discover -i default-skip).
        checked: false,
        candidateIndex: recIdx,
      });
    }
    $("#discover-loading").hidden = true;
    renderBatchDiscoverResults();
  } catch (err) {
    if (reqSeq !== batchDiscoverState.seq || !dlg.open) return;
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
const diffPreviewState = {
  skill: null,
  force: false,
  reqSeq: 0,
  needsRiskAck: false,
  preview: null,
  selectedFile: null,
  viewMode: "split",
  expandedGaps: new Set(),
};

const DIFF_STATUS_META = {
  added: { label: "新增", dot: "is-added" },
  modified: { label: "修改", dot: "is-modified" },
  removed: { label: "移除", dot: "is-removed" },
};

const DIFF_RISK_CATEGORY_LABELS = {
  "new-script-file": "新增脚本",
  "shell-pipe-exec": "远程管道执行",
  "credential-path": "敏感凭据路径",
  "obfuscation": "混淆载荷",
  "prompt-injection": "提示词注入",
  "external-network": "外部网络访问",
};

const DIFF_RISK_SEVERITY_RANK = { HIGH: 0, MEDIUM: 1, INFO: 2 };
const DIFF_EQ_FOLD_MIN = 5; // runs of 5+ unchanged lines fold into an expandable row
const ICON_DIFF_WARN = `<span class="diff-verdict-icon" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 2.5 19.5h19L12 3Z"/><path d="M12 9v5"/><path d="M12 17.5h.01"/></svg></span>`;

function diffSeverityClass(sev) {
  return sev === "HIGH" ? "risk-high" : sev === "MEDIUM" ? "risk-medium" : "risk-info";
}

function diffSeverityRank(sev) {
  return DIFF_RISK_SEVERITY_RANK[sev] ?? 9;
}

function getDiffChangedFiles(preview) {
  return (preview?.files || []).filter((f) => f.status !== "unchanged");
}

function getDiffFileRisks(preview, filePath) {
  return (preview?.risks || []).filter((r) => r.file === filePath);
}

function diffRiskLevelForFile(risks) {
  if (!risks || risks.length === 0) return "";
  let best = risks[0];
  for (const r of risks) {
    if (diffSeverityRank(r.severity) < diffSeverityRank(best.severity)) best = r;
  }
  return diffSeverityClass(best.severity);
}

function isNarrowDiffViewport() {
  return typeof window.matchMedia === "function" && window.matchMedia("(max-width: 760px)").matches;
}

function pickDefaultDiffFile(preview) {
  const changed = getDiffChangedFiles(preview);
  if (!changed.length) return null;
  const risks = preview.risks || [];
  let bestPath = null;
  let bestRank = Infinity;
  for (const f of changed) {
    for (const r of risks) {
      if (r.file !== f.path) continue;
      const rank = diffSeverityRank(r.severity);
      if (rank < bestRank) {
        bestRank = rank;
        bestPath = f.path;
      }
    }
  }
  return bestPath || changed[0].path;
}

function diffPathParts(p) {
  const idx = p.lastIndexOf("/");
  return idx >= 0 ? { dir: p.slice(0, idx + 1), name: p.slice(idx + 1) } : { dir: "", name: p };
}

function diffPathTextHtml(text) {
  // Allow line breaks after path separators/underscores/dots instead of mid-word.
  return esc(text).replace(/([\/_.-])/g, "$1<wbr>");
}

function announceDiffStatus(message) {
  const el = $("#diff-sr-status");
  if (!el) return;
  el.textContent = "";
  requestAnimationFrame(() => {
    el.textContent = message;
  });
}

function diffRiskAnnouncement(p) {
  const high = p.summary?.riskHigh ?? 0;
  const medium = p.summary?.riskMedium ?? 0;
  const info = p.summary?.riskInfo ?? 0;
  if (high > 0) return `发现 ${high} 项高风险${medium + info > 0 ? `，另有 ${medium + info} 项提示` : ""}`;
  if (medium > 0) return `${medium} 项风险需留意${info > 0 ? `，另有 ${info} 项提示` : ""}`;
  if (info > 0) return `${info} 项提示`;
  return "增量风险审计通过";
}

function announceDiffFile(path) {
  const preview = diffPreviewState.preview;
  if (!preview) return;
  const file = getDiffChangedFiles(preview).find((f) => f.path === path);
  if (!file) return;
  const meta = DIFF_STATUS_META[file.status] ?? { label: file.status };
  const risks = getDiffFileRisks(preview, path);
  const riskNote = risks.length ? `，${risks.length} 项风险提示` : "";
  announceDiffStatus(
    `已显示 ${file.path}，${meta.label}，新增 ${file.addedLines} 行，删除 ${file.removedLines} 行${riskNote}`
  );
}

function linkifyReleaseNotes(text) {
  const raw = String(text ?? "");
  const urlRe = /https?:\/\/[^\s<>"']+/g;
  let out = "";
  let last = 0;
  for (const m of raw.matchAll(urlRe)) {
    const idx = m.index ?? 0;
    out += esc(raw.slice(last, idx));
    const url = m[0];
    const safe = safeUrl(url);
    out += safe !== "#" ? `<a href="${esc(safe)}" target="_blank" rel="noreferrer">${esc(url)}</a>` : esc(url);
    last = idx + url.length;
  }
  out += esc(raw.slice(last));
  return out;
}

function renderDiffHeader(p) {
  const verJump = p.remoteVersion
    ? `${p.localVersion ? p.localVersion + " → " : ""}${p.remoteVersion}`
    : p.remoteCommitSha;
  $("#diff-sub-badges").innerHTML = `
    <span class="pill" style="font-family:var(--font-mono)">${esc(p.repo)}${p.subpath ? "/" + esc(p.subpath) : ""}</span>
    <span class="pill trigger-auto">${p.trackUsed === "release" ? "Release 正式版" : "main 分支"}</span>
    <span class="pill" style="font-family:var(--font-mono)">${esc(verJump)}</span>
    ${p.releaseUrl ? `<a href="${esc(safeUrl(p.releaseUrl))}" target="_blank" rel="noreferrer" class="btn-link">Release ↗</a>` : ""}
  `;
}

function renderDiffVerdict(p) {
  const s = p.summary || {};
  const high = s.riskHigh ?? 0;
  const medium = s.riskMedium ?? 0;
  const info = s.riskInfo ?? 0;
  let cls = "is-ok";
  let icon = ICON_CHECK_CIRCLE;
  let label = "增量风险审计通过";
  if (high > 0) {
    cls = "is-danger";
    icon = ICON_DIFF_WARN;
    label = `风险审计：${high} 项高风险${medium + info > 0 ? ` · ${medium + info} 项其他提示` : ""}`;
  } else if (medium > 0) {
    cls = "is-warn";
    icon = ICON_DIFF_WARN;
    label = `风险审计：${medium} 项需留意${info > 0 ? ` · ${info} 项提示` : ""}`;
  } else if (info > 0) {
    cls = "is-warn";
    icon = ICON_DIFF_WARN;
    label = `风险审计：${info} 项提示`;
  }
  const parts = [`<span class="diff-verdict-main">${icon}<span>${esc(label)}</span></span>`];
  parts.push(`<span class="diff-verdict-stat">${s.added ?? 0} 新增 · ${s.modified ?? 0} 修改 · ${s.removed ?? 0} 移除</span>`);
  parts.push(
    `<span class="diff-verdict-stat"><span class="add">+${s.totalAddedLines ?? 0}</span> <span class="del">-${s.totalRemovedLines ?? 0}</span> 行</span>`
  );
  if ((s.newScriptsCount ?? 0) > 0) {
    parts.push(`<span class="diff-verdict-stat diff-verdict-warn">新增 ${s.newScriptsCount} 个脚本</span>`);
  }
  if (p.remoteCommitDate) {
    parts.push(`<span class="diff-verdict-stat diff-verdict-meta">上游提交 ${esc(String(p.remoteCommitDate).slice(0, 10))}</span>`);
  }
  if (typeof p.staleDays === "number" && p.staleDays >= 180) {
    parts.push(`<span class="diff-verdict-stat diff-verdict-warn">已 ${p.staleDays} 天未更新</span>`);
  }
  if ((s.unchanged ?? 0) > 0) {
    parts.push(`<span class="diff-verdict-stat diff-verdict-meta">${s.unchanged} 个未变更</span>`);
  }
  const el = $("#diff-verdict");
  el.hidden = false;
  el.className = `diff-verdict ${cls}`;
  el.innerHTML = parts.join("");
}

function renderDiffLocalWarning(p) {
  const el = $("#diff-local-warning");
  if (p.localModified) {
    el.hidden = false;
    el.innerHTML = `<strong>检测到本地改动：</strong>左栏「本地当前」包含你本地的修改，右栏「升级后」为远端新版本；升级会先保存回滚快照，再覆盖本地文件。`;
  } else {
    el.hidden = true;
    el.innerHTML = "";
  }
}

function renderDiffNotes(p) {
  const wrap = $("#diff-notes-wrap");
  const body = $("#diff-release-notes");
  const notes = p.releaseNotes && p.releaseNotes.trim();
  if (notes) {
    wrap.hidden = false;
    wrap.open = false;
    body.innerHTML = linkifyReleaseNotes(notes);
  } else {
    wrap.hidden = true;
    wrap.open = false;
    body.innerHTML = "";
  }
}

function renderDiffSidebar(p) {
  const changed = getDiffChangedFiles(p);
  const listEl = $("#diff-file-list");
  $("#diff-sidebar-count").textContent = `${changed.length} 个`;
  if (!changed.length) {
    listEl.innerHTML = `<div class="diff-sidebar-empty">没有改动的文件</div>`;
  } else {
    listEl.innerHTML = changed
      .map((f) => {
        const meta = DIFF_STATUS_META[f.status] ?? { label: f.status, dot: "" };
        const parts = diffPathParts(f.path);
        const fRisks = getDiffFileRisks(p, f.path);
        const riskCls = diffRiskLevelForFile(fRisks);
        const riskBadge = fRisks.length
          ? `<span class="diff-risk-badge ${riskCls}" title="${esc(fRisks.map((r) => r.summary).join("；"))}">⚠ ${fRisks.length}</span>`
          : "";
        const active = f.path === diffPreviewState.selectedFile;
        return `
          <button type="button" class="diff-file-item ${active ? "is-active" : ""}" data-diff-file="${esc(f.path)}" aria-current="${active ? "true" : "false"}" title="${esc(f.path)}">
            <span class="diff-file-dot ${meta.dot}" aria-hidden="true"></span>
            <span class="diff-file-body">
              <span class="diff-file-path">${parts.dir ? `<span class="dir">${diffPathTextHtml(parts.dir)}</span>` : ""}<span class="name">${diffPathTextHtml(parts.name)}</span></span>
              <span class="diff-file-sub">
                <span>${esc(meta.label)}</span>
                ${f.addedLines > 0 ? `<span class="add">+${f.addedLines}</span>` : ""}
                ${f.removedLines > 0 ? `<span class="del">-${f.removedLines}</span>` : ""}
                ${f.isScript ? `<span class="script-tag">脚本</span>` : ""}
                ${f.isBinary ? `<span class="script-tag">二进制</span>` : ""}
              </span>
            </span>
            ${riskBadge}
          </button>`;
      })
      .join("");
  }
  const footParts = [];
  if ((p.summary?.unchanged ?? 0) > 0) {
    footParts.push(`另有 ${p.summary.unchanged} 个未变更文件未列出`);
  }
  for (const r of p.risks || []) {
    if (changed.some((f) => f.path === r.file)) continue;
    footParts.push(`<span class="diff-sidebar-global-risk ${diffSeverityClass(r.severity)}">⚠ ${esc(r.summary)}</span>`);
  }
  const footEl = $("#diff-sidebar-foot");
  footEl.hidden = footParts.length === 0;
  footEl.innerHTML = footParts.join("");
}

function renderDiffFileHead(file) {
  const headEl = $("#diff-file-head");
  if (!file) {
    headEl.innerHTML = "";
    return;
  }
  const meta = DIFF_STATUS_META[file.status] ?? { label: file.status };
  const statusPillCls = file.status === "added" ? "tool-on" : file.status === "removed" ? "danger" : "";
  const canSplit =
    file.status === "modified" && !file.isBinary && Array.isArray(file.lines) && file.lines.length > 0;
  const narrow = isNarrowDiffViewport();
  const counts = [];
  if (file.addedLines > 0) counts.push(`<span class="add">+${file.addedLines}</span>`);
  if (file.removedLines > 0) counts.push(`<span class="del">-${file.removedLines}</span>`);
  const toggle =
    canSplit && !narrow
      ? `<div class="diff-view-toggle" role="group" aria-label="差异视图模式">
          <button type="button" data-diff-view="split" aria-pressed="${diffPreviewState.viewMode === "split"}">并排</button>
          <button type="button" data-diff-view="unified" aria-pressed="${diffPreviewState.viewMode === "unified"}">统一</button>
        </div>`
      : "";
  headEl.innerHTML = `
    <span class="pill ${statusPillCls}">${esc(meta.label)}</span>
    <span class="diff-file-head-path">${diffPathTextHtml(file.path)}</span>
    ${counts.length ? `<span class="diff-file-head-counts">${counts.join(" ")}</span>` : ""}
    ${file.isScript ? `<span class="pill warn">脚本</span>` : ""}
    ${file.isBinary ? `<span class="pill">二进制</span>` : ""}
    ${toggle}
  `;
}

function renderDiffFileRisks(risks) {
  const el = $("#diff-file-risks");
  if (!risks || risks.length === 0) {
    el.hidden = true;
    el.innerHTML = "";
    return;
  }
  el.hidden = false;
  el.innerHTML = risks
    .map((r) => {
      const sevCls = diffSeverityClass(r.severity);
      const cat = DIFF_RISK_CATEGORY_LABELS[r.category] ?? r.category;
      const pillCls = r.severity === "HIGH" ? "danger" : r.severity === "MEDIUM" ? "warn" : "";
      const loc = r.line ? `第 ${r.line} 行` : "整个文件";
      const jumpText = r.line ? "定位 ↓" : "查看文件 ↑";
      return `
        <button type="button" class="diff-file-risk ${sevCls}" data-diff-jump-line="${r.line ?? ""}">
          <span class="diff-file-risk-head">
            <span class="pill ${pillCls}">${esc(r.severity)}</span>
            <span class="diff-file-risk-cat">${esc(cat)}</span>
            <span class="diff-file-risk-summary">${esc(r.summary)}</span>
            <span class="diff-file-risk-loc">${loc}</span>
            <span class="diff-risk-jump">${jumpText}</span>
          </span>
          <code class="diff-file-risk-code">${esc(r.snippet)}</code>
        </button>`;
    })
    .join("");
}

function isHighSurrogateCode(code) {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogateCode(code) {
  return code >= 0xdc00 && code <= 0xdfff;
}

function diffWordBounds(a, b) {
  const minLen = Math.min(a.length, b.length);
  let p = 0;
  while (p < minLen && a.charCodeAt(p) === b.charCodeAt(p)) p++;
  let s = 0;
  while (s < minLen - p && a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)) s++;
  if (p > 0 && isHighSurrogateCode(a.charCodeAt(p - 1))) p--;
  if (s > 0 && isLowSurrogateCode(a.charCodeAt(a.length - s))) s--;
  return { p, s };
}

function diffWordHtml(text, p, s, markClass) {
  const end = text.length - s;
  if (end <= p) return esc(text);
  return `${esc(text.slice(0, p))}<mark class="${markClass}">${esc(text.slice(p, end))}</mark>${esc(text.slice(end))}`;
}

function buildDiffBlocks(file) {
  const lines = Array.isArray(file.lines) ? file.lines : [];
  const expanded = diffPreviewState.expandedGaps;
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const cur = lines[i];
    if (cur.type === "gap") {
      blocks.push({ kind: "gap", count: cur.oldCount ?? cur.newCount ?? 0 });
      i++;
      continue;
    }
    if (cur.type === "eq") {
      let j = i;
      while (j < lines.length && lines[j].type === "eq") j++;
      const count = j - i;
      const start = cur.oldNum ?? cur.newNum ?? i + 1;
      const key = `${file.path}:${start}`;
      if (count >= DIFF_EQ_FOLD_MIN && !expanded.has(key)) {
        blocks.push({ kind: "fold", count, key });
      } else {
        const rows = [];
        for (let k = i; k < j; k++) rows.push({ old: lines[k], new: lines[k] });
        blocks.push({ kind: "rows", rows });
      }
      i = j;
      continue;
    }
    const dels = [];
    const adds = [];
    let j = i;
    while (j < lines.length && (lines[j].type === "del" || lines[j].type === "add")) {
      if (lines[j].type === "del") dels.push(lines[j]);
      else adds.push(lines[j]);
      j++;
    }
    const rows = [];
    const n = Math.max(dels.length, adds.length);
    for (let k = 0; k < n; k++) rows.push({ old: dels[k] ?? null, new: adds[k] ?? null });
    blocks.push({ kind: "rows", rows, change: true });
    i = j;
  }
  return blocks;
}

function buildDiffRiskLineMap(risks) {
  const map = new Map();
  for (const r of risks || []) {
    if (!r.line) continue;
    const prev = map.get(r.line);
    if (!prev || diffSeverityRank(r.severity) < diffSeverityRank(prev)) map.set(r.line, r.severity);
  }
  return map;
}

function renderDiffNumCell(line, side, riskSev) {
  const sideCls = side === "new" ? "is-new" : "";
  if (!line) return `<span class="diff-num is-filler ${sideCls}" role="cell" aria-label="无"></span>`;
  const num = side === "old" ? line.oldNum : line.newNum;
  const typeCls = line.type === "add" ? "is-add" : line.type === "del" ? "is-del" : "is-eq";
  const riskMark =
    side !== "old" && riskSev
      ? `<span class="diff-risk-mark ${diffSeverityClass(riskSev)}" aria-hidden="true" title="${esc(riskSev)} 风险">!</span>`
      : "";
  return `<span class="diff-num ${typeCls} ${sideCls}" role="cell"><span class="diff-num-val">${num ?? ""}</span>${riskMark}</span>`;
}

function renderDiffCodeCell(line, side, textHtml) {
  const sideCls = side === "new" ? "is-new" : "";
  if (!line) return `<span class="diff-cell is-filler ${sideCls}" role="cell" aria-label="无"></span>`;
  const typeCls = line.type === "add" ? "is-add" : line.type === "del" ? "is-del" : "is-eq";
  const sign = line.type === "add" ? "+" : line.type === "del" ? "-" : " ";
  const srPrefix =
    line.type === "add"
      ? `<span class="sr-only">新增：</span>`
      : line.type === "del"
        ? `<span class="sr-only">删除：</span>`
        : "";
  const html = textHtml ?? esc(line.text);
  return `<span class="diff-cell ${typeCls} ${sideCls}" role="cell"><span class="diff-sign" aria-hidden="true">${sign}</span>${srPrefix}<span class="diff-text">${html}</span></span>`;
}

function diffRowClasses(base, riskSev, isChange) {
  return [base, isChange ? "is-change" : "", riskSev ? `is-risk-line ${diffSeverityClass(riskSev)}` : ""]
    .filter(Boolean)
    .join(" ");
}

function renderDiffSplitRow(row, riskMap) {
  const oldLine = row.old;
  const newLine = row.new;
  const paired = oldLine && newLine && oldLine.type === "del" && newLine.type === "add";
  let oldHtml = null;
  let newHtml = null;
  if (paired) {
    const { p, s } = diffWordBounds(oldLine.text, newLine.text);
    oldHtml = diffWordHtml(oldLine.text, p, s, "diff-word-del");
    newHtml = diffWordHtml(newLine.text, p, s, "diff-word-add");
  }
  const riskSev = newLine && newLine.newNum !== undefined ? riskMap.get(newLine.newNum) : undefined;
  const isChange = (oldLine && oldLine.type === "del") || (newLine && newLine.type === "add");
  const cls = diffRowClasses("diff-row", riskSev, isChange);
  const lineAttr = newLine && newLine.newNum !== undefined ? ` data-new-line="${newLine.newNum}"` : "";
  return `<div class="${cls}" role="row"${lineAttr}>${renderDiffNumCell(oldLine, "old", null)}${renderDiffCodeCell(oldLine, "old", oldHtml)}${renderDiffNumCell(newLine, "new", riskSev)}${renderDiffCodeCell(newLine, "new", newHtml)}</div>`;
}

function renderDiffUnifiedRow(oldLine, newLine, riskMap, oldHtml, newHtml) {
  const line = newLine ?? oldLine;
  if (!line) return "";
  const riskSev = newLine && newLine.newNum !== undefined ? riskMap.get(newLine.newNum) : undefined;
  const isChange = line.type === "del" || line.type === "add";
  const cls = diffRowClasses("diff-row is-unified", riskSev, isChange);
  const lineAttr = newLine && newLine.newNum !== undefined ? ` data-new-line="${newLine.newNum}"` : "";
  const oldNum = renderDiffNumCell(oldLine, "old", null);
  const newNum = renderDiffNumCell(newLine, "single", riskSev);
  const cell = renderDiffCodeCell(line, "single", newLine ? newHtml : oldHtml);
  return `<div class="${cls}" role="row"${lineAttr}>${oldNum}${newNum}${cell}</div>`;
}

function renderDiffUnifiedChangeBlock(rows, riskMap) {
  const dels = rows.map((r) => r.old).filter(Boolean);
  const adds = rows.map((r) => r.new).filter(Boolean);
  let html = "";
  for (let i = 0; i < dels.length; i++) {
    const other = adds[i];
    let htmlText = null;
    if (other) {
      const { p, s } = diffWordBounds(dels[i].text, other.text);
      htmlText = diffWordHtml(dels[i].text, p, s, "diff-word-del");
    }
    html += renderDiffUnifiedRow(dels[i], null, riskMap, htmlText, null);
  }
  for (let i = 0; i < adds.length; i++) {
    const other = dels[i];
    let htmlText = null;
    if (other) {
      const { p, s } = diffWordBounds(other.text, adds[i].text);
      htmlText = diffWordHtml(adds[i].text, p, s, "diff-word-add");
    }
    html += renderDiffUnifiedRow(null, adds[i], riskMap, null, htmlText);
  }
  return html;
}

function renderDiffSingleRows(rows, file, riskMap) {
  const removed = file.status === "removed";
  return rows
    .map((row) => {
      const line = removed ? row.old : row.new;
      if (!line) return "";
      const riskSev = !removed && line.newNum !== undefined ? riskMap.get(line.newNum) : undefined;
      const isChange = line.type === "del" || line.type === "add";
      const cls = diffRowClasses("diff-row is-single", riskSev, isChange);
      const lineAttr = !removed && line.newNum !== undefined ? ` data-new-line="${line.newNum}"` : "";
      const numSide = removed ? "old" : "single";
      return `<div class="${cls}" role="row"${lineAttr}>${renderDiffNumCell(line, numSide, riskSev)}${renderDiffCodeCell(line, "single", null)}</div>`;
    })
    .join("");
}

function renderDiffFoldRow(block, cols) {
  return `<div class="diff-fold-row" role="row"><div class="diff-fold-cell" role="cell" aria-colspan="${cols}"><button type="button" class="diff-fold" data-diff-expand="${esc(block.key)}" data-diff-expand-count="${block.count}">⋯ 展开 ${block.count} 行未变更 ⋯</button></div></div>`;
}

function renderDiffGapRow(block, cols) {
  return `<div class="diff-fold-row" role="row"><div class="diff-fold-cell" role="cell" aria-colspan="${cols}"><div class="diff-fold is-locked">⋯ 已折叠 ${block.count} 行未变更（文件较大）⋯</div></div></div>`;
}

function renderDiffViewerHtml(file, risks) {
  if (!file) return `<div class="empty-state">没有可显示的改动</div>`;
  const hunkLines = file.hunks || [];
  if (!Array.isArray(file.lines)) {
    const first = hunkLines[0] || "";
    if (file.isBinary || (hunkLines.length === 1 && first.startsWith("@@") && first.endsWith("@@"))) {
      const msg = first.replace(/^@@\s*/, "").replace(/\s*@@$/, "");
      return `<div class="diff-notice">${esc(msg || "二进制文件变更")}</div>`;
    }
    const legacyHtml = hunkLines
      .map((line) => {
        const cls = line.startsWith("@@") ? "hunk" : line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : "";
        return `<span class="diff-line ${cls}">${esc(line)}</span>`;
      })
      .join("");
    return `<pre class="diff-code">${legacyHtml}</pre>`;
  }

  const riskMap = buildDiffRiskLineMap(risks);
  const blocks = buildDiffBlocks(file);
  const singleCol = file.status === "added" || file.status === "removed";
  const useSplit = !singleCol && diffPreviewState.viewMode === "split" && !isNarrowDiffViewport();
  const cols = singleCol ? 2 : useSplit ? 4 : 3;
  let html = "";

  if (singleCol) {
    const label = file.status === "removed" ? "本地当前（升级后移除）" : "升级后（新增文件）";
    const numLabel = file.status === "removed" ? "本地当前行号" : "升级后行号";
    html += `<div class="diff-col-head diff-col-head-single" role="row"><span role="columnheader" aria-label="${numLabel}"></span><span role="columnheader">${label}</span></div>`;
    for (const block of blocks) {
      if (block.kind === "fold") html += renderDiffFoldRow(block, cols);
      else if (block.kind === "gap") html += renderDiffGapRow(block, cols);
      else html += renderDiffSingleRows(block.rows, file, riskMap);
    }
  } else if (useSplit) {
    html += `<div class="diff-col-head" role="row"><span role="columnheader" aria-label="本地当前行号"></span><span role="columnheader">本地当前</span><span role="columnheader" aria-label="升级后行号"></span><span role="columnheader">升级后</span></div>`;
    for (const block of blocks) {
      if (block.kind === "fold") html += renderDiffFoldRow(block, cols);
      else if (block.kind === "gap") html += renderDiffGapRow(block, cols);
      else html += block.rows.map((row) => renderDiffSplitRow(row, riskMap)).join("");
    }
  } else {
    html += `<div class="diff-col-head diff-col-head-unified" role="row"><span role="columnheader" aria-label="本地当前行号"></span><span role="columnheader" aria-label="升级后行号"></span><span role="columnheader">差异（本地当前 → 升级后）</span></div>`;
    for (const block of blocks) {
      if (block.kind === "fold") html += renderDiffFoldRow(block, cols);
      else if (block.kind === "gap") html += renderDiffGapRow(block, cols);
      else if (block.change) html += renderDiffUnifiedChangeBlock(block.rows, riskMap);
      else html += block.rows.map((row) => renderDiffUnifiedRow(row.old, row.new, riskMap)).join("");
    }
  }

  if (file.linesTruncated) {
    html += `<div class="diff-fold-row" role="row"><div class="diff-fold-cell" role="cell" aria-colspan="${cols}"><div class="diff-truncated">文件较长，仅显示部分差异（共 ${file.totalLineCount ?? "?"} 行差异）</div></div></div>`;
  }
  return `<div class="diff-table" role="table" aria-label="${esc(file.path)} 差异对照">${html}</div>`;
}

function scrollDiffToLine(line) {
  const viewer = $("#diff-viewer");
  if (!viewer) return false;
  let el = line ? viewer.querySelector(`[data-new-line="${line}"]`) : null;
  const matched = Boolean(el);
  if (!el) el = viewer.querySelector(".diff-row.is-change");
  if (!el) {
    viewer.scrollTop = 0;
    return false;
  }
  viewer.scrollTop = Math.max(0, el.offsetTop - 48);
  if (!matched) return false;
  viewer.querySelectorAll(".is-flash").forEach((n) => n.classList.remove("is-flash"));
  void el.offsetWidth;
  el.classList.add("is-flash");
  return true;
}

function scrollDiffToTarget(risks) {
  const withLine = (risks || []).filter((r) => typeof r.line === "number").sort((a, b) => a.line - b.line);
  scrollDiffToLine(withLine.length ? withLine[0].line : 0);
}

function renderDiffFileView(opts = {}) {
  const preview = diffPreviewState.preview;
  if (!preview) return;
  const changed = getDiffChangedFiles(preview);
  const file = changed.find((f) => f.path === diffPreviewState.selectedFile) || null;
  const risks = file ? getDiffFileRisks(preview, file.path) : [];
  renderDiffFileHead(file);
  renderDiffFileRisks(risks);
  const viewer = $("#diff-viewer");
  const prevScroll = opts.preserveScroll ? viewer.scrollTop : 0;
  viewer.setAttribute("aria-label", file ? `${file.path} 差异内容` : "差异内容");
  document.querySelectorAll("#diff-file-list .diff-file-item").forEach((btn) => {
    const active = btn.dataset.diffFile === diffPreviewState.selectedFile;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-current", active ? "true" : "false");
  });
  if (!changed.length) {
    $("#diff-file-head").innerHTML = "";
    $("#diff-file-risks").hidden = true;
    $("#diff-file-risks").innerHTML = "";
    viewer.innerHTML = `<div class="empty-state">本地文件与远端目标版本内容完全一致。</div>`;
    return;
  }
  viewer.innerHTML = renderDiffViewerHtml(file, risks);
  if (opts.preserveScroll) {
    viewer.scrollTop = prevScroll;
  } else {
    scrollDiffToTarget(risks);
  }
}

function selectDiffFile(path) {
  if (!diffPreviewState.preview || diffPreviewState.selectedFile === path) return;
  diffPreviewState.selectedFile = path;
  renderDiffFileView();
  announceDiffFile(path);
}

async function openDiffPreviewModal(skillName, force = false) {
  const reqSeq = ++diffPreviewState.reqSeq;
  diffPreviewState.skill = skillName;
  diffPreviewState.force = force;
  diffPreviewState.preview = null;
  diffPreviewState.selectedFile = null;
  diffPreviewState.expandedGaps = new Set();
  const dlg = $("#diff-dialog");
  $("#diff-title").textContent = `查看变更 · ${skillName}`;
  $("#diff-sub-badges").innerHTML = "";
  const verdictEl = $("#diff-verdict");
  verdictEl.hidden = false;
  verdictEl.className = "diff-verdict";
  verdictEl.innerHTML = "";
  $("#diff-local-warning").hidden = true;
  $("#diff-local-warning").innerHTML = "";
  const notesWrap = $("#diff-notes-wrap");
  notesWrap.hidden = true;
  notesWrap.open = false;
  $("#diff-release-notes").innerHTML = "";
  const errorEl = $("#diff-error");
  errorEl.hidden = true;
  errorEl.innerHTML = "";
  $("#diff-workspace").hidden = true;
  $("#diff-file-list").innerHTML = "";
  $("#diff-sidebar-count").textContent = "";
  $("#diff-sidebar-foot").hidden = true;
  $("#diff-sidebar-foot").innerHTML = "";
  $("#diff-file-head").innerHTML = "";
  $("#diff-file-risks").hidden = true;
  $("#diff-file-risks").innerHTML = "";
  $("#diff-viewer").innerHTML = "";
  $("#diff-content").hidden = true;
  $("#diff-loading").hidden = false;
  const applyBtn = $("#diff-apply-btn");
  applyBtn.disabled = true;
  applyBtn.className = force ? "btn btn-danger" : "btn btn-primary";
  applyBtn.textContent = force ? "先备份并覆盖升级" : "确认升级";
  diffPreviewState.needsRiskAck = false;
  $("#diff-risk-ack-wrap").hidden = true;
  $("#diff-risk-ack").checked = false;
  dlg.setAttribute("aria-busy", "true");
  dlg.showModal();
  announceDiffStatus("正在对比远端文件并扫描新增变更风险…");

  try {
    const data = await api("/api/update-preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      timeoutMs: 120000,
      body: JSON.stringify({ name: skillName }),
    });
    if (reqSeq !== diffPreviewState.reqSeq || !dlg.open) return;
    const p = data.preview;
    diffPreviewState.preview = p;
    renderDiffHeader(p);
    renderDiffVerdict(p);
    renderDiffLocalWarning(p);
    renderDiffNotes(p);
    diffPreviewState.selectedFile = pickDefaultDiffFile(p);
    renderDiffSidebar(p);
    $("#diff-loading").hidden = true;
    $("#diff-content").hidden = false;
    $("#diff-workspace").hidden = false;
    renderDiffFileView();
    dlg.setAttribute("aria-busy", "false");
    const s = p.summary || {};
    const fileNote = diffPreviewState.selectedFile ? `，当前显示 ${diffPreviewState.selectedFile}` : "，本地与远端内容一致";
    announceDiffStatus(
      `变更预览已生成：${s.added ?? 0} 个新增、${s.modified ?? 0} 个修改、${s.removed ?? 0} 个移除；${diffRiskAnnouncement(p)}${fileNote}`
    );

    if (p.localModified && !force) {
      diffPreviewState.force = true;
      applyBtn.className = "btn btn-danger";
      applyBtn.textContent = "先备份并覆盖升级（检测到本地改动）";
    }
    // Risk gate: HIGH findings or newly added production scripts require explicit acknowledgement
    const needsAck = (p.summary?.riskHigh ?? 0) > 0 || (p.risks || []).some((r) => r.category === "new-script-file");
    diffPreviewState.needsRiskAck = needsAck;
    if (needsAck) {
      $("#diff-risk-ack-wrap").hidden = false;
      $("#diff-risk-ack").checked = false;
      applyBtn.disabled = true;
    } else {
      applyBtn.disabled = false;
    }
  } catch (err) {
    if (reqSeq !== diffPreviewState.reqSeq || !dlg.open) return;
    $("#diff-loading").hidden = true;
    $("#diff-content").hidden = false;
    verdictEl.hidden = true;
    $("#diff-local-warning").hidden = true;
    notesWrap.hidden = true;
    $("#diff-workspace").hidden = true;
    errorEl.hidden = false;
    dlg.setAttribute("aria-busy", "false");
    announceDiffStatus(`无法生成 Diff 预览：${err.message}`);
    errorEl.innerHTML = `
      <div class="empty-state">
        无法生成 Diff 预览：${esc(err.message)}
        <div style="margin-top:12px"><button type="button" class="btn btn-primary btn-sm" id="diff-retry-btn">重试生成预览</button></div>
      </div>
    `;
    applyBtn.disabled = true;
    applyBtn.textContent = "预览失败，无法升级";
    $("#diff-retry-btn")?.addEventListener("click", () => {
      openDiffPreviewModal(skillName, diffPreviewState.force);
    });
  }
}

async function runRollbackSnapshot(snapshotId, skillName) {
  let plan = null;
  try {
    const planData = await api("/api/rollback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ snapshotId, planOnly: true }),
    });
    plan = planData.plan;
  } catch {
    plan = null;
  }
  const removeList = plan?.filesToRemove?.length
    ? `\n将删除 ${plan.filesToRemove.length} 个快照外文件：${plan.filesToRemove.slice(0, 8).join(", ")}${plan.filesToRemove.length > 8 ? " 等" : ""}`
    : "";
  const scopeNote = plan?.copyLabel
    ? `仅恢复此副本（${plan.copyLabel}），其余副本不变。`
    : plan?.sameBatchSnapshotIds?.length > 1
      ? `同批共 ${plan.sameBatchSnapshotIds.length} 个副本快照，本次仅恢复此副本。`
      : "";
  const ok = await confirmAction({
    title: `确认将「${skillName}」回滚到此快照？`,
    desc: plan
      ? `快照 ID：${snapshotId}。将恢复 ${plan.filesToRestore ?? 0} 个文件到 ${plan.targetDir ?? ""}。${removeList}${scopeNote ? `\n${scopeNote}` : ""}`
      : `快照 ID：${snapshotId}。回滚会还原快照时的文件状态，并自动移除升级后多出来的非私有文件。`,
    note: "双保险机制：回滚前会自动把当前版本再次备份为 pre-rollback 快照，同时完整保留 config/servers.json 等本地私有配置。",
    danger: true,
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
    invalidateUpdatesFor([skillName]);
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
  const allAgents = state.report?.agents || [];
  const detected = allAgents.filter((a) => a.detected);
  const others = detected.length > 0 ? allAgents.filter((a) => !a.detected) : [];

  const primaryList = detected.length > 0 ? detected : allAgents;
  const defaults = new Set();
  if (state.installTargetAgent) {
    defaults.add(state.installTargetAgent);
  } else {
    const withActive = primaryList.filter((a) => a.activeCount > 0);
    for (const a of withActive.length > 0 ? withActive : primaryList) {
      defaults.add(a.id);
    }
    if (defaults.size === 0) defaults.add("agents");
  }

  const chipHtml = (a, checked) => `
    <label class="agent-check-chip" title="${esc(formatAgentTooltip(a))}">
      <input type="checkbox" data-inst-agent="${esc(a.id)}" value="${esc(a.id)}" ${checked ? "checked" : ""} />
      <span class="agent-check-dot" style="background:${esc(a.color)}" aria-hidden="true"></span>
      <span>${esc(a.label)}</span>
    </label>
  `;

  const mainBox = $("#inst-agent-checks");
  if (mainBox) {
    mainBox.innerHTML = primaryList.map((a) => chipHtml(a, defaults.has(a.id))).join("");
  }

  const otherFold = $("#inst-other-agents-fold");
  const otherSummary = $("#inst-other-agents-summary");
  const otherBox = $("#inst-other-agent-checks");
  if (otherFold && otherBox) {
    if (others.length > 0) {
      otherFold.hidden = false;
      otherFold.open = false;
      if (otherSummary) otherSummary.textContent = `显示本机未检测到的其他 AI 工具 (${others.length})`;
      otherBox.innerHTML = others.map((a) => chipHtml(a, defaults.has(a.id))).join("");
    } else {
      otherFold.hidden = true;
      otherBox.innerHTML = "";
    }
  }
}

const installSearchState = { seq: 0 };

async function runInstallSearch(e) {
  e.preventDefault();
  const q = $("#install-search-input").value.trim();
  if (!q) {
    showToast("请输入技能名或 GitHub 链接");
    $("#install-search-input").focus();
    return;
  }
  const reqSeq = ++installSearchState.seq;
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
    if (reqSeq !== installSearchState.seq) return;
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
                仓库：<a href="${esc(safeUrl(item.url))}" target="_blank" rel="noreferrer" class="btn-link">${esc(item.repo)} ↗</a>
                ${desc ? " · " + esc(desc) : ""}
              </p>
            </div>
            <button type="button" class="btn btn-primary btn-sm" data-open-install-preview="${esc(item.repo)}" data-preview-skill="${esc(item.skillId)}">预检并安装</button>
          </div>
        `;
      })
      .join("");
  } catch (err) {
    if (reqSeq !== installSearchState.seq) return;
    listEl.innerHTML = `<div class="empty-state">检索失败：${esc(err.message)}</div>`;
  } finally {
    if (reqSeq === installSearchState.seq) {
      btn.disabled = false;
      btn.textContent = "搜索技能";
    }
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
      timeoutMs: 120000,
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
  const agents = Array.from(
    document.querySelectorAll("#install-preview-dialog input[data-inst-agent]:checked")
  ).map((el) => el.value);
  if (agents.length === 0) {
    showToast("请至少选择一个目标 AI 工具");
    return;
  }
  const reqSeq = installPreviewState.reqSeq;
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
    if (reqSeq === installPreviewState.reqSeq) {
      installPreviewState.installing = false;
      installPreviewState.reqSeq++;
      const dlg = $("#install-preview-dialog");
      if (dlg.open) dlg.close();
    }
    renderAll();
    showToast(data.result?.message || `已安装「${p.skillName}」`);
  } catch (err) {
    showToast(`安装失败：${err.message}`);
    if (reqSeq === installPreviewState.reqSeq) {
      btn.textContent = installPreviewState.hasExactOverlap
        ? "先备份并覆盖安装"
        : installPreviewState.needsRiskAck
          ? "确认知晓风险并安装"
          : "确认安装";
    }
  } finally {
    if (reqSeq === installPreviewState.reqSeq) {
      installPreviewState.installing = false;
      syncInstallConfirmButton();
    }
  }
}

async function runDoctorFixAll() {
  const items = getAutoFixableDefects();
  if (items.length === 0) return;
  const ok = await confirmAction({
    title: `确认自动修复 ${items.length} 处体检问题？`,
    desc: "将直接修改对应技能的 SKILL.md（仅限去 BOM、文件名大小写规范两类安全问题）。",
    note: "修复前会为每个技能目录自动保存回滚快照，修复后会刷新更新基线哈希，不影响后续正常升级。",
    okText: `确认修复 (${items.length})`,
  });
  if (!ok) return;
  const btn = $("#btn-doctor-fix-all-top");
  btn.disabled = true;
  btn.textContent = "修复中...";
  try {
    const data = await api("/api/doctor-fix", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items, confirmed: true }),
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
    if (chkAll) {
      chkAll.checked = false;
      chkAll.indeterminate = false;
    }
    updateBatchDock();
    if (state.filter === "stashed" || state.filter === "cold" || state.filter === "untracked") {
      state.filter = "all";
      applySkillsFilterUI();
    }
  }
  state.agent = agent;
  document.querySelectorAll("#fav-agents .fav-tile, #extra-agents-list .extra-agent-btn").forEach((t) =>
    t.classList.toggle("active", t.dataset.agent === agent)
  );
  if (targetView) switchView(targetView);
  else {
    syncRouteHash("replace");
    renderHeaderMetaAndFilters();
    renderSkillsList();
  }
}

$("#fav-agents")?.addEventListener("click", (e) => {
  const tile = e.target.closest("[data-agent]");
  if (tile) selectAgentSpace(tile.dataset.agent);
});
$("#extra-agents-list")?.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-agent]");
  if (btn) selectAgentSpace(btn.dataset.agent);
});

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
$("#theme-dots")?.addEventListener("keydown", (e) => {
  const btns = Array.from(document.querySelectorAll("#theme-dots .space-dot-btn"));
  const idx = btns.findIndex((b) => b === document.activeElement);
  if (idx < 0) return;
  let nextIdx = null;
  if (e.key === "ArrowRight" || e.key === "ArrowDown") nextIdx = (idx + 1) % btns.length;
  else if (e.key === "ArrowLeft" || e.key === "ArrowUp") nextIdx = (idx - 1 + btns.length) % btns.length;
  else if (e.key === "Home") nextIdx = 0;
  else if (e.key === "End") nextIdx = btns.length - 1;
  if (nextIdx === null) return;
  e.preventDefault();
  const target = btns[nextIdx];
  setArcTheme(target.dataset.theme);
  target.focus();
});

$("#meta-goto-active").addEventListener("click", () => {
  state.filter = "active";
  applySkillsFilterUI();
  switchView("skills");
});
$("#meta-goto-stashed").addEventListener("click", () => {
  const scope = getSpaceScope();
  if (scope.isScoped && scope.stashedCount > 0) {
    state.filter = "stashed";
    applySkillsFilterUI();
    renderHeaderMetaAndFilters();
    renderSkillsList();
  } else {
    switchView("stashed");
  }
});
$("#meta-goto-updates").addEventListener("click", () => switchView("updates"));
$("#meta-goto-doctor").addEventListener("click", () => switchView("doctor"));

$("#open-cmd").addEventListener("click", openCmdPalette);
$("#onboarding-dismiss")?.addEventListener("click", () => {
  try {
    localStorage.setItem(ONBOARDING_KEY, "1");
  } catch {}
  syncOnboardingCard();
});
$("#onboarding-card")?.addEventListener("click", (e) => {
  const go = e.target.closest("[data-onboarding-go]");
  if (!go) return;
  const target = go.dataset.onboardingGo;
  if (target === "updates") {
    switchView("updates");
    runCheckUpdates(false);
  } else if (target === "doctor") {
    switchView("doctor");
  } else if (target === "install") {
    switchView("install");
  } else if (target === "tour") {
    startTour();
  }
});
function openAboutDialog() {
  const dlg = $("#about-dialog");
  if (dlg && !dlg.open) dlg.showModal();
}
$("#open-about")?.addEventListener("click", openAboutDialog);
$("#about-close")?.addEventListener("click", () => $("#about-dialog")?.close());
$("#about-close-x")?.addEventListener("click", () => $("#about-dialog")?.close());
$("#about-dialog")?.addEventListener("click", (e) => {
  if (e.target.id === "about-dialog") e.target.close();
});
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
    document.querySelectorAll("#cmd-list .cmd-item").forEach((el, i) => {
      el.classList.toggle("active", i === idx);
      el.setAttribute("aria-selected", String(i === idx));
    });
    $("#cmd-input")?.setAttribute("aria-activedescendant", `cmd-opt-${idx}`);
  }
});

$("#drawer-close").addEventListener("click", closeDrawer);
$("#peek-modal").addEventListener("click", (e) => { if (e.target.id === "peek-modal") closeDrawer(); });

document.addEventListener("keydown", (e) => {
  const tag = document.activeElement?.tagName;
  const inInput = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
    if (document.querySelector("dialog[open]")) return;
    e.preventDefault();
    openCmdPalette();
  } else if (e.key === "/" && !inInput && state.view === "skills") {
    e.preventDefault();
    $("#search-input")?.focus();
  } else if (e.key === "Escape") {
    if (document.activeElement === $("#search-input") && $("#search-input").value) {
      $("#search-input").value = "";
      state.search = "";
      renderSkillsList();
      return;
    }
    // One layer at a time; native <dialog> handles its own Escape/cancel.
    if (document.querySelector("dialog[open]")) return;
    if ($("#cmd-modal")?.classList.contains("open")) {
      closeCmdPalette();
      return;
    }
    if (state.drawerSkill) {
      closeDrawer();
      return;
    }
    if ($("#arc-sidebar")?.classList.contains("is-mobile-open")) {
      closeMobileMenu(true);
    }
  }
});

function closeViewMenu() {
  const panel = $("#view-menu-panel");
  const btn = $("#view-menu-btn");
  if (panel) panel.hidden = true;
  btn?.setAttribute("aria-expanded", "false");
}

$("#status-filters").addEventListener("click", (e) => {
  const btn = e.target.closest(".arc-tab");
  if (!btn) return;
  state.filter = btn.dataset.filter;
  applySkillsFilterUI();
  renderSkillsList();
});

$("#more-filters").addEventListener("click", (e) => {
  const btn = e.target.closest(".arc-tab");
  if (!btn) return;
  state.filter = btn.dataset.filter;
  applySkillsFilterUI();
  closeViewMenu();
  renderSkillsList();
});

$("#view-menu-btn").addEventListener("click", (e) => {
  e.stopPropagation();
  const panel = $("#view-menu-panel");
  if (!panel) return;
  const open = panel.hidden;
  panel.hidden = !open;
  $("#view-menu-btn").setAttribute("aria-expanded", String(open));
});
$("#view-menu-panel").addEventListener("click", (e) => e.stopPropagation());
document.addEventListener("click", () => closeViewMenu());
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeViewMenu();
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

let searchDebounceTimer = 0;
$("#search-input").addEventListener("input", (e) => {
  const value = e.target.value;
  clearTimeout(searchDebounceTimer);
  searchDebounceTimer = setTimeout(() => {
    state.search = value;
    renderSkillsList();
  }, 120);
});
$("#sort-select").addEventListener("change", (e) => {
  state.sort = e.target.value;
  renderSkillsList();
});
$("#updates-segment-tabs")?.addEventListener("click", (e) => {
  const tab = e.target.closest("[data-updates-segment]");
  if (!tab) return;
  setUpdatesSegment(tab.dataset.updatesSegment);
});
$("#updates-segment-tabs")?.addEventListener("keydown", (e) => {
  const tabs = Array.from(document.querySelectorAll("#updates-segment-tabs .arc-tab"));
  const idx = tabs.findIndex((t) => t === document.activeElement);
  if (idx < 0) return;
  let nextIdx = null;
  if (e.key === "ArrowRight" || e.key === "ArrowDown") nextIdx = (idx + 1) % tabs.length;
  else if (e.key === "ArrowLeft" || e.key === "ArrowUp") nextIdx = (idx - 1 + tabs.length) % tabs.length;
  else if (e.key === "Home") nextIdx = 0;
  else if (e.key === "End") nextIdx = tabs.length - 1;
  if (nextIdx === null) return;
  e.preventDefault();
  const target = tabs[nextIdx];
  setUpdatesSegment(target.dataset.updatesSegment);
  target.focus();
});
setUpdatesSegment(state.updatesSegment, { skipHash: true });

$("#group-mode-toggle").addEventListener("click", (e) => {
  const btn = e.target.closest(".arc-tab");
  if (!btn) return;
  state.groupMode = btn.dataset.groupMode;
  applySkillsFilterUI();
  renderSkillsList();
});
$("#check-all").addEventListener("change", (e) => {
  const rows = getFilteredSkills();
  if (e.target.checked) rows.forEach((r) => state.selected.add(r.name));
  else rows.forEach((r) => state.selected.delete(r.name));
  e.target.indeterminate = false;
  renderSkillsList();
});

async function promptStashAllCold(forceGlobal = false) {
  const scope = getSpaceScope();
  const useScoped = !forceGlobal && scope.isScoped;
  const names = useScoped
    ? scope.coldActive.map((s) => s.name)
    : state.report.skills
        .filter((s) => s.activeAgents.length > 0 && (s.hits30d ?? 0) === 0)
        .map((s) => s.name);
  if (names.length === 0) return;
  const targetLabel = useScoped ? `「${getAgentMeta(scope.agentId).label}」中 ` : "";
  const ok = await confirmAction({
    title: `确认暂存${targetLabel}全部 ${names.length} 个近 30 天未使用的技能？`,
    desc: "它们将被移入暂存柜（不删任何文件），可降低模型触发干扰，随时可一键恢复。",
    items: names,
    note: "随时可在左侧「暂存柜」一键原样恢复。",
    okText: `确认暂存 (${names.length})`,
  });
  if (ok) toggleSkills("stash", names, useScoped ? [scope.agentId] : undefined);
}

$("#btn-stash-all-cold").addEventListener("click", () => promptStashAllCold(false));
$("#btn-hm-stash-cold").addEventListener("click", () => promptStashAllCold(true));
$("#btn-hm-view-cold")?.addEventListener("click", () => {
  state.filter = "cold";
  applySkillsFilterUI();
  switchView("skills");
});

$("#btn-restore-all-stashed").addEventListener("click", async () => {
  const scope = getSpaceScope();
  const useScoped = state.view === "skills" && scope.isScoped;
  const names = (useScoped ? scope.skills : state.report.skills)
    .filter((s) => (useScoped ? s.stashedAgents.includes(scope.agentId) : s.stashedAgents.length > 0))
    .map((s) => s.name);
  if (names.length === 0) return;
  const ok = await confirmAction({
    title: `确认恢复${useScoped ? `「${getAgentMeta(scope.agentId).label}」中` : ""}全部 ${names.length} 个已暂存技能？`,
    desc: "它们将原样恢复到各自的 AI 工具目录中。",
    items: names,
    okText: "确认恢复启用",
  });
  if (ok) toggleSkills("unstash", names, useScoped ? [scope.agentId] : undefined);
});

// User explicitly checked these items -> execute directly with 8s Toast Undo (no interrupting modal)
$("#btn-batch-stash").addEventListener("click", () => {
  const names = Array.from(state.selected);
  if (names.length === 0) return;
  const agents = state.view === "skills" && state.agent !== "all" ? [state.agent] : undefined;
  toggleSkills("stash", names, agents);
});
$("#btn-batch-unstash").addEventListener("click", () => {
  const names = Array.from(state.selected);
  if (names.length === 0) return;
  const agents = state.view === "skills" && state.agent !== "all" ? [state.agent] : undefined;
  toggleSkills("unstash", names, agents);
});
$("#btn-batch-clear").addEventListener("click", () => {
  state.selected.clear();
  $("#check-all").checked = false;
  renderSkillsList();
});

$("#btn-refresh").addEventListener("click", () => {
  const btn = $("#btn-refresh");
  if (!btn || btn.disabled) return;
  btn.disabled = true;
  animateSwap(
    $("#btn-refresh svg"),
    [{ transform: "rotate(0deg)" }, { transform: "rotate(360deg)" }],
    { duration: 420, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
  );
  loadScan({ force: true })
    .then(() => showToast("已重新扫描本机技能"))
    .catch((err) => {
      if (!state.report) renderInitialLoadError(err);
      showToast(`刷新失败：${err.message}`);
    })
    .finally(() => { btn.disabled = false; });
});
$("#btn-open-install").addEventListener("click", () => {
  switchView(state.view === "install" ? "skills" : "install");
});
$("#btn-heatmap-refresh-top").addEventListener("click", () => runRefreshTelemetry(false));
$("#btn-doctor-fix-all-top").addEventListener("click", runDoctorFixAll);
$("#btn-check-updates").addEventListener("click", () => runCheckUpdates(false));
$("#btn-update-all-top").addEventListener("click", () => {
  const names = state.updates
    .filter((u) => u.status === "update-available" && state.updatesSelected.has(u.name))
    .map((u) => u.name);
  if (names.length === 0) return;
  confirmBulkUpgrade(names);
});

let updatesSearchDebounceTimer = 0;
$("#updates-search-input")?.addEventListener("input", (e) => {
  const value = e.target.value;
  clearTimeout(updatesSearchDebounceTimer);
  updatesSearchDebounceTimer = setTimeout(() => {
    state.updatesQuery = value;
    renderUpdatesView();
  }, 120);
});

document.addEventListener("change", (e) => {
  const cb = e.target.closest?.("[data-upd-select], [data-upd-select-suite]");
  if (!cb) return;
  if (cb.dataset.updSelect) {
    if (cb.checked) state.updatesSelected.add(cb.dataset.updSelect);
    else state.updatesSelected.delete(cb.dataset.updSelect);
  } else {
    for (const u of visibleAvailInRepo(cb.dataset.updSelectSuite)) {
      if (cb.checked) state.updatesSelected.add(u.name);
      else state.updatesSelected.delete(u.name);
    }
  }
  syncUpdatesSelectionUI();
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
$("#bind-close-x")?.addEventListener("click", () => $("#bind-dialog").close());

$("#drawer-sync-btn").addEventListener("click", () => {
  if (state.drawerSkill) openSyncDialog(state.drawerSkill);
});
$("#sync-cancel").addEventListener("click", () => $("#sync-dialog").close());
$("#sync-close-x")?.addEventListener("click", () => $("#sync-dialog").close());
$("#sync-dialog").addEventListener("change", () => updateSyncConfirmState());
$("#sync-confirm-btn").addEventListener("click", applySyncCopy);
$("#sync-dialog").addEventListener("close", () => {
  syncDialogSkill = null;
  syncDialogPlan = null;
});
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
  $("#bind-repo").removeAttribute("aria-invalid");
  const __bs = $("#bind-submit-btn");
  if (__bs && bindState.pendingOverwriteKey) {
    __bs.textContent = "确认关联";
    __bs.className = "btn btn-primary";
  }
  bindState.detectedSubpath = null;
  bindState.manualEdited = false;
  bindState.pendingOverwriteKey = null;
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
  const unbindBtn = $("#bind-unbind-btn");
  if (!name || unbindBtn.disabled) return;
  unbindBtn.disabled = true;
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
  } finally {
    unbindBtn.disabled = false;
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
  // Overwrite guard: replacing an existing different binding needs an explicit
  // second confirmation inside the same dialog (stacked native dialogs are avoided).
  const currentSkill = state.report?.skills?.find((s) => s.name === name);
  const prevRepoFull = currentSkill?.source?.repo
    ? `${currentSkill.source.repo}${currentSkill.source.subpath ? "/" + currentSkill.source.subpath : ""}`
    : null;
  const newRepoMatch = repo.match(/github\.com\/([^/\s]+\/[^/\s]+)/i) || repo.match(/^([^/\s]+\/[^/\s]+)$/);
  const newRepoFull = newRepoMatch ? `${newRepoMatch[1]}${subpath ? "/" + subpath : ""}` : repo;
  const overwriteKey = `${prevRepoFull ?? ""}->${newRepoFull}`;
  if (prevRepoFull && prevRepoFull.toLowerCase() !== newRepoFull.toLowerCase()) {
    if (bindState.pendingOverwriteKey !== overwriteKey) {
      bindState.pendingOverwriteKey = overwriteKey;
      submitBtn.textContent = "再次点击确认覆盖关联";
      submitBtn.className = "btn btn-danger";
      showDetectStatus(
        `该技能已有来源：${prevRepoFull}。新来源将变为：${newRepoFull}。如确认覆盖，请再次点击「确认关联」。`,
        "warn"
      );
      return;
    }
    bindState.pendingOverwriteKey = null;
  }
  submitBtn.disabled = true;
  submitBtn.textContent = "处理中...";
  try {
    const data = await api("/api/bind", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      allowOkFalse: true,
      body: JSON.stringify({ name, repo, subpath, manualSubpath: bindState.manualEdited }),
    });
    if (data.needsSelection) {
      showDetectStatus(data.error, "warn");
      renderBindCandidates(data.candidates);
      return;
    }
    if (data.ok === false) {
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
    submitBtn.className = "btn btn-primary";
  }
});

$("#diff-cancel").addEventListener("click", () => $("#diff-dialog").close());
$("#diff-close-x").addEventListener("click", () => $("#diff-dialog").close());
$("#diff-risk-ack").addEventListener("change", (e) => {
  $("#diff-apply-btn").disabled = !e.target.checked;
});
$("#diff-apply-btn").addEventListener("click", () => {
  if (!diffPreviewState.skill) return;
  const riskAcknowledged = !diffPreviewState.needsRiskAck || $("#diff-risk-ack").checked;
  if (diffPreviewState.needsRiskAck && !riskAcknowledged) return;
  $("#diff-dialog").close();
  runApplyUpdates([diffPreviewState.skill], diffPreviewState.force, { riskAcknowledged });
});
$("#diff-dialog").addEventListener("click", (e) => {
  const fileBtn = e.target.closest("[data-diff-file]");
  if (fileBtn) {
    selectDiffFile(fileBtn.dataset.diffFile);
    return;
  }
  const expandBtn = e.target.closest("[data-diff-expand]");
  if (expandBtn) {
    const count = expandBtn.dataset.diffExpandCount || "";
    diffPreviewState.expandedGaps.add(expandBtn.dataset.diffExpand);
    renderDiffFileView({ preserveScroll: true });
    $("#diff-viewer").focus({ preventScroll: true });
    announceDiffStatus(count ? `已展开 ${count} 行未变更内容` : "已展开未变更内容");
    return;
  }
  const viewBtn = e.target.closest("[data-diff-view]");
  if (viewBtn) {
    const mode = viewBtn.dataset.diffView === "unified" ? "unified" : "split";
    if (mode !== diffPreviewState.viewMode) {
      diffPreviewState.viewMode = mode;
      renderDiffFileView({ preserveScroll: true });
      $("#diff-file-head").querySelector(`[data-diff-view="${mode}"]`)?.focus();
      announceDiffStatus(mode === "unified" ? "已切换为统一视图" : "已切换为并排视图");
    }
    return;
  }
  const jumpBtn = e.target.closest("[data-diff-jump-line]");
  if (jumpBtn) {
    const raw = jumpBtn.dataset.diffJumpLine;
    const line = raw ? Number(raw) : 0;
    const matched = scrollDiffToLine(line);
    if (line) {
      announceDiffStatus(matched ? `已定位到第 ${line} 行` : `当前视图中未找到第 ${line} 行`);
    } else {
      announceDiffStatus(matched || $("#diff-viewer").querySelector(".diff-row.is-change") ? "已定位到首个改动" : "没有可定位的改动");
    }
  }
});
$("#diff-file-list").addEventListener("keydown", (e) => {
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  const items = Array.from(document.querySelectorAll("#diff-file-list .diff-file-item"));
  if (!items.length) return;
  e.preventDefault();
  const idx = items.indexOf(document.activeElement);
  const nextIdx = Math.max(0, Math.min(items.length - 1, idx + (e.key === "ArrowDown" ? 1 : -1)));
  const next = items[nextIdx];
  if (next) {
    next.focus();
    selectDiffFile(next.dataset.diffFile);
  }
});
if (typeof window.matchMedia === "function") {
  const diffNarrowMq = window.matchMedia("(max-width: 760px)");
  const onDiffNarrowChange = () => {
    if ($("#diff-dialog").open && diffPreviewState.preview) {
      renderDiffFileView({ preserveScroll: true });
    }
  };
  if (typeof diffNarrowMq.addEventListener === "function") diffNarrowMq.addEventListener("change", onDiffNarrowChange);
  else if (typeof diffNarrowMq.addListener === "function") diffNarrowMq.addListener(onDiffNarrowChange);
}

const closeInstallPreview = () => {
  installPreviewState.reqSeq++;
  installPreviewState.installing = false;
  const dlg = $("#install-preview-dialog");
  if (dlg.open) dlg.close();
};
$("#install-search-form").addEventListener("submit", runInstallSearch);
$("#inst-prev-cancel").addEventListener("click", closeInstallPreview);
$("#inst-prev-close-x").addEventListener("click", closeInstallPreview);
$("#install-preview-dialog").addEventListener("cancel", () => {
  installPreviewState.reqSeq++;
  installPreviewState.installing = false;
});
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
    syncCheckAllState();
    updateBatchDock();
    return;
  }

  const retryScanBtn = e.target.closest("[data-retry-scan]");
  if (retryScanBtn) {
    retryScanBtn.disabled = true;
    retryScanBtn.textContent = "重试中...";
    loadScan()
      .then(() => showToast("已重新扫描本机技能"))
      .catch((err) => {
        renderInitialLoadError(err);
        showToast(`加载失败：${err.message}`);
      });
    return;
  }

  const installForAgent = e.target.closest("[data-install-for-agent]");
  if (installForAgent) {
    state.installTargetAgent = installForAgent.dataset.installForAgent;
    switchView("install");
    $("#install-search-input")?.focus();
    return;
  }

  const gotoAllSpaces = e.target.closest("[data-goto-all-spaces]");
  if (gotoAllSpaces) {
    selectAgentSpace("all", "skills");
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
    state.filter = "all";
    applySkillsFilterUI();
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
    }
    applySkillsFilterUI();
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
    if (targetEl) targetEl.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" });
    return;
  }

  const restoreStashed = e.target.closest("[data-restore-stashed]");
  if (restoreStashed) {
    e.stopPropagation();
    if (restoreStashed.disabled) return;
    const skillName = restoreStashed.dataset.restoreStashed;
    toggleSkills("unstash", [skillName], undefined, restoreStashed);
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
      : state.view === "skills" && state.agent !== "all"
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
    confirmAction({
      title: `确认修复「${docFix.dataset.doctorFix}」？`,
      desc: "将直接修改该技能的 SKILL.md（去 BOM 或规范文件名大小写）。",
      note: "修复前会自动保存回滚快照，修复后会刷新更新基线哈希。",
      okText: "确认修复",
    }).then((confirmed) => {
      if (!confirmed) return;
      docFix.disabled = true;
      docFix.textContent = "修复中...";
      api("/api/doctor-fix", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: docFix.dataset.doctorFix, kind: docFix.dataset.fixKind, confirmed: true }),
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
    if (rbSnap.disabled) return;
    rbSnap.disabled = true;
    runRollbackSnapshot(rbSnap.dataset.rollbackSnap, rbSnap.dataset.rollbackSkill)
      .finally(() => { rbSnap.disabled = false; });
    return;
  }

  const upd = e.target.closest("[data-apply-update]");
  if (upd) {
    // Risk gate: direct upgrade must go through Diff preview first (HIGH/new-script
    // updates require the in-dialog acknowledgement; the core also blocks unacked writes).
    openDiffPreviewModal(upd.dataset.applyUpdate, false);
    return;
  }

  const fupd = e.target.closest("[data-force-update]");
  if (fupd) {
    openDiffPreviewModal(fupd.dataset.forceUpdate, true);
    return;
  }

  // Suite action buttons MUST be checked BEFORE suiteToggle / updSuiteToggle!
  const suiteStash = e.target.closest("[data-suite-stash]");
  if (suiteStash) {
    if (suiteStash.disabled) return;
    const names = getFilteredSkills()
      .filter((s) => getSuiteKey(s) === suiteStash.dataset.suiteKey)
      .map((s) => s.name);
    if (names.length === 0) { showToast("未找到该套件的技能，请刷新后重试"); return; }
    const agents = state.view === "skills" && state.agent !== "all" ? [state.agent] : undefined;
    toggleSkills("stash", names, agents, suiteStash);
    return;
  }

  const suiteUnstash = e.target.closest("[data-suite-unstash]");
  if (suiteUnstash) {
    if (suiteUnstash.disabled) return;
    const names = getFilteredSkills()
      .filter((s) => getSuiteKey(s) === suiteUnstash.dataset.suiteKey)
      .map((s) => s.name);
    if (names.length === 0) { showToast("未找到该套件的技能，请刷新后重试"); return; }
    const agents = state.view === "skills" && state.agent !== "all" ? [state.agent] : undefined;
    toggleSkills("unstash", names, agents, suiteUnstash);
    return;
  }

  const updSuite = e.target.closest("[data-update-suite]");
  if (updSuite) {
    const repo = updSuite.dataset.suiteRepo;
    const names = visibleAvailInRepo(repo).map((u) => u.name);
    if (names.length === 0) { showToast("该套件当前没有可升级的技能，请先重新检查更新"); return; }
    const ver = updSuite.dataset.suiteVer;
    confirmBulkUpgrade(names, `确认升级整套「${repo}」至 ${ver}（${names.length} 个技能）？`);
    return;
  }

  const switchChannel = (namesPayload, label, nextChannel, btnEl) => {
    const prevChannel = nextChannel === "main" ? "stable" : "main";
    const affectedNames = Array.isArray(namesPayload) ? namesPayload : [namesPayload];
    const prevBtnText = btnEl ? btnEl.textContent : null;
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
        if (btnEl) {
          btnEl.disabled = false;
          if (prevBtnText !== null) btnEl.textContent = prevBtnText;
        }
        showToast(`切换失败：${err.message}`);
      });
  };

  const chSuite = e.target.closest("[data-switch-suite-channel]");
  if (chSuite) {
    const repo = chSuite.dataset.suiteRepo;
    const names = state.updates
      .filter((u) => u.source?.repo?.toLowerCase() === repo?.toLowerCase())
      .map((u) => u.name);
    const fallbackNames = names.length > 0 ? names : (state.report?.skills || []).filter((s) => s.source?.repo?.toLowerCase() === repo?.toLowerCase()).map((s) => s.name);
    if (fallbackNames.length === 0) { showToast("未找到该套件的技能，请刷新后重试"); return; }
    switchChannel(fallbackNames, `套件「${repo}」`, chSuite.dataset.nextChannel, chSuite);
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
  if (updSuiteToggle && !e.target.closest(".upd-select-check")) {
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

  const updFilterChip = e.target.closest("[data-updates-filter]");
  if (updFilterChip) {
    state.updatesFilter = updFilterChip.dataset.updatesFilter;
    saveUpdatesUI();
    renderUpdatesView();
    return;
  }

  if (e.target.closest("[data-clear-updates-filter]")) {
    state.updatesFilter = "available";
    state.updatesQuery = "";
    saveUpdatesUI();
    const inp = $("#updates-search-input");
    if (inp) inp.value = "";
    renderUpdatesView();
    return;
  }

  if (e.target.closest("[data-updates-select-all]")) {
    for (const u of state.updates) {
      if (u.status === "update-available") state.updatesSelected.add(u.name);
    }
    syncUpdatesSelectionUI();
    return;
  }

  if (e.target.closest("[data-updates-clear-selection]")) {
    state.updatesSelected.clear();
    syncUpdatesSelectionUI();
    return;
  }

  const drawerTrigger = e.target.closest("[data-open-drawer]");
  if (drawerTrigger) {
    openDrawer(drawerTrigger.dataset.openDrawer);
  }
});

window.addEventListener("error", (e) => {
  if (e?.message) showToast(`页面出现异常：${e.message}`);
});
window.addEventListener("unhandledrejection", (e) => {
  const msg = e?.reason?.message ?? String(e?.reason ?? "");
  if (msg) showToast(`页面请求异常：${msg}`);
});

function handleRouteHashChange() {
  if (typeof location === "undefined" || location.hash === lastHandledHash) return;
  lastHandledHash = location.hash;
  const route = parseHashRoute();
  if (!route.view) return;
  if (route.view === "skills") state.agent = route.agent ?? "all";
  else if (route.agent) state.agent = route.agent;
  if (route.updatesSegment) state.updatesSegment = route.updatesSegment;
  switchView(route.view, { fromHash: true });
}
window.addEventListener("hashchange", handleRouteHashChange);
window.addEventListener("popstate", handleRouteHashChange);

/* ============================================================
   JARGON TOOLTIPS
   ============================================================ */
let tooltipTarget = null;
function hideTooltip() {
  const tip = $("#sm-tooltip");
  if (tip) tip.hidden = true;
  if (tooltipTarget) tooltipTarget.removeAttribute("aria-describedby");
  tooltipTarget = null;
}
function showTooltip(target) {
  const text = target?.dataset?.tip;
  if (!text) return;
  const tip = $("#sm-tooltip");
  if (!tip) return;
  if (tooltipTarget && tooltipTarget !== target) tooltipTarget.removeAttribute("aria-describedby");
  tooltipTarget = target;
  tip.textContent = text;
  tip.hidden = false;
  const rect = target.getBoundingClientRect();
  const tw = tip.offsetWidth;
  const th = tip.offsetHeight;
  let left = rect.left + rect.width / 2 - tw / 2;
  left = Math.max(8, Math.min(window.innerWidth - tw - 8, left));
  let top = rect.bottom + 8;
  if (top + th > window.innerHeight - 8) top = rect.top - th - 8;
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(Math.max(8, top))}px`;
  target.setAttribute("aria-describedby", "sm-tooltip");
}
document.addEventListener("mouseover", (e) => {
  const target = e.target.closest?.("[data-tip]");
  if (!target) {
    if (tooltipTarget) hideTooltip();
    return;
  }
  if (target !== tooltipTarget) showTooltip(target);
});
document.addEventListener("mouseout", (e) => {
  if (!tooltipTarget) return;
  const related = e.relatedTarget;
  if (related && tooltipTarget.contains(related)) return;
  hideTooltip();
});
document.addEventListener("focusin", (e) => {
  const target = e.target.closest?.("[data-tip]");
  if (target) showTooltip(target);
});
document.addEventListener("focusout", () => hideTooltip());
window.addEventListener("scroll", hideTooltip, true);
window.addEventListener("resize", hideTooltip);

/* ============================================================
   FIRST-RUN WELCOME & SPOTLIGHT TOUR
   ============================================================ */
const GUIDE_SEEN_KEY = "sm-guide-welcome-seen-v1";
function hasSeenGuideWelcome() {
  try {
    return localStorage.getItem(GUIDE_SEEN_KEY) === "1";
  } catch {
    return false;
  }
}
function markGuideWelcomeSeen() {
  try {
    localStorage.setItem(GUIDE_SEEN_KEY, "1");
  } catch {}
}

function maybeShowGuideWelcome() {
  if (hasSeenGuideWelcome()) return;
  const dlg = $("#guide-welcome-dialog");
  if (!dlg || dlg.open) return;
  const detected = (state.report?.agents || []).filter((a) => a.detected);
  const skills = state.report?.skills?.length ?? 0;
  const stats = $("#guide-welcome-stats");
  if (stats) {
    stats.textContent =
      skills > 0
        ? `已发现 ${detected.length} 个 AI 工具、${skills} 个技能`
        : `已发现 ${detected.length} 个 AI 工具，还没有扫描到技能`;
  }
  dlg.showModal();
}

function findVisibleSkillRow() {
  const rows = Array.from(document.querySelectorAll("#skills-list .arc-row"));
  const visible = rows.filter((row) => {
    const collapse = row.closest(".suite-collapse");
    if (collapse && (collapse.getAttribute("aria-hidden") === "true" || collapse.inert)) return false;
    const rect = row.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  });
  return visible.find((row) => !row.closest(".suite-group")) || visible[0] || null;
}

const TOUR_STEPS = [
  {
    target: () => "#fav-agents",
    sidebar: true,
    title: "先选 AI 工具",
    body: "这里列出本机发现的 AI 工具。点任意工具可只看它名下的技能，点「全部工具」回到全局视图。",
  },
  {
    target: () => "#open-cmd",
    sidebar: true,
    title: "搜索技能或命令",
    body: "点这里或按 Ctrl+K 打开命令面板：搜索技能、跳转视图、检查更新都能一步完成。",
  },
  {
    ensureView: "skills",
    target: () => findVisibleSkillRow(),
    fallback: () => "#skills-list",
    title: "开关即启用 / 暂存",
    body: "打开开关即启用，关闭即暂存（不删除文件，随时恢复）。点技能名可打开详情，分别控制每个工具里的副本或同步到其他工具。",
  },
  {
    ensureView: "skills",
    target: () => "#view-menu-btn",
    title: "排序与更多筛选",
    body: "在这里切换排序、分组方式，也能筛选「自动触发 / 仅命令 / 未关联仓库」这些特殊情况。",
  },
  {
    ensureView: "skills",
    sidebar: true,
    target: () => '#nav-views [data-view="updates"]',
    title: "升级与回滚",
    body: "检查上游更新，升级前先看文件变更与风险提示；每次升级都会自动保存回滚快照。",
  },
  {
    ensureView: "skills",
    sidebar: true,
    target: () => '#nav-views [data-view="doctor"]',
    title: "健康体检",
    body: "排查路径失效、跨工具兼容、编码格式和说明书篇幅等问题，格式问题支持一键修复。",
  },
  {
    ensureView: "skills",
    sidebar: true,
    target: () => "#open-about",
    title: "项目信息与术语",
    body: "点左下角这里查看项目信息、术语说明，也可以重放这段导览。",
  },
];

const tourState = { active: false, index: 0, prevFocus: null, timers: [] };
let tourTargetEl = null;

function clearTourTimers() {
  for (const t of tourState.timers) clearTimeout(t);
  tourState.timers = [];
}
function tourWait(ms) {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    tourState.timers.push(t);
  });
}

function positionTour(target) {
  if (!tourState.active) return;
  if (target) tourTargetEl = target;
  const el = target || tourTargetEl;
  const spot = $("#tour-spotlight");
  const bubble = $("#tour-bubble");
  if (!el || !el.isConnected || !spot || !bubble) return;
  const rect = el.getBoundingClientRect();
  const pad = 6;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const sx = Math.max(4, rect.left - pad);
  const sy = Math.max(4, rect.top - pad);
  const sw = Math.min(vw - 8, rect.width + pad * 2);
  const sh = Math.min(vh - 8, rect.height + pad * 2);
  spot.style.left = `${Math.round(sx)}px`;
  spot.style.top = `${Math.round(sy)}px`;
  spot.style.width = `${Math.round(sw)}px`;
  spot.style.height = `${Math.round(sh)}px`;
  const bw = bubble.offsetWidth || 330;
  const bh = bubble.offsetHeight || 150;
  const gap = 14;
  let left;
  let top;
  const sidebarLike = Boolean(el.closest?.("#arc-sidebar")) && sx + sw + gap + bw <= vw - 8;
  if (sidebarLike) {
    left = sx + sw + gap;
    top = Math.min(Math.max(8, sy), vh - bh - 8);
  } else {
    left = Math.max(8, Math.min(vw - bw - 8, rect.left + rect.width / 2 - bw / 2));
    if (sy + sh + gap + bh <= vh - 8) top = sy + sh + gap;
    else if (sy - gap - bh >= 8) top = sy - gap - bh;
    else top = Math.max(8, Math.min(vh - bh - 8, sy + sh + gap));
  }
  bubble.style.left = `${Math.round(left)}px`;
  bubble.style.top = `${Math.round(top)}px`;
}

let tourRepositionRaf = 0;
function onTourViewportChange() {
  if (!tourState.active || tourRepositionRaf) return;
  tourRepositionRaf = requestAnimationFrame(() => {
    tourRepositionRaf = 0;
    positionTour();
  });
}

async function showTourStep(index) {
  if (!tourState.active) return;
  if (index < 0) index = 0;
  if (index >= TOUR_STEPS.length) {
    endTour(true);
    return;
  }
  tourState.index = index;
  const step = TOUR_STEPS[index];
  hideTooltip();
  if (step.ensureView && state.view !== step.ensureView) {
    switchView(step.ensureView);
    await tourWait(120);
  }
  if (!tourState.active) return;
  if (isMobileLayout()) {
    const sidebarOpen = Boolean($("#arc-sidebar")?.classList.contains("is-mobile-open"));
    if (step.sidebar && !sidebarOpen) {
      openMobileMenu();
      await tourWait(280);
    } else if (!step.sidebar && sidebarOpen) {
      closeMobileMenu();
      await tourWait(180);
    }
  }
  if (!tourState.active) return;
  let target = null;
  try {
    const resolved = step.target();
    target = typeof resolved === "string" ? document.querySelector(resolved) : resolved;
  } catch {}
  if (!target && step.fallback) target = document.querySelector(step.fallback());
  if (!target) {
    showTourStep(index + 1);
    return;
  }
  const rect = target.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) {
    showTourStep(index + 1);
    return;
  }
  const inView =
    rect.top >= 8 && rect.bottom <= window.innerHeight - 8 && rect.left >= 0 && rect.right <= window.innerWidth;
  if (!inView) {
    target.scrollIntoView({
      block: "center",
      inline: "nearest",
      behavior: prefersReducedMotion() ? "auto" : "smooth",
    });
    await tourWait(prefersReducedMotion() ? 40 : 320);
    if (!tourState.active) return;
  }
  $("#tour-progress").textContent = `第 ${index + 1} / ${TOUR_STEPS.length} 步`;
  $("#tour-title").textContent = step.title;
  $("#tour-body").textContent = step.body;
  $("#tour-prev").hidden = index === 0;
  $("#tour-next").textContent = index === TOUR_STEPS.length - 1 ? "完成" : "下一步";
  positionTour(target);
  const bubble = $("#tour-bubble");
  requestAnimationFrame(() => {
    if (tourState.active) bubble?.focus({ preventScroll: true });
  });
}

function startTour() {
  if (tourState.active) return;
  hideTooltip();
  closeViewMenu();
  const layer = $("#tour-layer");
  if (!layer) return;
  document.querySelectorAll("dialog[open]").forEach((d) => d.close());
  tourState.active = true;
  tourState.index = 0;
  tourState.prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  tourTargetEl = null;
  layer.hidden = false;
  const shell = $("#arc-shell");
  if (shell) shell.inert = true;
  window.addEventListener("resize", onTourViewportChange);
  window.addEventListener("scroll", onTourViewportChange, true);
  showTourStep(0);
}

function endTour(completed = false) {
  if (!tourState.active) return;
  tourState.active = false;
  clearTourTimers();
  const layer = $("#tour-layer");
  if (layer) layer.hidden = true;
  const shell = $("#arc-shell");
  if (shell) shell.inert = false;
  window.removeEventListener("resize", onTourViewportChange);
  window.removeEventListener("scroll", onTourViewportChange, true);
  if (isMobileLayout()) closeMobileMenu();
  const prev = tourState.prevFocus;
  tourState.prevFocus = null;
  if (completed) showToast("导览完成 — 随时可在左下角「关于 Skill Master」里重看");
  if (prev && prev.isConnected) {
    try {
      prev.focus({ preventScroll: true });
    } catch {}
  }
}

$("#guide-welcome-dialog")?.addEventListener("close", markGuideWelcomeSeen);
$("#guide-welcome-skip")?.addEventListener("click", () => $("#guide-welcome-dialog")?.close());
$("#guide-welcome-start")?.addEventListener("click", () => {
  const dlg = $("#guide-welcome-dialog");
  if (dlg?.open) dlg.close();
  startTour();
});
$("#tour-next")?.addEventListener("click", () => {
  if (tourState.index >= TOUR_STEPS.length - 1) endTour(true);
  else showTourStep(tourState.index + 1);
});
$("#tour-prev")?.addEventListener("click", () => showTourStep(tourState.index - 1));
$("#tour-skip")?.addEventListener("click", () => endTour(false));
document.addEventListener("keydown", (e) => {
  if (!tourState.active) return;
  if (e.key === "Escape") {
    e.preventDefault();
    endTour(false);
  } else if (e.key === "ArrowRight") {
    e.preventDefault();
    if (tourState.index >= TOUR_STEPS.length - 1) endTour(true);
    else showTourStep(tourState.index + 1);
  } else if (e.key === "ArrowLeft") {
    e.preventDefault();
    showTourStep(tourState.index - 1);
  }
});
$("#about-replay-guide")?.addEventListener("click", () => {
  const dlg = $("#about-dialog");
  if (dlg?.open) dlg.close();
  startTour();
});

initPersistedAppearance();
syncRouteHash("replace");
loadScan()
  .then(() => {
    syncRouteHash("replace");
    switchView(state.view, { skipHash: true });
    requestAnimationFrame(() => maybeShowGuideWelcome());
  })
  .catch((err) => {
    if (!state.report) renderInitialLoadError(err);
    showToast(`加载失败：${err.message}`);
  });
