import fs from "node:fs";
import path from "node:path";

const srcDir = path.resolve("src/server/web");
const dstDir = path.resolve("dist/server/web");
fs.mkdirSync(dstDir, { recursive: true });
for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
  if (entry.isFile()) {
    fs.copyFileSync(path.join(srcDir, entry.name), path.join(dstDir, entry.name));
  }
}
console.log("Copied web assets to dist/server/web");
