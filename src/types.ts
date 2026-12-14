export type AgentId = "agents" | "claude" | "codex" | "gemini";

export type OwnerCategory =
  | "npx-skills"
  | "skills-manager"
  | "local-dev-repo"
  | "app-bundled"
  | "git-clone"
  | "github-bound"
  | "untracked";

export type SourceKind = "github" | "git" | "local" | "unknown";
export type UpdateChannel = "stable" | "main";

export interface SourceInfo {
  kind: SourceKind;
  provider: "skill-lock" | "skills-manager-db" | "user-registry" | "git-remote" | "frontmatter" | "local-repo" | "none";
  repo?: string;           // e.g. "eze-is/web-access"
  url?: string;            // e.g. "https://github.com/eze-is/web-access"
  subpath?: string;        // e.g. "skills/code-review" or "" for repo root
  branch?: string;
  channel?: UpdateChannel; // default "stable" (Release-first with fallback to main)
  installedHash?: string;  // git tree sha or commit sha at install time
  installedVersion?: string; // e.g. "2.4.1" or "v2.6.0"
  baseContentHash?: string;// local normalized content hash at last sync/update
  installedAt?: string;
}

export interface FrontmatterData {
  name?: string;
  description?: string;
  version?: string;
  github?: string;
  source?: string;
  repository?: string;
  disableModelInvocation: boolean;
  userInvocable: boolean;
  raw: Record<string, string>;
}

export interface SkillInstance {
  name: string;
  agent: AgentId;
  path: string;
  realPath: string | null;
  status: "active" | "stashed";
  isLink: boolean;
  linkTarget?: string;
  isBrokenLink: boolean;
  hasSkillMd: boolean;
  contentHash: string;
  frontmatter: FrontmatterData;
  descriptionLength: number;
  mtimeMs: number;
}

export type DiffCategory =
  | "identical"
  | "cache-noise-only"
  | "local-config-only"
  | "host-adaptation"
  | "version-drift"
  | "defect-drift";

export interface CrossAgentDiff {
  name: string;
  pathA: string;
  agentsA: AgentId[];
  pathB: string;
  agentsB: AgentId[];
  category: DiffCategory;
  onlyInA: string[];
  onlyInB: string[];
  changedFiles: Array<{
    file: string;
    added: number;
    removed: number;
    sample: string[];
  }>;
  noiseFilesCount: number;
  summary: string;
}

export type DefectSeverity = "HIGH" | "MEDIUM" | "LOW";

export interface RuntimeDefect {
  skill: string;
  agent: AgentId;
  severity: DefectSeverity;
  kind:
    | "broken-link"
    | "missing-skill-md"
    | "missing-hardcoded-path"
    | "missing-host-cli"
    | "repo-specific-in-global"
    | "hardcoded-version-link"
    | "divergent-copy";
  detail: string;
  suggestion: string;
}

export interface UnifiedSkill {
  name: string;
  description: string;
  owner: OwnerCategory;
  source: SourceInfo;
  visibility: "auto" | "slash-only";
  activeAgents: AgentId[];
  stashedAgents: AgentId[];
  instances: SkillInstance[];
  defects: RuntimeDefect[];
  diff?: CrossAgentDiff;
  hits30d?: number;
  lastSeen?: string | null;
}

export interface StashEntry {
  name: string;
  agent: AgentId;
  kind: "dir" | "link";
  originalPath: string;
  stashPath?: string;
  linkTarget?: string;
  stashedAt: string;
}

export interface StashManifest {
  version: 1;
  entries: StashEntry[];
}

export interface UserSourceBinding {
  repo?: string;         // owner/repo (optional if user only overrode channel)
  subpath?: string;      // subfolder inside repo, "" for root
  branch?: string;
  channel?: UpdateChannel;
  baseContentHash?: string;
  lastTreeSha?: string;
  lastVersion?: string;
  updatedAt: string;
}

export interface UserRegistry {
  version: 1;
  bindings: Record<string, UserSourceBinding>;
}

export type UpdateStatus =
  | "up-to-date"
  | "update-available"
  | "local-modified"
  | "untracked"
  | "local-owned"
  | "error";

export interface UpdateCheckResult {
  name: string;
  owner: OwnerCategory;
  source: SourceInfo;
  status: UpdateStatus;
  channel: UpdateChannel;
  trackUsed?: "release" | "main" | "git";
  localVersion?: string;
  remoteVersion?: string;
  releaseUrl?: string;
  releaseNotes?: string;
  localSha?: string;
  remoteSha?: string;
  remoteCommitDate?: string;
  remoteCommitMessage?: string;
  localModified?: boolean;
  copiesCount?: number;
  error?: string;
}

export interface ScanReport {
  scannedAt: string;
  summary: {
    totalUnique: number;
    activeUnique: number;
    stashedOnlyUnique: number;
    byAgentActive: Record<AgentId, number>;
    byAgentStashed: Record<AgentId, number>;
    autoDiscoverable: number;
    slashOnly: number;
    defectsHigh: number;
    defectsMedium: number;
    defectsLow: number;
    trackedSources: number;
    untrackedSources: number;
  };
  skills: UnifiedSkill[];
  defects: RuntimeDefect[];
  diffs: CrossAgentDiff[];
}

export type DiscoveryProvider =
  | "local-clue"
  | "skills-sh"
  | "skillhub"
  | "github-search";

export type DiscoveryConfidence = "high" | "medium" | "low";

export interface DiscoveryCandidate {
  repo: string;
  url: string;
  subpath?: string;
  subpathVerified: boolean;
  subpathCandidates?: string[];
  skillId?: string;
  providers: DiscoveryProvider[];
  confidence: DiscoveryConfidence;
  score: number;
  reasons: string[];
  installs?: number;
  stars?: number;
  remoteDescription?: string;
  descriptionZh?: string;
  contentSimilarity?: number;
}

export interface SkillDiscoveryResult {
  skill: string;
  currentRepo?: string;
  status: "matched" | "ambiguous" | "not-found" | "skipped";
  recommended?: DiscoveryCandidate;
  candidates: DiscoveryCandidate[];
  localClues: string[];
  warnings: string[];
}
