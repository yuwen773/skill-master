import os from "node:os";
import path from "node:path";
import type { AgentId } from "../types.js";
import { type AgentProviderSpec, resolveAgentSpecs } from "./agents.js";

export interface RuntimePaths {
  homeDir: string;
  agentDirs: Record<AgentId, string>;
  agentSpecs: AgentProviderSpec[];
  probePath: boolean;
  envPath?: string;
  skillLockPath: string;
  skillsManagerDbPath: string;
  skillsManagerLibDir: string;
  stateDir: string;
  configPath: string;
  stashDir: string;
  stashManifestPath: string;
  legacyStandbyDir: string;
  legacyStandbyManifestPath: string;
  snapshotsDir: string;
  registryPath: string;
  telemetryCachePath: string;
  updateCachePath: string;
}

export interface RuntimePathOptions {
  /** Override whether PATH executables are probed (defaults to true for real home, false for isolated homeOverride). */
  probePath?: boolean;
  /** Optional custom PATH string (useful for hermetic unit tests). */
  envPath?: string;
}

export function getRuntimePaths(
  homeOverride?: string,
  opts?: RuntimePathOptions
): RuntimePaths {
  const homeDir = homeOverride ?? os.homedir();
  const stateDir = path.join(homeDir, ".skill-master");
  const configPath = path.join(stateDir, "config.json");
  const agentSpecs = resolveAgentSpecs(homeDir, configPath);

  const agentDirs: Record<AgentId, string> = {};
  for (const spec of agentSpecs) {
    agentDirs[spec.id] = spec.skillsDir;
  }

  return {
    homeDir,
    agentDirs,
    agentSpecs,
    probePath: opts?.probePath ?? homeOverride === undefined,
    envPath: opts?.envPath,
    skillLockPath: path.join(homeDir, ".agents", ".skill-lock.json"),
    skillsManagerDbPath: path.join(homeDir, ".skills-manager", "skills-manager.db"),
    skillsManagerLibDir: path.join(homeDir, ".skills-manager", "skills"),
    stateDir,
    configPath,
    stashDir: path.join(stateDir, "stash"),
    stashManifestPath: path.join(stateDir, "stash-manifest.json"),
    legacyStandbyDir: path.join(stateDir, "standby"),
    legacyStandbyManifestPath: path.join(stateDir, "standby-manifest.json"),
    snapshotsDir: path.join(stateDir, "snapshots"),
    registryPath: path.join(stateDir, "registry.json"),
    telemetryCachePath: path.join(stateDir, "telemetry-cache.json"),
    updateCachePath: path.join(stateDir, "update-cache.json"),
  };
}

export function refreshAgentRegistry(paths: RuntimePaths): AgentProviderSpec[] {
  const specs = resolveAgentSpecs(paths.homeDir, paths.configPath);
  const nextDirs: Record<AgentId, string> = {};
  for (const spec of specs) {
    nextDirs[spec.id] = spec.skillsDir;
  }
  paths.agentSpecs = specs;
  paths.agentDirs = nextDirs;
  return specs;
}

export function getKnownAgentIds(paths: RuntimePaths): AgentId[] {
  return Object.keys(paths.agentDirs);
}

/** Path normalization for equality/prefix comparisons (case-insensitive only on Windows). */
export function normalizePathForCompare(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/** Default built-in agent IDs (kept for backward compatibility; prefer getKnownAgentIds(paths)). */
export const ALL_AGENTS: AgentId[] = [
  "agents",
  "claude",
  "codex",
  "gemini",
  "cursor",
  "windsurf",
  "opencode",
  "copilot",
  "openclaw",
  "cline",
  "roo",
  "kiro",
  "dsh",
];
