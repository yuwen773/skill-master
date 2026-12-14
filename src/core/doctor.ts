import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type {
  AgentId,
  CrossAgentDiff,
  DiffCategory,
  RuntimeDefect,
  SkillInstance,
} from "../types.js";
import { isNoisePath, isPreservedLocalConfig, walkSkillFiles } from "./hash.js";
import type { RuntimePaths } from "./paths.js";

const cliCache = new Map<string, boolean>();

function hasCliOnPath(bin: string): boolean {
  if (cliCache.has(bin)) return cliCache.get(bin)!;
  let found = false;
  try {
    const cmd = process.platform === "win32" ? "where.exe" : "which";
    execFileSync(cmd, [bin], { stdio: "ignore", timeout: 2500 });
    found = true;
  } catch {
    found = false;
  }
  if (!found && bin === "soffice" && process.platform === "win32") {
    found =
      fs.existsSync("C:\\Program Files\\LibreOffice\\program\\soffice.exe") ||
      fs.existsSync("C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe");
  }
  cliCache.set(bin, found);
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
  paths: RuntimePaths
): RuntimeDefect[] {
  const defects: RuntimeDefect[] = [];

  if (inst.status === "stashed") return defects;

  if (inst.isBrokenLink) {
    defects.push({
      skill: inst.name,
      agent: inst.agent,
      severity: "HIGH",
      kind: "broken-link",
      detail: `Broken link at ${inst.path} -> ${inst.linkTarget ?? "(unknown)"}`,
      suggestion: "Remove broken link or relink to valid source.",
    });
    return defects;
  }

  if (!inst.hasSkillMd || !inst.realPath) {
    defects.push({
      skill: inst.name,
      agent: inst.agent,
      severity: "HIGH",
      kind: "missing-skill-md",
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
      detail: `Link target embeds app version path: ${inst.linkTarget}`,
      suggestion: "Monitor after host app upgrades in case the versioned path breaks.",
    });
  }

  let mdText = "";
  try {
    mdText = fs.readFileSync(path.join(inst.realPath, "SKILL.md"), "utf8");
  } catch {
    return defects;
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
          detail: `SKILL.md invokes missing path "${ref}" (${hint})`,
          suggestion: `Update SKILL.md to point to the valid local script path.`,
        });
      }
    }
  }

  // Dedicated host CLI probe (strictly matched to skill's own companion binary)
  const hostRule = DEDICATED_HOST_BINARIES[inst.name];
  if (hostRule && !hasCliOnPath(hostRule.bin)) {
    defects.push({
      skill: inst.name,
      agent: inst.agent,
      severity: hostRule.severity,
      kind: "missing-host-cli",
      detail: `Required ${hostRule.label} not found in PATH`,
      suggestion:
        hostRule.severity === "HIGH"
          ? `If you uninstalled ${hostRule.bin}, disable or archive this orphan skill.`
          : `Install ${hostRule.label} if you need full functionality.`,
    });
  }

  // Single-repo skill leaked into global agent dir
  const desc = inst.frontmatter.description ?? "";
  if (/\b(?:in the [A-Z][A-Za-z0-9_-]+ .*repo|this repository only)\b/i.test(desc)) {
    defects.push({
      skill: inst.name,
      agent: inst.agent,
      severity: "MEDIUM",
      kind: "repo-specific-in-global",
      detail: `Description scopes to a single repository but is installed globally (${inst.agent}).`,
      suggestion: "Move into that project's own .claude/skills/ or disable globally.",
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
