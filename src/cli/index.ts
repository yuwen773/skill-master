#!/usr/bin/env node
import { exec } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";

// Silence Node 22 experimental SQLite warning so global `skill-master` / `sm` needs no --no-warnings flag
const _origEmitWarning = process.emitWarning.bind(process);
process.emitWarning = ((warning: unknown, ...args: unknown[]) => {
  const msg = typeof warning === "string" ? warning : (warning as { message?: string })?.message ?? "";
  if (msg.includes("SQLite is an experimental")) return;
  return (_origEmitWarning as (...a: unknown[]) => void)(warning, ...args);
}) as typeof process.emitWarning;

import type { AgentId, UpdateChannel } from "../types.js";
import { getKnownAgentIds, getRuntimePaths, normalizePathForCompare, type RuntimePaths } from "../core/paths.js";
import { describeError, getLogFilePath, initLogger, logError, logWarn } from "../core/logger.js";
import { SKILL_MASTER_VERSION } from "../version.js";

const BOOLEAN_FLAGS = new Set([
  "yes",
  "dry-run",
  "force",
  "json",
  "all",
  "overwrite",
  "no-open",
  "interactive",
  "help",
  "version",
  "strict",
  "fix",
]);

const VALUE_FLAGS = new Set(["home", "port", "agent", "status", "name", "subpath", "branch", "days", "from", "to"]);

const ALL_FLAGS = [...BOOLEAN_FLAGS, ...VALUE_FLAGS];

function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
  }
  return dp[a.length][b.length];
}

function unknownFlagError(key: string): Error {
  const suggestions = ALL_FLAGS.filter(
    (f) => f.startsWith(key) || key.startsWith(f) || editDistance(f, key) <= 2
  ).slice(0, 3);
  const hint = suggestions.length > 0 ? ` 你是不是想写 --${suggestions.join(" / --")}？` : "";
  return new Error(`未知参数 --${key}。${hint}可用参数：${ALL_FLAGS.map((f) => `--${f}`).join(", ")}`);
}

function parseBooleanValue(key: string, raw: string): boolean {
  const v = raw.trim().toLowerCase();
  if (v === "true" || v === "1" || v === "yes") return true;
  if (v === "false" || v === "0" || v === "no") return false;
  throw new Error(`参数 --${key} 是布尔开关，不能带值 "${raw}"（可用 --${key}=true/false）。`);
}

export function parseArgs(argv: string[]) {
  const flags: Record<string, string | boolean> = {};
  const positional: string[] = [];
  let onlyPositional = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (onlyPositional) {
      positional.push(a);
      continue;
    }
    if (a === "--") {
      onlyPositional = true;
      continue;
    }
    if (a === "-i") {
      flags.interactive = true;
    } else if (a === "-h") {
      flags.help = true;
    } else if (a === "-v") {
      flags.version = true;
    } else if (a.startsWith("-") && a !== "-") {
      if (!a.startsWith("--")) {
        throw new Error(`未知参数 ${a}。可用参数：${ALL_FLAGS.map((f) => `--${f}`).join(", ")}（短参数仅 -i/-h/-v）`);
      }
      const eqIdx = a.indexOf("=");
      const key = (eqIdx >= 0 ? a.slice(2, eqIdx) : a.slice(2)).trim();
      const inlineValue = eqIdx >= 0 ? a.slice(eqIdx + 1) : undefined;
      if (!key) throw new Error(`未知参数 ${a}。`);
      if (BOOLEAN_FLAGS.has(key)) {
        flags[key] = inlineValue === undefined ? true : parseBooleanValue(key, inlineValue);
        continue;
      }
      if (!VALUE_FLAGS.has(key)) {
        throw unknownFlagError(key);
      }
      if (inlineValue !== undefined) {
        flags[key] = inlineValue;
        continue;
      }
      const next = argv[i + 1];
      if (next === undefined || (next.startsWith("--") && next.length > 2)) {
        throw new Error(`参数 --${key} 缺少值。`);
      }
      flags[key] = next;
      i++;
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

export function parseAgentsFlag(raw: string | boolean | undefined, paths: RuntimePaths): AgentId[] | undefined {
  if (raw === undefined) return undefined;
  const known = getKnownAgentIds(paths);
  const knownSet = new Set(known);
  const available = known.join(", ");
  if (typeof raw !== "string") {
    throw new Error(`--agent 缺少 Agent ID。可用 Agent ID：${available}`);
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error(`--agent 不能为空。可用 Agent ID：${available}`);
  }
  const parts = trimmed.split(",").map((x) => x.trim().toLowerCase());
  const invalid = parts.filter((x) => !x || !knownSet.has(x));
  if (invalid.length > 0) {
    throw new Error(
      `未知的 Agent ID：${invalid.map((x) => x || "(空)").join(", ")}。可用 Agent ID：${available}`
    );
  }
  return Array.from(new Set(parts)) as AgentId[];
}

function bannerText(): string {
  const color = Boolean(process.stdout.isTTY);
  const indigo = color ? "\x1b[38;2;91;108;255m" : "";
  const peach = color ? "\x1b[38;2;255;158;138m" : "";
  const bold = color ? "\x1b[1m" : "";
  const dim = color ? "\x1b[2m" : "";
  const reset = color ? "\x1b[0m" : "";

  return `
  ${indigo}╭──────────────────────────────────────────────────────────╮${reset}
  ${indigo}│${reset}  ${peach}✦${reset} ${bold}Skill Master${reset}  ${dim}v${SKILL_MASTER_VERSION}  (alias: sm)${reset}                     ${indigo}│${reset}
  ${indigo}│${reset}  ${dim}Cross-Agent Workbench · Stash · Diff · Doctor · Heatmap${reset} ${indigo}│${reset}
  ${indigo}╰──────────────────────────────────────────────────────────╯${reset}`;
}

function printBanner(): void {
  console.log(bannerText());
}

function printHelp(toStderr = false): void {
  const body = `
Usage:
  skill-master ui [--port 4789] [--no-open]   (or: sm ui)
      Launch the local Web workbench (127.0.0.1 only, exits on Ctrl+C)

  skill-master agents [--all] [--json]        (or: sm agents)
      Auto-discover installed AI agent providers on this machine (dirs + PATH + custom config)

  skill-master doctor [--json] [--fix] [--yes] [--strict]   (or: sm doctor)
      Run runtime reliability & cross-agent diff diagnostics
      (exit 1 when HIGH defects exist; --strict also fails on MEDIUM; --fix previews safe repairs, --yes applies them with snapshots)

  skill-master list [--status active|stashed|all] [--agent <agent-id>]
      List all active & stashed skills with owner, visibility, and source
      (Agent IDs are auto-discovered; run \`sm agents --all\` to list available IDs)

  skill-master stash <name...> [--agent claude,agents] [--dry-run]   (alias: disable)
      Stash skill(s) into ~/.skill-master/stash/ (non-destructive, Junction-safe)

  skill-master unstash <name...> [--agent claude,agents] [--dry-run] (aliases: pop, enable)
      Restore stashed skill(s) back to their exact original agent directory

  skill-master sync <name> --to <agent,agent> [--from <agent>] [--dry-run] [--json]
      Copy an existing local skill copy into other agent directories (physical copy; never overwrites).
      When existing copies differ, pass --from to pick the source copy.

  skill-master discover [name...] [--interactive|-i] [--json]  (or: sm discover)
      Discover candidate GitHub sources (skills.sh + SkillHub + local clues + GitHub)
      Read-only by default; pass -i to interactively confirm and bind candidates

  skill-master bind <name> <owner/repo> [--subpath dir] [--branch main]
      Bind an upstream GitHub repository to an untracked skill

  skill-master channel <name> <stable|main>
      Switch a skill between Release-first (stable) and default branch (main)

  skill-master unbind <name>
      Remove a manual GitHub source binding

  skill-master check [name...] [--json]       (or: sm check)
      Check upstream updates (Release-first with automatic main fallback)

  skill-master diff <name> [--json]           (alias: preview)
      Preview file-level update Diff & incremental risk highlights (read-only)

  skill-master update <name|owner/repo|--all> [--force] [--dry-run] [--yes]
      Safely update a skill, an entire suite (owner/repo), or all available updates
      (--all without --yes is preview-only; HIGH-risk / new-script updates require --yes)

  skill-master snapshots [skill] [--json]
      List rollback snapshots stored in ~/.skill-master/snapshots/

  skill-master rollback <snapshot-id> [--yes] [--dry-run]
      Safely restore a skill from a snapshot (creates a pre-rollback safety backup;
      shows the restore/delete plan first, pass --yes to apply non-interactively)

  skill-master telemetry [--days 30] [--json] (alias: usage)
      Scan local Claude/Codex/Antigravity logs (100% local, incremental cache) for 30d skill hits

  skill-master install <owner/repo|url> [--name skill] [--subpath dir] [--agent <id,id>] [--yes] [--json]
      Pre-flight overlap & risk preview; pass --yes to confirm single-source Junction install
      (Agent IDs are auto-discovered; run \`sm agents --all\` to list available IDs)
`.trim();
  const out = `${bannerText()}\n${body}`;
  if (toStderr) console.error(out);
  else console.log(out);
}

async function main(): Promise<void> {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const cmd = positional[0] ?? "help";
  const rest = positional.slice(1);

  if (flags.version || cmd === "--version" || cmd === "-v") {
    console.log(`skill-master ${SKILL_MASTER_VERSION}`);
    return;
  }
  if (flags.help || cmd === "-h" || cmd === "--help") {
    printHelp();
    if (cmd !== "help" && cmd !== "-h" && cmd !== "--help") {
      console.log(`\n(help requested for: ${cmd})`);
    }
    return;
  }
  const paths = getRuntimePaths(typeof flags.home === "string" ? flags.home : undefined);
  initLogger(paths);
  const asJson = Boolean(flags.json);
  const dryRun = Boolean(flags["dry-run"]);

  switch (cmd) {
    case "help":
    case "-h":
    case "--help":
      printHelp();
      return;

    case "agents": {
      const { scanWorkspace } = await import("../core/scanner.js");
      const report = scanWorkspace(paths);
      const showAll = Boolean(flags.all);
      const rows = showAll ? report.agents : report.agents.filter((a) => a.detected);
      if (asJson) {
        console.log(JSON.stringify({ agents: rows, configPath: paths.configPath }, null, 2));
        return;
      }
      console.log(`\n=== Detected AI Agent Providers (${rows.length}/${report.agents.length}) ===`);
      if (rows.length === 0) {
        console.log("  (No agent providers detected yet. Pass --all to view all supported providers.)");
      } else {
        console.log(
          `${"ID".padEnd(12)} ${"PROVIDER".padEnd(16)} ${"ACTIVE".padEnd(8)} ${"SIGNALS".padEnd(28)} SKILLS DIR`
        );
        console.log("-".repeat(108));
        for (const a of rows) {
          const sigs = a.signals.length > 0
            ? a.signals.map((sig) => (sig === "cli-bin" && a.cliFound ? `cli:${a.cliFound}` : sig)).join(", ")
            : "-";
          console.log(
            `${a.id.padEnd(12)} ${a.label.padEnd(16)} ${String(a.activeCount).padEnd(8)} ${sigs.padEnd(28)} ${a.skillsDir}`
          );
        }
      }
      console.log(`\nCustom agents config: ${paths.configPath}`);
      return;
    }

    case "doctor": {
      const { scanWorkspace } = await import("../core/scanner.js");
      const report = scanWorkspace(paths);
      if (flags.fix) {
        const fixable = report.defects.filter(
          (d) => d.kind === "utf8-bom" || d.kind === "skill-md-casing"
        );
        const groups = new Map<string, { skill: string; kind: "utf8-bom" | "skill-md-casing"; dirs: string[] }>();
        for (const d of fixable) {
          const sk = report.skills.find((s) => s.name === d.skill);
          const dirs = Array.from(
            new Set(
              (sk?.instances ?? [])
                .filter((i) => i.status === "active" && i.realPath && i.agent === d.agent)
                .map((i) => i.realPath as string)
            )
          );
          const key = `${d.skill}:${d.kind}`;
          const existing = groups.get(key);
          if (existing) {
            for (const dir of dirs) if (!existing.dirs.includes(dir)) existing.dirs.push(dir);
          } else {
            groups.set(key, { skill: d.skill, kind: d.kind as "utf8-bom" | "skill-md-casing", dirs });
          }
        }
        const groupList = Array.from(groups.values()).filter((g) => g.dirs.length > 0);
        if (!flags.yes && !dryRun) {
          if (asJson) {
            console.log(JSON.stringify({ fixable: groupList, applied: false }, null, 2));
          } else {
            console.log(`\nAuto-fixable defects: ${groupList.length} group(s)`);
            for (const g of groupList) console.log(`  - ${g.skill} (${g.kind}) x${g.dirs.length} dir(s)`);
            console.log("Preview only. Re-run with --fix --yes to apply (each dir is snapshotted first).");
          }
          return;
        }
        const fixResults: Array<{ skill: string; kind: string; fixedCount: number; conflicts: string[]; snapshotIds: string[]; refreshedBindings: string[] }> = [];
        if (!dryRun) {
          const { fixSafeLintDefectWithSnapshot } = await import("../core/doctor.js");
          for (const g of groupList) {
            const r = fixSafeLintDefectWithSnapshot(paths, g.skill, g.dirs, g.kind);
            fixResults.push({ skill: g.skill, kind: g.kind, fixedCount: r.fixedCount, conflicts: r.conflicts, snapshotIds: r.snapshotIds, refreshedBindings: r.refreshedBindings });
          }
        }
        const after = dryRun ? report : scanWorkspace(paths);
        if (asJson) {
          console.log(JSON.stringify({ dryRun, results: fixResults, defectsHigh: after.summary.defectsHigh, defectsMedium: after.summary.defectsMedium }, null, 2));
        } else {
          for (const r of fixResults) {
            console.log(`[FIXED] ${r.skill} (${r.kind}): ${r.fixedCount} fixed, snapshots=${r.snapshotIds.join(", ") || "none"}`);
          }
          if (dryRun) console.log("[DRY-RUN] No files changed.");
          console.log(`Remaining defects: HIGH=${after.summary.defectsHigh}, MEDIUM=${after.summary.defectsMedium}, LOW=${after.summary.defectsLow}`);
        }
        if (after.summary.defectsHigh > 0 || (flags.strict && after.summary.defectsMedium > 0)) {
          process.exitCode = 1;
        }
        return;
      }
      if (asJson) {
        console.log(JSON.stringify(report, null, 2));
        if (report.summary.defectsHigh > 0 || (flags.strict && report.summary.defectsMedium > 0)) {
          process.exitCode = 1;
        }
        return;
      }
      const s = report.summary;
      console.log(`\n=== Skill Master Doctor (${report.scannedAt}) ===`);
      console.log(
        `Skills: ${s.totalUnique} unique (${s.activeUnique} active, ${s.stashedOnlyUnique} stashed-only)`
      );
      const activeSummary = report.agents
        .filter((a) => a.detected || a.activeCount > 0)
        .map((a) => `${a.id}=${a.activeCount}`)
        .join(", ");
      console.log(`By Agent (active): ${activeSummary || "(none detected)"}`);
      const activeScripted = report.skills.filter((sk) => sk.activeAgents.length > 0 && sk.hasScripts).length;
      const activeDocOnly = s.activeUnique - activeScripted;
      console.log(
        `Visibility (active): auto=${s.autoDiscoverable}, slash-only=${s.slashOnly} | Capabilities: scripted=${activeScripted}, doc-only=${activeDocOnly}`
      );
      console.log(
        `Sources: ${s.trackedSources} tracked, ${s.untrackedSources} untracked`
      );
      console.log(`Logs: ${getLogFilePath() ?? "(disabled)"}`);
      console.log(
        `Defects: HIGH=${s.defectsHigh}, MEDIUM=${s.defectsMedium}, LOW=${s.defectsLow}`
      );

      if (report.defects.length > 0) {
        const sevRank = { HIGH: 0, MEDIUM: 1, LOW: 2 };
        const sortedDefs = [...report.defects].sort(
          (a, b) => sevRank[a.severity] - sevRank[b.severity] || a.skill.localeCompare(b.skill)
        );
        console.log("\n--- Runtime, Portability & Silent-Failure Diagnostics ---");
        for (const d of sortedDefs) {
          const cat = d.category ? `[${d.category}] ` : "";
          console.log(`  [${d.severity}] ${cat}${d.skill} (${d.agent}) — ${d.detail}`);
          console.log(`         -> ${d.suggestion}`);
        }
      } else {
        console.log("\n[OK] Zero runtime or portability defects detected.");
      }

      if (report.diffs.length > 0) {
        console.log("\n--- Cross-Agent Physical Duplicates ---");
        for (const df of report.diffs) {
          console.log(
            `  [${df.category}] ${df.name}: ${df.agentsA.join(",")} vs ${df.agentsB.join(",")} — ${df.summary}`
          );
        }
      }
      if (s.defectsHigh > 0 || (flags.strict && s.defectsMedium > 0)) {
        process.exitCode = 1;
      }
      return;
    }

    case "list": {
      const { scanWorkspace } = await import("../core/scanner.js");
      const report = scanWorkspace(paths);
      const statusFilter = typeof flags.status === "string" ? flags.status : "all";
      if (!["active", "stashed", "standby", "all"].includes(statusFilter)) {
        console.error(`Invalid --status "${statusFilter}". Expected: active | stashed | all`);
        process.exitCode = 2;
        return;
      }
      const agentFilter = parseAgentsFlag(flags.agent, paths);
      let list = report.skills;
      if (statusFilter === "active") list = list.filter((s) => s.activeAgents.length > 0);
      if (statusFilter === "stashed" || statusFilter === "standby") {
        list = list.filter((s) => s.stashedAgents.length > 0);
      }
      if (agentFilter && agentFilter.length > 0) {
        list = list.filter(
          (s) =>
            s.activeAgents.some((a) => agentFilter.includes(a)) ||
            s.stashedAgents.some((a) => agentFilter.includes(a))
        );
      }
      if (asJson) {
        console.log(JSON.stringify(list, null, 2));
        return;
      }
      console.log(
        `${"SKILL".padEnd(30)} ${"ACTIVE".padEnd(18)} ${"STASHED".padEnd(14)} ${"VIS".padEnd(11)} ${"OWNER".padEnd(15)} SOURCE`
      );
      console.log("-".repeat(110));
      for (const sk of list) {
        const src = sk.source.repo
          ? `${sk.source.repo}${sk.source.subpath ? "/" + sk.source.subpath : ""}`
          : sk.source.provider === "local-repo"
            ? "(local git)"
            : "-";
        console.log(
          `${sk.name.padEnd(30)} ${(sk.activeAgents.join(",") || "-").padEnd(18)} ${(sk.stashedAgents.join(",") || "-").padEnd(14)} ${sk.visibility.padEnd(11)} ${sk.owner.padEnd(15)} ${src}`
        );
      }
      console.log(`\nTotal shown: ${list.length}`);
      return;
    }

    case "stash":
    case "disable":
    case "unstash":
    case "pop":
    case "enable": {
      const isStash = cmd === "stash" || cmd === "disable";
      if (rest.length === 0) {
        console.error(
          isStash
            ? "Usage: skill-master stash <name...> [--agent claude,agents] [--dry-run]"
            : "Usage: skill-master unstash <name...> [--agent claude,agents] [--dry-run]"
        );
        process.exitCode = 2;
        return;
      }
      const agents = parseAgentsFlag(flags.agent, paths);
      const { stashSkill, unstashSkill } = await import("../core/stash.js");
      const allResults: Array<{ skill: string; agent: string; action: string; detail: string }> = [];
      const missing: string[] = [];
      const errors: Array<{ skill: string; error: string }> = [];
      for (const name of rest) {
        try {
          const res = isStash
            ? stashSkill(paths, name, agents, dryRun)
            : unstashSkill(paths, name, agents, dryRun);
          if (res.length === 0) {
            missing.push(name);
            if (!asJson) {
              console.error(
                isStash
                  ? `[NONE] ${name} not found in active agent directories.`
                  : `[NONE] ${name} not found in stash vault.`
              );
            }
          } else {
            for (const r of res) {
              allResults.push(r);
              if (!asJson) console.log(`[${r.action.toUpperCase()}] ${r.skill}: ${r.detail}`);
            }
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          errors.push({ skill: name, error: msg });
          if (!asJson) console.error(`[ERROR] ${name}: ${msg}`);
        }
      }
      if (asJson) {
        console.log(JSON.stringify({ results: allResults, missing, errors }, null, 2));
      }
      if (missing.length > 0 || errors.length > 0) {
        process.exitCode = 1;
      }
      return;
    }

    case "sync": {
      const [skillName] = rest;
      if (!skillName) {
        console.error(
          "Usage: skill-master sync <name> --to <agent,agent> [--from <agent>] [--dry-run] [--json]"
        );
        process.exitCode = 2;
        return;
      }
      const known = getKnownAgentIds(paths);
      const parseAgentList = (raw: unknown, flagName: string): AgentId[] | undefined => {
        if (raw === undefined) return undefined;
        if (typeof raw !== "string" || !raw.trim()) {
          console.error(`--${flagName} 缺少 Agent ID。可用 Agent ID：${known.join(", ")}`);
          process.exitCode = 2;
          return undefined;
        }
        const parts = raw
          .split(",")
          .map((x) => x.trim().toLowerCase())
          .filter(Boolean);
        const invalid = parts.filter((x) => !known.includes(x));
        if (parts.length === 0 || invalid.length > 0) {
          console.error(
            `未知的 Agent ID：${invalid.join(", ") || "(空)"}。可用 Agent ID：${known.join(", ")}`
          );
          process.exitCode = 2;
          return undefined;
        }
        return Array.from(new Set(parts));
      };
      if (flags.to === undefined) {
        console.error(
          "Usage: skill-master sync <name> --to <agent,agent> [--from <agent>] [--dry-run] [--json]"
        );
        process.exitCode = 2;
        return;
      }
      const to = parseAgentList(flags.to, "to");
      if (!to) return;
      if (to.length === 0) {
        console.error(`--to 不能为空。可用 Agent ID：${known.join(", ")}`);
        process.exitCode = 2;
        return;
      }
      let from: AgentId | undefined;
      if (flags.from !== undefined) {
        const parsedFrom = parseAgentList(flags.from, "from");
        if (!parsedFrom) return;
        if (parsedFrom.length !== 1) {
          console.error("--from 只能指定一个 Agent ID。");
          process.exitCode = 2;
          return;
        }
        from = parsedFrom[0];
      }
      const { syncSkillCopy } = await import("../core/sync-copy.js");
      const plan = syncSkillCopy(paths, skillName, { from, to, dryRun });
      if (asJson) {
        console.log(JSON.stringify(plan, null, 2));
        if (plan.error || plan.targets.some((t) => t.error)) process.exitCode = 1;
        return;
      }
      if (plan.error) {
        console.error(`[BLOCKED] ${plan.error}`);
        process.exitCode = 1;
        return;
      }
      console.log(`\n=== Sync Copy: ${skillName} ===`);
      console.log(`Active copies (${plan.candidates.length}):`);
      for (const c of plan.candidates) {
        const base =
          c.matchesBaseline === true
            ? "matches upstream"
            : c.matchesBaseline === false
              ? "locally modified"
              : "no baseline";
        console.log(
          `  - ${c.agent.padEnd(10)} ${c.contentHash.slice(0, 12)} ${c.isLink ? "[link]" : "[dir] "} ${base}  ${c.path}`
        );
      }
      if (plan.source) {
        console.log(`Source: ${plan.source.agent} (${plan.source.path})`);
      }
      for (const t of plan.targets) {
        if (t.action === "skip") {
          console.log(`  [SKIP] ${t.agent}: ${t.reason}`);
        } else if (t.error) {
          console.log(`  [FAIL] ${t.agent}: ${t.error}`);
        } else if (t.created) {
          console.log(`  [SYNCED] ${t.agent} -> ${t.targetPath}`);
        } else {
          console.log(`  [PLAN] ${t.agent} -> ${t.targetPath}`);
        }
      }
      if (dryRun) {
        console.log("\nDry run: nothing written. Re-run without --dry-run to apply.");
      } else if (plan.applied) {
        const n = plan.targets.filter((t) => t.created).length;
        console.log(`\nSynced ${n} copy(s).`);
      } else if (!plan.targets.some((t) => t.action === "create")) {
        console.log("\nNo copies created (all targets skipped).");
      }
      if (plan.targets.some((t) => t.error)) process.exitCode = 1;
      return;
    }

    case "discover": {
      const [{ scanWorkspace }, { discoverSkillsBatch, needsSourceBinding }] = await Promise.all([
        import("../core/scanner.js"),
        import("../core/discovery.js"),
      ]);
      const report = scanWorkspace(paths);
      const interactive = Boolean(flags.interactive);
      const targets =
        rest.length > 0
          ? report.skills.filter((s) => rest.includes(s.name))
          : report.skills.filter(needsSourceBinding);

      if (targets.length === 0) {
        if (rest.length > 0) {
          console.error(`No matching skills found: ${rest.join(", ")}`);
          process.exitCode = 1;
        } else {
          console.log("All external skills already have upstream GitHub sources bound.");
        }
        return;
      }

      if (!asJson) {
        console.log(
          `\nDiscovering candidate GitHub sources for ${targets.length} skill(s) (read-only)...`
        );
      }

      const results = await discoverSkillsBatch(targets, { concurrency: 3 });

      if (asJson) {
        console.log(JSON.stringify(results, null, 2));
        return;
      }

      const matchedCount = results.filter((r) => r.status === "matched").length;
      const ambigCount = results.filter((r) => r.status === "ambiguous").length;
      const noneCount = results.filter((r) => r.status === "not-found").length;

      console.log(
        `\n=== Source Discovery Summary (${results.length} checked) ===\n` +
          `Matched (high confidence): ${matchedCount} | Ambiguous (pick manually): ${ambigCount} | Not found: ${noneCount}\n`
      );

      for (const r of results) {
        const tag =
          r.status === "matched"
            ? "[MATCHED]  "
            : r.status === "ambiguous"
              ? "[AMBIGUOUS]"
              : r.status === "skipped"
                ? "[SKIPPED]  "
                : "[NOT FOUND]";
        console.log(`${tag} ${r.skill}`);
        if (r.candidates.length === 0) {
          console.log("  (no GitHub candidates found)");
        } else {
          r.candidates.slice(0, 3).forEach((c, idx) => {
            const sub = c.subpathVerified
              ? c.subpath
                ? `/${c.subpath}`
                : " (root)"
              : " (subpath unverified)";
            const sim =
              typeof c.contentSimilarity === "number"
                ? ` sim=${Math.round(c.contentSimilarity * 100)}%`
                : "";
            const inst =
              typeof c.installs === "number" ? ` installs=${c.installs.toLocaleString("en-US")}` : "";
            const star =
              typeof c.stars === "number" && !c.installs ? ` stars=${c.stars}` : "";
            console.log(
              `  ${idx + 1}. ${c.repo}${sub} [${c.confidence}]${sim}${inst}${star} (${c.providers.join("+")})`
            );
          });
          const best = r.recommended ?? r.candidates[0];
          if (best && best.subpathVerified) {
            const subFlag = best.subpath ? ` --subpath ${best.subpath}` : "";
            console.log(`  -> sm bind ${r.skill} ${best.repo}${subFlag}`);
          }
        }
        if (r.warnings.length > 0) {
          console.log(`  ! ${r.warnings.join(" ; ")}`);
        }
      }

      if (!interactive) {
        console.log(
          "\nRead-only mode: no bindings were written. Re-run with `sm discover -i` to review & confirm interactively, or run `sm bind`."
        );
        return;
      }

      // Interactive explicit confirmation flow (default = skip)
      const actionable = results.filter((r) => r.candidates.length > 0);
      if (actionable.length === 0) {
        console.log("\nNo candidates available to bind.");
        return;
      }

      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      let boundCount = 0;
      try {
        console.log("\n--- Interactive Confirmation (Press Enter to skip, nothing binds without your choice) ---");
        for (const r of actionable) {
          const topList = r.candidates.slice(0, 5);
          console.log(`\nSkill: ${r.skill} (${r.status})`);
          topList.forEach((c, idx) => {
            const sub = c.subpathVerified
              ? c.subpath
                ? `/${c.subpath}`
                : " (root)"
              : " (unverified)";
            const sim =
              typeof c.contentSimilarity === "number"
                ? ` · sim ${Math.round(c.contentSimilarity * 100)}%`
                : "";
            const inst =
              typeof c.installs === "number" ? ` · ${c.installs.toLocaleString("en-US")} installs` : "";
            console.log(`  [${idx + 1}] ${c.repo}${sub} (${c.confidence}${sim}${inst})`);
          });
          const answer = (
            await rl.question(`Select [1-${topList.length}] to bind, [s]kip (default), or [q]uit: `)
          )
            .trim()
            .toLowerCase();

          if (answer === "q" || answer === "quit") break;
          if (!answer || answer === "s" || answer === "skip") {
            console.log(`  Skipped ${r.skill}.`);
            continue;
          }
          const pick = Number.parseInt(answer, 10);
          if (!Number.isInteger(pick) || pick < 1 || pick > topList.length) {
            console.log(`  Invalid choice "${answer}", skipped ${r.skill}.`);
            continue;
          }
          const chosen = topList[pick - 1];
          const [{ bindUserSource, computeCopyHashes }, { detectSkillSubpathInRepo }] = await Promise.all([
            import("../core/sources.js"),
            import("../core/updater.js"),
          ]);
          const sk = report.skills.find((s) => s.name === r.skill);
          const realDirs = sk
            ? Array.from(new Set(sk.instances.map((i) => i.realPath).filter((p): p is string => Boolean(p))))
            : [];
          const copyHashes = computeCopyHashes(realDirs);
          const baseHash = realDirs[0] ? copyHashes[normalizePathForCompare(realDirs[0])] : undefined;
          let subpath = chosen.subpath ?? "";
          if (!chosen.subpathVerified) {
            const det = await detectSkillSubpathInRepo(chosen.repo, r.skill);
            if (det.matchedSubpath !== null) subpath = det.matchedSubpath;
          }
          bindUserSource(paths, r.skill, chosen.repo, subpath, undefined, baseHash, undefined, copyHashes);
          boundCount++;
          console.log(`  [BOUND] ${r.skill} -> ${chosen.repo}${subpath ? "/" + subpath : " (root)"}`);
        }
      } finally {
        rl.close();
      }
      console.log(`\nDone. Confirmed and bound ${boundCount} skill(s).`);
      return;
    }

    case "bind": {
      const [skillName, repoInput] = rest;
      if (!skillName || !repoInput) {
        console.error("Usage: skill-master bind <skill-name> <owner/repo|url> [--subpath dir] [--branch main]");
        process.exitCode = 2;
        return;
      }
      const { bindUserSource, computeCopyHashes, getUserBinding, parseGithubInput } = await import("../core/sources.js");
      const parsed = parseGithubInput(repoInput);
      if (!parsed.repo) {
        console.error(`Invalid GitHub repository: ${repoInput}`);
        process.exitCode = 1;
        return;
      }
      const branch = typeof flags.branch === "string" ? flags.branch : undefined;
      let subpath = typeof flags.subpath === "string" ? flags.subpath : (parsed.subpath ?? "");
      if (flags.subpath === undefined && !parsed.subpath) {
        const { detectSkillSubpathInRepo } = await import("../core/updater.js");
        const progress = asJson ? console.error : console.log;
        progress(`Scanning ${parsed.repo} for "${skillName}"...`);
        const detected = await detectSkillSubpathInRepo(parsed.repo, skillName, branch);
        if (detected.matchedSubpath !== null) {
          subpath = detected.matchedSubpath;
          progress(`Auto-detected subpath: ${subpath || "(repo root)"} [${detected.reason}]`);
        } else if (detected.reason === "ambiguous") {
          console.error(`Multiple skills found in ${parsed.repo}. Re-run with --subpath <one of>:`);
          for (const c of detected.candidates) console.error(`  - ${c || "(root)"}`);
          process.exitCode = 1;
          return;
        } else {
          console.error(`No SKILL.md found in ${parsed.repo}. Pass --subpath manually if needed.`);
          process.exitCode = 1;
          return;
        }
      }
      const { scanWorkspace } = await import("../core/scanner.js");
      const report = scanWorkspace(paths);
      const found = report.skills.find((s) => s.name === skillName);
      const realDirs = found
        ? Array.from(new Set(found.instances.map((i) => i.realPath).filter((p): p is string => Boolean(p))))
        : [];
      const copyHashes = computeCopyHashes(realDirs);
      const baseHash = realDirs[0] ? copyHashes[normalizePathForCompare(realDirs[0])] : undefined;
      const previousBinding = getUserBinding(paths, skillName);
      if (previousBinding?.repo && !asJson) {
        console.log(`Replacing existing binding: ${previousBinding.repo}${previousBinding.subpath ? "/" + previousBinding.subpath : ""} -> ${parsed.repo}`);
      }
      const binding = bindUserSource(paths, skillName, parsed.repo, subpath, branch, baseHash, undefined, copyHashes);
      if (asJson) {
        console.log(JSON.stringify({ ok: true, binding, previousBinding }, null, 2));
      } else {
        console.log(`Bound ${skillName} -> ${binding.repo}${binding.subpath ? "/" + binding.subpath : " (root)"} (baseline recorded for later local-edit detection)`);
      }
      return;
    }

    case "unbind": {
      const [skillName] = rest;
      if (!skillName) {
        console.error("Usage: skill-master unbind <skill-name>");
        process.exitCode = 2;
        return;
      }
      const { getUserBinding, unbindUserSource } = await import("../core/sources.js");
      const previousBinding = getUserBinding(paths, skillName);
      const ok = unbindUserSource(paths, skillName);
      if (asJson) {
        console.log(JSON.stringify({ ok, skill: skillName, previousBinding }, null, 2));
      } else if (ok) {
        console.log(`Unbound ${skillName}`);
      } else {
        console.error(`No custom binding found for ${skillName}`);
      }
      if (!ok) process.exitCode = 1;
      return;
    }

    case "channel": {
      const [skillName, ch] = rest;
      if (!skillName || (ch !== "stable" && ch !== "main")) {
        console.error("Usage: skill-master channel <skill-name> <stable|main>");
        process.exitCode = 2;
        return;
      }
      const [{ scanWorkspace }, { setSkillChannel }] = await Promise.all([
        import("../core/scanner.js"),
        import("../core/sources.js"),
      ]);
      const report = scanWorkspace(paths);
      if (!report.skills.some((s) => s.name === skillName)) {
        if (asJson) console.log(JSON.stringify({ ok: false, error: `Skill not found: ${skillName}` }, null, 2));
        else console.error(`Skill not found: ${skillName}`);
        process.exitCode = 1;
        return;
      }
      const binding = setSkillChannel(paths, skillName, ch as UpdateChannel);
      if (asJson) {
        console.log(JSON.stringify({ ok: true, binding }, null, 2));
      } else {
        console.log(`Set update channel for ${skillName} -> ${ch}`);
      }
      return;
    }

    case "check": {
      const [{ scanWorkspace }, { checkUpdates }, { mergeUpdateCache, readUpdateCache, replaceUpdateCache }] =
        await Promise.all([
          import("../core/scanner.js"),
          import("../core/updater.js"),
          import("../core/update-cache.js"),
        ]);
      const report = scanWorkspace(paths);
      const unknownNames = rest.filter((n) => !report.skills.some((s) => s.name === n));
      if (unknownNames.length > 0 && !asJson) {
        for (const n of unknownNames) console.error(`[MISSING] Skill not found: ${n}`);
      }
      const results = await checkUpdates(report.skills, paths, rest);
      if (rest.length === 0) {
        replaceUpdateCache(paths, results, new Date().toISOString());
      } else if (results.length > 0) {
        mergeUpdateCache(paths, results, readUpdateCache(paths)?.checkedAt ?? new Date().toISOString());
      }
      const hasErrors = results.some((r) => r.status === "error") || unknownNames.length > 0;
      if (asJson) {
        console.log(JSON.stringify({ results, unknown: unknownNames }, null, 2));
        if (hasErrors) process.exitCode = 1;
        return;
      }
      const grouped = {
        updateAvailable: results.filter((r) => r.status === "update-available"),
        localModified: results.filter((r) => r.status === "local-modified"),
        upToDate: results.filter((r) => r.status === "up-to-date"),
        untracked: results.filter((r) => r.status === "untracked"),
        localOwned: results.filter((r) => r.status === "local-owned"),
        error: results.filter((r) => r.status === "error"),
      };
      console.log(
        `\n=== Upstream Update Check (${results.length} skills) ===`
      );
      console.log(
        `Update Available: ${grouped.updateAvailable.length} | Local Modified: ${grouped.localModified.length} | Up-to-date: ${grouped.upToDate.length} | Untracked: ${grouped.untracked.length} | Local Owned: ${grouped.localOwned.length} | Errors: ${grouped.error.length}`
      );
      if (grouped.updateAvailable.length > 0) {
        console.log("\n--- Updates Available ---");
        for (const r of grouped.updateAvailable) {
          const verStr = r.remoteVersion
            ? `${r.localVersion ?? r.localSha ?? "local"} -> ${r.remoteVersion}`
            : `${r.localSha ?? "none"} -> ${r.remoteSha ?? "?"}`;
          const track = r.trackUsed ? `[${r.trackUsed}]` : "";
          const copies = r.copiesCount && r.copiesCount > 1 ? ` (${r.copiesCount} copies)` : "";
          const stale = r.isStale && r.staleDays ? ` [stale ${r.staleDays}d]` : "";
          console.log(
            `  [UPDATE] ${r.name.padEnd(28)} ${track.padEnd(10)} ${r.source.repo ?? r.source.url ?? ""} (${verStr})${copies}${stale}`
          );
        }
      }
      if (grouped.localModified.length > 0) {
        console.log("\n--- Locally Modified (Protected) ---");
        for (const r of grouped.localModified) {
          console.log(`  [MODIFIED] ${r.name.padEnd(26)} ${r.source.repo ?? ""}`);
        }
      }
      if (grouped.error.length > 0) {
        console.log("\n--- Check Errors ---");
        for (const r of grouped.error) {
          console.log(`  [ERR] ${r.name}: ${r.error}`);
        }
      }
      if (hasErrors) process.exitCode = 1;
      return;
    }

    case "diff":
    case "preview": {
      const [skillName] = rest;
      if (!skillName) {
        console.error("Usage: skill-master diff <skill-name> [--json]");
        process.exitCode = 2;
        return;
      }
      const [{ scanWorkspace }, { previewSkillUpdate }] = await Promise.all([
        import("../core/scanner.js"),
        import("../core/diff-preview.js"),
      ]);
      const report = scanWorkspace(paths);
      const sk = report.skills.find((s) => s.name === skillName);
      if (!sk) {
        console.error(`Skill not found: ${skillName}`);
        process.exitCode = 1;
        return;
      }
      const preview = await previewSkillUpdate(sk);
      if (asJson) {
        console.log(JSON.stringify(preview, null, 2));
        return;
      }
      const verJump = preview.remoteVersion
        ? `${preview.localVersion ?? "local"} -> ${preview.remoteVersion}`
        : preview.remoteCommitSha;
      console.log(
        `\n=== Update Diff Preview: ${preview.skill} (${preview.repo}@${verJump}) ===`
      );
      console.log(
        `Files: +${preview.summary.added} added, ~${preview.summary.modified} modified, -${preview.summary.removed} removed, ${preview.summary.unchanged} unchanged (+${preview.summary.totalAddedLines} / -${preview.summary.totalRemovedLines} lines)`
      );
      if (preview.staleDays !== undefined && preview.staleDays >= 180) {
        console.log(`Note: Upstream last updated ${preview.staleDays} days ago.`);
      }
      if (preview.risks.length === 0) {
        console.log("[SAFE] Zero incremental risk findings on added files/lines.");
      } else {
        console.log(
          `\n--- Incremental Risk Highlights (HIGH=${preview.summary.riskHigh}, MEDIUM=${preview.summary.riskMedium}, INFO=${preview.summary.riskInfo}) ---`
        );
        for (const r of preview.risks) {
          const loc = r.line ? `${r.file}:${r.line}` : r.file;
          console.log(`  [${r.severity}] ${loc} — ${r.summary}`);
          console.log(`         ${r.snippet}`);
        }
      }
      const changedFiles = preview.files.filter((f) => f.status !== "unchanged");
      if (changedFiles.length === 0) {
        console.log("\n(No file content differences detected.)");
      } else {
        console.log("\n--- File Diffs ---");
        for (const f of changedFiles) {
          const tag = f.status === "added" ? "ADD" : f.status === "removed" ? "DEL" : "MOD";
          const scriptTag = f.isScript ? " [script]" : "";
          console.log(`\n[${tag}] ${f.path}${scriptTag} (+${f.addedLines}/-${f.removedLines})`);
          for (const line of f.hunks.slice(0, 40)) {
            console.log(`  ${line}`);
          }
          if (f.hunks.length > 40 || f.truncated) {
            console.log("  ... (diff truncated)");
          }
        }
      }
      return;
    }

    case "snapshots": {
      const [skillFilter] = rest;
      const { listSnapshots } = await import("../core/snapshots.js");
      const snaps = listSnapshots(paths, skillFilter);
      if (asJson) {
        console.log(JSON.stringify(snaps, null, 2));
        return;
      }
      if (snaps.length === 0) {
        console.log(
          skillFilter
            ? `No snapshots found for "${skillFilter}".`
            : "No rollback snapshots found yet (snapshots are created automatically before updates)."
        );
        return;
      }
      console.log(
        `${"SNAPSHOT ID".padEnd(46)} ${"SKILL".padEnd(22)} ${"REASON".padEnd(13)} ${"VERSION".padEnd(18)} ${"COPY".padEnd(10)} FILES`
      );
      console.log("-".repeat(118));
      for (const s of snaps) {
        const ver = s.fromVersion
          ? `${s.fromVersion}${s.toVersion ? " -> " + s.toVersion : ""}`
          : "-";
        console.log(
          `${s.id.padEnd(46)} ${s.skill.padEnd(22)} ${s.reason.padEnd(13)} ${ver.padEnd(18)} ${(s.copyLabel ?? "-").padEnd(10)} ${s.fileCount}`
        );
      }
      console.log(`\nTotal: ${snaps.length}. Rollback with: sm rollback <snapshot-id>`);
      return;
    }

    case "rollback": {
      const [snapshotId] = rest;
      if (!snapshotId) {
        console.error("Usage: skill-master rollback <snapshot-id> [--yes] [--dry-run]");
        process.exitCode = 2;
        return;
      }
      const [{ scanWorkspace }, { listSnapshots, planRollback, rollbackSkillSnapshot }] = await Promise.all([
        import("../core/scanner.js"),
        import("../core/snapshots.js"),
      ]);
      const report = scanWorkspace(paths);
      const targetSnap = listSnapshots(paths).find((s) => s.id === snapshotId);
      const currentSkill = targetSnap
        ? report.skills.find((s) => s.name === targetSnap.skill)
        : undefined;
      const plan = planRollback(paths, snapshotId, currentSkill);
      if (!plan.found || !plan.targetDir) {
        if (asJson) console.log(JSON.stringify({ ok: false, plan }, null, 2));
        else console.error(`[ERROR] ${plan.message}`);
        process.exitCode = 1;
        return;
      }
      if (asJson && dryRun) {
        console.log(JSON.stringify({ ok: true, dryRun: true, plan }, null, 2));
        return;
      }
      if (asJson && !flags.yes) {
        console.log(JSON.stringify({ ok: false, error: "Pass --yes to apply rollback in JSON mode", plan }, null, 2));
        process.exitCode = 1;
        return;
      }
      if (!asJson) {
        console.log(`\n=== Rollback Plan: ${plan.skill} <- ${plan.snapshotId} ===`);
        console.log(`  Target      : ${plan.targetDir}${plan.copyLabel ? ` (${plan.copyLabel}, other copies unchanged)` : ""}`);
        console.log(`  Restore     : ${plan.filesToRestore} file(s)`);
        console.log(`  Delete extra: ${plan.filesToRemove.length} file(s)`);
        for (const rel of plan.filesToRemove.slice(0, 20)) console.log(`    - ${rel}`);
        if (plan.filesToRemove.length > 20) console.log(`    ... and ${plan.filesToRemove.length - 20} more`);
        if (plan.preservedConfigs.length > 0) {
          console.log(`  Preserved   : ${plan.preservedConfigs.join(", ")}`);
        }
        if (plan.sameBatchSnapshotIds.length > 1) {
          console.log(`  Same batch  : ${plan.sameBatchSnapshotIds.join(", ")}`);
        }
      }
      if (dryRun) {
        console.log("\n[DRY-RUN] Nothing restored. Re-run without --dry-run (and --yes) to apply.");
        return;
      }
      if (!flags.yes) {
        if (!process.stdin.isTTY) {
          console.error("\nRefusing to roll back without confirmation in non-interactive mode. Pass --yes to apply.");
          process.exitCode = 1;
          return;
        }
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        try {
          const answer = (await rl.question("Apply this rollback? [y/N] ")).trim().toLowerCase();
          if (answer !== "y" && answer !== "yes") {
            console.log("Aborted. Nothing restored.");
            process.exitCode = 1;
            return;
          }
        } finally {
          rl.close();
        }
      }
      const res = rollbackSkillSnapshot(paths, snapshotId, currentSkill);
      if (!res.restored) {
        if (asJson) console.log(JSON.stringify({ ok: false, result: res }, null, 2));
        else console.error(`[ERROR] ${res.message}`);
        process.exitCode = 1;
        return;
      }
      if (asJson) {
        console.log(JSON.stringify({ ok: true, result: res }, null, 2));
        return;
      }
      console.log(`[RESTORED] ${res.message}`);
      if (res.preservedConfigs.length > 0) {
        console.log(`           preserved local configs: ${res.preservedConfigs.join(", ")}`);
      }
      return;
    }

    case "telemetry":
    case "usage": {
      if (typeof flags.days === "string" && (!/^\d+$/.test(flags.days.trim()) || Number(flags.days) < 1 || Number(flags.days) > 3650)) {
        console.error(`Invalid --days "${flags.days}". Expected an integer between 1 and 3650.`);
        process.exitCode = 2;
        return;
      }
      const days = typeof flags.days === "string" ? Number(flags.days) : 30;
      const [{ refreshLocalTelemetry }, { scanWorkspace }] = await Promise.all([
        import("../core/telemetry.js"),
        import("../core/scanner.js"),
      ]);
      const summary = await refreshLocalTelemetry(paths, { windowDays: days });
      const report = scanWorkspace(paths);
      if (asJson) {
        console.log(JSON.stringify({ summary, skills: report.skills.map((s) => ({ name: s.name, active: s.activeAgents.length > 0, hits30d: s.hits30d ?? 0, sessions30d: s.sessions30d ?? 0, hitsByAgent: s.hitsByAgent ?? {}, lastSeen: s.lastSeen ?? null })) }, null, 2));
        return;
      }
      console.log(
        `\n=== Local Usage Telemetry (last ${summary.windowDays}d · 100% local · ${summary.durationMs}ms) ===`
      );
      console.log(
        `Session logs: ${summary.filesScanned} newly scanned, ${summary.filesCached} served from incremental cache`
      );

      const activeSkills = report.skills.filter((s) => s.activeAgents.length > 0);
      const hot = activeSkills
        .filter((s) => (s.hits30d ?? 0) > 0)
        .sort((a, b) => (b.hits30d ?? 0) - (a.hits30d ?? 0));
      const cold = activeSkills.filter((s) => (s.hits30d ?? 0) === 0);

      console.log(`\nActive skills: ${hot.length} used in ${days}d | ${cold.length} with 0 hits`);
      if (hot.length > 0) {
        console.log("\n--- Top Used Skills ---");
        for (const s of hot.slice(0, 20)) {
          const agents = Object.entries(s.hitsByAgent ?? {})
            .map(([a, n]) => `${a}:${n}`)
            .join(", ");
          const last = s.lastSeen ? s.lastSeen.slice(0, 10) : "-";
          console.log(
            `  ${s.name.padEnd(30)} ${String(s.hits30d).padStart(4)} hits (${String(s.sessions30d ?? 0).padStart(2)} sessions)  last=${last}  [${agents}]`
          );
        }
      }
      if (cold.length > 0) {
        console.log(`\n--- 0-Hit Active Skills (${cold.length}) — candidates to Stash ---`);
        console.log(`  ${cold.map((s) => s.name).join(", ")}`);
        console.log(`  Tip: sm stash <name...> to declutter without deleting files.`);
      }
      return;
    }

    case "install": {
      const [repoArg] = rest;
      if (!repoArg) {
        console.error(
          "Usage: skill-master install <owner/repo|url> [--name skill] [--subpath dir] [--agent <id,id>] [--yes] [--overwrite] [--json]"
        );
        process.exitCode = 2;
        return;
      }
      const [{ scanWorkspace }, { installSkillFromGitHub, previewSkillInstall }] = await Promise.all([
        import("../core/scanner.js"),
        import("../core/installer.js"),
      ]);
      const report = scanWorkspace(paths);
      const nameHint = typeof flags.name === "string" ? flags.name : undefined;
      const subpathHint = typeof flags.subpath === "string" ? flags.subpath : undefined;
      // Default targets mirror the Web workbench: every detected agent that
      // already has skills; fall back to detected agents, then "agents".
      const agents =
        parseAgentsFlag(flags.agent, paths) ??
        (() => {
          const withSkills = report.agents
            .filter((a) => a.detected && a.activeCount + a.stashedCount > 0)
            .map((a) => a.id);
          if (withSkills.length > 0) return withSkills;
          const detected = report.agents.filter((a) => a.detected).map((a) => a.id);
          return detected.length > 0 ? detected : (["agents"] as AgentId[]);
        })();
      const confirmed = Boolean(flags.yes);
      const overwrite = Boolean(flags.overwrite);

      const preview = await previewSkillInstall(repoArg, nameHint, report.skills, subpathHint);
      if (asJson && !confirmed) {
        console.log(JSON.stringify(preview, null, 2));
        return;
      }

      if (!asJson) {
        console.log(
          `\n=== Pre-Install Gate: ${preview.skillName} (${preview.repo}${preview.subpath ? "/" + preview.subpath : ""}) ===`
        );
        console.log(
          `Track: ${preview.trackUsed} (${preview.remoteVersion ?? preview.remoteCommitSha}) | Files: ${preview.fileCount} | Lines: ${preview.lineCount} | Type: ${preview.hasScripts ? `Scripted (${preview.scriptFiles.length})` : "Doc-only SOP"}`
        );
        if (preview.overlaps.length > 0) {
          console.log("\n--- Local Overlap Warnings ---");
          for (const o of preview.overlaps) {
            console.log(`  [OVERLAP] ${o.reason}`);
          }
        }
        if (preview.risks.length > 0) {
          console.log("\n--- Risk Highlights ---");
          for (const r of preview.risks) {
            console.log(`  [${r.severity}] ${r.file} — ${r.summary}`);
          }
        } else {
          console.log("[SAFE] Zero risk findings.");
        }
        if (preview.lintWarnings.length > 0) {
          console.log("\n--- Pre-Flight Lint Warnings ---");
          for (const w of preview.lintWarnings) console.log(`  [LINT] ${w}`);
        }
      }

      if (!confirmed) {
        console.log(
          `\nPreview only (nothing written). To install to [${agents.join(", ")}] via single-source Junction, re-run with --yes.`
        );
        return;
      }

      const res = await installSkillFromGitHub(paths, {
        repo: preview.repo,
        skillName: preview.skillName,
        subpath: preview.subpath,
        agents,
        overwrite,
        expectedCommitSha: preview.remoteCommitFullSha,
      });
      if (!res.installed) {
        if (asJson) console.log(JSON.stringify(res, null, 2));
        else console.error(`[BLOCKED] ${res.message}`);
        process.exitCode = 1;
        return;
      }
      if (asJson) {
        console.log(JSON.stringify(res, null, 2));
        return;
      }
      console.log(`\n[INSTALLED] ${res.message}`);
      return;
    }

    case "update": {
      const updateAll = Boolean(flags.all);
      const force = Boolean(flags.force);
      const riskAcknowledged = Boolean(flags.yes);
      // --all without --yes is preview-only: enumerate, never write.
      const effectiveDryRun = dryRun || (updateAll && !riskAcknowledged);
      if (!updateAll && rest.length === 0) {
        console.error("Usage: skill-master update <name...> | --all [--force] [--dry-run] [--yes]");
        process.exitCode = 2;
        return;
      }
      if (effectiveDryRun && !dryRun) {
        const info = "[INFO] update --all without --yes: preview only, nothing will be written. Pass --yes to apply.";
        if (asJson) console.error(info);
        else console.log(info);
      }
      const [{ scanWorkspace }, { applySkillUpdate, checkUpdates }, { invalidateUpdateCache }] = await Promise.all([
        import("../core/scanner.js"),
        import("../core/updater.js"),
        import("../core/update-cache.js"),
      ]);
      const report = scanWorkspace(paths);
      let targetNames: string[] = [];
      const checkErrors: Array<{ skill: string; error: string }> = [];
      if (updateAll) {
        const checks = await checkUpdates(report.skills, paths);
        for (const c of checks) {
          if (c.status === "error") {
            const error = c.error ?? "update check failed";
            checkErrors.push({ skill: c.name, error });
            if (!asJson) console.error(`[ERROR] ${c.name}: ${error}`);
          }
        }
        targetNames = checks.filter((c) => c.status === "update-available").map((c) => c.name);
        if (targetNames.length === 0) {
          if (asJson) {
            console.log(JSON.stringify({ results: [], missing: [], errors: checkErrors }, null, 2));
          } else if (checkErrors.length > 0) {
            console.error(`Update check failed for ${checkErrors.length} skill(s); nothing was updated.`);
          } else {
            console.log("All tracked skills are already up to date.");
          }
          if (checkErrors.length > 0) process.exitCode = 1;
          return;
        }
      } else {
        // Support passing a suite repo like `mattpocock/skills` to update the entire suite at once
        for (const arg of rest) {
          if (arg.includes("/")) {
            const suiteMatches = report.skills
              .filter((s) => s.source.repo?.toLowerCase() === arg.toLowerCase())
              .map((s) => s.name);
            if (suiteMatches.length === 0) {
              console.error(`[MISSING] No skills found for suite repo: ${arg}`);
              process.exitCode = 1;
            } else {
              if (asJson) console.error(`[SUITE] Expanded ${arg} -> ${suiteMatches.length} skills`);
              else console.log(`[SUITE] Expanded ${arg} -> ${suiteMatches.length} skills`);
              targetNames.push(...suiteMatches);
            }
          } else {
            targetNames.push(arg);
          }
        }
      }
      const updateResults: Array<Awaited<ReturnType<typeof applySkillUpdate>>> = [];
      const updateMissing: string[] = [];
      const updateErrors: Array<{ skill: string; error: string }> = [];
      for (const name of targetNames) {
        const sk = report.skills.find((s) => s.name === name);
        if (!sk) {
          updateMissing.push(name);
          logWarn("cli:update", `skill not found: ${name}`, {});
          if (!asJson) console.error(`[MISSING] Skill not found: ${name}`);
          continue;
        }
        try {
          const res = await applySkillUpdate(sk, paths, { force, dryRun: effectiveDryRun, riskAcknowledged });
          updateResults.push(res);
          if (res.blockedByRisk) {
            logWarn("cli:update", `blocked ${res.skill}`, { message: res.message });
            if (!asJson) console.error(`[BLOCKED] ${res.skill}: ${res.message}`);
          } else if (!res.updated && !effectiveDryRun) {
            logWarn("cli:update", `not updated ${res.skill}`, { message: res.message });
            if (!asJson) console.log(`[${res.updated ? "UPDATED" : "INFO"}] ${res.skill}: ${res.message}`);
          } else if (!asJson) {
            console.log(`[${res.updated ? "UPDATED" : "INFO"}] ${res.skill}: ${res.message}`);
            if (res.snapshotPaths.length > 0) console.log(`         snapshot(s): ${res.snapshotPaths.join(", ")}`);
            if (res.preservedConfigs.length > 0) {
              console.log(`         preserved: ${res.preservedConfigs.join(", ")}`);
            }
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          updateErrors.push({ skill: name, error: msg });
          logError("cli:update", `update failed for ${name}`, describeError(err));
          if (!asJson) console.error(`[ERROR] ${name}: ${msg}`);
        }
      }
      invalidateUpdateCache(paths, updateResults.map((r) => r.skill));
      if (asJson) {
        console.log(
          JSON.stringify(
            { results: updateResults, missing: updateMissing, errors: [...checkErrors, ...updateErrors] },
            null,
            2
          )
        );
      }
      if (
        checkErrors.length > 0 ||
        updateMissing.length > 0 ||
        updateErrors.length > 0 ||
        updateResults.some((r) => r.blockedByRisk || (!r.updated && !effectiveDryRun && !r.message.startsWith("[DRY-RUN]")))
      ) {
        process.exitCode = 1;
        if (!asJson) console.error(`Details logged to: ${getLogFilePath()}`);
      }
      return;
    }

    case "ui": {
      if (typeof flags.port === "string" && (!/^\d+$/.test(flags.port.trim()) || Number(flags.port) < 0 || Number(flags.port) > 65535)) {
        console.error(`Invalid --port "${flags.port}". Expected an integer between 0 and 65535.`);
        process.exitCode = 2;
        return;
      }
      const port = typeof flags.port === "string" ? Number(flags.port) : 4789;
      const { startWebServer } = await import("../server/api.js");
      const { url } = await startWebServer(paths, port);
      printBanner();
      console.log(`  Workbench URL : ${url}`);
      console.log(`  Stash Vault   : ${paths.stashDir}`);
      console.log(`  Stop Server   : Press Ctrl+C (zero background daemon)\n`);
      if (!flags["no-open"] && process.platform === "win32") {
        exec(`start "" "${url}"`);
      }
      return;
    }

    default:
      console.error(`Unknown command: ${cmd}`);
      printHelp(true);
      process.exitCode = 2;
  }
}

function resolveCanonicalEntry(filePath: string): string {
  const resolved = path.resolve(filePath);
  let canonical = resolved;
  try {
    canonical = fs.realpathSync(resolved);
  } catch {
    canonical = resolved;
  }
  return process.platform === "win32" ? canonical.toLowerCase() : canonical;
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  resolveCanonicalEntry(process.argv[1]) === resolveCanonicalEntry(fileURLToPath(import.meta.url));

if (isDirectRun) {
  main().catch((err) => {
    const msg = err instanceof Error ? err.message : String(err);
    logError("cli", "command failed", describeError(err));
    console.error("Error:", msg);
    // Usage/argument errors exit 2; operational failures exit 1.
    process.exitCode = /未知参数|缺少值|布尔开关|未知 Agent ID|--agent|不能为空|Invalid --/.test(msg) ? 2 : 1;
  });
}
