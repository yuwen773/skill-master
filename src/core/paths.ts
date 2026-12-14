import os from "node:os";
import path from "node:path";
import type { AgentId } from "../types.js";

export interface RuntimePaths {
  homeDir: string;
  agentDirs: Record<AgentId, string>;
  skillLockPath: string;
  skillsManagerDbPath: string;
  skillsManagerLibDir: string;
  stateDir: string;
  stashDir: string;
  stashManifestPath: string;
  legacyStandbyDir: string;
  legacyStandbyManifestPath: string;
  snapshotsDir: string;
  registryPath: string;
  telemetryCachePath: string;
}

export function getRuntimePaths(homeOverride?: string): RuntimePaths {
  const homeDir = homeOverride ?? os.homedir();
  const stateDir = path.join(homeDir, ".skill-master");
  return {
    homeDir,
    agentDirs: {
      agents: path.join(homeDir, ".agents", "skills"),
      claude: path.join(homeDir, ".claude", "skills"),
      codex: path.join(homeDir, ".codex", "skills"),
      gemini: path.join(homeDir, ".gemini", "config", "skills"),
    },
    skillLockPath: path.join(homeDir, ".agents", ".skill-lock.json"),
    skillsManagerDbPath: path.join(homeDir, ".skills-manager", "skills-manager.db"),
    skillsManagerLibDir: path.join(homeDir, ".skills-manager", "skills"),
    stateDir,
    stashDir: path.join(stateDir, "stash"),
    stashManifestPath: path.join(stateDir, "stash-manifest.json"),
    legacyStandbyDir: path.join(stateDir, "standby"),
    legacyStandbyManifestPath: path.join(stateDir, "standby-manifest.json"),
    snapshotsDir: path.join(stateDir, "snapshots"),
    registryPath: path.join(stateDir, "registry.json"),
    telemetryCachePath: path.join(stateDir, "telemetry-cache.json"),
  };
}

export const ALL_AGENTS: AgentId[] = ["agents", "claude", "codex", "gemini"];
