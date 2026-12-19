import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { computeSkillContentHash } from "../src/core/hash.js";
import { getRuntimePaths, normalizePathForCompare } from "../src/core/paths.js";
import { scanWorkspace } from "../src/core/scanner.js";
import { bindUserSource, computeCopyHashes, readUserRegistry } from "../src/core/sources.js";
import { syncSkillCopy } from "../src/core/sync-copy.js";
import { resolveExpectedBaseline } from "../src/core/updater.js";

const tmpRoots: string[] = [];

function makeTempHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sm-sync-copy-"));
  tmpRoots.push(dir);
  return dir;
}

function writeSkill(dir: string, description: string, extra?: Record<string, string>): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "SKILL.md"),
    `---\nname: demo\ndescription: ${description}\n---\n# Demo\n`,
    "utf8"
  );
  for (const [rel, content] of Object.entries(extra ?? {})) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
}

afterEach(() => {
  for (const d of tmpRoots.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("syncSkillCopy", () => {
  it("copies an existing skill into requested agents as physical copies and skips existing ones", () => {
    const home = makeTempHome();
    const claudeDir = path.join(home, ".claude", "skills", "demo");
    const agentsDir = path.join(home, ".agents", "skills", "demo");
    writeSkill(claudeDir, "Same copy", { "references/notes.md": "shared notes\n" });
    writeSkill(agentsDir, "Same copy", { "references/notes.md": "shared notes\n" });

    const paths = getRuntimePaths(home);

    const preview = syncSkillCopy(paths, "demo", { to: ["codex", "dsh"], dryRun: true });
    expect(preview.error).toBeUndefined();
    expect(preview.ambiguousSource).toBe(false);
    expect(preview.source?.agent === "claude" || preview.source?.agent === "agents").toBe(true);
    expect(preview.eligibleTargets).toEqual(expect.arrayContaining(["codex", "dsh"]));
    expect(preview.eligibleTargets).not.toContain("claude");
    expect(preview.eligibleTargets).not.toContain("agents");
    expect(preview.targets.map((t) => t.action)).toEqual(["create", "create"]);
    expect(fs.existsSync(path.join(home, ".codex", "skills", "demo"))).toBe(false);

    const applied = syncSkillCopy(paths, "demo", { to: ["codex", "dsh"] });
    expect(applied.applied).toBe(true);
    expect(applied.targets.every((t) => t.created)).toBe(true);
    expect(fs.readFileSync(path.join(home, ".codex", "skills", "demo", "SKILL.md"), "utf8")).toContain("Same copy");
    expect(fs.readFileSync(path.join(home, ".dsh", "skills", "demo", "references", "notes.md"), "utf8")).toBe(
      "shared notes\n"
    );
    expect(computeSkillContentHash(path.join(home, ".codex", "skills", "demo"))).toBe(
      computeSkillContentHash(claudeDir)
    );

    const report = scanWorkspace(paths);
    const demo = report.skills.find((s) => s.name === "demo");
    expect(demo?.activeAgents).toEqual(expect.arrayContaining(["claude", "agents", "codex", "dsh"]));

    // Existing copies are skipped, never overwritten
    const resync = syncSkillCopy(paths, "demo", { to: ["claude", "codex"] });
    expect(resync.applied).toBe(false);
    expect(resync.targets.every((t) => t.action === "skip")).toBe(true);
  });

  it("requires an explicit source copy when active copies differ", () => {
    const home = makeTempHome();
    const claudeDir = path.join(home, ".claude", "skills", "demo");
    const agentsDir = path.join(home, ".agents", "skills", "demo");
    writeSkill(claudeDir, "Claude version");
    writeSkill(agentsDir, "Antigravity version");

    const paths = getRuntimePaths(home);

    const preview = syncSkillCopy(paths, "demo", { to: ["codex"], dryRun: true });
    expect(preview.ambiguousSource).toBe(true);
    expect(preview.source).toBeNull();
    expect(preview.error).toBeUndefined();
    expect(new Set(preview.candidates.map((c) => c.contentHash)).size).toBe(2);

    const blocked = syncSkillCopy(paths, "demo", { to: ["codex"] });
    expect(blocked.error).toBeTruthy();
    expect(blocked.applied).toBe(false);
    expect(fs.existsSync(path.join(home, ".codex", "skills", "demo"))).toBe(false);

    const applied = syncSkillCopy(paths, "demo", { from: "claude", to: ["codex"] });
    expect(applied.applied).toBe(true);
    expect(applied.source?.agent).toBe("claude");
    expect(fs.readFileSync(path.join(home, ".codex", "skills", "demo", "SKILL.md"), "utf8")).toContain(
      "Claude version"
    );
  });

  it("records a per-copy baseline for newly synced copies of a bound skill", () => {
    const home = makeTempHome();
    const claudeDir = path.join(home, ".claude", "skills", "demo");
    writeSkill(claudeDir, "Bound copy");

    const paths = getRuntimePaths(home);
    const baseHash = computeSkillContentHash(claudeDir);
    bindUserSource(paths, "demo", "owner/repo", "", undefined, baseHash, undefined, computeCopyHashes([claudeDir]));

    const applied = syncSkillCopy(paths, "demo", { to: ["codex"] });
    expect(applied.applied).toBe(true);

    const codexDir = path.join(home, ".codex", "skills", "demo");
    const codexHash = computeSkillContentHash(codexDir);
    const binding = readUserRegistry(paths).bindings.demo;
    expect(binding?.copyHashes).toBeDefined();
    expect(resolveExpectedBaseline(binding, codexDir, 1)).toBe(codexHash);
  });

  it("exposes per-copy baselines on scanned sources for bound skills", () => {
    const home = makeTempHome();
    const claudeDir = path.join(home, ".claude", "skills", "demo");
    writeSkill(claudeDir, "Bound copy");

    const paths = getRuntimePaths(home);
    const baseHash = computeSkillContentHash(claudeDir);
    const copyHashes = computeCopyHashes([claudeDir]);
    bindUserSource(paths, "demo", "owner/repo", "", undefined, baseHash, undefined, copyHashes);

    const scanned = scanWorkspace(paths).skills.find((s) => s.name === "demo");
    expect(scanned?.source.provider).toBe("user-registry");
    expect(scanned?.source.copyHashes).toEqual(copyHashes);
    expect(resolveExpectedBaseline(scanned!.source, claudeDir, 0)).toBe(baseHash);
  });

  it("backfills baselines for pre-existing copies when syncing from a legacy binding", () => {
    const home = makeTempHome();
    const claudeDir = path.join(home, ".claude", "skills", "demo");
    const codexDir = path.join(home, ".codex", "skills", "demo");
    writeSkill(claudeDir, "Claude flavor");
    writeSkill(codexDir, "Codex flavor");

    const paths = getRuntimePaths(home);
    const claudeHash = computeSkillContentHash(claudeDir);
    const codexHash = computeSkillContentHash(codexDir);
    // Legacy binding: only baseContentHash, no per-copy map.
    bindUserSource(paths, "demo", "owner/repo", "", undefined, claudeHash);

    const applied = syncSkillCopy(paths, "demo", { from: "claude", to: ["dsh"] });
    expect(applied.applied).toBe(true);

    const dshDir = path.join(home, ".dsh", "skills", "demo");
    const binding = readUserRegistry(paths).bindings.demo;
    expect(binding?.copyHashes?.[normalizePathForCompare(claudeDir)]).toBe(claudeHash);
    expect(binding?.copyHashes?.[normalizePathForCompare(codexDir)]).toBe(codexHash);
    expect(binding?.copyHashes?.[normalizePathForCompare(dshDir)]).toBe(claudeHash);
    // Divergent pre-existing copy stays unmodified relative to its backfilled baseline.
    expect(resolveExpectedBaseline(binding!, codexDir, 1)).toBe(codexHash);
  });
});
