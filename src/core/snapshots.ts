import fs from "node:fs";
import path from "node:path";
import type { RollbackResult, SnapshotRecord, UnifiedSkill } from "../types.js";
import { computeSkillContentHash, isPreservedLocalConfig, walkSkillFiles } from "./hash.js";
import type { RuntimePaths } from "./paths.js";
import { readUserRegistry, writeUserRegistry } from "./sources.js";

export interface SnapshotMetaFile {
  id: string;
  stamp: string;
  skill: string;
  createdAt: string;
  originalPath?: string;
  reason: "pre-update" | "pre-rollback";
  repo?: string;
  fromVersion?: string;
  toVersion?: string;
  contentHash?: string;
}

export function copyDirRecursiveSync(src: string, dst: string): number {
  let count = 0;
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      count += copyDirRecursiveSync(s, d);
    } else if (entry.isFile()) {
      fs.copyFileSync(s, d);
      count++;
    }
  }
  return count;
}

function countFilesInDir(dir: string): number {
  let count = 0;
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) count += countFilesInDir(full);
      else if (entry.isFile()) count++;
    }
  } catch {
    // ignore unreadable
  }
  return count;
}

function parseStampToIso(stamp: string): string {
  // e.g. 2026-12-14T05-22-10-123Z -> 2026-12-14T05:22:10.123Z
  const m = stamp.match(/^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})(?:-(\d{3}))?Z?$/);
  if (m) {
    return `${m[1]}T${m[2]}:${m[3]}:${m[4]}${m[5] ? `.${m[5]}` : ""}Z`;
  }
  return stamp;
}

/**
 * Creates a full directory snapshot under ~/.skill-master/snapshots/<stamp>/<snapName>
 * along with a sibling <snapName>.meta.json file (keeping the copied skill directory clean).
 */
export function createSkillSnapshot(
  paths: RuntimePaths,
  opts: {
    skill: string;
    sourceDir: string;
    stamp?: string;
    copyIndex?: number;
    totalCopies?: number;
    reason: "pre-update" | "pre-rollback";
    repo?: string;
    fromVersion?: string;
    toVersion?: string;
  }
): SnapshotRecord {
  const stamp = opts.stamp ?? new Date().toISOString().replace(/[:.]/g, "-");
  const snapName =
    opts.totalCopies && opts.totalCopies > 1 && opts.copyIndex !== undefined
      ? `${opts.skill}-copy${opts.copyIndex + 1}`
      : opts.skill;
  const snapshotPath = path.join(paths.snapshotsDir, stamp, snapName);
  const fileCount = copyDirRecursiveSync(opts.sourceDir, snapshotPath);
  const id = `${stamp}/${snapName}`;
  const createdAt = new Date().toISOString();
  const contentHash = computeSkillContentHash(opts.sourceDir);

  const meta: SnapshotMetaFile = {
    id,
    stamp,
    skill: opts.skill,
    createdAt,
    originalPath: opts.sourceDir,
    reason: opts.reason,
    repo: opts.repo,
    fromVersion: opts.fromVersion,
    toVersion: opts.toVersion,
    contentHash,
  };
  fs.writeFileSync(`${snapshotPath}.meta.json`, JSON.stringify(meta, null, 2) + "\n", "utf8");

  return {
    ...meta,
    snapshotPath,
    fileCount,
  };
}

/**
 * Lists all snapshots stored in ~/.skill-master/snapshots/ (newest first),
 * supporting both modern .meta.json snapshots and legacy directories.
 */
export function listSnapshots(paths: RuntimePaths, skillFilter?: string): SnapshotRecord[] {
  if (!fs.existsSync(paths.snapshotsDir)) return [];
  const records: SnapshotRecord[] = [];
  const filterLower = skillFilter?.trim().toLowerCase();

  let stampEntries: fs.Dirent[];
  try {
    stampEntries = fs.readdirSync(paths.snapshotsDir, { withFileTypes: true });
  } catch {
    return [];
  }

  for (const stampEntry of stampEntries) {
    if (!stampEntry.isDirectory()) continue;
    const stamp = stampEntry.name;
    const stampDir = path.join(paths.snapshotsDir, stamp);

    let children: fs.Dirent[];
    try {
      children = fs.readdirSync(stampDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const child of children) {
      if (!child.isDirectory()) continue;
      const snapName = child.name;
      const snapshotPath = path.join(stampDir, snapName);
      const metaPath = `${snapshotPath}.meta.json`;
      const id = `${stamp}/${snapName}`;

      let meta: Partial<SnapshotMetaFile> | null = null;
      if (fs.existsSync(metaPath)) {
        try {
          meta = JSON.parse(fs.readFileSync(metaPath, "utf8")) as Partial<SnapshotMetaFile>;
        } catch {
          meta = null;
        }
      }

      const inferredSkill = meta?.skill || snapName.replace(/-copy\d+$/, "");
      if (filterLower && inferredSkill.toLowerCase() !== filterLower) continue;

      let createdAt = meta?.createdAt || parseStampToIso(stamp);
      if (!meta?.createdAt) {
        try {
          createdAt = fs.statSync(snapshotPath).mtime.toISOString();
        } catch {
          // keep parsed stamp
        }
      }

      records.push({
        id,
        stamp,
        skill: inferredSkill,
        createdAt,
        snapshotPath,
        originalPath: meta?.originalPath,
        reason: meta?.reason ?? "legacy",
        repo: meta?.repo,
        fromVersion: meta?.fromVersion,
        toVersion: meta?.toVersion,
        contentHash: meta?.contentHash,
        fileCount: countFilesInDir(snapshotPath),
      });
    }
  }

  records.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  return records;
}

function removeEmptyParentDirs(startDir: string, stopAt: string): void {
  let cur = path.resolve(startDir);
  const root = path.resolve(stopAt);
  while (cur !== root && cur.toLowerCase().startsWith(root.toLowerCase() + path.sep)) {
    try {
      if (fs.readdirSync(cur).length === 0) {
        fs.rmdirSync(cur);
        cur = path.dirname(cur);
      } else {
        break;
      }
    } catch {
      break;
    }
  }
}

/**
 * Safely rolls back a skill directory from a chosen snapshot:
 * 1. Validates snapshotId stays strictly inside ~/.skill-master/snapshots/
 * 2. Takes a pre-rollback safety snapshot of the current directory first (so rollback is reversible)
 * 3. Preserves current local private configs (config/servers.json, .env*, site-patterns)
 * 4. Removes extra non-preserved files introduced after the snapshot and copies snapshot files back
 * 5. Syncs user registry baseContentHash / lastVersion so update checks stay accurate
 */
export function rollbackSkillSnapshot(
  paths: RuntimePaths,
  snapshotId: string,
  currentSkill?: UnifiedSkill
): RollbackResult {
  const normalizedId = snapshotId.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  const all = listSnapshots(paths);
  const snap = all.find((s) => s.id === normalizedId);
  if (!snap) {
    return {
      snapshotId: normalizedId,
      skill: currentSkill?.name ?? "",
      restored: false,
      filesRestored: 0,
      preservedConfigs: [],
      message: `找不到快照：${normalizedId}`,
    };
  }

  // Strict path boundary check
  const resolvedSnap = path.resolve(snap.snapshotPath);
  const resolvedRoot = path.resolve(paths.snapshotsDir);
  if (!resolvedSnap.toLowerCase().startsWith(resolvedRoot.toLowerCase() + path.sep)) {
    return {
      snapshotId: normalizedId,
      skill: snap.skill,
      restored: false,
      filesRestored: 0,
      preservedConfigs: [],
      message: "非法的快照路径。",
    };
  }

  // Resolve target directory to restore
  const targetDir =
    snap.originalPath && fs.existsSync(path.dirname(snap.originalPath))
      ? snap.originalPath
      : currentSkill?.instances.find((i) => i.realPath)?.realPath;

  if (!targetDir) {
    return {
      snapshotId: normalizedId,
      skill: snap.skill,
      restored: false,
      filesRestored: 0,
      preservedConfigs: [],
      message: `无法确定技能「${snap.skill}」的恢复目标目录。`,
    };
  }

  // 1. Take a pre-rollback safety snapshot if target exists
  let safetySnapshotId: string | undefined;
  if (fs.existsSync(targetDir)) {
    const safety = createSkillSnapshot(paths, {
      skill: snap.skill,
      sourceDir: targetDir,
      reason: "pre-rollback",
      repo: snap.repo ?? currentSkill?.source.repo,
      fromVersion: currentSkill?.source.installedVersion ?? snap.toVersion,
      toVersion: snap.fromVersion,
    });
    safetySnapshotId = safety.id;
  }

  // 2. Preserve current private local configs before replacing files
  const preserved = new Map<string, Buffer>();
  if (fs.existsSync(targetDir)) {
    for (const [rel, full] of walkSkillFiles(targetDir, { includeNoise: false })) {
      if (isPreservedLocalConfig(rel)) {
        preserved.set(rel, fs.readFileSync(full));
      }
    }
  }

  // 3. Collect snapshot file list and remove non-preserved files that didn't exist in snapshot
  const snapFiles = walkSkillFiles(snap.snapshotPath, { includeNoise: true });
  const snapRelSet = new Set(snapFiles.keys());

  if (fs.existsSync(targetDir)) {
    for (const [rel, full] of walkSkillFiles(targetDir, { includeNoise: false })) {
      if (isPreservedLocalConfig(rel)) continue;
      if (!snapRelSet.has(rel)) {
        try {
          fs.unlinkSync(full);
          removeEmptyParentDirs(path.dirname(full), targetDir);
        } catch {
          // non-fatal
        }
      }
    }
  }

  // 4. Copy snapshot files back (skipping preserved configs if current copy already has them)
  let filesRestored = 0;
  fs.mkdirSync(targetDir, { recursive: true });
  for (const [rel, full] of snapFiles) {
    if (isPreservedLocalConfig(rel) && preserved.has(rel)) continue;
    const dest = path.join(targetDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(full, dest);
    filesRestored++;
  }

  // 5. Re-apply preserved local configs
  for (const [rel, buf] of preserved) {
    const dest = path.join(targetDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, buf);
  }

  // 6. Sync registry baseline hash/version if skill has a registry entry
  const reg = readUserRegistry(paths);
  if (reg.bindings[snap.skill]) {
    reg.bindings[snap.skill].baseContentHash = computeSkillContentHash(targetDir);
    if (snap.fromVersion) {
      reg.bindings[snap.skill].lastVersion = snap.fromVersion;
    }
    reg.bindings[snap.skill].lastTreeSha = undefined;
    reg.bindings[snap.skill].updatedAt = new Date().toISOString();
    writeUserRegistry(paths, reg);
  }

  return {
    snapshotId: normalizedId,
    skill: snap.skill,
    restored: true,
    targetPath: targetDir,
    safetySnapshotId,
    filesRestored,
    preservedConfigs: Array.from(preserved.keys()),
    message: `已将「${snap.skill}」回滚至快照 ${normalizedId}（恢复 ${filesRestored} 个文件${safetySnapshotId ? `，回滚前状态已备份为 ${safetySnapshotId}` : ""}）`,
  };
}
