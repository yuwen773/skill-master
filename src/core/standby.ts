import fs from "node:fs";
import path from "node:path";
import type { AgentId, StandbyEntry, StandbyManifest } from "../types.js";
import { ALL_AGENTS, type RuntimePaths } from "./paths.js";

export function readStandbyManifest(paths: RuntimePaths): StandbyManifest {
  if (!fs.existsSync(paths.standbyManifestPath)) {
    return { version: 1, entries: [] };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(paths.standbyManifestPath, "utf8")) as StandbyManifest;
    return { version: 1, entries: Array.isArray(parsed.entries) ? parsed.entries : [] };
  } catch {
    return { version: 1, entries: [] };
  }
}

export function writeStandbyManifest(paths: RuntimePaths, manifest: StandbyManifest): void {
  fs.mkdirSync(paths.stateDir, { recursive: true });
  fs.writeFileSync(paths.standbyManifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
}

function isReparsePoint(p: string): boolean {
  try {
    const st = fs.lstatSync(p);
    return st.isSymbolicLink();
  } catch {
    return false;
  }
}

export interface ToggleResult {
  skill: string;
  agent: AgentId;
  action: "disabled" | "enabled" | "skipped";
  detail: string;
}

/**
 * Safely disables a skill for one or all active agents by moving physical directories
 * into ~/.skill-master/standby/<agent>/<name>, or recording & unlinking Junctions/symlinks
 * without ever touching the external target directory.
 */
export function disableSkill(
  paths: RuntimePaths,
  skillName: string,
  agents?: AgentId[],
  dryRun = false
): ToggleResult[] {
  const targetAgents = agents && agents.length > 0 ? agents : ALL_AGENTS;
  const manifest = readStandbyManifest(paths);
  const results: ToggleResult[] = [];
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
          action: "disabled",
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
        disabledAt: new Date().toISOString(),
      });
      changed = true;
      results.push({
        skill: skillName,
        agent,
        action: "disabled",
        detail: `Unlinked (${agent}) -> standby manifest (source untouched: ${linkTarget})`,
      });
    } else {
      const standbyAgentDir = path.join(paths.standbyDir, agent);
      const standbyPath = path.join(standbyAgentDir, skillName);
      if (fs.existsSync(standbyPath)) {
        results.push({
          skill: skillName,
          agent,
          action: "skipped",
          detail: `Standby target already exists at ${standbyPath}`,
        });
        continue;
      }

      if (dryRun) {
        results.push({
          skill: skillName,
          agent,
          action: "disabled",
          detail: `[DRY-RUN] Move ${activePath} -> ${standbyPath}`,
        });
        continue;
      }

      fs.mkdirSync(standbyAgentDir, { recursive: true });
      fs.renameSync(activePath, standbyPath);
      manifest.entries = manifest.entries.filter((e) => !(e.name === skillName && e.agent === agent));
      manifest.entries.push({
        name: skillName,
        agent,
        kind: "dir",
        originalPath: activePath,
        standbyPath,
        disabledAt: new Date().toISOString(),
      });
      changed = true;
      results.push({
        skill: skillName,
        agent,
        action: "disabled",
        detail: `Moved (${agent}) -> ${standbyPath}`,
      });
    }
  }

  if (changed && !dryRun) {
    writeStandbyManifest(paths, manifest);
  }
  return results;
}

/**
 * Restores a previously disabled skill from standby back into its exact original agent directory
 * (recreating Junctions for links or atomically moving directories back).
 */
export function enableSkill(
  paths: RuntimePaths,
  skillName: string,
  agents?: AgentId[],
  dryRun = false
): ToggleResult[] {
  const manifest = readStandbyManifest(paths);
  const matching = manifest.entries.filter(
    (e) => e.name === skillName && (!agents || agents.length === 0 || agents.includes(e.agent))
  );

  // Also detect orphaned folders sitting directly in standby/<agent>/<skillName> without manifest entries
  const seenAgents = new Set(matching.map((e) => e.agent));
  const checkAgents = agents && agents.length > 0 ? agents : ALL_AGENTS;
  for (const agent of checkAgents) {
    if (seenAgents.has(agent)) continue;
    const candidate = path.join(paths.standbyDir, agent, skillName);
    if (fs.existsSync(candidate)) {
      matching.push({
        name: skillName,
        agent,
        kind: "dir",
        originalPath: path.join(paths.agentDirs[agent], skillName),
        standbyPath: candidate,
        disabledAt: "",
      });
    }
  }

  // Always restore physical directories before links that may point into them
  matching.sort((a, b) => (a.kind === "dir" ? 0 : 1) - (b.kind === "dir" ? 0 : 1));

  // If user requested enabling only a link whose target is currently parked in standby, auto-include that dir entry
  const extraDirs: StandbyEntry[] = [];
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

  const results: ToggleResult[] = [];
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
          action: "enabled",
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
        action: "enabled",
        detail: `Restored Junction (${entry.agent}) -> ${entry.linkTarget}`,
      });
    } else {
      if (!entry.standbyPath || !fs.existsSync(entry.standbyPath)) {
        results.push({
          skill: skillName,
          agent: entry.agent,
          action: "skipped",
          detail: `Standby directory missing: ${entry.standbyPath ?? "(unknown)"}`,
        });
        continue;
      }
      if (dryRun) {
        results.push({
          skill: skillName,
          agent: entry.agent,
          action: "enabled",
          detail: `[DRY-RUN] Restore ${entry.standbyPath} -> ${entry.originalPath}`,
        });
        continue;
      }
      fs.mkdirSync(path.dirname(entry.originalPath), { recursive: true });
      fs.renameSync(entry.standbyPath, entry.originalPath);
      restoredKeys.add(`${entry.agent}:${entry.name}`);
      results.push({
        skill: skillName,
        agent: entry.agent,
        action: "enabled",
        detail: `Restored (${entry.agent}) -> ${entry.originalPath}`,
      });
    }
  }

  if (restoredKeys.size > 0 && !dryRun) {
    manifest.entries = manifest.entries.filter((e) => !restoredKeys.has(`${e.agent}:${e.name}`));
    writeStandbyManifest(paths, manifest);
  }
  return results;
}
