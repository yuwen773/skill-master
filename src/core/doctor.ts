import fs from "node:fs";
import path from "node:path";
import type {
  AgentId,
  CrossAgentDiff,
  DiffCategory,
  RuntimeDefect,
  SkillInstance,
} from "../types.js";
import { findExecutableOnPath, type PathDirIndex } from "./agents.js";
import { isNoisePath, isPreservedLocalConfig, type PhysicalSkillFacts, walkSkillFiles } from "./hash.js";
import type { RuntimePaths } from "./paths.js";
import { createSkillSnapshot } from "./snapshots.js";
import { readUserRegistry, refreshBindingBaselines, writeUserRegistry } from "./sources.js";

function hasCliOnPath(bin: string, opts?: { envPath?: string; pathIndex?: PathDirIndex }): boolean {
  let found = Boolean(findExecutableOnPath([bin], { envPath: opts?.envPath, index: opts?.pathIndex }));
  if (!found && bin === "soffice" && process.platform === "win32") {
    found =
      fs.existsSync("C:\\Program Files\\LibreOffice\\program\\soffice.exe") ||
      fs.existsSync("C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe");
  }
  return found;
}

const DEDICATED_HOST_BINARIES: Record<string, { bin: string; label: string; severity: "HIGH" | "MEDIUM" }> = {
  officecli: { bin: "officecli", label: "CLI `officecli`", severity: "HIGH" },
  "codexhost-delegation": { bin: "codexhost", label: "CLI bridge `codexhost`", severity: "HIGH" },
  "rust-anything": { bin: "rust-anything", label: "CLI `rust-anything`", severity: "HIGH" },
  graphify: { bin: "graphify", label: "CLI `graphify`", severity: "HIGH" },
  pptx: { bin: "soffice", label: "LibreOffice `soffice` (slide rendering)", severity: "MEDIUM" },
};

export function probeInstanceDefects(
  inst: SkillInstance,
  paths: RuntimePaths,
  context?: { preloaded?: PhysicalSkillFacts; pathIndex?: PathDirIndex }
): RuntimeDefect[] {
  const defects: RuntimeDefect[] = [];
  const preloaded = context?.preloaded;

  if (inst.status === "stashed") return defects;

  if (inst.isBrokenLink) {
    defects.push({
      skill: inst.name,
      agent: inst.agent,
      severity: "HIGH",
      kind: "broken-link",
      category: "runtime",
      detail: `Broken link at ${inst.path} -> ${inst.linkTarget ?? "(unknown)"}`,
      suggestion: "Remove broken link or relink to valid source.",
    });
    return defects;
  }

  // Resolve the actual SKILL.md entry case-insensitively (exact name preferred):
  // on case-sensitive filesystems a mis-cased file must be read so Doctor can
  // report BOM/YAML/casing defects instead of a bare "missing".
  let mdEntry: string | undefined;
  let wrongCase: string | undefined;
  if (preloaded) {
    mdEntry = preloaded.mdEntry;
    wrongCase = preloaded.wrongCaseMdEntry;
  } else if (inst.realPath) {
    try {
      const entries = fs.readdirSync(inst.realPath);
      mdEntry = entries.find((e) => e === "SKILL.md") ?? entries.find((e) => /^skill\.md$/i.test(e));
      wrongCase = entries.find((e) => /^skill\.md$/i.test(e) && e !== "SKILL.md");
    } catch {
      mdEntry = undefined;
    }
  }
  if (!inst.realPath || !mdEntry) {
    defects.push({
      skill: inst.name,
      agent: inst.agent,
      severity: "HIGH",
      kind: "missing-skill-md",
      category: "runtime",
      detail: `Directory ${inst.path} has no SKILL.md`,
      suggestion: "Check if this is an incomplete install or stale folder.",
    });
    return defects;
  }

  // Hardcoded versioned app path warning (e.g., Program Files\...\0.6.4.33\...)
  if (inst.isLink && inst.linkTarget && /Program Files.*\\\d+\.\d+\.\d+/i.test(inst.linkTarget)) {
    defects.push({
      skill: inst.name,
      agent: inst.agent,
      severity: "LOW",
      kind: "hardcoded-version-link",
      category: "runtime",
      detail: `Link target embeds app version path: ${inst.linkTarget}`,
      suggestion: "Monitor after host app upgrades in case the versioned path breaks.",
    });
  }

  let rawBuf: Buffer;
  let mdText = "";
  if (preloaded) {
    if (!preloaded.skillMdBuf) return defects;
    rawBuf = preloaded.skillMdBuf;
    mdText = preloaded.skillMdText;
  } else {
    const mdPath = path.join(inst.realPath, mdEntry);
    try {
      rawBuf = fs.readFileSync(mdPath);
      mdText = rawBuf.toString("utf8");
    } catch {
      return defects;
    }
  }

  // === Doctor v2: Six Silent Failures (BOM, casing, YAML colon, underscore keys) ===
  // 1. UTF-8 BOM check (breaks strict YAML parsers like Codex)
  if (rawBuf.length >= 3 && rawBuf[0] === 0xef && rawBuf[1] === 0xbb && rawBuf[2] === 0xbf) {
    defects.push({
      skill: inst.name,
      agent: inst.agent,
      severity: inst.agent === "codex" || inst.agent === "agents" ? "HIGH" : "MEDIUM",
      kind: "utf8-bom",
      category: "silent-failure",
      detail: "SKILL.md starts with a UTF-8 BOM (EF BB BF); strict YAML loaders (e.g. Codex) may silently skip this skill.",
      suggestion: "Re-save SKILL.md as UTF-8 without BOM.",
    });
  }

  // 2. Exact filename casing check on disk (Windows hides skill.md vs SKILL.md)
  if (wrongCase) {
    defects.push({
      skill: inst.name,
      agent: inst.agent,
      severity: "MEDIUM",
      kind: "skill-md-casing",
      category: "silent-failure",
      detail: `Filename on disk is "${wrongCase}" instead of uppercase "SKILL.md"; case-sensitive loaders will silently ignore it.`,
      suggestion: `Rename "${wrongCase}" to "SKILL.md".`,
    });
  }

  // 3. Unquoted colon inside single-line YAML frontmatter value (causes strict YAML parse errors)
  const fmMatch = mdText.replace(/^\uFEFF/, "").match(/^\s*---\r?\n([\s\S]*?)\r?\n---/);
  if (fmMatch) {
    const fmLines = fmMatch[1].split(/\r?\n/);
    for (const line of fmLines) {
      const m = line.match(/^([A-Za-z0-9_-]+):\s+(.+)$/);
      if (!m) continue;
      const key = m[1];
      const val = m[2].trim();
      if (
        !val ||
        val.startsWith('"') ||
        val.startsWith("'") ||
        val.startsWith("[") ||
        val.startsWith("{") ||
        ["|", ">", "|-", ">-"].includes(val)
      ) {
        continue;
      }
      if (/:\s/.test(val)) {
        defects.push({
          skill: inst.name,
          agent: inst.agent,
          severity: "MEDIUM",
          kind: "yaml-unquoted-colon",
          category: "silent-failure",
          detail: `YAML frontmatter field "${key}" contains an unquoted colon (": "), which strict YAML parsers (e.g. Codex) reject silently.`,
          suggestion: `Wrap the "${key}" value in quotes or use a YAML block scalar ("|" or ">").`,
        });
        break;
      }
    }
  }

  // 4. Underscore frontmatter keys instead of standard hyphenated keys
  const UNDERSCORE_KEY_MAP: Record<string, string> = {
    allowed_tools: "allowed-tools",
    disable_model_invocation: "disable-model-invocation",
    user_invocable: "user-invocable",
    argument_hint: "argument-hint",
  };
  for (const [badKey, goodKey] of Object.entries(UNDERSCORE_KEY_MAP)) {
    if (badKey in inst.frontmatter.raw) {
      defects.push({
        skill: inst.name,
        agent: inst.agent,
        severity: "MEDIUM",
        kind: "frontmatter-underscore-key",
        category: "silent-failure",
        detail: `Frontmatter uses "${badKey}" (underscore) instead of "${goodKey}" (hyphen); hosts silently ignore the misspelled key.`,
        suggestion: `Rename "${badKey}" to "${goodKey}" in SKILL.md frontmatter.`,
      });
    }
  }

  // === Doctor v2: Cross-Host Portability & Safety Gates ===
  // 5. Codex ignores disable-model-invocation and paths scope restrictions
  const hasPathsScope = Boolean(inst.frontmatter.raw["paths"]);
  if (inst.frontmatter.disableModelInvocation || hasPathsScope) {
    if (inst.agent === "codex") {
      defects.push({
        skill: inst.name,
        agent: inst.agent,
        severity: "HIGH",
        kind: "codex-ignores-safety-gate",
        category: "portability",
        detail: `Declares ${inst.frontmatter.disableModelInvocation ? "disable-model-invocation: true" : "paths scope"}, which Codex ignores — this skill may auto-trigger unexpectedly.`,
        suggestion: "Stash this skill from Codex or add explicit human-approval guards inside SKILL.md.",
      });
    } else if (inst.agent === "agents" && inst.hasScripts) {
      defects.push({
        skill: inst.name,
        agent: inst.agent,
        severity: "MEDIUM",
        kind: "codex-ignores-safety-gate",
        category: "portability",
        detail: "Executable skill in shared .agents/skills/ relies on disable-model-invocation/paths; note Codex also scans .agents/skills/ and ignores that guard.",
        suggestion: "Verify whether Codex should load this scripted skill, or keep it scoped only to Claude Code.",
      });
    }
  }

  // 6. Host-specific extension fields or env vars leaking into incompatible hosts
  const CLAUDE_ONLY_KEYS = ["context", "shell", "hooks", "agent", "argument-hint"];
  if (inst.agent === "codex" || inst.agent === "gemini") {
    const leaked = CLAUDE_ONLY_KEYS.filter((k) => k in inst.frontmatter.raw);
    if (leaked.length > 0) {
      defects.push({
        skill: inst.name,
        agent: inst.agent,
        severity: "MEDIUM",
        kind: "host-extension-leak",
        category: "portability",
        detail: `Uses Claude-specific frontmatter field(s) [${leaked.join(", ")}] inside ${inst.agent}, where they are unsupported or ignored.`,
        suggestion: "Remove host-specific extensions for cross-agent portability or keep this copy Claude-only.",
      });
    }
    if (/\$\{?CLAUDE_SKILL_DIR\}?/.test(mdText)) {
      defects.push({
        skill: inst.name,
        agent: inst.agent,
        severity: "MEDIUM",
        kind: "host-extension-leak",
        category: "portability",
        detail: `SKILL.md references $CLAUDE_SKILL_DIR inside ${inst.agent}, which is only populated by Claude Code.`,
        suggestion: "Use relative paths or guard $CLAUDE_SKILL_DIR with a fallback path.",
      });
    }
  }
  if ((inst.agent === "claude" || inst.agent === "gemini") && /\$AGENTS_SKILLS_ROOT|%AGENTS_SKILLS_ROOT%/.test(mdText)) {
    defects.push({
      skill: inst.name,
      agent: inst.agent,
      severity: "MEDIUM",
      kind: "host-extension-leak",
      category: "portability",
      detail: `SKILL.md references Codex-specific $AGENTS_SKILLS_ROOT inside ${inst.agent}, where scripts may fail.`,
      suggestion: "Replace $AGENTS_SKILLS_ROOT with a relative path or host-agnostic script lookup.",
    });
  }

  // 7. Gemini CLI single-level depth limit (nested SKILL.md files silently disappear)
  if (inst.agent === "gemini") {
    const nestedSkillMds = preloaded
      ? preloaded.nestedSkillMds
      : Array.from(walkSkillFiles(inst.realPath, { includeNoise: false }).keys()).filter(
          (rel) =>
            rel.toLowerCase().endsWith("/skill.md") &&
            !/^(?:references|examples|fixtures|tests?|templates)\//i.test(rel)
        );
    if (nestedSkillMds.length > 0) {
      defects.push({
        skill: inst.name,
        agent: inst.agent,
        severity: "MEDIUM",
        kind: "gemini-nested-skill",
        category: "portability",
        detail: `Contains nested SKILL.md file(s) (${nestedSkillMds.slice(0, 2).join(", ")}); Gemini CLI only scans depth 1 so nested skills silently vanish.`,
        suggestion: "Flatten nested skills directly under ~/.gemini/config/skills/<skill-name>/.",
      });
    }
  }

  // === Doctor v2: Routing Reliability & Context Budget ===
  const desc = inst.frontmatter.description ?? "";
  const whenToUse = inst.frontmatter.raw["when_to_use"] ?? "";
  const combinedTriggerLen = desc.length + whenToUse.length;
  if (combinedTriggerLen > 1536) {
    defects.push({
      skill: inst.name,
      agent: inst.agent,
      severity: "MEDIUM",
      kind: "description-truncation",
      category: "routing",
      detail: `description + when_to_use is ${combinedTriggerLen} chars (> 1,536 Claude Code truncation limit); trailing trigger cues will be silently cut off.`,
      suggestion: "Shorten frontmatter description under 1,024 chars and move detail into SKILL.md body.",
    });
  } else if (desc.length > 1024) {
    defects.push({
      skill: inst.name,
      agent: inst.agent,
      severity: "LOW",
      kind: "description-truncation",
      category: "routing",
      detail: `description is ${desc.length} chars (> 1,024 agentskills.io spec limit), increasing startup index token overhead.`,
      suggestion: "Trim frontmatter description to concise 'what + when to use' (<= 1,024 chars).",
    });
  }

  if (inst.lineCount > 500) {
    defects.push({
      skill: inst.name,
      agent: inst.agent,
      severity: "LOW",
      kind: "skill-body-bloated",
      category: "routing",
      detail: `SKILL.md has ${inst.lineCount} lines (> 500-line guideline); oversized docs dilute attention and hurt pass rate.`,
      suggestion: "Split bulky reference tables into references/ and keep SKILL.md focused (<= 500 lines).",
    });
  }

  if (!inst.frontmatter.disableModelInvocation && desc.trim().length > 0) {
    const hasTriggerCue =
      /(?:\b(?:when|whenever|use\s+(?:when|for|this|to|it)|trigger(?:ed|s)?|if\s+the\s+user|invoke|asks?\s+(?:to|for|about)|before|after|whenever)\b|当用户|触发|适用于|使用场景|何时使用|需要.{0,12}时|用于.{0,12}场景|每当|要求.{0,12}时)/i.test(
        `${desc} ${whenToUse}`
      );
    if (!hasTriggerCue) {
      defects.push({
        skill: inst.name,
        agent: inst.agent,
        severity: "LOW",
        kind: "missing-trigger-guidance",
        category: "routing",
        detail: "Auto-discoverable description explains 'what' without clear 'when to use / trigger' cues, increasing missed-trigger rate.",
        suggestion: "Add an explicit 'Use when ...' or '当用户……时触发' clause to frontmatter description.",
      });
    }
  }

  // High-precision script invocation path probe (only actual shell/python invocations)
  const seenRefs = new Set<string>();
  const scriptRegex =
    /(?:bash|sh|python3?|node|pwsh|powershell(?:\.exe)?)\s+(?:-[A-Za-z]+\s+)*([~./A-Za-z0-9_\\-]+\.(?:sh|py|js|mjs|ts|ps1))/g;
  for (const match of mdText.matchAll(scriptRegex)) {
    const ref = match[1];
    if (seenRefs.has(ref)) continue;
    seenRefs.add(ref);
    if (ref.startsWith("~/")) {
      const target = path.join(paths.homeDir, ref.slice(2));
      if (!fs.existsSync(target)) {
        const localAlt = path.join(inst.realPath, "scripts", path.basename(ref));
        const hint = fs.existsSync(localAlt)
          ? `script actually exists at ${localAlt}`
          : "script file not found";
        defects.push({
          skill: inst.name,
          agent: inst.agent,
          severity: "HIGH",
          kind: "missing-hardcoded-path",
          category: "runtime",
          detail: `SKILL.md invokes missing path "${ref}" (${hint})`,
          suggestion: `Update SKILL.md to point to the valid local script path.`,
        });
      }
    }
  }

  // Dedicated host CLI probe (strictly matched to skill's own companion binary)
  const hostRule = DEDICATED_HOST_BINARIES[inst.name];
  if (hostRule && !hasCliOnPath(hostRule.bin, { envPath: paths.envPath, pathIndex: context?.pathIndex })) {
    defects.push({
      skill: inst.name,
      agent: inst.agent,
      severity: hostRule.severity,
      kind: "missing-host-cli",
      category: "runtime",
      detail: `Required ${hostRule.label} not found in PATH`,
      suggestion:
        hostRule.severity === "HIGH"
          ? `If you uninstalled ${hostRule.bin}, stash or archive this orphan skill.`
          : `Install ${hostRule.label} if you need full functionality.`,
    });
  }

  // Single-repo skill leaked into global agent dir
  if (/\b(?:in the [A-Z][A-Za-z0-9_-]+ .*repo|this repository only)\b/i.test(desc)) {
    defects.push({
      skill: inst.name,
      agent: inst.agent,
      severity: "MEDIUM",
      kind: "repo-specific-in-global",
      category: "runtime",
      detail: `Description scopes to a single repository but is installed globally (${inst.agent}).`,
      suggestion: "Move into that project's own .claude/skills/ or stash globally.",
    });
  }

  return defects;
}

/**
 * Classifies differences between two physical copies of the same skill across agents,
 * distinguishing cache noise, preserved local config, host adaptation, and real version drift.
 */
export function classifyCrossAgentDiff(
  name: string,
  pathA: string,
  agentsA: AgentId[],
  pathB: string,
  agentsB: AgentId[]
): CrossAgentDiff {
  const allA = walkSkillFiles(pathA, { includeNoise: true });
  const allB = walkSkillFiles(pathB, { includeNoise: true });

  let noiseFilesCount = 0;
  const cleanA = new Map<string, string>();
  const cleanB = new Map<string, string>();

  for (const [rel, full] of allA) {
    if (isNoisePath(rel)) noiseFilesCount++;
    else cleanA.set(rel, full);
  }
  for (const [rel, full] of allB) {
    if (isNoisePath(rel)) noiseFilesCount++;
    else cleanB.set(rel, full);
  }

  const onlyInA = Array.from(cleanA.keys()).filter((k) => !cleanB.has(k)).sort();
  const onlyInB = Array.from(cleanB.keys()).filter((k) => !cleanA.has(k)).sort();
  const common = Array.from(cleanA.keys()).filter((k) => cleanB.has(k)).sort();

  const changedFiles: CrossAgentDiff["changedFiles"] = [];
  let onlyHostAdaptation = true;
  let onlyLocalConfig = true;

  for (const rel of common) {
    const rawA = fs.readFileSync(cleanA.get(rel)!);
    const rawB = fs.readFileSync(cleanB.get(rel)!);
    if (rawA.equals(rawB)) continue;

    const normA = rawA.toString("utf8").replace(/\r\n/g, "\n");
    const normB = rawB.toString("utf8").replace(/\r\n/g, "\n");
    if (normA === normB) continue;

    if (!isPreservedLocalConfig(rel)) {
      onlyLocalConfig = false;
    }

    const linesA = normA.split("\n");
    const linesB = normB.split("\n");
    const setA = new Set(linesA);
    const setB = new Set(linesB);
    const removedLines = linesA.filter((l) => !setB.has(l));
    const addedLines = linesB.filter((l) => !setA.has(l));

    // Check if every changed line is purely host name/path adaptation (Claude/Codex/agents)
    const normalizeHost = (s: string) =>
      s
        .replace(/~\/\.claude\/skills/gi, "~/<agent>/skills")
        .replace(/~\/\.agents\/skills/gi, "~/<agent>/skills")
        .replace(/~\/\.codex\/skills/gi, "~/<agent>/skills")
        .replace(/\b(Claude|Codex|Antigravity|Gemini)\b/gi, "<AGENT>");
    if (normalizeHost(normA) !== normalizeHost(normB)) {
      onlyHostAdaptation = false;
    }

    const sample = [
      ...removedLines.slice(0, 3).map((l) => `- ${l}`),
      ...addedLines.slice(0, 3).map((l) => `+ ${l}`),
    ];
    changedFiles.push({
      file: rel,
      added: addedLines.length,
      removed: removedLines.length,
      sample,
    });
  }

  if (onlyInA.some((f) => !isPreservedLocalConfig(f)) || onlyInB.some((f) => !isPreservedLocalConfig(f))) {
    onlyLocalConfig = false;
    onlyHostAdaptation = false;
  }

  let category: DiffCategory;
  let summary: string;

  if (onlyInA.length === 0 && onlyInB.length === 0 && changedFiles.length === 0) {
    if (noiseFilesCount > 0) {
      category = "cache-noise-only";
      summary = `0 functional diffs (${noiseFilesCount} cache/OS noise files only)`;
    } else {
      category = "identical";
      summary = "Identical physical copies (safe to dedupe with Junction)";
    }
  } else if (onlyLocalConfig) {
    category = "local-config-only";
    summary = `Only local private config differs (${changedFiles.map((f) => f.file).join(", ")}) — do NOT blindly overwrite`;
  } else if (onlyHostAdaptation && onlyInA.length === 0 && onlyInB.length === 0) {
    category = "host-adaptation";
    summary = "Only host name or skill path adaptation differs across agents";
  } else {
    category = "version-drift";
    summary = `Real content/version drift (${changedFiles.length} changed, +${onlyInB.length}/-${onlyInA.length} extra files)`;
  }

  return {
    name,
    pathA,
    agentsA,
    pathB,
    agentsB,
    category,
    onlyInA,
    onlyInB,
    changedFiles,
    noiseFilesCount,
    summary,
  };
}

/**
 * Applies strictly lossless, deterministic fixes for safe silent-failure defects:
 * - "utf8-bom": strips the 3-byte UTF-8 BOM (EF BB BF) from SKILL.md
 * - "skill-md-casing": renames mis-cased skill.md -> SKILL.md (two-step safe on Windows)
 */
export function fixSafeLintDefect(
  realPaths: string[],
  kind: "utf8-bom" | "skill-md-casing"
): { fixedCount: number; conflicts: string[]; message: string } {
  const uniqueDirs = Array.from(new Set(realPaths.filter((p) => Boolean(p) && fs.existsSync(p))));
  let fixedCount = 0;
  const conflicts: string[] = [];

  for (const dir of uniqueDirs) {
    if (kind === "utf8-bom") {
      const entries = fs.readdirSync(dir);
      const mdEntry = entries.find((e) => e === "SKILL.md") ?? entries.find((e) => /^skill\.md$/i.test(e));
      if (!mdEntry) continue;
      const mdPath = path.join(dir, mdEntry);
      const buf = fs.readFileSync(mdPath);
      if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
        fs.writeFileSync(mdPath, buf.subarray(3));
        fixedCount++;
      }
    } else if (kind === "skill-md-casing") {
      const entries = fs.readdirSync(dir);
      const wrong = entries.find((e) => /^skill\.md$/i.test(e) && e !== "SKILL.md");
      if (!wrong) continue;
      // Never overwrite an existing distinct uppercase SKILL.md on case-sensitive filesystems
      if (entries.includes("SKILL.md")) {
        conflicts.push(`${dir} 同时存在 SKILL.md 与 ${wrong}，已跳过以防覆盖原文件`);
        continue;
      }
      const oldPath = path.join(dir, wrong);
      const tmpPath = path.join(dir, `.__sm_tmp_${Date.now()}_SKILL.md`);
      const targetPath = path.join(dir, "SKILL.md");
      fs.renameSync(oldPath, tmpPath);
      fs.renameSync(tmpPath, targetPath);
      fixedCount++;
    }
  }

  return {
    fixedCount,
    conflicts,
    message:
      fixedCount > 0
        ? kind === "utf8-bom"
          ? `已无损移除 ${fixedCount} 份 SKILL.md 的 UTF-8 BOM 头`
          : `已将 ${fixedCount} 处文件名规范为大写 SKILL.md`
        : conflicts.length > 0
          ? conflicts[0]
          : "未发现需要修复的文件（可能已修复）。",
  };
}

export interface SafeFixResult {
  fixedCount: number;
  conflicts: string[];
  message: string;
  snapshotIds: string[];
  refreshedBindings: string[];
}

/**
 * Safe wrapper around fixSafeLintDefect:
 * 1. Snapshot every affected skill directory first (pre-doctor-fix, rollback-able)
 * 2. Apply the lint fix
 * 3. Recompute baseContentHash for any user binding touched, so the fix does not
 *    make the next update check falsely report "locally modified".
 */
export function fixSafeLintDefectWithSnapshot(
  paths: RuntimePaths,
  skillName: string,
  realPaths: string[],
  kind: "utf8-bom" | "skill-md-casing"
): SafeFixResult {
  const dirs = Array.from(new Set(realPaths.filter((p) => Boolean(p) && fs.existsSync(p))));
  const snapshotIds: string[] = [];
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  dirs.forEach((dir, idx) => {
    const snap = createSkillSnapshot(paths, {
      skill: skillName,
      sourceDir: dir,
      stamp,
      copyIndex: idx,
      totalCopies: dirs.length,
      reason: "pre-doctor-fix",
    });
    snapshotIds.push(snap.id);
  });

  const res = fixSafeLintDefect(dirs, kind);

  const refreshedBindings: string[] = [];
  if (res.fixedCount > 0) {
    const reg = readUserRegistry(paths);
    const binding = reg.bindings[skillName];
    if (binding) {
      const firstDir = dirs[0];
      if (firstDir) {
        refreshBindingBaselines(binding, dirs);
        binding.updatedAt = new Date().toISOString();
        writeUserRegistry(paths, reg);
        refreshedBindings.push(skillName);
      }
    }
  }

  return { ...res, snapshotIds, refreshedBindings };
}
