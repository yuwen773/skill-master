import fs from "node:fs";
import path from "node:path";

export function encodeGithubPath(filePath: string): string {
  return filePath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

/**
 * Strictly normalizes a remote relative path and rejects backslashes, absolute paths,
 * "." / ".." segments, empty segments, and any resolved path escaping rootDir.
 */
export function resolveContainedRemotePath(rootDir: string, rawRelPath: string): string {
  if (
    !rawRelPath ||
    rawRelPath.includes("\\") ||
    rawRelPath.includes("\0") ||
    rawRelPath.startsWith("/") ||
    path.isAbsolute(rawRelPath) ||
    /^[A-Za-z]:/.test(rawRelPath)
  ) {
    throw new Error(`远端文件路径不合法：${rawRelPath}`);
  }
  const segments = rawRelPath.split("/");
  if (segments.some((seg) => !seg || seg === "." || seg === "..")) {
    throw new Error(`远端文件路径不合法：${rawRelPath}`);
  }
  const normalizedRel = segments.join("/");
  const resolvedRoot = path.resolve(rootDir);
  const dest = path.resolve(resolvedRoot, normalizedRel);
  if (!dest.startsWith(resolvedRoot + path.sep)) {
    throw new Error(`远端文件路径越界：${rawRelPath}`);
  }
  return dest;
}

export function pruneEmptySubdirs(rootDir: string): void {
  const visit = (dir: string): boolean => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return true;
    }
    let hasContent = false;
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (visit(full)) hasContent = true;
        else {
          try {
            fs.rmdirSync(full);
          } catch {
            hasContent = true;
          }
        }
      } else {
        hasContent = true;
      }
    }
    return hasContent;
  };
  visit(path.resolve(rootDir));
}
