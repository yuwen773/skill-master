import fs from "node:fs";
import path from "node:path";
import type { AgentId, StashEntry, StashManifest } from "../types.js";
import { ALL_AGENTS, type RuntimePaths } from "./paths.js";

interface LegacyStandbyEntry {
  name: string;
  agent: AgentId;
  kind: "dir" | "link";
  originalPath: string;
  standbyPath?: string;
  stashPath?: string;
  linkTarget?: string;
  disabledAt?: string;
  stashedAt?: string;
}

function rewriteLegacyPath(rawPath: string | undefined, paths: RuntimePaths): string | undefined {
  if (!rawPath) return undefined;
  const legacyRoot = path.resolve(paths.legacyStandbyDir);
  const resolved = path.resolve(rawPath);
  const lowerLegacy = legacyRoot.toLowerCase();
  const lowerResolved = resolved.toLowerCase();
  if (lowerResolved === lowerLegacy || lowerResolved.startsWith(lowerLegacy + path.sep)) {
    const rel = resolved.slice(legacyRoot.length).replace(/^[\\/]+/, "");
    return path.join(paths.stashDir, rel);
  }
  return rawPath;
}

/**
 * Idempotently migrates legacy ~/.skill-master/standby/ and standby-manifest.json
 * to ~/.skill-master/stash/ and stash-manifest.json without losing any entries or files.
 */
export function migrateLegacyStandby(paths: RuntimePaths): {
  migrated: boolean;
  movedEntries: number;
} {
  const hasLegacyDir = fs.existsSync(paths.legacyStandbyDir);
  const hasLegacyManifest = fs.existsSync(paths.legacyStandbyManifestPath);
  if (!hasLegacyDir && !hasLegacyManifest) {
    return { migrated: false, movedEntries: 0 };
  }

  fs.mkdirSync(paths.stateDir, { recursive: true });

  // 1. Move directory atomically if target stash/ doesn't exist yet; otherwise merge per-agent children
  if (hasLegacyDir) {
    if (!fs.existsSync(paths.stashDir)) {
      fs.renameSync(paths.legacyStandbyDir, paths.stashDir);
    } else {
      for (const agentEntry of fs.readdirSync(paths.legacyStandbyDir, { withFileTypes: true })) {
        const srcAgentDir = path.join(paths.legacyStandbyDir, agentEntry.name);
        const dstAgentDir = path.join(paths.stashDir, agentEntry.name);
        if (agentEntry.isDirectory()) {
          fs.mkdirSync(dstAgentDir, { recursive: true });
          for (const skillEntry of fs.readdirSync(srcAgentDir, { withFileTypes: true })) {
            const srcSkill = path.join(srcAgentDir, skillEntry.name);
            const dstSkill = path.join(dstAgentDir, skillEntry.name);
            if (!fs.existsSync(dstSkill)) {
              fs.renameSync(srcSkill, dstSkill);
            }
          }
          try {
            if (fs.readdirSync(srcAgentDir).length === 0) fs.rmdirSync(srcAgentDir);
          } catch {
            // keep if non-empty
          }
        }
      }
      try {
        if (fs.readdirSync(paths.legacyStandbyDir).length === 0) {
          fs.rmdirSync(paths.legacyStandbyDir);
        }
      } catch {
        // keep if non-empty
      }
    }
  }

  // 2. Merge legacy standby-manifest.json entries into stash-manifest.json
  let movedEntries = 0;
  if (hasLegacyManifest) {
    let existingEntries: StashEntry[] = [];
    if (fs.existsSync(paths.stashManifestPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(paths.stashManifestPath, "utf8")) as StashManifest;
        existingEntries = Array.isArray(parsed.entries) ? parsed.entries : [];
      } catch {
        existingEntries = [];
      }
    }

    const seen = new Set(existingEntries.map((e) => `${e.agent}:${e.name}`));
    try {
      const legacyParsed = JSON.parse(
        fs.readFileSync(paths.legacyStandbyManifestPath, "utf8")
      ) as { entries?: LegacyStandbyEntry[] };
      for (const old of legacyParsed.entries ?? []) {
        const key = `${old.agent}:${old.name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const converted: StashEntry = {
          name: old.name,
          agent: old.agent,
          kind: old.kind,
          originalPath: old.originalPath,
          ...(old.standbyPath || old.stashPath
            ? { stashPath: rewriteLegacyPath(old.stashPath ?? old.standbyPath, paths) }
            : {}),
          ...(old.linkTarget ? { linkTarget: old.linkTarget } : {}),
          stashedAt: old.stashedAt ?? old.disabledAt ?? new Date().toISOString(),
        };
        existingEntries.push(converted);
        movedEntries++;
      }
    } catch {
      // ignore malformed legacy manifest
    }

    fs.writeFileSync(
      paths.stashManifestPath,
      JSON.stringify({ version: 1, entries: existingEntries } satisfies StashManifest, null, 2) + "\n",
      "utf8"
    );
    try {
      fs.unlinkSync(paths.legacyStandbyManifestPath);
    } catch {
      // ignore unlink errors
    }
  }

  return { migrated: true, movedEntries };
}

export function readStashManifest(paths: RuntimePaths): StashManifest {
  migrateLegacyStandby(paths);
  if (!fs.existsSync(paths.stashManifestPath)) {
    return { version: 1, entries: [] };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(paths.stashManifestPath, "utf8")) as StashManifest;
    return { version: 1, entries: Array.isArray(parsed.entries) ? parsed.entries : [] };
  } catch {
    return { version: 1, entries: [] };
  }
}

export function writeStashManifest(paths: RuntimePaths, manifest: StashManifest): void {
  fs.mkdirSync(paths.stateDir, { recursive: true });
  fs.writeFileSync(paths.stashManifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
}

function isReparsePoint(p: string): boolean {
  try {
    const st = fs.lstatSync(p);
    return st.isSymbolicLink();
  } catch {
    return false;
  }
}

export interface StashToggleResult {
  skill: string;
  agent: AgentId;
  action: "stashed" | "unstashed" | "skipped";
  detail: string;
}

/**
 * Safely stashes a skill for one or all active agents by moving physical directories
 * into ~/.skill-master/stash/<agent>/<name>, or recording & unlinking Junctions/symlinks
 * without ever touching the external target directory.
 */
export function stashSkill(
  paths: RuntimePaths,
  skillName: string,
  agents?: AgentId[],
  dryRun = false
): StashToggleResult[] {
  const targetAgents = agents && agents.length > 0 ? agents : ALL_AGENTS;
  const manifest = readStashManifest(paths);
  const results: StashToggleResult[] = [];
  let changed = false;

  for (const agent of targetAgents) {
    const agentRoot = paths.agentDirs[agent];
    const activePath = path.join(agentRoot, skillName);

    let exists = false;
    try {
      fs.lstatSync(activePath);
      exists = true;
    } catch {
      exists = false;
    }
    if (!exists) {
      continue;
    }

    const isLink = isReparsePoint(activePath);
    if (isLink) {
      let linkTarget = "";
      try {
        linkTarget = fs.readlinkSync(activePath);
        if (!path.isAbsolute(linkTarget)) {
          linkTarget = path.resolve(path.dirname(activePath), linkTarget);
        }
      } catch {
        try {
          linkTarget = fs.realpathSync(activePath);
        } catch {
          linkTarget = "";
        }
      }

      if (dryRun) {
        results.push({
          skill: skillName,
          agent,
          action: "stashed",
          detail: `[DRY-RUN] Unlink Junction/symlink ${activePath} (target preserved: ${linkTarget})`,
        });
        continue;
      }

      // Remove ONLY the reparse point itself, never its target
      try {
        fs.rmdirSync(activePath);
      } catch {
        fs.unlinkSync(activePath);
      }

      manifest.entries = manifest.entries.filter((e) => !(e.name === skillName && e.agent === agent));
      manifest.entries.push({
        name: skillName,
        agent,
        kind: "link",
        originalPath: activePath,
        linkTarget,
        stashedAt: new Date().toISOString(),
      });
      changed = true;
      results.push({
        skill: skillName,
        agent,
        action: "stashed",
        detail: `Unlinked (${agent}) -> stash manifest (source untouched: ${linkTarget})`,
      });
    } else {
      const stashAgentDir = path.join(paths.stashDir, agent);
      const stashPath = path.join(stashAgentDir, skillName);
      if (fs.existsSync(stashPath)) {
        results.push({
          skill: skillName,
          agent,
          action: "skipped",
          detail: `Stash target already exists at ${stashPath}`,
        });
        continue;
      }

      if (dryRun) {
        results.push({
          skill: skillName,
          agent,
          action: "stashed",
          detail: `[DRY-RUN] Move ${activePath} -> ${stashPath}`,
        });
        continue;
      }

      fs.mkdirSync(stashAgentDir, { recursive: true });
      fs.renameSync(activePath, stashPath);
      manifest.entries = manifest.entries.filter((e) => !(e.name === skillName && e.agent === agent));
      manifest.entries.push({
        name: skillName,
        agent,
        kind: "dir",
        originalPath: activePath,
        stashPath,
        stashedAt: new Date().toISOString(),
      });
      changed = true;
      results.push({
        skill: skillName,
        agent,
        action: "stashed",
        detail: `Stashed (${agent}) -> ${stashPath}`,
      });
    }
  }

  if (changed && !dryRun) {
    writeStashManifest(paths, manifest);
  }
  return results;
}

/**
 * Restores a previously stashed skill from the Stash vault back into its exact original
 * agent directory (recreating Junctions for links or atomically moving directories back).
 */
export function unstashSkill(
  paths: RuntimePaths,
  skillName: string,
  agents?: AgentId[],
  dryRun = false
): StashToggleResult[] {
  const manifest = readStashManifest(paths);
  const matching = manifest.entries.filter(
    (e) => e.name === skillName && (!agents || agents.length === 0 || agents.includes(e.agent))
  );

  // Also detect orphaned folders sitting directly in stash/<agent>/<skillName> without manifest entries
  const seenAgents = new Set(matching.map((e) => e.agent));
  const checkAgents = agents && agents.length > 0 ? agents : ALL_AGENTS;
  for (const agent of checkAgents) {
    if (seenAgents.has(agent)) continue;
    const candidate = path.join(paths.stashDir, agent, skillName);
    if (fs.existsSync(candidate)) {
      matching.push({
        name: skillName,
        agent,
        kind: "dir",
        originalPath: path.join(paths.agentDirs[agent], skillName),
        stashPath: candidate,
        stashedAt: "",
      });
    }
  }

  // Always restore physical directories before links that may point into them
  matching.sort((a, b) => (a.kind === "dir" ? 0 : 1) - (b.kind === "dir" ? 0 : 1));

  // If user requested unstashing only a link whose target is currently in stash, auto-include that dir entry
  const extraDirs: StashEntry[] = [];
  for (const entry of matching) {
    if (entry.kind === "link" && entry.linkTarget && !fs.existsSync(entry.linkTarget)) {
      const targetNorm = path.resolve(entry.linkTarget).toLowerCase();
      const depDir = manifest.entries.find(
        (m) => m.kind === "dir" && path.resolve(m.originalPath).toLowerCase() === targetNorm
      );
      if (depDir && !matching.includes(depDir) && !extraDirs.includes(depDir)) {
        extraDirs.push(depDir);
      }
    }
  }
  const ordered = [...extraDirs, ...matching];

  const results: StashToggleResult[] = [];
  const restoredKeys = new Set<string>();

  for (const entry of ordered) {
    let alreadyActive = false;
    try {
      fs.lstatSync(entry.originalPath);
      alreadyActive = true;
    } catch {
      alreadyActive = false;
    }

    if (alreadyActive) {
      results.push({
        skill: skillName,
        agent: entry.agent,
        action: "skipped",
        detail: `Active entry already exists at ${entry.originalPath}`,
      });
      continue;
    }

    if (entry.kind === "link") {
      if (!entry.linkTarget || !fs.existsSync(entry.linkTarget)) {
        results.push({
          skill: skillName,
          agent: entry.agent,
          action: "skipped",
          detail: `Original link target missing: ${entry.linkTarget ?? "(unknown)"}`,
        });
        continue;
      }
      if (dryRun) {
        results.push({
          skill: skillName,
          agent: entry.agent,
          action: "unstashed",
          detail: `[DRY-RUN] Recreate Junction ${entry.originalPath} -> ${entry.linkTarget}`,
        });
        continue;
      }
      fs.mkdirSync(path.dirname(entry.originalPath), { recursive: true });
      fs.symlinkSync(entry.linkTarget, entry.originalPath, "junction");
      restoredKeys.add(`${entry.agent}:${entry.name}`);
      results.push({
        skill: skillName,
        agent: entry.agent,
        action: "unstashed",
        detail: `Restored Junction (${entry.agent}) -> ${entry.linkTarget}`,
      });
    } else {
      if (!entry.stashPath || !fs.existsSync(entry.stashPath)) {
        results.push({
          skill: skillName,
          agent: entry.agent,
          action: "skipped",
          detail: `Stash directory missing: ${entry.stashPath ?? "(unknown)"}`,
        });
        continue;
      }
      if (dryRun) {
        results.push({
          skill: skillName,
          agent: entry.agent,
          action: "unstashed",
          detail: `[DRY-RUN] Restore ${entry.stashPath} -> ${entry.originalPath}`,
        });
        continue;
      }
      fs.mkdirSync(path.dirname(entry.originalPath), { recursive: true });
      fs.renameSync(entry.stashPath, entry.originalPath);
      restoredKeys.add(`${entry.agent}:${entry.name}`);
      results.push({
        skill: skillName,
        agent: entry.agent,
        action: "unstashed",
        detail: `Restored (${entry.agent}) -> ${entry.originalPath}`,
      });
    }
  }

  if (restoredKeys.size > 0 && !dryRun) {
    manifest.entries = manifest.entries.filter((e) => !restoredKeys.has(`${e.agent}:${e.name}`));
    writeStashManifest(paths, manifest);
  }
  return results;
}
