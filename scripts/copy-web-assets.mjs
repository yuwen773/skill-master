import fs from "node:fs";
import path from "node:path";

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

const srcDir = path.resolve("src/server/web");
const dstDir = path.resolve("dist/server/web");
copyRecursive(srcDir, dstDir);
console.log("Copied web assets (recursive) to dist/server/web");
