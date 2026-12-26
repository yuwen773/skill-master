import fs from "node:fs";
import path from "node:path";
import type {
  AgentId,
  InstallApplyResult,
  InstallOverlapWarning,
  InstallPreviewResult,
  RegistrySearchItem,
  UnifiedSkill,
} from "../types.js";
import { buildUpdateDiffFromMaps, isExecutableScriptPath } from "./diff-preview.js";
import { computeTextSimilarity } from "./discovery.js";
import { parseFrontmatter } from "./frontmatter.js";
import { computeSkillContentHash, isPreservedLocalConfig, walkSkillFiles } from "./hash.js";
import { refreshAgentRegistry, type RuntimePaths } from "./paths.js";
import { isValidSkillName } from "./skill-name.js";
import { createSkillSnapshot } from "./snapshots.js";
import {
  bindUserSource,
  computeCopyHashes,
  normalizeGithubRepo,
  parseGithubInput,
  readUserRegistry,
  writeUserRegistry,
} from "./sources.js";
import { fetchRepoTree, getGitHubToken, matchSkillSubpathFromPaths } from "./updater.js";
import { encodeGithubPath, pruneEmptySubdirs, resolveContainedRemotePath } from "./remote-path.js";
import { SKILL_MASTER_VERSION } from "../version.js";
import { fetchWithRetry } from "./fetch-with-retry.js";

export { isValidSkillName };

/**
 * Searches skills.sh + SkillHub (or directly inspects a GitHub owner/repo URL)
 * to discover upstream skills, tagging which ones are already installed locally.
 */
export async function searchUpstreamRegistries(
  rawQuery: string,
  installedNames: Set<string>,
  options?: { fetchFn?: typeof fetch; timeoutMs?: number }
): Promise<{ items: RegistrySearchItem[]; warnings: string[] }> {
  const query = rawQuery.trim();
  const fetchFn = options?.fetchFn ?? fetch;
  const timeoutMs = options?.timeoutMs ?? 8000;
  const warnings: string[] = [];

  if (!query) return { items: [], warnings: [] };

  // Direct GitHub repo / URL input -> list SKILL.md entries straight from the repo tree
  const direct = parseGithubInput(query);
  if (direct.repo && (query.includes("/") || query.includes("github.com"))) {
    try {
      const token = getGitHubToken();
      const tree = await fetchRepoTree(direct.repo, "stable", undefined, token);
      const blobPaths = tree.blobs.map((b) => b.path);
      const mdPaths = blobPaths.filter((p) => p === "SKILL.md" || p.endsWith("/SKILL.md"));
      const items: RegistrySearchItem[] = mdPaths.slice(0, 20).map((mdPath) => {
        const sub = mdPath === "SKILL.md" ? "" : mdPath.slice(0, -"/SKILL.md".length);
        const derivedName = sub
          ? sub.split("/").pop() || direct.repo!.split("/")[1]
          : direct.repo!.split("/")[1];
        return {
          repo: direct.repo!,
          url: sub
            ? `https://github.com/${direct.repo}/tree/${tree.ref}/${sub}`
            : `https://github.com/${direct.repo}`,
          skillId: derivedName,
          name: derivedName,
          provider: "github",
          description: sub ? `GitHub 仓库子目录：${sub}` : "GitHub 仓库根目录 SKILL.md",
          alreadyInstalled: installedNames.has(derivedName.toLowerCase()),
        };
      });
      if (items.length === 0) {
        warnings.push(`仓库 ${direct.repo} 中未检测到任何 SKILL.md 文件。`);
      }
      return { items, warnings };
    } catch (err) {
      warnings.push(
        `读取 GitHub 仓库 ${direct.repo} 失败：${err instanceof Error ? err.message : String(err)}`
      );
      return { items: [], warnings };
    }
  }

  // Otherwise query skills.sh and SkillHub in parallel
  const [shRes, hubRes] = await Promise.allSettled([
    (async () => {
      const res = await fetchFn(
        `https://skills.sh/api/search?q=${encodeURIComponent(query)}&limit=10`,
        {
          headers: { "User-Agent": `skill-master/${SKILL_MASTER_VERSION}`, Accept: "application/json" },
          signal: AbortSignal.timeout(timeoutMs),
        }
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as {
        skills?: Array<{
          source?: string;
          skillId?: string;
          name?: string;
          installs?: number;
        }>;
      };
    })(),
    (async () => {
      const res = await fetchFn(
        `https://api.skillhub.cn/api/skills?keyword=${encodeURIComponent(query)}&limit=10`,
        {
          headers: { "User-Agent": `skill-master/${SKILL_MASTER_VERSION}`, Accept: "application/json" },
          signal: AbortSignal.timeout(timeoutMs),
        }
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as {
        data?: {
          skills?: Array<{
            slug?: string;
            name?: string;
            upstream_url?: string | null;
            description?: string;
            description_zh?: string;
            stars?: number;
            downloads?: number;
          }>;
        };
      };
    })(),
  ]);

  const byKey = new Map<string, RegistrySearchItem>();

  if (shRes.status === "fulfilled") {
    for (const s of shRes.value.skills ?? []) {
      const repo = normalizeGithubRepo(s.source);
      const skillId = (s.skillId || s.name || "").trim();
      if (!repo || !skillId) continue;
      const key = `${repo.toLowerCase()}::${skillId.toLowerCase()}`;
      byKey.set(key, {
        repo,
        url: `https://github.com/${repo}`,
        skillId,
        name: s.name || skillId,
        provider: "skills-sh",
        installs: typeof s.installs === "number" ? s.installs : undefined,
        alreadyInstalled: installedNames.has(skillId.toLowerCase()),
      });
    }
  } else {
    warnings.push(
      `skills.sh 检索失败：${shRes.reason instanceof Error ? shRes.reason.message : String(shRes.reason)}`
    );
  }

  if (hubRes.status === "fulfilled") {
    for (const s of hubRes.value.data?.skills ?? []) {
      const repo = normalizeGithubRepo(s.upstream_url);
      const slug = (s.slug || s.name || "").trim();
      if (!repo || !slug) continue;
      const key = `${repo.toLowerCase()}::${slug.toLowerCase()}`;
      const existing = byKey.get(key);
      if (existing) {
        if (!existing.descriptionZh && s.description_zh) {
          existing.descriptionZh = s.description_zh.slice(0, 180);
        }
        if (typeof s.stars === "number") existing.stars = s.stars;
      } else {
        byKey.set(key, {
          repo,
          url: `https://github.com/${repo}`,
          skillId: slug,
          name: s.name || slug,
          provider: "skillhub",
          stars: typeof s.stars === "number" ? s.stars : undefined,
          description: s.description?.slice(0, 180),
          descriptionZh: s.description_zh?.slice(0, 180),
          alreadyInstalled: installedNames.has(slug.toLowerCase()),
        });
      }
    }
  } else {
    warnings.push(
      `SkillHub 检索失败：${hubRes.reason instanceof Error ? hubRes.reason.message : String(hubRes.reason)}`
    );
  }

  const items = Array.from(byKey.values())
    .sort((a, b) => (b.installs ?? 0) - (a.installs ?? 0) || (b.stars ?? 0) - (a.stars ?? 0))
    .slice(0, 12);

  return { items, warnings };
}

/**
 * Pure local overlap detector: checks whether a candidate skill collides by name
 * OR overlaps semantically with already-installed skills (to prevent routing bloat).
 */
export function detectSkillOverlaps(
  skillName: string,
  remoteDescription: string,
  remoteSkillMd: string,
  existingSkills: UnifiedSkill[]
): InstallOverlapWarning[] {
  const warnings: InstallOverlapWarning[] = [];
  const targetLower = skillName.trim().toLowerCase();
  const remoteCorpus = `${skillName} ${remoteDescription} ${remoteSkillMd.slice(0, 1000)}`;

  for (const sk of existingSkills) {
    const existingStatus: "active" | "stashed" = sk.activeAgents.length > 0 ? "active" : "stashed";
    if (sk.name.toLowerCase() === targetLower) {
      warnings.push({
        existingSkill: sk.name,
        kind: "exact-name",
        similarity: 1,
        existingStatus,
        reason:
          existingStatus === "active"
            ? `本机已启用同名技能「${sk.name}」，直接安装会覆盖现有目录。`
            : `本机暂存柜中已存在同名技能「${sk.name}」，可先直接恢复使用。`,
      });
      continue;
    }

    const existingCorpus = `${sk.name} ${sk.description || ""}`;
    const sim = computeTextSimilarity(remoteCorpus, existingCorpus);
    if (sim >= 0.22) {
      const pct = Math.round(sim * 100);
      warnings.push({
        existingSkill: sk.name,
        kind: "semantic-overlap",
        similarity: sim,
        existingStatus,
        reason: `与已有技能「${sk.name}」（${existingStatus === "active" ? "已启用" : "已暂存"}）功能描述相似度达 ${pct}%，同时启用可能引发隐式路由抢触发。`,
      });
    }
  }

  warnings.sort((a, b) => b.similarity - a.similarity);
  return warnings.slice(0, 4);
}

/**
 * 100% READ-ONLY pre-install gate (like `gh skill preview` + overlap radar + risk gate):
 * downloads files in memory, checks local overlaps, scans incremental risks, and runs lint checks.
 */
export async function previewSkillInstall(
  repoInput: string,
  skillNameHint: string | undefined,
  existingSkills: UnifiedSkill[],
  subpathHint?: string
): Promise<InstallPreviewResult> {
  const parsed = parseGithubInput(repoInput);
  if (!parsed.repo) {
    throw new Error(`无法识别 GitHub 仓库地址：${repoInput}`);
  }
  const repo = parsed.repo;
  const token = getGitHubToken();
  const tree = await fetchRepoTree(repo, "stable", undefined, token);
  const blobPaths = tree.blobs.map((b) => b.path);

  let subpath = (subpathHint ?? parsed.subpath ?? "").replace(/^\/+|\/+$/g, "");
  let skillName = (skillNameHint ?? "").trim();

  if (!subpathHint && !parsed.subpath) {
    const guessName = skillName || repo.split("/")[1];
    const matched = matchSkillSubpathFromPaths(guessName, blobPaths);
    if (matched.matchedSubpath !== null) {
      subpath = matched.matchedSubpath;
    } else if (matched.candidates.length === 1) {
      subpath = matched.candidates[0];
    } else if (matched.candidates.length > 1) {
      throw new Error(
        `仓库 ${repo} 包含多个技能（${matched.candidates.slice(0, 6).join(", ")}），请指定具体技能名或子目录链接。`
      );
    } else {
      throw new Error(`未在仓库 ${repo} 中找到任何 SKILL.md 文件。`);
    }
  }

  const prefix = subpath ? `${subpath}/` : "";
  const matchedBlobs = tree.blobs.filter((b) => (prefix ? b.path.startsWith(prefix) : true));
  if (matchedBlobs.length === 0) {
    throw new Error(`在 ${repo}/${subpath}@${tree.ref} 中未找到任何文件。`);
  }

  const remoteFiles = new Map<string, Buffer>();
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const previewRoot = path.resolve(path.sep, "__skill_preview_root__");
  const queue: Array<{ blob: (typeof matchedBlobs)[number]; rel: string }> = [];
  for (const blob of matchedBlobs) {
    const rawRel = prefix ? blob.path.slice(prefix.length) : blob.path;
    if (!rawRel) continue;
    // Validate every remote path and retain its normalized posix form
    const dest = resolveContainedRemotePath(previewRoot, rawRel);
    const rel = path.relative(previewRoot, dest).split(path.sep).join("/");
    if (isPreservedLocalConfig(rel)) continue;
    queue.push({ blob, rel });
  }
  if (!queue.some((item) => item.rel.toLowerCase() === "skill.md")) {
    throw new Error(`在 ${repo}/${subpath || "(根目录)"} 中未找到 SKILL.md，无法作为技能预览或安装。`);
  }

  let cursor = 0;
  async function worker() {
    while (cursor < queue.length) {
      const item = queue[cursor++];
      const rawUrl = `https://raw.githubusercontent.com/${repo}/${tree.commitSha}/${encodeGithubPath(item.blob.path)}`;
      const res = await fetchWithRetry(rawUrl, { headers }, { timeoutMs: 15000 });
      if (!res.ok) throw new Error(`下载预览文件失败 ${item.blob.path}: HTTP ${res.status}`);
      remoteFiles.set(item.rel, Buffer.from(await res.arrayBuffer()));
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, queue.length) }, () => worker()));

  const skillMdBuf =
    remoteFiles.get("SKILL.md") ??
    Array.from(remoteFiles.entries()).find(([k]) => k.toLowerCase() === "skill.md")?.[1];
  const skillMdText = skillMdBuf ? skillMdBuf.toString("utf8") : "";
  const { frontmatter } = parseFrontmatter(skillMdText);

  if (!skillName) {
    skillName =
      frontmatter.name?.trim() ||
      (subpath ? subpath.split("/").pop() : repo.split("/")[1]) ||
      "unnamed-skill";
  }

  const { files, risks } = buildUpdateDiffFromMaps(new Map(), remoteFiles);
  const scriptFiles = files.filter((f) => f.isScript).map((f) => f.path);
  const lineCount = skillMdText === "" ? 0 : skillMdText.replace(/\r\n/g, "\n").split("\n").length;
  const description = frontmatter.description ?? "";

  const overlaps = detectSkillOverlaps(skillName, description, skillMdText, existingSkills);

  // Pre-flight Doctor v2 lint summary
  const lintWarnings: string[] = [];
  if (skillMdBuf && skillMdBuf.length >= 3 && skillMdBuf[0] === 0xef && skillMdBuf[1] === 0xbb && skillMdBuf[2] === 0xbf) {
    lintWarnings.push("SKILL.md 含 UTF-8 BOM 头（Codex 严格 YAML 解析可能跳过）。");
  }
  if (lineCount > 500) {
    lintWarnings.push(`SKILL.md 共 ${lineCount} 行（超过 500 行建议上限，可能拉低模型注意力）。`);
  }
  if (description.length > 1536) {
    lintWarnings.push(`description 长达 ${description.length} 字符（超过 Claude Code 1,536 字符截断线）。`);
  }
  if (!description.trim()) {
    lintWarnings.push("frontmatter 缺少 description 字段，无法可靠自动触发。");
  }

  return {
    skillName,
    repo,
    subpath,
    trackUsed: tree.trackUsed,
    remoteVersion: tree.versionTag,
    remoteCommitSha: tree.commitSha.slice(0, 10),
    remoteCommitFullSha: tree.commitSha,
    remoteCommitDate: tree.commitDate,
    releaseUrl: tree.releaseUrl,
    description,
    lineCount,
    fileCount: remoteFiles.size,
    hasScripts: scriptFiles.length > 0,
    scriptFiles,
    overlaps,
    risks,
    lintWarnings,
    markdownPreview: skillMdText.slice(0, 6000),
  };
}

/**
 * Installs a reviewed GitHub skill cleanly into ONE canonical directory + Directory Junctions
 * for additional selected agents, and writes full Provenance binding into ~/.skill-master/registry.json.
 */
export async function installSkillFromGitHub(
  paths: RuntimePaths,
  opts: {
    repo: string;
    skillName: string;
    subpath?: string;
    agents?: AgentId[];
    overwrite?: boolean;
    expectedCommitSha?: string;
  }
): Promise<InstallApplyResult> {
  const parsed = parseGithubInput(opts.repo);
  if (!parsed.repo) {
    throw new Error(`无法识别 GitHub 仓库地址：${opts.repo}`);
  }
  const repo = parsed.repo;
  const skillName = opts.skillName.trim();
  if (!isValidSkillName(skillName)) {
    throw new Error(`非法技能名称 "${skillName}"（仅允许字母、数字、点、横杠与下划线）。`);
  }

  refreshAgentRegistry(paths);
  const targetAgents: AgentId[] =
    opts.agents && opts.agents.length > 0
      ? Array.from(new Set(opts.agents.filter((a): a is AgentId => Boolean(paths.agentDirs[a]))))
      : ["agents"];
  if (targetAgents.length === 0) {
    throw new Error("未找到任何有效的目标 AI 工具目录。");
  }

  // Prefer "agents" as the canonical physical owner if selected; otherwise first selected agent
  const canonicalAgent: AgentId = targetAgents.includes("agents") ? "agents" : targetAgents[0];
  const canonicalDir = path.join(paths.agentDirs[canonicalAgent], skillName);

  if (fs.existsSync(canonicalDir) && !opts.overwrite) {
    return {
      skillName,
      installed: false,
      repo,
      subpath: opts.subpath ?? "",
      linkedAgents: [],
      filesWritten: 0,
      message: `目标目录已存在：${canonicalDir}（如需覆盖，请明确确认覆盖）。`,
    };
  }

  const token = getGitHubToken();
  const tree = await fetchRepoTree(repo, "stable", undefined, token);
  if (opts.expectedCommitSha && tree.commitSha !== opts.expectedCommitSha) {
    return {
      skillName,
      installed: false,
      repo,
      subpath: opts.subpath ?? "",
      linkedAgents: [],
      filesWritten: 0,
      message: `上游仓库在预检后已更新（${opts.expectedCommitSha.slice(0, 10)} → ${tree.commitSha.slice(0, 10)}），已中止安装，请重新预检后再确认。`,
    };
  }
  const subpath = (opts.subpath ?? parsed.subpath ?? "").replace(/^\/+|\/+$/g, "");
  const prefix = subpath ? `${subpath}/` : "";
  const matchedBlobs = tree.blobs.filter((b) => (prefix ? b.path.startsWith(prefix) : true));
  if (matchedBlobs.length === 0) {
    throw new Error(`在 ${repo}/${subpath}@${tree.ref} 中未找到任何文件。`);
  }

  // Download all files into memory first (atomic failure before touching disk)
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const downloaded: Array<{ relPath: string; buf: Buffer }> = [];
  const queue: Array<{ blob: (typeof matchedBlobs)[number]; relPath: string }> = [];
  for (const blob of matchedBlobs) {
    const rawRelPath = prefix ? blob.path.slice(prefix.length) : blob.path;
    if (!rawRelPath) continue;
    const dest = resolveContainedRemotePath(canonicalDir, rawRelPath);
    const relPath = path.relative(path.resolve(canonicalDir), dest).split(path.sep).join("/");
    if (isPreservedLocalConfig(relPath)) continue;
    queue.push({ blob, relPath });
  }
  if (!queue.some((item) => item.relPath.toLowerCase() === "skill.md")) {
    throw new Error(`在 ${repo}/${subpath || "(根目录)"} 中未找到 SKILL.md，无法安装为技能。`);
  }

  let cursor = 0;
  async function worker() {
    while (cursor < queue.length) {
      const item = queue[cursor++];
      const rawUrl = `https://raw.githubusercontent.com/${repo}/${tree.commitSha}/${encodeGithubPath(item.blob.path)}`;
      const res = await fetchWithRetry(rawUrl, { headers }, { timeoutMs: 15000 });
      if (!res.ok) throw new Error(`下载失败 ${item.blob.path}: HTTP ${res.status}`);
      downloaded.push({ relPath: item.relPath, buf: Buffer.from(await res.arrayBuffer()) });
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, queue.length) }, () => worker()));

  // Plan overwrite snapshots & other-agent replacements BEFORE touching any disk files
  const otherAgents = targetAgents.filter((agent) => agent !== canonicalAgent);
  type OtherAgentPlan =
    | { agent: AgentId; action: "link"; path: string }
    | { agent: AgentId; action: "create"; path: string }
    | { agent: AgentId; action: "replace"; path: string };
  const otherAgentPlans: OtherAgentPlan[] = [];
  const snapshotSources: string[] = [];

  if (opts.overwrite && fs.existsSync(canonicalDir)) {
    snapshotSources.push(canonicalDir);
  }

  for (const agent of otherAgents) {
    const agentRoot = paths.agentDirs[agent];
    const linkPath = path.join(agentRoot, skillName);
    let st: fs.Stats | null = null;
    try {
      st = fs.lstatSync(linkPath);
    } catch {
      st = null;
    }
    if (!st) {
      otherAgentPlans.push({ agent, action: "create", path: linkPath });
      continue;
    }
    if (st.isSymbolicLink()) {
      let target: string | null = null;
      try {
        const rawTarget = fs.readlinkSync(linkPath);
        target = path.isAbsolute(rawTarget) ? rawTarget : path.resolve(path.dirname(linkPath), rawTarget);
      } catch {
        target = null;
      }
      if (target && path.resolve(target).toLowerCase() === path.resolve(canonicalDir).toLowerCase()) {
        otherAgentPlans.push({ agent, action: "link", path: linkPath });
        continue;
      }
      if (!opts.overwrite) continue;
      if (target) {
        try {
          if (fs.statSync(target).isDirectory()) snapshotSources.push(target);
        } catch {
          // dangling link target: nothing to snapshot
        }
      }
      otherAgentPlans.push({ agent, action: "replace", path: linkPath });
      continue;
    }
    if (!opts.overwrite) continue;
    snapshotSources.push(linkPath);
    otherAgentPlans.push({ agent, action: "replace", path: linkPath });
  }

  if (snapshotSources.length > 0) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    for (let idx = 0; idx < snapshotSources.length; idx++) {
      createSkillSnapshot(paths, {
        skill: skillName,
        sourceDir: snapshotSources[idx],
        stamp,
        copyIndex: idx,
        totalCopies: snapshotSources.length,
        reason: "pre-update",
        repo,
        toVersion: tree.versionTag ?? tree.commitSha.slice(0, 10),
      });
    }
  }

  // Write canonical physical directory (on overwrite, prune stale upstream-deleted non-private files first)
  fs.mkdirSync(canonicalDir, { recursive: true });
  if (opts.overwrite) {
    const upstreamRelSet = new Set(downloaded.map((item) => item.relPath));
    const existingFiles = walkSkillFiles(canonicalDir, { includeNoise: false });
    for (const [rel, fullPath] of existingFiles.entries()) {
      if (isPreservedLocalConfig(rel)) continue;
      if (upstreamRelSet.has(rel)) continue;
      try {
        fs.rmSync(fullPath, { force: true });
      } catch {
        // best-effort cleanup of stale files
      }
    }
    pruneEmptySubdirs(canonicalDir);
  }
  for (const item of downloaded) {
    const dest = resolveContainedRemotePath(canonicalDir, item.relPath);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, item.buf);
  }

  // Create Directory Junctions for any additional selected agents (single-source, zero duplicate copies!)
  const linkedAgents: AgentId[] = [canonicalAgent];
  for (const plan of otherAgentPlans) {
    if (plan.action === "link") {
      linkedAgents.push(plan.agent);
      continue;
    }
    const agentRoot = paths.agentDirs[plan.agent];
    fs.mkdirSync(agentRoot, { recursive: true });
    if (plan.action === "replace") {
      let st: fs.Stats | null = null;
      try {
        st = fs.lstatSync(plan.path);
      } catch {
        st = null;
      }
      if (st) {
        if (st.isSymbolicLink()) {
          try {
            fs.rmdirSync(plan.path);
          } catch {
            try {
              fs.unlinkSync(plan.path);
            } catch {
              // ignore
            }
          }
        } else {
          fs.rmSync(plan.path, { recursive: true, force: true });
        }
      }
    }
    let exists = false;
    try {
      fs.lstatSync(plan.path);
      exists = true;
    } catch {
      exists = false;
    }
    if (!exists) {
      fs.symlinkSync(canonicalDir, plan.path, "junction");
    }
    linkedAgents.push(plan.agent);
  }

  // Immediately persist full Provenance binding (born tracked & Release-first updatable!)
  const realCanonicalDir = fs.realpathSync(canonicalDir);
  const baseHash = computeSkillContentHash(realCanonicalDir);
  // Fresh per-copy baselines: overwrite reinstall changes content, so stale copyHashes must not survive.
  const copyHashes = computeCopyHashes([realCanonicalDir]);
  const remoteTreeSha = tree.trees.get(subpath) ?? tree.commitSha;
  bindUserSource(paths, skillName, repo, subpath, undefined, baseHash, undefined, copyHashes);
  const reg = readUserRegistry(paths);
  if (reg.bindings[skillName]) {
    reg.bindings[skillName].lastTreeSha = remoteTreeSha;
    reg.bindings[skillName].lastVersion = tree.versionTag;
    reg.bindings[skillName].updatedAt = new Date().toISOString();
    writeUserRegistry(paths, reg);
  }

  return {
    skillName,
    installed: true,
    repo,
    subpath,
    canonicalDir,
    linkedAgents,
    filesWritten: downloaded.length,
    remoteVersion: tree.versionTag,
    message: `已安全安装「${skillName}」（${downloaded.length} 个文件，单源分发至 ${linkedAgents.join(", ")}，并已自动绑定 GitHub Release 追踪）。`,
  };
}
