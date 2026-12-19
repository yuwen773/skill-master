import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseAgentsFlag, parseArgs } from "../src/cli/index.js";
import { computeSkillContentHash } from "../src/core/hash.js";
import { installSkillFromGitHub, previewSkillInstall } from "../src/core/installer.js";
import { getRuntimePaths, normalizePathForCompare } from "../src/core/paths.js";
import { scanWorkspace } from "../src/core/scanner.js";
import { bindUserSource, readUserRegistry } from "../src/core/sources.js";
import { listSnapshots } from "../src/core/snapshots.js";
import { readStashManifest, stashSkill, unstashSkill } from "../src/core/stash.js";
import { startWebServer } from "../src/server/api.js";

const tempRoots: string[] = [];
const servers: http.Server[] = [];

function makeTempHome(prefix = "sm-security-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
}

function httpRequestString(
  url: string,
  method: string,
  headers: Record<string, string>,
  body?: string
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      });
      res.on("end", () => {
        resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") });
      });
    });
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    const anyServer = server as http.Server & { closeAllConnections?: () => void };
    anyServer.closeAllConnections?.();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
  vi.unstubAllGlobals();
  for (const dir of tempRoots.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("stash path traversal & stale manifest healing", () => {
  it("rejects ../, slash, backslash and empty skill names in stash/unstash", () => {
    const home = makeTempHome();
    const paths = getRuntimePaths(home);

    expect(() => stashSkill(paths, "../evil", ["agents"])).toThrow(/非法技能名称/);
    expect(() => stashSkill(paths, "a/b", ["agents"])).toThrow(/非法技能名称/);
    expect(() => stashSkill(paths, "..\\evil", ["agents"])).toThrow(/非法技能名称/);
    expect(() => stashSkill(paths, "", ["agents"])).toThrow(/非法技能名称/);
    expect(() => unstashSkill(paths, "../evil", ["agents"])).toThrow(/非法技能名称/);
    expect(fs.existsSync(path.join(home, ".agents", "evil"))).toBe(false);
  });

  it("cleans stale dir manifest records after a manual restore", () => {
    const home = makeTempHome();
    const paths = getRuntimePaths(home);
    const skillDir = path.join(paths.agentDirs.agents, "demo-skill");
    writeFile(
      path.join(skillDir, "SKILL.md"),
      "---\nname: demo-skill\ndescription: Demo\n---\nBody\n"
    );

    stashSkill(paths, "demo-skill", ["agents"]);
    expect(readStashManifest(paths).entries).toHaveLength(1);

    // Simulate the user manually moving the stash folder back to its original place
    const stashPath = path.join(paths.stashDir, "agents", "demo-skill");
    fs.renameSync(stashPath, skillDir);
    expect(fs.existsSync(path.join(skillDir, "SKILL.md"))).toBe(true);

    const res = unstashSkill(paths, "demo-skill", ["agents"]);
    expect(res[0]?.action).toBe("skipped");
    expect(readStashManifest(paths).entries).toHaveLength(0);

    const report = scanWorkspace(paths);
    const found = report.skills.find((s) => s.name === "demo-skill");
    expect(found?.activeAgents).toEqual(["agents"]);
    expect(found?.stashedAgents).toEqual([]);
  });

  it("cleans stale link manifest records when the original junction was manually restored", () => {
    const home = makeTempHome();
    const paths = getRuntimePaths(home);
    const external = path.join(home, "external", "linked-skill");
    writeFile(path.join(external, "SKILL.md"), "---\nname: linked-skill\n---\nExternal\n");
    fs.mkdirSync(paths.agentDirs.claude, { recursive: true });
    const linkPath = path.join(paths.agentDirs.claude, "linked-skill");
    fs.symlinkSync(external, linkPath, "junction");

    stashSkill(paths, "linked-skill", ["claude"]);
    expect(readStashManifest(paths).entries).toHaveLength(1);

    fs.symlinkSync(external, linkPath, "junction");
    const res = unstashSkill(paths, "linked-skill", ["claude"]);
    expect(res[0]?.action).toBe("skipped");
    expect(readStashManifest(paths).entries).toHaveLength(0);
    expect(fs.existsSync(path.join(external, "SKILL.md"))).toBe(true);
  });

  it("backs up a corrupt stash manifest instead of silently discarding it", () => {
    const home = makeTempHome();
    const paths = getRuntimePaths(home);
    fs.mkdirSync(paths.stateDir, { recursive: true });
    const broken = "{ this is not json";
    fs.writeFileSync(paths.stashManifestPath, broken, "utf8");

    const manifest = readStashManifest(paths);
    expect(manifest.entries).toEqual([]);
    const backups = fs
      .readdirSync(paths.stateDir)
      .filter((name) => name.startsWith("stash-manifest.json.corrupt."));
    expect(backups).toHaveLength(1);
    expect(fs.readFileSync(path.join(paths.stateDir, backups[0]), "utf8")).toBe(broken);
  });

  it("scanner skips plain files placed directly in stash/<agent>/", () => {
    const home = makeTempHome();
    const paths = getRuntimePaths(home);
    writeFile(path.join(paths.stashDir, "agents", "stray.txt"), "not a skill");
    const report = scanWorkspace(paths);
    expect(report.skills.map((s) => s.name)).not.toContain("stray.txt");
  });
});

describe("local API CSRF & skill-name validation", () => {
  it("rejects bad Host / Origin / Sec-Fetch-Site / Content-Type and invalid skill names", async () => {
    const home = makeTempHome();
    const paths = getRuntimePaths(home);
    writeFile(
      path.join(paths.agentDirs.agents, "demo-skill", "SKILL.md"),
      "---\nname: demo-skill\ndescription: Demo\n---\nBody\n"
    );

    const { server, url } = await startWebServer(paths, 0);
    servers.push(server);
    const stashUrl = `${url}/api/stash`;

    const badHost = await httpRequestString(
      stashUrl,
      "POST",
      { "Content-Type": "application/json", Host: "evil.example:9999" },
      JSON.stringify({ names: ["demo-skill"] })
    );
    expect(badHost.status).toBe(403);

    const badOrigin = await httpRequestString(
      stashUrl,
      "POST",
      { "Content-Type": "application/json", Origin: "https://evil.example" },
      JSON.stringify({ names: ["demo-skill"] })
    );
    expect(badOrigin.status).toBe(403);

    const badFetchSite = await httpRequestString(
      stashUrl,
      "POST",
      { "Content-Type": "application/json", "Sec-Fetch-Site": "cross-site" },
      JSON.stringify({ names: ["demo-skill"] })
    );
    expect(badFetchSite.status).toBe(403);

    const badContentType = await httpRequestString(
      stashUrl,
      "POST",
      { "Content-Type": "text/plain" },
      JSON.stringify({ names: ["demo-skill"] })
    );
    expect(badContentType.status).toBe(415);

    const badName = await httpRequestString(
      stashUrl,
      "POST",
      { "Content-Type": "application/json", Origin: url },
      JSON.stringify({ names: ["../evil"] })
    );
    expect(badName.status).toBe(400);

    const namesNotArray = await httpRequestString(
      stashUrl,
      "POST",
      { "Content-Type": "application/json", Origin: url },
      JSON.stringify({ names: "demo-skill" })
    );
    expect(namesNotArray.status).toBe(400);

    const ok = await httpRequestString(
      stashUrl,
      "POST",
      { "Content-Type": "application/json", Origin: url },
      JSON.stringify({ names: ["demo-skill"] })
    );
    expect(ok.status).toBe(200);
    expect(fs.existsSync(path.join(paths.agentDirs.agents, "demo-skill"))).toBe(false);
  });
});

function mockGithubFetch(files: Array<{ path: string; content: string }>): string[] {
  const requestedRawUrls: string[] = [];
  const commitSha = "0123456789abcdef0123456789abcdef01234567";
  const treeSha = "root-tree-sha";

  const mockFetch = async (input: unknown) => {
    const url = String(input);
    if (url.includes("raw.githubusercontent.com/")) {
      requestedRawUrls.push(url);
      const marker = `/${commitSha}/`;
      const idx = url.indexOf(marker);
      const encodedPath = idx >= 0 ? url.slice(idx + marker.length) : "";
      const decodedPath = encodedPath
        .split("/")
        .map((segment) => decodeURIComponent(segment))
        .join("/");
      const file = files.find((f) => f.path === decodedPath);
      if (!file) return new Response("not found", { status: 404 });
      return new Response(file.content, {
        status: 200,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }
    if (url.includes("/releases")) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("/commits/")) {
      return new Response(
        JSON.stringify({
          sha: commitSha,
          commit: {
            tree: { sha: treeSha },
            message: "init",
            committer: { date: "2026-01-01T00:00:00Z" },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (url.includes("/git/trees/")) {
      const tree = files.map((f) => ({
        path: f.path,
        type: "blob",
        mode: "100644",
        sha: "blob-sha",
        size: Buffer.byteLength(f.content),
      }));
      return new Response(JSON.stringify({ tree }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    throw new Error(`Unexpected fetch URL in test: ${url}`);
  };

  vi.stubGlobal("fetch", mockFetch as typeof fetch);
  return requestedRawUrls;
}

describe("installer path containment, SKILL.md gate and overwrite safety", () => {
  it("rejects remote ../ traversal and backslash paths in preview", async () => {
    mockGithubFetch([
      { path: "skills/demo/SKILL.md", content: "---\nname: demo\n---\nBody\n" },
      { path: "skills/demo/../evil.txt", content: "evil" },
    ]);
    await expect(
      previewSkillInstall("owner/repo", "demo", [], "skills/demo")
    ).rejects.toThrow(/远端文件路径/);

    mockGithubFetch([
      { path: "skills/demo/SKILL.md", content: "---\nname: demo\n---\nBody\n" },
      { path: "skills/demo/bad\\file.txt", content: "evil" },
    ]);
    await expect(
      previewSkillInstall("owner/repo", "demo", [], "skills/demo")
    ).rejects.toThrow(/远端文件路径/);
  });

  it("rejects a directory without SKILL.md in preview and install", async () => {
    mockGithubFetch([{ path: "skills/demo/README.md", content: "# not a skill\n" }]);
    await expect(
      previewSkillInstall("owner/repo", "demo", [], "skills/demo")
    ).rejects.toThrow(/未找到 SKILL\.md/);

    const home = makeTempHome();
    const paths = getRuntimePaths(home);
    await expect(
      installSkillFromGitHub(paths, {
        repo: "owner/repo",
        skillName: "demo",
        subpath: "skills/demo",
        agents: ["agents"],
      })
    ).rejects.toThrow(/未找到 SKILL\.md/);
    expect(fs.existsSync(path.join(paths.agentDirs.agents, "demo"))).toBe(false);
  });

  it("overwrite install cleans stale files, snapshots physical copies, replaces them with junctions and preserves main channel", async () => {
    const requestedRawUrls = mockGithubFetch([
      {
        path: "skills/demo/SKILL.md",
        content: "---\nname: demo\ndescription: New demo\n---\nNew body\n",
      },
      { path: "skills/demo/new.txt", content: "new file\n" },
      { path: "skills/demo/my file.txt", content: "space file\n" },
    ]);

    const home = makeTempHome();
    const paths = getRuntimePaths(home);
    const canonicalDir = path.join(paths.agentDirs.agents, "demo");
    writeFile(
      path.join(canonicalDir, "SKILL.md"),
      "---\nname: demo\ndescription: Old demo\n---\nOld body\n"
    );
    writeFile(path.join(canonicalDir, "old.txt"), "upstream deleted this file\n");
    writeFile(path.join(canonicalDir, "config", "servers.json"), "{\"keep\":true}\n");

    const claudeCopy = path.join(paths.agentDirs.claude, "demo");
    writeFile(
      path.join(claudeCopy, "SKILL.md"),
      "---\nname: demo\ndescription: Old claude copy\n---\nOld claude body\n"
    );
    writeFile(path.join(claudeCopy, "claude-old.txt"), "stale claude copy\n");

    const staleCopyHashes = { [normalizePathForCompare(claudeCopy)]: "stale-hash" };
    bindUserSource(paths, "demo", "owner/repo", "skills/demo", undefined, undefined, "main", staleCopyHashes);

    const result = await installSkillFromGitHub(paths, {
      repo: "owner/repo",
      skillName: "demo",
      subpath: "skills/demo",
      agents: ["agents", "claude"],
      overwrite: true,
    });

    expect(result.installed).toBe(true);
    expect(result.linkedAgents).toEqual(expect.arrayContaining(["agents", "claude"]));
    expect(fs.readFileSync(path.join(canonicalDir, "SKILL.md"), "utf8")).toContain("New body");
    expect(fs.existsSync(path.join(canonicalDir, "old.txt"))).toBe(false);
    expect(fs.readFileSync(path.join(canonicalDir, "config", "servers.json"), "utf8")).toContain(
      "\"keep\":true"
    );
    expect(fs.existsSync(path.join(canonicalDir, "new.txt"))).toBe(true);
    expect(fs.existsSync(path.join(canonicalDir, "my file.txt"))).toBe(true);
    expect(requestedRawUrls.some((u) => u.includes("my%20file.txt"))).toBe(true);

    expect(fs.lstatSync(claudeCopy).isSymbolicLink()).toBe(true);
    expect(fs.realpathSync(claudeCopy)).toBe(fs.realpathSync(canonicalDir));

    const demoSnapshots = listSnapshots(paths).filter((s) => s.skill === "demo");
    expect(demoSnapshots.length).toBeGreaterThanOrEqual(2);
    const binding = readUserRegistry(paths).bindings.demo;
    expect(binding?.channel).toBe("main");
    // Overwrite reinstall replaces stale per-copy baselines with fresh hashes for the new content.
    const realCanonical = fs.realpathSync(canonicalDir);
    const freshHash = computeSkillContentHash(realCanonical);
    expect(binding?.copyHashes?.[normalizePathForCompare(realCanonical)]).toBe(freshHash);
    expect(Object.values(binding?.copyHashes ?? {})).not.toContain("stale-hash");
    // Scanning exposes the fresh copyHashes so the hash guard does not falsely flag local edits.
    const scanned = scanWorkspace(paths).skills.find((s) => s.name === "demo");
    expect(scanned?.source.copyHashes?.[normalizePathForCompare(realCanonical)]).toBe(freshHash);
  });
});

describe("custom agents robustness", () => {
  it("rejects reserved agent id 'all' and resolves relative skillsDir against homeDir", () => {
    const home = makeTempHome();
    writeFile(
      path.join(home, ".skill-master", "config.json"),
      JSON.stringify({
        version: 1,
        customAgents: [
          { id: "all", label: "Reserved", skillsDir: "~/reserved/skills" },
          { id: "rel-ai", label: "Relative AI", skillsDir: "team/skills" },
        ],
      })
    );

    const paths = getRuntimePaths(home);
    expect(paths.agentDirs.all).toBeUndefined();
    expect(paths.agentDirs["rel-ai"]).toBe(path.resolve(home, "team", "skills"));
  });
});

describe("CLI argument parsing", () => {
  it("boolean flags do not swallow following positional arguments", () => {
    const installed = parseArgs(["install", "--yes", "owner/repo"]);
    expect(installed.positional).toEqual(["install", "owner/repo"]);
    expect(installed.flags.yes).toBe(true);

    const discovered = parseArgs(["discover", "--json", "code-review"]);
    expect(discovered.positional).toEqual(["discover", "code-review"]);
    expect(discovered.flags.json).toBe(true);

    const updated = parseArgs(["update", "--all", "--force"]);
    expect(updated.positional).toEqual(["update"]);
    expect(updated.flags.all).toBe(true);
    expect(updated.flags.force).toBe(true);
  });

  it("parseAgentsFlag errors on empty values and unknown IDs instead of silently falling back", () => {
    const paths = getRuntimePaths(makeTempHome());

    expect(parseAgentsFlag(undefined, paths)).toBeUndefined();
    expect(parseAgentsFlag("claude,agents", paths)).toEqual(["claude", "agents"]);
    expect(() => parseAgentsFlag(true, paths)).toThrow(/--agent/);
    expect(() => parseAgentsFlag("", paths)).toThrow(/不能为空/);
    expect(() => parseAgentsFlag("claude,nope", paths)).toThrow(/未知的 Agent ID.*nope/);
    expect(() => parseAgentsFlag("claude,nope", paths)).toThrow(/可用 Agent ID/);
    expect(() => parseAgentsFlag("claude,,agents", paths)).toThrow(/未知的 Agent ID/);
  });
});
