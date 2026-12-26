import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AgentId, DailyUsageBucket, SkillUsageStat, TelemetrySummary } from "../types.js";
import type { RuntimePaths } from "./paths.js";
import { writeFileAtomicSync } from "./atomic-write.js";

interface SkillHitBucket {
  count: number;
  lastSeen: string | null;
}

interface FileTelemetryRecord {
  agent: AgentId;
  mtimeMs: number;
  size: number;
  /** Byte offset immediately after the last newline-terminated line committed to hits/daily. */
  offset?: number;
  /** SHA-256 (16 hex chars) of the first prefixLen bytes, to detect in-place rewrites. */
  prefixHash?: string;
  prefixLen?: number;
  /** SHA-256 (16 hex chars) of up to 1 KiB immediately preceding `offset` (when offset > prefixLen). */
  preOffsetHash?: string;
  preOffsetLen?: number;
  /** True if any hit in this file lacked an explicit timestamp and fell back to file mtime. */
  hasFallbackTs?: boolean;
  hits: Record<string, SkillHitBucket>;
  daily?: Record<string, Record<string, number>>; // YYYY-MM-DD -> skill -> count
  /** Hits from a non-empty unterminated trailing line after `offset` (replaced on next append). */
  tailHits?: Record<string, SkillHitBucket>;
  tailDaily?: Record<string, Record<string, number>>;
}

interface TelemetryCacheFile {
  version: 2 | 3;
  updatedAt: string;
  windowDays: number;
  files: Record<string, FileTelemetryRecord>;
}

const PREFIX_FINGERPRINT_BYTES = 4096;
const PRE_OFFSET_FINGERPRINT_BYTES = 1024;
const SCAN_CHUNK_BYTES = 256 * 1024;
const NEEDLE_CLAUDE_SKILL = Buffer.from('"Skill"');
const NEEDLE_DOT_M_LOWER = Buffer.from(".m");
const NEEDLE_DOT_M_UPPER = Buffer.from(".M");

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

function findNextSkillMdAnchor(
  buf: Buffer,
  searchFrom: number,
  end: number,
  state?: { nextLo: number; nextHi: number }
): number {
  let pos = Math.max(searchFrom + 5, 5);
  let lo = state ? state.nextLo : -2;
  let hi = state ? state.nextHi : -2;

  while (pos <= end - 3) {
    if (lo === -2 || (lo !== -1 && lo < pos)) {
      lo = buf.indexOf(NEEDLE_DOT_M_LOWER, pos);
      if (lo >= end) lo = -1;
    }
    if (hi === -2 || (hi !== -1 && hi < pos)) {
      hi = buf.indexOf(NEEDLE_DOT_M_UPPER, pos);
      if (hi >= end) hi = -1;
    }

    let idx: number;
    if (lo === -1) {
      idx = hi;
    } else if (hi === -1) {
      idx = lo;
    } else {
      idx = lo < hi ? lo : hi;
    }

    if (idx === -1 || idx + 2 >= end) {
      if (state) {
        state.nextLo = -1;
        state.nextHi = -1;
      }
      return -1;
    }

    if (
      (buf[idx - 5] | 0x20) === 0x73 && // s
      (buf[idx - 4] | 0x20) === 0x6b && // k
      (buf[idx - 3] | 0x20) === 0x69 && // i
      (buf[idx - 2] | 0x20) === 0x6c && // l
      (buf[idx - 1] | 0x20) === 0x6c && // l
      (buf[idx + 2] | 0x20) === 0x64    // d
    ) {
      if (state) {
        state.nextLo = lo;
        state.nextHi = hi;
      }
      return idx;
    }
    pos = idx + 1;
  }

  if (state) {
    state.nextLo = -1;
    state.nextHi = -1;
  }
  return -1;
}

/**
 * Exact ASCII case-insensitive check for "skill.md" inside a raw UTF-8 Buffer
 * using native C++ Buffer.indexOf on the 2-byte anchors ".m" / ".M".
 * 100% equivalent to /SKILL\.md/i across all 128 ASCII case combinations.
 */
function bufferContainsSkillMdAsciiI(buf: Buffer): boolean {
  return findNextSkillMdAnchor(buf, 0, buf.length) !== -1;
}

function bufferMayContainActivation(agent: AgentId, buf: Buffer): boolean {
  if (agent === "claude") {
    return buf.indexOf(NEEDLE_CLAUDE_SKILL) !== -1 || bufferContainsSkillMdAsciiI(buf);
  }
  if (agent === "codex" || agent === "agents") {
    return bufferContainsSkillMdAsciiI(buf);
  }
  return false;
}

/**
 * Strictly O(N) needle-jump scanner inside buf[start..end) using native C++
 * Buffer.indexOf, expanding only around matching lines instead of splitting every line.
 * Guarantees each matching line is emitted at most once in strict ascending order.
 */
function scanMatchingLinesInSlice(
  agent: AgentId,
  buf: Buffer,
  start: number,
  end: number,
  onLine: (lineBuf: Buffer) => void
): void {
  if (agent !== "claude" && agent !== "codex" && agent !== "agents") return;
  let searchPos = start;
  const mdState = { nextLo: -2, nextHi: -2 };
  let nextSk = agent === "claude" ? -2 : -1;

  while (searchPos < end) {
    const mdPos = findNextSkillMdAnchor(buf, searchPos, end, mdState);
    if (nextSk === -2 || (nextSk !== -1 && nextSk < searchPos)) {
      nextSk = buf.indexOf(NEEDLE_CLAUDE_SKILL, searchPos);
      if (nextSk >= end) nextSk = -1;
    }

    let hitPos = mdPos;
    if (nextSk !== -1 && (hitPos === -1 || nextSk < hitPos)) {
      hitPos = nextSk;
    }
    if (hitPos === -1) break;

    const prevLF = buf.lastIndexOf(0x0a, hitPos);
    const prevCR = buf.lastIndexOf(0x0d, hitPos);
    const prevBrk = prevLF > prevCR ? prevLF : prevCR;
    const lineStart = prevBrk >= start ? prevBrk + 1 : start;

    const nextBrk = findNextLineBreak(buf, hitPos);
    const lineEnd = nextBrk === -1 || nextBrk >= end ? end : nextBrk;

    if (lineEnd > lineStart) {
      onLine(buf.subarray(lineStart, lineEnd));
    }

    if (nextBrk === -1 || nextBrk >= end) break;
    if (buf[nextBrk] === 0x0d && nextBrk + 1 < end && buf[nextBrk + 1] === 0x0a) {
      searchPos = nextBrk + 2;
    } else {
      searchPos = nextBrk + 1;
    }
  }
}

function findNextLineBreak(buf: Buffer, from: number): number {
  const lf = buf.indexOf(0x0a, from);
  const cr = buf.indexOf(0x0d, from);
  if (lf === -1) return cr;
  if (cr === -1) return lf;
  return cr < lf ? cr : lf;
}

function hashPrefixBytes(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex").slice(0, 16);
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

function recordHitsIntoBuckets(
  extracted: Array<{ skill: string; timestamp: string }>,
  hits: Record<string, SkillHitBucket>,
  daily: Record<string, Record<string, number>>
): void {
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

function cloneHitsMap(src: Record<string, SkillHitBucket>): Record<string, SkillHitBucket> {
  const out: Record<string, SkillHitBucket> = {};
  for (const [k, v] of Object.entries(src)) {
    out[k] = { count: v.count, lastSeen: v.lastSeen };
  }
  return out;
}

function cloneDailyMap(
  src?: Record<string, Record<string, number>>
): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  if (!src) return out;
  for (const [day, skills] of Object.entries(src)) {
    out[day] = { ...skills };
  }
  return out;
}

async function scanJsonlRange(
  filePath: string,
  agent: AgentId,
  mtimeMs: number,
  size: number,
  prev?: FileTelemetryRecord
): Promise<FileTelemetryRecord> {
  const fallbackIso = new Date(mtimeMs).toISOString();
  const sentinelFallback = "__SM_FALLBACK_TS__";

  let fh: fs.promises.FileHandle | null = null;
  try {
    fh = await fs.promises.open(filePath, "r");

    // Check if we can safely do an incremental append-only tail scan from prev.offset
    let startOffset = 0;
    let hits: Record<string, SkillHitBucket> = {};
    let daily: Record<string, Record<string, number>> = {};
    let prefixHash: string | undefined;
    let prefixLen = 0;
    let hasFallbackTs = false;

    const canTryIncremental =
      prev !== undefined &&
      prev.agent === agent &&
      !prev.hasFallbackTs &&
      typeof prev.offset === "number" &&
      prev.offset >= 0 &&
      prev.offset <= prev.size &&
      size >= prev.size &&
      typeof prev.prefixHash === "string" &&
      typeof prev.prefixLen === "number" &&
      prev.prefixLen > 0 &&
      size >= prev.prefixLen;

    if (canTryIncremental && prev) {
      const checkBuf = Buffer.allocUnsafe(prev.prefixLen!);
      const { bytesRead } = await fh.read(checkBuf, 0, prev.prefixLen!, 0);
      let fingerprintOk =
        bytesRead === prev.prefixLen && hashPrefixBytes(checkBuf) === prev.prefixHash;

      if (
        fingerprintOk &&
        prev.preOffsetHash &&
        typeof prev.preOffsetLen === "number" &&
        prev.preOffsetLen > 0 &&
        prev.offset! >= prev.preOffsetLen
      ) {
        const preBuf = Buffer.allocUnsafe(prev.preOffsetLen);
        const preRead = await fh.read(preBuf, 0, prev.preOffsetLen, prev.offset! - prev.preOffsetLen);
        fingerprintOk =
          preRead.bytesRead === prev.preOffsetLen && hashPrefixBytes(preBuf) === prev.preOffsetHash;
      }

      if (fingerprintOk) {
        startOffset = prev.offset!;
        hits = cloneHitsMap(prev.hits);
        daily = cloneDailyMap(prev.daily);
        prefixHash = prev.prefixHash;
        prefixLen = prev.prefixLen!;
        // If file grew past initial small prefixLen (< 4 KiB), refresh prefix fingerprint up to 4 KiB
        const targetPrefixLen = Math.min(size, PREFIX_FINGERPRINT_BYTES);
        if (targetPrefixLen > prefixLen) {
          const fullPrefixBuf = Buffer.allocUnsafe(targetPrefixLen);
          const pr = await fh.read(fullPrefixBuf, 0, targetPrefixLen, 0);
          prefixLen = pr.bytesRead;
          prefixHash = hashPrefixBytes(fullPrefixBuf.subarray(0, pr.bytesRead));
        }
      }
    }

    const chunkBuf = Buffer.allocUnsafe(SCAN_CHUNK_BYTES);
    const prefixPieces: Buffer[] = [];
    let prefixCollected = 0;

    let filePos = startOffset;
    let committedOffset = startOffset;
    let pendingParts: Buffer[] = [];
    let pendingLen = 0;
    let pendingLineStartOffset = startOffset;
    let prevEndedWithCR = false;

    const processCompleteLine = (
      lineBuf: Buffer,
      targetHits: Record<string, SkillHitBucket>,
      targetDaily: Record<string, Record<string, number>>
    ) => {
      if (lineBuf.length === 0) return;
      if (!bufferMayContainActivation(agent, lineBuf)) return;
      const lineStr = lineBuf.toString("utf8");
      const extracted = extractSkillActivationsFromLine(agent, lineStr, sentinelFallback);
      if (extracted.length === 0) return;
      for (const item of extracted) {
        if (item.timestamp === sentinelFallback) {
          item.timestamp = fallbackIso;
          hasFallbackTs = true;
        }
      }
      recordHitsIntoBuckets(extracted, targetHits, targetDaily);
    };

    const flushPending = (
      targetHits: Record<string, SkillHitBucket>,
      targetDaily: Record<string, Record<string, number>>
    ) => {
      if (pendingParts.length === 0) return;
      const combined = pendingParts.length === 1 ? pendingParts[0] : Buffer.concat(pendingParts, pendingLen);
      pendingParts = [];
      pendingLen = 0;
      processCompleteLine(combined, targetHits, targetDaily);
    };

    while (true) {
      const { bytesRead } = await fh.read(chunkBuf, 0, SCAN_CHUNK_BYTES, filePos);
      if (bytesRead === 0) break;

      const view = chunkBuf.subarray(0, bytesRead);

      if (startOffset === 0 && !prefixHash && prefixCollected < PREFIX_FINGERPRINT_BYTES) {
        const need = Math.min(bytesRead, PREFIX_FINGERPRINT_BYTES - prefixCollected);
        prefixPieces.push(Buffer.from(view.subarray(0, need)));
        prefixCollected += need;
        if (prefixCollected >= PREFIX_FINGERPRINT_BYTES) {
          const pbuf = prefixPieces.length === 1 ? prefixPieces[0] : Buffer.concat(prefixPieces, prefixCollected);
          prefixHash = hashPrefixBytes(pbuf);
          prefixLen = pbuf.length;
          prefixPieces.length = 0;
        }
      }

      let cursor = 0;
      if (prevEndedWithCR) {
        prevEndedWithCR = false;
        if (view[0] === 0x0a) {
          // LF completes the CRLF from the end of the previous chunk
          cursor = 1;
          committedOffset = filePos + 1;
          pendingLineStartOffset = filePos + 1;
        } else {
          // Bare CR ended the previous line right at filePos
          committedOffset = filePos;
          pendingLineStartOffset = filePos;
        }
      }

      // If a pending partial line exists from the previous chunk, finish it at the first line break
      if (pendingParts.length > 0) {
        const brk = findNextLineBreak(view, cursor);
        if (brk === -1) {
          pendingParts.push(Buffer.from(view.subarray(cursor)));
          pendingLen += bytesRead - cursor;
          filePos += bytesRead;
          continue;
        }
        if (brk > cursor) {
          pendingParts.push(Buffer.from(view.subarray(cursor, brk)));
          pendingLen += brk - cursor;
        }
        flushPending(hits, daily);

        if (view[brk] === 0x0d) {
          if (brk + 1 < bytesRead) {
            cursor = view[brk + 1] === 0x0a ? brk + 2 : brk + 1;
            committedOffset = filePos + cursor;
            pendingLineStartOffset = committedOffset;
          } else {
            // CR at exact chunk boundary; wait for next chunk to check for LF
            prevEndedWithCR = true;
            committedOffset = filePos + bytesRead;
            pendingLineStartOffset = committedOffset;
            filePos += bytesRead;
            continue;
          }
        } else {
          cursor = brk + 1;
          committedOffset = filePos + cursor;
          pendingLineStartOffset = committedOffset;
        }
      }

      // Now pendingParts is empty; locate the last line break in view[cursor..bytesRead)
      const lastLF = view.lastIndexOf(0x0a);
      const lastCR = view.lastIndexOf(0x0d);
      const lastBrk = lastLF > lastCR ? lastLF : lastCR;

      if (lastBrk < cursor) {
        // No line break in the remainder of this chunk: carry entire slice to next chunk
        if (cursor < bytesRead) {
          pendingParts.push(Buffer.from(view.subarray(cursor)));
          pendingLen += bytesRead - cursor;
        }
        filePos += bytesRead;
        continue;
      }

      // Interior slice contains only complete lines ending at or before lastBrk
      let interiorEnd: number;
      if (view[lastBrk] === 0x0d && lastBrk === bytesRead - 1) {
        // Bare CR at the very end of the chunk
        interiorEnd = lastBrk + 1;
        prevEndedWithCR = true;
      } else {
        interiorEnd = lastBrk + 1;
      }

      // FAST PATH: jump directly to needle hits inside view[cursor..interiorEnd)
      // without splitting or allocating non-matching lines.
      scanMatchingLinesInSlice(agent, view, cursor, interiorEnd, (lineBuf) => {
        const lineStr = lineBuf.toString("utf8");
        const extracted = extractSkillActivationsFromLine(agent, lineStr, sentinelFallback);
        if (extracted.length === 0) return;
        for (const item of extracted) {
          if (item.timestamp === sentinelFallback) {
            item.timestamp = fallbackIso;
            hasFallbackTs = true;
          }
        }
        recordHitsIntoBuckets(extracted, hits, daily);
      });

      committedOffset = filePos + interiorEnd;
      pendingLineStartOffset = committedOffset;

      if (interiorEnd < bytesRead) {
        pendingParts.push(Buffer.from(view.subarray(interiorEnd)));
        pendingLen += bytesRead - interiorEnd;
      }

      filePos += bytesRead;
    }

    // Finalize small-file prefix hash (< 4 KiB)
    if (startOffset === 0 && !prefixHash && prefixCollected > 0) {
      const pbuf = prefixPieces.length === 1 ? prefixPieces[0] : Buffer.concat(prefixPieces, prefixCollected);
      prefixHash = hashPrefixBytes(pbuf);
      prefixLen = pbuf.length;
    }

    // Handle any non-empty unterminated trailing line after the last newline separately so
    // future appends resume cleanly from committedOffset without double-counting the tail.
    let tailHits: Record<string, SkillHitBucket> | undefined;
    let tailDaily: Record<string, Record<string, number>> | undefined;
    if (pendingParts.length > 0) {
      const th: Record<string, SkillHitBucket> = {};
      const td: Record<string, Record<string, number>> = {};
      flushPending(th, td);
      if (Object.keys(th).length > 0) {
        tailHits = th;
        tailDaily = td;
      }
      void pendingLineStartOffset;
    }

    // Capture a 1 KiB fingerprint right before committedOffset (when beyond prefixLen)
    let preOffsetHash: string | undefined;
    let preOffsetLen: number | undefined;
    if (committedOffset > prefixLen) {
      const len = Math.min(PRE_OFFSET_FINGERPRINT_BYTES, committedOffset);
      const preBuf = Buffer.allocUnsafe(len);
      const pr = await fh.read(preBuf, 0, len, committedOffset - len);
      if (pr.bytesRead === len) {
        preOffsetHash = hashPrefixBytes(preBuf);
        preOffsetLen = len;
      }
    }

    return {
      agent,
      mtimeMs,
      size,
      offset: committedOffset,
      prefixHash,
      prefixLen,
      ...(preOffsetHash ? { preOffsetHash, preOffsetLen } : {}),
      ...(hasFallbackTs ? { hasFallbackTs: true } : {}),
      hits,
      daily,
      ...(tailHits ? { tailHits, tailDaily } : {}),
    };
  } catch {
    // Ignore transient file read errors while agent is writing
    return { agent, mtimeMs, size, offset: 0, hits: {}, daily: {} };
  } finally {
    if (fh) {
      await fh.close().catch(() => {});
    }
  }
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

  const maybePush = (full: string, agent: AgentId) => {
    try {
      const st = fs.statSync(full);
      if (st.isFile() && st.mtimeMs >= cutoff && st.size > 0) {
        out.push({ filePath: full, agent, mtimeMs: st.mtimeMs, size: st.size });
      }
    } catch {
      // missing or vanished temp file
    }
  };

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
          maybePush(full, agent);
        }
      }
    };
    visit(root);
  };

  walk(path.join(paths.homeDir, ".claude", "projects"), "claude", (n) => n.endsWith(".jsonl"), new Set());
  walk(path.join(paths.homeDir, ".codex", "sessions"), "codex", (n) => n.endsWith(".jsonl"), new Set());

  // Targeted Antigravity discovery: transcript.jsonl lives at
  // ~/.gemini/antigravity/brain/<conv>/.system_generated/logs/transcript.jsonl
  // (plus direct <conv>/transcript.jsonl or root transcript.jsonl fallback).
  // Avoids recursively traversing thousands of unrelated artifact/media directories.
  const brainRoot = path.join(paths.homeDir, ".gemini", "antigravity", "brain");
  if (fs.existsSync(brainRoot)) {
    let convEntries: fs.Dirent[];
    try {
      convEntries = fs.readdirSync(brainRoot, { withFileTypes: true });
    } catch {
      convEntries = [];
    }
    const skipTop = new Set(["chunks", "browser_sandbox", "scratch"]);
    for (const entry of convEntries) {
      if (entry.isFile() && entry.name === "transcript.jsonl") {
        maybePush(path.join(brainRoot, entry.name), "agents");
        continue;
      }
      if (!entry.isDirectory() || skipTop.has(entry.name)) continue;
      const convDir = path.join(brainRoot, entry.name);
      maybePush(path.join(convDir, ".system_generated", "logs", "transcript.jsonl"), "agents");
      maybePush(path.join(convDir, "transcript.jsonl"), "agents");
    }
  }

  return out;
}

function mergeRecordHits(
  rec: FileTelemetryRecord
): Record<string, SkillHitBucket> {
  if (!rec.tailHits) return rec.hits;
  const merged = cloneHitsMap(rec.hits);
  for (const [skill, info] of Object.entries(rec.tailHits)) {
    const cur = merged[skill];
    if (!cur) {
      merged[skill] = { count: info.count, lastSeen: info.lastSeen };
    } else {
      cur.count += info.count;
      if (info.lastSeen && (!cur.lastSeen || info.lastSeen > cur.lastSeen)) {
        cur.lastSeen = info.lastSeen;
      }
    }
  }
  return merged;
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

  const addDailySource = (
    agent: AgentId,
    dailyMap?: Record<string, Record<string, number>>
  ) => {
    if (!dailyMap) return;
    for (const [dayKey, skillMap] of Object.entries(dailyMap)) {
      const bucket = dayBuckets.get(dayKey);
      if (!bucket) continue;
      for (const [skill, cnt] of Object.entries(skillMap)) {
        if (cnt <= 0) continue;
        bucket.total += cnt;
        bucket.byAgent[agent] = (bucket.byAgent[agent] ?? 0) + cnt;
        bucket.skills[skill] = (bucket.skills[skill] ?? 0) + cnt;
      }
    }
  };

  for (const rec of Object.values(cache.files)) {
    if (rec.mtimeMs < cutoff) continue;
    const effectiveHits = mergeRecordHits(rec);
    for (const [skill, info] of Object.entries(effectiveHits)) {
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

    addDailySource(rec.agent, rec.daily);
    addDailySource(rec.agent, rec.tailDaily);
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
 * reusing mtime+size cache entries and performing prefix-verified byte-offset tail scans
 * on growing append-only logs.
 */
export async function refreshLocalTelemetry(
  paths: RuntimePaths,
  options?: { windowDays?: number; concurrency?: number; nowMs?: number }
): Promise<TelemetrySummary> {
  const startedAt = Date.now();
  const windowDays = options?.windowDays ?? 30;
  const concurrency = Math.max(1, options?.concurrency ?? 8);
  const nowMs = options?.nowMs ?? Date.now();

  let prevFiles: Record<string, FileTelemetryRecord> = {};
  if (fs.existsSync(paths.telemetryCachePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(paths.telemetryCachePath, "utf8")) as Partial<TelemetryCacheFile>;
      // Reuse both v2 and v3 cache entries that include daily buckets
      if ((parsed.version === 2 || parsed.version === 3) && parsed.files) {
        prevFiles = parsed.files;
      }
    } catch {
      prevFiles = {};
    }
  }

  const recentFiles = collectRecentLogFiles(paths, windowDays, nowMs);
  const nextFiles: Record<string, FileTelemetryRecord> = {};
  const toScan: Array<{ file: DiscoveredLogFile; prev?: FileTelemetryRecord }> = [];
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
      toScan.push({ file: f, prev: cached });
    }
  }

  let cursor = 0;
  async function worker() {
    while (cursor < toScan.length) {
      const { file, prev } = toScan[cursor++];
      const rec = await scanJsonlRange(file.filePath, file.agent, file.mtimeMs, file.size, prev);
      nextFiles[file.filePath] = rec;
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, toScan.length) }, () => worker()));

  const updatedAt = new Date(nowMs).toISOString();
  const cacheObj: TelemetryCacheFile = {
    version: 3,
    updatedAt,
    windowDays,
    files: nextFiles,
  };

  writeFileAtomicSync(paths.telemetryCachePath, JSON.stringify(cacheObj) + "\n");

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
