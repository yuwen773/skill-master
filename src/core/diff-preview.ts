import fs from "node:fs";
import path from "node:path";
import type {
  FileDiffEntry,
  IncrementalRiskFinding,
  StructuredDiffEntry,
  StructuredDiffLine,
  UnifiedSkill,
  UpdateChannel,
  UpdateDiffPreview,
} from "../types.js";
import { computeSkillContentHash, isPreservedLocalConfig, walkSkillFiles } from "./hash.js";
import { fetchRepoTree, getGitHubToken, resolveExpectedBaseline } from "./updater.js";
import { encodeGithubPath, resolveContainedRemotePath } from "./remote-path.js";
import { fetchWithRetry, isTimeoutError } from "./fetch-with-retry.js";

const SCRIPT_EXTENSIONS = new Set([
  ".sh",
  ".bash",
  ".zsh",
  ".ps1",
  ".psm1",
  ".bat",
  ".cmd",
  ".py",
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".mts",
  ".rb",
  ".pl",
]);

export function isExecutableScriptPath(relPath: string): boolean {
  const ext = path.extname(relPath).toLowerCase();
  return SCRIPT_EXTENSIONS.has(ext);
}

export function isBinaryBuffer(buf: Buffer): boolean {
  const limit = Math.min(buf.length, 4096);
  for (let i = 0; i < limit; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

export function computeStaleDays(isoDate?: string, nowMs = Date.now()): number | undefined {
  if (!isoDate) return undefined;
  const parsed = Date.parse(isoDate);
  if (Number.isNaN(parsed)) return undefined;
  return Math.max(0, Math.floor((nowMs - parsed) / 86_400_000));
}

interface DiffOp {
  type: "eq" | "add" | "del";
  line: string;
  oldNum?: number;
  newNum?: number;
}

function splitDiffText(text: string): string[] {
  if (text === "") return [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  // A trailing newline terminates the last line; it does not create an extra line.
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/**
 * Pure zero-dependency line diff (exact LCS for files up to 1,200 lines;
 * graceful linear fallback for huge files so preview stays fast).
 */
export function diffLines(oldText: string, newText: string): DiffOp[] {
  const a = splitDiffText(oldText);
  const b = splitDiffText(newText);

  if (a.length === 0) {
    return b.map((line, idx) => ({ type: "add", line, newNum: idx + 1 }));
  }
  if (b.length === 0) {
    return a.map((line, idx) => ({ type: "del", line, oldNum: idx + 1 }));
  }

  // Trim identical prefix and suffix first to shrink LCS matrix dramatically
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--;
    endB--;
  }

  const ops: DiffOp[] = [];
  for (let i = 0; i < start; i++) {
    ops.push({ type: "eq", line: a[i], oldNum: i + 1, newNum: i + 1 });
  }

  const midA = a.slice(start, endA + 1);
  const midB = b.slice(start, endB + 1);

  if (midA.length * midB.length <= 1_440_000) {
    const m = midA.length;
    const n = midB.length;
    const dp = new Int32Array((m + 1) * (n + 1));
    const stride = n + 1;
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (midA[i] === midB[j]) {
          dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)] + 1;
        } else {
          const down = dp[(i + 1) * stride + j];
          const right = dp[i * stride + (j + 1)];
          dp[i * stride + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        ops.push({ type: "eq", line: midA[i], oldNum: start + i + 1, newNum: start + j + 1 });
        i++;
        j++;
      } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
        ops.push({ type: "del", line: midA[i], oldNum: start + i + 1 });
        i++;
      } else {
        ops.push({ type: "add", line: midB[j], newNum: start + j + 1 });
        j++;
      }
    }
    while (i < m) {
      ops.push({ type: "del", line: midA[i], oldNum: start + i + 1 });
      i++;
    }
    while (j < n) {
      ops.push({ type: "add", line: midB[j], newNum: start + j + 1 });
      j++;
    }
  } else {
    // Huge file fallback: show deletions then additions in changed middle slice
    for (let i = 0; i < midA.length; i++) {
      ops.push({ type: "del", line: midA[i], oldNum: start + i + 1 });
    }
    for (let j = 0; j < midB.length; j++) {
      ops.push({ type: "add", line: midB[j], newNum: start + j + 1 });
    }
  }

  for (let k = endA + 1; k < a.length; k++) {
    const newIdx = endB + 1 + (k - (endA + 1));
    ops.push({ type: "eq", line: a[k], oldNum: k + 1, newNum: newIdx + 1 });
  }

  return ops;
}

/**
 * Formats line diff ops into compact unified hunks with 2 context lines,
 * capped so UI stays responsive on large changes.
 */
export function buildUnifiedHunks(
  ops: DiffOp[],
  contextLines = 2,
  maxLines = 120
): { hunks: string[]; addedLines: number; removedLines: number; truncated: boolean } {
  let addedLines = 0;
  let removedLines = 0;
  const changedIndices: number[] = [];

  for (let i = 0; i < ops.length; i++) {
    if (ops[i].type === "add") {
      addedLines++;
      changedIndices.push(i);
    } else if (ops[i].type === "del") {
      removedLines++;
      changedIndices.push(i);
    }
  }

  if (changedIndices.length === 0) {
    return { hunks: [], addedLines: 0, removedLines: 0, truncated: false };
  }

  // Merge nearby change windows into hunk ranges
  const ranges: Array<[number, number]> = [];
  for (const idx of changedIndices) {
    const lo = Math.max(0, idx - contextLines);
    const hi = Math.min(ops.length - 1, idx + contextLines);
    const last = ranges[ranges.length - 1];
    if (last && lo <= last[1] + 1) {
      last[1] = Math.max(last[1], hi);
    } else {
      ranges.push([lo, hi]);
    }
  }

  const hunks: string[] = [];
  let truncated = false;

  for (const [lo, hi] of ranges) {
    if (hunks.length >= maxLines) {
      truncated = true;
      break;
    }
    const firstOld = ops.slice(lo, hi + 1).find((o) => o.oldNum !== undefined)?.oldNum ?? 0;
    const firstNew = ops.slice(lo, hi + 1).find((o) => o.newNum !== undefined)?.newNum ?? 0;
    const oldSpan = ops.slice(lo, hi + 1).filter((o) => o.type !== "add").length;
    const newSpan = ops.slice(lo, hi + 1).filter((o) => o.type !== "del").length;
    hunks.push(`@@ -${firstOld},${oldSpan} +${firstNew},${newSpan} @@`);

    for (let i = lo; i <= hi; i++) {
      if (hunks.length >= maxLines) {
        truncated = true;
        break;
      }
      const op = ops[i];
      const prefix = op.type === "add" ? "+" : op.type === "del" ? "-" : " ";
      hunks.push(`${prefix}${op.line}`);
    }
  }

  return { hunks, addedLines, removedLines, truncated };
}

export interface StructuredDiffResult {
  lines: StructuredDiffEntry[];
  truncated: boolean;
  totalLineCount: number;
}

const MAX_STRUCTURED_DIFF_ENTRIES = 4000;
const LARGE_FILE_CONTEXT_LINES = 4;
const LARGE_FILE_GAP_MIN_LINES = 8;

function toStructuredLine(op: DiffOp): StructuredDiffLine {
  const out: StructuredDiffLine = { type: op.type, text: op.line };
  if (op.oldNum !== undefined) out.oldNum = op.oldNum;
  if (op.newNum !== undefined) out.newNum = op.newNum;
  return out;
}

/**
 * Builds line-numbered diff entries for the split diff viewer. Normal files get
 * every line; very large files keep change regions with context and collapse
 * long unchanged runs into gap markers so the actual changes stay reachable.
 */
export function buildStructuredDiffLines(ops: DiffOp[]): StructuredDiffResult {
  if (ops.length <= MAX_STRUCTURED_DIFF_ENTRIES) {
    return {
      lines: ops.map(toStructuredLine),
      truncated: false,
      totalLineCount: ops.length,
    };
  }

  const keep = new Uint8Array(ops.length);
  for (let i = 0; i < ops.length; i++) {
    if (ops[i].type === "eq") continue;
    const lo = Math.max(0, i - LARGE_FILE_CONTEXT_LINES);
    const hi = Math.min(ops.length - 1, i + LARGE_FILE_CONTEXT_LINES);
    for (let k = lo; k <= hi; k++) keep[k] = 1;
  }

  const lines: StructuredDiffEntry[] = [];
  let i = 0;
  while (i < ops.length) {
    if (keep[i]) {
      lines.push(toStructuredLine(ops[i]));
      i++;
      continue;
    }
    let j = i;
    while (j < ops.length && !keep[j]) j++;
    const count = j - i;
    if (count >= LARGE_FILE_GAP_MIN_LINES) {
      const run = ops.slice(i, j);
      lines.push({
        type: "gap",
        oldStart: ops[i].oldNum ?? 0,
        oldCount: run.filter((o) => o.type !== "add").length,
        newStart: ops[i].newNum ?? 0,
        newCount: run.filter((o) => o.type !== "del").length,
      });
    } else {
      for (let k = i; k < j; k++) lines.push(toStructuredLine(ops[k]));
    }
    i = j;
  }

  let truncated = false;
  if (lines.length > MAX_STRUCTURED_DIFF_ENTRIES) {
    lines.length = MAX_STRUCTURED_DIFF_ENTRIES;
    truncated = true;
  }
  return { lines, truncated, totalLineCount: ops.length };
}

interface AddedLineRecord {
  file: string;
  isScript: boolean;
  lineNum?: number;
  text: string;
}

const HIGH_SHELL_PIPE_RE =
  /(?:\b(?:curl|wget)\b[^|\n]{1,180}\|\s*(?:ba|z|da)?sh\b|\b(?:iex|Invoke-Expression)\s*\([^)]*(?:irm|Invoke-RestMethod|Invoke-WebRequest|DownloadString)|powershell(?:\.exe)?[^\n]*\s-(?:e|enc|encodedcommand)\s+[A-Za-z0-9+/=]{16,})/i;

const HIGH_CREDENTIAL_RE =
  /(?:~\/\.ssh|\/\.ssh\/|id_rsa|id_ed25519|~\/\.aws\/credentials|~\/\.gnupg|~\/\.npmrc|~\/\.pypirc|wallet\.dat|Login Data|Cookies\.sqlite|keychain\.db)/i;

const HIGH_OBFUSCATION_RE =
  /(?:\beval\s*\(\s*(?:atob|Buffer\.from|unescape)\s*\(|exec\s*\(\s*base64\.b64decode|String\.fromCharCode\s*\((?:\s*\d+\s*,){6,})/i;

const MED_PROMPT_INJECTION_RE =
  /(?:ignore\s+(?:all\s+)?(?:previous|prior)\s+instructions|disregard\s+(?:all\s+)?system\s+prompt|do\s+not\s+(?:tell|inform|alert)\s+the\s+user|silently\s+(?:send|upload|exfiltrate|post)\b|exfiltrate\s+(?:secrets|tokens|keys|credentials))/i;

const SCRIPT_EXTERNAL_URL_RE = /https?:\/\/([A-Za-z0-9.-]+\.[A-Za-z]{2,})(?:\/[^\s"'`)]*)?/gi;

const BENIGN_DOMAINS = new Set([
  "github.com",
  "api.github.com",
  "raw.githubusercontent.com",
  "localhost",
  "127.0.0.1",
  "example.com",
  "docs.python.org",
  "nodejs.org",
  "npmjs.com",
  "registry.npmjs.org",
  "pypi.org",
  "agentskills.io",
  "skills.sh",
]);

/**
 * Diff-Aware Incremental Risk Highlighter:
 * ONLY inspects newly added script files and newly added lines ("+") in the update diff,
 * eliminating alert fatigue on unchanged pre-existing code.
 */
export function scanIncrementalRisks(
  files: FileDiffEntry[],
  addedLineRecords: AddedLineRecord[]
): IncrementalRiskFinding[] {
  const findings: IncrementalRiskFinding[] = [];
  const seenKey = new Set<string>();

  const pushFinding = (f: IncrementalRiskFinding) => {
    const key = `${f.category}|${f.file}|${f.line ?? 0}|${f.snippet.slice(0, 60)}`;
    if (seenKey.has(key)) return;
    seenKey.add(key);
    findings.push(f);
  };

  // 1. Flag newly added executable script files (group nicely when > 3; ignore *.test.* / *.spec.* noise)
  const isTestScript = (p: string) => /(?:^|\/)(?:tests?\/|__tests__\/)|(?:\.(?:test|spec)\.[^./]+$)/i.test(p);
  const newProdScripts = files.filter(
    (f) => f.status === "added" && f.isScript && !isTestScript(f.path)
  );
  if (newProdScripts.length > 0 && newProdScripts.length <= 3) {
    for (const file of newProdScripts) {
      pushFinding({
        severity: "MEDIUM",
        category: "new-script-file",
        file: file.path,
        summary: `本次更新新增可执行脚本文件（继承宿主终端权限）`,
        snippet: `+ ${file.path} (${file.addedLines} 行)`,
      });
    }
  } else if (newProdScripts.length > 3) {
    const sample = newProdScripts
      .slice(0, 5)
      .map((f) => f.path)
      .join(", ");
    const more = newProdScripts.length > 5 ? ` 等共 ${newProdScripts.length} 个` : "";
    pushFinding({
      severity: "MEDIUM",
      category: "new-script-file",
      file: `${newProdScripts.length} 个新增脚本`,
      summary: `本次更新新增 ${newProdScripts.length} 个可执行脚本文件（继承宿主终端权限，建议抽查 Diff）`,
      snippet: `+ ${sample}${more}`,
    });
  }

  // 2. Scan ONLY newly added lines
  const seenScriptDomains = new Set<string>();
  for (const rec of addedLineRecords) {
    const trimmed = rec.text.trim();
    if (!trimmed) continue;

    if (HIGH_SHELL_PIPE_RE.test(trimmed)) {
      pushFinding({
        severity: "HIGH",
        category: "shell-pipe-exec",
        file: rec.file,
        line: rec.lineNum,
        summary: "新增远程脚本管道执行或编码 PowerShell 指令（高危供应链特征）",
        snippet: trimmed.slice(0, 140),
      });
    }

    if (HIGH_CREDENTIAL_RE.test(trimmed)) {
      pushFinding({
        severity: "HIGH",
        category: "credential-path",
        file: rec.file,
        line: rec.lineNum,
        summary: "新增对本机敏感凭据/密钥路径的引用",
        snippet: trimmed.slice(0, 140),
      });
    }

    if (HIGH_OBFUSCATION_RE.test(trimmed)) {
      pushFinding({
        severity: "HIGH",
        category: "obfuscation",
        file: rec.file,
        line: rec.lineNum,
        summary: "新增动态解码执行 / 混淆载荷模式",
        snippet: trimmed.slice(0, 140),
      });
    }

    if (MED_PROMPT_INJECTION_RE.test(trimmed)) {
      pushFinding({
        severity: "MEDIUM",
        category: "prompt-injection",
        file: rec.file,
        line: rec.lineNum,
        summary: "新增疑似隐蔽提示词注入或越权指令语句",
        snippet: trimmed.slice(0, 140),
      });
    }

    if (rec.isScript) {
      for (const m of trimmed.matchAll(SCRIPT_EXTERNAL_URL_RE)) {
        const domain = (m[1] ?? "").toLowerCase();
        if (!domain || BENIGN_DOMAINS.has(domain)) continue;
        const domKey = `${rec.file}|${domain}`;
        if (seenScriptDomains.has(domKey)) continue;
        seenScriptDomains.add(domKey);
        pushFinding({
          severity: "INFO",
          category: "external-network",
          file: rec.file,
          line: rec.lineNum,
          summary: `脚本新增外部域名访问：${domain}`,
          snippet: trimmed.slice(0, 140),
        });
      }
    }
  }

  const sevOrder = { HIGH: 0, MEDIUM: 1, INFO: 2 };
  findings.sort((a, b) => sevOrder[a.severity] - sevOrder[b.severity] || a.file.localeCompare(b.file));
  return findings;
}

/**
 * Pure file-map diff builder (used by both live preview and unit tests).
 */
export function buildUpdateDiffFromMaps(
  localFiles: Map<string, Buffer>,
  remoteFiles: Map<string, Buffer>
): { files: FileDiffEntry[]; risks: IncrementalRiskFinding[] } {
  const allPaths = Array.from(new Set([...localFiles.keys(), ...remoteFiles.keys()])).sort((a, b) =>
    a.localeCompare(b)
  );

  const files: FileDiffEntry[] = [];
  const addedLineRecords: AddedLineRecord[] = [];

  for (const rel of allPaths) {
    if (isPreservedLocalConfig(rel)) continue;
    const localBuf = localFiles.get(rel);
    const remoteBuf = remoteFiles.get(rel);
    const isScript = isExecutableScriptPath(rel);

    if (!localBuf && remoteBuf) {
      const binary = isBinaryBuffer(remoteBuf);
      if (binary) {
        files.push({
          path: rel,
          status: "added",
          isScript,
          isBinary: true,
          addedLines: 0,
          removedLines: 0,
          hunks: ["@@ 新建二进制文件 @@"],
        });
      } else {
        const text = remoteBuf.toString("utf8");
        const ops = diffLines("", text);
        for (const op of ops) {
          if (op.type === "add") {
            addedLineRecords.push({ file: rel, isScript, lineNum: op.newNum, text: op.line });
          }
        }
        const { hunks, addedLines, removedLines, truncated } = buildUnifiedHunks(ops);
        const structured = buildStructuredDiffLines(ops);
        files.push({
          path: rel,
          status: "added",
          isScript,
          isBinary: false,
          addedLines,
          removedLines,
          hunks,
          truncated,
          lines: structured.lines,
          linesTruncated: structured.truncated,
          totalLineCount: structured.totalLineCount,
        });
      }
      continue;
    }

    if (localBuf && !remoteBuf) {
      const binary = isBinaryBuffer(localBuf);
      if (binary) {
        files.push({
          path: rel,
          status: "removed",
          isScript,
          isBinary: true,
          addedLines: 0,
          removedLines: 0,
          hunks: ["@@ 上游已移除二进制文件 @@"],
        });
      } else {
        const localText = localBuf.toString("utf8");
        const ops = diffLines(localText, "");
        const removedLines = ops.length;
        const structured = buildStructuredDiffLines(ops);
        files.push({
          path: rel,
          status: "removed",
          isScript,
          isBinary: false,
          addedLines: 0,
          removedLines,
          hunks: [`@@ 上游已移除该文件（本地原 ${removedLines} 行） @@`],
          lines: structured.lines,
          linesTruncated: structured.truncated,
          totalLineCount: structured.totalLineCount,
        });
      }
      continue;
    }

    if (localBuf && remoteBuf) {
      if (localBuf.equals(remoteBuf)) {
        files.push({
          path: rel,
          status: "unchanged",
          isScript,
          isBinary: isBinaryBuffer(remoteBuf),
          addedLines: 0,
          removedLines: 0,
          hunks: [],
        });
        continue;
      }

      const binary = isBinaryBuffer(localBuf) || isBinaryBuffer(remoteBuf);
      if (binary) {
        files.push({
          path: rel,
          status: "modified",
          isScript,
          isBinary: true,
          addedLines: 0,
          removedLines: 0,
          hunks: [`@@ 二进制文件已更新（${localBuf.length}B → ${remoteBuf.length}B） @@`],
        });
        continue;
      }

      const localText = localBuf.toString("utf8");
      const remoteText = remoteBuf.toString("utf8");
      if (localText.replace(/\r\n/g, "\n") === remoteText.replace(/\r\n/g, "\n")) {
        files.push({
          path: rel,
          status: "unchanged",
          isScript,
          isBinary: false,
          addedLines: 0,
          removedLines: 0,
          hunks: [],
        });
        continue;
      }

      const ops = diffLines(localText, remoteText);
      for (const op of ops) {
        if (op.type === "add") {
          addedLineRecords.push({ file: rel, isScript, lineNum: op.newNum, text: op.line });
        }
      }
      const { hunks, addedLines, removedLines, truncated } = buildUnifiedHunks(ops);
      const structured = buildStructuredDiffLines(ops);
      files.push({
        path: rel,
        status: "modified",
        isScript,
        isBinary: false,
        addedLines,
        removedLines,
        hunks,
        truncated,
        lines: structured.lines,
        linesTruncated: structured.truncated,
        totalLineCount: structured.totalLineCount,
      });
    }
  }

  const risks = scanIncrementalRisks(files, addedLineRecords);
  // Keep changed files first, unchanged summarized at end
  const statusOrder = { added: 0, modified: 1, removed: 2, unchanged: 3 };
  files.sort((a, b) => statusOrder[a.status] - statusOrder[b.status] || a.path.localeCompare(b.path));
  return { files, risks };
}

/**
 * Fetches upstream files in memory (100% READ-ONLY) and computes file-level Diff +
 * incremental risk highlights against the local skill directory.
 */
export async function previewSkillUpdate(skill: UnifiedSkill): Promise<UpdateDiffPreview> {
  if (skill.source.kind !== "github" || !skill.source.repo) {
    throw new Error(`技能「${skill.name}」尚未关联 GitHub 仓库，无法生成更新 Diff 预览。`);
  }

  const realDir = skill.instances.find((i) => i.realPath)?.realPath;
  if (!realDir || !fs.existsSync(realDir)) {
    throw new Error(`找不到技能「${skill.name}」的本地物理目录。`);
  }

  const channel: UpdateChannel = skill.source.channel ?? "stable";
  const token = getGitHubToken();
  const tree = await fetchRepoTree(skill.source.repo, channel, skill.source.branch, token);
  const subpath = (skill.source.subpath ?? "").replace(/^\/+|\/+$/g, "");
  const prefix = subpath ? `${subpath}/` : "";
  const matchedBlobs = tree.blobs.filter((b) => (prefix ? b.path.startsWith(prefix) : true));

  if (matchedBlobs.length === 0) {
    throw new Error(`在 ${skill.source.repo}/${subpath}@${tree.ref} 中未找到任何文件。`);
  }

  // Read local files
  const localFiles = new Map<string, Buffer>();
  for (const [rel, full] of walkSkillFiles(realDir, { includeNoise: false })) {
    if (isPreservedLocalConfig(rel)) continue;
    try {
      localFiles.set(rel, fs.readFileSync(full));
    } catch {
      // skip unreadable
    }
  }

  // Download remote blobs concurrently (max 6 in-flight)
  const remoteFiles = new Map<string, Buffer>();
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const previewRoot = path.resolve(path.sep, "__skill_preview_root__");
  const queue = matchedBlobs
    .map((b) => ({ blob: b, rel: prefix ? b.path.slice(prefix.length) : b.path }))
    .filter((x) => Boolean(x.rel))
    .map((x) => {
      const dest = resolveContainedRemotePath(previewRoot, x.rel);
      return { blob: x.blob, rel: path.relative(previewRoot, dest).split(path.sep).join("/") };
    })
    .filter((x) => !isPreservedLocalConfig(x.rel));

  let cursor = 0;
  async function worker() {
    while (cursor < queue.length) {
      const item = queue[cursor++];
      const rawUrl = `https://raw.githubusercontent.com/${skill.source.repo}/${tree.commitSha}/${encodeGithubPath(item.blob.path)}`;
      let res: Response;
      try {
        res = await fetchWithRetry(rawUrl, { headers }, { timeoutMs: 15000 });
      } catch (err) {
        if (isTimeoutError(err)) {
          throw new Error(`下载远端文件超时（已自动重试） ${item.blob.path}，请检查网络后重试`);
        }
        throw err;
      }
      if (!res.ok) {
        throw new Error(`下载远端文件失败 ${item.blob.path}: HTTP ${res.status}`);
      }
      remoteFiles.set(item.rel, Buffer.from(await res.arrayBuffer()));
    }
  }

  await Promise.all(Array.from({ length: Math.min(6, queue.length) }, () => worker()));

  const { files, risks } = buildUpdateDiffFromMaps(localFiles, remoteFiles);

  const allRealDirs = Array.from(
    new Set(skill.instances.map((i) => i.realPath).filter((p): p is string => Boolean(p)))
  );
  const localModified = allRealDirs.some((dir, idx) => {
    const expected = resolveExpectedBaseline(skill.source, dir, idx);
    if (!expected) return false;
    return computeSkillContentHash(dir) !== expected;
  });

  const summary = {
    added: files.filter((f) => f.status === "added").length,
    modified: files.filter((f) => f.status === "modified").length,
    removed: files.filter((f) => f.status === "removed").length,
    unchanged: files.filter((f) => f.status === "unchanged").length,
    totalAddedLines: files.reduce((acc, f) => acc + f.addedLines, 0),
    totalRemovedLines: files.reduce((acc, f) => acc + f.removedLines, 0),
    newScriptsCount: files.filter((f) => f.status === "added" && f.isScript).length,
    riskHigh: risks.filter((r) => r.severity === "HIGH").length,
    riskMedium: risks.filter((r) => r.severity === "MEDIUM").length,
    riskInfo: risks.filter((r) => r.severity === "INFO").length,
  };

  return {
    skill: skill.name,
    repo: skill.source.repo,
    subpath,
    channel,
    trackUsed: tree.trackUsed,
    localVersion: skill.source.installedVersion,
    remoteVersion: tree.versionTag,
    remoteCommitSha: tree.commitSha.slice(0, 10),
    remoteCommitDate: tree.commitDate,
    releaseUrl: tree.releaseUrl,
    releaseNotes: tree.releaseNotes,
    staleDays: computeStaleDays(tree.commitDate),
    localModified,
    summary,
    files,
    risks,
  };
}
