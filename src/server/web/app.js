const AGENT_LABELS = {
  agents: "通用 / Antigravity",
  claude: "Claude Code",
  codex: "Codex",
  gemini: "Gemini CLI",
};

const OWNER_LABELS = {
  "npx-skills": "npx skills（命令行）",
  "skills-manager": "Skills Manager",
  "local-dev-repo": "本地 Git 仓（Junction）",
  "app-bundled": "外部软件自带",
  "git-clone": "Git Clone",
  "github-bound": "GitHub 上游绑定",
  untracked: "Untracked（未绑定源）",
};

const DIFF_LABELS = {
  identical: { tag: "identical · 内容一致", cls: "pill", tip: "多目录物理副本内容完全相同，不影响使用，后续可统一成单源 Junction。" },
  "cache-noise-only": { tag: "cache-noise · 仅缓存差异", cls: "pill", tip: "核心 SKILL.md 与脚本 0 差异，仅多了 __pycache__/._* 等缓存文件，无需担心。" },
  "local-config-only": { tag: "local-config · 私有配置不同", cls: "pill warn", tip: "仅本地私有配置（如 config/servers.json）存在差异，切勿盲目覆盖。" },
  "host-adaptation": { tag: "host-adaptation · 宿主适配", cls: "pill", tip: "仅不同 Agent（Claude / Codex）的称呼或脚本路径微调，属于正常差异。" },
  "version-drift": { tag: "version-drift · 版本分叉", cls: "pill danger", tip: "两个 Agent 目录里的技能正文内容已不同，建议核对后统一成新版。" },
};

const UPDATE_LABELS = {
  "update-available": { label: "有新版本 (Update)", cls: "pill update-ready" },
  "local-modified": { label: "本地已改 (Hash 保护)", cls: "pill warn" },
  "up-to-date": { label: "已是最新 (Up-to-date)", cls: "pill tool-on" },
  untracked: { label: "未绑定源 (Untracked)", cls: "pill" },
  "local-owned": { label: "本地自管 (Local)", cls: "pill" },
  error: { label: "检查失败 (Error)", cls: "pill danger" },
};

const VIEW_META = {
  skills: {
    title: "我的技能库",
    desc: "像 git stash 一样，把暂时用不上的技能随手收进暂存柜（不删文件），让 AI 工具列表更清爽。",
  },
  stashed: {
    title: "暂存柜 (Stash)",
    desc: "这些技能已安全收进暂存柜（~/.skill-master/stash/），随时点「取出启用」即可原样恢复到各 Agent 目录。",
  },
  updates: {
    title: "检查更新",
    desc: "统一查看所有渠道安装技能的新版本；升级前自动备份旧版，并保护你的私有配置。",
  },
  doctor: {
    title: "健康体检",
    desc: "用直白的方式告诉你哪些技能缺配套软件、路径失效，或存在跨宿主兼容与静默失败隐患。",
  },
  install: {
    title: "精准安装 (预检)",
    desc: "先做本地防重叠预警与增量风险扫描，再单源 Junction 分发并自动绑定上游追踪。",
  },
};

const state = {
  report: null,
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
  search: "",
  selected: new Set(),
  drawerSkill: null,
  lastUndo: null,
};

const $ = (sel) => document.querySelector(sel);

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function showToast(msg, undoAction = null) {
  const el = $("#toast");
  const undoBtn = $("#toast-undo");
  $("#toast-msg").textContent = msg;
  state.lastUndo = undoAction;
  undoBtn.hidden = !undoAction;
  el.hidden = false;
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => { el.hidden = true; }, undoAction ? 6000 : 3200);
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

async function loadScan() {
  const [scanData, snapData] = await Promise.all([
    api("/api/scan"),
    api("/api/snapshots").catch(() => ({ snapshots: [] })),
  ]);
  state.report = scanData;
  state.snapshots = snapData.snapshots || [];
  state.selected.clear();
  renderAll();
  if (state.drawerSkill) {
    openDrawer(state.drawerSkill);
  }
}

function needsBinding(sk) {
  return !sk.source?.repo && sk.owner !== "local-dev-repo" && sk.owner !== "app-bundled";
}

function getUpdateFor(name) {
  return state.updates.find((u) => u.name === name);
}

function renderAll() {
  if (!state.report) return;
  renderSidebarAndKpis();
  renderSkillsList();
  renderUpdatesView();
  renderDoctorView();
}

function renderSidebarAndKpis() {
  const s = state.report.summary;
  $("#nav-count-skills").textContent = String(s.totalUnique);
  $("#side-agent-all").textContent = String(s.activeUnique);
  $("#side-agent-agents").textContent = String(s.byAgentActive.agents);
  $("#side-agent-claude").textContent = String(s.byAgentActive.claude);
  $("#side-agent-codex").textContent = String(s.byAgentActive.codex);
  $("#side-agent-gemini").textContent = String(s.byAgentActive.gemini);

  $("#kpi-active").textContent = String(s.activeUnique);
  $("#kpi-active-sub").textContent = `AI 自动用 ${s.autoDiscoverable} 个 · 手动 / 命令 ${s.slashOnly} 个`;
  const stashedAnyCount = state.report.skills.filter((sk) => sk.stashedAgents.length > 0).length;
  $("#kpi-stashed").textContent = String(stashedAnyCount);
  const stashedNav = $("#nav-count-stashed");
  stashedNav.textContent = String(stashedAnyCount);
  stashedNav.hidden = stashedAnyCount === 0;
  const stashChip = document.querySelector('#status-filters .seg-btn[data-filter="stashed"]');
  if (stashChip) {
    stashChip.textContent = stashedAnyCount > 0 ? `已暂存 (${stashedAnyCount})` : "已暂存 (Stash)";
  }

  const unboundCount = state.report.skills.filter(needsBinding).length;
  const untrackedChip = document.querySelector('#status-filters .seg-btn[data-filter="untracked"]');
  if (untrackedChip) {
    untrackedChip.textContent = unboundCount > 0 ? `未关联 (${unboundCount})` : "未关联源";
  }

  const hasTelemetry = Boolean(state.report.telemetryUpdatedAt);
  const coldActive = state.report.skills.filter(
    (sk) => sk.activeAgents.length > 0 && (sk.hits30d ?? 0) === 0
  );
  const coldChip = document.querySelector('#status-filters .seg-btn[data-filter="cold"]');
  if (coldChip) {
    coldChip.hidden = !hasTelemetry;
    coldChip.textContent = `30天零调用 (${coldActive.length})`;
  }
  const telBtnText = $("#btn-telemetry-text");
  if (telBtnText && !$("#btn-refresh-telemetry").disabled) {
    telBtnText.textContent = hasTelemetry ? "刷新 30 天调用" : "扫描 30 天调用";
  }
  const batchDiscBtn = $("#btn-discover-batch");
  if (batchDiscBtn) {
    batchDiscBtn.hidden = unboundCount === 0;
    batchDiscBtn.textContent = `批量查找未关联 (${unboundCount})`;
  }
  const batchDiscBtn2 = $("#btn-discover-batch-2");
  if (batchDiscBtn2) {
    batchDiscBtn2.hidden = unboundCount === 0;
    batchDiscBtn2.textContent = `批量查找未关联 (${unboundCount})`;
  }

  const availCount = state.updates.filter((u) => u.status === "update-available").length;
  const updNav = $("#nav-count-updates");
  updNav.textContent = String(availCount);
  updNav.hidden = availCount === 0;

  if (state.updates.length > 0) {
    $("#kpi-updates").textContent = `${availCount} 个可升`;
    $("#kpi-updates-sub").textContent = `已追踪 ${s.trackedSources} 个 · 未关联 ${s.untrackedSources} 个`;
  } else {
    $("#kpi-updates").textContent = `${s.trackedSources} / ${s.totalUnique}`;
    $("#kpi-updates-sub").textContent = `已识别来源 ${s.trackedSources} 个，点右上角查新版`;
  }

  const totalDefects = s.defectsHigh + s.defectsMedium + s.defectsLow;
  const defNav = $("#nav-count-defects");
  defNav.textContent = String(totalDefects);
  defNav.hidden = totalDefects === 0;

  const dot = $("#dot-health");
  if (s.defectsHigh > 0) {
    $("#kpi-health").textContent = `${s.defectsHigh} 项异常`;
    $("#kpi-health-sub").textContent = `另有 ${s.defectsMedium + s.defectsLow} 项轻微提示`;
    dot.className = "dot amber";
  } else if (totalDefects > 0) {
    $("#kpi-health").textContent = `${totalDefects} 项提示`;
    $("#kpi-health-sub").textContent = "无严重故障，仅轻微环境提醒";
    dot.className = "dot amber";
  } else {
    $("#kpi-health").textContent = "全部健康";
    $("#kpi-health-sub").textContent = "路径、链接与依赖全部正常";
    dot.className = "dot green";
  }
}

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
  dock.hidden = n === 0;
  $("#batch-count").textContent = `已选中 ${n} 个技能`;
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
  if (key.startsWith("local:")) return `${key.slice(6)}（自建仓库）`;
  return key;
}

function renderSingleSkillRow(sk) {
  const isChecked = state.selected.has(sk.name) ? "checked" : "";
  const isOn =
    state.agent === "all" ? sk.activeAgents.length > 0 : sk.activeAgents.includes(state.agent);

  const triggerBadge =
    sk.visibility === "slash-only"
      ? `<span class="pill trigger-manual" title="声明了 disable-model-invocation: true，不会占用自动触发列表，仅在手动输入 /${esc(sk.name)} 时生效">/slash 手动</span>`
      : `<span class="pill trigger-auto" title="AI 会在对话中根据描述自动判断何时加载此 Skill">auto 自动</span>`;

  const upd = getUpdateFor(sk.name);
  const updBadge =
    upd?.status === "update-available"
      ? `<span class="pill update-ready">有新版</span>`
      : "";

  const capBadge = sk.hasScripts
    ? `<span class="pill warn" title="包含 ${sk.scriptFiles.length} 个可执行脚本，运行时继承宿主终端权限">含脚本 · ${sk.scriptFiles.length}</span>`
    : `<span class="pill" title="纯 Markdown 文档规范，不含可执行脚本">纯文档</span>`;

  const usageBadge =
    typeof sk.hits30d === "number"
      ? sk.hits30d > 0
        ? `<span class="pill usage-hot" title="近 30 天跨 Agent 实际触发 ${sk.hits30d} 次（${sk.sessions30d ?? 0} 个会话，最近：${sk.lastSeen ? sk.lastSeen.slice(0, 10) : "-"}）">30天 ${sk.hits30d}次</span>`
        : `<span class="pill usage-cold" title="近 30 天本地会话日志中 0 次调用，可考虑收进 Stash 暂存柜">30天 0次</span>`
      : "";

  const defectBadge =
    sk.defects.length > 0
      ? `<span class="pill ${sk.defects.some((d) => d.severity === "HIGH") ? "danger" : "warn"}">体检 ${sk.defects.length}</span>`
      : "";

  const toolPills = [
    ...sk.activeAgents.map((a) => `<span class="pill tool-on">${esc(AGENT_LABELS[a] ?? a)}</span>`),
    ...sk.stashedAgents.map((a) => `<span class="pill tool-off" title="已暂存 (Stash)">${esc(AGENT_LABELS[a] ?? a)}</span>`),
  ].join("");

  const ownerText = OWNER_LABELS[sk.owner] ?? sk.owner;
  const sourceMeta = sk.source.repo
    ? `<span>${esc(ownerText)} · ${esc(sk.source.repo)}</span>`
    : needsBinding(sk)
      ? `<span>未关联更新源</span> <button class="btn-link" data-discover-one="${esc(sk.name)}">自动查找关联</button>`
      : `<span>${esc(ownerText)}</span>`;

  return `
    <div class="skill-row ${isOn ? "" : "is-paused"}">
      <input type="checkbox" class="row-check" data-name="${esc(sk.name)}" ${isChecked} />
      <div class="skill-main" data-open-drawer="${esc(sk.name)}">
        <div class="skill-title-line">
          <span class="skill-title">${esc(sk.name)}</span>
          ${triggerBadge}
          ${capBadge}
          ${usageBadge}
          ${updBadge}
          ${defectBadge}
        </div>
        <div class="skill-summary">${esc(sk.description || "暂无简介，点击查看详细说明书")}</div>
      </div>
      <div class="skill-meta">
        <div class="meta-tools">${toolPills}</div>
        <div class="meta-source">${sourceMeta}</div>
      </div>
      <div class="skill-actions">
        ${!isOn ? `<button type="button" class="btn btn-ok btn-sm" data-toggle-skill="${esc(sk.name)}" data-currently-on="false">取出启用</button>` : ""}
        <label class="switch-wrap" title="${isOn ? "点击收进 Stash 暂存柜（不删文件，Agent 同步可能有几秒延迟）" : "点击从暂存柜取出并启用"}">
          <span class="switch-state ${isOn ? "on" : ""}">${isOn ? "已启用" : "已暂存"}</span>
          <button type="button" class="switch" role="switch" aria-checked="${isOn}" data-toggle-skill="${esc(sk.name)}" data-currently-on="${isOn}"></button>
        </label>
      </div>
    </div>
  `;
}

function renderSkillsList() {
  const rows = getFilteredSkills();
  const container = $("#skills-list");
  $("#list-meta").textContent = `当前显示 ${rows.length} 个技能 · 点击技能名称可看说明与单工具开关`;
  const allStashedNames = state.report.skills.filter((s) => s.stashedAgents.length > 0).map((s) => s.name);
  const restoreAllBtn = $("#btn-restore-all-stashed");
  restoreAllBtn.hidden = !(state.filter === "stashed" && allStashedNames.length > 0);

  const coldActiveNames = state.report.skills
    .filter((s) => s.activeAgents.length > 0 && (s.hits30d ?? 0) === 0)
    .map((s) => s.name);
  const stashColdBtn = $("#btn-stash-all-cold");
  if (stashColdBtn) {
    stashColdBtn.hidden = !(
      state.report.telemetryUpdatedAt &&
      state.filter === "cold" &&
      coldActiveNames.length > 0
    );
    stashColdBtn.textContent = `一键暂存全部零调用 (${coldActiveNames.length})`;
  }

  if (rows.length === 0) {
    container.innerHTML = `<div class="empty-state">没有找到符合条件的技能，试试清空搜索词或切换上方筛选标签。</div>`;
    updateBatchDock();
    return;
  }

  // Flat view OR active search query -> direct flat list so search hits are immediately visible
  if (state.groupMode === "flat" || state.search.trim().length > 0) {
    container.innerHTML = rows.map(renderSingleSkillRow).join("");
    updateBatchDock();
    return;
  }

  // Suite-grouped view: group repos/suites with >= 2 skills, keep singletons clean below
  const buckets = new Map();
  const singles = [];
  for (const sk of rows) {
    const k = getSuiteKey(sk);
    if (!k) {
      singles.push(sk);
    } else {
      const arr = buckets.get(k) ?? [];
      arr.push(sk);
      buckets.set(k, arr);
    }
  }

  const suites = [];
  for (const [key, items] of buckets.entries()) {
    if (items.length >= 2) {
      suites.push({ key, items });
    } else {
      singles.push(...items);
    }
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

      return `
        <div class="suite-group ${expanded ? "expanded" : ""}">
          <div class="suite-header" data-toggle-suite="${esc(key)}">
            <div class="suite-head-left">
              <span class="suite-chevron">▶</span>
              <div>
                <div class="suite-title">
                  <span>${esc(getSuiteDisplayName(key))}</span>
                  <span class="pill">套件 · ${items.length} 个技能</span>
                  <span class="pill ${onCount > 0 ? "tool-on" : ""}">已启用 ${onCount}/${items.length}</span>
                  ${updCount > 0 ? `<span class="pill update-ready">${updCount} 个有新版</span>` : ""}
                </div>
                <div class="suite-sub">点击展开查看每个子技能，或直接右侧一键统一启停整个套件</div>
              </div>
            </div>
            <div class="suite-head-right" onclick="event.stopPropagation()">
              ${onCount > 0 ? `<button type="button" class="btn btn-warn btn-sm" data-suite-stash='${namesJson}' data-suite-label="${esc(getSuiteDisplayName(key))}">暂存整套</button>` : ""}
              ${offCount > 0 ? `<button type="button" class="btn btn-ok btn-sm" data-suite-unstash='${namesJson}' data-suite-label="${esc(getSuiteDisplayName(key))}">取出整套</button>` : ""}
            </div>
          </div>
          <div class="suite-body" ${expanded ? "" : "hidden"}>
            ${items.map(renderSingleSkillRow).join("")}
          </div>
        </div>
      `;
    })
    .join("");

  const singlesHtml =
    singles.length > 0
      ? `<div class="group-heading" style="margin-top:${suites.length > 0 ? "14px" : "2px"}">独立技能 (${singles.length})</div>` +
        singles.map(renderSingleSkillRow).join("")
      : "";

  container.innerHTML = suiteHtml + singlesHtml;
  updateBatchDock();
}

function renderSingleUpdateCard(u) {
  const meta = UPDATE_LABELS[u.status] ?? { label: u.status, cls: "pill" };
  const srcText = u.source.repo
    ? `${u.source.repo}${u.source.subpath ? " / " + u.source.subpath : ""}`
    : OWNER_LABELS[u.owner] ?? u.owner;

  const trackBadge =
    u.trackUsed === "release"
      ? `<span class="pill trigger-auto" title="追踪最新正式 GitHub Release">Release 正式版</span>`
      : u.trackUsed === "main"
        ? `<span class="pill" title="${u.channel === "main" ? "已手动切到主干尝鲜轨道" : "该仓库未发布 Release，自动回退追踪 main 分支"}">main 分支</span>`
        : "";

  const verBadge = u.remoteVersion
    ? `<span class="pill" style="font-family:var(--font-mono)">${esc(u.localVersion ? `${u.localVersion} → ${u.remoteVersion}` : u.remoteVersion)}</span>`
    : u.remoteSha && u.status === "update-available"
      ? `<span class="pill" style="font-family:var(--font-mono)">${esc(u.localSha ?? "local")} → ${esc(u.remoteSha)}</span>`
      : "";

  const copiesBadge =
    u.copiesCount && u.copiesCount > 1
      ? `<span class="pill" title="升级时会自动同步更新所有物理目录副本">同步 ${u.copiesCount} 份副本</span>`
      : "";

  const staleBadge =
    u.isStale && typeof u.staleDays === "number"
      ? `<span class="pill warn" title="该外部技能上游已超过 180 天未更新；若属于旧模型能力补齐型技能，可考虑收进 Stash 暂存柜">上游 ${u.staleDays} 天未更新</span>`
      : "";

  let sub = "";
  if (u.status === "update-available") {
    const relLink = u.releaseUrl
      ? ` · <a href="${esc(u.releaseUrl)}" target="_blank" rel="noreferrer" style="color:var(--accent)">查看 Release 详情</a>`
      : "";
    const dateStr = u.remoteCommitDate ? ` · ${u.remoteCommitDate.slice(0, 10)}` : "";
    sub = `来源：${esc(srcText)}${dateStr}${relLink}`;
  } else if (u.status === "local-modified") {
    sub = `来源：${esc(srcText)} · 检测到你在本地改过文件，已阻止静默覆盖。`;
  } else if (u.status === "untracked") {
    sub = "当初可能是手动复制安装的，还没登记作者的 GitHub 仓库地址。";
  } else if (u.status === "local-owned") {
    sub = `${esc(OWNER_LABELS[u.owner] ?? "本地自管")}，无需从外部下载更新。`;
  } else if (u.error) {
    sub = `检查遇到问题：${esc(u.error)}`;
  } else {
    sub = `来源：${esc(srcText)} · 当前已经是最新版本。`;
  }

  const notesHtml =
    u.status === "update-available" && (u.releaseNotes || u.remoteCommitMessage)
      ? `<div class="release-excerpt">${esc(u.releaseNotes || u.remoteCommitMessage)}</div>`
      : "";

  let actionBtn = "";
  if (u.status === "update-available") {
    actionBtn = `
      <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end">
        <button class="btn btn-secondary btn-sm" data-preview-update="${esc(u.name)}">预览 Diff</button>
        <button class="btn btn-primary btn-sm" data-apply-update="${esc(u.name)}">安全升级</button>
      </div>
    `;
  } else if (u.status === "local-modified") {
    actionBtn = `
      <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end">
        <button class="btn btn-secondary btn-sm" data-preview-update="${esc(u.name)}" data-preview-force="true">预览 Diff</button>
        <button class="btn btn-warn btn-sm" data-force-update="${esc(u.name)}">备份覆盖</button>
      </div>
    `;
  } else if (u.status === "untracked") {
    actionBtn = `
      <button class="btn btn-primary btn-sm" data-discover-one="${esc(u.name)}">自动查找关联</button>
      <button class="btn-link" data-bind="${esc(u.name)}" data-repo="" data-subpath="">手动填写</button>
    `;
  }

  const channelBtn =
    u.source.kind === "github" && u.source.repo
      ? `<button class="btn-link" data-switch-channel="${esc(u.name)}" data-next-channel="${u.channel === "main" ? "stable" : "main"}">${u.channel === "main" ? "切回稳定版 (Release)" : "切到主干尝鲜 (main)"}</button>`
      : "";

  return `
    <div class="item-card">
      <div class="item-card-body">
        <div class="item-card-title">
          <span>${esc(u.name)}</span>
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
  const avail = state.updates.filter((u) => u.status === "update-available");
  $("#btn-update-all").hidden = avail.length === 0;

  if (state.updates.length === 0) {
    listEl.innerHTML = `<div class="empty-state">还没有检查过远端版本，点击上方「立即检查」即可一次性检测全部技能（同仓库自动聚合为套件）。</div>`;
    renderSnapshotsSection();
    return;
  }

  // Group multi-skill repositories into unified suite update cards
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
      const verBadge = rep.remoteVersion
        ? `<span class="pill" style="font-family:var(--font-mono)">${esc(rep.remoteVersion)}</span>`
        : "";
      const statusPill =
        availItems.length > 0
          ? `<span class="pill update-ready">${availItems.length} / ${items.length} 个待升级</span>`
          : `<span class="pill tool-on">整套 ${items.length} 个均最新</span>`;

      const relLink = rep.releaseUrl
        ? ` · <a href="${esc(rep.releaseUrl)}" target="_blank" rel="noreferrer" style="color:var(--accent)">查看 Release</a>`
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
              ? `<div style="display:flex;gap:6px"><button class="btn btn-secondary btn-sm" data-preview-update="${esc(m.name)}">预览 Diff</button><button class="btn btn-primary btn-sm" data-apply-update="${esc(m.name)}">单独升级</button></div>`
              : m.status === "local-modified"
                ? `<div style="display:flex;gap:6px"><button class="btn btn-secondary btn-sm" data-preview-update="${esc(m.name)}" data-preview-force="true">预览 Diff</button><button class="btn btn-warn btn-sm" data-force-update="${esc(m.name)}">备份覆盖</button></div>`
                : "";
          return `
            <div class="suite-member-row">
              <div>
                <span style="font-family:var(--font-mono);font-weight:600">${esc(m.name)}</span>
                <span class="${meta.cls}" style="margin-left:6px">${esc(meta.label)}</span>
                ${ver ? `<span class="hint" style="margin-left:8px;font-family:var(--font-mono);font-size:11.5px">${esc(ver)}</span>` : ""}
              </div>
              <div>${btn}</div>
            </div>
          `;
        })
        .join("");

      return `
        <div class="suite-group ${expanded ? "expanded" : ""}">
          <div class="suite-header" data-toggle-update-suite="${esc(repo)}">
            <div class="suite-head-left">
              <span class="suite-chevron">▶</span>
              <div>
                <div class="suite-title">
                  <span>${esc(repo)}</span>
                  <span class="pill">仓库套件 · ${items.length} 个技能</span>
                  ${statusPill}
                  ${trackBadge}
                  ${verBadge}
                </div>
                <div class="suite-sub">同仓库技能已聚合展示${dateStr}${relLink} · 点击展开可查看单个成员</div>
              </div>
            </div>
            <div class="suite-head-right" onclick="event.stopPropagation()">
              <button type="button" class="btn-link" data-switch-suite-channel='${allNamesJson}' data-suite-repo="${esc(repo)}" data-next-channel="${allMain ? "stable" : "main"}">${allMain ? "整套切回 Release" : "整套切到 main"}</button>
              ${availItems.length > 0 ? `<button type="button" class="btn btn-primary btn-sm" data-update-suite='${availNamesJson}' data-suite-repo="${esc(repo)}" data-suite-ver="${esc(rep.remoteVersion ?? "最新版")}" data-suite-notes="${esc(notes)}">一键升级套件 (${availItems.length})</button>` : ""}
            </div>
          </div>
          ${notes ? `<div class="suite-notes-wrap"><div class="release-excerpt">${esc(notes)}</div></div>` : ""}
          <div class="suite-body" ${expanded ? "" : "hidden"}>
            ${membersHtml}
          </div>
        </div>
      `;
    })
    .join("");
  renderSnapshotsSection();
}

function formatSnapTime(iso) {
  if (!iso) return "-";
  return String(iso).replace("T", " ").slice(0, 19);
}

function renderSnapshotsSection() {
  const listEl = $("#snapshots-list");
  const metaEl = $("#snapshots-meta");
  if (!listEl || !metaEl) return;
  const snaps = state.snapshots || [];
  metaEl.textContent = `共 ${snaps.length} 条快照（存于 ~/.skill-master/snapshots/）`;
  if (snaps.length === 0) {
    listEl.innerHTML = `<div class="empty-state">暂无回滚快照。执行任意一次「安全升级」时，系统会自动在此保存旧版完整备份。</div>`;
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
              <span class="pill">${s.fileCount} 个文件</span>
            </div>
            <p class="item-card-sub">时间：${esc(formatSnapTime(s.createdAt))} · 快照 ID：<code>${esc(s.id)}</code></p>
          </div>
          <button class="btn btn-secondary btn-sm" data-rollback-snap="${esc(s.id)}" data-rollback-skill="${esc(s.skill)}">回滚到此版本</button>
        </div>
      `;
    })
    .join("");
}

const DOCTOR_CAT_LABELS = {
  runtime: "运行时",
  portability: "跨宿主兼容",
  "silent-failure": "静默失败",
  routing: "路由与篇幅",
};

function renderDoctorView() {
  const allDefs = state.report.defects;
  const sevRank = { HIGH: 0, MEDIUM: 1, LOW: 2 };
  const sortedAll = [...allDefs].sort(
    (a, b) => sevRank[a.severity] - sevRank[b.severity] || a.skill.localeCompare(b.skill)
  );

  // Update category chip counts
  const catCounts = {
    all: sortedAll.length,
    runtime: sortedAll.filter((d) => (d.category ?? "runtime") === "runtime").length,
    portability: sortedAll.filter((d) => d.category === "portability").length,
    "silent-failure": sortedAll.filter((d) => d.category === "silent-failure").length,
    routing: sortedAll.filter((d) => d.category === "routing").length,
  };
  document.querySelectorAll("#doctor-category-filters .seg-btn").forEach((btn) => {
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
    defsEl.innerHTML = `<div class="item-card"><div class="item-card-body"><div class="item-card-title">✅ 当前分类无体检异常</div><p class="item-card-sub">已启用的技能在该维度下全部表现健康。</p></div></div>`;
  } else {
    defsEl.innerHTML = defs
      .map((d) => {
        const sevLabel = d.severity === "HIGH" ? "高风险" : d.severity === "MEDIUM" ? "中度提示" : "轻量建议";
        const sevCls = d.severity === "HIGH" ? "pill danger" : d.severity === "MEDIUM" ? "pill warn" : "pill";
        const catLabel = DOCTOR_CAT_LABELS[d.category ?? "runtime"] ?? "运行时";
        const fixBtn =
          d.kind === "utf8-bom" || d.kind === "skill-md-casing"
            ? `<button class="btn btn-primary btn-sm" data-doctor-fix="${esc(d.skill)}" data-fix-kind="${esc(d.kind)}">一键修复</button>`
            : "";
        return `
          <div class="item-card">
            <div class="item-card-body">
              <div class="item-card-title">
                <span class="${sevCls}">${sevLabel}</span>
                <span class="pill">${esc(catLabel)}</span>
                <span style="font-family:var(--font-mono)">${esc(d.skill)}</span>
                <span class="pill">${esc(AGENT_LABELS[d.agent] ?? d.agent)}</span>
              </div>
              <p class="item-card-sub">${esc(d.detail)}</p>
              <p class="item-card-tip">建议处理：${esc(d.suggestion)}</p>
            </div>
            <div style="display:flex;gap:6px;flex-shrink:0">
              ${fixBtn}
              <button class="btn btn-secondary btn-sm" data-open-drawer="${esc(d.skill)}">查看详情</button>
            </div>
          </div>
        `;
      })
      .join("");
  }

  const diffs = state.report.diffs;
  const diffsEl = $("#diffs-list");
  if (diffs.length === 0) {
    diffsEl.innerHTML = `<div class="item-card"><div class="item-card-body"><div class="item-card-title">✅ 没有多份重复安装</div><p class="item-card-sub">跨工具共享的技能都已经统一成同一份源文件。</p></div></div>`;
  } else {
    diffsEl.innerHTML = diffs
      .map((df) => {
        const info = DIFF_LABELS[df.category] ?? { tag: df.category, cls: "pill", tip: df.summary };
        const sideA = df.agentsA.map((a) => AGENT_LABELS[a] ?? a).join("、");
        const sideB = df.agentsB.map((a) => AGENT_LABELS[a] ?? a).join("、");
        return `
          <div class="item-card">
            <div class="item-card-body">
              <div class="item-card-title">
                <span>${esc(df.name)}</span>
                <span class="${info.cls}">${esc(info.tag)}</span>
              </div>
              <p class="item-card-sub">同时出现在「${esc(sideA)}」和「${esc(sideB)}」</p>
              <p class="item-card-tip">${esc(info.tip)}</p>
            </div>
            <button class="btn btn-secondary btn-sm" data-open-drawer="${esc(df.name)}">查看详情</button>
          </div>
        `;
      })
      .join("");
  }
}

async function openDrawer(skillName) {
  state.drawerSkill = skillName;
  $("#drawer-backdrop").hidden = false;
  $("#detail-drawer").classList.add("open");
  $("#detail-drawer").setAttribute("aria-hidden", "false");
  $("#drawer-name").textContent = skillName;
  $("#drawer-md").textContent = "正在读取技能说明...";

  try {
    const data = await api(`/api/skill-detail?name=${encodeURIComponent(skillName)}`);
    const sk = data.skill;

    $("#drawer-badges").innerHTML = `
      <span class="pill ${sk.visibility === "slash-only" ? "trigger-manual" : "trigger-auto"}" title="${sk.visibility === "slash-only" ? "disable-model-invocation: true，仅手动 /命令触发" : "允许模型自动发现并调用"}">
        ${sk.visibility === "slash-only" ? "/slash 手动触发" : "auto 自动触发"}
      </span>
      <span class="pill ${sk.hasScripts ? "warn" : ""}">
        ${sk.hasScripts ? `含可执行脚本 (${sk.scriptFiles.length})` : "纯文档 SOP"}
      </span>
      ${sk.lineCount ? `<span class="pill">${sk.lineCount} 行</span>` : ""}
      <span class="pill">${esc(OWNER_LABELS[sk.owner] ?? sk.owner)}</span>
    `;
    $("#drawer-desc").textContent = sk.description || "该技能未填写简介，可阅读下方原文了解用途。";

    // Drawer telemetry block
    const telBlock = $("#drawer-telemetry-block");
    if (typeof sk.hits30d === "number") {
      telBlock.hidden = false;
      const byAgentStr = Object.entries(sk.hitsByAgent ?? {})
        .map(([a, n]) => `${AGENT_LABELS[a] ?? a}: ${n} 次`)
        .join(" · ");
      const lastStr = sk.lastSeen ? sk.lastSeen.slice(0, 10) : "近 30 天无记录";
      $("#drawer-telemetry").innerHTML = `
        <div>
          <strong>${sk.hits30d} 次调用（${sk.sessions30d ?? 0} 个会话）</strong><br/>
          <span style="color:var(--muted)">最近使用：${esc(lastStr)}${byAgentStr ? " · " + esc(byAgentStr) : ""}</span>
        </div>
        ${sk.hits30d === 0 && sk.activeAgents.length > 0 ? `<button class="btn btn-warn btn-sm" data-toggle-skill="${esc(sk.name)}" data-currently-on="true">收进 Stash</button>` : ""}
      `;
    } else {
      telBlock.hidden = true;
    }

    // Per-agent independent switches
    const byAgent = new Map();
    for (const inst of sk.instances) {
      byAgent.set(inst.agent, inst);
    }
    $("#drawer-agents").innerHTML = Array.from(byAgent.entries())
      .map(([agent, inst]) => {
        const isOn = inst.status === "active";
        return `
          <div class="agent-switch-row">
            <div>
              <div class="agent-switch-name">${esc(AGENT_LABELS[agent] ?? agent)}</div>
              <div class="agent-switch-path">${esc(inst.isLink ? "快捷链接 → " + (inst.linkTarget ?? "") : inst.path)}</div>
            </div>
            <label class="switch-wrap">
              <span class="switch-state ${isOn ? "on" : ""}">${isOn ? "已启用" : "已暂存"}</span>
              <button type="button" class="switch" role="switch" aria-checked="${isOn}" data-toggle-agent="${esc(agent)}" data-toggle-skill="${esc(sk.name)}" data-currently-on="${isOn}"></button>
            </label>
          </div>
        `;
      })
      .join("");

    // Source box
    if (sk.source.repo) {
      $("#drawer-source").innerHTML = `
        <div>
          <strong>${esc(OWNER_LABELS[sk.owner] ?? sk.owner)}</strong><br/>
          <a href="https://github.com/${esc(sk.source.repo)}" target="_blank" rel="noreferrer" style="color:var(--accent)">github.com/${esc(sk.source.repo)}${sk.source.subpath ? "/" + esc(sk.source.subpath) : ""}</a>
        </div>
        <button class="btn btn-secondary btn-sm" data-bind="${esc(sk.name)}" data-repo="${esc(sk.source.repo)}" data-subpath="${esc(sk.source.subpath ?? "")}">修改来源</button>
      `;
    } else if (sk.owner === "local-dev-repo" || sk.owner === "app-bundled") {
      $("#drawer-source").innerHTML = `<div><strong>${esc(OWNER_LABELS[sk.owner])}</strong><br/><span style="color:var(--muted)">由本机仓库或对应软件自行维护</span></div>`;
    } else {
      $("#drawer-source").innerHTML = `
        <div><strong>暂未关联上游仓库</strong><br/><span style="color:var(--muted)">查找或绑定 GitHub 后可一键查新版并安全升级</span></div>
        <div style="display:flex;gap:6px;flex-shrink:0">
          <button class="btn btn-primary btn-sm" data-discover-one="${esc(sk.name)}">自动查找关联</button>
          <button class="btn btn-secondary btn-sm" data-bind="${esc(sk.name)}" data-repo="" data-subpath="">手动填写</button>
        </div>
      `;
    }

    // Executable scripts block
    const scriptsBlock = $("#drawer-scripts-block");
    if (sk.hasScripts && sk.scriptFiles?.length > 0) {
      scriptsBlock.hidden = false;
      $("#drawer-scripts").innerHTML = sk.scriptFiles
        .map((f) => `<span class="pill" style="font-family:var(--font-mono)">${esc(f)}</span>`)
        .join("");
    } else {
      scriptsBlock.hidden = true;
    }

    // Defects block
    const defBlock = $("#drawer-defects-block");
    if (sk.defects.length > 0) {
      defBlock.hidden = false;
      $("#drawer-defects").innerHTML = sk.defects
        .map((d) => `<div class="safe-tip" style="margin-bottom:6px"><strong>${esc(d.detail)}</strong><p>${esc(d.suggestion)}</p></div>`)
        .join("");
    } else {
      defBlock.hidden = true;
    }

    // Skill-specific snapshots block in drawer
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
  } catch (err) {
    $("#drawer-md").textContent = `加载失败：${err.message}`;
  }
}

function closeDrawer() {
  state.drawerSkill = null;
  $("#drawer-backdrop").hidden = true;
  $("#detail-drawer").classList.remove("open");
  $("#detail-drawer").setAttribute("aria-hidden", "true");
}

function confirmAction({ title, desc, items = [], changelog = "", note = "", danger = false, okText = "确认执行" }) {
  return new Promise((resolve) => {
    const dlg = $("#confirm-dialog");
    $("#confirm-title").textContent = title;
    $("#confirm-desc").textContent = desc;

    const itemsEl = $("#confirm-items");
    if (items.length > 0) {
      itemsEl.hidden = false;
      itemsEl.innerHTML = items.map((n) => `<span class="pill">${esc(n)}</span>`).join("");
    } else {
      itemsEl.hidden = true;
    }

    const clEl = $("#confirm-changelog");
    if (changelog) {
      clEl.hidden = false;
      clEl.textContent = changelog;
    } else {
      clEl.hidden = true;
    }

    const noteEl = $("#confirm-note");
    if (note) {
      noteEl.hidden = false;
      noteEl.textContent = note;
      noteEl.className = danger ? "confirm-note danger" : "confirm-note";
    } else {
      noteEl.hidden = true;
    }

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
  });
}

async function toggleSkills(action, names, agents = undefined) {
  const endpoint = action === "stash" ? "/api/stash" : "/api/unstash";
  const reverseAction = action === "stash" ? "unstash" : "stash";
  try {
    const data = await api(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ names, agents }),
    });
    state.report = data.report;
    state.selected.clear();
    renderAll();
    if (state.drawerSkill) openDrawer(state.drawerSkill);
    $("#reload-banner").hidden = false;
    const verb = action === "stash" ? "已暂存 (Stash)" : "已取出启用";
    const label = names.length === 1 ? `「${names[0]}」` : `${names.length} 个技能`;
    showToast(`${verb} ${label}（Agent 同步可能有几秒延迟）`, () => toggleSkills(reverseAction, names, agents));
  } catch (err) {
    showToast(`操作失败：${err.message}`);
  }
}

async function runCheckUpdates() {
  const btn = $("#btn-check-updates");
  const txt = $("#btn-check-text");
  btn.disabled = true;
  txt.textContent = "正在连接 GitHub 检查...";
  try {
    const data = await api("/api/check-updates", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    state.updates = data.results;
    renderAll();
    const avail = state.updates.filter((u) => u.status === "update-available").length;
    showToast(avail > 0 ? `检查完成：发现 ${avail} 个技能有新版本` : "检查完成：已追踪技能全部为最新版");
  } catch (err) {
    showToast(`检查失败：${err.message}`);
  } finally {
    btn.disabled = false;
    txt.textContent = "检查全部更新";
  }
}

async function runApplyUpdates(names, force = false) {
  showToast(`正在为 ${names.length} 个技能创建备份并升级...`);
  try {
    const data = await api("/api/update", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ names, force }),
    });
    state.report = data.report;
    const snapData = await api("/api/snapshots").catch(() => ({ snapshots: state.snapshots }));
    state.snapshots = snapData.snapshots || [];
    const okCount = data.results.filter((r) => r.updated).length;
    showToast(`升级完成：成功 ${okCount} / ${names.length} 个（旧版已自动备份至快照历史）`);
    await runCheckUpdates();
  } catch (err) {
    showToast(`升级失败：${err.message}`);
  }
}

function switchView(viewName) {
  state.view = viewName;
  document.querySelectorAll(".nav-item").forEach((n) => n.classList.toggle("active", n.dataset.view === viewName));
  const showSkillsPanel = viewName === "skills" || viewName === "stashed";
  $("#view-skills").hidden = !showSkillsPanel;
  $("#view-updates").hidden = viewName !== "updates";
  $("#view-doctor").hidden = viewName !== "doctor";
  $("#view-install").hidden = viewName !== "install";
  $("#page-title").textContent = VIEW_META[viewName].title;
  $("#page-desc").textContent = VIEW_META[viewName].desc;

  if (viewName === "stashed") {
    state.filter = "stashed";
    document.querySelectorAll("#status-filters .seg-btn").forEach((b) =>
      b.classList.toggle("active", b.dataset.filter === "stashed")
    );
    renderSkillsList();
  } else if (viewName === "skills" && state.filter === "stashed") {
    state.filter = "all";
    document.querySelectorAll("#status-filters .seg-btn").forEach((b) =>
      b.classList.toggle("active", b.dataset.filter === "all")
    );
    renderSkillsList();
  }
}

const bindState = {
  detectedSubpath: null,
  manualEdited: false,
  discoveredCandidates: [],
  pickedRepo: null,
};

const batchDiscoverState = {
  results: [],
  selections: new Map(), // skillName -> { checked: boolean, candidateIndex: number }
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
  const sub = c.subpathVerified
    ? c.subpath
      ? `/${c.subpath}`
      : " (根目录)"
    : " (待确认目录)";
  const parts = [`${c.repo}${sub}`];
  if (typeof c.contentSimilarity === "number") parts.push(`相似度 ${Math.round(c.contentSimilarity * 100)}%`);
  if (typeof c.installs === "number") parts.push(`${c.installs.toLocaleString("en-US")} 安装`);
  else if (typeof c.stars === "number") parts.push(`★ ${c.stars}`);
  return parts.join(" · ");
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
    statusEl.textContent = `找到高置信候选源（纯只读推荐）：点击「选定此源」填入下方后，需点击「确认关联」才会保存。`;
  } else {
    statusEl.className = "detect-status warn";
    statusEl.textContent = `找到 ${cands.length} 个候选仓库（存在同名冲突或待核对），请点开链接核实后选定，再点「确认关联」：`;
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
  renderSnapshotsSection();
}

function formatSnapTime(iso) {
  if (!iso) return "-";
  return String(iso).replace("T", " ").slice(0, 19);
}

function renderSnapshotsSection() {
  const listEl = $("#snapshots-list");
  const metaEl = $("#snapshots-meta");
  if (!listEl || !metaEl) return;
  const snaps = state.snapshots || [];
  metaEl.textContent = `共 ${snaps.length} 条快照（存于 ~/.skill-master/snapshots/）`;
  if (snaps.length === 0) {
    listEl.innerHTML = `<div class="empty-state">暂无回滚快照。执行任意一次「安全升级」时，系统会自动在此保存旧版完整备份。</div>`;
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
              <span class="pill">${s.fileCount} 个文件</span>
            </div>
            <p class="item-card-sub">时间：${esc(formatSnapTime(s.createdAt))} · 快照 ID：<code>${esc(s.id)}</code></p>
          </div>
          <button class="btn btn-secondary btn-sm" data-rollback-snap="${esc(s.id)}" data-rollback-skill="${esc(s.skill)}">回滚到此版本</button>
        </div>
      `;
    })
    .join("");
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
    // Pre-fill recommended candidate into form fields for convenience, still requiring explicit "确认关联" click
    if (result?.status === "matched" && result.recommended) {
      applyDiscoveredCandidateToForm(result.recommended, false);
    }
  } catch (err) {
    statusEl.className = "detect-status danger";
    statusEl.textContent = `自动查找失败：${err.message}`;
  } finally {
    btn.disabled = false;
    btn.textContent = "自动查找候选源";
  }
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
      showDetectStatus(`已选定候选源：${cand.repo} → ${where}。核对无误后请点击下方「确认关联」。`, "ok");
    }
  } else {
    $("#bind-subpath").value = "";
    bindState.detectedSubpath = null;
    bindState.manualEdited = false;
    if (showStatus) {
      showDetectStatus(`已填入 ${cand.repo}，可点「识别子目录」或直接点「确认关联」进行扫描验证。`, "warn");
    }
  }
  renderSingleDiscoverCandidates({
    status: cand.confidence === "high" ? "matched" : "ambiguous",
    recommended: cand.confidence === "high" ? cand : undefined,
    candidates: bindState.discoveredCandidates,
  });
}

function updateBatchDiscoverFooter() {
  let count = 0;
  for (const sel of batchDiscoverState.selections.values()) {
    if (sel.checked) count++;
  }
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
    <span class="pill tool-on">高置信推荐 ${matched.length} 个（已预选）</span>
    <span class="pill warn">多源待核对 ${ambiguous.length} 个（默认未选）</span>
    <span class="pill">未找到 ${notFound.length} 个</span>
  `;

  const renderGroup = (title, items) => {
    if (items.length === 0) return "";
    const rowsHtml = items
      .map((r) => {
        const sel = batchDiscoverState.selections.get(r.skill) ?? { checked: false, candidateIndex: 0 };
        const hasCands = r.candidates && r.candidates.length > 0;
        const activeCand = hasCands ? r.candidates[sel.candidateIndex] ?? r.candidates[0] : null;
        const checkedAttr = sel.checked ? "checked" : "";
        const disabledAttr = hasCands ? "" : "disabled";
        const optionsHtml = hasCands
          ? r.candidates
              .map(
                (c, i) =>
                  `<option value="${i}" ${i === sel.candidateIndex ? "selected" : ""}>${esc(formatCandidateOptionLabel(c))}</option>`
              )
              .join("")
          : "";
        const signals = activeCand ? (activeCand.reasons || []).slice(0, 3).join(" · ") : "未在公开索引中找到匹配项";
        const ghLink = activeCand
          ? `<a href="${esc(activeCand.url)}" target="_blank" rel="noreferrer" class="btn-link" style="font-size:12px">打开 GitHub ↗</a>`
          : `<button type="button" class="btn-link" data-manual-bind-from-batch="${esc(r.skill)}">手动填写</button>`;

        return `
          <div class="discover-row ${sel.checked ? "is-checked" : ""}">
            <input type="checkbox" class="discover-row-check" data-disc-skill="${esc(r.skill)}" ${checkedAttr} ${disabledAttr} />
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
      .join("");
    return `<div class="discover-group-title">${esc(title)}</div>${rowsHtml}`;
  };

  container.innerHTML =
    renderGroup("高置信推荐（已默认勾选，请快速核对后确认）", matched) +
    renderGroup("存在多源歧义或待核对（默认不勾选，请选择正确仓库并勾选）", ambiguous) +
    renderGroup("未找到公开仓库（建议保持本地或点右侧手动填写）", notFound);

  if (results.length === 0) {
    container.innerHTML = `<div class="empty-state">太棒了，当前所有外部技能都已经关联了上游 GitHub 仓库！</div>`;
  }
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
        // Only pre-check high-confidence unambiguous matches; ambiguous ones stay unchecked!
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
    const okN = (data.bound || []).length;
    const failN = (data.failed || []).length;
    showToast(
      failN > 0
        ? `已确认关联 ${okN} 个技能，${failN} 个需要手动指定子目录`
        : `已确认关联 ${okN} 个技能（可随时修改或解绑）`
    );
  } catch (err) {
    showToast(`批量关联失败：${err.message}`);
    updateBatchDiscoverFooter();
  }
}

function showDetectStatus(msg, cls = "") {
  const el = $("#bind-detect-status");
  el.textContent = msg;
  el.className = `detect-status ${cls}`.trim();
  el.hidden = false;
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

const diffPreviewState = {
  skill: null,
  force: false,
};

async function openDiffPreviewModal(skillName, force = false) {
  diffPreviewState.skill = skillName;
  diffPreviewState.force = force;
  const dlg = $("#diff-dialog");
  $("#diff-title").textContent = `升级前 Diff 与增量风险预览 · ${skillName}`;
  $("#diff-sub-badges").innerHTML = "";
  $("#diff-content").hidden = true;
  $("#diff-loading").hidden = false;
  const applyBtn = $("#diff-apply-btn");
  applyBtn.disabled = true;
  applyBtn.className = force ? "btn btn-danger" : "btn btn-primary";
  applyBtn.textContent = force ? "先备份并覆盖升级" : "确认安全升级";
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
      ${p.releaseUrl ? `<a href="${esc(p.releaseUrl)}" target="_blank" rel="noreferrer" class="btn-link" style="font-size:12px">查看 Release ↗</a>` : ""}
    `;

    const notesEl = $("#diff-release-notes");
    if (p.releaseNotes) {
      notesEl.hidden = false;
      notesEl.textContent = p.releaseNotes;
    } else {
      notesEl.hidden = true;
    }

    const s = p.summary;
    $("#diff-summary").innerHTML = `
      <span class="pill tool-on">+${s.added} 新增文件</span>
      <span class="pill">~${s.modified} 修改文件</span>
      <span class="pill">-${s.removed} 移除文件</span>
      <span class="pill" style="font-family:var(--font-mono)">+${s.totalAddedLines} / -${s.totalRemovedLines} 行</span>
      ${s.newScriptsCount > 0 ? `<span class="pill warn">新增 ${s.newScriptsCount} 个可执行脚本</span>` : ""}
      ${typeof p.staleDays === "number" && p.staleDays >= 180 ? `<span class="pill warn">上游已 ${p.staleDays} 天未更新</span>` : ""}
    `;

    // Incremental Risk Gate panel
    const riskPanel = $("#diff-risk-panel");
    if (!p.risks || p.risks.length === 0) {
      riskPanel.innerHTML = `<div class="risk-safe-banner">✅ <strong>增量风险审计通过：</strong>本次更新的新增/改动行中，未发现新增高危脚本、远程管道执行、敏感凭据路径或疑似提示词注入。</div>`;
    } else {
      riskPanel.innerHTML = p.risks
        .map((r) => {
          const cls = r.severity === "HIGH" ? "risk-high" : r.severity === "MEDIUM" ? "risk-medium" : "";
          const badgeCls = r.severity === "HIGH" ? "pill danger" : r.severity === "MEDIUM" ? "pill warn" : "pill";
          const loc = r.line ? `${r.file}:${r.line}` : r.file;
          return `
            <div class="risk-card ${cls}">
              <div class="risk-card-head">
                <span class="${badgeCls}">${esc(r.severity)}</span>
                <span style="font-family:var(--font-mono)">${esc(loc)}</span>
                <span>${esc(r.summary)}</span>
              </div>
              <pre class="risk-card-code">${esc(r.snippet)}</pre>
            </div>
          `;
        })
        .join("");
    }

    // File-level unified diff cards
    const changed = (p.files || []).filter((f) => f.status !== "unchanged");
    const filesEl = $("#diff-files");
    if (changed.length === 0) {
      filesEl.innerHTML = `<div class="empty-state">本地文件与远端目标版本内容完全一致（无内容差异）。</div>`;
    } else {
      filesEl.innerHTML = changed
        .map((f, idx) => {
          const tag =
            f.status === "added"
              ? `<span class="pill tool-on">新增</span>`
              : f.status === "removed"
                ? `<span class="pill danger">移除</span>`
                : `<span class="pill">修改</span>`;
          const scriptPill = f.isScript ? `<span class="pill warn">可执行脚本</span>` : "";
          const linesHtml = (f.hunks || [])
            .map((line) => {
              const cls = line.startsWith("@@")
                ? "hunk"
                : line.startsWith("+")
                  ? "add"
                  : line.startsWith("-")
                    ? "del"
                    : "";
              return `<span class="diff-line ${cls}">${esc(line)}</span>`;
            })
            .join("");
          const trunc = f.truncated ? `<span class="diff-line hunk">...（单文件差异较长已截断显示）</span>` : "";
          return `
            <details class="diff-file-card" ${idx < 3 ? "open" : ""}>
              <summary>
                <div class="diff-file-meta">
                  ${tag}
                  <strong>${esc(f.path)}</strong>
                  ${scriptPill}
                </div>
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

async function runRefreshTelemetry() {
  const btn = $("#btn-refresh-telemetry");
  const txt = $("#btn-telemetry-text");
  btn.disabled = true;
  txt.textContent = "扫描本机日志中...";
  try {
    const data = await api("/api/telemetry", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ windowDays: 30 }),
    });
    state.report = data.report;
    renderAll();
    const s = data.summary;
    const coldCount = state.report.skills.filter(
      (sk) => sk.activeAgents.length > 0 && (sk.hits30d ?? 0) === 0
    ).length;
    showToast(
      `30 天调用统计完成（新扫 ${s.filesScanned} / 缓存 ${s.filesCached} 个日志，耗时 ${s.durationMs}ms）：发现 ${coldCount} 个已启用技能零调用`
    );
  } catch (err) {
    showToast(`调用统计失败：${err.message}`);
  } finally {
    btn.disabled = false;
    txt.textContent = state.report?.telemetryUpdatedAt ? "刷新 30 天调用" : "扫描 30 天调用";
  }
}

const installPreviewState = {
  preview: null,
  hasExactOverlap: false,
};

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
  listEl.innerHTML = `<div class="empty-state">正在查询 skills.sh / SkillHub / GitHub...</div>`;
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
                仓库：<a href="${esc(item.url)}" target="_blank" rel="noreferrer" style="color:var(--accent)">${esc(item.repo)} ↗</a>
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
    btn.textContent = "检索候选";
  }
}

async function openInstallPreviewModal(repo, skillName) {
  installPreviewState.preview = null;
  installPreviewState.hasExactOverlap = false;
  const dlg = $("#install-preview-dialog");
  $("#inst-prev-title").textContent = `安装前预检 · ${skillName || repo}`;
  $("#inst-prev-badges").innerHTML = "";
  $("#inst-prev-content").hidden = true;
  $("#inst-prev-loading").hidden = false;
  const confirmBtn = $("#inst-prev-confirm");
  confirmBtn.disabled = true;
  confirmBtn.className = "btn btn-primary";
  confirmBtn.textContent = "确认单源安装";
  dlg.showModal();

  try {
    const data = await api("/api/install-preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repo, skillName }),
    });
    const p = data.preview;
    installPreviewState.preview = p;
    installPreviewState.hasExactOverlap = (p.overlaps || []).some((o) => o.kind === "exact-name");

    $("#inst-prev-title").textContent = `安装前预检 · ${p.skillName}`;
    $("#inst-prev-badges").innerHTML = `
      <span class="pill" style="font-family:var(--font-mono)">${esc(p.repo)}${p.subpath ? "/" + esc(p.subpath) : ""}</span>
      <span class="pill trigger-auto">${p.trackUsed === "release" ? "Release 正式版" : "main 分支"}</span>
      <span class="pill" style="font-family:var(--font-mono)">${esc(p.remoteVersion ?? p.remoteCommitSha)}</span>
      <span class="pill ${p.hasScripts ? "warn" : ""}">${p.hasScripts ? `含可执行脚本 (${p.scriptFiles.length})` : "纯文档 SOP"}</span>
      <span class="pill">${p.fileCount} 文件 · ${p.lineCount} 行</span>
    `;

    // Overlaps panel
    const ovEl = $("#inst-prev-overlaps");
    if (p.overlaps?.length > 0) {
      ovEl.innerHTML = p.overlaps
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
        .join("");
    } else {
      ovEl.innerHTML = `<div class="risk-safe-banner">✅ <strong>防重叠检查通过：</strong>与你当前已安装的技能库无明显同名或功能重叠。</div>`;
    }

    // Risk panel
    const rkEl = $("#inst-prev-risks");
    if (p.risks?.length > 0) {
      rkEl.innerHTML = p.risks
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
        .join("");
    } else {
      rkEl.innerHTML = `<div class="risk-safe-banner">✅ <strong>静态增量风险预检通过：</strong>未发现高危命令、敏感凭据引用或可疑脚本模式。</div>`;
    }

    // Lint panel
    const lnEl = $("#inst-prev-lints");
    if (p.lintWarnings?.length > 0) {
      lnEl.innerHTML = p.lintWarnings
        .map((w) => `<div class="risk-card risk-medium"><div class="risk-card-head"><span class="pill warn">兼容提示</span><span>${esc(w)}</span></div></div>`)
        .join("");
    } else {
      lnEl.innerHTML = "";
    }

    $("#inst-prev-lines").textContent = `${p.lineCount} 行`;
    $("#inst-prev-md").textContent = p.markdownPreview || "(无 SKILL.md 内容)";

    if (installPreviewState.hasExactOverlap) {
      confirmBtn.className = "btn btn-danger";
      confirmBtn.textContent = "先备份并覆盖安装";
    }
    confirmBtn.disabled = false;
    $("#inst-prev-loading").hidden = true;
    $("#inst-prev-content").hidden = false;
  } catch (err) {
    $("#inst-prev-loading").hidden = true;
    $("#inst-prev-content").hidden = false;
    $("#inst-prev-overlaps").innerHTML = `<div class="empty-state">预检失败：${esc(err.message)}</div>`;
    $("#inst-prev-risks").innerHTML = "";
    $("#inst-prev-lints").innerHTML = "";
  }
}

async function confirmInstallFromPreview() {
  const p = installPreviewState.preview;
  if (!p) return;
  const agents = Array.from(document.querySelectorAll("#inst-agent-checks input:checked")).map(
    (el) => el.value
  );
  if (agents.length === 0) {
    showToast("请至少选择一个目标 AI 工具");
    return;
  }
  const btn = $("#inst-prev-confirm");
  btn.disabled = true;
  btn.textContent = "正在单源安装...";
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
      }),
    });
    state.report = data.report;
    $("#install-preview-dialog").close();
    renderAll();
    showToast(data.result?.message || `已安全安装「${p.skillName}」`);
  } catch (err) {
    showToast(`安装失败：${err.message}`);
    btn.disabled = false;
    btn.textContent = installPreviewState.hasExactOverlap ? "先备份并覆盖安装" : "确认单源安装";
  }
}

function openBindModal(name, repo, subpath, autoDiscover = false) {
  resetBindDetectUI();
  $("#bind-skill-name").textContent = name;
  $("#bind-repo").value = repo || "";
  $("#bind-subpath").value = subpath || "";
  if (subpath) {
    bindState.detectedSubpath = subpath;
    bindState.manualEdited = true;
    $("#bind-advanced").open = true;
  }
  $("#bind-dialog").showModal();
  if (autoDiscover) {
    runSingleDiscover(name);
  }
}

async function runBindDetect() {
  const name = $("#bind-skill-name").textContent;
  const repo = $("#bind-repo").value.trim();
  if (!repo) {
    showDetectStatus("请先输入 GitHub 仓库地址。", "warn");
    return;
  }
  const btn = $("#bind-detect-btn");
  btn.disabled = true;
  btn.textContent = "扫描中...";
  showDetectStatus(`正在扫描仓库，寻找「${name}」对应的 SKILL.md...`);
  $("#bind-candidates").hidden = true;
  try {
    const data = await api("/api/detect-subpath", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, repo }),
    });
    if (data.matchedSubpath !== null && data.matchedSubpath !== undefined) {
      bindState.detectedSubpath = data.matchedSubpath;
      bindState.manualEdited = true;
      $("#bind-subpath").value = data.matchedSubpath;
      const where = data.matchedSubpath ? `${data.matchedSubpath}/SKILL.md` : "仓库根目录 (SKILL.md)";
      showDetectStatus(`✅ 已自动定位到：${data.repo} → ${where}`, "ok");
      if (data.candidates && data.candidates.length > 1) {
        renderBindCandidates(data.candidates);
      }
    } else if (data.reason === "ambiguous") {
      showDetectStatus(`仓库 ${data.repo} 中有 ${data.candidates.length} 个 Skill，未找到精确同名目录，请直接点选下方对应目录：`, "warn");
      renderBindCandidates(data.candidates);
    } else {
      showDetectStatus(`未在 ${data.repo} 中扫描到 SKILL.md，请确认地址或展开下方手动填写。`, "danger");
    }
  } catch (err) {
    showDetectStatus(`识别失败：${err.message}`, "danger");
  } finally {
    btn.disabled = false;
    btn.textContent = "识别子目录";
  }
}

// Navigation & Filters
document.querySelectorAll(".nav-item").forEach((btn) => {
  btn.addEventListener("click", () => switchView(btn.dataset.view));
});
$("#reload-banner-close").addEventListener("click", () => { $("#reload-banner").hidden = true; });
$("#card-goto-stashed").addEventListener("click", () => switchView("stashed"));
$("#card-goto-updates").addEventListener("click", () => switchView("updates"));
$("#card-goto-doctor").addEventListener("click", () => switchView("doctor"));
$("#btn-restore-all-stashed").addEventListener("click", async () => {
  const names = state.report.skills.filter((s) => s.stashedAgents.length > 0).map((s) => s.name);
  if (names.length === 0) return;
  const ok = await confirmAction({
    title: `确认一键取出全部 ${names.length} 个已暂存技能？`,
    desc: "它们将原样恢复到各自的 Agent 技能目录中（Junction 链接自动重建）。",
    items: names,
    note: "提示：磁盘操作立即完成，Agent 后台监听与缓存同步可能有数秒延迟（通常下一轮自动生效；若未刷新可新建对话）。",
    okText: "确认取出启用",
  });
  if (ok) toggleSkills("unstash", names);
});

document.querySelectorAll(".agent-nav").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".agent-nav").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    state.agent = btn.dataset.agent;
    switchView("skills");
    renderSkillsList();
  });
});

$("#doctor-category-filters").addEventListener("click", (e) => {
  const btn = e.target.closest(".seg-btn");
  if (!btn) return;
  document.querySelectorAll("#doctor-category-filters .seg-btn").forEach((b) => b.classList.remove("active"));
  btn.classList.add("active");
  state.doctorCategory = btn.dataset.docCat;
  renderDoctorView();
});

$("#status-filters").addEventListener("click", (e) => {
  const btn = e.target.closest(".seg-btn");
  if (!btn) return;
  document.querySelectorAll("#status-filters .seg-btn").forEach((b) => b.classList.remove("active"));
  btn.classList.add("active");
  state.filter = btn.dataset.filter;
  renderSkillsList();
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
  const btn = e.target.closest(".seg-btn");
  if (!btn) return;
  document.querySelectorAll("#group-mode-toggle .seg-btn").forEach((b) => b.classList.remove("active"));
  btn.classList.add("active");
  state.groupMode = btn.dataset.groupMode;
  renderSkillsList();
});
$("#check-all").addEventListener("change", (e) => {
  const rows = getFilteredSkills();
  if (e.target.checked) rows.forEach((r) => state.selected.add(r.name));
  else rows.forEach((r) => state.selected.delete(r.name));
  renderSkillsList();
});

// Delegated interactions
document.addEventListener("click", (e) => {
  const chk = e.target.closest(".row-check");
  if (chk) {
    if (chk.checked) state.selected.add(chk.dataset.name);
    else state.selected.delete(chk.dataset.name);
    updateBatchDock();
    return;
  }

  const toggle = e.target.closest("[data-toggle-skill]");
  if (toggle) {
    const skillName = toggle.dataset.toggleSkill;
    const isOn = toggle.dataset.currentlyOn === "true";
    const specificAgent = toggle.dataset.toggleAgent
      ? [toggle.dataset.toggleAgent]
      : state.agent !== "all"
        ? [state.agent]
        : undefined;
    toggleSkills(isOn ? "stash" : "unstash", [skillName], specificAgent);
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

  const drawerTrigger = e.target.closest("[data-open-drawer]");
  if (drawerTrigger) {
    openDrawer(drawerTrigger.dataset.openDrawer);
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
    const skill = docFix.dataset.doctorFix;
    const kind = docFix.dataset.fixKind;
    api("/api/doctor-fix", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: skill, kind }),
    })
      .then((data) => {
        state.report = data.report;
        renderAll();
        showToast(data.message || `已修复「${skill}」`);
      })
      .catch((err) => showToast(`修复失败：${err.message}`));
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
    const copiesTip =
      info?.copiesCount && info.copiesCount > 1
        ? `将自动同步更新全部 ${info.copiesCount} 份本地物理副本。`
        : "";
    confirmAction({
      title: `确认安全升级「${name}」（${verJump}）？`,
      desc: info?.source?.repo
        ? `来源：${info.source.repo}（${info.trackUsed === "release" ? "Release 正式版" : "main 分支"}）。${copiesTip}`
        : `将从上游源拉取最新版本。${copiesTip}`,
      changelog: info?.releaseNotes || info?.remoteCommitMessage || "",
      note: "安全保障：写入前会自动将当前旧版完整备份至 ~/.skill-master/snapshots/，并自动保留 config/servers.json 等私有配置。",
      okText: "确认升级",
    }).then((ok) => { if (ok) runApplyUpdates([name], false); });
    return;
  }

  const suiteToggle = e.target.closest("[data-toggle-suite]");
  if (suiteToggle) {
    const key = suiteToggle.dataset.toggleSuite;
    if (state.expandedSuites.has(key)) state.expandedSuites.delete(key);
    else state.expandedSuites.add(key);
    renderSkillsList();
    return;
  }

  const updSuiteToggle = e.target.closest("[data-toggle-update-suite]");
  if (updSuiteToggle) {
    const repo = updSuiteToggle.dataset.toggleUpdateSuite;
    if (state.expandedUpdateSuites.has(repo)) state.expandedUpdateSuites.delete(repo);
    else state.expandedUpdateSuites.add(repo);
    renderUpdatesView();
    return;
  }

  const suiteStash = e.target.closest("[data-suite-stash]");
  if (suiteStash) {
    const names = JSON.parse(suiteStash.dataset.suiteStash);
    const label = suiteStash.dataset.suiteLabel;
    const agents = state.agent !== "all" ? [state.agent] : undefined;
    confirmAction({
      title: `确认暂存整个套件「${label}」（共 ${names.length} 个技能）？`,
      desc: "套件内所有技能都会安全收进 Stash 暂存柜（不删文件），随时可在「暂存柜」页一键取出。",
      items: names,
      note: "提示：磁盘操作立即完成，Agent 后台监听与缓存同步可能有数秒延迟。",
      okText: "确认暂存整套",
    }).then((ok) => { if (ok) toggleSkills("stash", names, agents); });
    return;
  }

  const suiteUnstash = e.target.closest("[data-suite-unstash]");
  if (suiteUnstash) {
    const names = JSON.parse(suiteUnstash.dataset.suiteUnstash);
    const label = suiteUnstash.dataset.suiteLabel;
    const agents = state.agent !== "all" ? [state.agent] : undefined;
    confirmAction({
      title: `确认取出整个套件「${label}」（共 ${names.length} 个技能）？`,
      desc: "套件内所有已暂存技能将原样恢复到各自的 Agent 目录。",
      items: names,
      note: "提示：磁盘操作立即完成，Agent 后台监听与缓存同步可能有数秒延迟。",
      okText: "确认取出整套",
    }).then((ok) => { if (ok) toggleSkills("unstash", names, agents); });
    return;
  }

  const updSuite = e.target.closest("[data-update-suite]");
  if (updSuite) {
    const names = JSON.parse(updSuite.dataset.updateSuite);
    const repo = updSuite.dataset.suiteRepo;
    const ver = updSuite.dataset.suiteVer;
    const notes = updSuite.dataset.suiteNotes || "";
    confirmAction({
      title: `确认一键升级套件「${repo}」至 ${ver}（${names.length} 个技能）？`,
      desc: "将统一从该仓库拉取对应版本的最新文件并同步到所有物理副本。",
      items: names,
      changelog: notes,
      note: "安全保障：升级前自动备份每个技能的当前旧版至 ~/.skill-master/snapshots/，并跳过本地已修改项。",
      okText: `确认升级整套 (${names.length})`,
    }).then((ok) => { if (ok) runApplyUpdates(names, false); });
    return;
  }

  const chSuite = e.target.closest("[data-switch-suite-channel]");
  if (chSuite) {
    const names = JSON.parse(chSuite.dataset.switchSuiteChannel);
    const repo = chSuite.dataset.suiteRepo;
    const nextChannel = chSuite.dataset.nextChannel;
    showToast(`正在将套件「${repo}」切换到 ${nextChannel === "main" ? "main 主干" : "Release 稳定版"} 并重新检查...`);
    api("/api/set-channel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ names, channel: nextChannel }),
    })
      .then((data) => {
        state.report = data.report;
        for (const r of data.updateResults || []) {
          const idx = state.updates.findIndex((x) => x.name === r.name);
          if (idx >= 0) state.updates[idx] = r;
          else state.updates.push(r);
        }
        renderAll();
        showToast(`已切换套件「${repo}」轨道为 ${nextChannel === "main" ? "main 主干" : "Release 稳定版"}`);
      })
      .catch((err) => showToast(`切换失败：${err.message}`));
    return;
  }

  const chBtn = e.target.closest("[data-switch-channel]");
  if (chBtn) {
    const name = chBtn.dataset.switchChannel;
    const nextChannel = chBtn.dataset.nextChannel;
    showToast(`正在将「${name}」切换到 ${nextChannel === "main" ? "main 主干" : "Release 稳定版"} 并重新检查...`);
    api("/api/set-channel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, channel: nextChannel }),
    })
      .then((data) => {
        state.report = data.report;
        if (data.updateResult) {
          const idx = state.updates.findIndex((x) => x.name === name);
          if (idx >= 0) state.updates[idx] = data.updateResult;
          else state.updates.push(data.updateResult);
        }
        renderAll();
        showToast(`已切换「${name}」轨道为 ${nextChannel === "main" ? "main 主干" : "Release 稳定版"}`);
      })
      .catch((err) => showToast(`切换失败：${err.message}`));
    return;
  }

  const fupd = e.target.closest("[data-force-update]");
  if (fupd) {
    const name = fupd.dataset.forceUpdate;
    confirmAction({
      title: `确认覆盖本地修改并升级「${name}」？`,
      desc: "系统检测到你在本地修改过该技能的内容。继续操作将用上游最新版本覆盖你的本地改动。",
      note: "高危操作提示：当前版本会先完整快照备份到 ~/.skill-master/snapshots/，如有需要仍可手动回滚。",
      danger: true,
      okText: "先备份并覆盖升级",
    }).then((ok) => { if (ok) runApplyUpdates([name], true); });
    return;
  }
});

$("#btn-batch-stash").addEventListener("click", async () => {
  const names = Array.from(state.selected);
  if (names.length === 0) return;
  const agents = state.agent !== "all" ? [state.agent] : undefined;
  const ok = await confirmAction({
    title: `确认批量暂存这 ${names.length} 个技能？`,
    desc: "暂存不会删除文件，目录将安全收进 ~/.skill-master/stash/（快捷链接仅摘除不碰源仓库），随时可在「暂存柜」页取出。",
    items: names,
    note: "提示：磁盘操作立即完成，Agent 后台监听与缓存同步可能有数秒延迟（通常下一轮自动生效；若未刷新可新建对话）。",
    okText: "确认暂存 (Stash)",
  });
  if (ok) toggleSkills("stash", names, agents);
});
$("#btn-batch-unstash").addEventListener("click", async () => {
  const names = Array.from(state.selected);
  if (names.length === 0) return;
  const agents = state.agent !== "all" ? [state.agent] : undefined;
  const ok = await confirmAction({
    title: `确认批量取出并启用这 ${names.length} 个技能？`,
    desc: "所选技能将原样恢复到各自的 Agent 技能目录。",
    items: names,
    note: "提示：磁盘操作立即完成，Agent 后台监听与缓存同步可能有数秒延迟（通常下一轮自动生效；若未刷新可新建对话）。",
    okText: "确认取出启用",
  });
  if (ok) toggleSkills("unstash", names, agents);
});
$("#btn-batch-clear").addEventListener("click", () => {
  state.selected.clear();
  $("#check-all").checked = false;
  renderSkillsList();
});

$("#drawer-close").addEventListener("click", closeDrawer);
$("#drawer-backdrop").addEventListener("click", closeDrawer);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && state.drawerSkill) closeDrawer();
});

$("#btn-refresh-telemetry").addEventListener("click", runRefreshTelemetry);
$("#btn-stash-all-cold").addEventListener("click", async () => {
  const names = state.report.skills
    .filter((s) => s.activeAgents.length > 0 && (s.hits30d ?? 0) === 0)
    .map((s) => s.name);
  if (names.length === 0) return;
  const ok = await confirmAction({
    title: `确认一键暂存全部 ${names.length} 个近 30 天零调用技能？`,
    desc: "它们将安全移入 ~/.skill-master/stash/ 暂存柜（不删文件），帮你降低 Agent 隐式路由噪音，随时可一键取出。",
    items: names,
    note: "提示：可先在列表取消不想暂存的技能，或后续随时在「暂存柜 (Stash)」页一键恢复。",
    okText: `确认暂存 (${names.length})`,
  });
  if (ok) toggleSkills("stash", names);
});
$("#install-search-form").addEventListener("submit", runInstallSearch);
$("#inst-prev-cancel").addEventListener("click", () => $("#install-preview-dialog").close());
$("#inst-prev-close-x").addEventListener("click", () => $("#install-preview-dialog").close());
$("#inst-prev-confirm").addEventListener("click", confirmInstallFromPreview);

$("#btn-refresh").addEventListener("click", () => loadScan().then(() => showToast("已重新扫描本机技能")));
$("#btn-check-updates").addEventListener("click", runCheckUpdates);
$("#btn-check-updates-2").addEventListener("click", runCheckUpdates);
$("#btn-update-all").addEventListener("click", async () => {
  const names = state.updates.filter((u) => u.status === "update-available").map((u) => u.name);
  if (names.length === 0) return;
  const ok = await confirmAction({
    title: `确认一键安全升级全部 ${names.length} 个技能？`,
    desc: "将逐个从各自对应的上游仓库拉取最新版本。",
    items: names,
    note: "安全保障：每个技能升级前都会自动创建回滚快照（~/.skill-master/snapshots/），并跳过已被本地修改的受保护技能。",
    okText: `确认升级 ${names.length} 个`,
  });
  if (ok) runApplyUpdates(names, false);
});

$("#diff-cancel").addEventListener("click", () => $("#diff-dialog").close());
$("#diff-close-x").addEventListener("click", () => $("#diff-dialog").close());
$("#diff-apply-btn").addEventListener("click", () => {
  const skill = diffPreviewState.skill;
  const force = diffPreviewState.force;
  if (!skill) return;
  $("#diff-dialog").close();
  runApplyUpdates([skill], force);
});

$("#btn-discover-batch").addEventListener("click", openBatchDiscoverModal);
$("#btn-discover-batch-2").addEventListener("click", openBatchDiscoverModal);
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
    const skill = manualBtn.dataset.manualBindFromBatch;
    $("#discover-dialog").close();
    openBindModal(skill, "", "", false);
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
  const idx = Number.parseInt(btn.dataset.pickDiscovered, 10);
  const cand = bindState.discoveredCandidates[idx];
  if (cand) applyDiscoveredCandidateToForm(cand, true);
});
$("#bind-repo").addEventListener("input", () => {
  bindState.detectedSubpath = null;
  bindState.manualEdited = false;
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
  showDetectStatus(`已选择目录：${sub || "(仓库根目录)"}，点击「确认关联」即可完成保存。`, "ok");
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
      body: JSON.stringify({
        name,
        repo,
        subpath,
        manualSubpath: bindState.manualEdited,
      }),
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
    $("#bind-dialog").close();
    renderAll();
    if (state.drawerSkill === name) openDrawer(name);
    const subLabel = data.binding.subpath ? `/${data.binding.subpath}` : "（根目录）";
    showToast(`已自动关联「${name}」→ ${data.binding.repo}${subLabel}`);
  } catch (err) {
    showDetectStatus(`关联失败：${err.message}`, "danger");
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = "确认关联";
  }
});

$("#toast-undo").addEventListener("click", () => {
  if (state.lastUndo) {
    const fn = state.lastUndo;
    state.lastUndo = null;
    $("#toast").hidden = true;
    fn();
  }
});

$("#btn-theme").addEventListener("click", () => {
  const isDark = document.documentElement.getAttribute("data-theme") === "dark";
  document.documentElement.setAttribute("data-theme", isDark ? "light" : "dark");
  $("#theme-label").textContent = isDark ? "切换深色外观" : "切换浅色外观";
});

loadScan().catch((err) => showToast(`加载失败：${err.message}`));
