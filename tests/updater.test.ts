import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getRuntimePaths } from "../src/core/paths.js";
import { parseGithubInput, readUserRegistry, setSkillChannel } from "../src/core/sources.js";
import { matchSkillSubpathFromPaths, normalizeVersion } from "../src/core/updater.js";

const tempRoots: string[] = [];

afterEach(() => {
  for (const dir of tempRoots.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("updater version normalization & channel switching", () => {
  it("normalizes semver tags with or without leading v", () => {
    expect(normalizeVersion("v2.6.0")).toBe("2.6.0");
    expect(normalizeVersion("2.6.0")).toBe("2.6.0");
    expect(normalizeVersion("V1.3.2")).toBe("1.3.2");
    expect(normalizeVersion(undefined)).toBeUndefined();
  });

  it("persists per-skill update channel preference in user registry", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "skill-master-ch-"));
    tempRoots.push(home);
    const paths = getRuntimePaths(home);

    setSkillChannel(paths, "web-access", "main");
    expect(readUserRegistry(paths).bindings["web-access"]?.channel).toBe("main");

    setSkillChannel(paths, "web-access", "stable");
    expect(readUserRegistry(paths).bindings["web-access"]?.channel).toBe("stable");
  });

  it("parses plain repos, full URLs, and deep tree/blob URLs with subpaths", () => {
    expect(parseGithubInput("eze-is/web-access")).toEqual({ repo: "eze-is/web-access" });
    expect(parseGithubInput("https://github.com/anthropics/skills/tree/main/skills/pptx")).toEqual({
      repo: "anthropics/skills",
      subpath: "skills/pptx",
    });
    expect(parseGithubInput("https://github.com/a/b/blob/main/skills/foo/SKILL.md")).toEqual({
      repo: "a/b",
      subpath: "skills/foo",
    });
  });

  it("auto-matches SKILL.md subpaths for exact folder, root skill, and ambiguous repos", () => {
    const mono = [
      "README.md",
      "skills/pptx/SKILL.md",
      "skills/frontend-design/SKILL.md",
      "skills/pdf/SKILL.md",
    ];
    expect(matchSkillSubpathFromPaths("pptx", mono)).toMatchObject({
      matchedSubpath: "skills/pptx",
      reason: "exact-folder",
    });

    expect(matchSkillSubpathFromPaths("web-access", ["SKILL.md", "scripts/check.sh"])).toMatchObject({
      matchedSubpath: "",
      reason: "root-skill",
    });

    const ambig = matchSkillSubpathFromPaths("unknown-name", mono);
    expect(ambig.matchedSubpath).toBeNull();
    expect(ambig.reason).toBe("ambiguous");
    expect(ambig.candidates).toEqual(["skills/pdf", "skills/pptx", "skills/frontend-design"]);

    // Dual-plugin layout (.agents/skills/<name> vs .cursor-plugin/skills/<name>)
    expect(
      matchSkillSubpathFromPaths("reverse-engineer-anything", [
        ".agents/skills/reverse-engineer-anything/SKILL.md",
        ".cursor-plugin/skills/reverse-engineer-anything/SKILL.md",
      ])
    ).toMatchObject({
      matchedSubpath: ".agents/skills/reverse-engineer-anything",
      reason: "exact-folder",
    });

    // Vendor-prefixed skill name (vercel-react-best-practices -> skills/react-best-practices)
    expect(
      matchSkillSubpathFromPaths("vercel-react-best-practices", [
        "skills/react-best-practices/SKILL.md",
        "skills/web-design-guidelines/SKILL.md",
      ])
    ).toMatchObject({
      matchedSubpath: "skills/react-best-practices",
      reason: "exact-folder",
    });
  });
});
