import fs from "node:fs";
import path from "node:path";
import type {
  DiscoveryCandidate,
  DiscoveryConfidence,
  DiscoveryProvider,
  SkillDiscoveryResult,
  UnifiedSkill,
} from "../types.js";
import { parseFrontmatter } from "./frontmatter.js";
import { normalizeGithubRepo } from "./sources.js";
import {
  detectSkillSubpathInRepo,
  getGitHubToken,
  ghHeaders,
  type SubpathDetectionResult,
} from "./updater.js";

const RESERVED_GH_OWNERS = new Set([
  "features",
  "settings",
  "topics",
  "sponsors",
  "orgs",
  "marketplace",
  "explore",
  "pricing",
  "login",
  "join",
  "about",
  "security",
  "enterprise",
  "apps",
  "collections",
  "events",
  "trending",
  "notifications",
  "issues",
  "pulls",
  "search",
  "site",
  "sponsors",
  "your-org",
  "your-username",
  "username",
  "owner",
  "user",
  "org",
  "example",
]);

const PLACEHOLDER_REPOS = new Set([
  "owner/repo",
  "user/repo",
  "username/repo",
  "org/repo",
  "example/example",
  "author/repo",
]);

export function needsSourceBinding(skill: UnifiedSkill): boolean {
  if (skill.owner === "local-dev-repo" || skill.owner === "app-bundled") {
    return false;
  }
  return !skill.source.repo;
}

/**
 * Extracts plausible GitHub "owner/repo" references from a local skill's SKILL.md,
 * README.md, and package.json (read-only, zero network).
 */
export function extractLocalGithubClues(realDir: string | null): string[] {
  if (!realDir || !fs.existsSync(realDir)) return [];
  const filesToInspect = ["SKILL.md", "README.md", "readme.md", "package.json"];
  const found = new Map<string, string>(); // lower -> canonical

  const addCandidate = (raw: string) => {
    const cleaned = raw.replace(/[)"'.,;>\]`]+$/g, "");
    const repo = normalizeGithubRepo(cleaned);
    if (!repo) return;
    const [owner, name] = repo.split("/");
    if (!owner || !name) return;
    const lower = repo.toLowerCase();
    if (RESERVED_GH_OWNERS.has(owner.toLowerCase())) return;
    if (PLACEHOLDER_REPOS.has(lower)) return;
    if (!found.has(lower)) found.set(lower, repo);
  };

  for (const rel of filesToInspect) {
    const full = path.join(realDir, rel);
    if (!fs.existsSync(full)) continue;
    try {
      const content = fs.readFileSync(full, "utf8").slice(0, 24000);
      if (rel === "package.json") {
        try {
          const pkg = JSON.parse(content) as { repository?: string | { url?: string }; homepage?: string };
          if (typeof pkg.repository === "string") addCandidate(pkg.repository);
          else if (pkg.repository?.url) addCandidate(pkg.repository.url);
          if (typeof pkg.homepage === "string") addCandidate(pkg.homepage);
        } catch {
          // ignore malformed package.json
        }
      }
      const matches = content.matchAll(
        /https?:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/gi
      );
      for (const m of matches) {
        if (m[1]) addCandidate(m[1]);
      }
    } catch {
      // ignore unreadable files
    }
  }

  return Array.from(found.values());
}

/**
 * Tokenizes English words and CJK bigrams to compute Jaccard similarity (0..1)
 * between a local SKILL.md and a remote candidate SKILL.md.
 */
export function tokenizeForSimilarity(text: string): Set<string> {
  const normalized = text
    .slice(0, 2400)
    .toLowerCase()
    .replace(/```[\s\S]*?```/g, " ");
  const tokens = new Set<string>();

  // ASCII / Latin words (length >= 2)
  for (const m of normalized.matchAll(/[a-z0-9][a-z0-9_-]{1,}/g)) {
    tokens.add(m[0]);
  }

  // CJK bigrams for Chinese/Japanese/Korean skill descriptions
  const cjkRuns = normalized.match(/[\u4e00-\u9fff]{2,}/g) ?? [];
  for (const run of cjkRuns) {
    for (let i = 0; i < run.length - 1; i++) {
      tokens.add(run.slice(i, i + 2));
    }
  }

  return tokens;
}

export function computeTextSimilarity(localText: string, remoteText: string): number {
  const a = tokenizeForSimilarity(localText);
  const b = tokenizeForSimilarity(remoteText);
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const t of a) {
    if (b.has(t)) intersection++;
  }
  const union = a.size + b.size - intersection;
  if (union === 0) return 0;
  return Math.round((intersection / union) * 100) / 100;
}

interface RawCandidateHit {
  repo: string;
  provider: DiscoveryProvider;
  skillId?: string;
  installs?: number;
  stars?: number;
  description?: string;
  descriptionZh?: string;
  reason: string;
}

export interface DiscoveryFetchOptions {
  fetchFn?: typeof fetch;
  verifyRepoFn?: (
    repo: string,
    skillName: string
  ) => Promise<{ detection: SubpathDetectionResult; remoteSkillMd?: string }>;
  timeoutMs?: number;
  verifyTopN?: number;
  githubToken?: string;
}

async function fetchJsonWithTimeout(
  url: string,
  headers: Record<string, string>,
  fetchFn: typeof fetch,
  timeoutMs: number
): Promise<unknown> {
  const res = await fetchFn(url, {
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} (${res.statusText})`);
  }
  return res.json();
}

async function querySkillsSh(
  skillName: string,
  fetchFn: typeof fetch,
  timeoutMs: number
): Promise<RawCandidateHit[]> {
  const url = `https://skills.sh/api/search?q=${encodeURIComponent(skillName)}&limit=8`;
  const data = (await fetchJsonWithTimeout(
    url,
    { "User-Agent": "skill-master/0.1.0", Accept: "application/json" },
    fetchFn,
    timeoutMs
  )) as {
    skills?: Array<{
      id?: string;
      source?: string;
      skillId?: string;
      name?: string;
      installs?: number;
    }>;
  };

  const hits: RawCandidateHit[] = [];
  for (const item of data.skills ?? []) {
    const repo = normalizeGithubRepo(item.source);
    if (!repo) continue;
    const exactId =
      item.skillId?.toLowerCase() === skillName.toLowerCase() ||
      item.name?.toLowerCase() === skillName.toLowerCase();
    const installsStr =
      typeof item.installs === "number" ? `${item.installs.toLocaleString("en-US")} 安装` : "";
    hits.push({
      repo,
      provider: "skills-sh",
      skillId: item.skillId || item.name,
      installs: typeof item.installs === "number" ? item.installs : undefined,
      reason: exactId
        ? `skills.sh 精确同名收录${installsStr ? `（${installsStr}）` : ""}`
        : `skills.sh 相关收录 ${item.skillId ?? ""}${installsStr ? `（${installsStr}）` : ""}`,
    });
  }
  return hits;
}

async function querySkillHub(
  skillName: string,
  fetchFn: typeof fetch,
  timeoutMs: number
): Promise<{ hits: RawCandidateHit[]; zhSummaries: Map<string, string> }> {
  const url = `https://api.skillhub.cn/api/skills?keyword=${encodeURIComponent(skillName)}&limit=8`;
  const data = (await fetchJsonWithTimeout(
    url,
    { "User-Agent": "skill-master/0.1.0", Accept: "application/json" },
    fetchFn,
    timeoutMs
  )) as {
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

  const hits: RawCandidateHit[] = [];
  const zhSummaries = new Map<string, string>();
  const targetLower = skillName.toLowerCase();

  for (const item of data.data?.skills ?? []) {
    const descZh = item.description_zh?.trim();
    const slugLower = (item.slug ?? "").toLowerCase();
    const nameLower = (item.name ?? "").toLowerCase();
    const isClose =
      slugLower === targetLower ||
      nameLower === targetLower ||
      slugLower.includes(targetLower);

    if (descZh && isClose && !zhSummaries.has(targetLower)) {
      zhSummaries.set(targetLower, descZh.slice(0, 180));
    }

    const repo = normalizeGithubRepo(item.upstream_url);
    if (!repo) continue;
    hits.push({
      repo,
      provider: "skillhub",
      skillId: item.slug || item.name,
      stars: typeof item.stars === "number" ? item.stars : undefined,
      description: item.description?.trim(),
      descriptionZh: descZh?.slice(0, 180),
      reason: `SkillHub 中文社区收录（upstream: ${repo}）`,
    });
  }

  return { hits, zhSummaries };
}

async function queryGitHubSearch(
  skillName: string,
  token: string | undefined,
  fetchFn: typeof fetch,
  timeoutMs: number
): Promise<RawCandidateHit[]> {
  const q = `${skillName} in:name,description`;
  const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&per_page=5`;
  const data = (await fetchJsonWithTimeout(
    url,
    ghHeaders(token),
    fetchFn,
    timeoutMs
  )) as {
    items?: Array<{
      full_name?: string;
      stargazers_count?: number;
      description?: string;
    }>;
  };

  const hits: RawCandidateHit[] = [];
  for (const item of data.items ?? []) {
    const repo = normalizeGithubRepo(item.full_name);
    if (!repo) continue;
    const stars = typeof item.stargazers_count === "number" ? item.stargazers_count : 0;
    hits.push({
      repo,
      provider: "github-search",
      stars,
      description: item.description?.trim(),
      reason: `GitHub 仓库检索命中（★ ${stars.toLocaleString("en-US")}）`,
    });
  }
  return hits;
}

async function defaultVerifyRepo(
  repo: string,
  skillName: string,
  token: string | undefined,
  fetchFn: typeof fetch,
  timeoutMs: number,
  treeCache: Map<string, Promise<any>>
): Promise<{ detection: SubpathDetectionResult; remoteSkillMd?: string }> {
  const detection = await detectSkillSubpathInRepo(repo, skillName, undefined, treeCache);
  let remoteSkillMd: string | undefined;

  if (detection.matchedSubpath !== null && detection.commitSha) {
    const mdRel = detection.matchedSubpath
      ? `${detection.matchedSubpath}/SKILL.md`
      : "SKILL.md";
    const rawUrl = `https://raw.githubusercontent.com/${repo}/${detection.commitSha}/${mdRel}`;
    try {
      const res = await fetchFn(rawUrl, {
        headers: { "User-Agent": "skill-master/0.1.0" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok) {
        remoteSkillMd = (await res.text()).slice(0, 6000);
      } else if (token) {
        // Fallback for private repositories via GitHub Contents API
        const apiUrl = `https://api.github.com/repos/${repo}/contents/${encodeURIComponent(mdRel).replace(/%2F/g, "/")}?ref=${detection.commitSha}`;
        const apiRes = await fetchFn(apiUrl, {
          headers: ghHeaders(token),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (apiRes.ok) {
          const json = (await apiRes.json()) as { content?: string; encoding?: string };
          if (json.content && json.encoding === "base64") {
            remoteSkillMd = Buffer.from(json.content, "base64").toString("utf8").slice(0, 6000);
          }
        }
      }
    } catch {
      // Non-fatal: subpath verification still succeeded
    }
  }

  return { detection, remoteSkillMd };
}

/**
 * Pure ranking & confidence classification over merged discovery candidates.
 * Strictly separates unambiguous high-confidence matches from ambiguous collisions
 * so the caller never auto-checks ambiguous candidates by default.
 */
export function rankAndClassifyCandidates(
  skillName: string,
  candidates: DiscoveryCandidate[]
): {
  status: "matched" | "ambiguous" | "not-found";
  recommended?: DiscoveryCandidate;
  sorted: DiscoveryCandidate[];
} {
  if (candidates.length === 0) {
    return { status: "not-found", sorted: [] };
  }

  const targetLower = skillName.toLowerCase();

  for (const c of candidates) {
    let score = 0;
    const exactId = c.skillId?.toLowerCase() === targetLower;
    const repoLower = c.repo.toLowerCase();
    const repoName = repoLower.split("/")[1] ?? "";

    if (c.providers.includes("local-clue")) score += 48;
    if (c.providers.includes("skills-sh")) score += exactId ? 44 : 18;
    if (c.providers.includes("skillhub")) score += exactId ? 24 : 10;
    if (c.providers.includes("github-search")) score += repoName.includes(targetLower) ? 16 : 6;

    if (typeof c.installs === "number" && c.installs > 0) {
      score += Math.min(26, Math.round(Math.log10(c.installs + 1) * 4.5));
    }
    if (typeof c.stars === "number" && c.stars > 0) {
      score += Math.min(12, Math.round(Math.log10(c.stars + 1) * 3));
    }

    if (c.subpathVerified) {
      score += 30;
    } else if (c.subpathCandidates && c.subpathCandidates.length > 0) {
      // Repo has SKILL.md files, just not an exact folder match
      score += 8;
    } else if (c.subpath === undefined) {
      // Unverified candidate (outside top-N verify budget)
      score += 0;
    } else {
      // Verified and no SKILL.md found at all -> heavily demote
      score -= 40;
    }

    if (typeof c.contentSimilarity === "number") {
      if (c.contentSimilarity >= 0.5) score += 45;
      else if (c.contentSimilarity >= 0.3) score += 28;
      else if (c.contentSimilarity >= 0.15) score += 10;
      else if (c.subpathVerified) score -= 12;
    }

    c.score = score;
  }

  const sorted = [...candidates].sort(
    (a, b) =>
      b.score - a.score ||
      (b.contentSimilarity ?? -1) - (a.contentSimilarity ?? -1) ||
      (b.installs ?? 0) - (a.installs ?? 0) ||
      a.repo.localeCompare(b.repo)
  );

  // Assign individual candidate confidence levels
  for (const c of sorted) {
    const hasStrongLocal = c.providers.includes("local-clue") && c.subpathVerified;
    const hasStrongContent = c.subpathVerified && (c.contentSimilarity ?? 0) >= 0.35;
    const hasStrongRegistry =
      c.subpathVerified &&
      c.providers.includes("skills-sh") &&
      c.skillId?.toLowerCase() === targetLower &&
      (c.installs ?? 0) >= 200 &&
      (c.contentSimilarity === undefined || c.contentSimilarity >= 0.18);

    if (hasStrongLocal || hasStrongContent || hasStrongRegistry) {
      c.confidence = "high";
    } else if (c.subpathVerified || (c.providers.includes("skills-sh") && c.skillId?.toLowerCase() === targetLower)) {
      c.confidence = "medium";
    } else {
      c.confidence = "low";
    }
  }

  const top = sorted[0];
  const runnerUp = sorted[1];

  if (!top || top.score < 20) {
    return { status: "not-found", sorted };
  }

  // Decide if top is unambiguous ("matched") vs needs user disambiguation ("ambiguous")
  const topExact = top.skillId?.toLowerCase() === targetLower;
  const runnerExact = runnerUp?.skillId?.toLowerCase() === targetLower;
  const simGap = (top.contentSimilarity ?? 0) - (runnerUp?.contentSimilarity ?? 0);
  const topIsCanonicalOverFork =
    Boolean(runnerUp) &&
    (top.installs ?? 0) >= 1000 &&
    (top.installs ?? 0) >= Math.max(1, runnerUp.installs ?? 0) * 20 &&
    simGap >= -0.1;

  const runnerIsCloseContender =
    Boolean(runnerUp) &&
    !topIsCanonicalOverFork &&
    runnerUp.subpathVerified &&
    runnerExact &&
    ((runnerUp.confidence === "high" && simGap < 0.25) ||
      (runnerUp.score >= top.score - 22 && simGap < 0.2));

  if (top.confidence === "high" && top.subpathVerified && !runnerIsCloseContender) {
    return { status: "matched", recommended: top, sorted };
  }

  // Even when topExact is true, if runnerUp is a close verified contender or confidence isn't high -> ambiguous
  if (topExact || top.subpathVerified || sorted.length > 0) {
    return { status: "ambiguous", sorted };
  }

  return { status: "not-found", sorted };
}

function readLocalSkillText(skill: UnifiedSkill): { realDir: string | null; text: string } {
  const inst = skill.instances.find((i) => i.realPath && i.hasSkillMd) ?? skill.instances.find((i) => i.realPath);
  const realDir = inst?.realPath ?? null;
  if (!realDir) return { realDir: null, text: skill.description || "" };
  const mdPath = path.join(realDir, "SKILL.md");
  try {
    if (fs.existsSync(mdPath)) {
      return { realDir, text: fs.readFileSync(mdPath, "utf8").slice(0, 6000) };
    }
  } catch {
    // fallback to description
  }
  return { realDir, text: skill.description || "" };
}

/**
 * Discovers candidate upstream GitHub repositories for a single skill.
 * Strictly READ-ONLY: never writes to ~/.skill-master/registry.json or modifies disk.
 */
export async function discoverSkillSource(
  skill: UnifiedSkill,
  options: DiscoveryFetchOptions = {},
  sharedTreeCache?: Map<string, Promise<any>>
): Promise<SkillDiscoveryResult> {
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 8000;
  const verifyTopN = options.verifyTopN ?? 3;
  const token = options.githubToken ?? getGitHubToken();
  const treeCache = sharedTreeCache ?? new Map<string, Promise<any>>();
  const warnings: string[] = [];

  if (skill.owner === "local-dev-repo" || skill.owner === "app-bundled") {
    return {
      skill: skill.name,
      currentRepo: skill.source.repo,
      status: "skipped",
      candidates: [],
      localClues: [],
      warnings: ["本地自研或软件自带技能，无需关联外部 GitHub 源"],
    };
  }

  const { realDir, text: localSkillText } = readLocalSkillText(skill);
  const localClues = extractLocalGithubClues(realDir);
  const rawHits: RawCandidateHit[] = [];

  for (const repo of localClues) {
    rawHits.push({
      repo,
      provider: "local-clue",
      skillId: skill.name,
      reason: "本地 SKILL.md / README 中直接提到该 GitHub 仓库",
    });
  }

  // Query skills.sh and skillhub.cn in parallel
  const [skillsShRes, skillHubRes] = await Promise.allSettled([
    querySkillsSh(skill.name, fetchFn, timeoutMs),
    querySkillHub(skill.name, fetchFn, timeoutMs),
  ]);

  if (skillsShRes.status === "fulfilled") {
    rawHits.push(...skillsShRes.value);
  } else {
    warnings.push(`skills.sh 查询失败：${skillsShRes.reason instanceof Error ? skillsShRes.reason.message : String(skillsShRes.reason)}`);
  }

  let zhSummary: string | undefined;
  if (skillHubRes.status === "fulfilled") {
    rawHits.push(...skillHubRes.value.hits);
    zhSummary = skillHubRes.value.zhSummaries.get(skill.name.toLowerCase());
  } else {
    warnings.push(`SkillHub 查询失败：${skillHubRes.reason instanceof Error ? skillHubRes.reason.message : String(skillHubRes.reason)}`);
  }

  // Fallback to GitHub Search API only if we have fewer than 2 exact-name candidates so far
  const exactSoFar = rawHits.filter(
    (h) => h.skillId?.toLowerCase() === skill.name.toLowerCase()
  );
  if (exactSoFar.length < 2) {
    try {
      const ghHits = await queryGitHubSearch(skill.name, token, fetchFn, timeoutMs);
      rawHits.push(...ghHits);
    } catch (err) {
      warnings.push(`GitHub 检索回退失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // Merge raw hits by lowercased owner/repo
  const merged = new Map<string, DiscoveryCandidate>();
  for (const hit of rawHits) {
    const key = hit.repo.toLowerCase();
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, {
        repo: hit.repo,
        url: `https://github.com/${hit.repo}`,
        subpathVerified: false,
        skillId: hit.skillId,
        providers: [hit.provider],
        confidence: "low",
        score: 0,
        reasons: [hit.reason],
        installs: hit.installs,
        stars: hit.stars,
        remoteDescription: hit.description,
        descriptionZh: hit.descriptionZh ?? zhSummary,
      });
    } else {
      if (!existing.providers.includes(hit.provider)) {
        existing.providers.push(hit.provider);
      }
      if (!existing.reasons.includes(hit.reason)) {
        existing.reasons.push(hit.reason);
      }
      if (hit.skillId && (!existing.skillId || hit.skillId.toLowerCase() === skill.name.toLowerCase())) {
        existing.skillId = hit.skillId;
      }
      if (typeof hit.installs === "number") {
        existing.installs = Math.max(existing.installs ?? 0, hit.installs);
      }
      if (typeof hit.stars === "number") {
        existing.stars = Math.max(existing.stars ?? 0, hit.stars);
      }
      if (!existing.remoteDescription && hit.description) {
        existing.remoteDescription = hit.description;
      }
      if (!existing.descriptionZh && hit.descriptionZh) {
        existing.descriptionZh = hit.descriptionZh;
      }
    }
  }

  // Pre-sort before verifying top-N candidates against GitHub Trees + SKILL.md content
  const preRanked = rankAndClassifyCandidates(skill.name, Array.from(merged.values())).sorted;
  const toVerify = preRanked.slice(0, verifyTopN);

  const verifyFn =
    options.verifyRepoFn ??
    ((repo: string, name: string) =>
      defaultVerifyRepo(repo, name, token, fetchFn, timeoutMs, treeCache));

  await Promise.all(
    toVerify.map(async (cand) => {
      try {
        const { detection, remoteSkillMd } = await verifyFn(cand.repo, skill.name);
        cand.subpathCandidates = detection.candidates;
        if (detection.matchedSubpath !== null) {
          cand.subpath = detection.matchedSubpath;
          cand.subpathVerified = true;
          const loc = detection.matchedSubpath
            ? `${detection.matchedSubpath}/SKILL.md`
            : "根目录 SKILL.md";
          cand.reasons.push(`已验证远端存在 ${loc}`);
        } else if (detection.reason === "ambiguous" && detection.candidates.length > 0) {
          cand.subpathVerified = false;
          cand.reasons.push(`仓库含 ${detection.candidates.length} 个技能，需人工指定子目录`);
        } else {
          cand.subpath = "";
          cand.subpathVerified = false;
          cand.reasons.push("远端仓库未检测到 SKILL.md");
        }

        if (remoteSkillMd) {
          const { frontmatter: fm } = parseFrontmatter(remoteSkillMd);
          if (fm.description) {
            cand.remoteDescription = fm.description.slice(0, 220);
          }
          if (localSkillText.trim()) {
            const sim = computeTextSimilarity(localSkillText, remoteSkillMd);
            cand.contentSimilarity = sim;
            const pct = Math.round(sim * 100);
            cand.reasons.push(`与本地 SKILL.md 内容相似度 ${pct}%`);
          }
        }
      } catch (err) {
        warnings.push(
          `验证 ${cand.repo} 失败：${err instanceof Error ? err.message : String(err)}`
        );
      }
    })
  );

  const finalRank = rankAndClassifyCandidates(skill.name, preRanked);
  const topCandidates = finalRank.sorted.slice(0, 5);

  return {
    skill: skill.name,
    currentRepo: skill.source.repo,
    status: finalRank.status,
    recommended: finalRank.recommended,
    candidates: topCandidates,
    localClues,
    warnings,
  };
}

/**
 * Batch-discovers candidate GitHub sources across multiple skills with controlled concurrency
 * and shared GitHub tree caching (read-only, never mutates registry.json).
 */
export async function discoverSkillsBatch(
  skills: UnifiedSkill[],
  options: DiscoveryFetchOptions & { concurrency?: number } = {}
): Promise<SkillDiscoveryResult[]> {
  const concurrency = Math.max(1, options.concurrency ?? 3);
  const sharedTreeCache = new Map<string, Promise<any>>();
  const results = new Array<SkillDiscoveryResult>(skills.length);
  let cursor = 0;

  async function worker() {
    while (cursor < skills.length) {
      const idx = cursor++;
      results[idx] = await discoverSkillSource(skills[idx], options, sharedTreeCache);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, skills.length) }, () => worker())
  );
  return results;
}
