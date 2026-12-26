import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseFrontmatter } from "../../src/core/frontmatter.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const skillDir = path.join(repoRoot, "skills", "skill-master");
const skillMdPath = path.join(skillDir, "SKILL.md");
const commandsMdPath = path.join(skillDir, "references", "commands.md");

const skillMd = fs.readFileSync(skillMdPath, "utf8");
const { frontmatter, body } = parseFrontmatter(skillMd);
const commandsMd = fs.readFileSync(commandsMdPath, "utf8");

describe("skill-master SKILL.md static contract", () => {
  it("has cross-agent standard frontmatter", () => {
    expect(frontmatter.name).toBe("skill-master");
    expect(frontmatter.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect((frontmatter.name ?? "").length).toBeLessThanOrEqual(64);

    const description = frontmatter.description ?? "";
    expect(description.length).toBeGreaterThan(100);
    expect(description.length).toBeLessThanOrEqual(1024);
    expect(description).toContain("Do NOT use");
    expect(description).toContain("create a new skill");
    for (const term of ["update", "stash", "roll back", "doctor", "install"]) {
      expect(description.toLowerCase()).toContain(term);
    }

    // Only the standard cross-agent keys are used in frontmatter.
    expect(Object.keys(frontmatter.raw).sort()).toEqual(["description", "name"]);
  });

  it("gates every write behind preview and explicit confirmation", () => {
    expect(body).toContain("sm --version");
    expect(body).toContain("git clone https://github.com/yuwen773/skill-master.git");
    expect(body).toContain("explicit confirmation");
    expect(body).toContain("preview");
    expect(body).toContain("sm diff");
    expect(body).toContain("--dry-run");
    expect(body).toContain("Never add `--yes`, `--force`, or `--overwrite` on your own");
    expect(body).toContain("update --all --yes");
    expect(body).toContain("references/commands.md");
    expect(body).toContain("## When not to use");

    for (const cmd of [
      "update",
      "stash",
      "unstash",
      "sync",
      "rollback",
      "doctor --fix",
      "install",
      "bind",
      "unbind",
      "channel",
    ]) {
      expect(body).toContain(cmd);
    }
  });

  it("references/commands.md covers the full CLI surface", () => {
    for (const cmd of [
      "help",
      "agents",
      "list",
      "snapshots",
      "check",
      "diff",
      "discover",
      "doctor",
      "telemetry",
      "ui",
      "update",
      "stash",
      "unstash",
      "sync",
      "rollback",
      "install",
      "bind",
      "unbind",
      "channel",
      "--version",
    ]) {
      expect(commandsMd).toContain(`sm ${cmd}`);
    }
    expect(commandsMd).toContain("Exit codes");
    expect(commandsMd).toContain("--home");
    expect(commandsMd).toContain("Some error paths");
  });

  it("ships only the skill document and its references", () => {
    const entries = fs.readdirSync(skillDir, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => path.relative(skillDir, path.join(e.parentPath, e.name)).replace(/\\/g, "/"))
      .sort();
    expect(entries).toEqual(["SKILL.md", "references/commands.md"]);
  });
});
