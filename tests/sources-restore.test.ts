import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getRuntimePaths } from "../src/core/paths.js";
import {
  bindUserSource,
  getUserBinding,
  readUserRegistry,
  restoreUserBinding,
  unbindUserSource,
  writeUserRegistry,
} from "../src/core/sources.js";

const tmpDirs: string[] = [];

function makeTempHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sm-sources-test-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const d of tmpDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("sources exact snapshot/restore for lossless Undo", () => {
  it("restores full previous binding (branch, channel, baseContentHash, lastVersion) after rebind or unbind", () => {
    const home = makeTempHome();
    const paths = getRuntimePaths(home);

    // Seed an existing rich binding with baseline hash and release version
    const initial = bindUserSource(paths, "my-skill", "orgA/repoA", "skills/my-skill", "develop", "sha256-orig", "main");
    const reg = readUserRegistry(paths);
    reg.bindings["my-skill"].lastTreeSha = "tree-aaa";
    reg.bindings["my-skill"].lastVersion = "v1.2.3";
    writeUserRegistry(paths, reg);

    const snapBeforeRebind = getUserBinding(paths, "my-skill");
    expect(snapBeforeRebind?.repo).toBe("orgA/repoA");
    expect(snapBeforeRebind?.baseContentHash).toBe("sha256-orig");
    expect(snapBeforeRebind?.lastVersion).toBe("v1.2.3");
    expect(initial.channel).toBe("main");

    // Rebind to orgB/repoB with a different hash
    bindUserSource(paths, "my-skill", "orgB/repoB", "", undefined, "sha256-new", "stable");
    expect(getUserBinding(paths, "my-skill")?.repo).toBe("orgB/repoB");

    // Undo rebind -> restores exact original binding including baseline hash & version
    restoreUserBinding(paths, "my-skill", snapBeforeRebind);
    const restored = getUserBinding(paths, "my-skill");
    expect(restored).toEqual(snapBeforeRebind);

    // Unbind and restore
    expect(unbindUserSource(paths, "my-skill")).toBe(true);
    expect(getUserBinding(paths, "my-skill")).toBeNull();
    restoreUserBinding(paths, "my-skill", snapBeforeRebind);
    expect(getUserBinding(paths, "my-skill")).toEqual(snapBeforeRebind);

    // Restore null removes newly bound skill cleanly
    bindUserSource(paths, "brand-new", "orgC/repoC", "");
    restoreUserBinding(paths, "brand-new", null);
    expect(getUserBinding(paths, "brand-new")).toBeNull();
  });
});
