import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findExecutableOnPath } from "../src/core/agents.js";
import { computeSkillContentHash, inspectPhysicalSkillDir } from "../src/core/hash.js";
import { getRuntimePaths } from "../src/core/paths.js";
import { scanWorkspace } from "../src/core/scanner.js";
import { bindUserSource, computeCopyHashes } from "../src/core/sources.js";
import { readCachedTelemetry, refreshLocalTelemetry } from "../src/core/telemetry.js";
import { resolveExpectedBaseline } from "../src/core/updater.js";
import { createWorkspaceReadCache, startWebServer } from "../src/server/api.js";

const tempRoots: string[] = [];
const servers: http.Server[] = [];

function makeTempDir(prefix = "sm-perf-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

function writeFile(filePath: string, content: string | Buffer): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    const anyServer = server as http.Server & { closeAllConnections?: () => void };
    anyServer.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const dir of tempRoots.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("PATH directory index semantics", () => {
  it("ignores directories with executable names and respects priority order", () => {
    const root = makeTempDir("sm-path-");
    const bin1 = path.join(root, "bin1");
    const bin2 = path.join(root, "bin2");
    fs.mkdirSync(bin1, { recursive: true });
    fs.mkdirSync(bin2, { recursive: true });

    const ext = process.platform === "win32" ? ".cmd" : "";
    // Directory matching executable name in bin1 must NOT match
    fs.mkdirSync(path.join(bin1, `demo${ext}`), { recursive: true });
    // Real executable in bin2 MUST match
    const realBin = path.join(bin2, `demo${ext}`);
    writeFile(realBin, process.platform === "win32" ? "@echo off\r\n" : "#!/bin/sh\n");
    if (process.platform !== "win32") fs.chmodSync(realBin, 0o755);

    const envPath = `${bin1}${path.delimiter}${bin2}`;
    expect(findExecutableOnPath(["demo"], { envPath })).toBe("demo");
    expect(findExecutableOnPath(["demo"], { envPath: bin1 })).toBeUndefined();
  });
});

describe("single-pass physical inspection & per-agent Doctor isolation", () => {
  it("produces identical hash to computeSkillContentHash and isolates per-agent defects across Junctions", () => {
    const home = makeTempDir("sm-scan-");
    const paths = getRuntimePaths(home);
    const sharedDir = path.join(paths.agentDirs.codex, "shared-bom");
    fs.mkdirSync(sharedDir, { recursive: true });

    const bomMd = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(
        "---\nname: shared-bom\ndescription: Use when testing shared dirs.\ndisable-model-invocation: true\n---\nHello\r\n",
        "utf8"
      ),
    ]);
    writeFile(path.join(sharedDir, "SKILL.md"), bomMd);
    writeFile(path.join(sharedDir, "scripts", "run.py"), "print(1)\n");
    writeFile(path.join(sharedDir, "config", "servers.json"), '{"secret":1}\n');
    writeFile(path.join(sharedDir, "__pycache__", "x.pyc"), Buffer.from([0, 1, 2]));

    // Link same physical dir into claude
    fs.mkdirSync(paths.agentDirs.claude, { recursive: true });
    fs.symlinkSync(sharedDir, path.join(paths.agentDirs.claude, "shared-bom"), "junction");

    const facts = inspectPhysicalSkillDir(sharedDir);
    expect(facts.contentHash).toBe(computeSkillContentHash(sharedDir));
    expect(facts.scriptFiles).toEqual(["scripts/run.py"]);

    const report = scanWorkspace(paths);
    const sk = report.skills.find((s) => s.name === "shared-bom")!;
    expect(sk).toBeDefined();

    // Codex BOM must be HIGH + codex-ignores-safety-gate; Claude BOM must be MEDIUM and no codex safety defect
    const codexBom = sk.defects.find((d) => d.agent === "codex" && d.kind === "utf8-bom");
    const claudeBom = sk.defects.find((d) => d.agent === "claude" && d.kind === "utf8-bom");
    expect(codexBom?.severity).toBe("HIGH");
    expect(claudeBom?.severity).toBe("MEDIUM");
    expect(sk.defects.some((d) => d.agent === "codex" && d.kind === "codex-ignores-safety-gate")).toBe(true);
    expect(sk.defects.some((d) => d.agent === "claude" && d.kind === "codex-ignores-safety-gate")).toBe(false);
  });
});

describe("explicit user binding preserves per-copy copyHashes", () => {
  it("propagates copyHashes through resolveOwnerAndSource for secondary physical copies", () => {
    const home = makeTempDir("sm-copyhash-");
    const paths = getRuntimePaths(home);
    const dirA = path.join(paths.agentDirs.agents, "multi");
    const dirB = path.join(paths.agentDirs.claude, "multi");
    writeFile(path.join(dirA, "SKILL.md"), "---\nname: multi\ndescription: Use when testing copy A.\n---\nA\n");
    writeFile(path.join(dirB, "SKILL.md"), "---\nname: multi\ndescription: Use when testing copy B.\n---\nB\n");

    const realA = fs.realpathSync(dirA);
    const realB = fs.realpathSync(dirB);
    const copyHashes = computeCopyHashes([realA, realB]);
    bindUserSource(paths, "multi", "acme/skills", "skills/multi", undefined, copyHashes[realA.toLowerCase()], undefined, copyHashes);

    const report = scanWorkspace(paths);
    const sk = report.skills.find((s) => s.name === "multi")!;
    expect(sk.source.copyHashes).toBeDefined();
    expect(resolveExpectedBaseline(sk.source, realB, 1)).toBe(computeSkillContentHash(realB));
  });
});

describe("Web workspace read cache & invalidation", () => {
  it("caches repeated reads, invalidates on skill edits and WAL writes, ignores -shm, and supports ?refresh=1", async () => {
    const home = makeTempDir("sm-cache-");
    const paths = getRuntimePaths(home);
    const skillDir = path.join(paths.agentDirs.agents, "demo");
    writeFile(path.join(skillDir, "SKILL.md"), "---\nname: demo\ndescription: Original\n---\nBody\n");
    const dbDir = path.dirname(paths.skillsManagerDbPath);
    fs.mkdirSync(dbDir, { recursive: true });

    let scans = 0;
    const cache = createWorkspaceReadCache(paths, (p) => {
      scans++;
      return scanWorkspace(p);
    });
    try {
      expect(cache.get().skills[0]?.description).toBe("Original");
      await new Promise((r) => setTimeout(r, 80));
      const baseScans = scans;
      cache.get();
      cache.getSerializedScanEnvelope();
      expect(scans).toBe(baseScans);

      // -shm read-only sidecar touch must NOT invalidate
      writeFile(`${paths.skillsManagerDbPath}-shm`, "shm");
      await new Promise((r) => setTimeout(r, 120));
      cache.get();
      expect(scans).toBe(baseScans);

      // External skill edit MUST invalidate via fs.watch
      writeFile(path.join(skillDir, "SKILL.md"), "---\nname: demo\ndescription: Updated\n---\nBody\n");
      const deadline = Date.now() + 2500;
      let desc = "";
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25));
        desc = cache.get().skills[0]?.description ?? "";
        if (desc === "Updated") break;
      }
      expect(desc).toBe("Updated");
      expect(scans).toBeGreaterThan(baseScans);
    } finally {
      cache.dispose();
    }

    // Verify HTTP ?refresh=1 and security headers
    const { server, url } = await startWebServer(paths, 0);
    servers.push(server);
    const r1 = await fetch(`${url}/api/scan`);
    expect(r1.status).toBe(200);
    expect(r1.headers.get("cache-control")).toBe("no-store");
    expect(r1.headers.get("x-frame-options")).toBe("DENY");
    const j1 = (await r1.json()) as { ok: boolean; report: { scannedAt: string } };
    expect(j1.ok).toBe(true);

    await new Promise((r) => setTimeout(r, 15));
    const r2 = await fetch(`${url}/api/scan`);
    const j2 = (await r2.json()) as { ok: boolean; report: { scannedAt: string } };
    expect(j2.report.scannedAt).toBe(j1.report.scannedAt);

    await new Promise((r) => setTimeout(r, 15));
    const r3 = await fetch(`${url}/api/scan?refresh=1`);
    const j3 = (await r3.json()) as { ok: boolean; report: { scannedAt: string } };
    expect(j3.report.scannedAt).not.toBe(j1.report.scannedAt);
  });
});

describe("Telemetry raw-buffer scanner & v3 incremental append cache", () => {
  const claudeLine = (skill: string, ts: string) =>
    JSON.stringify({
      timestamp: ts,
      message: { content: [{ type: "tool_use", name: "Skill", input: { skill } }] },
    });

  const claudeReadLine = (filePath: string, ts: string) =>
    JSON.stringify({
      timestamp: ts,
      message: { content: [{ type: "tool_use", name: "Read", input: { file_path: filePath } }] },
    });

  it("matches mixed-case SkIlL.Md, CR/CRLF/LF/EOF, and needles straddling the 256 KiB chunk boundary", async () => {
    const home = makeTempDir("sm-tel-edge-");
    const paths = getRuntimePaths(home);
    const dir = path.join(home, ".claude", "projects", "edge");
    fs.mkdirSync(dir, { recursive: true });
    const nowIso = new Date().toISOString();

    // Place a mixed-case SkIlL.Md path right across byte 262144 (256 KiB boundary)
    const padLen = 262_144 - 80;
    const filler = JSON.stringify({ note: "中".repeat(10) + "a".repeat(padLen - 40) }) + "\n";
    const boundaryLine = claudeReadLine("C:\\Users\\u\\.claude\\skills\\cross-chunk\\SkIlL.Md", nowIso);
    const crLine = claudeReadLine("/home/u/.claude/skills/cr-only/sKiLl.mD", nowIso);
    const eofLine = claudeLine("eof-skill", nowIso); // no trailing newline

    writeFile(
      path.join(dir, "boundary.jsonl"),
      filler + boundaryLine + "\r\n" + crLine + "\r" + eofLine
    );

    const res = await refreshLocalTelemetry(paths);
    expect(res.bySkill["cross-chunk"]?.hits30d).toBe(1);
    expect(res.bySkill["cr-only"]?.hits30d).toBe(1);
    expect(res.bySkill["eof-skill"]?.hits30d).toBe(1);
    expect(res.totalHits).toBe(3);
  });

  it("handles append-only growth, unterminated trailing lines, in-place longer rewrites, and truncations", async () => {
    const home = makeTempDir("sm-tel-inc-");
    const paths = getRuntimePaths(home);
    const dir = path.join(home, ".claude", "projects", "inc");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "session.jsonl");
    const nowIso = new Date().toISOString();

    // 1. Initial write with an unterminated trailing line (must be counted once)
    writeFile(file, claudeLine("alpha", nowIso) + "\n" + claudeLine("tail-once", nowIso));
    const r1 = await refreshLocalTelemetry(paths);
    expect(r1.bySkill["alpha"]?.hits30d).toBe(1);
    expect(r1.bySkill["tail-once"]?.hits30d).toBe(1);
    expect(r1.totalHits).toBe(2);

    // 2. Append newline + new line: tail-once must NOT be double-counted!
    fs.appendFileSync(file, "\n" + claudeLine("beta", nowIso) + "\n", "utf8");
    const r2 = await refreshLocalTelemetry(paths);
    expect(r2.bySkill["alpha"]?.hits30d).toBe(1);
    expect(r2.bySkill["tail-once"]?.hits30d).toBe(1);
    expect(r2.bySkill["beta"]?.hits30d).toBe(1);
    expect(r2.totalHits).toBe(3);

    // 3. Rewrite in place with DIFFERENT, LONGER content -> prefix mismatch triggers full rescan!
    writeFile(file, (claudeLine("gamma", nowIso) + "\n").repeat(5));
    const r3 = await refreshLocalTelemetry(paths);
    expect(r3.bySkill["alpha"]).toBeUndefined();
    expect(r3.bySkill["tail-once"]).toBeUndefined();
    expect(r3.bySkill["beta"]).toBeUndefined();
    expect(r3.bySkill["gamma"]?.hits30d).toBe(5);
    expect(r3.totalHits).toBe(5);

    // 4. Truncate to shorter file -> full rescan
    writeFile(file, claudeLine("delta", nowIso) + "\n");
    const r4 = await refreshLocalTelemetry(paths);
    expect(r4.bySkill["gamma"]).toBeUndefined();
    expect(r4.bySkill["delta"]?.hits30d).toBe(1);
    expect(r4.totalHits).toBe(1);

    // 5. Verify cached read matches
    const cached = readCachedTelemetry(paths);
    expect(cached?.totalHits).toBe(1);
    expect(cached?.bySkill["delta"]?.hits30d).toBe(1);
  });

  it("discovers Antigravity logs in .system_generated/logs/transcript.jsonl without scanning unrelated brain dirs", async () => {
    const home = makeTempDir("sm-tel-agy-");
    const paths = getRuntimePaths(home);
    const nowIso = new Date().toISOString();
    const brain = path.join(home, ".gemini", "antigravity", "brain");
    const logPath = path.join(brain, "conv-1", ".system_generated", "logs", "transcript.jsonl");
    writeFile(
      logPath,
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        created_at: nowIso,
        tool_calls: [{ name: "read_file", args: { Path: '"C:\\Users\\u\\.agents\\skills\\agy-skill\\SKILL.md"' } }],
      }) + "\n"
    );
    // Unrelated nested file should not interfere
    writeFile(path.join(brain, "conv-1", "artifacts", "notes.md"), "hello");

    const res = await refreshLocalTelemetry(paths);
    expect(res.filesScanned).toBe(1);
    expect(res.bySkill["agy-skill"]?.hits30d).toBe(1);
  });
});
