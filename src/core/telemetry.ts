import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import type { AgentId, DailyUsageBucket, SkillUsageStat, TelemetrySummary } from "../types.js";
import type { RuntimePaths } from "./paths.js";

interface FileTelemetryRecord {
  agent: AgentId;
  mtimeMs: number;
  size: number;
  hits: Record<string, { count: number; lastSeen: string | null }>;
  daily?: Record<string, Record<string, number>>; // YYYY-MM-DD -> skill -> count
}

interface TelemetryCacheFile {
  version: 2;
  updatedAt: string;
  windowDays: number;
  files: Record<string, FileTelemetryRecord>;
}

function toLocalDateKey(isoOrMs: string | number): string {
  const d = new Date(isoOrMs);
  if (Number.isNaN(d.getTime())) return new Date().toISOString().slice(0, 10);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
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
  const daily: Record<string, Record<string, number>> = {};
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
        const dayKey = toLocalDateKey(item.timestamp);
        const dayMap = daily[dayKey] ?? (daily[dayKey] = {});
        dayMap[item.skill] = (dayMap[item.skill] ?? 0) + 1;
      }
    }
  } catch {
    // Ignore transient file read errors while agent is writing
  } finally {
    rl.close();
    stream.destroy();
  }

  return { agent, mtimeMs, size, hits, daily };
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
): {
  bySkill: Record<string, SkillUsageStat>;
  totalHits: number;
  byAgentTotal: Partial<Record<AgentId, number>>;
  daily: DailyUsageBucket[];
} {
  const cutoff = nowMs - windowDays * 86_400_000;
  const bySkill: Record<string, SkillUsageStat> = {};
  const byAgentTotal: Partial<Record<AgentId, number>> = {};
  let totalHits = 0;

  // Pre-build contiguous windowDays calendar buckets (oldest -> today)
  const dayBuckets = new Map<
    string,
    { total: number; byAgent: Partial<Record<AgentId, number>>; skills: Record<string, number> }
  >();
  for (let i = windowDays - 1; i >= 0; i--) {
    const key = toLocalDateKey(nowMs - i * 86_400_000);
    dayBuckets.set(key, { total: 0, byAgent: {}, skills: {} });
  }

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
      totalHits += info.count;
      byAgentTotal[rec.agent] = (byAgentTotal[rec.agent] ?? 0) + info.count;
    }

    if (rec.daily) {
      for (const [dayKey, skillMap] of Object.entries(rec.daily)) {
        const bucket = dayBuckets.get(dayKey);
        if (!bucket) continue;
        for (const [skill, cnt] of Object.entries(skillMap)) {
          if (cnt <= 0) continue;
          bucket.total += cnt;
          bucket.byAgent[rec.agent] = (bucket.byAgent[rec.agent] ?? 0) + cnt;
          bucket.skills[skill] = (bucket.skills[skill] ?? 0) + cnt;
        }
      }
    }
  }

  const daily: DailyUsageBucket[] = Array.from(dayBuckets.entries()).map(([date, b]) => ({
    date,
    total: b.total,
    byAgent: b.byAgent,
    topSkills: Object.entries(b.skills)
      .map(([skill, count]) => ({ skill, count }))
      .sort((a, b2) => b2.count - a.count || a.skill.localeCompare(b2.skill))
      .slice(0, 8),
  }));

  return { bySkill, totalHits, byAgentTotal, daily };
}

/**
 * Fast synchronous read of cached local usage telemetry (zero log I/O).
 * Returns null if user hasn't run telemetry scan yet.
 */
export function readCachedTelemetry(
  paths: RuntimePaths,
  windowDays = 30
): {
  updatedAt: string;
  windowDays: number;
  totalHits: number;
  byAgentTotal: Partial<Record<AgentId, number>>;
  daily: DailyUsageBucket[];
  bySkill: Record<string, SkillUsageStat>;
} | null {
  if (!fs.existsSync(paths.telemetryCachePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(paths.telemetryCachePath, "utf8")) as TelemetryCacheFile;
    if (!parsed || typeof parsed.files !== "object") return null;
    const agg = aggregateTelemetryFromCache(parsed, windowDays, Date.now());
    return {
      updatedAt: parsed.updatedAt,
      windowDays: parsed.windowDays ?? windowDays,
      ...agg,
    };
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
      const parsed = JSON.parse(fs.readFileSync(paths.telemetryCachePath, "utf8")) as Partial<TelemetryCacheFile>;
      // Only reuse cache entries that already include v2 daily buckets
      if (parsed.version === 2 && parsed.files) {
        prevFiles = parsed.files;
      }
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
    if (
      cached &&
      cached.mtimeMs === f.mtimeMs &&
      cached.size === f.size &&
      cached.agent === f.agent &&
      cached.daily
    ) {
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
    version: 2,
    updatedAt,
    windowDays,
    files: nextFiles,
  };

  fs.mkdirSync(paths.stateDir, { recursive: true });
  fs.writeFileSync(paths.telemetryCachePath, JSON.stringify(cacheObj) + "\n", "utf8");

  const agg = aggregateTelemetryFromCache(cacheObj, windowDays, nowMs);
  return {
    updatedAt,
    windowDays,
    filesScanned: toScan.length,
    filesCached,
    durationMs: Date.now() - startedAt,
    totalHits: agg.totalHits,
    byAgentTotal: agg.byAgentTotal,
    daily: agg.daily,
    bySkill: agg.bySkill,
  };
}
