import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type {
  FrontmatterData,
  OwnerCategory,
  SourceInfo,
  UpdateChannel,
  UserRegistry,
  UserSourceBinding,
} from "../types.js";
import { normalizePathForCompare, type RuntimePaths } from "./paths.js";
import { computeSkillContentHash } from "./hash.js";
import { backupCorruptFile, writeFileAtomicSync } from "./atomic-write.js";

interface LockEntry {
  source?: string;
  sourceType?: string;
  sourceUrl?: string;
  skillPath?: string;
  skillFolderHash?: string;
  installedAt?: string;
  updatedAt?: string;
}

interface SkillsManagerRow {
  name: string;
  source_type?: string | null;
  source_ref?: string | null;
  source_ref_resolved?: string | null;
  source_subpath?: string | null;
  source_branch?: string | null;
  source_revision?: string | null;
}

export function normalizeGithubRepo(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  const urlMatch = trimmed.match(/github\.com[:/]([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?(?:\/|$)/i);
  if (urlMatch) return urlMatch[1];
  const shortMatch = trimmed.match(/^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/);
  if (shortMatch) return shortMatch[1];
  return undefined;
}

/**
 * Extracts owner/repo and optional branch + subpath from full GitHub tree/blob URLs
 * e.g. https://github.com/anthropics/skills/tree/main/skills/pptx -> { repo: "anthropics/skills", subpath: "skills/pptx" }
 */
export function parseGithubInput(raw: string): { repo?: string; subpath?: string } {
  const trimmed = raw.trim();
  const treeMatch = trimmed.match(
    /github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/(?:tree|blob)\/[^/]+\/(.+?)(?:\/SKILL\.md)?\/?$/i
  );
  if (treeMatch) {
    const cleanSub = treeMatch[2].replace(/\/SKILL\.md$/i, "").replace(/^\/+|\/+$/g, "");
    return { repo: treeMatch[1], subpath: cleanSub };
  }
  return { repo: normalizeGithubRepo(trimmed) };
}

export function readUserRegistry(paths: RuntimePaths): UserRegistry {
  if (!fs.existsSync(paths.registryPath)) {
    return { version: 1, bindings: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(paths.registryPath, "utf8")) as UserRegistry;
    return { version: 1, bindings: parsed.bindings ?? {} };
  } catch {
    // Preserve the corrupt registry before the next write silently replaces all bindings
    backupCorruptFile(paths.registryPath);
    return { version: 1, bindings: {} };
  }
}

export function writeUserRegistry(paths: RuntimePaths, registry: UserRegistry): void {
  writeFileAtomicSync(paths.registryPath, JSON.stringify(registry, null, 2) + "\n");
}

export function computeCopyHashes(dirs: string[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const dir of dirs) {
    if (!dir) continue;
    map[normalizePathForCompare(dir)] = computeSkillContentHash(dir);
  }
  return map;
}

/** Refresh stored baselines after Skill Master itself mutates copy contents. */
export function refreshBindingBaselines(binding: UserSourceBinding, dirs: string[]): void {
  if (dirs.length === 0) return;
  const hashes = computeCopyHashes(dirs);
  if (binding.copyHashes) {
    binding.copyHashes = { ...binding.copyHashes, ...hashes };
  }
  const primaryHash = hashes[normalizePathForCompare(dirs[0])];
  if (primaryHash) {
    binding.baseContentHash = primaryHash;
  }
}

export function bindUserSource(
  paths: RuntimePaths,
  skillName: string,
  repoInput: string,
  subpath = "",
  branch?: string,
  baseContentHash?: string,
  channel?: UpdateChannel,
  copyHashes?: Record<string, string>
): UserSourceBinding {
  const repo = normalizeGithubRepo(repoInput);
  if (!repo) {
    throw new Error(`Invalid GitHub repository "${repoInput}". Expected "owner/repo" or GitHub URL.`);
  }
  const registry = readUserRegistry(paths);
  const existing = registry.bindings[skillName];
  const binding: UserSourceBinding = {
    repo,
    subpath: subpath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, ""),
    branch: branch || existing?.branch,
    channel: channel ?? existing?.channel ?? "stable",
    baseContentHash: baseContentHash ?? existing?.baseContentHash,
    copyHashes: copyHashes ?? existing?.copyHashes,
    lastTreeSha: existing?.lastTreeSha,
    lastVersion: existing?.lastVersion,
    updatedAt: new Date().toISOString(),
  };
  registry.bindings[skillName] = binding;
  writeUserRegistry(paths, registry);
  return binding;
}

export function setSkillChannel(
  paths: RuntimePaths,
  skillName: string,
  channel: UpdateChannel
): UserSourceBinding {
  const registry = readUserRegistry(paths);
  const existing = registry.bindings[skillName];
  const binding: UserSourceBinding = {
    ...(existing ?? {}),
    channel,
    updatedAt: new Date().toISOString(),
  };
  registry.bindings[skillName] = binding;
  writeUserRegistry(paths, registry);
  return binding;
}

export function getUserBinding(paths: RuntimePaths, skillName: string): UserSourceBinding | null {
  const registry = readUserRegistry(paths);
  const existing = registry.bindings[skillName];
  return existing ? { ...existing } : null;
}

export function restoreUserBinding(
  paths: RuntimePaths,
  skillName: string,
  binding: UserSourceBinding | null
): void {
  const registry = readUserRegistry(paths);
  if (binding === null) {
    delete registry.bindings[skillName];
  } else {
    registry.bindings[skillName] = { ...binding };
  }
  writeUserRegistry(paths, registry);
}

export function unbindUserSource(paths: RuntimePaths, skillName: string): boolean {
  const registry = readUserRegistry(paths);
  if (!(skillName in registry.bindings)) return false;
  delete registry.bindings[skillName];
  writeUserRegistry(paths, registry);
  return true;
}

export interface SourceIndexes {
  lockMap: Record<string, LockEntry>;
  skillsManagerMap: Record<string, SkillsManagerRow>;
  userRegistry: UserRegistry;
}

export function loadSourceIndexes(paths: RuntimePaths): SourceIndexes {
  let lockMap: Record<string, LockEntry> = {};
  if (fs.existsSync(paths.skillLockPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(paths.skillLockPath, "utf8")) as {
        skills?: Record<string, LockEntry>;
      };
      lockMap = parsed.skills ?? {};
    } catch {
      lockMap = {};
    }
  }

  const skillsManagerMap: Record<string, SkillsManagerRow> = {};
  if (fs.existsSync(paths.skillsManagerDbPath)) {
    try {
      const sqlite = process.getBuiltinModule?.("node:sqlite");
      if (sqlite?.DatabaseSync) {
        const db = new sqlite.DatabaseSync(paths.skillsManagerDbPath, { readOnly: true });
        try {
          const rows = db
            .prepare(
              "SELECT name, source_type, source_ref, source_ref_resolved, source_subpath, source_branch, source_revision FROM skills"
            )
            .all() as unknown as SkillsManagerRow[];
          for (const row of rows) {
            if (row?.name) skillsManagerMap[row.name] = row;
          }
        } finally {
          db.close();
        }
      }
    } catch {
      // Ignore if sqlite DB is locked or schema differs
    }
  }

  return {
    lockMap,
    skillsManagerMap,
    userRegistry: readUserRegistry(paths),
  };
}

const gitRemoteMtimeCache = new Map<string, { sig: string; url: string | undefined }>();

/**
 * Reads `remote.origin.url` for a git-cloned skill directory.
 * Uses a strict fast-path for plain `.git/config` files (no includes, no insteadOf,
 * no worktree `.git` pointer, single unquoted URL) and falls back to native
 * `git remote get-url origin` for anything non-trivial so Git semantics stay 100% exact.
 */
function tryParseSimpleGitOriginUrl(gitDir: string): { handled: boolean; url?: string } {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(gitDir);
  } catch {
    return { handled: false };
  }
  // Worktrees / submodules use a `.git` file pointer; defer to native `git`
  if (!st.isDirectory()) return { handled: false };

  const cfgPath = path.join(gitDir, "config");
  let raw: string;
  try {
    raw = fs.readFileSync(cfgPath, "utf8");
  } catch {
    return { handled: false };
  }

  // Defer to native `git` whenever advanced config directives or line continuations appear
  if (
    /^\s*\[(?:include|includeIf|url\s)/im.test(raw) ||
    /\\\r?\n/.test(raw) ||
    /insteadof/i.test(raw)
  ) {
    return { handled: false };
  }

  // Also defer if user's global ~/.gitconfig rewrites URLs via insteadOf
  const home = process.env.HOME || process.env.USERPROFILE;
  if (home) {
    try {
      const globalCfg = path.join(home, ".gitconfig");
      if (fs.existsSync(globalCfg) && /insteadof/i.test(fs.readFileSync(globalCfg, "utf8"))) {
        return { handled: false };
      }
    } catch {
      return { handled: false };
    }
  }

  let inOrigin = false;
  const urls: string[] = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    if (line.startsWith("[")) {
      inOrigin = /^\[\s*remote\s+"origin"\s*\]$/i.test(line);
      continue;
    }
    if (!inOrigin) continue;
    const m = line.match(/^url\s*=\s*(.+)$/i);
    if (m) {
      const val = m[1].trim();
      // Quoted values or inline comments defer to native git
      if (val.includes('"') || val.includes("#") || val.includes(";")) {
        return { handled: false };
      }
      urls.push(val);
    }
  }

  if (urls.length === 1 && urls[0]) {
    return { handled: true, url: urls[0] };
  }
  // Missing origin or multiple URLs: fall back to native git to be 100% sure
  return { handled: false };
}

export function readGitRemote(dirPath: string | null): string | undefined {
  if (!dirPath) return undefined;
  const gitEntry = path.join(dirPath, ".git");
  if (!fs.existsSync(gitEntry)) return undefined;

  // Stat-verified cache for repeated calls inside the same process
  let cacheSig = "";
  try {
    const cfgPath = path.join(gitEntry, "config");
    const st = fs.statSync(cfgPath);
    cacheSig = `${st.mtimeMs}:${st.size}`;
    const cached = gitRemoteMtimeCache.get(dirPath);
    if (cached && cached.sig === cacheSig) {
      return cached.url;
    }
  } catch {
    cacheSig = "";
  }

  const fast = tryParseSimpleGitOriginUrl(gitEntry);
  if (fast.handled) {
    if (cacheSig) gitRemoteMtimeCache.set(dirPath, { sig: cacheSig, url: fast.url });
    return fast.url;
  }

  try {
    const url = execFileSync("git", ["-C", dirPath, "remote", "get-url", "origin"], {
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
      encoding: "utf8",
    }).trim();
    const resolved = url || undefined;
    if (cacheSig) gitRemoteMtimeCache.set(dirPath, { sig: cacheSig, url: resolved });
    return resolved;
  } catch {
    return undefined;
  }
}

export function resolveOwnerAndSource(
  name: string,
  realPaths: string[],
  frontmatter: FrontmatterData,
  indexes: SourceIndexes,
  paths: RuntimePaths,
  gitRemoteCache?: Map<string, string | undefined>
): { owner: OwnerCategory; source: SourceInfo } {
  const primaryReal = realPaths[0] ?? null;
  const userBinding = indexes.userRegistry.bindings[name];
  const lock = indexes.lockMap[name];
  const smRow = indexes.skillsManagerMap[name];

  // 1. Local dev repo linked (e.g. D:\Dev\active\my-agent-skills\skills\...)
  if (realPaths.some((p) => /[\\/]Dev[\\/]/i.test(p))) {
    return {
      owner: "local-dev-repo",
      source: {
        kind: "local",
        provider: "local-repo",
        url: primaryReal ?? undefined,
      },
    };
  }

  // 2. App-bundled external software (e.g. Program Files\Citro Labs\ego lite\...)
  if (realPaths.some((p) => /Program Files/i.test(p))) {
    return {
      owner: "app-bundled",
      source: {
        kind: "local",
        provider: "none",
        url: primaryReal ?? undefined,
      },
    };
  }

  const channel: UpdateChannel = userBinding?.channel ?? "stable";
  const installedVersion = userBinding?.lastVersion ?? frontmatter.version;

  // 3. Explicit user binding with repo overrides unknown/untracked sources
  if (userBinding?.repo) {
    return {
      owner: lock ? "npx-skills" : "github-bound",
      source: {
        kind: "github",
        provider: "user-registry",
        repo: userBinding.repo,
        url: `https://github.com/${userBinding.repo}`,
        subpath: userBinding.subpath ?? "",
        branch: userBinding.branch,
        channel,
        installedHash: userBinding.lastTreeSha ?? lock?.skillFolderHash,
        installedVersion,
        baseContentHash: userBinding.baseContentHash,
        copyHashes: userBinding.copyHashes,
        installedAt: userBinding.updatedAt,
      },
    };
  }

  // 4. Direct git clone inside the skill directory
  let gitRemote: string | undefined;
  if (primaryReal) {
    if (gitRemoteCache?.has(primaryReal)) {
      gitRemote = gitRemoteCache.get(primaryReal);
    } else {
      gitRemote = readGitRemote(primaryReal);
      gitRemoteCache?.set(primaryReal, gitRemote);
    }
  }
  if (gitRemote) {
    return {
      owner: "git-clone",
      source: {
        kind: "git",
        provider: "git-remote",
        repo: normalizeGithubRepo(gitRemote),
        url: gitRemote,
        channel,
        installedVersion,
      },
    };
  }

  // 5. npx skills (.skill-lock.json)
  if (lock?.source) {
    const repo = normalizeGithubRepo(lock.sourceUrl || lock.source);
    let subpath = "";
    if (lock.skillPath) {
      const normalized = lock.skillPath.replace(/\\/g, "/");
      const dir = path.posix.dirname(normalized);
      subpath = dir === "." ? "" : dir;
    }
    return {
      owner: "npx-skills",
      source: {
        kind: repo ? "github" : "unknown",
        provider: "skill-lock",
        repo,
        url: repo ? `https://github.com/${repo}` : lock.sourceUrl,
        subpath,
        channel,
        installedHash: userBinding?.lastTreeSha ?? lock.skillFolderHash,
        installedVersion,
        baseContentHash: userBinding?.baseContentHash,
        copyHashes: userBinding?.copyHashes,
        installedAt: lock.installedAt,
      },
    };
  }

  // 6. skills-manager SQLite DB
  const inSkillsManagerLib = realPaths.some((p) =>
    p.toLowerCase().startsWith(paths.skillsManagerLibDir.toLowerCase())
  );
  if (smRow || inSkillsManagerLib) {
    const repo = normalizeGithubRepo(smRow?.source_ref_resolved || smRow?.source_ref);
    const subpath = smRow?.source_subpath
      ? smRow.source_subpath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")
      : "";
    return {
      owner: "skills-manager",
      source: {
        kind: repo ? "github" : "local",
        provider: "skills-manager-db",
        repo,
        url: repo ? `https://github.com/${repo}` : smRow?.source_ref ?? undefined,
        subpath,
        branch: smRow?.source_branch ?? undefined,
        channel,
        installedHash: userBinding?.lastTreeSha ?? smRow?.source_revision ?? undefined,
        installedVersion,
        baseContentHash: userBinding?.baseContentHash,
        copyHashes: userBinding?.copyHashes,
      },
    };
  }

  // 7. Frontmatter github/repository URL
  const fmRepo = normalizeGithubRepo(frontmatter.github || frontmatter.repository || frontmatter.source);
  if (fmRepo) {
    return {
      owner: "github-bound",
      source: {
        kind: "github",
        provider: "frontmatter",
        repo: fmRepo,
        url: `https://github.com/${fmRepo}`,
        subpath: "",
        channel,
        installedHash: userBinding?.lastTreeSha,
        installedVersion,
        baseContentHash: userBinding?.baseContentHash,
        copyHashes: userBinding?.copyHashes,
      },
    };
  }

  return {
    owner: "untracked",
    source: {
      kind: "unknown",
      provider: "none",
    },
  };
}
