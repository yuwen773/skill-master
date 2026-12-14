import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getRuntimePaths } from "../src/core/paths.js";
import { scanWorkspace } from "../src/core/scanner.js";
import { migrateLegacyStandby, stashSkill, unstashSkill } from "../src/core/stash.js";

const tempRoots: string[] = [];

function makeTempHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skill-master-test-"));
  tempRoots.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempRoots.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("stash vault (stash / unstash & legacy migration)", () => {
  it("moves physical directories into stash and restores them losslessly", () => {
    const home = makeTempHome();
    const paths = getRuntimePaths(home);
    const skillDir = path.join(paths.agentDirs.agents, "demo-skill");
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, "SKILL.md"),
      "---\nname: demo-skill\ndescription: Demo skill\n---\nHello\n",
      "utf8"
    );

    const st = stashSkill(paths, "demo-skill");
    expect(st).toHaveLength(1);
    expect(st[0].action).toBe("stashed");
    expect(fs.existsSync(skillDir)).toBe(false);
    expect(fs.existsSync(path.join(paths.stashDir, "agents", "demo-skill", "SKILL.md"))).toBe(true);

    const reportAfterStash = scanWorkspace(paths);
    expect(reportAfterStash.summary.activeUnique).toBe(0);
    expect(reportAfterStash.summary.stashedOnlyUnique).toBe(1);

    const pop = unstashSkill(paths, "demo-skill");
    expect(pop).toHaveLength(1);
    expect(pop[0].action).toBe("unstashed");
    expect(fs.existsSync(path.join(skillDir, "SKILL.md"))).toBe(true);
  });

  it("unlinks Junctions on stash without touching source target and recreates Junction on unstash", () => {
    const home = makeTempHome();
    const paths = getRuntimePaths(home);

    const externalRepo = path.join(home, "external-repo", "my-skill");
    fs.mkdirSync(externalRepo, { recursive: true });
    fs.writeFileSync(
      path.join(externalRepo, "SKILL.md"),
      "---\nname: my-skill\ndescription: External linked skill\n---\nSource body\n",
      "utf8"
    );

    fs.mkdirSync(paths.agentDirs.claude, { recursive: true });
    const linkPath = path.join(paths.agentDirs.claude, "my-skill");
    fs.symlinkSync(externalRepo, linkPath, "junction");

    const st = stashSkill(paths, "my-skill", ["claude"]);
    expect(st[0].action).toBe("stashed");
    expect(fs.existsSync(linkPath)).toBe(false);
    // Crucial: source repo must remain completely untouched
    expect(fs.existsSync(path.join(externalRepo, "SKILL.md"))).toBe(true);

    const pop = unstashSkill(paths, "my-skill", ["claude"]);
    expect(pop[0].action).toBe("unstashed");
    expect(fs.lstatSync(linkPath).isSymbolicLink()).toBe(true);
    expect(fs.realpathSync(linkPath)).toBe(fs.realpathSync(externalRepo));
  });

  it("restores dir target before dependent cross-agent Junction even when unstashing link agent first", () => {
    const home = makeTempHome();
    const paths = getRuntimePaths(home);

    const agentsDir = path.join(paths.agentDirs.agents, "shared-skill");
    fs.mkdirSync(agentsDir, { recursive: true });
    fs.writeFileSync(path.join(agentsDir, "SKILL.md"), "---\nname: shared-skill\n---\nBody\n", "utf8");
    fs.mkdirSync(paths.agentDirs.claude, { recursive: true });
    const claudeLink = path.join(paths.agentDirs.claude, "shared-skill");
    fs.symlinkSync(agentsDir, claudeLink, "junction");

    const st = stashSkill(paths, "shared-skill");
    expect(st.filter((r) => r.action === "stashed")).toHaveLength(2);
    expect(fs.existsSync(agentsDir)).toBe(false);
    expect(fs.existsSync(claudeLink)).toBe(false);

    // Unstash ONLY claude link -> should auto-restore agents dir first so Junction succeeds
    const pop = unstashSkill(paths, "shared-skill", ["claude"]);
    expect(pop.every((r) => r.action === "unstashed")).toBe(true);
    expect(fs.existsSync(path.join(agentsDir, "SKILL.md"))).toBe(true);
    expect(fs.lstatSync(claudeLink).isSymbolicLink()).toBe(true);
  });

  it("automatically and idempotently migrates legacy standby/ and standby-manifest.json to stash/", () => {
    const home = makeTempHome();
    const paths = getRuntimePaths(home);

    const legacySkillDir = path.join(paths.legacyStandbyDir, "agents", "old-parked");
    fs.mkdirSync(legacySkillDir, { recursive: true });
    fs.writeFileSync(
      path.join(legacySkillDir, "SKILL.md"),
      "---\nname: old-parked\ndescription: Migrated skill\n---\nBody\n",
      "utf8"
    );

    const externalTarget = path.join(home, "ext", "linked-parked");
    fs.mkdirSync(externalTarget, { recursive: true });
    fs.writeFileSync(path.join(externalTarget, "SKILL.md"), "---\nname: linked-parked\n---\n", "utf8");

    fs.mkdirSync(paths.stateDir, { recursive: true });
    fs.writeFileSync(
      paths.legacyStandbyManifestPath,
      JSON.stringify(
        {
          version: 1,
          entries: [
            {
              name: "old-parked",
              agent: "agents",
              kind: "dir",
              originalPath: path.join(paths.agentDirs.agents, "old-parked"),
              standbyPath: legacySkillDir,
              disabledAt: "2026-12-14T03:00:00.000Z",
            },
            {
              name: "linked-parked",
              agent: "claude",
              kind: "link",
              originalPath: path.join(paths.agentDirs.claude, "linked-parked"),
              linkTarget: externalTarget,
              disabledAt: "2026-12-14T03:00:00.000Z",
            },
          ],
        },
        null,
        2
      ),
      "utf8"
    );

    const mig = migrateLegacyStandby(paths);
    expect(mig).toEqual({ migrated: true, movedEntries: 2 });
    expect(fs.existsSync(paths.legacyStandbyDir)).toBe(false);
    expect(fs.existsSync(paths.legacyStandbyManifestPath)).toBe(false);
    expect(fs.existsSync(path.join(paths.stashDir, "agents", "old-parked", "SKILL.md"))).toBe(true);

    // Second call is a no-op
    expect(migrateLegacyStandby(paths)).toEqual({ migrated: false, movedEntries: 0 });

    // Both migrated skills can be scanned and unstashed losslessly
    const report = scanWorkspace(paths);
    expect(report.summary.stashedOnlyUnique).toBe(2);

    const popDir = unstashSkill(paths, "old-parked");
    expect(popDir[0].action).toBe("unstashed");
    expect(fs.existsSync(path.join(paths.agentDirs.agents, "old-parked", "SKILL.md"))).toBe(true);

    const popLink = unstashSkill(paths, "linked-parked");
    expect(popLink[0].action).toBe("unstashed");
    expect(fs.lstatSync(path.join(paths.agentDirs.claude, "linked-parked")).isSymbolicLink()).toBe(true);
  });
});
