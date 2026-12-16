import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { fixSafeLintDefectWithSnapshot } from "../src/core/doctor.js";
import { computeSkillContentHash } from "../src/core/hash.js";
import { getRuntimePaths } from "../src/core/paths.js";
import { bindUserSource, readUserRegistry } from "../src/core/sources.js";
import { listSnapshots } from "../src/core/snapshots.js";
import { startWebServer } from "../src/server/api.js";

const tempRoots: string[] = [];
const servers: http.Server[] = [];
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function makeTempHome(prefix = "sm-batch2-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

function writeFile(filePath: string, content: string | Buffer): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

function runCli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ["--import", "tsx", path.join(repoRoot, "src/cli/index.ts"), ...args],
      { cwd: repoRoot, timeout: 60000 },
      (err, stdout, stderr) => {
        const code = err && typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) });
      }
    );
  });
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

describe("CLI exit-code & JSON contract (batch2)", () => {
  it("stash of a missing skill exits 1 and reports JSON missing", async () => {
    const home = makeTempHome();
    const r = await runCli(["--home", home, "stash", "nothere", "--json"]);
    expect(r.code).toBe(1);
    const parsed = JSON.parse(r.stdout);
    expect(parsed.missing).toEqual(["nothere"]);
  }, 30000);

  it("unknown flag exits 2", async () => {
    const home = makeTempHome();
    const r = await runCli(["--home", home, "update", "x", "--dryrun"]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("--dry-run");
  }, 30000);

  it("doctor --help prints help instead of running diagnostics", async () => {
    const r = await runCli(["doctor", "--help"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("Usage:");
  }, 30000);

  it("channel for a ghost skill exits 1 instead of creating a phantom binding", async () => {
    const home = makeTempHome();
    const r = await runCli(["--home", home, "channel", "ghost-skill", "stable"]);
    expect(r.code).toBe(1);
    const regPath = path.join(home, ".skill-master", "registry.json");
    expect(fs.existsSync(regPath)).toBe(false);
  }, 30000);
});

describe("doctor safe-fix snapshot & baseline refresh (batch2)", () => {
  it("snapshots before fixing BOM and refreshes baseContentHash", () => {
    const home = makeTempHome();
    const paths = getRuntimePaths(home);
    const dir = path.join(paths.agentDirs.agents, "demo");
    const bomBody = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from("---\nname: demo\n---\nBody\n", "utf8"),
    ]);
    writeFile(path.join(dir, "SKILL.md"), bomBody);
    const oldHash = computeSkillContentHash(dir);
    bindUserSource(paths, "demo", "owner/repo", "", undefined, oldHash);

    const res = fixSafeLintDefectWithSnapshot(paths, "demo", [dir], "utf8-bom");
    expect(res.fixedCount).toBe(1);
    expect(res.snapshotIds.length).toBe(1);
    expect(res.refreshedBindings).toEqual(["demo"]);
    const after = fs.readFileSync(path.join(dir, "SKILL.md"));
    expect(after[0]).not.toBe(0xef);
    expect(readUserRegistry(paths).bindings.demo?.baseContentHash).toBe(computeSkillContentHash(dir));
    expect(readUserRegistry(paths).bindings.demo?.baseContentHash).not.toBe(oldHash);
    const snaps = listSnapshots(paths, "demo");
    expect(snaps.some((s) => s.reason === "pre-doctor-fix")).toBe(true);
  });
});

describe("registry corrupt backup (batch2)", () => {
  it("backs up a corrupt registry instead of silently discarding bindings", () => {
    const home = makeTempHome();
    const paths = getRuntimePaths(home);
    fs.mkdirSync(paths.stateDir, { recursive: true });
    fs.writeFileSync(paths.registryPath, "{ broken", "utf8");
    const reg = readUserRegistry(paths);
    expect(reg.bindings).toEqual({});
    const backups = fs.readdirSync(paths.stateDir).filter((n) => n.startsWith("registry.json.corrupt."));
    expect(backups).toHaveLength(1);
    // Second read does not spam another backup
    readUserRegistry(paths);
    const backups2 = fs.readdirSync(paths.stateDir).filter((n) => n.startsWith("registry.json.corrupt."));
    expect(backups2).toHaveLength(1);
  });
});

describe("API envelope, security headers & gates (batch2)", () => {
  function req(url: string, method: string, body?: unknown): Promise<{ status: number; headers: http.IncomingHttpHeaders; json: any }> {
    return new Promise((resolve, reject) => {
      const data = body === undefined ? undefined : JSON.stringify(body);
      const r = http.request(
        url,
        {
          method,
          headers: data ? { "Content-Type": "application/json", Origin: url.replace(/\/api\/.*$/, "") } : {},
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c))));
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            let json: any = null;
            try { json = JSON.parse(text); } catch { json = text; }
            resolve({ status: res.statusCode ?? 0, headers: res.headers, json });
          });
        }
      );
      r.on("error", reject);
      if (data) r.write(data);
      r.end();
    });
  }

  it("scan returns unified envelope with CSP headers; doctor-fix requires confirmation; update reports missing", async () => {
    const home = makeTempHome();
    const paths = getRuntimePaths(home);
    writeFile(path.join(paths.agentDirs.agents, "demo", "SKILL.md"), "---\nname: demo\n---\nBody\n");
    const { server, url } = await startWebServer(paths, 0);
    servers.push(server);

    const scan = await req(`${url}/api/scan`, "GET");
    expect(scan.status).toBe(200);
    expect(scan.json.ok).toBe(true);
    expect(Array.isArray(scan.json.report.skills)).toBe(true);
    expect(String(scan.headers["content-security-policy"] ?? "")).toContain("default-src 'self'");
    expect(String(scan.headers["x-frame-options"] ?? "")).toBe("DENY");

    const fix = await req(`${url}/api/doctor-fix`, "POST", { name: "demo", kind: "utf8-bom" });
    expect(fix.status).toBe(400);

    const upd = await req(`${url}/api/update`, "POST", { names: ["ghost-skill"] });
    expect(upd.status).toBe(200);
    expect(upd.json.ok).toBe(false);
    expect(upd.json.missing).toEqual(["ghost-skill"]);

    const plan = await req(`${url}/api/rollback`, "POST", { snapshotId: "nope/none", planOnly: true });
    expect(plan.status).toBe(400);
    expect(plan.json.plan.found).toBe(false);
  });

  it("web shell uses external same-origin scripts only (compatible with script-src 'self')", async () => {
    const home = makeTempHome();
    const paths = getRuntimePaths(home);
    const { server, url } = await startWebServer(paths, 0);
    servers.push(server);

    const page = await req(`${url}/`, "GET");
    expect(page.status).toBe(200);
    const html = String(page.json);
    const scriptTags = [...html.matchAll(/<script\b[^>]*>/gi)].map((m) => m[0]);
    expect(scriptTags.length).toBeGreaterThan(0);
    for (const tag of scriptTags) {
      expect(tag).toMatch(/\bsrc="\/[^"]+"/);
    }

    const init = await req(`${url}/theme-init.js`, "GET");
    expect(init.status).toBe(200);
    expect(String(init.headers["content-type"] ?? "")).toContain("javascript");
    expect(String(init.json)).toContain("sm.arc.theme.v2");
  });
});
