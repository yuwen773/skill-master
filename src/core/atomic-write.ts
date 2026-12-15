import fs from "node:fs";
import path from "node:path";

/** Write via temp file + rename so a crash mid-write never leaves a torn file. */
export function writeFileAtomicSync(filePath: string, content: string | Buffer): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    fs.writeFileSync(tmp, content);
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // best-effort cleanup
    }
    throw err;
  }
}

/**
 * Best-effort backup of a corrupt JSON file before it gets replaced.
 * Skips when a backup already exists so repeated reads don't spam files.
 */
export function backupCorruptFile(filePath: string): string | undefined {
  try {
    const dir = path.dirname(filePath);
    const base = path.basename(filePath);
    const existing = fs.readdirSync(dir).filter((n) => n.startsWith(`${base}.corrupt.`));
    if (existing.length > 0) return path.join(dir, existing[0]);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const dest = `${filePath}.corrupt.${stamp}`;
    fs.copyFileSync(filePath, dest);
    return dest;
  } catch {
    return undefined;
  }
}
