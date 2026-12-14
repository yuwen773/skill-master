import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getRuntimePaths } from "../src/core/paths.js";
import { scanWorkspace } from "../src/core/scanner.js";
import { disableSkill, enableSkill } from "../src/core/standby.js";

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

describe("standby drawer (disable / enable)", () => {
  it("moves physical directories into standby and restores them losslessly", () => {
    const home = makeTempHome();
    const paths = getRuntimePaths(home);
    const skillDir = path.join(paths.agentDirs.agents, "demo-skill");
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, "SKILL.md"),
      "---\nname: demo-skill\ndescription: Demo skill\n---\nHello\n",
      "utf8"
    );

    const dis = disableSkill(paths, "demo-skill");
    expect(dis).toHaveLength(1);
    expect(dis[0].action).toBe("disabled");
    expect(fs.existsSync(skillDir)).toBe(false);

    const reportAfterDisable = scanWorkspace(paths);
    expect(reportAfterDisable.summary.activeUnique).toBe(0);
    expect(reportAfterDisable.summary.standbyOnlyUnique).toBe(1);

    const en = enableSkill(paths, "demo-skill");
    expect(en).toHaveLength(1);
    expect(en[0].action).toBe("enabled");
    expect(fs.existsSync(path.join(skillDir, "SKILL.md"))).toBe(true);
  });

  it("unlinks Junctions on disable without touching source target and recreates Junction on enable", () => {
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

    const dis = disableSkill(paths, "my-skill", ["claude"]);
    expect(dis[0].action).toBe("disabled");
    expect(fs.existsSync(linkPath)).toBe(false);
    // Crucial: source repo must remain completely untouched
    expect(fs.existsSync(path.join(externalRepo, "SKILL.md"))).toBe(true);

    const en = enableSkill(paths, "my-skill", ["claude"]);
    expect(en[0].action).toBe("enabled");
    expect(fs.lstatSync(linkPath).isSymbolicLink()).toBe(true);
    expect(fs.realpathSync(linkPath)).toBe(fs.realpathSync(externalRepo));
  });

  it("restores dir target before dependent cross-agent Junction even when enabling link agent first", () => {
    const home = makeTempHome();
    const paths = getRuntimePaths(home);

    const agentsDir = path.join(paths.agentDirs.agents, "shared-skill");
    fs.mkdirSync(agentsDir, { recursive: true });
    fs.writeFileSync(path.join(agentsDir, "SKILL.md"), "---\nname: shared-skill\n---\nBody\n", "utf8");
    fs.mkdirSync(paths.agentDirs.claude, { recursive: true });
    const claudeLink = path.join(paths.agentDirs.claude, "shared-skill");
    fs.symlinkSync(agentsDir, claudeLink, "junction");

    // Disable across both agents
    const dis = disableSkill(paths, "shared-skill");
    expect(dis.filter((r) => r.action === "disabled")).toHaveLength(2);
    expect(fs.existsSync(agentsDir)).toBe(false);
    expect(fs.existsSync(claudeLink)).toBe(false);

    // Enable ONLY claude link -> should auto-restore agents dir first so Junction succeeds
    const en = enableSkill(paths, "shared-skill", ["claude"]);
    expect(en.every((r) => r.action === "enabled")).toBe(true);
    expect(fs.existsSync(path.join(agentsDir, "SKILL.md"))).toBe(true);
    expect(fs.lstatSync(claudeLink).isSymbolicLink()).toBe(true);
  });
});
