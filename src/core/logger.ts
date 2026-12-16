import fs from "node:fs";
import path from "node:path";
import type { RuntimePaths } from "./paths.js";

export type LogLevel = "info" | "warn" | "error";

let logFilePath: string | null = null;
const MAX_LOG_BYTES = 2 * 1024 * 1024;
const MAX_BACKUPS = 2;

export function initLogger(paths: RuntimePaths): string {
  logFilePath = path.join(paths.stateDir, "logs", "skill-master.log");
  rotateIfNeeded();
  return logFilePath;
}

export function getLogFilePath(): string | null {
  return logFilePath;
}

export function resetLoggerForTests(): void {
  logFilePath = null;
}

function rotateIfNeeded(): void {
  if (!logFilePath) return;
  try {
    const stat = fs.statSync(logFilePath);
    if (stat.size <= MAX_LOG_BYTES) return;
    for (let i = MAX_BACKUPS - 1; i >= 1; i--) {
      const src = `${logFilePath}.${i}`;
      const dst = `${logFilePath}.${i + 1}`;
      if (fs.existsSync(src)) fs.renameSync(src, dst);
    }
    fs.renameSync(logFilePath, `${logFilePath}.1`);
  } catch {
    // best-effort rotation; logging must never crash the caller
  }
}

/**
 * Append one JSON-line log record. No-op until initLogger() has been called
 * (CLI main / Web server startup), so unit tests using temp homes stay hermetic.
 * Never throws.
 */
export function logEvent(
  level: LogLevel,
  scope: string,
  message: string,
  context?: Record<string, unknown>
): void {
  if (!logFilePath) return;
  try {
    fs.mkdirSync(path.dirname(logFilePath), { recursive: true });
    rotateIfNeeded();
    const record: Record<string, unknown> = {
      ts: new Date().toISOString(),
      level,
      scope,
      message,
    };
    if (context && Object.keys(context).length > 0) record.context = context;
    fs.appendFileSync(logFilePath, JSON.stringify(record) + "\n", "utf8");
  } catch {
    // logging must never crash the caller
  }
}

export function logInfo(scope: string, message: string, context?: Record<string, unknown>): void {
  logEvent("info", scope, message, context);
}

export function logWarn(scope: string, message: string, context?: Record<string, unknown>): void {
  logEvent("warn", scope, message, context);
}

export function logError(scope: string, message: string, context?: Record<string, unknown>): void {
  logEvent("error", scope, message, context);
}

export function describeError(err: unknown): Record<string, unknown> {
  if (err instanceof Error) {
    return {
      name: err.name,
      message: err.message,
      stack: err.stack ? err.stack.slice(0, 2000) : undefined,
    };
  }
  return { message: String(err) };
}
