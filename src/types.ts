export type BuiltInAgentId =
  | "agents"
  | "claude"
  | "codex"
  | "gemini"
  | "cursor"
  | "windsurf"
  | "opencode"
  | "copilot"
  | "openclaw"
  | "cline"
  | "roo"
  | "kiro"
  | "dsh";

export type AgentId = string;

export type AgentDetectionSignal =
  | "skills-dir"
  | "home-dir"
  | "cli-bin"
  | "custom-config";

export interface CustomAgentConfig {
  id: string;
  label: string;
  skillsDir: string;
  color?: string;
}

export interface UserConfig {
  version: 1;
  customAgents?: CustomAgentConfig[];
}

export interface DetectedAgent {
  id: AgentId;
  label: string;
  color: string;
  skillsDir: string;
  detected: boolean;
  signals: AgentDetectionSignal[];
  cliFound?: string;
  sharedUniversal?: boolean;
  custom?: boolean;
  activeCount: number;
  stashedCount: number;
}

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
  copyHashes?: Record<string, string>; // per-copy baselines keyed by normalized real path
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
  hasScripts: boolean;
  scriptFiles: string[];
  lineCount: number;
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
    | "divergent-copy"
    | "codex-ignores-safety-gate"
    | "host-extension-leak"
    | "gemini-nested-skill"
    | "utf8-bom"
    | "skill-md-casing"
    | "yaml-unquoted-colon"
    | "frontmatter-underscore-key"
    | "description-truncation"
    | "skill-body-bloated"
    | "missing-trigger-guidance";
  category?: "runtime" | "portability" | "silent-failure" | "routing";
  detail: string;
  suggestion: string;
}

export interface UnifiedSkill {
  name: string;
  description: string;
  owner: OwnerCategory;
  source: SourceInfo;
  visibility: "auto" | "slash-only";
  hasScripts: boolean;
  scriptFiles: string[];
  lineCount: number;
  activeAgents: AgentId[];
  stashedAgents: AgentId[];
  instances: SkillInstance[];
  defects: RuntimeDefect[];
  diff?: CrossAgentDiff;
  hits30d?: number;
  sessions30d?: number;
  hitsByAgent?: Partial<Record<AgentId, number>>;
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
  copyHashes?: Record<string, string>; // per-copy baselines keyed by normalized real path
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
  staleDays?: number;
  isStale?: boolean;
  localModified?: boolean;
  copiesCount?: number;
  error?: string;
}

export type RiskSeverity = "HIGH" | "MEDIUM" | "INFO";

export interface IncrementalRiskFinding {
  severity: RiskSeverity;
  category:
    | "new-script-file"
    | "shell-pipe-exec"
    | "credential-path"
    | "external-network"
    | "obfuscation"
    | "prompt-injection";
  file: string;
  line?: number;
  summary: string;
  snippet: string;
}

export interface StructuredDiffLine {
  type: "eq" | "add" | "del";
  oldNum?: number;
  newNum?: number;
  text: string;
}

/** Backend-collapsed unchanged region for very large files (content not sent). */
export interface StructuredDiffGap {
  type: "gap";
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
}

export type StructuredDiffEntry = StructuredDiffLine | StructuredDiffGap;

export interface FileDiffEntry {
  path: string;
  status: "added" | "modified" | "removed" | "unchanged";
  isScript: boolean;
  isBinary: boolean;
  addedLines: number;
  removedLines: number;
  hunks: string[];
  truncated?: boolean;
  /** Structured diff lines (with line numbers) for the split diff viewer. */
  lines?: StructuredDiffEntry[];
  /** True when `lines` omits some entries because the file is very large. */
  linesTruncated?: boolean;
  /** Number of diff entries before any structured-line cap. */
  totalLineCount?: number;
}

export interface UpdateDiffPreview {
  skill: string;
  repo: string;
  subpath: string;
  channel: UpdateChannel;
  trackUsed: "release" | "main";
  localVersion?: string;
  remoteVersion?: string;
  remoteCommitSha: string;
  remoteCommitFullSha?: string;
  remoteCommitDate?: string;
  releaseUrl?: string;
  releaseNotes?: string;
  staleDays?: number;
  localModified?: boolean;
  summary: {
    added: number;
    modified: number;
    removed: number;
    unchanged: number;
    totalAddedLines: number;
    totalRemovedLines: number;
    newScriptsCount: number;
    riskHigh: number;
    riskMedium: number;
    riskInfo: number;
  };
  files: FileDiffEntry[];
  risks: IncrementalRiskFinding[];
}

export interface SnapshotRecord {
  id: string;
  stamp: string;
  skill: string;
  createdAt: string;
  snapshotPath: string;
  originalPath?: string;
  reason: "pre-update" | "pre-rollback" | "pre-doctor-fix" | "legacy";
  repo?: string;
  fromVersion?: string;
  toVersion?: string;
  contentHash?: string;
  fileCount: number;
  copyIndex?: number;
  totalCopies?: number;
  copyLabel?: string;
}

export interface RollbackResult {
  snapshotId: string;
  skill: string;
  restored: boolean;
  targetPath?: string;
  safetySnapshotId?: string;
  filesRestored: number;
  filesRemoved?: number;
  removedFiles?: string[];
  copyLabel?: string;
  sameBatchSnapshotIds?: string[];
  preservedConfigs: string[];
  message: string;
}

export interface SkillUsageStat {
  skill: string;
  hits30d: number;
  sessions30d: number;
  hitsByAgent: Partial<Record<AgentId, number>>;
  lastSeen: string | null;
}

export interface DailyUsageBucket {
  date: string; // YYYY-MM-DD (local date)
  total: number;
  byAgent: Partial<Record<AgentId, number>>;
  topSkills: Array<{ skill: string; count: number }>;
}

export interface TelemetrySummary {
  updatedAt: string;
  windowDays: number;
  filesScanned: number;
  filesCached: number;
  durationMs: number;
  totalHits: number;
  byAgentTotal: Partial<Record<AgentId, number>>;
  daily: DailyUsageBucket[];
  bySkill: Record<string, SkillUsageStat>;
}

export interface RegistrySearchItem {
  repo: string;
  url: string;
  skillId: string;
  name: string;
  provider: "skills-sh" | "skillhub" | "github";
  installs?: number;
  stars?: number;
  description?: string;
  descriptionZh?: string;
  alreadyInstalled?: boolean;
}

export interface InstallOverlapWarning {
  existingSkill: string;
  kind: "exact-name" | "semantic-overlap";
  similarity: number;
  existingStatus: "active" | "stashed";
  reason: string;
}

export interface InstallPreviewResult {
  skillName: string;
  repo: string;
  subpath: string;
  trackUsed: "release" | "main";
  remoteVersion?: string;
  remoteCommitSha: string;
  remoteCommitFullSha?: string;
  remoteCommitDate?: string;
  releaseUrl?: string;
  description: string;
  lineCount: number;
  fileCount: number;
  hasScripts: boolean;
  scriptFiles: string[];
  overlaps: InstallOverlapWarning[];
  risks: IncrementalRiskFinding[];
  lintWarnings: string[];
  markdownPreview: string;
}

export interface InstallApplyResult {
  skillName: string;
  installed: boolean;
  repo: string;
  subpath: string;
  canonicalDir?: string;
  linkedAgents: AgentId[];
  filesWritten: number;
  remoteVersion?: string;
  message: string;
}

export interface ScanReport {
  scannedAt: string;
  telemetryUpdatedAt?: string | null;
  agents: DetectedAgent[];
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
