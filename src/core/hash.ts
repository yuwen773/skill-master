import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { FrontmatterData } from "../types.js";
import { parseFrontmatter } from "./frontmatter.js";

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

const NOISE_DIRS = new Set([".git", "__pycache__", "node_modules"]);
const NOISE_FILES = new Set([".DS_Store", "Thumbs.db"]);
const PRESERVED_LOCAL_PATTERNS = [
  /^config\/servers\.json$/i,
  /^\.env(\..+)?$/i,
  /^references\/site-patterns\/.+\.md$/i,
];

export function isNoisePath(relPosixPath: string): boolean {
  const parts = relPosixPath.split("/");
  for (const part of parts) {
    if (NOISE_DIRS.has(part) || NOISE_FILES.has(part) || part.startsWith("._") || part.endsWith(".pyc") || part.endsWith(".pyo")) {
      return true;
    }
  }
  return false;
}

export function isPreservedLocalConfig(relPosixPath: string): boolean {
  return PRESERVED_LOCAL_PATTERNS.some((re) => re.test(relPosixPath));
}

export function walkSkillFiles(rootDir: string, options?: { includeNoise?: boolean }): Map<string, string> {
  const result = new Map<string, string>();
  if (!fs.existsSync(rootDir)) return result;

  const visit = (currentDir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      const relPosix = path.relative(rootDir, fullPath).replace(/\\/g, "/");
      if (entry.name === ".git") continue;
      if (!options?.includeNoise && isNoisePath(relPosix)) continue;
      if (entry.isDirectory()) {
        visit(fullPath);
      } else if (entry.isFile()) {
        result.set(relPosix, fullPath);
      }
    }
  };

  visit(rootDir);
  return result;
}

/**
 * Computes a deterministic SHA-256 content hash for a skill directory,
 * normalizing CRLF->LF and ignoring cache/OS noise and preserved local configs.
 */
export function computeSkillContentHash(rootDir: string): string {
  const hash = crypto.createHash("sha256");
  const files = walkSkillFiles(rootDir, { includeNoise: false });
  const sortedKeys = Array.from(files.keys()).sort();
  for (const rel of sortedKeys) {
    if (isPreservedLocalConfig(rel)) continue;
    const full = files.get(rel)!;
    hash.update(`FILE:${rel}\n`);
    try {
      const raw = fs.readFileSync(full);
      // Normalize text line endings for cross-platform consistency
      const isBinary = raw.includes(0);
      if (isBinary) {
        hash.update(raw);
      } else {
        hash.update(raw.toString("utf8").replace(/\r\n/g, "\n"), "utf8");
      }
    } catch {
      hash.update("UNREADABLE");
    }
    hash.update("\n");
  }
  return hash.digest("hex").slice(0, 16);
}

export interface PhysicalSkillFacts {
  realPath: string;
  hasSkillMd: boolean;
  mdEntry?: string;
  wrongCaseMdEntry?: string;
  skillMdBuf: Buffer | null;
  skillMdText: string;
  mtimeMs: number;
  lineCount: number;
  frontmatter: FrontmatterData;
  scriptFiles: string[];
  nestedSkillMds: string[];
  contentHash: string;
}

const NESTED_SKILL_IGNORE_RE = /^(?:references|examples|fixtures|tests?|templates)\//i;

/**
 * Single-pass physical skill directory inspection:
 * reads the directory tree and each non-noise file ONCE to produce SKILL.md
 * raw bytes, casing info, frontmatter, scripts, nested SKILL.md paths, and
 * deterministic contentHash. Pure read-only, scoped to one scan.
 */
export function inspectPhysicalSkillDir(realPath: string): PhysicalSkillFacts {
  let mdEntry: string | undefined;
  let wrongCaseMdEntry: string | undefined;
  const cleanFiles = new Map<string, string>();

  const visit = (currentDir: string, isRoot: boolean) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    if (isRoot) {
      for (const e of entries) {
        if (e.name === "SKILL.md") mdEntry = e.name;
        else if (/^skill\.md$/i.test(e.name)) {
          if (!mdEntry) mdEntry = e.name;
          if (!wrongCaseMdEntry) wrongCaseMdEntry = e.name;
        }
      }
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name === ".git") continue;
      const fullPath = path.join(currentDir, entry.name);
      const relPosix = path.relative(realPath, fullPath).replace(/\\/g, "/");
      if (isNoisePath(relPosix)) continue;
      if (entry.isDirectory()) {
        visit(fullPath, false);
      } else if (entry.isFile()) {
        cleanFiles.set(relPosix, fullPath);
      }
    }
  };

  if (fs.existsSync(realPath)) {
    visit(realPath, true);
  }

  const hash = crypto.createHash("sha256");
  const sortedKeys = Array.from(cleanFiles.keys()).sort();
  const scriptFiles: string[] = [];
  const nestedSkillMds: string[] = [];
  let skillMdBuf: Buffer | null = null;

  for (const rel of sortedKeys) {
    if (isExecutableScriptPath(rel)) {
      scriptFiles.push(rel);
    }
    if (rel.toLowerCase().endsWith("/skill.md") && !NESTED_SKILL_IGNORE_RE.test(rel)) {
      nestedSkillMds.push(rel);
    }
    if (isPreservedLocalConfig(rel)) continue;
    const full = cleanFiles.get(rel)!;
    hash.update(`FILE:${rel}\n`);
    try {
      const raw = fs.readFileSync(full);
      if (mdEntry && rel === mdEntry) {
        skillMdBuf = raw;
      }
      const isBinary = raw.includes(0);
      if (isBinary) {
        hash.update(raw);
      } else {
        hash.update(raw.toString("utf8").replace(/\r\n/g, "\n"), "utf8");
      }
    } catch {
      hash.update("UNREADABLE");
    }
    hash.update("\n");
  }

  const hasSkillMd = Boolean(mdEntry);
  let skillMdText = "";
  let mtimeMs = 0;
  let lineCount = 0;
  if (mdEntry) {
    const mdPath = path.join(realPath, mdEntry);
    try {
      if (!skillMdBuf) {
        // Fallback when SKILL.md is a symlink (skipped by entry.isFile())
        skillMdBuf = fs.readFileSync(mdPath);
      }
      skillMdText = skillMdBuf.toString("utf8");
      mtimeMs = fs.statSync(mdPath).mtimeMs;
      lineCount = skillMdText === "" ? 0 : skillMdText.replace(/\r\n/g, "\n").split("\n").length;
    } catch {
      skillMdBuf = null;
      skillMdText = "";
    }
  }

  const { frontmatter } = parseFrontmatter(skillMdText);
  return {
    realPath,
    hasSkillMd,
    mdEntry,
    wrongCaseMdEntry,
    skillMdBuf,
    skillMdText,
    mtimeMs,
    lineCount,
    frontmatter,
    scriptFiles,
    nestedSkillMds,
    contentHash: hash.digest("hex").slice(0, 16),
  };
}
