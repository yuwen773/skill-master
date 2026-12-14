import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getRuntimePaths } from "../src/core/paths.js";
import {
  createSkillSnapshot,
  listSnapshots,
  rollbackSkillSnapshot,
} from "../src/core/snapshots.js";
import { bindUserSource, readUserRegistry } from "../src/core/sources.js";

const tempRoots: string[] = [];

function makeTempHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sm-snap-test-"));
  tempRoots.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempRoots.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("snapshot history & safe rollback", () => {
  it("creates snapshot metadata, lists newest first, and rolls back while preserving local configs and removing new files", () => {
    const home = makeTempHome();
    const paths = getRuntimePaths(home);
    const skillDir = path.join(paths.agentDirs.agents, "web-access");
    fs.mkdirSync(path.join(skillDir, "config"), { recursive: true });
    fs.writeFileSync(path.join(skillDir, "SKILL.md"), "---\nname: web-access\nversion: 2.4.1\n---\nOld v2.4.1\n", "utf8");
    fs.writeFileSync(path.join(skillDir, "config", "servers.json"), '{"token":"old-secret"}', "utf8");

    bindUserSource(paths, "web-access", "eze-is/web-access", "", undefined, "oldhash");

    // Take pre-update snapshot
    const snap = createSkillSnapshot(paths, {
      skill: "web-access",
      sourceDir: skillDir,
      reason: "pre-update",
      repo: "eze-is/web-access",
      fromVersion: "2.4.1",
      toVersion: "v2.6.0",
    });

    // Simulate an update that changes SKILL.md, adds a broken extra file, and user updates local secret
    fs.writeFileSync(path.join(skillDir, "SKILL.md"), "---\nname: web-access\nversion: 2.6.0\n---\nBroken v2.6.0\n", "utf8");
    fs.writeFileSync(path.join(skillDir, "extra-new.js"), "console.log('added in 2.6.0');\n", "utf8");
    fs.writeFileSync(path.join(skillDir, "config", "servers.json"), '{"token":"latest-secret"}', "utf8");

    const listed = listSnapshots(paths, "web-access");
    expect(listed).toHaveLength(1);
    expect(listed[0].id).toBe(snap.id);
    expect(listed[0].fromVersion).toBe("2.4.1");
    expect(listed[0].toVersion).toBe("v2.6.0");

    // Roll back
    const res = rollbackSkillSnapshot(paths, snap.id);
    expect(res.restored).toBe(true);
    expect(res.safetySnapshotId).toBeTruthy();
    expect(res.preservedConfigs).toContain("config/servers.json");

    // Verify exact restore: old SKILL.md back, extra-new.js removed, latest local secret preserved!
    expect(fs.readFileSync(path.join(skillDir, "SKILL.md"), "utf8")).toContain("Old v2.4.1");
    expect(fs.existsSync(path.join(skillDir, "extra-new.js"))).toBe(false);
    expect(fs.readFileSync(path.join(skillDir, "config", "servers.json"), "utf8")).toBe('{"token":"latest-secret"}');

    // Registry version synced back to fromVersion and safety pre-rollback snapshot exists
    expect(readUserRegistry(paths).bindings["web-access"]?.lastVersion).toBe("2.4.1");
    const afterList = listSnapshots(paths, "web-access");
    expect(afterList.length).toBe(2);
    expect(afterList.some((s) => s.reason === "pre-rollback")).toBe(true);
  });

  it("rejects unknown or traversal snapshot IDs safely", () => {
    const home = makeTempHome();
    const paths = getRuntimePaths(home);
    const res = rollbackSkillSnapshot(paths, "../../etc/passwd");
    expect(res.restored).toBe(false);
  });
});
