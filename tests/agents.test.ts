import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findExecutableOnPath } from "../src/core/agents.js";
import { getRuntimePaths } from "../src/core/paths.js";
import { scanWorkspace } from "../src/core/scanner.js";
import { stashSkill, unstashSkill } from "../src/core/stash.js";

const tmpRoots: string[] = [];

function makeTempHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sm-agents-test-"));
  tmpRoots.push(dir);
  return dir;
}

afterEach(() => {
  for (const d of tmpRoots.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("automatic agent provider discovery", () => {
  it("detects providers via skills-dir, home-dir, and PATH executables without false-positive gemini on Antigravity", () => {
    const home = makeTempHome();
    const fakeBin = path.join(home, "fake-bin");
    fs.mkdirSync(fakeBin, { recursive: true });

    // Create Antigravity home + skills dir (~/.gemini/antigravity should NOT trigger gemini CLI detection)
    fs.mkdirSync(path.join(home, ".gemini", "antigravity"), { recursive: true });
    fs.mkdirSync(path.join(home, ".agents", "skills", "demo-skill"), { recursive: true });
    fs.writeFileSync(
      path.join(home, ".agents", "skills", "demo-skill", "SKILL.md"),
      "---\nname: demo-skill\ndescription: Demo\n---\n# Demo\n",
      "utf8"
    );

    // Create Claude home dir only (no skills dir yet)
    fs.mkdirSync(path.join(home, ".claude"), { recursive: true });

    // Create Cursor CLI on isolated fake PATH
    const cursorBin = path.join(fakeBin, process.platform === "win32" ? "cursor.cmd" : "cursor");
    fs.writeFileSync(cursorBin, process.platform === "win32" ? "@echo off\r\n" : "#!/bin/sh\n", "utf8");
    if (process.platform !== "win32") fs.chmodSync(cursorBin, 0o755);

    const paths = getRuntimePaths(home, { probePath: true, envPath: fakeBin });
    const report = scanWorkspace(paths);

    const byId = new Map(report.agents.map((a) => [a.id, a]));

    expect(byId.get("agents")?.detected).toBe(true);
    expect(byId.get("agents")?.label).toBe("Antigravity");
    expect(byId.get("agents")?.signals).toEqual(expect.arrayContaining(["skills-dir", "home-dir"]));
    expect(byId.get("agents")?.activeCount).toBe(1);

    expect(byId.get("claude")?.detected).toBe(true);
    expect(byId.get("claude")?.signals).toContain("home-dir");
    expect(byId.get("claude")?.activeCount).toBe(0);

    expect(byId.get("cursor")?.detected).toBe(true);
    expect(byId.get("cursor")?.signals).toContain("cli-bin");
    expect(byId.get("cursor")?.cliFound).toBe("cursor");

    // Antigravity's ~/.gemini/antigravity must NOT cause false positive for Gemini CLI
    expect(byId.get("gemini")?.detected).toBe(false);
    expect(byId.get("codex")?.detected).toBe(false);
    expect(byId.get("windsurf")?.detected).toBe(false);
  });

  it("supports alternate ~/.gemini/skills path and generic label for ~/.agents without Antigravity", () => {
    const home = makeTempHome();
    fs.mkdirSync(path.join(home, ".agents", "skills"), { recursive: true });
    fs.mkdirSync(path.join(home, ".gemini", "skills", "gem-tool"), { recursive: true });
    fs.writeFileSync(
      path.join(home, ".gemini", "skills", "gem-tool", "SKILL.md"),
      "---\nname: gem-tool\ndescription: Gemini skill\n---\n# Gem\n",
      "utf8"
    );

    const paths = getRuntimePaths(home);
    const report = scanWorkspace(paths);
    const byId = new Map(report.agents.map((a) => [a.id, a]));

    expect(byId.get("agents")?.label).toBe("通用 (.agents)");
    expect(byId.get("gemini")?.detected).toBe(true);
    expect(byId.get("gemini")?.skillsDir).toBe(path.join(home, ".gemini", "skills"));
    expect(byId.get("gemini")?.activeCount).toBe(1);
    expect(report.skills.find((s) => s.name === "gem-tool")?.activeAgents).toEqual(["gemini"]);
  });

  it("loads custom agents from ~/.skill-master/config.json and supports scan + stash + unstash", () => {
    const home = makeTempHome();
    const customSkillsDir = path.join(home, "custom-ai", "skills");
    fs.mkdirSync(path.join(customSkillsDir, "my-flow"), { recursive: true });
    fs.writeFileSync(
      path.join(customSkillsDir, "my-flow", "SKILL.md"),
      "---\nname: my-flow\ndescription: Custom agent skill\n---\n# Flow\n",
      "utf8"
    );

    fs.mkdirSync(path.join(home, ".skill-master"), { recursive: true });
    fs.writeFileSync(
      path.join(home, ".skill-master", "config.json"),
      JSON.stringify({
        version: 1,
        customAgents: [
          {
            id: "my-ai",
            label: "My Custom AI",
            skillsDir: "~/custom-ai/skills",
            color: "#0d9488",
          },
        ],
      }),
      "utf8"
    );

    const paths = getRuntimePaths(home);
    const report1 = scanWorkspace(paths);
    const custom = report1.agents.find((a) => a.id === "my-ai");
    expect(custom).toBeDefined();
    expect(custom?.detected).toBe(true);
    expect(custom?.custom).toBe(true);
    expect(custom?.activeCount).toBe(1);
    expect(report1.skills.find((s) => s.name === "my-flow")?.activeAgents).toEqual(["my-ai"]);

    // Stash and restore custom agent skill cleanly
    const stashRes = stashSkill(paths, "my-flow", ["my-ai"]);
    expect(stashRes[0]?.action).toBe("stashed");
    const report2 = scanWorkspace(paths);
    expect(report2.skills.find((s) => s.name === "my-flow")?.stashedAgents).toEqual(["my-ai"]);

    const restoreRes = unstashSkill(paths, "my-flow", ["my-ai"]);
    expect(restoreRes[0]?.action).toBe("unstashed");
    const report3 = scanWorkspace(paths);
    expect(report3.skills.find((s) => s.name === "my-flow")?.activeAgents).toEqual(["my-ai"]);
  });

  it("discovers DeepSeek Harness (~/.dsh/skills) and skips its .system child", () => {
    const home = makeTempHome();
    fs.mkdirSync(path.join(home, ".dsh"), { recursive: true });
    fs.mkdirSync(path.join(home, ".dsh", "skills", "dsh-demo"), { recursive: true });
    fs.writeFileSync(
      path.join(home, ".dsh", "skills", "dsh-demo", "SKILL.md"),
      "---\nname: dsh-demo\ndescription: DSH skill\n---\n# Demo\n",
      "utf8"
    );
    fs.mkdirSync(path.join(home, ".dsh", "skills", ".system", "hidden"), { recursive: true });
    fs.writeFileSync(
      path.join(home, ".dsh", "skills", ".system", "hidden", "SKILL.md"),
      "---\nname: hidden\ndescription: Should be skipped\n---\n",
      "utf8"
    );

    const paths = getRuntimePaths(home);
    expect(paths.agentDirs.dsh).toBe(path.join(home, ".dsh", "skills"));
    const report = scanWorkspace(paths);
    const dsh = report.agents.find((a) => a.id === "dsh");

    expect(dsh?.label).toBe("DeepSeek Harness");
    expect(dsh?.detected).toBe(true);
    expect(dsh?.signals).toContain("home-dir");
    expect(dsh?.activeCount).toBe(1);
    expect(report.skills.find((s) => s.name === "dsh-demo")?.activeAgents).toEqual(["dsh"]);
    expect(report.skills.find((s) => s.name === "hidden")).toBeUndefined();
  });

  it("findExecutableOnPath returns undefined when PATH is empty or missing", () => {
    expect(findExecutableOnPath(["claude"], { envPath: "" })).toBeUndefined();
  });
});
