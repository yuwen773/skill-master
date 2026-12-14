import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fixSafeLintDefect } from "../src/core/doctor.js";
import { getRuntimePaths } from "../src/core/paths.js";
import { scanWorkspace } from "../src/core/scanner.js";

const tempRoots: string[] = [];

function makeTempHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sm-doc2-"));
  tempRoots.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempRoots.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Doctor v2 cross-host portability, silent-failure lint, and capability badges", () => {
  it("flags Codex ignoring disable-model-invocation as HIGH and Claude-only extension leak as MEDIUM", () => {
    const home = makeTempHome();
    const paths = getRuntimePaths(home);
    const dir = path.join(paths.agentDirs.codex, "prod-deploy");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "SKILL.md"),
      [
        "---",
        "name: prod-deploy",
        "description: Deploy production servers when user runs /prod-deploy",
        "disable-model-invocation: true",
        "context: fork",
        "---",
        "Run script in ${CLAUDE_SKILL_DIR}/deploy.sh",
      ].join("\n"),
      "utf8"
    );

    const report = scanWorkspace(paths);
    const kinds = report.defects.map((d) => d.kind);
    expect(kinds).toContain("codex-ignores-safety-gate");
    expect(report.defects.find((d) => d.kind === "codex-ignores-safety-gate")?.severity).toBe("HIGH");
    expect(kinds.filter((k) => k === "host-extension-leak").length).toBeGreaterThanOrEqual(2);
  });

  it("detects UTF-8 BOM, wrong skill.md casing, unquoted YAML colon, and underscore keys", () => {
    const home = makeTempHome();
    const paths = getRuntimePaths(home);

    // Skill A: UTF-8 BOM + unquoted colon + underscore key in codex
    const dirA = path.join(paths.agentDirs.codex, "bom-skill");
    fs.mkdirSync(dirA, { recursive: true });
    const bomBuf = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(
        [
          "---",
          "name: bom-skill",
          "description: Helper tool: fails on strict YAML when user invokes it",
          "allowed_tools: Bash",
          "---",
          "Body",
        ].join("\n"),
        "utf8"
      ),
    ]);
    fs.writeFileSync(path.join(dirA, "SKILL.md"), bomBuf);

    // Skill B: lowercase skill.md filename
    const dirB = path.join(paths.agentDirs.claude, "case-skill");
    fs.mkdirSync(dirB, { recursive: true });
    fs.writeFileSync(
      path.join(dirB, "skill.md"),
      "---\nname: case-skill\ndescription: Use when testing casing\n---\nBody\n",
      "utf8"
    );

    const report = scanWorkspace(paths);
    const aKinds = report.defects.filter((d) => d.skill === "bom-skill").map((d) => d.kind);
    expect(aKinds).toContain("utf8-bom");
    expect(aKinds).toContain("yaml-unquoted-colon");
    expect(aKinds).toContain("frontmatter-underscore-key");

    const bKinds = report.defects.filter((d) => d.skill === "case-skill").map((d) => d.kind);
    expect(bKinds).toContain("skill-md-casing");

    // Verify lossless deterministic fixers clear both issues
    expect(fixSafeLintDefect([dirA], "utf8-bom").fixedCount).toBe(1);
    expect(fixSafeLintDefect([dirB], "skill-md-casing").fixedCount).toBe(1);
    const afterFix = scanWorkspace(paths);
    expect(afterFix.defects.some((d) => d.skill === "bom-skill" && d.kind === "utf8-bom")).toBe(false);
    expect(afterFix.defects.some((d) => d.skill === "case-skill" && d.kind === "skill-md-casing")).toBe(false);
  });

  it("detects Gemini nested SKILL.md, description truncation (>1536), bloated body (>500 lines), and missing trigger cue", () => {
    const home = makeTempHome();
    const paths = getRuntimePaths(home);
    const dir = path.join(paths.agentDirs.gemini, "mega-skill");
    fs.mkdirSync(path.join(dir, "sub-skill"), { recursive: true });
    fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });

    const longDesc = "Provides comprehensive utilities for data formatting. ".repeat(35); // > 1536 chars, no trigger word
    const longBody = Array.from({ length: 520 }, (_, i) => `Line ${i + 1}`).join("\n");
    fs.writeFileSync(
      path.join(dir, "SKILL.md"),
      `---\nname: mega-skill\ndescription: "${longDesc}"\n---\n${longBody}\n`,
      "utf8"
    );
    fs.writeFileSync(path.join(dir, "sub-skill", "SKILL.md"), "---\nname: hidden\n---\n", "utf8");
    fs.writeFileSync(path.join(dir, "scripts", "run.py"), "print('hi')\n", "utf8");

    const report = scanWorkspace(paths);
    const sk = report.skills.find((s) => s.name === "mega-skill")!;
    expect(sk.hasScripts).toBe(true);
    expect(sk.scriptFiles).toEqual(["scripts/run.py"]);
    expect(sk.lineCount).toBeGreaterThan(500);

    const kinds = sk.defects.map((d) => d.kind);
    expect(kinds).toContain("gemini-nested-skill");
    expect(kinds).toContain("description-truncation");
    expect(kinds).toContain("skill-body-bloated");
    expect(kinds).toContain("missing-trigger-guidance");
  });

  it("produces ZERO defects for a clean concise cross-host skill with clear trigger guidance", () => {
    const home = makeTempHome();
    const paths = getRuntimePaths(home);
    const dir = path.join(paths.agentDirs.claude, "clean-sop");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "SKILL.md"),
      [
        "---",
        "name: clean-sop",
        "description: Draft release notes following team style. Use when the user asks to prepare a release changelog.",
        "---",
        "# Clean SOP",
        "Keep it focused and concise.",
      ].join("\n"),
      "utf8"
    );

    const report = scanWorkspace(paths);
    const sk = report.skills.find((s) => s.name === "clean-sop")!;
    expect(sk.hasScripts).toBe(false);
    expect(sk.defects).toHaveLength(0);
  });
});
