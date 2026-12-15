import fs from "node:fs";
import path from "node:path";
import type {
  AgentId,
  CrossAgentDiff,
  RuntimeDefect,
  ScanReport,
  SkillInstance,
  UnifiedSkill,
} from "../types.js";
import { detectInstalledAgents } from "./agents.js";
import { isExecutableScriptPath } from "./diff-preview.js";
import { classifyCrossAgentDiff, probeInstanceDefects } from "./doctor.js";
import { parseFrontmatter } from "./frontmatter.js";
import { computeSkillContentHash, walkSkillFiles } from "./hash.js";
import { getKnownAgentIds, refreshAgentRegistry, type RuntimePaths } from "./paths.js";
import { loadSourceIndexes, resolveOwnerAndSource } from "./sources.js";
import { readStashManifest } from "./stash.js";
import { readCachedTelemetry } from "./telemetry.js";

function inspectSkillDir(
  name: string,
  agent: AgentId,
  entryPath: string,
  status: "active" | "stashed",
  overrideLinkTarget?: string
): SkillInstance {
  let isLink = false;
  let linkTarget = overrideLinkTarget;
  let realPath: string | null = null;
  let isBrokenLink = false;

  if (overrideLinkTarget) {
    isLink = true;
    if (fs.existsSync(overrideLinkTarget)) {
      realPath = fs.realpathSync(overrideLinkTarget);
    } else {
      isBrokenLink = true;
    }
  } else {
    try {
      const lst = fs.lstatSync(entryPath);
      isLink = lst.isSymbolicLink();
      if (isLink) {
        try {
          const rawTarget = fs.readlinkSync(entryPath);
          linkTarget = path.isAbsolute(rawTarget)
            ? rawTarget
            : path.resolve(path.dirname(entryPath), rawTarget);
        } catch {
          linkTarget = undefined;
        }
      }
      realPath = fs.realpathSync(entryPath);
    } catch {
      isBrokenLink = true;
      realPath = null;
    }
  }

  let hasSkillMd = false;
  let mdText = "";
  let mtimeMs = 0;
  let lineCount = 0;
  let scriptFiles: string[] = [];
  if (realPath && !isBrokenLink) {
    // Locate the actual SKILL.md entry case-insensitively: on case-sensitive
    // filesystems a mis-cased "skill.md" must still be readable (Doctor flags it separately).
    let mdEntry: string | undefined;
    try {
      const entries = fs.readdirSync(realPath);
      mdEntry = entries.find((e) => e === "SKILL.md") ?? entries.find((e) => /^skill\.md$/i.test(e));
    } catch {
      mdEntry = undefined;
    }
    const mdPath = path.join(realPath, mdEntry ?? "SKILL.md");
    if (mdEntry) {
      hasSkillMd = true;
      try {
        mdText = fs.readFileSync(mdPath, "utf8");
        mtimeMs = fs.statSync(mdPath).mtimeMs;
        lineCount = mdText === "" ? 0 : mdText.replace(/\r\n/g, "\n").split("\n").length;
      } catch {
        mdText = "";
      }
    }
    try {
      const files = walkSkillFiles(realPath, { includeNoise: false });
      scriptFiles = Array.from(files.keys())
        .filter((rel) => isExecutableScriptPath(rel))
        .sort();
    } catch {
      scriptFiles = [];
    }
  }

  const { frontmatter } = parseFrontmatter(mdText);
  const contentHash =
    realPath && !isBrokenLink ? computeSkillContentHash(realPath) : "BROKEN";

  return {
    name,
    agent,
    path: entryPath,
    realPath,
    status,
    isLink,
    linkTarget,
    isBrokenLink,
    hasSkillMd,
    hasScripts: scriptFiles.length > 0,
    scriptFiles,
    lineCount,
    contentHash,
    frontmatter,
    descriptionLength: (frontmatter.description ?? "").length,
    mtimeMs,
  };
}

export function scanWorkspace(paths: RuntimePaths): ScanReport {
  const agentSpecs = refreshAgentRegistry(paths);
  const knownAgents = getKnownAgentIds(paths);
  const indexes = loadSourceIndexes(paths);
  const stashManifest = readStashManifest(paths, { allowMigrate: false, allowCorruptBackup: false });
  const cachedTelemetry = readCachedTelemetry(paths);
  const byName = new Map<string, SkillInstance[]>();

  const pushInstance = (inst: SkillInstance) => {
    const arr = byName.get(inst.name) ?? [];
    arr.push(inst);
    byName.set(inst.name, arr);
  };

  // 1. Scan active agent directories
  for (const agent of knownAgents) {
    const dir = paths.agentDirs[agent];
    if (!dir || !fs.existsSync(dir)) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const fullPath = path.join(dir, entry.name);
      pushInstance(inspectSkillDir(entry.name, agent, fullPath, "active"));
    }
  }

  // 2. Scan stash manifest entries
  const seenStashed = new Set<string>();
  for (const entry of stashManifest.entries) {
    const key = `${entry.agent}:${entry.name}`;
    // Only mark seen once actually pushed below; a virtual (unmigrated legacy)
    // entry whose rewritten stashPath does not exist yet must fall through to the
    // on-disk legacy scan in step 3.
    if (entry.kind === "link") {
      seenStashed.add(key);
      pushInstance(
        inspectSkillDir(entry.name, entry.agent, entry.originalPath, "stashed", entry.linkTarget)
      );
    } else if (entry.stashPath && fs.existsSync(entry.stashPath)) {
      seenStashed.add(key);
      pushInstance(inspectSkillDir(entry.name, entry.agent, entry.stashPath, "stashed"));
    }
  }

  // 3. Scan any unindexed folders inside ~/.skill-master/stash/<agent>/
  //    (and the legacy standby dir read-only, so pre-migration skills stay visible without writes)
  for (const agent of knownAgents) {
    for (const rootDir of [paths.stashDir, paths.legacyStandbyDir]) {
      const sDir = path.join(rootDir, agent);
      if (!fs.existsSync(sDir)) continue;
      let stashEntries: fs.Dirent[];
      try {
        stashEntries = fs.readdirSync(sDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of stashEntries) {
        if (entry.name.startsWith(".")) continue;
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
        const key = `${agent}:${entry.name}`;
        if (seenStashed.has(key)) continue;
        seenStashed.add(key);
        pushInstance(inspectSkillDir(entry.name, agent, path.join(sDir, entry.name), "stashed"));
      }
    }
  }

  const skills: UnifiedSkill[] = [];
  const allDefects: RuntimeDefect[] = [];
  const allDiffs: CrossAgentDiff[] = [];

  const byAgentActive: Record<AgentId, number> = {};
  const byAgentStashed: Record<AgentId, number> = {};
  for (const agent of knownAgents) {
    byAgentActive[agent] = 0;
    byAgentStashed[agent] = 0;
  }

  for (const name of Array.from(byName.keys()).sort((a, b) => a.localeCompare(b))) {
    const instances = byName.get(name)!;
    const activeAgents = Array.from(
      new Set(instances.filter((i) => i.status === "active").map((i) => i.agent))
    );
    const stashedAgents = Array.from(
      new Set(instances.filter((i) => i.status === "stashed").map((i) => i.agent))
    );

    for (const a of activeAgents) byAgentActive[a] = (byAgentActive[a] ?? 0) + 1;
    for (const a of stashedAgents) byAgentStashed[a] = (byAgentStashed[a] ?? 0) + 1;

    const primary = instances.find((i) => i.status === "active" && i.hasSkillMd) ?? instances[0];
    const distinctRealPaths = Array.from(
      new Set(instances.map((i) => i.realPath).filter((p): p is string => Boolean(p)))
    );

    const { owner, source } = resolveOwnerAndSource(
      name,
      distinctRealPaths,
      primary.frontmatter,
      indexes,
      paths
    );

    const defects: RuntimeDefect[] = [];
    for (const inst of instances) {
      defects.push(...probeInstanceDefects(inst, paths));
    }

    // Check cross-agent physical duplicate diff (only among active instances)
    let diff: CrossAgentDiff | undefined;
    const activeRealMap = new Map<string, AgentId[]>();
    for (const inst of instances) {
      if (inst.status === "active" && inst.realPath) {
        const list = activeRealMap.get(inst.realPath) ?? [];
        list.push(inst.agent);
        activeRealMap.set(inst.realPath, list);
      }
    }
    if (activeRealMap.size > 1) {
      const pairs = Array.from(activeRealMap.entries());
      diff = classifyCrossAgentDiff(
        name,
        pairs[0][0],
        pairs[0][1],
        pairs[1][0],
        pairs[1][1]
      );
      allDiffs.push(diff);
      if (diff.category === "version-drift" || diff.category === "defect-drift") {
        defects.push({
          skill: name,
          agent: pairs[0][1][0],
          severity: "MEDIUM",
          kind: "divergent-copy",
          category: "runtime",
          detail: `${diff.summary} (${pairs[0][1].join(",")} vs ${pairs[1][1].join(",")})`,
          suggestion: "Review both copies and unify via Junction or update the stale copy.",
        });
      }
    }

    allDefects.push(...defects);

    const allSlashOnly = instances.every((i) => i.frontmatter.disableModelInvocation);
    const mergedScripts = Array.from(new Set(instances.flatMap((i) => i.scriptFiles))).sort();
    const maxLineCount = Math.max(0, ...instances.map((i) => i.lineCount));
    const usage = cachedTelemetry ? cachedTelemetry.bySkill[name] : undefined;
    skills.push({
      name,
      description: primary.frontmatter.description ?? "",
      owner,
      source,
      visibility: allSlashOnly ? "slash-only" : "auto",
      hasScripts: mergedScripts.length > 0,
      scriptFiles: mergedScripts,
      lineCount: maxLineCount,
      activeAgents,
      stashedAgents,
      instances,
      defects,
      diff,
      ...(cachedTelemetry
        ? {
            hits30d: usage?.hits30d ?? 0,
            sessions30d: usage?.sessions30d ?? 0,
            hitsByAgent: usage?.hitsByAgent ?? {},
            lastSeen: usage?.lastSeen ?? null,
          }
        : {}),
    });
  }

  const activeUnique = skills.filter((s) => s.activeAgents.length > 0).length;
  const stashedOnlyUnique = skills.filter(
    (s) => s.activeAgents.length === 0 && s.stashedAgents.length > 0
  ).length;
  const trackedSources = skills.filter(
    (s) => s.source.kind === "github" || s.source.kind === "git" || s.owner === "local-dev-repo"
  ).length;

  const agents = detectInstalledAgents(
    agentSpecs,
    { byAgentActive, byAgentStashed },
    { probePath: paths.probePath, envPath: paths.envPath }
  );

  return {
    scannedAt: new Date().toISOString(),
    telemetryUpdatedAt: cachedTelemetry?.updatedAt ?? null,
    agents,
    summary: {
      totalUnique: skills.length,
      activeUnique,
      stashedOnlyUnique,
      byAgentActive,
      byAgentStashed,
      autoDiscoverable: skills.filter((s) => s.activeAgents.length > 0 && s.visibility === "auto").length,
      slashOnly: skills.filter((s) => s.activeAgents.length > 0 && s.visibility === "slash-only").length,
      defectsHigh: allDefects.filter((d) => d.severity === "HIGH").length,
      defectsMedium: allDefects.filter((d) => d.severity === "MEDIUM").length,
      defectsLow: allDefects.filter((d) => d.severity === "LOW").length,
      trackedSources,
      untrackedSources: skills.length - trackedSources,
    },
    skills,
    defects: allDefects,
    diffs: allDiffs,
  };
}
