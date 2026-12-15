import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

function copyRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyRecursive(s, d);
    } else if (entry.isFile()) {
      fs.copyFileSync(s, d);
    }
  }
}

// Anchor to this script's location (repo root = parent of scripts/), never cwd,
// so `node scripts/copy-web-assets.mjs` works from any working directory.
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = path.join(repoRoot, "src/server/web");
const dstDir = path.join(repoRoot, "dist/server/web");

// Clean the target first so deleted/renamed sources don't linger as stale assets.
fs.rmSync(dstDir, { recursive: true, force: true });
copyRecursive(srcDir, dstDir);
console.log("Copied web assets (recursive) to dist/server/web");
