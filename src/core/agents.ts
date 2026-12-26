import fs from "node:fs";
import path from "node:path";
import type {
  AgentDetectionSignal,
  AgentId,
  BuiltInAgentId,
  CustomAgentConfig,
  DetectedAgent,
  UserConfig,
} from "../types.js";
import { backupCorruptFile } from "./atomic-write.js";

export interface AgentProviderSpec {
  id: AgentId;
  label: string;
  fallbackLabel?: string;
  color: string;
  skillsDir: string;
  altSkillsDirs?: string[];
  homeDirs: string[];
  cliBins: string[];
  sharedUniversal?: boolean;
  custom?: boolean;
  /** Used for stable priority ordering in UI & CLI */
  priority: number;
}

const CUSTOM_AGENT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

function expandHome(raw: string, homeDir: string): string {
  const trimmed = raw.trim();
  if (trimmed === "~") return homeDir;
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(homeDir, trimmed.slice(2));
  }
  // Relative paths resolve against the configured home directory, never process.cwd()
  return path.resolve(homeDir, trimmed);
}

/**
 * Built-in catalog of mainstream AI coding agent providers and their standard global skill paths.
 * Ordered so the primary cross-agent tools appear first, followed by broader ecosystem tools.
 */
export function getBuiltInAgentSpecs(homeDir: string): AgentProviderSpec[] {
  const hasAntigravityHome = fs.existsSync(path.join(homeDir, ".gemini", "antigravity"));
  return [
    {
      id: "agents" satisfies BuiltInAgentId,
      label: hasAntigravityHome ? "Antigravity" : "通用 (.agents)",
      fallbackLabel: "Antigravity",
      color: "#4f64e8",
      skillsDir: path.join(homeDir, ".agents", "skills"),
      homeDirs: [
        path.join(homeDir, ".gemini", "antigravity"),
        path.join(homeDir, ".agents"),
      ],
      cliBins: ["agy", "antigravity"],
      sharedUniversal: true,
      priority: 10,
    },
    {
      id: "claude" satisfies BuiltInAgentId,
      label: "Claude Code",
      color: "#d97757",
      skillsDir: path.join(homeDir, ".claude", "skills"),
      homeDirs: [path.join(homeDir, ".claude")],
      cliBins: ["claude"],
      priority: 20,
    },
    {
      id: "codex" satisfies BuiltInAgentId,
      label: "Codex",
      color: "#10a37f",
      skillsDir: path.join(homeDir, ".codex", "skills"),
      homeDirs: [path.join(homeDir, ".codex")],
      cliBins: ["codex"],
      priority: 30,
    },
    {
      id: "gemini" satisfies BuiltInAgentId,
      label: "Gemini CLI",
      color: "#3b82f6",
      skillsDir: path.join(homeDir, ".gemini", "config", "skills"),
      altSkillsDirs: [path.join(homeDir, ".gemini", "skills")],
      // Deliberately avoid matching bare ~/.gemini because Antigravity creates ~/.gemini/antigravity
      homeDirs: [
        path.join(homeDir, ".gemini", "config"),
        path.join(homeDir, ".gemini", "settings.json"),
      ],
      cliBins: ["gemini"],
      priority: 40,
    },
    {
      id: "cursor" satisfies BuiltInAgentId,
      label: "Cursor",
      color: "#6366f1",
      skillsDir: path.join(homeDir, ".cursor", "skills"),
      homeDirs: [path.join(homeDir, ".cursor")],
      cliBins: ["cursor", "cursor-agent"],
      priority: 50,
    },
    {
      id: "windsurf" satisfies BuiltInAgentId,
      label: "Windsurf",
      color: "#06b6d4",
      skillsDir: path.join(homeDir, ".codeium", "windsurf", "skills"),
      homeDirs: [path.join(homeDir, ".codeium", "windsurf")],
      cliBins: ["windsurf"],
      priority: 60,
    },
    {
      id: "opencode" satisfies BuiltInAgentId,
      label: "OpenCode",
      color: "#8b5cf6",
      skillsDir: path.join(homeDir, ".config", "opencode", "skills"),
      homeDirs: [path.join(homeDir, ".config", "opencode")],
      cliBins: ["opencode"],
      priority: 70,
    },
    {
      id: "copilot" satisfies BuiltInAgentId,
      label: "GitHub Copilot",
      color: "#6e40c9",
      skillsDir: path.join(homeDir, ".copilot", "skills"),
      homeDirs: [path.join(homeDir, ".copilot")],
      cliBins: ["copilot"],
      priority: 80,
    },
    {
      id: "openclaw" satisfies BuiltInAgentId,
      label: "OpenClaw",
      color: "#f97316",
      skillsDir: path.join(homeDir, ".openclaw", "skills"),
      homeDirs: [path.join(homeDir, ".openclaw")],
      cliBins: ["openclaw"],
      priority: 90,
    },
    {
      id: "cline" satisfies BuiltInAgentId,
      label: "Cline",
      color: "#0ea5e9",
      skillsDir: path.join(homeDir, ".cline", "skills"),
      homeDirs: [path.join(homeDir, ".cline")],
      cliBins: ["cline"],
      priority: 100,
    },
    {
      id: "roo" satisfies BuiltInAgentId,
      label: "Roo Code",
      color: "#ec4899",
      skillsDir: path.join(homeDir, ".roo", "skills"),
      homeDirs: [path.join(homeDir, ".roo")],
      cliBins: [],
      priority: 110,
    },
    {
      id: "kiro" satisfies BuiltInAgentId,
      label: "Kiro",
      color: "#7c3aed",
      skillsDir: path.join(homeDir, ".kiro", "skills"),
      homeDirs: [path.join(homeDir, ".kiro")],
      cliBins: ["kiro", "kiro-cli"],
      priority: 120,
    },
    {
      // DeepSeek Harness user-scope skills: ~/.dsh/skills (skips .system; also reads ~/.agents/skills, already scanned as "agents")
      id: "dsh" satisfies BuiltInAgentId,
      label: "DeepSeek Harness",
      color: "#4d6bfe",
      skillsDir: path.join(homeDir, ".dsh", "skills"),
      homeDirs: [path.join(homeDir, ".dsh")],
      cliBins: ["dsh"],
      priority: 130,
    },
  ];
}

export function readUserConfig(configPath: string): UserConfig {
  if (!fs.existsSync(configPath)) return { version: 1 };
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath, "utf8")) as Partial<UserConfig>;
    return {
      version: 1,
      customAgents: Array.isArray(parsed.customAgents) ? parsed.customAgents : undefined,
    };
  } catch {
    backupCorruptFile(configPath);
    return { version: 1 };
  }
}

export function resolveAgentSpecs(homeDir: string, configPath: string): AgentProviderSpec[] {
  const builtIn = getBuiltInAgentSpecs(homeDir).map((spec) => {
    // If primary skillsDir does not exist yet, check known alternate skill directory (e.g. ~/.gemini/skills)
    if (!fs.existsSync(spec.skillsDir) && spec.altSkillsDirs?.length) {
      const existingAlt = spec.altSkillsDirs.find((d) => fs.existsSync(d));
      if (existingAlt) {
        return { ...spec, skillsDir: existingAlt };
      }
    }
    return spec;
  });

  const byId = new Map<string, AgentProviderSpec>(builtIn.map((s) => [s.id, s]));
  const cfg = readUserConfig(configPath);
  let nextPriority = 200;

  for (const raw of cfg.customAgents ?? []) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Partial<CustomAgentConfig>;
    const id = String(item.id ?? "").trim().toLowerCase();
    const label = String(item.label ?? "").trim();
    const skillsDirRaw = String(item.skillsDir ?? "").trim();
    if (id === "all" || !CUSTOM_AGENT_ID_RE.test(id) || !label || !skillsDirRaw) continue;
    const resolvedDir = expandHome(skillsDirRaw, homeDir);
    const color =
      typeof item.color === "string" && /^#[0-9a-fA-F]{3,8}$/.test(item.color.trim())
        ? item.color.trim()
        : "#64748b";

    const existing = byId.get(id);
    if (existing) {
      byId.set(id, {
        ...existing,
        label,
        skillsDir: resolvedDir,
        color,
        custom: true,
      });
    } else {
      byId.set(id, {
        id,
        label,
        color,
        skillsDir: resolvedDir,
        homeDirs: [path.dirname(resolvedDir)],
        cliBins: [],
        custom: true,
        priority: nextPriority++,
      });
    }
  }

  return Array.from(byId.values()).sort((a, b) => a.priority - b.priority);
}

export interface PathDirIndex {
  platform: NodeJS.Platform;
  isWin: boolean;
  exts: string[];
  /** Ordered PATH directories paired with their filename set (null if unreadable/missing). */
  entries: Array<{ dir: string; files: Set<string> | null }>;
}

const SYSTEM_PATH_CACHE_TTL_MS = 2000;
let systemPathCache: { key: string; builtAt: number; index: PathDirIndex } | null = null;

export function buildPathDirIndex(opts?: {
  envPath?: string;
  platform?: NodeJS.Platform;
  pathExt?: string;
  useCache?: boolean;
}): PathDirIndex {
  const platform = opts?.platform ?? process.platform;
  const isWin = platform === "win32";
  const rawPath = opts?.envPath !== undefined ? opts.envPath : (process.env.PATH ?? process.env.Path ?? "");
  const rawPathExt = isWin
    ? (opts?.pathExt !== undefined ? opts.pathExt : (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD"))
    : "";

  const canUseCache =
    (opts?.useCache ?? true) &&
    opts?.envPath === undefined &&
    opts?.platform === undefined &&
    opts?.pathExt === undefined;
  const cacheKey = `${platform}\0${rawPath}\0${rawPathExt}`;
  const now = Date.now();
  if (canUseCache && systemPathCache && systemPathCache.key === cacheKey && now - systemPathCache.builtAt < SYSTEM_PATH_CACHE_TTL_MS) {
    return systemPathCache.index;
  }

  const dirs = rawPath
    ? rawPath
        .split(path.delimiter)
        .map((d) => d.trim().replace(/^"(.*)"$/, "$1"))
        .filter(Boolean)
    : [];

  const exts = isWin
    ? rawPathExt
        .split(";")
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean)
    : [""];

  const entries: Array<{ dir: string; files: Set<string> | null }> = [];
  for (const dir of dirs) {
    let files: Set<string> | null = null;
    try {
      const names = fs.readdirSync(dir);
      files = new Set(isWin ? names.map((n) => n.toLowerCase()) : names);
    } catch {
      files = null;
    }
    entries.push({ dir, files });
  }

  const index: PathDirIndex = { platform, isWin, exts, entries };
  if (canUseCache) {
    systemPathCache = { key: cacheKey, builtAt: now, index };
  }
  return index;
}

export function clearPathIndexCache(): void {
  systemPathCache = null;
}

/**
 * Pure-Node zero-spawn executable lookup on PATH using a directory filename index.
 * Still verifies matched candidates with statSync (following symlinks, requiring isFile)
 * and POSIX X_OK so semantics match direct probing while eliminating ~9,400 wasted statSync calls.
 */
export function findExecutableOnPath(
  bins: string[],
  opts?: { envPath?: string; platform?: NodeJS.Platform; pathExt?: string; index?: PathDirIndex }
): string | undefined {
  if (!bins.length) return undefined;
  const index = opts?.index ?? buildPathDirIndex(opts);
  if (index.entries.length === 0) return undefined;

  const { isWin, exts, entries } = index;

  for (const bin of bins) {
    const binLower = bin.toLowerCase();
    const hasExt = isWin && exts.some((ext) => binLower.endsWith(ext));
    const candidates = isWin ? (hasExt ? [bin] : exts.map((ext) => `${bin}${ext}`)) : [bin];
    const lookupKeys = isWin ? candidates.map((c) => c.toLowerCase()) : candidates;

    for (const { dir, files } of entries) {
      if (!files) continue;
      for (let i = 0; i < candidates.length; i++) {
        if (!files.has(lookupKeys[i])) continue;
        const full = path.join(dir, candidates[i]);
        try {
          const st = fs.statSync(full);
          if (!st.isFile()) continue;
          if (!isWin) {
            fs.accessSync(full, fs.constants.X_OK);
          }
          return bin;
        } catch {
          // broken link, directory with matching name, or not executable
        }
      }
    }
  }
  return undefined;
}

export function detectInstalledAgents(
  specs: AgentProviderSpec[],
  counts: {
    byAgentActive: Record<AgentId, number>;
    byAgentStashed: Record<AgentId, number>;
  },
  opts?: { probePath?: boolean; envPath?: string; pathIndex?: PathDirIndex }
): DetectedAgent[] {
  const shouldProbePath = opts?.probePath ?? true;
  const pathIndex = shouldProbePath
    ? (opts?.pathIndex ?? buildPathDirIndex({ envPath: opts?.envPath }))
    : undefined;

  return specs.map((spec) => {
    const signals: AgentDetectionSignal[] = [];
    if (spec.custom) signals.push("custom-config");
    if (fs.existsSync(spec.skillsDir)) signals.push("skills-dir");
    if (spec.homeDirs.some((d) => fs.existsSync(d))) signals.push("home-dir");

    let cliFound: string | undefined;
    if (shouldProbePath && spec.cliBins.length > 0) {
      cliFound = findExecutableOnPath(spec.cliBins, { envPath: opts?.envPath, index: pathIndex });
      if (cliFound) signals.push("cli-bin");
    }

    const activeCount = counts.byAgentActive[spec.id] ?? 0;
    const stashedCount = counts.byAgentStashed[spec.id] ?? 0;
    const detected = signals.length > 0 || activeCount > 0 || stashedCount > 0;

    // If Antigravity CLI was found on PATH even before ~/.gemini/antigravity existed, prefer its brand label
    const label =
      spec.id === "agents" && (cliFound || fs.existsSync(spec.homeDirs[0]))
        ? (spec.fallbackLabel ?? spec.label)
        : spec.label;

    return {
      id: spec.id,
      label,
      color: spec.color,
      skillsDir: spec.skillsDir,
      detected,
      signals,
      ...(cliFound ? { cliFound } : {}),
      ...(spec.sharedUniversal ? { sharedUniversal: true } : {}),
      ...(spec.custom ? { custom: true } : {}),
      activeCount,
      stashedCount,
    };
  });
}
