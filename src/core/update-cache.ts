import fs from "node:fs";
import type { UpdateCheckResult } from "../types.js";
import type { RuntimePaths } from "./paths.js";
import { writeFileAtomicSync } from "./atomic-write.js";

export interface UpdateCache {
  checkedAt: string;
  results: UpdateCheckResult[];
}

interface UpdateCacheFile {
  version?: number;
  checkedAt?: string;
  results?: UpdateCheckResult[];
}

export function readUpdateCache(paths: RuntimePaths): UpdateCache | null {
  try {
    if (!fs.existsSync(paths.updateCachePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(paths.updateCachePath, "utf8")) as UpdateCacheFile;
    if (!parsed || !Array.isArray(parsed.results)) return null;
    const results = parsed.results.filter((r) => Boolean(r) && typeof r.name === "string");
    if (results.length === 0) return null;
    return {
      checkedAt: typeof parsed.checkedAt === "string" && parsed.checkedAt ? parsed.checkedAt : new Date(0).toISOString(),
      results,
    };
  } catch {
    return null;
  }
}

export function writeUpdateCache(paths: RuntimePaths, cache: UpdateCache): void {
  try {
    fs.mkdirSync(paths.stateDir, { recursive: true });
    writeFileAtomicSync(
      paths.updateCachePath,
      JSON.stringify({ version: 1, checkedAt: cache.checkedAt, results: cache.results }, null, 2) + "\n"
    );
  } catch {
    // Cache is best-effort; a failed write must never fail an update check.
  }
}

export function replaceUpdateCache(
  paths: RuntimePaths,
  results: UpdateCheckResult[],
  checkedAt: string
): UpdateCache {
  const cache = { checkedAt, results };
  writeUpdateCache(paths, cache);
  return cache;
}

export function mergeUpdateCache(
  paths: RuntimePaths,
  fresh: UpdateCheckResult[],
  checkedAt?: string
): UpdateCache {
  const existing = readUpdateCache(paths);
  const byName = new Map<string, UpdateCheckResult>();
  for (const r of existing?.results ?? []) byName.set(r.name, r);
  for (const r of fresh) byName.set(r.name, r);
  const cache = {
    checkedAt: checkedAt ?? existing?.checkedAt ?? new Date().toISOString(),
    results: Array.from(byName.values()),
  };
  writeUpdateCache(paths, cache);
  return cache;
}

export function invalidateUpdateCache(paths: RuntimePaths, names?: string[]): void {
  const cache = readUpdateCache(paths);
  if (!cache) return;
  if (!names || names.length === 0) {
    writeUpdateCache(paths, { checkedAt: cache.checkedAt, results: [] });
    return;
  }
  const set = new Set(names);
  const results = cache.results.filter((r) => !set.has(r.name));
  if (results.length === cache.results.length) return;
  writeUpdateCache(paths, { checkedAt: cache.checkedAt, results });
}
