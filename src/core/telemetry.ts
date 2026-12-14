import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import type { AgentId, SkillUsageStat, TelemetrySummary } from "../types.js";
import type { RuntimePaths } from "./paths.js";

interface FileTelemetryRecord {
  agent: AgentId;
  mtimeMs: number;
  size: number;
  hits: Record<string, { count: number; lastSeen: string | null }>;
}

interface TelemetryCacheFile {
  version: 1;
  updatedAt: string;
  windowDays: number;
  files: Record<string, FileTelemetryRecord>;
}

const SKILL_MD_PATH_RE = /[\\/]skills[\\/]([A-Za-z0-9_.-]+)[\\/]SKILL\.md/gi;

function normalizeSkillName(raw: string): string | null {
  let cleaned = raw.trim();
  if (!cleaned) return null;
  // Strip namespace prefix like "mattpocock-skills:code-review"
  const colonIdx = cleaned.lastIndexOf(":");
  if (colonIdx >= 0) cleaned = cleaned.slice(colonIdx + 1).trim();
  // Strip leading slash if recorded as "/code-review"
  cleaned = cleaned.replace(/^\/+/, "");
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(cleaned)) return null;
  return cleaned;
}

function extractSkillNamesFromPathText(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(SKILL_MD_PATH_RE)) {
    const norm = normalizeSkillName(m[1] ?? "");
    if (norm) out.push(norm);
  }
  return out;
}

/**
 * Pure line parser for Claude Code, Codex, and Antigravity JSONL transcripts.
 * Strictly ignores system/developer prompt catalogs and ONLY counts actual tool invocations
 * or explicit skill reads so 0-hit skills are never polluted by available-skill lists.
 */
export function extractSkillActivationsFromLine(
  agent: AgentId,
  line: string,
  fallbackIso: string
): Array<{ skill: string; timestamp: string }> {
  const trimmed = line.trim();
  if (!trimmed) return [];

  // Fast substring pre-filter (skips ~99.9% of lines before JSON.parse)
  if (agent === "claude") {
    if (!trimmed.includes('"Skill"') && !/SKILL\.md/i.test(trimmed)) return [];
  } else if (agent === "codex") {
    if (!/SKILL\.md/i.test(trimmed)) return [];
    // Skip developer catalog / world_state / session_meta lines immediately
    if (
      trimmed.includes('"role":"developer"') ||
      trimmed.includes('"role": "developer"') ||
      trimmed.includes('"type":"world_state"') ||
      trimmed.includes('"type":"session_meta"') ||
      trimmed.includes('"type":"compacted"')
    ) {
      return [];
    }
  } else if (agent === "agents") {
    if (!/SKILL\.md/i.test(trimmed) || !trimmed.includes("tool_calls")) return [];
  } else {
    return [];
  }

  let parsed: any;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }

  const hits: Array<{ skill: string; timestamp: string }> = [];

  if (agent === "claude") {
    const ts = typeof parsed.timestamp === "string" ? parsed.timestamp : fallbackIso;
    const content = parsed.message?.content;
    if (Array.isArray(content)) {
      for (const block of content) {
        if (block?.type !== "tool_use") continue;
        if (block.name === "Skill" && typeof block.input?.skill === "string") {
          const norm = normalizeSkillName(block.input.skill);
          if (norm) hits.push({ skill: norm, timestamp: ts });
        } else if (block.name === "Read" && typeof block.input?.file_path === "string") {
          for (const sk of extractSkillNamesFromPathText(block.input.file_path)) {
            hits.push({ skill: sk, timestamp: ts });
          }
        }
      }
    }
  } else if (agent === "codex") {
    if (parsed.type !== "response_item") return [];
    const payload = parsed.payload;
    if (!payload) return [];
    const ts = typeof parsed.timestamp === "string" ? parsed.timestamp : fallbackIso;
    if (payload.type === "function_call" || payload.type === "custom_tool_call") {
      const argStr =
        typeof payload.arguments === "string"
          ? payload.arguments
          : typeof payload.input === "string"
            ? payload.input
            : "";
      if (argStr && /SKILL\.md/i.test(argStr)) {
        // Normalize escaped backslashes from JSON-stringified tool arguments
        const unescaped = argStr.replace(/\\\\/g, "\\");
        for (const sk of extractSkillNamesFromPathText(unescaped)) {
          hits.push({ skill: sk, timestamp: ts });
        }
      }
    }
  } else if (agent === "agents") {
    if (parsed.type !== "PLANNER_RESPONSE" || !Array.isArray(parsed.tool_calls)) return [];
    const ts = typeof parsed.created_at === "string" ? parsed.created_at : fallbackIso;
    for (const call of parsed.tool_calls) {
      if (call?.name !== "read_file" && call?.name !== "view_file") continue;
      const rawPath = String(call.args?.Path ?? call.args?.AbsolutePath ?? call.args?.path ?? "");
      if (!rawPath) continue;
      const unescaped = rawPath.replace(/\\\\/g, "\\").replace(/^"+|"+$/g, "");
      for (const sk of extractSkillNamesFromPathText(unescaped)) {
        hits.push({ skill: sk, timestamp: ts });
      }
    }
  }

  return hits;
}

async function scanSingleJsonlFile(
  filePath: string,
  agent: AgentId,
  mtimeMs: number,
  size: number
): Promise<FileTelemetryRecord> {
  const hits: Record<string, { count: number; lastSeen: string | null }> = {};
  const fallbackIso = new Date(mtimeMs).toISOString();

  const stream = fs.createReadStream(filePath, { encoding: "utf8", highWaterMark: 128 * 1024 });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

  try {
    for await (const line of rl) {
      const extracted = extractSkillActivationsFromLine(agent, line, fallbackIso);
      for (const item of extracted) {
        const cur = hits[item.skill];
        if (!cur) {
          hits[item.skill] = { count: 1, lastSeen: item.timestamp };
        } else {
          cur.count++;
          if (!cur.lastSeen || item.timestamp > cur.lastSeen) {
            cur.lastSeen = item.timestamp;
          }
        }
      }
    }
  } catch {
    // Ignore transient file read errors while agent is writing
  } finally {
    rl.close();
    stream.destroy();
  }

  return { agent, mtimeMs, size, hits };
}

interface DiscoveredLogFile {
  filePath: string;
  agent: AgentId;
  mtimeMs: number;
  size: number;
}

function collectRecentLogFiles(paths: RuntimePaths, windowDays: number, nowMs: number): DiscoveredLogFile[] {
  const cutoff = nowMs - windowDays * 86_400_000;
  const out: DiscoveredLogFile[] = [];

  const walk = (
    root: string,
    agent: AgentId,
    matchFile: (name: string) => boolean,
    skipDirs: Set<string>
  ) => {
    if (!fs.existsSync(root)) return;
    const visit = (dir: string) => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (skipDirs.has(entry.name)) continue;
          visit(full);
        } else if (entry.isFile() && matchFile(entry.name)) {
          try {
            const st = fs.statSync(full);
            if (st.mtimeMs >= cutoff && st.size > 0) {
              out.push({ filePath: full, agent, mtimeMs: st.mtimeMs, size: st.size });
            }
          } catch {
            // ignore vanished temp files
          }
        }
      }
    };
    visit(root);
  };

  walk(path.join(paths.homeDir, ".claude", "projects"), "claude", (n) => n.endsWith(".jsonl"), new Set());
  walk(path.join(paths.homeDir, ".codex", "sessions"), "codex", (n) => n.endsWith(".jsonl"), new Set());
  walk(
    path.join(paths.homeDir, ".gemini", "antigravity", "brain"),
    "agents",
    (n) => n === "transcript.jsonl",
    new Set(["chunks", "browser_sandbox", "scratch"])
  );

  return out;
}

function aggregateTelemetryFromCache(
  cache: TelemetryCacheFile,
  windowDays: number,
  nowMs: number
): Record<string, SkillUsageStat> {
  const cutoff = nowMs - windowDays * 86_400_000;
  const bySkill: Record<string, SkillUsageStat> = {};

  for (const rec of Object.values(cache.files)) {
    if (rec.mtimeMs < cutoff) continue;
    for (const [skill, info] of Object.entries(rec.hits)) {
      if (info.count <= 0) continue;
      let stat = bySkill[skill];
      if (!stat) {
        stat = {
          skill,
          hits30d: 0,
          sessions30d: 0,
          hitsByAgent: {},
          lastSeen: null,
        };
        bySkill[skill] = stat;
      }
      stat.hits30d += info.count;
      stat.sessions30d += 1;
      stat.hitsByAgent[rec.agent] = (stat.hitsByAgent[rec.agent] ?? 0) + info.count;
      if (info.lastSeen && (!stat.lastSeen || info.lastSeen > stat.lastSeen)) {
        stat.lastSeen = info.lastSeen;
      }
    }
  }

  return bySkill;
}

/**
 * Fast synchronous read of cached local usage telemetry (zero log I/O).
 * Returns null if user hasn't run telemetry scan yet.
 */
export function readCachedTelemetry(
  paths: RuntimePaths,
  windowDays = 30
): { updatedAt: string; bySkill: Record<string, SkillUsageStat> } | null {
  if (!fs.existsSync(paths.telemetryCachePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(paths.telemetryCachePath, "utf8")) as TelemetryCacheFile;
    if (!parsed || typeof parsed.files !== "object") return null;
    const bySkill = aggregateTelemetryFromCache(parsed, windowDays, Date.now());
    return { updatedAt: parsed.updatedAt, bySkill };
  } catch {
    return null;
  }
}

/**
 * Incrementally scans local Agent session JSONL files (100% local, read-only on logs),
 * reusing mtime+size cache entries so repeat scans finish in milliseconds.
 */
export async function refreshLocalTelemetry(
  paths: RuntimePaths,
  options?: { windowDays?: number; concurrency?: number; nowMs?: number }
): Promise<TelemetrySummary> {
  const startedAt = Date.now();
  const windowDays = options?.windowDays ?? 30;
  const concurrency = Math.max(1, options?.concurrency ?? 4);
  const nowMs = options?.nowMs ?? Date.now();

  let prevFiles: Record<string, FileTelemetryRecord> = {};
  if (fs.existsSync(paths.telemetryCachePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(paths.telemetryCachePath, "utf8")) as TelemetryCacheFile;
      prevFiles = parsed.files ?? {};
    } catch {
      prevFiles = {};
    }
  }

  const recentFiles = collectRecentLogFiles(paths, windowDays, nowMs);
  const nextFiles: Record<string, FileTelemetryRecord> = {};
  const toScan: DiscoveredLogFile[] = [];
  let filesCached = 0;

  for (const f of recentFiles) {
    const cached = prevFiles[f.filePath];
    if (cached && cached.mtimeMs === f.mtimeMs && cached.size === f.size && cached.agent === f.agent) {
      nextFiles[f.filePath] = cached;
      filesCached++;
    } else {
      toScan.push(f);
    }
  }

  let cursor = 0;
  async function worker() {
    while (cursor < toScan.length) {
      const item = toScan[cursor++];
      const rec = await scanSingleJsonlFile(item.filePath, item.agent, item.mtimeMs, item.size);
      nextFiles[item.filePath] = rec;
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, toScan.length) }, () => worker()));

  const updatedAt = new Date(nowMs).toISOString();
  const cacheObj: TelemetryCacheFile = {
    version: 1,
    updatedAt,
    windowDays,
    files: nextFiles,
  };

  fs.mkdirSync(paths.stateDir, { recursive: true });
  fs.writeFileSync(paths.telemetryCachePath, JSON.stringify(cacheObj) + "\n", "utf8");

  const bySkill = aggregateTelemetryFromCache(cacheObj, windowDays, nowMs);
  return {
    updatedAt,
    windowDays,
    filesScanned: toScan.length,
    filesCached,
    durationMs: Date.now() - startedAt,
    bySkill,
  };
}
