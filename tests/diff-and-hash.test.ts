import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { classifyCrossAgentDiff } from "../src/core/doctor.js";
import { computeSkillContentHash } from "../src/core/hash.js";

const tempRoots: string[] = [];

function makePair(): [string, string] {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "skill-master-diff-"));
  tempRoots.push(root);
  const a = path.join(root, "a");
  const b = path.join(root, "b");
  fs.mkdirSync(a, { recursive: true });
  fs.mkdirSync(b, { recursive: true });
  return [a, b];
}

afterEach(() => {
  for (const dir of tempRoots.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("classifyCrossAgentDiff & hash normalization", () => {
  it("classifies pycache and macOS resource forks as cache-noise-only", () => {
    const [a, b] = makePair();
    fs.writeFileSync(path.join(a, "SKILL.md"), "---\nname: x\n---\nSame\n");
    fs.writeFileSync(path.join(b, "SKILL.md"), "---\nname: x\n---\nSame\r\n");
    fs.mkdirSync(path.join(a, "__pycache__"));
    fs.writeFileSync(path.join(a, "__pycache__", "mod.pyc"), "bin");
    fs.writeFileSync(path.join(b, "._SKILL.md"), "appledouble");

    const diff = classifyCrossAgentDiff("x", a, ["agents"], b, ["claude"]);
    expect(diff.category).toBe("cache-noise-only");
    expect(computeSkillContentHash(a)).toBe(computeSkillContentHash(b));
  });

  it("classifies config/servers.json differences as local-config-only", () => {
    const [a, b] = makePair();
    fs.writeFileSync(path.join(a, "SKILL.md"), "---\nname: deploy\n---\nSame\n");
    fs.writeFileSync(path.join(b, "SKILL.md"), "---\nname: deploy\n---\nSame\n");
    fs.mkdirSync(path.join(a, "config"));
    fs.mkdirSync(path.join(b, "config"));
    fs.writeFileSync(path.join(a, "config", "servers.json"), '{"servers": []}');
    fs.writeFileSync(path.join(b, "config", "servers.json"), '{"servers": [{"host": "x"}]}');

    const diff = classifyCrossAgentDiff("deploy", a, ["agents"], b, ["claude"]);
    expect(diff.category).toBe("local-config-only");
    expect(computeSkillContentHash(a)).toBe(computeSkillContentHash(b));
  });

  it("classifies Claude vs Codex text replacements as host-adaptation", () => {
    const [a, b] = makePair();
    fs.writeFileSync(path.join(a, "SKILL.md"), "Extends Codex capabilities via ~/.agents/skills/foo");
    fs.writeFileSync(path.join(b, "SKILL.md"), "Extends Claude capabilities via ~/.claude/skills/foo");

    const diff = classifyCrossAgentDiff("creator", a, ["agents"], b, ["claude"]);
    expect(diff.category).toBe("host-adaptation");
  });

  it("classifies genuine instruction changes as version-drift", () => {
    const [a, b] = makePair();
    fs.writeFileSync(path.join(a, "SKILL.md"), "# V1\nOld instructions");
    fs.writeFileSync(path.join(b, "SKILL.md"), "# V2\nCompletely new workflow\nExtra steps");

    const diff = classifyCrossAgentDiff("fd", a, ["claude"], b, ["gemini"]);
    expect(diff.category).toBe("version-drift");
  });
});
