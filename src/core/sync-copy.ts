import fs from "node:fs";
import path from "node:path";
import type { AgentId } from "../types.js";
import { computeSkillContentHash } from "./hash.js";
import { normalizePathForCompare, type RuntimePaths } from "./paths.js";
import { scanWorkspace } from "./scanner.js";
import { isValidSkillName } from "./skill-name.js";
import { copyDirRecursiveSync } from "./snapshots.js";
import { readUserRegistry, writeUserRegistry } from "./sources.js";
import { resolveExpectedBaseline } from "./updater.js";

export interface SyncCopySourceInfo {
  agent: AgentId;
  path: string;
  realPath: string;
  contentHash: string;
  isLink: boolean;
  /** null = no upstream baseline recorded for this copy */
  matchesBaseline: boolean | null;
}

export interface SyncCopyTargetPlan {
  agent: AgentId;
  targetPath: string;
  action: "create" | "skip";
  reason?: string;
  created?: boolean;
  error?: string;
}

export interface SyncCopyPlan {
  skillName: string;
  /** All usable active copies of the skill. */
  candidates: SyncCopySourceInfo[];
  /** Chosen source copy (auto when all copies are identical, or the explicit `from`). */
  source: SyncCopySourceInfo | null;
  ambiguousSource: boolean;
  /** Known agents that do not have this skill yet (active or stashed). */
  eligibleTargets: AgentId[];
  /** Per-requested-target plan/result. */
  targets: SyncCopyTargetPlan[];
  applied: boolean;
  error?: string;
}

export interface SyncCopyOptions {
  from?: AgentId;
  to?: AgentId[];
  dryRun?: boolean;
}

function pathExists(target: string): boolean {
  try {
    fs.lstatSync(target);
    return true;
  } catch {
    return false;
  }
}

/**
 * Copies an existing local skill copy into other agent directories (physical copies only).
 * Never overwrites or deletes anything: targets that already exist (active, stashed, or on disk) are skipped.
 * For GitHub-bound skills, the new copy's content hash is recorded in the binding's per-copy baselines
 * so update checks do not misreport the new copy as locally modified.
 */
export function syncSkillCopy(paths: RuntimePaths, skillName: string, opts: SyncCopyOptions): SyncCopyPlan {
  const empty = (error: string): SyncCopyPlan => ({
    skillName,
    candidates: [],
    source: null,
    ambiguousSource: false,
    eligibleTargets: [],
    targets: [],
    applied: false,
    error,
  });

  if (!isValidSkillName(skillName)) {
    return empty(`非法技能名称 "${skillName}"`);
  }

  const report = scanWorkspace(paths);
  const skill = report.skills.find((s) => s.name === skillName);
  if (!skill) {
    return empty(`找不到技能「${skillName}」`);
  }

  const agentOrder = report.agents.map((a) => a.id);
  const activeInstances = skill.instances.filter(
    (i) => i.status === "active" && i.realPath && !i.isBrokenLink
  );

  // Distinct physical copies in scan order — matches the updater's copyIndex ordering.
  const distinctDirs: string[] = [];
  for (const inst of activeInstances) {
    const dir = inst.realPath as string;
    if (!distinctDirs.includes(dir)) distinctDirs.push(dir);
  }

  const candidates: SyncCopySourceInfo[] = activeInstances.map((inst) => {
    const dir = inst.realPath as string;
    const hash =
      inst.contentHash && inst.contentHash !== "BROKEN" ? inst.contentHash : computeSkillContentHash(dir);
    const expected = resolveExpectedBaseline(skill.source, dir, distinctDirs.indexOf(dir));
    return {
      agent: inst.agent,
      path: inst.path,
      realPath: dir,
      contentHash: hash,
      isLink: Boolean(inst.isLink),
      matchesBaseline: expected === undefined ? null : expected === hash,
    };
  });

  if (candidates.length === 0) {
    return empty(`「${skillName}」当前没有可用的已启用副本，无法同步`);
  }

  const distinctHashes = new Set(candidates.map((c) => c.contentHash));
  let ambiguousSource = distinctHashes.size > 1;
  let source: SyncCopySourceInfo | null = null;
  if (opts.from) {
    const chosen = candidates.find((c) => c.agent === opts.from);
    if (!chosen) {
      return empty(`「${skillName}」在 ${opts.from} 中没有已启用的副本`);
    }
    source = chosen;
    ambiguousSource = false;
  } else if (!ambiguousSource) {
    const sorted = [...candidates].sort((a, b) => {
      if (a.isLink !== b.isLink) return a.isLink ? 1 : -1;
      return agentOrder.indexOf(a.agent) - agentOrder.indexOf(b.agent);
    });
    source = sorted[0];
  }

  const instanceAgents = new Set(skill.instances.map((i) => i.agent));
  const knownAgents = agentOrder.length > 0 ? agentOrder : Object.keys(paths.agentDirs);
  const eligibleTargets: AgentId[] = [];
  for (const agent of knownAgents) {
    if (instanceAgents.has(agent)) continue;
    const agentDir = paths.agentDirs[agent];
    if (!agentDir) continue;
    if (pathExists(path.join(agentDir, skillName))) continue;
    eligibleTargets.push(agent);
  }

  const targets: SyncCopyTargetPlan[] = [];
  const requested = Array.from(new Set((opts.to ?? []).filter(Boolean)));
  for (const agent of requested) {
    const agentDir = paths.agentDirs[agent];
    if (!agentDir) {
      targets.push({ agent, targetPath: "", action: "skip", reason: "未知的 AI 工具" });
      continue;
    }
    const targetPath = path.join(agentDir, skillName);
    const inst = skill.instances.find((i) => i.agent === agent);
    if (inst) {
      targets.push({
        agent,
        targetPath,
        action: "skip",
        reason: inst.status === "active" ? "已启用，无需同步" : "已暂存，可在暂存柜恢复",
      });
      continue;
    }
    if (pathExists(targetPath)) {
      targets.push({ agent, targetPath, action: "skip", reason: "目标路径已存在，不会覆盖" });
      continue;
    }
    targets.push({ agent, targetPath, action: "create" });
  }

  const plan: SyncCopyPlan = {
    skillName,
    candidates,
    source,
    ambiguousSource,
    eligibleTargets,
    targets,
    applied: false,
  };

  if (ambiguousSource || !source) {
    if (!opts.dryRun) {
      plan.error = `「${skillName}」有多个内容不一致的副本（${candidates
        .map((c) => c.agent)
        .join(", ")}），请先指定源副本`;
    }
    return plan;
  }

  if (opts.dryRun) return plan;

  const creates = targets.filter((t) => t.action === "create");
  if (creates.length === 0) return plan;

  for (const t of creates) {
    try {
      const agentDir = paths.agentDirs[t.agent];
      fs.mkdirSync(agentDir, { recursive: true });
      copyDirRecursiveSync(source.realPath, t.targetPath);
      const realTarget = fs.realpathSync(t.targetPath);
      const newHash = computeSkillContentHash(realTarget);
      const registry = readUserRegistry(paths);
      const binding = registry.bindings[skillName];
      if (binding) {
        const hashes: Record<string, string> = { ...(binding.copyHashes ?? {}) };
        if (!binding.copyHashes) {
          // Legacy binding (no per-copy map): backfill pre-existing copies so adding per-copy
          // hashes does not turn unbaselined secondary copies into false "local-modified".
          for (const c of candidates) {
            const key = normalizePathForCompare(c.realPath);
            if (key in hashes) continue;
            const expected = resolveExpectedBaseline(skill.source, c.realPath, distinctDirs.indexOf(c.realPath));
            hashes[key] = expected ?? c.contentHash;
          }
        }
        hashes[normalizePathForCompare(realTarget)] = newHash;
        binding.copyHashes = hashes;
        if (!binding.baseContentHash) binding.baseContentHash = newHash;
        binding.updatedAt = new Date().toISOString();
        writeUserRegistry(paths, registry);
      }
      t.created = true;
    } catch (err) {
      t.error = err instanceof Error ? err.message : String(err);
    }
  }
  plan.applied = creates.some((t) => t.created);
  return plan;
}
