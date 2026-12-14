import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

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
