#!/usr/bin/env node
/**
 * Reproducible read-only benchmark & equivalence harness for Skill Master.
 * Runs against compiled dist/ modules (zero tsx overhead).
 * Never mutates user skill directories or ~/.skill-master/.
 *
 * Usage:
 *   node --no-warnings scripts/bench.mjs [--save-truth <file>] [--verify-truth <file>] [--json]
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const args = process.argv.slice(2);
const flagVal = (name) => {
  const idx = args.indexOf(name);
  return idx >= 0 ? args[idx + 1] : undefined;
};
const saveTruthPath = flagVal("--save-truth");
const verifyTruthPath = flagVal("--verify-truth");
const jsonOnly = args.includes("--json");

function median(values) {
  const s = [...values].sort((a, b) => a - b);
  return +s[Math.floor(s.length / 2)].toFixed(2);
}

function stripNonDeterministicScanFields(report) {
  return {
    telemetryUpdatedAt: report.telemetryUpdatedAt,
    agents: report.agents,
    summary: report.summary,
    defects: report.defects,
    diffs: report.diffs,
    skills: report.skills,
  };
}

function stripNonDeterministicTelemetryFields(summary) {
  return {
    windowDays: summary.windowDays,
    totalHits: summary.totalHits,
    byAgentTotal: summary.byAgentTotal,
    daily: summary.daily,
    bySkill: summary.bySkill,
  };
}

function countSrcLines() {
  const srcRoot = path.join(REPO_ROOT, "src");
  let backendLines = 0;
  let webLines = 0;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        const lines = fs.readFileSync(full, "utf8").split("\n").length - 1;
        if (full.includes(`${path.sep}web${path.sep}`)) webLines += lines;
        else backendLines += lines;
      }
    }
  };
  walk(srcRoot);
  return { backendLines, webLines, totalLines: backendLines + webLines };
}

async function main() {
  const { getRuntimePaths } = await import("../dist/core/paths.js");
  const { scanWorkspace } = await import("../dist/core/scanner.js");
  const { detectInstalledAgents, resolveAgentSpecs } = await import("../dist/core/agents.js");
  const { refreshLocalTelemetry } = await import("../dist/core/telemetry.js");
  const { startWebServer } = await import("../dist/server/api.js");

  const paths = getRuntimePaths();

  // 1. scanWorkspace cold + 7 warm runs
  const scanCold0 = performance.now();
  const report = scanWorkspace(paths);
  const scanColdMs = +(performance.now() - scanCold0).toFixed(2);

  const scanWarmRuns = [];
  for (let i = 0; i < 7; i++) {
    const a = performance.now();
    scanWorkspace(paths);
    scanWarmRuns.push(performance.now() - a);
  }
  const scanWarmMedianMs = median(scanWarmRuns);

  // Sub-metric: detectInstalledAgents
  const specs = resolveAgentSpecs(paths.homeDir, paths.configPath);
  const detectRuns = [];
  for (let i = 0; i < 5; i++) {
    const a = performance.now();
    detectInstalledAgents(specs, {
      byAgentActive: report.summary.byAgentActive,
      byAgentStashed: report.summary.byAgentStashed,
    });
    detectRuns.push(performance.now() - a);
  }
  const detectAgentsMedianMs = median(detectRuns);

  // 2. Web API endpoints (cold first call + 7 warm calls)
  const { server, url } = await startWebServer(paths, 0);
  const measureHttp = async (endpoint, n = 7) => {
    const times = [];
    let bytes = 0;
    for (let i = 0; i < n; i++) {
      const a = performance.now();
      const res = await fetch(`${url}${endpoint}`);
      const text = await res.text();
      if (res.status !== 200) throw new Error(`${endpoint} returned HTTP ${res.status}`);
      bytes = text.length;
      times.push(performance.now() - a);
    }
    return {
      firstMs: +times[0].toFixed(2),
      warmMedianMs: median(times.slice(1)),
      bytes,
    };
  };

  const firstSkill = report.skills[0]?.name ?? "";
  const httpApi = {
    "/api/scan": await measureHttp("/api/scan"),
    "/api/agents": await measureHttp("/api/agents"),
    "/api/skill-detail": await measureHttp(`/api/skill-detail?name=${encodeURIComponent(firstSkill)}`),
    "/api/updates": await measureHttp("/api/updates"),
  };
  await new Promise((resolve) => server.close(resolve));

  const memAfterScan = process.memoryUsage();

  // 3. Telemetry cold & warm (isolated temp stateDir, read-only on logs)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sm-bench-"));
  const benchPaths = {
    ...paths,
    stateDir: tmpDir,
    telemetryCachePath: path.join(tmpDir, "telemetry-cache.json"),
  };
  const fixedNowMs = Date.now();

  const telCold0 = performance.now();
  const telCold = await refreshLocalTelemetry(benchPaths, { windowDays: 30, nowMs: fixedNowMs });
  const telColdMs = +(performance.now() - telCold0).toFixed(2);
  const memAfterTelCold = process.memoryUsage();

  const telWarmRuns = [];
  let telWarmLast;
  for (let i = 0; i < 3; i++) {
    const a = performance.now();
    telWarmLast = await refreshLocalTelemetry(benchPaths, { windowDays: 30, nowMs: fixedNowMs });
    telWarmRuns.push(performance.now() - a);
  }
  const telWarmMedianMs = median(telWarmRuns);

  // Synthetic 20 MiB growing log append test (cold vs +4 KiB append)
  const synthHome = fs.mkdtempSync(path.join(os.tmpdir(), "sm-bench-append-"));
  const synthPaths = getRuntimePaths(synthHome, { probePath: false });
  const synthDir = path.join(synthHome, ".claude", "projects", "bench-proj");
  fs.mkdirSync(synthDir, { recursive: true });
  const synthLog = path.join(synthDir, "big.jsonl");
  const fillerLine = JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "x".repeat(480) }] } }) + "\n";
  const hitLine = JSON.stringify({
    timestamp: new Date(fixedNowMs - 60_000).toISOString(),
    message: { content: [{ type: "tool_use", name: "Skill", input: { skill: "web-access" } }] },
  }) + "\n";
  const chunks = [];
  for (let i = 0; i < 40_000; i++) chunks.push(fillerLine);
  chunks.push(hitLine);
  fs.writeFileSync(synthLog, chunks.join(""), "utf8");
  const synthSizeMB = +(fs.statSync(synthLog).size / 1024 / 1024).toFixed(2);

  const synthCold0 = performance.now();
  const synthCold = await refreshLocalTelemetry(synthPaths, { windowDays: 30, nowMs: fixedNowMs });
  const synthColdMs = +(performance.now() - synthCold0).toFixed(2);

  // Append 1 new activation (~200 bytes) to the 20 MiB file
  fs.appendFileSync(synthLog, hitLine, "utf8");
  const synthAppend0 = performance.now();
  const synthAppend = await refreshLocalTelemetry(synthPaths, { windowDays: 30, nowMs: fixedNowMs });
  const synthAppendMs = +(performance.now() - synthAppend0).toFixed(2);

  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.rmSync(synthHome, { recursive: true, force: true });

  // 4. CLI cold subprocess timings (--version, list --json)
  const cliEntry = path.join(REPO_ROOT, "dist", "cli", "index.js");
  const measureCli = (cliArgs, n = 3) => {
    const runs = [];
    for (let i = 0; i < n; i++) {
      const a = performance.now();
      execFileSync(process.execPath, ["--no-warnings", cliEntry, ...cliArgs], {
        stdio: "ignore",
      });
      runs.push(performance.now() - a);
    }
    return median(runs);
  };
  const cliVersionMs = measureCli(["--version"]);
  const cliListJsonMs = measureCli(["list", "--json"]);

  // 5. Optional ground-truth save / equivalence check
  const truth = {
    scan: stripNonDeterministicScanFields(report),
    telemetry: stripNonDeterministicTelemetryFields(telCold),
  };
  let equivalence = null;
  if (saveTruthPath) {
    fs.mkdirSync(path.dirname(saveTruthPath), { recursive: true });
    fs.writeFileSync(saveTruthPath, JSON.stringify(truth), "utf8");
  }
  if (verifyTruthPath && fs.existsSync(verifyTruthPath)) {
    const expected = JSON.parse(fs.readFileSync(verifyTruthPath, "utf8"));
    const scanMatch = JSON.stringify(expected.scan) === JSON.stringify(truth.scan);
    // Note: real logs may grow between runs, so compare exact match on scan + deterministic diff summary on telemetry
    const telMatch = JSON.stringify(expected.telemetry) === JSON.stringify(truth.telemetry);
    equivalence = {
      scanExactMatch: scanMatch,
      telemetryExactMatch: telMatch,
      scanSkillsBefore: expected.scan.skills.length,
      scanSkillsAfter: truth.scan.skills.length,
      scanDefectsBefore: expected.scan.defects.length,
      scanDefectsAfter: truth.scan.defects.length,
      scanDiffsBefore: expected.scan.diffs.length,
      scanDiffsAfter: truth.scan.diffs.length,
      telHitsBefore: expected.telemetry.totalHits,
      telHitsAfter: truth.telemetry.totalHits,
    };
  }

  const out = {
    nodeVersion: process.version,
    loc: countSrcLines(),
    dataset: {
      skillsUnique: report.summary.totalUnique,
      instances: report.skills.reduce((acc, s) => acc + s.instances.length, 0),
      diffs: report.diffs.length,
      defects: report.defects.length,
      telemetryFiles: telCold.filesScanned,
      telemetryHits: telCold.totalHits,
      synthLogMB: synthSizeMB,
    },
    timingsMs: {
      scanWorkspaceCold: scanColdMs,
      scanWorkspaceWarmMedian: scanWarmMedianMs,
      detectInstalledAgentsMedian: detectAgentsMedianMs,
      httpApi,
      telemetryRealCold: telColdMs,
      telemetryRealWarmMedian: telWarmMedianMs,
      telemetryRealWarmFilesScanned: telWarmLast?.filesScanned ?? 0,
      telemetrySynth20MB_Cold: synthColdMs,
      telemetrySynth20MB_Append: synthAppendMs,
      telemetrySynth20MB_Hits: { cold: synthCold.totalHits, afterAppend: synthAppend.totalHits },
      cliVersionMedian: cliVersionMs,
      cliListJsonMedian: cliListJsonMs,
    },
    memoryMB: {
      afterScanRss: +(memAfterScan.rss / 1024 / 1024).toFixed(1),
      afterScanHeap: +(memAfterScan.heapUsed / 1024 / 1024).toFixed(1),
      afterTelColdRss: +(memAfterTelCold.rss / 1024 / 1024).toFixed(1),
      afterTelColdHeap: +(memAfterTelCold.heapUsed / 1024 / 1024).toFixed(1),
    },
    ...(equivalence ? { equivalence } : {}),
  };

  console.log(JSON.stringify(out, null, 2));
  void jsonOnly;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
