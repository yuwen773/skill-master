import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { UnifiedSkill, UpdateChannel, UpdateCheckResult } from "../types.js";
import { computeSkillContentHash, isPreservedLocalConfig, walkSkillFiles } from "./hash.js";
import type { RuntimePaths } from "./paths.js";
import { normalizePathForCompare } from "./paths.js";
import { createSkillSnapshot } from "./snapshots.js";
import { computeCopyHashes, readUserRegistry, writeUserRegistry } from "./sources.js";
import { encodeGithubPath, pruneEmptySubdirs, resolveContainedRemotePath } from "./remote-path.js";
import { SKILL_MASTER_VERSION } from "../version.js";
import { writeFileAtomicSync } from "./atomic-write.js";
import { fetchWithRetry, isTimeoutError } from "./fetch-with-retry.js";
import { logError, logInfo, logWarn } from "./logger.js";

interface GitHubTreeItem {
  path: string;
  mode: string;
  type: "blob" | "tree";
  sha: string;
  size?: number;
}

interface GitHubRelease {
  tag_name: string;
  name?: string;
  body?: string;
  html_url?: string;
  published_at?: string;
  draft?: boolean;
  prerelease?: boolean;
}

interface RepoTreeCache {
  trackUsed: "release" | "main";
  ref: string;
  versionTag?: string;
  releaseUrl?: string;
  releaseNotes?: string;
  commitSha: string;
  commitDate?: string;
  commitMessage?: string;
  trees: Map<string, string>; // subpath -> tree sha ("" -> root tree sha)
  blobs: GitHubTreeItem[];
}

export function normalizeVersion(v?: string): string | undefined {
  if (!v) return undefined;
  return v.trim().replace(/^v/i, "").toLowerCase();
}

/**
 * Resolves the baseline content hash expected for a specific physical copy.
 * - Bindings with per-copy baselines use the entry for this copy (falling back to
 *   the shared base hash for newly created copies).
 * - Legacy bindings only know the primary copy's hash; other copies have no
 *   baseline and must not be reported as locally modified.
 */
export function resolveExpectedBaseline(
  source: { baseContentHash?: string; copyHashes?: Record<string, string> },
  dir: string,
  copyIndex: number
): string | undefined {
  if (source.copyHashes) {
    return source.copyHashes[normalizePathForCompare(dir)] ?? source.baseContentHash;
  }
  return copyIndex === 0 ? source.baseContentHash : undefined;
}

export interface SubpathDetectionResult {
  repo: string;
  matchedSubpath: string | null; // "" means repo root; null means ambiguous or not found
  reason: "exact-folder" | "root-skill" | "single-skill" | "ambiguous" | "not-found";
  candidates: string[];          // all subpaths containing a SKILL.md ("" represents repo root)
  commitSha?: string;
}

/**
 * Pure matching logic: given all SKILL.md blob paths in a repo and target skill name,
 * pick the best subpath automatically or return candidates if ambiguous.
 */
export function matchSkillSubpathFromPaths(
  skillName: string,
  blobPaths: string[]
): Omit<SubpathDetectionResult, "repo"> {
  const skillMdPaths = blobPaths.filter((p) => p === "SKILL.md" || p.endsWith("/SKILL.md"));
  const candidates = Array.from(
    new Set(
      skillMdPaths.map((p) => {
        if (p === "SKILL.md") return "";
        return p.slice(0, -"/SKILL.md".length);
      })
    )
  ).sort((a, b) => a.length - b.length || a.localeCompare(b));

  if (candidates.length === 0) {
    return { matchedSubpath: null, reason: "not-found", candidates: [] };
  }

  const targetLower = skillName.trim().toLowerCase();

  // 1. Exact folder basename match (e.g. "skills/pptx", "pptx", "skills/engineering/code-review")
  const exactMatches = candidates.filter((sub) => {
    if (!sub) return false;
    const base = sub.split("/").pop()?.toLowerCase();
    return base === targetLower;
  });
  if (exactMatches.length === 1) {
    return { matchedSubpath: exactMatches[0], reason: "exact-folder", candidates };
  }
  if (exactMatches.length > 1) {
    // Prefer canonical skill directory locations in priority order
    const preferredOrder = [
      `skills/${targetLower}`,
      `.agents/skills/${targetLower}`,
      `.claude/skills/${targetLower}`,
      targetLower,
    ];
    for (const pref of preferredOrder) {
      const hit = exactMatches.find((s) => s.toLowerCase() === pref);
      if (hit) {
        return { matchedSubpath: hit, reason: "exact-folder", candidates };
      }
    }
    return { matchedSubpath: null, reason: "ambiguous", candidates: exactMatches };
  }

  // 1b. Vendor-prefixed skill name matching folder basename (e.g. "vercel-react-best-practices" -> "skills/react-best-practices")
  const suffixMatches = candidates.filter((sub) => {
    if (!sub) return false;
    const base = sub.split("/").pop()?.toLowerCase() ?? "";
    return base.length >= 6 && targetLower.endsWith(`-${base}`);
  });
  if (suffixMatches.length === 1) {
    return { matchedSubpath: suffixMatches[0], reason: "exact-folder", candidates };
  }

  // 2. Single SKILL.md at repo root (e.g. eze-is/web-access)
  if (candidates.length === 1 && candidates[0] === "") {
    return { matchedSubpath: "", reason: "root-skill", candidates };
  }

  // 3. Single SKILL.md anywhere in repo
  if (candidates.length === 1) {
    return { matchedSubpath: candidates[0], reason: "single-skill", candidates };
  }

  // 4. Root SKILL.md exists alongside nested examples/tests -> prefer root if repo name matches skill
  if (candidates.includes("")) {
    return { matchedSubpath: "", reason: "root-skill", candidates };
  }

  return { matchedSubpath: null, reason: "ambiguous", candidates };
}

export async function detectSkillSubpathInRepo(
  repo: string,
  skillName: string,
  branch?: string,
  treeCache?: Map<string, Promise<RepoTreeCache>>
): Promise<SubpathDetectionResult> {
  const token = getGitHubToken();
  const cacheKey = `${repo.toLowerCase()}|${branch ?? ""}`;
  let treePromise = treeCache?.get(cacheKey);
  if (!treePromise) {
    treePromise = fetchRepoTree(repo, "stable", branch, token);
    treeCache?.set(cacheKey, treePromise);
  }
  const tree = await treePromise;
  const blobPaths = tree.blobs.map((b) => b.path);
  const matched = matchSkillSubpathFromPaths(skillName, blobPaths);
  return { repo, commitSha: tree.commitSha, ...matched };
}

const GH_TOKEN_CACHE_TTL_MS = 5000;
let cachedGhCliToken: { token: string; fetchedAt: number } | null = null;

export function getGitHubToken(): string | undefined {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN;
  const now = Date.now();
  if (cachedGhCliToken && now - cachedGhCliToken.fetchedAt < GH_TOKEN_CACHE_TTL_MS) {
    return cachedGhCliToken.token;
  }
  try {
    const token = execFileSync("gh", ["auth", "token"], {
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
      encoding: "utf8",
    }).trim();
    if (token) {
      cachedGhCliToken = { token, fetchedAt: now };
      return token;
    }
    return undefined;
  } catch {
    // Never cache failures so transient gh errors recover immediately
    return undefined;
  }
}

export function ghHeaders(token?: string): Record<string, string> {
  const h: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": `skill-master/${SKILL_MASTER_VERSION}`,
  };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

function trimReleaseNotes(raw?: string): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replace(/\r\n/g, "\n").trim();
  if (!cleaned) return undefined;
  return cleaned.length > 600 ? cleaned.slice(0, 600) + "\n..." : cleaned;
}

async function fetchLatestStableRelease(
  repo: string,
  headers: Record<string, string>
): Promise<GitHubRelease | null> {
  const res = await fetchWithRetry(`https://api.github.com/repos/${repo}/releases?per_page=10`, { headers }, { timeoutMs: 20000 });
  if (!res.ok) return null;
  const releases = (await res.json()) as GitHubRelease[];
  const stable = releases.find((r) => !r.draft && !r.prerelease && Boolean(r.tag_name));
  return stable ?? null;
}

export async function fetchRepoTree(
  repo: string,
  channel: UpdateChannel,
  branch?: string,
  token?: string
): Promise<RepoTreeCache> {
  const headers = ghHeaders(token);

  let trackUsed: "release" | "main" = "main";
  let ref = branch || "HEAD";
  let versionTag: string | undefined;
  let releaseUrl: string | undefined;
  let releaseNotes: string | undefined;
  let releaseDate: string | undefined;

  if (channel === "stable" && !branch) {
    const rel = await fetchLatestStableRelease(repo, headers);
    if (rel) {
      trackUsed = "release";
      ref = rel.tag_name;
      versionTag = rel.tag_name;
      releaseUrl = rel.html_url;
      releaseNotes = trimReleaseNotes(rel.body || rel.name);
      releaseDate = rel.published_at;
    }
  }

  const commitRes = await fetchWithRetry(
    `https://api.github.com/repos/${repo}/commits/${encodeURIComponent(ref)}`,
    { headers },
    { timeoutMs: 20000 }
  ).catch((err) => {
    if (isTimeoutError(err)) throw new Error(`GitHub API 请求超时 (${repo}@${ref})，已自动重试，请检查网络后重试`);
    throw err;
  });
  if (!commitRes.ok) {
    throw new Error(`GitHub API ${commitRes.status} for ${repo}@${ref} (${commitRes.statusText})`);
  }
  const commitJson = (await commitRes.json()) as {
    sha: string;
    commit: { tree: { sha: string }; message?: string; committer?: { date?: string } };
  };

  const rootTreeSha = commitJson.commit.tree.sha;
  const treeRes = await fetchWithRetry(
    `https://api.github.com/repos/${repo}/git/trees/${rootTreeSha}?recursive=1`,
    { headers },
    { timeoutMs: 20000 }
  ).catch((err) => {
    if (isTimeoutError(err)) throw new Error(`GitHub API 请求超时 (${repo} tree)，已自动重试，请检查网络后重试`);
    throw err;
  });
  if (!treeRes.ok) {
    throw new Error(`GitHub Tree API ${treeRes.status} for ${repo}@${ref}`);
  }
  const treeJson = (await treeRes.json()) as { tree: GitHubTreeItem[] };

  const trees = new Map<string, string>();
  trees.set("", rootTreeSha);
  const blobs: GitHubTreeItem[] = [];
  for (const item of treeJson.tree) {
    if (item.type === "tree") {
      trees.set(item.path, item.sha);
    } else if (item.type === "blob") {
      blobs.push(item);
    }
  }

  return {
    trackUsed,
    ref,
    versionTag,
    releaseUrl,
    releaseNotes,
    commitSha: commitJson.sha,
    commitDate: releaseDate ?? commitJson.commit.committer?.date,
    commitMessage: commitJson.commit.message?.split(/\r?\n/)[0]?.slice(0, 90),
    trees,
    blobs,
  };
}

function checkGitClone(dirPath: string): {
  status: "up-to-date" | "update-available" | "local-modified" | "error";
  localSha?: string;
  remoteSha?: string;
  error?: string;
} {
  try {
    const dirty = execFileSync("git", ["-C", dirPath, "status", "--porcelain"], {
      encoding: "utf8",
      timeout: 5000,
    }).trim();
    execFileSync("git", ["-C", dirPath, "fetch", "--quiet"], {
      stdio: "ignore",
      timeout: 15000,
    });
    const localSha = execFileSync("git", ["-C", dirPath, "rev-parse", "HEAD"], {
      encoding: "utf8",
      timeout: 3000,
    }).trim();
    const remoteSha = execFileSync("git", ["-C", dirPath, "rev-parse", "@{u}"], {
      encoding: "utf8",
      timeout: 3000,
    }).trim();
    if (dirty) {
      return { status: "local-modified", localSha: localSha.slice(0, 10), remoteSha: remoteSha.slice(0, 10) };
    }
    return {
      status: localSha === remoteSha ? "up-to-date" : "update-available",
      localSha: localSha.slice(0, 10),
      remoteSha: remoteSha.slice(0, 10),
    };
  } catch (err) {
    return { status: "error", error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Checks updates across all installed skills using Release-first (stable) by default,
 * with automatic fallback to main when a repo publishes no Releases, and per-skill channel overrides.
 */
export async function checkUpdates(
  skills: UnifiedSkill[],
  _paths: RuntimePaths,
  filterNames?: string[]
): Promise<UpdateCheckResult[]> {
  const token = getGitHubToken();
  const repoCache = new Map<string, RepoTreeCache | Error>();
  const targetSkills =
    filterNames && filterNames.length > 0
      ? skills.filter((s) => filterNames.includes(s.name))
      : skills;

  const reposToFetch = new Map<string, { repo: string; channel: UpdateChannel; branch?: string }>();
  for (const sk of targetSkills) {
    if (sk.source.kind === "github" && sk.source.repo) {
      const ch: UpdateChannel = sk.source.channel ?? "stable";
      const key = `${sk.source.repo}|${ch}|${sk.source.branch ?? ""}`;
      if (!reposToFetch.has(key)) {
        reposToFetch.set(key, { repo: sk.source.repo, channel: ch, branch: sk.source.branch });
      }
    }
  }

  await Promise.all(
    Array.from(reposToFetch.entries()).map(async ([key, cfg]) => {
      try {
        const tree = await fetchRepoTree(cfg.repo, cfg.channel, cfg.branch, token);
        repoCache.set(key, tree);
      } catch (err) {
        repoCache.set(key, err instanceof Error ? err : new Error(String(err)));
      }
    })
  );

  const results: UpdateCheckResult[] = [];
  for (const sk of targetSkills) {
    const channel: UpdateChannel = sk.source.channel ?? "stable";
    const distinctCopies = Array.from(
      new Set(sk.instances.map((i) => i.realPath).filter((p): p is string => Boolean(p)))
    );

    if (sk.owner === "local-dev-repo" || sk.owner === "app-bundled") {
      results.push({
        name: sk.name,
        owner: sk.owner,
        source: sk.source,
        status: "local-owned",
        channel,
        copiesCount: distinctCopies.length,
      });
      continue;
    }

    if (sk.source.kind === "git") {
      const realDir = distinctCopies[0];
      if (!realDir) {
        results.push({
          name: sk.name,
          owner: sk.owner,
          source: sk.source,
          status: "error",
          channel,
          error: "No valid path",
        });
        continue;
      }
      const gitRes = checkGitClone(realDir);
      results.push({
        name: sk.name,
        owner: sk.owner,
        source: sk.source,
        channel,
        trackUsed: "git",
        copiesCount: distinctCopies.length,
        ...gitRes,
      });
      continue;
    }

    if (sk.source.kind === "github" && sk.source.repo) {
      const key = `${sk.source.repo}|${channel}|${sk.source.branch ?? ""}`;
      const cached = repoCache.get(key);
      if (!cached || cached instanceof Error) {
        results.push({
          name: sk.name,
          owner: sk.owner,
          source: sk.source,
          status: "error",
          channel,
          error: cached instanceof Error ? cached.message : "Failed to fetch repo",
        });
        continue;
      }

      const subpath = (sk.source.subpath ?? "").replace(/^\/+|\/+$/g, "");
      const remoteTreeSha = cached.trees.get(subpath) ?? cached.commitSha;
      const localRefSha = sk.source.installedHash;
      const localVer = sk.source.installedVersion;
      const remoteVer = cached.versionTag;

      const localModified = distinctCopies.some((dir, idx) => {
        const expected = resolveExpectedBaseline(sk.source, dir, idx);
        if (!expected) return false;
        const inst = sk.instances.find((i) => i.realPath === dir);
        const currentHash =
          inst && inst.contentHash && inst.contentHash !== "BROKEN"
            ? inst.contentHash
            : computeSkillContentHash(dir);
        return currentHash !== expected;
      });

      let sameAsRemote = false;
      if (localRefSha && (localRefSha === remoteTreeSha || localRefSha === cached.commitSha)) {
        sameAsRemote = true;
      } else if (
        !localRefSha &&
        cached.trackUsed === "release" &&
        localVer &&
        remoteVer &&
        normalizeVersion(localVer) === normalizeVersion(remoteVer)
      ) {
        sameAsRemote = true;
      }

      let status: UpdateCheckResult["status"];
      if (sameAsRemote) {
        status = localModified ? "local-modified" : "up-to-date";
      } else {
        status = localModified ? "local-modified" : "update-available";
      }

      const staleDays = cached.commitDate
        ? Math.max(0, Math.floor((Date.now() - Date.parse(cached.commitDate)) / 86_400_000))
        : undefined;
      const isStale = typeof staleDays === "number" && !Number.isNaN(staleDays) && staleDays >= 180;

      results.push({
        name: sk.name,
        owner: sk.owner,
        source: sk.source,
        status,
        channel,
        trackUsed: cached.trackUsed,
        localVersion: localVer,
        remoteVersion: remoteVer,
        releaseUrl: cached.releaseUrl,
        releaseNotes: cached.releaseNotes,
        localSha: localRefSha?.slice(0, 10),
        remoteSha: remoteTreeSha.slice(0, 10),
        remoteCommitDate: cached.commitDate,
        remoteCommitMessage: cached.commitMessage,
        staleDays: Number.isNaN(staleDays) ? undefined : staleDays,
        isStale,
        localModified,
        copiesCount: distinctCopies.length,
      });
      continue;
    }

    results.push({
      name: sk.name,
      owner: sk.owner,
      source: sk.source,
      status: "untracked",
      channel,
      copiesCount: distinctCopies.length,
    });
  }

  return results;
}

export interface ApplyUpdateResult {
  skill: string;
  updated: boolean;
  snapshotPaths: string[];
  copiesUpdated: number;
  filesWritten: number;
  filesDeleted?: number;
  preservedConfigs: string[];
  remoteVersion?: string;
  riskHigh?: number;
  newScriptsCount?: number;
  blockedByRisk?: boolean;
  message: string;
}

/**
 * Safely updates ALL physical copies of a skill with:
 * 1. Hash guard against silent overwrite of local edits (unless force=true)
 * 2. Automatic per-copy rollback snapshot in ~/.skill-master/snapshots/<timestamp>/<skill>/
 * 3. Preservation of each copy's local private configs (config/servers.json, .env*, site-patterns)
 * 4. Release-first (or per-skill channel) exact file download + baseline version/SHA recording
 */
export async function applySkillUpdate(
  skill: UnifiedSkill,
  paths: RuntimePaths,
  options?: { force?: boolean; dryRun?: boolean; riskAcknowledged?: boolean }
): Promise<ApplyUpdateResult> {
  const startedAt = Date.now();
  const realPaths = Array.from(
    new Set(skill.instances.map((i) => i.realPath).filter((p): p is string => Boolean(p)))
  );
  if (realPaths.length === 0) {
    return {
      skill: skill.name,
      updated: false,
      snapshotPaths: [],
      copiesUpdated: 0,
      filesWritten: 0,
      preservedConfigs: [],
      message: "No valid directory found.",
    };
  }

  // Hash-guard across all physical copies, each against its own recorded baseline.
  // Legacy bindings only recorded a single base hash (from the primary copy), so
  // secondary copies without a baseline are skipped instead of false-blocking.
  if (!options?.force) {
    for (let idx = 0; idx < realPaths.length; idx++) {
      const dir = realPaths[idx];
      const expected = resolveExpectedBaseline(skill.source, dir, idx);
      if (!expected) {
        if (skill.source.baseContentHash || skill.source.copyHashes) {
          logWarn("updater", `no baseline for copy of ${skill.name}; skipping hash guard`, {
            dir,
            copyIndex: idx + 1,
            totalCopies: realPaths.length,
          });
        }
        continue;
      }
      const currentHash = computeSkillContentHash(dir);
      if (currentHash !== expected) {
        logWarn("updater", `hash guard blocked ${skill.name}`, {
          dir,
          copyIndex: idx + 1,
          totalCopies: realPaths.length,
          expectedHash: expected,
          currentHash,
          force: Boolean(options?.force),
        });
        return {
          skill: skill.name,
          updated: false,
          snapshotPaths: [],
          copiesUpdated: 0,
          filesWritten: 0,
          preservedConfigs: [],
          message: `Blocked: local edits detected in ${dir} (copy ${idx + 1}/${realPaths.length}, base=${expected}, current=${currentHash}). 确认覆盖请使用强制升级（--force，会先创建快照）。`,
        };
      }
    }
  }

  // Case 1: git clone
  if (skill.source.kind === "git") {
    if (options?.dryRun) {
      return {
        skill: skill.name,
        updated: false,
        snapshotPaths: [],
        copiesUpdated: realPaths.length,
        filesWritten: 0,
        preservedConfigs: [],
        message: `[DRY-RUN] Would run git pull --ff-only in ${realPaths.length} repo(s)`,
      };
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const snaps: string[] = [];
    for (let idx = 0; idx < realPaths.length; idx++) {
      const dir = realPaths[idx];
      const snapRec = createSkillSnapshot(paths, {
        skill: skill.name,
        sourceDir: dir,
        stamp,
        copyIndex: idx,
        totalCopies: realPaths.length,
        reason: "pre-update",
        repo: skill.source.repo,
        fromVersion: skill.source.installedVersion,
      });
      snaps.push(snapRec.snapshotPath);
      execFileSync("git", ["-C", dir, "pull", "--ff-only"], { stdio: "pipe", timeout: 20000 });
    }
    return {
      skill: skill.name,
      updated: true,
      snapshotPaths: snaps,
      copiesUpdated: realPaths.length,
      filesWritten: 0,
      preservedConfigs: [],
      message: `Fast-forwarded ${realPaths.length} git repo copy(s)`,
    };
  }

  // Case 2: GitHub source (Release-first or user-chosen channel)
  if (skill.source.kind !== "github" || !skill.source.repo) {
    return {
      skill: skill.name,
      updated: false,
      snapshotPaths: [],
      copiesUpdated: 0,
      filesWritten: 0,
      preservedConfigs: [],
      message: "No GitHub source bound. Bind a GitHub repo first.",
    };
  }

  const channel: UpdateChannel = skill.source.channel ?? "stable";
  const token = getGitHubToken();
  const tree = await fetchRepoTree(skill.source.repo, channel, skill.source.branch, token);
  const subpath = (skill.source.subpath ?? "").replace(/^\/+|\/+$/g, "");
  const prefix = subpath ? `${subpath}/` : "";
  const matchedBlobs = tree.blobs.filter((b) => (prefix ? b.path.startsWith(prefix) : true));

  if (matchedBlobs.length === 0) {
    return {
      skill: skill.name,
      updated: false,
      snapshotPaths: [],
      copiesUpdated: 0,
      filesWritten: 0,
      preservedConfigs: [],
      message: `No files found in ${skill.source.repo}/${subpath}@${tree.ref}`,
    };
  }

  // Validate remote paths up front (same containment gate as installer)
  const validatedBlobs: Array<{ blob: (typeof matchedBlobs)[number]; relPath: string }> = [];
  for (const blob of matchedBlobs) {
    const rawRel = prefix ? blob.path.slice(prefix.length) : blob.path;
    if (!rawRel) continue;
    const dest = resolveContainedRemotePath(realPaths[0], rawRel);
    const relPath = path.relative(path.resolve(realPaths[0]), dest).split(path.sep).join("/");
    if (isPreservedLocalConfig(relPath)) continue;
    validatedBlobs.push({ blob, relPath });
  }
  const remoteRelSet = new Set(validatedBlobs.map((v) => v.relPath));

  if (options?.dryRun) {
    let wouldDelete = 0;
    try {
      for (const [rel] of walkSkillFiles(realPaths[0], { includeNoise: false })) {
        if (!isPreservedLocalConfig(rel) && !remoteRelSet.has(rel)) wouldDelete++;
      }
    } catch {
      wouldDelete = 0;
    }
    return {
      skill: skill.name,
      updated: false,
      snapshotPaths: [],
      copiesUpdated: realPaths.length,
      filesWritten: validatedBlobs.length,
      filesDeleted: wouldDelete,
      preservedConfigs: [],
      remoteVersion: tree.versionTag,
      message: `[DRY-RUN] Would snapshot & sync ${validatedBlobs.length} files (delete ${wouldDelete} removed) to ${realPaths.length} copy(s) from ${skill.source.repo}@${tree.versionTag ?? tree.commitSha.slice(0, 7)}. Nothing written.`,
    };
  }

  // Download blobs once into memory (concurrent, with per-file retry)
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const downloaded: Array<{ relPath: string; buf: Buffer }> = [];
  {
    let cursor = 0;
    const downloadWorker = async () => {
      while (cursor < validatedBlobs.length) {
        const { blob, relPath } = validatedBlobs[cursor++];
        const rawUrl = `https://raw.githubusercontent.com/${skill.source.repo}/${tree.commitSha}/${encodeGithubPath(blob.path)}`;
        let res: Response;
        try {
          res = await fetchWithRetry(rawUrl, { headers }, { timeoutMs: 15000 });
        } catch (err) {
          if (isTimeoutError(err)) {
            logError("updater", `download timeout for ${skill.name}`, { repo: skill.source.repo, file: blob.path });
            throw new Error(`下载超时（已自动重试）: ${blob.path}，请检查网络后重试`);
          }
          throw err;
        }
        if (!res.ok) {
          throw new Error(`Failed downloading ${blob.path}: HTTP ${res.status}`);
        }
        downloaded.push({ relPath, buf: Buffer.from(await res.arrayBuffer()) });
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, validatedBlobs.length) }, () => downloadWorker()));
  }

  // Incremental risk gate: HIGH findings or newly added production scripts require
  // explicit acknowledgement (CLI --yes / Web diff confirmation) before any write.
  {
    const { buildUpdateDiffFromMaps } = await import("./diff-preview.js");
    const localMap = new Map<string, Buffer>();
    for (const [rel, full] of walkSkillFiles(realPaths[0], { includeNoise: false })) {
      if (isPreservedLocalConfig(rel)) continue;
      try {
        localMap.set(rel, fs.readFileSync(full));
      } catch {
        // skip unreadable
      }
    }
    const remoteMap = new Map(downloaded.map((d) => [d.relPath, d.buf] as const));
    const { files, risks } = buildUpdateDiffFromMaps(localMap, remoteMap);
    const riskHigh = risks.filter((r) => r.severity === "HIGH").length;
    const newScriptRisk = risks.some((r) => r.category === "new-script-file");
    const newScriptsCount = files.filter((f) => f.status === "added" && f.isScript).length;
    if ((riskHigh > 0 || newScriptRisk) && !options?.riskAcknowledged) {
      const topRisk = risks[0];
      logWarn("updater", `risk gate blocked ${skill.name}`, {
        riskHigh,
        newScriptsCount,
        topRisk: topRisk ? { severity: topRisk.severity, category: topRisk.category, file: topRisk.file, line: topRisk.line, summary: topRisk.summary } : undefined,
        repo: skill.source.repo,
      });
      return {
        skill: skill.name,
        updated: false,
        snapshotPaths: [],
        copiesUpdated: 0,
        filesWritten: 0,
        filesDeleted: 0,
        preservedConfigs: [],
        remoteVersion: tree.versionTag,
        riskHigh,
        newScriptsCount,
        blockedByRisk: true,
        message: `[BLOCKED] 风险门禁：${skill.name} 的更新含 HIGH 风险 ${riskHigh} 项、新增脚本风险 ${newScriptRisk ? "有" : "无"}${topRisk ? `（最高：${topRisk.summary} @ ${topRisk.file}）` : ""}。请先查看 Diff（sm diff ${skill.name}），确认后再用 --yes 或在 Web Diff 弹窗勾选确认。`,
      };
    }
  }

  // Snapshot and write cleanly across ALL physical copies
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const snapshotPaths: string[] = [];
  const allPreserved = new Set<string>();
  let totalDeleted = 0;

  for (let idx = 0; idx < realPaths.length; idx++) {
    const targetDir = realPaths[idx];
    const snapRec = createSkillSnapshot(paths, {
      skill: skill.name,
      sourceDir: targetDir,
      stamp,
      copyIndex: idx,
      totalCopies: realPaths.length,
      reason: "pre-update",
      repo: skill.source.repo,
      fromVersion: skill.source.installedVersion,
      toVersion: tree.versionTag ?? tree.commitSha.slice(0, 10),
    });
    snapshotPaths.push(snapRec.snapshotPath);

    const existingFiles = walkSkillFiles(targetDir, { includeNoise: false });
    const preserved = new Map<string, Buffer>();
    for (const [rel, full] of existingFiles) {
      if (isPreservedLocalConfig(rel)) {
        preserved.set(rel, fs.readFileSync(full));
        allPreserved.add(rel);
      }
    }

    // True sync: delete upstream-removed files (preserved local configs exempt)
    for (const [rel, full] of existingFiles) {
      if (isPreservedLocalConfig(rel)) continue;
      if (remoteRelSet.has(rel)) continue;
      try {
        fs.rmSync(full, { force: true });
        totalDeleted++;
      } catch {
        // best-effort cleanup of stale files
      }
    }
    pruneEmptySubdirs(targetDir);

    for (const item of downloaded) {
      const destFile = resolveContainedRemotePath(targetDir, item.relPath);
      fs.mkdirSync(path.dirname(destFile), { recursive: true });
      fs.writeFileSync(destFile, item.buf);
    }

    for (const [rel, buf] of preserved) {
      const destFile = path.join(targetDir, rel);
      fs.mkdirSync(path.dirname(destFile), { recursive: true });
      fs.writeFileSync(destFile, buf);
    }
  }

  // Persist new baseline hash(es), tree sha, and version in user registry
  const copyHashes = computeCopyHashes(realPaths);
  const newContentHash = copyHashes[normalizePathForCompare(realPaths[0])] ?? computeSkillContentHash(realPaths[0]);
  const remoteTreeSha = tree.trees.get(subpath) ?? tree.commitSha;
  const reg = readUserRegistry(paths);
  reg.bindings[skill.name] = {
    repo: skill.source.repo,
    subpath,
    branch: skill.source.branch,
    channel,
    baseContentHash: newContentHash,
    copyHashes,
    lastTreeSha: remoteTreeSha,
    lastVersion: tree.versionTag,
    updatedAt: new Date().toISOString(),
  };
  writeUserRegistry(paths, reg);

  // Also keep .skill-lock.json in sync if tracked there
  if (fs.existsSync(paths.skillLockPath)) {
    try {
      const lock = JSON.parse(fs.readFileSync(paths.skillLockPath, "utf8")) as {
        skills?: Record<string, { skillFolderHash?: string; updatedAt?: string }>;
      };
      if (lock.skills?.[skill.name]) {
        lock.skills[skill.name].skillFolderHash = remoteTreeSha;
        lock.skills[skill.name].updatedAt = new Date().toISOString();
        writeFileAtomicSync(paths.skillLockPath, JSON.stringify(lock, null, 2) + "\n");
      }
    } catch {
      // Non-fatal
    }
  }

  const label = tree.versionTag ?? tree.commitSha.slice(0, 7);
  logInfo("updater", `updated ${skill.name}`, {
    repo: skill.source.repo,
    version: tree.versionTag,
    filesWritten: downloaded.length,
    filesDeleted: totalDeleted,
    copies: realPaths.length,
    durationMs: Date.now() - startedAt,
  });
  return {
    skill: skill.name,
    updated: true,
    snapshotPaths,
    copiesUpdated: realPaths.length,
    filesWritten: downloaded.length,
    filesDeleted: totalDeleted,
    preservedConfigs: Array.from(allPreserved),
    remoteVersion: tree.versionTag,
    message: `Updated ${skill.name} (${downloaded.length} files written, ${totalDeleted} removed, ${realPaths.length} copy/copies) to ${skill.source.repo}@${label}`,
  };
}
