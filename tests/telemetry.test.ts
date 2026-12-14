import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getRuntimePaths } from "../src/core/paths.js";
import {
  extractSkillActivationsFromLine,
  readCachedTelemetry,
  refreshLocalTelemetry,
} from "../src/core/telemetry.js";

const tempRoots: string[] = [];

function makeTempHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sm-tel-"));
  tempRoots.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempRoots.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("local usage telemetry (Local Zest)", () => {
  it("extracts genuine activations across Claude, Codex, and Antigravity while ignoring Codex system catalog", () => {
    const claudeSkillLine = JSON.stringify({
      timestamp: "2026-12-14T05:00:00Z",
      message: {
        content: [
          { type: "tool_use", name: "Skill", input: { skill: "mattpocock-skills:code-review" } },
          { type: "tool_use", name: "Read", input: { file_path: "C:\\Users\\u\\.claude\\skills\\web-access\\SKILL.md" } },
        ],
      },
    });
    const claudeHits = extractSkillActivationsFromLine("claude", claudeSkillLine, "");
    expect(claudeHits.map((h) => h.skill)).toEqual(["code-review", "web-access"]);

    // Codex developer catalog listing MUST be ignored (zero false positives)
    const codexCatalogLine = JSON.stringify({
      timestamp: "2026-12-14T05:00:00Z",
      type: "response_item",
      payload: {
        type: "message",
        role: "developer",
        content: [{ type: "input_text", text: "Available skills: pptx (C:\\Users\\u\\.agents\\skills\\pptx\\SKILL.md)" }],
      },
    });
    expect(extractSkillActivationsFromLine("codex", codexCatalogLine, "")).toHaveLength(0);

    // Codex actual exec_command reading a SKILL.md MUST be counted
    const codexReadLine = JSON.stringify({
      timestamp: "2026-12-14T05:10:00Z",
      type: "response_item",
      payload: {
        type: "function_call",
        name: "exec_command",
        arguments: JSON.stringify({ cmd: "Get-Content C:\\Users\\u\\.agents\\skills\\git-commit-cn\\SKILL.md" }),
      },
    });
    expect(extractSkillActivationsFromLine("codex", codexReadLine, "").map((h) => h.skill)).toEqual([
      "git-commit-cn",
    ]);

    // Antigravity PLANNER_RESPONSE read_file tool_call MUST be counted
    const agyLine = JSON.stringify({
      type: "PLANNER_RESPONSE",
      created_at: "2026-12-14T05:20:00Z",
      tool_calls: [
        { name: "read_file", args: { Path: '"C:\\Users\\u\\.agents\\skills\\handoff\\SKILL.md"' } },
      ],
    });
    expect(extractSkillActivationsFromLine("agents", agyLine, "").map((h) => h.skill)).toEqual(["handoff"]);
  });

  it("incrementally caches scanned JSONL files so second refresh scans 0 unchanged files", async () => {
    const home = makeTempHome();
    const paths = getRuntimePaths(home);

    const claudeDir = path.join(home, ".claude", "projects", "demo-proj");
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.writeFileSync(
      path.join(claudeDir, "s1.jsonl"),
      JSON.stringify({
        timestamp: "2026-12-14T06:00:00Z",
        message: { content: [{ type: "tool_use", name: "Skill", input: { skill: "web-access" } }] },
      }) + "\n",
      "utf8"
    );

    const first = await refreshLocalTelemetry(paths);
    expect(first.filesScanned).toBe(1);
    expect(first.filesCached).toBe(0);
    expect(first.totalHits).toBe(1);
    expect(first.byAgentTotal.claude).toBe(1);
    expect(first.daily).toHaveLength(30);
    expect(first.daily.some((d) => d.total === 1 && d.topSkills[0]?.skill === "web-access")).toBe(true);
    expect(first.bySkill["web-access"]?.hits30d).toBe(1);
    expect(first.bySkill["web-access"]?.sessions30d).toBe(1);

    const second = await refreshLocalTelemetry(paths);
    expect(second.filesScanned).toBe(0);
    expect(second.filesCached).toBe(1);
    expect(second.bySkill["web-access"]?.hits30d).toBe(1);

    const cached = readCachedTelemetry(paths);
    expect(cached?.bySkill["web-access"]?.hits30d).toBe(1);
    expect(cached?.daily).toHaveLength(30);
  });
});
