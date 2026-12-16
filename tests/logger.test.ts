import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getRuntimePaths } from "../src/core/paths.js";
import {
  describeError,
  getLogFilePath,
  initLogger,
  logError,
  logInfo,
  resetLoggerForTests,
} from "../src/core/logger.js";

const tempRoots: string[] = [];

afterEach(() => {
  resetLoggerForTests();
  for (const dir of tempRoots.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("file logger", () => {
  it("is a no-op before initLogger (hermetic for unit tests)", () => {
    resetLoggerForTests();
    expect(getLogFilePath()).toBeNull();
    expect(() => logInfo("test", "should not throw or write")).not.toThrow();
    expect(getLogFilePath()).toBeNull();
  });

  it("appends JSON lines with level/scope/message/context after init", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "sm-log-"));
    tempRoots.push(home);
    const paths = getRuntimePaths(home);
    const logPath = initLogger(paths);
    expect(logPath).toBe(path.join(paths.stateDir, "logs", "skill-master.log"));

    logInfo("update", "updated demo", { filesWritten: 3 });
    logError("api", "preview failed", describeError(new Error("boom")));

    const lines = fs.readFileSync(logPath, "utf8").trim().split("\n");
    expect(lines).toHaveLength(2);
    const first = JSON.parse(lines[0]);
    expect(first.level).toBe("info");
    expect(first.scope).toBe("update");
    expect(first.message).toBe("updated demo");
    expect(first.context.filesWritten).toBe(3);
    expect(typeof first.ts).toBe("string");
    const second = JSON.parse(lines[1]);
    expect(second.level).toBe("error");
    expect(second.context.message).toBe("boom");
  });
});
