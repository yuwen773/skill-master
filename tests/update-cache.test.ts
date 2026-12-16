import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getRuntimePaths } from "../src/core/paths.js";
import { invalidateUpdateCache, mergeUpdateCache, readUpdateCache, replaceUpdateCache } from "../src/core/update-cache.js";
import { startWebServer } from "../src/server/api.js";
import type { UpdateCheckResult } from "../src/types.js";

const tempRoots: string[] = [];
const servers: http.Server[] = [];

function makeTempHome(prefix = "sm-update-cache-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
}

function fakeResult(name: string, status: UpdateCheckResult["status"] = "up-to-date"): UpdateCheckResult {
  return {
    name,
    owner: "untracked",
    source: { kind: "unknown", provider: "none" },
    status,
    channel: "stable",
  } as UpdateCheckResult;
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

describe("update cache persistence", () => {
  it("round-trips replace, merge, and invalidation", () => {
    const paths = getRuntimePaths(makeTempHome());
    expect(readUpdateCache(paths)).toBeNull();

    replaceUpdateCache(paths, [fakeResult("demo")], "2026-12-16T00:00:00.000Z");
    expect(readUpdateCache(paths)?.checkedAt).toBe("2026-12-16T00:00:00.000Z");
    expect(readUpdateCache(paths)?.results.map((r) => r.name)).toEqual(["demo"]);

    mergeUpdateCache(paths, [fakeResult("demo", "update-available"), fakeResult("other")]);
    const merged = readUpdateCache(paths);
    expect(merged?.checkedAt).toBe("2026-12-16T00:00:00.000Z");
    expect(merged?.results.find((r) => r.name === "demo")?.status).toBe("update-available");
    expect(merged?.results.map((r) => r.name)).toContain("other");

    invalidateUpdateCache(paths, ["demo"]);
    expect(readUpdateCache(paths)?.results.map((r) => r.name)).toEqual(["other"]);
  });

  it("ignores a corrupt cache file", () => {
    const paths = getRuntimePaths(makeTempHome());
    fs.mkdirSync(paths.stateDir, { recursive: true });
    fs.writeFileSync(paths.updateCachePath, "{ broken", "utf8");
    expect(readUpdateCache(paths)).toBeNull();
  });
});

describe("API update cache endpoints", () => {
  function req(url: string, method: string, body?: unknown): Promise<{ status: number; json: any }> {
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
            try {
              json = JSON.parse(text);
            } catch {
              json = text;
            }
            resolve({ status: res.statusCode ?? 0, json });
          });
        }
      );
      r.on("error", reject);
      if (data) r.write(data);
      r.end();
    });
  }

  it("caches full checks, serves them without network, and invalidates on bind", async () => {
    const home = makeTempHome();
    const paths = getRuntimePaths(home);
    writeFile(path.join(paths.agentDirs.agents, "demo", "SKILL.md"), "---\nname: demo\n---\nBody\n");
    const { server, url } = await startWebServer(paths, 0);
    servers.push(server);

    const before = await req(`${url}/api/updates`, "GET");
    expect(before.status).toBe(200);
    expect(before.json.results).toEqual([]);
    expect(before.json.needsRefresh).toBe(true);

    const check = await req(`${url}/api/check-updates`, "POST", {});
    expect(check.status).toBe(200);
    expect(check.json.results.map((r: any) => r.name)).toEqual(["demo"]);
    expect(typeof check.json.checkedAt).toBe("string");
    expect(fs.existsSync(paths.updateCachePath)).toBe(true);

    const cached = await req(`${url}/api/updates`, "GET");
    expect(cached.json.results.map((r: any) => r.name)).toEqual(["demo"]);
    expect(cached.json.needsRefresh).toBe(false);
    expect(cached.json.checkedAt).toBe(check.json.checkedAt);

    const bound = await req(`${url}/api/bind`, "POST", {
      name: "demo",
      repo: "owner/repo",
      subpath: "skills/demo",
      manualSubpath: true,
    });
    expect(bound.status).toBe(200);

    const afterBind = await req(`${url}/api/updates`, "GET");
    expect(afterBind.json.results).toEqual([]);
    expect(afterBind.json.needsRefresh).toBe(true);
  });
});
